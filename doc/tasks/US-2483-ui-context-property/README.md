# US-2483: `ui` belongs to the script's context

**Epic:** [EPIC-261](../../epics/EPIC-261.md) · **Findings:** SCR-1, SCR-B1 · **Status:** Planned

## Goal

A script keeps its own `ui` until its last line, and in callbacks that run later, whatever runs beside it. No
context writes `globalThis.ui`.

## Background

- `scripting/ScriptContext.ts`: each context saves the `globalThis.ui` property descriptor, installs its own getter and
  restores the saved one in `dispose()`. That is right only when contexts end in reverse order. `call` builds a context
  (`ai-vision/call.ts`) and `script.execute` builds a second one (`ScriptRunner`); a "pending" answer disposes the outer
  one first, so the running script loses `ui`.
- The getter returns a callable `Proxy`: `await ui()` yields, any member read or write builds the `UiFacade` (and the
  Log View page) lazily, then installs console forwarding.
- `scripting/script-globals.ts` builds `SCRIPT_PREFIX` (read by `script-engine.ts`) and `MODULE_CONTEXT_PREFIX` (read by
  `library-require.ts`). A script may declare its own `const`/`let`/`class`/`var`/`function ui`, so `ui` must not be a
  `var` in the same function as the script.
- Node compiles a module as `(function (exports, require, module, __filename, __dirname) { … })` and calls it with
  `this = exports`. sucrase's `imports` output starts with `"use strict";` on the module's first line; after the prefix it
  is not a directive, so modules run sloppy today and must stay so.
- Contexts are built by `ScriptRunner`, `ai-vision/call.ts`, `api/boards/board-host-rpc.ts` and `AutoloadRunner`. None of
  them needs a change.
- No code reads `globalThis.ui` or `window.ui` (searched `src`, `assets/guides`, `assets/editor-types`, `boards-assets`,
  `integration-test/tests`). `assets/editor-types` declares a global `ui` for IntelliSense; it stays correct.

### Exact wrapper strings

Top-level script (`script-engine.ts`); one added statement on the **first** line, so no line moves:

```ts
`${SCRIPT_UI_PREFIX}return (async function() { ${SCRIPT_PREFIX.trimEnd()}\n${body}\n});\n//# sourceURL=persephone-script`
// SCRIPT_UI_PREFIX === "var ui=this.ui;"
```

Library module (`script-globals.ts`); the text given to `module._compile`:

```ts
"var ui=globalThis.__activeScriptContext__?.ui;"
+ "return Reflect.apply(function __persephoneModule(exports,require,module,__filename,__dirname){"
+ MODULE_CONTEXT_PREFIX + compiled + "\n},this,arguments);"
```

Checked with `node` (v24, `Module._compile` and `new Function`, sucrase `typescript` + `imports`):

| Case | Result |
|---|---|
| `var ui = ui \|\| "x"` (script and module) | `"x"`, as today |
| `const` / `let` / `class` / `function ui` | the script's own value |
| module `this === module.exports`, `arguments.length === 5`, `var exports = exports \|\| {}` | unchanged |
| module `require` (re-bound by `MODULE_CONTEXT_PREFIX`), `__filename`, `__dirname` | unchanged |
| module `const require` / `const exports` / `let module` | `Identifier … has already been declared`, as today |
| module ending in a `//` comment without a newline | compiles (`\n` before `}`) |
| module with a top-level `return` | allowed, as today |
| module line numbers | unchanged (no newline in front) |
| `this === undefined` inside a sucrase module | `false`, as today |

### Stack frames (measured)

- Script frames are unchanged: line 1 of the script is `persephone-script:4`, so `SCRIPT_LINE_OFFSET` **stays 3**, and the
  wrapper is still named `Object.eval` (`WRAPPER_NAME` matches it). The outer function returns before the script runs, so it
  adds no frame.
- A module frame gets a second one from Node's wrapper, which calls the inner function:

```
    at Object.__persephoneModule (C:\…\lib.js:3:6)
    at Object.<anonymous> (C:\…\lib.js:1:44)        <- the call of the inner function
    at Module._compile (node:internal/modules/cjs/loader:1871:14)
```

