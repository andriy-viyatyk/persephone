# US-2452: Decode streamed text once, not per chunk

Epic: [EPIC-254](../../epics/EPIC-254.md). Finding SCR-B3 in
[07-scripting-agent-surface.md](../../reviews/code-review-2026-12-21/07-scripting-agent-surface.md).

## Goal

Text that arrives in several chunks is decoded without damage. A large MCP `fs.write` or `page.content` assignment keeps
every character. Invalid JSON in an MCP request answers 400 with JSON-RPC error `-32700`.

## Background

A UTF-8 character has 1 to 4 bytes. `chunk.toString()` decodes one chunk alone, so a character cut between two chunks
becomes `U+FFFD`. The finding is confirmed in the code: `parseJsonBody` does `data += chunk.toString()`.

Two correct patterns already exist, so **no new shared helper is needed**:

- Whole body: collect the chunks, then `Buffer.concat(chunks).toString("utf8")` (in the renderer and shared code:
  `concatChunks` from `src/shared/utils.ts` plus `TextDecoder`).
- Running stream: `stream.setEncoding("utf8")`. Where another reader needs the same stream as bytes, use one
  `StringDecoder` per stream (as `src/test-host/launcher.ts` `pipeOutput` does).

Both are Node built-ins, so no eslint import zone is involved.

### Every place found

| File, symbol | Verdict | User-visible effect | Fix |
|---|---|---|---|
| `src/main/mcp/mcp-session-host.ts` `parseJsonBody` | wrong | Text written by an agent is saved damaged, with no error | concat, decode once |
| `src/main/pipe-server.ts` `handleConnection` | wrong | A long launcher/pipe message with a non-ASCII path opens a wrong path | `setEncoding` |
| `src/main/sidecar-process.ts` stdout | wrong | Clipboard watcher JSON (copied file paths), mneme and tor log lines can be damaged | `setEncoding` |
| `src/main/sidecar-process.ts` stderr | wrong | Damaged diagnostic log line | `setEncoding` |
| `src/main/module-service/process.ts` `appendOutput` | wrong | Damaged text in the board's `ui.log` | `setEncoding` |
| `src/main/git/git-runner.ts` `execute`, `count` | wrong | Damaged non-ASCII text in a catalog Git error | `StringDecoder` per stream |
| `src/test-host/launcher.ts` `startupStderr` | wrong | Test runner only: damaged startup error text | `StringDecoder` |
| `src/main/clip-service-windows.ts` (two stderr handlers), `snip-service.ts` stderr, `native-dialog-tracker.ts` stderr | wrong | Developer console only | `setEncoding` |
| `src/renderer/api/types/proc.d.ts` example, `assets/guides/scripting/api/app-proc-and-boards.md` example | wrong | Users and agents copy `dec.decode(chunk)` and get damaged text | `{ stream: true }` |
| `assets/demo-board/app.js` `stream` (`executeNode` stream and resident server demos) | wrong (output is ASCII today) | Same bad example | decoder per stream, `{ stream: true }` |
| `src/shared/execute-handle.ts` `getText`, `getJson`, `stderrText`; `renderer/api/tools/tool-executor.ts` | right: chunks are joined, then decoded once | | |
| `src/main/command-runner.ts` `flush` | right: sends bytes; decoding belongs to the consumer | | |
| `clip-service-windows.ts` and `snip-service.ts` stdout, `native-dialog-tracker.ts` stdout, `windows-sso.ts`, `network-logger.ts` `decodeBody`, `board-protocol-service.ts` body | right: whole buffer | | |
| `src/main/site-extension-fetch-service.ts` | right: `decode(..., { stream: true })` plus final `decode()` | | |
| `HttpProvider.ts`, `pipe-resource-server.ts`, `node-fetch.ts`, `board-download-service.ts`, `copy-pipe-content.ts`, `favicon-cache.ts` downloads, `board-fetch.ts` | right: they pass bytes on | | |
| `renderer/api/proxy-tunnel.ts` headers | right: reads to the delimiter, then `latin1` | | |
| `src/terminal-host` `session.ts`, `session-output.ts` | right: node-pty gives decoded strings; `outputChunkEnd` cuts between code points | | |
| `src/main/test-mode/controller.ts`, `launcher.ts` `pipeOutput` | right: raw pass-through / `StringDecoder` | | |
| `assets/boards/terminal/agent-model.js` `clipOutput` | right: skips continuation bytes at the cut | | |
| `assets/boards/excalidraw/library-fetch.cjs`, `assets/demo-board/scripts/node-server.mjs` | right: `setEncoding("utf8")` | | |
| `assets/boards/rest-client` own `src/`, `assets/board-template`, `scripts/`, preload and board shims | no stream decoding | | |
| `integration-test/` (`mcp-inspector` test server `body +=`, `proc`/`module-service` `decode(chunk)`) | wrong pattern, ASCII fixtures only | none | leave |
| `src/main/board-log.ts` `cappedUtf8Line` (byte cut) | minor: a line over 8 KiB can end in `U+FFFD` when a 4-byte character is cut | cosmetic, on an already truncated line | not in this task |
| `src/main/cdp/cdp-network-collector.ts` (byte cut of a text body) | minor: can end in `U+FFFD` | cosmetic, the result says `truncated` | not in this task |

