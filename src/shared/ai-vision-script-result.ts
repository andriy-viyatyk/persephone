import type { IAttentionItem } from "./mcp-result-type";

/** `script.execute` / `script.result` marker for a run that has not finished (src/renderer/scripting/ai-vision/root.ts). */
export type PendingScriptReason = "running" | "dialog";

export interface IPendingScriptResult {
    readonly pending: true;
    readonly runId: string;
    readonly pendingReason: PendingScriptReason;
    readonly message?: string;
    readonly attention?: { readonly text?: unknown; readonly items?: readonly IAttentionItem[] };
    /** Set when the pending run is not a script; chooses the noun in the text. Not part of the marker block. */
    readonly subject?: "call";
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
 * script.result(...)" message; `dialog` carries the attention the agent must answer. With `readAfterAnswer` (a dialog
 * of a web page, whose attention does not say it) the message names the `script.result` call to make after the answer.
 */
export function pendingScriptResult(runId: string, reason: "running", subject?: "script" | "call"): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: "dialog", attention: NonNullable<IPendingScriptResult["attention"]>, readAfterAnswer?: boolean): IPendingScriptResult;
export function pendingScriptResult(runId: string, reason: PendingScriptReason, extra?: IPendingScriptResult["attention"] | "script" | "call", readAfterAnswer?: boolean): IPendingScriptResult {
    if (reason === "dialog") return {
        pending: true, runId, pendingReason: reason, attention: extra as IPendingScriptResult["attention"],
        ...(readAfterAnswer ? { message: `Answer it, then read script.result(${JSON.stringify(runId)}).` } : {}),
    };
    const isCall = extra === "call";
    return {
        pending: true, runId, pendingReason: reason,
        message: `${isCall ? "Call" : "Script"} is still running; await script.result(${JSON.stringify(runId)}).`,
        ...(isCall ? { subject: "call" as const } : {}),
    };
}

/** The agent-visible marker block of a pending script result: the three keys, in this order, nothing else. */
export function pendingScriptMarker(result: IPendingScriptResult): { pending: true; runId: string; pendingReason: PendingScriptReason } {
    return { pending: true, runId: result.runId, pendingReason: result.pendingReason };
}

/** The run id of a completed script result that did not fit `maxLength` and can be read again. */
export function cutScriptRunId(value: unknown): string | undefined {
    if (!value || typeof value !== "object") return undefined;
    const { runId, isError, pending } = value as { runId?: unknown; isError?: unknown; pending?: unknown };
    return typeof runId === "string" && typeof isError === "boolean" && pending === undefined ? runId : undefined;
}
