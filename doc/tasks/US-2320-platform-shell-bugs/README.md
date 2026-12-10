# US-2320: Platform shell bugs (BUG-8, BUG-10, BUG-15, BUG-19)

**Epic:** [EPIC-233](../../epics/EPIC-233.md) (roadmap item 0.2). **Source:** [refactoring-review-2026-12.md](../../reviews/refactoring-review-2026-12.md) §2.2;
[07-platform-shell.md](../../reviews/refactoring-2026-12/07-platform-shell.md) (PLT-2, PLT-3, PLT-4, "Bugs found in passing");
[03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md) ("Bugs found in passing").

## Goal

Fix four small platform-shell bugs with the smallest local change each: the launcher pipe can send a file or diff to a
window that is still loading, the tray IPC answers `false` on Windows, English platform reasons appear inside translated
messages, and a terminal-host error message is never handled. No structural refactor is part of this task.

**`window.persephone` is not touched.** No board bridge change, so no `BOARD_BRIDGE_VERSION` bump. The only IPC change
(BUG-10) changes the value returned by the existing `getTrayAvailability` endpoint; its contract type
(`src/ipc/contracts/window.ts`) is unchanged.

## Background

All four bugs were confirmed from the code on branch `upcoming-v5.0.25` (line numbers are current; search by symbol if
they drift).

### BUG-8: pipe path sends to a window that may still be loading (REAL)

- `src/main/pipe-server.ts:48-52`:
  ```ts
  function dispatchInputs(inputs: ReturnType<typeof parseLaunchArguments>): void {
      if (inputs.length === 0) return;
      if (inputs.some((input) => input.kind !== "board")) openWindows.bringToFront();
      inputs.forEach((input) => openWindows.handleLaunchInput(input));
  }
  ```
  Reached from `OPEN` (`:29`) and `DIFF` (`:43`).
- `bringToFront()` (`src/main/open-windows.ts:511-515`) calls `ensureNormalWindow()`, which creates a window when only a
  board window exists (`:183-188`, `createWindow` at `:133`). The new window's `whenReady` promise is resolved only when the
  renderer calls `markRendererReady` (`:97-102`).
- `handleLaunchInput` then runs `handleOpenFile` / `handleOpenDiff` (`:371-381`), which call `mainWin.send("eOpenFile" | "eOpenDiff", ...)`
  immediately. `sendRendererEvent` does not buffer (`src/ipc/main/renderer-event-sender.ts:5-11`), so the event goes to a
  renderer with no listener yet and the file or diff is lost.
- The second-instance path already has the fix (`handleSecondInstance`, `open-windows.ts:222-228`): board inputs go
  through `handleLaunchInput`, normal inputs through `dispatchNormalInputs` (`:406-413`), which does
  `ensureNormalWindow()`, `await data.whenReady`, then `handleLaunchInput` for each normal input. Startup also uses
  `dispatchNormalInputs` (`src/main/main-services.ts:338`).
- The same helper also covers a normal window that exists but is still loading (for example right after app start), not
  only the "only a board window is open" case. `whenReady` is already resolved for a loaded window, so awaiting it costs
  nothing there.
- US-2317 changed the pipe `BOARD` branch (`pipe-server.ts:30-33`): it calls `openWindows.openBoardWindowFromRequest(root)` and
  logs a refusal. That branch does not go through `dispatchInputs`; it stays exactly as is.
- Ordering: every pipe message awaits the same `whenReady` promise, so the continuations run in arrival order.

### BUG-10: `getTrayAvailability` returns `false` on Windows (REAL)

