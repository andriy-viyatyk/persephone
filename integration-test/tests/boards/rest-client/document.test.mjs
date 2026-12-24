import { readFile, rm } from "node:fs/promises";
import { test } from "../../../lib/context.mjs";
import { withSaveDialogAnswer } from "../../helpers/save-dialog.mjs";
import { collectionText, openRestClient, request, waitForRestClient } from "./helpers.mjs";

const DIALOG = { dialog: true };
const PANEL = "board-secondary:requests";
const URL_INPUT = '[data-name="url-input"]';
const ROW = '[data-name="request-tree-item"]';

const pagePath = (id, member) => `pages[${JSON.stringify(id)}]${member ? `.${member}` : ""}`;
const fixturePath = (ctx, name) => ctx.fixture(`boards/rest-client/us2555-${name}`);

async function closePage(ctx, id) {
    if (!id) return;
    try {
        if (!(await ctx.app.pages.all).some((page) => page.id === id)) return;
        const unsaved = await ctx.app.pages[id].modified;
        await ctx.call("pages.closePage", [id], DIALOG);
        if (!unsaved) return;
        await ctx.waitFor(
            (active) => active.call("dialogs[0].buttons", undefined, DIALOG).catch(() => null),
            (buttons) => Array.isArray(buttons) && buttons.includes("Don't Save"),
            { timeout: 10000, dialog: true },
        );
        await ctx.call("dialogs[0].click", ["Don't Save"], DIALOG);
    } catch { /* Cleanup must not hide the test result. */ }
}

/** The two frames of an open REST Client page. */
async function frames(ctx, id) {
    const editor = ctx.handle(ctx.app.pages[id].editor);
    const main = (await editor.tabs)[0].id;
    const inMain = async (expression) => { await editor.switchTab(main); return editor.evaluate(expression); };
    const inPanel = async (expression) => { await editor.switchTab(PANEL); return editor.evaluate(expression); };
    const urlValue = () => inMain(`() => document.querySelector('${URL_INPUT}')?.value ?? null`);
    const waitForUrlField = (expected) => ctx.waitFor(urlValue,
        (value) => (expected === undefined ? value !== null : value === expected), { timeout: 10000 });
    const typeUrl = async (url) => { await editor.switchTab(main); await editor.type(URL_INPUT, url); };
    const save = async () => {
        await editor.switchTab(main);
        await editor.click(URL_INPUT);
        await editor.pressKey("Control+s");
    };
    const rowNames = () => inPanel(`() => [...document.querySelectorAll('${ROW} .request-name')].map(node => node.textContent)`);
    const waitForRows = (predicate) => ctx.waitFor(rowNames, predicate, { timeout: 10000 });
    return { editor, main, inMain, inPanel, waitForUrlField, typeUrl, save, rowNames, waitForRows };
}

async function withCollection(ctx, name, text, run) {
    const file = fixturePath(ctx, name);
    await ctx.app.fs.write(file, text);
    let id;
    try {
        id = await openRestClient(ctx, `boards/rest-client/us2555-${name}`);
        await waitForRestClient(ctx, id);
        const ui = await frames(ctx, id);
        await run({ id, file, ...ui });
    } finally {
        await closePage(ctx, id);
    }
}

const readCollection = async (file) => {
    try { return JSON.parse(await readFile(file, "utf8")); } catch { return null; }
};

const waitForCollection = (ctx, file, predicate) => ctx.waitFor(
    () => readCollection(file), (data) => Boolean(data?.requests) && predicate(data), { timeout: 10000 },
);

const waitForUnmodified = (ctx, id) => ctx.waitFor(pagePath(id, "modified"), (value) => value === false, { timeout: 10000 });

