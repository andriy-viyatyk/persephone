import { AgentTipsRegistry, type AgentTipObservation } from "../agent-tips";
import { RENDERER_REQUEST_TIMEOUT_MESSAGE } from "../../ipc/renderer-rpc";
import { callRendererForMcp } from "../renderer-call";
import type { McpCallParams } from "../../../ipc/renderer-rpc";
import { toToolResult } from "../tool-results";
import { IMcpToolDef, IMcpToolResult, McpContentBlock, McpResponse, ToolArgs } from "../types";
import { IToolContext } from "./params";
import { openWindows } from "../../windows/open-windows";
import { MainAiRoot, WINDOW_MEMBER_NAMES } from "../ai-vision/main-root";
import type { McpServerStatus } from "../ai-vision/main-services";
import { formatPath, HintMode, ICallResult, parsePath, PathSegment, PathSyntaxError, resolveCall } from "ai-vision";
import { errMessage } from "../../../shared/utils";
import { findMainOwnedRoot } from "../../../shared/ai-vision-main-roots";
import { getNativeDialogAttention } from "../../windows/native-dialog-tracker";
import { capabilityRouter } from "../../capability/capability-router";
import { CAPABILITY_AGENT_BRIDGE_ALLOWANCE_MS } from "../../../shared/capability-limits";
import { classifyCall } from "../../../shared/ai-vision-call-policy";
import { cutScriptRunId, isPendingScriptResult, pendingScriptMarker } from "../../../shared/ai-vision-script-result";
import { isHelpOnlyPath, resolveHelpAlways } from "../../../shared/ai-vision-refused-help";
import { pendingAfterFor } from "../../../shared/automation-timeouts";
import type { CallBlockRole, ICallAttention } from "../../../shared/mcp-result-type";
import { buildCallMeta, fillWindowIndex, mergeAttention } from "./call-result-meta";

/**
 * `call` — one path into Persephone's live object model.
 *
 * Routing (design + the architecture sketch): the main process owns `windows`. A path
 * that starts with `windows` is resolved here against `MainAiRoot` — `windows`, `windows[1]`,
 * `windows[1].open()`, `windows.$help` — until it reaches something a window answers itself
 * (`windows[1].pages[0].content`); that remainder is forwarded to that window's renderer as
 * `pages[0].content`. A path without the prefix goes to the main/default window, exactly like
 * every other tool when `windowIndex` is omitted. An explicit `windowIndex` parameter still works;
 * a prefix in the path wins.
 *
 * One `McpServer` exists per MCP session, and this factory runs once per server, so the closure
 * below *is* the per-session hint-dedupe state.
 */

interface IRoute {
    /** Resolve locally against the main root. */
    local?: true;
    /** Forward this path to this window's renderer. */
    forward?: { path: string; windowIndex?: number };
    /** Parser error to use if the renderer cannot answer the forwarded request. */
    parseError?: string;
    error?: string;
}

/** Decide where a path is answered. Parse errors still go to the renderer when one is available. */
export function routeCallPath(path: string, explicitWindow: number | undefined): IRoute {
    let segments: PathSegment[];
    try {
        segments = parsePath(path);
    } catch (error) {
        const parseError = error instanceof PathSyntaxError ? error.message : errMessage(error);
        return { forward: { path, windowIndex: explicitWindow }, parseError };
    }
    const first = segments[0];
    if (!first || first.type !== "member") {
        return { forward: { path, windowIndex: explicitWindow } };
    }
    const root = findMainOwnedRoot(first.name);
    if (!root) return { forward: { path, windowIndex: explicitWindow } };
    if (root.routing === "local") return { local: true };
    // windows | windows.$help | windows.count | windows[i] | windows[i].$help | windows[i].<own member>
    const index = segments[1];
    if (!index || index.type !== "index") return { local: true };
    const third = segments[2];
    if (!third || third.type === "help" || third.type === "describe") return { local: true };
    if (typeof index.key !== "number") return { error: `windows[...] takes a window index (a number), got ${JSON.stringify(index.key)}.` };
    if (third.type === "member" || third.type === "call") {
        if (third.name === "main") {
            return { error: `\"main\" is process-wide and is only valid at the root; call path \"main\" (not \"${path}\").` };
        }
        // `pages` is the window's live collection when it is open; only a closed window answers
        // from persisted state (there is no renderer to ask).
        const isLivePages = third.name === "pages" && isWindowOpen(index.key);
        if (!isLivePages && WINDOW_MEMBER_NAMES.includes(third.name)) return { local: true };
    }
    return { forward: { path: formatPath(segments.slice(2)), windowIndex: index.key } };
}

