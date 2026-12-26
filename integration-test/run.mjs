import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { REQUIREMENT_TAGS } from "./lib/context.mjs";
import { createTimeouts, createWorker, MAX_WORKERS, mcpUrl, REPORT_ROOT, REPOSITORY_ROOT } from "./lib/config.mjs";
import { assertPortsFree, assertProductionBuildAllowed, buildProduction, prepareProfile, refreshFixtures, startRetainedApp, validateExecutable, verifyDevTarget } from "./lib/launcher.mjs";
import { testInstanceEnvironment, writeTestProfileFiles } from "./lib/test-environment.mjs";
import { writeAggregateReport } from "./lib/aggregate-report.mjs";
import { discoverTests } from "./lib/discovery.mjs";
import { planStages, runPlan } from "./lib/schedule.mjs";
import { failureResult, runStage, unrunResults } from "./lib/module-run.mjs";
import { createWorkerPool } from "./lib/workers.mjs";
import { describeFreeMemory, hasMemoryForApp, readFreeMemory, workersThatFit } from "./lib/memory.mjs";
import { connectAttach, writeKeepOpen } from "./lib/keep-open.mjs";
import { acquireLock } from "./lib/lock.mjs";
import { isWindows } from "../src/shared/platform.ts";
import { automaticRequirementReason, isAutomaticRequirement } from "../src/shared/test-requirements.ts";
import { isWholeFileName } from "../src/shared/test-saved-failures.ts";

