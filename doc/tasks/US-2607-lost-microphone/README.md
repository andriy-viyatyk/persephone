# US-2607: A lost microphone is reported

Epic: [EPIC-280](../../epics/EPIC-280.md). Findings: PLAT2-B7, PLAT2-B8 and the small item about open failures in
[02-board-platform.md](../../reviews/code-review-2026-12-24/02-board-platform.md).

## Goal

A capture or a dictation that loses its microphone says so, and keeps what was recorded. A source that cannot be opened says what
failed, not always "permission denied".

## Background (verified in the code, not run live)

- `src/renderer/audio/CaptureSourcePool.ts` owns all `audio@1` captures (audio window).
  - `PcmAudioCapture.start` adds an `ended` listener only when `cleaning` or `reopenStream` is set. A raw source has neither. The pool's
    `watchFullMicrophoneTrack` covers only `quality: "full"`, `watchComputerTrack` only computer audio. The `devicechange` handler skips
    raw sources. **PLAT2-B7 is real:** a raw microphone capture stays open and counted after an unplug.
  - `attach()` answers every open failure with `permission-denied`. **Small item is real.**
  - `attach()` checks `readyState` only for full microphone sources, so a consumer can join a raw source whose track already ended.
  - A source stays in the map after its track ended, so a new consumer of the same key would get the dead one.
- `src/renderer/api/speech/voice-typing/VoiceTypingSession.ts`: `onFailed` calls `cancel("capture-failed")`, and `cancel` reports only
  `too-long`. **PLAT2-B8 is real.**
- **Also found (same code, not in the review):** pressing stop while the capture reopens its stream (also a harmless move to a new
  default microphone) makes `reopenMicrophone` give up, `PcmAudioCapture` reports `failed`, and the session cancels: the dictation the
  user just ended is thrown away. The new handling below removes this.
- **Also found:** `TranscriptController` handles `onFailed` with `this.cancel()` and no message. A lost microphone ends the transcript
  without a word. Fixed here with the same message.
- Order inside `PcmAudioCapture.runRestarts` on a lost track: `flush()` (emits the rest of the recorded samples), tear down the nodes,
  then `reopenStream` (5 tries, 400 ms apart), then `status("failed")`, then `stop()`. So when `onFailed` arrives, all recorded audio has
  already reached `onChunk`, `node` is gone, and a later `flush()` returns at once. `flush()` also has a 150 ms timer, so it cannot hang
  on a dead track.
- `ServiceChannel.close()` runs its close listeners synchronously (`finish` in `audio-window.ts` calls `pool.detach`), and `onClose` on an
  already ended channel calls the listener at once.
- `private-loopback.ts`, `StereoPcmCapture.ts`, `PcmAudioCapture.ts`, `audio-service.ts`, `voice-typing-handlers.ts`,
  `LiveTextInserter.ts`, `SpeechAutoStop.ts`, `VoiceTypingOverlayView.ts` need no change.
- Capability codes are a closed set (`CAPABILITY_ERROR_CODES` in `src/shared/capability-constants.ts`). **No new code is added.** No bundled
  board and no board in `persephone-boards` tests an audio capture close for `permission-denied` (they show the message).

## Rules and owners

| Rule | Owner |
|---|---|
| The end of a source's track is watched for every source | `CaptureSourcePool.watchTrackEnd` |
| A source whose microphone ended is dropped: consumers closed, out of the map, count lowered | `CaptureSourcePool.dropLostSource` |
| Open failure to capability code | `openFailure` in `CaptureSourcePool.ts` |
| "Lost" means: the captured track is `ended` | `MicrophoneCapture` (`onFailed(reason, lost)`) |
| What a dictation does when the capture fails | `VoiceTypingSession.captureFailed` |

Codes of an open failure:

