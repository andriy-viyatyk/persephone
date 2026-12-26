import { applicationProfileName } from "../app/application-profile";
import path from "node:path";
import fs from "node:fs";
import { app, BrowserWindow, dialog, DownloadItem, Session, shell, WebContents } from "electron";
import { DownloadEntry } from "../../ipc/api-param-types";
import type { BrowserUrlMaskClaim } from "../../ipc/api-param-types";
import type { BoardNotifyMsg } from "../../ipc/board-bridge/port-protocol";
import type { EventApi } from "../../ipc/api-types";
import type { EventPayload } from "../../ipc/event-types";
import { sendRendererEvent } from "../../ipc/main/renderer-event-sender";
import { matchesBrowserUrlMask } from "../../shared/browser-url-masks";
import { openWindows } from "../windows/open-windows";
import { isPathInside, preparePath } from "../core/utils";
import { moveFileOver } from "../../shared/node/durable-file";
import { JsonFileStore } from "../storage/json-file-store";
import { rememberDirFromPick, resolveDefaultPath } from "../windows/dialog-folder-memory";
import { withNativeDialog } from "../windows/native-dialog-tracker";
import { pageOwnerOf } from "../browser/page-owner";
import { registerSessionSource } from "../network/session-src-protocol";
import { browserNetworkService } from "../network/browser-network-service";
import { torService } from "../network/tor-service";
import { isEndedPrivateSession, isPrivatePageSession, onPrivateSessionEnded } from "../browser/private-session";
import { errMessage } from "../../shared/utils";
import { testInstanceDownloadPath } from "../test-mode/downloads";
import { t } from "../../shared/i18n/t";
import { downloadRequestLimiter } from "../browser/download-request-limiter";
import { SavePathQueue } from "./download-path-queue";
import { cleanupDownloadCaptures, downloadCapture } from "./download-capture";

const MAX_PERSISTED = 5;
const PROGRESS_THROTTLE_MS = 500;
const TEMP_DOWNLOAD_FOLDER = "persephone-downloads";
/** A download still waiting for its Save dialog pauses once its temp file reaches this size. */
const UNCHOSEN_TEMP_LIMIT_BYTES = 32 * 1024 * 1024;

interface DownloadRecord {
    entry: DownloadEntry;
    item?: DownloadItem;
    tempPath: string;
    targetPath?: string;
    transferDone: boolean;
    finishing: boolean;
    /** Paused at the temp limit until a save path is chosen. */
    heldForPath?: boolean;
    /** A Save dialog is open (the first one or Save again). */
    choosingPath?: boolean;
    /** The session of the private page that owns this download; the download ends with it. */
    privateSession?: Session;
    /** That session ended while a Save dialog or the move was still running. */
    sessionEnded?: boolean;
    referrerUrl?: string;
    hostUrl?: string;
    /** Whether the Mark-of-the-Web names the source URLs (`recordsDownloadSource`); unset for restored records. */
    recordSource?: boolean;
    /** Renderer hosting the private (incognito or Tor) page that owns this download; its events go only there. */
    privateHost?: WebContents;
}

function validateRecentDownloads(raw: unknown): DownloadEntry[] | null {
    if (!Array.isArray(raw)) return null;
    const statuses = new Set<DownloadEntry["status"]>(["downloading", "awaitingPath", "completed", "failed", "cancelled"]);
    return raw.filter((entry): entry is DownloadEntry => Boolean(entry && typeof entry === "object"
        && typeof entry.id === "string" && typeof entry.filename === "string" && typeof entry.url === "string"
        && Number.isFinite(entry.totalBytes) && Number.isFinite(entry.receivedBytes) && Number.isFinite(entry.startTime)
        && statuses.has(entry.status)));
}

