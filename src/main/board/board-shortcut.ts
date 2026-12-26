import path from "node:path";
import { existsSync, statSync } from "node:fs";
import { nativeImage } from "electron";
import { boardShortcutExtension } from "../../shared/platform";
import { selectPlatformBackend } from "../../shared/platform-backend";
import { createWindowsBoardShortcutBackend } from "./board-shortcut-windows";
import { createLinuxBoardShortcutBackend } from "./board-shortcut-linux";

export interface BoardShortcutWrite {
    readonly boardRoot: string;
    /** Absolute, resolved, extension-checked. */
    readonly linkPath: string;
    readonly displayName: string;
    readonly overwrite: boolean;
    readonly png: Buffer;
}

/** One OS's launcher for a board (`.lnk` on Windows, `.desktop` on Linux). Resolves true once written and verified. */
export interface BoardShortcutBackend {
    create(write: BoardShortcutWrite): Promise<boolean>;
}

const backend = selectPlatformBackend<BoardShortcutBackend>("desktop.boardShortcut", {
    win32: createWindowsBoardShortcutBackend,
    linux: createLinuxBoardShortcutBackend,
});

export async function createBoardShortcut(request: {
    boardRoot: string;
    linkPath: string;
    displayName: string;
    iconDataUrl: string;
    overwrite?: boolean;
}): Promise<boolean> {
    if (!request || typeof request.boardRoot !== "string" || !request.boardRoot.trim()
        || typeof request.linkPath !== "string" || !request.linkPath.trim()
        || typeof request.displayName !== "string" || !request.displayName.trim() || request.displayName.length > 256) {
        throw new Error("Invalid board shortcut details.");
    }
    if (!path.isAbsolute(request.linkPath)) throw new Error("linkPath must be absolute.");
    const resolvedLinkPath = path.resolve(request.linkPath);
    const extension = boardShortcutExtension;
    if (path.extname(resolvedLinkPath).toLowerCase() !== extension) throw new Error(`linkPath must end in ${extension}.`);
    const parentPath = path.dirname(resolvedLinkPath);
    if (!existsSync(parentPath) || !statSync(parentPath).isDirectory()) throw new Error("linkPath parent directory does not exist.");
    if (existsSync(resolvedLinkPath) && request.overwrite !== true) throw new Error("File exists; pass overwrite: true.");

    const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(request.iconDataUrl);
    if (!match || match[1].length > 7_000_000) throw new Error("Invalid board icon data URL.");
    const image = nativeImage.createFromDataURL(request.iconDataUrl);
    const size = image.getSize();
    if (image.isEmpty() || size.width !== 256 || size.height !== 256) throw new Error("Board icons must be 256x256 PNG images.");

    return backend.create({
        boardRoot: request.boardRoot,
        linkPath: resolvedLinkPath,
        displayName: request.displayName,
        overwrite: request.overwrite === true,
        png: image.toPNG(),
    });
}
