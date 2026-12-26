import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { removeStaleTemporaries } from "../../shared/node/durable-file";
import { getDataFolder } from "../core/utils";

/** The folders of `parent`, or none when it cannot be read. */
async function subfolders(parent: string): Promise<string[]> {
    try {
        const entries = await fs.promises.readdir(parent, { withFileTypes: true });
        return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(parent, entry.name));
    } catch {
        return [];
    }
}

/** Delete the temporary files a crash left beside main's data files: those written before this process started. */
export async function removeStaleDataTemporaries(): Promise<void> {
    const startedAt = Date.now() - process.uptime() * 1000;
    const data = getDataFolder();
    const folders = [
        data,
        path.join(data, "cache"),
        path.join(data, "clipboard"),
        ...await subfolders(path.join(data, "board-storage")),
        ...await subfolders(path.join(data, "board-sources")),
        path.join(app.getPath("userData"), "tor"),
    ];
    await Promise.all(folders.map((folder) => removeStaleTemporaries(folder, startedAt)));
}
