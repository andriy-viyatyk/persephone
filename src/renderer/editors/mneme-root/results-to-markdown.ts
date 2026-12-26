import type { WikiSearchHit } from "../../api/mneme/mneme-types";
import { t } from "../../../shared/i18n/t";
import { toMnemeAddress } from "../../../shared/mneme-link";

// =============================================================================
// Mneme search results → markdown.
//
// `search` results are rendered as a single markdown document by
// `MarkdownBlock` instead of bespoke result rows. Each hit's title links to its
// document by its encoded `mneme://` link, so clicking it rides
// Persephone's standard `openRawLink` flow (opens in a new page).
// =============================================================================

/** Escape markdown-significant characters so snippet/title prose renders verbatim
 *  (snippets may carry FTS5 highlight markers like `[term]` and other metachars). */
function escapeMarkdown(text: string): string {
    // "&" too: an entity would be decoded.
    return text.replace(/([\\`*_[\]<>&])/g, "\\$1");
}

/** Render one search hit as a markdown section: a linked heading, the snippet,
 *  and a trailing metadata line (tags · path · score). */
function hitToMarkdown(hit: WikiSearchHit): string {
    const path = toMnemeAddress(hit.uri).address;
    const href = hit.uri.replace(/&/g, "&amp;"); // Markdown escape, not a second encoding
    const label = escapeMarkdown((hit.title || path).replace(/\s*[\r\n]+\s*/g, " "));

    const lines: string[] = [`### [${label}](${href})`];

    const snippet = hit.snippet?.trim();
    if (snippet) lines.push("", escapeMarkdown(snippet));

    const meta: string[] = [];
    if (hit.tags?.length) meta.push(hit.tags.map((t) => `\`${t}\``).join(" "));
    meta.push(path.includes("`") ? escapeMarkdown(path) : `\`${path}\``);
    if (typeof hit.score === "number") meta.push(`${t("mneme.score")} ${hit.score.toFixed(2)}`);
    lines.push("", meta.join("  ·  "));

    return lines.join("\n");
}

/** Build the full markdown document for a ranked result set (render in order). */
export function resultsToMarkdown(results: WikiSearchHit[]): string {
    return results.map(hitToMarkdown).join("\n\n");
}
