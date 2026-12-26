import { BrowserWindow } from "electron";
import { openWindows } from "../../windows/open-windows";
import { WINDOW_READY_TIMEOUT_MS } from "../../windows/window-readiness";
import { windowStates } from "../../windows/window-states";
import type { WindowState } from "../../../shared/types";
import { IAiChild, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { createGuideIndex } from "../../../shared/guides";
import { createMountedGuideSource } from "../../../shared/guides/mounted-source";
import { GuidesNode } from "./guides";
import { MainGuideSource } from "./guide-source";
import { resolveMainBoardGuideMounts } from "./board-guide-mounts";
import { MainNode, type McpServerStatus } from "./main-services";
import { cancelNativeDialogs, getNativeDialogState } from "../../windows/native-dialog-tracker";
import type { NativeDialogKind } from "../../windows/native-dialog-tracker";
import { TestWindowOperations } from "./test-window-operations";
import { desktopAwareness } from "../../windows/desktop-awareness";
import { isWindows } from "../../../shared/platform";
import { getPlatformFeature } from "../../../shared/platform-features";
import { mainRootMembers } from "../../../shared/ai-vision-main-roots";

/**
 * The main process's half of the AiVision tree.
 *
 * Everything under a window is renderer knowledge; the `windows` collection is main-process
 * knowledge (`openWindows`, `windowStates`). The `call` tool resolves `windows`, `windows[i]` and a
 * window's own members here with the same shared resolver the renderer uses, and forwards anything
 * deeper — `windows[1].pages[0].content` — to that window's renderer as `pages[0].content`.
 *  adds the `main` node beside `windows`.
 */

const MAIN_ROOT_MEMBERS = mainRootMembers();

const virtualPlacementAvailability = getPlatformFeature("desktop.virtualPlacement");
const desktopVisibilityHelp = virtualPlacementAvailability.available === false
    ? `Other workspaces are not detected (${virtualPlacementAvailability.reason}).`
    : "Also checks that the window is on the current virtual desktop.";

const WINDOW_MEMBERS: readonly IAiMember[] = [
    { name: "index", kind: "property", summary: "Window index — the value other tools take as windowIndex." },
    { name: "windowId", kind: "property", summary: "Live Electron window identity; absent when this window is closed." },
    { name: "name", kind: "property", writable: true, summary: "Persistent normal-window name; set null to clear." },
    { name: "status", kind: "property", summary: "\"open\" or \"closed\" (a closed window keeps its pages and can be reopened)." },
    { name: "pageCount", kind: "property", summary: "Number of pages the window holds (persisted state)." },
    { name: "activePageId", kind: "property", summary: "Id of the window's active page." },
    { name: "pages", kind: "property", summary: "Open window: the live Pages collection. Closed: persisted summaries; open() it for the live one.", help: "Closed-window summaries carry id, title, type, editor, language, filePath, modified, pinSide. `type` is the editor registry id; `editor` is the actionable one." },
    { name: "open", kind: "method", signature: "open()", summary: "Open (or reopen) this window with its persisted pages, and focus it." },
    { name: "focus", kind: "method", signature: "focus()", summary: "Bring an open window to the front." },
    { name: "nativeDialog", kind: "property", node: true, summary: "Native dialog this window owns, if any." },
    { name: "desktopVisible", kind: "property", summary: "Whether this window is shown, not minimized, and the session is unlocked.", help: desktopVisibilityHelp },
];

/** Members of one window that the main process answers itself; anything else is forwarded. */
export const WINDOW_MEMBER_NAMES: readonly string[] = WINDOW_MEMBERS.map(member => member.name);

const WINDOWS_MEMBERS: readonly IAiMember[] = [
    { name: "count", kind: "property", summary: "Number of windows, open and closed." },
    { name: "createTestWindow", kind: "method", signature: "createTestWindow()", summary: "Web-app test runner: create a ready test window for an attached run." },
    { name: "selectTestWindow", kind: "method", signature: "selectTestWindow(selector)", summary: "Web-app test runner: select one open window by index, \"name:<name>\" or unique title substring.", help: "An unmatched selector returns a count only." },
    { name: "createOrSelectNamedTestWindow", kind: "method", signature: "createOrSelectNamedTestWindow(name)", summary: "Web-app test runner: reuse a live named normal window or create and name one." },
    { name: "disposeTestWindow", kind: "method", signature: "disposeTestWindow(index, windowId)", summary: "Web-app test runner: dispose a createTestWindow window if its windowId still matches." },
];

const WINDOWS_HELP = `windows[i]'s own members are answered even while it is closed; anything deeper is answered by that window, so open() a closed window first. A window name is a persistent selector for a normal window (not a board window or a closed one); set null to clear.`;

interface IPersistedPageState {
    title?: string;
    editor?: string;
    language?: string;
    filePath?: string;
    profileName?: string;
    isIncognito?: boolean;
    isTor?: boolean;
}

export class WindowNode implements IAiVisible {
    constructor(readonly index: number) {}

    private get data() {
        return openWindows.findWindowDataByIndex(this.index);
    }

    get nativeDialog(): NativeDialogNode {
        return new NativeDialogNode(this.data?.window?.window);
    }

    get desktopVisible(): boolean {
        return desktopAwareness.isDesktopVisibleForIndex(this.index);
    }

    get status(): "open" | "closed" | "missing" {
        const data = this.data;
        if (!data) return "missing";
        return data.window ? "open" : "closed";
    }

    get windowId(): number | undefined {
        const window = this.data?.window?.window;
        return window && !window.isDestroyed() ? window.id : undefined;
    }

    get name(): string | undefined { return this.data?.name; }
    set name(value: string | null | undefined) { openWindows.setWindowName(this.index, value); }

    /** The saved state, or `undefined` when it cannot be read now. Called often: no retry wait. */
    private get state(): WindowState | undefined {
        const read = windowStates.readPages(this.index, { retry: false });
        return read.status === "ok" ? read.value : undefined;
    }

    get pageCount(): number {
        return this.state?.pages.length ?? 0;
    }

    get activePageId(): string | undefined {
        return this.state?.activePageId;
    }

    get pages() {
        const pages = this.state?.pages ?? [];
        return pages.map(p => {
            const main = p.editors.find(e => e.id === p.mainEditorId);
            const state = (main?.state ?? {}) as IPersistedPageState;
            return {
                id: p.id,
                title: state.title ?? "Empty",
                type: main?.editorId,
                editor: state.editor,
                language: state.language,
                filePath: state.filePath,
                modified: p.modified,
                pinSide: p.pinSide ?? (p.pinned ? "left" : undefined),
                pinned: p.pinSide ? p.pinSide === "left" : p.pinned,
                // Browser pages: identity only, never the url — the same rule as window descriptors.
                ...(state.editor === "browser-view" ? { profileName: state.profileName ?? "", isIncognito: !!state.isIncognito, isTor: !!state.isTor } : {}),
            };
        });
    }

    async open(): Promise<{ windowIndex: number; status: string }> {
        const data = this.data;
        if (!data) throw new Error(`Window ${this.index} does not exist`);
        if (data.window) {
            data.window.focus();
            // `focus` loads a gone renderer again; this returns at once for a ready one.
            await openWindows.waitUntilReady(this.index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });
            return { windowIndex: this.index, status: "open" };
        }
        if (data.boardRoot) openWindows.openBoardWindow(data.boardRoot);
        else openWindows.createWindow(this.index);
        await openWindows.waitUntilReady(this.index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });
        return { windowIndex: this.index, status: "open" };
    }

    focus(): { windowIndex: number; status: string } {
        const data = this.data;
        if (!data?.window) throw new Error(`Window ${this.index} is not open — call windows[${this.index}].open() first.`);
        data.window.focus();
        return { windowIndex: this.index, status: "open" };
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Window",
            summary: "One Persephone window.",
            members: WINDOW_MEMBERS,
            children: () => [
                ...(this.status === "open"
                    ? [{ segment: ".pages", kind: "Pages", summary: this.pageCount + " page(s)" }]
                    : []),
                { segment: ".nativeDialog", kind: "NativeDialog", summary: "Owned native dialog state." },
            ],
            summarize: () => ({ kind: "Window", index: this.index, name: this.name ?? null, status: this.status, pageCount: this.pageCount, activePageId: this.activePageId ?? null }),
        };
    }
}

