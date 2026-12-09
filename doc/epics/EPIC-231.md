# EPIC-231: Terminal board and `terminal@1` capability

## Status

**Status:** Completed
**Created:** 2026-12-07
**Completed:** 2026-12-09

## Overview

A **Terminal** board shows real terminals in a Persephone page: full-screen TUIs (Claude Code, Codex, vim, htop),
colors, cursor movement, resize, mouse and paste. Like the browser, a Terminal page has a **left panel of tabs**, one
terminal session per tab. Each page is **bound to one provider**: a local page opens only local shells, a Kudu page
only shells on its App Service, an SSH page only shells on its server. Local and remote terminals never share a page.

The board displays output and forwards input. The shell comes from a `terminal@1` capability with a `channel` method:
a platform-owned **local** provider (a real PTY), and **remote** providers in the SSH board and, where App Service
allows it, the Kudu board.

**Agents get full access** through the board's AiVision model: open a terminal, run commands and read their output,
read the screen (including a running TUI), type and send keys. This matters most for remote servers: the user does not
know Linux, so on a Kudu or SSH terminal the agent does the work while the user watches it happen in the tab.

Not built from scratch:

- **xterm.js** (`@xterm/xterm`, MIT) is the terminal emulator used by VS Code, Tabby and Hyper. Addons: `fit`, `webgl`,
  `search`, `web-links`, `unicode11`, `serialize`. Its buffer API lets the board read the rendered screen as text,
  which is what the agent reads.
- **node-pty** (Microsoft, MIT) gives a pseudo-terminal: ConPTY on Windows, a Unix pty on Linux. Without a PTY, TUIs
  see "not a terminal" and fall back to plain output or refuse to start. A native module, so it must be built for the
  Castlabs Electron ABI and packaged unpacked from the asar.
- **ssh2** (already bundled by the SSH board) opens a remote PTY with `client.shell({ term, cols, rows })`.

| Area | Today | File |
|---|---|---|
| Capability `channel` methods | Ordered messages, ack-based backpressure, close reasons; 1 MiB per message, 256 in flight; agents cannot invoke channels | `doc/architecture/capabilities.md`, `src/shared/capability-limits.ts` |
| Capability `open` methods | A board page receives an intent; agent calls may get the opened page id back | `doc/architecture/capabilities.md` (Method routing), `assets/guides/boards/capability-handlers.md` |
| Platform-owned channel provider (the pattern to copy) | `audio@1`: main-owned channel lifecycle, `AudioBackend` adapter; the router has no audio special case | `src/main/audio-service.ts`, `src/main/audio-backend.ts`, `src/main/capability-backend.ts` |
| Platform provider metadata | Platform providers backed by editor handlers | `src/shared/platform-capabilities.ts` |
| Board AiVision model | `persephone.aiVision.expose(root)` publishes a model at `pages[pageId].editor.app` with `$help` | `assets/guides/boards/bridge-state.md`, `assets/guides/agents/ai-vision.md`, `doc/standards/ai-vision-descriptors.md` |
| Browser left tab panel (the look to copy) | Internal tabs in a left panel, drag reorder, groups | `doc/architecture/browser-editor.md`, `BrowserTabsPanelView` |
| Board process execution | `persephone.execute` runs a process over **pipes** (no PTY); `execute` is a Full access permission | `assets/guides/boards/bridge.md`, `assets/guides/boards/trust-and-permissions.md` |
| SSH board | Saved connections, host-key trust from the page, `ssh2` vendored with esbuild | `persephone-boards/boards/ssh/` |
| Kudu board | Saved App Service connections, Azure CLI token or publishing credentials, VFS file trees | `persephone-boards/boards/kudu/`, [EPIC-223](EPIC-223.md) |
| Agent Chat board | Chat UI over the Claude/Codex SDKs, not a terminal; unrelated to this epic | `persephone-boards/boards/claude-agent/` |

## Goals

- **Exit (user):** a local Terminal page on Windows holds several tabs (PowerShell, `cmd`, WSL `bash`); interactive
  `claude` and `codex` sessions render and respond as in Windows Terminal (layout, colors, resize, scrolling, paste,
  Ctrl+C). The same checks pass in Persephone on `persephone-vm` (bash). An SSH Terminal page to `persephone-vm` runs
  `vim` and `htop` correctly, in its own page. Closing a tab ends that session's process tree; closing the page ends
  all of them.
