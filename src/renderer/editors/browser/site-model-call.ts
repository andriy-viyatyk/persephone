import { codedError } from "../../../shared/coded-error";
import { fromWireError } from "../../../shared/wire-error";
import { errMessage } from "../../../shared/utils";
import { ensureTargetReady } from "../../automation/page-events";
import { isAutomationContextLoss } from "../../automation/context-loss";
import type { BrowserEditor } from "./BrowserEditor";

// Tuning: how long a call waits for the site script to publish its model (page still loading, script just injected).
const SITE_MODEL_WAIT_MS = 10_000;
const SITE_MODEL_POLL_MS = 50;

/** The page catches its own errors so their codes survive the executeJavaScript hop. */
function callExpression(method: string, args: unknown[]): string {
    return `(async () => {
    const deadline = Date.now() + ${SITE_MODEL_WAIT_MS};
    let runtime = window.__persephoneSiteRuntime;
    while (!(runtime && runtime.__hasModel && runtime.__hasModel())) {
        if (Date.now() > deadline) return { ok: false, error: { code: "no-model", message: "The site script has not published a model on this page." } };
        await new Promise((resolve) => setTimeout(resolve, ${SITE_MODEL_POLL_MS}));
        runtime = window.__persephoneSiteRuntime;
    }
    try { return { ok: true, value: await runtime.__callExposed(${JSON.stringify(method)}, ${JSON.stringify(args)}) }; }
    catch (error) {
        const code = error && typeof error.code === "string" ? error.code : "script-error";
        let message = "The site script method failed.";
        try { message = String(error && error.message !== undefined ? error.message : error).slice(0, 2000); } catch { /* keep fallback */ }
        return { ok: false, error: { code, message } };
    }
})()`;
}

function mapExecuteError(error: unknown): Error {
    const message = errMessage(error);
    if (message.includes("could not be cloned")) {
        return codedError("result-not-cloneable", "The method returned a value that cannot be structured-cloned (functions, symbols, DOM nodes)");
    }
    if (isAutomationContextLoss(error) || /destroyed|navigated/i.test(message)) {
        return codedError("page-navigated", "The page navigated while the call was running");
    }
    return codedError("script-error", message);
}

/**
 * Calls a declared method of the site script's exposed model and returns the structured-clone value unchanged
 * (no shaping, no cap, no JSON). Not the agent path: BrowserPageRemote keeps its caps.
 */
export async function callSiteModelMethod(
    model: BrowserEditor, tabId: string, method: string, args: unknown[], signal: AbortSignal,
): Promise<unknown> {
    signal.throwIfAborted();
    await ensureTargetReady(model.target, tabId);
    const webview = model.webview.get(tabId);
    if (!webview) throw codedError("page-navigated", "The session page is not available");
    const aborted = new Promise<never>((_, reject) => {
        const fail = (): void => reject(signal.reason instanceof Error ? signal.reason : codedError("cancelled", "The call was cancelled"));
        if (signal.aborted) fail(); else signal.addEventListener("abort", fail, { once: true });
    });
    const reply: unknown = await Promise.race([
        (webview.executeJavaScript(callExpression(method, args)) as Promise<unknown>).catch((error: unknown) => { throw mapExecuteError(error); }),
        aborted,
    ]);
    const envelope = reply as { ok?: unknown; value?: unknown; error?: unknown } | null;
    if (!envelope || typeof envelope !== "object") throw codedError("script-error", "The page returned an invalid reply");
    if (envelope.ok === true) return envelope.value;
    if (envelope.ok === false) throw fromWireError(envelope.error);
    throw codedError("script-error", "The page returned an invalid reply");
}
