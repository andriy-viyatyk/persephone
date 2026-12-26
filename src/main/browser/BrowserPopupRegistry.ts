import { randomUUID } from "node:crypto";
import type { BrowserWindow, WebContents } from "electron";
import { browserGuestKey, parseBrowserGuestKey, type BrowserEvent, type BrowserPopupSnapshot } from "../../ipc/browser-ipc";
import { browserGuests } from "./BrowserGuestRegistry";
import type { UserActivation } from "./user-activation";
import type { BrowserPopupGate } from "./popup-gate";
import { guardPopupUnload } from "./unload-guard";
import type { BrowserContentsAttachment } from "./BrowserGuestRegistry";
import { clearCdpTargetState } from "../cdp/cdp-service";
import { clearNetworkLog } from "../network/network-logger";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

// Keep agent close requests bounded while allowing ordinary beforeunload handlers to run.
const POPUP_CLOSE_TIMEOUT_MS = 3000;
// How long agent input waits for a just-raised popup to draw before it is sent anyway.
const POPUP_FIRST_FRAME_TIMEOUT_MS = 1000;
// A world of its own, so the page's main-world requestAnimationFrame cannot be replaced under it.
const FRAME_PROBE_WORLD_ID = 1789;

/** Resolve after the page draws its next frame (two animation frames), or after the time limit. */
async function waitForNextFrame(contents: WebContents, timeoutMs: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const frame = contents.executeJavaScriptInIsolatedWorld(FRAME_PROBE_WORLD_ID, [{
        code: "new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
    }]).catch((): undefined => undefined);
    const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); });
    try { await Promise.race([frame, limit]); }
    finally { clearTimeout(timer); }
}

interface PopupEntry {
    readonly id: string;
    readonly openerId: string;
    readonly rootKey: string;
    readonly sender: WebContents;
    readonly immediateOpener: WebContents;
    readonly window: BrowserWindow;
    readonly webContents: WebContents;
    readonly activation: UserActivation;
    readonly popups: BrowserPopupGate;
    readonly pageId?: string;
    readonly editorId: string;
    readonly listeners: Array<{ event: string; handler: (...args: never[]) => void }>;
    stopWatchingPopup?: () => void;
    stopWatchingOpener?: () => void;
    stopWatchingSender?: () => void;
    closing?: { resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> };
    removed: boolean;
    windowClosed?: boolean;
}

/** The CDP / network-log key of a popup: `${editorId}/${popupId}`, the same shape as a tab's guest key. */
function popupKey(entry: PopupEntry): string {
    return browserGuestKey(parseBrowserGuestKey(entry.rootKey)?.editorId ?? "", entry.id);
}

/** What a popup window's record tells `page-owner.ts`. */
export interface BrowserPopupInfo {
    readonly popupId: string;
    readonly rootKey: string;
    /** `${editorId}/${popupId}` */
    readonly key: string;
    readonly editorId: string;
    readonly pageId?: string;
    readonly sender: WebContents;
    readonly activation: UserActivation;
}

interface PopupCleanup {
    clearCdpTargetState(key: string): void;
    clearNetworkLog(key: string): void;
}

/** Owns the runtime-only relationship between browser pages and real popup windows. */
export class BrowserPopupRegistry {
    private readonly entries = new Map<string, PopupEntry>();
    private readonly attachmentListeners = new Set<(attachment: BrowserContentsAttachment) => void>();

    constructor(private readonly cleanup: PopupCleanup) {}

    subscribeAttachments(listener: (attachment: BrowserContentsAttachment) => void): () => void {
        this.attachmentListeners.add(listener);
        for (const entry of this.entries.values()) {
            if (this.isLive(entry)) listener(this.attachment(entry, "attach"));
        }
        return () => this.attachmentListeners.delete(listener);
    }

    private attachment(entry: PopupEntry, type: BrowserContentsAttachment["type"]): BrowserContentsAttachment {
        return { type, webContents: entry.webContents, pageId: entry.pageId, editorId: entry.editorId, popupId: entry.id };
    }

