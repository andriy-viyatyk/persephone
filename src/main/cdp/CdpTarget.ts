import { WebContents } from "electron";
import { ResourceScope } from "../core/resource-scope";
import { ChildSessions } from "./cdp-child-sessions";

export type CdpEventHandler = (method: string, params: unknown, sessionId: string | undefined) => void;
export type CdpFeatureTarget =
    | { kind: "app"; webContents?: WebContents; cdp?: CdpTarget; attach: (wc: WebContents) => CdpTarget }
    | { kind: "board"; registration: import("../board-host/BoardFrameRegistry").BoardFrameRegistration; webContents: WebContents; cdp: CdpTarget; attach: (wc: WebContents) => CdpTarget }
    | { kind: "browser"; webContents?: WebContents; cdp?: CdpTarget; attach: (wc: WebContents) => CdpTarget };
type DebuggerMessageHandler = (
    event: Electron.Event,
    method: string,
    params: unknown,
    sessionId: string,
) => void;

interface CdpEventDispatcher {
    handler: DebuggerMessageHandler;
    subscribers: Set<CdpEventHandler>;
}

const targets = new WeakMap<WebContents, CdpTarget>();

/** Owns the shared debugger lifecycle for one WebContents. */
export class CdpTarget {
    public static for(webContents: WebContents): CdpTarget {
        let target = targets.get(webContents);
        if (!target) {
            target = new CdpTarget(webContents);
            targets.set(webContents, target);
        }
        return target;
    }

    private isAttached = false;
    private generation = 0;
    private dispatcher?: CdpEventDispatcher;
    private readonly enabledDomains = new Map<string, Set<string>>();
    private readonly enablingDomains = new Map<string, Map<string, Promise<void>>>();
    private detachHandler?: () => void;
    private attachScope = new ResourceScope("cdp-attach");
    private childSessions?: ChildSessions;

    private constructor(private readonly webContents: WebContents) {}

    public get attached(): boolean {
        return this.isAttached;
    }

    /** Counts attach sessions of this target; it changes every time the debugger attaches again. */
    public get attachGeneration(): number {
        return this.generation;
    }

    public ensureAttached(): boolean {
        if (this.isAttached) return false;
        this.webContents.debugger.attach("1.3");
        this.isAttached = true;
        this.generation++;
        this.attachScope = new ResourceScope("cdp-attach");
        const detachHandler = () => this.handleDetach(detachHandler);
        this.detachHandler = detachHandler;
        this.webContents.debugger.on("detach", detachHandler);
        // Created here so it subscribes before any feature: a session is forgotten before they hear of its end.
        const children = new ChildSessions(this.webContents, (handler) => this.subscribeCdpEvents(handler));
        children.onEnded((sessionId) => this.forgetSession(sessionId));
        this.childSessions = children;
        this.attachScope.add(() => children.end(), "child sessions");
        return true;
    }

    /** Registers feature cleanup for the current attach session. */
    public onDetached(callback: () => void): () => void {
        return this.attachScope.add(() => callback(), "detach");
    }

    /** The frame sessions of the current attach. */
    public get children(): ChildSessions {
        if (!this.childSessions) throw new Error("CDP debugger is not attached.");
        return this.childSessions;
    }

    /** Sends a command; one on a child session rejects when that session ends first. */
    public async send(method: string, params?: object, sessionId?: string): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
        if (sessionId && this.childSessions) return this.childSessions.send(sessionId, method, params);
        return this.webContents.debugger.sendCommand(method, params, sessionId);
    }

    public async enableDomain(domain: "Page" | "Runtime" | "Network", sessionId?: string): Promise<void> {
        const sessionKey = sessionId ?? "";
        let domains = this.enabledDomains.get(sessionKey);
        if (!domains) {
            domains = new Set();
            this.enabledDomains.set(sessionKey, domains);
        }
        if (domains.has(domain)) return;
        let pendingDomains = this.enablingDomains.get(sessionKey);
        if (!pendingDomains) {
            pendingDomains = new Map();
            this.enablingDomains.set(sessionKey, pendingDomains);
        }
        const existing = pendingDomains.get(domain);
        if (existing) return existing;
        const params = domain === "Network"
            ? { maxTotalBufferSize: 20 * 1024 * 1024, maxResourceBufferSize: 1024 * 1024 }
            : {};
        const pending = this.send(`${domain}.enable`, params, sessionId)
            .then(() => { domains.add(domain); })
            .finally(() => { pendingDomains?.delete(domain); });
        pendingDomains.set(domain, pending);
        return pending;
    }

    public subscribeCdpEvents(handler: CdpEventHandler): () => void {
        let dispatcher = this.dispatcher;
        if (!dispatcher) {
            const subscribers = new Set<CdpEventHandler>();
            const messageHandler: DebuggerMessageHandler = (_event, method, params, sessionId) => {
                for (const subscriber of [...subscribers]) subscriber(method, params, sessionId || undefined);
            };
            dispatcher = { handler: messageHandler, subscribers };
            this.dispatcher = dispatcher;
            this.webContents.debugger.on("message", messageHandler);
        }
        dispatcher.subscribers.add(handler);
        let subscribed = true;
        return () => {
            if (!subscribed) return;
            subscribed = false;
            const current = this.dispatcher;
            if (!current) return;
            current.subscribers.delete(handler);
            if (current.subscribers.size === 0) {
                this.removeMessageListener(current.handler);
                if (this.dispatcher === current) this.dispatcher = undefined;
            }
        };
    }

    public detach(): void {
        if (!this.isAttached) return;
        const handler = this.detachHandler;
        try {
            this.webContents.debugger.detach();
        } catch {
            // The debugger may already have detached.
        }
        if (this.isAttached && handler) this.handleDetach(handler);
    }

    private handleDetach(handler: () => void): void {
        if (this.detachHandler !== handler) return;
        this.isAttached = false;
        this.detachHandler = undefined;
        this.attachScope.dispose();
        this.childSessions = undefined;
        this.clearCdpSubscriptions();
        this.enabledDomains.clear();
        this.enablingDomains.clear();
        this.removeDetachListener(handler);
    }

    private forgetSession(sessionId: string): void {
        this.enabledDomains.delete(sessionId);
        this.enablingDomains.delete(sessionId);
    }

    private clearCdpSubscriptions(): void {
        const dispatcher = this.dispatcher;
        if (!dispatcher) return;
        this.removeMessageListener(dispatcher.handler);
        dispatcher.subscribers.clear();
        this.dispatcher = undefined;
    }

    private removeMessageListener(handler: DebuggerMessageHandler): void {
        try {
            if (!this.webContents.isDestroyed()) this.webContents.debugger.removeListener("message", handler);
        } catch {
            // WebContents may already be destroyed.
        }
    }

    private removeDetachListener(handler: () => void): void {
        try {
            if (!this.webContents.isDestroyed()) this.webContents.debugger.removeListener("detach", handler);
        } catch {
            // WebContents may already be destroyed.
        }
    }
}
