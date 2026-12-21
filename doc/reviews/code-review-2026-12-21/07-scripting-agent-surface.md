> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 07 Scripting, the agent surface and MCP

## Summary

**Health: Mixed.** The structure is good after the two earlier rounds. The run-time core below it is weaker: the
script engine, the run registry and the request transport lose or damage results in realistic cases.

What is good:
- `EditorFacadeBase`, `register-editor-facades.ts` and `describe-tables-check.mjs`: a new facade has one clear home.
- `ai-vision-call-policy.ts` and `ai-vision-main-roots.ts`: member facts and root names have one owner.
- `PageWrapper` resolves the page by id on every read, so `page` follows an editor switch during an `await`.
- The private-page rule: one predicate (`shared/browser-agent-access.ts`), an origin that a per-call context cannot
  replace (`PageCollectionWrapper.withCallContext`), and a neutral title for private pages. I found no bypass on the
  `call` tree or in agent-origin facades.
- MCP access checks: loopback bind, exact `Host` check, any `Origin` refused, bearer tokens compared in constant time.
- All 13 facades without an `implements I…Editor` clause match their `.d.ts` member names today (checked with a
  script).

**The three biggest problems:**
1. **Results of agent scripts are lost** (SCR-B4, B5, B6). A long result comes back as `{}`, a finished run can be
   consumed by an abandoned call, and a tool that needs more than 30 s never returns its result over MCP.
2. **`ui` is a process-wide global swapped by every call** (SCR-B1, SCR-1). A script that runs longer than 25 s loses
   `ui` and fails with `ReferenceError`.
3. **The script engine guesses the last expression from the last line** (SCR-B2, B8, SCR-2). Ordinary scripts fail
   with a misleading `SyntaxError`. A second, different copy in the main process runs the last statement twice.

### Key question: how many places to expose one member?

Traced on two commits.

| Place | `window.keepScreenAwake` (34c5607f) | image annotation members (7e118387) | Needed? |
|---|---|---|---|
| Implementation | `api/window.ts` | `ImageEditorFacade.ts` methods | yes |
| Script type | `api/types/window.d.ts` | `api/types/image-editor.d.ts` | yes |
| Descriptor row | `namespaces/window.ts` (row, kind summary, `summarize`) | `IMAGE_EDITOR_MEMBERS`, help, kind summary | row yes |
| Call policy | not needed | not needed | only for a long wait or sensitive data |
| Check script | no edit (pair exists) | no edit (registry is read) | good |
| `assets/editor-types/*.d.ts` | committed copy | committed copy | generated: **drop from git** |
| User guide | `scripting/api/window.md` | `scripting/api/page-editor-facades.md`, `editors/image.md` | one page yes |
| Agent guide | none | `agents/pages.md`, `agents/scripting/editor-facades-and-examples.md` | **drop member lists**, `$help` has them |
| Developer doc | `doc/architecture/scripting.md`, two places | `doc/architecture/scripting.md`, two places | **drop member lists** |
| What's new | yes | yes | yes |

So a member costs **3 code edits plus 4 to 7 text edits**. The code side is close to its minimum. The text side is
where the cost is: the same member list is written in up to five Markdown places that no check compares. See SCR-8.

## Coverage

- **Read in full:** `ScriptRunner`, `ScriptContext`, `script-engine`, `run-page-script`, `script-globals`,
  `script-origin`, `script-utils`, `ScriptLibrary`, `library-require`, `AutoloadRunner`, `WorkerRunner` (and
  `main/worker-host.ts`); `ai-vision/root`, `call`, `attention`, `event-log`, `agent-tip-collector`,
  `remote-app-call`, `page-*` small nodes, `namespaces/events`; `PageWrapper`, `AppWrapper`, `EditorFacadeBase`, the
  facade registry, `UiFacade`, `LogEntryHandle`, `ImageEditorFacade`; `api/mcp/*`; `mcp-http-server`,
  `private-session-endpoints`, `mcp-session-host`, `server-factory`, `call-tools`, `call-result-meta`, `main-script`,
  `main-services`, `main-root`; all `shared/ai-vision-*`; `McpConnectionManager`, `McpSession`, the MCP Inspector
  models and `McpConnectionStore`; `LogViewEditor`, `JsonlLogDocument`, `LogBodyView`, `ScriptPanel`,
  `ScriptPanelView`; `shared/guides/index.ts`.
