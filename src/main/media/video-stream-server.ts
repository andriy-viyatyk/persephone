import { applicationProfileName } from "../app/application-profile";
import { profileDefaultPort } from "../../shared/application-profile";
import { isRedirectStatus, redirectHop, type RedirectHop } from "../../shared/http-redirect";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import type { WebContents } from "electron";
import type { VideoStreamSessionConfig, VideoStreamSessionResult } from "../../ipc/api-param-types";
import { boardPipeService, BoardPipeError } from "../board/board-pipe-service";
import { readPipeRange } from "../board/board-pipe-range-reader";
import {
    contentLength,
    contentRangeHeader,
    parseRangeHeader,
    unsatisfiableContentRangeHeader,
    type ByteRange,
} from "../../shared/range-utils";
import { errMessage } from "../../shared/utils";
import { mimeTypeForPath } from "../../shared/mime-types";
import { coalescePendingCall } from "../core/coalesce-pending-call";
import { onWebContentsGone } from "../ipc/webcontents-lifetime";

// ── Faststart types ────────────────────────────────────────────────

interface Mp4Atom {
    type: string;
    offset: number;
    size: number;
}
/** A segment of the virtual faststart file. */
interface VirtualSegment {
    virtualStart: number;
    size: number;
    source: "file" | "buffer";
    fileOffset: number;    // meaningful when source === "file"
    buffer: Buffer | null; // meaningful when source === "buffer"
}

/** Virtual file layout that presents moov before mdat. */
interface FaststartLayout {
    totalSize: number;
    segments: VirtualSegment[];
    filePath: string;
}

// ── Session types ──────────────────────────────────────────────────

interface SessionData {
    config: VideoStreamSessionConfig;
    pageId: string | undefined;
    pipeResourceId?: string;
    /** The window document that asked for the session; the session ends with it. */
    owner: WebContents;
    stopWatchingOwner: () => void;
    faststart?: FaststartLayout;
    activePipeRequests: Set<AbortController>;
}

const sessions = new Map<string, SessionData>();
let httpServer: http.Server | undefined; // set only while listening
let currentPort = 0;
let requestedPort = 0;
let stopCount = 0;
const startServerOnce = coalescePendingCall(startServer);

// ── Public API ──────────────────────────────────────────────────────

export async function createSession(
    config: VideoStreamSessionConfig,
    port = profileDefaultPort(7866, applicationProfileName()),
    owner: WebContents,
): Promise<VideoStreamSessionResult> {
    const sourceCount = [config.filePath !== undefined, config.url !== undefined, config.pipe === true]
        .filter(Boolean).length;
    if (sourceCount !== 1) {
        throw new Error("A video stream session must have exactly one source.");
    }
    if (config.pipe === true && !config.pipeResourceId) {
        throw new Error("A pipe video stream session requires a resource id.");
    }
    const sessionId = randomUUID();
    // Watched before the first await, so a reload during the start leaves no session behind.
    let ownerGone = false;
    const stopWatchingOwner = onWebContentsGone(owner, () => {
        ownerGone = true;
        removeSession(sessionId);
    });

    try {
        await ensureServerRunning(port);

        let faststart: FaststartLayout | undefined;
        if (config.filePath && /\.mp4$/i.test(config.filePath)) {
            const layout = await buildFaststartLayout(config.filePath);
            if (layout) faststart = layout;
        }

        if (ownerGone || owner.isDestroyed()) {
            throw new Error("The window that asked for the video stream is gone.");
        }
        if (config.pipe === true) {
            boardPipeService.registerResourceIfUnowned(config.pipeResourceId, owner);
        }
        sessions.set(sessionId, {
            config,
            pageId: config.pageId,
            pipeResourceId: config.pipeResourceId,
            owner,
            stopWatchingOwner,
            faststart,
            activePipeRequests: new Set(),
        });
        return {
            sessionId,
            streamingUrl: `http://127.0.0.1:${currentPort}/video-stream/${sessionId}`,
        };
    } catch (error) {
        stopWatchingOwner();
        throw error;
    }
}

export function deleteSession(sessionId: string): void {
    removeSession(sessionId);
}

export function deleteSessionsByPage(pageId: string, owner: WebContents): void {
    // A moved page keeps its id, so only the sender's own sessions are its to end.
    for (const [id, session] of sessions) {
        if (session.pageId === pageId && session.owner === owner) removeSession(id);
    }
}

function removeSession(sessionId: string): void {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.stopWatchingOwner();
    abortPipeRequests(session);
    if (session.pipeResourceId) {
        boardPipeService.unregisterResource(session.pipeResourceId, session.owner);
    }
    sessions.delete(sessionId);
}

