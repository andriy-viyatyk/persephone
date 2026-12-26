# MCP server

How external agents reach Persephone. How `call` paths resolve against the object model is in
[scripting.md](scripting/agent-call.md#aivision-path-calls).

## Server and protocol

- External AI agents (Claude Desktop, Claude Code) control persephone via a Streamable HTTP MCP server
- Protocol: MCP over HTTP at `http://127.0.0.1:{port}/mcp` (default port 7865)
- Main process: `mcp-http-server.ts` accepts connections using `@modelcontextprotocol/sdk`; `McpSessionHost` owns
  shared transport session lifecycle, while public and private listeners retain their separate admission and
  authorization policies. The client instructions, focused guide resources, and the single advertised tool live
  under `main/mcp/` as data plus one generic registrar.
- `main/mcp/` does not import the server. `mcp-http-server.ts` passes its state (`McpServerStatus`) and the server
  factory down, so `main.mcp` and the private endpoints get them at start.
- Main-to-renderer requests use the typed RPC in `src/ipc/renderer-rpc.ts`, implemented by
  `src/main/ipc/renderer-rpc.ts` and `src/renderer/api/renderer-rpc.ts`. Its method map covers MCP `call`, board-host
  operations and capability `open`; the RPC owns readiness (the wait for a starting window counts into the request
  timeout; a request fails when its document is replaced), pending-request correlation, cancellation, timeout
  selection, and wire-error handling. Capability `open` uses the router's deadline and therefore selects the
  no-timeout mode.
- The renderer's MCP `call` handler adapts requests to the MCP result shape and records MCP traffic in the request
  log. Board-host RPC methods use their own handlers and do not appear as MCP requests; they work independently of
  the optional MCP HTTP server.

## The `call` tool

- The manifest advertises exactly one tool, `call`. Agent Tools are reached through the root-only `tools` node like
  every other capability: `tools.search` discovers tools, `tools.execute` runs them, and `tools.unregisterToolset`
  revokes a registered root without deleting its folder. There is no manifest-trimming flag, because there is
  nothing left to trim.
- The `call` MCP tool is routed in main: `main` and `windows[i]` are resolved against main-process descriptors,
  while the remainder is forwarded to the selected renderer and resolved against its AiVision root. Main-process
  script evaluation is a separately settings-gated branch (`Settings → MCP Server → Allow main-process scripts`);
  `AppWrapper.call()` does not provide that branch.
- The main-process `runtime.processes` property provides a point-in-time snapshot of Electron process memory, CPU,
  uptime, and hosted window/webview/frame URLs, sorted by private memory where available and working set otherwise.
  URL query strings and fragments are omitted, and processes hosting Incognito or Tor pages report `[private page]`
  instead of a URL (`isPrivatePageSession`, `src/main/browser/private-session.ts`); private memory is available on
  Windows.
- MCP `call` result shaping is general-purpose: when any resolved member returns `{ type: "image", data, mimeType }`
  or `{ image: { data, mimeType }, ...metadata }`, the main-process adapter emits metadata as text plus a native MCP
  image content block. The capability is not specific to browser screenshots.
- Renderer `call` results can carry a leading attention block for open renderer dialogs, popup menus, and unanswered
  inline Log View dialogs. Each inline dialog is reported once per renderer while unresolved. If the action itself
  opens a blocking renderer dialog, or runs longer than the bridge allows, the call returns a pending result with a
  `runId` (read with `script.result`) while the action continues; a subsequent `call` can inspect `dialogs[i]` and
  use its adapter's `click(button)` or `cancel()` path. Popup menus are exposed as `menus[0]` with read-only item
  snapshots and `click(label)` / `close()` actions.
- The renderer AiVision root also exposes curated `ui.elements` declarations with live visibility and resolved
  selectors, plus `ui.highlight(name, message?)`, which delegates to the app highlight overlay and resolves once the
  overlay is drawn. The element list is intentionally curated rather than an exhaustive DOM inventory.
- Native file, folder, and message-box dialogs are tracked per application window in main. An ordinary renderer
  result may carry non-actionable native attention while an asynchronous native dialog remains open;
  `windows[i].nativeDialog.dismiss()` can cancel dialogs owned by that window without selecting or confirming a
  path. Synchronous native dialogs cannot be reported while they block main's event loop. A bridge timeout is
  converted to `pending` only when the tracker still reports an active native dialog. An in-flight MCP renderer
  request suppresses the synchronous beforeunload confirmation so an agent-triggered navigation can finish without
  blocking main.
- Page and editor reads use the `call` object model: `pages[i].content` returns text, while `pages[i].editor.*`
  exposes structured editor and image operations. Non-text pages report the relevant editor facade or resource path.

## Automation, resources and guides

- Multi-window support: `call` accepts optional `windowIndex` and can address `windows[i]`; `windows[i].open()`
  reopens a closed window with its persisted pages.
- Browser profile support: browser pages report `profileName` / `isIncognito` / `isTor` / active-tab `url`;
  `settings.browserProfiles` and `settings.defaultBrowserProfile` provide profile discovery, and `pages[i].editor.*`
  provides deterministic automation.
- App-window automation: `window.screen.*` drives Persephone's own UI, including the tab strip, sidebar, dialogs,
  and active editor; `window.screen.recording` captures the full app window or crops the active page/editor and
  returns a temporary video file. `windows[i].window.screen` selects another window.
- Log View integration: `pages.logView.push()` is the non-blocking MCP output path over the managed `mcp-ui-log`
  page; it returns dialog IDs for later `dialogResult()` reads, while script `ui` output shares the same page.
- MCP resources: the focused guides from `assets/guides/` listed in `main/mcp/manifest.ts` are exposed at
  `persephone://guides/*`, along with `persephone://guides/full`. Resources are documents; operational discovery
  comes from `call` hints and `$help`.
- The shipped guide corpus lives under `assets/guides/` and is indexed by the shared code in `src/shared/guides/`,
  used by both the main-process `guides` node and the About guide browser. Pages carry `title`, `audience`, and
  `summary` metadata, with optional `screen` and single- or list-valued `editorId` mappings. `guides.<path>.layout`
  extracts a page's `## Layout` section for screen-oriented guidance; pages without that section return the explicit
  no-schema result.
- MCP validation: `api/mcp/ui-push-validation.ts` validates Log View dialog entries and output content for the
  shared `pages.logView.push` path.

## Settings, sessions and in-app agents

- Opt-in via `mcp.enabled` setting — server starts/stops dynamically based on setting changes;
  starts and stops run one at a time in arrival order, so the last wish wins
- Port is configurable via `mcp.port` setting (default `7865`)
- Script execution uses `ScriptRunner.runWithCapture()` for headless operation with console capture
- Status broadcasting: main process pushes `eMcpStatusChanged` events to all windows on server start/stop and
  session connect/disconnect — renderer `Window` class holds reactive `mcpRunning`/`mcpClientCount` state, UI shows
  a title-bar indicator
- Session lifecycle: each client gets one Streamable HTTP session (`McpServer` + transport) held by
  `McpSessionHost`. A session is evicted on explicit `DELETE`, on the public listener's idle-timeout reaper (closes
  sessions with no open event stream and no traffic for 30 min; swept every 60 s; each request bumps per-session
  activity), or on a listener's capacity policy. All eviction paths funnel through `transport.close()` and the
  transport's `onclose` cleanup. A request for an unknown session id (or one another token owns) gets 404, so the
  client starts a new session; a request that needs an id and has none gets 400. The public capacity eviction skips
  sessions with an open stream and lets the cap be exceeded when all have one; the private per-token limit prefers a
  session without a stream but still evicts the oldest. Sessions deliberately outlive a dropped SSE stream so
  reconnecting clients keep working; without the public reaper, clients that quit without sending `DELETE` would
  leak sessions indefinitely.
- In-app board agents use a separate lazy HTTP listener bound to `127.0.0.1` on an OS-assigned port. Main issues
  per-session 32-byte bearer tokens only to running, trusted services whose granted snapshot includes
  `appScripting`; service identity comes from the supervisor's captured process record. The private endpoint uses
  the same `createMcpServer()` surface, but its tokens and transports are isolated from the external listener and
  survive transport idle eviction until explicit or lifecycle revocation. Limits are 64 issued tokens, 64 active
  private transports, and four transports per token.
- MCP status retains external `running` and `clientCount` semantics and reports `inAppAgentCount` separately. The
  header indicator appears for either endpoint; `mcp.enabled` and Settings control only the external listener.
