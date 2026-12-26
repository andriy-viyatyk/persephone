import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Timeouts } from "./client.js";
import { TestLauncher } from "./launcher.js";
import { TEST_LOG_FILE_NAMES, type HostConfiguration } from "../ipc/test-host-protocol.js";
import { errMessage } from "../shared/utils.js";
import { prepareLogDirectory, readFailedSelection, resolveLogDirectory, selectForRerun, testsOf, writeReports, type TestResult, type TestsOfFile } from "./results.js";
import { redactEvent, TestLog, type TestLogEvent } from "./test-log.js";
import { createHostTimeouts } from "./timeouts.js";
import { loadContextSetup } from "./context-setup.js";
import { assertManifestIdentitiesExist, readTestSelection } from "./test-selection.js";
import { RunPlan } from "./run-plan.js";
import { RunSession } from "./run-session.js";
import type { TestDescriptor } from "./test-api.js";
import { EnvironmentStopError } from "./attention-policy.js";
import { validateTestDescriptors } from "./test-descriptor-validation.js";
import { readFileHooks } from "./file-hooks.js";
import { runSelectedFiles, type DiscoveredFile } from "./test-file-run.js";
import { JsonLinesReporter } from "./json-lines-reporter.js";
import { exitCode, isFailing, totals } from "./run-summary.js";
import { HumanReporter } from "./human-reporter.js";
import { AttachedSession } from "./attached-session.js";

async function discover(target: string): Promise<DiscoveredFile[]> {
    const stat = await fs.stat(target);
    const files: string[] = [];
    if (stat.isFile()) {
        if (!target.endsWith(".test.mjs")) throw new Error("Test file must end with .test.mjs.");
        files.push(target);
    } else {
        const walk = async (directory: string): Promise<void> => {
            const entries = await fs.readdir(directory, { withFileTypes: true });
            for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                const current = path.join(directory, entry.name);
                if (entry.isDirectory()) await walk(current);
                else if (entry.isFile() && entry.name.endsWith(".test.mjs")) files.push(current);
            }
        };
        await walk(target);
    }
    files.sort((a, b) => a.localeCompare(b));
    if (!files.length) throw new Error(`No .test.mjs files found in ${target}.`);
    const discovered: DiscoveredFile[] = [];
    for (const file of files) {
        try {
            const imported = await import(pathToFileURL(file).href) as Record<string, unknown>;
            const moduleDefault = imported.default as TestDescriptor | TestDescriptor[];
            validateTestDescriptors(moduleDefault);
            discovered.push({ file, tests: Array.isArray(moduleDefault) ? moduleDefault : [moduleDefault], hooks: readFileHooks(imported) });
        } catch (error) {
            discovered.push({ file, tests: [], hooks: {}, loadFailure: { error } });
        }
    }
    return discovered;
}

/** The path of the saved list when `--rerun-failed` has nothing to do; undefined when the run must go on. */
async function nothingToRerun(configuration: HostConfiguration): Promise<string | undefined> {
    if (!configuration.rerunFailed) return undefined;
    try {
        const directory = await resolveLogDirectory(configuration);
        if ((await readFailedSelection(directory)).identities.length) return undefined;
        if ((await discover(configuration.testPath)).some((file) => file.loadFailure)) return undefined;
        return path.join(directory, "last-failed.json");
    } catch {
        // The run itself meets the same error and reports it.
        return undefined;
    }
}

function noTestsMessage(configuration: HostConfiguration, noSavedTestHere: boolean): string {
    const detail = configuration.grep === undefined ? "" : ` (--grep ${configuration.grep})`;
    const outside = noSavedTestHere ? " The saved failed tests are not in this folder." : "";
    return `No tests matched the selection in ${configuration.testPath}.${detail}${outside}`;
}

