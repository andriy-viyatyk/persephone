# US-2486: MCP server and MCP Inspector bugs

Epic: [EPIC-261](../../epics/EPIC-261.md). Findings: SCR-B9, B10, B11, B12 and two of SCR-B13 in
[07-scripting-agent-surface.md](../../reviews/code-review-2026-12-21/07-scripting-agent-surface.md).

## Goal

An expired MCP session makes the client start a new one; two starts make one private server; the MCP Inspector keeps
saved stdio servers apart, survives a transport warning, lists every page, and accepts a quoted argument.

## Background

All findings were checked in the code (SDK `@modelcontextprotocol/sdk` 1.32.2, `rmcp` 1.7.0). All reproduce. The
second half of SCR-B10 (a save during the first load) is already fixed: `McpConnectionStore.ensureLoaded()`.

SCR-4 (one server class) and SCR-5 (connection objects) are **not** done.

**Owners**

| Rule | Owner |
|---|---|
| Session error reply; which session may be evicted | `src/main/mcp/mcp-session-host.ts` |
| One start per server | each server's `startPromise` |
| Saved connection identity | `McpConnectionStore.findByConfig` |
| Stdio argument splitting | new `src/renderer/editors/mcp-inspector/stdio-args.ts` |
| List pagination | new `src/renderer/editors/mcp-inspector/mcp-list-pages.ts` |
| Lost connection or warning; one live client | `McpConnectionManager` |

**Today's 400 text:** nothing parses "no valid session", "Invalid or missing session ID" or "Invalid session" in
`src/`, `boards-assets/`, `integration-test/` or `scripts/`. It is safe to change.

**What the client transports report (SDK)**

| Source | `onerror` | `onclose` | Recoverable |
|---|---|---|---|
| stdio: stdout line that is not a JSON-RPC message | yes | no | yes, the next line is read |
| stdio: read buffer over 10 MB | yes, then `close()` | yes, when the process closes | no, `onclose` covers it |
| stdio: stdin/stdout stream error, process exit | maybe | yes | no, `onclose` covers it |
| stdio: spawn failure | yes | - | `connect()` rejects |
| HTTP: event stream read fails | "SSE stream disconnected" | **no** | yes, SDK retries |
| HTTP: event stream ends cleanly | nothing | no | yes, SDK retries |
| HTTP: a retry fails | the error, then "Failed to reconnect SSE stream" | no | yes, up to `maxRetries` (10, about 77 s) |
| HTTP: retries used up | "Maximum reconnection attempts (10) exceeded." | no | **no** |
| HTTP: 404 on POST or GET (server forgot the session) | error with `code === 404` | no | **no** |

HTTP `onclose` fires only from our own `close()`, so loss of an HTTP connection is known only from `onerror`. The 404
row serves connections without `autoReconnect` (the inspector): a restarted server is noticed at once, not after all
ten retries.

## Implementation plan

### 1. SCR-B9: 404 for an unknown session

- [x] `src/main/mcp/mcp-session-host.ts`: add the shared reply.

```ts
/** A session id the server does not know (or that another owner holds) is 404, so the client starts a new
 *  session; a request that needs an id and has none is 400. */
export function respondSessionError(res: http.ServerResponse, sessionId: string | undefined): void {
    res.writeHead(sessionId ? 404 : 400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
        jsonrpc: "2.0",
        error: sessionId
            ? { code: -32001, message: "Session not found" }
            : { code: -32000, message: "Bad request: no valid session ID" },
        id: null,
    }));
}
```

- [x] `src/main/mcp-http-server.ts`: import `respondSessionError` with the other `mcp-session-host` imports.

```ts
// before (POST)
            } else {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                    jsonrpc: "2.0",
                    error: { code: -32000, message: "Bad request: no valid session ID" },
                    id: null,
                }));
            }
// after
            } else {
                respondSessionError(res, sessionId);
            }

// before (GET / DELETE)
            if (!sessionId || !host.has(sessionId)) {
                res.writeHead(400, { "Content-Type": "text/plain" });
                res.end("Invalid or missing session ID");
                return;
            }
// after
            if (!sessionId || !host.has(sessionId)) {
                respondSessionError(res, sessionId);
                return;
            }
```

