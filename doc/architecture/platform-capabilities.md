# Platform capabilities

The capabilities that Persephone itself defines or provides: the platform `open` ids, `audio@1`, `terminal@1`,
`certificate.view` and `theme.edit`. The registry, router and invocation rules are in [Capabilities](capabilities.md).

## Platform `open` capabilities

A caller can ask for a page or editor without importing an editor module or building a page. The platform `open` ids
are `text.open` and `content.view` (representations `svg`, `html`, `markdown`, `mermaid`, `grid`, `log`).
They create the declared built-in editor page, and page-producing calls return a `pageId`. Bundled boards declare
`image.edit` and `diagram.edit` (Excalidraw), `http.request.open` (REST Client) and `terminal.session` (Terminal); `diagram.edit` may return a
conversion-failed result. Enabled board declarations may own editing handlers too. Bundled declarations are loaded
from the shipped manifests and use manifest grants.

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
timestamps use the same clock. Capture keys include source, quality, device/default, processing mode,
echo-cancellation setting and the computer-audio cancellation request; subscribers close
independently, and the source stops after its final subscriber, when no loopback reference holds it. A per-subscriber 32-chunk queue isolates slow consumers. Saturation closes only that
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
cancellation remains the browser constraint for default speech captures without that request. Absolute physical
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

## Well-known capability: `certificate.view`

<a id="well-known-capability-certificateview"></a>

Persephone defines `certificate.view@1` for a board that renders a Chromium TLS certificate chain.
The browser's site-info popover calls it with `{ title, certificates, source? }`, where `title` is
the active page hostname ("Certificate" for a private source session), `certificates` is a non-empty leaf-first array of canonical base64 DER
strings, and `source.url` is the HTTPS page URL when known. Before selecting a provider, the
renderer validates the object shape, non-empty title and chain, canonical base64 encoding, the DER
sequence tag (`0x30`), optional string `source.url`, and a 256 KiB maximum total decoded chain.
Invalid input is rejected before handler dispatch. If no handler is available, the browser opens a
PEM bundle in the text editor. The board's requested page title is retained for both bundled
content-host boards and ordinary boards; the board manifest name does not replace it. See
[`certificate-view.ts`](../../src/renderer/api/certificate-view.ts) and the browser editor's
[certificate flow](browser/test-powers-and-page-models.md#site-permissions-indicator-and-certificate).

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
See [`theme-edit.ts`](../../src/renderer/api/theme/theme-edit.ts) and keep the
anchor of this section: other pages link to it.
