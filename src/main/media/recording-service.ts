import { COMPLETED_RECORDING_PATTERN } from "../../shared/recording-filenames";
import { BrowserWindow, type WebContents } from "electron";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getDataFolder, preparePath } from "../core/utils";
import { armRecordingMediaGrant, clearRecordingMediaGrant } from "./media-grants";
import type { RecordingFinalizeResult, RecordingRegion } from "../../ipc/api-param-types";
import { renameWithRetry, syncHandle } from "../../shared/node/durable-file";
import { errMessage } from "../../shared/utils";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

interface RecordingEntry {
    id: string;
    ownerId: number;
    partialPath: string;
    handle: fs.promises.FileHandle;
    writeChain: Promise<void>;
    stopOwnerLifecycle?: () => void;
}

const directory = () => path.join(getDataFolder(), "recordings");
const byId = new Map<string, RecordingEntry>();
const byOwner = new Map<number, string>();

function ownedEntry(ownerId: number, recordingId: string): RecordingEntry {
    const entry = byId.get(recordingId);
    if (!entry || entry.ownerId !== ownerId) throw new Error("Recording session was not found for this window.");
    return entry;
}

/** Forget the session. Synchronous: it must finish before the caller's first await. */
function release(entry: RecordingEntry): void {
    byId.delete(entry.id);
    byOwner.delete(entry.ownerId);
    entry.stopOwnerLifecycle?.();
    clearRecordingMediaGrant(entry.ownerId);
}

async function removePartial(entry: RecordingEntry): Promise<void> {
    release(entry);
    try { await entry.writeChain; } catch { /* A failed chunk still requires cleanup. */ }
    try { await entry.handle.close(); } catch { /* The handle may already be closed. */ }
    try { await fs.promises.rm(entry.partialPath, { force: true }); } catch { /* Best effort cleanup. */ }
}

/** The container of a recording by its first bytes, for a file main has to name itself. */
async function sniffExtension(filePath: string): Promise<"mp4" | "webm" | undefined> {
    try {
        const handle = await fs.promises.open(filePath, "r");
        try {
            const head = Buffer.alloc(12);
            await handle.read(head, 0, head.length, 0);
            if (head.toString("latin1", 4, 8) === "ftyp") return "mp4";
            if (head.readUInt32BE(0) === 0x1a45dfa3) return "webm";
        } finally {
            await handle.close();
        }
    } catch { /* An unreadable file keeps its partial name. */ }
    return undefined;
}

/** Close what was written and give it its final name. Deletes only a file that holds nothing. */
async function keepRecording(entry: RecordingEntry, extension?: "mp4" | "webm"): Promise<RecordingFinalizeResult> {
    release(entry);
    await entry.writeChain.catch((): void => undefined); // the renderer has the chunk's error
    let writeError: string | undefined;
    try { await syncHandle(entry.handle); } catch (error: unknown) { writeError = errMessage(error); }
    try { await entry.handle.close(); } catch (error: unknown) { writeError ??= errMessage(error); }
    const size = await fs.promises.stat(entry.partialPath).then((stat) => stat.size, (): undefined => undefined);
    if (size === 0) {
        await fs.promises.rm(entry.partialPath, { force: true }).catch((): void => undefined);
        return {};
    }
    const kind = extension ?? await sniffExtension(entry.partialPath);
    if (!kind) return { path: entry.partialPath, writeError };
    const finalPath = path.join(directory(), `persephone-recording-${entry.id}.${kind}`);
    try {
        await renameWithRetry(entry.partialPath, finalPath);
        return { path: finalPath, writeError };
    } catch (error: unknown) {
        return { path: entry.partialPath, renameError: errMessage(error), writeError };
    }
}

export async function initializeRecordingService(): Promise<void> {
    const folder = directory();
    preparePath(folder);
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const name of await fs.promises.readdir(folder)) {
        const filePath = path.join(folder, name);
        const partial = /^persephone-recording-[0-9a-f-]{36}\.partial$/i.test(name);
        if (!partial && !COMPLETED_RECORDING_PATTERN.test(name)) continue;
        try {
            const stat = await fs.promises.stat(filePath);
            if ((partial && stat.size === 0) || stat.mtimeMs < cutoff) await fs.promises.rm(filePath, { force: true });
        } catch { /* A file may disappear during startup cleanup. */ }
    }
}

export async function startRecording(owner: WebContents, region: RecordingRegion) {
    if (region !== "window" && region !== "page" && region !== "editor") throw new Error("Invalid recording region.");
    if (byOwner.has(owner.id)) throw new Error("A recording is already active in this window.");
    const browserWindow = BrowserWindow.fromWebContents(owner);
    if (!browserWindow || browserWindow.isDestroyed()) throw new Error("The Persephone window is unavailable.");
    const id = randomUUID();
    const partialPath = path.join(directory(), `persephone-recording-${id}.partial`);
    preparePath(directory());
    // Reserve synchronously so concurrent start requests cannot both pass the owner check.
    byOwner.set(owner.id, id);
    // Watched from the reservation: the window can reload while the partial file is being opened.
    const stop = onWebContentsGone(owner, () => { void keepRecordingsForOwner(owner.id); });
    let handle: fs.promises.FileHandle;
    try {
        handle = await fs.promises.open(partialPath, "wx");
    } catch (error: unknown) {
        stop();
        if (byOwner.get(owner.id) === id) byOwner.delete(owner.id);
        throw error;
    }
    if (owner.isDestroyed() || byOwner.get(owner.id) !== id) {
        stop();
        await handle.close();
        await fs.promises.rm(partialPath, { force: true });
        if (byOwner.get(owner.id) === id) byOwner.delete(owner.id);
        throw new Error("The Persephone window is unavailable.");
    }
    const entry: RecordingEntry = { id, ownerId: owner.id, partialPath, handle, writeChain: Promise.resolve(), stopOwnerLifecycle: stop };
    byId.set(id, entry);
    armRecordingMediaGrant(owner.id);
    return { recordingId: id, chromeMediaSourceId: browserWindow.getMediaSourceId(), path: partialPath };
}

export async function appendRecordingChunk(ownerId: number, recordingId: string, chunk: Uint8Array): Promise<void> {
    const entry = ownedEntry(ownerId, recordingId);
    entry.writeChain = entry.writeChain.then(async () => { await entry.handle.writeFile(Buffer.from(chunk)); });
    await entry.writeChain;
}

export async function finalizeRecording(ownerId: number, recordingId: string, extension: "mp4" | "webm"): Promise<RecordingFinalizeResult> {
    const entry = ownedEntry(ownerId, recordingId);
    if (extension !== "mp4" && extension !== "webm") throw new Error("Invalid recording format.");
    return keepRecording(entry, extension);
}

export async function cancelRecording(ownerId: number, recordingId: string): Promise<void> {
    await removePartial(ownedEntry(ownerId, recordingId));
}

/** The window went away (reload, crash, destroyed): what was recorded stays. */
export async function keepRecordingsForOwner(ownerId: number): Promise<void> {
    const id = byOwner.get(ownerId);
    const entry = id ? byId.get(id) : undefined;
    // keepRecording clears the media grant before its first await; clearing it again afterwards
    // could revoke a grant that a new document of this window has armed in the meantime.
    if (entry) {
        await keepRecording(entry);
        return;
    }
    byOwner.delete(ownerId);
    clearRecordingMediaGrant(ownerId);
}
