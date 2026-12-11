import { t } from "../../../shared/i18n/t";
import { treeTransferCapability } from "./tree-provider-capabilities";
import { TransferRun } from "./TransferRun";
import {
    isDirectory,
    type TreeTransferOptions, type TreeTransferResult, type TreeTransferSource, type TreeTransferTarget,
} from "./tree-transfer-model";

export type {
    TreeConflictAction, TreeTransferConflict, TreeTransferConflictChoice, TreeTransferProgress,
    TreeTransferItemResult, TreeTransferResult, TreeTransferOptions, TreeTransferSource, TreeTransferTarget,
} from "./tree-transfer-model";

export class TreeTransfer {
    /** Copy or move selected links between supported live tree providers. */
    async transfer(source: TreeTransferSource, target: TreeTransferTarget, options: TreeTransferOptions = {}): Promise<TreeTransferResult> {
        const sourceCapability = treeTransferCapability(source.provider);
        const targetCapability = treeTransferCapability(target.provider);
        if (!sourceCapability || !targetCapability) throw new Error(t("dialogs.treeTransferUnsupported"));
        if (!target.provider.writable) throw new Error(t("dialogs.treeTransferReadOnly"));
        const targetFolder = await targetCapability.stat(target.folderPath);
        if (!targetFolder.stat.exists || !isDirectory(targetFolder.kind) || targetFolder.kind === "directory-symlink") {
            throw new Error(t("dialogs.treeTransferInvalidDestination"));
        }
        return new TransferRun(source, target, sourceCapability, targetCapability, options).execute();
    }
}
