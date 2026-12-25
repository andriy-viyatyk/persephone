import { mkdir, open, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REQUIREMENT_TAGS, validateRequirements } from "./lib/context.mjs";
import { createTimeouts, DEV_MAIN_PATH, HTTP_FIXTURE_PORT, HTTP_FIXTURE_URL, HTTPS_FIXTURE_PORT, KEEP_OPEN_PATH, LOCK_PATH, MCP_URL, PROFILE_ROOT, REPORT_ROOT, REPOSITORY_ROOT, RUNNER_ROOT, RUNS_ROOT, TEST_ROOT, TEST_SETUP_PATH } from "./lib/config.mjs";
import { APP_PORTS, assertPortsFree, assertProductionBuildAllowed, buildProduction, createLauncher, packagedTestCommand, prepareProfile, refreshFixtures, validateExecutable, verifyDevTarget } from "./lib/launcher.mjs";
import { McpClient } from "./lib/client.mjs";
import { fixtureCertificateFingerprint, startHttpFixtures } from "./lib/http-fixtures.mjs";
import { collectModuleReport, writeAggregateReport } from "./lib/aggregate-report.mjs";
import electronPath from "electron";
import { isWindows } from "../src/shared/platform.ts";
import { automaticRequirementReason, isAutomaticRequirement } from "../src/shared/test-requirements.ts";
import { isWholeFileName } from "../src/shared/test-saved-failures.ts";
import { isFailing } from "../src/test-host/run-summary.ts";

const TEST_GIT_CONFIG_GLOBAL_ENV = "PERSEPHONE_TEST_GIT_CONFIG_GLOBAL";
const GIT_CATALOG_FIXTURE_ROOT = path.join(PROFILE_ROOT, "git-catalogs");

function parseArguments(args) {
    const options = { target: "dev", app: undefined, area: undefined, test: undefined, keepOpen: false, rerunFailed: false, open: false, attach: false, list: false, help: false, with: [], timeoutScale: 1, baseline: undefined, desktop: undefined };
    const seen = new Set();
    for (let index = 0; index < args.length; index += 1) {
        const flag = args[index];
        if (!["--area", "--test", "--keep-open", "--rerun-failed", "--timeout-scale", "--prod", "--app", "--open", "--attach", "--with", "--list", "--baseline", "--desktop", "--help"].includes(flag)) throw new Error(`Unknown option: ${flag}`);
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
    if (options.attach) options.target = "attach";
    if (options.open && ["--area", "--test", "--rerun-failed", "--with", "--keep-open", "--baseline"].some((flag) => seen.has(flag))) {
        throw new Error("--open cannot be combined with --area, --test, --rerun-failed, --with, --keep-open or --baseline.");
    }
    if (options.attach && ["--keep-open", "--prod", "--app"].some((flag) => seen.has(flag))) {
        throw new Error("--attach cannot be combined with --keep-open, --prod or --app.");
    }
    options.selection = { area: options.area, test: options.test, rerunFailed: options.rerunFailed, with: options.with, timeoutScale: options.timeoutScale };
    return options;
}

function renderHelp() {
    console.log("Usage: npm run test:ui -- [--area <prefix,...>] [--test <text>] [--with <tag,...>] [--desktop <number|name>]");
    console.log("--desktop is Windows-only and applies only to owned runs; it cannot be combined with --attach.");
    // Node loads this file with type stripping, which cannot resolve platform-features.ts (its imports have no
    // extension), so the runner checks the platform itself; in the app the rule is desktop.virtualPlacement.
    console.log(isWindows
        ? "Use --with virtual-desktop --desktop 2 to run the Windows placement module on another desktop."
        : "Virtual desktop placement is not available on this platform.");
}

function readCurrentVirtualDesktop() {
    if (!isWindows) throw new Error("The virtual-desktop integration test requires Windows.");
    const output = execFileSync("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\VirtualDesktops", "/v", "CurrentVirtualDesktop"], { encoding: "utf8", windowsHide: true });
    const match = output.match(/CurrentVirtualDesktop\s+REG_BINARY\s+((?:[0-9a-f]{2}\s*){16})/i);
    if (!match) throw new Error("Could not read a 16-byte CurrentVirtualDesktop registry value.");
    return match[1].replaceAll(/\s/g, "").toLowerCase();
}

