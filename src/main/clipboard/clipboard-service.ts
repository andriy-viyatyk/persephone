import path from "node:path";
import { app, clipboard, ClipboardItem, nativeImage, webContents } from "electron";
import type {
    ClipboardDropEffect,
    ClipboardFlavor,
    ClipboardHistorySnapshot,
    ClipboardStatus,
} from "../../ipc/clipboard-ipc";
import { errMessage } from "../../shared/utils";
import { SerialQueue } from "../../shared/serial-queue";
import { writeClipboardFiles } from "./clip-service";
import { isPrivateCopyInFront } from "./private-copy";
import { getNativeHelperPath } from "../processes/native-helper";
import { openWindows } from "../windows/open-windows";
import { SidecarProcess } from "../processes/sidecar-process";
import { ClipboardWatcherPing } from "./clipboard-watch-ping";
import { getPlatformFeature } from "../../shared/platform-features";
import {
    ClipboardHistoryStore,
    isDropEffect,
    LEGACY_FILES_SUFFIX,
    PAYLOAD_FLAVORS,
    type ClipboardCapturedPayload,
    type ClipboardHistoryStoredItem,
} from "./clipboard-history-store";

const READINESS_TIMEOUT_MS = 20_000;
const PING_INTERVAL_MS = 1_000;
const SEQUENCE_ANSWER_TIMEOUT_MS = 3_000;
const DEAF_AHEAD_PONG_THRESHOLD = 3;
const UINT32_HALF_RANGE = 0x80000000;
/** `clipboard.history` is a per-OS constant; read it once here. */
const historyAvailable = getPlatformFeature("clipboard.history").available;

interface ClipboardFormat {
    id: number;
    name: string | null;
}

interface ClipboardChangeEvent {
    type: "clipboard-change";
    sequence: number;
    timestampMs: number;
    formats: ClipboardFormat[];
    exclusion: {
        excludeClipboardContentFromMonitorProcessing: boolean;
        canIncludeInClipboardHistory: { present: boolean; value: number | null };
        /** Which process owns the copied content, and whether that is us. A copy made
         *  by Persephone itself is history material even when Chromium marked it
         *  otherwise - see the watcher's `parse_trusted_pid` for why. */
        ownerPid: number | null;
        ownerTrusted: boolean;
        inspectionFailed: boolean;
        excluded: boolean;
    };
    files: ClipboardFileListWire | null;
}

interface ClipboardFileListWire {
    paths: string[];
    dropEffect: ClipboardDropEffect;
}

interface ClipboardPong {
    type: "pong";
    sequence: number;
    lastEmittedSequence: number | null;
}

type CapturedPayload = ClipboardCapturedPayload;

interface LoadedPayloads {
    bytes: Partial<Record<ClipboardFlavor, Buffer>>;
    images: Partial<Record<ClipboardFlavor, Electron.NativeImage>>;
    files?: ClipboardFileListWire;
}

const mutationQueue = new SerialQueue();

let enabled = false;
let lastError: string | undefined;
let health: ClipboardStatus["health"] = "disabled";
let lastEmittedSequence: number | null = null;
let lastObservedSequence: number | null = null;
let pendingDeafCount = 0;
let pingTimer: NodeJS.Timeout | undefined;
const monitoringOwners = new Set<number>();
const ownerCleanup = new Map<number, () => void>();

function log(line: string): void {
    console.log(`[Clipboard] ${line}`);
}

const sidecar = new SidecarProcess({
    name: "Clipboard",
    isReady: (line) => line === "clipboard-watch: ready",
    readinessTimeoutMs: READINESS_TIMEOUT_MS,
    log: (line) => {
        // Protocol traffic is not diagnostics. A ping runs every second while the
        // Clipboard panel is open, so echoing pongs floods the terminal, and a
        // change event would additionally print copied file paths there. Only
        // lines the protocol does not claim — the readiness sentinel, watcher
        // stderr, and SidecarProcess's own lifecycle messages — reach the log.
        if (!processSidecarLine(line)) log(line);
    },
    onReady: () => {
        lastError = undefined;
        health = "running";
        broadcastStatus();
    },
    onUnexpectedExit: (code) => {
        watcherPing.reset();
        health = "error";
        lastError = `Clipboard watcher stopped unexpectedly (exit code ${code})`;
        broadcastStatus();
    },
});

