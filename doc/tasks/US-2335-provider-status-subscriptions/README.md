# US-2335: Provider status subscriptions extracted; operation handler table in `provider-dispatch.ts`

**Epic:** [EPIC-236: Typed provider wire and one write session](../../epics/EPIC-236.md) (last task; findings **TREE-10**,
[area report 02](../../reviews/refactoring-2026-12/02-tree-providers.md); review §3.4, §3.8, guardrails 3 and 8 in §6 of
[refactoring-review-2026-12.md](../../reviews/refactoring-review-2026-12.md))
**Status:** Planned
**Depends on:** US-2333 (implemented first: `copyProviderStatus` moves to `src/shared/provider-status.ts`; `isUint8Array`
may move to a shared helper). US-2334 changes `ProviderWriteSessions` internals only; the `writeSessions.begin / chunk /
commit / abort / closeLease` call shapes used here do not change.

## Goal

`src/module-service-host/provider-dispatch.ts` ends clearly smaller (499 lines today, about 240 after): status
subscriptions move to a sibling module shaped like `subscribeProviderWatch`, status and watch unsubscribe share one
function, the `executeProviderRequest` `if` chain becomes a handler table type-checked against `ProviderOperation`, and
one `isNamespacedProviderType` serves both dispatchers. Pure refactor: every result, error message, the 250 ms status
throttle, `settingUp` deferral and the `null` clear event stay exactly as they are.

## Background

Read in full for this plan: `provider-dispatch.ts`, `provider-watch-subscriptions.ts`, `tree-provider-dispatch.ts`,
`renderer-lease.ts` (`ProviderSubscription`), `src/shared/provider-operation-policy.ts`.

- `provider-dispatch.ts` is a `createProviderDispatch` closure. Its `executeProviderRequest` is one ~215-line `if` chain:
  (1) tree-folder watch route when `request.treePath !== undefined`; (2) `operation.startsWith("tree")` delegated to
  `dependencies.treeProviders.execute` (no `provider-not-registered` check here; the tree dispatcher has its own);
  (3) `providers.get(type)` or `provider-not-registered`; (4) content operations; (5) the missing-`subscriptionId` guard;
  (6) `statusUnsubscribe`, `statusSubscribe` (~75 inline lines), `watchUnsubscribe`, `watchSubscribe`.
- `provider-watch-subscriptions.ts` already holds `providerWatchKey`, `unsubscribeProviderWatch(lease, key)` and
  `subscribeProviderWatch(lease, key, subscriptionId, isLeaseCurrent, postEvent, register)` (dependencies passed in).
- The inline `statusUnsubscribe` is byte-for-byte `unsubscribeProviderWatch` except the returned `operation`
  (`"statusUnsubscribe"` vs `"watchUnsubscribe"`) and the error text (`status disposer failed.` vs `watch disposer
  failed.`).
- `ProviderSubscription` (`renderer-lease.ts`) already carries the status fields (`timer`, `pending`, `lastSentAt`,
  `settingUp`) and `clear()`. Its `ProviderStatusSnapshot` type is imported from `./provider-dispatch` today (a type-only
  cycle: dispatch imports renderer-lease types).
- The type check is really one rule. `registerProvider`: `typeof type === "string" && type.length > 0 && type.trim() ===
  type && type.includes("/")`. Tree `register`: `typeof type === "string" && type.trim() === type &&
  isNamespacedType(type)` where `isNamespacedType = type.includes("/")`. The empty-string check is implied by
  `includes("/")` (an empty string has no `/`), so the two rules are identical. Both throw
  `"provider-registration-invalid-type"`.
- `src/module-service-host` **is a strict folder** (`scripts/typecheck-strict.mjs`); new files must pass
  `strictNullChecks` (no `!` without a one-line reason).
- Docs mentioning these files: `doc/architecture/key-files.md` lines ~215 and ~218 only (see Follow-ups). No architecture
  doc describes the dispatch structure or status subscriptions.

## Design (owners and reuse; guardrail 4)

