import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { HTTP_FIXTURE_URL, MCP_URL, PROFILE_ROOT } from "../../../lib/config.mjs";
import { test } from "../../../lib/context.mjs";
import { closePage } from "../../editors/helpers.mjs";
import { dataPath } from "../../helpers/catalog-items.mjs";
import { lockFile } from "../../helpers/lock-file.mjs";

const INSPECTOR_EDITOR_ID = "mcp-view";
const SELF_ENDPOINT = MCP_URL;

async function resetFixtureDirectory(ctx, relativePath) {
    try {
        await ctx.app.fs.removeDir(ctx.fixture(relativePath), true);
    } catch {
        // A missing fixture directory is already clean.
    }
}

async function openInspector(ctx, url) {
    const pagesBefore = await ctx.app.pages.all;
    const previousIds = new Set(pagesBefore.map((page) => page.id));
    await ctx.app.pages.showMcpInspectorPage({ url });

    const pagesAfter = await ctx.waitFor(
        (activeContext) => activeContext.app.pages.all,
        (pages) => pages.some((page) => !previousIds.has(page.id) && page.editor === INSPECTOR_EDITOR_ID),
    );
    return pagesAfter.find((page) => !previousIds.has(page.id) && page.editor === INSPECTOR_EDITOR_ID).id;
}

async function closeInspector(ctx, pageId) {
    if (pageId) await closePage(ctx, pageId);
}

const UNTRUSTED_MARKDOWN = [
    '<img src="file:///persephone-missing/e.png" alt="local file">',
    "",
    '<div style="background-image:url(file:///persephone-missing/f.png)">background</div>',
    "",
    "![p](//persephone.invalid/share/x.png)",
    "",
    `![web](${HTTP_FIXTURE_URL}/image.png)`,
    "",
].join("\n");

/**
 * A minimal Streamable HTTP MCP server. `results[method](params)` answers a request; it may return
 * `{ error }`. A method without an entry is "Method not found". `requests` records every request.
 */
async function startJsonServer(capabilities, results) {
    const requests = [];
    const answers = {
        initialize: (params) => ({
            protocolVersion: params.protocolVersion,
            capabilities,
            serverInfo: { name: "json-server", version: "1.0.0" },
        }),
        ping: () => ({}),
        ...results,
    };
    const server = createServer((request, response) => {
        if (request.method !== "POST") {
            response.writeHead(405).end();
            return;
        }
        let body = "";
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
            const message = JSON.parse(body);
            if (message.id === undefined) {
                response.writeHead(202).end();
                return;
            }
            requests.push(message);
            const result = answers[message.method]?.(message.params)
                ?? { error: { code: -32601, message: "Method not found" } };
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                ...(result.error ? { error: result.error } : { result }),
            }));
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        requests,
        url: `http://127.0.0.1:${server.address().port}/mcp`,
        close: () => new Promise((resolve) => {
            server.closeAllConnections();
            server.close(resolve);
        }),
    };
}

/** Serves one Markdown resource. */
const startMarkdownServer = () => startJsonServer({ resources: {} }, {
    "resources/list": () => ({
        resources: [{ uri: "test://doc.md", name: "doc", mimeType: "text/markdown" }],
    }),
    "resources/templates/list": () => ({ resourceTemplates: [] }),
    "resources/read": () => ({
        contents: [{ uri: "test://doc.md", mimeType: "text/markdown", text: UNTRUSTED_MARKDOWN }],
    }),
});

/** Connects an inspector to a loopback server, runs, and closes both. */
async function withServer(ctx, capabilities, results, run) {
    const server = await startJsonServer(capabilities, results);
    try {
        await withInspector(ctx, server.url, async (pageId, editor) => {
            await editor.connect();
            await waitConnected(ctx, pageId);
            await run(pageId, editor, server);
        });
    } finally {
        await server.close();
    }
}

async function disconnectIfNeeded(ctx, pageId) {
    if (!pageId) return;
    try {
        const status = await ctx.app.pages[pageId].editor.connectionStatus;
        if (status !== "disconnected") await ctx.app.pages[pageId].editor.disconnect();
    } catch {
        // Preserve the test failure if the inspector is already closing or disconnected.
    }
}

