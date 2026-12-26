import type { WebContents } from "electron";
import type { BoardNotifyMsg } from "../../ipc/board-bridge/port-protocol";
import { sendRendererEvent } from "../../ipc/main/renderer-event-sender";
import { t } from "../../shared/i18n/t";

export type DataFileNoticeKey =
    | "main.dataResetOpenWindows"
    | "main.dataResetWindowSession"
    | "main.dataResetTrustedBoards"
    | "main.dataResetSiteExtensionTrust"
    | "main.dataResetSitePermissions"
    | "main.dataResetUiPreferences"
    | "main.dataResetRecentDownloads"
    | "main.dataResetCatalogSources"
    | "main.dataCatalogRepositoriesUnreadable"
    | "main.dataCatalogEntriesUnreadable"
    | "main.dataResetCatalogInstalls"
    | "main.dataResetTrustedToolsets"
    | "main.dataResetBoardStorage"
    | "main.dataResetAppState"
    | "main.dataOldAppStateUnreadable";

/**
 * `copy` is the full path of the kept file (for `main.dataOldAppStateUnreadable` the old file, which stays where it is);
 * `board` names the board of `main.dataResetBoardStorage`; `count` and `repositories` belong to the skipped entries of
 * the repository list.
 */
export interface DataFileNoticeParams { copy: string; board?: string; count?: number; repositories?: string }

interface DataFileNotice { key: DataFileNoticeKey; params: DataFileNoticeParams }

/**
 * Main's messages about data files it could not read. They are collected and shown in the first ready normal window.
 * This module must not import `open-windows`: `json-file-store`, which `open-windows` uses, imports it.
 */
class DataFileNotices {
    private readonly pending: DataFileNotice[] = [];
    private target: () => WebContents | undefined = () => undefined;

    setTargetProvider(provider: () => WebContents | undefined): void {
        this.target = provider;
    }

    report(key: DataFileNoticeKey, params: DataFileNoticeParams): void {
        this.pending.push({ key, params });
        this.flush();
    }

    /** The text is translated here, not in `report`: early reports come before the language is loaded. */
    flush(): void {
        if (!this.pending.length) return;
        const target = this.target();
        if (!target) return;
        for (const { key, params } of this.pending.splice(0)) {
            sendRendererEvent(target, "eBoardNotify", { message: t(key, params), type: "warning", persistent: true } satisfies BoardNotifyMsg);
        }
    }
}

export const dataFileNotices = new DataFileNotices();
