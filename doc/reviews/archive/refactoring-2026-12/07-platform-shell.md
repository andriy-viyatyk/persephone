> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 07 Platform layer and app shell: refactoring review

## Summary

The platform layer has the right parts: `src/shared/platform.ts` for identity, `src/shared/platform-features.ts` for
availability, an ESLint rule against `process.platform`. It does not have the shape the multiplatform roadmap set
(decision 1: "each OS-facing owner gets per-platform collaborators beside it"). The ESLint rule counts only
`process.platform` reads, so the branching moved to `isLinux` / `isWindows` imports: 121 uses in 53 files in `src/main`
and `src/renderer`, including settings views and the window registry. Each feature picks its own shape. One concern
(clipboard files) has a clean dispatcher with two backends. Others keep the Windows code inline in the owner and add
`if (isLinux) return linuxX()` at the top of every function. Rules that differ per platform (board shortcut extension,
board relaunch arguments, executable lookup) are written two or three times. The feature table is consulted by
consumers but not by the backends, so the two can disagree, and 5 of its 17 ids are never read.

The app shell mostly kept last round's shapes. `main-services.ts` stayed a table, `PageRecovery` took the recovery
logic out of `PagesLifecycleModel`, `VoiceTypingController` stayed composed into `OpenWindow`, and the theme work put
its one rule in `default-themes.ts`. The drift is in the window layer: `open-windows.ts` (517 lines) picked up tray
policy and test-window code, `OpenWindow` picked up Linux geometry policy at six call sites, and "launch inputs" and
"reveal a window" each have two or more implementations that already disagree.

The three biggest problems:

1. **No per-concern platform backend shape (PLT-1).** Platform branches sit inside feature code. Unsupported-platform
   behavior differs per function (throw, `false`, `""`, `undefined`), and per-platform rules are duplicated across main,
   renderer and ai-vision.
2. **Two launch-input dispatch paths (PLT-2).** The "wait for the window's renderer" fix from EPIC-214 landed in
   `handleSecondInstance` only. The launcher pipe path still sends to a window that may not have loaded yet.
3. **Feature availability is not one source (PLT-3, PLT-4).** Consumers re-derive the reason text and map settings to
   features by string id, tray availability is split across four modules, and the IPC snapshot reports `false` on
   Windows, where the tray exists.

## Findings

### PLT-1: Platform branching lives in feature code; there is no backend-per-concern shape
- **Priority:** P1
- **Effort:** M
- **Where:**
  - ESLint rule counts only `process.platform` / `os.platform()`: `eslint.config.mjs:279-331`. `isLinux` / `isWindows`
    are unrestricted: 64 uses in 26 `src/main` files, 57 in 27 `src/renderer` files.
  - Three different backend shapes:
    - clean dispatcher plus two files: `src/main/clip-service.ts:9-20`, `clip-service-linux.ts`, `clip-service-windows.ts`
    - Windows code inline in the owner, Linux file beside it, per-function `if (isLinux) return ...; if (!isWindows) ...`:
      `src/main/terminal-launcher.ts:17-23`, `:32-34`; `src/main/browser-registration.ts:84-87`, `:123-126`, `:136-138`,
      `:143-144` (`isLinux || !isWindows` is redundant)
    - inline branches only: `src/main/tor-executable.ts:6-20`, `src/main/vlc-launcher.ts:31-35`
  - Unsupported platforms: `browser-registration.ts:86` throws, `:138` returns `false`, `terminal-launcher.ts:19`
    returns `""`, `:34` returns `undefined`, `clip-service.ts:12,19` return empty / `false`.
  - Per-platform rules written more than once:
    - board shortcut extension `.desktop` / `.lnk`: `src/main/board-window-identity.ts:108`,
      `src/renderer/editors/board/board-shortcut.ts:38-45`, `src/renderer/scripting/ai-vision/namespaces/boards.ts:15-16`
    - "relaunch this board in this profile" argv, in two syntaxes: Windows string `board-window-identity.ts:54-58`, `:125`
      and twice in `src/main/open-window.ts:68`, `:110`; Linux array `src/main/linux-board-shortcut.ts:24-28`
    - `commandKind()`: `terminal-launcher.ts:26-29` and `linux-terminal-launcher.ts:25-27`
  - Naming drift: `desktop-awareness.ts:5`, `:28` calls `isSessionLocked` from `desktop-awareness-linux.ts` on every
    platform; `TrayAvailabilityLinux` is instantiated on Windows too (`tray-setup.ts:12`).
