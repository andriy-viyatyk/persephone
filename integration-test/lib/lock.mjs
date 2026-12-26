import { open, readFile, unlink } from "node:fs/promises";
import { LOCK_PATH } from "./config.mjs";
import { pidIsAlive } from "./keep-open.mjs";

async function openLock() {
    try { return await open(LOCK_PATH, "wx"); }
    catch (error) {
        if (error.code === "EEXIST") return undefined;
        throw error;
    }
}

/** The owner of the lock; undefined when the file is empty or cannot be read. */
async function readLockOwner() {
    try {
        const owner = JSON.parse(await readFile(LOCK_PATH, "utf8"));
        return Number.isSafeInteger(owner?.pid) && owner.pid > 0 ? owner : undefined;
    } catch { return undefined; }
}

/** Take the one lock of the runner; returns the release function. */
export async function acquireLock() {
    let handle = await openLock();
    let owner;
    if (!handle) {
        owner = await readLockOwner();
        if (owner && !pidIsAlive(owner.pid)) {
            await unlink(LOCK_PATH).catch(() => {});
            console.log(`Removed the lock of a run that ended (process ${owner.pid}).`);
            owner = undefined;
            handle = await openLock();
        }
    }
    if (!handle) {
        const since = owner?.startedAt ? ` (lock of ${owner.startedAt})` : "";
        const running = owner ? ` Process ${owner.pid} is running${since}.` : "";
        throw new Error(`Integration runner lock already exists at ${LOCK_PATH}.${running} Confirm no runner is active, then remove the stale lock manually.`);
    }
    await handle.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`, "utf8");
    return async () => { await handle.close(); await unlink(LOCK_PATH).catch(() => {}); };
}