- **Exit (agent):** a test agent with only the `call` tool, given "check the disk space and the five largest log
  folders on persephone-vm", opens an SSH terminal, runs the commands, reads the output and answers, with every command
  visible in the tab. The agent also reads the screen of a running `claude` session in a local tab.
- The Kudu provider is checked against a real App Service only by the user (as in EPIC-223); what it can offer is
  decided in BT-125.

## Linked Tasks

| Task | Repo | Title | Owner | Status |
|------|------|-------|-------|--------|
| US-2307 | persephone | **Spike: node-pty in Persephone.** Install `node-pty`, build it for Castlabs Electron 44 (prebuilt binaries if they match the ABI, else `@electron/rebuild`), load it in an Electron utility process, package it with electron-builder (`asarUnpack`) and check the installed build, not only `npm start`. Minimal throwaway page with xterm.js: run `claude` in ConPTY and check rendering. Repeat on `persephone-vm`. Output: a short findings note (build steps, binary size, ABI risk on the recurring Electron upgrade, US-1757) and a go/no-go. | Claude | Done |
| US-2308 | persephone | **Platform `terminal@1` provider (local PTY).** A `TerminalService` owning sessions in a dedicated utility process, with a `TerminalBackend` adapter for the router (no router special case). `open` channel: shell (detected list: pwsh, Windows PowerShell, cmd, WSL distros; `$SHELL` and `/etc/shells` on Linux), cwd, env, cols/rows; input, resize, kill; output batched (a few KB or ~8 ms); exit code; process tree killed on channel close or owner loss. A `call` method lists available shells. Trust dialog lists the grant as Full access. Capability guide section + well-known capability section in `capabilities.md`. `BOARD_BRIDGE_VERSION` bump with a history line. | Codex (plan + implement), Claude review | Done |
| US-2309 | persephone | **Board bridge: set the page title.** `persephone.setPageTitle(title)` lets a trusted main frame persist a clean, bounded title on its own plain-board page; `null` clears to the current manifest or folder name. File/folder boards ignore valid calls. Bump `BOARD_BRIDGE_VERSION` and document the API. Needed by BT-122 to show the page binding ("Terminal — Local"). | Codex | Done |
| US-2310 | persephone | **Footer source badge only for real content sources.** Board, Git Tree and toolset pages showed a "Local file" folder icon for their placeholder pipe; the badge now shows only for a real content source. Found while checking BT-122. | Claude | Done |
| BT-122 | persephone-boards | **Terminal board: pages, tabs and sessions.** `boards/terminal/`: xterm.js and addons vendored with esbuild (like `ssh2` in the SSH board). A new page starts on a picker (local, or a provider + connection); after that the page is **bound** to that choice and its title shows it (e.g. "Terminal — my-app (Kudu)"). Left tab panel modeled on the browser's: shell icon, title (from the shell's title sequence, else shell + cwd), close, drag reorder, **+** opens a tab on the same binding (local: shell menu; remote: same connection). One `terminal@1` channel per tab. Theme colors mapped to the xterm palette; copy on selection, paste, links opened through Persephone; font setting; resize via `fit`. The page stores its binding and tab list; after a restart the tabs come back as "session ended" with Restart. Manifest `uses: terminal@1`. | Codex (plan + implement), Claude review | Done |
| BT-126 | persephone-boards | **Terminal board: agent access.** (1) An `open` capability (`terminal.session@1`, `agent: true`) with payload `{ provider, connection?, shell?, cwd? }`: reuses a page already bound to that provider and connection (adds a tab) or opens a new one; returns the page and tab ids. (2) `persephone.aiVision.expose` model at `pages[id].editor.app`: the page binding (provider, host, OS when known), `tabs` and `newTab(...)`, and per tab `run(command, { timeoutMs })` → `{ output, exitCode, timedOut }`, `screen()` (visible rendered text, works for TUIs), `scrollback({ lines })`, `type(text)`, `keys("ctrl+c")`, `waitFor(textOrRegex, { timeoutMs })`, `close()`. `run` finds where a command's output ends with shell-integration markers (OSC 133 style) set up when the session starts, with a sentinel fallback; the plan picks per shell. Commands the agent sends are typed into the visible tab, and the tab shows an agent-working indicator while it runs. Descriptors follow `ai-vision-descriptors.md`; remote pages carry a caution that the agent is on a live server. | Codex (plan + implement), Claude review | Done |
| BT-123 | persephone-boards | **SSH board: `terminal@1` provider.** The service provides `terminal@1` over a saved connection, reusing its session pool and host-key trust; `shell({ term: "xterm-256color", cols, rows })`, `setWindow` on resize; the channel closes the shell stream. The Terminal picker lists SSH connections. | Codex (plan + implement), Claude review | Done |
| BT-124 | persephone-boards | **Verification and release prep.** Exit criteria (user and agent) on Windows and `persephone-vm`; READMEs, `WHATS-NEW.md`, screenshot with no personal data; `lang/` translations. | Claude (runs it), Codex docs + translations | Done |
| BT-125 | persephone-boards | **Kudu board: `terminal@1` provider (investigate first).** Linux App Service: WebSSH into the app container (a real PTY, so TUIs work) if it can be reached with the board's sign-in. Windows App Service: Kudu's console is a persistent `cmd`/PowerShell over pipes (no PTY, line-mode only, unverified API); even line-mode is useful for agent `run`. The plan reports what each plan type allows and proposes the scope; Claude decides with the user before implementation. | Codex (investigate + plan), Claude decides | Done |

