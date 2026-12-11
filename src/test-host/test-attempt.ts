import type { TestDescriptor } from "./test-api.js";
import { errMessage } from "../shared/utils.js";
import { closePagesOpenedSince } from "./browser-helpers.js";
import type { FailureCapture } from "./failure-bundle.js";
import type { RunSession } from "./run-session.js";
import { openPhase } from "./scoped-phase.js";
import { EnvironmentStopError } from "./attention-policy.js";
import { TestTimeoutError } from "./test-timeout.js";
import { invokeHook, logHookResult, logHookStart } from "./file-hooks.js";
import type { DownloadAttachment } from "./captured-downloads.js";

export interface AttemptInput {
    descriptor: TestDescriptor; file: string; attempt: number;
    hooks?: { beforeEach?: (context: import("./context.js").TestContext) => unknown | Promise<unknown>; afterEach?: (context: import("./context.js").TestContext) => unknown | Promise<unknown> };
}
export interface AttemptResult {
    durationMs: number; error?: string; thrown?: unknown; step?: string; cleanupErrors: string[];
    screenshots: string[]; captureErrors: string[]; failureBundle?: string; location?: string;
    attachments: DownloadAttachment[];
}

export async function runAttempt(session: RunSession, input: AttemptInput): Promise<AttemptResult> {
    const { descriptor, file } = input;
    const { log } = session;
    const identity = { file, test: descriptor.name };
    const phaseScope = openPhase(session, { file, name: descriptor.name, attempt: input.attempt, timeoutOverride: descriptor.timeout, lifetimeOwner: "test" });
    const { lifetime, context, timeout, started } = phaseScope;
    let thrown: unknown;
    let error: string | undefined;
    let step: string | undefined;
    let phase: "beforeEach" | "body" | "afterEach" | undefined;
    let capture: FailureCapture = { screenshots: [], captureErrors: [] };
    const cleanupErrors: string[] = [];
    const capturePrimary = async (caught: unknown): Promise<void> => {
        const captured = await phaseScope.waitRestartThenCapture(caught, input.attempt, "test failure");
        if (captured.note) cleanupErrors.push(captured.note);
        capture = captured.capture;
        if (captured.captureError) capture.captureErrors.push(captured.captureError);
    };
    try {
        await phaseScope.begin();
        let contextSetup = context;
        try {
            contextSetup = await phaseScope.setup("test setup", "test setup");
        } catch (caught) {
            thrown = caught; error = errMessage(caught); step = `test setup: ${context._state.stepOf(caught)}`;
            await capturePrimary(caught);
        }
        let hookStarted = 0;
        if (thrown === undefined && input.hooks?.beforeEach) { hookStarted = Date.now(); logHookStart(log, { ...identity, attempt: input.attempt }, "beforeEach"); }
        if (thrown === undefined) {
            try {
                await lifetime.run(async () => {
                    phase = "beforeEach";
                    const before = await invokeHook("beforeEach", input.hooks?.beforeEach, contextSetup);
                    if (before.error !== undefined) { step = before.step; throw before.error; }
                    // A beforeEach that finishes after the attempt timed out must not log a late success.
                    lifetime.assertActive();
                    if (hookStarted) logHookResult(log, { ...identity, attempt: input.attempt }, "beforeEach", Date.now() - hookStarted);
                    phase = "body";
                    await descriptor.run(contextSetup);
                }, () => phase === "beforeEach" && context._state.step !== "beforeEach" ? `beforeEach: ${context._state.step}` : context._state.step, "test", timeout);
            } catch (caught) {
                if (phase === "beforeEach" && hookStarted) logHookResult(log, { ...identity, attempt: input.attempt }, "beforeEach", Date.now() - hookStarted, caught, caught instanceof TestTimeoutError ? caught.step : step);
                thrown = caught;
                error = errMessage(caught);
                const innerStep = context._state.stepOf(caught);
                step = caught instanceof TestTimeoutError ? caught.step : phase === "beforeEach" && innerStep !== "beforeEach" ? `beforeEach: ${innerStep}` : innerStep;
                await capturePrimary(caught);
            }
        }
        if (!(thrown instanceof EnvironmentStopError) && input.hooks?.afterEach) {
            const previousFailure = thrown !== undefined;
            phase = "afterEach";
            hookStarted = Date.now();
            logHookStart(log, { ...identity, attempt: input.attempt }, "afterEach");
            try {
                await lifetime.run(async () => {
                    const after = await invokeHook("afterEach", input.hooks?.afterEach, contextSetup);
                    // The step of a body failure stays primary; the catch below builds the afterEach note.
                    if (after.error !== undefined) throw after.error;
                }, () => context._state.step === "afterEach" ? "afterEach" : `afterEach: ${context._state.step}`, "afterEach", timeout);
                logHookResult(log, { ...identity, attempt: input.attempt }, "afterEach", Date.now() - hookStarted);
            } catch (caught) {
                logHookResult(log, { ...identity, attempt: input.attempt }, "afterEach", Date.now() - hookStarted, caught, caught instanceof TestTimeoutError ? caught.step : `afterEach: ${context._state.stepOf(caught)}`);
                if (caught instanceof EnvironmentStopError) throw caught;
                const innerStep = context._state.stepOf(caught);
                const afterStep = caught instanceof TestTimeoutError ? caught.step : innerStep === "afterEach" ? innerStep : `afterEach: ${innerStep}`;
                const afterLocation = phaseScope.locationOf(caught);
                const note = `${afterStep}: ${errMessage(caught)}${afterLocation ? ` (${afterLocation})` : ""}`;
                if (previousFailure) cleanupErrors.push(note);
                else {
                    thrown = caught; error = errMessage(caught); step = afterStep;
                    await capturePrimary(caught);
                    cleanupErrors.push(note);
                }
            }
        }
    } catch (caught) {
        if (caught instanceof EnvironmentStopError) thrown = caught;
        else if (thrown === undefined) { thrown = caught; error = errMessage(caught); step = context._state.stepOf(caught); }
    } finally {
        const baseline = phaseScope.baseline;
        if (baseline && !(thrown instanceof EnvironmentStopError)) {
            try { await session.testWindow.assertIdentity(session.client); }
            catch (identityError) { if (identityError instanceof EnvironmentStopError) thrown = identityError; }
        }
        if (baseline && !(thrown instanceof EnvironmentStopError)) cleanupErrors.push(...await closePagesOpenedSince(session.client, baseline, (event, details) => log.write({ event, ...identity, attempt: input.attempt, ...details }), session.timeouts.cleanup, session.testWindow.mode === "attached-selected" ? context._state.ownedPages : undefined, context._state.sessionPages, session.testWindow));
    }
    if (thrown instanceof EnvironmentStopError) throw thrown;
    const location = phaseScope.locationOf(thrown);
    return { durationMs: Date.now() - started, ...(error !== undefined ? { error } : {}), ...(thrown !== undefined ? { thrown } : {}), ...(step ? { step } : {}), ...(location ? { location } : {}), cleanupErrors, screenshots: capture.screenshots, captureErrors: capture.captureErrors, attachments: context._state.attachments, ...(capture.failureBundle ? { failureBundle: capture.failureBundle } : {}) };
}
