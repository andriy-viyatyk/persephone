import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { closeBoardPage, waitForBoardDialog } from "../../helpers/boards.mjs";
import { startCall } from "../../helpers/pending-call.mjs";

const fixtureRoot = "boards/bundled/us2432-terminal-copy";

async function openFolderMenu(ctx, folderId, label) {
    await ctx.app.window.menuBar.open(folderId);
    const rowId = await ctx.waitFor((active) => active.app.window.screen.evaluate(`() => {
        const rows = Array.from(document.querySelector('[data-name="menubar-folders"]')?.querySelectorAll('[data-type="list-item"]') ?? []);
        return rows.find((item) => item.textContent.trim().endsWith(${JSON.stringify(label)}))?.id ?? null;
    }`), (value) => typeof value === "string" && value.length > 0);
    const selector = `[data-name="menubar-folders"] [id=${JSON.stringify(rowId)}]`;
    await ctx.app.window.screen.click(selector);
    await ctx.waitFor((active) => active.app.window.menuBar.selected.id, (id) => id === folderId);
    await ctx.call("window.screen.click", [selector, { button: "right" }], { dialog: true });
}

async function closePage(ctx, pageId) {
    if (!pageId) return;
    await closeBoardPage(ctx, pageId);
}

const tabPath = (pageId, tab, member) => `pages[${JSON.stringify(pageId)}].editor.app.tabs[${tab}].${member}`;
const boardModule = 'await import(new URL("./board-context.js", location.href).href)';

/** Opens a Terminal page on a fresh fixture folder, hands it to the test, and closes and removes both. */
async function withTerminal(ctx, name, body) {
    const folder = ctx.fixture(`boards/bundled/${name}`);
    let pageId;
    try {
        await ctx.app.fs.removeDir(folder, true);
        await ctx.app.fs.mkdir(folder);
        const opened = await ctx.call('capabilities["terminal.session"].open', [{ cwd: folder }], { timeout: 60000 });
        pageId = opened?.pageId;
        ctx.expect(opened?.result?.error).toBe(undefined);
        await body({ pageId, editor: ctx.app.pages[pageId].editor });
    } finally {
        await closePage(ctx, pageId);
        await ctx.app.fs.removeDir(folder, true).catch(() => undefined);
    }
}

/** run refuses (sending nothing) until the shell has reported an idle prompt, so try until it does. */
async function runAtPrompt(ctx, pageId, tab, command) {
    let refusal = "";
    try {
        return await ctx.waitFor(async (active) => {
            try { return await active.call(tabPath(pageId, tab, "run"), [command], { timeout: 60000 }); }
            catch (error) { refusal = String(error.message ?? error); return null; }
        }, Boolean, { timeout: 30000 });
    } catch (error) {
        throw new Error(`run(${command}) never started. Last refusal: ${refusal || error.message}`);
    }
}

