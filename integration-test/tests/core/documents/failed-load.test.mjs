import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { collectionText, request, waitForRestClient } from "../../boards/rest-client/helpers.mjs";
import { activatePage, closeBrowserPage, fixturePage, openBrowserPage } from "../../browser/helpers.mjs";
import { denyAccess, restoreAccess } from "../../helpers/deny-access.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import {
    clickSidebarRow, elementShown, elementText, explorerTreeRows, openExplorerFixture,
} from "../../helpers/sidebar-helpers.mjs";
import {
    click, closeOwnedPages, content, dialogTitle, member, savedState, setContent, tabDeleted, waitDialog, waitNoDialog,
} from "./helpers.mjs";

// US-2567: a document that could not be read shows the reason and Retry, and is never taken as empty.

const WAIT = { timeout: 10000 };
const TREE_ROW = '[data-type="tree-provider-view"] [role="treeitem"]';

async function folder(ctx, name) {
    const root = ctx.fixture(`us-2567/${name}`);
    await rm(root, { recursive: true, force: true });
    await mkdir(root, { recursive: true });
    return root;
}

async function open(ctx, opened, target) {
    const page = await ctx.app.pages.openFile(target);
    opened.push(page.id);
    return page.id;
}

const scoped = (id, selector) => `[data-page-id=${JSON.stringify(id)}] ${selector}`;
const shellSelector = (state = "error") => `[data-name="page-loading-shell"][data-state="${state}"]`;
const retrySelector = (id) => scoped(id, '[data-name="page-loading-retry"]');

/** Wait for the loading shell of the page (or of the active page) and return its text. */
async function waitShell(ctx, id, state = "error") {
    const selector = id ? scoped(id, shellSelector(state)) : shellSelector(state);
    await ctx.waitFor(() => elementShown(ctx, selector), Boolean,
        { ...WAIT, message: `The page shows no loading shell in state "${state}".` });
    return elementText(ctx, selector);
}

async function retry(ctx, id) {
    await ctx.app.window.screen.click(retrySelector(id));
}

async function waitContent(ctx, id, text) {
    // A read while the load is still running throws; keep asking.
    await ctx.waitFor(() => content(ctx, id), (value) => value === text, { ...WAIT, retryErrors: true });
    await ctx.waitFor(() => elementShown(ctx, scoped(id, '[data-name="page-loading-shell"]')), (shown) => !shown, WAIT);
}

/** The restart must find the page, with its file, in the saved window state. */
const waitSaved = (ctx, id) => ctx.waitFor(() => savedState(ctx), (state) => state?.pages.some(
    (page) => page.id === id && JSON.stringify(page).includes("sourceStamp")), WAIT);

const scriptTry = (ctx, id, body) => ctx.script(
    `const p = app.pages.findPage(${JSON.stringify(id)});
     try { ${body}; return "done"; } catch (e) { return "error: " + e.message; }`,
);

/** A drive letter that nothing uses, from Z: down. */
function freeDriveLetter() {
    for (let code = "Z".charCodeAt(0); code > "D".charCodeAt(0); code--) {
        const letter = String.fromCharCode(code);
        if (!existsSync(`${letter}:\\`)) return letter;
    }
    throw new Error("No free drive letter.");
}

function document(name, folderName, body, requires) {
    return test(`failed-load: ${name}`, async (ctx) => {
        const root = await folder(ctx, folderName);
        const opened = [];
        const cleanups = [];
        try {
            await body(ctx, root, opened, (step) => cleanups.push(step));
        } finally {
            for (const step of cleanups.reverse()) {
                try { await step(); } catch { /* keep the test result */ }
            }
            await closeOwnedPages(ctx, opened);
        }
    }, requires ? { requires } : undefined);
}

/** A lock that the test releases itself, and that cleanup releases in any case. */
async function held(defer, file) {
    let release = await lockFile(file, "None");
    const unlock = async () => {
        const current = release;
        release = undefined;
        await current?.();
    };
    defer(unlock);
    return unlock;
}