- `src/ipc/main/window-handlers.ts:17`: `getTrayAvailability: async () => openWindows.getTrayAvailabilitySnapshot()`.
- `src/main/open-windows.ts:75-76`: `getTrayAvailabilitySnapshot` returns `this.trayAvailability?.snapshot() ?? { false, false }`.
- `src/main/tray-setup.ts:12`: the object is a `TrayAvailabilityLinux` on every platform. Its `snapshot()`
  (`src/main/tray-availability-linux.ts:19-22`) is `trayCreated && hostRegistered`; `hostRegistered` is set only by
  `probe()`, which returns early with `false` when `!isLinux` (`:38-41`), and `tray-setup.ts:36` runs `refresh()` only on
  Linux. So on Windows the IPC answer is always `{ trayAvailable: false, closeToTrayAvailable: false }`, while the Windows
  tray exists (`tray-setup.ts:18`) and the feature table says `desktop.tray` and `desktop.closeToTray` are `win32: true`
  (`src/shared/platform-features.ts:35-36`).
- Consumers (all of them, found by searching `getTrayAvailability`, `getTrayAvailabilitySnapshot`, `closeToTrayAvailable`,
  `trayAvailable`; docs and scripts mention neither):
  1. `src/renderer/editors/settings/sections/WindowBehaviorSection.ts:39-49`: passes `snapshot.closeToTrayAvailable` through
     `getPlatformFeature("desktop.closeToTray", { ... })`. That function honors runtime data only on Linux
     (`platform-features.ts:62-63`), so the Windows answer comes right from the table. The catch branch (`:46-49`) uses the
     table alone.
  2. `src/main/open-windows.ts:353-356` (`setCanQuit`): same pass-through, then `isLinux && !trayAvailable`.
  No other reader exists (`trayAvailable` has no consumer at all).
- Today nothing visibly breaks, because both consumers re-apply `getPlatformFeature`. The IPC answer is wrong for any
  consumer that reads it at face value.
- Linux behavior must stay: tray available only when the tray was created and the StatusNotifier host is registered.
  macOS: table says `false`, no tray is expected; unchanged.

### BUG-15: English platform reason inside translated messages (REAL)

- `src/renderer/editors/settings/sections/MicrophoneAudioSection.ts:48-51`: `getPlatformFeature("audio.computerCancellation")`,
  then `t("settings.microphoneCancellationUnavailable", { reason })` where `reason = cancellation.reason`.
- `src/renderer/editors/monaco/contributions/transcript/TranscriptToolbarContributionView.ts:35-38`:
  `t("transcript.unavailableMode", { label, reason: computerCapture.reason })`.
