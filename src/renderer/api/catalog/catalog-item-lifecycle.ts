import { api } from "../../../ipc/renderer/api";
import { hasTrackedCatalogChanges } from "../../../shared/catalog/catalog-checkout";
import { CATALOG_FOLDER_EXISTS, CATALOG_ID_IN_USE, CATALOG_LOCAL_CHANGES, CATALOG_TARGET_CHANGED, catalogFolderRemoval, type CatalogInstallRecord,
    type CatalogReleaseRef } from "../../../shared/catalog/catalog-install";
import type { CatalogChangedFile, CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseResult, CatalogPublishFile } from "../../../shared/catalog/catalog-publish";
import type { OnDemandCatalogKind, OnDemandCatalogRelease } from "../../../shared/catalog/catalog-result";
import { codedError, isCoded } from "../../../shared/coded-error";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { showCatalogPublishDialog } from "../../components/catalog-publish/CatalogPublishDialog";
import type { CatalogPublishHost } from "../../components/catalog-publish/CatalogPublishModel";
import { fs } from "../fs";
import { catalogChangeErrorMessage, isCatalogCancel, runCancellableDownload } from "./catalog-download-progress";
import { catalogInstalls } from "./catalog-installs";
import type { CatalogInstallResult, CatalogItemKind, CatalogRemoveResult, CatalogUpdateCandidate } from "./catalog-item-kind";
import { selectCatalogInstall, updateCandidate } from "./catalog-release-selection";
import { catalogSourceName, catalogSources } from "./catalog-sources";
import type { OnDemandCatalog } from "./on-demand-catalog";

export interface CatalogItemSurface {
    records: CatalogInstallRecord[];
    updates: Map<string, CatalogUpdateCandidate>;
    /** Ids of installed items that only Search can remove. */
    unlisted: Set<string>;
    sourceNames: Map<string, string>;
}

/** Load, install, update, remove, publish, release and detach for one on-demand catalog kind. Main owns the records. */
export class CatalogItemLifecycle implements CatalogPublishHost {
    constructor(readonly policy: CatalogItemKind, readonly onDemand: OnDemandCatalog) {}

    get kind(): OnDemandCatalogKind { return this.policy.kind; }

    async records(): Promise<CatalogInstallRecord[]> {
        await this.policy.prepare();
        await catalogInstalls.reload();
        return this.cachedRecords();
    }

    async record(id: string): Promise<CatalogInstallRecord | undefined> {
        return (await this.records()).find((record) => record.id === id);
    }

    /** Reads the cached catalog and never loads it. */
    async surface(): Promise<CatalogItemSurface> {
        const records = await this.records();
        await catalogSources.load().catch((): undefined => undefined);
        const sources = this.onDemand.state.get().sources;
        const updates = new Map<string, CatalogUpdateCandidate>();
        for (const record of records) {
            const candidate = updateCandidate(record, sources);
            if (candidate) updates.set(record.id, candidate);
        }
        const unlisted = new Set(records.filter((record) => this.policy.isUnlisted?.(record)).map((record) => record.id));
        return { records, updates, unlisted, sourceNames: new Map(catalogSources.getSources().map((source) => [source.key, source.displayName])) };
    }

    /** Calls `listener` only when the records of this kind change. */
    subscribeInstalls(listener: () => void): () => void {
        catalogInstalls.start();
        let last = JSON.stringify(this.cachedRecords());
        return catalogInstalls.subscribeSnapshot(() => {
            const next = JSON.stringify(this.cachedRecords());
            if (next === last) return;
            last = next;
            listener();
        });
    }

    subscribeListing(listener: () => void): () => void {
        return this.policy.subscribeListing?.(listener) ?? (() => {});
    }

    async install(id: string, options: { sourceKey?: string; version?: string } = {}): Promise<CatalogInstallResult> {
        const { policy } = this;
        if (!policy.descriptor.isValidId(id)) throw new TypeError(policy.messages.invalidId);
        await policy.prepare();
        await this.onDemand.load();
        const selected = selectCatalogInstall(this.onDemand.state.get().sources, id, options);
        if (!selected) throw new Error(policy.messages.noRelease);
        const { source, entry, release } = selected;
        const existing = await this.record(id);
        if (existing) {
            if (existing.sourceKey === source.sourceKey) return this.update(id);
            throw codedError(CATALOG_ID_IN_USE, t(policy.messages.idConflict, { id, source: catalogSourceName(existing.sourceKey) }));
        }
        const root = await policy.targetRoot(id);
        if (await fs.exists(root)) throw codedError(CATALOG_FOLDER_EXISTS, t("tools.catalogForeignFolder"));
        await policy.assertInstallable(entry.name, root);
        if (!(await policy.confirmInstall(entry, source.sourceName, release))) return { installed: false, reason: "cancelled" };
        await policy.assertInstallable(entry.name, root);

        const restoreTrust = policy.captureTrust(id, root);
        // Main takes everything back when this call fails.
        const record = await this.download(entry.name, id, source.sourceKey,
            (operationId) => api.installCatalogItem({ kind: this.kind, id, sourceKey: source.sourceKey, root, ref: releaseRef(release), operationId }));
        if (!record) return { installed: false, reason: "cancelled" };
        let trustTried = false;
        try {
            const checked = await policy.checkInstalled(record, release, "install");
            trustTried = true;
            await policy.grantTrust(record, checked);
            await this.refreshAll(id);
        } catch (error) {
            await this.takeBack(record, error, trustTried ? restoreTrust : undefined);
        }
        return { installed: true, id, version: record.version };
    }

