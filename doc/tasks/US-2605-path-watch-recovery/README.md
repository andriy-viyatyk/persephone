# US-2605: The path-watch service owns recovery

Epic: [EPIC-280](../../epics/EPIC-280.md). Findings: MAIN2-2 with MAIN2-B1 and MAIN2-B7
([01-main-services.md](../../reviews/code-review-2026-12-24/01-main-services.md)), and the part of MAIN-9
([2026-12-21](../../reviews/code-review-2026-12-21/01-main-services.md)) about flush order and empty batches.

## Goal

A watched file, folder or repository is watched again when it comes back, for every consumer, without a check on a window's
thread and without a synchronous check in main. A deleted target is reported as deleted. A target that cannot be reached
is not reported as deleted.

## Background

### Today (verified in the code)

- `src/main/os/path-watch-service.ts`: one `fs.watch` per watched root (`WatcherRecord`), many subscriptions per watcher. A file
  is watched through its parent folder. A recursive watcher of an ancestor serves every subscription below it.
- When a watcher ends (root renamed or deleted, or an error), `endWatcher` flushes each subscription with
  `ended: "removed" | "error"` and removes it. Nothing in main ever opens it again.
- `src/renderer/api/path-watch.ts` polls with `statSync` on the window's thread (`probeFolder`, `scheduleRetry`), only for
  `recoverRemoved: true` (library, Explorer, Boards panel, script folder watches), and only after `removed`. `error` is final.
- Five consumers drop `ended` when no batch came before (`hasReceivedBatch` / `isEnded`): `FileProvider.watch`,
  `FileWatcher.onFileChange`, `DirectoryWatcher`, `library-service`, `FileTreeProvider.watch`. So MAIN2-B1 is real: the usual first
  event after `rm dist` is swallowed by `FileProvider`, and a page that was marked deleted stays deleted.
- MAIN2-B7: a share that goes away gives an error other than "not found" (measured below), so every consumer stops for good.
- `flushSubscription` awaits up to 1,000 `stat` calls, so a later flush can overtake it. While a move is `begun`, blocked entries
  reschedule the flush and an empty batch is sent on every tick.
- `expireMoveIntent` and the `finish` function of `releaseWatchersInside` call `statSync` in main.
- A successful move leaves the suspended watcher of the old location without a handle for ever (`successfulMoveIds`); subscriptions
  that were not matched dangle.
- `openWatcher` puts the record in the map before `fs.watch`; when `fs.watch` throws, a record without a handle stays and is reused.
- `FileProvider.stat()` already has the "deleted or away" rule for documents (it checks the drive or share root). `SourceSync.probe`
  turns a thrown `stat` into "unknown", so a document on a share that is away is never marked deleted. Keep that; main gets the
  same rule.

### Measured on this Windows (Node 24, throwaway folder)

| Case | What `fs.watch` gives | `stat` |
|------|-----------------------|--------|
| Single watch of `b`, `b` deleted (also: its parent deleted) | child `rename`, then `rename` with the absolute `\\?\...\b` name, repeated until the watcher closes | `ENOENT` at once (no `EPERM`) |
| Single watch of `b`, `b` deleted and made again at once | the same root events; the old handle stays dead and keeps sending them | the new folder |
| Recursive watch of `a`, `a\b` deleted | `change b`, `rename b\f.txt`, `rename b`; made again: `rename b`, `rename b\f.txt`, ... | works |
| Single watch of `b`, `b` renamed | **no event at all** | `ENOENT` |
| Missing drive letter `Q:` | | `ENOENT` for the path **and** for `Q:\` |
| Share that does not exist (`\\localhost\x`) | | `UNKNOWN` for the path and the share root |

A renamed watched root gives no event on Windows. This task does not change that (known limit).

## Design

### 1. Who owns what

| Rule | Owner |
|------|-------|
| Path identity and disk facts, including **deleted or unreachable** (`probePath`) | new `src/main/os/path-watch-paths.ts` |
| When a waiting subscription is checked again (schedule only) | new `src/main/os/path-watch-recovery.ts`, class `PathWatchRecovery` |
| What a subscription knows: `watcherKey` (`""` = waiting), `gone` (target reported or known missing); attach, lose, batches | `path-watch-service.ts` |
| Board keeps `ended` | one option of `subscribe`, `endOnLoss`, set only in `src/main/board-host/rpc/watch.ts` |

The service file must not grow (guardrail 3): the path helpers move out. Check `wc -l` (855 before).

### 2. What a consumer sees

| Event | Batch |
|-------|-------|
| Target deleted, its volume answers | one `{ changes: [{ path, type: "deleted" }] }`, also as the first batch |
| Target cannot be reached (drive or share away, `EPERM`, `EACCES`, any other error) | nothing |
| Target is there again (watcher already open) | `{ changes: [...], rescan: true }` |
| Persephone moved it | the `moved` change as today; no `ended`; the subscription then waits for the old path |
| `ended` | only "no more": `revoked`, or `error` when the subscription could not start (and for `endOnLoss`, as today) |

No empty batch is sent. No consumer counts on empty batches (all of them filter `changes.length === 0 && !rescan`; boards filter by
name).

A folder subscription served by an **ancestor's recursive watcher** whose own folder is deleted needs no recovery: the watcher
lives. It reports `deleted`, sets `gone`, stays attached, and reports `rescan` when an event shows the folder again. A `rename` event of a
folder **above** the target makes the service look at the target (this also covers "the parent was moved away" and "moved back",
where no event names the file).

A file subscription whose parent folder is gone waits for the parent. When the parent is there, the watcher opens, even if the file
is still missing.

A subscription whose target is on a volume that is away **at subscribe time** is accepted and waits (not for boards). This keeps
"watched again when it comes back" for a restored window. A missing target on a reachable volume still rejects, as today.

### 3. New file `src/main/os/path-watch-paths.ts`

Move from the service, unchanged: `originalFs`, `isMissingPathError`, `assertLocalPath`, `assertWatchTarget`, `pathKey`,
`statPath`, `statFileIdentity`, `FileIdentity`, `realpathNative`, `canonicalPath`. Export all. Add:

```ts
/** `missing`: the volume answers and there is nothing. `away`: the drive or share does not answer. */
export type PathProbe =
    | { state: "present"; stats: Stats }
    | { state: "missing" | "unreadable" | "away" };