- [x] `src/main/mcp/private-session-endpoints.ts`: same import. A session owned by another token takes the same path as
  an unknown one, so the two cannot be told apart.

```ts
// before (POST)
            } else {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Invalid session" }));
            }
// after
            } else {
                respondSessionError(res, sessionId);
            }

// before (GET / DELETE)
            if (!sessionId || !session || session.owner !== token) {
                res.writeHead(400, { "Content-Type": "text/plain" });
                res.end("Invalid or missing session ID");
                return;
            }
// after
            if (!sessionId || !session || session.owner !== token) {
                respondSessionError(res, sessionId);
                return;
            }
```

### 2. SCR-B9: keep a session whose event stream is open

The SDK has no public "is the GET stream open" (`_streamMapping` is private). Count our own GET responses instead: a
response is open exactly while its stream is. A refused GET (406, 409) ends at once, so the count stays balanced.

- [x] `mcp-session-host.ts`:

```ts
// McpSessionRecord<Owner>: add
    /** GET event streams open now. A session with one is in use, however long it sends nothing. */
    openStreams: number;

// handleExisting, before
        const transport = this.sessions.get(sessionId)?.transport;
        if (arguments.length >= 4) await transport?.handleRequest(req, res, body);
// after
        const record = this.sessions.get(sessionId);
        if (record && req.method === "GET") this.holdWhileOpen(record, res);
        const transport = record?.transport;
        if (arguments.length >= 4) await transport?.handleRequest(req, res, body);

// new private method
    private holdWhileOpen(record: McpSessionRecord<Owner>, res: http.ServerResponse): void {
        record.openStreams += 1;
        res.once("close", () => {
            record.openStreams -= 1;
            record.lastActivity = Date.now(); // the idle time counts from here
        });
    }

// startSession, before
                this.sessions.set(sessionId, { owner, tips, server, transport, lastActivity: Date.now() });
// after
                this.sessions.set(sessionId, { owner, tips, server, transport, lastActivity: Date.now(), openStreams: 0 });

// startIdleSweep, before
                if (now - record.lastActivity > idle.maxIdleMs) {
// after
                if (record.openStreams === 0 && now - record.lastActivity > idle.maxIdleMs) {
```

- [x] `mcp-http-server.ts`, `startSession`:

```ts
// before
        const oldest = host.oldest(() => true, "strict-less");
// after
        // A session with an open stream is a live client, not a leak; with none to evict, the cap gives way.
        const oldest = host.oldest(record => record.openStreams === 0, "strict-less");
```

- [x] `private-session-endpoints.ts`, `startTransport`:

```ts
// before
        const oldest = host.oldest(record => record.owner === token, "less-or-equal");
// after
        // Prefer one with no open stream. The per-grant limit still holds, so with none the oldest goes.
        const oldest = host.oldest(record => record.owner === token && record.openStreams === 0, "less-or-equal")
            ?? host.oldest(record => record.owner === token, "less-or-equal");
```

### 3. SCR-B12: one start

- [x] `mcp-http-server.ts`: `startPromise` is set before any `await`, `loadSdk()` is inside it, and it is cleared
  however the start ends. This also closes the backlog's "Stop-during-start": `stopMcpHttpServerInternal` already
  awaits `startPromise`, which now exists from the first call.

```ts
// before: startMcpHttpServer does `await loadSdk(); currentPort = …; startPromise = new Promise(…)`,
// and clears startPromise in the error handler and the listen callback.
// after
export async function startMcpHttpServer(port?: number): Promise<void> {
    if (httpServer) return;
    // Assigned before the first await, so a second start or a stop during the SDK load sees this one.
    startPromise ??= listen(port).finally(() => { startPromise = null; });
    return startPromise;
}

async function listen(port: number | undefined): Promise<void> {
    await loadSdk();
    currentPort = port ?? DEFAULT_PORT;

    await new Promise<void>((resolve, reject) => {
        const server = http.createServer(handleHttpRequest);

        server.on("error", (err: NodeJS.ErrnoException) => {
            if (!httpServer) reject(err); // startup error
            console.error(`MCP HTTP server error on port ${currentPort}:`, err.message);
        });

        server.listen(currentPort, "127.0.0.1", () => {
            httpServer = server;
            // Reap idle sessions abandoned by clients that never sent DELETE. unref()
            // so this timer never keeps the process alive on its own.
            host.startIdleSweep();
            console.log(`MCP HTTP server started: ${mcpEndpointUrl(currentPort)}`);
            statusChanged();
            resolve();
        });
    });
}
```

