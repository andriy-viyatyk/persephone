# US-2506: Clipboard history stores only what it was told about

**Epic:** [EPIC-264](../../epics/EPIC-264.md). Findings: MAIN-B16, MAIN-B17 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md).

## Differences from the epic design

The design holds. No Rust change is needed. Three points make it more exact:

1. **Files of a superseded event are still stored.** The file list does not come from the live clipboard: the watcher reads
   it while it holds the clipboard open, together with the exclusion flags of the same content. It cannot be another,
   unmarked content, so there is no doubt. Only text, HTML and image (read live by main) are dropped.
2. **"No answer" also counts the pings.** The time since the last pong alone gives a false error after sleep. The error needs
   both: 3 health pings sent since the last pong, and 3 seconds since the last pong.
3. **Switching history off drops the capture that is running or queued.** Today it is still written, because the disable
   operation waits behind it in the queue.

## Goal

A content read from the live clipboard is stored only when it is the content the watcher's event described. A watcher that
stops answering is reported, and a pause of the computer or of the main process is not.

## Background

Both findings exist in today's code.

- `snip-tool/src/clipboard_watch.rs`: on `WM_CLIPBOARDUPDATE` the message thread reads `GetClipboardSequenceNumber()`
  (line 211), then takes a snapshot (flags and file list, one open clipboard), then writes the event. A separate input thread
  answers `{"type":"ping"}` with `pong { sequence: current number, lastEmittedSequence }`. Both write stdout under one mutex.
- `src/main/clipboard-service.ts`: `processSidecarLine` queues `captureChange(event)` on `mutationQueue`. `captureChange`
  calls `clipboard.read()` and `getType()` when its turn comes. Nothing compares the event with the clipboard of that moment.
- `pingWatcher` moves `lastPingDeadline` 3 s ahead on every 1 s tick, so a hung watcher never passes it. After sleep or a
  blocked main process one tick is past the old deadline and reports an error, because timers run before the waiting pong
  is read.
- `src/shared/pending-requests.ts` (`PendingRequests`) is the shared primitive for a request with a time limit (guardrail 1).

### The watcher when its flags are newer than its sequence

The number is read before the snapshot, so the snapshot shows the content of that number or a newer one, never an older one
(`snapshot_clipboard_retrying` retries only while the number is unchanged, but the first attempt can already see newer
content, for example after waiting for another writer to close). This is safe with the check below: a newer content means
the current number differs from `event.sequence`, so no live content is stored under that event. Flags of a newer excluded
content only exclude more. The newer content has its own event.

`sequence` equal in the pong after the read therefore proves that nothing changed from the moment the watcher handled the
event until after the read: flags, files and read content are the same content.

### Experiment: late rendering (Windows 11, build 26300)

Made-up marked text, user clipboard saved and put back, only numbers printed.

| Owner | Reader | Number at copy | Number after the read | New `WM_CLIPBOARDUPDATE` |
|---|---|---|---|---|
| `OleSetClipboard` without flush (`Clipboard.SetDataObject(obj, false)`), text, HTML, bitmap | Electron `clipboard.read()` + `getType()` in another process | N | N | none |
| `SetClipboardData(CF_UNICODETEXT, NULL)` + `WM_RENDERFORMAT` (render request counted: 1) | the same | N | N | none |
| both of the above | a second thread with `GetClipboardData`, also synthesized `CF_TEXT` | N | N | none |
| flushed copy (`SetDataObject(obj, true)`) | second thread | N (two events, both N) | N | none |

So the plain equality rule keeps late-rendered copies. Two events with one number are both valid, and the history removes
the duplicate by hash. See Concerns for the Microsoft remark that says otherwise.

## Rules and their owners

| Rule | Owner | Reuses |
|---|---|---|
| Sending a ping, matching a pong, time limit, "watcher is silent" | new `src/main/clipboard-watch-ping.ts`, class `ClipboardWatcherPing` | `PendingRequests` |
| Live content is stored only when the clipboard still holds the event's content | `captureChange` in `clipboard-service.ts` (its only reader of the live clipboard) | `ClipboardWatcherPing.currentSequence` |
| Health state and its messages | `clipboard-service.ts`, unchanged | `processPong` |

## Implementation plan

- [x] 1. Write the tests (see Tests) and run them on the unfixed code.
- [x] 2. New `src/main/clipboard-watch-ping.ts`.
- [x] 3. `clipboard-service.ts`: capture check, health check, disable.
- [x] 4. Guide sentence (done), `key-files.md` and `folder-structure.md` rows.
- [x] 5. Tests again, `npm run typecheck`, `npm run lint` (typecheck, lint and `guides:check` pass; see Test results).

