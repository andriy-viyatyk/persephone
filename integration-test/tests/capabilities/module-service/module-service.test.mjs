import { test } from "../../../lib/context.mjs";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isLinux, isWindows } from "../../../../src/shared/platform.ts";
import { closeBoardPage, fixtureBoard, openBoardPage, trustFixtureBoard, untrustBoard } from "../../helpers/boards.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { comparablePath, samePath } from "../../helpers/path-comparison.mjs";

const MODULE_SERVICE = "module-service";
const ROUND_TRIP_BOARD = `${MODULE_SERVICE}/round-trip-board`;
const SETTINGS_BOARD = `${MODULE_SERVICE}/settings-board`;
const CRASH_BOARD = `${MODULE_SERVICE}/crash-board`;
const CALLER_BOARD = `${MODULE_SERVICE}/capability-caller-board`;
const RESTART_BOARD = `${MODULE_SERVICE}/restart-board`;

const WATCH_BOARD = `${MODULE_SERVICE}/watch-board`;
const SLOW_STOP_BOARD = `${MODULE_SERVICE}/slow-stop-board`;

const sameRoot = samePath;

async function serviceRecord(ctx, root) {
    const boards = await ctx.app.boards.list();
    return boards.find((board) => sameRoot(board.root, root))?.service;
}

async function stopFixtureService(ctx, root) {
    const current = await serviceRecord(ctx, root);
    if (!current) return;
    if (current.state !== "stopped") {
        await ctx.app.boards.stopService(root);
    }
    await ctx.waitFor(
        (active) => active.app.boards.list(),
        (boards) => {
            const service = boards.find((board) => sameRoot(board.root, root))?.service;
            return service?.state === "stopped" && service.pid === undefined;
        },
    );
}

async function cleanupFixture(ctx, root, pageIds = []) {
    for (const pageId of pageIds) await closeBoardPage(ctx, pageId);
    try {
        await stopFixtureService(ctx, root);
    } finally {
        await untrustBoard(ctx, root);
    }
}

function processAlive(pid) {
    try { process.kill(pid, 0); return true; }
    catch { return false; }
}

async function fileExists(file) {
    try { await readFile(file); return true; }
    catch { return false; }
}

function assertSandboxEnvironment(ctx, environment, userData) {
    const testHome = path.join(userData, "test-home");
    const testBin = path.join(userData, "test-bin");
    const localAppData = path.join(userData, "test-local-app-data");
    ctx.expect(comparablePath(environment.CLAUDE_CONFIG_DIR)).toBe(comparablePath(path.join(testHome, ".claude")));
    ctx.expect(comparablePath(environment.CODEX_HOME)).toBe(comparablePath(path.join(testHome, ".codex")));
    if (isLinux) {
        const expected = {
            HOME: testHome,
            XDG_CONFIG_HOME: path.join(testHome, ".config"),
            XDG_DATA_HOME: path.join(testHome, ".local", "share"),
            XDG_CACHE_HOME: path.join(testHome, ".cache"),
            XDG_STATE_HOME: path.join(testHome, ".local", "state"),
            CLAUDE_CONFIG_DIR: path.join(testHome, ".claude"),
            CODEX_HOME: path.join(testHome, ".codex"),
        };
        for (const [key, value] of Object.entries(expected)) {
            ctx.expect(comparablePath(environment[key])).toBe(comparablePath(value));
        }
        ctx.expect(environment.XDG_RUNTIME_DIR).toBe(null);
        const expectedPath = [testBin, "/usr/local/bin", "/usr/bin", "/bin"];
        ctx.expect(environment.PATH.split(path.delimiter).map(comparablePath)).toEqual(expectedPath.map(comparablePath));
        ctx.expect(environment.PATH).not.toContain(path.join(testHome, ".npm"));
        ctx.expect(environment.PATH).not.toContain(path.join(testHome, ".claude"));
        ctx.expect(environment.PATH).not.toContain(path.join(testHome, ".codex"));
        return;
    }
    if (!isWindows) return;
    const { root } = path.parse(testHome);
    const expected = {
        USERPROFILE: testHome,
        HOMEDRIVE: root.replace(/[\\/]+$/, ""),
        HOMEPATH: path.relative(root, testHome).replace(/^/, path.sep),
        APPDATA: path.join(testHome, "AppData", "Roaming"),
        LOCALAPPDATA: localAppData,
    };
    for (const [key, value] of Object.entries(expected)) {
        ctx.expect(comparablePath(environment[key])).toBe(comparablePath(value));
    }

    const systemRoot = environment.SystemRoot;
    const expectedPath = [
        testBin,
        path.join(systemRoot, "System32"),
        systemRoot,
        path.join(systemRoot, "System32", "Wbem"),
        path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
    ];
    ctx.expect(environment.PATH.split(path.delimiter).map(comparablePath)).toEqual(expectedPath.map(comparablePath));
    ctx.expect(comparablePath(environment.PATH).includes(comparablePath("\\appdata\\local\\programs\\"))).toBe(false);
    ctx.expect(comparablePath(environment.PATH).includes(comparablePath("\\npm\\"))).toBe(false);
    ctx.expect(comparablePath(environment.PATH).includes(comparablePath("\\claude\\"))).toBe(false);
    ctx.expect(comparablePath(environment.PATH).includes(comparablePath("\\codex\\"))).toBe(false);
}

