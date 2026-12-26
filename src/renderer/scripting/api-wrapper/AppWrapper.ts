import { mainOwnedRootOfPath } from "../../../shared/ai-vision-main-roots";
import type { IScriptCallContext } from "../ai-vision/root";
import { isAgentCaller } from "../script-origin";
import type { ScriptOrigin } from "../script-origin";
import { agentWindowView } from "./AgentWindowView";
import { scriptUiView } from "./ScriptUiView";
import { app } from "../../api/app";
import { appServiceDescriptors, type AppServiceKey, type AppServiceSurface } from "../../api/app-service-registry";
import { PageCollectionWrapper } from "./PageCollectionWrapper";
import type { PageWrapper } from "./PageWrapper";
import type { EventChannel, EventHandler } from "../../api/events/EventChannel";
import type { IApp, IAppCallOptions } from "../../api/types/app";
import { getAiVision, resolveCall } from "ai-vision";
import { UNBOUNDED_CALL_MAX_LENGTH } from "../../../shared/ai-vision-call-limits";
import { AiRoot } from "../ai-vision/root";
import { isPositiveIntegerTimeout } from "../../../shared/ai-vision-timeout";
import { codedError } from "../../../shared/coded-error";
import type { SourceSessionRequest } from "../../api/pages/page-source-session";

/**
 * Wrap an EventChannel to auto-track subscriptions in the releaseList.
 * When the script scope is disposed, all subscriptions are unsubscribed.
 */
function wrapEventChannel<TEvent extends { handled?: boolean }>(
    channel: EventChannel<TEvent>,
    releaseList: Array<() => void>,
    waitForPageReady = false,
    sourceRequest?: () => SourceSessionRequest,
    scriptCaller?: "agent" | "board",
) {
    /** Always assigned, so a value that the script put there is replaced. */
    const stampCaller = (event: TEvent) => {
        if (scriptCaller && event && typeof event === "object") {
            (event as TEvent & { scriptCaller?: "agent" | "board" }).scriptCaller = scriptCaller;
        }
    };
    return {
        subscribe(handler: EventHandler<TEvent>) {
            const sub = channel.subscribe(handler);
            releaseList.push(sub);
            return sub;
        },
        send(event: TEvent) {
            stampCaller(event);
            return channel.send(event);
        },
        sendAsync(event: TEvent) {
            stampCaller(event);
            if (waitForPageReady && event && typeof event === "object") {
                (event as TEvent & { waitForPageReady?: boolean }).waitForPageReady = true;
            }
            const sourceSession = sourceRequest?.();
            if (sourceSession !== undefined && event && typeof event === "object") {
                const linkData = event as TEvent & { sourceSession?: SourceSessionRequest };
                if (linkData.sourceSession === undefined) linkData.sourceSession = sourceSession;
            }
            return channel.sendAsync(event);
        },
    };
}

/**
 * Recursively wrap app.events namespace. Intercepts subscribe() on
 * EventChannel leaves, passes through namespace objects. The proxy returns
 * a structurally-identical shape to the input, so we type the return as T.
 */
function createEventsProxy<T extends object>(
    target: T,
    releaseList: Array<() => void>,
    /** Given for the two link pipeline channels, so an agent's opens carry its request. */
    sourceRequest: () => SourceSessionRequest,
    scriptCaller: "agent" | "board" | undefined,
): T {
    return new Proxy(target, {
        get(obj, prop) {
            const value = (obj as Record<PropertyKey, unknown>)[prop];
            if (value && typeof value === "object") {
                // EventChannel leaf — has subscribe method
                if (typeof (value as { subscribe?: unknown }).subscribe === "function") {
                    return wrapEventChannel(
                        value as EventChannel<{ handled?: boolean }>,
                        releaseList,
                        prop === "openRawLink",
                        prop === "openRawLink" || prop === "openLink" ? sourceRequest : undefined,
                        prop === "openRawLink" || prop === "openLink" ? scriptCaller : undefined,
                    );
                }
                // Namespace object — recurse
                return createEventsProxy(value as object, releaseList, sourceRequest, scriptCaller);
            }
            return value;
        },
    });
}

