# US-2334: One write-session lifecycle with an awaited drain for file, proxy and host write sessions

**Epic:** [EPIC-236](../../epics/EPIC-236.md) (typed provider wire and one write session)
**Finding:** TREE-7 in [02-tree-providers.md](../../reviews/refactoring-2026-12/02-tree-providers.md)
**Depends on:** US-2333 (implemented first; changes the `request` helper in `proxy-write-session.ts`)
**Status:** Planned

## Goal

Chunked writes have three copies of one lifecycle (open / busy / committed / aborted, abort waits for the running
operation, signal abort triggers abort, settle once): `FileWriteSession`, `ProxyWriteSession` and the host
`ProviderWriteSessions`. The two renderer copies wait for the running operation by polling `setTimeout(0)`. Extract the
lifecycle once into `src/shared/write-session-lifecycle.ts` (abort awaits the running operation's promise), reduce the
three classes to their I/O, and make an oversized chunk fail with one error.

## Background

### The three copies today

| | `FileWriteSession` (`content/providers/file-write-session.ts`) | `ProxyWriteSession` (`content/providers/proxy-write-session.ts`) | `ProviderWriteSessions` (`module-service-host/provider-write-sessions.ts`) |
|---|---|---|---|
| State | `state` open / committed / aborted + `busy` flag | `state` open / busy / committed / aborted | `Session.state` starting / open / busy / aborting / committed / aborted |
| Running op | none stored; `busy` flag polled with `setTimeout(0)` | none; `state === "busy"` polled with `setTimeout(0)` | `session.operation` promise, awaited (no polling) |
| Signal | session-level signal; listener calls `abort()`; removed in `finish()` | same; also `abort()` at once if already aborted | begin signal (listener removed when `begin` ends) and a per-request signal per chunk/commit |
| Cleanup | close handle, unlink temp file | `writeAbort` request | `implementation.writeAbort(handle)` |
| Settle | `onSettled(session)` + remove listener in `finish()` (not reached if cleanup throws) | `onSettled()` + remove listener in `finally` | `sessions.delete(id)` in `finally` |

Callers of `IProviderWrite`: only `TreeTransfer.copyFile` (`src/renderer/content/tree-providers/TreeTransfer.ts`, ~line
390, `session.write / commit / abort`) plus `FileProvider.dispose()` (aborts open sessions) and
`ProxyProvider.beginWrite` (aborts through its controller set). `IProvider.beginWrite` is forwarded unchanged by
`content/registry.ts` (`get beginWrite()`). `src/renderer/api/types/io.provider.d.ts` (`IProviderWrite`) is the
script-facing type and does not change. Host callers: `provider-dispatch.ts` write* branches
(`writeSessions.begin / chunk / commit / abort`) and `closeLease`.

No code matches either chunk-size error text (`grep "Provider write chunk"`, `too-large` across `src/`, `tests/`):
nothing in the repo depends on the message, only the code `provider-payload-too-large` is a documented wire code.

### Behaviour table, before and after

"After" = through `WriteSessionLifecycle`. "Same" means observably identical.

**FileWriteSession**

| Behaviour | Before | After |
|---|---|---|
| Second operation while one runs | `Concurrent provider write ${name} is not allowed.` (`name` = `write` / `commit`), checked before signal and state | Same text and order (session pre-check on `lifecycle.isBusy`) |
| Operation after abort/commit | `Provider write session has terminated.` | Same |
| Signal already aborted at op start | `Provider write was cancelled.` (checked before the state check) | Same |
| Oversize / non-Buffer chunk | plain `Error("Provider write chunk must be a Buffer of at most 1 MiB.")`, after the busy/open check, before `busy = true` | `ProviderOperationError("provider-payload-too-large", same text)` via `assertProviderWriteChunk`, same position |
| Signal abort | listener runs `abort()` | Same (lifecycle owns the listener) |
| Error in write | `busy = false; await abort(); throw error`: a cleanup failure replaces the original error | Abort errors are swallowed, the original error is rethrown. **Intentional change** (matches `ProxyWriteSession`; a cleanup failure is still reported by the later `abort()` call, which returns the memoized rejection) |
| Error in commit | `await cleanup(); throw error`: same masking | Same fix as above |
| Abort when idle | `cleanup()` right away | Same |
| Abort while an op runs | polls `busy` every macrotask, then cleans up if still open | Awaits the op's completion (no polling), then cleans up unless the op was a commit that succeeded |
| Abort after commit / after abort | returns `abortPromise ?? resolved` | Same (memoized promise, resolved when none) |
| Cleanup | close handle (errors ignored), unlink (ENOENT ignored) | Same, in the session's `removeStagedFile()` |
| Settle | `finish()`: remove listener + `onSettled(this)` at commit success and after cleanup; skipped when cleanup throws | Once, at commit success or after cleanup in a `finally`. A failed cleanup now also settles (the old skip leaked the signal listener and left the session in `FileProvider.writeSessions`; accidental) |
| Already-aborted signal at creation | factory aborts and throws `Provider write was cancelled.` | Same (factory keeps its two lines; the lifecycle also aborts on construction, the factory's `abort()` returns the memoized promise) |

**ProxyWriteSession**

| Behaviour | Before | After |
|---|---|---|
| Operation while busy / terminated | `Provider write session has terminated or is busy.` (one text), then signal check `Provider write was cancelled.` | Same texts and order (pre-check on `lifecycle.isOpen`) |
| Oversize chunk | `ProviderOperationError("provider-payload-too-large", "Provider write chunk exceeded the 1 MiB limit.")`, after the open check | Same code; the text becomes the shared one ("Provider write chunk must be a Buffer of at most 1 MiB.", also covers non-Buffer). Text change is **intentional** (one error, one helper); nothing matches it |
| Signal aborted during `writeChunk` request | after the request `assertSignal()` throws cancelled, state reset, `abort()`, rethrow | Same (assertion stays inside the operation closure) |
| Error in write/commit | state open, `abort().catch(ignore)`, rethrow original | Same |
| Commit success | `committed`, `finish()` | Same; an abort requested during the commit loses to the successful commit (as before, because the abort waited for `busy` and then saw `committed`) |
| Abort | memoized; polls while busy; skips if committed/aborted; `writeAbort` request; `finish()` in `finally` | Memoized; awaits the op; skips if committed; cleanup = `writeAbort` request; settle in `finally` |
| Signal already aborted at creation | constructor calls `abort()` | Same (lifecycle constructor) |
| `onSettled` | once, listener removed | Same |

**ProviderWriteSessions (host)**

| Behaviour | Before | After |
|---|---|---|
| Begin limits | `Provider write service is busy (16 open sessions).`, `Duplicate provider write ID.` | Unchanged (host keeps them) |
| Access check | `Unknown, busy, or terminated provider write ID.` (lease, type, `state !== "open"`) | Same (`!lifecycle.isOpen`) |
| Abort access check | `Unknown provider write ID.` for missing session, wrong lease or type | Unchanged |
| Abort while `starting` (no handle) | state `aborting`, cleanup does nothing, session stays in the map until `begin` ends | `lifecycle.abort()` in `starting` records the request and returns resolved; `begin` reads it from `finishStart()` |
| `writeBegin` returns, abort requested or signal aborted | `abortSession` (calls `writeAbort(handle)`), throw `Provider write begin was cancelled.` | `await lifecycle.abort()` then the same throw |
| `writeBegin` throws, no handle | delete the ID, rethrow | `lifecycle.discard()` (settles, `onSettled` deletes the ID), rethrow |
| Chunk/commit op fails | state aborting, `abortSession` (errors ignored), rethrow original | Same, inside `lifecycle.run/commit` |
| Request signal aborts during chunk | listener marks `aborting`; after the op, `abortSession` is awaited; chunk resolves | Listener calls `abort()` (drains the op, then `writeAbort`); `run` awaits the abort after the op; chunk resolves |
| Request signal aborts during commit, `writeCommit` succeeded | abort session, throw `Provider write commit was cancelled.` | Same (`cancelledMessage`) |
| Commit success | `committed`, delete ID | `committed`, `onSettled` deletes ID |
| Cleanup | `try { writeAbort(handle) } finally { aborted; delete ID }` | Cleanup callback `writeAbort(handle)`; `finally` marks aborted and settles (deletes ID) |
| Abort after settle | resolved | Returns the memoized promise. Only reachable from swallowed internal calls (`closeLease` only sees mapped sessions, `abort()` throws unknown ID once deleted), so unobservable |

### Where the three copies differ: must stay vs accidental

Must stay (kept per class): the three error texts for "not allowed / terminated / busy"; the host's `begin / commit
was cancelled` texts; renderer commit beats a concurrent abort while the host cancels the commit when the request signal
aborted (a host request is cancelled by the renderer, the renderer's own abort has nothing to cancel); the host's
request-scoped signal and `starting` state; the file session's temp-file cleanup.

Accidental (unified): polling vs awaiting; cleanup errors masking the original error in `FileWriteSession`;
`finish()` skipped when cleanup throws; the chunk-size error type and text.

## Design

**Owner.** `src/shared/write-session-lifecycle.ts` owns state, the running operation's promise, abort wiring
(session-level signal and per-request signal), the memoized cleanup and settle-once. Generic: no provider, file or wire
knowledge. Reused existing helpers: none needed. Guardrail 1 (no new protocol code): this is no correlator or envelope,
it replaces three hand-written state machines. Guardrail 9 (extract on the second copy): the third copy exists.

**Import edges (checked against `eslint.config.mjs`).**
- `src/shared/write-session-lifecycle.ts` imports nothing (`sharedBoundary()` allows shared and ipc only).
- `src/renderer/content/providers/*` and `src/module-service-host/*` already import `src/shared/board-pipe-constants`;
  `content/` zones (`contentZones`) restrict only components, scripting and editors, so importing `src/shared` is allowed.
- `provider-write-chunk.ts` (new, content) imports `src/shared/board-pipe-constants` and a sibling file. No zone applies.

**Strict folders** (`scripts/typecheck-strict.mjs`): `src/shared`, `src/renderer/content` and `src/module-service-host`
are all strict. Every file touched here must pass `strictNullChecks`; the new class declares its optional fields
explicitly and uses no `!` except none (see the code).

## Implementation plan

Assumption from US-2333: `proxy-write-session.ts`'s local `request(operation, signal?, data?)` helper builds the message
and calls `providerRequest(boardRoot, message, signal)` from `./provider-client`, keeping its `Promise<void>` shape and
the `writeId` echo check as US-2333 decides. This task treats the helper as given and does not touch its internals; if
US-2333 changed the helper's signature, adapt the three `this.request(...)` calls below, nothing else.

### Step 1: new `src/shared/write-session-lifecycle.ts`

- [x] Create the file with exactly this code.

```ts
export type WriteSessionState = "starting" | "open" | "busy" | "aborting" | "committed" | "aborted";

export interface WriteSessionLifecycleOptions {
    /** Start in `starting` (the host: a handle does not exist yet). Default `open`. */
    starting?: boolean;
    /** Session-level signal: aborting it aborts the session. Listener is removed on settle. */
    signal?: AbortSignal;
    /** Releases the session's resources. Called at most once, never after a successful commit. */
    cleanup: () => Promise<unknown> | unknown;
    /** Called exactly once, after commit succeeded or cleanup finished (or `discard`). */
    onSettled?: () => void;
}

/**
 * A signal scoped to one operation (the host's per-request signal). When given: an abort that
 * arrives while the operation runs, or a signal that is already aborted when it finishes, wins
 * over the operation's success. `run` then waits for the cleanup; `commit` also throws
 * `cancelledMessage`.
 */
export interface WriteSessionRequest {
    signal: AbortSignal;
    cancelledMessage?: string;
}

const ignore = (): undefined => undefined;

/**
 * State machine shared by every chunked-write session: one operation at a time, abort that awaits the
 * running operation, cleanup run once, settle once. Sessions keep their own I/O and error texts.
 */
export class WriteSessionLifecycle {
    private current: WriteSessionState;
    private running?: Promise<void>;
    private cleanupPromise?: Promise<void>;
    private abortRequested = false;
    private settled = false;
    private readonly onSignalAbort = (): void => { void this.abort().catch(ignore); };

    constructor(private readonly options: WriteSessionLifecycleOptions) {
        this.current = options.starting ? "starting" : "open";
        options.signal?.addEventListener("abort", this.onSignalAbort, { once: true });
        if (options.signal?.aborted) this.onSignalAbort();
    }

    get state(): WriteSessionState { return this.current; }
    /** Idle and not aborted: a new operation may start. */
    get isOpen(): boolean { return this.current === "open"; }
    /** An operation is running (stays true while an abort waits for it). */
    get isBusy(): boolean { return this.running !== undefined; }

    /** Runs one non-final operation. A failure aborts the session and rethrows the original error. */
    run(operation: () => Promise<unknown> | unknown, request?: WriteSessionRequest): Promise<void> {
        return this.execute(operation, false, request);
    }

    /** Runs the final operation. Success settles the session; failure aborts it and rethrows. */
    commit(operation: () => Promise<unknown> | unknown, request?: WriteSessionRequest): Promise<void> {
        return this.execute(operation, true, request);
    }

    /**
     * Idempotent and memoized. Waits for the running operation (no polling), then runs `cleanup`
     * unless that operation was a commit that succeeded. In `starting` it only records the request:
     * the owner reads it from `finishStart()` once the handle exists.
     */
    abort(): Promise<void> {
        if (this.current === "committed" || this.current === "aborted") return this.cleanupPromise ?? Promise.resolve();
        this.abortRequested = true;
        if (this.current === "starting") return Promise.resolve();
        if (this.cleanupPromise) return this.cleanupPromise;
        this.current = "aborting";
        this.cleanupPromise = this.drainAndCleanUp();
        return this.cleanupPromise;
    }

    /** `starting` -> `open`. Returns whether an abort was requested while starting. */
    finishStart(): boolean {
        if (this.current === "starting") this.current = "open";
        return this.abortRequested;
    }

    /** Ends a session that never got its resources (`starting` only): settles without cleanup. */
    discard(): void {
        if (this.current !== "starting") return;
        this.current = "aborted";
        this.settle();
    }

    private async drainAndCleanUp(): Promise<void> {
        await this.running; // also yields once, so `cleanupPromise` is assigned before `cleanup` runs
        if (this.current === "committed") return;
        try {
            await this.options.cleanup();
        } finally {
            this.current = "aborted";
            this.settle();
        }
    }

    private async execute(
        operation: () => Promise<unknown> | unknown,
        final: boolean,
        request?: WriteSessionRequest,
    ): Promise<void> {
        if (this.current !== "open") throw new Error("Provider write session is not open.");
        this.current = "busy";
        let finishRunning: () => void = ignore;
        this.running = new Promise<void>((resolve) => { finishRunning = resolve; });
        const onRequestAbort = (): void => { void this.abort().catch(ignore); };
        request?.signal.addEventListener("abort", onRequestAbort, { once: true });
        try {
            await Promise.resolve().then(operation);
        } catch (error: unknown) {
            request?.signal.removeEventListener("abort", onRequestAbort);
            this.running = undefined;
            finishRunning(); // before abort(): the abort must not wait for this very operation
            await this.abort().catch(ignore);
            throw error;
        }
        request?.signal.removeEventListener("abort", onRequestAbort);
        const abortWins = request !== undefined && (request.signal.aborted || this.abortRequested);
        if (final && !abortWins) {
            this.current = "committed";
            this.settle();
        } else if (this.current === "busy") {
            this.current = "open";
        }
        this.running = undefined;
        finishRunning(); // wakes an abort that waited; it sees `committed` and skips cleanup
        if (!abortWins || request === undefined) return;
        await this.abort();
        if (final) throw new Error(request.cancelledMessage ?? "Provider write was cancelled.");
    }

    private settle(): void {
        if (this.settled) return;
        this.settled = true;
        this.options.signal?.removeEventListener("abort", this.onSignalAbort);
        this.options.onSettled?.();
    }
}
```

Notes for the implementer: the order "set state, `running = undefined`, `finishRunning()`" matters. A waiting
`abort()` continues only after `finishRunning()`, so it always sees the final state of the operation. `cleanup` is
`unknown`-returning so the host can pass the synchronous-or-async `writeAbort` result through `await`.

### Step 2: one chunk error, no import cycle

Problem: `ProviderOperationError` lives in `content/providers/proxy-provider-errors.ts`, which imports `../registry`
(for `ProviderUnavailableError`, `providerDeclarationFor`). `registry.ts` imports `FileProvider`, which imports
`file-write-session`. Importing `proxy-provider-errors` from `file-write-session` closes the cycle
`registry -> FileProvider -> file-write-session -> proxy-provider-errors -> registry` (guardrail 5: no dodge). No zone
forbids the edge, but the cycle is the wrong direction.

Decision (conservative, smallest move): split the class out; keep everything else where it is.

- [x] Create `src/renderer/content/providers/provider-operation-error.ts` containing only `ProviderOperationError`
  (code moved verbatim from `proxy-provider-errors.ts`, imports only `ProviderWireErrorCode` from
  `../../../ipc/module-service-channels`).
- [x] In `proxy-provider-errors.ts` remove the class and import it from `./provider-operation-error`; do NOT re-export it.
- [x] Update every other importer of `ProviderOperationError` to the new path: today
  `content/providers/ProxyProvider.ts`, `content/tree-providers/ProxyTreeProvider.ts`,
  `content/providers/proxy-write-session.ts` (re-run `grep -rn "ProviderOperationError" src` first; US-2333 may have
  moved or added importers, and may already have created `provider-client.ts` which also uses it).
- [x] Create `src/renderer/content/providers/provider-write-chunk.ts`:

```ts
import { MAX_BOARD_PIPE_CHUNK_BYTES } from "../../../shared/board-pipe-constants";
import { ProviderOperationError } from "./provider-operation-error";

/** The one chunk rule for every `IProviderWrite`: a Buffer of at most 1 MiB. */
export function assertProviderWriteChunk(chunk: unknown): asserts chunk is Buffer {
    if (!Buffer.isBuffer(chunk) || chunk.byteLength > MAX_BOARD_PIPE_CHUNK_BYTES) {
        throw new ProviderOperationError("provider-payload-too-large", "Provider write chunk must be a Buffer of at most 1 MiB.");
    }
}
```

Who catches either text: nobody (greps in Background). The script-facing doc `io.provider.d.ts` says only "each chunk is
at most 1 MiB". A script now sees a `ProviderOperationError` (`name`, `code`) instead of a plain `Error` from a file
copy: strictly more information, same `message`.

### Step 3: `file-write-session.ts`

Keep: `createFileWriteSession` factory (temp name, `open(..., "wx")`, the two already-aborted lines). Replace the class.

Before (shape): `state`, `busy`, `abortPromise`, `onSignalAbort`, `write`, `commit`, `abort` with polling, `assertOperation`,
`assertOpen`, `cleanup`, `finish`.

After:

```ts
import type { IProviderWrite } from "../../api/types/io.provider";
import { fpBasename, fpDirname, fpJoin } from "../../core/utils/file-path";
import { WriteSessionLifecycle } from "../../../shared/write-session-lifecycle";
import { assertProviderWriteChunk } from "./provider-write-chunk";

const nodefs = require("fs");
const { randomUUID } = require("crypto") as typeof import("crypto");

// createFileWriteSession: unchanged

class FileWriteSession implements IProviderWrite {
    private position = 0;
    private readonly lifecycle: WriteSessionLifecycle;

    constructor(
        private readonly target: string,
        private readonly temporary: string,
        private readonly handle: { write(buffer: Buffer, offset: number, length: number, position: number): Promise<{ bytesWritten: number }>; close(): Promise<void> },
        private readonly signal: AbortSignal | undefined,
        onSettled: (session: IProviderWrite) => void,
    ) {
        this.lifecycle = new WriteSessionLifecycle({
            signal,
            cleanup: () => this.removeStagedFile(),
            onSettled: () => onSettled(this),
        });
    }

    async write(chunk: Buffer): Promise<void> {
        this.assertIdle("write");
        assertProviderWriteChunk(chunk);
        await this.lifecycle.run(async () => {
            let offset = 0;
            while (offset < chunk.byteLength) {
                this.assertNotCancelled();
                const result = await this.handle.write(chunk, offset, chunk.byteLength - offset, this.position);
                if (result.bytesWritten <= 0) throw new Error("Provider write made no progress.");
                offset += result.bytesWritten;
                this.position += result.bytesWritten;
            }
        });
    }

    async commit(): Promise<void> {
        this.assertIdle("commit");
        await this.lifecycle.commit(async () => {
            this.assertNotCancelled();
            await this.handle.close();
            this.assertNotCancelled();
            await nodefs.promises.rename(this.temporary, this.target);
        });
    }

    abort(): Promise<void> { return this.lifecycle.abort(); }

    private assertIdle(name: string): void {
        if (this.lifecycle.isBusy) throw new Error(`Concurrent provider write ${name} is not allowed.`);
        this.assertNotCancelled();
        if (!this.lifecycle.isOpen) throw new Error("Provider write session has terminated.");
    }

    private assertNotCancelled(): void {
        if (this.signal?.aborted) throw new Error("Provider write was cancelled.");
    }

    private async removeStagedFile(): Promise<void> {
        try { await this.handle.close(); } catch { /* A failed write may already close it. */ }
        await nodefs.promises.unlink(this.temporary).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        });
    }
}
```

The old private `state`, `busy`, `abortPromise`, `onSignalAbort`, `assertOperation`, `assertOpen`, `cleanup`, `finish`
are deleted. The in-operation `assertOpen()` state checks are dropped: while an operation runs the lifecycle never
leaves `busy` except to `aborting`, and the signal check is the only reachable failure (the old state check could not
fire either).

`require("fs")` decision: `app.fs` (`src/renderer/api/fs.ts`) has no file-handle API (no `open`, positional write or
handle close; it exposes whole-file operations through `nodefs.promises`), and it routes archive paths, which a staging
file next to a real target must bypass, exactly like `FileProvider`. Switching would mean adding a handle API to `app.fs`
for one caller, which is outside this task. Conservative choice: document the exception.
- [x] Edit `doc/standards/coding-style.md`, in "Exceptions (allowed direct usage)", add after the `FileProvider.ts` line:
  `- content/providers/file-write-session.ts — staged chunked-write file handle (open "wx", positional write, rename) next to the target; app.fs has no handle API and must not route this through archive transparency`.

### Step 4: `proxy-write-session.ts`

Keep `beginProxyWriteSession` (writeId, `request` helper per US-2333, begin with its "timed-out begin may still finish in
the host" `writeAbort`). Replace the class.

After:

```ts
import { WriteSessionLifecycle } from "../../../shared/write-session-lifecycle";
import { assertProviderWriteChunk } from "./provider-write-chunk";