- `reason` is an English literal built in `src/shared/platform-features.ts:51-54` (`Not available on ${name}.`) plus one
  special case at `:65-67` (computer-audio cancellation on Linux: "Computer-audio cancellation is unavailable on Linux
  because its echo tuning has not been verified."). With a non-English language pack the sentence is mixed-language.
- Catalog entries (`src/shared/i18n/en/settings.ts:7`, `transcript.ts:9`):
  `microphoneCancellationUnavailable: "Computer-audio cancellation unavailable: {reason}"` and
  `unavailableMode: "{label} ({reason})"`. Both are translated in all built-in packs with `{reason}` placeholders; their
  English text does not need to change.
- Standard: `doc/standards/localization.md` (one `<area>.<name>` flat key per message, `{name}` placeholders, `note` for
  translators; agent-facing and MCP text stays English, with `englishMessage(key)` as the English value of a shared key).
- Other `.reason` / `"reason" in` users of the feature table, checked one by one:

  | Site | Surface | Decision |
  |------|---------|----------|
  | `MicrophoneAudioSection.ts:50` | translated `t()` message, settings UI | fix |
  | `TranscriptToolbarContributionView.ts:38` | translated `t()` message, menu label | fix |
  | `src/renderer/audio/CaptureSourcePool.ts:207` | thrown `Error`; reached only when `audio.computerCapture` is unavailable, which the Transcript menu (disabled) and `TranscriptController.ts:47` already prevent; runtime error text, not UI copy | leave |
  | `src/renderer/editors/board/board-shortcut.ts:32` | thrown `Error`; the UI entries are hidden when unavailable (`BoardEditorModel.ts:350`, `BoardsSecondaryView.ts:417`, `EditorsTreeView.ts:300`), so only script/MCP callers see it | leave |
  | `src/renderer/api/settings-schema.ts:10-16`, `settings-catalog.ts:7-10` | `comment` text for the settings file and the English settings catalog read by agents | leave (English by design) |
  | `src/renderer/scripting/ai-vision/namespaces/{clipboard,shell,boards}.ts` | ai-vision help | leave (agent English) |
  | `src/shared/platform-capabilities.ts`, `src/main/mcp/manifest.ts`, `src/main/audio-service.ts:359,363`, `src/ipc/main/clipboard-handlers.ts:34`, `src/main/test-mode/*` | MCP, main errors, test mode | leave |
  | `microphoneReferenceUnavailable`, `microphoneUnfiltered`, `microphoneFailed` (`MicrophoneAudioSection.ts:136-139`) | translated messages with a `{reason}` from audio pipeline status events (`LoopbackReference.ts:185`, `DtlnAudioPipeline.ts:88`) | not platform-feature reasons (the reference is acquired only when cancellation is available, `MicrophoneCapture.ts:101`); runtime error text, out of scope |

  So exactly two UI sites have the bug.

### BUG-19: terminal host `host-error` is never handled (REAL but unreachable today; low impact)

- Producer: `src/terminal-host/index.ts:48` and `:59` post
  `{ type: "host-error", generation, error: { code: "invalid-message", message: "Terminal channel port was not transferred." } }`
  when `open-session` / `attach-session` arrives without a transferred port.
- Type: `src/terminal-host/terminal-messages.ts:22` declares `host-error` with `generation` and `error` only: no `channelId`.
- Consumer: `TerminalService.onHostMessage` (`src/main/terminal-service.ts:231-255`) has branches for `ready`, `shells-response`,
  `sessions-response`, `session-detached`, `session-closed`; `host-error` falls through and is dropped. A search for
  `host-error` finds only the two posts and the type.
- It can reach main: the generation check passes for the current host, so the message arrives and is silently ignored.
- Left behind: `openChannel` (`terminal-service.ts:108-139`) has already put the record in `channels` (`:125`), delivered the
  consumer port (`:134`) and posted the request with `port2` transferred (`:139`, then `record.ports = []`). The host
  drops the request, so no session exists and no `session-closed` ever arrives. The record, its abort listener
  (`:124`) and owner listener (`:118-123`) stay until the request aborts, the owner goes away or the host exits; the
  consumer gets no close notice (`record.listeners` are never called) and counts against the per-board and per-service
  channel limits.
- Reachability: main always transfers `channelPorts.port2` for both requests (`:139`), so the missing-port branch is a
  defensive guard that does not fire today. The bug is that the guard's report is dropped, not that anything triggers it.
- Existing cleanup path for "this channel failed": `TerminalService.close(record, code, message)` (`:257-262`). It is used
  for `Terminal channel setup failed.` (`:142`), host exit (`:218`) and permission loss (`:67`). It posts `close-session` to the
  host (harmless: the host answers `session-closed` for an unknown channel, `index.ts:81`, which is a no-op because
  `finish` ignores closed records), closes remaining ports and calls `finish`, which wakes the `onClose` listeners.
- The only thing missing is the channel id: the host knows it (`request.channelId`) but does not send it.

## Implementation Plan

### 1. BUG-8: one launch-input ordering, used by the pipe and the second-instance path

Guardrail 9 (extract on the second copy): the ordering already lives in `handleSecondInstance`; extract it once instead of copying it into `pipe-server.ts`. The wait logic stays in the existing `dispatchNormalInputs`.

- [x] `src/main/open-windows.ts`: add `dispatchLaunchInputs(inputs: LaunchInput[]): void` holding exactly the ordering of `handleSecondInstance` (bring to front when any input is not a board; board inputs through `handleLaunchInput`; normal inputs awaited through `dispatchNormalInputs`, with a logged `.catch`). Change `handleSecondInstance` to use it with the same behaviour as today.

  Before (`handleSecondInstance`, `:222-228`):
  ```ts
  handleSecondInstance = (commandLine: string[], workingDirectory: string): void => {
      const inputs = parseLaunchInputs(commandLine, workingDirectory);
      if (inputs.length === 0 || inputs.some((input) => input.kind !== "board")) this.bringToFront();
      inputs.filter((input) => input.kind === "board").forEach((input) => this.handleLaunchInput(input));
      // A launch that arrives while the window is still loading waits for its renderer, or the file is lost.
      void this.dispatchNormalInputs(inputs);
  };
  ```
  After:
  ```ts
  handleSecondInstance = (commandLine: string[], workingDirectory: string): void => {
      const inputs = parseLaunchInputs(commandLine, workingDirectory);
      if (inputs.length === 0) this.bringToFront();
      this.dispatchLaunchInputs(inputs);
  };

  /** Open launch inputs from a second instance or the launcher pipe: boards at once, the rest once the window's renderer is ready. */
  dispatchLaunchInputs = (inputs: LaunchInput[]): void => {
      if (inputs.some((input) => input.kind !== "board")) this.bringToFront();
      inputs.filter((input) => input.kind === "board").forEach((input) => this.handleLaunchInput(input));
      // A launch that arrives while the window is still loading waits for its renderer, or the file is lost.
      void this.dispatchNormalInputs(inputs).catch((error: unknown) => console.warn("Launch input failed: " + errMessage(error)));
  };
  ```
  Add `import { errMessage } from "../shared/utils";` to `open-windows.ts` if absent. `dispatchNormalInputs` ignores board inputs, so passing the full list is correct. An empty list still reveals the window in `handleSecondInstance` as before.
- [x] `src/main/pipe-server.ts`, `dispatchInputs` (`:48-52`): delegate.

  Before:
  ```ts
  function dispatchInputs(inputs: ReturnType<typeof parseLaunchArguments>): void {
      if (inputs.length === 0) return;
      if (inputs.some((input) => input.kind !== "board")) openWindows.bringToFront();
      inputs.forEach((input) => openWindows.handleLaunchInput(input));
  }
  ```
  After:
  ```ts
  function dispatchInputs(inputs: ReturnType<typeof parseLaunchArguments>): void {
      if (inputs.length) openWindows.dispatchLaunchInputs(inputs);
  }
  ```
  `handleMessage`, `handleConnection`, the `SHOW` branch, the pipe line protocol and the US-2317 `BOARD` branch (`openBoardWindowFromRequest`) are not touched.
- [x] `src/main/main-services.ts:338` (startup) is left alone.

### 2. BUG-10: the IPC answers with the resolved availability

- [x] `src/main/open-windows.ts`, `getTrayAvailabilitySnapshot` (`:75-76`): run the raw Linux probe snapshot through the
  feature table, so the IPC returns the same answer on every platform. On Windows the table says `true`; on Linux the table
  says `false` and the probe value wins (`getPlatformFeature`'s runtime override); elsewhere `false`.

  Before:
  ```ts
  getTrayAvailabilitySnapshot = (): TrayAvailabilitySnapshot =>
      this.trayAvailability?.snapshot() ?? { trayAvailable: false, closeToTrayAvailable: false };
  ```
  After:
  ```ts
  /** The resolved answer: the feature table on every platform, plus the live probe on Linux. */
  getTrayAvailabilitySnapshot = (): TrayAvailabilitySnapshot => {
      const probe = this.trayAvailability?.snapshot() ?? { trayAvailable: false, closeToTrayAvailable: false };
      return {
          trayAvailable: getPlatformFeature("desktop.tray", { "desktop.tray": probe.trayAvailable }).available,
          closeToTrayAvailable: getPlatformFeature("desktop.closeToTray", { "desktop.closeToTray": probe.closeToTrayAvailable }).available,
      };
  };
  ```
  `getPlatformFeature` is already imported in this file.
- [x] `src/main/open-windows.ts`, `setCanQuit` (`:353-356`): read the resolved answer instead of re-applying the table.
  Same values, one fewer re-derivation.

  Before:
  ```ts
  const trayAvailable = getPlatformFeature("desktop.closeToTray", {
      "desktop.closeToTray": this.getTrayAvailabilitySnapshot().closeToTrayAvailable,
  }).available;
  ```
  After:
  ```ts
  const trayAvailable = this.getTrayAvailabilitySnapshot().closeToTrayAvailable;
  ```
  Leave `isLinux && !trayAvailable` and `process.platform !== "darwin"` as they are (PLT-4 follow-up owns them).
- [x] `src/renderer/editors/settings/sections/WindowBehaviorSection.ts:39-49`: the IPC is now final, so hide the row from it
  directly. Keep the `catch` fallback to the static table. Remove the `getPlatformFeature` import only if it is no longer
  used (it still is, in the `catch`).

  Before:
  ```ts
  currentRow.hidden = !getPlatformFeature("desktop.closeToTray", {
      "desktop.closeToTray": snapshot.closeToTrayAvailable,
  }).available;
  ```
  After:
  ```ts
  currentRow.hidden = !snapshot.closeToTrayAvailable;
  ```
- [x] `src/ipc/main/window-handlers.ts`, `src/ipc/contracts/window.ts`, `src/main/tray-setup.ts`,
  `src/main/tray-availability-linux.ts`, `src/shared/platform-features.ts`: no change (see "No change").
- Expected values: Windows `{ true, true }`; Linux with a registered tray host `{ true, true }`, without one `{ false, false }`;
  macOS and unsupported `{ false, false}`. `setCanQuit` computes the same `effectiveCanQuit` as before on every platform.

### 3. BUG-15: translated platform reasons

Keep `reason` (English) exactly as it is for MCP, ai-vision, settings comments and thrown errors. Add a translatable
description beside it, so the two UI sites translate at the edge (the direction PLT-3 names: "reasons become message keys,
resolved with `t()` at the UI edge; MCP keeps the English text") without adding a second copy of the platform rule.

- [x] `src/shared/i18n/en/common.ts`: add one message (name it as the area's naming fits; shown here as `notAvailableOnPlatform`):
  ```ts
  notAvailableOnPlatform: { message: "Not available on {platform}.", note: "Why a feature is unavailable. {platform} is an operating system name such as Windows, Linux or macOS; keep it as is." },
  ```
- [x] `src/shared/i18n/en/settings.ts`: add one message:
  ```ts
  cancellationUnverifiedLinux: { message: "Computer-audio cancellation is unavailable on Linux because its echo tuning has not been verified.", note: "Platform reason shown after \"Computer-audio cancellation unavailable:\" when the app runs on Linux." },
  ```
- [x] `src/shared/platform-features.ts`: build `reason` from these catalog messages with `englishMessage` (from
  `src/shared/i18n/t.ts`; pack-independent, so module-level callers such as `settings-schema.ts` still get English), and
  expose the key and params so the renderer can translate the same text. The English output stays byte-identical
  (`"Not available on Linux."`, and the Linux cancellation sentence).

  Before:
  ```ts
  export type FeatureAvailability = { available: true } | { available: false; reason: string };
  ...
  return { available: false, reason: unavailableReason(currentPlatform) };
  ```
  After (shape; the implementer writes the exact union so `t()` params typecheck):
  ```ts
  export type PlatformReasonMessage =
      | { key: "common.notAvailableOnPlatform"; params: { platform: string } }
      | { key: "settings.cancellationUnverifiedLinux"; params?: undefined };
  export type FeatureAvailability =
      | { available: true }
      | { available: false; reason: string; reasonMessage: PlatformReasonMessage };

  /** The reason as UI copy in the active language; `reason` stays English for agents and logs. */
  export function translatedUnavailableReason(feature: { reasonMessage: PlatformReasonMessage }): string { ... t(key, params) ... }
  ```
  `reason` is `englishMessage(reasonMessage.key, reasonMessage.params)`. The platform name stays an untranslated
  proper noun in `params.platform` (Windows, Linux, macOS, or the raw platform string for unsupported platforms). `translatedUnavailableReason` lives in `src/shared/platform-features.ts` and imports `t` (and `englishMessage`) from `./i18n/t`.
  The implementer must confirm there is no import cycle: nothing under `src/shared/i18n/**` may import `platform-features`
  (it does not today). Check `npm run lint` import zones. The English `reason` must stay byte-identical for the generic
  case and for the Linux cancellation case.
- [x] `MicrophoneAudioSection.ts:48-51`:

  Before:
  ```ts
  if (!cancellation.available) {
      const reason = "reason" in cancellation ? cancellation.reason : "";
      this.root.append(panel({ paddingBottom: "md" }, text(t("settings.microphoneCancellationUnavailable", { reason }), { color: "light", size: "xs" })));
  }
  ```
  After:
  ```ts
  if (!cancellation.available) {
      const reason = translatedUnavailableReason(cancellation);
      this.root.append(panel({ paddingBottom: "md" }, text(t("settings.microphoneCancellationUnavailable", { reason }), { color: "light", size: "xs" })));
  }
  ```
- [x] `TranscriptToolbarContributionView.ts:35-38`:

  Before:
  ```ts
  : t("transcript.unavailableMode", { label, reason: "reason" in computerCapture ? computerCapture.reason : "" });
  ```
  After:
  ```ts
  : t("transcript.unavailableMode", { label, reason: translatedUnavailableReason(computerCapture) });
  ```
  (`computerCapture.available` is the guard of the surrounding ternary, so TypeScript narrows it to the unavailable branch.)
- [x] Translations (to be done at epic/task close, not in this task's code): the English catalog changes are exactly
  - ADDED `common.notAvailableOnPlatform` ("Not available on {platform}.")
  - ADDED `settings.cancellationUnverifiedLinux` ("Computer-audio cancellation is unavailable on Linux because its echo tuning has not been verified.")
  - UNCHANGED: `settings.microphoneCancellationUnavailable` and `transcript.unavailableMode` (same English, same `{reason}`
    placeholder, so existing translations and hashes stay valid).
  Each must reach every pack in `assets/languages/` per "Translations at completion" in `doc/agents-common.md`; verify with
  `npm run i18n:check`. Do not write translations in this task.

### 4. BUG-19: handle `host-error`

- [x] `src/terminal-host/terminal-messages.ts:22`: add the channel id the host already knows.

  Before:
  ```ts
  | { type: "host-error"; generation: number; error: WireError };
  ```
  After:
  ```ts
  /** The host could not act on a request for this channel (for example the session port was not transferred). */
  | { type: "host-error"; generation: number; channelId: string; error: WireError };
  ```
- [x] `src/terminal-host/index.ts:48` and `:59`: send it.

  Before (both sites):
  ```ts
  post({ type: "host-error", generation, error: { code: "invalid-message", message: "Terminal channel port was not transferred." } });
  ```
  After:
  ```ts
  post({ type: "host-error", generation, channelId: request.channelId, error: { code: "invalid-message", message: "Terminal channel port was not transferred." } });
  ```
- [x] `src/main/terminal-service.ts`, `onHostMessage`: add a branch after the `session-closed` one that reuses `close`.

  Before:
  ```ts
  if (message.type === "session-closed") {
      const record = this.channels.get(message.channelId);
      if (record) this.finish(record);
  }
  ```
  After:
  ```ts
  if (message.type === "session-closed") {
      const record = this.channels.get(message.channelId);
      if (record) this.finish(record);
      return;
  }
  if (message.type === "host-error") {
      // The host could not act on this channel's request: end the record the same way a failed setup does.
      const record = this.channels.get(message.channelId);
      if (record) this.close(record, message.error.code, message.error.message);
  }
  ```
  `close` closes any remaining ports, tells the host to forget the channel (a no-op answer), and `finish` removes the
  record, its abort and owner listeners, and wakes the `onClose` listeners, so the consumer sees the channel end.
- Hard to trigger: main always transfers the port. A live trigger is not required; reasoning plus typecheck is the check.
  If a live check is wanted, a throwaway local edit that omits the transferred port in `terminal-service.ts:139` must be
  reverted before finishing; it is optional.

## Concerns / Open questions

- **Follow-up owners (do not plan here):**
  - PLT-2 belongs to roadmap epic 3.3 (window layer). This task already extracts `dispatchLaunchInputs` for the
    second-instance and pipe paths; epic 3.3 still owns moving the startup ordering (`main-services.ts:338`) onto it and
    routing pipe `BOARD` through `parseLaunchArguments` so board validation has one owner.
  - PLT-4 (`TrayService` owning the tray, the probe and one resolved `closeToTrayAvailable()`; `getPlatformFeature` losing its
    runtime parameter; the `isLinux && !trayAvailable` rule) and PLT-3 (`featureUnavailableReason(id)` replacing the 13 copied
    `"reason" in` lookups; reasons as message keys) belong to epic 4.1 (per-concern platform backends).
    `reasonMessage` and `translatedUnavailableReason` are the minimal local step toward PLT-3; 4.1 can fold them into
    `featureUnavailableReason`. The remaining `"reason" in` sites are left on purpose (table above).
  - BRT-3 (the terminal channel lifecycle copied from `AudioService`; a shared main-owned channel backend) belongs to epic
    1.4. BUG-19's branch is deliberately a 3-line reuse of `close`.
- **Guardrail 8 check:** BUG-8 extracts the existing ordering once (guardrail 9) and reuses `dispatchNormalInputs`; BUG-10 reuses `getPlatformFeature` as the owner of "is the
  tray feature available" and removes one consumer re-derivation; BUG-15 adds no second copy of the reason text (the
  English `reason` is derived from the same catalog message). No new protocol code, no new correlator or error envelope
  (guardrail 1): `host-error` already exists; it only gains the id.
- **BUG-19 wire change:** `host-error` gains a required `channelId`. Producer and consumer are in the same build (the host
  bundle is shipped with the app), so no compatibility concern. The shared type is the only declaration.
- **BUG-15 translation caveat:** the new Linux sentence is a full-sentence message on purpose (no fragment assembly).
  The platform name inside `common.notAvailableOnPlatform` is a proper noun and is not translated.
- **BUG-8 residual risk:** the awaited window can be closed before it becomes ready, in which case `whenReady` never resolves
  and the input is dropped; same behavior as the second-instance path today, accepted.
- **No unit tests** (project rule). Verification is typecheck, lint, build and the live checks below.

## Acceptance Criteria

Static (checked without running the app):
- [ ] `npm run typecheck`, `npm run lint` (import zones included) and `npm run build-prod` pass.
- [ ] `pipe-server.ts` calls `openWindows.dispatchLaunchInputs` and no longer calls `bringToFront` / `handleLaunchInput` for launch inputs; `handleSecondInstance` calls the same method (behaviour unchanged, including the empty-input reveal); the `BOARD` branch still calls `openBoardWindowFromRequest`; the line protocol is unchanged (no change to `handleMessage` / `handleConnection`).
- [ ] `getTrayAvailabilitySnapshot` returns table-resolved values; `setCanQuit` and `WindowBehaviorSection` no longer
  re-apply `getPlatformFeature` to the snapshot; the Linux probe still feeds the answer.
- [ ] `getPlatformFeature(...).reason` text is unchanged for every feature and platform (English, byte-identical); MCP,
  ai-vision, settings comments and thrown errors are not edited.
- [ ] `MicrophoneAudioSection.ts` and `TranscriptToolbarContributionView.ts` no longer read `.reason`.
- [ ] Exactly two English catalog messages are added (`common.notAvailableOnPlatform`, `settings.cancellationUnverifiedLinux`)
  and none changed; the list is recorded for the translation step. `npm run i18n:check` is expected to show the new keys
  missing in packs until the translation step runs.
- [ ] `terminal-service.ts` has a `host-error` branch calling `close`; `terminal-messages.ts` and `terminal-host/index.ts`
  carry `channelId`.

Live check in the running app (Windows):
- [ ] With only a board window open (close the normal window with close-to-tray off first, or start with a board shortcut), send
  an `OPEN <file>` line to the profile pipe (for example with the launcher: `persephone-launcher <file>`): a normal window
  opens and the file appears as a tab (before the fix it opened an empty window and the file was lost). Repeat with a `DIFF`
  pair: the compare page opens.
- [ ] Same with a normal window that is still loading (launch right after start): the file still opens.
- [ ] A `BOARD <root>` line still opens that board window; `SHOW` still reveals the window.
- [ ] Settings > window behavior: the "keep running in the tray" row is visible on Windows, and closing the last window
  hides to the tray with the setting on and quits with it off (same as before the change).
- [ ] BUG-15 cannot display on Windows (cancellation and capture are available there). Verify it on the Linux VM (Ubuntu VM
  control notes; stop the dev Persephone first) with a built-in non-English pack after the translation step: Settings >
  Microphone Audio shows the cancellation line fully translated, and the Transcript source menu shows the platform reason
  in the same language. If the VM is not used, the static criteria are the evidence.
- [ ] BUG-19 and the Linux tray probe: not checkable live on Windows; reviewed by reading plus typecheck.

## Files Changed

| File | Change |
|------|--------|
| `src/main/pipe-server.ts` | `dispatchInputs` delegates to `openWindows.dispatchLaunchInputs` (BUG-8) |
| `src/main/open-windows.ts` | new `dispatchLaunchInputs`, `handleSecondInstance` uses it (BUG-8); `getTrayAvailabilitySnapshot` resolves through `getPlatformFeature`; `setCanQuit` reads it (BUG-10) |
| `src/renderer/editors/settings/sections/WindowBehaviorSection.ts` | use `snapshot.closeToTrayAvailable` directly (BUG-10) |
| `src/shared/platform-features.ts` | `reasonMessage` on the unavailable variant, `translatedUnavailableReason`, `reason` built from catalog messages (BUG-15) |
| `src/shared/i18n/en/common.ts` | add `notAvailableOnPlatform` (BUG-15) |
| `src/shared/i18n/en/settings.ts` | add `cancellationUnverifiedLinux` (BUG-15) |
| `src/renderer/editors/settings/sections/MicrophoneAudioSection.ts` | translated reason (BUG-15) |
| `src/renderer/editors/monaco/contributions/transcript/TranscriptToolbarContributionView.ts` | translated reason (BUG-15) |
| `src/terminal-host/terminal-messages.ts` | `host-error` gains `channelId` (BUG-19) |
| `src/terminal-host/index.ts` | send `channelId` with `host-error` (BUG-19) |
| `src/main/terminal-service.ts` | `host-error` branch reusing `close` (BUG-19) |
| `assets/languages/*.lang.json` | translations of the two new messages at the translation step (not part of the code change) |

## No change

- `src/ipc/main/window-handlers.ts`, `src/ipc/contracts/window.ts` (the endpoint and its type stay; only the value changes).
- `src/main/tray-setup.ts`, `src/main/tray-availability-linux.ts` (PLT-4 / epic 4.1 restructures them).
- `src/main/utils.ts` (`parseLaunchArguments`), `src/main/launch-inputs.ts`, `src/main/main-services.ts` (startup, epic 3.3), `src/main/main-setup.ts`.
- `src/ipc/main/renderer-event-sender.ts` (no buffering by design).
- `src/renderer/api/settings-schema.ts`, `src/renderer/editors/settings/settings-catalog.ts`, `src/shared/platform-capabilities.ts`,
  `src/main/mcp/manifest.ts`, `src/main/audio-service.ts`, `src/ipc/main/clipboard-handlers.ts`, `src/renderer/audio/CaptureSourcePool.ts`,
  `src/renderer/editors/board/board-shortcut.ts`, `src/renderer/scripting/ai-vision/**` (English by design; `reason` unchanged).
- `src/terminal-host/session.ts`, `session-registry.ts`, `src/main/channel-delivery.ts`, `src/main/terminal-resume.ts`.
- `src/shared/board-bridge-version.ts` and everything under `window.persephone`: not touched, no bump.
