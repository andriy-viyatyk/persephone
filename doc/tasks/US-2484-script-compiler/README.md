# US-2484: One script compiler

**Epic:** [EPIC-261](../../epics/EPIC-261.md) · **Findings:** SCR-2, SCR-B2, SCR-B8 · **Status:** Done, tests passed after the change
**Depends on:** [US-2483](../US-2483-ui-context-property/README.md) (snippets below are written against its result)

## Goal

One parser-based rule decides what a script returns, in the renderer and in the main process. The last expression is
returned whatever its layout, it runs once, and a syntax error carries its position.

## Background

- `scripting/script-engine.ts` guesses with `hasStatements` (first line), `wrapScriptWithImplicitReturn` (last line) and
  `hasTopLevelReturn` (token count). `src/main/mcp/ai-vision/main-script.ts` has a second copy whose `statementBody`
  appends the last expression again, so it runs twice.
- Both engines make the code the body of an async function. The compiler parses it as exactly that.
- `ScriptRunner` transpiles TypeScript first (sucrase keeps line numbers), then calls
  `scriptEngine.execute(scriptEngine.compile(prepared), context)`. `compile` and `execute` have no other caller.
- V8 gives a `new Function` syntax error no position. US-2453 takes one from `scriptLibrary.findSyntaxErrorPosition()`
  (sucrase); the compiler replaces it. The text stays `(line:column)`, both 1-based (acorn columns are 0-based).
- `isPromiseLike`: `engine.run` returns the promise of the inner `async function`, always a native `Promise`; a thenable
  the script returns is already assimilated by that function. The `.then()` chaining method of `StyledLogBuilder` that
  the comment names no longer exists (no class under `scripting/` or `api/` defines `then`). One `await` is enough.
- `acorn` 8.17.0 is already in `package-lock.json` as a production transitive dependency (no `dev` flag). It has both
  `import` and `require` export conditions, ships its own types, and parses `await`, `using`, `await using`,
  `new.target`, `<!--` and `-->` in script mode.

## Implementation Plan

Write the tests first (below) and run them once on the code as US-2483 left it.

### 1. Dependency

- [x] `package.json`, `dependencies`, between `@modelcontextprotocol/sdk` and `ai-vision`: `"acorn": "^8.17.0",`
- [x] `package-lock.json`: the same line in `packages[""].dependencies`. Nothing else changes: the
  `node_modules/acorn` entry is already 8.17.0. No install is needed.

How it resolves:

- **Main, dev and prod:** the SSR build leaves it external, so `main.js` imports it from `node_modules`; electron-builder
  packs production dependencies. `ssr.noExternal` needs no change (`ai-vision` is there only because it is ESM-only).
- **Renderer, prod:** Vite bundles it as a lazy chunk.
- **Renderer, dev:** the dependency scan from `optimizeDeps.entries` follows dynamic imports, so it pre-bundles `acorn`
  at server start, as it does `sucrase` (imported only with `import()`, listed in `node_modules/.vite/deps/_metadata.json`).
  No `optimizeDeps.include`. Stop and restart `npm start` after editing `package.json` and the lock: a dev server that
  was already running can discover the dependency late and reload the window.

### 2. New `src/shared/script-compiler.ts`

`src/shared` is a strict folder; this source passes `tsc --strict`.

