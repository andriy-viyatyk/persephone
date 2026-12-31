// A catalog checkout that fails, waits or is cancelled leaves no half-changed item, lock or Git process.
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../../lib/context.mjs";
import { PROGRESS_CANCEL } from "../../../helpers/ui-parts.mjs";
import { dataPath, installedPins, readRecords } from "../../../helpers/catalog-items.mjs";
import { addSourceThroughSettings, createRemote, git, removeFixture, removeSourceThroughSettings, repoPathFor, sourceKeyFor, sourceUrl, waitForSourceRow } from "../../../helpers/git-catalog.mjs";
import { endGitProcesses, gitProcessesGone, startGitHttp } from "../../../helpers/git-http.mjs";
import { lockFile } from "../../../helpers/lock-file.mjs";

const DIALOG = { dialog: true };
const INSTALL = ["Install toolset?", "Install…"];
const UPDATE = ["Update toolset?", "Update…"];
const REMOVE = ["Remove toolset?", "Delete"];
const LOCKED_MESSAGE = "Another Git process is still working";
const STALLED_MESSAGE = "sent nothing for a long time";
/** The test's own limit for a change that must end by itself: well above the 10 s silence limit of a test instance. */
const STALL_LIMIT = 60_000;

const manifest = (id, version) => JSON.stringify({ schemaVersion: 1, name: id, version, description: "Synthetic fixture",
    tools: [{ name: "fixture", description: "Synthetic fixture tool", command: "node fixture.js" }] });
const fixtureScript = (version) => `process.stdout.write('fixture ${version}');\n`;

/** Commit `files` of the toolset (`null` removes one), tag the release and push. */
async function release(toolset, version, files = {}, stage) {
    const { remote, id } = toolset;
    const folder = path.join(remote.work, "tools", id);
    const all = { "tools-manifest.json": manifest(id, version), "fixture.js": fixtureScript(version), ...files };
    for (const [relative, content] of Object.entries(all)) {
        const target = path.join(folder, relative);
        if (content === null) { await rm(target, { force: true }); continue; }
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, content);
    }
    git(["-C", remote.work, "add", "--all"]);
    stage?.(remote.work);
    git(["-C", remote.work, "commit", "-m", `toolset ${version}`]);
    const tag = `tools/${id}/v${version}`;
    git(["-C", remote.work, "tag", tag]);
    git(["-C", remote.work, "push", "origin", "main", tag]);
}

/** A repository with one toolset, not yet released and not yet added. */
async function createToolset(ctx, label) {
    const id = `us2615-${label}-${randomUUID().slice(0, 8)}`;
    const remote = await createRemote(id, { "tools-catalog.json": JSON.stringify({ schemaVersion: 1, toolsets: [{ id, path: `tools/${id}` }] }) });
    const key = sourceKeyFor(sourceUrl(id));
    return { id, remote, key, root: path.join(dataPath(ctx), "tools", id), repo: repoPathFor(ctx, key) };
}

async function addSource(ctx, toolset) {
    await addSourceThroughSettings(ctx, toolset.id, toolset.id);
    await ctx.call("tools.catalog.search", []);
}

/**
 * Start a toolset change and answer its question. `settled(limit)` resolves to `{ value }` or `{ error }`, or to
 * `undefined` when the change is still running after `limit` ms; no MCP request is left waiting.
 */
async function startChange(ctx, member, id, [title, answer]) {
    const reply = await ctx._getClient().rawCall(member, [id], { timeout: 60000 });
    const runId = reply._meta?.["persephone/pending"]?.runId;
    if (!runId) {
        const outcome = reply.isError ? { error: JSON.stringify(reply.content) } : { value: reply.content };
        return { settled: async () => outcome };
    }
    await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, DIALOG).catch(() => ""), (value) => value === title, DIALOG);
    await ctx.call("dialogs[0].click", [answer], DIALOG);
    let outcome;
    const read = async () => {
        if (outcome) return outcome;
        try {
            const value = await ctx.call("script.result", [runId, { timeoutMs: 1000 }], DIALOG);
            if (value?.pending !== true) outcome = { value };
        } catch (error) {
            // A call that still runs answers "pending", which the client reports as an error.
            if (!/is still pending/.test(String(error))) outcome = { error: String(error) };
        }
        return outcome;
    };
    return {
        async settled(limit = 60000) {
            try { await ctx.waitFor(read, Boolean, { timeout: limit, ...DIALOG }); } catch { /* still running: the caller asserts */ }
            return outcome;
        },
    };
}

