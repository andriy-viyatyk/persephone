import type { MessagePortMain } from "electron";
import { randomUUID } from "node:crypto";
import { openElectronServiceChannel } from "../shared/service-channel-node";
import { isChannelPeerGone, type ServiceChannel } from "../shared/service-channel";
import { CHANNEL_DETACHED_CODE } from "../shared/channel-resume";
import type { WireError } from "../shared/wire-error";
import { errMessage } from "../shared/utils";
import { isTerminalSize, type TerminalErrorCode, type TerminalOpenOptions, type TerminalSessionSummary } from "./terminal-messages";
import { killPty } from "./session-kill";
import type { IPty } from "./session-types";
import { OutputPump } from "./session-output";
import { PtyFlow } from "./pty-flow";
import { ScreenMirror } from "./screen-mirror";
import { resolveLaunch, spawnPty, type ShellDialect } from "./session-launch";
import type { HostSession, SessionRegistry } from "./session-registry";

interface SessionMessage { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown }

/** The shell-integration prompt marker; the first one means the shell is ready and `opened` can go out. */
const STARTUP_PROMPT_MARKER = "\u001b]133;A\u0007";
/** Startup output held for the consumer; past this `opened` is sent without waiting for the marker. */
const STARTUP_BUFFER_LIMIT_BYTES = 64 * 1024;
/** How long an integrated shell may take to print the prompt marker before `opened` is sent anyway. */
const STARTUP_OPEN_TIMEOUT_MS = 2000;
/** A consumer that takes no output for this long after the shell ended loses the rest. */
const EXIT_DRAIN_STALL_MS = 10_000;

export interface TerminalSessionStart {
    channelId: string;
    port: MessagePortMain;
    options: TerminalOpenOptions;
    /** Present for a resumable open: the session then outlives its channel and keeps a screen mirror. */
    ownerKey: string | undefined;
    packageDirectory: string;
    integrationDirectory: string;
    registry: SessionRegistry;
    /** The session ended while this channel was bound. */
    notifyClosed(channelId: string): void;
    /** The channel ended but the session lives on. */
    notifyDetached(channelId: string): void;
}

/**
 * Lifecycle of one session. `exitInfo` (the shell ended) is independent of it: a detached session can already be
 * exited, and a live one is exited between the shell's end and the flush of its `exit` message.
 */
type SessionState =
    | "starting"   // a channel is bound, `opened` not sent yet (validate, spawn, waiting for the prompt marker)
    | "live"       // a channel is bound and `opened` was sent (or the attach is replaying)
    | "detached"   // no channel; the pty and screen mirror survive until attach or owner release
    | "closed";    // ended; every resource released

interface ChannelBinding { readonly channel: ServiceChannel; readonly channelId: string }

/** Answers an attach that cannot proceed on the transferred port: the in-band error, then close. */
export function rejectAttach(port: MessagePortMain, code: TerminalErrorCode, message: string): void {
    const channel = openElectronServiceChannel(port, "capability");
    try { channel.send({ type: "error", code, message }); } catch { /* Consumer disconnected. */ }
    channel.close({ code, message });
}

/** Starts one pty session and registers it. Detach (channel port vanished) keeps a resumable session; every other end kills it. */
export function startTerminalSession(start: TerminalSessionStart): HostSession {
    const session = new TerminalSession(start);
    session.begin();
    return session;
}

/**
 * One terminal host session. Invariant (kept by `bindChannel`, `unbindChannel` and `end`, the only writers of
 * `binding`): `binding` is defined exactly when `state` is `starting` or `live`, so "is this channel still current"
 * is the one test `this.binding?.channel === channel`.
 */
class TerminalSession implements HostSession {
    readonly sessionId = randomUUID();
    readonly ownerKey: string | undefined;
    private state: SessionState = "starting";
    private binding: ChannelBinding | undefined;
    private pty: IPty | undefined;
    /** Resumable sessions only. */
    private mirror: ScreenMirror | undefined;
    private exitInfo: TerminalSessionSummary["exited"] = null;
    private identity: { shellId: string | null; label: string; dialect: ShellDialect | undefined; integrationReady: boolean } =
        { shellId: null, label: "", dialect: undefined, integrationReady: false };
    private cols: number;
    private rows: number;
    private openTimer: ReturnType<typeof setTimeout> | undefined;
    private startupOutput = "";
    private readonly pump: OutputPump;
    private readonly flow = new PtyFlow();

