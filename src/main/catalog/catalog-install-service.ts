import fs from "node:fs/promises";
import path from "node:path";
import { isCatalogSourceKey } from "../../shared/catalog/catalog-source";
import { hasTrackedCatalogChanges, type CatalogCheckoutStatus } from "../../shared/catalog/catalog-checkout";
import { validateCatalogEntryPath } from "../../shared/catalog/catalog-format";
import { CATALOG_ID_IN_USE, CATALOG_LOCAL_CHANGES, CATALOG_TARGET_CHANGED, catalogFolderRemoval, sameCatalogInstall,
    type CatalogInstallRecord, type CatalogInstallSnapshot, type CatalogItemKey, type CatalogReleaseRef } from "../../shared/catalog/catalog-install";
import { onDemandCatalogKinds } from "../../shared/catalog/catalog-kinds";
import { catalogEntryOfItem } from "../../shared/catalog/catalog-update";
import type { OnDemandCatalogKind } from "../../shared/catalog/catalog-result";
import { CATALOG_FILES_PARTIAL } from "../../shared/catalog/catalog-error";
import { codedError, isCoded } from "../../shared/coded-error";
import { isGitObjectId } from "../../shared/git-object-id";
import { resolvedPathCompareKey } from "../../shared/path-containment";
import { SerialQueue } from "../../shared/serial-queue";
import { errMessage } from "../../shared/utils";
import { catalogSourceService } from "./catalog-source-service";
import { getDataFolder } from "../core/utils";
import { runGit } from "../git/git-runner";
import { siteExtensionTrustService } from "../site-extensions/site-extension-trust-service";
import { catalogCheckoutService, type CatalogResolvedRelease, type MappedCatalogCheckout } from "./catalog-checkout";
import type { CatalogOperation } from "./catalog-operations";
import { originalFs } from "../os/original-fs";
import { clearAbandonedLocks, isNotFound, refreshCatalogIndex, resolveCatalogCheckout } from "./catalog-index-store";
import { catalogInstallKinds } from "./catalog-install-kinds";
import { catalogInstallStore, catalogInstallsChanged, catalogItemKey, isCatalogItemInFolder } from "./catalog-install-store";
import { assertSafeItemRoot, locate } from "./catalog-item-root";
import { onDemandCatalogService } from "./on-demand-catalog-service";

/** What `revert` takes back: the last install or update of an item in this session. */
interface UndoEntry {
    action: "install" | "update";
    previous?: CatalogInstallRecord;
    /** The commit the action recorded. */
    commit: string;
}

type ItemRequest = CatalogItemKey & { commit: string };
type ItemOperation<T> = (record: CatalogInstallRecord, target: MappedCatalogCheckout) => Promise<T>;

const logFailure = (label: string) => (error: unknown): void => {
    console.warn(`[catalog installs] ${label}: ${errMessage(error)}`);
};

function targetChanged(): Error {
    return codedError(CATALOG_TARGET_CHANGED, "The selected catalog ref changed. Refresh and confirm again.");
}

function assertItem(request: CatalogItemKey): void {
    if (!request || !Object.hasOwn(onDemandCatalogKinds, request.kind)
        || typeof request.id !== "string" || !onDemandCatalogKinds[request.kind].isValidId(request.id)) {
        throw new TypeError("Invalid catalog install request.");
    }
}

function assertCommit(commit: string): void {
    if (!isGitObjectId(commit)) throw new TypeError("Invalid catalog install request.");
}

function assertReleaseRef(kind: OnDemandCatalogKind, id: string, ref: CatalogReleaseRef): void {
    if (!ref || ref.kind !== "release" || !isGitObjectId(ref.expectedCommit) || typeof ref.tag !== "string"
        || typeof ref.version !== "string" || ref.tag !== onDemandCatalogKinds[kind].formatTag(id, ref.version)) {
        throw new TypeError("Invalid catalog release ref.");
    }
}

async function isRealDirectory(folder: string): Promise<boolean> {
    try { return (await fs.lstat(folder)).isDirectory(); }
    catch (error) {
        if (isNotFound(error)) return false;
        throw error;
    }
}

async function isMissing(file: string): Promise<boolean> {
    try {
        await fs.lstat(file);
        return false;
    } catch (error) {
        if (isNotFound(error)) return true;
        throw error;
    }
}

/** The folder is gone while its parent is there; a missing parent (a drive not connected) and a link do not count. */
async function isDeletedFolder(root: string): Promise<boolean> {
    try {
        const info = await fs.lstat(root);
        if (info.isDirectory() || info.isSymbolicLink()) return false;
    } catch (error) {
        if (!isNotFound(error)) throw error;
    }
    try { return (await fs.stat(path.dirname(root))).isDirectory(); }
    catch (error) {
        if (isNotFound(error)) return false;
        throw error;
    }
}

