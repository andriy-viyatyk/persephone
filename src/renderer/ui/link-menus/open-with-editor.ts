import type { MenuItem } from "../../core/events/context-menu";
import { app } from "../../api/app";
import { ui } from "../../api/ui";
import { pages } from "../../api/pages";
import { getFileOpenEditorOptions } from "../../editors/base/editor-switch-options";
import { parseBoardEditorId } from "../../../shared/board/board-editor-id";
import { boardIdentity } from "../../editors/board/board-identity";
import { ArchiveIcon, type SvgIconComponent } from "../../theme/icons";
import { DefaultIcon, GridIcon, LinkIcon } from "../../theme/language-icons";
import { openWithDefaultApp } from "../../content/open-with-default-app";
import { t } from "../../../shared/i18n/t";
import { schemeOf } from "../../content/scheme-registry";

/** Built-in editors with a recognisable icon; every other built-in (the Text Editor included)
 *  gets the generic file icon. */
const BUILT_IN_EDITOR_ICONS: Record<string, SvgIconComponent> = {
    "grid-json": GridIcon,
    "grid-csv": GridIcon,
    "grid-jsonl": GridIcon,
    "link-view": LinkIcon,
    "archive-view": ArchiveIcon,
};

function editorOptionIcon(editorId: string): Element {
    const boardRoot = parseBoardEditorId(editorId);
    if (boardRoot !== null) return boardIdentity.glyph(boardRoot, 16);
    return (BUILT_IN_EDITOR_ICONS[editorId] ?? DefaultIcon).createElement({ width: 16, height: 16 });
}

/** A multi-letter scheme is a URL; no scheme or a one-letter drive prefix is a path on disk. */
export function isOnDiskPath(path: string): boolean {
    const scheme = schemeOf(path);
    return !scheme || scheme.length === 1;
}

/** Create the shared Open with submenu used by file trees and Recent Files. */
export function createOpenWithMenuItem(path: string): MenuItem {
    const options = getFileOpenEditorOptions(path);
    return {
        id: "open-with",
        label: t("menus.openWith"),
        icon: "open-link",
        items: [
            ...options.map(({ id, label, labelKey, labelParams, displayLabel }): MenuItem => ({
                id: `open-with:${id}`,
                label: displayLabel ?? (labelKey ? t(labelKey, labelParams as never) : label),
                icon: editorOptionIcon(id),
                onClick: () => openWithEditor(path, id),
            })),
            // The OS shell can open only a path on disk, not a `mneme:` or board-tree link.
            ...(isOnDiskPath(path) ? [{
                id: "open-with:default-app",
                label: t("menus.defaultApp"),
                icon: "open-link",
                onClick: () => openWithDefaultApp(path),
            }] : []),
        ],
    };
}

/** Recheck a menu choice immediately before switching or opening the file. */
export async function openWithEditor(path: string, editorId: string): Promise<void> {
    if (!getFileOpenEditorOptions(path).some((option) => option.id === editorId)) {
        void ui.notify(t("menus.editorUnavailable"), "warning");
        return;
    }

    const page = pages.query.findPageByFilePath(path);
    if (!page) {
        await app.openRawLink(path, { editor: editorId });
        return;
    }

    pages.navigation.showPage(page.id);
    if (page.mainEditor?.editorId === editorId) return;
    await page.switchMainEditor(editorId, "user");
    if (page.mainEditor?.editorId !== editorId) {
        void ui.notify(t("menus.currentPageEditorUnchanged"), "info");
    }
}
