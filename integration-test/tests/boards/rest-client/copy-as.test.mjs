import { execFile, spawn } from "node:child_process";
import { access, mkdir, rm } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { installClipboardStandIn, lastWrite, removeClipboardStandIn } from "../../helpers/clipboard-stand-in.mjs";
import { inMain } from "../../helpers/main-script.mjs";
import { collectionText, openRestClient, request, waitForRestClient } from "./helpers.mjs";

const collectionPath = "boards/rest-client/copy-as.rest.json";
const COPY_CMD = '.request-copy-menu [role="menuitem"]:nth-of-type(2)';
const MARKER = "us2557-ran.txt";
const RUN = `echo us2557>${MARKER}`;
const BODY = [
    "{",
    `  "u": "http://a/?x=1&${RUN}",`,
    `  "q": "say \\"hi\\" & ${RUN} | <x> ^ (y) !z!",`,
    '  "p": "100% %PATH% %OS:~0,3% %%",',
    "",
    RUN,
    "}",
].join("\n");
const HEADERS = [
    ["Content-Type", "application/json"],
    ["X-Quote", `a "b" & ${RUN} %PATH%`],
    ["X-Empty", ""],
];
const asHeaders = (list) => list.map(([key, value]) => ({ key, value, enabled: true }));
const headerPairs = (raw) => raw
    .reduce((pairs, name, index) => (index % 2 ? pairs : [...pairs, [name, raw[index + 1]]]), [])
    .filter(([name]) => !["host", "user-agent", "accept", "content-length"].includes(name.toLowerCase()));

