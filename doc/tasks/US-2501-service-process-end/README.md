# US-2501: One owner for the end of a service process

Epic: [EPIC-264](../../epics/EPIC-264.md). Findings: PLAT-1, PLAT-B8
([02-board-platform.md](../../reviews/code-review-2026-12-21/02-board-platform.md)).

## Goal

A service process ends in one place, once, whatever ended it (stop, own exit, quit, failed start), and never
outlives the app. The terminal host and board Node scripts are not forked twice or left running because they have
not spawned yet.

## Differences from the epic design

The design holds. It is incomplete or inexact in these points; the plan follows the proposals.

1. **The end reason needs a fourth value.** An unexpected exit and a failed start have no `ServiceStopReason`. Add
   `"exited"` (`ServiceEndReason`), with code `service-exited` and lease reason `service-exited`.
2. **Waiting capability channels belong to the record**, like `start()` callers and queued calls:
   `ServiceChannelBroker.capabilityChannels` gets its entry before `ensureStarted()`. A stop, exit or quit must still
   close them; a failed start must not (they wait across the retries).
3. **Channels and owner watches the service opened as a consumer belong to the process** and must be in its scope.
4. **`forceKillAllSync` does not kill first today.** The MCP revoke and the channel closing run before the kill,
   outside the `try`. The new order kills every live process first.
5. **The other `utilityProcess.fork` user has a related bug.** `command-runner.ts`: `kill()` of an `executeNode` job
   before the spawn does nothing and the script runs to the end. It is fixed here, with the same helper.
6. **The quit case is narrower than it looks.** Electron itself ends utility processes on `app.quit()` and
   `app.exit()`, also unspawned ones (checked, see below). The supervisor set still matters: it reaches a process that
   is stopping (also one whose record was deleted) and lets `taskkill /T` reap its child processes.

## Background

### Facts about `UtilityProcess` (Electron 44.9.3, Windows; checked with a throwaway script, own user-data folder)

- `pid` is `undefined` before `spawn` and again already inside the `exit` listener. `electron.d.ts` says the same.
- `kill()` before `spawn` returns `false` and does nothing: the child spawns about 20-50 ms later and keeps running.
  This holds right after `fork`, after a microtask and in `setImmediate`.
