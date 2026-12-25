# US-2629: Script console, results and workers

Epic: [EPIC-284](../../epics/EPIC-284.md). Findings: the "Small items" of
[report 07](../../reviews/code-review-2026-12-24/07-scripting-agent-surface.md) and part of SCR2-B7.

## Goal

A script's `console` reaches the Log View after `ui` was used, script results with `BigInt` / `Map` / `Set` are not lost, a worker can read a proxied
value, `completeWithPromise` raises no rejection of its own, and the small script-file defects are fixed.

## Background (verified in today's code)

### Console

- `script-globals.ts` `SCRIPT_PREFIX` does `var console=this.console` when the script starts. `ScriptContext` sets `this.console` to `globalThis.console`
  (user, autoload) or to a capture object (agent runs). `ScriptUi.ensureFacade` later replaces `this.console` with `forwardingConsole(...)`, but the
  script keeps the old object. So a top-level script is never forwarded. A library module binds `console` when it loads, so it is forwarded only if it
  loads after `ui` was used.
- The capture object of an agent run has only `log/error/warn/info`: `console.debug(...)`, `console.table(...)` throw `TypeError` until `ui` is used.
- In user runs `this.console` is the real `console`: a script that assigns `console.log = ...` patches the whole window.
- Nothing else assigns `ScriptContext.console`.
- `ScriptUi.ensureFacade` re-creates the facade only when page `mcp-ui-log` is missing. If the user closed it and another run opened it again, the old
  facade writes into a disposed editor and `ui.log` lines are lost.

### Privacy

- The Log View page `mcp-ui-log` is created with `sourceSession: false` (`api/pages/standalone-pages.ts` `requireTextPage`): a normal page, kept as a
  draft, restored after a restart, readable by agents.
- `ui.log`, `ui.show.*` and dialogs of a script on a session-only page already write there. `ScriptUi.openFacade` also writes the page title into the
  header of a user run (`Script <title> started`).
- Console forwarding of top-level scripts never worked, so turning it on would open a new automatic way for private content. It stays off for a script
  on a session-only page (decision C3).

### A script whose page closes (EPIC-278)

Holds. `ScriptRunner.runWithResult` reads `pageSourceSession(page.page)` before the run; a closed page with a record gives a new `Result` page with that
`sourceSession`; a closed page without a record gives the usual loose grouped page; the error dialog keeps `editorRaiser(page)`. No code change.
No test covers it: a guard test is added (Tests 7).

### Results

- `script-utils.ts` `convertToText`. There is no separate arrays branch: arrays and objects go to `JSON.stringify`. A `BigInt` inside makes both
  passes throw, and the text is `[Object: Array]` / `[Object: Object]`. A nested `Map` or `Set` becomes `{}`.
- The top-level `Map` / `Set` branches have no `try`: `new Map([[1, 1n]])` makes `convertToText` throw. The TypedArray branch has the same fault for
  a `BigInt64Array` of 100 items or fewer.
- The fallback replacer marks every object that appears twice as `[Circular Reference]`, also without a cycle.

### Worker proxy

`main/processes/worker-host.ts` `WORKER_CODE` `createProxy`: `then` is proxied like any property. `await proxy.count` calls
`proxy.count.then(resolve, reject)`, which posts `proxy-call` with functions as arguments: `DataCloneError`. So awaiting any proxy path fails today and
there is no working behavior to keep. `WorkerRunner.ts` also resolves the promise when the error message is the empty string (`if (msg.error)`).

### completeWithPromise

`LogEntryHandle.ts`: `promise.finally(...)` creates a second promise that rejects with `p`. Nobody handles it, so a toast "unhandled rejection" shows
even when the script handles `p`.

### Small items (all verified)