| Rule | Owner (after) | Reuses |
|------|---------------|--------|
| Status subscription lifecycle (throttle, `settingUp`, clear) | `src/module-service-host/provider-status-subscriptions.ts` | `ProviderSubscription`, `copyProviderStatus` from `src/shared/provider-status.ts` (US-2333) |
| Unsubscribe (watch and status) | `provider-watch-subscriptions.ts`, one `unsubscribeProviderSubscription` | existing code, now parameterised |
| Operation to handler mapping | `src/module-service-host/provider-operations.ts` (new, one job: execute a validated request) | `PROVIDER_OPERATION_POLICY` keys via `ProviderOperation`; `ProviderWriteSessions`; `treeProviders.execute` |
| "Is this a namespaced provider type" | `isNamespacedProviderType` in `src/module-service-host/validation.ts` (already the shared validator module both dispatchers import `isRecord` from) | |
| Request validation, capability announce, registration, request bookkeeping | stay in `provider-dispatch.ts` | |

No new protocol code: no new messages; `provider-status-event` and `provider-event` posts are the same objects as today.

**Handlers live in a sibling module (`provider-operations.ts`), not in `provider-dispatch.ts`.** Reason: moving the table
inside the same file would only reshuffle ~190 lines; guardrail 3 needs the file to shrink and "a feature that needs a
home gets a new collaborator class with one job". The new module imports nothing from `provider-dispatch.ts` (no cycle):
it becomes the home of `ProviderImplementation`, `ValidatedProviderRequest`, `hasChunkWrite`, `providerFailure`,
`copyBytes` and `validStat`, which `provider-dispatch.ts` imports back.

## Implementation plan

### Step 0. Confirm US-2333 landed
- [x] `src/shared/provider-status.ts` exports `copyProviderStatus`. `ProviderStatusSnapshot` and the ipc
  `ProviderWireStatus` have the same shape: if `copyProviderStatus` returns `ProviderWireStatus`, use that type in
  `provider-status-subscriptions.ts` and `renderer-lease.ts` and delete `ProviderStatusSnapshot`; only if US-2333 kept a
  separate snapshot type, move it to that file (shape unchanged) and import it from there. If US-2333 left
  `isUint8Array` in `provider-dispatch.ts`, export it from `provider-operations.ts` (Step 4) instead of a shared helper;
  if it is in a shared helper, import it from there in both files.
- [x] `renderer-lease.ts`: change `import type { ProviderStatusSnapshot } from "./provider-dispatch"` to
  `from "../shared/provider-status"` (removes the type-only cycle).

### Step 1. `isNamespacedProviderType` in `validation.ts`
Add to `src/module-service-host/validation.ts` (read the file first, keep its style):
```ts
/** Provider and tree-provider types are "namespace/name"; no surrounding whitespace. Empty fails the "/" test. */
export function isNamespacedProviderType(type: unknown): type is string {
    return typeof type === "string" && type.trim() === type && type.includes("/");
}
```
- [x] `provider-dispatch.ts` `registerProvider` before:
  `if (typeof type !== "string" || type.length === 0 || type.trim() !== type || !type.includes("/")) {` after:
  `if (!isNamespacedProviderType(type)) {` (same thrown message).
- [x] `tree-provider-dispatch.ts`: delete local `isNamespacedType`; `register` before
  `if (typeof type !== "string" || type.trim() !== type || !isNamespacedType(type))` after
  `if (!isNamespacedProviderType(type))`; import from `./validation` (already imports `isRecord` there).

### Step 2. One unsubscribe in `provider-watch-subscriptions.ts`
Before:
```ts
export function unsubscribeProviderWatch(lease: RendererLease, key: string): ProviderResult {
    ...
            return failure("provider-failed", errMessage(error, "watch disposer failed."));
    ...
    return { kind: "provider-result", operation: "watchUnsubscribe", ok: true };
}
```
After (the file keeps its name; add the shared function, no status knowledge beyond a label):
```ts
export type ProviderUnsubscribeOperation = "watchUnsubscribe" | "statusUnsubscribe";

/** Shared by watch and status subscriptions; `operation` names the result, `label` the error text. */
export function unsubscribeProviderSubscription(
    lease: RendererLease,
    key: string,
    operation: ProviderUnsubscribeOperation,
    label: "watch" | "status",
): ProviderResult {
    const subscription = lease.subscriptions.get(key);
    if (subscription) {
        lease.subscriptions.delete(key);
        try {
            subscription.dispose();
        } catch (error: unknown) {
            return failure("provider-failed", errMessage(error, `${label} disposer failed.`));
        }
    }
    return { kind: "provider-result", operation, ok: true } as ProviderResult;
}
```
(The `as ProviderResult` is only needed if TS rejects the union-typed `operation` against the discriminated union; try
without it first.) Delete `unsubscribeProviderWatch`; its only callers are in `provider-dispatch.ts` (two sites) and are
rewritten in Step 4. `failure` there stays private.
- [x] Grep `unsubscribeProviderWatch` across `src/` to confirm no other caller.