type ProxyWriteRequest = (operation: "writeBegin" | "writeChunk" | "writeCommit" | "writeAbort", signal?: AbortSignal, data?: Uint8Array) => Promise<void>;

class ProxyWriteSession implements IProviderWrite {
    private readonly lifecycle: WriteSessionLifecycle;

    constructor(
        private readonly request: ProxyWriteRequest,
        private readonly signal?: AbortSignal,
        onSettled?: () => void,
    ) {
        this.lifecycle = new WriteSessionLifecycle({
            signal,
            cleanup: () => this.request("writeAbort"),
            onSettled,
        });
    }

    async write(chunk: Buffer): Promise<void> {
        this.assertOpen();
        assertProviderWriteChunk(chunk);
        await this.lifecycle.run(async () => {
            await this.request("writeChunk", this.signal, new Uint8Array(chunk));
            this.assertSignal();
        });
    }

    async commit(): Promise<void> {
        this.assertOpen();
        await this.lifecycle.commit(() => this.request("writeCommit", this.signal));
    }

    abort(): Promise<void> { return this.lifecycle.abort(); }

    private assertOpen(): void {
        if (!this.lifecycle.isOpen) throw new Error("Provider write session has terminated or is busy.");
        this.assertSignal();
    }

    private assertSignal(): void {
        if (this.signal?.aborted) throw new Error("Provider write was cancelled.");
    }
}
```

Removed: `state`, `abortPromise`, `onAbort`, `finish`, the polling loop, the `ProviderOperationError` /
`MAX_BOARD_PIPE_CHUNK_BYTES` imports (no longer used here unless US-2333 added other uses). `ProxyProvider.beginWrite` is
unchanged (its `onSettled` callback and controller bookkeeping stay).

### Step 5: `provider-write-sessions.ts` (host)

Keeps: `ProviderWriteImplementation`, the ID map, `MAX_OPEN_PROVIDER_WRITES`, duplicate-ID check, lease/type checks,
`abort(lease, id, type)`, `closeLease`, `begin` signal listener. The `Session` interface loses `state`, `hasHandle`,
`operation`, `cleanup`; `run`, `abortSession`, `isAborting` are deleted.

After:

```ts
import { MAX_OPEN_PROVIDER_WRITES } from "../shared/board-pipe-constants";
import { WriteSessionLifecycle } from "../shared/write-session-lifecycle";
import type { RendererLease } from "./renderer-lease";