| Item | Evidence |
|------|----------|
| "inside the library" without separator | `ScriptContext.ts` two `resolved.startsWith(...)`; `library-require.ts` `.js` handler and `clearLibraryRequireCache` |
| `proxy.fs.readFile` example | `script-library-and-workers.md` and `api/types/app.d.ts` `runAsync` example; `readFile` returns `{ content, encoding }` |
| `page.grouped.title =` has no effect | `xml/xlsx-sheet-to-csv.ts` and also `xml/docx-to-markdown.ts` (title is read-only) |
| `serializeArg` twice | `script-ui.ts`, `main/mcp/ai-vision/main-script.ts` |
| stale comment | `UiFacade.addConsoleEntry` names `installConsoleForwarding` |
| unused exports | `isLogEntry` (`editors/log-view/log-entry-types.ts`), `LogEntryWrapper` function (`editors/log-view/LogEntryWrapper.ts`) |
| re-export without importer | `scripting/ai-vision/call-limits.ts` |
| top-level `import` | error is only "Cannot use import statement outside a module" |
| `ui.md` shows two methods as synchronous | `createProgress`, `addScreenLock` return promises (`api/ui.ts`); `ui.d.ts` is already right |

## Implementation plan

Other tasks of EPIC-284 run in the same tree. US-2627 may touch `UiFacade.ts` / `ScriptContext.ts`; US-2628 owns `editors/log-view/` (here only the two
unused exports).

### 1. Shared value text: new `src/shared/script-values.ts`

Owner of "how a script value becomes text". Used by `script-utils.ts`, `script-console.ts`, `main-script.ts`.

```ts
/** JSON replacer: BigInt → text, Map → [key, value] pairs, Set → array, a real cycle → "[Circular Reference]". One per stringify call. */
export function scriptValueReplacer(): (this: unknown, key: string, value: unknown) => unknown {
    const ancestors: { shown: unknown; source: object }[] = [];
    return function (this: unknown, _key, value) {
        if (typeof value === "bigint") return String(value);
        if (typeof value !== "object" || value === null) return value;
        while (ancestors.length && ancestors[ancestors.length - 1].shown !== this) ancestors.pop();
        if (ancestors.some((a) => a.source === value)) return "[Circular Reference]";
        const shown = value instanceof Map || value instanceof Set ? Array.from(value) : value;
        ancestors.push({ shown, source: value });
        return shown;
    };
}

/** One console argument as text. */
export function describeScriptArg(arg: unknown): string
```

`describeScriptArg`: string as is; `undefined`, `null`; number / boolean / bigint `String(arg)`; `Error` → `name: message`; else
`JSON.stringify(arg, scriptValueReplacer()) ?? String(arg)`; in `catch` `errMessage(e, "Unserializable value")`.

- [x] `script-utils.ts` `convertToText`: delete the `Map` and `Set` branches and the two-pass `try`. One pass:
  `JSON.stringify(value, scriptValueReplacer(), 4) ?? "undefined"`, `catch` keeps the `[Object: Name]` text. Use the replacer in the TypedArray branch
  too. A top-level `BigInt` stays `"1n"`; all results that were valid before stay the same except a nested `Map` / `Set` (was `{}`).
- [x] `main-script.ts`: delete local `serializeArg`, use `describeScriptArg`.
- [x] `script-ui.ts`: delete `serializeArg`; `ScriptContext.ts` drops the import.

### 2. One console per context: new `src/renderer/scripting/script-console.ts`

```ts
type Level = ConsoleLogEntry["level"];
export function createScriptConsole(consoleLogs: ConsoleLogEntry[] | undefined,
    forward: (level: Level, args: unknown[]) => void): Console
```

- [x] For every function-valued key of `globalThis.console`: `bind` the native method (keeps the DevTools source line).
- [x] Replace `log`, `info`, `warn`, `error` with closures that, at each call: (1) call `globalThis.console[level](...args)`; (2) if `consoleLogs`,
  push `{ level, args: args.map(describeScriptArg), timestamp }`; (3) `try { forward(level, args) } catch {}`. A console call never throws.
- [x] `ScriptContext`: `readonly console: Console`, set once in the constructor:
  `createScriptConsole(consoleLogs, (level, args) => this.scriptUi.forwardConsole(level, args))`. Create `scriptUi` without `consoleLogs` / `setConsole`;
  pass `pageId`.
