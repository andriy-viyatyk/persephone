# US-2638: Mneme ends with Persephone and listens only on loopback

Epic: [EPIC-285](../../epics/EPIC-285.md) (design section "US-2638" is binding). Findings: NAT-B26, NAT-B30 and the `--locked` small item of
[12-native-crates.md](../../reviews/code-review-2026-12-24/12-native-crates.md). Implement **after** US-2637 (both edit `main.rs` and `server.rs`).

## Goal

A Mneme that Persephone started ends when Persephone is gone, also after a crash. Mneme never listens on the network, says why when it refuses to
start, and Persephone shows that reason. Release builds use the committed lock files.

## Background

- `mneme/src/mcp/server.rs`: `serve(cfg, config_path, bind, port)` builds a runtime, `ServerState::new` (waits up to 5 s for the roots), binds, prints
  `listening on {bind}:{port}`, and runs `serve_until` until a `CancellationToken` (Ctrl-C) fires, at most `SHUTDOWN_GRACE` (3 s) plus
  `RUNTIME_GRACE` (2 s). Nothing reads stdin.
- `rmcp` 1.7 allows only the `Host` values `localhost`, `127.0.0.1`, `::1` by default: a server bound to `127.0.0.2` would start and refuse every
  request.
- `TcpListener::bind(("[::1]", port))` cannot work: the tuple form takes a bare IPv6 address.
- `mneme/src/config.rs`: `TransportConfig.token: Option<String>` is read by nothing. No `deny_unknown_fields`: an unknown key is ignored silently;
  `token = 5` fails the start. `Env::prefixed("MNEME_")` has no split, so only `MNEME_TRANSPORT='{bind="…"}'` can set the bind address
  (`MNEME_BIND`, `MNEME_TOKEN` do nothing). A TOML syntax error's text quotes the offending line (it could hold the token).
- `roots/config_file.rs` edits only `[[roots]]`: a `token` line survives a save.
- `src/main/processes/sidecar-process.ts` (also used by Tor and the clipboard watcher): `spawn(exe, args, spawnOptions)` with default stdio, so the
  child has a stdin pipe; a start failure reports only `"<name> exited with code N"`. stderr is logged and thrown away.
- `mneme-service.ts`: `getMnemeExePath()` is `persephone(.exe)`'s folder when packaged, `mneme/target/release` in development. There is no setting
  or environment override. **The Mneme that Persephone starts is always the one built with it**, so the flag is passed unconditionally. An older
  dev build answers `error: unexpected argument '--exit-with-parent' found` (exit 2), which step 3 puts into the toast; rebuild with
  `npm run mneme:build`.
- **The pipe stays open for Persephone's life:** `mneme-service` never writes or ends it; `proc` is held until `stop`. No other child holds the write
  end: libuv creates the parent end non-inheritable on Windows and close-on-exec on Linux, so later `spawn`s and `exec`s do not keep it.
- On Windows libuv puts non-detached children into a job that ends with the parent, so Mneme already ends there. The flag matters on Linux.
- The start error reaches the toast: `applyMneme` (`src/renderer/api/settings/settings-effects.ts`) shows `api.mnemeFailedToStart` with
  `status.error`; the config page's restart shows `mneme.restartFailed` with it.

## Implementation plan

### 1. `mneme/src/config.rs`

- [ ] `TransportConfig` (rewrite the doc comment: loopback only, no authentication); add the two fields to `Default`:

```rust
// before
    #[serde(default)]
    pub token: Option<String>,
// after
    /// Accepted and without effect: there is no access token. The value is not kept.
    #[serde(default, skip_serializing)]
    pub token: Option<IgnoredAny>,
    /// Keys that Mneme does not know, for the warning at start.
    #[serde(flatten, skip_serializing)]
    pub unknown: BTreeMap<String, IgnoredAny>,
```

  (`serde::de::IgnoredAny`, `std::collections::BTreeMap`.) Any type of `token` now starts; an unknown key starts.

- [ ] `load`: before the figment merge, parse the file once so that a syntax error is one line without a quote of the file:

```rust
if path.exists() {
    read_toml(path)?;            // error: "<path>: line 7: <TomlError::message() with newlines as "; ">"
    figment = figment.merge(Toml::file(path));
}
```

  `fn read_toml(path) -> Result<(String, toml_edit::ImDocument<String>)>`: `read_to_string`, strip a BOM, `ImDocument::parse(text.clone())`; the line is
  `text[..err.span().start].matches('\n').count() + 1` (omit when there is no span).

- [ ] The one bind rule:

```rust
/// The host to listen on when `bind` names this computer only: `localhost`, 127.0.0.0/8 or `::1`,
/// each also in brackets. Without the brackets.
pub fn loopback_host(bind: &str) -> Option<String> {
    let bare = bind.strip_prefix('[').and_then(|s| s.strip_suffix(']')).unwrap_or(bind);
    if bare.eq_ignore_ascii_case("localhost") {
        return Some("localhost".to_string());
    }
    bare.parse::<std::net::IpAddr>().ok().filter(|ip| ip.is_loopback()).map(|ip| ip.to_string())
}

/// [`loopback_host`], or why Mneme does not start.
pub fn listen_host(path: &Path, bind: &str) -> Result<String>
```

  The error of `listen_host`: `Mneme listens only on this computer. Line 5 of <path> sets bind = "0.0.0.0". Set it to "127.0.0.1" or remove it.`
  The line comes from `read_toml`: the span of `doc.get("transport")?.get("bind")?` when its string equals `bind` (works for a table and an inline
  table). Otherwise the value came from the environment: `MNEME_TRANSPORT sets bind = "…". …`.

### 2. `mneme/src/mcp/server.rs` and `main.rs`

- [ ] `main.rs`: `Serve` gets

```rust
/// Stop when standard input reaches its end (the program that started Mneme is gone).
#[arg(long)]
exit_with_parent: bool,
```

  and passes it: `mcp::serve(cfg, config_path, &bind, port, exit_with_parent)?`.

- [ ] `serve`:

```rust
pub fn serve(cfg: Config, config_path: PathBuf, bind: &str, port: u16, exit_with_parent: bool) -> Result<()> {
    // Before anything is opened: an address of the network ends the start.
    let host = config::listen_host(&config_path, bind)?;
    if cfg.transport.token.is_some() {
        tracing::warn!("`[transport] token` has no effect: Mneme has no access token and listens only on this computer");
    }
    for key in cfg.transport.unknown.keys() {
        tracing::warn!("unknown key `[transport] {key}` is ignored");
    }
    // runtime as before; inside block_on:
    let stop = CancellationToken::new();
    if exit_with_parent {
        stop_at_end_of_input(stop.clone());      // before the roots are opened
    }
    let state = ServerState::new(cfg, config_path)?;
    if stop.is_cancelled() {                     // the parent went while the roots were opening
        state.shutdown();
        return Ok(());
    }
    state.spawn_fanout();
    let listener = TcpListener::bind((host.as_str(), port)).await?;
    let address = listener.local_addr()?;
    // `localhost` is a name: what it led to must be this computer too.
    // if !address.ip().is_loopback() → Err(MnemeError::Config(..."localhost" does not lead to this computer...))
    let _ = writeln!(std::io::stdout(), "listening on {address}");   // never panics on a closed pipe
    // ctrl_c as before, with `stop`
    let authority = if host.contains(':') { format!("[{host}]") } else { host.clone() };
    serve_until(listener, state, host, format!("http://{authority}:{}", address.port()), stop).await
}

/// A thread of its own: a blocked read must not hold the runtime's shutdown.
fn stop_at_end_of_input(stop: CancellationToken) {
    std::thread::spawn(move || {
        // The end, or a pipe that cannot be read: the parent is gone either way.
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        tracing::info!("standard input closed; stopping");
        stop.cancel();
    });
}
```

  `serve_until` takes `host` and adds it to the allowed hosts, so that `127.0.0.2` answers:
  `.with_allowed_hosts(["localhost".into(), "127.0.0.1".into(), "::1".into(), host])`. Update the unit test `serve_ends_with_an_open_stream`
  (passes `"127.0.0.1".to_string()`) and the two comments.

- [ ] `main.rs`, `main()`: the reason as one last line that the spawner can read:

```rust
// before
eprintln!("error: {e}");
// after
let _ = writeln!(std::io::stderr(), "error: {}", e.to_string().lines().collect::<Vec<_>>().join(" "));
```

