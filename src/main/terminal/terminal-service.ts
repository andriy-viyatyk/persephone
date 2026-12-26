import path from "node:path";
import { app, MessageChannelMain, utilityProcess, type MessagePortMain, type UtilityProcess } from "electron";
import { randomUUID } from "node:crypto";
import { codedError } from "../../shared/coded-error";
import { abortable } from "../../shared/abortable";
import { PendingRequests } from "../../shared/pending-requests";
import { fromWireError } from "../../shared/wire-error";
import { MAX_SERVICE_CHANNELS_PER_BOARD, MAX_SERVICE_CHANNELS_PER_SERVICE } from "../../shared/capability-limits";
import { PLATFORM_TERMINAL_CAPABILITY_ID } from "../../shared/capability-constants";
import type { CapabilityCallerIdentity } from "../../shared/capability-contract";
import { isTerminalSize } from "../../terminal-host/terminal-messages";
import type { TerminalAttachOptions, TerminalHostRequest, TerminalHostResponse, TerminalOpenOptions, TerminalSessionSummary, TerminalShells } from "../../terminal-host/terminal-messages";
import type { CapabilityBackendCall, CapabilityBackendChannelOpen } from "../capability/capability-backend";
import { assertCallerUses, type BoundCapability } from "../capability/capability-router";
import { deliverConsumerPort } from "../ipc/channel-delivery";
import { MainChannelTable } from "../ipc/main-channel-table";
import { getAppRootPath, getAssetPath, getNodeHostEntryPath } from "../core/utils";
import { killWhenSpawned } from "../processes/utility-process-kill";
import { applyBoardProcessSandbox } from "../test-mode/board-process-sandbox";
import { isResumableOpen, registerOwnerRelease, shouldDetach } from "../capability-resume/resumable-open";

/** Notifier id under which the platform terminal registers its owner release (one per page). */
const RELEASE_NOTIFIER_ID = "platform-terminal";

interface TerminalChannelRecord {
    id: string;
    ports: MessagePortMain[];
    bound: BoundCapability;
    caller: CapabilityCallerIdentity;
    reauthorize: () => void;
    /** The session outlives this channel: a frame loss detaches instead of killing the pty. */
    resumable: boolean;
}

class TerminalService {
    private process: UtilityProcess | undefined;
    private generation = 0;
    private ready: Promise<void> | undefined;
    private readonly calls = new PendingRequests<unknown, { generation: number }, string>({ nextId: randomUUID, timeoutError: () => codedError("timeout") });
    private readonly channels = new MainChannelTable<TerminalChannelRecord>({
        quota: { perCaller: MAX_SERVICE_CHANNELS_PER_BOARD, perService: MAX_SERVICE_CHANNELS_PER_SERVICE, countPending: true, busyMessage: "Too many terminal sessions are open." },
        authorization: {
            check: (record) => { record.reauthorize(); this.authorize(record.bound, record.caller); },
            onDenied: (record) => this.close(record, "permission-denied", "Terminal permission was revoked."),
        },
    });
    private disposed = false;

    initialize(): void {
        this.disposed = false;
        this.channels.start();
    }

