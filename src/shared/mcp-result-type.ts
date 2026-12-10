/**
 * Structured `_meta` of the MCP `call` tool result: key names, wire types and the one typed reader.
 * Main writes it (`src/main/mcp/tools/call-result-meta.ts`); the test runner reads it (`src/test-host/client.ts`).
 * Every key is optional; an app that predates a key simply omits it. Dependency-free on purpose.
 */

/** MCP result metadata key used to preserve the call result's original value type. */
export const PERSEPHONE_CALL_RESULT_TYPE_META_KEY = "persephone/resultType";
/** `ICallPending`: the call did not finish (a dialog is blocking, or a script run is still going). */
export const PERSEPHONE_CALL_PENDING_META_KEY = "persephone/pending";
/** `IAttentionItem[]`: dialogs, popup menus and native dialogs that need the user or the agent. */
export const PERSEPHONE_CALL_ATTENTION_META_KEY = "persephone/attention";
/** `ICallTruncated`: the result was cut to `maxLength`. */
export const PERSEPHONE_CALL_TRUNCATED_META_KEY = "persephone/truncated";
/** `CallBlockRole[]`: one role per `content` block, same order. Present on every result written by a structured-meta app. */
export const PERSEPHONE_CALL_BLOCKS_META_KEY = "persephone/blocks";
/** `{ code }`: the code of a coded error. */
export const PERSEPHONE_CALL_ERROR_META_KEY = "persephone/error";

export type CallResultType = "string" | "json";
export type CallBlockRole =
    | "pending" | "attention" | "events" | "body" | "image" | "marker"
    | "error" | "truncated" | "tip" | "warning" | "hint";

const CALL_BLOCK_ROLES: readonly string[] = [
    "pending", "attention", "events", "body", "image", "marker",
    "error", "truncated", "tip", "warning", "hint",
];

export interface IAttentionItem { windowIndex?: number; kind: "dialog" | "menu" | "native"; title?: string }
/** Attention text for the agent plus the structured items behind it; `items` is never rendered. */
export interface ICallAttention { text: string; items?: IAttentionItem[] }
export interface ICallPending { kind: "dialog" | "script"; reason?: "running" | "dialog"; runId?: string }
export interface ICallTruncated { shown: number; total: number; unit: "items" | "chars" }

/** Wire shape of `_meta`: every key optional. */
export interface ICallMetaWire {
    [PERSEPHONE_CALL_RESULT_TYPE_META_KEY]: CallResultType;
    [PERSEPHONE_CALL_PENDING_META_KEY]: ICallPending;
    [PERSEPHONE_CALL_ATTENTION_META_KEY]: IAttentionItem[];
    [PERSEPHONE_CALL_TRUNCATED_META_KEY]: Partial<ICallTruncated>;
    [PERSEPHONE_CALL_BLOCKS_META_KEY]: CallBlockRole[];
    [PERSEPHONE_CALL_ERROR_META_KEY]: { code: string };
}

export interface ICallMeta {
    /** True when the app wrote `persephone/blocks`; false means an older app, use the prose fallback. */
    readonly structured: boolean;
    readonly resultType?: CallResultType;
    readonly pending?: ICallPending;
    readonly attention: readonly IAttentionItem[];
    readonly truncated?: Partial<ICallTruncated>;
    readonly blocks?: readonly CallBlockRole[];
    readonly errorCode?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readAttentionItem(value: unknown): IAttentionItem | undefined {
    if (!isRecord(value)) return undefined;
    const { kind, windowIndex, title } = value;
    if (kind !== "dialog" && kind !== "menu" && kind !== "native") return undefined;
    return {
        kind,
        ...(typeof windowIndex === "number" && Number.isInteger(windowIndex) ? { windowIndex } : {}),
        ...(typeof title === "string" ? { title } : {}),
    };
}

function readPending(value: unknown): ICallPending | undefined {
    if (!isRecord(value) || (value.kind !== "dialog" && value.kind !== "script")) return undefined;
    const { reason, runId } = value;
    return {
        kind: value.kind,
        ...(reason === "running" || reason === "dialog" ? { reason } : {}),
        ...(typeof runId === "string" ? { runId } : {}),
    };
}

function readTruncated(value: unknown): Partial<ICallTruncated> | undefined {
    if (!isRecord(value) || (value.unit !== "items" && value.unit !== "chars")) return undefined;
    return {
        unit: value.unit,
        ...(typeof value.shown === "number" ? { shown: value.shown } : {}),
        ...(typeof value.total === "number" ? { total: value.total } : {}),
    };
}

/** Validates every field of a `call` result's `_meta`; a malformed or unknown value degrades to absent. */
export function readCallMeta(meta: unknown): ICallMeta {
    const record = isRecord(meta) ? meta : {};
    const rawBlocks = record[PERSEPHONE_CALL_BLOCKS_META_KEY];
    const blocks = Array.isArray(rawBlocks) && rawBlocks.every((role) => typeof role === "string" && CALL_BLOCK_ROLES.includes(role))
        ? rawBlocks as CallBlockRole[]
        : undefined;
    const resultType = record[PERSEPHONE_CALL_RESULT_TYPE_META_KEY];
    const rawAttention = record[PERSEPHONE_CALL_ATTENTION_META_KEY];
    const error = record[PERSEPHONE_CALL_ERROR_META_KEY];
    const pending = readPending(record[PERSEPHONE_CALL_PENDING_META_KEY]);
    const truncated = readTruncated(record[PERSEPHONE_CALL_TRUNCATED_META_KEY]);
    return {
        structured: blocks !== undefined,
        ...(resultType === "string" || resultType === "json" ? { resultType } : {}),
        ...(pending ? { pending } : {}),
        attention: Array.isArray(rawAttention)
            ? rawAttention.map(readAttentionItem).filter((item): item is IAttentionItem => item !== undefined)
            : [],
        ...(truncated ? { truncated } : {}),
        ...(blocks ? { blocks } : {}),
        ...(isRecord(error) && typeof error.code === "string" && error.code ? { errorCode: error.code } : {}),
    };
}
