import path from "node:path";
import { app, MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from "electron";
import { randomUUID } from "node:crypto";
import { codedError } from "../shared/coded-error";
import { PendingRequests } from "../shared/pending-requests";
import { fromWireError } from "../shared/wire-error";
import { MAX_SERVICE_CHANNELS_PER_BOARD, MAX_SERVICE_CHANNELS_PER_SERVICE } from "../shared/capability-limits";
import { PLATFORM_TERMINAL_CAPABILITY_ID } from "../shared/capability-constants";
import type { CapabilityCallerIdentity } from "../shared/capability-contract";
import type { TerminalHostRequest, TerminalHostResponse, TerminalOpenOptions, TerminalShells } from "../terminal-host/terminal-messages";
import type { CapabilityBackendCall, CapabilityBackendChannelOpen } from "./capability-backend";
import type { BoundCapability } from "./capability-router";
import { capabilityRegistry } from "./capability-registry";
import { deliverConsumerPort, type ChannelDelivery } from "./channel-delivery";
import { getNodeHostEntryPath } from "./utils";
import { onWebContentsGone } from "./webcontents-lifetime";

interface TerminalChannelRecord {
    id: string;
    boardKey: string;
    delivery: ChannelDelivery;
    ports: MessagePortMain[];
    signal: AbortSignal;
    abort: () => void;
    removeOwnerListener: () => void;
    closed: boolean;
    listeners: Set<() => void>;
    bound: BoundCapability;
    caller: CapabilityCallerIdentity;
    reauthorize: () => void;
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason ?? codedError("cancelled"));
    return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => finish(signal.reason ?? codedError("cancelled"));
        const finish = (error?: unknown, value?: T): void => {
            signal.removeEventListener("abort", onAbort);
            if (error !== undefined) reject(error);
            else resolve(value as T);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then((value) => finish(undefined, value), (error: unknown) => finish(error));
        if (signal.aborted) onAbort();
    });
}

class TerminalService {
    private process: UtilityProcess | undefined;
    private generation = 0;
    private ready: Promise<void> | undefined;
    private readonly calls = new PendingRequests<unknown, { generation: number }, string>({ nextId: randomUUID, timeoutError: () => codedError("timeout") });
    private readonly channels = new Map<string, TerminalChannelRecord>();
    private readonly pendingByBoard = new Map<string, number>();
    private pendingOpens = 0;
    private disposed = false;
    private removeRegistryListener: (() => void) | undefined;

    initialize(): void {
        this.disposed = false;
        this.removeRegistryListener ??= capabilityRegistry.onChange(() => {
            for (const record of this.channels.values()) {
                try { record.reauthorize(); this.authorize(record.bound, record.caller); }
                catch { this.close(record, "permission-denied", "Terminal permission was revoked."); }
            }
        });
    }

    async call({ bound, method, args, invocation, reauthorize }: CapabilityBackendCall): Promise<unknown> {
        this.authorize(bound, invocation.caller);
        reauthorize();
        if (method !== "shells" || args.length) throw codedError("rejected", "Unknown terminal method.");
        const { generation, process: hostProcess } = await this.ensureHost(invocation.signal);
        reauthorize();
        const requestId = randomUUID();
        const pending = this.calls.create(10000, invocation.signal, { id: requestId, meta: { generation } });
        try { hostProcess.postMessage({ type: "shells-request", generation, requestId } satisfies TerminalHostRequest); }
        catch (error) { this.calls.fail(requestId, error); }
        return pending.promise;
    }

