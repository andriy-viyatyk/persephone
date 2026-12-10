# US-2327: Structured `_meta` on `call` results; runner reads structure, not prose

**Epic:** [EPIC-234](../../epics/EPIC-234.md) (call policy on member descriptors). **Finding:** AUT-7
([area report 05](../../reviews/refactoring-2026-12/05-automation-test-runner.md)). Roadmap item 1.1,
[§3.1](../../reviews/refactoring-review-2026-12.md); guardrails 8 and 10 apply.

## Goal

The `call` tool echoes pending, attention, truncation, block layout and error code as structured MCP `_meta`
(declared and read through one shared module), and the test runner decides from that structure. The runner's
agent-facing prose parse and its error-text matching shrink to one named fallback for older apps. Agent-visible
`content` text stays byte-identical.

## Background

### What exists today

- `src/main/mcp/tools/call-tools.ts` `toCallResult(response)` builds `content` blocks in a fixed order and sets
  `_meta[PERSEPHONE_CALL_RESULT_TYPE_META_KEY]` (`"persephone/resultType"`, `src/shared/mcp-result-type.ts`, one
  constant, 2 lines) only for non-error, non-pending results. `IMcpToolResultMeta` in `src/main/mcp/types.ts` declares
  just that key as required.
- Block order produced by `toCallResult`: `Pending:` text(s) -> attention text -> `--- events ---` -> body (or
  `Error[ [code]]: ...` + optional JSON, or JSON + image) -> `[truncated: ...]` -> `--- tip (id) ---` -> `Warning:` ->
  `--- hint (kind) ---`. For a pending `script.execute`: `Pending: ... in progress` text, optional attention text, a
  `{ pending, runId, pendingReason }` JSON marker block.
- Two different "pending"s exist: the envelope `pending: true` (the renderer or main saw a dialog while the call ran;
  text `Pending: the action is waiting on a dialog. Answer it, then re-read state.`) and the script marker
  `IPendingScriptResult` (`src/shared/ai-vision-script-result.ts`, `isPendingScriptResult`, built in
  `src/renderer/scripting/ai-vision/root.ts` `script.execute` / `script.result`). `toCallResult` already separates them
  (`rest.pending` vs `scriptResult`); this task only exposes that distinction.
- Attention is `{ text }` end to end. Producers:
  - `src/renderer/scripting/ai-vision/attention.ts` `collectAttention()` joins one section per dialog
    (`formatDialog`), the visible popup menu (`formatPopup`), and unanswered inline Log View dialogs
    (`collectLogViewAttention`); also `DIALOG_FALLBACK_TEXT`. `resolveWithAttention` / `withAttentionAndEvents` /
    `watchForPendingDialog` return it in the `ICallResult` (envelope) and in the script pending marker.
  - `src/main/native-dialog-tracker.ts` `getNativeDialogAttention(browserWindow, windowIndex)` returns
    `{ text: "Attention: a native <kind> dialog is open in window N (title: T); ..." }`.
  - Main merges them in `call-tools.ts` (`existingAttention.text.includes(nativeAttention.text) ? ... : { text:
    a + "\n" + b }`, or replaces a RPC timeout with `{ pending: true, attention: nativeAttention }`), then
    `prefixAttentionPaths` rewrites `dialogs[` / `menus[` in the text to carry the `windows[i].` prefix.
- `ICallResult` (`node_modules/ai-vision/dist/core/resolver.d.ts`) declares `attention?: { text: string }`, `pending`,
  `truncated`, `totalLength`, `shown`, `total`, `error`, `code`, `resolvedUpTo`. The package does not change.
  There is a precedent for a Persephone-only envelope field that main strips before rendering: `_tipObservations`
  (`src/renderer/scripting/ai-vision/call.ts` adds it with `Object.assign`; `call-tools.ts` has a local `ICallEnvelope`
  that declares it and `delete`s it).
- Runner decode: `src/test-host/client.ts` `McpClient.decode` finds `Pending:` by prefix, `Attention:` by prefix,
  `--- events ---`, `[truncated:`, and the three trailing prefixes (`--- tip (`, `Warning: `, `--- hint (`), then
  reads `_meta` resultType. `src/test-host/attention-policy.ts` `classifyAttention(text, routedTarget,
  testWindowIndex)` regex-parses `is open in window (\d+)`, `popup menu`, `dialog "<title>"`, `(title: ...)`.