    async update(id: string): Promise<CatalogInstallResult> {
        await this.onDemand.load();
        const record = await this.requireRecord(id);
        const candidate = updateCandidate(record, this.onDemand.state.get().sources);
        if (!candidate) throw new Error("No newer stable release is available from the installed source.");
        const status = await api.getCatalogItemStatus({ kind: this.kind, id })
            .catch((error: unknown) => { throw this.translate(error, id, record.sourceKey); });
        if (hasTrackedCatalogChanges(status)) throw codedError(CATALOG_LOCAL_CHANGES, t("tools.catalogLocalChanges"));
        if (!(await this.policy.confirmUpdate(candidate))) return { installed: false, reason: "cancelled" };
        const next = await this.download(id, id, record.sourceKey,
            (operationId) => api.updateCatalogItem({ kind: this.kind, id, commit: record.commit, ref: releaseRef(candidate.release), operationId }));
        if (!next) return { installed: false, reason: "cancelled" };
        try {
            await this.policy.checkInstalled(next, candidate.release, "update");
            await this.refreshAll(id);
        } catch (error) {
            await this.takeBack(next, error);
        }
        return { installed: true, id, version: next.version };
    }

    async uninstall(id: string): Promise<CatalogRemoveResult> {
        const record = await this.requireRecord(id);
        const removal = catalogFolderRemoval(record, await fs.resolveDataPath("tools"));
        if (!(await this.policy.confirmRemove(record, removal))) return { removed: false, reason: "cancelled" };
        let removed: { revokedRegistration: boolean };
        try {
            removed = await api.uninstallCatalogItem({ kind: this.kind, id, commit: record.commit, deleteFolder: removal === "delete" });
        } catch (error) {
            const message = errMessage(this.translate(error, id, record.sourceKey));
            throw new Error(`${this.label} removal was incomplete and can be retried: ${message}`, { cause: error });
        }
        // Trust goes after the folder, so a failed removal keeps the item for a retry.
        let revokedTrust = removed.revokedRegistration;
        let failure: Error | undefined;
        try { revokedTrust = await this.policy.revokeTrust?.(record) || revokedTrust; }
        catch (error) { failure = new Error(`${this.label} was removed, but its trust could not be revoked: ${errMessage(error)}`, { cause: error }); }
        await this.refreshAll(id);
        if (failure) throw failure;
        return { removed: true, id, revokedTrust, folderKept: removal !== "delete" };
    }

    async review(id: string, sourceKey: string): Promise<CatalogPublishFile[]> {
        const item = await this.policy.findLocal(id);
        return api.listCatalogPublishFiles({ kind: this.kind, id: item.id, sourceKey, root: item.root,
            path: this.policy.descriptor.defaultPath(item.id), include: [], version: "0.1.0" })
            .catch((error: unknown) => { throw this.translate(error, id, sourceKey); });
    }

    async publish(id: string): Promise<CatalogKindPublishResult | undefined> {
        return this.openPublish(await this.policy.findLocal(id));
    }

    async release(id: string): Promise<CatalogKindReleaseResult | undefined> {
        return this.openRelease(await this.requireRecord(id));
    }

    async openPublish(item: { id: string; root: string }, onChanged?: () => Promise<void>): Promise<CatalogKindPublishResult | undefined> {
        const result = await showCatalogPublishDialog({ host: this, id: item.id, root: item.root,
            path: this.policy.descriptor.defaultPath(item.id), action: "publish",
            onChanged: onChanged ?? (() => this.policy.refresh(item.id)) });
        await this.policy.refresh(item.id);
        return result?.kind === "done" || result?.kind === "pull-request" || result?.kind === "refused" ? result : undefined;
    }

