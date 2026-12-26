> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 02 Board platform across processes

Reviewed at `0bdca988` plus the uncommitted US-2437 audio work. Line numbers are from that working tree.

## Summary

**Health: Mixed, leaning Good.** The boundaries are sound; the lifecycles around them are where the bugs are.

What is good:

- The shared primitives hold up under a full read: `service-channel.ts`, `pending-requests.ts`, `wire-error.ts`,
  `write-session-lifecycle.ts`, `execute-handle.ts`. I found no bug in them, and no new hand-written ack window.
- The 2026-12 shapes landed and work: `BoardScope` with its scope table, `BoardOwnerLifetime` and its transfer handle,
  `MainChannelTable`, `resumable-open.ts`, the three named board ids, `TerminalSession` as a class.
- Permission checks are consistent. Every router path authorizes on entry, again before dispatch, and on every registry
  change. Board RPC permissions are declared on the handler row. I found no way for a board to skip a grant.
- Trust snapshots are published one at a time through a queue, so consumers never see them out of order.

The 3 biggest problems:

1. **Lifecycle edges lose data or strand resources.** Board storage is not written atomically (PLAT-B1), a failed page
   move drops the tab (PLAT-B2), a window reload leaves every old board frame alive in main (PLAT-B3), and a shared
   audio source can be stopped while a new consumer is using it (PLAT-B4).
2. **One capability call crosses 19 files**, and several hops only forward. The router also writes the same deadline,
   abort, recheck and slot code three times (PLAT-2, PLAT-3).
3. **Hand-kept teardown lists and flag checks remain in two places**: a service process ends through three separate
   lists (PLAT-1), and the new audio quality option is tested in 15 places in one class (PLAT-4).

## Coverage

**Read in full:** `src/main/capability-*`, `capability-resume/`, `main-channel-table.ts`, `channel-delivery.ts`,
`audio-service.ts`, `terminal-service.ts`, the audio, terminal and board-service backends,
`module-service-supervisor.ts`, `module-service/`, `board-bridge.ts`, `board-host/` with all of `rpc/`, `page-move.ts`,
`renderer-rpc.ts` (both sides), `board-trust-*`, `board-file-access.ts`, `board-storage.ts`, `board-pipe-*`,
`board-protocol-service.ts`, `board-dialog-service.ts`, `board-download-service.ts`, `board-log.ts`,
`board-link-window-router.ts`, `webcontents-lifetime.ts`; `src/terminal-host/`, `src/node-script-host/`,
`src/module-service-host/`; `src/ipc/provider-wire.ts`, `capability-bus-channels.ts`, `module-service-channels.ts` and
the board, capability, audio and module-service handlers; `src/renderer/audio/` except `DtlnEngine` and its worker;
`src/renderer/api/capabilities/`, `api/module-service*.ts`, `api/translation/TextTranslationProvider.ts`; the shim core,
port, capability, service, execute, fetch and files files.

**Skimmed:** `command-runner.ts`, `src/shared/board/` (grant, permissions, root, manifest schema, sessions, link
handlers read; settings, publish, checkout, offer not), `api/speech/`, `BoardFrameSession.ts`, `PagesLifecycleModel.ts`
(move methods only).

**Not opened:** the rest of `src/board-shim/` (context menu, chrome, icons, source, themes, AI vision),
`api/board-settings/`, `api/board-vars/`, most of `api/boards/`, `board-shortcut*`, `terminal-launcher*`, most of
`src/ipc/contracts/`, `ipc/board-bridge/ui-catalog.ts`.

No build, test or running app was used. Four platform behaviors were checked with a read-only node one-liner; those are
marked.

## One capability call, end to end

A board page calls `cap.someMethod()`, and another board's service answers. Runtime files, in order:

| # | File | What it does for the call |
|---|---|---|
| 1 | `board-shim/capability-api.ts` | builds the request |
| 2 | `shared/capability-client.ts` | the method proxy |
| 3 | `board-shim/main-port-channel.ts` | request id, port post |
| 4 | `ipc/board-bridge/frame-protocol.ts` | envelope |
| 5 | `main/board-bridge.ts` | wiring: hands the message to dispatch |
| 6 | `main/board-host/BoardBridgeConnection.ts` | port listener; owns the capability client and caller identity |
| 7-9 | `board-host/rpc/dispatch.ts`, `table.ts`, `capabilities.ts` | permission and live-frame gate, handler lookup, delivery target |
| 10 | `main/capability-client.ts` | request validation, duplicate ids, cancel |
| 11 | `main/capability-router.ts` | authorization, deadline, limits |
| 12 | `main/capability-registry.ts` | registration and board lookup |
| 13 | `main/capability-backend-registry.ts` | a map lookup |
| 14 | `main/board-service-backend.ts` | builds the wire message |
| 15 | `main/module-service-supervisor.ts` (`callCapability`, `:316`) | finds the record, forwards |
| 16 | `main/module-service/capability-client-adapter.ts` (`call`) | starts the service, correlates the reply |
| 17 | `main/module-service/process.ts` | posts to the process; routes the reply |
| 18 | `module-service-host/index.ts` | message switch |
| 19 | `module-service-host/capabilities.ts` | runs the handler |

Four more files are needed for types: `capability-contract.ts`, `capability-bus-channels.ts`,
`module-service-channels.ts`, `capability-backend.ts`. A channel method adds about six: `channel-delivery.ts`,
`channel-broker.ts`, `BoardFrameSession.ts` (forwards the port), the shim's `service-api.ts` and
`service-port-inbox.ts`, and `service-channel.ts`.

**Can a fresh agent follow it?** Only with the table above. `doc/architecture/capabilities.md` explains the rules but
not the files. Hop 16 is the worst trap: the outgoing call lives in a file named for the opposite direction.

**Hops that can go:** 13, 15 (as a hop) and the two pass-through backends (`audio-backend.ts`, `terminal-backend.ts`),
see PLAT-3; 5 becomes part of `BoardHostService`, see PLAT-5. That leaves 17 files for this call. The rest each do one
real job.

## Bugs

### PLAT-B1: Board storage is written in place, so an interrupted write destroys all of a board's data
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/main/board-storage.ts:262-270`; the read side is `loadStore`
- **Trigger -> result:** Persephone exits, crashes or loses power while `store.json` is being written -> the file is
  empty or cut off. From then on every `storage.get`, `set`, `delete` and `keys` of that board fails with "Board storage
  contains invalid JSON", and `set` cannot repair it because it loads first.
- **Why it happens:** `persistStore` calls `fs.promises.writeFile(storePath)`, which truncates and then writes. The quit
  gate (`main-setup.ts:75-103`) waits for service disposal, not for the storage queue, so
  a write that a page or service started just before quit can be cut off.
- **Fix:** Write through the temp-file-and-rename code of `JsonFileStore` (extract its `writeAsync` as
  `writeFileAtomic`). Await the storage queues in the quit gate. Keep a corrupt file as `store.json.bad` and report it,
  instead of failing forever.

### PLAT-B2: A page move that fails after the source gave the page up loses the tab
- **Severity:** High   - **Status:** CONFIRMED (rare; crosses into the pages area)
- **Where:** `src/main/page-move.ts:24-63`; source side `src/renderer/api/pages/PagesLifecycleModel.ts:532-575`
- **Trigger -> result:** Drag a tab out to a new window, and the new window takes more than 30 s to become ready, or is
  closed first -> the tab exists in neither window. Unsaved text of an untitled page is no longer referenced by
  anything.
- **Why it happens:** `movePageOut` removes the page and returns the descriptor. Any later failure only calls
  `transfer.fail()`, which releases board owners. Nothing sends `savedPage` back. The 30 s limit starts before the
  source saves, and it also covers the cold start of the target window. US-2436 fixed the order of the save, not this
  case.
- **Fix:** On failure after `savedPage` exists, restore it with `movePageIn` in the source window, or in any live window
  when the source closed. Start the target window before asking the source to give the page up.

### PLAT-B3: Reloading a window leaves its old board frames alive in main
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/board-host/BoardBridgeConnections.ts:137-140`; also
  `src/main/browser-session/BrowserSessionService.ts:117`
- **Trigger -> result:** Change the UI language (`api/languages.ts` -> `reloadAllWindows` -> `location.reload()`,
  `RendererEventsService.ts:178-183`) while boards are open -> for each old frame, file watches keep running,
  browser-session windows stay open, and non-busy `execute()` jobs keep running until the window closes. The old watches
  still count toward the limit of 64 per board, and the board host reference count never returns to zero.
- **Why it happens:** `ensureHostWired` listens for `destroyed` and `render-process-gone` only. The renderer has no
  unload hook that calls `disposeBoardPort`, and `BoardBridgeConnection` does not listen for its port closing. The
  restored page creates new frame session ids, so the old connections are never replaced. The table on `BoardScope` says
  a reload ends this scope.
