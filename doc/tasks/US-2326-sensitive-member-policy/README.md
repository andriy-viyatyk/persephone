# US-2326: Sensitive members on descriptors; one redaction classifier for the request log and the runner

**Epic:** [EPIC-234: Call policy on member descriptors](../../epics/EPIC-234.md)
**Findings:** AUT-6 ([05](../../reviews/refactoring-2026-12/05-automation-test-runner.md)), SCR-1 request-log part
([06](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md)). Roadmap item 1.1 (§3.1), guardrail 10.
**Depends on:** US-2325 (creates `src/shared/ai-vision-call-policy.ts`).

## Goal

Which `editor` members carry sign-in or clipboard material, and how each kind is summarized, is declared once in the
shared call-policy module. The MCP request log and the test runner both redact through that one classifier and one
per-kind rule set, and the sensitive descriptor rows take their `sensitive` value from the shared table.

## Background

### Preconditions from US-2325 (final names, see `doc/tasks/US-2325-call-wait-policy/README.md`)

US-2325 creates `src/shared/ai-vision-call-policy.ts` with:

- `CALL_MEMBER_POLICY: Record<string, IMemberCallPolicy>`, one table keyed by member path;
  `IMemberCallPolicy = { hosts: readonly CallPolicyHost[]; wait?: ICallWaitPolicy; sensitive?: SensitiveMemberKind }`,
  `CallPolicyHost = "browser" | "board" | "screen"`;
- the `SensitiveMemberKind` union (the seven kinds) and the `sensitive?: SensitiveMemberKind` fields, already
  defined: **do not redefine the union**;
- the local row type `IPersephoneAiMember extends IAiMember` (`wait?`, `sensitive?`), and `toAgentMember` (strips
  `wait` and `sensitive`) applied in `EditorFacadeBase.describeEditor` and `describeWindowScreen`;
- `callWaitPolicy("<member>")` for descriptor rows;
- an internal helper that parses the path, strips `windows[i]` / `app`, and walks to the host anchor (called
  `parseCallTarget` below; use its real name);
- `classifyCall(path, args)` returning `{ bridgeTimeoutMs?, needsStartupRestore, sensitive? }`.

**This task adds:** the sensitive rows in `CALL_MEMBER_POLICY` (with `hosts: ["browser"]`), `SENSITIVE_KIND_RULES`,
`callSensitivePolicy(memberPath)`, `sensitiveKindOfPath(path)` (the function `classifyCall` calls for `sensitive`;
exported so the request log and runner do not pay for wait/restore classification), the `summarizeSensitive*`
helpers, and the descriptor `sensitive` properties.

### Today: two regex lists plus re-listed kinds (all verified)

1. `src/test-host/storage-state-redaction.ts`
   - `SensitiveMemberKind` = `storage-state | storage-set | init-script | apply-storage-state | clipboard-read |
     clipboard-write | clipboard-reset`.
   - `sensitiveMemberKind(apiPath)`: seven regexes `(?:^|[.\]])editor\.<tail>$` on the trimmed path.
   - `sensitiveSummary(value, kind)`: `storage-set` -> `[sensitive storage value omitted]`; `clipboard-write` ->
     `[sensitive clipboard value omitted]`; everything else -> `[sensitive data omitted: N items, M characters]`
     (`summarize()`: N counts strings and non-null primitives, `undefined` included; M is the sum of string lengths;
     depth cap 20; 100,000 children per level).
   - `StorageStateRedactor` (secret registry + `scrub`/`redact`/`summary`) and `TUNING_CONSTANTS` (also exported;
     only used inside this file). This class stays in test-host.
2. `src/renderer/api/mcp/request-log.ts`
   - `classify(params)`: five regexes with the same prefix; `addInitScript` and `applyStorageStateForTestRun` fold into
     `"storage-state"`. The return union also lists `"sensitive"`, which is never returned.
   - `sanitizeParams`, `summary`, `countItems`: per-kind placeholders (below).
