# Board Service Requests and Browser Sessions

How a script or a board reaches a board module service or opens a browser session.
The service host and providers are in [board-services.md](../board-services.md).

## Board module-service requests

`app.boards.requestService(boardRoot, message)` is the ordinary script and agent request path for a
declared, trusted board service. It is routed through main, starts the service lazily, and returns
the structured response; `app.boards.startService()` and `stopService()` are explicit lifecycle
controls. The board frame's equivalent is `persephone.service.request(message)`, which also uses
the main-owned parent channel.

The renderer `MessagePort` lease is not this request path. It carries high-volume provider traffic,
and a service is not required to implement that port. `persephone.storage` is the
board-side JSON store shared with the service through main; it remains available while the process
is alive, including before the service's `ready` handshake.

For the host-managed service protocol, register at most one request handler and any number of
shutdown callbacks while the service entry is being evaluated, before asynchronous startup work:

```js
persephone.service.onRequest(async (message) => handleRequest(message));
persephone.service.onShutdown(async ({ reason }) => closeResources(reason));
```

The request handler receives the caller's structured-clone message and returns its response. A
missing handler produces `service-handler-not-registered`; rejected handlers preserve a non-empty
`error.code` or use `service-error`, along with a readable message. On the board frame,
`persephone.service.request()` rejects with an `Error` carrying both `.message` and `.code`.
Shutdown callbacks run sequentially in registration order; the host attempts all callbacks and
exits nonzero if any fail. The main process allows two seconds for shutdown. Do not combine these
APIs with raw `process.parentPort` message listeners: a raw listener selects the legacy protocol
and gives the entry ownership of lifecycle and request replies. If entry import fails, the host
logs the error and does not send `ready`.

For page-to-service streaming, the board frame opens a channel and the service registers one
`persephone.service.onChannel((channel, openMessage, info) => ...)` callback. Each endpoint has
`send`, `onMessage`, `onClose`, idempotent `close`, `writable`, and `whenWritable()`. Messages
remain FIFO; each direction allows 256 unacknowledged messages, and service-to-page messages are
limited to 1 MiB after V8 serialization. Board frames cannot measure that serialized size, so
page-to-service traffic uses only the count bound. Channel limits are 16 per board frame and 128
per service. Same-board `info` contains `page: { boardId }`; cross-board calls add optional
`interface` and `caller` properties without changing the callback. Close reasons use
`renderer-reloaded`, `service-exited`, `untrusted`, and `quit`; full windows throw
`channel-backpressure`, oversized service messages throw `payload-too-large`, and non-cloneable values throw `rejected`.
Other close codes are `quit`, `permission-denied`, `service-not-declared` and `channel-closed`.

Cross-board services use normalized manifest fields `serviceInterfaces: [{ id, version, title?, openTypes? }]`
and `uses: [{ id, version }]`. `agent.session`, `speech.transcribe`, `speech.synthesize`, `speech.wake`, and `text.translate` are reserved platform ids, and `terminal` is accepted too. Other provided ids use exactly
`author/name`; `uses` also accepts `audio` and dot-separated ids. Versions are positive safe integers and require exact matches. The consumer's
trusted `uses` set is the specific messaging grant; it does not require its own `service` or
`execute` permission. Each provider must separately be trusted and have its `service` permission.
Every non-empty uses grant is disclosed as Full access because it covers future providers as well
as providers listed now; it does not convey provider permissions. `persephone.services.list(id)`
returns current trusted providers of the granted versions with opaque keys, and `connect(id, { provider, version },
openMessage?)` opens the same channel type. Main rechecks both declarations and grants during
connect. The existing `onChannel` callback receives `info.interface = { id, version }` and
`info.caller = { id, name }`; local caller ids are hashed. Provider refusal uses close code
`connection-refused`. Interface registration is many-to-many and does not use the one-owner content
provider registry.

The `speech.transcribe` v1 interface carries record-then-transcribe audio over one service channel:
the consumer streams mono 16 kHz PCM s16le chunks, ends or cancels the request, and receives one
result or error before the provider closes the channel (a `live: true` request also gets draft and
segment messages first). The provider owns its engine and caller
approval policy; audio privacy and recording limits are described through provider metadata. The
[Speech Transcription guide](../../../assets/guides/agents/speech-transcribe.md) is the normative
message and lifecycle contract. **Speech to Text** is a catalog board in `persephone-boards` that
provides this interface. **Agent Chat** in that board catalog gains a voice button when a provider is
installed, and inserts the transcription into its composer. Both boards require Persephone 5.0.15.
The optional v1 `translate: true` opening field asks for English text from spoken speech; providers
that implement it settle the spoken language before English decoding, while older providers may
ignore it. The provider's advertised `translate` feature is the signal that it handles this mode.

The host also permits `speech.synthesize@1` for streamed sentence audio and `speech.wake@1` for enrollment and detection. Their normative contracts are the [Speech Synthesis guide](../../../assets/guides/agents/speech-synthesize.md) and [Speech Wake guide](../../../assets/guides/agents/speech-wake.md).

The `text.translate` v1 interface describes supported language pairs, detects a source language,
translates bounded batches of text units, and downloads missing language models over the same
service-channel lifecycle. The [Text Translation guide](../../../assets/guides/agents/text-translate.md)
defines the request and response contract. Persephone's text editor and Browser editor are
consumers; the provider engine is supplied by a separately installed and trusted Translate board.

## Board browser sessions

Boards with a `permissions.browserSessions` grant can open a browser session for a declared entry
with `persephone.browserSession.open(id, options?)`. The normalized declaration pins allowed host
names and a site-script path inside the board root; main rechecks the live trust grant and declaration
on each open and method call, and closes a session when its declaration is no longer granted the
same. The board may select a named profile, Private, or Tor. The window starts hidden unless the
board passes `visible: true`. Its site script is re-read from the board folder and injected only on the
declared hosts, using the existing site-extension runtime's `expose()` model. The board invokes
exposed methods with `session.app.method(...args)` or `session.call(method, args?)`.

The site method call crosses the board port to main and executes in the page's JavaScript world.
Its structured-clone result is returned directly to the board, without the size/depth projection
used by board `.app` calls for agent context. The session handle also exposes `state`, `show()`,
`hide()`, `openInBrowserTab()`, `close()`, and `onNavigate()` / `onAttention()` / `onClose()`
subscriptions. Hidden sessions are constrained to declared hosts, including redirects; a blocked
navigation records attention for the board. The first load after the opening URL is not checked. Shown sessions use the real browser address bar and can
navigate to sign-in providers and open pop-ups. Main owns the window and session lifetime; the
session closes with the board page/bridge connection, on board reload, or when the user closes the
shown window. There is no idle timeout.

The board permission's trust disclosure identifies the hosts, the site's own script, and access to
the signed-in page; changes to the declaration require renewed trust. The browser session API was added in bridge 1.69.0.
Boards are agent-authored, so there is no typings file for this API; the board authoring guide
(`assets/guides/agents/boards/browser-sessions.md`) describes the manifest and usage patterns.
