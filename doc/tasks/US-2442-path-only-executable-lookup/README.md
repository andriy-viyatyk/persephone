# US-2442: Executable lookup searches PATH only

Epic: [EPIC-252](../../epics/EPIC-252.md). Source: MAIN-B20 in
[01-main-services.md](../../reviews/code-review-2026-12-21/01-main-services.md).

## Goal

Persephone never starts a program from the current folder when it looks up an executable by a name it chose itself
(or a name stored in its own settings). One function owns the Windows PATH search, and every such start passes an
absolute path.

## Background

### The bug (confirmed)

Persephone's main process inherits the caller's current folder (the launcher passes it on; nothing calls
`process.chdir`). Three things search that folder before PATH on Windows, reproduced with a renamed copy of a
harmless system program:

| Mechanism | What it searches first |
|---|---|
| `where <name>` (`external-executable-windows.ts`) | its current folder |
| Node `spawn`/`execFile` with a bare name (libuv 1.52.1, Node 24.18 and Electron's Node 24.22) | the `cwd` option, or the process current folder when there is none; then PATH. This also wins over System32 |
| `cmd /c <name>`, `cmd /c start <name>` | the working folder |

So a `pwsh.exe`, `reg.exe` or `taskkill.exe` in a downloaded folder can run.

**Reproduction trap:** the variable `NoDefaultCurrentDirectoryInExePath` switches this search off, for libuv only
when it is set in the **parent** process (setting it in the child's `env` does nothing for libuv; `cmd` reads its own
environment). Claude Code shells set it, so an app or script started from such a shell looks safe. Unset it before
any manual check (`env -u NoDefaultCurrentDirectoryInExePath ...`). It is not set for a normal user.

### App Execution Aliases (measured)

`%LOCALAPPDATA%\Microsoft\WindowsApps\wt.exe`, Store `pwsh.exe` and similar are reparse points. Measured on
`wt.exe`, `winget.exe`, `python.exe`:

- `fs.existsSync` is `false`; `fs.statSync` and `fs.realpathSync` throw `EACCES`.
- `fs.lstatSync` succeeds with `isSymbolicLink() === true`, `isFile() === false`.
- Starting the alias by its absolute path works with `spawn`, with `cmd /c start`, and with `node-pty`.

The PATH walker now in `git-binary.ts` uses `statSync().isFile()` and would **miss Windows Terminal and Store
PowerShell**, which `where` finds today. The shared function needs the `lstat` fallback.

### `cmd /c start` quoting (measured)

`start "" /D "<folder>" "<absolute exe>" args` works when the folder contains spaces, `&`, `^` and `!`, also with
the outer `cmd.exe` running in `System32` instead of the target folder. `%` is already refused by
`openWindowsTerminal`. `""` is the required empty window title and stays. `start` itself is a `cmd` builtin, so no
file is looked up for it.

### Every start by bare name, and the decision

| Place | Start | Decision |
|---|---|---|
| `src/main/external-executable-windows.ts` | `execFileSync("where", ...)` | Remove `where` |
| `src/main/git-binary.ts` | own PATH walker (safe) | Use the shared function |
| `src/main/terminal-launcher-windows.ts` | `spawn("cmd.exe", ..., { cwd })`; `start` with a bare `pwsh`/`powershell`/`cmd`/`wt`/configured name | Absolute paths |
| `src/main/browser-registration-windows.ts` | `execFileSync("reg", ...)` (4), `execSync("powershell ...")` | Absolute System32 paths |
| `src/main/browser-registration-windows.ts` | `execSync("start ms-settings:...")` | No change: builtin, and `ComSpec` is absolute |
| `src/main/board-window-identity.ts` | `execFileSync("reg", ...)` | Absolute System32 path |
| `src/main/command-runner.ts` `treeKill` | `spawn("taskkill", ...)` | Absolute System32 path |
| `src/main/module-service/record.ts` | `spawnSync("taskkill", ...)` | Absolute System32 path |
| `src/test-host/launcher.ts` | `spawn("taskkill", ...)` | Absolute System32 path |
| `src/terminal-host/shells.ts` | second PATH walker; keeps relative and `.` entries (they resolve to the current folder) | Use the shared function |
| `src/main/linux-executable-lookup.ts` | skips empty PATH entries, **not relative ones** (`.`, `bin`) | Skip every non-absolute entry |
| `src/main/tray-service-linux.ts` | `execFile("gdbus", ...)` | Resolve with `findLinuxExecutable` |
| `src/main/browser-registration-linux.ts` | resolves through `findLinuxExecutable` | Fixed by the lookup change |
| `src/main/command-runner.ts` `startJobTo` | `spawn(command, ..., { cwd, shell })` | **No change:** the program is named by the script or board (`app.proc`, `persephone.execute`, toolsets via `tool-executor.ts`), and running from the given folder is its documented behavior |
| `executeNode`, module services, test host, terminal host | `utilityProcess.fork` with an absolute entry path | No change |
| Snip, clipboard, SSO, native dialog helpers, mneme, Tor, VLC | absolute paths (Tor and VLC after this task, also for configured values) | No change |
| `request.argv[0]` in `openTerminal` | named by the board, run inside the chosen shell | No change |

`launcher/` (Rust) starts `persephone.exe` by absolute path and is out of scope.

### Rules and owners

| Rule | Owner |
|---|---|
| "Search PATH only, return an absolute path" (Windows) | new `src/shared/windows-executable-lookup.ts` |
| "What counts as a startable file" (including aliases) | same module |
| "Where a Windows system program is" | same module |
| Same PATH rule on Linux | `src/main/linux-executable-lookup.ts` |

The module lives in `src/shared/` because three processes use it (main, terminal host, test host);
`src/shared/service-channel-node.ts` is the precedent for a Node-only module there. The `windows-*.ts` name makes it
a platform module (guardrail 12). The renderer does not import it.

### Decisions

- **No global `NoDefaultCurrentDirectoryInExePath`.** It would be inherited by `app.proc` jobs and by every opened
  terminal, and would break a user running `build.bat` by bare name. It is also not set only for the launcher
  `cmd`, because the opened terminal would inherit it. The extra layer used instead: the outer `cmd.exe` runs in
  `System32`; `/D` alone sets the terminal's folder.
- **Configured bare name** (`terminal.command`, `tor.exe-path`, `vlc-path`): searched on PATH only. If it is not
  there, it is reported as not found. `cmd` and `powershell` resolve to their fixed `System32` paths in the terminal
  launcher.
- **Configured relative or drive-relative path** (`tools\x.exe`, `.\x.exe`, `C:x.exe`, `\x.exe`): refused as not
  found. Today it resolves against the current folder.
- **Configured absolute or UNC path:** allowed as before; a missing extension is completed from PATHEXT.
- **No cache** is added. `where` was not cached; `git-binary.ts` keeps its own detection promise cache.
- **Folder names with `;` in Windows Terminal:** `wt` splits its command line on `;`, even inside quotes, so the
  rest of a folder name can become a second command looked up by name. Escape `;` as `\;` in the `wt` arguments.

## Implementation plan

All touched files use CRLF line endings; keep them. The new file uses CRLF too.

- [x] **1. New `src/shared/windows-executable-lookup.ts`:**

```ts
import fs from "node:fs";
import path from "node:path";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
/** `C:\...` or `\\server\...`. `\dir` and `C:dir` depend on the current drive or folder. */
const FULLY_QUALIFIED = /^(?:[a-z]:[\\/]|[\\/]{2})/i;

/** A Windows App Execution Alias (Store pwsh, wt): `stat` fails on it, only `lstat` sees it. It starts normally. */
export function isAppExecutionAlias(file: string): boolean {
    try {
        fs.statSync(file);
        return false;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    }
    try { return fs.lstatSync(file).isSymbolicLink(); }
    catch { return false; }
}

function isProgramFile(file: string): boolean {
    try { return fs.statSync(file).isFile(); }
    catch { return isAppExecutionAlias(file); }
}

/** `base` itself when it already has an extension, then `base` with each PATHEXT extension. */
function candidates(base: string): string[] {
    const extensions = (process.env.PATHEXT || DEFAULT_PATHEXT).split(";").filter(Boolean).map((e) => e.toLowerCase());
    const own = path.win32.extname(base).toLowerCase();
    if (extensions.includes(own)) return [base];
    return [...(own ? [base] : []), ...extensions.map((extension) => `${base}${extension}`)];
}

/**
 * The absolute path of a program, or undefined. A bare name is searched in the PATH entries only: the current folder
 * is never searched, and empty or relative entries (which mean the current folder) are skipped. A value with a path
 * must be fully qualified.
 */
export function findWindowsExecutable(command: string): string | undefined {
    if (!command) return undefined;
    if (/[\\/:]/.test(command)) {
        if (!FULLY_QUALIFIED.test(command)) return undefined;
        return candidates(path.win32.normalize(command)).find(isProgramFile);
    }
    for (const entry of (process.env.PATH ?? "").split(";")) {
        const directory = entry.trim().replace(/^"|"$/g, "");
        if (!FULLY_QUALIFIED.test(directory)) continue;
        const found = candidates(path.win32.join(directory, command)).find(isProgramFile);
        if (found) return found;
    }
    return undefined;
}

function systemDirectory(): string {
    return path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32");
}

/** A program that ships in System32, by file name; never looked up by name. */
export function windowsSystemExecutable(fileName: string): string {
    return path.win32.join(systemDirectory(), fileName);
}

export function windowsPowerShellExecutable(): string {
    return path.win32.join(systemDirectory(), "WindowsPowerShell", "v1.0", "powershell.exe");
}
```

  `candidates` for an absolute path with a non-PATHEXT extension tries the file itself first, so a configured file
  is still accepted as today. A bare name without an extension never matches an extensionless file.

- [x] **2. `src/main/external-executable-windows.ts`:** delete the local `findWindowsExecutable` and the
  `child_process` and `path` imports; import it from `../shared/windows-executable-lookup`. The rest is unchanged
  (`fixed` still uses `fs.existsSync` on the absolute `windowsPaths`).
  In `src/main/external-executable.ts`, change the comment "probed with `where`" to "searched on PATH".

- [x] **3. `src/main/git-binary.ts`:** delete `windowsPathValue` and the local `findWindowsExecutable`; in
  `detectSystemGit` call `findWindowsExecutable("git.exe")` from the shared module.

- [x] **4. `src/main/terminal-launcher-windows.ts`:**
  - Remove `WINDOWS_TERMINAL_SPEC`, the `external-executable` imports, and import `path` from `node:path`.
  - Add one resolver and use it everywhere:

```ts
/** cmd and Windows PowerShell have fixed homes; every other name is searched on PATH. */
function findTerminalProgram(command: string): string | undefined {
    const name = command.toLowerCase().replace(/\.exe$/, "");
    if (name === "cmd") return windowsSystemExecutable("cmd.exe");
    if (name === "powershell") return findWindowsExecutable(windowsPowerShellExecutable());
    return findWindowsExecutable(command);
}
```

  - `detect`: `["pwsh", "powershell"].find((name) => findTerminalProgram(name)) ?? "cmd"` (still returns a name, so
    the stored setting does not change).
  - `open`, default path without `argv`/`shell`. Before:
    `return openWindowsTerminal(cwd, command, args);`
    After:

```ts
const executable = findTerminalProgram(command);
if (!executable) throw codedError("not-found", `Terminal executable not found: ${command}`);
return openWindowsTerminal(cwd, executable, args);
```

  - `open`, startup path: replace the `resolveExternalExecutable` block with the same two lines, and replace the
    three other `findWindowsExecutable` calls with `findTerminalProgram`.
  - Escape `;` for Windows Terminal, in both `wt` argument lists (the `-d` folder and the shell path):

```ts
/** Windows Terminal splits its command line on `;`, also inside quotes; `\;` is the literal character. */
function quoteWindowsTerminalArgument(value: string): string {
    return quoteWindowsArgument(value.replace(/;/g, "\\;"));
}
```

  - `openWindowsTerminal`: resolve the folder first, start `cmd` by absolute path, run it in System32.

```ts
// before
const commandLine = ["/c", "start", '""', "/D", quoteWindowsArgument(cwd), quoteWindowsArgument(executable), ...args].join(" ");
const proc = spawn("cmd.exe", [commandLine], { cwd, ... });
// after
const commandLine = ["/c", "start", '""', "/D", quoteWindowsArgument(path.resolve(cwd)), quoteWindowsArgument(executable), ...args].join(" ");
const proc = spawn(windowsSystemExecutable("cmd.exe"), [commandLine], { cwd: windowsSystemExecutable(""), ... });
```

  `path.resolve` keeps a relative `cwd` (accepted by `validateTerminalCwd`) meaning what it means today. Also use
  the resolved folder for `wt -d`. `windowsSystemExecutable("")` is the System32 folder itself.
  Update the doc comment above the function.

- [x] **5. System programs:**
  - `browser-registration-windows.ts`: `const REG = windowsSystemExecutable("reg.exe")` for all four
    `execFileSync` calls. In `shellNotify`, replace the leading `powershell ` of the command string with
    `"${windowsPowerShellExecutable()}" `. Change nothing else in the string.
  - `board-window-identity.ts`: `windowsSystemExecutable("reg.exe")`.
  - `command-runner.ts` (`treeKill`), `module-service/record.ts`, `test-host/launcher.ts` (`killProcessTree`; import
    with the `.js` extension like its neighbors): `windowsSystemExecutable("taskkill.exe")`.

- [x] **6. `src/terminal-host/shells.ts`:** delete `executableOnPath` and `resolveExecutable` (they are used only in
  the Windows branch) and the `fsSync` import. Candidates become
  `["pwsh.exe"]`, `["powershell.exe", windowsPowerShellExecutable()]`, `["cmd.exe", windowsSystemExecutable("cmd.exe")]`,
  resolved with `candidates.map((c) => findWindowsExecutable(c)).find(Boolean)`; `wsl` uses
  `findWindowsExecutable("wsl.exe")`. In `eslint.config.mjs`, lower `platformChecks["src/terminal-host/shells.ts"]`
  to `max: 1` with reason "The Windows shell list."

- [x] **7. `src/terminal-host/session-launch.ts`:** a Store PowerShell alias is now listed, and `fs.stat` fails on it.
  In `resolveLaunch`, change the `catch` of the executable check. No new platform check.

```ts
// before
} catch (error) { return failure("no-shell", errMessage(error, "The selected shell executable is unavailable.")); }
// after
} catch (error) {
    if (!isAppExecutionAlias(entry.executable)) return failure("no-shell", errMessage(error, "The selected shell executable is unavailable."));
}
```

- [x] **8. `src/main/linux-executable-lookup.ts`:**

```ts
// before
: (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).map((entry) => path.join(entry, value));
// after: a relative entry means the current folder
: (process.env.PATH ?? "").split(path.delimiter).filter((entry) => path.isAbsolute(entry)).map((entry) => path.join(entry, value));
```

  `tray-service-linux.ts`: resolve `const gdbus = findLinuxExecutable("gdbus")` in `probe`; when it is undefined set
  `hostRegistered = false` and return; otherwise `execFile(gdbus, ...)`.

- [x] **9. Docs:** `doc/architecture/folder-structure.md` (add the new `src/shared` file) and the "External
  executable lookup" row in `doc/architecture/key-files.md` (add the new file as owner of the PATH-only rule).

## Test

**UI test:** add to `integration-test/tests/browser/tor/tor.test.mjs` (no Tor or network needed; nothing is started
when the fix is in).

`"a relative Tor path is not resolved against the current folder"`:

1. Remember `tor.exe-path`, set it to `./package.json` (a harmless file in the test app's current folder, the
   repository root).
2. Open an empty page and run, with `ctx.app.script.execute`,
   `await app.fetch("<a fixture URL from ctx.httpUrl>", { tor: true })`.
3. Expect `isError` and the text `Tor executable not found or not executable: ./package.json`.
4. Restore the setting and close the page.

Without the fix (Windows) the relative path resolves to the file, Persephone tries to start it, and the error is a
spawn failure, so the assertion fails. On Linux the case passes before and after.

Run: `npm run test:ui -- --area browser/tor --test "relative Tor path"`.

**Bare-name planting and terminal opening are not UI-testable:** the suite cannot choose the app's current folder or
PATH, no member or IPC path returns the resolved terminal without first storing only its name, and a test must not
open a real terminal window. Check by hand instead:

- In a scratch folder, put renamed copies of a harmless System32 program as `pwsh.exe` and `probe.exe`. With
  `NoDefaultCurrentDirectoryInExePath` unset, run a throwaway script with `node` from that folder that imports
  `src/shared/windows-executable-lookup.ts` (Node 24 strips the types): `findWindowsExecutable("probe")` is
  `undefined`, `findWindowsExecutable("pwsh")` is never in the scratch folder, `findWindowsExecutable("wt")` returns
  the WindowsApps alias when Windows Terminal is installed, `findWindowsExecutable(".\\probe.exe")` is `undefined`.
- Manual app check (user): "Open terminal" with external target on a folder whose name has spaces, `&` and `;`, for
  each of pwsh or powershell, cmd and wt. The window opens in that folder.

Also run `npm run typecheck` and `npm run lint`.

## Concerns (resolved)

- A configured terminal name that is registered only under the registry "App Paths" key, not on PATH, worked
  through `start` and now reports "not found". The user can set the absolute path. Falling back to `start` with a
  bare name would reopen the bug.
- The Terminal board now lists a Store-installed PowerShell 7, which it skipped before. External "Open terminal"
  already found it, so both now agree.
- `shellNotify` in `browser-registration-windows.ts` has a separate defect: `cmd` reads its `2>$null;` as a redirect
  to a file named `$null`, written into the current folder. It is not a lookup problem and is **not** changed here;
  report it as a follow-up.
- A program's own child lookups (for example a tool the started shell runs) follow that program's rules.

## User-visible changes

- A terminal, VLC, Tor or Git in the current folder is no longer picked up.
- A relative path in `terminal.command`, `tor.exe-path` or `vlc-path` is reported as not found.
- A terminal name that is not on PATH reports "Terminal executable not found: <name>" instead of a Windows dialog.
- Folders with `;` open correctly in Windows Terminal.

No new or changed English message keys (the launcher errors are uncatalogued coded errors, as today). No guide page
changes: `assets/guides/` does not describe the search order.

## Acceptance criteria

- One Windows PATH search exists; `where` is not called anywhere.
- Every start listed as changed above passes an absolute path.
- `wt.exe` and a Store `pwsh.exe` alias are still detected.
- Detection order is unchanged: `pwsh`, then `powershell`, then `cmd`; VLC fixed locations first.
- `app.proc`, `persephone.execute` and toolset commands behave as before.
- The new UI test passes; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/windows-executable-lookup.ts` | New owner of the Windows lookup |
| `src/main/external-executable-windows.ts` | Use it; no `where` |
| `src/main/external-executable.ts` | Comment |
| `src/main/git-binary.ts` | Use it |
| `src/main/terminal-launcher-windows.ts` | Absolute paths, System32 `cmd`, `wt` `;` escape |
| `src/main/browser-registration-windows.ts` | Absolute `reg.exe`, `powershell.exe` |
| `src/main/board-window-identity.ts` | Absolute `reg.exe` |
| `src/main/command-runner.ts` | Absolute `taskkill.exe` |
| `src/main/module-service/record.ts` | Absolute `taskkill.exe` |
| `src/test-host/launcher.ts` | Absolute `taskkill.exe` |
| `src/terminal-host/shells.ts` | Use the shared lookup |
| `src/terminal-host/session-launch.ts` | Accept an App Execution Alias |
| `src/main/linux-executable-lookup.ts` | Skip relative PATH entries |
| `src/main/tray-service-linux.ts` | Resolve `gdbus` |
| `eslint.config.mjs` | Shrink one `platformChecks` entry |
| `doc/architecture/folder-structure.md`, `key-files.md` | New file |
| `integration-test/tests/browser/tor/tor.test.mjs` | New test |

## Files that need no change

`terminal-launcher.ts`, `terminal-launcher-linux.ts`, `terminal-startup-command.ts`, `terminal-service.ts`,
`tor-executable.ts`, `tor-service.ts`, `vlc-launcher.ts`, `external-executable-linux.ts`,
`browser-registration-linux.ts`, `sidecar-process.ts`, `renderer/api/terminal.ts`,
`renderer/api/external-executable-settings.ts`, `TerminalSection.ts`, `ipc/main/shell-handlers.ts`, `launcher/`.
