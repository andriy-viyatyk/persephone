import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TerminalShells } from "./terminal-messages";
import { isWindows } from "../shared/platform";
import { findWindowsExecutable, windowsPowerShellExecutable, windowsSystemExecutable } from "../shared/windows-executable-lookup";

interface ShellEntry { id: string; label: string; executable: string; args: string[] }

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
        for (const [id, candidates, label, args] of [
            ["pwsh", ["pwsh.exe"], "PowerShell 7", ["-NoLogo"]],
            ["powershell", ["powershell.exe", windowsPowerShellExecutable()], "Windows PowerShell", ["-NoLogo"]],
            ["cmd", ["cmd.exe", windowsSystemExecutable("cmd.exe")], "Command Prompt", []],
        ] as const) {
            const executable = candidates.map((candidate) => findWindowsExecutable(candidate)).find(Boolean);
            if (executable) entries.push({ id, label, executable, args: [...args] });
        }
        const wsl = findWindowsExecutable("wsl.exe");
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
