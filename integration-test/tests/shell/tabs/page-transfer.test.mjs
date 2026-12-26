import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import {
    clickTabMenuItem, closeOwnedPages, openTabMenu, openTextPage, readTabOrder, replacePageContent,
} from "../../helpers/shell-helpers.mjs";
import { dragData, dropOnTab, endDragOverSource, startDrag } from "../../helpers/tab-drag.mjs";
import { draftPaths, hostId, waitForDraft, waitForSavedModified } from "../../core/documents/helpers.mjs";

const folder = "page-transfer";

const contentOf = (ctx, pageId, windowIndex) => ctx.callText(
    `${windowIndex === undefined ? "" : `windows[${windowIndex}].`}pages[${JSON.stringify(pageId)}].content`);

const dataFolder = async (ctx) => path.join((await ctx.app.main.runtime.paths).userData, "data");

const readState = (file) => {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return undefined;
    }
};

/** Drag a tab of this window onto a tab of the test window `second`. */
async function dragToWindow(ctx, pageId, second, targetId) {
    const data = dragData(await ctx.script(startDrag(pageId)));
    await ctx.call(`windows[${second.index}].script.execute`, [dropOnTab(targetId, data)]);
    await ctx.script(endDragOverSource);
}

const disposeWindow = (ctx, second) =>
    second && ctx.call("windows.disposeTestWindow", [second.index, second.windowId]).catch(() => {});