export default [
    document("a locked file shows the reason and Retry, is not saved, and loads on Retry", "locked",
        async (ctx, root, opened, defer) => {
            const file = path.join(root, "locked.txt");
            await writeFile(file, "precious text\n");
            const unlock = await held(defer, file);
            const id = await open(ctx, opened, file);
            ctx.expect(await waitShell(ctx, id)).toContain("in use");
            ctx.expect(await scriptTry(ctx, id, "await p.save()")).toContain("error:");
            await unlock();
            ctx.expect(await readFile(file, "utf8")).toBe("precious text\n");

            await retry(ctx, id);
            await waitContent(ctx, id, "precious text\n");
            ctx.expect(await elementShown(ctx, scoped(id, '[data-name="page-editor"]'))).toBe(true);
            await setContent(ctx, id, "edited after retry\n");
            ctx.expect(await scriptTry(ctx, id, "await p.save()")).toBe("done");
            ctx.expect(await readFile(file, "utf8")).toBe("edited after retry\n");
        }, ["windows"]),

    document("a CSV without read permission shows the shell in the grid editor and loads after Retry", "grid",
        async (ctx, root, opened, defer) => {
            const text = "name,city\nAda,Kyiv\nBo,Lviv\n";
            const twin = path.join(root, "twin.grid.csv");
            const file = path.join(root, "denied.grid.csv");
            await writeFile(twin, text);
            await writeFile(file, text);
            const grid = async (id) => ({
                columns: (await ctx.app.pages[id].editor.columns).map((column) => column.key),
                rows: await ctx.app.pages[id].editor.rows,
            });
            const twinId = await open(ctx, opened, twin);
            await ctx.waitFor(() => ctx.app.pages[twinId].editor.rows, (rows) => rows.length > 0, WAIT);
            const expected = await grid(twinId);

            denyAccess(file, "(RD)");
            defer(() => restoreAccess(file));
            const id = await open(ctx, opened, file);
            ctx.expect(await waitShell(ctx, id)).toContain("permission");
            restoreAccess(file);
            await retry(ctx, id);
            await waitContent(ctx, id, text);
            await ctx.waitFor(() => ctx.app.pages[id].editor.rows, (rows) => rows.length > 0, WAIT);
            ctx.expect(await grid(id)).toEqual(expected);
            ctx.expect(await readFile(file, "utf8")).toBe(text);
        }, ["windows"]),

    document("a click on an unreadable file in the Explorer keeps the tree", "explorer",
        async (ctx, root, opened, defer) => {
            const fixture = await openExplorerFixture(ctx, "us-2567/explorer/tree", {
                "locked.txt": "locked text\n",
                "other.txt": "other text\n",
            });
            opened.push(fixture.pageId);
            await held(defer, path.join(fixture.folderPath, "locked.txt"));
            await clickSidebarRow(ctx, TREE_ROW, "locked.txt");
            await waitShell(ctx, fixture.pageId);
            const rows = await explorerTreeRows(ctx);
            ctx.expect(rows.some((row) => row.includes("other.txt"))).toBe(true);
            await clickSidebarRow(ctx, TREE_ROW, "other.txt");
            await waitContent(ctx, fixture.pageId, "other text\n");
        }, ["windows"]),

    document("a restored tab with a locked file shows the error, then loads", "restore",
        async (ctx, root, opened, defer) => {
            const file = path.join(root, "restored.txt");
            await writeFile(file, "kept over the restart\n");
            const id = await open(ctx, opened, file);
            await waitContent(ctx, id, "kept over the restart\n");
            await waitSaved(ctx, id);
            let unlock;
            await ctx.restartApp(async () => { unlock = await held(defer, file); });
            await ctx.app.pages.showPage(id);
            ctx.expect(await waitShell(ctx, id)).toContain("in use");
            await unlock();
            await retry(ctx, id);
            await waitContent(ctx, id, "kept over the restart\n");
        }, ["windows", "launch"]),

    document("a script cannot read the content of a failed page", "script",
        async (ctx, root, opened, defer) => {
            const file = path.join(root, "script.txt");
            await writeFile(file, "not for an empty read\n");
            const unlock = await held(defer, file);
            const id = await open(ctx, opened, file);
            ctx.expect(await scriptTry(ctx, id, "return 'read: ' + JSON.stringify(p.content)")).toContain("could not be loaded");
            ctx.expect(await scriptTry(ctx, id, "p.content = 'x'")).toContain("could not be loaded");
            ctx.expect(await ctx.callText(member(id, "loadError"))).toContain("in use");
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === id)).toBe(true);
            await unlock();
            ctx.expect(await readFile(file, "utf8")).toBe("not for an empty read\n");
        }, ["windows"]),

    document("opening the same file again after unlock loads it", "again",
        async (ctx, root, opened, defer) => {
            const file = path.join(root, "again.txt");
            await writeFile(file, "read on the second open\n");
            const unlock = await held(defer, file);
            const id = await open(ctx, opened, file);
            await unlock();
            ctx.expect(await open(ctx, opened, file)).toBe(id);
            await waitContent(ctx, id, "read on the second open\n");
        }, ["windows"]),

    document("a missing file opens as an empty deleted page", "missing",
        async (ctx, root, opened) => {
            const file = path.join(root, "not-there.txt");
            const id = await open(ctx, opened, file);
            await ctx.waitFor(() => tabDeleted(ctx, id), Boolean, WAIT);
            ctx.expect(await content(ctx, id)).toBe("");
            ctx.expect(await elementShown(ctx, scoped(id, '[data-name="page-loading-shell"]'))).toBe(false);
            await setContent(ctx, id, "typed into a new file\n");
            ctx.expect(await content(ctx, id)).toBe("typed into a new file\n");
            await setContent(ctx, id, "");
        }),

    document("a Mneme page waits while Mneme is not connected", "mneme",
        async (ctx, root, opened) => {
            const known = new Set((await ctx.app.pages.all).map((page) => page.id));
            await ctx.app.pages.openUrl("mneme://none/x.md");
            const pages = await ctx.waitFor(() => ctx.app.pages.all,
                (items) => items.some((page) => !known.has(page.id)), WAIT);
            const id = pages.find((page) => !known.has(page.id)).id;
            opened.push(id);
            ctx.expect(await waitShell(ctx, id, "waiting")).toContain("Mneme");
        }),

    document("a file on a drive that is away is not shown as empty or deleted", "drive",
        async (ctx, root, opened, defer) => {
            await writeFile(path.join(root, "file.txt"), "on the drive\n");
            const letter = freeDriveLetter();
            let mapped = false;
            const map = () => {
                execFileSync("subst.exe", [`${letter}:`, root], { windowsHide: true });
                mapped = true;
            };
            const unmap = () => {
                if (!mapped) return;
                execFileSync("subst.exe", [`${letter}:`, "/d"], { windowsHide: true });
                mapped = false;
            };
            defer(unmap);
            map();
            const id = await open(ctx, opened, `${letter}:\\file.txt`);
            await waitContent(ctx, id, "on the drive\n");
            await waitSaved(ctx, id);
            await ctx.restartApp(unmap);
            await ctx.app.pages.showPage(id);
            ctx.expect(await waitShell(ctx, id)).toContain("not available");
            ctx.expect(await tabDeleted(ctx, id)).toBe(false);
            map();
            // The page watches its file, so it may load by itself before the click. The text proves the end either way.
            await ctx.app.window.screen.click(retrySelector(id), { timeout: 1000 }).catch(() => undefined);
            await waitContent(ctx, id, "on the drive\n");
        }, ["windows", "launch"]),

    document("a content-host board shows the reason instead of its frame, and loads on Retry", "board",
        async (ctx, root, opened, defer) => {
            const text = collectionText([request("r1", "First", "", "GET", "http://127.0.0.1/one")]);
            const twin = path.join(root, "twin.rest.json");
            const file = path.join(root, "locked.rest.json");
            await writeFile(twin, text);
            await writeFile(file, text);
            const frames = (id) => ctx.call("window.screen.evaluate",
                [`() => document.querySelectorAll(${JSON.stringify(scoped(id, "iframe"))}).length`]);
            const twinId = await open(ctx, opened, twin);
            await waitForRestClient(ctx, twinId);
            ctx.expect(await frames(twinId) > 0).toBe(true);

            const unlock = await held(defer, file);
            const id = await open(ctx, opened, file);
            ctx.expect(await waitShell(ctx, id)).toContain("in use");
            ctx.expect(await frames(id)).toBe(0);
            await unlock();
            ctx.expect(await readFile(file, "utf8")).toBe(text);
            await retry(ctx, id);
            const model = await waitForRestClient(ctx, id);
            ctx.expect(model.requests.map((item) => item.name)).toEqual(["First"]);
            ctx.expect(await readFile(file, "utf8")).toBe(text);
        }, ["windows"]),

    document("Back to a locked file shows the reason and keeps the history entry", "back",
        async (ctx, root, opened, defer) => {
            const first = path.join(root, "first.txt");
            const second = path.join(root, "second.txt");
            await writeFile(first, "first text\n");
            await writeFile(second, "second text\n");
            const id = await open(ctx, opened, first);
            await waitContent(ctx, id, "first text\n");
            await ctx.script(`await app.pages.navigatePageTo(${JSON.stringify(id)}, ${JSON.stringify(second)}); return true;`);
            await waitContent(ctx, id, "second text\n");
            const unlock = await held(defer, first);
            await ctx.script(`await app.pages.findPage(${JSON.stringify(id)}).history.back(); return true;`);
            ctx.expect(await waitShell(ctx, id)).toContain("in use");
            await unlock();
            await retry(ctx, id);
            await waitContent(ctx, id, "first text\n");
            // The move was committed, not dropped: Forward leads to the second file again.
            await ctx.script(`await app.pages.findPage(${JSON.stringify(id)}).history.forward(); return true;`);
            await waitContent(ctx, id, "second text\n");
        }, ["windows"]),

    document("a locked bookmarks file gives the reason, not an empty collection", "bookmarks",
        async (ctx, root, opened, defer) => {
            const file = path.join(root, "bookmarks.link.json");
            const text = JSON.stringify({ links: [{ id: "kept", title: "Kept", href: "https://kept.example/", category: "", tags: [] }], state: {} });
            await writeFile(file, text);
            const previous = await ctx.app.settings.get("browser-default-bookmarks-file");
            defer(() => ctx.app.settings.set("browser-default-bookmarks-file", previous ?? ""));
            const unlock = await held(defer, file);
            await ctx.app.settings.set("browser-default-bookmarks-file", file);
            const page = await openBrowserPage(ctx, fixturePage(ctx, "profiles", "bookmark.html"));
            defer(() => closeBrowserPage(ctx, page));
            await page.editor.waitFor({ selector: "#ready" });
            const star = async () => {
                await activatePage(ctx, page.id);
                await ctx.call("window.screen.click", ['[data-name="url-bookmark-toggle"]'], { dialog: true });
            };
            await ctx.app.ui.alerts.closeAll();
            await star();
            await ctx.waitFor(() => ctx.app.ui.alerts.list(), (alerts) => alerts.some(
                (alert) => alert.message.includes("bookmarks file could not be read") && alert.message.includes("in use")), WAIT);
            ctx.expect(await dialogTitle(ctx)).toBe(null);
            await unlock();
            ctx.expect(await readFile(file, "utf8")).toBe(text);
            // Read now: the collection opens and takes a new bookmark beside the old one.
            await ctx.app.ui.alerts.closeAll();
            await star();
            await waitDialog(ctx, "Add Bookmark");
            await click(ctx, "Save");
            await waitNoDialog(ctx);
            await ctx.waitFor(async () => JSON.parse(await readFile(file, "utf8")).links.map((link) => link.id),
                (ids) => ids.length === 2 && ids.includes("kept"), WAIT);
        }, ["windows"]),

    document("Open Diff with one locked side shows the reason, then the comparison", "compare",
        async (ctx, root, opened, defer) => {
            const left = path.join(root, "left.txt");
            const right = path.join(root, "right.txt");
            await writeFile(left, "left side\n");
            await writeFile(right, "right side\n");
            const unlock = await held(defer, right);
            const known = new Set((await ctx.app.pages.all).map((page) => page.id));
            await ctx.script(`await app.pages.openDiff({ firstPath: ${JSON.stringify(left)}, secondPath: ${JSON.stringify(right)} }); return true;`);
            opened.push(...(await ctx.app.pages.all).map((page) => page.id).filter((id) => !known.has(id)));
            const diffText = () => ctx.app.window.screen.evaluate(
                "() => Array.from(document.querySelectorAll('[data-name=\\\"compare-root\\\"] .view-line')).map((line) => line.textContent).join('\\n').replaceAll(String.fromCharCode(160), ' ')");
            ctx.expect(await waitShell(ctx)).toContain("in use");
            ctx.expect(await elementShown(ctx, '[data-name="compare-root"]')).toBe(false);
            await unlock();
            await ctx.app.window.screen.click('[data-name="page-loading-retry"]');
            await ctx.waitFor(diffText, (text) => text.includes("left side") && text.includes("right side"), WAIT);
            ctx.expect(await readFile(right, "utf8")).toBe("right side\n");
        }, ["windows"]),
];
