import type { DownloadEntry } from "../../ipc/api-param-types";

/**
 * IDownloads — Global download tracking service.
 * Manages download state synchronized from main process.
 * Used by Browser editor and other components that handle downloads.
 */
export interface IDownloads {
    // Query state
    /** Tracked downloads, excluding those from Incognito and Tor pages (shown only in their own page's popup). */
    readonly downloads: DownloadEntry[];
    readonly hasActiveDownloads: boolean;
    readonly aggregateProgress: number;

    // Actions
    cancelDownload(id: string): void;
    openDownload(id: string): void;
    showInFolder(id: string): void;
    /** For a failed entry with `canSaveAgain`: opens the Save dialog; cancelling it changes nothing. */
    saveAgain(id: string): void;
    /** Delete a failed entry with `canSaveAgain`, and its unsaved file. */
    discardDownload(id: string): void;
    clearCompleted(): void;

    // Initialize (internal)
    init(): Promise<void>;
}
