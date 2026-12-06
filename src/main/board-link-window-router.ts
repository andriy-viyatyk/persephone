import { BrowserWindow, type WebContents } from "electron";
import { BoardRoot } from "../shared/board/board-root";
import { boardFrameRegistry } from "./board-host/BoardFrameRegistry";
import { boardHost } from "./board-root-hashes";
import { openWindows } from "./open-windows";

/** One link-handler open's window choice. `release` must run when the open settles. */
export interface LinkWindowLease {
    readonly target: WebContents;
    /** The board page to show; absent when the target window should use its own local choice or opens a cold page. */
    readonly pageId?: string;
    release(): void;
}

interface PendingTarget {
    readonly target: WebContents;
    refs: number;
}

interface LiveBoardPage {
    readonly windowId: number;
    readonly host: WebContents;
    readonly pageId: string;
}

/**
 * Chooses which window receives a board link-handler intent. It is target selection only: the bound
 * provider is still authorized by the capability router, and delivery still travels the `capabilityOpen` RPC.
 *
 * Order: the caller's window when it already shows the board; else the most recently focused window that
 * does (board-mode windows included); else the caller's window, which opens the board page. Concurrent cold
 * opens of one board share the first caller's window through a ref-counted reservation held only while a
 * request is in flight.
 */
class BoardLinkWindowRouter {
    private focusSequence = 0;
    private readonly focusOrder = new Map<number, number>();
    private readonly pending = new Map<string, PendingTarget>();

    constructor() {
        openWindows.subscribeWindowCreated((window) => {
            const id = window.id;
            window.on("focus", () => this.focusOrder.set(id, ++this.focusSequence));
            window.once("closed", () => this.focusOrder.delete(id));
        });
    }

    acquire(boardRoot: string, caller: WebContents): LinkWindowLease {
        const root = BoardRoot.from(boardRoot);
        const live = this.livePages(boardHost(root));
        const callerWindowId = this.windowIdOf(caller);
        if (callerWindowId !== undefined && live.some((page) => page.windowId === callerWindowId)) {
            return { target: caller, release: () => undefined };
        }
        const selected = [...live].sort((a, b) =>
            (this.focusOrder.get(b.windowId) ?? 0) - (this.focusOrder.get(a.windowId) ?? 0)
            || a.windowId - b.windowId
            || (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0))[0];
        if (selected) return { target: selected.host, pageId: selected.pageId, release: () => undefined };
        return this.reserve(root.key, caller);
    }

    /** Restore and focus the chosen window when it is not the caller's. */
    reveal(target: WebContents, caller: WebContents): void {
        if (target === caller || target.isDestroyed()) return;
        const window = BrowserWindow.fromWebContents(target);
        if (!window || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    }

    private reserve(key: string, caller: WebContents): LinkWindowLease {
        let entry = this.pending.get(key);
        if (entry && this.windowIdOf(entry.target) === undefined) {
            this.pending.delete(key);
            entry = undefined;
        }
        if (!entry) {
            entry = { target: caller, refs: 0 };
            this.pending.set(key, entry);
        }
        const held = entry;
        held.refs++;
        let released = false;
        return {
            target: held.target,
            release: () => {
                if (released) return;
                released = true;
                if (--held.refs <= 0 && this.pending.get(key) === held) this.pending.delete(key);
            },
        };
    }

    /** Main-frame registrations of this board in live, renderer-ready windows. Stale entries are skipped. */
    private livePages(host: string): LiveBoardPage[] {
        const pages: LiveBoardPage[] = [];
        for (const [key, registration] of boardFrameRegistry.entries()) {
            if (!key.endsWith("/main") || registration.boardHost !== host || !registration.pageId) continue;
            const windowId = this.windowIdOf(registration.host);
            if (windowId !== undefined) pages.push({ windowId, host: registration.host, pageId: registration.pageId });
        }
        return pages;
    }

    /** The id of the renderer-ready app window that owns `webContents`, or undefined when it is gone or not ready. */
    private windowIdOf(webContents: WebContents): number | undefined {
        if (webContents.isDestroyed()) return undefined;
        const window = BrowserWindow.fromWebContents(webContents);
        if (!window || window.isDestroyed()) return undefined;
        return openWindows.findWindowDataByWindow(window)?.rendererReady ? window.id : undefined;
    }
}

export const boardLinkWindowRouter = new BoardLinkWindowRouter();