const NATIVE_DIALOG_MEMBERS: readonly IAiMember[] = [
    { name: "open", kind: "property", summary: "Whether this window owns an open native dialog." },
    { name: "kind", kind: "property", summary: "Native dialog kind: file, folder, or messageBox." },
    { name: "title", kind: "property", summary: isWindows ? "Title of the owned native dialog when available." : "Unavailable off Windows; tracked dialog kind remains available." },
    { name: "dismiss", kind: "method", signature: "dismiss()", summary: isWindows
        ? "Cancel native dialogs owned by this window."
        : "Abort registered message boxes; other native dialogs must be closed manually." },
];

class NativeDialogNode implements IAiVisible {
    constructor(private readonly browserWindow: BrowserWindow | undefined) {}

    private state() {
        return getNativeDialogState(this.browserWindow);
    }

    get open(): Promise<boolean> { return this.state().then(state => state.open); }
    get kind(): Promise<NativeDialogKind | undefined> { return this.state().then(state => state.kind); }
    get title(): Promise<string | undefined> { return this.state().then(state => state.title); }

    dismiss() {
        return this.browserWindow
            ? cancelNativeDialogs(this.browserWindow)
            : Promise.resolve({ cancelled: 0, titles: [] });
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "NativeDialog",
            summary: isWindows
                ? "Native dialogs this window owns; an agent can cancel one, never enter or confirm a path."
                : "Native dialogs this window owns; native cancellation is unavailable here, close them manually.",
            members: NATIVE_DIALOG_MEMBERS,
            summarize: async () => ({ kind: "NativeDialog", ...(await this.state()) }),
        };
    }
}

