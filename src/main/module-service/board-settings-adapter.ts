import { app, type WebContents, type IpcMainEvent } from "electron";
import type { RendererRpcMethods } from "../../ipc/renderer-rpc";
import type { ServiceMainMessage, ServiceParentMessage } from "../../ipc/module-service-channels";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";
import { openWindows } from "../windows/open-windows";
import { requestRenderer, RENDERER_REQUEST_NO_TIMEOUT } from "../ipc/renderer-rpc";
import { isCoded } from "../../shared/coded-error";
import { errMessage } from "../../shared/utils";
import { parseBoardVarRequest } from "../../shared/board/board-var-request";
import { ServiceError, isStartedOrRunning, type ServiceRecord } from "./record";
import type { ModuleServiceProcess } from "./process";
import { SERVICE_REQUEST_DEADLINE_MS } from "../../ipc/module-service-channels";

export interface BoardSettingsSubscription {
    record: ServiceRecord;
    process: ModuleServiceProcess;
    subscriptionId: string;
    webContents?: WebContents;
    lifecycleListeners: Array<() => void>;
}

export interface BoardSettingsAdapterContext {
    isAllowed(record: ServiceRecord): boolean;
    selectRenderer(excluded?: WebContents, signal?: AbortSignal): Promise<WebContents | undefined>;
    /** Whether an app window has finished starting (its pages are restored). */
    isRendererReady(): boolean;
}

type BoardSettingsRequest = Extract<ServiceMainMessage, { kind: "board-settings-get" | "board-settings-subscribe" | "board-settings-unsubscribe" | "board-vars-request" }>;
type SettingsMethod = "serviceSettingsGet" | "serviceSettingsSubscribe" | "serviceSettingsUnsubscribe" | "serviceBoardVar";

interface RendererRequestPolicy {
    /** Time allowed for the whole request (renderer selection plus the call), or "none" when a user prompt can be open. */
    deadlineMs: number | "none";
    /** Fail fast while no app window has finished starting, instead of waiting for one. */
    requireReadyWindow: boolean;
    /** Code reported when the renderer is missing or goes away mid-request. */
    unavailableCode: "service-exited" | "window-unavailable";
}

/** Settings requests wait up to the service request deadline and report a missing renderer as an exited service. */
const SETTINGS_POLICY: RendererRequestPolicy = { deadlineMs: SERVICE_REQUEST_DEADLINE_MS, requireReadyWindow: false, unavailableCode: "service-exited" };
const RENDERER_REQUEST_POLICY: Record<SettingsMethod, RendererRequestPolicy> = {
    serviceSettingsGet: SETTINGS_POLICY,
    serviceSettingsSubscribe: SETTINGS_POLICY,
    serviceSettingsUnsubscribe: SETTINGS_POLICY,
    // Var requests may wait on a modal storage prompt (create or unlock), so they have no deadline. A starting
    // window answers renderer RPC only after it restored its pages, and restoring a board-backed page can need
    // this very service (and its vars): waiting would deadlock startup, so they fail fast with
    // `window-unavailable` while no window is ready (commit 0c50f436).
    serviceBoardVar: { deadlineMs: "none", requireReadyWindow: true, unavailableCode: "window-unavailable" },
};

export class ServiceBoardSettingsAdapter {
    private readonly aborts = new Map<ServiceRecord, Set<AbortController>>();
    private readonly subscriptions = new Map<string, BoardSettingsSubscription>();

    constructor(private readonly context: BoardSettingsAdapterContext) {}

    start(): void {
        app.on("browser-window-created", (_event, window) => {
            window.webContents.once("did-finish-load", (): void => {
                for (const subscription of this.subscriptions.values()) {
                    if (!subscription.webContents) {
                        void this.install(subscription).catch((error: unknown): void => {
                            console.error(`Board settings subscription reinstall failed: ${errMessage(error)}`);
                        });
                    }
                }
            });
        });
    }

    handleChanged(event: IpcMainEvent, change: { subscriptionId: string; id: string; value: unknown }): void {
        if (!change || typeof change.subscriptionId !== "string" || typeof change.id !== "string"
            || !(typeof change.value === "string" || typeof change.value === "boolean"
                || (typeof change.value === "number" && Number.isFinite(change.value)))) return;
        const subscription = [...this.subscriptions.values()].find((candidate) => candidate.subscriptionId === change.subscriptionId);
        if (!subscription || subscription.webContents !== event.sender
            || subscription.record.current !== subscription.process
            || !isStartedOrRunning(subscription.record) || !this.context.isAllowed(subscription.record)) return;
        try {
            subscription.process.postMessage({ kind: "board-settings-changed", subscriptionId: subscription.subscriptionId,
                id: change.id, value: change.value } satisfies ServiceParentMessage);
        } catch { /* The generation check prevents forwarding to a replacement service. */ }
    }

