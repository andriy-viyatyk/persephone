import type { BoardEditorKind } from "../shared/board/board-manifest-schema";

export interface FileFilter {
    name: string;
    extensions: string[];
}

export type WindowDisplayTarget = number | "primary" | "other" | "largest" | "smallest";
export interface IWindowDisplay {
    index: number;
    id: number;
    bounds: Electron.Rectangle;
    workArea: Electron.Rectangle;
    scaleFactor: number;
    primary: boolean;
    current: boolean;
    label?: string;
}
export interface IWindowMoveResult {
    display: number;
    bounds: Electron.Rectangle;
    maximized: boolean;
    fullscreen: boolean;
}

/**
 * `defaultPath` vs `location` — both say where a dialog should open, with different strength.
 * A `defaultPath` carrying a directory is an explicit choice and beats the remembered folder;
 * a bare file name in it is only a suggested name. `location` is a weak preference used until
 * the user has picked a folder for that dialog kind, after which the memory wins. See
 * `main/windows/dialog-folder-memory.ts`.
 */
export interface OpenFileDialogParams {
    title?: string;
    defaultPath?: string;
    location?: CommonFolder;
    filters?: FileFilter[];
    multiSelections?: boolean;
}

export interface SaveFileDialogParams {
    title?: string;
    defaultPath?: string;
    location?: CommonFolder;
    filters?: FileFilter[];
}

export interface OpenFolderDialogParams {
    title?: string;
    defaultPath?: string;
    location?: CommonFolder;
    multiSelections?: boolean;
}

export type CommonFolder =
    | "userData" // C:\Users\USERNAME\AppData\Roaming\persephone
    | "appData"  // C:\Users\USERNAME\AppData\Roaming
    | "documents"
    | "exe"
    | "home" // C:\Users\USERNAME
    | "desktop"
    | "temp"
    | "pictures"
    | "music"
    | "videos"
    | "downloads";

export interface ReleaseInfo {
    tagName: string;
    version: string;
    htmlUrl: string;
    downloadUrl: string | null;
    publishedAt: string;
    body: string;
}

export interface UpdateCheckResult {
    currentVersion: string;
    latestVersion: string | null;
    updateAvailable: boolean;
    releaseInfo: ReleaseInfo | null;
    error?: string;
}

export interface RuntimeVersions {
    electron: string;
    node: string;
    chrome: string;
}

export interface DownloadEntry {
    id: string;
    filename: string;
    url: string;
    savePath?: string;
    totalBytes: number;
    receivedBytes: number;
    status: "downloading" | "awaitingPath" | "completed" | "failed" | "cancelled";
    startTime: number;
    error?: string;
    /** The save failed and the finished file is still held: it can be saved again. */
    canSaveAgain?: boolean;
    /** Set for a download from an incognito or Tor page: the id of that browser page. Such an entry is never
     *  written to disk, reaches only the window hosting the page, and is listed only in that page's popup. */
    privateOwnerId?: string;
    /** The download came over Tor or a proxy: what is opened from the file must not load directly. */
    routed?: boolean;
}

export interface BrowserUrlMaskClaim {
    boardRoot: string;
    boardName: string;
    masks: string[];
}

export interface PublishedBoardArchive {
    url: string;
    size: number;
    sha256: string;
}

/**
 * One board entry in the catalog `boards-manifest.json`. The association
 * fields (fileMasks/folderMasks/folderEditorMasks/folderEditorPriority/editorName/editorKind/
 * standalone) are copied by the publish
 * automation from the board's own board-manifest.json so the client can advertise a
 * board (the "+" switch entry, the catalog list) WITHOUT downloading it.
 */
