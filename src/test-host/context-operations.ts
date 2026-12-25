import path from "node:path";
import type { RunSession } from "./run-session.js";
import { errMessage } from "../shared/utils.js";
import { asHandle, createAppProxy, type CallOptions, type HandleMetadata } from "./app-proxy.js";
import { formatStep } from "./step-format.js";
import { openBrowser as openBrowserHelper, usePage as usePageHelper, type StorageStateInput, type UsePageOptions } from "./browser-helpers.js";
import { resultPreview, stepEventArguments, type TestLog } from "./test-log.js";
import { createExpect, safePreview } from "./expect.js";
import { runHostPoll } from "./poll.js";
import { createContextExpect, type Expect } from "./poll-expect.js";
import type { TestLifetime } from "./test-timeout.js";
import { scaleTimeout } from "./timeouts.js";
import { pathWithoutCallArguments, SENSITIVE_KIND_RULES, sensitiveKindOfPath, summarizeSensitive, type SensitiveMemberKind } from "../shared/ai-vision-call-policy.js";
import { copyCapturedDownload, type CapturedDownload, type DownloadAttachment } from "./captured-downloads.js";
import { EnvironmentStopError } from "./attention-policy.js";
import { AppExitedError } from "./app-exit.js";

export type { CallOptions } from "./app-proxy.js";

export interface WaitOptions extends CallOptions { message?: string; retryErrors?: boolean; }

export interface TestContext {
    app: object;
    root: object;
    openBrowser(url: string, options?: { profile?: string; incognito?: boolean; timeout?: number; storageState?: StorageStateInput }): Promise<object>;
    usePage(options: UsePageOptions): Promise<object>;
    /** The same stand-in, but `await` and async returns keep it instead of reading the node. */
    handle(node: unknown, metadata?: HandleMetadata): object;
    call(path?: string, args?: unknown, options?: CallOptions): Promise<unknown>;
    callText(path?: string, args?: unknown, options?: CallOptions): Promise<string>;
    /** Assign `value` to a writable call-tree property; the stand-in cannot express an assignment. */
    set(path: string, value: unknown, options?: { timeout?: number }): Promise<unknown>;
    waitFor(pathOrCallback: string | ((ctx: TestContext) => unknown | Promise<unknown>), predicate: (value: unknown) => boolean | Promise<boolean>, options?: WaitOptions): Promise<unknown>;
    expect: Expect;
    script(code: string): Promise<string>; restartApp(whileStopped?: () => void | Promise<void>): Promise<void>; launchSecondInstance(args?: string[]): Promise<number>;
    /** Resolve a path next to the test file, for fixtures the test ships with. */
    file(relative: string): string;
    /** Note a line in `tests.log` and the console, for context a later reader needs. */
    log(message: string): void;
    /** `stepOf(error)` names the step that threw `error`; `step` moves on while a test's own `finally` runs. */
    _state: { step: string; error?: string; stepOf(error: unknown): string; ownedPages: Set<string>; sessionPages: Set<string>; attachments: DownloadAttachment[]; pagesUnderTest(): ReadonlySet<string> };
}

