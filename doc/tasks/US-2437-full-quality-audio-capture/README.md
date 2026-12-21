# US-2437: Full-quality (48 kHz stereo, unfiltered) capture in `audio@1`

**Status:** Done, 2026-12-22 (plan approved by the user 2026-12-21). Needed by the Audio Recorder board
(`persephone-boards` BT-131).

## Goal

Let a trusted board record the microphone and the computer's sound exactly as captured: 48 kHz,
stereo, with no voice processing and no silence removal. The existing speech capture does not change.

## Background

`audio@1` `capture` is built for speech. `PcmAudioCapture` downmixes to mono and resamples to 16 kHz;
`CaptureSourcePool` adds microphone cleaning and, for computer audio, `ComputerAudioGate` drops silence.

**Why the board cannot capture computer audio itself** (checked 2026-12-21 in a throwaway app on the
repo's Electron, with a `board://` iframe):

- Technically it works: `getDisplayMedia({ video: false, audio: … })` answered with
  `{ audio: "loopback" }` gives 48 kHz stereo and no video. A tone played only on the left channel
  came back only on the left.
- But the permission step cannot tell it from legacy desktop capture
  (`getUserMedia` with `chromeMediaSource: "desktop"`). Both arrive as permission `media`, empty
  `mediaTypes`, same origin fields. With the request allowed, the legacy call returned a **screen video
  track**, even in an iframe without the `display-capture` feature.
- So allowing it for `computerAudio` ("Capture audio playing on your computer") would also let a board
  record the screen silently. **Do not add this rule to `permission-policy-service.ts`.**

The audio window is trusted app code with one-shot grants, so it does the capture and passes the samples on.

## Design

New optional capture option `quality: "speech" | "full"`; default `"speech"` is today's behavior.

| | `speech` | `full` |
|---|---|---|
| Format | 16 kHz mono s16le | 48 kHz stereo **interleaved** s16le |
| Chunk | 3,200 samples, 200 ms | 9,600 frames, 200 ms, 38,400 bytes |
| Message | as today | same, plus `channels: 2`, `sampleRate: 48000` |
| Chromium filters | per options | noise suppression, gain control, echo cancellation all off |
| Persephone cleaning, computer-audio gate | yes | never |

- `full` accepts only `source`, `quality` and (microphone) `deviceId`. Combining it with `echoCancel`,
  `processing` or `cancelComputerAudio` is `rejected`.
- A mono microphone is copied to both channels.
- `timeMs` keeps its meaning. Lost samples and device restarts appear as `timeMs` gaps.
- Permissions are unchanged: `microphone` / `computerAudio`. The header capture indicator works as it does today.

**Owners:** option rules → `AudioService.validateCapture`; the stream → a new class
`src/renderer/audio/dsp/StereoPcmCapture.ts`; sharing and lifecycle → `CaptureSourcePool` (existing).
No new message protocol.

## Implementation plan

- [x] `src/main/audio-service.ts`: add `quality` to `validateCapture` with the rejections above.
- [x] `src/renderer/audio/dsp/StereoPcmCapture.ts` (new): own small worklet, no downmix, bounded queue with
      acknowledgements as in `PcmAudioCapture`; `start` / `flush` / `stop`. All `full` sources share one
      lazily created `AudioContext({ sampleRate: 48000 })`, so microphone and computer chunks share a clock
      and Chromium does the resampling.
- [x] `src/renderer/audio/CaptureSourcePool.ts`: `quality` in `CaptureOptions` and in `sourceKey`; create
      `StereoPcmCapture` for `full`; skip the gate and cleaning; stereo unfiltered constraints; put the
      source's own `sampleRate` / `channels` in the chunk instead of the constant. `updateSettings`,
      `retryMicrophones` and the device-change restart must not apply cleaning to a `full` microphone; an
      ended microphone track closes its consumers with `handler-closed`.
- [x] `src/shared/platform-capabilities.ts:39`: add `quality` to the `open` argument type and help text.
- [x] `src/shared/board-bridge-version.ts`: `1.78.0` with a history line (`window.persephone` unchanged).
- [x] `assets/guides/agents/audio.md`: option, format table, gap rule, `minBridgeVersion: "1.78.0"`,
      `minAppVersion: "5.0.26"`; What's New entry.
- [x] `integration-test/tests/capabilities/audio/audio.test.mjs` and its `audio-board` fixture: `full`
      microphone chunk format; rejected option combinations; a `speech` and a `full` consumer at once.

## Concerns

- Two loopback streams can run at once (speech and full). Requests are already serialized by `streamQueue`;
  verify both deliver.
- Test instances have a fake microphone and muted audio, so computer audio in `full` needs a manual check.
- Linux computer capture uses the same path but needs a check on the VM.

## Acceptance criteria

- [x] A left-only tone played on the computer is recorded only on the left, at 48 kHz.
- [x] Silence in computer audio is delivered, not skipped.
- [x] Existing audio, voice typing, Speech to Text and Wake Word tests pass.
- [x] No board gains access to `getDisplayMedia` or desktop capture.
- [x] `npm run lint` and `npm run typecheck` pass.

## Notes

- `StereoPcmCapture` builds whole 200 ms chunks in the worklet, so the window can stall for 5 s before audio is lost.
- All full-quality sources share one `StereoCaptureClock`: its mapping to the window clock is fixed once, so two sources
  stay sample-aligned. Lost audio shows as a jump in frame numbers.
- Checked live on Windows with the Audio Recorder board (see BT-131). Linux is not checked.