export async function run(configuration: HostConfiguration, attachPort?: number): Promise<number> {
    const timeouts: Timeouts = createHostTimeouts(configuration.timeoutScale);
    const launcher = new TestLauncher(configuration, timeouts);
    const started = new Date().toISOString();
    const startedAtMs = Date.now();
    const jsonLines = configuration.reporter === "json-lines" ? new JsonLinesReporter(configuration.cwd) : undefined;
    const onLogEvent = jsonLines ? (event: TestLogEvent) => jsonLines.testEvent(event) : undefined;
    const results: TestResult[] = [];
    let plan: RunPlan | undefined, session: RunSession | undefined;
    let outputDirectory: string | undefined, log: TestLog | undefined, setupFailure: unknown;
    const human = new HumanReporter({ cwd: configuration.cwd, summaryOnly: configuration.summaryOnly, scrub: (value) => log?.redactor.scrub(value) ?? value });
    let discoveredFileCount = 0, selectedTestCount = 0, runStartEmitted = false;
    let stale: Array<{ file: string; name: string }> = [];
    let savedFileTests: TestsOfFile | undefined, allSavedGone = false, savedNotRun = 0;
    let retainedApp: { pid: number; url: string } | undefined, environmentStop: string | undefined;
    const attached = configuration.attach ? new AttachedSession() : undefined;
    const emptyList = await nothingToRerun(configuration);
    if (emptyList) {
        console.log(`No failed tests are saved in ${emptyList}; nothing to run.`);
        jsonLines?.runStart(started, 0, 0);
        jsonLines?.runEnd(started, new Date().toISOString(), Date.now() - startedAtMs, totals([], false), null, undefined);
        return 0;
    }
    try {
        if (attachPort !== undefined) configuration.port = attachPort;
        let rerunSelection;
        if (!configuration.logFile) {
            outputDirectory = await resolveLogDirectory(configuration);
            if (configuration.rerunFailed) rerunSelection = await readFailedSelection(outputDirectory);
            await prepareLogDirectory(outputDirectory, !configuration.logDirectory);
            if (!configuration.attach) {
                for (const name of TEST_LOG_FILE_NAMES) await fs.writeFile(path.join(outputDirectory, name), "", "utf8");
                configuration.logDirectory = outputDirectory;
            }
            log = new TestLog(path.join(outputDirectory, "tests.log"), onLogEvent);
        } else log = new TestLog(configuration.logFile, onLogEvent);
        log.write({ event: "run-start", startedAt: started, outputDirectory: outputDirectory ?? configuration.logFile, configuration: { testPath: configuration.testPath, cwd: configuration.cwd, attach: configuration.attach, profile: configuration.profile, logFile: configuration.logFile, logDirectory: configuration.logDirectory, rerunFailed: configuration.rerunFailed, retries: configuration.retries ?? 0, testTimeout: configuration.testTimeout, grep: configuration.grep } });

        const files = await discover(configuration.testPath);
        discoveredFileCount = files.length;
        const selected = configuration.testSelection ? await readTestSelection(configuration.testSelection) : undefined;
        const setup = await loadContextSetup(configuration.testSetup);
        if (selected) assertManifestIdentitiesExist(files, selected, configuration.testPath);
        const rerun = selectForRerun(files, rerunSelection);
        stale = rerun.stale;
        savedFileTests = testsOf(files);
        allSavedGone = Boolean(rerunSelection?.identities.length) && stale.length === rerunSelection?.identities.length;
        for (const identity of stale) log.write({ event: "rerun-stale", ...identity });
        plan = RunPlan.build(files, { manifest: selected, rerun: rerun.selected, grep: configuration.grep });
        selectedTestCount = plan.selectedCount;
        if (!selectedTestCount) {
            throw new Error(allSavedGone
                ? "None of the saved failed tests exist any more; the list was cleared. Run the whole suite."
                : noTestsMessage(configuration, rerun.selected?.size === 0));
        }
        if (plan.hasOnly) console.log("Focused run: executing test.only descriptors only.");
        session = new RunSession({ configuration, timeouts, launcher, log, outputDirectory, setup });
        await session.startApp();
        await attached?.start(session.client);
        const testWindow = await session.openTestWindow();
        jsonLines?.runStart(started, discoveredFileCount, selectedTestCount, testWindow.identityInfo);
        runStartEmitted = Boolean(jsonLines);
        if (testWindow.identityInfo) human.testWindow(testWindow.identityInfo);
        const fileState = await runSelectedFiles(session, plan, results);
        environmentStop = fileState.environmentStop;
    } catch (error) {
        if (error instanceof EnvironmentStopError) environmentStop = error.message;
        else setupFailure = error;
    } finally {
        if (attached) ({ setupFailure, environmentStop } = await attached.dispose({ client: session?.currentClient, testWindow: session?.hasTestWindow ? session.testWindow : undefined }, { setupFailure, environmentStop }));
        plan?.markNotRun(results, setupFailure ? errMessage(setupFailure) : environmentStop ?? "The run ended before this test.");
        try {
            if (configuration.keepOpen && !configuration.attach && (results.some(isFailing) || setupFailure)) retainedApp = await launcher.retain();
            else await launcher.stop();
        } catch (error) { setupFailure ??= error; }
        try { launcher.close(); } catch (error) { setupFailure ??= error; }
        if (jsonLines) {
            if (!runStartEmitted) jsonLines.runStart(started, discoveredFileCount, selectedTestCount);
            const redact = (event: TestLogEvent) => (log ? redactEvent(event, log.redactor) : event);
            jsonLines.completeUnreached(plan?.identities() ?? [], results, redact);
        }
        if (outputDirectory) {
            // A run that planned no test keeps the list, except when none of its entries exists any more.
            const rerunList = (plan?.selectedCount || allSavedGone) && savedFileTests ? { testsOf: savedFileTests } : undefined;
            try { ({ savedNotRun } = await writeReports(results, { directory: outputDirectory, target: configuration.testPath, startedAt: started, stale, setupFailure, retainedApp, environmentStop, redactor: log?.redactor, rerunList })); }
            catch (error) { setupFailure ??= error; }
        }
        const runTotals = totals(results, Boolean(setupFailure));
        try { log?.write({ event: "run-summary", startedAt: started, ...runTotals, ...(environmentStop ? { environmentStop } : {}), ...(setupFailure ? { setupFailure: errMessage(setupFailure) } : {}) }); }
        finally { log?.close(); }
        jsonLines?.runEnd(started, new Date().toISOString(), Date.now() - startedAtMs, runTotals, outputDirectory ?? null, log?.redactor.scrub((setupFailure ? errMessage(setupFailure) : environmentStop) ?? ""));
        human.runEnd({ started, results, stale, savedNotRun, outputDirectory, logFile: configuration.logFile, setupFailure, environmentStop, retainedApp });
    }
    return exitCode(results, Boolean(setupFailure), environmentStop);
}