const watcherPing = new ClipboardWatcherPing((line) => sidecar.writeLine(line));

function getClipboardDirectory(): string {
    return path.join(app.getPath("userData"), "data", "clipboard");
}

const history = new ClipboardHistoryStore({
    directory: getClipboardDirectory,
    log,
    onChanged: (change) => openWindows.send("eClipboardHistoryChanged", change),
});

function getStatus(): ClipboardStatus {
    if (!historyAvailable) {
        return { enabled: false, running: false, health: "disabled", monitoring: false };
    }
    return {
        enabled,
        running: sidecar.isRunning,
        health,
        monitoring: monitoringOwners.size > 0,
        ...(lastError ? { error: lastError } : {}),
    };
}

function broadcastStatus(): void {
    openWindows.send("eClipboardStatusChanged", getStatus());
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    return mutationQueue.run(operation);
}

function isValidFilePath(filePath: unknown): filePath is string {
    return typeof filePath === "string" &&
        filePath.length > 0 &&
        !filePath.includes("\0") &&
        (path.win32.isAbsolute(filePath) || path.isAbsolute(filePath));
}

function isValidFileList(value: unknown): value is ClipboardFileListWire {
    if (!value || typeof value !== "object") return false;
    const candidate = value as { paths?: unknown; dropEffect?: unknown };
    return Array.isArray(candidate.paths) &&
        candidate.paths.length > 0 &&
        candidate.paths.every(isValidFilePath) &&
        isDropEffect(candidate.dropEffect);
}

function isUint32(value: unknown): value is number {
    return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;
}

function isClipboardChange(value: unknown): value is ClipboardChangeEvent {
    if (!value || typeof value !== "object") return false;
    const candidate = value as Partial<ClipboardChangeEvent>;
    const exclusion = candidate.exclusion;
    if (candidate.type !== "clipboard-change" ||
        !isUint32(candidate.sequence) ||
        typeof candidate.timestampMs !== "number" ||
        !Number.isFinite(candidate.timestampMs) ||
        !Array.isArray(candidate.formats) ||
        !exclusion ||
        typeof exclusion !== "object") {
        return false;
    }

    const decision = exclusion.canIncludeInClipboardHistory;
    if (typeof exclusion.excludeClipboardContentFromMonitorProcessing !== "boolean" ||
        typeof exclusion.ownerTrusted !== "boolean" ||
        (exclusion.ownerPid !== null && !isUint32(exclusion.ownerPid)) ||
        typeof exclusion.inspectionFailed !== "boolean" ||
        typeof exclusion.excluded !== "boolean" ||
        !decision ||
        typeof decision !== "object" ||
        typeof decision.present !== "boolean" ||
        (decision.value !== null && !isUint32(decision.value)) ||
        (!decision.present && decision.value !== null)) {
        return false;
    }

    if (!candidate.formats.every((format) =>
        !!format &&
        typeof format === "object" &&
        isUint32(format.id) &&
        (typeof format.name === "string" || format.name === null))) {
        return false;
    }

    return candidate.files === null || isValidFileList(candidate.files);
}

function isClipboardPong(value: unknown): value is ClipboardPong {
    if (!value || typeof value !== "object") return false;
    const candidate = value as Partial<ClipboardPong>;
    return candidate.type === "pong" &&
        isUint32(candidate.sequence) &&
        (candidate.lastEmittedSequence === null || isUint32(candidate.lastEmittedSequence));
}

function hasFormat(formats: ClipboardFormat[], ids: number[], name?: string): boolean {
    const wantedName = name?.toLowerCase();
    return formats.some((format) =>
        ids.includes(format.id) ||
        (wantedName !== undefined && format.name?.toLowerCase() === wantedName),
    );
}

