import type { DownloadEntry } from "../api-param-types";
import type { EventObject } from "./event-object";

export interface DownloadsApi {
    getDownloads: () => Promise<DownloadEntry[]>;
    cancelDownload: (id: string) => Promise<void>;
    openDownload: (id: string) => Promise<void>;
    showDownloadInFolder: (id: string) => Promise<void>;
    /** Choose a path again for a finished download whose save failed. */
    saveDownloadAgain: (id: string) => Promise<void>;
    /** Delete a download whose save failed, with its held file. */
    discardDownload: (id: string) => Promise<void>;
    /** Remove one finished entry from the list. */
    removeDownload: (id: string) => Promise<void>;
    /** Clear finished entries of one scope: normal downloads, or one private page's (`privateOwnerId`). */
    clearCompletedDownloads: (privateOwnerId?: string) => Promise<void>;
}

export interface DownloadsEvents {
    eOpenClaimedBrowserDownload: EventObject<{
            url: string;
            boardRoot: string;
            sessionHandle?: string;
            /** The browser page the download came from, if known. */
            ownerEditorId?: string;
            /** Set when the download came from a private page: that page's editor id. */
            privateOwnerId?: string;
        }>;
    eDownloadStarted: EventObject<DownloadEntry>;
    eDownloadProgress: EventObject<{ id: string; receivedBytes: number; totalBytes: number }>;
    eDownloadAwaitingPath: EventObject<{ id: string; receivedBytes: number; totalBytes: number }>;
    eDownloadCompleted: EventObject<{ id: string; savePath: string; receivedBytes: number; totalBytes: number }>;
    eDownloadFailed: EventObject<{ id: string; error: string; canSaveAgain?: boolean }>;
    eDownloadRemoved: EventObject<{ id: string }>;
}