- **Fix:** On `did-navigate` of the host, dispose the host's connections but keep the owners. Add
  `reapHostFrames(hostId)` next to `reapHost`.

### PLAT-B4: A capture source can be stopped under a consumer that just joined it
- **Severity:** Medium   - **Status:** CONFIRMED (existed before US-2437)
- **Where:** `src/renderer/audio/CaptureSourcePool.ts:102-124` (`attach`), `:345-353` (`releaseSource`)
- **Trigger -> result:** Start a microphone capture, cancel it while the device is still opening, and start again with
  the same options -> the second capture stays open and never delivers a chunk or an error.
- **Why it happens:** Both `attach` calls wait for the same `source.starting`. The first resumes, sees its consumer
  closed and `subscribers.size === 0`, and calls `releaseSource`, which removes the source from the map and awaits. In
  that gap the second `attach` adds its consumer to the removed source. `releaseSource` then stops the capture without
  looking again.
- **Fix:** Count a consumer when it starts waiting, not when it is attached (as `referenceLeases` already does), and
  recheck the count after the await in `releaseSource`. PLAT-4 gives this one owner.

### PLAT-B5: Translation errors lose their code, so the "download the missing model" retry never runs
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/translation/TextTranslationProvider.ts:185`; consumer
  `src/renderer/editors/monaco/contributions/translate/TranslateTextPageController.ts:221-224`
- **Trigger -> result:** A model is removed after the dialog read the list, and the provider answers `not-ready` (a
  documented code, `assets/guides/agents/text-translate.md:148`) -> the user gets a plain failure instead of the
  download offer.
- **Why it happens:** `run()` rejects with the provider's code inside, then its own `catch` rewraps every error as
  `codedError("service-error", ...)`. The consumer's `code === "not-ready"` branch can never be true.
- **Fix:** `state.reject(toCodedError(error, "service-error", { fallbackMessage: "Translation operation failed." }))`.

### PLAT-B6: A board service cannot use a capability that has an `open` method
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/module-service-host/capabilities.ts:99-108`
- **Trigger -> result:** A service calls `persephone.getCapability("text.open")`, or any board capability with an `open`
  method -> it rejects with "Capability provider response was malformed". One `open` method hides the provider's `call`
  methods too.
- **Why it happens:** `isCapabilityProvider` accepts only the kinds `call` and `channel`. The guide documents `open` for
  a board service (`capabilities/client-and-wire.md:40-52`), and the router has a branch for that caller
  (`capability-router.ts:324`, last focused window).
- **Fix:** Accept `open`. Better, check against one exported list of method kinds in `capability-contract.ts`.