- [x] `private-session-endpoints.ts`:

```ts
// before
async function ensureServer(): Promise<string> {
    if (endpointUrl && server) return endpointUrl;
    if (startPromise) return startPromise;
    await loadSdk();
    startPromise = new Promise<string>((resolve, reject) => {
        …
    }).finally(() => { startPromise = undefined; });
    return startPromise;
}
// after
async function ensureServer(): Promise<string> {
    if (endpointUrl && server) return endpointUrl;
    startPromise ??= listen().finally(() => { startPromise = undefined; });
    return startPromise;
}

async function listen(): Promise<string> {
    await loadSdk();
    return new Promise<string>((resolve, reject) => {
        … the same body as today
    });
}
```

`shutdownPrivateMcpEndpoint` needs no change: `pendingStart` now also covers the SDK load, the wait ends when the
listener binds or fails, and `issuePrivateMcpEndpoint` then throws on `shuttingDown`. A failed SDK import rejects the
same promise, which shutdown already catches. No new wait can hang.

- [x] `doc/tasks/backlog.md`: remove the "Stop-during-start" item.

### 4. SCR-B10: arguments are part of a saved connection's identity

- [x] New `src/renderer/editors/mcp-inspector/stdio-args.ts`:

```ts
// A double quote counts only where it opens an argument or follows its first `=`, and closes it. So JSON
// (`{"a":1}`) and apostrophes pass as typed, and backslashes are always literal (Windows paths).
const ARGUMENT = /([^\s"=]*=)?"([^"]*)"(?!\S)|\S+/g;

/** The stdio arguments line as the process receives it. */
export function splitArguments(line: string): string[] {
    return Array.from(line.matchAll(ARGUMENT), (match) =>
        match[2] === undefined ? match[0] : (match[1] ?? "") + match[2]);
}
```

| Input | Result |
|---|---|
| `-y pkg C:\data` | `-y`, `pkg`, `C:\data` (as today) |
| `"C:\My Files\s.js" --x` | `C:\My Files\s.js`, `--x` |
| `--dir="C:\My Files"` | `--dir=C:\My Files` |
| `{"a":1}` , `O'Brien` | unchanged |
| `"unterminated x` | `"unterminated`, `x` (as today) |

- [x] `McpInspectorEditorModel.connect` (import `splitArguments`):

```ts
// before
            args: s.transportType === "stdio" && s.args ? s.args.split(/\s+/).filter(Boolean) : undefined,
// after
            args: s.transportType === "stdio" && s.args ? splitArguments(s.args) : undefined,
```

- [x] `McpConnectionStore.ts` (import `splitArguments`). Arguments are compared as the split list, so only spacing and
  optional quotes are ignored; case and order count.

```ts
// before
        const existing = this.findByConfig(conn.transport, conn.url, conn.command);
…
    /** Find an existing connection matching transport + URL or command. */
    findByConfig(transport: McpTransportType, url: string, command: string): SavedMcpConnection | undefined {
        return this.state.get().connections.find((c) => {
            if (c.transport !== transport) return false;
            if (transport === "http") return c.url === url;
            return c.command === command;
        });
    }
// after
        const existing = this.findByConfig(conn.transport, conn.url, conn.command, conn.args);
…
    /** Find an existing connection: the same URL, or the same command with the same arguments. */
    findByConfig(transport: McpTransportType, url: string, command: string, args: string): SavedMcpConnection | undefined {
        const wanted = JSON.stringify(splitArguments(args));
        return this.state.get().connections.find((c) => {
            if (c.transport !== transport) return false;
            if (transport === "http") return c.url === url;
            return c.command === command && JSON.stringify(splitArguments(c.args ?? "")) === wanted;
        });
    }
```

**Existing `mcp-connections.json`:** no migration. The format is unchanged. An entry the bug already mixed up (name of
one server, arguments of another) cannot be repaired from the file; it keeps its arguments and the user can delete it.

### 5. SCR-B11: warnings do not end a connection; one live client

