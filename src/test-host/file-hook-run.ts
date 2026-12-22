import type { TestContext } from "./context.js";
import { invokeHook, logHookResult, logHookStart, type HookName } from "./file-hooks.js";
import type { beginPageOwnership } from "./browser-helpers.js";
import type { FailureCapture } from "./failure-bundle.js";
import type { RunSession } from "./run-session.js";
import { openPhase } from "./scoped-phase.js";
import { LifetimeError } from "./test-timeout.js";
import { errMessage } from "../shared/utils.js";
import { EnvironmentStopError } from "./attention-policy.js";
import type { TestResult } from "./results.js";

export interface FileHookInput {
    file: string; name: "<beforeAll>" | "<afterAll>"; hookName: HookName;
    hook?: (context: TestContext) => unknown | Promise<unknown>;
    baseline?: Awaited<ReturnType<typeof beginPageOwnership>>;
}

export async function runFileHook(session: RunSession, input: FileHookInput): Promise<{ result: TestResult; ownedPages: Set<string>; sessionPages: Set<string> }> {
    const { log } = session;
    const phase = openPhase(session, { file: input.file, name: input.name, lifetimeOwner: input.name });
    const { lifetime, context, timeout, started } = phase;
    let failure: unknown;
    let step: string | undefined;
    const hookStarted = Date.now();
    let hookResultLogged = false;
    logHookStart(log, { file: input.file, test: input.name }, input.hookName);
    let capture: FailureCapture = { screenshots: [], captureErrors: [] };
    try {
        await phase.begin(input.baseline);
        const extended = await phase.setup(input.name, "file hook setup");
        let outcome: Awaited<ReturnType<typeof invokeHook>> | undefined;
        try {
            // The hook's error is thrown inside `run`, which would otherwise take the hook for a successful one.
            await lifetime.run(async () => {
                outcome = await invokeHook(input.hookName, input.hook, extended);
                if (outcome.error !== undefined) throw outcome.error;
            }, () => context._state.step === input.hookName ? input.hookName : `${input.hookName}: ${context._state.step}`, input.name, timeout);
            logHookResult(log, { file: input.file, test: input.name }, input.hookName, Date.now() - hookStarted, failure, step);
            hookResultLogged = true;
        } catch (error) {
            failure = error;
            step = outcome?.step ?? (error instanceof LifetimeError ? error.step : context._state.stepOf(error));
            logHookResult(log, { file: input.file, test: input.name }, input.hookName, Date.now() - hookStarted, failure, step);
            hookResultLogged = true;
        }
    } catch (error) {
        if (error instanceof EnvironmentStopError) throw error;
        failure = error;
        step ??= context._state.step === "starting" ? `${input.hookName}: setup` : `${input.hookName}: ${context._state.stepOf(error)}`;
    }
    if (failure instanceof EnvironmentStopError) throw failure;
    if (!hookResultLogged) logHookResult(log, { file: input.file, test: input.name }, input.hookName, Date.now() - hookStarted, failure, step);
    if (failure !== undefined && phase.baseline && session.outputDirectory) {
        const captured = await phase.waitRestartThenCapture(failure, 1, "file hook failure");
        capture = captured.capture;
        capture.captureErrors.push(...[captured.note, captured.captureError].filter((item): item is string => item !== undefined));
    }
    const location = phase.locationOf(failure);
    const result: TestResult = {
        file: input.file, name: input.name, status: failure === undefined ? "passed" : "failed", durationMs: Date.now() - started,
        ...(step ? { step } : {}), ...(failure === undefined ? {} : { error: errMessage(failure) }),
        ...(location ? { location } : {}),
        ...(capture.failureBundle ? { failureBundle: capture.failureBundle } : {}),
        ...(capture.screenshots.length ? { screenshots: capture.screenshots } : {}),
        ...(capture.captureErrors.length ? { captureErrors: capture.captureErrors } : {}),
        ...(context._state.attachments.length ? { attachments: context._state.attachments } : {}),
    };
    return { result, ownedPages: context._state.ownedPages, sessionPages: context._state.sessionPages };
}
