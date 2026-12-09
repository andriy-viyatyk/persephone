import path from "node:path";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import type { MessagePortMain } from "electron";
import { openElectronServiceChannel } from "../shared/service-channel-node";
import { isChannelPeerGone, type ServiceChannel } from "../shared/service-channel";
import { CHANNEL_DETACHED_CODE } from "../shared/channel-resume";
import type { WireError } from "../shared/wire-error";
import type { TerminalErrorCode, TerminalOpenOptions, TerminalSessionSummary } from "./terminal-messages";
import { detectShells, homeDirectory } from "./shells";
import { killPty } from "./session-kill";
import type { IPty } from "./session-types";
import { OutputPump } from "./session-output";
import { ScreenMirror } from "./screen-mirror";
import type { HostSession, SessionRegistry } from "./session-registry";
import { errMessage } from "../shared/utils";
import { isWindows } from "../shared/platform";

interface NodePty { spawn(file: string, args: string[], options: Record<string, unknown>): IPty }
interface SessionMessage { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown }

function shellDialect(entry: { id: string; executable: string }): "posix" | "powershell" | "cmd" | undefined {
    if (entry.id.startsWith("wsl:")) return "posix";
    const name = path.basename(entry.executable).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
    if (name === "pwsh" || name === "powershell") return "powershell";
    if (name === "cmd") return "cmd";
    if (["bash", "sh", "zsh", "dash", "ksh"].includes(name)) return "posix";
    return undefined;
}

function validateOpen(value: TerminalOpenOptions): void {
    if (!value || typeof value !== "object" || Object.keys(value).some((key) => !["shell", "connection", "args", "cwd", "env", "cols", "rows", "shellIntegration"].includes(key))) throw new Error("Invalid terminal options.");
    if (Object.prototype.hasOwnProperty.call(value, "connection")) throw new Error("The local terminal provider does not support saved connections.");
    if (!Number.isInteger(value.cols) || value.cols < 1 || value.cols > 65535 || !Number.isInteger(value.rows) || value.rows < 1 || value.rows > 65535) throw new Error("Terminal dimensions must be positive integers up to 65535.");
    if (value.shell !== undefined && (typeof value.shell !== "string" || !value.shell.trim() || value.shell.includes("\0"))) throw new Error("Invalid shell selector.");
    if (value.args !== undefined && (!Array.isArray(value.args) || !value.args.every((argument) => typeof argument === "string" && !argument.includes("\0")))) throw new Error("Invalid shell arguments.");
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || value.cwd.includes("\0"))) throw new Error("Invalid working directory.");
    if (value.env !== undefined && (!value.env || typeof value.env !== "object" || Array.isArray(value.env) || Object.entries(value.env).some(([key, entry]) => !key || key.includes("\0") || key.includes("=") || typeof entry !== "string" || entry.includes("\0")))) throw new Error("Invalid environment overlay.");
    if (value.shellIntegration !== undefined && typeof value.shellIntegration !== "boolean") throw new Error("shellIntegration must be a boolean.");
}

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

/** Answers an attach that cannot proceed on the transferred port: the in-band error, then close. */
export function rejectAttach(port: MessagePortMain, code: TerminalErrorCode, message: string): void {
    const channel = openElectronServiceChannel(port, "capability");
    try { channel.send({ type: "error", code, message }); } catch { /* Consumer disconnected. */ }
    channel.close({ code, message });
}

