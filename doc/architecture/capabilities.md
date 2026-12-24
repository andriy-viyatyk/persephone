# Capabilities

Capabilities use a main-process registry and router shared by board pages, board services,
Persephone and agents. They name versioned operations, resolve an eligible provider, authorize the
bound provider again when invoked, and route each method according to its kind. The normative
[capability contract](../../assets/guides/agents/capabilities/index.md) defines manifest declarations,
migration and client APIs; this page describes the implementation and lifecycle.

Capabilities are distinct from content links. A link resolves content and an editor through the
content pipeline; a capability resolves a provider and operation. A provider may use the content
pipeline, but `ILinkData.target` does not name a capability.

## Ownership and clients

| Owner | Responsibility |
| --- | --- |
| [`src/main/capability/capability-registry.ts`](../../src/main/capability/capability-registry.ts) | Main-process platform and board provider index, snapshots and revision notifications. |
| [`src/main/capability/capability-client.ts`](../../src/main/capability/capability-client.ts) | Per-owner list/get/invoke front door, request validation, duplicate-id tracking, cancellation and error mapping. |
| [`src/main/capability/capability-router.ts`](../../src/main/capability/capability-router.ts) | Caller visibility, resolution, provider binding, authorization, error mapping and dispatch for `call`, `channel` and `open`. |
| [`src/main/capability/capability-invocation.ts`](../../src/main/capability/capability-invocation.ts) | The guard around one call (`CapabilityInvocation`): its abort controller, deadline, handler slot (`HandlerSlots`), ancestry limit, owner, target and quit watches, re-authorization on a registry change and disposal. |
| [`src/main/board/board-link-window-router.ts`](../../src/main/board/board-link-window-router.ts) | Target-window selection for pinned board link-handler opens, including cross-window page reuse and cold-open reservations; `openWindows` owns focus order and reveal. |
| [`src/main/capability/capability-backend.ts`](../../src/main/capability/capability-backend.ts), [`board-service-backend.ts`](../../src/main/board/board-service-backend.ts) and [`audio-backend.ts`](../../src/main/media/audio-backend.ts) | Router backend contract and adapters for board services and audio. |
| [`src/shared/service-channel.ts`](../../src/shared/service-channel.ts) and [`src/shared/service-channel-node.ts`](../../src/shared/service-channel-node.ts) | The shared windowed-ack channel used by the board shim and typed module-service host. |
| [`src/shared/capability-contract.ts`](../../src/shared/capability-contract.ts) and [`capability-limits.ts`](../../src/shared/capability-limits.ts) | Declaration normalization, legacy projection, shared method types and limits. |
| [`src/shared/capability-client.ts`](../../src/shared/capability-client.ts) | Builds named-method proxies for clients. |
| [`src/shared/platform-capabilities.ts`](../../src/shared/platform-capabilities.ts) | Metadata for platform providers backed by editor handlers. |
| [`src/renderer/api/capabilities/CapabilitiesClient.ts`](../../src/renderer/api/capabilities/CapabilitiesClient.ts) | `app.capabilities` client and legacy script result projection; invocation itself resolves and runs through main. |
| [`src/renderer/api/capabilities/open-dispatch-server.ts`](../../src/renderer/api/capabilities/open-dispatch-server.ts), [`builtin-open-handlers.ts`](../../src/renderer/api/capabilities/builtin-open-handlers.ts) and [`platform-payload-validators.ts`](../../src/renderer/api/capabilities/platform-payload-validators.ts) | Typed-RPC open handler, lazily built editor handlers and platform payload validation. |
| [`src/renderer/api/capabilities/BoardCapabilityDispatcher.ts`](../../src/renderer/api/capabilities/BoardCapabilityDispatcher.ts) | Renderer-owned board frame registration, intent reservations and FIFO dispatch. |
| [`src/renderer/api/capabilities/capability-index.ts`](../../src/renderer/api/capabilities/capability-index.ts) | Renderer mirror of the main capability index. |
| [`src/renderer/api/capability-error.ts`](../../src/renderer/api/capability-error.ts) | Renderer capability error normalization and user-facing error type. |
| [`src/renderer/scripting/ai-vision/namespaces/capabilities.ts`](../../src/renderer/scripting/ai-vision/namespaces/capabilities.ts) | Agent discovery tree and named method calls. |
| [`src/ipc/renderer-rpc.ts`](../../src/ipc/renderer-rpc.ts), [`src/main/ipc/renderer-rpc.ts`](../../src/main/ipc/renderer-rpc.ts) and [`src/renderer/api/renderer-rpc.ts`](../../src/renderer/api/renderer-rpc.ts) | Typed main-to-renderer RPC, including capability-open cancellation and caller-owned no-timeout requests. |
| [`src/ipc/capability-bus-channels.ts`](../../src/ipc/capability-bus-channels.ts) | Shared capability request, outcome and intent types used at IPC and board-frame boundaries. |
| [`src/main/media/audio-service.ts`](../../src/main/media/audio-service.ts) and [`src/renderer/audio/audio-window.ts`](../../src/renderer/audio/audio-window.ts) | Main-owned `audio@1` channel lifecycle and the isolated hidden renderer that owns shared capture/playback resources. |
| [`src/main/board-host/BoardOwnerLifetime.ts`](../../src/main/board-host/BoardOwnerLifetime.ts), [`src/main/capability-resume/PageChannelOwners.ts`](../../src/main/capability-resume/PageChannelOwners.ts) and [`src/main/capability-resume/resumable-open.ts`](../../src/main/capability-resume/resumable-open.ts) | Page owner lifetime across frame disposal and page moves; opaque per-provider resume keys and owner-release notifications, and the one resumable-open / detach / owner-release rule. |
| [`src/main/terminal/terminal-service.ts`](../../src/main/terminal/terminal-service.ts) and [`src/terminal-host/session-registry.ts`](../../src/terminal-host/session-registry.ts) | Platform terminal channel/session lifecycle, page-owned session lookup, attach and owner release. The terminal host pauses a pty through [`PtyFlow`](../../src/terminal-host/pty-flow.ts) only (reasons `consumer`, `channel`, `attach`, `mirror`), never after the process ended. Output never ends a session. |
| [`src/main/ipc/main-channel-table.ts`](../../src/main/ipc/main-channel-table.ts) | The live channel records of one main-owned backend (audio, terminal): per-caller and per-service quota reservations, one finish with close listeners, the owner-gone watch, and the re-authorization loop on registry changes. A table without a quota (audio `muteApp` channels) is a second instance. The "caller declared this use" check is `assertCallerUses` in `capability-router.ts`. |
| [`src/main/media/media-grants.ts`](../../src/main/media/media-grants.ts) and [`src/main/media/one-shot-frame-grant.ts`](../../src/main/media/one-shot-frame-grant.ts) | Per-kind one-shot grants for recording, Voice Typing, Transcript, and hidden audio-window capture, with optional frame and target binding. |

