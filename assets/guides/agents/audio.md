---
title: "Audio capability"
audience: agent
summary: "Normative contract for shared microphone and computer audio capture and PCM playback."
---

# Audio capability

`audio@1` is a Persephone platform capability for board pages and board services. It provides
shared live capture and playback over capability channels. It does not recognize speech, detect
wake words, transcribe, or record to disk. Board code owns downstream processing and must apply
its own caller approval policy.

The capability is reserved: boards cannot register an `audio` provider. A consumer manifest must
declare `uses: [{ "id": "audio", "version": 1 }]`, set `minBridgeVersion: "1.52.0"` when using `muteApp` (or `1.51.0` for the other methods), and set
`minAppVersion: "5.0.18"` or later. Boards using `cancelComputerAudio` require `minBridgeVersion: "1.54.0"` and `minAppVersion: "5.0.19"` or later. Full-quality capture requires `minBridgeVersion: "1.78.0"` and `minAppVersion: "5.0.26"`. A board service also needs `permissions.service: true`. See
[Capabilities](capabilities/index.md) for the bridge and channel contract.

## Methods

The platform provider is `persephone`, version 1:

| Method | `open` argument | Use |
|---|---|---|
| `muteApp()` | none | Acquire a global playback mute lease. |
| `devices()` | none | List microphone inputs; a call with a 10-second timeout, hidden from agents. |
| `capture` | `{ source: "microphone" | "computer"; quality?: "speech" | "full"; deviceId?: string; echoCancel?: boolean; processing?: "default" | "raw"; cancelComputerAudio?: boolean }` | Receive shared PCM capture chunks. |
| `play` | `{ sampleRate: number }` | Send mono float32 PCM for playback. |

Both channels have a 15-second establishment timeout. The declaration has `agent: true` so MCP
help can explain the methods; agent callers cannot invoke channel methods. There is no agent-callable
audio method. Page and service code use the standard `getCapability` API:

```js
const audio = await persephone.getCapability("audio", { version: 1 });
if (!audio) throw new Error("audio@1 is unavailable");

const devices = await audio.devices();
const capture = await audio.capture({ source: "microphone", echoCancel: true });
capture.onMessage(message => {
  if (message.type === "chunk") consumePcm(message);
});
// Closing this channel releases only this consumer's subscription.
capture.close();
```

`devices()` returns an array of `{ deviceId: string, label: string, isDefault: boolean }` for
browser-reported audio inputs. `isDefault` identifies the browser's `default` entry. The list can
be empty or limited, and labels can be empty, especially before an authorized microphone capture.
Listing does not open a stream or grant capture. IDs come from the audio window's origin and can be
passed to `capture`; IDs from a board page's own enumeration may not work. Device changes and
Chromium's ID lifetime and privacy behavior can invalidate them, so refresh on demand and use the
default input when labels or IDs are unavailable.

`capture` accepts `source`, optional `quality`, `deviceId`, `echoCancel`, `processing`, and `cancelComputerAudio`. `source` is
required. `deviceId` must be a nonempty device id and applies only to microphone capture. If omitted,
the browser's current default input is used. `echoCancel` must be boolean when supplied; it defaults
to `true` for microphone capture. `processing: "raw"` requests capture without Chromium noise
suppression, automatic gain control, or echo cancellation; hardware or OS processing may remain.
It cannot be combined with `echoCancel: true`. The default processing mode is `"default"`.
Boards using `processing` must declare `minBridgeVersion: "1.53.0"`. Computer capture rejects
these microphone options and is
available on Windows and Linux. Other systems reject with `no-handler` and report the platform
feature's availability reason.

`cancelComputerAudio: true` requests DTLN loopback cancellation on Windows. It defaults to false;
Linux cancellation is unavailable because its echo tuning has not been verified; other unavailable
platforms return their feature reason with `no-handler`. The option is rejected on computer capture and with
raw processing, including when explicitly false. `echoCancel` controls Chromium's echo
cancellation; a loopback request disables Chromium AEC even when `echoCancel` is true. If the
reference fails, DTLN continues with a zero reference and Settings reports the failure. DTLN noise
removal, the attenuation limit and enabled device notch run for a loopback request even when
`microphone.clean` is off. A failed model falls back to unfiltered microphone audio.

