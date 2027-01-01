# Board bridge and page behavior

How `window.persephone` reaches the app and what a board page does while it is open. The board model, isolation and
trust are in [boards.md](boards.md). The author-facing member list is in the [bridge
guide](../../assets/guides/agents/boards/bridge.md).

## Bridge (`window.persephone`)

- `persephone.call(path, options?)` is a page-scoped bridge operation over the board's MessagePort. The renderer
  resolves the AiVision tree using the Board's hosting page (not whichever tab is active), returns JSON-safe shaped
  values with hints disabled, and rechecks Board trust for every call. It exposes the renderer tree plus one
  main-owned root: the main-process board RPC (`board-host/rpc/main-owned-call.ts`) answers `guides` paths itself
  under the same `appScripting` grant, because the renderer only lists that name. `main` and `windows` are MCP-only
  and reject with a not-found error.
- Board `.app` registration has two lifecycles. The main frame's initial `expose()` (and a new remote after reload
  or a second `expose()`) sends `reason: "register"`; `remote.refresh()` sends `reason: "refresh"` when the same
  live remote republishes a changed shape. `BoardAiVisionChannel` increments `token` for every shape publication so
  the facade rebuilds its proxy, but increments `incarnation` only for a new remote. The token is the
  proxy-cache/shape-generation key; the incarnation is the in-flight-request validity key, so refresh replaces the
  cached shape without cancelling requests already using the same live handlers. After a reload or a replacement the
  caller reads `.app` again. A refresh that changes the shape also records a renderer event for the agent. A trusted board can call
  `remote.notify(text)` to record a short, rate-limited board-authored event; `persephone.notify` shows a toast instead.
- An `<iframe>` cannot run an Electron preload/`contextBridge`, so the bridge is delivered over a `MessagePort` RPC
  instead. Main mints a `MessageChannelMain` port pair **per board**; the renderer brokers a one-time handshake — it
  requests a port on mount and, on the iframe's `load`, transfers `port1` into the frame with explicit
  `targetOrigin: "board://<host>"`. Thereafter the board talks **directly** to a main-process handler over the
  duplex port (the host is out of the data path). `src/board-shim.ts` is the composition root for the browser-only
  modules in `src/board-shim/`: `MainPortChannel` owns the main port queue, RPC and routing; `HostFrameChannel` owns
  the frame protocol; and feature factories own each API namespace and its state. The root installs listeners before
  author code runs and assigns `window.persephone` synchronously. The `board://` handler inlines the browser IIFE
  into served board HTML `<head>`. Port-dependent calls made before the handshake queue, then flush on connect.
- What a board says while it loads waits for its channel. On the frame channel, requests and the events in
  `BOARD_TO_HOST_EVENTS_AFTER_LOAD` (toolbar, status bar, status text, mute, working, save and flush handlers) wait for
  the host's port init, because the frame's `load` retires what the earlier generation registered. Both queues copy a
  message when it is queued, so a value that cannot be copied fails its own call only; the rest of the queue,
  `connected` and the handshake follow.
- The private port RPC contract is `BoardPortMethods` in `src/ipc/board-bridge/port-protocol.ts`: each method maps
  positional `params` to a result type, and `BoardRpcMethod` is derived from its keys. Requests, replies, and
  fire-and-forget events use typed `req`/`res`/`evt` envelopes with the shared `RequestId` and `WireError` contract.
  The shim and main dispatcher use the same request/reply correlation; `call` is an RPC method and runner/notify
  traffic is typed events. Main composes per-domain handlers under `src/main/board-host/rpc/`; each table entry may
  declare a permission and live-frame requirement, enforced centrally before the domain handler runs. Runtime
  argument validation remains necessary because board code is untrusted, and failures use coded `BoardRpcError`s.
- Main-side ownership is split by lifetime: `BoardHostService` coordinates board/frame lifecycle endpoints;
  `BoardFrameRegistry` indexes mounted frame identity; each `BoardBridgeConnection` owns the state and teardown for
  one port; `BoardBridgeConnections` owns the live connection index; `BoardJobRetention` owns busy-owner jobs and
  sink reaping; `BoardOwnerLifetime` owns page-scoped board owners and the confirmed hand-off during cross-window
  moves; the generic `src/main/windows/page-move.ts` drives that hand-off. Resources register their own disposal with a
  scope: watches, service channels, browser sessions and TypeScript projects on the connection scope
  (`BoardConnectionScope`, per frame), jobs and page-channel owners on the owner scope (`BoardOwnerScope`, per board
  editor; both extend `BoardScope`). A window reload ends the old document's frames (their connection scopes,
  `board://` registrations and pipes) but keeps the page's owners, so a busy board keeps its jobs and one that is
  not busy loses them; a crash or a closed window releases the owners too. Ids come from
  `src/shared/board/board-ids.ts`, and `BoardFrameRegistry` owns the frame key. `src/main/board/board-bridge.ts` composes
  these collaborators and the RPC domains. Native open/save/folder dialog implementations live in
  `src/main/windows/native-dialogs.ts`, below the IPC and board-host layers that call them.