- **Skimmed:** the other facades, `page-panels.ts`, the other namespaces, MCP Inspector and Log View item views,
  `guides.ts`, guide sources, `describe-tables-check.mjs` (first 140 lines), `api/types/*.d.ts` (names only).
- **Not opened:** `api-wrapper/browser/` (agent 06), most dialog adapters, `StyledTextBuilder`, `site-extensions`,
  `themes` and `proc` namespaces, `shared/guides/markdown.ts` and `front-matter.ts`.
- **Method:** no app was started. "Checked by running" means a small node script outside the repo that ran the real
  function text or the installed package.

## Bugs

### SCR-B1: A script that outlives its `call` loses the `ui` global; overlapping runs mix their logs
- **Severity:** High   - **Status:** CONFIRMED (code path; the descriptor order was also replayed in node)
- **Where:** `src/renderer/scripting/ScriptContext.ts:107-140, 218-224`;
  `src/renderer/scripting/ai-vision/call.ts:25,41`; `src/renderer/api/boards/board-host-rpc.ts:151`
- **Trigger -> result:**
  1. An agent runs a script that takes more than 25 s, or waits on a dialog, and uses `ui` afterwards.
     `script.execute` returns `pending`. The next `ui.log(...)` throws `ReferenceError: ui is not defined`, or writes
     through the autoload context's `ui` when autoload scripts are loaded.
  2. The user presses F5 while an agent call such as `events.wait()` is open. When the call ends, the F5 script loses
     `ui`.
  3. After either case a disposed context's `ui` stays on `globalThis` until the window reloads.
- **Why it happens:** Every `ScriptContext` saves the current `globalThis.ui` descriptor, installs its own and
  restores the saved one on dispose. That is correct only when contexts end in reverse order. `aiCall` creates a
  context for *every* `call`, and `script.execute` creates a second one inside it. On `pending`, `aiCall`'s `finally`
  disposes the outer context first. `dispose()` never checks that the installed descriptor is its own. While two runs
  overlap, the older script also writes through the newer context: its lines get the wrong header and its
  `groupedContentWritten` flag is not set, so its result is also written to a grouped page.
- **Fix:** Make `ui` a context property like `app` and `page` (SCR-1).

### SCR-B2: Ordinary scripts fail with `SyntaxError` or return `undefined`
- **Severity:** High   - **Status:** CONFIRMED (checked by running the real `ScriptEngine`)
- **Where:** `src/renderer/scripting/script-engine.ts:64-118` (`wrapScriptWithImplicitReturn`), `:132-161`
  (`hasTopLevelReturn`)
- **Trigger -> result:** (F5 and `script.execute`, JavaScript and TypeScript)

  | Script ends with | Result |
  |---|---|
  | a call over several lines: `f(` / `42` / `);` | `SyntaxError: missing ) after argument list` |
  | a comment line `// done`, or `x; // note` | `SyntaxError: Unexpected token '}'` or `';'` |
  | a chain over several lines `.map(...)` | `SyntaxError: Unexpected token '.'` |
  | a callback or object argument closed by `})` or `});`, such as `xs.forEach(x => {` / … / `});` | `SyntaxError: missing ) after argument list` |
  | an async wrapper `(async () => {` / … / `})();` | `SyntaxError: Unexpected token 'return'` |
  | a function with an inner block before its `return`, then `f(41)` | runs, result is `undefined` |
  | an object with a method `get() { return 1; }`, then `o.get()` | runs, result is `undefined` |

- **Why it happens:** The last *line* is wrapped as `return (<line>)`, although a statement can span lines. The
  wrapped text is compiled without a fallback. In `hasTopLevelReturn` only function braces add to `funcDepth`, but
  every `}` subtracts, so an inner block's `}` drops the depth to 0 and the function's own `return` counts as
  top-level.
- **Known context:** `doc/tasks/backlog.md:286` records the heuristic as an open risk. The failures above are new
  evidence that it misfires on common scripts.
