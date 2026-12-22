# US-2453: Script errors keep their name and line

**Epic:** [EPIC-254](../../epics/EPIC-254.md) · **Finding:** SCR-B7 · **Status:** Implemented (not yet reviewed)

## Goal

A failing script shows the error name, the message and the line of the user's own script, on the output page (F5) and in
the MCP `script.execute` result. Persephone's own frames stay hidden, in dev and in the packaged app.

## Background

Confirmed in the code.

- `scripting/ScriptRunner.ts` (`executeWithContextAndFlags`, `catch`) returns `new Error(errMessage(error))`. The new
  stack has only host frames, so the script position is lost. Commit 9eefca93 changed this line from
  `error instanceof Error ? error : new Error(String(error))`. That commit (EPIC-220, restore after window ready) states
  no reason, and nothing else reads the object: `runWithCapture` and `runWithResult` only use `instanceof Error` and
  `convertToText`. The change only improved the text of a non-Error throw. Keeping same-realm Errors brings nothing back.
- `scripting/script-utils.ts` `convertToText` always writes `Error:` and never the name.
- `filterRendererInternalFrames` hides only three source paths. Packaged builds load bundled `file://` chunks, so those
  paths do not match there, and host frames with install paths would show.
- `scripting/script-engine.ts` compiles with `new Function`, so V8 lines are not script lines: 2 header lines, the IIFE
  line and the `SCRIPT_PREFIX` line. The offset is 4. Before the regression the printed line was 4 too high.
- The implicit-return path is also wrong: `script.trim()` drops leading blank lines, and a one-line statement such as
  `a.b();` gets an empty line before `return` (reported one line too low on the page). The "trailing expression after
  `}`" branch has the same extra line.
- The wrapper calls its own IIFE (`}).call(this);`), which adds a second script frame pointing past the script.
- Sync, after-`await` and nested-function errors all carry a script frame (checked with `node`).
- TypeScript: sucrase keeps line numbers, also for multi-line types and `import type`. A TS syntax error already has
  `(line:col)` in its message. Value imports are not supported in scripts (`SyntaxError`, unchanged).
- A JavaScript syntax error from `new Function` has no position at all.

Consumers of the runner result, all covered by the two runner methods:

| Path | Entry |
|---|---|
| F5, toolbar Run, script panel, `editor.runScript` facade | `run-page-script.ts` → `runWithResult` |
| `page.runScript()` | `api-wrapper/PageWrapper.ts` → `runWithResult` |
| MCP / board `script.execute`, `script.result` | `ai-vision/root.ts` `ScriptNode` → `runWithCapture` |
| Output suppressed and failed | `ui.textDialog` inside `runWithResult` |

Autoload (`AutoloadRunner.ts`) has its own catch and shows a toast with the message. Toolsets and links do not use the
runner.

### What the user and the agent see

Script (JavaScript), lines 1-5: `const a = 1;` / `const m = null;` / (blank) / `m.value;` / `const d = 1;`

Today:

```
Error: Cannot read properties of null (reading 'value')
```

After:

```
TypeError: Cannot read properties of null (reading 'value')

Stack trace:
    at script:4:3
```

| Case | Today | After |
|---|---|---|
| JS syntax error on line 3 | `Error: Unexpected token ';'` | `SyntaxError: Unexpected token ';' (3:11)` |
| `throw "text"` | `Error: text` | same |
| `throw { code: 7 }` | `Error: Unexpected error` | `Error: {"code":7}` |
| `throw undefined` | `Error: Unexpected error` | `Error: undefined` |

MCP keeps `isError: true` and the same text in `text`.

## Implementation Plan

Write the tests first (below) and run them on the unfixed code.

### 1. `src/renderer/scripting/script-engine.ts` (owner of the wrapper and its line offset)

- [x] Export `SCRIPT_SOURCE_NAME = "persephone-script"` and `SCRIPT_LINE_OFFSET = 3`.
- [x] Add one private helper and use it for all five wrapper strings:

```ts
// 2 header lines from new Function + this first line = SCRIPT_LINE_OFFSET.
const wrap = (body: string) =>
    `return (async function() { ${SCRIPT_PREFIX.trimEnd()}\n${body}\n});\n//# sourceURL=${SCRIPT_SOURCE_NAME}`;
