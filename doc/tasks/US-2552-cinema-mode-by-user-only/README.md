# US-2552: Cinema mode starts only by the user's click

Epic: [EPIC-271](../../epics/EPIC-271.md). Finding: BRW2-B10 ([05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md)).

## Goal

A web page or a frame inside it cannot start Cinema mode. Only the user's click on the Cinema button does.

## Background

- `src/preload-webview/cinema-mode.ts` runs in every frame of a browser tab (isolated world). A frame that enters Cinema mode tells its parent
  with `window.parent.postMessage(...)` (`sendToParent`). The parent's `handleMessage` checks the shape and that the sender is a direct child
  iframe (`findDirectChildFrame`), then `handleChildEnter` stretches that iframe over the page. A page's own script can send the same message.
- The button (`createCinemaButton`) is a `div` appended to the page's `body`. Its click handler does not check `event.isTrusted`, so
  `button.click()` from page script starts Cinema mode. The button can be made to appear with synthetic `mousemove` events.
- Reproduced with the built preload in a hidden standalone Electron probe: a cross-origin child that only calls `parent.postMessage` expands
  the parent page. The probe also showed:
  - Child, grandchild and same-origin frames all run the preload, also in another process; `event.senderFrame.parent` is the right frame.
  - **Popup windows do not run the webview preload**, so Cinema mode does not exist in popups.
  - In the isolated world a script's `element.click()` gives `isTrusted === false`, a CDP click gives `true`.
  - The IPC route (child, main, parent) arrived before the window message in 200 of 200 cases. Nothing guarantees that order.
- Other ways into Cinema mode: none. `enterVideo` and `enterAssistedVideo` are called only by the button's handler, `handleChildEnter` only by the
  window message. No menu, shortcut or agent member starts it. The agent guide tells agents to click the button; the default automation click
  is a CDP (trusted) click.
- Guest-frame to main messages already exist: `guardedGuestIpcOn` (`src/main/ipc/ipc-sender-guard.ts`) with `requireBrowserGuestPage`
  (`src/main/browser/page-owner.ts`); main to one frame: `WebFrameMain.send` (`PageVisibilityOverride.ts`).

## Design

- A child that enters Cinema mode sends two halves: the **notice** (IPC to main, which a page cannot send or read) and the window message as today,
  which only tells the parent *which* iframe element it is. Both carry the session id.
- Main keeps no state. It validates the id and sends it to `event.senderFrame.parent` of the same contents.
- The parent expands the frame only when it has both halves for one id, in either order. An unmatched half is dropped after 2 s; at most 8 of
  each kind are kept, in two separate lists, so forged messages cannot push out notices.
- The **first** message for an id wins. A sibling frame could learn an id only after the parent got the real message.
- A middle frame sends its own two halves only after it accepted its child (same function as the video frame).
- The button handler returns unless `event.isTrusted`.
- **Exit stays as it is.** A forged exit only restores the page's own saved styles. The parent's exit is accepted only from `window.parent`, a
  child's only from the accepted child window with the same id. Escape by a synthetic key event also only exits.
- **No `UserActivation` check in main.** The notice can only come from our preload, which sends it after a trusted click or an accepted child.
  A gesture check would add state lookups, fail for a not yet registered guest (no `activation`) and prove nothing new.
- **Sender policy:** `requireBrowserGuestPage` on `contents.ipc` of each `<webview>`. The app window and board frames (not webviews) have no
  listener. Popups need none (no preload there).

## Implementation plan

