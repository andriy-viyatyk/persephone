# EPIC-261: Script runs

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Roadmap item 2.3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). Agent scripts lose `ui`, ordinary scripts fail with a
wrong `SyntaxError`, a main-process script runs its last call twice, and slow calls lose their result. Three owners remove these bugs: `ui` as
a property of the script's own context (SCR-1), one script compiler that parses instead of guessing (SCR-2), and one registry for calls that
outlive their request (SCR-3). The epic also fixes the small open bugs of this area. Findings:
[07-scripting-agent-surface.md](../reviews/code-review-2026-12-21/07-scripting-agent-surface.md).

## Goals

- A script keeps its own `ui` until its last line, however long it runs and whatever runs beside it.
- The value of the last expression is returned, once, for any script layout, in the renderer and in main.
- No forwarded `call` loses its result because it was slow. No action runs twice to get its result.
- Every script that works today still works.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2483](../tasks/US-2483-ui-context-property/README.md) | `ui` belongs to the script's context | SCR-1, SCR-B1 | Done |
| [US-2484](../tasks/US-2484-script-compiler/README.md) | One script compiler | SCR-2, SCR-B2, SCR-B8 | Done |
| [US-2485](../tasks/US-2485-pending-calls/README.md) | One registry for calls that outlive their request | SCR-3, SCR-B4, B5, B6, two of B13 | Done |
| [US-2486](../tasks/US-2486-mcp-server-and-inspector-bugs/README.md) | MCP server and MCP Inspector bugs | SCR-B9 to B12, two of B13 | Done |
| [US-2487](../tasks/US-2487-small-script-bugs/README.md) | Small script-run bugs | four of B13 | Done |

Order: US-2484 after US-2483 (both change `script-engine.ts`). US-2486 and US-2487 are independent.

## Design (binding for the task plans)

### `ui` (US-2483)

- `ScriptContext` gets `readonly ui`: the same lazy callable proxy as today. Nothing opens until a member is read. The
  `globalThis.ui` getter and its save and restore are deleted. The facade, its page id and the console forwarding move to one small class.
- **Injection must change nothing else.** The other globals stay `var`s in the same function as the script, exactly as today (a script's own
  `const page` still fails, `var app = app` still works). Only `ui` sits one function further out, because a script may declare its own
  `const ui`, `let ui`, `class ui` today. `var ui = ui || x` gives `x` today and must do so after.
- Top-level scripts: `var ui=this.ui;` in the outer `new Function` body that already returns the async function.
- Library modules: the module body gets an outer function too, with `exports, require, module, __filename, __dirname` passed as parameters, so
  that `var exports = exports || {}`, `arguments` and `this` behave as now. Module line numbers do not move, and a module that ends with a
  comment line compiles.
- `SCRIPT_LINE_OFFSET` and the wrapper-frame filter of `script-utils.ts` stay right.

### Compiler (US-2484)

- `src/shared/script-compiler.ts`: `compileScriptBody(code)` returns the body text and, when the code does not parse, the position of the
  syntax error. `acorn` is loaded with `import()` on the first script. It never adds or removes a line, so line numbers stay.
- It parses the code **as the body of an async function**, which is what the code becomes (`return`, `await`, `using`, `new.target` are legal).
- Rules, in this order:
  1. The whole text is one expression, or starts with `{` and reads as an object: return it (`{ a: 1 }`, `function(){}`).
  2. There is a `return` outside every nested function: use the code unchanged.
  3. The last statement (empty statements skipped) is an expression: put `return (` and `)` around exactly the expression. It runs once.
  4. The last statement is an `if` whose branch is an expression without braces: the same for each such branch (today this works for
     a branch on its own line).
  5. The last statement is a block that reads as an object literal (`{ a, b }`, `{ a, b };`), also when the code parses only that
     way (`{ a, b: 2 };`): return the object, as today.
  6. Otherwise, or when nothing parses: the code unchanged. V8 then reports the real error.
- Both engines keep only their scope and their time limit. The regular expressions, the last-line guess and `findSyntaxErrorPosition` go away.

### Calls that outlive their request (US-2485)

- `src/renderer/scripting/ai-vision/pending-calls.ts`: `PendingCallRegistry` owns the run ids, the race between result, dialog and time, expiry
  and reading. A call gets an entry only when its caller got a "pending" answer, or when its script result was cut.
- **Keeping:** a running call is never removed. A finished one stays five minutes after it finished, then a timer frees it; at most 32 finished
  results are kept, oldest out first. Reading does not remove it. A thrown error is kept and thrown again on reading.
- **When a call becomes pending:** main sends the renderer the time it has (`pendingAfterMs`): 25 s with the default bridge limit, otherwise two
  seconds less than the declared limit, so declared long waits (test runner, `events.wait`, remote models, capabilities) never turn pending
  first. The renderer subtracts the time it already used.
