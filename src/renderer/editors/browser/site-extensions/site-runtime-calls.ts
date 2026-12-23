import {
    SITE_EXTENSION_GLOBAL,
    SITE_RUNTIME_GLOBAL,
    SITE_RUNTIME_HOST_MEMBER,
    SITE_RUNTIME_PRIVATE_MEMBER,
} from "../../../../shared/site-runtime-contract";

/**
 * The one module that builds host-side expressions touching the page-side site-extension runtime. Pure string
 * builders: no state, no transport. Names come from `shared/site-runtime-contract.ts`.
 *
 * Message trimming differs per path on purpose (agent/board-facing text must not change): site actions cut to
 * ACTION_ERROR_MAX_LENGTH and the host trims again; board session calls cut to MODEL_CALL_ERROR_MAX_LENGTH and keep the
 * wire `code` in a page-built envelope; agent model calls (BrowserPageRemote) get an already-capped AiVision reply.
 */

// Tuning: page-side error message lengths.
export const ACTION_ERROR_MAX_LENGTH = 512;
export const MODEL_CALL_ERROR_MAX_LENGTH = 2000;
// Tuning: how long a call waits for the site script to publish its model (page still loading, script just injected).
const SITE_MODEL_WAIT_MS = 10_000;
const SITE_MODEL_POLL_MS = 50;

export interface SiteExtensionInjectionExpressionOptions {
    host: string;
    id: string;
    policyExpression: string;
    params: string;
    runtime: string;
    source: string;
}

export interface SiteExtensionInjectionExpression {
    expression: string;
    sourceStartLine: number;
}

export function temporarySiteExtensionPredicate(hostname: string, explicitPort?: number): string {
    const expectedPort = explicitPort === undefined
        ? "(current.protocol === \"https:\" ? 443 : 80)"
        : String(explicitPort);
    return `(() => { try { const current = new URL(location.href); const port = Number(current.port || (current.protocol === "https:" ? "443" : current.protocol === "http:" ? "80" : "0")); return (current.protocol === "http:" || current.protocol === "https:") && current.hostname.toLowerCase() === ${JSON.stringify(hostname)} && port === ${expectedPort}; } catch { return false; } })()`;
}

export function savedSiteExtensionPredicate(host: string): string {
    return `location.protocol === "https:" && location.hostname === ${JSON.stringify(host)}`;
}

/** Builds the common main-world expression after the host has approved a selected source. */
export function createInjectionExpression(options: SiteExtensionInjectionExpressionOptions): SiteExtensionInjectionExpression {
    const { host, id, policyExpression, params, runtime, source } = options;
    const prefix = `(() => {
    const host = ${JSON.stringify(host)};
    const params = ${params};
    const freezeParams = value => { if (value && typeof value === "object") { Object.values(value).forEach(freezeParams); Object.freeze(value); } return value; };
    freezeParams(params);
    if (!(${policyExpression})) return "host-mismatch";
    if (window.${SITE_EXTENSION_GLOBAL}) return "already-injected";
    Object.defineProperty(window, "${SITE_EXTENSION_GLOBAL}", {
        value: { id: ${JSON.stringify(id)}, host }, enumerable: false, configurable: true,
    });
${runtime}
    try {
`;
    const suffix = `
    } catch (error) {
        console.error("[site-extension] " + ${JSON.stringify(id)} + ":", error);
        let message = "Unknown page error";
        try { message = error && typeof error === "object" && typeof error.message === "string" ? error.message : String(error); }
        catch { /* retain the safe fallback */ }
        let stack = "";
        try { stack = error && typeof error === "object" && typeof error.stack === "string" ? error.stack : ""; }
        catch { /* retain the safe fallback */ }
        return "extension-error:" + JSON.stringify({ message, stack });
    }
    return "ok";
})()`;
    return { expression: prefix + source + suffix, sourceStartLine: prefix.split("\n").length };
}

export function createTeardownExpression(policyExpression: string, expectedId?: string): string {
    const documentGuard = expectedId === undefined ? "" : `if (window.${SITE_EXTENSION_GLOBAL}?.id !== ${JSON.stringify(expectedId)}) return "not-current";`;
    return `(() => {
    if (!(${policyExpression})) return "host-mismatch";
    ${documentGuard}
    window.${SITE_RUNTIME_GLOBAL}?.${SITE_RUNTIME_HOST_MEMBER.dispose}?.();
    delete window.${SITE_EXTENSION_GLOBAL};
    delete window.${SITE_RUNTIME_GLOBAL};
    return "ok";
})()`;
}

