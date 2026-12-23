# EPIC-246: Per-concern platform backends

## Status

**Status:** Completed
**Created:** 2026-12-11
**Completed:** 2026-12-11

## Overview

Roadmap item **4.1** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.7). The
multiplatform roadmap decided that "each OS-facing owner gets per-platform collaborators beside it", but only the
clipboard-files concern got that shape. Elsewhere the Windows code stays inline in the owner and each function starts
with `if (isLinux) return linuxX()`; unsupported platforms behave differently per function (throw, `false`, `""`,
`undefined`). The ESLint platform rule counts only `process.platform`, so the checks moved to `isLinux` / `isWindows`
(about 120 uses in about 55 files, settings views included). The feature table is read by consumers but not by the
backends, 5 of its 17 ids have no reader, and the `"reason" in feature ? feature.reason : ""` idiom is copied about 13
times. Per-platform rules are written two or three times (board shortcut extension, board relaunch arguments,
executable lookup for Tor, VLC and terminal, Linux desktop-entry text). Tray availability is split across four modules.
The clipboard history persistence split is a 12-callback bag. The browser file-access policy has two copies of the
containment engine.

Findings: PLT-1, PLT-3, PLT-4, PLT-7, PLT-8, PLT-10 (area report
[07](../reviews/archive/refactoring-2026-12/07-platform-shell.md)) and BRW-6 (area report
[04](../reviews/archive/refactoring-2026-12/04-browser.md)).

## Goals

- One backend interface per OS-facing concern (clip, tray, desktop entry / board shortcut / default browser,
  executable lookup for Tor, VLC and terminal, file-access roots), each with a `*-windows.ts` and a `*-linux.ts`
  implementation, the shape `clip-service.ts` already has (PLT-1, PLT-10).
- Backends are selected from the feature table, so the table and the backends cannot disagree, and an unsupported
  platform behaves one way everywhere (PLT-1, PLT-3).
- One `featureUnavailableReason(id)` replaces the copied reason lookups; settings sections, quick-settings entries and
  creatable items declare the feature they need instead of being matched by string id (PLT-3).
- Tray availability has one owner that answers "can the last window hide to the tray" (PLT-4).
- `ClipboardHistoryStore` owns the history items, index and payload files (PLT-8).
- One path-containment engine with per-platform root lists (BRW-6).
- The ESLint platform rule covers `isLinux` / `isWindows` / `isMac` outside the platform modules and backends; every
  remaining use states its reason (guardrail 12).

## Design (shared by all tasks)

**Backend selection (US-2383).** A new `src/shared/platform-backend.ts` exports

```ts
export type PlatformBackendSlots<T> = Partial<Record<SupportedPlatform, () => T>>;
/** The backend for this platform, chosen by the feature table. */
export function selectPlatformBackend<T extends object>(featureId: PlatformFeatureId, slots: PlatformBackendSlots<T>): T;
```

- The feature says available and the slot exists: the slot's factory runs once (lazily, on first use or at selection;
  the plan decides and states why).
- The feature says unavailable: an *unsupported backend* is returned. Calling any of its methods throws
  `codedError("unsupported-platform", featureUnavailableReason(featureId))`. This is the one unsupported behaviour.
  Callers that today return `false` / `""` / `undefined` on an unsupported platform ask the feature table first.
- The feature says available but the slot is missing: selection throws (the table and the backends disagree; a
  programming error found at module load).

Every new backend owner (`terminal-launcher.ts`, `browser-registration.ts`, the board-shortcut owner, `clip-service.ts`,
tray, file-access policy) declares its interface in the owner file and selects with this helper.

**Feature reasons (US-2383).** `platform-features.ts` gains `featureUnavailableReason(id): string | undefined`
(English, for agents, MCP, logs and thrown errors) and an id-taking UI form of the existing
`translatedUnavailableReason` (translated, for the UI edge). No call site reads `"reason" in feature` again.

**Invariants (checked at every plan review).**

1. Desktop-entry text (handler id `com.viyatyk.persephone-url-handler.desktop`, `Exec=` lines), HKCU registry keys and
   values, `.lnk` args (`--board "<root>" --profile <name> --profile-dir "<dir>"`) and the Linux `--board=<root>` /
   `--profile=<name>` / `--profile-dir=<dir>` forms stay byte-identical. Existing shortcuts and second-instance parsing
   (`parseLaunchArguments`) depend on them.
2. Setting keys and stored values (`tor.exe-path`, `vlc-path`, `terminal.command`) and the Windows terminal choice list
   do not change.
3. `window.close-to-tray` semantics, `doQuit` from tray Quit and the 2-second force close in `OpenWindow` do not change.
4. The clipboard index file (`version: 1`) and payload file names stay readable.
5. The file-access policy decides the same on both platforms, except where a task states and justifies a change
   (Windows protected folders gaining their resolved identity is the expected one). Windows: drive roots refused, home
   is block-self, UNC refused by the drive-path precheck.
6. Translated UI never shows an English reason (BUG-15 stays fixed); MCP and thrown errors keep English.
7. No `window.persephone` change is expected. If a plan touches it, `BOARD_BRIDGE_VERSION` is bumped with a history
   line.
