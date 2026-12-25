# US-2630: MCP Inspector arguments, MCP server restart

Epic: [EPIC-284](../../epics/EPIC-284.md). Findings: SCR2-B5, SCR2-B7 (MCP parts) and the MCP small items of
[report 07](../../reviews/code-review-2026-12-24/07-scripting-agent-surface.md).

## Goal

The MCP Inspector sends arguments with the type that the schema asks for and shows failures. Turning MCP off and on ends with the last wish. The renderer knows how much time a call really has.

## Background (verified, with causes)

- **Argument types.** `McpToolsModel.callTool` and `ToolArgForm.getSchemaType` each read only a plain `type` string. `["integer","null"]`, `anyOf` with null and `$ref` are
  sent as text. A number field with `abc` becomes `NaN`, which JSON writes as `null`. An `enum` of numbers never shows the selection (`items.find(item.value === props.value)`
  compares a number with a string).
- **Only the form calls tools.** `McpInspectorFacade` has no `callTool` and no `selectTool`. Callers of `McpToolsModel.callTool`: the button and Ctrl+Enter in `ToolsPanel.ts`.
- **What the SDK lets through** (`ToolSchema`): `required` is a string list; each value of `properties` is an object or an array. `true` or `null` as a whole property makes `tools/list`
  fail (shown by the list error below). Inside `anyOf`, `$defs` and so on anything can occur.
- **Structured result.** `McpToolsModel.callTool` keeps only `content`. A result with only `structuredContent` shows nothing.
- **Audio.** `ToolResultView` draws nothing for it, and `copyToolResultContent` gives scripts `{ type: "text", text: undefined }`.
- **Templates.** `expandUriTemplate` replaces `{x}` with the raw value. Nothing is encoded. `{?q}` shows a field named `?q` and drops the `?` in the URI.
- **List failures.** `McpResourcesModel.loadResources` turns any error into an empty list. `loadTools` and `loadPrompts` have no `onError`. All three lists are requested even when the
  server does not declare the capability.
- **Locked file.** `McpConnectionStore.save` / `delete` reject when `mcp-connections.json` is locked (`readJsonData` throws); `autoSaveConnection` and `deleteSavedConnection` do not catch.
  A failed debounced write is swallowed. Connecting itself does not depend on the file.
- **Restart.** In `mcp-http-server.ts`, `httpServer` stays set until the close ends, so `startMcpHttpServer` called during a stop returns at once: off, on leaves MCP off.
  A second case: off, on while a start is running joins that start, and the queued stop then wins. Every window sends `setMcpEnabled` (`settings-effects.ts`, `applyMcp`), so the
  last message holds the last state of the setting.
- **Other services.** `startMneme` / `stopMneme` use `SidecarProcess` (kill is synchronous, start joins `pending`). That does not fit an async close. The existing helper that fits is
  `SerialQueue` (`src/shared/serial-queue.ts`).
- **Remaining time.** `call-tools.ts` computes `pendingAfterMs: pendingAfterFor(bridgeTimeoutMs)` (25000, or the declared limit minus 2000) before `requestRenderer` runs.
  `requestRenderer` (`src/main/ipc/renderer-rpc.ts`) spends W ms in `waitForWindow`, then gives its timer `30000 - W`. The renderer (`call-command.ts`) subtracts only its own time.
  With W > 5000 the renderer answers "pending" after main has already failed with "Request timeout".
- **Comments and code.** `register-tools.ts` describes a pass-through that does not exist. The session-leak comment is in both `mcp-http-server.ts` and `mcp-session-host.ts`.
  `handleExisting` branches on `arguments.length >= 4`; passing `body` when it is `undefined` is the same as omitting it, so the branch is not needed.
- **Test app.** `TestModeMcp.apply` (`src/main/test-mode/mcp.ts`) forces `enabled = true`. A UI test cannot turn the server off. Do not change this.

## Implementation plan

Order: tests first (see Tests), then 1 to 8.

### 1. New `src/renderer/editors/mcp-inspector/argument-schema.ts` (owner of the argument rules; pure, no imports from the views)

```ts
export type ArgumentKind = "string" | "number" | "integer" | "boolean" | "object" | "array" | "enum" | "null";
export type EnumValue = string | number | boolean | null;
export interface ArgumentType { kind: ArgumentKind; nullable: boolean; label: string; values?: readonly EnumValue[] }
export function readArgumentType(schema: unknown, root: unknown): ArgumentType;
export function argumentValue(type: ArgumentType, text: string): unknown;
export function enumText(value: EnumValue): string; // JSON.stringify(value)
```