| Error | Code | Message |
|---|---|---|
| `NotAllowedError`, `SecurityError`, `permission-denied` | `permission-denied` | the error's own, else `Audio access was denied.` |
| `NotFoundError` | `no-handler` | `No microphone was found.` / `No computer audio source was found.` |
| `OverconstrainedError` (unknown `deviceId`) | `no-handler` | `The selected microphone is not available.` |
| every other (`NotReadableError`, `AbortError`, worklet failure) | `handler-closed` | the error's own, else `Audio capture failed.` |

`no-handler` is already what `capture` answers when a source is unavailable on the system, so "there is nothing to capture from" keeps one
code. A lost device stays `handler-closed` / `Microphone disconnected.`, as today.

## Implementation plan

### 1. `src/renderer/audio/CaptureSourcePool.ts`

- [x] `SharedSource`: add `unwatchTrack?: () => void`.
- [x] Replace `watchComputerTrack` and `watchFullMicrophoneTrack` with one method, and call it once at the end of `startCapture` (both
  branches). Remove the two calls inside the branches.

```ts
/** The one watch of a source's track. A replaced stream drops its listener; our own track.stop() fires no `ended`. */
private watchTrackEnd(source: SharedSource, stream: MediaStream): void {
    source.unwatchTrack?.();
    const track = stream.getAudioTracks()[0];
    if (!track) return;
    const ended = (): void => {
        if (this.sources.get(source.key) !== source || source.stream !== stream) return;
        // Computer audio reopens (Windows ends it when the default speakers change); a microphone source ends.
        if (source.source === "computer") void this.restartSource(source);
        else this.dropLostSource(source);
    };
    track.addEventListener("ended", ended, { once: true });
    source.unwatchTrack = () => track.removeEventListener("ended", ended);
    // Ended while the capture was starting: no event follows.
    if (source.source === "microphone" && track.readyState === "ended") ended();
}

private dropLostSource(source: SharedSource): void {
    source.unwatchTrack?.();
    source.active = false;
    // Out of the map first: a later consumer opens a new stream, and detach() does not see this source.
    this.sources.delete(source.key);
    this.publishCaptureCount();
    for (const consumer of [...source.subscribers]) consumer.channel.close({ code: "handler-closed", message: "Microphone disconnected." });
    source.subscribers.clear();
    void source.capture.stop().then(() => source.options.quality === "full" ? this.closeFullClockIfUnused() : undefined);
}
```

  If `dropLostSource` runs inside `source.starting` (the immediate case), the `source.active = true` that follows `startCapture` must not
  revive it: in `acquireSource` write `if (this.sources.get(key) === source) { source.active = true; this.publishCaptureCount(); }`.
- [x] `releaseSource` and `stopAll`: call `source.unwatchTrack?.()`.
- [x] `attach()`: wait for every queued restart, then check the track of every microphone source:

```ts
source = await this.acquireSource(captureOptions, lease);
while (source.restarting) await source.restarting;
...
const disconnected = !source.active
    || (source.source === "microphone" && source.stream?.getAudioTracks()[0]?.readyState !== "live");
```

- [x] `attach()` catch: replace the fixed code with `const { code, message } = openFailure(error, captureOptions.source);` and use both in
  `consumer.channel.send({ type: "error", ... })` and `consumer.channel.close(...)`.
- [x] Add a module function:

```ts
/** What a failure to open a source means for the consumer (capability error codes). */
function openFailure(error: unknown, source: CaptureOptions["source"]): { code: CapabilityErrorCode; message: string } {
    const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
    if (name === "NotAllowedError" || name === "SecurityError" || code === "permission-denied" || errMessage(error, "").includes("permission-denied")) {
        return { code: "permission-denied", message: errMessage(error, "Audio access was denied.") };
    }
    if (name === "OverconstrainedError") return { code: "no-handler", message: "The selected microphone is not available." };
    if (name === "NotFoundError") {
        return { code: "no-handler", message: source === "microphone" ? "No microphone was found." : "No computer audio source was found." };
    }
    return { code: "handler-closed", message: errMessage(error, "Audio capture failed.") };
}
```

  (`CapabilityErrorCode` is a type import from `../../shared/capability-constants`.)