async function change(ctx, member, id, question, limit) {
    return (await startChange(ctx, member, id, question)).settled(limit);
}

const install = (ctx, id) => change(ctx, "tools.catalog.install", id, INSTALL);
const update = (ctx, id) => change(ctx, "tools.catalog.update", id, UPDATE);
const uninstall = (ctx, id) => change(ctx, "tools.catalog.uninstall", id, REMOVE);
const outcomeText = (outcome) => outcome === undefined ? "still running" : outcome.error ?? "ok";

async function installV1(ctx, toolset) {
    ctx.expect(outcomeText(await install(ctx, toolset.id))).toBe("ok");
    await ctx.waitFor((active) => active.app.tools.search(toolset.id), (value) => value.tools.some((tool) => tool.id === `${toolset.id}/fixture`), { timeout: 30000 });
}

async function recordOf(ctx, id) {
    return (await readRecords(ctx, "installedToolsets.json").catch(() => [])).find((record) => record.id === id);
}

const textOf = async (file) => existsSync(file) ? (await readFile(file, "utf8")).replaceAll("\r\n", "\n") : null;
const indexNames = (toolset) => readdir(path.join(toolset.repo, "catalog-index")).catch(() => []);
const foldersOfClone = async (toolset) => (await readdir(path.dirname(toolset.repo)).catch(() => [])).filter((name) => name.startsWith("catalog.git"));

/** Everything an install leaves behind. */
async function installState(ctx, toolset) {
    const lines = (await readFile(path.join(dataPath(ctx), "trustedTools.txt"), "utf8").catch(() => "")).split(/\r?\n/);
    return {
        folder: existsSync(toolset.root),
        record: Boolean(await recordOf(ctx, toolset.id)),
        registered: lines.includes(toolset.root),
        index: (await indexNames(toolset)).length > 0,
        pin: (await installedPins(ctx, toolset.key)) !== "",
    };
}
const NOTHING = { folder: false, record: false, registered: false, index: false, pin: false };

const markers = (toolset, server) => [toolset.key, toolset.id, ...(server ? [server.address] : [])];

/** Cleanup for every state a failed test can leave: first the server and the processes, then the app. */
async function cleanup(ctx, toolset, { server, release: releaseLock, running } = {}) {
    if (!toolset) return;
    await releaseLock?.();
    await server?.close();
    await running?.settled(30000).catch(() => undefined);
    await endGitProcesses(ctx, markers(toolset, server));
    try { await ctx.call("dialogs[0].click", ["Cancel"], DIALOG); } catch { /* no dialog is open */ }
    try { if (await recordOf(ctx, toolset.id)) await uninstall(ctx, toolset.id); } catch { /* the next steps remove the rest */ }
    try { await ctx.call("tools.unregisterToolset", [toolset.root]); } catch { /* not registered */ }
    await rm(toolset.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => undefined);
    await removeSourceThroughSettings(ctx, toolset.key);
    await removeFixture(toolset.id);
}

/** Install 1.0.0, remove it again, and leave the lock files that a killed Git leaves. */
async function removedWithLocks(ctx, toolset, { index, pinAgeMs }) {
    await installV1(ctx, toolset);
    const [name] = await indexNames(toolset);
    ctx.expect(Boolean(name)).toBe(true);
    ctx.expect(outcomeText(await uninstall(ctx, toolset.id))).toBe("ok");
    const pinLock = path.join(toolset.repo, "refs", "persephone", "installed", `${name}.lock`);
    const locks = [...(index ? [path.join(toolset.repo, "catalog-index", `${name}.lock`)] : []), pinLock];
    for (const lock of locks) {
        await mkdir(path.dirname(lock), { recursive: true });
        await writeFile(lock, "");
        const time = new Date(Date.now() - (lock === pinLock ? pinAgeMs : 3_600_000));
        await utimes(lock, time, time);
    }
    return locks;
}