```

  Expression form: `wrap(`return (${script}\n);`)`. Keep `return (` on the same line as the script: V8 reports the
  `return` position for a direct call such as `foo()`.
- [x] The wrapper no longer calls itself. Run both forms with `fn.call(context).call(context)`.
- [x] A last line that is a `//` comment: run the script as-is. `return (// ...)` does not compile, so such a
  script failed with a `SyntaxError` before it ran.
- [x] `wrapScriptWithImplicitReturn`: split `script.trimEnd()` (not `trim()`), so leading blank lines stay.
- [x] Do not add a line before `return`: `const head = lines.length > 1 ? beforeLast + "\n" : "";`. In the trailing
  expression branch use `` `${declPart};return (${trailing});` `` on one line.
- [x] Around the statement-form `new Function` only: on `SyntaxError`, ask
  `scriptLibrary.findSyntaxErrorPosition(script)` and append ` (line:col)` to `error.message`, then rethrow.

### 2. `src/renderer/scripting/ScriptLibrary.ts` (owner of sucrase)

- [x] `findSyntaxErrorPosition(script): string | undefined`: run the loaded transform with `{ transforms: [] }` in a
  `try`; return the `(\d+:\d+)` from the thrown message, else `undefined`. `prepare()` has already loaded sucrase.
  Sucrase accepts some V8 errors (a duplicate `const`, or `const page`); those stay without a line.

### 3. `src/renderer/scripting/script-utils.ts` (owner of error text)

- [x] Add `toScriptError(thrown: unknown): Error`:
  - `thrown instanceof Error` → return it.
  - `Object.prototype.toString.call(thrown) === "[object Error]"` (another realm) → new `Error` with the same
    `message`, `name` and `stack`.
  - otherwise `new Error(errMessage(thrown, JSON.stringify(thrown) ?? String(thrown)))`. Guard `JSON.stringify` with
    `try` (cycles, BigInt) and fall back to `String(thrown)`.
- [x] `convertToText`: header `` `${value.name || "Error"}: ${value.message}\n` ``. The stack section holds frames only
  (no repeated header line).
- [x] Replace `RENDERER_INTERNAL_STACK_PATHS` and `SCRIPT_FRAME`. Read only lines that match `^\s*at `:
  - `^(\s*)at (?:(.+?) \()?persephone-script:(\d+):(\d+)\)?$` → `at script:L:C` or `at name (script:L:C)`, where
    `L = line - SCRIPT_LINE_OFFSET`. Drop the wrapper's `eval` name; V8 reports it with the
    receiver (`ScriptContext.eval`, renamed when minified), so match `^(async )?(\w+\.)?eval$`.
  - Drop host frames: any `http://`, `https://`, `file:`, `node:` or `app.asar` location, and `at new Function`.
    All renderer code is loaded by URL, in dev and packaged. This replaces the path list.
  - Keep the rest: library and `require`d files (plain disk paths) and `eval` inside the script.

```ts
// before
let errorText = `Error: ${value.message}\n`;
// after
let errorText = `${value.name || "Error"}: ${value.message}\n`;
```

### 4. `src/renderer/scripting/ScriptRunner.ts`

```ts
// before
result: new Error(errMessage(error)),
// after
result: toScriptError(error),
```

- [x] Drop the `errMessage` import.

### 5. `src/renderer/scripting/script-globals.ts` (same mistake in library modules)

`MODULE_CONTEXT_PREFIX` ends with `";\n"`, so every line reported for a library module is one too high.

- [x] End it with `";"`. Its only user is `library-require.ts`, which needs no change.

### 6. Documents

- [x] `assets/guides/agents/scripting/index.md` ("A thrown exception"): text is `Name: message`, then
  `at script:line:column`; lines count from the first line of the submitted code; some JavaScript syntax errors give a
  position `(line:col)`, others (duplicate declaration) give none.
- [x] `assets/guides/scripting/index.md` ("On error"): same, plus: when a selection runs, lines count from the start of
  the selection.
- [x] `doc/architecture/scripting.md` (`convertToText` table, `Error` row): name + message + `script:L:C` frames.

## Tests (`integration-test/tests/core/scripting/scripting.test.mjs`)

**`F5 shows the error name and script line on the output page`**

1. `addEditorPage("monaco", "javascript", "us-2453-f5.js", "const a = 1;\nconst m = null;\n\nm.value;\nconst d = 1;")`,
   `showPage`.
2. Click the page editor and `pressKey("F5")`, as in `shell/shortcuts/shortcuts.test.mjs` "F5 runs the active
   JavaScript page".
3. `waitFor` the grouped page content to include `reading 'value'`.
4. Expect it to contain `TypeError: ` and `at script:4:`, and not `http://` or `src/renderer`. Close both pages.

Unfixed: the content is only `Error: Cannot read properties of null (reading 'value')`, so `TypeError: ` fails.

**`script.execute reports the error name and script line`** — `ctx.app.script.execute(code, page.id, language)` for
each row; expect `isError` true, the strings below, and no `http://` / `src/renderer` in `text`.

| Code | Language | `text` contains |
|---|---|---|
| `"const a = 1;\nawait new Promise(r => setTimeout(r, 5));\nthrow new TypeError('late');"` | javascript | `TypeError: late`, `script:3:` |
| `"\n\nnull.x;"` | javascript | `TypeError: `, `script:3:` |
| `"page.data.us2453.y();"` | javascript | `TypeError: `, `script:1:` |
| `"const a = null;\na.x;\n// trailing comment"` | javascript | `TypeError: `, `script:2:` |
| `"type T = {\n a: number\n};\nthrow new RangeError('ts');"` | typescript | `RangeError: ts`, `script:4:` |
| `"const a = 1;\nconst b = 2;\nconst c = ;"` | javascript | `SyntaxError: `, `(3:11)` |
| `"throw { code: 7 };"` | javascript | `Error: {"code":7}` |

Unfixed: the first row already fails (`Error: late`, no line).

### Results

Unfixed code (8 passed, 2 failed):

```
F5 ...: Expected "Error: Cannot read properties of null (reading 'value')\n\nStack trace:\nError: Cannot read properties of null (reading 'value')\n    at async runPageScript (http://localhost:5273/src/renderer/scripting/run-page-script.ts?t=...:35:2)" toContain "TypeError: ".
script.execute ...: Expected "Error: late\n" toContain "TypeError: late".
```

Fixed code: `core/scripting` 10 passed, 0 failed, twice. `npm run typecheck` and eslint on `src/renderer/scripting` pass.

The old and new `script-engine.ts` were also run side by side in `node` over 58 scripts (`this`, `await`, implicit return,
one-line, comment and template-string endings, run counts): results differ only for scripts that did not compile before
(they end with a `//` comment).

## Concerns (resolved)

- **Columns:** not exact on the first line of a one-expression script and on an implicit-return last line (`return (` is
  added in front). Decision: keep `line:column` as V8 gives it; guides and tests rely on the line.
- **Comment after code on the last line** (`a = 1; // note`, or `a // note` after other statements) still fails with a
  `SyntaxError`, as before. Not changed.
- **Selection run:** line numbers are relative to the selected text. Documented, not changed.
- **Packaged builds:** the dev suite cannot prove the `file:` filtering. The rule is by URL scheme, so no build-specific
  path is involved. A `--prod` run of this module is an optional check.
- **Deep host stacks:** V8 keeps 10 frames. A script frame can be cut off after a deep internal throw. Not changed.
- **Existing tests** only look for the message text, and library/engine behavior (US-2370, run once) is unchanged.
- **Sibling:** `main.script.execute` (`src/main/mcp/ai-vision/main-script.ts`) also returns only the message. It is a
  separate compiler scheduled with SCR-2 / SCR-B8; not in this task.
- No new messages, no `window.persephone` change, so no bridge version bump.

## Acceptance Criteria

- [x] F5 and `script.execute` show the error name, message and the correct script line, sync and after `await`.
- [x] No Persephone URL or path appears in the stack.
- [x] JavaScript syntax errors show `(line:col)` where sucrase finds one.
- [x] Non-Error throws show what was thrown.
- [x] Both new tests failed before the fix and pass after it; `core/scripting` stays green.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/scripting/script-engine.ts` | Wrapper, line offset constants, syntax position |
| `src/renderer/scripting/ScriptLibrary.ts` | `findSyntaxErrorPosition` |
| `src/renderer/scripting/script-utils.ts` | `toScriptError`, name in header, frame filter |
| `src/renderer/scripting/ScriptRunner.ts` | Keep the original error |
| `src/renderer/scripting/script-globals.ts` | Library module line offset |
| `assets/guides/agents/scripting/index.md`, `assets/guides/scripting/index.md`, `doc/architecture/scripting.md` | Text |
| `integration-test/tests/core/scripting/scripting.test.mjs` | Two tests |

No change: `run-page-script.ts`, `ai-vision/root.ts`, `PageWrapper.ts`, `TextEditorFacade.ts`, `library-require.ts`,
`AutoloadRunner.ts`, `src/main/mcp/tools/call-tools.ts`, `src/shared/utils.ts`.