- **Problem:**
  - Roadmap decision 1 named the target (`terminal-launcher.ts` with `terminal/win32.ts` and `terminal/linux.ts`).
    Only clipboard files got it. The ESLint rule was satisfied by renaming the check, not by moving it.
  - Every new function in a mixed owner must remember both the Linux early return and the unsupported fallback. They
    already differ.
  - A rule such as "a board launcher on this OS is a `.desktop` file" has three owners. Adding macOS (the table already
    has a `darwin` slot) means finding each copy by hand.
- **Refactor:**
  - One shape per OS-facing concern: the owner file declares an interface (`TerminalLauncherBackend`,
    `BrowserRegistrationBackend`, `ClipboardFilesBackend`, `BoardShortcutBackend`), and `*-windows.ts` / `*-linux.ts`
    implement it. The owner selects once at module load with a small helper in `src/shared/platform.ts`, for example
    `selectPlatformBackend({ win32, linux }, featureId)`. For a missing slot it returns a backend whose methods throw the
    `getPlatformFeature(featureId)` reason. That gives one unsupported behavior and ties the backend to the table.
  - Move the Windows bodies out of `terminal-launcher.ts` and `browser-registration.ts` into `terminal-launcher-windows.ts`
    and `browser-registration-windows.ts`. `getLauncherPath()` stays shared.
  - Per-platform constants go to `src/shared/platform.ts` next to `helperExecutableName`: `boardShortcutExtension`.
    The renderer (`board-shortcut.ts`), ai-vision and main read it.
  - One `boardLaunchArguments(root): string[]` in `board-window-identity.ts` (adds `--profile` / `--profile-dir`).
    Windows joins it for `setAppDetails` / `.lnk` args; Linux passes it to `serializeDesktopExec`.
  - Rename `desktop-awareness-linux.ts`'s `isSessionLocked` into the service, or keep the Linux file for the poller only.
  - Extend the ESLint rule (same shrinking-allowlist mechanism) to count `isLinux` / `isWindows` / `isMac` imports in
    `src/renderer/editors`, `src/renderer/ui` and `src/main/open-window*.ts`. Path modules and backend files stay exempt.
- **Risk / contracts:** Desktop entry content (handler id `com.viyatyk.persephone-url-handler.desktop`, `Exec=` line),
  registry keys, `.lnk` args (`--board "<root>" --profile <name> --profile-dir "<dir>"`) and Linux `--board=<root>` /
  `--profile=<name>` forms must stay byte-identical: existing shortcuts and second-instance parsing
  (`src/main/utils.ts:131-150`) depend on them.

### PLT-2: Two launch-input dispatch paths; the loading-window fix landed in only one
- **Priority:** P1
- **Effort:** S
- **Where:**
  - `src/main/open-windows.ts:221-227` (`handleSecondInstance`, fixed in 7288aecd: board inputs first, normal inputs via
    `dispatchNormalInputs`, which awaits `whenReady`)
  - `src/main/open-windows.ts:405-412` (`dispatchNormalInputs`)
  - `src/main/pipe-server.ts:22-50` (`handleMessage` / `dispatchInputs`: `bringToFront()` then `handleLaunchInput` for
    every input at once)
  - `src/main/main-services.ts:334-339` (startup: a third ordering of the same steps)
- **Problem:**
  - The same job, "a launch arrived; open these inputs", is written three times. The comment at
    `open-windows.ts:225` states the rule: "A launch that arrives while the window is still loading waits for its
    renderer, or the file is lost." `pipe-server.ts` does not follow it. When no normal window is open (for example only
    a board window), `bringToFront()` creates one and `handleOpenFile` sends `eOpenFile` to it immediately
    (`open-windows.ts:370-374`). `sendRendererEvent` does not buffer (`src/ipc/main/renderer-event-sender.ts:5-11`).
  - The pipe `BOARD` message skips the directory check that `parseLaunchArguments` does (`src/main/utils.ts:157-165`) and
    the manifest check of `openBoardWindowFromRequest` (`open-windows.ts:207-213`).
