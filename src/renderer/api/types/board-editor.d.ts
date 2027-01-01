import type {
    IBrowserClickOptions,
    IBrowserNetworkRequest,
    IBrowserResponse,
    IBrowserResponseWaitOptions,
    IBrowserTab,
    IBrowserConsoleLevel,
    IBrowserConsoleMessage,
    IBrowserPageError,
    IBrowserElementLocator,
} from "./browser-editor";
import type { IAutomationMethods, ITabOption } from "./automation";
import type { BoardEditorKind } from "./common";
import type { IElementHighlights } from "./element-highlights";

export type BoardRenderState = "trusted" | "bundled" | "disabled" | "untrusted" | "not-found";

export interface IBoardDialogRecord {
    id: string;
    key: string;
    title: string;
    pageId: string;
    type: "alert" | "confirm" | "prompt";
    message: string;
    defaultPrompt: string;
    url: string;
    disposition: "pending" | "accepted" | "dismissed";
    timestamp: number;
}

export interface IBoardSecondaryViewDeclaration {
    readonly id: string;
    readonly html?: string;
    readonly title?: string;
}

export interface IBoardContentProviderDeclaration {
    readonly type: string;
    readonly schemes?: readonly string[];
    readonly tree?: boolean;
}

/** A URL-scheme claim bound to one of the board's own capabilities that has an `open` method. */
export interface IBoardLinkHandlerDeclaration {
    readonly schemes: readonly string[];
    readonly capability: string;
    readonly version: number;
}

export interface IBoardCapabilityDeclaration {
    readonly id: string;
    readonly representation?: string;
    readonly version?: number;
    readonly priority?: number;
    readonly accepts?: readonly string[];
    readonly payloadSchema?: unknown;
    readonly title?: string;
    readonly headless?: boolean;
    readonly alwaysOpensNewPage?: boolean;
}

export interface IBoardSettingOption {
    readonly value: string;
    readonly label?: string;
}

export interface IBoardSettingDeclaration {
    readonly id: string;
    readonly type: "string" | "boolean" | "number" | "enum";
    readonly default: string | boolean | number;
    readonly options?: readonly (string | IBoardSettingOption)[];
    readonly format?: string;
    readonly label?: string;
    readonly description?: string;
}

export interface IBoardManifest {
    readonly schemaVersion: number;
    readonly name?: string;
    readonly description?: string;
    readonly author?: string;
    readonly repository?: string;
    readonly version?: string;
    readonly standalone?: boolean;
    readonly singleInstance?: boolean;
    readonly singleInstanceMasks?: readonly string[];
    /** The board draws its own panels, and Persephone no frame around its page. */
    readonly ownPanels?: boolean;
    readonly minAppVersion?: string;
    readonly permissions?: import("../../../shared/board/board-permissions").NormalizedBoardPermissions;
    readonly minBridgeVersion?: string;
    readonly service?: string;
    readonly contentProviders?: readonly IBoardContentProviderDeclaration[];
    readonly capabilities?: readonly IBoardCapabilityDeclaration[];
    readonly linkHandlers?: readonly IBoardLinkHandlerDeclaration[];
    readonly settings?: readonly IBoardSettingDeclaration[];
    readonly fileMasks?: readonly string[];
    readonly browserUrlMasks?: readonly string[];
    readonly folderMasks?: readonly string[];
    /** Direct folder claims matching the folder itself; unlike `folderMasks`, not a file gate. */
    readonly folderEditorMasks?: readonly string[];
    readonly contentMasks?: readonly string[];
    /** Direct folder resolution priority for `folderEditorMasks`. */
    readonly folderEditorPriority?: number;
    readonly editorPriority?: number;
    readonly editorName?: string;
    readonly editorKind?: BoardEditorKind;
    readonly editorSources?: "local" | "any";
    readonly secondaryViews?: readonly IBoardSecondaryViewDeclaration[];
    readonly guides?: string;
}

export interface IBoardSecondaryView {
    readonly id: string;
    readonly panelId: string;
    readonly html?: string;
    readonly title?: string;
    readonly expanded?: boolean;
}

export type IBoardReloadResult = {
    readonly refreshed: true;
    readonly pageId: string;
    readonly frameReady: boolean;
    readonly renderState: BoardRenderState;
} | {
    readonly refreshed: false;
    readonly cancelled: true;
    readonly pageId: string;
    readonly frameReady: boolean;
    readonly renderState: BoardRenderState;
};

export interface IBoardEditor extends Omit<IAutomationMethods, "clickAt" | "dragTo" | "click" | "networkRequests" | "waitForResponse" | "consoleMessages" | "pageErrors">, IElementHighlights {
    readonly id: "board-view" | `board-editor:${string}`;
    readonly name: string;
    readonly boardRoot: string | undefined;
    /** The absolute folder claimed by this board, distinct from its installed board root. */
    readonly folderPath: string | undefined;
    readonly boardName: string | undefined;
    readonly renderState: BoardRenderState;
    getManifest(): Promise<IBoardManifest | undefined>;
    readonly secondaryViews: readonly IBoardSecondaryView[] | undefined;
    readonly statusText: string | undefined;
    readonly busy: boolean | undefined;
    readonly working: boolean | undefined;
    readonly frameReady: boolean | undefined;
    readonly contentHostError: string | undefined;
    reload(): Promise<IBoardReloadResult>;
    /** Main frame and declared secondary-view frames. */
    readonly tabs: IBrowserTab[];
    /** The selected board frame. */
    readonly activeTab: IBrowserTab | undefined;
    /** Trusted click at selected board-frame viewport CSS pixels. */
    clickAt(position: { x: number; y: number }, options?: { tabId?: string }): Promise<void>;
    /** Trusted drag between selected board-frame viewport CSS pixel coordinates. */
    dragTo(points: { from: { x: number; y: number }; to: { x: number; y: number } }, options?: { tabId?: string; steps?: number; holdMs?: number }): Promise<void>;
    /** Click a board element; hoverFirst defaults true and reveals only after actionability reports not visible. */
    click(locator: IBrowserElementLocator, options?: IBrowserClickOptions): Promise<void>;
    networkRequests(options?: { tabId?: string }): Promise<IBrowserNetworkRequest[]>;
    /** Wait for a matching completed response on the board frame; owned existing OOPIFs are included. A string is the exact URL, a glob or a `/path`. */
    waitForResponse(urlOrRegex: string | RegExp | { regex: string; flags?: string }, options?: IBrowserResponseWaitOptions): Promise<IBrowserResponse>;
    /** Read host-owned dialogs without accessing the blocked board frame. */
    dialogs(options?: ITabOption): Promise<{ dialogs: IBoardDialogRecord[] }>;
    /** Resolve a pending JavaScript dialog in the selected board frame. */
    handleDialog(accept: boolean, promptText?: string, options?: ITabOption): Promise<void>;
    /** Read recent console messages from the selected board frame. */
    consoleMessages(options?: { tabId?: string; since?: number; level?: IBrowserConsoleLevel }): Promise<IBrowserConsoleMessage[]>;
    /** Read recent uncaught errors from the selected board frame. */
    pageErrors(options?: { tabId?: string }): Promise<IBrowserPageError[]>;
    /** Switch to the main frame or a declared secondary-view frame. */
    switchTab(tabId: string): Promise<void>;
}