`PcmAudioCapture` keeps its own listener for its other users. In the pool a cleaned source therefore has two: the capture's one closes the
consumers through `reportSourceStatus` ("failed"), which also releases the source; the pool's one then finds it gone. With no consumer yet (one is
attaching), the pool's one drops it.

### 2. `src/renderer/api/speech/MicrophoneCapture.ts`

- [x] `MicrophoneCaptureOptions.onFailed: (reason: string, lost: boolean) => void;` with the comment "`lost`: the captured track ended".
- [x] In `status`:

```ts
if (mode === "failed") options.onFailed(reason, capture?.mediaStream?.getAudioTracks()[0]?.readyState === "ended");
```

  (`capture` is the outer `let`; the stream is still set here because `status` runs before `stop()`.)

### 3. `src/renderer/api/speech/voice-typing/VoiceTypingSession.ts`

- [x] Fields: `private recorded = false;` and `private microphoneLossReported = false;`.
- [x] `receiveChunk` (in `openMicrophone`): first line `this.recorded = true;`.
- [x] `onFailed: (reason, lost) => this.captureFailed(reason, lost),`.
- [x] Add:

```ts
private captureFailed(reason: string, lost: boolean): void {
    if (this.finished || this.cancelled) return;
    if (lost) this.reportMicrophoneLoss();
    // The user has stopped already: the recording is on its way, and a reopen given up for that is no failure.
    if (this.stopRequested) return;
    if (!lost) this.options.onError("failed", new Error(reason));
    if (!this.capture || !this.recorded) { void this.cancel("capture-failed"); return; }
    this.stop();
}

private reportMicrophoneLoss(): void {
    if (this.microphoneLossReported) return;
    this.microphoneLossReported = true;
    this.options.onError("microphone-lost");
}
```

- [x] `stop()`, after the guard and before `stopRequested = true`: the user can stop while the capture still looks for another microphone.

```ts
if (this.capture?.pipeline.mediaStream?.getAudioTracks()[0]?.readyState === "ended") this.reportMicrophoneLoss();
```

Behaviour by case:

| Case | Result |
|---|---|
| Audio recorded, no other microphone | message, then as `stop()`: transcribed and inserted |
| Provider channel still opening | message; `stop()` waits; `openProviderAndCapture` drains the buffers and ends the channel |
| Nothing recorded, or the capture not open yet | message, then cancel |
| Live provider with a draft | message, then `stop()`: the provider sends its result |
| User stops while the retries run | one message, the recording is transcribed; the later `failed` adds nothing |
| User cancels while the retries run | no message |
| Another microphone opens | no message, dictation goes on (unchanged) |

The message is a toast and comes first; the text is inserted when the provider answers. The toast does not take the focus.

### 4. `src/renderer/api/speech/voice-typing/VoiceTypingService.ts`

- [x] In `showError`, before the `key` chain: `if (code === "microphone-lost") { ui.notify(t("voiceTyping.microphoneLost"), "warning"); return; }`.

### 5. `src/renderer/editors/monaco/contributions/transcript/TranscriptController.ts`

- [x] Replace `onFailed: () => { void this.cancel(); },`. `stop()` (not `cancel()`) keeps the last utterance.

```ts
onFailed: (reason, lost) => {
    if (this.cancelled || (this.finishing && !lost)) return;
    ui.notify(lost ? t("voiceTyping.microphoneLost") : reason || t("transcript.failed"), "warning");
    void this.stop();
},
```

### 6. Message

- [x] `src/shared/i18n/en/voiceTyping.ts`:
  `microphoneLost: { message: "The microphone was disconnected.", note: "Shown when the microphone is unplugged or stops during voice typing or a Transcript and no other microphone opens. The capture stops and what was recorded is still transcribed." },`
