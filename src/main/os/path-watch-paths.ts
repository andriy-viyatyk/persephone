import { createRequire } from "node:module";
import path from "node:path";
import type fs from "node:fs";
import type { Stats } from "node:fs";
import { errMessage } from "../../shared/utils";
import { isWindows, pathsAreCaseInsensitive } from "../../shared/platform";

// Disk facts come from the real disk: Electron's patched `fs` shows an `.asar` file as a folder, keeps it open
// after a `stat`, and throws on one that is not a valid archive.
const originalFs = createRequire(__filename)("original-fs") as typeof fs;

export interface FileIdentity { dev: bigint; ino: bigint }

/** `missing`: the volume answers and there is nothing. `away`: the drive or share does not answer. */
export type PathProbe =
    | { state: "present"; stats: Stats }
    | { state: "missing" | "unreadable" | "away" };

export function isMissingPathError(error: unknown): boolean {
    if (typeof error !== "object" || error === null || !("code" in error)) return false;
    const code = (error as { code?: unknown }).code;
    return code === "ENOENT" || code === "ENOTDIR";
}

/** Refuses what is not a path on a local disk (URL schemes, device prefixes). */
export function assertLocalPath(input: string): void {
    // URL schemes have two or more letters; a single letter is a Windows drive. Archive inner
    // paths ("x.zip!inner") need no check: they do not exist on disk, so subscribe rejects them.
    const hasWindowsDevicePrefix = isWindows && typeof input === "string" && input.startsWith("\\\\?\\");
    if (typeof input !== "string" || input.length === 0 || hasWindowsDevicePrefix || /^(?:[a-z]{2,}:)/i.test(input)) {
        throw new Error("Path watch supports local filesystem paths only.");
    }
}

/** A subscription target: a local path that is not an `.asar` file or inside one. */
export function assertWatchTarget(input: string): void {
    assertLocalPath(input);
    const hasArchiveBoundary = isWindows
        ? /(?:^|[\\/])[^\\/]*\.asar(?:[\\/]|$)/i.test(input)
        : /(?:^|\/)[^/]*\.asar(?:\/|$)/i.test(input);
    if (hasArchiveBoundary) throw new Error("Path watch supports local filesystem paths only.");
}

/** Resolved path and comparison key. Never throws for a path. */
export function pathKey(input: string): { path: string; key: string } {
    const resolved = path.resolve(input);
    const parsed = path.parse(resolved);
    const withoutTrailingSeparator = isWindows
        ? resolved.replace(/[\\/]+$/, "")
        : resolved.replace(/\/+$/, "");
    const normalized = resolved.length > parsed.root.length ? withoutTrailingSeparator : resolved;
    return { path: normalized, key: pathsAreCaseInsensitive ? normalized.toLowerCase() : normalized };
}

export async function statPath(target: string): Promise<Stats | undefined> {
    try {
        return await originalFs.promises.stat(target);
    } catch (error: unknown) {
        if (!isMissingPathError(error)) {
            console.warn(`Path-watch stat failed: ${errMessage(error)}`);
        }
        return undefined;
    }
}

/** The one rule for deleted versus unreachable. Windows maps a lost network path to ENOENT too. */
export async function probePath(target: string): Promise<PathProbe> {
    try {
        return { state: "present", stats: await originalFs.promises.stat(target) };
    } catch (error: unknown) {
        try {
            await originalFs.promises.stat(path.parse(target).root);
        } catch {
            return { state: "away" };
        }
        return { state: isMissingPathError(error) ? "missing" : "unreadable" };
    }
}

export async function statFileIdentity(filePath: string): Promise<FileIdentity | undefined> {
    try {
        const stats = await originalFs.promises.stat(filePath, { bigint: true });
        return stats.isFile() ? { dev: stats.dev, ino: stats.ino } : undefined;
    } catch (error: unknown) {
        if (!isMissingPathError(error)) {
            console.warn(`Path-watch identity stat failed: ${errMessage(error)}`);
        }
        return undefined;
    }
}

/** Throws when the path is gone. */
export function statOrThrow(target: string): Promise<Stats> {
    return originalFs.promises.stat(target);
}

export function isSymbolicLink(target: string): Promise<boolean> {
    return originalFs.promises.lstat(target).then(stats => stats.isSymbolicLink(), () => false);
}

function realpathNative(value: string): Promise<string> {
    return new Promise((resolve, reject) => {
        originalFs.realpath.native(value, (error, resolved) => (error ? reject(error) : resolve(resolved)));
    });
}

/**
 * Canonical long-form path for a subscription target. `fs.watch` on Windows misreports
 * filenames when its root is given in 8.3 short form (`C:\Users\LONGNA~1\...`): libuv slices
 * the relative name at the long path's length. Missing files resolve through their parent.
 */
export async function canonicalPath(input: string): Promise<string> {
    assertLocalPath(input);
    const resolved = pathKey(input).path;
    try {
        return await realpathNative(resolved);
    } catch (error: unknown) {
        if (!isMissingPathError(error)) throw error;
        try {
            return path.join(await realpathNative(path.dirname(resolved)), path.basename(resolved));
        } catch (parentError: unknown) {
            if (isMissingPathError(parentError)) return resolved;
            throw parentError;
        }
    }
}
