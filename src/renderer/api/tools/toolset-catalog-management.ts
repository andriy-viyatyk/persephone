import { api } from "../../../ipc/renderer/api";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { fpDirname, fpJoin } from "../../core/utils/file-path";
import { fs } from "../fs";
import { toolsTrust } from "./tools-trust";
import { registeredTools } from "./registered-tools";
import { loadToolsetCatalogInstalls, getInstalledToolsetCatalog, removeToolsetCatalogInstall } from "./toolset-catalog-install";
import { DialogButton, dialogButton } from "../dialogs/dialog-buttons";
import { showConfirmationDialog } from "../dialogs/ConfirmationDialog";
import { catalogInstallRemoval } from "../catalog/catalog-removal-coordinator";

export type ToolsetCatalogRemoveResult = { removed: true; id: string } | { removed: false; reason: "cancelled" };
export async function uninstallToolsetFromCatalog(id: string): Promise<ToolsetCatalogRemoveResult> {
    await loadToolsetCatalogInstalls();
    const record = getInstalledToolsetCatalog(id);
    if (!record) throw new Error(`Toolset catalog install not found: ${id}`);
    const hasEnv = await fs.exists(fpJoin(record.root, ".env"));
    const wasTrusted = toolsTrust.isTrusted(record.root);
    const name = registeredTools.toolsets.find((item) => item.root === record.root)?.name ?? id;
    const ask = (warn: boolean) => showConfirmationDialog({
        title: t("tools.toolsetCatalogRemoveTitle"),
        message: `${t("tools.toolsetCatalogRemoveConfirmation", { name })}${warn ? `\n${t("tools.toolsetCatalogRemoveEnvWarning")}` : ""}`,
        buttons: [dialogButton(DialogButton.delete), dialogButton(DialogButton.cancel)],
    });
    let choice = await ask(hasEnv);
    if (choice !== DialogButton.delete) return { removed: false, reason: "cancelled" };
    await toolsTrust.load(); await loadToolsetCatalogInstalls();
    const current = getInstalledToolsetCatalog(id);
    if (!current || JSON.stringify(current) !== JSON.stringify(record)) throw new Error(`Toolset catalog record changed during removal: ${id}`);
    const envNow = await fs.exists(fpJoin(record.root, ".env"));
    if (envNow !== hasEnv) {
        choice = await ask(envNow);
        if (choice !== DialogButton.delete) return { removed: false, reason: "cancelled" };
        if ((await fs.exists(fpJoin(record.root, ".env"))) !== envNow) throw new Error("The toolset .env state changed during confirmation.");
    }
    if (toolsTrust.isTrusted(record.root) !== wasTrusted) throw new Error("Toolset registration changed during removal.");
    try {
        await catalogInstallRemoval({ record,
            revoke: () => toolsTrust.untrust(record.root),
            removeFolder: () => fs.removeDir(record.root, true),
            dropIndex: () => api.dropCatalogItemIndex({ kind: record.kind, sourceKey: record.sourceKey, id, parent: fpDirname(record.root), root: record.root, path: record.path }),
            removeRecord: async (expected) => !!(await removeToolsetCatalogInstall(id, expected)),
        });
        await registeredTools.refresh();
        return { removed: true, id };
    } catch (error) { throw new Error(`Toolset removal was incomplete and can be retried: ${errMessage(error)}`, { cause: error }); }
}