- [x] `script-ui.ts`: delete `forwardingConsole`, `setConsole`, `consoleLogs`. Keep the facade's `LogViewEditor` in a field.
  - `ensureFacade`: re-create when `getMcpLogViewEditor() !== this.editor` (closed, or closed and opened again).
  - `forwardConsole(level, args)`: return when there is no facade (`ui` never used); when `getMcpLogViewEditor()` is `undefined` (page closed; never
    open it); when the level is prevented (`log`/`info` → `consoleLogPrevented`, `warn`, `error`); when the script's page is session-only. Else
    `editor.addEntry("log." + level, args.map(describeScriptArg).join(" "))` on the open editor.
  - Session-only rule: `isSessionOnlyPage(...)` from `api/pages/page-source-session.ts`, true if it was true when the context was made or is true now.
    Page = `pages.query.findPage(page?.page?.id ?? pageId)`; read the start value in the constructor from `page?.page` / that lookup.
  - `openFacade`, user run on a session-only page: header `Script on a private page started` (no title).
- [x] `UiFacade.ts`: delete `addConsoleEntry` and its comment (no other caller).

### 3. completeWithPromise (`LogEntryHandle.ts`)

```ts
const done = () => { this[completionConfig.completedField] = true; if (completeLabel !== undefined) this[completionConfig.labelField] = completeLabel; };
void Promise.resolve(promise).then(done, done);
```

### 4. Worker proxy

No new message kind, channel or correlator: a `read` field on the existing `proxy-call` (guardrail 1).

- [x] `worker-host.ts` `WORKER_CODE` (a template literal: no backticks inside):
  - move the body of `apply` into `send(message)` returning the promise (`postMessage` inside the executor, so a clone error rejects);
    `apply` → `send({ path, args })`.
  - in `get`, `prop === "then"`: `path.length === 0` → `undefined` (so `await proxy` gives the proxy); else
    `(onFulfilled, onRejected) => send({ path, args: [], read: true }).then(onFulfilled, onRejected)`.
- [x] `worker-host.ts`: add `read?: boolean` to the `proxy-call` type and to the forwarded `proxyCall` message; update the header comment.
- [x] `WorkerRunner.ts`: `read?: boolean` in `WorkerProxyCallMsg`. In the handler: `read` → `result = await member`; a function →
  `throw new Error("proxy.<path> is a function: call it")`. Not `read`: as today. When sending the result throws, send the error
  `proxy.<path>: the value cannot be copied to the worker (<message>)`.
- [x] `worker-host.ts` `proxy-result`: `if (msg.error !== undefined)`.
- [x] `app.d.ts` `runAsync` and both guides: `await proxy.value` reads; the value is a copy (methods of an object are lost: keep the path and call
  `await proxy.fs.read(path)`); a function property is called, not read.

### 5. Small items

- [x] Inside-library test: `fpIsInside(libraryPath, resolved, { allowSame: false })` in the four places of the table.
- [x] `script-engine.ts`, in the `catch` around `new Function`: a `SyntaxError` whose message has `import statement` gets
  `. Scripts cannot use import: use require("name").` appended.
- [x] `readFile` → `read` in the guide example and the `app.d.ts` example.
- [x] Delete the two `page.grouped.title = …` lines in `assets/script-library/script-panel/xml/`.
- [x] `ui.md`: `createProgress(label?) → Promise<IProgressHandle>`, `addScreenLock() → Promise<{ release() }>`, `await` in both examples.
- [x] Delete `isLogEntry` (and the `LogMessageEntry` import if unused then) and the `LogEntryWrapper` function. Keep `LogEntryWrapperView`.
- [x] Delete `ai-vision/call-limits.ts`; put its comment on `UNBOUNDED_CALL_MAX_LENGTH` in `shared/ai-vision-call-limits.ts`; fix
  `doc/architecture/key-files/scripting.md`.

### 6. Documents

- [x] `api/ui-log.md` "Console Forwarding", `scripting-ui-and-io.md`: from the moment `ui` is used; not before; not after the Log View page is closed;
  a script never opens the page by `console`; `debug`, `table` and others go to DevTools only; not for scripts on private pages.