/** The one rule for deleted versus unreachable. Windows maps a lost network path to ENOENT too. */
export async function probePath(target: string): Promise<PathProbe> {
    try {
        return { state: "present", stats: await originalFs.promises.stat(target) };
    } catch (error: unknown) {
        try { await originalFs.promises.stat(path.parse(target).root); }
        catch { return { state: "away" }; }
        return { state: isMissingPathError(error) ? "missing" : "unreadable" };
    }
}
```

`eslint.config.mjs` `platformChecks`: the entry of `path-watch-service.ts` (max 4) is split, same total and same reason: new entry
`src/main/os/path-watch-paths.ts` max 3, the service max 1.

### 4. New file `src/main/os/path-watch-recovery.ts`

```ts
import path from "node:path";
import { pathKey } from "./path-watch-paths";

const RECOVERY_FIRST_MS = 250;        // also lets "delete and make again" finish
const RECOVERY_MISSING_MAX_MS = 5_000;
const RECOVERY_AWAY_MAX_MS = 30_000;  // also for "failed": EMFILE, ENOSPC, EPERM must not loop fast

/** `done`: forget the entry. The others say why it still waits. */
export type RecoveryOutcome = "done" | "missing" | "away" | "failed";

interface Entry { id: string; volume: string; attempt: number; due: number }
interface Volume { entries: Set<Entry>; running: boolean; timer?: NodeJS.Timeout; awayAttempt: number; notBefore: number }

const delayFor = (attempt: number, max: number) => Math.min(RECOVERY_FIRST_MS * 2 ** Math.min(attempt, 10), max);

/** When a waiting subscription is checked again: serial per volume, growing delays, no timer when nothing waits. */
export class PathWatchRecovery {
    private readonly entries = new Map<string, Entry>();
    private readonly volumes = new Map<string, Volume>();
    private disposed = false;

    constructor(private readonly check: (id: string, isCurrent: () => boolean) => Promise<RecoveryOutcome>) {}

    get size(): number { return this.entries.size; }

    wait(id: string, target: string, attempt: number): void {
        if (this.disposed) return;
        this.forget(id);
        const volume = pathKey(path.parse(target).root).key;
        const entry: Entry = { id, volume, attempt, due: Date.now() + delayFor(attempt, RECOVERY_MISSING_MAX_MS) };
        this.entries.set(id, entry);
        let state = this.volumes.get(volume);
        if (!state) this.volumes.set(volume, state = { entries: new Set(), running: false, awayAttempt: 0, notBefore: 0 });
        state.entries.add(entry);
        this.schedule(volume);
    }

    forget(id: string): void {
        const entry = this.entries.get(id);
        if (!entry) return;
        this.entries.delete(id);
        this.volumes.get(entry.volume)?.entries.delete(entry);
        this.schedule(entry.volume);
    }

    dispose(): void {
        this.disposed = true;
        for (const state of this.volumes.values()) clearTimeout(state.timer);
        this.volumes.clear();
        this.entries.clear();
    }

    private schedule(volume: string): void {
        const state = this.volumes.get(volume);
        if (!state) return;
        clearTimeout(state.timer);
        state.timer = undefined;
        if (state.running) return;            // the end of the check schedules again
        const next = this.next(state);
        if (!next) { this.volumes.delete(volume); return; }
        state.timer = setTimeout(() => void this.run(volume), Math.max(0, Math.max(next.due, state.notBefore) - Date.now()));
        state.timer.unref?.();
    }

    private next(state: Volume): Entry | undefined {
        let next: Entry | undefined;
        for (const entry of state.entries) if (!next || entry.due < next.due) next = entry;
        return next;
    }

