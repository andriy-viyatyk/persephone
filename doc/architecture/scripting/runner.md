# Script Execution

How a script runs: modes, engine, runner, context, globals injection, output, triggers, cleanup and the background worker.
The script library is in [libraries.md](libraries.md).

## Architecture

```
ScriptRunner.runWithCapture(script, page?, language?)
ScriptRunner.runWithResult(script, page, language?)
    -> shared context-managed execution
       -> create ScriptContext
       -> scriptLibrary.transpileIfNeeded(script, language)
       -> scriptLibrary.prepare()
       -> scriptEngine.execute(prepared, context)
       -> dispose ScriptContext in finally
    -> capture result or write result to grouped page
```

## Execution Modes

### 1. Run Script (F5) / `page.runScript()`

For files with `javascript` or `typescript` language:
- Runs selected text, or entire content if nothing selected
- Output appears in grouped page (unless suppressed — see Output Suppression below)
- TypeScript files are transpiled (types stripped) before execution
- Also available programmatically via `page.runScript()` (equivalent to F5)

### 2. Script Panel

Available on any text file:
- Open via toolbar or context menu
- Monaco editor uses TypeScript language (supports both JS and TS transparently)
- Scripts are always transpiled as TypeScript (no-op for pure JS)
- Scripts have access to `page` and `app` variables

## Script Execution

### Script engine

Located in `/src/renderer/scripting/script-engine.ts`.

The stateless `scriptEngine` takes a `ScriptContext` parameter and does not create or own context. `execute(script, context)` runs an already transpiled script. What the script returns is decided by `compileScriptBody()` (`/src/shared/script-compiler.ts`), which the main-process engine (`main-script.ts`) uses too. It parses the code with acorn as the body of an async function and puts `return (` and `)` around exactly the returned value, so no line moves and nothing runs twice. The rules, in order: code that is one expression as a whole (tried when it does not parse as a body or starts with a block) is returned; code with its own `return` is unchanged; the last statement's expression is returned, including the unbraced branches of an `if`; a `{ … }` object that ends the code is returned; anything else (declarations, loops) is unchanged and gives `undefined`. The leaf `script-globals.ts` owns the ordered `SCRIPT_GLOBALS` list and generates `SCRIPT_PREFIX` and `MODULE_CONTEXT_PREFIX`.

The engine also owns script line numbers. Every form is built by one wrapper, which names the source `persephone-script` (`SCRIPT_SOURCE_NAME`) and keeps the script's own lines in place; `SCRIPT_LINE_OFFSET` is the number of lines in front of them in a stack frame, so a change to the wrapper must change the constant. `toScriptError()` in `script-utils.ts` keeps the name and stack of a thrown `Error`, and `convertToText` subtracts the offset. V8 gives a `new Function` syntax error no position, so both engines append the `(line:column)` that the compiler reports, both 1-based.

### Script library

Located in `/src/renderer/scripting/ScriptLibrary.ts`. The `scriptLibrary` singleton owns lazy sucrase loading, `transpileIfNeeded()`, the initially dirty library cache flag, `invalidateLibraryCache()`, and `prepare()`. Top-level runs transpile TypeScript before preparation, then execute through `scriptEngine`. Preparation loads sucrase, registers library extensions when a path exists, and clears the full cache only when dirty and a path exists.

### ScriptRunner (orchestrator)

Located in `/src/renderer/scripting/ScriptRunner.ts`. Composes `scriptLibrary` and `scriptEngine`; it retains context lifecycle, result handling, and run-mode flags.

The runner increments its private active-run count before dynamically importing `ScriptContext`, then disposes the context and schedules that run's decrement after `SCRIPT_REJECTION_GRACE_MS` (1000 ms). `inRejectionWindow` stays true while any run or grace timer is active, preserving overlapping-run behavior. `GlobalEventService` uses this getter to report unhandled rejections; canceled-rejection suppression remains separate.

