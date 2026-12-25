# US-2625: Toasts, images and the Markdown minimap

Epic: [EPIC-283](../../epics/EPIC-283.md). Findings: UI2-B4, UI2-B14, UI2-B15 and the small item about
`PageTabsView.handleWheel` of [10-uikit-shell.md](../../reviews/code-review-2026-12-24/10-uikit-shell.md).

## Goal

The newest toast is always drawn. A fitted image and the Markdown minimap follow the size of their page. The minimap copy is
not reachable by keyboard or screen reader. A sideways swipe scrolls the tab strip and does not zoom an image.

## Background (verified in the current code)

### Toasts

- `uikit/Notification/AlertsBar.ts`: `AlertsBarModel.addAlert` closes the oldest non-error, non-persistent toast when 3 or more
  are held. `visibleAlerts` draws the first 3 held, plus the newest one only when it is not an error and not persistent. So a
  4th error is never drawn, and the warning that was 4th is closed by it.
- `AlertsBarView` draws `visibleAlerts` with a `KeyedList` on its own root (`data-type="alerts-bar"`, `display: contents`).
  `alertTop` starts at 42 px and adds the measured height plus 8 px for each drawn toast; `right` is 16. `KeyedList.update`
  never re-inserts an element that is already in place, so staying toasts do not replay the slide-in animation.
- `uikit/Notification/AlertItemView.ts`: the close timer starts in `onMount` (info 5 s, warning 5 s, success 2 s; errors and
  `persistent` never). A click on the body calls `onClose("clicked")`, which resolves the `ui.notify` promise with `"clicked"`.
- Readers of the list:

| Reader | Uses | Effect of this task |
|--------|------|---------------------|
| `api/ui.ts` `listAlerts` | `visibleAlerts` for `visible` | A waiting toast has `visible: false` |
| `api/ui.ts` `countAlerts`, `closeAlert`, `closeAllAlerts`, `agentAlerts` | all held | none |
| `api/window/window-screen.ts` `windowScreenRefusal` | `visibleAlerts(...).some(hiddenFromAgents)` | A waiting private toast is not on screen, so it does not refuse. When a close brings it back, the next operation is refused |
| `scripting/ai-vision/alert-watch.ts` | every new held alert | none |
| `scripting/ai-vision/namespaces/ui-alerts.ts` | help text of `list` | text update |
| `tests/shell/notifications/notifications.test.mjs` | `visible` and drawn text | unchanged expectation |

- UIKit text: `uikit/shared/uikit-text.ts` holds plain strings; `renderer/i18n/startup.ts` overrides them with `t()`. `t()`
  requires a parameter for every `{name}` placeholder (`MessageParams` in `shared/i18n/en/index.ts`).

### Images

- Users of `ImageViewportView`: `editors/image/ImageView.ts` (with annotation overlay and floating panel),
  `editors/svg/SvgBodyView.ts`, `editors/mermaid/MermaidBodyView.ts`. The video editor does not use it. There is no other user.
- The viewport listens to `window` `resize` only (`ImageViewportView.onMount`). `queueVisibilityReconcile` also refits after any
  model state change when `scale === fitScale`; that is why a click "repairs" the image.
- `ImageViewportModel` has no record of "the user changed the view". `handleResize` treats `scale === fitScale` as fitted, so it
  also resets a pan made at fit size.
- An image that loads in a hidden page (size 0) keeps scale 1 until the next state change: `calculateFitScale` returns the old
  `fitScale`. A hidden page is `display: none` (`components/page-manager/AppPageManagerView.ts`).
- `zoomAtWheel`: `deltaY > 0 ? out : in`, so `deltaY === 0` zooms in.
- Ctrl + wheel and trackpad pinch arrive as `wheel` with `ctrlKey`. The viewport calls `preventDefault` and `stopPropagation`,
  so they zoom the image and not the window (`GlobalEventService.handleWheel` zooms the window elsewhere). Keep this.
- A page that moves to another window is rebuilt from its descriptor there (`PageTransfer.accept` → `restorePage`), so no view
  or observer crosses documents.