    register(args: {
        window: BrowserWindow;
        rootKey: string;
        openerId: string;
        immediateOpener: WebContents;
        sender: WebContents;
        popups: BrowserPopupGate;
    }): string | undefined {
        const { window, rootKey, openerId, immediateOpener, sender, popups } = args;
        const contents = window.webContents;
        if (window.isDestroyed() || contents.isDestroyed() || sender.isDestroyed() || immediateOpener.isDestroyed()) return undefined;
        let id = randomUUID();
        while (this.entries.has(id) || [...browserGuests.entries()].some(([, guest]) => guest.internalTabId === id)) id = randomUUID();
        const rootGuest = browserGuests.get(rootKey);
        const entry: PopupEntry = {
            id, openerId, rootKey, sender, immediateOpener, window, webContents: contents, activation: popups.activation, popups,
            pageId: rootGuest?.pageId, editorId: parseBrowserGuestKey(rootKey)?.editorId ?? "", listeners: [], removed: false,
        };
        this.entries.set(id, entry);
        // An agent's closePopup() keeps its contract: no box, and a refusing page rejects after the deadline.
        guardPopupUnload(window, () => entry.closing !== undefined);
        this.publishAttachment(this.attachment(entry, "attach"));
        const on = (event: string, handler: (...args: never[]) => void): void => {
            (contents as unknown as { on(name: string, callback: (...args: never[]) => void): void }).on(event, handler);
            entry.listeners.push({ event, handler });
        };
        on("did-navigate", (() => this.publish(entry, "popup-changed")) as (...args: never[]) => void);
        on("did-navigate-in-page", ((_event: unknown, _url: string, isMainFrame: boolean) => {
            if (isMainFrame) this.publish(entry, "popup-changed");
        }) as (...args: never[]) => void);
        on("page-title-updated", (() => this.publish(entry, "popup-changed")) as (...args: never[]) => void);
        on("did-start-loading", (() => this.publish(entry, "popup-changed")) as (...args: never[]) => void);
        on("did-stop-loading", (() => this.publish(entry, "popup-changed")) as (...args: never[]) => void);
        window.once("closed", () => {
            entry.windowClosed = true;
            this.remove(entry);
            entry.closing?.resolve();
        });
        entry.stopWatchingPopup = onWebContentsGone(contents, () => {
            this.remove(entry);
            this.closeDescendants(id);
        }, { events: ["destroyed"] });
        entry.stopWatchingOpener = onWebContentsGone(immediateOpener, () => this.closeDescendants(openerId), { events: ["destroyed"] });
        entry.stopWatchingSender = onWebContentsGone(sender, () => this.closeOwned(rootKey, sender), { events: ["destroyed"] });
        this.publish(entry, "popup-opened");
        return id;
    }

    list(rootKey: string, sender: WebContents): BrowserPopupSnapshot[] {
        return [...this.entries.values()]
            .filter(entry => entry.rootKey === rootKey && entry.sender === sender && this.isLive(entry))
            .map(entry => this.snapshot(entry));
    }

    has(id: string, rootKey: string, sender: WebContents): boolean {
        const entry = this.entries.get(id);
        return !!entry && entry.rootKey === rootKey && entry.sender === sender && this.isLive(entry);
    }

    /** The user's "Allow popups" for a popup window that was refused one. */
    allowPopups(id: string, rootKey: string, sender: WebContents): void {
        if (this.has(id, rootKey, sender)) this.entries.get(id)?.popups.grant();
    }

    sendEvent(rootKey: string, sender: WebContents, type: BrowserEvent["type"], data: BrowserEvent["data"]): void {
        const guest = browserGuests.get(rootKey);
        if (guest && guest.senderWebContents === sender) guest.sendEvent(type, data);
    }

    getWebContents(key: string): WebContents | undefined {
        for (const entry of this.entries.values()) {
            if (popupKey(entry) === key && this.isLive(entry)) return entry.webContents;
        }
        return undefined;
    }

    /** The record of a live popup window: its key, root page, host renderer and the popup's own gesture state. */
    findByWebContents(contents: WebContents): BrowserPopupInfo | undefined {
        for (const entry of this.entries.values()) {
            if (entry.webContents !== contents || !this.isLive(entry)) continue;
            return {
                popupId: entry.id, rootKey: entry.rootKey, key: popupKey(entry), editorId: entry.editorId,
                pageId: entry.pageId, sender: entry.sender, activation: entry.activation,
            };
        }
        return undefined;
    }

