# US-2338: Terminal host session as a class with one teardown path

**Epic:** [EPIC-237](../../epics/EPIC-237.md) (main-owned capability channel backend) · **Finding:** BRT-9
([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) · **Order:** last of three. This task
touches `src/main/terminal-service.ts` only at `validateAttach` (the size predicate); US-2336 and US-2337 rewrite the
rest of that file first, so find lines by symbol.

## Goal

One terminal host session is a `TerminalSession` class with one lifecycle state field, one end path (`end`) and one
channel-unbind path (`unbindChannel`), instead of a 288-line closure with about 15 mutable `let`s and two teardown
functions (`finish`, `close`). One exported `isTerminalSize` replaces four copies of the size check. The in-band
messages, close reasons, replay order, startup buffering, back-pressure and the `session-closed` /
`session-detached` notifications to main do not change (two deliberate edge-case deltas are listed in Concerns).

## Background

### What the code does today (`src/terminal-host/session.ts`, `startTerminalSession`)

State is spread over booleans and optional variables:

| Variable | Meaning in the code |
|----------|---------------------|
| `closed` | `finish` / `close` ran. Set first, never reset. Read by the pump (`isClosed`), `sendOpened`, `run`, `attach`, `pty.onData`, `pty.onExit`. |
| `closingByHost` | Set only in `closeFromHost`; read only in the channel `onClose` handler, to stop a peer-gone close from becoming a detach. |
| `exited` + `exitInfo` | Set in `pty.onExit`. `exited` skips the kill and the pty resize; `exitInfo` feeds `summary().exited` and the `exit` message. |
| `openedSent` | The first `opened` went out (or the session detached before it did). Gates startup buffering in `pty.onData`. |
| `channel` / `channelId` | The bound consumer channel; both undefined while detached (always set and cleared together). |
| `openTimer`, `startupOutput` | The 2 s shell-integration timer and the buffered startup output. |
| `shellId`, `label`, `dialect`, `integrationReady` | Identity sent in `opened`; set after the spawn (`integrationReady` inside `sendOpened`). |
| `cols`, `rows`, `pty`, `mirror` | Size, process, headless screen mirror (mirror exists only for a resumable session). |

The two teardown functions:

```ts
const finish = (reason?: WireError): void => {          // sync
    if (closed) return;
    closed = true;
    cleanup();                                           // pump timer + open timer
    channel?.close(reason);
    if (pty && !exited) void killPty(pty);               // not awaited
    releaseResources();                                  // mirror.dispose(), registry.remove(session)
    notifyEnded();                                       // start.notifyClosed(channelId) if channelId
};
const close = async (): Promise<void> => {               // async
    if (closed) return;
    closed = true; cleanup(); channel?.close();          // no reason
    releaseResources();
    if (pty && !exited) await killPty(pty);              // awaited, THEN notify
    notifyEnded();
};
```

Callers of `finish`: `sendError` (after the in-band `error` message, with the `{code, message}` reason), the end of
the exit flush in `pty.onExit` (no reason), and the exited branch of `attach` (no reason). Callers of `close`: the
channel `onClose` handler when the close is not a detach, `closeFromHost` (after `channel?.close(reason)`), the pump's
`onFatal` (after `channel?.close(reason)`), and the two "send of `opened` threw" catches. Nobody awaits the promise
(`void close()` everywhere).

`detach` (peer-gone close of a resumable session) and the take-over branch of `attach` both do: clear `channel` and
`channelId`, `pump.unbind()`, then tell main (`notifyDetached`). They differ in the rest: `detach` also does `cleanup()`,
`openedSent = true`, `startupOutput = ""`; the take-over closes the old channel with `channel-detached` and does none
of those three.

### Does the ordering difference matter? (analysed)

Verified against `TerminalService` in `src/main/terminal-service.ts`:

- `onHostMessage` reacts to `session-closed` and `session-detached` by calling `finish(record)` (removes the record,
  runs `onClose` listeners). It does nothing else, so the notification only has to arrive, and its content
  (`channelId`) is the same on both paths.
- `TerminalService.close` (main-initiated: abort, owner gone, permission revoked, host `host-error`) calls `finish(record)`
  itself and then posts `close-session`; the host's later `session-closed` finds no record and is ignored. For
  main-initiated closes the timing of the notification is irrelevant.
- For host-initiated closes (`close` callers above) the only effect of awaiting the kill is that main learns about the
  end up to 2 s later on Linux (`killPty` sends SIGHUP, waits 2000 ms, then SIGKILL; on Windows `killPty` is
  `pty.kill()` and returns at once). The channel is already closed in band; `registry.remove` already ran before the
  await in `close`, so the host's own session limit is released early either way.
- `close` has a hole `finish` does not: if `killPty` throws (its `finally { pty.kill() }` may), `close` rejects before
  `notifyEnded()` and main never learns the session ended (the record lives until its owner goes). `finish`
  notifies first.
- No code awaits `close()`, so the promise result is not used.

**Decision: unify on the `finish` ordering** (synchronous; close channel, start the kill without awaiting, release,
notify). Justification: nothing depends on the delayed notification, and the unified path cannot lose it. This is the
one timing change in the task (host-initiated closes notify main immediately instead of after the kill on Linux) and
is listed in Concerns and the acceptance criteria. No `awaitKill` option is added; carrying a flag that no caller
needs would recreate the drift this finding is about. (Fallback if the Linux smoke check shows a problem: add an
`awaitKill` option to `end` with a comment; do not reintroduce a second function.)

### Where the Terminal board depends on messages and order

The consumer is the Terminal board in the separate repo `C:\projects\persephone-boards\boards\terminal`
(`terminal-tab.js`: `onMessage`, `onExit`, `onTerminalError`, `onChannelClose`; `session-resume.js`). It reads:

- `opened`: `shellId`, `label`, `sessionId` (kept as the resume key when the binding supports resume), `resumed === true`
  (then it resets the terminal and markers because the `output` chunks that follow are the whole screen), plus
  `shellIntegration` / `dialect` for the shell-integration features. The `opened` promise of a new tab is resolved
  by `opened`, rejected by `exit`, `error` or a channel close before `opened`.
- `output` chunks, then `exit` (`exitCode`, `signal`): it writes the exit line after the pending output and marks the tab ended.
- `error` with `code` (`no-session` clears the saved session id and shows "session gone"; every code shows the message).
- Channel close reasons: `channel-detached` (take-over, shown as "taken over", no state save), anything else while not
  ended is shown as "closed: reason".

So the order `opened` → screen `output` chunks → live `output`, and for an exited session `opened` → screen → `exit` →
close, must not change. This repo has no board consumer code; boards are not edited by this task.

### Import rules for the size predicate

`terminal-service.ts` already imports from `../terminal-host/terminal-messages` (types only). `eslint.config.mjs` has no
import zone for `src/main` → `src/terminal-host` (the zones are `src/shared` boundaries, renderer zones and
`src/main/git`), and `terminal-messages.ts` has no imports other than a type import of `wire-error`, so a value import is
allowed and cannot pull host-only code into the main bundle. The predicate stays in `terminal-messages.ts`
(it is the message-protocol file both processes already share); `src/shared/` is not needed.

## Implementation plan

### 1. `src/terminal-host/terminal-messages.ts`: export the size predicate

- [x] Add, above `TerminalOpenOptions`:

```ts
/** Largest terminal width or height a pty accepts (a 16-bit field). */
export const MAX_TERMINAL_DIMENSION = 65535;

/** A column or row count: an integer from 1 to 65535. The one size rule of open, attach and resize. */
export function isTerminalSize(value: unknown): value is number {
    return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_TERMINAL_DIMENSION;
}
```

### 2. Use it at all four copies

- [x] `src/terminal-host/index.ts`: delete the local `isSize`; change the import to
  `import { isTerminalSize, type TerminalHostRequest, type TerminalHostResponse } from "./terminal-messages";` and use
  `isTerminalSize(cols) && isTerminalSize(rows)` in the `attach-session` branch.
- [x] `src/main/terminal-service.ts` `validateAttach`: delete the `validSize` arrow; add
  `import { isTerminalSize } from "../terminal-host/terminal-messages";` (a separate line next to the existing
  `import type`) and use `isTerminalSize(cols) && isTerminalSize(rows)`.
- [x] `session-launch.ts` `validateOpen` and the `resize` message check in `session.ts` use it (below).

Before → after, the resize check:

```ts
// before
else if (message?.type === "resize" && Number.isInteger(message.cols) && Number(message.cols) > 0 && Number(message.cols) <= 65535 && Number.isInteger(message.rows) && Number(message.rows) > 0 && Number(message.rows) <= 65535) resizeTo(Number(message.cols), Number(message.rows));
// after
else if (message?.type === "resize" && isTerminalSize(message.cols) && isTerminalSize(message.rows)) this.resizeTo(message.cols, message.rows);
```

(`>= 1` and `> 0` are the same for integers, and `Number()` of a value that passed `Number.isInteger` is the value.)
Change `SessionMessage` fields stay `unknown`; the type guard narrows them.

### 3. New `src/terminal-host/session-launch.ts`: validation, shell selection, spawn (moved out of `run`)

Guardrail 3: the class must not absorb the 80-line `run`. Move, unchanged in behaviour, from `session.ts`:
`NodePty`, `shellDialect`, `validateOpen` (with `isTerminalSize` for `cols` / `rows`), and the body of `run` up to the
spawn, as one function that returns data instead of calling `sendError`.

```ts
export interface ShellLaunch {
    executable: string; args: string[]; cwd: string; env: Record<string, string | undefined>;
    cols: number; rows: number;
    /** Null for an absolute-path shell. */
    shellId: string | null; label: string; dialect: ShellDialect | undefined;
    /** The shell runs the bundled integration script; `opened` waits for the first prompt marker. */
    integration: boolean;
}
export type ShellDialect = "posix" | "powershell" | "cmd";
export type LaunchResult = { ok: true; launch: ShellLaunch } | { ok: false; code: TerminalErrorCode; message: string };

/** Validates the open options and resolves the shell, arguments, cwd and env. Spawns nothing. */
export async function resolveLaunch(options: TerminalOpenOptions, integrationDirectory: string): Promise<LaunchResult>;
/** Loads node-pty from the package directory and starts the process; throws when the shell cannot start. */
export function spawnPty(launch: ShellLaunch, packageDirectory: string): IPty;
```

`resolveLaunch` returns exactly the failures `run` sends today, with the same codes and message texts, in the same
order: `invalid-open` (validateOpen, texts unchanged), `no-shell` (`detectShells` threw, unknown shell, executable not a
file / not executable / stat failed), `invalid-open` ("args may only be used with an absolute shell path."),
`invalid-open` (cwd missing / not a directory). The integration condition, the `args` rewriting for bash / PowerShell
(`--rcfile` bash.sh, `-NoLogo -NoProfile -NoExit -File` powershell.ps1) and `env`
(`{ ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...options.env }`) move as they are. `spawnPty` is
the `createRequire(...)` + `ptyModule.spawn(...)` lines (`name: "xterm-256color"`, `cwd: launch.cwd`). `cwd` is
`options.cwd ?? homeDirectory()` (import `homeDirectory`, `detectShells` from `./shells` here).
Imports needed: `path`, `node:fs/promises`, `createRequire`, `isWindows`, `errMessage`, `isTerminalSize`,
`homeDirectory`, `detectShells`, `IPty`.

Why the split point is here: the session's `if (closed) return;` check sits between the last awaited validation and
the spawn; `resolveLaunch` ends before it and `spawnPty` starts after it. Any other throw (e.g. a missing node-pty
module) stays caught by the session's `try` and reported as `spawn-failed`, as today.

### 4. `src/terminal-host/session.ts`: the `TerminalSession` class

Keep exports `TerminalSessionStart`, `rejectAttach`, `startTerminalSession` (now a thin factory; `index.ts` needs no
other change). Remove `shellDialect`, `validateOpen`, `NodePty` (moved).

#### State

```ts
/**
 * Lifecycle of one session. `exitInfo` (the shell ended) is independent of it: a detached session can already be
 * exited, and a live one is exited between the shell's end and the flush of its `exit` message.
 */
type SessionState =
    | "starting"   // a channel is bound, `opened` not sent yet (validate, spawn, waiting for the prompt marker)
    | "live"       // a channel is bound and `opened` was sent (or the attach is replaying)
    | "detached"   // no channel; the pty and screen mirror survive until attach or owner release
    | "closed";    // ended; every resource released

interface ChannelBinding { readonly channel: ServiceChannel; readonly channelId: string }
```

Invariant (kept by `bindChannel`, `unbindChannel` and `end`, the only writers): `binding` is defined exactly when
`state` is `starting` or `live`; `closed` implies `binding` undefined, so "is this channel still current" is the one
test `this.binding?.channel === channel`.

| Old combination | New |
|-----------------|-----|
| not closed, channel bound, `openedSent` false | `starting` |
| not closed, channel bound, `openedSent` true (exited or not) | `live` (+ `exitInfo` once the shell ended) |
| not closed, no channel (`openedSent` is always true here: `detach` sets it) | `detached` (+ `exitInfo` once the shell ended) |
| `closed` | `closed` |
| `exited` | `exitInfo !== null` (replaces the boolean; the exit status was already stored there) |
| `openedSent` | `state !== "starting"` |
| `closingByHost` | removed; see `end` (closed state and cleared binding come before the channel is closed, so the channel's own close handler finds itself no longer current) |
| `channel`, `channelId` | `binding` |

Transitions: `starting` → `live` (`sendOpened`); `starting` / `live` → `detached` (`unbindChannel`: peer gone or
take-over); `detached` → `live` (`attach`); any → `closed` (`end`).

#### Shape

```ts
export function startTerminalSession(start: TerminalSessionStart): HostSession {
    const session = new TerminalSession(start);
    session.begin();
    return session;
}

class TerminalSession implements HostSession {
    readonly sessionId = randomUUID();
    readonly ownerKey: string | undefined;
    private state: SessionState = "starting";
    private binding: ChannelBinding | undefined;
    private pty: IPty | undefined;
    private mirror: ScreenMirror | undefined;                  // resumable sessions only
    private exitInfo: TerminalSessionSummary["exited"] = null;
    private identity = { shellId: null as string | null, label: "", dialect: undefined as ShellDialect | undefined, integrationReady: false };
    private cols: number; private rows: number;
    private openTimer: ReturnType<typeof setTimeout> | undefined;
    private startupOutput = "";
    private readonly pump: OutputPump;

    constructor(private readonly start: TerminalSessionStart);   // binds the first channel (bindChannel) and builds the pump
    get channelId(): string | undefined;                          // this.binding?.channelId
    summary(): TerminalSessionSummary;                            // attached: this.binding !== undefined; exited: this.exitInfo
    attach(port, channelId, size): Promise<void>;
    closeFromHost(reason: WireError): void;                       // this.end(reason)
    begin(): void;                                                // registry.add or "busy", then void this.run()

    private run(): Promise<void>;                                 // resolveLaunch, closed check, spawnPty, wiring of pty events
    private onPtyData(data: string): void;
    private onPtyExit(event): void;
    private reportExit(): Promise<void>;                          // starting? sendOpened, flush, send exit, end
    private sendOpened(integrationReady: boolean): void;
    private openedMessage(resumed: boolean): Record<string, unknown>;
    private resizeTo(cols: number, rows: number): void;
    private bindChannel(channel: ServiceChannel, channelId: string): void;   // binding, state live, wire handlers
    private onChannelMessage(channel: ServiceChannel, raw: unknown): void;
    private onChannelClose(channel: ServiceChannel, reason: WireError): void;
    private sendError(code: TerminalErrorCode, message: string): void;
    private unbindChannel(closeReason?: WireError): void;
    private end(reason?: WireError): void;
    private clearTimers(): void;
}
```

The constructor's initial `bindChannel` sets `state` to `starting` for the first channel (`bindChannel` sets `live`
only when the previous state was not `starting`; simplest: `bindChannel` does not touch `state` and `attach` sets
`this.state = "live"` right after it). Pump options: `pty: () => this.pty`, `isClosed: () => this.state === "closed"`,
`onFatal: (reason) => this.end(reason)` (replaces `channel?.close(reason); void close()`).

#### `end`: the one end path

```ts
// before: finish(reason?) and close() as above, five and six statements, different orders
// after
/** The only way a session ends: closes the channel (with `reason` when given), stops the pty, releases, tells main. */
private end(reason?: WireError): void {
    if (this.state === "closed") return;
    const binding = this.binding;
    this.state = "closed";           // first: the channel's own close handler below must find the session ended
    this.binding = undefined;
    this.clearTimers();
    binding?.channel.close(reason);
    if (this.pty && !this.exitInfo) void killPty(this.pty);
    this.mirror?.dispose();
    this.mirror = undefined;
    this.start.registry.remove(this);
    if (binding) this.start.notifyClosed(binding.channelId);
}
```

`clearTimers` = `pump.clearTimer()` + clear and unset `openTimer` (the old `cleanup`). Call mapping:
`sendError(code, message)` = `try { binding?.channel.send({ type: "error", code, message }); } catch { /* Consumer disconnected. */ }` then
`this.end({ code, message })`; `closeFromHost(reason)` = `this.end(reason)` (the `closingByHost` guard is structural now:
`end` clears `binding` before `channel.close(reason)`, so `onChannelClose` returns at its first line and cannot detach);
`onChannelClose` non-detach, the two `opened`-send failures and `pump` fatal = `this.end(...)`; end of `reportExit` and
the exited branch of `attach` = `this.end()`.

#### `unbindChannel`: the one unbind path (replaces `detach` and the take-over steps)

```ts
// before: detach() = clear channel/channelId, pump.unbind(), cleanup(), openedSent = true, startupOutput = "", notifyDetached
//         attach take-over = clear channel/channelId, pump.unbind(), old.close(channel-detached), notifyDetached
// after
/** The bound channel ends but the session lives on: unbind the pump, close the channel if still open, tell main. */
private unbindChannel(closeReason?: WireError): void {
    const binding = this.binding;
    if (!binding) return;
    this.binding = undefined;
    this.state = "detached";          // also covers the old `openedSent = true`
    this.pump.unbind();
    this.clearTimers();
    this.startupOutput = "";
    binding.channel.close(closeReason);   // no-op when the channel already ended (peer gone)
    this.start.notifyDetached(binding.channelId);
}
```

Callers: `onChannelClose` (`this.ownerKey !== undefined && isChannelPeerGone(reason)` → `this.unbindChannel()`) and the
take-over branch of `attach`
(`if (this.binding) this.unbindChannel({ code: CHANNEL_DETACHED_CODE, message: "The terminal was attached by another page." });`).
The lead's `unbindChannel(notifyDetached)` flag is dropped: both callers always notify, so the parameter that
distinguishes them is the close reason. Order inside is the old take-over order (unbind, close, notify), and is
equivalent for `detach` because closing an ended channel does nothing.

#### Other methods, before → after

```ts
// onChannelClose (was the wire() onClose handler)
// before: if (channel !== current) return;
//         if (closingByHost || !resumable || !isChannelPeerGone(reason)) void close(); else detach();
// after
private onChannelClose(current: ServiceChannel, reason: WireError): void {
    if (this.binding?.channel !== current) return;
    if (this.ownerKey === undefined || !isChannelPeerGone(reason)) this.end();
    else this.unbindChannel();
}

// sendOpened
// before: if (openedSent || closed || !channel) return; openedSent = true; integrationReady = ready; ...
// after:  if (this.state !== "starting") return;   // starting implies a bound channel
//         this.state = "live"; this.identity.integrationReady = ready; clear openTimer;
//         try { this.binding!.channel.send(this.openedMessage(false)); } catch { this.end(); return; }
//         this.pump.push(this.startupOutput); this.startupOutput = "";
// (the `!` needs the one-line reason "starting implies a binding"; or read `const binding = this.binding; if (this.state !== "starting" || !binding) return;`, preferred, no `!`)

// onPtyData
// before: if (closed) return; mirror?.write(data); if (!openedSent) { buffer; marker -> sendOpened(true); >64 KB -> sendOpened(false); return; } pump.push(data);
// after:  if (this.state === "closed") return; this.mirror?.write(data);
//         if (this.state === "starting") { same buffering; return; }  this.pump.push(data);

// onPtyExit
// before: if (closed || exited) return; exited = true; exitInfo = {...}; if (!channel) { cleanup(); return; } void (async () => {...})();
// after:  if (this.state === "closed" || this.exitInfo) return; this.exitInfo = {...same...};
//         if (!this.binding) { this.clearTimers(); return; }   // detached: keep the final screen until attach or release
//         void this.reportExit();

// reportExit (the old async IIFE)
//   if (this.state === "starting") this.sendOpened(false);
//   await this.pump.flush();
//   const binding = this.binding; if (!binding) return;          // closed or detached meanwhile
//   try { binding.channel.send({ type: "exit", exitCode: ..., signal: ... }); } catch { /* Consumer disconnected. */ }
//   this.end();

// resizeTo: cols/rows fields, mirror?.resize, `if (!this.exitInfo) this.pty?.resize(...)` (was `!exited`)

// attach
// before: closed/mirror guard; take-over block; open channel; channel=next; channelId=...; wire(next); resize; pump.bind(next, true);
//         snapshot; guards `channel !== next || closed`; opened; sendScreen; guard; exited -> exit + finish()
// after
async attach(port: MessagePortMain, channelId: string, size: { cols: number; rows: number }): Promise<void> {
    const mirror = this.mirror;
    if (this.state === "closed" || !mirror) { try { port.close(); } catch { /* Already closed. */ } return; }
    if (this.binding) this.unbindChannel({ code: CHANNEL_DETACHED_CODE, message: "The terminal was attached by another page." });
    const next = openElectronServiceChannel(port, "capability");
    this.bindChannel(next, channelId);
    this.state = "live";
    if (size.cols !== this.cols || size.rows !== this.rows) this.resizeTo(size.cols, size.rows);
    // Boundary: output from here on is held for the consumer and also queued in the mirror after the marker.
    this.pump.bind(next, true);
    const screen = await mirror.snapshot();
    if (this.binding?.channel !== next) return;
    try { next.send(this.openedMessage(true)); } catch { this.end(); return; }
    await this.pump.sendScreen(screen);
    if (this.binding?.channel !== next) return;
    if (this.exitInfo) {
        try { next.send({ type: "exit", exitCode: this.exitInfo.exitCode ?? null, signal: this.exitInfo.signal ?? null }); } catch { /* Consumer disconnected. */ }
        this.end();
    }
}
```

`begin()`:

```ts
begin(): void {
    if (!this.start.registry.add(this)) { this.sendError("busy", "Too many terminal sessions are open for this page."); return; }
    void this.run();
}
```

`run()` keeps the structure `try { ... } catch (error) { if (this.state !== "closed") this.sendError("spawn-failed", errMessage(error, "The shell could not be started.")); }`:
`const launched = await resolveLaunch(this.start.options, this.start.integrationDirectory); if (!launched.ok) { this.sendError(launched.code, launched.message); return; } if (this.state === "closed") return;`
`const launch = launched.launch; this.pty = spawnPty(launch, this.start.packageDirectory);` then set `identity`
(`shellId`, `label`, `dialect`), the open timer / immediate `sendOpened(false)` exactly as today
(`if (launch.integration) this.openTimer = setTimeout(() => this.sendOpened(false), 2000); else this.sendOpened(false);`),
then `this.pty.onData((data) => this.onPtyData(data)); this.pty.onExit((event) => this.onPtyExit(event));`. Extract the
two literals as named constants with the existing comments: `STARTUP_PROMPT_MARKER = "\u001b]133;A\u0007"`,
`STARTUP_BUFFER_LIMIT_BYTES = 64 * 1024`, `STARTUP_OPEN_TIMEOUT_MS = 2000` (these are the "startup buffering" rules and
stay at their values).

`rejectAttach` stays as is. `openedMessage` is unchanged except it reads `this.identity` and `this.ownerKey !== undefined`
for `sessionId`.

### 5. `src/terminal-host/session-registry.ts`

- [x] Update only the comment on `HostSession.closeFromHost`: "Ends the session: closes the channel with the frame, kills the pty and disposes the mirror." (no `closingByHost` any more). No type change.

### 6. Docs

- [x] `doc/architecture/key-files.md` line for the terminal host: add `/src/terminal-host/session-launch.ts`.
  (`/document` at epic completion owns this; list it here so the implementer does not forget.)

## State table (new)

| State | Binding | `opened` sent | pty | Entered by | Left by |
|-------|---------|---------------|-----|-----------|---------|
| `starting` | yes | no | not yet / running | constructor | `sendOpened` -> `live`; `unbindChannel` -> `detached`; `end` -> `closed` |
| `live` | yes | yes | running or exited (`exitInfo`) | `sendOpened`; `attach` | `unbindChannel` -> `detached`; `end` -> `closed` (always after the `exit` message of an exited shell) |
| `detached` | no | yes | running or exited (`exitInfo`) | `unbindChannel` (peer gone, take-over) | `attach` -> `live`; `end` -> `closed` (`closeFromHost` from release-owner, shutdown, close-session) |
| `closed` | no | n/a | killed (not awaited) unless exited | `end` | final |

Exited sessions: shell ends in `detached` -> stays `detached`, `summary().exited` set, `attach` replays opened, screen, `exit`, then `end`.
Shell ends in `starting` / `live` -> `reportExit` (flush, `exit`, `end`). Both stay representable as state + `exitInfo`.

## Concerns / decisions

1. **Timing change (deliberate, one).** Host-initiated closes (peer-gone on a non-resumable session, fatal pump error,
   `opened` send failure, `closeFromHost`) used to notify main after `killPty` completed (up to 2 s on Linux) and now
   notify immediately. Analysis in Background; main's reaction is a record `finish` either way. `registry.remove` already
   ran before the old await, so the host-side limit is unaffected.
2. **Take-over during `starting` (latent bug, fixed by the unification).** Old take-over did not set `openedSent`,
   clear `startupOutput` or the open timer; if a page took over a session that had not sent `opened` yet (possible only via a
   `sessions()` listing during startup), the open timer later sent a second, non-resumed `opened` plus the buffered
   startup output to the new channel. `unbindChannel` now always moves to `detached`, drops the buffer and timers.
   Normal flows (take-over of a `live` session, detach of any state) are identical.
3. **Not changed on purpose (pre-existing, out of scope).** (a) A shell exit during an attach replay (between `bindChannel`
   and the `snapshot` resolving) lets `reportExit` send `exit` on the new channel before `opened` and the screen, then end;
   (b) `integrationReady` stays `false` for a session that detached before its first `opened`, so the resumed `opened`
   reports `shellIntegration: false`; (c) `void killPty(...)` can reject unhandled if `pty.kill()` throws (as `finish` did).
   Mention them in the review, do not fix them here; each would change observable behaviour.
4. **`closingByHost` removal.** Safe because `end` sets `state = "closed"` and clears `binding` before it closes the
   channel, and `onChannelClose` / `onChannelMessage` both return when `binding?.channel !== channel`. The registry
   iteration in `releaseOwner` / `closeAll` copies the set first (already does), so `end`'s `registry.remove` is safe.
5. **Typed main-host method map: skipped.** The two request kinds (`shells-request`, `sessions-request`) are two `if`
   branches on each side plus the `PendingRequests` settle; a map would add a type layer for two entries. Revisit if a
   third request/response pair appears (guardrail 9). The review's stale note that `host-error` is ignored is already
   handled by `TerminalService.onHostMessage`; nothing to do.
6. **No unit tests** (project policy); verification is typecheck, lint and the live smoke checks below.
7. **No `window.persephone` change**, so no `BOARD_BRIDGE_VERSION` bump. The Terminal board repo is not touched.
8. **Strict folders:** `src/terminal-host/` is not listed in `scripts/typecheck-strict.mjs`; still write the new code
   without `!` assertions (use `const binding = this.binding; if (!binding) return;`).

9. **Review decisions (approved).** Teardown is unified on the `finish` ordering with no `awaitKill` option;
   `unbindChannel(closeReason?)` has no notify flag; a take-over during `starting` now moves to `detached` (the latent
   bug fix in item 2); the three pre-existing edge cases in item 3 stay unchanged.

## Acceptance criteria

- [ ] `session.ts` holds a `TerminalSession` class implementing `HostSession`; one `state` field; no `closed`,
  `closingByHost`, `exited`, `openedSent` booleans; `startTerminalSession` is a thin factory.
- [ ] `end` is the only place that sets `closed`, closes the channel for good, kills the pty, disposes the mirror,
  removes from the registry and calls `notifyClosed`; `finish` and `close` are gone.
- [ ] `unbindChannel` is the only place that detaches the pump and calls `notifyDetached`.
- [ ] `isTerminalSize` exists once in `terminal-messages.ts` and `rg "65535" src/terminal-host src/main/terminal-service.ts`
  finds only `MAX_TERMINAL_DIMENSION`.
- [ ] `session-launch.ts` owns validation, shell selection and spawn; `session.ts` is clearly smaller than 288 lines of
  closure logic and has no function over about 40 lines.
- [ ] Wire behaviour unchanged: error codes and texts, `opened` fields, close reasons, replay order, startup buffering
  thresholds (marker, 64 KB, 2 s), `pause` / `resume`.
- [ ] `npm run typecheck` and `npm run lint` pass (import zones included); `npm run build-prod` (or `npm start` bundles) builds
  `terminal-host.mjs`.
- [ ] Live smoke checks in a running Persephone with the Terminal board (the implementer cannot launch Persephone if it
  is Codex; the owner runs them; see memory "Codex can't start Persephone"):
  1. Open a terminal tab, type a command, see output; resize the window (cols/rows follow, `stty size` / `$Host.UI.RawUI.WindowSize`); close the tab (host process list shows the shell gone; no error text).
  2. Type `exit`: the board shows the exit line and the tab ends; the session does not stay listed (`terminal.sessions()` from a board script or reopening the page shows none).
  3. Resume after moving the page to another window: tab reappears with the same screen content, `resumed` path (terminal resets and replays), typing works, scrollback present.
  4. Take-over: open the same page twice (reload while the old frame is alive, or the move above with the old frame still open); the old view shows "taken over", the new one is live, session count unchanged.
  5. Exit while detached: start a long `sleep`/`timeout` shell command, reload the page, type `exit` is not possible, so use a command that exits (`exit` sent before reload then reload quickly); the reattached tab shows the screen then the exit line and ends.
  6. Back-pressure: `cat` a large file (tens of MB), the UI stays responsive and the session survives; no `channel-backpressure` error for ordinary output.
  7. Failure codes: board setting an invalid cwd shows the `invalid-open` message; an unknown shell id shows `no-shell`; opening more than 16 tabs shows the busy message.
  8. Linux VM (optional, memory "VM or dev Persephone, not both"): close a tab with a running child process: child gets SIGHUP then SIGKILL after 2 s; main's session count drops at once.

## Files Changed

| File | Change |
|------|--------|
| `src/terminal-host/terminal-messages.ts` | Add `MAX_TERMINAL_DIMENSION` and `isTerminalSize` (value exports; file stays dependency-free) |
| `src/terminal-host/session.ts` | `TerminalSession` class (state, `end`, `unbindChannel`); thin `startTerminalSession`; `rejectAttach` kept; launch code removed |
| `src/terminal-host/session-launch.ts` | New: `ShellLaunch`, `resolveLaunch`, `spawnPty`, `validateOpen`, `shellDialect` (moved from `session.ts`) |
| `src/terminal-host/index.ts` | Delete `isSize`; import and use `isTerminalSize` |
| `src/main/terminal-service.ts` | `validateAttach` uses `isTerminalSize` (one import line and the check); nothing else |
| `src/terminal-host/session-registry.ts` | Comment on `HostSession.closeFromHost` only |
| `doc/architecture/key-files.md` | Add `session-launch.ts` to the terminal-host row |
| `doc/active-work.md`, `doc/epics/EPIC-237.md` | Task progress / status (dashboard rules) |

## Files that need NO change

- `src/terminal-host/session-output.ts` (`OutputPump` keeps its options interface: `pty`, `isClosed`, `onFatal`).
- `src/terminal-host/session-kill.ts`, `session-types.ts`, `screen-mirror.ts`, `shells.ts`.
- `src/shared/service-channel.ts`, `service-channel-node.ts`, `channel-resume.ts` (`isChannelPeerGone`,
  `CHANNEL_DETACHED_CODE`, `OWNER_RELEASED_CODE` are used as they are).
- `src/main/terminal-backend.ts` and the rest of `src/main/terminal-service.ts` (US-2336 / US-2337 own it); `src/main/capability-resume/`.
- `eslint.config.mjs` (no zone blocks the value import), `scripts/build-prod.mjs`, `scripts/dev.mjs`.
- `assets/`, `src/shared/board-bridge-version.ts`, guides (no user-visible behaviour change), localization catalogs (no UI text).
- The Terminal board in `C:\projects\persephone-boards\boards\terminal` (consumer only; messages are unchanged).