export function stopVideoStreamServer(): void {
    stopCount++;
    httpServer?.close();
    httpServer = undefined;
    for (const sessionId of sessions.keys()) removeSession(sessionId);
}

// ── Server lifecycle ────────────────────────────────────────────────

/** Calls made while the server starts or runs keep the port of the first one. */
function ensureServerRunning(port: number): Promise<void> {
    if (httpServer) return Promise.resolve();
    requestedPort = port;
    return startServerOnce();
}

async function startServer(): Promise<void> {
    const port = requestedPort; // read before any await: the first caller's port
    const stops = stopCount;
    const server = http.createServer(handleRequest);
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
    });
    // Closed here and not by the stop: closing before "listening" would leave the start unsettled.
    if (stops !== stopCount) {
        server.close();
        throw new Error("The video stream server was stopped.");
    }
    httpServer = server;
    currentPort = port;
}

// ── Request handler ─────────────────────────────────────────────────

function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    // CORS headers so the renderer <video> element can load from localhost
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
    }

    const match = req.url?.match(/^\/video-stream\/([^/?]+)/);
    if (!match) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Not Found");
        return;
    }

    const sessionId = match[1];
    const session = sessions.get(sessionId);

    if (!session) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Session not found or expired");
        return;
    }

    const rangeHeader = req.headers.range;
    const { config } = session;

    const onError = (err: unknown) => {
        if (res.destroyed) return;
        if (!res.headersSent) {
            res.writeHead(500, { "Content-Type": "text/plain" });
            res.end(errMessage(err, "Internal Server Error"));
        } else if (!res.writableEnded) {
            res.destroy(new Error(errMessage(err, "Internal Server Error")));
        }
    };

    if (config.pipe === true) {
        handlePipeRequest(session, req, rangeHeader, res);
    } else if (config.filePath) {
        if (session.faststart) {
            handleFaststartRequest(session.faststart, rangeHeader, res).catch(onError);
        } else {
            handleFileRequest(config.filePath, rangeHeader, res).catch(onError);
        }
    } else if (config.url) {
        handleHttpRequest(config, rangeHeader, res, req.method === "HEAD").catch(onError);
    } else {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid session config: no filePath or url");
    }
}

// ── File source (passthrough, no reorder) ──────────────────────────

async function handleFileRequest(
    filePath: string,
    rangeHeader: string | undefined,
    res: http.ServerResponse,
): Promise<void> {
    const stat = await fs.promises.stat(filePath);
    await serveRange(res, rangeHeader, stat.size, mimeTypeForPath(filePath), async (range) => {
        const stream = fs.createReadStream(filePath, { start: range.start, end: range.end });
        try {
            await pipeline(stream, res);
        } catch (error: unknown) {
            if (isPrematureClose(error) && res.destroyed) return;
            throw error;
        }
    });
}

async function serveRange(
    res: http.ServerResponse,
    rangeHeader: string | undefined,
    totalSize: number,
    contentType: string,
    writeRange: (range: ByteRange) => Promise<void>,
): Promise<void> {
    const range = rangeHeader ? parseRangeHeader(rangeHeader, totalSize) : null;
    if (rangeHeader && !range) {
        res.writeHead(416, { "Content-Range": unsatisfiableContentRangeHeader(totalSize) });
        res.end();
        return;
    }
    if (range) {
        res.writeHead(206, {
            "Content-Type": contentType,
            "Content-Range": contentRangeHeader(range, totalSize),
            "Accept-Ranges": "bytes",
            "Content-Length": contentLength(range),
        });
        await writeRange(range);
        return;
    }
    res.writeHead(200, { "Content-Type": contentType, "Accept-Ranges": "bytes", "Content-Length": totalSize });
    if (totalSize > 0) await writeRange({ start: 0, end: totalSize - 1 });
    else res.end();
}

// ── Faststart file source (moov relocated before mdat) ─────────────

async function handleFaststartRequest(
    layout: FaststartLayout,
    rangeHeader: string | undefined,
    res: http.ServerResponse,
): Promise<void> {
    const { totalSize, filePath } = layout;
    await serveRange(res, rangeHeader, totalSize, mimeTypeForPath(filePath), (range) =>
        streamVirtualRange(layout, range.start, range.end, res));
}