`readArgumentType` never throws and always ends: a set of the `$ref` strings on the current path, a depth limit of 16 and a total budget of 200 visited nodes. Over a limit, a cycle,
or anything that is not a plain object (`true`, `false`, array, `null`) is "unknown". Unknown at the top is `{ kind: "string", nullable: false, label: "string" }`.

Read one node in this order:
1. `enum` (array) or `const`: all values primitive and at least one not `null` → `enum` with these values, duplicates removed; `nullable` when `null` is one of them.
   Only `null` → `null`. Empty or with objects → unknown.
2. `type` string or list: drop `"null"` (sets `nullable`); unknown names → unknown; `integer` + `number` → `number`; one name left → that kind; none left but null → `null`;
   two or more real types → `string` with `label` = the names joined with ` | `.
3. `$ref` starting with `#/`: follow the JSON pointer in `root` (`~1` → `/`, `~0` → `~`). Covers `$defs` and `definitions`. Any other ref → unknown.
4. `anyOf` / `oneOf`: read each branch. A `null` branch sets `nullable`. Any unknown branch → unknown. All `enum` → one `enum` with all values. One common kind (or integer + number → number)
   → that. Otherwise `string` with the joined label.
5. `allOf`: ignore unknown branches. All others of one kind → that. Otherwise unknown.

`label` = the declared type names (without `null`) joined with ` | `; an `enum` without a declared type is `enum`; add ` | null` when nullable. No translated text.

`argumentValue(type, text)` (`text` is not empty):

| kind | sent |
|---|---|
| number, integer | `"null"` and nullable → `null`. Else `Number(text.trim())` when the trimmed text is not empty and the number is finite; a plain integer literal (`/^[+-]?\d+$/`) that is not a safe integer, and all other text → the text as typed |
| boolean | `"true"` → `true`, `"false"` → `false`, else text |
| object, array | `tryParseJson<unknown>(text, text)` (broken JSON is sent as text, as today) |
| enum | the value in `values` with `enumText(v) === text`, else text |
| null | `"null"` → `null`, else text |
| string | text |

### 2. `McpToolsModel.ts`

- `callTool`: replace the `propType` chain.
  ```ts
  for (const [key, text] of Object.entries(ts.toolArgs)) {
      if (!text) continue;
      args[key] = argumentValue(readArgumentType(tool.inputSchema.properties?.[key], tool.inputSchema), text);
  }
  ```
- `onSuccess`: build `content` with a module function `shownContent(result)`:
  - keep `text`, `image`, `resource`, `resource_link`;
  - any other block (for example `audio`) → `{ type: "text", text: JSON.stringify({ type, mimeType, base64Length: data?.length }, null, 2) }`;
  - if the list is empty and `result.structuredContent` is there → one text item `JSON.stringify(result.structuredContent, null, 2)`.
  This fixes the view and the script snapshot together; no `.d.ts` change.
- `loadTools`: add `onError: (error) => this.session.onListError("tools/list: " + errMessage(error))`.

### 3. `ToolArgForm.ts`

- Delete `getSchemaType`; `ArgEntry` gets `type: ArgumentType` = `readArgumentType(schema, props.schema)`. `JsonSchemaProperty` keeps `description` and `default` only.
- Type text = `type.label`. Control key from `type.kind`: `boolean`, `enum`, `number` (number, integer), `code` (object, array, or code-like name), else `text`. `codeProps` takes the kind.
- Enum items: `type.values.map(v => ({ value: enumText(v), label: typeof v === "string" ? v : enumText(v) }))`. The stored argument text is `enumText(v)`.
- Placeholder: `default` that is a string as it is, `undefined` → `""`, else `JSON.stringify(default)` (today an object shows `[object Object]`).
- `value: Object.hasOwn(props.args, name) ? props.args[name] : ""` (an argument named `constructor` must not read the prototype).

### 4. Resource templates: `McpResourcesModel.ts`

Use the SDK's `UriTemplate`, loaded at run time like the client in `McpConnectionManager.loadSdk` (it is a packaged `dependency`; the path resolves to `dist/cjs` through the `./*` export):

```ts
const { UriTemplate } = require("@modelcontextprotocol/sdk/shared/uriTemplate.js") as typeof import("@modelcontextprotocol/sdk/shared/uriTemplate.js");
```

- `extractTemplateParams`: `[...new Set(new UriTemplate(t).variableNames)]`; a template that cannot be parsed → `[]`.
- `expandUriTemplate`: `expand(variables)` with only the arguments that are not empty; parse error → the template unchanged.
- Keep both function names and their callers.

### 5. List failures

