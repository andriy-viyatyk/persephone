import { codedError } from "../../shared/coded-error";
import {
    detectExternalExecutableName, launchDetached, resolveExternalExecutable, type ExternalExecutableSpec,
} from "../os/external-executable";
import type { TerminalLauncherBackend } from "./terminal-launcher";
import { commandKind, posixInteractiveCommand } from "./terminal-startup-command";

const SUPPORTED_VARIANTS = ["ptyxis", "gnome-terminal", "kgx", "konsole", "xfce4-terminal", "xterm"] as const;
const TERMINAL_SPEC: ExternalExecutableSpec = { linuxNames: ["x-terminal-emulator", ...SUPPORTED_VARIANTS] };

function terminalArguments(kind: string, dirPath: string): string[] {
    if (kind === "ptyxis") return ["--new-window", "-d", dirPath];
    if (kind === "gnome-terminal" || kind === "kgx" || kind === "xfce4-terminal") {
        return [`--working-directory=${dirPath}`];
    }
    if (kind === "konsole") return ["--workdir", dirPath];
    return [];
}

/** The terminal variant: the executable's kind, plus the `x-terminal-emulator` alias rule. */
function linuxTerminalVariant(executable: string, requested: string): string {
    const kind = commandKind(executable);
    if (requested !== "x-terminal-emulator") return kind;
    const match = SUPPORTED_VARIANTS.find((alias) => kind === alias || kind.startsWith(`${alias}.`) || kind.startsWith(`${alias}-`));
    return match ?? "";
}

export function createLinuxTerminalLauncher(): TerminalLauncherBackend {
    return {
        detect: () => detectExternalExecutableName(TERMINAL_SPEC) ?? "",
        validateStartup({ shell }) {
            if (shell && shell !== "default") {
                throw codedError("unsupported-platform", `The ${shell} shell selector is available only on Windows.`);
            }
        },
        open({ cwd, argv }, command) {
            const resolved = resolveExternalExecutable(TERMINAL_SPEC, command);
            if (!resolved.found) {
                return Promise.reject(new Error(`Terminal executable not found or not executable: ${command || "(empty)"}`));
            }
            const executable = resolved.executable;
            const kind = linuxTerminalVariant(executable, command);
            if (argv && !(SUPPORTED_VARIANTS as readonly string[]).includes(kind)) {
                return Promise.reject(new Error(`Unsupported Linux terminal variant: ${command}`));
            }
            const args = terminalArguments(kind, cwd);
            if (argv) {
                const userShell = process.env.SHELL || "/bin/sh";
                const switchArguments = kind === "konsole" ? ["-e"]
                    : kind === "xfce4-terminal" ? ["-x"]
                        : kind === "xterm" ? ["-e"] : ["--"];
                args.push(...switchArguments, userShell, "-c", posixInteractiveCommand(argv));
            }
            return launchDetached(executable, args, cwd);
        },
    };
}