- [ ] `main.rs`, `init_logging`: add `.log_internal_errors(false)` to both `fmt::layer()`s. Without it `tracing-subscriber` 0.3.23 calls `eprintln!`
  when a write to stderr fails; with the parent gone that panics (release: abort).

### 3. `src/main/processes/`

- [ ] `sidecar-process.ts`, new option (opt-in, so nothing of Tor or the clipboard watcher changes):

```ts
/** Reads the reason of a failed start from a stderr line; the last one found is added to the error. */
failureReason?: (line: string) => string | undefined;
```

  In `spawnAndAwaitReady`: keep `stderrRemainder` and `reason`; in the stderr `data` handler keep the logging and, when `failureReason` is set, split
  into lines like stdout and set `reason = this.options.failureReason(line.trim()) ?? reason`. In `close`, before `finish`, read the remainder, then:

```ts
// before
error: `${name} exited with code ${code}`,
// after
error: `${name} exited with code ${code}${reason ? `: ${reason.slice(0, 500)}` : ""}`,
```

  The timeout and spawn errors already say what happened.

- [ ] `mneme-service.ts`:

```ts
failureReason: (line) => line.startsWith("error: ") ? line.slice("error: ".length) : undefined,
…
["serve", "--port", String(currentPort), "--config", configPath, "--exit-with-parent"],
```

**Stop, restart and quit stay as they are** (`sidecar.stop()` / `stopAndWait()`, a kill). `stopAndWaitGracefully` gains nothing: writes are atomic and
the index is crash safe. It would cost: `setMnemeEnabled(false)` is synchronous and a quick enable would meet the old process on the port, and the
quit disposers have 5 s in total (`SERVICE_QUIT_GATE_TIMEOUT_MS`), the same as the sidecar's exit limit. If the app quits before the kill lands,
the closed pipe ends Mneme anyway.

### 4. Workflow

- [ ] `.github/workflows/publish.yml`: add `--locked` to all five `cargo build --release` (launcher, snip-tool, mneme on Windows; mneme, snip-tool on
  Linux). `linux-ci.yml` and `linux-distros.yml` build no crate. Do not start a workflow.
- Checked: the three committed `Cargo.lock` files are current (`cargo metadata --locked --offline --filter-platform x86_64-pc-windows-msvc`, exit 0).
  No task of this epic may leave a changed `Cargo.toml` without its lock file. These commands can touch the tracked
  `snip-tool/target/.rustc_info.json`: do not stage it.

### 5. Documents (no general rewrite: NAT-7 is not in scope)

- [ ] `mneme/mneme.example.toml`, `[transport]`: remove the `token` line; `bind` comment: `# only this computer: 127.0.0.0/8, ::1 or localhost;
  anything else is refused (there is no access token)`.
- [ ] `mneme/README.md`: CLI line `mneme serve [--port N] [--exit-with-parent]`; "MCP surface": loopback only, other addresses refused, readiness line
  shows the listening address, `--exit-with-parent` stops at the end of stdin; invariant "Single transport": remove "networked/Azure adds
  bearer/OAuth".
- [ ] `assets/guides/mneme.md`, "Enabling Mneme", after "…shows a notification with the failure reason.": "Mneme listens only on this computer: a
  `bind` address in `mneme.toml` that is not loopback stops the start, and the notification names the line. A `token` setting has no effect."
- [ ] `assets/guides/whats-new.md` (5.0.26, fixes): Mneme refuses a network bind address and says why; on Linux it no longer stays running after
  Persephone crashes. `npm run guides:check`.

No new catalog message.

## Tests

### Rust: `mneme/tests/serve_process.rs` (new)

Spawns `env!("CARGO_BIN_EXE_mneme")` with its own `--config` under `CARGO_TARGET_TMPDIR` (`[model] path` = an empty folder there, no roots),
`--port 0`, stdin/stdout/stderr piped, `MNEME_TRANSPORT`, `MNEME_ROOTS`, `MNEME_MODEL`, `MNEME_CONFIG` removed. The port is read from the readiness
line. Every wait has a limit (10 s); a guard kills the child on drop.

