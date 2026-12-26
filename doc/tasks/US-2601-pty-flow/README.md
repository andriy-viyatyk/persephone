# US-2601: One place that decides whether the pty may run

## Status

**Status:** Implemented, tests after the change not yet run
**Priority:** High
**Epic:** [EPIC-280](../../epics/EPIC-280.md)
**Findings:** PLAT2-1, PLAT2-B1, PLAT2-B2
([02-board-platform.md](../../reviews/code-review-2026-12-24/02-board-platform.md)), and the small item
"`ensureHost` forks before it checks `disposed`".

## Goal

A terminal survives any amount of output, also while its page is away or is attaching, and a fault in one session never ends the
other sessions. One class (`PtyFlow`) decides whether the pty runs.

## Background

### The code today

- `src/terminal-host/session-output.ts` (`OutputPump`) pauses and resumes the pty for several reasons, spread over five methods:
  - `pause()` is called by `TerminalSession.onChannelMessage` (the board's `pause` message), `push` (channel window full),
    `resumeIfWritable` and `send` (two places). It also starts the exit watch.
  - the private `resume()` is called by the exit watch, `unbind()` and `resumeIfWritable`.
  - The only outside sender of `pause` / `resume` messages is the Terminal board (`assets/boards/terminal/terminal-tab.js`,
    `writeOutput`, high and low water of its own xterm). That contract does not change.
- `src/terminal-host/screen-mirror.ts` writes to `@xterm/headless` and never looks at the parse queue.
- `TerminalSession.attach` binds the pump with `hold = true`. While holding, `push` returns **before** the line that pauses the pty.
- `push` and `send` call `overflow()` above 1 MiB of pending text. `onFatal` is `end()`, which kills the shell.
- `TerminalService.ensureHost` (`src/main/terminal/terminal-service.ts`) forks before it looks at `this.disposed`.

### Verified, and measured

Measured with small node scripts (node-pty 1.1.0, @xterm/headless 6.0.0, Windows 11 ConPTY; also with the repo's electron binary and
`ELECTRON_RUN_AS_NODE=1`, same results):

- **PLAT2-B1 is real** (from the code). It needs more than 1 MiB of output between `pump.bind(next, true)` and the end of
  `sendScreen`. `sendScreen` blocks when the channel window of 256 messages is full, so a consumer that is slow to read the screen is
  enough, not only a slow parse.
- **`pause()` is exact.** It pauses the Node socket. 60 pauses inside `onData` during a flood gave **0** data events while paused.
  So "ConPTY keeps delivering some chunks after pause()" does not happen at the JavaScript level: node keeps the rest in its own
  buffer. Nothing was lost and the flood finished.
- **Parse speed** of the mirror: 30 to 70 million characters per second (short lines, colored, 200 columns, CJK).
- **Output speed of ConPTY:** 0.4 MB/s for very short lines, about 6 MB/s for long ones. So **PLAT2-B2 cannot be reproduced through
  ConPTY** on this computer: the parser is at least 5 times faster. The throw itself is confirmed: after about 50 million queued
  characters `write` throws "write data discarded, use flow control to avoid losing data", and keeps throwing until the queue is parsed.
  Linux ptys are faster, so the bug stays plausible there.
- `term.dispose()` does **not** cancel queued `write` callbacks: they still run, and `write` after dispose does not throw.
  `serialize()` on a disposed terminal logs an xterm leak warning.
- A full serialization: 16 to 100 ms for 80 to 200 columns (2.4 MB when every cell has a color); 0.8 s and 10 MB for 5000 lines of 2000
  columns.

### `MAX_PENDING_BYTES` and `overflow` are removed

With `PtyFlow` the pty is paused as soon as the pump cannot send (`channel`) or does not want to (`attach`). Because `pause()` is exact:

- during an attach hold `pending` gets **nothing** (the pump is new, `pending` is empty, and the hold is taken in the same synchronous
  step as the bind);
- with a full channel `pending` holds at most about one data event more than one flush;
- after the process ended the holds are dropped, and what is left is only the buffers of node and the operating system (today's code
  already exempts this case).

The limit is therefore unreachable, and its only effect would be to kill a shell. Remove `MAX_PENDING_BYTES`, `overflow()` and the
`channel-backpressure` throw in `send`. The code `channel-backpressure` itself stays (audio uses it, and it is part of
`CapabilityErrorCode`).

## Design and owners

| Rule | Owner |
|------|-------|
| Whether the pty is paused; never paused after the process ended; exit watch | new `PtyFlow` (`src/terminal-host/pty-flow.ts`) |
| Reasons `consumer`, `channel`, `attach` | `OutputPump` |
| Reason `mirror` (parse backlog) | `ScreenMirror` |
| A data handler that throws ends only its session | `TerminalSession.onPtyData` |

Nobody else calls `pty.pause()` or `pty.resume()`.

## Implementation plan

### 1. New file `src/terminal-host/pty-flow.ts`

```ts
import type { IPty } from "./session-types";
import { isProcessAlive } from "./session-kill";

/** A paused pty of an ended process is resumed within this; node-pty drops its held output after 200 ms (Linux) / 1 s (Windows). */
const EXIT_WATCH_MS = 50;

export type PtyHold = "consumer" | "channel" | "attach" | "mirror";

/**
 * The one place that decides whether the pty may run: paused while at least one hold is set, never after the process
 * ended. Nobody else calls `pause()` or `resume()`.
 */
export class PtyFlow {
    private readonly holds = new Set<PtyHold>();
    private pty: IPty | undefined;
    private paused = false;
    private over = false;
    private exitWatch: ReturnType<typeof setInterval> | undefined;

    /** Holds set before the spawn apply now. */
    start(pty: IPty): void { this.pty = pty; this.apply(); }
    hold(reason: PtyHold): void { this.holds.add(reason); this.apply(); }
    release(reason: PtyHold): void { this.holds.delete(reason); this.apply(); }
    /** The process ended or the session closes: run for good, so that node-pty hands out what it holds. */
    end(): void { this.over = true; this.apply(); }

    private apply(): void {
        const pty = this.pty;
        if (!pty) return;
        const pause = !this.over && this.holds.size > 0;
        if (pause === this.paused) return;
        this.paused = pause;
        if (pause) {
            pty.pause();
            this.exitWatch = setInterval(() => { if (!isProcessAlive(pty.pid)) this.end(); }, EXIT_WATCH_MS);
        } else {
            clearInterval(this.exitWatch);
            this.exitWatch = undefined;
            pty.resume();
        }
    }
}
```

A release followed at once by a hold (take-over) is safe: `resume()` of a Node stream delivers on the next tick, and the `pause()` comes first.

### 2. `src/terminal-host/session-output.ts` (`OutputPump`)

- Remove: `MAX_PENDING_BYTES`, `EXIT_WATCH_MS`, the `isProcessAlive` import, the fields `processGone`, `exitWatch`, `consumerPaused`, the
  methods `pause`, `resume`, `stopExitWatch`, `overflow`.
- `OutputPumpOptions`: replace `pty()` with `flow: PtyFlow`. Keep `isClosed` and `onFatal`; change the `onFatal` comment to "(a broken channel)".
  Remove the `IPty` import.
- `bind`, `unbind`, the consumer pause:

```ts
bind(channel: ServiceChannel, hold = false): void {
    this.channel = channel;
    this.holding = hold;
    if (hold) this.options.flow.hold("attach");
}

/** Without a channel the pump holds nothing back; only the mirror can still pause the pty. */
unbind(): void {
    this.channel = undefined;
    this.pending = "";
    this.holding = false;
    this.waitingForWritable = false;
    this.clearTimer();
    this.options.flow.release("consumer");
    this.options.flow.release("channel");
    this.options.flow.release("attach");
}

/** The consumer's own `pause` / `resume` messages. */
setConsumerPaused(paused: boolean): void {
    if (paused) { this.options.flow.hold("consumer"); return; }
    this.options.flow.release("consumer");
    this.resumeIfWritable();
}
```

- `push`:

```ts
push(data: string): void {
    if (!this.channel || !data) return;
    this.pending += data;
    if (this.holding) return;
    if (!this.channel.writable) this.options.flow.hold("channel");
    if (Buffer.byteLength(this.pending, "utf8") >= OUTPUT_CHUNK_BYTES) void this.flush();
    else if (!this.timer) this.timer = setTimeout(/* unchanged */);
}
```

- `resumeIfWritable` (same shape, the consumer check goes):

```ts
resumeIfWritable(): void {
    const channel = this.channel;
    if (!channel || this.options.isClosed()) return;
    if (!channel.writable) {
        this.options.flow.hold("channel");
        // unchanged: register one `whenWritable` waiter
    } else if (!this.pending) this.options.flow.release("channel");
}
```

- `send`: the two `this.pause()` become `this.options.flow.hold("channel")`. Delete the `MAX_PENDING_BYTES` line. The catch becomes:

```ts
} catch {
    if (this.channel === channel && !this.options.isClosed()) this.options.onFatal({ code: "handler-closed", message: "Terminal output channel closed." });
}
```

- `sendScreen`: after `this.holding = false;` add `this.options.flow.release("attach");`, then `void this.flush();`. The early returns stay:
  there the channel is gone, and `unbind` or `end` releases.
- `flush` and `drain` do not change. The output order stays: screen, held output, exit.

### 3. `src/terminal-host/screen-mirror.ts`

```ts
/** Unparsed characters: above HIGH the pty waits, at LOW it runs again. xterm throws above 50 million. */
export const MIRROR_BACKLOG_HIGH_CHARS = 1024 * 1024;
export const MIRROR_BACKLOG_LOW_CHARS = 256 * 1024;

constructor(cols: number, rows: number, private readonly flow: PtyFlow) { /* unchanged */ }

private backlog = 0;
private disposed = false;

/** Never awaited. The newest output is always queued; a backlog holds the pty. */
write(data: string): void {
    if (this.disposed) return;
    const length = data.length;
    this.term.write(data, () => {
        this.backlog -= length;
        if (!this.disposed && this.backlog <= MIRROR_BACKLOG_LOW_CHARS) this.flow.release("mirror");
    });
    this.backlog += length;
    if (this.backlog > MIRROR_BACKLOG_HIGH_CHARS) this.flow.hold("mirror");
}

snapshot(): Promise<string> {
    return new Promise((resolve, reject) => this.term.write("", () => {
        if (this.disposed) { resolve(""); return; }
        try { resolve(this.serializer.serialize()); } catch (error) { reject(error); }
    }));
}

dispose(): void {
    this.disposed = true;
    this.flow.release("mirror");
    this.term.dispose();
}
```

The callback of `write` always runs later (xterm parses on a timer), so counting after the call is safe, and a `write` that throws
counts nothing. A throw inside a `write` callback would be an uncaught exception that ends the host, so `serialize` is inside `try`.
A rejected snapshot ends that session through the existing `.catch` of `attach` in `index.ts`.

The `write("", ...)` of `snapshot` runs after at most HIGH characters plus one chunk, also while the pty is paused, so an attach always
finishes parsing. `sendScreen` then waits for the consumer; a consumer that never reads keeps the pty paused (the same as a live consumer
that does not read), until it reads, the frame goes away (`unbind`) or the shell ends.

### 4. `src/terminal-host/session.ts`

- Import `PtyFlow`. Field: `private readonly flow = new PtyFlow();` (a field initializer, so it exists in the constructor).
- Constructor: `new ScreenMirror(cols, rows, this.flow)`; pump options `flow: this.flow` instead of `pty: () => this.pty`.
- `run`: after `this.pty = pty;` add `this.flow.start(pty);`.
- `onPtyData`: a fault ends this session only. The body stays as it is, inside `try`:

```ts
private onPtyData(data: string): void {
    if (this.state === "closed") return;
    try {
        // ... existing body ...
    } catch (error) {
        // An exception that leaves node-pty's data event would end the host and every terminal in it.
        console.error("Terminal session output failed.", error);
        this.end({ code: "handler-closed", message: errMessage(error, "Terminal output failed.") });
    }
}
```

- `onPtyExit`: after `this.exitInfo = ...` add `this.flow.end();`.
- `onChannelMessage`: `pause` -> `this.pump.setConsumerPaused(true);`, `resume` -> `this.pump.setConsumerPaused(false);`.
- `resizeTo`: `if (!this.exitInfo) try { this.pty?.resize(cols, rows); } catch { /* ... */ }` with the comment "The process ended but its
  exit event has not arrived yet; node-pty refuses the resize." (Found while reading node-pty: on Windows the resize throws in the second
  between the end of the process and the exit event, and in `attach` that throw would close the session with its final screen.)