    async openChannel({ bound, method, argument, invocation, delivery, reauthorize }: CapabilityBackendChannelOpen): Promise<{ channelId: string; onClose: (listener: () => void) => () => void }> {
        if (method !== "open" || !delivery) throw codedError("rejected", "Terminal open requires a channel delivery target.");
        this.authorize(bound, invocation.caller);
        reauthorize();
        if (invocation.signal.aborted) throw codedError("cancelled");
        const open = argument as unknown as TerminalOpenOptions;
        const boardKey = bound.caller.kind === "board-page" || bound.caller.kind === "board-service" ? bound.caller.provider : "platform";
        const boardCount = [...this.channels.values()].filter((record) => record.boardKey === boardKey).length;
        if (boardCount + (this.pendingByBoard.get(boardKey) ?? 0) >= MAX_SERVICE_CHANNELS_PER_BOARD
            || this.channels.size + this.pendingOpens >= MAX_SERVICE_CHANNELS_PER_SERVICE) throw codedError("busy", "Too many terminal sessions are open.");
        this.pendingOpens++;
        this.pendingByBoard.set(boardKey, (this.pendingByBoard.get(boardKey) ?? 0) + 1);
        let reserved = true;
        try {
            const { generation, process: hostProcess } = await this.ensureHost(invocation.signal);
            reauthorize();
            if (invocation.signal.aborted) throw codedError("cancelled");
            const id = randomUUID();
            const channelPorts = new MessageChannelMain();
            const record: TerminalChannelRecord = {
                id, boardKey, delivery, ports: [channelPorts.port2], signal: invocation.signal,
                abort: () => this.close(record, "cancelled", "Terminal request was cancelled."),
                removeOwnerListener: () => undefined, closed: false, listeners: new Set(), bound, caller: invocation.caller, reauthorize,
            };
            record.removeOwnerListener = delivery.kind === "service"
                ? delivery.process.onExit(() => this.close(record, "handler-closed", "Terminal owner exited."))
                : onWebContentsGone(delivery.webContents, () => this.close(record, "handler-closed", "Terminal owner was closed."), { events: ["destroyed", "render-process-gone"] });
            invocation.signal.addEventListener("abort", record.abort, { once: true });
            this.channels.set(id, record);
            this.pendingOpens--;
            const remainingBoardOpens = (this.pendingByBoard.get(boardKey) ?? 1) - 1;
            if (remainingBoardOpens) this.pendingByBoard.set(boardKey, remainingBoardOpens);
            else this.pendingByBoard.delete(boardKey);
            reserved = false;
            if (invocation.signal.aborted) throw codedError("cancelled");
            try {
                reauthorize();
                deliverConsumerPort(delivery, id, channelPorts.port1);
                hostProcess.postMessage({ type: "open-session", generation, channelId: id, open, packageDirectory: this.packageDirectory(), integrationDirectory: path.join(app.isPackaged ? global.process.resourcesPath : app.getAppPath(), "assets", "terminal-integration") } satisfies TerminalHostRequest, [channelPorts.port2]);
                record.ports = [];
            } catch (error) {
                this.close(record, "handler-closed", "Terminal channel setup failed.");
                try { channelPorts.port1.close(); channelPorts.port2.close(); } catch { /* A port may have transferred already. */ }
                throw error;
            }
            return { channelId: id, onClose: (listener) => { if (record.closed) listener(); else record.listeners.add(listener); return () => record.listeners.delete(listener); } };
        } finally {
            if (reserved) {
                this.pendingOpens--;
                const remainingBoardOpens = (this.pendingByBoard.get(boardKey) ?? 1) - 1;
                if (remainingBoardOpens) this.pendingByBoard.set(boardKey, remainingBoardOpens);
                else this.pendingByBoard.delete(boardKey);
            }
        }
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.removeRegistryListener?.();
        this.removeRegistryListener = undefined;
        const child = this.process;
        if (!child) return;
        const generation = this.generation;
        try { child.postMessage({ type: "shutdown", generation } satisfies TerminalHostRequest); } catch { /* Host may have exited. */ }
        await Promise.race([new Promise<void>((resolve) => child.once("exit", () => resolve())), new Promise<void>((resolve) => setTimeout(resolve, 2000))]);
        if (child.pid !== undefined) child.kill();
        this.process = undefined;
        this.ready = undefined;
        this.calls.failAll(codedError("handler-closed", "Terminal service is shutting down."));
        for (const record of [...this.channels.values()]) this.close(record, "handler-closed", "Terminal service is shutting down.");
    }