/** Starts one pty session and registers it. Detach (channel port vanished) keeps a resumable session; every other end kills it. */
export function startTerminalSession(start: TerminalSessionStart): HostSession {
    const { options, ownerKey, registry } = start;
    const resumable = ownerKey !== undefined;
    const sessionId = randomUUID();
    let channelId: string | undefined = start.channelId;
    let channel: ServiceChannel | undefined;
    let pty: IPty | undefined;
    let mirror: ScreenMirror | undefined = resumable ? new ScreenMirror(options.cols, options.rows) : undefined;
    let closed = false;
    let closingByHost = false;
    let exited = false;
    let exitInfo: TerminalSessionSummary["exited"] = null;
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    let startupOutput = "";
    let openedSent = false;
    let shellId: string | null = null;
    let label = "";
    let dialect: ReturnType<typeof shellDialect>;
    let integrationReady = false;
    let cols = options.cols;
    let rows = options.rows;
    const pump = new OutputPump({
        pty: () => pty,
        isClosed: () => closed,
        onFatal: (reason) => { channel?.close(reason); void close(); },
    });
    const cleanup = (): void => {
        pump.clearTimer();
        if (openTimer) clearTimeout(openTimer);
        openTimer = undefined;
    };
    const releaseResources = (): void => {
        mirror?.dispose();
        mirror = undefined;
        registry.remove(session);
    };
    const notifyEnded = (): void => { if (channelId) start.notifyClosed(channelId); };
    const finish = (reason?: WireError): void => {
        if (closed) return;
        closed = true;
        cleanup();
        channel?.close(reason);
        if (pty && !exited) void killPty(pty);
        releaseResources();
        notifyEnded();
    };
    const close = async (): Promise<void> => {
        if (closed) return;
        closed = true; cleanup(); channel?.close();
        releaseResources();
        if (pty && !exited) await killPty(pty);
        notifyEnded();
    };
    const sendError = (code: TerminalErrorCode, message: string): void => {
        try { channel?.send({ type: "error", code, message }); } catch { /* Consumer disconnected. */ }
        finish({ code, message });
    };
    /** The channel's page went away with no close frame: keep the pty and mirror, drop the channel. */
    const detach = (): void => {
        if (closed || !channel) return;
        const endedChannelId = channelId;
        channel = undefined;
        channelId = undefined;
        pump.unbind();
        cleanup();
        openedSent = true;
        startupOutput = "";
        if (endedChannelId) start.notifyDetached(endedChannelId);
    };
    const openedMessage = (resumed: boolean): Record<string, unknown> => ({
        type: "opened", shellId, label, shellIntegration: integrationReady,
        ...(dialect ? { dialect } : {}), ...(resumable ? { sessionId } : {}), ...(resumed ? { resumed: true } : {}),
    });
    const resizeTo = (nextCols: number, nextRows: number): void => {
        cols = nextCols; rows = nextRows;
        mirror?.resize(nextCols, nextRows);
        if (!exited) pty?.resize(nextCols, nextRows);
    };
    /** Attaches the message and close handlers of one channel; events of a channel that is no longer current are ignored. */
    const wire = (current: ServiceChannel): void => {
        current.onMessage((raw) => {
            if (channel !== current) return;
            const message = raw as SessionMessage;
            if (message?.type === "input" && typeof message.data === "string") pty?.write(message.data);
            else if (message?.type === "resize" && Number.isInteger(message.cols) && Number(message.cols) > 0 && Number(message.cols) <= 65535 && Number.isInteger(message.rows) && Number(message.rows) > 0 && Number(message.rows) <= 65535) resizeTo(Number(message.cols), Number(message.rows));
            else if (message?.type === "pause") { pump.setConsumerPaused(true); pty?.pause(); }
            else if (message?.type === "resume") { pump.setConsumerPaused(false); pump.resumeIfWritable(); }
            else sendError("invalid-message", "Invalid terminal input or resize message.");
        });
        current.onClose((reason) => {
            if (channel !== current) return;
            if (closingByHost || !resumable || !isChannelPeerGone(reason)) void close();
            else detach();
        });
    };
    const attach = async (port: MessagePortMain, newChannelId: string, size: { cols: number; rows: number }): Promise<void> => {
        const activeMirror = mirror;
        if (closed || !activeMirror) { try { port.close(); } catch { /* Already closed. */ } return; }
        if (channel) {
            // Take-over: the old frame's channel ends with channel-detached and the session lives on.
            const old = channel;
            const oldChannelId = channelId;
            channel = undefined;
            channelId = undefined;
            pump.unbind();
            old.close({ code: CHANNEL_DETACHED_CODE, message: "The terminal was attached by another page." });
            if (oldChannelId) start.notifyDetached(oldChannelId);
        }
        const next = openElectronServiceChannel(port, "capability");
        channel = next;
        channelId = newChannelId;
        wire(next);
        if (size.cols !== cols || size.rows !== rows) resizeTo(size.cols, size.rows);
        // Boundary: output from here on is held for the consumer and also queued in the mirror after the marker.
        pump.bind(next, true);
        const screen = await activeMirror.snapshot();
        if (channel !== next || closed) return;
        try { next.send(openedMessage(true)); } catch { void close(); return; }
        await pump.sendScreen(screen);
        if (channel !== next || closed) return;
        if (exited) {
            try { next.send({ type: "exit", exitCode: exitInfo?.exitCode ?? null, signal: exitInfo?.signal ?? null }); } catch { /* Consumer disconnected. */ }
            finish();
        }
    };
    const session: HostSession = {
        sessionId, ownerKey,
        get channelId() { return channelId; },
        summary: () => ({ id: sessionId, label, shellId, cols, rows, attached: channel !== undefined, exited: exitInfo }),
        attach,
        closeFromHost: (reason) => { closingByHost = true; channel?.close(reason); void close(); },
    };

    const run = async (): Promise<void> => {
        try {
            try { validateOpen(options); }
            catch (error) { sendError("invalid-open", errMessage(error, "Invalid terminal options.")); return; }
            let detected: Awaited<ReturnType<typeof detectShells>>;
            try { detected = await detectShells(); }
            catch (error) { sendError("no-shell", errMessage(error, "No local shell is available.")); return; }
            const { result, entries } = detected;
            const selected = options.shell ?? result.defaultId;
            const listedEntry = entries.find((item) => item.id === selected);
            const pathShell = !listedEntry && (isWindows ? path.win32.isAbsolute(selected) : path.isAbsolute(selected));
            const entry = listedEntry ?? (pathShell ? { id: selected, label: path.basename(selected), executable: selected, args: options.args ?? [] } : undefined);
            if (!entry) { sendError("no-shell", `Shell "${selected}" is not available.`); return; }
            if (listedEntry && options.args !== undefined) { sendError("invalid-open", "args may only be used with an absolute shell path."); return; }
            try {
                const executableStat = await fs.stat(entry.executable);
                if (!executableStat.isFile()) { sendError("no-shell", "The selected shell executable is unavailable."); return; }
                if (!isWindows && !(executableStat.mode & 0o111)) { sendError("no-shell", "The selected shell is not executable."); return; }
            } catch (error) { sendError("no-shell", errMessage(error, "The selected shell executable is unavailable.")); return; }
            if (options.cwd) {
                let cwdStat: Awaited<ReturnType<typeof fs.stat>>;
                try { cwdStat = await fs.stat(options.cwd); }
                catch (error) { sendError("invalid-open", errMessage(error, "The working directory is unavailable.")); return; }
                if (!cwdStat.isDirectory()) { sendError("invalid-open", "The working directory must be an existing directory."); return; }
            }
            if (closed) return;
            const integration = options.shellIntegration !== false && !pathShell && options.args === undefined
                && (entry.id === "bash" || entry.id.endsWith("/bash") || entry.id === "pwsh" || entry.id === "powershell");
            let args = [...entry.args, ...(pathShell ? options.args ?? [] : [])];
            if (integration && entry.id.endsWith("bash")) args = ["--rcfile", path.join(start.integrationDirectory, "bash.sh")];
            if (integration && (entry.id === "pwsh" || entry.id === "powershell")) args = ["-NoLogo", "-NoProfile", "-NoExit", "-File", path.join(start.integrationDirectory, "powershell.ps1")];
            const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env };
            const ptyModule = createRequire(path.join(start.packageDirectory, "package.json"))(start.packageDirectory) as NodePty;
            pty = ptyModule.spawn(entry.executable, args, { name: "xterm-256color", cols: options.cols, rows: options.rows, cwd: options.cwd ?? homeDirectory(), env });
            shellId = pathShell ? null : entry.id;
            label = entry.label;
            dialect = shellDialect(entry);
            const sendOpened = (ready: boolean): void => {
                if (openedSent || closed || !channel) return;
                openedSent = true;
                integrationReady = ready;
                if (openTimer) clearTimeout(openTimer);
                openTimer = undefined;
                try { channel.send(openedMessage(false)); }
                catch { void close(); return; }
                pump.push(startupOutput);
                startupOutput = "";
            };
            if (integration) openTimer = setTimeout(() => sendOpened(false), 2000);
            else sendOpened(false);
            pty.onData((data) => {
                if (closed) return;
                mirror?.write(data);
                if (!openedSent) {
                    startupOutput += data;
                    if (startupOutput.includes("\u001b]133;A\u0007")) sendOpened(true);
                    else if (Buffer.byteLength(startupOutput, "utf8") > 64 * 1024) sendOpened(false);
                    return;
                }
                pump.push(data);
            });
            pty.onExit((event) => {
                if (closed || exited) return;
                exited = true;
                exitInfo = { exitCode: Number.isFinite(event.exitCode) ? event.exitCode : null, signal: event.signal ?? null };
                // Detached: keep the session with its final screen until a page attaches or the owner is released.
                if (!channel) { cleanup(); return; }
                void (async () => {
                    if (!openedSent) sendOpened(false);
                    await pump.flush();
                    if (closed || !channel) return;
                    try { channel.send({ type: "exit", exitCode: exitInfo?.exitCode ?? null, signal: exitInfo?.signal ?? null }); } catch { /* Consumer disconnected. */ }
                    finish();
                })();
            });
        } catch (error) {
            if (!closed) sendError("spawn-failed", errMessage(error, "The shell could not be started."));
        }
    };

    channel = openElectronServiceChannel(start.port, "capability");
    pump.bind(channel);
    wire(channel);
    if (!registry.add(session)) {
        sendError("busy", "Too many terminal sessions are open for this page.");
        return session;
    }
    void run();
    return session;
}
