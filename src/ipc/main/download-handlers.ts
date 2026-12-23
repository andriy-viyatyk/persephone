import type { IpcMainEvent } from "electron";
import { downloadService } from "../../main/downloads/download-service";
import type { DownloadsApi } from "../contracts/downloads";
import { bindDomain } from "./endpoint-registry";

export function initDownloadHandlers(): void {
    bindDomain<DownloadsApi>({
        getDownloads: async (event: IpcMainEvent) => downloadService.getDownloads(event.sender),
        cancelDownload: async (_event: IpcMainEvent, id: string) => downloadService.cancelDownload(id),
        openDownload: async (_event: IpcMainEvent, id: string) => downloadService.openDownload(id),
        showDownloadInFolder: async (_event: IpcMainEvent, id: string) => downloadService.showInFolder(id),
        // Not awaited: the reply must not be held while the Save dialog is open.
        saveDownloadAgain: async (event: IpcMainEvent, id: string) => { void downloadService.saveAgain(id, event.sender); },
        discardDownload: async (event: IpcMainEvent, id: string) => downloadService.discardDownload(id, event.sender),
        removeDownload: async (event: IpcMainEvent, id: string) => downloadService.removeDownload(id, event.sender),
        clearCompletedDownloads: async (_event: IpcMainEvent, privateOwnerId?: string) =>
            downloadService.clearCompleted(typeof privateOwnerId === "string" ? privateOwnerId : undefined),
    });
}