/** A stdio MCP server: `node server.mjs <name> [noise|paged]`. */
const STDIO_SERVER = `
const [, , name, mode] = process.argv;
const write = (text) => process.stdout.write(text + "\\n");
const tool = (toolName) => ({ name: toolName, inputSchema: { type: "object" } });
let buffer = "";
process.stdin.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (message.id === undefined) continue;
        const reply = (result) => write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
        if (message.method === "initialize") {
            reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} },
                serverInfo: { name, version: "1.0.0" } });
        } else if (message.method === "tools/list") {
            if (mode === "noise") write("warning: this line is not JSON");
            if (mode !== "paged") reply({ tools: [tool("one")] });
            // The second page repeats its cursor: the inspector must stop there.
            else reply({ tools: [tool(message.params?.cursor ? "second" : "first")], nextCursor: "2" });
        } else reply({});
    }
});
process.stdin.on("end", () => process.exit(0));
`;

const quoted = (value) => value.includes(" ") ? `"${value}"` : value;

async function writeStdioServer(ctx, folder) {
    const directory = ctx.fixture(folder);
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, "server.mjs");
    await writeFile(file, STDIO_SERVER, "utf8");
    return file;
}

/** Fills the stdio inputs as the user does (an agent cannot assign them) and connects. */
async function connectStdio(ctx, pageId, args) {
    await ctx.set(`pages[${JSON.stringify(pageId)}].editor.transportType`, "stdio");
    await ctx.app.window.screen.type('[data-name="mcp-command"] input', "node"); // the test host's execPath is Electron
    await ctx.app.window.screen.type('[data-name="mcp-args"] input', args);
    await ctx.app.pages[pageId].editor.connect();
}

const waitConnected = (ctx, pageId) => ctx.waitFor(
    (active) => active.app.pages[pageId].editor.connectionStatus,
    (status) => status === "connected",
    { timeout: 20000 },
);

const waitForAlert = (ctx, text) => ctx.waitFor(
    async (active) => (await active.app.ui.alerts.list()).map((alert) => alert.message),
    (messages) => messages.some((message) => message.includes(text)),
    { timeout: 10000 },
);

async function withInspector(ctx, url, run) {
    let pageId;
    try {
        pageId = await openInspector(ctx, url);
        await run(pageId, ctx.app.pages[pageId].editor);
    } finally {
        await disconnectIfNeeded(ctx, pageId);
        await closeInspector(ctx, pageId);
    }
}

/** A Streamable HTTP server that drops its first event stream once. */
async function startDroppingServer() {
    const seen = { initialize: 0, streams: 0 };
    const server = createServer((request, response) => {
        if (request.method === "GET") {
            seen.streams += 1;
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.flushHeaders();
            if (seen.streams === 1) setTimeout(() => response.destroy(), 1000);
            return;
        }
        let body = "";
        request.on("data", (chunk) => { body += chunk; });
        request.on("end", () => {
            const message = JSON.parse(body);
            if (message.id === undefined) return void response.writeHead(202).end();
            if (message.method === "initialize") seen.initialize += 1;
            const result = message.method === "initialize"
                ? { protocolVersion: message.params.protocolVersion, capabilities: {},
                    serverInfo: { name: "dropping", version: "1.0.0" } }
                : {};
            response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "one" })
                .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
        });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return {
        seen,
        url: `http://127.0.0.1:${server.address().port}/mcp`,
        close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
    };
}

