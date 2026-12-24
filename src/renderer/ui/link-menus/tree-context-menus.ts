import { app } from "../../api/app";
import { createLinkData } from "../../../shared/link-data";
import { createOpenWithMenuItem, isOnDiskPath } from "./open-with-editor";
import { t } from "../../../shared/i18n/t";
import { fpIsAbsolute } from "../../core/utils/file-path";
import { pointsToFolder } from "../../core/traits/linkTraits";

/**
 * Register default context menu handlers for ILink items.
 *
 * Handlers add type-specific menu items based on the item's href.
 * The shell composition root calls this during app bootstrap (same pattern as registerRawLinkParsers).
 * It owns these process-lifetime handlers; they are not view/model resources.
 *
 * Registration order matters (LIFO): last registered runs first.
 */
export function registerTreeContextMenuHandlers(): void {
    // HTTP link handler — adds "Open in Browser" items for URLs
    app.events.linkContextMenu.subscribe(async (event) => {
        const item = event.target;
        if (!item) return;
        if (!item.href.startsWith("http://") && !item.href.startsWith("https://")) return;

        const { appendLinkOpenMenuItems } = await import("../../editors/shared/link-open-menu");
        appendLinkOpenMenuItems(event.items, item.href, { startGroup: true, sourceSession: event.sourceSession });
    });

    // "Open in RestClient" — for HTTP URLs and cURL links
    app.events.linkContextMenu.subscribe(async (event) => {
        const item = event.target;
        if (!item) return;
        const href = item.href.trim();
        if (
            !href.startsWith("http://") &&
            !href.startsWith("https://") &&
            !/^curl\s/i.test(href)
        ) return;

        event.items.push({
            id: "open-in-rest-client",
            label: t("menus.openInRestClient"),
            onClick: () =>
                app.events.openRawLink.sendAsync(
                    createLinkData(href, { target: "http.request.open", sourceSession: event.sourceSession }),
                ),
        });
    });

    // File handler — for local file paths (not HTTP)
    app.events.linkContextMenu.subscribe(async (event) => {
        const item = event.target;
        if (!item) return;
        if (item.href.startsWith("http://") || item.href.startsWith("https://")) return;
        // `mneme:` and board-tree links are not paths on disk; only on-disk items get OS-level actions.
        const onDisk = isOnDiskPath(item.href);
        if (pointsToFolder(item)) {
            // A category of a link collection ("Work") has no scheme either, but it is not an absolute path.
            if (!onDisk || !fpIsAbsolute(item.href)) return;
            event.items.push(
                {
                    startGroup: true,
                    id: "open-in-new-tab",
                    label: t("shell.openInNewTab"),
                    icon: "open-file",
                    onClick: async () => {
                        const { pages } = await import("../../api/pages");
                        pages.lifecycle.addEmptyPageWithNavPanel(item.href);
                    },
                },
            );
            // Show in File Explorer (folders)
            event.items.push({
                id: "show-in-file-explorer",
                label: t("shell.showInFileExplorer"),
                icon: "folder-open",
                onClick: async () => {
                    const { api } = await import("../../../ipc/renderer/api");
                    api.showFolder(item.href);
                },
            });
        } else {
            event.items.push({
                startGroup: true,
                id: "open-in-new-tab",
                label: t("shell.openInNewTab"),
                icon: "open-file",
                onClick: () => app.events.openRawLink.sendAsync(createLinkData(item.href)),
            });
            if (!onDisk) {
                event.items.push(createOpenWithMenuItem(item.href));
                return;
            }
            event.items.push(
                {
                    id: "open-in-new-window",
                    label: t("shell.openInNewWindow"),
                    icon: "new-window",
                    onClick: async () => {
                        const { pages } = await import("../../api/pages");
                        pages.lifecycle.openPathInNewWindow(item.href);
                    },
                },
                {
                    ...createOpenWithMenuItem(item.href),
                },
                {
                    id: "show-in-file-explorer",
                    label: t("shell.showInFileExplorer"),
                    icon: "folder-open",
                    onClick: async () => {
                        const { api } = await import("../../../ipc/renderer/api");
                        api.showItemInFolder(item.href);
                    },
                },
            );

            // Re-fire on fileExplorer.itemContextMenu for script compatibility.
            // Scripts work directly with event.items — same array instance.
            const { ContextMenuEvent: CtxMenuEvent } = await import("../../api/events/events");
            const fileTarget = {
                path: item.href,
                name: item.title,
                isDirectory: item.isDirectory,
            };
            const compatEvent = new CtxMenuEvent("file-explorer-item", fileTarget, event.items);
            await app.events.fileExplorer.itemContextMenu.sendAsync(compatEvent);
        }
    });
}
