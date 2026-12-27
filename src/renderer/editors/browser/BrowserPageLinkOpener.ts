import { getNavigationScheme, getPageOpenAction } from "../../../shared/browser-navigation-policy";
import { t } from "../../../shared/i18n/t";
import { app } from "../../api/app";
import type { InternalCapabilityInvokeOptions } from "../../api/capabilities/CapabilitiesClient";
import { pages } from "../../api/pages";
import { pageSourceSession, type SourceSession } from "../../api/pages/page-source-session";
import { ui } from "../../api/ui";
import { openPageSchemeCandidate, pageSchemeClaim, pageSchemeDecision, rememberPageSchemeDecision } from "../../content/page-scheme-handoff";
import { browserUrlChanged, type BrowserUrlEvent } from "../../core/state/events";
import type { BrowserEditor } from "./BrowserEditor";
import { originLabel } from "../../../shared/origin-label";
import { mergeSourceSession } from "../../../shared/source-session";
import { errMessage } from "../../../shared/utils";
import type { SiteActionOutcome, SiteActionResult } from "../../api/types/site-extensions";
import { openSiteActionResult, openSiteActionVideo, type SiteActionVideoItem } from "./site-extensions/SiteActionResults";
import { EditorId } from "../../../shared/editor-ids";
import { editorRaiser } from "../../api/dialogs/agent-visibility";

/**
 * Who asked to open a page-supplied URL: the user, through a context-menu item ("menu"), or the page
 * itself through `target=_blank` / `window.open` / its own navigation ("page"; already filtered and
 * gesture-checked in main — `BrowserPopupGate` for tabs, the consumed `UserActivation` for hand-offs).
 */
export type PageLinkOrigin = "menu" | "page";

/**
 * The only way out of a browser page: what is taken out of it (text, resources, results of site actions, link targets
 * and image sources) is opened here, so it carries the page's privacy and route (`sourceSession`).
 * URLs from page data follow the page-open policy (`getPageOpenAction`), never the address-bar path, so a web page
 * cannot open a local file (a local page can, as in Chrome), and no page a `data:` document, as a top-level tab. Trusted sources (address bar, restore,
 * scripts, bookmarks) use `BrowserEditor.navigation.navigate()` / `addTab()` directly.
 */
export class BrowserPageLinkOpener {
    constructor(private readonly model: BrowserEditor) {}

    /** Set when what is taken out of this page must stay private, or on this page's route. */
    get sourceSession(): SourceSession | undefined {
        return mergeSourceSession(pageSourceSession(this.model.page), this.model.sourceSession);
    }

    /**
     * Open text taken out of this page. From a private or routed page the `text.open` capability is bypassed on
     * purpose (a board registered for it could store the content or load from it), and a private title names no page
     * or URL.
     */
    async openText(options: {
        content: string; language: string; title: string; privateTitle: string;
        /** The page's record from before the caller's first await. */
        sourceSession?: SourceSession;
    }): Promise<void> {
        const { content, language, title, privateTitle } = options;
        const sourceSession = mergeSourceSession(options.sourceSession, this.sourceSession);
        if (sourceSession) {
            pages.lifecycle.addEditorPage(EditorId.monaco, language,
                sourceSession.privacy ? privateTitle : title, content, undefined, { sourceSession });
            return;
        }
        const invoke: InternalCapabilityInvokeOptions = { sourceSession: false };
        await app.capabilities.invoke("text.open", { content, language, title }, invoke);
    }

    /** "View Source" (the address fetched again) or "View Actual DOM" of one inner tab. */
    async openPageSource(tabId: string, kind: "source" | "dom"): Promise<void> {
        const tab = this.model.findTab(tabId);
        const title = tab?.pageTitle || tab?.url || "";
        const raiser = editorRaiser(this.model);
        const atStart = this.sourceSession;
        let content: string;
        try {
            if (kind === "dom") {
                content = await this.model.guest.collectDom(tabId);
            } else {
                const webview = this.model.webview.get(tabId);
                if (!webview) return;
                content = await webview.executeJavaScript(`fetch(location.href).then(r => r.text())`);
            }
        } catch (error: unknown) {
            ui.notify(t("browser.pageSourceFailed", { error: errMessage(error) }), "error", undefined, raiser);
            return;
        }
        await this.openText({
            content,
            language: "html",
            title: (kind === "dom" ? "DOM: " : "Source: ") + title,
            privateTitle: kind === "dom" ? "DOM" : "Source",
            sourceSession: atStart,
        });
    }