### Step 3. `src/module-service-host/provider-status-subscriptions.ts` (new)
Shaped like `subscribeProviderWatch`. `isLeaseCurrent` is `rendererLeases().isCurrent(lease) && lease.attached` (the same
predicate the watch call sites pass); today's inline `clear` checks `lease.attached && isCurrent(lease)` (same two pure
booleans, order irrelevant). `post(status)` carries `null` for the clear event.

```ts
import type { ProviderResult, ProviderWireErrorCode } from "../ipc/module-service-channels";
import type { RendererLease, ProviderSubscription } from "./renderer-lease";
import { copyProviderStatus, type ProviderStatusSnapshot } from "../shared/provider-status";
import { errMessage } from "../shared/utils";

/** A status event is delivered at most once per this interval; the latest value wins. */
const PROVIDER_STATUS_INTERVAL_MS = 250;

export function subscribeProviderStatus(
    lease: RendererLease,
    key: string,
    isLeaseCurrent: () => boolean,
    postStatus: (status: ProviderStatusSnapshot | null) => void,
    register: (emit: (status: unknown) => void) => unknown,
): ProviderResult {
    const previous = lease.subscriptions.get(key);
    if (previous) {
        lease.subscriptions.delete(key);
        previous.dispose();
    }
    const subscription: ProviderSubscription = {
        dispose: (): void => undefined, clear: (): void => undefined,
        timer: undefined, pending: undefined, lastSentAt: 0,
    };
    const isCurrent = (): boolean => isLeaseCurrent() && lease.subscriptions.get(key) === subscription;
    const send = (status: ProviderStatusSnapshot): void => {
        if (!isCurrent()) return;
        postStatus(status);
        subscription.lastSentAt = Date.now();
    };
    subscription.clear = (): void => {
        if (isLeaseCurrent()) postStatus(null);
    };
    const flush = (): void => {
        subscription.timer = undefined;
        const status = subscription.pending;
        subscription.pending = undefined;
        if (status !== undefined) send(status);
    };
    const emit = (value: unknown): void => {
        const status = copyProviderStatus(value);
        if (!status || !isCurrent()) return;
        const delay = Math.max(0, PROVIDER_STATUS_INTERVAL_MS - (Date.now() - subscription.lastSentAt));
        if (delay === 0 && !subscription.settingUp) {
            send(status);
            return;
        }
        subscription.pending = status;
        if (!subscription.timer) subscription.timer = setTimeout(flush, Math.max(delay, subscription.settingUp ? 0 : 1));
    };
    subscription.settingUp = true;
    lease.subscriptions.set(key, subscription);
    let disposer: unknown;
    try {
        disposer = register(emit);
    } catch (error: unknown) {
        lease.subscriptions.delete(key);
        return failure("provider-failed", errMessage(error, "status() failed."));
    }
    if (typeof disposer !== "function") {
        lease.subscriptions.delete(key);
        clearTimeout(subscription.timer);
        return failure("provider-invalid-result", "status() must return a disposer.");
    }
    subscription.dispose = (): void => {
        subscription.clear();
        clearTimeout(subscription.timer);
        subscription.timer = undefined;
        subscription.pending = undefined;
        try { disposer(); } catch { /* Lease teardown is best effort. */ }
    };
    subscription.settingUp = false;
    if (subscription.pending !== undefined && !subscription.timer) {
        subscription.timer = setTimeout(flush, 0);
    }
    return { kind: "provider-result", operation: "statusSubscribe", ok: true };
}

function failure(code: ProviderWireErrorCode, message: string): Extract<ProviderResult, { ok: false }> {
    return { kind: "provider-result", ok: false, error: { kind: "provider-error", code, message } };
}
```
Differences from the inline code, all behaviour-neutral: `isCurrent` composes the passed lease predicate instead of
`rendererLeases().isCurrent(lease) && lease.attached`; `PROVIDER_STATUS_STATES`/`isProviderStatusState` are gone from
dispatch (they belong to `copyProviderStatus`, US-2333); `disposer` is `unknown` (the `typeof !== "function"` check was
already there). Keep `previous.dispose()` unguarded exactly as today (its own `dispose` already swallows disposer errors).
The failure path for a throwing `status()` does not clear `subscription.timer`, as today (a late flush is a no-op because
`isCurrent()` is then false); do not "fix" this here.
`PROVIDER_STATUS_INTERVAL_MS` moves with the code (tuning-constant note: commented, one place).