3. Consumers that re-list kinds or repeat the path test:
   - `src/test-host/test-log.ts`: `resultPreview` re-lists six kinds (everything except `storage-set`); `stepEventArguments`.
   - `src/test-host/context-operations.ts`: `call` registers state with an ad-hoc
     `apiPath.endsWith("storageState")` (about line 95) and clipboard reads via `=== "clipboard-read"`;
     `registerSensitiveCall` re-lists `clipboard-write` / `storage-set` / else; `safeOperationError` re-lists the three
     clipboard kinds; the poll `timeoutError` calls `sensitiveSummary` for the last value.
   - `src/test-host/step-format.ts`: `formatStep`.
   - `src/test-host/client.ts`: `callText`/`call` (`maxLength` message for `storage-state`), `serverError`
     (withhold text for any kind when there is no redactor), `safeReply`.
   - Docs: `doc/architecture/browser-editor.md` (file table about line 522 and the paragraph about line 1490),
     `doc/architecture/key-files.md` (row about line 439; the request-log row at 650 stays).
   - `src/test-host/results.ts` only imports the `StorageStateRedactor` type.
   - `release/` and `.vite/` hold generated copies; ignore them.

### Build reach

test-host is bundled by `scripts/build-prod.mjs` / `scripts/dev.mjs` (`nodeEsmEntryConfig("test-host", ...,
{ bundleDependencies: true })`). It already imports `src/shared/` (`../shared/utils.js`, `../shared/mcp-result-type.js`,
`../shared/ai-vision-call-limits.js`) and `"ai-vision"` (`test-window.ts`: `parsePath`, `formatPath`). Imports inside
test-host use the `.js` suffix; use `../shared/ai-vision-call-policy.js`. No build change is needed. The shared module
must import only `ai-vision` and other `src/shared/` modules (epic Design).

### Request-log behaviour BEFORE vs AFTER

The request log sanitizes four fields of the `mcp-request` row: `params.args`, `params.value`, `result`, `error`
(`params.path` is logged as given today). The "storage-state bucket" is `storageState`, `applyStorageStateForTestRun`
and `addInitScript`; in the log all three behave identically today and after.

| Kind (member) | `params.args` | `params.value` | `result` | `error` |
|---|---|---|---|---|
| `storage.set` | before `[sensitive storage arguments omitted]`; after the same | `[sensitive storage value omitted]`; same | passed through (the ack of a void method); same | `[sensitive operation failed]`; same |
| `clipboard.writeText` | `[sensitive clipboard arguments omitted]`; same | `[sensitive clipboard value omitted]`; same | count summary; same rule | `[sensitive operation failed]`; same |
| `storageState`, `applyStorageStateForTestRun`, `addInitScript` | count summary; same rule | count summary; same rule | count summary; same rule | `[sensitive operation failed]`; same |
| `clipboard.readText`, `clearClipboardForTestRun` | count summary; same rule | count summary; same rule | count summary; same rule | `[sensitive operation failed]`; same |

Only the numbers inside `[sensitive data omitted: N items, M characters]` change (see "Count function" below). Nothing
that is withheld today becomes visible. The path-matching changes are strictly additive (section "Classifier").

### Count function: use the runner's `summarize` (decision)

| | request-log `countItems` + `JSON.stringify(value).length` | runner `summarize` |
|---|---|---|
| items | leaves incl. `null`; `undefined` is 0 | strings and primitives; `null` is 0; `undefined` is 1 |
| characters | length of the JSON text (quotes, braces, escapes included) | sum of string lengths |
| depth / size | unbounded recursion; `JSON.stringify` can throw (caught) and serializes the whole secret | depth cap 20, 100,000 children per level, no serialization |

Choose the runner's. Justification: it is the one whose output is in `tests.log` and reports today (the format the
review asks to keep); it never serializes the secret; it is bounded; and neither function reveals content (both reveal
only a size). Redaction does not get weaker: the rule decides *whether* a value is withheld, and both functions
withhold it entirely. The two numbers shift slightly in the app request log (documented in the table above); nothing
parses them.