/** Serve a byte range from the virtual faststart layout. */
async function streamVirtualRange(
    layout: FaststartLayout,
    start: number,
    end: number,
    res: http.ServerResponse,
): Promise<void> {
    for (const seg of layout.segments) {
        if (res.destroyed) break;

        const segEnd = seg.virtualStart + seg.size - 1;
        if (segEnd < start) continue;  // segment entirely before range
        if (seg.virtualStart > end) break; // past range

        const overlapStart = Math.max(start, seg.virtualStart);
        const overlapEnd = Math.min(end, segEnd);
        const segOffset = overlapStart - seg.virtualStart;
        const segLength = overlapEnd - overlapStart + 1;

        if (seg.source === "buffer" && seg.buffer) {
            const slice = seg.buffer.subarray(segOffset, segOffset + segLength);
            await writeResponseChunk(slice, res);
        } else {
            const fileStart = seg.fileOffset + segOffset;
            const fileEnd = fileStart + segLength - 1;
            await pipeFileRange(layout.filePath, fileStart, fileEnd, res);
        }
    }
    if (!res.destroyed) res.end();
}

/** Pipe a byte range from a file to a writable stream (without ending it). */
async function pipeFileRange(
    filePath: string,
    start: number,
    end: number,
    dest: http.ServerResponse,
): Promise<void> {
    const stream = fs.createReadStream(filePath, { start, end });
    try {
        await pipeline(stream, dest, { end: false });
    } catch (error: unknown) {
        if (isPrematureClose(error) && dest.destroyed) return;
        throw error;
    }
}

function isPrematureClose(error: unknown): boolean {
    return typeof error === "object" && error !== null && "code" in error
        && (error as { code?: unknown }).code === "ERR_STREAM_PREMATURE_CLOSE";
}

function writeResponseChunk(chunk: Uint8Array, res: http.ServerResponse): Promise<void> {
    if (res.destroyed || res.writableEnded) return Promise.resolve();
    if (res.write(chunk)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
        const cleanup = (): void => {
            res.removeListener("drain", onDrain);
            res.removeListener("close", onClose);
            res.removeListener("error", onError);
        };
        const onDrain = (): void => { cleanup(); resolve(); };
        const onClose = (): void => { cleanup(); resolve(); };
        const onError = (error: Error): void => { cleanup(); reject(error); };
        res.once("drain", onDrain);
        res.once("close", onClose);
        res.once("error", onError);
        if (res.destroyed || res.writableEnded) onClose();
    });
}

// ── Faststart layout builder ───────────────────────────────────────

/**
 * Analyse an MP4 file and, if the moov atom comes after mdat,
 * build a virtual layout that presents moov first.
 * Returns null if the file is already faststart or not an MP4.
 */
async function buildFaststartLayout(filePath: string): Promise<FaststartLayout | null> {
    const stat = await fs.promises.stat(filePath);
    const fileSize = stat.size;
    const fd = fs.openSync(filePath, "r");

    try {
        const atoms = parseTopLevelAtoms(fd, fileSize);
        const moovAtom = atoms.find((a) => a.type === "moov");
        const firstMdat = atoms.find((a) => a.type === "mdat");

        if (!moovAtom || !firstMdat) return null;
        if (moovAtom.offset < firstMdat.offset) return null; // already faststart

        // Read moov into buffer and adjust chunk offsets
        const moovBuf = Buffer.alloc(moovAtom.size);
        fs.readSync(fd, moovBuf, 0, moovAtom.size, moovAtom.offset);
        adjustChunkOffsets(moovBuf, moovAtom.size);

        // Build virtual segment list: [pre-mdat atoms] [moov] [mdat+ atoms]
        const segments: VirtualSegment[] = [];
        let virtualPos = 0;

        // 1. Atoms before the first mdat (ftyp, free, etc.)
        for (const atom of atoms) {
            if (atom.offset >= firstMdat.offset) break;
            if (atom.type === "moov") continue; // moov before mdat is impossible here, but guard anyway
            segments.push({
                virtualStart: virtualPos,
                size: atom.size,
                source: "file",
                fileOffset: atom.offset,
                buffer: null,
            });
            virtualPos += atom.size;
        }

        // 2. Relocated moov (from buffer with adjusted offsets)
        segments.push({
            virtualStart: virtualPos,
            size: moovAtom.size,
            source: "buffer",
            fileOffset: 0,
            buffer: moovBuf,
        });
        virtualPos += moovAtom.size;

        // 3. mdat atoms and anything else after them (excluding moov)
        for (const atom of atoms) {
            if (atom.offset < firstMdat.offset) continue;
            if (atom.type === "moov") continue;
            segments.push({
                virtualStart: virtualPos,
                size: atom.size,
                source: "file",
                fileOffset: atom.offset,
                buffer: null,
            });
            virtualPos += atom.size;
        }

        return { totalSize: virtualPos, segments, filePath };
    } finally {
        fs.closeSync(fd);
    }
}