- [x] `ui-log-output-types.md`: a failed promise also completes the bar; `await` it to get the error.
- [x] `doc/architecture/scripting.md` (console forwarding parts, file tree), `key-files/scripting.md` (two new files).
- [ ] `whats-new.md` (5.0.26): "A script's `console.log/info/warn/error` now appear in the Log View after the script used `ui`. A script that uses `ui`
  and logs a lot fills the Log View: call `ui.preventConsoleLog()` (also covers `info`), `ui.preventConsoleWarn()`, `ui.preventConsoleError()`."
  Also one line for results with `BigInt` / `Map` / `Set` and for reading values through the worker proxy.

## Edge cases

| Case | Result |
|------|--------|
| `ui` never used | nothing opens; native console, plus capture in agent runs |
| `ui` used, Log View closed | not forwarded, page not reopened; the next `ui.*` call opens it again |
| closed, then opened by another run | console goes to the open page; `ui.*` makes a new facade (header again, prevent flags reset) |
| `preventConsole*` | stops that level's forwarding only; native and capture stay |
| `const { log } = console` before `ui` | forwarded after `ui` (closure) |
| call from a timer after the run | forwarded if the page is open; capture pushes into an already returned array (no effect) |
| two runs at once | each has its own object and flags; both write into the one page |
| library module | gets the context's object whenever it loads |
| autoload script | never opens the page by `console`; once a handler used `ui`, later logs of that context are forwarded |
| non-library `require`d module | real `console`, not forwarded (as today) |
| `ui.log("x")` | one entry: `ui.log` does not go through `console` |
| object, `Error`, circular, `Map`, function | JSON / `name: message` / marked cycle / array / `String(fn)` |
| `console.x = ...` in a script | changes only this run's object (before: the whole window in user runs) |
| value used twice, no cycle | printed twice |
| `toJSON` | applied first; a top-level `toJSON` that returns nothing gives `undefined` |
| `await proxy` / `return proxy` | the proxy / a clone error as today |
| `await proxy.missing` | `undefined`; a path through `undefined` rejects |
| a property that is really named `then` | cannot be read (accepted) |
| `proxy.value.catch(...)` | not supported: use `await` with `try` |
| `proxy.x = 1; await proxy.x` | 1: messages keep their order |

## Concerns and decisions

- **C1 DevTools source line.** `console.log/info/warn/error` of a user script now show `script-console.ts` as the source in DevTools, not the script.
  Accepted: the object must exist before `ui` is used. Other methods are bound and keep the line.
- **C2 More Log View entries** for scripts that use `ui` and log much. This is the documented behavior; the three prevent methods exist. No limit added.
- **C3 Private pages.** The design says "forwards when `ui` was used, page open, not prevented". One condition is added: not for a session-only page.
  It keeps today's exposure (none for top-level scripts) and closes it for library modules.
- **C4 `ui.log` on a private page** still writes to the normal Log View page. It is an explicit call, but it is against the EPIC-278 rule that nothing of
  a private page goes to disk or to an agent. Not changed here (backlog). Only the header title is removed.
- **C5 A rejected promise in `completeWithPromise`** that the script does not handle is now silent. An own rejection cannot be avoided otherwise.

## Tests

New file `integration-test/tests/core/scripting/script-output.test.mjs` (helpers: `closePages` from `./helpers.mjs`). Close `mcp-ui-log` before and after
each console test. Run each by name before the fix, see the failure, then fix.

1. `Script output: console after ui reaches the Log View` — `script.execute` on an empty page: `const { log } = console; console.log("us2629-before");
   ui.log("us2629-ui"); log("us2629-after", {n: 1n}); console.warn("us2629-warn"); setTimeout(() => console.log("us2629-late"), 200)`. Then entries of
   `mcp-ui-log`: `after`, `warn` (`log.warn`), `late` present, `before` absent, `us2629-ui` exactly once; `consoleLogs` has `before`, `after`, `warn`.
   Unfixed: `after`, `warn` absent. A second run with `ui.preventConsoleLog()` before `console.log`: line absent, `console.error` present.
2. `Script output: every console method exists and a closed Log View stays closed` — `script.execute`: `console.debug("x"); console.table([1]); return 1`
   is not an error (unfixed: `console.debug is not a function`). Then `ui.log("a"); await app.pages.closePage("mcp-ui-log"); console.log("b");
   return String((await app.pages.all).some(p => p.id === "mcp-ui-log"))` → `false`. Also `typeof console.dir` is `function`.
