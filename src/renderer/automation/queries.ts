import { AUTOMATION_POLL_INTERVAL_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";
import { cdpExceptionMessage, type CdpSession } from "./CdpSession";
import { VISIBLE_FN } from "./page-scripts";
import { COMPOSED_TREE_SOURCE } from "./composed-tree";
import { callOnRef, GoneRefError, parseRef } from "./ref";
import { FRAME_STEP_PATTERN, refSelectorSuffix } from "../../shared/locator-grammar";
import { evaluateScoped } from "./selector-execution";
import { frameHint } from "./frame-scope";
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
    const request = { expression: code, returnByValue: false, awaitPromise: true };
    let evaluated = await cdp.send("Runtime.evaluate", request);
    if (evaluated.exceptionDetails && await failsToCompileForAwait(cdp, code, evaluated.exceptionDetails)) {
        evaluated = await evaluateWithTopLevelAwait(cdp, request);
    }
    if (evaluated.exceptionDetails) throw new EvaluationError(stringErrorMessage(evaluated.exceptionDetails), evaluated.exceptionDetails.lineNumber);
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

/**
 * A string with top-level `await` does not compile, so nothing of it has run. `compileScript` proves it: a SyntaxError
 * that the code threw itself (JSON.parse, eval) compiles, and such a string is never run again.
 */
async function failsToCompileForAwait(cdp: CdpSession, code: string, details: { exception?: { className?: string } }): Promise<boolean> {
    if (details.exception?.className !== "SyntaxError" || !/\bawait\b/.test(code)) return false;
    // compileScript needs the Runtime domain; enabling an enabled one does nothing.
    await cdp.send("Runtime.enable");
    const compiled = await cdp.send("Runtime.compileScript", { expression: code, sourceURL: "", persistScript: false });
    return !!compiled.exceptionDetails;
}

/** The DevTools console's way to run a script. It does not await the last value, so that is done here. */
async function evaluateWithTopLevelAwait(cdp: CdpSession, request: { expression: string; returnByValue: boolean; awaitPromise: boolean }) {
    const evaluated = await cdp.send("Runtime.evaluate", { ...request, replMode: true });
    const objectId: string | undefined = evaluated.result?.objectId;
    if (evaluated.exceptionDetails || !objectId) return evaluated;
    try {
        return await cdp.send("Runtime.callFunctionOn", {
            objectId, functionDeclaration: "function() { return this; }", awaitPromise: true, returnByValue: false,
        });
    } finally {
        await cdp.send("Runtime.releaseObject", { objectId }).catch((): undefined => undefined);
    }
}

/** The page's message, with the way out for the two forms that a code string cannot have. */
function stringErrorMessage(details: Parameters<typeof cdpExceptionMessage>[0]): string {
    const message = cdpExceptionMessage(details, "Evaluation failed");
    if (message === "SyntaxError: Illegal return statement") {
        return `${message}. A code string is not a function body: end it with the value, or pass "async () => { …; return value; }".`;
    }
    if (message === "ReferenceError: await is not defined") {
        return `${message}. "await(" or "await [" was read as a name here: wrap the code in "async () => { … }".`;
    }
    return message;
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

type WaitState = "attached" | "detached" | "visible" | "hidden";

export type WaitMode =
    | { kind: "selector"; locator: ElementLocator; state?: WaitState }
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
        // A malformed ref is an error at once, not a condition that never comes true.
        if (mode.kind === "selector" && "ref" in mode.locator) parseRef(mode.locator.ref);
        while (true) {
            let satisfied = false;
            // Why the last poll could not ask the page; a failed poll never satisfies a condition.
            let unanswered: string | undefined;
            // Why a frame= step of the selector found no frame.
            let missing: string | undefined;
            try {
                if (mode.kind === "selector") {
                    ({ satisfied, missing } = await isInState(cdp, mode.locator, mode.state ?? "attached"));
                } else {
                    const contains = await cdp.evaluate(textPresentExpression(mode.text));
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
                    ? `${mode.state ?? "attached"} ${describeLocator(mode.locator)}`
                    : `${mode.kind === "text" ? "text" : "text to disappear"} ${JSON.stringify(mode.text)}`;
                const reason = unanswered ? ` The last check could not run: ${unanswered}` : "";
                const refHint = mode.kind === "selector" && "selector" in mode.locator ? refSelectorSuffix(mode.locator.selector) : "";
                const framed = missing ? ` ${missing}` : await notFoundHint(cdp, mode);
                throw new Error(`Timed out waiting for ${condition} after ${elapsed} ms (timeout ${timeout} ms)${refHint || "."}${reason}${framed}`);
            }
            await new Promise(resolve => setTimeout(resolve, Math.min(AUTOMATION_POLL_INTERVAL_MS, timeout - elapsed)));
        }
    }
}


function describeLocator(locator: ElementLocator): string {
    return "ref" in locator ? `ref ${JSON.stringify(locator.ref)}` : `selector ${JSON.stringify(locator.selector)}`;
}

/** For a selector without frame= that waited for an element: the page may hold it in a frame. */
async function notFoundHint(cdp: CdpSession, mode: WaitMode): Promise<string> {
    if (mode.kind !== "selector" || !("selector" in mode.locator) || FRAME_STEP_PATTERN.test(mode.locator.selector)) return "";
    return mode.state === "detached" || mode.state === "hidden" ? "" : frameHint(cdp);
}

/** Whether the element that the locator names is in the wanted state now. */
async function isInState(
    cdp: CdpSession, locator: ElementLocator, state: WaitState,
): Promise<{ satisfied: boolean; missing?: string }> {
    // Page code: `el` is the element or undefined.
    const answer = `${VISIBLE_FN}
        const attached = !!el && el.isConnected;
        const isVisible = attached && visible(el);
        const state = ${JSON.stringify(state)};
        return state === 'attached' ? attached : state === 'detached' ? !attached : state === 'visible' ? isVisible : !isVisible;`;
    if ("selector" in locator) {
        const { value, missing } = await evaluateScoped<boolean>(cdp, locator.selector,
            `(resolve) => { const el = selectTargets(resolve, 'first').selected[0]; ${answer} }`);
        return { satisfied: value, missing };
    }
    try {
        return { satisfied: await callOnRef(cdp, locator.ref, `function() { const el = this; ${answer} }`, true) as boolean };
    } catch (error: unknown) {
        if (error instanceof GoneRefError) return { satisfied: state === "detached" || state === "hidden" };
        throw error;
    }
}

/** null while the page has no body yet. `innerText` has no text of shadow roots, so those are read on their own. */
function textPresentExpression(text: string): string {
    return `(() => { ${COMPOSED_TREE_SOURCE}
        if (!document.body && document.readyState === "loading") return null;
        const wanted = ${JSON.stringify(text)};
        return !!document.body && (!!document.body.innerText?.includes(wanted) || shadowTexts(document.body).some(shown => shown.includes(wanted)));
    })()`;
}