    handle(record: ServiceRecord, process: ModuleServiceProcess, message: BoardSettingsRequest): void {
        process.scope.addOnce("board-settings", (end) => {
            this.settle(record, end.code);
            this.removeForProcess(process);
        });
        void this.handleRequest(record, process, message);
    }

    private settle(record: ServiceRecord, code: string): void {
        for (const controller of this.aborts.get(record) ?? []) controller.abort(new ServiceError(code));
    }

    private removeForProcess(process: ModuleServiceProcess): void {
        for (const subscription of this.subscriptions.values()) {
            if (subscription.process === process) this.remove(subscription);
        }
    }

    private async handleRequest(record: ServiceRecord, process: ModuleServiceProcess, message: BoardSettingsRequest): Promise<void> {
        const post = (kind: "board-settings-response" | "board-vars-response" | "board-settings-subscribe-response" | "board-settings-unsubscribe-response",
            payload: { result?: unknown; error?: { code: string; message: string } } = {}): void => {
            if (record.current !== process) return;
            try { process.postMessage({ kind, requestId: message.requestId, ...payload }); } catch { /* service exited */ }
        };
        try {
            if (typeof message.requestId !== "string" || !message.requestId) throw new ServiceError("service-error", "Malformed board settings request.");
            if (record.current !== process || !isStartedOrRunning(record) || record.stopRequested) throw new ServiceError("service-exited");
            if (!this.context.isAllowed(record)) throw new ServiceError("untrusted");
            if (message.kind === "board-vars-request") {
                const request = parseBoardVarRequest(message.operation, message.args);
                if (!request) throw new ServiceError("service-error", "Malformed board environment variables request.");
                const result = await this.requestRenderer(record, process, "serviceBoardVar", {
                    boardRoot: record.boardRoot, operation: request.operation, args: request.args,
                });
                post("board-vars-response", { result });
                return;
            }
            if (message.kind === "board-settings-get") {
                if (typeof message.id !== "string" || !message.id.trim()) throw new ServiceError("service-error", "Board setting id must be a non-empty string.");
                const result = await this.requestRenderer(record, process, "serviceSettingsGet", { boardRoot: record.boardRoot, id: message.id.trim() });
                if (!(typeof result === "string" || typeof result === "boolean" || (typeof result === "number" && Number.isFinite(result)))) {
                    throw new ServiceError("service-error", "Board setting result must be a finite scalar.");
                }
                post("board-settings-response", { result });
                return;
            }
            if (typeof message.subscriptionId !== "string" || !message.subscriptionId) throw new ServiceError("service-error", "Malformed board settings subscription.");
            if (message.kind === "board-settings-subscribe") {
                const existing = this.subscriptions.get(record.key);
                if (existing && existing.subscriptionId !== message.subscriptionId) throw new ServiceError("service-busy", "A board settings subscription is already active.");
                const subscription = existing ?? { record, process, subscriptionId: message.subscriptionId, lifecycleListeners: [] };
                this.subscriptions.set(record.key, subscription);
                try { await this.install(subscription); }
                catch (error: unknown) { if (!existing) this.remove(subscription); throw error; }
                post("board-settings-subscribe-response");
                return;
            }
            const subscription = this.subscriptions.get(record.key);
            if (subscription?.subscriptionId === message.subscriptionId) {
                try {
                    await this.sendToWebContents(record, process, subscription.webContents, "serviceSettingsUnsubscribe",
                        { boardRoot: record.boardRoot, subscriptionId: message.subscriptionId }).catch((): undefined => undefined);
                } finally { this.remove(subscription); }
            }
            post("board-settings-unsubscribe-response");
        } catch (error: unknown) {
            const serviceError = this.toServiceError(error);
            const kind = message.kind === "board-vars-request" ? "board-vars-response" : message.kind === "board-settings-get" ? "board-settings-response"
                : message.kind === "board-settings-subscribe" ? "board-settings-subscribe-response" : "board-settings-unsubscribe-response";
            post(kind, { error: { code: serviceError.code, message: serviceError.message } });
        }
    }