- [ ] All built-in packs at epic close.

### 7. Bridge version and documents

- [x] `src/shared/board-bridge-version.ts`: `1.90.0` (the only bump of the epic), history line (it also carries the US-2608 sentence about watches, unreadable manifests and junction boards): "1.90.0 makes an `audio@1` capture that
  cannot open say why (`no-handler` for a missing device, `handler-closed` for another failure, `permission-denied` only for a refusal) and
  closes a raw capture whose microphone is lost; window.persephone is unchanged."
- [x] `doc/architecture/board-bridge.md`: history row 1.90.0 (the sentence above the table now says the table adds to the guide).
- [x] `assets/guides/agents/boards/bridge-versions.md`: paragraph for `1.90.0`.
- [x] `assets/guides/agents/audio.md`: replace "Device and operating-system failures close the channel with an error message." with the
  codes (`capture()` resolves, then `onClose` gets the code; table above) and "every capture mode closes with `handler-closed` when its
  microphone is lost; computer audio reopens". A board that relies on the codes declares `minBridgeVersion: "1.90.0"`, `minAppVersion: "5.0.26"`.
- [x] `doc/architecture/voice-typing.md`: the pool watches the end of every track; what dictation and Transcript do on a lost microphone.
- [x] `doc/architecture/key-files/app-api.md`: in the audio window row add "track-end watch and open-failure codes".
- [x] `assets/guides/screens/settings.md` (Voice Typing): one sentence: a disconnected microphone stops dictation with a message, what was
  said is transcribed.
- [ ] `assets/guides/whats-new.md` (written once by the /userdoc step) (5.0.26, Bug Fixes): "**A lost microphone is reported.** Dictation and Transcript say when the microphone is
  disconnected, dictation still transcribes what you said, and audio captures of boards close with a matching reason."

## Tests (write first, run on the unfixed code)

All use Chromium's fake device (`requires: ["launch"]`). No real microphone or computer audio. An unplug is simulated on the captured track:
`track.stop(); track.dispatchEvent(new Event("ended"))` (`readyState` becomes `ended`, as with a real unplug). `getUserMedia` is wrapped to
record tracks and to throw while "unplugged"; restore it in `finally` with `delete navigator.mediaDevices.getUserMedia`.

### `integration-test/tests/capabilities/audio/audio.test.mjs`

Fixture `fixtures/boards/audio/audio-board/app.js`: add `captureState(id)` (returns `{ code, message }` of `state.error`, else `null`) to the
model and its `aiVision` members.

Helper `inAudioWindow(ctx, code)`: `inMain` (`tests/helpers/main-script.mjs`) with
`electron.webContents.getAllWebContents().find((c) => c.getURL().includes("epoch=")).executeJavaScript(code)`. The audio window exists only
while a channel is open, so each test first opens a "keeper" capture `{ source: "microphone", quality: "full" }` and then wraps `getUserMedia`.

1. **"a raw capture closes when its microphone is unplugged"**: keeper; wrap; open `processing: "raw"`; read one chunk; close the keeper;
   end the recorded tracks. Expect `captureState` = `handler-closed` / `Microphone disconnected.` and the capture indicator hidden. Then open
   a raw capture again and read one chunk. Unfixed: the channel never closes and the indicator stays.
2. **"a capture that cannot open says what failed"**: keeper; open with `deviceId: "us2607-missing"` (the fake device throws
   `OverconstrainedError` itself) and expect `no-handler`; wrap `getUserMedia` to throw `NotFoundError`, `NotAllowedError`, `NotReadableError`
   in turn and expect `no-handler`, `permission-denied`, `handler-closed` for raw captures. Unfixed: all four are `permission-denied`.

### `integration-test/tests/capabilities/voice/voice-typing.test.mjs`

