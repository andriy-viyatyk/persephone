---
title: "Boards — bridge version history and compatibility"
audience: agent
summary: "Which bridge version added each persephone.* member and manifest field, the minBridgeVersion to declare, and cross-board service channel limits."
---

# Boards — bridge version history and compatibility

Bridge `1.93.0` adds the manifest field [`ownPanels`](theme-and-assets.md#a-board-with-panels-of-its-own) and the variable `--p-page-padding`. An older host ignores both and keeps its frame around the board. No `minBridgeVersion` is needed.

Bridge `1.92.0` keeps the messages of a service or capability channel that the other side closed before your first `onMessage()`; an older host drops them, so there subscribe in the same turn in which the channel arrives. Only a board that relies on it declares `minBridgeVersion: "1.92.0"` and `minAppVersion: "5.0.28"`.

Bridge `1.91.0` accepts `disabled` on a `persephone.toolbar` select option (shown, not choosable; an older host shows it enabled). Only a board that relies on it declares `minBridgeVersion: "1.91.0"` and `minAppVersion: "5.0.26"`.

Bridge `1.90.0` makes an `audio@1` capture that cannot open say why (codes: [audio](../audio.md)) and closes a raw capture that loses its microphone. A provider watch is subscribed again after a service restart, an unreadable manifest ends watches and browser sessions, and a board behind a junction uses only its own remembered files. For codes, declare `minBridgeVersion: "1.90.0"` and `minAppVersion: "5.0.26"`.

Bridge `1.89.0` keeps what a board says while it loads (`setStatusText`, `page.setMuted`, `setWorking`), fails only its own call for a value that cannot be copied, lets `openRawLink()` take any `data:image/` URL with `{ editor: "image-view" }` (otherwise a base64 PNG only), and offers no Cut or Copy for password fields in the built-in context menu. Early toolbar, status bar and save-handler calls are kept. Only a board that relies on non-PNG data images declares `minBridgeVersion: "1.89.0"`.

Bridge `1.88.0` makes `persephone.content.open()` read the schemes of the board's own content provider (the provider's `stat` must give `size`), and checks `persephone.fetch()`'s proxy against the board's `network` and `appScripting` permissions. Only a board that relies on `content.open()` of its own scheme declares `minBridgeVersion: "1.88.0"`.

Bridge `1.87.0` makes a `persephone.host.setContent()` of one view of a content board reach its other views (`onContentChange`), makes `persephone.host.onFlush()` work in sidebar views, and combines a write built on an older text with the newer text by lines. On the same lines the later write wins, but a flush answer loses to the newer text (the board log warns). Only a board that relies on `onFlush` in a sidebar view or on its views seeing each other declares `minBridgeVersion: "1.87.0"`.

Bridge `1.86.0` makes `persephone.getFilePath()` and `persephone.getSourceUrl()` answer the current file after Save As or a rename; do not keep the value. A board without file access can read it; its watch of the old document ends (`ended: "revoked"`). No `minBridgeVersion` is needed.

Bridge `1.85.0` refuses a path or `file:` URL that names another computer (`\\host\share`, `//host/share`, `file://host/`) with `permission-denied`, without contacting it, unless the board may use that place (its folder, what the user picked, remembered or opened, or full file access). `openRawLink()` also accepts the hosted document itself; `setWorkingFolder()`, `source.navigate()` and dialog start folders accept its share. All four accept any computer with `service` or `execute`. See [files and app access](files-and-app-access.md). No `minBridgeVersion` is needed.

Bridge `1.84.0` makes a capability request (and so a link) reach only a tab that shows the board now. When the tab changes, a waiting request moves to another or a new tab of the board, and can arrive with the startup message (`persephone.intent.get()`); a running one ends with `handler-closed`. `discardPage` keeps a page with further requests. No `minBridgeVersion` is needed.

Bridge `1.83.0` keeps what the user typed or chose in a host toolbar control when the board updates the toolbar without naming that control's `value`. A `set()`, or `update()` naming `value`, wins. No `minBridgeVersion` is needed.

