import fs from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { denyAccess, restoreAccess } from "../../helpers/deny-access.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";
import { dialogText } from "../../helpers/sidebar-helpers.mjs";
import { CONFIG_PAGE_ID, findTreeRowRef, mustCall, openRootPage, tool, withRoot, writeFile } from "./helpers.mjs";

// EPIC-274: Mneme indexes in the background. "The agent" is an MCP client of the test host; "the user" works in the app.

const BASE = "e274";
const CONFLICT_TITLE = "File Changed on Disk";

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

const pageContent = (ctx, pageId) =>
    ctx.callText(`pages[${JSON.stringify(pageId)}].content`, undefined, { maxLength: 100000 });

/** The title of the open dialog, or "" when there is none. */
async function dialogTitle(ctx) {
    try { return await ctx.callText("dialogs[0].title", undefined, { dialog: true }); }
    catch { return ""; }
}

const clickDialog = (ctx, button) => ctx.call("dialogs[0].click", [button], { dialog: true });

const pressSaveKey = (ctx) => ctx.call("window.screen.pressKey", ["Control+S"], { dialog: true });

async function focusEditor(ctx) {
    await ctx.app.window.screen.click('[data-name="page-editor"]');
}

/** `ctx.waitFor` that does not throw: the caller asserts on what it reads afterwards. */
async function settle(ctx, done, timeout) {
    try { await ctx.waitFor(done, Boolean, { timeout }); }
    catch { /* The caller asserts. */ }
}

/** The user clicks a folder row of the Mneme tree and expands it with the keyboard. */
async function expandFolder(ctx, name) {
    await ctx.app.window.screen.click({ ref: await findTreeRowRef(ctx, name) });
    await ctx.app.window.screen.pressKey("ArrowRight");
}

/** The user opens a document from the Mneme tree of the root page and switches to Monaco. */
async function openDocument(ctx, rootName, name, text, { folder } = {}) {
    const pageId = await openRootPage(ctx, rootName);
    if (folder) await expandFolder(ctx, folder);
    await ctx.app.window.screen.click({ ref: await findTreeRowRef(ctx, name) });
    await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (pages) => pages.some((page) => page.id === pageId && page.title.includes(name)),
        { timeout: 15000 },
    );
    await ctx.waitFor(() => pageContent(ctx, pageId), (content) => content === text);
    await ctx.app.pages[pageId].editorSwitches.switchTo("monaco");
    await focusEditor(ctx);
    return pageId;
}

/** The user adds `line` at the end of the document. */
async function typeAtEnd(ctx, pageId, line, expected) {
    await focusEditor(ctx);
    await ctx.app.window.screen.pressKey("Control+End");
    await ctx.app.pages[pageId].editor.replaceSelection(line);
    await ctx.waitFor(() => pageContent(ctx, pageId), (content) => content === expected);
}

/** The addresses of the documents that a text search of the agent finds. */
async function searchUris(agent, rootName, query) {
    const answer = await tool(agent, "search", { query, mode: "text", subtree: rootName, topK: 20 });
    return (answer.data?.results ?? []).map((hit) => hit.uri);
}

async function waitFound(ctx, agent, rootName, query, document, timeout = 30000) {
    await ctx.waitFor(
        async () => searchUris(agent, rootName, query),
        (uris) => uris.some((uri) => uri.endsWith(`/${document}`)),
        { timeout, message: `text search does not find "${query}" in ${document}` },
    );
}