New fixture board `fixtures/boards/voice/fixture-batch-transcriber/` (manifest like `fixture-transcriber`, name
`Fixture Batch Speech to Text`; `scripts/service.mjs` the same service with `features: []` in the description and no `segment` message). A
provider that is not live makes the loss of the recording visible; a live one has already inserted a segment.

3. **"voice typing keeps what was said when the microphone is unplugged"**: trust only the batch fixture; text page, focus Monaco; wrap
   `getUserMedia` in the app window (`window.screen.evaluate`); press the shortcut; wait until the overlay shows `1s` or more; unplug. Expect a
   `[data-type="notification"]` with `The microphone was disconnected.`, then `hello from the fixture` in the page, then the overlay hidden.
   A failed insert falls back to the clipboard, so install the clipboard stand-in (`tests/helpers/clipboard-stand-in.mjs`); do not use `withUserClipboard`: the
   user may be working, and this test must never touch the real clipboard (the same for test 4). Unfixed: the overlay just disappears, no
   notification, no text.
4. **"Transcript says when its microphone is unplugged"**: as "Transcript toolbar transcribes from the microphone", wrapped before the click;
   after the text arrived, unplug. Expect the notification and `transcript-button` visible again. Unfixed: no notification.

No test for "nothing recorded" (the loss would have to fall between `getUserMedia` and the first samples, which a test cannot time) and for
"stop during the retries" (same reason, a 2 s window driven by timers inside the app; covered by code review).

Results (each test run alone, 0 skipped):

| Test | Unfixed (2026-12-24, fake media device) | Fixed |
|---|---|---|
| 1 | Failed: the raw capture never closes (`captureState` stays null for 10 s) | |
| 2 | Failed: all four codes are `permission-denied` | |
| 3 | Failed: recorded 1 s, unplugged, no notification in 10 s (the overlay is gone, no text in the page) | |
| 4 | Failed: text arrived, unplugged, the toolbar button came back, no notification in 10 s | |

## Concerns

- A cleaned (not raw) default microphone source does not move to another microphone on unplug: it closes its consumers, as today. Not changed.
- While `PcmAudioCapture` retries (about 2 s) the overlay still shows "Recording".

## Acceptance criteria

- [ ] Every `audio@1` capture mode closes when its microphone is lost; the capture indicator goes off; a later capture opens again.
- [ ] A missing device is never reported as `permission-denied`.
- [ ] Dictation with recorded audio transcribes it after a lost microphone and shows one message; with none it shows the message and ends.
- [ ] Stopping a dictation while the capture reopens does not throw the recording away.
- [ ] Transcript shows the message and ends normally.
- [ ] `BOARD_BRIDGE_VERSION` is 1.90.0; typecheck and lint pass; the four tests pass with 0 skipped.

## Files changed

| File | Change |
|---|---|
| `src/renderer/audio/CaptureSourcePool.ts` | one track watch, drop of a lost source, open-failure codes |
| `src/renderer/api/speech/MicrophoneCapture.ts` | `onFailed(reason, lost)` |
| `src/renderer/api/speech/voice-typing/VoiceTypingSession.ts` | keep and transcribe, one message |
| `src/renderer/api/speech/voice-typing/VoiceTypingService.ts` | the message |
| `src/renderer/editors/monaco/contributions/transcript/TranscriptController.ts` | message, `stop()` |
| `src/shared/i18n/en/voiceTyping.ts`, `assets/languages/*.lang.json` | `microphoneLost` |
| `src/shared/board-bridge-version.ts` | 1.90.0 |
| `doc/architecture/{board-bridge,voice-typing,key-files/app-api}.md`, `assets/guides/{agents/audio,agents/boards/bridge-versions,screens/settings,whats-new}.md` | documents |
| `integration-test/tests/capabilities/{audio,voice}/*.test.mjs`, `fixtures/boards/audio/audio-board/app.js`, `fixtures/boards/voice/fixture-batch-transcriber/` | tests |
