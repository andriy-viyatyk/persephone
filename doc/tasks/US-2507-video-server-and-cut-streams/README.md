# US-2507: Video server lifetime and cut-off responses

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings: MAIN-B12, MAIN-B14, MAIN-B15
([01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md)), CORE-B12
([04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md)). Status: implemented, not reviewed.

## Goal

The local video server starts once, keeps a session exactly as long as its page or window document lives, and ends the
request to the source when the player drops its own. A compressed `app.fetch` / `HttpProvider` response that is cut off
fails instead of waiting for ever.

## Differences from the epic design

The design holds. It needs these additions.

1. **`deleteSessionsByPage` is scoped to the sending window.** A moved page keeps its id. `PageTransfer.withdraw` can run
   `detachPage` in the source after the target created its session (a reloaded source that still shows a page the target
   has), and today that delete removes the target's session. One condition in the server fixes it.
2. **The first port of a start wins.** A call that arrives while a start runs, or after the server listens, does not
   restart it on another port (today's behavior for a listening server). A failed start leaves nothing, so the next call
   uses its own port.
3. **The HTTP source needs a HEAD branch.** The proxy ignores `req.method` and pipes the whole source into a response
   that drops every byte, and sends the headers only when the source ends.
4. **`node-fetch` must not decompress a bodyless response.** `pipeline` errors on an empty gzip, br or deflate input, so
   the decompressor is created only when the response has a body.
5. **One limit stays:** zstd does not report a truncated input that ends cleanly. See Concerns.

## Background

All four findings exist at the current code.

### Video server (`src/main/video-stream-server.ts`)

- `ensureServerRunning` (l.149-171) sets `httpServer` and starts a 5 minute interval before `listen` answers. A second call
  during the start creates a second server; its `listen` fails with "address in use", `httpServer` then points at a server
  that never listens, the listening one is lost, and each call leaks an interval.
- `lastAccessed` changes only when a request starts, and only pipe sessions count active requests (l.157-163, l.204).
- `handleHttpRequest` uses `sourceResponse.pipe(res)` (l.589): a closed `res` pauses the source and leaves it open.
  `makeHttpRequest` (l.594-641) has no way to be cancelled.
- The file path already uses `pipeline`. The pipe path already aborts through `activePipeRequests`.

### Who creates and deletes sessions

- The only caller of `createSession` is `createVideoStreamSession` in `src/ipc/main/media-handlers.ts`, which passes
  `event.sender`. No main-process code, board bridge or script creates a session. The only renderer caller is
  `VideoStreamSession.start` (`src/renderer/editors/video/VideoStreamSession.ts`). So **every session has an owner window
  document**, and `owner` becomes a required parameter.
- Deletes: `VideoStreamSession.deleteActiveSession` (by session id, on a new source and on editor dispose; a create that
  answers late is deleted through `sourceRequestId`), and `PagesModel.detachPage` (by page id).
- **Page move** (`PageTransfer.giveUp` -> `discard`): the source calls `detachPage` and disposes the editors before it
  answers `movePageOut`, and main calls `movePageIn` only after that answer. The target then creates its own session.
- **Reload and window close:** nothing disposes the editors, so today the sessions stay until the idle timer. A reloaded
  window creates new sessions when its pages are restored.
- **External player (VLC):** `VideoEditor.openInVlc` hands over the streaming URL. The URL lives as long as the session,
  so as long as the page is open in a living window document. Hiding the window to the tray keeps the document.
- `pageId` can be `undefined` in the config; such a session is ended by the session id delete or by the window document.

### `node-fetch` (`src/renderer/api/node-fetch.ts`)

`res.pipe(decompressor)` (l.257-270) does not forward the destruction of `res`, and only the decompressor has an `error`
listener. Reproduced on a loopback server: a cut gzip or zstd response with `Content-Length` or chunked framing hangs with
`pipe` and fails with `ECONNRESET` "aborted" with `pipeline`. An uncompressed cut response already fails with that same
error. Complete responses behave the same with `pipe` and `pipeline`, including bytes after the compressed stream.

Callers that get the fix with no change: `app.fetch` (`api/app.ts`), `HttpProvider`, `editors/board/board-fetch.ts`
(`persephone.fetch`, the REST Client), `editors/video/NodeFetchHlsLoader.ts`.

What they show for a cut compressed response after the fix:

| Reader | Result |
|--------|--------|
| `res.text()`, `res.json()`, `res.arrayBuffer()` | rejects (seen in the running app: "Failed to fetch") |
| `res.body.getReader().read()` | the pending or next read rejects with the same error; chunks already read stay |
| HTTP page (`HttpProvider`) | the pipe status leaves "Receiving data" and shows "Download failed" with detail "aborted"; no content is loaded |
| `persephone.fetch` | `fetch.error` with the message |

## Implementation plan

Owners: session lifetime, server start and the upstream request are in `video-stream-server.ts`; window loss comes from
`onWebContentsGone` (`src/main/webcontents-lifetime.ts`); the single start reuses `coalescePendingCall`
(`src/main/coalesce-pending-call.ts`); decompression stays in `node-fetch.ts`. No new module, no message, no UI text.

Both source files run in the dev app. Follow the pages-count rule before editing under `src/main/`. Write the tests first.

### `src/main/video-stream-server.ts`

- [x] **One start (B14).** Remove `SESSION_EXPIRY_MS`, `cleanupInterval` and its interval. `httpServer` is set only when
      the server listens.

```ts
// before
let httpServer: http.Server | undefined;
let currentPort = 7866;
...
async function ensureServerRunning(port: number): Promise<void> {
    if (httpServer?.listening) return;
    currentPort = port;
    const server = http.createServer(handleRequest);
    httpServer = server;
    cleanupInterval = setInterval(...);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
}

// after
let httpServer: http.Server | undefined; // set only while listening
let currentPort = 0;
let requestedPort = 0;
let stopCount = 0;
const startServerOnce = coalescePendingCall(startServer);

function ensureServerRunning(port: number): Promise<void> {
    if (httpServer) return Promise.resolve();
    requestedPort = port;
    return startServerOnce();
}

async function startServer(): Promise<void> {
    const port = requestedPort; // read before any await: the first caller's port
    const stops = stopCount;
    const server = http.createServer(handleRequest);
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
    });
    if (stops !== stopCount) {
        server.close();
        throw new Error("The video stream server was stopped.");
    }
    httpServer = server;
    currentPort = port;
}
```

- [x] `stopVideoStreamServer`: `stopCount++`, close `httpServer`, set it `undefined`, remove every session. A start that is
      still running closes its own server when it gets "listening" (closing it earlier would leave its promise unsettled).
- [x] **Session lifetime (B15).** `SessionData`: remove `lastAccessed` (and its update in `handleRequest`); `owner:
      WebContents` is set for every source; add `stopWatchingOwner: () => void`. `createSession(config, port = <default>,
      owner: WebContents)`; the pipe check becomes `!config.pipeResourceId`. The watch starts before the first `await`, so
      a reload during the start cannot leave a session behind:

```ts
const sessionId = randomUUID();
let ownerGone = false;
const stopWatchingOwner = onWebContentsGone(owner, () => { // destroyed, render-process-gone, did-navigate
    ownerGone = true;
    removeSession(sessionId);
});
try {
    await ensureServerRunning(port);
    // faststart layout, as today
    if (ownerGone || owner.isDestroyed()) throw new Error("The window that asked for the video stream is gone.");
    if (config.pipe === true) boardPipeService.registerResourceIfUnowned(config.pipeResourceId, owner);
    sessions.set(sessionId, { config, pageId: config.pageId, pipeResourceId: config.pipeResourceId,
        owner, stopWatchingOwner, faststart, activePipeRequests: new Set() });
} catch (error) {
    stopWatchingOwner();
    throw error;
}
```

  `sessions.set` cannot throw after the registration, so the old rollback (`resourceRegistered`) goes away.
- [x] `removeSession` calls `session.stopWatchingOwner()`; it unregisters the pipe resource when `pipeResourceId` is set
      (only pipe sessions have one).
- [x] `deleteSessionsByPage(pageId: string, owner: WebContents)`: remove only where
      `session.pageId === pageId && session.owner === owner`.
- [x] **Source request (B12).** `makeHttpRequest(url, method, headers, signal, redirectsLeft = 10)`: put `signal` into the
      request options (Node destroys the request and its socket on abort, before and after the response) and pass it to the
      recursive redirect call. `redirectHop` and the header rules do not change.
- [x] `handleRequest` passes `req.method === "HEAD"` to `handleHttpRequest`.
- [x] `handleHttpRequest(config, rangeHeader, res, headOnly)`:

```ts
// before
const sourceResponse = await makeHttpRequest(url, method, requestHeaders);
... res.writeHead(statusCode, forwardHeaders);
sourceResponse.on("error", (err) => { if (!res.writableEnded) res.destroy(err); });
sourceResponse.pipe(res);

// after
const request = new AbortController();
// "close" also follows a complete response; then the source socket goes back to the keep-alive pool.
res.once("close", () => { if (!res.writableFinished) request.abort(); });
const sourceResponse = await makeHttpRequest(url, method, requestHeaders, request.signal);
... res.writeHead(statusCode, forwardHeaders);
if (headOnly) {
    sourceResponse.destroy();
    res.end();
    return;
}
await pipeline(sourceResponse, res);
```

  No new error handling: the caller's `.catch(onError)` returns at once when `res.destroyed`, which is the case for an
  abort by the player and for a source that fails (`pipeline` destroys `res`, as `res.destroy(err)` does today).
  `pipeline` attaches the source's `error` listener; `req.on("error", reject)` stays for the request, so nothing is
  unhandled. Verified in Node 24: a completed `pipeline` keeps the keep-alive socket, and an abort closes it.

### `src/ipc/main/media-handlers.ts`

- [x] `deleteVideoStreamSessionsByPage: async (event, pageId) => deleteSessionsByPage(pageId, event.sender)`.

### `src/renderer/api/node-fetch.ts` (CORE-B12)

- [x] Add `const { pipeline } = require("stream") as typeof import("stream");`.
- [x] Compute `hasBody` before the decompression block. Pick the decompressor only when `hasBody`:

```ts
// before
let responseStream = res as NodeJS.ReadableStream;
if (contentEncoding === "gzip") responseStream = res.pipe(zlib.createGunzip());
... (deflate, br, zstd)
if (responseStream !== res) responseStream.on("error", (err) => { console.error(...); res.destroy(); });

// after
const decompressor = hasBody ? createDecompressor(res.headers["content-encoding"]) : undefined;
let responseStream = res as NodeJS.ReadableStream;
// pipeline, not pipe: a source that is cut off must fail the decompressed stream. It also destroys
// the response when decompression fails. The body's "error" listener reports the error.
if (decompressor) responseStream = pipeline(res, decompressor, () => {});
```

  `createDecompressor` is a small function in the same file holding the four branches (zstd keeps its type cast).
  `content-encoding` is still deleted from the headers in every case, as today.
- [x] In `cancel()` remove `responseStream.removeAllListeners()`: it also removes the listeners `pipeline` uses, and
      `isCancelled` already guards the body callbacks. The `destroy()` calls in `cancel()` and on abort stay.
- [x] Uncompressed responses: no change (`responseStream === res`).

### Docs (at epic completion, `/document`)

- [x] `doc/architecture/key-files.md`, row "Video streaming server": a session ends with its page or its window document.

## Tests

Tests are run once before and once after the fix (only these). Loopback servers are `node:http` on port 0 in the test
file, closed with `closeAllConnections()`. Tests that need a port set `video-stream.port` to a free port (listen on 0,
close, use the number).

The stream URL is read from the media element of the page (`video`/`audio` `src` inside
`[data-name="page-slot"][data-page-id=…]`, after `showPage`); it is `http://127.0.0.1:<port>/video-stream/<id>` when a
session exists, and the plain path or URL when session creation failed.

### `integration-test/tests/editors/video/video-server.test.mjs` (new)

Each test that needs a server that has not started begins with `ctx.restartApp()` and leaves no video page to restore.

| Test | What it does | Today |
|------|--------------|-------|
| `two videos opened at once share one server start` | Main script delays `net.Server.prototype.listen` by 1500 ms for the chosen port (`process.getBuiltinModule("node:net")`; restore in `finally`). One renderer script starts `app.pages.openFile` for two WAV files without awaiting between them. Both media `src` are stream URLs; a third video gets one too. | fails: the second start gets "address in use", its page plays the file path, so does the third |
| `a port in use fails and the next video tries again` | A test server holds the port. Open a WAV: `src` is the file path. Close the test server, submit the file again: `src` is a stream URL. | guard (passes today; the leaked interval is gone with the timer) |
| `a session outlives the old idle limit` | Before the server starts, a main script replaces `globalThis.setInterval` so that delays of 5 minutes or more become 50 ms; restore it after the first stream URL exists. Then `Date.now` returns +31 minutes for 500 ms (restored in the same script). The test requests the stream URL with `Range: bytes=0-99`: 206. | fails: 404 |
| `a reload ends the sessions of the old document` | Read the stream URL, `openWindows.mainWindow.window.webContents.reload()` from a main script (as `core/session/window-wait-and-close.test.mjs` does). Wait until the old URL answers 404 and the restored page has a new stream URL that answers 206. | fails: the old URL stays 206 |
| `a moved video page gets a new session` | `moveToNewWindow` (`core/documents/helpers.mjs`), read the new window's media `src` through `executeJavaScript`; new URL answers, old URL 404. | guard for the sender scope |
| `dropping a request closes the source` | Upstream `/stream.wav` answers `Range: bytes=7-` with 206, a large `Content-Length`, 1 KB, and never ends; other requests get a normal WAV. `submitUrl`, then the test requests the stream URL with that range, reads one chunk, destroys. The upstream response for that range emits `close`. | fails: it stays open |
| `dropping a request closes a source that has not answered, after a redirect` | `startRedirectOrigins` (`helpers/redirect-origins.mjs`): A redirects to B, B never answers `bytes=7-`. cURL source with `Authorization`. The test waits until B has the request, destroys its own: B's response closes. B saw no `Authorization`. | fails: B stays open (the header assertion is a guard) |
| `HEAD answers at once and closes the source` | Upstream as in the first B12 test; send `HEAD` to the stream URL: status and `Content-Length` arrive, the upstream response closes. | fails: no headers until the source ends |

All waits are on server events or polled state with a time limit, never a fixed sleep for correctness. In the last three
tests the player's own requests use other ranges, so the server records requests by their `Range` header.

### `integration-test/tests/core/scripting/fetch-cut-response.test.mjs` (new)

The server has `/cut/<enc>` (full `Content-Length`, half the bytes, then `response.socket.destroy()`), `/open/<enc>`
(half the bytes, stays open, records `close`) and `/full/<enc>`. `<enc>` is gzip, br, deflate, zstd; the text is random
hex, large enough that half a stream yields output. Scripts race each read against a 5 s limit and return the outcome.

| Test | Check | Today |
|------|-------|-------|
| `a cut compressed response fails text()` | each encoding rejects | fails: "hung" |
| `an HTTP page with a cut gzip response reports a failed download` | `void app.pages.openUrl(".../cut/page.txt")`; wait for `[data-name="page-pipe-status-root"][data-status="error"]` | fails: stays "active" |
| `reader cancel and abort close the connection` | read one chunk, `cancel()` (and `abort()` in a second request: the read rejects with `AbortError`); the server response closes | guard |
| `complete and bodyless compressed responses still work` | `/full/<enc>` returns the text, also with zero bytes appended; HEAD, 204 and 304 with `Content-Encoding: gzip` give an empty text | guard |

## Test results

Run on 2026-12-23, target `dev`, filters `--area editors/video --test "Video server:"` and
`--area core/scripting --test "Fetch:"`.

| Test | Unfixed code | Fixed code |
|------|--------------|------------|
| two videos opened at once share one server start | fails: 3 `listen` calls, streams `[true, false, false]` | passes |
| a port in use fails and the next video tries again | passes (guard) | passes |
| a session outlives the old idle limit | fails: 404 | passes |
| a reload ends the sessions of the old document | fails: old URL stays 206 | passes |
| a moved video page gets a new session | passes (guard) | passes |
| dropping a request closes the source | fails: source stays open | passes |
| dropping a request closes a source that has not answered, after a redirect | fails: source stays open | passes |
| HEAD answers at once and closes the source | fails: timeout, no headers | passes |
| a cut compressed response fails text() | fails: all four encodings hang | passes |
| an HTTP page with a cut gzip response reports a failed download | fails: no error status | passes |
| reader cancel and abort close the connection | passes (guard) | passes |
| complete and bodyless compressed responses still work | passes (guard) | passes |

The HTTP page test needs a text file name in the URL (`/cut/gzip/page.txt`); without one the URL opens in a browser tab.

## Concerns (resolved)

- **Another port while starting or listening:** ignored, as today for a listening server. A caller that joins a failing
  start gets that error; the next call starts with its own port. A settings change applies after a restart once the
  server runs.
- **Stop during start:** only quit stops the server. The pending start closes its server when it listens and rejects.
- **VLC:** closing or reloading the window now ends the URL. Closing the page already did. A transfer that is running
  continues until the player closes it; only new requests get 404 (unchanged).
- **A session nobody deletes** (a renderer that forgets): bounded by the life of the window document. No timer.
- **zstd truncation:** a zstd body whose transfer is complete but whose compressed data is short (only possible for a
  server bug or a response framed by connection close) ends without an error. gzip, br and deflate report it. A cut
  transfer with `Content-Length` or chunked framing fails for all four. No own framing check is added.
- **gzip followed by non-zero bytes, and an empty compressed body with status 200:** fail today and still fail.
- **HEAD for file and pipe sources:** they still read the range into a response that drops it. No source connection is
  involved and no player sends HEAD there; not changed.
- **Listeners per session:** `onWebContentsGone` shares one native listener per window and event.
- **Security:** `src/shared/http-redirect.ts` is not touched; the abort signal is passed along redirects only.

## Acceptance criteria

- [x] Two first videos at the same time both get a stream URL; a failed start leaves no server and no timer.
- [x] A session has no time limit; it ends with its source change, its page, or its window document.
- [x] A page-id delete from one window cannot remove another window's session.
- [x] A dropped player request closes the source connection: mid-body, before the answer, after a redirect, and for HEAD.
- [x] A cut gzip, br, deflate or zstd response fails the reader; an HTTP page shows "Download failed".
- [x] The new tests pass; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `src/main/video-stream-server.ts` | single start, owner watch, no timer, scoped page delete, abortable source request, `pipeline`, HEAD |
| `src/ipc/main/media-handlers.ts` | pass the sender to `deleteSessionsByPage` |
| `src/renderer/api/node-fetch.ts` | `pipeline` for decompression, no decompressor without a body |
| `integration-test/tests/editors/video/video-server.test.mjs` | new |
| `integration-test/tests/core/scripting/fetch-cut-response.test.mjs` | new |
| `doc/architecture/key-files.md` | one row (epic completion) |

## No change needed

`src/renderer/editors/video/VideoStreamSession.ts`, `VideoEditor.ts`, `NodeFetchHlsLoader.ts`;
`src/renderer/api/pages/PagesModel.ts`, `PageTransfer.ts`; `src/main/page-move.ts`; `src/main/webcontents-lifetime.ts`;
`src/main/board-pipe-service.ts`; `src/shared/http-redirect.ts`; `src/ipc/contracts/media.ts`;
`src/renderer/content/providers/HttpProvider.ts`; `src/renderer/editors/board/board-fetch.ts`;
`src/main/main-services.ts` (the `stopVideoStreamServer` row stays).