export function createExistingTeardownExpression(policyExpression: string): string {
    return `(() => {
    if (!(${policyExpression})) return "host-mismatch";
    if (!window.${SITE_EXTENSION_GLOBAL}) return "none";
    window.${SITE_RUNTIME_GLOBAL}?.${SITE_RUNTIME_HOST_MEMBER.dispose}?.();
    delete window.${SITE_EXTENSION_GLOBAL};
    delete window.${SITE_RUNTIME_GLOBAL};
    return "ok";
})()`;
}

export function createInvokeActionExpression(id: string): string {
    return `(async () => {
    try {
        const value = await window.${SITE_RUNTIME_GLOBAL}.${SITE_RUNTIME_HOST_MEMBER.invokeAction}(${JSON.stringify(id)});
        if (typeof value !== "string" || value.length > 2097152 || new TextEncoder().encode(value).byteLength > 2097152) throw new Error("Invalid action result size");
        return value;
    } catch (error) {
        let message = "Action handler failed";
        try { message = String(error && typeof error === "object" && "message" in error ? error.message : error).slice(0, ${ACTION_ERROR_MAX_LENGTH}); } catch { /* Use fallback. */ }
        throw new Error(message);
    }
})()`;
}

/** `response` is already JSON text. */
export function createResolveFetchExpression(response: string): string {
    return `window.${SITE_RUNTIME_GLOBAL}?.${SITE_RUNTIME_HOST_MEMBER.resolveFetch}(${response})`;
}

/** The page catches its own errors so their codes survive the executeJavaScript hop. */
export function createCallExposedExpression(method: string, args: unknown[]): string {
    const { hasModel, callExposed } = SITE_RUNTIME_PRIVATE_MEMBER;
    return `(async () => {
    const deadline = Date.now() + ${SITE_MODEL_WAIT_MS};
    let runtime = window.${SITE_RUNTIME_GLOBAL};
    while (!(runtime && runtime.${hasModel} && runtime.${hasModel}())) {
        if (Date.now() > deadline) return { ok: false, error: { code: "no-model", message: "The site script has not published a model on this page." } };
        await new Promise((resolve) => setTimeout(resolve, ${SITE_MODEL_POLL_MS}));
        runtime = window.${SITE_RUNTIME_GLOBAL};
    }
    try { return { ok: true, value: await runtime.${callExposed}(${JSON.stringify(method)}, ${JSON.stringify(args)}) }; }
    catch (error) {
        const code = error && typeof error.code === "string" ? error.code : "script-error";
        let message = "The site script method failed.";
        try { message = String(error && error.message !== undefined ? error.message : error).slice(0, ${MODEL_CALL_ERROR_MAX_LENGTH}); } catch { /* keep fallback */ }
        return { ok: false, error: { code, message } };
    }
})()`;
}

export function createLookupElementExpression(marker: string): string {
    const lookup = SITE_RUNTIME_PRIVATE_MEMBER.lookupElement;
    return `(() => {
    const runtime = window.${SITE_RUNTIME_GLOBAL};
    if (!runtime || typeof runtime.${lookup} !== "function") throw new Error("The site-extension ref registry is unavailable.");
    return runtime.${lookup}(${JSON.stringify(marker)});
})()`;
}

export interface RemoteHandleExpressionOptions {
    /** Name of the page global holding the AiVision remote. */
    remoteGlobal: string;
    /** The already-JSON-stringified refusal returned when the remote is missing. */
    missingRemoteError: string;
    webMcp: boolean;
    isMethodCall: boolean;
    routedRequest: unknown;
}

export function createRemoteHandleExpression(options: RemoteHandleExpressionOptions): string {
    const { remoteGlobal, missingRemoteError, webMcp, isMethodCall, routedRequest } = options;
    const { ownsRemote, beginInvocation, finishInvocation } = SITE_RUNTIME_PRIVATE_MEMBER;
    return `(async () => {
    const remote = window[${JSON.stringify(remoteGlobal)}];
    if (!remote) return JSON.stringify({ runtimeOwned: false, response: { ok: false, error: ${missingRemoteError} } });
    const runtime = window.${SITE_RUNTIME_GLOBAL};
    const runtimeOwned = !${webMcp} && !!runtime && typeof runtime.${ownsRemote} === "function" && runtime.${ownsRemote}(remote);
    const invocation = runtimeOwned && ${isMethodCall} ? runtime.${beginInvocation}() : undefined;
    try {
        const response = await remote.handle(JSON.parse(${JSON.stringify(JSON.stringify(routedRequest))}));
        const serialized = JSON.stringify({ runtimeOwned, response });
        if (invocation !== undefined) runtime.${finishInvocation}(invocation, true);
        return serialized;
    } catch (error) {
        if (invocation !== undefined) runtime.${finishInvocation}(invocation, false);
        throw error;
    }
})()`;
}