- Latent bug the prose parse has: only sections that start with `Attention:` are recognised. `DIALOG_FALLBACK_TEXT`
  and the inline Log View section do not, so the runner reads that block as the body (or as "unexpected supplementary
  content"). Structure fixes this; see Concerns.
- Existing coded-error path: `ICallResult.code` (ai-vision 1.4.0+) is rendered by `toCallResult` as
  `Error [<code>]: <message>`; `McpClient.serverError` regex-parses it back into `error.code`.
  `src/shared/coded-error.ts` provides `codedError(code, message)`.
- `McpClient.rawCall` already returns the raw result including `_meta`; `decode` is the only place it is consumed.
- `McpClient.call` / `callText` take seven positional parameters
  `(path, args, timeout, maxLength, dialog, allowNavigation, testWindowIndex)`; `TestWindowOwner.call` / `callText`
  mirror six of them. `CallOptions { timeout?, maxLength?, dialog?, allowNavigation? }` already exists in
  `src/test-host/app-proxy.ts` (re-exported by `context-operations.ts`).

### Error-text matches (verified, line numbers drift)

| # | Site | Matches | Cause of the text |
|---|------|---------|-------------------|
| E1 | `test-window.ts` `assertIdentity` | `"No item"`, `"does not exist"` on `windows[i].windowId` | ai-vision resolver (`resolver.js`: `No item N in "windows"`); `"does not exist"` is `WindowNode.open()` text, not on this path |
| E2 | `browser-helpers.ts` `readSnapshot` (popup snapshot) | `"Agent access is disabled for privacy protection"` on `pages[id].editor.popups` | `privateBrowserRefusal` (`src/renderer/editors/browser/agent-access.ts`) returned via `restricted()` (`BrowserEditorFacade.ts` `restricted`, `PageWrapper.ts` `aiRestricted`); the resolver turns it into `{ error }` with no code |
| E3 | `browser-helpers.ts` `sweepRendererDialogs` | `'No item 0 in "menus"'`, `'No item 0 in "dialogs"'`, legacy `"Cannot read properties of undefined (reading 'title')"` | ai-vision resolver `No item` text; `DialogsNode.index` / `MenusNode.index` return `undefined` when empty |
| E4 | `browser-helpers.ts` `readWithAttentionRetry` | `message.includes("attention")`, `errMessage(lastError).includes("in the test window")` | the runner's own `decode` error (`returned unexpected attention`) and `classifyAttention` cause text; it is the runner reading its own prose |

The private-page refusal is thrown (`throw new Error(privateBrowserRefusal(state))`) in `BrowserClock.ts`,
`BrowserStorageFacade.ts`, `BrowserTestPowerAdoption.ts`, and returned through `restricted()` in
`BrowserEditorFacade.ts`, `PageWrapper.ts`, `BrowserPageRemote.ts` (`restricted` helper), `BoardEditorFacade.ts`. The
call that E2 hits is a `restricted()` one, where no code can travel (the resolver sets `error: restricted` only).

## Design (owners named)

**Owner of the key names, wire types and the reader:** `src/shared/mcp-result-type.ts` (already the home of
`PERSEPHONE_CALL_RESULT_TYPE_META_KEY`, per EPIC-234). It stays dependency-free. Producer (main) and consumers
(runner, future tools) both import it. **Owner of building the `_meta` object and merging attention in main:** a new
collaborator `src/main/mcp/tools/call-result-meta.ts`, so `call-tools.ts` (a god file) does not grow.

### Keys (additive, namespaced `persephone/...`, all optional)

| Key constant | Wire name | Value |
|--------------|-----------|-------|
| `PERSEPHONE_CALL_RESULT_TYPE_META_KEY` | `persephone/resultType` | unchanged: `"string" \| "json"` |
| `PERSEPHONE_CALL_PENDING_META_KEY` | `persephone/pending` | `{ kind: "dialog" \| "script"; reason?: "running" \| "dialog"; runId?: string }`. `kind: "dialog"` is the envelope `pending` (the action waits on a dialog). `kind: "script"` is an `IPendingScriptResult` (`reason` = its `pendingReason`, `runId`). |
| `PERSEPHONE_CALL_ATTENTION_META_KEY` | `persephone/attention` | `IAttentionItem[]` = `{ windowIndex?: number; kind: "dialog" \| "menu" \| "native"; title?: string }[]` |
| `PERSEPHONE_CALL_TRUNCATED_META_KEY` | `persephone/truncated` | `{ shown: number; total: number; unit: "items" \| "chars" }` |
| `PERSEPHONE_CALL_BLOCKS_META_KEY` | `persephone/blocks` | `CallBlockRole[]`, one role per `content` block, same order. Roles: `"pending" \| "attention" \| "events" \| "body" \| "image" \| "marker" \| "error" \| "truncated" \| "tip" \| "warning" \| "hint"` |
| `PERSEPHONE_CALL_ERROR_META_KEY` | `persephone/error` | `{ code: string }`, only for a coded error |

Why `blocks` (not in the epic's three keys, recommended addition): without it the runner still has to know which
block is the body by skipping prefixes for `--- events ---`, `--- tip (`, `Warning: `, `--- hint (`, which is the
very prose parse AUT-7 names. One role per block, built in one place next to the `content.push`, removes all seven
prefix checks and cannot drift from the content. It is a field on the existing MCP result, not new protocol code
(guardrail 1). `blocks` is also the "this app writes structured `_meta`" marker for the fallback decision.

Typed reader in the same module:

```ts
export interface ICallMeta {
    /** True when the app wrote `persephone/blocks`; false means an older app, use the prose fallback. */
    readonly structured: boolean;
    readonly resultType?: "string" | "json";
    readonly pending?: ICallPending;
    readonly attention: readonly IAttentionItem[];   // [] when absent
    readonly truncated?: ICallTruncated;
    readonly blocks?: readonly CallBlockRole[];
    readonly errorCode?: string;
}
export function readCallMeta(meta: unknown): ICallMeta;   // validates every field; ignores malformed ones
```

`readCallMeta` validates shapes (record, string/number types, known enum members) so a hostile or older value
degrades to "absent". It returns `structured: false` unless `blocks` is a string array.

`IMcpToolResultMeta` (`src/main/mcp/types.ts`) becomes `Partial<ICallMetaWire>` with every key optional, built from the
same exported key constants (type only; no behavior change for other tools, which do not set `_meta`).

### Attention: producers carry items alongside the text

Internal envelope field, mirroring `_tipObservations`: the text object gets an optional sibling `items`:

```ts
// src/shared/mcp-result-type.ts
export interface IAttentionItem { windowIndex?: number; kind: "dialog" | "menu" | "native"; title?: string }
export interface ICallAttention { text: string; items?: IAttentionItem[] }
```

`items` is never rendered: `toCallResult` already renders only `attention.text`; it additionally moves `items` into
`_meta`. `ICallResult.attention` is `{ text: string }`; an `ICallAttention` is structurally assignable to it, so no
cast and no package change. Assigning an object literal with `items` directly to `result.attention` would trip excess
property checks: build the value in a typed `ICallAttention` variable first (the merge helper below does).

Producers:

- `attention.ts` `collectAttention(): ICallAttention | undefined`. Each section also pushes an item:
  `formatDialog` -> `{ kind: "dialog", title: adapter.title }` (fallback text: `{ kind: "dialog" }`), `formatPopup` ->
  `{ kind: "menu" }`, `collectLogViewAttention` -> `{ kind: "dialog", title: <page title> }`. The catch branch
  (`Attention is required, but the visible UI could not be inspected`) -> `{ kind: "dialog" }`. `DIALOG_FALLBACK_TEXT`
  uses at the two `?? { text: DIALOG_FALLBACK_TEXT }` sites become `?? { text: DIALOG_FALLBACK_TEXT, items: [{ kind:
  "dialog" }] }`. `PendingSignal.attention` and the `IPendingScriptResult.attention` type
  (`{ readonly text?: unknown }`) gain `readonly items?: readonly IAttentionItem[]` (optional; script pending carries
  items through the same forwarded JSON).
- `native-dialog-tracker.ts` `getNativeDialogAttention(...)`: return type `{ text: string; items: IAttentionItem[] }`
  with `items: [{ kind: "native", windowIndex, title: state.title }]` (title only when present). Text unchanged.
- Renderer items carry no `windowIndex` (a renderer does not know its own window index). Main sets it. The renderer
  response is forwarded as plain JSON (`callRendererForMcp` -> `McpResponse.result`), and `call-command.ts` returns the
  `aiCall` result untouched, so `items` survive the hop with no renderer-RPC change.
- Main, in `call-tools.ts` after the forward: replace the inline `result.attention = ...` merge with
  `mergeAttention(existing, native)` from `call-result-meta.ts`: text rule identical to today (skip when
  `existing.text.includes(native.text)`, else join with `\n`); items = existing items plus native items, unless the
  text was skipped (then existing items only). The RPC-timeout branch `{ path, pending: true, attention:
  nativeAttention }` already carries the native items.
- `windows[i].` prefixing: text keeps `prefixAttentionPaths` (unchanged). For items, main fills `windowIndex` with
  `targetWindowIndex` on every renderer-origin item that lacks one (a loop next to the existing `forward.path !==
  path` block, but outside it: it also applies to an unprefixed call, where the target is the first non-board window).
  The runner always scopes its paths with `windows[i].` in attached mode and runs in window 0 when owned, so structured
  identity equals what the prose logic inferred.

### `toCallResult` and `_meta` assembly

`toCallResult` keeps one `content.push` per block but pushes through a local `add(role, block)` that records the
role; at the end `buildCallMeta(...)` (in `call-result-meta.ts`) produces `_meta`:

- `pending`: `rest.pending` -> `{ kind: "dialog" }`; `scriptResult` -> `{ kind: "script", reason:
  scriptResult.pendingReason, runId: scriptResult.runId }`.
- `attention`: items of `attention` (the merged envelope attention), plus items of `scriptResult.attention` when its
  text differs (same condition that decides whether the second attention block is rendered).
- `truncated`: `rest.truncated` -> `{ shown: rest.shown, total: rest.total, unit: "items" }` when `shown`/`total` are
  numbers, else `{ shown: (rest.result as string).length, total: rest.totalLength, unit: "chars" }` (the same two
  branches that format the `[truncated: ...]` line; if `totalLength` is not a number, omit `total`'s numeric claim by
  skipping the key rather than inventing a value, and keep the `truncated` role on the block).
- `errorCode`: `rest.code` (non-empty string) -> `{ code }`.
- `blocks`: the recorded roles.
- `resultType`: unchanged condition.
- Error results that return through `toToolResult(response)` (RPC failure, no envelope) are unchanged and carry no
  `blocks`, so a reader sees `structured: false` and uses the fallback. The runner never decodes those as bodies
  (`isError` throws first).

Compatibility: old app + new runner -> `structured: false` -> current prefix parse (kept verbatim as the fallback).
New app + old runner -> old runner ignores unknown `_meta` keys and parses the identical text. No version handshake.

## Implementation plan

### 1. Shared module

- [x] `src/shared/mcp-result-type.ts`: add the five new key constants, `IAttentionItem`, `ICallAttention`,
  `ICallPending`, `ICallTruncated`, `CallBlockRole`, `ICallMeta`, `readCallMeta` (validated, as above). Keep the
  existing constant and its doc comment.
- [x] `src/main/mcp/types.ts`: `IMcpToolResultMeta` -> all keys optional, typed from the shared types.

### 2. Producers

- [x] `src/renderer/scripting/ai-vision/attention.ts`: `collectAttention` returns `ICallAttention`; add one item per
  section; update `PendingSignal`, both `DIALOG_FALLBACK_TEXT` fallbacks, and `withAttentionAndEvents` typing.
  `formatDialog` / `formatPopup` / `collectLogViewAttention` return `{ text, item }` pairs (a small local type) so text
  and item are built together; the section join and every text string stay byte-identical.
- [x] `src/shared/ai-vision-script-result.ts`: `IPendingScriptResult.attention` gains `readonly items?:
  readonly IAttentionItem[]` (type-only import from `mcp-result-type.ts`).
- [x] `src/main/native-dialog-tracker.ts`: `getNativeDialogAttention` returns `ICallAttention` with the `native` item.
- [x] `src/main/mcp/tools/call-result-meta.ts` (new): `mergeAttention`, `fillWindowIndex(attention, windowIndex)`,
  `buildCallMeta(...)`.
- [x] `src/main/mcp/tools/call-tools.ts`: local `ICallEnvelope.attention?: ICallAttention`; use `mergeAttention` and
  `fillWindowIndex` (before `prefixAttentionPaths`, for both the merged result and the timeout-pending branch); in
  `toCallResult` record block roles through `add(role, block)` and replace the inline `_meta` spread with
  `buildCallMeta`. Do not change any `text:` string. The net line count of `call-tools.ts` must not grow (guardrail 3):
  the removed inline merge and `_meta` spread offset the `add` calls.

### 3. Runner reads structure first

- [x] `src/test-host/client.ts`:
  - `import { readCallMeta } from "../shared/mcp-result-type.js"` (replaces the single-constant import).
  - `decode` begins with `const meta = readCallMeta(result._meta);` After the `isError` and empty-content checks:
    `if (meta.structured) return this.decodeStructured(...)`; otherwise run the existing code unchanged as
    `decodeLegacyProse` (move, do not edit) with a one-line comment: older apps (`--attach` to an older install).
  - `decodeStructured(blocks, meta, ...)` (exact branches that change):
    - pending: `meta.pending?.kind === "dialog"` + `allowDialog` + roles contain nothing but `pending`, `attention`,
      `events` -> classify attention (below) and `return { pending: true }`. Any other `meta.pending` (`"script"`, or
      `"dialog"` without `allowDialog`, or extra roles) -> the existing `is still pending. Raw reply: ...` error.
      Replaces: the `Pending:` prefix scan and the exact-sentence comparison.
    - attention: `meta.attention.length > 0` -> `classifyAttentionItems(...)`; `outside` -> `EnvironmentStopError`;
      not `allowDialog` -> throw `UnexpectedAttentionError` (below) with the same message as today. Replaces the
      `startsWithText(..., "Attention:")` checks in both places.
    - body: the first block whose role is `body`; none -> the existing "returned no valid text body" error. Replaces
      the positional `index++` walk and the `--- events ---` / tip / warning / hint prefix skipping. Unknown role (not in
      `CallBlockRole`, rejected by `readCallMeta`) cannot reach here; a role set containing `image` / `marker` / `error`
      alongside a decoded text body keeps today's strictness: `error` cannot occur (`isError` threw), `marker` implies
      script pending (handled above), `image` is returned only by `image()`, so a `body`+`image` reply keeps the
      existing "unexpected supplementary content" error.
    - truncation: `meta.truncated !== undefined` replaces `startsWithText(..., "[truncated:")`; the two follow-up
      rules (the storageState `maxLength` rule; no `maxLength` supplied) stay as written. US-2326 lands before this
      task and has already replaced `sensitiveMemberKind` / `sensitiveSummary` in `client.ts` with the shared
      `sensitiveKindOfPath` / `summarizeSensitive` from `src/shared/ai-vision-call-policy.ts`. The implementer moves
      whatever `decode` contains at implementation time into `decodeLegacyProse` verbatim, and `decodeStructured`
      calls the same shared classifier the legacy branch uses (same for `safeReply` and `serverError`).
    - result type: `meta.resultType` replaces `result._meta?.[PERSEPHONE_CALL_RESULT_TYPE_META_KEY]`.
  - `serverError`: `const code = meta.errorCode ?? /^Error \[([^\]\s]+)\]: /m.exec(text)?.[1];` (structured first,
    regex stays for older apps).
- [x] `src/test-host/attention-policy.ts`:
  - `classifyAttentionItems(items, routedTarget, testWindowIndex)`: same decision table as `classifyAttention`
    (windows = items' `windowIndex` plus the routed index; `outside` / `inside` / `unknown`), with `kind: "menu"` ->
    popup-menu cause, `title` -> `A dialog is open in the test window: <title>`. Share the three cause strings and the
    window-set decision with the text version through one internal function so the table exists once
    (guardrail 8); `classifyAttention(text, ...)` becomes "parse the text into `{ windowIndexes, kind, title }`, call
    the shared decision" and stays as the legacy fallback.
  - Add `export class UnexpectedAttentionError extends Error { readonly code = "UNEXPECTED_ATTENTION"; constructor(
    message: string, readonly origin: "inside" | "unknown") }`.
- [x] `src/test-host/client.ts` legacy branch: throw `UnexpectedAttentionError` instead of the bare `Error` (message
  string unchanged) so E4 needs no text match for either branch.

### 4. Error classification replaced

- [x] **E4** `browser-helpers.ts` `readWithAttentionRetry`: `!message.includes("attention") && !(error instanceof
  EnvironmentStopError)` -> `!(error instanceof UnexpectedAttentionError) && !(error instanceof EnvironmentStopError)`;
  `errMessage(lastError).includes("in the test window")` -> `lastError instanceof UnexpectedAttentionError &&
  lastError.origin === "inside"`. Behavior identical, no text involved.
- [x] **E3** `sweepRendererDialogs`: add a read-only `count` member to `DialogsNode`
  (`src/renderer/scripting/ai-vision/dialogs/index.ts`: getter `dialogsState.get().length`, row in `MEMBERS`, summary
  per `doc/standards/ai-vision-descriptors.md`) and to `MenusNode` (`menus/index.ts`: `1` when
  `getVisibleAppPopupMenu()`, else `0`; row in `MENUS_MEMBERS`). The sweep reads `menus.count` / `dialogs.count`
  first and indexes `[0]` only when it is above zero, so an empty list is never an error. If the `count` read itself
  throws (an older app has no such member), fall back to the old indexed read with the shared predicate below. Agent
  visible effect: one extra member line in `dialogs.$help` / `menus.$help`; no call result text changes (note for
  US-2328: the describe-table check must accept the new rows).
- [x] **E1** `test-window.ts` `assertIdentity`: read `windows.count` first and stop when `identity.index >=
  count`; otherwise read `windows[i].windowId` as today. Before relying on it, verify in `src/main/open-windows.ts`
  that `index` equals the position in `allWindowData()` and closed windows stay in the list (the `WindowsNode.count`
  summary says "open and closed"); if not guaranteed, keep the fallback predicate as the primary check and drop the
  count read. A failed count read falls back to the predicate.
- [x] Fallback predicate (single owner, guardrail 8): `export function isNoItemError(error: unknown): boolean` in
  `src/test-host/client.ts` (next to `serverError`), matching `/^No item .* in "[^"]*"\./m` on the error text and the
  legacy `Cannot read properties of undefined (reading 'title')`. E1 and E3 fallbacks use it; the `"does not exist"`
  match is dropped (it belongs to `WindowNode.open()`, which this path never calls; the identity stop already covers a
  closed window through `windowId` being `undefined`).
- [x] **E2** private page: two parts.
  - Thrown sites become coded: `BrowserClock.ts`, `BrowserStorageFacade.ts`, `BrowserTestPowerAdoption.ts`:
    `throw codedError("private-page", privateBrowserRefusal(state))` (import from `src/shared/coded-error`). Agent
    visible change: the error line reads `Error [private-page]: This browser page is in ...` (` [private-page]` is added
    by `toCallResult`; the message text itself is unchanged). The runner reads `error.code === "private-page"` through
    `meta.errorCode`. Record it in the epic/commit notes since it changes an agent-visible line.
  - The call E2 actually hits (`pages[id].editor.popups`) goes through `restricted()`, which cannot carry a code. Avoid
    the text match by not making the call: `pages.all` rows already carry `isIncognito`, `isTor`, `openedByAgent`
    (`PageWrapper.aiSummary`) and `readSnapshot` has just read them. Extend `pageList` / `BrowserPage` in
    `browser-helpers.ts` to keep those three flags and skip the popups read for a page the agent may not access, using
    the owner's predicate, not a copy (guardrail 8). `agentMayAccessBrowserPage` depends only on `isIncognito`,
    `isTor` and `openedByAgent`; `PageWrapper.aiSummary` writes exactly those for browser pages (`isIncognito` and
    `isTor` always as booleans, `openedByAgent` only when true), so a `pages.all` row is a valid input. Move only
    `IBrowserAccessFlags`, `isPrivateBrowserSession` and `agentMayAccessBrowserPage` to
    `src/shared/browser-agent-access.ts`; `agent-access.ts` stays the owner for renderer callers and re-exports them.
    `privateBrowserRefusal`, `BROWSER_TEST_POWER_REFUSAL`, `agentMayUseBrowserTestPower` and `testPowerAdopted` stay in
    `agent-access.ts` (epic 2.3 / BRW-5 owns them). The log line for the skipped page keeps
    today's `inaccessible: true` shape. If `pages.all` rows turn out not to carry the flags when verified live (see
    Verification), keep the text match as a fallback inside a named helper `isPrivatePageError(error)` that checks
    `code === "private-page"` first and the old sentence second.
- [x] Backlog line (`doc/tasks/backlog.md`, under the existing format): "ai-vision resolver: give `No item ... in ...` a
  `no-item` code so the test runner can drop `isNoItemError`'s text match (needs an ai-vision release; Persephone
  keeps the single text predicate until then). Also `restricted()` text cannot carry a code."
- [x] Second backlog line (`doc/tasks/backlog.md`): "`integration-test/lib/client.mjs` keeps its own prose decoder
  (`Pending:` / `Attention:` / `--- events ---` prefixes); it should read the `call` result `_meta`
  (`persephone/blocks`, via the shared reader's key names) like `src/test-host/client.ts`."

### 5. Options object for `McpClient.call` / `callText`

Signature after: `call(path?, args?, options: ClientCallOptions = {})` and `callText(path?, args?, options)` with

```ts
export interface ClientCallOptions extends CallOptions { testWindowIndex?: number }   // timeout, maxLength, dialog, allowNavigation
```

`CallOptions` already exists in `app-proxy.ts` and is what `ctx.call` accepts, so the new options type is a one-field
extension, not a new concept. `set(path, value, timeout, testWindowIndex)` takes the same `testWindowIndex`; convert it
to `(path, value, options?: { timeout?: number; testWindowIndex?: number })` in the same change (same readability
problem, one call site: `TestWindowOwner.set`). `TestWindowOwner.call` / `callText` become `(client, apiPath?, args?,
options: CallOptions = {})` and add `testWindowIndex: this.index` internally (`rawCall` on the owner already takes an
options object).

Call sites (counted with `grep -n "\.\(call\|callText\|set\)(" src/test-host`; only calls passing a third or later
positional argument need edits, calls with just `(path)` or `(path, args)` are source compatible):

| File | Site | Change |
|------|------|--------|
| `client.ts` | definitions of `call`, `callText`, `set` | new signatures; build `rawCall` options from `options` |
| `test-window.ts` | `call`, `callText` (2), `set` (1) | pass options through |
| `context-operations.ts` | `testWindow.call(...)` in `call`, `testWindow.callText(...)` in `callText`, `active.call(...)` in `rootCall` | `{ timeout: options.timeout ?? timeouts.request, maxLength: options.maxLength, dialog: options.dialog, allowNavigation: options.allowNavigation }`; `testWindow.set` -> `{ timeout }` |
| `browser-helpers.ts` | `adoptPage` (`..., requestTimeout, undefined, true`), `boundedCall` (`..., timeout, undefined, dialog`) | `{ timeout: requestTimeout, dialog: true }`, `{ timeout, dialog }` |
| `failure-bundle.ts` | `testWindow.call(client, path, args, timeout, UNBOUNDED_CALL_MAX_LENGTH)` | `{ timeout, maxLength: UNBOUNDED_CALL_MAX_LENGTH }` |
| `launcher.ts` | `this.client.call("window.close", [], Math.min(...))` | `{ timeout: Math.min(...) }` |
| `browser-helpers.ts` | `context.call(path, args, { timeout })` (already options) | none |

That is 8 call sites in 5 files plus the 3 definitions (about 12 mechanical edits). The change is a mechanical
signature move; no behavior change. `decode` keeps its own positional private signature: pass an options-like object
(`{ path, args, maxLength, allowDialog, textOnly, testWindowIndex }`) to remove its seven positionals too, since it is
private and edited anyway.

### 6. Docs

- [x] `doc/architecture/key-files.md`: update the rows for `call-tools.ts` (line "MCP `call` routing and result
  formatting"; mention structured `_meta`), `attention-policy.ts` (structured and text classification,
  `UnexpectedAttentionError`), and add rows for `src/shared/mcp-result-type.ts` (keys, wire types, `readCallMeta`) and
  `src/main/mcp/tools/call-result-meta.ts`. Verified: no `doc/` file other than epics, reviews and key-files mentions
  `resultType`, `_meta`, `Pending:` or the runner client.
- [x] `doc/standards/integration-tests.md` (line 5 area, "product runner"): one sentence that the runner reads the
  `call` result's `_meta` (`persephone/blocks`, pending, attention, truncated) and falls back to the prose parse only
  for apps that do not send it. The error-code paragraph (`Error [<code>]`) gains `private-page`.
- [x] `doc/architecture/capabilities.md:311` (coded error rendering): no change needed; not about `_meta`.
- [x] `doc/architecture/browser-editor.md` near the agent-access section: list `private-page` as the code of the
  refusal and the new shared predicate location (grep `privateBrowserRefusal` in that file during implementation).
- Agent guides (`assets/guides/agents/`, `doc/standards/ai-vision-descriptors.md`): verified by grep, none mention
  `_meta`, `persephone/` keys or the block order; `_meta` is MCP-client level and agents see only `content`. Guides
  that describe pending/attention behavior (`browser.md`, `events.md`, `scripting/index.md`, and others) describe
  prose that does not change. Do not mention `_meta` in guides. The one agent-visible change is the ` [private-page]`
  suffix on the private-page error line and the new `count` rows on `dialogs` / `menus`; check
  `assets/guides/agents/browser.md` for a quoted refusal line and `dialogs`/`menus` help excerpts, and update only
  verbatim quotes. `npm run guides:check` if a guide is touched.
- No `BOARD_BRIDGE_VERSION` bump: no `window.persephone` change (guardrail 6).

## Concerns / Open questions (resolved)

1. **Add `persephone/blocks` beyond the epic's three keys?** Yes (recommended): it is what lets the runner stop
   skipping tip/warning/hint/events prefixes. Same MCP field, additive.
2. **Behavior change for prefix-less attention.** The fallback and inline Log View sections never started with
   `Attention:`, so today the runner misreads them. With structure they are recognised as attention (kind `dialog`,
   no title). Result: such a reply now fails with `returned unexpected attention` (or passes when `dialog: true`)
   instead of "unexpected supplementary content" or a corrupted body. This is the intended fix; mention it in the
   commit message.
3. **`windowIndex` on renderer items.** Filled by main from the routed target. When main cannot resolve the target
   window (`targetWindowIndex` undefined) the item stays without `windowIndex` and the runner's no-identity branch
   (`inside` when scoped to the test window) applies, same as the prose logic.
4. **`truncated.total` for chars.** Taken from `totalLength`; if it is not a number the key is omitted and the
   `truncated` role on the block still tells the runner a truncation happened.
5. **`private-page` code changes an agent-visible line.** Accepted: coded errors render as `Error [code]: ...` by
   design (EPIC-197/199), the message is unchanged, and a code lets agents branch too. The `restricted()` paths stay
   uncoded (the resolver offers no way to attach a code); recorded in the backlog line, not fixed here.
6. **`BROWSER_TEST_POWER_REFUSAL` gets no code.** The runner never matches it; adding one is scope creep.
7. **Second prose decoder.** `integration-test/lib/client.mjs` (used by `npm run test:ui:call` and the wrapper, not by
   the product runner) has its own prefix parse. Left alone: it keeps working because the text is byte-identical, and it
   is outside AUT-7's file list. A follow-up backlog line is recorded by this task (see Implementation plan 4).
8. **Mixed versions.** Covered by `structured: false` fallback; the legacy branch is moved, not edited, so its
   behavior is exactly today's.
10. **`count` rows are an agent-visible addition.** `dialogs.count` and `menus.count` appear in `$help` / member lists.
    Each needs a short summary per `doc/standards/ai-vision-descriptors.md`; proposed text:
    `dialogs`: `{ name: "count", kind: "property", summary: "Number of open dialogs." }`;
    `menus`: `{ name: "count", kind: "property", summary: "1 while an application popup menu is open, else 0." }`.
    No `help` body (it would only repeat the summary). The existing `dialogs` help line "With no dialog open,
    dialogs[0] fails; read dialogs first." may then say "read dialogs.count first"; change it only if the
    descriptor length limits in the standard still hold.
9. **`maxLength` on `_meta`.** `_meta` adds a few hundred bytes per result at most (a handful of small objects); no cap
   needed.

## Verification

No unit tests (project policy).

1. `npm run typecheck`, `npm run lint` (strict-null folders: `src/shared/` and `src/test-host/` must stay clean; import
   zones: `src/shared/mcp-result-type.ts` imports nothing).
2. Observe `_meta` live. The agent's own `mcp__persephone__call` tool does not surface `_meta`. Use a kept-open test
   instance, separate from the user's app (`ui-tests` skill). `npm run test:ui -- --open` is the one for this: it
   resets and starts the instance and leaves it running without running tests (`--open` cannot combine with `--area`,
   `--test`, `--keep-open`, `--rerun-failed`; `--keep-open` is the flag that keeps the instance after a run). Both write
   `integration-test/reports/keep-open.json`. The MCP endpoint is the fixed `MCP_URL = http://127.0.0.1:17865/mcp`
   from `integration-test/lib/config.mjs`. Close it with `npm run test:ui:call -- --close`. Then a throwaway script outside the repo (scratchpad, not committed) that uses
   `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport` against `MCP_URL`
   (`integration-test/lib/config.mjs`) and prints `result._meta` for:
   - `pages.all` (expect `blocks: ["body"]`, `resultType: "json"`);
   - a long read with `maxLength: 100` (expect `truncated` with `unit: "chars"`, then a list read for `"items"`);
   - open a confirmation dialog through `script.execute` (the helper `startDialogScript` in
     `integration-test/tests/helpers/shell-helpers.mjs` shows how), then call `pages.all` (expect `attention` with a
     `dialog` item and `windowIndex: 0`) and `dialogs[0].title` with the dialog pending (expect `pending.kind` for
     the script call: `"script"`, reason `"dialog"`; for a non-script action racing a dialog: `"dialog"`);
   - an unknown member (isError result: no `blocks`) and a coded error such as a private page refusal thrown by
     `BrowserStorageFacade` (expect `errorCode: "private-page"`).
   Alternatively add a `--meta` flag to `integration-test/call.mjs`; not planned (scope).
3. Runner suites that exercise the changed branches (they run the product runner, so they use the new decode):
   `npm run test:ui -- --area shell/dialogs,shell/menus,shell/menu-bar` (pending + attention + `dialog: true`),
   `--area browser/automation/observe` (default dialog policy, popup snapshot and `ctx.usePage`),
   `--area browser/popups` and `--area browser/page-models` (popup snapshot, private/incognito pages, cleanup sweep),
   plus one full `npm run test:ui` after the options-object change (every test goes through `call`). Native OS dialog
   attention (`nativeDialog`) has no suite; verify the native item by hand with a native open/save dialog and
   `windows[0].pageCount` while it is open (expect an `attention` item of kind `native`, `windowIndex` 0).
4. Mixed versions (conditional): only if an older installed build exists on the machine (look in the default
   per-user install folder, `%LOCALAPPDATA%\Programs\persephone\persephone.exe`, or an unpacked earlier release ZIP),
   run `npm run test:ui -- --app "<that persephone.exe>" --area shell/dialogs` and expect the legacy branch to pass the
   same tests. The build must support US-2022 profiles (see the `ui-tests` skill). If none exists, the implementer
   records "mixed-version run not verified" in the task notes and relies on the legacy branch being moved verbatim.
   The reverse case (new app, old runner) is implicit: the text is unchanged.
5. Byte-identity: before/after capture of `content` for the scripted calls above (dialog open, truncation, error,
   script pending) with the same script; diff the `content` arrays; only `_meta` differs, plus the one
   ` [private-page]` suffix.
6. Check the sweep: leave a popup menu open and a dialog open at the end of a test (see `sweepRendererDialogs`
   callers) and confirm cleanup logs show `close-popup-menu` / `dismiss-renderer-dialog` entries and no "No item" lines;
   with no dialog open, the log shows no error line.

## Acceptance criteria

- [x] `call` results on a new app carry `persephone/blocks`, and `pending`, `attention`, `truncated`, `error` where
  they apply, in the shapes above, read through `readCallMeta`; `content` is byte-identical to before (except the
  ` [private-page]` suffix). (Verified 2026-12-10 with a scratch SDK client against a `--open` instance: `pages.all`
  -> `blocks: ["body"]`, `resultType: "json"`; with `maxLength: 1` -> `truncated: { shown: 0, total: 1, unit: "items" }`;
  `dialogs[0].title` -> `isError`, `blocks: ["error"]`. Content text of `dialogs[0].title` / `dialogs.count` unchanged
  over the agent's own MCP tool.)
- [x] `McpClient.decode` uses `_meta` first and the moved legacy parse only when `structured` is false; against an
  older app the suites above pass. (Dev target: `core/mcp`, `browser/automation/observe`, `browser/automation/input`,
  `shell/dialogs`, `shell/menus`, `shell/menu-bar`, `browser/popups`, `browser/page-models`: 97 passed. Mixed
  versions: the new runner against `release/win-unpacked/persephone.exe` built 2026-12-08, before this epic, on
  `shell/dialogs`, `shell/menus`, `browser/popups`: 35 passed.)
- Deviation (implementation): E1 keeps `isNoItemError` as the primary check. A window's `index` is not its position in
  the list (`open-windows.ts` looks windows up by `w.index` and renumbers), so the `windows.count` pre-read was not added.
  E2 uses the `pages.all` flags with the shared predicate; the `isPrivatePageError` fallback was not needed.
- [x] Attention items carry `windowIndex` and kind for renderer dialogs, popup menus, inline Log View dialogs and
  native dialogs; the native merge and the `windows[i].` prefixing keep text identical.
- [x] No `message.includes(...)` / regex match on error text in `test-window.ts` or `browser-helpers.ts` except inside
  the one `isNoItemError` fallback (and `isPrivatePageError` if the `pages.all` flags are unavailable).
- [x] `McpClient.call` / `callText` / `set` and `TestWindowOwner.call` / `callText` take an options object; every call
  site updated.
- [x] `ai-vision` package untouched; backlog line recorded; docs updated as listed; typecheck, lint and the listed
  suites pass.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/mcp-result-type.ts` | New key constants, wire types, `readCallMeta` |
| `src/shared/browser-agent-access.ts` (new) | Pure predicates moved from `agent-access.ts` |
| `src/shared/ai-vision-script-result.ts` | `attention.items?` on `IPendingScriptResult` |
| `src/main/mcp/types.ts` | `IMcpToolResultMeta` optional keys |
| `src/main/mcp/tools/call-result-meta.ts` (new) | `mergeAttention`, `fillWindowIndex`, `buildCallMeta` |
| `src/main/mcp/tools/call-tools.ts` | Role-recording `add`, `_meta` via `buildCallMeta`, attention merge helpers |
| `src/main/native-dialog-tracker.ts` | `getNativeDialogAttention` returns items |
| `src/renderer/scripting/ai-vision/attention.ts` | `collectAttention` and fallbacks carry items |
| `src/renderer/scripting/ai-vision/dialogs/index.ts`, `menus/index.ts` | `count` member |
| `src/renderer/editors/browser/agent-access.ts` | Re-export shared predicates |
| `src/renderer/editors/browser/BrowserClock.ts`, `BrowserStorageFacade.ts`, `BrowserTestPowerAdoption.ts` | `codedError("private-page", ...)` |
| `src/test-host/client.ts` | `decodeStructured`, legacy parse moved, options-object signatures, `isNoItemError`, `errorCode` |
| `src/test-host/attention-policy.ts` | `classifyAttentionItems`, shared decision, `UnexpectedAttentionError` |
| `src/test-host/test-window.ts` | Options-object forwarding; `assertIdentity` count-first |
| `src/test-host/browser-helpers.ts` | E2/E3/E4 replacements; options-object calls; `BrowserPage` flags |
| `src/test-host/context-operations.ts`, `failure-bundle.ts`, `launcher.ts` | Options-object call sites |
| `doc/architecture/key-files.md`, `doc/standards/integration-tests.md`, `doc/architecture/browser-editor.md` | Doc updates |
| `doc/tasks/backlog.md` | ai-vision `no-item` code line; `integration-test/lib/client.mjs` prose-decoder line |

## Files that need NO changes

- `node_modules/ai-vision/**` (package stays; `ICallResult.attention` is widened structurally only).
- `src/renderer/api/mcp/call-command.ts`, `src/main/mcp/renderer-call.ts`, `callRendererForMcp` (forward the JSON as
  is; `items` ride along).
- `src/renderer/scripting/ai-vision/root.ts` (the script marker carries `attention` already; only the type widens in
  the shared file) and `call.ts` (no change; `_tipObservations` precedent).
- `src/main/mcp/ai-vision/main-root.ts`, `src/main/mcp/agent-tips.ts`, `src/main/mcp/tool-results.ts`.
- `src/shared/coded-error.ts` (used as is), `src/main/mcp/tools/params.ts`.
- `src/test-host/app-proxy.ts`, `poll*.ts`, `runner.ts`, `test-attempt.ts`, `file-hook-run.ts`, `test-file-run.ts`
  (use `EnvironmentStopError` only; they do not call `McpClient.call` with positional options).
- `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`, `PageWrapper.ts`, `BrowserPageRemote.ts`,
  `BoardEditorFacade.ts` (the `restricted()` paths stay uncoded).
- `integration-test/lib/client.mjs`, `integration-test/call.mjs` (separate JS client; text is unchanged).
- `assets/guides/**` (no `_meta` mentions; revisit only for a verbatim quote of the private-page line).
- US-2325 / US-2326 owned files: `src/shared/ai-vision-call-policy.ts`, `call-tools.ts` timeout selection, request
  log, `storage-state-redaction.ts`.