### Minimap

- One user: `editors/markdown/MarkdownBodyView.reconcileMinimap`, with `scrollContainer` = `markdown-scroll`.
- `uikit/Minimap/MinimapView.ts` calls `syncEverything` on source mutations, source scroll and `window` resize only. A narrower
  page rewraps the text without any of these, and so does a late image.
- The mirror is a deep clone (`cloneAndIndex`). It is built in `setScrollContainer` and updated node by node from mutations; a
  full rebuild happens only in the mutation fallback. `syncEverything` reads layout and writes one height and one `scrollTop`.
- The mirror has its own width (`width: 666%` of 120 px), so its height does not follow the source width. Watching the mirror
  alone is not enough; the source and its content must be watched.
- `scrollPanelProps` makes `markdown-scroll` a flex column; its child (the Markdown block root) keeps `min-height: auto`, so
  its box height is the content height.
- `[data-part="content-container"]` already has `pointer-events: none`. Click (`handleBackgroundClick` on the root) and drag
  (`[data-part="indicator"]`, a sibling) do not use the mirror. `inert` on the content container changes neither.
- Snapshots use the accessibility tree (`automation/snapshot.ts`, `Accessibility.getFullAXTree`); inert content is left out of
  it. Persephone's Markdown find highlights in the source, so it is not affected.

### Tab strip

`PageTabsView.handleWheel` calls `preventDefault` and adds only `deltaY` to `scrollLeft`.

## Design

### Toasts

A toast **stays** when it is an error or `persistent`; every other toast is **transient** (leaves by itself).

- Drawn: all transient toasts, and the newest 3 that stay, in insertion order. The older ones that stay **wait**.
- `addAlert` limits the transient toasts to `max(1, 3 - min(staying, 3))`, counted with the new alert: with 0 staying, 3 as
  today; with 1, two; with 2 or more, one. The oldest transient above the limit is closed (its promise resolves). So the bar
  never draws more than 3 that stay plus 1 transient, and a transient toast never waits (no timer is ever paused or restarted).
- A line under the last toast says how many wait: **`Waiting notifications: {count}`**, message id
  `uikit.waitingNotifications`. It has no plural forms. It is not clickable (`pointer-events: none`): closing a toast brings
  one back.

| Case | Drawn (top to bottom) and behaviour |
|------|-------------------------------------|
| 1, 2, 3 errors | all; no line |
| 4 errors | e2 e3 e4; line `1`; e1 waits |
| 5 errors | e3 e4 e5; line `2` |
| 3 errors, then a warning | e1 e2 e3 W; the warning leaves after 5 s; no line |
| 3 errors, warning, then e4 | e2 e3 W e4; line `1` (today: W is closed and e4 is not drawn) |
| persistent info | counts as one that stays; waits like an error when 3 newer ones arrive |
| transient behind 3 errors, then another transient | the first is closed and resolves, the second is drawn (as today) |
| 3 infos, then an error | oldest info closed; 2 infos and the error (as today) |
| close a drawn one while others wait | the newest waiting one returns in its place in the order (above the newer ones); line counts down |
| hidden (waiting) toast and timers | only toasts that stay can wait, and they have no timer |
| agent-hidden toast | same rules; `ui.alerts.list` keeps its text replaced; refusal only while it is drawn |

### Images

The model gets `fitted: boolean` (the view still follows the page):

- `resetView` sets `true` (new image, double click, key `0`, the zoom indicator).
- `zoomAtPoint` (wheel, keys, pinch) sets `false`.
- `moveDrag` sets `false` when the image moves more than `FIT_DRAG_SLOP_PX = 3` from the center, so a click with a 1 px jitter
  stays fitted.
- On a size change: fitted → `resetView`; not fitted → only `fitScale` is updated (it is the pan reset threshold).

A `ResizeObserver` on the viewport root replaces the `window` listener and `queueVisibilityReconcile`. A change of window size,
split, side panel, and hidden → visible all change the root size. It is created in `onMount` and disconnected by `this.own`.
No loop: the callback changes only a CSS `transform` and text; the root's size does not depend on them. A size of 0 is ignored.