- **Shapes:** a running call answers with the existing marker `{ pending: true, runId, pendingReason: "running" }`. `script.execute` and
  `script.result` keep their marker for a dialog too. Any other call blocked by a dialog keeps its answer of today (envelope `pending: true`
  with attention) and adds the `runId`, in the text and in `_meta`.
- `script.result(runId)` reads any of them. A script's raw result is shaped again with the reader's `maxLength`; another call's shaped answer is
  delivered as it was (value, image, error with its code, `truncated`).
- The script context of a pending call is disposed when the call ends, not when the pending answer leaves.
- Which paths handle their own pending state, and the fixed long waits, are rows in `ai-vision-call-policy.ts`; the text matches in
  `attention.ts` and `call-tools.ts` go away.
- A run id is a random UUID and works only in the window that ran the call, as today. The text names the path with its `windows[i].` prefix.
- The test runner's client follows a "running" answer with `script.result` until its own time limit ends. It never repeats the call.

## Decisions

- D6: more agent calls may answer "still running, ask for the result" (the review's recommendation). D8: Opus and Sonnet agents.
- SCR-B4: ai-vision 2.0.0 already returns the text, cut (checked with `shapeResult`: 20,001 characters give 19,891 and `truncated`). What is left:
  a cut result carries a `runId`, so the agent reads the rest without running the script again.
- The second half of SCR-B10 (a save during the first load) was fixed by EPIC-257.

## Left out

- SCR-4 to SCR-10. From SCR-6 only the rows that SCR-3 needs.

## Behavior of the compiler before the change

189 script runs were made through `script.execute` and `main.script.execute` at commit `67b188761`. Everything that returned a value then must
return the same value, except these intended differences:

| Script | Before | After |
|---|---|---|
| last expression over several lines, or followed by a comment, `;;`, or on a line with other statements | `SyntaxError` or `undefined` | its value |
| `for (…)` or `while (…)` with an unbraced body on the last line | renderer: left the loop after one turn and returned that value | the loop runs to its end, `undefined` |
| `if (a) x` on one line | `undefined` | `x` |
| `{ a }` as the last statement, without `;` | `undefined` | the object |
| only a lone declaration `async function f(){}` or `function* g(){}` (main: any lone function or class) | the function itself | `undefined` |
| main: last call after other statements | ran twice | runs once |
| `if (a)` / `x` / `else` / `y` on own lines, first branch taken | `undefined` | `x` |
| `label: 5`, `debugger`, only a block comment, `{ … };` over several lines, `class {}` | `SyntaxError` | runs; the object or class where there is one |
| a syntax error | often no position | `(line:column)` when the parser finds it |
| `a) + (b` | evaluated as `(a) + (b)` | `SyntaxError` |
| `globalThis.ui`, `window.ui`, and `ui` in a `.js` file outside the script library | the running script's `ui` | does not exist |

## Notes

### 2026-12-23

- Epic created. All findings were read in the code at commit `67b188761`.
- All plans were checked against the source. Every new test was run on the unfixed code first and failed for the expected reason.
- Electron's renderer puts a second wrapper around every module, so the stack filter drops two frames under a library module's frame.
- `/review` found that `else(c)` without a space became `elsereturn (…)`; fixed, with a test row.
- **The production app did not start** (`WindowScreen is not a constructor`) after US-2483 changed the first imports of `ScriptContext`; dev and
  `build-prod` showed nothing. Found by running new tests with `--prod`. The old load order is restored with a comment; the cycle behind it is in the
  backlog.
- With `--prod` the compiler tests and the library-module test pass: `acorn` loads in the renderer (own chunk) and in main (`import("acorn")`,
  a production dependency).

## Changes to the design during planning

- A connection with `autoReconnect` (only Mneme) still makes a new connection on every HTTP error, so no change notification is missed; the old
  client is closed when the new one starts. Only the inspector relies on the SDK's own retries.
- Autoload uses "the latest load wins" instead of a queue: a `register()` that never settles cannot block a later reload.
- `script.execute` through `persephone.call` runs with origin `board`: pages it opens are no longer marked "opened by agent".
- `ctx.call(…, { dialog: true })` of the test runner still returns exactly `{ pending: true }`.

## Known limits

- A call that blocks the window's event loop for more than 30 s still ends in "Request timeout", and its result is lost.
- A call that waits for a dialog nobody answers is kept until the window reloads; a reload drops all kept results.
- `script.result(id).field` works for scripts only; for another call read `script.result(id)`.
- A cut answer of a call that is not a script cannot be read again in full; its `maxLength` was applied when it finished.
- Syntax that V8 knows and acorn does not is run unchanged, so such a script returns `undefined` without an explicit `return`.
- Not tested: five-minute expiry, idle eviction of MCP sessions, the private endpoint's 404, two starts of the MCP server at once.
