/** The run outcome rules: status list, labels, totals, the failing predicate and the exit code. */

export const TEST_STATUSES = ["passed", "failed", "skipped", "expected-failure", "unexpected-pass", "flaky", "not-run"] as const;
export type TestStatus = typeof TEST_STATUSES[number];

export function isTestStatus(value: unknown): value is TestStatus {
    return typeof value === "string" && (TEST_STATUSES as readonly string[]).includes(value);
}

/** Console labels of the "Summary:" block (the per-result detail lines use the raw status upper-cased instead). */
export const STATUS_LABELS: Record<TestStatus, string> = {
    passed: "PASSED", failed: "FAILED", skipped: "SKIPPED", "expected-failure": "EXPECTED FAILURE",
    "unexpected-pass": "UNEXPECTED PASS", flaky: "FLAKY", "not-run": "NOT RUN",
};

export interface RunTotals {
    passed: number; failed: number; skipped: number; expectedFailure: number; unexpectedPass: number; flaky: number; notRun: number;
}

/** A setup failure counts as one failed test. Key order is the `report.json` / `run-end` order. */
export function totals(results: ReadonlyArray<{ status: TestStatus }>, setupFailed: boolean): RunTotals {
    const count = (status: TestStatus) => results.filter((result) => result.status === status).length;
    return { passed: count("passed"), failed: count("failed") + (setupFailed ? 1 : 0), skipped: count("skipped"), expectedFailure: count("expected-failure"), unexpectedPass: count("unexpected-pass"), flaky: count("flaky"), notRun: count("not-run") };
}

/** The "this result fails the run" rule: a failed test, or an expected failure that passed. */
export function isFailing(result: { status: TestStatus }): boolean {
    return result.status === "failed" || result.status === "unexpected-pass";
}

/** 3 environment stop, 1 any failing result or a setup failure, else 0. */
export function exitCode(results: ReadonlyArray<{ status: TestStatus }>, setupFailed: boolean, environmentStop: string | undefined): 0 | 1 | 3 {
    return environmentStop ? 3 : results.some(isFailing) || setupFailed ? 1 : 0;
}