`userStackFrames` renames the first to `Object.<anonymous>` (today's text) and drops the second.

### Behavior after the change

- `ui` is a local variable: a `.js` file outside the script library, and `globalThis.ui` / `window.ui`, no longer see it
  (listed in the epic's table).
- A callback that runs after the script ended (`setTimeout`, an event handler) keeps its `ui`: the closure holds the
  context's proxy. The first member read then creates or reuses the Log View. `dispose()` still releases view models and
  subscriptions only.
- An autoload module's `ui` is the autoload context's, also when its handler is called while another script runs. That
  script's output is then not suppressed by the handler's logging.
- A module uses the `ui` of the context that compiled it, exactly as it already does for `app` and `page`. Modules in the
  library folder are re-compiled on every `require`.
- Console forwarding is not changed (see Concerns).

## Implementation Plan

Write the tests first (below) and run them once on the unfixed code.

### 1. New `src/renderer/scripting/script-ui.ts` (owns the facade, its page and console forwarding)

```ts
import type { EditorModelInstance as EditorModel } from "../editors/base";
import { pages } from "../api/pages";
import { getOrCreateMcpLogViewEditor } from "../api/mcp/log-view-access";
import { UiFacade } from "./api-wrapper/UiFacade";
import type { ConsoleLogEntry, ScriptOutputFlags } from "./ScriptContext";

/** A script's `ui`: the facade's members, and `await ui()` to yield to the event loop. */
export type ScriptUiProxy = UiFacade & (() => Promise<void>);

export interface ScriptUiOptions {
    page: EditorModel | undefined;
    outputFlags: ScriptOutputFlags;
    isMcp: boolean;
    consoleLogs?: ConsoleLogEntry[];
    /** Called with the forwarding console once a facade exists. */
    setConsole: (console: Record<string, unknown>) => void;
}

/** One context's `ui`. Nothing opens until a member is read or written. */
export class ScriptUi {
    readonly proxy: ScriptUiProxy;
    private facade: UiFacade | undefined;
    private logPageId: string | undefined;

    constructor(private readonly options: ScriptUiOptions) {
        const yieldFn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
        this.proxy = new Proxy(yieldFn, {
            get: (_target, prop, receiver) => Reflect.get(this.ensureFacade(), prop, receiver),
            set: (_target, prop, value, receiver) => Reflect.set(this.ensureFacade(), prop, value, receiver),
        }) as unknown as ScriptUiProxy;
    }

    private ensureFacade(): UiFacade {
        // Re-create the facade if the user closed the Log View page.
        if (this.facade && this.logPageId && !pages.query.findPage(this.logPageId)) this.facade = undefined;
        if (!this.facade) {
            this.facade = this.openFacade();
            this.options.setConsole(forwardingConsole(this.facade, this.options.consoleLogs));
        }
        return this.facade;
    }

    private openFacade(): UiFacade { /* body of today's initializeUiFacade; sets this.logPageId */ }
}
```

- [x] Move `initializeUiFacade` into `openFacade` unchanged (inputs from `this.options`).
- [x] Move `installConsoleForwarding` here as `forwardingConsole(facade, consoleLogs)`; it returns the console object
  instead of assigning `context.console`.
- [x] Move `serializeArg` here and export it; `ScriptContext`'s capture console imports it.

### 2. `src/renderer/scripting/ScriptContext.ts`

```ts
// add
private readonly scriptUi: ScriptUi;
/** A prototype getter, so enumerating or serializing the context never reads a member of `ui`. */
get ui(): ScriptUiProxy { return this.scriptUi.proxy; }

// constructor, after the console block
this.scriptUi = new ScriptUi({
    page, outputFlags: this.outputFlags, isMcp, consoleLogs,
    setConsole: (console) => { this.console = console; },
});
```

- [x] Delete `previousUiDescriptor`, the whole `ui` getter block, the restore block in `dispose()`,
  `initializeUiFacade`, `installConsoleForwarding`, and the imports of `pages`, `UiFacade` and
  `getOrCreateMcpLogViewEditor`.
- [x] Correct the class comment (no stack-based getter).
- [x] Do not make `ui` an instance field: `JSON.stringify(context)` would read `ui.toJSON` and open the Log View.

### 3. `src/renderer/scripting/script-globals.ts`

`SCRIPT_GLOBALS`, `SCRIPT_PREFIX` and `MODULE_CONTEXT_PREFIX` keep their values. Add:

```ts
/** `ui` sits one function further out than the other globals, so a script may declare its own. */
export const SCRIPT_UI_PREFIX = "var ui=this.ui;";

/** Name of the function a library module body runs in; `script-utils.ts` tells its frames by it. */
export const MODULE_WRAPPER_NAME = "__persephoneModule";

/**
 * The source compiled for a library module. The body gets its own function so it may declare its own
 * `ui`; it receives Node's wrapper parameters, `this` and `arguments`. No newline goes in front.
 */
export function wrapModuleCode(code: string): string {
    return "var ui=globalThis.__activeScriptContext__?.ui;" +
        `return Reflect.apply(function ${MODULE_WRAPPER_NAME}(exports,require,module,__filename,__dirname){` +
        MODULE_CONTEXT_PREFIX + code + "\n},this,arguments);";
}
```

- [x] Replace the two "`ui` is NOT included" comments.

### 4. `src/renderer/scripting/library-require.ts`

```ts
// before (both the .ts and the .js handler)
._compile(MODULE_CONTEXT_PREFIX + compiled, filename);
// after
._compile(wrapModuleCode(compiled), filename);
```

### 5. `src/renderer/scripting/script-engine.ts`

```ts
// before
const wrap = (body: string): string =>
    `return (async function() { ${SCRIPT_PREFIX.trimEnd()}\n${body}\n});\n//# sourceURL=${SCRIPT_SOURCE_NAME}`;
// after
const wrap = (body: string): string =>
    `${SCRIPT_UI_PREFIX}return (async function() { ${SCRIPT_PREFIX.trimEnd()}\n${body}\n});\n//# sourceURL=${SCRIPT_SOURCE_NAME}`;
```

### 6. `src/renderer/scripting/script-utils.ts`

```ts
const MODULE_FRAME = new RegExp(`^(\\s*at )(?:[\\w$]+\\.)?${MODULE_WRAPPER_NAME} \\((.+):(\\d+:\\d+)\\)$`);
```

In `userStackFrames`, before the other two checks:

```ts
// The frame after a module frame is the line that called the module's function.
if (wrapperCall && line.includes(`${wrapperCall}:1:`)) { wrapperCall = undefined; continue; }
const moduleFrame = MODULE_FRAME.exec(line);
if (moduleFrame) {
    const [, at, file, position] = moduleFrame;
    frames.push(`${at}Object.<anonymous> (${file}:${position})`);
    wrapperCall = file;
    continue;
}
```

with `let wrapperCall: string | undefined;` above the loop.

### 7. Documents

- [x] `doc/architecture/scripting.md`:
  - § "Script library" bullets: replace "`ui` is excluded from both prefixes…" with the context property and the two
    wrapper strings.
  - § "Script Context (ScriptContext)": `dispose()` comment in the code block; constructor steps 3, 6 and 7; the
    "Context coexistence" paragraph (no stack-based getter).
  - The paragraphs after "Two injection mechanisms exist" (`ui` bullet and "Context coexistence").
- [x] `doc/architecture/key-files.md`: add a `script-ui.ts` row beside the `script-globals.ts` row.
- [x] `doc/architecture/folder-structure.md`: add `script-ui.ts` to the `scripting/` tree.
- [x] `assets/guides/scripting/script-library-and-workers.md` (the "same globals" bullet): add that `ui` is a local
  variable of scripts and library modules; a `.js` file outside the library and `globalThis.ui` do not have it.
- [x] `assets/guides/agents/scripting/index.md`, "Reserved globals": `ui` may be redeclared (`page` and `app` may not)
  and is not on `globalThis`.

## Tests

Run results (`core/scripting/script-ui.test.mjs`, dev target):

| Test | Before the change | After |
|---|---|---|
| a script keeps ui after a dialog was answered and other calls ran | failed: `ui is not defined` | passed |
| an F5 script keeps ui when an earlier agent script ends during the run | failed: `ui is not defined` | passed |
| ui is the script's own: not global, kept by a late callback, free to redeclare | failed: `typeof globalThis.ui` is `function` | passed |
| autoload and library modules use their own ui | failed: `ui is not defined` | passed |

Corrections to the test code below, made in the file (expected values unchanged):

- `pageData` and the wait for `us2483Agent` pass `{ retryErrors: true }`: reading a property that is not set yet is a call
  error.
- The dialog test waits 500 ms after the answer. Without it the script resumed inside the answering call's context and
  passed on the unfixed code.

**Electron module wrapper.** A renderer's `Module.wrapper` has a second, inner function, so a module stack also has
Electron's `.call` frame, which plain `node` does not show. `userStackFrames` drops every frame of the same file directly
under the module frame (the inner call and Electron's), not only the `:1:` one in step 6. A module error therefore shows
one frame per module frame; the Electron wrapper frame it showed before is gone.

The epic overrides the "agents never run UI tests" rule: run the two files once before the change and once after it.

New `integration-test/tests/core/scripting/helpers.mjs`:

```js
export const closePages = async (ctx, pageIds) => {
    for (const pageId of new Set(pageIds.filter(Boolean))) {
        try {
            await /* ctx.call remains because the app stand-in cannot pass call options. */ ctx.call("pages.closePage", [pageId], { dialog: true });
            const buttons = await ctx.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => undefined);
            const discard = buttons?.find((button) => /don't save|discard/i.test(button));
            if (discard) await ctx.call("dialogs[0].click", [discard], { dialog: true });
        } catch {
            // Cleanup must not hide the original test failure.
        }
    }
};

export const pagePath = (pageId, member) => `pages[${JSON.stringify(pageId)}].${member}`;
```

New `integration-test/tests/core/scripting/script-ui.test.mjs`:

```js
import { test } from "../../../lib/context.mjs";
import { closePages, pagePath } from "./helpers.mjs";

const LOG_PAGE = "mcp-ui-log";

const logText = (ctx) => ctx.waitFor(
    async (c) => JSON.stringify(await c.app.pages[LOG_PAGE].editor.entries),
    (value) => typeof value === "string",
);

const pageData = (ctx, pageId, key) => ctx.waitFor(
    (c) => c.app.pages[pageId].data[key],
    (value) => typeof value === "string",
);

export default [
    test("a script keeps ui after a dialog was answered and other calls ran", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const code = [
                'const answer = await app.ui.input("US-2483 dialog", { value: "go" });',
                'try { ui.log("US-2483 after dialog"); page.data.us2483Dialog = "logged"; }',
                "catch (error) { page.data.us2483Dialog = error.message; }",
                "return answer?.value;",
            ].join("\n");
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2483-dialog.js", code);
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const pending = await ctx.call(pagePath(page.id, "runScript"), [], { dialog: true });
            ctx.expect(pending.pending).toBe(true);
            await ctx.waitFor(
                (c) => c.call("dialogs[0].message", undefined, { dialog: true }),
                (value) => value === "US-2483 dialog",
            );
            await ctx.call("dialogs[0].click", ["OK"], { dialog: true });

            ctx.expect(await pageData(ctx, page.id, "us2483Dialog")).toBe("logged");
            ctx.expect(await logText(ctx)).toContain("US-2483 after dialog");
        } finally {
            await ctx.call("dialogs[0].cancel", [], { dialog: true }).catch(() => {});
            await closePages(ctx, opened);
        }
    }),

    test("an F5 script keeps ui when an earlier agent script ends during the run", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const code = [
                "page.data.us2483F5 = true;",
                "await new Promise(r => setTimeout(r, 500));",
                'try { ui.log("US-2483 f5"); page.data.us2483F5Result = "logged"; }',
                "catch (error) { page.data.us2483F5Result = error.message; }",
            ].join("\n");
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2483-f5.js", code);
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);

            const agent = ctx.call("script.execute", [[
                "page.data.us2483Agent = true;",
                "const end = Date.now() + 10000;",
                "while (!page.data.us2483F5 && Date.now() < end) await new Promise(r => setTimeout(r, 20));",
                'return "released";',
            ].join("\n"), page.id]);
            await ctx.waitFor((c) => c.app.pages[page.id].data.us2483Agent, (value) => value === true);
            await ctx.app.window.screen.click(`[data-name="page-slot"][data-page-id=${JSON.stringify(page.id)}] [data-name="page-editor"]`);
            await ctx.app.window.screen.pressKey("F5");

            ctx.expect((await agent).text).toBe("released");
            ctx.expect(await pageData(ctx, page.id, "us2483F5Result")).toBe("logged");
            ctx.expect(await logText(ctx)).toContain("US-2483 f5");
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("ui is the script's own: not global, kept by a late callback, free to redeclare", async (ctx) => {
        const opened = [LOG_PAGE];
        await closePages(ctx, [LOG_PAGE]);
        try {
            const page = await ctx.app.pages.addEmptyPage();
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);
            const run = async (code) => (await ctx.app.script.execute(code, page.id, "javascript")).text;

            ctx.expect(await run("return typeof globalThis.ui;")).toBe("undefined");
            ctx.expect(await run('return typeof ui + " " + typeof this.ui;')).toBe("function function");
            ctx.expect(await run('var ui = ui || "own"; return ui;')).toBe("own");
            ctx.expect(await run('const ui = "own"; return ui;')).toBe("own");
            ctx.expect(await run('let ui = "own"; return ui;')).toBe("own");
            ctx.expect(await run('function ui() { return "own"; } return ui();')).toBe("own");
            // None of the reads above may open the Log View.
            ctx.expect((await ctx.app.pages.all).some((entry) => entry.id === LOG_PAGE)).toBe(false);

            await run([
                "setTimeout(() => {",
                '    try { ui.log("US-2483 late"); page.data.us2483Late = "logged"; }',
                "    catch (error) { page.data.us2483Late = error.message; }",
                "}, 100);",
                "return 1;",
            ].join("\n"));
            ctx.expect(await pageData(ctx, page.id, "us2483Late")).toBe("logged");
        } finally {
            await closePages(ctx, opened);
        }
    }),

    test("autoload and library modules use their own ui", async (ctx) => {
        const opened = [LOG_PAGE];
        const root = ctx.fixture("us-2483/library");
        const autoloadFile = ctx.fixture("us-2483/library/autoload/us2483.js");
        const reload = '[data-name="autoload-reload"]';
        const previousPath = await ctx.app.settings.get("script-library.path");
        const autoload = [
            'const own = require("library/us2483/own-ui");',
            "export function register() {",
            "    globalThis.__us2483Own = own;",
            "    globalThis.__us2483Log = () => {",
            '        try { ui.log("US-2483 autoload"); globalThis.__us2483Autoload = "logged"; }',
            "        catch (error) { globalThis.__us2483Autoload = error.message; }",
            "    };",
            "}",
        ].join("\n");
        const writeAndShowReload = () => ctx.waitFor(async (c) => {
            await c.app.fs.write(autoloadFile, autoload);
            await c.app.window.screen.waitFor({ selector: reload, state: "visible", timeout: 1500 });
            return true;
        }, Boolean, { retryErrors: true, timeout: 10000 });
        try {
            // A Monaco page initializes the library service, which watches the folder.
            const page = await ctx.app.pages.addEditorPage("monaco", "javascript", "us-2483-autoload.js", "");
            opened.push(page.id);
            await ctx.app.pages.showPage(page.id);
            await ctx.app.fs.mkdir(ctx.fixture("us-2483/library/autoload"));
            await ctx.app.fs.mkdir(ctx.fixture("us-2483/library/us2483"));
            await ctx.app.fs.write(ctx.fixture("us-2483/library/us2483/own-ui.js"), 'var ui = ui || "own";\nmodule.exports = ui; // ends in a comment');
            await ctx.app.fs.write(ctx.fixture("us-2483/library/us2483/broken.js"), "const a = null;\na.x;");
            await ctx.app.settings.set("script-library.path", root);

            // The autoload context is created while this agent script is open, and outlives it.
            const agent = ctx.script([
                "globalThis.__us2483Waiting = true;",
                "const end = Date.now() + 20000;",
                "while (!globalThis.__us2483Log && Date.now() < end) await new Promise(r => setTimeout(r, 20));",
                'return "released";',
            ].join("\n"));
            await ctx.waitFor((c) => c.script("return String(!!globalThis.__us2483Waiting);"), (value) => value === "true");
            await writeAndShowReload();
            await ctx.app.window.screen.click(reload);
            ctx.expect(await agent).toBe("released");

            await ctx.script('setTimeout(() => globalThis.__us2483Log?.(), 100); return "scheduled";');
            ctx.expect(await ctx.waitFor(
                (c) => c.script("return String(globalThis.__us2483Autoload);"),
                (value) => value !== "undefined",
            )).toBe("logged");
            ctx.expect(await ctx.script("return String(globalThis.__us2483Own);")).toBe("own");

            const failure = await ctx.app.script.execute('require("library/us2483/broken")', page.id, "javascript");
            ctx.expect(/broken\.js:2:\d+/.test(failure.text)).toBe(true);
            ctx.expect(failure.text.split("broken.js:").length).toBe(2);
        } finally {
            // Removing the file and reloading disposes the autoload context.
            await ctx.app.fs.delete(autoloadFile).catch(() => {});
            await ctx.app.window.screen.waitFor({ selector: reload, state: "visible", timeout: 3000 })
                .then(() => ctx.app.window.screen.click(reload)).catch(() => {});
            await ctx.script("delete globalThis.__us2483Log; delete globalThis.__us2483Own; delete globalThis.__us2483Autoload; delete globalThis.__us2483Waiting; return 1;").catch(() => {});
            await ctx.app.settings.set("script-library.path", previousPath ?? "").catch(() => {});
            await ctx.app.fs.removeDir(root, true).catch(() => {});
            await closePages(ctx, opened);
        }
    }),
];
```

Expected on the unfixed code: all four fail (`ui is not defined` in the first, second and fourth; `function` instead of
`undefined` in the third). The test host calls are written against its source and were not run; fix a helper call that
does not behave as written, not the expected values.

## Concerns / Open questions

- **Console forwarding does not reach a top-level script (existing, not changed).** The script binds
  `var console=this.console` before `ui` is first read, so `console.log` after `ui.log` in the same script is not
  forwarded; only modules required afterwards get the forwarding console. `doc/architecture/scripting.md` and
  `assets/guides/scripting/scripting-ui-and-io.md` say it is forwarded. Candidate for US-2487 or its own entry.
- **Module stack columns on line 1** move further right (longer prefix). Line numbers are exact.
- **`app` in a late callback** still belongs to a disposed context: its subscriptions and view models are no longer
  released. Not changed.

## Acceptance Criteria

- [x] A script blocked on a dialog, or outlived by another call, can use `ui` afterwards (top-level and library module).
- [x] `globalThis.ui` is never defined; no `defineProperty` on `globalThis` remains in `scripting/`.
- [x] `const` / `let` / `var ui = ui || x` / `function ui` behave as before in scripts and modules.
- [x] Reading `ui` without a member access opens no Log View.
- [x] Script and module stack traces show the same frames and line numbers as before.
- [x] `npm run typecheck` and `npm run lint` pass; the tests failed before and pass after.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/scripting/script-ui.ts` | New: facade, page id, console forwarding |
| `src/renderer/scripting/ScriptContext.ts` | `ui` getter; remove the global |
| `src/renderer/scripting/script-globals.ts` | `SCRIPT_UI_PREFIX`, `MODULE_WRAPPER_NAME`, `wrapModuleCode` |
| `src/renderer/scripting/script-engine.ts` | `var ui=this.ui;` |
| `src/renderer/scripting/library-require.ts` | `wrapModuleCode` |
| `src/renderer/scripting/script-utils.ts` | Module frame filter |
| `doc/architecture/{scripting,key-files,folder-structure}.md`, two guides | Text |
| `integration-test/tests/core/scripting/{helpers.mjs,script-ui.test.mjs}` | New |

No change: `ScriptRunner.ts`, `AutoloadRunner.ts`, `ScriptLibrary.ts`, `run-page-script.ts`, `ai-vision/call.ts`,
`ai-vision/root.ts`, `api/boards/board-host-rpc.ts`, `api-wrapper/UiFacade.ts`, `types/window.d.ts`,
`assets/editor-types/`, `src/main/`.
