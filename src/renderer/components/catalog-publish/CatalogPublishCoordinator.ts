import { api } from "../../../ipc/renderer/api";
import type { CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseRequest, CatalogKindReleaseResult } from "../../../shared/catalog/catalog-publish";
import { CATALOG_GIT_IDENTITY_MISSING, CATALOG_RELEASE_TAG_CONFLICT } from "../../../shared/catalog/catalog-publish";
import type { CatalogInstallRef } from "../../../shared/catalog/catalog-checkout";
import { toolsetCatalogKind, siteExtensionCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { parseStrictSemVer } from "../../../shared/version-utils";
import { errMessage } from "../../../shared/utils";
import { isCoded } from "../../../shared/coded-error";
import { t } from "../../../shared/i18n/t";
import { catalogSources } from "../../api/catalog/catalog-sources";
import { assertToolsetCatalogPublishAllowed, recordPublishedToolset, recordToolsetCatalogUpdate, type InstalledToolsetCatalogRecord } from "../../api/tools/toolset-catalog-install";
import { assertSiteExtensionCatalogPublishAllowed, recordPublishedSiteExtension, recordSiteExtensionCatalogUpdate, type InstalledSiteExtensionCatalogRecord } from "../../api/site-extension-catalog-install";
import { registeredTools } from "../../api/tools/registered-tools";
import { siteExtensionStore } from "../../api/site-extensions";
import { toolsetOnDemandCatalog, siteExtensionOnDemandCatalog } from "../../api/catalog/on-demand-catalog";
import { fs } from "../../api/fs";
import { fpJoin } from "../../core/utils/file-path";
import { TComponentState } from "../../core/state/state";
import type { CatalogPublishPolicy, CatalogPublishState, CatalogPublishSurfaceOptions } from "./CatalogPublishModel";
const initialState = (): CatalogPublishState => ({ sources: [], sourceKey: "", files: [], selected: [], version: "", notes: "", pullRequest: false, loading: false, busy: false, identityRequired: false, identityName: "", identityEmail: "" });

export class CatalogPublishCoordinator {
    readonly state = new TComponentState<CatalogPublishState>(initialState());
    private dialogOpen = false;
    private disposeWhenDialogEnds = false;
    private disposed = false;

    constructor(readonly options: CatalogPublishSurfaceOptions) {}

    beginDialog(): boolean { if (this.dialogOpen || this.disposed || this.state.get().busy) return false; this.dialogOpen = true; return true; }
    endDialog(): void { this.dialogOpen = false; if (this.disposeWhenDialogEnds) this.dispose(); }
    dispose(): void {
        if (this.dialogOpen) { this.disposeWhenDialogEnds = true; return; }
        this.disposed = true;
    }

    asPolicy(): CatalogPublishPolicy {
        const actionTitle = this.options.action === "publish"
            ? this.options.kind === "toolset" ? t("tools.catalogPublishToolset") : t("tools.catalogPublishSiteExtension")
            : this.options.kind === "toolset" ? t("tools.catalogReleaseToolset") : t("tools.catalogReleaseSiteExtension");
        return {
            title: actionTitle,
            kindLabel: this.options.kind === "toolset" ? t("tools.catalogToolsetKind") : t("tools.catalogSiteExtensionKind"),
            dataNamePrefix: `catalog-${this.options.kind}-`,
            sourceSelectName: `catalog-publish-${this.options.kind}-source`,
            versionPrompt: t("tools.catalogVersionPlaceholder"),
            submitLabel: actionTitle,
            workingText: t("board.publishWorking"),
            fileRowType: "catalog-publish-file-row",
            dataNames: {
                dialog: "catalog-publish-dialog", file: "catalog-publish-file", error: "catalog-publish-error",
                outcome: "catalog-publish-outcome", cancel: "catalog-publish-cancel", openPullRequest: "catalog-publish-open-pull-request",
                submit: `catalog-${this.options.action}-${this.options.kind}`,
                version: `catalog-${this.options.action}-${this.options.kind}-version`,
                notes: `catalog-${this.options.kind}-release-notes`, retry: "catalog-publish-retry-pull-request",
                pullRequest: `catalog-${this.options.kind}-pull-request`,
                gitName: "catalog-publish-git-name", gitEmail: "catalog-publish-git-email",
            },
            defaultPath: this.options.path,
            getState: () => this.state.get(),
            subscribe: (listener) => this.state.subscribe(listener),
            open: () => this.open(), selectSource: (sourceKey) => this.selectSource(sourceKey),
            setSelected: (path, checked) => this.setSelected(path, checked), setVersion: this.setVersion,
            setNotes: this.setNotes, setPullRequest: this.setPullRequest, submit: () => this.submit(),
            retryAsPullRequest: () => this.retryAsPullRequest(),
            setIdentityName: this.setIdentityName, setIdentityEmail: this.setIdentityEmail,
            configureIdentityAndRetry: this.configureIdentityAndRetry,
            outcomeText: (outcome: unknown) => {
                const result = outcome as CatalogKindPublishResult | CatalogKindReleaseResult;
                return { kind: result.kind, text: result.kind === "done" ? t("board.publishDone")
                    : result.kind === "refused" ? t("board.publishRefused")
                        : result.kind === "pull-request" ? t("board.publishPullRequestCreated", { branch: result.branch, detail: result.url ?? result.reason ?? "" })
                            : t("board.publishConflict", { remote: result.remote.join(", ") || t("board.none"), local: result.local.join(", ") || t("board.none") }),
                url: result.kind === "pull-request" ? result.url : undefined };
            },
        };
    }

    get kindLabel(): string { return this.options.kind === "toolset" ? t("tools.catalogToolsetKind") : t("tools.catalogSiteExtensionKind"); }
    get sourceSelectName(): string { return `catalog-publish-${this.options.kind}-source`; }

    async open(): Promise<void> {
        this.state.update((state) => { state.error = undefined; state.outcome = undefined; state.loading = true; });
        try {
            await catalogSources.load();
            const sources = catalogSources.getSources().filter((source) => source.enabled).map((source) => ({
                key: source.key, label: `${source.displayName} (${source.url}, ${source.branch})`,
            }));
            const selected = this.options.record?.sourceKey ?? sources[0]?.key ?? "";
            this.state.update((state) => { state.sources = sources; state.sourceKey = selected; });
            if (selected) await this.loadFiles(selected);
            if (this.options.action === "release" && this.options.record) {
                this.state.update((state) => { state.version = nextPatch(this.options.record?.version); });
            }
        } catch (error) { this.state.update((state) => { state.error = errMessage(error, t("tools.siteExtensionActionFailed")); }); }
        finally { this.state.update((state) => { state.loading = false; }); }
    }

    async selectSource(sourceKey: string): Promise<void> {
        this.state.update((state) => { state.sourceKey = sourceKey; state.files = []; state.selected = []; state.error = undefined; state.loading = true; });
        try { await this.loadFiles(sourceKey); }
        catch (error) { this.state.update((state) => { state.error = errMessage(error, t("tools.siteExtensionActionFailed")); }); }
        finally { this.state.update((state) => { state.loading = false; }); }
    }

    setSelected(path: string, checked: boolean): void {
        this.state.update((state) => { state.selected = checked ? [...new Set([...state.selected, path])] : state.selected.filter((item) => item !== path); });
    }
    readonly setVersion = (version: string): void => { this.state.update((state) => { state.version = version; }); };
    readonly setNotes = (notes: string): void => { this.state.update((state) => { state.notes = notes; }); };
    readonly setPullRequest = (pullRequest: boolean): void => { this.state.update((state) => { state.pullRequest = pullRequest; }); };
    readonly setIdentityName = (identityName: string): void => { this.state.update((state) => { state.identityName = identityName; }); };
    readonly setIdentityEmail = (identityEmail: string): void => { this.state.update((state) => { state.identityEmail = identityEmail; }); };
    readonly configureIdentityAndRetry = async (): Promise<void> => {
        const state = this.state.get();
        try {
            await api.setGitIdentity({ name: state.identityName ?? "", email: state.identityEmail ?? "" });
            this.state.update((current) => { current.identityRequired = false; current.error = undefined; });
            await this.submit();
        } catch (error) { this.state.update((current) => { current.error = errMessage(error, t("board.publishIdentityFailed")); }); }
    };
    async retryAsPullRequest(): Promise<void> {
        this.state.update((state) => { state.pullRequest = true; state.outcome = undefined; state.error = undefined; });
        await this.submit();
    }

    async submit(): Promise<void> {
        if (this.state.get().busy || this.state.get().loading) return;
        const current = this.state.get();
        if (!parseStrictSemVer(current.version)) {
            this.state.update((state) => { state.error = this.options.kind === "toolset" && this.options.action === "publish"
                ? t("tools.catalogPublishToolsetVersionRequired") : t("tools.catalogPublishStrictSemVer"); });
            return;
        }
        if (this.options.action === "publish" && !current.sourceKey) {
            this.state.update((state) => { state.error = t("tools.catalogPublishSelectSource"); });
            return;
        }
        this.state.update((state) => { state.busy = true; state.error = undefined; state.outcome = undefined; });
        try {
            if (this.options.action === "publish") {
                const request: CatalogKindPublishRequest = { kind: this.options.kind, id: this.options.id, sourceKey: current.sourceKey,
                    root: this.options.root, path: this.options.path, include: [...current.selected], version: current.version, pullRequest: current.pullRequest };
                if (request.kind === "toolset") await assertToolsetCatalogPublishAllowed(request.id, request.root, request.sourceKey);
                else await assertSiteExtensionCatalogPublishAllowed(request.id, request.root, request.sourceKey);
                const outcome = await api.publishCatalogItem(request);
                await recordPublishedToolset(request, outcome);
                await recordPublishedSiteExtension(request, outcome);
                this.state.update((state) => { state.outcome = outcome; });
            } else {
                const record = this.options.record;
                if (!record) throw new Error(t("tools.catalogPublishRecordUnavailable"));
                const request: CatalogKindReleaseRequest = { kind: this.options.kind, id: this.options.id, sourceKey: record.sourceKey,
                    root: record.root, path: record.path, include: [...current.selected], version: current.version,
                    commit: record.commit, treeHash: record.treeHash, branch: record.ref.kind === "branch" ? record.ref.branch : undefined,
                    pullRequest: current.pullRequest, notes: current.notes };
                const outcome = await api.releaseCatalogItem(request);
                if (outcome.kind === "done") {
                    const next = { ...record, version: outcome.version, ref: { kind: "release", tag: outcome.tag } as CatalogInstallRef,
                        commit: outcome.commit, treeHash: outcome.treeHash };
                    if (record.kind === "toolset") await recordToolsetCatalogUpdate(next as InstalledToolsetCatalogRecord, record as InstalledToolsetCatalogRecord);
                    else await recordSiteExtensionCatalogUpdate(next as InstalledSiteExtensionCatalogRecord, record as InstalledSiteExtensionCatalogRecord);
                }
                this.state.update((state) => { state.outcome = outcome; });
            }
            if (this.options.kind === "toolset") {
                await toolsetOnDemandCatalog.refresh();
                await registeredTools.refresh();
            } else {
                await siteExtensionOnDemandCatalog.refresh();
                await siteExtensionStore.list();
            }
            await this.options.onChanged();
        } catch (error) { this.state.update((state) => {
            state.error = isCoded(error) && error.code === CATALOG_GIT_IDENTITY_MISSING
                ? t("board.publishIdentityMissing")
                : isCoded(error) && error.code === CATALOG_RELEASE_TAG_CONFLICT
                    ? t("tools.catalogPublishAlreadyReleased", { version: current.version })
                    : errMessage(error, t("tools.siteExtensionActionFailed"));
            state.identityRequired = isCoded(error) && error.code === CATALOG_GIT_IDENTITY_MISSING;
        }); }
        finally { this.state.update((state) => { state.busy = false; }); }
    }

    private async loadFiles(sourceKey: string): Promise<void> {
        const descriptor = this.options.kind === "toolset" ? toolsetCatalogKind : siteExtensionCatalogKind;
        const record = this.options.record;
        const request: CatalogKindPublishRequest = { kind: this.options.kind, id: this.options.id, sourceKey, root: this.options.root,
            path: this.options.path, include: [], version: record?.version ?? "0.1.0" };
        const files = await api.listCatalogPublishFiles(request);
        const manifest = await fs.readFile(fpJoin(this.options.root, descriptor.manifestFile));
        let manifestVersion = "";
        try {
            const parsed = JSON.parse(manifest.content) as { version?: unknown };
            if (typeof parsed.version === "string" && parseStrictSemVer(parsed.version)) manifestVersion = parsed.version;
        } catch { /* Main validates the manifest before returning review rows. */ }
        this.state.update((state) => {
            state.files = files;
            state.selected = files.filter((file) => file.included).map((file) => file.path);
            if (this.options.action === "publish" && manifestVersion) state.version = manifestVersion;
        });
        if (!descriptor.manifestFile) throw new Error(t("tools.catalogPublishManifestUnavailable"));
    }
}

function nextPatch(version?: string): string {
    const parsed = version ? parseStrictSemVer(version) : undefined;
    return parsed ? `${parsed.major}.${parsed.minor}.${BigInt(parsed.patch) + 1n}` : "";
}
