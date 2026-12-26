# 07 Scripting, the agent surface and MCP

Reviewed at commit `a1e2d0b09`. First round: [07](../code-review-2026-12-21/07-scripting-agent-surface.md).

## Summary

**Verdict: Good.** Clearly better than the first round, which said Mixed. The run-time core was the weak part then; now
it is the strongest part of this area. All 12 bugs B1 to B12 are really gone, and I found no High bug.

What is good:
- `src/shared/script-compiler.ts`: one parser for both processes. I ran 108 odd scripts through its real code: comments
  at the end, template literals, regular expressions, classes, async generators, TypeScript, `if` without braces,
  object literals. All give the documented result.
- `script-ui.ts` and `ScriptContext`: contexts are independent and may end in any order. Nothing is left on
  `globalThis`.
- `pending-calls.ts`: one owner for the run id, the race, the expiry and the reading. No path that I traced loses a
  result that the renderer had in time.
- MCP sessions: 404 for an unknown session, sessions with an open event stream stay, one start at a time.
- `.d.ts`, descriptors and facades agree: a script compared 607 members. The only real drift is SCR2-B2.

**The three biggest problems** (all older than the first round):
1. **The script panel works on a stale copy of a library script** and overwrites newer edits of the file (SCR2-B1).
2. **Members that only the `call` tree has are typed and documented for scripts** (SCR2-B2): `page.panels.explorer` is
   always `undefined` in a script, and `page.tab.highlight(...)` throws. The scripting guide shows both as examples.
3. **The Log View loses lines when another program appends to an open `.log.jsonl` file** (SCR2-B3).

## Coverage

- **Read in full:** the script engine and compiler, `script-ui`, `script-globals`, `ScriptContext`, `ScriptRunner`,
  `run-page-script`, `script-origin`, `script-utils`, `library-require`, `ScriptLibrary`, `AutoloadRunner`,
  `WorkerRunner`, `worker-host`, `script-library-actions`; `ai-vision/` root, call, attention, pending-calls,
  event-log, all page nodes, menus, most dialog adapters; `PageWrapper`, `PageCollectionWrapper`, `AppWrapper`,
  `AgentWindowView`, `EditorFacadeBase`, the facade registry, `UiFacade`, `LogEntryHandle`, the Grid, Log View, Text,
  Link, MCP Inspector and Board facades; `api/mcp/*`; `src/main/mcp/` except `types.ts` and `params.ts`;
  `ai-vision-call-policy`, `ai-vision-script-result`, `automation-timeouts`; `shared/guides/*`,
  `renderer/guides/board-guide-mounts`; the MCP Inspector models, connection classes and its Tools, Resources, Prompts,
  argument form and result views; `LogViewEditor`, `JsonlLogDocument`, `LogBodyView`, `GridOutputView`;
  `base/script-panel/*`; `assets/script-library/` (without `docx-to-markdown`), `assets/tool-template/`.
- **Skimmed:** `BoardInfoEditorFacade`, the tools, settings, capabilities and ui-guide namespaces, `manifest.ts`, the
  other Log View item views, the first 80 lines of the tool template guide.
- **Names compared by script only:** all of `api/types/*.d.ts` against 24 wrappers and facades and 16 namespaces.
- **Not opened:** `api-wrapper/browser/` (agent 06), `StyledTextBuilder`, `board-manifest-projection`, the bodies of
  the smaller facades (About, Env Vars, Git Tree, Html, Image, Markdown, Mermaid, Mneme, Svg, Toolset, Video), the MCP
  Inspector's `DisconnectedBodyView` and `ServerInfoPanel`, seven Log View dialog views.
- **Method:** no app was started. "Checked by running" means a small node script outside the repo that ran the real
  source.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| SCR-B1 | holds | `ui` is a context property. The forwarding of `console` never worked for top-level scripts; see Small items |
| SCR-B2, B8 | holds | One compiler; 108 scripts checked by running. Nothing runs twice |
| SCR-B3 | holds | The body is decoded once |
| SCR-B4, B5, B6 | holds | A cut script result keeps a `runId`; a running call is never removed; every forwarded call can answer "pending" |
| SCR-B7 | holds | `toScriptError` keeps the name and the script frames |
| SCR-B9, B12 | holds | 404 with `-32001`; `startPromise` is set before the first `await`. A stop/start gap is left (SCR2-B7) |
| SCR-B10, B11 | holds | Arguments are part of the identity; the old client is always closed |
| SCR-B13 | partly | A script whose page is closed during the run still opens its output in a loose tab (SCR2-B7) |

