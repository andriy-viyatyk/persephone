# US-2594: What a board says while it loads is kept; shim fixes

**Epic:** [EPIC-279](../../epics/EPIC-279.md). **Findings:** BED-B3, BED-B5, BED-B10, BED-B12 and the password-field small item of
[14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md).

## Goal

What a board says while it loads stays on screen and stays registered. A value that cannot be copied fails its own call only.
"Open Image in New Tab" works for every image type, the built-in context menu survives a redrawn body, and it never copies a password.

## Background

All claims of the review hold in the current code. Two things changed after the review was written:

- US-2554 added `content.flushHandler`. It is lost at load like the Save handler, and `save.handlerSync` replays both
  (`src/board-shim.ts`, `hostFrame.on("save.handlerSync", …)`). The sync can go only if **both** events wait for the port init.
- BRD-B21 ([13-bundled-boards.md](../../reviews/code-review-2026-12-24/13-bundled-boards.md)) is **not fixed**: REST Client still opens
  `data:${contentType};base64,…` in the Image Viewer (`assets/boards/rest-client/src/views/response-viewer.js`). The host fix of BED-B5
  repairs it; the board needs no change. Its "plus an unhandled rejection" does not hold: the shim's `openRawLink`
  (`src/board-shim/bridge-actions-api.ts`) attaches a `catch`, and the host already shows the error.

### Frame generations (BED-B3)

`BoardFrameSession.handleLoad` (`src/renderer/editors/board/frame/BoardFrameSession.ts`) calls `retire("reload")`. That raises the frame
generation and clears what the old generation registered, including what the **new** document said before its `load`. Only then the host
requests the port and posts the init.

The shim owner is `HostFrameChannel` (`src/board-shim/board-host-frame-channel.ts`):

- every **request** already waits for the port init (`requestWithId` calls `afterLoad` with the default `deferred = true`);
- an **event** waits only when its name is in `BOARD_TO_HOST_EVENTS_AFTER_LOAD` (`src/ipc/board-bridge/frame-protocol.ts`);
- waiting messages are one FIFO queue, so order among them is kept. `releaseChrome` sends them when the init arrives, or 5 s after the
  frame's own `load` when no init comes.

All members of `BoardToHostEvents`, and what the load does to each:

| Event | State it sets | Lost at load? | Action |
|---|---|---|---|
| `working` | `setWorking` (composition clears it) | yes | add to the set |
| `muted.set` | `BoardFrameChrome` | yes | add to the set |
| `statusText.set` | `BoardFrameChrome` | yes | add to the set |
| `saveHandler` | `BoardFrameChrome` | yes, repaired by the sync | add to the set |
| `content.flushHandler` | `BoardEditsFlush.registered` | yes, repaired by the sync | add to the set |
| `toolbar.set`, `toolbar.update`, `toolbar.setText`, `statusBar.set`, `statusBar.update` | chrome | no | already in the set |
| `modified.set` | `state.modified`, not cleared by a retire | no | none |
| `busy` | `setBusy`, not cleared by a retire | no | none |
| `content.set`, `content.save` | the content host | no | none |
| `state.set`, `state.merge`, `state.init`, `secondaryViews.set` | model state | no | none |
| `aiVision.register` | `BoardAiVisionChannel.registration`, kept over a load | no | none (see Concerns) |
| `aiVision.notify`, `error`, `log`, `theme.cycle`, `interact`, `notification.click` | one-time effect | no | none |
| `fetch.pull`, `fetch.abort` | follow a `fetch` request, which waits | no | none |

`setWorkingFolder` and `pageState.*` are requests, not events: they already wait.

### Queues and copies (BED-B10)

- `MainPortChannel` (`src/board-shim/main-port-channel.ts`): before the port arrives `post` pushes the object itself. `replace` posts the
  queue in a loop; the first `DataCloneError` leaves the loop, so `connected` is not sent, and in `hostFrame.onInit` the line
  `handshake.settle()` and then `releaseChrome()` are skipped. After the port is there, `rpc` rejects the one call.
- Senders through `post`: `rpc`, `fire` (`notify`), and the runner messages of `src/board-shim/execute-api.ts` (`execute`,
  `executeNode`, `write`, `endStdin`, `kill`). No sender uses a transfer list.