    async close(id: string, rootKey: string, sender: WebContents): Promise<void> {
        const entry = this.requireEntry(id, rootKey, sender);
        if (entry.closing) return new Promise<void>((resolve, reject) => {
            const existing = entry.closing;
            if (!existing) return reject(new Error("Popup is already closed."));
            const resolvePrevious = existing.resolve;
            const rejectPrevious = existing.reject;
            existing.resolve = () => { resolvePrevious(); resolve(); };
            existing.reject = error => { rejectPrevious(error); reject(error); };
        });
        return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
                if (!entry.closing) return;
                if (entry.windowClosed) entry.closing.resolve();
                else entry.closing.reject(new Error("Popup refused to close before the close deadline."));
            }, POPUP_CLOSE_TIMEOUT_MS);
            entry.closing = {
                timer,
                resolve: () => { clearTimeout(timer); entry.closing = undefined; resolve(); },
                reject: error => { clearTimeout(timer); entry.closing = undefined; reject(error); },
            };
            // The close listener is installed by registration before this request reaches close().
            entry.window.close();
            if (entry.window.isDestroyed()) this.remove(entry);
        });
    }

    /** Bring an owned popup's window to the front and focus its page before agent input. */
    async focus(id: string, rootKey: string, sender: WebContents): Promise<void> {
        const entry = this.requireEntry(id, rootKey, sender);
        const wasFocused = entry.window.isFocused();
        entry.window.focus();
        entry.webContents.focus();
        // A window that was just raised (or just opened) may not have drawn yet, and Chromium routes
        // trusted mouse input by the hit-test data of a drawn frame; until then input is dropped.
        if (!wasFocused) await waitForNextFrame(entry.webContents, POPUP_FIRST_FRAME_TIMEOUT_MS);
    }

    insertText(id: string, rootKey: string, sender: WebContents, text: string): void {
        this.requireEntry(id, rootKey, sender).webContents.insertText(text);
    }

    closeOwned(rootKey: string, sender: WebContents): void {
        for (const entry of [...this.entries.values()]) {
            if (entry.rootKey === rootKey && entry.sender === sender) this.destroy(entry);
        }
    }

    private requireEntry(id: string, rootKey: string, sender: WebContents): PopupEntry {
        const entry = this.entries.get(id);
        if (!entry || entry.rootKey !== rootKey || entry.sender !== sender || !this.isLive(entry)) {
            throw new Error(`Popup "${id}" is unknown, closed, or belongs to another browser page.`);
        }
        return entry;
    }

    private isLive(entry: PopupEntry): boolean {
        return !entry.removed && !entry.window.isDestroyed() && !entry.webContents.isDestroyed();
    }

    private snapshot(entry: PopupEntry): BrowserPopupSnapshot {
        return {
            id: entry.id,
            openerId: entry.openerId,
            url: entry.webContents.isDestroyed() ? "" : entry.webContents.getURL(),
            title: entry.webContents.isDestroyed() ? "" : entry.webContents.getTitle(),
            loading: !entry.webContents.isDestroyed() && entry.webContents.isLoading(),
        };
    }

    private publish(entry: PopupEntry, type: "popup-opened" | "popup-changed" | "popup-closed"): void {
        if (entry.sender.isDestroyed()) return;
        const guest = browserGuests.get(entry.rootKey);
        if (guest && guest.senderWebContents === entry.sender) guest.sendEvent(type, { popup: this.snapshot(entry) });
    }

    private remove(entry: PopupEntry): void {
        if (entry.removed) return;
        entry.removed = true;
        this.publishAttachment(this.attachment(entry, "detach"));
        this.publish(entry, "popup-closed");
        this.entries.delete(entry.id);
        for (const { event, handler } of entry.listeners) {
            if (!entry.webContents.isDestroyed()) {
                (entry.webContents as unknown as { removeListener(name: string, callback: (...args: never[]) => void): void }).removeListener(event, handler);
            }
        }
        entry.stopWatchingPopup?.();
        entry.stopWatchingOpener?.();
        entry.stopWatchingSender?.();
        if (entry.windowClosed) entry.closing?.resolve();
        const key = popupKey(entry);
        this.cleanup.clearCdpTargetState(key);
        this.cleanup.clearNetworkLog(key);
    }

    private publishAttachment(attachment: BrowserContentsAttachment): void {
        for (const listener of this.attachmentListeners) listener(attachment);
    }

    private closeDescendants(openerId: string): void {
        for (const entry of [...this.entries.values()]) {
            if (entry.openerId === openerId) this.destroy(entry);
        }
    }

    private destroy(entry: PopupEntry): void {
        if (entry.removed) return;
        if (!entry.window.isDestroyed()) entry.window.destroy();
        this.remove(entry);
    }
}

export const browserPopups = new BrowserPopupRegistry({ clearCdpTargetState, clearNetworkLog });
