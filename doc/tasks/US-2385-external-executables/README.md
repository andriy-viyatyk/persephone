# US-2385: External executables (Tor, VLC, terminal) and the terminal launcher backend

**Epic:** [EPIC-246](../../epics/EPIC-246.md) (Per-concern platform backends)
**Findings:** PLT-7, PLT-1 (terminal part), PLT-3 (`media.vlcAutoDetect` wiring) in
[07-platform-shell.md](../../reviews/refactoring-2026-12/07-platform-shell.md)
**Depends on:** [US-2383](../US-2383-platform-backend-selection/README.md) (`selectPlatformBackend` in
`src/shared/platform-backend.ts`, `featureUnavailableReason`). This plan assumes the API in the EPIC-246 Design section.
**Status:** Planned (not started). No unit tests (project rule); verification is typecheck, lint and the manual checks below.

## Goal

"A user-configurable external executable that Persephone can also find itself" gets one owner per process: main owns
lookup and detached launch (`external-executable.ts`), the renderer owns the per-platform setting text and the path
field (`EXTERNAL_EXECUTABLE_SETTINGS`, `ExecutablePathField`). The terminal launcher becomes a `TerminalLauncherBackend`
with a Windows and a Linux implementation chosen by the feature table, and no feature file branches on `isLinux` /
`isWindows` for these three tools.

## Background

### Main process today (verified in code)