### Step 4. `src/module-service-host/provider-operations.ts` (new): the handler table
Owns executing one validated request. Moves out of `provider-dispatch.ts`: `ProviderImplementation`,
`ValidatedProviderRequest`, `hasChunkWrite`, `providerFailure`, `validStat`, `copyBytes`, (`isUint8Array` only if not
shared after US-2333), and the whole `executeProviderRequest` body. Handlers are keyed by `ProviderOperation` through a
mapped type, so a missing or extra operation is a compile error (the keys of `PROVIDER_OPERATION_POLICY` are the same
union).

```ts
import { MAX_BUFFERED_PIPE_BYTES } from "../shared/board-pipe-constants";
import type { ProviderOperation, ProviderRequest, ProviderResult, ProviderWireErrorCode, ProviderWireStat, TreeProviderRequest } from "../ipc/module-service-channels";
import type { RendererLease, RendererLeaseManager } from "./renderer-lease";
import type { TreeProviderDispatch } from "./tree-provider-dispatch";
import { isRecord } from "./validation";
import { ProviderWriteSessions, type ProviderWriteImplementation } from "./provider-write-sessions";
import { providerWatchKey, subscribeProviderWatch, unsubscribeProviderSubscription } from "./provider-watch-subscriptions";
import { subscribeProviderStatus } from "./provider-status-subscriptions";

// ProviderImplementation interface: moved verbatim from provider-dispatch.ts, exported.
// ValidatedProviderRequest type: moved verbatim from provider-dispatch.ts, exported.
// hasChunkWrite, validStat, copyBytes, providerFailure: moved verbatim, exported where dispatch needs them
// (hasChunkWrite, providerFailure, copyBytes if used there; isUint8Array per Step 0).

type RequestFor<K extends ProviderOperation> = Extract<ValidatedProviderRequest, { operation: K }>;

interface OperationContext<K extends ProviderOperation> {
    lease: RendererLease;
    request: RequestFor<K>;
    signal: AbortSignal;
}
type OperationHandler<K extends ProviderOperation> = (context: OperationContext<K>) => ProviderResult | Promise<ProviderResult>;
/** One handler per operation. A mapped type, so adding an operation to ProviderOperation fails compilation here. */
type OperationTable = { readonly [K in ProviderOperation]: OperationHandler<K> };

export interface ProviderOperations {
    execute(lease: RendererLease, request: ValidatedProviderRequest, controller: AbortController): Promise<ProviderResult>;
}

export function createProviderOperations(dependencies: {
    providers: ReadonlyMap<string, ProviderImplementation>;
    writeSessions: ProviderWriteSessions;
    treeProviders: TreeProviderDispatch;
    rendererLeases(): RendererLeaseManager;
}): ProviderOperations {
    const { providers, writeSessions, treeProviders } = dependencies;
    const isLeaseCurrent = (lease: RendererLease): boolean => dependencies.rendererLeases().isCurrent(lease) && lease.attached;
    const postWatchEvent = (lease: RendererLease, subscriptionId: string) => (event: unknown): void => {
        dependencies.rendererLeases().post(lease, {
            kind: "provider-event",
            subscriptionId,
            event: typeof event === "string" ? event : String(event),
        });
    };

    /** Content operations: `provider-not-registered` is checked before anything else. */
    function content<K extends ProviderOperation>(
        run: (context: OperationContext<K>, implementation: ProviderImplementation) => ProviderResult | Promise<ProviderResult>,
    ): OperationHandler<K> {
        return (context) => {
            const implementation = providers.get(context.request.type);
            if (!implementation) return providerFailure("provider-not-registered", `Provider "${context.request.type}" is not registered.`);
            return run(context, implementation);
        };
    }

    /** Subscription operations: registered check first, then the subscription-ID guard. */
    function subscription<K extends "watchSubscribe" | "watchUnsubscribe" | "statusSubscribe" | "statusUnsubscribe">(
        run: (context: OperationContext<K>, implementation: ProviderImplementation, subscriptionId: string, key: string) => ProviderResult,
    ): OperationHandler<K> {
        return content<K>((context, implementation) => {
            const subscriptionId = context.request.subscriptionId;
            if (typeof subscriptionId !== "string") {
                return providerFailure("provider-failed", "Provider subscription request is missing its subscription ID.");
            }
            return run(context, implementation, subscriptionId, providerWatchKey(context.request.type, subscriptionId));
        });
    }

    const tree = (context: OperationContext<TreeOperation>): Promise<ProviderResult> =>
        treeProviders.execute(context.request as TreeProviderRequest, context.signal);

    const table: OperationTable = {
        readBinary: content(async ({ request, signal }, implementation) => {
            // The renderer owns provider-operation deadlines. `signal` is offered so a cooperative implementation can
            // stop real work early; nothing on the release path depends on it being honored.
            const data = await Promise.resolve(implementation.readBinary(request.config, { signal }));
            if (!isUint8Array(data)) return providerFailure("provider-invalid-result", "readBinary() must return a Uint8Array.");
            if (data.byteLength > MAX_BUFFERED_PIPE_BYTES) {
                return providerFailure("provider-payload-too-large", "readBinary() exceeded the buffered payload limit.");
            }
            return { kind: "provider-result", operation: "readBinary", ok: true, data: copyBytes(data) };
        }),
        readRange: content(async ({ request, signal }, implementation) => {
            if (typeof implementation.readRange !== "function") {
                return providerFailure("provider-range-unsupported", `Provider "${request.type}" does not support ranged reads.`);
            }
            const data = await Promise.resolve(implementation.readRange(request.config, request.range, { signal }));
            if (!isUint8Array(data)) return providerFailure("provider-invalid-result", "readRange() must return a Uint8Array.");
            const requestedLength = request.range.end - request.range.start + 1;
            if (data.byteLength > requestedLength) {
                return providerFailure("provider-payload-too-large", "readRange() exceeded the requested range.");
            }
            return { kind: "provider-result", operation: "readRange", ok: true, data: copyBytes(data) };
        }),
        writeBinary: content(async ({ request }, implementation) => {
            if (typeof implementation.writeBinary !== "function" || implementation.writable !== true) {
                return providerFailure("provider-read-only", `Provider "${request.type}" is read-only.`);
            }
            await Promise.resolve(implementation.writeBinary(request.config, copyBytes(request.data)));
            return { kind: "provider-result", operation: "writeBinary", ok: true };
        }),
        writeBegin: content(async ({ lease, request, signal }, implementation) => {
            if (!hasChunkWrite(implementation) || implementation.writable !== true) {
                return providerFailure("provider-read-only", `Provider "${request.type}" does not support chunked writes.`);
            }
            await writeSessions.begin(lease, request.writeId, request.type, request.config,
                implementation as ProviderWriteImplementation, signal);
            return { kind: "provider-result", operation: "writeBegin", ok: true, writeId: request.writeId };
        }),
        writeChunk: content(async ({ lease, request, signal }) => {
            await writeSessions.chunk(lease, request.writeId, request.type, copyBytes(request.data), signal);
            return { kind: "provider-result", operation: "writeChunk", ok: true, writeId: request.writeId };
        }),
        writeCommit: content(async ({ lease, request, signal }) => {
            await writeSessions.commit(lease, request.writeId, request.type, signal);
            return { kind: "provider-result", operation: "writeCommit", ok: true, writeId: request.writeId };
        }),
        writeAbort: content(async ({ lease, request }) => {
            await writeSessions.abort(lease, request.writeId, request.type);
            return { kind: "provider-result", operation: "writeAbort", ok: true, writeId: request.writeId };
        }),
        stat: content(async ({ request, signal }, implementation) => {
            if (typeof implementation.stat !== "function") {
                return { kind: "provider-result", operation: "stat", ok: true, stat: { exists: true } };
            }
            // Content stat remains a control request with no deadline by policy.
            const stat = await Promise.resolve(implementation.stat(request.config, { signal }));
            if (!validStat(stat)) return providerFailure("provider-invalid-result", "stat() returned malformed metadata.");
            return { kind: "provider-result", operation: "stat", ok: true, stat };
        }),
        statusSubscribe: subscription(({ lease, request }, implementation, subscriptionId, key) => {
            const status = implementation.status;
            if (typeof status !== "function") return { kind: "provider-result", operation: "statusSubscribe", ok: true };
            return subscribeProviderStatus(
                lease, key,
                () => isLeaseCurrent(lease),
                (value) => dependencies.rendererLeases().post(lease, { kind: "provider-status-event", subscriptionId, status: value }),
                (emit) => status.call(implementation, request.config, emit),
            );
        }),
        statusUnsubscribe: subscription(({ lease }, _implementation, _subscriptionId, key) =>
            unsubscribeProviderSubscription(lease, key, "statusUnsubscribe", "status")),
        watchUnsubscribe: subscription(({ lease }, _implementation, _subscriptionId, key) =>
            unsubscribeProviderSubscription(lease, key, "watchUnsubscribe", "watch")),
        watchSubscribe: subscription(({ lease, request }, implementation, subscriptionId, key) => {
            const watch = implementation.watch;
            if (typeof watch !== "function") {
                return providerFailure("provider-failed", `Provider "${request.type}" does not support watch().`);
            }
            return subscribeProviderWatch(
                lease, key, subscriptionId,
                () => isLeaseCurrent(lease),
                postWatchEvent(lease, subscriptionId),
                (onChange) => watch.call(implementation, request.config, onChange),
            );
        }),
        treeList: tree, treeStat: tree, treeMkdir: tree, treeRename: tree, treeDelete: tree,
    };

    /** Tree-folder watch route (`treePath` set): registered with the tree dispatcher, not the content providers. */
    function executeTreeWatch(lease: RendererLease, request: ValidatedProviderRequest): ProviderResult {
        const subscriptionId = request.subscriptionId;
        const treePath = request.treePath as string;
        if (typeof subscriptionId !== "string") {
            return providerFailure("provider-failed", "Tree watch request is missing its subscription ID.");
        }
        const key = providerWatchKey(request.type, subscriptionId, treePath);
        if (request.operation === "watchUnsubscribe") return unsubscribeProviderSubscription(lease, key, "watchUnsubscribe", "watch");
        return subscribeProviderWatch(
            lease, key, subscriptionId,
            () => isLeaseCurrent(lease),
            postWatchEvent(lease, subscriptionId),
            (onChange) => treeProviders.watch(request.type, request.config, treePath, onChange),
        );
    }

    async function execute(lease: RendererLease, request: ValidatedProviderRequest, controller: AbortController): Promise<ProviderResult> {
        if (request.treePath !== undefined) return executeTreeWatch(lease, request);
        // `table[request.operation]` is a union of handlers; the key and the request narrow together, which TS cannot express.
        const handler = table[request.operation] as OperationHandler<ProviderOperation>;
        return handler({ lease, request, signal: controller.signal });
    }
    return { execute };
}
```
Notes the implementer must verify against the real types (none change behaviour):
- Use the existing `TreeProviderOperation` from `src/ipc/module-service-channels.ts` (do not declare a local type; replace
  `TreeOperation` in the code above). If
  assigning one `tree` function to five keys does not typecheck because each key's context is narrower, wrap as
  `treeList: (c) => tree(c)` or type `tree` generically.