function serviceTest(name, run) {
    return test(name, run, { requires: ["launch"] });
}

export default [
    serviceTest("the first watch on a board provider is subscribed once", async (ctx) => {
        const root = fixtureBoard(ctx, WATCH_BOARD);
        let boardPage;
        let textPageId;
        try {
            await trustFixtureBoard(ctx, root);
            await stopFixtureService(ctx, root);
            const before = new Set((await ctx.app.pages.all).map((page) => page.id));
            await ctx.script("await app.openRawLink('us2504watch://fixture/item.txt'); return 'opened'");
            textPageId = await ctx.waitFor(
                async (active) => (await active.app.pages.all).find((page) => !before.has(page.id))?.id ?? null,
                (id) => id !== null,
            );
            await ctx.waitFor(
                (active) => active.app.pages[textPageId].content,
                (content) => content === "made-up watched text",
            );
            boardPage = await openBoardPage(ctx, root);
            const stats = () => boardPage.editor.evaluate("async () => await window.persephone.service.request({ op: 'watch-stats' })");
            await ctx.waitFor(stats, (value) => value.watches >= 1);
            // A second subscribe would arrive right after the first.
            await new Promise((resolve) => setTimeout(resolve, 1000));
            ctx.expect(await stats()).toEqual({ watches: 1, disposed: 0 });
        } finally {
            await cleanupFixture(ctx, root, [boardPage?.id, textPageId]);
        }
    }),

    serviceTest("page request lazily starts the service and reports running status", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const reply = await page.editor.evaluate("async () => await window.persephone.service.request({ op: 'echo', value: 'fixture' })");
            ctx.expect(reply).toEqual({ op: "echo", value: "fixture", handledBy: "module-service-fixture" });

            const running = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => boards.find((board) => sameRoot(board.root, root))?.service?.state === "running",
            );
            const service = running.find((board) => sameRoot(board.root, root)).service;
            ctx.expect(service.pid).toBeTruthy();
            ctx.expect(service.startedAt).toBeTruthy();
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("service output split inside characters is logged intact", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        const logPath = path.join(root, "ui.log");
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            await ctx.app.fs.write(logPath, "");
            page = await openBoardPage(ctx, root);
            await page.editor.evaluate("async () => await window.persephone.service.request({ op: 'split-output' })");
            // Each piece may become its own log line, so the messages are joined without a separator.
            const logged = await ctx.waitFor(
                async () => (await readFile(logPath, "utf8")).split("\n")
                    .flatMap((line) => line.match(/^\[[^\]]+\] \[stdout\] (.*)$/)?.slice(1) ?? [])
                    .join(""),
                (text) => text.endsWith("END"),
            );
            ctx.expect(logged).toBe("Привіт 世界 🙂 кінець END");
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("page and service exchange a channel message", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const reply = await page.editor.evaluate(`async () => {
                const channel = await window.persephone.service.openChannel({ op: "round-trip" });
                try {
                    return await new Promise((resolve, reject) => {
                        channel.onMessage(resolve);
                        channel.onClose((reason) => reject(new Error(reason.message)));
                        channel.send({ value: "fixture-channel" });
                    });
                } finally {
                    channel.close();
                }
            }`);
            ctx.expect(reply).toEqual({ value: "fixture:fixture-channel", handledBy: "module-service-fixture" });
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("service remains available without a page until explicitly stopped", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await page.editor.evaluate("async () => await window.persephone.service.request({ op: 'echo', value: 'initial' })");
            const running = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => boards.find((board) => sameRoot(board.root, root))?.service?.state === "running",
            );
            const pid = running.find((board) => sameRoot(board.root, root)).service.pid;

            await closeBoardPage(ctx, page.id);
            page = undefined;
            const afterClose = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => {
                    const service = boards.find((board) => sameRoot(board.root, root))?.service;
                    return service?.state === "running" && service.pid === pid;
                },
            );
            ctx.expect(afterClose.find((board) => sameRoot(board.root, root)).service.pid).toBe(pid);
            ctx.expect(await ctx.app.boards.requestService(root, { op: "echo", value: "background" })).toEqual({
                op: "echo",
                value: "background",
                handledBy: "module-service-fixture",
            });

            await ctx.app.boards.stopService(root);
            const stopped = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => {
                    const service = boards.find((board) => sameRoot(board.root, root))?.service;
                    return service?.state === "stopped" && service.pid === undefined;
                },
            );
            ctx.expect(stopped.find((board) => sameRoot(board.root, root)).service.state).toBe("stopped");
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("two content-host pages share one service lease", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        const firstFile = ctx.fixture(`boards/${ROUND_TRIP_BOARD}/samples/first.svc-test`);
        const secondFile = ctx.fixture(`boards/${ROUND_TRIP_BOARD}/samples/second.svc-test`);
        let firstId;
        let secondId;
        try {
            await trustFixtureBoard(ctx, root);
            firstId = (await ctx.app.pages.openFile(firstFile)).id;
            secondId = (await ctx.app.pages.openFile(secondFile)).id;
            ctx.expect(firstId === secondId).toBe(false);

            for (const pageId of [firstId, secondId]) {
                await ctx.waitFor(
                    (active) => active.app.pages[pageId].editor.id,
                    (id) => id === `board-editor:${root}`,
                );
                ctx.expect(await ctx.app.pages[pageId].editor.boardRoot).toBe(root);
                await ctx.waitFor(
                    (active) => active.app.pages[pageId].editor.frameReady,
                    (ready) => ready === true,
                );
            }

            const first = ctx.handle(ctx.app.pages[firstId].editor);
            const second = ctx.handle(ctx.app.pages[secondId].editor);
            const firstIdentity = await first.evaluate("async () => await window.persephone.service.request({ op: 'identity' })");
            const secondIdentity = await second.evaluate("async () => await window.persephone.service.request({ op: 'identity' })");
            ctx.expect(firstIdentity.pid).toBe(secondIdentity.pid);

            await closeBoardPage(ctx, firstId);
            firstId = undefined;
            const remainingIdentity = await second.evaluate("async () => await window.persephone.service.request({ op: 'identity' })");
            ctx.expect(remainingIdentity.pid).toBe(firstIdentity.pid);
            const running = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => boards.find((board) => sameRoot(board.root, root))?.service?.state === "running",
            );
            ctx.expect(running.find((board) => sameRoot(board.root, root)).service.pid).toBe(firstIdentity.pid);
        } finally {
            await cleanupFixture(ctx, root, [firstId, secondId]);
        }
    }),

    serviceTest("service reads the fixture board setting", async (ctx) => {
        const root = fixtureBoard(ctx, SETTINGS_BOARD);
        try {
            await trustFixtureBoard(ctx, root);
            ctx.expect(await ctx.app.boards.requestService(root, { op: "setting" })).toBe("fixture-default");
        } finally {
            await cleanupFixture(ctx, root);
        }
    }),

    serviceTest("service receives its test-profile board data path", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        try {
            await trustFixtureBoard(ctx, root);
            const result = await ctx.app.boards.requestService(root, { op: "environment" });
            const paths = await ctx.app.main.runtime.paths;
            ctx.expect(sameRoot(result.boardData, path.join(paths.userData, "board-data", "round-trip-board"))).toBe(true);
        } finally {
            await cleanupFixture(ctx, root);
        }
    }),

    serviceTest("service and board child processes receive the test profile sandbox", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const userData = (await ctx.app.main.runtime.paths).userData;
            const serviceReply = await ctx.app.boards.requestService(root, { op: "environment" });
            ctx.expect(sameRoot(serviceReply.boardData, path.join(userData, "board-data", "round-trip-board"))).toBe(true);
            assertSandboxEnvironment(ctx, serviceReply.environment, userData);

            const executeEnvironment = await page.editor.evaluate(
                "async () => await window.persephone.execute('node scripts/environment.mjs').getJson(/@@RESULT@@(.*)/)",
            );
            assertSandboxEnvironment(ctx, executeEnvironment, userData);

            const executeNodeEnvironment = await page.editor.evaluate(
                "async () => await window.persephone.executeNode('scripts/environment.mjs').getJson(/@@RESULT@@(.*)/)",
            );
            assertSandboxEnvironment(ctx, executeNodeEnvironment, userData);
            if (isWindows) {
                ctx.expect(executeEnvironment.PATHEXT).toBe(serviceReply.environment.PATHEXT);
                ctx.expect(executeNodeEnvironment.PATHEXT).toBe(serviceReply.environment.PATHEXT);
                for (const lookup of executeEnvironment.pathLookups) {
                    ctx.expect(comparablePath(lookup)).toBe(comparablePath(executeEnvironment.PATH));
                }
                for (const lookup of executeNodeEnvironment.pathLookups) {
                    ctx.expect(comparablePath(lookup)).toBe(comparablePath(executeNodeEnvironment.PATH));
                }
            }

            const testHome = path.join(userData, "test-home");
            if (isWindows) {
                for (const folder of ["AppData", ".claude", ".codex"]) {
                    ctx.expect(await ctx.app.fs.listDir(testHome)).toContain(folder);
                }
                ctx.expect(await ctx.app.fs.listDir(path.join(testHome, "AppData"))).toContain("Roaming");
                for (const folder of ["test-bin", "test-local-app-data"]) {
                    ctx.expect(await ctx.app.fs.listDir(userData)).toContain(folder);
                }
            } else if (isLinux) {
                for (const folder of [".config", ".local", ".cache", ".claude", ".codex"]) {
                    ctx.expect(await ctx.app.fs.listDir(testHome)).toContain(folder);
                }
                ctx.expect(await ctx.app.fs.listDir(path.join(testHome, ".local"))).toContain("share");
                ctx.expect(await ctx.app.fs.listDir(path.join(testHome, ".local"))).toContain("state");
                ctx.expect(await ctx.app.fs.listDir(userData)).toContain("test-bin");
                ctx.expect(await ctx.app.fs.listDir(path.join(userData, "test-bin"))).toContain("node");
            }

            const nodeCheck = await ctx.script(`
                const handle = app.proc.execute("node --version");
                const decoder = new TextDecoder();
                let version = "";
                handle.on("stdout", (chunk) => { version += decoder.decode(chunk); });
                const exit = await new Promise((resolve, reject) => {
                    handle.on("exit", resolve);
                    handle.on("error", reject);
                });
                return JSON.stringify({ version: version.trim(), exit });
            `);
            const parsedNodeCheck = JSON.parse(nodeCheck);
            ctx.expect(parsedNodeCheck.exit.code).toBe(0);
            ctx.expect(parsedNodeCheck.version.startsWith("v")).toBe(true);
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("crash budget exhausts and Board Info shows failed status", async (ctx) => {
        const root = fixtureBoard(ctx, CRASH_BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await ctx.app.boards.startService(root);
            const failedBoards = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => {
                    const service = boards.find((board) => sameRoot(board.root, root))?.service;
                    return service?.state === "failed" && service.restartCount === 3;
                },
            );
            const failed = failedBoards.find((board) => sameRoot(board.root, root)).service;
            ctx.expect(failed.pid).toBe(undefined);
            ctx.expect(failed.restartCount).toBe(3);

            let requestError;
            try {
                await ctx.app.boards.requestService(root, { op: "echo" });
            } catch (error) {
                requestError = error;
            }
            ctx.expect(requestError.message).toContain(failed.reason);

            const pageSlot = `[data-name="page-slot"][data-page-id="${page.id}"]`;
            await ctx.app.window.screen.click(`${pageSlot} [data-name="board-toolbar-more"]`);
            await ctx.app.window.screen.click(`[data-name="board-menu"] [data-name="board-properties"]`);
            await ctx.waitFor(
                (active) => active.app.pages[page.id].editor.id,
                (id) => id === "board-info",
            );
            const infoText = await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => document.querySelector(${JSON.stringify(`${pageSlot} [data-name="board-info-editor"]`)})?.textContent ?? ""`),
                (text) => text.includes("State: failed") && text.includes("Restarts: 3"),
            );
            ctx.expect(infoText).toContain("State: failed");
            ctx.expect(infoText).toContain("Restarts: 3");

            const terminalFailure = await ctx.waitFor(
                (active) => active.app.boards.list(),
                (boards) => {
                    const service = boards.find((board) => sameRoot(board.root, root))?.service;
                    return service?.state === "failed" && service.restartCount === 3 && service.pid === undefined;
                },
            );
            ctx.expect(terminalFailure.find((board) => sameRoot(board.root, root)).service.state).toBe("failed");
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("a board service opens a page through an open capability", async (ctx) => {
        const root = fixtureBoard(ctx, CALLER_BOARD);
        let pageId;
        try {
            await trustFixtureBoard(ctx, root);
            // A service call targets the last focused window, which must not depend on the desktop.
            await inMain(ctx, "openWindows.windows.forEach((entry) => entry.window?.window.emit('focus')); return true;");
            const payload = { content: "made-up service text", language: "plaintext", title: "service-open.txt" };
            const reply = await ctx.app.boards.requestService(root, { op: "open-text", payload });
            ctx.expect({ ok: reply.ok, message: reply.message }).toEqual({ ok: true, message: undefined });
            pageId = reply.value.pageId;
            ctx.expect(pageId).toBeTruthy();
            ctx.expect(reply.value.result).toBe(null);
            await ctx.waitFor(
                (active) => active.app.pages[pageId].content,
                (content) => content === payload.content,
            );

            const untitled = await ctx.app.boards.requestService(root,
                { op: "open-text", payload: { content: payload.content, language: payload.language } });
            ctx.expect({ ok: untitled.ok, code: untitled.code }).toEqual({ ok: false, code: "rejected" });
            ctx.expect(untitled.message).toContain("title");
        } finally {
            await cleanupFixture(ctx, root, [pageId]);
        }
    }),

    serviceTest("capability limits: cycle, timeout, busy, slots released", async (ctx) => {
        const root = fixtureBoard(ctx, CALLER_BOARD);
        try {
            await trustFixtureBoard(ctx, root);
            const outcome = JSON.parse(await ctx.script(`
                const probe = await app.capabilities.get("test.invocation.probe");
                const recursed = await probe.recurse();
                const round = async () => {
                    const codes = await Promise.all(Array.from({ length: 33 },
                        () => probe.hang().then(() => "answered", (error) => error.code)));
                    const counts = {};
                    for (const code of codes) counts[code] = (counts[code] ?? 0) + 1;
                    return counts;
                };
                return JSON.stringify({ recursed, first: await round(), second: await round() });
            `));
            ctx.expect(outcome.recursed).toEqual({ code: "cycle" });
            ctx.expect(outcome.first).toEqual({ busy: 1, timeout: 32 });
            ctx.expect(outcome.second).toEqual({ busy: 1, timeout: 32 });
        } finally {
            await cleanupFixture(ctx, root);
        }
    }),

    serviceTest("a failed start leaves no settings subscription behind", async (ctx) => {
        const root = fixtureBoard(ctx, RESTART_BOARD);
        const marker = path.join(root, "first-attempt.done");
        const logPath = path.join(root, "ui.log");
        try {
            await rm(marker, { force: true });
            await trustFixtureBoard(ctx, root);
            await ctx.app.fs.write(logPath, "");
            ctx.expect(await ctx.app.boards.requestService(root, {})).toEqual({ ok: true });
            await ctx.waitFor(() => readFile(logPath, "utf8"), (text) => text.includes("restart-fixture ready"));
            await new Promise((resolve) => setTimeout(resolve, 500));
            const log = await readFile(logPath, "utf8");
            ctx.expect(log.split("\n").filter((line) => line.includes("Board settings subscription failed"))).toEqual([]);
        } finally {
            await cleanupFixture(ctx, root);
            await rm(marker, { force: true });
        }
    }),

    serviceTest("stop keeps its codes for a pending request and an open channel", async (ctx) => {
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        let page;
        try {
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            await page.editor.evaluate(`async () => {
                const channel = await window.persephone.service.openChannel({ op: "round-trip" });
                channel.onClose((reason) => { window.closeReason = { code: reason.code, message: reason.message }; });
                window.persephone.service.request({ op: "hang" })
                    .then(() => { window.requestError = "answered"; }, (error) => { window.requestError = { code: error.code }; });
                // The answered request shows that the service already holds the hanging one.
                await window.persephone.service.request({ op: "echo", value: "after-hang" });
            }`);
            await ctx.app.boards.stopService(root);
            const outcome = await ctx.waitFor(
                () => page.editor.evaluate("() => ({ request: window.requestError ?? null, close: window.closeReason ?? null })"),
                (value) => value.request !== null && value.close !== null,
            );
            ctx.expect(outcome).toEqual({
                request: { code: "service-exited" },
                close: { code: "service-exited", message: "The board service was stopped." },
            });
        } finally {
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),

    serviceTest("an open provider document is watched again after its service crashes", async (ctx) => {
        const root = fixtureBoard(ctx, WATCH_BOARD);
        const source = path.join(root, "watched-text.txt");
        let textPageId;
        try {
            await rm(source, { force: true });
            await trustFixtureBoard(ctx, root);
            await stopFixtureService(ctx, root);
            const before = new Set((await ctx.app.pages.all).map((page) => page.id));
            await ctx.script("await app.openRawLink('us2504watch://fixture/item.txt'); return 'opened'");
            textPageId = await ctx.waitFor(
                async (active) => (await active.app.pages.all).find((page) => !before.has(page.id))?.id ?? null,
                (id) => id !== null,
            );
            await ctx.waitFor(
                (active) => active.app.pages[textPageId].content,
                (content) => content === "made-up watched text",
            );
            const stats = () => ctx.app.boards.requestService(root, { op: "watch-stats" });
            await ctx.waitFor(stats, (value) => value.watches >= 1);
            const pid = (await serviceRecord(ctx, root)).pid;
            await writeFile(source, "made-up text written while the service was down");
            await ctx.app.boards.requestService(root, { op: "crash" });
            await ctx.waitFor(
                async () => (await serviceRecord(ctx, root)).pid,
                (current) => current !== pid,
                { timeout: 15000 },
            );
            await ctx.waitFor(
                (active) => active.app.pages[textPageId].content,
                (content) => content === "made-up text written while the service was down",
                { timeout: 15000 },
            );
            await ctx.waitFor(stats, (value) => value.watches >= 1);
        } finally {
            await cleanupFixture(ctx, root, [textPageId]);
            await rm(source, { force: true });
        }
    }),

    serviceTest("a slow service stop does not hold up another board", async (ctx) => {
        const slowRoot = fixtureBoard(ctx, SLOW_STOP_BOARD);
        const root = fixtureBoard(ctx, ROUND_TRIP_BOARD);
        const manifestPath = path.join(slowRoot, "board-manifest.json");
        const marker = path.join(slowRoot, "shutdown.started");
        const original = await readFile(manifestPath, "utf8");
        let page;
        let starting;
        try {
            await rm(marker, { force: true });
            await trustFixtureBoard(ctx, slowRoot);
            await trustFixtureBoard(ctx, root);
            page = await openBoardPage(ctx, root);
            const { pid } = await ctx.app.boards.requestService(slowRoot, { op: "identity" });

            // Another name is another board: the recheck ends the trust and stops the service, which takes 2 s.
            await writeFile(manifestPath, original.replace("Slow Stop Fixture", "Slow Stop Fixture Renamed"));
            starting = ctx.app.boards.startService(slowRoot).then(() => null, (error) => error);
            await ctx.waitFor(() => fileExists(marker), (exists) => exists, { timeout: 10000 });
            await page.editor.evaluate(
                "async () => await window.persephone.execute('node scripts/environment.mjs').getJson(/@@RESULT@@(.*)/)",
            );
            ctx.expect(processAlive(pid)).toBe(true);
            await starting;

            // A new start of the same board waits for the old process to be gone.
            await writeFile(manifestPath, original);
            await rm(marker, { force: true });
            await trustFixtureBoard(ctx, slowRoot);
            const next = await ctx.app.boards.requestService(slowRoot, { op: "identity" });
            await writeFile(manifestPath, original.replace("Slow Stop Fixture", "Slow Stop Fixture Renamed"));
            starting = ctx.app.boards.startService(slowRoot).then(() => null, (error) => error);
            await ctx.waitFor(() => fileExists(marker), (exists) => exists, { timeout: 10000 });
            await writeFile(manifestPath, original);
            await trustFixtureBoard(ctx, slowRoot);
            const restarted = await ctx.app.boards.requestService(slowRoot, { op: "identity" });
            ctx.expect(restarted.pid === next.pid).toBe(false);
            ctx.expect(processAlive(next.pid)).toBe(false);
        } finally {
            await starting;
            await writeFile(manifestPath, original);
            await rm(marker, { force: true });
            await cleanupFixture(ctx, slowRoot);
            await cleanupFixture(ctx, root, [page?.id]);
        }
    }),
];
