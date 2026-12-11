# US-2387: Clipboard history store

**Epic:** [EPIC-246](../../epics/EPIC-246.md) · **Finding:** PLT-8 ([07-platform-shell.md](../../reviews/refactoring-2026-12/07-platform-shell.md)) ·
**Roadmap:** item 4.1 of the [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (§3.7; guardrails 3, 4, 8, 9 apply) ·
**Runs after:** US-2386 (fifth in the epic), **before** US-2388. It does not depend on US-2383: the store is not a platform backend and
does not call `selectPlatformBackend`.

## Goal

A `ClipboardHistoryStore` class in `src/main/clipboard-history-store.ts` owns the history items, the result limit, the index file, the
payload files, trimming and persisting a capture. `src/main/clipboard-service.ts` composes the store with the watcher sidecar, the
health state machine and the IPC entry points, shrinks by about 300 lines, and has one private `disableUnsupported()` instead of two
copied feature-off blocks. The 12-member `ClipboardHistoryPersistence` callback interface is deleted. The on-disk format does not change.

## Background

### What exists (verified in code, 2026-12-11)

`src/main/clipboard-history-persistence.ts` (80 lines) holds three exported types (`ClipboardCapturedPayload`,
`ClipboardHistoryStoredItem`, `ClipboardHistoryFileList`), the 12-member `ClipboardHistoryPersistence` interface and one function,
`persistClipboardSample(payloads, files, capturedAt, store)`. Its only importer is `src/main/clipboard-service.ts:19`. It cannot do
anything without calling back into the service: the service keeps all the history state and file I/O, and passes them as a bag
(`const historyPersistence = {...}`, service `:504-517`, used once at `:566`).

`src/main/clipboard-service.ts` (948 lines) mixes five jobs:

1. Sidecar wire protocol: `ClipboardChangeEvent`, `isClipboardChange`, `isClipboardPong`, `isValidFileList`, `isUint32`.
2. Watcher lifecycle and health: `sidecar` (`SidecarProcess`), `health`, `lastError`, ping/pong, owner registration, `startWatcher`,
   `stopWatcher`, `getStatus`, `broadcastStatus`.
3. History store (the part this task extracts): index validation, `readIndex` logic inside `ensureHistoryLoaded`, `reconcileIndex`,
   `sweepOrphans`, `writeIndex`, `stagePayloads`, `deleteItemFiles`, `trimHistory`, preview and primary rules, `revision`, `broadcastHistory`.
4. Capture: `captureChange` reads `clipboard.read()` and builds payloads.
5. Copy-back: `loadPayloads`, `parseFileListPayload`, `copyClipboardItem` (write a stored item to the OS clipboard).

### Current state and who owns it

| State / const (clipboard-service.ts) | Used by | New owner |
|---|---|---|
| `historyLoaded`, `historyItems` | ensureHistoryLoaded, trim, remove, clear, copy, snapshot, the bag | `ClipboardHistoryStore` (private fields) |
| `maxItems` (default 100) | setEnabledInternal, restartClipboard, trim, the bag | `ClipboardHistoryStore` (`setLimit`) |
| `revision` | `broadcastHistory`, `snapshot` | `ClipboardHistoryStore` (increments on every change, reports it in `snapshot()`) |
| `enabled` | getStatus, captureChange, bag `isEnabled`, setEnabledInternal, restart, shutdown | **stays in the service**: it is the watcher on/off switch (status, sidecar start/stop), not a store fact |
| `mutationQueue` (`SerialQueue`), `enqueue` | every exported mutating function, `processSidecarLine` | **stays in the service** (see Concerns 1) |
| `lastError`, `health`, `lastEmittedSequence`, `lastObservedSequence`, `pendingDeafCount`, `lastPingDeadline`, `pingTimer`, `monitoringOwners`, `ownerCleanup`, `sidecar` | watcher health | stay in the service (US-2387 does not split the health machine; MAIN-14's `ClipboardWatcherHealth` is a separate, unscheduled item) |
| `getClipboardDirectory()`, `getIndexPath()` | store file I/O | directory function passed to the store; `getIndexPath` moves into the store |
| `UUID_PATTERN`, `MAX_INDEX_ITEMS`, `PAYLOAD_SUFFIXES`, `LEGACY_FILES_SUFFIX`, `RECOGNIZED_PAYLOAD_PATTERN`, `payloadFlavors` | index validation, orphan sweep, expected payload paths; `LEGACY_FILES_SUFFIX` and `payloadFlavors` also by `parseFileListPayload` / `loadPayloads` | store module; the two shared ones are exported |

### Mapping of the 12 callback members

| Member | New home |
|---|---|
| `isEnabled()` | Gone from the store. The service checks `enabled` in `captureChange` (already there at the top) and once more immediately before calling `store.capture` (see Concerns 2) |
| `maxItems()` | private field read by `capture` and trim |
| `items()` / `setItems()` | private field; no accessors |
| `stage(id, payloads)` | private `stagePayloads` |
| `writeIndex(items)` | private `writeIndex` |
| `deleteItem(item)` | private `deleteItemFiles` |
| `primary(payloads)` | module function `getPrimary` in `clipboard-history-store.ts` (capture rule) |
| `preview(payloads, files)` | module function `getPreview` (+ `compactHtmlPreview`) in `clipboard-history-store.ts` |
| `broadcast(reason)` | one constructor option `onChanged(change: ClipboardHistoryChanged)`; the service forwards it to `openWindows.send("eClipboardHistoryChanged", change)` |
| `log(message)` | constructor option `log` |
| `removeFile(path)` | private `removeFile` (service no longer deletes history files) |

### Concurrency that exists today and must be kept

- Every mutating entry point and every capture runs through the one service `SerialQueue` (`setClipboardEnabled`, `getClipboardHistory`,
  `removeClipboardItem`, `clearClipboardHistory`, `copyClipboardItem`, `restartClipboard`, and `void enqueue(() => captureChange(parsed))`
  in `processSidecarLine`). Capture, trim, reconcile, remove, clear and index writes are therefore never concurrent with each other.
  This is the only serialization; nothing inside the persistence module serializes.
- `ensureHistoryLoaded` sets `historyLoaded = true` before reading, which is safe only because of the queue (no second caller can
  enter while the first awaits).
- Capture order: stage payload files, write the index (temp file + rename), swap the in-memory list, delete duplicate and evicted
  payload files, broadcast `"captured"`. A failure after staging removes the new payload files and logs `Clipboard capture failed: ...`.
- `shutdownClipboard` is synchronous and runs outside the queue; it only touches `enabled`, `health`, `lastError` and the sidecar.

### Consumers that must not change

- IPC: `src/ipc/main/clipboard-handlers.ts` imports eight functions from `clipboard-service` (`setClipboardEnabled`, `getClipboardHistory`,
  `removeClipboardItem`, `clearClipboardHistory`, `copyClipboardItem`, `getClipboardStatus`, `setClipboardHealthMonitoring`,
  `restartClipboard`); `src/main/main-services.ts:35` imports `shutdownClipboard`. All nine exports keep name and signature.
  Contract: `src/ipc/contracts/clipboard.ts`; types: `src/ipc/clipboard-ipc.ts` (`ClipboardHistoryItem`, `ClipboardHistorySnapshot`,
  `ClipboardHistoryChanged`, `ClipboardStatus`). `snapshot()` keeps the exact shape (`revision`, `items` with `hash` removed and
  `payloads` copied).
- Renderer: `src/renderer/api/clipboard-history.ts` calls the IPC and listens to `eClipboardHistoryChanged` / `eClipboardStatusChanged`.
  The MCP / ai-vision `clipboard` namespace (`src/renderer/scripting/ai-vision/namespaces/clipboard.ts`, `root.ts:251`) is a renderer wrapper
  over that API (`this.clipboardHistory.remove/clear/getSnapshot`); it never touches main-process internals. Its `restricted()` reason
  lookup and the MCP manifest read (`src/main/mcp/manifest.ts:6`) use the feature table directly; US-2383 changes those, not this task.
  No renderer or MCP file is edited here.
- Invariant 4 (EPIC-246): `<userData>/data/clipboard/index.json` with `{ "version": 1, "items": [...] }`, items with `id`, `capturedAt`,
  `primary`, `preview`, `hash`, optional `dropEffect`, `payloads` keyed by flavor with absolute paths; payload names `<uuid>.txt`,
  `<uuid>.html`, `<uuid>.png`, `<uuid>.files.txt`, legacy `<uuid>.json` (read and swept, never written); index written as
  `JSON.stringify({ version: 1, items }, null, 2) + "\n"` through `index.json.tmp-<pid>-<ms>` and rename; payloads written through
  `<target>.tmp` and rename. All of this moves verbatim.

### Owners and reuse (guardrail 4)

| Rule | Owner after this task | Existing helper reused |
|---|---|---|
| Index schema, validation, reconcile, orphan sweep, atomic index write | `ClipboardHistoryStore` (`clipboard-history-store.ts`) | `resolvedPathCompareKey` (`src/shared/path-containment.ts`), `errMessage` (`src/shared/utils.ts`) |
| Payload file names, staging, deletion, trim, duplicate rule (hash of primary flavor), preview and primary choice | `ClipboardHistoryStore` | `node:crypto` `createHash`/`randomUUID` (as today) |
| Revision counter and the "history changed" notification | `ClipboardHistoryStore` (`onChanged`) | `ClipboardHistoryChanged` type from `src/ipc/clipboard-ipc.ts` |
| Serialization of store calls with watcher changes | `clipboard-service.ts` | `SerialQueue` (`src/shared/serial-queue.ts`), unchanged |
| Feature-off reset | `disableUnsupported()` in `clipboard-service.ts` | `getPlatformFeature` (read once) |
| Sidecar wire validators, watcher health, IPC functions, copy-back | `clipboard-service.ts` | unchanged |

No `isLinux` / `isWindows` is added. The store is platform-neutral; it has one caller because the feature is Windows-only. Per
guardrail 9 it is not turned into a backend (there is no second copy to extract from).

## Implementation plan

Do the steps in order. Run `npm run typecheck` and `npm run lint` after step 3 and step 5.

### 1. Create the store (rename the file)

- [ ] `git mv src/main/clipboard-history-persistence.ts src/main/clipboard-history-store.ts` (history stays attached; the old name no
  longer fits since the file holds a store, not a persistence callback shape). Its only importer is `clipboard-service.ts` (updated in
  step 3); doc references are updated in step 6.
- [ ] Rewrite the file as follows. Keep the three existing exported types. Move these items **verbatim** from `clipboard-service.ts`
  (search by symbol; line numbers drift): `UUID_PATTERN`, `MAX_INDEX_ITEMS`, `PAYLOAD_SUFFIXES` (with its comment), `LEGACY_FILES_SUFFIX`,
  `RECOGNIZED_PAYLOAD_PATTERN`, `payloadFlavors` (rename `PAYLOAD_FLAVORS`), `ClipboardIndexItem`/`ClipboardIndexFile` types,
  `isClipboardFlavor`, `isDropEffect`, `getPayloadPath`, `isSamePath`, `isExpectedPayloadPath`, `isValidIndexItem`, `isValidIndex`,
  `pathExists`, `removeFile`, `writeIndex`, `sweepOrphans`, `reconcileIndex`, `deleteItemFiles`, `compactHtmlPreview`, `getPreview`,
  `getPrimary`, `stagePayloads`. Convert the ones that used `getClipboardDirectory()`, `historyItems`, `log` or `maxItems` into private
  methods of the class. `getPreview` takes `ClipboardHistoryFileList | null` instead of `ClipboardFileListWire | null` (structurally
  identical). Export `LEGACY_FILES_SUFFIX`, `PAYLOAD_FLAVORS` and `isDropEffect` (the service reuses them for wire validation and
  copy-back).

Class shape (state and public surface only):

```ts
export interface ClipboardHistoryStoreOptions {
    /** Folder holding index.json and the payload files; read on every use, never cached. */
    directory: () => string;
    /** Called after every change a reader can observe (the service broadcasts it to the windows). */
    onChanged: (change: ClipboardHistoryChanged) => void;
    log: (message: string) => void;
}

/**
 * Clipboard history items, the index file and the payload files beside it.
 * Not reentrant: the caller serializes calls (clipboard-service runs them on its SerialQueue).
 */
export class ClipboardHistoryStore {
    private loaded = false;
    private items: ClipboardHistoryStoredItem[] = [];
    private limit = 100;
    private revision = 0;

    constructor(private readonly options: ClipboardHistoryStoreOptions) {}

    /** Read the index once (reconcile + repair); later calls return at once. */
    async load(): Promise<void>;
    /** Set the item limit, load, and trim to it. Broadcasts "removed" when items were evicted. */
    async setLimit(limit: number): Promise<void>;
    snapshot(): ClipboardHistorySnapshot;               // after load(); same shape as today's snapshot()
    find(id: string): ClipboardHistoryStoredItem | undefined;
    readPayload(item: ClipboardHistoryStoredItem, flavor: ClipboardFlavor): Promise<Buffer | undefined>;
    remove(id: string): Promise<void>;                  // no-op when absent; broadcasts "removed"
    clear(): Promise<void>;                             // broadcasts "cleared" only when something was removed
    capture(payloads: ClipboardCapturedPayload[], files: ClipboardHistoryFileList | null, capturedAt: number): Promise<void>;
}
```

Method bodies (all from today's code, no behaviour change):

- `load()` = `ensureHistoryLoaded` with `this.loaded`, `this.items`, `this.options.log`, and `this.changed("reconciled")` in place of
  `broadcastHistory("reconciled")`. Keep `loaded = true` set before the read, the three log lines and the `catch` fallback
  `this.items = parsed.items`.
- `setLimit(limit)`: `this.limit = limit; await this.load(); if (await this.trim()) this.changed("removed");` (the exact order of
  `maxItems = cap; await ensureHistoryLoaded(); if (await trimHistory()) broadcastHistory("removed")`).
- private `trim()` = `trimHistory`: write the kept index, swap `this.items`, then delete evicted payloads.
- `snapshot()`: `{ revision: this.revision, items: this.items.map(({ hash: _hash, ...item }) => ({ ...item, payloads: { ...item.payloads } })) }`.
- `readPayload(item, flavor)`: `const p = item.payloads[flavor]; return p ? fs.readFile(p) : undefined;`
- `remove(id)`: today's `removeClipboardItem` body after `ensureHistoryLoaded` (find, filter, `writeIndex`, swap, `deleteItemFiles`,
  `changed("removed")`); it calls `await this.load()` first, so the service function stays one line.
- `clear()`: today's `clearClipboardHistory` body (write empty index, swap, read the directory, remove every
  `RECOGNIZED_PAYLOAD_PATTERN` name, log non-ENOENT errors as `Failed to clear clipboard payloads: ...`, broadcast `"cleared"` only if
  `oldItems.length > 0 || removedPayload`). It calls `await this.load()` first.
- `capture(...)` = `persistClipboardSample` minus the `isEnabled()` check, with `store.` calls replaced by private members:

```ts
// before (module function, bag)
const primary = store.primary(payloads);
...
payloadPaths = await store.stage(id, payloads);
...preview: store.preview(payloads, files),
const kept = nextItems.slice(0, store.maxItems());
await store.writeIndex(kept);
store.setItems(kept);
await Promise.all([...duplicates, ...nextItems.slice(store.maxItems())].map(store.deleteItem));
store.broadcast("captured");
...
if (payloadPaths) await Promise.all(Object.values(payloadPaths).map(store.removeFile));
store.log(`Clipboard capture failed: ${errMessage(err)}`);

// after (class method)
const primary = getPrimary(payloads);
...
payloadPaths = await this.stagePayloads(id, payloads);
...preview: getPreview(payloads, files),
const kept = nextItems.slice(0, this.limit);
await this.writeIndex(kept);
this.items = kept;
await Promise.all([...duplicates, ...nextItems.slice(this.limit)].map((item) => this.deleteItemFiles(item)));
this.changed("captured");
...
if (payloadPaths) await Promise.all(Object.values(payloadPaths).map((p) => this.removeFile(p)));
this.options.log(`Clipboard capture failed: ${errMessage(err)}`);
```

  Keep the `files` payload push (`Buffer.from(files.paths.join("\r\n"), "utf8")`), the empty-payload and missing-primary early returns,
  the hash input (`primary`, `"\0"`, primary bytes) and the duplicate set logic unchanged. Do not add `await this.load()` to `capture`:
  capture only runs while enabled, and `setEnabledInternal`/`restartClipboard` already loaded the history.
- private `changed(reason)`: `this.revision += 1; this.options.onChanged({ revision: this.revision, reason });`
  (replaces `broadcastHistory`, including the `satisfies ClipboardHistoryChanged` shape).
- private `directory`/`indexPath` helpers: `this.options.directory()` and `path.join(this.options.directory(), "index.json")`.
- Imports in the store: `node:fs` promises, `node:path`, `node:crypto`, the three ipc types plus `ClipboardHistoryChanged` and
  `ClipboardHistorySnapshot`, `resolvedPathCompareKey` from `../shared/path-containment`, `errMessage` from `../shared/utils`. The store
  imports nothing from `electron`.

### 2. Slim `clipboard-service.ts`: state and the bag

- [ ] Delete from the service the items moved in step 1, the `historyPersistence` bag, and the module state `historyLoaded`,
  `historyItems`, `maxItems`, `revision`. Delete `fs` and `getIndexPath`; keep `path` (used by `getClipboardDirectory` and `isValidFilePath`)
  and `app`. Delete `resolvedPathCompareKey` and the `persistClipboardSample` imports.
- [ ] Create the store next to `log` / `sidecar` (module scope; `log` is a hoisted function):

```ts
// after
const history = new ClipboardHistoryStore({
    directory: getClipboardDirectory,
    log,
    onChanged: (change) => openWindows.send("eClipboardHistoryChanged", change),
});
```

- [ ] Replace the history-reading functions:

```ts
// before
export function getClipboardHistory(): Promise<ClipboardHistorySnapshot> {
    return enqueue(async () => { await ensureHistoryLoaded(); return snapshot(); });
}
export function removeClipboardItem(id: string): Promise<void> {
    return enqueue(async () => { /* find, writeIndex, deleteItemFiles, broadcastHistory("removed") */ });
}
export function clearClipboardHistory(): Promise<void> {
    return enqueue(async () => { /* ~15 lines */ });
}

// after
export function getClipboardHistory(): Promise<ClipboardHistorySnapshot> {
    return enqueue(async () => { await history.load(); return history.snapshot(); });
}
export function removeClipboardItem(id: string): Promise<void> {
    return enqueue(() => history.remove(id));
}
export function clearClipboardHistory(): Promise<void> {
    return enqueue(() => history.clear());
}
```

- [ ] `copyClipboardItem`: `await history.load(); const item = history.find(id);` in place of `ensureHistoryLoaded` + `historyItems.find`.
  `loadPayloads(item)` keeps its body (decoding, `nativeImage`, `parseFileListPayload`); replace only `await fs.readFile(filePath)` with
  `const bytes = await history.readPayload(item, flavor); if (!bytes) continue;` (`filePath` stays for `parseFileListPayload`, so read
  `const filePath = item.payloads[flavor]; if (!filePath) continue;` first as today). Use the exported `PAYLOAD_FLAVORS`,
  `LEGACY_FILES_SUFFIX` and `isDropEffect`. The `catch` log `Failed to load clipboard payload` stays.
- [ ] `captureChange`: replace the last line
  `await persistClipboardSample(payloads, files, event.timestampMs, historyPersistence);` with
  `if (!enabled) return; await history.capture(payloads, files, event.timestampMs);`.
- [ ] `getStatus` stays as is, except it reads the gate constant from step 3.

### 3. One feature gate and one reset

- [ ] Read the gate once, at module scope (the table is static per process: `getPlatformFeature` depends only on the OS):

```ts
// after (near the other constants)
/** `clipboard.history` is a per-OS constant; read it once here. */
const historyAvailable = getPlatformFeature("clipboard.history").available;
```

- [ ] Add the one reset, and use it in both places:

```ts
// before (copied in setEnabledInternal and in restartClipboard)
if (!getPlatformFeature("clipboard.history").available) {
    enabled = false;
    lastError = undefined;
    health = "disabled";
    stopPingMonitoring();
    return getStatus();
}

// after
/** The feature is off on this OS: nothing runs, nothing is stored, the status says "disabled". */
function disableUnsupported(): ClipboardStatus {
    markDisabled();
    return getStatus();
}
function markDisabled(): void {
    enabled = false;
    lastError = undefined;
    health = "disabled";
    stopPingMonitoring();
}
// callers
if (!historyAvailable) return disableUnsupported();
```

- [ ] `shutdownClipboard` becomes `sidecar.stop(); markDisabled();` (it repeated the same three assignments plus `stopPingMonitoring`;
  the earlier order was stop-ping, stop sidecar, assign; all steps are synchronous, so the order change is unobservable).
- [ ] `getStatus()`: `if (!historyAvailable) return { enabled: false, running: false, health: "disabled", monitoring: false };`.
  `setClipboardHealthMonitoring`: `if (historyAvailable) startPingMonitoring();`.
- [ ] `setEnabledInternal` and `restartClipboard`: replace
  `maxItems = cap; await ensureHistoryLoaded(); if (await trimHistory()) broadcastHistory("removed");` with `await history.setLimit(cap);`.
- [ ] After this step `grep getPlatformFeature src/main/clipboard-service.ts` shows one read (the constant).

### 4. Check ordering details

- [ ] `setEnabledInternal`: `history.setLimit(cap)` (loads and trims) runs **before** `enabled = true` and the sidecar start, as before. In
  `restartClipboard`, `enabled = true` is set after `setLimit`, then `stopPingMonitoring()`, `sidecar.stopAndWaitGracefully()`,
  `startWatcher()` - unchanged.
- [ ] `processSidecarLine` keeps `void enqueue(() => captureChange(parsed))`. No other file calls the store.

### 5. Verify

- [ ] `npm run typecheck`, `npm run lint` (import-zone rules: the store imports nothing outside `src/shared` and `src/ipc` types).
- [ ] `wc -l src/main/clipboard-service.ts` is about 640 or fewer (was 948); `clipboard-history-store.ts` is about 330 lines. Report both.
- [ ] No shipped format drift: with a pre-change `index.json` and payload files in `<userData>/data/clipboard` (any existing user profile
  or the VM's), the new build lists the same items, with the same order, previews and payload paths, and rewrites nothing unless it reconciled.
- [ ] Manual check in a dev Persephone (Windows) with `clipboard.enabled` on: copy text, then HTML, then an image, then files in Explorer;
  each appears in the Clipboard panel; copying the same text again moves it to the top without a duplicate; lowering the limit trims and
  the evicted payload files disappear from the folder; Remove deletes the file; Clear empties the folder; Restart works; toggling the
  setting off then on keeps the history; after closing the app the folder has no `.tmp` leftovers. Also check via MCP: `clipboard`
  namespace count/list/remove/clear match the panel.

### 6. Documentation pointers (for `/document` at epic completion)

- [ ] `doc/architecture/key-files.md` (row for "Clipboard history service"): `clipboard-history-persistence.ts` -> `clipboard-history-store.ts`
  and say it is the `ClipboardHistoryStore` class (history items, index, payload files, trim, capture).
- [ ] `doc/architecture/folder-structure.md` (`src/main` tree, the `clipboard-history-persistence.ts` line): same rename and description.

## Concerns / Open questions

1. **Where does serialization live?** The store has no queue of its own; the service `SerialQueue` stays the single serializer, because
   watcher start/stop, trim and capture must also be ordered against each other and a second queue would nest or deadlock-risk inside
   `setEnabledInternal`. **Recommendation:** keep it in the service; the store documents "not reentrant" in its class comment. Not a new
   protocol (guardrail 1): it is the existing `SerialQueue`.
2. **Where does `enabled` live, and does `capture` re-check it?** `enabled` is the watcher on/off switch (status, start/stop), so it stays
   in the service. The old `persistClipboardSample` re-checked `isEnabled()` after the `clipboard.read()` awaits inside `captureChange`. The
   only writer outside the queue is `shutdownClipboard`, so the re-check still matters for a capture running while the app shuts down.
   **Recommendation:** the service checks `if (!enabled) return;` immediately before `history.capture(...)` (step 2), so the observable
   behaviour is identical and the store needs no flag.
3. **Rename the file or keep the name?** The name `clipboard-history-persistence.ts` described a callback shape that disappears.
   **Recommendation:** rename to `clipboard-history-store.ts` with `git mv`; the only importer is the service, so no churn elsewhere.
4. **Should the store own the Linux/Windows gate?** No. The feature is Windows-only today, and the earlier "platform-neutral" label is
   kept only as a statement that the store has no OS code. **Recommendation:** no `selectPlatformBackend` and no backend interface (guardrail 9:
   extract on the second copy). If US-2383 has landed, this task still does not use `selectPlatformBackend` for the store.
5. **Should copy-back (`loadPayloads`, `parseFileListPayload`) move into the store?** It needs `nativeImage` and the file-list wire
   validator and decides how to write the OS clipboard, which is the service's concern. **Recommendation:** leave it in the service; only
   the raw file read goes through `history.readPayload` so the service no longer touches the history folder.
6. **Should the broadcast stay a single `onChanged` option or become an event?** One consumer; an `EventChannel` would be extra
   machinery. **Recommendation:** one constructor option.
7. **Existing quirk kept on purpose:** if the index write succeeds but a later step of `capture` throws (practically only the broadcast), the
   `catch` removes the new item's payload files although the item is already indexed. `removeFile` logs and swallows I/O errors and
   the `onChanged` callback is a plain `openWindows.send`, so this cannot trigger today. **Recommendation:** do not change it here (a
   behaviour fix is out of scope); the plan keeps the order and the catch unchanged.
8. **Health state machine split (MAIN-14's `ClipboardWatcherHealth`, `clipboard-wire.ts`).** Out of scope; PLT-8 asks for the store only.
   The service still exceeds the "god files only shrink" bar only by remaining about 640 lines, down from 948. **Recommendation:** note
   it in the completion report; no new task.
9. **`window.persephone` / BOARD_BRIDGE_VERSION:** not touched (invariant 7). No setting keys, IPC channels or contracts change.
10. **Tests:** none (project rule: no unit tests). Verification is typecheck, lint and the manual checks above.

## Acceptance criteria

- [ ] `src/main/clipboard-history-store.ts` exports `ClipboardHistoryStore` (the class above) and the three existing types, plus
  `LEGACY_FILES_SUFFIX`, `PAYLOAD_FLAVORS`, `isDropEffect`. `ClipboardHistoryPersistence` and `persistClipboardSample` no longer exist;
  `clipboard-history-persistence.ts` is gone.
- [ ] `clipboard-service.ts` holds no history state (`historyItems`, `historyLoaded`, `maxItems`, `revision`), no index or payload file
  I/O and no `node:fs` import; its history functions are one-liners over the store; it is at most about 640 lines.
- [ ] One private `disableUnsupported()` (with `markDisabled()`), and `getPlatformFeature("clipboard.history")` is read exactly once in
  the service.
- [ ] All nine exported service functions keep names, signatures and results; IPC handlers, contract, renderer and MCP files are unchanged.
- [ ] On-disk format is unchanged: index schema `version: 1`, payload names and suffixes, atomic write procedure, legacy `.json` file
  lists still readable and swept.
- [ ] Capture ordering, duplicate replacement, trim, remove, clear, reconcile and the revision numbers behave as before (manual checks above).
- [ ] `npm run typecheck` and `npm run lint` pass; no new `isLinux` / `isWindows`; no new test files.

## Files changed

| File | Change |
|---|---|
| `src/main/clipboard-history-persistence.ts` | `git mv` to `src/main/clipboard-history-store.ts`; becomes the `ClipboardHistoryStore` class, receiving the index, payload, validation, trim, preview and primary code from the service |
| `src/main/clipboard-service.ts` | Compose the store; delete moved code and history state; add `historyAvailable`, `disableUnsupported()`, `markDisabled()`; one-line history functions |
| `doc/architecture/key-files.md` | Row for the clipboard history service points at `clipboard-history-store.ts` (during `/document`) |
| `doc/architecture/folder-structure.md` | `src/main` tree entry renamed (during `/document`) |

## Files that need no change

- `src/ipc/main/clipboard-handlers.ts`, `src/ipc/contracts/clipboard.ts`, `src/ipc/clipboard-ipc.ts` - the service exports and types keep their shape.
- `src/main/main-services.ts` - still imports `shutdownClipboard`.
- `src/main/sidecar-process.ts`, `src/main/snip-service.ts`, `src/main/open-windows.ts` - used as before.
- `src/main/clip-service*.ts` - the file clipboard backends belong to US-2383; `writeClipboardFiles` is still imported by the service.
- `src/shared/platform-features.ts`, `src/shared/serial-queue.ts`, `src/shared/path-containment.ts`, `src/shared/utils.ts` - reused as they are.
- `src/main/mcp/manifest.ts` and `src/renderer/scripting/ai-vision/namespaces/clipboard.ts` / `root.ts` - feature-table reads and the renderer
  wrapper; US-2383 owns the reason lookups.
- `src/renderer/api/clipboard-history.ts`, `src/renderer/api/settings-effects.ts`, `src/renderer/editors/clipboard/*`,
  `src/renderer/editors/explorer/ExplorerSecondaryView.ts`, `src/renderer/api/settings-schema.ts`,
  `src/renderer/editors/settings/settings-catalog.ts`, `src/renderer/api/creatable-items.ts`,
  `src/renderer/ui/app/HeaderQuickSettingsPopover.ts` - renderer consumers of the IPC and the feature table.
- `assets/guides/`, `src/shared/i18n/` - no user-facing text or behaviour changes.