    constructor(private readonly start: TerminalSessionStart) {
        this.ownerKey = start.ownerKey;
        this.cols = start.options.cols;
        this.rows = start.options.rows;
        if (this.ownerKey !== undefined) this.mirror = new ScreenMirror(start.options.cols, start.options.rows, this.flow);
        this.pump = new OutputPump({
            flow: this.flow,
            isClosed: () => this.state === "closed",
            onFatal: (reason) => this.end(reason),
        });
        const channel = openElectronServiceChannel(start.port, "capability");
        this.pump.bind(channel);
        this.bindChannel(channel, start.channelId);
    }

    get channelId(): string | undefined { return this.binding?.channelId; }

    summary(): TerminalSessionSummary {
        return {
            id: this.sessionId, label: this.identity.label, shellId: this.identity.shellId,
            cols: this.cols, rows: this.rows, attached: this.binding !== undefined, exited: this.exitInfo,
        };
    }

    begin(): void {
        if (!this.start.registry.add(this)) { this.sendError("busy", "Too many terminal sessions are open for this page."); return; }
        void this.run();
    }

    closeFromHost(reason: WireError): void { this.end(reason); }

    async attach(port: MessagePortMain, channelId: string, size: { cols: number; rows: number }): Promise<void> {
        const mirror = this.mirror;
        if (this.state === "closed" || !mirror) { try { port.close(); } catch { /* Already closed. */ } return; }
        // Take-over: the old frame's channel ends with channel-detached and the session lives on.
        if (this.binding) this.unbindChannel({ code: CHANNEL_DETACHED_CODE, message: "The terminal was attached by another page." });
        const next = openElectronServiceChannel(port, "capability");
        this.bindChannel(next, channelId);
        this.state = "live";
        if (size.cols !== this.cols || size.rows !== this.rows) this.resizeTo(size.cols, size.rows);
        // Boundary: output from here on is held for the consumer and also queued in the mirror after the marker.
        this.pump.bind(next, true);
        const screen = await mirror.snapshot();
        if (this.binding?.channel !== next) return;
        try { next.send(this.openedMessage(true)); } catch { this.end(); return; }
        await this.pump.sendScreen(screen);
        if (this.binding?.channel !== next) return;
        if (this.exitInfo) await this.reportExit();
    }

    private async run(): Promise<void> {
        try {
            const launched = await resolveLaunch(this.start.options, this.start.integrationDirectory);
            if (!("launch" in launched)) { this.sendError(launched.code, launched.message); return; }
            if (this.state === "closed") return;
            const launch = launched.launch;
            const pty = spawnPty(launch, this.start.packageDirectory);
            this.pty = pty;
            this.flow.start(pty);
            this.identity.shellId = launch.shellId;
            this.identity.label = launch.label;
            this.identity.dialect = launch.dialect;
            if (launch.integration) this.openTimer = setTimeout(() => this.sendOpened(false), STARTUP_OPEN_TIMEOUT_MS);
            else this.sendOpened(false);
            pty.onData((data) => this.onPtyData(data));
            pty.onExit((event) => this.onPtyExit(event));
        } catch (error) {
            if (this.state !== "closed") this.sendError("spawn-failed", errMessage(error, "The shell could not be started."));
        }
    }

    private onPtyData(data: string): void {
        if (this.state === "closed") return;
        try {
            this.mirror?.write(data);
            if (this.state === "starting") {
                this.startupOutput += data;
                if (this.startupOutput.includes(STARTUP_PROMPT_MARKER)) this.sendOpened(true);
                else if (Buffer.byteLength(this.startupOutput, "utf8") > STARTUP_BUFFER_LIMIT_BYTES) this.sendOpened(false);
                return;
            }
            this.pump.push(data);
        } catch (error) {
            // An exception that leaves node-pty's data event would end the host and every terminal in it.
            console.error("Terminal session output failed.", error);
            this.end({ code: "handler-closed", message: errMessage(error, "Terminal output failed.") });
        }
    }

    private onPtyExit(event: { exitCode: number; signal?: number }): void {
        if (this.state === "closed" || this.exitInfo) return;
        this.exitInfo = { exitCode: Number.isFinite(event.exitCode) ? event.exitCode : null, signal: event.signal ?? null };
        this.flow.end();
        // Detached: keep the session with its final screen until a page attaches or the owner is released.
        if (!this.binding) { this.clearTimers(); return; }
        void this.reportExit();
    }