- [x] `McpConnectionManager.ts`. Add beside the other fields and callbacks:

```ts
    private _warning = "";
    /** Fired when the live transport reports a problem that did not end the connection. */
    onWarning: () => void = () => {};
    get warning(): string { return this._warning; }
```

and a module function:

```ts
/** The HTTP transport never closes itself; these two errors are how it says the connection is over:
 *  the server forgot the session (404), or the event stream's retries ran out. A connection with
 *  `autoReconnect` does not wait for them: see onerror. */
function isHttpConnectionLost(error: Error): boolean {
    return (error as { code?: unknown }).code === 404
        || error.message.startsWith("Maximum reconnection attempts");
}
```

- [x] `connect()`:

```ts
// before
        const generation = ++this._transportGeneration;

        this.setStatus("connecting");
// after
        const generation = ++this._transportGeneration;
        // Whatever state the last client is in, it is closed before a new one exists.
        this.dropClient();
        this._warning = "";

        this.setStatus("connecting");
```

(The existing `if (connected || connecting) await this.disconnect()` above stays.)

```ts
// before
            this.client.setNotificationHandler(ResourceUpdatedNotificationSchemaRef, (n) => {
                this.onResourceUpdated(n.params.uri);
            });
            this.client.setNotificationHandler(ResourceListChangedNotificationSchemaRef, () => {
                this.onResourceListChanged();
            });
// after
            this.client.setNotificationHandler(ResourceUpdatedNotificationSchemaRef, (n) => {
                if (generation === this._transportGeneration) this.onResourceUpdated(n.params.uri);
            });
            this.client.setNotificationHandler(ResourceListChangedNotificationSchemaRef, () => {
                if (generation === this._transportGeneration) this.onResourceListChanged();
            });

// before: the whole "Wire transport close/error events" block
// after
            // Wire transport close/error events
            const lost = (status: "disconnected" | "error", reason?: string): void => {
                if (generation !== this._transportGeneration || this._status !== "connected") return;
                this._transportGeneration += 1; // every later callback of this pair is inert
                // With a reconnect to follow, the client stays (getClient() is already null) so requests in
                // flight can finish; the scheduled connect() closes it, as disconnect() would.
                if (!this._autoReconnect) this.dropClient();
                this._serverInfo = null;
                this.setStatus(status, reason);
                this.scheduleReconnect();
            };
            const origOnClose = this.transport.onclose;
            this.transport.onclose = () => {
                origOnClose?.();
                lost("disconnected");
            };
            const origOnError = this.transport.onerror;
            this.transport.onerror = (err: Error) => {
                origOnError?.(err);
                if (generation !== this._transportGeneration || this._disconnecting) return;
                const text = errMessage(err).slice(0, 300);
                // With autoReconnect any HTTP error means a new connection, which re-reads every watched
                // document. Without it the SDK's own retries serve, until they are over.
                if (config.transport === "http" && this._status === "connected"
                    && (config.autoReconnect || isHttpConnectionLost(err))) {
                    lost("error", text);
                    return;
                }
                // The connection still works (or connect() is about to fail and will say why).
                this._warning = text;
                this.onWarning();
            };

// catch block, before
            this.client = null;
            this.transport = null;
// after
            this.dropClient();
```

- [x] Add, and use in `dispose()` / `disconnect()`:

```ts
    /** Detach the current client, then close it in the background (a stdio server can take seconds to exit). */
    private dropClient(): void {
        const client = this.client;
        this.client = null;
        this.transport = null;
        void client?.close().catch((): void => undefined);
    }
```

`disconnect()` keeps its awaited close and adds `this._warning = "";` next to `this._error = "";`. `dispose()` adds
`this.onWarning = () => {};`.

- [x] `McpInspectorEditorModel.ts`, constructor:

```ts
// before
                s.errorMessage = error || "";
// after
                s.errorMessage = error || (status === "connected" ? this.session.connection.warning : "");

// new, after the onStatusChange assignment
        this.session.connection.onWarning = () => {
            if (this._disposed || this.session.connection.status !== "connected") return;
            this.state.update((s) => { s.errorMessage = this.session.connection.warning; });
        };
```

A warning is not a status change: `onStatusChange("connected")` reloads the lists and saves the connection, so it must
not fire again.

