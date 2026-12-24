// Loaded directly by Node 24; keep runtime imports compatible with type stripping.
export type SupportedPlatform = "win32" | "linux" | "darwin";

/** The exact Node platform value, including platforms not supported by Persephone. */
export const platform: NodeJS.Platform = process.platform;

/** The supported OS slot, or undefined when Node reports another platform. */
export const supportedPlatform: SupportedPlatform | undefined =
    platform === "win32" || platform === "linux" || platform === "darwin" ? platform : undefined;

export const isWindows = platform === "win32";
export const isLinux = platform === "linux";
export const isMac = platform === "darwin";

/** Resolve the executable filename for a bundled helper. */
export function helperExecutableName(baseName: "persephone-snip" | "mneme"): string {
    return isWindows ? `${baseName}.exe` : baseName;
}

/** Board shortcut file extension: a `.desktop` launcher on Linux, a `.lnk` shortcut elsewhere. */
export const boardShortcutExtension: ".desktop" | ".lnk" = isLinux ? ".desktop" : ".lnk";

/** Windows path identity follows its case-insensitive filesystem behavior. */
export const pathsAreCaseInsensitive = isWindows;

/** Windows does not tell the spellings of an environment variable name apart. */
export const environmentNamesAreCaseInsensitive = isWindows;

/** A fully qualified path needs a drive or a share: `\\dir` and `C:dir` depend on the current drive or folder. */
export const pathsNeedDrive = isWindows;

/** A drive-letter path on Windows (also a mapped drive), a rooted path elsewhere; never UNC, a device path or a URL. */
export function isAbsoluteLocalPath(nativePath: string): boolean {
    if (isWindows) return /^[A-Za-z]:[\\/]/.test(nativePath);
    return nativePath.startsWith("/") && !nativePath.startsWith("//");
}

/** Native Windows paths use "\\"; the rest of the code stores and compares "/". POSIX paths keep "\\" (a legal name character). */
export function toForwardSlashPath(nativePath: string): string {
    return isWindows ? nativePath.replace(/\\/g, "/") : nativePath;
}