- The board↔host-renderer frame channel is a separate private protocol: `req`/`res`/`evt` envelopes with
  per-direction method maps (`src/ipc/board-bridge/frame-protocol.ts`). The shim-side `HostFrameChannel` and renderer-side `BoardFrameEndpoint` reuse
  `PendingRequests` and the shared wire error. `BoardFrameSession` owns one iframe's generation, host registration, handshake, current-frame check and
  retirement;
  `BoardHostRouter` applies trust and permission gates before delegating to the feature bridges under `editors/board/frame/`. `BoardWebview` remains
  the native iframe view, while frame and model collaborators own protocol handlers and per-frame state. This
  private protocol ships with the shim and renderer and does not alter `window.persephone`.
- `writeFile` with the `expected` option is a conditional write for a file that several frames or windows change:
  `board-host/rpc/conditional-write.ts` queues the writes of one path, compares the file's text with `expected`
  (`null`: no file) and replaces it atomically, else fails with `conflict`. A locked or unreadable file fails and is
  not replaced. The caller reads, merges and retries.
- A path or `file:` URL that names another computer (`namesAnotherComputer`, `shared/platform.ts`; Windows only) is
  checked by its spelling before anything contacts that computer. `BoardFileAccessService`
  (`main/board/board-file-access.ts`) owns the gate. The file methods and watches go on only when the spelling already
  lies in the board's file scope, or is the hosted document. Links, dialog start folders, the working folder and source
  navigation ask `mayContact`, which also lets a board with `service` or `execute` through (its programs reach any
  computer) and, for a folder to start from, a share that the user already opened something from. The canonical check of
  the resolved path follows.
- Remembered paths, picked paths and delivered sources belong to the root the board was opened by (`BoardRoot` key).
  Real paths only compare files, so a board behind a junction gets nothing from the record of its real folder.
- The hosted document's path and address have one owner, `BoardContentFile` (`editors/board/model/`). After Save As or a
  rename, `ContentHostBridge` registers the new path in main and then sends the private `document.moved` event, so
  `getFilePath()` and `getSourceUrl()` answer the new file. Main ends the watches of the hosted document's old path.
- Several frames of one content board write one document (`BoardContentFrames`). A `content.set` carries `base`, the text
  the frame's code last read or wrote, and `flushed` for a text that waited when the host asked. When the document moved
  on, `mergeLines` combines changes of different lines. When both changed the same or adjacent lines, a later write wins
  and a flush answer loses; both are written to the board log. Every other frame is asked for its waiting text and then
  gets the new one. The writer gets the text back when it differs from what it wrote, or when its write and a text on the
  way to it crossed. Two frames that only rewrite each other's text are not passed on.
- `execute(commandLine, opts)` — thin client over `command-runner.ts` in the main process. Returns an
  `IExecuteHandle` (buffered: `getText`/`getJson`/`getBytes`; streaming: `on("stdout"|"stderr"|"exit"|"error")`,
  `write`, `kill`). `opts.name` gives a job a caller-chosen name — the re-association key for `getJobs()` (below).
  The same main-process command runner backs `app.proc.execute()` in scripts.
- Integration tier (in-app effects that `execute()` cannot express): the member list and its rules are in the
  [integration tier guide](../../assets/guides/agents/boards/integration-tier.md) and the [files and app access
  guide](../../assets/guides/agents/boards/files-and-app-access.md). Host-side facts: project registration loads
  files lazily when a matching Monaco page opens, registers declarations as extra libraries, and is released when
  the board port closes or the project is unregistered. `persephone.registerTypeScriptProject(root)` takes an
  authorized folder that contains `tsconfig.json`; the renderer records the root and the selected project files. Those
  Monaco models use file URIs, watched file changes refresh IntelliSense, and the loaded files are also released when the
  project's last Monaco page closes. Compiler options are not applied to Monaco (`resolveJsonModule` and `outDir` only choose which files load), so the markers are not a full `tsc` run. The per-page TypeScript error toggle asks for syntactic and
  semantic diagnostics without enabling Monaco's global diagnostics. Watches end on port disposal or when access is
  revoked. The host revokes `persephone.mcp.issueSessionEndpoint()` handles when the service shuts down.
- Board page navigation : `persephone.openRawLink(href, options)` returns a promise that settles after navigation.
  `{ inPlace: true }` targets the page hosting the board, resolved from the verified board owner rather than the
  active tab; it cannot be combined with `reuseKey`. Normal page save/discard/cancel handling applies, and a
  successful navigation can dispose the calling frame before the promise settles. `revealLine` and `highlightText`
  reveal a location in a text file, including when that file is already open; file identity is normalized so
  URL/path and separator variants reuse one page. `{ editor: "browser-view", reuseKey }` opens a transient Browser
  Run page owned by the calling board root and key. Repeating the same URL hard-reloads its active Browser tab;
  changing the URL navigates it. Web URL path and query case remain significant when deciding whether to reload.
  Ordinary Browser link reuse skips owned Run pages. Local file navigation remains ungated by `fileSystem` grants
  because it reveals no file contents to the board (a path on another computer passes the gate above). A `data:` image
  is accepted with `editor: "image-view"`; other editors take a base64 PNG (`shared/board/board-link-target.ts`).
  Renderer failures are shown to the user and rethrown to callers that await `openRawLink()`.
