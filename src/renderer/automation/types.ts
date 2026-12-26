import type { CdpSession } from "./CdpSession";
import type {
    PageConsoleLevel,
    PageConsoleRecord,
    PageDialogPolicy,
    PageDialogRecord,
    PageErrorRecord,
} from "../../ipc/browser-ipc";

export type { PageConsoleLevel, PageConsoleRecord, PageDialogPolicy, PageDialogRecord, PageErrorRecord };

export interface IPageDialogSnapshot {
    policy: PageDialogPolicy;
    dialogs: PageDialogRecord[];
}

export interface IConsoleMessageOptions {
    since?: number;
    level?: PageConsoleLevel;
}

/** Tab info exposed by automation targets that can report selected documents. */
export interface ITargetTab {
    id: string;
    url: string;
    title: string;
    loading: boolean;
    active: boolean;
}

export interface IInputSession {
    cdp: CdpSession;
    sessionId?: string;
}

/** What the host behind an automation target can do. Operations ask these instead of comparing `target.id`. */
export interface IAutomationCapabilities {
    /** `CSS.forcePseudoState` `:hover` can be applied (and kept) on page elements: hover keeps `:hover`, click reveals hover-only elements. */
    readonly forcedHover: boolean;
    /** A trusted left click is verified with the lost-click recorder (`lost-click.ts`). */
    readonly verifiesClicks: boolean;
    /**
     * A synthetic drag starting on a `draggable` element becomes a native OS drag whose modal loop blocks the
     * main process, so the drag must cancel `dragstart` and report it (`guardNativeDragStart`).
     */
    readonly guardsNativeDrag: boolean;
    /**
     * How many windows are around the target's main document: 1 for a board, whose document is an iframe of the app
     * window. An element in a deeper window is in a frame, and its point is mapped through the frames around it.
     */
    readonly rootFrameDepth: number;
}

/** A target's claim to be drawn while an operation works on one of its documents. */
export interface IRenderLease {
    /** The `<webview>` or `<iframe>` of the document; undefined for a pop-up window, which is drawn by itself. */
    element(): Element | undefined;
    release(): void;
}

/** CDP capabilities used by shared automation operations. */
export interface IAutomationTarget {
    /** Editor model ID (for page identification). */
    readonly id: string;

    /** The application page that shows this host; errors name it. The app window has none. */
    readonly pageId?: string;

    /**
     * Keep the document of `tabId` drawn while an operation runs: a hidden page or inner tab is drawn behind the
     * visible one. The app window is always drawn and has no lease.
     */
    acquireRender?(tabId?: string): IRenderLease;

    /** Throws `page-not-visible` when a screenshot cannot come from this host's own pixels. */
    assertCanCapture?(): void;

    /** What this host can do; automation operations ask instead of comparing `id`. */
    readonly automationCapabilities: IAutomationCapabilities;

    /** CDP session for a specific tab (or active tab if omitted). */
    cdp(tabId?: string): CdpSession;

    /** CDP input channel for the selected document or an attached OOPIF session. */
    inputCdp(tabId?: string, sessionId?: string): IInputSession;

    /** Optional: ensure a tab is attachable before a command runs. */
    ensureReady?(tabId?: string): Promise<void>;

    /** Browser hosts can suppress their native menu for one trusted automation right-click. */
    automationContextMenu?(tabId: string | undefined, phase: "arm" | "release"): string | undefined;
}

/** Host seams used only by the explicit synthetic input compatibility path. */
export interface ISyntheticInputHost {
    /** Focus the host webview for explicit synthetic compatibility. */
    focusWebview(tabId?: string): void | Promise<void>;

    /** Insert text through the host's legacy native insertion seam for explicit synthetic compatibility. */
    insertText(text: string, tabId?: string): Promise<void>;

}

export interface INavigableTarget {
    navigate(url: string): void;
    back(): void;
    forward(): void;
    reload(): void;

}

export interface ITabInfoTarget {
    readonly tabs: ReadonlyArray<ITargetTab>;
    readonly activeTab: ITargetTab | undefined;
}

export interface ITabbedTarget extends ITabInfoTarget {
    /** Select the active tab. Async for targets that must mount a frame on demand. */
    switchTab(tabId: string): void | Promise<void>;
}

export interface IMutableTabTarget extends ITabbedTarget {
    addTab(url?: string): string;
    closeTab(tabId?: string): void;
}