- **Fix:** SCR-2. Short-term stopgap: if the wrapped text does not compile, compile the script as is.

### SCR-B3: Non-ASCII text in a large MCP request is corrupted
- **Severity:** High   - **Status:** CONFIRMED (checked by running the same function: 50,000 Cyrillic characters gave 2
  replacement characters, 200,000 gave 12)
- **Where:** `src/main/mcp/mcp-session-host.ts:160-173` (`parseJsonBody`), used by both MCP servers
- **Trigger -> result:** An agent calls `fs.write`, or assigns `page.content`, with a large text in Ukrainian,
  Chinese, or with emoji. Some characters become `U+FFFD`. The JSON still parses, so the damaged text is saved without
  any error.
- **Why it happens:** `data += chunk.toString()` decodes every network chunk alone. A character whose bytes are split
  between two chunks is lost.
- **Fix:** Collect the chunks and decode once: `Buffer.concat(chunks).toString("utf8")`. Also answer invalid JSON with
  400 and `-32700`; today it becomes a 500.

### SCR-B4: A `script.execute` result over 20,000 characters comes back as an empty object
- **Severity:** Medium   - **Status:** CONFIRMED (checked by running the installed `shapeResult`: 20,001 characters give
  `{}` with `shown: 0, total: 4`)
- **Where:** `src/renderer/scripting/ai-vision/root.ts:269-302`; `node_modules/ai-vision/dist/core/result-shaper.js`
  (`truncateObject`); help text at `root.ts:125`
- **Trigger -> result:** A script returns a 25 KB file. The agent gets `{}` and "showing 0 of 4 items": no text, no
  `isError`, no logs. The run is already removed from the registry, so the agent must run the script again and repeat
  its side effects. In the same way, many console logs push `consoleLogs` out of the result.
- **Why it happens:** The result is `{ text, language, isError, consoleLogs }`. The shaper first cuts `text` to
  `maxLength`, then measures the whole object, which is now over the limit, and drops entries from the first key that
  does not fit. `text` is the first key. The help promises "Long text is cut at call's maxLength".
- **Fix:** Let `ScriptNode` fit the result itself (it can read `callContext.maxLength`): put `isError` and `language`
  first, cut `text` and `consoleLogs` to the space that is left, and add `textLength`. Keep a cut result in the run
  registry so `script.result(runId)` can read the rest.

### SCR-B5: `script.result` can lose a finished run
- **Severity:** Medium   - **Status:** CONFIRMED (traced)
- **Where:** `src/renderer/scripting/ai-vision/root.ts:304-324`;
  `src/renderer/scripting/ai-vision/attention.ts:93-113`
- **Trigger -> result:**
  1. The agent waits in `script.result(runId)` and the script opens a dialog. The call returns `pending`. The agent
     answers the dialog and the script finishes within 25 s. The next `script.result(runId)` throws "No pending script
     run exists".
  2. A script runs longer than five minutes. Its entry is removed while it is still running, although the agent polls
     it, so its result can never be read.
- **Why it happens:** (1) The dialog race special-cases only the path `script.execute`. For `script.result` the
  abandoned promise keeps running, receives the result and deletes the entry. (2) `pruneRuns` compares `createdAt`,
  the start time. The guide documents "expire after five minutes", but that rule makes a longer script unusable.
- **Fix:** Treat `script.result` like `script.execute` in `resolveWithAttention`. Never prune or evict a running
  entry; count the five minutes from completion. Keep a delivered result for a short time instead of deleting it on
  the first read.

### SCR-B6: `tools.execute` and other slow members are cut at 30 s and their result is lost
- **Severity:** Medium   - **Status:** CONFIRMED (traced)
- **Where:** `src/main/mcp/tools/call-tools.ts:252-261`; `src/shared/ai-vision-call-policy.ts:212-249`;
  `src/renderer/api/tools/tool-executor.ts:29,149`
- **Trigger -> result:** An agent runs a registered tool that needs 45 s. The tool's own limit is 120 s by default, or
  the manifest's `timeoutMs`. At 30 s the agent gets "Request timeout". The tool goes on, and its result reaches only
  the local tool log. An agent that retries runs the tool twice.