    private async run(volume: string): Promise<void> {
        const state = this.volumes.get(volume);
        const entry = state && this.next(state);
        if (!state || !entry) return this.schedule(volume);
        state.running = true;
        const isCurrent = () => !this.disposed && this.entries.get(entry.id) === entry;
        const outcome = await this.check(entry.id, isCurrent).catch((): RecoveryOutcome => "failed");
        state.running = false;
        if (this.disposed) return;
        const now = Date.now();
        if (outcome === "away") {
            // One check per interval for a volume that is away, whatever the number of entries.
            state.notBefore = now + delayFor(state.awayAttempt++, RECOVERY_AWAY_MAX_MS);
        } else if (state.notBefore) {
            state.notBefore = 0;
            state.awayAttempt = 0;
            for (const waiting of state.entries) waiting.due = now;
        }
        if (isCurrent()) {
            if (outcome === "done") {
                this.entries.delete(entry.id);
                state.entries.delete(entry);
            } else {
                const max = outcome === "missing" ? RECOVERY_MISSING_MAX_MS : RECOVERY_AWAY_MAX_MS;
                entry.due = outcome === "away" ? state.notBefore : now + delayFor(++entry.attempt, max);
            }
        }
        this.schedule(volume);
    }
}
```

`forget` on a volume that is running keeps the `Volume` record (the `running` return in `schedule`), so two checks of one volume never
run at once.

### 5. Changes in `path-watch-service.ts`

**Records.** `SubscriptionRecord`: `kind` becomes `SubscriptionKind | undefined` (unknown only when the volume was away at
subscribe and the watch is not recursive); `watcherKey: string` (`""` = waiting); add `endOnLoss: boolean`, `gone: boolean`,
`epoch: number`, `losses: number`, `attachedAt: number`, `chain: Promise<void>`. `PathWatchSubscribeOptions`: add `endOnLoss?: boolean`.
`WatcherRecord`: delete `successfulMoveIds`. `MoveIntent`: delete `succeeded`. New module state: `releaseHolds = new Map<string, string>()`
(token to target), `recovery = new PathWatchRecovery(recoverSubscription)`, constant `RECOVERY_STABLE_MS = 10_000`.

**Order of batches.** All batches of one subscription go through `chain`:

```ts
function flush(subscription, ended?) {
    const watcher = watchers.get(subscription.watcherKey);       // captured before the watcher is closed
    subscription.chain = subscription.chain.then(() => runFlush(subscription, watcher, ended)).catch(warn);
}
function post(subscription, batch) {
    subscription.chain = subscription.chain.then(() => sendBatch(subscription, batch)).catch(warn);
}
```

`scheduleFlush` and `endSubscription` call `flush`. `flushSubscription` is renamed `runFlush`.

**Attach, lose, report** (the only ways a subscription changes state):

```ts
/** Synchronous: nothing may await between finding a watcher and registering. */
function attach(subscription) {
    const kind = subscription.kind ?? "file";
    const root = kind === "file" ? path.dirname(subscription.path) : subscription.path;
    const watcher = findWatcher(subscription.key, subscription.recursive, kind, subscription.path)
        ?? openWatcher(root, kind === "folder" && subscription.recursive);
    subscription.watcherKey = watcher.id;
    watcher.subscriptionIds.add(subscription.id);
    subscription.attachedAt = Date.now();
}

function detach(subscription) {   // also used by removeSubscription
    const watcher = watchers.get(subscription.watcherKey);
    subscription.watcherKey = "";
    if (watcher?.subscriptionIds.delete(subscription.id) && watcher.subscriptionIds.size === 0) closeWatcher(watcher);
}

function lose(subscription) {
    detach(subscription);
    clearTimeout(subscription.timer);
    subscription.timer = undefined;
    subscription.pending.clear();          // recovery reports the truth: deleted, or rescan
    subscription.pendingRescan = false;
    subscription.epoch++;                  // a running flush gives up
    if (Date.now() - subscription.attachedAt >= RECOVERY_STABLE_MS) subscription.losses = 0;
    recovery.wait(subscription.id, subscription.path, subscription.losses++);
}

function loseWatcher(record, reason: "removed" | "error") {
    for (const id of [...record.subscriptionIds]) {
        const subscription = subscriptions.get(id);
        if (!subscription) continue;
        if (!subscription.endOnLoss) { lose(subscription); continue; }
        clearTimeout(subscription.timer);
        subscription.timer = undefined;
        flush(subscription, reason);
    }
    closeWatcher(record);
}