Bridge `1.82.0` adds the `expected` option to `persephone.writeFile()` (utf8 only): the file is replaced atomically only while it still holds that text (`null`: while it does not exist), else the call rejects with code `conflict`. Older versions overwrite, so a board that relies on it declares `minBridgeVersion: "1.82.0"`. See [files and app access](files-and-app-access.md).

Bridge `1.81.0` adds `persephone.host.onFlush(callback)` for content-host boards: before saving, reloading, switching, closing or moving the document, Persephone asks the board for text that still waits. Declare `minBridgeVersion: "1.81.0"`, or call `persephone.host.onFlush?.(…)` in a board that also runs in older versions. See [lifecycle and UI](lifecycle-and-ui.md), **Delayed writes**.

Bridge `1.80.0` makes `persephone.content.open()` follow the board's network permission and page session for HTTP(S) links, and its file access for Mneme documents. `window.persephone` itself is unchanged, so no `minBridgeVersion` is needed.

Bridge `1.79.0` makes pages opened out of an Incognito or Tor page session only: nothing about them is saved to disk. `persephone.call()` refuses the ones that come from a page the user opened, with the `private-page` error. `window.persephone` itself is unchanged, so no `minBridgeVersion` is needed.

Bridge `1.78.0` adds optional full-quality 48 kHz stereo capture to `audio@1`. `window.persephone` itself is unchanged.

Bridge `1.77.0` adds the `csvHeaderRow` option to `persephone.openContent()`: with `editor: "grid-csv"`, `csvHeaderRow: true` makes the new grid page take its column names from the first CSV row. Older versions ignore the option and show that row as data, so a board can pass it without declaring `minBridgeVersion`.

Bridge `1.76.0` makes scripts that a board runs through `window.persephone.call()` (`script.execute`, and `pages[i].runScript()`) agent-origin everywhere: they can no longer read or drive a browser page the user opened in Incognito or Tor mode (the call fails with the `private-page` error), and `app.window.screen` refuses while such a page is visible, as the `call` tree already did. Pages the board's own script opens in Incognito or Tor mode stay readable. `window.persephone` itself is unchanged, so no `minBridgeVersion` is needed.

Bridge `1.75.0` makes locator selection one rule: actions (click, hover, type, check and the rest) fail on more than one visible match unless `{ nth }` picks one, and reads (`count`, `isVisible`, `innerText`, `allInnerTexts`, `boundingBox`, `query`) count all matches, hidden ones included, with `{ nth }` indexing all of them. `hover` and `click` with `{ nth }` now reveal and hold `:hover` on the nth match (the forced hover was silently dropped before). Releasing input (`releaseFromTestRun()`) now leaves no `:hover` on the page. `window.persephone` is unchanged and no `minBridgeVersion` is needed unless a board depends on `hover({ nth })`.

Bridge `1.74.0` makes the browser-editor init-script members (`addInitScript`, `removeInitScript`, `clearInitScripts`) and the page clock (`clock.install`, `clock.fastForward`, `clock.uninstall`) test powers through `window.persephone.call()`, like `route()`, `clipboard`, `storageState()` and `waitForDownload()`: they work only on a page the agent opened or one adopted for a test run, and a page a board opened is not agent-opened. `window.persephone` is unchanged. Boards that need them declare `minBridgeVersion: "1.74.0"` and adopt the page first (`adoptForTestRun()`, which asks the user for a page they opened).