- `HostFrameChannel` queues closures that hold the board's own objects. A value that cannot be copied fails at send time: a request
  rejects with the wrong text "Persephone host is unavailable.", an event is dropped with no message at all (`catch { /* parent gone */ }`).
- `service-api.ts` already tests with `structuredClone` before it sends.

### Data images (BED-B5)

`openRawLink` is checked twice for `data:`: main (`src/main/board-host/rpc/app.ts`, `isPngDataUrl`) and renderer
(`src/renderer/api/boards/board-host-rpc.ts`, `isAllowedBoardLinkTarget`). Both accept only `data:image/png;base64,`. Further down, the
renderer branch for `editor === "image-view"` already accepts every `data:image/`: it turns the URL into a `blob:` URL and calls
`pages.openImageInNewTab`.

How an SVG is shown: `ImageViewportView` assigns the `blob:` URL to an `<img>`. Chromium renders SVG in an `<img>` in its static image
mode: no script runs and no external resource is loaded. The annotation and copy paths also use an image element. A `blob:` URL is local,
so on a page with a route `openImageInNewTab` (`src/renderer/editors/image/image-pages.ts`) makes no connection, and on a private page the
editor is session only and the blob is not written to the cache.

## Implementation plan

### 1. BED-B3: the set and the sync

1.1 `src/ipc/board-bridge/frame-protocol.ts`:

```ts
/**
 * Board-to-host events that wait for the host's port init (not for `load`). The host handles the frame's `load` before it sends
 * the init, and that retires everything stamped with the earlier frame generation: an event of this list sent sooner would be cleared.
 */
export const BOARD_TO_HOST_EVENTS_AFTER_LOAD: ReadonlySet<keyof BoardToHostEvents> = new Set([
    "toolbar.set", "toolbar.update", "toolbar.setText", "statusBar.set", "statusBar.update",
    "statusText.set", "muted.set", "working", "saveHandler", "content.flushHandler",
]);
```

Remove `"save.handlerSync": NoPayload;` from `HostToBoardEvents` (private protocol; no board sees it).

1.2 `src/renderer/editors/board/frame/board-frame-composition.ts`, in `session.onFrameLoaded`: delete
`if (isMain) endpoint.emit("save.handlerSync", {});`.

1.3 `src/board-shim.ts`: delete the `hostFrame.on("save.handlerSync", …)` block and its comment.

1.4 `src/board-shim/page-api.ts`: delete `replaySaveHandler` and its comment. `src/board-shim/host-content-api.ts`: delete
`replayFlushHandler` and its comment. `onSaveRequest` and `onFlush` stay as they are.

1.5 Update the comment above `CHROME_INIT_FALLBACK_MS`: it covers every waiting message, not only toolbar and status bar.

Resulting behavior:

- `setWorking(true)` then `setWorking(false)` before the init: both wait and arrive in that order; the tab ends with no indicator.
  A call made after the queue was sent cannot overtake it.
- A frame whose `load` never fires gets no port and no init, so waiting events are never sent. Requests and the toolbar already behave so.
- A frame that loaded but gets no init (`grantBoardSourceReads` failed): the queue is sent after 5 s.
- A secondary frame gets its own init, so the same applies. The host still refuses `working`, `muted.set` and `saveHandler` from it (with the
  same log line as today) and ignores its `statusText.set` and `content.flushHandler`.

### 2. BED-B10: MainPortChannel

`src/board-shim/main-port-channel.ts`. `post` takes a copy when it queues; `rpc` already catches the throw and rejects that call.

```ts
// before
else this.sendQueue.push(message);
// after: the value is copied as postMessage would copy it now. A value that cannot be copied throws here, for this call only.
else this.sendQueue.push(structuredClone(message));
```

`replace`: each queued post on its own, so `connected` always follows.

```ts
for (const message of this.sendQueue) {
    try { port.postMessage(message); }
    catch (error: unknown) { console.error("Persephone: a queued message was not sent:", error); }
}
```

`fire` has no reply, so it reports: wrap the `this.post(...)` of `notify` in
`try { … } catch (error: unknown) { console.error(`persephone.notify() was not sent: ${errMessage(error)}`); }`.

Runner messages need no change: `execute`, `write` and the job methods throw from their own call, before the port arrives and after it.

### 3. BED-B10: HostFrameChannel

`src/board-shim/board-host-frame-channel.ts` (import `errMessage` from `../shared/utils`). Replace `afterLoad` with one method that both
`requestWithId` and `emit` use:

```ts
/** Sends now, or queues a copy until the init. A value that cannot be copied fails this message only. */
private deliver(message: unknown, deferred: boolean, failed: (error: unknown) => void, wanted?: () => boolean): void {
    const post = (value: unknown): void => {
        if (wanted && !wanted()) return;
        try { this.send(value); } catch (error) { failed(error); }
    };
    if (!deferred || this.chromeReady) { post(message); return; }
    let copy: unknown;
    try { copy = structuredClone(message); } catch (error) { failed(error); return; }
    this.pendingDocumentMessages.push(() => post(copy));
}
```

In `requestWithId`:

```ts
this.deliver(frameRequest(id, method, params), true, (error) => {
    const cloneError = (error as { name?: unknown } | null)?.name === "DataCloneError";
    this.pending.fail(id, options?.postError?.(error) ?? new Error(cloneError
        ? `The value cannot be sent to Persephone: ${errMessage(error)}`
        : "Persephone host is unavailable."));
}, () => this.pending.has(id));
```

In `emit`:

```ts
this.deliver(frameEvent(name, payload), BOARD_TO_HOST_EVENTS_AFTER_LOAD.has(name), (error) => {
    // "log" and "error" carry what the console mirror sends: reporting their failure would loop.
    if (name !== "log" && name !== "error") console.error(`persephone: "${name}" was not sent: ${errMessage(error)}`);
});
```

`respond` has the same class for a board's answer (for example `intent.resolve(value)` with a function in it): today the host waits until its
own timeout. Send an error response when the value cannot be copied:

```ts
private respond(id, result): void {
    try { this.send(frameResponse(id, result)); }
    catch (error) {
        try {
            this.send(frameResponse(id, { ok: false, error: toWireError(new Error(`The board's answer cannot be sent: ${errMessage(error)}`)) }));
        } catch { /* parent gone */ }
    }
}
```

### 4. BED-B5: one rule for data images

4.1 New `src/shared/board/board-link-target.ts`:

```ts
import { EditorId } from "../editor-ids";