export function createContext(session: RunSession, lifetime: TestLifetime, identity?: { file: string; test: string; profileDirectory?: string }): TestContext {
    const { timeouts, log, outputDirectory, launcher, testWindow } = session;
    const { attach } = session.configuration;
    const failedSteps = new WeakMap<object, string>();
    const state: TestContext["_state"] = {
        step: "starting",
        stepOf: (error) => (error !== null && typeof error === "object" ? failedSteps.get(error) : undefined) ?? state.step,
        /** Pages this test opened through `ctx.openBrowser`; with `--attach` cleanup closes only these. */
        ownedPages: new Set<string>(),
        /** Existing browser pages a test adopted with `ctx.usePage`; cleanup never closes these. */
        sessionPages: new Set<string>(),
        attachments: [],
        pagesUnderTest: () => new Set([...state.ownedPages, ...state.sessionPages]),
    };
    /** Remember the step an error was first thrown from; an outer rethrow keeps the inner step. */
    const markFailure = (error: unknown) => {
        if (error !== null && typeof error === "object" && !failedSteps.has(error)) failedSteps.set(error, state.step);
    };
    const check = <T>(step: string, assertion: () => T): T => {
        lifetime.assertActive();
        state.step = step;
        try { return assertion(); } catch (error) { markFailure(error); throw error; }
    };
    let proxyPath: string | undefined;
    let proxyArgs: unknown;
    /** Above zero while a host poll runs: nested calls are logged as one wait, not once per sample. */
    let quietDepth = 0;
    /** US-2158 will connect an aborted-context signal here. */
    const checkAborted = lifetime.assertActive;
    const logStep = (event: string, operation: "call" | "callText" | "set", apiPath?: string, args?: unknown, details: Record<string, unknown> = {}) => {
        if (!log || quietDepth > 0) return;
        log.write({ event, ...identity, operation, path: loggedPath(apiPath),...(stepEventArguments(operation, apiPath, args, log.redactor) === undefined ? {} : { args: stepEventArguments(operation, apiPath, args, log.redactor) }), ...details });
    };
    const runCall = async (apiPath?: string, args?: unknown, options: CallOptions = {}, prestarted = false) => {
        lifetime.assertActive();
        session.client.setStorageStateRedactor(log.redactor);
        state.step = formatStep("call", apiPath, args);
        if (!prestarted) logStep("step-start", "call", apiPath, args);
        registerSensitiveCall(apiPath, args);
        try {
            let result = await testWindow.call(session.client, apiPath, args, { ...options, timeout: options.timeout ?? timeouts.request });
            lifetime.assertActive();
            if (apiPath?.endsWith(".waitForDownload") || apiPath === "waitForDownload") {
                if (!outputDirectory) throw new Error("Captured downloads require a test output directory.");
                const copied = await copyCapturedDownload(result as CapturedDownload, outputDirectory, (value) => log?.redactor.scrub(value) ?? value);
                result = copied.result;
                state.attachments.push(copied.attachment);
            }
            // An attached run scopes the path to windows[N], but the window subtree names the method from its own
            // root in the note, so the note may carry either path (US-2410).
            const resolvedPath = testWindow.scope(apiPath);
            if (args === undefined && apiPath !== undefined
                && (isMethodDescriptor(result, apiPath) || isMethodDescriptor(result, resolvedPath ?? apiPath))) {
                throw new TypeError(`${apiPath} is a method; call ctx.call(${JSON.stringify(apiPath)}, []) with an argument array.`);
            }
            const resultKind = sensitiveKindOfPath(apiPath);
            if (resultKind === "storage-state") log?.redactor.registerState(result);
            if (resultKind === "clipboard-read") log?.redactor.registerClipboard(result);
            logStep("step-result", "call", apiPath, args, { ok: true, result: resultPreview(result, apiPath, log?.redactor) });
            return result;
        } catch (error) {
            state.error = safeOperationError(apiPath, error, log?.redactor);
            markFailure(error);
            logStep("step-error", "call", apiPath, args, { ok: false, error: state.error });
            throw error;
        }
    };
    // The public surface is tracked; the host's own reads call the `run*` functions, so they are not listed twice.
    const call = (apiPath?: string, args?: unknown, options: CallOptions = {}, prestarted = false) =>
        lifetime.track(formatStep("call", apiPath, args), () => runCall(apiPath, args, options, prestarted));
    const runCallText = async (apiPath?: string, args?: unknown, options: CallOptions = {}) => {
        lifetime.assertActive();
        session.client.setStorageStateRedactor(log.redactor);
        state.step = formatStep("callText", apiPath, args);
        logStep("step-start", "callText", apiPath, args);
        registerSensitiveCall(apiPath, args);
        try {
            const result = await testWindow.callText(session.client, apiPath, args, { ...options, timeout: options.timeout ?? timeouts.request });
            lifetime.assertActive();
            logStep("step-result", "callText", apiPath, args, { ok: true, result: resultPreview(result, apiPath, log?.redactor) });
            return result;
        } catch (error) {
            state.error = safeOperationError(apiPath, error, log?.redactor);
            markFailure(error);
            logStep("step-error", "callText", apiPath, args, { ok: false, error: state.error });
            throw error;
        }
    };
    const callText = (apiPath?: string, args?: unknown, options: CallOptions = {}) =>
        lifetime.track(formatStep("callText", apiPath, args), () => runCallText(apiPath, args, options));
    const runSet = async (apiPath: string, value: unknown, options: { timeout?: number } = {}) => {
        lifetime.assertActive();
        session.client.setStorageStateRedactor(log.redactor);
        state.step = formatStep("set", apiPath, value);
        logStep("step-start", "set", apiPath, value);
        registerSensitiveCall(apiPath, value);
        try {
            const result = await testWindow.set(session.client, apiPath, value, { timeout: options.timeout ?? timeouts.request });
            lifetime.assertActive();
            logStep("step-result", "set", apiPath, value, { ok: true, result: resultPreview(result, apiPath, log?.redactor) });
            return result;
        } catch (error) {
            state.error = safeOperationError(apiPath, error, log?.redactor);
            markFailure(error);
            logStep("step-error", "set", apiPath, value, { ok: false, error: state.error });
            throw error;
        }
    };
    const set = (apiPath: string, value: unknown, options: { timeout?: number } = {}) =>
        lifetime.track(formatStep("set", apiPath, value), () => runSet(apiPath, value, options));
    const registerSensitiveCall = (apiPath: string | undefined, value: unknown) => {
        const kind = sensitiveKindOfPath(apiPath);
        if (!kind || !log) return;
        // Exhaustive: a new kind fails typecheck until it says what, if anything, it registers.
        const registrations: Record<SensitiveMemberKind, (redactor: TestLog["redactor"]) => void> = {
            "clipboard-write": (redactor) => redactor.registerClipboard(value),
            "storage-set": (redactor) => redactor.registerState(Array.isArray(value) ? value.slice(1, 2) : value),
            "storage-state": (redactor) => redactor.registerState(value),
            "init-script": (redactor) => redactor.registerState(value),
            "apply-storage-state": (redactor) => redactor.registerState(value),
            "clipboard-read": (redactor) => redactor.registerState(value),
            "clipboard-reset": (redactor) => redactor.registerState(value),
        };
        registrations[kind](log.redactor);
    };
    const proxyCall = (apiPath?: string, args?: unknown, options: CallOptions = {}) => call(apiPath, args, options, true);
    const beforeProxyCall = (apiPath: string, args?: unknown) => {
        lifetime.assertActive();
        proxyPath = apiPath;
        proxyArgs = args;
        state.step = formatStep("call", apiPath, args);
        logStep("step-start", "call", apiPath, args);
    };
    const onProxyError = (error: unknown) => {
        state.error = safeOperationError(proxyPath, error, log?.redactor);
        markFailure(error);
        logStep("step-error", "call", proxyPath, proxyArgs, { ok: false, error: state.error });
    };
    const app = createAppProxy(proxyCall, beforeProxyCall, onProxyError);
    const rootCall = async (apiPath?: string, args?: unknown, options: CallOptions = {}) => {
        lifetime.assertActive();
        session.client.setStorageStateRedactor(log.redactor);
        const result = await session.client.call(apiPath, args, { ...options, timeout: options.timeout ?? timeouts.request });
        lifetime.assertActive();
        return result;
    };
    const rootProxyCall = (apiPath?: string, args?: unknown, options: CallOptions = {}) =>
        lifetime.track(formatStep("call", apiPath, args), () => rootCall(apiPath, args, options));
    const root = createAppProxy(rootProxyCall, beforeProxyCall, onProxyError, true);
    const context: TestContext = {
        app, root, call, callText, set,
        openBrowser(url, options = {}) {
            return lifetime.track("openBrowser", async () => {
                lifetime.assertActive();
                return openBrowserHelper(context, url, options, timeouts.wait, timeouts.request,
                    (pageId) => { lifetime.assertActive(); state.ownedPages.add(pageId); }, identity?.file,
                    (pageId, id) => testWindow.call(session.client, `pages[${JSON.stringify(pageId)}].editor.removeInitScript`, [id], { timeout: timeouts.cleanup }));
            });
        },
        usePage(options) {
            return lifetime.track("usePage", async () => {
                lifetime.assertActive();
                const result = await usePageHelper(context, options, testWindow, () => session.client, timeouts.request, state.sessionPages, lifetime.assertActive);
                lifetime.assertActive();
                return result;
            });
        },
        handle(node, metadata) { return asHandle(node, proxyCall, beforeProxyCall, onProxyError, metadata, rootProxyCall); },
        waitFor(pathOrCallback, predicate, options = {}) {
            const target = typeof pathOrCallback === "string" ? pathOrCallback : "callback";
            return lifetime.track(`waitFor ${loggedPath(target)}`, async () => {
                const timeout = options.timeout === undefined ? timeouts.wait : scaleTimeout(options.timeout, timeouts.scale);
                const result = await runHostPoll({
                    target, timeout, interval: timeouts.poll, timeouts, log, identity,
                    quiet(change) { quietDepth += change; }, setStep(step) { state.step = step; }, markFailure,
                    setError(message) { state.error = message; }, check: checkAborted,
                    read: () => typeof pathOrCallback === "string"
                        ? runCall(pathOrCallback, undefined, { maxLength: options.maxLength, dialog: options.dialog, allowNavigation: options.allowNavigation }, true)
                        : Promise.resolve(pathOrCallback(context)),
                    // A dead app cannot answer later.
                    retryReadError: (error) => options.retryErrors === true && !(error instanceof EnvironmentStopError) && !(error instanceof AppExitedError),
                    match: (value) => predicate(value),
                    step: `wait for ${target}`,
                    timeoutError(outcome, _polls, scaledTimeout) {
                        if (outcome.kind === "error") {
                            const lastError = log?.redactor.scrub(errMessage(outcome.error)) ?? errMessage(outcome.error);
                            const base = `Timed out after ${scaledTimeout} ms waiting for ${target}; Last error: ${safePreview(lastError)}`;
                            return new Error(options.message === undefined ? base : `${log?.redactor.scrub(options.message) ?? options.message}\n${base}`);
                        }
                        const value = outcome.value;
                        const sensitiveKind = sensitiveKindOfPath(typeof pathOrCallback === "string" ? pathOrCallback : undefined);
                        const lastValue = sensitiveKind
                            ? summarizeSensitive(sensitiveKind, "value", value)
                            : log?.redactor.scrub(safePreview(value)) ?? safePreview(value);
                        const base = `Timed out after ${scaledTimeout} ms waiting for ${target}; last value: ${lastValue}`;
                        return new Error(options.message === undefined ? base : `${options.message}\n${base}`);
                    },
                });
                if (result.outcome.kind === "error") throw result.outcome.error;
                return result.outcome.value;
            });
        },
        expect: undefined as unknown as Expect,
        script(code) {
            return lifetime.track("script", async () => {
                lifetime.assertActive();
                const result = await runCall("script.execute", [code]);
                lifetime.assertActive();
                if (!result || typeof result !== "object") throw new Error("Script did not return completed text.");
                if ("isError" in result && result.isError) throw new Error(`Script failed: ${"text" in result ? String(result.text) : "unknown script error"}`);
                // A completed but cut result carries runId and is not pending.
                if ("pending" in result && result.pending) throw new Error(`Script is still pending (run ${"runId" in result ? result.runId : "unknown"}).`);
                if (!("text" in result) || typeof result.text !== "string") throw new Error("Script did not return completed text.");
                return result.text;
            });
        },
        restartApp(whileStopped) {
            return lifetime.track("restartApp", async () => {
                lifetime.assertActive();
                if (attach) throw new Error('restartApp is unavailable with --attach; declare requires: ["launch"].');
                const restarted = lifetime.trackRestart(launcher.restart(whileStopped));
                // A rejected `whileStopped` still leaves a restarted app, whose new client needs the redactor.
                await restarted.finally(() => session.client.setStorageStateRedactor(log.redactor));
                lifetime.assertActive();
            });
        },
        launchSecondInstance(args = []) {
            return lifetime.track("launchSecondInstance", async () => {
                lifetime.assertActive();
                if (attach) throw new Error('launchSecondInstance is unavailable with --attach; declare requires: ["launch"].');
                const code = await launcher.launchSecondInstance(args);
                lifetime.assertActive();
                return code;
            });
        },
        file(relative) {
            if (typeof relative !== "string" || !relative) throw new TypeError("ctx.file(relative) requires a relative path string.");
            if (!identity) throw new Error("ctx.file is only available inside a test.");
            return path.resolve(path.dirname(identity.file), relative);
        },
        log(message) {
            lifetime.assertActive();
            const rawText = typeof message === "string" ? message : safePreview(message);
            const text = log?.redactor.scrub(rawText) ?? rawText;
            log?.write({ event: "log", ...identity, message: text });
            console.log(`[${identity?.test ?? "test"}] ${text}`);
        },
        _state: state,
    };
    context.expect = createContextExpect({
        create: (value, message) => createExpect(value, message, check), context, timeouts, log, identity,
        quiet(change) { quietDepth += change; }, setStep(step) { lifetime.assertActive(); state.step = step; }, markFailure,
        setError(message) { state.error = message; }, check: checkAborted, track: lifetime.track,
    });
    return context;
}

/** A sensitive member's arguments written into the path never reach `tests.log`. */
function loggedPath(apiPath: string | undefined): string {
    if (apiPath === undefined) return "<overview>";
    return sensitiveKindOfPath(apiPath) ? pathWithoutCallArguments(apiPath) : apiPath;
}

function safeOperationError(apiPath: string | undefined, error: unknown, redactor: TestLog["redactor"] | undefined): string {
    // A crash during a sensitive call must not be hidden behind the fixed failure text.
    if (error instanceof AppExitedError) return redactor?.scrub(error.message) ?? error.message;
    const kind = sensitiveKindOfPath(apiPath);
    const failureText = kind && SENSITIVE_KIND_RULES[kind].failureText;
    if (failureText) return failureText;
    const message = errMessage(error);
    return redactor?.scrub(message) ?? message;
}

function isMethodDescriptor(value: unknown, apiPath: string): value is { kind: "method"; signature: string; summary: string; note: string } {
    return value !== null && typeof value === "object"
        && "kind" in value && value.kind === "method"
        && "signature" in value && typeof value.signature === "string"
        && "summary" in value && typeof value.summary === "string"
        && "note" in value && value.note === `Call it as "${apiPath}()" (or pass "args").`;
}
