import { api } from "../../../ipc/renderer/api";
import type { CatalogKindPublishRequest, CatalogKindPublishResult, CatalogKindReleaseResult, CatalogReleaseReview } from "../../../shared/catalog/catalog-publish";
import { CATALOG_ENTRY_GONE, CATALOG_GIT_IDENTITY_MISSING, CATALOG_RELEASE_TAG_CONFLICT, CATALOG_REVIEW_STALE, keepUnticked, suggestedReleaseVersion } from "../../../shared/catalog/catalog-publish";
import { parseStrictSemVer } from "../../../shared/version-utils";
import { errMessage } from "../../../shared/utils";
import { isCoded } from "../../../shared/coded-error";
import { t } from "../../../shared/i18n/t";
import { catalogChangeErrorMessage } from "../../api/catalog/catalog-download-progress";
import { catalogSources } from "../../api/catalog/catalog-sources";
import { catalogKindUi } from "../../api/catalog/catalog-kind-ui";
import { fs } from "../../api/fs";
import { fpJoin } from "../../core/utils/file-path";
import { TComponentState } from "../../core/state/state";
import type { CatalogPublishPolicy, CatalogPublishState, CatalogPublishSurfaceOptions } from "./CatalogPublishModel";
const initialState = (action: CatalogPublishState["action"]): CatalogPublishState => ({ action, sources: [], sourceKey: "", files: [], selected: [], version: "", notes: "", pullRequest: false, loading: false, busy: false, identityRequired: false, identityName: "", identityEmail: "" });

export class CatalogPublishCoordinator {
    readonly state: TComponentState<CatalogPublishState>;
    private dialogOpen = false;
    private disposeWhenDialogEnds = false;
    private disposed = false;

    constructor(readonly options: CatalogPublishSurfaceOptions) {
        this.state = new TComponentState<CatalogPublishState>(initialState(options.action));
    }

    beginDialog(): boolean { if (this.dialogOpen || this.disposed || this.state.get().busy) return false; this.dialogOpen = true; return true; }
    endDialog(): void { this.dialogOpen = false; if (this.disposeWhenDialogEnds) this.dispose(); }
    dispose(): void {
        if (this.dialogOpen) { this.disposeWhenDialogEnds = true; return; }
        this.disposed = true;
    }

    asPolicy(): CatalogPublishPolicy {
        const { kind } = this.options.host;
        const actionTitle = t(this.options.action === "publish" ? this.ui.publishTitle : this.ui.releaseTitle);
        return {
            title: actionTitle,
            kindLabel: this.kindLabel,
            dataNamePrefix: `catalog-${kind}-`,
            sourceSelectName: this.sourceSelectName,
            versionPrompt: t("tools.catalogVersionPlaceholder"),
            submitLabel: actionTitle,
            workingText: t("board.publishWorking"),
            releaseNotesPlaceholder: t("board.releaseNotesPlaceholder"),
            reviewSummaryText: (count: number) => t("board.publishLocalChanges", { count }),
            fileRowType: "catalog-publish-file-row",
            dataNames: {
                dialog: "catalog-publish-dialog", file: "catalog-publish-file", error: "catalog-publish-error",
                outcome: "catalog-publish-outcome", cancel: "catalog-publish-cancel", openPullRequest: "catalog-publish-open-pull-request",
                submit: `catalog-${this.options.action}-${kind}`,
                version: `catalog-${this.options.action}-${kind}-version`,
                notes: `catalog-${kind}-release-notes`, retry: "catalog-publish-retry-pull-request",
                pullRequest: `catalog-${kind}-pull-request`,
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
                const guidance = result.kind === "pull-request" && result.manifestWarning
                    ? t("board.publishManifestNotUpdated", { detail: result.manifestWarning, version: this.state.get().version }) : undefined;
                return { guidance, kind: result.kind, text: result.kind === "done" ? t("board.publishDone")
                    : result.kind === "refused" ? t("board.publishRefused")
                        : result.kind === "pull-request" ? t("board.publishPullRequestCreated", { branch: result.branch, detail: result.url ?? result.reason ?? "" })
                            : t("board.publishConflict", { remote: result.remote.join(", ") || t("board.none"), local: result.local.join(", ") || t("board.none") }),
                url: result.kind === "pull-request" ? result.url : undefined };
            },
        };
    }

    private get ui() { return catalogKindUi[this.options.host.kind]; }
    private errorText(error: unknown): string { return catalogChangeErrorMessage(error) ?? errMessage(error, t(this.ui.actionFailed)); }
    get kindLabel(): string { return t(this.ui.kindLabel); }
    get sourceSelectName(): string { return `catalog-publish-${this.options.host.kind}-source`; }