Default microphone capture follows the user's Microphone Audio settings. The local model runs in
a worker, with an optional device-specific resonance cut. A board's own `getUserMedia` stream is
outside this service and is not cleaned by Persephone. Raw mode requests that Chromium disable
its processing; hardware and operating-system processing may still apply.

`quality` defaults to `"speech"`, which preserves the 16 kHz mono format and processing described above. `quality: "full"` captures
48 kHz stereo signed 16-bit little-endian PCM with Chromium echo cancellation, noise suppression and automatic gain control disabled.
Persephone microphone cleaning and the computer-audio silence gate are not applied. A mono input is copied to both output channels.
Full quality accepts only `source`, `quality` and (for microphone capture) `deviceId`; it cannot be combined with
`echoCancel`, `processing` or `cancelComputerAudio`. Computer capture uses the same `computerAudio` permission as speech capture.

`play` accepts only an integer `sampleRate` from 8,000 through 192,000 Hz. Its channel sends these
messages:

```ts
{ type: "chunk"; data: ArrayBuffer } // mono little-endian float32 PCM
{ type: "end" }                      // finish after queued audio plays
{ type: "stop" }                     // cancel scheduled audio immediately
```

Every float sample must be finite. A chunk must be nonempty, have a byte length divisible by four,
and fit within the capability channel's 1 MiB message limit. Playback uses the declared sample
rate; Web Audio resamples to the shared output context. The channel closes after reporting
`{ type: "ended", epoch, status: "finished" | "stopped" }`. `end` reports `finished` after all
scheduled audio has played. `stop` cancels queued and scheduled audio and reports `stopped`. Closing
the channel also cancels playback. The five-second queued-audio limit is enforced across scheduled
audio; overflow closes the channel with `channel-backpressure`.

## Global mute while listening

`const lease = await audio.muteApp()` applies a global playback mute across Persephone windows,
browser guests and their popups before resolving. Release it when listening ends:

```js
const lease = await audio.muteApp();
try { await listen(); }
finally { await lease.release(); }
```

Leases compose across boards and are released on frame closure, navigation, lost channels or
revocation. `release()` is safe to repeat. The active header indicator releases all leases in all
windows; this override does not stop capture. Direct audio in every board iframe is muted because
it shares the application window. Playback through `audio@1`, including signals and TTS, uses a
separate audio-service window and remains audible. Other applications are unaffected.

## Capture message

| `quality` | Sample rate and channels | Typical chunk |
|---|---|---|
| `"speech"` (default) | 16 kHz mono | 3,200 samples, 200 ms, 6,400 bytes |
| `"full"` | 48 kHz stereo, interleaved | 9,600 frames, 200 ms, 38,400 bytes |

Each capture chunk is:

```ts
{
  type: "chunk";
  epoch: number;
  timeMs: number;
  sampleRate: 16000 | 48000;
  channels?: 2; // present for quality: "full"
  data: ArrayBuffer; // speech: mono signed 16-bit little-endian PCM; full: interleaved stereo signed 16-bit little-endian PCM
}
```

Speech chunks normally contain 3,200 samples (200 ms, 6,400 bytes). Full-quality chunks normally contain 9,600 frames
(200 ms, 38,400 bytes). A capture discontinuity (a dropped
input queue, the loopback reference starting or resetting, or a restart) first flushes the samples collected so far
as a shorter chunk, so the next chunk's `timeMs` stays exact. For either format, derive duration from the buffer
length and sample rate. `timeMs` is the estimated monotonic window-relative time of the first sample,
not message arrival time or wall-clock time. All sources in one audio-window lifetime share this
clock. Compare timestamps only when `epoch` matches. `epoch` is an integer assigned by main for each
audio-window creation; it is process-local and resets when Persephone restarts. A recreated window
has a new epoch, so timestamps across epochs are incomparable. Playback `ended` messages use the
same epoch.

Audio device and OS buffering, plus the output-timestamp mapping, limit absolute alignment accuracy.
Do not treat this clock as a measurement of physical sound arrival or claim echo cancellation
effectiveness from `echoCancel` alone.

