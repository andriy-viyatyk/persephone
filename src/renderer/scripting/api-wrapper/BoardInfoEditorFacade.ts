import { EditorFacadeBase } from "./EditorFacadeBase";
import type {
    IBoardInfoCatalogMatch,
    IBoardInfoEditor,
    IBoardInfoGitRef,
    IBoardInfoGitSource,
    IBoardInfoProperties,
    IBoardInfoVersion,
    IBoardInfoPublishFile,
    IBoardInfoPublishOptions,
    IBoardInfoPushOptions,
    IBoardInfoReleaseOptions,
    IBoardInfoMutationResult,
} from "../../api/types/board-info-editor";
import type { BoardInfoEditorModel } from "../../editors/board-info/BoardInfoEditorModel";
import { boardRegistry } from "../../api/boards/board-registry";
import { requestBoardTrust } from "../../api/boards/request-board-trust";
import { boardPermissionLines, FULL_ACCESS_LABEL } from "../../api/boards/board-permission-copy";
import { BoardGrant } from "../../../shared/board/board-grant";
import type { BoardEditorKind } from "../../../shared/board/board-manifest-schema";
// After Phase 2 extraction, UI consumers use t(key) and agent-facing output uses englishMessage(key) with the same catalog key.
import { publishedBoards } from "../../api/boards/published-boards";
import { compareVersions } from "../../../shared/version-utils";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import {
    projectBoardManifestFields,
} from "./board-manifest-projection";
import { isPinnedBoardRef } from "../../../shared/board/board-checkout";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";

const BOARD_INFO_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "board-info-browse", purpose: "Install-location folder picker.", where: "install mode, beside the location field" },
    { name: "board-info-download", purpose: "Download buttons.", where: "each catalog tile" },
    { name: "board-info-cancel", purpose: "Cancel the active download.", where: "downloading tile" },
    { name: "board-info-retry", purpose: "Retry a failed download.", where: "failed tile" },
    { name: "board-info-register", purpose: "Register board.", where: "downloaded tile" },
    { name: "board-info-delete", purpose: "Delete an unregistered download.", where: "downloaded tile, beside Register" },
    { name: "board-info-open", purpose: "Open board.", where: "properties mode, action row" },
    { name: "board-info-uninstall", purpose: "Uninstall a catalog install.", where: "properties mode, action row" },
    { name: "board-info-unregister", purpose: "Unregister a local board.", where: "properties mode, action row" },
    { name: "board-info-versions-retry", purpose: "Retry loading version history.", where: "versions section, after a failure" },
    { name: "board-info-version-install", purpose: "Update/Install buttons per version.", where: "each version row" },
    { name: "board-info-source-versions", purpose: "Show Git releases.", where: "Git source section tab row" },
    { name: "board-info-source-branches", purpose: "Fetch and show Git branches on demand.", where: "Git source section tab row" },
    { name: "board-info-source-commits", purpose: "Show local Git history.", where: "Git source section tab row" },
    { name: "board-info-source-release-switch", purpose: "Switch to a release after confirmation.", where: "each release row; scope to its list row" },
    { name: "board-info-source-branch-switch", purpose: "Switch to a fetched branch tip after confirmation.", where: "each branch row; scope to its list row" },
    { name: "board-info-source-commit-switch", purpose: "Switch to a commit after confirmation.", where: "each commit row; scope to its list row" },
    { name: "board-info-source-retry", purpose: "Retry status or list loading.", where: "the failed status or list" },
    { name: "board-info-source-back-latest", purpose: "Return to newest valid stable release after confirmation.", where: "Git source action row" },
    { name: "board-info-source-discard", purpose: "Restore tracked files after confirmation; untracked files remain.", where: "Git source action row" },
    { name: "board-info-publish", purpose: "Review and publish a local board.", where: "local Board Info source area" },
    { name: "board-info-push", purpose: "Review untracked files and push local Git changes.", where: "Git source action row" },
    { name: "board-info-release", purpose: "Review changes and create a versioned release.", where: "Git source action row" },
    { name: "board-publish-dialog", purpose: "Review files and configure Publish, Push or Release.", where: "modal dialog" },
    { name: "board-publish-source", purpose: "Select a registered catalog source for Publish.", where: "Publish dialog" },
    { name: "board-publish-file", purpose: "Include a reviewed file or directory row; scope repeated names to board-publish-file-row.", where: "Publish, Push or Release dialog" },
    { name: "board-publish-pull-request", purpose: "Request a pull request instead of updating the catalog branch.", where: "Publish, Push or Release dialog" },
    { name: "board-release-version", purpose: "Set the release version; strict SemVer is required.", where: "Release dialog" },
    { name: "board-publish-file-row", purpose: "Repeated review row; scope its board-publish-file checkbox to this row.", where: "Publish, Push or Release dialog" },
    { name: "board-push-message", purpose: "Optional commit message for Push.", where: "Push dialog" },
    { name: "board-git-name", purpose: "Global Git identity name, revealed after a missing-identity response.", where: "Publish, Push or Release dialog" },
    { name: "board-git-email", purpose: "Global Git identity email, revealed after a missing-identity response.", where: "Publish, Push or Release dialog" },
    { name: "board-release-notes", purpose: "Optional annotated tag notes.", where: "Release dialog" },
    { name: "board-publish-error", purpose: "Actionable failure or partial-success diagnostic.", where: "Publish, Push or Release dialog" },
    { name: "board-publish-outcome", purpose: "Structured completion, conflict, refusal or pull-request outcome.", where: "Publish, Push or Release dialog" },
    { name: "board-publish-progress", purpose: "Visible operation progress status.", where: "Publish, Push or Release dialog while running" },
    { name: "board-publish-open-pull-request", purpose: "Open the returned external pull-request URL.", where: "pull-request outcome" },
    { name: "board-publish-retry-pull-request", purpose: "Retry a refused push with pull-request mode enabled.", where: "refused outcome" },
];

