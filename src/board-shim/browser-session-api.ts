import type {
    BoardBrowserSessionEvent,
    BoardBrowserSessionOpenOptions,
    BoardBrowserSessionState,
} from "../shared/board/board-browser-session-api";
import type { BrowserSessionAttention } from "../shared/browser-session/browser-session-types";
import { codedError } from "../shared/coded-error";
import { Listeners } from "./primitives";
import type { MainPortChannel } from "./main-port-channel";

type SessionApp = Record<string, (...args: unknown[]) => Promise<unknown>>;

export interface BoardBrowserSession {
    readonly state: Readonly<BoardBrowserSessionState>;
    /** Declared methods of the site script's model: `await s.app.status(a, b)`. */
    readonly app: SessionApp;
    call(method: string, args?: unknown[], options?: { timeoutMs?: number }): Promise<unknown>;
    show(options?: { message?: string }): Promise<void>;
    hide(): Promise<void>;
    openInBrowserTab(): Promise<{ sameProfile: boolean }>;
    close(): Promise<void>;
    onNavigate(callback: (state: Readonly<BoardBrowserSessionState>) => void): () => void;
    onAttention(callback: (attention: BrowserSessionAttention | undefined) => void): () => void;
    onClose(callback: (info: { reason?: string }) => void): () => void;
}

class SessionHandle {
    private state: BoardBrowserSessionState;
    private closed = false;
    private readonly navigate = new Listeners<[BoardBrowserSessionState]>("persephone.browserSession.onNavigate");
    private readonly attention = new Listeners<[BrowserSessionAttention | undefined]>("persephone.browserSession.onAttention");
    private readonly closeListeners = new Listeners<[{ reason?: string }]>("persephone.browserSession.onClose");
    readonly api: BoardBrowserSession;

    constructor(
        private readonly mainPort: MainPortChannel,
        private readonly sessionId: string,
        state: BoardBrowserSessionState,
        private readonly forget: () => void,
    ) {
        this.state = state;
        const snapshot = (): Readonly<BoardBrowserSessionState> =>
            Object.freeze({ ...this.state, ...(this.state.attention ? { attention: { ...this.state.attention } } : {}) });
        const app = new Proxy({}, {
            get: (_target, name) => (typeof name !== "string" || name === "then"
                ? undefined
                : (...args: unknown[]) => this.call(name, args)),
        }) as SessionApp;
        this.api = {
            get state() { return snapshot(); },
            app,
            call: (method, args, options) => this.call(method, args ?? [], options),
            show: async (options) => { this.ensureOpen(); this.state = await this.mainPort.rpc("browserSessionShow", this.sessionId, options); },
            hide: async () => { this.ensureOpen(); this.state = await this.mainPort.rpc("browserSessionHide", this.sessionId); },
            openInBrowserTab: async () => { this.ensureOpen(); return this.mainPort.rpc("browserSessionOpenInBrowserTab", this.sessionId); },
            close: async () => {
                if (this.closed) return;
                await this.mainPort.rpc("browserSessionClose", this.sessionId);
                this.markClosed();
            },
            onNavigate: (callback) => this.navigate.add((state) => callback(Object.freeze({ ...state }))),
            onAttention: (callback) => this.attention.add(callback),
            onClose: (callback) => this.closeListeners.add(callback),
        };
    }

    call(method: string, args: unknown[], options?: { timeoutMs?: number }): Promise<unknown> {
        if (this.closed) return Promise.reject(codedError("not-found", "The browser session is closed."));
        return this.mainPort.rpc("browserSessionCall", this.sessionId, method, args, options);
    }

    apply(event: BoardBrowserSessionEvent): void {
        this.state = event.state;
        if (event.type === "navigate") this.navigate.emit(this.state);
        else if (event.type === "attention") this.attention.emit(this.state.attention);
        else if (event.type === "close") {
            this.markClosed();
            this.closeListeners.emit({ reason: event.reason });
        }
    }

    private markClosed(): void {
        this.closed = true;
        this.forget();
    }

    private ensureOpen(): void {
        if (this.closed) throw codedError("not-found", "The browser session is closed.");
    }
}

export function createBrowserSessionApi(deps: { mainPort: MainPortChannel }) {
    const { mainPort } = deps;
    const handles = new Map<string, SessionHandle>();
    mainPort.on("browserSessionEvent", (event) => handles.get(event.sessionId)?.apply(event));
    return { api: {
        browserSession: {
            async open(id: string, options?: BoardBrowserSessionOpenOptions): Promise<BoardBrowserSession> {
                const { sessionId, state } = await mainPort.rpc("browserSessionOpen", id, options);
                const handle = new SessionHandle(mainPort, sessionId, state, () => handles.delete(sessionId));
                handles.set(sessionId, handle);
                return handle.api;
            },
        },
    } };
}
