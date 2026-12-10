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
const requestHistory: McpRequestEntry[] = [];

export function logIncomingRequest(
    method: string,
    params: unknown,
    outcome: McpCallOutcome,
    durationMs: number,
): void {
    const kind = sensitiveKindOfPath(pathOf(params));
    const responseResult = "result" in outcome ? outcome.result : undefined;
    const projectedResult = responseResult && typeof responseResult === "object"
        ? Object.fromEntries(Object.entries(responseResult).filter(([key]) => key !== "_tipObservations"))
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
        result: result ?? null,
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
