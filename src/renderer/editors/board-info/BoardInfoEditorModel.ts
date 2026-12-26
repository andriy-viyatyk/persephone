import { EditorId } from "../../../shared/editor-ids";
import { Subscription } from "../../core/state/events";
import type { TComponentState } from "../../core/state/state";
import { EditorModel, type EditorModelInstance, type EditorStateBase, type RestoreData } from "../base/EditorModel";
import { CONTENT_HOST_TRAIT } from "../base/editor-traits";
import { editorRegistry } from "../base/editorRegistry";
import { editorCatalog } from "../base/editor-catalog";
import type { EditorDescriptor } from "../../../shared/persistence";
import { TextFileModel } from "../content-host/TextFileModel";
import { ContentHostSlot } from "../base/content-host-slot";
import {
    customEditorRegistry,
    type CustomEditorRegistrationIssue,
} from "../../api/boards/custom-editor-registry";
import { boardEditorId } from "../../../shared/board/board-editor-id";
import { isBoardFolder, readBoardManifest } from "../../api/boards/board-manifest-io";
import { normalizeVersionRequirement } from "../../../shared/version-utils";
import type { BoardLinkHandlerDeclaration } from "../../../shared/board/board-link-handlers";
import { type BoardContentProviderDeclaration, type BoardCapabilityDeclaration, type BoardEditorKind, type SecondaryViewDecl } from "../../../shared/board/board-manifest-schema";
import { type BoardServiceInterfaceDeclaration, type BoardServiceUseDeclaration } from "../../../shared/board/board-service-declarations";
import { ensureBoardDisplayText } from "../../api/boards/board-display-text";
import { boardManifestCompatibility } from "../../../shared/board/board-manifest-queries";
import { BOARD_INFO_EDITOR_ID } from "./board-info-id";
import { publishedBoards } from "../../api/boards/published-boards";
import { boardInstallRegistry, type InstalledBoardEntry } from "../../api/boards/board-install-registry";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { boardRegistry } from "../../api/boards/board-registry";
import { boardLifecycle } from "../../api/boards/board-lifecycle";
import type { BoardPermissionChange } from "../../../shared/board/board-grant";
import { requestBoardTrust } from "../../api/boards/request-board-trust";
import { app } from "../../api/app";
import { fs } from "../../api/fs";
import { ui } from "../../api/ui";
import { createLinkData } from "../../../shared/link-data";
import { encodePersephoneBoardLink } from "../../content/persephone-board-link";
import { fpBasename, fpJoin } from "../../core/utils/file-path";
import { BoardRoot } from "../../../shared/board/board-root";
import { api } from "../../../ipc/renderer/api";
import type { BoardServiceStatus } from "../../../ipc/module-service-channels";
import type { BoardServiceProvider } from "../../../ipc/board-bridge/port-protocol";
import type { PublishedBoardVersion } from "../../../ipc/api-param-types";
import type { PublishedCatalogEntry } from "../../../shared/board/published-catalog-projection";
import type { BoardSettingDeclaration } from "../../../shared/board/board-settings-declarations";
import { BoardColorIcon } from "../../theme/icons";
import { errMessage } from "../../../shared/utils";
import { DraftReadError } from "../../api/editor-draft-store";
import { moduleServiceStatus } from "../../api/module-service/module-service-status";
import { DialogButton, dialogButton } from "../../api/dialogs/dialog-buttons";
import { englishMessage, t } from "../../../shared/i18n/t";
import { BoardInfoSourceController } from "./BoardInfoSourceController";
import type { BoardSourceModel } from "./BoardSourceModel";
import type { BoardPublishModel } from "./BoardPublishModel";
import { BoardZipVersionsModel } from "./BoardZipVersionsModel";
import { BoardInfoInstallModel } from "./BoardInfoInstallModel";

/** Transient per-board download UI (not persisted). Downloaded/registered state is read from
 *  `boardInstallRegistry` + `boardRegistry`, which are authoritative; this only tracks the in-flight
 *  download and the last error. */
export interface InstallProgress {
    phase: "downloading" | "installing-git" | "error";
    received?: number;
    total?: number;
    error?: string;
}

export interface BoardInfoInstallStatus {
    installState: "available" | "downloading" | "installing-git" | "registered" | "downloaded" | "error";
    root?: string;
    received?: number;
    total?: number;
    error?: string;
    conflict?: boolean;
}

/** Properties-mode info for an installed board (present only when `boardRoot` is set). Derived
 *  from the manifest + install registry + trust; recomputed on `restore()`, not persisted. */