- `end`: add `this.flow.end();` before `killPty` (a paused socket is resumed before the kill).
- `clearTimers`: remove `this.pump.stopExitWatch();`.
- `attach`, `reportExit`, `unbindChannel`, `bindChannel` do not change. Attach cases, all covered by the reasons:
  - a second attach overtakes: `unbindChannel` releases `attach`, the new bind sets it again; the old `attach` returns at
    `this.binding?.channel !== next`;
  - the consumer closes during the attach: `onChannelClose` -> `unbind` or `end`, both release;
  - the shell ends during the attach: the exit watch drops all holds, output goes to `pending`, then screen, output, exit;
  - a session that is still `starting` (or not spawned yet): the hold is recorded and `start` applies it.
- States and limits that do not change: `startupOutput` and `STARTUP_BUFFER_LIMIT_BYTES` (64 KiB, far below any hold limit); a
  non-resumable session has no mirror and only the reasons `consumer` and `channel`.

### 5. `src/main/terminal/terminal-service.ts`, `ensureHost`

After the `signal.aborted` line:

```ts
if (this.disposed) throw codedError("cancelled");
```

### 6. No change

`src/terminal-host/index.ts` (it already closes a session whose `attach` rejects), `session-kill.ts` (`isProcessAlive` gets a new importer
only), `session-registry.ts`, `session-launch.ts`, `terminal-messages.ts`, the Terminal board, the bridge and `BOARD_BRIDGE_VERSION`.
No `process.on("uncaughtException")`: it would hide faults. No new message in `src/shared/i18n/en/`.