function reportGone(subscription) {
    if (subscription.gone) return;
    subscription.gone = true;
    subscription.fileIdentity = undefined;
    post(subscription, { changes: [{ path: subscription.path, type: "deleted" }] });
}
```

`endWatcher` is replaced by `loseWatcher`. `removeSubscription` calls `recovery.forget(id)`, deletes, clears the timer, `detach`.
`openWatcher`: wrap `openWatcherHandle` in try; on a throw `watchers.delete(record.id)` and rethrow.

**The recovery check:**

```ts
async function recoverSubscription(id, isCurrent): Promise<RecoveryOutcome> {
    const subscription = subscriptions.get(id);
    if (!subscription || subscription.watcherKey) return "done";
    let probe = await probePath(subscription.path);
    if (!isCurrent()) return "done";
    if (probe.state === "away") return "away";
    if (probe.state === "unreadable") return "failed";
    if (probe.state === "present") {
        subscription.kind ??= probe.stats.isDirectory() ? "folder" : "file";
        if (subscription.kind === "folder" && !probe.stats.isDirectory()) probe = { state: "missing" };
    }
    if (probe.state === "missing") {
        reportGone(subscription);
        if (subscription.kind !== "file") return "missing";
        const parent = await probePath(path.dirname(subscription.path));
        if (!isCurrent()) return "done";
        if (parent.state === "away") return "away";
        if (parent.state !== "present" || !parent.stats.isDirectory()) return "missing";
    }
    if (isHeld(subscription.path)) return "missing";   // Persephone is moving or trashing a folder above it
    const epoch = subscription.epoch;
    try { attach(subscription); }
    catch (error: unknown) {
        console.warn(`Path-watch recovery failed for ${subscription.label}: ${errMessage(error)}`);
        return isMissingPathError(error) ? "missing" : "failed";
    }
    // The watcher is open: look again, so nothing between the check and the watcher is lost.
    if (subscription.kind === "file") {
        const now = await probePath(subscription.path);
        const identity = now.state === "present" ? await statFileIdentity(subscription.path) : undefined;
        if (subscriptions.get(id) !== subscription || subscription.epoch !== epoch) return "done";
        if (now.state !== "present") { reportGone(subscription); return "done"; }
        subscription.fileIdentity = identity;
    }
    subscription.gone = false;
    subscription.pendingRescan = true;
    flush(subscription);
    return "done";
}

