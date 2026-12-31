import type { MenuItem } from "../../core/events/context-menu";
import { t } from "../../../shared/i18n/t";
import type { BrowserEditor } from "./BrowserEditor";

/** Build the toolbar page menu for the active browser tab. */
export function getPageMenuItems(model: BrowserEditor): MenuItem[] {
    const state = model.state.get();
    const activeTabId = state.activeTabId;
    const tab = model.findTab(activeTabId);
    const webview = model.webview.getActiveWebview();
    const pageUrl = tab?.url || "";
    const hasPage = !!webview && !!pageUrl && pageUrl !== "about:blank" && !tab?.crashed;

    return [
        {
            id: "view-source",
            label: t("browser.toolbarViewSource"),
            disabled: !hasPage,
            onClick: () => model.pageLinks.openPageSource(activeTabId, "source"),
        },
        {
            id: "view-actual-dom",
            label: t("browser.toolbarViewActualDom"),
            disabled: !hasPage,
            onClick: () => model.pageLinks.openPageSource(activeTabId, "dom"),
        },
        {
            id: "show-resources",
            label: t("browser.toolbarShowResources"),
            disabled: !hasPage,
            onClick: () => model.pageLinks.openResources(activeTabId),
        },
    ];
}