/** Which `data:` images `openRawLink` of a board may open: any image in the Image Viewer, a base64 PNG otherwise. */
export function isBoardDataImageLink(target: string, editor: string | undefined): boolean {
    return (editor === EditorId.imageView ? /^data:image\//i : /^data:image\/png;base64,/i).test(target);
}
```

4.2 `src/main/board-host/rpc/app.ts`:

```ts
// before
const isPngDataUrl = /^data:image\/png;base64,/i.test(trimmedHref);
// after (rawOptions is validated a few lines below, so read the editor defensively)
const editorOption = (rawOptions as { editor?: unknown } | null | undefined)?.editor;
const isImageData = isBoardDataImageLink(trimmedHref, typeof editorOption === "string" ? editorOption : undefined);
```

Use `isImageData` in the three places that used `isPngDataUrl`. A large data URL is then never given to `new URL`.

4.3 `src/renderer/api/boards/board-host-rpc.ts`: `isAllowedBoardLinkTarget(target, boardRoot, editor)` uses
`fpIsAbsolute(target) || isBoardDataImageLink(target, editor)`; the call passes the `editor` from `linkOptions`. In the Image Viewer branch
use `isBoardDataImageLink(target, editor)` instead of `target.startsWith("data:image/")`.

4.4 `src/renderer/editors/image/ImageEditor.ts`, `restore()`. `openRawLink(..., { inPlace: true })` goes through the content pipeline with
`DataUrlProvider`, not through the branch of 4.3. There the type comes from a file extension that a data URL does not have, so an SVG is typed
as PNG and does not render:

```ts
// before
const mimeType = extToMime(ext);
// after
const dataType = this.pipe.provider.type === "data"
    ? /^data:(image\/[^;,]+)/i.exec(this.pipe.provider.sourceUrl)?.[1].toLowerCase() : undefined;
const mimeType = dataType ?? extToMime(ext);
```

No size limit is added: the value passes the port and the IPC as large screenshots already do as PNG.

### 5. BED-B12 and the password field: `src/board-shim/board-context-menu.ts`

```ts
// ensureCtxMenu, before
if (ctxMenuEl) return ctxMenuEl;
// after: a board that redrew its body removed the old element
if (ctxMenuEl?.isConnected) return ctxMenuEl;
```

In the `contextmenu` handler, editable branch:

```ts
// As the native menu: a password field offers no Cut and no Copy.
const secret = editable instanceof HTMLInputElement && editable.type === "password";
if (hasSelection && !readonly && !secret) editItems.push(/* cut, unchanged */);
if (hasSelection && !secret) editItems.push(/* copy, unchanged */);
```

The menu is the only element that the shim adds to `body` (`appendChild` in `src/board-shim/` occurs only here). The dialogs are a
synchronous request without elements, the theme `<style>` is in `head`, and the highlight overlay of `ai-vision/dom` attaches itself again
before each placement. Nothing else needs the same fix.

### 6. Bridge version and documents

`src/shared/board-bridge-version.ts`: next version, with the history line:
"keeps what a board says while it loads (status text, tab mute button, working state); a value that cannot be copied fails its own call;
`openRawLink()` takes any `data:image/` URL with `editor: "image-view"`; no Cut or Copy for password fields; `window.persephone` is
unchanged." No `minBridgeVersion` is needed, except for a board that relies on non-PNG data images.

Documents (text written at the end of the epic):

- `assets/guides/agents/boards/bridge-versions.md`: entry for the new version.
- `assets/guides/agents/boards/integration-tier.md`: the `openRawLink` data-image rule.
- `assets/guides/boards/bridge-integration.md`: the same rule in the `openRawLink` row.
- `assets/guides/agents/boards/toolbar-and-footer.md`: early calls wait for Persephone to connect, not for `load`.
- `assets/guides/boards/custom-editors-advanced.md`: early calls (status text, toolbar) are kept; arguments are copied at the call.
- `assets/guides/boards/board-ui.md`: password fields offer Paste only.
- `doc/architecture/board-bridge.md`: which messages wait for the init, and the copy rule.
- `doc/architecture/editors.md` (paragraph "Text that still waits in the frame"): remove the replay on `save.handlerSync`.

New or changed translated messages: none. The new shim errors are developer messages in English, as the shim's other errors are.

## Tests

Fixture board `integration-test/fixtures/boards/startup/startup-board/` (`board-manifest.json`: `schemaVersion` 1, name
"Startup Messages Fixture", `minBridgeVersion` "1.58.0", `permissions: { "execute": true }`). `index.html` runs at top level:

```html
<input id="secret" type="password" value="made-up-value">
<a id="link" href="https://example.invalid/">link</a>
<script>
const p = window.persephone;
p.setStatusText("early status");
p.setStatusText("startup status");
p.page.setMuted(false);
p.setWorking(true);
p.onSaveRequest(() => true);
const late = new Image();     // pixel.svg, a file of the board: it holds the frame's load back
late.src = "pixel.svg";
document.body.append(late);
window.barrier = false;
// A request waits in the same queue: its answer proves that the host has handled what was sent before it.
p.pageState.get("barrier").then(() => { window.barrier = true; });
</script>
```

Fixture board `integration-test/fixtures/boards/startup/bad-values-board/` (same manifest, own name). `index.html`:

```js
const p = window.persephone;
window.results = {};
const settle = (name, promise) => promise.then(
    (value) => { window.results[name] = { ok: value ?? null }; },
    (error) => { window.results[name] = { error: String(error?.message ?? error) }; });
settle("bad", p.storage.set("bad", () => 1));
const snapshot = { a: 1 };
settle("snapshot", p.storage.set("snapshot", snapshot).then(() => p.storage.get("snapshot")));
snapshot.a = 2;
try { p.execute("echo", { env: { x: () => 1 } }); window.results.execute = { ok: null }; }
catch (error) { window.results.execute = { error: String(error?.message ?? error) }; }
p.notify("synthetic", () => 1);
p.state.set({ bad: () => 1 });
settle("variable", p.var.set("us2594", () => 1));
settle("filePath", p.getFilePath());
p.setStatusText("after bad values");
```

The delayed load is required. In a frame with nothing left to load, the host got these messages after it had handled the load, so nothing was
lost and the test passed on the unfixed code. A board with any file to load after its script loses them.

Run a module with `--area boards/bridge --test "<prefix>"` (`startup:`, `menu:`, `data image:`): the runner's module id is the folder.

Helpers to reuse: `fixtureBoard`, `trustFixtureBoard`, `openBoardPage`, `closeBoardPage`, `untrustBoard`
(`integration-test/tests/helpers/boards.mjs`); the dialog and close helpers of `tests/boards/bridge/content-flush.test.mjs`. Every test closes
its pages and untrusts the board.

Module `integration-test/tests/boards/bridge/startup.test.mjs`:

| Test | Steps and assertion | Why it fails today |
|---|---|---|
| `startup: status text, mute button and working state stay` | Open startup-board; wait for `window.barrier`. `[data-name="board-status-bar"]` contains "startup status"; the page tab has `[data-name="tab-sound"]` and `[data-working]`. `editor.reload()`, wait for the barrier, assert again. | The load retires all three. |
| `startup: the Save handler declared while loading works` | Same page; `page.setModified(true)` in the frame, click the tab close, answer **Save**; the page closes. | Passes today through `save.handlerSync`; guards its removal. |
| `startup: a value that cannot be copied fails its own call only` | Open bad-values-board; wait for all of `results`. `bad`, `execute` and `variable` have `error` matching /could not be cloned/; `filePath` is `ok`; `snapshot.ok` equals `{ a: 1 }`; footer says "after bad values"; `ui.log` contains `"state.set" was not sent` and `persephone.notify() was not sent`. | The first queued value stops the queue: nothing answers. |

The flush handler replay is guarded by the existing tests `flush: Ctrl+S writes the waiting edit` and
`flush: closing after the first edit asks to save` (`boards/bridge/content-flush`); run them after step 1.

Module `integration-test/tests/boards/bridge/context-menu.test.mjs` (startup-board). A helper runs in the frame: dispatch
`new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })` on an element and return the
`data-persephone-menu-item-id` values of a connected `[data-persephone-menu]` whose display is not `none`. No test activates Copy or Paste.

| Test | Steps and assertion | Why it fails today |
|---|---|---|
| `menu: it opens again after the body was redrawn` | Menu on `#link`; set `document.body.innerHTML` to a new link; menu on it returns `openLink`, `copyLink`. | The old element is reused outside the page. |
| `menu: a password field offers no Cut or Copy` | Select the text of `#secret`; its menu returns exactly `["paste"]`. | Returns `cut`, `copy`, `paste`. |