/**
 * Install, update and removal of toolsets and site extensions. Each runs inside the item's root and source lock
 * and writes the install record with the files. The lock order is reconcile, root, source, store.
 */
export class CatalogInstallService {
    /** Running transactions per item; two can wait for the same one. */
    private readonly active = new Map<string, number>();
    private readonly undo = new Map<string, UndoEntry>();
    private readonly reconciliation = new SerialQueue();

    constructor() {
        // A changed extensions folder reaches the records this way.
        siteExtensionTrustService.onChange(() => void this.reconcile());
    }

    /** Never called inside a root or source lock. */
    async list(): Promise<CatalogInstallSnapshot> {
        await this.reconcile();
        return catalogInstallStore.snapshot();
    }

    /** Run one change of an item: its record is up to date, writable, and left alone by `reconcile`. */
    async transaction<T>(kind: OnDemandCatalogKind, id: string, operation: () => Promise<T>): Promise<T> {
        await this.reconcile();
        await catalogInstallStore.assertWritable(kind);
        const key = catalogItemKey(kind, id);
        this.active.set(key, (this.active.get(key) ?? 0) + 1);
        try {
            return await operation();
        } finally {
            const left = (this.active.get(key) ?? 1) - 1;
            if (left) this.active.set(key, left);
            else this.active.delete(key);
        }
    }

    /** Run `operation` inside the lock of the item's recorded folder, on the record the caller saw. */
    async onRecord<T>({ kind, id, commit }: CatalogItemKey & { commit?: string }, operation: ItemOperation<T>): Promise<T> {
        const before = await this.currentRecord(kind, id, commit);
        const target = locate(before);
        return catalogCheckoutService.run(target, async () => {
            const record = await this.currentRecord(kind, id, commit);
            if (!sameCatalogInstall(record, before)) throw catalogInstallsChanged();
            return operation(record, target);
        });
    }

    forgetUndo(kind: OnDemandCatalogKind, id: string): void {
        this.undo.delete(catalogItemKey(kind, id));
    }

    async install(request: CatalogItemKey & { sourceKey: string; root: string; ref: CatalogReleaseRef },
        operation?: CatalogOperation): Promise<CatalogInstallRecord> {
        assertItem(request);
        const { kind, id, sourceKey, root, ref } = request;
        if (!isCatalogSourceKey(sourceKey) || typeof root !== "string" || !path.isAbsolute(root)) {
            throw new TypeError("Invalid catalog install request.");
        }
        assertReleaseRef(kind, id, ref);
        return this.transaction(kind, id, async () => {
            const { itemPath, release } = await this.resolveRelease(kind, id, sourceKey, ref);
            const itemRoot = await catalogInstallKinds[kind].itemRoot(id);
            if (resolvedPathCompareKey(path.resolve(root)) !== resolvedPathCompareKey(itemRoot)) throw targetChanged();
            const record: CatalogInstallRecord = { kind, id, sourceKey, root: itemRoot, path: itemPath, version: release.version,
                ref: { kind: "release", tag: ref.tag }, commit: release.commit, treeHash: release.treeHash,
                origin: "installed" };
            const target = locate(record);
            return catalogCheckoutService.run(target, async () => {
                operation?.signal.throwIfAborted();
                await catalogSourceService.requireSource(sourceKey, { enabled: true });
                const prior = await catalogInstallStore.get(kind, id);
                if (prior && catalogInstallStore.isShown(prior)) {
                    throw codedError(CATALOG_ID_IN_USE, `Catalog item "${id}" is already installed from another source or folder.`);
                }
                await this.assertTargetCurrent(target, ref.tag, release);
                await catalogInstallKinds[kind].assertTreesSafe?.(target, release.treeHash);
                // A grant left for a folder that is gone must not pass to the new files.
                if (await isMissing(target.root)) await catalogInstallKinds[kind].permission?.revoke(target.root);
                const show = catalogInstallStore.hide(kind, id);
                let recorded = false;
                try {
                    await catalogCheckoutService.install(target, release, async () => {
                        await catalogInstallStore.replace(kind, id, prior, record);
                        recorded = true;
                    }, operation);
                } catch (error) {
                    // Files that could not be removed stay recorded, so that Remove can delete the folder.
                    if (recorded && !(isCoded(error) && error.code === CATALOG_FILES_PARTIAL)) {
                        await catalogInstallStore.replace(kind, id, record, prior).catch(logFailure(`record of ${id} not taken back`));
                    }
                    throw error;
                } finally {
                    show();
                }
                this.undo.set(catalogItemKey(kind, id), { action: "install", previous: prior, commit: record.commit });
                return record;
            });
        });
    }