EPIC-252 (agent view of private pages): holds for every page node. Dialogs and notifications were not covered
(SCR2-B4). US-2461 (ai-vision 2.0.0, av-grid 2.16.0): no leftover of the old interfaces found in this area.

## Bugs

### SCR2-B1: The script panel edits an old copy of a library script and overwrites the file
- **Severity:** Medium - **Status:** CONFIRMED (traced) - **Origin:** older
- **Where:** `src/renderer/editors/base/script-panel/ScriptPanel.ts:42-51`;
  `src/renderer/scripting/script-library-actions.ts:60-69, 85-93`
- **Trigger -> result:** Select a library script in the panel. Click **Open in new tab**, change the script there and
  save. Back in the panel, F5 still runs the old text, and the panel shows no sign of it (`dirty` is false). Change one
  line in the panel and press Save: the edits from the tab are overwritten without a question. The same happens after a
  restart when the file was changed by any other program, because the panel restores its text from the cache.
- **Why it happens:** The panel copies the text of the file into its own state once. Nothing reads the file again:
  `libraryService` watches the library, but only the file list is refreshed. `saveScriptToLibrary` calls `fs.write`
  with no check of what is on disk now, against the rule that a changed file asks first. Also, `selectScript` replaces
  unsaved panel text without a question (Ctrl+Z still brings it back).
- **Fix:** Keep the text as last read. On a library change re-read the selected script when the panel is not dirty. On
  save compare the disk text first and ask, as `SourceSync` does for documents. Set `dirty = false` only if the text is
  still the text that was written. See SCR2-2.

### SCR2-B2: `highlight`, `elements` and `page.panels.explorer` do not exist in scripts, although typed and documented
- **Severity:** Medium - **Status:** CONFIRMED (traced; class members compared with the `.d.ts` files by a script)
- **Origin:** older
- **Where:** `src/renderer/scripting/ai-vision/page-panels.ts:335-372`; `page-tab.ts:30-96`; `page-compare.ts:25`;
  `page-editor-switches.ts:25`; `src/renderer/scripting/api-wrapper/EditorFacadeBase.ts:62-98`;
  `src/renderer/api/types/page-panels.d.ts:33-41`
- **Trigger -> result:** Run the examples of the user guide as a script.
  - `await page.tab.highlight("page-tab")` (`assets/guides/scripting/index.md:61`, `api/page.md:132`) throws
    `TypeError: page.tab.highlight is not a function`. The same for `page.panels.highlight` (`api/page.md:194`) and
    `app.pages.compare.highlight` (`api/page.md:246`).
  - `if (page.panels.explorer) { … listItems() … }` (`api/page.md:187`) does nothing: `explorer`, `search`, `boards`,
    `git`, `rest`, `archive` and `fileHistory` are always `undefined`.
  - `elements` and `highlight` are typed on nine editor interfaces (About, FileDiff, Html, Image, LogView, Markdown,
    Mermaid, Svg, Video), and no facade has them.
- **Why it happens:** These members exist only in the descriptor's `provide(name)`, which only the `call` resolver
  asks. A script gets the plain object. None of these classes says `implements I…`, so the compiler does not see it,
  and `describe-tables-check.mjs` does not pair the page nodes or the element members with their interfaces.
- **Fix:** Put the members on the objects (SCR2-1). In a script, `app.call("page.panels.explorer.items")` works today.

### SCR2-B3: The Log View drops lines that another program appends, and a parse error never goes away
- **Severity:** Medium - **Status:** CONFIRMED (checked by running the real class) - **Origin:** older
- **Where:** `src/renderer/editors/log-view/JsonlLogDocument.ts:89, 93-141`; `LogViewEditor.ts:155-166`
- **Trigger -> result:** Open a `.log.jsonl` file that a program writes, with a newline after each line as usual.
  1. Each time the program appends, the first new line is not shown. Lines "a", "b" open; the program adds "c": the
     view shows a, b. It adds "d" and "e" in one step: the view shows a, b, e.
  2. If the file is read while a line is half written, the view shows the parse error instead of the list. When the
     line is complete, the error stays and the completed line is not in the list until the page is opened again.
  3. If the file is written again from the start with the usual ids 1, 2, 3, the old entries stay on screen.
