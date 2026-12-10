import type { ITreeProvider, ITreeProviderItem } from "../../api/types/io.tree";
import { api } from "../../../ipc/renderer/api";
import { ui } from "../../api/ui";
import { fpBasename } from "../../core/utils/file-path";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { createTreeProvider } from "../../content/tree-providers/tree-provider-factory";
import { treeActionPolicy, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { sameHref } from "./href-utils";
import { pruneProviderItems } from "./plural-actions";
import { openOwnedTreeSource, toTreeLink, verifyLiveSelection } from "./tree-live-source";
import { transferTreeItemsWithResults, type DropTarget } from "./tree-drop-actions";

/** Copy selected board items to a chosen local folder through the shared transfer workflow. */
export async function downloadBoardTreeItems(
    sourceProvider: ITreeProvider,
    selectedItems: ITreeProviderItem[],
): Promise<void> {
    const sourceCapability = treeTransferCapability(sourceProvider);
    if (!sourceCapability || !treeActionPolicy(sourceProvider).canDownload || !selectedItems.length) return;
    if (selectedItems.some((item) => sameHref(item.href, sourceProvider.rootPath))) return;

    let ownedSource: ITreeProvider | undefined;
    let targetProvider: ITreeProvider | undefined;
    try {
        const pruned = pruneProviderItems(sourceProvider, selectedItems.map(toTreeLink));
        await sourceCapability.assertAvailable();
        const owned = await openOwnedTreeSource(sourceProvider, "dialogs.treeTransferLiveSourceUnavailable");
        ownedSource = owned.source;

        const result = await api.showOpenFolderDialog({ title: t("dialogs.treeDownloadPickerTitle") });
        if (!result?.length || !result[0]) return;
        const folder = result[0];

        const currentItems = await verifyLiveSelection(ownedSource, pruned, {
            cut: false,
            missingMessage: () => t("dialogs.treeTransferLiveSourceUnavailable"),
        });
        await owned.capability.assertAvailable();

        targetProvider = createTreeProvider({ type: "file", rootPath: folder });
        const target: DropTarget = { path: folder, title: fpBasename(folder) || folder };
        await transferTreeItemsWithResults(ownedSource, targetProvider, currentItems, target, "copy");
    } catch (error: unknown) {
        ui.notify(errMessage(error, t("dialogs.treeTransferFailed")), "warning");
    } finally {
        targetProvider?.dispose?.();
        ownedSource?.dispose?.();
    }
}
