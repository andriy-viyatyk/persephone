# US-2634: The launcher sends the arguments, main resolves them

**Epic:** [EPIC-285](../../epics/EPIC-285.md) · **Findings:** NAT-4, NAT-B23, NAT-B31 · **Status:** Done

## Goal

`persephone-launcher.exe` only finds Persephone. It sends the arguments as typed and its folder; main alone decides what they mean,
so a relative path on a share and a `file:` address open.

## Background

- `launcher/src/main.rs` repeats the rules of `parseLaunchArguments` (`src/main/core/utils.ts`): `diff`, `--board`, addresses, relative paths.
  - NAT-B23: `fs::canonicalize` gives `\\?\UNC\server\share\…`; `clean_path` removes only `\\?\`, and main drops `UNC\server\…`.
  - NAT-B31: `file:///C:/a.txt` is not absolute for Rust and becomes `<cwd>\file:///C:/a.txt`.
- `src/main/app/pipe-server.ts` handles `OPEN`, `BOARD`, `DIFF`, `SHOW`, `END` (`handleConnection`, `handleMessage`); the server writes nothing.
  Each line goes through `receiveLaunch` (`launch-dispatch.ts`), which holds it until `appLifecycle.markStarted()` and during a quit.
- The released app (`v5.0.25`, the "old app") ignores an unknown line and calls `socket.end()` at `END`. Its `second-instance` handler reads
  Chromium's reordered command line (no lock data yet): switches (`--`, `-` and, on Windows, `/`) are moved ahead of the other arguments and
  Electron adds switches of its own.
- Only the launcher sends these pipe messages. The other sender is the test `a pipe message split inside a character opens the right file`
  (`integration-test/tests/core/startup/startup.test.mjs`, `OPEN`); `test-mode/profile.ts` and `integration-test/lib/launcher.mjs` only connect.
  `build/installer.nsh` and board shortcuts (`boardLaunchArguments`, `board-window-identity.ts`) start the launcher with a command line.

## Protocol

| Item | Rule |
|------|------|
| Request | `ARGS {"cwd":"…","args":["…"]}\nEND\n`. Pure ASCII: `"` and `\` are escaped with `\`, every other UTF-16 unit outside `0x20..0x7E` is `\uxxxx`. |
| `cwd` | The launcher's current folder; `""` when it cannot be read (main then resolves against its own folder, as today). |
| `args` | As typed, without the profile options; `--board x` attached as `--board=x`; `-name` → `.\-name`; `/name` → `\name` (`//server/share/x` → `\/server/share/x`, which `path.resolve` reads as `\\server\share\x`). The same list goes to `persephone.exe`. |
| Answer | `OK\n` (3 bytes) means "it is being opened": written inside the `receiveLaunch` callback, then the server ends the connection. It is written before the paths are resolved, so a slow `stat` on a share does not delay it. No other answer exists. `END` leaves a connection that waits for its answer open. |
| `SHOW` | No argument or only profile options: `SHOW\nEND\n`, write only, as today. |

- **Launcher order:** open the pipe read and write; in a thread write the request, then read exactly 3 bytes; the main thread waits 5 s. A blocking
  read on a `std::fs::File` pipe handle cannot time out, and the process exit ends the thread.
- **Taken** (`OK`, or the limit passed): the launcher ends. After the limit the message is in the pipe buffer of a busy app, or the app holds the launch.
- **Not taken** (no pipe, open fails, write fails, EOF or read error without `OK`): start `persephone.exe` with the arguments and `--profile=` /
  `--profile-dir=`. EOF without `OK` means: an old app (it ignores the line and closes; checked with Electron's Node: the client gets EOF about
  60 ms after `socket.end()`), a refused line, or an app that ended (quit or a crash during start) before it ran the launch. In none of these was
  anything opened, so there is no double open.
- **Quit in progress:** `receiveLaunch` holds the launch and reveals the windows with the save question; no `OK` yet. Quit cancelled → the callback
  runs: `OK`, the file opens. Quit goes through → the held callback is dropped and the connection is **left open**: it closes when the process ends,
  and only then does the launcher start `persephone.exe`. Closing it at once would start the new process while the old one still holds the
  single-instance lock. No `isDisposing` check is needed: a dropped callback never answers.