/** `app.capabilities` for an agent: every `invoke` carries the caller's "session only" request. */
function agentCapabilitiesView(
    capabilities: typeof app.capabilities,
    sourceRequest: () => SourceSessionRequest,
): typeof app.capabilities {
    return new Proxy({} as typeof app.capabilities, {
        get: (_target, property) => {
            // The descriptor is registered on the real instance, as for `fs`.
            if (property === "aiVision") return getAiVision(capabilities);
            const value = Reflect.get(capabilities, property);
            if (typeof value !== "function") return value;
            if (property !== "invoke") return value.bind(capabilities);
            return (id: string, payload: unknown, opts?: object) =>
                value.call(capabilities, id, payload, { ...opts, sourceSession: sourceRequest() });
        },
    });
}

/**
 * Safe wrapper around App for script access.
 * Mirrors the IApp interface from api/types/app.d.ts. Service members are descriptor-backed;
 * the compile-time check at the bottom protects the remaining fixed members.
 *
 * - Most sub-interfaces (settings, fs, ui, etc.) pass through directly —
 *   they expose only the safe public .d.ts surface.
 * - `pages` is wrapped to return PageWrapper instances.
 * - `events` is wrapped to auto-track subscriptions for cleanup.
 */
class AppWrapperImplementation {
    private readonly _pages: PageCollectionWrapper;
    private _events: unknown;
    private _fs?: typeof app.fs;
    private readonly releaseList: Array<() => void>;
    /** `call()` keeps the caller's origin, so a board's script stays a board's. */
    private readonly callerOrigin: ScriptOrigin;
    private readonly pageDialogs: IScriptCallContext["pageDialogs"];
    private readonly modelReads: IScriptCallContext["modelReads"];

    constructor(
        releaseList: Array<() => void>,
        private readonly contextPage: PageWrapper | undefined,
        callContext: IScriptCallContext,
    ) {
        this.releaseList = releaseList;
        this.callerOrigin = callContext.origin;
        this.pageDialogs = callContext.pageDialogs;
        this.modelReads = callContext.modelReads;
        this._pages = new PageCollectionWrapper(app.pages, releaseList, callContext, contextPage?.id);
        const agentCaller = isAgentCaller(callContext.origin);
        for (const { key } of appServiceDescriptors) {
            if (key === "fs" || key === "window" || key === "capabilities" || key === "ui") continue;
            Object.defineProperty(this, key, {
                get: () => app[key],
            });
        }
        Object.defineProperty(this, "fs", { get: () => this.getFsFacade() });
        let scriptUi: typeof app.ui | undefined;
        Object.defineProperty(this, "ui", {
            get: () => scriptUi ??= scriptUiView(callContext.origin, contextPage?.id),
        });
        let agentCapabilities: typeof app.capabilities | undefined;
        Object.defineProperty(this, "capabilities", {
            get: () => agentCaller
                ? agentCapabilities ??= agentCapabilitiesView(app.capabilities, () => this._pages.sourceRequest)
                : app.capabilities,
        });
        // An agent caller gets the window view whose `screen` refuses while a visible page is private.
        Object.defineProperty(this, "window", { get: () => agentCaller ? agentWindowView(app.window) : app.window });
    }

    private getFsFacade(): typeof app.fs {
        if (!this._fs) {
            this._fs = new Proxy({} as typeof app.fs, {
                get: (_target, property) => {
                    const filesystem = app.fs;
                    // The descriptor is registered on the real `fs` instance; without this the
                    // call tree sees a plain object and returns `fs.read` as a value instead of calling it.
                    if (property === "aiVision") return getAiVision(filesystem);
                    if (property === "watch") return (...args: Parameters<typeof filesystem.watch>) => {
                        const dispose = filesystem.watch(...args);
                        this.releaseList.push(dispose);
                        return dispose;
                    };
                    const value = Reflect.get(filesystem, property);
                    return typeof value === "function" ? value.bind(filesystem) : value;
                },
            });
        }
        return this._fs;
    }