8. Guardrails 1–12: each new rule has one named owner; a second platform backend extracts from the first; no feature
   code gains a new `isLinux` / `isWindows` branch.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2383](../tasks/US-2383-platform-backend-selection/README.md) | Backend selection and one unavailable-reason rule | PLT-1, PLT-3 | Done |
| [US-2384](../tasks/US-2384-desktop-integration-backends/README.md) | Default-browser and board-shortcut backends, one desktop-entry writer | PLT-1, PLT-10 | Done |
| [US-2385](../tasks/US-2385-external-executables/README.md) | External executables (Tor, VLC, terminal) and the terminal launcher backend | PLT-7, PLT-1 | Done |
| [US-2386](../tasks/US-2386-tray-service/README.md) | Tray service owns tray availability | PLT-4 | Done |
| [US-2387](../tasks/US-2387-clipboard-history-store/README.md) | Clipboard history store | PLT-8 | Done |
| [US-2388](../tasks/US-2388-file-access-containment/README.md) | One file-access containment engine | BRW-6 | Done |
| [US-2389](../tasks/US-2389-platform-eslint-rule/README.md) | ESLint platform rule covers `isLinux` / `isWindows` | PLT-1 (guardrail 12) | Done |

Order: US-2383 first (the helper and reasons the others use). US-2384, US-2385, US-2386, US-2387 and US-2388 follow in
that order (US-2384 and US-2385 both edit settings views and `settings-catalog.ts`). US-2389 last: it allowlists
whatever the backend tasks leave.

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision: the tie between the table and the backends runs through selection.** §3.7 asks that "the feature table
  reads from the backends (`isSupported()`)". The table is shared and read by the renderer, which cannot load
  main-process backends, so the tie is made the other way: every backend is selected by its feature id, selection
  refuses a table/backends mismatch, and an unsupported platform gets the one unsupported backend. A backend exists
  exactly when the table says the feature is available.
- **Plan decisions (reviewed by the owner).**
  - US-2383: slot factories run eagerly at selection; the unsupported proxy throws synchronously, so owners with
    promise-returning backends wrap calls in `async`. `desktop.fileAssociations` and `speech.windowsVoiceTyping` are
    deleted (no reader, nothing implemented).
  - US-2384: `createBoardShortcut` moves to a new owner `board-shortcut.ts` and `getLauncherPath` to `launcher-path.ts`
    (owner/backend import cycles otherwise). `boardLaunchArguments` returns `flag, value` pairs; Windows renders a quoted
    command line, Linux `--flag=value`.
  - US-2385: executable lookup is its own backend (`desktop.executableLookup`, new id). Configured Tor (Windows) and VLC
    paths are now validated, so a missing file reports the existing "not found" text instead of a spawn error.
  - US-2386: the table gains a third slot value `"probed"` (`desktop.tray` on Linux) and `platformFeatureSupport(id)`;
    `getPlatformFeature` loses its runtime parameter; `desktop.closeToTray` and the unused IPC `trayAvailable` field are
    removed (always the same value as `desktop.tray`). macOS no longer creates a tray (the table says none).
  - US-2388: new id `browser.fileSystemAccess`; the engine asks the table first and denies on an unsupported platform.
    Windows protected folders now also protect their resolved (junction) identity, as Linux already did.
- **Completion (2026-12-11).**
  - US-2389 counts `isLinux` / `isWindows` / `isMac` with `process.platform` in one `{ max, reason }` budget per file
    (37 files, 78 uses, each with a reason; a budget above the real count fails lint). `toForwardSlashPath` in
    `src/shared/platform.ts` replaces 19 copies of the forward-slash ternary. `git-binary.ts` (11 uses) is the largest
    entry and a candidate for its own backend later.
  - `/review` (Sonnet): invariants 1-8 hold; one whitespace fix in `terminal-launcher-windows.ts`. Left as allowlisted:
    `BrowserEditor.ts` keeps its renderer "Tor needs a configured exe" check (the launch path now validates the same
    case) and the renderer `board-shortcut.ts` keeps its Linux save-dialog branch.
  - Verified on Windows: tray availability through `trayService`, clipboard capture (index `version: 1`), terminal
    detection, VLC auto-detect and a refused missing VLC path, a lint probe on a stray `isLinux`. Verified on the Ubuntu
    VM: tray probe with AppIndicator on and off (close hides, or quits when no tray host), default-browser desktop entry
    and board `.desktop` byte-identical to the old writer, clipboard file copy read back by the OS, terminal open /
    "not a folder" / bad command, and old-vs-new file-access decisions (52 cases, no difference). The Windows junction
    rows were checked by the US-2388 agent with old-vs-new bundles (only the two intended rows changed). No live
    File System Access picker was exercised on either platform.
  - UI tests: Windows related areas 118 passed; failures were baseline US-2324 (terminal "Not a folder") and US-2390
    (settings scroll-spy, virtualized Content tree; passes on Linux). VM related areas 73 passed; the one failure
    (Linux computer-audio loopback capture) also fails on HEAD (US-2391).
