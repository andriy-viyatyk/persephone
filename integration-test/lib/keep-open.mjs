import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createWorker, KEEP_OPEN_PATH, mcpUrl, REPORT_ROOT } from "./config.mjs";
import { McpClient } from "./client.mjs";

// The retained app is always the app of worker 1: `--open`, `--attach`, `--keep-open` and `test:ui:call` share it.
const RETAINED = createWorker(1);
export const RETAINED_PORT = RETAINED.ports.mcp;
export const RETAINED_URL = mcpUrl(RETAINED);

export async function writeKeepOpen(record) {
    await mkdir(REPORT_ROOT, { recursive: true });
    const temporary = `${KEEP_OPEN_PATH}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
        await rename(temporary, KEEP_OPEN_PATH);
    } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

/** The saved record of the retained app; null when there is none or it is not well formed. */
export async function readKeepOpenRecord() {
    let record;
    try { record = JSON.parse(await readFile(KEEP_OPEN_PATH, "utf8")); }
    catch { return null; }
    if (!Number.isSafeInteger(record?.pid) || record.pid <= 0
        || record.url !== RETAINED_URL
        || typeof record.profileDir !== "string" || !path.isAbsolute(record.profileDir)
        || typeof record.startedAt !== "string" || Number.isNaN(Date.parse(record.startedAt))) return null;
    return record;
}

export function pidIsAlive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code === "EPERM"; }
}

export async function connectAttach(timeouts) {
    const record = await readKeepOpenRecord();
    if (!record) throw new Error("No valid retained integration app record; start npm run test:ui -- --open first.");
    if (path.resolve(record.profileDir) !== path.resolve(RETAINED.profileRoot) || !pidIsAlive(record.pid)) {
        throw new Error("The retained integration app record is invalid or does not match this profile; start npm run test:ui -- --open first.");
    }
    const client = new McpClient(RETAINED_URL, timeouts);
    try { await client.connect({ deadline: Date.now() + timeouts.startup }); }
    catch (error) { await client.close(); throw new Error(`Could not connect to the retained integration app at ${RETAINED_URL}; start npm run test:ui -- --open first. ${error.message}`); }
    return client;
}