| Test | Expect | Unfixed |
|------|--------|---------|
| flag: ready, then drop stdin | exit code 0 within 10 s | unknown argument |
| flag: stdin `Stdio::null()` | exits with code 0 by itself | unknown argument |
| no flag: ready, drop stdin, wait 3 s | still running, `POST /mcp` initialize answers 200 | passes (guard) |
| `bind = "192.0.2.1"` | exit ≠ 0, last stderr line starts `error: ` and holds `listens only on this computer` and `Line ` | no such text |
| `bind = "[::1]"` (skip when the machine has no IPv6 loopback) and `"127.0.0.2"` (Windows/Linux) | ready; `initialize` with that Host answers 200 | `[::1]` fails; `127.0.0.2` answers 403 |
| `token = 5`, unknown key | ready; stderr holds `has no effect` | `token = 5` fails |

`192.0.2.1` is a documentation address: the unfixed code cannot open a network listener or a firewall question with it. Pure cases of
`loopback_host` (`0.0.0.0`, `::`, `10.0.0.1`, `example.com`, `::ffff:127.0.0.1` refused; `127.255.0.1`, `LOCALHOST`, `[::1]`, `0:0:0:0:0:0:0:1`
accepted) go into the same file. In `tests/roots.rs`, add to the config-preservation test that a `token` line survives `add_root`.

Run: `cargo test --manifest-path mneme/Cargo.toml --test serve_process` (and `--test roots`). **No workflow runs `cargo test`** (`publish.yml` only
builds, `linux-ci.yml` does not build Mneme) and none is added, so Linux is proven only by running the same command in the Ubuntu VM. Say in the
report whether that was done.

### UI: `integration-test/tests/tools/mneme/service.test.mjs` (new)

`useTestConfig(ctx)`, append `[transport]\nbind = "192.0.2.1"\n` to `configFile`, set `mneme.port` = `MNEME_PORT`, set `mneme.enabled` = true; wait for
a `[data-type="notification"]` whose text holds `listens only on this computer`. In `finally`: disable Mneme, restore settings and config, close
the notification. Unfixed: the toast says only `Mneme exited with code 1`. Needs a rebuilt release `mneme.exe` (`npm run mneme:build`; turn Mneme
off in the dev app first). Run with `npm run test:ui -- --area tools/mneme --test "<name>"`; the dev main restart must be over.

### Stand-in parent (live check, not in the repository)

The Rust test closes the pipe, which is what the system does when the parent dies. To see it with a real dead parent on Windows, outside the job
object, start this from your temp folder, kill it, and check the printed pid:

```js
// parent.mjs <mneme.exe> <config>
import { spawn } from "node:child_process";
const [exe, config] = process.argv.slice(2);
const child = spawn(exe, ["serve", "--config", config, "--port", "0", "--exit-with-parent"],
    { detached: true, stdio: "pipe" });          // detached: not in libuv's kill-on-close job
child.stdout.on("data", (d) => console.log(child.pid, String(d).trim()));
setInterval(() => {}, 1000);
```

After `Stop-Process -Id <parent pid>` the Mneme pid disappears within about 5 s. Without the flag it stays (stop it by that pid).

## Concerns (resolved)

- **Stdin with the flag, closed or `NUL`:** immediate end, so Mneme starts and stops again with code 0. Only a spawner with an open pipe may pass it.
- **Stdin without the flag:** never read; a terminal or a service manager is unaffected.
- **The readiness line** now shows the listening address (`[::1]:7700`, `127.0.0.1:…` for `localhost`); Persephone checks only the prefix.
- **`localhost`** may listen on `::1` first, while Persephone connects to `127.0.0.1`. Unchanged behaviour; the default is `127.0.0.1`.
- **Short forms** such as `127.1` are now refused; the message names the line.
- **Clean stop:** as with Ctrl-C, the process may end while `state.shutdown()` still runs on its thread. Writes are atomic.
- **Privacy of the reason:** it holds the config path and the bind value, shown only on the user's own screen. No token value is read or quoted.
  `getMnemeStatus()` does not keep the reason: no view reads it from there.
- **A crash and an immediate restart on Linux:** the old Mneme needs a moment (normally under a second) to free the port.
- **Loopback and other users of the machine** (review "Also"): out of scope; no token check exists.