### 2. `src/main/clipboard-watch-ping.ts`

The watcher answers each ping once and in order, so the n-th pong answers the n-th ping. Count pongs; do not give a pong to
"the oldest waiting request", which would hand a late answer of a timed-out ping (read before the clipboard was read) to
the next question.

```ts
import { PendingRequests } from "../shared/pending-requests";

const PING_LINE = '{"type":"ping"}';
const SILENT_PING_COUNT = 3;
const SILENT_AFTER_MS = 3_000;

/** Pings to the clipboard watcher. It answers every ping once, in order: the n-th pong answers the n-th ping. */
export class ClipboardWatcherPing {
    private sent = 0;
    private answered = 0;
    private readonly questions = new PendingRequests<number>();
    /** Pings that asked for the sequence; their pongs do not judge the watcher's health. */
    private readonly questionPings = new Set<number>();
    private healthPingsUnanswered = 0;
    private lastPongAt = 0;

    constructor(private readonly write: (line: string) => boolean) {}

    /** A health ping. False when the watcher does not accept it. */
    sendHealthPing(): boolean {
        if (!this.send()) return false;
        this.healthPingsUnanswered += 1;
        return true;
    }

    /** The clipboard sequence number now, or null when the watcher gives no answer in time. */
    currentSequence(timeoutMs: number): Promise<number | null> {
        if (!this.send()) return Promise.resolve(null);
        this.questionPings.add(this.sent);
        const { promise } = this.questions.create(timeoutMs, undefined, { id: this.sent });
        return promise.catch((): null => null);
    }

    /** Take a pong. True when it answers a health ping. */
    accept(sequence: number): boolean {
        this.answered += 1;
        this.healthPingsUnanswered = 0;
        this.lastPongAt = Date.now();
        if (!this.questionPings.delete(this.answered)) return true;
        this.questions.settle(this.answered, sequence);
        return false;
    }

    /** Start the silence measurement again (health monitoring starts). */
    resetSilence(): void {
        this.healthPingsUnanswered = 0;
        this.lastPongAt = Date.now();
    }

    /** Both are needed: a pause of the computer passes time without pings. */
    isSilent(): boolean {
        return this.healthPingsUnanswered >= SILENT_PING_COUNT && Date.now() - this.lastPongAt >= SILENT_AFTER_MS;
    }

    /** The watcher process is new or gone: waiting questions get null. */
    reset(): void {
        this.sent = 0;
        this.answered = 0;
        this.questionPings.clear();
        this.questions.failAll(new Error("The clipboard watcher stopped."));
        this.resetSilence();
    }

    private send(): boolean {
        if (!this.write(PING_LINE)) return false;
        this.sent += 1;
        return true;
    }
}
```

The class has no timer and no dependency on the panel, so a question works while the Clipboard panel is closed.

### 3. `src/main/clipboard-service.ts`

Create the owner after `sidecar`: `const watcherPing = new ClipboardWatcherPing((line) => sidecar.writeLine(line));`.
Add `const SEQUENCE_ANSWER_TIMEOUT_MS = 3_000;`. Remove `PONG_TIMEOUT_INTERVALS`, `PING_INTERVAL_MS` stays.
Remove `lastPingDeadline`.

**Capture.** Move the three `clipboard.read()` / `getType()` blocks (lines 232-268) unchanged into
`readLivePayloads(formats): Promise<CapturedPayload[]>`.

```ts
// before
async function captureChange(event) {
    if (!enabled || event.exclusion.excluded) return;
    ... files from the event, then clipboard.read() and getType() ...
    if (!enabled) return;
    await history.capture(payloads, files, event.timestampMs);
}

// after
async function captureChange(event: ClipboardChangeEvent): Promise<void> {
    if (!enabled || event.exclusion.excluded) return;
    // The files were read with the exclusion flags; everything else is read from the clipboard of now.
    const files = event.files && isValidFileList(event.files) ? event.files : null;
    let payloads: CapturedPayload[] = [];
    if (lastEmittedSequence === event.sequence) {
        payloads = await readLivePayloads(event.formats);
        if (payloads.length &&
            await watcherPing.currentSequence(SEQUENCE_ANSWER_TIMEOUT_MS) !== event.sequence) payloads = [];
    }
    if (!enabled) return;
    await history.capture(payloads, files, event.timestampMs);
}
```

