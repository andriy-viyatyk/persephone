// OS file-clipboard actions shared by TreeProviderViewModel and
// CategoryViewModel. Windows-Explorer-compatible copy/cut/paste of
// files — CF_HDROP interop via the clip-service IPC endpoints.
//
// Only meaningful for a provider whose hrefs are absolute OS paths — callers gate
// menu items on `treeActionPolicy(provider).localFilesystem`.

import type { ITreeProvider } from "../../api/types/io.tree";
import { api } from "../../../ipc/renderer/api";
import { ui } from "../../api/ui";
import { isAlreadyInFolder } from "../../api/copy-files";
import { t } from "../../../shared/i18n/t";
import { isLinux } from "../../../shared/platform";
import { treeActionPolicy } from "../../content/tree-providers/tree-provider-capabilities";
import type { ClipboardFileList } from "../../../ipc/clipboard-ipc";
import { writeLocalTreeClipboard } from "./tree-clipboard";
import { itemsToBring } from "./tree-drop-actions";
import { transferLocalFiles } from "./local-file-actions";

/** Put N files/folders on the OS clipboard (Windows Explorer can paste them).
 *  `cut: true` marks them for move — pasting (here or in Explorer) relocates them. */
export async function copyPathsToOsClipboard(paths: string[], cut: boolean): Promise<void> {
    if (!paths.length) return;
    const ok = await writeLocalTreeClipboard(paths, cut);
    if (!ok) {
        ui.notify(paths.length === 1
            ? t("menus.failedPutOneOnClipboard")
            : t("menus.failedPutManyOnClipboard"), "warning");
    }
}

/** Single-path shim over `copyPathsToOsClipboard` (kept for the many single-item
 *  call sites in TreeProviderViewModel and CategoryViewModel). */
export async function copyPathToOsClipboard(path: string, cut: boolean): Promise<void> {
    await copyPathsToOsClipboard([path], cut);
}

/** Paste the OS clipboard's file list into `targetDir`. Confirms overwrites,
 *  shows progress, honors cut (move) semantics, and empties a fully-consumed
 *  "cut" clipboard the way Windows Explorer does.
 *  Returns true when anything might have changed (caller should refresh). */
export async function pasteOsClipboardInto(
    provider: ITreeProvider,
    targetDir: string,
    snapshot?: ClipboardFileList,
): Promise<boolean> {
    if (treeActionPolicy(provider).clipboard !== "os-paths") return false;
    const clip = snapshot ?? await api.clipboardReadFilePaths();
    if (!clip.paths.length) {
        ui.notify(t("menus.clipboardNoFiles"), "info");
        return false;
    }
    const move = clip.dropEffect === "cut";

    const paths = itemsToBring(clip.paths, (path) => isAlreadyInFolder(path, targetDir));
    if (!paths.length) return false;
    const result = await transferLocalFiles({
        provider,
        sources: paths,
        targetDir,
        wording: "items",
        report: "pasted",
        ask: async () => move,
    });
    if (!result) return false;
    if (result.move && !result.failed) {
        // Cut clipboard fully consumed — clear it so a second paste
        // doesn't fail on the now-moved sources (Explorer behavior).
        const current = isLinux ? await api.clipboardReadFilePaths() : clip;
        if (!isLinux || (current.dropEffect === clip.dropEffect &&
            current.paths.length === clip.paths.length &&
            current.paths.every((filePath, index) => filePath === clip.paths[index]))) {
            await api.clipboardWriteFilePaths([], false);
        }
    }
    return true;
}