Full-quality microphone and computer capture use one shared 48 kHz AudioContext. Silent computer audio is delivered as zero-valued
chunks so its timeline continues. Lost input samples and device restarts appear as gaps in `timeMs`; within uninterrupted capture,
successive full chunks are exactly 200 ms apart. Closing a channel drops the chunk being filled (up to 200 ms), so a recorder keeps
the channel open for about 300 ms after the user presses Stop.

## Sharing, gate and lifecycle

Speech microphone sources are shared by `(source, deviceId-or-default, processing, echoCancel, cancelComputerAudio)`; omitted
`echoCancel` and `true` share the same source. Computer capture has one shared source key. Each
consumer receives its own independently closable channel. Closing one consumer does not stop other
subscribers; the underlying stream and worklet stop after the final subscriber closes. Playback
channels are independent and do not create capture or set the capture indicator.

Full-quality sources are shared by `(quality, source, deviceId-or-default)` and use a separate shared 48 kHz context. They close that
context after the last full-quality source stops. Speech and full-quality consumers can run concurrently as independent sources.

Only computer audio passes through the audio gate. The gate opens at RMS 0.01, closes at RMS 0.006,
keeps 400 ms of pre-roll and 500 ms of tail, and suppresses chunk delivery during gated silence.
It does not stop OS capture or the worklet. Original `timeMs` values are retained across the gaps;
a timestamp gap therefore represents gated silence. Microphone chunks are continuous and are never
gated by this service.

The cancellation reference uses the same computer source before the gate, including audio played
by other apps and Persephone. Its samples stay inside Persephone and are not sent to the board.
The reference is shared with computer subscribers and retains the source while needed. The capture
indicator remains visible while it runs. Requesting an option does not itself start recording;
capture begins only when a channel opens. The alignment target is 64 ms plus 24 ms model latency
and up to 200 ms chunk accumulation, plus device and scheduling delays.

Install a message listener immediately after opening a channel. Channels do not replay earlier
chunks. Each subscriber has a separate 32-chunk pending queue; if that queue fills, only that slow
subscriber closes with `channel-backpressure`. Consumers should process chunks promptly and bound
their own work queues. Audio channel data uses the standard 256-unacknowledged-message and 1 MiB per
message limits as well.

Capture ends when its channel closes, the caller disappears, authorization is revoked, the audio
window fails, or Persephone shuts down. Every capture mode closes with `handler-closed` when its
microphone is lost; computer audio reopens. Closing the final capture channel destroys the hidden audio window. A capture
indicator reflects active capture channels; gated silence still counts as capture.

A source that cannot be opened does not fail `capture()`: the call resolves, then `onClose` gets the
code (bridge 1.90.0 and later; declare `minBridgeVersion: "1.90.0"` and `minAppVersion: "5.0.26"` if the
board relies on it):

| Failure | Code |
|---|---|
| Access refused | `permission-denied` |
| No microphone or computer audio source, or an unknown `deviceId` | `no-handler` |
| Any other device or capture failure | `handler-closed` |

## Permissions

| Caller | Capture and playback requirements |
|---|---|
| Board page | Trusted and enabled board; exact `audio@1` in `uses`; `microphone` permission for `devices()` and microphone capture or explicit `computerAudio` permission for computer capture. Playback needs `uses` only. |
| Board service | Same requirements as a page, and the board's service must be eligible and `permissions.service` granted. |
| Persephone platform caller | May list devices, capture or play without board grants. |
| Agent | Cannot invoke `devices()` or either channel, despite channel visibility in help. |

Permissions are rechecked during device listing, at channel setup and while it is active. Revoking trust, `uses`, or the
source permission closes affected channels. A channel grants access only to that caller's own
stream; it cannot stop another caller's playback or capture. Board services and pages must not
infer identity from `caller.id`, which is author-chosen metadata.

Persephone uses separate, one-use, short-lived, frame-bound grants for the hidden audio window's
microphone and loopback requests. These grants are armed only by main immediately before
the browser request, consumed by that exact live frame, and never exposed through the board bridge.
Computer capture requests Electron display audio and discards the video track. Normal browser,
Transcript and voice typing use the guarded app-frame loopback grant for their internal references.
Only microphone permission is needed for an internal reference; direct computer capture requires
`computerAudio`.
