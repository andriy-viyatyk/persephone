import { EditorFacadeBase } from "./EditorFacadeBase";
import type {
    IBoardInfoCatalogMatch,
    IBoardInfoEditor,
    IBoardInfoProperties,
    IBoardInfoVersion,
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
    { name: "versions", kind: "property", summary: "Published versions; undefined until history loads, [] when empty." },
    { name: "versionsState", kind: "property", summary: "\"idle\" | \"loading\" | \"error\"; undefined when version history does not apply." },
    { name: "changeInstallDir", kind: "method", signature: "changeInstallDir()", summary: "Open the native folder picker for installDir (not a dialogs[0] entry).", caution: "waits for the user" },
    { name: "setInstallDir", kind: "method", signature: "setInstallDir(dir)", summary: "Set installDir to a path without the picker." },
    { name: "cancelDownload", kind: "method", signature: "cancelDownload(catalogId)", summary: "Cancel an active download; throws for an id not in matches." },
];

// The boards.* mapping stays: agents looked for Download/Register as facade members (feedback log, EPIC-192 / US-2096).
const BOARD_INFO_HELP = `Lifecycle actions are on boards.*, not this facade: boards.downloadPublished(match.id, { dir: installDir }),
boards.registerBoard(properties.root), boards.openBoard(properties.root),
boards.checkPublishedUpdates() then boards.installPublished(properties.catalogId, { version }) for update or rollback,
boards.uninstallBoard(properties.catalogId), boards.unregisterBoard(properties.root).
A download is inert and untrusted; registering asks the user "Trust this board?" in dialogs[0], and only the user answers it.`;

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
            ...copyDefined(properties, ["catalogId", "installedVersion", "missing"]),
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

    cancelDownload(catalogId: string): void {
        const matches = this.editor.state.get().matches;
        const entry = matches.find((match) => match.id === catalogId);
        if (!entry) {
            const validIds = matches.map((match) => match.id).join(", ") || "(none)";
            throw new Error(
                `Unknown Board Info catalog id ${JSON.stringify(catalogId)}. Valid ids: ${validIds}.`,
            );
        }
        this.editor.cancelDownload(entry);
    }

    private copyMatch(
        entry: {
            id: string;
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
            archive: { size: number };
        },
    ): IBoardInfoCatalogMatch {
        const status = this.editor.installStateOf(entry);

        return {
            id: entry.id,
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
            size: entry.archive.size,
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
        return summary;
    }
}
