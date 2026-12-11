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

/**
 * The one producer of script.execute / script.result's pending marker. `running` carries the "await
 * script.result(...)" message; `dialog` carries the attention the agent must answer.
 */
export function pendingScriptResult(runId: string, reason: "running"): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: "dialog", attention: NonNullable<IPendingScriptResult["attention"]>): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: PendingScriptReason, attention?: IPendingScriptResult["attention"]): IPendingScriptResult {
    if (reason === "dialog") return { pending: true, runId, pendingReason: reason, attention };
    return { pending: true, runId, pendingReason: reason, message: `Script is still running; await script.result(${JSON.stringify(runId)}).` };
}

/** The agent-visible marker block of a pending script result: the three keys, in this order, nothing else. */
export function pendingScriptMarker(result: IPendingScriptResult): { pending: true; runId: string; pendingReason: PendingScriptReason } {
    return { pending: true, runId: result.runId, pendingReason: result.pendingReason };
}