const BOARD_INFO_MEMBERS: readonly IAiMember[] = [
    { name: "mode", kind: "property", summary: "\"install\" (catalog boards to download) or \"properties\" (one installed board)." },
    {
        name: "matches", kind: "property", summary: "Matching catalog boards with installState and download progress.",
        help: "installState: available, downloading, error, downloaded or registered. No archive URLs or hashes.",
    },
    { name: "installDir", kind: "property", summary: "Parent folder for downloads, or undefined before one is chosen." },
    {
        name: "properties", kind: "property", summary: "Installed board snapshot (IBoardInfoProperties), or undefined.",
        help: "permissions is the granted set; proposedPermissions and permissionChanges describe the current manifest; trusted comes from the trust registry.",
    },
    { name: "reviewPermissionChange", kind: "method", signature: "reviewPermissionChange()", summary: "Open the permission-change dialog; the user decides, not this call.", caution: "waits for the user's answer" },
    { name: "versions", kind: "property", summary: "ZIP versions; undefined until history loads, [] when empty." },
    { name: "versionsState", kind: "property", summary: "\"idle\" | \"loading\" | \"error\"; undefined when version history does not apply." },
    { name: "gitSource", kind: "property", summary: "Copied Git ref, status, selected tab and list snapshots, or undefined." },
    { name: "loadGitSourceTab", kind: "method", signature: "loadGitSourceTab(tab)", summary: "Load releases or commits; opening Branches fetches current heads.", help: "Branches are fetched on demand and refreshed each time that tab is opened." },
    { name: "switchGitSource", kind: "method", signature: "switchGitSource(ref)", summary: "Request a confirmed source switch.", caution: "waits for confirmation", help: "A permissions change is reviewed on the next open." },
    { name: "backToLatestRelease", kind: "method", signature: "backToLatestRelease()", summary: "Request a confirmed switch to the latest stable release.", caution: "waits for confirmation" },
    { name: "discardGitChanges", kind: "method", signature: "discardGitChanges()", summary: "Request confirmed restoration of tracked edits.", caution: "may overwrite user data", help: "Untracked files remain. A file at a deleted tracked path is overwritten." },
    { name: "listPublishFiles", kind: "method", signature: "listPublishFiles(sourceKey)", summary: "Review engine-selected files for a local board and a registered source.", help: "Returned rows are copies; excluded directories stay collapsed rows. Include only selected paths when calling publish." },
    { name: "publish", kind: "method", signature: "publish(options)", summary: "Publish reviewed local-board paths through the registry coordinator.", caution: "remote catalog write", help: "Pass sourceKey and reviewed include paths. pullRequest returns a branch/URL/reason and leaves this folder local; after merge, publish the same content again to link it." },
    { name: "listPushFiles", kind: "method", signature: "listPushFiles()", summary: "Review untracked candidate files; tracked edits always go with Push and Release." },
    { name: "push", kind: "method", signature: "push(options)", summary: "Push selected untracked paths and tracked edits.", caution: "remote catalog write", help: "Pass reviewed include paths. A result may be done, conflict, refused or pull-request; partial-success errors retain their diagnostics." },
    { name: "release", kind: "method", signature: "release(options)", summary: "Create a strict-SemVer release from reviewed paths.", caution: "remote catalog write and manifest version change", help: "Pass include paths, version, optional notes and pullRequest. A release PR creates no tag; after merge, call release again with the same version to tag the merged commit." },
    { name: "changeInstallDir", kind: "method", signature: "changeInstallDir()", summary: "Open the native folder picker for installDir (not a dialogs[0] entry).", caution: "waits for the user" },
    { name: "setInstallDir", kind: "method", signature: "setInstallDir(dir)", summary: "Set installDir to a path without the picker." },
    { name: "cancelDownload", kind: "method", signature: "cancelDownload(catalogId, sourceKey?)", summary: "Cancel an active download for a catalog row; sourceKey selects a duplicate id." },
];