Rust (report only, no changes): `mneme/src/store/mod.rs` and `mneme/src/indexer/mod.rs` call `from_utf8_lossy` on whole
files. `snip-tool` uses `read_line`. `launcher/` has no partial decoding. No bug.

## Implementation Plan

Write the tests first and run them on the unfixed code.

### 1. `src/main/mcp/mcp-session-host.ts`

Before:

```ts
let data = "";
req.on("data", (chunk: Buffer) => { data += chunk.toString(); });
req.on("end", () => { try { resolve(data ? JSON.parse(data) : undefined); } catch { reject(new Error("Invalid JSON")); } });
```

After (this module owns the body rule and the parse-error answer for both MCP servers):

```ts
const chunks: Buffer[] = [];
req.on("data", (chunk: Buffer) => { chunks.push(chunk); });
req.on("end", () => {
    const data = Buffer.concat(chunks).toString("utf8");
    try { resolve(data ? JSON.parse(data) : undefined); }
    catch { reject(new InvalidJsonBodyError()); }
});
```

Add `export class InvalidJsonBodyError extends Error` (message `"Invalid JSON"`) and:

```ts
/** Answers an unreadable request body. Returns false for any other error. */
export function respondParseError(res: http.ServerResponse, error: unknown): boolean {
    if (!(error instanceof InvalidJsonBodyError)) return false;
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null }));
    return true;
}
```

### 2. The two callers of `parseJsonBody`

- `src/main/mcp-http-server.ts` `handleHttpRequest`
- `src/main/mcp/private-session-endpoints.ts` `handleRequest`

First line of each `catch`: `if (respondParseError(res, error)) return;`. Nothing else changes: the Host, Origin and
token checks run before; an empty body is still `undefined`; other errors are still 500 and logged.

### 3. Running streams

- `pipe-server.ts` `handleConnection`: `socket.setEncoding("utf8");` then `socket.on("data", (data: string) => { buffer += data; ...`.
- `sidecar-process.ts`: `proc.stdout.setEncoding("utf8")`, `proc.stderr.setEncoding("utf8")`; handlers take `string` and
  drop `.toString()`. Check that no other listener on these two streams expects a `Buffer`.
- `module-service/process.ts` `start`: `this.child.stdout?.setEncoding("utf8")`, same for `stderr`, before the `data`
  listeners. `appendOutput(level, chunk: string)`; delete the three-way conversion.
- `clip-service-windows.ts`, `snip-service.ts`, `native-dialog-tracker.ts`: `child.stderr.setEncoding("utf8")` only.
  Do not set it on stdout there (it is joined as bytes).