### `runWithResult(script, page, language?)`

Creates a `ScriptContext`, transpiles and prepares through `scriptLibrary`, executes through
`scriptEngine`, and disposes the context in a shared `finally` path. The required page model supplies the id for grouped output. It converts the result to text and writes it to the grouped page unless
output is suppressed by `preventOutput()` or direct writes to `page.grouped.content`. If output is
suppressed and execution fails, the error is shown in a `TextDialog`.

### `runWithCapture(script, page?, language?)`

Uses the same context creation, library preparation, engine execution, and disposal path for headless
MCP or programmatic execution. It returns a `McpScriptResult` and does not write to a grouped page.

### `convertToText(value)` (utility)

Located in `/src/renderer/scripting/script-utils.ts`. Converts any JS value to displayable `{ text, language }`:

| Return Type | Output | Language |
|-------------|--------|----------|
| `string` | As-is | `"plaintext"` |
| `object`, `array`, `Map`, `Set` | `JSON.stringify` formatted; at every depth a `Map` is an array of pairs, a `Set` an array, a `BigInt` text, a real cycle `[Circular Reference]` (`shared/script-values.ts`) | `"json"` |
| `Error` | `Name: message` + user stack frames as `script:L:C` (renderer-internal frames are filtered) | `"plaintext"` |
| `undefined` | `"undefined"` | `"plaintext"` |
| `Date`, `RegExp` | Appropriate string representation | varies |

## Script Context (ScriptContext)

Located in `/src/renderer/scripting/ScriptContext.ts`.

`ScriptContext` is the context owner — each instance holds `app`, `page`, `customRequire`, `console`, and other context properties. It serves as the `this` object for script execution via `fn.call(context)`. Multiple instances can coexist (e.g., long-lived autoload context + short-lived F5 context).

```typescript
const ctx = new ScriptContext({ page, origin: "user", libraryPath });
// ... execute script via fn.call(ctx) ...
ctx.dispose();  // releases event subscriptions and file watches
```

The constructor:

1. Creates `releaseList` (shared cleanup array)
2. Creates `AppWrapper` (always), `PageWrapper` (if page provided), and `io` namespace (`createIoNamespace()`) — stored as instance properties
3. `origin` is one of `"user"`, `"agent"`, `"autoload"` or `"board"`; `"agent"` and `"board"` set `isMcp` (Log View start message, ui facade). The origin is also carried in `IAiCallContext` (`IScriptCallContext` requires it); `isAgentCaller` (`scripting/script-origin.ts`) is true for `"agent"` and `"board"`, and `AppWrapper`/`PageCollectionWrapper` derive `openedByAgent` from `"agent"` only. `this.console` is one object for the life of the context (`createScriptConsole`); with a `consoleLogs` array it also records `log`, `error`, `warn`, `info` calls (see step 6 for forwarding).
   ```typescript
   interface ConsoleLogEntry {
       level: "log" | "error" | "warn" | "info";
       args: string[];
       timestamp: number;
   }
   ```
   `ScriptContext` always builds `{ origin, tipCollector }` as the call context; `ScriptRunner` passes `tipCollector` as a constructor option.