### Classifier

`parsePath` yields `member | index | call | help | describe` segments (`pages[0].editor.storageState()` parses as
`member pages, index 0, member editor, call storageState`). Rule: find a segment (member or call) named `editor` at
any position, then match the segments after it against the declared member path (`["storage","set"]`,
`["storageState"]`, ...). Positions after `editor`: `member` or `call` segments with the declared names, in order.

Reach versus today's `(?:^|[.\]])editor\.<tail>$`:

| Spelling | Today | After |
|---|---|---|
| `page.editor.x`, `pages[0].editor.x`, `pages["id"].editor.x`, `pages.activePage.editor.x` | matches | matches |
| `windows[1].pages[2].editor.x`, `app.pages[...]` , `app.page.editor.x` | matches | matches |
| `editor.x` (no page prefix, as the runner may pass) | matches (`^`) | matches (`editor` at index 0) |
| `pages[0].grouped.editor.x` | matches | matches (`editor` at any index) |
| `pages[0].editor.storageState()` (inline call segment) | **no match: leaks the result into the log** | matches |
| `pages[0].editor.storage.set("k","v")` (inline args) | **no match: path logs the secret** | matches; the path is logged with the call args removed |
| `pages[0].editor.storageState().cookies` (continued into the result) | **no match** | matches: the tail may continue after a sensitive member (prefix match) |
| `pages[0].editor.storageState.$help` | no match | matches (prefix match makes no exception for `$help`; conservative, the help text is inert) |

Prefix match is a strengthening: anything that is redacted today is still redacted, and members returned from a
sensitive member's value are now redacted too. The inline-args and continuation rows are real gaps today; the live
check (below) proves them before the change.

**Unparseable paths.** `parsePath` throws `PathSyntaxError`; main also refuses such a path before executing anything, but
the log row still carries `params.args` and `params.value`, which today are redacted when the broken path ends in a
sensitive member. Keep that: on a parse failure, `sensitiveKindOfPath` falls back to a matcher built from the same table
(escape each declared member path and test `(?:^|[.\]])editor\.<path>$`, the exact shape used today). That is generated
from the table, not a second list, so guardrail 10 holds. Anything the old regexes matched is still matched.

## Implementation plan

### 1. Shared module `src/shared/ai-vision-call-policy.ts` (add the sensitive half)

- [x] Add and export the rules (`SensitiveMemberKind` already exists from US-2325; import/extend, do not redeclare):

```ts
/** One rule per kind; the request log and the runner both read it. */
export interface ISensitiveKindRule {
    /** Fixed text for `params.args` in the request log; absent means the count summary. */
    readonly argumentsText?: string;
    /** Fixed text for a value (request log `params.value`; runner step arguments and results). */
    readonly valueText?: string;
    /** The result of the call carries no secret, so it is logged as is (storage.set acknowledges with void). */
    readonly resultIsPublic?: boolean;
    /** Runner: message that replaces the failure text (no redactor can know what a clipboard error echoes). */
    readonly failureText?: string;
}

export const SENSITIVE_KIND_RULES: Readonly<Record<SensitiveMemberKind, ISensitiveKindRule>> = {
    "storage-state": {},
    "init-script": {},
    "apply-storage-state": {},
    "storage-set": { argumentsText: "[sensitive storage arguments omitted]", valueText: "[sensitive storage value omitted]", resultIsPublic: true },
    "clipboard-read": { failureText: "Sensitive browser clipboard operation failed." },
    "clipboard-write": { argumentsText: "[sensitive clipboard arguments omitted]", valueText: "[sensitive clipboard value omitted]", failureText: "Sensitive browser clipboard operation failed." },
    "clipboard-reset": { failureText: "Sensitive browser clipboard operation failed." },
};
export const SENSITIVE_REQUEST_FAILURE = "[sensitive operation failed]";
```

  These reproduce today's strings byte for byte (the runner treats its step-argument list as "the value", which is why
  it uses `valueText`; keep that mapping so `tests.log` does not change).