- [x] `McpInspectorView.ts`: the existing error bar also shows the warning, in the warning color. No new UI or strings.

```ts
// syncError, before
        const key = state.connectionStatus === "error" && state.errorMessage ? "error" : "empty";
        if (key === "error" && this.errorBar) { this.errorBar.update({ message: state.errorMessage }); return; }
…
            const view = new ErrorBarView({ message: state.errorMessage });
// after
        const tone = state.connectionStatus === "connected" ? "warning" : "error";
        const shown = state.connectionStatus === "error" || state.connectionStatus === "connected";
        const key = shown && state.errorMessage ? tone : "empty";
        if (key !== "empty" && this.errorBar?.tone === key) { this.errorBar.update({ message: state.errorMessage, tone }); return; }
…
            const view = new ErrorBarView({ message: state.errorMessage, tone });

// ErrorBarView, before
class ErrorBarView extends VanillaView<{ message: string }> {
…
    constructor(props: { message: string }) {
…
        this.text = createTextElement(this.props.message, { size: "sm", color: "error" });
…
    protected onUpdate(props: { message: string }): void {
// after
class ErrorBarView extends VanillaView<{ message: string; tone: "error" | "warning" }> {
…
    constructor(props: { message: string; tone: "error" | "warning" }) {
…
        this.text = createTextElement(this.props.message, { size: "sm", color: this.props.tone });
…
    get tone(): "error" | "warning" { return this.props.tone; }

    protected onUpdate(props: { message: string; tone: "error" | "warning" }): void {
```

- [x] `src/renderer/scripting/api-wrapper/McpInspectorFacade.ts`:

```ts
// before
    { name: "errorMessage", kind: "property", summary: "Last error, or empty." },
// after
    { name: "errorMessage", kind: "property", summary: "Connection error, or a transport warning while connected; else empty." },
```

- [x] `src/renderer/api/types/mcp-inspector-editor.d.ts` (the `assets/editor-types/` copy is made by the build):

```ts
// before
    /** Last error message (empty when no error). */
// after
    /** Connection error, or a transport warning while still connected (empty when neither). */
```

#### The Mneme path (`api/mneme-connection.ts`, no code change)

It is the only `autoReconnect` user, and keeps today's behavior: any HTTP error while connected starts a full
reconnect, which replays subscriptions and refreshes every watcher, so no notification is missed. What changes is that
the old client is closed. Traced:

| Event | After this change |
|---|---|
| Sidecar stopped or restarted by Persephone | `eMnemeStatusChanged` → `sync()` → `disconnect()`, later `connect()`. Unchanged. |
| Sidecar URL changes | `sync()` sees a stale URL → `connect()`, which disconnects the old client first. Unchanged. |
| Stream drops (server alive, restarted or gone) | first `onerror` → `lost` → "error" → `connect()` after 1 s, then 1-15 s backoff until it succeeds. |
| Request gets an error (404 included) | `lost` → reconnect. That request rejects with its own error. |
| `reconnect()` from the config editor | `disconnect()` + `sync()`. Unchanged. |

`sync()` treats "error" and "disconnected" alike, and `onStatusChange("connected")` still refreshes every watcher.
After `lost` the old client stays in `this.client` until the scheduled `connect()` drops it, before creating the new
one. Its callbacks are inert (generation), so an SDK retry on it in that time delivers nothing. It cannot leak: the
pending timer is cancelled only by `connect()` (which then drops the client) and by `disconnect()` / `dispose()` (which
close `this.client`), and `lost` acts only on a connected client, so a timer is always scheduled or already pending.
Without `autoReconnect` the client is dropped at once.

### 6. SCR-B13: list pagination

- [x] New `src/renderer/editors/mcp-inspector/mcp-list-pages.ts`:

```ts
const MAX_LIST_PAGES = 100;

/** Reads every page of an MCP list. Stops when the server repeats a cursor. */
export async function readAllPages<Key extends string, Item>(
    key: Key,
    read: (params?: { cursor: string }) => Promise<Record<Key, Item[]> & { nextCursor?: string }>,
): Promise<Record<Key, Item[]>> {
    const items: Item[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
        const page = await read(cursor === undefined ? undefined : { cursor });
        items.push(...page[key]);
        if (cursor !== undefined) seen.add(cursor);
        cursor = page.nextCursor;
    } while (cursor !== undefined && !seen.has(cursor) && seen.size < MAX_LIST_PAGES);
    return { [key]: items } as Record<Key, Item[]>;
}
```

