# US-2546: A recording survives a failed last step

Epic: [EPIC-270](../../epics/EPIC-270.md). Finding: MAIN2-B6 of the
[code review 2026-12-24](../../reviews/code-review-2026-12-24/01-main-services.md).

## Goal

A window recording is deleted only by Cancel (or because it holds nothing). A failed write or rename keeps what was
recorded and tells the user where it is.

## Background

- `src/renderer/api/window/window-recording.ts` (`WindowRecordingModel`): `recorder.ondataavailable` appends each chunk
  (`recorder.start(1000)`) on the promise chain `session.chunkWrites`. One failed append leaves the chain rejected and
  nothing is said. `finish()` answers every error with `this.cancel()`. `recorder.onerror` also calls `cancel()`.
- `src/main/media/recording-service.ts`: `entry.writeChain` rejects for good after one failed `writeFile`;
  `finalizeRecording` awaits it and uses a plain `fs.promises.rename`; `removePartial` deletes the file and serves Cancel
  **and** `onWebContentsGone` (reload, crash, window destroyed); `initializeRecordingService` deletes every `.partial`
  file at start and completed recordings older than 7 days.
- IPC: `src/ipc/contracts/recording.ts`, `src/ipc/api-param-types.ts`, `src/ipc/main/recording-handlers.ts`
  (the renderer's `api` is typed from the contract).
- Window close and language reload call `saveWindowStateForShutdown` (`api/internal/save-window-state.ts`), which calls
  `stop("window-close")`, or `cancel()` when the recording was only prepared.
- A file in the recordings folder that matches `COMPLETED_RECORDING_PATTERN` and is open in the video player is deleted
  when that page closes without Save as (`VideoEditor.dispose`).
- `renameWithRetry` and `syncHandle` are in `src/shared/node/durable-file.ts`.

## Decisions

1. **The first failed chunk stops the recording at once.** No later chunk is written (no gap in the file). The same for
   `recorder.onerror`: it no longer cancels. `stoppedBy` gets the value `"error"`.
2. **Main keeps what was written.** A failed chunk ends the write chain, and finalize still syncs, closes and renames
   with `renameWithRetry`. A failed sync or close is reported and does not delete.
3. **The result says whether it is complete.** `IWindowRecordingResult` gets `warning?: string`, absent for a normal
   recording, otherwise the same text the user sees. `stoppedBy` is `"error"` when recording itself failed.
4. **`stop()` resolves when a file is kept, and rejects only when nothing is kept.** An agent gets `path` and `warning` as
   data. A later `stop()` returns the same result from `state.last` (existing behaviour). With nothing kept, the current
   call rejects with the message, and `state.last` is empty.
5. **One message.** The model owns it, as a persistent warning toast. The second toast of the stop button
   (`RecordingControlsView`) is removed.
6. **The player does not open for a recording with a warning.** Closing an unsaved recording in the player deletes it,
   which would break "only Cancel deletes". The message names the file and says it is removed after 7 days.
7. **Rename refused: the `.partial` file stays** and the message names it. **Empty file: deleted**, nothing to keep.
8. **A window that goes away (reload, crash, destroyed) keeps the recording.** Main finishes it itself. It does not know
   the format then, so it reads the first bytes (`ftyp` at offset 4: `mp4`; `1A 45 DF A3`: `webm`; anything else stays
   `.partial`).
9. **Start-up cleanup: one age rule.** A `.partial` file lives 7 days from its last write, as a finished recording does;
   an empty one is removed at once. This also keeps the file of a session in which the whole app was killed.
10. **Cancel while finishing does nothing.** The recording is already stopping, and Cancel would race the rename. Public
    `cancel()` returns when `session.stopPromise` exists. Cancel during recording still deletes.
11. **Close and reload keep their path.** `stop("window-close")` now resolves with a warning when a file is kept, so the
    30 s limit and the order in `save-window-state.ts` do not change. A toast raised while the window closes is not seen;
    the file is kept for 7 days. Accepted.

Owners: `recording-service.ts` owns what happens to the file; `window-recording.ts` owns when recording stops and what
the user and the agent are told. No new protocol: the existing finalize call returns a result object.

### Is a cut-off file playable?

Known: the recorder delivers chunks every second, and both containers Chromium's `MediaRecorder` writes are streaming
formats (WebM clusters; MP4 as fragments after the header). So a file cut after some chunks is expected to play up to
about the last complete chunk. Checked by hand on 2026-12-24 in the
Video Player: an MP4 recording of 7.8 s, cut at 60% of its bytes, loaded without an error and played. Not checked: a cut-off WebM has no duration or seek index;
a partial last chunk after a full disk may end in a damaged fragment; a file with only the first chunk may not play.
The messages do not promise that the file plays.

## Implementation plan

### 1. `src/ipc/api-param-types.ts` and `src/ipc/contracts/recording.ts`

```ts
export interface RecordingFinalizeResult {
    /** The kept file (a `.partial` name when it could not be renamed). Absent: nothing was recorded. */
    path?: string;
    renameError?: string;
    /** The last flush or close failed, so the end of the file may be missing. */
    writeError?: string;
}
```

`finalizeWindowRecording: (request: RecordingFinalizeRequest) => Promise<RecordingFinalizeResult>`.

### 2. `src/main/media/recording-service.ts`

- [x] Remove `finalPath` from `RecordingEntry` and the "already finalized" check (a settled entry is no longer found).
- [x] Split `removePartial`: `release(entry)` does the synchronous part (`byId`, `byOwner`, `stopOwnerLifecycle`,
  `clearRecordingMediaGrant`, all before the first await, as the existing comment requires). `removePartial` (Cancel)
  calls it and deletes as today.
- [x] New:

```ts
/** Close what was written and give it its final name. Deletes only a file that holds nothing. */
async function keepRecording(entry: RecordingEntry, extension?: "mp4" | "webm"): Promise<RecordingFinalizeResult> {
    release(entry);
    await entry.writeChain.catch((): void => undefined); // the renderer has the chunk's error
    let writeError: string | undefined;
    try { await syncHandle(entry.handle); } catch (error: unknown) { writeError = errMessage(error); }
    try { await entry.handle.close(); } catch (error: unknown) { writeError ??= errMessage(error); }
    const size = await fs.promises.stat(entry.partialPath).then((stat) => stat.size, (): undefined => undefined);
    if (size === 0) {
        await fs.promises.rm(entry.partialPath, { force: true }).catch((): void => undefined);
        return {};
    }
    const kind = extension ?? await sniffExtension(entry.partialPath);
    if (!kind) return { path: entry.partialPath, writeError };
    const finalPath = path.join(directory(), `persephone-recording-${entry.id}.${kind}`);
    try {
        await renameWithRetry(entry.partialPath, finalPath);
        return { path: finalPath, writeError };
    } catch (error: unknown) {
        return { path: entry.partialPath, renameError: errMessage(error), writeError };
    }
}
```

  `sniffExtension` reads the first 12 bytes and answers per decision 8; a read error answers `undefined`.
- [x] `finalizeRecording`: keep the owner and extension checks, then `return keepRecording(entry, extension)`.
- [x] Rename `cancelRecordingsForOwner` to `keepRecordingsForOwner` (used only in this file). With an entry it calls
  `keepRecording(entry)`; without one it stays as today.
- [x] `initializeRecordingService`:

```ts
// before
if (partial || stat.mtimeMs < cutoff) await fs.promises.rm(filePath, { force: true });
// after
if ((partial && stat.size === 0) || stat.mtimeMs < cutoff) await fs.promises.rm(filePath, { force: true });
```

`src/ipc/main/recording-handlers.ts` needs no change beyond the inferred return type.

### 3. `src/renderer/api/window/window-recording.ts`

- [x] `RecordingResult`: `stoppedBy` adds `"error"`; add `warning?: string`. `Session`: add `failure?: string`.
- [x] `ondataavailable` (the chain never rejects):

```ts
session.chunkWrites = session.chunkWrites.then(async () => {
    if (session.cancelled || session.failure) return;
    try {
        const bytes = new Uint8Array(await event.data.arrayBuffer());
        await api.appendWindowRecordingChunk({ recordingId: session.id, chunk: bytes });
    } catch (error: unknown) {
        this.fail(session, errMessage(error));
    }
});
```

- [x] New, also used by `recorder.onerror`:

```ts
/** Recording cannot go on: stop now and keep what was written. */
private fail(session: Session, reason: string): void {
    if (this.current !== session || session.cancelled) return;
    session.failure ??= reason;
    // finish() reports; it rejects only when nothing is kept.
    void this.stop("error").catch((_error: unknown): void => undefined);
}
```

  `fail` calls `stop` from inside the chain without awaiting it; `finish` awaits the chain, so there is no deadlock.
- [x] `cancel()`: after the `!session` check add `if (session.stopPromise) return;`. `finish` with no recorder must then
  discard without that guard: move the body of `cancel` into a private `discardSession(session)` and call it from both.
- [x] Extract `releaseCapture(session)` (stop timer, stop `media` and `output` tracks, detach the video) and use it in
  `discardSession` and `finish`.
- [x] `finish`:

```ts
if (recorder.state !== "inactive") await new Promise<void>((resolve) => {
    recorder.addEventListener("stop", () => resolve(), { once: true });
    recorder.addEventListener("error", () => resolve(), { once: true });
    try { recorder.stop(); } catch (error: unknown) { session.failure ??= errMessage(error); resolve(); }
});
await session.chunkWrites;
this.releaseCapture(session);
let saved: RecordingFinalizeResult;
try {
    saved = await api.finalizeWindowRecording({ recordingId: session.id, extension });
} catch (error: unknown) {
    // Main could not be asked: nothing is deleted here.
    this.endSession();
    app.ui.notify(t("api.recordingCouldNotFinish", { error: errMessage(error) }), "error");
    throw error;
}
const failure = session.failure ?? saved.writeError;
if (!saved.path) {
    this.endSession();
    const message = t("api.recordingNothingKept", { error: failure ?? "" });
    app.ui.notify(message, "error");
    throw new Error(message);
}
const partial = !COMPLETED_RECORDING_PATTERN.test(fpBasename(saved.path));
const warning = partial
    ? t("api.recordingKeptPartial", { error: [failure, saved.renameError].filter(Boolean).join("; "), path: saved.path })
    : failure ? t("api.recordingCutShort", { error: failure, path: saved.path }) : undefined;
```

  where `endSession()` is `this.current = undefined; this.unwatchPages(); this.setState({ status: "idle", elapsedMs: 0 })`.
  On success: build `result` with `...(warning ? { warning } : {})`, set `current = undefined`, `unwatchPages`,
  `setState({ ..., last: result })`, `if (warning) app.ui.notify(warning, "warning", { persistent: true })`, and open the
  player only when `session.openPlayer && !warning`. A stop of a recording with no data at all (never a chunk) follows the
  `!saved.path` branch.

### 4. UI and public types

- [x] `src/renderer/ui/app/RecordingControlsView.ts`: the stop button becomes
  `void windowRecording.stop("user").catch((_error: unknown): void => undefined);` (the model reports).
- [x] `src/renderer/api/types/window.d.ts`: `IWindowRecordingResult.stoppedBy` adds `"error"`, add
  `readonly warning?: string;` with a doc comment ("set when the recording is cut short or could not be renamed").
  `assets/editor-types/window.d.ts` is copied by the Vite plugin; commit the copy.
- [x] `src/renderer/scripting/ai-vision/namespaces/window-screen.ts`: the `stop` signature adds `warning?`;
  `recordingHelp` adds: "When writing fails the recording stops itself, the file is kept, and the result has `warning`."
- [x] Guides: `assets/guides/editors/video.md` and `assets/guides/agents/pages.md` say what happens on a failure.
- [x] `doc/architecture/key-files/main-process.md`: the recording row (keeps failed recordings, 7-day cleanup of both).

## Messages

In `src/shared/i18n/en/api.ts`, and in every pack of `assets/languages/`:

| Key | Text |
|---|---|
| `api.recordingCutShort` | `Recording stopped: {error}. What was recorded is kept at {path} for 7 days.` |
| `api.recordingKeptPartial` | `The recording was not finished: {error}. The data is kept at {path} for 7 days.` |
| `api.recordingNothingKept` | `Recording failed: {error}. Nothing was recorded.` |

Removed, from `en` and every pack (message and source hash): `api.recordingFailed` (`api.ts`, only `onerror` used it) and
`shell.recordingFinishFailed` (`shell.ts`, only the stop button used it). `api.recordingCouldNotFinish` stays.
When `{error}` is empty (a normal stop that produced no data), pass the English words `no data`.

## Tests

Run on the changed code on 2026-12-24: 4 new tests and the existing one passed, 0 skipped.

New file `integration-test/tests/capabilities/recording/recording-failures.test.mjs`. All files are under the test
profile's `data/recordings`. Every test cancels a running recording and removes its files in `finally`.

1. **A failed chunk stops the recording and keeps the file.** `requires: ["launch"]`. With `inMain`
   (`tests/helpers/main-script.mjs`), make the second write of a `.partial` handle fail, in the test instance only:

```js
const fs = process.getBuiltinModule("node:fs");
const open = fs.promises.open;
globalThis.__us2546 = () => { fs.promises.open = open; };
fs.promises.open = async (file, ...rest) => {
    const handle = await open(file, ...rest);
    if (String(file).endsWith(".partial")) {
        const write = handle.writeFile.bind(handle);
        let writes = 0;
        handle.writeFile = async (data) => {
            if (++writes > 1) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
            await write(data);
        };
    }
    return handle;
};
```

   Start a window recording with `openPlayer: true`, call no stop. Wait until `state.status` is `idle`. Expect
   `state.last.stoppedBy` `error`, `warning` naming `ENOSPC` and `path`, a non-empty file at `path`, exactly one alert
   about the recording, no video page, and `stop()` answering the same result. Restore `fs.promises.open` in `finally`.
   *Fails today:* the state stays `recording` and no message appears.
2. **A refused rename keeps the partial file.** `requires: ["launch", "windows"]`. Start, wait until the `.partial` file
   in the recordings folder has bytes, `lockFile(partial, "ReadWrite")` (`tests/helpers/lock-file.mjs`; the app's handle
   stays usable, a rename is refused). `stop()` resolves with `path` ending in `.partial` and a `warning`. Release,
   `ctx.restartApp()`: the file is still there.
   *Fails today:* `stop()` rejects, and the restart deletes the file.
3. **A reloaded window keeps its recording.** `requires: ["launch"]`. Start, wait for bytes, then through `inMain` call
   `webContents.reload()` of the test window (`openWindows.windows.find((entry) => entry.window).window.window`); this skips the save step, as a
   crash does. Wait for the renderer (as `reloadWindow` in `tests/boards/window-reload/window-reload.test.mjs`). A
   non-empty `persephone-recording-<id>.mp4` or `.webm` exists. *Fails today:* the file is deleted.
4. **Start-up cleanup keeps a recent partial file.** `requires: ["launch"]`. In `ctx.restartApp(prepare)` write three
   `persephone-recording-<uuid>.partial` files: recent with bytes, 8 days old (`utimesSync`) with bytes, recent and empty.
   After the start only the first is left. *Fails today:* all three are deleted.

**Baseline (before the change):** all four new tests failed on the unfixed code for the expected reason; the
existing recording test passed. While recording, the tests keep a small box moving in the window so that
new chunks keep arriving.

Run also the existing test of `tests/capabilities/recording/window-recording.test.mjs`. If a still test window gives no
second chunk in test 1, make the window change while waiting (switch the active page); do not fail the first write, which
would leave nothing to keep.

## Concerns

- Playback of a cut-off file is unproven (see above); record the manual check.
- A full disk can also make the rename or the flush fail; the file then stays `.partial` and the message names it.
- A kept `.partial` file has no video extension; the user renames it to `.mp4` or `.webm` to play it.

## Acceptance criteria

- [x] A failed chunk stops the recording at once, with one message, and the file is kept.
- [x] A refused rename leaves the `.partial` file, and the message names it.
- [x] Only Cancel (or an empty file) deletes; a reload or crash keeps the recording.
- [x] A kept file survives a restart for 7 days.
- [x] `stop()` gives agents `path` and `warning`.
- [x] The new tests pass; `npm run typecheck` and `npm run lint` pass; all packs have the new messages.

## Files changed

| File | Change |
|---|---|
| `src/main/media/recording-service.ts` | Keeps failed recordings; one age rule at start |
| `src/ipc/api-param-types.ts`, `src/ipc/contracts/recording.ts` | Finalize result |
| `src/renderer/api/window/window-recording.ts` | Stop on first failure; warning |
| `src/renderer/ui/app/RecordingControlsView.ts` | One message |
| `src/renderer/api/types/window.d.ts`, `assets/editor-types/window.d.ts` | `"error"`, `warning` |
| `src/renderer/scripting/ai-vision/namespaces/window-screen.ts` | Descriptor text |
| `src/shared/i18n/en/api.ts`, `src/shared/i18n/en/shell.ts`, `assets/languages/*.lang.json` | Messages |
| `assets/guides/editors/video.md`, `assets/guides/agents/pages.md` | Failure behaviour |
| `doc/architecture/key-files/main-process.md` | Row text |
| `integration-test/tests/capabilities/recording/recording-failures.test.mjs` | New |

No change needed: `recording-handlers.ts`, `save-window-state.ts`, `VideoEditor.ts`, `window-screen.ts` (API adapter),
`media-grants.ts`, `recording-filenames.ts`.
