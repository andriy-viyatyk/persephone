import fs from "node:fs";
import path from "node:path";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
/** `C:\...` or `\\server\...`. `\dir` and `C:dir` depend on the current drive or folder. */
const FULLY_QUALIFIED = /^(?:[a-z]:[\\/]|[\\/]{2})/i;

export function isFullyQualifiedWindowsPath(file: string): boolean {
    return FULLY_QUALIFIED.test(file);
}

/** A Windows App Execution Alias (Store pwsh, wt): `stat` fails on it, only `lstat` sees it. It starts normally. */
export function isAppExecutionAlias(file: string): boolean {
    try {
        fs.statSync(file);
        return false;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    }
    try { return fs.lstatSync(file).isSymbolicLink(); }
    catch { return false; }
}

function isProgramFile(file: string): boolean {
    try { return fs.statSync(file).isFile(); }
    catch { return isAppExecutionAlias(file); }
}

/** `base` itself when it already has an extension, then `base` with each PATHEXT extension. */
function candidates(base: string): string[] {
    const extensions = (process.env.PATHEXT || DEFAULT_PATHEXT).split(";").filter(Boolean).map((e) => e.toLowerCase());
    const own = path.win32.extname(base).toLowerCase();
    if (extensions.includes(own)) return [base];
    return [...(own ? [base] : []), ...extensions.map((extension) => `${base}${extension}`)];
}

/**
 * The absolute path of a program, or undefined. A bare name is searched in the PATH entries only: the current folder
 * is never searched, and empty or relative entries (which mean the current folder) are skipped. A value with a path
 * must be fully qualified.
 */
export function findWindowsExecutable(command: string): string | undefined {
    if (!command) return undefined;
    if (/[\\/:]/.test(command)) {
        if (!isFullyQualifiedWindowsPath(command)) return undefined;
        return candidates(path.win32.normalize(command)).find(isProgramFile);
    }
    for (const entry of (process.env.PATH ?? "").split(";")) {
        const directory = entry.trim().replace(/^"|"$/g, "");
        if (!isFullyQualifiedWindowsPath(directory)) continue;
        const found = candidates(path.win32.join(directory, command)).find(isProgramFile);
        if (found) return found;
    }
    return undefined;
}

function systemDirectory(): string {
    return path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32");
}

/** A program that ships in System32, by file name; never looked up by name. */
export function windowsSystemExecutable(fileName: string): string {
    return path.win32.join(systemDirectory(), fileName);
}

export function windowsPowerShellExecutable(): string {
    return path.win32.join(systemDirectory(), "WindowsPowerShell", "v1.0", "powershell.exe");
}
