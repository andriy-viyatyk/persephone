import { app } from "../../api/app";
import { pages } from "../../api/pages";
import { ui } from "../../api/ui";
import type { SessionPrivacy } from "../../api/pages/page-session-privacy";
import type { SiteActionOutcome, SiteActionResult } from "../../api/types/site-extensions";

export type SiteActionVideoItem = Extract<SiteActionResult, { kind: "video" }>["items"][number];

export interface SiteActionResultHooks {
    isCurrent(): boolean;
    offerChoice(items: SiteActionVideoItem[]): SiteActionOutcome;
    /** Privacy of the page the action ran on; its result pages are then session only. */
    sessionOnly?: SessionPrivacy;
}

/** Carries out a validated site-action result. Stateless. */
export async function openSiteActionResult(result: SiteActionResult, hooks: SiteActionResultHooks): Promise<SiteActionOutcome> {
    if (!hooks.isCurrent()) return { status: "not-current" };
    if (result.kind === "message") { ui.notify(result.text, "info"); return { status: "message", text: result.text }; }
    const sessionOnly = hooks.sessionOnly ?? false;
    if (result.kind === "url") { await app.openRawLink(result.url, { sessionOnly }); return { status: "opened" }; }
    if (result.kind === "links") {
        pages.lifecycle.openLinks(result.items.map((item) => ({ title: item.title, href: item.url, category: "", tags: [] as string[], isDirectory: false })), hooks.sessionOnly ? "Result" : result.title, { sessionOnly });
        return { status: "opened" };
    }
    if (result.kind === "text") {
        const formats = { markdown: ["md-view", "markdown"], json: ["grid-json", "json"], csv: ["grid-csv", "csv"], plain: ["monaco", "plaintext"] } as const;
        const [editor, language] = formats[result.format];
        const title = hooks.sessionOnly ? "Result" : result.title;
        pages.lifecycle.addEditorPage(editor, language, title, result.content, undefined, { sessionOnly });
        return { status: "opened" };
    }
    if (result.items.length > 1) return hooks.offerChoice(result.items);
    return openSiteActionVideo(result.items[0], hooks.isCurrent, hooks.sessionOnly);
}

export async function openSiteActionVideo(
    item: SiteActionVideoItem,
    isCurrent: () => boolean,
    sessionOnly?: SessionPrivacy,
): Promise<SiteActionOutcome> {
    const opened = await pages.openSiteActionVideo(
        { url: item.url, method: "GET", body: "", headers: item.headers ?? {} },
        isCurrent,
        { sessionOnly: sessionOnly ?? false },
    );
    return { status: opened ? "opened" : "not-current" };
}
