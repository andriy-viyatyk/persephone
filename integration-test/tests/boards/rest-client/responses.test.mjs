// A response is text or binary by what it is, and every response can be saved as received (US-2611).
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { holdDownloadDialogs } from "../../helpers/save-dialog.mjs";
import { collectionText, loopback, request, withCollection } from "./helpers.mjs";

const PREFIX = "us2611";
const DIALOG = { dialog: true };
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// Synthetic bytes with a NUL and bytes above 0x7F.
const BINARY = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x80, 0xc3, 0x0a]);
const LATIN = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in ISO-8859-1

const ROUTES = {
    "/files/report": [XLSX, BINARY],
    "/files/blob": [undefined, BINARY],
    "/text/problem": ["application/problem+json", Buffer.from('{"title":"synthetic"}')],
    "/text/custom": ["application/x-us2611", Buffer.from("plain words\n")],
    "/text/latin": ["text/plain; charset=iso-8859-1", LATIN],
    "/text/small": ["text/plain", Buffer.from("small")],
    "/text/last": ["text/plain", Buffer.from("last")],
    // 9.5 MB, over the limit of the saved responses on its own.
    "/text/huge": ["text/plain", Buffer.from(`${"a".repeat(99)}\n`.repeat(99615))],
};

const serve = () => loopback((entry, res) => {
    const [type, bytes] = ROUTES[entry.url] ?? ["text/plain", Buffer.from("ok")];
    if (type) res.setHeader("content-type", type);
    res.end(bytes);
});

const appOf = (ctx, id) => ctx.app.pages[id].editor.app;

/** Selects a request and sends it with the button, then waits for its status. */
async function send(ctx, ui, item) {
    await appOf(ctx, ui.id).selectRequest(item.id);
    await ui.waitForUrlField(item.url);
    await ui.editor.switchTab(ui.main);
    await ui.editor.click('[data-name="rest-send"]');
    await ctx.waitFor(() => ui.inMain(`() => [
        document.querySelector('.response-status:not([hidden])')?.textContent ?? "",
        document.querySelector('[data-name="rest-send"]').disabled,
    ]`), ([status, sending]) => status.startsWith("200") && !sending, { timeout: 20000 });
}

/** Clicks Save, answers the held dialog and returns the suggested name and the written bytes. */
async function save(ctx, ui, folder) {
    const held = ctx.app.withOptions(DIALOG).pages[ui.id].editor;
    await ui.editor.switchTab(ui.main);
    let dialogs;
    let suggested;
    let target;
    try {
        dialogs = await holdDownloadDialogs(ctx);
        await held.click('[data-name="response-save"]');
        const calls = await ctx.waitFor(() => dialogs.calls(), (list) => list.length === 1, { timeout: 10000 });
        suggested = path.basename(calls[0].options.defaultPath);
        target = path.join(folder, suggested);
        await dialogs.answer(0, target);
    } finally {
        await dialogs?.restore();
    }
    const bytes = await ctx.waitFor(() => readFile(target).catch(() => null), Boolean, { timeout: 10000 });
    return { suggested, hex: bytes.toString("hex") };
}

async function saveFolder(ctx, name) {
    const folder = ctx.fixture(`boards/rest-client/us2611-${name}`);
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    return folder;
}

async function withServer(ctx, name, routes, run) {
    const server = await serve();
    const requests = routes.map((route) => request(
        `us2611-${route.split("/").at(-1)}`, route, "", "GET", `${server.origin}${route}`));
    try {
        await withCollection(ctx, `${name}.rest.json`, collectionText(requests),
            (ui) => run(ui, requests), PREFIX);
    } finally {
        server.close();
    }
}

export default [
    test("responses: binary responses are saved byte for byte", async (ctx) => {
        const folder = await saveFolder(ctx, "binary");
        await withServer(ctx, "binary", ["/files/report", "/files/blob"], async (ui, [report, blob]) => {
            const saved = [];
            for (const item of [report, blob]) {
                await send(ctx, ui, item);
                ctx.expect((await appOf(ctx, ui.id).response).isBinary).toBe(true);
                saved.push(await save(ctx, ui, folder));
            }
            ctx.expect(saved).toEqual([
                { suggested: "report.xlsx", hex: BINARY.toString("hex") },
                { suggested: "blob.bin", hex: BINARY.toString("hex") },
            ]);
        });
    }),

    test("responses: text is text, and Save keeps its bytes", async (ctx) => {
        const folder = await saveFolder(ctx, "text");
        await withServer(ctx, "text", ["/text/problem", "/text/custom", "/text/latin"], async (ui, items) => {
            const shown = [];
            for (const item of items) {
                await send(ctx, ui, item);
                const response = await appOf(ctx, ui.id).response;
                shown.push({ isBinary: response.isBinary, body: response.body, fields: Object.keys(response).sort() });
            }
            const fields = ["body", "contentType", "headers", "isBinary", "size", "status", "statusText"];
            ctx.expect(shown).toEqual([
                { isBinary: false, body: '{"title":"synthetic"}', fields },
                { isBinary: false, body: "plain words\n", fields },
                { isBinary: false, body: "café", fields },
            ]);
            ctx.expect(await save(ctx, ui, folder)).toEqual({ suggested: "latin.txt", hex: LATIN.toString("hex") });
        });
    }),

    test("responses: multipart names are escaped", async (ctx) => {
        const server = await loopback();
        const only = request("us2611-multipart", "Names", "", "POST", `${server.origin}/upload`, {
            bodyType: "form-data",
            formDataEntries: [
                { key: 'say "hi"', value: 'a "value"', type: "text", enabled: true },
                { key: "two\r\nlines", value: "2", type: "text", enabled: true },
            ],
        });
        try {
            await withCollection(ctx, "names.rest.json", collectionText([only]), async (ui) => {
                await appOf(ctx, ui.id).send();
                const names = [...server.received[0].body.matchAll(/^Content-Disposition: form-data; (.*)\r$/gm)]
                    .map((match) => match[1]);
                ctx.expect(names).toEqual(['name="say %22hi%22"', 'name="two%0D%0Alines"']);
                ctx.expect(server.received[0].body.includes('a "value"')).toBe(true);
            }, PREFIX);
        } finally {
            server.close();
        }
    }),

    test("responses: a huge response keeps the others", async (ctx) => {
        await withServer(ctx, "huge", ["/text/small", "/text/huge", "/text/last"], async (ui, [small, huge, last]) => {
            const savedIds = () => ui.inMain(
                "async () => Object.keys(JSON.parse((await window.persephone.pageState.get('response-cache')) || '{}'))");
            await send(ctx, ui, small);
            await ctx.waitFor(savedIds, (ids) => ids.includes(small.id), { timeout: 10000 });
            await send(ctx, ui, huge);
            // A later response shows that the page state was written after the huge one.
            await send(ctx, ui, last);
            const ids = await ctx.waitFor(savedIds, (list) => list.includes(last.id), { timeout: 10000 });
            ctx.expect(ids).toEqual([small.id, last.id]);
        });
    }),
];
