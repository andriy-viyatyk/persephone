import { codedError } from "../../../shared/coded-error";
import type { McpCallParams } from "../../../ipc/renderer-rpc";
import { isPositiveIntegerTimeout } from "../../../shared/ai-vision-timeout";
import { classifyCall } from "../../../shared/ai-vision-call-policy";
import { DEFAULT_PENDING_AFTER_MS } from "../../../shared/automation-timeouts";
import { pages } from "../pages";
import type { HintMode } from "ai-vision";

/**
 * The `call` MCP command — one path into the live object model.
 * The main process peels `windows[i]` off the path before forwarding and passes the kinds whose
 * member lists this session has already seen, so hint dedupe survives the process boundary.
 */
export async function handleCall(params: McpCallParams, signal?: AbortSignal): Promise<unknown> {
    const startedAt = Date.now();
    const path = typeof params?.path === "string" ? params.path : "";
    const args = Array.isArray(params?.args) ? (params.args as unknown[]) : undefined;
    const hints = params?.hints as HintMode | undefined;
    const maxLength = typeof params?.maxLength === "number" ? params.maxLength : undefined;
    const timeoutMs = params?.timeoutMs === undefined ? undefined : params.timeoutMs;
    if (timeoutMs !== undefined && !isPositiveIntegerTimeout(timeoutMs)) {
        throw codedError("invalid-params", "timeoutMs must be a positive integer.");
    }
    if (params?.allowNavigation !== undefined && typeof params.allowNavigation !== "boolean") {
        throw codedError("invalid-params", "allowNavigation must be a boolean.");
    }
    const seenKinds = new Set(Array.isArray(params?.seenKinds) ? (params.seenKinds as string[]) : []);
    const eventCursor = typeof params?.eventCursor === "number"
        && Number.isFinite(params.eventCursor)
        && params.eventCursor >= 0
        ? params.eventCursor
        : 0;
    const request = { path, args, hints, maxLength, timeoutMs, allowNavigation: params?.allowNavigation === true, ...(params && "value" in params ? { value: params.value } : {}) };

    if (classifyCall(path, args).needsStartupRestore) {
        await pages.startupRestore.waitForSettled(signal, timeoutMs);
    }

    const { aiCall } = await import("../../scripting/ai-vision/call");
    // Main's clock started before the wait for a window, IPC, startup restore and the import.
    const pendingAt = typeof params?.pendingAtMs === "number" && Number.isFinite(params.pendingAtMs)
        ? params.pendingAtMs
        : startedAt + DEFAULT_PENDING_AFTER_MS;
    const knownModelPages = new Set(Array.isArray(params?.knownModelPages) ? params.knownModelPages : []);
    return aiCall(request, seenKinds, eventCursor, params?.collectAgentTips === true, Math.max(0, pendingAt - Date.now()),
        knownModelPages);
}