// ProviderWriteImplementation: unchanged

interface Session {
    readonly id: string;
    readonly lease: RendererLease;
    readonly type: string;
    readonly config: Record<string, unknown>;
    readonly implementation: ProviderWriteImplementation;
    readonly lifecycle: WriteSessionLifecycle;
    handle?: unknown;
}

/** Owns provider write IDs and cross-lease access checks; the lifecycle owns state, operations and cleanup. */
export class ProviderWriteSessions {
    private readonly sessions = new Map<string, Session>();

    async begin(lease, id, type, config, implementation, signal): Promise<void> {
        if (this.sessions.size >= MAX_OPEN_PROVIDER_WRITES) throw new Error("Provider write service is busy (16 open sessions).");
        if (this.sessions.has(id)) throw new Error("Duplicate provider write ID.");
        const session: Session = {
            id, lease, type, config, implementation,
            lifecycle: new WriteSessionLifecycle({
                starting: true,
                cleanup: () => implementation.writeAbort(session.handle),
                onSettled: () => { this.sessions.delete(id); },
            }),
        };
        this.sessions.set(id, session);
        const onAbort = (): void => { void session.lifecycle.abort().catch((): undefined => undefined); };
        signal.addEventListener("abort", onAbort, { once: true });
        try {
            session.handle = await implementation.writeBegin(config, { signal });
            const cancelRequested = session.lifecycle.finishStart();
            if (cancelRequested || signal.aborted) {
                await session.lifecycle.abort();
                throw new Error("Provider write begin was cancelled.");
            }
        } catch (error: unknown) {
            if (session.lifecycle.state === "starting") session.lifecycle.discard();
            else await session.lifecycle.abort();
            throw error;
        } finally {
            signal.removeEventListener("abort", onAbort);
        }
    }