function isWindowOpen(index: number): boolean {
    return !!openWindows.findWindowDataByIndex(index)?.window;
}

/**
 * A forwarded response talks in renderer-relative paths (`pages[2]`, `page.editor`,
 * `Details: call with path "pages.$help"`). Re-add the `windows[i].` prefix wherever a line or a
 * quoted path starts with the renderer's resolved path, so the agent sees the paths it typed.
 */
function prefixHintPaths(text: string, relativeRoot: string, prefix: string): string {
    // `windows[i]` alone is answered locally, so a forwarded path always has at least one segment.
    if (!relativeRoot) return text;
    return text.split("\n").map(line => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith(relativeRoot)) return line.replace(relativeRoot, prefix + relativeRoot);
        if (trimmed.startsWith("pages[")) return line.replace("pages[", prefix + "pages[");
        return line
            .replace(`path "${relativeRoot}`, `path "${prefix}${relativeRoot}`)
            .replace('path "pages[', `path "${prefix}pages[`);
    }).join("\n");
}

/** `pages["` with its quote: the quoted text of a web page's dialog has `\"` there, so it is not rewritten. */
const ATTENTION_PATH_STARTS = ["dialogs[", "menus[", 'pages["'] as const;

/** Attention paths use renderer roots, so restore the path spelling the agent sent. */
function prefixAttentionPaths(text: string, prefix: string): string {
    for (const start of ATTENTION_PATH_STARTS) {
        text = text.replaceAll(start, `${prefix}${start}`);
    }
    return text;
}

/**
 * A remote `.app` call (a board's or a web page's own AiVision model) is timed by the renderer's
 * four-level policy: per-call `timeoutMs`, the member's declared `timeoutMs`, `boards.callTimeoutMs`,
 * then 30 s. The bridge must outlast that policy or its own 30 s default cuts a slower call short
 * with "Request timeout". Main sees only the per-call value, so without one the bridge allows
 * 125 s — enough for a declared wait such as a board's `waitForTurn()` (at most 115 s).
 */
