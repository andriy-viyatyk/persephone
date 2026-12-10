import { spawn } from "child_process";
import path from "node:path";
import { findLinuxExecutable } from "./linux-executable-lookup";
import { posixInteractiveCommand, validateTerminalCwd } from "./terminal-startup-command";

const TERMINAL_CANDIDATES = [
    "x-terminal-emulator",
    "ptyxis",
    "gnome-terminal",
    "kgx",
    "konsole",
    "xfce4-terminal",
    "xterm",
] as const;

function terminalArguments(kind: string, dirPath: string): string[] {
    if (kind === "ptyxis") return ["--new-window", "-d", dirPath];
    if (kind === "gnome-terminal" || kind === "kgx" || kind === "xfce4-terminal") {
        return [`--working-directory=${dirPath}`];
    }
    if (kind === "konsole") return ["--workdir", dirPath];
    return [];
}

function commandKind(executable: string, requested: string): string {
    const kind = path.basename(executable).toLowerCase().replace(/\.exe$/, "");
    if (requested !== "x-terminal-emulator") return kind;
    const aliases = ["ptyxis", "gnome-terminal", "kgx", "konsole", "xfce4-terminal", "xterm"];
    const match = aliases.find((alias) => kind === alias || kind.startsWith(`${alias}.`) || kind.startsWith(`${alias}-`));
    return match ?? "";
}

export function detectLinuxTerminal(): string {
    return TERMINAL_CANDIDATES.find((candidate) => findLinuxExecutable(candidate)) ?? "";
}

export function openLinuxTerminalAt(dirPath: string, command: string, argv?: string[]): Promise<void> {
    validateTerminalCwd(dirPath);
    const executable = findLinuxExecutable(command);
    if (!executable) return Promise.reject(new Error(`Terminal executable not found or not executable: ${command || "(empty)"}`));
    const kind = commandKind(executable, command);
    if (argv && !["ptyxis", "gnome-terminal", "kgx", "konsole", "xfce4-terminal", "xterm"].includes(kind)) {
        return Promise.reject(new Error(`Unsupported Linux terminal variant: ${command}`));
    }
    const args = terminalArguments(kind, dirPath);
    if (argv) {
        if (kind === "") return Promise.reject(new Error(`Unsupported Linux terminal variant: ${command}`));
        const userShell = process.env.SHELL || "/bin/sh";
        const switchArguments = kind === "konsole" ? ["-e"]
            : kind === "xfce4-terminal" ? ["-x"]
                : kind === "xterm" ? ["-e"] : ["--"];
        args.push(...switchArguments, userShell, "-c", posixInteractiveCommand(argv));
    }
    const proc = spawn(executable, args, {
        cwd: dirPath,
        detached: true,
        stdio: "ignore",
    });
    return new Promise((resolve, reject) => {
        proc.once("spawn", () => {
            proc.unref();
            resolve();
        });
        proc.once("error", reject);
    });
}
