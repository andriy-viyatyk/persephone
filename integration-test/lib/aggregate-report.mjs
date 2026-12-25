import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { REPORT_ROOT, RUNNER_ROOT } from "./config.mjs";
import { savedNotRunText, updateSavedFailures } from "../../src/shared/test-saved-failures.ts";
import { isFailing } from "../../src/test-host/run-summary.ts";

export function relativeIdentity(file, name) {
    const relative = path.isAbsolute(file) ? path.relative(RUNNER_ROOT, file) : file;
    const normalized = path.posix.normalize(relative.replaceAll("\\", "/"));
    return `${process.platform === "win32" ? normalized.toLowerCase() : normalized}\0${name}`;
}

/** Shorter waits that ended at their limit are not worth a line in the report. */
const SLOW_WAIT_MS = 5000;

/** A result of a file hook, which stands for its whole file. */
export function isFileHookName(name) {
    return name === "<beforeAll>" || name === "<afterAll>";
}

export async function collectModuleReport(stageDirectory, selected, target) {
    const unreached = (item, message) => {
        const reason = skipReason(item, target);
        return reason
            ? { file: item.file, name: item.name, requires: item.requires, status: "skipped", durationMs: 0, skipReason: reason }
            : { file: item.file, name: item.name, requires: item.requires, status: "failed", durationMs: 0,
                failure: { message, step: "product runner setup or launch", path: "", response: "" }, appMainLog: path.join(stageDirectory, "app-main.log") };
    };
    try {
        const report = JSON.parse(await readFile(path.join(stageDirectory, "report.json"), "utf8"));
        const results = [];
        for (const item of report.results ?? []) {
            const sameFile = (candidate) => path.resolve(candidate.absoluteFile) === path.resolve(item.file);
            let result = selected.find((candidate) => candidate.name === item.name && sameFile(candidate));
            // A failed file hook is no selected test, but it must fail the suite and be saved for a rerun.
            if (!result && item.status === "failed" && isFileHookName(item.name)) {
                const owner = selected.find(sameFile);
                if (owner) result = { file: owner.file, name: item.name, requires: [] };
            }
            if (!result) continue;
            const message = [item.error, ...(item.cleanupErrors ?? []).map((text) => `Cleanup: ${text}`)].filter(Boolean).join("\n");
            const aggregate = { file: result.file, name: result.name, requires: result.requires, status: item.status, durationMs: item.durationMs ?? 0,
                ...(item.skipReason ? { skipReason: item.skipReason } : {}),
                ...(message ? { failure: { message, step: item.step ?? "", path: "", response: "" } } : {}) };
            if (Array.isArray(item.screenshots) && item.screenshots.length) {
                aggregate.failure ??= { message: "Test failed.", step: item.step ?? "", path: "", response: "" };
                const names = [];
                for (const screenshot of item.screenshots) {
                    const source = path.resolve(stageDirectory, screenshot);
                    const filename = `${safe(result.file)}-${safe(result.name)}-${randomUUID()}${path.extname(screenshot)}`;
                    const destination = path.join(REPORT_ROOT, "screenshots", filename);
                    await mkdir(path.dirname(destination), { recursive: true });
                    await copyFile(source, destination);
                    names.push(path.relative(REPORT_ROOT, destination).replaceAll("\\", "/"));
                }
                aggregate.failure.screenshots = names;
            }
            // After a setup failure the product reports the tests it never reached as not-run.
            results.push(report.setupFailure && item.status === "not-run" ? unreached(result, report.setupFailure) : aggregate);
        }
        const present = new Set(results.map((result) => `${result.file}\0${result.name}`));
        const message = report.setupFailure ?? `Product runner exited with code ${report.summary?.failed ? 1 : 0} without reporting every selected identity.`;
        for (const item of selected) if (!present.has(`${item.file}\0${item.name}`)) results.push(unreached(item, message));
        const expired = await readExpiredWaits(stageDirectory);
        for (const result of results) {
            result.target = target.name;
            const expiredWaitMs = expired.get(result.name);
            if (result.status === "passed" && expiredWaitMs >= SLOW_WAIT_MS) result.expiredWaitMs = expiredWaitMs;
        }
        return results;
    } catch (error) {
        return selected.map((item) => {
            const reason = skipReason(item, target);
            return reason
                ? { file: item.file, name: item.name, requires: item.requires, status: "skipped", durationMs: 0, skipReason: reason, target: target.name }
                : { file: item.file, name: item.name, requires: item.requires, status: "failed", durationMs: 0,
                    failure: { message: `Could not read product runner report: ${error.message}`, step: "product runner report", path: "", response: "" },
                    appMainLog: path.join(stageDirectory, "app-main.log"), target: target.name };
        });
    }
}

