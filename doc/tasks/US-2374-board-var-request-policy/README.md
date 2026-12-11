# US-2374: Board env-var request policy table and one request parser

**Epic:** [EPIC-243](../../epics/EPIC-243.md) · **Finding:** BRT-7 ([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) ·
**Roadmap:** item 3.1 of the [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (guardrails 8 "a rule used
twice gets a name" and 10 "facts live on the descriptor" apply) · **Runs:** fourth in the epic, after US-2373, before US-2375. It
touches files none of US-2371..2373 and US-2375 touch.

## Goal

`ServiceBoardSettingsAdapter.requestRenderer` reads a per-method policy table instead of comparing the method name to
`"serviceBoardVar"`, and the board-var `(operation, args)` shape is validated by one `parseBoardVarRequest` in
`src/shared/board/` that the adapter and the renderer's `board-service-vars.ts` both use. No behaviour changes.

## Background

### Current state (verified in code, 2026-12-11)

**The helper.** `src/main/module-service/board-settings-adapter.ts`, `private requestRenderer<M extends SettingsMethod>(...)`
computes `const noDeadline = method === "serviceBoardVar"` and uses it in five places:

| # | Where in `requestRenderer` | `noDeadline` true (var) | `noDeadline` false (the other three) |
|---|----------------------------|-------------------------|--------------------------------------|
| 1 | `deadlineAt` | `Number.POSITIVE_INFINITY` | `Date.now() + SERVICE_REQUEST_DEADLINE_MS` (computed once, before the renderer is selected) |
| 2 | startup fail-fast, before `getRenderer` | if `!context.isRendererReady()` throw `ServiceError("window-unavailable", "Persephone is still starting; try again in a moment.")` | no check |
| 3 | no renderer / destroyed renderer | `ServiceError("window-unavailable", "No renderer window is available.")` | `ServiceError("service-exited", "No renderer window is available.")` |
| 4 | `onWebContentsGone` abort reason | `ServiceError("window-unavailable", "The renderer became unavailable.")` | `ServiceError("service-exited", "The renderer became unavailable.")` |
| 5 | timeout passed to `requestRenderer(...)` | `RENDERER_REQUEST_NO_TIMEOUT` (0) | `remainingMs` |

Unchanged, method-independent behaviour in the same helper: abort-controller registration per record (`settle`), the
`record.current !== process` checks (`service-exited`), the `remainingMs <= 0` check (`service-timeout`; never true when the
deadline is infinite), `toServiceError` mapping, `finally` cleanup.

**Every method that goes through the helper** (grep `requestRenderer(` and `sendToWebContents(` in the adapter):

| Method | Caller | Renderer chosen by |
|--------|--------|--------------------|
| `serviceSettingsGet` | `handleRequest`, `board-settings-get` | `context.selectRenderer(undefined, signal)` (default `getRenderer`) |
| `serviceBoardVar` | `handleRequest`, `board-vars-request` | same default |
| `serviceSettingsSubscribe` | `install()` through `sendToWebContents` | the already selected `renderer`, passed as `() => webContents` |
| `serviceSettingsUnsubscribe` | `handleRequest` (unsubscribe branch) through `sendToWebContents` | the subscription's `webContents` |

`remove()` also calls the module-level `requestRenderer` directly for `serviceSettingsUnsubscribe` with
`SERVICE_REQUEST_DEADLINE_MS`; it does not use the helper and is not touched. `sendToWebContents` throws
`ServiceError("service-exited", "The renderer is unavailable.")` itself when its `webContents` is missing or destroyed; that is
before the helper and not policy-driven, so it stays.

So today exactly one method (`serviceBoardVar`) has the "var" policy and three share the "settings" policy. The row-2 fail-fast
applies only to the var method; settings get/subscribe/unsubscribe keep waiting inside the 30 s deadline.

**Argument validation, three places, three strictnesses.**

1. `board-settings-adapter.ts`, `handleRequest`, `message.kind === "board-vars-request"`: operation must be one of
   `get|set|delete|keys` (else `ServiceError("service-error", "Malformed board environment variables request.")`), then one
   compound boolean: `args` must be an array of exact length (`set` 3, `keys` 1, `get`/`delete` 2); `args[0]` a string unless
   `keys`; `set` `args[1]` a string; the final slot (`set` index 2, `get`/`delete` index 1, `keys` index 0) a string or
   `undefined`. Same message and code on any failure. This is the strict one.
2. `src/renderer/api/board-service-vars.ts`, `registerBoardServiceVarsRpc`: after `validateBoardServiceRoot`, repeats the
   operation check and `Array.isArray(args)` (both `codedError("invalid-params", "Malformed board environment variables request.")`;
   `toCodedError(..., "service-error", ...)` at the end passes the coded error through). It then has a no-op
   `const method = operation === "keys" ? "keys" : operation;` The only caller of the `serviceBoardVar` RPC is the adapter
   (grep), which has already validated, so this renderer check can never fire for a real request. It is defence in depth for an
   RPC whose params arrive over IPC.
3. `src/renderer/api/board-vars/board-vars-bridge.ts`, `runVarRequest` (used by both paths): `String(args[0] ?? "")`,
   `String(args[1] ?? "")` and casts `args[1] as string | undefined`. The service path always reaches it with parsed args; the
   page path (`SettingsAndVarsBridge.runVar` in `src/renderer/editors/board/frame/settings-and-vars-bridge.ts`, called from
   `board-host-router.ts` for `get|set|list|keys|delete|show`) reaches it with whatever the bridge request handlers pass.

**Shared types already present.** `ServiceBoardVarOperation = "get" | "set" | "delete" | "keys"` in
`src/ipc/module-service-channels.ts:73` (used by the `board-vars-request` message). `RendererRpcMethods.serviceBoardVar` in
`src/ipc/renderer-rpc.ts:51` repeats the same union as a literal, and `boardVarRequest(operation: "get" | "set" | "delete" | "keys", ...)`
in `src/module-service-host/service-api.ts:96` repeats it again. The service-host builds the args as
`[String(name ?? ""), env]`, `[String(name ?? ""), String(value ?? ""), env]`, `[String(name ?? ""), env]`, `[env]`, so the
adapter's parser sees only strings plus a possibly-undefined `env` from an honest host.

**Why the policy is what it is** (comment in the helper, keep it on the table entry): var requests have no deadline because the
first call can open a modal "create storage" or unlock dialog that waits for the user; a starting window answers renderer RPC only
after it has restored its pages, and restoring a board-backed page (ssh:// file, board tree) can need this very service, which
needs its vars. Waiting would deadlock startup (commit `0c50f436`), so the var method fails fast with `window-unavailable` until a
non-board-window renderer is ready (`isRendererReady` in `module-service-supervisor.ts`: an app window with `rendererReady === true`
and no `boardRoot`).

### Reachability from `window.persephone` and the bridge version

Not reachable. The service path is the module-service host API (`api.var.*` inside a board's service process;
`module-service-host/service-api.ts`) -> `board-vars-request` -> adapter -> `serviceBoardVar` RPC. Board pages use the separate
`window.persephone` vars calls (`board-host-router.ts` -> `SettingsAndVarsBridge.runVar`), whose request/response shapes and codes
this task does not touch. **`BOARD_BRIDGE_VERSION` does not bump** (guardrail 6 not triggered: no `window.persephone` change).
The module-service host API is a different, unversioned-by-bridge surface and its observable behaviour is also unchanged.

### Contracts that must stay byte-for-byte

- Service-visible codes and messages: `board-vars-declined` ("Board environment variables storage is not configured." / "...file is
  locked."), `board-vars-unavailable`, `window-unavailable` ("Persephone is still starting; try again in a moment.", "No renderer
  window is available.", "The renderer became unavailable."), `service-exited` (with the same messages for the non-var methods),
  `service-timeout` ("Service request timed out."), `service-error` ("Malformed board environment variables request.").
- The shared decision for requests queued behind a declined prompt (`declineQueuedRequests` in `board-vars-bridge.ts`).
- Timeouts: the three settings methods 30 s (`SERVICE_REQUEST_DEADLINE_MS`) measured from the start of the helper call; the var
  method unbounded.
- Documented behaviour in `assets/guides/agents/boards/services.md` (lines ~74-79): `board-vars-declined` on declined setup or a
  locked file, `board-vars-unavailable` on load/store failures, prompt `window-unavailable` while Persephone is starting, raw-protocol
  services have no API. All remain true; no guide edit needed.
- Eslint and strict checks: `src/shared/**` may import only `src/shared`, `src/ipc` and packages (`sharedBoundary` in
  `eslint.config.mjs`); there is no `src/shared/board`-specific zone besides `mainGitZone` (which forbids `main/git` importing
  shared/board; irrelevant here) and the `editors/base` zone (imports only `board-editor-id` from shared/board; irrelevant).
  `src/shared`, `src/renderer/api`, `src/ipc` and `src/module-service-host` are all in `scripts/typecheck-strict.mjs` (lines 8 and
  13), so the new file and the edited files must pass `strictNullChecks`. `src/main/module-service` is not in the list, but write
  the edit strict-clean anyway.

## Implementation plan

Owner of each rule: the **policy** is owned by the adapter (it is a main-process, module-service concern; one table in
`board-settings-adapter.ts`, read by `requestRenderer`). The **request shape rule** is owned by `src/shared/board/board-var-request.ts`
(used by main and renderer). Reused helpers: `ServiceBoardVarOperation` (ipc), `ServiceError`, `codedError`.

### Step 1 - the parser

- [x] Create `src/shared/board/board-var-request.ts`:

```ts
import type { ServiceBoardVarOperation } from "../../ipc/module-service-channels";

/** A validated board environment-variable request from a module service. The last argument slot is the
 *  optional environment name. */
export type BoardVarRequest =
    | { operation: "get" | "delete"; args: [name: string, env: string | undefined] }
    | { operation: "set"; args: [name: string, value: string, env: string | undefined] }
    | { operation: "keys"; args: [env: string | undefined] };

const isOptionalString = (value: unknown): value is string | undefined => value === undefined || typeof value === "string";

/** Returns the request when `operation` and `args` have exactly the shape the service API sends, otherwise
 *  undefined. Callers choose their own error (adapter: `service-error`, renderer RPC: `invalid-params`). */
export function parseBoardVarRequest(operation: unknown, args: unknown): BoardVarRequest | undefined {
    if (!Array.isArray(args)) return undefined;
    const operationName = operation as ServiceBoardVarOperation;
    switch (operationName) {
        case "get":
        case "delete":
            return args.length === 2 && typeof args[0] === "string" && isOptionalString(args[1])
                ? { operation: operationName, args: [args[0], args[1]] } : undefined;
        case "set":
            return args.length === 3 && typeof args[0] === "string" && typeof args[1] === "string" && isOptionalString(args[2])
                ? { operation: "set", args: [args[0], args[1], args[2]] } : undefined;
        case "keys":
            return args.length === 1 && isOptionalString(args[0]) ? { operation: "keys", args: [args[0]] } : undefined;
        default:
            return undefined;
    }
}
```

Equivalence with the old compound boolean, per operation: `get`/`delete` need length 2, `args[0]` string, `args[1]` string or
undefined; `set` length 3, `args[0]` and `args[1]` strings, `args[2]` string or undefined; `keys` length 1, `args[0]` string or
undefined. Unknown operation or non-array `args` -> undefined (old code threw the same error for both). Use a plain
`switch` over the three-letter literals so the `operation` cast is the only assertion (give it the one-line reason "narrowing an
untrusted value; the default branch handles anything else"). If the cast reads badly, replace with
`if (operation === "get" || operation === "delete") {...}` chains; pick whichever lints clean.

### Step 2 - adapter uses the parser

- [x] In `board-settings-adapter.ts`, `handleRequest`, replace the operation check, the `expected` count and the compound boolean:

Before:
```ts
const { operation, args } = message;
if (operation !== "get" && operation !== "set" && operation !== "delete" && operation !== "keys") {
    throw new ServiceError("service-error", "Malformed board environment variables request.");
}
const expected = operation === "set" ? 3 : operation === "keys" ? 1 : 2;
if (!Array.isArray(args) || args.length !== expected || ... ) {
    throw new ServiceError("service-error", "Malformed board environment variables request.");
}
const result = await this.requestRenderer(record, process, "serviceBoardVar", {
    boardRoot: record.boardRoot, operation, args,
});
```
After:
```ts
const request = parseBoardVarRequest(message.operation, message.args);
if (!request) throw new ServiceError("service-error", "Malformed board environment variables request.");
const result = await this.requestRenderer(record, process, "serviceBoardVar", {
    boardRoot: record.boardRoot, operation: request.operation, args: request.args,
});
```
Add `import { parseBoardVarRequest } from "../../shared/board/board-var-request";`. (`params.args` is `unknown[]`; a tuple is
assignable.)

### Step 3 - renderer RPC uses the parser

- [x] In `src/renderer/api/board-service-vars.ts`:

Before:
```ts
const root = await validateBoardServiceRoot(boardRoot);
if (operation !== "get" && operation !== "set" && operation !== "delete" && operation !== "keys") {
    throw codedError("invalid-params", "Malformed board environment variables request.");
}
if (!Array.isArray(args)) throw codedError("invalid-params", "Malformed board environment variables request.");
signal.throwIfAborted();
const namespace = await resolveBoardNamespace(root);
signal.throwIfAborted();
const method = operation === "keys" ? "keys" : operation;
const reply = await resolveBoardVarRequest(namespace, method, args, signal);
```
After:
```ts
const root = await validateBoardServiceRoot(boardRoot);
const request = parseBoardVarRequest(operation, args);
if (!request) throw codedError("invalid-params", "Malformed board environment variables request.");
signal.throwIfAborted();
const namespace = await resolveBoardNamespace(root);
signal.throwIfAborted();
const reply = await resolveBoardVarRequest(namespace, request.operation, request.args, signal);
```
This makes the renderer check as strict as the adapter's; safe because the adapter is the only caller and enforces the same rule
before sending (verified: grep `serviceBoardVar` shows only the adapter and the registration). Keep `invalid-params` (the final
`toCodedError(..., "service-error")` keeps the code, and the adapter's `toServiceError` maps `invalid-params` to `service-error`
with the same message).

### Step 4 - one name for the operation union

- [x] `src/ipc/renderer-rpc.ts:51`: `serviceBoardVar: { params: { boardRoot: string; operation: ServiceBoardVarOperation; args: unknown[] }; ... }`
  (import the type from `./module-service-channels`; check it does not create an import cycle - both are `src/ipc` type files).
- [x] `src/module-service-host/service-api.ts:96`: `boardVarRequest(operation: ServiceBoardVarOperation, args: unknown[])`.
  (Type-only import of the same ipc type, already used in this file for `ServiceMainMessage`.)

### Step 5 - the policy table

- [x] In `board-settings-adapter.ts`, next to `SettingsMethod`:

```ts
interface RendererRequestPolicy {
    /** Time allowed for the whole request (renderer selection plus the call), or "none" when a user prompt can be open. */
    deadlineMs: number | "none";
    /** Fail fast while no app window has finished starting, instead of waiting for one. */
    requireReadyWindow: boolean;
    /** Code reported when the renderer is missing or goes away mid-request. */
    unavailableCode: "service-exited" | "window-unavailable";
}

/** Var requests may wait on a modal storage prompt, so they have no deadline. A starting window answers renderer RPC only after
 *  it restored its pages, and restoring a board-backed page can need this very service (and its vars): waiting would deadlock
 *  startup, so they fail fast with `window-unavailable` instead (commit 0c50f436). */
const SETTINGS_POLICY: RendererRequestPolicy = { deadlineMs: SERVICE_REQUEST_DEADLINE_MS, requireReadyWindow: false, unavailableCode: "service-exited" };
const RENDERER_REQUEST_POLICY: Record<SettingsMethod, RendererRequestPolicy> = {
    serviceSettingsGet: SETTINGS_POLICY,
    serviceSettingsSubscribe: SETTINGS_POLICY,
    serviceSettingsUnsubscribe: SETTINGS_POLICY,
    serviceBoardVar: { deadlineMs: "none", requireReadyWindow: true, unavailableCode: "window-unavailable" },
};
```
  (`Record<SettingsMethod, ...>` makes TypeScript force a policy decision for any method added to `SettingsMethod`: that is the
  guardrail-10 point.)

- [x] Rewrite the helper to read it. Before -> after (only the changed lines):

```ts
// before
const noDeadline = method === "serviceBoardVar";
const deadlineAt = noDeadline ? Number.POSITIVE_INFINITY : Date.now() + SERVICE_REQUEST_DEADLINE_MS;
...
if (noDeadline && !this.context.isRendererReady()) {
    throw new ServiceError("window-unavailable", "Persephone is still starting; try again in a moment.");
}
...
throw new ServiceError(noDeadline ? "window-unavailable" : "service-exited", "No renderer window is available.");
...
() => abort.abort(new ServiceError(noDeadline ? "window-unavailable" : "service-exited", "The renderer became unavailable."))
...
requestRenderer(method, params, { webContents: renderer }, noDeadline ? RENDERER_REQUEST_NO_TIMEOUT : remainingMs, abort.signal)

// after
const policy = RENDERER_REQUEST_POLICY[method];
const deadlineAt = policy.deadlineMs === "none" ? Number.POSITIVE_INFINITY : Date.now() + policy.deadlineMs;
...
if (policy.requireReadyWindow && !this.context.isRendererReady()) {
    throw new ServiceError("window-unavailable", "Persephone is still starting; try again in a moment.");
}
...
throw new ServiceError(policy.unavailableCode, "No renderer window is available.");
...
() => abort.abort(new ServiceError(policy.unavailableCode, "The renderer became unavailable."))
...
requestRenderer(method, params, { webContents: renderer }, policy.deadlineMs === "none" ? RENDERER_REQUEST_NO_TIMEOUT : remainingMs, abort.signal)
```
  Keep the existing explanatory comment block above the fail-fast but reword the first sentence to "A policy that requires a ready
  window fails fast here"; the long reasoning moves onto the table (above) so it is not duplicated. The "window-unavailable"
  literal on the fail-fast line stays literal (it is the startup code, not the generic `unavailableCode`; with the shipped
  table both are `window-unavailable`).

### Step 6 - verify the table reproduces today's behaviour

Per method (the only axis that differed was `noDeadline`):

| Method | deadlineAt | fail-fast | missing-renderer code | gone-mid-request code | timeout arg |
|--------|-----------|-----------|----------------------|-----------------------|-------------|
| `serviceSettingsGet` | now + 30 s | no | `service-exited` | `service-exited` | `remainingMs` |
| `serviceSettingsSubscribe` | now + 30 s | no | `service-exited` | `service-exited` | `remainingMs` |
| `serviceSettingsUnsubscribe` | now + 30 s | no | `service-exited` | `service-exited` | `remainingMs` |
| `serviceBoardVar` | infinite | yes | `window-unavailable` | `window-unavailable` | `RENDERER_REQUEST_NO_TIMEOUT` |

Each row follows from the table in Step 5 and equals the "noDeadline false/true" columns in Background. Re-read the final diff
against this table before finishing.

### Step 7 - docs

- [ ] `/document` (completion, not part of this task's implementation): add `src/shared/board/board-var-request.ts` to
  `doc/architecture/key-files.md` and mention the policy table where the module-service adapter is described (search key-files /
  `doc/architecture/` for `board-settings-adapter`). No `/userdoc` change: guide text stays true. No translations (no UI text).

## Concerns / Open questions

1. **Page path stays on its own coercion (decided, not open).** `parseBoardVarRequest` is **not** used by `SettingsAndVarsBridge.runVar`
   / `runVarRequest`. Reasons: (a) the page path has two more methods (`list`, `show`) with different arities (`show` takes no
   args; `list`/`keys` take the env); (b) it deliberately coerces `name`/`value` with `String(x ?? "")`, so a board that today sends a
   number or `null` as a variable name gets `"5"` / `""` rather than an error - a strict parser would turn that into a rejection
   visible to boards, which changes board-visible behaviour (and the bridge contract, which would then need a
   `BOARD_BRIDGE_VERSION` bump). The coercion stays in `runVarRequest`, which is correct for both paths (the service path now hands
   it already-valid strings). A later task may validate bridge params at the frame protocol boundary if boards are known to send
   only strings; not here.
2. **Backlog entry text (for the epic owner to record; do not fix here).** "Board env vars are renderer-owned state that main
   depends on. The store (`src/renderer/api/board-vars/BoardEnvStore.ts`, decrypt included) lives per renderer window, and a module
   service's `var.*` call goes from main to whichever window `selectRenderer` picks. This ownership split caused the startup
   deadlock fixed in `0c50f436` (a service needs a renderer to answer; the renderer, mid-restore, waits for that service) and it
   will recur with any new 'service asks the renderer' request. The `requireReadyWindow` fail-fast in the adapter's policy table is
   only a guard. A real fix moves the var store (including decryption and the 'create storage' / unlock prompts, which need a
   window) to a main-process owner with a single shared state across windows; plan separately (size L)."
3. **Behaviour that this task does not change but the next reader may trip over:** `serviceSettingsGet` etc. choose a renderer the
   same way as the var method (any open window, first one found), so a settings request during startup still waits up to 30 s, not
   fail-fast. That asymmetry is today's behaviour and is now visible as `requireReadyWindow: false` on those rows.
4. The `service-api.ts` host side passes `{ noDeadline: true }` for var requests (a separate per-request option of the host's own
   request client, in another process). It is the host's mirror of `deadlineMs: "none"`; not unified here (it would need a shared
   contract between processes and is outside BRT-7's scope). No change.
5. Guardrail 1 (no new protocol code): the table and parser add no correlator, ack window or error envelope.

## Files that need NO change

- `src/renderer/api/board-vars/board-vars-bridge.ts` (page-path coercion stays; `declineQueuedRequests` behaviour untouched),
  `src/renderer/api/board-vars/BoardEnvStore.ts`, `src/renderer/api/board-vars/index.ts`
- `src/renderer/editors/board/frame/settings-and-vars-bridge.ts`, `board-host-router.ts` (page path)
- `src/main/module-service-supervisor.ts` (`selectBoardSettingsRenderer`, `isRendererReady`), `src/main/module-service/process.ts`,
  `src/main/renderer-rpc.ts` (`RENDERER_REQUEST_NO_TIMEOUT`), `src/ipc/module-service-channels.ts` (already has
  `ServiceBoardVarOperation`)
- `src/module-service-host/service-api.ts` argument building (`String(name ?? "")` etc.) and the `noDeadline` host option
  (only the one parameter type in Step 4 changes)
- `src/renderer/api/board-service-validation.ts`, `board-namespace.ts`, `renderer-rpc-bootstrap.ts`
- Any `window.persephone` / board bridge file; `BOARD_BRIDGE_VERSION` (no bump)
- `assets/guides/` (documented behaviour unchanged), `assets/languages/` (no UI text), `eslint.config.mjs`,
  `scripts/typecheck-strict.mjs` (all touched folders already strict or pass; no new zone)
- All files in `src/main/board-host/`, browser-session and board-id code (US-2371..2373 territory)

## Acceptance criteria

- [ ] `npm run typecheck` and `npm run lint` pass (the new shared file is under a strict folder; `Record<SettingsMethod, ...>`
  compiles; no new import-zone errors).
- [ ] `grep -n "noDeadline" src/main/module-service/board-settings-adapter.ts` returns nothing; no `method ===` comparison remains
  in `requestRenderer`.
- [ ] The adapter and `board-service-vars.ts` contain no inline operation/arity checks; both call `parseBoardVarRequest`.
- [ ] Diff re-read against the Step 6 table: all four methods behave as before; error codes and messages unchanged.
- [ ] Live/UI (run with the existing integration suite; the user or the owner runs it, Codex cannot start Persephone):
  `integration-test/tests/boards/trees/bridge-and-ownership.test.mjs`, test "trusted tree service reads and updates only its own
  environment namespace without its board page" (a module-service tree board reads, sets, deletes and keys vars through
  `api.var.*`; fixture `integration-test/fixtures/boards/trees/tree-board/scripts/service.mjs`) still passes, and test "service
  environment variable request reports creation dialog decline" (the service call rejects with `board-vars-declined` after the
  user cancels the create-storage dialog; fixture line ~210 checks `error?.code === "board-vars-declined"`) still passes. Page-path
  var tests in `integration-test/tests/boards/bridge/bridge.test.mjs` and `bridge-state.test.mjs` need not run (unchanged code), but
  run them if the owner wants a wider sweep.
- [ ] The startup fail-fast (`window-unavailable` while no app window is ready) has no automated test; verify by reading
  the table/ternary equivalence (Step 6) only. Do not try to reproduce it live.
- [ ] Backlog entry from Concerns item 2 recorded by the epic owner.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/board/board-var-request.ts` | New: `BoardVarRequest`, `parseBoardVarRequest` |
| `src/main/module-service/board-settings-adapter.ts` | Add `RendererRequestPolicy` + `RENDERER_REQUEST_POLICY`; `requestRenderer` reads the policy; var branch of `handleRequest` uses `parseBoardVarRequest`; import |
| `src/renderer/api/board-service-vars.ts` | Use `parseBoardVarRequest`; drop the duplicate operation check and the no-op `method` variable; import |
| `src/ipc/renderer-rpc.ts` | `serviceBoardVar.params.operation: ServiceBoardVarOperation` (type name reuse) |
| `src/module-service-host/service-api.ts` | `boardVarRequest(operation: ServiceBoardVarOperation, ...)` (type name reuse) |
| `doc/architecture/key-files.md` | `/document` at completion: pointer to the new parser and the policy table |
