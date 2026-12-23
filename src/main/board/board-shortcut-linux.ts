import fs from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { BoardRoot } from "../../shared/board/board-root";
import { boardWindowKey } from "./board-root-hashes";
import { boardLaunchArguments } from "./board-window-identity";
import { formatDesktopEntry, linuxDesktopInvocation } from "../os/linux-desktop-entry";
import type { BoardShortcutBackend } from "./board-shortcut";

/** `--name=value` keeps each value attached: Chromium moves switches ahead of positional arguments in the
 *  command line a running instance receives (`second-instance`), which would separate `--board <root>`. */
function attachLaunchValues(tokens: readonly string[]): string[] {
    const attached: string[] = [];
    for (let index = 0; index < tokens.length; index += 2) attached.push(`${tokens[index]}=${tokens[index + 1]}`);
    return attached;
}

export function createLinuxBoardShortcutBackend(): BoardShortcutBackend {
    return {
        async create({ boardRoot, linkPath, displayName, overwrite, png }) {
            const root = path.resolve(boardRoot);
            const iconPath = path.join(app.getPath("userData"), "board-icons", `${boardWindowKey(BoardRoot.from(root))}.png`);
            await fs.mkdir(path.dirname(iconPath), { recursive: true });
            await fs.writeFile(iconPath, png);

            const content = formatDesktopEntry({
                name: displayName,
                icon: iconPath,
                execArguments: linuxDesktopInvocation(attachLaunchValues(boardLaunchArguments(root))),
            });
            await fs.writeFile(linkPath, content, { encoding: "utf8", flag: overwrite ? "w" : "wx" });

            const [writtenEntry, writtenIcon] = await Promise.all([
                fs.readFile(linkPath, "utf8"),
                fs.readFile(iconPath),
            ]);
            if (writtenEntry !== content || !writtenIcon.equals(png)) throw new Error("Board launcher verification failed.");
            return true;
        },
    };
}
