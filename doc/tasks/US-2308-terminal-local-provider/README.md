# US-2308: Platform `terminal@1` provider (local PTY)

## Goal

Implement the local PTY provider for [EPIC-231](../../epics/EPIC-231.md), with a provider-neutral channel contract for later remote providers.

## Background

The epic's US-2307 spike verified `node-pty@1.1.0` in Electron 44 utility processes on Windows and Linux. It is N-API based; Windows ships prebuilds and Linux builds locally. Existing capability channels have a 1 MiB message limit and a 256-message in-flight window; agents cannot invoke them. `audio@1` provides the main-owned service/backend pattern.


### Verified transport, lifetime and packaging facts

- `src/main/capability-backend.ts` defines `call` and `openChannel`; `src/main/capability-backend-registry.ts` registers audio and board-service adapters. `src/main/main-services.ts` composes them. `src/main/channel-delivery.ts` transfers consumer ports. `src/main/audio-service.ts` tracks owners, aborts, generation and reauthorization, and transfers the provider port directly to its worker; the worker sees the consumer ACK window.
- `src/shared/service-channel.ts` exposes `writable` and `whenWritable()`, rejects the 257th unacknowledged send, and rejects waiting on close. `src/shared/service-channel-node.ts` supplies `openElectronServiceChannel`, `openDomServiceChannel` and V8 size measurement. ACKs are sent after delivery, in batches of 32 or after 10 ms. The limits are 16 channels per board, 128 per service, 1 MiB/message and 256 in flight (`src/shared/capability-limits.ts`).
- `src/main/module-service/process.ts` forks an external ESM utility host with `getNodeHostEntryPath`; `src/main/command-runner.ts` uses the same helper for `src/node-script-host/index.ts`. `scripts/dev.mjs` watches these ESM entries into `.vite/<host>/`; `scripts/build-prod.mjs` builds them separately. `electron-builder.yml` copies them to `resources/assets`, excludes their `.vite` directories from the asar, and unpacks the target koffi binary.
- `src/renderer/api/boards/board-permission-copy.ts` `flagLine()` classifies `execute` as Full access. Its `boardServiceUsesLine()` already marks **every** nonempty `uses` list Full access; `src/renderer/ui/dialogs/TrustBoardDialogView.ts` renders it via `src/renderer/editors/board/board-permission-list.ts`. A `terminal@1` uses grant therefore already has the required classification, regardless of provider; preserve this behavior and verify it manually.
- The versioned upstream [Unix implementation](https://github.com/microsoft/node-pty/blob/v1.1.0/src/unixTerminal.ts) sends SIGHUP (or the specified signal) to the shell PID, not the tree. The [Windows implementation](https://github.com/microsoft/node-pty/blob/v1.1.0/src/windowsTerminal.ts) delegates kill to [WindowsPtyAgent](https://github.com/microsoft/node-pty/blob/v1.1.0/src/windowsPtyAgent.ts); normal ConPTY collects console PIDs asynchronously and kills them and closes the pseudoconsole, while the DLL path closes input and the pseudoconsole. Detached processes are outside this cleanup. The npm tarball was unavailable in the restricted npm cache; these exact version-tagged sources were read instead.
- The installed npm is 11.16.0. Its `docs/content/commands/npm-approve-scripts.md` says `allowScripts` in `package.json` records approvals, unreviewed scripts run with a notice, and `--no-allow-scripts-pin` writes name-only approvals. Its `@npmcli/arborist/lib/script-allowed.js` matches a true entry by dependency identity. Thus `"allowScripts": { "node-pty": true }` is a supported name-only approval; other unreviewed packages can still produce notices.

## Implementation Plan

### Contract to publish

The normative definition belongs in `assets/guides/boards/services-and-capabilities.md` (it already describes capability channel providers); link it from a new well-known `terminal@1` section in `doc/architecture/capabilities.md`. Use the same method names and shapes for every provider:

```ts
// getCapability("terminal", { version: 1 }).open({ ... })
// open argument (the channel method supplies its own type)
{ shell?: string; connection?: string; args?: string[]; cwd?: string; env?: Record<string, string>; cols: number; rows: number; shellIntegration?: boolean }
// provider -> consumer, in order
{ type: "opened"; shellId: string | null; label: string; shellIntegration: boolean; dialect?: "posix" | "powershell" | "cmd" }
{ type: "output"; data: string }
{ type: "exit"; exitCode: number | null; signal: number | null }
{ type: "error"; code: "spawn-failed" | "invalid-message" | "invalid-open" | "no-shell"; message: string }
// consumer -> provider
{ type: "input"; data: string }
{ type: "resize"; cols: number; rows: number }
{ type: "pause" }
{ type: "resume" }
// getCapability(...).shells() ->
{ shells: { id: string; label: string }[]; defaultId: string }
// optional connection-based provider call getCapability(...).connections() ->
{ connections: { id: string; label: string }[] }
```

- `open` is a **channel** method, not an `open`-kind capability method. `shells()` returns provider-specific identifiers and labels; a remote provider may return only `{ id: "default", label: "bash" }` with `defaultId: "default"`.
- `shell` selects an ID from `shells()` or an absolute executable path; omission selects `defaultId`. For an absolute path, `args` are its arguments. For an ID, omit `args` and let the provider use its stored launch arguments; reject `args` with an ID to avoid ambiguity. `opened.shellId` is the selected ID or null for a path; `label` is the provider's display label. Default `cwd` is the user's home directory.
- `connection` is an optional saved-connection ID for remote providers. Providers that use saved connections may declare `connections()`; its IDs are stable opaque selectors and labels are display-only, never credentials. The local provider does not declare `connections()` and rejects a present `connection` with `invalid-open`.
- `opened.dialect` reports the command syntax when known. Local pwsh and Windows PowerShell report `powershell`, cmd reports `cmd`, and bash/sh/zsh/dash/ksh, WSL distributions, or recognized absolute shell paths report `posix`; other absolute paths omit it.
- Consumer `pause` and `resume` messages stop and restart PTY reads and are idempotent. The provider resumes the PTY only while the consumer has not paused and the channel is writable. Unknown message types still terminate with `invalid-message`.
- `env` overlays the inherited environment; default `TERM=xterm-256color` and `COLORTERM=truecolor` unless the caller supplies those keys. Require NUL-free string names and values and a valid cwd. Do not log environment or terminal content.
- Validate only documented keys, positive finite integer dimensions up to 65535, string input and bounded JSON. On successful spawn `opened` precedes all output; a startup error may be the first message. `output` preserves control sequences and ordering; the board obtains titles from the terminal stream, not another message.
- The closed `error.code` set is `invalid-open` (invalid options), `no-shell` (unknown or unavailable shell), `spawn-failed` (process could not start), and `invalid-message` (invalid input or resize). Every error is terminal: send it if the channel is established, then close and clean up. Setup failures before delivery reject the open using existing capability error mapping. Unexpected transport failures use the existing channel close reason; use `channel-backpressure` for bounded-buffer overflow.
- After successful spawn drain output, send exactly one `exit`, then close. Null exit code or signal means unavailable. Closing the channel is the kill operation. Disclose that processes that detach with `setsid` or `DETACHED_PROCESS` may survive.
- Output markers are bytes in the terminal stream: `ESC ] 133 ; A BEL` prompt start, `ESC ] 133 ; B BEL` command start, `ESC ] 133 ; C BEL` output start, `ESC ] 133 ; D ; <decimal exit code> BEL` command finished. No newline is inserted. When `opened.shellIntegration` is true, **A and D with the exit code are required**; B and C are best-effort, as documented per shell below. The initial prompt emits A; completed commands emit D before the next A. Literal output may imitate markers: they are cooperative, not authenticated. Remote providers use the same sequences.
- Agents cannot invoke channels; BT-126 obtains access later through the Terminal board.

### Follow-up: contract additions

- [x] Allow board manifests to use and provide the exact `terminal` id in the shared declaration owners; retain platform-only local service authorization and verify generic provider routing, discovery, and Full access trust presentation.
- [x] Add idempotent consumer pause/resume messages and combine consumer pause state with transport writability before resuming the PTY; keep unknown messages terminal with `invalid-message`.
- [x] Add the optional remote `connection` selector, optional connection-based `connections()` contract, and local-provider rejection of `connection`.
- [x] Add optional `opened.dialect` and infer the local dialect from known shell names, WSL distributions, and recognized absolute executable basenames.
- [x] Add `PERSEPHONE_SHELL_LOGIN=1` bash profile loading for `/etc/profile` and the first existing user login profile, then clear the variable; preserve `.bashrc` behavior otherwise.
- [x] Update the board services guide and capabilities architecture with provider discovery, provider-neutral message requirements, connection rules, pause/resume, dialects, and shell login behavior.
- [x] Run `npm run typecheck`, `npm run lint`, `npm run build-prod`, and `npm run guides:check` sequentially; the first three pass. `guides:check` could not start esbuild in this sandbox (`spawn EPERM`) and must be rerun by Claude.

### Implementation checklist

- [x] Declare exact production dependency `node-pty: 1.1.0` in `package.json` and `package-lock.json`, and configure npm 11 project policy as `"allowScripts": { "node-pty": true }` ([npm documentation](https://docs.npmjs.com/cli/v11/commands/npm-ci/)).
- [ ] Install the dependency and verify that `npm ci` creates `node_modules/node-pty/build/Release/pty.node` on Linux. The spike found Linux's install script `node scripts/prebuild.js || node-gyp rebuild` requires python3, make and g++; Windows prebuilds need no compiler. Never suppress install scripts globally.
- [ ] Extend `src/shared/platform-capabilities.ts` with backend kind `terminal` and metadata for `terminal@1`: `open` channel and `shells` call, both `agent: false`; register via `src/main/capability-backend-registry.ts` and `src/main/main-services.ts`. Add `src/main/terminal-backend.ts` as the thin `CapabilityBackend` adapter and `src/main/terminal-service.ts` as lifecycle owner, following `AudioBackend`/`AudioService`. The existing generic `persephone.capabilities` API and string capability ID are sufficient: do not expose a new bridge constant/helper, so **no `window.persephone` change and no `BOARD_BRIDGE_VERSION` bump**. If implementation changes that surface, bump the version and add its history line in `src/shared/board-bridge-version.ts`.
- [ ] `TerminalService` lazily starts one utility process with `utilityProcess.fork(getNodeHostEntryPath("terminal-host.mjs", "terminal-host"), ...)`; it stays alive until app quit. Main owns generation, channel records, pending requests and cleanup. Reauthorize before/after asynchronous setup and on registry change, track `invocation.signal`, delivery owner (`deliveryOwner`, `onWebContentsGone` / service `onExit`), startup failure, revocation and host exit as audio does. Enforce `MAX_SERVICE_CHANNELS_PER_BOARD` and `MAX_SERVICE_CHANNELS_PER_SERVICE`, including pending opens. Reject missing `delivery` with `rejected`, as `openMuteChannel` does. Create a `MessageChannelMain`, deliver the consumer end with `deliverConsumerPort`, and send the provider end directly to the host with `open-session`; no relay or in-process channel path. The host owns the service channel and reports `session-closed(channelId)` to main, which finishes the record, calls its `onClose` listeners and frees slots. On revocation, owner loss or abort main sends `close-session(channelId)`; handle delivery failures and races idempotently. Host exit fails pending calls and closes records as `handler-closed`; do not reconnect old channels. On app quit send `shutdown` to close all sessions, wait about two seconds, then kill the host.
- [ ] Create `src/terminal-host/index.ts`, `src/terminal-host/terminal-messages.ts` for shared typed main↔host control message definitions, and narrowly scoped collaborators for session management, shell detection, integration and output. Control names are `open-session`, `close-session`, `session-closed`, `shells-request`, `shells-response`, `ready`, and `shutdown`; carry generation, channel ID or request ID where appropriate, and the provider port on `open-session`. Reuse the actual module-service boundary: `ModuleServiceProcess.postMessage` delegates to `UtilityProcess.postMessage` (`src/main/module-service/process.ts:84`), and its message dispatch receives host responses (`:137`); `src/main/module-service-supervisor.ts:287` uses `PendingRequests.create`, posts the typed request at `:288`, and settles/fails at `:623`. `src/ipc/module-service-channels.ts:74` uses shared `WireError`. Use `src/shared/pending-requests.ts` plus `toWireError`/`fromWireError` from `src/shared/wire-error.ts` for correlated control calls; no renderer RPC, custom correlator or error envelope. Fail requests on exit and ignore stale generations. Use `process.parentPort` and transferred ports like `src/module-service-host/service-channels.ts`, with `createServiceChannel`, `electronPort` and `measureV8Bytes`.
- [ ] The host owns session validation, `pty.spawn` with `name: "xterm-256color"`, input and resize. Use node-pty's default streaming UTF-8 decoder or a streaming `StringDecoder` on bytes; never split a surrogate pair when segmenting strings. Batch at 4 KiB UTF-8 or 8 ms, whichever first, respecting 1 MiB serialized limit. On `!channel.writable`, `pty.pause()` immediately, retain a strictly bounded tail, await `whenWritable()`, drain in order, then `resume()`. Handle close/rejection during waiting and pending timers. Flush decoder and output before exit. Ensure the close/exit races dispose exactly once.
- [ ] Add `src/terminal-host/shells.ts`: enumerate executable `pwsh`, Windows PowerShell and `cmd` via PATH/system paths; enumerate WSL using `wsl.exe --list --quiet` with proper UTF-16 decoding and internally map each distribution ID to `wsl.exe` plus `-d`, name; omit unavailable entries. Prefer pwsh, then Windows PowerShell, then cmd; on Linux read executable `$SHELL`, then `/etc/shells` (ignore comments, blank/non-executable entries), deduplicate, default to `$SHELL` if usable else first usable entry. No shell available returns a clear failure. `shells()` is asynchronous and cancellation/deadline aware; do not block main. Keep the ID-to-executable mapping in the provider, and accept absolute executable paths plus caller args as described above.
- [ ] Put startup scripts at `assets/terminal-integration/bash.sh` and `assets/terminal-integration/powershell.ps1`; main passes paths from `getAssetPath`, resolving to checkout `assets/terminal-integration/` in dev and `resources/assets/terminal-integration/` installed. Start bash with `--rcfile`, source `~/.bashrc` first, preserve its prompt behavior and capture `$?` as the first action of `PROMPT_COMMAND` for D/A. Put B at the end of PS1 and use PS0 for best-effort C (bash 4.4 or later). For pwsh and Windows PowerShell use `-NoExit -File` or correctly quoted dot-sourcing, load normal profiles once and wrap `prompt` for D/A/B; emit best-effort C from a PSReadLine `AcceptLine` handler only when PSReadLine is loaded. Preserve the previous status before prompt operations and existing profile behavior; no setup text is typed into the session. Handle failures, multiline and Ctrl+C without false success. A and D are required when integration is true; B/C are best-effort and C may be absent without PSReadLine or bash PS0. Report false for cmd, WSL launcher, other shells, conflicting arguments or failed hooks.
- [ ] Put cleanup in `src/terminal-host/session-kill.ts`, with no main-side process bookkeeping or Job Object. On Windows use the normal ConPTY path and call node-pty `kill()` once: its console-list helper finds attached console processes, signals termination and closes the pseudoconsole. On Linux read `/proc/<pid>/stat` field 6 (parse after the parenthesized command, which can contain spaces) and send SIGHUP to each process whose session ID equals the PTY shell PID, then SIGKILL surviving session members after about two seconds and call `pty.kill()` once. Ignore exited processes and never signal a different session. On host death, closing the PTY master causes the kernel to SIGHUP the Linux session; on Windows closing host ConPTY handles delivers `CTRL_CLOSE_EVENT` to attached console processes. The host-crash path is checked manually because applications may handle close signals differently. Processes that deliberately detach using `setsid` or `DETACHED_PROCESS` can survive; document this in the guide.
- [x] Build the host via `nodeEsmEntryConfig` in `scripts/dev.mjs` (watch and clean `.vite/terminal-host/`) and `scripts/build-prod.mjs`; add the host and native package patterns to `electron-builder.yml`. Main passes an explicit absolute package directory: dev `<checkout>/node_modules/node-pty`, installed `<resources>/app.asar.unpacked/node_modules/node-pty`. Host uses `createRequire` rooted at that absolute package's `package.json` and requires the package by absolute path. N-API means no Electron rebuild per spike.
- [ ] Inspect the installed package contents and executable permissions. Retain `node_modules/node-pty/lib/**`, `package.json`, the target prebuild and Linux `build/Release/**` including `pty.node` and executable spawn helper; exclude `src`, `deps`, `third_party`, `scripts`, `typings`, PDBs and foreign prebuilds. Verify installed loader, helper paths and executable mode on both OSes.
- [x] Add `python3` to the Linux publish and CI jobs before npm install, add `python3` and `build-essential` to the distro job, add the publish binary check, and update `doc/linux-development.md` prerequisites and glibc floor. Release Windows job continues using the tarball prebuild.
- [ ] After packaging, rerun the Linux `dpkg-shlibdeps` audit, review installed `asarUnpack` contents for foreign prebuilds and PDBs, and run `npm run guides:check` for the updated guide.
- [x] Preserve existing trust presentation (`boardServiceUsesLine` and `createBoardServiceUsesPermissionList`) and update the guide to state that `uses` grants authorize discovery/provider use and the grant is Full access. No board-specific authorization rule belongs in the router. Keep strict-folder null fixes type-only unless separately recorded; avoid import-zone exceptions, dynamic import workarounds and additions to roadmap §2.3 god files.
- [ ] Manually verify that `terminal@1` is shown as Full access in the trust dialog.

### Representative before → after

```ts
// src/shared/platform-capabilities.ts, before
export type CapabilityBackendKind = "board-service" | "audio";
// after
export type CapabilityBackendKind = "board-service" | "audio" | "terminal";
```

```js
// scripts/build-prod.mjs, before
await build(nodeEsmEntryConfig("node-script-host", "src/node-script-host/index.ts", ".vite/node-script-host"));
// after: retain the existing build and add
await build(nodeEsmEntryConfig("terminal-host", "src/terminal-host/index.ts", ".vite/terminal-host"));
```

```ts
// src/main/capability-backend-registry.ts: before
audioBackend: CapabilityBackend;
// after: retain audio and add
audioBackend: CapabilityBackend;
terminalBackend: CapabilityBackend;

// before
this.registerBackend("audio", dependencies.audioBackend);
// after
this.registerBackend("audio", dependencies.audioBackend);
this.registerBackend("terminal", dependencies.terminalBackend);
```

```ts
// src/main/main-services.ts: before
audioBackend: new AudioBackend(audioService),
// after: add imports for TerminalBackend and terminalService
audioBackend: new AudioBackend(audioService),
terminalBackend: new TerminalBackend(terminalService),
// Also add a terminal service lifecycle row with bounded shutdown.
```

```js
// scripts/dev.mjs: before
rmSync(".vite/node-script-host", { recursive: true, force: true });
// after
rmSync(".vite/node-script-host", { recursive: true, force: true });
rmSync(".vite/terminal-host", { recursive: true, force: true });

// before
watchBuild("node-script-host", nodeEsmEntryConfig("node-script-host", "src/node-script-host/index.ts", ".vite/node-script-host"), { restartOnChange: false }),
// after: retain that entry and add
watchBuild("terminal-host", nodeEsmEntryConfig("terminal-host", "src/terminal-host/index.ts", ".vite/terminal-host"), { restartOnChange: false }),
```

```yaml
# electron-builder.yml: before (existing top-level files list)
  - "!.vite/node-script-host/**"
# after (retain existing entries and add)
  - "!.vite/node-script-host/**"
  - "!.vite/terminal-host/**"
  - "!node_modules/node-pty/{src,deps,third_party,scripts,typings}/**"
  - "!node_modules/node-pty/**/*.pdb"
  - "!node_modules/node-pty/prebuilds/!(${platform}-${arch})/**"
# before (existing extraResources list)
  - from: .vite/node-script-host/node-script-host.mjs
    to: assets/node-script-host.mjs
# after (retain existing entries and add)
  - from: .vite/node-script-host/node-script-host.mjs
    to: assets/node-script-host.mjs
  - from: .vite/terminal-host/terminal-host.mjs
    to: assets/terminal-host.mjs
# before (existing asarUnpack list)
  - node_modules/koffi/build/koffi/${platform}_${arch}/koffi.node
# after
  - node_modules/koffi/build/koffi/${platform}_${arch}/koffi.node
  - "node_modules/node-pty/**"
```

These are additions to the existing lists; the current file has none of them. The expected Windows unpacked package contains `package.json`, `lib/**`, and `prebuilds/win32-x64/pty.node`, `conpty.node`, `conpty_console_list.node`, `winpty.dll`, `winpty-agent.exe`, `conpty/OpenConsole.exe` and `conpty/conpty.dll`. Check the actual installed tree against this list and any runtime-required package files, with no PDBs, foreign prebuilds or excluded source folders. Do not omit helper binaries needed by node-pty.

## Concerns

- A process that detaches with `setsid` or `DETACHED_PROCESS` can survive; host crash depends on OS PTY/console close behavior and processes responding to it. Verify normal children and running `claude` on each OS; disclose the limit in the guide.
- Shell prompt hooks differ across profiles and PSReadLine versions; manual success/failure, multiline and Ctrl+C checks are required before reporting integration available. User startup scripts can override hooks afterward. Backpressure must also be checked with high-volume output and a deliberately slow consumer.

## Acceptance Criteria

- [ ] `npm run typecheck`, `npm run lint`, `npm run build-prod`, and `npm run guides:check` pass.
- [ ] A minimal throwaway board under the OS temporary directory (outside this checkout and shipped assets) declares `uses: terminal@1`; trust dialog shows Full access. It lists shells, opens a PowerShell session, exchanges input/output, resizes, reports exit and closes. Verify Unix bash similarly on Linux.
- [ ] Manual slow-consumer/high-volume UTF-8 output preserves characters and ordering without exceeding the channel window or unbounded host memory; close while paused ends the session.
- [ ] Manual shell-integration checks cover ordinary success and nonzero commands, multiline, Ctrl+C, user profile preservation and no visible setup text; unsupported shells report false. On both Windows and Linux, check channel/page closure, revocation and forced host exit with a normal child (`node -e "setInterval(()=>{},1000)"`) and running `claude`; attached processes end without killing unrelated sessions.
- [ ] Claude verifies the installed build (`npm run dist`) loads node-pty and opens a session. Inspect installed Windows package for the expected native binaries and absence of PDBs, source and foreign prebuilds; verify Linux package and glibc floor separately.
- [x] No unit tests or test harnesses are introduced; no commit is created.

## Verification log

**2026-12-08, Windows, dev build (Claude).** Throwaway board `term-test` in the OS temp folder.

- Trust dialog lists `terminal@1` as Full access. The generic "services from other boards" explanation understated a
  local shell, so `board-permission-copy.ts` now uses `board.serviceUsesTerminalExplanation` when `uses` includes
  `terminal` (new English message; translate at epic close).
- **Fixed:** `open` failed with "An object could not be cloned": `terminal-service.ts` put the `MessagePortMain` in the
  message body as well as the transfer list. The port now travels only in the transfer list (`event.ports[0]`), and
  the `port` field is gone from `TerminalHostRequest`.
- **Fixed:** Windows PowerShell 5.1 has no `` `e `` escape, so the markers were printed as text and integration
  timed out to false. `powershell.ps1` builds ESC/BEL from char codes and appends B to the returned prompt text.
- **Fixed:** both scripts emitted `D;0` before the first prompt; the initial prompt now emits only A (contract).
  `bash.sh` B/C markers used `$'…'` inside double quotes (not expanded); they now use prompt escapes `\e` / `\a`.
- Passed: `shells()` (PowerShell, cmd, WSL Ubuntu); PowerShell opens with `shellIntegration: true`,
  `dialect: "powershell"`; markers `C, D:3 / D:0 / D:1, A, B` for a native exit 3, a cmdlet, and a failing cmdlet;
  resize to 97×23 seen by the shell; 2.3 MB of output in 5.5 s in order with no error; closing the channel ended the
  shell and a running `ping` child; `exit 7` → `exit` 7; cmd `exit /b 5` → 5, `dialect: "cmd"`, integration false;
  WSL Ubuntu opens with `dialect: "posix"`, integration false (its first-run question was left unanswered).

**2026-12-08, Windows, packaged build (`npm run dist`, Claude).**

- **Fixed:** electron-builder's `@electron/rebuild` tried to build node-pty from source and failed (winpty's
  `GetCommitHash.bat` is not in the npm package). node-pty is N-API and the only native production dependency, so
  `electron-builder.yml` sets `npmRebuild: false` with the reason; Linux `npm install` still builds it.
- `app.asar.unpacked/node_modules/node-pty` holds `lib/`, `package.json` and only `prebuilds/win32-x64` (pty,
  conpty, conpty_console_list, winpty, OpenConsole); no PDBs, sources or foreign prebuilds. `*.test.js` is now
  excluded too. `resources/assets` holds `terminal-host.mjs` and `terminal-integration/`.
- `release/win-unpacked/persephone.exe`: the throwaway board opens PowerShell with integration true; a native exit 6
  reports `D:6`. The packaged runtime has the runAsNode fuse off, so the check ran through the app itself.
- Linux (node-gyp build, glibc floor, bash integration and login mode) is checked on persephone-vm with BT-123.

**2026-12-08, Linux, persephone-vm (Ubuntu, glibc 2.43, bash 5.3, Claude).**

- `npm install node-pty@1.1.0` builds `build/Release/pty.node` with node-gyp. Its highest versioned glibc symbol is
  `GLIBC_2.42`, which comes from the build machine: a published package's floor is set by the CI runner's glibc.
- `bash --rcfile bash.sh -i` through node-pty with a clean environment reports `A B` on the first prompt, then
  `C D;1 A B` for `false` and `C D;0 A B` for `true`. Without `PERSEPHONE_SHELL_LOGIN` the profile is not sourced; with
  `PERSEPHONE_SHELL_LOGIN=1` `~/.profile` is sourced and the variable is unset before the first prompt.
- **Fixed:** `src/main/capability-registry.ts` dropped every board declaration of an id a platform backend serves, so
  the SSH board's `terminal@1` never registered although the manifest validators accepted it. `isBoardDeclarable`
  now admits the provider-neutral `terminal` id; routing already follows each registration's own `backend`.
- With that fix the Terminal board binds to the SSH provider and its saved connection (BT-123): remote `run` returns
  output and exit codes, `top` renders and reads through `screen()`, closing the tab ends the channel.

## Files Changed

| Planned file | Purpose |
| --- | --- |
| `package.json`, `package-lock.json` | Pin native dependency and approve its install script. |
| `src/shared/platform-capabilities.ts`, `src/main/capability-backend-registry.ts`, `src/main/main-services.ts` | Register and compose backend and lifetime. |
| `src/main/terminal-backend.ts`, `src/main/terminal-service.ts` | Adapter, authorization and lifecycle. |
| `src/terminal-host/index.ts`, `src/terminal-host/terminal-messages.ts`, `src/terminal-host/shells.ts`, `src/terminal-host/session-kill.ts` and focused host collaborators | Typed control messages, PTY, shell listing, cleanup, output and integration. |
| `assets/terminal-integration/bash.sh`, `assets/terminal-integration/powershell.ps1` | Shipped integration startup scripts. |
| `scripts/dev.mjs`, `scripts/build-prod.mjs`, `electron-builder.yml` | Build and package host/native dependency. |
| `.github/workflows/publish.yml`, `.github/workflows/linux-ci.yml`, `.github/workflows/linux-distros.yml`, `doc/linux-development.md` | Linux native build prerequisites and verification. |
| `assets/guides/boards/services-and-capabilities.md`, `doc/architecture/capabilities.md` | Normative provider-neutral wire contract and architecture. |

**No changes planned:** `src/main/capability-router.ts` (generic backend dispatch), `src/renderer/api/boards/board-permission-copy.ts` and `src/renderer/ui/dialogs/TrustBoardDialogView.ts` (existing Full access use-grant display), `src/shared/board-bridge-version.ts` (existing bridge API only), `src/node-script-host/index.ts`, renderer Vite configs, board registries and agent interfaces. No Terminal board is shipped in this task.