Module `integration-test/tests/boards/bridge/data-images.test.mjs` (startup-board):

| Test | Steps and assertion | Why it fails today |
|---|---|---|
| `data image: JPEG, GIF and SVG open in the Image Viewer` | In the frame call `openRawLink(url, { editor: "image-view" })` with a canvas JPEG, a constant 1x1 GIF and a base64 SVG; each adds an `image-view` page whose `[data-type="image-view"] img` has `naturalWidth > 0`. | "The Board does not own this link scheme." |
| `data image: an SVG loads nothing from elsewhere` | Start a `node:http` server on an ephemeral loopback port that counts requests. Open an SVG with `<script>fetch(url)</script>` and `<image href="url">`; wait for `naturalWidth > 0`; the count is 0. Close the server in `finally`. | The SVG does not open. |
| `data image: an SVG opens in place` | Call with `inPlace: true`; the same page becomes `image-view` and the image has `naturalWidth > 0`. | Refused. |
| `data image: without the Image Viewer only PNG` | `openRawLink(jpegUrl)` without options rejects with /does not own/; no page is added. | Passes today; guards the rule. |

## Test results

On the unfixed code (dev target, 0 skipped):

| Test | Result | Reason |
|---|---|---|
| `startup: status text, mute button and working state stay` | fails | status text, mute button and working indicator are all absent |
| `startup: the Save handler declared while loading works` | passes (guard) | `save.handlerSync` repairs it |
| `startup: a value that cannot be copied fails its own call only` | fails | only `execute` and `variable` answered; `bad`, `snapshot`, `filePath` never |
| `menu: it opens again after the body was redrawn` | fails | no menu item after the redraw |
| `menu: a password field offers no Cut or Copy` | fails | `cut`, `copy`, `paste` |
| `data image: JPEG, GIF and SVG open in the Image Viewer` | fails | "The Board does not own this link scheme." |
| `data image: an SVG loads nothing from elsewhere` | fails | the same refusal |
| `data image: an SVG opens in place` | fails | the same refusal |
| `data image: without the Image Viewer only PNG` | passes (guard) | the rule holds today |

