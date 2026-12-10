import { spawn, execFileSync } from "child_process";
import { isLinux, isWindows } from "../shared/platform";
import { detectLinuxTerminal, openLinuxTerminalAt } from "./linux-terminal-launcher";
import {
    commandKind, findWindowsExecutable, hasControlCharacters, powerShellEncodedCommand, validateStartupPlatform,
    validateTerminalArgv, validateTerminalCwd, validateTerminalShell, validateWindowsStartupCwd,
} from "./terminal-startup-command";
import { codedError } from "../shared/coded-error";

/** Whether an executable resolves on PATH (Windows `where`). */
function commandExists(name: string): boolean {
    try { execFileSync("where", [name], { stdio: "ignore" }); return true; }
    catch { return false; }
}

/** Pick the first available terminal for the current supported platform. */
export function detectTerminal(): string {
    if (isLinux) return detectLinuxTerminal();
    if (!isWindows) return "";
    if (commandExists("pwsh")) return "pwsh";
    if (commandExists("powershell")) return "powershell";
    return "cmd";
}

/** Open a new terminal window with `dirPath` as its working directory, optionally running `request.argv` in the
 *  configured terminal or in the allowlisted `request.shell`. */
export function openTerminalAt(
    dirPath: string,
    command: string,
    request?: { argv?: unknown; shell?: unknown },
): void | Promise<void> {
    const argv = validateTerminalArgv(request?.argv);
    const shell = validateTerminalShell(request?.shell);
    if (argv || shell !== undefined) validateStartupPlatform(shell);
    if (isLinux) {
        validateTerminalCwd(dirPath);
        return openLinuxTerminalAt(dirPath, command, argv);
    }
    if (!isWindows) return;
    validateTerminalCwd(dirPath);
    if (argv) validateWindowsStartupCwd(dirPath);

    const terminal = commandKind(command);
    if (!argv && (!shell || shell === "default")) {
        // Switches stay unquoted: cmd does not recognize a quoted "/K". Only paths and values are quoted.
        const args = terminal === "wt" ? ["-d", quoteWindowsArgument(dirPath)]
            : terminal === "cmd" ? ["/K"]
                : terminal === "pwsh" || terminal === "powershell" ? ["-NoExit"] : [];
        return openWindowsTerminal(dirPath, command, args);
    }
    if ((!shell || shell === "default") && !["wt", "pwsh", "powershell", "cmd"].includes(terminal)) {
        throw new Error(`Configured terminal does not support startup commands: ${command}`);
    }
    const terminalExecutable = findWindowsExecutable(command);
    if (!terminalExecutable) throw codedError("not-found", `Terminal executable not found: ${command}`);

    let selectedShell: "pwsh" | "powershell" | "cmd";
    let shellExecutable: string;
    if (shell && shell !== "default") {
        const found = findWindowsExecutable(shell);
        if (!found) throw codedError("not-found", `Requested shell executable not found: ${shell}`);
        selectedShell = shell;
        shellExecutable = found;
    } else if (terminal === "wt") {
        const found = findWindowsExecutable("pwsh") ?? findWindowsExecutable("powershell") ?? findWindowsExecutable("cmd");
        if (!found) throw codedError("not-found", "No PowerShell or cmd executable was found for Windows Terminal.");
        selectedShell = commandKind(found) as typeof selectedShell;
        shellExecutable = found;
    } else {
        selectedShell = terminal as typeof selectedShell;
        shellExecutable = terminalExecutable;
    }

    const startup = argv ? serializeStartupArguments(selectedShell, argv) : [];
    const shellArgs = selectedShell === "cmd" ? ["/K", ...startup] : ["-NoExit", ...startup];
    if (terminal === "wt") {
        return openWindowsTerminal(dirPath, terminalExecutable, ["-d", quoteWindowsArgument(dirPath), quoteWindowsArgument(shellExecutable), ...shellArgs]);
    }
    return openWindowsTerminal(dirPath, shellExecutable, shellArgs);
}

/** Quotes one path or value for cmd.exe. Always quoted, because a valid path can contain metacharacters such as `&`
 *  without any whitespace; Windows paths cannot contain `"`, and startup argv values that reach cmd are checked by
 *  serializeStartupArguments. Never used on a switch: cmd does not recognize a quoted "/K". */
function quoteWindowsArgument(value: string): string {
    return `"${value}"`;
}

/** Returns the command-line tokens that run `argv` in the shell. PowerShell gets a base64 `-EncodedCommand`, which has
 *  no characters cmd, `start` or Windows Terminal (`;`) would read. cmd gets `/K` followed by the whole command in one
 *  extra pair of quotes: cmd strips the outer pair (its `/C` and `/K` quote rule) and keeps the quoted path and
 *  arguments inside intact. Values cmd would still interpret are refused rather than escaped. */
function serializeStartupArguments(shell: "pwsh" | "powershell" | "cmd", argv: string[]): string[] {
    const rejected = /["%!^&|<>();]/;
    const isBatchLauncher = /\.(cmd|bat)$/i.test(argv[0]);
    if ((shell === "cmd" || isBatchLauncher) && argv.some((part) => rejected.test(part) || hasControlCharacters(part))) {
        throw codedError("invalid-argument", 'cmd startup arguments cannot contain ", %, !, ^, &, |, <, >, (, ), ;, or control characters.');
    }
    if (shell !== "cmd") return ["-EncodedCommand", powerShellEncodedCommand(argv)];
    return [`"${argv.map(quoteWindowsArgument).join(" ")}"`];
}

/** Launches through `cmd /c start` so the shell gets its own visible window. Spawning a console app (powershell/cmd)
 *  directly with detached:true sets the DETACHED_PROCESS flag, which gives it NO console: it would run invisibly.
 *  `start` creates a fresh console window and fully decouples the shell from the app. The "" is start's required
 *  (empty) window-title token; /D sets the working directory. `args` are already quoted command-line tokens, and the
 *  line is passed verbatim: Node's own quoting backslash-escapes quotes, which cmd does not understand. */
function openWindowsTerminal(cwd: string, executable: string, args: string[]): Promise<void> {
    if ([cwd, executable, ...args].some((value) => value.includes("%"))) {
        throw codedError("invalid-argument", "Windows terminal paths and arguments cannot contain %.");
    }
    const commandLine = ["/c", "start", '""', "/D", quoteWindowsArgument(cwd), quoteWindowsArgument(executable), ...args].join(" ");
    const proc = spawn("cmd.exe", [commandLine], {
        cwd,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        windowsVerbatimArguments: true,
    });
    return new Promise((resolve, reject) => {
        proc.once("error", reject);
        proc.once("exit", (code, signal) => {
            if (code === 0) resolve();
            else reject(new Error(`Windows could not start the terminal (exit code ${code ?? signal ?? "unknown"}).`));
        });
    });
}