export default [
    test("MCP Inspector opens disconnected with a prefilled endpoint", async (ctx) => {
        await resetFixtureDirectory(ctx, "us-2071/open-disconnected");
        let pageId;
        try {
            pageId = await openInspector(ctx, SELF_ENDPOINT);
            const editor = ctx.app.pages[pageId].editor;
            const help = await editor.$help;
            ctx.expect(help).toContain("connect to an MCP server");
            ctx.expect(help).toContain("availablePanels");
            ctx.expect(await editor.connectionStatus).toBe("disconnected");
            ctx.expect(await editor.serverName).toBe("");
            ctx.expect((await editor.availablePanels) ?? null).toBe(null); // undefined crosses the call boundary as null
            ctx.expect(await editor.url).toBe(SELF_ENDPOINT);
            ctx.expect(await editor.transportType).toBe("http");
        } finally {
            await disconnectIfNeeded(ctx, pageId);
            await closeInspector(ctx, pageId);
        }
    }),

    test("MCP Inspector connects, calls a read-only tool, reads a guide, records history, and disconnects", async (ctx) => {
        await resetFixtureDirectory(ctx, "us-2071/self-connection");
        let pageId;
        try {
            pageId = await openInspector(ctx, SELF_ENDPOINT);
            const editor = ctx.app.pages[pageId].editor;
            await editor.connect();
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.connectionStatus,
                (status) => status === "connected",
                { timeout: 20000 },
            );

            ctx.expect(await editor.serverName).toBe("persephone");
            ctx.expect((await editor.serverVersion).length > 0).toBe(true);
            ctx.expect(await editor.serverTitle).toBe("Persephone");
            ctx.expect((await editor.instructions).length > 0).toBe(true);
            const availablePanels = await editor.availablePanels;
            for (const panel of ["info", "tools", "resources", "history"]) {
                ctx.expect(availablePanels.includes(panel)).toBe(true);
            }
            ctx.expect(availablePanels.includes("prompts")).toBe(false);
            ctx.expect((await editor.tools).some((tool) => tool.name === "call")).toBe(true);
            ctx.expect((await editor.resources).some((resource) => resource.uri === "persephone://guides/overview")).toBe(true);

            await ctx.app.window.screen.click('text="Tools"');
            await ctx.app.window.screen.type(
                '[data-name="mcp-arg-path"] [data-type="textarea"]',
                "main.runtime.paths.userData",
            );
            await ctx.app.window.screen.click('[data-name="mcp-call-tool"]');
            const toolResult = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.toolResult,
                (result) => result?.content?.some((item) => item.type === "text" && item.text.includes(path.basename(PROFILE_ROOT))),
            );
            ctx.expect(toolResult.content.some((item) => item.type === "text" && item.text.includes(path.basename(PROFILE_ROOT)))).toBe(true);

            await ctx.app.window.screen.click('text="Resources"');
            await ctx.app.window.screen.click('[data-name="mcp-read-resource"]');
            const resourceContent = await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.resourceContent,
                (content) => typeof content?.text === "string" && content.text.length > 0,
            );
            ctx.expect(resourceContent.text).toContain("Persephone");

            const history = await ctx.waitFor(
                (activeContext) => /* The history holds full payloads. */ activeContext.call(`pages[${JSON.stringify(pageId)}].editor.history`, undefined, { maxLength: 2000000 }),
                (entries) => entries.some((entry) => entry.direction === "outgoing" && entry.method === "tools/call")
                    && entries.some((entry) => entry.direction === "outgoing" && entry.method === "resources/read"),
            );
            ctx.expect(history.some((entry) => entry.direction === "outgoing" && entry.method === "tools/call")).toBe(true);
            ctx.expect(history.some((entry) => entry.direction === "outgoing" && entry.method === "resources/read")).toBe(true);
            ctx.expect(await editor.historyCount > 0).toBe(true);

            await editor.disconnect();
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.connectionStatus,
                (status) => status === "disconnected",
            );
            ctx.expect(await editor.serverName).toBe("");
        } finally {
            await disconnectIfNeeded(ctx, pageId);
            await closeInspector(ctx, pageId);
        }
    }),

    test("a Markdown resource from an MCP server loads no local files", async (ctx) => {
        const server = await startMarkdownServer();
        let pageId;
        try {
            pageId = await openInspector(ctx, server.url);
            await ctx.app.pages[pageId].editor.connect();
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.connectionStatus,
                (status) => status === "connected",
                { timeout: 20000 },
            );
            await ctx.app.window.screen.click('text="Resources"');
            await ctx.app.window.screen.click('[data-name="mcp-read-resource"]');
            const html = await ctx.waitFor(
                (activeContext) => activeContext.app.window.screen.evaluate(
                    "() => document.querySelector('[data-type=\"mcp-resource-content\"]')?.innerHTML ?? ''",
                ),
                (rendered) => rendered.includes("background</div>"),
            );
            ctx.expect(html.includes("file:")).toBe(false);
            ctx.expect(html.includes("persephone.invalid/share")).toBe(false);
            ctx.expect(html).toContain(`src="${HTTP_FIXTURE_URL}/image.png"`);
        } finally {
            await disconnectIfNeeded(ctx, pageId);
            await closeInspector(ctx, pageId);
            await server.close();
        }
    }),

    test("MCP Inspector reports a closed loopback endpoint error", async (ctx) => {
        await resetFixtureDirectory(ctx, "us-2071/closed-port");
        let pageId;
        try {
            pageId = await openInspector(ctx, "http://127.0.0.1:17899/mcp");
            const editor = ctx.app.pages[pageId].editor;
            await editor.connect();
            await ctx.waitFor(
                (activeContext) => activeContext.app.pages[pageId].editor.connectionStatus,
                (status) => status === "error",
                { timeout: 20000 },
            );
            ctx.expect((await editor.errorMessage).length > 0).toBe(true);
        } finally {
            await disconnectIfNeeded(ctx, pageId);
            await closeInspector(ctx, pageId);
        }
    }),

    test("two stdio servers with one command and different arguments are saved apart", async (ctx) => {
        const server = await writeStdioServer(ctx, "us-2486/identity");
        await withInspector(ctx, SELF_ENDPOINT, async (pageId, editor) => {
            for (const name of ["us2486-alpha", "us2486-beta"]) {
                await connectStdio(ctx, pageId, `${quoted(server)} ${name}`);
                await waitConnected(ctx, pageId);
                await editor.disconnect();
            }
            await ctx.waitFor(
                (active) => active.app.window.screen.evaluate(
                    "() => document.querySelector('[data-name=\"mcp-body\"]')?.textContent ?? ''"),
                // unfixed: the second save only renames the first entry, so "beta" is never listed
                (text) => text.includes("us2486-alpha") && text.includes("us2486-beta"),
            );
        });
    }),

    test("a stdio line that is not JSON is a warning, not a lost connection", async (ctx) => {
        const server = await writeStdioServer(ctx, "us-2486/noise");
        await withInspector(ctx, SELF_ENDPOINT, async (pageId, editor) => {
            await connectStdio(ctx, pageId, `${quoted(server)} noisy noise`);
            await ctx.waitFor(
                (active) => active.app.pages[pageId].editor.errorMessage,
                (message) => message.length > 0,
            );
            ctx.expect(await editor.connectionStatus).toBe("connected"); // unfixed: "error"
            await ctx.waitFor(
                (active) => active.app.pages[pageId].editor.tools,
                (tools) => tools?.some((tool) => tool.name === "one"),
            );
        });
    }),

    test("a paged tool list is read to its end", async (ctx) => {
        const server = await writeStdioServer(ctx, "us-2486/paged");
        await withInspector(ctx, SELF_ENDPOINT, async (pageId) => {
            await connectStdio(ctx, pageId, `${quoted(server)} pages paged`);
            await waitConnected(ctx, pageId);
            await ctx.waitFor(
                (active) => active.app.pages[pageId].editor.tools,
                // unfixed: only "first"
                (tools) => tools?.map((tool) => tool.name).join() === "first,second",
            );
            // The server declares tools only: its unanswered resource and prompt lists are not errors.
            ctx.expect(await ctx.app.pages[pageId].editor.errorMessage).toBe("");
        });
    }),

    test("quoted stdio arguments keep their spaces", async (ctx) => {
        const server = await writeStdioServer(ctx, "us-2486/with space");
        await withInspector(ctx, SELF_ENDPOINT, async (pageId, editor) => {
            // unfixed: the path is cut at the space, node exits, and the status is "error"
            await connectStdio(ctx, pageId, `"${server}" "two words"`);
            await waitConnected(ctx, pageId);
            ctx.expect(await editor.serverName).toBe("two words");
        });
    }),

    test("a dropped HTTP event stream is retried on the same connection", async (ctx) => {
        const server = await startDroppingServer();
        try {
            await withInspector(ctx, server.url, async (pageId, editor) => {
                await editor.connect();
                await ctx.waitFor(async () => server.seen.streams, (streams) => streams === 2, { timeout: 20000 });
                ctx.expect(await editor.connectionStatus).toBe("connected"); // unfixed: "error"
                ctx.expect(server.seen.initialize).toBe(1);
                ctx.expect(await editor.errorMessage).toContain("SSE stream");
            });
        } finally {
            await server.close();
        }
    }),

    test("inspector arguments are sent with their schema types", async (ctx) => {
        const integerOrNull = { anyOf: [{ type: "integer" }, { type: "null" }] };
        const inputSchema = {
            type: "object",
            properties: {
                count: integerOrNull,
                ratio: { type: ["number", "null"] },
                bad: { type: "integer" },
                big: { type: "integer" },
                level: { type: "integer", enum: [1, 2, 3] },
                size: { $ref: "#/$defs/size" },
                loop: { $ref: "#/$defs/loop" },
                tags: { anyOf: [{ type: "array" }, { type: "null" }] },
                when: { anyOf: [{ type: "integer" }, { type: "string" }] },
            },
            $defs: {
                size: { type: "integer" },
                loop: { anyOf: [{ $ref: "#/$defs/loop" }, { type: "null" }] },
            },
        };
        await withServer(ctx, { tools: {} }, {
            "tools/list": () => ({ tools: [{ name: "typed", inputSchema }] }),
            "tools/call": () => ({ content: [{ type: "text", text: "done" }] }),
        }, async (pageId, editor, server) => {
            const screen = ctx.app.window.screen;
            const field = (name) => `[data-name="mcp-arg-${name}"]`;
            await screen.click('text="Tools"');
            const values = { count: "12", ratio: "12", bad: "abc", big: "9007199254740993", size: "12", loop: "12", when: "12" };
            for (const [name, text] of Object.entries(values)) {
                await screen.type(`${field(name)} input, ${field(name)} [data-type="textarea"]`, text);
            }
            // A Monaco field: typed key by key, and Monaco's own auto-closing completes `["a"]`.
            await screen.click(`${field("tags")} .view-lines, ${field("tags")} [data-type="textarea"]`);
            for (const key of '["a"]') await screen.pressKey(key);
            await screen.click(`${field("level")} [data-type="select"]`);
            await screen.click('[role="option"]:has-text("2")');
            const shown = await screen.evaluate(`() => {
                const select = document.querySelector('${field("level")} [data-type="select"]');
                return {
                    type: document.querySelector('${field("count")} [data-part="type"]').textContent,
                    level: select.querySelector("input")?.value ?? select.textContent,
                };
            }`);
            await screen.click('[data-name="mcp-call-tool"]');
            const call = await ctx.waitFor(
                async () => server.requests.find((request) => request.method === "tools/call"),
                Boolean,
            );
            ctx.expect(call.params.arguments).toEqual({
                count: 12, ratio: 12, bad: "abc", big: "9007199254740993", level: 2, size: 12,
                loop: "12", tags: ["a"], when: "12",
            });
            ctx.expect(shown).toEqual({ type: "integer | null", level: "2" });
        });
    }),

    test("a structured-only or audio tool result is shown", async (ctx) => {
        const tool = (name) => ({ name, inputSchema: { type: "object" } });
        await withServer(ctx, { tools: {} }, {
            "tools/list": () => ({ tools: [tool("structured-only"), tool("audio-clip")] }),
            "tools/call": (params) => params.name === "structured-only"
                ? { content: [], structuredContent: { answer: 42 } }
                : { content: [{ type: "audio", data: "AAAA", mimeType: "audio/wav" }] },
        }, async (pageId) => {
            await ctx.app.window.screen.click('text="Tools"');
            const callTool = async (name) => {
                await ctx.app.window.screen.click(`text="${name}"`, { nth: 0 }); // the sidebar row
                await ctx.app.window.screen.click('[data-name="mcp-call-tool"]');
                return ctx.waitFor(
                    (active) => active.app.pages[pageId].editor.toolResult,
                    (result) => !!result,
                );
            };
            const structured = await callTool("structured-only");
            ctx.expect(structured.content.map((item) => item.type)).toEqual(["text"]);
            ctx.expect(JSON.parse(structured.content[0].text)).toEqual({ answer: 42 });
            const audio = await callTool("audio-clip");
            ctx.expect(JSON.parse(audio.content[0].text)).toEqual({ type: "audio", mimeType: "audio/wav", base64Length: 4 });
        });
    }),

    test("resource template values are encoded and query expressions expanded", async (ctx) => {
        await withServer(ctx, { resources: {} }, {
            "resources/list": () => ({ resources: [] }),
            "resources/templates/list": () => ({ resourceTemplates: [
                { uriTemplate: "test://files/{name}", name: "files-template" },
                { uriTemplate: "test://search{?q}", name: "search-template" },
            ] }),
            "resources/read": (params) => ({ contents: [{ uri: params.uri, text: "read" }] }),
        }, async (pageId, editor, server) => {
            await ctx.app.window.screen.click('text="Resources"');
            const reads = () => server.requests.filter((request) => request.method === "resources/read");
            for (const [index, [template, text]] of [["files-template", "a b/c"], ["search-template", "x&y"]].entries()) {
                await ctx.app.window.screen.click(`text="${template}"`);
                await ctx.app.window.screen.type('[data-name="mcp-resources-panel"] [data-type="textarea"]', text);
                await ctx.app.window.screen.click('[data-name="mcp-read-resource"]');
                await ctx.waitFor(async () => reads().length, (count) => count === index + 1);
            }
            ctx.expect(reads().map((request) => request.params.uri))
                .toEqual(["test://files/a%20b%2Fc", "test://search?q=x%26y"]);
        });
    }),

    test("a failed resource list is shown as an error", async (ctx) => {
        await withServer(ctx, { resources: {} }, {
            "resources/list": () => ({ error: { code: -32603, message: "boom" } }),
        }, async (pageId) => {
            const message = await ctx.waitFor(
                (active) => active.app.pages[pageId].editor.errorMessage,
                (text) => text.length > 0,
                { timeout: 5000 },
            );
            ctx.expect(message).toContain("boom");
            ctx.expect(message.includes("templates")).toBe(false);
        });
    }),

    test("a locked saved-connections file is reported and the connection works", async (ctx) => {
        const file = path.join(dataPath(ctx), "mcp-connections.json");
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "[]", { flag: "wx" }).catch((error) => { if (error.code !== "EEXIST") throw error; });
        await ctx.restartApp();
        const release = await lockFile(file, "None");
        try {
            await withServer(ctx, { tools: {} }, { "tools/list": () => ({ tools: [] }) }, async (pageId, editor) => {
                await waitForAlert(ctx, "mcp-connections.json");
                ctx.expect(await editor.connectionStatus).toBe("connected");
            });
        } finally {
            await release();
            await ctx.app.ui.alerts.closeAll();
        }
    }, { requires: ["launch", "windows"] }),

    test("a failed save of the saved connections is reported", async (ctx) => {
        const file = path.join(dataPath(ctx), "mcp-connections.json");
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "[]", { flag: "wx" }).catch((error) => { if (error.code !== "EEXIST") throw error; });
        const release = await lockFile(file, "Read");
        try {
            await withServer(ctx, { tools: {} }, { "tools/list": () => ({ tools: [] }) }, async () => {
                await waitForAlert(ctx, "Could not save");
            });
        } finally {
            await release();
            await ctx.app.ui.alerts.closeAll();
        }
    }, { requires: ["windows"] }),
];