- **Why it happens:** The position is a line count. `"a\nb\n".split("\n")` has three parts, so the next read starts
  after the place where "c" is. "Existing lines did not change" is decided by the id of the first line only. The editor
  sets `error` when an incremental read fails, but never clears it. The backlog knows a related case (`backlog.md:931`,
  an old entry written over a changed line).
- **Fix:** Keep the text that was parsed. If the new text starts with it and that text ended with a newline, parse only
  the rest; otherwise parse everything. See SCR2-3.

### SCR2-B4: An agent sees the dialogs and notifications of a user's private page
- **Severity:** Medium (privacy) - **Status:** CONFIRMED (traced) - **Origin:** older; not covered by EPIC-252
- **Where:** `src/renderer/scripting/ai-vision/attention.ts:101-118, 161-181`; `ai-vision/dialogs/index.ts:89-105`;
  `ai-vision/dialogs/edit-link.ts:29-35`; `ai-vision/namespaces/ui-alerts.ts:33`; `ai-vision/event-log.ts:163`
- **Trigger -> result:**
  1. The user bookmarks the current page of an Incognito or Tor window. `dialogs[0].href` and `dialogs[0].linkTitle`
     give the agent the address and the title.
  2. While an agent works, the user edits and closes a page that was opened out of an Incognito page. The agent's next
     call of any path carries "Do you want to save the changes you made to <title>?" in its attention text. (Some of
     these pages already have a neutral title.)
  3. Error notifications about such a page (translation, site actions) are in `ui.alerts.list()`, and errors and
     warnings are pushed into the event feed.
- **Why it happens:** The rule is asked where a node starts from a page. A dialog and a notification have no link to
  the page that raised them, so nobody can ask. `collectLogViewAttention` in the same file (line 126) does skip private
  pages, so this is an omission and not a decision.
- **Fix:** SCR2-4. Until then, use the neutral text for all dialogs while a visible page is private:
  `windowScreenRefusal()` is exactly this test.

### SCR2-B5: The MCP Inspector sends nullable number, boolean and object arguments as text
- **Severity:** Low - **Status:** CONFIRMED (traced) - **Origin:** older
- **Where:** `src/renderer/editors/mcp-inspector/McpToolsModel.ts:87-102`; `ToolArgForm.ts:39-44, 177-190`
- **Trigger -> result:** A tool has an argument with the schema `{ "type": ["integer", "null"] }`, or
  `{ "anyOf": [{ "type": "integer" }, { "type": "null" }] }` as Python servers write `Optional[int]`. The form shows a text
  field, and the call sends `"5"`, not `5`. A server that checks types refuses the call; some servers convert it. The same
  for nullable booleans, lists and objects.
- **Why it happens:** The type is read only from a plain `type` string, once in the form and once more in `callTool`.
- **Fix:** One function `argumentType(schema)` in `McpToolsModel.ts` that takes the first non-null entry of a `type`
  list or of `anyOf` / `oneOf`, used by both places.

### SCR2-B6: Setting `columns` on a Log View grid changes nothing
- **Severity:** Medium - **Status:** CONFIRMED (traced) - **Origin:** older
- **Where:** `src/renderer/editors/log-view/items/GridOutputView.ts:64-73, 81-93`
- **Trigger -> result:** `const g = ui.show.grid(rows); g.columns = ["name"];` still shows all columns. `g.data = rows`
  with a new field does not show the field. With `ui.show.grid([])` that is filled later, no columns appear.
  `ui-log.d.ts:367` says "Setting updates the displayed grid in real time". The change appears only when the row is
  built again, for example after the page is reopened.
- **Why it happens:** `onUpdate` computes `initialColumns` again only when the entry id changes; the live setters keep
  the id.
- **Fix:** Also compute the columns again when `entry.columns` or the set of field names changes; saved widths are
  merged by key already.

### SCR2-B7: Smaller confirmed bugs
- **Severity:** Low - **Status:** CONFIRMED (traced, or checked by running where noted) - **Origin:** older
- `script-utils.ts:188-215`: a result with a `BigInt` inside, such as rows of a SQL driver, becomes the text `[Object:
  Array]`, so all data is lost. A `Map` or `Set` inside an object becomes `{}`. (Checked by running.) Use one replacer
  that writes a `BigInt` as text and a `Map` or `Set` as an array.