function parseArguments(args) {
    const options = { target: "dev", app: undefined, area: undefined, test: undefined, keepOpen: false, rerunFailed: false, open: false, attach: false, list: false, help: false, with: [], timeoutScale: 1, baseline: undefined, desktop: undefined, workers: 1, timeoutScaleGiven: false };
    const seen = new Set();
    for (let index = 0; index < args.length; index += 1) {
        const flag = args[index];
        if (!["--area", "--test", "--keep-open", "--rerun-failed", "--timeout-scale", "--prod", "--app", "--open", "--attach", "--with", "--list", "--baseline", "--desktop", "--workers", "--help"].includes(flag)) throw new Error(`Unknown option: ${flag}`);
        if (seen.has(flag)) throw new Error(`Duplicate option: ${flag}`);
        seen.add(flag);
        if (flag === "--prod") { options.target = "prod"; continue; }
        if (flag === "--help") { options.help = true; continue; }
        if (flag === "--open" || flag === "--attach" || flag === "--keep-open" || flag === "--rerun-failed" || flag === "--list") {
            const key = { "--open": "open", "--attach": "attach", "--keep-open": "keepOpen", "--rerun-failed": "rerunFailed", "--list": "list" }[flag];
            options[key] = true;
            continue;
        }
        const value = args[++index];
        if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}.`);
        if (flag === "--app") { options.target = "exe"; options.app = path.resolve(value); }
        else if (flag === "--area") {
            const areas = value.split(",").map((area) => area.trim());
            if (areas.some((area) => !area)) throw new Error("--area requires one or more non-empty comma-separated path prefixes.");
            if (new Set(areas).size !== areas.length) throw new Error("--area contains duplicate path prefixes.");
            options.area = areas;
        }
        else if (flag === "--test") options.test = value;
        else if (flag === "--desktop") options.desktop = value;
        else if (flag === "--baseline") {
            options.baseline = path.resolve(value);
            if (!existsSync(options.baseline)) throw new Error(`--baseline file not found: ${options.baseline}`);
        }
        else if (flag === "--timeout-scale") {
            const scale = Number(value);
            if (!Number.isFinite(scale) || scale <= 0) throw new Error("--timeout-scale must be a positive finite number.");
            options.timeoutScale = scale;
            options.timeoutScaleGiven = true;
        } else if (flag === "--workers") {
            const workers = Number(value);
            if (!/^\d+$/.test(value) || workers < 1 || workers > MAX_WORKERS) throw new Error(`--workers must be an integer from 1 to ${MAX_WORKERS}.`);
            options.workers = workers;
        } else {
            if (!value.trim()) throw new Error("--with requires a comma-separated list of tags.");
            const tags = value.split(",").map((tag) => tag.trim());
            if (tags.some((tag) => !tag)) throw new Error("--with contains an empty tag.");
            if (new Set(tags).size !== tags.length) throw new Error("--with contains duplicate tags.");
            if (tags.includes("published-board-checkout")) throw new Error("--with published-board-checkout is not allowed; the wrapper enables it when the boards checkout exists.");
            const invalid = tags.filter((tag) => !REQUIREMENT_TAGS.includes(tag) || tag === "launch" || isAutomaticRequirement(tag));
            if (invalid.length) throw new Error(`Unknown or automatic --with tag: ${invalid.join(", ")}. Allowed tags: ${REQUIREMENT_TAGS.filter((tag) => tag !== "launch" && !isAutomaticRequirement(tag)).join(", ")}.`);
            options.with = tags;
        }
    }
    if (seen.has("--prod") && seen.has("--app")) throw new Error("--prod and --app are mutually exclusive.");
    if (options.open && options.attach) throw new Error("--open and --attach cannot be combined.");
    if (options.attach && options.desktop !== undefined) throw new Error("--attach cannot be combined with --desktop.");
    if (options.desktop !== undefined && !options.with.includes("virtual-desktop")) throw new Error("--desktop requires --with virtual-desktop.");
    if (options.with.includes("virtual-desktop") && options.desktop === undefined) throw new Error("--with virtual-desktop requires --desktop <selector>.");
    if (options.help && args.length > 1) throw new Error("--help cannot be combined with other options.");
    if (options.list && ["--open", "--keep-open", "--rerun-failed"].some((flag) => seen.has(flag))) {
        throw new Error("--list cannot be combined with --open, --keep-open or --rerun-failed.");
    }
    if ((options.attach || options.open) && seen.has("--workers")) throw new Error("--workers cannot be combined with --attach or --open.");
    if (options.attach) options.target = "attach";
    if (options.open && ["--area", "--test", "--rerun-failed", "--with", "--keep-open", "--baseline"].some((flag) => seen.has(flag))) {
        throw new Error("--open cannot be combined with --area, --test, --rerun-failed, --with, --keep-open or --baseline.");
    }
    if (options.attach && ["--keep-open", "--prod", "--app"].some((flag) => seen.has(flag))) {
        throw new Error("--attach cannot be combined with --keep-open, --prod or --app.");
    }
    return options;
}

function renderHelp() {
    console.log("Usage: npm run test:ui -- [--area <prefix,...>] [--test <text>] [--with <tag,...>] [--desktop <number|name>] [--workers <n>]");
    console.log(`--workers runs modules in up to ${MAX_WORKERS} test apps at the same time; without --timeout-scale the scale is then 2.`);
    console.log("--desktop is Windows-only and applies only to owned runs; it cannot be combined with --attach.");
    console.log("--open starts a test instance and leaves it running; --attach runs the selected tests against it.");
    // Node loads this file with type stripping, which cannot resolve platform-features.ts (its imports have no
    // extension), so the runner checks the platform itself; in the app the rule is desktop.virtualPlacement.
    console.log(isWindows
        ? "Use --with virtual-desktop --desktop 2 to run the Windows placement module on another desktop."
        : "Virtual desktop placement is not available on this platform.");
}

async function selectTests(options, discovered) {
    let selection = discovered;
    selection = filterByArea(options, selection);
    if (options.test !== undefined) selection = selection.filter((test) => test.name.includes(options.test));
    if (options.rerunFailed) {
        const filename = path.join(REPORT_ROOT, "last-failed.json");
        let saved;
        try { saved = JSON.parse(await readFile(filename, "utf8")); }
        catch (error) { throw new Error(`Cannot read --rerun-failed selection at ${filename}: ${error.message}`); }
        if (saved?.version !== 1 || !Array.isArray(saved.failed) || saved.failed.some((id) => typeof id?.file !== "string" || typeof id?.name !== "string")) {
            throw new Error(`Invalid --rerun-failed file: ${filename} must contain version 1 and a failed array of {file,name}.`);
        }
        if (!saved.failed.length) return [];
        // A saved whole-file name stands for every test of its file.
        const failedIds = new Set(saved.failed.flatMap((id) => {
            const fileTests = isWholeFileName(id.name) ? discovered.filter((test) => test.file === id.file) : [];
            return (fileTests.length ? fileTests : [id]).map((test) => `${test.file}\0${test.name}`);
        }));
        const knownIds = new Set(discovered.map((test) => `${test.file}\0${test.name}`));
        const gone = [...failedIds].filter((id) => !knownIds.has(id));
        if (gone.length) console.warn(`Gone failed test IDs (no longer present): ${gone.map((id) => id.replace("\0", " — ")).join(", ")}`);
        const currentFailed = [...failedIds].filter((id) => knownIds.has(id));
        if (!currentFailed.length) {
            await writeFile(filename, `${JSON.stringify({ version: 1, failed: [] }, null, 2)}\n`, "utf8");
            throw new Error("None of the saved failed tests exist any more; the list was cleared. Run the whole suite.");
        }
        const currentFailedSet = new Set(currentFailed);
        selection = selection.filter((test) => currentFailedSet.has(`${test.file}\0${test.name}`));
    }
    if (!selection.length) throw new Error("No integration tests matched the requested selection.");
    return selection;
}

function areaMatches(testArea, prefix) {
    return testArea === prefix || testArea.startsWith(`${prefix}/`);
}

function filterByArea(options, tests) {
    if (!options.area) return tests;
    const knownModules = [...new Set(tests.map((test) => test.area))].sort();
    const unmatched = options.area.filter((prefix) => !tests.some((test) => areaMatches(test.area, prefix)));
    if (unmatched.length) throw new Error(`--area path prefix matched no tests: ${unmatched.join(", ")}. Known module IDs: ${knownModules.join(", ") || "(none)"}.`);
    return tests.filter((test) => options.area.some((prefix) => areaMatches(test.area, prefix)));
}

function renderTestList(tests, options) {
    const roots = new Map();
    for (const descriptor of tests) {
        let level = roots;
        const segments = descriptor.area.split("/");
        let prefix = "";
        for (const segment of segments) {
            prefix = prefix ? `${prefix}/${segment}` : segment;
            if (!level.has(segment)) level.set(segment, { id: prefix, tests: [], children: new Map() });
            const node = level.get(segment);
            node.tests.push(descriptor);
            level = node.children;
        }
    }
    const skippedCount = (items) => items.filter((descriptor) => classify(descriptor, options)).length;
    console.log("Integration test modules:");
    function print(level, depth = 0) {
        for (const node of [...level.values()].sort((a, b) => a.id.localeCompare(b.id))) {
            console.log(`${"  ".repeat(depth)}${node.id} (${node.tests.length} tests, ${skippedCount(node.tests)} skipped by requirements)`);
            print(node.children, depth + 1);
        }
    }
    print(roots);
    for (const descriptor of tests) {
        const reason = automaticRequirementReason(descriptor.requires, isWindows);
        if (reason) console.log(`  SKIPPED ${descriptor.file}: ${descriptor.name} — ${reason}`);
    }
    console.log(`Total: ${tests.length} tests, ${skippedCount(tests)} skipped by requirements.`);
}

function classify(descriptor, options) {
    const automaticReason = automaticRequirementReason(descriptor.requires, isWindows);
    if (automaticReason) return automaticReason;
    if (descriptor.requires.includes("published-board-checkout") && !options.boardsCheckoutAvailable) {
        return `boards checkout not found at ${options.boardsDirectory}; set PERSEPHONE_BOARDS_DIR to its boards folder`;
    }
    if (options.attach && descriptor.requires.includes("launch")) return "needs a launched app (not available with --attach)";
    const missing = descriptor.requires.filter((tag) => tag !== "launch" && tag !== "desktop" && !isAutomaticRequirement(tag) && !options.with.includes(tag));
    return missing.length ? `missing opt-in: ${missing.join(", ")}` : null;
}

/** How many workers run: what was asked for, lowered to what the free memory holds. */
async function decideWorkerCount(requested) {
    if (requested === 1) return 1;
    const free = await readFreeMemory();
    const count = workersThatFit(free, requested);
    console.log(`--workers ${requested}: ${describeFreeMemory(free)}: enough for ${count} test app${count === 1 ? "" : "s"}. Running ${count} worker${count === 1 ? "" : "s"}.`);
    return count;
}

async function hasMemoryForNextStage(worker) {
    const free = await readFreeMemory();
    if (hasMemoryForApp(free)) return true;
    console.log(`[w${worker.index}] Memory is low (${describeFreeMemory(free)}). This worker takes no more modules.`);
    return false;
}

async function main() {
    let options;
    try { options = parseArguments(process.argv.slice(2)); }
    catch (error) { console.error(error.message); process.exitCode = 2; return; }

    const startedAt = new Date().toISOString();
    if (options.help) { renderHelp(); return; }
    if (options.desktop !== undefined) {
        if (!isWindows) {
            console.error("--desktop: virtual desktop placement is available only on Windows.");
            process.exitCode = 2;
            return;
        }
    }
    let selection = [];
    let discovered = [];
    try {
        options.boardsDirectory = process.env.PERSEPHONE_BOARDS_DIR !== undefined
            ? path.resolve(process.env.PERSEPHONE_BOARDS_DIR)
            : path.resolve(REPOSITORY_ROOT, "..", "persephone-boards", "boards");
        options.boardsCheckoutAvailable = existsSync(options.boardsDirectory);
        if (options.boardsCheckoutAvailable && !options.with.includes("published-board-checkout")) {
            options.with.push("published-board-checkout");
        }
        if (!options.open) {
            discovered = await discoverTests();
            if (options.list) {
                const listed = filterByArea(options, discovered);
                renderTestList(listed, options);
                return;
            }
            selection = await selectTests(options, discovered);
        }
    } catch (error) { console.error(error.message); process.exitCode = 1; return; }
    if (options.rerunFailed && selection.length === 0) {
        console.log("No failed tests are saved; nothing to run.");
        return;
    }

    const skipped = new Map(selection.map((descriptor) => [descriptor, classify(descriptor, options)]).filter(([, reason]) => reason));
    const results = [];
    const runId = `${startedAt.replaceAll(/[^0-9T]/g, "-")}-${randomUUID()}`;
    let releaseLock;
    let attachClient;
    let pool;
    let context;
    let interrupted = false;
    let unhandledFailure = null;
    // A run that another run's lock refuses writes no report and leaves that run's files alone.
    try { releaseLock = await acquireLock(); }
    catch (error) { console.error(error.message); process.exitCode = 1; return; }
    const buildAbort = new AbortController();
    const stopOnSignal = () => { interrupted = true; buildAbort.abort(); pool?.stopAll(); };
    process.on("SIGINT", stopOnSignal);
    process.on("SIGTERM", stopOnSignal);

    try {
        const count = options.open ? 1 : await decideWorkerCount(options.workers);
        const workers = Array.from({ length: count }, (_, index) => createWorker(index + 1));
        const [first] = workers;
        if (count > 1 && !options.timeoutScaleGiven) {
            options.timeoutScale = 2;
            console.log(`Running ${count} workers: --timeout-scale 2 (give --timeout-scale to change it).`);
        }
        const timeouts = createTimeouts(options.timeoutScale);
        pool = createWorkerPool({ buffered: count > 1, shutdownTimeout: timeouts.shutdown });
        if (options.attach) {
            attachClient = await connectAttach(timeouts);
            await assertPortsFree([first.ports.http, first.ports.https]);
            await refreshFixtures(first.profileRoot);
            await pool.startFixtures(first);
        } else {
            if (options.target === "dev") await verifyDevTarget(timeouts);
            if (options.target === "exe") options.app = await validateExecutable(options.app);
            if (options.target === "prod") await assertProductionBuildAllowed();
            // This checks the ports and the pipe of every worker before anything starts.
            const profilePaths = [];
            for (const worker of workers) profilePaths.push(await prepareProfile(timeouts, { worker }));
            if (options.target === "prod") await buildProduction({ signal: buildAbort.signal });
            if (options.open) {
                const files = await writeTestProfileFiles(profilePaths[0]);
                const app = await startRetainedApp({ timeouts, target: options.target, appPath: options.app, profilePath: profilePaths[0],
                    env: testInstanceEnvironment(first, files), writeRecord: writeKeepOpen, isInterrupted: () => interrupted });
                console.log(`MCP_URL=${mcpUrl(first)}\nIntegration app left open (PID ${app.pid}). Close: npm run test:ui:call -- --close`);
                return;
            }
            for (const worker of workers) await pool.startFixtures(worker);
        }
        const plan = planStages(selection, { workers: count, isSkipped: (test) => skipped.has(test), keepOpen: options.keepOpen });
        context = { options, timeouts, runId, skipped, pool, attachClient, results, keepOpenStage: plan.keepOpenStage,
            environmentStop: undefined, error: null, isInterrupted: () => interrupted };
        const record = (stage) => { results.push(...unrunResults(stage, context)); };
        await runPlan(plan, workers, {
            record,
            run: async (stage, worker) => {
                const unrun = unrunResults(stage, context);
                if (unrun) results.push(...unrun);
                else await runStage(stage, worker, context);
            },
            stopped: () => interrupted || context.environmentStop !== undefined,
            mayContinue: hasMemoryForNextStage,
        });
    } catch (error) {
        unhandledFailure = error;
        if (options.open) process.exitCode = 1;
        if (!options.open) {
            const reported = new Set(results.map((result) => `${result.file}\0${result.name}`));
            for (const descriptor of selection) {
                if (reported.has(`${descriptor.file}\0${descriptor.name}`)) continue;
                const reason = skipped.get(descriptor);
                results.push(reason ? { ...descriptor, status: "skipped", durationMs: 0, skipReason: reason } : failureResult(descriptor, error.message, options.attach ? "attach preflight" : "preflight"));
            }
        }
    } finally {
        unhandledFailure ??= context?.error ?? null;
        const environmentStop = context?.environmentStop;
        try { await pool?.close(); }
        catch (error) { unhandledFailure ??= error; console.error(`HTTP fixture cleanup failed: ${error.message}`); }
        await attachClient?.close();
        if (!options.open && results.length) {
            try {
                const summary = await writeAggregateReport(results, { target: options.target, selection: selection.map(({ file, name }) => ({ file, name })), startedAt, baselinePath: options.baseline, environmentStop, tests: discovered, runId });
                if (environmentStop) process.exitCode = 3;
                else if (summary.failed || summary.changed || unhandledFailure) process.exitCode = 1;
            } catch (error) { console.error(`Could not write integration reports: ${error.message}`); process.exitCode = 1; }
        }
        if (environmentStop) console.error(`Environment stop: ${environmentStop}`);
        if (unhandledFailure) { console.error(unhandledFailure.message); process.exitCode ??= 1; }
        await releaseLock?.();
        process.off("SIGINT", stopOnSignal);
        process.off("SIGTERM", stopOnSignal);
    }
}

await main();