Wheel: ignore the event (after `preventDefault`/`stopPropagation`) when `deltaY === 0` or `|deltaX| > |deltaY|`. A touchpad
swipe usually has a small `deltaY` too.

### Minimap

A `ResizeObserver` on the root, the source, each element child of the source and the mirror calls `syncEverything`. The child
list is observed again when a mutation adds or removes a direct child of the source. It never rebuilds the mirror. No loop:
`syncEverything` changes the height of `content-container`, which changes none of the observed boxes (the mirror is absolute).
The `window` `resize` listener goes. `contentContainer.inert = true`.

### Tab strip

Use the dominant axis: `deltaX` when `|deltaX| > |deltaY|`, else `deltaY`. This covers a swipe, and Shift + wheel whichever
axis Chromium reports.

## Implementation plan

1. `src/shared/i18n/en/uikit.ts`:
   ```ts
   waitingNotifications: { message: "Waiting notifications: {count}", note: "Small line under the toast stack: how many older notifications are not drawn." },
   ```
2. `src/renderer/uikit/shared/uikit-text.ts`: add `waitingNotifications: "Waiting notifications: {count}"` to `defaultUikitText`.
3. `src/renderer/i18n/startup.ts`, in `setUikitText`: keep the placeholder for the view to fill:
   ```ts
   waitingNotifications: t("uikit.waitingNotifications", { count: "{count}" }),
   ```
4. `src/renderer/uikit/Notification/AlertsBar.ts`:
   - Replace `maxAlerts` and `visibleAlerts`:
     ```ts
     const maxAlerts = 3;
     const staysUntilClosed = (alert: Pick<AlertData, "type" | "persistent">) => alert.type === "error" || !!alert.persistent;

     /** The alerts the bar draws: every transient one and the newest `maxAlerts` that stay. */
     export function visibleAlerts(alerts: AlertData[]): AlertData[] {
         const waiting = new Set(alerts.filter(staysUntilClosed).slice(0, -maxAlerts));
         return alerts.filter((alert) => !waiting.has(alert));
     }
     ```
   - In `addAlert`, replace the "make room" block:
     ```ts
     const next = [...this.state.get().alerts, alertData];
     const staying = next.filter(staysUntilClosed).length;
     const room = Math.max(1, maxAlerts - Math.min(staying, maxAlerts));
     // `room` is at least 1, so the new alert is never in this slice. Each leaves through its own close.
     next.filter((a) => !staysUntilClosed(a)).slice(0, -room).forEach((a) => a.onClose());
     ```
   - `AlertsBarView`: create `listHost` (`data-part="alerts-list"`, `style.display = "contents"`) as the `KeyedList` parent, and
     `moreLine` (`data-type="alerts-more"`, `hidden`) after it, both appended to the root in the constructor. In `updateAlerts`
     store `alerts.length - this.visibleAlerts.length`; set `moreLine.hidden`, `moreLine.dataset.count` and
     `textContent = uikitText("waitingNotifications").replace("{count}", String(count))`. In `updatePositions` set
     `moreLine.style.top` to 42 plus the drawn heights and gaps, `right` 16 (move the sum of `alertTop` into one method used
     by both).
5. `src/renderer/uikit/Notification/Notification.css`, in `@layer uikit`:
   ```css
   [data-type="alerts-more"] {
       position: absolute;
       z-index: 1000;
       pointer-events: none;
       padding: var(--space-xs, 2px) var(--space-md, 8px);
       border-radius: var(--radius-md, 4px);
       background-color: var(--color-bg-overlay);
       color: var(--color-text-default);
       font-size: var(--font-sm, 12px);
   }
   [data-type="alerts-more"][hidden] { display: none; }
   ```
6. `src/renderer/api/types/ui.d.ts` (`IAlert.visible`) and `scripting/ai-vision/namespaces/ui-alerts.ts` (`list` help):
   "`visible` is true for the drawn toasts: every transient one and the newest three that stay (errors and persistent ones)."
