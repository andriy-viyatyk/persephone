// cURL and fetch commands in the REST Client board: paste, "Copy as" and what cannot be copied (US-2609).
import { test } from "../../../lib/context.mjs";
import {
    closeUnsavedPage, collectionText, loopback, openRestClient, pasteIntoUrl, request, waitForRestClient,
} from "./helpers.mjs";

const collectionPath = "boards/rest-client/http-commands.rest.json";
const ORIGIN = "http://127.0.0.1:9";
const FORMATS = ["curl-bash", "curl-cmd", "fetch", "fetch-node"];
const FORM_TYPE = "application/x-www-form-urlencoded";

const rows = (list) => list.map(([key, value]) => ({ key, value, enabled: true }));
const parts = (list) => list.map(([key, value, type = "text"]) => ({ key, value, type, enabled: true }));
const basic = `Basic ${Buffer.from("user:pass").toString("base64")}`;

/** The fields that a pasted command sets, in a comparable form. */
function fields(value) {
    const enabled = (list) => (list ?? []).filter((row) => row.enabled && row.key);
    return {
        method: value.method,
        url: value.url,
        headers: enabled(value.headers).map(({ key, value: text }) => [key, text]),
        bodyType: value.bodyType,
        body: value.body,
        formData: enabled(value.formData).map(({ key, value: text }) => [key, text]),
        formDataEntries: enabled(value.formDataEntries).map(({ key, value: text, type }) => [key, text, type]),
        binaryFilePath: value.binaryFilePath,
    };
}

const expected = (path, changes = {}) => ({
    method: "GET", url: `${ORIGIN}${path}`, headers: [], bodyType: "none", body: "", formData: [],
    formDataEntries: [], binaryFilePath: "", ...changes,
});
const posted = (path, body, changes = {}) => expected(path, {
    method: "POST", headers: [["Content-Type", FORM_TYPE]], bodyType: "raw", body, ...changes,
});

/** [command, expected request, text of the notice or null]. */
const PASTES = [
    [`curl -X POST \\\r\n  ${ORIGIN}/r01`, expected("/r01", { method: "POST" })],
    [`curl ^"${ORIGIN}/r02?a=1^&b=2^" ^\r\n  -H ^"content-type: application/json^" ^\r\n  --data-raw ^"^{^\\^"q^\\^":^\\^"x y^\\^"^}^"`,
        posted("/r02?a=1&b=2", '{"q":"x y"}', { headers: [["content-type", "application/json"]] })],
    [`curl ${ORIGIN}/r03 --data-raw 'it'\\''s ok'`, posted("/r03", "it's ok")],
    [`curl ${ORIGIN}/r04 -H 'Content-Type: text/plain' --data-raw $'a\\nb\\x21 \\u00e9'`,
        posted("/r04", "a\nb! \u00e9", { headers: [["Content-Type", "text/plain"]] })],
    [`curl -u user:pass ${ORIGIN}/r05`, expected("/r05", { headers: [["Authorization", basic]] })],
    [`curl ${ORIGIN}/r06 -F a=1 -F 'f=@"C:\\\\x\\\\a;b.txt"'`, expected("/r06", {
        method: "POST", bodyType: "form-data",
        formDataEntries: [["a", "1", "text"], ["f", "C:\\x\\a;b.txt", "file"]],
    })],
    [`curl ${ORIGIN}/r07 --json '{"a":1}'`, posted("/r07", '{"a":1}', {
        headers: [["Content-Type", "application/json"], ["Accept", "application/json"]],
    })],
    [`curl ${ORIGIN}/r08 -d a=1 -d b=2`, posted("/r08", "", { bodyType: "form-urlencoded", formData: [["a", "1"], ["b", "2"]] })],
    [`curl ${ORIGIN}/r09 -d q=hello+world`, posted("/r09", "", { bodyType: "form-urlencoded", formData: [["q", "hello world"]] })],
    [`curl ${ORIGIN}/r10 --data-urlencode 'q=100% sure'`,
        posted("/r10", "", { bodyType: "form-urlencoded", formData: [["q", "100% sure"]] })],
    [`curl ${ORIGIN}/r11 -d '{"a":1}'`, posted("/r11", '{"a":1}')],
    [`curl "${ORIGIN}/r12" -d "{\\"p\\":\\"C:\\\\temp\\"}"`, posted("/r12", '{"p":"C:\\\\temp"}')],
    [`curl.exe ${ORIGIN}/r13 \`\r\n  -H 'X-A: 1' \`\r\n  --data-raw 'it''s'`,
        posted("/r13", "it's", { headers: [["X-A", "1"], ["Content-Type", FORM_TYPE]] })],
    [`curl.exe ${ORIGIN}/r14 --data-raw '{\\"a\\":1}'`, posted("/r14", '{"a":1}')],
    [`curl ${ORIGIN}/r15?x=1&y=2 | jq .`, expected("/r15?x=1&y=2"), "jq ."],
    [`curl -k -x http://127.0.0.1:9 -sS ${ORIGIN}/r16`, expected("/r16"), "-k, -x"],
    [`fetch("${ORIGIN}/r17", {\n  "headers": {\n    "accept": "*/*",\n    "x-a": "1"\n  },\n  "referrer": "http://ref.example/",\n`
        + `  "referrerPolicy": "strict-origin-when-cross-origin",\n  "body": null,\n  "method": "GET",\n  "mode": "cors",\n  "credentials": "include"\n});`,
        expected("/r17", { headers: [["accept", "*/*"], ["x-a", "1"], ["Referer", "http://ref.example/"]] })],
    [`fetch("${ORIGIN}/r18", { method: 'post', body: JSON.stringify({a: 1}), })`, posted("/r18", '{"a":1}', { headers: [] })],
    [`curl -d '' ${ORIGIN}/r19`, expected("/r19", { method: "POST", headers: [["Content-Type", FORM_TYPE]], bodyType: "form-urlencoded" })],
    // Nothing names the shell, and cmd would cut this at the |.
    [`curl ${ORIGIN}/r20 -d "{\\"q\\":\\"a|b\\"}"`, posted("/r20", '{"q":"a|b"}')],
    [`curl ${ORIGIN}/r21 --data-binary @C:\\x\\a.bin`,
        posted("/r21", "", { bodyType: "binary", binaryFilePath: "C:\\x\\a.bin" })],
    [`curl ${ORIGIN}/r22 -d @C:\\x\\a.txt`,
        posted("/r22", "", { bodyType: "binary", binaryFilePath: "C:\\x\\a.txt" }), "-d @file"],
    // curl would encode the text of the file, so the file is not the body.
    [`curl ${ORIGIN}/r23 --data-urlencode q@C:\\x\\a.txt`,
        posted("/r23", "", { bodyType: "form-urlencoded" }), "@C:\\x\\a.txt"],
    [`curl -b '' ${ORIGIN}/r24`, expected("/r24")],
    // curl puts & before a -d piece and nothing before a --json piece.
    [`curl ${ORIGIN}/r25 -d a=1 --json '{"b":2}'`, posted("/r25", 'a=1{"b":2}', {
        headers: [["Content-Type", "application/json"], ["Accept", "application/json"]],
    })],
    [`curl -G -d a=1 '${ORIGIN}/r26?x=1#part'`, expected("/r26?x=1&a=1#part")],
];