    async open(): Promise<void> {
        this.state.update((state) => { state.error = undefined; state.outcome = undefined; state.loading = true; });
        try {
            await catalogSources.load();
            const sources = catalogSources.getSources().filter((source) => source.enabled).map((source) => ({
                key: source.key, label: `${source.displayName} (${source.url}, ${source.branch})`,
            }));
            const selected = this.options.record?.sourceKey ?? sources[0]?.key ?? "";
            this.state.update((state) => { state.sources = sources; state.sourceKey = selected; });
            const manifestVersion = selected ? await this.loadFiles(selected) : undefined;
            if (this.options.action === "release" && this.options.record) {
                this.state.update((state) => { state.version = suggestedReleaseVersion(manifestVersion, this.options.record?.version); });
            }
        } catch (error) { this.state.update((state) => { state.error = this.errorText(error); }); }
        finally { this.state.update((state) => { state.loading = false; }); }
    }

    async selectSource(sourceKey: string): Promise<void> {
        this.state.update((state) => { state.sourceKey = sourceKey; state.files = []; state.changed = []; state.selected = []; state.error = undefined; state.loading = true; });
        try { await this.loadFiles(sourceKey); }
        catch (error) { this.state.update((state) => { state.error = this.errorText(error); }); }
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
            this.state.update((state) => { state.error = t(this.options.action === "publish"
                ? this.ui.publishVersionRequired : "tools.catalogPublishStrictSemVer"); });
            return;
        }
        if (this.options.action === "publish" && !current.sourceKey) {
            this.state.update((state) => { state.error = t("tools.catalogPublishSelectSource"); });
            return;
        }
        this.state.update((state) => { state.busy = true; state.error = undefined; state.outcome = undefined; });
        try {
            const { host } = this.options;
            if (this.options.action === "publish") {
                const outcome = await host.publishItem({ kind: host.kind, id: this.options.id, sourceKey: current.sourceKey,
                    root: this.options.root, path: this.options.path, include: [...current.selected], version: current.version, pullRequest: current.pullRequest });
                this.state.update((state) => { state.outcome = outcome; });
            } else {
                const record = this.options.record;
                if (!record) throw new Error(t("tools.catalogPublishRecordUnavailable"));
                const outcome = await host.releaseItem(record, { include: [...current.selected], reviewed: [...current.changed ?? []], version: current.version,
                    pullRequest: current.pullRequest, notes: current.notes });
                this.state.update((state) => { state.outcome = outcome; });
            }
            await host.afterPublish((this.options.action === "release" ? this.options.record?.sourceKey : undefined) ?? current.sourceKey);
            await this.options.onChanged();
        } catch (error) {
            if (isCoded(error) && error.code === CATALOG_REVIEW_STALE) await this.reloadStaleReview(current.sourceKey);
            else this.state.update((state) => {
                state.error = isCoded(error) && error.code === CATALOG_GIT_IDENTITY_MISSING
                    ? t("board.publishIdentityMissing")
                    : isCoded(error) && error.code === CATALOG_RELEASE_TAG_CONFLICT
                        ? t("tools.catalogPublishAlreadyReleased", { version: current.version })
                        : isCoded(error) && error.code === CATALOG_ENTRY_GONE ? t("tools.catalogPublishEntryGone")
                            : this.errorText(error);
                state.identityRequired = isCoded(error) && error.code === CATALOG_GIT_IDENTITY_MISSING;
            });
        }
        finally { this.state.update((state) => { state.busy = false; }); }
    }

    /** Show the current files again; what the user had unticked stays unticked. */
    private async reloadStaleReview(sourceKey: string): Promise<void> {
        const before = this.state.get();
        this.state.update((state) => { state.loading = true; });
        try {
            await this.loadFiles(sourceKey);
            this.state.update((state) => {
                state.selected = keepUnticked(before, state.selected);
                state.error = t("board.publishReviewStale");
            });
        } catch (error) { this.state.update((state) => { state.error = this.errorText(error); }); }
        finally { this.state.update((state) => { state.loading = false; }); }
    }

    /** Returns the version in the manifest, "" when it has none. */
    private async loadFiles(sourceKey: string): Promise<string> {
        const { descriptor } = this.ui;
        const record = this.options.record;
        const request: CatalogKindPublishRequest = { kind: this.options.host.kind, id: this.options.id, sourceKey, root: this.options.root,
            path: this.options.path, include: [], version: record?.version ?? "0.1.0" };
        let review: CatalogReleaseReview;
        if (this.options.action === "release") {
            if (!record) throw new Error(t("tools.catalogPublishRecordUnavailable"));
            review = await api.reviewCatalogRelease({ kind: this.options.host.kind, id: this.options.id, commit: record.commit });
        } else review = { files: await api.listCatalogPublishFiles(request), changed: [] };
        const { files, changed } = review;
        const manifest = await fs.readFile(fpJoin(this.options.root, descriptor.manifestFile));
        let manifestVersion = "";
        try {
            const parsed = JSON.parse(manifest.content) as { version?: unknown };
            if (typeof parsed.version === "string" && parseStrictSemVer(parsed.version)) manifestVersion = parsed.version;
        } catch { /* Main validates the manifest before returning review rows. */ }
        this.state.update((state) => {
            state.files = files;
            state.changed = changed;
            state.selected = files.filter((file) => file.included).map((file) => file.path);
            if (this.options.action === "publish" && manifestVersion) state.version = manifestVersion;
        });
        return manifestVersion;
    }
}