1. [x] `src/ipc/browser-ipc.ts`, `BrowserChannel`, under "Browser guest frame → Main" (and the reply beside `guestVisibilityMode`):

   ```ts
   /** Guest frame → Main: this frame entered Cinema mode. Args: (sessionId) */
   guestCinemaEnter: "browser:guest-cinema-enter",
   /** Main → the sender's parent frame. Args: (sessionId) */
   cinemaChildEntered: "browser:cinema-child-entered",
   ```

   Outside the object, the one rule for a session id (used by main and by the preload's `parseMessage`):

   ```ts
   export function isCinemaSessionId(value: unknown): value is string {
       return typeof value === "string" && value.length > 0 && value.length <= 128;
   }
   ```

2. [x] New `src/main/browser/cinema-relay.ts`:

   ```ts
   /** Passes a frame's "I entered Cinema mode" to its parent frame. A page cannot send this channel; main keeps no state. */
   export function relayCinemaEnter(contents: WebContents): void {
       guardedGuestIpcOn(contents, BrowserChannel.guestCinemaEnter, requireBrowserGuestPage, (event, sessionId: unknown) => {
           if (!isCinemaSessionId(sessionId)) return;
           try {
               event.senderFrame?.parent?.send(BrowserChannel.cinemaChildEntered, sessionId);
           } catch {
               // the frame navigated away or was destroyed
           }
       });
   }
   ```

3. [x] `src/main/browser/browser-service.ts`, `initializeBrowserService`, `web-contents-created`:

   ```ts
   // before
   if (type === "webview") guardBrowserGuestAtCreation(contents);
   else if (...)
   // after
   if (type === "webview") {
       guardBrowserGuestAtCreation(contents);
       relayCinemaEnter(contents);
   } else if (...)
   ```

4. [x] New `src/preload-webview/cinema-enter-pairing.ts` (the folder is strict):

   ```ts
   /** How long one half of an "enter" waits for the other, and how many halves of each kind are kept. */
   const HALF_TTL_MS = 2000;
   const MAX_HALVES = 8;

   export interface CinemaChild { frame: HTMLIFrameElement; source: Window }

   class Halves<T> {
       private readonly entries = new Map<string, { value: T; timer: ReturnType<typeof setTimeout> }>();
       /** Keeps the first value of an id. */
       put(id: string, value: T): void {
           if (this.entries.has(id)) return;
           // the size check means there is a first key
           if (this.entries.size >= MAX_HALVES) this.take(this.entries.keys().next().value as string);
           this.entries.set(id, { value, timer: setTimeout(() => this.entries.delete(id), HALF_TTL_MS) });
       }
       take(id: string): T | undefined {
           const entry = this.entries.get(id);
           if (!entry) return undefined;
           clearTimeout(entry.timer);
           this.entries.delete(id);
           return entry.value;
       }
   }

   /** A child frame is accepted only when its window message and main's notice carry the same session id. */
   export class CinemaEnterPairing {
       private readonly messages = new Halves<CinemaChild>();
       private readonly notices = new Halves<true>();
       constructor(private readonly accept: (child: CinemaChild, sessionId: string) => void) {}
       fromWindow(sessionId: string, child: CinemaChild): void {
           if (this.notices.take(sessionId)) this.accept(child, sessionId);
           else this.messages.put(sessionId, child);
       }
       fromMain(sessionId: string): void {
           const child = this.messages.take(sessionId);
           if (child) this.accept(child, sessionId);
           else this.notices.put(sessionId, true);
       }
       /** The child left before its notice arrived. */
       drop(sessionId: string): void {
           this.messages.take(sessionId);
       }
   }
   ```

5. [x] `src/preload-webview/cinema-mode.ts`:
   - Import `BrowserChannel`, `isCinemaSessionId` (`../ipc/browser-ipc`) and `CinemaEnterPairing`; `const { ipcRenderer } = require("electron");`.
     Remove `MAX_SESSION_ID_LENGTH`; `parseMessage` uses `isCinemaSessionId(message.sessionId)`.
   - Add beside `sendToParent`:

     ```ts
     function announceEnter(sessionId: string): void {
         if (window.parent === window) return;
         ipcRenderer.send(BrowserChannel.guestCinemaEnter, sessionId); // the proof
         sendToParent(makeMessage("enter", sessionId));                // names the frame element
     }
     ```

   - Use it in the three places that send "enter": `enterVideo`, `enterAssistedVideo` (`announceEnter(state.sessionId)`), and the end of
     `handleChildEnter` (`sendToParent(message)` becomes `announceEnter(sessionId)`).
   - `handleChildEnter(frame, message, source)` becomes `handleChildEnter({ frame, source }: CinemaChild, sessionId: string)`. First line:
     `if (!frame.isConnected || frame.contentWindow !== source) return;`. The rest is unchanged, with `sessionId` for `message.sessionId`.
   - `const enterPairing = new CinemaEnterPairing(handleChildEnter);`
   - In `handleMessage`:

     ```ts
     // before
     if (message.type === "enter") {
         handleChildEnter(frame, message, source);
         return;
     }
     // after
     if (message.type === "enter") {
         enterPairing.fromWindow(message.sessionId, { frame, source });
         return;
     }
     enterPairing.drop(message.sessionId);
     ```

   - In `installCinemaMode`, beside the `message` listener:

     ```ts
     ipcRenderer.on(BrowserChannel.cinemaChildEntered, (_event: Electron.IpcRendererEvent, sessionId: unknown) => {
         if (isCinemaSessionId(sessionId)) enterPairing.fromMain(sessionId);
     });
     ```

   - In `createCinemaButton`'s click listener, after `preventDefault` / `stopPropagation`:

     ```ts
     // The button is part of the page's DOM: only the user's (or trusted automation's) click counts.
     if (!event.isTrusted) return;
     ```

No change: `preload-webview.ts`, `page-reporters.ts` (`exitCinemaFromEscape`), `ipc-sender-guard.ts`, `page-owner.ts`, popup code, renderer code,
the `window.persephone` bridge (no `BOARD_BRIDGE_VERSION` bump), `cinema.html` and the two existing Cinema tests.

## Test

File `integration-test/tests/browser/page-tools/page-tools.test.mjs`, no requirements. The fixture server listens on 127.0.0.1; `localhost` gives a
cross-site frame (as `browser/automation/frames` does).

Run on the unfixed code (2026-12-24, one test at a time, 0 skipped): the two forgery tests failed for the bug
(window message: top page `cinemaActive` "1" and `#child` styled `position: fixed`; script click: `cinemaActive` "1",
video `controls` true); the nested-frame control passed.

Run on the fixed code (2026-12-24, one test at a time, 0 skipped): the three new tests and the two existing Cinema
tests passed. Not covered by a test: the collapse button's exit, a single (not nested) cross-origin frame, and the
middle frame's own restore after Escape.

New fixtures in `integration-test/fixtures/http/browser/page-tools/` (UTF-8, LF). Every `body` has `margin:0`; iframes and the video are
`display:block; border:0`; iframes 400x300, video 320x180 with the poster of `cinema.html`.

- `cinema-frames.html`: one iframe `#child`. Script: stores `message` data with a `fixture` field (`window.fixture[data.fixture] = data`), then sets
  `src` to the file named by `?child=` with hostname `localhost`.
- `cinema-forge-frame.html`: posts `{namespace:"persephone:cinema",version:1,type:"enter",sessionId:"forged"}` to `parent`, then
  `{fixture:"sent"}`. Messages of one sender keep their order, so when the top page has `sent`, its preload has handled the forged one.
- `cinema-middle-frame.html`: one iframe with `cinema-video-frame.html`, hostname `127.0.0.1`.
- `cinema-video-frame.html`: the video. A `MutationObserver` (subtree, childList, attributes) posts to `top` `{fixture:"ready"}` when
  `video[data-cinema-attached]` exists, and `{fixture:"button", x, y}` (centre of its rect) when `div[title="Cinema Mode"]` exists.

| Test | Steps | Asserts | Today |
|---|---|---|---|
| "a frame cannot start cinema mode by a window message" | Open `cinema-frames.html?child=cinema-forge-frame.html`; wait for `window.fixture.sent` | `dataset.cinemaActive` is absent; `#child` has no `style` attribute | Fails: active, iframe styled `position: fixed` (seen in the probe) |
| "a page script cannot click the cinema button" | Open `cinema.html`, hover the video, wait for the button, `evaluate` `document.querySelector('div[title="Cinema Mode"]').click()` | `dataset.cinemaActive` is absent; video `controls` is false | Fails: the handler runs for an untrusted click |
| "a click in a nested cross-origin frame expands the page" (control) | Open `cinema-frames.html?child=cinema-middle-frame.html`; wait for `ready`; `editor.mouseMove` over the video until `button` arrives (alternate two points); `editor.clickAt` its x, y; wait; `pressKey("Escape")` | Top page: `cinemaActive === "1"` and `#child` as wide as `innerWidth`; after Escape, absent and no leftover style width | Passes; guards the two halves and the forwarding by the middle frame |

The existing test "cinema mode expands a video and Escape restores its original state" clicks through CDP (`isTrusted` true) and stays unchanged.

## Concerns

- **A disguised real click still starts it.** The button is in the page's DOM, so a page or frame can restyle it (transparent, larger, under the
  pointer). A third-party frame can do this only inside its own area, so the user must really click inside that frame; then it covers the page,
  and Esc and the collapse button leave. Decision: accept. Size or position checks only start an arms race. A button outside the page's DOM is a
  different, larger task.
