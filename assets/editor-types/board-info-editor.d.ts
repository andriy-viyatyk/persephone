import type {
    IBoardCapabilityDeclaration,
    IBoardContentProviderDeclaration,
    IBoardLinkHandlerDeclaration,
    IBoardSecondaryViewDeclaration,
    IBoardSettingDeclaration,
} from "./board-editor";
import type { BoardEditorKind } from "./common";

export type BoardInfoMode = "install" | "properties";

export interface IBoardInfoPublishFile { readonly path: string; readonly kind: "file" | "directory"; readonly included: boolean; }
export interface IBoardInfoPublishOptions { readonly sourceKey: string; readonly include: readonly string[]; readonly pullRequest?: boolean; }
export interface IBoardInfoPushOptions { readonly include: readonly string[]; readonly message?: string; readonly pullRequest?: boolean; }
export interface IBoardInfoReleaseOptions { readonly include: readonly string[]; readonly version: string; readonly notes?: string; readonly pullRequest?: boolean; }
export type IBoardInfoMutationResult =
    | { readonly kind: "done"; readonly commit: string; readonly treeHash: string; readonly version: string; readonly branch?: string; readonly tag?: string }
    | { readonly kind: "conflict"; readonly remote: readonly string[]; readonly local: readonly string[] }
    | { readonly kind: "refused" }
    | { readonly kind: "pull-request"; readonly branch: string; readonly url?: string; readonly reason?: string };

export interface IBoardInfoPublishFile { readonly path: string; readonly kind: "file" | "directory"; readonly included: boolean; }
export interface IBoardInfoPublishOptions { readonly sourceKey: string; readonly include: readonly string[]; readonly pullRequest?: boolean; }
export interface IBoardInfoPushOptions { readonly include: readonly string[]; readonly message?: string; readonly pullRequest?: boolean; }
export interface IBoardInfoReleaseOptions { readonly include: readonly string[]; readonly version: string; readonly notes?: string; readonly pullRequest?: boolean; }
export type IBoardInfoMutationResult =
    | { readonly kind: "done"; readonly commit: string; readonly treeHash: string; readonly version: string; readonly branch?: string; readonly tag?: string }
    | { readonly kind: "conflict"; readonly remote: readonly string[]; readonly local: readonly string[] }
    | { readonly kind: "refused" }
    | { readonly kind: "pull-request"; readonly branch: string; readonly url?: string; readonly reason?: string };

export type BoardInfoInstallState =
    | "available"
    | "downloading"
    | "installing-git"
    | "error"
    | "downloaded"
    | "registered";

export type IBoardInfoContentProviderDeclaration = IBoardContentProviderDeclaration;
export type IBoardInfoCapabilityDeclaration = IBoardCapabilityDeclaration;
export type IBoardInfoLinkHandlerDeclaration = IBoardLinkHandlerDeclaration;

export interface IBoardInfoRegistrationIssue {
    readonly kind: "provider" | "scheme" | "capability" | "link-handler" | "settings" | "browser-url-mask";
    readonly name: string;
    readonly reason: string;
    readonly owner?: string;
}

/** A copied catalog record shown by Board Info. Archive URL and hash are intentionally absent. */
export interface IBoardInfoCatalogMatch {
    readonly id: string;
    readonly version: string;
    readonly name: string;
    readonly description?: string;
    readonly fileMasks?: readonly string[];
    readonly folderMasks?: readonly string[];
    /** Direct folder claims matching the folder itself; unlike `folderMasks`, not a file gate. */
    readonly folderEditorMasks?: readonly string[];
    /** Direct folder resolution priority for `folderEditorMasks`. */
    readonly folderEditorPriority?: number;
    readonly editorName?: string;
    readonly editorKind?: BoardEditorKind;
    readonly standalone?: boolean;
    readonly minAppVersion?: string;
    readonly screenshotUrl?: string;
    readonly size: number;
    readonly installState: BoardInfoInstallState;
    readonly root?: string;
    readonly received?: number;
    readonly total?: number;
    readonly error?: string;
}

/** Copied properties metadata; absent manifest and association fields remain omitted. */
export interface IBoardInfoProperties {
    readonly name: string;
    readonly description?: string;
    readonly author?: string;
    readonly repository?: string;
    readonly manifestVersion?: string;
    readonly permissions?: import("../../../shared/board/board-permissions").NormalizedBoardPermissions;
    readonly permissionLines?: readonly string[];
    readonly proposedPermissions?: import("../../../shared/board/board-permissions").NormalizedBoardPermissions;
    readonly proposedPermissionLines?: readonly string[];
    readonly permissionChanges?: readonly { readonly flag: string; readonly kind: "added" | "removed" | "level"; readonly from?: boolean | string; readonly to?: boolean | string }[];
    readonly permissionChangePending?: boolean;
    readonly standalone?: boolean;
    readonly singleInstance?: boolean;
    readonly singleInstanceMasks?: readonly string[];
    readonly minAppVersion?: string;
    readonly minBridgeVersion?: string;
    readonly service?: string;
    readonly bridgeCompatibilityReason?: string;
    readonly fileMasks?: readonly string[];
    readonly browserUrlMasks?: readonly string[];
    readonly contentMasks?: readonly string[];
    readonly folderMasks?: readonly string[];
    /** Direct folder claims matching the folder itself; unlike `folderMasks`, not a file gate. */
    readonly folderEditorMasks?: readonly string[];
    /** Direct folder resolution priority for `folderEditorMasks`. */
    readonly folderEditorPriority?: number;
    readonly editorPriority?: number;
    readonly editorName?: string;
    readonly editorKind?: BoardEditorKind;
    readonly editorSources?: "local" | "any";
    readonly contentProviders?: readonly IBoardInfoContentProviderDeclaration[];
    readonly capabilities?: readonly IBoardInfoCapabilityDeclaration[];
    readonly linkHandlers?: readonly IBoardInfoLinkHandlerDeclaration[];
    readonly settings?: readonly IBoardSettingDeclaration[];
    readonly secondaryViews?: readonly IBoardSecondaryViewDeclaration[];
    readonly guides?: string;
    readonly registrationIssues?: readonly IBoardInfoRegistrationIssue[];
    readonly root: string;
    readonly trusted: boolean;
    readonly isCatalogInstall: boolean;
    readonly catalogId?: string;
    readonly installedVersion?: string;
    readonly missing?: boolean;
}

