// Set-shaped tree-provider actions shared by TreeProviderViewModel (the Explorer
// tree) and CategoryViewModel (the folder-content page). Everything here operates on
// plain `ILink` items, never on a tree node, so both views can use one implementation
// of the pruning rule and the plural menu labels (the batch delete is in `delete-actions.ts`).
//
// Sibling to `os-clipboard.ts` (which owns the OS clipboard I/O these menu items call).

import type { ILink, ITreeProvider } from "../../api/types/io.tree";
import type { MenuItem } from "../../core/events/context-menu";
import { isUrlOrCurl } from "../../content/link-utils";
import { toClipboard } from "../../api/clipboard";
import { CopyIcon, CutIcon, DeleteIcon, DownloadIcon } from "../../theme/icons";
import { treeActionPolicy, treeTransferCapability } from "../../content/tree-providers/tree-provider-capabilities";
import { t } from "../../../shared/i18n/t";
import { hrefCompareKey } from "../../../shared/path-containment";
import { sameHref } from "./href-utils";

/**
 * Drop any selected item that lives inside another selected folder. A folder-level action
 * already affects everything under it, so keeping the descendants would double-process them —
 * a delete would fail on the second pass, a move would look for an already-moved source, and
 * Windows would copy the same file twice.
 *
 * Path-prefix test, case-insensitive, on `href`. Correct for the file provider (hrefs are
 * absolute paths) and for the archive / category providers (hrefs are `/`-joined inner
 * paths). A provider whose hrefs are not path-shaped returns its input unchanged — the
 * prefix test just never matches.
 *
 * EVERY plural action must run its input through this, at the action's entry point.
 */
export function pruneNestedItems<T extends Pick<ILink, "href" | "isDirectory">>(items: T[]): T[] {
    const dirs = items
        .filter((i) => i.isDirectory)
        .map((i) => hrefCompareKey(i.href).replace(/\/?$/, "/"));
    return items.filter((i) => {
        const href = hrefCompareKey(i.href);
        // `href !== d.slice(0, -1)` keeps a selected folder from pruning itself.
        return !dirs.some((d) => href !== d.slice(0, -1) && href.startsWith(d));
    });
}

/** Use verified provider paths for board hrefs, which are opaque and not path-shaped. */
export function pruneProviderItems<T extends ILink>(provider: ITreeProvider, items: T[]): T[] {
    const capability = treeTransferCapability(provider);
    if (treeActionPolicy(provider).clipboard !== "snapshot" || !capability) return pruneNestedItems(items);
    const paths = items.map((item) => sameHref(item.href, provider.rootPath)
        ? provider.rootPath
        : capability.pathForLink(item));
    return items.filter((item, itemIndex) => !items.some((parent, parentIndex) => {
        if (!parent.isDirectory || parentIndex === itemIndex) return false;
        const inside = capability.isInside(paths[parentIndex], paths[itemIndex]);
        if (inside === undefined) throw new Error(t("dialogs.treeTransferContainmentUnknown"));
        return inside;
    }));
}

/** Set-shaped actions over N selected items. `items` must already be pruned, so every count
 *  shown here is the pruned count. */
export function buildMultiItemMenuItems(
    provider: ITreeProvider,
    items: ILink[],
    onDelete: () => void,
    onClipboard: (items: ILink[], cut: boolean) => void,
    onDownload: (items: ILink[]) => void,
): MenuItem[] {
    const hrefs = items.map((i) => i.href);
    const hasRoot = hrefs.includes(provider.rootPath);
    const n = items.length;
    const menuItems: MenuItem[] = [];
    const policy = treeActionPolicy(provider);
    const copyHrefs = !policy.localFilesystem || items.every(item => isUrlOrCurl(item.href));

    menuItems.push({
        id: copyHrefs ? "copy-hrefs" : "copy-paths",
        label: copyHrefs
            ? t("menus.copyHrefsCount", { count: n })
            : t("menus.copyPathsCount", { count: n }),
        icon: CopyIcon.createElement(),
        onClick: () => toClipboard(hrefs.join("\n")),
    });

    // OS file clipboard — Windows Explorer interop, file provider only. No Cut when the
    // tree root is in the set (mirrors the single-row gating). A folder's listed children
    // never include the provider root, so the guard is inert for the folder-content view.
    if (!hasRoot && policy.canDownload) menuItems.push({
        startGroup: true,
        id: "download-to",
        label: t("menus.downloadTo"),
        icon: DownloadIcon.createElement(),
        onClick: () => onDownload(items),
    });

    if (policy.canCopy) {
        if (!hasRoot && policy.canCut) {
            menuItems.push({
                startGroup: true,
                id: "cut",
                label: t("menus.cutCount", { count: n }),
                icon: CutIcon.createElement(),
                onClick: () => onClipboard(items, true),
            });
        }
        if (!hasRoot || policy.canCopyRoot) menuItems.push({
            startGroup: hasRoot,
            id: "copy",
            label: t("menus.copyCount", { count: n }),
            icon: CopyIcon.createElement(),
            onClick: () => onClipboard(items, false),
        });
    }

    if (!hasRoot && items.every((item) => policy.canDeleteItem(item))) {
        menuItems.push({
            startGroup: true,
            id: "delete",
            label: t("menus.deleteCount", { count: n }),
            icon: DeleteIcon.createElement(),
            onClick: onDelete,
        });
    }

    return menuItems;
}