### PLAT-B7: One unreadable entry makes `persephone.listFolder()` fail for the whole folder
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/main/board-host/rpc/files.ts:108-122` (scan) and `:143-148` (page)
- **Trigger -> result:** A board with full file access lists `C:\` -> `permission-denied`, no entries. A folder where a
  file is deleted during the scan -> `io-error`, no entries.
- **Why it happens:** Every child is resolved with `realpath`, and any failure throws out of the scan. Checked on this
  machine: 7 entries of `C:\` fail with `EPERM`. A child that vanished fails at `lstat`.
- **Fix:** Skip a child that cannot be resolved or no longer exists. Keep the error for the requested folder itself.

### PLAT-B8: Two calls at first use start two terminal hosts, and the first caller waits 10 s and fails
- **Severity:** Medium   - **Status:** CONFIRMED in code; not run live
- **Where:** `src/main/terminal-service.ts:155-187`; the same assumption in `src/main/module-service/process.ts:127`
- **Trigger -> result:** Two boards, or one board with `Promise.all([cap.shells(), cap.open(...)])`, use the terminal
  before its host process has spawned -> the second call forks another host. The first host's `ready` is ignored because
  the generation changed, so the first call ends with "Terminal host did not become ready".
- **Why it happens:** `ensureHost` reads `process.pid === undefined` as "not running". `electron.d.ts:16584-16586` says
  the pid is undefined until the process has spawned. In `ModuleServiceProcess.stop` the same test means "already
  exited", so a service stopped right after its fork is never killed (that second part is PLAUSIBLE: it needs an entry
  that ignores `shutdown`).
- **Fix:** Reuse `this.process` whenever it is set; the `exit` handler already clears it. Track "exited" with a flag,
  not the pid.

### PLAT-B9: A disk error during a board download is an uncaught exception in main
- **Severity:** Medium   - **Status:** CONFIRMED (Node behavior checked with a one-liner)
- **Where:** `src/main/board-download-service.ts:43`
- **Trigger -> result:** The scratch file cannot be opened or the disk is full -> besides the handled rejection,
  Electron shows its "JavaScript error occurred in the main process" dialog.
- **Why it happens:** The write stream has no `error` listener. The write callback gets the error and the stream also
  emits it. Main has no `uncaughtException` handler.
- **Fix:** Use `stream/promises` `pipeline` with a hashing transform, or add an `error` listener that rejects.

### PLAT-B10: Accepting a permission change drops the board's remembered files and folders
- **Severity:** Medium   - **Status:** PLAUSIBLE: the loss is certain, but I found nothing that says whether it is
  intended
- **Where:** `src/main/board-trust-service.ts:161-163`
- **Trigger -> result:** A board update asks for one more permission and the user accepts -> every folder and file
  remembered through `rememberFolder` / `rememberFile` is gone, with no message.
- **Why it happens:** `setTrust` replaces the stored grant with `{ root, permissions, uses }`; `folderGrants` and
  `fileGrants` live on the replaced record.
- **Fix:** Carry both lists over when the root was already trusted. If the reset is intended, say so in the dialog and
  the guide.

### PLAT-B11: Boards trusted long ago show a permission change that does not exist
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/board-trust-snapshot-builder.ts:70-74`, `src/main/board-trust-store.ts:71-80`, `BoardGrant.same`
- **Trigger -> result:** A stored grant from before the `themes` or `computerAudio` flag -> Board Info shows "pending
  permission change" with nothing changed, and its Review button does nothing (`request-board-trust.ts:53-55` returns
  early).
- **Why it happens:** The migration appends the new flag at the end of the object. `same` compares `JSON.stringify`
  output, so the different key order counts as a difference.
- **Fix:** Rebuild the flags in the normal order when loading, or compare flag by flag in `BoardGrant.same`.

### PLAT-B12: A second full-quality consumer is refused while the microphone restarts (US-2437, uncommitted)
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/audio/CaptureSourcePool.ts:118-122`
- **Trigger -> result:** An audio device is plugged in, the shared default microphone restarts, and a second `quality:
  "full"` consumer attaches during the restart -> it is closed with "Microphone disconnected".
- **Why it happens:** `attach` waits for `starting` (the first start), not `restarting`. During a restart
  `source.stream` is still the old, stopped stream, so the new `readyState` check fails.
- **Fix:** Await `source.restarting` before the check.

### PLAT-B13: The microphone can stay on after its last consumer left during a restart (US-2437, uncommitted)
- **Severity:** Low   - **Status:** PLAUSIBLE: rests on `resume()` rejecting on a closed `AudioContext`, as the spec
  says
- **Where:** `src/renderer/audio/StereoPcmCapture.ts:74-83, 107-117`; `CaptureSourcePool.ts:281-305, 338-344`
- **Trigger -> result:** The last full-quality consumer closes between `createCapture` and `startCapture` of a restart,
  while another capture keeps the audio window open -> the new stream's tracks are never stopped, and the OS microphone
  indicator stays on.
- **Why it happens:** `releaseSource` stops the new capture (it has no stream yet) and closes the shared clock.
  `start()` then stores the stream and throws at `context.resume()`. The `stop()` in the error path returns early
  because `stopped` is already set.
- **Fix:** In `start()`, check `stopped` first, and stop the stream's tracks in a `catch`.

### PLAT-B14: `requestRenderer` ignores its timeout and signal until the window is ready
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/renderer-rpc.ts:108-110`; `src/main/open-windows.ts:171-173`
- **Trigger -> result:** A request is sent to a window that is closed before it finished starting -> the promise never
  settles, also when the caller aborts. This is part of PLAT-B2.
- **Why it happens:** `whenReady` is resolved only by `markRendererReady`. The timer and the abort listener start after
  it.
- **Fix:** `await abortable(whenReady, signal)`, include the wait in the timeout, and settle it when the window closes.

### PLAT-B15: A window reload aborts a resumable channel as "cancelled", not "detached"
- **Severity:** Low   - **Status:** PLAUSIBLE: which event reaches main first, the closed port or `did-navigate`, is not
  established
