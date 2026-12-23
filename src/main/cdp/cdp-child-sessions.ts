/**
 * The attached frame sessions of one debugger attach. The only code that calls `Target.attachToTarget`:
 * every user of a frame shares one session, and learns when it ends.
 */
import type { WebContents } from "electron";
import type { CdpOwnedFrames } from "../../ipc/browser-ipc";
import type { Cleanup } from "../../shared/disposable-store";
import { errMessage } from "../../shared/utils";
import type { CdpEventHandler } from "./CdpTarget";

const SESSION_NOT_FOUND = "Session with given id not found.";

/** The command was sent and its session ended before the answer, so it may have been delivered. */
export class SessionLostError extends Error {
    constructor() {
        super(SESSION_NOT_FOUND);
        this.name = "SessionLostError";
    }
}

/** The session does not exist: lost (`SessionLostError`) or refused by Chromium (never delivered). */
export function isSessionGone(error: unknown): boolean {
    return /Session with given id not found|No session with given id/.test(errMessage(error));
}

/** The frame replaced its document under a pending command; its session stays. */
export function isDocumentReplaced(error: unknown): boolean {
    return errMessage(error).includes("Inspected target navigated or closed");
}

interface ChildSession {
    targetId: string;
    /** Rejecters of the commands still waiting for an answer. */
    pending: Set<(error: Error) => void>;
}

interface TargetInfo { targetId: string; type: string; parentId?: string }

export class ChildSessions {
    private readonly sessions = new Map<string, ChildSession>();
    private readonly targets = new Map<string, string>();
    private readonly attaching = new Map<string, Promise<string>>();
    /** Sessions that ended while their attach was still pending. */
    private readonly endedEarly = new Set<string>();
    private readonly endListeners = new Set<(sessionId: string) => void>();
    private readonly unsubscribe: () => void;
    private ended = false;

    constructor(private readonly webContents: WebContents, subscribe: (handler: CdpEventHandler) => () => void) {
        this.unsubscribe = subscribe((method, params) => {
            if (method !== "Target.detachedFromTarget") return;
            const sessionId = (params as { sessionId?: unknown } | undefined)?.sessionId;
            if (typeof sessionId !== "string") return;
            if (this.sessions.has(sessionId)) this.finish(sessionId);
            else if (this.attaching.size > 0) this.endedEarly.add(sessionId);
        });
    }

    /** Attaches once; concurrent calls share the promise; a failed attach is not remembered. */
    session(targetId: string): Promise<string> {
        const existing = this.targets.get(targetId);
        if (existing) return Promise.resolve(existing);
        let pending = this.attaching.get(targetId);
        if (!pending) {
            pending = this.attach(targetId).finally(() => {
                this.attaching.delete(targetId);
                // Only a pending attach can ask for them.
                if (this.attaching.size === 0) this.endedEarly.clear();
            });
            this.attaching.set(targetId, pending);
        }
        return pending;
    }

    /** The live session of a target, without attaching. */
    current(targetId: string): string | undefined {
        return this.targets.get(targetId);
    }

    /** Sends on a child session and rejects when that session ends before the answer. */
    send(sessionId: string, method: string, params?: object): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
        const session = this.sessions.get(sessionId);
        // Chromium refuses a session it does not know.
        if (!session) return this.webContents.debugger.sendCommand(method, params, sessionId);
        return new Promise((resolve, reject) => {
            const command = this.webContents.debugger.sendCommand(method, params, sessionId);
            session.pending.add(reject);
            // Both outcomes are handled here, so a command that answers after its session ended is not unhandled.
            command.then(
                (value) => { session.pending.delete(reject); resolve(value); },
                (error: unknown) => { session.pending.delete(reject); reject(error); });
        });
    }

    onEnded(listener: (sessionId: string) => void): Cleanup {
        this.endListeners.add(listener);
        return () => { this.endListeners.delete(listener); };
    }

    /** The frames below the root target (the webContents itself, or the frame of `rootSessionId`), each attached. */
    async ownedFrames(rootSessionId?: string): Promise<CdpOwnedFrames> {
        const info = rootSessionId
            ? await this.send(rootSessionId, "Target.getTargetInfo", {})
            : await this.webContents.debugger.sendCommand("Target.getTargetInfo", {});
        const rootTargetId: unknown = info?.targetInfo?.targetId;
        if (typeof rootTargetId !== "string") return { frames: [] };
        const { targetInfos = [] } = await this.webContents.debugger.sendCommand("Target.getTargets");
        const byId = new Map<string, TargetInfo>((targetInfos as TargetInfo[]).map(item => [item.targetId, item]));
        const isOwned = (target: TargetInfo): boolean => {
            let parentId = target.parentId;
            const seen = new Set<string>();
            while (parentId && !seen.has(parentId)) {
                if (parentId === rootTargetId) return true;
                seen.add(parentId);
                const parent = byId.get(parentId);
                // Target.getTargets spans the whole app: never walk up through a browser tab's
                // webview, or the app window would own every tab's iframes (private tabs included).
                if (!parent || parent.type === "webview") return false;
                parentId = parent.parentId;
            }
            return false;
        };
        const frames: CdpOwnedFrames["frames"] = [];
        for (const target of byId.values()) {
            if (target.type !== "iframe" || !isOwned(target)) continue;
            try {
                const sessionId = await this.session(target.targetId);
                frames.push({ targetId: target.targetId, parentId: target.parentId, sessionId });
            } catch { /* A frame can disappear between enumeration and attach. */ }
        }
        return { rootTargetId, frames };
    }

    /** The debugger session ended: end every session. */
    end(): void {
        if (this.ended) return;
        this.ended = true;
        this.unsubscribe();
        for (const sessionId of [...this.sessions.keys()]) this.finish(sessionId);
        this.endedEarly.clear();
        this.endListeners.clear();
    }

    private async attach(targetId: string): Promise<string> {
        const result = await this.webContents.debugger.sendCommand("Target.attachToTarget", { targetId, flatten: true });
        const sessionId: unknown = result?.sessionId;
        if (typeof sessionId !== "string") throw new Error("CDP did not attach to the frame.");
        if (this.ended || this.endedEarly.delete(sessionId)) throw new SessionLostError();
        this.sessions.set(sessionId, { targetId, pending: new Set() });
        this.targets.set(targetId, sessionId);
        return sessionId;
    }

    /** Runs once per session: a session that is no longer in the map has already ended. */
    private finish(sessionId: string): void {
        const session = this.sessions.get(sessionId);
        if (!session) return;
        this.sessions.delete(sessionId);
        this.targets.delete(session.targetId);
        for (const reject of session.pending) reject(new SessionLostError());
        session.pending.clear();
        for (const listener of [...this.endListeners]) {
            // Runs inside the debugger's message event: a throw there would be uncaught in main.
            try { listener(sessionId); }
            catch (error: unknown) { console.warn(`[cdp] session end listener failed: ${errMessage(error)}`); }
        }
    }
}
