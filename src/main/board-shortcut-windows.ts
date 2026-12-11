import path from "node:path";
import { shell } from "electron";
import { boardAppId, boardLaunchCommandLine, getBoardLauncherPath, writeBoardWindowIcon } from "./board-window-identity";
import type { BoardShortcutBackend } from "./board-shortcut";

export function createWindowsBoardShortcutBackend(): BoardShortcutBackend {
    return {
        async create({ boardRoot, linkPath, displayName, png }) {
            const iconPath = await writeBoardWindowIcon(boardRoot, png);
            const details: Electron.ShortcutDetails = {
                target: getBoardLauncherPath(),
                args: boardLaunchCommandLine(boardRoot),
                description: displayName,
                icon: iconPath,
                iconIndex: 0,
                appUserModelId: boardAppId(boardRoot),
            };
            if (!shell.writeShortcutLink(linkPath, "create", details)) throw new Error("Failed to create board shortcut.");
            const written = shell.readShortcutLink(linkPath);
            const normalizePath = (value: unknown): string | null => typeof value === "string"
                ? path.normalize(path.resolve(value)).replace(/[\\/]+$/, "").toLowerCase()
                : null;
            const verified = normalizePath(written.target) === normalizePath(details.target)
                && written.args === details.args && written.description === details.description
                && normalizePath(written.icon) === normalizePath(details.icon)
                && written.appUserModelId === details.appUserModelId;
            if (!verified) throw new Error("Board shortcut verification failed.");
            return true;
        },
    };
}