- **Where:** `src/main/capability-router.ts:159-161` and `:405`; `src/main/module-service/channel-broker.ts:148-157`
- **Trigger -> result:** Language reload with a session of a resumable board provider (such as an SSH terminal) -> if
  `did-navigate` wins, the provider sees a normal close and ends the session. `doc/architecture/capabilities.md:244`
  promises it is kept.
- **Why it happens:** Both owner watches use the default events, including `did-navigate`, and abort with a plain
  `cancelled`. Only `BoardBridgeConnection.dispose` aborts with `detachedError()`, and it does not run on a reload
  (PLAT-B3). The platform terminal is mostly protected, because its host sees the closed port first and ignores the late
  close.
- **Fix:** Fix PLAT-B3 first: the connection then detaches before the router's watch runs. Give a board page no owner
  watch in the router, since its connection already owns that lifetime.

### PLAT-B16: The end of a shell's output can be lost when it exits under backpressure
- **Severity:** Low   - **Status:** PLAUSIBLE: node-pty reporting the exit while paused was not tested
- **Where:** `src/terminal-host/session.ts:181-188`, `src/terminal-host/session-output.ts:103-105`
- **Trigger -> result:** A command prints a lot and exits while the board is slow -> up to 1 MiB of pending output and
  the `exit` message are dropped.
- **Why it happens:** `reportExit` awaits `pump.flush()`, but `flush()` returns at once when another flush is waiting
  for the channel. `end()` then closes the channel.
- **Fix:** Keep the running flush as a promise and return it from `flush()`.

### PLAT-B17: `storage.get()` breaks on names every object has
- **Severity:** Low   - **Status:** CONFIRMED (checked with a one-liner)
- **Where:** `src/main/board-storage.ts:281-282`
- **Trigger -> result:** `storage.get("toString")` rejects with a `SyntaxError`; `storage.get("__proto__")` returns `{}`
  for a missing key.
- **Why it happens:** The store is a plain object read with `state[key]`, so inherited members are found.
- **Fix:** Check `Object.hasOwn` first, as `deleteBoardStorageValue` does.

### PLAT-B18: Deleting `ui.log` can stop a board's logging until restart
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/main/board-log.ts:72-81`
- **Trigger -> result:** The log is near 256 KiB and someone deletes the file -> every later append fails silently.
- **Why it happens:** The size is cached. Once it passes the limit, the trim reads the missing file, throws, and never
  resets the size.
- **Fix:** Treat `ENOENT` in the trim as an empty file and reset the cached size on any failure.

### PLAT-B19: The first watch on a board provider is subscribed twice
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/module-service.ts:180` and `:402-421` (replay), `:444-478` (first subscribe)
- **Trigger -> result:** A page watches a provider before the service is running -> `watchSubscribe` is sent twice; the
  host tears the first watch down and registers it again, and `onAcknowledged` fires twice. For a remote provider that
  is two connections.
- **Why it happens:** `subscribeProvider` stores the intent and sends a request that waits for the lease. When the lease
  attaches, `replayWatchIntents` sends every stored intent, and then the waiting request goes out as well.
- **Fix:** Without a live lease, only store the intent and call `acquire()`, as `subscribeProviderStatus` nearly does.

## Refactorings

### PLAT-1: One owner for the end of a service process
- **Priority:** P1   - **Effort:** M
- **Where:** `src/main/module-service-supervisor.ts:467-492` (`forceKillAllSync`), `:654-687` (`handleUnexpectedExit`),
  `:689-731` (`stopRecord`); start and failure bookkeeping in `:596-641`
- **Problem:** Three hand-kept lists end the same process: settle board settings, remove the subscription, revoke MCP
  endpoints, close channels, reject requests, settle storage, fail leases, clear `pid` and `startedAt`. The order
  differs between them, and nothing says which differences matter. A new per-process resource must be added in three
  places. This is what guardrail 11 forbids for boards; services never got the same treatment. `ServiceRecord` is a bag
  of 22 mutable fields written by four modules.
- **Refactor:** `ModuleServiceProcess` owns a scope (reuse `BoardScope`, renamed `ResourceScope`, or `DisposableStore`).
  Each adapter registers its cleanup when it first uses the process. `endProcess(reason)` derives the wire code and
  lease reason from `STOP_REASON_CODE` and `STOP_REASON_LEASE_REASON` and disposes the scope. The three methods keep
  only what differs: wait for a graceful stop, restart by budget, or kill now.
