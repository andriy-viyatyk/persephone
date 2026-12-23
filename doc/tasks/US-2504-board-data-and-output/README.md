# US-2504: Board files, storage, log, terminal output and provider calls

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings: PLAT-B5, B7, B16, B17, B18, B19 in
[02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md). All six still exist in the code.

## Goal

Fix six independent bugs, so that one bad entry, a slow consumer, a deleted log file or a first watch does not lose data or
break the rest.

## Differences from the epic design

1. **B16: waiting for the flush is not enough.** node-pty destroys output it still holds from a **paused** pty: on Windows
   1 s after the shell process ends, on Linux 200 ms after (`windowsPtyAgent.js` / `windowsConoutConnection.js`
   `FLUSH_DATA_INTERVAL`, `unixTerminal.js` `DESTROY_SOCKET_TIMEOUT_MS`), then it reports the exit. The output pump pauses
   the pty whenever the channel is not writable, and on the consumer's `pause` message. Measured on Windows with node-pty
   1.1.0: pause, let the child print and exit, resume later than 1 s: all output after the pause is gone. The `exit`
   message therefore follows the last *held* output, not the last output. Proposal (in the plan): while the pty is paused
   the pump watches the shell's pid and resumes the pty as soon as the process is gone.
2. **B16: a third ordering fault of the same kind.** A shell that exits while `attach` sends the screen makes
   `reportExit` send `exit` before the screen and the held output (`flush()` returns at once while the pump is holding).
   The plan covers it.
3. **B7: a subfolder that resolves but cannot be listed** (recursive listing) also fails the whole call today. The plan
   keeps the subfolder entry and leaves its contents out.

## Background and plan

### B5: translation errors lose their code

**Cause.** `TextTranslationProvider.run()` (`src/renderer/api/translation/TextTranslationProvider.ts`) rejects with the
provider's code inside the `try`, then its own `catch` rewraps every error as `service-error`. So `code === "not-ready"`
in `TranslateTextPageController.start()` is never true. `not-ready` is documented in
`assets/guides/agents/text-translate.md` ("Readiness, consent, cancellation, and limits" and the code table). The other
documented codes (`unsupported-language-pair`, `unsupported-format`, `too-large`, `engine-failed`, `download-failed`,
`cancelled`) and the client's own `timeout` are lost the same way.

**Change 1** (owner: `TextTranslationProvider`, helper `toCodedError` from `src/shared/coded-error.ts`; drop `errMessage`
if it becomes unused):

```ts
// before
if (!state.settled) state.reject(codedError("service-error", errMessage(error, "Translation operation failed.")));
// after
if (!state.settled) state.reject(toCodedError(error, "service-error", { fallbackMessage: "Translation operation failed." }));
```

**Change 2** (`TranslateTextPageController.start()`, the `not-ready` branch). Once the branch is reachable it is wrong: it
computes the route from the `description` read before the model was removed, so it asks to download 0 B. Ask the provider
again:

```ts
// before
const freshRoute = findTranslationRoute(description.pairs, chosen.value.source, chosen.value.target);
if (freshRoute && await downloadTranslationRoute(...)) { ...; batchIndex--; continue; }
if (!cancelled) model.cancelTranslation();
return;

// after
const current = await this.provider.describe(provider, scope).promise
    .catch((describeError: unknown): undefined => { if (cancelled) return undefined; throw describeError; });
if (!current || cancelled) return;
const freshRoute = findTranslationRoute(current.pairs, chosen.value.source, chosen.value.target);
if (!freshRoute) throw error;
if (!freshRoute.installed) {
    if (!await downloadTranslationRoute(/* same arguments, freshRoute */)) {
        if (!cancelled) model.cancelTranslation();
        return;
    }
    model.setProgress({ progressVisible: false, progress: 0, progressMax: 0, progressText: "" });
}
batchIndex--;
continue;
```

**No loop:** `retryNotReady` is set before the retry and lives for the whole run. A second `not-ready` (same or later
batch) throws to the outer catch, which shows `translation.translationFailed` with the provider's message.