    async call({ bound, method, args, invocation, reauthorize }: CapabilityBackendCall): Promise<unknown> {
        this.authorize(bound, invocation.caller);
        reauthorize();
        if (method === "sessions" && !args.length) return this.sessions(invocation);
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
        if ((method !== "open" && method !== "attach") || !delivery) throw codedError("rejected", "Terminal open requires a channel delivery target.");
        this.authorize(bound, invocation.caller);
        reauthorize();
        if (invocation.signal.aborted) throw codedError("cancelled");
        const resume = isResumableOpen(invocation.resume, bound.registration.methods, method) ? invocation.resume : undefined;
        if (method === "attach" && !resume) throw codedError("rejected", "Terminal attach requires a page that can resume sessions.");
        const open = argument as unknown as TerminalOpenOptions;
        if (method === "attach") this.validateAttach(argument);
        const boardKey = bound.caller.kind === "board-page" || bound.caller.kind === "board-service" ? bound.caller.provider : "platform";
        const reservation = this.channels.reserve({ key: boardKey });
        try {
            const { generation, process: hostProcess } = await this.ensureHost(invocation.signal);
            reauthorize();
            if (invocation.signal.aborted) throw codedError("cancelled");
            const id = randomUUID();
            const channelPorts = new MessageChannelMain();
            const record: TerminalChannelRecord = { id, ports: [channelPorts.port2], bound, caller: invocation.caller, reauthorize, resumable: resume !== undefined };
            const channel = this.channels.add(record, {
                reservation, signal: invocation.signal, delivery, goneEvents: ["destroyed", "render-process-gone"],
                onAbort: () => {
                    if (shouldDetach(record.resumable, invocation.signal.reason)) this.detach(record);
                    else this.close(record, "cancelled", "Terminal request was cancelled.");
                },
                onOwnerGone: (_record, owner) => {
                    if (owner === "window" && record.resumable) this.detach(record);
                    else this.close(record, "handler-closed", owner === "service" ? "Terminal owner exited." : "Terminal owner was closed.");
                },
            });
            try {
                reauthorize();
                deliverConsumerPort(delivery, id, channelPorts.port1);
                if (resume) registerOwnerRelease(resume, RELEASE_NOTIFIER_ID, (ownerKey) => this.releaseOwner(ownerKey));
                const request: TerminalHostRequest = method === "attach" && resume
                    ? { type: "attach-session", generation, channelId: id, attach: argument as unknown as TerminalAttachOptions, ownerKey: resume.key }
                    : { type: "open-session", generation, channelId: id, open, packageDirectory: this.packageDirectory(), integrationDirectory: getAssetPath("terminal-integration"), ...(resume ? { ownerKey: resume.key } : {}) };
                hostProcess.postMessage(request, [channelPorts.port2]);
                record.ports = [];
            } catch (error) {
                this.close(record, "handler-closed", "Terminal channel setup failed.");
                try { channelPorts.port1.close(); channelPorts.port2.close(); } catch { /* A port may have transferred already. */ }
                throw error;
            }
            return { channelId: id, onClose: channel.onClose };
        } finally {
            reservation.release();
        }
    }

    /** Lists the calling page's sessions; no key (a service or platform caller) or no host means none. */
    private async sessions(invocation: CapabilityBackendCall["invocation"]): Promise<{ sessions: TerminalSessionSummary[] }> {
        const resume = invocation.resume;
        if (!resume || !this.process) return { sessions: [] };
        const { generation, process: hostProcess } = await this.ensureHost(invocation.signal);
        const requestId = randomUUID();
        const pending = this.calls.create(10000, invocation.signal, { id: requestId, meta: { generation } });
        try { hostProcess.postMessage({ type: "sessions-request", generation, requestId, ownerKey: resume.key } satisfies TerminalHostRequest); }
        catch (error) { this.calls.fail(requestId, error); }
        return pending.promise as Promise<{ sessions: TerminalSessionSummary[] }>;
    }

    private releaseOwner(ownerKey: string): void {
        const hostProcess = this.process;
        if (!hostProcess) return;
        try { hostProcess.postMessage({ type: "release-owner", generation: this.generation, ownerKey } satisfies TerminalHostRequest); } catch { /* Host may be exiting. */ }
    }

    private validateAttach(argument: Record<string, unknown>): void {
        const { sessionId, cols, rows } = argument;
        if (Object.keys(argument).some((key) => !["sessionId", "cols", "rows"].includes(key)) || typeof sessionId !== "string" || !sessionId || !isTerminalSize(cols) || !isTerminalSize(rows)) {
            throw codedError("rejected", "Invalid terminal attach options.");
        }
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.channels.stop();
        const child = this.process;
        if (!child) return;
        const generation = this.generation;
        try { child.postMessage({ type: "shutdown", generation } satisfies TerminalHostRequest); } catch { /* Host may have exited. */ }
        await Promise.race([new Promise<void>((resolve) => child.once("exit", () => resolve())), new Promise<void>((resolve) => setTimeout(resolve, 2000))]);
        // The exit listener clears the field, so a child still in it has not exited.
        if (this.process === child) killWhenSpawned(child);
        this.process = undefined;
        this.ready = undefined;
        this.calls.failAll(codedError("handler-closed", "Terminal service is shutting down."));
        for (const record of this.channels.records()) this.close(record, "handler-closed", "Terminal service is shutting down.");
    }