- **Synthetic automation clicks** (`click(..., { synthetic: true })`) no longer start Cinema mode. Intended; the default click works.
- **A parent frame without the runtime** never forwarded and still does not (the assisted same-origin case is handled by its parent's own button).
- **Other preload signals a page can forge (report only, not this task).** None changes page layout or gives the page new rights.
  `page-reporters.ts` does not check `isTrusted`: a synthetic `pointerdown` closes an open Persephone menu or popover over the page; `Ctrl+F` opens
  the find bar; `Escape` calls `window.stop` and closes the find bar; a synthetic link `click` sets the image list offered for a bookmark.
  A synthetic `pointerlockchange` only reports the real lock state. The notification click observer already requires `isTrusted`.

## Acceptance criteria

- [x] A `persephone:cinema` "enter" message sent by page script changes nothing in the parent.
- [x] A script click on the Cinema button does nothing.
- [ ] A user click still expands a video in the top page, in a cross-origin frame and in a nested frame; Esc and the button restore all levels.
- [x] The three new tests and the two existing Cinema tests pass; `npm run typecheck` and `npm run lint` pass.

## Documents at epic end

- `doc/architecture/browser-editor.md`, "Cinema Mode (Preload)": the two halves, the relay, `isTrusted`; add the two new files to the file table.
- `assets/guides/whats-new.md`: one fix line. No other guide change. No new English messages, so no translations.

## Files changed

| File | Change |
|---|---|
| `src/ipc/browser-ipc.ts` | Two channels, `isCinemaSessionId` |
| `src/main/browser/cinema-relay.ts` | New: forwards the notice to the parent frame |
| `src/main/browser/browser-service.ts` | Registers the relay for each webview |
| `src/preload-webview/cinema-enter-pairing.ts` | New: matches message and notice |
| `src/preload-webview/cinema-mode.ts` | Sends and receives the notice; `isTrusted` |
| `integration-test/fixtures/http/browser/page-tools/cinema-{frames,forge-frame,middle-frame,video-frame}.html` | New fixtures |
| `integration-test/tests/browser/page-tools/page-tools.test.mjs` | Three tests |