    private async requestRenderer<M extends SettingsMethod>(record: ServiceRecord, process: ModuleServiceProcess,
        method: M, params: RendererRpcMethods[M]["params"], getRenderer: (signal: AbortSignal) => Promise<WebContents | undefined> | WebContents | undefined = (signal) => this.context.selectRenderer(undefined, signal)): Promise<RendererRpcMethods[M]["result"]> {
        const policy = RENDERER_REQUEST_POLICY[method];
        const deadlineAt = policy.deadlineMs === "none" ? Number.POSITIVE_INFINITY : Date.now() + policy.deadlineMs;
        const abort = new AbortController();
        const controllers = this.aborts.get(record) ?? new Set<AbortController>();
        controllers.add(abort);
        this.aborts.set(record, controllers);
        let stopWatching: (() => void) | undefined;
        try {
            // A policy that requires a ready window fails fast here instead of waiting for a starting window
            // (see the policy table); the page shows a load error the user can retry once the window is up.
            if (policy.requireReadyWindow && !this.context.isRendererReady()) {
                throw new ServiceError("window-unavailable", "Persephone is still starting; try again in a moment.");
            }
            const renderer = await getRenderer(abort.signal);
            abort.signal.throwIfAborted();
            if (!renderer || renderer.isDestroyed()) throw new ServiceError(policy.unavailableCode, "No renderer window is available.");
            if (record.current !== process) throw new ServiceError("service-exited", "The service has exited.");
            const remainingMs = deadlineAt - Date.now();
            if (remainingMs <= 0) throw new ServiceError("service-timeout", "Service request timed out.");
            stopWatching = onWebContentsGone(renderer, () => abort.abort(new ServiceError(policy.unavailableCode, "The renderer became unavailable.")), { repeat: true });
            const result = await requestRenderer(method, params, { webContents: renderer }, policy.deadlineMs === "none" ? RENDERER_REQUEST_NO_TIMEOUT : remainingMs, abort.signal);
            if (record.current !== process) throw new ServiceError("service-exited", "The service has exited.");
            return result;
        } catch (error: unknown) { throw this.toServiceError(error); }
        finally {
            stopWatching?.();
            controllers.delete(abort);
            if (!controllers.size) this.aborts.delete(record);
        }
    }

    private toServiceError(error: unknown): ServiceError {
        if (error instanceof ServiceError) return error;
        if (isCoded(error)) {
            if (error.code === "timeout") return new ServiceError("service-timeout", "Service request timed out.");
            if (error.code === "window-unavailable") return new ServiceError("window-unavailable", errMessage(error, "Renderer is unavailable."));
            if (["method-not-found", "invalid-params", "cancelled"].includes(error.code)) return new ServiceError("service-error", errMessage(error));
            return new ServiceError(error.code, errMessage(error));
        }
        return new ServiceError("service-error", errMessage(error, "Board settings request failed."));
    }

    private async install(subscription: BoardSettingsSubscription, excluded?: WebContents): Promise<void> {
        if (subscription.record.current !== subscription.process || !this.context.isAllowed(subscription.record)) throw new ServiceError("untrusted");
        const renderer = await this.context.selectRenderer(excluded);
        if (!renderer) throw new ServiceError("service-exited", "No renderer window is available.");
        await this.sendToWebContents(subscription.record, subscription.process, renderer, "serviceSettingsSubscribe",
            { boardRoot: subscription.record.boardRoot, subscriptionId: subscription.subscriptionId });
        if (subscription.record.current !== subscription.process) throw new ServiceError("service-exited");
        this.detach(subscription);
        subscription.webContents = renderer;
        const lost = (): void => {
            if (subscription.webContents !== renderer) return;
            this.detach(subscription);
            void this.reinstall(subscription, renderer);
        };
        subscription.lifecycleListeners.push(onWebContentsGone(renderer, lost, { repeat: true }));
    }

    private async reinstall(subscription: BoardSettingsSubscription, previous: WebContents): Promise<void> {
        if (subscription.record.current !== subscription.process
            || this.subscriptions.get(subscription.record.key) !== subscription) return;
        const others = openWindows.liveRenderers({ includeBoardMode: true, readyOnly: false }).some((webContents) => webContents !== previous);
        if (!others && !previous.isDestroyed()) {
            previous.once("did-finish-load", (): void => {
                void this.install(subscription).catch((error: unknown): void => console.error(`Board settings subscription reinstall failed: ${errMessage(error)}`));
            });
            return;
        }
        try { await this.install(subscription, previous); }
        catch (error: unknown) { console.error(`Board settings subscription reinstall failed: ${errMessage(error)}`); }
    }

    private detach(subscription: BoardSettingsSubscription): void {
        for (const dispose of subscription.lifecycleListeners) dispose();
        subscription.lifecycleListeners = [];
        subscription.webContents = undefined;
    }

    private remove(subscription: BoardSettingsSubscription): void {
        if (subscription.webContents && !subscription.webContents.isDestroyed()) {
            void requestRenderer("serviceSettingsUnsubscribe", { boardRoot: subscription.record.boardRoot, subscriptionId: subscription.subscriptionId },
                { webContents: subscription.webContents }, SERVICE_REQUEST_DEADLINE_MS).catch((): undefined => undefined);
        }
        this.detach(subscription);
        if (this.subscriptions.get(subscription.record.key) === subscription) this.subscriptions.delete(subscription.record.key);
    }

    private sendToWebContents<M extends SettingsMethod>(record: ServiceRecord, process: ModuleServiceProcess,
        webContents: WebContents | undefined, method: M, params: RendererRpcMethods[M]["params"]): Promise<RendererRpcMethods[M]["result"]> {
        if (!webContents || webContents.isDestroyed()) throw new ServiceError("service-exited", "The renderer is unavailable.");
        return this.requestRenderer(record, process, method, params, () => webContents);
    }
}
