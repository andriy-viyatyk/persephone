import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closePage } from "../../editors/helpers.mjs";
import { confirmedCall, createLocalToolset, dataPath } from "../../helpers/catalog-items.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { answeredCall, closeSecondWindow, holdManifest, holdScript, openSecondWindow, processGone, startedPid, waitStarted } from "../helpers.mjs";

const HUB_ID = "tools-hub-page";
const HUB_EDITOR = "tools-hub-view";
const TOOLSET_EDITOR = "toolset-view";

async function openHub(ctx) {
    const pagesBefore = await ctx.app.pages.all;
    const existed = pagesBefore.some((page) => page.id === HUB_ID);
    const previousTab = existed ? await ctx.app.pages[HUB_ID].editor.activeTab : undefined;
    await ctx.app.pages.showToolsHubPage({ tab: "tools" });
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (pages) => pages.some((page) => page.id === HUB_ID && page.editor === HUB_EDITOR),
    );
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages[HUB_ID].editor.activeTab,
        (activeTab) => activeTab === "tools",
    );
    return { existed, previousTab };
}

async function closeHub(ctx, ownership) {
    if (!ownership) return;
    if (ownership.existed) {
        try {
            if (ownership.previousTab) await ctx.app.pages[HUB_ID].editor.setTab(ownership.previousTab);
        } catch {
            // Preserve the test result if restoring the prior tab fails.
        }
        return;
    }
    try {
        await closePage(ctx, HUB_ID);
    } catch {
        // Preserve the test result; the runner also cleans up test-owned pages.
    }
}

async function closeNewPages(ctx, initialPageIds) {
    const pages = await ctx.app.pages.all;
    for (const page of pages) {
        if (initialPageIds.has(page.id) || page.id === HUB_ID) continue;
        try {
            await closePage(ctx, page.id);
        } catch {
            // Continue closing the remaining pages if one page cannot be closed.
        }
    }
}

async function removeFixtureDirectory(ctx, folder) {
    try {
        await ctx.app.fs.removeDir(folder, true);
    } catch {
        // A missing fixture directory is already clean.
    }
}

async function cancelPendingDialog(ctx) {
    try {
        await ctx.call("dialogs[0].cancel", [], { dialog: true });
    } catch {
        // There may be no pending dialog.
    }
}

async function createToolsetFixture(ctx, relativeFolder, name, manifest, scripts = {}) {
    const folder = ctx.fixture(relativeFolder);
    const root = path.join(folder, name);
    await removeFixtureDirectory(ctx, folder);
    await ctx.app.fs.mkdir(root);
    await ctx.app.fs.write(path.join(root, "tools-manifest.json"), JSON.stringify(manifest, null, 2));
    for (const [filename, source] of Object.entries(scripts)) {
        await ctx.app.fs.write(path.join(root, filename), source);
    }
    return { folder, root };
}

function validManifest(name) {
    return {
        schemaVersion: 1,
        name,
        tools: [
            { name: "echo", description: "Echo fixture args", command: "node echo.js" },
            { name: "fail", description: "Return a fixture process failure", command: "node fail.js" },
        ],
    };
}

const echoScript = `let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
    const args = JSON.parse(input || "{}");
    process.stdout.write("##PERSEPHONE_RESULT##" + JSON.stringify({ received: args }) + "\\n");
});
`;

const failScript = `process.stderr.write("fixture failure\\n");
process.exitCode = 7;
`;

async function registerToolset(ctx, name, folder) {
    const pending = await ctx.call("tools.createToolset", [name, folder], { dialog: true });
    ctx.expect(pending.pending).toBe(true);
    const title = await ctx.waitFor(
        (activeContext) => activeContext.call("dialogs[0].title", [], { dialog: true }).catch(() => ""),
        (value) => value === "Register this toolset?",
    );
    ctx.expect(title).toBe("Register this toolset?");
    ctx.expect(await ctx.call("dialogs[0].toolsetName", [], { dialog: true })).toBe(name);
    const expectedRoot = path.join(folder, name);
    ctx.expect(await ctx.call("dialogs[0].toolsetRoot", [], { dialog: true })).toBe(expectedRoot);
    ctx.expect(await ctx.call("dialogs[0].buttons", [], { dialog: true })).toEqual(["Cancel", "Register toolset"]);
    await ctx.call("dialogs[0].click", ["Register toolset"], { dialog: true });
    return expectedRoot;
}