4. Creates `customRequire` — a context-bound require function. Resolves `library/` paths to the library folder. Sets `globalThis.__activeScriptContext__` before calling native `require()` so extension handlers inject the correct context prefix. Which modules it reloads: see [Script Library Imports](libraries.md#script-library-imports). If library not linked, throws a descriptive error.
5. Adds `styledText` as an instance property
6. Creates a `ScriptUi` (`script-ui.ts`), whose callable proxy the `ui` getter returns. The first member read or write creates the `UiFacade` (and the Log View page), and from then on the context's `console` is mirrored into that page. It is a prototype getter, not an instance field, so enumerating or serializing the context does not open the Log View.
7. `dispose()` runs the release list: it unsubscribes all event subscriptions made through `app.events` and stops file watches. `ui` keeps working in callbacks that run afterwards.

**Context coexistence:** contexts may end in any order. `app`, `page`, `customRequire` and `ui` are all per-instance, so disposing one context changes nothing in another. A module uses the `ui` of the context that compiled it; an autoload module therefore logs through the autoload context's `ui`.

## Execution Model

`AutoloadRunner.loadScripts()` creates its persistent context with `{ origin: "autoload", libraryPath }`; board calls use `origin: "board"`, MCP execution and `call` use `origin: "agent"`, and F5 uses `origin: "user"`. `page.runScript()` and `TextEditorFacade.runScript()` keep an agent caller's origin (`scriptRunOrigin`) and otherwise run as `"user"`; agent-origin scripts are held to the browser private-page rule (`BrowserAgentGate`, `AutomationSurface.access`, the guarded agent `window.screen`). Agent and board contexts set `isMcp`; an optional console log array continues to control capture independently.

Scripts execute inside an `async function` with `fn.call(context)` where `context` is the `ScriptContext` instance. `SCRIPT_PREFIX` injects context properties as local `var` declarations reading from `this` (the context). There is no `with(this)` proxy chain — scripts access `globalThis` directly for standard APIs (like `Buffer`, `URL`, `setTimeout`).

Two injection mechanisms exist:
- **Top-level scripts:** `SCRIPT_PREFIX` reads from `this` — `var app=this.app,page=this.page,io=this.io,styledText=this.styledText,preventOutput=this.preventOutput,require=this.customRequire,console=this.console;`
- **Library modules (require'd):** `MODULE_CONTEXT_PREFIX` reads from `globalThis.__activeScriptContext__` — set by `customRequire()` during the synchronous `require()` call; only `require` and `console` have native-global fallbacks

Both produce the same result: `app`, `page`, `io`, `styledText`, `preventOutput`, `require`, and `console` are available as local variables in scripts and modules, as is `ui`, which each wrapper binds one function further out.

- **`require()`** — context-bound `customRequire` on `ScriptContext`. Supports `library/` path resolution. Falls back to Node.js native `require` for non-library paths.
- **`ui`** — a local variable bound to the context's `ui` proxy (not on `globalThis`, so a `.js` file outside the script library does not see it). Reading it opens nothing; reading or writing a member creates the Log View page.
- **Always-fresh modules** — library modules are reloaded on every `require()` call (cache cleared per-module). Modules cannot share state across script executions. Use `page.data` or `app.settings` for persistent state.
- **Global pollution** — scripts run in sloppy mode. Unqualified assignments (`x = 5` without `var`/`let`/`const`) leak to `globalThis`. Use `let`/`const` to avoid this.

- **Context-bound require chain:** Each `ScriptContext` creates a `customRequire` function bound to itself. It's injected as the `require` local var in every script. A library module gets `moduleRequire` instead: it resolves relative ids against the module file and passes every other id to `customRequire`. `customRequire` sets `__activeScriptContext__`, calls native require, and the extension handler injects the same context's properties. So the chain propagates through the entire dependency tree.
- `ui` is in neither prefix list. It is a property of the context (`ScriptContext.ui`, a prototype getter over `ScriptUi` in `script-ui.ts`) and is never written to `globalThis`. The wrappers bind it one function further out than the script or module body, so either may declare its own `ui`:
  - top-level script: `var ui=this.ui;return (async function() { <SCRIPT_PREFIX>` + body;
  - library module (`wrapModuleCode`): `var ui=globalThis.__activeScriptContext__?.ui;return Reflect.apply(function __persephoneModule(exports,require,module,__filename,__dirname){<MODULE_CONTEXT_PREFIX>` + code + `},this,arguments);`. `userStackFrames` shows a `__persephoneModule` frame as `Object.<anonymous>` and drops the two frames under it: the inner call and Electron's own module wrapper.

## Grouped Pages & Output Suppression

When a script accesses `page.grouped`:
1. If no grouped page exists, one is automatically created
2. The new page is grouped (side-by-side) with the source page
3. Script return value is written to the grouped page (default behavior)

```javascript
// This automatically creates and groups a new page
page.grouped.content = 'Output here';
page.grouped.language = 'json';
await page.grouped.editorSwitches.switchTo('grid-json');
```

### Output Suppression

By default, `runWithResult` writes the script's return value to the grouped page. This can be suppressed in three ways:

1. **`preventOutput()`** — explicitly called in the script. Use when the script handles its own output (e.g., creates custom pages, shows notifications) or needs no output at all.

2. **`page.grouped.content` write detection** — if the script writes to `page.grouped.content`, the default output is suppressed automatically. This prevents the return value from overwriting script-managed output.

3. **`ui` access** — accessing the `ui` global creates a Log View page grouped with the source page, which sets `groupedContentWritten = true`. The `ui` facade handles its own output.

All three mechanisms set flags on `ScriptOutputFlags` (tracked in `ScriptContext`). The `GroupedPageWrapper` subclass intercepts `content` setter to set the `groupedContentWritten` flag.

When output is suppressed and the script throws an error, the error is displayed via `TextDialog` (a Monaco-based dialog) instead of the grouped page.

## Script Triggers

| Trigger | Location | Language | What Runs |
|---------|----------|----------|-----------|
| F5 (script panel open) | `TextPageKeymap` -> `run-page-script.ts` | Always `"typescript"` | Script panel content |
| F5 (script panel closed, JS/TS file) | `TextPageKeymap` -> `run-page-script.ts` | From editor language | Page content (or selection) |
| Run button (script panel) | `ScriptPanelView.ts` | Always `"typescript"` | Script panel content |
| MCP `script.execute` | `mcp-call-rpc.ts` | Caller-specified (optional) | Script from an MCP call path |
| Autoload (window open) | `AutoloadRunner.ts` | Determined by file extension | Registration scripts from `library/autoload/` |

`isScriptLanguage` (`scripting/transpile.ts`) decides which page languages F5 and `runScript()` run.

## Auto-Cleanup Lifecycle

Editor facades are stateless wrappers — there is nothing to release when a script ends. Event subscriptions made through `app.events` and watches made through `app.fs.watch` are tracked and released automatically. A shared `releaseList` ensures cleanup:

```
1. Script starts → new ScriptContext() creates releaseList = []
2. Script reads page.editor
   → returns a stateless GridEditorFacade wrapping page.mainEditor (GridEditor)
   → no entry added to releaseList
3. Script calls app.events.fileExplorer.itemContextMenu.subscribe(handler)
   → events proxy intercepts subscribe(), calls real subscribe()
   → releaseList.push(release)
   → return release
4. Script completes (or throws)
5. context.dispose() iterates releaseList
   → release()  (removes event handler)
```

The `releaseList` is shared across all wrappers: `AppWrapper → PageCollectionWrapper → PageWrapper`. Event subscriptions and filesystem watches are released when their script context is disposed. Normal runs dispose on completion; autoload contexts persist until reload or teardown.

### Events Proxy

`AppWrapper.events` returns a recursive proxy that wraps `app.events`. When a script calls `subscribe()` on any EventChannel, the proxy intercepts the call, subscribes on the real channel, and pushes the returned `() => void` disposer to the `releaseList`. This means scripts never need to manually release subscriptions — cleanup happens automatically when `ScriptContext.dispose()` is called. The proxy also exposes `send()` and `sendAsync()` methods, allowing scripts to trigger events through the pipeline (e.g., `app.events.openRawLink.sendAsync(event)`).

`AppWrapper.fs` lazily proxies the current filesystem singleton, binding ordinary methods to it and
tracking the idempotent disposer returned by `watch`. A watch survives the removal of its path (a
`deleted` change, then `rescan` when it is back); errors and revocations are terminal. Archive and asar
paths report an asynchronous error. It also forwards the filesystem's AiVision descriptor so call-tree paths such
as `fs.read` resolve as methods rather than plain values. The callback-based API is intended for
scripts rather than direct MCP calls. A script watch follows its path like every renderer watch: main recovers it (see
[moved files](../text-documents.md#following-moved-file-sources)).

## Background Worker Execution (`app.runAsync`)

Scripts run on the renderer main thread, which means CPU-intensive operations (file scanning, TypeScript program creation, large data processing) freeze the UI. `await ui()` helps with short pauses but can't prevent freezes during CPU-bound loops.

`app.runAsync(fn, data, proxy?)` offloads a function to a background worker thread via the main process:

```
Renderer                    Main Process               Worker Thread
────────                    ────────────               ─────────────
app.runAsync(fn, data, proxy)
  │
  ├─ IPC: WorkerChannel.start ──▶ spawn worker_thread
  │                                  │
  │                                  ├──▶ fn(data, proxy)
  │                                  │      require('fs') ✓
  │                                  │      require('path') ✓
  │                                  │
  │  ◀── WorkerChannel.proxyCall ────┤     await proxy.onProgress(...)
  │  execute callback on renderer    │
  │  ─── WorkerChannel.proxyResult ──┤──▶  continues
  │                                  │
  │  ◀── WorkerChannel.result ───────┘     return result
  │
  resolve promise
```

### Two-parameter design

- **`data`** — Plain serializable data cloned into the worker. Fast local access, no round-trips. Must be structured-clone-compatible (no functions, DOM elements, class instances).
- **`proxy`** — Any object transparently proxied back to the renderer. Every property read, write, or method call round-trips via IPC. Use for callbacks, progress handles, app API references.

### Architecture

The renderer cannot use Node.js `worker_threads` directly (Electron V8 limitation). Instead:

1. **WorkerRunner** (`/src/renderer/scripting/worker/WorkerRunner.ts`) — Renderer side. Sends IPC to main, handles proxy call/set messages, wraps `proxyObj` in `Proxy.revocable()` for safe cleanup.
2. **worker-host** (`/src/main/processes/worker-host.ts`) — Main process. Receives IPC, spawns `worker_threads.Worker` with inline code (eval mode), forwards proxy messages between worker and renderer.
3. **Inline worker code** — Embedded as a string in `worker-host.ts`. Includes Sucrase helpers (`_optionalChain`, `_nullishCoalesce`, etc.) so transpiled functions work correctly, a recursive `Proxy` factory for the proxy parameter, and a message handler.
4. **IPC channels** — Defined in `/src/ipc/worker-channels.ts`. Protocol: `start`, `result`, `error`, `proxyCall`, `proxySet`, `proxyResult`.

### Proxy mechanism

The worker-side proxy is a recursive `Proxy` over a function target:
- **`get`** — returns a new proxy with extended path (supports nested access like `proxy.progress.setLabel`)
- **`then`** — `await proxy.a.b` sends `proxy-call` with `read: true` and resolves to a copy of the value (a function property is an error); the root proxy has no `then`
- **`set`** — sends fire-and-forget `proxy-set` message (no await needed)
- **`apply`** — sends `proxy-call` message, returns a Promise that resolves when the renderer responds

On the renderer side, `WorkerRunner` resolves the path on the real `proxyObj`, executes the method or reads the property, and sends the result back.

### Lifecycle

- Each `runAsync` call spawns a fresh worker thread and terminates it after completion
- A worker that exits without a result (for example `process.exit()`) rejects the call with an error
- Closing or reloading the window that started a worker terminates it
- The proxy object is wrapped in `Proxy.revocable()` — after completion, any access throws `TypeError`
- Worker errors propagate to the renderer as rejected promises

### AppWrapper integration

`AppWrapper.runAsync` uses dynamic `import()` to load `WorkerRunner` on first use. The worker module is only loaded when a script actually calls `app.runAsync`.