- `kill()` inside a `spawn` listener works, and the child has not run any of its script.
- `postMessage` before `spawn` is delivered (Persephone's Node script host keeps its own buffer; not changed).
- `postMessage` after `exit` does not throw.
- `app.quit()` / `app.exit()` right after `fork`: the child never runs. A live child ends when the app quits.
- `app.getAppMetrics()` lists a utility process with `name` equal to its `serviceName`.

### Where a service process ends today

`src/main/module-service-supervisor.ts`. The number is the position of the step in that method.
`cur=` marks where `record.current = undefined` happens.

| Resource | Created by | `stopRecord` | `handleUnexpectedExit` | `forceKillAllSync` | Failed start (`startOneAttempt`) |
|---|---|---|---|---|---|
| Child process | `ModuleServiceProcess` ctor | `process.stop(reason)`, after all bookkeeping | already exited | 4: `killSync()` | killed by `fail()` or already exited; early-abort branch: `killSync()` (lost if unspawned) |
| Pending handshake | `process.start()`, `record.cancelAttempt` | 12: `cancelAttempt(code)` | n/a | not ended | settles itself |
| Settings renderer requests (`aborts`) | `ServiceBoardSettingsAdapter.requestRenderer` | 2: `settle(code)` | 1: `settle("service-exited")` | 6: `settle("quit")` | **nothing** |
| Settings subscription | adapter, on `board-settings-subscribe` | 3: `removeForRecord` | 2 | 7 | **nothing** |
| Private MCP endpoints | `ServiceMcpEndpointAdapter` | 4: revoke for board | 3 | 1 | nothing (none can exist: needs `running`) |
| Channels (`record.channels`, delivered relays) | `ServiceChannelBroker` | 5: `closeRecordChannels` | 5 (**after** cur=, posts nothing) | 2 | nothing (none: needs `running`) |
| Consumer channels (`consumer === service:key`) and owner watches (`serviceOwnerClosures`) | capability calls made by the service | 5 (same method) | 5 | 2 | **nothing** |
| `record.current` | supervisor | 6 (cur=) | 4 (cur=) | 3 (cur=) | cleared (cur=) |
| Status `stopping` | supervisor | 7 | - | - | - |
| Capability calls into the service | `ServiceCapabilityClientAdapter.call` | 8: `rejectRecord` | 7 | 5 | none with a process (needs `running`) |
| The service's `CapabilityClient` calls | adapter `handleClient` | 8: `client.dispose` | 7 | 5 | **nothing** |
| Service requests (`record.requests`) | `request()` | 9: `failAll` | 8 | 5 | none (needs `running`) |
| Storage requests | `ModuleServiceStorageAdapter.handle` | 10: `settle` (after cur=, so **no response is posted**) | 9 | 8 | **nothing** |
| Renderer leases | `transferRendererLease` | 11: `failLease(.., process)` posts `drop-renderer` | 10 (no process, no post) | 9 (dead process passed) | none (needs `running`) |
| `record.pid`, `startedAt` | supervisor | after `process.stop` | 6 | 10 | cleared |

### What the failed start causes (confirmed in code)

- **Board settings subscription stays** in `ServiceBoardSettingsAdapter.subscriptions` under `record.key`. The next
  attempt subscribes with a new id (`board-settings-<pid>-...`) and gets `service-busy`: the service receives no
  setting changes until it is stopped.
- **Capability-client calls stay active** in the record's `CapabilityClient`. The host numbers them
  `capability-client-<n>` from 1 again (`src/module-service-host/capabilities.ts`), so the new process can reuse an id
  that is still active; `handleClientRequest` then drops the request without an answer and the call never settles.
- Settings renderer requests (also a var prompt with no deadline) are not aborted.
- Storage requests stay until they finish (they use the outstanding quota; a late response carries the old pid in its
  id and is ignored).
- Owner watches and consumer channels stay until something else ends them.

### After the change

Every row above that is "process" is one entry in `ModuleServiceProcess.scope`, added by whoever creates the resource.
`endProcess()` runs the scope while `record.current` is still the process, then clears `record.current`. This is the
same code for all four ends, and the failed start gets it too.

Order differences that matter:

- **Channels are told before `record.current` is cleared.** `closeChannel` posts `channel-close` through
  `record.current`, and the owner-watch abort posts `capability-cancel` there. The scope therefore always runs first.
  For a dead or killed process these posts are lost, as today.
- **Storage responses on a stop** must stay unposted. With the scope running earlier they would reach the stopping
  service before `shutdown` and reject promises there. Keep today's behaviour with a guard in the adapter's
  `postMessage` callback (see plan step 5).
- **Settings aborts** answer asynchronously and `post()` checks `record.current !== process`, so nothing is posted, as
  today.
- **`drop-renderer` and `failLease`** take the process explicitly; no change.
- The order between scope entries (registration order) is not observable: channel closing, call rejection, request
  rejection and lease failure reach different consumers, and each uses the code of the same end.

## Design

### `ResourceScope` (`src/main/resource-scope.ts`)

The generic part of `BoardScope`, built on `DisposableStore` (unchanged), with an end argument:

```ts
export class ResourceScope<TEnd = void> {
    private readonly store = new DisposableStore();
    private readonly keys = new Set<string>();
    private ended: { value: TEnd } | undefined;
    constructor(private readonly scopeName: string) {}
    get isDisposed(): boolean;
    add(cleanup: (end: TEnd) => void, what: string): Cleanup;    // on a disposed scope: runs now
    addOnce(key: string, cleanup: (end: TEnd) => void): void;
    dispose(end: TEnd): void;                                    // once; cleanups guarded, registration order
}
```

`BoardScope extends ResourceScope` keeps its doc table and protected constructor; `BoardConnectionScope`,
`BoardOwnerScope` and their callers compile unchanged (`TEnd = void`).

### End reason (`src/main/module-service/record.ts`, the owner of the code mapping)

```ts
export type ServiceEndReason = ServiceStopReason | "exited";
export interface ServiceEnd { code: string; leaseReason: RendererLeaseLostReason; message: string }
export function serviceEnd(reason: ServiceEndReason): ServiceEnd;
```

Built from `STOP_REASON_CODE` and `STOP_REASON_LEASE_REASON`.

| reason | code | lease reason | channel message |
|---|---|---|---|
| `explicit` | `service-exited` | `stopping` | The board service was stopped. |
| `untrusted` | `untrusted` | `untrusted` | Board service trust was revoked. |
| `quit` | `quit` | `quit` | Persephone is closing. |
| `exited` | `service-exited` | `service-exited` | The board service exited. |

The mapping of calls into the service stays in the capability adapter:
`untrusted` -> `untrusted`, `service-exited` -> `crashed`, else `handler-closed` (an explicit stop gives `crashed`, as
today).

### Killing before spawn (`src/main/utility-process-kill.ts`, owner of this rule)

```ts
/** `kill()` does nothing before the child has spawned, so run `kill` then. Only for a child that has not exited. */
export function killWhenSpawned(child: UtilityProcess, kill: () => void = () => { child.kill(); }): void {
    if (child.pid === undefined) child.once("spawn", kill);
    else kill();
}
```

Used by `ModuleServiceProcess.killSync`, `terminal-service.ts` and `command-runner.ts`.

### `ModuleServiceProcess`

- `readonly scope = new ResourceScope<ServiceEnd>(...)` with a doc table of what registers there.
- `end(reason)` = `this.scope.dispose(serviceEnd(reason))`. A second call does nothing.
- `exited` flag and a `whenExited` promise, set by a `child.once("exit")` added in the **constructor**; the same
  listener calls `context.exited(this)`.
- `killSync()`: nothing when exited, else `killWhenSpawned(child, () => killUtilityProcessSync(child))`.
- `stop()`: see step 2. A process that has not spawned has run no code: it is killed on spawn, with no grace.

### Supervisor

- `live: Set<ModuleServiceProcess>`: added after the constructor, removed in `context.exited`.
- `endProcess(record, process, reason)`: the one end.

```ts
private endProcess(record: ServiceRecord, process: ModuleServiceProcess, reason: ServiceEndReason): void {
    process.end(reason);                 // live channels are told while record.current is still set
    if (record.current === process) record.current = undefined;
}
```

- `pid` and `startedAt` stay with the callers: a stopping service keeps its `pid` in the status until it has exited.

### What belongs to the record

| Waiting thing | How it keeps today's codes |
|---|---|
| Callers of `start()` | Unchanged: the start promise rejects with `abortCode(record)`. |
| `pendingRequestSlots` | Unchanged: released in the `finally` of `request()` and in `finish()` of a capability call. Not reset by an end. |
| Queued capability calls (`pending.process === undefined`) | New `serviceCapabilities.rejectQueued(record, code)`, called by stop, unexpected exit and quit, not by a failed start. |
| Capability channels waiting for `ensureStarted()` | New `channelBroker.closeWaitingChannels(record, reason)`, same three callers. |
| `request()` / `connect*Channel` after their `await start()` | Unchanged checks of `record.current` and `state`. |

The supervisor wraps the last two in one private `endWaiting(record, reason)`.

### Races

| Race | Result |
|---|---|
| Restart while the old process ends | The old scope ran synchronously before `record.current` changed, so it cannot touch the new process. `start()` still awaits `stopPromise`. Old messages and the old exit are ignored by the `record.current !== this` checks. MCP tokens are collected synchronously, so a new process's tokens are safe. |
| Record deleted by a trust snapshot while its process stops | The process stays in `live`; `forceKillAllSync` reaches it. |
| Stop during `starting` | The scope cancels the handshake with the end code; the `catch` of `startOneAttempt` calls `endProcess` again (no-op). `transition("stopping")` runs before that `catch`, so `abortCode` reads the reason as today. If the process has not spawned, it is killed on spawn. |
| Stop before the fork (`resolveEntry`) | No process; unchanged (`stopRequested`). |
| Double exit / handshake failure plus exit | `handshake.settled`, the `record.current` check and the once-only scope make the second one a no-op. |
| Trust change during start | Same as stop during starting. The `permission-denied` closing for a lost `canStartService` stays before `stopRecord`. |
| Quit during a restart | `disposeAll` sets `disposing`; the restart loop throws `quit`. `forceKillAllSync` also sets `disposing` and kills `live` first. An unspawned child at quit is ended by Electron. |

## Implementation plan

Edit `src/main/` in one quick series (each edit restarts the dev app; run the page-count check of the epic first).

- [x] **1. New files.** `src/main/resource-scope.ts`, `src/main/utility-process-kill.ts` as above.
      `src/main/board-host/BoardScope.ts` becomes:
      `export abstract class BoardScope extends ResourceScope { protected constructor(name: string) { super(name); } }`
      with its table. `record.ts`: add `ServiceEndReason`, `ServiceEnd`, `serviceEnd`; remove `cancelAttempt`.
- [x] **2. `module-service/process.ts`.** Add `scope`, `end`, `exited`, `whenExited`, `exited` in
      `ModuleServiceProcessContext`, `killSync` as above.
      - `start()`: `const release = this.scope.add((end) => this.fail(new ServiceError(end.code), false), "handshake")`
        (stored in the `Handshake`); release it in `onProbeAck` after success and in `fail`. Delete `cancelStart`.
        `add` runs at once on an ended scope, so register after the handshake is assigned.
      - `dispatch`, case `storage-request`:
        `this.scope.addOnce("storage", (end) => this.record.storageAdapter?.settle(end.code))` before `handle`.
      - `stop()`:

```ts
// before: posts shutdown; `pid === undefined` resolves "exited", so an unspawned process is never killed
async stop(reason: ServiceStopReason): Promise<void> {
    if (this.exited) return;
    const unspawned = this.child.pid === undefined;
    if (unspawned) this.killSync();                       // killed on spawn
    else try { this.postMessage({ kind: "shutdown", nonce: this.generation, reason }); } catch { /* exited */ }
    await Promise.race([this.whenExited, delay(SERVICE_SHUTDOWN_TIMEOUT_MS)]);
    if (!unspawned && !this.exited) this.killSync();
}
```

- [x] **3. Adapters register at first use.**
      - `board-settings-adapter.ts` `handle()`: `process.scope.addOnce("board-settings", (end) => { this.settle(record, end.code); this.removeForProcess(process); })`.
        `removeForRecord` -> `removeForProcess(process)` (removes the subscription only if it is that process's).
      - `mcp-endpoint-adapter.ts` `handle()`: `addOnce("mcp-endpoints", ...)` calling a new context member
        `revokeAll(boardRoot)` (the supervisor passes `revokePrivateMcpEndpointsForBoard`).
      - `capability-client-adapter.ts`:
        - `handleClient()`: `process.scope.addOnce("capability-client", (end) => this.clients.get(record)?.dispose(new ServiceError(end.code)))`.
        - `call()`: after `pending.process = process`,
          `release = process.scope.add((end) => pending.reject(new ServiceError(callCode(end.code))), "capability call")`;
          `finish` calls `release?.()`.
        - `rejectRecord` -> `rejectQueued(record, code)`: only entries with `record` and no `process`.
      - `leases.ts` `transferRendererLease`: after `record.leases.set`,
        `process.scope.addOnce("leases", (end) => { for (const l of [...record.leases.values()]) failLease(record, l, end.leaseReason, callbacks, process); })`.
      - Supervisor `request()`: before `record.requests.create`,
        `record.current.scope.addOnce("requests", (end) => record.requests.failAll(new ServiceError(end.code)))`.
- [x] **4. `channel-broker.ts`.** A `capabilityChannels` entry gets `process?: ModuleServiceProcess`, set where
      `openCapabilityChannel` reads `record.current` after the start. Replace `closeRecordChannels` with:
      - `closeProcessChannels(record, process, reason)`: entries with `entry.process === process`, then
        `channel-close` to `record.current` for every `record.channels` entry, `record.channels.clear()`.
      - `closeConsumerChannels(record, reason)`: the `serviceOwnerClosures` of `record.key` (run and delete), then
        entries with `consumer === \`service:${record.key}\``.
      - `closeWaitingChannels(record, reason)`: entries with `entry.record === record && !entry.process`.

      `closeProcessChannels` is registered with `addOnce("channels", ...)` in `deliver` (direct) and in
      `openCapabilityChannel`, where the process is read. `closeConsumerChannels` is registered by the supervisor in
      its `capabilityClient` context handler, **before** `handleClient`:
      `process.scope.addOnce("outbound", (end) => this.channelBroker.closeConsumerChannels(record, end))`
      (today's order: channels and watches first, then the client).
- [x] **5. `module-service-supervisor.ts`.**
      - Add `live`, `endProcess`, `endWaiting`; context `exited: (p) => this.live.delete(p)`; `ready` drops the
        `cancelAttempt` line.
      - Storage adapter callback: `postMessage: (m) => { if (!record.stopRequested) record.current?.postMessage(m); }`.
      - `startOneAttempt`: both clearing sites use `endProcess(record, serviceProcess, "exited")`, then clear `pid`
        (and `startedAt`). The early-abort branch also calls `killSync()`. The `catch` must **not** kill: on a stop
        during starting, `stopRecord` shuts the process down gracefully.
      - `handleUnexpectedExit`: replace steps 1-5 and 7-10 with
        `this.endProcess(record, serviceProcess, "exited"); this.endWaiting(record, "exited");`; keep `pid` and
        `startedAt` clearing, budget and restart.
      - `stopRecord`:

```ts
// before: settle, remove, revoke, closeRecordChannels, current = undefined, transition, rejectRequests,
//         storage settle, leases, cancelAttempt
record.stopRequested = true;
const process = record.current;
if (process) this.endProcess(record, process, reason);
this.transition(record, "stopping", reason);
this.endWaiting(record, reason);
// then the stopPromise block, unchanged
```

      - `forceKillAllSync` (stays synchronous):

```ts
this.disposing = true;
for (const process of this.live) {
    try { process.killSync(); } catch { /* the OS reaps a child we could not signal */ }
}
for (const record of this.records.values()) {
    try {
        if (record.current) this.endProcess(record, record.current, "quit");
        this.endWaiting(record, "quit");
        record.pid = undefined;
        record.startedAt = undefined;
        this.transition(record, "stopped", "quit");
    } catch { /* best-effort while windows are tearing down */ }
}
```

      - Delete `rejectRequests` and `closeRecordChannels`. `stop()` and the `appScripting` revoke in
        `applyBoardServiceTrustSnapshot` keep their own awaited MCP revoke. Quit still goes through the existing
        `mainDisposers()` row and `forceKillAllSync()`.
- [x] **6. `terminal-service.ts` (PLAT-B8).**

```ts
// ensureHost, before
if (!this.process || this.process.pid === undefined) {
// after: a host is in use from fork until its exit (the exit listener clears the field)
if (!this.process) {

// the 10 s ready timer, before: child.kill();      after: killWhenSpawned(child);

// dispose, before: if (child.pid !== undefined) child.kill();
// after:          if (this.process === child) killWhenSpawned(child);
```

- [x] **7. `command-runner.ts` `startNodeJobTo`.** `kill: () => { child.kill(); }` ->
      `kill: () => { killWhenSpawned(child); }`. `treeKill` already calls `proc.kill()` when there is no pid.
      `startJobTo` (`child_process.spawn`) has its pid at once: no change.
      `test-mode/controller.ts` only waits for `exit`: no change.
- [x] **8. Docs** (at epic completion, `/document`): `resource-scope.ts`, `utility-process-kill.ts` and the service
      scope in `doc/architecture/key-files.md`, `folder-structure.md`, `overview.md`.

## Tests

Written first and run on the unfixed code by exact module id with a name filter; results are under "Test results".

### `integration-test/tests/capabilities/module-service/module-service.test.mjs`

**T1. "a failed start leaves no settings subscription behind"** (fails today).
- New fixture `fixtures/boards/module-service/restart-board/` (manifest: `permissions.service: true`, all others
  false; one string setting `mode`, as `settings-board`). `scripts/service.mjs`:

```js
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
const marker = path.join(process.env.PERSEPHONE_BOARD_ROOT, "first-attempt.done");
const first = !existsSync(marker);
if (first) writeFileSync(marker, "");
persephone.settings.onChange(() => {});
await persephone.settings.get("mode");                     // a round trip after the subscribe request
await new Promise((resolve) => setTimeout(resolve, 500));  // the renderer installs the subscription
if (first) process.exit(1);
console.log("restart-fixture ready");
persephone.service.onRequest(() => ({ ok: true }));
```

- The user's path: trust the board, make one request to the service. The test first removes the marker and empties
  `ui.log`, then `ctx.app.boards.requestService(root, {})`, waits until `ui.log` holds `restart-fixture ready`, waits
  500 ms.
- Expect: the reply is `{ ok: true }` and `ui.log` has no `Board settings subscription failed`.
- Today: the second attempt logs that line with "A board settings subscription is already active."
- Deterministic: the first attempt exits only after the subscription is recorded; both attempts run in one start.

**T2. "stop keeps its codes for a pending request and an open channel"** (guard: passes before and after).
Add `op: "hang"` (never resolves) to the round-trip service. A board page opens a channel, records its `onClose`
reason, starts a `hang` request and records its error; the test calls `ctx.app.boards.stopService(root)` and reads
both. Expect the request error with `service-exited` and the close reason
`{ code: "service-exited", message: "The board service was stopped." }`.

The existing tests of the module guard lazy start, stop, restart budget and failed status.

### `integration-test/tests/capabilities/terminal/terminal.test.mjs`

**T3. "two first terminal calls share one terminal host"** (fails today), `requires: ["launch"]`.
- New fixture `fixtures/boards/terminal-host/shells-board/` (manifest `uses: [{ "id": "terminal", "version": 1 }]`,
  an `index.html`).
- Preparation with `inMain`: end any running host
  (`electron.app.getAppMetrics().filter((m) => m.name === "Persephone terminal host")`, `process.kill(m.pid)`), then
  wait until none is listed.
- The page runs `const t = await window.persephone.getCapability("terminal", { version: 1 });`
  `await Promise.all([t.shells(), t.shells()])`.
- Expect: both resolve, and `getAppMetrics` lists exactly one terminal host.
- Today: the first call rejects after 10 s with "Terminal host did not become ready."
- Deterministic: both calls reach main long before the host spawns (the second arrives in the same burst).

### `integration-test/tests/boards/bridge/bridge.test.mjs`

**T4. "executeNode kill right after start stops the script"** (fails today).
New `bridge-board/scripts/late-marker.js`: `setTimeout(() => require("node:fs").writeFileSync("late-marker.txt", "x"), 1000);`.
The page runs `const h = window.persephone.executeNode("scripts/late-marker.js"); h.kill();` and waits for its `exit`
event; the test waits 1.5 s and expects no `late-marker.txt` in the board root (delete it first).
Today the script runs and writes it. The two messages are posted back to back, and the spawn takes about 20 ms.

### Not tested

- **A service stopped between fork and spawn:** no user action or main script can place the stop inside that window
  of about 20 ms, and the main script scope does not expose the supervisor. The same rule is covered by T3 and T4.
- **The quit kill of a stopping process:** the window is the 2 s shutdown grace, and Electron ends utility processes
  at quit anyway.
- **Reused capability-client ids:** the registration that fixes it is the one T1 exercises for settings; a test needs
  a second board with a capability that never answers.

## Checked after implementation

All four ends reach a process through `endProcess`, which runs `process.scope` while `record.current` is still the
process and clears it afterwards. "Before cur=" means the entry runs in that scope.

| Resource | stop | own exit | quit | failed start | Code on the end | Told before `record.current` is cleared |
|---|---|---|---|---|---|---|
| Child process | `process.stop` (graceful) | already exited | `killSync` over `live` | killed by `fail`, early abort by `killSync` | - | - |
| Pending handshake | `handshake` entry | settled first by `handleChildExit` | `handshake` entry | settled first by `fail` | end code | yes (no message) |
| Settings renderer requests and subscription | `board-settings` | same | same | same | end code | yes; the answer is not posted |
| Private MCP endpoints | `mcp-endpoints` | same | same | none can exist | - | yes |
| Storage requests | `storage`, answer not posted | `storage` | `storage` | `storage` | end code | yes (lost on a dead process) |
| Service requests | `requests` | same | same | none can exist | end code | yes |
| Calls into the service | `capability call` | same | same | none can exist | `untrusted`, `crashed` or `handler-closed` | yes |
| The service's own capability calls | `capability-client` | same | same | same | end code | yes |
| Consumer channels and owner watches | `outbound` | same | same | same | end code and message | yes |
| Served channels | `channels` | same | same | none can exist | end code and message | yes: `channel-close` is posted through it |
| Renderer leases | `leases` | same | same | none can exist | `stopping`, `service-exited`, `untrusted` or `quit` | yes: `drop-renderer` gets the process |
| Queued calls and waiting channels | `endWaiting` | `endWaiting` | `endWaiting` | kept for the retry | end code | no: they have no process |
| `pid`, `startedAt` | cleared after the exit | cleared at once | cleared at once | cleared at once | - | - |

A cleanup that throws is logged and the other entries still run. At quit every live process is killed before any
bookkeeping.

`killWhenSpawned` callers know that the child has not exited: `ModuleServiceProcess.killSync` checks `exited`,
`command-runner.ts` checks its `exited` flag, `terminal-service.ts` checks `this.process === child` in `dispose` and
relies on the exit clearing the ready timer.

## Test results

| Test | Unfixed code | With the change |
|---|---|---|
| T1 "a failed start leaves no settings subscription behind" | failed: "A board settings subscription is already active." | passed |
| T2 "stop keeps its codes for a pending request and an open channel" (guard) | passed | passed |
| T3 "two first terminal calls share one terminal host" | failed: `["timeout", "answered"]` | passed |
| T4 "executeNode kill right after start stops the script" | failed: the marker file was written | passed |

## Concerns

All resolved.

- *Failed start and waiting callers:* a failed attempt runs only the process scope, so `start()` callers, queued
  calls and waiting channels keep waiting through the retries.
- *`addOnce` closures use the first caller's values:* each closes over `record` and `process` only.
- *Scope entries registered after the end:* `dispatch` ignores messages once `record.current` is cleared, and a late
  `add` runs at once.
- *Storage responses:* kept unposted on a stop (plan step 5). Delivering them would be a behaviour change and could
  crash a service before its shutdown handlers run.
- *Supervisor size (guardrail 3):* it shrinks; the new rules live in `resource-scope.ts`, `utility-process-kill.ts`,
  `record.ts` and the adapters.
- *Seen, not fixed:* `terminalService.ensureHost` can fork a host after `dispose()` (it checks `disposed` only after
  the fork). Electron ends it at quit.

## Acceptance criteria

- `stopRecord`, `handleUnexpectedExit`, `forceKillAllSync` and the failed start end a process only through
  `endProcess`; a second end does nothing.
- After a failed start, the next attempt can subscribe to board settings.
- Boards see the same codes as before for stop, untrust, exit and quit.
- `forceKillAllSync` is synchronous and first kills every process that has not exited.
- No code decides "running" or "exited" from `pid` for the service and terminal processes.
- T1, T3 and T4 fail before and pass after; T2 passes both times. `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/main/resource-scope.ts` | new: `ResourceScope` |
| `src/main/utility-process-kill.ts` | new: `killWhenSpawned` |
| `src/main/board-host/BoardScope.ts` | extends `ResourceScope` |
| `src/main/module-service-supervisor.ts` | `endProcess`, `endWaiting`, `live`, four ends |
| `src/main/module-service/record.ts` | `ServiceEnd`, `serviceEnd`; drop `cancelAttempt` |
| `src/main/module-service/process.ts` | scope, exited flag, kill, stop, handshake entry, storage entry |
| `src/main/module-service/board-settings-adapter.ts` | scope entry, `removeForProcess` |
| `src/main/module-service/mcp-endpoint-adapter.ts` | scope entry, `revokeAll` |
| `src/main/module-service/capability-client-adapter.ts` | scope entries, `rejectQueued` |
| `src/main/module-service/channel-broker.ts` | three close methods, entry `process` |
| `src/main/module-service/leases.ts` | scope entry |
| `src/main/terminal-service.ts` | PLAT-B8 |
| `src/main/command-runner.ts` | kill before spawn |
| `integration-test/tests/capabilities/module-service/module-service.test.mjs` | T1, T2 |
| `integration-test/tests/capabilities/terminal/terminal.test.mjs` | T3 |
| `integration-test/tests/boards/bridge/bridge.test.mjs` | T4 |
| `integration-test/fixtures/boards/module-service/restart-board/` | new fixture |
| `integration-test/fixtures/boards/module-service/round-trip-board/scripts/service.mjs` | `hang` op |
| `integration-test/fixtures/boards/terminal-host/shells-board/` | new fixture |
| `integration-test/fixtures/boards/bridge/bridge-board/scripts/late-marker.js` | new fixture |

## Files that need no change

`src/shared/disposable-store.ts`, `board-host/BoardConnectionScope.ts`, `board-host/BoardOwnerScope.ts`,
`module-service/storage.ts`, `module-service/trust-directory.ts`, `module-service/restart-budget.ts`,
`module-service/relay-ends.ts`, `module-service/owner-release.ts`, `main-services.ts`, `main-setup.ts`,
`app-lifecycle.ts`, `main-channel-table.ts`, `channel-delivery.ts`, `test-mode/controller.ts`,
`src/module-service-host/`.