3. `Script output: a script on a private page does not forward its console` — make a session-only text page as in `core/documents/drafts.test.mjs`
   ("View Source" of an Incognito page, `requires: ["launch"]`); set language `javascript` and content
   `ui.log("us2629-explicit"); console.log("us2629-private"); page.data.done = true;`; run it with F5 (user run; if `window.screen` refuses, send the key
   with `mainScript` as `agent-dialogs.test.mjs` does). Log View: `explicit` present, `private` absent, header does not contain the page title.
   Unfixed: the header has the title (`private` is absent there too: top-level forwarding did not work).
4. `Script output: results keep BigInt, Map and Set` — `script.execute` of `({ n: 1n, m: new Map([["a", 2n]]), s: new Set([1]) })` parses to
   `{n:"1", m:[["a","2"]], s:[1]}` (unfixed: `[Object: Object]`); `new Map([[1, 1n]])` returns text (unfixed: the call fails);
   `const o = {a:1}; const r = {x:o, y:o}; r.self = r; r` has `"a": 1` twice and one `[Circular Reference]` (unfixed: `y` marked too).
5. `Script output: a worker reads proxied values` — `app.runAsync(async (d, proxy) => ({ count: await proxy.count, deep: await proxy.a.b,
   same: typeof (await proxy), sum: await proxy.add(1, 2), fn: await proxy.add.then(() => "", e => e.message) }), null,
   { count: 5, a: { b: "x" }, add: (x, y) => x + y })` → `5, "x", "function", 3`, `fn` contains `is a function`. Unfixed: rejects (`could not be cloned`).
6. `Script output: completeWithPromise raises no rejection of its own` — script: `const p = ui.show.progress("p"); const f = Promise.reject(new
   Error("us2629-progress")); f.catch(() => {}); p.completeWithPromise(f); await new Promise(r => setTimeout(r, 500));
   return JSON.stringify([p.completed, app.ui.alerts.list()])` → `true`, no alert with `us2629-progress` (unfixed: there is one).
7. `Script output: the result of a script that closed its private page stays private` — guard, passes before and after. Same private page as test 3;
   script `await app.pages.closePage(page.id); return "us2629-closed";` run with F5. The new `Result` tab has `[data-name="tab-session-only"]`.
8. `Script output: a library sibling folder is not the library and import is named` — library path `<fixture>/us-2629/lib`, a CommonJS file
   `<fixture>/us-2629/lib2/count.js` (`globalThis.__us2629=(globalThis.__us2629||0)+1; module.exports=globalThis.__us2629;`). A script requires it twice
   by absolute path → `1,1` (unfixed: `1,2`). `import x from "y"; x` gives an error that contains `require(`. Restore the setting.

No test: the doc and asset lines, unused exports, `call-limits.ts`. Live check: `console.log` from a `library/` module in a run that uses `ui`.
No existing test becomes wrong. After the change run by name: the four tests of `script-ui.test.mjs`, `script log output is visible in grouped Log View
with its levels`, `app.runAsync rejects when its worker calls process.exit`.

### Added by the epic owner: `page.grouped` of a private page

`ScriptUi.openFacade` grouped the new Log View with the script's page, so `page.grouped.content = …` of a script on a private page replaced the text of the ordinary, saved Log View.
Now the two are not grouped when the page is private; `page.grouped` then makes a session-only page. Test `Script output: page.grouped of a private page is not the Log View`: failed before (the text of the
Log View was replaced), passes after.

## Acceptance criteria

- [x] A top-level script, a library module and an autoload context forward `console.log/info/warn/error` after `ui` was used; `console` never opens a page.
- [x] All native console methods exist in agent runs.
- [x] No console forwarding and no page title in the Log View for a script on a session-only page.
- [x] `BigInt`, `Map`, `Set` appear in results at every depth; a value used twice is not marked circular.
- [x] `await proxy.count` reads; calls work as before.
- [x] `completeWithPromise` raises no rejection.
- [x] `npm run typecheck` passes; the new tests pass with 0 skipped.
- [ ] `npm run lint` passes: at hand-off it fails only in files of other tasks that were in work (`scripting/ai-vision/page-*`,
  `PageWrapper.ts`, `mcp-inspector/argument-schema.ts`).