async function discoverTests() {
    const files = [];
    async function walk(directory) {
        const entries = await readdir(directory, { withFileTypes: true });
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            const absolute = path.join(directory, entry.name);
            if (entry.isDirectory()) await walk(absolute);
            else if (entry.isFile() && entry.name.endsWith(".test.mjs")) files.push(absolute);
        }
    }
    await walk(TEST_ROOT);
    files.sort((a, b) => path.relative(TEST_ROOT, a).localeCompare(path.relative(TEST_ROOT, b)));
    const descriptors = [];
    const ids = new Set();
    for (const file of files) {
        const module = await import(pathToFileURL(file).href);
        if (/\b(navigator|electron)\.clipboard\.read(Text)?\s*\(/.test(await readFile(file, "utf8"))) {
            throw new Error(`Test module ${file} reads the system clipboard; use tests/helpers/clipboard.mjs.`);
        }
        const exported = module.default;
        const list = Array.isArray(exported) ? exported : [exported];
        if (!list.length) throw new Error(`Test module ${file} exports an empty list.`);
        const relativeFile = path.relative(RUNNER_ROOT, file).replaceAll("\\", "/");
        for (const descriptor of list) {
            if (!descriptor || typeof descriptor.name !== "string" || !descriptor.name.trim() || typeof descriptor.run !== "function") {
                throw new Error(`Malformed test descriptor in ${relativeFile}; expected { name, run }.`);
            }
            const requirements = validateRequirements(descriptor.requires, `Test '${descriptor.name}' in ${relativeFile}`);
            const id = `${relativeFile}\0${descriptor.name}`;
            if (ids.has(id)) throw new Error(`Duplicate integration test ID: ${relativeFile} — ${descriptor.name}`);
            ids.add(id);
            const segments = relativeFile.split("/");
            if (segments.length < 4 || segments[0] !== "tests") {
                throw new Error(`Test ${relativeFile} must be under tests/<area>/<module>/<feature>.test.mjs.`);
            }
            descriptors.push({ ...descriptor, requires: requirements, file: relativeFile, absoluteFile: file, area: segments.slice(1, -1).join("/") });
        }
    }
    return descriptors;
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

async function openLock() {
    try { return await open(LOCK_PATH, "wx"); }
    catch (error) {
        if (error.code === "EEXIST") return undefined;
        throw error;
    }
}

/** The owner of the lock; undefined when the file is empty or cannot be read. */
async function readLockOwner() {
    try {
        const owner = JSON.parse(await readFile(LOCK_PATH, "utf8"));
        return Number.isSafeInteger(owner?.pid) && owner.pid > 0 ? owner : undefined;
    } catch { return undefined; }
}

async function acquireLock() {
    let handle = await openLock();
    let owner;
    if (!handle) {
        owner = await readLockOwner();
        if (owner && !pidIsAlive(owner.pid)) {
            await unlink(LOCK_PATH).catch(() => {});
            console.log(`Removed the lock of a run that ended (process ${owner.pid}).`);
            owner = undefined;
            handle = await openLock();
        }
    }
    if (!handle) {
        const since = owner?.startedAt ? ` (lock of ${owner.startedAt})` : "";
        const running = owner ? ` Process ${owner.pid} is running${since}.` : "";
        throw new Error(`Integration runner lock already exists at ${LOCK_PATH}.${running} Confirm no runner is active, then remove the stale lock manually.`);
    }
    await handle.writeFile(`${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`, "utf8");
    return async () => { await handle.close(); await unlink(LOCK_PATH).catch(() => {}); };
}

async function writeKeepOpen(record) {
    await mkdir(REPORT_ROOT, { recursive: true });
    const temporary = `${KEEP_OPEN_PATH}.${process.pid}.${randomUUID()}.tmp`;
    try {
        await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
        await rename(temporary, KEEP_OPEN_PATH);
    } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}

function pidIsAlive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (error) { return error.code === "EPERM"; }
}

async function connectAttach(timeouts) {
    let record;
    try { record = JSON.parse(await readFile(KEEP_OPEN_PATH, "utf8")); }
    catch { throw new Error("No valid retained integration app record; start npm run test:ui -- --open first."); }
    if (typeof record.profileDir !== "string" || !path.isAbsolute(record.profileDir) || path.resolve(record.profileDir) !== path.resolve(PROFILE_ROOT)
        || !Number.isSafeInteger(record.pid) || record.pid <= 0 || !pidIsAlive(record.pid) || record.url !== MCP_URL) {
        throw new Error("The retained integration app record is invalid or does not match this profile; start npm run test:ui -- --open first.");
    }
    const client = new McpClient(MCP_URL, timeouts);
    try { await client.connect({ deadline: Date.now() + timeouts.startup }); }
    catch (error) { await client.close(); throw new Error(`Could not connect to the retained integration app at ${MCP_URL}; start npm run test:ui -- --open first. ${error.message}`); }
    return client;
}