- `McpSession.ts`: `onListError: (message: string) => void = () => {};`.
- `McpInspectorEditorModel.ts` constructor: `this.session.onListError = (message) => { if (!this._disposed) this.state.update(s => { s.errorMessage = message; }); };`
  The existing warning bar and `editor.errorMessage` show it.
- On `"connected"`: request all three lists as before (a server can offer tools without declaring them). Report a failed list only when the server declares that capability; error `-32601` is never
  reported. `McpSession.listFailure` / `reportListFailures` own this rule. Without it, a tools-only server would show a
  resources error (the stdio server in the tests answers `{}` to every other method).
- `McpResourcesModel.loadResources`: each `.catch` returns the empty list; unless `(error as { code?: unknown }).code === -32601` (templates not implemented) it also records
  `"resources/list: …"` or `"resources/templates/list: …"`. In `onSuccess` call `onListError` with the recorded messages joined by `"; "`.
- `McpPromptsModel.loadPrompts`: same `onError` as tools.
- `src/renderer/api/types/mcp-inspector-editor.d.ts`: `errorMessage` comment: "Connection error, a transport warning, or a failed list request (empty when none)."
  `assets/editor-types/` is regenerated by the build; include the changed copy.

### 6. Locked connections file

- `McpConnectionStore.ts` (owner of the file; helpers from `api/data-file-report.ts`, no new ones):
  - `ensureLoaded` catch: `reportLocked(await appFs.dataFileName(FILE_NAME))`, then rethrow (keep the `_loading` reset).
  - `writeLater`: replace the empty catch with `reportSaveFailed(await appFs.dataFileName(FILE_NAME), error)`. `write` itself still rejects for the data flusher.
- `McpInspectorEditorModel.ts`: `autoSaveConnection` and `deleteSavedConnection` catch the store rejection (already reported; comment that). `autoSaveConnection` then still sets
  `connectionName`. The connection is not affected.

### 7. MCP server start and stop: `src/main/mcp/mcp-http-server.ts`

```ts
// Every window sends the setting, and a close takes time: one change at a time, in arrival order, so the last wish wins.
const lifecycle = new SerialQueue();
export function setMcpEnabled(enabled: boolean, port?: number): Promise<void> {
    return lifecycle.run(() => enabled ? startServer(port) : stopServer());
}
export function stopMcpHttpServer(): Promise<void> { return lifecycle.run(stopServer); }
```

- `startServer(port)`: `if (httpServer) return;` then the body of today's `listen`. `stopServer`: today's `stopMcpHttpServerInternal` without the `startPromise` wait.
- Delete `startPromise`, `startMcpHttpServer`, the `coalescePendingCall` import and their comments. Update the name in the comment of `sdk.ts`.
- `mcp.port` while the server runs stays without effect (unchanged).

### 8. Remaining time, small items, documents

- `src/ipc/renderer-rpc.ts`: `pendingAfterMs?: number` → `pendingAtMs?: number` ("Time (`Date.now()`) at which the renderer answers \"pending\"").
- `call-tools.ts`: `pendingAtMs: Date.now() + pendingAfterFor(bridgeTimeoutMs)`. Main's 30 s clock starts at this moment, so the wait for a window, IPC and startup restore are all counted.
- `call-command.ts`:
  ```ts
  const pendingAt = typeof params?.pendingAtMs === "number" && Number.isFinite(params.pendingAtMs) ? params.pendingAtMs : startedAt + DEFAULT_PENDING_AFTER_MS;
  return aiCall(request, seenKinds, eventCursor, params?.collectAgentTips === true, Math.max(0, pendingAt - Date.now()));
  ```
- `doc/architecture/scripting.md` (near line 831): `pendingAfterMs` → `pendingAtMs`, an absolute time.
- `register-tools.ts`: delete the first doc comment. `mcp-http-server.ts`: delete the session-leak paragraphs, keep the `MAX_SESSIONS` line.
- `mcp-session-host.ts` `handleExisting`: `await record?.transport.handleRequest(req, res, body);` for every case.
- `doc/architecture/key-files/editors.md`: row for `argument-schema.ts`.
- `assets/guides/screens/mcp-inspector.md`: under Tools and Resources, say that arguments are sent with the schema's type (other text as typed), and that template values are URL-encoded.
- `doc/tasks/backlog.md`: add "`mcp.port` changed while the server runs has no effect until MCP is turned off and on" and "`mcp-connections.json`: each window keeps its own copy and the
  last write wins". The history without a limit is already there ("Not measured: Log View and MCP Inspector history").

## Edge cases