- **Payoff:** A new service resource is one registration. The class drops by about 80 lines.
- **Risk / contracts:** Boards see the codes `untrusted`, `service-exited` and `quit`. `forceKillAllSync` must stay
  synchronous and kill first. Channels must still close before `record.current` is cleared when the process is alive.

### PLAT-2: Write the router's invocation guard once
- **Priority:** P1   - **Effort:** M
- **Where:** `src/main/capability-router.ts:242-302` (`invoke`), `:304-385` (`invokeOpen`), `:387-425`
  (`invokeChannel`), `:128-173`
- **Problem:** Each of the three paths builds its own cycle and depth check, handler slot count, deadline timer, abort
  linking, owner watch, recheck on registry change and `finally` cleanup. They differ quietly: only `open` honors
  `deadlineMs`, and `channel` has no slot count. Four guards (`:265`, `:297`, `:404`, `:412`) test `context.signal !==
  controller.signal`, which cannot be true, because `createInvocationContext` always returns `signal:
  controller.signal`. Line `:167` is `"provider" in bound.caller ? undefined : undefined`. A reader has to prove these
  are dead.
- **Refactor:** `src/main/capability-invocation.ts` with `class CapabilityInvocation`: created from the bound capability
  and context, it owns the one `AbortController`, deadline, slot, owner watch and recheck, and has `race(promise)` and
  `dispose()`. The router keeps resolution, authorization and three short dispatch methods. Delete the dead guards.
- **Payoff:** A change to cancellation or limits is made once. PLAT-B15 becomes one line with one owner.
- **Risk / contracts:** Error codes and the order of checks reach boards and agents. Keep both rechecks before dispatch.
  Keep the platform-to-platform exemption from payload size and slots in `open`.

### PLAT-3: Remove the hops that only forward
- **Priority:** P2   - **Effort:** M
- **Where:** `src/main/audio-backend.ts`, `terminal-backend.ts`, `capability-backend-registry.ts`,
  `board-service-backend.ts`, `module-service-supervisor.ts:316-320`, `module-service/capability-client-adapter.ts`
- **Problem:** `TerminalBackend` forwards two calls unchanged. `AudioBackend` turns an object into positional arguments.
  `CapabilityBackendRegistry` is a map of three entries. `ServiceCapabilityClientAdapter` has two unrelated jobs in
  opposite directions: calls into a service (`call`, `handleResult`) and calls from a service (`handleClient`). The
  first is found only by following `supervisor.callCapability`. It also correlates replies by hand and counts slots in
  `record.pendingRequestSlots`.
- **Refactor:** `AudioService` and `TerminalService` implement `CapabilityBackend`; delete both wrappers.
  `capabilityRouter.start()` takes the three backends and the service-owner tracker; delete the registry. Split the
  adapter into `service-capability-calls.ts` (outgoing, on `PendingRequests`) and `service-capability-client.ts`
  (incoming).
- **Payoff:** Three files fewer, and the outgoing call has a file with its name.
- **Risk / contracts:** `audio-service.ts` imports from the router today, so the router must receive the services at
  start and not import them, or a cycle appears. `MAX_OUTSTANDING_REQUESTS_PER_SERVICE` must keep counting starts, calls
  and storage together.

### PLAT-4: Give a capture source a class and a profile (US-2437, uncommitted)
- **Priority:** P1, before US-2437 is closed   - **Effort:** M
- **Where:** `src/renderer/audio/CaptureSourcePool.ts` (379 lines)
- **Problem:** The new option is tested as `quality === "full"` or `!== "full"` in 15 places, next to older tests of
  `processing === "raw"` and `source === "computer"`, plus three `instanceof` checks. Each lifecycle step re-derives
  what kind of source it has. That is how the copies drift: `restartSource` (`:295`) already forgets the raw case that
  `acquireSource` (`:262`) handles. `SharedSource` is a struct that most methods change, and its start, restart and
  release states are separate flags, which is the cause of PLAT-B4, PLAT-B12 and PLAT-B13.
- **Refactor:** `resolveCaptureProfile(options)` returns one object: `key`, `constraints`, `format` (sample rate,
  channels), `followsSettings`, `followsDefaultDevice`, `gate`, `createCapture()`, `onTrackEnded`. `class CaptureSource`
  owns `retain` / `release` counting, start, restart and stop for one profile. The pool keeps the map, device events and
  settings. `PcmAudioCapture` and `StereoPcmCapture` implement one small interface (`start`, `flush`, `stop`).