export interface BoardPropsInfo {
    name: string;
    description?: string;
    author?: string;
    repository?: string;
    /** `version` from the board's own manifest (may lag the registry after a rollback). */
    manifestVersion?: string;
    permissions?: import("../../../shared/board/board-permissions").NormalizedBoardPermissions;
    proposedPermissions?: import("../../../shared/board/board-permissions").NormalizedBoardPermissions;
    isBundled: boolean;
    /** A bundled board that the user turned off. */
    isDisabled?: boolean;
    permissionChanges?: BoardPermissionChange[];
    permissionChangePending?: boolean;
    standalone?: boolean;
    singleInstance?: boolean;
    singleInstanceMasks?: string[];
    minAppVersion?: string;
    minBridgeVersion?: string;
    service?: string;
    serviceStatus?: BoardServiceStatus;
    bridgeCompatibilityReason?: string;
    /** Editor association (masks / editorName / kind), if the board is a file editor. */
    fileMasks?: string[];
    browserUrlMasks?: string[];
    contentMasks?: string[];
    /** Folder globs narrowing `fileMasks` to certain locations (absent/empty = any folder). */
    folderMasks?: string[];
    /** Direct folder globs matching the folder itself. */
    folderEditorMasks?: string[];
    /** Direct folder resolution priority for `folderEditorMasks`. */
    folderEditorPriority?: number;
    editorPriority?: number;
    editorName?: string;
    editorKind?: BoardEditorKind;
    editorSources?: "local" | "any";
    contentProviders?: BoardContentProviderDeclaration[];
    capabilities?: BoardCapabilityDeclaration[];
    linkHandlers?: BoardLinkHandlerDeclaration[];
    serviceInterfaces?: BoardServiceInterfaceDeclaration[];
    requestedUses?: BoardServiceUseDeclaration[];
    grantedUses?: BoardServiceUseDeclaration[];
    pendingUses?: BoardServiceUseDeclaration[];
    pendingUseChanges?: Array<{ kind: "added" | "removed"; use: BoardServiceUseDeclaration }>;
    currentServiceProviders?: BoardServiceProvider[];
    manifestDeclarationIssues?: Array<{ name: string; reason: string }>;
    settings?: BoardSettingDeclaration[];
    secondaryViews?: SecondaryViewDecl[];
    guides?: string;
    registrationIssues?: CustomEditorRegistrationIssue[];
    root: string;
    trusted: boolean;
    fileAccessGrants?: { folderGrants: string[]; fileGrants: string[] };
    /** True when the board has an install-registry entry (came from the catalog). Drives
     *  "Uninstall" (delete folder) vs "Unregister" (untrust only) and the Versions section. */
    isCatalogInstall: boolean;
    isGitInstall?: boolean;
    catalogId?: string;
    sourceKey?: string;
    sourceDisplayName?: string; sourceUrl?: string; sourceBranch?: string;
    /** The actually-installed version (registry), falling back to the manifest version. */
    installedVersion?: string;
    /** `boardRoot` no longer points at a board folder (deleted externally). */
    missing?: boolean;
    replacementRoot?: string;
    replacementName?: string;
    trustedButReplaced: boolean;
}

export interface BoardInfoEditorState extends EditorStateBase {
    editor: "board-info";
    title: string;
    /** Explicit openers: hub, update toast, or Properties action. Absent for a plus-button
     *  install, which derives its matches from the adopted host's file name. */
    catalogId?: string;
    sourceKey?: string;
    boardRoot?: string;
    /** Originating file path when opened from a host-less simple board / `board-view`.
     *  A content-host source carries the file via its adopted host instead, so this stays unset
     *  there. Drives the switch widget's file peers + the "Open board" return path. */
    filePath?: string;
    /** Claimed folder when Board Info was opened from a folder editor. */
    folderPath?: string;
    /** Catalog match tiles (install mode), derived from the host file name + catalog. */
    matches: PublishedCatalogEntry[];
    /** Install-path parent dir (default `<userData>/data/boards`); user-changeable. */
    installDir?: string;
    /** Transient download UI, keyed by source-qualified catalog identity. */
    installUi: Record<string, InstallProgress>;
    /** Properties-mode data (only when `boardRoot` is set). Not persisted; loaded in `restore()`. */
    props?: BoardPropsInfo;
    /** Fetched-on-demand version history (properties mode, catalog installs). */
    versions?: PublishedBoardVersion[];
    versionsState?: "idle" | "loading" | "error";
}

export const getDefaultBoardInfoEditorState = (): BoardInfoEditorState => ({
    id: crypto.randomUUID(),
    title: englishMessage("board.infoInstallTitle"),
    modified: false,
    editor: EditorId.boardInfo,
    matches: [],
    installUi: {},
});

type BoardInfoSource = { path: string; kind: "file" | "folder" };

