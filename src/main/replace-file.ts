import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Put a new file at `target` without touching the old one until the new one is complete: `stage`
 *  writes a sibling file, which is then renamed over the target. */
export async function replaceFile(target: string, stage: (temporary: string) => Promise<void>, suffix = ".tmp"): Promise<void> {
    const name = path.basename(target).slice(0, 100); // leave room for the unique part
    const temporary = path.join(path.dirname(target), `${name}.${process.pid}.${randomUUID()}${suffix}`);
    try {
        await stage(temporary);
        await fs.promises.rename(temporary, target);
    } catch (error) {
        await fs.promises.rm(temporary, { force: true }).catch((): void => undefined);
        throw error;
    }
}

/** Move `source` to `target`, replacing it. On failure both files are left as they were. */
export async function moveFileOver(source: string, target: string): Promise<void> {
    try {
        await fs.promises.rename(source, target);
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    }
    await replaceFile(target, async (temporary) => {
        await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
        const handle = await fs.promises.open(temporary, "r+");
        try { await handle.sync(); } finally { await handle.close(); }
    }, ".part");
    // The new file is in place; a source that cannot be removed is not a failed save.
    await fs.promises.rm(source, { force: true }).catch((): void => undefined);
}