- `ScriptRunner.ts:83-86`: when the page is closed during the run, the output opens in a loose new tab. If the page was
  "session only", the new tab is not, so output made from private content is saved as a normal draft. Show no output
  page when the page is gone, or take the privacy at the start of the run.
- `mcp-http-server.ts:159-164, 190-212`: `startMcpHttpServer` returns at once while a stop is still running, because
  `httpServer` is set until the stop ends. Turning MCP off and on quickly leaves the setting on and the server off.
  Wait for a running stop first.
- `main/processes/worker-host.ts:89-107`: reading a property through the worker proxy (`await proxy.count`) throws
  `DataCloneError`, because `then` is proxied too. The guide says that every access works. (Checked by running.) Return
  `undefined` for `then` on the root, and read the value for a longer path.
- `LogEntryHandle.ts:140`: `progress.completeWithPromise(p)` with a `p` that fails raises an unhandled rejection, also
  when the script handles `p`. Use `then(done, done)`.
- `McpInspectorEditorModel.ts:129, 181-191`: a connection made while `mcp-connections.json` is locked gives an
  unhandled rejection. `McpResourcesModel.ts:43-46`: a failed resource list is shown as an empty list.
- `call-tools.ts:244-249` with `renderer-rpc.ts:122-134`: the renderer is told that it has 25 s, although the wait for
  a window that is still starting already used part of the 30 s. A slow call in the first seconds after a start can end
  in "Request timeout" and lose its result. Send the remaining time.

## Refactorings

### SCR2-1: Give scripts the same members as the `call` tree, and let the compiler check it
- **Priority:** P1 - **Effort:** M
- **Where:** `EditorFacadeBase.ts`, `ai-vision/page-tab.ts`, `page-compare.ts`, `page-editor-switches.ts`,
  `page-panels.ts`, `scripts/describe-tables-check.mjs`
- **Problem:** A member can live on the object or in `provide`, and only one of the two reaches scripts (SCR2-B2). 13
  facades and all page nodes have no `implements`, so the mistake is invisible. This is point 4 of the old SCR-8, now
  with a cause.
- **Refactor:** Real getters `elements` and `highlight` in `EditorFacadeBase` and in one small `ElementsNode` base for
  the page nodes; both call `createElements` as today. Real getters for the panel names in `PagePanelsNode`. Then add
  `implements I…` to each class. Keep `provide` only for values that the script API must not have. Do it with SCR-7,
  which splits the same file.
- **Payoff:** One place per member, and the compiler reports the next drift.
- **Risk / contracts:** The descriptor output for agents must stay the same.

### SCR2-2: The library script of the panel gets one owner
- **Priority:** P2 - **Effort:** S
- **Where:** `script-library-actions.ts`; `ScriptPanel.ts`; the callers `ScriptPanelView.ts:327-347, 402-415`,
  `TextPageKeymap.ts:23-25`, `TextEditorFacade.ts:221-255`
- **Problem:** `selectScript`, `saveScriptToLibrary` and `openScriptInTab` are free functions that take a state and an
  update callback. Three callers pass the same callbacks, and there are two types named `ScriptPanelState`. No object
  owns "this text belongs to that file", so SCR2-B1 has no natural place for its fix.
- **Refactor:** Methods `selectScript`, `save` and `openInTab` on `ScriptPanelModel`, with the last text read from disk
  beside `selectedScript`, and the reload on a library change. Callers call the model.
- **Payoff:** SCR2-B1 is fixed for the button, Ctrl+S and the facade at once; about 40 lines fewer.
- **Risk / contracts:** The saved panel state keeps its field names. Load the model's use of dialogs lazily, as now.

### SCR2-3: `JsonlLogDocument` compares text, not line counts
- **Priority:** P2 - **Effort:** S
- **Where:** `JsonlLogDocument.ts`; `LogViewEditor.ts:144-210`
- **Problem:** `lastLineCount`, the first-id test and the "append" result are three guesses about one question: is the
  new text the old text plus something? (SCR2-B3)
- **Refactor:** Keep `parsedText`. `sync(content)` returns "appended from N" or "all", and always the current error.
  The editor has one branch that sets `error` from the result.
- **Payoff:** Fixes SCR2-B3 and the backlog entry at `backlog.md:931`; about 30 lines fewer.
- **Risk / contracts:** `startsWith` on a large log costs less than the `split` that every append does today.

