# US-2502: `CapabilityInvocation`, one guard for every capability call

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings: PLAT-2, PLAT-B6
([02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md)). Order: after US-2501, before US-2503.

## Differences from the epic design

1. **There are three error mappings, not two**: `call` (inline), `open` (`toOpenError`) and `channel` (inline). All three stay
   as they are.
2. **`deadlineMs` cannot reach a `call` method today.** `capability-client.ts` accepts it only on the `value` route, and the
   only sender is `CapabilitiesClient.invokeOutcome`, which resolves with `forOpen: true`, so it always invokes `open`. The
   documents promise `deadlineMs` only for `invoke()`, which is `open` only
   (`assets/guides/scripting/api/app-capabilities-and-vars.md`, `boards/capability-handlers.md`). Keep it that way: only the
   `open` dispatch reads it. No user-visible difference from the documents.
3. **`invocation.dispose` in `call` already runs when the race ends.** `capability-client.ts:152` disposes as soon as `invoke`
   settles. Only the service-owner watch waits for the backend operation. Releasing it at race end is not observable: if the
   race rejected while the operation still runs, the controller is already aborted, and that watch can only abort it.
4. **The "second" `authorize` at the top of `invokeOpen` and `invokeChannel` is redundant.** Between it and the entry
   `authorize` there is no `await` and `createInvocationContext` is never reached from `invoke` (see the table), so it cannot
   give another answer. It is removed. The `authorize` right before an `open` dispatch stays (the review's "keep both
   rechecks" is met by entry + before dispatch).
5. **Three owner watches watch the same window** (context creation, `open`, `channel`). One method, `watchOwner`, holds the
   subscription, so US-2503 changes one line. Behavior here is unchanged.

## Goal

One class owns the lifetime and limits of a capability call (abort controller, deadline, handler slot, watches,
re-authorization, nested tracking, disposal). `capability-router.ts` keeps resolution, authorization, error mapping and three
short dispatch methods. A board service can use a capability that has an `open` method.

## Background

- `src/main/capability-router.ts`: `createInvocationContext` (builds the context), `authorize`, `invoke`, `invokeOpen`,
  `invokeChannel`.
- Only caller of `createInvocationContext` and `invoke`: `src/main/capability-client.ts` (lines 139 and 144). It passes
  `{ signal, owner?, target?, resume?, parentRequestId? }` to the first and
  `{ invocation, target?, deadlineMs?, linkHandler?, sessionOnly?, channelDelivery? }` to the second. No other field of
  `CapabilityCallContext` is ever supplied from outside.
- Backends (`audio-service.ts`, `terminal-service.ts`, `board-service-backend.ts`) read `MainCapabilityInvocationContext` and
  call `reauthorize`. `board-service-backend.ts` tracks its own nested-call entry with `trackInvocation`. None of them change.
- `onWebContentsGone` (`webcontents-lifetime.ts`) calls subscribers in subscription order, so of two watches on one contents
  the earlier one wins.

## Guard table

"Same" = same place in the order, same code and message. "class" = `CapabilityInvocation`. Cleanup on a failure before the
slot is taken is the client's `invocation.dispose()` plus release of the client request id; that stays for every row.

### createInvocationContext

| # | Condition -> code (message) | Cleanup | After |
|---|---|---|---|
| C1 | `parentRequestId` given and not tracked -> `cancelled` ("The parent capability request is no longer active.") | none created | Same, router |
| C2 | Nested owner: service caller -> own board root; else `input.owner` window; else parent's owner | - | Same, router |
| C3 | Nested caller: `input.caller`, else (parent owner is a service) identity of that root, else parent's caller | - | Same, router. `input.caller` deleted: never passed |
| C4 | Nested: new controller, listeners on `input.signal` and parent signal; reason = parent ?? input ?? `cancelled`; abort at once if either is aborted | listeners removed by `dispose` | class constructor |
| C5 | Nested returns copy of parent chain, depth, window id, `requestId`; no `resume`; **no owner watch** | - | Same |
| C6 | Root caller: `input.caller ?? callerIdentity(bound.caller)` | - | `callerIdentity` only (same proof as C3) |
| C7 | Root owner: service caller -> service; else window of `owner ?? target`; else board caller -> service; else `no-handler` ("A target renderer is required.") | none | Same, router |
| C8 | Root: controller + `input.signal` listener (reason input ?? `cancelled`); abort at once | listener removed by `dispose` | class constructor |
| C9 | Root window owner: destroyed, crash or navigation -> abort `cancelled` | watch removed by `dispose` | class `watchOwner`, from the constructor |
| C10 | `depth > 8` -> `cycle`, `depth = input.depth ?? input.chain?.length` | (leaks the signal listener) | **Deleted, dead**: the only caller passes neither, so depth is 0. The limit itself is the dispatch check (I8, O5, H7) |
| C11 | Window id = `input.originatingWindowId ?? target window id ?? (dead ternary)` | - | Target window id only: the input is never passed; both ternary arms are `undefined` |
| C12 | `resume` copied when given | - | Same |

### invoke (all kinds), then `call`

| # | Condition -> code (message) | Cleanup | After |
|---|---|---|---|
| I1 | **Authorize (entry)**: provider board or caller board gone -> `untrusted` ("Board trust was revoked.") | - | Same |
| I2 | Authorize: `uses` grant missing, or board-service caller may not start services -> `permission-denied` | - | Same (`assertCallerUses`) |
| I3 | Authorize: agent caller and method not `agent` -> `permission-denied` | - | Same |
| I4 | Authorize: registration changed or method missing -> `no-handler` ("Capability handler unavailable.") | - | Same |
| I5 | `context.invocation ?? createInvocationContext` | - | Fallback **deleted, dead**: the only caller passes `invocation` |
| I6 | Context rewrite of `signal`, `chain`, `depth`, `originatingWindowId`, `owner` | - | Deleted: read from `invocation`; `open`/`channel` use `invocation.ownerContents` |
| I7 | Branch on `channel`, `open`, `call` | - | Same |
| I8a | `call` kind and backend missing -> `no-handler` | - | Same |
| I8b | args not an array -> `rejected` ("Arguments must be an array.") | - | Same |
| I8c | args not JSON -> `rejected`; over 8 MiB -> `payload-too-large` | - | Same (`checkedJson`) |
| I8 | `depth + 1 > 8` or chain includes `handlerKey` -> `cycle` | - | class `assertAncestry` |
| I9 | 32 outstanding for `handlerKey` -> `busy` | - | class `assertSlot` |
| I10 | `deadlineAt = min(now + timeoutMs, context.deadlineAt ?? Infinity)`; passed -> `timeout` | - | class `deadline`. `context.deadlineAt` **deleted, dead**: never set. A nested call is still bounded by the parent because the parent's abort reaches it (C4) |
| I11 | signal aborted -> `cancelled` (whatever the abort reason was) | - | class `assertLive()` (no owner-destroyed test in `call`) |
| I12 | `context.signal !== controller.signal` -> extra `cancel` listener | finally | **Deleted, dead**: both creation paths return `signal: controller.signal` |
| I13 | Timer -> abort `timeout` | cleared in finally | class `arm`; cleared by `dispose` |
| I14 | Slot + 1 | - 1 in finally | class `arm` with `HandlerSlots.take`; released once by `dispose` |
| I15 | **Authorize on registry change**; throws -> abort with that error | unsubscribed in finally | class `arm` |
| I16 | Race promise rejects with `signal.reason` (listener added **before** the backend starts) | listener removed in finally | class `interrupted()`, same order |
| I17 | Service owner: that service ends -> abort `handler-closed`; no tracker -> `no-handler` | when the backend operation ends | class `watchServiceOwner`; released by `dispose` (difference 3) |
| I18 | `backend.call` with `deadlineAt`, `reauthorize` (**backends call it** before and after starting the service or host) | - | Same |
| I19 | `invocation.dispose()` when the operation ends | - | Deleted: `dispose()` in the dispatch `finally` (difference 3) |
| I20 | Result not JSON / too large -> `rejected` / `payload-too-large`, inside the mapping `try` | - | Same |
| I21 | Mapping: capability code kept with message; `service-exited`, `process-exit-before-ready`, `service-failed` -> `crashed`; `quit`, `service-not-declared` -> `handler-closed`; else `rejected` ("Capability call failed.") | - | Same, router `toCallError` |

### invokeOpen

| # | Condition -> code | Cleanup | After |
|---|---|---|---|
| O1 | Second authorize | - | Deleted (difference 4) |
| O2 | not exactly one argument -> `rejected` | - | Same |
| O3 | payload JSON check; **no size limit only for platform caller -> platform provider**, else 8 MiB | - | Same (`unlimited`) |
| O4 | `content.view` without representation; representation or mime not accepted by the registration; conflict with the bound filter; `headless` -> `no-handler` | - | Same |
| O5 | cycle (as I8) -> `cycle` | - | `assertAncestry` |
| O6 | 32 outstanding -> `busy`, **not for platform -> platform** | - | `assertSlot`, skipped when `unlimited` |
| O7 | caller window = `target ?? window owner ?? originating window ?? (board-service) last focused normal window`; none or not ready -> `no-handler` | - | Same |
| O8 | board provider gone -> `untrusted` | - | Same |
| O9 | `deadlineAt = now + (deadlineMs ?? timeoutMs)`; passed -> `timeout` (`deadlineMs` may be longer than the declared timeout; the client caps it at 600,000) | - | `deadline(context.deadlineMs ?? timeoutMs)` |
| O10 | signal aborted, or window owner destroyed -> `cancelled` | - | `assertLive(ownerContents)` |
| O11 | link-window lease (link handler, platform caller with an owner, board provider) | `lease.release()` | `own(lease.release)` |
| O12 | request id and dispatch object | - | Same |
| O13 | Slot + 1, **also when unlimited** (it counts against other callers) | - 1 | `HandlerSlots.take`, always |
| O14 | `openAbort` + `AbortSignal.any` with the context signal | - | One controller (see below) |
| O15 | **Authorize on registry change** -> abort with that error | unsubscribe | `arm` |
| O16 | Target window: destroyed -> `handler-closed`; crash or navigation -> `crashed` | watch removed | class `watchTarget` |
| O17 | Window owner other than the target gone -> `cancelled` | watch removed | `watchOwner`, same condition |
| O18 | Timer -> `timeout` | cleared | `arm` |
| O19 | `app` `before-quit` -> `cancelled` | listener removed | class `cancelOnQuit` |
| O20 | Nested entry: request id, caller, owner, signal, controller, chain + handlerKey, depth + 1, window id | deleted | `own(this.trackInvocation(...))` |
| O21 | Service-owner watch (as I17) | finally | `watchServiceOwner` |
| O22 | **Authorize right before dispatch**, reveal, `capabilityOpen` with no RPC timeout and the signal | - | Same |
| O23 | `toOpenError`: capability code kept; `window-unavailable` -> `handler-closed`; else `rejected` with the message. Covers only O22 | - | Same |
| O24 | Outcome JSON check (8 MiB, also platform -> platform), outside the mapping | - | Same |
| O25 | finally: timer, lease, unsubscribe, both watches, quit listener, service owner, nested entry, `dispose`, slot | - | one `invocation.dispose()` |

### invokeChannel (no slot, no service-owner watch, no nested entry)

| # | Condition -> code | Cleanup | After |
|---|---|---|---|
| H1 | Second authorize | - | Deleted (difference 4) |
| H2 | agent caller -> `permission-denied` (live: `agent` defaults to true) | - | Same |
| H3 | backend missing, args not an array, or more than one -> `rejected` | - | Same |
| H4 | `checkChannelArguments` (audio `muteApp`) -> `rejected` | - | Same |
| H5 | argument JSON check -> `rejected` / `payload-too-large`; `{}` when absent | - | Same |
| H6 | not an object, or has `type` -> `rejected` | - | Same |
| H7 | cycle -> `cycle` | - | `assertAncestry` |
| H8 | `deadlineAt = now + timeoutMs` (no `deadlineMs`); passed -> `timeout` | - | `deadline` |
| H9 | signal aborted or owner destroyed -> `cancelled` | - | `assertLive(ownerContents)` |
| H10 | Timer -> `timeout`, **establishment only** | cleared when establishment ends | `arm` + `clearDeadline()` on success |
| H11 | `context.signal !== controller.signal` listener | - | Deleted, dead (as I12) |
| H12 | Window owner gone -> `cancelled`, **for the channel's lifetime** | channel close | `watchOwner` |
| H13 | **Authorize on registry change**, for the channel's lifetime | channel close | `arm` |
| H14 | `openChannel` with `reauthorize`; race with `signal.reason` (listener added **after** the call) | - | `race(opening)`, same order |
| H15 | success: `channel.onClose(cleanup)` | - | `onClose(() => invocation.dispose())` |
| H16 | failure: cleanup; capability code kept, else `handler-closed` (message, or "Channel establishment failed.") | cleanup | `dispose()`; same mapping |

After `invoke`, the client still disposes unless a channel is open (`capability-client.ts:152`). Unchanged.

## Timing of authorization

| When | call | open | channel |
|---|---|---|---|
| Entry of `invoke` | yes | yes | yes |
| Top of the dispatch method | - | redundant, removed | redundant, removed |
| Backend `reauthorize` (before and after waits, before posting) | yes (service adapter, audio, terminal) | - (no backend) | yes (broker, audio, terminal) |
| Registry change | until the race ends | until the race ends | until the channel closes |
| Right before dispatch | the backend's last `reauthorize` | router (O22) | the backend's last `reauthorize` |

## Abort sources

The first `abort` wins; later ones are ignored. The reason is what the caller gets, after the mapping of the kind.

| Source | Reason |
|---|---|
| Client `cancel`, window client owner gone | `cancelled` |
| Board page connection disposed | `detachedError()` |
| Service record ends | `ServiceError("untrusted" / "service-exited" / "quit")` |
| Parent call aborted | the parent's reason |
| Window owner gone | `cancelled` |
| Deadline | `timeout` |
| Registry change | `untrusted`, `permission-denied` or `no-handler` |
| Service that owns the call ends | `handler-closed` |
| `open` only: target gone / quit | `handler-closed` or `crashed` / `cancelled` |

Order on one window must stay: the client's lifetime watch (registered first), then the creation-time owner watch, then the
target watch. So for an app window that is both caller and target the reason is `cancelled`, not `handler-closed`.

### One controller for `open`: safe

Today `open` aborts `openAbort`; the signal handed to the renderer and to nested calls is `any(context, openAbort)`. With one
controller, the context controller is aborted too. Nothing sees a difference:

- **Parent:** abort links run only parent -> child (C4). Aborting a child's controller never touches the parent.
- **Nested calls:** they link to the tracked entry's `signal`, which carries the same set of reasons, first one wins. The
  entry's `controller` field is read by no child.
- **Client:** its own controller (`input.signal`) is not touched, and it only disposes the context.
- **Service-owner watch:** already aborts the context controller today.
- **After settlement:** nothing reads the context again.

## Design

Owner of the guard: `src/main/capability-invocation.ts` (new). Reused: `onWebContentsGone`, `DisposableStore`
(`src/shared/disposable-store.ts`), `capabilityRegistry.onChange`, `capabilityBackendRegistry.watchServiceOwner`,
`capability-limits.ts`, `codedError`. Owner of authorization, resolution, ancestry inheritance and error mapping: the router.
`MainCapabilityInvocationContext` moves to the new file; the router re-exports the type, so no other importer changes.

```ts
import { app, type WebContents } from "electron";
import { codedError } from "../shared/coded-error";
import { MAX_INTENT_DEPTH, MAX_OUTSTANDING_INTENTS_PER_HANDLER } from "../shared/capability-limits";
import type { CapabilityCallerIdentity } from "../shared/capability-contract";
import { DisposableStore } from "../shared/disposable-store";
import { capabilityBackendRegistry } from "./capability-backend-registry";
import { capabilityRegistry } from "./capability-registry";
import type { ResumeOwner } from "./capability-resume/ResumeOwner";
import { onWebContentsGone } from "./webcontents-lifetime";

/** Outstanding calls per handler. `open` and `call` take a slot; `channel` has its own limits in the broker. */
export class HandlerSlots {
    private readonly counts = new Map<string, number>();

    isFull(handlerKey: string): boolean {
        return (this.counts.get(handlerKey) ?? 0) >= MAX_OUTSTANDING_INTENTS_PER_HANDLER;
    }

    /** Returns the release, which counts once however often it is called. */
    take(handlerKey: string): () => void {
        this.counts.set(handlerKey, (this.counts.get(handlerKey) ?? 0) + 1);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            const remaining = (this.counts.get(handlerKey) ?? 1) - 1;
            if (remaining) this.counts.set(handlerKey, remaining); else this.counts.delete(handlerKey);
        };
    }
}

export interface CapabilityInvocationInit {
    caller: CapabilityCallerIdentity;
    owner: MainCapabilityInvocationContext["owner"];
    chain: readonly string[];
    depth: number;
    originatingWindowId?: number;
    requestId?: string;
    resume?: ResumeOwner;
    /** A nested call also ends with its parent; the parent's reason is preferred. */
    parentSignal?: AbortSignal;
    signal?: AbortSignal;
    /** Root calls watch their window from creation; nested calls only when a dispatch asks. */
    watchOwner: boolean;
}

export class CapabilityInvocation implements MainCapabilityInvocationContext {
    readonly caller; readonly owner; readonly chain; readonly depth;
    readonly originatingWindowId?: number;
    readonly requestId?: string;
    readonly resume?: ResumeOwner;
    readonly controller = new AbortController();
    readonly signal = this.controller.signal;
    private readonly releases = new DisposableStore();
    private deadlineTimer: ReturnType<typeof setTimeout> | undefined;

    constructor(init: CapabilityInvocationInit) {
        // assign caller, owner, chain: [...init.chain], depth, originatingWindowId, requestId, resume
        const { parentSignal, signal } = init;
        const abort = (): void => this.controller.abort(parentSignal?.reason ?? signal?.reason ?? codedError("cancelled"));
        for (const source of [signal, parentSignal]) {
            if (!source) continue;
            source.addEventListener("abort", abort, { once: true });
            this.releases.add(() => source.removeEventListener("abort", abort));
        }
        if (signal?.aborted || parentSignal?.aborted) abort();
        if (init.watchOwner) this.watchOwner(this.ownerContents);
    }

    get ownerContents(): WebContents | undefined {
        return this.owner.kind === "window" ? this.owner.webContents : undefined;
    }

    // Checks, in the order the dispatch methods call them.
    assertAncestry(handlerKey: string): void {
        if (this.depth + 1 > MAX_INTENT_DEPTH || this.chain.includes(handlerKey)) throw codedError("cycle");
    }
    assertSlot(slots: HandlerSlots, handlerKey: string): void {
        if (slots.isFull(handlerKey)) throw codedError("busy");
    }
    deadline(timeoutMs: number): number {
        const deadlineAt = Date.now() + timeoutMs;
        if (deadlineAt <= Date.now()) throw codedError("timeout");
        return deadlineAt;
    }
    assertLive(owner?: WebContents): void {
        if (this.signal.aborted || owner?.isDestroyed()) throw codedError("cancelled");
    }

    /** Starts the deadline and the re-authorization on a registry change. */
    arm(options: { deadlineAt: number; reauthorize: () => void; releaseSlot?: () => void }): void {
        this.deadlineTimer = setTimeout(() => this.controller.abort(codedError("timeout")),
            Math.max(0, options.deadlineAt - Date.now()));
        this.releases.add(() => this.clearDeadline());
        if (options.releaseSlot) this.releases.add(options.releaseSlot);
        this.releases.add(capabilityRegistry.onChange(() => {
            try { options.reauthorize(); }
            catch (error) { this.controller.abort(error); }
        }));
    }
    clearDeadline(): void {
        if (this.deadlineTimer) clearTimeout(this.deadlineTimer);
        this.deadlineTimer = undefined;
    }
    own(release: () => void): void { this.releases.add(release); }

    watchOwner(contents: WebContents | undefined): void {
        if (!contents) return;
        this.releases.add(onWebContentsGone(contents, () => this.controller.abort(codedError("cancelled"))));
    }
    watchTarget(target: WebContents): void {
        this.releases.add(onWebContentsGone(target, (event) =>
            this.controller.abort(codedError(event === "destroyed" ? "handler-closed" : "crashed"))));
    }
    cancelOnQuit(): void {
        const cancel = (): void => this.controller.abort(codedError("cancelled"));
        app.once("before-quit", cancel);
        this.releases.add(() => app.removeListener("before-quit", cancel));
    }
    watchServiceOwner(): void {
        const untrack = capabilityBackendRegistry.watchServiceOwner(this);
        if (untrack) this.releases.add(untrack);
    }

    /** Rejects with the abort reason. Create it before starting work that also listens to the signal. */
    interrupted(): Promise<never> {
        return new Promise<never>((_resolve, reject) => {
            const onAbort = (): void => reject(this.signal.reason);
            if (this.signal.aborted) { onAbort(); return; }
            this.signal.addEventListener("abort", onAbort, { once: true });
            this.releases.add(() => this.signal.removeEventListener("abort", onAbort));
        });
    }
    race<T>(operation: Promise<T>, interrupted = this.interrupted()): Promise<T> {
        return Promise.race([operation, interrupted]);
    }
    readonly dispose = (): void => this.releases.dispose();
}
```

The differences between the paths stay as visible lines in the dispatch methods: slot (`call` always checks and takes; `open`
takes always and checks unless `unlimited`; `channel` neither), `deadlineMs` (only `open` passes it to `deadline`), size limit
(only `open` passes `Infinity`), owner-destroyed test (not in `call`).

`release` callbacks must not be added after `dispose`; every `arm`/`watch*` call above happens before the dispatch `finally`.

### Router

```ts
export interface CapabilityCallContext {
    invocation: CapabilityInvocation;
    target?: WebContents;
    deadlineMs?: number;
    linkHandler?: boolean;
    sessionOnly?: "user" | "agent" | false;
    channelDelivery?: ChannelDelivery;
}
export interface InvocationRequest {
    signal?: AbortSignal; owner?: WebContents; target?: WebContents; parentRequestId?: string; resume?: ResumeOwner;
}
```

`createInvocationContext(bound, input: InvocationRequest)` keeps C1-C3, C7 and C11 and returns `new CapabilityInvocation(...)`
(`watchOwner: false` for a nested call). `handlerCounts` becomes `private readonly slots = new HandlerSlots()`.
`invoke(bound, method, args, context)` authorizes once, branches on the kind and hands `registration` to the branch.

```ts
private async invokeCall(bound, registration, method, args, { invocation }: CapabilityCallContext) {
    const declaration = registration.methods[method];
    const backend = capabilityBackendRegistry.getBackend(registration.backend);
    if (declaration.kind !== "call" || !backend) throw codedError("no-handler");
    if (!Array.isArray(args)) throw codedError("rejected", "Arguments must be an array.");
    const jsonArgs = checkedJson(args) as CapabilityJson[];
    invocation.assertAncestry(registration.handlerKey);
    invocation.assertSlot(this.slots, registration.handlerKey);
    const deadlineAt = invocation.deadline(declaration.timeoutMs);
    invocation.assertLive();
    const reauthorize = (): void => { this.authorize(bound, method); };
    invocation.arm({ deadlineAt, reauthorize, releaseSlot: this.slots.take(registration.handlerKey) });
    try {
        const interrupted = invocation.interrupted();
        const operation = (async () => {
            invocation.watchServiceOwner();
            return backend.call({ bound, registration, method, args: jsonArgs, invocation, deadlineAt, reauthorize });
        })();
        return checkedJson(await invocation.race(operation, interrupted));
    } catch (error) { throw toCallError(error); }
    finally { invocation.dispose(); }
}

private async invokeOpen(bound, registration, method, args, context: CapabilityCallContext) {
    const { invocation } = context;
    const owner = invocation.ownerContents;
    // O2-O4 unchanged: argument count, `unlimited`, payload, representation/mime/headless
    invocation.assertAncestry(registration.handlerKey);
    if (!unlimited) invocation.assertSlot(this.slots, registration.handlerKey);
    // O7, O8 unchanged: callerTarget (`context.target ?? owner ?? ...`), board
    const deadlineAt = invocation.deadline(context.deadlineMs ?? registration.methods[method].timeoutMs);
    invocation.assertLive(owner);
    // O11, O12 unchanged: lease, target, requestId, dispatch
    invocation.arm({ deadlineAt, reauthorize: () => { this.authorize(bound, method); },
        releaseSlot: this.slots.take(registration.handlerKey) });
    try {
        if (lease) invocation.own(lease.release);
        invocation.watchTarget(target);
        if (owner !== target) invocation.watchOwner(owner);
        invocation.cancelOnQuit();
        invocation.own(this.trackInvocation({ caller: invocation.caller, owner: invocation.owner, signal: invocation.signal,
            controller: invocation.controller, chain: [...invocation.chain, registration.handlerKey], depth: invocation.depth + 1,
            ...(invocation.originatingWindowId !== undefined ? { originatingWindowId: invocation.originatingWindowId } : {}),
            requestId, dispose: () => undefined }));
        invocation.watchServiceOwner();
        let outcome: CapabilityOutcome | undefined;
        try {
            this.authorize(bound, method);
            if (target !== callerTarget) openWindows.reveal(target);
            outcome = await requestRenderer("capabilityOpen", dispatch, { webContents: target }, RENDERER_REQUEST_NO_TIMEOUT, invocation.signal);
        } catch (error) { throw toOpenError(error); }
        return checkedJson({ ...(typeof outcome?.pageId === "string" ? { pageId: outcome.pageId } : {}), result: outcome?.result ?? null });
    } finally { invocation.dispose(); }
}

private async invokeChannel(bound, registration, method, args, context: CapabilityCallContext) {
    const { invocation } = context;
    const owner = invocation.ownerContents;
    // H2-H6 unchanged: agent, backend and argument checks
    invocation.assertAncestry(registration.handlerKey);
    const deadlineAt = invocation.deadline(registration.methods[method].timeoutMs);
    invocation.assertLive(owner);
    const reauthorize = (): void => { this.authorize(bound, method); };
    invocation.arm({ deadlineAt, reauthorize });
    try {
        invocation.watchOwner(owner);
        const channel = await invocation.race(backend.openChannel({ bound, registration, method,
            argument: argument as Record<string, unknown>, invocation, delivery: context.channelDelivery, reauthorize }));
        invocation.clearDeadline();
        channel.onClose(invocation.dispose);
        return channel;
    } catch (error) {
        invocation.dispose();
        throw toChannelError(error);
    }
}
```

**US-2503 line:** `watchOwner` is the only owner watch. A board-page caller is skipped there with one condition on
`this.caller.kind`; `open`'s target watch is a separate method. Not done in this task.

### PLAT-B6

`capability-contract.ts`:

```ts
export const CAPABILITY_METHOD_KINDS = ["call", "channel", "open"] as const;
export type CapabilityMethodKind = typeof CAPABILITY_METHOD_KINDS[number];
// CapabilityMethod.kind: CapabilityMethodKind
// normalizeCapabilityDeclarations: !CAPABILITY_METHOD_KINDS.includes(value.kind as CapabilityMethodKind)
```

`module-service-host/capabilities.ts`, `isCapabilityProvider`:

```ts
// before
&& (method.kind === "call" || method.kind === "channel"));
// after
&& CAPABILITY_METHOD_KINDS.some((kind) => kind === method.kind));
```

Nothing else blocks a service's `open` (checked end to end):

| Step | Result |
|---|---|
| `createCapabilityProxy` | builds a method for every declared name; a kind other than `channel` waits for a value |
| `process.ts` `dispatch`, adapter `handleClientRequest` | forwards with route `any`; `kind !== undefined` is allowed |
| `createInvocationContext` | service caller -> service owner, no window needed |
| `authorize` | needs `uses` id/version and `canStartService` |
| window (O7) | the parent call's window inside a handler, else the last focused normal window; a window that never had focus and has none now gives `no-handler` (existing rule, kept) |
| renderer `dispatchCapabilityOpen` | platform handler or board intent; errors come back through `toOpenError` |
| service host `handleResult` | `{ pageId, result }` is an ordinary value |

No `window.persephone` member is added or changed for board pages, so `BOARD_BRIDGE_VERSION` stays. The guides already
describe `open` for a service.

## Implementation plan

- [x] Write the fixture and tests below; run them on the unfixed code.
- [x] `src/shared/capability-contract.ts`: `CAPABILITY_METHOD_KINDS`, `CapabilityMethodKind`, use both.
- [x] `src/module-service-host/capabilities.ts`: use the list in `isCapabilityProvider` (value import next to the type imports).
- [x] New `src/main/capability-invocation.ts`: `MainCapabilityInvocationContext`, `HandlerSlots`, `CapabilityInvocation`.
- [x] `src/main/capability-router.ts`: the context types, `createInvocationContext`, `invoke`, `invokeCall`, `invokeOpen`,
      `invokeChannel`, `toCallError` and `toChannelError` next to `toOpenError`, re-export of the context type. Make all router
      and class edits in one step: the user's dev app rebuilds on each save.
- [x] `src/main/capability-client.ts`: no change expected; typecheck confirms the narrower context type.
- [x] `doc/architecture/capabilities.md`: add `capability-invocation.ts` to the ownership table.
      `doc/architecture/key-files.md` is left to the completion of the epic.
- [x] `npm run typecheck`, `npm run lint`, rerun the tests.

## Tests

Existing coverage of the guard: **none** for `busy`, `cycle`, `timeout` or revoked trust (no capability test asserts these
codes). Success paths are covered by `boards/extensions/capabilities.test.mjs` (`call`), `capabilities/audio`, `terminal`,
`translate`, `speech` (channels). One guard test is worth it, because the refactoring moves every one of those checks.
Revoked trust is left out: untrusting also ends the service, so the code the caller gets depends on which arrives first.

Fixture (new): `integration-test/fixtures/boards/module-service/capability-caller-board/`

- `board-manifest.json`: `minBridgeVersion` `1.51.0`, only `service` permission, `service: "scripts/service.mjs"`,
  `uses`: `{ "id": "text.open", "version": 1 }` and `{ "id": "test.invocation.probe", "version": 1 }`; declares
  `test.invocation.probe` with `call` methods `hang` (`timeoutMs: 2000`) and `recurse`.
- `scripts/service.mjs`: `hang` returns a promise that never settles; `recurse` calls `recurse` on its own capability and
  returns `{ code: error.code }`; `persephone.service.onRequest` with op `open-text`:
  `getCapability("text.open")`, `open(payload)`, returns `{ ok, value }` or `{ ok: false, code, message }`.

Tests, in `integration-test/tests/capabilities/module-service/module-service.test.mjs` (module
`capabilities/module-service/module-service`, run by name with `--test`):

1. **"a board service opens a page through an open capability"**. Before the call, a main script
   (`inMain`, `helpers/main-script.mjs`) runs `openWindows.windows.forEach((e) => e.window?.window.emit("focus"))`, so the
   "last focused window" does not depend on the desktop. `ctx.app.boards.requestService(root, { op: "open-text", payload })`
   returns a `pageId` and `result: null`; the page's content equals the made-up text. A second request without `title`
   returns `code: "rejected"` with a message naming the title. Fails today: "Capability provider response was malformed."
2. **"capability limits: cycle, timeout, busy, slots released"** (guard, passes before and after). A renderer script gets the
   proxy of `test.invocation.probe`. `recurse()` returns `{ code: "cycle" }` (nested tracking). Then 33 `hang()` calls at
   once: exactly one `busy` and 32 `timeout` (the calls are dispatched in message order, far within 2 s). The same 33 again
   give the same counts, which fails if a slot is not released or is released twice.

Cleanup in both: close pages, stop the service, untrust (`cleanupFixture` of the module).

## Concerns (resolved)

- **US-2501 lands first** and may change how the service-owner closure is registered (`channel-broker.ts`
  `trackServiceOwner`). The class only calls `capabilityBackendRegistry.watchServiceOwner`; re-read that method before editing.
- **Dispose of a channel** releases its registry and owner watches. The client disposes only when no channel is open; its
  "channel without `channelId`" branch is unreachable because every channel route passes a delivery.
- **`before-quit`** stays `app.once` in `open` only; `AppLifecycle` offers nothing that replaces it for a single call.
- **Listener order** decides which error wins (table "Abort sources"; rows I16 and H14). Do not reorder `interrupted`,
  `watchOwner` and `watchTarget`.

Found, not fixed here:

- The `deadlineAt` sent to a provider of a nested call is not clipped to the parent's deadline; only the abort bounds it.
- More than ten `open` calls at once add more than ten `before-quit` listeners (Node's listener warning).
- Likely, not verified: `renderer-rpc.ts` may have subscribed to the target window before the `open` watch, and then a crashed
  target ends as `handler-closed` instead of `crashed`.

## Acceptance criteria

- One `AbortController` per call; the router holds no timer, watch or slot count of its own.
- Every row of the guard table holds: same order, code, message and cleanup, or deleted with the stated proof.
- A board service can get and call a capability with an `open` method; errors reach it with their code.
- Both tests pass; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/capability-invocation.ts` | new: context interface, `HandlerSlots`, `CapabilityInvocation` |
| `src/main/capability-router.ts` | three short dispatch methods, dead code removed |
| `src/shared/capability-contract.ts` | exported method kinds |
| `src/module-service-host/capabilities.ts` | accept `open` |
| `integration-test/fixtures/boards/module-service/capability-caller-board/` | new fixture |
| `integration-test/tests/capabilities/module-service/module-service.test.mjs` | two tests |
| `doc/architecture/capabilities.md`, `doc/architecture/key-files.md` | new owner |

## No change needed

`capability-client.ts`, `capability-backend.ts`, `capability-backend-registry.ts`, `board-service-backend.ts`,
`audio-backend.ts`, `terminal-backend.ts`, `audio-service.ts`, `terminal-service.ts`,
`module-service/capability-client-adapter.ts`, `webcontents-lifetime.ts`, `ipc/main/capability-handlers.ts`, the renderer
capability files, `assets/guides/`.

## Checked after implementation

Compared with `git show HEAD:src/main/capability-router.ts`, row by row.

| Rows | Result |
|---|---|
| C1, C2 | Unchanged, in the router. |
| C3, C6 | Same, without `input.caller`, which no caller passed. |
| C4, C5, C8, C9, C12 | Class constructor: same listener order, reason preference and immediate abort; nested calls get no owner watch and no `resume`. |
| C7, C11 | Unchanged owner choice; window id from the target window only. |
| C10 | Deleted (dead). |
| I1-I4, I7, I8a-I8c | Unchanged. I5, I6, I12 and the `context.deadlineAt` part of I10 deleted (dead). |
| I8-I11 | Same order and codes: `cycle`, `busy`, `timeout`, `cancelled`; no owner-destroyed test in `call`. |
| I13-I15 | `arm`. |
| I16-I18 | `interrupted()` is created before the backend starts; the service-owner watch is added inside the operation; same arguments to the backend. |
| I19 | The service-owner watch and the context end when the race ends (difference 3). |
| I20, I21 | Result check inside the mapping `try`; `toCallError` has the same branches. |
| O1 | Deleted (difference 4). O2-O4, O7, O8, O11, O12 unchanged. |
| O5, O6, O9, O10 | Same order: `cycle`, `busy` (skipped when `unlimited`), `timeout` (`deadlineMs` first), `cancelled`. |
| O13-O19 | Slot always taken; one controller; registry, target, owner, timer and quit watches with the same reasons. The target watch is added before the owner watch, both after the creation-time owner watch. |
| O20-O24 | Nested entry, service-owner watch outside `toOpenError`, re-authorization right before dispatch, mapping and outcome check unchanged. |
| O25 | One `dispose()`. |
| H1 | Deleted (difference 4). H2-H6 unchanged; H11 deleted (dead). |
| H7-H10 | `cycle`, `timeout`, `cancelled`; the deadline is cleared when establishment ends. |
| H12-H16 | Owner and registry watches last until the channel closes; the race listener is added after `openChannel`; `toChannelError` has the same branches. |

Differences seen, none observable: the deadline timer of `open` is started before the registry and window watches instead of after them, and
the race listener of a channel is now removed on dispose.

## Test results

Run with `npm run test:ui -- --area capabilities/module-service --test capability` (the area is the folder of the module).

| Test | Before | After |
|---|---|---|
| a board service opens a page through an open capability | failed: "Capability provider response was malformed." | passed |
| capability limits: cycle, timeout, busy, slots released (guard) | passed | passed |

The fixture service uses `persephone.getCapability`, the service host's name for it.


`npm run typecheck` and `npm run lint` report errors only in `src/main/tor-torrc.ts` and `src/main/path-watch-service.ts`, which this task
does not touch. The strictNullChecks gate and the describe-tables check, run on their own, pass.