- **Refactor:**
  - One method, `openWindows.dispatchLaunchInputs(inputs)`: bring to front when any input is not a board, open board
    windows, then `await dispatchNormalInputs`. `handleSecondInstance`, `pipe-server.ts` and the startup row call it.
  - `pipe-server.ts` turns `BOARD <root>` into `parseLaunchArguments(["--board", root], cwd)` so board validation has one
    owner.
- **Risk / contracts:** The pipe line protocol (`OPEN`, `BOARD`, `SHOW`, `DIFF`, `END`) is used by
  `persephone-launcher.exe` and must not change.

### PLT-3: The feature table is read by consumers, not by backends; consumers re-derive its answers
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Unused ids: `desktop.fileAssociations`, `media.vlcAutoDetect`, `desktop.tray`, `clipboard.files`,
    `speech.windowsVoiceTyping` (`src/shared/platform-features.ts:3-20`; no reader outside the file). The matching
    backends branch on `isLinux` instead (`vlc-launcher.ts:33`, `clip-service.ts:10-11`).
  - The `"reason" in feature ? feature.reason : ""` idiom, 13 times, with two different "available" sentences:
    `src/shared/platform-capabilities.ts:5-8`, `src/renderer/editors/settings/settings-catalog.ts:7-10`,
    `src/renderer/api/settings-schema.ts:9-16`, `src/main/mcp/manifest.ts:31`, `src/main/audio-service.ts:359`, `:363`,
    `src/renderer/audio/CaptureSourcePool.ts:207`, `TranscriptToolbarContributionView.ts:38`,
    `MicrophoneAudioSection.ts:50`, `ai-vision/namespaces/clipboard.ts:161`.
  - "Setting or section X needs feature Y" mapped by string id in each consumer:
    `settings-catalog.ts:79-85` (`if (catalog.id === "default-browser") ...`), `HeaderQuickSettingsPopover.ts:66-70`
    (`entry.key === "mneme.enabled" ? ... : entry.key !== "clipboard.enabled" || ...`), `creatable-items.ts:240`.
  - Platform-specific UI decided by `isLinux` rather than the table: `DefaultBrowserSection.ts:37-44`,
    `TerminalSection.ts:24`, `settings-catalog.ts:52`, `:59`, `:175-180`, `:233`, `:269`, `:279`.
- **Problem:**
  - Roadmap decision 2 says the UI and settings read the table and "nothing checks the platform to decide whether to
    show a menu item". The settings editor does both.
  - A backend can be implemented for a platform while the table says no, or the reverse. Nothing connects them.
  - Reasons are English literals (`platform-features.ts:47-65`) embedded into translated messages, see Bugs.
- **Refactor:**
  - `platform-features.ts` gains `featureUnavailableReason(id): string | undefined`. Every `"reason" in` site uses it.
    Reasons become message keys, resolved with `t()` at the UI edge; MCP keeps the English text.
  - Add `requiresFeature?: PlatformFeatureId` to `SettingsCatalogSection`, to the quick-settings service entries, and to
    creatable items. `getAvailableSettingsCatalog`, the popover and the "+" menu filter on that field.
  - Delete the five unused ids, or wire each into PLT-1's backend selection so a backend exists exactly when the table
    says so.
  - Per-platform *labels* (default browser wording, terminal help) stay platform-keyed, but come from one descriptor
    per section (see PLT-7), not from `isLinux` ternaries in views.
- **Risk / contracts:** MCP `$help` and settings-file comments change wording only. Settings keys stay.

### PLT-4: Tray availability is split across four modules, and its IPC answer is wrong on Windows
- **Priority:** P2
- **Effort:** S
- **Where:**
  - `src/main/tray-availability-linux.ts:9-64` (probe; `snapshot()` is `trayCreated && hostRegistered`, and
    `hostRegistered` is only set by the Linux probe)
  - `src/main/tray-setup.ts:12-37` (creates the "Linux" availability object on every platform)
  - `src/main/open-windows.ts:50`, `:70-87`, `:343-356` (holds the availability object, refreshes it on close start,
    waits for a pending probe, applies `isLinux && !trayAvailable`, plus `process.platform !== "darwin"`)
  - `src/shared/platform-features.ts:59-63` (runtime override honored only for Linux)
  - `src/ipc/main/window-handlers.ts:17` returns the raw snapshot; `WindowBehaviorSection.ts:39-49` re-applies
    `getPlatformFeature` to get the right answer.