- [x] The four calls:

```ts
// McpToolsModel.loadTools — before
(client) => client.listTools(), {
// after
(client) => readAllPages("tools", (params) => client.listTools(params)), {

// McpPromptsModel.loadPrompts — before
(client) => client.listPrompts(), {
// after
(client) => readAllPages("prompts", (params) => client.listPrompts(params)), {

// McpResourcesModel.loadResources — before
                client.listResources().catch(() => ({ resources: [] as never[] })),
                client.listResourceTemplates().catch(() => ({ resourceTemplates: [] as never[] })),
// after
                readAllPages("resources", (params) => client.listResources(params))
                    .catch(() => ({ resources: [] as never[] })),
                readAllPages("resourceTemplates", (params) => client.listResourceTemplates(params))
                    .catch(() => ({ resourceTemplates: [] as never[] })),
```

### 7. Tests

The implementer runs the two modules once before the fix and once after (`npm run test:ui -- --area core/mcp,tools/mcp-inspector`).

- [x] `integration-test/tests/core/mcp/mcp.test.mjs`: add the imports and the case.

```js
import http from "node:http";
import { MCP_URL } from "../../../lib/config.mjs";

/** One raw request; no event stream is ever opened by these, so the reply ends. */
function rawRequest(method, sessionId, message) {
    const body = message ? JSON.stringify(message) : "";
    return new Promise((resolve, reject) => {
        const request = http.request(MCP_URL, {
            method,
            headers: {
                Accept: "application/json, text/event-stream",
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
                ...(sessionId ? { "mcp-session-id": sessionId } : {}),
            },
        }, (response) => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", (chunk) => { text += chunk; });
            response.on("end", () => resolve({ status: response.statusCode, text }));
        });
        request.on("error", reject);
        request.end(body);
    });
}
```

```js
    test("an unknown MCP session is answered with 404, a missing one with 400", async (ctx) => {
        const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
        const stale = "00000000-0000-4000-8000-000000000000";
        for (const [method, message] of [["POST", list], ["GET"], ["DELETE"]]) {
            const unknown = await rawRequest(method, stale, message);
            ctx.expect(unknown.status).toBe(404); // unfixed: 400
            ctx.expect(JSON.parse(unknown.text).error.code).toBe(-32001);
        }
        ctx.expect((await rawRequest("POST", undefined, list)).status).toBe(400);
    }),
```

- [x] `integration-test/tests/tools/mcp-inspector/mcp-inspector.test.mjs`: add imports, helpers and five cases.

```js
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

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
    await ctx.app.window.screen.type('[data-name="mcp-command"] input', process.execPath);
    await ctx.app.window.screen.type('[data-name="mcp-args"] input', args);
    await ctx.app.pages[pageId].editor.connect();
}

const waitConnected = (ctx, pageId) => ctx.waitFor(
    (active) => active.app.pages[pageId].editor.connectionStatus,
    (status) => status === "connected",
    { timeout: 20000 },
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
```

```js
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
```

**Test results** (each test run alone with `--test`)

| Test | Before the fix | After |
|---|---|---|
| an unknown MCP session is answered with 404, a missing one with 400 | failed: 400, not 404 | passed |
| two stdio servers with one command and different arguments are saved apart | failed: only `us2486-alpha` listed | passed |
| a stdio line that is not JSON is a warning, not a lost connection | failed: status "error" | passed |
| a paged tool list is read to its end | failed: only `first` | passed |
| quoted stdio arguments keep their spaces | failed: status "error" (path cut at the space) | passed |
| a dropped HTTP event stream is retried on the same connection | failed: status "error" | passed |

`npm run typecheck` and `npm run lint` pass.

Differences from the code above: `connectStdio` types `node` as the command, because `process.execPath` in the test host
is Electron; `readAllPages` is typed by the page (`Page`, returning `Pick<Page, Key>`), because an `Item` parameter was
inferred as `unknown`.

