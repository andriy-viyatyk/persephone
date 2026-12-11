import type { ILink, ITreeProvider } from "../../api/types/io.tree";
import type { TransferEntry, TransferNodeKind } from "./tree-provider-capabilities";
import { t } from "../../../shared/i18n/t";

export type TreeConflictAction = "overwrite" | "skip" | "keep-both";
export interface TreeTransferConflict {
    source: ILink;
    destinationPath: string;
    sourceKind: TransferNodeKind;
    destinationKind: TransferNodeKind;
}
export interface TreeTransferConflictChoice { action: TreeConflictAction; applyToAll: boolean }
export interface TreeTransferProgress {
    filesDone: number;
    filesTotal?: number;
    bytesDone: number;
    bytesTotal?: number;
    currentName: string;
}
export interface TreeTransferItemResult {
    source: ILink;
    destinationPath?: string;
    status: "copied" | "moved" | "skipped" | "failed" | "cancelled" | "copied-not-deleted";
    failures: string[];
}
export interface TreeTransferResult {
    items: TreeTransferItemResult[];
    copied: number;
    errors: string[];
}
export interface TreeTransferOptions {
    move?: boolean;
    signal?: AbortSignal;
    onConflict?: (conflict: TreeTransferConflict) => Promise<TreeTransferConflictChoice> | TreeTransferConflictChoice;
    onProgress?: (progress: TreeTransferProgress) => void;
}

export interface TreeTransferSource { provider: ITreeProvider; items: ILink[] }
export interface TreeTransferTarget { provider: ITreeProvider; folderPath: string }
export interface PlannedNode { entry: TransferEntry; children: PlannedNode[]; skipped: boolean }
export interface PlannedItem { entry?: TransferEntry; tree?: PlannedNode; result: TreeTransferItemResult; complete: boolean }

export function checkSignal(signal?: AbortSignal): void {
    if (signal?.aborted) throw new Error(t("dialogs.treeTransferCancelled"));
}

export function isDirectory(kind: TransferNodeKind): boolean {
    return kind === "directory" || kind === "directory-symlink";
}

export function sameKind(source: TransferNodeKind, destination: TransferNodeKind): boolean {
    return isDirectory(source) === isDirectory(destination);
}