- **Problem:**
  - "Can the last window hide to the tray?" has no owner. The window registry carries tray probing and the platform
    rule.
  - `getTrayAvailability` reports `{ trayAvailable: false, closeToTrayAvailable: false }` on Windows. It works only
    because its single consumer passes it through `getPlatformFeature`, which ignores runtime data off Linux. The next
    consumer will read it at face value.
  - `isLinux && !trayAvailable` (`open-windows.ts:355`) is redundant with the table, which already answers per platform.
- **Refactor:**
  - `tray-setup.ts` becomes a `TrayService` that owns the `Tray`, the probe (Linux collaborator) and one resolved answer:
    `closeToTrayAvailable(): boolean` (static table, plus the probe on Linux) and
    `resolveLastWindowClose(canQuit): Promise<"hide" | "quit">` (waits for a pending probe).
  - `OpenWindows.setCanQuit` asks the service and keeps only window bookkeeping. `onCloseStart` calls a service method.
  - The IPC returns the resolved availability. `getPlatformFeature` loses its runtime parameter.
- **Risk / contracts:** `window.close-to-tray` semantics, `doQuit` from tray Quit, and the 2-second force-close in
  `OpenWindow` must stay as they are.

### PLT-5: `OpenWindow` and `OpenWindows` are regrowing; geometry policy and window wiring are spread out
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Geometry and the Linux policy at six sites in `src/main/open-window.ts`: `:77-90` (load and place), `:96`, `:115-120`
    (ready-to-show), `:309`, `:329-340` (re-fit on focus), `:355-375` (save). Default size `1024x680` twice (`:79-80`,
    `:370`); state key derived twice (`:77`, `:361`). `ensureVisiblePosition` is a 75-line pure function on the class
    (`:393-469`).
  - Duplicate window wiring in `src/main/open-windows.ts`: `createWindow` `:135-154` and `openBoardWindow` `:194-203`
    repeat `onClose`, close-start, renderer tracking, focus tracking, created notification and the `whenReady` promise.
    The board copy keeps a focus listener guarded by `if (!win.boardRoot)`, which is always false there (`:199`).
  - `open-windows.ts` also holds tray policy (PLT-4), test-window disposal (`:165-180`) and three voice-typing
    pass-throughs with the same sender lookup (`:239-263`).
- **Problem:**
  - EPIC-214 added Linux window behavior by guarding each geometry call with `windowPlatformPolicy`. The rule "how a
    window gets and keeps its size and position" has no owner, and `OpenWindow` (470 lines) owns window events,
    navigation guards, zoom, board identity and geometry.
  - Guardrail 3: `open-windows.ts` grew 455 to 517 lines without a new collaborator.
