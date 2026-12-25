import path from "node:path";
import { errMessage } from "../shared/utils.js";
import type { TestResult } from "./results.js";
import { STATUS_LABELS, totals } from "./run-summary.js";
import { displayPath } from "./source-location.js";
import { savedNotRunText } from "../shared/test-saved-failures.js";

export interface HumanRunReport {
    started: string;
    results: ReadonlyArray<TestResult>;
    stale: ReadonlyArray<{ file: string; name: string }>;
    savedNotRun: number;
    outputDirectory: string | undefined;
    logFile: string | undefined;
    setupFailure: unknown;
    environmentStop: string | undefined;
    retainedApp: { pid: number; url: string } | undefined;
}

/** The console run report. Uses the global `console` at call time so the json-lines stderr redirect keeps working. */
export class HumanReporter {
    constructor(private readonly options: { cwd: string; summaryOnly: boolean; scrub?: (value: string) => string }) {}

    /** Prints the "Test window:" line (called once, after the test window starts). */
    testWindow(identity: { index: number; windowId: number; name?: string }): void {
        const { index, windowId, name } = identity;
        console.log(`Test window: [${index}]${name ? ` "${name}"` : ""} (windowId ${windowId})`);
    }

    runEnd(report: HumanRunReport): void {
        const { cwd, summaryOnly } = this.options;
        const scrub = (value: string): string => this.options.scrub?.(value) ?? value;
        const { started, results, stale, savedNotRun, outputDirectory, logFile, setupFailure, environmentStop, retainedApp } = report;
        const runTotals = totals(results, Boolean(setupFailure));
        console.log(`Test run ${started}: ${runTotals.passed} passed, ${runTotals.failed} failed, ${runTotals.skipped} skipped, ${runTotals.notRun} not run, ${runTotals.expectedFailure} expected failure, ${runTotals.unexpectedPass} unexpected passes, ${runTotals.flaky} flaky.${environmentStop ? ` Environment stop: ${scrub(environmentStop)}` : ""}`);
        if (!summaryOnly) {
            for (const result of results.filter((item) => item.status !== "passed")) {
                console.log(`${result.status.toUpperCase()} ${displayPath(cwd, result.file)} — ${result.name}${result.step ? ` — ${scrub(result.step)}` : ""}${result.reason ? ` — ${scrub(result.reason)}` : ""}${result.error ? `\n${scrub(result.error)}` : ""}`);
                for (const cleanupError of result.cleanupErrors ?? []) console.error(`CLEANUP ${scrub(cleanupError)}`);
                for (const screenshot of result.screenshots ?? []) console.log(`Screenshot: ${outputDirectory ? path.join(outputDirectory, screenshot) : screenshot}`);
                for (const captureError of result.captureErrors ?? []) console.error(`CAPTURE ${scrub(captureError)}`);
            }
        }
        for (const identity of stale) console.log(`STALE ${displayPath(cwd, identity.file)} — ${identity.name} (saved as failed, no longer exists; skipped)`);
        if (savedNotRun) console.log(savedNotRunText(savedNotRun));
        if (outputDirectory) console.log(`Results: ${outputDirectory}`); else if (logFile) console.log(`Log: ${logFile}`);
        if (setupFailure) console.error(`Test runner setup failed: ${scrub(errMessage(setupFailure))}`);
        if (retainedApp) console.log(`Owned app retained after failure (PID ${retainedApp.pid}, MCP ${retainedApp.url}).`);
        const summary = results.filter((result) => result.status !== "passed");
        if (summary.length) {
            console.log("Summary:");
            for (const result of summary) {
                const location = result.location ?? displayPath(cwd, result.file);
                const attemptError = result.attempts?.find((attempt) => attempt.error)?.error;
                const detail = result.status === "skipped" ? result.skipReason : result.status === "expected-failure" ? result.reason : firstErrorLine(result.error ?? attemptError, result.step) ?? result.reason;
                const step = result.step ? compactStep(scrub(result.step)) : undefined;
                console.log(`${STATUS_LABELS[result.status]} — ${result.name} — ${location}${step ? ` — ${step}` : ""}${detail ? ` — ${scrub(detail)}` : ""}`);
            }
        }
    }
}

function firstErrorLine(error: string | undefined, step: string | undefined): string | undefined {
    return error?.split(/\r?\n/).map((line) => line.trim()).find((line) => line && line !== step);
}

function compactStep(value: string): string {
    const singleLine = value.replaceAll(/[\r\n\t]+/g, " ").replaceAll(/\s{2,}/g, " ").trim();
    return singleLine.length <= 120 ? singleLine : `${singleLine.slice(0, 119)}…`;
}