const recentStore = new JsonFileStore<DownloadEntry[]>("recentDownloads.json", {
    validate: validateRecentDownloads,
    defaultValue: () => [],
    onSaveError: "warn",
    notice: "main.dataResetRecentDownloads",
});
/** Where transfers are written until they are moved to their chosen path. */
function downloadTempDirectory(): string {
    const profile = applicationProfileName();
    return path.join(app.getPath("temp"), TEMP_DOWNLOAD_FOLDER + (profile ? `-${profile}` : ""));
}

/** The text a failed save shows: a refused write in plain words, any other system error without its paths (one is the temp file). */
function saveFailureMessage(error: unknown): string {
    const code = (error as NodeJS.ErrnoException).code;
    return "Failed to save download: " + (code === "EPERM" || code === "EACCES" || code === "EBUSY"
        ? "the file is read-only or open in another program, or the folder does not allow writing."
        : code === "EISDIR" ? "a folder with this name is in the way."
        : errMessage(error).replace(/, \w+ '.*$/s, ""));
}

function sendToRenderer<K extends keyof EventApi>(contents: WebContents | undefined, endpoint: K, data: EventPayload<K>): void {
    try {
        if (contents && !contents.isDestroyed()) {
            sendRendererEvent(contents, endpoint, data);
        }
    } catch {
        // The host renderer may be destroyed before the webview is disposed.
    }
}

/** The http(s) URL to record, without credentials; undefined for anything else
 *  (data:, blob:, about:), which Chrome records as about:internet. */
function motwUrl(raw: string): string | undefined {
    try {
        const url = new URL(raw);
        if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
        url.username = "";
        url.password = "";
        return url.href;
    } catch {
        return undefined;
    }
}

/**
 * Mark a completed browser download as coming from the internet (Mark-of-the-Web), as Chrome
 * and Firefox do: Windows then shows SmartScreen for executables, Protected View for Office
 * files and the "blocked" flag on archives. Electron does not write it.
 * ZoneId=3 is always written: Persephone does not map URLs to the user's IE zones, so
 * intranet sources are treated as internet too (the stricter side). A filesystem without
 * alternate data streams (FAT32, exFAT, some network shares) cannot store the mark; the
 * download itself still succeeds. The source URLs (ReferrerUrl, HostUrl) are written only when
 * `recordsDownloadSource` allows it.
 */
async function writeMarkOfTheWeb(savePath: string, source: { hostUrl: string; referrerUrl: string } | undefined): Promise<void> {
    if (process.platform !== "win32") return;
    const lines = ["[ZoneTransfer]", "ZoneId=3"];
    if (source) {
        const referrer = motwUrl(source.referrerUrl);
        if (referrer) lines.push(`ReferrerUrl=${referrer}`);
        lines.push(`HostUrl=${motwUrl(source.hostUrl) ?? "about:internet"}`);
    }
    try {
        await fs.promises.writeFile(`${savePath}:Zone.Identifier`, lines.join("\r\n") + "\r\n", "utf8");
    } catch {
        // No alternate data streams on this volume — nothing else to do.
    }
}

/** Whether a download from `ses` writes its source URLs (ReferrerUrl, HostUrl) into the Mark-of-the-Web.
 *  Private (Incognito, Tor) and routed (Tor, proxy) sessions leave no trace of where the file came from;
 *  ZoneId=3 is written regardless. */
function recordsDownloadSource(ses: Session): boolean {
    return !isPrivatePageSession(ses) && !browserNetworkService.isRoutedSession(ses);
}

class DownloadService {
    private downloads = new Map<string, DownloadRecord>();
    private hookedSessions = new WeakSet<Session>();
    private idCounter = 0;
    private browserUrlMaskClaims: BrowserUrlMaskClaim[] = [];
    private readonly savePaths = new SavePathQueue();

    init(): void {
        this.loadPersisted();
        onPrivateSessionEnded((ses) => this.endSession(ses));
        void this.cleanupTemporaryDownloads();
        void cleanupDownloadCaptures();
        app.on("session-created", (ses) => {
            this.hookSession(ses);
        });
    }

    hookSession(ses: Session): void {
        if (this.hookedSessions.has(ses)) return;
        this.hookedSessions.add(ses);

        ses.on("will-download", (_event, item, webContents) => {
            this.handleWillDownload(item, webContents);
        });
    }

    setBrowserUrlMaskClaims(claims: BrowserUrlMaskClaim[]): void {
        this.browserUrlMaskClaims = claims.map((claim) => ({
            boardRoot: claim.boardRoot,
            boardName: claim.boardName,
            masks: [...claim.masks],
        }));
    }

    /** Normal downloads, plus the private downloads of pages hosted by `viewer`. Without a viewer (agents,
     *  recentDownloads.json) private downloads are never included. */
    getDownloads(viewer?: WebContents): DownloadEntry[] {
        return Array.from(this.downloads.values())
            .filter(d => d.entry.privateOwnerId === undefined || (viewer !== undefined && d.privateHost === viewer))
            .map(d => ({ ...d.entry }))
            .sort((a, b) => b.startTime - a.startTime);
    }

    cancelDownload(id: string): void {
        const dl = this.downloads.get(id);
        if (dl?.item && dl.entry.status === "downloading") {
            dl.item.cancel();
        }
    }

    openDownload(id: string): void {
        const dl = this.downloads.get(id);
        if (dl?.entry.savePath && dl.entry.status === "completed") {
            shell.openPath(dl.entry.savePath);
        }
    }

    showInFolder(id: string): void {
        const dl = this.downloads.get(id);
        if (dl?.entry.status === "completed" && dl.entry.savePath) {
            shell.showItemInFolder(dl.entry.savePath);
        }
    }

    /** Remove finished entries of one scope: normal downloads, or one private page's. */
    clearCompleted(privateOwnerId?: string): void {
        for (const [id, dl] of this.downloads) {
            if (dl.entry.privateOwnerId !== privateOwnerId) continue;
            if (dl.entry.canSaveAgain) continue; // only its own Dismiss discards a held file
            if (dl.entry.status !== "downloading" && dl.entry.status !== "awaitingPath") {
                this.downloads.delete(id);
                this.notify(dl, "eDownloadRemoved", { id });
            }
        }
        this.persist();
    }

    /** Remove one finished entry (a row's dismiss). A private one only from the window hosting its page. */
    removeDownload(id: string, sender: WebContents): void {
        const record = this.downloads.get(id);
        if (!record || record.entry.canSaveAgain) return; // a held file goes only through discardDownload
        if (record.entry.status === "downloading" || record.entry.status === "awaitingPath") return;
        if (record.entry.privateOwnerId !== undefined && record.privateHost !== sender) return;
        this.downloads.delete(id);
        this.notify(record, "eDownloadRemoved", { id });
        this.persist();
    }

    /** A kept download the caller may act on: a private one only from the window hosting its page. */
    private keptDownload(id: string, sender: WebContents): DownloadRecord | undefined {
        const record = this.downloads.get(id);
        if (!record?.entry.canSaveAgain) return undefined;
        if (record.entry.privateOwnerId !== undefined && record.privateHost !== sender) return undefined;
        return record;
    }

    /** Ask for a path again and move the held file there. Cancelling changes nothing. */
    async saveAgain(id: string, sender: WebContents): Promise<void> {
        const record = this.keptDownload(id, sender);
        if (!record || record.choosingPath || record.finishing) return;
        record.choosingPath = true;
        try {
            const target = testInstanceDownloadPath(record.entry.filename) ?? await this.askSavePath(
                BrowserWindow.fromWebContents(sender) ?? undefined,
                record,
                resolveDefaultPath({ kind: "save", defaultPath: record.entry.filename, location: "downloads" }),
            );
            // The entry may have been discarded while the dialog was open.
            if (!target || this.downloads.get(id) !== record || !record.entry.canSaveAgain) return;
            record.targetPath = target;
            record.entry.status = "awaitingPath";
            delete record.entry.error;
            delete record.entry.canSaveAgain;
            this.notify(record, "eDownloadAwaitingPath", {
                id, receivedBytes: record.entry.receivedBytes, totalBytes: record.entry.totalBytes,
            });
            await this.finishDownloadMove(record, record.hostUrl ?? record.entry.url, record.referrerUrl ?? "");
        } catch (error) {
            console.warn("[downloads] Save again failed: " + errMessage(error));
        } finally {
            record.choosingPath = false;
            // The dialog was cancelled after the session had ended.
            if (record.sessionEnded && !record.finishing && this.downloads.get(id) === record) this.drop(record);
        }
    }

    /** Delete a kept download and its file. */
    discardDownload(id: string, sender: WebContents): void {
        const record = this.keptDownload(id, sender);
        if (record && !record.finishing) this.drop(record);
    }

    /** At quit: a private download leaves no file behind. */
    dispose(): void {
        for (const record of this.downloads.values()) {
            if (record.entry.privateOwnerId === undefined || record.finishing) continue;
            try { fs.rmSync(record.tempPath, { force: true }); } catch { /* Best effort: the startup cleanup removes it. */ }
        }
    }

    /** The private session of a download ended. A finished file whose Save dialog is open, or whose move runs, settles first. */
    private endSession(ses: Session): void {
        for (const record of [...this.downloads.values()]) {
            if (record.privateSession !== ses) continue;
            record.sessionEnded = true;
            if (record.entry.status === "downloading") {
                record.item?.cancel();
                this.drop(record);
            } else if (!record.choosingPath && !(record.finishing && record.entry.status !== "completed")) {
                this.drop(record);
            }
        }
    }

    /** Remove the entry and its temp file. A saved file is never touched. */
    private drop(record: DownloadRecord): void {
        this.downloads.delete(record.entry.id);
        try { fs.rmSync(record.tempPath, { force: true }); } catch { /* Still open: the "done" handler or the next start removes it. */ }
        this.notify(record, "eDownloadRemoved", { id: record.entry.id });
    }

    /** Send a download's event to every window, or only to the window hosting its private page. */
    private notify<K extends keyof EventApi>(record: DownloadRecord, endpoint: K, data: EventPayload<K>): void {
        if (record.entry.privateOwnerId === undefined) openWindows.send(endpoint, data);
        else sendToRenderer(record.privateHost, endpoint, data);
    }

    private generateId(): string {
        return `dl-${Date.now()}-${++this.idCounter}`;
    }

    private getParentWindow(webContents: WebContents): BrowserWindow | undefined {
        // A webview download parents to the app window; so does a popup's, when the caller passes its page's host.
        const host = webContents.hostWebContents ?? webContents;
        return BrowserWindow.fromWebContents(host) ?? undefined;
    }

    private handleWillDownload(item: DownloadItem, webContents: WebContents): void {
        // A late event of a session that already ended must not become an entry or a claim.
        if (isEndedPrivateSession(webContents.session)) { item.cancel(); return; }
        const owner = pageOwnerOf(webContents);
        if (!owner) return this.handleOrdinaryDownload(item, webContents); // not a browser page (app / board contents)
        if (owner.isPrivate && !owner.editorId) {
            // Fail closed: a private download with no known owner (missing or empty id) must never be recorded as a normal one.
            item.cancel();
            sendToRenderer(owner.host, "eBoardNotify", { message: t("main.downloadPrivateOwnerUnknown"), type: "warning" } satisfies BoardNotifyMsg);
            return;
        }
        if (!downloadRequestLimiter.allow(webContents, owner.activation)) {
            item.cancel();
            if (downloadRequestLimiter.shouldNotify(webContents)) {
                sendToRenderer(owner.host, "eBoardNotify", { message: t("main.downloadsBlocked"), type: "warning" } satisfies BoardNotifyMsg);
            }
            return;
        }

        const url = item.getURL();
        // A claim needs the renderer host to open the board; a pending popup with no resolved host skips it.
        const claim = owner.host ? this.findBrowserUrlClaim(url) : undefined;
        if (claim) {
            item.cancel();
            const torPartition = torService.findActivePartitionForSession(webContents.session);
            // Armed and ended Tor sessions are routed too: `routed` keeps the handle off the direct pinned fetch.
            const routed = browserNetworkService.isRoutedSession(webContents.session);
            const sessionHandle = torPartition
                || !webContents.session.isPersistent()
                || routed
                ? registerSessionSource(webContents.session, url, torPartition, routed)
                : undefined;
            sendToRenderer(owner.host, "eOpenClaimedBrowserDownload", {
                url,
                boardRoot: claim.boardRoot,
                ...(sessionHandle ? { sessionHandle } : {}),
                ...(owner.editorId ? { ownerEditorId: owner.editorId } : {}),
                // A routed profile session has a handle and is not private, so the handle does not say it.
                ...(owner.isPrivate ? { privateOwnerId: owner.editorId ?? "" } : {}),
            });
            sendToRenderer(owner.host, "eBoardNotify", {
                message: `${claim.boardName} claimed this download and opened its source URL.`,
                type: "info",
            } satisfies BoardNotifyMsg);
            return;
        }

        if (downloadCapture.capture(item, webContents)) return;

        return this.handleOrdinaryDownload(item, webContents, owner.host, owner.isPrivate ? owner.editorId : undefined);
    }

    private findBrowserUrlClaim(url: string): BrowserUrlMaskClaim | undefined {
        for (const claim of this.browserUrlMaskClaims) {
            if (claim.masks.some((mask) => matchesBrowserUrlMask(url, mask))) return claim;
        }
        return undefined;
    }

    private handleOrdinaryDownload(item: DownloadItem, webContents: WebContents, host?: WebContents, privateOwnerId?: string): void {
        // One Save dialog at a time per page; a page that already has a full queue loses the download, and is told.
        if (!this.savePaths.hasRoom(webContents.id)) {
            item.cancel();
            sendToRenderer(host ?? webContents.hostWebContents ?? webContents, "eBoardNotify",
                { message: t("main.downloadsQueueFull"), type: "warning" } satisfies BoardNotifyMsg);
            return;
        }
        const id = this.generateId();
        const recordSource = recordsDownloadSource(webContents.session);
        const referrerUrl = recordSource && !webContents.isDestroyed() ? webContents.getURL() : "";
        // A popup's dialog belongs to the page's app window, so it does not outlive the popup.
        const parentWindow = this.getParentWindow(host ?? webContents);
        const defaultPath = resolveDefaultPath({ kind: "save", defaultPath: item.getFilename(), location: "downloads" });
        const tempDirectory = downloadTempDirectory();
        const tempPath = path.join(tempDirectory, id + ".part");
        if (!preparePath(tempDirectory)) { item.cancel(); return; }
        item.setSavePath(tempPath);
        const entry: DownloadEntry = {
            id, filename: item.getFilename(), url: item.getURL(), totalBytes: item.getTotalBytes(),
            receivedBytes: 0, status: "downloading", startTime: Date.now(),
            ...(privateOwnerId !== undefined ? { privateOwnerId } : {}),
            ...(browserNetworkService.isRoutedSession(webContents.session)
                || torService.findActivePartitionForSession(webContents.session) ? { routed: true } : {}),
        };
        const record: DownloadRecord = {
            entry, item, tempPath, transferDone: false, finishing: false, referrerUrl, recordSource,
            privateHost: privateOwnerId !== undefined ? host : undefined,
            privateSession: privateOwnerId !== undefined ? webContents.session : undefined,
        };
        this.downloads.set(id, record);
        this.notify(record, "eDownloadStarted", { ...entry });
        this.trackDownload(item, record, recordSource, referrerUrl);
        this.savePaths.enqueue(webContents.id, () => this.chooseDownloadPath(parentWindow, record, defaultPath));
    }

    private async chooseDownloadPath(parentWindow: BrowserWindow | undefined, record: DownloadRecord, defaultPath: string | undefined): Promise<void> {
        const removeUnselectedDownload = async (): Promise<void> => {
            if (!record.transferDone) record.item?.cancel();
            try { await fs.promises.unlink(record.tempPath); } catch { /* The transfer may not have created its temp file yet. */ }
            this.downloads.delete(record.entry.id);
            this.notify(record, "eDownloadRemoved", { id: record.entry.id });
        };
        if (this.downloads.get(record.entry.id) !== record) return; // dropped while queued
        // A test instance cannot answer the native Save dialog; it saves into the profile's test folder.
        const testPath = testInstanceDownloadPath(record.entry.filename);
        if (record.entry.status === "cancelled" || record.entry.status === "failed") return; // ended while queued
        if (testPath) {
            record.targetPath = testPath;
            this.releaseHeldTransfer(record);
            if (record.transferDone) await this.finishDownloadMove(record, record.hostUrl ?? record.entry.url, record.referrerUrl ?? "");
            return;
        }
        try {
            const filePath = await this.askSavePath(parentWindow, record, defaultPath);
            if (this.downloads.get(record.entry.id) !== record) return; // cancelled with its session while the dialog was open
            if (!filePath) { await removeUnselectedDownload(); return; }
            record.targetPath = filePath;
            this.releaseHeldTransfer(record);
            if (record.transferDone) await this.finishDownloadMove(record, record.hostUrl ?? record.entry.url, record.referrerUrl ?? "");
        } catch (error) {
            console.warn("[downloads] Save dialog failed: " + errMessage(error));
            if (this.downloads.get(record.entry.id) === record) await removeUnselectedDownload();
        }
    }

    /** The Save dialog for one download; undefined when cancelled. */
    private async askSavePath(parent: BrowserWindow | undefined, record: DownloadRecord, defaultPath: string | undefined): Promise<string | undefined> {
        record.choosingPath = true;
        try {
            const result = await withNativeDialog(parent, "file", () => dialog.showSaveDialog(parent, {
                defaultPath,
                // A private download leaves no entry in the recent files of Windows.
                ...(record.entry.privateOwnerId !== undefined ? { properties: ["dontAddToRecent" as const] } : {}),
            }));
            if (result.canceled || !result.filePath) return undefined;
            // A private session leaves no trace on disk, not even the folder it saved to.
            if (record.entry.privateOwnerId === undefined) rememberDirFromPick("save", result.filePath);
            return result.filePath;
        } finally {
            record.choosingPath = false;
        }
    }

    /** Resume a transfer paused at the temp limit, now that it has somewhere to go. */
    private releaseHeldTransfer(record: DownloadRecord): void {
        if (!record.heldForPath) return;
        record.heldForPath = false;
        if (record.item?.isPaused()) record.item.resume();
    }

    private trackDownload(item: DownloadItem, record: DownloadRecord, recordSource: boolean, referrerUrl: string): void {
        let lastProgressSent = 0;
        item.on("updated", (_event, state) => {
            if (state !== "progressing") return;
            record.entry.receivedBytes = item.getReceivedBytes();
            record.entry.totalBytes = item.getTotalBytes();
            if (!record.targetPath && !record.heldForPath && record.entry.receivedBytes >= UNCHOSEN_TEMP_LIMIT_BYTES) {
                record.heldForPath = true;
                item.pause();
            }
            const now = Date.now();
            if (now - lastProgressSent >= PROGRESS_THROTTLE_MS) {
                lastProgressSent = now;
                this.notify(record, "eDownloadProgress", {
                    id: record.entry.id, receivedBytes: record.entry.receivedBytes, totalBytes: record.entry.totalBytes,
                });
            }
        });
        item.on("done", (_event, state) => {
            if (!this.downloads.has(record.entry.id)) { // dropped with its session
                record.item = undefined;
                void fs.promises.unlink(record.tempPath).catch((): void => undefined);
                return;
            }
            record.entry.receivedBytes = item.getReceivedBytes();
            record.entry.totalBytes = item.getTotalBytes();
            if (state === "completed") {
                record.hostUrl = recordSource ? (item.getURLChain().at(-1) ?? item.getURL()) : "";
            }
            if (state === "completed" && !record.targetPath) {
                record.transferDone = true;
                record.entry.status = "awaitingPath";
                this.notify(record, "eDownloadAwaitingPath", {
                    id: record.entry.id, receivedBytes: record.entry.receivedBytes, totalBytes: record.entry.totalBytes,
                });
            } else if (state === "completed") {
                record.transferDone = true;
                void this.finishDownloadMove(record, record.hostUrl ?? "", referrerUrl);
            } else if (state === "cancelled") {
                record.entry.status = "cancelled";
                this.notify(record, "eDownloadFailed", { id: record.entry.id, error: "Cancelled" });
                void fs.promises.unlink(record.tempPath).catch((): void => undefined);
            } else {
                record.entry.status = "failed";
                record.entry.error = "Download interrupted";
                this.notify(record, "eDownloadFailed", { id: record.entry.id, error: record.entry.error });
                void fs.promises.unlink(record.tempPath).catch((): void => undefined);
            }
            record.item = undefined;
            this.persist();
        });
    }

    private async finishDownloadMove(record: DownloadRecord, hostUrl: string, referrerUrl: string): Promise<void> {
        if (record.finishing || !record.targetPath) return;
        record.finishing = true;
        const savePath = record.targetPath;
        try {
            // Renaming the temp file onto itself succeeds, and the startup cleanup would then delete it.
            if (isPathInside(downloadTempDirectory(), savePath)) throw new Error("Choose a folder outside the temporary download folder.");
            await moveFileOver(record.tempPath, savePath);
            await writeMarkOfTheWeb(savePath, record.recordSource ? { hostUrl, referrerUrl } : undefined);
            record.entry.filename = path.basename(savePath);
            record.entry.savePath = savePath;
            record.entry.status = "completed";
            delete record.entry.error;
            delete record.entry.canSaveAgain;
            this.notify(record, "eDownloadCompleted", {
                id: record.entry.id, savePath, receivedBytes: record.entry.receivedBytes, totalBytes: record.entry.totalBytes,
            });
            this.persist();
        } catch (error) {
            record.entry.status = "failed";
            record.entry.error = saveFailureMessage(error);
            record.entry.canSaveAgain = true; // the finished file stays in the temp folder
            record.targetPath = undefined;
            record.finishing = false; // only after a failure: a success must not run twice
            this.notify(record, "eDownloadFailed", { id: record.entry.id, error: record.entry.error, canSaveAgain: true });
        }
        if (record.sessionEnded) {
            if (record.entry.status === "failed") { // nothing can retry it: say why
                sendToRenderer(record.privateHost, "eBoardNotify",
                    { message: record.entry.error ?? "", type: "warning" } satisfies BoardNotifyMsg);
            }
            this.drop(record);
        }
    }

    private async cleanupTemporaryDownloads(): Promise<void> {
        const tempDirectory = downloadTempDirectory();
        try {
            const entries = await fs.promises.readdir(tempDirectory, { withFileTypes: true });
            await Promise.all(entries.filter(entry => entry.isFile() && entry.name.endsWith(".part"))
                .map(entry => fs.promises.unlink(path.join(tempDirectory, entry.name)).catch((): void => undefined)));
        } catch { /* The directory may not exist until the first download. */ }
    }

    private loadPersisted(): void {
        for (const entry of recentStore.loadSync().value) {
            this.downloads.set(entry.id, {
                entry,
                tempPath: "",
                transferDone: true,
                finishing: false,
            });
        }
    }

    /** Writes the last completed normal downloads; the viewer-less list never holds private ones. */
    private persist(): void {
        const completed = this.getDownloads().filter((download) => download.status === "completed").slice(0, MAX_PERSISTED);
        void recentStore.save(completed);
    }
}

export const downloadService = new DownloadService();
