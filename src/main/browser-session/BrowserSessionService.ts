import { webContents as electronWebContents, type WebContents } from "electron";
import { codedError } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";
import type { BoardFrameSessionId } from "../../shared/board/board-ids";
import { parseTemporarySiteExtensionHost } from "../../shared/temporary-site-extension";
import { isHttpUrl, isNeutralSessionUrl, isUrlWithinSessionHosts } from "../../shared/browser-session/session-hosts";
import type {
    BrowserSessionCloseReason,
    BrowserSessionErrorCode,
    BrowserSessionEvent,
    BrowserSessionOpenOptions,
    BrowserSessionOwner,
    BrowserSessionState,
} from "../../shared/browser-session/browser-session-types";
import type { BrowserSessionPageMethod, RendererRpcMethods } from "../../ipc/renderer-rpc";
import { openWindows } from "../windows/open-windows";
import { WINDOW_READY_TIMEOUT_MS } from "../windows/window-readiness";
import { RENDERER_REQUEST_NO_TIMEOUT, requestRenderer } from "../ipc/renderer-rpc";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { BrowserSessionNavigationLock } from "./BrowserSessionNavigationLock";
import { BrowserSessionWindow } from "./BrowserSessionWindow";

/** Opaque, owner-supplied facts dropped with the record: the injection reader and a context the owner reads back. */
export interface BrowserSessionAttachment {
    readSiteScript?: () => Promise<string>;
    context?: unknown;
}

interface SessionRecord {
    state: BrowserSessionState;
    owner: BrowserSessionOwner;
    window: BrowserSessionWindow;
    lock: BrowserSessionNavigationLock;
    stopOwnerWatch: () => void;
    attachment: BrowserSessionAttachment;
    closing?: Promise<void>;
}

function sessionError(code: BrowserSessionErrorCode, message: string): Error {
    return codedError(code, message);
}

function hostOf(url: string): string {
    try { return new URL(url).host; } catch { return url; }
}

/** Owner of the browser-session registry: state, the hosts/attention rule, event fan-out and lifetime. */
export class BrowserSessionService {
    private readonly records = new Map<string, SessionRecord>();
    private readonly listeners = new Set<(event: BrowserSessionEvent) => void>();

    isSessionWindow(contents: WebContents): boolean {
        return this.sessionIdOf(contents) !== undefined;
    }

    sessionIdOf(contents: WebContents): string | undefined {
        for (const [id, record] of this.records) {
            if (record.window.contents === contents) return id;
        }
        return undefined;
    }

    /** Called by the `browserSessionWindowReady` endpoint of the session renderer. */
    markWindowReady(contents: WebContents): void {
        const id = this.sessionIdOf(contents);
        if (id) this.records.get(id)?.window.markReady();
    }