/** The time that each test of a module spent in waits that ended at their limit. Best effort: it only informs. */
async function readExpiredWaits(stageDirectory) {
    const spent = new Map();
    try {
        let startedAt = 0;
        for (const line of (await readFile(path.join(stageDirectory, "tests.log"), "utf8")).split("\n")) {
            if (!line.includes('"wait-')) continue;
            const event = JSON.parse(line);
            if (event.event === "wait-start") startedAt = Date.parse(event.at);
            else if (event.event === "wait-error") spent.set(event.test, (spent.get(event.test) ?? 0) + Date.parse(event.at) - startedAt);
        }
    } catch { /* No log, no list. */ }
    return spent;
}

function skipReason(item, target) {
    if (target.attach && item.requires?.includes("launch")) return "requires an owned app launch";
    if (item.requires?.some((tag) => tag !== "launch" && tag !== "desktop" && !target.with.includes(tag))) return `requires opt-in tags: ${item.requires.filter((tag) => tag !== "launch" && tag !== "desktop" && !target.with.includes(tag)).join(", ")}`;
    return undefined;
}

/** Compare this run with an earlier `latest.json` (`--baseline <file>`), per file and test name,
 *  for the selected tests only. Without a baseline there is no comparison. */
async function compareWithBaseline(baselinePath, results, selection) {
    if (!baselinePath) return undefined;
    const baseline = JSON.parse(await readFile(baselinePath, "utf8"));
    const current = new Map(results.map((item) => [relativeIdentity(item.file, item.name), item]));
    const selected = new Set(selection.map((item) => relativeIdentity(item.file, item.name)));
    const old = new Map((baseline.results ?? []).map((item) => [relativeIdentity(item.file, item.name), item]));
    const comparison = [];
    for (const [key, before] of old) {
        if (!selected.has(key)) continue;
        const after = current.get(key);
        comparison.push({ file: before.file, name: before.name, baselineStatus: before.status,
            newStatus: after?.status ?? "missing", outcome: !after ? "missing" : before.status === after.status ? "unchanged" : "changed" });
    }
    for (const [key, after] of current) if (!old.has(key)) comparison.push({ file: after.file, name: after.name, baselineStatus: "missing", newStatus: after.status, outcome: "added" });
    return comparison;
}