Bridge `1.73.0` adds `persephone.openTerminal({ cwd, argv?, shell? })`. It requires the current
trusted board grant to include `execute` or `service`; `argv` is an optional array of strings and
`shell` is an optional selector (`default`, `pwsh`, `powershell`, or `cmd`). Windows supports the
three explicit shells; Linux accepts only default. See [open a terminal with argv](bridge.md#open-a-terminal-with-argv).

Bridge `1.71.0` adds `persephone.setPageTitle(title)` for a trusted board's own plain-board page.
Pass `null` to restore the manifest or folder title. Boards using it should declare
`minBridgeVersion: "1.71.0"`; file and folder editor pages ignore the request. See [the bridge
guide](bridge.md#set-the-board-page-title).

Bridge `1.70.0` adds the manifest field `linkHandlers` (`[{ "schemes": ["db"], "capability": "<id>" }]`): a
trusted board claims URL schemes and receives each link as an `open` capability intent with payload
`{ url, source }`. `window.persephone` is unchanged; declare `minBridgeVersion: "1.70.0"` so older builds
do not offer a board whose links they cannot route. See
[capability handlers](capability-handlers.md#link-handlers-a-board-that-opens-for-a-url-scheme).
Bridge `1.69.0` adds `persephone.browserSession.open(id, options)` for boards that declare
`permissions.browserSessions`: a hidden or visible browser window with a board site script, `s.app`
calls, and `onNavigate` / `onAttention` / `onClose`. Boards using it should declare
`minBridgeVersion: "1.69.0"`; see [browser sessions](browser-sessions.md).
Entries `1.59.0` to `1.63.0` (browser automation) are in
[bridge version history: browser automation](bridge-versions-browser-automation.md).

Bridge `1.68.0` adds optional `watch(config, path, onChange)` to tree-provider registrations.
The board service owns change detection and returns a synchronous disposer; Explorer watches its
root and effectively expanded folders, and desired watches replay after service restart. Boards
using it should declare `minBridgeVersion: "1.68.0"`.

Bridge `1.67.0` adds host-managed service access to a board's own environment-variable profile
(`persephone.var.get/set/delete/keys`) and adds `persephone.var.delete()` and `persephone.var.keys()`
to board pages. Page `keys()` matches `list()`; existing `list()` and `show()` remain available.
It also adds `persephone.refreshTree({ type, config, rootPath? })`, which re-lists matching open
Explorer trees without creating or focusing pages, and passes `SSH_AUTH_SOCK` to Linux services.

Bridge `1.66.0` adds optional transactional chunked writes to host-service providers
(`writeBegin`, `writeChunk`, `writeCommit`, `writeAbort`) and extends tree-provider `stat()` with
optional link kind, content href (including for a missing destination), and directory deletion mode.
Tree-provider `list()` may return `readOnly: true` to disable write actions for that connection's tree.
Chunks are limited to 1 MiB, each operation has a 10-second deadline, and at most 16 write sessions may be open service-wide.
Boards using the methods should declare `minBridgeVersion: "1.66.0"`; see the content-provider guide
for cancellation, cleanup, and persistent-target recovery requirements.

Bridge `1.65.0` adds `persephone.openTree()` for opening or focusing an accepted board tree and
allows `persephone.openRawLink()` to route links in schemes accepted for the calling board.

Bridge `1.64.0` adds the manifest `contentProviders[].tree` flag and the host-service
`persephone.treeProviders.register(type, implementation)` API for listing, statting, and optional
tree writes. Boards using tree providers should declare `minBridgeVersion: "1.64.0"`.

Bridge `1.58.0` adds `persephone.setWorkingFolder(path)`, which sets or clears the transient folder
used as the board page's initial File Explorer root. It requires no manifest permission; only the
trusted main frame may call it. Boards using it should declare `minBridgeVersion: "1.58.0"`.

Bridge `1.57.0` adds `{ inPlace: true }` to `persephone.openRawLink(href, options)`, navigating
content in the page hosting the board without an `appScripting` grant. Boards that use it should
declare `minBridgeVersion: "1.57.0"`.

Bridge `1.49.0` adds toolbar breadcrumbs. Check `persephone.version` before using a bridge member
that may not exist in an older app. Bridge `1.42.0` adds multiline board settings;
boards that rely on them must set `minBridgeVersion: "1.42.0"`. Bridge `1.43.0` adds checkbox
multi-select controls for string settings; boards that rely on them must set
`minBridgeVersion: "1.43.0"`.
<!-- board-template:exclude -->
The host-service API `persephone.mcp.issueSessionEndpoint()` returns a handle with `url`, `headers`
containing the Bearer authorization header, `token`, and an idempotent `revoke()` method. Revoke
it when the agent session ends; the host also revokes active handles during service shutdown.
Because it exposes full app control, issuance requires the board's granted `appScripting`
permission. Service boards using this API must declare `minBridgeVersion: "1.42.0"`.
<!-- /board-template:exclude -->
The same bridge release adds
`persephone.service.openChannel(openMessage)` for ordered, two-way streaming to the board's own
service. Register one `persephone.service.onChannel((channel, openMessage, info) => ...)` handler in
the service entry; same-board opens include `info.page.boardId`, while cross-board opens add
`info.interface` and descriptive `info.caller` metadata. Both channel endpoints support `send`,
`onMessage`, `onClose`, `close`, `writable`, and `whenWritable()`. Each direction allows 256
unacknowledged messages; service-to-page payloads are capped at 1 MiB, while page-to-service has
only the count bound. Limits are 16 channels per frame and 128 per service. Bridge `1.44.0` added
`persephone.voiceTyping.autoStopSilenceMs` and
`persephone.voiceTyping.onAutoStopSilenceChange(callback)`: `0` means auto-stop is off and any
other value is a duration in milliseconds. The callback immediately receives the current value,
then receives changes; call its returned function to unsubscribe. Feature-detect
`persephone.voiceTyping` before use because older apps do not expose this API. Use
`if (!channel.writable) await channel.whenWritable(); channel.send(x)`; errors include
`channel-backpressure`, `payload-too-large`, and non-cloneable values throw `rejected`. Channels close with `renderer-reloaded`,
`service-exited`, `untrusted`, or `quit` on the matching lifecycle event. Boards using channels
must declare `minBridgeVersion: "1.42.0"`. Cross-board service interfaces use provider
`serviceInterfaces: [{ id: "agent.session", version: 1, title: "Agent Chat" }]` and consumer
`uses: [{ id: "agent.session", version: 1 }]` declarations. Every non-empty `uses` grant is Full
access and covers providers trusted now or later. This grants messaging only: providers need their
own trust and `service` permission, and must enforce their own approval policy for untrusted
messages. `audio`, `agent.session`, `speech.transcribe`, `speech.synthesize`, `speech.wake`, and `text.translate` are reserved platform ids; legacy interface ids otherwise use `author/name`. For new declarations and consumers, see <!-- board-template:exclude -->[Capabilities](../capabilities/client-and-wire.md)<!-- /board-template:exclude -->.
Consumers call `services.list(id)` to choose a provider and
`services.connect(id, { provider, version }, openMessage?)` to connect; versions match exactly.
Boards use these cross-board calls from board pages; use
`persephone.service.openChannel(openMessage)` for same-board communication. The app also consumes
some reserved interfaces (`audio`, `speech.transcribe`, `speech.synthesize`, `speech.wake`, `text.translate`).
The provider's existing `onChannel` callback receives `info.interface = { id, version }` and
`info.caller = { id, name }`. Refuse with the normal close reason `connection-refused`. Main
rechecks grants and declarations when connecting, and closes channels on trust or page lifecycle
changes. Local caller ids are hashed so the board path is not disclosed. Boards using this API
must declare `minBridgeVersion: "1.42.0"`. The reserved `speech.transcribe` interface has a
<!-- board-template:exclude -->[normative v1 contract](../speech-transcribe.md)<!-- /board-template:exclude -->: consumers stream record-then-transcribe PCM audio
and providers return one result or error per channel. The **Speech to Text** catalog board in
`persephone-boards` provides it; **Agent Chat** gains a voice button when a provider is installed.
Both boards require Persephone 5.0.15.
The <!-- board-template:exclude -->[speech synthesis](../speech-synthesize.md)<!-- /board-template:exclude --> and <!-- board-template:exclude -->[wake and stop phrase](../speech-wake.md)<!-- /board-template:exclude --> guides define their normative v1 contracts.

The reserved `text.translate` interface has a <!-- board-template:exclude -->[normative v1 contract](../text-translate.md)<!-- /board-template:exclude --> for
detection, keyed text/HTML translation, and explicit model downloads.
Entries `1.41.0` and older are in
[bridge version history: 1.41.0 and older](bridge-versions-older.md).