### 7. Documents

- [key-files/boards-host.md](../../architecture/key-files/boards-host.md): add `/src/terminal-host/pty-flow.ts` to the terminal host row.
- [capabilities.md](../../architecture/capabilities.md), near the row for `terminal-service.ts` / `session-registry.ts`: two sentences: the
  terminal host pauses a pty through `PtyFlow` only (reasons `consumer`, `channel`, `attach`, `mirror`), never after the process ended;
  output never ends a session.
- User guide: no change needed beyond the release note that `/userdoc` writes.

### 8. Tests

Add to `integration-test/tests/capabilities/terminal/terminal-output.test.mjs`, with `terminalTest` (`launch`, `windows`). Write them first
and run them on the unfixed code.

Shared changes:

- `withTerminal(ctx, script, run, size = { cols: 80, rows: 24 })`; `size` goes into the open options.
- A helper that reloads the board frame and attaches again **without** `onMessage` (messages then wait unacknowledged in the channel):

```js
async function attachAgain(page, size) {
    await page.editor.evaluate(`async () => {
        window.terminal ??= await window.persephone.getCapability("terminal", { version: 1 });
        const [session] = (await window.terminal.sessions()).sessions;
        window.channel = await window.terminal.attach({ sessionId: session.id, cols: ${size.cols}, rows: ${size.rows} });
        window.messages = [];
    }`);
}
```

  After `page.editor.reload()` it is a new document, so `window.terminal` is made again. The window keeps the sessions: a frame reload
  is a detach.