    private async reportExit(): Promise<void> {
        if (this.state === "starting") this.sendOpened(false);
        const binding = this.binding;
        if (!binding || this.pump.holdingOutput) return; // attach is sending the screen; it reports the exit itself
        await this.pump.drain(EXIT_DRAIN_STALL_MS);
        if (this.binding !== binding) return; // ended or taken over while waiting
        try { binding.channel.send({ type: "exit", exitCode: this.exitInfo?.exitCode ?? null, signal: this.exitInfo?.signal ?? null }); } catch { /* Consumer disconnected. */ }
        this.end();
    }

    private sendOpened(integrationReady: boolean): void {
        const binding = this.binding;
        if (this.state !== "starting" || !binding) return;
        this.state = "live";
        this.identity.integrationReady = integrationReady;
        if (this.openTimer) clearTimeout(this.openTimer);
        this.openTimer = undefined;
        try { binding.channel.send(this.openedMessage(false)); }
        catch { this.end(); return; }
        this.pump.push(this.startupOutput);
        this.startupOutput = "";
    }

    private openedMessage(resumed: boolean): Record<string, unknown> {
        const { shellId, label, dialect, integrationReady } = this.identity;
        return {
            type: "opened", shellId, label, shellIntegration: integrationReady,
            ...(dialect ? { dialect } : {}), ...(this.ownerKey !== undefined ? { sessionId: this.sessionId } : {}), ...(resumed ? { resumed: true } : {}),
        };
    }

    private resizeTo(cols: number, rows: number): void {
        this.cols = cols;
        this.rows = rows;
        this.mirror?.resize(cols, rows);
        // The process ended but its exit event has not arrived yet; node-pty refuses the resize.
        if (!this.exitInfo) try { this.pty?.resize(cols, rows); } catch { /* The exit event follows. */ }
    }

    /** Binds one consumer channel and attaches its message and close handlers; events of a channel that is no longer current are ignored. */
    private bindChannel(channel: ServiceChannel, channelId: string): void {
        this.binding = { channel, channelId };
        channel.onMessage((raw) => this.onChannelMessage(channel, raw));
        channel.onClose((reason) => this.onChannelClose(channel, reason));
    }

    private onChannelMessage(channel: ServiceChannel, raw: unknown): void {
        if (this.binding?.channel !== channel) return;
        const message = raw as SessionMessage;
        if (message?.type === "input" && typeof message.data === "string") {
            if (!this.exitInfo) this.pty?.write(message.data);
        }
        else if (message?.type === "resize" && isTerminalSize(message.cols) && isTerminalSize(message.rows)) this.resizeTo(message.cols, message.rows);
        else if (message?.type === "pause") this.pump.setConsumerPaused(true);
        else if (message?.type === "resume") this.pump.setConsumerPaused(false);
        else this.sendError("invalid-message", "Invalid terminal input or resize message.");
    }

    private onChannelClose(channel: ServiceChannel, reason: WireError): void {
        if (this.binding?.channel !== channel) return;
        if (this.ownerKey === undefined || !isChannelPeerGone(reason)) this.end();
        else this.unbindChannel();
    }

    private sendError(code: TerminalErrorCode, message: string): void {
        try { this.binding?.channel.send({ type: "error", code, message }); } catch { /* Consumer disconnected. */ }
        this.end({ code, message });
    }

    /** The bound channel ends but the session lives on: unbind the pump, close the channel if still open, tell main. */
    private unbindChannel(closeReason?: WireError): void {
        const binding = this.binding;
        if (!binding) return;
        this.binding = undefined;
        this.state = "detached";
        this.pump.unbind();
        this.clearTimers();
        this.startupOutput = "";
        binding.channel.close(closeReason);
        this.start.notifyDetached(binding.channelId);
    }

    /** The only way a session ends: closes the channel (with `reason` when given), stops the pty, releases, tells main. */
    private end(reason?: WireError): void {
        if (this.state === "closed") return;
        const binding = this.binding;
        this.state = "closed"; // first: the channel's own close handler below must find the session ended
        this.binding = undefined;
        this.clearTimers();
        binding?.channel.close(reason);
        this.flow.end(); // a paused socket is resumed before the kill
        if (this.pty && !this.exitInfo) void killPty(this.pty);
        this.mirror?.dispose();
        this.mirror = undefined;
        this.start.registry.remove(this);
        if (binding) this.start.notifyClosed(binding.channelId);
    }

    private clearTimers(): void {
        this.pump.clearTimer();
        if (this.openTimer) clearTimeout(this.openTimer);
        this.openTimer = undefined;
    }
}
