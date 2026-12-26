# US-2666: A toast does not block, and errors in plain words

Epic: [EPIC-291](../../epics/EPIC-291.md) (design section US-2666). Review findings M4, M5 and B6.7 of
[ai-vision review 2026-12-26](../../reviews/ai-vision-review-2026-12-26.md).

## Goal

`ui.notify` through the agent's `call` answers as soon as the toast is on screen. A value of the wrong type is refused
with the member, the expected type and the type that arrived. An error that crossed Electron IPC reaches the agent
without `Error invoking remote method '…': Error: `.

## Background

| Part | Owner today |
|---|---|
| Toast, its key and its promise | `alertsBarModel.addAlert` (`src/renderer/uikit/Notification/AlertsBar.ts`) |
| `app.ui.notify` | `ui.notify` (`src/renderer/api/ui.ts`); per-script view `scriptUiView` (`scripting/api-wrapper/ScriptUiView.ts`) |
| `ui` node text | `scripting/ai-vision/namespaces/ui.ts`, `ui-alerts.ts` |
| Agent's `call` | `aiCall` (`scripting/ai-vision/call.ts`); root getter `AiRoot.ui` (`scripting/ai-vision/root.ts`) |
| Answers kept for later | `pendingCalls` (`scripting/ai-vision/pending-calls.ts`), read by `ScriptNode.result` in `root.ts` |
| Script error text | `convertToText` (`scripting/script-utils.ts`), used by `runWithCapture` (script.execute) and `runWithResult` (`page.runScript`, the editor's Run) |
| IPC framing | `ipcErrorMessage` (`src/shared/utils.ts`), `invokeUnwrapped` (`automation/CdpSession.ts`), a try/catch in `withAutomationActivity` (`automation/page-events.ts`) |

## Reproduction (dev app)

### M4

| Call | Result today |
|---|---|
| `ui.notify("…", "info")` | 5,023 ms, `null` |
| `ui.notify("…", "error")` | 25,016 ms, `{ pending: true, runId, pendingReason: "running" }`; no key |
| click on that toast, then `script.result(runId)` | `clicked` (readable twice) |
| `ui.alerts.close(key)`, then `script.result(runId)` | `null` |
| `script.result(runId, { timeoutMs: 0 })` while the toast is up | 8 ms, pending |
| `ui.notify("…", "bogus")` | a toast of no type that never closes; 25 s, pending |
| `ui.notify({ a: 1 })` | a toast `[object Object]` |

### M5: every writable member that a script or `call` reaches

Call = `{ path, value }`. An object assigned over `call` to a member that holds a string is written as JSON text by the
library (`asHeld`); this stays, it is the only way an agent can write JSON text.

| Member (who reaches it) | Wrong value today |
|---|---|
| `page.content`, `page.grouped.content` (call, script) | number, boolean (script also object, array): `content.match is not a function`. `null` and `undefined`: **accepted and stored** |
| `page.language` (call, script) | `Unknown language "5"`; `null` over call the same; `undefined` in a script **clears the language** |
| `page.panels.width` (call, script) | refused: `Sidebar width must be a positive finite number.` |
| MCP Inspector `url`, `transportType`, `connectionName` (call, script) | number, object (script), `null`, `undefined`, array, boolean: **all accepted and stored**; `transportType = "ftp"` too |
| `boards.callTimeoutMs` (call, script) | refused: `boards.callTimeoutMs must be an integer from 1000 to 3600000.` |
| `app.settings.language` (script only; not writable over call) | by code: `set` stores and persists any value (not run, it would persist in the shared dev profile) |
| Progress handle `label` (`app.ui.createProgress`) | by code: any value is taken and drawn as text |
| `ui.show.*` handles: progress `label value max completed`, grid `data columns title`, text `text language title wordWrap lineNumbers minimap`, markdown and mermaid `text title` (script only) | `grid.data = 5`, `grid.columns = 5`, `text.text = 5`, `markdown.text = {}`, `progress.value = "x"`: **all accepted** |
| `windows[i].name` (call only) | refused: `Window name must be a string.` |

Over `call` the library wraps a refusal: `Assigning number to "content" failed: <message>` (for `null` it says
`Assigning object`, and for objects and arrays it adds advice about text). That text is the library's.

Methods that take text:

| Call | Wrong value today |
|---|---|
| `pages.addEditorPage(editor, language, title, content)` | content number or object: `content.match is not a function`; title number: **a page whose title is the number 5** |
| `editor.insertText(5)`, `editor.replaceSelection(5)` | `Cannot read properties of undefined (reading 'lineFeedCnt')` |
| `editor.setHighlightText(5)` | `text?.trim is not a function` |
| `fs.write(path, 5)`, `fs.append(path, 5)` | Node's `ERR_INVALID_ARG_TYPE`: names the expected types and the received one |
| `fs.write(path, buffer / Uint8Array)` | works, the bytes are written |
| `fs.read(5)` | `filePath.indexOf is not a function` |
| `pages.logView.push(5)` | refused with a clear message |
| `ui.showProgress("x")` | `promise.then is not a function` |

`validateCallArguments` of ai-vision is not an owner of value types: it checks the argument array of a method, a setter
never reaches it, and its `runtimeType` is not exported.

### B6.7

| Path to the agent | Today |
|---|---|
| `call` → `result.error`: `editor.handleDialog(true)` without a dialog | `Error invoking remote method 'browser:handle-dialog': Error: No pending JavaScript dialog is open on this page.` |
| `call` → `result.error`: `editor.dialogs({ policy: "bogus" })` | the same framing, `browser:set-dialog-policy` |
| `script.execute` → `text`, `isError: true` | `Error: Error invoking remote method …` |
| the framing in the middle of a message (`throw new Error("Step 2 failed: " + e.message)`) | stays |
| a script that catches the error | `e.message` framed, `e.code` null |

Where a framed message can come from: only `ipcRenderer.invoke` in the renderer (browser guest channel, page events,
drag, page state, board dialogs, node fetch, profiles, a script's own `require("electron")`). The typed `api`
(`ipc/renderer/api.ts`) uses the wire error and `main.*` / `windows.*` nodes run in main: neither is framed. A kept
answer (`script.result`) is produced by the two exits below. Electron sends only `String(error)`, so a `code` of a
main-side error is already lost at IPC (the message of `codedError("permission-denied")` is the code itself); nothing
can be restored here. `CdpSession` calls are unframed, so the substring checks in `ref.ts` see plain messages.

## Design

### A. The agent's `call` has its own `ui` view

`delivery` in `IAiCallContext` is set by `aiCall` only. `app.call` (`AppWrapper.call`) and a board's `persephone.call`
(`board-host-rpc.ts`) build a context without it, and code inside `script.execute` gets a new `ScriptContext`. So:

```ts
// root.ts, before
get ui() { return this.app.ui; }
// after
get ui() {
    // Only `aiCall` provides `delivery`: an agent's own call, not app.call, a script or a board.
    if (!this.options.callContext?.delivery) return this.app.ui;
    return this.callUi ??= callUiView(this.app.ui);
}
```

The view is a `Proxy` over the script view, as `agentCapabilitiesView` is over `app.capabilities`. No `provide` block is
involved, so the script object keeps its method and `describe-tables-check.mjs` needs no entry.

New `src/renderer/scripting/ai-vision/call-ui-view.ts`:

```ts
const NOTIFY_ARGUMENTS = [
    stringRule("message", 'ui.notify("Done", "success")'),
    choiceRule("type", ALERT_TYPES, 'ui.notify("Done", "success")', { required: false }),
] as const;

/** `ui` for the agent's `call`: `notify` answers when the toast is on screen. */
export function callUiView(scriptUi: typeof ui): typeof ui {
    const notify = (...args: unknown[]) => {
        const [message, type] = validateCallArguments("ui.notify", args.slice(0, 2), NOTIFY_ARGUMENTS);
        const { key, closed } = raiseNotification(message, type, args[2] as INotifyOptions | undefined, "agent-script");
        const outcome = settleCall(async () => ({
            kind: "call", path: "ui.notify", envelope: { path: "ui.notify", result: await closed ?? null },
        }));
        return { key, runId: pendingCalls.keep("call", outcome, { pool: "toasts" }) };
    };
    const view = new Proxy(scriptUi, {
        get: (target, prop) => prop === "notify" ? notify : Reflect.get(target, prop),
    });
    registerAiVisionFor(view, describeUserInterface);
    return view;
}
```

- `key` is the key of `ui.alerts`; the alert is in the model when `raiseNotification` returns.
- `script.result(runId)` gives `"clicked"` or `null` (closed, timed out, pushed out, `alerts.close`). While the toast is
  up it waits at most 25 s and answers pending; `{ timeoutMs: 0 }` only checks.
- **Pool of finished answers.** A transient toast finishes after 2 to 5 s, so 32 toasts would push every other finished
  result out of the store. Toast answers get their own pool of 32; the five minutes stay.
- **Private pages.** The raiser of an agent's `call` is `"agent-script"`, so `isHiddenFromAgents` is false. A `call` has
  no page context. `ui.alerts` still hides the text of other pages' private toasts.
- **Other `ui` methods stay as they are.** `notifyProgress`, `createProgress` and `highlightElement` answer at once.
  `confirm`, `input`, `password`, `textDialog` answer at once with the dialog attention. `guide.step` waits by design.
  `showProgress` takes a promise, which JSON cannot carry. Only `notify` makes an agent wait for nothing.

### B. One owner for value types: `src/shared/value-type.ts` (new)

```ts
/** What a writable member or a text argument of the script API takes. */
export type ValueType = "string" | "number" | "boolean" | "array" | "styled text";

const EXPECTED: Record<ValueType, string> = {
    string: "a string", number: "a number", boolean: "true or false",
    array: "an array", "styled text": "a string or an array of styled segments",
};

/** `content takes a string, got a number.` `optional` also accepts null and undefined. */
export function assertValueType(member: string, value: unknown, type: ValueType, optional = false): void {
    if (optional && (value === null || value === undefined)) return;
    const fits = type === "array" ? Array.isArray(value)
        : type === "styled text" ? typeof value === "string" || Array.isArray(value)
        : typeof value === type;
    if (!fits) throw new TypeError(`${member} takes ${EXPECTED[type]}, got ${arrived(value)}.`);
}

function arrived(value: unknown): string {
    if (value === null) return "null";
    if (value === undefined) return "undefined";
    if (Array.isArray(value)) return "an array";
    return typeof value === "object" ? "an object" : `a ${typeof value}`;
}
```

Value rules that are not about the type (positive width, timeout range, credential-free URL, known language) stay with
their owners and run after the type check.

### C. IPC framing: one function, two exits

```ts
// src/shared/utils.ts, before
export function ipcErrorMessage(e: unknown): string {
    return errMessage(e).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, "");
}
// after
/** `text` without Electron's "Error invoking remote method '…': Error: " framing, wherever it stands. */
export function stripIpcFraming(text: string): string {
    return text.replace(/Error invoking remote method '[^']*': (?:Error: )?/g, "");
}

/** `errMessage` of a rejected `ipcRenderer.invoke`, without that framing. */
export function ipcErrorMessage(e: unknown): string {
    return stripIpcFraming(errMessage(e));
}
```

Applied to `ICallResult.error` in `aiCall` and to the message of an `Error` in `convertToText`. Nothing else is touched:
a `result`, a script's return value, page text and console logs are data and stay as they are. A new IPC method is
covered without a line of its own.

Out of scope: toasts and dialogs that the user sees (their producers already use `ipcErrorMessage` where needed),
`ui.alerts.list()` and events that repeat a toast's text, and `e.message` inside a script that catches the error.

## Implementation plan

Write the UI tests first and see them fail.

### M4

- [x] 1. `src/renderer/uikit/Notification/AlertsBar.ts`: split `addAlert`.
  ```ts
  raiseAlert = (message: string, type: TMessageType, persistent = false, hiddenFromAgents = false) => {
      const key = getAlertId();
      const closed = new Promise<unknown>((resolve) => { /* today's body, `key` instead of `key: getAlertId()` */ });
      return { key, closed };
  };
  addAlert = (message: string, type: TMessageType, persistent = false, hiddenFromAgents = false) =>
      this.raiseAlert(message, type, persistent, hiddenFromAgents).closed;
  ```
- [x] 2. `src/renderer/api/ui.ts`: add the exported function (not a class member, so scripts do not see it) and use it
  in `notify`.
  ```ts
  /** A toast on screen: its `ui.alerts` key, and the answer that arrives when it closes. */
  export function raiseNotification(message: string, type?: NotificationType, options?: INotifyOptions, raiser?: DialogRaiser) {
      const { key, closed } = alertsBarModel.raiseAlert(
          message, type ?? "info", options?.persistent === true, isHiddenFromAgents(raiser));
      return { key, closed: closed as Promise<string | undefined> };
  }
  // in the class
  notify(message, type?, options?, raiser?): Promise<string | undefined> {
      return raiseNotification(message, type, options, raiser).closed;
  }
  ```
- [x] 3. `scripting/ai-vision/namespaces/ui-alerts.ts`: export `ALERT_TYPES`.
- [x] 4. `scripting/ai-vision/pending-calls.ts`: `keep(subject, outcome, options)` (an options object since US-2667) takes `pool?: "calls" | "toasts"`, default `"calls"`;
  `finished` holds `{ timer, pool }`; `expireLater(runId, pool)` removes the oldest entries **of that pool** beyond
  `MAX_FINISHED_RESULTS`. `remove` clears `entry.timer`. Comment of `MAX_FINISHED_RESULTS`: "per pool".
- [x] 5. New `scripting/ai-vision/call-ui-view.ts` (design A).
- [x] 6. `scripting/ai-vision/root.ts`: import `callUiView`, field `private callUi?: typeof app.ui` (type from
  `this.app.ui`), getter of design A. In `SCRIPT_HELP`: `(at most 32)` → `(at most 32; toast answers are counted apart)`.
  Read the file again before the edit (US-2667 also touches it).
- [x] 7. `scripting/ai-vision/namespaces/ui.ts`, the `notify` row (the caution goes: `call` no longer blocks):
  ```ts
  // before
  { name: "notify", kind: "method", signature: "notify(message, type?: NotificationType)", summary: "Toast notification; its promise settles when it is closed.", caution: "may block until dismissed" },
  // after
  { name: "notify", kind: "method", signature: "notify(message, type?: NotificationType, options?: { persistent })",
    summary: "Toast; over call returns { key, runId } at once, without waiting for the user.",
    help: "type is info (default), success, warning or error. key is the toast's ui.alerts key. script.result(runId) gives \"clicked\", or null when it closed without a click; while the toast is up it answers pending ({ timeoutMs: 0 } only checks). In a script app.ui.notify resolves when the toast closes." },
  ```
- [x] 8. Guides. `assets/guides/scripting/api/ui.md`, section `notify`: add "Through the MCP `call` tool `ui.notify`
  returns `{ key, runId }` as soon as the toast is on screen; `script.result(runId)` gives `"clicked"` or `null`.
  Scripts, boards and `app.call` get the promise, as above." `assets/guides/agents/scripting/the-app-object.md`, under
  the `notify` lines of the `app.ui` block: `// (through the call tool, ui.notify returns { key, runId } at once)`.
  `ui.d.ts` is unchanged.

### M5

- [x] 9. New `src/shared/value-type.ts` (design B).
- [x] 10. `scripting/api-wrapper/PageWrapper.ts`: first line of `set content` →
  `assertValueType("content", value, "string");`; first line of `set language` →
  `assertValueType("language", value, "string");`. `GroupedPageWrapper` reaches both through `super`.
- [x] 11. `scripting/ai-vision/page-panels.ts`, `set width`:
  ```ts
  assertValueType("width", value, "number");
  if (!Number.isFinite(value) || (value as number) <= 0) throw new Error("Sidebar width must be a positive finite number.");
  ```
- [x] 12. `scripting/api-wrapper/McpInspectorFacade.ts`: `assertValueType` as the first line of `set url`
  (`"url"`), `set connectionName` (`"connectionName"`) and `set transportType` (`"transportType"`); in
  `set transportType` also
  `if (value !== "http" && value !== "stdio") throw new TypeError('transportType takes "http" or "stdio".');`.
- [x] 13. `api/ai-vision-call-timeout.ts`, `set`: first line `assertValueType("boards.callTimeoutMs", value, "number");`
  (the range message stays for numbers).
- [x] 14. `api/settings/settings.ts`, `set language`: first line `assertValueType("language", value, "string");`.
- [x] 15. `api/ui.ts`, `createProgress`: return a handle that checks `label` (the uikit model may not import the owner,
  and the only callers of `ui.createProgress` use `label` and `show`).
  ```ts
  const handle = createProgress(label ?? "Processing...");
  return {
      get label() { return handle.label; },
      set label(value: string) { assertValueType("label", value, "string"); handle.label = value; },
      show: <T>(promise: Promise<T>) => handle.show(promise),
  };
  ```
- [x] 16. `scripting/api-wrapper/LogEntryHandle.ts`: `LogEntryFieldBinding` gets `readonly type: ValueType;` and
  `readonly optional?: boolean;`. Each of the five field tables states them:

  | Table | `string` | other required | optional (`optional: true`) |
  |---|---|---|---|
  | `PROGRESS_FIELDS` | | | `label` styled text, `value` number, `max` number, `completed` boolean |
  | `GRID_FIELDS` | | `data` array | `columns` array, `title` styled text |
  | `TEXT_FIELDS` | `text` | | `language` string, `title` styled text, `wordWrap`, `lineNumbers`, `minimap` boolean |
  | `MARKDOWN_FIELDS`, `MERMAID_FIELDS` | `text` | | `title` styled text |

  In `createHandleClass`, the setter calls `assertValueType(binding.property, value, binding.type, binding.optional);`
  before `update`. `completeWithPromise` checks `assertValueType("completeLabel", completeLabel, "styled text", true);`
  before it subscribes, so a wrong label throws at the call and not inside `then`.
- [x] 17. `scripting/api-wrapper/TextEditorFacade.ts`: `insertText`, `replaceSelection`:
  `assertValueType("text", text, "string");`; `setHighlightText`: `assertValueType("text", text, "string", true);`.
- [x] 18. `scripting/api-wrapper/PageCollectionWrapper.ts`, `addEditorPage`:
  `assertValueType("title", title, "string", true); assertValueType("content", content, "string", true);`.

### B6.7

- [x] 19. `src/shared/utils.ts` (design C).
- [x] 20. `scripting/ai-vision/call.ts`, two lines:
  ```ts
  import { stripIpcFraming } from "../../../shared/utils";
  // in aiCall's `run`, after `const resolved = await resolveAiCall(…);` and before `const answer = …`
  if (resolved.error) resolved.error = stripIpcFraming(resolved.error);
  ```
- [x] 21. `scripting/script-utils.ts`, `convertToText`:
  `${value.name || "Error"}: ${value.message}\n` → `${value.name || "Error"}: ${stripIpcFraming(value.message)}\n`.
- [x] 22. Consolidate: export `invokeUnwrapped` from `automation/CdpSession.ts`; in `automation/page-events.ts`,
  `withAutomationActivity` replaces its try/catch with
  `await invokeUnwrapped(BrowserChannel.automationBegin, key);` (keep the call before the second `try`) and drops the
  `ipcErrorMessage` import. `handlePageDialog` and `setDialogPolicy` stay on `ipcRenderer.invoke`: the exits cover
  them, and the UI test below proves the exits with them.

### Close

- [x] 23. `assets/guides/whats-new.md`, 5.0.27 Improvements (read again before the edit): "**Agents are not held by a
  toast, and get plain errors.** `ui.notify` through `call` returns `{ key, runId }` at once; a value of the wrong type
  names the member and the type; errors from the main process no longer start with Electron's IPC framing. Scripts get
  the same type messages, and a `null` page content is refused."
- [x] 24. `npm run typecheck`, `npm run lint`, the tests below.

## UI tests

Run: `npm run test:ui -- --area <area> --test "<name>" --with virtual-desktop --desktop 2`.

### New `integration-test/tests/core/scripting/notify-call.test.mjs` (area `core/scripting`)

Each test ends with `ui.alerts.closeAll`.

1. `notify call: answers while the toast is up and gives the click by runId` — `ctx.call("ui.notify",
   ["us2666-click", "error"])` takes less than 3,000 ms and returns `{ key, runId }`; `ui.alerts.list()` has `key` with
   `visible: true`; the toast is in the DOM; a raw `script.result(runId, { timeoutMs: 0 })` is pending; click the toast
   (`window.screen.click` on its text); `script.result(runId)` is `"clicked"`; the alert is gone.
2. `notify call: a closed toast answers null` — `["us2666-close", "info", { persistent: true }]`; `ui.alerts.close(key)`;
   `script.result(runId)` is `null`.
3. `notify call: wrong arguments raise no toast` — `[5]` and `["x", "bogus"]` reject with `message` / `type`; the alert
   count does not change.
4. `notify call: a script and app.call still wait for the close` — in one script: raise a persistent toast with
   `app.ui.notify` and another with `app.call("ui.notify", { args })`, race each against 1,500 ms (expect `waiting`),
   close them through `app.ui.alerts`, expect the script's promise to give `undefined` and `app.call` to give `null`
   (`app.call` hands `undefined` on as `null`, as before this task).
5. `notify call: toast answers do not push out other results` — get a kept script result (a cut `script.execute` with
   `maxLength: 1000`, raw reply, as in `pending-calls.test.mjs`); raise 33 persistent toasts over `call` and close all;
   `script.result` of the first run still answers, and so does that of the last toast.

### New `integration-test/tests/core/scripting/value-types.test.mjs` (area `core/scripting`)

1. `value types: call names the member and the type` — a text page: `content` `5` and `null` reject with
   `content takes a string, got a number.` / `got null.`, the content is unchanged; `content` `{ "a": 1 }` is still
   written as JSON text; `language` `5`; `panels.width` `"x"`; `boards.callTimeoutMs` `"x"`.
2. `value types: MCP Inspector settings are checked` — open the Inspector page; `url` `5`, `connectionName` `true`,
   `transportType` `"ftp"` reject; the three values are unchanged.
3. `value types: scripts get the same message` — one script, `try`/`catch` for each, returns the messages:
   `page.content = 5`, `page.grouped.content = 5`, `page.language = undefined`, `app.settings.language = 5` (the value
   stays), `(await app.ui.createProgress("x")).label = 5`, `ui.show.grid([]).data = "x"`, `ui.show.text("x").text = 5`,
   `ui.show.progress("x").value = "1"`; `progress.value = undefined` does not throw. Close the grouped page and the Log
   View entries (`withManagedLog` of the Log View tests, or close the page).
4. `value types: text methods refuse other types` — `editor.insertText(5)`, `editor.replaceSelection(5)`,
   `editor.setHighlightText(5)`, `pages.addEditorPage` with content `{}` and with title `5`; no page was added.

### `integration-test/tests/browser/automation/dialogs/pending-dialog.test.mjs` (area `browser/automation/dialogs`)

5. `IPC framing: agent errors are plain` — `withManualPage`: raw `handleDialog(true)` → `error` holds
   `No pending JavaScript dialog` and not `remote method`; raw `dialogs({ policy: "bogus" })` → the same rule;
   `script.execute` that catches the `handleDialog` error and throws `"step failed: " + e.message` → `isError`, the text
   holds `step failed: No pending` and not `remote method`; `script.execute` that returns the string
   `"Error invoking remote method 'x': Error: kept"` → `text` is that string unchanged.

### Existing tests

None asserts the old behavior. `user-answered.test.mjs` matches the substring `No pending JavaScript dialog`,
`notifications.test.mjs` and `agent-dialogs.test.mjs` call `notify` from scripts, `log-view-lines.test.mjs` assigns
numbers to `progress.value`. All keep their result.

### Test results

- Before the change: all 10 new tests failed for the expected reason (`ui.notify` still pending after 25 s, a wrong
  value accepted or `content.match is not a function`, the IPC framing in the error). Test 4 of `notify-call` then
  showed that `app.call` gives `null`, and was corrected.
- After the change (last code change included): `notify call` 5 passed, `value types` 4 passed, `IPC framing` 1 passed, 0
  skipped. Neighbouring tests by name, all passed: notifications (4), agent-dialogs notification (7), pending calls and
  script results (9), script members (2), Log View grid and waiting-change (4), completeWithPromise (1), user-answered
  and pending dialogs (4), MCP Inspector (3). `typecheck`, `lint` and `guides:check` pass.

### Deviations from this plan

- Step 20: the framing is removed from the final answer (also a kept one), not from `resolved`.

## Concerns and decisions

| Concern | Decision |
|---|---|
| Scripts that wrote `null`, `undefined` or a number where the table now checks | Refused, as the d.ts already says. No bundled script does it. |
| `page.language = undefined` cleared the language | Refused; `"plaintext"` says the same thing. |
| A toast over `call` with a wrong `message` or `type` | Refused by `validateCallArguments`. Scripts keep today's behavior (a number is drawn as text). |
| `fs.write` / `fs.append` with a wrong type | No change: Node's message is plain, and bytes must stay accepted. |
| `fs.read(5)` and other path arguments, `ui.showProgress` over `call`, `showMcpInspectorPage({ url })` | Out of scope: not text content, one line of the owner would not cover them. |
| `windows[i].name` | No change: not part of the script API and its message is already plain. |
| `settings.set(key, value)` | No change: one method for all keys, no fixed type. |
| `ui.addScreenLock()` over `call` | Found by reading, not tried (it would lock the shared app): the handle's `release` cannot be called from a later `call`. Not in this task; report to the epic owner. |
| A runId is readable by any session of the window that knows it | As for every kept result; it is a random UUID. |
| `call.ts` is edited by US-2667 too | This task needs only the import and the one line of step 20. |

## Acceptance criteria

- `ui.notify` over `call` returns `{ key, runId }` while the toast is on screen; `script.result(runId)` gives `"clicked"`
  or `null`. A script, a board and `app.call` still get the promise.
- Toast answers do not remove other kept results.
- Every member of the M5 table (except `windows[i].name`) and the listed text methods refuse a wrong type with
  `<member> takes <type>, got <type>.`, over `call` and in a script.
- No `call` error and no script error text holds `Error invoking remote method`; data that holds this text is unchanged.
- The new tests pass with 0 skipped; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/value-type.ts` (new) | `assertValueType` |
| `src/shared/utils.ts` | `stripIpcFraming` |
| `src/renderer/uikit/Notification/AlertsBar.ts` | `raiseAlert` |
| `src/renderer/api/ui.ts` | `raiseNotification`, checked progress `label` |
| `src/renderer/api/ai-vision-call-timeout.ts`, `api/settings/settings.ts` | type check |
| `src/renderer/scripting/ai-vision/call-ui-view.ts` (new) | agent `ui` view |
| `src/renderer/scripting/ai-vision/{call,root,pending-calls,page-panels}.ts`, `namespaces/{ui,ui-alerts}.ts` | wiring, pool, check, text |
| `src/renderer/scripting/api-wrapper/{PageWrapper,PageCollectionWrapper,TextEditorFacade,McpInspectorFacade,LogEntryHandle}.ts` | type checks |
| `src/renderer/scripting/script-utils.ts` | framing |
| `src/renderer/automation/{CdpSession,page-events}.ts` | one wrapper |
| `assets/guides/scripting/api/ui.md`, `agents/scripting/the-app-object.md`, `whats-new.md` | text |
| `doc/architecture/scripting/{agent-call,app}.md`, `key-files/{scripting,shared-build}.md`, `standards/{how-to-add,coding-style}.md` | developer docs |
| `integration-test/tests/core/scripting/{notify-call,value-types}.test.mjs` (new), `browser/automation/dialogs/pending-dialog.test.mjs` | tests |

## Files that need no change

- `src/main/**` (main-side nodes have no framed errors), `src/ipc/**`, `shared/wire-error.ts`, `shared/coded-error.ts`.
- `automation/ref.ts`, `BoardEditorFacade.ts` (reach `handleDialog` through `AutomationSurface`).
- `ScriptUiView.ts`, `ScriptRunner.ts`, `AppWrapper.ts`, `call-options.ts` (`ui.notify` already lists `persistent`),
  `ai-vision-call-policy.ts`, `scripts/describe-tables-check.mjs`, `api/types/**`, `uikit/Progress/**`.