/** A valid Electron archive with one file. */
function asarArchive() {
    const content = Buffer.from("inside\n");
    const header = Buffer.from(JSON.stringify({ files: { "inside.txt": { size: content.length, offset: "0" } } }));
    const padded = Math.ceil(header.length / 4) * 4;
    const head = Buffer.alloc(16 + padded);
    head.writeUInt32LE(4, 0);
    head.writeUInt32LE(8 + padded, 4);
    head.writeUInt32LE(4 + padded, 8);
    head.writeUInt32LE(header.length, 12);
    header.copy(head, 16);
    return Buffer.concat([head, content]);
}

/** Add the fixture repository through the Tools tab, waiting up to `limit` ms for the clone. */
async function addRepository(ctx, toolset, limit = STALL_LIMIT) {
    await ctx.app.pages.showToolsHubPage({ tab: "search" });
    const evaluate = (code) => ctx.call("window.screen.evaluate", [code], DIALOG);
    await ctx.waitFor(() => evaluate("() => Boolean(document.querySelector('[data-part=\"repositories-view\"]'))"), Boolean, DIALOG);
    await ctx.call("window.screen.click", ['[data-part="repositories-view"] [data-name="repositories-add-open"]'], DIALOG);
    await ctx.waitFor(() => evaluate("() => Boolean(document.querySelector('[data-name=\"board-catalog-url\"] input'))"), Boolean, DIALOG);
    await ctx.call("window.screen.type", ['[data-name="board-catalog-url"] input', sourceUrl(toolset.id)], DIALOG);
    await ctx.call("window.screen.type", ['[data-name="board-catalog-name"] input', toolset.id], DIALOG);
    await ctx.call("window.screen.click", ['[data-name="board-catalog-add"]'], DIALOG);
    await ctx.waitFor((active) => active.callText("dialogs[1].title", undefined, DIALOG).catch(() => ""), (title) => title === "Add Repository", { timeout: limit, ...DIALOG });
    await ctx.call("dialogs[1].click", ["Add"], DIALOG);
    const state = () => evaluate("() => { const dialog = document.querySelector('[data-name=\"add-repository-dialog\"]'); return dialog ? (dialog.querySelector('[data-name=\"board-catalog-error\"]')?.textContent || null) : false; }");
    try { return await ctx.waitFor(state, (value) => value !== null, { timeout: limit, ...DIALOG }); }
    catch { return null; }
}

async function closeAddDialog(ctx) {
    try { await ctx.call("window.screen.click", ['[data-name="repositories-add-cancel"]'], DIALOG); } catch { /* not open */ }
}