- If `Extract<ValidatedProviderRequest, { operation: K }>` does not narrow cleanly (the type is `ProviderRequest & (union)`),
  define `RequestFor` as an explicit mapped lookup instead; do not loosen to `any`.
- The `treePath` cast (`as string`) is replaced by narrowing if `ValidatedProviderRequest` allows it: `treePath` is only
  present on watch operations (`isProviderRequest` enforces it); keep the one-line reason comment if a cast stays.
- `status.call(implementation, request.config, emit)` keeps `this` as before (`implementation.status(...)`); same for
  `watch.call` (already in the old code).
- The old chain ran the tree route and `startsWith("tree")` branch BEFORE `providers.get`; the table keeps that: tree
  entries do not go through `content()`. The missing-subscriptionId guard still comes after the registered check
  (inside `subscription()`), as before.

### Step 5. Slim `provider-dispatch.ts`
- [ ] Remove: `ProviderImplementation`, `ValidatedProviderRequest`, `ProviderStatusSnapshot` (moved), `PROVIDER_STATUS_STATES`,
  `PROVIDER_STATUS_INTERVAL_MS`, `validStat`, `isContentReadOperation` stays (used by `handleRendererRequest`), the whole
  body of `executeProviderRequest`, `isProviderStatusState`, `copyProviderStatus` (already gone via US-2333), `copyBytes`,
  and `isUint8Array` if exported from the operations module / shared.