Board pages and board services use the bridge `persephone.capabilities` client. They resolve a
provider through `getCapability(id, options?)`, then call named methods on its proxy. Board pages
can also use the legacy discovery and invoke wrappers described below. Persephone scripts use
`app.capabilities.get()` and its named methods for the unified API. The MCP `call` tool exposes
agent-visible methods through this path tree:

```text
capabilities
└── ["<capability-id>"]
    ├── .<method>(...args)
    ├── .providers
    │   └── ["<provider-name>"]   # Pin one eligible provider for this invocation
    └── .$help                   # Methods, signatures, timeout and providers
```

The root `capabilities.$help` lists agent-visible ids. Each id node lists its selected provider,
agent-enabled methods and eligible providers. A channel is discovery-only for agents; it is not
invocable through the agent tree. Agent calls may pin a provider without changing the user's
provider preference.

## Platform `open` capabilities

A caller can ask for a page or editor without importing an editor module or building a page. The platform `open` ids
are `text.open` and `content.view` (representations `svg`, `html`, `markdown`, `mermaid`, `grid`, `log`).
They create the declared built-in editor page, and page-producing calls return a `pageId`. Bundled boards declare
`image.edit` and `diagram.edit` (Excalidraw) and `http.request.open` (REST Client); `diagram.edit` may return a
conversion-failed result. Enabled board declarations may own editing handlers too. Bundled declarations are loaded
from the shipped manifests and use manifest grants.

## Snapshot eligibility, trust and resolution

[`src/main/board/board-trust-service.ts`](../../src/main/board/board-trust-service.ts) builds authoritative
board snapshots from trusted roots and enabled bundled boards. A trusted board contributes
declarations only while its grant and bridge compatibility remain valid; a disabled bundled board
is absent. Bundled-board grants and `uses` come from the shipped manifest, while installed-board
grants and `uses` come from persisted trust approval. The registry merges normalized declarations
with platform metadata and publishes a changed snapshot to renderers. Invalid declarations are
reported independently, leaving other valid declarations usable.

