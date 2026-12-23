/**
 * File System Access (`showOpenFilePicker`, `showDirectoryPicker`, `showSaveFilePicker`,
 * `handle.requestPermission`) policy for browser pages.
 *
 * Electron raises a `fileSystem` permission request for a grant upgrade (write access, read
 * access to a picked directory, a handle restored from storage) and for a picked path that is on
 * Chromium's sensitive-path blocklist. The two look the same, so this module decides from the
 * path and access type alone, as Chrome would: sensitive paths are refused without a prompt,
 * everything else is shown to the user in the permission prompt bar. Read access to a single
 * picked file is granted by Chromium itself and never reaches the handler. The containment
 * engine lives here; the per-platform root lists are in `file-system-access-policy-windows.ts`
 * and `file-system-access-policy-linux.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import type { BrowserFileAccessPrompt } from "../../ipc/browser-ipc";
import { isKeyInside } from "../../shared/path-containment";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { getPlatformFeature } from "../../shared/platform-features";
import { linuxFileAccessRoots } from "./file-system-access-policy-linux";
import { windowsFileAccessRoots } from "./file-system-access-policy-windows";
import { normalizeOrigin } from "./site-permission-store";
import { comparePathKey } from "../core/utils";

/** Native absolute paths. Block-all: the folder, anything inside, and its ancestors. Block-self: the folder and its ancestors. */
export interface SensitiveFolders {
    blockAll: string[];
    blockSelf: string[];
}

/** The per-OS facts: where the sensitive folders are, and which paths are not worth examining. */
export interface FileAccessRoots {
    /** False refuses the path outright, before any filesystem call. */
    precheck(filePath: string): boolean;
    sensitiveFolders(): SensitiveFolders;
}

const fileAccessRoots = selectPlatformBackend<FileAccessRoots>("browser.fileSystemAccess", {
    win32: () => windowsFileAccessRoots,
    linux: () => linuxFileAccessRoots,
});

/** Windows shortcut and DLL-redirect files: Chrome never lets a page pick or write these. */
const BLOCKED_FILE_EXTENSIONS = new Set([".lnk", ".local"]);

function isFilesystemRoot(target: string): boolean {
    const resolved = path.resolve(target);
    return path.dirname(resolved) === resolved;
}

function resolvedPath(target: string): string | undefined {
    try {
        return fs.realpathSync.native(target);
    } catch {
        return undefined;
    }
}

/** Keys of each protected folder as listed and with its own links followed. A filesystem root is never listed:
 *  the engine refuses a root pick itself, and a root key would contain every path. */
function protectedKeys(folders: string[]): string[] {
    const keys = new Set<string>();
    for (const folder of folders) {
        for (const identity of [folder, resolvedPath(folder)]) {
            if (identity !== undefined && !isFilesystemRoot(identity)) keys.add(comparePathKey(identity));
        }
    }
    return [...keys];
}

/** The picked path as given, plus its resolved form (links followed) when it exists, else its parent's resolved form. */
function candidateIdentities(filePath: string): string[] {
    const identities = [filePath];
    const resolved = resolvedPath(filePath);
    if (resolved !== undefined) {
        identities.push(resolved);
    } else {
        const parent = resolvedPath(path.dirname(filePath));
        if (parent !== undefined) identities.push(path.join(parent, path.basename(filePath)));
        // Neither exists yet: the given path is all there is to check.
    }
    return identities;
}

function isSensitive(identity: string, folders: SensitiveFolders): boolean {
    if (isFilesystemRoot(identity)) return true;
    const key = comparePathKey(identity);
    // isKeyInside(parent, child): inside-or-equal in the first form, ancestor-or-equal in the second.
    return folders.blockAll.some((folder) => isKeyInside(folder, key) || isKeyInside(key, folder))
        || folders.blockSelf.some((folder) => isKeyInside(key, folder));
}

/**
 * Decide a browser page's `fileSystem` permission request.
 * Returns the access to show in the prompt, or `undefined` to deny without a prompt.
 */
export function fileSystemAccessToPrompt(details: Electron.FilesystemPermissionRequest, topOrigin: string): BrowserFileAccessPrompt | undefined {
    // `isMainFrame` is unreliable for this permission (Electron documents it as always false on
    // checks), so the requesting document's own URL decides. Chromium already refuses pickers in
    // cross-origin subframes; this keeps a subframe from riding on the top site's prompt.
    if (details.requestingUrl && normalizeOrigin(details.requestingUrl) !== topOrigin) return undefined;
    const filePath = details.filePath;
    if (!filePath) return undefined;
    const isDirectory = details.isDirectory === true;
    // Asked first, so the unsupported backend is never called.
    if (!getPlatformFeature("browser.fileSystemAccess").available) return undefined;
    // A name rule, not a platform branch: `win32.extname` splits on both `/` and `\`.
    if (!isDirectory && BLOCKED_FILE_EXTENSIONS.has(path.win32.extname(filePath).toLowerCase())) return undefined;
    if (!fileAccessRoots.precheck(filePath)) return undefined;
    const roots = fileAccessRoots.sensitiveFolders();
    const folders: SensitiveFolders = { blockAll: protectedKeys(roots.blockAll), blockSelf: protectedKeys(roots.blockSelf) };
    if (candidateIdentities(filePath).some((identity) => isSensitive(identity, folders))) return undefined;
    return { path: filePath, access: details.fileAccessType === "writable" ? "write" : "read", isDirectory };
}
