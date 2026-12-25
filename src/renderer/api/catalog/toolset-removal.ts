import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { fpNormalizeForCompare } from "../../core/utils/file-path";
import { toolsTrust } from "../tools/tools-trust";
import { ui } from "../ui";
import { catalogLifecycles } from "./catalog-lifecycles";

/** "Remove from tools": a catalog toolset is removed as an item, any other one is only unregistered. */
export async function removeToolsetFromTools(root: string): Promise<void> {
    try {
        const key = fpNormalizeForCompare(root);
        const record = (await catalogLifecycles.toolset.records()).find((item) => fpNormalizeForCompare(item.root) === key);
        if (record) {
            await catalogLifecycles.toolset.uninstall(record.id);
            return;
        }
        await toolsTrust.untrust(root);
        ui.notify(t("shell.removedFromTools"), "info");
    } catch (error) {
        ui.notify(errMessage(error, t("tools.catalogActionFailed")), "error");
    }
}