- [x] Add the sensitive rows to `CALL_MEMBER_POLICY`, each `{ hosts: ["browser"], sensitive: "<kind>" }` (one row per member path under `editor`; `wait` rows are US-2325's; a path that already has a `wait` row gets the `sensitive` field added to it):

| Member path | Kind |
|---|---|
| `storageState` | `storage-state` |
| `applyStorageStateForTestRun` | `apply-storage-state` |
| `addInitScript` | `init-script` |
| `storage.set` | `storage-set` |
| `clipboard.readText` | `clipboard-read` |
| `clipboard.writeText` | `clipboard-write` |
| `clearClipboardForTestRun` | `clipboard-reset` |

- [x] Export `callSensitivePolicy(memberPath: string): SensitiveMemberKind`, the counterpart of `callWaitPolicy`. It returns
  the kind and throws at module load when the path has no sensitive row (a typo fails fast).
- [x] Export `sensitiveKindOfPath(path: string | undefined): SensitiveMemberKind | undefined` implementing the
  classifier above. It reuses US-2325's parse + `windows[i]`/`app` strip + anchor walk (`parseCallTarget`) instead of
  parsing separately, then prefix-matches the declared paths; table-generated fallback on `PathSyntaxError`. Its reach
  is deliberately broader than the wait anchor walk: an `editor` segment at any position (index 0 included, and after
  `grouped`) and a prefix match on the declared path. That is a redaction strengthening to keep today's regex reach
  (`(?:^|[.\]])editor\.`) and close the inline-call gaps, not a mismatch to be unified away. `classifyCall(path, args)` calls it for `sensitive`. It never classifies by member name alone: the
  declared path must follow an `editor` segment.
- [x] Export the summaries (moved from `request-log.ts` / `storage-state-redaction.ts`; one implementation):

```ts
export const SENSITIVE_SUMMARY_LIMITS = { maxItemsPerLevel: 100_000, maxDepth: 20 } as const;   // was TUNING_CONSTANTS.MAX_SUMMARY_ITEMS and the literal 20
export function visitSensitiveValue(value: unknown, consume: (item: unknown) => void, depth = 0): void;   // the runner's visit()
export function summarizeSensitiveCounts(value: unknown): { items: number; characters: number };          // the runner's summarize()
export function sensitiveDataSummary(value: unknown): string;   // "[sensitive data omitted: N items, M characters]"
/** Text for one logged field of a call of `kind`. field: "arguments" | "value" | "result". */
export function summarizeSensitive(kind: SensitiveMemberKind, field: "arguments" | "value" | "result", value: unknown): string;
```

  `summarizeSensitive`: `arguments` -> `rule.argumentsText ?? count`; `value` -> `rule.valueText ?? count`;
  `result` -> `count` (callers check `resultIsPublic` first). Also export `isSensitiveResultPublic(kind)` or read
  `SENSITIVE_KIND_RULES[kind].resultIsPublic` directly (prefer the latter; fewer exports).

### 2. Request log `src/renderer/api/mcp/request-log.ts`

- [x] Delete `classify`, `sanitizeParams`'s kind switch, `summary`, `countItems`. Import `sensitiveKindOfPath`,
  `SENSITIVE_KIND_RULES`, `SENSITIVE_REQUEST_FAILURE`, `summarizeSensitive` from `../../../shared/ai-vision-call-policy`
  (the file is `src/renderer/api/mcp/`, so three levels up).
- [x] Before -> after:

```ts
// before
const sensitive = classify(params);
const result = sensitive === "storage-set" ? projectedResult : sensitive ? summary(projectedResult) : projectedResult;
const safeError = "error" in outcome && sensitive ? "[sensitive operation failed]" : ...
// after
const kind = sensitiveKindOfPath(pathOf(params));          // pathOf: typeof params.path === "string" ? params.path : undefined
const result = kind && !SENSITIVE_KIND_RULES[kind].resultIsPublic ? summarizeSensitive(kind, "result", projectedResult) : projectedResult;
const safeError = "error" in outcome && kind ? SENSITIVE_REQUEST_FAILURE : ...
```

  `sanitizeParams(params, kind)` keeps its shape: `args` -> `summarizeSensitive(kind, "arguments", args)`, `value` ->
  `summarizeSensitive(kind, "value", value)`. Add: when `kind` is set and `params.path` has a `call` segment with
  arguments, log `path` rebuilt with `formatPath` and empty call args (inline secrets never reach the row); if the path
  cannot be parsed, log the path unchanged (it carries nothing executable).
- [x] Keep `_tipObservations` filtering, `MAX_REQUEST_LOG_ENTRIES`, `showMcpRequestLog` untouched. `request-log.ts` stays in the renderer.

### 3. Test host

- [x] `src/test-host/storage-state-redaction.ts`: delete `SensitiveMemberKind`, `sensitiveMemberKind`, `sensitiveSummary`,
  `summarize`, `visit`. `StorageStateRedactor` stays; its `registerClipboard`/`registerState`/`summary` use
  `visitSensitiveValue` and `sensitiveDataSummary` from `../shared/ai-vision-call-policy.js`;
  `MAX_SUMMARY_ITEMS` becomes `SENSITIVE_SUMMARY_LIMITS.maxItemsPerLevel`
  (keep `TUNING_CONSTANTS.MIN_SECRET_LENGTH_FOR_REDACTION`; drop the unused-elsewhere `MAX_SUMMARY_ITEMS` key). The file's
  doc/purpose line: secret scrubbing only.
- [x] Replace every `sensitiveMemberKind(x)` call with `sensitiveKindOfPath(x)` and `sensitiveSummary(v, kind)` with
  `summarizeSensitive(kind, "value", v)` in: `client.ts`, `context-operations.ts`, `step-format.ts`, `test-log.ts`.
- [x] Collapse the re-listed switches onto the rules:
  - `test-log.ts` `resultPreview`: `if (kind && !SENSITIVE_KIND_RULES[kind].resultIsPublic) return summarizeSensitive(kind, "result", value);`
    (same set as the six listed kinds today).
  - `context-operations.ts` `safeOperationError`: `const failureText = kind && SENSITIVE_KIND_RULES[kind].failureText; if (failureText) return failureText;`
  - `context-operations.ts` `call`: replace `apiPath.endsWith("storageState")` with `sensitiveKindOfPath(apiPath) === "storage-state"`.
    Evidence it is safe: the only member named `storageState` is `BrowserEditorFacade` (grep of `src/renderer/scripting`
    and `editors/`); the runner's paths always name it through `editor`. The new test is a superset on every real path
    (it also covers `storageState()`).
  - `registerSensitiveCall`: key it with `Record<SensitiveMemberKind, (value) => void>`-style exhaustiveness, so a new kind
    fails typecheck rather than silently registering state. Behaviour unchanged (`clipboard-write` -> `registerClipboard`,
    `storage-set` -> `registerState(value[1])`, others -> `registerState`). This registration is redactor logic and stays in test-host.
  - `client.ts` `serverError` / `safeReply` / `maxLength` check: only the function names change; behaviour unchanged.
- [x] `sensitiveSummary` for `storage-set` args/results: the runner step-argument and poll-value text stays
  `[sensitive storage value omitted]` (it is `valueText`), identical to before.

### 4. Descriptor rows take `sensitive` from the table

Rows add a literal property `sensitive: callSensitivePolicy("<path>")`, parallel to US-2325's `wait: callWaitPolicy("waitFor")`
(no spread; US-2328's check reads this syntax). Change the `MEMBERS` annotations from `IAiMember[]` to
`readonly IPersephoneAiMember[]`. Do not move the sub-facades (epic 2.3 relocates them to `scripting/api-wrapper/browser/`).

```ts
// before  src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts
{ name: "storageState", kind: "method", signature: "storageState() -> IBrowserStorageState", summary: "...; sensitive.", help: "..." },
// after
{ name: "storageState", kind: "method", signature: "storageState() -> IBrowserStorageState", summary: "...; sensitive.", help: "...", sensitive: callSensitivePolicy("storageState") },
```

- [x] `BrowserEditorFacade.ts`: rows `addInitScript` (`init-script`), `storageState`, `applyStorageStateForTestRun`, `clearClipboardForTestRun`. These pass through `describeEditor`, which strips the field via `toAgentMember` (US-2325).
- [x] `src/renderer/editors/browser/BrowserStorageFacade.ts`: row `set` -> `sensitive: callSensitivePolicy("storage.set")`.
- [x] `src/renderer/editors/browser/BrowserClipboardFacade.ts`: rows `readText` -> `"clipboard.readText"`, `writeText` -> `"clipboard.writeText"`.
- [x] `$describe` leak: ai-vision returns member objects verbatim, so a `sensitive` field would show in agent-visible
  `$describe`. The two sub-facades do not pass through `describeEditor`: each returns `members: MEMBERS` straight from
  its own `get aiVision()` (`BrowserStorageFacade.ts` line about 16, `BrowserClipboardFacade.ts` in `get aiVision()`;
  `BrowserEditorFacade` only hands the instances out, `name === "storage"` at about line 294). Change both to
  `members: MEMBERS.map(toAgentMember)`. Acceptance: `$describe` of `pages[i].editor.storage`, `.clipboard`, `.storageState`,
  `.addInitScript` is byte-identical to before (capture before, compare after).
- [x] Do not touch `arm` or `storage.clear` (no value flows through them).

### 5. Other sensitive members: investigated, none added

| Candidate | Evidence | Decision |
|---|---|---|
| `storage.get`, cookie getter | `BrowserStorageFacade` members are `clear` and `set` only; the only cookie access is inside `storageState` (grep `cookie` in `scripting/`, `editors/browser/`) | nothing to add |
| `storageState` on board editors / other editors | grep finds `storageState` only on `BrowserEditorFacade`; `BoardEditorFacade` has none | nothing to add; the prefix rule would cover a future one only if it is declared |
| Browser aliases (`browser-playwright-aliases.ts`) | aliases cover `goto`, `goBack`, `goForward`, `waitForTimeout`, no storage or clipboard alias | no bypass |
| Root `clipboard` namespace (`scripting/ai-vision/namespaces/clipboard.ts`: `items`, `list`, `read`) | returns the user's stored clipboard history; sits at the root, not under `editor`; the agent is explicitly granted it by the `clipboard.enabled` setting | not added (different trust model and host; the table is keyed under `editor`). Add a backlog line under `doc/tasks/backlog.md` |
| `networkRequests` / `waitForResponse` bodies, `evaluate`, `getText` | page data, not credentials; `browser-editor.md` states response bodies are not logged by the API; redacting general page reads would hide the content the agent works with | not added; out of scope |

### 6. Docs

- [x] `doc/architecture/browser-editor.md`: file table row about line 522 becomes "Test host | Secret scrubbing for
  logs and reports (`StorageStateRedactor`); sensitive-member classification lives in `src/shared/ai-vision-call-policy.ts`";
  the paragraph about line 1490 says the shared classifier (used by the test host and the MCP request log) classifies
  storage state, storage writes, init source, apply arguments and clipboard members.
- [x] `doc/architecture/key-files.md`: row about line 439 swaps `/src/test-host/storage-state-redaction.ts` for it plus
  `/src/shared/ai-vision-call-policy.ts`; the request-log row (line 650) gains a clause "redacts through the shared sensitive-member classifier".
  (US-2325 likely adds the policy-module row; extend it with "sensitive members and per-kind summaries".)
- [x] `doc/architecture/folder-structure.md` line about 255 (`request-log.ts`): add "redacts via the shared call policy".
- [x] Guides (`assets/guides/`): verified none describe the request-log redaction or the placeholder strings
  (greps for `request log`, `sensitive data omitted`, `storage-state` hit only the header indicator, unrelated
  redacted-URL text, and the storage-state test example, none of which change). No guide edit, no `guides:check`.
- [x] Do not edit `doc/reviews/` (historical).

### 7. `_meta` echo of sensitivity: leave it out (confirmed)

Main, the renderer log and the runner all hold the same path string and call the same pure function from
`src/shared/`, so an echo would add a second source of truth. The classifier is spelling-independent (it keys on the
member after `editor`, not on the page prefix), the Playwright aliases contain no sensitive member, and main peels
`windows[i]` without touching the member tail. The argument for an echo (aliasing bypass) does not apply. The only
caller that sees `_meta` and not the request path is a client built on a different app version; it would not rely on a
new key anyway (US-2327 keeps its fallbacks). Revisit only if a future alias layer renames a sensitive member.

## Concerns / decisions

- Redaction never weakens: prefix match, inline call segments and the table-generated fallback are supersets of today's
  regexes (reach table above). The unparseable-path fallback is the only place a regex remains; it is built from the table.
- Request log `result` for `clipboard-write` is a summary today and stays; `storage-set` result stays pass-through.
- Log numbers shift (null, characters) as justified; no code or test parses them.
- No unit tests (project policy). Guardrails: 1, 4 (owner: shared module; reuses `parsePath`, `StorageStateRedactor`),
  5 (shared module imports only `ai-vision` and `src/shared/`), 10 (descriptor rows carry the fact), 6 (no
  `window.persephone` change, no bridge bump).
- Epic 2.3 moves the sub-facades later; this task only edits their rows in place.
- **Found in verification (fixed by the epic owner):** the request log passes a `storage.set` result through as
  public, but the result envelope echoes the request `path`, inline arguments included
  (`storage.set("k","secret")`). `request-log.ts` now strips call arguments from a sensitive call's echoed result
  path too (`withoutEchoedCallArguments`). The runner had the same gap in its step text and `tests.log` `path` field:
  `formatStep` and `logStep` (`loggedPath` in `context-operations.ts`) now log a sensitive member's path without inline
  arguments. Live check: the row for `storage.set("secret-key","secret-value-123")` shows `storage.set()` in both
  `params.path` and `result.path`.

## Acceptance criteria

- [x] `grep -rn "sensitiveMemberKind\|sensitiveSummary\|classify(params" src` finds no remaining definitions; no regex
  list of sensitive members exists outside the table-derived fallback in the shared module.
- [x] No `endsWith("storageState")`; no re-listed kind switch in `test-log.ts` or `context-operations.ts`.
- [x] The seven sensitive rows carry `sensitive: callSensitivePolicy(...)`; `$describe` output of the touched nodes is unchanged (live: `editor.clipboard.$describe` has no policy fields); a `sensitive` declaration for a path with no row (or the reverse) is
  caught by US-2328's check (note for that task; here the module-load throw covers typos).
- [x] Request-log rows redact identically to the table above for every kind and field; the inline-call and continued
  paths from the reach table are now redacted (live: `storageState()` result summarized, `storage.set(...)` path and
  echoed result path without the inline secret).
- [ ] `tests.log` step and result placeholders are byte-identical to before (same strings, runner count function).
- [x] `npm run typecheck` and `npm run lint` pass (the shared module and the `src/renderer/` / `src/test-host/` import zones pass).

## Verification

1. Before changing code, with the dev app running and a disposable incognito browser page open (page id `P`), over the
   Persephone MCP `call`: capture `$describe` of `pages["P"].editor.storage`, `.clipboard` and `.storageState` (for the
   byte-identical check). Run `pages["P"].editor.storageState()` (inline call segment) and
   `pages["P"].editor.storageState().cookies`. Open the request log with `window.screen.click` on
   `[data-name="mcp-indicator"]` (it runs `showMcpRequestLog`; the page id is `mcp-server-log`), then read
   `pages["mcp-server-log"].editor.entries` (`LogViewEditorFacade.entries`, an `ILogEntrySnapshot[]`; confirm with
   `pages["mcp-server-log"].editor.$help`, and fall back to a screenshot of the active page if the entries are not
   exposed). Record that both rows show the raw result (the gap).
2. After the change (restart `npm start`; the log is renderer code): repeat. Both rows show
   `[sensitive data omitted: N items, M characters]` for `result` with no args/value leakage. Also run
   `pages["P"].editor.storageState` (no parens), `pages["P"].editor.storage.set` with `args: ["k","v"]` (shows
   `[sensitive storage arguments omitted]`) and `pages["P"].editor.storage.set("k","v")` (path logged without the inline
   arguments). Re-capture `$describe` of the three nodes: byte-identical to step 1.
3. Runner redaction suites (they call `storageState` and the clipboard members through the redacting runner paths):
   `integration-test/tests/core/mcp/mcp.test.mjs` (module `core/mcp`, the `[redacted]` check at about line 236),
   `integration-test/tests/browser/automation/observe/observe.test.mjs` (module `browser/automation/observe`, the
   `maxLength` check on `storageState`) and `integration-test/tests/browser/automation/input/input.test.mjs` (module
   `browser/automation/input`, `clipboard.readText` / `writeText`). Per `.claude/skills/ui-tests/SKILL.md`, with `npm start`
   running: `npm run test:ui -- --keep-open --area core/mcp,browser/automation/observe,browser/automation/input`; read only
   failing sections of `integration-test/reports/latest.md`; close with `npm run test:ui:call -- --close`.
4. `npm run typecheck`; `npm run lint`.

## Files Changed

| File | Change |
|---|---|
| `src/shared/ai-vision-call-policy.ts` | add `SENSITIVE_KIND_RULES`, sensitive rows in `CALL_MEMBER_POLICY`, `callSensitivePolicy`, `sensitiveKindOfPath`, summary helpers; `classifyCall().sensitive` |
| `src/renderer/api/mcp/request-log.ts` | drop `classify`/`summary`/`countItems`; use shared classifier and rules; strip inline call args from logged path |
| `src/test-host/storage-state-redaction.ts` | remove kind type, classifier, `sensitiveSummary`, `summarize`, `visit`; redactor uses shared visitor and summary |
| `src/test-host/client.ts` | import swap |
| `src/test-host/context-operations.ts` | import swap; `endsWith("storageState")` -> kind check; `safeOperationError` and `registerSensitiveCall` use rules/exhaustive map |
| `src/test-host/test-log.ts` | import swap; `resultPreview` uses `resultIsPublic` |
| `src/test-host/step-format.ts` | import swap |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `sensitive` on four rows; `IPersephoneAiMember` annotation |
| `src/renderer/editors/browser/BrowserStorageFacade.ts` | `sensitive` on `set`; `members: MEMBERS.map(toAgentMember)` |
| `src/renderer/editors/browser/BrowserClipboardFacade.ts` | `sensitive` on `readText`, `writeText`; `members: MEMBERS.map(toAgentMember)` |
| `doc/architecture/browser-editor.md`, `key-files.md`, `folder-structure.md` | pointer updates (section 6) |
| `doc/tasks/backlog.md` | one line: root `clipboard` history read redaction |

## Files that need NO changes

- `src/test-host/results.ts` (type import only), `test-window.ts`, `browser-helpers.ts`, `model-call-options.ts`,
  `url-redaction.ts` (URL redaction is a separate rule).
- `src/main/mcp/tools/call-tools.ts`, `src/renderer/api/mcp/call-command.ts`, `mcp-call-rpc.ts` (no `_meta` echo; US-2325/2327 own those).
- `src/renderer/scripting/ai-vision/namespaces/clipboard.ts`, `browser-playwright-aliases.ts`, `BoardEditorFacade.ts`, `PageWrapper.ts`.
- `node_modules/ai-vision` (package unchanged per epic), `scripts/build-prod.mjs`, `scripts/dev.mjs`, `tsconfig*`.
- `assets/guides/**`, `doc/reviews/**`, `src/shared/mcp-result-type.ts`, `BOARD_BRIDGE_VERSION`.