`BrowserPageTranslationController` only shows `errMessage(error)`: no change. `downloadTranslationRoute` checks
`code !== "cancelled"`, which now also works for a provider's `cancelled`.

### B7: one unreadable entry fails `listFolder`

**Cause.** `listBoardFolder` (`src/main/board-host/rpc/files.ts`): `lstat` of a child is outside any handling (`io-error`
for the whole call), any failure of `boardFileAccess.authorize` for a child is turned into `permission-denied` for the
whole call, and the page phase does the same for an item that vanished since the scan.

**Which errors mean "leave it out"** (owner: `files.ts`, the only listing):

```ts
/** File-system errors that say one entry cannot be looked at or is gone. */
const ENTRY_UNAVAILABLE_CODES = new Set(["ENOENT", "ENOTDIR", "EPERM", "EACCES", "EBUSY", "ELOOP", "ENAMETOOLONG", "EINVAL", "UNKNOWN"]);

function isEntryUnavailable(error: unknown): boolean {
    return ENTRY_UNAVAILABLE_CODES.has((error as NodeJS.ErrnoException | undefined)?.code ?? "");
}
```

Seen on Windows: `realpath` gives `EPERM` for a denied file or folder, `lstat` gives `EPERM` for some entries of `C:\`, a
vanished entry gives `ENOENT`. `EBUSY` / `UNKNOWN` are Windows system files and unusual reparse points, `ELOOP` /
`ENOTDIR` are link loops and a replaced parent. Resource errors (`EMFILE`, `ENFILE`, `ENOMEM`, `EIO`) are **not** in the
list: they still fail the call instead of returning a silently short listing.

**The check of each child does not change.** `authorize` is called with the same arguments, an entry is pushed only after
`authorize` **and** `stat` of the canonical path succeeded, recursion still starts only from such a canonical folder,
symlinks and junctions are still skipped by `lstat` first, and `BoardGrantDeniedError` (no `code`) still fails the call
with `permission-denied`. The only new outcome is "not listed".

**Scan, child loop:**

```ts
let canonical: string;
let stat: fs.Stats;
try {
    if ((await fs.promises.lstat(childPath)).isSymbolicLink()) continue;
    canonical = await boardFileAccess.authorize(entry.root, childPath, child.isDirectory() ? "list" : "read");
    stat = await fs.promises.stat(canonical);
} catch (error: unknown) {
    if (isEntryUnavailable(error)) continue;
    if ((error as NodeJS.ErrnoException)?.syscall) throw error;          // other fs error: io-error, as today
    throw new BoardRpcError("permission-denied", BoardGrant.deny("fileSystem").message);
}
```

**Scan, folder itself:** wrap both the `authorize(directory)` and the `readdir` of `visit` so that
`depth > 0 && isEntryUnavailable(error)` returns (the subfolder stays listed, without contents). At `depth === 0` today's
errors stay (`io-error`, or the `not-found` / `permission-denied` of the code above `visit`).

**Page phase.** Count consumed entries, not returned ones, and fill the page:

```ts
// before: end = min(offset + limit, length); every item of the slice must authorize; cursor.offset = end
// after
let offset = cursor.offset;
const pageEntries: BoardFolderEntry[] = [];
while (offset < cursor.entries.length && pageEntries.length < options.limit) {
    const item = cursor.entries[offset++];
    try {
        await boardFileAccess.authorize(entry.root, item.path, item.isDirectory ? "list" : "read");
        pageEntries.push(item);
    } catch (error: unknown) {
        if (!isEntryUnavailable(error)) throw new BoardRpcError("permission-denied", BoardGrant.deny("fileSystem").message);
    }
}
// cursor.offset = offset; nextCursor only when offset < cursor.entries.length
```

A page is short or empty only when it is the last one. `MAX_FOLDER_RESULTS` / `truncated` count listed entries, as now.

**Guide:** `assets/guides/agents/boards/files-and-app-access.md`, the `listFolder()` bullet: add "An entry that cannot be
read or has gone is left out; a subfolder that cannot be listed is returned without its contents. The requested folder
itself still fails the call."

### B16: the end of a shell's output is lost under backpressure

**Cause.** Two losses:
- `OutputPump.flush()` (`src/terminal-host/session-output.ts`) returns at once when another flush waits for the channel, so
  `TerminalSession.reportExit()` sends `exit` (which throws when the window is full) and `end()` closes the channel.
- node-pty discards output held by a paused pty (see Differences 1).

**node-pty behaviour (measured, Windows):** with much output a paused pty blocks the child, so there is no exit until
resume. With little output the child exits, the exit is reported about 1 s later while still paused, and the held output is
lost. No data event arrives after `onExit`. `process.kill(pid, 0)` throws `ESRCH` as soon as the child is gone, and a
`resume()` at that moment delivers everything before `onExit`.

**Owner:** `OutputPump` owns pausing the pty and draining the channel. `TerminalSession` only decides when to send `exit`.

`session-kill.ts`, new helper:

```ts
export function isProcessAlive(pid: number): boolean {
    try { process.kill(pid, 0); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}
```

`session-output.ts`:

```ts
/** A paused pty of an ended process is resumed within this; node-pty drops its held output after 200 ms (Linux) / 1 s (Windows). */
const EXIT_WATCH_MS = 50;

private processGone = false;
private exitWatch: ReturnType<typeof setInterval> | undefined;

pause(): void {
    const pty = this.options.pty();
    if (!pty || this.processGone) return;
    pty.pause();
    this.exitWatch ??= setInterval(() => {
        if (isProcessAlive(pty.pid)) return;
        this.processGone = true;
        this.resume();
    }, EXIT_WATCH_MS);
}

resume(): void { this.stopExitWatch(); this.options.pty()?.resume(); }
stopExitWatch(): void { /* clearInterval, set undefined */ }
```

- Every `this.options.pty()?.pause()` / `?.resume()` in the pump becomes `this.pause()` / `this.resume()` (`push`,
  `resumeIfWritable`, `flush` twice, `unbind`).
- With `processGone`, the two `MAX_PENDING_BYTES` checks (`push`, `flush`) are skipped: what is left is bounded by the OS
  and node buffers, and it must not close the session.
- `flush()` returns the running flush of the same channel:

```ts
private running: { channel: ServiceChannel; done: Promise<void> } | undefined;

flush(): Promise<void> {
    const channel = this.channel;
    if (!channel) return Promise.resolve();
    if (this.running?.channel === channel) return this.running.done;
    if (this.holding || this.options.isClosed() || !this.pending) return Promise.resolve();
    // today's body becomes `private async send(channel)`; it catches every error, so `done` never rejects.
    // Clear `running` only if it is still this run. Remove the `flushing` flag.
}
```

  `send()` is synchronous up to its first await, so assign `running` with care: start it as
  `const done = Promise.resolve().then(() => this.send(channel))`, or set the record before calling.
- New `get holdingOutput(): boolean` and:

```ts
/** After the process ended: resolves when the channel took all output and can take one more message, or when the
 *  consumer took nothing for `stallMs`. */
drain(stallMs: number): Promise<void>
```
  Count sent chunks (`sentChunks++` after `channel.send`); a `setInterval(stallMs)` resolves when the count did not move;
  otherwise resolve after `this.flush().then(() => channel.whenWritable())`, both outcomes. A closed or replaced channel
  rejects `whenWritable()`, which resolves the drain.

`session.ts` (constant next to the other ones: `EXIT_DRAIN_STALL_MS = 10_000`, "a consumer that takes no output for this
long after the shell ended loses the rest"):

```ts
// before
private async reportExit(): Promise<void> {
    if (this.state === "starting") this.sendOpened(false);
    await this.pump.flush();
    const binding = this.binding;
    if (!binding) return;
    ...send exit; this.end();
}
// after
private async reportExit(): Promise<void> {
    if (this.state === "starting") this.sendOpened(false);
    const binding = this.binding;
    if (!binding || this.pump.holdingOutput) return;   // attach is sending the screen; it reports the exit itself
    await this.pump.drain(EXIT_DRAIN_STALL_MS);
    if (this.binding !== binding) return;              // ended or taken over while waiting
    ...send exit; this.end();
}
```

- `attach()`: replace the inline `if (this.exitInfo) { send exit; end(); }` with
  `if (this.exitInfo) await this.reportExit();`.
- `onChannelMessage`: `pause` calls `this.pump.setConsumerPaused(true); this.pump.pause();`. `input` writes only when
  `!this.exitInfo` (the session now stays open longer after the exit).
- `clearTimers()` also calls `this.pump.stopExitWatch()`.

**Cases:**

| Case | Result |
|---|---|
| Channel replaced by `attach` during the wait | `unbind()` closes the old channel, the wait ends, `binding !== binding`: nothing is sent. `attach` sends the screen (the mirror has all output), then drains and sends `exit`. |
| Channel lost during the wait (resumable) | Session becomes detached with `exitInfo`; a later `attach` reports it. |
| Consumer never reads | After 10 s without a sent chunk: `exit` cannot be sent (window full, error ignored), `end()` closes the channel and frees the session. |
| Consumer reads slowly | Every sent chunk restarts the 10 s. |
| `end()` by someone else (owner released, host shutdown, close) | The channel closes, the wait ends, `reportExit` returns. |
| Consumer sent `pause` and the shell exits | The pty is resumed; the remaining output and `exit` are sent. The amount is bounded. |

### B17: `storage.get()` on inherited names

**Cause.** `getBoardStorageValue` (`src/main/board-storage.ts`) reads `store[key]`, so `toString` / `constructor` find a
function (the JSON clone throws `SyntaxError`) and a missing `__proto__` returns `{}`.

```ts
// before
const value = (await loadStore(context))[validKey];
return value === undefined ? undefined : cloneJsonValue(value);
// after
const state = await loadStore(context);
return Object.hasOwn(state, validKey) ? cloneJsonValue(state[validKey]) : undefined;
```

**`set`, `delete`, `keys` need no change**, checked in node:
- `set` builds `{ ...current, [validKey]: value }`. A computed `["__proto__"]` key and object spread both define an own
  property; the prototype is not touched. Nothing is lost (an assignment `state["__proto__"] = value` would lose it, but
  the code does not assign).
- `delete` already uses `hasOwnProperty`; `keys` uses `Object.keys`.
- `JSON.parse` creates an own `__proto__` property and `JSON.stringify` writes it, so files stay readable and writable in
  both directions. The file format does not change.

The service side (`src/main/module-service/storage.ts`) calls the same four functions, so it is fixed with them.

### B18: a deleted `ui.log` stops logging

**Cause.** `appendLine` (`src/main/board-log.ts`) trusts `queue.cachedSize`. Over the limit it reads the file; when the file
is gone, `readFile` throws and the size is never reset, so every later append throws too.

```ts
// after
if ((queue.cachedSize ?? 0) + formattedBytes > MAX_BOARD_LOG_BYTES) {
    const previous = await fs.promises.readFile(filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return Buffer.alloc(0);
        throw error;
    });
    ...
}
```

and wrap the body of `appendLine` after `mkdir` in `try { ... } catch (error) { queue.cachedSize = undefined; throw error; }`.

### B19: the first watch is subscribed twice

**Cause.** `subscribeProvider` (`src/renderer/api/module-service.ts`) always calls `request()`, which waits for the lease.
On `hello`, `replayWatchIntents` sends every stored intent, then the waiting request is posted too. `subscribeProviderStatus`
already sends only with a live lease, so only the watch doubles.

**Rule** (owner: `module-service.ts`): an intent is sent by the subscribe call only when the lease is attached; otherwise
`replayWatchIntents` is the one sender. `hello` sets `attached` and replays in the same synchronous block, so there is no
gap in which an intent is sent twice or not at all.

- Add `isAttached(client)` (`state === "attached" && port !== undefined`), `sendWatchIntent(client, id, intent)` and
  `sendStatusIntent(client, id, intent)`. The two send functions hold today's acknowledgement handling (stale intent:
  unsubscribe what the host registered; else set `acknowledged`, call `onAcknowledged`), which is now written twice.
- `replayWatchIntents` sets `acknowledged = false` and calls them.
- Subscribe:

```ts
// subscribeProvider, after client.watchIntents.set(key, intent)
if (isAttached(client)) sendWatchIntent(client, key, intent);
else void acquire(boardRoot).catch((): void => undefined);   // the replay at attach sends it