// ── MP4 atom parsing ───────────────────────────────────────────────

function parseTopLevelAtoms(fd: number, fileSize: number): Mp4Atom[] {
    const atoms: Mp4Atom[] = [];
    let offset = 0;
    const header = Buffer.alloc(16);

    while (offset < fileSize && atoms.length < 50) {
        const n = fs.readSync(fd, header, 0, 16, offset);
        if (n < 8) break;

        let size = header.readUInt32BE(0);
        const type = header.toString("ascii", 4, 8);

        if (size === 1 && n >= 16) {
            // 64-bit extended size
            const hi = header.readUInt32BE(8);
            const lo = header.readUInt32BE(12);
            size = hi * 4294967296 + lo; // hi * 2^32 + lo
        }
        if (size === 0) size = fileSize - offset; // extends to EOF
        if (size < 8) break;

        atoms.push({ type, offset, size });
        offset += size;
    }
    return atoms;
}

// ── Chunk offset adjustment (stco / co64) ──────────────────────────

/** Container atom types that may hold stco/co64 deeper inside. */
const CONTAINER_ATOMS = new Set([
    "moov", "trak", "mdia", "minf", "stbl", "edts", "udta", "meta", "ilst", "mvex", "sinf", "schi",
]);

/**
 * Walk the moov buffer, find every stco and co64 atom, and add `delta`
 * to each chunk offset.  This compensates for moov being moved before mdat.
 *
 * `buf` is the full moov atom including its 8-byte header.
 * `delta` is `moov.size` (the amount mdat shifted right).
 */
function adjustChunkOffsets(buf: Buffer, delta: number): void {
    // Start parsing after the moov atom header (8 bytes)
    walkAtoms(buf, 8, buf.length, delta);
}

function walkAtoms(buf: Buffer, start: number, end: number, delta: number): void {
    let pos = start;
    while (pos + 8 <= end) {
        const size = buf.readUInt32BE(pos);
        const type = buf.toString("ascii", pos + 4, pos + 8);
        if (size < 8 || pos + size > end) break;

        if (type === "stco") {
            patchStco(buf, pos, delta);
        } else if (type === "co64") {
            patchCo64(buf, pos, delta);
        } else if (CONTAINER_ATOMS.has(type)) {
            walkAtoms(buf, pos + 8, pos + size, delta);
        }

        pos += size;
    }
}

/** Patch 32-bit chunk offsets in an stco atom. */
function patchStco(buf: Buffer, atomPos: number, delta: number): void {
    // Layout: [size:4][type:4][version+flags:4][count:4][offsets:4*N]
    const countPos = atomPos + 12;
    if (countPos + 4 > buf.length) return;
    const count = buf.readUInt32BE(countPos);
    const base = countPos + 4;

    for (let i = 0; i < count; i++) {
        const p = base + i * 4;
        if (p + 4 > buf.length) break;
        buf.writeUInt32BE(buf.readUInt32BE(p) + delta, p);
    }
}

/** Patch 64-bit chunk offsets in a co64 atom. */
function patchCo64(buf: Buffer, atomPos: number, delta: number): void {
    // Layout: [size:4][type:4][version+flags:4][count:4][offsets:8*N]
    const countPos = atomPos + 12;
    if (countPos + 4 > buf.length) return;
    const count = buf.readUInt32BE(countPos);
    const base = countPos + 4;

    for (let i = 0; i < count; i++) {
        const p = base + i * 8;
        if (p + 8 > buf.length) break;
        const hi = buf.readUInt32BE(p);
        const lo = buf.readUInt32BE(p + 4);
        const val = hi * 4294967296 + lo + delta;
        buf.writeUInt32BE(Math.floor(val / 4294967296), p);
        buf.writeUInt32BE(val % 4294967296, p + 4);
    }
}

// ── HTTP source ─────────────────────────────────────────────────────