    get version() {
        return app.version;
    }

    get pages(): PageCollectionWrapper {
        return this._pages;
    }

    get events() {
        if (!this._events) {
            const scriptCaller = isAgentCaller(this.callerOrigin)
                ? this.callerOrigin as "agent" | "board"
                : undefined;
            this._events = createEventsProxy(app.events, this.releaseList, () => this._pages.sourceRequest, scriptCaller);
        }
        return this._events;
    }

    async call(path: string, options?: IAppCallOptions): Promise<unknown> {
        if (options?.timeoutMs !== undefined && !isPositiveIntegerTimeout(options.timeoutMs)) {
            throw new TypeError("app.call() options.timeoutMs must be a positive integer.");
        }
        const mainRoot = mainOwnedRootOfPath(path);
        if (mainRoot) {
            throw new Error(
                `"${mainRoot.name}" is answered by the main process; app.call() resolves this window's tree only. `
                + `Reach it with the MCP call tool${mainRoot.from === "mcp-and-board" ? " or persephone.call() in a board" : ""}.`,
            );
        }
        const request = {
            path,
            hints: "never" as const,
            ...(options?.args !== undefined ? { args: options.args } : {}),
            ...(options && Object.prototype.hasOwnProperty.call(options, "value")
                ? { value: options.value }
                : {}),
            // Same reasoning as the board bridge: a script reads this value in JavaScript,
            // so it does not get the agent-facing default. See UNBOUNDED_CALL_MAX_LENGTH.
            maxLength: options?.maxLength ?? UNBOUNDED_CALL_MAX_LENGTH,
        };
        const callContext = {
            origin: this.callerOrigin, timeoutMs: options?.timeoutMs, maxLength: request.maxLength, pageDialogs: this.pageDialogs,
            modelReads: this.modelReads,
        };
        const result = await resolveCall(new AiRoot(this as unknown as AppWrapper, {
            page: this.contextPage,
            callContext,
        }), request);
        if (result.error) throw result.code ? codedError(result.code, result.error) : new Error(result.error);
        return result.result;
    }

    fetch = app.fetch;

    openRawLink = (href: string, options?: { editor?: string }): Promise<void> =>
        app.openRawLink(href, { editor: options?.editor, sourceSession: this._pages.sourceRequest });

    runAsync = async <TData, TProxy, TResult>(
        fn: (data: TData, proxy: TProxy) => Promise<TResult>,
        data: TData,
        proxyObj?: TProxy
    ): Promise<TResult> => {
        const { runAsync: workerRunAsync } = await import("../worker/WorkerRunner");
        return workerRunAsync(fn, data, proxyObj);
    };
}

export type AppWrapper = AppWrapperImplementation & AppServiceSurface;

export const AppWrapper: {
    new (
        releaseList: Array<() => void>,
        contextPage: PageWrapper | undefined,
        callContext: IScriptCallContext,
    ): AppWrapper;
} = AppWrapperImplementation as unknown as {
    new (
        releaseList: Array<() => void>,
        contextPage: PageWrapper | undefined,
        callContext: IScriptCallContext,
    ): AppWrapper;
};

/**
 * The descriptor table covers service names and is exhaustively checked in the registry.
 * This assertion protects the remaining fixed IApp members whose wrapper behavior is special.
 *
 * `implements IApp` is not usable here. The wrapper deliberately returns richer concrete types
 * than the script-facing interfaces — `pages` yields `PageCollectionWrapper` (whose `PageWrapper`
 * facades are structurally narrower than `IPage`'s), and `events` is an `unknown`-typed lazy
 * proxy — so a structural assertion fails on types that are intentionally mismatched.
 *
 */
type AssertNever<T extends never> = T;
type _AppWrapperCoversFixedIApp = AssertNever<
    Exclude<Exclude<keyof IApp, AppServiceKey>, keyof AppWrapper>
>;
