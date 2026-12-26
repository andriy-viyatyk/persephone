import { AgentTipCollector } from "./agent-tip-collector";
import { ScriptContext } from "../ScriptContext";
import { DEFAULT_MAX_LENGTH, ICallRequest, ICallResult, resolveCall, SeenKinds } from "ai-vision";
import { AiRoot } from "./root";
import type { AiRootOptions, IAiCallContext, ICallDelivery } from "./root";
import { withAttentionAndEvents, withEvents } from "./attention";
import { payloadOf, pendingCalls, settleCall } from "./pending-calls";
import { classifyCall } from "../../../shared/ai-vision-call-policy";
import { DEFAULT_PENDING_AFTER_MS } from "../../../shared/automation-timeouts";
import { isPendingScriptResult, pendingScriptResult } from "../../../shared/ai-vision-script-result";

/** `runId` names the kept result; `_sourcePath` tells the request log which member a delivered result came from. */
type IRendererCallResult = ICallResult & { runId?: string; _sourcePath?: string };

const DELIVERED_KEYS = ["result", "error", "code", "truncated", "totalLength", "shown", "total", "warning"] as const;

/** The stored answer under the reader's path, without the old hint. */
function deliveredResult(path: string, delivery: ICallDelivery): IRendererCallResult {
    const stored = delivery.envelope as unknown as Record<string, unknown>;
    const kept = Object.fromEntries(DELIVERED_KEYS.filter((key) => key in stored).map((key) => [key, stored[key]]));
    return { path, ...kept, _sourcePath: delivery.sourcePath } as IRendererCallResult;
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
    seenKinds?: SeenKinds,
    eventCursor = 0,
    collectTips = false,
    pendingAfterMs = DEFAULT_PENDING_AFTER_MS,
): Promise<ICallResult> {
    const tipCollector = collectTips ? new AgentTipCollector() : undefined;
    const context = new ScriptContext({ origin: "agent", consoleLogs: [] });
    const delivery: ICallDelivery = {};
    // The context lives as long as the call, not as long as the request: a pending call still uses its wrappers.
    const run = async (): Promise<IRendererCallResult> => {
        try {
            const resolved = await resolveAiCall(context, request, seenKinds, {
                callContext: { eventCursor, tipCollector, pendingAfterMs, delivery },
            });
            return delivery.envelope && !resolved.error ? deliveredResult(request.path, delivery) : resolved;
        } finally {
            context.dispose();
        }
    };

    let result: IRendererCallResult;
    if (classifyCall(request.path ?? "").ownsPendingState) {
        result = withAttentionAndEvents(await run(), eventCursor);
    } else {
        const { raced, work } = await pendingCalls.race(
            () => settleCall(async () => ({ kind: "call", path: request.path, envelope: await run() })),
            pendingAfterMs,
        );
        if (raced.kind === "settled") {
            const payload = payloadOf(raced.outcome) as { envelope: IRendererCallResult };
            result = withAttentionAndEvents(payload.envelope, eventCursor);
        } else {
            const runId = pendingCalls.keep("call", work);
            result = raced.kind === "dialog"
                ? withEvents({ path: request.path, pending: true, attention: raced.attention, runId } as IRendererCallResult, eventCursor)
                : withAttentionAndEvents({ path: request.path, result: pendingScriptResult(runId, "running", "call") }, eventCursor);
        }
    }

    if (tipCollector) {
        const script = result.result as { isError?: boolean } | undefined;
        if (result.error || result.pending || isPendingScriptResult(result.result) || script?.isError) tipCollector.discard();
        else Object.assign(result, { _tipObservations: await tipCollector.finish() });
    }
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
