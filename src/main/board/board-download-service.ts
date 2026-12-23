import { net } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { openWindows } from "../windows/open-windows";
import { getDataFolder, preparePath } from "../core/utils";
import { BoardArchiveDownloadRequest } from "../../ipc/api-param-types";

/**
 * Board-archive download service. Streams a published board's
 * release ZIP via `net.fetch`, verifying its sha256 incrementally, into a dedicated
 * scratch folder under the app's data folder (NOT the OS temp dir). Broadcasts throttled
 * progress and supports cancel. Trusts nothing — the renderer (`board-install.ts`)
 * extracts, validates, and records the result; registration (trust) is a separate step.
 */

const PROGRESS_THROTTLE_MS = 500;
const inFlight = new Map<string, AbortController>();

/** Dedicated download scratch folder — a sibling of the default install root
 *  (`<userData>/data/boards`), NOT the OS temp dir, so leftovers stay inside the app's
 *  own data folder and are swept at startup. */
function downloadsDir(): string {
    const dir = path.join(getDataFolder(), "boards-downloads");
    preparePath(dir);
    return dir;
}

/**
 * Stream a board release ZIP to a scratch file, verifying its sha256 incrementally.
 * Returns the ZIP path. Throws (and deletes the file) on network error, abort, or
 * checksum mismatch. Trusts nothing — the renderer extracts + validates.
 */
export async function downloadBoardArchive(req: BoardArchiveDownloadRequest): Promise<string> {
    const { installId, url, sha256, size } = req;
    const controller = new AbortController();
    inFlight.set(installId, controller);

    const tempPath = path.join(downloadsDir(), `${installId}.zip`);
    // Delete a same-id leftover before we start (defensive — installId is unique per call).
    try { fs.rmSync(tempPath, { force: true }); } catch { /* best-effort */ }
    const hash = createHash("sha256");
    let received = 0;
    let lastSent = 0;

    const sendProgress = (totalBytes: number) =>
        openWindows.send("eBoardInstallProgress", {
            installId,
            receivedBytes: received,
            totalBytes,
        });

    try {
        const response = await net.fetch(url, {
            headers: { "User-Agent": "persephone" },
            signal: controller.signal,
        });
        if (!response.ok || !response.body) {
            throw new Error(`Download failed: HTTP ${response.status}`);
        }
        const total = size || Number(response.headers.get("content-length")) || 0;

        // `pipeline` turns a failed write (full disk, refused file) into a rejection of this call.
        const body = response.body;
        await pipeline(async function* () {
            const reader = body.getReader();
            for (;;) {
                const { done, value } = await reader.read();
                if (done) return;
                const chunk = Buffer.from(value);
                received += chunk.length;
                if (size && received > size) throw new Error(`Download failed: the file is larger than the declared ${size} bytes`);
                hash.update(chunk);
                const now = Date.now();
                if (now - lastSent >= PROGRESS_THROTTLE_MS) {
                    lastSent = now;
                    sendProgress(total);
                }
                yield chunk;
            }
        }, fs.createWriteStream(tempPath), { signal: controller.signal });

        const digest = hash.digest("hex").toLowerCase();
        if (digest !== sha256.toLowerCase()) {
            fs.rmSync(tempPath, { force: true });
            throw new Error(`Checksum mismatch: expected ${sha256}, got ${digest}`);
        }
        sendProgress(total || received); // final 100% frame
        return tempPath;
    } catch (err) {
        controller.abort(); // stop an abandoned response
        try { fs.rmSync(tempPath, { force: true }); } catch { /* best-effort */ }
        throw err;
    } finally {
        inFlight.delete(installId);
    }
}

/** Abort an in-flight download by its installId (mid-download cancel → nothing installed). */
export function cancelBoardDownload(installId: string): void {
    inFlight.get(installId)?.abort();
}

export function getBoardDownloadSnapshot(): { activeCount: number; installIds: string[] } {
    return { activeCount: inFlight.size, installIds: [...inFlight.keys()] };
}

/**
 * Remove leftover ZIPs in the downloads folder at startup — covers the one case
 * delete-before/delete-after can't: a hard crash mid-download (unique installId → the
 * file would otherwise linger forever). Skips any file whose id is currently in-flight.
 */
export function cleanDownloadsFolder(): void {
    try {
        const dir = downloadsDir();
        for (const name of fs.readdirSync(dir)) {
            if (!name.toLowerCase().endsWith(".zip")) continue;
            const id = name.slice(0, -4);
            if (inFlight.has(id)) continue; // don't delete an active download
            try { fs.rmSync(path.join(dir, name), { force: true }); } catch { /* best-effort */ }
        }
    } catch { /* best-effort */ }
}

export const boardDownloadService = { downloadBoardArchive, cancelBoardDownload, cleanDownloadsFolder };