/** Owning-source display fields of an installed board (ZIP installs show the default source). */
function owningSourceProps(installed: InstalledBoardEntry | undefined): Pick<BoardPropsInfo,
    "sourceKey" | "sourceDisplayName" | "sourceUrl" | "sourceBranch"> {
    const key = boardGitCatalog.owningSourceKey(installed);
    const source = key ? boardGitCatalog.getSource(key) : undefined;
    return {
        sourceKey: key,
        sourceDisplayName: installed ? source?.displayName ?? key : undefined,
        sourceUrl: installed ? source?.url ?? key : undefined,
        sourceBranch: installed ? source?.branch ?? "" : undefined,
    };
}

/**
 * Board Info editor — install mode.
 *
 * A registered full-page editor that advertises uninstalled published-catalog boards matching the
 * open file and walks the user through **Download → Register board**. Downloading trusts nothing
 * (verified code lands on disk inert); only **Register board** shows the trust dialog, after which
 * the page switches to the newly installed board.
 *
 * It is a **host-capable holder**: it adopts/yields the shared content host (`CONTENT_HOST_TRAIT`)
 * WITHOUT rendering it — exactly like `BoardContentEditorModel` — so `Text ↔ + ↔ installed board`
 * switches transfer the same host with no reload and no data loss. Opened standalone (hub/toast)
 * it simply has no host. The host machinery below mirrors `BoardContentEditorModel`
 * (minus the board/iframe); `switchFrom` additionally TOLERATES a host-less source.
 *
 * **Properties mode:** when `state.boardRoot` is set, the same editor shows an installed
 * board's info + Git source lists or a ZIP-only fetched-on-demand Versions list (install/rollback), plus Open board and
 * Uninstall/Unregister. The `openBoardInfo` helper sets `boardRoot` (and transfers a held host so a
 * content-host board keeps its file for Open board). Mode = `boardRoot ? "properties" : "install"`.
 */
export class BoardInfoEditorModel extends EditorModel<BoardInfoEditorState> {
    readonly editorId = BOARD_INFO_EDITOR_ID;

    /** Fires with the board root the moment registration succeeds (either branch of `register()`).
     *  `app.boards.installPublished` awaits this to resolve its interactive install flow. */
    readonly installed = new Subscription<string>();

    /** `boardRoot` set → properties mode (installed board); otherwise install mode (catalog tiles). */
    get mode(): "install" | "properties" {
        return this.state.get().boardRoot ? "properties" : "install";
    }

    get gitSourceModel(): BoardSourceModel | undefined { return this.sourceController.sourceModel; }
    get boardPublishModel(): BoardPublishModel | undefined { return this.sourceController.publishModel; }

    /** Concrete `PageModel` for this editor's page. `this.page` is the trimmed `IPageHost`, which
     *  omits `setMainEditor` (it is only ever called via the concrete pages model), so resolve it
     *  here for the unload-to-empty-page path. */
    private get pageModel() {
        const id = this.page?.id;
        return id ? app.pages.query.pages.find((p) => p.id === id) : undefined;
    }

    noLanguage = true;
    skipSave = false; // delegates dirty/save to the held host (if any)
    showBackgroundOrnament = true;

    getIconElement = (): SVGElement | undefined => BoardColorIcon.createElement();

    private readonly contentHostSlot: ContentHostSlot<BoardInfoEditorState>;
    private _catalogSub: (() => void) | null = null;
    private _gitCatalogSub: (() => void) | null = null;
    private _serviceStatusSub: (() => void) | null = null;
    /** installId of the in-flight download per catalog id (for Cancel). */
    private readonly sourceController: BoardInfoSourceController;
    private propsLoadGeneration = 0;
    readonly zipVersionsModel: BoardZipVersionsModel;
    readonly installModel: BoardInfoInstallModel;
    /** installIds the user cancelled — so the rejected download isn't shown as an error. */
    // Download cancellation state is owned by BoardInfoInstallModel.