/** A copied published version, with compatibility and installed status for this board. */
export interface IBoardInfoVersion {
    readonly version: string;
    readonly date?: string;
    readonly notes?: string;
    readonly minAppVersion?: string;
    readonly compatible: boolean;
    readonly installed: boolean;
}

export type IBoardInfoGitRef =
    | { readonly kind: "release"; readonly version: string; readonly expectedCommit: string }
    | { readonly kind: "branch"; readonly name: string }
    | { readonly kind: "commit"; readonly commit: string };

export interface IBoardInfoGitSource {
    readonly id: string;
    readonly root: string;
    readonly version: string;
    readonly ref: IBoardInfoGitRef;
    readonly pinned: boolean;
    readonly tab: "versions" | "branches" | "commits";
    readonly statusState: "idle" | "loading" | "error";
    readonly status?: {
        readonly commit: string;
        readonly treeHash: string;
        readonly modified: readonly string[];
        readonly deleted: readonly string[];
        readonly untracked: readonly string[];
    };
    readonly releasesState: "idle" | "loading" | "error";
    readonly releases?: readonly {
        readonly version: string; readonly tag: string; readonly commit: string; readonly treeHash?: string;
        readonly date?: string; readonly subject?: string; readonly body?: string; readonly error?: string; readonly prerelease: boolean;
    }[];
    readonly branchesState: "idle" | "loading" | "error";
    readonly branches?: readonly { readonly name: string; readonly commit: string }[];
    readonly commitsState: "idle" | "loading" | "error";
    readonly commits?: readonly { readonly commit: string; readonly date: string; readonly subject: string; readonly author: string }[];
    readonly busy: boolean;
    readonly error?: string;
}

/**
 * Typed Board Info state and its two screen-local actions.
 *
 * `matches` is always a real snapshot array. `properties` is absent outside a loaded board,
 * while `versions` is absent until a catalog version history succeeds; a successful empty history
 * is represented by `versions: []`. `versionsState` is absent when no catalog history applies.
 */
export interface IBoardInfoEditor {
    readonly id: "board-info";
    readonly name: string;
    readonly mode: BoardInfoMode;
    readonly matches: readonly IBoardInfoCatalogMatch[];
    readonly installDir: string | undefined;
    readonly properties: IBoardInfoProperties | undefined;
    /** ZIP versions; undefined until history loads, [] when empty. */
    readonly versions: readonly IBoardInfoVersion[] | undefined;
    readonly versionsState: "idle" | "loading" | "error" | undefined;
    readonly gitSource: IBoardInfoGitSource | undefined;
    loadGitSourceTab(tab: "versions" | "branches" | "commits"): Promise<void>;
    switchGitSource(ref: IBoardInfoGitRef): Promise<boolean>;
    backToLatestRelease(): Promise<boolean>;
    discardGitChanges(): Promise<boolean>;
    listPublishFiles(sourceKey: string): Promise<readonly IBoardInfoPublishFile[]>;
    publish(options: IBoardInfoPublishOptions): Promise<IBoardInfoMutationResult | undefined>;
    listPushFiles(): Promise<readonly IBoardInfoPublishFile[]>;
    push(options: IBoardInfoPushOptions): Promise<IBoardInfoMutationResult | undefined>;
    release(options: IBoardInfoReleaseOptions): Promise<IBoardInfoMutationResult | undefined>;
    listPublishFiles(sourceKey: string): Promise<readonly IBoardInfoPublishFile[]>;
    publish(options: IBoardInfoPublishOptions): Promise<IBoardInfoMutationResult | undefined>;
    listPushFiles(): Promise<readonly IBoardInfoPublishFile[]>;
    push(options: IBoardInfoPushOptions): Promise<IBoardInfoMutationResult | undefined>;
    release(options: IBoardInfoReleaseOptions): Promise<IBoardInfoMutationResult | undefined>;
    changeInstallDir(): Promise<void>;
    setInstallDir(dir: string): void;
    cancelDownload(catalogId: string): void;
    /** Open the permission-change dialog for the current board without choosing its result. */
    reviewPermissionChange(): Promise<void>;
}
