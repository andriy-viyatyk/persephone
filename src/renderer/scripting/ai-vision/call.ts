import { AgentTipCollector } from "./agent-tip-collector";
import { unknownOptionsWarning } from "./call-options";
import { PageDialogScope } from "../../automation/page-dialog-scope";
import { ScriptContext } from "../ScriptContext";
import { DEFAULT_MAX_LENGTH, ICallRequest, ICallResult, resolveCall, SeenKinds } from "ai-vision";
import { AiRoot } from "./root";
import type { AiRootOptions, IAiCallContext, ICallDelivery } from "./root";
import { withAttentionAndEvents, withEvents } from "./attention";
import { payloadOf, pendingCalls, settleCall } from "./pending-calls";
import { classifyCall } from "../../../shared/ai-vision-call-policy";
import { DEFAULT_PENDING_AFTER_MS } from "../../../shared/automation-timeouts";
import { isPendingScriptResult, pendingScriptResult } from "../../../shared/ai-vision-script-result";
import { resolveHelpAlways } from "../../../shared/ai-vision-refused-help";
import { ModelReads } from "./model-reads";
import { stripIpcFraming } from "../../../shared/utils";

/** `runId` names the kept result; `_sourcePath` tells the request log which member a delivered result came from. */
type IRendererCallResult = ICallResult & { runId?: string; _sourcePath?: string };

const DELIVERED_KEYS = ["result", "error", "code", "truncated", "totalLength", "shown", "total", "warning"] as const;

/** The stored answer under the reader's path, without the old hint. */
function deliveredResult(path: string, delivery: ICallDelivery): IRendererCallResult {
    const stored = delivery.envelope as unknown as Record<string, unknown>;
    const kept = Object.fromEntries(DELIVERED_KEYS.filter((key) => key in stored).map((key) => [key, stored[key]]));
    return { path, ...kept, _sourcePath: delivery.sourcePath } as IRendererCallResult;
}

/** The answer with `text` added under its own warning, if it has one. */
function withWarning(result: IRendererCallResult, text: string | undefined): IRendererCallResult {
    return text ? { ...result, warning: result.warning ? `${result.warning}\n${text}` : text } : result;
}

/**
 * Renderer entry point for the `call` MCP tool: build the tree root inside a fresh script context
 * (the same lifecycle `script.execute` uses — wrappers are created per run and released after),
 * resolve the path, dispose.
 *
 * `seenKinds` is the per-MCP-session dedupe set; the main process owns it and passes the kinds it
 * has already shown, so the renderer stays stateless across calls.
 */
// app.call() and persephone.call() intentionally remain plain-value APIs without this envelope.
export async function aiCall(
    request: ICallRequest,
    seenKinds: SeenKinds = new Set(),
    eventCursor = 0,
    collectTips = false,
    pendingAfterMs = DEFAULT_PENDING_AFTER_MS,
    knownModelPages: ReadonlySet<string> = new Set(),
): Promise<ICallResult> {
    const tipCollector = collectTips ? new AgentTipCollector() : undefined;
    const context = new ScriptContext({ origin: "agent", consoleLogs: [] });
    const delivery: ICallDelivery = {};
    const pageDialogs = new PageDialogScope();
    const modelReads = new ModelReads(knownModelPages);
    // Agents only: scripts and boards reach `resolveAiCall` without it.
    const optionWarning = unknownOptionsWarning(request.path ?? "", request.args);
    // The context lives as long as the call, not as long as the request: a pending call still uses its wrappers.
    const run = async (): Promise<IRendererCallResult> => {
        try {
            const resolved = await resolveHelpAlways(request, seenKinds, (next, seen) => resolveAiCall(context, next, seen, {
                callContext: { eventCursor, tipCollector, pendingAfterMs, delivery, pageDialogs, modelReads },
            }));
            const answer = delivery.envelope && !resolved.error ? deliveredResult(request.path, delivery) : resolved;
            // An error that crossed Electron IPC reaches the agent in plain words.
            if (answer.error) answer.error = stripIpcFraming(answer.error);
            // A path the library refused called nothing, so nothing is said about its arguments.
            return resolved.reason ? answer : withWarning(answer, optionWarning);
        } finally {
            context.dispose();
        }
    };

    let result: IRendererCallResult;
    if (classifyCall(request.path ?? "").ownsPendingState) {
        const answer = await run();
        const marker = answer.result;
        // A dialog marker already carries every open dialog.
        result = isPendingScriptResult(marker) && marker.pendingReason === "dialog"
            ? withEvents(answer, eventCursor, modelReads)
            : withAttentionAndEvents(answer, eventCursor, modelReads);
    } else {
        const { raced, work } = await pendingCalls.race(
            () => settleCall(async () => ({ kind: "call", path: request.path, envelope: await run() })),
            pendingAfterMs,
            pageDialogs,
        );
        if (raced.kind === "settled") {
            const payload = payloadOf(raced.outcome) as { envelope: IRendererCallResult };
            result = withAttentionAndEvents(payload.envelope, eventCursor, modelReads);
        } else {
            const runId = pendingCalls.keep("call", work, { pageDialogs, modelReads });
            result = raced.kind === "dialog"
                ? withEvents(withWarning({ path: request.path, pending: true, attention: raced.attention, runId }, optionWarning), eventCursor, modelReads)
                : withAttentionAndEvents(withWarning({ path: request.path, result: pendingScriptResult(runId, "running", "call") }, optionWarning), eventCursor, modelReads);
        }
    }

    if (tipCollector) {
        const script = result.result as { isError?: boolean } | undefined;
        if (result.error || result.pending || isPendingScriptResult(result.result) || script?.isError) tipCollector.discard();
        else Object.assign(result, { _tipObservations: await tipCollector.finish() });
    }
    // Main remembers these for the session and takes the field off.
    if (modelReads.ids.length) Object.assign(result, { _modelReads: modelReads.ids });
    return result;
}

/** Resolve through an existing script context without changing its lifecycle. */
export function resolveAiCall(
    context: ScriptContext,
    request: ICallRequest,
    seenKinds?: SeenKinds,
    rootOptions?: AiRootOptions,
): Promise<ICallResult> {
    const timeoutMs = (request as ICallRequest & { timeoutMs?: number }).timeoutMs;
    const callContext: IAiCallContext = {
        ...rootOptions?.callContext,
        origin: context.origin,
        timeoutMs,
        maxLength: request.maxLength ?? DEFAULT_MAX_LENGTH,
        allowNavigation: (request as ICallRequest & { allowNavigation?: boolean }).allowNavigation === true,
    };
    return resolveCall(new AiRoot(context.app, {
        ...rootOptions,
        callContext,
    }), request, seenKinds);
}