async function readLivePayloads(formats: ClipboardFormat[]): Promise<CapturedPayload[]> {
    const payloads: CapturedPayload[] = [];

    let items: Electron.ClipboardItem[] = [];
    try {
        items = await clipboard.read();
    } catch (err) {
        log(`Failed to read clipboard: ${errMessage(err)}`);
    }

    if (hasFormat(formats, [], "HTML Format")) {
        try {
            const item = items.find((candidate) => candidate.types.includes("text/html"));
            const html = item ? await (await item.getType("text/html")).text() : "";
            if (html) payloads.push({ flavor: "html", bytes: Buffer.from(html, "utf8") });
        } catch (err) {
            log(`Failed to capture HTML: ${errMessage(err)}`);
        }
    }

    if (hasFormat(formats, [8, 17, 2], "PNG")) {
        try {
            const item = items.find((candidate) => candidate.types.includes("image/png"));
            if (item) {
                const bytes = Buffer.from(await (await item.getType("image/png")).arrayBuffer());
                if (bytes.length) payloads.push({ flavor: "image", bytes });
            }
        } catch (err) {
            log(`Failed to capture image: ${errMessage(err)}`);
        }
    }

    if (hasFormat(formats, [13, 1, 7])) {
        try {
            const item = items.find((candidate) => candidate.types.includes("text/plain"));
            if (item) payloads.push({ flavor: "text", bytes: Buffer.from(await (await item.getType("text/plain")).text(), "utf8") });
        } catch (err) {
            log(`Failed to capture text: ${errMessage(err)}`);
        }
    }

    return payloads;
}

async function captureChange(event: ClipboardChangeEvent): Promise<void> {
    if (!enabled || event.exclusion.excluded) return;

    // The files were read with the exclusion flags; everything else is read from the clipboard of now.
    const files = event.files && isValidFileList(event.files) ? event.files : null;
    let payloads: CapturedPayload[] = [];
    if (lastEmittedSequence === event.sequence) {
        payloads = await readLivePayloads(event.formats);
        if (payloads.length &&
            await watcherPing.currentSequence(SEQUENCE_ANSWER_TIMEOUT_MS) !== event.sequence) payloads = [];
    }

    if (!enabled) return;
    await history.capture(payloads, files, event.timestampMs);
}

function markEmittedSequence(sequence: number): void {
    lastEmittedSequence = sequence;
    if (lastObservedSequence !== null && isAheadOrEqual(sequence, lastObservedSequence)) {
        pendingDeafCount = 0;
        if (sidecar.isRunning && monitoringOwners.size > 0 && health === "deaf") {
            health = "healthy";
            lastError = undefined;
            broadcastStatus();
        }
    }
}

function isAheadOrEqual(value: number, reference: number): boolean {
    const distance = (value - reference) >>> 0;
    return distance < UINT32_HALF_RANGE;
}

function processPong(pong: ClipboardPong): void {
    if (monitoringOwners.size === 0) return;
    lastObservedSequence = pong.sequence;
    lastEmittedSequence = pong.lastEmittedSequence;

    if (!sidecar.isRunning) return;
    if (lastEmittedSequence === null) {
        pendingDeafCount = 0;
        health = "healthy";
        lastError = undefined;
        broadcastStatus();
        return;
    }

    const distance = (pong.sequence - lastEmittedSequence) >>> 0;
    const ahead = distance > 0 && distance < UINT32_HALF_RANGE;
    if (ahead) {
        pendingDeafCount += 1;
        if (pendingDeafCount >= DEAF_AHEAD_PONG_THRESHOLD) {
            health = "deaf";
            lastError = "Clipboard watcher is not delivering clipboard changes";
            broadcastStatus();
        }
        return;
    }

    pendingDeafCount = 0;
    if (health === "deaf" || health === "error") {
        health = "healthy";
        lastError = undefined;
        broadcastStatus();
    } else if (health !== "healthy") {
        health = "healthy";
        broadcastStatus();
    }
}

/** Handle one watcher stdout line. Returns whether the protocol claimed it —
 *  the caller logs only what it did not, so protocol traffic stays out of the
 *  terminal. */
function processSidecarLine(line: string): boolean {
    if (!line.startsWith("{")) return false;
    try {
        const parsed: unknown = JSON.parse(line);
        if (isClipboardChange(parsed)) {
            markEmittedSequence(parsed.sequence);
            // Chromium writes a page's copy as our own process, so "not for history" is decided here, before any wait.
            const lastUsedWindow = openWindows.liveRenderers({ includeBoardMode: true, readyOnly: true })[0];
            if (!(parsed.exclusion.ownerTrusted && isPrivateCopyInFront(lastUsedWindow))) {
                void enqueue(() => captureChange(parsed));
            }
            return true;
        }
        if (isClipboardPong(parsed)) {
            if (watcherPing.accept(parsed.sequence)) processPong(parsed);
            return true;
        }
        // Parsed, but no known type: unexpected, so let it through to the log.
        return false;
    } catch (err) {
        log(`Failed to parse watcher output: ${errMessage(err)}`);
        log(line);
        return true;
    }
}