- **Held longer than 5 s:** the launcher ends as with a busy app. If the user then lets the quit go through, the launch is dropped (the console
  line of `app-lifecycle.ts`). Accepted: the save question was put in front of the user by this launch.
- **Launch while the app is disposing:** the pipe server is already closed (or the callback is dropped as above). With no pipe, `persephone.exe`
  starts while the ending app still holds the lock: `requestSingleInstanceLock` fails, the new process quits, and the ending app drops the
  `second-instance` launch ("A launch was dropped"). That is today's behaviour of every launch in this window of at most
  `SERVICE_QUIT_GATE_TIMEOUT_MS` (5 s); this task does not change it.
- **Pipe busy** (`ERROR_PIPE_BUSY`, many launches at once): the open fails → `persephone.exe` hands the arguments to the running app, as today.
  Nothing was written, so no double open.
- **App still starting:** the pipe server accepts the line; `receiveLaunch` queues until `markStarted()`, and `OK` follows then (or the limit passes).
- **Combinations:** new + new: `ARGS`/`OK`. New launcher + old app: EOF → second instance. Old launcher + new app: `OPEN`/`BOARD`/`DIFF`/`SHOW`
  unchanged, nothing is written back. Not running: the open fails → start. `AllowSetForegroundWindow(ASFW_ANY)` stays before every attempt.

### `persephone.exe` as a second instance of the old app (read in `v5.0.25`)

`parseApplicationProfile` + `launchOperands` run on the reordered command line, with the second process's working directory.

| Argument as the launcher passes it | Survives because |
|------------------------------------|------------------|
| relative path, `diff a b` | Not switches: their order among themselves is kept; `--…` switches are filtered out. |
| `--board=x` | Attached. A separate `--board x` would be torn apart, so the launcher attaches it. |
| `--profile=x`, `--profile-dir=d` | Attached. A separate `--profile x` would be torn apart; the launcher always writes the attached form. |
| `.\-name`, `\name`, `\/server/share/x` | No switch prefix (a `/name` in `diff` would be moved before `diff`). |

## Limits of the untrusted line

- A line, or an unfinished line, longer than 512 KiB (`MAX_PIPE_LINE`): the socket is destroyed. A Windows command line holds 32767 characters,
  so a real request stays below 256 KiB.
- `ARGS`: JSON object; `cwd` a string that is `""` or absolute; `args` an array of at most 4096 strings. Else refused, no `OK` (a real command
  line above 4096 arguments still opens through `persephone.exe`).
- One `console.warn("Pipe ARGS request refused: <fixed reason>")`; the line and its content are never logged.
- Only what opens something has an effect: `argumentOperands` drops every `--` argument except `--board`, and `parseLaunchArguments` returns only
  `file`, `url`, `diff`, `board` (board only for a folder with a manifest), which `OPEN`, `DIFF` and `BOARD` already reach.

## Behaviour: before → after

"Running" is through the pipe; "not running" is through `persephone.exe`.