    async status(request: CatalogItemKey): Promise<CatalogCheckoutStatus> {
        assertItem(request);
        const { kind, id } = request;
        await this.reconcile();
        return this.onRecord({ kind, id }, async (record, target) => {
            await catalogSourceService.requireSource(record.sourceKey, { enabled: false });
            await this.requirePresentRoot(target, id);
            const current = await this.currentCheckout(target, record);
            return catalogCheckoutService.status(target, current.commit, current.treeHash, refreshCatalogIndex);
        });
    }

    async update(request: ItemRequest & { ref: CatalogReleaseRef }, operation?: CatalogOperation): Promise<CatalogInstallRecord> {
        assertItem(request);
        const { kind, id, commit, ref } = request;
        assertCommit(commit);
        assertReleaseRef(kind, id, ref);
        return this.transaction(kind, id, async () => {
            const before = await this.currentRecord(kind, id, commit);
            const { itemPath, release } = await this.resolveRelease(kind, id, before.sourceKey, ref);
            return this.onRecord({ kind, id, commit }, async (record, target) => {
                operation?.signal.throwIfAborted();
                await catalogSourceService.requireSource(record.sourceKey, { enabled: true });
                await this.requirePresentRoot(target, id);
                const current = await this.currentCheckout(target, record);
                await this.assertTargetCurrent({ ...target, itemPath }, ref.tag, release);
                await catalogInstallKinds[kind].assertTreesSafe?.(target, release.treeHash, current.treeHash);
                const status = await this.assertNoLocalChanges(target, current);
                await catalogCheckoutService.switch(target, current, release, status, { operation });
                const next: CatalogInstallRecord = { ...record, path: itemPath, version: release.version,
                    ref: { kind: "release", tag: ref.tag }, commit: release.commit, treeHash: release.treeHash };
                try {
                    await catalogInstallStore.replace(kind, id, record, next);
                } catch (error) {
                    try {
                        const switched = await catalogCheckoutService.status(target, release.commit, release.treeHash, refreshCatalogIndex);
                        await catalogCheckoutService.switch(target, release, { ...current, version: record.version }, switched,
                            { localOnly: true });
                    } catch (rollbackError) {
                        throw new Error(`${errMessage(error)} Rollback failed: ${errMessage(rollbackError)}`, { cause: rollbackError });
                    }
                    throw error;
                }
                // `current` is what was checked out; an older version can leave a record behind its pin.
                this.undo.set(catalogItemKey(kind, id), { action: "update", commit: next.commit,
                    previous: { ...record, path: current.path, commit: current.commit, treeHash: current.treeHash } });
                return next;
            });
        });
    }

    /** Local objects only: no repository, catalog or network. */
    async revert(request: ItemRequest): Promise<void> {
        assertItem(request);
        const { kind, id, commit } = request;
        assertCommit(commit);
        const key = catalogItemKey(kind, id);
        return this.transaction(kind, id, () => this.onRecord({ kind, id, commit }, async (record, target) => {
            const entry = this.undo.get(key);
            if (!entry || entry.commit !== commit) throw catalogInstallsChanged();
            if (entry.action === "install") {
                const permission = catalogInstallKinds[kind].permission;
                const release = await permission?.holdRuns(target.root);
                try {
                    if (await assertSafeItemRoot(target.root, id) === "present") {
                        await catalogCheckoutService.cleanupCreatedInstall(target, true);
                    }
                    await permission?.revoke(target.root);
                    await catalogInstallStore.replace(kind, id, record, entry.previous);
                } finally {
                    release?.();
                }
                await catalogCheckoutService.dropIndex(target).catch(logFailure(`index of ${id} not removed`));
            } else {
                const previous = entry.previous;
                if (!previous) throw catalogInstallsChanged();
                await this.requirePresentRoot(target, id);
                const current = await this.currentCheckout(target, record);
                const status = await this.assertNoLocalChanges(target, current);
                await catalogCheckoutService.switch(target, current, previous, status, { localOnly: true });
                await catalogInstallStore.replace(kind, id, record, previous);
            }
            this.undo.delete(key);
        }));
    }