export default [
    test("document: a new page keeps the typed URL", async (ctx) => {
        const target = fixturePath(ctx, "new-page.rest.json");
        await rm(target, { force: true });
        const known = new Set((await ctx.app.pages.all).map((page) => page.id));
        const url = ctx.httpUrl("/echo?us2555=new-page");
        let id;
        try {
            await ctx.call("window.screen.click", ['[data-name="page-tabs-add"] [data-name="split-caret"]'], DIALOG);
            const rows = '[data-name=editor-categories-popover] [data-name=editor-category-popover-item]';
            await ctx.waitFor(() => ctx.app.window.screen.evaluate(`() => {
                const row = [...document.querySelectorAll("${rows}")].find(item => item.textContent.trim() === "REST Client");
                row?.click();
                return Boolean(row);
            }`), Boolean);
            const pages = await ctx.waitFor((active) => active.app.pages.all,
                (items) => items.some((page) => !known.has(page.id)));
            id = pages.find((page) => !known.has(page.id)).id;
            await waitForRestClient(ctx, id);
            const ui = await frames(ctx, id);
            await ui.waitForUrlField();

            await ui.typeUrl(url);
            // The delayed write has arrived when the page has content.
            await ctx.waitFor(() => ctx.callText(pagePath(id, "content")), (text) => text.trim().length > 0, { timeout: 10000 });
            await ui.waitForUrlField(url);
            const written = JSON.parse(await ctx.callText(pagePath(id, "content")));
            ctx.expect(written.requests.map((item) => item.url)).toEqual([url]);

            await withSaveDialogAnswer(ctx, target, async () => {
                await ui.save();
                await waitForCollection(ctx, target, () => true);
            });
            const saved = await readCollection(target);
            ctx.expect(saved.requests.map((item) => item.url)).toEqual([url]);
            await waitForUnmodified(ctx, id);
            await ui.waitForUrlField(url);
        } finally {
            await closePage(ctx, id);
            await rm(target, { force: true });
        }
    }),

    test("document: an empty file shows one request and no selection loop", async (ctx) => {
        const url = ctx.httpUrl("/echo?us2555=empty");
        await withCollection(ctx, "empty.rest.json", "", async (ui) => {
            await ui.waitForUrlField();
            ctx.expect(await ctx.app.pages[ui.id].modified).toBe(false);
            await ui.waitForRows((names) => names.length === 1);
            await ui.inMain("() => { window.__changes = 0; window.persephone.state.onChange(() => window.__changes++); }");
            const rowId = await ui.inPanel(`() => { const row = document.querySelector('${ROW}'); row.click(); return row.dataset.requestId; }`);
            await ctx.waitFor(() => ui.inMain("async () => (await window.persephone.state.get()).selectedRequestId"),
                (value) => value === rowId, { timeout: 10000 });
            const changes = await ui.inMain("() => window.__changes");
            ctx.expect(changes <= 3).toBe(true);
            ctx.expect(await ctx.app.pages[ui.id].modified).toBe(false);

            await ui.typeUrl(url);
            await ui.save();
            const saved = await waitForCollection(ctx, ui.file, (data) => data.requests[0]?.url === url);
            ctx.expect(saved.requests.length).toBe(1);
        });
    }),

    test("document: an incomplete collection opens, sends and saves", async (ctx) => {
        const url = ctx.httpUrl("/echo?us2555=typed");
        const first = { name: "First", method: "GET", url: ctx.httpUrl("/echo?src=a"), unknownA: "keep-a" };
        const second = {
            name: "Second", method: "GET", url: ctx.httpUrl("/echo?src=b"),
            headers: { "X-Us2555": "fake" }, unknownB: { nested: 1 },
        };
        await withCollection(ctx, "incomplete.rest.json", collectionText([first, second]), async (ui) => {
            await ui.waitForUrlField(first.url);
            ctx.expect(await ctx.app.pages[ui.id].modified).toBe(false);
            await ui.typeUrl(url);
            await ui.editor.click('[data-name="rest-send"]');
            const response = await ctx.waitFor(
                async (active) => { try { return await active.app.pages[ui.id].editor.app.response; } catch { return null; } },
                Boolean, { timeout: 15000 },
            );
            ctx.expect(response.status).toBe(200);
            ctx.expect(JSON.parse(response.body).url).toBe("/echo?us2555=typed");

            await ui.save();
            const saved = await waitForCollection(ctx, ui.file, (data) => data.requests[0]?.url === url);
            ctx.expect(saved.requests[0].unknownA).toBe("keep-a");
            const { id, ...rest } = saved.requests[1];
            ctx.expect(typeof id).toBe("string");
            ctx.expect(rest).toEqual(second);
            await waitForUnmodified(ctx, ui.id);
        });
    }),

    test("document: two requests with one id are edited separately", async (ctx) => {
        const url = ctx.httpUrl("/echo?us2555=second");
        const first = request("dup", "Dup one", "", "GET", ctx.httpUrl("/echo?src=one"));
        const second = request("dup", "Dup two", "", "GET", ctx.httpUrl("/echo?src=two"));
        await withCollection(ctx, "duplicate-ids.rest.json", collectionText([first, second]), async (ui) => {
            await ui.waitForRows((names) => names.length === 2);
            await ui.inPanel(`() => document.querySelectorAll('${ROW}')[1].click()`);
            await ui.waitForUrlField(second.url);
            await ui.typeUrl(url);
            await ui.save();
            const saved = await waitForCollection(ctx, ui.file, (data) => data.requests[1]?.url === url);
            ctx.expect(saved.requests[0]).toEqual(first);
            ctx.expect(saved.requests[1].id === "dup").toBe(false);
        });
    }),

    test("document: panel operations reach the file", async (ctx) => {
        const alpha = request("us2555-a", "Alpha", "", "GET", ctx.httpUrl("/echo?src=alpha"));
        const bravo = { id: "us2555-b", name: "Bravo", method: "GET", url: ctx.httpUrl("/echo?src=bravo") };
        const charlie = { id: "us2555-c", name: "Charlie", method: "GET", url: ctx.httpUrl("/echo?src=charlie") };
        await withCollection(ctx, "panel.rest.json", collectionText([alpha, bravo, charlie]), async (ui) => {
            const cached = () => ui.inMain("async () => (await window.persephone.pageState.get('response-cache')) ?? ''");
            await ctx.app.pages[ui.id].editor.app.send();
            await ctx.waitFor(cached, (text) => text.includes(alpha.id), { timeout: 10000 });
            await ui.waitForRows((names) => names.length === 3);

            await ui.inPanel(`() => { const add = document.querySelector('[data-name="rest-tree-add"]'); add.click(); add.click(); }`);
            await ui.waitForRows((names) => names.length === 5);

            const menu = (name, item) => ui.inPanel(`() => {
                const row = [...document.querySelectorAll('${ROW}')].find(node => node.querySelector('.request-name').textContent === ${JSON.stringify(name)});
                row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
                document.querySelector('[data-name="${item}"]').click();
            }`);
            await menu("Bravo", "request-tree-duplicate");
            await ui.waitForRows((names) => names.length === 6 && names.includes("Bravo (copy)"));
            await menu("Charlie", "request-tree-delete");
            await ui.inPanel(`() => document.querySelector('[data-name="confirm-ok-requests"]').click()`);
            await ui.waitForRows((names) => names.length === 5 && !names.includes("Charlie"));
            await ui.inPanel(`() => {
                const row = name => [...document.querySelectorAll('${ROW}')].find(node => node.querySelector('.request-name').textContent === name);
                const data = new DataTransfer();
                const from = row("Bravo"), to = row("Alpha");
                from.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: data }));
                to.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
            }`);
            await ui.waitForRows((names) => names[0] === "Bravo");

            await ui.save();
            const saved = await waitForCollection(ctx, ui.file,
                (data) => data.requests.length === 5 && data.requests[0].name === "Bravo");
            const names = saved.requests.map((item) => item.name);
            ctx.expect(names[1]).toBe("Alpha");
            ctx.expect(names[2]).toBe(names[3]);
            ctx.expect(names[4]).toBe("Bravo (copy)");
            ctx.expect((await cached()).includes(alpha.id)).toBe(true);
        });
    }),

    test("document: Ctrl+S inside the save delay writes the typed URL", async (ctx) => {
        const url = ctx.httpUrl("/echo?us2555=quick");
        const only = request("us2555-q", "Quick", "", "GET", ctx.httpUrl("/echo"));
        await withCollection(ctx, "quick.rest.json", collectionText([only]), async (ui) => {
            await ui.waitForUrlField(only.url);
            await ui.typeUrl(url);
            await ui.editor.pressKey("Control+s");
            await waitForCollection(ctx, ui.file, (data) => data.requests[0]?.url === url);
            await waitForUnmodified(ctx, ui.id);
            await ui.waitForUrlField(url);
            ctx.expect(await ctx.app.pages[ui.id].modified).toBe(false);
        });
    }),

    test("document: a blank multipart row survives the save", async (ctx) => {
        const only = request("us2555-f", "Form", "", "POST", ctx.httpUrl("/echo"));
        await withCollection(ctx, "form.rest.json", collectionText([only]), async (ui) => {
            await ui.waitForUrlField(only.url);
            const app = ctx.app.pages[ui.id].editor.app;
            await app.setBodyType(only.id, "form-data");
            await ctx.waitFor(() => ctx.callText(pagePath(ui.id, "content")),
                (text) => text.includes('"bodyType": "form-data"'), { timeout: 10000 });
            await app.setFormDataEntryKey(only.id, 0, "us2555-field");
            await ui.save();
            await waitForCollection(ctx, ui.file,
                (data) => data.requests[0]?.formDataEntries[0]?.key === "us2555-field");
        });
    }),

    test("document: the shared state holds no request data", async (ctx) => {
        const marked = request("us2555-m", "Marked", "", "POST", ctx.httpUrl("/echo?m=us2555-url-marker"), {
            headers: [{ key: "X-Marker", value: "us2555-header-marker", enabled: true }],
            body: "us2555-body-marker", bodyType: "raw",
        });
        await withCollection(ctx, "state.rest.json", collectionText([marked]), async (ui) => {
            await ctx.app.pages[ui.id].editor.app.send();
            await ui.waitForRows((names) => names.length === 1);
            const state = await ui.inMain("async () => window.persephone.state.get()");
            ctx.expect(state.requestTree?.rows.map((row) => row.id)).toEqual([marked.id]);
            const text = JSON.stringify(state);
            for (const marker of ["us2555-url-marker", "us2555-header-marker", "us2555-body-marker"]) {
                ctx.expect(text.includes(marker)).toBe(false);
            }
        });
    }),
];