| Arguments | Running: before → after | Not running: before → after |
|-----------|-------------------------|-----------------------------|
| none, or only `--profile` | front → same | starts → same |
| relative file, `.`, `..`, folder | opens (on-disk case, links followed) → opens as typed, like `persephone.exe` | same change |
| absolute file or folder | opens → same | opens → same |
| relative file, cwd on a share or a mapped drive | **nothing** → opens | **nothing** → opens |
| `file:` / `FILE:` address | **nothing** → opens | **nothing** → opens |
| `http://`, `https://` | URL → same | URL → same |
| `HTTP://` | ignored → ignored (main's rule; the window now comes to front) | ignored → same |
| `diff a b` | diff → same | diff → same |
| `diff`, `diff a` without enough files | opens files of those names if they exist → nothing, window to front | nothing → nothing |
| `--board x`, `--board=x` | board window → same | board window → same |
| lone `--board` | nothing → nothing | nothing → same |
| `-name`, `/dir/name` | opens → same | opens → same |
| `""` | opens the current folder → same | opens the current folder → same |
| missing file | nothing happens → window comes to front | starts, opens nothing → same |
| `\\?\C:\x` | prefix stripped → stripped by main | stripped → same |
| `\\?\UNC\s\x` | **nothing** → opens `\\s\x` | **nothing** → opens |
| drive-relative `D:x`, cwd on another drive | launcher's folder of `D:` → main's folder of `D:` (see Concerns) | launcher's folder of `D:` → same |
| cwd gone or unreadable | argument goes unresolved, main's folder → same | same |
| argument that is not valid Unicode | launcher aborts → sent unchanged | same |

## Implementation plan

Source files use CRLF line endings; keep them.

- [x] 1. Write the UI tests (below), build the unchanged launcher (`cargo build --release` in `launcher/`), run them, record the failures.
- [x] 2. `src/shared/platform.ts`, after `namesAnotherComputer`:

```ts
/** `\\?\C:\x` → `C:\x`, `\\?\UNC\server\share` → `\\server\share` (Windows only): the long-path prefix is no part of a name. */
export function withoutLongPathPrefix(value: string, windows: boolean = isWindows): string {
    if (!windows) return value;
    return value.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[A-Za-z]:\\)/, "");
}
```

- [x] 3. `src/main/core/utils.ts`: move the loop of `launchOperands` into an exported function, the one place that turns arguments into operands.

```ts
/** `--board x`, `--board=x` and the positional operands of a launch; every other `--` switch is dropped. */
export function argumentOperands(args: string[], skipAppPath = false): string[] {
    const operands: string[] = [];
    let skip = skipAppPath;
    for (let index = 0; index < args.length; index += 1) {
        // the three branches of today's loop, with `args` for `raw` and `skip` for `skipAppPath`
    }
    return operands;
}

export function launchOperands(argv: string[]): string[] {
    const { remainingArgs } = parseApplicationProfile(stripTestInstanceOptions(argv.slice(1)));
    // (keep the comment about the app path under `electron <appPath>`)
    return argumentOperands(remainingArgs, Boolean(process.defaultApp));
}
```

In the same file, one resolver for every path operand, used by `file`, `diff` and `--board`:

```ts
/** An operand as a path: long-path prefix removed, `file:` converted, resolved against the caller's folder. */
function resolveOperand(operand: string, cwd: string): string | undefined {
    const local = launchOperandToLocalPath(withoutLongPathPrefix(operand));
    return local === undefined ? undefined : path.resolve(cwd, local);
}
```

In `parseLaunchArguments` (the signature does not change):
- `--board`: before, `resolveBoardRoot(boardPath, cwd)` with the raw operand; after, `const resolved = resolveOperand(boardPath, cwd)`, skip when
  `undefined`, then `resolveBoardRoot(resolved, cwd)`.
- `diff`: `const firstPath = resolveOperand(firstOperand, cwd)` (same for the second); push only when both are defined and pass `isValidFilePath`.
- file: replace `launchOperandToLocalPath` + `path.resolve` with `resolveOperand`; `continue` on `undefined`. The `http://` / `https://` branch stays before it.

- [x] 4. `src/main/app/launch-dispatch.ts`: one "launch from outside" path for the second instance and `ARGS` (import `argumentOperands`,
  `parseLaunchArguments` from `../core/utils`).

```ts
/** Second instance: a launch with no inputs just reveals the app. */
export function handleSecondInstance(commandLine: string[], workingDirectory: string): void {
    openFromOutside(parseLaunchInputs(commandLine, workingDirectory));
}

/** The launcher's `ARGS` line: the arguments as typed and the caller's folder. */
export function handleLauncherArguments(args: string[], cwd: string): void {
    openFromOutside(parseLaunchArguments(argumentOperands(args), cwd));
}

function openFromOutside(inputs: LaunchInput[]): void {
    if (inputs.length === 0) openWindows.bringToFront();
    dispatchLaunchInputs(inputs);
}
```

- [x] 5. `src/main/app/pipe-server.ts` (owner of the line protocol and its limits). Import `handleLauncherArguments`. Add:

```ts
const MAX_PIPE_LINE = 512 * 1024;
const MAX_LAUNCH_ARGUMENTS = 4096;

/** The `ARGS` line of the launcher. Any process of this user can write it, so every part is checked. */
function readArgsRequest(json: string): { cwd: string; args: string[] } | undefined {
    let value: unknown;
    try { value = JSON.parse(json); } catch { return refuseArgs("not JSON"); }
    const { cwd, args } = (value ?? {}) as { cwd?: unknown; args?: unknown };
    if (typeof cwd !== "string" || (cwd !== "" && !path.isAbsolute(cwd))) return refuseArgs("bad folder");
    if (!Array.isArray(args) || args.length > MAX_LAUNCH_ARGUMENTS || !args.every((arg) => typeof arg === "string")) {
        return refuseArgs("bad arguments");
    }
    return { cwd, args: args as string[] };
}

function refuseArgs(reason: string): undefined {
    console.warn(`Pipe ARGS request refused: ${reason}.`);
    return undefined;
}

/** `OK` means that the launch runs now; a launch that is never run never answers. True: the connection waits for it. */
function takeArgsLine(socket: net.Socket, json: string): boolean {
    const request = readArgsRequest(json);
    if (!request) return false;
    receiveLaunch(() => {
        socket.end("OK\n");
        handleLauncherArguments(request.args, request.cwd);
    });
    return true;
}

function dropOversized(socket: net.Socket): void {
    console.warn("Pipe message refused: line too long.");
    socket.destroy();
}
```

In `handleConnection`, add `let awaitsAnswer = false;` beside `buffer` (one flag per connection). Before → after:

```ts
            if (line.trim() === "END") {
                socket.end();
                return;
            }

            receiveLaunch(() => handleMessage(line));
        }
    });
```
```ts
            if (line.trim() === "END") {
                // A held `ARGS` launch ends the connection with its answer, or the process exit closes it.
                if (!awaitsAnswer) socket.end();
                return;
            }

            if (line.length > MAX_PIPE_LINE) { buffer = ""; dropOversized(socket); return; }
            if (line.startsWith("ARGS ")) awaitsAnswer = takeArgsLine(socket, line.slice(5)) || awaitsAnswer;
            else receiveLaunch(() => handleMessage(line));
        }
        if (buffer.length > MAX_PIPE_LINE) { buffer = ""; dropOversized(socket); }
    });
```

A client that left before a held launch runs makes `socket.end("OK\n")` an error event, which the existing `error` handler ignores; the
launch still runs.

`handleMessage` and the `OPEN` / `BOARD` / `DIFF` / `SHOW` branches do not change (old launchers).

- [x] 6. `launcher/src/main.rs`: replace the whole file with the listing below (compiled and its tests run in a scratch folder). Gone:
  `is_url`, `resolve_path`, `clean_path`, `resolve_arg`, the message builder, the cold-start resolver and `current_dir` (a child inherits it).

```rust
// persephone-launcher: Fast entry point for file/URL opening.
//
// It only finds Persephone: what an argument means is decided by the app (parseLaunchArguments).
//
// Protocol on the profile's named pipe:
//   SHOW\nEND\n                                  — bring the window to front (no arguments)
//   ARGS {"cwd":"…","args":["…"]}\nEND\n          — the arguments as typed, pure ASCII JSON
// The app answers OK\n to ARGS when it has taken the line. No answer (an older app closes the connection) or no
// pipe: persephone.exe is started with the same arguments, and hands them to a running instance by itself.

#![windows_subsystem = "windows"]

use std::env;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Read, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

const DETACHED_PROCESS: u32 = 0x00000008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x00000200;
const ASFW_ANY: u32 = 0xFFFFFFFF;
/// How long the app has to answer. After it the app is busy and has the message.
const ANSWER_LIMIT: Duration = Duration::from_secs(5);

#[link(name = "user32")]
extern "system" {
    fn AllowSetForegroundWindow(process_id: u32) -> i32;
}

/// Grant any process permission to steal foreground focus.
/// The launcher is the foreground app (just launched by Explorer),
/// so Windows allows it to pass this right to persephone.
fn allow_foreground() {
    unsafe { AllowSetForegroundWindow(ASFW_ANY); }
}

fn get_pipe_path(profile: Option<&str>) -> String {
    let username = env::var("USERNAME").unwrap_or_else(|_| "unknown".to_string());
    format!(r"\\.\pipe\persephone-{}{}", username, profile.map(|name| format!("-{}", name)).unwrap_or_default())
}

#[derive(Default)]
struct Launch {
    profile: Option<String>,
    profile_dir: Option<String>,
    /// Everything but the profile options, safe to put on a command line.
    args: Vec<OsString>,
}

/// An argument that starts like a switch and is no known option is a file name: Chromium must not read it as a switch.
/// `-name` becomes `.\-name`; the rooted `/name` becomes `\name`, the same path.
fn file_argument(arg: &OsStr) -> OsString {
    let text = arg.to_string_lossy();
    if text.starts_with('-') && text != "--board" && !(text.starts_with("--board=") && text.len() > "--board=".len()) {
        let mut name = OsString::from(r".\");
        name.push(arg);
        name
    } else if text.starts_with('/') {
        let mut units: Vec<u16> = arg.encode_wide().collect();
        units[0] = u16::from(b'\\');
        std::os::windows::ffi::OsStringExt::from_wide(&units)
    } else {
        arg.to_os_string()
    }
}

/// `None`: a bad profile option. The original arguments go to persephone.exe, which shows the error.
fn parse_options(args: &[OsString]) -> Option<Launch> {
    let mut launch = Launch::default();
    let mut rest = Vec::new();
    let mut remaining = args.iter();
    while let Some(arg) = remaining.next() {
        let text = arg.to_string_lossy();
        if text == "--profile" || text.starts_with("--profile=") {
            let value = match text.strip_prefix("--profile=") {
                Some(value) => value.to_ascii_lowercase(),
                None => remaining.next()?.to_string_lossy().to_ascii_lowercase(),
            };
            let valid = !value.is_empty() && value.len() <= 32 && value != "default"
                && value.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-');
            if launch.profile.is_some() || !valid { return None; }
            launch.profile = Some(value);
        } else if text == "--profile-dir" || text.starts_with("--profile-dir=") {
            let value = match text.strip_prefix("--profile-dir=") {
                Some(value) => value.to_string(),
                None => remaining.next()?.to_string_lossy().to_string(),
            };
            if launch.profile_dir.is_some() || value.is_empty() || value.starts_with("--") { return None; }
            launch.profile_dir = Some(std::path::absolute(value).ok()?.to_string_lossy().to_string());
        } else {
            rest.push(arg);
        }
    }
    if launch.profile_dir.is_some() && launch.profile.is_none() { return None; }

    // `--board x` is attached: Chromium moves switches ahead of values in the command line a running instance
    // receives, which would separate an option from its value.
    let mut rest = rest.into_iter().peekable();
    while let Some(arg) = rest.next() {
        if arg == "--board" && rest.peek().is_some() {
            let mut attached = OsString::from("--board=");
            attached.push(rest.next()?);
            launch.args.push(attached);
        } else {
            launch.args.push(file_argument(arg));
        }
    }
    Some(launch)
}

/// Pure ASCII, so no file name can break the line. UTF-16 units are written as they are, lone surrogates too.
fn push_json_string(out: &mut String, value: &OsStr) {
    out.push('"');
    for unit in value.encode_wide() {
        match unit {
            0x22 | 0x5c => { out.push('\\'); out.push(char::from(unit as u8)); }
            0x20..=0x7e => out.push(char::from(unit as u8)),
            _ => out.push_str(&format!("\\u{unit:04x}")),
        }
    }
    out.push('"');
}

fn args_message(cwd: &OsStr, args: &[OsString]) -> String {
    let mut message = String::from("ARGS {\"cwd\":");
    push_json_string(&mut message, cwd);
    message.push_str(",\"args\":[");
    for (index, arg) in args.iter().enumerate() {
        if index > 0 { message.push(','); }
        push_json_string(&mut message, arg);
    }
    message.push_str("]}\nEND\n");
    message
}

fn send_show(pipe_path: &str) -> io::Result<()> {
    fs::OpenOptions::new().write(true).open(pipe_path)?.write_all(b"SHOW\nEND\n")
}

/// True when the app has the message: it answered, or it is too busy to answer within the limit.
/// False (no pipe, a failed write, closed without an answer) means that nothing was opened.
fn send_args(pipe_path: &str, message: String) -> bool {
    let Ok(mut pipe) = fs::OpenOptions::new().read(true).write(true).open(pipe_path) else { return false };
    // A read of a pipe handle cannot time out, so a thread does the exchange; the process exit ends it.
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut answer = [0u8; 3];
        let taken = pipe.write_all(message.as_bytes()).is_ok()
            && pipe.read_exact(&mut answer).is_ok()
            && &answer == b"OK\n";
        let _ = sender.send(taken);
    });
    receiver.recv_timeout(ANSWER_LIMIT).unwrap_or(true)
}

/// persephone.exe is in the same directory as the launcher. The child inherits the current folder.
fn spawn_persephone(args: &[OsString]) {
    let launcher_path = env::current_exe().unwrap_or_default();
    let launcher_dir = launcher_path.parent().unwrap_or_else(|| Path::new("."));
    // We don't care if spawn fails — nothing we can do about it
    let _ = Command::new(launcher_dir.join("persephone.exe"))
        .args(args)
        .creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
        .spawn();
}

fn main() {
    let original: Vec<OsString> = env::args_os().skip(1).collect();
    let Some(mut launch) = parse_options(&original) else {
        spawn_persephone(&original);
        return;
    };
    let pipe_path = get_pipe_path(launch.profile.as_deref());
    allow_foreground();
    let taken = if launch.args.is_empty() {
        send_show(&pipe_path).is_ok()
    } else {
        let cwd = env::current_dir().unwrap_or_default();
        send_args(&pipe_path, args_message(cwd.as_os_str(), &launch.args))
    };
    if !taken {
        if let Some(name) = &launch.profile { launch.args.push(format!("--profile={name}").into()); }
        if let Some(dir) = &launch.profile_dir { launch.args.push(format!("--profile-dir={dir}").into()); }
        spawn_persephone(&launch.args);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(values: &[&str]) -> Vec<OsString> { values.iter().map(OsString::from).collect() }

    #[test]
    fn options_are_split_and_switch_like_names_are_protected() {
        let launch = parse_options(&os(&["--board", "--profile", "Dev", "x", "-a.txt", "/b", "--board=y"])).unwrap();
        assert_eq!(launch.profile.as_deref(), Some("dev"));
        assert_eq!(launch.args, os(&["--board=x", r".\-a.txt", r"\b", "--board=y"]));
        assert_eq!(parse_options(&os(&["--board"])).unwrap().args, os(&["--board"]));
        assert_eq!(parse_options(&os(&["//s/h/x"])).unwrap().args, os(&[r"\/s/h/x"]));
        assert!(parse_options(&os(&["--profile", "default"])).is_none());
        assert!(parse_options(&os(&["--profile-dir", "d"])).is_none());
    }

    #[test]
    fn the_message_is_ascii_json() {
        assert_eq!(args_message(OsStr::new(r"C:\a"), &os(&["q\"\n\u{0456}\u{1F642}"])),
            "ARGS {\"cwd\":\"C:\\\\a\",\"args\":[\"q\\\"\\u000a\\u0456\\ud83d\\ude42\"]}\nEND\n");
    }
}
```

- [x] 7. `cargo test --bin persephone-launcher` and `cargo build --release` in `launcher/`; `npm run typecheck`, `npm run lint`.
- [x] 8. Run the tests again (they use `launcher/target/release/persephone-launcher.exe`, so build first); record the results here.

## Tests

New module `integration-test/tests/core/startup/launcher.test.mjs`; every name starts with `launcher:`. Run:
`npm run test:ui -- --area core/startup --test "launcher:"`. All `requires` include `"windows"`; tests that reach the app also `"launch"`.

**Safety (hard rules of the module):**
- Never run the launcher from its build folder or an installation: each test copies `launcher/target/release/persephone-launcher.exe` into its own
  `ctx.fixture` folder. Next to the copy is either no `persephone.exe` or the stub. A missing build fails the test with "run cargo build --release in launcher/".
- Every call names a profile: the test app (`--profile uitest --profile-dir <(await ctx.app.main.runtime.paths).userData>`) or a throwaway one
  (`--profile uitest-l<pid>`, `--profile-dir` inside the fixture folder). One helper adds the options; no call is made without it.

Helpers in the module: `runLauncher(args, cwd)` (spawn, `stdio: "ignore"`, resolves with exit code and duration, kills after 20 s);
`fakeApp(profile, onData)` (`net` server on `\\.\pipe\persephone-<user>-<profile>`, closed in `finally`); `buildStub(dir)` (writes a Rust source and
runs `rustc` to make `persephone.exe`, which writes its current folder and arguments, one per line, to `started.txt` by write and rename).
Pages opened by a test are closed in `finally`.

| Test | What it does | Unfixed code |
|------|--------------|--------------|
| `launcher: a file: address opens in the running app` | `runLauncher([pathToFileURL(file).href])`; wait for the page | Fails: `OPEN <cwd>\file:…` is dropped |
| `launcher: a relative file in a share folder opens` | cwd = `\\localhost\<drive letter>$\…` form of the fixture folder, argument `unc.txt`; page `filePath` is the UNC path | Fails: `OPEN UNC\localhost\…` is dropped |
| `launcher: relative names and diff open in the running app` | `-dash.txt` alone, then `diff a.txt b.txt`; page and compare appear | Passes (regression guard for `.\-` and `diff`) |
| `launcher: an ARGS line is answered and a bad one refused` | Raw socket to the test pipe: a valid `ARGS` gets `OK` and the file opens; a `\\?\` path gives a `filePath` without the prefix; `ARGS not-json`, a numeric `cwd`, a non-string argument end without bytes and add no page | Fails: no `OK` |
| `launcher: an ARGS line during a held quit is answered after the cancel` | Hold a quit as in `shell/lifecycle/lifecycle.test.mjs` (`swallowBeforeQuit`, `app.quit()`, `resolveWindowClose` `prompting`); write `ARGS` + `END`: no bytes and no close within 1 s, no page. Cancel: `OK`, then the page. `finally`: restore `send`, `ctx.restartApp()` | Fails: the socket closes at `END` with no `OK` |
| `launcher: an old app gets the arguments through persephone.exe` | Fake app that only calls `socket.end()` at `END`; stub. Arguments `notes.txt`, `--board x`, `-dash`, `/docs/a`, a Cyrillic name | Fails: the old launcher is content with the write, the stub is never started. Fixed: `started.txt` holds the cwd and `notes.txt`, `--board=x`, `.\-dash`, `\docs/a`, the name, `--profile=…`, `--profile-dir=…` |
| `launcher: a busy app is not started a second time` | Fake app that never answers; stub; the launcher ends with 0 after 4–10 s, no `started.txt`; the received bytes are ASCII and `JSON.parse` gives the cwd and arguments | Fails: an `OPEN` line arrives |
| `launcher: without an app the arguments are passed as typed` | No server; stub; relative argument | Fails: the old launcher passes an absolute path |

- `\\localhost\C$` works for the development user without elevation (checked: listing, and a child process with that cwd), so no `subst` mapping is
  needed. `subst` could not show NAT-B23: it gives a drive letter, not a UNC path.
- Rust: the two tests in the listing (options, `.\-` and `\` rules, ASCII JSON).
- A quit that goes through while a launch is held is not tested: it ends the test app, and the restart that follows would need a second process
  outside the harness. That Electron releases the lock before the process closes the pipe is its quit order and was not checked here.
- The existing `OPEN` pipe test stays unchanged and covers old launchers.
- Results: unfixed run — 1 passed, 7 failed, 0 skipped; fixed run — 8 passed, 0 failed, 0 skipped.
- Live check: in the dev app (profile `dev`) a copy of the new launcher with `--profile=dev` opens a relative file.

## Implementation notes

- **Unfixed run** (old launcher build and old main), per test:
  - `file:` address and share folder: `Timed out after 10000 ms waiting for callback; last value: undefined` (no page).
  - `ARGS` line: `Expected "" toBe "OK\n".`
  - Held quit: `Expected true toBe false.` (the connection ended at `END`).
  - Old app: `Timed out after 5000 ms waiting for callback; last value: false` (stub never started).
  - Busy app: `Expected false toBe true.` (the launcher ended at once).
  - Without an app: the launcher passed `…\no-app\sub/../typed.txt` instead of `sub/../typed.txt`.
  - Passed: relative names and diff (regression guard).
- The area of the module is its folder, `core/startup`; `--area core/startup/launcher` matches nothing.
- The `ARGS` test also sends a 600 KiB unfinished line and expects the connection to end.
- `launcher/src/main.rs` is the listing above after `rustfmt`. `cargo fmt --check` still reports the untouched `test_main.rs`
  (before: 12 differences in both files; after: 2, all in `test_main.rs`). `cargo test` 2 passed, `cargo clippy --all-targets` clean.
- **Old launcher with the new app** (checked once with a temporary test against the test app, not kept): `SHOW` restored a minimized
  window, `OPEN`, `diff` and `--board` opened as before.
- **Live check:** a copy of the new launcher with `--profile=dev` opened a relative file in the dev app.
- Not run: the existing test `a pipe message split inside a character opens the right file` (unchanged).

## Concerns (resolved)

- **Drive-relative path on another drive** (`persephone-launcher D:notes.txt` typed on `C:`) with a running app: main has its own current folder
  for `D:`. Accepted: rare, `persephone.exe` behaves so today, and resolving it would put a path rule back into the launcher.
- **Relative paths are no longer canonicalized:** a tab shows the name as typed and a link or junction is not followed, as with `persephone.exe`.
  A mapped drive stays a drive letter.
- **Old app that hangs for more than 5 s:** the launcher ends, and the old app ignores the line later. Accepted: needs both at once, during an update only.
- **`/name` → `\name`** is the `.\-name` rule for Chromium's third switch prefix; it names the same path.
- **A separate `--board x` is attached by the launcher.** This is the one thing it still knows about `--board`: without it the old app and any second
  instance that reads Chromium's command line lose the value.
- **Foreground right:** `OK` comes before the window is raised and the launcher may end first. The grant of `AllowSetForegroundWindow` does not
  depend on that, as today.
- **Development builds:** board shortcuts of a dev app call the installed launcher (`getBoardLauncherPath`). A new installed launcher and an older
  dev app fall back to the installed `persephone.exe`; this is the old-app path and needs no code.

## Documentation step

- `doc/architecture/platform.md` (instance endpoint paragraph): the launcher sends `ARGS` with its folder and waits for `OK`; `OPEN`, `BOARD`,
  `DIFF`, `SHOW` stay for older launchers; the launcher no longer resolves paths.
- `doc/architecture/pages-architecture.md` (cold-start inputs) and `doc/architecture/key-files/automation-mcp.md` (pipe server): check the wording.
- `assets/guides/whats-new.md`: the launcher now opens relative files on a network share and `file:` addresses.

## Acceptance criteria

- [ ] A relative file name typed in a share folder and a `file:` address open, with the app running and not running.
- [ ] The launcher holds no rule about `diff`, addresses or relative paths.
- [ ] New launcher with old app opens each argument once; old launcher with new app works as before.
- [ ] A launch during a held quit opens after a cancel; `OK` is never sent for a launch that is not run.
- [ ] A busy app does not get a second start; a missing app gets the arguments as typed.
- [ ] A malformed or oversized `ARGS` line opens nothing and logs one line without its content.
- [ ] The launcher tests, `cargo test`, `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `launcher/src/main.rs` | Rewritten: options, `ARGS`, answer with limit |
| `src/main/app/pipe-server.ts` | `ARGS` line, `OK`, limits |
| `src/main/app/launch-dispatch.ts` | `handleLauncherArguments`, shared `openFromOutside` |
| `src/main/core/utils.ts` | `argumentOperands`, `resolveOperand` |
| `src/shared/platform.ts` | `withoutLongPathPrefix` |
| `integration-test/tests/core/startup/launcher.test.mjs` | New |
| `doc/architecture/`, `assets/guides/whats-new.md` | Documentation step |

## Files that need no change

`launcher/src/test_main.rs`, `launcher/Cargo.toml` and `Cargo.lock` (no new crate), `launcher/build.rs`, `src/main.ts`, `src/main/app/launch-inputs.ts`,
`launch-operand.ts`, `launcher-path.ts`, `application-profile.ts`, `main-setup.ts`, `src/main/test-mode/profile.ts`, `board-window-identity.ts`,
`board-shortcut*.ts`, `build/installer.nsh`, `electron-builder.yml`, `.github/workflows/publish.yml`, `integration-test/tests/core/startup/startup.test.mjs`,
the harness under `integration-test/lib/`.