const notices = (ctx) => ctx.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[data-type="notification"]'))
    .map((toast) => toast.textContent).filter((text) => text.includes("Ignored parts")).join("\\n")`);

async function withRequests(ctx, requests, run) {
    let pageId;
    try {
        await ctx.app.fs.write(ctx.fixture(collectionPath), collectionText(requests));
        pageId = await openRestClient(ctx, collectionPath);
        await waitForRestClient(ctx, pageId);
        await run(ctx.app.pages[pageId].editor.app, ctx.handle(ctx.app.pages[pageId].editor), pageId);
    } finally {
        await closeUnsavedPage(ctx, pageId);
    }
}

/** The selected request once it has the URL, or the last one seen when the paste did not give that URL. */
/** A pasted page is marked changed a moment later; closing it before that leaves a save dialog open. */
const waitForModified = (ctx, pageId) => ctx.waitFor(`pages[${JSON.stringify(pageId)}].modified`, (value) => value === true, { timeout: 10000 });

async function selectedWithUrl(ctx, app, url) {
    let last;
    try {
        await ctx.waitFor(async () => (last = await app.selectedRequest), (value) => value?.url === url, { timeout: 3000 });
    } catch { /* the difference is reported by the caller */ }
    return last;
}

async function select(ctx, app, id) {
    await app.selectRequest(id);
    await ctx.waitFor(async () => app.selectedRequest, (value) => value?.id === id, { timeout: 10000 });
}

function differences(label, actual, wanted) {
    return Object.keys(wanted)
        .filter((key) => JSON.stringify(actual[key]) !== JSON.stringify(wanted[key]))
        .map((key) => `${label} ${key}: ${JSON.stringify(actual[key])} is not ${JSON.stringify(wanted[key])}`);
}

export default [
    test("pasted commands of bash, cmd and PowerShell import as the request", async (ctx) => {
        await withRequests(ctx, [request("paste", "Paste", "", "GET", `${ORIGIN}/start`)], async (app, editor, pageId) => {
            await select(ctx, app, "paste");
            const failures = [];
            for (const [command, wanted, ignored = null] of PASTES) {
                const label = wanted.url.slice(ORIGIN.length + 1, ORIGIN.length + 4);
                const before = await notices(ctx);
                await pasteIntoUrl(editor, command);
                const actual = fields(await selectedWithUrl(ctx, app, wanted.url));
                failures.push(...differences(label, actual, wanted));
                const after = await notices(ctx);
                if (ignored && !after.includes(`command: ${ignored}`)) failures.push(`${label} notice does not name ${ignored}: ${after}`);
                if (!ignored && after.length > before.length) failures.push(`${label} unwanted notice: ${after.slice(before.length)}`);
            }
            await waitForModified(ctx, pageId);
            ctx.expect(failures).toEqual([]);
        });
    }),

    test("a copied request pastes back as the same request in every format", async (ctx) => {
        const server = await loopback();
        const json = '{\n  "q": "say \\"hi\\" \\\\ 100% %PATH% & !x!",\n  "n": 1\n}';
        const at = (id, method, options) => request(id, id, "", method, `${ORIGIN}/${id}`, options);
        const cases = [
            at("json", "POST", { headers: rows([["Content-Type", "application/json"]]), body: json, bodyType: "raw", bodyLanguage: "json" }),
            at("plain", "POST", { body: "a=1 just text", bodyType: "raw" }),
            at("form", "POST", {
                headers: rows([["Content-Type", FORM_TYPE]]), bodyType: "form-urlencoded",
                formData: rows([["k", "a b"], ["plus", "+ & ="], ["u", "\u00e9"]]),
            }),
            at("multi", "POST", { bodyType: "form-data", formDataEntries: parts([["t", '@x;type=y "q"'], ["f", "C:\\tmp data\\a;b.bin", "file"]]) }),
            at("binary", "PUT", {
                headers: rows([["Content-Type", "application/octet-stream"]]), bodyType: "binary", binaryFilePath: "C:\\tmp data\\blob.bin",
            }),
            at("getbody", "GET", { headers: rows([["Content-Type", "text/plain"]]), body: "q", bodyType: "raw" }),
            at("head", "HEAD", { headers: rows([["X-A", "1"]]) }),
            request("twice", "twice", "", "GET", `${server.origin}/twice`, { headers: rows([["X-Two", "1"], ["X-Two", "2"], ["X-Empty", ""]]) }),
        ];
        try {
            await withRequests(ctx, [...cases, request("target", "Target", "", "GET", `${ORIGIN}/start`)], async (app, editor, pageId) => {
                const failures = [];
                for (const source of cases) {
                    for (const format of FORMATS) {
                        const label = `${source.id} ${format}`;
                        await select(ctx, app, source.id);
                        let copied;
                        try { copied = await app.copyAs(format); }
                        catch (error) { failures.push(`${label}: ${error.message}`); continue; }
                        await select(ctx, app, "target");
                        await pasteIntoUrl(editor, `curl ${ORIGIN}/reset-${source.id}-${format}`);
                        await selectedWithUrl(ctx, app, `${ORIGIN}/reset-${source.id}-${format}`);
                        const before = await notices(ctx);
                        await pasteIntoUrl(editor, copied);
                        const actual = fields(await selectedWithUrl(ctx, app, source.url));
                        failures.push(...differences(label, actual, fields(source)));
                        const added = (await notices(ctx)).slice(before.length);
                        if (added) failures.push(`${label} unwanted notice: ${added}`);
                    }
                }
                ctx.expect(failures).toEqual([]);

                // Send gives the server what a copied command would.
                await select(ctx, app, "twice");
                await app.send();
                ctx.expect(server.received.length).toBe(1);
                ctx.expect(server.received[0].headers["x-two"]).toBe("1, 2");
                await waitForModified(ctx, pageId);
            });
        } finally {
            server.close();
        }
    }),

    test("what a command cannot carry is refused with its reason", async (ctx) => {
        const url = `${ORIGIN}/refused`;
        const raw = (body) => ({ body, bodyType: "raw" });
        const cases = [
            [request("head", "head", "", "HEAD", url, raw("x")), ["curl-bash", "curl-cmd"], "HEAD request cannot have a body"],
            [request("at", "at", "", "GET", "@urls.txt"), ["curl-bash", "curl-cmd"], "starts with - or @"],
            [request("colon", "colon", "", "GET", url, { headers: rows([["a:b", "1"]]) }), ["curl-bash", "curl-cmd"], "colon or a semicolon"],
            [request("eq", "eq", "", "POST", url, { bodyType: "form-data", formDataEntries: parts([["a=b", "1"]]) }),
                ["curl-bash", "curl-cmd"], 'contains "="'],
            [request("nul", "nul", "", "POST", url, raw("a\u0000b")), FORMATS, "NUL character"],
            [request("tab", "tab", "", "POST", url, raw("a\tb")), ["curl-cmd"], "control character"],
        ];
        await withRequests(ctx, cases.map(([value]) => value), async (app) => {
            const failures = [];
            for (const [value, formats, reason] of cases) {
                await select(ctx, app, value.id);
                for (const format of formats) {
                    try {
                        await app.copyAs(format);
                        failures.push(`${value.id} ${format}: copied`);
                    } catch (error) {
                        if (!error.message.includes(reason)) failures.push(`${value.id} ${format}: ${error.message}`);
                    }
                }
            }
            await select(ctx, app, "tab");
            const bash = await app.copyAs("curl-bash");
            if (!bash.includes("$'a\\tb'")) failures.push(`tab curl-bash: ${bash}`);
            ctx.expect(failures).toEqual([]);
        });
    }),
];