    private async ensureHost(signal: AbortSignal): Promise<{ process: UtilityProcess; generation: number }> {
        if (signal.aborted) throw signal.reason ?? codedError("cancelled");
        if (!this.process || this.process.pid === undefined) {
            const generation = ++this.generation;
            const child = utilityProcess.fork(getNodeHostEntryPath("terminal-host.mjs", "terminal-host"), [], { stdio: "pipe", serviceName: "Persephone terminal host" });
            this.process = child;
            this.ready = new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                    const error = codedError("timeout", "Terminal host did not become ready.");
                    reject(error);
                    child.kill();
                }, 10000);
                child.on("message", (message: unknown) => this.onHostMessage(message, generation, resolve, timer));
                child.once("exit", (code) => {
                    clearTimeout(timer);
                    if (this.process !== child) return;
                    this.process = undefined; this.ready = undefined;
                    const error = codedError("handler-closed", `Terminal host exited (${code}).`);
                    this.calls.failAll(error);
                    for (const record of [...this.channels.values()]) this.close(record, "handler-closed", "Terminal host exited.");
                    reject(error);
                });
            });
            child.postMessage({ type: "initialize", generation } satisfies TerminalHostRequest);
        }
        const child = this.process;
        if (!child || !this.ready) throw codedError("handler-closed");
        await withAbort(this.ready, signal);
        if (signal.aborted || this.disposed || child !== this.process) throw codedError("cancelled");
        return { process: child, generation: this.generation };
    }

    private onHostMessage(raw: unknown, generation: number, ready: () => void, timer: ReturnType<typeof setTimeout>): void {
        const message = raw as TerminalHostResponse;
        if (!message || message.generation !== generation || generation !== this.generation) return;
        if (message.type === "ready") { clearTimeout(timer); ready(); return; }
        if (message.type === "shells-response") {
            if (message.error) this.calls.fail(message.requestId, fromWireError(message.error), (meta) => meta.generation === generation);
            else this.calls.settle(message.requestId, message.result as TerminalShells, (meta) => meta.generation === generation);
            return;
        }
        if (message.type === "session-closed") {
            const record = this.channels.get(message.channelId);
            if (record) this.finish(record);
        }
    }

    private close(record: TerminalChannelRecord, code: string, message: string): void {
        if (record.closed) return;
        try { this.process?.postMessage({ type: "close-session", generation: this.generation, channelId: record.id } satisfies TerminalHostRequest); } catch { /* Host may be exiting. */ }
        for (const port of record.ports) { try { port.close(); } catch { /* Port already closed. */ } }
        void code; void message;
        this.finish(record);
    }

    private finish(record: TerminalChannelRecord): void {
        if (record.closed) return;
        record.closed = true;
        record.signal.removeEventListener("abort", record.abort);
        record.removeOwnerListener();
        this.channels.delete(record.id);
        for (const listener of record.listeners) listener();
        record.listeners.clear();
    }

    private authorize(bound: BoundCapability, caller: CapabilityCallerIdentity): void {
        if (bound.registration.id !== PLATFORM_TERMINAL_CAPABILITY_ID || bound.registration.version !== 1 || bound.registration.origin !== "platform" || caller.kind === "agent") throw codedError("permission-denied");
        if (bound.caller.kind === "platform") return;
        if (!("provider" in bound.caller)) throw codedError("permission-denied");
        const board = capabilityRegistry.board(bound.caller.provider);
        if (!board?.uses?.some((use) => use.id === PLATFORM_TERMINAL_CAPABILITY_ID && use.version === 1)
            || (bound.caller.kind === "board-service" && !board.canStartService)) throw codedError("permission-denied", "The board is not trusted to use the terminal provider.");
    }

    private packageDirectory(): string {
        return app.isPackaged
            ? path.join(process.resourcesPath, "app.asar.unpacked", "node_modules", "node-pty")
            : path.join(app.getAppPath(), "node_modules", "node-pty");
    }
}

export const terminalService = new TerminalService();
