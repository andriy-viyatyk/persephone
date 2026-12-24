# US-2554: Content boards hand over their last edits

Epic: [EPIC-272](../../epics/EPIC-272.md). Findings: BRD-1, BRD-B5 ([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)).

## Goal

An edit that a content board still holds reaches the document before the document is saved, read for a decision, or loses its frame.
Boards that do not register a callback, and editors without a frame, behave as today.

## Background (verified in the source)

- **Why the edit is lost.** Excalidraw (`scheduleHostWrite`) and the REST Client wait 500 ms before `host.setContent()`. The shim sends
  `content.save` at once (`frame-behaviours.ts`). `TextFileModel.flushPendingEdits()` is synchronous, and `BoardContentEditorModel` gives its
  `ContentHostSlot` no flush function, because the text is in another frame.
- **Message order.** `content.set` and the response to a host request are both `postMessage` from the same frame, so they arrive in order.
  `BoardFrameEndpoint.handleMessage` applies `content.set` synchronously (router → `ContentHostBridge.setContent` → `applyBoardContent` →
  `ContentHostSlot.write`) before the awaiting caller resumes. So an answer without text is enough.
- **Why the registration needs a replay.** A board's script calls the API before the iframe `load` event. `BoardFrameSession.handleLoad` then
  calls `retire("reload")`, which clears everything the frame registered (`ChromeBridge` / `BoardFrameChrome.retireFrame` for the save
  handler). The composition's `onFrameLoaded` emits `save.handlerSync` to the **main** frame, and the shim sends its registration again.
  `HostFrameChannel.on` keeps **one** handler per event name, so the second registration must be replayed from that same handler.