- Native clipboard writes: `persephone.clipboard.writeImage(data)` accepts encoded image bytes and
  `persephone.clipboard.writeText(text)` writes text through Electron's main-process clipboard. This path is
  focus-independent, which matters when a board action is triggered from Persephone's own toolbar and the board
  document is not focused; `navigator.clipboard` can reject that same write.

## Page behavior

- Process retention (busy boards): by default, everything a board spawned is tree-killed when its iframe unloads
  (page navigation or board reload). `setBoardBusy(true)` opts out — main keys job sinks by the owning
  `BoardEditorModel` id (stable across mounts) and keeps a busy owner's jobs when the port is disposed. The owner
  lifetime survives a cross-window move: main marks every board owner on the page in transit before source disposal,
  then binds restored owners to the target window once `movePageIn` accepted the page, or returns them to the source
  when the page stays; closing the page or app still releases them. On re-open the board reinitializes itself:
  `getBoardBusy()` (carried in the port handshake) and `getJobs()` — live jobs including previous board lifetimes,
  re-associated by the `execute()` `name`, control-only (kill/stdin work; no output streaming, output produced while
  unloaded is dropped). The Boards panel shows a green "running" dot for busy boards.
- Resumable capability channels: a channel method may declare `resumable: true`. For a board page, main supplies its
  provider a per-page, per-provider opaque owner key. Frame disposal without an explicit close detaches the channel;
  the provider may retain its session and reattach it to the same page. Page-owner release closes retained sessions.
  Cross-window moves use the same owner hand-off as busy jobs, so source-window teardown does not release the
  sessions before the target confirms the page.
- Theme/tokens: `--p-*` CSS variables are injected into the served HTML `<head>` at serve time by the `board://`
  handler, so the first paint is themed (no white flash). Live theme switches are pushed host→board over the port.
  Also available as `persephone.theme` / `persephone.tokens` (snapshots), `persephone.getTheme()` (live) and
  `persephone.getTokens()` (the metric tokens, which do not change with the theme). `persephone.onThemeChange(cb)` fires
  on every switch.
- Theme operations: boards with the `themes: true` manifest grant receive the asynchronous `persephone.themes.*` API
  over the MessagePort. Preview is scoped to the requesting frame and ends on its close, reload, or navigation; the
  grant is separate from app scripting and from the `theme.edit` capability.
- Plain-board page lifecycle: `persephone.page.setModified()` drives the existing page/tab modified state, and
  `persephone.onSaveRequest()` registers the board's asynchronous save handler. Persephone uses the normal
  save/discard/cancel release prompt for tab close, page navigation, editor switch, and board reload; a rejected,
  failed, or cancelled save keeps the page open. The board owns persistence of its draft.

`persephone.pageState` values are cached under the board editor's id, read on each use (`BoardPageStateStore`): a
content-host board takes its host's id after construction, and that id is the one that survives a restart.

Boards can also declare transient footer text and buttons with `persephone.statusBar.set()`/`update()`; they use the
shared editor status bar and stable `board-status-bar-item-<id>` selectors.

## Bridge versions

`BOARD_BRIDGE_VERSION` in `src/shared/board-bridge-version.ts` is the source of truth. A change to
`window.persephone` bumps it and adds a history line. The [bridge version
guide](../../assets/guides/agents/boards/bridge-versions.md) lists versions; the table below adds to it:

| Version | Added |
|---|---|
| 1.14.0 | `persephone.getSourceUrl()`, a source identity handoff without materializing the file |
| 1.15.0 | `persephone.service.stop()` |
| 1.16.0 | `persephone.service.status()`, read-only; it never starts the service |
| 1.17.0 | `persephone.source.onOpen(callback)` for sources routed to a single-instance page (`url`, `sourceUrl`); the first source stays available through `getSourceUrl()` |
| 1.53.0 | `processing: "raw"` for `audio@1` microphone capture |
| 1.56.0 | Board service channels use the shared protocol: `payload-too-large`, `rejected` and `channel-closed` errors, and delivery of messages that arrive before the consumer subscribes |
| 1.90.0 | An `audio@1` capture that cannot open says why (`no-handler`, `handler-closed`; `permission-denied` only for a refusal) and a raw capture that loses its microphone closes. A content provider's watch is subscribed again after its service restarts and the open document is read again; a board whose manifest becomes unreadable loses its watches and browser sessions; a board behind a junction uses only the files and folders remembered on its own record. `window.persephone` is unchanged |
| 1.92.0 | Messages of a service or capability channel that the other side closed before the first `onMessage()` still reach that listener |
| 1.93.0 | The manifest field `ownPanels` (no frame around a board that draws its own panels) and `--p-page-padding` in such a board. `window.persephone` is unchanged |