- **Why it happens:** `classifyCall` knows waits only for members under `page…editor` and `window.screen`.
  `remoteAppBridgeTimeout` and `BLOCKING_RENDERER_PATHS` cover a few more paths. Everything else gets the 30 s
  default: `tools.execute`, `page.runScript`, `boards.downloadPublished`, Board Info `publish` and `push`.
- **Fix:** SCR-3 for the whole class. Stopgap: give `tools.execute` a long bridge timeout, as remote `.app` calls
  have.

### SCR-B7: Script errors no longer show where the script failed
- **Severity:** Medium   - **Status:** CONFIRMED (regression from commit 9eefca93, 2026-11-28)
- **Where:** `src/renderer/scripting/ScriptRunner.ts:137-141`; `src/renderer/scripting/script-utils.ts:16-42, 49-56`
- **Trigger -> result:** Any script that throws. The result has only the message: no error name, no `script:3:29`
  line.
- **Why it happens:** The `catch` returns `new Error(errMessage(error))`. The old code kept the original `Error`. The
  new object's stack names `ScriptRunner.ts`, which `filterRendererInternalFrames` removes, so the code that keeps
  script frames never finds one. `assets/guides/agents/scripting/index.md` still promises "submitted-script stack
  frames".
- **Fix:** `result: error instanceof Error ? error : new Error(errMessage(error))`.

### SCR-B8: `main.script.execute` runs the last statement twice
- **Severity:** Medium   - **Status:** CONFIRMED (checked by running the real functions: `const a = 1; inc()` calls `inc`
  twice)
- **Where:** `src/main/mcp/ai-vision/main-script.ts:91-103`
- **Trigger -> result:** Any code with more than one statement that ends in an expression, for example `const w = …;
  w.webContents.reload()`. The last call runs twice, in the main process.
- **Why it happens:** `statementBody` returns `${trimmed}\nreturn (${lastExpression});`, and `trimmed` still contains
  that expression. Also, a `return` on its own line inside a function counts as a top-level return, so the result is
  `undefined`, and a trailing `// comment` gives a `SyntaxError`.
- **Fix:** Use the shared compiler from SCR-2. Stopgap: cut `trimmed` at the last top-level semicolon before adding
  `return`.

### SCR-B9: An expired MCP session is answered with 400, so clients do not reconnect
- **Severity:** Medium   - **Status:** CONFIRMED for the server; PLAUSIBLE for the effect (it depends on the client, and I did
  not test one)
- **Where:** `src/main/mcp-http-server.ts:88-108`; `src/main/mcp/private-session-endpoints.ts:109-125`
- **Trigger -> result:** An agent is quiet for 30 minutes, or Persephone restarts. The next call gets 400 "no valid
  session ID". The MCP specification asks for 404, which tells the client to start a new session.
- **Why it happens:** The handler answers before the SDK transport sees the request. The SDK's own server code answers
  404 with `-32001 "Session not found"`. The sweep also counts only requests, so a client with an open event stream is
  evicted. The comment in `private-session-endpoints.ts:12-15` records this failure for private endpoints, where the
  idle limit was removed. The public server still has it.
- **Fix:** Answer 404 with `-32001` when a session id is present but unknown; keep 400 for a missing id. Do not evict
  a session whose event stream is open.

### SCR-B10: The MCP Inspector mixes up saved stdio servers that share a command
- **Severity:** Medium   - **Status:** CONFIRMED (traced)
- **Where:** `src/renderer/editors/mcp-inspector/McpConnectionStore.ts` (`save`, `findByConfig`);
  `McpInspectorEditorModel.ts:176-186`
- **Trigger -> result:** Connect to `npx -y server-a`, then to `npx -y server-b`. No second entry is saved. The first
  entry gets the new name but keeps the arguments of `server-a`, so picking "server-b" starts `server-a`. `npx`,
  `node`, `uvx` and `docker` start most stdio servers, so this is the normal case.
- **Why it happens:** `findByConfig` compares only `command` for stdio, and the update writes only `name` and
  `lastUsedAt`.