7. `src/renderer/uikit/ImageViewport/ImageViewportModel.ts`:
   - `fitted: true` in `defaultImageViewportState`; `const FIT_DRAG_SLOP_PX = 3;` with the other constants.
   - `resetView`: `s.fitted = true`. `zoomAtPoint`: `s.fitted = false` in both branches.
   - `moveDrag`: after setting the translation, `if (Math.hypot(s.translateX, s.translateY) > FIT_DRAG_SLOP_PX) s.fitted = false;`
   - `handleResize(bounds, imageDimensions)` (one bounds argument):
     ```ts
     if (!this.isContainerVisible(bounds) || !imageDimensions.width) return;
     if (this.state.get().fitted) { this.resetView(bounds, imageDimensions); return; }
     this.state.update((s) => { s.fitScale = this.calculateFitScale(bounds, imageDimensions); });
     ```
8. `src/renderer/uikit/ImageViewport/ImageViewportView.ts`:
   - Delete `this.listen(window, "resize", ...)`, `queueVisibilityReconcile`, `visibilityReconcilePending`; the `bind` callback
     only calls `applyState`. `live` then has no reader; delete it.
   - In `onMount`, after `this.driver.mount()`:
     ```ts
     const sizeObserver = new ResizeObserver(() => this.onResize());
     sizeObserver.observe(this.root);
     this.own(() => sizeObserver.disconnect());
     ```
   - `onResize`: `this.driver.model.handleResize(this.getContainerBounds(), this.getImageDimensions());`
   - `onWheel`, after `stopPropagation`: `if (event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;`
9. `src/renderer/uikit/Minimap/MinimapView.ts`:
   - Field `private sizeObserver: ResizeObserver | undefined;`. In `onMount`, before `setScrollContainer`, create it with
     `this.syncEverything` and `this.own(() => this.sizeObserver?.disconnect())`. Delete the `window` `resize` listener.
     Set `this.contentContainer.inert = true`.
   - New method:
     ```ts
     private observeSizes(): void {
         this.sizeObserver?.disconnect();
         const source = this.scrollContainer;
         if (!source || !this.contentMirror) return;
         [this.root, source, ...Array.from(source.children), this.contentMirror]
             .forEach((element) => this.sizeObserver?.observe(element));
     }
     ```
   - Call it in `setScrollContainer` after `this.contentMirror?.replaceChildren()` and before the early return (the mirror
     element stays the same through a rebuild), and in `onSourceMutations` when
     `records.some((r) => r.type === "childList" && r.target === this.scrollContainer)`.
10. `src/renderer/ui/tabs/PageTabsView.ts`:
    ```ts
    const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    this.wrapper.scrollLeft += sideways ? event.deltaX : event.deltaY;
    ```
11. Tests (below), then `npm run typecheck`, `npm run lint`, the new tests one by one, and a short smoke test.

## Tests

Wheel: `ctx.app.window.screen.wheel({ deltaX, deltaY }, selector, { modifiers })`. Keys: `screen.pressKey`. Split:
`ctx.app.pages.group(left, right)`. Window size: `window.resizeTo` through `screen.evaluate` (restore the window first and put
the old size back, as `core/startup/startup.test.mjs` does). Read the DOM with `screen.evaluate`, scoped by `data-page-id`.
No clipboard, no dialogs. Images from `makePng`; documents generated in the test.

`integration-test/tests/shell/notifications/notifications.test.mjs` (close all in `finally`):

| Test | Steps | Fails today because |
|------|-------|---------------------|
| "a fourth error is drawn and the bar says how many wait" | 4 then 5 errors; read drawn texts and `[data-type="alerts-more"]` | e4, e5 not drawn; no line |
| "closing a drawn error brings a waiting one back" | 5 errors; click the last toast's `[data-part="close"] button`; expect e2 e3 e4 and count `1` | e1 e2 e3 drawn, e4 not; no line |
| "a warning stays when another error arrives behind three errors" | e1–e3, warning, e4; expect drawn e2 e3 W e4 | warning closed, e4 not drawn |

