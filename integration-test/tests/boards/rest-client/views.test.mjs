// The REST Client views change in place: what the user types, and where, survives every change of the model (US-2610).
import { test } from "../../../lib/context.mjs";
import { holdOpenDialogs } from "../../helpers/save-dialog.mjs";
import {
    PANEL, collectionText, loopback, readCollection, request, waitForCollection, withCollection,
} from "./helpers.mjs";

const PREFIX = "us2610";
const HEADER_ROWS = ".request-subpanel:not(.body-block) .kv-row";
const JSON_EDITOR = ".headers-json-surface .cm-content";
/** Its text can be higher than the panel, and then its middle cannot be clicked. */
const JSON_BOX = ".headers-json-surface .cm-scroller";
const JSON_MODE = '[data-name="headers-view"] [data-value="JSON"]';
const TABLE_MODE = '[data-name="headers-view"] [data-value="Table"]';
const GROUP_ONE = '[data-collection-id="__col__One"]';

const open = (ctx, name, requests, run) => withCollection(ctx, name, collectionText(requests), run, PREFIX);
const appOf = (ctx, id) => ctx.app.pages[id].editor.app;

/** Keys go to the focused element of the main frame. */
async function press(ui, ...keys) {
    await ui.editor.switchTab(ui.main);
    for (const key of keys) await ui.editor.pressKey(key);
}

async function click(ui, selector) {
    await ui.editor.switchTab(ui.main);
    await ui.editor.click(selector);
}

const requestsOf = (ctx, id) => appOf(ctx, id).requests;
const waitForRequests = (ctx, id, predicate) => ctx.waitFor(() => requestsOf(ctx, id), predicate, { timeout: 10000 });

const jsonText = (ui) => ui.inMain(
    "() => [...document.querySelectorAll('.headers-json-surface .cm-line')].map(line => line.textContent).join('\\n')");