**Order:** US-2307 gates the epic. Then US-2308 → BT-122 → BT-126. BT-123 may start once US-2308's channel message
format is fixed. BT-124 closes the core of the epic; BT-125 runs last and may split into its own epic if the Kudu
answer is large.

## Epic-level decisions

Settled by Claude's recommendation unless marked as the user's; the user may override.

1. **The UI is a board; the local shell is platform-owned.** A board cannot load a native module, and
   `persephone.execute` only gives pipes, so the local PTY lives in Persephone as a platform provider. The terminal UI
   stays a catalog board, which keeps the core light.
2. **node-pty runs in a dedicated utility process, not in main.** A native crash or a flood of output must not take
   down the main process. The spike (US-2307) confirms this is workable; if not, the plan names the owner it uses
   instead.
3. **One wire format for every provider.** The board does not know which provider it talks to. The channel messages
   (input, output, resize, exit, error) are defined once in the capability guide by US-2308, and the SSH and Kudu
   providers follow them. Output is UTF-8 text decoded by the provider with a streaming decoder, so no multibyte
   character is split across messages.
4. **A local terminal grant is Full access.** Using the platform `terminal@1` provider can run anything as the user,
   the same as `execute`. The trust dialog shows it that way. Remote providers are granted per board as usual.
5. **Agents have full access (the user's decision, 2026-12-07).** An agent can already run any local command, so the
   terminal adds no new power locally, and on remote servers the agent is the user's way to work at all. Access goes
   through the board's AiVision model and its `open` capability, not through the `terminal@1` channel (agents cannot
   invoke channels). No per-command confirmation. Everything the agent does is visible: its commands are typed into
   the tab, not run in a hidden session.
6. **A page is bound to one provider and connection.** The user asked for local and Kudu terminals on separate pages,
   each bound to its provider. The binding also includes the connection (one App Service or one SSH server per page),
   so a page always means one machine and the agent's `binding` answer is unambiguous. To work on two servers, open
   two pages.
7. **Session lifetime is the tab's lifetime.** Closing a tab or the page kills its process tree. Restoring a page after
   a restart brings back its binding and tabs as "session ended" with Restart, not live sessions. No background
   sessions.
8. **Output is batched and bounded.** Providers coalesce output into messages of at most a few KB and respect channel
   backpressure (pause reading from the PTY or stream while the window is full), so a `cat` of a large file cannot
   overrun the 256-message limit.

## Concerns / open questions

- **node-pty packaging** is the main risk: Castlabs Electron ABI, Windows build tools on the dev machine and in the
  release workflow, `asarUnpack`, the Linux build, and the recurring Electron upgrade (US-1757). US-2307 answers this
  before anything else starts.
- **Command completion for `run`.** Shell integration markers work for bash, zsh and PowerShell, but setting them up
  types setup text into the session; the plan decides how to hide or minimize it, and what `run` does in a shell it
  cannot integrate with (`cmd`, a TUI in the foreground): fall back to `type` + `waitFor`.
- **Kudu remote shell** may be limited to Linux plans (WebSSH), and its authentication may not accept the board's
  current sign-in. BT-125 investigates before committing to a scope.