- `git/git-runner.ts`: do **not** call `setEncoding` (simple-git reads the same streams as bytes). Inside
  `outputHandler`, create `new StringDecoder("utf8")` for stdout and one for stderr. `count` takes the decoder:
  `if (keepTail) outputTail = (outputTail + (typeof chunk === "string" ? chunk : decoder.write(chunk))).slice(-MAX_ERROR_OUTPUT_BYTES);`
  The byte count `Buffer.byteLength(chunk)` stays as it is.
- `test-host/launcher.ts` `start`: one `StringDecoder` for `startupStderr`. Do not set an encoding on the stream.

### 4. Examples

- `proc.d.ts` and `app-proc-and-boards.md`: `console.log(dec.decode(chunk, { stream: true }))`; say "one decoder per
  stream". `assets/editor-types/proc.d.ts` is the generated copy (`vite.renderer.config.ts`); keep it in step.
- `assets/demo-board/app.js`: in each of the two streaming demos, `const decoder = new TextDecoder()` and
  `decoder.decode(chunk, { stream: true })`. Keep the shared `dec` for the whole-buffer calls.

No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump. No new messages.

### 5. Tests

The test MCP server (`127.0.0.1:17865`, `MCP_URL` in `integration-test/lib/config.mjs`) has **no token**; only private
endpoints do. The SDK test client sends one `fetch` body, so chunk cuts depend on the network and are not guaranteed.
The test must force them.

New helper `integration-test/tests/helpers/split-write.mjs`:

- `cutInsideCharacters(buffer, count)`: about `count` evenly spread offsets, each moved forward to a byte with
  `(b & 0xC0) === 0x80`.
- `writeSplit(stream, buffer, offsets)`: write each piece and wait 20 ms between pieces (this delay makes the reader
  receive separate chunks).
- `rawMcp()`: with `node:http`, send `initialize` (`Accept: application/json, text/event-stream`), keep the
  `mcp-session-id` response header, send `notifications/initialized`, then `callTool(args)` which posts `tools/call`
  for tool `call` with `Content-Length` and `writeSplit`. Read the reply as JSON or as SSE `data:` lines and fail on
  `error` or `isError`. `close()` sends `DELETE`.

Tests (all data is made up; text = a repeated line of Ukrainian, Chinese and emoji, about 300 KB, 40 cuts):

| Module | Test name | Steps | Failure on unfixed code |
|---|---|---|---|
| `tests/core/mcp/mcp.test.mjs` | `a large fs.write split inside characters keeps the text` | `callTool({ path: "fs.write", args: [file, text] })`; read `file` with `node:fs/promises` | file contains `U+FFFD`, not equal |
| same | `a large page.content assignment split inside characters is saved intact` | open an empty work file, `callTool({ path: "page.content", value: text })`, `editor.saveFile()`, read the file, close the page | same |
| same | `an invalid JSON request answers 400 with a parse error` | POST `{not json` with no session id | status 500, code `-32603` |
| `tests/capabilities/module-service/module-service.test.mjs` (`serviceTest`) | `service output split inside characters is logged intact` | trust and open the round-trip board, request `{ op: "split-output" }`, wait until the joined `[stdout]` messages of `<root>/ui.log` end with `END`, join the `[stdout]` messages, compare with the original | joined text has `U+FFFD` |
| `tests/core/startup/startup.test.mjs` (`requires: ["launch"]`) | `a pipe message split inside a character opens the right file` | create `Тест 🙂.txt` in the work folder; connect to the test pipe (`\\.\pipe\persephone-<user>-uitest`; Linux: `profileSocketName("uitest")` in `XDG_RUNTIME_DIR`, as in `lib/launcher.mjs`); `writeSplit` `OPEN <path>\nEND\n` with cuts inside the name; wait for a page with that `filePath`; close it | no page with that path |

Fixture change in `fixtures/boards/module-service/round-trip-board/scripts/service.mjs`, before the `echo` check:
`split-output` writes `Buffer.from("Привіт 世界 🙂 кінець END\n")` (no cut inside the end, so the test can wait for `END` on unfixed code) to `process.stdout` in pieces cut inside characters,
200 ms apart, then returns. Each piece may become its own log line, so the test joins the messages with no separator.