## Acceptance criteria

- [ ] With `--exit-with-parent`, the end of stdin ends Mneme with code 0, also before the readiness line; without it Mneme keeps running.
- [ ] A non-loopback `bind` (file or `MNEME_TRANSPORT`) refuses the start with the message; loopback forms start and answer.
- [ ] A `token` of any type and an unknown `[transport]` key start with a warning.
- [ ] Persephone's notification shows Mneme's reason for a failed start.
- [ ] All five builds in `publish.yml` use `--locked`.
- [ ] New tests failed before and pass after; `npm run typecheck`, `npm run lint`, `npm run guides:check`, `cargo test`, `cargo build --release`.

## Files changed

| File | Change |
|------|--------|
| `mneme/src/config.rs` | token, unknown keys, one-line parse error, loopback rule |
| `mneme/src/mcp/server.rs` | check, stdin watcher, allowed hosts, readiness address |
| `mneme/src/main.rs` | flag, one-line reason, `log_internal_errors(false)` |
| `mneme/tests/serve_process.rs` (new), `tests/roots.rs` | tests |
| `src/main/processes/sidecar-process.ts`, `mneme-service.ts` | reason of a failed start, flag |
| `integration-test/tests/tools/mneme/service.test.mjs` (new) | UI test |
| `.github/workflows/publish.yml` | `--locked` |
| `mneme/mneme.example.toml`, `mneme/README.md`, `assets/guides/mneme.md`, `whats-new.md` | documents |

**No change needed:** `roots/`, `index/`, `indexer/`, `store/`, `mcp/mod.rs`, `Cargo.toml` (no new dependency: `toml_edit` is there), `tor-service.ts`,
`clipboard-service.ts`, `main-services.ts`, the renderer, `src/shared/i18n/`, `electron-builder.yml`, `linux-ci.yml`, `linux-distros.yml`.

## Implementation notes (2026-12-25)

Implemented as written, with these differences and results.

- **Reproduction, Rust** (`tests/serve_process.rs`, unfixed code): 7 failed, 2 passed.
  - flag tests: `error: unexpected argument '--exit-with-parent' found` (exit 2);
  - `192.0.2.1` in the file and in `MNEME_TRANSPORT`: `error: io error: The requested address is not valid in its context. (os error 10049)`;
  - syntax error: the message quoted the file;
  - `127.0.0.2`: `HTTP/1.1 403 Forbidden`;
  - `token = 5`: `invalid type: found signed int `5`, expected a string`;
  - passed: the no-flag guard, and `[::1]`. On Windows `("[::1]", port)` does resolve, so the Background claim about it does not hold there.
- **Fixed code:** `serve_process` 10 passed (the pure `loopback_host` test was added with the fix; it cannot compile before it). Whole crate: `cargo test` exit 0.
- The tests pass a port that was free a moment before, not `--port 0`: the unfixed readiness line showed the configured `0`.
- Two tests more than in the table: the `MNEME_TRANSPORT` refusal, and a syntax error that must not quote the file.
- The reason carries the prefix of `MnemeError::Config`: `Mneme exited with code 1: config error: Mneme listens only on this computer. …`.
- **UI test** `tools/mneme/service.test.mjs` "Persephone shows why Mneme refused its bind address" (`--with mneme`): unfixed 0 passed, 1 failed
  (`"Mneme failed to start: Mneme exited with code 1"`); fixed 1 passed, 0 failed, 0 skipped.
- **Stand-in parent** (Windows, debug build, parent stopped with `Stop-Process -Force`, child detached):
  - with `--exit-with-parent`: Mneme was gone at the first check; `mneme.log` holds `standard input closed; stopping`;
  - without the flag: still running after 8 s; stopped by its pid.
- **Linux: not run.** The Ubuntu VM is not used in this task, so the end of Mneme after a crashed Persephone is not proven on Linux.
- Rust format and lint: the crate was not formatted before (`cargo fmt --check` exit 1, 494 diff blocks before, 492 after) and was not reformatted as a
  whole; the new test file is formatted. `cargo clippy --all-targets` exit 0; its remaining warnings are not in lines of this task.
- `publish.yml` was not run. `assets/guides/whats-new.md` is left for the documentation step of the epic.
