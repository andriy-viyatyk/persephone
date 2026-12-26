/**
 * The one rule for the saved list of failed tests (`last-failed.json`), used by the product runner and by the suite
 * runner. No imports: the suite runner loads this file with type stripping.
 */

export const MODULE_IMPORT_NAME = "<module import>";

/** A saved name that stands for every test of its file. */
export function isWholeFileName(name: string): boolean {
    return name === MODULE_IMPORT_NAME || name === "<beforeAll>" || name === "<afterAll>";
}

interface SavedTest { file: string; name: string; }

const FAILING: ReadonlySet<string> = new Set(["failed", "unexpected-pass", "not-run"]);
const PASSING: ReadonlySet<string> = new Set(["passed", "flaky", "expected-failure"]);

/**
 * The new list: the saved entries that this run did not settle, plus every failure of this run. A saved entry leaves
 * only when its test passed or no longer exists.
 */
export function updateSavedFailures(input: {
    saved: readonly SavedTest[];
    results: readonly (SavedTest & { status: string })[];
    /** No setup failure and no environment stop. */
    completed: boolean;
    keyOf(item: SavedTest): string;
    /** The test names of a file; "unknown" when they cannot be told (outside the run, or the file cannot load). */
    testsOf(file: string): readonly string[] | "gone" | "unknown";
}): { failed: SavedTest[]; notRun: number; gone: SavedTest[] } {
    const { saved, results, completed, keyOf, testsOf } = input;
    const statuses = new Map(results.map((result) => [keyOf(result), result.status]));
    const failing = results.filter((result) => FAILING.has(result.status));
    const failingKeys = new Set(failing.map(keyOf));
    const kept = new Map<string, SavedTest>();
    const gone = new Map<string, SavedTest>();

    const wholeFilePassed = (file: string, tests: readonly string[]): boolean => {
        const outcomes = tests.map((name) => statuses.get(keyOf({ file, name })));
        return completed
            && outcomes.every((status) => status !== undefined && !FAILING.has(status))
            && outcomes.some((status) => status !== undefined && PASSING.has(status));
    };

    for (const { file, name } of saved) {
        const key = keyOf({ file, name });
        if (failingKeys.has(key)) continue;
        const tests = testsOf(file);
        if (tests === "gone" || (tests !== "unknown" && !isWholeFileName(name) && !tests.includes(name))) {
            gone.set(key, { file, name });
            continue;
        }
        if (tests !== "unknown") {
            const passed = isWholeFileName(name) ? wholeFilePassed(file, tests) : PASSING.has(statuses.get(key) ?? "");
            if (passed) continue;
        }
        kept.set(key, { file, name });
    }

    const notRun = kept.size;
    for (const { file, name } of failing) kept.set(keyOf({ file, name }), { file, name });
    return { failed: [...kept.values()], notRun, gone: [...gone.values()] };
}

/** The report line about saved failures that stay in the list without having run. */
export function savedNotRunText(count: number): string {
    return count === 1
        ? "1 saved failure was not part of this run; it stays in last-failed.json."
        : `${count} saved failures were not part of this run; they stay in last-failed.json.`;
}