New declarations describe named methods of kind `call`, `channel` or `open`. A legacy declaration
without `methods` is normalized to an `open(payload)` method for compatibility. `call` and
`channel` require a declared service entry and service permission; `open` is handled by a board page.
Method descriptions help discovery and do not validate runtime payloads. The handler remains
responsible for payload validation.

Discovery is caller-scoped. A board page or service sees providers allowed by that board's
`uses` entries; a service caller must also be eligible to start its declared service. Agents see
only methods marked `agent: true`. Resolution matches the requested id and major version (default
1), then optional MIME and representation filters. An explicit provider option pins a visible
provider. Otherwise a saved provider preference is used when it remains eligible, then candidates
sort by descending priority with platform winning an equal-priority tie. The legacy
`app.capabilities.invoke()` and board `persephone.capabilities.invoke()` wrappers may omit a major
version; in that case they resolve any eligible major version using the same preference and
ordering rules.

`getCapability()` returns a proxy bound to the selected provider key. The key is looked up again
in the current registry when a request arrives; main rechecks that the provider still exists, the
caller still has the matching `uses` grant and service eligibility, and the requested method is
still present. Agent method visibility is also rechecked. Registry changes revoke active work if
this authorization no longer holds. A stale, changed or revoked binding cannot continue calling an
old provider.

The `ctx.caller.id` value passed to board service handlers is descriptive caller metadata, not an
authorization identity. For ordinary boards it is derived from manifest `author/name`, which is
chosen by the board author and may be shared by multiple trusted boards. Providers must not
authorize a caller by this id alone; use the authenticated capability grants and any provider-owned
approval policy.

## One invocation pipeline

Every invocation enters main through a `CapabilityClient` owned by its caller: a window client is
shared by platform IPC and board-host service-channel requests, a board page has a client bound to
its frame, and each board service has its own client. The client validates request shape and ids,
rejects duplicate active ids per owner, tracks cancellation and owner lifetime, and maps failures
to the shared capability error codes. It then binds the requested provider through
`CapabilityRouter`; the router rechecks current registration and authorization and dispatches to a
backend or renderer open handler. Every dispatch runs inside one `CapabilityInvocation`, which holds
the call's limits, cycle check, deadline, watches and re-authorization.

```text
renderer / board / service caller
  -> CapabilityClient
  -> CapabilityRouter
  -> CapabilityBackend (board-service | audio)
                         or typed renderer RPC (open)
```

The router has no audio or service-supervisor special cases. `BoardServiceBackend` adapts service
calls/channels, while `AudioBackend` adapts the audio service. For `open`, main sends a typed
`capabilityOpen` RPC to the renderer selected for the caller. The renderer's
`open-dispatch-server.ts` validates platform payloads and dispatches to a built-in editor handler
or `BoardCapabilityDispatcher`. The RPC propagates cancellation to the renderer; its request has no
second timeout because the router owns the deadline (`RENDERER_REQUEST_NO_TIMEOUT`). The renderer
RPC has its own cancel channel.

### Board link handlers

A board may declare `linkHandlers` to bind one or more URL schemes to one of its own capabilities
with an `open` method. `commitBoardLinkHandlers` (`api/boards/board-link-handler-registry.ts`) registers accepted claims after
content-provider schemes, so a provider claim wins and the first accepted handler claim owns a
scheme. Reserved or already-owned claims are reported as registration issues. When a link resolves,
the shared pipeline records a capability action pinned to the claiming board and passes the URL and
informational source in the intent payload; it does not add another action protocol or capability.

For these pinned link opens, `BoardLinkWindowRouter` checks the main-frame board registrations in
live windows. It keeps the caller's window when it already has the board page; otherwise it chooses
the most recently focused window with that board page and reveals it. If no page is open, the caller's
window receives the open. Concurrent cold opens for one board share a temporary target reservation.
The router only selects a destination: capability resolution and authorization still bind the call to
the claiming board, and intent delivery continues through the existing `capabilityOpen` RPC. This
internal routing option is not part of the public `CapabilityInvokeOptions` scripting type.

## Where one call goes

A board page calls a method that another board's service answers. Files are under `src/`.