function isHeld(target: string): boolean {
    const held = [...releaseHolds.values(), ...[...moveIntents.values()].filter(i => i.phase === "begun").map(i => i.from)];
    return held.some(folder => isPathInside(folder, target));
}
```

Log the warning only when `subscription.losses` is small or the message changed, so a permanent error does not fill the log (one field
`lastError` on the subscription is enough).

**`createSubscription`.**
- `canonicalPath` in try: on an error, when `!endOnLoss` and `(await probePath(pathKey(targetPath).path)).state === "away"`, continue with
  the resolved path; else rethrow.
- At the "A missing path can only be watched..." condition: when `!endOnLoss` and the probe of the target says `away`, set `away = true`
  instead of throwing.
- `kind`: present: folder or file as today; away: `recursive || requestedFolder ? "folder" : undefined`; else `"file"`.
- `gone: !stats && !away`, `watcherKey: ""`. Register the record, then `away ? recovery.wait(id, target.path, 0) : attach(record)`. When
  `attach` throws, delete the record and rethrow (as today the subscribe rejects).

**`handleRawEvent`.**
- The root `rename` and the two root `stat` failures call `loseWatcher(record, "removed")`.
- Add before the loop: a `rename` with `filename === path.basename(record.root)` and a missing root also means the root went (inotify
  reports a self event with the base name; read in libuv's behaviour, not run on Linux). `probePath` not needed: `statPath(record.root)`
  undefined is enough, then check the watcher is still current.
- In the loop, when `scopeAccepts` is false: if the event is a `rename` and `isPathInside(candidate, subscription.path)` (a folder above the
  target came or went), `enqueue(subscription, subscription.path, "rename")`.

**`handleWatcherError`.** When no subscription of the watcher has `endOnLoss`, call `loseWatcher(record, "error")` at once (no stat on an
unreachable volume). Else keep the stat that chooses `removed` or `error`.

**`runFlush`** (changes only; identity move detection and intent matching stay):
- At the start take `epoch`; return when the subscription is waiting and has no `ended`; after each `await` return when
  `!subscriptions.has(id) || subscription.epoch !== epoch`.
- For the own path (`candidate.key === subscription.key`) use `probePath`. `away` and `!endOnLoss`: `lose(subscription)` and return.
  `unreadable` and `!endOnLoss`: treat as existing. For `endOnLoss` any failure is "does not exist", as today. Other paths keep
  `statPath`.
- The result of the own path does not use the rename parity for "missing" (the events of the folder and the file are mixed):
  `existsNow ? (classify(events, true) ?? "changed") : (subscription.gone ? undefined : "deleted")`.
- The skip of the folder's own root when children changed becomes
  `candidate.key === rootKey && hasChildEvent && !moveEligible && existsNow && !subscription.gone` (needs `existsNow` first). Without this,
  a deleted folder under an ancestor watcher is never reported.
- A `moved` or `deleted` result for the own path sets `gone = true`. An existing own path with `gone` set: `gone = false`, `rescan = true`.
- The end:

```ts
const terminal = ended ?? (subscription.endOnLoss && ownFolderDeleted ? "removed" : undefined);
const last = movedWatcherEnd ? undefined : terminal;
if (changes.length || rescan || last) sendBatch(subscription, { changes, ...(rescan ? { rescan: true } : {}), ...(last ? { ended: last } : {}) });
if (movedWatcherEnd) {
    if (subscription.endOnLoss) { sendBatch(subscription, { changes: [], ended: "removed" }); removeSubscription(subscription.id); }
    else { subscription.gone = true; lose(subscription); }
} else if (terminal) removeSubscription(subscription.id);
```

**Moves and trash.**
- `completeMove`: skip waiting subscriptions in the enqueue loop; delete the `successfulMoveIds` loop.
- New `restoreWatcher(record)`, asynchronous, replaces both `statSync` blocks:

```ts
async function restoreWatcher(record) {
    const probe = await probePath(record.root);
    if (watchers.get(record.id) !== record || record.watcher || record.suspensionOwners.size > 0) return;
    if (probe.state !== "present" || !probe.stats.isDirectory()) return loseWatcher(record, "removed");
    try { openWatcherHandle(record); }
    catch (error: unknown) { record.lastError = errMessage(error); return loseWatcher(record, "removed"); }
    // Events were lost while it was closed.
    for (const id of record.subscriptionIds) {
        const subscription = subscriptions.get(id);
        if (subscription) { subscription.pendingRescan = true; scheduleFlush(subscription); }
    }
}
```

- `expireMoveIntent`: for each suspended watcher delete the token and, when no token is left, `report(restoreWatcher(watcher))`, whether the
  move succeeded or not (after a success the matched subscriptions are already gone; an unmatched one now learns that its path is gone,
  and no watcher stays without a handle).
- `releaseWatchersInside`: `releaseHolds.set(token, target)` before suspending. `finish(removed)`: `releaseHolds.delete(token)`; for each
  released record that is still current: delete the token; when `removed`: for each subscription `pending.clear()` and `reportGone`, then
  `loseWatcher(watcher, "removed")`; else `restoreWatcher` when no token is left.

**Summary and shutdown.** `getSummary` adds `waitingCount: recovery.size`. `getSubscriptions` adds `waiting: !subscription.watcherKey` and
`servedBy` is `null` while waiting. `shutdownPathWatchService` calls `recovery.dispose()` first. `unsubscribeOwner`, `dispose`, a window
reload (`path-watch-handlers.ts` `releaseSender`) all go through `removeSubscription`, so waiting entries go too; no change there.
A check that returns after that does nothing (`isCurrent`).

### 6. Consumers

`src/renderer/api/path-watch.ts`: delete `nodefs`, `probeFolder`, `scheduleRetry`, `recoverRemoved`, `retryTimer`, `retryAttempt`,
`retryGeneration`; the key is `[targetPath, recursive, debounceMs]`. `deliver` on `batch.ended`: `removeLocal`, `callbacks.clear()`,
`sendUnsubscribe`.

`src/ipc/contracts/path-watch.ts`: add `subscribePathWatch: "Canonicalization and stats can wait on a slow volume."` to
`pathWatchTimeoutExemptions`.

| File | Change |
|------|--------|
| `src/main/board-host/rpc/watch.ts` | `endOnLoss: true` in the subscribe options |
| `src/renderer/content/providers/FileProvider.ts` (`watch`) | delete `hasReceivedBatch`, `isEnded`; `if (hasDeliveredMove \|\| batch.ended) return;` |
| `src/renderer/api/file-watcher.ts` (`onFileChange`) | delete `hasReceivedBatch`; `if (batch.ended) return;` |
| same file, `DirectoryWatcher` | callback is `batch => { if (!batch.ended) onChange(); }`; delete the `filename` argument, `canonicalDirPath`, `realpathSync.native` (a synchronous call on a share) and the `fpRelative` import. No caller uses the argument (`git-repo-watch.ts`, `custom-theme-storage.ts`) |
| `src/renderer/api/library-service.ts` | `if (batch.ended) return;` then refresh; no `recoverRemoved`; in `activate` call `startWatching` also when `!library.exists` (a library on a share that is away at start must be watched; a missing one on a local disk just rejects) |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | `watch`: `if (!batch.ended) callback(this.classifyWatchBatch(batch));`; `classifyWatchBatch` drops `batch.ended` |
| `src/renderer/editors/board/BoardsPanelDiscovery.ts` | replace `needsRetry` / `watchFailed` with `watchEnded` and `scanFailed`; `ended`: `watchEnded = true`, scan; delete the `rescan` reset; `retryOnShow` runs when either is set; no `recoverRemoved` |
| `src/renderer/api/boards/board-panel-discovery.ts` `isBoardPanelWatchPath` | also true when the candidate is the root or contains `<root>/.boards`, so a `deleted` of the root or of `.boards` rescans |
| `src/renderer/api/fs.ts` `watch` | delete the `statSync` and `recoverRemoved` |

No change: `monaco-project-intellisense.ts` (its `ended` and `rescan` branches stay right), `git-repo-watch.ts`, `custom-theme-storage.ts`,
`watched-data-file.ts`, `browser-search-history.ts`, `source-watch.ts`, `TextFileIOModel.setupWatch`, `SourceSync.ts`, `ImageEditor.ts`,
`VideoStreamSession.ts`, `ProviderTreeWatchController`, `ExplorerProviderRecovery.ts` (module service trees, not path watches),
`FileSearchView.ts` (does not watch), `assets/boards/excalidraw` (board watch, contract unchanged), `board-shim`, `file-trash.ts`,
`path-watch-handlers.ts`.

**Synchronous calls on a path that is away.** The Explorer lists with `readdirSync` on the window's thread. It lists only on a batch,
and a batch is sent only when the volume just answered (`deleted`, `rescan`, changes). While away nothing is sent. A listing that the
user starts by hand is unchanged. `FileWatcher.getFileStats` (`statSync`) is used for files in the data folder only.

**An open document on a share that is away** gets no batch, and `SourceSync` already treats a failing `stat` as unknown.

### 6a. Differences from sections 3 to 6 found while implementing

- The service would have grown to 975 lines. Besides `path-watch-paths.ts` (which also has `statPath`, `statOrThrow` and
  `isSymbolicLink`), two modules were added: `path-watch-changes.ts` (classification, identity move, `MoveIntent` helpers)
  and `path-watch-diagnostics.ts` (history, totals, recent moves). The service is 853 lines.
- After attaching, a file whose second probe says `away` is `lose`d (not reported deleted), and `unreadable` counts as
  present.
- `closeWatcher`, `openWatcherHandle` and the watcher callbacks compare the record itself, not only its id, so an old record
  never closes a newer watcher of the same folder.
- `scanFailed` in the Boards panel also clears after a scan that succeeds, as before.

### 7. Agent tree

`src/main/mcp/ai-vision/main-services.ts` `WATCHERS_MEMBERS`: `summary`: "Watcher, subscription and waiting counts; aggregate events,
batches, rescans." `subscriptions`: "Subscriptions with owner and served root (at most 100); waiting while the target is gone or
unreachable."

### 8. Script contract (`app.fs.watch`)

A file and a folder behave the same: deletion is a `deleted` change, the watch stays and sends `rescan` when the path is back;
`ended: "removed"` is no longer sent to scripts; no empty batches. Update the comment in `src/renderer/api/types/fs.d.ts` (the build copies
it to `assets/editor-types/fs.d.ts`) and `assets/guides/scripting/api/fs.md` "Watching paths", last paragraph:

> Each batch has a `changes` array. ... A `rescan: true` batch means to re-read the watched path because the changes may be incomplete.
> When the watched file or folder is deleted, you get a `deleted` change and the watch waits: it sends a `rescan` when the path is back.
> A drive or network share that is away sends nothing until it is back. `ended` (`error` or `revoked`) is final; `error` means that the
> watch could not start (also for archive and ASAR paths).

No `window.persephone` change: no bridge version change. A board no longer receives an empty batch.

### 9. Documents

- `assets/guides/whats-new.md` 5.0.26 Bug Fixes: "**Watched files and folders come back.** An open file, the Explorer, the script
  library and Git views follow a folder that was deleted and made again, or a network share that went away and returned, without
  slowing the window."
- `doc/architecture/content-pipeline.md` "Following moved file sources": rewrite the recovery paragraph (main owns recovery,
  `PathWatchRecovery`, `deleted` / nothing / `rescan`, boards end).
- `doc/architecture/secondary-views.md` (Explorer "Live refresh", last sentence) and `scripting.md` (`AppWrapper.fs`): the same, one
  sentence each.
- `doc/standards/coding-style.md`: remove the `path-watch.ts` exception line; name `path-watch-paths.ts` beside the service.
- `doc/architecture/key-files/main-process.md`: rows for `path-watch-paths.ts` and `path-watch-recovery.ts`;
  `key-files/content-files.md`: the client row says "local reference-counted subscriptions over IPC" (no recovery).

No new messages, no translations.

### 10. Core parts, before and after

`path-watch-service.ts`, the watcher ends:

```ts
// before
function endWatcher(record, ended) { for (const id of [...record.subscriptionIds]) { /* clear timer */ report(flushSubscription(subscription, ended)); } closeWatcher(record); }
// after: see loseWatcher in section 5 (only endOnLoss subscriptions are flushed with `ended`, the others wait)
```

`path-watch-service.ts`, restore after a move or a trash (both places):

```ts
// before
if (originalFs.statSync(watcher.root).isDirectory()) openWatcherHandle(watcher);
// after
report(restoreWatcher(watcher));
```

`path-watch-service.ts`, end of the flush: today `terminal = ended ?? (ownFolderDeleted ? "removed" : undefined)` and `sendBatch` runs
always; after: the snippet in section 5.

`path-watch.ts`, `deliver`:

```ts
// before
if (batch.ended === "removed" && subscription.recoverRemoved) { ...; scheduleRetry(subscription); return; }
removeLocal(subscription); subscription.callbacks.clear(); sendUnsubscribe(subscription);
// after
removeLocal(subscription); subscription.callbacks.clear(); sendUnsubscribe(subscription);
```

A consumer (`FileTreeProvider.watch`; the other four guards have the same shape):

```ts
// before
if (isEnded) return;
if (batch.ended && batch.ended !== "removed") { isEnded = true; if (hasReceivedBatch) callback(this.classifyWatchBatch(batch)); return; }
hasReceivedBatch = true;
if (batch.changes.length || batch.rescan || batch.ended) callback(this.classifyWatchBatch(batch));
// after
if (!batch.ended) callback(this.classifyWatchBatch(batch));
```

## Implementation plan

- [x] 1. Write the tests (below) and the stand-in extension; run them on the unfixed code and record the results.
- [x] 2. `path-watch-paths.ts` (move helpers, add `probePath`), ESLint allowlist.
- [x] 3. `path-watch-recovery.ts`.
- [x] 4. `path-watch-service.ts` (section 5).
- [x] 5. Board watch option, IPC timeout exemption, renderer client and consumers (section 6).
- [x] 6. Agent tree text, types, documents.
- [ ] 7. `npm run typecheck`, `npm run lint` (with `guides:check`), tests again, short live check in the dev app.

## Tests

New module `integration-test/tests/core/documents/watch-recovery.test.mjs`
(`npm run test:ui -- --area core/documents --test "watch recovery"`: the runner's module id is the folder). Helpers: `tabDeleted` (`core/documents/helpers.mjs`), `inMain`,
`profileFolder` (`helpers/profile-scan.mjs`). "Counts" means: `main.watchers.summary.waitingCount` equals the value before the test, and
no entry of `main.watchers.subscriptions` or `main.watchers.watchers` has a path below the test folder (wait with `ctx.waitFor`).

1. **"a file whose folder is deleted and made again shows the new text".** Open `case1/dist/report.txt`; `rmSync` `dist`; wait for the
   deleted mark; `mkdirSync` and write new text; wait for the new text, no deleted mark, `modified` false; close; counts. Unfixed: the
   mark never appears (the first batch is swallowed).
2. **"... after a change was seen".** As 1, but first write to the file and wait for the reload. Unfixed: the mark appears, and the page
   stays deleted and modified after the folder is back.
3. **"a folder above an open file is moved away and back".** Set `script-library.path` to `case3` (a recursive watch that lives with the
   window; restore the setting at the end), open a Monaco page, then open `case3/sub/notes.txt`; assert that its subscription is served
   by `case3`. `renameSync(sub, sub-away)`; wait for the deleted mark; write new text in `sub-away`; rename back; wait for the new text,
   not modified; close; counts. Unfixed: no event names the file, the mark never appears. If the rename is refused, delete and copy.
4. **"a themes folder that is made again is watched".** `app.themes.save(app.themes.fork("persephone"))`; read the one file of
   `<profile>/data/themes`; `rmSync` the folder; wait until `app.themes.list` lacks the id; make the folder again and write the file with
   a new id in name and content; wait until `list` has the new id. Delete it at the end. Unfixed: the watch ended.
5. **"a share that goes away is watched again, without a check on the window's thread"** (`requires: ["windows"]`,
   `withShareStandIn` with `mapped = { "\\\\192.0.2.1\\share": folder }`). Open `\\192.0.2.1\share\notes.txt`; `setAway(true)`; wait for a
   subscription of that path with `waiting: true`; assert no deleted mark and not modified; `forget()`, write new text in the local
   folder; assert that `calls()` holds no `window ...Sync` call and no `main ...Sync` call; `setAway(false)`; wait for the new text (timeout
   45 s). Then away again, close the page, and check counts (a waiting subscription is removed). Unfixed: the subscription ends with
   `error`, never `waiting`.

**Stand-in extension** (`integration-test/tests/helpers/share-stand-in.mjs`):
- `state.away`, `state.watchers`; control `setAway(value)` (main and windows). Away: no path is located, the error code is `UNKNOWN`, and
  each watcher that the stand-in opened gets `emit("error", ...)` with code `UNKNOWN` and is closed.
- A `watch` of a mapped path watches the local folder (`original.call(this, found.local, ...args.slice(1))`) and keeps the watcher.
- A callback `realpath` / `realpath.native` of a mapped path answers with the canonical name (today only `promises.realpath`).
- `existsSync` and `access` of a mapped path answer from the local folder, if opening the page needs it.
- `RESTORE_DIALOGS` also resets `away` and closes the watchers.
- `mapped` is set in the windows too, and `existsSync`, `access` and the watched folder (without a trailing separator, which makes
  libuv end the process) answer from the local folder.
- `child_process` calls with a working folder or an argument on the reserved address are recorded and refused, in main and in
  the windows. Found while running test 5: main starts `git rev-parse` with the share as working folder, and `spawn` blocked
  the main thread for 21 seconds.
Without `mapped`, behaviour is unchanged. Because the helper changes, run one test of `boards/permissions/no-contact.test.mjs` that uses
`mapped`.

**Results on the unfixed code** (2026-12-24, dev build; all five fail):

| Test | Fails at | Seen |
|------|----------|------|
| 1 folder deleted and made again | wait for the deleted mark | no mark in 10 s: the first batch is swallowed |
| 2 the same after a change was seen | wait for the new text | the page keeps "first change": the watch ended |
| 3 folder above moved away and back | wait for the deleted mark | no event names the file |
| 4 themes folder made again | wait for the new id in `list` | the watch ended, the new theme is not listed |
| 5 share that goes away | wait for `waiting: true` | the subscription ends, it never waits |

The stand-in's watcher was checked in a temporary run: a local write reloads the open share file.
`boards/permissions/no-contact` "a picked share works in both spellings and nothing else on that host does" passes with the
changed helper (1 passed, 0 skipped).

**Git on an away share (part of MAIN2-B7).** `simple-git` checks the folder synchronously and the start of `git` with the
folder as working directory blocks the thread, about 21 seconds on an unreachable share. `workingCopyGit`
(`src/main/git/git-binary.ts`) now does `await fs.promises.stat(dir)` first; a failure rejects as a missing folder does
(`detectRepo` answers null, other commands show the text). Test 5 also asserts that no `child_process` call was made on
the share while it was away.

**Existing tests that depend on the old behaviour** (run them after the change; none greps `ended` or `rescan` of a path watch, except
`boards/bridge/document-path.test.mjs`, which uses `revoked`):
- `sidebar/watching`: "a missing Explorer root shows an error and recovers" (now driven by `deleted` and `rescan`).
- `core/documents/save-reload`: the tests that wait for the deleted mark.
- `boards/bridge/document-path`: "after Save As a board without file access reads and watches the new file only".

No UI test for: the board `ended` contract (unchanged behaviour, so a test cannot fail before the fix; the implementer checks it once in
the dev app: a board watch of a folder that is deleted gets `ended: "removed"`); the flush order (needs a slow volume); Linux errors.

## Concerns / Open questions

All decided; recorded here for the reviewer.

1. **Accept a subscribe while the volume is away** (not in the epic text, which keeps `ended` for a target that did not exist). Without
   it a restored window is never watched again. Boards are excluded.
2. **`move` no longer ends a subscription**; it waits for the old path. A consumer that follows the move disposes it (`setupWatch`, the
   image editor). The Explorer root that was moved shows its error and recovers if the path returns, as today.
3. **Known limits, not changed:** a renamed watched folder (and a renamed parent of a file without an ancestor watcher) gives no event
   on Windows; a share that drops without any watcher error is not noticed; a recursive Linux watch and inotify were not run here (the
   backoff keeps `ENOSPC`, `EMFILE`, `EPERM` at one try in 30 seconds).
4. **Subscribes at the same time** on an away volume (a window that restores many pages) can each hold a pool thread once; only the
   recovery checks are serial per volume. Unchanged from today.
5. A volume on Linux or macOS whose mount goes away looks "deleted", because `/` answers.

## Acceptance criteria

- A deleted and re-created folder reloads the open file, with and without an earlier change; the page is not modified.
- A share that is away never marks a document deleted, and is watched again when it is back.
- No `statSync` in `path-watch.ts`; no `statSync` in the service; no empty batch; batches of one subscription are in order.
- Nothing runs when nothing waits; disposing, reload and shutdown remove waiting subscriptions.
- A board watch still ends with `removed` or `error`.
- `wc -l path-watch-service.ts` is not above 855; typecheck, lint and the named tests pass.

## Files changed

| File | Change |
|------|--------|
| `src/main/os/path-watch-paths.ts` | new: path facts, `probePath` |
| `src/main/os/path-watch-recovery.ts` | new: `PathWatchRecovery` |
| `src/main/os/path-watch-changes.ts`, `path-watch-diagnostics.ts` | new: batch facts; history and counts |
| `src/main/git/git-binary.ts` | `stat` before `workingCopyGit` |
| `src/main/os/path-watch-service.ts` | waiting state, attach/lose, order, moves without `statSync` |
| `src/main/board-host/rpc/watch.ts` | `endOnLoss: true` |
| `src/main/mcp/ai-vision/main-services.ts` | descriptor text |
| `src/ipc/contracts/path-watch.ts` | timeout exemption |
| `src/renderer/api/path-watch.ts`, `file-watcher.ts`, `fs.ts`, `library-service.ts`, `boards/board-panel-discovery.ts`, `types/fs.d.ts` | section 6 and 8 |
| `src/renderer/content/providers/FileProvider.ts`, `content/tree-providers/FileTreeProvider.ts` | section 6 |
| `src/renderer/editors/board/BoardsPanelDiscovery.ts` | section 6 |
| `eslint.config.mjs` | allowlist split |
| `assets/guides/scripting/api/fs.md`, `whats-new.md`, `doc/architecture/*`, `doc/standards/coding-style.md` | section 9 |
| `integration-test/tests/core/documents/watch-recovery.test.mjs`, `integration-test/tests/helpers/share-stand-in.mjs` | tests |