- `lastEmittedSequence` is the newest event received (`markEmittedSequence` sets it for every event line, excluded ones too).
  The first comparison only avoids reading and encoding a content that is already replaced. The pong is the real check: a
  newer change may not have its event yet.
- `history.capture` already returns when there is no payload and no files.
- Stdout lines are not queued, so waiting for a pong inside the queue cannot block the pong.
- A copy made by Persephone (`ownerTrusted`, not excluded) passes as before: its own event carries the current number.
  A copy of a stored row queues its event behind the copy operation.

**Pong routing** in `processSidecarLine`:

```ts
if (isClipboardPong(parsed)) {
    if (watcherPing.accept(parsed.sequence)) processPong(parsed);
    return true;
}
```

Sequence questions must not reach `processPong`: several of them in a burst of copies would count as
`DEAF_AHEAD_PONG_THRESHOLD` pongs and report "deaf". `processPong` itself does not change; it already restores "healthy"
after "error" when a late pong arrives.

**Health check:**

```ts
function pingWatcher(): void {
    if (!sidecar.isRunning) return;
    if (watcherPing.isSilent() && health !== "error") {
        health = "error";
        lastError = "Clipboard watcher did not answer a health ping";
        broadcastStatus();
    }
    if (!watcherPing.sendHealthPing()) { /* existing "did not accept a health ping" branch */ }
}
```

`startPingMonitoring` calls `watcherPing.resetSilence()` in place of setting `lastPingDeadline`; `stopPingMonitoring` drops
that line.

**Reset:** call `watcherPing.reset()` in `resetHealthForStart`, in `onUnexpectedExit` and in `shutdownClipboard` (so that
`flushClipboardHistory` does not wait for a pong at quit).

**Disable:**

```ts
export function setClipboardEnabled(value: boolean, cap: number): Promise<ClipboardStatus> {
    // A capture that runs or waits in the queue must not write after history was switched off.
    if (!value) enabled = false;
    return enqueue(() => setEnabledInternal(value, cap));
}
```

**Clear** needs no change: it is queued behind the running capture, so it removes that item too.

### 4. Docs

- `assets/guides/screens/settings.md`, "Clipboard history": add "A copy that is replaced before Persephone has read it is not
  stored." (`npm run guides:check`).
- `doc/architecture/key-files.md` (row "Clipboard history service") and `doc/architecture/folder-structure.md` (main folder
  list): add `clipboard-watch-ping.ts`.

No catalog messages change, so no translations.

## Tests

New file `integration-test/tests/tools/clipboard/capture-guard.test.mjs`, run with
`npm run test:ui -- --area tools/clipboard/capture-guard`. All use the real watcher and `inMain`
(`tests/helpers/main-script.mjs`). Verified: the main script's `electron.clipboard.read` is the property the service calls
and can be replaced; Electron can write the marker as
`electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"`.

Each test that writes saves all clipboard formats first (`clipboard.read()` + `getType()` into `globalThis` of the main
process, nothing returned or logged) and writes them back with the marker added in `finally`; it also restores any replaced
function there. All texts are made up. Every test clears the test profile's history and switches the setting off at the end.