- [x] Import `{ createProviderOperations, hasChunkWrite, providerFailure, type ProviderImplementation, type
  ValidatedProviderRequest }` from `./provider-operations` and `isUint8Array` (shared helper or operations module, per
  Step 0) and `isNamespacedProviderType` from `./validation`.
- [x] Inside `createProviderDispatch`, after creating `providers` and `writeSessions`:
```ts
const operations = createProviderOperations({
    providers, writeSessions,
    treeProviders: dependencies.treeProviders,
    rendererLeases: dependencies.rendererLeases,
});
```
  and in `handleRendererRequest` replace `executeProviderRequest(lease, request, controller)` with
  `operations.execute(lease, request, controller)`. Everything else (`announceCapabilities`, `isProviderImplementation`,
  `registerProvider`, `isProviderRequest`, `finishProviderRequest`, `handleRendererRequest`, the returned object with
  `closeLease: (lease) => writeSessions.closeLease(lease)`) is untouched.
- [x] Do not re-indent or reflow the remaining closure body (keeps the diff reviewable).
- Expected size: `provider-dispatch.ts` 499 → about **240 lines** (imports ~20, request validation ~50, announce/registration
  ~40, request bookkeeping ~55, rest types/glue). New files: `provider-operations.ts` about 200, `provider-status-subscriptions.ts`
  about 85. `provider-watch-subscriptions.ts` +6. Net module total grows slightly; the god file shrinks by more than half and
  each module has one job (guardrail 3).

