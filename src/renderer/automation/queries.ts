import { AUTOMATION_POLL_INTERVAL_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";
import { cdpExceptionMessage, type CdpSession } from "./CdpSession";
import { VISIBLE_FN } from "./page-scripts";
import { evaluateWithCandidates } from "./selector-execution";
import type { IAutomationTarget } from "./types";
import { runOnLocator, type ElementLocator } from "./locator";
import { isTransientLocatorError, transientLocatorReason } from "./context-loss";
import { isJsonValue } from "./json-value";
import type { JsonValue } from "./json-value";


export type { JsonValue } from "./json-value";
export type EvaluateFunction = (...args: never[]) => unknown;

export class EvaluationError extends Error {
    constructor(message: string, readonly exceptionLineNumber?: number) {
        super(message);
        this.name = "EvaluationError";
    }
}
export async function evaluateInTarget(
    target: IAutomationTarget,
    code: string | EvaluateFunction,
    optionsOrTabId: string | { tabId?: string; args?: JsonValue[] } = {},
): Promise<unknown> {
    const options = typeof optionsOrTabId === "string" ? { tabId: optionsOrTabId } : optionsOrTabId;
    const cdp = target.cdp(options.tabId);
    const args = options.args ?? [];
    if (!Array.isArray(args) || !args.every(value => isJsonValue(value))) throw new Error("evaluate args must contain only JSON-safe values.");
    if (typeof code === "string") return evaluateStringCode(cdp, code, args, options.args !== undefined);
    const declaration = code.toString();
    const global = await cdp.send("Runtime.evaluate", { expression: "globalThis", returnByValue: false }, undefined);
    const objectId = global.result?.objectId;
    if (!objectId) throw new Error("Could not resolve globalThis for evaluate().");
    try {
        const result = await cdp.send("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration: declaration,
            arguments: args.map(value => ({ value })),
            awaitPromise: true,
            returnByValue: true,
        }, undefined);
        if (result.exceptionDetails) throw new EvaluationError(cdpExceptionMessage(result.exceptionDetails, "Evaluation failed"), result.exceptionDetails.lineNumber);
        return result.result?.value;
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId }, undefined).catch((): undefined => undefined);
    }
}

/**
 * Evaluate a code string once and let the page say what it is: a function result is invoked
 * with `args` (Playwright semantics for `"(a, b) => a + b"`), anything else is the answer.
 * Guessing from the text cannot work — an IIFE `(() => {…})()` starts exactly like an arrow.
 */
async function evaluateStringCode(
    cdp: CdpSession, code: string, args: JsonValue[], argsGiven: boolean,
): Promise<unknown> {
    const evaluated = await cdp.send("Runtime.evaluate", { expression: code, returnByValue: false, awaitPromise: true });
    if (evaluated.exceptionDetails) throw new EvaluationError(cdpExceptionMessage(evaluated.exceptionDetails, "Evaluation failed"), evaluated.exceptionDetails.lineNumber);
    const remote = evaluated.result ?? {};
    const objectId: string | undefined = remote.objectId;
    try {
        if (remote.type === "function" && objectId) {
            const called = await cdp.send("Runtime.callFunctionOn", {
                objectId,
                functionDeclaration: "function(...args) { return this(...args); }",
                arguments: args.map(value => ({ value })),
                awaitPromise: true,
                returnByValue: true,
            });
            if (called.exceptionDetails) throw new EvaluationError(cdpExceptionMessage(called.exceptionDetails, "Evaluation failed"), called.exceptionDetails.lineNumber);
            return called.result?.value;
        }
        if (argsGiven) throw new Error("evaluate args require the code to evaluate to a function, e.g. \"(a, b) => a + b\".");
        if (!objectId) return remote.value;
        const serialized = await cdp.send("Runtime.callFunctionOn", {
            objectId, functionDeclaration: "function() { return this; }", returnByValue: true,
        });
        return serialized.result?.value;
    } finally {
        if (objectId) await cdp.send("Runtime.releaseObject", { objectId }).catch((): undefined => undefined);
    }
}

/** Read an element's text using a selector or a host-local accessibility ref. */
export async function getElementText(
    target: IAutomationTarget,
    locator: ElementLocator,
    tabId?: string,
): Promise<string | null> {
    return runOnLocator<string | null>(target.cdp(tabId), locator, "first", undefined, "return this.textContent ?? null;", { missing: { value: null } });
}