| Concern | Today |
|---|---|
| Tor | `src/main/tor-executable.ts` `resolveTorExecutable(configuredPath)`: `!isLinux` returns the configured path unchecked (empty: "Tor is not configured: set tor.exe-path in Settings."); Linux validates a configured value with `findLinuxExecutable` (miss: `Tor executable not found or not executable: <path>`) and searches PATH for `tor` when empty (miss: `TOR_NOT_FOUND_MESSAGE`). Used by `tor-service.ts` `startForPartition` and `acquireFetch` (only these two callers; the result shape `{ executable?, error? }` is consumed there). |
| VLC | `src/main/vlc-launcher.ts` `openInVlc(url, configuredPath?)`: a configured path is used **unchecked** on both platforms; empty: Linux `findLinuxExecutable("vlc")`, Windows first existing of two `Program Files` paths. Own `spawn` detached, resolve on `spawn`. Error: `VLC not found. Please set the VLC path in Settings → Video Player.` Caller: `src/ipc/main/media-handlers.ts`. |
| Terminal | `src/main/terminal-launcher.ts` exports `detectTerminal()` and `openTerminalAt(dirPath, command, request?)`; per function `if (isLinux) ...; if (!isWindows) return ...`. The Windows body (`cmd /c start`, `serializeStartupArguments`, `quoteWindowsArgument`, `openWindowsTerminal`) is inline. Linux is `src/main/linux-terminal-launcher.ts` (`detectLinuxTerminal`, `openLinuxTerminalAt`) with its own detached-spawn copy. Importers of the two files: `terminal-launcher.ts` (both Linux exports), `src/ipc/main/shell-handlers.ts` (`detectTerminal`, `openTerminalAt`), `src/main/board-host/rpc/terminal.ts` (`openTerminalAt`). Nothing else imports `linux-terminal-launcher.ts`. |
| `commandKind` | Twice: `terminal-startup-command.ts` `commandKind(command)` (basename split on `\` and `/`, lower-case, strip `.exe`) and a private `commandKind(executable, requested)` in the Linux file (same base computation via `path.basename`, plus the `x-terminal-emulator` alias match). |
| Platform validation | `terminal-startup-command.ts` `validateStartupPlatform(shell)` (Linux: a non-default `shell` selector is refused; any non-Linux non-Windows platform: `Opening terminals is unsupported on this platform.`) and `validateWindowsStartupCwd(cwd)` (has an inner `isWindows &&`; refuses `"` and `%` in cwd). Called from `terminal-launcher.ts` and `board-host/rpc/terminal.ts` (`validateRequest` and again after the `boardTerminalCommand` round trip). |
| Unsupported | `detectTerminal()` returns `""`; `openTerminalAt` returns `undefined` (unless `argv` or `shell` was given, then `validateStartupPlatform` throws). |
| Windows lookup | `findWindowsExecutable(command)` in `terminal-startup-command.ts` (path: `fs.statSync` isFile; name: `where`). `git-binary.ts` has its own private function with the same name; it is unrelated and stays. `terminal-launcher.ts` also has `commandExists` (`where`, used only by `detectTerminal`). |
| Table | `media.vlcAutoDetect` (`src/shared/platform-features.ts`: win32 true, linux true) has no reader. `terminal.launch` is read only by UI gates (`item-menus.ts`, `menu-bar-folder-ui.ts`). |

The Windows terminal path launches through `cmd /c start` with `windowsVerbatimArguments`, resolves on the cmd process
`exit`, and uses `windowsHide`. That is a different launch from "spawn detached, resolve on `spawn`" and does not use
`launchDetached`.

### Renderer today (verified)

- `src/renderer/api/settings-schema.ts`: `tor.exe-path`, `vlc-path`, `terminal.command` comments are `isLinux ? ... : ...`
  (the `isLinux` import is used only there).
- `src/renderer/editors/settings/settings-catalog.ts`: `SETTINGS_SECTION_HEADER_METADATA.terminal.helpKey`
  (`terminalLinuxDescription` / `terminalDescription`), the terminal section `description` and the `terminal.command`
  row purpose, the `vlc-path` row purpose, the `tor.exe-path` row purpose. The file also uses `isLinux` for the
  `default-browser` lines, which belong to US-2384.
- `sections/VideoPlayerSection.ts`: label/title (`vlcExecutableLabel` / `vlcPathLabel`), `handleBrowseVlc` (dialog options
  per platform), `PathField` with `variant: "link-or-placeholder"`.
- `sections/BrowserProfilesSection.ts` `TorProfileRowView.onMount` and `sections/BrowserProfilesSectionModel.ts`
  (`handleBrowseTorExe`, `handleClearTorExe`): same shape for Tor, with `host: exeTarget`, `showPathTitle: true`,
  `onError: (_o, e) => { throw e; }`, `emptyText` `autoDetect` on Linux and `notConfiguredValue` on Windows. Neither
  handler is referenced anywhere else.
- `sections/TerminalSection.ts`: Linux hand-rolls an `InputView` (`settings.get` / `settings.watch`, writes on every
  change through `appSettingsStore.set`); Windows uses `ChoiceField` with `TERMINAL_ITEMS` (kept as is).
- `src/renderer/api/terminal.ts` `resolveTerminalCommand`: `return isLinux ? command : command || "powershell"`.
- `src/renderer/editors/browser/BrowserEditor.ts` `createNew`: `if (isWindows)` refuses an empty or non-existent Tor path
  with translated messages (`browserTorNeedsExe`, `browserTorExeNotFound`). Left alone (Concern 8).
- `PathField` (`sections/../fields/PathField.ts`) already exists, with the `createLibraryPathField` factory as the
  precedent for a preset. Its `clearTitle` default is the hard-coded `t("settings.removeVlcPath")`; the preset always passes
  `clearTitle`.
- All message keys needed already exist in `src/shared/i18n/en/settings.ts` (`vlcPathLabel`, `vlcExecutableLabel`,
  `torExeLabel`, `torExecutableLabel`, `removeVlcPath`, `removeTorExePath`, `removeTorExecutablePath`, `selectVlcExe`,
  `selectVlcExecutable`, `selectTorExe`, `selectTorExecutable`, `executableFiles`, `autoDetect`, `autoDetectTerminal`,
  `notConfiguredValue`, `terminalDescription`, `terminalLinuxDescription`, `groupTitleTerminal`).

## Owners and reused helpers (guardrail 4)

| New rule | Owner | Reuses |
|---|---|---|
| Find a configured or default external executable; validate a configured value | `src/main/external-executable.ts` `resolveExternalExecutable` + `ExternalExecutableLookup` backend (`external-executable-windows.ts`, `external-executable-linux.ts`), selected by `desktop.executableLookup` | `findLinuxExecutable` (stays the Linux lookup), `findWindowsExecutable` (moved to `external-executable-windows.ts`), `selectPlatformBackend`, `getPlatformFeature` |
| Spawn detached, resolve on `spawn` | `src/main/external-executable.ts` `launchDetached` | replaces the copies in `vlc-launcher.ts` and `linux-terminal-launcher.ts` |
| Tor / VLC specs and their error texts | `tor-executable.ts`, `vlc-launcher.ts` (each owns its spec and messages) | |
| Terminal platform behaviour and validation | `terminal-launcher.ts` (interface + selection), `terminal-launcher-windows.ts`, `terminal-launcher-linux.ts` | `selectPlatformBackend("terminal.launch", ...)` from US-2383 |
| `commandKind` | `terminal-startup-command.ts` (single copy) | the Linux backend adds only the alias rule on top |
| Per-platform setting text (label, empty text, dialog, comment, purpose, terminal help) | `src/renderer/api/external-executable-settings.ts` `EXTERNAL_EXECUTABLE_SETTINGS` | `MessageKey`, `isLinux` (read once here) |
| Browse + clear path field for a setting | `src/renderer/editors/settings/fields/ExecutablePathField.ts` `createExecutablePathField` | `PathField`, `appSettingsStore`, `api.showOpenFileDialog` |
| Store-bound command text field | `src/renderer/editors/settings/fields/CommandField.ts` | `SettingsStore`, `InputView` (pattern of `NumberField`) |
| Empty-terminal fallback | main `detectTerminal()` (the backend's `detect()`); the renderer fallback is deleted | |

## Implementation plan

Order: main first (steps 1-6, then `npm run typecheck`), then renderer (steps 7-13).

### Main

- [ ] **1. Create `src/main/external-executable.ts`.**

```ts
import { spawn } from "child_process";
import { selectPlatformBackend } from "../shared/platform-backend";
import { getPlatformFeature, type PlatformFeatureId } from "../shared/platform-features";
import { createLinuxExecutableLookup } from "./external-executable-linux";
import { createWindowsExecutableLookup } from "./external-executable-windows";

/** How one tool is found on each platform. A missing field means "no such lookup on that platform". */
export interface ExternalExecutableSpec {
    /** Names searched on PATH on Linux, in priority order. */
    linuxNames?: readonly string[];
    /** Windows: fixed install locations probed when nothing is configured. */
    windowsPaths?: readonly string[];
    /** Windows: command names probed with `where` when nothing is configured, in priority order. */
    windowsNames?: readonly string[];
    /** The feature that says this tool can be auto-detected here; default lookup is skipped when it is unavailable. */
    autoDetectFeature?: PlatformFeatureId;
}

export type ExternalExecutableResolution =
    | { found: true; executable: string }
    | { found: false; problem: "not-configured" | "not-found" | "configured-not-found" };
```

  - **Backend shape (executable lookup is one of the EPIC-246 concerns).** `external-executable.ts` declares the interface and
    selects it with the real US-2383 API (`src/shared/platform-backend.ts`: eager factories; the unsupported backend is a
    proxy whose every method throws `unsupported-platform` synchronously; backend interfaces are methods only):

```ts
export interface ExternalExecutableLookup {
    findConfigured(value: string): string | undefined;
    findDefault(spec: ExternalExecutableSpec): string | undefined;
    findName(spec: ExternalExecutableSpec): string | undefined; // the matching candidate NAME, for detection
    hasDefault(spec: ExternalExecutableSpec): boolean;          // does this platform have any default source for the spec
}
const lookup = selectPlatformBackend<ExternalExecutableLookup>("desktop.executableLookup", {
    win32: createWindowsExecutableLookup,
    linux: createLinuxExecutableLookup,
});
```
    The table is asked first, so the unsupported proxy is never called:

```ts
const lookupAvailable = getPlatformFeature("desktop.executableLookup").available;
export function resolveExternalExecutable(spec: ExternalExecutableSpec, configured: string): ExternalExecutableResolution {
    if (!lookupAvailable) return { found: false, problem: configured ? "configured-not-found" : "not-configured" }; // what an unsupported platform returned before
    if (configured) {
        const executable = lookup.findConfigured(configured);
        return executable ? { found: true, executable } : { found: false, problem: "configured-not-found" };
    }
    const canDetect = lookup.hasDefault(spec) && (!spec.autoDetectFeature || getPlatformFeature(spec.autoDetectFeature).available);
    if (!canDetect) return { found: false, problem: "not-configured" };
    const executable = lookup.findDefault(spec);
    return executable ? { found: true, executable } : { found: false, problem: "not-found" };
}
export function detectExternalExecutableName(spec: ExternalExecutableSpec): string | undefined {
    return lookupAvailable ? lookup.findName(spec) : undefined;
}
```
    `external-executable.ts` has no platform read. `launchDetached` is as follows:

```ts
export function launchDetached(executable: string, args: readonly string[], cwd?: string): Promise<void> {
    const proc = spawn(executable, [...args], { cwd, detached: true, stdio: "ignore" });
    return new Promise((resolve, reject) => {
        proc.once("spawn", () => { proc.unref(); resolve(); });
        proc.once("error", reject);
    });
}
```
  - **`src/shared/platform-features.ts`**: add id `"desktop.executableLookup"` to `PlatformFeatureId` and the table row
    `{ win32: true, linux: true, darwin: false, unsupported: false }`.
  - **`src/main/external-executable-windows.ts`** (new): `createWindowsExecutableLookup(): ExternalExecutableLookup` and the exported
    `findWindowsExecutable(command)` (body moved verbatim from `terminal-startup-command.ts`: path -> `path.resolve` +
    `fs.statSync(...).isFile()`; name -> `execFileSync("where", ...)`). `findConfigured = findWindowsExecutable`;
    `findDefault` = first of `spec.windowsPaths` with `fs.existsSync`, else first of `spec.windowsNames` with `findWindowsExecutable`;
    `findName` = first of `windowsNames` with `findWindowsExecutable`; `hasDefault` = `windowsPaths?.length || windowsNames?.length`.
  - **`src/main/external-executable-linux.ts`** (new, thin wrapper over `findLinuxExecutable`): `createLinuxExecutableLookup()`.
    `findConfigured = findLinuxExecutable`; `findName` = first of `spec.linuxNames` for which `findLinuxExecutable(name)` returns a path;
    `findDefault` = `findLinuxExecutable(findName(spec))` (the resolved path of that name); `hasDefault` = `linuxNames?.length`.
    `linux-executable-lookup.ts` is **not** folded in: `git-binary.ts` and `linux-browser-registration.ts` import it directly, so folding it would only add churn.

- [ ] **2. `src/main/tor-executable.ts`** — keep `resolveTorExecutable(configuredPath): { executable?, error? }` (tor-service.ts
  unchanged), drop `isLinux`, own the spec and the three texts:

```ts
// before
if (!isLinux) { return configuredPath ? { executable: configuredPath } : { error: "Tor is not configured: ..." }; }
if (!configuredPath) { const executable = findLinuxExecutable("tor"); return executable ? { executable } : { error: TOR_NOT_FOUND_MESSAGE }; }
const executable = findLinuxExecutable(configuredPath);
return executable ? { executable } : { error: `Tor executable not found or not executable: ${configuredPath}` };

// after
const TOR_SPEC: ExternalExecutableSpec = { linuxNames: ["tor"] }; // Windows: no default location, the user supplies tor.exe
export function resolveTorExecutable(configuredPath: string): { executable?: string; error?: string } {
    const resolved = resolveExternalExecutable(TOR_SPEC, configuredPath);
    if (resolved.found) return { executable: resolved.executable };
    switch (resolved.problem) {
        case "not-configured": return { error: "Tor is not configured: set tor.exe-path in Settings." };
        case "not-found": return { error: TOR_NOT_FOUND_MESSAGE };
        case "configured-not-found": return { error: `Tor executable not found or not executable: ${configuredPath}` };
    }
}
```
  `TOR_NOT_FOUND_MESSAGE` becomes module-private (no other importer).

- [ ] **3. `src/main/vlc-launcher.ts`** — delete `DEFAULT_VLC_PATHS` use, `resolveVlcPath`, the spawn copy and the `isLinux` import:

```ts
const VLC_NOT_FOUND_MESSAGE = "VLC not found. Please set the VLC path in Settings → Video Player.";
const VLC_SPEC: ExternalExecutableSpec = {
    linuxNames: ["vlc"],
    windowsPaths: ["C:\\Program Files\\VideoLAN\\VLC\\vlc.exe", "C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe"],
    autoDetectFeature: "media.vlcAutoDetect",
};
export function openInVlc(url: string, configuredPath?: string): Promise<void> {
    const resolved = resolveExternalExecutable(VLC_SPEC, configuredPath ?? "");
    if (!resolved.found) return Promise.reject(new Error(VLC_NOT_FOUND_MESSAGE));
    return launchDetached(resolved.executable, [url]);
}
```
  This wires `media.vlcAutoDetect` (the id gets its first reader; the table row is unchanged).

- [ ] **4. `src/main/terminal-startup-command.ts`** — it keeps the shared validators and becomes platform-free:
  - delete `findWindowsExecutable` (moved to `external-executable-windows.ts`), `validateStartupPlatform`,
    `validateWindowsStartupCwd`; drop the `execFileSync`, `path` and `isLinux`/`isWindows` imports (keep `fs`, `codedError`).
  - keep `commandKind(command)` as the single copy; keep `hasControlCharacters`, `powerShellEncodedCommand`,
    `posixInteractiveCommand`, `validateTerminalArgv/Shell/Cwd` and the types. Add the shared request type:

```ts
export interface TerminalRequest { cwd: string; argv?: string[]; shell?: TerminalShell }
```

- [ ] **5. Terminal backend files.**
  - **`src/main/terminal-launcher.ts`** (owner) declares the interface, selects once, exposes the same two public exports
    plus the shared validator:

```ts
export interface TerminalLauncherBackend {
    /** The command to store when `terminal.command` is empty; "" when no terminal is installed. */
    detect(): string;
    /** Platform rules for a request whose cwd, argv and shell already passed the shared checks. Throws coded errors. */
    validateStartup(request: TerminalRequest): void;
    /** Opens the terminal; resolves once it started. */
    open(request: TerminalRequest, command: string): Promise<void>;
}

const backend = selectPlatformBackend<TerminalLauncherBackend>("terminal.launch", {
    win32: createWindowsTerminalLauncher,
    linux: createLinuxTerminalLauncher,
});

export function detectTerminal(): string { return backend.detect(); }

/** Shared checks plus the platform's startup rules; the board RPC and `openTerminalAt` both call this. */
export function validateTerminalRequest(request: { cwd: unknown; argv?: unknown; shell?: unknown }): TerminalRequest {
    const cwd = validateTerminalCwd(request.cwd);
    const argv = validateTerminalArgv(request.argv);
    const shell = validateTerminalShell(request.shell);
    const validated: TerminalRequest = { cwd, ...(argv ? { argv } : {}), ...(shell ? { shell } : {}) };
    backend.validateStartup(validated);
    return validated;
}

export async function openTerminalAt(dirPath: string, command: string, request?: { argv?: unknown; shell?: unknown }): Promise<void> {
    await backend.open(validateTerminalRequest({ cwd: dirPath, argv: request?.argv, shell: request?.shell }), command);
}
```
    (Slot factories are the two `create...` functions; US-2383 decides lazy vs eager and this file just calls the helper at module level, like `clip-service.ts` would. The file no longer imports `isLinux` / `isWindows`.)
  - **`src/main/terminal-launcher-windows.ts`** (new): `export function createWindowsTerminalLauncher(): TerminalLauncherBackend`.
    Move verbatim from `terminal-launcher.ts`: the Windows part of `openTerminalAt` (everything after the `isLinux`
    early return, now `open`), `quoteWindowsArgument`, `serializeStartupArguments`, `openWindowsTerminal`. Then:
    - imports `findWindowsExecutable` and `resolveExternalExecutable`: the first from `./external-executable-windows`, the second from `./external-executable`.
    - `detect()`: `["pwsh", "powershell"].find((name) => findWindowsExecutable(name)) ?? "cmd"`
      (replaces `commandExists` + its `execFileSync("where")`; same names, same final `cmd` fallback).
    - `validateStartup({ cwd, argv })`: `if (argv && (cwd.includes('"') || cwd.includes("%"))) throw codedError("invalid-argument", 'Windows startup commands do not support cwd paths containing " or %.')` (the old `validateWindowsStartupCwd` text, without the inner `isWindows`).
    - `open({ cwd, argv, shell }, command)`: body as today, `terminalExecutable` resolved with
      `resolveExternalExecutable(WINDOWS_TERMINAL_SPEC, command)` (`{ windowsNames: ["pwsh", "powershell"] }`; a miss throws
      the same `codedError("not-found", \`Terminal executable not found: ${command}\`)`); shell names keep
      `findWindowsExecutable(shell)`. Imports `commandKind`, `hasControlCharacters`, `powerShellEncodedCommand` from
      `terminal-startup-command.ts`.
  - **`src/main/terminal-launcher-linux.ts`** (rename: `git mv src/main/linux-terminal-launcher.ts src/main/terminal-launcher-linux.ts`),
    `export function createLinuxTerminalLauncher(): TerminalLauncherBackend`:
    - one list instead of three literals: `const SUPPORTED_VARIANTS = ["ptyxis", "gnome-terminal", "kgx", "konsole", "xfce4-terminal", "xterm"] as const;`
      and `const TERMINAL_SPEC: ExternalExecutableSpec = { linuxNames: ["x-terminal-emulator", ...SUPPORTED_VARIANTS] };`
    - `detect()` = `detectExternalExecutableName(TERMINAL_SPEC) ?? ""` (same candidate order as today).
    - `validateStartup({ shell })`: `if (shell && shell !== "default") throw codedError("unsupported-platform", \`The ${shell} shell selector is available only on Windows.\`)` (old text).
    - `open({ cwd, argv }, command)`: `resolveExternalExecutable(TERMINAL_SPEC, command)`; on a miss
      `throw new Error(\`Terminal executable not found or not executable: ${command || "(empty)"}\`)`; kind =
      `linuxTerminalVariant(executable, command)`, which is `commandKind(executable)` from `terminal-startup-command.ts`
      plus the existing `x-terminal-emulator` alias rule (`SUPPORTED_VARIANTS.find(...) ?? ""`); the rest of the argument
      building is unchanged; the final spawn is `return launchDetached(executable, args, cwd)`.
      `validateTerminalCwd` is no longer called here (the owner validates once).
  - Unsupported platform: nothing to write. `selectPlatformBackend` returns the unsupported backend and every method throws
    `codedError("unsupported-platform", featureUnavailableReason("terminal.launch"))`.

- [ ] **6. `src/main/board-host/rpc/terminal.ts`** — fold the two platform checks into `validateTerminalRequest`:

```ts
// before
const cwd = validateTerminalCwd(request.cwd);
const argv = validateTerminalArgv(request.argv);
const shell = validateTerminalShell(request.shell);
validateStartupPlatform(shell);
if (isWindows && argv) validateWindowsStartupCwd(cwd);
return { cwd, ...(argv ? { argv } : {}), ...(shell ? { shell } : {}) };
// after (validateRequest keeps the plain-object / allowed-keys checks, then:)
return validateTerminalRequest(request);        // returns BoardOpenTerminalRequest-compatible { cwd, argv?, shell? }
```
  and in `handle`, after `requireExecutionGrant(entry)` replace `validateTerminalCwd(request.cwd); if (isWindows && request.argv) validateWindowsStartupCwd(request.cwd);` with
  `validateTerminalRequest(request);`. Remove the `isWindows` import and the now-unused `validateStartupPlatform` /
  `validateTerminalArgv` / `validateTerminalCwd` / `validateTerminalShell` / `validateWindowsStartupCwd` imports. Keep the
  `ENOENT` mapping and `asBoardRpcError`. The result type must stay assignable to `BoardOpenTerminalRequest`
  (`src/ipc/board-bridge/port-protocol.ts`); if `TerminalRequest.shell` is wider, narrow it there, not with a cast.

### Renderer

- [ ] **7. Create `src/renderer/api/external-executable-settings.ts`** (next to `settings-schema.ts`; imports only
  `import type { MessageKey } from "../../shared/i18n/en"` and `isLinux` from `../../shared/platform`, so
  `settings-schema.ts` can import it without a cycle). Shape:

```ts
type Platform = "win32" | "linux";
interface PathSettingText {
    fieldLabelKey: MessageKey; emptyTextKey: MessageKey; removeLabelKey: MessageKey;
    dialog: { titleKey: MessageKey; filter?: { nameKey: MessageKey; extensions: readonly string[] } };
    comment: string;   // settings-file comment (one string, "\n" separated, as today)
    purpose: string;   // settings-catalog row purpose
}
interface CommandSettingText {
    fieldLabelKey: MessageKey; emptyTextKey: MessageKey;
    comment: string; purpose: string;
    sectionDescription: string;                          // settings-catalog section description
    helpKey: MessageKey;                                 // section header help
    entry: "choice-list" | "command-text";               // which control TerminalSection builds
}
export const EXTERNAL_EXECUTABLE_SETTINGS = {
    "tor.exe-path": { win32: { ...PathSettingText }, linux: { ...PathSettingText } },
    "vlc-path": { win32: {...}, linux: {...} },
    "terminal.command": { win32: { ...CommandSettingText }, linux: { ...CommandSettingText } },
} as const satisfies { [id: string]: Record<Platform, unknown> };

const platformKey: Platform = isLinux ? "linux" : "win32"; // the one platform ternary for these settings (Concern 9)
export function externalExecutableSetting<K extends keyof typeof EXTERNAL_EXECUTABLE_SETTINGS>(id: K): (typeof EXTERNAL_EXECUTABLE_SETTINGS)[K][Platform] {
    return EXTERNAL_EXECUTABLE_SETTINGS[id][platformKey];
}
```
  Values are exactly today's, moved verbatim (no new wording, no new message keys):

  | Setting | Platform | fieldLabelKey | emptyTextKey | removeLabelKey | dialog title / filter |
  |---|---|---|---|---|---|
  | `tor.exe-path` | win32 | `settings.torExeLabel` | `settings.notConfiguredValue` | `settings.removeTorExePath` | `settings.selectTorExe` / `settings.executableFiles` + `["exe"]` |
  | `tor.exe-path` | linux | `settings.torExecutableLabel` | `settings.autoDetect` | `settings.removeTorExecutablePath` | `settings.selectTorExecutable` / none |
  | `vlc-path` | win32 | `settings.vlcPathLabel` | `settings.autoDetect` | `settings.removeVlcPath` | `settings.selectVlcExe` / `settings.executableFiles` + `["exe"]` |
  | `vlc-path` | linux | `settings.vlcExecutableLabel` | `settings.autoDetect` | `settings.removeVlcPath` | `settings.selectVlcExecutable` / none |
  | `terminal.command` | win32 | `settings.groupTitleTerminal` (aria) | `settings.autoDetectTerminal` | - | - (`entry: "choice-list"`, `helpKey: "settings.terminalDescription"`, section description "Choose the command used by Open Terminal here.") |
  | `terminal.command` | linux | `settings.groupTitleTerminal` (aria) | `settings.autoDetect` | - | - (`entry: "command-text"`, `helpKey: "settings.terminalLinuxDescription"`, section description "Choose the executable used by Open Terminal here.") |

  `comment` and `purpose` strings are copied from the current `settings-schema.ts` ternaries and the `settings-catalog.ts`
  rows (the three Tor, three VLC, two terminal comment texts and the six purposes), character for character.

- [ ] **8. `src/renderer/api/settings-schema.ts`** — the three rows read the descriptor; drop `import { isLinux }` (no other use):

```ts
// before
"tor.exe-path": { default: "", comment: isLinux ? "Tor executable path ... " : "Absolute path to tor.exe ..." },
// after
"tor.exe-path": { default: "", comment: externalExecutableSetting("tor.exe-path").comment },
"vlc-path": { default: "", comment: externalExecutableSetting("vlc-path").comment },
"terminal.command": { default: "", comment: externalExecutableSetting("terminal.command").comment },
```

- [ ] **9. `src/renderer/editors/settings/settings-catalog.ts`** — only the terminal, VLC and Tor lines:
  - `SETTINGS_SECTION_HEADER_METADATA.terminal.helpKey`: `isLinux ? ... : ...` -> `externalExecutableSetting("terminal.command").helpKey`.
  - terminal section: `description: externalExecutableSetting("terminal.command").sectionDescription`; row
    `purpose: externalExecutableSetting("terminal.command").purpose`.
  - `vlc-path` row and `tor.exe-path` row: `purpose: externalExecutableSetting("<id>").purpose`.
  - Leave the `isLinux` import and the `default-browser` ternaries alone (US-2384 removes them; whichever of US-2384 and
    this task lands last removes the import if no use is left).

- [ ] **10. Create `src/renderer/editors/settings/fields/ExecutablePathField.ts`** (factory in the style of
  `createLibraryPathField` in `PathField.ts`; replaces `handleBrowseVlc`, `handleBrowseTorExe`, `handleClearTorExe`):

```ts
export function createExecutablePathField(config: {
    id: "tor.exe-path" | "vlc-path";
    host?: HTMLDivElement;
    onError?: PathFieldProps["onError"];
}): PathField {
    const text = externalExecutableSetting(config.id);
    return new PathField({
        store: appSettingsStore as SettingsStore<string>,
        variant: "link-or-placeholder",
        id: config.id,
        title: t(text.fieldLabelKey),
        emptyText: t(text.emptyTextKey),
        browse: async () => {
            const { titleKey, filter } = text.dialog;
            const result = await api.showOpenFileDialog({
                title: t(titleKey),
                ...(filter ? { filters: [{ name: t(filter.nameKey), extensions: [...filter.extensions] }] } : {}),
            });
            if (result?.[0]) settings.set(config.id, result[0]);
        },
        clear: () => settings.set(config.id, ""),
        clearLabel: t(text.removeLabelKey),
        clearTitle: t(text.removeLabelKey),
        showPathTitle: true,
        host: config.host,
        fallback: "",
        onError: config.onError,
    });
}
```

- [ ] **11. Create `src/renderer/editors/settings/fields/CommandField.ts`** — a store-bound text field modelled on
  `NumberField` (`InputView`, `store.get` / `store.subscribe`, draft committed on blur or Enter through `store.set`).
  Props: `store: SettingsStore<string>`, `id`, `ariaLabel`, `placeholder`, `name?`, `width?`, `onError?`. The same
  `settings-store.ts` `appSettingsStore` is passed by the section.

- [ ] **12. Section views.**
  - `VideoPlayerSection.ts`: `settingsFieldLabel(t(externalExecutableSetting("vlc-path").fieldLabelKey))` +
    `this.child(createExecutablePathField({ id: "vlc-path" }))`; delete `handleBrowseVlc`, the `isLinux`, `api` and
    `PathField` imports (`settings`, `t`, `settingRange`, `PortField` stay).
  - `BrowserProfilesSection.ts` `TorProfileRowView.onMount`: label from `externalExecutableSetting("tor.exe-path").fieldLabelKey`;
    `const exePath = this.child(createExecutablePathField({ id: "tor.exe-path", host: exeTarget, onError: (_operation, error) => { throw error; } }));`
    (the existing `onError` is kept to preserve behavior); remove `import { isLinux }`.
  - `BrowserProfilesSectionModel.ts`: delete `handleBrowseTorExe`, `handleClearTorExe`, and `import { isLinux }`
    (`api`, `settings`, `t` are still used by `browseBookmarksFile` and the other handlers).
  - `TerminalSection.ts`: build from the descriptor, one store for both controls:

```ts
// before: if (isLinux) { hand-rolled InputView + settings.watch } else { ChoiceField(TERMINAL_ITEMS) }
// after
const text = externalExecutableSetting("terminal.command");
const field = text.entry === "command-text"
    ? new CommandField({ store: appSettingsStore as SettingsStore<string>, id: "terminal.command",
                         ariaLabel: t(text.fieldLabelKey), placeholder: t(text.emptyTextKey) })
    : new ChoiceField({ store: appSettingsStore as SettingsStore<string>, id: "terminal.command",
                        items: TERMINAL_ITEMS.map((item) => ({ value: item.value, label: t(item.key) })),
                        ariaLabel: t(text.fieldLabelKey), keepUnknownValue: true });
host.append(this.child(field).root); field.mount();
```
    `TERMINAL_ITEMS` (the Windows choice list) is unchanged. Remove the `isLinux`, `settings`, `InputView` imports.
    (Keep `this.child(...)` / `mount()` order as the file does today.)

- [ ] **13. `src/renderer/api/terminal.ts`** — the fallback gets one owner, the main `detect()`:

```ts
// before
return isLinux ? command : command || "powershell";
// after
return command;
```
  Remove the `isLinux` import. Why this is behavior-neutral: on Windows `detectTerminal()` ends with `cmd` and never
  returns `""`, so `|| "powershell"` was never reached on a supported Windows; on Linux the old code already returned the
  possibly-empty command and main rejected it with `Terminal executable not found or not executable: (empty)`.

- [ ] **14. Verify** — `npm run typecheck` (strict gate included), `npm run lint`, `npm run i18n:check` (no catalog change
  expected). Manual (Windows, running Persephone): Settings -> General -> Terminal choice list unchanged; Open Terminal
  here from a folder menu (default `pwsh`/`powershell`/`cmd`, and `wt`); a board `openTerminal` with `argv`; Settings ->
  Editors -> Video Player: browse/clear VLC, empty path opens a video in VLC; Settings -> Browser -> Tor row: browse/clear,
  start a Tor page with a valid path, with a bad path (new refusal text, Concern 1) and with an empty path. If the Ubuntu VM
  is up (one check at a time, per the project's memory limits): terminal text field, VLC and Tor auto-detect.

## Concerns (resolved)

1. **Windows Tor does not validate the configured path; Linux does. Decision: validate on both.** A configured Windows
   value is resolved by `findWindowsExecutable` (stat for a path, `where` for a bare name), the same lookup the Windows
   terminal already used. Reasons: the renderer already refuses a missing Tor exe for browser pages (`BrowserEditor.createNew`),
   but `node-fetch.ts` `acquireTorRoute` and any caller of the Tor IPC skip that check, and a spawn failure there reports
   a low-level error; one validation in main covers every entry. Visible change: a missing configured `tor.exe` now
   returns `Tor executable not found or not executable: <path>` (the Linux text) from `startForPartition` / `acquireFetch`
   instead of the sidecar's spawn error. The "not configured" text for an empty Windows path is unchanged.
2. **VLC configured path was never validated (either platform).** It is now validated like the other tools; a configured
   value that does not exist returns the existing `VLC not found. Please set the VLC path in Settings → Video Player.`
   instead of a spawn `ENOENT`. A VLC that spawn could start also passes the check, so no working setup changes. Empty
   behavior is unchanged: Linux PATH search for `vlc`, Windows the two `Program Files` paths.
3. **Windows terminal launch does not use `launchDetached`.** It resolves on the `cmd` process `exit` with verbatim
   arguments and `windowsHide` (a console app launched `detached` gets no console). Forcing it through the helper would
   change timing and quoting; it stays in `terminal-launcher-windows.ts`.
4. **One unsupported behavior for the terminal.** On a platform where `terminal.launch` is false (macOS, unknown), every
   backend method throws `unsupported-platform` with `featureUnavailableReason("terminal.launch")` (`Terminal ... Not
   available on <platform>` style English from the table). Before, `detectTerminal` returned `""` and a plain
   `openTerminalAt` returned silently; the board RPC threw `Opening terminals is unsupported on this platform.` and the
   Linux-only text `The <shell> shell selector is available only on Windows.` is kept verbatim. The change is unreachable
   from the UI: menus gate on the table (`item-menus.ts`, `menu-bar-folder-ui.ts`) and Persephone ships no macOS build.
   MCP/board error text on an unsupported platform changes to the table reason. No translated UI shows it (invariant 6).
5. **Linux terminal text field now commits on blur or Enter** (store-bound `CommandField`, like `NumberField`), not on
   every keystroke as the hand-rolled input did. Writing a settings file on each keystroke persisted half-typed commands
   and could be used by a concurrent Open Terminal. The stored value format is unchanged.
6. **The terminal is not a browse field.** On Linux the value is a name or path typed by the user (`gnome-terminal`), so
   it gets `CommandField`, not `ExecutablePathField`. The review's "three browse handlers" are really two (VLC, Tor);
   the third setting is the terminal field.
7. **Empty terminal command in the backends.** `resolveExternalExecutable(TERMINAL_SPEC, "")` auto-detects, while the old
   code failed with `(empty)`. Unreachable through Persephone: the renderer always resolves the command first
   (`resolveTerminalCommand` stores the detected one). The Linux error text for a miss keeps `(empty)`.
8. **`BrowserEditor.createNew` keeps its `isWindows` Tor check.** It produces translated refusals before a page is created,
   and on Linux a bare `tor` is valid (PATH), so a renderer-side exists check cannot be shared. It is a documented
   allowlist entry for US-2389 (reason: translated pre-check, main owns the real validation). Not changed here.
9. **Per-platform descriptor selection.** `externalExecutableSetting(id)` is one lookup on `platformKey`
   (`isLinux ? "linux" : "win32"` once, in the descriptor module). No view branches on the platform. That ternary needs
   a stated reason for US-2389's rule: "the descriptor module is the renderer's platform-keyed text table".
   `src/main/external-executable.ts` has no platform read: the lookup is a backend selected by `desktop.executableLookup`.
10. **`commandKind` single owner.** `terminal-startup-command.ts` keeps it. The Linux copy used `path.basename`; the
    shared one splits on `\` and `/` too. A Linux executable name containing a backslash would differ; that is not a
    realistic terminal name (`findLinuxExecutable` returns a real path).
11. **Shared file `settings-catalog.ts`** is also edited by US-2383 (`requiresFeature`) and US-2384 (default-browser).
    This task touches only the terminal, VLC and Tor lines, so the three edits do not overlap; the `isLinux` import goes
    when the last of US-2384 and this task lands.
12. **Slot timing and sync throws.** US-2383's `selectPlatformBackend` runs the factory eagerly and its unsupported proxy throws
    synchronously. Both selections (`terminal.launch`, `desktop.executableLookup`) are module-level. `openTerminalAt` is `async`, so a
    throw becomes a rejection; `detectTerminal` and `validateTerminalRequest` throw synchronously and their callers (async IPC
    handler, board RPC try/catch region) already tolerate that. `resolveExternalExecutable` never calls the unsupported proxy.
13. **`BOARD_BRIDGE_VERSION`:** no `window.persephone` change.
14. **English catalog messages:** none added, changed or removed (every key in the descriptor exists). No translation work.
15. **Sync `where` on Windows Tor acquire:** only a bare configured name runs `where` (about tens of ms, per fetch lease);
    an absolute path is a single `statSync`.

## Acceptance criteria

- [ ] `src/main/external-executable.ts` exists with `resolveExternalExecutable`, `detectExternalExecutableName`,
  `launchDetached` and no platform read; the lookup is selected with `selectPlatformBackend("desktop.executableLookup", ...)` and lives in
  `external-executable-windows.ts` / `external-executable-linux.ts` (feature id added); `tor-executable.ts`, `vlc-launcher.ts` and both terminal backends use it;
  no other file contains a detached-spawn-and-resolve-on-`spawn` copy; `findLinuxExecutable` is still the Linux lookup.
- [ ] No `isLinux` / `isWindows` in `tor-executable.ts`, `vlc-launcher.ts`, `terminal-launcher.ts`,
  `terminal-startup-command.ts`, `board-host/rpc/terminal.ts`, `terminal.ts` (renderer), `TerminalSection.ts`,
  `VideoPlayerSection.ts`, `BrowserProfilesSection.ts`, `BrowserProfilesSectionModel.ts`, `settings-schema.ts`.
  `settings-catalog.ts` has none for terminal/VLC/Tor.
- [ ] `terminal-launcher.ts` declares `TerminalLauncherBackend` and selects with `selectPlatformBackend("terminal.launch", ...)`;
  `terminal-launcher-windows.ts` and `terminal-launcher-linux.ts` exist; `linux-terminal-launcher.ts` is gone with no
  dangling import; `commandKind` exists once; `validateStartupPlatform` and `validateWindowsStartupCwd` are gone.
- [ ] `media.vlcAutoDetect` is read by `vlc-launcher.ts` (via `autoDetectFeature`).
- [ ] `EXTERNAL_EXECUTABLE_SETTINGS`, `createExecutablePathField` and `CommandField` exist; the three settings'
  comments, catalog purposes, labels, dialogs and the terminal help read the descriptor; the Linux terminal field binds
  through `appSettingsStore`.
- [ ] Invariant 2: keys `tor.exe-path`, `vlc-path`, `terminal.command`, stored values and the Windows `TERMINAL_ITEMS` list are
  unchanged. Settings-file comments and catalog purposes are character-identical on both platforms.
- [ ] Error texts are unchanged except those listed in Concerns 1, 2 and 4.
- [ ] `npm run typecheck`, `npm run lint` and `npm run i18n:check` pass; manual checks in step 14 done.

## Files changed

| File | Change |
|---|---|
| `src/main/external-executable.ts` | New: spec type, `ExternalExecutableLookup`, selection by `desktop.executableLookup`, `resolveExternalExecutable`, `detectExternalExecutableName`, `launchDetached` |
| `src/main/external-executable-windows.ts` | New: Windows lookup + `findWindowsExecutable` (moved) |
| `src/main/external-executable-linux.ts` | New: thin Linux lookup over `findLinuxExecutable` |
| `src/shared/platform-features.ts` | Add feature id `desktop.executableLookup` (win32/linux true, darwin/unsupported false) |
| `src/main/tor-executable.ts` | Uses the resolver; owns the Tor spec and three texts; no `isLinux` |
| `src/main/vlc-launcher.ts` | Uses resolver + `launchDetached`; wires `media.vlcAutoDetect` |
| `src/main/terminal-launcher.ts` | Interface, `selectPlatformBackend`, `validateTerminalRequest`; Windows body removed |
| `src/main/terminal-launcher-windows.ts` | New: Windows backend (moved code) |
| `src/main/terminal-launcher-linux.ts` | Renamed from `linux-terminal-launcher.ts`; backend factory, one variant list, `launchDetached` |
| `src/main/terminal-startup-command.ts` | Loses platform validators and `findWindowsExecutable`; keeps the single `commandKind`; adds `TerminalRequest` |
| `src/main/board-host/rpc/terminal.ts` | Calls `validateTerminalRequest`; no platform import |
| `src/renderer/api/external-executable-settings.ts` | New: `EXTERNAL_EXECUTABLE_SETTINGS`, `externalExecutableSetting` |
| `src/renderer/api/settings-schema.ts` | Three comments read the descriptor; `isLinux` import removed |
| `src/renderer/editors/settings/settings-catalog.ts` | Terminal help/description/purpose, VLC and Tor purposes read the descriptor |
| `src/renderer/editors/settings/fields/ExecutablePathField.ts` | New: `createExecutablePathField` |
| `src/renderer/editors/settings/fields/CommandField.ts` | New: store-bound command text field |
| `src/renderer/editors/settings/sections/VideoPlayerSection.ts` | Uses the factory; `handleBrowseVlc` removed |
| `src/renderer/editors/settings/sections/BrowserProfilesSection.ts` | Tor row uses the factory |
| `src/renderer/editors/settings/sections/BrowserProfilesSectionModel.ts` | `handleBrowseTorExe`, `handleClearTorExe` removed |
| `src/renderer/editors/settings/sections/TerminalSection.ts` | Descriptor-driven control; Linux input goes through the store |
| `src/renderer/api/terminal.ts` | Fallback ternary removed |
| Docs at epic close (`/document`) | `doc/architecture/key-files.md` (terminal launcher row, executable lookup row), `doc/architecture/folder-structure.md` (`linux-terminal-launcher.ts` entry, new files) |

## Files that need no change

- `src/main/linux-executable-lookup.ts` (stays the Linux lookup; `git-binary.ts` and `linux-browser-registration.ts` also use it).
- `src/main/tor-service.ts` (same `resolveTorExecutable` signature and result shape).
- `src/ipc/main/shell-handlers.ts`, `src/ipc/main/media-handlers.ts`, `src/ipc/contracts/shell.ts`, `src/ipc/contracts/media.ts`
  (same exported names and signatures).
- `src/main/git-binary.ts` (its private `findWindowsExecutable` is a different function).
- `src/main/linux-executable-lookup.ts` is unchanged and not folded in (other importers: `git-binary.ts`, `linux-browser-registration.ts`).
- `src/renderer/editors/browser/BrowserEditor.ts`, `BrowserTorModel.ts`, `src/renderer/api/node-fetch.ts`
  (callers of `tor.exe-path`; Concern 8).
- `src/renderer/components/tree-provider/item-menus.ts`, `src/renderer/ui/sidebar/menu-bar-folder-ui.ts` (already gate on the table).
- `src/renderer/editors/settings/fields/PathField.ts`, `ChoiceField.ts`, `NumberField.ts`, `settings-store.ts`.
- `src/shared/i18n/en/*` and every `assets/languages/*.lang.json` (no message changes).
- `DefaultBrowserSection.ts`, board shortcut, tray, clipboard, file-access (other EPIC-246 tasks).