| # | File | Symbol | Does |
|---|---|---|---|
| 1 | `board-shim/capability-api.ts` | `getCapability` | asks for the provider, builds the request |
| 2 | `shared/capability-client.ts` | `createCapabilityProxy` | method proxy |
| 3 | `board-shim/main-port-channel.ts` | `rpc` | request id, port post |
| 4 | `ipc/board-bridge/port-protocol.ts` | `BoardPortMethods` (`capabilityInvoke`) | the contract |
| 5 | `main/board-host/BoardBridgeConnection.ts` | port listener, `capabilities` | the frame's `CapabilityClient` and identity |
| 6 | `main/board-host/rpc/dispatch.ts`, `table.ts`, `capabilities.ts` | `handleBoardMessage`, `capabilityHandlers` | live-frame gate and handler |
| 7 | `main/capability/capability-client.ts` | `CapabilityClient.invoke` | validation, duplicate ids, cancel, bind |
| 8 | `main/capability/capability-router.ts` | `invoke`, `invokeCall` | authorization, JSON check |
| 9 | `main/capability/capability-invocation.ts` | `CapabilityInvocation` | deadline, handler slot, cycle, watches, re-authorization |
| 10 | `main/capability/capability-registry.ts` | `capabilityRegistry` | registrations and board lookup |
| 11 | `main/capability/capability-backend-registry.ts` | `getBackend` | backend by kind |
| 12 | `main/board/board-service-backend.ts` | `BoardServiceBackend.call` | wire context and message |
| 13 | `main/module-service/module-service-supervisor.ts` | `callCapability` | service record |
| 14 | `main/module-service/capability-client-adapter.ts` | `ServiceCapabilityClientAdapter` (`call`, `handleResult`) | starts the service, matches the reply |
| 15 | `main/module-service/process.ts` | `ModuleServiceProcess` | posts to and receives from the process |
| 16 | `module-service-host/index.ts` | parent message switch | routes to the host |
| 17 | `module-service-host/capabilities.ts` | `createCapabilityHost`, `runCall` | runs the handler |

`main/board/board-bridge.ts` wires 5 and 6 when the port is made. Types: `shared/capability-contract.ts`,
`ipc/capability-bus-channels.ts`, `ipc/module-service-channels.ts`, `main/capability/capability-backend.ts`. Other callers
enter at step 7: a window through `ipc/main/capability-handlers.ts` (`capabilityClientForWindow`), a service
through `capability-client-adapter.ts` (`handleClient`).

**A `channel` method adds:** `main/ipc/channel-delivery.ts`, `main/module-service/channel-broker.ts`,
`ipc/renderer/api.ts` (`onBoardServiceChannel`), `renderer/editors/board/frame/BoardFrameSession.ts` (forwards the
port), `board-shim/service-api.ts` (`waitForServiceChannel`), `board-shim/service-port-inbox.ts`,
`shared/service-channel.ts`, and `main/capability-resume/` when the method is resumable.

**An `open` method replaces steps 11-17 with:** `ipc/renderer-rpc.ts`, `main/ipc/renderer-rpc.ts`,
`renderer/api/renderer-rpc.ts`, `renderer/api/capabilities/open-dispatch-server.ts`, then either
`builtin-open-handlers.ts` with `platform-payload-validators.ts`, or `BoardCapabilityDispatcher.ts`,
`board-capability-frame-adapter.ts`, `editors/board/frame/board-frame-composition.ts`, `BoardFrameEndpoint.ts` and
the shim's `capabilities.intent` handler. `main/board/board-link-window-router.ts` picks the window for link handlers.

## Method routing

The main router sends each method kind to its owner:

| Method kind | Route | Result |
| --- | --- | --- |
| `call` | Main authorizes and sends a JSON request to the provider's board service through the module-service supervisor, or dispatches platform-owned audio device enumeration to the audio window. | JSON result from the provider. |
| `channel` | Main opens a provider service channel or dispatches the platform-owned `audio@1` channel to its hidden audio window, then returns a bounded message channel to the caller. | Channel with ordered messages, acknowledgement-based backpressure and close reasons. |
| `open` | Main authorizes and sends a typed RPC to the selected renderer, which runs a platform handler or uses `BoardCapabilityDispatcher` to send a transient intent to the board page. | JSON result, optionally paired with the opened page id for agent calls. |

Calls and channel setup inherit caller identity, cancellation, deadlines and request ancestry. A
board service may call another provider only when its own `uses` grant permits that id/version.
Service-to-service calls propagate the handler chain for cycle detection. A page intent does not
propagate its parent chain back to main for later calls made by that page, so cycle detection does
not currently span that page-intent hop; this remains deferred unless a real cycle is observed.
Channel methods use the service protocol's `type` field and retain the v1 streaming lifecycle. The
capability channel limits each message to 1 MiB and allows 256 messages in flight; service and
channel counts are bounded as specified in
[`src/shared/capability-limits.ts`](../../src/shared/capability-limits.ts).