export interface PublishedBoardInfo {
    id: string;
    version: string;
    name: string;
    description?: string;
    /** Optional display-only catalog metadata copied from declared board language packs. */
    localized?: Record<string, { name?: string; description?: string }>;
    fileMasks?: string[];
    folderMasks?: string[];
    /** Direct folder claims; unlike folderMasks, these match the folder itself. */
    folderEditorMasks?: string[];
    /** Direct folder resolution priority; normalized by the renderer on ingress. */
    folderEditorPriority?: number;
    editorName?: string;
    editorKind?: BoardEditorKind;
    standalone?: boolean;
    minAppVersion?: string;
    retiredInAppVersion?: string;
    /** Screenshot file name inside the board's catalog folder (e.g. `"screenshot.png"`).
     *  A bare name by contract — never a path or a URL; see `isSafeAssetName`. */
    screenshot?: string;
    /** `screenshot` resolved against the catalog's raw base URL. Derived on the way out of
     *  the service rather than stored, so the cached catalog stays branch-agnostic and a
     *  `PERSEPHONE_BOARDS_BRANCH` switch takes effect without a refetch. */
    screenshotUrl?: string;
    archive: PublishedBoardArchive;
}

export interface PublishedBoardsCatalog {
    schemaVersion: number;
    boards: PublishedBoardInfo[];
}

/**
 * Return value of `getPublishedBoards`. `catalog` is the last-good catalog (from the
 * network or the cache), or null if never fetched and nothing cached. Fetch failures
 * are silent — the cached catalog is still returned with `error` set for diagnostics.
 */
export interface PublishedBoardsResult {
    catalog: PublishedBoardsCatalog | null;
    /** epoch ms of the last successful network fetch (0 = never). */
    fetchedAt: number;
    /** true when returned from cache without a fresh network hit. */
    fromCache: boolean;
    error?: string;
}

/** One published version of a board (from `boards/<id>/versions-manifest.json`). */
export interface PublishedBoardVersion {
    version: string;
    date?: string;
    notes?: string;
    minAppVersion?: string;
    retiredInAppVersion?: string;
    archive: PublishedBoardArchive;
}

/** A board's full version history (newest first). Fetched on demand (Board Info properties). */
export interface PublishedBoardVersions {
    schemaVersion: number;
    id: string;
    versions: PublishedBoardVersion[];
}

/** One in-flight board-archive download. `installId` is minted by the
 *  renderer so it can match `eBoardInstallProgress` events and cancel a specific download. */
export interface BoardArchiveDownloadRequest {
    installId: string;
    url: string;
    /** Expected lowercase hex sha256 — the download rejects on mismatch. */
    sha256: string;
    /** Expected byte size (from the catalog) — used for the progress bar total. */
    size: number;
}

export type RecordingRegion = "window" | "page" | "editor";
export interface RecordingSessionRequest { region: RecordingRegion }
export interface RecordingSessionStartResult { recordingId: string; chromeMediaSourceId: string; path: string }
export interface RecordingFinalizeRequest { recordingId: string; extension: "mp4" | "webm" }
export interface RecordingSessionChunk { recordingId: string; chunk: Uint8Array }
export interface RecordingFinalizeResult {
    /** The kept file (a `.partial` name when it could not be renamed). Absent: nothing was recorded. */
    path?: string;
    renameError?: string;
    /** The last flush or close failed, so the end of the file may be missing. */
    writeError?: string;
}

interface VideoStreamSessionConfigOptions {
    /** Custom request headers forwarded to the source URL. */
    headers?: Record<string, string>;
    /** HTTP method for the source request. Defaults to "GET". */
    method?: string;
    /**
     * Page id used only as cleanup metadata by deleteVideoStreamSessionsByPage().
     */
    pageId?: string;
}

export type VideoStreamSessionConfig = VideoStreamSessionConfigOptions & (
    {
        /** Read from the session's opaque pipeResourceId. */
        pipe: true;
        /** Opaque resource id for this session's content pipe. */
        pipeResourceId: string;
        filePath?: never;
        url?: never;
    }
    | {
        /** Local file path to stream. Mutually exclusive with url and pipe. */
        filePath?: string;
        /** HTTP/HTTPS URL to proxy. Mutually exclusive with filePath and pipe. */
        url?: string;
        pipe?: false;
        pipeResourceId?: never;
    }
);

export interface VideoStreamSessionResult {
    sessionId: string;
    streamingUrl: string;
}
