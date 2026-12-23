import fs from "node:fs";
import { codedError } from "../../shared/coded-error";

export const MAX_TERMINAL_ARGV_COUNT = 128;
export const MAX_TERMINAL_ARGV_LENGTH = 32_768;
export function hasControlCharacters(value: string): boolean {
    for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index);
        if (code < 32 || code === 127) return true;
    }
    return false;
}

export type TerminalShell = "default" | "pwsh" | "powershell" | "cmd";

/** A terminal request after the shared checks. */
export interface TerminalRequest { cwd: string; argv?: string[]; shell?: TerminalShell }

export function validateTerminalArgv(value: unknown): string[] | undefined {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_TERMINAL_ARGV_COUNT) {
        throw codedError("invalid-argument", `argv must contain between 1 and ${MAX_TERMINAL_ARGV_COUNT} strings.`);
    }
    const argv: string[] = [];
    let totalLength = 0;
    for (const argument of value) {
        if (typeof argument !== "string" || hasControlCharacters(argument)) {
            throw codedError("invalid-argument", "argv entries must be strings without control characters.");
        }
        totalLength += argument.length;
        argv.push(argument);
    }
    if (!argv[0].trim()) throw codedError("invalid-argument", "argv must start with a non-empty executable.");
    if (totalLength > MAX_TERMINAL_ARGV_LENGTH) {
        throw codedError("invalid-argument", `argv must not exceed ${MAX_TERMINAL_ARGV_LENGTH} characters.`);
    }
    return argv;
}

export function validateTerminalShell(value: unknown): TerminalShell | undefined {
    if (value === undefined) return undefined;
    if (value === "default" || value === "pwsh" || value === "powershell" || value === "cmd") return value;
    throw codedError("invalid-argument", "shell must be default, pwsh, powershell, or cmd.");
}

export function quotePowerShellArgument(value: string): string {
    return `'${value.replace(/'/g, "''")}'`;
}

export function powerShellEncodedCommand(argv: string[]): string {
    const command = `& ${argv.map(quotePowerShellArgument).join(" ")}`;
    return Buffer.from(command, "utf16le").toString("base64");
}

export function quotePosixArgument(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
}

export function posixInteractiveCommand(argv: string[]): string {
    const invocation = argv.map(quotePosixArgument).join(" ");
    return `${invocation}; exec "\${SHELL:-/bin/sh}" -i`;
}

export function commandKind(command: string): string {
    const base = command.replace(/\\/g, "/").split("/").pop() ?? command;
    return base.toLowerCase().replace(/\.exe$/, "");
}

export function validateTerminalCwd(cwd: unknown): string {
    if (typeof cwd !== "string" || !cwd.trim()) throw codedError("invalid-argument", "cwd must be a non-empty folder path.");
    if (!fs.existsSync(cwd)) throw codedError("not-found", `Folder not found: ${cwd}`);
    let stats: fs.Stats;
    try { stats = fs.statSync(cwd); }
    catch { throw codedError("not-found", `Folder not found: ${cwd}`); }
    if (!stats.isDirectory()) throw codedError("not-directory", `Path is not a folder: ${cwd}`);
    return cwd;
}