async function openToolsetEditor(ctx, name, initialPageIds, cleanupState) {
    const hubOwnership = await openHub(ctx);
    cleanupState.hubOwnership = hubOwnership;
    await ctx.app.window.screen.click(`text=${JSON.stringify(name)}`);
    const pages = await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (current) => current.some((page) => !initialPageIds.has(page.id) && page.editor === TOOLSET_EDITOR),
    );
    const toolsetPage = pages.find((page) => !initialPageIds.has(page.id) && page.editor === TOOLSET_EDITOR);
    await ctx.app.pages.showPage(toolsetPage.id);
    return { hubOwnership, toolsetPage };
}

async function cleanupToolsetTest(ctx, state) {
    await cancelPendingDialog(ctx);
    try {
        await closeNewPages(ctx, state.initialPageIds);
    } finally {
        try {
            await closeHub(ctx, state.hubOwnership);
        } finally {
            try {
                await ctx.app.tools.unregisterToolset(state.root);
            } catch {
                // Preserve the test result when the fixture was never registered.
            } finally {
                await removeFixtureDirectory(ctx, state.folder);
            }
        }
    }
}

async function expectRegistryRestored(ctx, beforeTools, name) {
    const afterTools = await ctx.waitFor(
        (activeContext) => activeContext.app.tools.search(""),
        (result) => !result.tools.some((tool) => tool.toolset === name || tool.id.startsWith(`${name}/`)),
    );
    ctx.expect(afterTools.tools.some((tool) => tool.toolset === name || tool.id.startsWith(`${name}/`))).toBe(false);
    ctx.expect(afterTools).toEqual(beforeTools);
}

/** A registered toolset with the one `hold` tool, and the state its cleanup needs. */
async function holdFixture(ctx, relativeFolder, name) {
    const folder = ctx.fixture(relativeFolder);
    const root = path.join(folder, name);
    const state = { folder, root, initialPageIds: new Set((await ctx.app.pages.all).map((page) => page.id)) };
    await createToolsetFixture(ctx, relativeFolder, name, JSON.parse(holdManifest(name)), { "hold.cjs": holdScript });
    return state;
}

/** The outcome of a call that is awaited later: its result, or the error text. */
const later = (call) => call.then((value) => ({ value }), (error) => ({ error: String(error) }));

const trustFile = (ctx) => path.join(dataPath(ctx), "trustedTools.txt");
const trustLines = (ctx) => readFileSync(trustFile(ctx), "utf8").split(/\r?\n/).filter(Boolean);

/** Restart with `write` done on the list file, and put the file back afterwards. */
async function restoreTrustFile(ctx, original) {
    await ctx.restartApp(() => {
        if (original === undefined) rmSync(trustFile(ctx), { force: true });
        else writeFileSync(trustFile(ctx), original);
    });
}