    async uninstall(request: ItemRequest & { deleteFolder: boolean }): Promise<{ revokedRegistration: boolean }> {
        assertItem(request);
        const { kind, id, commit } = request;
        assertCommit(commit);
        return this.transaction(kind, id, async () => {
            // Deleted by hand: `reconcile` has dropped the record, and nothing is left to remove.
            if (!await catalogInstallStore.get(kind, id)) return { revokedRegistration: false };
            return this.removeRecorded({ kind, id, commit }, request.deleteFolder === true);
        });
    }

    private removeRecorded(request: ItemRequest, deleteFolder: boolean): Promise<{ revokedRegistration: boolean }> {
        const { kind, id } = request;
        return this.onRecord(request, async (record, target) => {
            // The user's answer and main's own record must both say delete. Only ever the record's folder,
            // after the safety check.
            const remove = deleteFolder
                && catalogFolderRemoval(record, path.join(getDataFolder(), "tools")) === "delete";
            const permission = catalogInstallKinds[kind].permission;
            await permission?.assertWritable();
            const release = await permission?.holdRuns(target.root);
            let revoked: boolean | undefined;
            try {
                if (remove) {
                    if (await assertSafeItemRoot(target.root, id) === "present") {
                        await originalFs.promises.rm(target.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
                    }
                    // The record goes last: it is the reminder to end the grant of a folder that is gone.
                    revoked = await permission?.revoke(target.root);
                    await catalogInstallStore.replace(kind, id, record, undefined);
                } else {
                    // A kept folder: the record goes first, so that a failure leaves the item visible.
                    await catalogInstallStore.replace(kind, id, record, undefined);
                    this.forgetUndo(kind, id);
                    revoked = await permission?.revoke(target.root);
                }
            } finally {
                release?.();
            }
            await catalogCheckoutService.dropIndex(target).catch(logFailure(`index of ${id} not removed`));
            this.forgetUndo(kind, id);
            return { revokedRegistration: revoked ?? false };
        });
    }

    async detach(request: { kind: OnDemandCatalogKind; sourceKey: string; ids: string[] }): Promise<void> {
        if (!request || !Object.hasOwn(onDemandCatalogKinds, request.kind) || !isCatalogSourceKey(request.sourceKey)
            || !Array.isArray(request.ids) || request.ids.some((id) => typeof id !== "string")) {
            throw new TypeError("Invalid catalog install request.");
        }
        await this.reconcile();
        await catalogInstallStore.detach(request.kind, request.sourceKey, request.ids);
        for (const id of request.ids) this.forgetUndo(request.kind, id);
    }

    private async currentRecord(kind: OnDemandCatalogKind, id: string, commit?: string): Promise<CatalogInstallRecord> {
        const record = await catalogInstallStore.get(kind, id);
        if (!record || !catalogInstallStore.isShown(record) || (commit !== undefined && record.commit !== commit)) {
            throw catalogInstallsChanged();
        }
        return record;
    }

    private async requirePresentRoot(target: MappedCatalogCheckout, id: string): Promise<void> {
        if (await assertSafeItemRoot(target.root, id) !== "present") throw new TypeError("The installed catalog folder is missing.");
    }

    private async currentCheckout(target: MappedCatalogCheckout, record: CatalogInstallRecord):
        Promise<{ commit: string; treeHash: string; path: string }> {
        await clearAbandonedLocks(target);
        const current = await resolveCatalogCheckout(target, record.id, record);
        const { commit, treeHash, path: itemPath } = current;
        await catalogCheckoutService.ensureIndex({ ...target, itemPath }, commit, treeHash, async () => ({
            treeHash: (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `${commit}:${itemPath}`], { noLazyFetch: true })).trim(),
        }), undefined, onDemandCatalogKinds[record.kind].label);
        return current;
    }

    private async assertNoLocalChanges(target: MappedCatalogCheckout, current: { commit: string; treeHash: string }): Promise<CatalogCheckoutStatus> {
        const status = await catalogCheckoutService.status(target, current.commit, current.treeHash, refreshCatalogIndex);
        if (hasTrackedCatalogChanges(status)) throw codedError(CATALOG_LOCAL_CHANGES, "Tracked catalog files have local changes.");
        return status;
    }

    /** Fetches only the item's repository. It takes the source lock, so it runs before the root and source lock. */
    private async resolveRelease(kind: OnDemandCatalogKind, id: string, sourceKey: string, ref: CatalogReleaseRef):
        Promise<{ itemPath: string; release: CatalogResolvedRelease }> {
        const source = await onDemandCatalogService.loadSource(kind, sourceKey);
        if (source.error) throw new Error(source.error.message);
        const entry = catalogEntryOfItem(source.entries, id);
        const release = entry?.releases.find((item) => item.tag === ref.tag && item.version === ref.version);
        if (!entry || !release || release.commit.toLowerCase() !== ref.expectedCommit.toLowerCase()) throw targetChanged();
        if (validateCatalogEntryPath(id, entry.path, onDemandCatalogKinds[kind].label) !== entry.path) {
            throw new TypeError("Catalog item path does not match its registered kind policy.");
        }
        return { itemPath: entry.path, release: { commit: release.commit, treeHash: release.treeHash, version: release.version } };
    }

    /**
     * Re-checks the resolved release with git alone. It runs under the root and source lock, so it must not load the
     * catalog: that takes the same source lock and would wait forever.
     */
    private async assertTargetCurrent(target: MappedCatalogCheckout, tag: string, expected: CatalogResolvedRelease): Promise<void> {
        const commit = (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`], { noLazyFetch: true })).trim();
        if (commit.toLowerCase() !== expected.commit.toLowerCase()) throw targetChanged();
        const treeHash = (await runGit({ repo: target.repo }, ["rev-parse", "--verify", `${expected.commit}:${target.itemPath}`], { noLazyFetch: true })).trim();
        if (treeHash.toLowerCase() !== expected.treeHash.toLowerCase()) throw targetChanged();
    }

    /** Follow a moved extensions folder and drop the records of deleted folders. A failure never leaves this method. */
    private reconcile(): Promise<void> {
        return this.reconciliation.run(async () => {
            const folder = await siteExtensionTrustService.getBoundFolder();
            if (folder !== undefined) {
                for (const record of await catalogInstallStore.list()) {
                    if (record.kind !== "siteExtension") continue;
                    await this.followFolder(record, folder).catch(logFailure(`record of ${record.id} not moved`));
                }
            }
            catalogInstallStore.setSiteExtensionFolder(folder);
            for (const record of await catalogInstallStore.list()) {
                if (record.kind === "siteExtension" && folder === undefined) continue;
                if (!catalogInstallStore.isShown(record) || this.active.has(catalogItemKey(record.kind, record.id))) continue;
                await this.dropDeleted(record).catch(logFailure(`record of ${record.id} not checked`));
            }
        }).catch(logFailure("reconcile failed"));
    }

    /** The extensions folder changed and holds the item: the record moves to it. */
    private async followFolder(record: CatalogInstallRecord, folder: string): Promise<void> {
        if (isCatalogItemInFolder(record, folder)) return;
        const root = path.join(folder, record.id);
        if (!await isRealDirectory(root)) return;
        const target = locate({ ...record, root });
        await catalogCheckoutService.run(target, async () => {
            const current = await catalogInstallStore.get(record.kind, record.id);
            if (!current || !sameCatalogInstall(current, record) || !await isRealDirectory(root)) return;
            const old = locate(current);
            const checkout = await resolveCatalogCheckout(old, current.id, current).catch((): CatalogInstallRecord => current);
            await catalogInstallStore.replace(record.kind, record.id, current,
                { ...current, root, path: checkout.path, commit: checkout.commit, treeHash: checkout.treeHash });
            // An index left by an earlier item of this folder must go, so that the next status builds it anew.
            await catalogCheckoutService.dropIndex(target)
                .then(() => runGit(target, ["update-ref", target.pin, checkout.commit], { noLazyFetch: true }))
                .catch(logFailure(`pin of ${record.id} not set`));
            await catalogCheckoutService.dropIndex(old).catch(logFailure(`old index of ${record.id} not removed`));
        });
    }

    private async dropDeleted(record: CatalogInstallRecord): Promise<void> {
        if (!await isDeletedFolder(record.root)) return;
        const target = locate(record);
        await catalogCheckoutService.run(target, async () => {
            const current = await catalogInstallStore.get(record.kind, record.id);
            if (!current || !sameCatalogInstall(current, record) || !catalogInstallStore.isShown(current)
                || this.active.has(catalogItemKey(record.kind, record.id)) || !await isDeletedFolder(current.root)) return;
            // The record goes last: while it is there, the next `reconcile` tries again. An author's own folder keeps
            // the registration the author gave it: it can come back, for example after a change of branch.
            if (catalogFolderRemoval(current, path.join(getDataFolder(), "tools")) === "delete") {
                await catalogInstallKinds[record.kind].permission?.revoke(current.root);
            }
            await catalogInstallStore.replace(record.kind, record.id, current, undefined);
            await catalogCheckoutService.dropIndex(target).catch(logFailure(`index of ${record.id} not removed`));
        });
    }
}

export const catalogInstallService = new CatalogInstallService();