async function loopback() {
    const received = [];
    const server = http.createServer((req, res) => {
        const chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
            received.push({ method: req.method, url: req.url, raw: req.rawHeaders, body: Buffer.concat(chunks).toString("utf8") });
            res.end("ok");
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        received,
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () => { server.closeAllConnections(); server.close(); },
    };
}

/** Its own cmd.exe in command-line mode; the copied text is its typed input. */
function typeIntoCmd(command, cwd) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/proxy|^path$/i.test(key)));
    const system = path.join(process.env.SystemRoot, "System32");
    // The system curl, and no .curlrc of the user.
    Object.assign(env, { Path: system, CURL_HOME: cwd, HOME: cwd, USERPROFILE: cwd, APPDATA: cwd });
    return new Promise((resolve, reject) => {
        const child = spawn(path.join(system, "cmd.exe"), ["/d", "/q"], { cwd, env, windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
        const timer = setTimeout(() => {
            execFile(path.join(system, "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"]);
            reject(new Error("cmd did not finish"));
        }, 20000);
        child.on("error", reject);
        child.on("close", () => { clearTimeout(timer); resolve(); });
        child.stdin.on("error", () => {});
        child.stdin.end(`${command.replace(/\n/g, "\r\n")}\r\nexit\r\n`);
    });
}

async function closePage(ctx, id) {
    if (!id) return;
    const DIALOG = { dialog: true };
    try {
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

async function folderFor(ctx) {
    const folder = path.join(path.dirname(ctx.fixture(collectionPath)), "copy-as-run");
    await rm(folder, { recursive: true, force: true });
    await mkdir(folder, { recursive: true });
    return folder;
}

/** Opens a collection with the clipboard stand-in in place, and takes both away afterwards. */
async function withRequests(ctx, requests, run) {
    let pageId;
    try {
        await ctx.app.fs.write(ctx.fixture(collectionPath), collectionText(requests));
        await installClipboardStandIn(ctx);
        pageId = await openRestClient(ctx, collectionPath);
        await waitForRestClient(ctx, pageId);
        await run(pageId, ctx.handle(ctx.app.pages[pageId].editor));
    } finally {
        await closePage(ctx, pageId);
        await removeClipboardStandIn(ctx);
    }
}

async function clickCopyAsCmd(editor) {
    await editor.click('[data-name="request-copy-as"]');
    await editor.click(COPY_CMD);
}

/** The whole last text of the stand-in, or null. Read in parts: a script result is cut at about 20000 characters. */
async function wholeWrite(ctx) {
    const length = await inMain(ctx, "return globalThis.__clipboardStandIn.last?.text.length ?? 0;");
    let text = "";
    for (let start = 0; start < length; start += 8000) {
        text += await inMain(ctx, `return globalThis.__clipboardStandIn.last.text.slice(${start}, ${start + 8000});`);
    }
    return length ? { text } : null;
}

async function copyAsCmd(ctx, editor) {
    await clickCopyAsCmd(editor);
    return (await ctx.waitFor((active) => wholeWrite(active), Boolean)).text;
}

const selectedRequest = (ctx, pageId, predicate) => ctx.waitFor(
    (active) => active.app.pages[pageId].editor.app.selectedRequest, predicate, { timeout: 10000 },
);

const simple = (requestData) => ({
    method: requestData.method,
    url: requestData.url,
    headers: requestData.headers.filter((header) => header.key).map(({ key, value }) => [key, value]),
    body: requestData.body,
});

export default [
    test("a copied cmd command sends the request and runs nothing else", async (ctx) => {
        const server = await loopback();
        try {
            const folder = await folderFor(ctx);
            const url = `${server.origin}/p?a=1&b=%PATH%&c=[1]`;
            const requests = [
                request("us2557-a", "A", "", "POST", url, { headers: asHeaders(HEADERS), body: BODY, bodyType: "raw", bodyLanguage: "json" }),
                request("us2557-b", "B", "", "GET", `${server.origin}/empty`),
            ];
            await withRequests(ctx, requests, async (pageId, editor) => {
                await ctx.app.pages[pageId].editor.app.selectRequest("us2557-a");
                await selectedRequest(ctx, pageId, (value) => value?.url === url);
                const copied = await copyAsCmd(ctx, editor);
                await typeIntoCmd(copied, folder);

                const ran = await access(path.join(folder, MARKER)).then(() => true, () => false);
                ctx.expect(ran).toBe(false);
                ctx.expect(server.received.length).toBe(1);
                const sent = server.received[0];
                ctx.expect(sent.method).toBe("POST");
                ctx.expect(sent.url).toBe("/p?a=1&b=%PATH%&c=[1]");
                ctx.expect(headerPairs(sent.raw)).toEqual(HEADERS);
                ctx.expect(sent.body).toBe(BODY);

                // The board reads its own command back.
                await ctx.app.pages[pageId].editor.app.selectRequest("us2557-b");
                await ctx.waitFor(
                    () => editor.evaluate(`() => document.querySelector('[data-name="url-input"]')?.value`),
                    (value) => value === `${server.origin}/empty`,
                    { timeout: 10000 },
                );
                await editor.evaluate(`() => {
                    const data = new DataTransfer();
                    data.setData("text", ${JSON.stringify(copied)});
                    document.querySelector('[data-name="url-input"]').dispatchEvent(
                        new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
                }`);
                const imported = await selectedRequest(ctx, pageId, (value) => value?.url === url);
                // The page knows that it changed before it is closed.
                await ctx.waitFor(`pages[${JSON.stringify(pageId)}].modified`, (value) => value === true, { timeout: 10000 });
                ctx.expect(simple(imported)).toEqual(simple(requests[0]));
            });
        } finally {
            server.close();
        }
    }, { requires: ["windows"] }),

    test("a long body arrives whole in a copied cmd command", async (ctx) => {
        const server = await loopback();
        try {
            const folder = await folderFor(ctx);
            const long = `${`ab "c" & d|e %PATH% ^ ${"f".repeat(100)}\n`.repeat(90)}${"g".repeat(9000)}`;
            const json = '{\r\n\t"a": "x",\r\n\t"b": [1,\t2]\r\n}';
            const requests = [
                request("us2557-long", "Long", "", "POST", `${server.origin}/long`, { body: long, bodyType: "raw" }),
                request("us2557-json", "Json", "", "POST", `${server.origin}/json`, { body: json, bodyType: "raw", bodyLanguage: "json" }),
            ];
            await withRequests(ctx, requests, async (pageId, editor) => {
                await ctx.app.pages[pageId].editor.app.selectRequest("us2557-long");
                await selectedRequest(ctx, pageId, (value) => value?.body === long);
                const copied = await copyAsCmd(ctx, editor);
                await typeIntoCmd(copied, folder);
                ctx.expect(server.received.length).toBe(1);
                ctx.expect(server.received[0].body).toBe(long);
                ctx.expect(copied.split("\n").every((line) => line.length <= 8190)).toBe(true);

                await ctx.app.pages[pageId].editor.app.selectRequest("us2557-json");
                await selectedRequest(ctx, pageId, (value) => value?.body === json);
                await clickCopyAsCmd(editor);
                const second = await ctx.waitFor((active) => wholeWrite(active), (write) => write?.text.includes("/json"));
                await typeIntoCmd(second.text, folder);
                ctx.expect(server.received.length).toBe(2);
                const body = server.received[1].body;
                ctx.expect(JSON.parse(body)).toEqual(JSON.parse(json));
                ctx.expect(/[\t\r]/.test(body)).toBe(false);
            });
        } finally {
            server.close();
        }
    }, { requires: ["windows"] }),

    test("a request cmd cannot carry is not copied", async (ctx) => {
        const requests = [request("us2557-tab", "Tab", "", "POST", "http://127.0.0.1:9/tab", { body: "a\tb", bodyType: "raw" })];
        await withRequests(ctx, requests, async (pageId, editor) => {
            await ctx.app.pages[pageId].editor.app.selectRequest("us2557-tab");
            await selectedRequest(ctx, pageId, (value) => value?.body === "a\tb");
            await clickCopyAsCmd(editor);
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(`() => Array.from(document.querySelectorAll('[data-type="notification"]'))
                    .map((toast) => toast.textContent).join("\\n")`),
                (text) => text.includes("Cannot copy as cURL (cmd)"),
                { timeout: 10000 },
            );
            ctx.expect(await lastWrite(ctx)).toBe(null);
        });
    }, { requires: ["windows"] }),
];
