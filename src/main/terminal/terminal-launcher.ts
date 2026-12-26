import { selectPlatformBackend } from "../../shared/platform-backend";
import { createLinuxTerminalLauncher } from "./terminal-launcher-linux";
import { createWindowsTerminalLauncher } from "./terminal-launcher-windows";
import {
    validateTerminalArgv, validateTerminalCwd, validateTerminalShell, type TerminalRequest,
} from "./terminal-startup-command";

/** The platform's terminal launcher. */
export interface TerminalLauncherBackend {
    /** The command to store when `terminal.command` is empty; "" when no terminal is installed. */
    detect(): string;
    /** Platform rules for a request whose cwd, argv and shell already passed the shared checks. Throws coded errors. */
    validateStartup(request: TerminalRequest): void;
    /** Opens the terminal; resolves once it started. */
    open(request: TerminalRequest, command: string): Promise<void>;
}

const backend = selectPlatformBackend<TerminalLauncherBackend>("terminal.launch", {
    win32: createWindowsTerminalLauncher,
    linux: createLinuxTerminalLauncher,
});

/** Pick the first available terminal for the current supported platform. */
export function detectTerminal(): string {
    return backend.detect();
}

/** Shared checks plus the platform's startup rules; the board RPC and `openTerminalAt` both call this. */
export function validateTerminalRequest(request: { cwd?: unknown; argv?: unknown; shell?: unknown }): TerminalRequest {
    const cwd = validateTerminalCwd(request.cwd);
    const argv = validateTerminalArgv(request.argv);
    const shell = validateTerminalShell(request.shell);
    const validated: TerminalRequest = { cwd, ...(argv ? { argv } : {}), ...(shell ? { shell } : {}) };
    backend.validateStartup(validated);
    return validated;
}

/** Open a new terminal window with `dirPath` as its working directory, optionally running `request.argv` in the
 *  configured terminal or in the allowlisted `request.shell`. */
export async function openTerminalAt(
    dirPath: string,
    command: string,
    request?: { argv?: unknown; shell?: unknown },
): Promise<void> {
    await backend.open(validateTerminalRequest({ cwd: dirPath, argv: request?.argv, shell: request?.shell }), command);
}
