import { app } from "../../api/app";
import { pages } from "../../api/pages";
import { ui } from "../../api/ui";
import type { SiteActionOutcome, SiteActionResult } from "../../api/types/site-extensions";

export type SiteActionVideoItem = Extract<SiteActionResult, { kind: "video" }>["items"][number];

export interface SiteActionResultHooks {
    isCurrent(): boolean;
    offerChoice(items: SiteActionVideoItem[]): SiteActionOutcome;
}

/** Carries out a validated site-action result. Stateless. */
export async function openSiteActionResult(result: SiteActionResult, hooks: SiteActionResultHooks): Promise<SiteActionOutcome> {
    if (!hooks.isCurrent()) return { status: "not-current" };
    if (result.kind === "message") { ui.notify(result.text, "info"); return { status: "message", text: result.text }; }
    if (result.kind === "url") { await app.openRawLink(result.url); return { status: "opened" }; }
    if (result.kind === "links") {
        pages.lifecycle.openLinks(result.items.map((item) => ({ title: item.title, href: item.url, category: "", tags: [] as string[], isDirectory: false })), result.title);
        return { status: "opened" };
    }
    if (result.kind === "text") {
        const formats = { markdown: ["md-view", "markdown"], json: ["grid-json", "json"], csv: ["grid-csv", "csv"], plain: ["monaco", "plaintext"] } as const;
        const [editor, language] = formats[result.format];
        pages.lifecycle.addEditorPage(editor, language, result.title, result.content);
        return { status: "opened" };
    }
    if (result.items.length > 1) return hooks.offerChoice(result.items);
    return openSiteActionVideo(result.items[0], hooks.isCurrent);
}

export async function openSiteActionVideo(item: SiteActionVideoItem, isCurrent: () => boolean): Promise<SiteActionOutcome> {
    const opened = await pages.openSiteActionVideo({ url: item.url, method: "GET", body: "", headers: item.headers ?? {} }, isCurrent);
    return { status: opened ? "opened" : "not-current" };
}
