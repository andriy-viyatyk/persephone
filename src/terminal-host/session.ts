import path from "node:path";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { openElectronServiceChannel } from "../shared/service-channel-node";
import type { ServiceChannel } from "../shared/service-channel";
import type { WireError } from "../shared/wire-error";
import type { TerminalOpenOptions } from "./terminal-messages";
import { detectShells, homeDirectory } from "./shells";
import { killPty } from "./session-kill";
import type { IPty } from "./session-types";
import { errMessage } from "../shared/utils";
import { isWindows } from "../shared/platform";

interface NodePty { spawn(file: string, args: string[], options: Record<string, unknown>): IPty }
interface SessionMessage { type?: unknown; data?: unknown; cols?: unknown; rows?: unknown }
const MAX_PENDING_BYTES = 1024 * 1024;

function outputChunkEnd(data: string, maxBytes: number): number {
    let bytes = 0;
    let offset = 0;
    while (offset < data.length) {
        const codePoint = data.codePointAt(offset);
        if (codePoint === undefined) break;
        const width = codePoint > 0xffff ? 2 : 1;
        const byteWidth = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : width === 2 ? 4 : 3;
        if (bytes + byteWidth > maxBytes) break;
        bytes += byteWidth;
        offset += width;
    }
    return offset;
}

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

