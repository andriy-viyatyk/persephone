import type { ITreeProviderItem } from "../../api/types/io.tree";
import type { TreeFileDetailsCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { formatBytes, formatDateTime } from "../../core/utils/format";
import { t } from "../../../shared/i18n/t";
import { itemLocationText } from "../icons/icon-elements";

/** Read and format file details only after a file row's tooltip has opened. */
export function loadFileDetailsTooltip(
    item: ITreeProviderItem,
    capability: TreeFileDetailsCapability,
): Promise<string | undefined> | undefined {
    if (item.isDirectory) return undefined;
    return capability.read(item.href).then((details) => details
        ? [
            itemLocationText(item),
            t("menus.fileSizeTooltip", { size: formatBytes(details.size) }),
            t("menus.fileModifiedTooltip", { date: formatDateTime(details.mtime) }),
        ].join("\n")
        : undefined);
}