### Step 6. Verify
- [x] `npm run typecheck` (the `src/module-service-host` folder is strict) and `npm run lint` (import zones: new files only
  import from `../shared`, `../ipc` and siblings, same as the files they come from).
- [ ] Manual checks (below).

## Concerns / decisions

1. **Handler table location.** Sibling module, not inside `provider-dispatch.ts` (see Design). Decision: new
   `provider-operations.ts` with `createProviderOperations`, so the dispatch file's remaining jobs (validate, register,
   announce, track pending requests) are what its name says.
2. **Order of checks must not change.** Tree watch route first; tree operations skip the content registered check;
   content operations check `provider-not-registered` before per-operation checks; subscription operations then check the
   subscription ID. The `content()` / `subscription()` wrappers encode exactly this; `provider-not-registered` message
   text is `Provider "<type>" is not registered.` (content) and unchanged for trees (owned by the tree dispatcher).
3. **Type-checked exhaustiveness.** A mapped type over `ProviderOperation` (the same union `PROVIDER_OPERATION_POLICY` is
   keyed by) covers every operation; no `satisfies` needed. One justified cast at the dispatch point (correlated union).
4. **Unsubscribe unification.** `unsubscribeProviderWatch` is replaced by `unsubscribeProviderSubscription(lease, key,
   operation, label)`; both results (`watchUnsubscribe`/`statusUnsubscribe`) and both error texts (`watch disposer failed.`
   / `status disposer failed.`) are identical to today.
5. **`isNamespacedProviderType` merge is safe.** Both rules were checked: provider's extra `length === 0` is implied by
   `includes("/")`. Home is `validation.ts` (already imported by both dispatchers). Thrown messages unchanged.
