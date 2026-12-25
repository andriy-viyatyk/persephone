import fs from "node:fs/promises";
import type { OpenFilesBackend } from "./open-file-holder";

async function isOpenByAnyProcess(target: string): Promise<boolean> {
    let processes: string[];
    // Without /proc nothing is known, so the file counts as held.
    try { processes = (await fs.readdir("/proc")).filter((name) => /^\d+$/.test(name)); }
    catch { return true; }
    for (const id of processes) {
        const folder = `/proc/${id}/fd`;
        const descriptors = await fs.readdir(folder).catch((): string[] => []);
        for (const descriptor of descriptors) {
            if (await fs.readlink(`${folder}/${descriptor}`).catch((): undefined => undefined) === target) return true;
        }
    }
    return false;
}

export function createLinuxOpenFiles(): OpenFilesBackend {
    return {
        async removeIfNotOpen(file) {
            let target: string;
            try { target = await fs.realpath(file); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return "absent";
                throw error;
            }
            if (await isOpenByAnyProcess(target)) return "open";
            await fs.rm(file, { force: true });
            return "removed";
        },
    };
}