## Implementation notes

- **`ui.preventConsole*()` never worked** (found by test 1). The `ui` proxy passed itself as the receiver, so
  `this.consoleLogPrevented = true` defined the property on the proxy's function, not on the facade. The `get` and
  `set` traps of `ScriptUi` now pass no receiver.
- Two tests were added after the fix: a script whose page is a private **browser** page does not forward (a guard: nothing
  was forwarded before), and a library module that was loaded before `ui` was used is forwarded (it is the live check;
  not run on the unfixed code).
- `assets/guides/whats-new.md` is not edited here (rule of the epic's implementation run).

## Test results

| Test | Before | After |
|------|--------|-------|
| console after ui reaches the Log View | failed: `after` / `warn` never arrived | passed |
| every console method exists, closed Log View stays closed | failed: `console.debug is not a function` | passed |
| private text page does not forward | failed: the header had the page title | passed |
| results keep BigInt, Map and Set | failed: `[Object: Object]` | passed |
| worker reads proxied values | failed: `could not be cloned` | passed |
| completeWithPromise raises no rejection | failed: the alert appeared | passed |
| closed private page, result stays private | passed (guard) | passed |
| library sibling folder and import | failed: `1,2` | passed |
| private browser page does not forward | not run (guard) | passed |
| library module console | not run | passed |

After: 10 passed, 0 skipped. Existing tests run by name and passed: the four of `script-ui.test.mjs`, `script log output is
visible`, `worker calls process.exit`. `autoload and library modules use their own ui` failed once (the
`autoload-reload` button had zero size for 5 s at the click) and passed on the next run; the cause was not found.

## For the backlog

- `ui.log`, `ui.show.*` and dialogs of a script on a private page go to the normal Log View page (on disk, readable by agents) (C4).
- `ui.preventConsole*` is lost when the facade is made again after the Log View was closed.
- An `Error` inside a result object is shown as `{}`.
- `main.script` console has only `log/error/warn/info`.
- `ai-vision`, MCP and other "Small items" of report 07 that do not touch script files stay where the report has them; TypeScript `namespace` is
  dropped silently by sucrase.

## Files changed

| File | Change |
|------|--------|
| `src/shared/script-values.ts` | new: replacer, `describeScriptArg` |
| `src/renderer/scripting/script-console.ts` | new: the context's console |
| `src/renderer/scripting/script-ui.ts`, `ScriptContext.ts` | forwarding, private rule, `fpIsInside` |
| `src/renderer/scripting/script-utils.ts`, `script-engine.ts`, `library-require.ts` | results, import message, containment |
| `src/renderer/scripting/api-wrapper/UiFacade.ts`, `LogEntryHandle.ts` | remove `addConsoleEntry`; `then(done, done)` |
| `src/renderer/scripting/worker/WorkerRunner.ts`, `src/main/processes/worker-host.ts` | value read |
| `src/main/mcp/ai-vision/main-script.ts` | shared `describeScriptArg` |
| `src/renderer/scripting/ai-vision/call-limits.ts`, `src/shared/ai-vision-call-limits.ts` | delete; move comment |
| `src/renderer/editors/log-view/log-entry-types.ts`, `LogEntryWrapper.ts` | delete unused exports only |
| `src/renderer/api/types/app.d.ts` (and its generated copy in `assets/editor-types/`) | `runAsync` text |
| `assets/script-library/script-panel/xml/xlsx-sheet-to-csv.ts`, `docx-to-markdown.ts` | delete the title line |
| `assets/guides/scripting/…`, `assets/guides/whats-new.md`, `doc/architecture/…` | section 6 |
| `integration-test/tests/core/scripting/script-output.test.mjs` | new |

## Files that need no change

`ScriptRunner.ts`, `AutoloadRunner.ts`, `run-page-script.ts`, `script-globals.ts` (the prefixes read `this.console`, which is now one object),
`ScriptLibrary.ts`, `ipc/worker-channels.ts`, `ipc/main/worker-handlers.ts`, `AppWrapper.ts`, `ui.d.ts`, `ui-log.d.ts`, i18n files.