| Test | What happens | Why it fails today |
|---|---|---|
| A copy replaced by a marked copy is not stored | `clipboard.read` is replaced for one call: it restores itself, writes made-up text B, waits 500 ms, writes made-up marked text S, sets a flag, then reads. The test copies text A, waits for the flag, copies text C, waits for C in `app.clipboard.items`. Expect no item with A, B or S. | The capture of A reads S and stores it (and B's capture stores S too). |
| Switching history off drops the running capture | The replaced `read` waits on a promise kept in `globalThis`. Copy A, wait until `read` is entered, set `clipboard.enabled` false, wait 1 s, release, wait 1 s, switch on again. Expect no item with A. | A is written by the running capture. |
| A watcher that does not answer is reported, and recovery clears it | Open the Clipboard panel. Find the watcher: `persephone-snip.exe` whose parent is `process.pid` of the test app's main process. Suspend it (PowerShell, `NtSuspendProcess`) from the test runner, wait up to 10 s for the `clipboard-health` badge, resume in `finally`, wait for the badge to go. | The badge never appears. |
| A blocked main process is not a missing answer | Panel open. `inMain` wraps `openWindows.send` to record `eClipboardStatusChanged` payloads, waits 2 s, busy-loops 5 s, then the test waits 2 s. Expect no recorded status with `health: "error"`; restore `send`. | The first tick after the loop is past the deadline and sends "error". |

Guards: the three desktop tests of `tools/clipboard/clipboard.test.mjs` are not rewritten; "Copying a stored clipboard row
captures a new top entry" is the one that covers Persephone's own write, so run it once by name after the fix.

**Smoke test (manual, once):** from an STA PowerShell, `Clipboard.SetDataObject` of a made-up text with `$false` while the
script pumps messages for a few seconds; the text appears in the history of the running app.

**Not tested:** sleep and resume; late rendering as an automated test; Windows 10; an Office application as the owner; the
file list of a superseded event; a clipboard clear during a capture (unchanged queue order).

## Test results

File: `integration-test/tests/tools/clipboard/capture-guard.test.mjs`. Every test name starts with "Capture guard:". Run
with `npm run test:ui -- --area tools/clipboard --test "Capture guard"` (the area of the file is `tools/clipboard`).
The last copy of the first test is a late-rendered one (a PowerShell owner with `SetDataObject` and no flush), which
stands for the manual smoke test.

| Test | Unfixed | Fixed |
|---|---|---|
| a watcher that does not answer is reported, and recovery clears it | failed: the badge never appeared | passed |
| a blocked main process is not a missing answer | failed: one "error" status | passed |
| a copy replaced by a marked copy is not stored | failed: the marked copy was stored | passed |
| switching history off drops the running capture | failed: the copy was stored | passed |

The last two write the OS clipboard, and a test cannot put a copied file list back. They ran inside a script that kept the
file list and wrote it back. Not run: "Copying a stored clipboard row captures a new top entry" in `clipboard.test.mjs`,
which covers Persephone's own copy (pre-release run).

## Concerns

- **Microsoft's remark** on `GetClipboardSequenceNumber`: "If clipboard rendering is delayed, the sequence number is not
  incremented until the changes are rendered." On build 26300 a confirmed render did not move the number. If a Windows
  version did move it at render time, a late-rendered copy would be missing from the history (no unmarked content would be
  stored). Resolution: implement the equality rule; do not add a tolerance for a moved number, because it could not tell a
  render from a newer copy whose event is not there yet. If such a report appears, the fix belongs in the watcher (render
  the wanted formats of a not-excluded content before reading the number).
- **Copies in quick succession** are lost except the last one that can still be read. This is the intended result: the older
  content is no longer on the clipboard.
- **A program that rewrites the clipboard right after a copy** (clipboard tools, remote desktop) raises its own event, and
  that content is stored if it is not marked.
- **No answer within 3 s** (watcher busy or main process blocked right after the ping): the live content is not stored.
  Accepted: in doubt nothing is stored.
- **Quick off then on of the setting** while a capture runs: the queued enable operation sets `enabled` again before the
  disable operation runs. The end state is right; no special case.
- **A pong of the old process after `reset()`** would shift the count. `reset()` runs at the next start, after
  `stopAndWaitGracefully` has seen the old process exit. No change.

## Acceptance criteria

- Live text, HTML and image are stored only when a pong received after the read carries `event.sequence`.
- A marked copy made while older events wait or run never reaches the disk.
- Late-rendered and ordinary copies, and Persephone's own copies, are still stored.
- No capture writes after history was switched off.
- A hung watcher shows "error" within about 4 s with the panel open and returns to healthy when it answers.
- A blocked main process or sleep shows no error.
- `npm run typecheck` and `npm run lint` pass; the new tests pass.

## Files changed

| File | Change |
|---|---|
| `src/main/clipboard-watch-ping.ts` | New: ping and pong owner |
| `src/main/clipboard-service.ts` | Capture check, health check, disable |
| `integration-test/tests/tools/clipboard/capture-guard.test.mjs` | New: four tests |
| `assets/guides/screens/settings.md` | One sentence |
| `doc/architecture/key-files.md`, `doc/architecture/folder-structure.md` | Name the new file |

## Files that need no change

`snip-tool/src/clipboard_watch.rs` (and so no binary build), `src/main/clipboard-history-store.ts`,
`src/main/sidecar-process.ts`, `src/ipc/contracts/clipboard.ts`, `src/ipc/main/clipboard-handlers.ts`,
`src/renderer/api/clipboard-history.ts`, `src/renderer/editors/clipboard/ClipboardSecondaryView.ts`,
`integration-test/tests/tools/clipboard/clipboard.test.mjs`.