/** Read an element's value using a selector or a host-local accessibility ref. */
export async function getElementValue(
    target: IAutomationTarget,
    locator: ElementLocator,
    tabId?: string,
): Promise<string | null> {
    return runOnLocator<string | null>(target.cdp(tabId), locator, "first", undefined, "return this.value ?? null;", { missing: { value: null } });
}

/** Read an element attribute using a selector or a host-local accessibility ref. */
export async function getElementAttribute(
    target: IAutomationTarget,
    locator: ElementLocator,
    attribute: string,
    tabId?: string,
): Promise<string | null> {
    return runOnLocator<string | null>(target.cdp(tabId), locator, "first", undefined, `return this.getAttribute(${JSON.stringify(attribute)}) ?? null;`, { missing: { value: null } });
}

/** Read an element's inner HTML using a selector or a host-local accessibility ref. */
export async function getElementHtml(
    target: IAutomationTarget,
    locator: ElementLocator,
    tabId?: string,
): Promise<string | null> {
    return runOnLocator<string | null>(target.cdp(tabId), locator, "first", undefined, "return this.innerHTML ?? null;", { missing: { value: null } });
}

/** Check whether a selector or host-local accessibility ref identifies an element. */
export async function elementExists(
    target: IAutomationTarget,
    locator: ElementLocator,
    tabId?: string,
): Promise<boolean> {
    return runOnLocator<boolean>(target.cdp(tabId), locator, "first", undefined, "return true;", { missing: { value: false } });
}

export type WaitMode =
    | { kind: "selector"; selector: string; state?: "attached" | "detached" | "visible" | "hidden" }
    | { kind: "text"; text: string }
    | { kind: "textGone"; text: string }
    | { kind: "time"; seconds: number };

export interface WaitForOptions {
    mode: WaitMode;
    timeout?: number;
    tabId?: string;
}

/** Wait using one of the browser_wait_for modes, without wrapping the result in an MCP response. */
export async function waitFor(target: IAutomationTarget, options: WaitForOptions): Promise<void> {
    const timeout = clampAutomationTimeout("wait", options.timeout ?? AUTOMATION_TIMEOUTS.wait.defaultMs);
    const { mode } = options;
    if (mode.kind === "time") {
        await new Promise(resolve => setTimeout(resolve, Math.round(mode.seconds * 1000)));
    } else {
        const started = Date.now();
        const cdp = target.cdp(options.tabId);
        while (true) {
            let satisfied = false;
            // Why the last poll could not ask the page; a failed poll never satisfies a condition.
            let unanswered: string | undefined;
            try {
                if (mode.kind === "selector") {
                    const state = mode.state ?? "attached";
                    satisfied = await evaluateWithCandidates(cdp, mode.selector, `(resolve) => {
                        const el = selectTargets(resolve, 'first').selected[0];
                        const attached = !!el;
                        ${VISIBLE_FN}
                        const isVisible = !!el && visible(el);
                        return ${JSON.stringify(state)} === 'attached' ? attached
                            : ${JSON.stringify(state)} === 'detached' ? !attached
                            : ${JSON.stringify(state)} === 'visible' ? isVisible : !isVisible;
                    }`);
                } else {
                    const contains = await cdp.evaluate(`!document.body && document.readyState === "loading" ? null : !!document.body?.innerText?.includes(${JSON.stringify(mode.text)})`);
                    if (contains === null) unanswered = "The page is navigating.";
                    else satisfied = mode.kind === "text" ? contains : !contains;
                }
            } catch (error: unknown) {
                if (!isTransientLocatorError(error)) throw error;
                unanswered = transientLocatorReason(error);
            }
            if (satisfied) return;
            const elapsed = Date.now() - started;
            if (elapsed >= timeout) {
                const condition = mode.kind === "selector"
                    ? `${mode.state ?? "attached"} selector ${JSON.stringify(mode.selector)}`
                    : `${mode.kind === "text" ? "text" : "text to disappear"} ${JSON.stringify(mode.text)}`;
                const reason = unanswered ? ` The last check could not run: ${unanswered}` : "";
                throw new Error(`Timed out waiting for ${condition} after ${elapsed} ms (timeout ${timeout} ms).${reason}`);
            }
            await new Promise(resolve => setTimeout(resolve, Math.min(AUTOMATION_POLL_INTERVAL_MS, timeout - elapsed)));
        }
    }
}