- **Refactor:**
  - `main/window-geometry.ts`: a `WindowGeometry` class per window with `initialBounds(position)`, `fitToDisplay()`
    (today's `ensureVisiblePosition`), `save(window)`. It owns the store key, the default size and
    `windowPlatformPolicy`. `OpenWindow` calls three methods.
  - `OpenWindows.attachWindow(record, openWindow)`: one private method for the shared wiring; drop the dead focus guard.
  - Move the voice-typing sender lookup into one helper (`requireOpenWindow(webContents)`), used by the three methods.
- **Risk / contracts:** electron-store keys (`windowState` and the board key from `boardWindowStateKey`) and their
  `{ width, height, x?, y? }` shape; `openWindows.json` format.

### PLT-6: "Reveal a window" is written four times; two copies bypass `OpenWindow.focus`
- **Priority:** P2
- **Effort:** S
- **Where:**
  - `src/main/open-window.ts:321-343` (`focus`: show, restore, re-fit to display on Windows, focus)
  - `src/main/board-link-window-router.ts:64-71` (`reveal`: restore, show, focus)
  - `src/main/browser-session/BrowserSessionService.ts:188-194` (restore, show, moveTop, focus on a normal Persephone
    window)
  - `src/main/browser-session/BrowserSessionWindow.ts:84-89` (the session window itself; fine to keep)
- **Problem:** The first three target app windows that `OpenWindows` owns. The router and the session service skip the
  off-screen re-fit and disagree on `moveTop`. A fix to window revealing (for example a Linux focus-stealing rule) has
  to be found in three places.
- **Refactor:** `openWindows.reveal(webContents)` looks up the `OpenWindow` and calls `focus()`; decide `moveTop` once
  inside `focus()`. The router and the session service call it. `BrowserSessionWindow.showWindow` stays, as it owns a
  window outside `OpenWindows`.
- **Risk / contracts:** None persisted.

### PLT-7: External-tool executables (Tor, VLC, terminal) re-derive their platform rule in four layers
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Main resolution, each different: `src/main/tor-executable.ts:6-20`, `src/main/vlc-launcher.ts:31-35`,
    `src/main/terminal-launcher.ts:7-23` (`where`) and `linux-terminal-launcher.ts:29-38`. "Spawn detached, resolve on
    `spawn`" twice: `vlc-launcher.ts:18-28`, `linux-terminal-launcher.ts:39-50`.
  - Renderer fallback: `src/renderer/api/terminal.ts:19` (`isLinux ? command : command || "powershell"`).
  - Settings-file comments: `src/renderer/api/settings-schema.ts` rows `tor.exe-path`, `vlc-path`, `terminal.command`
    (each an `isLinux ? ... : ...`).
  - Catalog purposes: `settings-catalog.ts:175`, `:180`, `:233`, `:269`.
  - Section labels and dialogs: `VideoPlayerSection.ts:19`, `:24`, `:49-51`; `BrowserProfilesSection.ts:336-346`;
    `BrowserProfilesSectionModel.ts:109-113`; `TerminalSection.ts:24-35`.
  - `TerminalSection` on Linux hand-rolls an `InputView` bound with `settings.get` / `settings.watch`
    (`TerminalSection.ts:25-33`) instead of a `SettingsStore` field like every other section.
- **Problem:** One concept, "a user-configurable external executable that Persephone can also find itself", is
  described per tool and per layer. The Linux behavior (validate, search PATH) and the Windows behavior (fixed paths,
  `where`, or none) differ per tool for no stated reason, for example Windows Tor does not validate the path.
- **Refactor:**
  - Main: `main/external-executable.ts` with `resolveExternalExecutable(spec, configured)` where
    `spec = { linuxName, windowsCandidates?, windowsDetect? }`, plus `launchDetached(executable, args, cwd)`. Tor, VLC
    and terminal use it; the Linux `findLinuxExecutable` stays the lookup.
  - Renderer: one descriptor table (`EXTERNAL_EXECUTABLE_SETTINGS`, next to the settings schema) holding, per setting,
    the label key, empty-value text key, browse dialog options and the schema comment, each keyed by platform. Sections,
    catalog and schema read it. A `PathField` preset (`ExecutablePathField`) replaces the three browse handlers and the
    hand-rolled terminal input on Linux.
- **Risk / contracts:** Setting keys and stored values (`tor.exe-path`, `vlc-path`, `terminal.command`) and the
  Windows terminal choice list must not change.

### PLT-8: The clipboard persistence split is a 12-callback bag, not the store last round asked for
- **Priority:** P2
- **Effort:** S
- **Where:**
  - `src/main/clipboard-history-persistence.ts:23-80` (`ClipboardHistoryPersistence` interface with 12 members)
  - `src/main/clipboard-service.ts:504-517` (the bag), `:566`; the service is still 948 lines
  - Feature-off reset copied: `clipboard-service.ts:755-760` and `:925-930`; feature gate read at `:148`, `:755`,
    `:915`, `:925`
- **Problem:**
  - Last round (MAIN-14) set the target: a `ClipboardHistoryStore` class owning the index, payload files and trim. The
    extraction moved one function and left the state (`historyItems`, `maxItems`, `enabled`) and file I/O in the service.
    The new module can do nothing without calling back into it.
  - The module is labelled "platform-neutral" for a Linux backend, but `clipboard.history` is off on Linux, so it has
    one caller.
- **Refactor:** `ClipboardHistoryStore` class (items, index read/write, stage/delete payloads, trim, capture-persist).
  The service composes it with the sidecar and IPC. One private `disableUnsupported()` for the two reset blocks.
- **Risk / contracts:** The clipboard index file (`version: 1`) and payload file names must stay readable.

### PLT-9: The startup gate has four owners and placeholders have two retry paths
- **Priority:** P3
- **Effort:** S
- **Where:**
  - Readiness handshake in the entry file: `src/renderer.ts:30-52`
  - `src/renderer/api/pages/StartupPageRestore.ts` (settled, ready, closed, readiness retry); unused
    `createPlaceholder` (`:49-51`)
  - `src/renderer/api/internal/RendererEventsService.ts:23-79` (its own queue and release flag)
  - `src/renderer/api/app-startup.ts:311-313` and `:354-360`: `await Promise.all([settled, ready]); if (isClosed) return`
    twice
  - Retry: `PagesPersistenceModel.ts:94`, `:99` (editor and page retry go to `lifecycle.recoverPage`, a one-line
    pass-through at `PagesLifecycleModel.ts:481-483`), then `:112` overrides the page retry with
    `startupRestore.retryPage`. Two state machines: `page.restore.state` and `RestoreFailedEditor.state.retrying/error`.
  - Session-window check re-parsed from argv: `renderer.ts:30`, `api/app.ts:118`, `:160`, while
    `appWindow.isSessionMode` exists (`api/window.ts:57`).
- **Problem:** Startup ordering is easy to break when the rule "wait until restored, unless closed" is copied. A startup
  placeholder that failed window readiness retries correctly from the page overlay (`startupRestore.retryPage`) but the
  Restore Failed editor's button goes through `pageRecovery.retry`, which skips the readiness retry. I did not confirm
  whether both buttons can be visible at once.
- **Refactor:** `StartupPageRestore.whenRestored(): Promise<boolean>` (false when closed) used by both startup entries;
  move the `renderer.ts` handshake into `StartupPageRestore.acknowledgeWindowReady(windowReady)`. One retry entry per
  placeholder (`startupRestore.retryPage` when it is a startup placeholder, else `pageRecovery.retry`), wired in
  `createRestoreFailedPage`. Delete `createPlaceholder` and the `recoverPage` pass-through. Use `appWindow.isSessionMode`.
- **Risk / contracts:** The `windowReady` IPC handshake and `openFiles` window-state format.

### PLT-10: Linux desktop-entry writing is duplicated in small ways
- **Priority:** P3
- **Effort:** S
- **Where:** `src/main/linux-browser-registration.ts:47-61`, `src/main/linux-board-shortcut.ts:30-37`,
  `src/main/linux-desktop-entry.ts:48-51` (`fieldCode` parameter unused; the browser entry appends ` %u` by hand at
  `linux-browser-registration.ts:56`); `isLinuxDefaultBrowserSelected` resolves `xdg-settings` twice (`:107-110`).
- **Problem:** Two hand-built `[Desktop Entry]` key files; the helper that exists for the field code is bypassed.
- **Refactor:** `linux-desktop-entry.ts` gains `formatDesktopEntry(fields)`; the browser entry uses
  `serializeDesktopExec(args, "%u")`. Do it together with PLT-1's board-shortcut backend.
- **Risk / contracts:** Written entry text must stay identical (the board shortcut verifies the written bytes,
  `linux-board-shortcut.ts:40-44`).

## Bugs found in passing

- **Launcher pipe can drop a file or diff (likely).** `pipe-server.ts:46-50` sends `eOpenFile` / `eOpenDiff` to a window
  that `bringToFront()` may have just created, without waiting for `whenReady`. Happens when no normal window is open
  (for example only a board window). `handleSecondInstance` was fixed for the same race (`open-windows.ts:225-226`).
  See PLT-2.
- **English platform reasons inside translated UI.** `MicrophoneAudioSection.ts:50-51` and
  `TranscriptToolbarContributionView.ts:38` pass `getPlatformFeature(...).reason` ("Not available on Linux.",
  `platform-features.ts:47-65`) into `t()` messages, so a non-English UI shows a mixed-language sentence.
- **Pipe `BOARD` opens a board window for any path** (pre-existing code). `pipe-server.ts:29-31` skips the directory and
  manifest checks that the other board entry points apply. Low impact: the pipe is per-user.

## What is already good

- `main-services.ts` stayed a single ordered table with start and dispose phases; new services were added as rows.
- `PageRecovery` is a real extraction: `PagesLifecycleModel` lost the 50-line recovery body and now delegates.
- `clip-service.ts` with its two backends is the shape the other platform concerns should copy.
- `window-names.ts` is a focused collaborator with an explicit owner interface (`WindowNameOwner`).
- Theme quick switch: the slot rule lives in `api/default-themes.ts`, both views use it, the preview moved to
  `uikit/ThemePreview`, and `theme-preview-colors.ts` keeps the color pick in one place.
- `linux-desktop-entry.ts` quoting and `linux-executable-lookup.ts` are small, single-purpose and well commented.