    constructor(state: TComponentState<BoardInfoEditorState>) {
        super(state);
        this.sourceController = new BoardInfoSourceController(() => this.loadProperties());
        this.zipVersionsModel = new BoardZipVersionsModel(state, () => this.loadProperties());
        this.installModel = new BoardInfoInstallModel(state, () => this.ensureInstallDir());
        this.own(state.subscribe((root: string | undefined) => this.replaceSourceModel(root), (s) => s.boardRoot));
        this.replaceSourceModel(state.get().boardRoot);
        this.contentHostSlot = new ContentHostSlot(this, {
            displayName: () => "Board Info",
            resolveTitle: ({ hostTitle, filePath }) =>
                hostTitle || (filePath ? fpBasename(filePath) : undefined),
        });
        this.own(() => this._catalogSub?.());
        this.own(() => this._gitCatalogSub?.());
        this.own(() => this._serviceStatusSub?.());
        this.own(boardRegistry.subscribe(() => {
            if (this.mode !== "properties") return;
            void this.loadProperties(false);
        }));
        const followStatus = (root: string | undefined): void => {
            this._serviceStatusSub?.();
            this._serviceStatusSub = root
                ? moduleServiceStatus.subscribe(root, (status) => this.state.update((s) => {
                    if (!s.props || !BoardRoot.from(s.props.root).equals(root)) return;
                    s.props.serviceStatus = status;
                }))
                : null;
        };
        this.own(this.state.subscribe(followStatus, (s) => s.boardRoot));
        followStatus(this.state.get().boardRoot);
        this.own(customEditorRegistry.state.subscribe(() => {
            const root = this.state.get().boardRoot;
            if (!root) return;
            this.state.update((s) => {
                if (!s.props || s.props.root !== root) return;
                const issues = customEditorRegistry.getRegistrationIssues(root);
                s.props.registrationIssues = issues.length > 0 ? [...issues] : undefined;
            });
        }));
    }

    // ── Host accessors / holder (mirrors BoardContentEditorModel) ────────

    override get contentHost(): TextFileModel | null {
        return this.contentHostSlot.document;
    }

    override get displayTitle(): string {
        const host = this.contentHostSlot.host?.state.get();
        return host?.title || (host?.filePath ? fpBasename(host.filePath) : undefined) || this.title;
    }

    /** Public slot-owner entry point used during transfer and restore. */
    adoptHost(host: TextFileModel): void {
        this.contentHostSlot.adopt(host);
    }

    override setPage(page: Parameters<EditorModel["setPage"]>[0]): void {
        super.setPage(page);
        this.contentHostSlot.setPage(page);
    }

    /** Tolerant transfer: adopt the old editor's host if it has one; otherwise (host-less
     *  standalone open) keep no host. */
    override switchFrom(oldEditor: EditorModelInstance): void {
        const folderPath = oldEditor.folderAnchor;
        if (folderPath !== undefined && !oldEditor.contentHost) {
            this.state.update((s) => {
                s.folderPath = folderPath;
                s.title = fpBasename(folderPath);
            });
            return;
        }
        if (oldEditor.traits.get(CONTENT_HOST_TRAIT)) {
            const host = this.contentHostSlot.transferFrom(oldEditor, { tolerant: true });
            if (host) return;
        }
        // Host-less source (e.g. the built-in Archive viewer for a zip-based .xlsx / .docx /
        // .pptx): it owns no shared content host to adopt, but it still knows the file. Capture
        // the path in the `filePath` field so the install page can match catalog editors
        // by file mask, the switch keeps showing the file's real built-in peer (e.g. "Archive |
        // +"), and the tab keeps the file name instead of collapsing to "Install editor".
        const fp = oldEditor.filePath;
        if (fp) {
            this.state.update((s) => {
                s.filePath = fp;
                s.title = fpBasename(fp);
            });
        }
        return;
    }

    // ── Switch-widget support ────────────────────────────────────────────

    /** Claimed folder identity used by folder-aware switch consumers. */
    override get folderAnchor(): string | undefined {
        return this.state.get().folderPath;
    }

    /** Resolve Board Info's identity once: held host file, persisted folder, persisted file,
     *  then the existing file-shaped title fallback. */
    private currentSource(): BoardInfoSource {
        const hostFilePath = this.contentHost?.filePath;
        if (hostFilePath) return { path: hostFilePath, kind: "file" };
        const state = this.state.get();
        if (state.folderPath) return { path: state.folderPath, kind: "folder" };
        if (state.filePath) return { path: state.filePath, kind: "file" };
        return { path: this.displayTitle, kind: "file" };
    }

    private currentFileName(): string {
        // Prefer the held host's file, then a host-less simple board's captured `filePath`
        // source file path, then titles — so the switch resolves the file's real built-in peer.
        return this.currentSource().path;
    }

    /** The file's natural built-in editor (to switch back) plus this editor, so the switch keeps
     *  rendering `Text | +` while Board Info is active (mirrors BoardContentEditorModel). */
    override findCompatibleEditors(): string[] {
        const source = this.currentSource();
        if (source.kind === "folder") return [BOARD_INFO_EDITOR_ID];
        // A standalone simple board (no host, no file, no folder) has no peer editor to switch
        // to — the board itself shows no switch (BoardEditorModel returns []), so neither does
        // its properties page. The title fallback would otherwise offer a dead `Text | +` pair;
        // the return path is the page's "Open board" button.
        const state = this.state.get();
        if (!this.contentHostSlot.host && !state.filePath) return [];
        const builtin = editorRegistry.resolveId(source.path) ?? EditorId.monaco;
        return [builtin, BOARD_INFO_EDITOR_ID];
    }

