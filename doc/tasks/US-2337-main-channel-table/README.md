# US-2337: Generic main-owned channel table; audio and terminal configure it

**Epic:** [EPIC-237](../../epics/EPIC-237.md) (second of three; after US-2336, before US-2338)
**Finding:** BRT-3 in [03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md); roadmap item 1.4 of the
[2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (§3.4, guardrails 8 and 9).
**Status:** Planned

## Goal

Extract what `TerminalService` copied from `AudioService` into three owners: one `abortable(promise, signal)` in
`src/shared/`, one generic `MainChannelTable<R>` in `src/main/` (the live channel records of one main-owned backend),
and one exported `assertCallerUses(bound, message?)` in `capability-router.ts`. `AudioService` and `TerminalService`
configure the table and keep only their window / process logic and their own close messages. Nothing a board or agent
can observe changes.

## Background

### What is duplicated today (verified by symbol, not line number)

| Rule | `terminal-service.ts` | `audio-service.ts` |
|---|---|---|
| Abort race | `withAbort`: rejects synchronously when already aborted, re-checks `signal.aborted` after subscribing (dead: `addEventListener` is synchronous), no double-settle guard | `withAbort`: `settled` guard, aborted check before subscribing |
| Channel record envelope | `TerminalChannelRecord`: `closed`, `listeners`, `ports`, `removeOwnerListener`, `signal`, `abort` | `ChannelRecord`: `closed`, `listeners`, `ports`, `removeOwnerListener`, `cancelOwner`, `owner`, `invocation` |
| `onClose(listener) => unsubscribe` idiom | end of `openChannel` | end of `openCapabilityChannel` and again in `openMuteChannel` (its own `closed` / `listeners` / `finish`) |
| Quota | per `boardKey` (provider id, or `"platform"`) against `MAX_SERVICE_CHANNELS_PER_BOARD`, and total against `MAX_SERVICE_CHANNELS_PER_SERVICE`; both include pending opens (`pendingByBoard`, `pendingOpens`); released twice with the same three lines | records whose delivery owner (webContents / service process) OR caller key (`kind:provider`, or `kind`) matches, against `MAX_SERVICE_CHANNELS_PER_BOARD`; pending opens NOT counted; no service total |
| Owner-gone watch | `delivery.process.onExit` vs `onWebContentsGone(..., { events: ["destroyed", "render-process-gone"] })` | `owner.onExit` vs `onWebContentsGone(contents, cancel)` (default events, including `did-navigate`) |
| Re-authorize on `capabilityRegistry.onChange` | `initialize` / `dispose` add and remove the listener | `initialize` adds it once (`initialized` flag), `dispose` never removes it |
| "caller declared `uses` X@1 and a service caller may start services" | `authorize`, literal `PLATFORM_TERMINAL_CAPABILITY_ID` and `1` | `authorize`, literal `PLATFORM_AUDIO_CAPABILITY_ID` and `1` |

The general form of the last rule already exists in `CapabilityRouter.authorize` (private, in `capability-router.ts`):
`board?.uses?.some(use => use.id === bound.registration.id && use.version === bound.registration.version)` and
`bound.caller.kind === "board-service" && !board.canStartService`, both throwing `permission-denied` "Capability
permission denied.". Each backend has already proved `bound.registration.id` / `.version` equal the literal id and `1`
on the line above (`bound.registration.id !== PLATFORM_*_CAPABILITY_ID || version !== 1 || origin !== "platform"`), so
calling the router's form with `bound.registration` is equivalent.

### How the router and the services interact (must stay as is)

- `CapabilityRouter.invokeChannel` registers its own `capabilityRegistry.onChange` listener per open call and aborts
  `invocation.controller` with the authorization error. It removes that listener in `cleanup`, which it passes to
  `channel.onClose(cleanup)` once the backend returned the channel (or calls directly on failure).
- The services' own re-authorize listeners are registered at `initialize()` (app start), so they sit before every
  per-invocation router listener in `CapabilityRegistry.listeners` (a `Set`, insertion order). On a revoke the service
  loop runs first, finishes the record with its own code and message (`permission-denied`, "Terminal permission was
  revoked." / `errMessage(error, "Audio permission was revoked.")`), which fires the record's `onClose` listeners, which
  includes the router's `cleanup`, which unsubscribes the router listener. `Set` iteration skips a deleted entry, so the
  router listener never runs and never aborts the controller: the service's code and message win. While an open is
  still pending (no record yet, or terminal before `ensureHost` returns) only the router listener exists and its
  authorization error becomes the abort reason. **The table must keep this exact timing**: its registry listener is
  subscribed in `start()` called from the service's `initialize()`, never lazily on first channel.
- A record's `onClose` listeners fire **after** the record leaves the live map and **after** the backend's effects.

### Owners (guardrail 4)

| Rule | Owner | Reuses |
|---|---|---|
| "this abort rejects with the signal's reason; settle once" | `src/shared/abortable.ts` (new), beside `pending-requests.ts` | `codedError` from `src/shared/coded-error.ts` |
| Live channel records of one main-owned backend: quota reservation, finish once, `onClose`, owner-gone watch, abort wiring, re-authorize loop | `src/main/main-channel-table.ts` (new) | `onWebContentsGone` (`webcontents-lifetime.ts`), `ChannelDelivery` (`channel-delivery.ts`), `capabilityRegistry.onChange` |
| "board caller declared this registration's use; a board-service caller may start services" | `capability-router.ts` `assertCallerUses` (exported, existing rule) | `capabilityRegistry.board` |
| What each close means (`close-session`, `CLOSE_CHANNEL`, `ready` rejection, ports, idle window) | `terminal-service.ts` / `audio-service.ts` | `table.finish(record, effects)` |
| Resumable open / detach (`isResumableOpen`, `shouldDetach`, release registration) | US-2336's `src/main/capability-resume/` (assumed `resumable-open.ts`) | unchanged by this task |

**Dependency on US-2336.** US-2336 moves `isResumableOpen` / `shouldDetach` / the release helper from
`src/main/terminal-resume.ts` into `src/main/capability-resume/` (assumed `resumable-open.ts`, names `isResumableOpen`
and `shouldDetach`; the release helper may be renamed) and deletes `terminal-resume.ts`. This plan is written against
that state: where the "before" snippets below show `import ... from "./terminal-resume"`, the implementer will find the
US-2336 import instead, and keeps whatever names US-2336 settled on. Do not start this task before US-2336 is staged.

## Design decisions

### 1. `abortable(promise, signal)` semantics

```ts
// src/shared/abortable.ts
import { codedError } from "./coded-error";

/**
 * Races `promise` against `signal`: rejects with `signal.reason` (or a coded "cancelled") when the signal aborts
 * first, otherwise follows `promise`. Settles once and always detaches its abort listener.
 */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        promise.catch(() => undefined); // The source is abandoned; its later rejection must not surface as unhandled.
        return Promise.reject(signal.reason ?? codedError("cancelled"));
    }
    return new Promise<T>((resolve, reject) => {
        let settled = false;
        const settle = (complete: () => void): void => {
            if (settled) return;
            settled = true;
            signal.removeEventListener("abort", onAbort);
            complete();
        };
        const onAbort = (): void => settle(() => reject(signal.reason ?? codedError("cancelled")));
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then((value) => settle(() => resolve(value)), (error: unknown) => settle(() => reject(error)));
    });
}
```

Why this one for all callers (`ensureHost` awaits `this.ready`; `ensureWindow` awaits `readyPromise` and
`Promise.race([readyPromise, timeout])`; `openCapabilityChannel` awaits the channel `ready`):

- **Settle-once guard** (audio's): the source promise and the abort can both fire in the same turn; the guard makes the
  first one win. Terminal's version had no guard (benign only because `reject`/`resolve` are idempotent).
- **Already aborted: reject without subscribing** (both copies agree observably: a rejected promise carrying
  `signal.reason ?? codedError("cancelled")`). Terminal's post-subscribe `if (signal.aborted) onAbort()` is dead code
  (`addEventListener` is synchronous) and is dropped.
- **Callback-style settle instead of `error !== undefined`**: both copies decide "reject vs resolve" with
  `error !== undefined`, so a source that rejects with `undefined` would resolve with `undefined`. The `settle(() => ...)`
  form removes that corner without changing any current caller (all reject with coded errors).
- The `promise.catch(() => undefined)` on the pre-aborted path is the one addition: `this.ready` (terminal) and
  `readyPromise` (audio) are shared promises; abandoning them without a handler lets a later host-exit rejection become
  an unhandled rejection. It cannot change a result.

### 2. `MainChannelTable<R>` (name kept from the report)

One job: the live channel records of one main-owned backend. Records are backend types with an `id`; the table keeps its
own envelope (`closed`, `listeners`, caller key/owner, unsubscribers) in a private entry, so the backends' record types
lose `closed`, `listeners`, `removeOwnerListener`, `signal`/`abort`, `cancelOwner`, `owner`, `invocation`, `boardKey`,
`delivery` (all only existed to feed the copied machinery).

**Quota expresses each backend's rule through one shape.** A caller is `{ key: string; owner?: object }`. A live or
pending entry **matches** a requesting caller when `entry.key === caller.key` or (`caller.owner !== undefined` and
`entry.owner === caller.owner`). Options: `perCaller`, optional `perService`, `countPending`, `busyMessage`.

- Terminal: caller `{ key: boardKey }` (no owner), `perCaller = MAX_SERVICE_CHANNELS_PER_BOARD`,
  `perService = MAX_SERVICE_CHANNELS_PER_SERVICE`, `countPending: true`. Count = live + pending entries with the same
  key; total = live + pending. Identical to `boardCount + pendingByBoard >= 16 || channels.size + pendingOpens >= 128`.
- Audio: caller `{ key: callerKey, owner: deliveryOwner(delivery) }`, `perCaller = MAX_SERVICE_CHANNELS_PER_BOARD`, no
  `perService`, `countPending: false`. Count = live entries matching by owner OR key. Identical to today's filter.
- The two key formulas stay different and stay in their backends (terminal: provider id or `"platform"`; audio:
  `kind:provider` or `kind`). Unifying them would change counting.

**Reservation.** `reserve(caller)` runs the quota check (throws `codedError("busy", busyMessage)`) and records a pending
entry; it returns a `ChannelReservation` whose `release()` is idempotent. `add(record, { reservation, ... })` moves the
reservation to a live entry (live entry added, then reservation released, as both backends do today); a reservation
that was never added is released by the caller (`finally` in terminal, the existing catch in audio). This replaces
terminal's `reserved` flag and its two copies of the release.

**`finish(record, effects?)` runs once.** First call: mark closed; remove the abort listener and owner-gone watch; run
`effects()` (the backend's close side effects); remove the record from the live map; fire the `onClose` listeners;
return `true`. Later calls return `false` and run nothing. The backend gets "I was the one that finished it" from the
boolean (audio uses it to reject `ready` and tear down an idle window only once).

**Hook ordering versus today.**

- Audio `finishChannel` today: closed, remove abort, remove owner watch, clear ready timer, notify window, close ports,
  delete from map, fire listeners, reject `ready`, `destroyIdleWindow`. New: the table does closed / remove abort /
  remove owner watch, then the effects callback (clear timer, notify window, close ports), delete, listeners; the
  backend then rejects `ready` and calls `destroyIdleWindow` after `finish` returned `true`. Same order.
- Terminal `close` today: post `close-session`, close ports, then the `finish` steps (remove abort, remove owner watch,
  delete, listeners). New: remove abort / owner watch first, then post `close-session` and close ports, delete,
  listeners. The only reorder is "unsubscribe before the synchronous effects"; the effects (`postMessage`,
  `port.close`) cannot synchronously raise an abort or owner-gone event, so it is unobservable.
- A re-entrant `finish` from inside `effects` or an `onClose` listener returns `false` (closed is set first), as
  `if (record.closed) return` does today.

**Detach stays distinct from close.** The table has no "close" concept, only `finish`. Terminal keeps its two methods:
`close(record, code, message)` = `finish` with effects (post `close-session`, close ports); `detach(record)` = `finish`
with an effect that only closes any untransferred ports and never posts `close-session`. See Concerns for the one
tiny unification in the detach path.

**`delivery` owner watch.** `binding.delivery` plus `onOwnerGone(record, owner)` where `owner` is `"service"` (process
`onExit`) or `"window"` (`onWebContentsGone`), and `goneEvents` passed through to `onWebContentsGone` (terminal passes
`["destroyed", "render-process-gone"]`, audio omits it and keeps the default set). Each backend keeps its own reaction:
terminal `service` closes "Terminal owner exited."; terminal `window` detaches when resumable, else closes "Terminal
owner was closed."; audio cancels in both cases.

**Re-authorize loop.** `start()` (idempotent) subscribes to `capabilityRegistry.onChange` and, for each live record
snapshot not finished meanwhile, calls `options.authorization.check(record)` and on a throw `onDenied(record, error)`.
`stop()` unsubscribes. Terminal calls `start()` / `stop()` from `initialize()` / `dispose()` as today. Audio calls
`start()` from `initialize()` (its `initialized` guard stays) and never `stop()`, as today.

### 3. `assertCallerUses`

Exported from `capability-router.ts`, used by `CapabilityRouter.authorize`, `TerminalService.authorize`,
`AudioService.authorize`. It returns the board snapshot so audio can read `board.permissions` without a second lookup;
it returns `undefined` for callers without a provider (platform, agent), for which the router's check never applied.
Each backend passes its own denial message; the default is the router's existing text.

### 4. Audio's `pendingOpens` stays (the table's reservations do not replace it)

`pendingOpens` has three jobs: gate `destroyIdleWindow()` while a channel open is in flight, and while `getDevices()` /
`callDevices()` run (those are not channels, so they never reserve a quota slot), and nothing else. The table's
reservation count cannot replace it: it excludes devices calls and, with `countPending: false`, it is not even read.
Audio therefore keeps the counter exactly as today and also takes a reservation in `openCapabilityChannel` (so the
quota check, the live-entry caller key and the owner are all the table's). `destroyIdleWindow` reads
`this.channels.size` (the table's live count) in place of `Map.size`.

## Implementation plan

### Step 0. Preconditions

- [x] US-2336 is staged (`src/main/capability-resume/` holds `isResumableOpen`, `shouldDetach`, the release helper;
  `terminal-resume.ts` is gone). Re-read `terminal-service.ts` first; line shapes below are from before US-2336 apart
  from the import line.

### Step 1. `src/shared/abortable.ts` (new)

- [x] Create the file with the code in "Design decisions §1".
- [x] `terminal-service.ts`: delete the local `withAbort`; `import { abortable } from "../shared/abortable"`; in
  `ensureHost` replace `await withAbort(this.ready, signal)` with `await abortable(this.ready, signal)`.
- [x] `audio-service.ts`: delete the local `withAbort`; import `abortable`; replace its three uses
  (`ensureWindow` twice: `await withAbort(this.readyPromise, signal)` and
  `await withAbort(Promise.race([this.readyPromise, timeout]), signal)`; `openCapabilityChannel`:
  `await withAbort(ready, invocation.signal)`).

### Step 2. `assertCallerUses` in `src/main/capability-router.ts`

Before (inside `CapabilityRouter.authorize`):

```ts
if ("provider" in bound.caller) {
    const board = capabilityRegistry.board(bound.caller.provider);
    if (!board?.uses?.some((use) => use.id === bound.registration.id && use.version === bound.registration.version)
        || (bound.caller.kind === "board-service" && !board.canStartService)) {
        throw codedError("permission-denied", "Capability permission denied.");
    }
}
```

After: a module-level export placed above `class CapabilityRouter` (it uses only `capabilityRegistry`, `codedError`,
`BoundCapability`, all already in the file):

```ts
type CallerBoard = NonNullable<ReturnType<typeof capabilityRegistry.board>>;

/**
 * Throws `permission-denied` unless a board caller declared `uses` for this registration's id and version, and a
 * board-service caller may start services. Returns the caller's board, or `undefined` for a platform or agent caller
 * (nothing to check). Backends pass their own `message`; they keep their extra checks (registration, agent, grants).
 */
export function assertCallerUses(bound: BoundCapability, message = "Capability permission denied."): CallerBoard | undefined {
    if (!("provider" in bound.caller)) return undefined;
    const board = capabilityRegistry.board(bound.caller.provider);
    if (!board?.uses?.some((use) => use.id === bound.registration.id && use.version === bound.registration.version)
        || (bound.caller.kind === "board-service" && !board.canStartService)) {
        throw codedError("permission-denied", message);
    }
    return board;
}
```

and in `authorize`, in the same position (after the `untrusted` check, before the agent check), `assertCallerUses(bound);`.

### Step 3. `src/main/main-channel-table.ts` (new): full interface

```ts
import { codedError } from "../shared/coded-error";
import { capabilityRegistry } from "./capability-registry";
import type { ChannelDelivery } from "./channel-delivery";
import { onWebContentsGone, type WebContentsGoneEvent } from "./webcontents-lifetime";

/** Who a channel counts against: entries match on `key`, or on `owner` when the request names one. */
export interface ChannelCaller { readonly key: string; readonly owner?: object }

export interface MainChannelTableOptions<R extends { readonly id: string }> {
    /** Omit for a table with no limits (audio's `muteApp` channels). */
    readonly quota?: {
        /** Max entries matching one caller (live, plus pending when `countPending`). */
        readonly perCaller: number;
        /** Max entries in the table (live, plus pending when `countPending`). */
        readonly perService?: number;
        /** Whether reservations that are not yet records count toward the limits. */
        readonly countPending: boolean;
        /** Message of the `busy` error, unchanged from the backend's current text. */
        readonly busyMessage: string;
    };
    /** Re-run on every capability registry change for each live record; omit for no loop. */
    readonly authorization?: {
        readonly check: (record: R) => void;
        readonly onDenied: (record: R, error: unknown) => void;
    };
}

export interface ChannelReservation {
    readonly caller: ChannelCaller;
    /** Idempotent; a reservation turned into a record by `add` is already released. */
    release(): void;
}

export interface MainChannelBinding<R> {
    /** Required with a `quota`: the live entry inherits the reserved caller, and the reservation is released. */
    readonly reservation?: ChannelReservation;
    /** The invocation signal; `onAbort` runs when it aborts before the channel finishes. */
    readonly signal: AbortSignal;
    readonly onAbort: (record: R) => void;
    /** Owner-gone watch; omit for channels that end through their own port. */
    readonly delivery?: ChannelDelivery;
    /** Passed to `onWebContentsGone`; omit for its default set (includes `did-navigate`). */
    readonly goneEvents?: readonly WebContentsGoneEvent[];
    readonly onOwnerGone?: (record: R, owner: "service" | "window") => void;
}

export interface MainChannelHandle {
    /** `listener` runs once when the channel finishes (immediately if it already has); returns an unsubscribe. */
    readonly onClose: (listener: () => void) => () => void;
}

export class MainChannelTable<R extends { readonly id: string }> {
    constructor(options?: MainChannelTableOptions<R>);
    /** Live records. */
    get size(): number;
    get(id: string): R | undefined;
    /** Snapshot of the live records. */
    records(): R[];
    /** Quota check plus a pending entry. Throws `busy`. Without a `quota` it never throws. */
    reserve(caller: ChannelCaller): ChannelReservation;
    /**
     * Registers a live record (abort wiring, owner watch), then releases `binding.reservation`.
     * The caller has already checked `signal.aborted` synchronously (neither backend awaits between that check and `add`).
     */
    add(record: R, binding: MainChannelBinding<R>): MainChannelHandle;
    /**
     * Ends the record exactly once: closed, abort and owner watch removed, `effects()`, removed from the map,
     * `onClose` listeners fired. Returns false (and runs nothing) when it was already finished.
     */
    finish(record: R, effects?: () => void): boolean;
    /** Subscribes the re-authorize loop to `capabilityRegistry.onChange`; idempotent. */
    start(): void;
    stop(): void;
}
```

Implementation notes (write it this way):

- Private `entries = new Map<string, Entry<R>>()` (live), `pending = new Set<ChannelReservation>()`. `Entry` =
  `{ record, caller?: ChannelCaller, closed: boolean, listeners: Set<() => void>, stop: () => void }` where `stop`
  removes the abort listener and the owner watch.
- `reserve`: if `quota`, compute `matches = (c) => c.key === caller.key || (caller.owner !== undefined && c.owner === caller.owner)`;
  `count = live entries with entry.caller && matches(entry.caller)` plus, when `countPending`, `pending` matching;
  `total = entries.size` plus, when `countPending`, `pending.size`; throw `codedError("busy", quota.busyMessage)` when
  `count >= perCaller || (perService !== undefined && total >= perService)`. Then add a reservation object to
  `pending`; its `release` deletes it from `pending` (idempotent).
- `add`: build the entry (`caller = binding.reservation?.caller`), `entries.set(record.id, entry)`, release the
  reservation, `signal.addEventListener("abort", () => binding.onAbort(record), { once: true })`, owner watch:
  `delivery.kind === "service" ? delivery.process.onExit(() => onOwnerGone(record, "service")) : onWebContentsGone(delivery.webContents, () => onOwnerGone(record, "window"), goneEvents ? { events: goneEvents } : undefined)`.
  `entry.stop` removes both. Return `{ onClose }` closing over the entry: `if (entry.closed) { listener(); return () => undefined; } entry.listeners.add(listener); return () => { entry.listeners.delete(listener); };` (arrow property, so it can be returned as `onClose: handle.onClose`).
- `finish`: as in "Hook ordering"; look up `entries.get(record.id)`, return `false` when missing or `entry.closed`.
- `start`: `this.stopWatching ??= capabilityRegistry.onChange(() => { for (const record of this.records()) { if (!this.entries.has(record.id)) continue; try { check(record); } catch (error) { onDenied(record, error); } } })`, only when `options.authorization` is set. `stop` calls and clears it.

### Step 4. `src/main/terminal-service.ts`

**Imports.** Add `abortable`, `MainChannelTable`, `assertCallerUses` (value import from `./capability-router`; today the
file imports only the `BoundCapability` type from it). Remove `capabilityRegistry` (the table and
`assertCallerUses` own its uses), `onWebContentsGone`, and `ChannelDelivery` if nothing else references it. Keep the
`MAX_SERVICE_CHANNELS_*` imports (the configuration stays in the backend). Keep `deliverConsumerPort`, and the
US-2336 imports of `isResumableOpen` / `shouldDetach` / the release helper.

**Record and table.**

Before:

```ts
interface TerminalChannelRecord {
    id: string; boardKey: string; delivery: ChannelDelivery; ports: MessagePortMain[]; signal: AbortSignal;
    abort: () => void; removeOwnerListener: () => void; closed: boolean; listeners: Set<() => void>;
    bound: BoundCapability; caller: CapabilityCallerIdentity; reauthorize: () => void; resumable: boolean;
}
...
private readonly channels = new Map<string, TerminalChannelRecord>();
private readonly pendingByBoard = new Map<string, number>();
private pendingOpens = 0;
private removeRegistryListener: (() => void) | undefined;
```

After:

```ts
interface TerminalChannelRecord {
    id: string;
    ports: MessagePortMain[];
    bound: BoundCapability;
    caller: CapabilityCallerIdentity;
    reauthorize: () => void;
    /** The session outlives this channel: a frame loss detaches instead of killing the pty. */
    resumable: boolean;
}
...
private readonly channels = new MainChannelTable<TerminalChannelRecord>({
    quota: { perCaller: MAX_SERVICE_CHANNELS_PER_BOARD, perService: MAX_SERVICE_CHANNELS_PER_SERVICE, countPending: true,
        busyMessage: "Too many terminal sessions are open." },
    authorization: {
        check: (record) => { record.reauthorize(); this.authorize(record.bound, record.caller); },
        onDenied: (record) => this.close(record, "permission-denied", "Terminal permission was revoked."),
    },
});
```

**`initialize` / `dispose`.** `initialize`: `this.disposed = false; this.channels.start();` (drop `removeRegistryListener`).
`dispose`: `this.disposed = true; this.channels.stop();`; the final loop becomes
`for (const record of this.channels.records()) this.close(record, "handler-closed", "Terminal service is shutting down.");`.
The `exit` handler loop in `ensureHost` becomes `for (const record of this.channels.records()) this.close(record, "handler-closed", "Terminal host exited.");`.

**`openChannel`.** Before (the quota block through the end, abridged to the parts that change):

```ts
const boardCount = [...this.channels.values()].filter((record) => record.boardKey === boardKey).length;
if (boardCount + (this.pendingByBoard.get(boardKey) ?? 0) >= MAX_SERVICE_CHANNELS_PER_BOARD
    || this.channels.size + this.pendingOpens >= MAX_SERVICE_CHANNELS_PER_SERVICE) throw codedError("busy", "Too many terminal sessions are open.");
this.pendingOpens++;
this.pendingByBoard.set(boardKey, (this.pendingByBoard.get(boardKey) ?? 0) + 1);
let reserved = true;
try {
    ... const record: TerminalChannelRecord = { id, boardKey, delivery, ports: [...], signal, abort: () => {...}, removeOwnerListener: () => undefined, closed: false, listeners: new Set(), ... };
    record.removeOwnerListener = delivery.kind === "service" ? delivery.process.onExit(...) : onWebContentsGone(..., { events: ["destroyed", "render-process-gone"] });
    invocation.signal.addEventListener("abort", record.abort, { once: true });
    this.channels.set(id, record);
    this.pendingOpens--; ...remainingBoardOpens...; reserved = false;
    if (invocation.signal.aborted) throw codedError("cancelled");
    try { ... } catch (error) { this.close(record, "handler-closed", "Terminal channel setup failed."); ...; throw error; }
    return { channelId: id, onClose: (listener) => {...} };
} finally { if (reserved) { ...release... } }
```

After:

```ts
const boardKey = bound.caller.kind === "board-page" || bound.caller.kind === "board-service" ? bound.caller.provider : "platform";
const reservation = this.channels.reserve({ key: boardKey }); // throws busy "Too many terminal sessions are open."
try {
    const { generation, process: hostProcess } = await this.ensureHost(invocation.signal);
    reauthorize();
    if (invocation.signal.aborted) throw codedError("cancelled");
    const id = randomUUID();
    const channelPorts = new MessageChannelMain();
    const record: TerminalChannelRecord = { id, ports: [channelPorts.port2], bound, caller: invocation.caller, reauthorize, resumable: resume !== undefined };
    const channel = this.channels.add(record, {
        reservation, signal: invocation.signal, delivery, goneEvents: ["destroyed", "render-process-gone"],
        onAbort: () => {
            if (shouldDetach(record.resumable, invocation.signal.reason)) this.detach(record);
            else this.close(record, "cancelled", "Terminal request was cancelled.");
        },
        onOwnerGone: (_record, owner) => {
            if (owner === "window" && record.resumable) this.detach(record);
            else this.close(record, "handler-closed", owner === "service" ? "Terminal owner exited." : "Terminal owner was closed.");
        },
    });
    try {
        reauthorize();
        deliverConsumerPort(delivery, id, channelPorts.port1);
        /* US-2336 release registration, unchanged */
        ... hostProcess.postMessage(request, [channelPorts.port2]);
        record.ports = [];
    } catch (error) {
        this.close(record, "handler-closed", "Terminal channel setup failed.");
        try { channelPorts.port1.close(); channelPorts.port2.close(); } catch { /* A port may have transferred already. */ }
        throw error;
    }
    return { channelId: id, onClose: channel.onClose };
} finally { reservation.release(); }
```

The deleted `if (invocation.signal.aborted) throw codedError("cancelled")` that followed `channels.set` was unreachable
(no `await` between the identical check above it and `set`); the table's contract states that the caller checked.

**`close` / `finish` / `detach`.**

Before: `close` (`if closed return; post close-session; close ports; this.finish(record)`) and `finish` (the closed /
listener / map steps).

After:

```ts
private close(record: TerminalChannelRecord, code: string, message: string): void {
    this.channels.finish(record, () => {
        try { this.process?.postMessage({ type: "close-session", generation: this.generation, channelId: record.id, reason: { code, message } } satisfies TerminalHostRequest); } catch { /* Host may be exiting. */ }
        this.closePorts(record);
    });
}

/** The session lives on (take-over, or the page's frame went away): end the record without telling the host to close it. */
private detach(record: TerminalChannelRecord): void {
    this.channels.finish(record, () => this.closePorts(record));
}

private closePorts(record: TerminalChannelRecord): void {
    for (const port of record.ports) { try { port.close(); } catch { /* Port already closed. */ } }
}
```

The host message handlers: `session-detached` and `session-closed` use `this.channels.get(message.channelId)` then
`this.detach(record)` (ports are already `[]` once the open reached the host); `host-error` stays
`this.close(record, message.error.code, message.error.message)`.

**`authorize`.** Before: literal id / `!("provider" in …)` / `capabilityRegistry.board(...)` / `uses.some(...)` block.
After:

```ts
private authorize(bound: BoundCapability, caller: CapabilityCallerIdentity): void {
    if (bound.registration.id !== PLATFORM_TERMINAL_CAPABILITY_ID || bound.registration.version !== 1 || bound.registration.origin !== "platform" || caller.kind === "agent") throw codedError("permission-denied");
    if (bound.caller.kind === "platform") return;
    if (!assertCallerUses(bound, "The board is not trusted to use the terminal provider.")) throw codedError("permission-denied");
}
```

(`undefined` here means a caller with no provider that is not platform, i.e. an agent: plain `permission-denied`, as the
old `!("provider" in bound.caller)` line did.)

### Step 5. `src/main/audio-service.ts`

**Imports.** Add `abortable`, `MainChannelTable`, `assertCallerUses` (value import from `./capability-router`; the file
imports types from it today). Remove `onWebContentsGone`, `ServiceProcessPort` (the `owner` field goes). Keep
`capabilityRegistry` (still used by `callDevices` and `openMuteChannel`), `deliveryOwner`, `deliverConsumerPort`,
`MAX_SERVICE_CHANNELS_PER_BOARD`, `BoardGrant`, `errMessage`.

**Record and tables.**

```ts
interface ChannelRecord {
    id: string;
    bound: BoundCapability;
    source?: "microphone" | "computer";
    method: "capture" | "play";
    controller: AbortController;
    readyResolve: () => void;
    readyReject: (error: unknown) => void;
    ready: Promise<void>;
    readyTimer: ReturnType<typeof setTimeout>;
    ports: MessagePortMain[];
}
interface MuteRecord { id: string; port: MessagePortMain; release: () => void }
...
private readonly channels = new MainChannelTable<ChannelRecord>({
    quota: { perCaller: MAX_SERVICE_CHANNELS_PER_BOARD, countPending: false, busyMessage: "The audio consumer has reached its channel limit." },
    authorization: {
        check: (record) => this.authorize(record.bound, record.source),
        onDenied: (record, error) => this.finishChannel(record, "permission-denied", errMessage(error, "Audio permission was revoked."), true),
    },
});
private readonly muteChannels = new MainChannelTable<MuteRecord>();
```

(`closed`, `listeners`, `cancelOwner`, `removeOwnerListener`, `owner`, `invocation` leave the record; `controller` and
`method` are not touched by this task.)

**`initialize`.** Before: `capabilityRegistry.onChange(() => { for (const record of this.channels.values()) { try { this.authorize(...) } catch ... } })`.
After: `this.channels.start();` inside the existing `if (this.initialized) return; this.initialized = true;` guard.

**`handleControlMessage`.** `channel-ready`: `if (!record || record.closed) return;` becomes `if (!record) return;` (a finished
record is no longer in the map).

**`openCapabilityChannel`.** Before: `deliveryOwner(delivery)` + `callerKey` + the `[...this.channels.values()].filter(...)`
count with `item.owner === owner || itemCallerKey === callerKey` + `this.pendingOpens++`. After:

```ts
const callerKey = "provider" in bound.caller ? `${bound.caller.kind}:${bound.caller.provider}` : bound.caller.kind;
const reservation = this.channels.reserve({ key: callerKey, owner: deliveryOwner(delivery) }); // throws busy "The audio consumer has reached its channel limit."
this.pendingOpens++;
let openedWindow: { window: BrowserWindow; generation: number };
try {
    openedWindow = await this.ensureWindow(invocation.signal);
    if (...) throw codedError("cancelled");
    this.authorize(bound, captureSource);
    reauthorize();
} catch (error) {
    reservation.release();
    this.pendingOpens--;
    this.destroyIdleWindow();
    throw error;
}
```

Then the record is created without `owner` / `invocation` / `closed` / `listeners` / `cancelOwner` /
`removeOwnerListener`, and registered:

```ts
const channel = this.channels.add(record, {
    reservation, signal: invocation.signal, delivery,
    onAbort: () => this.finishChannel(record, "cancelled", "Audio capture was cancelled.", true),
    onOwnerGone: () => this.finishChannel(record, "cancelled", "Audio capture was cancelled.", true),
});
this.pendingOpens--;
```

(replacing `this.channels.set`, the `cancel` closure, `addEventListener`, and the `"mainFrame" in owner` branch; the
default gone-event set is kept by not passing `goneEvents`.) In the `try` / `catch` / `finally`: `withAbort` becomes
`abortable`; the success return becomes `return { channelId, onClose: channel.onClose };`; the `catch` stays
(`this.finishChannel(record, code ?? "handler-closed", errMessage(...), true); throw error;`); the two `!established`
cleanup lines in `finally` (remove abort listener, remove owner listener) are deleted because `finishChannel` already
does both, leaving `clearTimeout(record.readyTimer); record.ports = [];`. The `established` flag then has no reader and is
removed.

**`finishChannel` and `destroyIdleWindow`.**

```ts
private finishChannel(record: ChannelRecord, code: string, message: string, notifyWindow: boolean): void {
    const finished = this.channels.finish(record, () => {
        clearTimeout(record.readyTimer);
        if (notifyWindow && this.window && !this.window.isDestroyed()) {
            try { this.window.webContents.send(CLOSE_CHANNEL, { channelId: record.id, code, message }); }
            catch { /* The window may be closing; its port will close with it. */ }
        }
        for (const port of record.ports) { try { port.close(); } catch { /* port may already be transferred */ } }
    });
    if (!finished) return;
    record.readyReject(codedError(code, message));
    this.destroyIdleWindow();
}
```

`destroyIdleWindow` keeps `this.channels.size || this.pendingOpens` (now the table's `size` getter). `failWindow`
and `dispose` loops use `this.channels.records()` instead of `[...this.channels.values()]`.

**`openMuteChannel`** (third spelling of the idiom). Replace the local `listeners` / `closed` / `finish` with the second
table. Before: `const listeners = new Set(); let closed = false; let release = ...; const finish = () => {...}; ...; this.muteChannels.add(finish); release = globalMuteService.acquire(...); invocation.signal.addEventListener("abort", finish, { once: true }); ... return { channelId, onClose: (listener) => {...} }`.
After:

```ts
const record: MuteRecord = { id: channelId, port, release: () => undefined };
const finish = (): void => this.finishMute(record);
const channel = openElectronServiceChannel(port, "capability", finish);
channel.onMessage((value) => {
    if ((value as { type?: unknown } | null)?.type !== "release") return;
    record.release();
    try { channel.send({ type: "released" }); } catch { /* Disconnected. */ }
    channel.close();
});
const board = ...; const label = ...;
const handle = this.muteChannels.add(record, { signal: invocation.signal, onAbort: finish });
record.release = globalMuteService.acquire(label, () => { channel.close({ code: "overridden", message: "Mute was released." }); });
try {
    reauthorize();
    if (invocation.signal.aborted) throw codedError("cancelled");
    deliverConsumerPort(delivery, channelId, consumer);
    if (invocation.signal.aborted) throw codedError("cancelled");
    return { channelId, onClose: handle.onClose };
} catch (error) { finish(); try { consumer.close(); } catch { /* Transferred. */ } throw error; }
```

with a private method (the effects run once; table does the abort-listener removal and listener firing):

```ts
private finishMute(record: MuteRecord): void {
    this.muteChannels.finish(record, () => {
        record.release();
        try { record.port.close(); } catch { /* Already closed. */ }
    });
}
```

`dispose`: `for (const close of [...this.muteChannels])` becomes `for (const record of this.muteChannels.records()) this.finishMute(record);`.
The mute table has no quota, no authorization loop and no owner watch (it ends through its port and the router's
abort, exactly as today); it is not counted by `destroyIdleWindow` (it reads only `this.channels`). The
`muteChannels` field type changes from `Set<() => void>` to the table.

**`authorize`.** Before: literal id, agent check, platform return, `!("provider" in …)`, `board` lookup + `uses.some`.
After:

```ts
private authorize(bound: BoundCapability, source?: "microphone" | "computer"): void {
    if (bound.registration.id !== PLATFORM_AUDIO_CAPABILITY_ID || bound.registration.version !== 1 || bound.registration.origin !== "platform") throw codedError("permission-denied");
    if (bound.caller.kind === "agent") throw codedError("permission-denied");
    if (bound.caller.kind === "platform") return;
    const board = assertCallerUses(bound, "The board is not trusted for audio.");
    if (!board) throw codedError("permission-denied");
    if (source === "microphone" && !BoardGrant.from(board.permissions).allows("microphone")) throw codedError("permission-denied", "Microphone permission is required.");
    if (source === "computer" && !BoardGrant.from(board.permissions).allows("computerAudio")) throw codedError("permission-denied", "Computer audio permission is required.");
}
```

### Step 6. Router `authorize`

Apply Step 2's replacement (kept in one commit with Step 2).

### Step 7. Verify

- [x] `npm run typecheck` and `npm run lint` (import zones: `audio-service` / `terminal-service` now take a value
  import from `capability-router`; `capability-router` does not import either service, only types through the backend
  registry, so no cycle is introduced. If lint reports a cycle, stop and report; do not use `await import()`).
- [ ] Live checks per Acceptance criteria (this repo's Codex cannot launch Persephone; checks are the owner's).

## Concerns / decisions

1. **Audio does not count pending opens; the table does not change that.** Audio passes `countPending: false`, so a
   burst of concurrent `capture` opens can briefly exceed 16 for one caller (each passes the check before any is a
   record). Terminal counts them. Making audio count pending opens is a one-word change (`countPending: true`) and a
   **behaviour change** (a race fix: the 17th concurrent open would get `busy` instead of succeeding), not made here.
   Reviewer decision: keep it out of this refactor (recommended) or accept it with an Acceptance-criterion for a burst.
2. **Terminal's owner-gone resumable detach now also closes untransferred ports.** Today the abort-detach closes
   `record.ports` then finishes, but the window-gone-resumable path only finishes (no port close). Both now go through
   `detach`, which closes any remaining ports. Ports are `[]` once the open reached the host, so this only differs when
   the window dies mid-open, where closing the never-sent port is the correct cleanup. No `close-session` is sent in
   either detach path.
3. **Mute channels move onto a second table instance.** This removes the third spelling of the `onClose` idiom. The
   table has no quota, loop or owner watch there, so counting, `destroyIdleWindow` and revoke behaviour are unchanged.
   If the implementer finds this costs more than it saves, leaving `openMuteChannel` as is and noting the remaining copy
   is acceptable; say so in the task notes.
4. **Quota keys stay backend-specific** (terminal provider id; audio `kind:provider`), as does audio's extra owner
   match. This is intentional (limits must count the same way).
5. **`MainChannelTable` is not a protocol.** It holds no wire messages, correlators or error envelopes (guardrail 1);
   backends still send their own close messages (`close-session`, `CLOSE_CHANNEL`).
6. **No bridge change.** `window.persephone` is untouched, so no `BOARD_BRIDGE_VERSION` bump (guardrail 6).
7. **God files shrink** (guardrail 3): `terminal-service.ts` and `audio-service.ts` each lose their copy of the
   envelope, quota, close and registry code; the new module has one job.
8. **No unit tests** (project policy); verification is typecheck, lint and the live checks below.

### Review decisions

1. Audio keeps `countPending: false`; no behaviour change.
2. Accepted: both terminal detach paths go through `detach`, which closes untransferred ports.
3. Accepted: `openMuteChannel` moves onto a second, quota-free table instance as written.

## Acceptance criteria

- [ ] `src/shared/abortable.ts` exists; neither service contains a `withAbort`.
- [ ] `src/main/main-channel-table.ts` exists with the interface above; `TerminalService` and `AudioService` hold no
  `closed` / `listeners` / `removeOwnerListener` record fields, no `pendingByBoard`, and no direct
  `capabilityRegistry.onChange` for channel re-authorization.
- [ ] `assertCallerUses` is exported from `capability-router.ts`, used by `CapabilityRouter.authorize`,
  `TerminalService.authorize` and `AudioService.authorize`; neither service spells a literal id with `uses.some(...)`.
- [ ] Error codes and messages are byte-identical: terminal `busy` "Too many terminal sessions are open.", audio `busy`
  "The audio consumer has reached its channel limit.", terminal `permission-denied` "The board is not trusted to use
  the terminal provider." / "Terminal permission was revoked.", audio "The board is not trusted for audio." /
  "Microphone permission is required." / "Computer audio permission is required.", `handler-closed` "Terminal owner
  exited." / "Terminal owner was closed." / "Terminal host exited." / "Terminal service is shutting down." /
  "Terminal channel setup failed.", `cancelled` "Terminal request was cancelled." / "Audio capture was cancelled.".
- [ ] Quota counting unchanged: terminal per provider key (16) and service total (128), pending included; audio per
  owner-or-key (16), pending excluded. Read-through check of the `reserve` code against both.
- [ ] `npm run typecheck` and `npm run lint` pass.
- [ ] **Live smoke, terminal** (dev Persephone, stop the VM first per the memory-pressure note): open the Terminal
  board, open a session, type a command, resize the pane, close the tab (session ends, no orphan pty); open a session,
  move its page to another window (resume: channel detaches, the session attaches in the new window with replayed
  screen and no `close-session`); open sessions until the per-board limit gives the `busy` text; kill the terminal host
  process in Task Manager and confirm open channels end with "Terminal host exited.".
- [ ] **Live smoke, audio:** from a board with the `microphone` grant open a `capture` channel, receive samples, close it
  (the hidden audio window is destroyed when idle); trigger `muteApp` from a board, confirm global mute is active and a
  second `muteApp` overrides the first with the `overridden` close; revoke the board's microphone grant in the trust
  dialog while capturing and confirm the channel ends with `permission-denied`; `devices` still lists devices and the
  window tears down afterwards.

## Files changed

| File | Change |
|---|---|
| `src/shared/abortable.ts` | New: the one abort race |
| `src/main/main-channel-table.ts` | New: `MainChannelTable<R>`, `ChannelReservation`, `MainChannelBinding`, `MainChannelHandle` |
| `src/main/capability-router.ts` | Export `assertCallerUses`; `authorize` calls it |
| `src/main/terminal-service.ts` | Use `abortable`, the table, `assertCallerUses`; add `detach` / `closePorts`; drop the copied machinery |
| `src/main/audio-service.ts` | Use `abortable`, two tables (channels, mute), `assertCallerUses`; keep `pendingOpens` for the idle window |
| `doc/architecture/key-files.md` | (at `/document` time) one row for `main-channel-table.ts` / `abortable.ts`; note on the two services |
| `doc/tasks/US-2337-main-channel-table/README.md` | This document; progress checklist updates |

## Files that need NO change

- `src/main/terminal-backend.ts`, `src/main/audio-backend.ts`: adapters only; signatures of `call` / `openChannel` /
  `checkChannelArguments` are unchanged.
- `src/main/capability-backend.ts`: `OpenedCapabilityChannel`'s `{ channelId, onClose }` shape is what `handle.onClose`
  returns.
- `src/main/channel-delivery.ts`, `src/main/webcontents-lifetime.ts`: used as is (`onWebContentsGone` already takes
  `events`).
- `src/shared/pending-requests.ts`: `PendingRequests` keeps serving the host-call and devices correlators; it is not
  the abort race (the two share only a file neighbourhood).
- `src/shared/capability-limits.ts`, `src/shared/capability-constants.ts`: limits and ids unchanged.
- `src/main/main-services.ts`: still wires `audioService.initialize/dispose`, `terminalService.initialize/dispose` and
  the two backends.
- `src/main/capability-resume/` and the US-2336 resumable-open module: consumed as is.
- `src/main/board-service-backend.ts`, `src/main/capability-registry.ts`, `src/main/global-mute-service.ts`,
  `src/main/media-grants.ts`, `src/main/audio-capture-state.ts`.
- `src/terminal-host/` (US-2338 owns the session class and `isTerminalSize`; the `validSize` in
  `terminal-service.ts#validateAttach` is also US-2338's).
- Everything under `src/renderer/`, `src/board-shim/`, `src/ipc/`: no `window.persephone` change, no bridge bump.