export default [
    test("hides a retired catalog offer at its configured app version", async (ctx) => {
        await ctx.app.boards.checkPublishedUpdates(true);
        const entries = await ctx.app.boards.searchPublished();
        ctx.expect(entries.some((entry) => entry.id === "us2432-retired")).toBe(false);
    }, { requires: ["launch"] }),

    test("Open Terminal here uses bundled mode without external terminal support", async (ctx) => {
        const folder = ctx.fixture("boards/bundled/terminal-menu-work");
        const label = "US-2432 bundled terminal menu";
        const originalTarget = await ctx.app.settings.get("terminal.open-in");
        const wasOpen = await ctx.app.window.menuBar.isOpen;
        const selectedId = await ctx.app.window.menuBar.selected.id;
        let folderId;
        let pageId;
        try {
            await ctx.app.fs.removeDir(folder, true);
            await ctx.app.fs.mkdir(folder);
            await ctx.app.settings.set("terminal.open-in", "persephone");
            const pagesBefore = new Set((await ctx.app.pages.all).map((entry) => entry.id));
            folderId = await ctx.app.menuFolders.add({ name: label, path: folder });
            await openFolderMenu(ctx, folderId, label);
            await ctx.call("menus[0].click", ["open-terminal-here"], { dialog: true });
            pageId = await ctx.waitFor((active) => active.app.pages.activePage.id,
                (id) => typeof id === "string" && !pagesBefore.has(id));
            const boardRoot = await ctx.waitFor((active) => active.app.pages[pageId].editor.boardRoot,
                (root) => typeof root === "string" && root.length > 0);
            ctx.expect(boardRoot.replace(/\\/g, "/")).toContain("assets/boards/terminal");
        } finally {
            await ctx.call("menus[0].close", [], { dialog: true }).catch(() => undefined);
            await closePage(ctx, pageId);
            if (folderId) await ctx.app.menuFolders.remove(folderId).catch(() => undefined);
            await ctx.app.settings.set("terminal.open-in", originalTarget);
            await ctx.app.fs.removeDir(folder, true);
            if (wasOpen) await ctx.app.window.menuBar.open(selectedId).catch(() => undefined);
            else await ctx.app.window.menuBar.close().catch(() => undefined);
        }
    }, { requires: ["launch"] }),

    test("bundled Terminal replaces a trusted same-identity copy and disabling it restores eligibility", async (ctx) => {
        const root = path.join(ctx.fixture(fixtureRoot), "terminal-copy");
        const manifest = JSON.parse(await ctx.app.fs.read(ctx.fixture(`${fixtureRoot}/board-manifest.json`)));
        const previousDisabled = await ctx.app.settings.get("disabled-bundled-boards");
        let trusted = false;
        const pageIds = [];
        try {
            await ctx.app.fs.removeDir(root, true);
            await ctx.app.fs.mkdir(root);
            await ctx.app.fs.write(path.join(root, "board-manifest.json"), JSON.stringify(manifest, null, 2));
            await ctx.app.fs.write(path.join(root, "index.html"), "<!doctype html><title>Terminal copy</title>");
            const registered = startCall(ctx, "boards.registerBoard", [root]);
            await waitForBoardDialog(ctx, "Trust this board?");
            await ctx.call("dialogs[0].click", ["Trust Board"], { dialog: true });
            trusted = await registered() === "true";
            ctx.expect(trusted).toBe(true);
            ctx.expect((await ctx.app.boards.list()).some((board) => board.root === root)).toBe(false);
            const pagesBefore = new Set((await ctx.app.pages.all).map((entry) => entry.id));
            await ctx.app.boards.openBoard(root);
            const routedPageId = await ctx.waitFor((active) => active.app.pages.activePage.id,
                (id) => typeof id === "string" && !pagesBefore.has(id));
            pageIds.push(routedPageId);
            const routedRoot = await ctx.waitFor((active) => active.app.pages[routedPageId].editor.boardRoot,
                (value) => typeof value === "string" && value.length > 0);
            ctx.expect(routedRoot.replace(/\\/g, "/")).toContain("assets/boards/terminal");
            await ctx.app.settings.set("disabled-bundled-boards", [...previousDisabled, "terminal"]);
            await ctx.waitFor((active) => active.app.boards.list(), (boards) => boards.some((board) => board.root === root && board.trusted));
        } finally {
            for (const pageId of pageIds) await closePage(ctx, pageId);
            await ctx.app.settings.set("disabled-bundled-boards", previousDisabled);
            if (trusted) await ctx.app.boards.unregisterBoard(root).catch(() => undefined);
            await ctx.app.fs.removeDir(root, true);
        }
    }, { requires: ["launch"] }),

    test("bundled Terminal opens a shell in the requested folder and runs a command", async (ctx) => {
        // US-2433: a test instance starts from the build folder, so node-pty must be found from the repository root.
        const folder = ctx.fixture("boards/bundled/terminal-session-work");
        let pageId;
        try {
            await ctx.app.fs.removeDir(folder, true);
            await ctx.app.fs.mkdir(folder);
            const opened = await ctx.call('capabilities["terminal.session"].open', [{ cwd: folder }], { timeout: 60000 });
            pageId = opened?.pageId;
            ctx.expect(opened?.result?.error).toBe(undefined);
            ctx.expect(typeof opened?.result?.tabId).toBe("string");
            // The open confirms the shell started; its integration script may report the first idle prompt a little
            // later, and run refuses (sending nothing) until it has.
            const run = await ctx.waitFor(async (active) => {
                try { return await active.call(`pages[${JSON.stringify(pageId)}].editor.app.tabs[0].run`, ["echo us2433-marker; pwd"], { timeout: 60000 }); }
                catch (error) { if (String(error).includes("has not reported an idle prompt")) return null; throw error; }
            }, Boolean, { timeout: 30000 });
            ctx.expect(run.timedOut).toBe(false);
            ctx.expect(run.output).toContain("us2433-marker");
            ctx.expect(run.output).toContain("terminal-session-work");
        } finally {
            await closePage(ctx, pageId);
            await ctx.app.fs.removeDir(folder, true).catch(() => undefined);
        }
    }, { requires: ["launch"] }),

    test("an agent can run in a resumed Terminal tab after a board reload", async (ctx) => {
        await withTerminal(ctx, "us2603-resume", async ({ pageId, editor }) => {
            await runAtPrompt(ctx, pageId, 0, "echo us2603-before");
            await editor.evaluate("() => { window.us2603OldDocument = true; }");
            await editor.reload();
            await ctx.waitFor(async () => {
                try {
                    if (await editor.evaluate("() => window.us2603OldDocument === true")) return null;
                    return await ctx.call(tabPath(pageId, 0, "status"));
                } catch { return null; }
            }, (status) => status === "running", { timeout: 30000 });
            const run = await runAtPrompt(ctx, pageId, 0, "echo us2603-after");
            ctx.expect(run.output).toContain("us2603-after");
        });
    }, { requires: ["launch", "windows"] }),

    test("the exit message stands after the last output", async (ctx) => {
        await withTerminal(ctx, "us2603-exit", async ({ pageId, editor }) => {
            await runAtPrompt(ctx, pageId, 0, "echo us2603-ready");
            // Slow output processing, so the exit message arrives while output still waits in the board's queue.
            await editor.evaluate(`async () => {
                const { state } = ${boardModule};
                const term = state.tabs[0].term;
                const write = term.write.bind(term);
                term.write = (data, done) => { setTimeout(() => write(data, done), 50); };
            }`);
            await ctx.call(tabPath(pageId, 0, "type"),
                [`node -e "for(let i=0;i<8000;i++)console.log('us2603 line '+i)"; exit\r`]);
            const read = `async () => {
                const { state, t } = ${boardModule};
                const tab = state.tabs[0];
                const buffer = tab.term.buffer.active;
                const lines = [];
                for (let row = 0; row < buffer.length; row += 1) lines.push(buffer.getLine(row).translateToString(true));
                const exit = "[" + t("state.exitedCode", { code: 0 }) + "]";
                const written = lines.filter((line) => line.trim());
                return { status: tab.status, hasLast: lines.includes("us2603 line 7999"),
                    hasExit: written.includes(exit), exitIsLast: written.at(-1) === exit };
            }`;
            const seen = await ctx.waitFor(() => editor.evaluate(read),
                (value) => value.status === "ended" && value.hasLast && value.hasExit, { timeout: 90000 });
            ctx.expect(seen).toEqual({ status: "ended", hasLast: true, hasExit: true, exitIsLast: true });
        });
    }, { requires: ["launch", "windows"] }),

    test("an OSC 8 link shows its target and opens it", async (ctx) => {
        await withTerminal(ctx, "us2603-link", async ({ pageId, editor }) => {
            const url = "https://example.invalid/us2603";
            await runAtPrompt(ctx, pageId, 0,
                String.raw`node -e "process.stdout.write('\x1b]8;;https://example.invalid/us2603\x07us2603-link\x1b]8;;\x07\n')"`);
            // Nothing may open a browser or ask: record both, and stop before the click if a stand-in did not take.
            const stubbed = await editor.evaluate(`() => {
                window.us2603 = { opened: [], confirms: 0 };
                window.confirm = () => { window.us2603.confirms += 1; return false; };
                window.open = () => null;
                const record = (url) => { window.us2603.opened.push(url); return Promise.resolve(); };
                window.persephone.openRawLink = record;
                return window.persephone.openRawLink === record;
            }`);
            ctx.expect(stubbed).toBe(true);
            const mouse = (type) => editor.evaluate(`async () => {
                const { state } = ${boardModule};
                const tab = state.tabs[0];
                const buffer = tab.term.buffer.active;
                for (let y = 0; y < tab.term.rows; y += 1) {
                    if (buffer.getLine(buffer.viewportY + y)?.translateToString(true) !== "us2603-link") continue;
                    const screen = tab.host.querySelector(".xterm-screen");
                    const box = screen.getBoundingClientRect();
                    screen.dispatchEvent(new MouseEvent(${JSON.stringify(type)}, { bubbles: true, composed: true,
                        button: 0, clientX: box.left + 2.5 * box.width / tab.term.cols,
                        clientY: box.top + (y + 0.5) * box.height / tab.term.rows }));
                    return true;
                }
                return false;
            }`);
            // Hovering is done when xterm shows the pointer cursor, with or without a tooltip.
            await ctx.waitFor(async () => (await mouse("mousemove"))
                && editor.evaluate("() => Boolean(document.querySelector('.xterm-cursor-pointer'))"), Boolean);
            const hover = await editor.evaluate(`() => {
                const box = document.querySelector("#link-hover");
                return box && !box.hidden ? box.textContent : null;
            }`);
            await mouse("mousedown");
            await mouse("mouseup");
            const seen = await editor.evaluate("() => window.us2603");
            ctx.expect({ hover, ...seen }).toEqual({ hover: url, opened: [url], confirms: 0 });
        });
    }, { requires: ["launch", "windows"] }),

    test("Restart keeps the place in the list and the start folder", async (ctx) => {
        await withTerminal(ctx, "us2603-restart", async ({ pageId, editor }) => {
            await runAtPrompt(ctx, pageId, 0, "echo us2603-ready");
            await ctx.call(`pages[${JSON.stringify(pageId)}].editor.app.newTab`, [], { timeout: 60000 });
            const ids = [await ctx.call(tabPath(pageId, 0, "id")), await ctx.call(tabPath(pageId, 1, "id"))];
            await ctx.call(tabPath(pageId, 0, "type"), ["exit\r"]);
            await ctx.waitFor(tabPath(pageId, 0, "status"), (status) => status === "ended", { timeout: 30000 });
            await editor.evaluate(`async () => {
                const { run } = ${boardModule};
                document.querySelector(".tab-row").click();
                run("restartSelected");
            }`);
            const tabs = await ctx.waitFor(() => editor.evaluate(`async () => {
                const { state } = ${boardModule};
                return state.tabs.map((tab) => ({ id: tab.id, status: tab.status }));
            }`), (value) => value.length === 2 && value.every((tab) => tab.status === "running")
                && value.some((tab) => !ids.includes(tab.id)), { timeout: 30000 });
            const position = tabs.findIndex((tab) => !ids.includes(tab.id));
            const run = await runAtPrompt(ctx, pageId, position, "pwd");
            ctx.expect({ position, startFolder: run.output.includes("us2603-restart") })
                .toEqual({ position: 0, startFolder: true });
        });
    }, { requires: ["launch", "windows"] }),

    test("the tab menu closes one tab, the tabs below and the other tabs", async (ctx) => {
        await withTerminal(ctx, "us2678-tab-menu", async ({ pageId, editor }) => {
            const newTab = () => ctx.call(`pages[${JSON.stringify(pageId)}].editor.app.newTab`, [], { timeout: 60000 });
            const read = () => editor.evaluate(`async () => {
                const { state } = ${boardModule};
                return { ids: state.tabs.map((tab) => tab.id), selected: state.selected };
            }`);
            const openMenu = async (id) => {
                await editor.click(`.tab-row[data-id="${id}"]`, { button: "right" });
                return ctx.waitFor(() => editor.evaluate(`() => [...document.querySelectorAll(".popup-menu-item")]
                    .map((item) => item.textContent + (item.disabled ? " (disabled)" : ""))`), (items) => items.length > 0);
            };
            const choose = (index) => editor.click(`.popup-menu-item:nth-child(${index})`);
            const menuGone = () => ctx.waitFor(() => editor.evaluate("() => !document.querySelector('.popup-menu')"), Boolean);

            for (let count = 0; count < 4; count += 1) await newTab();
            const [first, second, third, fourth, fifth] = (await read()).ids;

            // The last tab has nothing below it; Escape closes nothing.
            ctx.expect(await openMenu(fifth)).toEqual(["Close", "Close Other Tabs", "Close Tabs Below (disabled)"]);
            await editor.pressKey("Escape");
            await menuGone();
            ctx.expect((await read()).ids).toEqual([first, second, third, fourth, fifth]);

            // Closing a tab that is not selected keeps the selection.
            await editor.click(`.tab-row[data-id="${fourth}"]`);
            await openMenu(first);
            await choose(1);
            ctx.expect(await ctx.waitFor(read, (value) => value.ids.length === 4))
                .toEqual({ ids: [second, third, fourth, fifth], selected: fourth });

            // The selected tab is among the closed ones, so the tab of the menu becomes the selected one.
            await openMenu(third);
            await choose(3);
            ctx.expect(await ctx.waitFor(read, (value) => value.ids.length === 2))
                .toEqual({ ids: [second, third], selected: third });

            await openMenu(second);
            await choose(2);
            ctx.expect(await ctx.waitFor(read, (value) => value.ids.length === 1)).toEqual({ ids: [second], selected: second });
            ctx.expect(await openMenu(second)).toEqual(["Close", "Close Other Tabs (disabled)", "Close Tabs Below (disabled)"]);
            await editor.pressKey("Escape");
            await menuGone();
            const run = await runAtPrompt(ctx, pageId, 0, "echo us2678-alive");
            ctx.expect(run.output).toContain("us2678-alive");
        });
    }, { requires: ["launch"] }),
];