    subscribe(listener: (event: BrowserSessionEvent) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    async open(
        owner: BrowserSessionOwner,
        options: BrowserSessionOpenOptions,
        attachment: BrowserSessionAttachment = {},
    ): Promise<BrowserSessionState> {
        this.validateOpen(options);
        const host = electronWebContents.fromId(owner.hostWebContentsId);
        if (!host || host.isDestroyed()) throw sessionError("not-found", "The owner window is gone.");
        const id = `bs_${crypto.randomUUID()}`;
        const state: BrowserSessionState = {
            id,
            frameSessionId: owner.frameSessionId,
            ...(owner.pageId ? { pageId: owner.pageId } : {}),
            ownerLabel: owner.label,
            visible: false,
            url: options.url,
            title: "",
            profile: options.profile,
            hosts: [...options.hosts],
            ...(options.message ? { message: options.message } : {}),
        };
        const window = new BrowserSessionWindow(id, {
            onUserClose: () => { void this.finish(id, "user"); },
            onGone: () => { void this.finish(id, "renderer-gone"); },
        });
        const lock = new BrowserSessionNavigationLock(window.contents, {
            isVisible: () => state.visible,
            hosts: () => state.hosts,
            onBlocked: (url) => {
                state.attention = { reason: "navigation-blocked", url };
                this.emit({ type: "attention", state: this.snapshot(state) });
            },
            onNavigated: (url) => {
                state.url = url;
                this.refreshTitle(record);
                this.emit({ type: "navigate", state: this.snapshot(state) });
            },
            onTitle: (title) => {
                state.title = title;
                this.refreshTitle(record);
            },
        });
        const record: SessionRecord = {
            state, owner, window, lock, attachment,
            stopOwnerWatch: onWebContentsGone(host, () => { void this.finish(id, "owner-gone"); }, { events: ["destroyed", "render-process-gone"] }),
        };
        this.records.set(id, record);
        this.refreshTitle(record);
        try {
            await window.ready;
            await requestRenderer("browserSessionOpenPage", { url: options.url, profile: options.profile }, { webContents: window.contents });
        } catch (error: unknown) {
            await this.discard(id);
            throw error;
        }
        if (!this.records.has(id) || record.closing) throw sessionError("not-found", "The session was closed while opening.");
        if (options.visible) this.applyVisible(record, true);
        return this.snapshot(state);
    }

    show(frameSessionId: BoardFrameSessionId, sessionId: string, options?: { message?: string }): BrowserSessionState {
        return this.showRecord(this.require(frameSessionId, sessionId), options);
    }

    hide(frameSessionId: BoardFrameSessionId, sessionId: string): BrowserSessionState {
        return this.hideRecord(this.require(frameSessionId, sessionId));
    }

    close(frameSessionId: BoardFrameSessionId, sessionId: string): Promise<void> {
        this.require(frameSessionId, sessionId);
        return this.finish(sessionId, "owner");
    }

    /** The user acting through Persephone's own UI: any session, no owner check. */
    showByUser(sessionId: string): BrowserSessionState {
        return this.showRecord(this.requireAny(sessionId));
    }

    hideByUser(sessionId: string): BrowserSessionState {
        return this.hideRecord(this.requireAny(sessionId));
    }

    closeByUser(sessionId: string): Promise<void> {
        this.requireAny(sessionId);
        return this.finish(sessionId, "user");
    }

    listAll(): BrowserSessionState[] {
        return this.list();
    }

    async closeOwned(frameSessionId: BoardFrameSessionId, reason: BrowserSessionCloseReason): Promise<void> {
        const ids = [...this.records.values()].filter((record) => record.owner.frameSessionId === frameSessionId).map((record) => record.state.id);
        await Promise.allSettled(ids.map((id) => this.finish(id, reason)));
    }

    get(frameSessionId: BoardFrameSessionId, sessionId: string): BrowserSessionState {
        return this.snapshot(this.require(frameSessionId, sessionId).state);
    }

    list(frameSessionId?: BoardFrameSessionId): BrowserSessionState[] {
        return [...this.records.values()]
            .filter((record) => !record.closing && (frameSessionId === undefined || record.owner.frameSessionId === frameSessionId))
            .map((record) => this.snapshot(record.state));
    }

    /** The endpoint's answer; `not-found` for a session without a script. The reader runs on every call. */
    readSiteScript(sessionId: string): Promise<string> {
        const reader = this.records.get(sessionId)?.attachment.readSiteScript;
        if (!reader) return Promise.reject(sessionError("not-found", "This browser session has no site script."));
        return reader();
    }

    /** Live (not closing) sessions with the owner's opaque context. */
    listWithContext(): Array<{ state: BrowserSessionState; context: unknown }> {
        return [...this.records.values()]
            .filter((record) => !record.closing)
            .map((record) => ({ state: this.snapshot(record.state), context: record.attachment.context }));
    }

    async openInBrowserTab(frameSessionId: BoardFrameSessionId, sessionId: string): Promise<{ pageId?: string; sameProfile: boolean }> {
        const { state } = this.require(frameSessionId, sessionId);
        let target = openWindows.getLastFocusedNormalRenderer();
        if (!target) {
            const created = openWindows.createWindow();
            try {
                await openWindows.waitUntilReady(created.index, { timeoutMs: WINDOW_READY_TIMEOUT_MS });
            } catch {
                throw sessionError("not-found", "No Persephone window is available.");
            }
            target = created.window?.window.webContents;
        }
        if (!target || target.isDestroyed()) throw sessionError("not-found", "No Persephone window is available.");
        const result = await requestRenderer("browserSessionOpenBrowserTab", { url: state.url, profile: state.profile }, { webContents: target });
        openWindows.reveal(target);
        return result;
    }

    /** The seam for site-script calls: a typed request to the session renderer, replied with structured clone (no size cap). */
    requestPage<M extends BrowserSessionPageMethod>(
        frameSessionId: BoardFrameSessionId,
        sessionId: string,
        method: M,
        params: RendererRpcMethods[M]["params"],
        signal?: AbortSignal,
    ): Promise<RendererRpcMethods[M]["result"]> {
        const record = this.require(frameSessionId, sessionId);
        return requestRenderer(method, params, { webContents: record.window.contents }, RENDERER_REQUEST_NO_TIMEOUT, signal);
    }

    async dispose(): Promise<void> {
        await Promise.allSettled([...this.records.keys()].map((id) => this.finish(id, "app-quit")));
    }

    private validateOpen(options: BrowserSessionOpenOptions): void {
        if (typeof options.url !== "string" || !isHttpUrl(options.url)) throw sessionError("invalid-argument", "The session URL must be an http(s) URL.");
        if (!Array.isArray(options.hosts) || options.hosts.length === 0) throw sessionError("invalid-argument", "A session needs at least one declared host.");
        for (const host of options.hosts) {
            try { parseTemporarySiteExtensionHost(host); }
            catch (error: unknown) { throw sessionError("invalid-argument", `Invalid session host: ${errMessage(error)}`); }
        }
        const kind = options.profile?.kind;
        if (kind !== "profile" && kind !== "private" && kind !== "tor") throw sessionError("invalid-argument", "Unknown session profile kind.");
        if (!isUrlWithinSessionHosts(options.url, options.hosts)) {
            throw sessionError("off-hosts", "The session URL is outside the declared hosts.");
        }
    }

    private require(frameSessionId: BoardFrameSessionId, sessionId: string): SessionRecord {
        const record = this.records.get(sessionId);
        if (!record || record.owner.frameSessionId !== frameSessionId || record.closing) throw sessionError("not-found", "Unknown browser session.");
        return record;
    }

    private requireAny(sessionId: string): SessionRecord {
        const record = this.records.get(sessionId);
        if (!record || record.closing) throw sessionError("not-found", "Unknown browser session.");
        return record;
    }

    private showRecord(record: SessionRecord, options?: { message?: string }): BrowserSessionState {
        if (options?.message !== undefined) record.state.message = options.message || undefined;
        this.applyVisible(record, true);
        return this.snapshot(record.state);
    }

    private hideRecord(record: SessionRecord): BrowserSessionState {
        const { url, hosts } = record.state;
        if (!isNeutralSessionUrl(url) && !isUrlWithinSessionHosts(url, hosts)) {
            throw sessionError("off-hosts", "The session page is outside the declared hosts and cannot be hidden.");
        }
        this.applyVisible(record, false);
        return this.snapshot(record.state);
    }

    private snapshot(state: BrowserSessionState): BrowserSessionState {
        return { ...state, hosts: [...state.hosts], ...(state.attention ? { attention: { ...state.attention } } : {}) };
    }

    private applyVisible(record: SessionRecord, visible: boolean): void {
        const { state } = record;
        state.attention = undefined;
        if (state.visible === visible) {
            if (visible) { this.refreshTitle(record); record.window.showWindow(); }
            return;
        }
        state.visible = visible;
        this.refreshTitle(record);
        if (visible) record.window.showWindow(); else record.window.hideWindow();
        this.emit({ type: "visibility", state: this.snapshot(state) });
    }

    private refreshTitle(record: SessionRecord): void {
        const { state } = record;
        const page = `${state.title || hostOf(state.url)} - ${record.owner.label}`;
        record.window.setTitle(state.visible && state.message ? `${state.message} - ${page}` : page);
    }

    /** Removes the record, then destroys the window; idempotent. */
    private finish(sessionId: string, reason: BrowserSessionCloseReason): Promise<void> {
        const record = this.records.get(sessionId);
        if (!record) return Promise.resolve();
        if (record.closing) return record.closing;
        record.closing = (async () => {
            record.stopOwnerWatch();
            record.lock.dispose();
            await record.window.destroy();
            this.records.delete(sessionId);
            this.emit({ type: "close", state: this.snapshot(record.state), reason });
        })();
        return record.closing;
    }

    /** Tears down a half-built session without a close event (open failed). */
    private async discard(sessionId: string): Promise<void> {
        const record = this.records.get(sessionId);
        if (!record) return;
        record.stopOwnerWatch();
        record.lock.dispose();
        this.records.delete(sessionId);
        await record.window.destroy();
    }

    private emit(event: BrowserSessionEvent): void {
        for (const listener of [...this.listeners]) {
            try { listener(event); } catch (error: unknown) { console.error("[browser-session] listener failed:", errMessage(error)); }
        }
        openWindows.send("eBrowserSessionEvent", event);
    }
}

export const browserSessions = new BrowserSessionService();