### SCR2-4: Dialogs and notifications know the page that raised them
- **Priority:** P2 - **Effort:** M
- **Where:** `src/renderer/api/dialogs/dialogs-state.ts`, `src/renderer/api/ui.ts`, `ai-vision/dialogs/`,
  `attention.ts`, `ui-alerts.ts`, `alert-watch.ts`
- **Problem:** SCR2-B4.
- **Refactor:** An optional `pageId` on a dialog and on a notification, set by the code that has a page (document
  questions, bookmark dialog, translation, site actions). One function `agentMayRead(pageId)` that uses
  `pageSessionPrivacy`. `DialogsNode.getAdapter` returns a neutral adapter for a private one: title "Private page", no
  text, `cancel` only.
- **Payoff:** The private-page rule has one test for all nodes, not only for page nodes.
- **Risk / contracts:** A dialog without a `pageId` stays readable, so every caller that a private page can reach must
  pass it.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| SCR-1, SCR-2, SCR-3 | done | Clean owners, no second path left |
| SCR-4 one loopback MCP server class | open | Still worth it, P2. Both files got the same two fixes in EPIC-261, which is the point of the merge |
| SCR-5 one object per MCP client connection | partly | The leaks are gone. The folder is still wrong (`api/` imports it from `editors/`). P3 now |
| SCR-6 path rules in the call policy | mostly done | Two path expressions left: `call-tools.ts:122` and `board-host-rpc.ts:113` |
| SCR-7 split the panel node by kind | open | 47 lines over 200 characters. Do it with SCR2-1 |
| SCR-8 member lists in Markdown | open | Point 4 is now SCR2-1. `assets/editor-types/` is still committed; all copies are equal today |
| SCR-9 strict MCP Inspector | open, S | I read all 58 places: **no real null**. Every one is a child view that is made in `onMount` and used only after it |
| SCR-10 one guide index in main | open, S | `server-factory.ts:28` and `main-root.ts:253` still build two indexes per session |

## Small items

- **Known, still open:** after `ui` is used, `console.log` of a top-level script does not reach the Log View
  (`backlog.md:297`). Checked by running: `script-globals.ts` binds `console` before the forwarding console exists. Two
  guide pages describe the feature and three `ui.preventConsole…` methods exist for it, so it never worked for the main
  case. Give the context one `console` object that looks for the facade at each call. S.
- `McpInspector`: a tool result with only `structuredContent`, or with `audio`, shows nothing. Template arguments are
  not URL encoded, and `{?q}` / `{+path}` templates are not expanded. The request history has no limit.
- TypeScript scripts: a `namespace` is dropped silently by sucrase, so its use fails with `ReferenceError`. A top-level
  `import` fails with "Cannot use import statement outside a module"; the message could name `require(...)`.
- `watchForPendingDialog` reports any dialog that opens during a call as the cause, also one that the user or another
  agent opened. The result is not lost, but the text "the action is waiting on a dialog" can be wrong.
- `assets/guides/scripting/script-library-and-workers.md:162`: `proxy.fs.readFile` returns `{ content, encoding }`, so
  the `JSON.parse(content)` in the example fails. Use `proxy.fs.read`.
- `assets/script-library/script-panel/xml/xlsx-sheet-to-csv.ts`: `page.grouped.title = …` has no effect; `title` is
  read-only.
- `ai-vision/call-limits.ts`: still a re-export with no importer. Move its comment to
  `shared/ai-vision-call-limits.ts`.
- `LogEntryWrapper.ts:95` and `log-entry-types.ts:121` (`isLogEntry`) still have no users.
- `register-tools.ts:4-8` still describes a pass-through for "~30 of the tools"; only `call` exists.
- `mcp-http-server.ts:21-32` and `mcp-session-host.ts:24-34` still carry the same comment; keep the second.
- `mcp-session-host.ts:60`: `arguments.length >= 4` is a hidden contract between two callers; `body === undefined` says
  it.
- `serializeArg` exists in `script-ui.ts:19` and `main-script.ts:39`; only the second gives text for a function or a
  symbol.
- `UiFacade.ts:55` names `installConsoleForwarding`, which is now `forwardingConsole` in `script-ui.ts`.
- `ScriptContext.ts:136, 165` and `library-require.ts:61, 101` still test "inside the library" with `startsWith` and no
  separator, so `C:\lib2` counts as inside `C:\lib`.
- `mcp.port` has no effect while the server runs; nothing restarts it.