export default [
    test("views: typing survives a slow response and Send", async (ctx) => {
        const server = await loopback();
        const only = request("us2610-slow", "Slow", "", "POST", `${server.origin}/slow`, {
            body: "abcdef", bodyType: "raw",
        });
        try {
            await open(ctx, "typing.rest.json", [only], async (ui) => {
                await ui.waitForUrlField(only.url);
                const splitter = '[data-name="rest-detail-splitter"]';
                const responseHeight = () => ui.inMain(`() => Number(document.querySelector('${splitter}').getAttribute("aria-valuenow"))`);
                const firstHeight = await responseHeight();
                for (let step = 0; step < 3; step++) {
                    await ui.editor.switchTab(ui.main);
                    await ui.editor.pressKey("ArrowUp", { target: splitter, focus: "focus" });
                }
                const height = await responseHeight();
                ctx.expect(height > firstHeight).toBe(true);

                const release = server.hold();
                await click(ui, '[data-name="rest-send"]');
                await ctx.waitFor(() => server.received.length, (count) => count === 1, { timeout: 10000 });
                await click(ui, ".body-cm-surface .cm-content");
                await press(ui, "Control+Home", "ArrowRight", "ArrowRight");
                release();
                await ctx.waitFor(() => ui.inMain("() => document.querySelector('.response-status')?.textContent ?? ''"),
                    (text) => text.startsWith("200"), { timeout: 10000 });
                await press(ui, "X");

                const focused = await ui.inMain("() => Boolean(document.activeElement.closest('.body-cm-surface'))");
                const body = (await requestsOf(ctx, ui.id))[0].body;
                ctx.expect({ focused, body, height: await responseHeight() })
                    .toEqual({ focused: true, body: "abXcdef", height });
                // The undo history is still there.
                await press(ui, "Control+z");
                await waitForRequests(ctx, ui.id, (list) => list[0].body === "abcdef");
            });
        } finally {
            server.close();
        }
    }),

    test("views: rows keep focus and the method is shown", async (ctx) => {
        const only = request("us2610-rows", "Rows", "", "PROPFIND", ctx.httpUrl("/echo"));
        await open(ctx, "rows.rest.json", [only], async (ui) => {
            await ui.waitForUrlField(only.url);
            await ui.editor.switchTab(ui.main);
            await ui.editor.type(`${HEADER_ROWS}:last-child .kv-key`, "X-New");
            await press(ui, "Tab", "a", "b");

            const shown = await ui.inMain(`() => ({
                method: document.querySelector('[data-name="method-label"] input').value,
                focused: document.activeElement.dataset.name,
                rows: document.querySelectorAll('${HEADER_ROWS}').length,
            })`);
            const headers = (await requestsOf(ctx, ui.id))[0].headers.filter((row) => row.key || row.value);
            ctx.expect({ ...shown, headers }).toEqual({
                method: "PROPFIND", focused: "kv-row-value", rows: 2,
                headers: [{ key: "X-New", value: "ab", enabled: true }],
            });
        });
    }),

    test("views: the tree keeps its state", async (ctx) => {
        const list = Array.from({ length: 80 }, (_, index) => request(
            `us2610-t${index}`, `Request ${index}`, index < 40 ? "One" : "Two", "GET", ctx.httpUrl(`/echo?t=${index}`)));
        await open(ctx, "tree.rest.json", list, async (ui) => {
            await ui.waitForRows((names) => names.includes("Request 0"));
            // The rows of the tree lie in a container that scrolls, and only those in view are in the page.
            const tree = () => ui.inPanel(`() => {
                const rows = [...document.querySelectorAll('[data-request-id]')];
                const selected = rows.find(row => row.getAttribute('aria-selected') === 'true');
                const box = selected?.getBoundingClientRect();
                const edge = document.querySelector('[role="tree"]').getBoundingClientRect();
                return {
                    expanded: document.querySelector('${GROUP_ONE}')?.getAttribute("aria-expanded") ?? null,
                    first: rows[0]?.dataset.requestId ?? null,
                    selected: selected?.dataset.requestId ?? null,
                    name: selected?.querySelector('.pk-list-label').textContent ?? null,
                    visible: Boolean(box && box.height && box.top >= edge.top - 1 && box.bottom <= edge.bottom + 1),
                };
            }`);
            await ui.editor.switchTab(PANEL);
            await ui.editor.click(GROUP_ONE);
            ctx.expect((await tree()).expanded).toBe("false");
            await ui.editor.switchTab(PANEL);
            await ui.editor.click('[data-request-id="us2610-t40"]');
            await ui.waitForUrlField(list[40].url);
            await ui.editor.switchTab(PANEL);
            await ui.editor.pressKey("End");
            await ui.waitForRows((names) => names.includes("Request 79"));
            const before = await tree();
            await ui.editor.switchTab(PANEL);
            await ui.editor.click('[data-request-id="us2610-t79"]');
            await ui.waitForUrlField(list[79].url);
            const after = await tree();
            ctx.expect(after).toEqual({ ...before, selected: "us2610-t79", name: "Request 79", visible: true });

            // Selected by an agent in a closed collection: it opens, and the row is in view.
            await appOf(ctx, ui.id).selectRequest("us2610-t20");
            await ctx.waitFor(tree, (state) => state.selected === "us2610-t20" && state.visible, { timeout: 10000 });

            // A new request in a closed collection is shown too.
            await ui.editor.switchTab(PANEL);
            await ui.editor.pressKey("Home", { target: '[role="tree"]', focus: "focus" });
            await ctx.waitFor(tree, (state) => state.expanded === "true", { timeout: 10000 });
            await ui.editor.switchTab(PANEL);
            await ui.editor.click(GROUP_ONE);
            await ui.editor.click(GROUP_ONE, { button: "right" });
            await ui.editor.click('[data-name="collection-tree-add"]');
            await ctx.waitFor(tree, (state) => state.selected !== null && !state.selected.startsWith("us2610") && state.visible, { timeout: 10000 });
            ctx.expect((await requestsOf(ctx, ui.id)).at(-1).collection).toBe("One");
        });
    }),

    test("views: search in the tree, and the Delete key", async (ctx) => {
        const list = ["Tides", "Waves", "Wind"].map((name) => request(`us2715-${name}`, name, "Sea", "GET", ctx.httpUrl(`/echo?${name}`)));
        await open(ctx, "search.rest.json", list, async (ui) => {
            await ui.waitForRows((names) => names.length === 3);
            const SEARCH = '[data-name="rest-tree-search"]';
            const DIALOG = '[data-name="confirm-dialog-requests"]';
            const inTree = async (run) => { await ui.editor.switchTab(PANEL); return run(); };
            await inTree(() => ui.editor.type(SEARCH, "wav"));
            await ui.waitForRows((names) => names.join() === "Waves");
            await inTree(() => ui.editor.clear(SEARCH)); // with the Delete key, which is for the text there
            await ui.waitForRows((names) => names.length === 3);
            ctx.expect(await ui.inPanel(`() => document.querySelector('${DIALOG}')`)).toBe(null);

            await inTree(() => ui.editor.click('[data-request-id="us2715-Waves"]'));
            await ui.waitForUrlField(list[1].url);
            await inTree(() => ui.editor.pressKey("Delete"));
            await ui.editor.click('[data-name="confirm-ok-requests"]');
            await ui.waitForRows((names) => names.join() === "Tides,Wind");
        });
    }),

    test("views: the page remembers sizes and closed collections", async (ctx) => {
        const list = [request("us2715-a", "A", "One", "GET", ctx.httpUrl("/echo?a")), request("us2715-b", "B", "Two", "GET", ctx.httpUrl("/echo?b"))];
        await open(ctx, "remembered.rest.json", list, async (ui) => {
            await ui.waitForUrlField(list[0].url);
            const sizes = () => ui.inMain(`() => [...document.querySelectorAll('[role="separator"]')]
                .map(node => [node.dataset.name, node.getAttribute("aria-valuenow")])`);
            const closed = () => ui.inPanel(`() => document.querySelector('[data-collection-id="__col__Two"]')?.getAttribute("aria-expanded") ?? null`);
            const first = await sizes();
            for (const [name] of first) {
                await ui.editor.switchTab(ui.main);
                await ui.editor.pressKey("ArrowUp", { target: `[data-name="${name}"]`, focus: "focus" });
            }
            const chosen = await sizes();
            ctx.expect(chosen.some(([, size], index) => size === first[index][1])).toBe(false);
            await ui.editor.switchTab(PANEL);
            await ui.editor.click('[data-collection-id="__col__Two"]');
            await ctx.waitFor(closed, (value) => value === "false", { timeout: 10000 });

            await ctx.app.pages[ui.id].editor.reload();
            await ui.waitForUrlField(list[0].url);
            ctx.expect(await sizes()).toEqual(chosen);
            await ctx.waitFor(closed, (value) => value === "false", { timeout: 10000 });

            // A selection opens the collection around it, and it is still open the next time.
            await appOf(ctx, ui.id).selectRequest(list[1].id);
            await ctx.waitFor(closed, (value) => value === "true", { timeout: 10000 });
            await ctx.app.pages[ui.id].editor.reload();
            await ui.waitForUrlField(list[1].url);
            await ctx.waitFor(closed, (value) => value === "true", { timeout: 10000 });
        });
    }),

    test("views: a request in progress can be cancelled", async (ctx) => {
        const server = await loopback();
        const only = request("us2715-cancel", "Cancel", "", "GET", `${server.origin}/slow`);
        const release = server.hold();
        try {
            await open(ctx, "cancel.rest.json", [only], async (ui) => {
                await ui.waitForUrlField(only.url);
                await click(ui, '[data-name="rest-send"]');
                // Cancel takes the place of Send when the request takes longer.
                await ctx.waitFor(() => ui.editor.isVisible('[data-name="rest-cancel"]'), (visible) => visible === true, { timeout: 10000 });
                ctx.expect(await ui.editor.isVisible('[data-name="rest-send"]')).toBe(false);
                await click(ui, '[data-name="rest-cancel"]');
                const response = await ctx.waitFor(() => appOf(ctx, ui.id).response, Boolean, { timeout: 10000 });
                ctx.expect(response.status).toBe(0);
                await ctx.waitFor(() => ui.inMain("() => document.querySelector('.response-viewer').innerText"),
                    (text) => text.includes(response.body), { timeout: 10000 });
                ctx.expect(await ui.editor.isVisible('[data-name="rest-send"]')).toBe(true);
            });
        } finally {
            release();
            server.close();
        }
    }),

    test("views: JSON headers are sent", async (ctx) => {
        const only = request("us2610-json", "Json", "", "GET", ctx.httpUrl("/echo"), {
            headers: [
                { key: "X-A", value: "1", enabled: true }, { key: "X-Off", value: "off", enabled: false },
                { key: "X-Rep", value: "a", enabled: true }, { key: "X-Rep", value: "b", enabled: true },
            ],
        });
        await open(ctx, "json.rest.json", [only], async (ui) => {
            await ui.waitForUrlField(only.url);
            await click(ui, JSON_MODE);
            const shownFirst = JSON.parse(await jsonText(ui));
            await click(ui, JSON_BOX);
            await press(ui, "Control+a");
            await ui.inMain(`() => {
                const data = new DataTransfer();
                data.setData("text/plain", '{"X-Rep": ["c", "d"], "X-Pasted": "12"}');
                document.querySelector('${JSON_EDITOR}').dispatchEvent(
                    new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
            }`);
            await press(ui, "Control+End", "Enter", "Backspace", "ArrowLeft", "ArrowLeft", "Backspace");
            await click(ui, '[data-name="rest-send"]');
            const response = await ctx.waitFor(() => appOf(ctx, ui.id).response, Boolean, { timeout: 10000 });
            const sent = JSON.parse(response.body).headers;
            ctx.expect({ a: sent["x-a"], off: sent["x-off"], rep: sent["x-rep"], pasted: sent["x-pasted"] })
                .toEqual({ a: undefined, off: undefined, rep: "c, d", pasted: "1" });
            const headers = (await requestsOf(ctx, ui.id))[0].headers;
            ctx.expect(headers.map((row) => [row.key, row.value, row.enabled])).toEqual([
                ["X-Rep", "c", true], ["X-Off", "off", false], ["X-Rep", "d", true], ["X-Pasted", "1", true],
            ]);
            // Disabled headers were not in the text, a repeated name was a list.
            ctx.expect(shownFirst).toEqual({ "X-A": "1", "X-Rep": ["a", "b"] });
        });
    }),

    test("views: a bad JSON text blocks only its request", async (ctx) => {
        const a = request("us2610-bad", "Bad", "", "GET", ctx.httpUrl("/echo?src=a"), {
            headers: [{ key: "X-A", value: "1", enabled: true }],
        });
        const b = request("us2610-good", "Good", "", "GET", ctx.httpUrl("/echo?src=b"));
        await open(ctx, "bad.rest.json", [a, b], async (ui) => {
            await ui.waitForUrlField(a.url);
            await click(ui, JSON_MODE);
            await click(ui, JSON_BOX);
            await press(ui, "Control+End", "x", "y");
            await ctx.waitFor(() => appOf(ctx, ui.id).headersJsonInvalid, (value) => value === true, { timeout: 10000 });
            const text = await jsonText(ui);

            await appOf(ctx, ui.id).selectRequest(b.id);
            await ui.waitForUrlField(b.url);
            await click(ui, '[data-name="rest-send"]');
            const response = await ctx.waitFor(() => appOf(ctx, ui.id).response, Boolean, { timeout: 5000 });
            ctx.expect(response.status).toBe(200);
            ctx.expect(await appOf(ctx, ui.id).headersJsonInvalid).toBe(false);
            await click(ui, TABLE_MODE);

            await appOf(ctx, ui.id).selectRequest(a.id);
            await ui.waitForUrlField(a.url);
            ctx.expect(await jsonText(ui)).toBe(text);
            ctx.expect(await appOf(ctx, ui.id).headersJsonInvalid).toBe(true);

            // The table was chosen for B; the text of A stays under the user when it parses again.
            await click(ui, JSON_BOX);
            await press(ui, "Control+End", "Backspace", "Backspace");
            await ctx.waitFor(() => appOf(ctx, ui.id).headersJsonInvalid, (value) => value === false, { timeout: 10000 });
            ctx.expect(await ui.inMain(`() => document.querySelector('${JSON_EDITOR}')?.contains(document.activeElement)
                && document.activeElement.offsetHeight > 0`)).toBe(true);
        });
    }),

    test("views: an edit reaches its request", async (ctx) => {
        const a = request("us2610-a", "Binary A", "", "POST", ctx.httpUrl("/echo?src=a"), { bodyType: "binary" });
        const b = request("us2610-b", "Binary B", "", "POST", ctx.httpUrl("/echo?src=b"), { bodyType: "binary" });
        const chosen = ctx.fixture("boards/rest-client/us2610-chosen.bin");
        await open(ctx, "edit.rest.json", [a, b], async (ui) => {
            await ui.waitForUrlField(a.url);
            const DIALOG = { dialog: true };
            const held = ctx.app.withOptions(DIALOG).pages[ui.id].editor;
            let dialogs;
            try {
                dialogs = await holdOpenDialogs(ctx);
                await held.switchTab(ui.main);
                await held.evaluate("() => document.querySelector('.binary-file-row button').click()");
                await ctx.waitFor(() => dialogs.calls(), (calls) => calls.length === 1, { timeout: 10000 });
                await held.app.selectRequest(b.id);
                await ctx.waitFor(() => held.evaluate(`() => document.querySelector('[data-name="url-input"]').value`),
                    (value) => value === b.url, { timeout: 10000 });
                await dialogs.answer(0, chosen);
            } finally {
                await dialogs?.restore();
            }
            const chosenFor = await waitForRequests(ctx, ui.id, (list) => list.some((item) => item.binaryFilePath));
            ctx.expect(chosenFor.map((item) => item.binaryFilePath)).toEqual([chosen, ""]);

            // A name that is typed, and another request is selected without leaving the field.
            await appOf(ctx, ui.id).selectRequest(a.id);
            await ui.waitForUrlField(a.url);
            await ui.editor.switchTab(ui.main);
            await ui.editor.type('[data-name="request-header-name"]', "Renamed A");
            await appOf(ctx, ui.id).selectRequest(b.id);
            await ui.waitForUrlField(b.url);
            // The field that had the caret now shows B: further keys must not reach it.
            const other = (await requestsOf(ctx, ui.id))[1];
            await press(ui, "z", "z");
            const after = await requestsOf(ctx, ui.id);

            ctx.expect(after.map((item) => item.name)).toEqual(["Renamed A", "Binary B"]);
            ctx.expect(after[1]).toEqual(other);
        });
    }),

    test("views: a typed name is saved", async (ctx) => {
        const only = request("us2610-name", "Old name", "", "GET", ctx.httpUrl("/echo"));
        await open(ctx, "name.rest.json", [only], async (ui) => {
            await ui.waitForUrlField(only.url);
            await ui.editor.switchTab(ui.main);
            await ui.editor.type('[data-name="request-header-name"]', "Typed name");
            // Not ui.save(), which clicks the URL field first.
            await press(ui, "Control+s");
            await waitForCollection(ctx, ui.file, (data) => data.requests[0].name === "Typed name");
            ctx.expect((await readCollection(ui.file)).requests[0].name).toBe("Typed name");
        });
    }),
];
