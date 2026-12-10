import type { IAttentionItem } from "../shared/mcp-result-type.js";

export class EnvironmentStopError extends Error {
    readonly code = "ENVIRONMENT_STOP";
    constructor(message = "A dialog or popup menu requires attention in another window.") {
        super(message);
        this.name = "EnvironmentStopError";
    }
}

/** A `call` reply the runner did not expect to carry attention; `origin` says whether it is in the test window. */
export class UnexpectedAttentionError extends Error {
    readonly code = "UNEXPECTED_ATTENTION";
    constructor(message: string, readonly origin: "inside" | "unknown") {
        super(message);
        this.name = "UnexpectedAttentionError";
    }
}

export interface AttentionClassification { origin: "inside" | "outside" | "unknown"; cause: string; }

/** What either attention source (structured items or the legacy text) says about where and what. */
interface AttentionFacts { statedIndexes: number[]; popupMenu: boolean; title?: string }

function routedWindowIndex(routedTarget: string | undefined): number | undefined {
    const routed = routedTarget ? /^windows\[(\d+)\](?:\.|$)/.exec(routedTarget)?.[1] : undefined;
    return routed === undefined ? undefined : Number(routed);
}

/** The one decision table: only window identities stated by the routed target or the attention itself count. */
function decideAttention(facts: AttentionFacts, routedIndex: number | undefined, testWindowIndex: number | undefined): AttentionClassification {
    const indexes = [...facts.statedIndexes, ...(routedIndex === undefined ? [] : [routedIndex])];
    if (testWindowIndex !== undefined && indexes.some((index) => index !== testWindowIndex)) {
        return { origin: "outside", cause: "A dialog or popup menu requires attention in another window." };
    }
    if (testWindowIndex !== undefined && indexes.includes(testWindowIndex)) {
        if (facts.popupMenu) return { origin: "inside", cause: "A popup menu is open in the test window." };
        const title = facts.title?.trim();
        return { origin: "inside", cause: title
            ? `A dialog is open in the test window: ${title}`
            : "A dialog is open in the test window" };
    }
    if (testWindowIndex !== undefined && routedIndex === undefined && facts.statedIndexes.length === 0) {
        return { origin: "inside", cause: facts.popupMenu
            ? "A popup menu is open in the test window."
            : "A dialog is open in the test window" };
    }
    return { origin: "unknown", cause: "Unexpected attention was reported, but its window could not be identified." };
}

/** Classifies the structured attention items of a `call` reply (`persephone/attention`). */
export function classifyAttentionItems(items: readonly IAttentionItem[], routedTarget: string | undefined, testWindowIndex: number | undefined): AttentionClassification {
    return decideAttention({
        statedIndexes: items.flatMap((item) => item.windowIndex === undefined ? [] : [item.windowIndex]),
        popupMenu: items.some((item) => item.kind === "menu"),
        title: items.find((item) => item.title?.trim())?.title,
    }, routedWindowIndex(routedTarget), testWindowIndex);
}

/** Legacy fallback for apps that send no structured attention: parses the agent-facing text. */
export function classifyAttention(text: string, routedTarget: string | undefined, testWindowIndex: number | undefined): AttentionClassification {
    return decideAttention({
        statedIndexes: [...text.matchAll(/is open in window (\d+)/gi)].map((match) => Number(match[1])),
        popupMenu: /popup menu/i.test(text),
        title: /dialog\s+"([^"]+)"/i.exec(text)?.[1] ?? /\(title:\s*([^;)]+)\)/i.exec(text)?.[1],
    }, routedWindowIndex(routedTarget), testWindowIndex);
}