Channel methods may opt into page resumption with `resumable: true`. This flag is valid only for
`kind: "channel"`; it makes the capability resume-aware without changing the channel transport.
For a board-page caller, main derives an opaque owner key scoped to the page, caller board and
provider registration and passes it to the provider. When the frame disappears without an
explicit close, a resumable channel detaches and the provider can keep its session. A board page's
call belongs to its board connection, which ends when the frame closes or the window's document is
replaced (reload), so the router watches no window for it. Providers
receive owner release when the page closes (or a move loses it), and should release all sessions for
that owner. Explicit channel close still closes that session. Channels without the flag and calls
from callers without a board-page owner retain their existing teardown behavior. The shared
`BoardOwnerLifetime` (whose release runs the owner's `BoardOwnerScope`) coordinates releases with the page-move hand-off so source-window teardown
does not release a page that the target has restored.

## Add a main-owned provider

`terminal@1` (the smaller one) and `audio@1` are main-owned. `certificate.view` is not: a board provides it.
"Silent" means that no compile or lint error appears when the step is forgotten.

| # | Step | If forgotten |
|---|---|---|
| 1 | `shared/capability-constants.ts`: the platform id | compile error where it is used |
| 2 | `shared/platform-capabilities.ts`: methods table, `PLATFORM_BACKEND_CAPABILITIES` row, `CapabilityBackendKind` | **silent** without the row: every call gets `no-handler` |
| 3 | `shared/capability-contract.ts`: a one-word id is already refused by the id pattern (`terminal` is the exception); add the legacy check in `validateLegacyCapabilityDeclaration`. `capability-registry.ts` drops board rows for a backend-owned id (`isBoardDeclarable` exempts `terminal`) | **silent** |
| 4 | `shared/board/board-service-declarations.ts`: whether a board may name the id in `uses` or provide it | **silent**: the manifest entry is rejected as invalid at run time |
| 5 | `main/<name>-service.ts`: own registration check and `assertCallerUses`, `call`, channel open (`MainChannelTable`, `deliverConsumerPort`, `capability-resume/resumable-open.ts`) | **silent**: a missing check is not reported |
| 6 | `main/<name>-backend.ts`: implements `CapabilityBackend` | compile error where it is registered |
| 7 | `main/capability/capability-backend-registry.ts`: dependency and `registerBackend` | **silent** without `registerBackend`: a call gets `no-handler`, a channel `rejected` |
| 8 | `main/app/main-services.ts`: service row (start, dispose) and the backend in the "capability routing" row | the backend is a compile error if the dependency field exists; the service row is **silent** |
| 9 | `renderer/api/boards/board-permission-copy.ts`: trust dialog text | **silent** |
| 10 | `board-shim/capability-api.ts`: client adapter, when the proxy result differs from the channel | **silent** |
| 11 | A hidden window or a utility host (`audio.html` input, `terminal-host` entry): build entry in `scripts/dev.mjs` and `scripts/build-prod.mjs`, resource and file exclusion in `electron-builder.yml` | **silent** until the packaged app |
| 12 | The contract page under `assets/guides/` | **silent** |

The registration itself needs no edit in `capability-registry.ts`: it is built from
`PLATFORM_BACKEND_CAPABILITIES`.

## Platform-owned `audio@1` methods

Microphone capture accepts `processing: "raw"`. Raw and default requests use
separate source keys; direct browser capture remains outside the audio service. Managed default
capture uses the DTLN cleaning worker when enabled in settings. A default processed capture may
also request shared loopback cancellation: while that reference is requested, capture runs DTLN
noise cleaning even if the cleaning setting is off, and Chromium echo cancellation stays disabled.
If the reference is unavailable, DTLN continues with a zero reference and reports the reference
status separately from cleaning status. Raw capture bypasses both stages.

`audio` is a reserved platform registration with a `muteApp()` lease method, a `devices()` call,
and `capture` and `play` channel methods. `muteApp()` opens a caller-owned channel whose lease mutes managed
application playback while it remains open; each caller's lease is independent, and it is released
when the caller channel closes. The main-process `GlobalMuteService` composes these leases with
each webContents' local mute state and applies the effective state across registered windows,
browser guests and popups. The active header indicator can release every lease across all windows.
This does not stop audio capture or mute playback in the separate audio-service window. Unlike a
board capability channel, the audio provider is not a utility-process service: `CapabilityRouter`
authorizes the caller and delegates to the main-owned `AudioService`. Main lazily creates one
hidden, local-only `BrowserWindow`; it rejects navigation, popups and webviews, validates every
control message against that exact window and main frame, and destroys the window after the final
channel closes and pending device calls finish. Correlated device replies are accepted only from the
current window's main frame and generation; cancellation, deadlines, revocation and window failure
end pending calls. Audio ports are transferred directly between the caller and this window. Main
retains lifecycle and authorization state, but does not relay PCM.

The hidden window owns shared microphone/computer source streams, capture worklets, the speech-mode
computer-only `ComputerAudioGate`, and scheduled playback. Speech capture uses the window's shared
context; full-quality capture lazily creates one 48 kHz context shared by its sources so their sample
timestamps use the same clock. Capture keys include source, quality, device/default, processing mode
and echo-cancellation setting; subscribers close independently, and the source stops after its final
subscriber. A per-subscriber 32-chunk queue isolates slow consumers. Saturation closes only that
subscriber with `channel-backpressure`. The underlying channel still enforces 256 unacknowledged
messages and 1 MiB per message. Playback permits at most five queued seconds and stops with
`channel-backpressure` on overflow.

Speech capture (the default) emits 16 kHz mono signed 16-bit PCM in 200 ms frames. It retains
microphone cleaning and the computer-audio gate. Full-quality capture emits unfiltered 48 kHz stereo
interleaved signed 16-bit PCM in 200 ms frames, with `channels: 2` and `sampleRate: 48000` on each
chunk; a mono microphone is copied to both channels. It disables Chromium's noise suppression, gain
control and echo cancellation and does not apply Persephone cleaning or silence gating. Full-quality
requests accept only `source`, `quality` and, for microphone capture, `deviceId`; combining them with
speech processing options is rejected. The capture worklet advances timestamps from frame positions;
short initial render gaps become silence, while longer dropped-audio gaps remain visible in timestamps.
Each hidden-window creation gets a new process-local integer epoch; times can be compared only within
an epoch. Speech computer capture applies RMS open/close thresholds 0.01/0.006 with 400 ms pre-roll
and 500 ms tail, suppressing delivery in gated silence while preserving source timestamps across gaps.
Full-quality computer capture delivers silence continuously.

Board pages and services need trusted status and exact `audio@1` `uses`. Capture additionally needs
the source grant: `microphone` for device listing and microphone capture or explicit `computerAudio`
for system loopback where `audio.computerCapture` is available. A service
must also have its service permission. Playback requires `uses` only. Platform callers need no board
grant, while agents can discover the channel declarations but cannot invoke channels or the hidden device call. Authorization
is repeated while active; revocation closes the stream. The audio window receives independent,
one-use, expiry- and frame-bound microphone and loopback permission grants from main. It never
reuses or weakens the existing Transcript loopback grant.

Device enumeration runs in the capture origin without opening a stream. The audio window serializes
the request with stream requests, arms a temporary one-use microphone grant in main so Chromium can
expose device IDs and labels, then clears that grant in `finally`. Chromium may still return an empty
or limited list and empty labels; IDs can change and should be refreshed on demand.

The normative payloads, timestamp and gate contract, permissions, caller shapes and resource limits
are in the [audio capability guide](../../assets/guides/agents/audio.md). The requested loopback
reference is timestamp-aligned with microphone audio before DTLN processing; Chromium echo
cancellation remains the browser constraint for captures without that request. Absolute physical
timing has not been measured.

## Provider-neutral `terminal@1` capability

`terminal@1` is a provider-neutral local or remote pseudo-terminal contract. Persephone registers the local provider
as `persephone`; board services may also provide `terminal@1` and must implement the same methods, messages,
backpressure behavior and lifecycle. A consumer declares a matching `uses` grant, which the trust dialog classifies
as Full access. `persephone.capabilities.providers("terminal")` lists visible platform and board providers, so a
board provider can appear beside the platform registration. The platform `open` method is a channel, not an
`open`-kind page dispatch; `shells()` is a call. `sessions()` lists the calling board page's retained sessions and
`attach()` opens a resumable channel for one of them. `open` and `attach` are resumable channel methods; `sessions()`
is a call. A page reload or cross-window move detaches the channel while keeping the session and terminal screen, then
the same page can attach again. Explicit channel close still ends the session; page close releases every session
owned by that page. `connections()` is an optional call only for connection-based
providers; its stable opaque IDs and credential-free labels identify saved connections. The local provider does not
declare it and rejects `connection` in `open`. Page-owned `opened` responses include `sessionId`; attach responses
also set `resumed: true` and send a serialized terminal screen before live output. The
replayed screen should end with the last OSC 133 marker that the provider saw, so the consumer knows whether the shell is
at a prompt. `opened.dialect` is optional and reports `posix`, `powershell`, or
`cmd` when known. Consumers can pause and resume PTY reads; providers combine that state with channel writability
before resuming. Unknown messages terminate with `invalid-message`. A remote bash provider can set
`PERSEPHONE_SHELL_LOGIN=1` to use login profiles; local Linux sessions retain `.bashrc` behavior. Agents cannot
invoke terminal methods directly; they receive terminal access later through the Terminal board. The
provider-neutral channel contract, validation rules, shell integration markers and process cleanup limits are defined in the
[services and capabilities guide](../../assets/guides/boards/services-and-capabilities.md#terminal-channel).
The platform adapter delegates to `TerminalService`, which authorizes only the platform registration, owns channel
lifetime and a dedicated utility host; the host owns PTYs and sends the provider port directly without relaying
terminal output through main.

For `open`, main binds the selected registration and sends the request to the renderer selected for
the caller through the typed renderer RPC. The renderer validates platform-owned payloads where
required and either invokes a lazily constructed built-in editor handler or passes a transient
`IntentEnvelope` to [`BoardCapabilityDispatcher`](../../src/renderer/api/capabilities/BoardCapabilityDispatcher.ts).
The dispatcher opens a board in the caller's window or reuses a page for the same board root. A
declaration with `alwaysOpensNewPage` always creates a fresh page. Which page shows the board is looked up for each
request; requests wait by board root only while a page for it is opening. Each page has a FIFO queue; only the head is
sent, to a ready frame of the same board root, or in that frame's init message. The frame handles one intent at a time,
and every request ends in one method. When the tab stops showing the board, the running request ends with
`handler-closed` and the waiting ones are placed again (another tab of the board or a new one). A closed or emptied tab
rejects all of them. A request is never routed to a handler page in a different window.

The intent lifecycle, including `requestId`, `resolve(value, { discardPage? })`, `reject(reason)`,
frame validation and cancellation, is routed by the board frame composition and
[`BoardHostRouter`](../../src/renderer/editors/board/frame/board-host-router.ts), with the board
intent adapter in
[`board-capability-frame-adapter.ts`](../../src/renderer/api/capabilities/board-capability-frame-adapter.ts)
and the public frame API in [`board-shim.ts`](../../src/board-shim.ts). A page opened for the first
request receives its intent in the initial board-port message; a reused page receives the intent over the host-frame
message channel. `discardPage` is separate from the opaque result and discards only a page created
for that request, unless other requests wait for that page. A late or duplicate settlement cannot settle a later request.

```text
board / app / agent caller
  -> owner CapabilityClient -> CapabilityRouter
                              -> CapabilityBackend (call / channel)
                              -> typed renderer RPC (open -> platform handler or board intent)
```

## Deadlines, cancellation, limits and errors

Methods default to a 10,000 ms deadline; declarations may set a longer timeout up to 600,000 ms.
Nested work is bounded by the parent's remaining deadline. Agent calls add a five-second bridge
allowance to let the call result reach the agent surface. Cancellation propagates from the caller,
its page/window or service owner; timeouts and teardown settle the caller and send best-effort
cancellation to active work. Open intents are cancelled on caller closure, provider revocation,
handler page/frame failure or renderer shutdown. Board intent cancellation cannot forcibly stop
arbitrary handler JavaScript, so the shim ignores late settlement after cancellation.

The shared limits include 32 declarations per board, 32 methods per declaration, 16 arguments per
method, 512 characters for summaries/descriptions, an 8 MiB JSON argument/result limit for
service calls, a maximum invocation depth of 8, and 32 outstanding calls per handler. Channel
message and concurrency limits are listed in `capability-limits.ts`. These limits are enforced at
the relevant normalization, routing and transport boundaries; schema-like text in a declaration
is descriptive metadata.

Capability failures use the closed `CapabilityErrorCode` union in
`capability-contract.ts`: `no-handler`, `untrusted`, `handler-closed`, `crashed`, `cancelled`,
`timeout`, `cycle`, `payload-too-large`, `busy`, `rejected`, `permission-denied`,
`channel-backpressure` and `channel-closed`. Platform payload validation may also reject with a
specific validation message before provider dispatch.

The agent capability tree throws coded errors (`codedError` from `src/shared/coded-error.ts`).
The `ai-vision` resolver (1.4.0+) keeps a thrown error's string `code` in its envelope, and
`toCallResult` in `src/main/mcp/tools/call-tools.ts` renders it as `Error [<code>]: <message>` for
every namespace; the capability tree adds nothing of its own to the message.

## Legacy wrappers and transport

Legacy APIs remain compatibility projections, not the unified provider API:

- Board `persephone.capabilities.list()` and `invoke()` retain the legacy discovery and result
  shapes. Invocation still crosses the main pipeline and is trust-gated; it does not acquire the new
  `getCapability()` caller-`uses` authorization semantics. `list()` now reads the main unified
  index and filters providers according to the board caller's grant.
- Script `app.capabilities.list()` and `handlers(id)` remain synchronous legacy projections of
  the main index. `app.capabilities.invoke()` keeps the legacy call signature, resolves through
  main, and projects a board
  outcome: a handler result without a page is returned raw; with a page id it adds `pageId` to an
  object result or returns `{ pageId }` for primitive, array or absent results. The board client
  preserves its legacy top-level `{ pageId, result }` outcome shape.
  When no major version is pinned, this wrapper honors the eligible `capabilities.preferredProviders`
  setting and may select any major version.
- Legacy `persephone.services.list()` and `connect()` continue to expose their v1 service
  interfaces and streaming channels. Their discovery and wire protocol are not replaced by named
  capability methods; they continue to be governed by service trust and the v1 service contract.

The renderer owns no capability deadlines, payload limits, outstanding-call counters or cycle
checks. `capability-bus-channels.ts` remains a shared type module for capability requests, outcomes
and board intents; it is not a second invocation pipeline. Legacy wrappers are projections over the
main-owned registry and router. Do not use their result projection as the contract for
`getCapability()` proxies or agent calls.

## Well-known capability: `certificate.view`

<a id="well-known-capability-certificateview"></a>

Persephone defines `certificate.view@1` for a board that renders a Chromium TLS certificate chain.
The browser's site-info popover calls it with `{ title, certificates, source? }`, where `title` is
the active page hostname, `certificates` is a non-empty leaf-first array of canonical base64 DER
strings, and `source.url` is the HTTPS page URL when known. Before selecting a provider, the
renderer validates the object shape, non-empty title and chain, canonical base64 encoding, the DER
sequence tag (`0x30`), optional string `source.url`, and a 256 KiB maximum total decoded chain.
Invalid input is rejected before handler dispatch. If no handler is available, the browser opens a
PEM bundle in the text editor. The board's requested page title is retained for both bundled
content-host boards and ordinary boards; the board manifest name does not replace it. See
[`certificate-view.ts`](../../src/renderer/api/certificate-view.ts) and the browser editor's
[certificate flow](browser-editor.md).

## Well-known capability: `theme.edit`

<a id="well-known-capability-themeedit"></a>

Persephone defines `theme.edit@1` for Settings to hand a theme to an installed Theme Editor board.
Its payload is `{ mode: "edit", themeId }` or `{ mode: "new" }`. The platform validates the
object and mode before resolving a provider: `edit` requires a non-empty `themeId`; `new` rejects
any `themeId` property. Manifest `payloadSchema` remains descriptive, so this validation is part
of Persephone's public contract. Callers can pin version 1 and allow extra time for a cold board
startup:

```ts
await app.capabilities.invoke("theme.edit", { mode: "edit", themeId }, {
    version: 1,
    deadlineMs: 30_000,
});
await app.capabilities.invoke("theme.edit", { mode: "new" }, { version: 1, deadlineMs: 30_000 });
```

Settings applies and persists the selected theme before an edit request; a new request leaves the
active theme unchanged. If no handler exists, Settings opens Tools & Editors on Search boards and
shows installation guidance. A timeout reports “Theme editor did not respond”; it is not treated
as provider absence. Other capability failures retain their actual message. The `themes: true`
board permission is independently required only for a board using `persephone.themes.*`; it does
not gate platform-to-board `theme.edit` dispatch. The Theme Editor receives fresh and reused
requests through `persephone.intent.onRequest()`. It should validate id, version and payload, then
resolve a valid request promptly before loading source or opening a dialog. With no
`alwaysOpensNewPage` declaration, an existing page for the winning board is focused and reused.
See [`theme-edit.ts`](../../src/renderer/api/theme/theme-edit.ts) and preserve the
`well-known-capability-themeedit` anchor for links to this section.