- `historyScript(flag, floodLines)` for node: prints 5100 lines `H000001 <1980 x h>` with one `write`, then in its callback writes the flag
  file; on the first stdin data it prints `floodLines` lines `F000001 <100 x f>` with `drain` handling, then `FLOOD-END`, then
  `process.exit(0)`. Size `{ cols: 2000, rows: 24 }`. The serialized screen is then about 10 MB, which is more than the 255 chunks of 32 KiB
  that fit in the channel window after `opened`, so `sendScreen` waits for the consumer **every time**. This was measured (10 149 085
  characters of output, screen 9 993 798, 40 000 flood lines in 5 s, none lost).
- Result, computed inside the page (do not return megabytes):

```js
const text = window.messages.filter((m) => m.type === "output").map((m) => m.data).join("");
return { history: text.includes("H005100"), flood: new Set([...text.matchAll(/F(\d{6}) f/g)].map((m) => m[1])).size,
    end: text.includes("FLOOD-END"), last: window.messages.at(-1)?.type };
```

**Test A: "heavy output while a reloaded page attaches again does not end the shell"** (fails on the unfixed code)

1. Open with `historyScript(flag, 40000)` and no `onMessage`. `await page.editor.reload()`.
2. Wait for the flag (30 s), then 2 s (the history is now in the mirror).
3. `attachAgain`. Wait 2 s, then `window.channel.send({ type: "input", data: "go\r" })`. The flood is then output after the screen
   boundary, while the screen is still being sent.