- **Fix:** Include `args` in the identity. In `load()`, keep the promise instead of setting `_loaded` before the read;
  otherwise a save during the first load works on an empty list.

### SCR-B11: A transport warning kills a working MCP client connection and leaks it
- **Severity:** Medium   - **Status:** CONFIRMED (traced through SDK 1.32.2)
- **Where:** `src/renderer/editors/mcp-inspector/McpConnectionManager.ts:128-139, 196-204, 288-301`; also used by
  `src/renderer/api/mneme-connection.ts:140-171`
- **Trigger -> result:**
  1. A stdio server prints one line that is not JSON. The inspector goes to "error", clears its tools and history, and
     `getClient()` returns null, although the connection works. **Connect** then starts a second process and nothing
     closes the first.
  2. The Mneme event stream drops for a moment. The SDK reports it through `onerror` and retries on its own. The
     manager opens a new client as well and never closes the old one. The old client's notification handlers are not
     guarded by the generation, so document watchers can fire twice.
- **Why it happens:** `onerror` is treated as "connection lost", but the SDK calls it for recoverable problems too.
  `connect()` closes the previous client only for `connected` and `connecting`, not for `error`.
- **Fix:** Close the previous client in every state. Change the status only on `onclose` or a failed `connect()`, and
  show `onerror` text as a warning. For HTTP, treat "Maximum reconnection attempts" as lost. See SCR-5.

### SCR-B12: Two first requests start two private MCP servers; the first one then refuses everything
- **Severity:** Low   - **Status:** CONFIRMED (traced; the time window is short)
- **Where:** `src/main/mcp/private-session-endpoints.ts:138-158`; the same gap in
  `src/main/mcp-http-server.ts:154-186`
- **Trigger -> result:** MCP is off (the default) and a board service asks for two agent endpoints at once. Both
  callers pass the guard and wait in `loadSdk()`, and both listen. `server` points to the second one, so requests to
  the first URL fail the `Host` check with 403, and that listener is never closed. In the public server the second
  `setMcpEnabled` never settles.
- **Why it happens:** `startPromise` is assigned after `await loadSdk()`. The backlog (`backlog.md:55`) knows the
  stop-during-start half of this gap, not the double start.
- **Fix:** Assign `startPromise` before the first `await`, with `loadSdk()` inside it. SCR-4 fixes both servers at
  once.

### SCR-B13: Smaller confirmed bugs
- **Severity:** Low   - **Status:** CONFIRMED (traced)
- `ai-vision/root.ts:274`: `script.execute(code, "<closed page id>")` runs the code with `page` undefined instead of
  refusing the id. The same happens for a page without an editor, although the `call` tree supports such pages.
- `AutoloadRunner.ts:78-100`: two quick clicks on the reload button load the scripts twice. The first context is
  overwritten and never disposed, so every event handler fires twice until the window reloads.
- `ScriptRunner.ts:77-79`: the result page is found by the *editor* id after the run. If the script navigated its page
  or the user closed it, the output opens in a loose new tab instead of beside the page. Keep the page id from the
  start.
- `api/mcp/request-log.ts:34-47`: the last 200 results are kept whole, screenshots included, so an agent that takes
  screenshots can hold hundreds of megabytes in the renderer. Replace image data with its size.
- `McpToolsModel.ts:46`, `McpResourcesModel.ts:42-43`, `McpPromptsModel.ts:37`: only the first page of a list is read;
  `nextCursor` is ignored, so tools of a large server are missing without a sign.
- `McpInspectorEditorModel.ts:146`: stdio arguments are split on spaces, so a quoted Windows path with a space breaks.
- `main/worker-host.ts:143-207`: a worker that calls `process.exit()` never settles `app.runAsync`, and a worker in a
  long loop goes on after its window closes. Handle `exit`, and stop workers when their window is gone.
- `ai-vision/root.ts:278`: `script.execute` always runs with origin `agent`. A board that uses it gets its pages
  marked "opened by agent", against the rule in `script-origin.ts:12-15`.

## Refactorings

