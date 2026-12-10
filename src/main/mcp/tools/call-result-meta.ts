import {
    PERSEPHONE_CALL_ATTENTION_META_KEY,
    PERSEPHONE_CALL_BLOCKS_META_KEY,
    PERSEPHONE_CALL_ERROR_META_KEY,
    PERSEPHONE_CALL_PENDING_META_KEY,
    PERSEPHONE_CALL_RESULT_TYPE_META_KEY,
    PERSEPHONE_CALL_TRUNCATED_META_KEY,
    type CallBlockRole,
    type IAttentionItem,
    type ICallAttention,
} from "../../../shared/mcp-result-type";
import type { IPendingScriptResult } from "../../../shared/ai-vision-script-result";
import type { IMcpToolResultMeta } from "../types";

/** Owner of the structured `_meta` of a `call` result and of the attention merge that feeds it. */

/** Native attention joins the renderer's: text identical to a plain join, items follow the text. */
export function mergeAttention(existing: ICallAttention | undefined, native: ICallAttention): ICallAttention {
    if (!existing) return native;
    if (existing.text.includes(native.text)) return existing;
    return { text: `${existing.text}\n${native.text}`, items: [...existing.items ?? [], ...native.items ?? []] };
}

/** Renderer items do not know their window; main stamps the routed window onto the ones that lack it. */
export function fillWindowIndex(
    envelope: { attention?: ICallAttention; result?: unknown } | undefined,
    windowIndex: number | undefined,
): void {
    if (!envelope || windowIndex === undefined) return;
    const stamp = (attention: { items?: readonly IAttentionItem[] } | undefined): void => {
        for (const item of attention?.items ?? []) if (item.windowIndex === undefined) item.windowIndex = windowIndex;
    };
    stamp(envelope.attention);
    const marker = envelope.result as { pending?: unknown; attention?: { items?: readonly IAttentionItem[] } } | undefined;
    if (marker?.pending === true) stamp(marker.attention);
}

/** The envelope fields `buildCallMeta` reads. */
export interface ICallMetaSource {
    result?: unknown;
    pending?: boolean;
    error?: string;
    code?: string;
    truncated?: boolean;
    totalLength?: number;
    shown?: number;
    total?: number;
}

export function buildCallMeta(
    source: ICallMetaSource,
    roles: readonly CallBlockRole[],
    attention: ICallAttention | undefined,
    scriptResult: IPendingScriptResult | undefined,
): IMcpToolResultMeta {
    const meta: IMcpToolResultMeta = { [PERSEPHONE_CALL_BLOCKS_META_KEY]: [...roles] };
    if (source.pending) meta[PERSEPHONE_CALL_PENDING_META_KEY] = { kind: "dialog" };
    else if (scriptResult) {
        meta[PERSEPHONE_CALL_PENDING_META_KEY] = { kind: "script", reason: scriptResult.pendingReason, runId: scriptResult.runId };
    }
    const scriptItems = scriptResult?.pendingReason === "dialog" && typeof scriptResult.attention?.text === "string"
        ? scriptResult.attention.items ?? []
        : [];
    const attentionItems = attention && attention.text !== scriptResult?.attention?.text ? attention.items ?? [] : [];
    const items = [...attentionItems, ...scriptItems];
    if (items.length) meta[PERSEPHONE_CALL_ATTENTION_META_KEY] = items.map((item) => ({ ...item }));
    if (source.truncated) {
        meta[PERSEPHONE_CALL_TRUNCATED_META_KEY] = typeof source.shown === "number" && typeof source.total === "number"
            ? { shown: source.shown, total: source.total, unit: "items" }
            : {
                unit: "chars",
                ...(typeof source.result === "string" ? { shown: source.result.length } : {}),
                ...(typeof source.totalLength === "number" ? { total: source.totalLength } : {}),
            };
    }
    if (!source.pending && source.error !== undefined && typeof source.code === "string" && source.code.trim()) {
        meta[PERSEPHONE_CALL_ERROR_META_KEY] = { code: source.code };
    }
    if (!source.pending && source.error === undefined && !scriptResult) {
        meta[PERSEPHONE_CALL_RESULT_TYPE_META_KEY] = typeof source.result === "string" ? "string" : "json";
    }
    return meta;
}
