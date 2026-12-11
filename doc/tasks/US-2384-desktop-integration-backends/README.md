# US-2384: Default-browser and board-shortcut backends, one desktop-entry writer

**Epic:** [EPIC-246](../../epics/EPIC-246.md) (Per-concern platform backends)
**Findings:** PLT-1, PLT-3 (last bullet), PLT-10 of [area report 07](../../reviews/refactoring-2026-12/07-platform-shell.md)
**Depends on:** US-2383 (`selectPlatformBackend`, `featureUnavailableReason`). This plan assumes the API in the epic
Design section, and does not re-specify it.

## Goal

Give the default-browser registration and the board shortcut the backend shape `clip-service.ts` has (an interface in
the owner, a `*-windows.ts` and a `*-linux.ts` implementation, selected by feature id), write each per-platform rule
once (shortcut extension, board launch arguments, desktop-entry text, session-lock sample, default-browser labels), and
keep every written string byte-identical.

## Background

### Today

- `src/main/browser-registration.ts` holds the Windows bodies inline (`regAdd`, `regDelete`, `regDeleteValue`,
  `regQuery`, `shellNotify`, the `ms-settings:` launch) and starts every public function with `if (isLinux) return
  ...Linux...(); if (!isWindows) throw / return false / return;`. Unsupported behaviour: `register` / `unregister`
  throw, `isRegistered` returns `false`, `openDefaultAppsSettings` returns. The profile guard
  (`if (applicationProfileName()) throw new Error(t("settings.profileBrowserRegistration"))`) is written in four places:
  Windows `register` and `unregister`, Linux `register` and `unregister`.
- `src/main/linux-browser-registration.ts` writes the handler entry by hand (`[Desktop Entry]`, `Type`, `NoDisplay`,
  `Name`, `Exec=${exec} %u`, `MimeType`) and `isLinuxDefaultBrowserSelected` resolves `xdg-settings` twice (once inside
  `run()`, once with `findLinuxExecutable`).
- `src/main/linux-board-shortcut.ts` writes the board launcher entry by hand and builds the `--board=<root>` /
  `--profile=<name>` / `--profile-dir=<dir>` array itself.
- `src/main/board-window-identity.ts` `createBoardShortcut` validates the request, then `if (isLinux) return
  createLinuxBoardShortcut(...)`, otherwise writes the `.lnk` inline (icon, `shell.writeShortcutLink`, read-back
  verification). The Windows launch string `--board "<root>" --profile <name> --profile-dir "<dir>"` is built from
  `boardRootForLaunchArgs` + `boardProfileArgument()` here (`.lnk` args) and twice in `src/main/open-window.ts`
  (`setAppDetails.relaunchCommand`, in `updateBoardIdentity` and in the constructor).
- The extension rule `isLinux ? ".desktop" : ".lnk"` exists in `board-window-identity.ts` (`createBoardShortcut`),
  `src/renderer/editors/board/board-shortcut.ts` (hard-coded `.lnk` / `["lnk"]` plus the Linux options file) and
  `src/renderer/scripting/ai-vision/namespaces/boards.ts` (`boardShortcutExtension`).
- `src/main/desktop-awareness.ts` imports `isSessionLocked` from `desktop-awareness-linux.ts` and calls it on every
  platform for the initial value (Windows and macOS included); only the 2-second poller is Linux-specific.
- `DefaultBrowserSection.ts` (`DefaultBrowserStatusView.onMount`) and `settings-catalog.ts` (`SETTINGS_SECTION_HEADER_METADATA["default-browser"].helpKey`
  and `SETTINGS_CATALOG` default-browser `description`) pick Linux or Windows wording with `isLinux`.

### Callers checked (feature-table question for unsupported behaviour)

- IPC: `src/ipc/main/app-handlers.ts` forwards the four functions (`registerAsDefaultBrowser`, `unregisterAsDefaultBrowser`,
  `isRegisteredAsDefaultBrowser`, `openDefaultAppsSettings`). Contract: `src/ipc/contracts/app.ts`.
- Renderer: only `DefaultBrowserSection.ts`. Its `onMount` returns before any API call when
  `getPlatformFeature("desktop.defaultBrowser").available` is false, so no caller relies on `isRegistered` returning
  `false` on an unsupported platform (macOS). `openDefaultAppsSettings` is called only from the Windows-only button.
  No MCP / ai-vision / script caller exists (grep of `src` for the four names).
- Board shortcut: `createBoardShortcut` is reached from `src/ipc/main/window-handlers.ts` only; the renderer
  (`createBoardShortcutCore`) checks `getPlatformFeature("desktop.boardShortcut")` first and throws the reason.

So making unsupported platforms throw `unsupported-platform` from every method changes nothing a caller can observe:
the feature table already gates all callers.

### Existing helpers reused (guardrail 4)

