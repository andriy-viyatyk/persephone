import { api } from "../../../ipc/renderer/api";
import {
    CATALOG_CANCELLED, CATALOG_CHECKOUT_REFUSED, CATALOG_DOWNLOAD_STALLED, CATALOG_FILES_PARTIAL, CATALOG_LOCKED,
    CATALOG_OBJECT_MISSING, CATALOG_TIMEOUT,
} from "../../../shared/catalog/catalog-error";
import { CATALOG_ITEM_LINKED, CATALOG_ITEM_MOVED, CATALOG_LINKED_PATH } from "../../../shared/catalog/catalog-install";
import { isCoded } from "../../../shared/coded-error";
import type { MessageKey } from "../../../shared/i18n/en";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";

/** Show the blocking progress with a Cancel button while main downloads and applies a catalog item. */
export async function runCancellableDownload<T>(label: string, run: (operationId: string) => Promise<T>): Promise<T> {
    const { createProgress } = await import("../../uikit/Progress/progressModel");
    const operationId = crypto.randomUUID();
    const progress = createProgress(label, { cancelLabel: t("dialogs.buttonCancel") });
    progress.signal.addEventListener("abort", () => void api.cancelCatalogOperation(operationId));
    return progress.show(run(operationId));
}

/** The user cancelled: nothing to report. */
export function isCatalogCancel(error: unknown): boolean {
    return isCoded(error) && error.code === CATALOG_CANCELLED;
}

const CHANGE_ERROR_KEYS: ReadonlyMap<string, MessageKey> = new Map<string, MessageKey>([
    [CATALOG_LOCKED, "tools.catalogRepositoryLocked"],
    [CATALOG_CHECKOUT_REFUSED, "tools.catalogFilesInTheWay"],
    [CATALOG_DOWNLOAD_STALLED, "tools.catalogDownloadStalled"],
    [CATALOG_TIMEOUT, "tools.catalogTimeout"],
    [CATALOG_OBJECT_MISSING, "tools.catalogObjectMissing"],
]);

/** The message of these errors is the path they name. */
const PATH_ERROR_KEYS: ReadonlyMap<string, MessageKey> = new Map<string, MessageKey>([
    [CATALOG_ITEM_LINKED, "tools.catalogItemLinked"],
    [CATALOG_LINKED_PATH, "tools.catalogLinkedPath"],
    [CATALOG_ITEM_MOVED, "tools.catalogItemMoved"],
]);

/** Translated text for a failed change of an item's files; `undefined` for anything else. */
export function catalogChangeErrorMessage(error: unknown): string | undefined {
    if (!isCoded(error)) return undefined;
    if (error.code === CATALOG_FILES_PARTIAL) return t("tools.catalogFilesPartial", { files: errMessage(error) });
    const pathKey = PATH_ERROR_KEYS.get(error.code);
    if (pathKey) return t(pathKey, { path: errMessage(error) });
    const key = CHANGE_ERROR_KEYS.get(error.code);
    return key ? t(key) : undefined;
}