    // ── Lifecycle ────────────────────────────────────────────────────────

    override async restore(): Promise<void> {
        await super.restore();
        try {
            await this.contentHostSlot.restore();
        } catch (err) {
            // An unreadable draft becomes the "restore failed" page with Retry.
            if (err instanceof DraftReadError) throw err;
            ui.notify(errMessage(err, "Failed to restore the file."), "error");
        }
        this.contentHostSlot.stash(undefined);

        if (this.mode === "properties") {
            await this.loadProperties();
        } else {
            await this.ensureInstallDir();
            await this.reconcile();
        }
        // Refresh install tiles if the catalog changes while the screen is open (install mode only).
        this._catalogSub?.();
        this._catalogSub = publishedBoards.subscribeCatalog(
            () => { if (this.mode === "install") this.recomputeMatches(); },
        );
        this._gitCatalogSub?.();
        this._gitCatalogSub = boardGitCatalog.subscribe(() => {
            if (this.mode === "install") this.recomputeMatches();
            else {
                const props = this.state.get().props;
                if (props?.isCatalogInstall) {
                    const fresh = owningSourceProps(boardInstallRegistry.getByRoot(props.root));
                    this.state.update((state) => {
                        if (!state.props || state.props.root !== props.root) return;
                        Object.assign(state.props, fresh);
                    });
                }
            }
        });
    }

    // ── Properties mode ──────────────────────────────────────────

