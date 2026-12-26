# Board services

A board can run a Node module service and offer content providers and tree providers. The board model and trust are
in [boards.md](boards.md); the capability call path is in [capabilities.md](capabilities.md); author contracts are
in the [services guide](../../assets/guides/agents/boards/services.md).

## Module services and trust synchronization

**Module services and trust synchronization:** A board manifest may declare `service` as a Node ESM entry resolved
from the board root. The related manifest axes are `permissions` and `minBridgeVersion`; how permissions and trust
work is in [boards.md](boards.md#trust). With the legacy string-array form a service starts only when the array names
`service`. The platform hosts a declared service in an Electron `utilityProcess`, started lazily on the first
request or explicit start — never at application launch. A board can query `persephone.service.status()` without
starting the process and explicitly stop it with `persephone.service.stop()`; main owns process start, the bounded
restart budget, the ready/probe handshake deadline, and teardown on untrust and application quit. Its sanitized
environment includes the resolved main-process UI locale as `PERSEPHONE_LOCALE`, set at spawn and updated in each
running host in place through the `locale-changed` parent control message when that effective locale changes. The
host consumes this control message by updating `process.env.PERSEPHONE_LOCALE`; it is not sent to service callbacks
and does not restart the service. The shared `src/main/board/board-process-environment.ts` funnel also adds
`PERSEPHONE_BOARD_DATA` to board service and board-launched process environments. The default Windows profile uses
`%LOCALAPPDATA%\Persephone\board-data\<id>`; Linux, named profiles, and test instances use
`<userData>/board-data/<id>`. The host does not create the folder, and named profiles do not migrate existing data
automatically. Boards without the variable use the legacy LocalAppData path on Windows. Module services receive an
allowlisted environment: Linux passes `HOME`, XDG, locale, and POSIX process variables, while Windows retains its
Windows system and user variables. This is a process environment contract and changes no bridge protocol or version.
The supervisor delegates service state and process lifecycle to `src/main/module-service/process.ts`, trust indexing
to `src/main/module-service/trust-directory.ts`, channel delivery to `src/main/module-service/channel-broker.ts`,
and settings, MCP endpoint, and capability requests to their adapters under `src/main/module-service/`. The facade
keeps the public supervisor API. `board-trust-service.ts` loads the trust file before windows are restored,
serializes trust mutations, and derives the service eligibility snapshot from trusted roots and bundled manifests.
Service starts and port requests wait for this initial load, and each start runs the
[entry check](boards.md#trust). A board never has two service processes: a start waits for a running stop of the same
board, also when the record that stops was replaced. The trust queue is free as soon as the consumers hold the new
snapshot; the stops that the old snapshot allowed finish outside it. `board-trust-subscribers.ts` publishes the complete board snapshot through
`board-snapshot-broadcaster.ts`; the renderer's `BoardRegistry` applies that snapshot without per-board grant pulls.

## Service channels

Board frames can also call `persephone.service.openChannel(openMessage)` to open a direct MessagePort pair to their
own service. Main owns only channel IDs, frame ownership, generation, and the 16-per-frame / 128-per-service caps;
application messages bypass main. The host renderer routes the page endpoint to the exact `BoardFrameSession`
iframe. The service registers one `persephone.service.onChannel((channel, openMessage, info) => ...)`; same-board
opens include `info.page.boardId`, while cross-board opens add `info.interface` and descriptive `info.caller`
fields. Both directions use the shared `ServiceChannel` protocol in `src/shared/service-channel.ts`, with ordered
sequence numbers, cumulative acknowledgements, bounded in-flight delivery and a common wire-error shape. The Node
utility-process host uses the shared Electron adapter in `src/shared/service-channel-node.ts`. Renderer-targeted
ports are delivered by `channelId` through `src/renderer/api/module-service/service-channel-ports.ts`, while board-frame ports
remain owned by their board views. The protocol rejects payloads over the 1 MiB serialized cap. Board frames have no
Node integration, so page-to-service traffic is count-bounded only. Reload, service exit, trust loss, and quit close
channels with their lifecycle codes. Service channels and provider renderer leases are separate port paths.

The channel limits of the capability channel are in [capabilities.md](capabilities.md).

## Cross-board services

Cross-board `persephone.services.list()` discovery is rebuilt from the main-owned trusted service snapshot. A
consumer's persisted exact `(interface id, version)` `uses` grant is checked before listing and connecting;
providers must independently be trusted, declare the interface, and hold the `service` permission. Main refreshes
the trust snapshot at list/connect time, keeps opaque provider keys mapped to canonical roots, and transfers channel
endpoints directly between the consumer frame and provider utility process. Channel traffic never travels through
RPC results. Provider revocation closes its channels with `untrusted`; service-permission loss closes them with
`permission-denied`; consumer page teardown closes its owned channels with `renderer-reloaded`. Ordinary local
caller identity uses a SHA-256 root hash so the provider never receives a local path.

The app also connects to host-service interfaces itself; see [voice-typing.md](voice-typing.md).

## Service host entry

The static service host imports the entry before sending `ready` and owns lifecycle messages for entries using
`persephone.service.onRequest()` and `onShutdown()`. Request handlers are registered during top-level evaluation;
their return values become responses, and rejections preserve a structured error code and message. Shutdown
callbacks run sequentially in registration order, and the host attempts all callbacks before reporting a failed
exit. Entries using raw `process.parentPort` listeners retain ownership of the legacy lifecycle and request protocol
during the compatibility transition.

Host-managed services also expose `persephone.settings.get(id)` and `onChange(callback)`. Main derives the board
identity from the active service record and routes dedicated, generation-bound IPC requests to a ready renderer.
That renderer validates the board root, initializes the shared `BoardSettingsStore` watcher, and calls the same
settings bridge used by board pages; services therefore receive manifest defaults, stored-value validation, and
effective reset values without adding a settings permission. The host fans one renderer subscription out to local
callbacks and removes it when the final disposer runs. Main pins the renderer for the subscription and reinstalls it
after renderer navigation or loss, while subscription tokens prevent stale delivery to a restarted service.
Raw-protocol service entries do not receive this API.

## Request channels and provider leases

Service requests deliberately use two channels. An ordinary request goes through main with
`app.boards.requestService(boardRoot, message)` or, from the board frame, `persephone.service.request(message)`. The
renderer `MessagePort` lease is a separate host-renderer channel reserved for high-volume provider traffic; a
service is not required to implement that port at all. Each host `WebContents` has an independent lease to the
service host. The supervisor releases only that window's lease when its renderer navigates, crashes, closes, or
reacquires; the host scopes pending provider requests and watch subscriptions to that lease. Process and service
status remain service-scoped and continue to reach every open window. A request API must not assume that a lease is
attached. A renderer lease that was lost is taken again when its service runs again, while it has a watch or a status
subscription (`module-service.ts`); no request is needed. A content watch is then told once that it may have missed a
change, and a tree watch lists again. When a board declares a content provider, `ProxyProvider` uses its window's renderer lease for provider
operations, including optional ranged reads. One table, `src/shared/provider-operation-policy.ts`, gives each
operation its deadline and request class. Content reads (`readBinary`, `readRange`, `treeList`, `treeStat`) have no
deadline and are exempt from the shared control-request cap. All others are control requests; they use the service
request deadline, except `stat`, which has none. The host owns no provider-operation timer and releases cancelled requests when it receives the renderer's
cancel message. Unavailable leases surface as typed provider-unavailable errors.

Content providers and tree providers are described in
[board-content-delivery.md](board-content-delivery.md#board-provider-and-scheme-registrations).

## Storage

`persephone.storage` is a JSON key/value store in a per-board folder under `<userData>/data/board-storage/`, keyed
by the SHA-256 hash of the canonical board root. The folder contains `store.json` and a `board.json` metadata
sidecar. Frame and service calls share one main-owned store and one per-board mutation queue, so neither process
writes a substitute file. Storage is available while the service process is alive, including during `starting`
before `ready`; loading persisted state before declaring readiness is a normal service startup shape.

## Board settings

Board settings use a separate renderer-owned plaintext store at `<userData>/data/board-settings.json`. A board
declares scalar settings (`string`, `boolean`, `number`, or `enum`) in its manifest; both non-empty `author` and
`name` are required so the persisted namespace remains portable across board copies. The Settings page registers
trusted and bundled declarations as board-owned panels, while `BoardSettingsStore` persists user overrides and
resolves the manifest default whenever an override is absent. Reset removes the override, which causes the current
manifest default to be delivered to the board. The Excalidraw board declares `library-path` itself. The
board-settings bridge imports a non-empty user-selected legacy value once, skips the legacy path that is already the
board's `<userData>/data/excalidraw-lib` fallback, and records completion explicitly so resetting the board setting
does not trigger the import again.

The board side of the bridge is read-only: `persephone.settings.get(id)` reads the effective value of a declared
setting and `persephone.settings.onChange(callback)` receives it after the user changes or resets it.

## Browser-download claims

**Browser-download claims:** Main derives accepted, normalized `browserUrlMasks` claims from trusted and enabled
bundled boards alongside the service snapshot. Trusted roots retain persisted list order, bundled roots sort by
bundle id, and the first compatible source to claim a mask wins. The main-owned claims feed `download-service.ts`
synchronously at Electron's `will-download` boundary. On a match, Electron's native download is cancelled and the
renderer routes the claimed URL to `openRawLink` with the winning board target. Ordinary downloads are staged in a
temporary file while an asynchronous Save As dialog is open; the UI exposes the completed transfer as `awaitingPath`
until the user chooses a destination. For a private or non-persistent Browser session (Tor, incognito, or a proxied
profile), main also issues a short-lived opaque `session-src://` handle bound to that URL and session; the provider
can fetch through the originating session without exposing its partition identity to the renderer. A board-bound
handle also carries the board's granted network policy; main checks permissions and DNS-pins each request and
redirect hop before connecting. This preserves the page's request session, but does not make later swarm connections
anonymous. This is a download-only path; ordinary scheme routing remains separate in the Browser webContents handoff
and the registered-scheme pipeline.

## Single-instance boards

**Single-instance boards:** A board may opt into `singleInstance: true` in its manifest. For a matching board
target, additional claimed-source opens in the same renderer window reveal the existing board page and enqueue the
new source URL there instead of creating another page. This is per-window routing; boards that do not opt in keep
the ordinary multi-page behavior.

## Board-owned browser sessions

**Board-owned browser sessions:** A board may declare named `permissions.browserSessions` entries with allowed hosts
and a script path contained by its root. The user grants this permission with the board's other permissions;
changing the declaration requires renewed trust. The board opens a session through
`persephone.browserSession.open()`, selecting a named profile, Private, or Tor. Main owns the session window and
browser partition, and closes it when its owning board page or bridge connection ends. The site script uses the
existing main-world site-extension runtime and is injected only on declared hosts. While hidden, main blocks
navigation outside those hosts and sends an attention event; when shown, the window exposes its real address bar and
allows sign-in and provider pop-ups. Site-script methods return their structured-clone results directly to the
board. This path is separate from agent browser automation and its bounded `.app` projection.

The script-facing API is in [scripting.md](scripting/board-requests.md#board-browser-sessions).
