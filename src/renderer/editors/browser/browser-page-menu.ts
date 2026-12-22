import type { MenuItem } from "../../uikit/Menu";
import { pages } from "../../api/pages";
import { ui } from "../../api/ui";
import { t } from "../../../shared/i18n/t";
import type { BrowserEditor } from "./BrowserEditor";

/** Build the toolbar page menu for the active browser tab. */
export function getPageMenuItems(model: BrowserEditor): MenuItem[] {
    const state = model.state.get();
    const activeTabId = state.activeTabId;
    const tab = model.findTab(activeTabId);
    const webview = model.webview.getActiveWebview();
    const pageUrl = tab?.url || "";
    const hasPage = !!webview && !!pageUrl && pageUrl !== "about:blank";

    return [
        {
            id: "view-source",
            label: t("browser.toolbarViewSource"),
            disabled: !hasPage,
            onClick: async () => {
                if (!webview) return;
                const response = await webview.executeJavaScript(
                    `fetch(location.href).then(r => r.text())`,
                );
                await model.pageLinks.openText({
                    content: response,
                    language: "html",
                    title: "Source: " + (tab?.pageTitle || pageUrl),
                    privateTitle: "Source",
                });
            },
        },
        {
            id: "view-actual-dom",
            label: t("browser.toolbarViewActualDom"),
            disabled: !hasPage,
            onClick: async () => {
                const html = await model.guest.collectDom(activeTabId);
                await model.pageLinks.openText({
                    content: html,
                    language: "html",
                    title: "DOM: " + (tab?.pageTitle || pageUrl),
                    privateTitle: "DOM",
                });
            },
        },
        {
            id: "show-resources",
            label: t("browser.toolbarShowResources"),
            disabled: !hasPage,
            onClick: () => showResources(model, activeTabId, pageUrl, tab?.pageTitle || pageUrl),
        },
    ];
}

/** Collect page resources and the network log, then open them as a link collection. */
export async function showResources(
    model: BrowserEditor,
    tabId: string,
    pageUrl: string,
    title: string,
): Promise<void> {
    const [html, networkLog, loadedUrls] = await Promise.all([
        model.guest.collectDom(tabId),
        model.guest.networkLog(tabId),
        model.guest.collectLoadedResources(tabId),
    ]);

    const { extractHtmlResources, loadedFontLinks } = await import("../../core/utils/html-resources");
    const { networkLogToLinks } = await import("./network-log-links");

    const domLinks = extractHtmlResources(html, { baseUrl: pageUrl });
    // Fonts come from Resource Timing because the network log misses cache hits.
    const domHrefs = new Set(domLinks.map((link) => link.href));
    const fontLinks = loadedFontLinks(loadedUrls).filter((link) => !domHrefs.has(link.href));
    const networkLinks = networkLogToLinks(networkLog);
    const links = [...domLinks, ...fontLinks, ...networkLinks];
    // Standalone link pages do not share a Tor or proxied browser session.
    if (model.network.imageRoute) {
        for (const link of links) delete link.imgSrc;
    }

    if (links.length === 0) {
        ui.notify(t("browser.toolbarNoResources"), "info");
        return;
    }

    const sessionOnly = model.pageLinks.privacy;
    pages.lifecycle.openLinks(links, sessionOnly ? "Resources" : title + " \u2014 Resources", {
        sessionOnly: sessionOnly ?? false,
    });
}