| Case | Result |
|---|---|
| `""` | argument omitted (a required empty string cannot be sent; unchanged) |
| `abc` or blank spaces in a number field | sent as that text, never `null` or `0` |
| `9007199254740993` | sent as text, all digits kept |
| Big integer inside a JSON object field, or in a schema `enum` | loses precision (JSON parse); accepted |
| Broken JSON in an object field | sent as text |
| `false` | string field: `"false"`; object field: `false`; boolean: checkbox |
| Untouched checkbox | omitted; touched and cleared → `false` |
| Recursive `$ref`, `true`/`false`/array/`null` as a branch | text field |
| `type: "null"` | text field; `null` typed sends `null` |
| Union of two real types | text field, label `integer \| string`, sent as text |
| `enum: [1, "1"]` | two rows with the same label; each sends its own value |
| Template value with `/` in `{name}` / in `{+path}` | `%2F` / kept |
| Value typed already encoded (`%20`) | encoded again, as RFC 6570 says |
| `{a,b}` without an operator, `{/a,b}` | the SDK joins with `,` without encoding or `/`; accepted |
| Off, on, off while a start runs | three queued steps; MCP ends off |
| Start fails (port in use) | that caller gets the error; the queue goes on |
| Window wait longer than the pending time | the call answers "pending" at once and is read with `script.result` |

## Concerns (decided)

- **Nullable field and the text `null`:** in number fields it sends `null` (it is not a number, and as text no server takes it). In string fields it stays the text.
- **No cap for structured content:** text content has none either.
- **Audio** is described as text, not played. **History limit:** backlog.
- **Lock notice appears twice** (opening the page, then saving) when the file stays locked: each names a failed action. No flag.
- **Restart has no UI test** (test mode forces MCP on). The dev app is shared by agents: do the live check only when no other agent uses it; ask the epic owner.

## Tests

All new tests go into `integration-test/tests/tools/mcp-inspector/mcp-inspector.test.mjs`. Generalize `startMarkdownServer` into `startJsonServer(capabilities, results)` (loopback, port 0,
records each request; a result function may return `{ error }`). Run each on the unfixed code first and record both results here.

| Test name | Steps | Unfixed → fixed |
|---|---|---|
| `inspector arguments are sent with their schema types` | One tool with: `count` anyOf int/null, `ratio` `["number","null"]`, `bad` integer, `big` integer, `level` integer enum [1,2,3], `size` `$ref` to `$defs` integer, `loop` `$ref` cycle with null, `tags` anyOf array/null, `when` anyOf integer/string. Fill through `[data-name="mcp-arg-<name>"]` (`abc` in `bad`, `9007199254740993` in `big`, `12` elsewhere), choose `2` in `level`, click Call; read the server's `arguments`; read the type text of `count` and the selected text of `level`. | strings for count, ratio, size, tags; `null` for bad; rounded big; type `string`; no selection → `12`, `12`, `12`, array, `"abc"`, `"9007199254740993"`, `2`, `"12"` for loop and when; `integer \| null` |
| `a structured-only or audio tool result is shown` | Two tools: one returns `content: []` + `structuredContent`; one returns an `audio` block. Call each; read `editor.toolResult`. | empty / item without text → text item with the JSON |
| `resource template values are encoded and query expressions expanded` | Templates `test://files/{name}` and `test://search{?q}`. Select each in the sidebar, type `a b/c` and `x&y`, click `[data-name="mcp-read-resource"]`; read the server's `uri`. | `test://files/a b/c`, `test://searchx&y` → `test://files/a%20b%2Fc`, `test://search?q=x%26y` |
| `a failed resource list is shown as an error` | `resources/list` answers error -32603 `boom`, templates -32601. Connect; wait for `editor.errorMessage`. | stays `""` → contains `boom`, not `templates` |
| `a locked saved-connections file is reported and the connection works` (`requires: ["launch", "windows"]`) | Write `[]` to `<data>/mcp-connections.json` if missing (`dataPath(ctx)`), `ctx.restartApp()`, `lockFile(file, "None")`, open the inspector, connect to the fixture server. Expect `connected` and an alert (`ctx.app.ui.alerts.list()`) naming `mcp-connections.json`. Release the lock, close alerts. | no alert → alert |
| `a failed save of the saved connections is reported` (`requires: ["windows"]`) | Same file, `lockFile(file, "Read")`, connect to a new fixture URL; wait for an alert with `Could not save`. Release, close alerts. | no alert → alert |

- In `a paged tool list is read to its end` also expect `errorMessage` to be `""` (guards the capability gate).
- Monaco fields (`tags`): click the field, then type; if typing does not reach it, use the runner's way for Monaco text found in `tests/editors`.
- No existing test becomes wrong. The self-connection test keeps its textarea for `path`.
- **Server restart, live** (dev app, alone): call `script.execute` with
  `await app.settings.set("mcp.enabled", false); await app.settings.set("mcp.enabled", true);`. The call itself fails ("Server shutting down" or a closed connection). Then `pages.all`
  must answer again. Also with `false, true, false, true`. On unfixed code MCP stays off: an edit of any `src/main` file restarts the dev app and recovers.