// The boards.* mapping stays: agents looked for Download/Register as facade members (feedback log, EPIC-192 / US-2096).
const BOARD_INFO_HELP = `Lifecycle actions are on boards.*, not this facade: boards.downloadPublished(match.id, { dir: installDir }),
boards.registerBoard(properties.root), boards.openBoard(properties.root),
boards.checkPublishedUpdates() then boards.installPublished(properties.catalogId, { version, sourceKey: properties.sourceKey }) for update or rollback,
boards.uninstallBoard(properties.catalogId), boards.unregisterBoard(properties.root).
A download is inert and untrusted; registering asks the user "Trust this board?" in dialogs[0], and only the user answers it.
Catalog matches carry sourceKey and sourceDisplayName. Pass match.sourceKey to boards.downloadPublished/installPublished to select a duplicate id; without it an uninstalled id uses the first enabled source, while an installed id stays on its own source.
For Git installs, gitSource exposes copied lists and local status. Branches fetch lazily when opened and again on each explicit opening. Git switches ask for confirmation; permissions are reviewed on the next open only if they changed. Discard restores tracked files, keeps separate untracked files, and can overwrite a file at a deleted tracked path. Publish, Push and Release expose structured outcomes; a pull-request result is not a linked success. Identity configuration is global Git configuration. Source row action names repeat and must be scoped to their row.`;

function projectPermissionLines(permissions: NonNullable<IBoardInfoProperties["permissions"]>): string[] {
    return boardPermissionLines(BoardGrant.from(permissions)).flatMap(({ text, detail, fullAccess }) =>
        fullAccess ? [text, FULL_ACCESS_LABEL, ...(detail ? [detail] : [])] : [text]);
}

function copyDefined<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Partial<Pick<T, K>> {
    const copy: Partial<Pick<T, K>> = {};
    for (const key of keys) {
        if (source[key] !== undefined) Object.assign(copy, { [key]: source[key] });
    }
    return copy;
}