    /** Load an installed board's manifest + registry + trust into `state.props`, and kick a
     *  version-history fetch for catalog installs. A `boardRoot` that no longer holds a board
     *  manifest renders a "no longer installed" empty state. */
    async loadProperties(reloadRegistry = true): Promise<void> {
        const root = this.state.get().boardRoot;
        if (!root) return; const generation = ++this.propsLoadGeneration;
        await boardGitCatalog.load();
        await customEditorRegistry.ensureInitialized();
        await boardRegistry.load(); if (!this.isCurrentPropertiesLoad(root, generation)) return;
        if (!(await isBoardFolder(root))) {
            this.state.update((s) => {
                s.props = {
                    name: fpBasename(root),
                    root,
                    trusted: false,
                    trustedButReplaced: false,
                    isCatalogInstall: false,
                    isBundled: false,
                    missing: true,
                };
                s.versions = undefined;
                s.versionsState = "idle";
            });
            await this.replaceSourceModel(root);
            return;
        }
        await boardInstallRegistry.load(); if (!this.isCurrentPropertiesLoad(root, generation)) return;
        const reg = boardInstallRegistry.getByRoot(root);
        const manifest = await readBoardManifest(root); if (!this.isCurrentPropertiesLoad(root, generation)) return;
        if (manifest) await ensureBoardDisplayText(root, manifest); if (reloadRegistry) await boardRegistry.reload();
        if (!this.isCurrentPropertiesLoad(root, generation)) return;
        const permissionSnapshot = boardRegistry.permissionSnapshot(root);
        const replacementRoot = boardRegistry.replacementRoot(root);
        const replacement = replacementRoot ? boardRegistry.bundled().find((board) => board.root === replacementRoot) : undefined;
        const fileAccessGrants = boardRegistry.fileAccess(root);
        const assoc = manifest?.association ?? null;
        const minBridgeVersion = normalizeVersionRequirement(manifest?.minBridgeVersion);
        const bridgeCompatibility = boardManifestCompatibility(manifest);
        await moduleServiceStatus.refresh();
        const serviceStatus = moduleServiceStatus.getStatus(root);
        const contentProviders = manifest?.contentProviders;
        const capabilities = manifest?.capabilities;
        const serviceInterfaces = manifest?.serviceInterfaces ?? [];
        const requestedUses = manifest?.uses ?? [];
        const currentServiceProviders = (await Promise.all([...new Set([...serviceInterfaces, ...requestedUses].map(({ id }) => id))]
            .map((id) => api.getBoardServiceProviders(id).catch((): BoardServiceProvider[] => [])))).flat();
        if (!this.isCurrentPropertiesLoad(root, generation)) return;
        const registrationIssues = customEditorRegistry.getRegistrationIssues(root);
        const props: BoardPropsInfo = {
            name: manifest?.name?.trim() || assoc?.editorName || fpBasename(root),
            description: manifest?.description,
            author: manifest?.author,
            repository: manifest?.repository,
            manifestVersion: manifest?.version,
            permissions: permissionSnapshot?.permissions,
            proposedPermissions: permissionSnapshot?.manifestPermissions ?? manifest?.permissions,
            isBundled: boardRegistry.isBundled(root),
            isDisabled: boardRegistry.isDisabledBundled(root),
            permissionChanges: permissionSnapshot?.manifestChanged ? permissionSnapshot.changes : undefined,
            permissionChangePending: permissionSnapshot?.manifestChanged,
            standalone: manifest?.standalone,
            singleInstance: manifest?.singleInstance,
            singleInstanceMasks: manifest?.singleInstanceMasks,
            minAppVersion: manifest?.minAppVersion,
            minBridgeVersion,
            service: manifest?.service,
            serviceStatus,
            bridgeCompatibilityReason: bridgeCompatibility.reason,
            fileMasks: manifest?.fileMasks,
            browserUrlMasks: manifest?.browserUrlMasks,
            contentMasks: manifest?.contentMasks,
            folderMasks: manifest?.folderMasks,
            folderEditorMasks: manifest?.folderEditorMasks,
            folderEditorPriority: manifest?.folderEditorPriority,
            editorPriority: manifest?.editorPriority,
            editorName: manifest?.editorName,
            editorKind: assoc?.editorKind,
            editorSources: manifest?.editorSources,
            contentProviders,
            capabilities,
            linkHandlers: manifest?.linkHandlers,
            serviceInterfaces,
            requestedUses,
            grantedUses: permissionSnapshot?.uses ?? [],
            pendingUses: permissionSnapshot?.manifestChanged ? permissionSnapshot.manifestUses : undefined,
            pendingUseChanges: permissionSnapshot?.manifestChanged ? permissionSnapshot.useChanges : undefined,
            currentServiceProviders,
            manifestDeclarationIssues: manifest?.issues.filter((issue) => issue.kind === "service-interface" || issue.kind === "browser-session"),
            settings: manifest?.settings,
            secondaryViews: manifest?.secondaryViews,
            guides: manifest?.guides,
            registrationIssues: registrationIssues.length > 0 ? [...registrationIssues] : undefined,
            root,
            trusted: boardRegistry.isTrusted(root),
            fileAccessGrants,
            isCatalogInstall: !!reg,
            isGitInstall: !!reg?.source,
            catalogId: reg?.id,
            ...owningSourceProps(reg),
            installedVersion: reg?.version ?? manifest?.version,
            replacementRoot,
            replacementName: replacement?.manifest.name ?? replacement?.id,
            trustedButReplaced: boardRegistry.isSuppressed(root),
        };
        this.state.update((s) => {
            s.props = props;
            s.title = props.name;
        });
        if (reg?.source) {
            this.state.update((state) => { state.versions = undefined; state.versionsState = "idle"; });
            await this.replaceSourceModel(root);
            if (!this.gitSourceModel?.state.get().entry) void this.gitSourceModel?.load();
        } else {
            this.state.update((state) => { state.versions = undefined; state.versionsState = "idle"; });
            if (reg) void this.zipVersionsModel.loadVersions(reg.id);
            await this.replaceSourceModel(root);
        }
    }
    async revokeFileAccessGrant(kind: "folder" | "file", canonicalPath: string): Promise<void> {
        const root = this.state.get().props?.root;
        if (!root) return;
        try {
            await boardRegistry.revokeFileAccessGrant(root, kind, canonicalPath);
            const fileAccessGrants = boardRegistry.fileAccess(root);
            this.state.update((state) => { if (state.props?.root === root) state.props.fileAccessGrants = fileAccessGrants; });
        } catch (error: unknown) {
            void ui.notify(errMessage(error, "Could not revoke the remembered board path."), "warning");
        }
    }

    /** Fetch the board's published version history on demand (catalog installs only). */
    async loadVersions(id: string): Promise<void> {
        await this.zipVersionsModel.loadVersions(id);
    }
    /** Install a specific published version into the board's existing root (update/rollback). No
     *  extra confirmation — the click is the intent; the busy/open-pages guard is the only safety
     *  Incompatible versions are refused. Properties reload on success. */
    async installBoardVersion(version: PublishedBoardVersion): Promise<void> {
        await this.zipVersionsModel.installBoardVersion(version);
    }

    /** Remove action for a CATALOG install: delete the folder + untrust + unpin + registry removal
     *  (safe — reinstallable). Guarded by the busy/open-pages precondition. After removal the board
     *  is unloaded from the page (empty page) — the page is NOT closed (it may be pinned or host an
     *  Explorer panel). */
    async uninstall(): Promise<void> {
        const props = this.state.get().props;
        if (!props) return;
        if (!props.catalogId) return;
        const removed = await boardLifecycle.uninstall(props.catalogId, props.name);
        if (removed) await this.pageModel?.setMainEditor(null);
    }