// subscribeProviderStatus: a status subscription still never starts a service
if (isAttached(client)) sendStatusIntent(client, subscriptionId, intent);
```

| Case | Sends |
|---|---|
| Lease attached | One, from the subscribe call. |
| No lease, or lost | `acquire()`; one at attach. |
| Acquisition already pending (a read or write started it) | `acquire()` returns the same promise; one at attach. The read is posted first, as today. |
| Acquisition fails | None; the intent stays and goes out with a later lease (as today). |
| Lease lost and reattached | One per new lease (`loseLease` clears `acknowledged`). Nothing new starts the service. |
| Unsubscribe before attach | None (today: a subscribe followed by an unsubscribe). |
| Unsubscribe after send, before the answer | The stale-intent branch unsubscribes. |
| Second subscriber | Own subscription id, one send of its own. |

## Implementation checklist

- [x] Tests written and run on the unfixed code
- [x] B5: `TextTranslationProvider.run` catch; `TranslateTextPageController` retry
- [x] B7: `files.ts` scan, subfolder and page phase; guide line
- [x] B16: `session-kill.ts`, `session-output.ts`, `session.ts`
- [x] B17: `board-storage.ts` `getBoardStorageValue`
- [x] B18: `board-log.ts` `appendLine`
- [x] B19: `module-service.ts`
- [x] Tests again; `npm run typecheck`, `npm run lint`

## Tests

All paths under `integration-test/`. Run each new test by module and name.

| Bug | Module and test name | What the user does; why it fails today | Determinism |
|---|---|---|---|
| B5 | `tests/capabilities/translate/translate.test.mjs`: "a model removed after the dialog opened is offered for download" | Translate text containing a new sentinel, press Download in the consent box, get the result page. Today: failure toast, no consent box. | Fixture service: first `translate` with the sentinel answers `not-ready` and marks `es->en` missing (`installed: false`, `sizeBytes` 1000000) until `download`, which answers `download-result`. Also assert the consent text is not "0 B". |
| B5 | same file: "a provider that stays not-ready is asked once more, then reports" | Sentinel that always answers `not-ready` with "Fixture not ready (attempt N)". Expect the toast with attempt 2. Today: attempt 1. | Counter in the service, reset when the service restarts (untrust in `finally`). |
| B7 | `tests/boards/bridge/bridge.test.mjs`: "listFolder leaves out what cannot be read" (`requires: ["launch", "windows"]`) | Folder under `bridge-board/data/` with `a.txt`, `blocked.txt`, `blocked-dir/`, `closed-dir/`, `z.txt`. `denyAccess(..., "(R)")` on `blocked.txt` and `blocked-dir`, `"(RD)"` on `closed-dir`. Recursive listing returns `a.txt`, `closed-dir` (no children), `z.txt`. `listFolder(blocked-dir)` still rejects (guard). Today the first call rejects. | `tests/helpers/deny-access.mjs`; works without administrator rights. `restoreAccess` for every target in `finally`, then remove the folder. A dangling junction does **not** reproduce it: `lstat` reports a link and it is already skipped. |
| B7 | same file: "listFolder paging survives entries that vanish between pages" | `limit: 1`; read page 1, delete the second file and deny the third, follow `nextCursor`. Gets the fourth. Today `permission-denied`. | The test changes the files between two bridge calls. NTFS returns names in order. |
| B16 | new `tests/capabilities/terminal/terminal-output.test.mjs`: "output printed while the consumer paused arrives before exit" (`launch`, `windows`) | A fixture board opens `getCapability("terminal").open` with `shell: <the runner's process.execPath>`, `args: ["-e", script]`, `shellIntegration: false`. After "READY" it sends `pause`, then input; the script prints a marker and exits; after 3 s it sends `resume`. Expect the marker, then `exit`. Today the marker is missing. | Message order on one channel; 3 s is far over node-pty's 1 s. |
| B16 | same file: "a consumer that reads late still gets the end and the exit" | The board opens the channel and does **not** call `onMessage` (nothing is acknowledged). The script prints 400 numbered lines 20 ms apart, a marker, writes a flag file and exits. The test waits for the flag, then subscribes. Expect the marker and `exit` last. Today: stops at the 256-message window, no marker, no `exit`. | The flag file; the subscribe happens well inside the 10 s stall limit. |
| B16 | same file: "a session whose consumer never reads ends" (guard) | As above without subscribing; `cap.sessions()` from the same page becomes empty within 20 s. | `waitFor` poll. |
| B17 | `tests/boards/bridge/bridge-state.test.mjs`: "storage treats names every object has as ordinary keys" | `get` of `toString`, `constructor`, `__proto__` is undefined; `set("__proto__", {a:1})`, `get`, `keys` includes it, `delete` returns true. Today `get("toString")` rejects. | Direct. Delete the keys in `finally`. |
| B18 | new `tests/boards/bridge/board-log.test.mjs`: "logging continues after ui.log is deleted near its limit" | Before trusting, write `ui.log` of 256 KiB - 200 bytes. Page `console.error("first")` (wait until in the file), delete the file, `console.error` of 500 characters, then `console.error("marker")`; the marker appears in a new file. Today no file appears again. | Own module, so no size is cached for the path before; each step is awaited. Remove `ui.log` in `finally`. |
| B19 | `tests/capabilities/module-service/module-service.test.mjs`: "the first watch on a board provider is subscribed once" | New fixture board `fixtures/boards/module-service/watch-board` (service, content provider `test/watched`, scheme `us2504watch`, `watch()` counting registrations and disposals, request `watch-stats`). With the service stopped, open `us2504watch://fixture/item.txt`, then read the stats from the board page. Expect `{ watches: 1, disposed: 0 }`. Today `{ watches: 2, disposed: 1 }`. | A text page watches its source before reading it, so the subscribe precedes the lease. Poll until `watches >= 1`, then read again after 1 s. If the unfixed run shows 1, restart the app with the page open (`ctx.restartApp`) and read the stats after restore. |