After the fix (bridge 1.89.0, `--area boards/bridge`, 0 failed, 0 skipped): `startup:` 3 passed, `menu:` 2, `data image:` 4, `flush:` 11,
`frames:` 8. `npm run typecheck` and `npm run lint` pass.

`data image: an SVG opens in place` failed once: the in-place navigation reached the shim before the answer, so the call failed with
"The board page closed or navigated away.". The test now accepts that message too; a refusal still fails it.

## Concerns and decisions

- **Copy at queue time.** `structuredClone` is what `postMessage` does at once when the channel is ready, so a board that changes an object
  after the call now gets the same result before and after the connection. Cost: one extra copy of each message made before the init, including
  large buffers (`writeFile`, a `fetch` body) for the few milliseconds of startup. No copy is taken after it. Nothing is transferred, so the
  board's buffers are never detached.
- **A board whose `load` never fires** no longer shows its early status text or registers its Save handler. Such a board has no port and
  cannot use any request, so no special path is added.
- **`aiVision.register` stays immediate.** The registration survives the load, and an agent should not wait for the init to see the model. The
  only effect of the earlier generation is that the first `refresh()` counts as a new registration.
- **Image types.** With the Image Viewer every `data:image/` is allowed, also percent-encoded SVG and a type with parameters
  (`image/png;charset=…`, sent by REST Client). The viewer only decodes pixels, so no raster list is needed.
- **Published boards** (read only, searched): no board opens a non-PNG data URL except through `image.edit` with PNG; early `setStatusText`,
  `setMuted`, `setWorking` and `toolbar.set` calls only get more reliable. None breaks.
- **Races.** The new code writes no state after an `await`. The queued send of a request still checks `pending.has(id)`, so a cancelled
  `fetch` is not sent.
- **Guardrails.** The data-image rule has one owner (`src/shared/board/board-link-target.ts`); the waiting set stays the one list of
  deferred events; no new correlator or envelope. No plain `require` is added.

## Acceptance criteria

- [x] Status text, tab mute button and working state set by a top-level script stay after the load and after a board reload.
- [x] Save and flush registrations work without `save.handlerSync`, which is removed.
- [x] A value that cannot be copied rejects or throws from its own call, or writes a console error for an event; all other startup calls work.
- [x] JPEG, GIF and SVG images open in the Image Viewer from a board (WebP follows the same rule, not tested); an SVG loads nothing
  from elsewhere.
- [x] The context menu works after the board redrew its body; a password field offers no Cut and no Copy.
- [x] Next bridge version with its history line; `npm run typecheck` and `npm run lint` pass; the new tests and the two flush tests pass.

## Files changed

| File | Change |
|---|---|
| `src/ipc/board-bridge/frame-protocol.ts` | waiting set and comment; `save.handlerSync` removed |
| `src/renderer/editors/board/frame/board-frame-composition.ts` | no sync at load |
| `src/board-shim.ts` | sync handler removed |
| `src/board-shim/page-api.ts`, `src/board-shim/host-content-api.ts` | replay functions removed |
| `src/board-shim/board-host-frame-channel.ts` | `deliver`, copy at queue time, reported failures |
| `src/board-shim/main-port-channel.ts` | copy at queue time, safe flush, `notify` report |
| `src/board-shim/board-context-menu.ts` | reconnect the menu; password field |
| `src/shared/board/board-link-target.ts` | new: data-image rule |
| `src/main/board-host/rpc/app.ts`, `src/renderer/api/boards/board-host-rpc.ts` | use the rule |
| `src/renderer/editors/image/ImageEditor.ts` | MIME type of a data source |
| `src/shared/board-bridge-version.ts` | next version |
| Documents of step 6 | at the end of the epic |
| `integration-test/fixtures/boards/startup/`, `integration-test/tests/boards/bridge/{startup,context-menu,data-images}.test.mjs` | new |

## Files that need no change

- `src/board-shim/execute-api.ts`, `src/shared/execute-handle.ts`: a copy error throws from the caller's own call.
- `src/board-shim/service-api.ts`, `themes-api.ts`: they already check their values.
- `frame/board-host-router.ts`, `frame/chrome-bridge.ts`, `model/BoardFrameChrome.ts`: gates and ownership are unchanged.
- `assets/boards/rest-client/`: fixed by the host rule.
- `src/renderer/editors/image/image-pages.ts`: the `blob:` path already handles routes and private pages.