### SCR-1: Make `ui` a context property and remove the global
- **Priority:** P1   - **Effort:** S
- **Where:** `ScriptContext.ts:78-141, 218-224`; `script-globals.ts:3-35`
- **Problem:** The save and restore of `globalThis.ui` causes SCR-B1. It is also the hardest part of `ScriptContext`
  to understand, and `aiCall` pays for it on every `call`.
- **Refactor:** `callableUi` is already a lazy proxy: nothing opens until a member is read. Add `readonly ui` to the
  context and the row `["ui", "ui"]` to `SCRIPT_GLOBALS`; both prefixes are generated from that list. Delete
  `previousUiDescriptor`. Move `initializeUiFacade` and `installConsoleForwarding` to a `ScriptUiSession` class
  (facade, page id, console).
- **Payoff:** The bug class is gone, scripts can overlap safely, and one file loses about 100 lines.
- **Risk / contracts:** A script that declares its own `const ui` would now fail, as `const page` does. To avoid that,
  put the prefix in an outer function around the script body. Autoload modules get `ui` through the module prefix.

### SCR-2: One script compiler for the renderer and the main process
- **Priority:** P1   - **Effort:** M
- **Where:** `script-engine.ts` (whole file); `src/main/mcp/ai-vision/main-script.ts:57-117`
- **Problem:** Two copies of "return the last expression", with different heuristics and different bugs (SCR-B2,
  SCR-B8).
- **Refactor:** `src/shared/script-compiler.ts` with `compileScriptBody(code): string`. Parse with `acorn` (top-level
  `await` and `return` allowed). If the last top-level statement is an expression, put `return (` and `)` around
  exactly that range. If there is a top-level `return`, or parsing fails, use the code unchanged, so the engine
  reports the real syntax error. Both executors keep only their scope and their timeout. Load the parser on demand, as
  `sucrase` is.
- **Payoff:** Two bugs fixed, about 120 lines of regex removed, one place to change.
- **Risk / contracts:** `acorn` is only a transitive dependency today and must be declared. Scripts that returned
  `undefined` by accident will now return a value.

### SCR-3: One registry for calls that outlive their request
- **Priority:** P1   - **Effort:** M
- **Where:** `ai-vision/root.ts:255-324`; `ai-vision/attention.ts:88-114`; `call-tools.ts:112-177, 252-274`
- **Problem:** Only `script.execute` can return "still running, ask later". Every other slow call depends on one of
  five separate timeout rules and loses its result when none applies (SCR-B6). A generic dialog `pending` also drops
  the result of the blocked action.
- **Refactor:** A renderer class `PendingCallRegistry` that owns run ids, expiry after completion, delivery and the
  dialog race. `aiCall` uses it for every path: after 25 s, or when a dialog opens, return `{ pending, runId }`.
  `script.result(runId)` reads any of them. Declared long waits, which the test runner needs, keep their bridge
  timeout from the policy table.
- **Payoff:** No forwarded call can lose its result. SCR-B5 is fixed in one class. New slow members need no policy
  row.
- **Risk / contracts:** Agent-visible: more calls can return `runId`. Update the `call` description, the scripting
  guide and `src/test-host/`. Keep the current marker shape (`pendingScriptMarker`).

### SCR-4: One loopback MCP server class for the public and the private endpoint
- **Priority:** P2   - **Effort:** M
- **Where:** `src/main/mcp-http-server.ts:53-215`; `src/main/mcp/private-session-endpoints.ts:43-218`
- **Problem:** The earlier round shared the sessions (`McpSessionHost`), but request routing, `Host` and `Origin`
  checks, start, stop and error replies still exist twice. SCR-B9 and SCR-B12 are present in both copies.
  `McpSessionHost` also has options that only record how the copies differed (`tieRule`, `caseMode`,
  `arguments.length`).
- **Refactor:** `src/main/mcp/LoopbackMcpServer.ts` owns listen, stop, the start guard, checks, routing and replies.
  It takes `{ port, authorize(req): owner | undefined, admit(owner) }`. The public server passes "always allowed" and
  evicts the oldest session; the private one passes the token lookup and its limits. Drop the difference options. Move
  the status readers that `main-services.ts` needs to a small `mcp-status.ts`; this also removes the only import cycle
  in this area (six files).