    /** Remove action for a LOCAL (non-catalog) board: untrust + unpin only — the folder is left on
     *  disk (it is the user's only copy; deleting it would be unrecoverable). Guarded by the
     *  busy/open-pages precondition. Board unloaded from the page afterwards (page not closed). */
    setBundledEnabled(enabled: boolean): void {
        const root = this.state.get().props?.root;
        const id = root ? boardRegistry.bundledId(root) : undefined;
        if (id) boardRegistry.setBundledDisabled(id, !enabled);
    }

    async unregister(): Promise<void> {
        const props = this.state.get().props;
        if (!props) return;
        const { showConfirmationDialog } = await import("../../api/dialogs/ConfirmationDialog");
        const choice = await showConfirmationDialog({
            title: t("board.removeBoardTitle"),
            message: t("board.removeBoardConfirmation", { name: props.name }),
            buttons: [dialogButton(DialogButton.remove), dialogButton(DialogButton.cancel)],
        });
        if (choice !== DialogButton.remove) return;

        if (!(await boardLifecycle.unregister(props.root))) return;
        await this.pageModel?.setMainEditor(null);
    }

    /** Return to the board view. With a held content host, switch losslessly (host transfers back);
     *  otherwise navigate the page to the board via `openRawLink` (BoardToolbar precedent). */
    async openBoard(): Promise<void> {
        const root = this.state.get().props?.root ?? this.state.get().boardRoot;
        if (!root) return;
        const source = this.currentSource();
        if (source.kind === "folder" || this.contentHost || source.path !== this.displayTitle) {
            // Content-host: lossless host transfer. Host-less simple board: the
            // captured `filePath` (this editor's `filePath`) lets `switchMainEditor` rebuild the
            // board over the file, returning to the file-viewing board rather than a plain board.
            await this.page?.switchMainEditor(boardEditorId(root), "user");
        } else {
            await app.events.openRawLink.sendAsync(
                createLinkData(encodePersephoneBoardLink(root), { pageId: this.page?.id ?? "" }),
            );
        }
    }

    private async ensureInstallDir(): Promise<void> {
        if (this.state.get().installDir) return;
        const userData = await api.getCommonFolder("userData");
        const dir = fpJoin(userData, "data", "boards");
        this.state.update((s) => { if (!s.installDir) s.installDir = dir; });
    }

    /** Reconcile the install registry against disk, then recompute tiles. `load()` prunes any
     *  entry whose folder no longer holds a board manifest (deleted externally), so a tile that
     *  was "Downloaded — not registered" reverts to installable once its folder is gone. Called
     *  on open, on catalog change, and on window refocus (the view) — there is no filesystem
     *  watcher, so an externally-deleted board is detected at the next of those moments. */
    async reconcile(): Promise<void> {
        await boardInstallRegistry.load();
        this.recomputeMatches();
    }

    /** Recompute the catalog match tiles from the current file name, plus the explicit
     *  `catalogId` entry when one was set by a direct opener (hub / toast / `installPublished`) —
     *  a standalone install page has no file to match, so the requested board is added directly. */
    recomputeMatches(): void {
        const selected = this.installModel.recomputeMatches(this.currentSource(), this.currentFileName(),
            this.state.get().catalogId, this.state.get().sourceKey);
        this.state.update((state) => { state.matches = selected.matches; state.sourceKey = selected.sourceKey; });
    }

    // ── Install actions ──────────────────────────────────────────────────

    async changeInstallDir(): Promise<void> {
        const picked = await fs.showFolderDialog({
            title: t("board.installLocation"),
            defaultPath: this.state.get().installDir,
        });
        if (picked?.[0]) this.state.update((s) => { s.installDir = picked[0]; });
    }

    setInstallDir(dir: string): void {
        if (typeof dir !== "string" || !dir.trim()) throw new Error("Install directory must be a non-empty path.");
        this.state.update((s) => { s.installDir = dir; });
    }

    /** Register (trust) a downloaded board — the ONLY privilege-granting step. Shows the trust
     *  dialog; on accept, trusts, refreshes the custom-editor registry (MUST await before the
     *  switch, else the board is misclassified as "simple" and dispose-rebuilt), then switches
     *  the page to the installed board. */
    async register(entry: PublishedCatalogEntry): Promise<void> {
        const source = this.currentSource();
        const installed = boardInstallRegistry.getById(entry.id);
        if (boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey) return;
        const root = installed?.root;
        if (!root) return;
        if (!(await requestBoardTrust(root))) return;
        await boardInstallRegistry.load();
        const current = boardInstallRegistry.getById(entry.id);
        if (current?.root !== root || boardGitCatalog.owningSourceKey(current) !== entry.sourceKey) return;
        await customEditorRegistry.refresh();
        if (source.kind === "folder") {
            const claim = customEditorRegistry.findFolderClaim(root, source.path);
            if (!claim) {
                void ui.notify(
                    t("board.boardTrustedNoLongerClaimsFolder"),
                    "warning",
                );
                return;
            }
        }
        this.installed.send(root); // resolves app.boards.installPublished's interactive flow
        if (source.kind === "folder") {
            await this.page?.switchMainEditor(boardEditorId(root), "user");
        } else if (this.contentHostSlot.host || source.path !== this.displayTitle) {
            // File page ("+"): lossless host transfer into the board editor.
            await this.page?.switchMainEditor(boardEditorId(root), "user");
        } else {
            // Standalone open (hub/toast): flip this page into properties mode for the board.
            this.state.update((s) => { s.boardRoot = root; });
            await this.loadProperties();
        }
    }

