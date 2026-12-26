# Platform identity and application profiles

## Platform identity and feature availability

`src/shared/platform.ts` is the pure shared owner of the Node platform value and the `isWindows`, `isLinux`, and
`isMac` predicates. It has no Electron dependency, so main and renderer code can use the same identity helpers.
`src/shared/platform-features.ts` owns the static availability matrix for platform-specific features; callers use
`getPlatformFeature(id)` for an `{ available, reason? }` result. An unavailable result also carries a
`reasonMessage` catalog key. `featureUnavailableReason(id)` returns the English reason (MCP, scripting, logs, thrown
errors) and `translatedFeatureUnavailableReason(id)` the same reason in the UI language. Settings sections,
quick-settings entries and creatable items declare a `requiresFeature` id, which `isFeatureRequirementMet`
evaluates. UI surfaces hide unavailable features, while MCP and scripting entry points return the shared reason. The
matrix describes implemented availability. A slot may also be `"probed"` (`desktop.tray` on Linux): the static
answer is "unavailable", `platformFeatureSupport(id)` reports `"yes" | "probed" | "no"`, and the backend decides at
run time.

**Per-concern platform backends.** Each OS-facing concern (file clipboard, tray, default-browser registration, board
shortcut, executable lookup, terminal launcher, browser file-access roots) has an owner module that declares a
backend interface and selects the implementation with `selectPlatformBackend(featureId, slots)` in
`src/shared/platform-backend.ts`. The backends are `*-windows.ts` and `*-linux.ts` files beside the owner. Selection
is tied to the feature table: when the feature is available the slot's factory runs once at selection (a missing
slot throws, so the table and the backends cannot disagree); when it is unavailable the selected backend is an
unsupported one whose every method throws `codedError("unsupported-platform", reason)`. Backend interfaces hold
methods only (no data members, no member named `then` or `toJSON`). Because the unsupported backend throws
synchronously, an owner with promise-returning backends wraps the call in an `async` function. A caller that wants a
soft answer on an unsupported platform asks the feature table first. The renderer cannot load main-process backends,
which is why the link between table and backends runs through selection and not through the table reading the
backends.

The ESLint platform-check rule in `eslint.config.mjs` counts `process.platform`, `os.platform()` and `isLinux` /
`isWindows` / `isMac` uses outside the platform modules and backends. A remaining use is listed in the
`platformChecks` allowlist as `{ max, reason }`; the budget must match the real count and shrinks as call sites move
into backends. `toForwardSlashPath` in `src/shared/platform.ts` is the shared native-to-forward-slash path
conversion.

Renderer paths go through `src/renderer/core/utils/file-path.ts`, which uses the current platform's native path
semantics. Backslashes are separators on Windows and ordinary filename characters on POSIX; path comparisons
preserve case on POSIX. Application shortcuts whose identities are centrally owned use `src/shared/keymap.ts` for
their key, modifiers, and display label, with `Ctrl` as the primary modifier except on macOS (`Cmd`). Letter shortcuts
match on any keyboard layout through `src/shared/shortcut-keys.ts`.

Coding rules for platform code are in [coding-style.md](../standards/coding-style.md#platform-specific-behavior).

## Application profiles

The optional `--profile` argument selects a separate application data root at `<Electron
appData>/persephone-profiles/<name>`. Electron supplies the platform-specific `appData` location. Names are
normalized to lowercase and limited to 1–32 ASCII letters, digits, and hyphens; `default` is reserved. Without the
option, the existing data root remains in use. Main sets Electron's `userData` and `sessionData` before acquiring
the single-instance lock, and the platform-specific instance endpoint routes requests by profile. Board window
identities and shortcuts retain the profile as well. This application profile is separate from the browser profiles
that select session partitions within an application instance.

`--profile-dir <path>` overrides the data root for a named profile and requires `--profile <name>`; using it alone
is an argument error. The path is resolved to an absolute path. The profile name still determines the instance
identity, ports and endpoint routing, and board-window relaunches retain both options.

The instance endpoint is a Windows named pipe on Windows and a Unix-domain socket under `$XDG_RUNTIME_DIR` on Linux.
If the Linux runtime directory is unset, the socket server does not start and profile probing fails closed. On
Linux, startup probes an existing socket before reclaiming a stale socket path, and shutdown removes the socket
owned by that process. Linux launches hand off through Electron's single-instance lock and `second-instance` event;
the Rust named-pipe launcher remains Windows-only. Every pipe message, the `second-instance` handler and the startup
launch row go through `src/main/app/launch-dispatch.ts`; a `BOARD <path>` message is parsed by `parseLaunchArguments`
like any other launch input. The launcher passes options in `--name=value` form, and a second instance hands its
original command line over in the lock data, because Chromium reorders the one it forwards. One `resolveBoardRoot`
rule (a folder with a board manifest) decides board paths, so the pipe cannot open a window for any other path.

The Windows launcher only finds Persephone; main decides what an argument means. With no argument it sends `SHOW`.
Otherwise it sends one `ARGS <json>` line (`{ "cwd", "args" }`, pure ASCII) and `END`, and main resolves the
arguments with `argumentOperands` and `parseLaunchArguments` (`src/main/core/utils.ts`), as for every other entry
point. Main answers `OK` when it runs the launch, so a launch held by a quit is not answered early. When the pipe is
missing or closes without an answer (an app that does not know `ARGS`), the launcher starts `persephone.exe` with the
same arguments; when no answer comes within its limit the app is busy and has the message, and nothing more is
started. The pipe is untrusted text: a request with a wrong shape or an oversized line is refused. The `OPEN`,
`BOARD`, `DIFF` and `SHOW` lines stay for older launchers.

Main passes the profile name to renderer windows at creation. Unconfigured named profiles use ports 7965 (MCP), 7800
(Mneme), 7966 (video streaming), and 9052 (Tor); explicit settings still take precedence. Named profiles do not
register as the system default browser or run the automatic application update check.
