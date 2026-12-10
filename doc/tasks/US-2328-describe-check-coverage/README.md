# US-2328: Describe-table check covers the whole surface and the call policy

**Epic:** [EPIC-234](../../epics/EPIC-234.md) (call policy on member descriptors). **Finding:** SCR-10 in
[06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md). **Guardrail:** 10 in
[§6 of the roadmap](../../reviews/refactoring-review-2026-12.md#6-new-guardrails) ("member facts live on the descriptor").
**Depends on:** US-2325 and US-2326 (they create `src/shared/ai-vision-call-policy.ts` and put `wait` / `sensitive` on
descriptor rows). Section 3.7 is written against the syntax they settled.

## Goal

Make `scripts/describe-tables-check.mjs` (a cheap lint guard) cover every facade the registry builds, compare facade
members and descriptor rows in both directions including getters, compare the namespace descriptors with their `.d.ts`
interfaces, and verify that the call-policy table and the descriptor rows that carry it cannot drift apart.

## Background

### How the check runs today

- `package.json`: `"lint": "eslint . && node scripts/describe-tables-check.mjs"` and
  `"describe-tables:check": "node scripts/describe-tables-check.mjs"`. So it runs inside `npm run lint`.
- It already uses the TypeScript compiler API (`import ts from "typescript"`, `ts.createSourceFile`), as does
  `scripts/typecheck-strict.mjs`. No new dependency; keep the script AST-only, no `ts.Program`, no type checker (a run
  parses about 40 small files).
- Today it prints `Describe tables match facade and IBoards methods.` and exits 0.

### The five gaps (SCR-10), verified against the code

1. **Hand-kept facade list.** `FACADE_FILES` (25 names) in the script. Verified: today it is complete. It lists the
   24 facades that `register-editor-facades.ts` builds plus `GenericEditorFacade.ts`, which is created in
   `editor-facade-registry.ts` (the fallback, `return new GenericEditorFacade(id, name)`). So nothing escapes *today*,
   but a new `registerEditorFacade(..., (e, id, name) => new FooFacade(...))` line is not checked until someone also
   edits the script.
2. **One direction.** `classMethods(targetClass)` runs against the described names; a row whose method was removed
   passes.
3. **Methods only.** `classMethods` takes `MethodDeclaration` only; `collectMembers` adds only `kind === "method"`
   rows. Getters (`get url()`, `get tabs()`, `get storage()` ...) and `kind: "property"` rows are never compared.
4. **Only `IBoards`.** `BOARDS_FILE`, `BOARDS_TYPES_FILE` are hard-coded; the other 23 namespace descriptors in
   `src/renderer/scripting/ai-vision/namespaces/*.ts` are not compared with `src/renderer/api/types/*.d.ts`.
5. **Name-suffix import resolution.** `importedSource(file, name)` maps `…/browser-automation-members`,
   `…/browser-playwright-aliases` and `…/board-editor-facade-definitions` to three hard-coded files; any other imported
   member array is reported "dynamic member array". Also `importedSource` returns early on the first matching import
   statement and only follows named imports.
6. **Sub-facades invisible.** `BrowserStorageFacade.ts`, `BrowserClipboardFacade.ts`, `BrowserClock.ts` in
   `src/renderer/editors/browser/` implement `IAiVisible` with their own `IAiMember[]` tables but are not in the list.
   EPIC-234's later sibling work (roadmap epic 2.3, SCR-4) moves them; this task only makes them visible now.

### What the registry looks like (item 1)

`register-editor-facades.ts` is a flat list of `registerEditorFacade<T>("id", (editor, id, name[, context]) => new XFacade(...))`
calls. One factory is hoisted (`const gridFactory = (editor, id, name) => new GridEditorFacade(...)`) and the board
family call uses a block-body arrow. Each facade class is imported by a relative named import
(`import { TextEditorFacade } from "./TextEditorFacade"`). A regex over the text would break on the hoisted factory
and the block-body arrow; an AST walk for `NewExpression` nodes whose callee is an identifier ending in `Facade`
handles both and is as cheap. Use the AST, and resolve each identifier through the file's relative named imports to
its file path (`./X` -> `X.ts`). Registry files to scan: `register-editor-facades.ts` and `editor-facade-registry.ts`
(the second contributes `GenericEditorFacade`). Fail the check if the scan finds fewer than 20 facades or an
identifier has no relative import (the registry shape changed, so the check must be updated).

### Facade shape facts the comparison must respect (all verified)

- Class surface = own, non-`private`/`protected`/`static` methods plus own `get` accessors, minus `aiVision`.
  Inherited members of `EditorFacadeBase` are `protected` or are `id` / `name` (the base adds those two rows through
  `describeEditor({ identitySummaries })`), so they are not part of the own-class surface.
- `BrowserEditorFacade` rows come from four sources: `BROWSER_AUTOMATION_MEMBERS` (shared file, 38 rows, also used by
  `BoardEditorFacade` and `window.screen`), `BROWSER_EDITOR_MEMBERS` (local const), `APP_MEMBER` (a conditional,
  skipped), and `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` (11 `hidden: true` rows). The shared automation methods are
  implemented as one-line delegations in the facade (`click(...) { return this.automation.click(...) }`), so they are
  real class methods and match by name.
- **Playwright aliases have no class method.** `dblclick`, `fill`, `press`, `goto`, `selectOption`, `setChecked`,
  `textContent`, `inputValue`, `waitForTimeout`, `goBack`, `goForward` are served by `provideBrowserPlaywrightAlias(host, name)`
  in `browser-playwright-aliases.ts`, whose `aliases` object literal has exactly these 11 keys, called from the facade's
  `provide` callback. The implementation exists, but not on the class. The check must accept a hidden row as
  implemented when its name is a key of that object literal, and must reject an alias key with no hidden row (and a
  hidden row in that file with no key).
- Sub-facade tables (`MEMBERS` / `members` const arrays) are used as `members: MEMBERS` or the shorthand
  `members,` (`BrowserClock`). The current finder only matches `PropertyAssignment`; it must also match
  `ShorthandPropertyAssignment` (scratch run: `BrowserClock` reported "no describe members expression" without it).
- `BrowserEditorFacade` exposes `storage`, `clipboard`, `clock` as getters returning the sub-facades, and
  `kind: "property"` rows for them exist in `BROWSER_EDITOR_MEMBERS`; the sub-facades' own members are separate tables.

### Scratch experiment (current violations the stricter check would flag)

A scratch copy of the logic (facade list from the registry, import-path resolution, both directions, getters,
sub-facades, namespace pairs) was run against the tree. Facades compared: 25 from the registry + 3 sub-facades. Result:
**the surface is clean except four items; none is a real drift bug.**

| # | Finding | Kind | Resolution |
|---|---------|------|------------|
| 1 | `BrowserEditorFacade`: 11 hidden alias rows (`dblclick` ... `goForward`) have no class member | row without class member | Not a violation once alias keys count as implementation (see above). No allow-list entry. |
| 2 | `BrowserClipboardFacade.clearClipboardForTestRun` is public but not in its `MEMBERS` | surface not in table | Allow-list entry `"BrowserClipboardFacade.clearClipboardForTestRun": "reached only through the hidden BrowserEditorFacade.clearClipboardForTestRun row; not an agent member of clipboard"`. Keep the method public (the editor facade calls it). Do not add a row. |
| 3 | `IBoards` rows `assetsBaseUrl`, `manifestUrl` (properties) have no entry in `boards.d.ts` | row not in interface | They are descriptor-provided constants (`provide` in `namespaces/boards.ts` returns `BOARDS_ASSETS_BASE_URL` / `BOARDS_MANIFEST_URL`); they are not on the runtime `IBoards` object. Allow-list entries `"IBoards.assetsBaseUrl"` and `"IBoards.manifestUrl"` with that reason. Do not add them to the `.d.ts` (changes the public script typings and would need the bridge/typing review). |
| 4 | `BrowserClock` not found by the descriptor finder | shorthand `members,` | Check fix (shorthand property), not a table fix. After it: `install`, `fastForward`, `uninstall` match the 3 public methods. |

Everything else matched in both directions with getters included: all 25 registry facades (row count equals surface
count, kinds equal), `BrowserStorageFacade` (`clear`, `set`), `BrowserClipboardFacade` (`arm`, `readText`, `writeText`),
`GenericEditorFacade` (only `id` / `name` rows), and the namespace pairs below.

### Namespace pairs (item 4), scratch result

| Interface | `.d.ts` | Descriptor file | Member source | Matches today |
|-----------|---------|-----------------|---------------|---------------|
| `IBoards` | `api/types/boards.d.ts` | `namespaces/boards.ts` | const `BOARDS_MEMBERS` | yes, apart from the two provided constants (row 3 above) |
| `IFileSystem` | `api/types/fs.d.ts` | `namespaces/fs.ts` | const `FILE_SYSTEM_MEMBERS` | yes (24/24) |
| `IShell` | `api/types/shell.d.ts` | `namespaces/shell.ts` | const `SHELL_MEMBERS` | yes (4/4) |
| `IVersionService` | `api/types/shell.d.ts` | `namespaces/shell.ts` | const `VERSION_SERVICE_MEMBERS` | yes (2/2) |
| `IEncryptionService` | `api/types/shell.d.ts` | `namespaces/shell.ts` | const `ENCRYPTION_SERVICE_MEMBERS` | yes (3/3) |
| `IWindow` | `api/types/window.d.ts` | `namespaces/window.ts` | const `WINDOW_MEMBERS` | yes (22/22) |
| `IWindowScreen` | `api/types/window.d.ts` | `namespaces/window-screen.ts` | `members:` inside `describeWindowScreen` (an inline array spreading `BROWSER_AUTOMATION_MEMBERS` plus `recording`; no const) | yes (38/38) |

`shell.ts` builds its descriptor with `SHELL_MEMBERS.map(...)` (summary tweak); the const array is still the source of
names. The pair table therefore supports two member sources: `{ const: "NAME" }` and `{ fn: "describeX" }` (first
`members:` property assignment inside that exported function).

## Implementation plan

All changes are in `scripts/describe-tables-check.mjs` plus two doc edits. Do not edit any source file, the
`ai-vision` package, or any `.d.ts`. Keep the file dependency-free (`node:fs`, `node:path`, `typescript`), one pass,
errors collected in `diagnostics`, exit 1 if any.

### 3.1 Module resolution helpers (replaces `importedSource`, `BOARDS_*` constants, `FACADE_FILES`)

- [x] Delete `FACADE_FILES`, `BROWSER_MEMBERS_FILE`, `BROWSER_PLAYWRIGHT_ALIASES_FILE`, `BOARD_FACADE_DEFINITIONS_FILE`,
      `BOARDS_FILE`, `BOARDS_TYPES_FILE` and `importedSource`.
- [x] Add `relativeImports(file)`: `Map<localName, { specifier, importedName }>` over every `ImportDeclaration` in the
      file whose specifier starts with `.` and whose clause is `NamedImports` (handle `{ a as b }` through
      `propertyName`). Statement loop must not return after the first statement.
- [x] Add `resolveModule(fromFile, specifier)`: try `<base>.ts`, `<base>/index.ts` with `existsSync`; return a
      repo-relative path with `/` separators (`path.relative(ROOT, p).split(path.sep).join("/")`); undefined if neither
      exists (diagnose at the call site).
- [x] In `collectMembers`, the identifier branch: local declaration first (unchanged), otherwise
      `relativeImports(file).get(name)` -> `resolveModule` -> `declarationsByName(resolved).get(importedName)` and
      recurse with `file = resolved`. Remove the object-literal special case duplicated in the imported branch (the
      generic recursion already handles an object literal; see 3.2).
- [x] Non-relative imports (`ai-vision`, `ai-vision/dom`) are never followed.

### 3.2 Collect rows as a record, with kind and `hidden`

- [x] Change `output` from `Set<string>` to `Map<string, { kind: "method" | "property"; hidden: boolean; node: ts.Node; file: string }>`.
- [x] `ObjectLiteralExpression` element (and a lone object-literal identifier): read `name`, `kind` (`"method"` or
      `"property"`; any other kind or a non-literal name is the existing "dynamic member entry" diagnostic), and
      `hidden` = `hidden: true`. Rows with `node: true` are ordinary property rows.
- [x] `method("x")` / `property("x")` helper calls: keep, now recording both kinds.
- [x] Keep: parenthesized / `as` / `satisfies`, `.map(...)`, spread of `elements.members`, conditional expressions,
      `APP_MEMBER` skip. Add: `...(cond ? [APP_MEMBER] : [])` is already covered by the conditional branch.
- [x] A duplicate row name in one table is a diagnostic (`duplicate descriptor row "x"`).
- [x] `findDescriptorMembers`: also match `ShorthandPropertyAssignment` named `members` (resolve the shorthand name via
      `declarationsByName(file)`). Fix for `BrowserClock`.

### 3.3 Facade list from the registry, plus the sub-facades

- [x] `registeredFacades()`: for `register-editor-facades.ts` and `editor-facade-registry.ts` (both under
      `src/renderer/scripting/api-wrapper/`), walk all nodes; for each `NewExpression` whose callee is an identifier
      matching `/Facade$/` and that has a relative import, record `{ className, file }` (de-duplicate by class name).
      Diagnose: an identifier without a relative import; fewer than 20 facades found (registry shape changed).
- [x] `EXTRA_DESCRIBED_CLASSES` (small explicit table, with a comment that roadmap epic 2.3 moves these):
      `[["src/renderer/editors/browser/BrowserStorageFacade.ts","BrowserStorageFacade"], [".../BrowserClipboardFacade.ts","BrowserClipboardFacade"], [".../BrowserClock.ts","BrowserClock"]]`.
- [x] Locate the class by name in its file (replaces the `EditorFacadeBase` heritage search); diagnose "class not
      found". `GenericEditorFacade` has no `extends EditorFacadeBase`, so name lookup is simpler and works for all.

### 3.4 Both directions, getters included

- [x] `classSurface(classDeclaration)`: `Map<name, "method" | "property">` over own non-private / non-protected /
      non-static `MethodDeclaration` (-> method) and `GetAccessorDeclaration` (-> property), excluding `aiVision` and
      `#private` names.
- [x] For each described class, with `rows = collect(...)` and `allow = METHOD_ALLOWLIST`:
  - Surface name with no row and no allow-list entry `Class.name` -> `public <method|getter> missing from AiVision describe table`.
  - Row (name not `id` / `name`) with no surface entry: accepted only if `row.hidden` **and** the name is an alias key
    (see below) or allow-listed; otherwise -> `descriptor row for a member the class does not implement`. A non-hidden
    row with no class member is always an error.
  - Both present but kinds differ (row `method` vs getter, row `property` vs method) -> `kind mismatch`.
- [x] Alias provider: `ALIAS_PROVIDERS = [{ file: "src/renderer/scripting/ai-vision/browser-playwright-aliases.ts", fn: "provideBrowserPlaywrightAlias", host: "BrowserEditorFacade" }]`.
      Read the object-literal keys of the `aliases` variable declared inside `fn`. Two checks: every hidden row of
      the host that is not in the class surface must be an alias key; every alias key must be a hidden row of the host.
- [x] Rename the allow-list to `MEMBER_ALLOWLIST` (keys `"Owner.member": "one-line reason"`; keep the existing comment).
      Initial entries (all with reasons, section "Scratch experiment"):
  - `"BrowserClipboardFacade.clearClipboardForTestRun"`
  - `"IBoards.assetsBaseUrl"`, `"IBoards.manifestUrl"`
- [x] An allow-list entry that matches no violation is itself an error (`stale allow-list entry`), so entries cannot
      outlive the code they excuse.

### 3.5 Namespace descriptor vs `.d.ts` pairs

- [x] `NAMESPACE_PAIRS` (top of the file, one line per pair) with the seven pairs from the table above:
      `{ interface, types: "src/renderer/api/types/<f>.d.ts", file: "src/renderer/scripting/ai-vision/namespaces/<f>.ts", members: { const: "X" } | { fn: "describeX" } }`.
- [x] For each pair: interface members = `MethodSignature` -> method, `PropertySignature` -> property (names via
      `propertyName`; call signatures and index signatures are ignored). Rows via the same collector as 3.2
      (`{ const }`: `declarationsByName(file).get(name)`; `{ fn }`: first `members:` assignment in the exported
      function). Compare both directions with kinds. A hidden row may be missing from the `.d.ts`, never the reverse
      (an interface member with no row is an error; a hidden row with no interface member is accepted).
- [x] Remove the old `IBoards`-only block (it becomes the first pair; its two property rows use the allow-list).
- [x] Interfaces that `extends` another interface are not followed (none of the seven does; diagnose if a pair's
      interface has a heritage clause so the gap is visible).
- [x] The other 17 namespace descriptors stay out of scope; the comment above `NAMESPACE_PAIRS` says "add a pair
      here with the descriptor"; adding one is one line.

### 3.6 Output

- [x] Success message: `Describe tables match: N facades, M namespace pairs, K call-policy keys.`
- [x] Failure lines keep the current shape `file: Owner.member: message`, so `npm run lint` output reads the same.

### 3.7 Call-policy check (guardrail 10)

Syntax settled by [US-2325](../US-2325-call-wait-policy/README.md) and
[US-2326](../US-2326-sensitive-member-policy/README.md); the check accepts exactly one form:

```ts
// src/shared/ai-vision-call-policy.ts
export type CallPolicyHost = "browser" | "board" | "screen";
export interface IMemberCallPolicy { readonly hosts: readonly CallPolicyHost[]; readonly wait?: ICallWaitPolicy; readonly sensitive?: SensitiveMemberKind }
export const CALL_MEMBER_POLICY: Readonly<Record<string, IMemberCallPolicy>> = {
    waitFor: { hosts: ["browser", "board", "screen"], wait: { ... } },
    "storage.set": { hosts: ["browser"], sensitive: "storage-set" },
    // ...
};
export function callWaitPolicy(memberPath: string): ICallWaitPolicy;
export function callSensitivePolicy(memberPath: string): SensitiveMemberKind;
// a descriptor row (type IPersephoneAiMember) carries a literal property with a helper call:
{ name: "waitFor", kind: "method", ..., wait: callWaitPolicy("waitFor") },
{ name: "set", kind: "method", ..., sensitive: callSensitivePolicy("storage.set") },
```

The spread / `CALL_MEMBER_POLICY.x.wait` / post-processing forms are not accepted: a row's `wait` or `sensitive`
initializer must be a call to `callWaitPolicy` / `callSensitivePolicy` with a string-literal first argument.

- [x] **Constants at the top of the script:** `CALL_POLICY_MODULE = "src/shared/ai-vision-call-policy.ts"`,
      `CALL_POLICY_TABLE = "CALL_MEMBER_POLICY"`, `POLICY_HELPERS = { wait: "callWaitPolicy", sensitive: "callSensitivePolicy" }`.
      If the module or table is missing, report "call policy table not found"; never skip silently.
- [x] **Table keys and hosts.** Read the exported object literal; per entry get the key (string literal or identifier),
      `hosts` (string literals; a non-literal is a diagnostic), and which of `wait` / `sensitive` the entry has.
- [x] **Host mapping (in the script).** `browser` -> rows of `BrowserEditorFacade`; `board` -> rows of
      `BoardEditorFacade`; `screen` -> rows of `describeWindowScreen` (`namespaces/window-screen.ts`, via the `{ fn }`
      source of 3.5). A key with a dot is `<sub>.<member>`; `SUBHOST_CLASSES = { storage: "BrowserStorageFacade", clipboard: "BrowserClipboardFacade" }`
      names the class whose rows must carry `<member>`. A key without a dot is a row of each listed host.
      Covered keys from the two tasks: wait keys on the shared `browser-automation-members.ts` rows (`waitFor`,
      `waitForResponse`: one row serves browser, board and screen because the collector follows the spread and the
      `.map(...)`), the browser-only wait rows in `BROWSER_EDITOR_MEMBERS` (`navigateAndWait`, `back`, `waitForDownload`, ...),
      the hidden alias rows in `browser-playwright-aliases.ts` (`goto`, `goBack`, `goForward`, `waitForTimeout`; these
      are in the browser host's collected rows and are hidden alias rows per 3.4); sensitive keys `storageState`,
      `applyStorageStateForTestRun`, `addInitScript`, `clearClipboardForTestRun` (rows of `BrowserEditorFacade`'s local
      table, some hidden), `storage.set` (`BrowserStorageFacade` row `set`), `clipboard.readText` / `clipboard.writeText`
      (`BrowserClipboardFacade`). A key that matches no host rule is a diagnostic ("unknown policy host path"), so a new
      sub-facade must be added to `SUBHOST_CLASSES`.
- [x] **Every key is carried.** For each host/sub-host the row named by the key exists and has the property the entry
      declares (`wait` and/or `sensitive`), and its helper call's string literal equals the key. A row for a key with
      both `wait` and `sensitive` must carry both.
- [x] **Row points at a real key; no inline literal.** For every row with `wait` or `sensitive` (any collected table,
      including the shared file): the initializer must be a `CallExpression` whose callee identifier is the matching
      helper, imported through a relative import resolving to `CALL_POLICY_MODULE`, with a string-literal first
      argument. Any other form (object literal, spread, property access, variable) -> `row policy must be callWaitPolicy("<key>")`.
      The argument must be a table key whose last segment equals the row's `name` (aliases keep their own name key,
      e.g. `goto`), and whose entry declares that field.
- [x] **Host consistency.** A row carrying a key whose `hosts` omit the host being checked is an error (checked per host
      when the row appears in that host's collected rows).
- [x] **Collector impact of the new typing (US-2325).** Row tables become `readonly IPersephoneAiMember[]`,
      `([ ... ] satisfies IPersephoneAiMember[]).map(...)`, and descriptor members use `.map(toAgentMember)` (in
      `describeEditor`, in `window-screen.ts` as `[...BROWSER_AUTOMATION_MEMBERS.map(toAgentMember), {...}]`, and in the
      sub-facades as `MEMBERS.map(toAgentMember)`). These are syntax the collector already handles (`satisfies` /
      `as` unwrap, annotations are ignored because it reads the initializer, `.map(...)` follows the receiver,
      spreads recurse); the new type name changes nothing. Add `readonly Foo[]` annotations to the manual negative run
      in 3.8 to confirm. For the sub-facades the finder must also accept `members: MEMBERS.map(toAgentMember)` (a
      `.map` call as the `members` initializer; collector already handles it).
- [x] **Out of scope, confirmed.** US-2327 adds a read-only `count` getter plus row to `DialogsNode` and `MenusNode`
      (`scripting/ai-vision/dialogs/index.ts`, `menus/index.ts`). They are neither registered facades nor namespace
      pairs, so the check ignores them and nothing breaks.

### 3.8 Verify

- [x] `node scripts/describe-tables-check.mjs` exits 0 on the tree as landed.
- [x] Negative runs by hand, reverting each afterwards (no tests, per project policy): remove a row from
      `BROWSER_EDITOR_MEMBERS`; rename a row; add a public getter to `BoardInfoEditorFacade`; delete one alias key
      from `provideBrowserPlaywrightAlias`; delete `wait:` from the `waitFor` row; replace a policy reference with a
      literal; add a `registerEditorFacade(... new FooFacade ...)` line for a class with no table. Each must print one
      clear line and exit 1.
- [x] `npm run lint` and `npm run typecheck` pass.

### 3.9 Docs

- [x] `doc/standards/ai-vision-descriptors.md`: new subsection at the end of "3. One owner per fact" (or a short
      "9. The lint check" section; the standards file currently ends with "8. Checking that agents still understand"):
      what `scripts/describe-tables-check.mjs` (run by `npm run lint`, also `npm run describe-tables:check`) enforces:
      the facade list comes from the registry; both directions incl. getters; `hidden: true` rows may lack a `.d.ts`
      entry but never an implementation (aliases count through `provideBrowserPlaywrightAlias`); namespace pairs;
      the call-policy table is carried by rows and rows take `wait` / `sensitive` only from the table (guardrail 10);
      how to add an allow-list entry (one-line reason; stale entries fail) and a namespace pair.
- [x] `doc/architecture/key-files.md`: one row near the other `/scripts/` entries ("Describe-table drift check ...,
      `npm run describe-tables:check`" -> `/scripts/describe-tables-check.mjs`).
- [x] The roadmap's Phase 6 line "Extend the platform ESLint rule (from 4.1) and the describe-table check (from 1.1)"
      and the guardrail text for 10 in `doc/agents-common.md` stay with Phase 6 (the roadmap adds all guardrails there
      in one pass). This task adds nothing to `doc/agents-common.md`; mention in the task completion note that the
      guardrail 10 enforcement now exists so Phase 6 can reference the script.
- [x] `doc/epics/EPIC-199.md` and `doc/epics/completed.md` mention the old method-only behaviour as history; leave
      them unchanged.

## Concerns / Open questions (resolved)

1. **Static analysis of the policy syntax.** The check accepts one form only (`callWaitPolicy("key")` /
   `callSensitivePolicy("key")`). If the landed code differs, adapt 3.7; the check never evaluates code.
2. **Should alias detection use the object literal or a `hidden` convention only?** Recommendation: the object-literal
   keys. A `hidden: true` row with no implementation would otherwise pass silently, and that is exactly the drift the
   task exists to catch.
3. **Add the property rows to `boards.d.ts` or allow-list them?** Recommendation: allow-list. Adding them changes the
   public typings (and the `assets/editor-types/` copy) for constants that are not on the runtime object.
4. **`clearClipboardForTestRun` on the sub-facade: hidden row or allow-list?** Recommendation: allow-list. A row would
   expose a second agent path to the runner-only member; the editor facade already declares the hidden row.
5. **Hand-listed `EXTRA_DESCRIBED_CLASSES`.** Recommendation: keep explicit and small; roadmap epic 2.3 (SCR-4) moves
   the files, and a path error fails the check loudly ("class not found"), so the move cannot go unnoticed.
6. **Compare the editor-facade tables against `IBrowserEditor` / `IBoardEditor` `.d.ts` too?** Recommendation: not in
   this task. The facade classes `implements IBrowserEditor` etc., so TypeScript already enforces class-to-typings;
   SCR-2 (a later epic) rebuilds those interfaces. Add pairs then.
7. **Performance.** About 40 small files are parsed once (cached by path); same cost class as today's script. No
   `ts.Program`.
8. **Windows paths.** Normalize resolved paths to `/` before using them as cache keys or in messages, as the script's
   other paths already are.

## Acceptance criteria

- The facade list is derived from `register-editor-facades.ts` and `editor-facade-registry.ts`; `FACADE_FILES` is gone;
  adding an unmatched registry line fails the check.
- Facade rows and class surface are compared in both directions with getters/properties; hidden alias rows are
  accepted only through `provideBrowserPlaywrightAlias` keys.
- `BrowserStorageFacade`, `BrowserClipboardFacade`, `BrowserClock` are checked.
- Imported member arrays are followed by import path; no name-suffix list remains.
- Seven namespace pairs are compared; the two `IBoards` constants and `clearClipboardForTestRun` are the only
  allow-list entries, each with a reason, and stale entries fail.
- The call-policy check enforces: every policy key is carried by a row on its host(s); rows take `wait` / `sensitive`
  from the table only.
- Each negative run in 3.8 fails with one clear line; the tree as landed passes; `npm run lint` passes.
- Docs updated as in 3.9.

## Files Changed

| File | Change |
|------|--------|
| `scripts/describe-tables-check.mjs` | Registry-derived facade list, import-path resolution, row records with kind/hidden, both directions with getters, alias-provider check, sub-facades, namespace pairs, allow-list with stale check, call-policy check |
| `doc/standards/ai-vision-descriptors.md` | New section describing the lint check, allow-list and pair table |
| `doc/architecture/key-files.md` | One row for the script |

## Files that need NO changes

- `package.json` (the `lint` and `describe-tables:check` scripts already run the file).
- `src/renderer/scripting/api-wrapper/*Facade.ts`, `register-editor-facades.ts`, `editor-facade-registry.ts`,
  `browser-playwright-aliases.ts`, `browser-automation-members.ts`, `board-editor-facade-definitions.ts` (the tree
  already passes the stricter rules except for the four items resolved above, none of which edits source).
- `src/renderer/editors/browser/BrowserStorageFacade.ts`, `BrowserClipboardFacade.ts`, `BrowserClock.ts` (stay
  where they are; roadmap epic 2.3 moves them).
- `src/renderer/api/types/*.d.ts` and `assets/editor-types/` (no typings change; see concern 3).
- `src/shared/ai-vision-call-policy.ts` and the descriptor rows that carry it (owned by US-2325 / US-2326).
- The `ai-vision` package (epic decision: not changed).
- `eslint.config.mjs` (the check is not an ESLint rule).
- `doc/agents-common.md` (guardrails are added in roadmap Phase 6).