| Rule | Owner (after this task) | Existing helper reused |
|------|-------------------------|------------------------|
| Which backend runs on this OS; unsupported behaviour | `selectPlatformBackend` (`src/shared/platform-backend.ts`, US-2383) | feature ids `desktop.defaultBrowser`, `desktop.boardShortcut` already in `platform-features.ts` |
| Default-profile-only registration guard | `src/main/browser-registration.ts` | `applicationProfileName()`, `t("settings.profileBrowserRegistration")` |
| Launcher executable path | new `src/main/launcher-path.ts` | moved verbatim from `browser-registration.ts` |
| Board shortcut extension | `src/shared/platform.ts` `boardShortcutExtension` | sits next to `helperExecutableName` |
| Board launch arguments | `src/main/board-window-identity.ts` `boardLaunchArguments` | `applicationProfileName()`, `applicationProfileDirectory()`, `boardRootForLaunchArgs` |
| Desktop-entry text | `src/main/linux-desktop-entry.ts` `formatDesktopEntry` | `serializeDesktopEntryValue`, `serializeDesktopExec(args, "%u")`, `linuxDesktopInvocation` |
| Board shortcut validation (extension, parent, overwrite, icon) | new owner `src/main/board-shortcut.ts` | moved verbatim from `createBoardShortcut` |
| Session-lock sample | `DesktopAwarenessService` | `powerMonitor.getSystemIdleState` |
| Default-browser per-platform labels | new `src/renderer/editors/settings/default-browser-descriptor.ts` | `supportedPlatform` from `shared/platform.ts` |

## Implementation plan