function failureResult(descriptor, message, step) {
    return { ...descriptor, status: "failed", durationMs: 0, failure: { message, step, path: "", response: "" } };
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
    const runnable = selection.filter((descriptor) => !skipped.has(descriptor));
    const results = [];
    const timeouts = createTimeouts(options.timeoutScale);
    const runId = `${startedAt.replaceAll(/[^0-9T]/g, "-")}-${randomUUID()}`;
    let releaseLock;
    let launcher;
    let attachClient;
    let httpServer;
    let profilePath;
    let interrupted = false;
    let environmentStop;
    let openRetained = false;
    let currentChild;
    // A run that another run's lock refuses writes no report and leaves that run's files alone.
    try { releaseLock = await acquireLock(); }
    catch (error) { console.error(error.message); process.exitCode = 1; return; }
    const buildAbort = new AbortController();
    let unhandledFailure = null;
    const stopOnSignal = () => { interrupted = true; buildAbort.abort(); currentChild?.kill(); };
    process.on("SIGINT", stopOnSignal);
    process.on("SIGTERM", stopOnSignal);

    try {
        if (options.attach) {
            attachClient = await connectAttach(timeouts);
            await assertPortsFree([HTTP_FIXTURE_PORT, HTTPS_FIXTURE_PORT]);
            await refreshFixtures(PROFILE_ROOT);
            profilePath = PROFILE_ROOT;
            httpServer = await startHttpFixtures({ closeTimeout: timeouts.shutdown });
        } else {
            if (options.target === "dev") await verifyDevTarget(timeouts);
            if (options.target === "exe") options.app = await validateExecutable(options.app);
            if (options.target === "prod") await assertProductionBuildAllowed();
            profilePath = await prepareProfile(timeouts);
            await writeTestAudioCaptureWav(profilePath);
            if (options.target === "prod") await buildProduction({ signal: buildAbort.signal });
            if (options.open) {
                launcher = createLauncher({ profilePath, timeouts, target: options.target, appPath: options.app });
                await launcher.start();
                if (interrupted) throw new Error("Open run interrupted.");
                await writeKeepOpen({ pid: launcher.child.pid, url: MCP_URL, profileDir: path.resolve(profilePath), startedAt: new Date().toISOString() });
                const target = launcher.detach();
                console.log(`MCP_URL=${target.url}\nIntegration app left open (PID ${target.pid}). Close: npm run test:ui:call -- --close`);
                await launcher.client?.close();
                openRetained = true;
                return;
            }
            httpServer = await startHttpFixtures({ closeTimeout: timeouts.shutdown });
        }
        const byModule = new Map();
        for (const descriptor of selection) {
            const moduleTests = byModule.get(descriptor.area) ?? [];
            moduleTests.push(descriptor);
            byModule.set(descriptor.area, moduleTests);
        }
        const runnableModules = [...byModule].filter(([, tests]) => tests.some((test) => !skipped.has(test)));
        for (const [moduleId, moduleTests] of byModule) {
            if (environmentStop) {
                for (const descriptor of moduleTests) results.push({ ...descriptor, status: "not-run", durationMs: 0 });
                continue;
            }
            if (interrupted) {
                for (const descriptor of moduleTests) results.push(failureResult(descriptor, "Run interrupted by a termination signal.", "interrupted"));
                continue;
            }
            const runnableTests = moduleTests.filter((test) => !skipped.has(test));
            if (!runnableTests.length) {
                for (const descriptor of moduleTests) results.push({ ...descriptor, status: "skipped", durationMs: 0, skipReason: skipped.get(descriptor) });
                continue;
            }

            const stageDirectory = path.join(RUNS_ROOT, runId, moduleId.replaceAll(/[\\/]/g, path.sep));
            await mkdir(stageDirectory, { recursive: true });
            const manifestPath = path.join(stageDirectory, "selection.json");
            await writeFile(manifestPath, `${JSON.stringify({ version: 1, tests: moduleTests.map(({ absoluteFile, name }) => ({ file: absoluteFile, name })) }, null, 2)}\n`, "utf8");

            try {
                if (!options.attach) {
                    profilePath = await prepareProfile(timeouts, { ports: APP_PORTS });
                    await writeTestAudioCaptureWav(profilePath);
                }
                const testGitConfigFile = options.attach ? undefined : await prepareTestGitConfig(profilePath);
                const testAudioCaptureFile = options.attach
                    ? undefined
                    : path.join(profilePath, "test-audio-capture.wav");
                const testFolder = path.join(TEST_ROOT, moduleId);
                const productArgs = ["--profile", "uitest", "--profile-dir", profilePath];
                if (options.attach) productArgs.push("--attach");
                productArgs.push("--test-selection", manifestPath, "--test-setup", TEST_SETUP_PATH, "--log-dir", stageDirectory, "--timeout-scale", String(options.timeoutScale));
                if (options.with.length) productArgs.push("--with", options.with.join(","));
                if (!options.attach && options.desktop !== undefined) productArgs.push("--desktop", options.desktop);
                if (!options.attach) productArgs.push("--mcp-port", "17865");
                if (options.keepOpen && !options.attach && runnableModules.at(-1)?.[0] === moduleId) productArgs.push("--keep-open");
                let executable;
                let args;
                if (options.target === "exe") {
                    ({ executable, args } = await packagedTestCommand(options.app, testFolder, productArgs));
                } else {
                    executable = electronPath;
                    args = [DEV_MAIN_PATH, "--test", testFolder, ...productArgs];
                }
                const attachedUnseenModeBaseline = options.attach ? await attachClient.call("main.unseenMode.enabled") : undefined;
                if (options.attach && typeof attachedUnseenModeBaseline !== "boolean") throw new Error("main.unseenMode.enabled did not return a boolean before the attached product run.");
                let exitCode;
                const desktopBefore = options.desktop !== undefined && moduleTests.some((test) => test.requires.includes("virtual-desktop"))
                    ? readCurrentVirtualDesktop()
                    : undefined;
                try {
                    exitCode = await runProduct(executable, args, (child) => { currentChild = child; }, !options.attach, testAudioCaptureFile, testGitConfigFile);
                } finally {
                    currentChild = undefined;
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
                currentChild = undefined;
                const collected = await collectModuleReport(stageDirectory, moduleTests, {
                    name: options.target === "attach" ? "attach" : options.target, attach: options.attach, with: options.with,
                });
                results.push(...collected);
                const productReport = JSON.parse(await readFile(path.join(stageDirectory, "report.json"), "utf8"));
                if (productReport.retainedApp) await writeKeepOpen({ pid: productReport.retainedApp.pid, url: MCP_URL, profileDir: path.resolve(profilePath), startedAt: new Date().toISOString() });
                if (exitCode === 3 && typeof productReport.environmentStop === "string") environmentStop = productReport.environmentStop;
                else if (exitCode === 3) throw new Error("Product runner returned environment-stop code 3 without a report cause.");
                if (exitCode !== 0 && exitCode !== 3 && !collected.some(isFailing)) throw new Error(`Product runner exited with code ${exitCode} without reporting a failure.`);
            } catch (error) {
                currentChild = undefined;
                unhandledFailure ??= error;
                const known = new Set(results.filter((item) => item.status !== "skipped").map((item) => `${item.file}\0${item.name}`));
                for (const descriptor of moduleTests) if (!known.has(`${descriptor.file}\0${descriptor.name}`)) {
                    if (skipped.has(descriptor)) {
                        results.push({ ...descriptor, status: "skipped", durationMs: 0, skipReason: skipped.get(descriptor) });
                        continue;
                    }
                    const result = failureResult(descriptor, error.message, "product runner setup or launch");
                    result.appMainLog = path.join(stageDirectory, "app-main.log");
                    results.push(result);
                }
            }
        }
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
        try { await httpServer?.close(); }
        catch (error) { unhandledFailure ??= error; console.error(`HTTP fixture cleanup failed: ${error.message}`); }
        await attachClient?.close();
        if (launcher) {
            try {
                const hasFailures = results.some(isFailing) || Boolean(unhandledFailure);
                if (options.keepOpen && hasFailures && !interrupted) {
                    try {
                        if (!launcher.healthy()) await launcher.start();
                        await writeKeepOpen({ pid: launcher.child.pid, url: MCP_URL, profileDir: path.resolve(profilePath), startedAt: new Date().toISOString() });
                        const target = launcher.detach();
                        console.log(`Integration app left open at ${target.url} (PID ${target.pid}). Close: npm run test:ui:call -- --close`);
                        await launcher.client?.close();
                    } catch (error) { unhandledFailure ??= error; await launcher.stop().catch(() => {}); }
                } else if (!openRetained) await launcher.stop();
            } catch (error) { unhandledFailure ??= error; console.error(`App cleanup failed: ${error.message}`); }
        }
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

async function writeTestAudioCaptureWav(profilePath) {
    const sampleRate = 48000;
    const durationSeconds = 4;
    const sampleCount = sampleRate * durationSeconds;
    const dataSize = sampleCount * 2;
    const wav = Buffer.alloc(44 + dataSize);

    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(dataSize, 40);

    const startFrequency = 180;
    const frequencyRange = 1200 - startFrequency;
    const frequencyRate = frequencyRange / durationSeconds;
    for (let index = 0; index < sampleCount; index += 1) {
        const time = index / sampleRate;
        const phase = 2 * Math.PI * (startFrequency * time + 0.5 * frequencyRate * time * time);
        const envelope = 0.6 * (0.75 + 0.25 * Math.sin(2 * Math.PI * 3 * time));
        wav.writeInt16LE(Math.round(Math.sin(phase) * envelope * 32767), 44 + index * 2);
    }

    await writeFile(path.join(profilePath, "test-audio-capture.wav"), wav);
}

async function prepareTestGitConfig(profilePath) {
    const configPath = path.join(profilePath, "test-gitconfig");
    const fixtureDirectory = path.resolve(GIT_CATALOG_FIXTURE_ROOT);
    await mkdir(fixtureDirectory, { recursive: true });
    await writeFile(configPath, "", "utf8");
    const noHooksDirectory = path.join(profilePath, "test-git-no-hooks");
    await mkdir(noHooksDirectory, { recursive: true });
    const fixtureUrl = pathToFileURL(`${fixtureDirectory}${path.sep}`).href;
    const setUrl = (key, value) => execFileSync("git", ["config", "--file", configPath, "--add", key, value], { stdio: "ignore" });
    setUrl(`url.${fixtureUrl}.insteadOf`, "https://catalog.test/");
    // Safety net (2026-12-12): a test once published boards to the real default catalog on GitHub with the user's
    // stored credentials. A test app may push only to the local fixtures: pushInsteadOf takes the longest matching
    // prefix, so catalog.test pushes keep the fixture route and every other remote push goes to a path that does not
    // exist and fails before any network access or credential lookup.
    const blockedPush = pathToFileURL(path.join(profilePath, "push-blocked-outside-test-fixtures")).href;
    setUrl(`url.${fixtureUrl}.pushInsteadOf`, "https://catalog.test/");
    for (const prefix of ["https://", "http://", "ssh://", "git@"]) setUrl(`url.${blockedPush}.pushInsteadOf`, prefix);
    // The system configuration still applies to the app under test. A global value wins over it and a repository's
    // own value wins over this one. The empty credential helper clears the list, so no stored login is used.
    setUrl("commit.gpgsign", "false");
    setUrl("tag.gpgSign", "false");
    setUrl("core.hooksPath", noHooksDirectory.replaceAll("\\", "/"));
    setUrl("credential.helper", "");
    return configPath;
}

async function runProduct(executable, args, onChild, owned, testAudioCaptureFile, testGitConfigFile) {
    // Owned test instances accept the HTTPS fixture's test certificate, and only that one.
    const env = {
        ...process.env,
        PERSEPHONE_TEST_TRUSTED_CERTIFICATES: fixtureCertificateFingerprint(),
        ...(owned ? { PERSEPHONE_TEST_BOARDS_CATALOG_URL: `${HTTP_FIXTURE_URL}/boards-catalog` } : {}),
        ...(owned ? { PERSEPHONE_TEST_UPDATE_URL: `${HTTP_FIXTURE_URL}/update-release/latest` } : {}),
        ...(owned && testAudioCaptureFile ? { PERSEPHONE_TEST_AUDIO_CAPTURE_FILE: testAudioCaptureFile } : {}),
        // A download that receives nothing ends after this limit instead of the product's 180 s.
        ...(owned ? { PERSEPHONE_TEST_GIT_SILENCE_MS: "10000" } : {}),
    };
    if (!owned) delete env.PERSEPHONE_TEST_AUDIO_CAPTURE_FILE;
    if (!owned) delete env.PERSEPHONE_TEST_UPDATE_URL;
    if (!owned) delete env.PERSEPHONE_TEST_GIT_SILENCE_MS;
    if (owned && testGitConfigFile) env[TEST_GIT_CONFIG_GLOBAL_ENV] = testGitConfigFile;
    else delete env[TEST_GIT_CONFIG_GLOBAL_ENV];
    const child = spawn(executable, args, { cwd: REPOSITORY_ROOT, stdio: "inherit", windowsHide: true, env });
    onChild(child);
    return new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(signal ? 1 : code ?? 1));
    });
}

await main();