export async function openTerminalSession(channelId: string, port: Electron.MessagePortMain, options: TerminalOpenOptions, packageDirectory: string, integrationDirectory: string, notifyClosed: () => void): Promise<void> {
    const channel: ServiceChannel = openElectronServiceChannel(port, "capability", () => { void close(); });
    let pty: IPty | undefined;
    let closed = false;
    let exited = false;
    let pending = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let openTimer: ReturnType<typeof setTimeout> | undefined;
    let startupOutput = "";
    let openedSent = false;
    let flushing = false;
    let consumerPaused = false;
    let waitingForWritable = false;
    const resumePtyIfWritable = (): void => {
        if (consumerPaused || closed) return;
        if (!channel.writable) {
            pty?.pause();
            if (!waitingForWritable) {
                waitingForWritable = true;
                void channel.whenWritable().then(() => {
                    waitingForWritable = false;
                    resumePtyIfWritable();
                }, () => {
                    waitingForWritable = false;
                    void close();
                });
            }
        } else if (!pending) pty?.resume();
    };
    const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        if (openTimer) clearTimeout(openTimer);
        timer = undefined;
        openTimer = undefined;
    };
    const finish = (reason?: WireError): void => {
        if (closed) return;
        closed = true;
        cleanup();
        channel.close(reason);
        if (pty && !exited) void killPty(pty);
        notifyClosed();
    };
    const sendError = (code: "spawn-failed" | "invalid-message" | "invalid-open" | "no-shell", message: string): void => {
        try { channel.send({ type: "error", code, message }); } catch { /* Consumer disconnected. */ }
        finish({ code, message });
    };
    const flush = async (): Promise<void> => {
        if (flushing || closed || !pending) return;
        flushing = true; cleanup();
        try {
            if (!channel.writable) {
                pty?.pause();
                if (Buffer.byteLength(pending, "utf8") > MAX_PENDING_BYTES) throw new Error("channel-backpressure");
                await channel.whenWritable();
            }
            while (pending && !closed) {
                if (!channel.writable) {
                    pty?.pause();
                    if (Buffer.byteLength(pending, "utf8") > MAX_PENDING_BYTES) throw new Error("channel-backpressure");
                    await channel.whenWritable();
                    continue;
                }
                const end = outputChunkEnd(pending, 4096);
                if (!end) break;
                channel.send({ type: "output", data: pending.slice(0, end) });
                pending = pending.slice(end);
                if (!channel.writable) {
                    pty?.pause();
                    await channel.whenWritable();
                }
            }
            resumePtyIfWritable();
        } catch (error) {
            if (!closed) {
                if (errMessage(error).includes("channel-backpressure")) channel.close({ code: "channel-backpressure", message: "Terminal output exceeded the channel buffer." });
                else channel.close({ code: "handler-closed", message: "Terminal output channel closed." });
                void close();
            }
        } finally { flushing = false; }
    };
    const close = async (): Promise<void> => {
        if (closed) return;
        closed = true; cleanup(); channel.close();
        if (pty && !exited) await killPty(pty);
        notifyClosed();
    };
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
        const integration = options.shellIntegration !== false && !pathShell && options.args === undefined
            && (entry.id === "bash" || entry.id.endsWith("/bash") || entry.id === "pwsh" || entry.id === "powershell");
        let args = [...entry.args, ...(pathShell ? options.args ?? [] : [])];
        if (integration && entry.id.endsWith("bash")) args = ["--rcfile", path.join(integrationDirectory, "bash.sh")];
        if (integration && (entry.id === "pwsh" || entry.id === "powershell")) args = ["-NoLogo", "-NoProfile", "-NoExit", "-File", path.join(integrationDirectory, "powershell.ps1")];
        const env = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env };
        const ptyModule = createRequire(path.join(packageDirectory, "package.json"))(packageDirectory) as NodePty;
        pty = ptyModule.spawn(entry.executable, args, { name: "xterm-256color", cols: options.cols, rows: options.rows, cwd: options.cwd ?? homeDirectory(), env });
        const sendOpened = (integrationReady: boolean): void => {
            if (openedSent || closed) return;
            openedSent = true;
            if (openTimer) clearTimeout(openTimer);
            openTimer = undefined;
            try { channel.send({ type: "opened", shellId: pathShell ? null : entry.id, label: entry.label, shellIntegration: integrationReady, ...(shellDialect(entry) ? { dialect: shellDialect(entry) } : {}) }); }
            catch { void close(); return; }
            pending += startupOutput;
            startupOutput = "";
            if (Buffer.byteLength(pending, "utf8") >= 4096) void flush();
            else if (pending && !timer) timer = setTimeout(() => void flush(), 8);
        };
        if (integration) openTimer = setTimeout(() => sendOpened(false), 2000);
        else sendOpened(false);
        pty.onData((data) => {
            if (closed) return;
            if (!openedSent) {
                startupOutput += data;
                if (startupOutput.includes("\u001b]133;A\u0007")) sendOpened(true);
                else if (Buffer.byteLength(startupOutput, "utf8") > 64 * 1024) sendOpened(false);
                return;
            }
            pending += data;
            if (Buffer.byteLength(pending, "utf8") > MAX_PENDING_BYTES) { channel.close({ code: "channel-backpressure", message: "Terminal output exceeded the channel buffer." }); void close(); return; }
            if (!channel.writable) pty?.pause();
            if (Buffer.byteLength(pending, "utf8") >= 4096) void flush();
            else if (!timer) timer = setTimeout(() => void flush(), 8);
        });
        pty.onExit((event) => {
            if (closed || exited) return;
            exited = true;
            void (async () => {
                if (!openedSent) sendOpened(false);
                await flush();
                if (!closed) { try { channel.send({ type: "exit", exitCode: Number.isFinite(event.exitCode) ? event.exitCode : null, signal: event.signal ?? null }); } catch { /* Consumer disconnected. */ } finish(); }
            })();
        });
        channel.onMessage((raw) => {
            const message = raw as SessionMessage;
            if (message?.type === "input" && typeof message.data === "string") pty?.write(message.data);
            else if (message?.type === "resize" && Number.isInteger(message.cols) && Number(message.cols) > 0 && Number(message.cols) <= 65535 && Number.isInteger(message.rows) && Number(message.rows) > 0 && Number(message.rows) <= 65535) pty?.resize(Number(message.cols), Number(message.rows));
            else if (message?.type === "pause") { consumerPaused = true; pty?.pause(); }
            else if (message?.type === "resume") { consumerPaused = false; resumePtyIfWritable(); }
            else sendError("invalid-message", "Invalid terminal input or resize message.");
        });
        channel.onClose(() => { void close(); });
    } catch (error) {
        if (!closed) sendError("spawn-failed", errMessage(error, "The shell could not be started."));
    }
}