- **Unchanged text marks the document modified.** `ContentHostSlot.write` does not compare, and `TextFileModel.changeContent` sets
  `modified = true` always. So the shim writes a returned text only when it differs from its own `hostContent` (what the document holds as
  far as this frame knows: `host.content` pushes and the frame's own `setContent`), and writes nothing for `undefined`.
- **No echo.** `write` arms the slot's echo guard, so the board's own text is not pushed back as `host.content`. While the document is lent
  there is no content subscription at all.
- **While the host is lent** (editor switch), the old editor's view stays mounted until `page.setMainEditor(next)`. Its frame is alive, can
  still be typed into, and its writes go into `slot.document`. `extract()` must therefore re-register the new hook for the loan, as it does
  for the synchronous one.
- **"Save changes?" gates.** `PageModel.runConfirmRelease`, `releaseBoardFromPage` and the board-window quit test `modified` *before* they
  call anything on the document. A first edit that still waits would never be asked about, so these gates need the step themselves.
- **A second ask is cheap**: a board with nothing waiting answers in one round trip and writes nothing.
- **Bundled board files** are read straight from `assets/boards` (`getAssetPath`: the repository in dev and test builds, `resources/assets`
  when packaged) and served with `Cache-Control: no-store` (`board-protocol-service.ts`). There are no cached copies; an open board page needs
  Reload. `board-shim.js` is built by the `scripts/dev.mjs` watch and read from disk for each board load.

## Design

### Protocol and shim

`src/ipc/board-bridge/frame-protocol.ts`:

```ts
// HostToBoardRequests
"content.flush": FrameMethod<NoPayload, NoPayload>;
// BoardToHostEvents
"content.flushHandler": { registered: boolean };
```

`src/board-shim/host-content-api.ts`: `persephone.host.onFlush(callback)`, last registration wins (as `onSaveRequest`).

```ts
type FlushCallback = () => string | undefined | void | Promise<string | undefined | void>;
const flushCallbacks: { callback: FlushCallback }[] = [];
const announce = () => hostFrame.emit("content.flushHandler", { registered: flushCallbacks.length > 0 });
const setContent = (content: string): void => { /* today's body of host.setContent */ };

hostFrame.handle("content.flush", async () => {
    const text = await flushCallbacks.at(-1)?.callback();
    if (typeof text === "string" && text !== hostContent) setContent(text);   // posted before the response
    return {};
});

onFlush(callback): () => void {
    if (typeof callback !== "function") throw new TypeError("persephone.host.onFlush expects a function.");
    const entry = { callback };
    flushCallbacks.push(entry);
    announce();
    return () => { const at = flushCallbacks.indexOf(entry); if (at >= 0) { flushCallbacks.splice(at, 1); announce(); } };
}
// returned beside `api` and `init`:
replayFlushHandler(): void { if (flushCallbacks.length) announce(); }
```

Replay: move the `save.handlerSync` handler out of `page-api.ts` (which returns `replaySaveHandler()` instead) into `src/board-shim.ts`,
the composer. No new event.

```ts
hostFrame.on("save.handlerSync", () => { page.replaySaveHandler(); hostContent.replayFlushHandler(); });
```

### Host: new owners (guardrail 4)

| Owner | Rule it owns |
|---|---|
| `editors/content-host/remote-edits.ts` (new): `RemoteEdits`, `pullEditorsEdits()` | the asynchronous step before the synchronous flush, and "no promise when nobody has to be asked" |
| `editors/board/frame/board-edits-flush.ts` (new): `BoardEditsFlush` | per frame: registered, the 2 s limit, not asking while a request is overdue, the log line |

`remote-edits.ts` (type-only import of the editor type, so no cycle):

```ts
export type RemoteEditPull = () => Promise<void> | undefined;   // never rejects

export function joinPulls(pulls: readonly (Promise<void> | undefined)[]): Promise<void> | undefined {
    const waiting = pulls.filter((pull): pull is Promise<void> => !!pull);
    return waiting.length ? Promise.all(waiting).then((): void => undefined) : undefined;
}
export class RemoteEdits {
    private readonly sources = new Set<RemoteEditPull>();
    add(source: RemoteEditPull): () => void { this.sources.add(source); return () => { this.sources.delete(source); }; }
    pull(): Promise<void> | undefined { return joinPulls([...this.sources].map((source) => source())); }
}
export function pullEditorsEdits(editors: readonly EditorModel[]): Promise<void> | undefined {
    return joinPulls(editors.map((editor) => editor.contentHost?.remoteEdits.pull()));
}
```

**Editors without a frame keep today's timing** because every call site is written as below. Nothing registers, `pull()` returns `undefined`
synchronously, and no `await` runs:

```ts
const pull = model.remoteEdits.pull();
if (pull) { await pull; /* re-checks */ }
```

Never write `await model.remoteEdits.pull()`, and never make `pull` an `async` function.

- `TextFileModel`: `readonly remoteEdits = new RemoteEdits();` beside `addPendingEditsHook`.
- `ContentHostSlotOptions.pullRemoteEdits?: RemoteEditPull`. `adopt()` registers it with `registerSubscription(host.remoteEdits.add(...))`,
  `extract()` with `loanUnsubs.push(...)`, both next to the `flushPendingEdits` lines.
- `BoardEditorModel`: one no-op virtual beside `applyBoardContent`:
  `attachBoardEditsSource(_source: RemoteEditPull): () => void { return () => {}; }`.
- `BoardContentEditorModel`: keeps a `Set<RemoteEditPull>`, overrides `attachBoardEditsSource`, and passes
  `pullRemoteEdits: () => joinPulls([...this.editsSources].map((source) => source()))` to the slot.
- `ContentHostBridge`: constructs `BoardEditsFlush(session, endpoint)`; `setFlushHandler(payload)`; `start()` attaches `this.flush.ask`,
  `dispose()` detaches it.
- `board-host-router.ts`: `"content.flushHandler": event("content.flushHandler", { kind: "main" }, ...)`. Only the main view is asked
  (the only one that gets `save.handlerSync`).

`BoardEditsFlush`. The request carries **no** `timeoutMs`: the class limits only its own waiting, with the existing `withTimeout`
(`renderer/core/utils/utils.ts`; no new helper). The request stays outstanding until the frame answers, fails or is retired, and until then
the frame is not asked again, whatever else it sends.

```ts
/** A healthy board answers in milliseconds, a drawing with large images in a few hundred;
 *  a user accepts two seconds on a close but not five. */
const BOARD_FLUSH_LIMIT_MS = 2_000;

export class BoardEditsFlush {
    private registered = false;
    private overdue = 0;   // requests past the limit that have not settled

    constructor(private readonly session: BoardFrameSession, private readonly endpoint: BoardFrameEndpoint) {
        session.onRetire(() => { this.registered = false; });   // the endpoint fails the pending requests
    }
    setRegistered(registered: boolean): void { this.registered = registered === true; }

    readonly ask = (): Promise<void> | undefined => {
        const stamp = this.registered && !this.overdue ? this.session.current() : undefined;
        if (!stamp) return undefined;
        let late = false;
        const settled = this.endpoint.request("content.flush", {}).then(
            () => true,
            (error: unknown) => {
                // A removed or reloaded frame just ends the wait.
                if (this.session.isCurrent(stamp.generation, stamp.frame)) this.log(errMessage(error));
                return true;
            },
        ).then((answered) => { if (late) this.overdue--; return answered; });
        return withTimeout(settled, BOARD_FLUSH_LIMIT_MS, false).then((answered) => {
            if (answered) return;
            late = true;
            this.overdue++;
            this.log("No answer within 2 seconds.");
        });
    };

    private log(reason: string): void {
        this.session.log("warn", `The board did not hand over its last edits: ${reason}`);
    }
}
```

Requests are not shared between callers inside the limit: an edit made after the first request was posted would be missed by a joined caller.
So callers that overlap in the first 2 s each have their own request (they wait side by side, not one after another); steps that follow one
another find the overdue request and do not wait.

`BoardFrameEndpoint`: add `"content.flush"` to the `methods` list in the `onRetire` handler, so a removed or reloaded frame ends the wait at
once and settles an overdue request.

`BoardWebview.retireError`: `if (method === "content.flush") return new Error(RETIRE_MESSAGES[reason].save);` (today's fall-through would
build a `CapabilityError`).

## Where the step goes

Every place where the document's text is read for a decision, written away, or loses its editor or frame.

| Place | Step | Re-check after the await |
|---|---|---|
| `TextFileIOModel.saveFile` (Ctrl+S via `content.save`, menu, Save As, `page.save()`, scripts, "Save" in the question, toast click) | **yes**, after the first `disposed` test, before reading `filePath` | `if (this.disposed) return false`; path and pipe are read after it. Two saves stay in order (responses are FIFO, then `source.queue`) |
| `SourceSync.attempt`, `secureDraft`, `write` | no: inside the queue after `saveFile` pulled. Text that waits in the board during the write is written by the board's own timer and marks the tab modified again; nothing is lost | |
| `SourceSync.handleSourceChanged` (file changed or deleted on disk) | **yes**, at the start of the queued task, and again after `readSource` | `disposed`; `pipe` is read after the first; the existing `isCurrent(before)` follows the second, so typed text stays |
| `SourceSync.reloadOnRequest` | **yes**, same two points | `disposed`, `pipe`, existing `isCurrent(before)` |
| `SourceSync.reload()` (`BoardEnvStore`, program-owned host) | no: never a board | |
| `TextFileEncryptionModel.change` (encrypt, lock, decrypt, remove) | **yes**, before each snapshot and after `compute`. A locked document refuses board writes, so this must precede the lock | `io.isDisposed`; new text makes `isCurrent` false and it computes again |
| `TextFileActionsModel.confirmRelease` (every "save changes?" for a document, board reload, rebuild switch via `page.leave.ask`) | **yes**, top of the loop, before the `skipSave` test | state is read after it |
| `PageModel.runConfirmRelease` (close tab, close others, `pages.closePage`) | **yes**, after the `recovery` / `pinSide` / `isRestoring` returns, before the `modified` tests | `if (this.pageDisposed) return false;`. `runClose` / `pendingClose` need no change |
| `PageNavigator.leaveThen` (navigation, Back / Forward) | **yes**, before `covers()` | `wanted()` and `page.mainEditor === editor`, else `continue`. No await is added between the last check and `attach` |
| `PageLeave.confirmLeave` / `covers` | no change: `leaveThen` pulled before, so the recorded stamp includes the text | |
| `transferHostInto`, before `next.switchFrom` (editor switch, Board Info) | **yes**, after `restore.ready` | `page.isInert` or `page.mainEditor !== mainAtStart` → dispose `next`, return (it holds no host yet). A second concurrent switch fails in `extract()` as today |
| `transferHostInto`, before the loan ends (after `next.restore()`: the user can still type in the old frame) | **yes** | `page.isInert` → `next.dispose()`; main editor moved on → `returnDocument()`, dispose `next` |
| `rebuildEditorOverFile` | covered by `page.leave.ask` → `confirmRelease` | |
| `PageModel.saveState` (window state on quit and language reload, page move, Duplicate) | **yes**, first line, all editors in parallel | callers below. Within `SAVE_LIMIT_MS` and main's step limit |
| `PageTransfer.giveUp` | through `saveState` each round, **plus** a second pull after `writeState`, before the `findPage` / `canBeginDetach` test (text typed during the writes) | that existing test follows the await; a new edit schedules a draft, so another round runs. No await is added between the last pending check and the removal |
| `PageTransfer.duplicate` | through `saveState` | add `if (this.model.query.findPage(pageId) !== page) return;` after it |
| `RendererEventsService.runClose`, board-mode window | **yes**, all non-right pages, before `needsReleaseConfirmationFor` | pages are read again by the loop that follows |
| `saveWindowStateForShutdown` | covered by `PageModel.saveState` | |
| `releaseBoardFromPage` (`board-lifecycle.ts`) | **yes**, before `editor.modified` | the existing statements read the editor afterwards; also check `page.mainEditor === editor`, else return `false` |
| Board Reload (toolbar, `editor.reload()`, `BoardTargetModel`) | covered: `runReloadAndWait` → `confirmRelease`, before `reloadToken++`. A board whose edit was only waiting now gets "save changes?", as a modified one does | |
| `BoardFrameSession.applyGrant`, grant change | **yes**, main frame, before `retire("grant-change")` | `alive`; `this.iframeGrant === grant` (a newer change or a revocation during the wait takes over) |
| `applyGrant`, permission lost; untrust (view disposes the frame) | no: a revoked board is not waited for | |
| `BoardFrameSession.retire("dispose")`, `load-error`, `PageModel.dispose` | no: nothing to ask. Every user path above pulled before | |
| Restart of the app (restore path), recovery pages | no: no frame; the draft holds what `saveState` pulled | |
| `page.content` getter, Script panel, compare, `EditorDraftStore` timer | no: they read the document as it is and decide nothing about it | |
| Reload of the frame's own document (`location.reload()`, automation) | no: not controlled by the host | |

A late answer (after the limit) arrives as a normal `content.set` while the editor still holds the document (after a timed-out save or
file change). After a timed-out close, switch or move there is no frame left to send it.

## Implementation plan

1. [x] `frame-protocol.ts`: the two entries above.
2. [x] `board-shim/host-content-api.ts`, `page-api.ts`, `board-shim.ts`: `onFlush`, the request handler, the replay.
3. [x] New `editors/content-host/remote-edits.ts`; `TextFileModel.remoteEdits`; `content-host-slot.ts`.
4. [x] New `editors/board/frame/board-edits-flush.ts`; `BoardFrameEndpoint.ts`; `content-host-bridge.ts`; `board-host-router.ts`;
   `BoardWebview.ts`; `BoardEditorModel.ts`; `BoardContentEditorModel.ts`.
5. [x] `TextFileIOModel.saveFile`:

   ```ts
   if (this.disposed) return false;
   const pull = this.model.remoteEdits.pull();
   if (pull) { await pull; if (this.disposed) return false; }
   const { filePath, title, deleted } = this.model.state.get();
   ```

6. [x] `TextFileActionsModel.confirmRelease`:

   ```ts
   for (;;) {
       const pull = this.model.remoteEdits.pull();
       if (pull) await pull;
       if (this.model.skipSave) return true;
   ```

7. [x] `SourceSync.handleSourceChanged`:

   ```ts
   // before
   const pipe = this.model.pipe;
   if (this.disposed || !pipe) return;
   this.model.flushPendingEdits();
   // after
   const pull = this.model.remoteEdits.pull();
   if (pull) await pull;
   const pipe = this.model.pipe;
   if (this.disposed || !pipe) return;
   this.model.flushPendingEdits();
   // ... and before the second flushPendingEdits (after readSource)
   const late = this.model.remoteEdits.pull();
   if (late) { await late; if (this.disposed) return; }
   ```

   `reloadOnRequest`: the same before `before = this.snapshot()` and before its second `flushPendingEdits()`.
8. [x] `TextFileEncryptionModel.change`: pull before the first `flushPendingEdits()` of the loop body and before the second; each followed by
   the `io.isDisposed` test.
9. [x] `PageModel.ts`:

   ```ts
   // runConfirmRelease, after `if (this.restore.isRestoring) return true;`
   const pull = pullEditorsEdits(this.editors);
   if (pull) { await pull; if (this.pageDisposed) return false; }

   // saveState
   const pull = pullEditorsEdits(this.editors);
   if (pull) await pull;
   const results = await Promise.allSettled(this.editors.map(async (e) => e.saveState?.()));
   ```

10. [x] `PageNavigator.leaveThen`:

    ```ts
    const editor = page.mainEditor;
    if (!editor || editor.survivesNavigation(sourceLink)) break;
    const pull = editor.contentHost?.remoteEdits.pull();
    if (pull) {
        await pull;
        if (!wanted() || page.mainEditor !== editor) continue;
    }
    if (page.leave.covers(editor)) break;
    if (!(await page.leave.confirmLeave(editor))) return false;
    ```

11. [x] `host-transfer.ts` `transferHostInto`:

    ```ts
    // inside the try, after `await page.restore.ready`, before `host = oldEditor?.contentHost`
    const pull = oldEditor?.contentHost?.remoteEdits.pull();
    if (pull) {
        await pull;
        if (page.isInert || page.mainEditor !== mainAtStart) { await disposeFailed(next); return; }
    }
    // before the loan ends
    if (host && took()) {
        const late = host.remoteEdits.pull();
        if (late) {
            await late;
            if (page.isInert) { await next.dispose(); return; }
            if (page.mainEditor !== mainAtStart) { returnDocument(); await disposeFailed(next); return; }
        }
        host.flushPendingEdits();
        oldEditor?.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
    }
    ```

12. [x] `PageTransfer.ts` (`giveUp` second pull, `duplicate` re-check), `RendererEventsService.runClose` (board mode),
    `board-lifecycle.ts` `releaseBoardFromPage`, as in the table.
13. [x] `BoardFrameSession.applyGrant`:

    ```ts
    this.iframeGrant = grant;
    const pull = grant && this.isMain ? this.model.contentHost?.remoteEdits.pull() : undefined;
    if (pull) { await pull; if (!this.alive || this.iframeGrant !== grant) return; }
    await this.retire(grant ? "grant-change" : "permission-lost");
    ```

14. [x] `assets/boards/excalidraw/index.html`: one serializer, a waiting save that can be taken, and the registration. The empty-scene guard
    is unchanged: a refused empty scene never creates a timer, so nothing is returned for it. `applyExternalScene` and `beforeunload` keep
    cancelling the timer. `writeCurrentSceneToHost` cancels the timer and writes at once, as today.

    ```js
    const serializeScene = () => serializeAsJSON(scene.elements, scene.appState, scene.files, "local");

    function takeWaitingSave() {
        if (saveTimer === undefined) return undefined;
        cancelScheduledSave();
        return serializeScene();
    }
    // the timer in scheduleHostWrite
    saveTimer = setTimeout(() => {
        const text = takeWaitingSave();
        if (text !== undefined && hostAttached) persephone.host.setContent(text);
    }, 500);
    // after `onContentChange`
    if (hostAttached) persephone.host.onFlush(takeWaitingSave);
    ```

    `board-manifest.json`: `"minBridgeVersion": "1.81.0"` (the convention of `terminal`: the version of the newest API it calls).
15. [x] `src/shared/board-bridge-version.ts`: `1.81.0` and: "1.81.0 adds persephone.host.onFlush(callback): before the host saves, reloads,
    switches, closes or moves a content board's document, it asks the board for text that still waits."
16. [x] Tests (below).

## Test results

Run with `npm run test:ui -- --area boards/bridge --test "flush:"` and `--area boards/excalidraw --test "flush:"`
(`--with virtual-desktop --desktop 2`), 0 skipped.

| Test | Unfixed code | Fixed code |
|---|---|---|
| flush: Ctrl+S writes the waiting edit | failed (file holds the old text) | passed |
| flush: closing after the first edit asks to save | failed (no question) | passed |
| flush: switching to Text shows the edit | failed (old text) | passed |
| flush: a change on disk does not replace a waiting edit | failed (not modified) | passed |
| flush: Reload asks before the frame goes | failed (no question) | passed |
| flush: a board that never answers costs one wait | failed (no log line) | passed |
| flush: unchanged text does not modify | passed (guard) | passed |
| flush: a late answer is not lost | failed (edit never arrives) | passed |
| flush: a board without a callback behaves as before | passed (guard) | passed |
| flush: a window reload keeps the edit | failed (edit gone) | passed |
| flush: saving inside the delay writes the new shape (excalidraw) | failed (1 element) | passed |

`npm run typecheck`: exit 0. `npm run lint`: ESLint, describe tables and import cycles pass (see the report for the
document-link check, which depends on other tasks' documents).

## Deviations

- For the unfixed run only, the fixture manifest said `minBridgeVersion` 1.80.0: with 1.81.0 the old host does not open
  the board as the editor.
- The tests close their page themselves (answering "Don't Save") before the board loses its trust; leaving it to the
  runner's cleanup left a dialog open.
- The test's tab-close click is made with the dialog option, because the question can be open before the click returns.

### After the review

- The shim runs the flush callback one request at a time, so a later request is not answered while an earlier callback
  still holds the text it took (a promise callback, a close right after `Ctrl+S`).
- `transferHostInto` watches for a closed page until after its second pull, and both pulls check it.

| Test (`flush:`) | Before | After |
|---|---|---|
| a close right after Ctrl+S waits for the text already taken (fixture mode `slow`) | failed: the file keeps the old text | passed |

All 11 `flush:` tests of `boards/bridge` passed. The closed-page case has no test.

## Concerns and decisions

- **One close waits once**, also for a board that hangs in its callback but keeps sending messages. This is stricter than the epic's "until
  it hears from it": the frame is heard from only by the answer to the outstanding request. A callback that never resolves therefore
  switches the step off for that frame until it reloads; the board's own timer still writes.
- **A callback that always returns its text** changes nothing: the shim drops unchanged text. A callback whose text differs on every call
  (a timestamp) still marks the document modified at every step. The guides keep "return `undefined` when nothing waits": it saves the
  serialization.
- **File changed on disk while an edit waits**: today the file silently replaces it; now the edit goes in, the file is not loaded, and the
  next save asks. This is the intended change.
- **Grant change** keeps the old frame for at most 2 s. Revocation does not wait.
- A board that hangs its JavaScript in a busy loop is outside this rule (no message is answered; whether the host window stays responsive
  depends on process isolation).
- `BoardEditorModel` gains one virtual method (guardrail 3): the logic lives in the two new classes.

## Test

New module `integration-test/tests/boards/bridge/content-flush.test.mjs`. Fixture `integration-test/fixtures/boards/flush/delay-board/`
(`editorKind: "content-host"`, `fileMasks: ["*.us2554"]`, `editorPriority: 200`, all permissions off, `minBridgeVersion: "1.81.0"`) and
`fixtures/boards/flush/doc.us2554`. The board has `<textarea id="text">`; `input` arms a **60 s** timer for `host.setContent`;
`onContentChange` sets the textarea and cancels the timer. `window.mode` (`"ok"`; `"same"`: always returns the textarea's text; `"late"`: answers after
3 s; `"hang"`: never resolves, and the board calls `console.log` every 200 ms from then on) is set with `editor.evaluate`; `window.unflush` is the unsubscribe. Register with `persephone.host.onFlush?.(...)`, so that the unfixed code fails at the
assertion and not at load.

Edits are trusted input in the frame (`editor.type("#text", ...)`); Ctrl+S is `editor.pressKey("Control+s")`; a tab is closed with a click
on its `[data-name="tab-close"]`. Every test resets the file.

| Test (`flush: ...`) | Steps | Asserts | On the unfixed code |
|---|---|---|---|
| Ctrl+S writes the waiting edit | type, Ctrl+S | file holds the edit; `modified` false and stays false | file holds the old text |
| closing after the first edit asks to save | type, click close; answer Save | the question appears; file holds the edit | page closes, no question |
| switching to Text shows the edit | type, `editorSwitches.switchTo("monaco")` | `content` holds the edit; `modified` true | old text |
| a change on disk does not replace a waiting edit | type, `fs.write` another text | `modified` true, content is the typed text | the board shows the file's text |
| Reload asks before the frame goes | type, `editor.reload()` (dialog), Don't Save | question; reloaded textarea holds the edit | reloads at once, edit gone |
| a board that never answers costs one wait | `pages[id].content = "x"`, `mode = "hang"` (logging), click close; answer Save | file is `x`, page closed, under 5 s from click to closed (one wait is 2 s, a wait per step is 6 s); `ui.log` holds "did not hand over" | closes in time, but no log line |
| unchanged text does not modify | `mode = "same"`, no edit, Ctrl+S, then click close | `modified` false, no question, page closes | **passes** (guard for the shim's comparison) |
| a late answer is not lost | `mode = "late"`, type, Ctrl+S | `modified` becomes true with the edit; a second Ctrl+S (mode `ok`) writes it | the edit never arrives |
| a board without a callback behaves as before | `unflush()`, type, Ctrl+S, close | file unchanged, page closes with no question | **passes** (regression guard) |
| a window reload keeps the edit (`requires: ["launch"]`) | type, `eReloadForLanguage` (`helpers/main-script.mjs` `inMain`, as `window-reload.test.mjs`) | restored page: `modified`, `content` holds the edit | edit gone |

Real board, added to `integration-test/tests/boards/excalidraw/excalidraw.test.mjs`: "flush: saving inside the delay writes the new shape".
After the editor is mounted, stretch the board's 500 ms timer in the frame, which makes it deterministic:

```js
await editor.evaluate("() => { const real = window.setTimeout; window.setTimeout = (fn, ms, ...rest) => real(fn, ms === 500 ? 60000 : ms, ...rest); }");
```

Then `addImage`, wait for `elementCount === 2`, `pages[id].save()`; assert two elements in the file and `modified` false. Unfixed: one
element. (If the evaluate does not reach the module's `setTimeout`, report it instead of replacing this with a race.)

Existing tests: none is rewritten. The three tests that wait for `modified === true` after `addImage` still pass with the 500 ms timer.
Run only the new tests: `npm run test:ui -- --area boards/bridge --test "flush:"` and `--area boards/excalidraw --test "flush:"`.

Not covered by a test (code reading): encrypt / lock, grant change, board-window quit, page move, the retired-frame case.

## Files that need no change

`board-host-frame-channel.ts`, `renderer/core/utils/utils.ts` (`withTimeout` is reused), `frame-behaviours.ts` (Ctrl+S stays as is), `board-frame-composition.ts` (`save.handlerSync` is already sent
to the main frame), `board-frame-retire-messages.ts`, `PageLeave.ts`, `PageHistory.ts`, `save-window-state.ts`, both
`editor-switch-strategies.ts`, `open-board-info.ts`, `TextHostEditorModel.ts`, `BoardEditorView.ts`, `BoardSecondaryView.ts`, main process,
`assets/boards/rest-client` (US-2555), `assets/demo-board` and `assets/board-template` (neither writes host content), type definitions (no
file lists `persephone.host` members).

## Acceptance criteria

- [ ] Ctrl+S, close, navigation, editor switch, reload and window reload inside a board's delay keep the last edit.
- [ ] The first edit of a document is asked about on close.
- [ ] A board that does not answer delays one of these actions by 2 s at most, once, also when it keeps sending messages, and is not asked
      again while that request is outstanding; a removed frame ends the wait at once.
- [ ] A callback that returns the unchanged text does not mark the document modified.
- [ ] A board without `onFlush` and every editor without a frame behave as before (no added `await`).
- [ ] Excalidraw registers `onFlush` and returns no text when nothing waits.
- [ ] `BOARD_BRIDGE_VERSION` is 1.81.0.
- [ ] `npm run typecheck`, `npm run lint` and the new tests pass; a short smoke test with a drawing.

## At epic end

`assets/guides/agents/boards/lifecycle-and-ui.md` (`onFlush` in the `persephone.host.*` bullet), `bridge-versions.md` (1.81.0),
`assets/guides/boards/custom-editors-advanced.md` (content-host section, with "return `undefined` when nothing waits"),
`assets/guides/whats-new.md`, `doc/architecture/editors.md` ("The content bridge"). No new English messages; no translations.

## Files Changed

| File | Change |
|---|---|
| `src/ipc/board-bridge/frame-protocol.ts` | `content.flush`, `content.flushHandler` |
| `src/board-shim/host-content-api.ts` | `onFlush`, request handler, replay |
| `src/board-shim/page-api.ts` | `replaySaveHandler` instead of the event handler |
| `src/board-shim.ts` | one `save.handlerSync` handler for both replays |
| `src/renderer/editors/content-host/remote-edits.ts` | new |
| `src/renderer/editors/content-host/TextFileModel.ts` | `remoteEdits` |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | pull before save |
| `src/renderer/editors/content-host/TextFileActionsModel.ts` | pull before the question |
| `src/renderer/editors/content-host/SourceSync.ts` | pull on file change and reload |
| `src/renderer/editors/content-host/TextFileEncryptionModel.ts` | pull around encryption changes |
| `src/renderer/editors/base/content-host-slot.ts` | `pullRemoteEdits`, also for the loan |
| `src/renderer/editors/base/host-transfer.ts` | pull before transfer and before release |
| `src/renderer/editors/board/frame/board-edits-flush.ts` | new |
| `src/renderer/editors/board/frame/BoardFrameEndpoint.ts` | retire list |
| `src/renderer/editors/board/frame/content-host-bridge.ts` | flush wiring |
| `src/renderer/editors/board/frame/board-host-router.ts` | registration event |
| `src/renderer/editors/board/frame/BoardFrameSession.ts` | pull before a grant rebuild |
| `src/renderer/editors/board/BoardWebview.ts` | retire error for `content.flush` |
| `src/renderer/editors/board/BoardEditorModel.ts` | `attachBoardEditsSource` |
| `src/renderer/editors/board/BoardContentEditorModel.ts` | sources; slot option |
| `src/renderer/api/pages/PageModel.ts` | pull before release and save state |
| `src/renderer/api/pages/PageNavigator.ts` | pull before the leave check |
| `src/renderer/api/pages/PageTransfer.ts` | move and Duplicate re-checks |
| `src/renderer/api/internal/RendererEventsService.ts` | board-window quit |
| `src/renderer/api/boards/board-lifecycle.ts` | pull before release |
| `src/shared/board-bridge-version.ts` | 1.81.0 |
| `assets/boards/excalidraw/index.html`, `board-manifest.json` | `onFlush`; minimum version |
| `integration-test/fixtures/boards/flush/*` | new fixture board and file |
| `integration-test/tests/boards/bridge/content-flush.test.mjs` | new tests |
| `integration-test/tests/boards/excalidraw/excalidraw.test.mjs` | one new test |