The existing test "behind three errors a new toast is drawn, and a pushed-out one resolves" keeps its expectation.

`integration-test/tests/editors/image/image.test.mjs` (image `makePng(3000, 600)`):

| Test | Steps | Today |
|------|-------|-------|
| "a fitted image is fitted again when its page is split" | read zoom %, group with a text page, wait for a smaller % and the image box inside the viewer | % unchanged: fails |
| "a hidden image page is fitted when shown after the window changed" | open image, open a text page over it, `resizeTo` narrower, `showPage(image)`; image box inside the viewer | old fit, cut off: fails |
| "a zoomed or moved image keeps its view when the page is split" | press `=`; group; same %. Then `0`, `screen.dragTo` inside the viewer, ungroup; the container `transform` keeps its translate | passes (guard) |
| "a sideways swipe does not zoom an image" | wheel `{deltaX:100, deltaY:0}` and `{deltaX:100, deltaY:4}`: % unchanged; then `{deltaX:0, deltaY:-100}`: larger % | zooms in: fails |

`integration-test/tests/editors/markdown/markdown.test.mjs` (helper: the marker is right when
`indicator.height ≈ scroll.clientHeight * mirrorRect.height / scroll.scrollHeight`, within 2 px):

| Test | Steps | Today |
|------|-------|-------|
| "the minimap marker follows when the page is split" | 60 long paragraphs; check; group with a text page; wait until right again | stale height: fails |
| "the minimap marker follows an image that loads late" | the test starts its own `node:http` server on 127.0.0.1 that holds the image response; open a document with that image; release `makePng(400, 2000)`; wait until the image has height and the marker is right; close the server in `finally` | stale: fails |
| "the minimap copy cannot be reached and clicks still scroll" | focus the document's last link, `pressKey("Tab")`, focus is not inside `[data-type="minimap"]`; the link name appears once in `screen.snapshot`; click the minimap (scrollTop grows); `dragTo` on the indicator (scrollTop changes) | Tab enters the copy, name twice: fails |

`integration-test/tests/shell/tabs/tabs.test.mjs`: "a sideways swipe scrolls the tab strip": open pages with long names until
`page-tabs-wrapper` overflows, set `scrollLeft = 0` and wait (smooth scrolling), wheel `{deltaX:200, deltaY:0}` on the wrapper,
wait for `scrollLeft > 0`; also check vertical wheel and Shift + vertical wheel. Fails today at the first check.

## Implementation notes (deviations from the plan above)

- A zoom that lands back at the fit scale fits the image again: in `zoomAtPoint`, a scale at or less than one zoom step
  below the fit scale (the pan is reset there) sets `fitted = true`. A wheel step in and one out land at 0.99 of the fit
  scale. Zoomed further out keeps the chosen size. `FIT_EPSILON` covers rounding of `x * 1.2 / 1.2`.
- With an inert copy Chromium makes the scrolling minimap root a Tab stop of its own, so the root has `tabIndex = -1`,
  and its `mousedown` is prevented so a press leaves the focus where it was.
- `assets/editor-types/ui.d.ts` changed with `api/types/ui.d.ts` (generated copy).

## Test results

Run with `--with virtual-desktop,git --desktop 2`.

| Test | Before | After |
|------|--------|-------|
| a fourth error is drawn and the bar says how many wait | fail (e1 e2 e3, no line) | pass |
| closing a drawn error brings a waiting one back | fail | pass |
| a warning stays when another error arrives behind three errors | fail | pass |
| behind three errors a new toast is drawn, and a pushed-out one resolves (existing) | - | pass |
| a fitted image is fitted again when its page is split | fail (still 34%) | pass |
| an image zoomed back to fit follows the page again (added) | fail | pass |
| a hidden image page is fitted when shown after the window changed | fail (still 40%) | pass |
| a zoomed or moved image keeps its view when the page is split (guard) | pass | pass |
| a sideways swipe does not zoom an image | fail (zoomed) | pass |
| Image Viewer zooms in, zooms out and resets to fit (existing) | pass | pass |
| the minimap marker follows when the page is split | fail (stale height) | pass |
| the minimap marker follows an image that loads late | fail (stale height) | pass |
| the minimap copy cannot be reached and clicks still scroll | fail (link twice in the snapshot) | pass |
| a sideways swipe scrolls the tab strip | fail (scrollLeft 0) | pass |