4. Wait 5 s. Expect `sessions().sessions.length` to be 1. **Unfixed: 0**, because more than 1 MiB of held output ends the shell with
   `channel-backpressure`. Fixed: the pty is paused.
5. Subscribe, wait for `exit` (30 s). Expect `{ history: true, flood: 40000, end: true, last: "exit" }`.

Output is bounded: about 15 MB in all.

**Test B: "a shell that ends while an attach holds it loses nothing"** (guard; also covers a second attach)

1. Same setup with `historyScript(flag, 10)`.
2. `attachAgain` twice (the second takes over while the first still sends the screen). Wait 2 s, send `go`, wait 3 s (longer than the
   second in which node-pty keeps the output of an ended process).
3. Subscribe, wait for `exit`. Expect `{ history: true, flood: 10, end: true, last: "exit" }`.

It passes on the unfixed code (the pty is never paused there). It fails if the `attach` hold loses the exit watch.

**Test C: "a detached session that floods keeps the newest output and its exit"** (guard)

1. Script: polls every 100 ms for a go file; then prints 150 000 lines `D000001 <100 x d>` (about 16 MB, about 4 s) with `drain` handling,
   then `FLOOD-END`, writes the flag and exits. Default size, no `onMessage`.
2. `page.editor.reload()`, then write the go file (the flood is all detached).
3. Wait for the flag, then until `sessions()` shows `exited` (30 s). `attachAgain`, subscribe, wait for `exit`.
4. Expect the output to contain `D150000` and `FLOOD-END`, not `D000001` (scrollback of 5000 lines), and `exit` last.

### Results before the change (2026-12-24, dev target, source unchanged)

Run one at a time with `npm run test:ui -- --area capabilities/terminal --test "<name part>"`.

| Test | Result on the unfixed code |
|------|----------------------------|
| A: heavy output while a reloaded page attaches again does not end the shell | **Fails**, as expected: after `go` there are 0 sessions instead of 1 (the held output is above 1 MiB and the shell is ended) |
| B: a shell that ends while an attach holds it loses nothing | Passes (guard) |
| C: a detached session that floods keeps the newest output and its exit | Passes (guard) |

**What gets no failing test, and why**

- PLAT2-B2 (the `mirror` reason): ConPTY is at least 5 times slower than the parser, so no flood reaches the limit on Windows. The
  review and this plan confirm the throw with the installed `@xterm/headless`; the fix is the backlog counter above. Test C only guards it.
- The `try` in `onPtyData`: no input from a test can make it throw.
- `ensureHost` after `dispose`: only a call during quit reaches it.

The existing three tests of `terminal-output.test.mjs` cover the reasons `consumer` and `channel` and the exit watch; they are not changed.

## Concerns

- A process that the shell leaves behind can keep writing to the console after the shell ended. The holds are off then, so only the parser
  limits it. ConPTY is much slower than the parser; if `write` still threw, the `try` in `onPtyData` ends that one session.
- A consumer that attaches and never reads now blocks the shell instead of losing it. This is the same as normal backpressure.
- The throughput does not change: the mirror holds the pty only above 1 MiB of backlog.

## Acceptance criteria

- [x] Only `pty-flow.ts` calls `pause()` or `resume()` on a pty.
- [ ] Heavy output during a re-attach does not end the shell; screen, held output and exit arrive in this order.
- [ ] A detached flood keeps the newest output; the mirror backlog is limited.
- [x] An exception in one session's data handler ends only that session.
- [x] `ensureHost` does not fork after `dispose`.
- [ ] Tests A, B and C pass (A fails before the change); `npm run typecheck` and `npm run lint` pass; documents are updated.

## Files changed

| File | Change |
|------|--------|
| `src/terminal-host/pty-flow.ts` | new: holds, pause and resume, exit watch |
| `src/terminal-host/session-output.ts` | uses `PtyFlow`; overflow limit removed |
| `src/terminal-host/screen-mirror.ts` | backlog counter, `mirror` hold, safe dispose and snapshot |
| `src/terminal-host/session.ts` | owns the flow; guarded data handler and resize |
| `src/main/terminal/terminal-service.ts` | no fork after dispose |
| `integration-test/tests/capabilities/terminal/terminal-output.test.mjs` | three tests |
| `doc/architecture/key-files/boards-host.md`, `doc/architecture/capabilities.md` | new file and rule |