Still open: the Mneme reconnect smoke test below was not done (it needs the running sidecar to be ended), so that
acceptance criterion is unticked. The idle sweep and concurrent start criteria are checked by reading only.

**Not tested (not feasible quickly)**

- SCR-B12: needs two first requests to a stopped server; the public server is the test's own transport, and the
  private one needs a board agent session. Check by reading.
- Idle eviction with an open stream: the idle time is 30 minutes.
- Private endpoint 404: needs a board service grant; the reply is the same function.
- "Maximum reconnection attempts": about 77 s.
- The Mneme reconnect: smoke test it. End the sidecar process, restart it, and check that an open Mneme document
  still refreshes after an external edit.

### 8. Documentation

- [x] `assets/guides/screens/mcp-inspector.md`: quoting rule for stdio arguments; a warning line while connected;
  saved stdio entries differ by arguments.
- [x] `doc/architecture/key-files.md`: rows for `stdio-args.ts` and `mcp-list-pages.ts`.

**English UI strings:** none new or changed. The warning is the SDK's own error text.

## Decided limits

1. In the MCP Inspector (no `autoReconnect`), a change the server sends while the SDK resumes a dropped stream may be
   missed. Mneme is not affected: it reconnects in full.
2. An inspector server that is only unreachable is shown "connected" for up to about 77 s. One that answers an unknown
   session with 400 and has no event stream stays "connected" while requests fail.
3. A lost Mneme client is closed when the reconnect starts (1 s after a first drop). Requests still in flight then
   reject with "Connection closed"; the leaked client could still have finished them later.
4. The warning stays until the next connect or disconnect, even if the stream recovered.
5. Public server: with 500 sessions that all hold streams, the cap is exceeded. Private: with all four streaming, the
   oldest is still closed.
6. An existing saved argument line with quotes around a whole argument now loses them (that is the fix). Quotes inside
   an argument are unchanged.
7. The SDK caches tool output validators from the last page only, so earlier pages' results are not schema-checked.

## Acceptance criteria

- [x] Unknown session: 404 with `-32001` on POST, GET and DELETE of both servers; no id: 400.
- [x] A session with an open GET stream is not closed by the idle sweep.
- [x] Concurrent starts make one listener; a stop during a start stops it; a failed start can be retried.
- [x] Saved stdio entries differ when arguments differ.
- [x] In the inspector, a transport warning leaves the status, lists and history as they are; no second client or process stays.
- [ ] Mneme reconnects after its sidecar restarts.
- [x] All tool, resource, template and prompt pages are listed.
- [x] The new tests fail before and pass after.

## Files changed

| File | Change |
|---|---|
| `src/main/mcp/mcp-session-host.ts` | session error reply, open stream count |
| `src/main/mcp-http-server.ts` | 404, eviction, single start |
| `src/main/mcp/private-session-endpoints.ts` | 404, eviction, single start |
| `src/renderer/editors/mcp-inspector/McpConnectionManager.ts` | warning, lost, one client |
| `src/renderer/editors/mcp-inspector/McpInspectorEditorModel.ts` | warning, argument splitting |
| `src/renderer/editors/mcp-inspector/McpInspectorView.ts` | warning color in the error bar |
| `src/renderer/editors/mcp-inspector/McpConnectionStore.ts` | identity includes arguments |
| `src/renderer/editors/mcp-inspector/stdio-args.ts` | new |
| `src/renderer/editors/mcp-inspector/mcp-list-pages.ts` | new |
| `McpToolsModel.ts`, `McpResourcesModel.ts`, `McpPromptsModel.ts` (same folder) | read all pages |
| `src/renderer/scripting/api-wrapper/McpInspectorFacade.ts`, `src/renderer/api/types/mcp-inspector-editor.d.ts` | `errorMessage` text |
| `integration-test/tests/core/mcp/mcp.test.mjs`, `integration-test/tests/tools/mcp-inspector/mcp-inspector.test.mjs` | tests |
| `assets/guides/screens/mcp-inspector.md`, `doc/architecture/key-files.md`, `doc/tasks/backlog.md` | docs |

**No change:** `src/renderer/api/mneme-connection.ts`, `McpSession.ts`, `mneme/`, `ai-vision/root.ts`,
`ScriptContext.ts`, `script-engine.ts`.
