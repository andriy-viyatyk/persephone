import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TerminalShells } from "./terminal-messages";
import { isWindows } from "../shared/platform";

interface ShellEntry { id: string; label: string; executable: string; args: string[] }

function executableOnPath(name: string): string | undefined {
    const extensions = isWindows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
    for (const directory of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
        for (const extension of extensions) {
            const candidate = path.join(directory, name.includes(".") ? name : `${name}${extension}`);
            try { if (fsSync.statSync(candidate).isFile()) return candidate; } catch { /* Not present. */ }
        }
    }
    return undefined;
}

function resolveExecutable(candidate: string): string | undefined {
    if (!path.isAbsolute(candidate)) return executableOnPath(candidate);
    try { return fsSync.statSync(candidate).isFile() ? candidate : undefined; }
    catch { return undefined; }
}

function run(executable: string, args: string[], timeout: number, encoding?: BufferEncoding): Promise<string> {
    return new Promise((resolve, reject) => execFile(executable, args, { timeout, encoding: encoding ?? "utf8", windowsHide: true }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
    }));
}

export async function detectShells(signal?: AbortSignal): Promise<{ result: TerminalShells; entries: ShellEntry[] }> {
    if (signal?.aborted) throw signal.reason;
    const entries: ShellEntry[] = [];
    if (isWindows) {
        const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
        for (const [id, candidates, label, args] of [
            ["pwsh", ["pwsh.exe", "pwsh"], "PowerShell 7", ["-NoLogo"]],
            ["powershell", ["powershell.exe", path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")], "Windows PowerShell", ["-NoLogo"]],
            ["cmd", ["cmd.exe", path.join(systemRoot, "System32", "cmd.exe")], "Command Prompt", []],
        ] as const) {
            const executable = candidates.map(resolveExecutable).find(Boolean);
            if (executable) entries.push({ id, label, executable, args: [...args] });
        }
        const wsl = executableOnPath("wsl.exe");
        if (wsl) {
            try {
                const output = await run(wsl, ["--list", "--quiet"], 3000, "utf16le");
                for (const distro of output.split(/\r?\n/).map((value) => value.replace(/\0/g, "").trim()).filter(Boolean)) {
                    // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Provider display label carried in the terminal protocol.
                    entries.push({ id: `wsl:${distro}`, label: `${distro} (WSL)`, executable: wsl, args: ["-d", distro] });
                }
            } catch { /* WSL is optional. */ }
        }
        const defaultId = entries.find((entry) => entry.id === "pwsh")?.id ?? entries.find((entry) => entry.id === "powershell")?.id ?? entries[0]?.id;
        // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Protocol error returned by terminal@shells.
        if (!defaultId) throw new Error("No supported local shell is available.");
        return { result: { shells: entries.map(({ id, label }) => ({ id, label })), defaultId }, entries };
    }
    const preferred = process.env.SHELL;
    const paths = new Set<string>();
    if (preferred && path.isAbsolute(preferred)) paths.add(preferred);
    try {
        const configured = await fs.readFile("/etc/shells", "utf8");
        for (const line of configured.split(/\r?\n/)) {
            const value = line.trim();
            if (value && !value.startsWith("#") && path.isAbsolute(value)) paths.add(value);
        }
    } catch { /* /etc/shells is optional. */ }
    for (const executable of paths) {
        try {
            const stat = await fs.stat(executable);
            if (!stat.isFile() || !(stat.mode & 0o111)) continue;
            const id = executable;
            entries.push({ id, label: path.basename(executable), executable, args: [] });
        } catch { /* Ignore unavailable shell entries. */ }
    }
    if (signal?.aborted) throw signal.reason;
    // eslint-disable-next-line vanilla-view/no-hardcoded-ui-strings -- Protocol error returned by terminal@shells.
    if (!entries.length) throw new Error("No executable shell is available in $SHELL or /etc/shells.");
    const defaultId = entries.find((entry) => entry.executable === preferred)?.id ?? entries[0].id;
    return { result: { shells: entries.map(({ id, label }) => ({ id, label })), defaultId }, entries };
}

export function homeDirectory(): string { return os.homedir(); }