async function handleHttpRequest(
    config: VideoStreamSessionConfig,
    rangeHeader: string | undefined,
    res: http.ServerResponse,
    headOnly: boolean,
): Promise<void> {
    const { url, headers: customHeaders = {}, method = "GET" } = config;

    if (!url) {
        res.writeHead(400, { "Content-Type": "text/plain" });
        res.end("Invalid session config: no url");
        return;
    }

    // Force identity encoding so Range byte offsets match raw content bytes
    const requestHeaders: Record<string, string> = {
        ...customHeaders,
        "Accept-Encoding": "identity",
    };

    if (rangeHeader) {
        requestHeaders["Range"] = rangeHeader;
    }

    const request = new AbortController();
    // "close" also follows a complete response; then the source socket goes back to the keep-alive pool.
    res.once("close", () => { if (!res.writableFinished) request.abort(); });
    const sourceResponse = await makeHttpRequest(url, method, requestHeaders, request.signal);
    const statusCode = sourceResponse.statusCode ?? 200;

    const forwardHeaders: Record<string, string | number> = {
        "Accept-Ranges": "bytes",
    };

    const contentType = sourceResponse.headers["content-type"];
    if (contentType) {
        forwardHeaders["Content-Type"] = Array.isArray(contentType) ? contentType[0] : contentType;
    }

    const contentLength = sourceResponse.headers["content-length"];
    if (contentLength) {
        forwardHeaders["Content-Length"] = Array.isArray(contentLength) ? contentLength[0] : contentLength;
    }

    const contentRange = sourceResponse.headers["content-range"];
    if (contentRange) {
        forwardHeaders["Content-Range"] = Array.isArray(contentRange) ? contentRange[0] : contentRange;
    }

    res.writeHead(statusCode, forwardHeaders);
    if (headOnly) {
        sourceResponse.destroy();
        res.end();
        return;
    }
    await pipeline(sourceResponse, res);
}

// ── HTTP request helper ─────────────────────────────────────────────

function makeHttpRequest(
    url: string,
    method: string,
    headers: Record<string, string>,
    signal: AbortSignal,
    redirectsLeft = 10,
): Promise<http.IncomingMessage> {
    return new Promise((resolve, reject) => {
        const urlObj = new URL(url);
        const isHttps = urlObj.protocol === "https:";
        const lib: typeof http | typeof https = isHttps ? https : http;

        const options: http.RequestOptions = {
            hostname: urlObj.hostname,
            port: urlObj.port ? parseInt(urlObj.port, 10) : (isHttps ? 443 : 80),
            path: urlObj.pathname + urlObj.search,
            method,
            headers,
            signal,
        };

        const req = lib.request(options, (res) => {
            const status = res.statusCode ?? 0;
            if (isRedirectStatus(status)) {
                const location = res.headers.location;
                if (!location || redirectsLeft <= 0) {
                    res.destroy();
                    reject(new Error(location ? "Too many redirects" : "Redirect without Location"));
                    return;
                }
                res.resume(); // drain redirect body
                let hop: RedirectHop;
                try {
                    hop = redirectHop({ url, method, headers }, status, location);
                } catch (error: unknown) {
                    res.destroy();
                    reject(error);
                    return;
                }
                makeHttpRequest(hop.url, hop.method, hop.headers, signal, redirectsLeft - 1)
                    .then(resolve, reject);
                return;
            }
            resolve(res);
        });

        req.on("error", reject);
        req.end();
    });
}

// ── Utilities ───────────────────────────────────────────────────────

function abortPipeRequests(session: SessionData): void {
    for (const controller of session.activePipeRequests) controller.abort();
    session.activePipeRequests.clear();
}

function handlePipeRequest(
    session: SessionData,
    req: http.IncomingMessage,
    rangeHeader: string | undefined,
    res: http.ServerResponse,
): void {
    const controller = new AbortController();
    session.activePipeRequests.add(controller);
    const abort = (): void => controller.abort();
    req.once("aborted", abort);
    res.once("close", abort);
    void servePipeRequest(session, rangeHeader, res, controller.signal)
        .catch((error: unknown) => {
            if (controller.signal.aborted || res.destroyed || isPrematureClose(error)) return;
            const status = error instanceof BoardPipeError ? error.status : 503;
            if (!res.headersSent) {
                res.writeHead(status, { "Content-Type": "text/plain" });
                res.end(errMessage(error, "Board pipe unavailable."));
            } else if (!res.writableEnded) {
                res.destroy(new Error(errMessage(error, "Board pipe unavailable.")));
            }
        })
        .finally(() => {
            session.activePipeRequests.delete(controller);
            req.removeListener("aborted", abort);
            res.removeListener("close", abort);
        });
}

async function servePipeRequest(
    session: SessionData,
    rangeHeader: string | undefined,
    res: http.ServerResponse,
    signal: AbortSignal,
): Promise<void> {
    const resourceId = session.pipeResourceId;
    if (!resourceId) throw new Error("The pipe video stream session has no resource owner.");

    const result = await readPipeRange("resource", resourceId, undefined, rangeHeader, signal);
    res.writeHead(result.status, result.headers);
    if (result.status === 416) {
        res.end();
        return;
    }
    for await (const chunk of result.chunks) {
        if (signal.aborted || res.destroyed) return;
        await writeResponseChunk(chunk, res);
        if (res.destroyed) return;
    }
    if (!res.destroyed && !res.writableEnded) res.end();
}
