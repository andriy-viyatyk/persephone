import path from "node:path";
import * as fs from "node:fs/promises";
import { createRequire } from "node:module";
import { errMessage } from "../shared/utils";
import { isWindows } from "../shared/platform";
import { isAppExecutionAlias } from "../shared/windows-executable-lookup";
import { isTerminalSize, type TerminalErrorCode, type TerminalOpenOptions } from "./terminal-messages";
import { detectShells, homeDirectory } from "./shells";
import type { IPty } from "./session-types";

interface NodePty { spawn(file: string, args: string[], options: Record<string, unknown>): IPty }

export type ShellDialect = "posix" | "powershell" | "cmd";

export interface ShellLaunch {
    executable: string;
    args: string[];
    cwd: string;
    env: Record<string, string | undefined>;
    cols: number;
    rows: number;
    /** Null for an absolute-path shell. */
    shellId: string | null;
    label: string;
    dialect: ShellDialect | undefined;
    /** The shell runs the bundled integration script; `opened` waits for the first prompt marker. */
    integration: boolean;
}

export type LaunchResult = { ok: true; launch: ShellLaunch } | { ok: false; code: TerminalErrorCode; message: string };

function shellDialect(entry: { id: string; executable: string }): ShellDialect | undefined {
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
    if (!isTerminalSize(value.cols) || !isTerminalSize(value.rows)) throw new Error("Terminal dimensions must be positive integers up to 65535.");
    if (value.shell !== undefined && (typeof value.shell !== "string" || !value.shell.trim() || value.shell.includes("\0"))) throw new Error("Invalid shell selector.");
    if (value.args !== undefined && (!Array.isArray(value.args) || !value.args.every((argument) => typeof argument === "string" && !argument.includes("\0")))) throw new Error("Invalid shell arguments.");
    if (value.cwd !== undefined && (typeof value.cwd !== "string" || value.cwd.includes("\0"))) throw new Error("Invalid working directory.");
    if (value.env !== undefined && (!value.env || typeof value.env !== "object" || Array.isArray(value.env) || Object.entries(value.env).some(([key, entry]) => !key || key.includes("\0") || key.includes("=") || typeof entry !== "string" || entry.includes("\0")))) throw new Error("Invalid environment overlay.");
    if (value.shellIntegration !== undefined && typeof value.shellIntegration !== "boolean") throw new Error("shellIntegration must be a boolean.");
}

/** PowerShell gets the script as readable text, so no script file is loaded and the execution policy does not apply.
 *  Not `-EncodedCommand`: security tools warn about it. The text is about 3500 characters; a command line holds 32767. */
async function powershellIntegrationArgs(directory: string): Promise<string[]> {
    const script = await fs.readFile(path.join(directory, "powershell.ps1"), "utf8");
    return ["-NoExit", "-Command", script.replace(/^\uFEFF/, "")];
}

function failure(code: TerminalErrorCode, message: string): LaunchResult {
    return { ok: false, code, message };
}

/** Validates the open options and resolves the shell, arguments, cwd and env. Spawns nothing. */
export async function resolveLaunch(options: TerminalOpenOptions, integrationDirectory: string): Promise<LaunchResult> {
    try { validateOpen(options); }
    catch (error) { return failure("invalid-open", errMessage(error, "Invalid terminal options.")); }
    let detected: Awaited<ReturnType<typeof detectShells>>;
    try { detected = await detectShells(); }
    catch (error) { return failure("no-shell", errMessage(error, "No local shell is available.")); }
    const { result, entries } = detected;
    const selected = options.shell ?? result.defaultId;
    const listedEntry = entries.find((item) => item.id === selected);
    const pathShell = !listedEntry && (isWindows ? path.win32.isAbsolute(selected) : path.isAbsolute(selected));
    const entry = listedEntry ?? (pathShell ? { id: selected, label: path.basename(selected), executable: selected, args: options.args ?? [] } : undefined);
    if (!entry) return failure("no-shell", `Shell "${selected}" is not available.`);
    if (listedEntry && options.args !== undefined) return failure("invalid-open", "args may only be used with an absolute shell path.");
    try {
        const executableStat = await fs.stat(entry.executable);
        if (!executableStat.isFile()) return failure("no-shell", "The selected shell executable is unavailable.");
        if (!isWindows && !(executableStat.mode & 0o111)) return failure("no-shell", "The selected shell is not executable.");
    } catch (error) {
        if (!isAppExecutionAlias(entry.executable)) return failure("no-shell", errMessage(error, "The selected shell executable is unavailable."));
    }
    if (options.cwd) {
        let cwdStat: Awaited<ReturnType<typeof fs.stat>>;
        try { cwdStat = await fs.stat(options.cwd); }
        catch (error) { return failure("invalid-open", errMessage(error, "The working directory is unavailable.")); }
        if (!cwdStat.isDirectory()) return failure("invalid-open", "The working directory must be an existing directory.");
    }
    let integration = options.shellIntegration !== false && !pathShell && options.args === undefined
        && (entry.id === "bash" || entry.id.endsWith("/bash") || entry.id === "pwsh" || entry.id === "powershell");
    let args = [...entry.args, ...(pathShell ? options.args ?? [] : [])];
    if (integration && entry.id.endsWith("bash")) args = ["--rcfile", path.join(integrationDirectory, "bash.sh")];
    if (integration && (entry.id === "pwsh" || entry.id === "powershell")) {
        // entry.args is ["-NoLogo"]; the shell loads the user's profiles itself.
        try { args = [...entry.args, ...await powershellIntegrationArgs(integrationDirectory)]; }
        catch { integration = false; } // A missing script leaves a plain shell, not a failed open.
    }
    return {
        ok: true,
        launch: {
            executable: entry.executable, args,
            cwd: options.cwd ?? homeDirectory(),
            env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env },
            cols: options.cols, rows: options.rows,
            shellId: pathShell ? null : entry.id,
            label: entry.label,
            dialect: shellDialect(entry),
            integration,
        },
    };
}

/** Loads node-pty from the package directory and starts the process; throws when the shell cannot start. */
export function spawnPty(launch: ShellLaunch, packageDirectory: string): IPty {
    const ptyModule = createRequire(path.join(packageDirectory, "package.json"))(packageDirectory) as NodePty;
    return ptyModule.spawn(launch.executable, launch.args, { name: "xterm-256color", cols: launch.cols, rows: launch.rows, cwd: launch.cwd, env: launch.env });
}