export class WindowsNode implements IAiVisible {
    constructor(private readonly testWindowOperations = new TestWindowOperations()) {}

    get count(): number {
        return openWindows.allWindowData().length;
    }

    createTestWindow() { return this.testWindowOperations.createTestWindow(); }
    selectTestWindow(selector: string) { return this.testWindowOperations.selectTestWindow(selector); }
    createOrSelectNamedTestWindow(name: string) { return this.testWindowOperations.createOrSelectNamedTestWindow(name); }
    disposeTestWindow(index: number, windowId: number): void { this.testWindowOperations.disposeTestWindow(index, windowId); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Windows",
            summary: "All windows, open and closed. To reach another window prefix the ordinary path with windows[i]. (windows[1].page.content); a path without the prefix targets the main (first open) window.",
            members: WINDOWS_MEMBERS,
            help: WINDOWS_HELP,
            children: () => this.children(),
            index: (key) => {
                const index = typeof key === "number" ? key : Number(key);
                return openWindows.findWindowDataByIndex(index) ? new WindowNode(index) : undefined;
            },
            summarize: () => ({ kind: "Windows", count: this.count, open: openWindows.allWindowData().filter(w => w.window).map(w => w.index) }),
        };
    }

    private children(): IAiChild[] {
        return openWindows.allWindowData().map(w => {
            const node = new WindowNode(w.index);
            return {
                segment: `[${w.index}]`,
                kind: "Window",
                summary: `${node.status}, ${node.pageCount} page(s)`,
            };
        });
    }
}

/** The `guides` node: the app's own corpus plus one mount per trusted board shipping a `guides` folder. */
export function createMainGuidesNode(onGuideRead?: (path: string) => void): GuidesNode {
    const source = createMountedGuideSource(new MainGuideSource(), resolveMainBoardGuideMounts);
    return new GuidesNode(createGuideIndex(source), source, onGuideRead);
}

/** The root the main process resolves against: only what the main process owns. */
export class MainAiRoot implements IAiVisible {
    readonly windows = new WindowsNode();
    readonly main: MainNode;
    readonly guides: GuidesNode;

    constructor(mcpStatus: McpServerStatus, onGuideRead?: (path: string) => void) {
        this.main = new MainNode(this.windows, mcpStatus);
        this.guides = createMainGuidesNode(onGuideRead);
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "PersephoneMain",
            summary: "Main-process part of the object model.",
            members: MAIN_ROOT_MEMBERS,
        };
    }
}
