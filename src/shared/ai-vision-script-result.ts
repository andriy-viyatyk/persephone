import type { IAttentionItem } from "./mcp-result-type";

/** `script.execute` / `script.result` marker for a run that has not finished (src/renderer/scripting/ai-vision/root.ts). */
export type PendingScriptReason = "running" | "dialog";

export interface IPendingScriptResult {
    readonly pending: true;
    readonly runId: string;
    readonly pendingReason: PendingScriptReason;
    readonly message?: string;
    readonly attention?: { readonly text?: unknown; readonly items?: readonly IAttentionItem[] };
}

/**
 * True only for script.execute's own pending marker. Any other value can carry a `pending` field of its own
 * (`events.wait`, ui-guide steps, a board model's status), and must not be treated as a pending script run.
 */
export function isPendingScriptResult(value: unknown): value is IPendingScriptResult {
    if (!value || typeof value !== "object") return false;
    const candidate = value as { pending?: unknown; runId?: unknown; pendingReason?: unknown };
    return candidate.pending === true
        && typeof candidate.runId === "string"
        && (candidate.pendingReason === "running" || candidate.pendingReason === "dialog");
}