`git-runner`, sidecars and the console-only handlers get no test: a test cannot control where their output is cut
without a real Git error, mneme, tor or the user's clipboard. The fix is the same one-line pattern.

### Checklist

- [x] Helper and tests written; all five fail on the unfixed code
- [x] `parseJsonBody`, `respondParseError`, both callers
- [x] Stream fixes (step 3)
- [x] Examples and demo board (step 4)
- [x] The five tests pass

### Test results

Unfixed code, all five new tests fail (the other tests of the three modules pass):

```
a large fs.write split inside characters keeps the text — Expected 100 toBe 0.
a large page.content assignment split inside characters is saved intact — Expected 96 toBe 0.
an invalid JSON request answers 400 with a parse error — Expected 500 toBe 400.
service output split inside characters is logged intact — Expected "��ривіт ������ ���� кінець END" toBe "Привіт 世界 🙂 кінець END".
a pipe message split inside a character opens the right file — Timed out after 10000 ms waiting for callback
```

Fixed code: `core/mcp`, `core/startup`, `capabilities/module-service` 29 passed, 0 failed, in two runs in a row.
`npm run typecheck` clean; `npx eslint` on the changed files has no errors.

## Concerns (resolved)

- **A shared decode helper?** No. `Buffer.concat` and `setEncoding` are already the helper.
- **BOM.** `Buffer.toString` keeps a BOM, as today. Do not switch the body to `TextDecoder`.
- **Log lines split across chunks.** `appendOutput` still writes one log line per chunk fragment. That is line framing,
  not decoding. Not changed here.
- **Byte-limit cuts** in `board-log.ts` and `cdp-network-collector.ts`: cosmetic, only on text already marked or capped.
  Left out to keep the task small. A follow-up could add one "UTF-8 prefix" function in `src/shared/utils.ts`.
- **Attached test runs** (`--attach`): the raw client is not scoped to the runner's window. The module-service and pipe
  tests declare `launch`; the MCP write tests use work-folder paths, so the default window is safe.
- **No request size limit** on the MCP body, before and after. Out of scope.

## Acceptance Criteria

- A several-hundred-KB non-ASCII `fs.write` or `page.content` over MCP, cut inside characters, is saved byte for byte.
- Invalid JSON answers 400 / `-32700` on both MCP servers.
- Split service output and a split pipe message stay intact.
- No `toString()` on a single stream chunk remains in `src/`.

## Files Changed

| File | Change |
|---|---|
| `src/main/mcp/mcp-session-host.ts` | decode once; parse error class and answer |
| `src/main/mcp-http-server.ts`, `src/main/mcp/private-session-endpoints.ts` | 400 on parse error |
| `src/main/pipe-server.ts`, `sidecar-process.ts`, `module-service/process.ts` | `setEncoding` |
| `src/main/clip-service-windows.ts`, `snip-service.ts`, `native-dialog-tracker.ts` | `setEncoding` on stderr |
| `src/main/git/git-runner.ts`, `src/test-host/launcher.ts` | `StringDecoder` |
| `src/renderer/api/types/proc.d.ts`, `assets/editor-types/proc.d.ts` | example |
| `assets/guides/scripting/api/app-proc-and-boards.md`, `assets/demo-board/app.js` | example |
| `integration-test/tests/helpers/split-write.mjs` | new |
| `integration-test/tests/core/mcp/mcp.test.mjs`, `core/startup/startup.test.mjs`, `capabilities/module-service/module-service.test.mjs` | tests |
| `integration-test/fixtures/boards/module-service/round-trip-board/scripts/service.mjs` | `split-output` |

No change: `src/shared/utils.ts`, `execute-handle.ts`, `command-runner.ts`, `tool-executor.ts`,
`site-extension-fetch-service.ts`, `terminal-host/`, content providers, bundled boards, Rust crates. No developer doc
becomes wrong.