function pingWatcher(): void {
    if (!sidecar.isRunning) return;
    if (watcherPing.isSilent() && health !== "error") {
        health = "error";
        lastError = "Clipboard watcher did not answer a health ping";
        broadcastStatus();
    }
    if (!watcherPing.sendHealthPing()) {
        health = "error";
        lastError = "Clipboard watcher did not accept a health ping";
        broadcastStatus();
    }
}

function startPingMonitoring(): void {
    if (pingTimer) return;
    watcherPing.resetSilence();
    pingTimer = setInterval(pingWatcher, PING_INTERVAL_MS);
}

function stopPingMonitoring(): void {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = undefined;
    pendingDeafCount = 0;
    lastObservedSequence = null;
}

function registerOwner(ownerId: number): void {
    monitoringOwners.add(ownerId);
    const owner = webContents.fromId(ownerId);
    if (owner && !ownerCleanup.has(ownerId)) {
        const cleanup = () => {
            ownerCleanup.delete(ownerId);
            monitoringOwners.delete(ownerId);
            if (monitoringOwners.size === 0) {
                stopPingMonitoring();
                if (sidecar.isRunning && (health === "deaf" || health === "error")) {
                    health = "running";
                    lastError = undefined;
                }
            }
            broadcastStatus();
        };
        ownerCleanup.set(ownerId, cleanup);
        owner.once("destroyed", cleanup);
    }
}

function unregisterOwner(ownerId: number): void {
    monitoringOwners.delete(ownerId);
    const cleanup = ownerCleanup.get(ownerId);
    if (cleanup) {
        const owner = webContents.fromId(ownerId);
        owner?.removeListener("destroyed", cleanup);
        ownerCleanup.delete(ownerId);
    }
    if (monitoringOwners.size === 0) {
        stopPingMonitoring();
        if (sidecar.isRunning && (health === "deaf" || health === "error")) {
            health = "running";
            lastError = undefined;
        }
    }
}

function resetHealthForStart(): void {
    watcherPing.reset();
    lastError = undefined;
    pendingDeafCount = 0;
    lastObservedSequence = null;
    lastEmittedSequence = null;
    health = "starting";
    broadcastStatus();
}

async function startWatcher(): Promise<ClipboardStatus> {
    resetHealthForStart();
    // The watcher exempts our own copies from Chromium's "not history material" marker,
    // which it stamps on every Ctrl+C and Copy performed in a renderer. Chromium writes the
    // clipboard from the main process, so this pid is the owner such a copy carries.
    const result = await sidecar.start(
        getNativeHelperPath(),
        ["clipboard-watch", "--trusted-pid", String(process.pid)],
        { windowsHide: true },
    );
    if (!result.success) {
        health = "error";
        lastError = result.error ?? "Clipboard watcher failed to start";
        broadcastStatus();
    }
    return getStatus();
}

async function stopWatcher(): Promise<void> {
    stopPingMonitoring();
    await sidecar.stopAndWaitGracefully();
    lastError = undefined;
    health = "disabled";
    broadcastStatus();
}

function markDisabled(): void {
    enabled = false;
    lastError = undefined;
    health = "disabled";
    stopPingMonitoring();
}

/** The feature is off on this OS: nothing runs, nothing is stored, the status says "disabled". */
function disableUnsupported(): ClipboardStatus {
    markDisabled();
    return getStatus();
}

async function setEnabledInternal(value: boolean, cap: number): Promise<ClipboardStatus> {
    if (!historyAvailable) return disableUnsupported();
    await history.setLimit(cap);

    if (!value) {
        enabled = false;
        await stopWatcher();
        return getStatus();
    }

    enabled = true;
    if (sidecar.isRunning) return getStatus();
    return startWatcher();
}

export function setClipboardEnabled(value: boolean, cap: number): Promise<ClipboardStatus> {
    // A capture that runs or waits in the queue must not write after history was switched off.
    if (!value) enabled = false;
    return enqueue(() => setEnabledInternal(value, cap));
}

export function getClipboardStatus(): ClipboardStatus {
    return getStatus();
}

export function getClipboardHistory(): Promise<ClipboardHistorySnapshot> {
    return enqueue(async () => {
        await history.load();
        return history.snapshot();
    });
}