```ts
/**
 * The one rule for "what a script returns", used by the renderer and main script engines.
 * The code is parsed as the body of an async function, which is what it becomes. `return (` and `)`
 * are inserted around exactly the value, so no line moves and nothing runs twice.
 */
import type { AnyNode, Statement } from "acorn";

type Acorn = typeof import("acorn");

export interface CompiledScriptBody {
    /** The text to put inside the engine's async function. */
    body: string;
    /** `(line:column)` of a syntax error, when the code does not parse. */
    errorPosition?: string;
}

const OPEN = "(async function(){\n";
const CLOSE = "\n})";
const OPTIONS = { ecmaVersion: "latest", preserveParens: true } as const;

let acornModule: Promise<Acorn> | undefined;

export async function compileScriptBody(code: string): Promise<CompiledScriptBody> {
    const acorn = await (acornModule ??= import("acorn"));
    let statements: Statement[] | undefined;
    let error: unknown;
    try {
        statements = parseBody(acorn, code);
    } catch (caught) {
        error = caught;
    }
    // The whole text is one expression (`function(){}`), or starts with `{` and reads as an object.
    if (!statements || statements[0]?.type === "BlockStatement") {
        const expression = returnedExpression(acorn, `return (${code}\n)`, 0);
        if (expression) return { body: expression.body };
    }
    if (statements) {
        if (statements.some(hasReturn)) return { body: code };
        const last = lastStatement(statements);
        const values = last ? valuesOf(last) : [];
        // From the end, so earlier offsets stay valid.
        if (values.length) return { body: values.reverse().reduce((text, value) => returnRange(text, value), code) };
    }
    const block = trailingBlock(acorn, code);
    if (block) {
        const object = returnedExpression(acorn, returnRange(code, block), block.start);
        if (object?.type === "ObjectExpression") return { body: object.body };
    }
    return { body: code, errorPosition: positionOf(error, code) };
}

/** Top-level statements of the code, with offsets into the code. Throws when it does not parse. */
function parseBody(acorn: Acorn, code: string): Statement[] {
    const source = OPEN + code + CLOSE;
    const program = acorn.parse(source, { ...OPTIONS });
    const [first] = program.body;
    const paren = first?.type === "ExpressionStatement" && first.expression.type === "ParenthesizedExpression"
        ? first.expression : undefined;
    const wrapper = paren?.expression.type === "FunctionExpression" ? paren.expression : undefined;
    // Code such as `}); other(); (function(){` closes the wrapper and is not a function body.
    if (program.body.length !== 1 || !wrapper || wrapper.end !== source.length - 1) {
        throw new SyntaxError("The code closes its wrapper.");
    }
    return wrapper.body.body;
}

/** `candidate` if its last statement returns one parenthesized expression that starts at `at`. */
function returnedExpression(acorn: Acorn, candidate: string, at: number): { body: string; type: string } | undefined {
    try {
        const last = lastStatement(parseBody(acorn, candidate));
        if (last?.type !== "ReturnStatement" || last.start !== OPEN.length + at) return undefined;
        const value = last.argument;
        // `a) + (b` parses too, but its parentheses are not the pair added here.
        if (value?.type !== "ParenthesizedExpression" || value.start !== last.start + "return ".length) return undefined;
        return { body: candidate, type: value.expression.type };
    } catch {
        return undefined;
    }
}

function lastStatement(statements: Statement[]): Statement | undefined {
    return statements.filter((statement) => statement.type !== "EmptyStatement").at(-1);
}

/** Expressions that are the statement's value: itself, or the unbraced branches of an `if`. */
function valuesOf(node: Statement): { start: number; end: number }[] {
    if (node.type === "ExpressionStatement") {
        return [{ start: node.expression.start - OPEN.length, end: node.expression.end - OPEN.length }];
    }
    if (node.type !== "IfStatement") return [];
    return [...valuesOf(node.consequent), ...(node.alternate ? valuesOf(node.alternate) : [])];
}

/** A `return` that belongs to the script itself. Only statements can hold one. */
function hasReturn(node: AnyNode | null | undefined): boolean {
    if (!node) return false;
    if (node.type === "ReturnStatement") return true;
    if (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") return false;
    const fields = node as unknown as Record<string, AnyNode | AnyNode[] | undefined>;
    return ["body", "consequent", "alternate", "block", "handler", "finalizer", "cases"]
        .some((key) => [fields[key]].flat().some(hasReturn));
}

/** The `{…}` that ends the code (semicolons and comments aside), found by tokens so it need not parse. */
function trailingBlock(acorn: Acorn, code: string): { start: number; end: number } | undefined {
    try {
        const tokens = [...acorn.tokenizer(code, { ...OPTIONS })];
        while (tokens.at(-1)?.type.label === ";") tokens.pop();
        const close = tokens.at(-1);
        if (close?.type.label !== "}") return undefined;
        let depth = 0;
        for (let index = tokens.length - 1; index >= 0; index--) {
            const { label } = tokens[index].type;
            if (label === "}") depth++;
            else if ((label === "{" || label === "${") && --depth === 0) return { start: tokens[index].start, end: close.end };
        }
    } catch {
        // Text that cannot be tokenized has no block to return.
    }
    return undefined;
}

function returnRange(code: string, { start, end }: { start: number; end: number }): string {
    return `${code.slice(0, start)}return (${code.slice(start, end)})${code.slice(end)}`;
}

/** acorn lines count the wrapper's first line, and its columns start at 0. */
function positionOf(error: unknown, code: string): string | undefined {
    const loc = (error as { loc?: { line: number; column: number } } | undefined)?.loc;
    if (!loc) return undefined;
    const lines = code.split(/\r\n?|\n/);
    // An unclosed bracket is reported on the wrapper's closing line: point at the end of the code.
    if (loc.line - 1 > lines.length) return `(${lines.length}:${lines[lines.length - 1].length + 1})`;
    return `(${loc.line - 1}:${loc.column + 1})`;
}
```

Rules (order of the epic design): 1 the whole text is an expression (tried when the text does not parse or starts with a
block); 2 an own `return`; 3 and 4 the last statement's values (`valuesOf`); 5 a trailing object block; 6 unchanged.

Guards:

- **Closing the wrapper** (`}); foo(); (function(){`, `}, function(){`): `parseBody` accepts only one parenthesized
  function that ends where the wrapper ends. Such code is passed on unchanged.
- **Whole expression** (`a) + (b`): the returned value must be the very parentheses added here.
- **Line numbers:** text is only inserted at node bounds; the one added line (`\n)` of rule 1) is after the code, and
  keeps a trailing `//` comment from swallowing the parenthesis. CRLF is kept.

### 3. `src/renderer/scripting/script-engine.ts`

Delete `CompiledScript`, `compile`, `wrapScriptWithImplicitReturn`, `isPromiseLike`, `hasTopLevelReturn`, `run` and the
`scriptLibrary` import. The header constants, `wrap` and the exports stay.

```ts
// before
async execute(compiled: CompiledScript, context: ScriptContext): Promise<unknown> { /* expression try, then statements */ }

// after
import { compileScriptBody } from "../../shared/script-compiler";

/** Run an already transpiled script; its globals are read from `this` (the context). */
async execute(script: string, context: ScriptContext): Promise<unknown> {
    const { body, errorPosition } = await compileScriptBody(script);
    let fn: (this: ScriptContext) => unknown;
    try {
        fn = new Function(wrap(body)) as (this: ScriptContext) => unknown;
    } catch (error) {
        // V8 gives a `new Function` syntax error no position.
        if (error instanceof SyntaxError && errorPosition) error.message += ` ${errorPosition}`;
        throw error;
    }
    // The compiled wrapper returns the script's async function; both calls bind `this` to the context.
    return await (fn.call(context) as (this: ScriptContext) => Promise<unknown>).call(context);
}
```

`wrap` is unchanged from US-2483 (`var ui=this.ui;return (async function() { …\n${body}\n});…`).
`SCRIPT_LINE_OFFSET` stays 3.

### 4. `ScriptRunner.ts` and `ScriptLibrary.ts`

```ts
// ScriptRunner.ts, before
const result = await scriptEngine.execute(scriptEngine.compile(prepared), scriptContext);
// after
const result = await scriptEngine.execute(prepared, scriptContext);
```

- [x] `ScriptLibrary.ts`: delete `findSyntaxErrorPosition` and the then unused `errMessage` import.

### 5. `src/main/mcp/ai-vision/main-script.ts`

Delete `findLastTopLevelSemicolon`, `hasTopLevelReturn`, `isExpression` and `statementBody`. Scope, timeout and result
shaping are unchanged; compiling happens inside the raced evaluation, so the 10 s limit covers it.

```ts
import { compileScriptBody } from "../../../shared/script-compiler";

async function evaluateMainScript(code: string, scope: Record<string, unknown>): Promise<unknown> {
    const { body, errorPosition } = await compileScriptBody(code);
    let evaluator: (...args: unknown[]) => Promise<unknown>;
    try {
        evaluator = new Function(...Object.keys(scope), `return (async function () { ${body}\n}).call(this);`) as
            (...args: unknown[]) => Promise<unknown>;
    } catch (error) {
        if (error instanceof SyntaxError && errorPosition) error.message += ` ${errorPosition}`;
        throw error;
    }
    return evaluator(...Object.values(scope));
}
```

The `\n` before `}` is needed: the body may end in a `//` comment.

### 6. Documents

- [x] `doc/architecture/scripting.md` § "Script engine": rewrite both paragraphs (parser-based `compileScriptBody`, the
  rules, `execute(script, context)`, position from the compiler; no `compile()`, heuristics or
  `findSyntaxErrorPosition`).
- [x] `doc/architecture/key-files.md`: "Script compilation and execution heuristics" → "Script execution and line
  offset"; add `/src/shared/script-compiler.ts` ("What a script returns, renderer and main").
- [x] `doc/architecture/folder-structure.md`: the `script-engine.ts` comment, and `script-compiler.ts` under `shared/`.
- [x] `doc/tasks/backlog.md`: delete "Script expression/statement detection uses line regexes".
- [x] `assets/guides/agents/scripting/index.md`, "A thrown exception": a syntax error ends with `(line:column)`, both
  from 1; errors only the engine can know (`const page = …`) have none. State the return rule: the value of the last
  expression (also in an `if` branch without braces), or what `return` gives; loops and declarations give `undefined`.
- [x] `assets/guides/scripting/index.md`, "Grouped Pages (Output)": the same position text and return rule.
- [x] `assets/guides/agents/pages.md` ("When a script runs, the return value…"): check the examples; no rule change. Checked, unchanged.

## Behavior against the baseline

The compiler source above was transpiled and run in `node` over the 189 baseline scripts (152 rows, 27 run counters,
10 TypeScript), emulating both engines' wrappers. `import('node:os')` differs only because `node` can import it; in the
renderer it is unchanged.

**As the epic table says:**

| Table row | Baseline scripts |
|---|---|
| value of a multi-line / commented / `;;` / shared-line last expression | `5 + 5; // c`, `const a = 1; a + 1`, `a + 1 // c` and variants, `a = 2; 3` (now the real `TypeError`), multi-line calls, chains, IIFEs, `.then` closers, `o.x = {…}` (was `undefined`, now the object), template literal, `5;;`, `'a' ; 'b'`, `1; 2`, `var ui = 1; ui`, `var app = app; …`, `s // }`, `do 1; while (false) 4`, TS `f<number>(\n5\n);` |
| unbraced loop runs to its end | both `for` rows, the `while` row, both counter rows |
| `if (a) x` | `if (a) 7`, `if (true) inc()` |
| `{ a }` without `;` | `{ a }`, and `{ a, b: 2 }` (was `SyntaxError`) |
| lone `async function` / `function*` (main: any lone function or class) | yes |
| main runs once | every `mainCount` row is 1 (`inc()\ninc()` is 2) |
| `globalThis.ui`, `window.ui` | yes (US-2483) |

**Differences the table does not name** (none loses a returned value except the last):

| Script | Before | After |
|---|---|---|
| `f(41)` after a function with an inner block; `o.get()` after a method with `return` (SCR-B2) | `undefined` | the value |
| `/* block */`; main: `// only a comment` | `SyntaxError` | `undefined` |
| `{\n a: 1,\n b: 2\n};` | `SyntaxError` | the object |
| `class {}` | `SyntaxError` (renderer) | the class |
| `label: 5`, `debugger` | `SyntaxError` | runs, `undefined` |
| main only: last expression ending in `]` or `}`, `if` branch on its own line, `{ … };`, `{ using … }`, `async function b(){}\nb()` | `null` or `SyntaxError` | the value |
| `if (a)\n x\nelse\n y` when the first branch is taken (rule 4; not a baseline row) | `undefined` | `x` |
| `const a = 1;\n{}` (rule 5; not a baseline row) | `undefined` | `{}` |
| syntax errors (`import` statement, duplicate `let`, `5 --> 3`, every main one) | message | message + `(line:column)` |
| `a) + (b` | evaluated `(a) + (b)`: a `ReferenceError` in the baseline, a sum if both names exist | `SyntaxError` |

## Tests

Run once before the change (2026-12-23, dev target, US-2483 in the tree): all three failed.

| Test | Failure before the change |
|---|---|
| `script.execute returns the last expression for any layout` | first row: `isError` was `true`, expected `false` |
| `a syntax error names its position` | `a) + (b`: `ReferenceError: a is not defined` instead of a `SyntaxError` |
| `main.script.execute runs the last expression once` | the counter was 2, expected 1 |

Run once after the change (2026-12-23, dev server restarted): all three passed. The 189 baseline scripts were run again in the live app: every difference is in the tables above.

The epic overrides the "agents never run UI tests" rule: run the file once before and once after. It uses
`helpers.mjs` from US-2483. Also run `scripting.test.mjs` afterwards: its syntax position `(3:11)` and script lines must
still pass.

New `integration-test/tests/core/scripting/script-values.test.mjs`:

```js
import { test } from "../../../lib/context.mjs";
import { closePages } from "./helpers.mjs";

const withPage = async (ctx, body) => {
    const page = await ctx.app.pages.addEmptyPage();
    try {
        await ctx.app.pages.showPage(page.id);
        await body(page);
    } finally {
        await closePages(ctx, [page.id]);
    }
};

export default [
    test("script.execute returns the last expression for any layout", (ctx) => withPage(ctx, async (page) => {
        const rows = [
            ["const f = x => x;\nf(\n  42\n);", "42"],
            ["const a = 1;\na + 1 // note", "2"],
            ["const xs = [1, 2];\nxs\n  .map(x => x * 2)\n  .join()", "2,4"],
            ["function f(x) {\n  if (x) { x++; }\n  return x;\n}\nf(41)", "42"],
            ["const a = 1; a + 1", "2"],
            ["5;;", "5"],
            ["const a = true;\nif (a) 7", "7"],
            ["(async () => {\n  await 0; return 7;\n})();", "7"],
            ["const a = 1;\n{ a }", '"a": 1'],
            ["const a = 1;\n{ a, b: 2 }", '"b": 2'],
            ["async function f() {}", "undefined"],
        ];
        for (const [code, expected] of rows) {
            const result = await ctx.app.script.execute(code, page.id, "javascript");
            ctx.expect(result.isError).toBe(false);
            ctx.expect(result.text).toContain(expected);
        }
        const loop = "page.data.us2484Sum = 0;\nfor (const x of [1, 2])\n  page.data.us2484Sum += x";
        ctx.expect((await ctx.app.script.execute(loop, page.id, "javascript")).text).toBe("undefined");
        ctx.expect(await ctx.app.pages[page.id].data.us2484Sum).toBe(3);
    })),

    test("a syntax error names its position", (ctx) => withPage(ctx, async (page) => {
        const rows = [
            ["const a = 1;\nconst b = 2;\nconst c = ;", "(3:11)"],
            ["a) + (b", "(1:2)"],
            ["let a;\nlet a;", "(2:5)"],
        ];
        for (const [code, position] of rows) {
            const failure = await ctx.app.script.execute(code, page.id, "javascript");
            ctx.expect(failure.isError).toBe(true);
            ctx.expect(failure.text).toContain("SyntaxError: ");
            ctx.expect(failure.text).toContain(position);
        }
        const main = await ctx.call("main.script.execute", ["const a = 1;\nconst c = ;"]);
        ctx.expect(main.isError).toBe(true);
        ctx.expect(main.result).toContain("(2:11)");
    })),

    test("main.script.execute runs the last expression once", async (ctx) => {
        const main = async (code) => (await ctx.call("main.script.execute", [code])).result;
        try {
            const code = "globalThis.__us2484 = 0;\nconst inc = () => ++globalThis.__us2484;\ninc()";
            ctx.expect(await main(code)).toBe(1);
            ctx.expect(await main("globalThis.__us2484")).toBe(1);
            ctx.expect(await main("const a = 1;\na + 1 // c")).toBe(2);
        } finally {
            await main("delete globalThis.__us2484").catch(() => {});
        }
    }),
];
```

Expected on the old code: the first test fails on its first row, the second on `a) + (b`, the third on the first `1`
(it is 2).

## Decided limits

- **Size:** the compiler is about 135 lines, above the "about 100" aim.
- **`a) + (b`** is the only script that could return a value before and now fails; it is the guard working.
- **acorn older than V8:** syntax acorn does not know is passed on unchanged, so it runs but returns nothing and its
  errors have no position.
- **`const page = …`** and other clashes with injected globals still have no position: the parser does not see them.
- **Not verified by a build:** how the main bundle emits the external `import("acorn")`. The third test (or one
  `main.script.execute` call in the running app) covers dev.

## Acceptance Criteria

- [x] Every "value" and table row above behaves as listed in `script.execute`, F5 and `main.script.execute`.
- [x] No regular expression or line guess about script structure remains in either engine.
- [x] A main script's last expression runs once; syntax errors in both engines carry `(line:column)`.
- [x] Script line numbers are unchanged.
- [x] `npm run typecheck` and `npm run lint` pass (done); the new tests failed before (done) and pass after.

## Files Changed

| File | Change |
|---|---|
| `package.json`, `package-lock.json` | `acorn` dependency |
| `src/shared/script-compiler.ts` | New |
| `src/renderer/scripting/script-engine.ts` | Use the compiler; one `await` |
| `src/renderer/scripting/ScriptRunner.ts` | `execute(prepared, context)` |
| `src/renderer/scripting/ScriptLibrary.ts` | Remove `findSyntaxErrorPosition` |
| `src/main/mcp/ai-vision/main-script.ts` | Use the compiler |
| `doc/architecture/{scripting,key-files,folder-structure}.md`, `doc/tasks/backlog.md`, three guides | Text |
| `integration-test/tests/core/scripting/script-values.test.mjs` | New |

No change: `script-globals.ts`, `ScriptContext.ts`, `script-utils.ts`, `library-require.ts`, `transpile.ts`,
`main-services.ts`, `vite.renderer.config.ts`, `scripts/dev.mjs`, `scripts/build-prod.mjs`, `electron-builder.yml`.