export async function writeAggregateReport(results, { target, selection, startedAt, baselinePath, environmentStop, tests, runId, root = REPORT_ROOT }) {
    const comparison = await compareWithBaseline(baselinePath, results, selection);
    const failed = results.filter(isFailing);
    const passed = results.filter((item) => item.status === "passed");
    const skipped = results.filter((item) => item.status === "skipped");
    const notRun = results.filter((item) => item.status === "not-run");
    const changed = comparison?.filter((item) => item.outcome !== "unchanged") ?? [];
    const resultOrder = new Map(selection.map((item, index) => [`${item.file}\0${item.name}`, index]));
    results.sort((left, right) => (resultOrder.get(`${left.file}\0${left.name}`) ?? Number.MAX_SAFE_INTEGER) - (resultOrder.get(`${right.file}\0${right.name}`) ?? Number.MAX_SAFE_INTEGER));
    const reportResults = results.map(({ file, name, status, durationMs, requires, skipReason, failure, target: resultTarget, appMainLog, expiredWaitMs }) => ({
        file, name, status, durationMs, ...(expiredWaitMs ? { expiredWaitMs } : {}),
        ...(requires?.length ? { requirements: requires } : {}),
        ...(skipReason ? { skipReason } : {}), ...(failure ? { failure } : {}),
        ...(resultTarget ? { target: resultTarget } : {}), ...(appMainLog ? { appMainLog } : {}),
    }));
    const listFile = path.join(root, "last-failed.json");
    const saved = await readSavedList(listFile);
    const rerun = saved && updateSavedFailures({ saved, results, completed: !environmentStop,
        keyOf: (item) => relativeIdentity(item.file, item.name), testsOf: testsOfFile(tests) });
    const gone = rerun?.gone ?? [];
    const savedNotRun = rerun?.notRun ?? 0;
    // Screenshot paths are relative to `root`; `prefix` leads there from the folder of the written report.
    const render = (prefix) => {
        const shown = (failure) => failure?.screenshots ? { ...failure, screenshots: failure.screenshots.map((file) => `${prefix}${file}`) } : failure;
        const payload = { runAt: startedAt, target, selection, summary: { passed: passed.length, failed: failed.length, skipped: skipped.length, notRun: notRun.length }, ...(environmentStop ? { environmentStop } : {}), ...(savedNotRun ? { savedNotRun } : {}),
            results: reportResults.map((result) => result.failure ? { ...result, failure: shown(result.failure) } : result),
            ...(gone.length ? { gone } : {}),
            ...(comparison ? { baseline: baselinePath, comparison, parity: { unchanged: comparison.length - changed.length, changed: changed.length } } : {}) };
        const lines = ["# Integration test report", "", `Run: ${startedAt}`, `Target: ${target}`, `Passed: ${passed.length}  Failed: ${failed.length}  Skipped: ${skipped.length}  Not run: ${notRun.length}`, ...(environmentStop ? [`Environment stop: ${environmentStop}`, "A not-run test may already have changed state."] : []), ...(comparison ? [`Baseline changes: ${changed.length} (${baselinePath})`] : []), ...(savedNotRun ? [savedNotRunText(savedNotRun)] : []), ""];
        for (const result of results) {
            lines.push(`## ${result.status.toUpperCase()}: ${result.name}`, "", `File: \`${result.file}\``, `Duration: ${result.durationMs} ms`);
            if (result.skipReason) lines.push(`Reason: ${result.skipReason}`);
            if (result.failure) lines.push(`Step: ${result.failure.step}`, "", "Error:", "", fence(result.failure.message));
            if (result.failure?.screenshots) lines.push("Screenshots:", ...shown(result.failure).screenshots.map((file) => `- [${file}](${encodeURI(file)})`));
            if (result.appMainLog) lines.push(`App log: [${result.appMainLog}](${encodeURI(result.appMainLog)})`);
            lines.push("");
        }
        const expired = results.filter((item) => item.expiredWaitMs).sort((a, b) => b.expiredWaitMs - a.expiredWaitMs);
        if (expired.length) lines.push("## Waits that ran to their limit in passed tests", "", "Right for a test that proves that nothing happens; else the wait is wrong and only costs time.", "",
            ...expired.map((item) => `- ${Math.round(item.expiredWaitMs / 1000)} s: ${item.file} — ${item.name}`), "");
        if (gone.length) lines.push("## Saved failures that no longer exist", "", ...gone.map((item) => `- ${item.file} — ${item.name}`), "");
        if (comparison) lines.push("## Baseline comparison", "", ...comparison.map((item) => `- ${item.outcome}: ${item.file} — ${item.name} (${item.baselineStatus} → ${item.newStatus})`), "");
        return { json: `${JSON.stringify(payload, null, 2)}\n`, markdown: `${lines.join("\n")}\n` };
    };
    await mkdir(root, { recursive: true });
    const latest = render("");
    await atomic(path.join(root, "latest.json"), latest.json);
    await atomic(path.join(root, "latest.md"), latest.markdown);
    // The same report under the run's own folder, so a later run does not replace it.
    const runFolder = path.join(root, "runs", runId);
    await mkdir(runFolder, { recursive: true });
    const copy = render("../../");
    await atomic(path.join(runFolder, "report.json"), copy.json);
    await atomic(path.join(runFolder, "report.md"), copy.markdown);
    if (rerun) await atomic(listFile, `${JSON.stringify({ version: 1, failed: rerun.failed }, null, 2)}\n`);
    if (savedNotRun) console.log(savedNotRunText(savedNotRun));
    console.log(`Integration tests: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped${comparison ? `; baseline changes ${changed.length}` : ""}. Reports: ${root}`);
    for (const item of changed) console.log(`BASELINE ${item.outcome}: ${item.file} — ${item.name} (${item.baselineStatus} → ${item.newStatus})`);
    return { passed: passed.length, failed: failed.length, skipped: skipped.length, notRun: notRun.length, changed: changed.length };
}

/** The saved list before this run; undefined when it exists but cannot be read, so that it is not overwritten. */
async function readSavedList(file) {
    try {
        const saved = JSON.parse(await readFile(file, "utf8"));
        if (saved?.version !== 1 || !Array.isArray(saved.failed) || saved.failed.some((id) => typeof id?.file !== "string" || typeof id?.name !== "string")) {
            throw new Error("expected version 1 and a failed array of {file,name}");
        }
        return saved.failed;
    } catch (error) {
        if (error.code === "ENOENT") return [];
        console.warn(`The saved list of failed tests at ${file} was not updated: ${error.message}`);
        return undefined;
    }
}

/** `tests` are all discovered tests, so a file without one no longer exists. */
function testsOfFile(tests) {
    const files = new Map();
    for (const { file, name } of tests) {
        const key = relativeIdentity(file, "");
        files.set(key, [...(files.get(key) ?? []), name]);
    }
    return (file) => files.get(relativeIdentity(file, "")) ?? "gone";
}

async function atomic(file, content) {
    const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(temporary, content, "utf8");
    await rename(temporary, file);
}

function safe(value) { return value.replaceAll(/[\\/]/g, "_").replaceAll(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 100); }
function fence(value) { const longest = Math.max(2, ...[...String(value).matchAll(/`+/g)].map((item) => item[0].length)); const marker = "`".repeat(longest + 1); return `${marker}\n${value}\n${marker}`; }
