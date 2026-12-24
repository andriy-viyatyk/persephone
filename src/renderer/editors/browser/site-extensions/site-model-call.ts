import { PAGE_CRASHED_MESSAGE } from "../../../../shared/browser-page-globals";
import { codedError } from "../../../../shared/coded-error";
import { fromWireError } from "../../../../shared/wire-error";
import { errMessage } from "../../../../shared/utils";
import { ensureTargetReady } from "../../../automation/page-events";
import { isAutomationContextLoss } from "../../../automation/context-loss";
import type { BrowserEditor } from "../BrowserEditor";
import { createCallExposedExpression } from "./site-runtime-calls";

function mapExecuteError(error: unknown): Error {
    const message = errMessage(error);
    if (message.includes("could not be cloned")) {
        return codedError("result-not-cloneable", "The method returned a value that cannot be structured-cloned (functions, symbols, DOM nodes)");
    }
    if (isAutomationContextLoss(error)) {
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
    const crashed = (): Error => codedError("page-navigated", PAGE_CRASHED_MESSAGE);
    if (model.findTab(tabId)?.crashed) throw crashed();
    await ensureTargetReady(model.target, tabId);
    const webview = model.webview.get(tabId);
    if (!webview) throw codedError("page-navigated", "The session page is not available");
    const aborted = new Promise<never>((_, reject) => {
        const fail = (): void => reject(signal.reason instanceof Error ? signal.reason : codedError("cancelled", "The call was cancelled"));
        if (signal.aborted) fail(); else signal.addEventListener("abort", fail, { once: true });
    });
    // `executeJavaScript` stays pending on a crashed page.
    let stopWatching = (): void => {};
    const gone = new Promise<never>((_, reject) => {
        stopWatching = model.documentLeft.subscribe((left) => {
            if (left === tabId && model.findTab(tabId)?.crashed) reject(crashed());
        });
    });
    let reply: unknown;
    try {
        reply = await Promise.race([
            (webview.executeJavaScript(createCallExposedExpression(method, args)) as Promise<unknown>).catch((error: unknown) => { throw mapExecuteError(error); }),
            aborted,
            gone,
        ]);
    } finally {
        stopWatching();
    }
    const envelope = reply as { ok?: unknown; value?: unknown; error?: unknown } | null;
    if (!envelope || typeof envelope !== "object") throw codedError("script-error", "The page returned an invalid reply");
    if (envelope.ok === true) return envelope.value;
    if (envelope.ok === false) throw fromWireError(envelope.error);
    throw codedError("script-error", "The page returned an invalid reply");
}