export function remoteAppBridgeTimeout(path: string, perCallTimeoutMs: unknown): number | undefined {
    if (!/(^|\.)editor\.app(?=$|[.[(])/.test(path.trim())) return undefined;
    const requested = typeof perCallTimeoutMs === "number" && Number.isFinite(perCallTimeoutMs) && perCallTimeoutMs > 0
        ? perCallTimeoutMs
        : 120_000;
    return requested + 5_000;
}

/** Inspect agent-visible declarations only; the renderer resolves the provider when it invokes. */
export function capabilityAgentBridgeTimeout(path: string, hasArgs: boolean): number | undefined {
    let segments: PathSegment[];
    try { segments = parsePath(path); }
    catch { return undefined; }

    if (segments[0]?.type !== "member" || segments[0].name !== "capabilities"
        || segments[1]?.type !== "index" || typeof segments[1].key !== "string") return undefined;
    const capabilityId = segments[1].key;

    let methodSegment: PathSegment | undefined;
    let pinnedProvider: string | undefined;
    if (segments.length === 3 && (segments[2].type === "member" || segments[2].type === "call")) {
        methodSegment = segments[2];
    } else if (segments.length === 5
        && segments[2]?.type === "member" && segments[2].name === "providers"
        && segments[3]?.type === "index" && typeof segments[3].key === "string"
        && (segments[4]?.type === "member" || segments[4]?.type === "call")) {
        pinnedProvider = segments[3].key;
        methodSegment = segments[4];
    }
    if (!methodSegment || methodSegment.type !== "member" && methodSegment.type !== "call") return undefined;
    if (methodSegment.type === "member" && !hasArgs) return undefined;
    const methodName = methodSegment.name;
    if (methodName === "$help" || methodName === "$describe" || methodName === "providers" || methodName === "list" || methodName === "handlers") return undefined;

    const candidates = capabilityRouter.providers({ kind: "agent" }, capabilityId)
        .filter((candidate) => !pinnedProvider || candidate.provider === pinnedProvider || candidate.name === pinnedProvider)
        .map((candidate) => candidate.methods[methodName])
        .filter((method) => method?.agent);
    if (!candidates.length) return undefined;
    return Math.max(...candidates.map((method) => method.timeoutMs)) + CAPABILITY_AGENT_BRIDGE_ALLOWANCE_MS;
}

/** Event text is renderer-relative until a forwarded response is returned to the caller. */
function prefixEventPaths(text: string, prefix: string): string {
    return text.replaceAll("pages[", `${prefix}pages[`);
}

/**
 * Takes the renderer's session bookkeeping off an answer: remembers the page models that the call read, and returns
 * the event cursor (past the newest event, also past those left out for this session).
 */
function takeSessionState(envelope: ICallEnvelope | undefined, knownModelPages: Set<string>): number | undefined {
    if (!envelope) return undefined;
    const cursor = envelope._eventCursor ?? envelope.events?.cursor;
    for (const pageId of envelope._modelReads ?? []) knownModelPages.add(pageId);
    delete envelope._eventCursor;
    delete envelope._modelReads;
    return cursor;
}

export function callTools(ctx: IToolContext, tips: AgentTipsRegistry, mcpStatus: McpServerStatus): IMcpToolDef[] {
    const { z, windowIndex } = ctx;
    const seenKinds = new Set<string>();
    const eventCursors = new Map<number, number>();
    // Page ids are unique across windows, so one set serves all of them, also after a page moved.
    const knownModelPages = new Set<string>();
    const mainRoot = new MainAiRoot(mcpStatus, path => { if (path === "agents/site-extensions") tips.markGuideRead(); });

    return [
        {
            name: "call",
            description: [
                "Read or act on Persephone's live object model by PATH (a developer notepad: tabbed pages, editors, scripting). Call with no path first: it returns the overview.",
                "",
                "  (no path)                               → overview of the top-level areas",
                "  path: \"page.content\"                    → read a value",
                "  path: \"pages[0].content\", value: \"...\" → assign a value",
                "  path: \"pages.showPage\", args: [\"<id>\"]  → call a method",
                "  path: \"ui.alerts.list\", args: []        → call a method that takes no arguments",
                "  path: \"pages[0].$help\"                  → long-form help; on a member path, that member's details",
                "  path: \"windows[1].page.content\"         → another window; without the windows[i]. prefix a path targets the main window",
                "",
                "Paths use the scripting API's names. Method arguments go in `args`, assignments in `value`; the path holds only short literals like pages[2] or pages[\"id\"].",
                "To CALL a method pass `args`, even `args: []`. A method path without `args` only describes the method (parentheses in the path, e.g. \"boards.list()\", also call it).",
                "A slow or dialog-blocked call answers pending with a runId: read it with script.result(runId), do not repeat the call.",
                "An unknown member returns the valid member list. `main` is process-wide: use root path \"main\", never windows[i].main.",
                "Each result carries a hint listing what is under the node. A kind's member list is sent once per session; a call with NO path resets that memory, so do one after losing earlier hints (e.g. a context compaction).",
                "Tips may appear as separate, non-blocking suggestions; they are not commands.",
            ].join("\n"),
            schema: {
                path: z.string().optional().describe("Dotted path into the object model; omit for the overview."),
                args: z.array(z.unknown()).optional().describe("Method arguments (JSON array); use it for any non-trivial value, such as strings with quotes or newlines."),
                value: z.unknown().optional().describe("Value to assign to the property the path ends in. Not with args."),
                hints: z.enum(["auto", "always", "never"]).optional().describe("auto (default): each kind's member list once per session, live children always; always: repeat member lists; never: no hints."),
                maxLength: z.number().int().min(1).optional().describe("Cap for string or structured results (default 20000); a cut result carries totalLength or shown/total. Images are returned whole."),
                timeoutMs: z.number().int().positive().optional().describe("Wait for a call under pages[i].editor.app (a board's or web page's own model); default 30000. No effect elsewhere."),
                allowNavigation: z.boolean().optional().describe("For a method call under pages[i].editor.app: return { navigated: true } if the page loses its document during the call."),
                windowIndex,
            },
            handler: async (args: ToolArgs): Promise<IMcpToolResult> => {
                const { windowIndex: targetWindow, ...params } = args as { windowIndex?: number } & Record<string, unknown>;
                const path = typeof params.path === "string" ? params.path : "";
                // A root call is an agent orienting itself — at the start of a session, or after
                // losing the earlier hints. The MCP session (and this set with it) outlives any
                // client-side context rewrite such as a compaction, so without this reset an agent
                // that has forgotten a kind's members would never be sent them again.
                if (path.trim() === "") seenKinds.clear();
                const route = routeCallPath(path, targetWindow);

                let response: McpResponse;
                let resultPrefix = "";
                let ownsPendingState = false;
                if (route.error) {
                    const result: ICallResult = { path, error: route.error };
                    response = { result };
                } else if (route.local) {
                    // A refused help request is resolved twice; the hint of the dropped answer was not sent.
                    const seen = () => isHelpOnlyPath(path) ? new Set(seenKinds) : seenKinds;
                    const result = await resolveHelpAlways({
                        path,
                        args: Array.isArray(params.args) ? params.args as unknown[] : undefined,
                        hints: params.hints as HintMode | undefined,
                        maxLength: typeof params.maxLength === "number" ? params.maxLength : undefined,
                        ...("value" in params ? { value: params.value } : {}),
                    }, (request) => resolveCall(mainRoot, request, seen()));
                    response = { result };
                } else {
                    const forward = route.forward!;
                    const targetWindowData = forward.windowIndex !== undefined
                        ? openWindows.findWindowDataByIndex(forward.windowIndex)
                        : openWindows.allWindowData().find(windowData => !windowData.boardRoot && windowData.window);
                    const targetWindowIndex = targetWindowData?.index;
                    const eventCursor = targetWindowIndex === undefined
                        ? 0
                        : eventCursors.get(targetWindowIndex) ?? 0;
                    const classified = classifyCall(forward.path, Array.isArray(params.args) ? params.args : undefined);
                    ownsPendingState = classified.ownsPendingState === true;
                    const bridgeTimeoutMs = capabilityAgentBridgeTimeout(forward.path, Array.isArray(params.args))
                        ?? remoteAppBridgeTimeout(forward.path, params.timeoutMs)
                        ?? classified.bridgeTimeoutMs;
                    response = await callRendererForMcp(
                        { ...params, path: forward.path, seenKinds: [...seenKinds], eventCursor, collectAgentTips: true,
                            knownModelPages: [...knownModelPages],
                            pendingAtMs: Date.now() + pendingAfterFor(bridgeTimeoutMs) } as McpCallParams,
                        forward.windowIndex,
                        bridgeTimeoutMs,
                    );
                    // Before any branch passes the answer on: these fields never reach the agent.
                    const returnedCursor = takeSessionState(response.result as ICallEnvelope | undefined, knownModelPages);
                    if (route.parseError && response.error) {
                        response = { result: { path, error: `Invalid path: ${route.parseError}` } };
                    }
                    const targetBrowserWindow = targetWindowData?.window?.window;
                    const nativeAttention = await getNativeDialogAttention(
                        targetBrowserWindow,
                        targetWindowData?.index,
                    );
                    if (response.error?.message === RENDERER_REQUEST_TIMEOUT_MESSAGE && nativeAttention) {
                        response = { result: { path, pending: true, attention: nativeAttention } };
                    } else {
                        const result = response.result as ICallResult | undefined;
                        if (targetWindowIndex !== undefined
                            && typeof returnedCursor === "number"
                            && Number.isFinite(returnedCursor)
                            && returnedCursor >= 0) {
                            eventCursors.set(targetWindowIndex, returnedCursor);
                        }
                        if (result && nativeAttention) {
                            const attention = mergeAttention(result.attention, nativeAttention);
                            const marker = result.result;
                            if (isPendingScriptResult(marker) && marker.subject === "call") {
                                // Blocked by a native dialog: the same answer form as a renderer dialog.
                                response.result = { path: result.path, pending: true, runId: marker.runId, attention,
                                    ...(result.warning ? { warning: result.warning } : {}),
                                    ...(result.events ? { events: result.events } : {}) };
                            } else result.attention = attention;
                        }
                    }
                    fillWindowIndex(response.result as ICallEnvelope | undefined, targetWindowIndex);
                    // Report paths in the agent's own terms — with the windows[i]. prefix it typed.
                    const envelope = response.result as ICallResult | undefined;
                    // Follows the routed window, so the printed script.result path also works for a `windowIndex` caller.
                    if (forward.windowIndex !== undefined) {
                        resultPrefix = `windows[${forward.windowIndex}].`;
                        const marker = envelope?.result;
                        if (envelope && isPendingScriptResult(marker) && marker.message) {
                            envelope.result = {
                                ...marker, message: marker.message.replace("script.result(", `${resultPrefix}script.result(`),
                            };
                        }
                    }
                    if (envelope && forward.path !== path) {
                        const prefix = path.slice(0, path.length - forward.path.length);
                        const relativeRoot = envelope.resolvedUpTo ?? forward.path;
                        envelope.path = path;
                        if (envelope.resolvedUpTo !== undefined) envelope.resolvedUpTo = prefix + envelope.resolvedUpTo;
                        if (envelope.hint) envelope.hint.text = prefixHintPaths(envelope.hint.text, relativeRoot, prefix);
                        if (envelope.attention) envelope.attention.text = prefixAttentionPaths(envelope.attention.text, prefix);
                        // The marker's attention gets the same rewrite, so `toCallResult` still sees one block.
                        const marker = envelope.result;
                        if (isPendingScriptResult(marker) && typeof marker.attention?.text === "string") {
                            envelope.result = { ...marker, attention: { ...marker.attention, text: prefixAttentionPaths(marker.attention.text, prefix) } };
                        }
                        if (envelope.events) envelope.events = {
                            ...envelope.events,
                            text: prefixEventPaths(envelope.events.text, prefix),
                        };
                    }
                }
                const envelope = response.result as ICallEnvelope | undefined;
                if (envelope) {
                    const observations = envelope._tipObservations;
                    delete envelope._tipObservations;
                    delete envelope._sourcePath;
                    const script = envelope.result as { isError?: boolean } | undefined;
                    if (!response.error && !envelope.error && !envelope.pending && !isPendingScriptResult(envelope.result) && !script?.isError && observations) {
                        envelope.tip = tips.observe(observations);
                    }
                }
                // Everything the hint has printed in full (the kind, its member list, shared member groups), so
                // it is sent once per session even when the renderer answered.
                const hint = (response.result as { hint?: { seen?: readonly string[] } } | undefined)?.hint;
                for (const key of hint?.seen ?? []) seenKinds.add(key);
                return toCallResult(response, resultPrefix, ownsPendingState);
            },
        },
    ];
}

interface ICallEnvelope {
    path: string;
    result?: unknown;
    pending?: boolean;
    attention?: ICallAttention;
    events?: { text: string; cursor: number; shown: number; unseen: number; dropped: boolean };
    truncated?: boolean;
    totalLength?: number;
    shown?: number;
    total?: number;
    warning?: string;
    error?: string;
    /** On error: the thrown error's own code, kept by the ai-vision resolver (1.4.0+). */
    code?: string;
    resolvedUpTo?: string;
    hint?: { kind: string; text: string };
    tip?: { id: string; text: string };
    _tipObservations?: AgentTipObservation[];
    runId?: string;
    _sourcePath?: string;
    _eventCursor?: number;
    _modelReads?: string[];
}

interface ICallImage {
    data: string;
    mimeType: string;
}

interface ICallImageResult {
    image: ICallImage;
    metadata: unknown;
}

function callImageResult(value: unknown): ICallImageResult | undefined {
    if (!value || typeof value !== "object") return undefined;
    const record = value as Record<string, unknown>;
    if (record.type === "image" && typeof record.data === "string" && typeof record.mimeType === "string") {
        const { data: _data, ...metadata } = record;
        return { image: { data: record.data, mimeType: record.mimeType }, metadata };
    }
    const image = record.image;
    if (!image || typeof image !== "object") return undefined;
    const imageRecord = image as Record<string, unknown>;
    if (typeof imageRecord.data !== "string" || typeof imageRecord.mimeType !== "string") return undefined;
    const { image: _image, ...metadata } = record;
    return {
        image: { data: imageRecord.data, mimeType: imageRecord.mimeType },
        metadata,
    };
}

/** What is missing: characters of a text, items of the value itself, or something deeper inside it. */
function truncationDetail({ result, shown, total, totalLength }: ICallEnvelope): string {
    if (typeof result === "string") {
        return totalLength === undefined ? "only the first part is shown" : `showing ${result.length} of ${totalLength} chars`;
    }
    if (shown !== undefined && total !== undefined && shown < total) return `showing ${shown} of ${total} items`;
    return "something inside is shortened";
}

/**
 * Two text blocks instead of one JSON dump: the value (or error) as JSON, then the hint as plain
 * text — a hint is prose for the agent to read, and escaping its newlines inside JSON makes it
 * markedly harder for small models to follow.
 */
function toCallResult(response: McpResponse, resultPrefix: string, ownsPendingState: boolean): IMcpToolResult {
    if (response.error) {
        if (response.error.message?.trim()) return toToolResult(response);
        return { content: [{ type: "text", text: "Error: MCP call failed without an error message." }], isError: true };
    }
    const envelope = response.result as ICallEnvelope | undefined;
    if (!envelope) return toToolResult(response);
    const { hint, attention, events, warning, tip, _tipObservations, ...rest } = envelope;
    const content: IMcpToolResult["content"] = [];
    const roles: CallBlockRole[] = [];
    const add = (role: CallBlockRole, block: McpContentBlock | string): void => { roles.push(role); content.push(typeof block === "string" ? { type: "text", text: block } : block); };
    // Only script.execute's own marker ({ pending: true, runId, pendingReason }, root.ts) means "still running";
    // any other value may carry a `pending` field of its own (e.g. a board model's previewStatus); see isPendingScriptResult.
    const scriptResult = isPendingScriptResult(rest.result) ? rest.result : undefined;
    const readPath = (runId: string): string => `${resultPrefix}script.result(${JSON.stringify(runId)})`;
    if (rest.pending) {
        const read = rest.runId ? ` Its result: ${readPath(rest.runId)}.` : "";
        add("pending", `Pending: the action is waiting on a dialog. Answer it, then re-read state.${read}`);
    }
    if (scriptResult) {
        const reason = scriptResult.pendingReason === "dialog" ? "a dialog"
            : scriptResult.subject === "call" ? "the call" : "script execution";
        add("pending", `Pending: ${reason} is still in progress. ${typeof scriptResult.message === "string" ? scriptResult.message : ""}`.trim());
        if (scriptResult.pendingReason === "dialog" && scriptResult.attention && typeof scriptResult.attention.text === "string") {
            add("attention", scriptResult.attention.text);
        }
        add("marker", JSON.stringify(pendingScriptMarker(scriptResult), null, 2));
    }
    if (attention && attention.text !== scriptResult?.attention?.text) add("attention", attention.text);
    // Delimited like the hint block: content blocks arrive concatenated in some clients, and an
    // event line ending in a path followed immediately by the result body reads as one path.
    if (events) add("events", `--- events ---\n${events.text}\n--- end events ---`);
    if (!rest.pending && rest.error !== undefined) {
        const where = rest.resolvedUpTo ? ` (resolved up to "${rest.resolvedUpTo}")` : "";
        const message = typeof rest.error === "string" && rest.error.trim() ? rest.error : "MCP call failed without an error message.";
        // A coded error reads `Error [<code>]: <message>` in every namespace; an uncoded one is unchanged.
        const code = typeof rest.code === "string" && rest.code.trim() ? ` [${rest.code}]` : "";
        add("error", `Error${code}: ${message}${where}`);
        if (rest.result !== undefined) add("body", JSON.stringify(rest.result, null, 2));
    } else if (!rest.pending && !scriptResult) {
        const imageResult = callImageResult(rest.result);
        if (imageResult) {
            add("body", JSON.stringify(imageResult.metadata, null, 2));
            add("image", { type: "image", data: imageResult.image.data, mimeType: imageResult.image.mimeType });
        } else {
            const body = typeof rest.result === "string" ? rest.result : JSON.stringify(rest.result ?? null, null, 2);
            add("body", body);
        }
        if (rest.truncated) {
            // Another call's value may hold runId and isError of its own: script advice only for script.execute / result.
            const runId = ownsPendingState ? cutScriptRunId(rest.result) : undefined;
            add("truncated", runId
                ? `[truncated: ${truncationDetail(rest)} — read the rest with ${readPath(runId)} and a larger maxLength; do not run the script again]`
                : `[truncated: ${truncationDetail(rest)} — raise maxLength or read a narrower path]`);
        }
    }
    if (tip) add("tip", `--- tip (${tip.id}) ---\n${tip.text}`);
    if (warning) add("warning", `Warning: ${warning}`);
    if (hint) add("hint", `--- hint (${hint.kind}) ---\n${hint.text}`);
    if (content.length === 0) add("body", "null");
    return { content, isError: !rest.pending && rest.error !== undefined, _meta: buildCallMeta(rest, roles, attention, scriptResult) };
}
