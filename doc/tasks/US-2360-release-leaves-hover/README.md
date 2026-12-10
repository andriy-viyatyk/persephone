# US-2360: Input release leaves `:hover` on the page

Epic: [EPIC-241](../../epics/EPIC-241.md). Found by EPIC-240 live checks; root cause found by the EPIC-241 owner.

## Progress

- [x] Step 1: `input-route-state.ts` pointer-in-page routes, release leave move, `clearTarget` unmark, header comment.
- [x] Step 2: `dispatchMouseEvent` marks the route after a successful send. Choice: mark every route including the app
  window (inert there, commented in code; no `id === "app"` compare).
- [x] Step 3: grep of `assets/guides/` and `doc/` found no text describing what `releaseFromTestRun()` undoes; no edit.
- [x] `npm run typecheck` and `npm run lint` pass. Live checks not run.

## Goal

After `releaseFromTestRun()` (and every other automation input release), no element of the page stays `:hover`
because of automation: neither the forced pseudo state nor the emulated pointer resting on the last element.

## Background

**Symptom (EPIC-240):** browser page
`data:text/html,<style>button:hover{background:rgb(255,0,0)}</style><button>B</button>`; `hover("button")`;
`releaseFromTestRun()`; the button stays red.

**Root cause (verified live on the code at `1b9866c6`, before any EPIC-241 change):**

- The forced state **is** cleared. `BrowserTestRun.runRelease` → `releaseAutomationInputs` (`input.ts`) →
  `InputRouteState.release` (`input-route-state.ts`) → `undo.clearHover` = `clearForcedHover`
  (`hover-pseudo-state.ts`) → `CSS.disable`. Proof: after `hover("button")` a raw CDP
  `Input.dispatchMouseEvent { type: "mouseMoved", x: 300, y: 300 }` (sent straight over `browser:cdp-send`, which
  skips `clearForcedHover`) keeps the button red (forced); after `hover("button")` + `releaseFromTestRun()` the same raw
  move clears it.
- What remains is the **emulated pointer**. `hoverElement` (and `clickElement`, `checkState`'s label click,
  `dispatchDragPoints`) dispatch trusted `mouseMoved` / `mousePressed` events through `dispatchMouseEvent`
  (`pointer-actions.ts`). Chromium keeps the element under the last emulated pointer position `:hover` until the next
  mouse event; a layout change does not update it in a guest page (checked: moving the button away with
  `style.marginLeft` keeps it red). Nothing releases the pointer position: `InputRouteState.release` only releases
  held buttons, and `hover`/`click` do not record their point in `InputRouteState` at all.
- A raw `mouseMoved` to `(-1, -1)` clears the real hover (checked live).
- The original repro's `button.matches(':hover')` is `false` in a guest page even while the emulated pointer really
  hovers the button, so it cannot tell forced from real hover. Use `getComputedStyle(...).backgroundColor` after a raw
  move to tell them apart.

**Callers of the release** (all keep working): `BrowserTestRun.runRelease`, `BrowserEditor` tab release and dispose,
`BrowserPopupModel` popup close, `board-frame-composition.ts` board frame session end. Context-loss errors on a closing
target are swallowed today and must stay swallowed.

## Implementation plan

1. `src/renderer/automation/input-route-state.ts`:
   - Add a `pointerInPageRoutes = new Set<string>()` (route keys, like `forcedHoverRoutes`), with
     `markPointerInPage(cdp, sessionId?)` and `unmarkPointerInPage(cdp, sessionId?)`.
   - `clearTarget(cdp, sessionId?)` (context loss) also unmarks the route.
   - `release(cdp, undo)`: after the held keys/buttons loop and after the forced-hover loop, for each route in
     `pointerInPageRoutes` with the registration prefix: send
     `Input.dispatchMouseEvent { type: "mouseMoved", x: -1, y: -1, button: "none", buttons: 0 }` on that route's
     session, then unmark it (in `finally`). A context-loss error is ignored; any other error is reported the same way
     the hover failure is (it does not hide an earlier key/button failure). Order matters: the pointer leaves after
     `CSS.disable`, so Chromium recomputes hover on unforced state.
   - Update the file header comment: the route state also owns "the pointer rests in the page".
   - Before → after (release tail):
     ```ts
     // before
     let hoverFailure: unknown;
     for (const route of [...this.forcedHoverRoutes]) { ... }
     if (hoverFailure !== undefined && !isAutomationContextLoss(hoverFailure) && failure === undefined) failure = hoverFailure;
     // after
     let hoverFailure: unknown;
     for (const route of [...this.forcedHoverRoutes]) { ... }
     for (const route of [...this.pointerInPageRoutes]) {
         if (!route.startsWith(prefix)) continue;
         const sessionId = route.slice(prefix.length) || undefined;
         try {
             await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: -1, y: -1, button: "none", buttons: 0 }, sessionId);
         } catch (error: unknown) { if (hoverFailure === undefined) hoverFailure = error; }
         finally { this.pointerInPageRoutes.delete(route); }
     }
     if (hoverFailure !== undefined && !isAutomationContextLoss(hoverFailure) && failure === undefined) failure = hoverFailure;
     ```
2. `src/renderer/automation/pointer-actions.ts` `dispatchMouseEvent`: after a successful send of any mouse event,
   `inputRouteState.markPointerInPage(cdp, sessionId)`. This is the one dispatch used by click, hover, the pointer
   actions, the checkbox label click and drag. `clickAtCoordinates` / `dragCoordinates` (`mouse.ts`) also go through it.
   The app target (`window.screen`) also dispatches through it; its release path (`releaseAutomationInputs`) is only
   called for browser and board registrations, so app routes are marked but never released: acceptable, or skip the
   mark when the registration is the app window key — implementer's choice, state it in the code comment. (Do not add a
   new `id === "app"` compare in `pointer-actions.ts`; US-2364 is removing those. Marking an app route is harmless.)
3. No help text change for `hover`: it still says "forces CSS :hover … until the next pointer action". The web-app test
   guide (`assets/guides/agents/web-app-tests/`) or the browser test-power text, if it describes what
   `releaseFromTestRun()` undoes, gains "moves the automation pointer out of the page". Check with a grep for
   `releaseFromTestRun` in `assets/guides/` and `doc/`.

## Concerns

- `(-1, -1)` in an OOPIF child session is relative to the child frame. A ref into a cross-origin iframe dispatches on the
  child session; the leave move there is the best available "pointer leaves this frame". Not verified live (no OOPIF
  page at hand); a failure is reported in the release result, not thrown past the other release steps.
- The leave move fires `mouseout` / `mouseleave` on the last hovered element. That is what a user moving the mouse off
  the page would cause, so page handlers seeing it is correct.

## Acceptance criteria

- `npm run typecheck` and `npm run lint` pass.
- Live (browser page above, agent-opened): `hover("button")` → `releaseFromTestRun()` → `getComputedStyle(button)
  .backgroundColor` is not red, without any further input. Same for `click("button")` → release.
- A held `mouseDown` → `releaseFromTestRun()` still releases the button (no regression).
- `hover("button")` without a release keeps the button red after a raw CDP move away (forced hover unchanged).
- UI tests `integration-test/tests/browser/automation/**` pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/automation/input-route-state.ts` | pointer-in-page routes; release moves the pointer out |
| `src/renderer/automation/pointer-actions.ts` | `dispatchMouseEvent` marks the route |
| guides that describe `releaseFromTestRun()` | one sentence, if any |

No change: `hover-pseudo-state.ts`, `input.ts`, `BrowserTestRun.ts`, `mouse.ts`.
