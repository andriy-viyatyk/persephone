import { app } from "../../../api/app";
import { pages } from "../../../api/pages";
import { ui } from "../../../api/ui";
import type { SourceSession } from "../../../api/pages/page-source-session";
import type { SiteActionOutcome, SiteActionResult } from "../../../api/types/site-extensions";
import { t } from "../../../../shared/i18n/t";
import type { DialogRaiser } from "../../../api/dialogs/agent-visibility";

export type SiteActionVideoItem = Extract<SiteActionResult, { kind: "video" }>["items"][number];

export interface SiteActionResultHooks {
    isCurrent(): boolean;
    offerChoice(items: SiteActionVideoItem[]): SiteActionOutcome;
    /** The page the action ran on: its messages are page text. */
    raiser?: DialogRaiser;
    /** Privacy and route of the page the action ran on; its result pages carry them. */
    sourceSession?: SourceSession;
    /** Set when the page's traffic is routed (Tor or a proxy): a result must not leave that route. */
    routedPage?: { openUrl(url: string): void };
}

function refuseRouted(message: string, raiser: DialogRaiser): SiteActionOutcome {
    ui.notify(message, "warning", undefined, raiser);
    return { status: "error", error: message };
}

/** Carries out a validated site-action result. Stateless. */
export async function openSiteActionResult(result: SiteActionResult, hooks: SiteActionResultHooks): Promise<SiteActionOutcome> {
    if (!hooks.isCurrent()) return { status: "not-current" };
    if (result.kind === "message") { ui.notify(result.text, "info", undefined, hooks.raiser); return { status: "message", text: result.text }; }
    const sourceSession = hooks.sourceSession ?? false;
    const isPrivate = !!hooks.sourceSession?.privacy;
    if (result.kind === "url") {
        if (hooks.routedPage) { hooks.routedPage.openUrl(result.url); return { status: "opened" }; }
        await app.openRawLink(result.url, { sourceSession }); return { status: "opened" };
    }
    if (result.kind === "links") {
        // A link list page has no route; its clicks would leave directly.
        if (hooks.routedPage) return refuseRouted(t("browser.siteResultLinksRouted"), hooks.raiser);
        pages.lifecycle.openLinks(result.items.map((item) => ({ title: item.title, href: item.url, category: "", tags: [] as string[], isDirectory: false })), isPrivate ? "Result" : result.title, { sourceSession });
        return { status: "opened" };
    }
    if (result.kind === "text") {
        const formats = { markdown: ["md-view", "markdown"], json: ["grid-json", "json"], csv: ["grid-csv", "csv"], plain: ["monaco", "plaintext"] } as const;
        // The Markdown preview loads remote images directly, so a routed page gets the source.
        const [editor, language] = hooks.routedPage && result.format === "markdown"
            ? ["monaco", "markdown"] as const : formats[result.format];
        const title = isPrivate ? "Result" : result.title;
        pages.lifecycle.addEditorPage(editor, language, title, result.content, undefined, { sourceSession });
        return { status: "opened" };
    }
    // The video pipeline requests outside the page's session, so a routed page gets no choice either.
    if (hooks.routedPage) return refuseRouted(t("browser.siteResultVideoRouted"), hooks.raiser);
    if (result.items.length > 1) return hooks.offerChoice(result.items);
    return openSiteActionVideo(result.items[0], hooks.isCurrent, hooks.sourceSession, false, hooks.raiser);
}

export async function openSiteActionVideo(
    item: SiteActionVideoItem,
    isCurrent: () => boolean,
    sourceSession?: SourceSession,
    /** The route can change between the choice and the pick. */
    routed = false,
    raiser?: DialogRaiser,
): Promise<SiteActionOutcome> {
    if (routed) return refuseRouted(t("browser.siteResultVideoRouted"), raiser);
    const opened = await pages.openSiteActionVideo(
        { url: item.url, method: "GET", body: "", headers: item.headers ?? {} },
        isCurrent,
        { sourceSession: sourceSession ?? false },
    );
    return { status: opened ? "opened" : "not-current" };
}