    /** "Show Resources": the page's resources and network log, opened as a link collection. */
    async openResources(tabId: string): Promise<void> {
        const tab = this.model.findTab(tabId);
        const pageUrl = tab?.url || "";
        const title = tab?.pageTitle || pageUrl;
        const raiser = editorRaiser(this.model);
        const atStart = this.sourceSession;
        let collected;
        try {
            collected = await Promise.all([
                this.model.guest.collectDom(tabId),
                this.model.guest.networkLog(tabId),
                this.model.guest.collectLoadedResources(tabId),
            ]);
        } catch (error: unknown) {
            ui.notify(t("browser.pageSourceFailed", { error: errMessage(error) }), "error", undefined, raiser);
            return;
        }
        const [html, networkLog, loadedUrls] = collected;

        const { extractHtmlResources, loadedFontLinks } = await import("../../core/utils/html-resources");
        const { networkLogToLinks } = await import("./network-log-links");

        const domLinks = extractHtmlResources(html, { baseUrl: pageUrl });
        // Fonts come from Resource Timing because the network log misses cache hits.
        const domHrefs = new Set(domLinks.map((link) => link.href));
        const fontLinks = loadedFontLinks(loadedUrls).filter((link) => !domHrefs.has(link.href));
        const links = [...domLinks, ...fontLinks, ...networkLogToLinks(networkLog)];
        const sourceSession = mergeSourceSession(atStart, this.sourceSession);
        // A link file the user saves and reopens has no route, so it must not hold the thumbnails.
        if (sourceSession?.route) {
            for (const link of links) delete link.imgSrc;
        }

        if (links.length === 0) {
            ui.notify(t("browser.toolbarNoResources"), "info", undefined, raiser);
            return;
        }

        pages.lifecycle.openLinks(links, sourceSession?.privacy ? "Resources" : title + " \u2014 Resources", {
            sourceSession: sourceSession ?? false,
        });
    }

    /** Carry out the result of a site action that ran on the given inner tab. */
    openSiteActionResult(
        result: SiteActionResult,
        tabId: string,
        hooks: { isCurrent(): boolean; offerChoice(items: SiteActionVideoItem[]): SiteActionOutcome },
    ): Promise<SiteActionOutcome> {
        const sourceSession = this.sourceSession;
        return openSiteActionResult(result, {
            ...hooks,
            sourceSession,
            raiser: editorRaiser(this.model),
            routedPage: sourceSession?.route
                ? { openUrl: (url) => this.openLink(url, tabId, "menu") }
                : undefined,
        });
    }

    /** The video the user picked from the choice a site action offered. */
    openSiteActionVideo(item: SiteActionVideoItem, isCurrent: () => boolean): Promise<SiteActionOutcome> {
        const sourceSession = this.sourceSession;
        return openSiteActionVideo(item, isCurrent, sourceSession, !!sourceSession?.route, editorRaiser(this.model));
    }

    /** Open a page-supplied link in a new internal tab, in the group of the tab it came from. `sourceUrl` is the
     *  document that holds the link; only a local one may open a local file. */
    openLink(url: string, sourceTabId: string, origin: PageLinkOrigin, sourceUrl?: string): void {
        const action = getPageOpenAction(url, sourceUrl);
        if (action === "handoff") {
            this.handOff(url, sourceTabId, origin);
            return;
        }
        if (action === "refuse") {
            if (origin === "menu") ui.notify(t("browser.pageUrlRefused"), "warning", undefined, editorRaiser(this.model));
            return;
        }
        const parentTab = this.model.findTab(sourceTabId);
        const newInternalTabId = this.model.addTab(url, parentTab?.groupId);
        const event: BrowserUrlEvent = { url };
        browserUrlChanged.send(event);
        if (event.handled) this.model.tabs.closeTab(newInternalTabId);
    }

    /** Open a page-supplied image in the image viewer. The viewer draws it in the host, so `data:` images
     *  are fine; local sources are not the page's to open. */
    async openImage(srcURL: string): Promise<void> {
        if (getNavigationScheme(srcURL) === "blocked") {
            ui.notify(t("browser.pageUrlRefused"), "warning", undefined, editorRaiser(this.model));
            return;
        }
        const raiser = editorRaiser(this.model);
        const atStart = this.sourceSession;
        // A Tor/proxied page's image is read through its session.
        const sessionHandle = await this.model.network.sessionSource(srcURL);
        if (sessionHandle === null) {
            ui.notify(t("browser.secureRouteImageFailed"), "warning", undefined, raiser);
            return;
        }
        const sourceSession = mergeSourceSession(atStart, this.sourceSession);
        pages.openImageInNewTab(srcURL, sourceSession?.privacy ? "Image" : undefined, sessionHandle,
            { sourceSession: sourceSession ?? false });
    }

    /** A non-Chromium URL from the page: only a board-claimed scheme opens, and only once the user has
     *  allowed this page origin to hand that scheme to the board (asked in the prompt bar). */
    private handOff(url: string, sourceTabId: string, origin: PageLinkOrigin): void {
        const claim = pageSchemeClaim(url);
        if (!claim) {
            if (origin === "menu") ui.notify(t("browser.pageUrlRefused"), "warning", undefined, editorRaiser(this.model));
            return;
        }
        const partition = this.model.partition;
        const pageOrigin = originLabel(this.model.findTab(sourceTabId)?.url ?? "");
        const decision = pageSchemeDecision(partition, pageOrigin, claim.scheme);
        if (decision === "allow") void openPageSchemeCandidate(url, this.sourceSession ?? false);
        if (decision) return;
        this.model.prompts.askBoardScheme(sourceTabId, pageOrigin, { ...claim, url }, (answer) => {
            rememberPageSchemeDecision(partition, pageOrigin, claim.scheme, answer);
            if (answer === "allow") void openPageSchemeCandidate(url, this.sourceSession ?? false);
        });
    }
}