export default [
    test("registered toolset is found by search and execute returns structured success and failure results", async (ctx) => {
        const name = "AgentToolsProbe";
        const folder = ctx.fixture("us-2073/execute");
        const root = path.join(folder, name);
        const initialPageIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        const beforeTools = await ctx.app.tools.search("");
        const cleanupState = { folder, root, initialPageIds };
        try {
            await createToolsetFixture(
                ctx,
                "us-2073/execute",
                name,
                validManifest(name),
                { "echo.js": echoScript, "fail.js": failScript },
            );
            await registerToolset(ctx, name, folder);

            const found = await ctx.waitFor(
                (activeContext) => activeContext.app.tools.search(name),
                (result) => result.tools.some((tool) => tool.id === `${name}/echo`)
                    && result.tools.some((tool) => tool.id === `${name}/fail`),
            );
            ctx.expect(found.tools.some((tool) => tool.id === `${name}/echo`)).toBe(true);
            ctx.expect(found.tools.some((tool) => tool.id === `${name}/fail`)).toBe(true);

            const args = { value: "fixture input", count: 3 };
            const success = await ctx.app.tools.execute(`${name}/echo`, args);
            ctx.expect(success.ok).toBe(true);
            ctx.expect(success.toolId).toBe(`${name}/echo`);
            ctx.expect(success.toolsetRoot).toBe(root);
            ctx.expect(success.result).toEqual({ received: args });

            const failure = await ctx.app.tools.execute(`${name}/fail`, { value: "failure case" });
            ctx.expect(failure.ok).toBe(false);
            ctx.expect(failure.toolId).toBe(`${name}/fail`);
            ctx.expect(failure.toolsetRoot).toBe(root);
            ctx.expect(failure.error).toContain("Tool exited with code 7.");
            ctx.expect(failure.exitCode).toBe(7);
            ctx.expect(failure.stderr).toContain("fixture failure");
        } finally {
            await cleanupToolsetTest(ctx, cleanupState);
        }
        await expectRegistryRestored(ctx, beforeTools, name);
    }),

    test("toolset editor shows a valid toolset and opens its execution log", async (ctx) => {
        const name = "AgentToolsEditorProbe";
        const folder = ctx.fixture("us-2073/editor");
        const root = path.join(folder, name);
        const initialPages = await ctx.app.pages.all;
        const initialPageIds = new Set(initialPages.map((page) => page.id));
        const beforeTools = await ctx.app.tools.search("");
        const cleanupState = { folder, root, initialPageIds };
        try {
            await createToolsetFixture(
                ctx,
                "us-2073/editor",
                name,
                validManifest(name),
                { "echo.js": echoScript, "fail.js": failScript },
            );
            await registerToolset(ctx, name, folder);
            const success = await ctx.app.tools.execute(`${name}/echo`, { value: "log entry" });
            ctx.expect(success.ok).toBe(true);
            ctx.expect(success.result).toEqual({ received: { value: "log entry" } });

            const opened = await openToolsetEditor(ctx, name, initialPageIds, cleanupState);
            const toolsetPageId = opened.toolsetPage.id;
            const editor = ctx.app.pages[toolsetPageId].editor;
            ctx.expect(await editor.$help).toBeTruthy();
            ctx.expect(await editor.toolsetRoot).toBe(root);
            ctx.expect(await editor.toolsetName).toBe(name);
            ctx.expect(await editor.registered).toBe(true);
            ctx.expect(await editor.valid).toBe(true);
            ctx.expect(await editor.errors).toEqual([]);

            const snapshot = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot(),
                (value) => value.includes(name) && value.includes("echo")
                    && value.includes("Open Folder") && value.includes("Open Log"),
            );
            ctx.expect(snapshot).toContain(name);
            ctx.expect(snapshot).toContain("echo");
            ctx.expect(snapshot).toContain("Open Folder");
            ctx.expect(snapshot).toContain("Open Log");

            await editor.openLog();
            const pagesWithLog = await ctx.waitFor(
                (activeContext) => activeContext.app.pages.all,
                (pages) => pages.some((page) => !initialPageIds.has(page.id) && page.title === "tools-execution.log"),
            );
            const logPage = pagesWithLog.find((page) => !initialPageIds.has(page.id) && page.title === "tools-execution.log");
            const logContent = await ctx.waitFor(
                (activeContext) => activeContext.callText(
                    `pages[${JSON.stringify(logPage.id)}].content`,
                    [],
                    { maxLength: 2000000 },
                ),
                (value) => value.includes(`${name}/echo`),
            );
            ctx.expect(logContent).toContain(`${name}/echo`);
        } finally {
            await cleanupToolsetTest(ctx, cleanupState);
        }
        await expectRegistryRestored(ctx, beforeTools, name);
    }),

    test("invalid registered manifest shows the toolset editor error state", async (ctx) => {
        const name = "AgentToolsInvalid";
        const invalidManifest = {
            schemaVersion: 1,
            name,
            tools: [
                {
                    name: "invalid-schema",
                    description: "Tool with an invalid input schema",
                    command: "node missing.js",
                    inputSchema: "not an object",
                },
            ],
        };
        const folder = ctx.fixture("us-2073/invalid");
        const root = path.join(folder, name);
        const initialPageIds = new Set((await ctx.app.pages.all).map((page) => page.id));
        const beforeTools = await ctx.app.tools.search("");
        const cleanupState = { folder, root, initialPageIds };
        try {
            await createToolsetFixture(ctx, "us-2073/invalid", name, invalidManifest);
            await registerToolset(ctx, name, folder);
            const opened = await openToolsetEditor(ctx, name, initialPageIds, cleanupState);

            const editor = ctx.app.pages[opened.toolsetPage.id].editor;
            ctx.expect(await editor.$help).toBeTruthy();
            ctx.expect(await editor.toolsetRoot).toBe(root);
            ctx.expect(await editor.toolsetName).toBe(name);
            ctx.expect(await editor.registered).toBe(true);
            ctx.expect(await editor.valid).toBe(false);
            const errors = await editor.errors;
            ctx.expect(errors).toContain("tools[0].inputSchema, if present, must be an object.");

            const snapshot = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.snapshot(),
                (value) => value.includes("This toolset's manifest has problems:")
                    && value.includes("tools[0].inputSchema, if present, must be an object."),
            );
            ctx.expect(snapshot).toContain("This toolset's manifest has problems:");
            ctx.expect(snapshot).toContain("tools[0].inputSchema, if present, must be an object.");
        } finally {
            await cleanupToolsetTest(ctx, cleanupState);
        }
        await expectRegistryRestored(ctx, beforeTools, name);
    }),

    test("US-2614 unregistering in one window stops the tool running in another", async (ctx) => {
        const name = "Us2614Stop";
        const state = await holdFixture(ctx, "us-2614/stop", name);
        let second;
        let run;
        try {
            await registerToolset(ctx, name, state.folder);
            second = await openSecondWindow(ctx);
            run = later(ctx.call(`windows[${second}].tools.execute`, [`${name}/hold`], { timeout: 60000 }));
            const pid = await waitStarted(ctx, state.root);
            await ctx.call("windows[0].tools.unregisterToolset", [state.root]);

            ctx.expect({ processGone: await processGone(ctx, pid) }).toEqual({ processGone: true });
            const outcome = await run;
            ctx.expect(outcome.value?.ok).toBe(false);
            ctx.expect(outcome.value.error).toContain("unregistered");
            ctx.expect(existsSync(path.join(state.root, "finished"))).toBe(false);
            const log = path.join(state.root, "tools-execution.log");
            ctx.expect(existsSync(log) && readFileSync(log, "utf8").includes(`${name}/hold`)).toBe(false);
            await ctx.waitFor((active) => active.call(`windows[${second}].tools.search`, [""]),
                (result) => !result.tools.some((tool) => tool.id === `${name}/hold`));
            const again = await later(ctx.call(`windows[${second}].tools.execute`, [`${name}/hold`]));
            ctx.expect(again.error).toContain("Unknown toolId");
        } finally {
            writeFileSync(path.join(state.root, "release"), "");
            await run;
            await closeSecondWindow(ctx, second);
            await cleanupToolsetTest(ctx, state);
        }
    }, { requires: ["launch"] }),

    test("US-2614 a toolset registered in one window is listed in the other", async (ctx) => {
        const name = "Us2614Shared";
        const folder = ctx.fixture("us-2614/shared");
        const root = path.join(folder, name);
        const state = { folder, root, initialPageIds: new Set((await ctx.app.pages.all).map((page) => page.id)) };
        let second;
        try {
            await createToolsetFixture(ctx, "us-2614/shared", name, validManifest(name), { "echo.js": echoScript });
            second = await openSecondWindow(ctx);
            await registerToolset(ctx, name, folder);
            await ctx.waitFor((active) => active.call(`windows[${second}].tools.toolsets[${JSON.stringify(name)}].valid`),
                (valid) => valid === true, { retryErrors: true, message: "the second window lists the toolset" });
            const result = await ctx.call(`windows[${second}].tools.execute`, [`${name}/echo`, { value: "from the second window" }]);
            ctx.expect(result.ok).toBe(true);
            ctx.expect(result.result).toEqual({ received: { value: "from the second window" } });
        } finally {
            await closeSecondWindow(ctx, second);
            await cleanupToolsetTest(ctx, state);
        }
    }, { requires: ["launch"] }),

    test("US-2614 a call that has not started yet does not start", async (ctx) => {
        const name = "Us2614Queued";
        const state = await holdFixture(ctx, "us-2614/queued", name);
        const evaluate = (script) => ctx.call("windows[0].window.screen.evaluate", [script]);
        const sendQueued = () => evaluate("() => { const held = window.__us2614; if (!held) return false; delete window.__us2614; held.send(); return true; }");
        let second;
        let run;
        try {
            await registerToolset(ctx, name, state.folder);
            second = await openSecondWindow(ctx);
            // Hold every process message of window 0, so the start is still on its way while window B unregisters.
            await evaluate(`() => {
                const ipc = window.electron.ipcRenderer;
                const original = ipc.sendMessage;
                const queue = [];
                ipc.sendMessage = (channel, ...args) => {
                    if (String(channel).startsWith("runner:")) queue.push([channel, args]);
                    else original.call(ipc, channel, ...args);
                };
                window.__us2614 = { queue, send: () => { ipc.sendMessage = original; for (const [channel, args] of queue) original.call(ipc, channel, ...args); } };
                return true;
            }`);
            run = later(ctx.call("windows[0].tools.execute", [`${name}/hold`], { timeout: 60000 }));
            await ctx.waitFor(() => evaluate("() => window.__us2614.queue.some(([channel]) => channel === 'runner:start')"), Boolean);
            await ctx.call(`windows[${second}].tools.unregisterToolset`, [state.root]);
            // A tool that does start must end at once.
            writeFileSync(path.join(state.root, "release"), "");
            await sendQueued();
            const outcome = await run;
            ctx.expect({ ok: outcome.value?.ok, started: startedPid(state.root) > 0 }).toEqual({ ok: false, started: false });
            ctx.expect(outcome.value.error).toContain("not started");
        } finally {
            writeFileSync(path.join(state.root, "release"), "");
            await sendQueued();
            await run;
            await closeSecondWindow(ctx, second);
            await cleanupToolsetTest(ctx, state);
        }
    }, { requires: ["launch"] }),

    test("US-2614 a list that is not text is kept aside and reported", async (ctx) => {
        const data = dataPath(ctx);
        const file = trustFile(ctx);
        const damaged = Buffer.from([0x43, 0x3a, 0x5c, 0x00, 0x00, 0xfe, 0x01, 0x00, 0x0a]);
        const original = existsSync(file) ? readFileSync(file) : undefined;
        const copies = () => readdirSync(data).filter((entry) => entry.startsWith("trustedTools.txt.") && entry.endsWith(".bad"));
        const reports = async (active) => (await active.app.ui.alerts.list()).map((alert) => alert.message).filter((message) => message.includes("trustedTools.txt."));
        try {
            await ctx.restartApp(() => writeFileSync(file, damaged));
            const listed = await ctx.app.tools.search("");
            let messages = [];
            try {
                await ctx.waitFor(async (active) => { messages = await reports(active); return messages; }, (value) => value.length > 0);
            } catch { /* The assertion below reports what is missing. */ }
            ctx.expect({ copies: copies().map((entry) => [...readFileSync(path.join(data, entry))]), alerts: messages.length, tools: listed.tools.length })
                .toEqual({ copies: [[...damaged]], alerts: 1, tools: 0 });
            ctx.expect(messages[0]).toContain(copies()[0]);
        } finally {
            const kept = copies();
            await restoreTrustFile(ctx, original);
            for (const entry of kept) rmSync(path.join(data, entry), { force: true });
            try { await ctx.app.ui.alerts.closeAll(); } catch { /* cleanup */ }
        }
    }, { requires: ["launch"] }),

    test("US-2614 a list locked at start arrives later and is not replaced", async (ctx) => {
        const first = "Us2614LockedFirst";
        const second = "Us2614LockedSecond";
        const parent = ctx.fixture("us-2614/locked");
        const file = trustFile(ctx);
        const relative = "us2614-relative/folder";
        const original = existsSync(file) ? readFileSync(file) : undefined;
        const secondRoot = path.join(parent, second);
        let release;
        try {
            await removeFixtureDirectory(ctx, parent);
            const firstRoot = await createLocalToolset(ctx, first, parent);
            await ctx.app.fs.mkdir(secondRoot);
            await ctx.app.fs.write(path.join(secondRoot, "tools-manifest.json"), JSON.stringify(validManifest(second)));
            let locked;
            await ctx.restartApp(async () => {
                writeFileSync(file, `${readFileSync(file, "utf8")}\n${relative}`);
                locked = readFileSync(file, "utf8");
                release = await lockFile(file, "None");
            });
            const listed = async (active, name) => (await active.app.tools.search(name)).tools.some((tool) => tool.toolset === name);
            ctx.expect(await listed(ctx, first)).toBe(false);

            // The registration is refused: whatever the call answers, nothing is written.
            let refused;
            try { refused = await answeredCall(ctx, "tools.createToolset", [second, parent], "Register this toolset?", "Register toolset"); }
            catch (error) { refused = { error: String(error) }; }
            ctx.log(`createToolset while locked: ${JSON.stringify(refused)}`);
            await release();
            release = undefined;
            ctx.expect(readFileSync(file, "utf8")).toBe(locked);
            ctx.expect(refused.value?.registered).not.toBe(true);

            await ctx.waitFor((active) => listed(active, first), Boolean, { timeout: 70000, message: "the list arrives without a restart" });
            ctx.expect(await listed(ctx, second)).toBe(false);
            await confirmedCall(ctx, "tools.createToolset", [second, parent], "Register this toolset?", "Register toolset");
            await ctx.waitFor((active) => listed(active, second), Boolean);
            const lines = trustLines(ctx);
            ctx.expect(lines).toContain(firstRoot);
            ctx.expect(lines).toContain(secondRoot);
            ctx.expect(lines).toContain(relative);
            const roots = (await ctx.app.tools.toolsets.refresh()).toolsets.map((toolset) => toolset.root);
            ctx.expect(roots).not.toContain(relative);
        } finally {
            await release?.();
            await cancelPendingDialog(ctx);
            await restoreTrustFile(ctx, original);
            await removeFixtureDirectory(ctx, parent);
        }
    }, { requires: ["launch", "windows"] }),
];