- **Payoff:** Security and session rules are written once; about 150 lines fewer.
- **Risk / contracts:** Keep the public port, the 401/403 replies and the "no idle limit" rule for private sessions.

### SCR-5: Give each MCP client connection its own object
- **Priority:** P2   - **Effort:** M
- **Where:** `McpConnectionManager.ts` (whole file; `connect` is 124 lines)
- **Problem:** One class mixes the current connection, the retry timer, status and subscriptions. It protects itself
  with a generation counter, a `_disconnecting` flag and status checks, and still leaks (SCR-B11). It also lives in
  the MCP Inspector folder although `api/mneme-connection.ts` depends on it.
- **Refactor:** `McpClientConnection` (one client and transport, `open`, `close`, events that stop after `close`) and
  `McpConnectionManager` (status, retry, subscriptions), which always closes the old connection before it opens the
  next. Put both in `src/renderer/api/mcp-client/`.
- **Payoff:** "Late callback from an old client" cannot happen; the guards go away; an `api/` → `editors/` import
  disappears.
- **Risk / contracts:** Keep the status values shown by the inspector and by Mneme.

### SCR-6: Finish moving path rules into the call policy
- **Priority:** P2   - **Effort:** S
- **Where:** `call-tools.ts:122-143` (`BLOCKING_RENDERER_PATHS`, the `.editor.app` regex); `attention.ts:93` (the
  `script.execute` text match); `board-host-rpc.ts:112` (`EVENTS_WAIT_PATH`)
- **Problem:** Guardrail 10 says no transport keeps a path list of members. Four remain, each with its own matching
  rule.
- **Refactor:** Add these paths to `ai-vision-call-policy.ts` as rows with a full path, and let `classifyCall` return
  `{ bridgeTimeoutMs, ownsPendingState, movesEventCursor }`. Do it together with SCR-3, which removes most of the
  need.
- **Payoff:** One table answers how the transport treats a path.
- **Risk / contracts:** Timeouts must not get shorter.

### SCR-7: Split the sidebar panel node by panel kind
- **Priority:** P2   - **Effort:** M
- **Where:** `src/renderer/scripting/ai-vision/page-panels.ts:101-324`
- **Problem:** `PagePanelNode` is Explorer, Search, Boards and Git in one class. Every getter tests the owner with
  `instanceof`, and each kind is spread over five places (state, kind, elements, members, methods). 46 lines are
  longer than 200 characters. A new panel kind means editing all five.
- **Refactor:** A folder `ai-vision/panels/` with one node class per kind that holds its rows, elements, `state` and
  methods, on a small `PagePanelNodeBase`. `PagePanelsNode` picks the class. The `.d.ts` file already has these
  interfaces, so each class can say `implements`.
- **Payoff:** One file per panel; the compiler checks it against the script types.
- **Risk / contracts:** Kind names, member order and error texts are agent-visible; keep them.

### SCR-8: Stop writing member lists in five Markdown places
- **Priority:** P2   - **Effort:** S
- **Where:** `doc/architecture/scripting.md` (facade table and per-member paragraphs);
  `assets/guides/agents/scripting/editor-facades-and-examples.md`; `assets/editor-types/`; the 13 facades without
  `implements`
- **Problem:** See the table in the Summary. No check compares these lists with the code.
- **Refactor:**
  1. In `doc/architecture/scripting.md`, name the facade, its model and its `.d.ts` file, not its members.
  2. In agent guides, keep recipes and link to `$help` for members.
  3. Ignore `assets/editor-types/` in git, because `vite.renderer.config.ts` writes it on every start and build. One
     file has no source in `api/types/`: `board-source-context.d.ts`, a hand-kept mirror of
     `src/shared/board-source-context.ts`. Give it a source first, or drop it.
  4. Add `implements I…Editor` to the 13 facades (About, FileDiff, Grid, Html, Image, Link, LogView, Markdown,
     McpInspector, Mermaid, Svg, Text, Video). The describe check compares a facade with its table, not with its
     `.d.ts`.
- **Payoff:** A new member needs 3 code edits, one user guide page and What's New.
- **Risk / contracts:** Confirm that packaging runs the renderer build before it copies assets. Some facades may need
  a type fix to satisfy the interface.

