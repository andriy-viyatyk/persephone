import { EnvironmentStopError } from "./attention-policy.js";
import { beginPageOwnership, closePagesOpenedSince } from "./browser-helpers.js";
import { runFileHook } from "./file-hook-run.js";
import type { TestResult } from "./results.js";
import type { RunPlan } from "./run-plan.js";
import type { RunSession } from "./run-session.js";
import { runAttempt } from "./test-attempt.js";
import { buildTestResult } from "./test-result.js";
import type { DownloadAttachment } from "./captured-downloads.js";
import type { TestDescriptor } from "./test-api.js";
import { runnableReason, type TestFileHooks } from "./file-hooks.js";
import { errMessage } from "../shared/utils.js";
import { desktopRequirementReason } from "./desktop-requirement.js";

export interface DiscoveredFile { file: string; tests: TestDescriptor[]; hooks: TestFileHooks; }
export interface FileRunState { environmentStop?: string; }
export async function runSelectedFiles(session: RunSession, plan: RunPlan, results: TestResult[]): Promise<FileRunState> {
    const { configuration, log, testWindow } = session;
    const state: FileRunState = {};
    const skipped = (group: DiscoveredFile, descriptor: TestDescriptor, reason: string, requirements: string[], durationMs: number): void => {
        const result: TestResult = { file: group.file, name: descriptor.name, status: "skipped", durationMs, skipReason: reason, ...(requirements.length ? { requirements } : {}) };
        results.push(result);
        log.write({ event: "test-outcome", file: group.file, test: descriptor.name, status: result.status, durationMs, reason, skipReason: reason });
    };
    for (let groupIndex = 0; groupIndex < plan.files.length; groupIndex++) {
        const { file: group, selected: selectedTests } = plan.files[groupIndex];
        const runnable = selectedTests.filter((descriptor) => !runnableReason(descriptor, configuration.attach, configuration.with).reason);
        if (!runnable.length) {
            for (const descriptor of selectedTests) {
                const started = Date.now();
                log.write({ event: "test-start", file: group.file, test: descriptor.name });
                const disposition = runnableReason(descriptor, configuration.attach, configuration.with);
                if (disposition.reason) skipped(group, descriptor, disposition.reason, disposition.requirements, Date.now() - started);
            }
            continue;
        }
        let baseline: Awaited<ReturnType<typeof beginPageOwnership>>;
        try {
            await testWindow.assertIdentity(session.client);
            baseline = await beginPageOwnership(session.client, (event, details) => log.write({ event, file: group.file, ...details }), testWindow);
        } catch (error) {
            if (!(error instanceof EnvironmentStopError)) throw error;
            state.environmentStop = error.message;
            markRemaining(groupIndex, error.message);
            break;
        }
        let beforeAllFailed = false;
        let ownedPages = new Set<string>();
        let sessionPages = new Set<string>();
        if (group.hooks.beforeAll) {
            try {
                const result = await runFileHook(session, { file: group.file, name: "<beforeAll>", hookName: "beforeAll", hook: group.hooks.beforeAll, baseline });
                ownedPages = union(ownedPages, result.ownedPages); sessionPages = union(sessionPages, result.sessionPages);
                if (result.result.status === "failed") results.push(result.result);
                beforeAllFailed = result.result.status === "failed";
            } catch (error) {
                if (!(error instanceof EnvironmentStopError)) throw error;
                state.environmentStop = error.message;
                markRemaining(groupIndex, error.message);
                break;
            }
        }
        for (const descriptor of selectedTests) {
            const started = Date.now();
            const identity = { file: group.file, test: descriptor.name };
            log.write({ event: "test-start", ...identity });
            const disposition = runnableReason(descriptor, configuration.attach, configuration.with);
            if (disposition.reason) { skipped(group, descriptor, disposition.reason, disposition.requirements, Date.now() - started); continue; }
            if (beforeAllFailed) {
                const result: TestResult = { file: group.file, name: descriptor.name, status: "not-run", durationMs: 0, error: "beforeAll failed", reason: "beforeAll failed" };
                results.push(result); log.write({ event: "test-outcome", ...identity, status: "not-run", durationMs: 0, reason: "beforeAll failed" }); continue;
            }
            if (descriptor.requires?.includes("desktop")) {
                const reason = await desktopRequirementReason(session.client, testWindow);
                if (reason) { skipped(group, descriptor, reason, disposition.requirements, Date.now() - started); continue; }
            }
            const attempts: NonNullable<TestResult["attempts"]> = [];
            let finalAttempt: Awaited<ReturnType<typeof runAttempt>> | undefined;
            let failureBundle: string | undefined;
            let failureScreenshots: string[] = [];
            let attachments: DownloadAttachment[] = [];
            const captureErrors: string[] = [];
            const retryLimit = configuration.retries ?? 0;
            for (let attemptNumber = 1; attemptNumber <= retryLimit + 1; attemptNumber++) {
                log.write({ event: "test-attempt-start", ...identity, attempt: attemptNumber, ...(attempts.at(-1)?.error ? { priorFailure: attempts.at(-1)?.error } : {}) });
                try {
                    finalAttempt = await runAttempt(session, { descriptor, file: group.file, attempt: attemptNumber, hooks: group.hooks });
                } catch (error) {
                    if (!(error instanceof EnvironmentStopError)) throw error;
                    state.environmentStop = error.message;
                    results.push({ file: group.file, name: descriptor.name, status: "not-run", durationMs: Date.now() - started, error: error.message, reason: error.message });
                    log.write({ event: "test-outcome", ...identity, status: "not-run", durationMs: Date.now() - started, error: error.message });
                    markRemaining(groupIndex, error.message);
                    break;
                }
                attachments = finalAttempt.attachments;
                if (finalAttempt.error) { failureBundle = finalAttempt.failureBundle; failureScreenshots = finalAttempt.screenshots; }
                captureErrors.push(...finalAttempt.captureErrors);
                const failed = Boolean(finalAttempt.error || finalAttempt.cleanupErrors.length);
                const expectedFailure = descriptor.mode === "fails" && failed && finalAttempt.cleanupErrors.length === 0;
                const failedAttempt = descriptor.mode === "fails" ? !expectedFailure : failed;
                attempts.push({ attempt: attemptNumber, status: failedAttempt ? "failed" : "passed", ...(finalAttempt.error ? { error: finalAttempt.error } : {}), ...(finalAttempt.location ? { location: finalAttempt.location } : {}), ...(finalAttempt.step ? { step: finalAttempt.step } : {}) });
                log.write({ event: "test-attempt-result", ...identity, attempt: attemptNumber, status: failedAttempt ? "failed" : "passed", ...(finalAttempt.error ? { error: finalAttempt.error } : {}) });
                if (!failedAttempt || attemptNumber > retryLimit) break;
            }
            if (state.environmentStop) break;
            if (!finalAttempt) throw new Error(`Test "${descriptor.name}" completed without an attempt result.`);
            const result = buildTestResult({ file: group.file, descriptor, durationMs: Date.now() - started, finalAttempt, attempts, failureBundle, failureScreenshots, captureErrors, attachments });
            results.push(result);
            log.write({ event: "test-outcome", ...identity, status: result.status, durationMs: result.durationMs, ...(result.step ? { step: result.step } : {}), ...(result.error ? { error: result.error } : {}), ...(result.cleanupErrors?.length ? { cleanupErrors: result.cleanupErrors } : {}), ...(result.attempts ? { attempts: result.attempts } : {}) });
        }
        if (state.environmentStop) break;
        if (group.hooks.afterAll) {
            try {
                const result = await runFileHook(session, { file: group.file, name: "<afterAll>", hookName: "afterAll", hook: group.hooks.afterAll, baseline });
                ownedPages = union(ownedPages, result.ownedPages); sessionPages = union(sessionPages, result.sessionPages);
                if (result.result.status === "failed") results.push(result.result);
            } catch (error) {
                if (!(error instanceof EnvironmentStopError)) throw error;
                state.environmentStop = error.message;
                break;
            }
        }
        try {
            const fileOwned = ownedPages;
            const adopted = new Set([...sessionPages].filter((id) => !fileOwned.has(id)));
            const errors = await closePagesOpenedSince(session.client, baseline, (event, details) => log.write({ event, file: group.file, test: "<afterAll>", ...details }), session.timeouts.cleanup, testWindow.mode === "attached-selected" ? fileOwned : undefined, adopted, testWindow);
            if (errors.length) addCleanupResult(group.file, errors);
        } catch (error) {
            if (!(error instanceof EnvironmentStopError)) addCleanupResult(group.file, [errMessage(error)]);
            else { state.environmentStop = error.message; break; }
        }
    }
    return state;

    function markRemaining(groupIndex: number, reason: string): void {
        for (const { file, descriptor } of plan.unreached(groupIndex, results)) {
            results.push({ file, name: descriptor.name, status: "not-run", durationMs: 0, error: reason, reason });
        }
    }
    function addCleanupResult(file: string, errors: string[]): void {
        let result = results.find((item) => item.file === file && item.name === "<afterAll>");
        if (!result) {
            result = { file, name: "<afterAll>", status: "failed", durationMs: 0, error: "File cleanup failed.", step: "file cleanup", cleanupErrors: [] };
            results.push(result);
        } else {
            result.status = "failed";
            result.error ??= "File cleanup failed.";
            result.step ??= "file cleanup";
        }
        result.cleanupErrors = [...(result.cleanupErrors ?? []), ...errors];
        log.write({ event: "hook-result", file, test: "<afterAll>", hook: "file cleanup", durationMs: 0, ok: false, error: errors.join("; "), step: "file cleanup" });
    }
}

function union<T>(left: Set<T>, right: Set<T>): Set<T> { return new Set([...left, ...right]); }