    async openRelease(record: CatalogInstallRecord, onChanged?: () => Promise<void>): Promise<CatalogKindReleaseResult | undefined> {
        const result = await showCatalogPublishDialog({ host: this, id: record.id, root: record.root,
            path: record.path, action: "release", record, onChanged: onChanged ?? (() => this.policy.refresh(record.id)) });
        await this.policy.refresh(record.id);
        return result?.kind === "done" || result?.kind === "pull-request" || result?.kind === "refused" || result?.kind === "conflict" ? result : undefined;
    }

    /** Main records a finished publish itself and refuses one over an item installed from elsewhere. */
    async publishItem(request: CatalogKindPublishRequest): Promise<CatalogKindPublishResult> {
        const outcome = await api.publishCatalogItem(request);
        if (outcome.kind === "done") {
            const record = await this.record(request.id);
            if (record) await this.policy.registerPublished(record);
        }
        return outcome;
    }

    releaseItem(record: CatalogInstallRecord, input: { include: string[]; reviewed: CatalogChangedFile[]; version: string; pullRequest: boolean; notes: string }): Promise<CatalogKindReleaseResult> {
        return api.releaseCatalogItem({ kind: this.kind, id: record.id, commit: record.commit, ...input });
    }

    async afterPublish(sourceKey: string): Promise<void> {
        // That repository only: another one that does not answer must not hold the dialog. The publish itself is done.
        await this.onDemand.refreshSource(sourceKey).catch((error: unknown) => console.error(`${this.label} catalog refresh failed:`, error));
        await this.policy.refresh();
    }

    async listBySource(sourceKey: string): Promise<string[]> {
        return (await this.records()).filter((record) => record.sourceKey === sourceKey).map((record) => record.id).sort();
    }

    async detachBySource(sourceKey: string, ids: readonly string[]): Promise<void> {
        await api.detachCatalogItems({ kind: this.kind, sourceKey, ids: [...ids] });
        await catalogInstalls.reload();
    }

    private get label(): string {
        const { label } = this.policy.descriptor;
        return `${label[0].toUpperCase()}${label.slice(1)}`;
    }

    private cachedRecords(): CatalogInstallRecord[] {
        return catalogInstalls.snapshot.records.filter((record) => record.kind === this.kind);
    }

    private async requireRecord(id: string): Promise<CatalogInstallRecord> {
        const record = await this.record(id);
        if (!record) throw new Error(`${this.label} catalog install not found: ${id}`);
        return record;
    }

    private async refreshAll(id: string): Promise<void> {
        await this.policy.refresh(id);
        await catalogInstalls.reload();
    }

    /** Undo the install or update main just made. Trust goes back first, so it never outlives the files. */
    private async takeBack(record: CatalogInstallRecord, error: unknown, restoreTrust?: () => Promise<void>): Promise<never> {
        const failures: string[] = [];
        const steps: [string, (() => Promise<void>) | undefined][] = [
            ["trust", restoreTrust],
            ["checkout", () => api.revertCatalogItem({ kind: this.kind, id: record.id, commit: record.commit })],
            ["refresh", () => this.refreshAll(record.id)],
        ];
        for (const [label, step] of steps) {
            try { await step?.(); }
            catch (failure) { failures.push(`${label}: ${errMessage(failure)}`); }
        }
        if (!failures.length) throw error;
        throw new Error(`${errMessage(error)} Rollback failed: ${failures.join("; ")}`, { cause: error });
    }

    /** An install or update in main, with progress and Cancel; `undefined` when the user cancelled. */
    private async download(name: string, id: string, sourceKey: string,
        run: (operationId: string) => Promise<CatalogInstallRecord>): Promise<CatalogInstallRecord | undefined> {
        try {
            return await runCancellableDownload(t("tools.catalogDownloading", { name }), run);
        } catch (error) {
            if (isCatalogCancel(error)) return undefined;
            throw this.translate(error, id, sourceKey);
        }
    }

    /** Main's refusals in the user's language; other errors keep their text. */
    private translate(error: unknown, id: string, sourceKey: string): unknown {
        if (!isCoded(error)) return error;
        const installedFrom = this.cachedRecords().find((record) => record.id === id)?.sourceKey ?? sourceKey;
        const message = error.code === CATALOG_TARGET_CHANGED ? t("tools.catalogTargetChanged")
            : error.code === CATALOG_LOCAL_CHANGES ? t("tools.catalogLocalChanges")
                : error.code === CATALOG_FOLDER_EXISTS ? t("tools.catalogForeignFolder")
                    : error.code === CATALOG_ID_IN_USE ? t(this.policy.messages.idConflict, { id, source: catalogSourceName(installedFrom) })
                        : catalogChangeErrorMessage(error);
        return message === undefined ? error : codedError(error.code, message);
    }
}

function releaseRef(release: OnDemandCatalogRelease): CatalogReleaseRef {
    return { kind: "release", tag: release.tag, version: release.version, expectedCommit: release.commit };
}
