import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import electronPath from "electron";
import { isWindows } from "../../src/shared/platform.ts";
import { isFailing } from "../../src/test-host/run-summary.ts";
import { DEV_MAIN_PATH, mcpUrl, RUNS_ROOT, TEST_ROOT, TEST_SETUP_PATH } from "./config.mjs";
import { appPorts, packagedTestCommand, prepareProfile } from "./launcher.mjs";
import { attachedRunnerEnvironment, testInstanceEnvironment, writeTestProfileFiles } from "./test-environment.mjs";
import { collectModuleReport } from "./aggregate-report.mjs";
import { writeKeepOpen } from "./keep-open.mjs";

const INTERRUPTED_MESSAGE = "Run interrupted by a termination signal.";

function readCurrentVirtualDesktop() {
    if (!isWindows) throw new Error("The virtual-desktop integration test requires Windows.");
    const output = execFileSync("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops", "/v", "CurrentVirtualDesktop"], { encoding: "utf8", windowsHide: true });
    const match = output.match(/CurrentVirtualDesktop\s+REG_BINARY\s+((?:[0-9a-f]{2}\s*){16})/i);
    if (!match) throw new Error("Could not read a 16-byte CurrentVirtualDesktop registry value.");
    return match[1].replaceAll(/\s/g, "").toLowerCase();
}

export function failureResult(descriptor, message, step) {
    return { ...descriptor, status: "failed", durationMs: 0, failure: { message, step, path: "", response: "" } };
}

const skippedResult = (descriptor, reason) => ({ ...descriptor, status: "skipped", durationMs: 0, skipReason: reason });

/** The results of a stage that does not run: not-run, interrupted or skipped; undefined when it must run. */
export function unrunResults(stage, context) {
    if (context.environmentStop) return stage.tests.map((test) => ({ ...test, status: "not-run", durationMs: 0 }));
    if (context.isInterrupted()) return stage.tests.map((test) => failureResult(test, INTERRUPTED_MESSAGE, "interrupted"));
    if (stage.tests.every((test) => context.skipped.has(test))) return stage.tests.map((test) => skippedResult(test, context.skipped.get(test)));
    return undefined;
}

function printBlock(label, stage, results, startedAt, output) {
    const count = (predicate) => results.filter(predicate).length;
    const skipped = count((result) => result.status === "skipped");
    console.log(`${label} ${stage.id}: finished in ${Math.round((Date.now() - startedAt) / 1000)} s, `
        + `${count((result) => result.status === "passed")} passed, ${count(isFailing)} failed${skipped ? `, ${skipped} skipped` : ""}`);
    if (output?.length) process.stdout.write(output);
}

/**
 * Run one stage in the app of one worker: reset its profile, run the product runner and read its report. It never
 * throws: a failure, crash or launch error is recorded for the tests of this stage. `context.results` gets them;
 * `context.environmentStop` and `context.error` are set for the whole run.
 */