/** An HTTP text file whose responses can be held back, to stop a window in the middle of restoring its page. */
async function startHeldSource() {
    const body = "Content of the file that is served on demand.";
    const waiting = [];
    let holding = false;
    const server = createServer((_request, response) => {
        response.setHeader("content-type", "text/plain");
        if (holding) waiting.push(response);
        else response.end(body);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const release = () => {
        holding = false;
        for (const response of waiting.splice(0)) response.end(body);
    };
    return {
        body,
        url: `http://127.0.0.1:${server.address().port}/transfer-held.txt`,
        get held() { return waiting.length; },
        hold: () => { holding = true; },
        release,
        close: async () => {
            release();
            server.closeAllConnections();
            await new Promise((resolve) => server.close(resolve));
        },
    };
}

/** Open the held source as a page and wait for its content; returns the page id. */
async function openHeldPage(ctx, source) {
    await ctx.app.pages.openUrl(source.url);
    const pages = await ctx.waitFor(() => ctx.app.pages.all,
        (list) => list.some((page) => page.title === "transfer-held.txt"));
    const { id } = pages.find((page) => page.title === "transfer-held.txt");
    await ctx.waitFor(() => contentOf(ctx, id), (text) => text === source.body, { retryErrors: true });
    return id;
}

export default [
    test("page transfer: a target window closed before it is ready keeps the page and its text", async (ctx) => {
        const owned = new Set();
        const typed = "typed before the move\n";
        try {
            const keeper = await openTextPage(ctx, folder, "closed-keeper.txt", "stays\n");
            owned.add(keeper.id);
            const moved = await openTextPage(ctx, folder, "closed-moved.txt", "on disk\n");
            owned.add(moved.id);
            await replacePageContent(ctx, moved.id, typed);
            const orderBefore = await readTabOrder(ctx);

            await inMain(ctx, `const known = new Set(openWindows.windows.map((entry) => entry.window?.window.id));
                globalThis.transferTargetClosed = false;
                const stop = openWindows.subscribeWindowCreated((created) => {
                    if (known.has(created.id)) return;
                    stop();
                    setImmediate(() => {
                        openWindows.findByWindow(created)?.close();
                        globalThis.transferTargetClosed = true;
                    });
                });
                return true;`);
            await openTabMenu(ctx, moved.id);
            await clickTabMenuItem(ctx, "page-tab-open-in-new-window");
            await ctx.waitFor(() => inMain(ctx, "return globalThis.transferTargetClosed;"), Boolean);

            const until = Date.now() + 1500;
            do {
                ctx.expect((await ctx.app.pages.all).some((page) => page.id === moved.id)).toBe(true);
            } while (Date.now() < until);
            ctx.expect(await readTabOrder(ctx)).toEqual(orderBefore);
            ctx.expect(await contentOf(ctx, moved.id)).toBe(typed);
            ctx.expect(await ctx.app.pages[moved.id].modified).toBe(true);

            await waitForSavedModified(ctx, [moved.id]);
            await ctx.restartApp();
            await ctx.waitFor(() => contentOf(ctx, moved.id), (text) => text === typed, { retryErrors: true });
        } finally {
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["launch"] }),

    test("page transfer: a target that cannot keep the page gives it back", async (ctx) => {
        const owned = new Set();
        const typed = "typed before a refused move\n";
        let second;
        let blocked;
        try {
            const keeper = await openTextPage(ctx, folder, "blocked-keeper.txt", "stays\n");
            owned.add(keeper.id);
            const moved = await openTextPage(ctx, folder, "blocked-moved.txt", "on disk\n");
            owned.add(moved.id);
            const last = await openTextPage(ctx, folder, "blocked-last.txt", "after\n");
            owned.add(last.id);
            await replacePageContent(ctx, moved.id, typed);
            const orderBefore = await readTabOrder(ctx);

            second = await ctx.call("windows.createTestWindow", []);
            const target = (await ctx.call(`windows[${second.index}].pages.all`))[0].id;
            blocked = path.join(await dataFolder(ctx), `openFiles${second.index}.json`);
            fs.rmSync(blocked, { force: true });
            fs.mkdirSync(blocked, { recursive: true });

            await dragToWindow(ctx, moved.id, second, target);
            await ctx.waitFor(() => ctx.app.ui.alerts.list(),
                (alerts) => alerts.some((alert) => alert.message.includes("Failed to move page")));
            ctx.expect((await ctx.call(`windows[${second.index}].pages.all`)).some((page) => page.id === moved.id)).toBe(false);
            await ctx.waitFor(() => readTabOrder(ctx), (order) => order.join() === orderBefore.join());
            ctx.expect(await contentOf(ctx, moved.id)).toBe(typed);
            ctx.expect(await ctx.app.pages[moved.id].modified).toBe(true);
        } finally {
            if (blocked) fs.rmSync(blocked, { recursive: true, force: true });
            await disposeWindow(ctx, second);
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["windows"] }),

    test("page transfer: a moved page whose file is deleted keeps the new window's text", async (ctx) => {
        const owned = new Set();
        const edited = "edited in the new window\n";
        let second;
        try {
            const keeper = await openTextPage(ctx, folder, "deleted-keeper.txt", "stays\n");
            owned.add(keeper.id);
            const moved = await openTextPage(ctx, folder, "deleted-moved.txt", "on disk\n");
            owned.add(moved.id);
            const cacheId = await hostId(ctx, moved.id);
            second = await ctx.call("windows.createTestWindow", []);
            const target = (await ctx.call(`windows[${second.index}].pages.all`))[0].id;
            await dragToWindow(ctx, moved.id, second, target);
            await ctx.waitFor(() => ctx.call(`windows[${second.index}].pages.all`),
                (pages) => pages.some((page) => page.id === moved.id));

            await ctx.set(`windows[${second.index}].pages[${JSON.stringify(moved.id)}].content`, edited);
            await waitForDraft(ctx, cacheId, (text) => text === edited);
            // Deleting the file makes the window that owns the page write its draft again.
            const { current } = await draftPaths(ctx, cacheId);
            const writtenAt = fs.statSync(current).mtimeMs;
            fs.rmSync(moved.filePath);
            await ctx.waitFor(() => fs.statSync(current).mtimeMs, (mtime) => mtime > writtenAt);
            await waitForDraft(ctx, cacheId, (text) => text === edited);

            const started = await ctx.call(`windows[${second.index}].script.execute`, [startDrag(moved.id)]);
            const data = dragData(started.text ?? started);
            await ctx.script(dropOnTab(keeper.id, data));
            await ctx.call(`windows[${second.index}].script.execute`, [endDragOverSource]);
            await ctx.waitFor(() => ctx.app.pages.all, (pages) => pages.some((page) => page.id === moved.id));
            ctx.expect(await contentOf(ctx, moved.id)).toBe(edited);

            await closeOwnedPages(ctx, [moved.id]);
            owned.delete(moved.id);
            await ctx.waitFor(() => fs.existsSync(current), (exists) => !exists);
        } finally {
            await disposeWindow(ctx, second);
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["windows"] }),

    test("page transfer: after a kill, a page listed by both windows opens once", async (ctx) => {
        const owned = new Set();
        const original = new Map();
        let restored = true;
        const data = await dataFolder(ctx);
        const file = (name) => path.join(data, name);
        try {
            const pages = [];
            for (const text of ["moving page\n", "staying page\n"]) {
                const page = await ctx.app.pages.addEmptyPage();
                owned.add(page.id);
                await ctx.set(`pages[${JSON.stringify(page.id)}].content`, text);
                pages.push({ id: page.id, text });
            }
            const [first, secondPage] = pages;
            await waitForSavedModified(ctx, pages.map((page) => page.id));
            for (const page of pages) await waitForDraft(ctx, await hostId(ctx, page.id), (text) => text === page.text);

            restored = false;
            await ctx.restartApp(() => {
                for (const name of ["openWindows.json", "openFiles0.json", "openFiles1.json"]) {
                    original.set(name, fs.existsSync(file(name)) ? fs.readFileSync(file(name)) : undefined);
                }
                const state = readState(file("openFiles0.json"));
                const descriptor = state.pages.find((page) => page.id === first.id);
                state.pages = state.pages.map((page) => [first.id, secondPage.id].includes(page.id)
                    ? { ...page, movingTo: 1 }
                    : page);
                fs.writeFileSync(file("openWindows.json"), JSON.stringify([{ index: 0 }, { index: 1 }]));
                fs.writeFileSync(file("openFiles0.json"), JSON.stringify(state));
                fs.writeFileSync(file("openFiles1.json"), JSON.stringify({
                    schemaVersion: 4, pages: [descriptor], groupings: [], activePageId: first.id,
                }));
            });

            await ctx.waitFor(() => contentOf(ctx, secondPage.id), (text) => text === secondPage.text,
                { retryErrors: true });
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === first.id)).toBe(false);
            await ctx.call("windows[1].open", []);
            await ctx.waitFor(() => contentOf(ctx, first.id, 1), (text) => text === first.text, { retryErrors: true });
        } finally {
            if (!restored) {
                await ctx.call("windows[1].window.close", []).catch(() => {});
                await ctx.restartApp(() => {
                    for (const [name, content] of original) {
                        if (content) fs.writeFileSync(file(name), content);
                        else fs.rmSync(file(name), { force: true });
                    }
                });
            }
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["launch"] }),

    test("page transfer: a target window lost while it takes the page gives it back", async (ctx) => {
        const owned = new Set();
        const source = await startHeldSource();
        let second;
        try {
            const moved = await openHeldPage(ctx, source);
            owned.add(moved);
            const keeper = await openTextPage(ctx, folder, "lost-keeper.txt", "stays\n");
            owned.add(keeper.id);
            const orderBefore = await readTabOrder(ctx);

            second = await ctx.call("windows.createTestWindow", []);
            const target = (await ctx.call(`windows[${second.index}].pages.all`))[0].id;
            source.hold();
            await dragToWindow(ctx, moved, second, target);
            // The target asks for the file: the source has given the page up.
            await ctx.waitFor(() => source.held, (count) => count > 0);
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === moved)).toBe(false);
            await inMain(ctx, `openWindows.findWindowDataByIndex(${second.index}).window.close(); return true;`);
            source.release();

            await ctx.waitFor(() => readTabOrder(ctx), (order) => order.join() === orderBefore.join());
            await ctx.waitFor(() => contentOf(ctx, moved), (text) => text === source.body, { retryErrors: true });
            const data = await dataFolder(ctx);
            const stateFile = path.join(data, `openFiles${await ctx.app.window.windowIndex}.json`);
            await ctx.waitFor(() => readState(stateFile), (state) => state?.pages.some((page) => page.id === moved)
                && state.pages.every((page) => page.movingTo === undefined));
            const holders = await inMain(ctx, `return openWindows.getWindowPages()
                .filter((entry) => entry.pages.some((page) => page.id === ${JSON.stringify(moved)}))
                .map((entry) => entry.windowIndex);`);
            ctx.expect(holders).toEqual([await ctx.app.window.windowIndex]);
        } finally {
            await source.close();
            await disposeWindow(ctx, second);
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["windows"] }),

    test("page transfer: a source window reloaded while the target takes the page ends with one owner", async (ctx) => {
        const owned = new Set();
        const source = await startHeldSource();
        let second;
        try {
            const moved = await openHeldPage(ctx, source);
            owned.add(moved);
            const keeper = await openTextPage(ctx, folder, "reload-keeper.txt", "stays\n");
            owned.add(keeper.id);
            const windowIndex = await ctx.app.window.windowIndex;
            const stateFile = path.join(await dataFolder(ctx), `openFiles${windowIndex}.json`);

            second = await ctx.call("windows.createTestWindow", []);
            const target = (await ctx.call(`windows[${second.index}].pages.all`))[0].id;
            source.hold();
            await dragToWindow(ctx, moved, second, target);
            await ctx.waitFor(() => source.held, (count) => count > 0);

            await inMain(ctx, `const contents = openWindows.findWindowDataByIndex(${windowIndex}).window.window.webContents;
                const navigated = new Promise((resolve) => contents.once("did-navigate", resolve));
                contents.reload();
                await navigated;
                await openWindows.waitUntilReady(${windowIndex});
                return true;`);
            await ctx.waitFor(() => ctx.app.pages.all, (pages) => pages.some((page) => page.id === keeper.id),
                { retryErrors: true });
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === moved)).toBe(false);
            source.release();

            await ctx.waitFor(() => ctx.call(`windows[${second.index}].pages.all`),
                (pages) => pages.some((page) => page.id === moved));
            await ctx.waitFor(() => readState(stateFile),
                (state) => state && !state.pages.some((page) => page.id === moved));
            ctx.expect((await ctx.app.pages.all).some((page) => page.id === moved)).toBe(false);
            owned.delete(moved);
        } finally {
            await source.close();
            await disposeWindow(ctx, second);
            await closeOwnedPages(ctx, owned);
        }
    }, { requires: ["windows"] }),
];