    async chunk(lease, id, type, data, signal): Promise<void> {
        const session = this.require(lease, id, type);
        await session.lifecycle.run(() => session.implementation.writeChunk(session.handle, data, { signal }), { signal });
    }

    async commit(lease, id, type, signal): Promise<void> {
        const session = this.require(lease, id, type);
        await session.lifecycle.commit(
            () => session.implementation.writeCommit(session.handle, { signal }),
            { signal, cancelledMessage: "Provider write commit was cancelled." },
        );
    }

    async abort(lease, id, type?): Promise<void> {   // body unchanged except the last line
        ...
        await session.lifecycle.abort();
    }

    async closeLease(lease): Promise<void> {          // unchanged except
        await Promise.all(owned.map(session => session.lifecycle.abort()));
    }

    private require(lease, id, type): Session {
        const session = this.sessions.get(id);
        if (!session || session.lease !== lease || session.type !== type || !session.lifecycle.isOpen) {
            throw new Error("Unknown, busy, or terminated provider write ID.");
        }
        return session;
    }
}
```

The old `commit` catch-and-abort block is now inside `lifecycle.commit`. `cleanup` returns the `writeAbort` result
directly (sync or promise); the lifecycle awaits it.

Does the host fit without a behaviour change? Yes, with the three lifecycle features it needed: a `starting` state with
`finishStart()` / `discard()` (abort before a handle exists), a per-request signal option (`WriteSessionRequest`) and a
cancelled commit message. No blocker found; the equivalence of each branch is in the host behaviour table above.

### Step 6: docs and housekeeping (as part of the task)

- [x] `doc/standards/coding-style.md` exception line (Step 3).
- [ ] Do not touch `doc/architecture/key-files.md` now: list it as a `/document` follow-up (below).

### Step 7: verification before completion

- [x] `npm run typecheck` and `npm run lint` pass.
- [x] `grep -rn "setTimeout(resolve, 0)" src/renderer/content/providers` shows no write-session hits.
- [x] `grep -rn "ProviderOperationError" src` imports resolve to `provider-operation-error.ts`; no import cycle
  involving `registry.ts` from `file-write-session.ts` (lint zone and `import-x/no-cycle` if enabled pass).

## Concerns / Open questions (all decided)

1. **Cleanup errors masked the original error in `FileWriteSession`.** Decision: unify on the proxy behaviour (rethrow
   original, swallow the abort error). A masked write error told the user "unlink failed" instead of "disk full"; the
   cleanup failure is still reported by `TreeTransfer`'s finally `session.abort()` (memoized rejection returned).
2. **`finish()` skipped on failed cleanup (file).** Decision: settle in `finally` always (proxy and host already do).
   Fixes a leaked signal listener and a stale entry in `FileProvider.writeSessions`.
3. **Chunk error text differs between file and proxy.** Decision: one helper, one text, code
   `provider-payload-too-large` (matches the host wire code, `ProviderWireErrorCode`). No consumer matches either text.
4. **Where the error lives.** Decision: split `ProviderOperationError` into its own file (Step 2); the alternative
   (importing `proxy-provider-errors` from `file-write-session`) creates a `registry` import cycle (guardrail 5).
   Alternative rejected: a plain `Error` subclass in `src/shared`: the class is renderer-specific wire mapping.
5. **`require("fs")`.** Decision: document the exception (Step 3); `app.fs` has no handle API.
6. **Abort wiring shape (`abort(cleanup)` vs constructor `cleanup`).** Decision: cleanup is a constructor option,
   because the signal listener and already-aborted signal call `abort()` before any caller could supply it.
7. **Renderer commit vs host cancel.** A renderer commit that succeeds beats a concurrent abort; the host cancels a
   commit whose request signal aborted. Both are old behaviour, expressed by the optional `WriteSessionRequest` (host
   only). Not unified because the owners of the two signals differ.
8. **Race robustness of the drain.** The old host awaited `session.operation`; the lifecycle uses a manually resolved
   promise, resolved only after the state transition, so a waiting abort never sees a half-updated state (an
   operation promise derived from the op's own result would depend on microtask order).
9. **US-2333 ordering.** If US-2333's `request` helper differs from the assumption, only the `this.request(...)` call
   sites in Step 4 change.
10. **Scripts.** `IProviderWrite` and the "Provider write session has terminated…" and "Provider write was cancelled."
    texts are preserved verbatim; "terminated or is busy" stays as the proxy variant.
11. **No tests** (project rule); behaviour equivalence is checked by the table and the manual checks below.

## Acceptance criteria

- [ ] `WriteSessionLifecycle` exists in `src/shared/write-session-lifecycle.ts`; the three classes contain no state flag,
  polling loop, `abortPromise` or hand-written settle bookkeeping.
- [ ] `setTimeout(...)` polling is gone from `file-write-session.ts` and `proxy-write-session.ts`.
- [ ] Both renderer sessions throw `ProviderOperationError("provider-payload-too-large")` for an oversized or non-Buffer
  chunk through `assertProviderWriteChunk`.
- [ ] `npm run typecheck` and `npm run lint` pass.
- [ ] Manual, local: in the Explorer copy a large file (more than 50 MB) into a local folder; completes, byte-identical.
  Repeat and cancel mid-transfer: no `.persephone-write-*.tmp` file remains and the destination is untouched. (Local
  chunked writes go only through `TreeTransfer.copyFile` -> `FileProvider.beginWrite`.)
- [ ] Manual, board tree (FTP or SSH board, or a remote tree): copy a large file into the board tree; completes; cancel
  mid-transfer: transfer ends cancelled, no partial file, and a following copy still works (host session count is not
  stuck at 16 after several cancelled copies).
- [ ] Manual, across trees: copy a large file from a board tree to a local folder and from local to a board tree, and
  between two board trees; cancel each mid-transfer.
- [ ] Manual: kill/disable the board service during a chunked copy: the copy fails with a provider error and the
  temp/staged file is cleaned up (host `closeLease` path).

## Files changed

| File | Change |
|---|---|
| `src/shared/write-session-lifecycle.ts` | New: `WriteSessionLifecycle` |
| `src/renderer/content/providers/provider-operation-error.ts` | New: `ProviderOperationError` moved out of `proxy-provider-errors.ts` |
| `src/renderer/content/providers/provider-write-chunk.ts` | New: `assertProviderWriteChunk` |
| `src/renderer/content/providers/proxy-provider-errors.ts` | Class removed; imports it |
| `src/renderer/content/providers/ProxyProvider.ts`, `src/renderer/content/tree-providers/ProxyTreeProvider.ts` | Import path of `ProviderOperationError` |
| `src/renderer/content/providers/file-write-session.ts` | `FileWriteSession` reduced to I/O |
| `src/renderer/content/providers/proxy-write-session.ts` | `ProxyWriteSession` reduced to I/O |
| `src/module-service-host/provider-write-sessions.ts` | Uses the lifecycle per session |
| `doc/standards/coding-style.md` | `require("fs")` exception line for `file-write-session.ts` |
| `doc/active-work.md` | Status updates per the task workflow |

All touched source files are in strict folders (`src/shared`, `src/renderer/content`, `src/module-service-host`).

## Files that need NO changes

- `src/renderer/api/types/io.provider.d.ts`, `assets/editor-types/io.provider.d.ts` (`IProviderWrite` contract unchanged).
- `src/renderer/content/providers/FileProvider.ts` (its `onSettled` set and `dispose()` abort loop work as is).
- `src/renderer/content/registry.ts` (forwards `beginWrite` only).
- `src/renderer/content/tree-providers/TreeTransfer.ts` (consumer; TREE-8 split is another epic).
- `src/module-service-host/provider-dispatch.ts` (calls `writeSessions.begin / chunk / commit / abort / closeLease` with
  the same signatures; US-2335 reshapes this file, not this task).
- `src/shared/board-pipe-constants.ts`, `src/ipc/module-service-channels.ts` (constants and wire codes unchanged).
- `eslint.config.mjs`, `scripts/typecheck-strict.mjs` (no new zones, folders already strict).
- Board guides under `assets/guides/` (no user-visible contract change; the "1 MiB per chunk" text still holds).

## Follow-ups for `/document`

- `doc/architecture/key-files.md` line ~218 ("Board provider write sessions ..."): add `src/shared/write-session-lifecycle.ts`,
  `content/providers/file-write-session.ts`, `proxy-write-session.ts`, `provider-write-chunk.ts`,
  `provider-operation-error.ts`.
- `doc/architecture/content-pipeline.md` line ~238 (chunked `beginWrite`): one sentence that all three write sessions
  share `WriteSessionLifecycle` and abort awaits the running operation.
- `doc/standards/coding-style.md`: exception line is part of this task (Step 3), nothing further.
- No other developer doc names the polling or the classes (grep of `doc/` excluding reviews, tasks, epics).