export default [
    test("US-2615 an update that cannot write one file is taken back", async (ctx) => {
        let toolset;
        let releaseLock;
        try {
            toolset = await createToolset(ctx, "update");
            await release(toolset, "1.0.0", { "held.txt": "held 1\n", "removed.txt": "removed 1\n" });
            await addSource(ctx, toolset);
            await installV1(ctx, toolset);
            await release(toolset, "1.1.0", { "held.txt": "held 2\n", "removed.txt": null, "added.txt": "added 2\n", "more/added.txt": "added 2\n" });
            await ctx.call("tools.catalog.refresh", []);
            const file = (name) => textOf(path.join(toolset.root, name));

            releaseLock = await lockFile(path.join(toolset.root, "held.txt"), "Read");
            const first = await update(ctx, toolset.id);
            await releaseLock();
            releaseLock = undefined;
            ctx.expect(typeof first?.error).toBe("string");
            const after = {
                script: await file("fixture.js"), held: await file("held.txt"), removed: await file("removed.txt"),
                added: await file("added.txt"), more: existsSync(path.join(toolset.root, "more")),
                version: (await recordOf(ctx, toolset.id)).version,
            };
            const second = outcomeText(await update(ctx, toolset.id));
            ctx.expect({ ...after, second }).toEqual({
                script: fixtureScript("1.0.0"), held: "held 1\n", removed: "removed 1\n",
                added: null, more: false, version: "1.0.0", second: "ok",
            });
            ctx.expect(await file("held.txt")).toBe("held 2\n");
            ctx.expect(await file("more/added.txt")).toBe("added 2\n");
        } finally {
            await cleanup(ctx, toolset, { release: releaseLock });
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2615 an install that fails in the middle leaves nothing", async (ctx) => {
        let toolset;
        try {
            toolset = await createToolset(ctx, "middle");
            // No file system takes a 300-character name, so the checkout fails after the files before it.
            await release(toolset, "1.0.0", { "a-first.txt": "first\n" }, (work) => {
                const blob = git(["-C", work, "hash-object", "-w", "--stdin"], { input: "long\n", stdio: ["pipe", "pipe", "pipe"] });
                git(["-C", work, "update-index", "--add", "--cacheinfo", `100644,${blob},tools/${toolset.id}/${"z".repeat(300)}`]);
            });
            await addSource(ctx, toolset);
            const failed = await install(ctx, toolset.id);
            ctx.expect(typeof failed?.error).toBe("string");
            ctx.expect(await installState(ctx, toolset)).toEqual(NOTHING);
        } finally {
            await cleanup(ctx, toolset);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a partly removed install can be removed from Search", async (ctx) => {
        let toolset;
        let tools;
        // Everyone: new files under the tools folder cannot be deleted, so the put-back leaves them.
        const acl = (...args) => execFileSync("icacls", [tools, ...args], { stdio: "pipe" });
        try {
            toolset = await createToolset(ctx, "partial");
            // No file system takes a 300-character name, so the checkout fails after the files before it.
            await release(toolset, "1.0.0", { "a-first.txt": "first\n" }, (work) => {
                const blob = git(["-C", work, "hash-object", "-w", "--stdin"], { input: "long\n", stdio: ["pipe", "pipe", "pipe"] });
                git(["-C", work, "update-index", "--add", "--cacheinfo", `100644,${blob},tools/${toolset.id}/${"z".repeat(300)}`]);
            });
            await addSource(ctx, toolset);
            tools = path.dirname(toolset.root);
            await mkdir(tools, { recursive: true });
            acl("/deny", "*S-1-1-0:(OI)(CI)(DE,DC)");
            const failed = await install(ctx, toolset.id);
            acl("/remove:d", "*S-1-1-0");
            ctx.expect(typeof failed?.error).toBe("string");
            ctx.expect(await installState(ctx, toolset)).toMatchObject({ folder: true, record: true, registered: false });

            await ctx.app.pages.showToolsHubPage({ tab: "search" });
            await ctx.call("window.screen.click", ['[data-name="tools-hub-search-tab-tools"]'], DIALOG);
            const remove = `[data-name="catalog-search-toolset-${toolset.id}-remove"]`;
            const evaluate = (code) => ctx.call("window.screen.evaluate", [code], DIALOG);
            await ctx.waitFor(() => evaluate(`() => Boolean(document.querySelector('${remove}'))`), Boolean,
                { timeout: 15000, ...DIALOG, message: "the card offers Remove" });
            await ctx.call("window.screen.click", [remove], DIALOG);
            await ctx.waitFor((active) => active.callText("dialogs[0].title", undefined, DIALOG).catch(() => ""), (title) => title === REMOVE[0], DIALOG);
            await ctx.call("dialogs[0].click", [REMOVE[1]], DIALOG);
            await ctx.waitFor(() => installState(ctx, toolset), (state) => !state.folder && !state.record, { timeout: 30000 });

            // `git add` keeps an entry whose name is too long to look up.
            await release(toolset, "1.1.0", {}, (work) => git(["-C", work, "rm", "-q", "--cached", `tools/${toolset.id}/${"z".repeat(300)}`]));
            await ctx.call("tools.catalog.refresh", []);
            ctx.expect(outcomeText(await install(ctx, toolset.id))).toBe("ok");
            ctx.expect(await textOf(path.join(toolset.root, "fixture.js"))).toBe(fixtureScript("1.1.0"));
        } finally {
            if (tools) try { acl("/remove:d", "*S-1-1-0"); } catch { /* not denied */ }
            await cleanup(ctx, toolset);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2615 left-over lock files do not block a new install", async (ctx) => {
        let toolset;
        let locks = [];
        try {
            toolset = await createToolset(ctx, "oldlocks");
            await release(toolset, "1.0.0");
            await addSource(ctx, toolset);
            locks = await removedWithLocks(ctx, toolset, { index: true, pinAgeMs: 3_600_000 });
            ctx.expect(outcomeText(await install(ctx, toolset.id))).toBe("ok");
            ctx.expect(await textOf(path.join(toolset.root, "fixture.js"))).toBe(fixtureScript("1.0.0"));
            ctx.expect(locks.filter((lock) => existsSync(lock))).toEqual([]);
        } finally {
            for (const lock of locks) await rm(lock, { force: true });
            await cleanup(ctx, toolset);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a fresh pin lock is waited out", async (ctx) => {
        let toolset;
        let locks = [];
        try {
            toolset = await createToolset(ctx, "freshlock");
            await release(toolset, "1.0.0");
            await addSource(ctx, toolset);
            locks = await removedWithLocks(ctx, toolset, { index: false, pinAgeMs: 25_000 });
            // The lock is waited for until it is old enough to be a left one.
            const outcome = await change(ctx, "tools.catalog.install", toolset.id, INSTALL, 90_000);
            ctx.expect(outcomeText(outcome)).toBe("ok");
            ctx.expect(await textOf(path.join(toolset.root, "fixture.js"))).toBe(fixtureScript("1.0.0"));
            ctx.expect((await installedPins(ctx, toolset.key)) !== "").toBe(true);
        } finally {
            for (const lock of locks) await rm(lock, { force: true });
            await cleanup(ctx, toolset);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a held index lock is kept and explained", async (ctx) => {
        let toolset;
        let releaseLock;
        let lock;
        try {
            toolset = await createToolset(ctx, "heldlock");
            await release(toolset, "1.0.0");
            await addSource(ctx, toolset);
            await installV1(ctx, toolset);
            await release(toolset, "1.1.0");
            await ctx.call("tools.catalog.refresh", []);
            const [name] = await indexNames(toolset);
            lock = path.join(toolset.repo, "catalog-index", `${name}.lock`);
            await writeFile(lock, "");
            releaseLock = await lockFile(lock);
            const outcome = await update(ctx, toolset.id);
            ctx.expect(outcomeText(outcome)).toContain(LOCKED_MESSAGE);
            ctx.expect(existsSync(lock)).toBe(true);
            ctx.expect(await textOf(path.join(toolset.root, "fixture.js"))).toBe(fixtureScript("1.0.0"));
            ctx.expect((await recordOf(ctx, toolset.id)).version).toBe("1.0.0");
        } finally {
            await releaseLock?.();
            if (lock) await rm(lock, { force: true });
            await cleanup(ctx, toolset);
        }
    }, { requires: ["launch", "git", "windows"] }),

    test("US-2615 a stalled download ends and changes nothing", async (ctx) => {
        let toolset;
        let server;
        let running;
        try {
            toolset = await createToolset(ctx, "stall");
            await release(toolset, "1.0.0");
            await addSource(ctx, toolset);
            await installV1(ctx, toolset);
            await release(toolset, "1.1.0");
            await ctx.call("tools.catalog.refresh", []);
            server = await startGitHttp(toolset.remote.bare, toolset.id);
            server.route(ctx);
            server.mode = "silent-post";

            running = await startChange(ctx, "tools.catalog.update", toolset.id, UPDATE);
            const outcome = await running.settled(STALL_LIMIT);
            ctx.expect(server.unanswered > 0).toBe(true);
            ctx.expect(outcomeText(outcome)).toContain(STALLED_MESSAGE);
            ctx.expect(await gitProcessesGone(ctx, markers(toolset, server))).toBe(true);
            ctx.expect(server.open).toBe(0);
            ctx.expect(await textOf(path.join(toolset.root, "fixture.js"))).toBe(fixtureScript("1.0.0"));
            ctx.expect((await recordOf(ctx, toolset.id)).version).toBe("1.0.0");

            server.mode = "ok";
            ctx.expect(outcomeText(await update(ctx, toolset.id))).toBe("ok");
            ctx.expect(await textOf(path.join(toolset.root, "fixture.js"))).toBe(fixtureScript("1.1.0"));
        } finally {
            await cleanup(ctx, toolset, { server, running });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a slow download of one large file completes", async (ctx) => {
        let toolset;
        let server;
        let running;
        try {
            toolset = await createToolset(ctx, "slow");
            const large = randomBytes(2 * 1024 * 1024);
            await release(toolset, "1.0.0", { "large.bin": large });
            await addSource(ctx, toolset);
            server = await startGitHttp(toolset.remote.bare, toolset.id);
            server.route(ctx);
            server.mode = "trickle";
            const started = Date.now();
            running = await startChange(ctx, "tools.catalog.install", toolset.id, INSTALL);
            ctx.expect(outcomeText(await running.settled(150_000))).toBe("ok");
            ctx.expect(server.trickled > 0).toBe(true);
            ctx.expect(Date.now() - started > 20_000).toBe(true);
            ctx.expect((await readFile(path.join(toolset.root, "large.bin"))).equals(large)).toBe(true);
        } finally {
            await cleanup(ctx, toolset, { server, running });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 Cancel during the download leaves no trace and no process", async (ctx) => {
        let toolset;
        let server;
        let running;
        try {
            toolset = await createToolset(ctx, "cancel");
            await release(toolset, "1.0.0");
            await addSource(ctx, toolset);
            server = await startGitHttp(toolset.remote.bare, toolset.id);
            server.route(ctx);
            server.mode = "silent-post";
            running = await startChange(ctx, "tools.catalog.install", toolset.id, INSTALL);
            await ctx.waitFor(() => server.unanswered, (count) => count > 0, { timeout: 30000, ...DIALOG });
            // Well inside the silence limit, so that Cancel and not the limit ends the download.
            await ctx.waitFor(() => ctx.call("window.screen.evaluate", [`() => Boolean(document.querySelector('${PROGRESS_CANCEL}'))`], DIALOG),
                Boolean, { timeout: 5000, ...DIALOG, message: "the download shows a Cancel button" });
            const clicked = Date.now();
            await ctx.call("window.screen.click", [PROGRESS_CANCEL], DIALOG);
            const outcome = await running.settled(8000);
            ctx.expect(outcome !== undefined).toBe(true);
            ctx.expect(Date.now() - clicked).toBeLessThan(9000);   // not scaled: below the 10 s silence limit
            ctx.expect(await gitProcessesGone(ctx, markers(toolset, server))).toBe(true);
            ctx.expect(server.open).toBe(0);
            ctx.expect(await installState(ctx, toolset)).toEqual(NOTHING);
        } finally {
            await cleanup(ctx, toolset, { server, running });
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a tool folder with an .asar file can be removed", async (ctx) => {
        let toolset;
        try {
            toolset = await createToolset(ctx, "asar");
            await release(toolset, "1.0.0");
            await addSource(ctx, toolset);
            await installV1(ctx, toolset);
            await writeFile(path.join(toolset.root, "fixture.asar"), asarArchive());
            const outcome = await uninstall(ctx, toolset.id);
            ctx.expect(outcomeText(outcome)).toBe("ok");
            ctx.expect(await installState(ctx, toolset)).toEqual(NOTHING);
        } finally {
            // A failed removal leaves the archive open in the app until it restarts.
            if (toolset && existsSync(path.join(toolset.root, "fixture.asar"))) await ctx.restartApp();
            await cleanup(ctx, toolset);
        }
    }, { requires: ["launch", "git"] }),

    test("US-2615 a repository clone that stalls leaves no clone", async (ctx) => {
        let toolset;
        let server;
        try {
            toolset = await createToolset(ctx, "clone");
            await release(toolset, "1.0.0");
            server = await startGitHttp(toolset.remote.bare, toolset.id);
            server.route(ctx);
            server.mode = "silent";
            // `null`: the dialog still waits for the clone after the test's own limit.
            const error = await addRepository(ctx, toolset);
            ctx.expect({ asked: server.unanswered > 0, ended: typeof error === "string" && error.length > 0 })
                .toEqual({ asked: true, ended: true });
            await closeAddDialog(ctx);
            ctx.expect(await gitProcessesGone(ctx, markers(toolset, server))).toBe(true);
            ctx.expect(server.open).toBe(0);
            ctx.expect(await foldersOfClone(toolset)).toEqual([]);

            server.mode = "ok";
            ctx.expect(await addRepository(ctx, toolset)).toBe(false);
            await waitForSourceRow(ctx, toolset.key);
            ctx.expect(await foldersOfClone(toolset)).toEqual(["catalog.git"]);
        } finally {
            await server?.close();
            if (toolset) await endGitProcesses(ctx, markers(toolset, server));
            await closeAddDialog(ctx);
            await cleanup(ctx, toolset, { server });
        }
    }, { requires: ["launch", "git"] }),
];