6. **`ProviderStatusSnapshot` import cycle.** `renderer-lease.ts` must stop importing from `provider-dispatch.ts`.
   Preferred: use ipc `ProviderWireStatus` (same shape) and delete `ProviderStatusSnapshot`; otherwise move the snapshot
   type to `src/shared/provider-status.ts` (Step 0).
7. **`isUint8Array` / `copyBytes`.** Depends on US-2333; Step 0 tells which import to use. `copyBytes` moves to the
   operations module (dispatch no longer uses it unless `isProviderRequest` needs it; it does not).
8. **US-2334 coupling.** Write handlers call `writeSessions.begin/chunk/commit/abort` exactly as today; if US-2334 changed
   signatures despite the brief, adjust the four write handlers only.
9. **Bridge version / board-visible behaviour.** No `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump.
10. **Tests.** None added (project rule); the manual checks are the verification.

## Acceptance criteria

- [ ] `npm run typecheck` and `npm run lint` pass (module-service-host is a strict folder; no new `!` without a reason).
- [ ] `provider-dispatch.ts` is about 240 lines (clearly under 499); it contains no status-subscription code and no
  operation `if` chain.
- [ ] `provider-status-subscriptions.ts` holds throttle (250 ms), `settingUp` deferral, pending-latest coalescing, the
  `null` clear on dispose, "status() must return a disposer." and "status() failed." messages; a provider without
  `status` still returns ok.
- [ ] Status and watch unsubscribe use one function; `unsubscribeProviderWatch` no longer exists.
- [ ] One `isNamespacedProviderType` used by `registerProvider` and the tree `register`.
- [ ] Manual (dev Persephone, a board or the REST Client): a board content pipe with a `status()` provider shows live status
  in the UI (rapid updates throttled, final state shown, status clears when the pipe closes); a board `watch()` provider
  delivers events and stops after unsubscribe; board tree list / stat / mkdir / rename / delete and a tree-folder watch
  work; a chunked write (begin, chunk, commit) succeeds and an aborted chunked write cleans up; a request to an
  unregistered type still fails with "is not registered".

## Files changed

| File | Change |
|------|--------|
| `src/module-service-host/provider-dispatch.ts` | Shrinks 499 → ~240; delegates to `createProviderOperations`; uses `isNamespacedProviderType` |
| `src/module-service-host/provider-operations.ts` | New: handler table, content/subscription wrappers, tree-watch route; homes for `ProviderImplementation`, `ValidatedProviderRequest`, `hasChunkWrite`, `providerFailure`, `validStat`, `copyBytes` |
| `src/module-service-host/provider-status-subscriptions.ts` | New: `subscribeProviderStatus` |
| `src/module-service-host/provider-watch-subscriptions.ts` | `unsubscribeProviderWatch` → `unsubscribeProviderSubscription(lease, key, operation, label)` |
| `src/module-service-host/tree-provider-dispatch.ts` | Remove `isNamespacedType`; use `isNamespacedProviderType` |
| `src/module-service-host/validation.ts` | Add `isNamespacedProviderType` |
| `src/module-service-host/renderer-lease.ts` | `ProviderStatusSnapshot` imported from `../shared/provider-status` |
| `src/shared/provider-status.ts` | Only if US-2333 did not export `ProviderStatusSnapshot` |

## Files that need NO changes

`src/shared/provider-operation-policy.ts` (the key set is reused as is), `src/module-service-host/provider-write-sessions.ts`
(US-2334 owns it), `src/module-service-host/index.ts` and `service-api.ts` (they use `createProviderDispatch` and the
`ProviderDispatch` interface, unchanged), `src/ipc/module-service-channels.ts` (wire shapes unchanged), all renderer files
(`ProxyProvider`, `ProxyTreeProvider`, `module-service.ts`), `scripts/typecheck-strict.mjs` and `eslint.config.mjs`
(`src/module-service-host` is already listed; no new zone).

## Follow-ups for `/document`

- `doc/architecture/key-files.md` line ~215 (board tree provider row: add nothing; `provider-watch-subscriptions.ts` stays)
  and line ~218 (board provider write sessions row): add rows or entries for `provider-operations.ts` (operation handler
  table) and `provider-status-subscriptions.ts` (throttled status subscriptions).
- No other doc under `doc/` (outside reviews/epics) describes the `provider-dispatch.ts` structure.