Terminal fixture board: `fixtures/boards/capabilities-terminal/drain-board` (`board-manifest.json` with
`"uses": [{ "id": "terminal", "version": 1 }]`, `index.html`).

## Test results

Before the fix (all failed for the planned reason):

- `capabilities/translate`, `--test not-ready` (2): no consent box; toast shows "attempt 1".
- `boards/bridge`, `--test listFolder` (2): `permission-denied` for the whole call.
- `boards/bridge`, "storage treats names every object has as ordinary keys": `rejected`, `rejected`, `value`.
- `boards/bridge`, "logging continues after ui.log is deleted near its limit": `ENOENT` on every later append.
- `capabilities/terminal`, `--test consumer`: the paused and the late consumer lose the output; the guard passes.
- `capabilities/module-service`, "the first watch on a board provider is subscribed once": `{ watches: 3, disposed: 2 }`.

After the fix: all 10 pass.

Differences from the plan:

- `isProcessAlive` counts a process as gone only on `ESRCH`, and `OutputPump.pause()` does nothing on a closed session.
- The terminal tests use `node.exe` as the shell: the runner's own binary is Electron, which writes nothing to a
  console.
- The translate test is named "... answers not-ready and is offered for download".
- The watch fixture board needs `minBridgeVersion`; without it the board is not registered.