async function asksBeforeSavingOverAgentChange(ctx) {
    const rootName = "e274-conflict";
    const original = "# Garden\n\nApple trees by the fence.\n";
    const agentText = "# Garden\n\nThe agent planted pear trees.\n";
    const userLine = "The user added cherry trees.\n";
    const secondLine = "The user added plum trees.\n";

    await withRoot(ctx, BASE, rootName, (folder) => writeFile(path.join(folder, "garden.md"), original), async ({ agent, folder }) => {
        const file = path.join(folder, "garden.md");
        const pageId = await openDocument(ctx, rootName, "garden.md", original);
        await typeAtEnd(ctx, pageId, userLine, original + userLine);

        // No step between the agent's write and the key press: the change notice is not there yet.
        await mustCall(agent, "write", { path: `${rootName}/garden.md`, content: agentText });
        await pressSaveKey(ctx);
        await settle(ctx, async () => readText(file) !== agentText || (await dialogTitle(ctx)) !== "", 15000);
        ctx.expect({ dialog: await dialogTitle(ctx), disk: readText(file) })
            .toEqual({ dialog: CONFLICT_TITLE, disk: agentText });
        const question = await dialogText(ctx);
        ctx.expect(question).toContain("changed on disk");
        ctx.expect(question).toContain("Overwrite");

        await clickDialog(ctx, "Cancel");
        await ctx.waitFor(() => dialogTitle(ctx), (title) => title === "");
        ctx.expect(readText(file)).toBe(agentText);

        await focusEditor(ctx);
        await pressSaveKey(ctx);
        await ctx.waitFor(() => dialogTitle(ctx), (title) => title === CONFLICT_TITLE);
        await clickDialog(ctx, "Overwrite");
        await ctx.waitFor(async () => readText(file) === original + userLine, Boolean,
            { timeout: 15000, message: "Overwrite did not write the user's text" });
        await ctx.waitFor(`pages[${JSON.stringify(pageId)}].modified`, (modified) => modified === false);

        const expected = original + userLine + secondLine;
        await typeAtEnd(ctx, pageId, secondLine, expected);
        await pressSaveKey(ctx);
        await settle(ctx, async () => readText(file) === expected || (await dialogTitle(ctx)) !== "", 15000);
        ctx.expect({ dialog: await dialogTitle(ctx), disk: readText(file) }).toEqual({ dialog: "", disk: expected });
        await ctx.waitFor(`pages[${JSON.stringify(pageId)}].modified`, (modified) => modified === false);
    });
}

async function worksAroundUnreadableFolderAndLockedFile(ctx) {
    const rootName = "e274-unreadable";
    let noAccess;
    let releaseLock;
    let released = false;
    const release = async () => {
        if (released) return;
        released = true;
        if (noAccess) restoreAccess(noAccess);
        if (releaseLock) await releaseLock();
    };

    try {
        await withRoot(ctx, BASE, rootName, async (folder) => {
            await writeFile(path.join(folder, "good.md"), "# Good\n\nA readable document.\n");
            await writeFile(path.join(folder, "open", "b.md"), "# B\n\nThe word is plumtree.\n");
            await writeFile(path.join(folder, "noaccess", "x.md"), "# X\n\nNobody can list this folder.\n");
            await writeFile(path.join(folder, "locked.md"), "# Locked\n\nAnother program holds this file.\n");
            noAccess = path.join(folder, "noaccess");
            denyAccess(noAccess, "(RD)");
            releaseLock = await lockFile(path.join(folder, "locked.md"), "None");
        }, async ({ agent }) => {
            try {
                const pageId = await openRootPage(ctx, rootName);
                await findTreeRowRef(ctx, "good.md");
                await expandFolder(ctx, "open");
                await findTreeRowRef(ctx, "b.md");

                const grep = await tool(agent, "grep", { pattern: "plumtree", path: rootName });
                const glob = await tool(agent, "glob", { pattern: `${rootName}/**/*.md` });
                ctx.expect({ grep: grep.ok ? "" : grep.text, glob: glob.ok ? "" : glob.text })
                    .toEqual({ grep: "", glob: "" });
                ctx.expect(grep.text).toContain("b.md");
                ctx.expect(glob.text).toContain("b.md");
                const skippedByGrep = JSON.stringify(grep.data?.skipped ?? []);
                ctx.expect(skippedByGrep).toContain("noaccess");
                ctx.expect(skippedByGrep).toContain("locked.md");
                ctx.expect(JSON.stringify(glob.data?.skipped ?? [])).toContain("noaccess");

                const editor = ctx.app.pages[pageId].editor;
                await editor.setMode("text");
                await editor.setQuery("plumtree");
                await ctx.waitFor(
                    async () => {
                        await editor.runSearch();
                        return (await editor.results) ?? [];
                    },
                    (results) => results.some((hit) => hit.uri.endsWith("/open/b.md")),
                    { timeout: 30000, message: "text search does not find the readable document" },
                );

                await ctx.app.pages.showPage(CONFIG_PAGE_ID);
                const passError = () => ctx.call("window.screen.evaluate", [
                    "(name) => { const element = document.querySelector(`[data-name=\"${name}\"]`); return element && !element.hidden ? element.textContent : ''; }",
                    { args: [`mneme-root-pass-error-${rootName}`] },
                ]);
                await ctx.waitFor(
                    async () => {
                        await ctx.app.pages[CONFIG_PAGE_ID].editor.refresh();
                        return passError();
                    },
                    (text) => text.includes("locked.md"),
                    { timeout: 30000, message: "the root row does not name the locked file" },
                );
            } finally {
                await release();
            }
        });
    } finally {
        // Reached with the lock still held only when the body never ran; the folder is removed again after the release.
        if (!released) {
            await release();
            await fs.promises.rm(ctx.fixture(`${BASE}/${rootName}`), { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        }
    }
}

/** An agent call with the number of its text blocks; a refusal or a timeout does not throw. */
async function agentAnswer(client, name, args) {
    try {
        const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 20000 });
        const blocks = (result.content ?? []).map((block) => block.text ?? "");
        return { ok: !result.isError, blocks };
    } catch (error) {
        return { ok: false, blocks: [String(error.message ?? error)] };
    }
}