- **Remaining time:** no test (it needs a window that takes more than 5 s to start and a call of about 30 s). Review the two changed lines.

## Acceptance criteria

- [x] Arguments follow the table in step 1; the form shows `integer | null` for a nullable integer.
- [x] Structured-only and audio results show text; template URIs are encoded and `{?q}`, `{+path}` expand (also check one template in a `npm run dist`-style build at epic end, or note it).
- [x] A failed list request and a locked or unwritable `mcp-connections.json` are visible; the connection works.
- [x] Off/on in quick succession leaves MCP on (live check).
- [x] `pendingAtMs` replaces `pendingAfterMs` everywhere.
- [x] `npm run typecheck`, `npm run lint` pass; new tests pass with 0 skipped.

## Test results

| Test name | Unfixed code | Fixed code |
|---|---|---|
| `inspector arguments are sent with their schema types` | failed: `count`, `ratio`, `size`, `tags` sent as text, `bad` as `null`, `big` rounded | passed, 0 skipped |
| `a structured-only or audio tool result is shown` | failed: content `[]` | passed, 0 skipped |
| `resource template values are encoded and query expressions expanded` | failed: `test://files/a b/c`, `test://searchx&y` | passed, 0 skipped |
| `a failed resource list is shown as an error` | failed: `errorMessage` stayed `""` | passed, 0 skipped |
| `a locked saved-connections file is reported and the connection works` | failed: no alert | passed, 0 skipped |
| `a failed save of the saved connections is reported` | failed: no alert | passed, 0 skipped |

Guards, run on the fixed code only: `a paged tool list is read to its end` and `a Markdown resource from an MCP server loads no local files` passed.

Live check of the server restart (dev app): `false, true` and `false, true, false, true` through `script.execute`. Each call lost its connection, `pages.all` then answered, and `mcp.enabled` stayed
`true`. It was not run on the unfixed code.

`npm run typecheck` and `npm run lint` pass. `npm run guides:check` reports one page over the size limit, `agents/browser-automation.md`, which this task does not change.

## Implementation notes

- Capability gate: all three lists are still requested (see step 5).
- `McpInspectorFacade.ts`: the summary of `errorMessage` also names a failed list request.
- The `tags` test field is typed key by key, because Monaco's text layer covers its input element.
- `UriTemplate` is loaded with `require`, as the SDK client is. `@modelcontextprotocol/sdk` is a `dependency`, the file is `dist/cjs/shared/uriTemplate.js`, and `electron-builder.yml` excludes only
  `.ts` and `.map` files there. A production build was not run.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/mcp-inspector/argument-schema.ts` | new: type reading and value conversion |
| `…/McpToolsModel.ts`, `ToolArgForm.ts` | use it; structured and audio content; list error |
| `…/McpResourcesModel.ts`, `McpPromptsModel.ts`, `McpSession.ts`, `McpInspectorEditorModel.ts` | templates, list errors, capability gate, store rejections |
| `…/McpConnectionStore.ts` | report locked and failed writes |
| `src/renderer/api/types/mcp-inspector-editor.d.ts` (+ `assets/editor-types/` copy) | comment |
| `src/main/mcp/mcp-http-server.ts`, `mcp-session-host.ts`, `register-tools.ts`, `sdk.ts` | queue, comments, `arguments.length` |
| `src/main/mcp/tools/call-tools.ts`, `src/ipc/renderer-rpc.ts`, `src/renderer/api/mcp/call-command.ts` | `pendingAtMs` |
| `doc/architecture/scripting.md`, `doc/architecture/key-files/editors.md`, `doc/tasks/backlog.md`, `assets/guides/screens/mcp-inspector.md` | documents |
| `integration-test/tests/tools/mcp-inspector/mcp-inspector.test.mjs` | six tests |

## Files that need no change

`ToolResultView.ts`, `ResourcesPanel.ts`, `ToolsPanel.ts`, `McpInspectorView.ts`, `McpConnectionManager.ts`, `src/main/ipc/renderer-rpc.ts`, `renderer-call.ts`,
`server-factory.ts`, `private-session-endpoints.ts`, `src/main/test-mode/mcp.ts`, `settings-effects.ts`, `mneme-service.ts`, i18n files (no new keys),
`integration-test/tests/core/mcp/mcp.test.mjs`.