    // ── Auto-switch when no matches remain (Concern 2A) ──────────────────

    /** After a restart, the catalog may no longer advertise any board for this file (the board
     *  got installed elsewhere / was unpublished). With a real file host held, switch the page
     *  back to the file's natural built-in editor so nothing is stranded on an empty screen.
     *  Triggered from the view (safe — the editor is mounted + attached by then). */
    shouldAutoSwitch(): boolean {
        const source = this.currentSource();
        const hasFileSource = this.contentHostSlot.host !== null && source.path !== this.displayTitle;
        return this.state.get().matches.length === 0
            && (source.kind === "folder" || hasFileSource);
    }

    async autoSwitchToNatural(): Promise<void> {
        const source = this.currentSource();
        if (source.kind === "folder") {
            const candidate = editorCatalog.candidatesForFolder(source.path)[0];
            if (candidate) await this.page?.switchMainEditor(candidate.id);
            return;
        }
        if (this.contentHostSlot.host === null || source.path === this.displayTitle) return;
        const id = editorRegistry.resolveId(source.path) ?? EditorId.monaco;
        await this.page?.switchMainEditor(id);
    }

    // ── Save / dirty (delegate to host) ──────────────────────────────────

    override get modified(): boolean {
        return this.contentHostSlot.modified;
    }

    override async saveState(): Promise<void> {
        await this.contentHostSlot.saveState();
    }

    override async confirmRelease(closing?: boolean): Promise<boolean> {
        return this.contentHostSlot.confirmRelease(closing);
    }

    // ── Persistence ──────────────────────────────────────────────────────

    override getRestoreData(): EditorDescriptor {
        const s = this.state.get();
        return {
            editorId: this.editorId,
            id: s.id,
            // Persist only the durable fields — `matches` is recomputed and `installUi` is
            // transient (a persisted "downloading" would restore as a stuck bar).
            state: {
                title: s.title,
                catalogId: s.catalogId,
                sourceKey: s.sourceKey,
                boardRoot: s.boardRoot,
                filePath: s.filePath,
                folderPath: s.folderPath,
                installDir: s.installDir,
            } as Record<string, unknown>,
            // Persist the held host so a "+"-opened install returns its file across a restart.
            host: this.contentHostSlot.descriptor(),
        };
    }

    override applyRestoreData(data: RestoreData<BoardInfoEditorState>): void {
        // The host-restore branch passes the full descriptor; durable fields live under `.state`.
        const st = (data as unknown as EditorDescriptor).state as
            | Partial<BoardInfoEditorState>
            | undefined;
        if (st) {
            this.state.update((s) => {
                if (st.title !== undefined) s.title = st.title;
                if (st.catalogId !== undefined) s.catalogId = st.catalogId;
                if (st.sourceKey !== undefined) s.sourceKey = st.sourceKey;
                if (st.boardRoot !== undefined) s.boardRoot = st.boardRoot;
                if (st.filePath !== undefined) s.filePath = st.filePath;
                if (st.folderPath !== undefined) s.folderPath = st.folderPath;
                if (st.installDir !== undefined) s.installDir = st.installDir;
            });
        }
        if (data.host) this.contentHostSlot.stash(data.host);
    }

    // ── Dispose ──────────────────────────────────────────────────────────

    override async dispose(): Promise<void> {
        this._catalogSub?.();
        this._catalogSub = null;
        this.sourceController.dispose();
        await this.contentHostSlot.dispose();
        await super.dispose();
    }

    // ── Private helpers ──────────────────────────────────────────────────

    private async replaceSourceModel(root: string | undefined): Promise<void> {
        const props = this.state.get().props;
        await this.sourceController.setRoot(root, !!props && props.root === root, props?.missing === true, props?.manifestVersion);
    }
    private isCurrentPropertiesLoad(root: string, generation: number): boolean { return generation === this.propsLoadGeneration && this.state.get().boardRoot === root; }
}