Selection timing (decided here; US-2383 allows either): selection runs at module load of each owner. The slot
factories (`createWindowsBrowserRegistration`, ...) only construct a small object of closures and do no I/O, so eager
selection costs nothing, and a table/backend mismatch then fails at startup (the epic's "found at module load").

### 1. `src/shared/platform.ts`: `boardShortcutExtension`

After `helperExecutableName`:

```ts
/** Board shortcut file extension: a `.desktop` launcher on Linux, a `.lnk` shortcut elsewhere. */
export const boardShortcutExtension: ".desktop" | ".lnk" = isLinux ? ".desktop" : ".lnk";
```

(macOS gets `.lnk` exactly as today; the feature table disables the feature there.)

- [ ] `src/renderer/scripting/ai-vision/namespaces/boards.ts`: delete `import { isLinux } ...` and
  `const boardShortcutExtension = isLinux ? ".desktop" : ".lnk";`; add
  `import { boardShortcutExtension } from "../../../../shared/platform";`. Keep
  `boardShortcutPlatformLabel = boardShortcutExtension === ".desktop" ? ... : ...` unchanged (it derives from the
  extension constant, not from a platform check, and the descriptor text is agent-facing copy).
- [ ] `src/renderer/editors/board/board-shortcut.ts`: import `boardShortcutExtension` from
  `../../../shared/platform` (the file already imports `isLinux` from there). In the non-Linux arm:

```ts
// before
defaultPath: fpJoin(root, `${fileName}.lnk`),
filters: [{ name: t("shell.boardShortcutFileType"), extensions: ["lnk"] }],
// after
defaultPath: fpJoin(root, `${fileName}${boardShortcutExtension}`),
filters: [{ name: t("shell.boardShortcutFileType"), extensions: [boardShortcutExtension.slice(1)] }],
```

  The `isLinux ? await getLinuxBoardShortcutDialogOptions(fileName) : {...}` branch stays: the Linux arm discovers the
  XDG applications folder asynchronously and uses a different file-type label, so it is dialog-option content, not an
  extension rule. That `isLinux` use is one of the stated-reason exceptions US-2389 allowlists (see Concerns 6).
  `linux-board-shortcut-options.ts` keeps its literal `.desktop` (a Linux-only file).

### 2. Board launch arguments (`src/main/board-window-identity.ts`)

One array, in the separate-token form `parseLaunchArguments` / `launchOperands` already read; each platform renders it.
This is the smallest shared rule that reproduces both syntaxes byte-identically: the array holds `flag, value` pairs
(not `--flag=value` and not quoted), the Windows renderer quotes and normalizes path values, the Linux renderer attaches
`=`.

```ts
/** Board root plus the profile options, as `flag, value` pairs. Platforms render these (Windows: quoted command
 *  line; Linux: `--flag=value` desktop-entry arguments). `directory` implies `name` (parseApplicationProfile). */
export function boardLaunchArguments(boardRoot: string): string[] {
    const args = ["--board", path.resolve(boardRoot)];
    const name = applicationProfileName();
    const directory = applicationProfileDirectory();
    if (name) args.push("--profile", name);
    if (name && directory) args.push("--profile-dir", directory);
    return args;
}

/** Windows launch string for `.lnk` args and `setAppDetails`: path values quoted and normalized, profile name bare. */
export function boardLaunchCommandLine(boardRoot: string): string {
    const tokens = boardLaunchArguments(boardRoot);
    const parts: string[] = [];
    for (let index = 0; index < tokens.length; index += 2) {
        const [flag, value] = [tokens[index], tokens[index + 1]];
        parts.push(flag === "--profile" ? `${flag} ${value}` : `${flag} "${boardRootForLaunchArgs(value)}"`);
    }
    return parts.join(" ");
}

/** `setAppDetails.relaunchCommand` for a board window: the launcher plus the board launch string. */
export function boardRelaunchCommand(boardRoot: string): string {
    return `"${getBoardLauncherPath()}" ${boardLaunchCommandLine(boardRoot)}`;
}
```

Delete `boardProfileArgument()`. `boardRootForLaunchArgs` becomes file-local (no `export`; after the change only
`boardLaunchCommandLine` calls it; verify with grep before dropping `export`).

Byte-identity, string by string (`R` = the board root, `D` = profile directory, `N` = profile name; on Windows
`path.resolve` is idempotent, and the normalizer is applied exactly once per value, as before):

| Case | Before (Windows) | After (Windows) |
|------|------------------|-----------------|
| no profile | `--board "` + `boardRootForLaunchArgs(R)` + `"` | tokens `["--board", resolve(R)]` -> `--board "` + `boardRootForLaunchArgs(resolve(R))` + `"` (same, resolve idempotent) |
| profile `N` | `... --profile N` | `... --profile N` (joined by one space) |
| profile `N` + `D` | `... --profile N --profile-dir "` + `boardRootForLaunchArgs(D)` + `"` | same; `D` is already `path.resolve`d by `parseApplicationProfile` |
| `.lnk` args | `--board "<R>"` + profile part | `boardLaunchCommandLine(R)` |
| `relaunchCommand` | `"<launcher>" --board "<R>"` + profile part | `boardRelaunchCommand(R)` |
| Root with trailing separators, e.g. `C:\boards\x\` | `C:\boards\x` (separators stripped) | same (normalizer unchanged) |
| Drive root `C:\` | `C:\\` (trailing backslashes doubled so the closing quote survives) | same |

| Case | Before (Linux argv element) | After (Linux argv element) |
|------|-----------------------------|----------------------------|
| board | `--board=` + `path.resolve(boardRoot)` | token pair `--board`, `path.resolve(boardRoot)` -> `--board=` + same value |
| profile | `--profile=N` | `--profile=N` |
| profile dir | `--profile-dir=D` | `--profile-dir=D` |

Linux does not run the Windows normalizer (a Linux directory whose name ends in a backslash would differ), because the
shared array carries `path.resolve(boardRoot)` and only the Windows renderer applies `boardRootForLaunchArgs`.

`boardAppId`, `writeBoardWindowIcon`, `boardWindowIconPath`, `getBoardLauncherPath`, `findInstalledLauncher`, `pngBackedIco`
stay here (shared by `OpenWindow` and the Windows shortcut backend).

- [ ] `src/main/open-window.ts`: both `setAppDetails` sites:

```ts
// before (twice, with this.boardRoot / boardRoot)
relaunchCommand: `"${getBoardLauncherPath()}" --board "${boardRootForLaunchArgs(this.boardRoot)}"${boardProfileArgument()}`,
// after
relaunchCommand: boardRelaunchCommand(this.boardRoot),
```

  Fix the import on line 13 to `{ boardAppId, boardRelaunchCommand, boardWindowIconPath, writeBoardWindowIcon }`
  (`boardProfileArgument`, `boardRootForLaunchArgs` and `getBoardLauncherPath` are no longer used in this file; confirm
  `getBoardLauncherPath` has no third use with grep). The two `if (isWindows) setAppDetails` branches stay (not
  feature code of this task; they are counted by US-2389).

### 3. `src/main/linux-desktop-entry.ts`: `formatDesktopEntry` (PLT-10)

The structured form is the one place that owns key order, key-file escaping and the Exec field code.

```ts
export interface DesktopEntryFields {
    readonly name: string;
    /** Absolute executable plus fixed arguments, e.g. `linuxDesktopInvocation()`. */
    readonly execArguments: readonly string[];
    readonly execFieldCode?: "%u";
    readonly icon?: string;
    readonly noDisplay?: boolean;
    readonly mimeTypes?: readonly string[];
}

/** The `[Desktop Entry]` text. Key order is fixed (Type, NoDisplay, Name, Icon, Exec, MimeType): existing entries and
 *  the board shortcut's read-back verification compare the written bytes. */
export function formatDesktopEntry(fields: DesktopEntryFields): string {
    return [
        "[Desktop Entry]",
        "Type=Application",
        ...(fields.noDisplay ? ["NoDisplay=true"] : []),
        `Name=${serializeDesktopEntryValue(fields.name)}`,
        ...(fields.icon !== undefined ? [`Icon=${serializeDesktopEntryValue(fields.icon)}`] : []),
        `Exec=${serializeDesktopExec(fields.execArguments, fields.execFieldCode)}`,
        ...(fields.mimeTypes ? [`MimeType=${fields.mimeTypes.join(";")};`] : []),
        "",
    ].join("\n");
}
```

Byte check: browser entry before = `[Desktop Entry]\nType=Application\nNoDisplay=true\nName=Persephone\nExec=<serializeDesktopExec(args)> %u\nMimeType=x-scheme-handler/http;x-scheme-handler/https;text/html;\n`.
After: `serializeDesktopExec(args, "%u")` escapes the whole joined line, and ` %u` contains nothing that escaping
changes, so the line is identical. Board entry before = `[Desktop Entry]\nType=Application\nName=..\nIcon=..\nExec=..\n`; after emits the same keys in the same
order (no `NoDisplay`, no `MimeType`).

### 4. Default browser backend

#### 4a. New `src/main/launcher-path.ts`

Move `getLauncherPath()` verbatim (imports `fs`, `path`, `app`). Its two consumers are `board-window-identity.ts` and the
Windows registration backend; putting it in its own module keeps the owner free of an import cycle with the Windows file.
It stays one shared function; only its file changes.

- [ ] `src/main/board-window-identity.ts`: `import { getLauncherPath } from "./launcher-path";` (was `./browser-registration`).

#### 4b. `src/main/browser-registration.ts` (owner)

Becomes the interface, the selection and the shared profile guard:

```ts
import { applicationProfileName } from "./application-profile";
import { t } from "../shared/i18n/t";
import { selectPlatformBackend } from "../shared/platform-backend";
import { createWindowsBrowserRegistration } from "./browser-registration-windows";
import { createLinuxBrowserRegistration } from "./browser-registration-linux";

/** One OS's way of making Persephone a default browser handler. */
export interface BrowserRegistrationBackend {
    register(): Promise<void>;
    unregister(): Promise<void>;
    /** Windows: registered in HKCU. Linux: the selected default browser. */
    isRegistered(): Promise<boolean>;
    /** Opens the OS default-apps page. Linux has none (no-op); the settings view hides the button there. */
    openDefaultAppsSettings(): void;
}

const backend = selectPlatformBackend<BrowserRegistrationBackend>("desktop.defaultBrowser", {
    win32: createWindowsBrowserRegistration,
    linux: createLinuxBrowserRegistration,
});

/** Registration is a machine-wide change; only the default Persephone instance may make it. */
function assertDefaultProfile(): void {
    if (applicationProfileName()) throw new Error(t("settings.profileBrowserRegistration"));
}

export async function registerAsDefaultBrowser(): Promise<void> {
    assertDefaultProfile();
    return backend.register();
}
export async function unregisterAsDefaultBrowser(): Promise<void> {
    assertDefaultProfile();
    return backend.unregister();
}
// async: the unsupported backend throws synchronously; wrapping gives callers a rejection (US-2383 rule).
export async function isRegisteredAsDefaultBrowser(): Promise<boolean> { return backend.isRegistered(); }
export function openDefaultAppsSettings(): void { backend.openDefaultAppsSettings(); }
```

The exported names and signatures are unchanged, so `src/ipc/main/app-handlers.ts` needs no change
(`openDefaultAppsSettings` stays `void`; the handler wraps it in `async` as today). Remove the `isLinux`, `isWindows`,
`execFileSync`, `execSync`, `fs`, `path`, `app` imports.

#### 4c. New `src/main/browser-registration-windows.ts`

Move, unchanged, `regAdd`, `regDelete`, `regDeleteValue`, `regQuery`, `shellNotify`, the registry doc comment (HKCU, mirrors
`build/installer.nsh` section 5), and the bodies of the Windows `registerAsDefaultBrowser`, `unregisterAsDefaultBrowser`,
`isRegisteredAsDefaultBrowser`, `openDefaultAppsSettings` (every `regAdd` key/value, `shellNotify()` calls, the
`start ms-settings:defaultapps?registeredAppUser=persephone` command). Drop the `applicationProfileName` checks (the
owner owns them now) and the `isLinux` / `isWindows` lines.

```ts
import { getLauncherPath } from "./launcher-path";
import type { BrowserRegistrationBackend } from "./browser-registration";

export function createWindowsBrowserRegistration(): BrowserRegistrationBackend {
    return {
        async register() { const launcher = getLauncherPath(); /* ...the regAdd block, shellNotify() */ },
        async unregister() { /* regDelete x3, regDeleteValue, regAdd Browser=0, shellNotify() */ },
        async isRegistered() { return regQuery("SOFTWARE\\Clients\\StartMenuInternet\\persephone") !== null; },
        openDefaultAppsSettings() { try { execSync("start ms-settings:..."); } catch { /* Ignore */ } },
    };
}
```

(`import type` from the owner is erased at runtime, so there is no runtime cycle.)

#### 4d. Rename `src/main/linux-browser-registration.ts` -> `src/main/browser-registration-linux.ts`

Use `git mv`. Importers of the old name: only `src/main/browser-registration.ts` (grep of `src`, `scripts`, `doc` found
no other code importer; docs are listed under Files changed). Changes inside:

- Export `createLinuxBrowserRegistration(): BrowserRegistrationBackend` returning
  `{ register: registerLinuxDefaultBrowser, unregister: unregisterLinuxDefaultBrowser, isRegistered: isLinuxDefaultBrowserSelected, openDefaultAppsSettings() {} }`
  (the no-op carries the comment "Linux has no equivalent settings page"). Make the three functions file-local.
- Delete both `if (applicationProfileName()) throw ...` lines and the unused `applicationProfileName` and `t` imports.
- `writeHandlerEntry` uses the shared writer:

```ts
// before
const exec = serializeDesktopExec(linuxDesktopInvocation());
const content = ["[Desktop Entry]", "Type=Application", "NoDisplay=true", `Name=${serializeDesktopEntryValue("Persephone")}`,
    `Exec=${exec} %u`, `MimeType=${BROWSER_MIME_TYPES.join(";")};`, ""].join("\n");
// after
const content = formatDesktopEntry({
    name: "Persephone",
    noDisplay: true,
    execArguments: linuxDesktopInvocation(),
    execFieldCode: "%u",
    mimeTypes: BROWSER_MIME_TYPES,
});
```

  Imports become `{ formatDesktopEntry, linuxDesktopInvocation }` from `./linux-desktop-entry`.
- `isLinuxDefaultBrowserSelected` resolves `xdg-settings` once. Split `run` so the resolved path is reused:

```ts
// before
const selected = await run("xdg-settings", ["get", "default-web-browser"]);
const check = findLinuxExecutable("xdg-settings");
if (!check) throw new Error("Required Linux command was not found on PATH: xdg-settings");
try { await execFile(check, ["check", ...]) ... }
// after
const xdgSettings = requiredExecutable("xdg-settings");
const selected = await runExecutable(xdgSettings, "xdg-settings", ["get", "default-web-browser"]);
try { await execFile(xdgSettings, ["check", "default-web-browser", LINUX_BROWSER_HANDLER_ID], { encoding: "utf8", windowsHide: true }); ... }
```

  with `run(name, args)` = `runExecutable(requiredExecutable(name), name, args)` and `runExecutable` holding the existing
  try/catch around `execFile` and the `Linux command ${name} failed: ...` wrapper. Exit-code handling of `check`
  (`1` means "not selected") is unchanged.

### 5. Board shortcut backend

#### 5a. New owner `src/main/board-shortcut.ts`

`createBoardShortcut` moves here from `board-window-identity.ts` with its validation unchanged, so that the backends can
import `board-window-identity.ts` helpers without a runtime cycle (the owner imports the backends; the backends import
identity; identity imports neither; see Concerns 1).

```ts
export interface BoardShortcutWrite {
    readonly boardRoot: string;
    /** Absolute, resolved, extension-checked. */
    readonly linkPath: string;
    readonly displayName: string;
    readonly overwrite: boolean;
    readonly png: Buffer;
}

/** One OS's launcher for a board (`.lnk` on Windows, `.desktop` on Linux). Resolves true once written and verified. */
export interface BoardShortcutBackend {
    create(write: BoardShortcutWrite): Promise<boolean>;
}

const backend = selectPlatformBackend<BoardShortcutBackend>("desktop.boardShortcut", {
    win32: createWindowsBoardShortcutBackend,
    linux: createLinuxBoardShortcutBackend,
});

export async function createBoardShortcut(request: {...same type...}): Promise<boolean> {
    // same checks as today, in the same order, up to and including the icon size check
    const extension = boardShortcutExtension;                 // was: isLinux ? ".desktop" : ".lnk"
    ...
    return backend.create({
        boardRoot: request.boardRoot,
        linkPath: resolvedLinkPath,
        displayName: request.displayName,
        overwrite: request.overwrite === true,
        png: image.toPNG(),
    });
}
```

Imports: `path`, `existsSync`, `statSync`, `nativeImage` from `electron`, `boardShortcutExtension` from
`../shared/platform`, `selectPlatformBackend`, the two factories. `board-window-identity.ts` loses `createBoardShortcut`,
the `isLinux` and `createLinuxBoardShortcut` imports, and `statSync`/`nativeImage`/`shell` if no longer used there
(`existsSync` stays for `findInstalledLauncher`; `nativeImage` and `shell` leave; check with the typecheck).

- [ ] `src/ipc/main/window-handlers.ts` line 9: `import { createBoardShortcut } from "../../main/board-shortcut";`.

`linkPath: resolvedLinkPath` is passed to both platforms. Linux previously received the raw `request.linkPath` (already
absolute; `path.resolve` only normalizes `..` / duplicate separators, so the file written is the same). `overwrite` is
`=== true`: the shared check above already throws for an existing file unless it is `true`, and for a missing file
`wx` and `w` behave the same.

#### 5b. New `src/main/board-shortcut-windows.ts`

Move the Windows half of `createBoardShortcut` verbatim:

```ts
export function createWindowsBoardShortcutBackend(): BoardShortcutBackend {
    return {
        async create({ boardRoot, linkPath, displayName, png }) {
            const iconPath = await writeBoardWindowIcon(boardRoot, png);
            const details: Electron.ShortcutDetails = {
                target: getBoardLauncherPath(),
                args: boardLaunchCommandLine(boardRoot),       // was `--board "${boardRootForLaunchArgs(...)}"${boardProfileArgument()}`
                description: displayName,
                icon: iconPath,
                iconIndex: 0,
                appUserModelId: boardAppId(boardRoot),
            };
            if (!shell.writeShortcutLink(linkPath, "create", details)) throw new Error("Failed to create board shortcut.");
            /* readShortcutLink, normalizePath, the verified comparison, "Board shortcut verification failed." unchanged */
            return true;
        },
    };
}
```

Imports: `shell` from `electron`, `path`, `{ boardAppId, boardLaunchCommandLine, getBoardLauncherPath, writeBoardWindowIcon }`
from `./board-window-identity`, `import type { BoardShortcutBackend }` from `./board-shortcut`.

#### 5c. `git mv src/main/linux-board-shortcut.ts src/main/board-shortcut-linux.ts`

Only importer of the old name: `board-window-identity.ts` (removed in 5a). Rewrite to the backend factory:

```ts
export function createLinuxBoardShortcutBackend(): BoardShortcutBackend {
    return {
        async create({ boardRoot, linkPath, displayName, overwrite, png }) {
            const root = path.resolve(boardRoot);
            const iconPath = path.join(app.getPath("userData"), "board-icons", `${boardWindowKey(BoardRoot.from(root))}.png`);
            await fs.mkdir(path.dirname(iconPath), { recursive: true });
            await fs.writeFile(iconPath, png);
            const content = formatDesktopEntry({
                name: displayName,
                icon: iconPath,
                execArguments: linuxDesktopInvocation(attachLaunchValues(boardLaunchArguments(root))),
            });
            await fs.writeFile(linkPath, content, { encoding: "utf8", flag: overwrite ? "w" : "wx" });
            /* read-back of entry and icon, "Board launcher verification failed." unchanged */
            return true;
        },
    };
}

/** `--name=value` keeps each value attached: Chromium moves switches ahead of positional arguments in the command
 *  line a running instance receives (`second-instance`), which would separate `--board <root>`. */
function attachLaunchValues(tokens: readonly string[]): string[] {
    const attached: string[] = [];
    for (let index = 0; index < tokens.length; index += 2) attached.push(`${tokens[index]}=${tokens[index + 1]}`);
    return attached;
}
```

Keep the original comment text about Chromium switch ordering on `attachLaunchValues`. Drop the local
`applicationProfileName` / `applicationProfileDirectory` use (now inside `boardLaunchArguments`).

### 6. Desktop-awareness naming drift (PLT-1)

Keep `desktop-awareness-linux.ts` for the poller only; the platform-neutral lock sample moves into the service.

```ts
// desktop-awareness-linux.ts, before: exports isSessionLocked() and watchLinuxSessionLock(onChange)
// after: only the poller, parameterised by the sample function
const LOCK_POLL_INTERVAL_MS = 2000;
export function watchLinuxSessionLock(sample: () => boolean, onChange: (locked: boolean) => void): () => void {
    const timer = setInterval(() => onChange(sample()), LOCK_POLL_INTERVAL_MS);
    timer.unref();
    return () => clearInterval(timer);
}
```

Delete `isSessionLocked`, `IDLE_THRESHOLD_SECONDS` and the `powerMonitor` import from this file (keep the explanatory
header comment about GNOME reporting "locked" through `getSystemIdleState`, reworded to describe only polling).

```ts
// desktop-awareness.ts
/** Idle threshold passed to getSystemIdleState; only its "locked" answer is used. */
const IDLE_THRESHOLD_SECONDS = 60;
// in DesktopAwarenessService:
private sampleLocked(): boolean {
    return powerMonitor.getSystemIdleState(IDLE_THRESHOLD_SECONDS) === "locked";
}
// start():
this.lockedValue = this.sampleLocked();
if (isLinux) {
    this.stopLinuxWatch = watchLinuxSessionLock(() => this.sampleLocked(), (locked) => this.setLocked(locked));
    return;
}
```

Import becomes `import { watchLinuxSessionLock } from "./desktop-awareness-linux";`. Behaviour is identical on every
platform (same call, same threshold, same initial value). The `isLinux` here selects the poller and keeps a stated
reason for US-2389 (Windows and macOS use `powerMonitor` events; Linux polls).

### 7. Renderer: one descriptor for default-browser wording

New `src/renderer/editors/settings/default-browser-descriptor.ts` (owner of the per-platform default-browser text;
platform-keyed through `supportedPlatform`, no `isLinux`):

```ts
import type { MessageKey } from "../../../shared/i18n/en";
import { supportedPlatform, type SupportedPlatform } from "../../../shared/platform";

export interface DefaultBrowserDescriptor {
    readonly helpKey: MessageKey;
    /** English text for the settings catalog (agents and `$help`). */
    readonly catalogDescription: string;
    readonly registeredStatusKey: MessageKey;
    /** Status line while another browser is default; absent when the platform has no such state. */
    readonly notRegisteredStatusKey?: MessageKey;
    readonly registerKey: MessageKey;
    /** Button offered while registered (re-apply the selection). */
    readonly reapplyKey?: MessageKey;
    /** Button that opens the OS default-apps page. */
    readonly systemSettingsKey?: MessageKey;
}

const DESCRIPTORS: Partial<Record<SupportedPlatform, DefaultBrowserDescriptor>> = {
    win32: {
        helpKey: "settings.defaultBrowserDescription",
        catalogDescription: "Register Persephone as a Windows default browser and inspect registration status.",
        registeredStatusKey: "settings.defaultBrowserRegistered",
        registerKey: "settings.registerDefaultBrowser",
        systemSettingsKey: "settings.openWindowsDefaultApps",
    },
    linux: {
        helpKey: "settings.defaultBrowserLinuxDescription",
        catalogDescription: "Set Persephone as the Linux default browser for HTTP, HTTPS and HTML, inspect current selection, or remove its handler.",
        registeredStatusKey: "settings.defaultBrowserSelected",
        notRegisteredStatusKey: "settings.defaultBrowserNotSelected",
        registerKey: "settings.setDefaultBrowser",
        reapplyKey: "settings.setDefaultBrowser",
    },
};

/** The wording for this platform; undefined where the feature does not exist (the section is hidden there). */
export function defaultBrowserDescriptor(): DefaultBrowserDescriptor | undefined {
    return supportedPlatform ? DESCRIPTORS[supportedPlatform] : undefined;
}
```

- [ ] `DefaultBrowserSection.ts`: remove `import { isLinux }`. Resolve `const descriptor = defaultBrowserDescriptor();` in
  `DefaultBrowserSectionView.onMount` right after the existing `getPlatformFeature(...).available` guard, add
  `if (!descriptor) return;` on the next line (narrows the type), and pass `descriptor` in the status view props. `DefaultBrowserStatusView.onMount` becomes:

```ts
// before: isLinux ternaries (lines 33-45)
if (this.props.registered === null) {
    this.statusPanel.append(text(t("settings.defaultBrowserChecking"), { size: "sm", color: "light" }));
} else if (this.props.registered) {
    this.statusPanel.append(text(t(d.registeredStatusKey), { size: "sm", color: "success" }));
    if (d.reapplyKey) this.appendButton({ ...link, disabled: this.props.busy, onClick: this.props.onRegister }, t(d.reapplyKey));
    this.appendButton({ ...link, disabled: this.props.busy, onClick: this.props.onUnregister }, t("settings.unregister"));
} else {
    if (d.notRegisteredStatusKey) this.statusPanel.append(text(t(d.notRegisteredStatusKey), { size: "sm", color: "light" }));
    this.appendButton({ ...link, disabled: this.props.busy, onClick: this.props.onRegister }, t(d.registerKey));
}
if (d.systemSettingsKey) this.appendButton({ ...link, onClick: this.props.onOpenSettings }, t(d.systemSettingsKey));
```

  where `d = this.props.descriptor` and `link = { variant: "link", size: "sm", background: "light" }` (spread kept inline as
  today; do not change button order or props). This reproduces the current Linux and Windows layouts exactly.
- [ ] `settings-catalog.ts`, default-browser lines only:
  - `SETTINGS_SECTION_HEADER_METADATA["default-browser"].helpKey: isLinux ? "...Linux..." : "..."` ->
    `helpKey: defaultBrowserDescriptor()?.helpKey`
  - `SETTINGS_CATALOG` default-browser section `description: isLinux ? "..." : "..."` ->
    `description: defaultBrowserDescriptor()?.catalogDescription ?? ""` (the section is filtered out where the descriptor is
    absent, so `""` is never shown or served).
  - `SettingsSectionHeaderMetadata.helpKey` is already optional (`helpKey?: MessageKey`), so `defaultBrowserDescriptor()?.helpKey`
    type-checks. If a typecheck still demands a non-optional key, narrow the descriptor result with a non-null assertion and a
    one-line reason (the section is filtered out where the descriptor is absent) instead of loosening the type for other sections.
  - Add `import { defaultBrowserDescriptor } from "./default-browser-descriptor";`. Leave the `isLinux` import and all
    other `isLinux` rows (terminal, Tor, `clipboard`, quick-settings) and the `getAvailableSettingsCatalog` filter to
    US-2383 / US-2385. Do not touch the `catalog.id === "default-browser"` filter (US-2383 replaces it with
    `requiresFeature`).

### 8. Verify

- [ ] `npm run typecheck` and `npm run lint` (import zones, strict folders).
- [ ] Grep `src` for `linux-browser-registration`, `linux-board-shortcut`, `boardProfileArgument`, `isSessionLocked` and
  `isLinux` in the edited default-browser lines: none left except the stated ones.
- [ ] Windows manual: Settings > Default Browser (Register, Unregister, status, Open Windows Default Apps); create a
  board shortcut, read the `.lnk` target args (`--board "<root>"` plus `--profile` / `--profile-dir` when run as a
  profile); open a board window and check the taskbar relaunch command.
- [ ] Linux (VM, one check at a time per the memory-pressure note): register, `xdg-settings get default-web-browser`,
  `cat ~/.local/share/applications/com.viyatyk.persephone-url-handler.desktop`, unregister; create a board `.desktop` and
  `diff` it against one made before the change (identical bytes; the verification in the backend also runs).

## Concerns

1. **Owner of `createBoardShortcut` moves out of `board-window-identity.ts`.** The brief keeps it there, but the Windows
   backend needs `writeBoardWindowIcon`, `getBoardLauncherPath`, `boardAppId` and `boardLaunchCommandLine` from that file
   (they are shared with `OpenWindow`), and the Linux backend needs `boardLaunchArguments`. An owner in the same file would
   create a runtime import cycle. **Recommendation:** new `src/main/board-shortcut.ts` owns interface, selection and
   validation; identity shrinks (guardrail 3) and keeps everything `OpenWindow` shares. Only importer to update:
   `window-handlers.ts`.
2. **`getLauncherPath()` moves to `launcher-path.ts`.** Same cycle reason (owner imports the Windows file, the Windows
   file needs the launcher path). It remains one shared function with one body; two importers.
3. **Unsupported platform now throws `unsupported-platform` for `isRegisteredAsDefaultBrowser` (was `false`) and
   `openDefaultAppsSettings` (was a silent no-op).** Verified above that no caller reaches either on an unsupported
   platform (the section returns before any API call when the feature is unavailable). **Recommendation:** accept, as the
   epic's single unsupported behaviour; no caller asks the table first because they already do.
4. **`openDefaultAppsSettings` on Linux.** **Recommendation:** a required interface member with a documented no-op Linux
   body, and the renderer descriptor omitting `systemSettingsKey` so the button is never shown on Linux. An optional member
   would force the unsupported backend and the handler to special-case `undefined`.
5. **Profile guard moves from the backends to the owner.** Order on an unsupported platform under a named profile is now
   "profile message" instead of "unsupported" (macOS only, never reachable from the UI). Windows and Linux behave as today.
6. **Remaining `isLinux` uses this task leaves, with reasons (for the US-2389 allowlist):** `desktop-awareness.ts` (selects the
   Linux poller), `board-shortcut.ts` renderer file (Linux save-dialog default folder and label), the two
   `if (isWindows) setAppDetails` branches in `open-window.ts`. Moving them behind backends would need a window-identity
   backend, out of this task's scope.
7. **Error wording when `xdg-settings` is missing.** `isLinuxDefaultBrowserSelected` now throws
   `Required Linux command was not found on PATH: xdg-settings` directly instead of wrapping it in
   `Linux command xdg-settings failed: ...` (the old wrapper came from the first `run` call; the second lookup threw the
   bare text). Shown only in the `settings.defaultBrowserStatusFailed` toast. **Recommendation:** accept; it is the clearer
   message and not in the invariants.
8. **Platform-keyed descriptor, not the feature table.** The wording differs per platform even though both pass the table, so
   it is keyed by `supportedPlatform` as PLT-3 allows ("labels stay platform-keyed but come from one descriptor"). A new
   platform adds one `DESCRIPTORS` entry next to its backend.
9. **Static imports of both backends in each owner.** Matches `clip-service.ts`; the Windows backend only runs `reg.exe`
   inside method calls, the Linux backend only on Linux, so loading both modules on either OS has no side effect.
10. **No `window.persephone` change**, so no `BOARD_BRIDGE_VERSION` bump. No setting key, stored value, registry key or
    message key changes (no translation work; descriptor reuses existing keys).
11. **No unit tests** (project rule). Verification is the manual list above plus the Linux `diff` of written bytes.

## Acceptance criteria

- [ ] `browser-registration.ts` has no `isLinux` / `isWindows` and no registry code; `BrowserRegistrationBackend` is
  selected with `selectPlatformBackend("desktop.defaultBrowser", { win32, linux })`; the profile guard is written once.
- [ ] `board-shortcut.ts` selects a `BoardShortcutBackend` for `desktop.boardShortcut`; `createBoardShortcut` validation is
  unchanged; backends are `board-shortcut-windows.ts` and `board-shortcut-linux.ts`.
- [ ] `boardShortcutExtension` exists in `src/shared/platform.ts` and is the only source of `.desktop` / `.lnk` in main, the
  renderer `board-shortcut.ts` (Windows arm) and ai-vision `boards.ts`.
- [ ] `boardLaunchArguments` is the only place that builds the board root plus profile options; `boardProfileArgument` is
  gone; the Windows `.lnk` args, both `relaunchCommand` values and the Linux `Exec=` arguments are byte-identical to
  before (Invariant 1) in the cases tabulated in step 2.
- [ ] `formatDesktopEntry` writes both the handler entry and the board launcher; the handler entry uses
  `serializeDesktopExec(args, "%u")`; the written files are byte-identical; `isLinuxDefaultBrowserSelected` resolves
  `xdg-settings` once.
- [ ] `desktop-awareness-linux.ts` exports only the poller; no platform-neutral code imports a Linux file for a non-Linux
  value.
- [ ] `DefaultBrowserSection.ts` has no `isLinux`; default-browser wording in the view and in `settings-catalog.ts` comes from
  `defaultBrowserDescriptor()`.
- [ ] `npm run typecheck`, `npm run lint` pass; Windows and Linux manual checks above pass.

## Files changed

| File | Change |
|------|--------|
| `src/shared/platform.ts` | add `boardShortcutExtension` |
| `src/main/launcher-path.ts` | new: `getLauncherPath()` moved |
| `src/main/browser-registration.ts` | interface, selection, profile guard; Windows bodies removed |
| `src/main/browser-registration-windows.ts` | new: Windows backend (reg.exe, shellNotify, ms-settings) |
| `src/main/linux-browser-registration.ts` -> `src/main/browser-registration-linux.ts` | renamed; backend factory, `formatDesktopEntry`, single `xdg-settings` lookup, no profile guard |
| `src/main/linux-desktop-entry.ts` | add `formatDesktopEntry` and `DesktopEntryFields` |
| `src/main/board-shortcut.ts` | new owner: `BoardShortcutBackend`, selection, `createBoardShortcut` validation |
| `src/main/board-shortcut-windows.ts` | new: Windows `.lnk` backend |
| `src/main/linux-board-shortcut.ts` -> `src/main/board-shortcut-linux.ts` | renamed; backend factory using `boardLaunchArguments` and `formatDesktopEntry` |
| `src/main/board-window-identity.ts` | add `boardLaunchArguments`, `boardLaunchCommandLine`, `boardRelaunchCommand`; remove `boardProfileArgument`, `createBoardShortcut`, `isLinux`, Linux import; `boardRootForLaunchArgs` file-local; `getLauncherPath` import path |
| `src/main/open-window.ts` | both `relaunchCommand` sites use `boardRelaunchCommand`; import list |
| `src/ipc/main/window-handlers.ts` | `createBoardShortcut` import path |
| `src/main/desktop-awareness.ts` | own `sampleLocked()`; call poller with sample function |
| `src/main/desktop-awareness-linux.ts` | poller only |
| `src/renderer/editors/settings/default-browser-descriptor.ts` | new: per-platform default-browser labels |
| `src/renderer/editors/settings/sections/DefaultBrowserSection.ts` | descriptor instead of `isLinux` |
| `src/renderer/editors/settings/settings-catalog.ts` | default-browser `helpKey` and `description` from the descriptor only |
| `src/renderer/editors/board/board-shortcut.ts` | Windows arm uses `boardShortcutExtension` |
| `src/renderer/scripting/ai-vision/namespaces/boards.ts` | import `boardShortcutExtension` instead of `isLinux` ternary |
| `doc/architecture/folder-structure.md` (lines about `browser-registration`, `linux-*`, `desktop-awareness-linux`), `doc/architecture/key-files.md` (rows for default-browser registration, Linux shortcut, board-window identity, desktop awareness), `doc/linux-development.md` (mentions `linux-browser-registration.ts`) | completion step (`/document`): new file names and owners |

## Files that need no change

- `src/ipc/main/app-handlers.ts`, `src/ipc/contracts/app.ts`, `src/ipc/contracts/window.ts` (same exported names and
  signatures)
- `src/shared/platform-features.ts` (the two ids already exist, both `win32` and `linux` true; US-2383 owns reason lookups)
- `src/renderer/editors/board/linux-board-shortcut-options.ts`, `BoardEditorModel.ts`, `BoardsSecondaryView.ts`,
  `EditorsTreeView.ts`, `src/renderer/api/boards.ts` (callers of the renderer shortcut function; signature unchanged)
- `src/main/linux-executable-lookup.ts`, `src/main/application-profile.ts`, `src/main/board-root-hashes.ts`
- `src/main/utils.ts` (`parseLaunchArguments` / `launchOperands`: the written forms are unchanged)
- `build/installer.nsh` (registry keys unchanged)
- `src/shared/i18n/**` and `assets/languages/**` (no message added or changed)
- `src/renderer/editors/settings/SettingsView.ts`, `HeaderQuickSettingsPopover.ts`, `creatable-items.ts` (US-2383 / US-2385)
- `eslint.config.mjs` (US-2389)