export async function runStage(stage, worker, context) {
    const { options, timeouts, runId, skipped, pool, attachClient } = context;
    const stageDirectory = path.join(RUNS_ROOT, runId, stage.id.replaceAll(/[\\/]/g, path.sep));
    const label = `[w${worker.index}]`;
    const startedAt = Date.now();
    const results = [];
    let output;
    const recordMissing = (message, step, withLog) => {
        const known = new Set(results.filter((item) => item.status !== "skipped").map((item) => `${item.file}\0${item.name}`));
        for (const descriptor of stage.tests) {
            if (known.has(`${descriptor.file}\0${descriptor.name}`)) continue;
            if (skipped.has(descriptor)) { results.push(skippedResult(descriptor, skipped.get(descriptor))); continue; }
            const result = failureResult(descriptor, message, step);
            if (withLog) result.appMainLog = path.join(stageDirectory, "app-main.log");
            results.push(result);
        }
    };
    if (pool.buffered) console.log(`${label} ${stage.id}: started (${stage.tests.length - stage.tests.filter((test) => skipped.has(test)).length} tests)`);

    try {
        await mkdir(stageDirectory, { recursive: true });
        const manifestPath = path.join(stageDirectory, "selection.json");
        await writeFile(manifestPath, `${JSON.stringify({ version: 1, tests: stage.tests.map(({ absoluteFile, name }) => ({ file: absoluteFile, name })) }, null, 2)}\n`, "utf8");
        const profilePath = options.attach ? worker.profileRoot : await prepareProfile(timeouts, { worker, ports: appPorts(worker) });
        const files = options.attach ? undefined : await writeTestProfileFiles(profilePath);
        const env = files ? testInstanceEnvironment(worker, files) : attachedRunnerEnvironment(worker);
        const testFolder = path.join(TEST_ROOT, stage.moduleId);
        const productArgs = ["--profile", worker.profileName, "--profile-dir", profilePath];
        if (options.attach) productArgs.push("--attach");
        productArgs.push("--test-selection", manifestPath, "--test-setup", TEST_SETUP_PATH, "--log-dir", stageDirectory, "--timeout-scale", String(options.timeoutScale));
        if (options.with.length) productArgs.push("--with", options.with.join(","));
        if (!options.attach && options.desktop !== undefined) productArgs.push("--desktop", options.desktop);
        if (!options.attach) productArgs.push("--mcp-port", String(worker.ports.mcp));
        if (!options.attach && context.keepOpenStage === stage.id) productArgs.push("--keep-open");
        let executable = electronPath;
        let args = [DEV_MAIN_PATH, "--test", testFolder, ...productArgs];
        if (options.target === "exe") ({ executable, args } = await packagedTestCommand(options.app, testFolder, productArgs));
        const attachedUnseenModeBaseline = options.attach ? await attachClient.call("main.unseenMode.enabled") : undefined;
        if (options.attach && typeof attachedUnseenModeBaseline !== "boolean") throw new Error("main.unseenMode.enabled did not return a boolean before the attached product run.");
        let exitCode;
        const desktopBefore = options.desktop !== undefined && stage.tests.some((test) => test.requires.includes("virtual-desktop"))
            ? readCurrentVirtualDesktop()
            : undefined;
        try {
            ({ exitCode, output } = await pool.runProduct(executable, args, env));
        } finally {
            if (options.attach) {
                const restoredState = await attachClient.call("main.unseenMode.enabled");
                if (restoredState !== attachedUnseenModeBaseline) {
                    throw new Error(`Attached product runner changed main.unseenMode.enabled from ${attachedUnseenModeBaseline} to ${restoredState}.`);
                }
            }
        }
        if (desktopBefore !== undefined) {
            const desktopAfter = readCurrentVirtualDesktop();
            if (desktopAfter !== desktopBefore) throw new Error(`The integration run changed the current Windows virtual desktop (${desktopBefore} -> ${desktopAfter}).`);
        }
        // A stopped product runner may have written no report.
        if (context.isInterrupted() && !existsSync(path.join(stageDirectory, "report.json"))) {
            recordMissing(INTERRUPTED_MESSAGE, "interrupted", false);
        } else {
            const collected = await collectModuleReport(stageDirectory, stage.tests, {
                name: options.target === "attach" ? "attach" : options.target, attach: options.attach, with: options.with,
            });
            results.push(...collected);
            const productReport = JSON.parse(await readFile(path.join(stageDirectory, "report.json"), "utf8"));
            // Only worker 1 keeps an app open: `--attach` and `test:ui:call` use its port.
            if (productReport.retainedApp && worker.index === 1) await writeKeepOpen({ pid: productReport.retainedApp.pid, url: mcpUrl(worker), profileDir: path.resolve(profilePath), startedAt: new Date().toISOString() });
            if (exitCode === 3 && typeof productReport.environmentStop === "string") context.environmentStop = productReport.environmentStop;
            else if (exitCode === 3) throw new Error("Product runner returned environment-stop code 3 without a report cause.");
            if (exitCode !== 0 && exitCode !== 3 && !collected.some(isFailing)) throw new Error(`Product runner exited with code ${exitCode} without reporting a failure.`);
        }
    } catch (error) {
        context.error ??= error;
        recordMissing(error.message, "product runner setup or launch", true);
    }
    context.results.push(...results);
    if (pool.buffered) printBlock(label, stage, results, startedAt, output);
}