export class BoardInfoEditorFacade extends EditorFacadeBase<BoardInfoEditorModel> implements IAiVisible, IBoardInfoEditor {
    constructor(
        private readonly editor: BoardInfoEditorModel,
        readonly id: "board-info",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "BoardInfoEditor",
            summary: "Board Info: catalog boards to install, or an installed board's properties and versions.",
            members: BOARD_INFO_MEMBERS,
            identitySummaries: { id: "Editor id: board-info.", name: "Editor display name." },
            identityIndex: 0,
            help: BOARD_INFO_HELP,
            elements: BOARD_INFO_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => this.aiSummary(),
        });
    }

    get mode(): "install" | "properties" {
        return this.editor.mode;
    }

    get matches(): readonly IBoardInfoCatalogMatch[] {
        const state = this.editor.state.get();
        return state.matches.map((entry) => this.copyMatch(entry));
    }

    get installDir(): string | undefined {
        return this.editor.state.get().installDir;
    }

    get properties(): IBoardInfoProperties | undefined {
        const properties = this.editor.state.get().props;
        if (!properties) return undefined;
        const projected = projectBoardManifestFields(properties);
        return {
            name: projected.name ?? properties.name,
            ...copyDefined(projected, ["description", "author", "repository"]),
            ...copyDefined(properties, ["manifestVersion"]),
            ...(properties.permissions !== undefined
                ? {
                    permissions: projected.permissions ?? BoardGrant.from(properties.permissions).clone(),
                    permissionLines: projectPermissionLines(properties.permissions),
                }
                : {}),
            ...(properties.proposedPermissions !== undefined
                ? {
                    proposedPermissions: BoardGrant.from(properties.proposedPermissions).clone(),
                    proposedPermissionLines: projectPermissionLines(properties.proposedPermissions),
                }
                : {}),
            ...(properties.permissionChanges !== undefined
                ? { permissionChanges: properties.permissionChanges.map((change) => ({ ...change })) }
                : {}),
            ...copyDefined(properties, ["permissionChangePending"]),
            ...copyDefined(projected, ["standalone"]),
            ...copyDefined(projected, ["singleInstance", "singleInstanceMasks"]),
            ...copyDefined(projected, ["minAppVersion", "minBridgeVersion", "service"]),
            ...copyDefined(properties, ["bridgeCompatibilityReason"]),
            ...copyDefined(projected, [
                "fileMasks", "browserUrlMasks", "contentMasks", "folderMasks", "folderEditorMasks",
                "folderEditorPriority", "editorPriority", "editorName", "editorKind", "editorSources",
            ]),
            ...copyDefined(projected, ["contentProviders", "capabilities", "linkHandlers", "settings", "secondaryViews", "guides"]),
            ...(properties.registrationIssues !== undefined
                ? {
                    registrationIssues: properties.registrationIssues.map((issue) => ({
                        kind: issue.kind,
                        name: issue.name,
                        reason: issue.reason,
                        ...(issue.owner !== undefined ? { owner: issue.owner } : {}),
                    })),
                }
                : {}),
            root: properties.root,
            trusted: properties.missing ? false : boardRegistry.isTrusted(properties.root),
            isCatalogInstall: properties.isCatalogInstall,
            ...copyDefined(properties, ["catalogId", "sourceKey", "sourceDisplayName", "sourceUrl", "sourceBranch", "installedVersion", "missing"]),
        };
    }

    get versions(): readonly IBoardInfoVersion[] | undefined {
        const state = this.editor.state.get();
        if (!state.versions) return undefined;
        const installedVersion = state.props?.installedVersion;
        return state.versions.map((version) => ({
            version: version.version,
            ...(version.date !== undefined ? { date: version.date } : {}),
            ...(version.notes !== undefined ? { notes: version.notes } : {}),
            ...(version.minAppVersion !== undefined ? { minAppVersion: version.minAppVersion } : {}),
            compatible: publishedBoards.isCompatible(version.minAppVersion),
            installed: installedVersion !== undefined
                && compareVersions(installedVersion, version.version) === 0,
        }));
    }

    get versionsState(): "idle" | "loading" | "error" | undefined {
        return this.editor.state.get().versionsState;
    }

    get gitSource(): IBoardInfoGitSource | undefined {
        const state = this.editor.gitSourceModel?.state.get();
        const entry = state?.entry;
        if (!state || !entry?.source || !entry.commit) return undefined;
        const ref: IBoardInfoGitRef = entry.branch
            ? { kind: "branch", name: entry.branch }
            : entry.tag
                ? { kind: "release", version: entry.version, expectedCommit: entry.commit }
                : { kind: "commit", commit: entry.commit };
        return {
            id: entry.id,
            root: entry.root,
            version: entry.version,
            ref,
            pinned: isPinnedBoardRef(ref),
            tab: state.tab,
            statusState: state.statusState,
            ...(state.status ? { status: { ...state.status,
                modified: [...state.status.modified], deleted: [...state.status.deleted], untracked: [...state.status.untracked] } } : {}),
            releasesState: state.releasesState,
            ...(state.releases ? { releases: state.releases.map((release) => ({ ...release })) } : {}),
            branchesState: state.branchesState,
            ...(state.branches ? { branches: state.branches.map((branch) => ({ ...branch })) } : {}),
            commitsState: state.commitsState,
            ...(state.commits ? { commits: state.commits.map((commit) => ({ ...commit })) } : {}),
            busy: state.busy,
            ...(state.error !== undefined ? { error: state.error } : {}),
        };
    }

    async loadGitSourceTab(tab: "versions" | "branches" | "commits"): Promise<void> {
        if (tab !== "versions" && tab !== "branches" && tab !== "commits") throw new Error("Invalid Git source tab.");
        await this.editor.gitSourceModel?.selectTab(tab);
    }

    switchGitSource(ref: IBoardInfoGitRef): Promise<boolean> {
        if (!ref || typeof ref !== "object") throw new Error("A Git source ref is required.");
        if (ref.kind === "release") {
            if (typeof ref.version !== "string" || !ref.version || typeof ref.expectedCommit !== "string" || !ref.expectedCommit) {
                throw new Error("A release ref needs a version and expected commit.");
            }
        } else if (ref.kind === "branch") {
            if (typeof ref.name !== "string" || !ref.name) throw new Error("A branch ref needs a name.");
        } else if (ref.kind === "commit") {
            if (typeof ref.commit !== "string" || !ref.commit) throw new Error("A commit ref needs a commit id.");
        } else throw new Error("Invalid Git source ref kind.");
        return this.editor.gitSourceModel?.switchTo(ref) ?? Promise.resolve(false);
    }

    backToLatestRelease(): Promise<boolean> {
        return this.editor.gitSourceModel?.backToLatestRelease() ?? Promise.resolve(false);
    }

    discardGitChanges(): Promise<boolean> {
        return this.editor.gitSourceModel?.discard() ?? Promise.resolve(false);
    }

    async listPublishFiles(sourceKey: string): Promise<readonly IBoardInfoPublishFile[]> {
        const publisher = this.editor.boardPublishModel;
        if (!publisher || publisher.mode !== "local") throw new Error("Publish review is available only for a local board.");
        return publisher.listPublishFiles(sourceKey);
    }

    async publish(options: IBoardInfoPublishOptions): Promise<IBoardInfoMutationResult | undefined> {
        if (!options || typeof options.sourceKey !== "string" || !Array.isArray(options.include)) throw new Error("Publish options need sourceKey and include paths.");
        const publisher = this.editor.boardPublishModel;
        if (!publisher) throw new Error("Publish is unavailable for this board.");
        return await publisher.runFacade("publish", { ...options, include: [...options.include] }) as IBoardInfoMutationResult | undefined;
    }

    async listPushFiles(): Promise<readonly IBoardInfoPublishFile[]> {
        const publisher = this.editor.boardPublishModel;
        if (!publisher || publisher.mode !== "git") throw new Error("Push review is available only for a Git board.");
        return publisher.listPushFiles();
    }

    async push(options: IBoardInfoPushOptions): Promise<IBoardInfoMutationResult | undefined> {
        if (!options || !Array.isArray(options.include)) throw new Error("Push options need reviewed include paths.");
        const publisher = this.editor.boardPublishModel;
        if (!publisher) throw new Error("Push is unavailable for this board.");
        return await publisher.runFacade("push", { ...options, include: [...options.include] }) as IBoardInfoMutationResult | undefined;
    }

    async release(options: IBoardInfoReleaseOptions): Promise<IBoardInfoMutationResult | undefined> {
        if (!options || !Array.isArray(options.include) || typeof options.version !== "string") throw new Error("Release options need include paths and a version.");
        const publisher = this.editor.boardPublishModel;
        if (!publisher) throw new Error("Release is unavailable for this board.");
        return await publisher.runFacade("release", { ...options, include: [...options.include] }) as IBoardInfoMutationResult | undefined;
    }

    changeInstallDir(): Promise<void> {
        return this.editor.changeInstallDir();
    }

    setInstallDir(dir: string): void {
        this.editor.setInstallDir(dir);
    }

    async reviewPermissionChange(): Promise<void> {
        const root = this.editor.state.get().props?.root;
        if (root) await requestBoardTrust(root);
    }

    cancelDownload(catalogId: string, sourceKey?: string): void {
        const matches = this.editor.state.get().matches;
        const installed = boardInstallRegistry.getById(catalogId);
        const selectedSource = sourceKey ?? (installed ? installed.source ?? boardGitCatalog.getDefaultKey() : undefined);
        const entry = matches.find((match) => match.id === catalogId
            && (selectedSource ? match.sourceKey === selectedSource : true));
        if (!entry) {
            const validIds = matches.map((match) => `${match.id}@${match.sourceKey}`).join(", ") || "(none)";
            throw new Error(
                `Unknown Board Info catalog id ${JSON.stringify(catalogId)}. Valid ids: ${validIds}.`,
            );
        }
        this.editor.installModel.cancelDownload(entry);
    }

    private copyMatch(
        entry: {
            id: string;
            sourceKey: string;
            sourceDisplayName: string;
            version: string;
            name: string;
            description?: string;
            fileMasks?: string[];
            folderMasks?: string[];
            folderEditorMasks?: string[];
            folderEditorPriority?: number;
            editorName?: string;
            editorKind?: BoardEditorKind;
            standalone?: boolean;
            minAppVersion?: string;
            screenshotUrl?: string;
            archive?: { size: number };
        },
    ): IBoardInfoCatalogMatch {
        const status = this.editor.installModel.installStateOf(entry);

        return {
            id: entry.id,
            sourceKey: entry.sourceKey,
            sourceDisplayName: entry.sourceDisplayName,
            version: entry.version,
            name: entry.name,
            ...(entry.description !== undefined ? { description: entry.description } : {}),
            ...(entry.fileMasks !== undefined ? { fileMasks: [...entry.fileMasks] } : {}),
            ...(entry.folderMasks !== undefined ? { folderMasks: [...entry.folderMasks] } : {}),
            ...(entry.folderEditorMasks !== undefined
                ? { folderEditorMasks: [...entry.folderEditorMasks] }
                : {}),
            ...(entry.folderEditorPriority !== undefined
                ? { folderEditorPriority: entry.folderEditorPriority }
                : {}),
            ...(entry.editorName !== undefined ? { editorName: entry.editorName } : {}),
            ...(entry.editorKind !== undefined ? { editorKind: entry.editorKind } : {}),
            ...(entry.standalone !== undefined ? { standalone: entry.standalone } : {}),
            ...(entry.minAppVersion !== undefined ? { minAppVersion: entry.minAppVersion } : {}),
            ...(entry.screenshotUrl !== undefined ? { screenshotUrl: entry.screenshotUrl } : {}),
            ...(entry.archive ? { size: entry.archive.size } : {}),
            installState: status.installState,
            ...(status.root !== undefined ? { root: status.root } : {}),
            ...(status.received !== undefined ? { received: status.received } : {}),
            ...(status.total !== undefined ? { total: status.total } : {}),
            ...(status.error !== undefined ? { error: status.error } : {}),
        };
    }

    private aiSummary(): Record<string, unknown> {
        const state = this.editor.state.get();
        const summary: Record<string, unknown> = {
            kind: "BoardInfoEditor",
            id: this.id,
            name: this.name,
            mode: this.mode,
            matchCount: state.matches.length,
            propertiesPresent: state.props !== undefined,
        };
        if (state.installDir !== undefined) summary.installDir = state.installDir;
        if (state.versionsState !== undefined) summary.versionsState = state.versionsState;
        const gitSource = this.gitSource;
        if (gitSource) {
            summary.gitSource = { ref: gitSource.ref, pinned: gitSource.pinned, tab: gitSource.tab,
                statusState: gitSource.statusState, releasesState: gitSource.releasesState,
                branchesState: gitSource.branchesState, commitsState: gitSource.commitsState };
        }
        return summary;
    }
}