export function removeClipboardItem(id: string): Promise<void> {
    return enqueue(() => history.remove(id));
}

export function clearClipboardHistory(): Promise<void> {
    return enqueue(() => history.clear());
}

async function decodeUtf8(bytes: Buffer): Promise<string> {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function parseFileListPayload(
    text: string,
    filePath: string,
    dropEffect: ClipboardDropEffect | undefined,
): ClipboardFileListWire | null {
    if (filePath.toLowerCase().endsWith(`.${LEGACY_FILES_SUFFIX}`)) {
        // Written by an earlier build as {"paths":[...],"dropEffect":"..."}.
        let parsed: unknown;
        try {
            parsed = JSON.parse(text);
        } catch (err) {
            log(`Clipboard file-list JSON is malformed: ${errMessage(err)}`);
            return null;
        }
        return isValidFileList(parsed) ? parsed : null;
    }

    const paths = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
    const candidate = { paths, dropEffect: dropEffect ?? "copy" };
    return isValidFileList(candidate) ? candidate : null;
}

async function loadPayloads(item: ClipboardHistoryStoredItem): Promise<LoadedPayloads | null> {
    const loaded: LoadedPayloads = { bytes: {}, images: {} };
    try {
        for (const flavor of PAYLOAD_FLAVORS) {
            const filePath = item.payloads[flavor];
            if (!filePath) continue;
            const bytes = await history.readPayload(item, flavor);
            if (!bytes) continue;
            loaded.bytes[flavor] = bytes;
            if (flavor === "text" || flavor === "html") {
                await decodeUtf8(bytes);
            } else if (flavor === "image") {
                const image = nativeImage.createFromBuffer(bytes);
                if (image.isEmpty()) return null;
                loaded.images[flavor] = image;
            } else {
                const parsed = parseFileListPayload(await decodeUtf8(bytes), filePath, item.dropEffect);
                if (!parsed) return null;
                loaded.files = parsed;
            }
        }
        return loaded;
    } catch (err) {
        log(`Failed to load clipboard payload: ${errMessage(err)}`);
        return null;
    }
}

export function copyClipboardItem(id: string): Promise<boolean> {
    return enqueue(async () => {
        await history.load();
        const item = history.find(id);
        if (!item) return false;
        const payloads = await loadPayloads(item);
        if (!payloads) return false;

        try {
            const text = payloads.bytes.text ? await decodeUtf8(payloads.bytes.text) : undefined;
            const html = payloads.bytes.html ? await decodeUtf8(payloads.bytes.html) : undefined;
            const image = payloads.images.image;
            if (item.primary !== "files") {
                if ((item.primary === "text" && text === undefined) ||
                    (item.primary === "html" && html === undefined) ||
                    (item.primary === "image" && !image)) return false;
                const data: Record<string, string | Blob> = {};
                if (text !== undefined) data["text/plain"] = text;
                if (item.primary !== "text") {
                    if (html !== undefined) data["text/html"] = html;
                    if (image) data["image/png"] = new Blob([new Uint8Array(image.toPNG())], { type: "image/png" });
                }
                await clipboard.write([new ClipboardItem(data)]);
                return true;
            }
            if (!payloads.files) return false;
            return writeClipboardFiles(payloads.files.paths, payloads.files.dropEffect === "cut");
        } catch (err) {
            log(`Failed to copy clipboard item: ${errMessage(err)}`);
            return false;
        }
    });
}

export function setClipboardHealthMonitoring(ownerId: number, active: boolean): ClipboardStatus {
    if (active) {
        registerOwner(ownerId);
        if (historyAvailable) startPingMonitoring();
    } else {
        unregisterOwner(ownerId);
    }
    broadcastStatus();
    return getStatus();
}

export function restartClipboard(cap: number): Promise<ClipboardStatus> {
    return enqueue(async () => {
        if (!historyAvailable) return disableUnsupported();
        await history.setLimit(cap);
        enabled = true;
        stopPingMonitoring();
        await sidecar.stopAndWaitGracefully();
        return startWatcher();
    });
}

export function shutdownClipboard(): void {
    sidecar.stop();
    watcherPing.reset();
    markDisabled();
}

/** Resolves when the history writes queued so far have finished. */
export const flushClipboardHistory = (): Promise<void> => mutationQueue.drain();
