import { api } from "../../../ipc/renderer/api";
import type { BoardCatalogSourceEntry } from "../../../shared/board/board-checkout";
import type { CatalogErrorCode } from "../../../shared/board/catalog-error";
import type { CatalogSource } from "../../../shared/board/catalog-source";
import type { CatalogKindId } from "../../../shared/catalog/catalog-kind";
import { errMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import type { MessageKey } from "../../../shared/i18n/en";
import { boardGitCatalog } from "./board-git-catalog";
import { BoardInstallRegistryChangedError } from "./board-install-registry";
import { CatalogInstallRegistryChangedError } from "../catalog/catalog-install-registry";
import { detachRegisteredCatalogInstallsBySource, listRegisteredCatalogInstallsBySource, type CatalogInstallDetachMessageKey } from "../catalog/catalog-install-kinds";
import { loadSiteExtensionCatalogInstalls } from "../site-extension-catalog-install";
import { loadToolsetCatalogInstalls } from "../tools/toolset-catalog-install";

export type AddSourceOutcome =
    | { kind: "declined" }
    | { kind: "added"; source: BoardCatalogSourceEntry }
    | { kind: "rejected"; code: CatalogErrorCode; message: string };

const CATALOG_ERROR_MESSAGES: Record<CatalogErrorCode, MessageKey> = {
    "sign-in-failed": "settings.boardCatalogErrorSignIn",
    "repository-not-found": "settings.boardCatalogErrorRepository",
    "repository-empty": "settings.boardCatalogErrorEmpty",
    "branch-not-found": "settings.boardCatalogErrorBranch",
    "invalid-catalog": "settings.boardCatalogErrorCatalog",
    network: "settings.boardCatalogErrorNetwork",
    other: "settings.boardCatalogErrorOther",
};

/** Codes whose sentence already says what to do; the Git detail adds nothing for them. */
const SELF_EXPLAINING_ERRORS: ReadonlySet<CatalogErrorCode> = new Set(["repository-empty"]);

/** The translated sentence for a catalog error code, followed by the sanitized detail when it helps. */
export function catalogErrorText(code: CatalogErrorCode, detail: string): string {
    const message = t(CATALOG_ERROR_MESSAGES[code]);
    return SELF_EXPLAINING_ERRORS.has(code) || !detail ? message : t("settings.boardCatalogErrorWithDetail", { message, detail });
}

export type RemoveSourceOutcome =
    | { kind: "cancelled" }
    | { kind: "source-missing" }
    | { kind: "removed"; name: string }
    | { kind: "detached-not-removed"; error: string };

/** Installed boards that are tracked against this source. A ZIP install (no `source`) is not detached: it belongs to
 *  the default source, which cannot be removed (so `owningSourceKey` is deliberately not used here). */
/** The source if it is still registered and removable (re-read once: other windows can change the list). */
async function removableSource(key: string): Promise<BoardCatalogSourceEntry | undefined> {
    await boardGitCatalog.reloadSources();
    const source = boardGitCatalog.getSource(key);
    return source && !source.isDefault ? source : undefined;
}

/** The main-process event refreshes the mirror too; this makes the change visible before the call returns.
 *  A failed read is not an error of the operation that already succeeded. */
async function syncMirror(): Promise<void> {
    try { await boardGitCatalog.reloadSources(); } catch { /* the source-list event is the fallback */ }
}

/** Add a source after the caller confirms trusting it (the gate for cloning a remote repository). */
export async function addSource(
    source: CatalogSource,
    name: string | undefined,
    confirm: (source: CatalogSource) => Promise<boolean>,
): Promise<AddSourceOutcome> {
    if (!(await confirm(source))) return { kind: "declined" };
    try {
        const result = await api.addBoardCatalogSource({ ...source, ...(name ? { name } : {}) });
        return result.ok === true
            ? { kind: "added", source: result.source }
            : { kind: "rejected", code: result.code, message: result.message };
    } finally { await syncMirror(); }
}

/** Detach the installed boards of the source, then remove it (order decided in EPIC-238: no rollback). */
export async function removeSource(
    key: string,
    confirm: (installed: readonly { kind: CatalogKindId; ids: readonly string[]; messageKey: CatalogInstallDetachMessageKey }[], source: BoardCatalogSourceEntry) => Promise<boolean>,
): Promise<RemoveSourceOutcome> {
    try {
        let installed = await installedByKind(key);
        for (;;) {
            const asked = await removableSource(key);
            if (!asked) return { kind: "source-missing" };
            if (!(await confirm(installed, asked))) return { kind: "cancelled" };
            const source = await removableSource(key); // the dialog can stay open for a long time
            if (!source) return { kind: "source-missing" };
            const current = await installedByKind(key);
            if (!sameInstalledByKind(current, installed)) { installed = current; continue; }
            try { await detachRegisteredCatalogInstallsBySource(key, installed); }
            catch (error) {
                if (error instanceof BoardInstallRegistryChangedError || error instanceof CatalogInstallRegistryChangedError) {
                    installed = await installedByKind(key);
                    continue;
                }
                throw error;
            }
            try {
                await api.removeBoardCatalogSource(key);
                return { kind: "removed", name: source.displayName };
            } catch (error) {
                return { kind: "detached-not-removed", error: errMessage(error) };
            }
        }
    } finally { await syncMirror(); }
}

async function installedByKind(key: string): Promise<{ kind: CatalogKindId; ids: readonly string[]; messageKey: CatalogInstallDetachMessageKey }[]> {
    await loadSiteExtensionCatalogInstalls();
    await loadToolsetCatalogInstalls();
    return listRegisteredCatalogInstallsBySource(key);
}

function sameInstalledByKind(
    left: readonly { kind: CatalogKindId; ids: readonly string[]; messageKey: CatalogInstallDetachMessageKey }[],
    right: readonly { kind: CatalogKindId; ids: readonly string[]; messageKey: CatalogInstallDetachMessageKey }[],
): boolean {
    return JSON.stringify(left.map((item) => [item.kind, [...item.ids].sort()]))
        === JSON.stringify(right.map((item) => [item.kind, [...item.ids].sort()]));
}

export async function setSourceEnabled(key: string, enabled: boolean): Promise<void> {
    try { await api.setBoardCatalogSourceEnabled(key, enabled); }
    finally { await syncMirror(); }
}

export async function moveSource(key: string, direction: "up" | "down"): Promise<void> {
    try { await api.moveBoardCatalogSource(key, direction); }
    finally { await syncMirror(); }
}

export function refreshSource(key: string): Promise<void> {
    return boardGitCatalog.refreshSource(key);
}