### SCR-9: Make the MCP Inspector strict
- **Priority:** P2   - **Effort:** S
- **Where:** `ToolsPanel.ts` (23 errors), `ResourcesPanel.ts` (20), `PromptsPanel.ts` (14), `ToolArgForm.ts` (1);
  `LogViewEditor.ts` (2)
- **Problem:** The 58 errors have one cause, not 58. The panels declare child views as `X | undefined`, create them in
  `onMount`, and use them in callbacks that run only after mount. The three panels also repeat the same sidebar,
  splitter and detail code.
- **Refactor:** Create the parts in field initializers or the constructor, as `LogBodyView` and `TextInputDialogView`
  do; then the fields are `readonly` and never undefined. Extract one `McpSidebarLayout` (header with count, list
  host, splitter, detail host) for the three panels. Add `editors/mcp-inspector` and `editors/log-view` to
  `typecheck-strict.mjs`.
- **Payoff:** Two more strict folders and about 100 lines less.
- **Risk / contracts:** Keep the `data-name` values; agents and UI tests use them.

### SCR-10: One guide index in the main process
- **Priority:** P3   - **Effort:** S
- **Where:** `src/main/mcp/server-factory.ts:27-30`; `src/main/mcp/ai-vision/main-root.ts:246-249`;
  `src/main/board-host/rpc/main-owned-call.ts`
- **Problem:** Each MCP session builds two guide indexes, each with its own page cache, and boards use a third. After
  a search each cache holds the whole corpus, and up to 500 sessions are allowed.
- **Refactor:** A module-level `getMainGuideIndex()`, as the renderer has in `guides/index.ts`. Only the `onGuideRead`
  hook stays per session.
- **Payoff:** Less memory and a faster first search.
- **Risk / contracts:** None; pages are re-read when their modification time changes.

## Small items

- `ai-vision/call-limits.ts`: a re-export with no importer; delete it and move its comment to
  `shared/ai-vision-call-limits.ts`.
- `LogEntryWrapper.ts:95` (`LogEntryWrapper`) and `log-entry-types.ts:121` (`isLogEntry`) have no users.
- `McpRequestView.ts:20-22` names removed tools (`create_page`, `set_page_content`, `open_url`). It also formats the
  full JSON of a collapsed row on every update.
- `attention.ts:156` deep-copies every entry of every Log View on each `call`; read the entries without copying.
- `register-tools.ts:4-8`: the comment describes a pass-through for "~30 of the tools"; only `call` exists.
- `mcp-http-server.ts:19-31` and `mcp-session-host.ts:23-33` carry the same comment; keep the second.
- `identityIndex: 0` in the facades repeats the default; remove it.
- `TextEditorFacade.openScriptInTab` and `ScriptPanelView.openInTab` pass the same callbacks; move them to
  `script-library-actions.ts`.
- `copyLogValue` (`LogViewEditor`), `copyValue` (`GridEditorFacade`) and `cloneWithoutUndefined` (`tools.ts`) are
  near-equal JSON copies; share one.
- `ImageEditorFacade.setAnnotationColor` and `setAnnotationWidth` repeat checks that `ImageAnnotationModel` already
  does; the tool, color and width names are also typed again in `IMAGE_ELEMENTS` instead of read from
  `annotation-palette.ts`.
- `McpResourcesModel` keeps "static" and "template" reads as two sets of fields with doubled branches; one
  `ResourceReadSlot` used twice is enough.
- `PageWrapper` takes `releaseList` only to pass it to the grouped page's wrapper; nothing there registers a release.
- `WorkerRunner.ts` casts every channel name with `as unknown as never`; add the worker channels to the typed IPC map.
  If `sendMessage` throws (data that cannot be cloned), its four listeners stay registered.
- `ScriptPanel.ts:46-53`: the first edit within 300 ms after a restore is not saved, because `skipSave` covers it.
- `library-require.ts:61,101` and `ScriptContext.ts:173,202` test "inside the library" with `startsWith` and no
  separator, so `C:\lib2` counts as inside `C:\lib`.