async function reportsWritesAsDoneWhileIndexIsLocked(ctx) {
    const rootName = "e274-locked-index";
    const original = "# Open\n\nThe open document.\n";
    const userLine = "The user typed quincebush.\n";
    const newText = "# New\n\nThe agent wrote medlarfruit.\n";
    const oldText = "# Old\n\nThe agent deletes rowanberry.\n";
    // Dynamic: only this test needs SQLite, and the other tests of the file load without it.
    const { DatabaseSync } = await import("node:sqlite");

    await withRoot(ctx, BASE, rootName, async (folder) => {
        await writeFile(path.join(folder, "open.md"), original);
        await writeFile(path.join(folder, "old.md"), oldText);
    }, async ({ agent, folder }) => {
        const file = path.join(folder, "open.md");
        await waitFound(ctx, agent, rootName, "rowanberry", "old.md");
        await waitFound(ctx, agent, rootName, "document", "open.md");
        const pageId = await openDocument(ctx, rootName, "open.md", original);
        await typeAtEnd(ctx, pageId, userLine, original + userLine);
        await ctx.app.ui.alerts.closeAll();

        const indexFile = path.join(folder, ".mneme", "gte-multilingual-base-int8", "index-v2.db");
        ctx.expect(fs.existsSync(indexFile)).toBe(true);
        const database = new DatabaseSync(indexFile);
        let locked = false;
        const unlock = () => {
            if (!locked) return;
            locked = false;
            database.exec("ROLLBACK");
        };
        let written;
        let deleted;
        let saved;
        try {
            database.exec("PRAGMA busy_timeout = 5000");
            database.exec("BEGIN IMMEDIATE");
            locked = true;
            written = await agentAnswer(agent, "write", { path: `${rootName}/new.md`, content: newText });
            deleted = await agentAnswer(agent, "delete", { path: `${rootName}/old.md` });
            await focusEditor(ctx);
            await pressSaveKey(ctx);
            const modified = () => ctx.app.pages[pageId].modified;
            await settle(ctx, async () => readText(file) === original + userLine && (await modified()) === false, 20000);
            const alerts = await ctx.app.ui.alerts.list();
            saved = {
                disk: readText(file),
                modified: await modified(),
                dialog: await dialogTitle(ctx),
                warnings: alerts.filter((alert) => alert.type === "warning" || alert.type === "error").map((alert) => alert.message),
            };
        } finally {
            try { unlock(); } finally { database.close(); }
        }

        const summary = (answer) => ({ ok: answer.ok, namesProblem: /lock|busy|index/iu.test(answer.blocks[1] ?? ""), refusal: answer.ok ? "" : answer.blocks.join(" ") });
        const reported = { ok: true, namesProblem: true, refusal: "" };
        ctx.expect({ write: summary(written), delete: summary(deleted), saved }).toEqual({
            write: reported,
            delete: reported,
            saved: { disk: original + userLine, modified: false, dialog: "", warnings: [] },
        });
        ctx.expect(readText(path.join(folder, "new.md"))).toBe(newText);
        ctx.expect(fs.existsSync(path.join(folder, "old.md"))).toBe(false);

        // A background retry may come 30 s after the failed pass.
        await ctx.waitFor(
            async () => ({
                added: await searchUris(agent, rootName, "medlarfruit"),
                typed: await searchUris(agent, rootName, "quincebush"),
                removed: await searchUris(agent, rootName, "rowanberry"),
            }),
            ({ added, typed, removed }) => added.some((uri) => uri.endsWith("/new.md"))
                && typed.some((uri) => uri.endsWith("/open.md")) && removed.length === 0,
            { timeout: 60000, message: "text search did not catch up after the index was unlocked" },
        );
    });
}