    private async ensureHost(signal: AbortSignal): Promise<{ process: UtilityProcess; generation: number }> {
        if (signal.aborted) throw signal.reason ?? codedError("cancelled");
        if (this.disposed) throw codedError("cancelled");
        // A host is in use from the fork until its exit, which clears the field.
        if (!this.process) {
            const generation = ++this.generation;
            const env = { ...process.env };
            applyBoardProcessSandbox(env); // Test instances only: their shells must not use the user's profile and command history.
            const child = utilityProcess.fork(getNodeHostEntryPath("terminal-host.mjs", "terminal-host"), [], { env, stdio: "pipe", serviceName: "Persephone terminal host" });
            this.process = child;
            this.ready = new Promise<void>((resolve, reject) => {
                const timer = setTimeout(() => {
                    const error = codedError("timeout", "Terminal host did not become ready.");
                    reject(error);
                    killWhenSpawned(child); // The exit clears this timer, so the child has not exited.
                }, 10000);
                child.on("message", (message: unknown) => this.onHostMessage(message, generation, resolve, timer));
                child.once("exit", (code) => {
                    clearTimeout(timer);
                    if (this.process !== child) return;
                    this.process = undefined; this.ready = undefined;
                    const error = codedError("handler-closed", `Terminal host exited (${code}).`);
                    this.calls.failAll(error);
                    for (const record of this.channels.records()) this.close(record, "handler-closed", "Terminal host exited.");
                    reject(error);
                });
            });
            child.postMessage({ type: "initialize", generation } satisfies TerminalHostRequest);
        }
        const child = this.process;
        if (!child || !this.ready) throw codedError("handler-closed");
        await abortable(this.ready, signal);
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
        if (message.type === "sessions-response") {
            if (message.error) this.calls.fail(message.requestId, fromWireError(message.error), (meta) => meta.generation === generation);
            else this.calls.settle(message.requestId, message.result, (meta) => meta.generation === generation);
            return;
        }
        if (message.type === "session-detached") {
            // The channel ended (take-over) but the session lives on: finish the record without killing anything.
            const record = this.channels.get(message.channelId);
            if (record) this.detach(record);
            return;
        }
        if (message.type === "session-closed") {
            const record = this.channels.get(message.channelId);
            if (record) this.detach(record);
            return;
        }
        if (message.type === "host-error") {
            // The host could not act on this channel's request: end the record the same way a failed setup does.
            const record = this.channels.get(message.channelId);
            if (record) this.close(record, message.error.code, message.error.message);
        }
    }

    private close(record: TerminalChannelRecord, code: string, message: string): void {
        this.channels.finish(record, () => {
            try { this.process?.postMessage({ type: "close-session", generation: this.generation, channelId: record.id, reason: { code, message } } satisfies TerminalHostRequest); } catch { /* Host may be exiting. */ }
            this.closePorts(record);
        });
    }

    /** The session lives on (take-over, or the page's frame went away): end the record without telling the host to close it. */
    private detach(record: TerminalChannelRecord): void {
        this.channels.finish(record, () => this.closePorts(record));
    }

    private closePorts(record: TerminalChannelRecord): void {
        for (const port of record.ports) { try { port.close(); } catch { /* Port already closed. */ } }
    }

    private authorize(bound: BoundCapability, caller: CapabilityCallerIdentity): void {
        if (bound.registration.id !== PLATFORM_TERMINAL_CAPABILITY_ID || bound.registration.version !== 1 || bound.registration.origin !== "platform" || caller.kind === "agent") throw codedError("permission-denied");
        if (bound.caller.kind === "platform") return;
        if (!assertCallerUses(bound, "The board is not trusted to use the terminal provider.")) throw codedError("permission-denied");
    }

    /**
     * node-pty is native, so it loads from disk outside the bundle. In dev it is under the repository root, not
     * `app.getAppPath()`: that is the build folder when Electron starts from `.vite/build/main.js` (UI-test instances).
     */
    private packageDirectory(): string {
        return app.isPackaged
            ? path.join(process.resourcesPath, "app.asar.unpacked", "node_modules", "node-pty")
            : path.join(getAppRootPath(), "node_modules", "node-pty");
    }
}

export const terminalService = new TerminalService();