`npm run typecheck` and `npm run lint` exit 0. Live check in the dev app: four errors draw three toasts and the line
`Waiting notifications: 1`.

## Concerns

- **A toast arriving behind three moves the stack up one slot.** The design requires the newest to be drawn without growing the
  place, so the oldest drawn one leaves. A click aimed at a toast at that moment can hit the next one. Today the stack also
  moves up whenever a transient above expires. Holding the stack while the pointer is over it was rejected: the newest error
  would not be drawn.
- **The line adds about 20 px** below the stack, only while something waits. It is below so that no toast moves when it appears.
- A returning toast replays the slide-in animation. This is accepted.
- The image rule ignores sideways-dominant events, a small extension of the review's "`deltaY` is 0". If Chromium reports
  Shift + wheel on `deltaX`, Shift + wheel no longer zooms an image; plain wheel is unchanged.
- The late-image test assumes a local Markdown file may load an `http://127.0.0.1` image (local origin). Confirm when writing it;
  if it is blocked, open the document from `ctx.httpUrl` instead and keep the held image on the test's server.
- No open questions.

## Acceptance criteria

- [x] The newest alert is always drawn; at most 3 that stay plus 1 transient; the line shows the waiting count; closing a drawn
      one brings one back.
- [x] A fitted image follows split, window size and activation; a zoomed or moved one keeps its view; `0` fits again.
- [x] A sideways swipe does not zoom an image and scrolls the tab strip.
- [x] The minimap marker is right after a split and after late images; the copy is inert; click and drag still scroll.
- [x] `npm run typecheck` and `npm run lint` pass; the new tests and the existing notification, image and tab tests touched here
      pass with 0 skipped.

## Files that need no change

- `uikit/Notification/AlertItemView.ts`, `AlertItem.ts`, `NotificationView.ts`
- `api/ui.ts`, `api/window/window-screen.ts`, `scripting/ai-vision/alert-watch.ts`
- `editors/image/*`, `editors/svg/*`, `editors/mermaid/*`, `editors/markdown/*`
- `uikit/Minimap/MinimapModel.ts`, `Minimap.css`, `uikit/ImageViewport/ImageViewport.css`, `ui/tabs/PageTabs.css`
- `assets/languages/*` during implementation (translations happen at completion, all packs)

At completion (`/userdoc`, `/document`): `assets/guides/scripting/api/ui.md` (the bar and `visible` paragraphs, around
lines 209–237) and, if it repeats the rule, `doc/architecture/scripting.md`.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/uikit/Notification/AlertsBar.ts` | drawn set, transient limit, waiting line |
| `src/renderer/uikit/Notification/Notification.css` | line style |
| `src/shared/i18n/en/uikit.ts` | `waitingNotifications` |
| `src/renderer/uikit/shared/uikit-text.ts`, `src/renderer/i18n/startup.ts` | UIKit string |
| `src/renderer/api/types/ui.d.ts`, `src/renderer/scripting/ai-vision/namespaces/ui-alerts.ts` | `visible` text |
| `src/renderer/uikit/ImageViewport/ImageViewportModel.ts`, `ImageViewportView.ts` | `fitted`, `ResizeObserver`, wheel |
| `src/renderer/uikit/Minimap/MinimapView.ts` | `ResizeObserver`, `inert` |
| `src/renderer/ui/tabs/PageTabsView.ts` | dominant wheel axis |
| `assets/editor-types/ui.d.ts` | generated `visible` text |
| `integration-test/tests/shell/notifications/notifications.test.mjs` | 3 tests |
| `integration-test/tests/editors/image/image.test.mjs` | 4 tests |
| `integration-test/tests/editors/markdown/markdown.test.mjs` | 3 tests |
| `integration-test/tests/shell/tabs/tabs.test.mjs` | 1 test |