- **Keyboard conflicts:** Persephone hotkeys (Ctrl+Tab, Ctrl+W, F1, …) and terminal keys. BT-122's plan lists which
  keys the terminal captures while focused, and how tab switching works inside the page.

## Later / optional

- "Open terminal here" on an Explorer folder (local folder, or an SSH/Kudu tree folder through its board's provider).
- Split panes inside a tab.
- A built-in editor variant, if the board proves popular.

## Notes

### 2026-12-07
- Epic created from an idea discussion with the user: a terminal page that renders TUIs like Claude Code and Codex,
  with local and remote (Kudu) execution through capabilities.
- User changes the same day: agents get full access through the AiVision model (the first draft had none); the board
  has a browser-like left tab panel; each page is bound to its provider, local and remote never mixed.

### 2026-12-08 — US-2307 spike findings: go

- **Version:** `node-pty@1.1.0` (latest). It is an N-API module (`process.versions.napi` 10 in Electron 44.9.3), so it
  has no Electron ABI dependency: no `@electron/rebuild`, and the recurring Castlabs upgrade (US-1757) does not need a
  rebuild unless N-API itself breaks.
- **Windows:** the npm tarball ships `prebuilds/win32-x64/` (`pty.node`, `conpty.node`, `conpty_console_list.node`,
  `winpty.dll`, `winpty-agent.exe`, `conpty/OpenConsole.exe` + `conpty/conpty.dll`) and `lib/utils.js`
  `loadNativeModule` loads them from `build/Release`, `build/Debug`, then `prebuilds/<platform>-<arch>`. No build tools
  are needed. The `.pdb` files are about 28 MB of the 64 MB package and must be excluded from the app; so must the
  other platforms' prebuilds and `src`, `deps`, `third_party`.
- **Linux:** no Linux prebuild. `npm install` runs `node scripts/prebuild.js || node-gyp rebuild` and compiles
  `build/Release/pty.node` (needs `python3`, `make`, `g++`; present on `persephone-vm`). The binary links against the
  build machine's glibc (the VM build needs `GLIBC_2.42`), the same floor rule as mneme: release `.deb` builds on Ubuntu
  24.04. npm 11.19 warns that the install script is not covered by `allowScripts`; it still ran.
- **Utility process:** checked with Persephone's own Electron binary on both systems: `utilityProcess.fork` of a CJS
  script that `require("node-pty")`, spawns PowerShell (Windows) / bash (Linux) with `name: "xterm-256color"`, writes,
  resizes and exits; exit codes come back. `claude` started in ConPTY at 120×30 drew its TUI (trust prompt) with
  256-colour SGR, absolute cursor moves and bracketed paste on; Ctrl+C reached it.
- **Packaging (open, moved to US-2308):** the existing Node hosts are ESM files in `resources/assets` (outside the
  asar), which cannot resolve `app.asar/node_modules`. US-2308's plan picks how the terminal host loads `node-pty` in a
  packaged build (`asarUnpack` of the package plus an explicit path), and Claude checks it in an installed build
  (`npm run dist`) as part of US-2308's acceptance.

### 2026-12-09 — epic closed

- All nine tasks are built. Platform work (US-2308..US-2310) is commit `487b8ab0`. The board work (Terminal 1.0.0,
  SSH 1.1.0 and Kudu 1.1.0 `terminal@1` providers) is in persephone-boards, where BT-122..BT-126 are logged in
  `doc/tasks/completed.md` with what each check covered.
- Exit (agent) passed on `persephone-vm` over SSH. Exit (user) checks still to be run by the user at close: Windows
  `claude` / `codex` sessions, and Persephone itself on `persephone-vm`.
- BT-125 scope: Linux App Service through Kudu WebSSH (socket.io long-polling), checked live with read-only commands;
  Windows App Service is out of scope. Publishing (Basic) credentials were not checked live.
- User changes during the epic: no provider picker (a page is local unless opened for a connection), **Open
  Terminal** / **Open Explorer** in the SSH and Kudu boards, the binding label and Restart/Find/font size in the
  page toolbar, and a browser-style tab panel that narrows to an icon column.
- Completion: `/review` found and fixed lost channel close reasons (now in the typed close frame); `/document` and
  `/userdoc` updated the architecture docs, board bridge guides and the board editor guide; the new trust-dialog
  message is in all 17 packs. Task folders deleted.