## Concerns (resolved)

- **Linux:** the exit watch relies on node-pty reaping the child promptly, so `kill(pid, 0)` fails within the 200 ms drain.
  Read from the node-pty source, not measured (no VM for this task). 50 ms polling runs only while a pty is paused.
- **Output a grandchild writes after the shell ended** is cut off by node-pty as before. Not this bug.
- **A consumer that never reads and whose shell is still running** keeps its session, as today. Only dead sessions are
  bounded.
- **`MAX_OUTSTANDING_REQUESTS_PER_SERVICE`:** many replayed intents can still hit `service-busy`. Unchanged; the fix sends
  fewer requests.
- **Board root removed during a scan:** children give `ENOENT` and are left out. The next call on that folder fails. Accepted.
- **Board settings** (`board-settings-bridge.ts`): the board's id is looked up among the manifest declarations before the
  store is read. No change.
- **The flush timer** cleared itself only when a flush started. When it fired during a running flush, later small output waited until
  more output came. The timer now forgets itself when it fires.
- **Board vars have the same pattern, and worse** (not part of this task, fixed in [US-2510](../US-2510-board-vars-reserved-names/README.md)): `BoardEnvStore`
  (`src/renderer/api/board-vars/BoardEnvStore.ts`) indexes plain objects with the board's `name` and `env`.
  `set(name, value, "__proto__")` gets `Object.prototype` from `next[namespace]["__proto__"]` and assigns on it: a board can
  write to `Object.prototype` of the Persephone renderer (the pattern was reproduced in node). `set("__proto__", ...)`
  loses the value and `delete("toString")` rewrites the file. Proposed as its own fix, soon: `Object.hasOwn` on every read
  level and own-property creation (`Object.defineProperty`, or refuse `__proto__` as a name or profile).