- **Payoff:** A third quality is one profile. The three audio bugs above are fixed in one place.
- **Risk / contracts:** Speech capture must stay byte-identical. Keep one shared 48 kHz clock for all full sources.

### PLAT-5: One facade for board host lifecycle
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/board-bridge.ts`, `src/main/board-host/BoardHostService.ts`, `src/ipc/main/board-handlers.ts`
- **Problem:** `disposeBoardPort` passes through four functions with the same name. Seven of the eleven
  `BoardHostService` methods only forward, and `board-bridge.ts` forwards again to `BoardBridgeConnections`,
  `BoardJobRetention` or `BoardOwnerLifetime`.
- **Refactor:** Move the wiring and `createBoardPort` from `board-bridge.ts` into `BoardHostService`, which then holds
  the connections, retention and handlers. Delete `board-bridge.ts`. `page-move.ts` and `main-services.ts` import the
  service.
- **Payoff:** One file answers "what happens when a board frame opens, reloads or closes", and PLAT-B3 has an obvious
  home.
- **Risk / contracts:** `main-services.ts` start and dispose order. The IPC names do not change.

### PLAT-6: Make the renderer's provider lease a class with its real name
- **Priority:** P2   - **Effort:** M
- **Where:** `src/renderer/api/module-service.ts` (584 lines)
- **Problem:** The 2026-11 review proposed this (its PLAT-9). It has not landed. The file is still about 20 free
  functions over a mutable struct, called `moduleService`, while the general service API goes through main. The
  "subscribe; if the intent vanished, unsubscribe; else mark acknowledged" code is written four times (`:402-442`,
  `:462-482`, `:515-528`). Correlation is hand-written, although `PendingRequests` now covers it.
- **Refactor:** `BoardProviderLease` in `board-provider-lease.ts`, one instance per board, on `PendingRequests`. A small
  `ProviderSubscriptions` holds watch and status intents and is the only sender of subscribe messages (this fixes
  PLAT-B19).
- **Payoff:** The name tells a new agent what it is, and one subscription rule replaces four copies.
- **Risk / contracts:** Content reads stay outside the request limit. A status subscription must not start a service.

### PLAT-7: One contract for audio capture options (US-2437, uncommitted)
- **Priority:** P2   - **Effort:** S
- **Where:** `src/main/audio-service.ts:301-329`, `src/renderer/audio/CaptureSourcePool.ts:14-21`,
  `src/shared/platform-capabilities.ts:38-39`
- **Problem:** The option type is written three times, and US-2437 had to change all three. The rules are 13 one-line
  `if`s inside the service that also owns the audio window.
- **Refactor:** `src/shared/audio-capture-options.ts` with the type, the type text used in help, and
  `parseAudioCaptureOptions(raw)` returning `speech` or `full` options as a union. `AudioService` calls it.
- **Payoff:** Invalid combinations cannot be expressed after parsing, and the next option is one edit.
- **Risk / contracts:** Keep the exact error messages; boards and tests read them.

### PLAT-8: Split the trust snapshot handling out of the supervisor
- **Priority:** P2   - **Effort:** M
- **Where:** `src/main/module-service-supervisor.ts:110-226`
- **Problem:** One 117-line method creates records, applies grant changes, drops removed services, reacts to lost trust
  and rechecks every channel grant. It awaits in the middle of the first loop. The file is the largest in this area (784
  lines).
- **Refactor:** `ServiceTrustDirectory.apply` already returns the previous and current entries. Let it return explicit
  changes (`added`, `removed`, `untrusted`, `serviceLost`, `entryChanged`, `scriptingLost`), and let the supervisor act
  on each. Move the channel grant recheck into `ServiceChannelBroker.recheckGrants(directory)`.
- **Payoff:** Each trust reaction can be read alone. Do it after PLAT-1.
- **Risk / contracts:** Revoke endpoints before stopping. Stopping must stay awaited by the trust publish.

### PLAT-9: Name the capability files and types for what they are
- **Priority:** P2   - **Effort:** S
- **Where:** `src/ipc/capability-bus-channels.ts`, `src/shared/capability-client.ts`, `src/main/capability-client.ts`,
  `src/shared/board/board-manifest-schema.ts`, `src/main/capability-registry.ts`
- **Problem:** `capability-bus-channels.ts` defines no channel, and the bus is gone. Three files are called "capability
  client": a proxy builder, main's per-owner client and the renderer client. `BoardCapabilityDeclaration` is declared
  twice with the same fields (`capability-contract.ts` and `board-manifest-schema.ts`), and `CapabilityRegistration`
  twice with different fields.
- **Refactor:** Rename the first to `capability-wire.ts` and the second to `capability-proxy.ts`. The manifest schema
  imports the contract type. Rename the IPC `CapabilityRegistration` to `OpenHandlerRegistration`.
- **Payoff:** Search results stop pointing to the wrong side.
- **Risk / contracts:** Source only.

### PLAT-10: One helper to open a host service channel in the renderer
- **Priority:** P3   - **Effort:** S
- **Where:** `api/speech/SpeechSessionClient.ts:39-58`, `api/speech/SpeechTranscriptionProvider.ts:26-30`,
  `api/translation/TextTranslationProvider.ts:150-161`, `api/capabilities/CapabilitiesClient.ts:108-115`
- **Problem:** Connect, claim the port, check that the caller is still interested, wrap the port: written four times,
  with three different timeout errors and only one that passes a signal. Speech and translation also each have a
  "describe" request.
- **Refactor:** `openHostServiceChannel(request, { signal, timeoutError })` beside `service-channel-ports.ts`, and
  `describeProvider(...)` on top of it.
- **Payoff:** A fifth consumer cannot forget the port cleanup.
- **Risk / contracts:** Keep each caller's message text.

### PLAT-11: Put the call path into the architecture doc
- **Priority:** P2   - **Effort:** S
- **Where:** `doc/architecture/capabilities.md`
- **Problem:** The page describes behavior well but not where the code is. This review needed a full read to build the
  table above.
- **Refactor:** Add the hop table for one `call`, the extra files for `channel` and `open`, and "to add a main-owned
  provider, touch these files". Do it after PLAT-3 and PLAT-5.
- **Payoff:** The most common first question about this area is answered on one page.
- **Risk / contracts:** None.

## Small items

- `board-host/rpc/errors.ts:15-22`: the `ENOENT` -> `not-found` branch is unreachable, because any string code returns
  earlier. A missing file therefore reaches the board as `ENOENT`, while `trashFile` and `listFolder` say `not-found`.
- `board-shim/execute-api.ts:17`: the job id is a per-frame counter plus `Date.now()`, but `command-runner.ts` keys all
  jobs of all boards by it. Two boards starting their first job in the same millisecond collide. Use
  `crypto.randomUUID()`.
- `ipc/main/capability-handlers.ts`: the same "Permission denied" lambda is written five times. One constant is enough.
- `ipc/module-service-channels.ts:34-40`: `ServiceChannelWireMessage` and `ServiceChannelMainMessage` are unused
  leftovers of the old channel protocol. `ModuleServicePortTransferMetadata` and `BoardDialogXhrResult` are also unused.
- `module-service/trust-directory.ts:38,91`: `entryByKey` and `providerKeyForRoot` have no callers.
  `TreeProviderDispatch.has` too.
- `terminal-service.ts`: the `session-detached` and `session-closed` branches of `onHostMessage` are identical; `shells`
  and `sessions` repeat the same request code.
- `CaptureSourcePool.attach` reports every failure as `permission-denied`, also a missing device (US-2437 keeps this).
- `audio-worklet-loader.ts` caches by context only. A second worklet source on the same context would silently not load.
  Key it by context and source (US-2437, uncommitted).
- `StereoPcmCapture.ts` sits beside the pool while its twin `PcmAudioCapture.ts` is in `dsp/`; `PcmAudioCapture` now has
  a double blank line where the loader was (US-2437, uncommitted).
- Closing a capture drops the last partial chunk, up to 200 ms. For a recorder, document it or flush first (US-2437,
  uncommitted).
- `capability-registry.ts`: `snapshot()` and `board()` rebuild arrays and hash every board root on each call, and one
  invocation calls them several times. Compute them once in `replace()`.
- `board-host/rpc/context.ts:16-21`: `ownerWindow` falls back to any window, so a dialog of a dying host can appear
  elsewhere.
- `board-protocol-service.ts` still branches on the legacy permission kind; US-1609 (scheduled 2027-01-03) removes it.
- `doc/architecture/key-files.md:929` names `src/ipc/main/dialog-handlers.ts`, which does not exist. Lines 66 and 74 are
  the same row.