async function showsDocumentGoneWithItsFolder(ctx) {
    const rootName = "e274-moved";
    const text = "# Inner\n\nKept while its folder goes away.\n";

    await withRoot(ctx, BASE, rootName, (folder) => writeFile(path.join(folder, "notes", "inner.md"), text), async ({ agent, folder }) => {
        const file = path.join(folder, "notes", "inner.md");
        await waitFound(ctx, agent, rootName, "Kept", "inner.md");
        const pageId = await openDocument(ctx, rootName, "inner.md", text, { folder: "notes" });
        const tab = `[data-type="page-tab"][data-page-id="${pageId}"]`;
        const tabState = () => ctx.call("window.screen.evaluate", [
            "(selector) => { const element = document.querySelector(selector); return { present: Boolean(element), deleted: Boolean(element?.hasAttribute('data-deleted')) }; }",
            { args: [tab] },
        ], { dialog: true });
        ctx.expect(await tabState()).toEqual({ present: true, deleted: false });

        // Outside the root, as the Recycle Bin does. The folder is beside the root, inside this test's fixtures.
        const moved = path.join(folder, "..", "moved");
        fs.renameSync(path.join(folder, "notes"), moved);
        await ctx.waitFor(tabState, (state) => state.deleted, { timeout: 15000, message: "the tab is not marked deleted" });
        ctx.expect(await pageContent(ctx, pageId)).toBe(text);

        // Nothing is written on its own.
        await settle(ctx, async () => fs.existsSync(file), 2000);
        ctx.expect(fs.existsSync(file)).toBe(false);

        // The folder comes back: the document is there again, with nothing to save. Ctrl+S on a deleted document is not
        // pressed here, as it opens the native Save As dialog.
        fs.renameSync(moved, path.join(folder, "notes"));
        await ctx.waitFor(tabState, (state) => state.present && !state.deleted,
            { timeout: 15000, message: "the tab is still marked deleted" });
        await ctx.waitFor(`pages[${JSON.stringify(pageId)}].modified`, (modified) => modified === false);
        ctx.expect(await pageContent(ctx, pageId)).toBe(text);
    });
}

const mnemeTest = (name, run, requires = ["mneme"]) => test(name, run, { requires });

export default [
    mnemeTest("Mneme asks before saving over an agent's change", asksBeforeSavingOverAgentChange),
    mnemeTest("Mneme keeps working around an unreadable folder and a locked file",
        worksAroundUnreadableFolderAndLockedFile, ["mneme", "windows"]),
    mnemeTest("Mneme reports a write as done while the index is locked", reportsWritesAsDoneWhileIndexIsLocked),
    mnemeTest("Mneme shows that an open document is gone with its folder", showsDocumentGoneWithItsFolder),
];
