import { matchesSelection, type TestResult } from "./results.js";
import type { TestDescriptor } from "./test-api.js";
import { MODULE_IMPORT_NAME, testIdentityKey } from "./test-identity.js";
import { selectedByGrep, selectedByManifest } from "./test-selection.js";
import type { DiscoveredFile } from "./test-file-run.js";

export interface PlannedFile { file: DiscoveredFile; selected: TestDescriptor[]; }

/** Stands for a file that could not be loaded, so the run fails on it. */
function loadFailureTest({ error }: { error: unknown }): TestDescriptor {
    return { name: MODULE_IMPORT_NAME, requires: [], run: async () => { throw error; } };
}

/** Which tests run, in what order, and which remain unreached. The selection filter exists only here. */
export class RunPlan {
    private constructor(readonly files: PlannedFile[], readonly hasOnly: boolean) {}

    static build(discovered: DiscoveredFile[], input: { manifest?: Set<string>; rerun?: Set<string>; grep?: string }): RunPlan {
        const grep = input.grep === undefined ? undefined : new RegExp(input.grep);
        const narrowed = discovered.map((file) => ({
            file,
            tests: file.tests.filter((descriptor) => selectedByManifest(file.file, descriptor.name, input.manifest) && selectedByGrep(descriptor.name, grep)),
        }));
        const inRerun = (file: DiscoveredFile, descriptor: TestDescriptor): boolean => matchesSelection(file.file, descriptor.name, input.rerun);
        const hasOnly = narrowed.some(({ file, tests }) => tests.some((descriptor) => inRerun(file, descriptor) && descriptor.mode === "only"));
        const files = narrowed.map(({ file, tests }) => ({
            file,
            // No filter applies to a broken file: any of its tests could be the one asked for.
            selected: file.loadFailure
                ? [loadFailureTest(file.loadFailure)]
                : tests.filter((descriptor) => inRerun(file, descriptor) && (!hasOnly || descriptor.mode === "only")),
        }));
        return new RunPlan(files, hasOnly);
    }

    get selectedCount(): number {
        return this.files.reduce((total, planned) => total + planned.selected.length, 0);
    }

    /** Identities of every selected test, in run order (the synthetic stream events). */
    identities(): Array<{ file: string; name: string }> {
        return this.files.flatMap((planned) => planned.selected.map((descriptor) => ({ file: planned.file.file, name: descriptor.name })));
    }

    /** Record every selected test that has no result yet, so none disappears from the reports. */
    markNotRun(results: TestResult[], reason: string): void {
        const reached = new Set(results.map(testIdentityKey));
        for (const identity of this.identities()) {
            const key = testIdentityKey(identity);
            if (reached.has(key)) continue;
            reached.add(key);
            results.push({ ...identity, status: "not-run", durationMs: 0, error: reason, reason });
        }
    }
}