## Acceptance criteria

- A `not-ready` answer keeps its code; the translation asks once again, offers the download when a model is missing, and
  never loops.
- `listFolder` returns the readable entries of a folder with unreadable or vanished ones, on the scan and on later pages;
  an unreadable requested folder still fails; no entry is listed that today's checks would refuse.
- A shell's last output reaches a paused or slow consumer and `exit` follows it; a dead session of a consumer that reads
  nothing ends.
- `storage.get` returns undefined for every missing key and stores `__proto__` / `constructor` like any other.
- A deleted `ui.log` is created again by the next lines.
- One `watchSubscribe` per lease and intent.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/translation/TextTranslationProvider.ts` | B5 code kept |
| `src/renderer/editors/monaco/contributions/translate/TranslateTextPageController.ts` | B5 retry |
| `src/main/board-host/rpc/files.ts` | B7 |
| `assets/guides/agents/boards/files-and-app-access.md` | B7 sentence (`npm run guides:check`) |
| `src/terminal-host/session.ts`, `session-output.ts`, `session-kill.ts` | B16 |
| `src/main/board-storage.ts` | B17 |
| `src/main/board-log.ts` | B18 |
| `src/renderer/api/module-service.ts` | B19 |
| `integration-test/tests/...`, `integration-test/fixtures/...` | tests above, fixture translator service, two new fixture boards |

## No change needed

`src/main/board-file-access.ts`, `src/main/board-host/rpc/storage.ts`, `src/main/module-service/storage.ts`,
`src/main/terminal-service.ts`, `src/terminal-host/index.ts`, `session-registry.ts`, `src/shared/service-channel.ts`,
`src/module-service-host/*`, `src/renderer/content/providers/ProxyProvider.ts`,
`src/renderer/content/tree-providers/board-tree-watches.ts`, `TranslationWorkflow.ts`,
`BrowserPageTranslationController.ts`, `assets/guides/agents/text-translate.md`.
