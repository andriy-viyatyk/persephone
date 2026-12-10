import { AgentTipCollector } from "./agent-tip-collector";
import { ScriptContext } from "../ScriptContext";
import { DEFAULT_MAX_LENGTH, ICallRequest, ICallResult, resolveCall, SeenKinds } from "ai-vision";
import { AiRoot } from "./root";
import type { AiRootOptions, IAiCallContext } from "./root";
import { resolveWithAttention } from "./attention";
import { isPendingScriptResult } from "../../../shared/ai-vision-script-result";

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
): Promise<ICallResult> {
    const tipCollector = collectTips ? new AgentTipCollector() : undefined;
    const context = new ScriptContext({ origin: "agent", consoleLogs: [] });
    try {
        // script.execute owns a retained run registry and its dialog/running pending handles;
        // resolveWithAttention decorates it with events but skips the generic early dialog race.
        const result = await resolveWithAttention(
            request,
            () => resolveAiCall(context, request, seenKinds, { callContext: { eventCursor, tipCollector } }),
            eventCursor,
        );
        if (tipCollector) {
            const script = result.result as { isError?: boolean } | undefined;
            if (result.error || result.pending || isPendingScriptResult(result.result) || script?.isError) tipCollector.discard();
            else Object.assign(result, { _tipObservations: await tipCollector.finish() });
        }
        return result;
    } finally {
        context.dispose();
    }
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
        timeoutMs,
        maxLength: request.maxLength ?? DEFAULT_MAX_LENGTH,
        allowNavigation: (request as ICallRequest & { allowNavigation?: boolean }).allowNavigation === true,
    };
    return resolveCall(new AiRoot(context.app, {
        ...rootOptions,
        callContext,
    }), request, seenKinds);
}
