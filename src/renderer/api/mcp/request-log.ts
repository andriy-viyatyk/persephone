import { pages } from "../pages";
import { LogViewEditor } from "../../editors/log-view";
import type { McpRequestEntry } from "../../editors/log-view/logTypes";
import {
    pathWithoutCallArguments,
    SENSITIVE_KIND_RULES,
    SENSITIVE_REQUEST_FAILURE,
    sensitiveKindOfPath,
    summarizeSensitive,
    type SensitiveMemberKind,
} from "../../../shared/ai-vision-call-policy";

type McpCallOutcome = { result: unknown } | { error: string };

const MAX_REQUEST_LOG_ENTRIES = 200;
/** What the renderer tells the main process beside an answer; the agent never gets it. */
const INTERNAL_RESULT_KEYS = new Set(["_tipObservations", "_sourcePath", "_modelReads", "_eventCursor", "seen"]);
const requestHistory: McpRequestEntry[] = [];

export function logIncomingRequest(
    method: string,
    params: unknown,
    outcome: McpCallOutcome,
    durationMs: number,
): void {
    const responseResult = "result" in outcome ? outcome.result : undefined;
    // A result delivered by script.result is still sensitive when the member it came from is.
    const sourcePath = (responseResult as { _sourcePath?: string } | undefined)?._sourcePath;
    const kind = sensitiveKindOfPath(pathOf(params)) ?? sensitiveKindOfPath(sourcePath);
    const projectedResult = responseResult && typeof responseResult === "object"
        ? Object.fromEntries(Object.entries(responseResult).filter(([key]) => !INTERNAL_RESULT_KEYS.has(key)))
        : responseResult;
    const result = kind && !SENSITIVE_KIND_RULES[kind].resultIsPublic
        ? summarizeSensitive(kind, "result", projectedResult)
        : kind ? withoutEchoedCallArguments(projectedResult) : projectedResult;
    const safeParams = sanitizeParams(params, kind);
    const safeError = "error" in outcome && kind ? SENSITIVE_REQUEST_FAILURE : "error" in outcome ? outcome.error : null;
    requestHistory.push({
        type: "output.mcp-request",
        id: crypto.randomUUID(),
        timestamp: Date.now(),
        direction: "incoming",
        method,
        params: safeParams,
        result: withoutImageData(result) ?? null,
        error: safeError,
        durationMs,
    });
    if (requestHistory.length > MAX_REQUEST_LOG_ENTRIES) {
        requestHistory.splice(0, requestHistory.length - MAX_REQUEST_LOG_ENTRIES);
    }

    const logPage = pages.query.findPage("mcp-server-log");
    const logEditor = logPage?.mainEditor;
    if (logEditor instanceof LogViewEditor) {
        logEditor.addEntry("output.mcp-request", requestHistory[requestHistory.length - 1]);
    }
}

function pathOf(params: unknown): string | undefined {
    if (!params || typeof params !== "object" || !("path" in params)) return undefined;
    return typeof params.path === "string" ? params.path : undefined;
}

/** A copy of `value` in which the data of every image block is its size. The input is not changed. */
function withoutImageData(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(withoutImageData);
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
    const { mimeType } = value as { mimeType?: unknown };
    const isImage = typeof mimeType === "string" && mimeType.startsWith("image/");
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
        isImage && key === "data" && typeof item === "string"
            ? `[image data: ${Math.round(item.length * 3 / 4 / 1024)} KB]`
            : withoutImageData(item),
    ]));
}

/** A public result of a sensitive call still echoes the request path; drop any inline call arguments from it. */
function withoutEchoedCallArguments(result: unknown): unknown {
    if (!result || typeof result !== "object" || !("path" in result) || typeof result.path !== "string") return result;
    return { ...result, path: pathWithoutCallArguments(result.path) };
}

function sanitizeParams(params: unknown, kind: SensitiveMemberKind | undefined): unknown {
    if (!params || typeof params !== "object" || !kind) return params;
    const result = { ...(params as Record<string, unknown>) };
    if ("args" in result) result.args = summarizeSensitive(kind, "arguments", result.args);
    if ("value" in result) result.value = summarizeSensitive(kind, "value", result.value);
    if (typeof result.path === "string") result.path = pathWithoutCallArguments(result.path);
    return result;
}

/** Show the MCP server request log page (creates if needed, backfills history). */
export async function showMcpRequestLog(): Promise<void> {
    const page = await pages.standalonePages.requireTextPage("mcp-server-log");
    const editor = page.mainEditor;
    if (!(editor instanceof LogViewEditor)) return;

    if (editor.entryCount === 0 && requestHistory.length > 0) {
        for (const entry of requestHistory) {
            editor.addEntry("output.mcp-request", entry);
        }
    }
}
