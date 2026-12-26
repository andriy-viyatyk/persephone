# US-2663: Address content in a frame by selector

Epic: [EPIC-290](../../epics/EPIC-290.md). Finding B4 of the [ai-vision review](../../reviews/ai-vision-review-2026-12-26.md).
Implemented after US-2661 (frames in the snapshot, frame numbers, access rule from main) and US-2662 (shadow roots).

## Goal

A selector step `frame=` addresses content in a frame, in every member that takes a selector. The point of an element in a
frame is right for input, `boundingBox` and screenshots, and the hit test and the lost-click check see every frame around it.

## Background

- `automation/page-scripts.ts` holds the only selector parser (`parseSelector`, `selectorHostFacts`) and the resolver
  (`resolveCandidates`). `automation/selector-execution.ts` is the only host entry that runs them; today every selector runs in
  the main document of the target's main session.
- `automation/locator.ts` (`resolveActionablePoint`, `recheckHitTarget`, `isStillAt`, `runOnLocator`) owns actions.
  A CDP session other than the main one is chosen only from a ref prefix (`getRefSessionId`, `ref.ts`).
- Frames of a same-site document are in the session of their parent. Cross-site and sandboxed frames have their own session
  (`CdpSession.ownedFrames()`, `main/cdp/cdp-child-sessions.ts`). A board has none (`cdpOwnedFrames` returns `[]`).
- `FRAME_OFFSETS_FN` (`page-scripts.ts`) walks `window.frameElement`. It ignores padding, scaling and rotation, and it
  sees nothing when the parent is another origin.

## Reproduction

Dev app, incognito page, a 300 x 200 iframe at (40, 50), a 120 x 40 button at (20, 30) in it. "Ref" means a ref built over CDP
for an element of a same-process frame (US-2661 will print such refs).

| # | Case | Today |
|---|---|---|
| R1 | Same origin, `click("#btn")`, `count("#btn")` | "Element not found"; `count` 0; the snapshot is only `- Iframe "child frame"` |
| R2 | Ref, iframe with border 10 and padding 20, `boundingBox` | (70, 90); right is (90, 110). The click lands 20 px off (on the button by luck) |
| R3 | Ref, iframe `transform: scale(0.5)` | click reports success and hits the **input** below; `boundingBox` (60, 80) 120x40 |
| R4 | Ref, cross-origin frame of the same process | on a page with window capture listeners: success, the click hit another element at (40, 0); `boundingBox` (20, 30). On a page without them: false error "The page received no pointer event" |
| R5 | Ref, overlay of the page over a same-process frame | success; the frame got nothing |
| R6 | `f1-` ref, overlay of the page over a cross-site frame | success; the frame **got** the click through the overlay |
| R7 | `f1-` ref, `boundingBox` / `screenshot({ target })` | refused ("cannot translate OOPIF refs", "not supported") |

`query({ ref: "f1-e9" })`, forced hover and clicks on a cross-site ref without an overlay work today.

## What the experiments proved

Raw CDP through `script.execute`, own loopback server (two ports, `localhost` as the other site). Do not test again:

- **Process model.** Same origin, another port and a `data:` iframe stay in the parent's session. A sandboxed iframe without
  `allow-same-origin` and a `localhost` iframe get their own session. A frame that is loading is shortly an `about:blank`
  document in the parent's process.
- **The document of a frame.** `DOM.describeNode(iframe, pierce)` gives `contentDocument` for every same-process frame, also
  a cross-origin one, and `DOM.resolveNode` of it gives an object whose `Runtime.callFunctionOn` runs with that frame's
  `window` and `document`. `Accessibility.queryAXTree` on it returns that document only (no child frames), and
  `queryAXTree` on the main document does not enter frames. An object of one frame cannot be an argument of a call in another.
- **Works with the session of the frame:** `CSS.forcePseudoState`, `DOM.setFileInputFiles`, `Accessibility.getFullAXTree({ frameId })`,
  HTML5 drag inside a frame and from the page into a same-process frame, `scrollIntoView` (it scrolls every parent, also
  across sites, and the parent's geometry is current at once), geometry on a page that is not visible.
- **A replaced or removed frame:** a call on the old document object fails with "Cannot find context with specified id",
  which `isTransientLocatorError` already reads as "not yet".
- **Owner of a frame:** `Page.getFrameTree` lists the same-process frames of a session; `DOM.getFrameOwner(frameId)` gives the
  `<iframe>`. For a cross-site frame the same call in the parent's session with its `targetId` gives it. A walk over two
  levels took 11 ms.

### Coordinates

A click at the computed point; `clientX`/`clientY` recorded by the frame minus the expected point, in CSS px.

| Treatment | (a) content quad of the `<iframe>` (`DOM.getBoxModel`) | (b) page code on the `<iframe>` (rect, border, padding, scale) |
|---|---|---|
| plain, border + padding, page scrolled, frame scrolled | 0 (scrolled frame -0.6) | 0 |
| two levels, also cross-origin | 0 | 0 to -1 |
| CSS `zoom` on the iframe or an ancestor | 0 | 0 |
| `transform: scale` on the iframe or an ancestor | 0 to -1 | 0 |
| `transform: rotate(10deg)` | **0** | **-17** |
| cross-site, all of the above, browser zoom 150 % | 0 to -1; input in the child session with child coordinates: 0 | not tried |
| mixed: cross-site in same-process, same-process in cross-site | 0 | not tried |

**Chosen: (a).** One call per frame element, and it gives the point in the viewport of the **session** that holds the element,
also for a nested frame.

## Design

### Owners

| Rule | Owner |
|---|---|
| Splitting a chain at `frame=`, its parse errors | `page-scripts.ts` (parser), `locator-grammar.ts` (`FRAME_STEP_NAME`) |
| Finding the document of a `frame=` step or a leading `ref=`, the access rule, the frame messages, the "page has frames" hint | new `automation/frame-scope.ts` |
| The chain of frames around an element, point mapping, "covered" at each hop | new `automation/frame-geometry.ts` |
| Running a selector (in the main document or in a scope) | `selector-execution.ts`, unchanged role |

A selector without `frame=` and an element of the main document take the path of today.

### 1. Parser

`shared/locator-grammar.ts`: `export const FRAME_STEP_NAME = "frame";`

`page-scripts.ts`, `parseStep` keeps the raw text of each step and reads `frame=`:

```js
if (source.startsWith('frame=')) {
    const value = source.slice(6).trim();
    if (!value) throw new Error('frame= needs a step that finds the iframe, e.g. frame=#pay or frame=title="Payment".');
    if (value.startsWith('nth=') || value.startsWith('frame=')) throw new Error('frame=' + value + ' finds no iframe. nth= goes after it: frame=iframe >> nth=1.');
    parseStep(value, 0);                       // validates CSS suffixes, ref=, engines
    return { engine: 'frame', value, raw: source };
}
```

`selectorHostFacts(selector)` returns `{ roles, refs, frames, rest }`, with `frames: [{ find, nth, text }]`:

- `find` = the raw steps since the previous frame plus the value, joined with ` >> ` (steps before `frame=` narrow the search).
- an `nth=` step directly after a frame step is its `nth` (all matches, hidden included) and belongs to `text` (`frame=iframe >> nth=1`).
- `rest` = the steps after the last frame step. Empty `rest` is an error:
  `"frame=#pay" is the last step: frame= only enters a frame. Add what to find in it (frame=#pay >> role=button), or use #pay without frame= for the iframe element itself.`
- `:has-text` / `:visible` on a CSS value work unchanged (they filter the iframe element). `ref=e12` as a value is valid only
  in the first step of the chain (the existing "must be the first selector step" rule).
- `resolveCandidates` throws `frame= is not supported here.` if a frame step reaches it (the host always splits).

`compileLocatorObject` needs no change: `within: "frame=#pay"` already compiles to `frame=#pay >> role=…`.

### 2. Execution: `frame-scope.ts` and `selector-execution.ts`

```ts
/** The document a selector runs in. Both undefined: the main document of the target. */
export interface IFrameScope { sessionId?: string; documentObjectId?: string }

/** `missing`: why there is no such document yet ("No frame matches …"). Fatal cases throw. */
export async function enterFrames(cdp, frames, run): Promise<{ scope: IFrameScope; missing?: string }>;
```

`selector-execution.ts`:

- The preflight runs also when the selector contains `frame=`.
- Today's body of `executeWithCandidates` gets a `scope` parameter. With `scope.documentObjectId` or `scope.sessionId` it always
  takes the `Runtime.callFunctionOn` path (with or without role facts), on the scope's document, with `scope.sessionId` on
  every command. Without a scope nothing changes.
- A leading `ref=` gives the scope: `getRefSessionId` and the `ownerDocument` of the ref element (it replaces the
  `Runtime.evaluate("document")` call, so there is no extra call). This removes "ref= supports main-frame refs only" and the
  "different document" check.
- With `frames`: `enterFrames` runs each `find` through the same function in the current scope, then `rest` runs in the last one.
- With `missing`: run the body with `resolve = () => []` and append ` ${missing}` to its error. So `count` is 0, `waitFor`
  `detached`/`hidden` is satisfied, and an action keeps its `ACTIONABILITY_TRANSIENT:` prefix and retries. No caller changes.
- Return types: `evaluateWithCandidates` stays. `evaluateCandidateObject` and `evaluateCandidateCollection` return
  `{ objectId, sessionId }`. New `evaluateScoped(cdp, selector, body)` returns `{ value, sessionId, missing, chain() }`, where
  `chain()` finds the frames around the scope document (call it before the scope is released, or pass a flag; the
  implementer's choice).

Entering one frame (the element found by `find`, matched with `selectTargets(resolve, 'read', { nth })`, `ambiguous` given):

1. No element: `missing`. Not an `IFRAME`/`FRAME`: fatal.
2. `DOM.describeNode({ objectId, depth: 0, pierce: true })`, then `cdp.ownedFrames()` for the sessions and the access rule.
3. `contentDocument` present (same process): if the target is restricted (rule of US-2661), ask the element
   `this.contentDocument !== null` and refuse on false. Then `DOM.resolveNode` of the document.
4. No `contentDocument`: the session with `targetId === node.frameId`. None: restricted target refuses (a board has no child
   sessions), else `missing`. The scope is `{ sessionId }` plus its `document` (`DOM.getDocument`, then `Runtime.evaluate`).
5. "Session with given id not found" on a command of a child scope is `missing`, not an error: the next attempt resolves again.

**One owner (added in the review):** US-2661 creates `automation/frame-documents.ts` with `FrameDocuments.locate(ownerNodeId, sessionId)`,
which answers which session and document an `<iframe>` element holds and whether this host may read it (`access` of
`CdpReadableFrames`). `enterFrames` calls it for steps 2 to 4 and turns `refused` into the fatal or `missing` text; it does not
repeat those steps. `frame-geometry.ts` also asks it for anything that it already knows. Row refs use `frameNumber` of `ref.ts`.
US-2662 leaves `waitFor({ selector })` with an `ElementLocator`; `frame=` arrives there as a selector.

### 3. Frame chain and coordinates: `frame-geometry.ts`

```ts
export interface IFrameHop {
    sessionId?: string;            // session of the document that holds the <iframe>
    ownerBackendNodeId: number;    // the <iframe> there
    documentBackendNodeId: number; // the document inside it, in its own session
    frameId: string;
}
/** Innermost first; empty for the main document. */
export async function findFrameChain(cdp, sessionId, nodeObjectId): Promise<IFrameHop[]>;
/** `view`: innerWidth/innerHeight of the element's document. */
export async function mapThroughFrames(cdp, chain, sessionId, view, point): Promise<{ input: Point; page: Point; levels: Point[] }>;
export async function coveredAt(cdp, chain, levels): Promise<string | undefined>;
```

`findFrameChain`: in one session, map `documentBackendNodeId -> owner` from `Page.getFrameTree` + `DOM.getFrameOwner` +
`DOM.describeNode(pierce)`; follow `ownerDocument` of the node upwards. At a session root with a `sessionId`, find the session
in `ownedFrames()`, take its parent session, `DOM.getDocument`, `DOM.getFrameOwner({ frameId: targetId })` there, and go on.
No match (a board) ends the chain.

`mapThroughFrames`, per hop `i`, `q = getBoxModel(owner).model.content`, `p` starting at the local point:

```
r = q[0..1] + (p.x / w_i) * (q[2..3] - q[0..1]) + (p.y / h_i) * (q[6..7] - q[0..1])     // viewport of the hop's session
if i == 0 and hop.sessionId == sessionId:  input = r        // same process: input uses session coordinates
next = chain[i+1]
p = (next and next.sessionId == hop.sessionId) ? inverse(quad(next), r) * view(i+1) : r
levels[i] = p                                               // the point in the document that holds owner i
page = last p;   input = the local point when the element's document is a session root
```

`view(i)` for `i > 0` is `innerWidth`/`innerHeight` of the `ownerDocument` window of owner `i-1`.

### 4. Hit test

`coveredAt` calls on each owner element, with `levels[i]`, a page function that uses `HIT_TEST_SOURCE` and the existing
"why not reached" code of `actionabilityFunction`. Move that block of `attempt()` into `page-scripts.ts` as
`MISS_REASON_SOURCE` `(el, x, y, hit)` and use it in both places. Result: `Element does not receive pointer events; covered by
<div#overlay>. (around the frame <iframe#pay>)`, or `clipped by …`, or, when the point is outside the parent viewport,
`Element is outside the visible area of the page (around the frame <iframe#pay>).` It is `ACTIONABILITY_TRANSIENT`.

The input session of a cross-site element stays its child session. Such input passes through an overlay of the parent (R6),
so this check is what reports it.

### 5. `locator.ts`

The page function returns `framed: window !== window.top` and `view: [innerWidth, innerHeight]` instead of `frameOffsets`.

```ts
// before
const point = input.mapPoint({ x: result.x, y: result.y }, result.frameOffsets);
// after, inside the same try
const frames = result.framed ? { chain, view: result.view } : undefined;
const mapped = frames ? await mapThroughFrames(...) : { input: local, page: local, levels: [] };
if (frames && !options.force && options.hitTest !== false) {
    const reason = await coveredAt(cdp, frames.chain, mapped.levels);
    if (reason) throw new Error(`ACTIONABILITY_TRANSIENT: ${reason}`);
}
```

`ActionablePoint`: `x`, `y` are coordinates of the element's session, `sessionId` comes from the scope (not only from a ref),
`frameOffsets` is replaced by `frames?: { chain, view }`. For a ref, the chain is `findFrameChain` on the resolved ref object.

- `force` skips the hop test as it skips the element's test. `hitTest: false` (`select`, `focus`, screenshot) skips it too.
  `hover`, `wheel`, `mouseDown`, `mouseMove`, `drag` come through `resolveActionablePoint` and are covered.
- `recheckTail`: pass `action.documentPoint` to `hitTest`. Today it passes the mapped point into the frame's
  `elementFromPoint` (only the description in "Element kept changing" uses it). With frames, `recheckHitTarget` also maps the
  local point again and sets `movedAway` when `input` moved more than 1 px (a moving `<iframe>`).
- `isStillAt`: map through `action.frames.chain` instead of `frameOffsets`.
- At the timeout, for a selector without `frame=` and the reason "Element not found.", append `await frameHint(cdp)` from
  `frame-scope.ts`. It is one evaluate (`iframe`/`frame` elements with a size) and returns, or nothing:
  ` The page has frames and a selector reads only the main frame: start it with frame=<iframe selector> >>, or use a ref from snapshot().`
  `queries.ts` adds the same to a `waitFor` timeout of state `attached`/`visible`.

### 6. Every caller that needs the session of the element

| Place | Change |
|---|---|
| `resolveActionablePoint` (click, hover, type, check, select, drag, pointer members, keys with target, screenshot) | section 5 |
| `runOnLocator`, `runOnReadMatches` and their users (`forms.ts` fill, `waitUntilEditable`, `dispatchSyntheticKey`, synthetic click and hover, `confirmCheckedState`, `queries.ts` getters, `focus.ts`) | none: the selector is resolved again, in its scope |
| `hover-pseudo-state.ts` `forceHover` | locate first (`locateElementObject` returns `{ objectId, sessionId }`), then `DOM.enable`, `CSS.enable` and the rest in that session |
| `pointer-actions.ts` `clearForcedHoverForLocator` | clear every forced-hover session of the registration (new `inputRouteState.forcedHoverSessions(cdp)`); no ref or frame lookup |
| `lost-click.ts`, `mouse.ts` | section 7 |
| `locator-reads.ts` `locatorQuery` | session from the collection; pass it to every `Runtime.*` / `DOM.describeNode` call. Accessibility: a same-process frame needs `getFullAXTree({ frameId })` (frame id of the scope), a plain ref in a frame `getPartialAXTree({ backendNodeId, fetchRelatives: false })`. Row refs get the frame prefix of the session from `ref.ts` (the numbering of US-2661; it must register a session that no snapshot has seen) |
| `locator-reads.ts` `boundingBox` | use `evaluateScoped` (ref: `callOnRef`); return the box around the four corners mapped to `page`. Delete both "cannot translate OOPIF refs" errors |
| `page-state.ts` element screenshot | delete the refusal for `f` refs; the clip is the box around the corners mapped to `page` (+ scroll as today). Board: `page` is board-frame coordinates, main adds the rectangle as today. Capture of cross-site content was checked |
| `forms.ts` `setInputFiles` | `sessionId` from `evaluateCandidateObject` for a selector, then `DOM.getDocument` in that session |
| `snapshot.ts` `resolveSelectorRoot` | returns `{ backendNodeId, sessionId, frameId? }`, so `root: "frame=#pay >> form"` enters the same code that US-2661 writes for a ref root inside a frame |
| `drag.ts` | rule unchanged (source and destination in one session). Message: "drag source and target must be in frames of one process: not into or out of a cross-site frame" |
| `keyboard.ts`, `input.ts` | none: keys get `action.sessionId` |
| `queries.ts` `waitFor` | selector mode uses `evaluateScoped` and puts `missing` into the timeout reason |
| `input-session.ts`, `types.ts`, `clickAtCoordinates`, `dragCoordinates`, `resolvePointerPoint` | delete `mapPoint` (identity once offsets are gone); delete `FRAME_OFFSETS_FN` |

### 7. Lost click

- `armLostClickRecorder(cdp, sessionId, documentBackendNodeId?)`. With a document (the element is in a same-process frame,
  `chain[0].sessionId === sessionId`), `evaluateInFrame` does `DOM.resolveNode` and `callFunctionOn` on it, so `window` is the
  frame's window. Checked: the frame's recorder sees `pointerdown, mousedown, mouseup, click`; a recorder in the main window
  sees nothing.
- Arming also sets `window[Symbol.for('persephone.automation.click-window')] = key` (not removed by the read).
- `silenceMeansNoClick`: replace `inChildFrame` and `window.frameElement` by one test in `SILENT_TARGET`: the node that
  `DOM.getNodeForLocation` finds is in a window without this mark, so silence proves nothing. `getNodeForLocation` takes
  session coordinates plus the scroll of the session's main document (checked: it returns the node inside the frame).
  The `window` listeners to check are those of the recorder's window.
- `mouse.ts` passes `x: action.x, y: action.y` (not `documentPoint`) and drops `inChildFrame`.
- No false error: a press that removes the frame or navigates it makes the read fail (context gone), so the evidence is
  incomplete; capture listeners on the page's window do not see frame events; a disabled control is still excluded.

### 8. Agent text

`browser-automation-members.ts`, `LOCATOR_GRAMMAR`: add after "Chains", and change the two lines that say "main frame":

```
- Frames: frame=<step> enters an <iframe>, the steps after it run inside: frame=#pay >> role=button[name="Pay"]. The step is
  CSS or an engine (frame=title="Payment", frame=ref=e12); chain it for nested frames; nth= right after it picks one of
  several. A selector without frame= reads the main frame only.
- Ref scope: a leading ref=e12 step scopes a string to a snapshot element, in any frame, and must be the first step.
```

Member lines:

| Member | Text to add or change |
|---|---|
| `evaluate`, `waitForFunction` | "Runs in the main frame only; read a frame with a `frame=` selector." |
| `waitFor` | "text and textGone read the main frame only; selector takes `frame=`." |
| `drag` | summary "Trusted drag between elements, or by an offset."; help "Not into or out of a cross-site frame." instead of "a cross-frame locator drag fails" |
| `type` | "With synthetic, slowly and contenteditable work in the main frame only." |

### Unsupported after this task

`evaluate`, `waitForFunction`, `waitFor` text in a frame; drag into or out of a cross-site frame; synthetic slow or
contenteditable typing in a frame; `frame=` as the whole selector; a board entering a frame that its document
cannot read.

## Implementation plan

- [x] Read what US-2661 and US-2662 changed: the access field of `CdpReadableFrames`, frame numbering in `ref.ts`, the
      reader for a snapshot root inside a frame, the root list in `resolveCandidates`.
- [x] Write the fixtures and UI tests below and see them fail.
- [x] Parser: `locator-grammar.ts`, `page-scripts.ts` (`parseStep`, `selectorHostFacts`, `MISS_REASON_SOURCE`).
- [x] `frame-geometry.ts`, `frame-scope.ts`, `selector-execution.ts`.
- [x] `locator.ts`, `lost-click.ts`, `mouse.ts`.
- [x] `hover-pseudo-state.ts`, `input-route-state.ts`, `pointer-actions.ts`, `locator-reads.ts`, `page-state.ts`,
      `forms.ts`, `snapshot.ts`, `queries.ts`, `drag.ts`; delete `mapPoint` and `FRAME_OFFSETS_FN`.
- [x] Member texts. `doc/architecture/browser/automation.md` ("Selectors in frames") and
      `key-files/automation-mcp.md`.
- [x] `npm run typecheck`, `npm run lint`, the tests by name, a live check.
- [x] At completion (userdoc): `assets/guides/agents/browser-automation.md` (screenshot limit, `ref=` rows, new `frame=` row),
      `web-app-tests/browser-models-and-playwright.md` (frames row), `boards/bridge-versions-browser-automation.md`
      ("OOPIF refs are unsupported"), `whats-new.md`, comments in `api/types/browser-editor.d.ts` and
      `api/types/automation.d.ts` (`drag`: "in the same frame").

## Where the implementation differs from the design

| Design | Implemented, and why |
|---|---|
| `waitFor`/actions query `role=` in a frame with `queryAXTree` on its document | `queryAXTree` gets no answer (10 s, `page-not-rendered`) for a frame of another origin that is scrolled out of view. A frame scope reads `getFullAXTree` and filters by role; only `[include-hidden]` still uses the query (it is the one case where the full tree holds less). |
| The content quad of the `<iframe>` alone gives the point | Chromium answers the quad of a node inside a zoomed frame divided by that zoom (nested frames under CSS `zoom`). With two or more levels the quad is multiplied by the ratio of `devicePixelRatio` of its document to the session's root document. |
| `framed: window !== window.top` | The page answers the window depth, and the target says the depth of its main document (`rootFrameDepth`: 1 for a board), so a board's own document costs no extra command. |
| A ref of another document is seen by the page function | CDP refuses such an object as an argument of a call in the main document ("same JavaScript world"), so that error is the signal. |
| `frameHint` text | "The page has frames, and this selector reads only the main one: start it with frame=<iframe selector> >> or use a ref from snapshot()." |

Review decision: `window.screen` keeps reading every frame session below the app window, also a sandboxed frame inside a board or
in the HTML preview, as before this epic (US-2661, Concern 5). A refusal there would take away what works today.

Forced hover now asks for the element before `DOM.enable`/`CSS.enable`, because the element names the session.

## Results

**Red, before the change:** `frame-selectors.test.mjs` 0 of 12 passed (`'frame=#same' is not a valid selector`; the
not-found message had no hint), `boards/automation/frames.test.mjs` 0 of 1 (the same parse error). The 5 tests of
`frames.test.mjs` passed.

**Green:** browser `--test "frame"` in `actions` 17 passed, 0 skipped (12 new, 5 of `frames.test.mjs`); boards
`--test "frame"` 2 passed (the new one and `snapshot-frames.test.mjs`).

**Related tests by name**, all passed, 0 skipped: browser `drag` 4, `hover` 3, `click` 21, `ref` 12, `check` 7;
browser and boards `screenshot` 7, `background` 11, `shadow:` 10; `observe` `frame` 6 and `snapshot` 3; `keys` `frame` 10.
`npm run typecheck` and `npm run lint` pass. `locator.ts` has 587 lines, as before the task.

**Found after these runs, fixed with a red test first:** `clearForcedHovers` sends `CSS.disable` to every hovered
session, so a click after a hovered cross-site frame was removed failed once with "Session with given id not found".
A gone session now counts as cleared (`hover-pseudo-state.ts`). The `frame` and `hover` runs were repeated: 17, 2, 3 passed.

**Not verified:** Linux; pop-up windows (same code path); `role=…[include-hidden]` in a frame that is scrolled out of
view (it can end in `page-not-rendered`); a `perspective` transform (the point is approximate).

**Commands of a main-document element.** Recorded from `ipcRenderer.invoke` in the dev app, before and after the change,
for the same operations. Every count is the same.

| Target | Operations (commands before = after) |
|---|---|
| Browser page | click 9, click role= 27, click ref 13, `ref=` chain 7, type 9, count 1, innerText 1, isVisible 1, boundingBox 1, boundingBox ref 3, hover 19, hover ref 22, check 8, uncheck 7, select 2, query 10, query ref 7, waitFor 1, element screenshot 3, drag 9 |
| Board page | forced hover 37, count 1, boundingBox 1, boundingBox ref 3, hover ref 40, click ref 14 |
| `window.screen` | count 1, boundingBox 1, hover 2 |

Only the order differs, and only in forced hover (see above).

**Remote objects:** a click that polls a covered or missing element in a same-origin, cross-site or nested frame leaves
no object unreleased. (`getProperties` leaves prototype objects, as before this task, also for the main document.)

**Live, dev app:** on the REST Client board page with an added inner frame, the board editor and `window.screen` click
and read through `frame=` and through `f<N>-` refs; an overlay of the app window over the board is reported; the board
editor works while the board page is drawn behind another page.

## UI tests

`integration-test/tests/browser/automation/actions/frame-selectors.test.mjs`; all names start with `frame=` or `frame:`.

Fixtures in `integration-test/fixtures/http/browser/automation/`:

- `frame-selectors-child.html`: button "Frame button", input labelled "Frame name", a select, a checkbox, a far button below
  the fold; on every `click`, `input` and `change` it does `top.postMessage({ frame: name, type, id, value, x, y }, "*")`.
  Inline script only. `?nest=<url>` adds an inner iframe.
- `frame-selectors-top.html`: `#same` (same origin), `#opaque` (the child as a `data:` URL: another origin, same process),
  `#cross` (`localhost`), `#nest` (same origin with a `localhost` inner frame); `window.frameLog` collects the messages.
  `?style=` styles the frames, `?only=` shows one.

The test reads `evaluate("window.frameLog")` (main frame), so it checks what the frame received.

Refs are tested like selectors (US-2661 measured that `click`, `hover`, `drag` and `pressKey` by ref miss silently in a
cross-origin frame of the same process): the first test and the coordinates test also act by a ref from `snapshot()` in `#same`,
`#opaque`, a frame of the same host on a **second port**, and `#cross`.

| Test | Steps |
|---|---|
| `frame= acts and reads in same-origin, opaque-origin and cross-site frames` | per frame: `click`, `type`, `select`, `check`, `pressKey` with target, `innerText`, `count`, `setInputFiles`, `hover`; assert the log and values |
| `frame= reaches a nested frame and takes role= and label=` | `frame=#nest >> frame=iframe >> role=button[name="Frame button"]`, click and `isVisible` |
| `frame= waits, queries, and its refs are usable` | `waitFor({ selector })`; `query` returns refs with `f<N>-` for the cross-site frame; `click({ ref })` of them; `boundingBox({ ref })` |
| `frame= works inside within, fillForm and a ref scope` | object locator `within: "frame=#same"`; `fillForm`; `ref=<iframe ref> >> …` through `frame=ref=e12` |
| `frame= scopes a snapshot root and an element screenshot` | `snapshot({ root: "frame=#cross >> body" })` holds "Frame button"; `screenshot({ target })` returns an image for `#same` and `#cross` |
| `frame= waits for a late frame and names a missing one` | append the iframe after 800 ms, click succeeds; `frame=#none >> button` fails with `No frame matches`; `count` is 0 |
| `frame= is strict without nth=` | `frame=iframe >> button` rejects with `Ambiguous frame step`; with `nth=1` it clicks the second frame; `frame=#box` says "not an <iframe>"; `frame=#same` alone says "last step" |
| `frame: a click and boundingBox are exact with border, padding, scroll, scale and zoom` | `?style=border:10px solid;padding:20px;transform:scale(0.7)`, scrolled page, then `zoom:1.5`; `x`/`y` in the log within 1 px of the button centre; `boundingBox` within 1 px; `#same`, `#opaque`, `#cross` |
| `frame: an overlay of the page over a frame is reported` | overlay over the frames; `click` (selector and ref, `#same` and `#cross`) rejects "covered by"; the log stays empty; `force: true` does not throw |
| `frame: a lost click in a frame is reported, a delivered one is not` | a button that removes itself on `mousedown` rejects `click-not-dispatched`; a click with window capture listeners on the page and a click that removes its frame resolve |
| `frame= works on a background page` | the pattern of `background.test.mjs`: click and `count` under 5 s on `#same` and `#cross`, the active page stays |
| `frame: a not-found timeout on a page with frames points to frame=` | `click("#btn", { timeout: 500 })` rejects with `frame=` |

Added while implementing: nested frames in the coordinates, overlay and lost-click tests (with an overlay in the middle
document), `role=` in a frame that is scrolled out of view, contenteditable and slow typing, a click that reveals on
hover in a frame, window listeners of a frame that stop its events.

Board test, `integration-test/tests/boards/automation/frames.test.mjs`, fixture `fixtures/boards/automation/frames-board/`
(`index.html`, `frame.html`, scripts in files because of the board CSP; `<iframe id="own" src="frame.html">` and
`<iframe id="boxed" sandbox="allow-scripts" src="frame.html">`): `a board enters its own frame and refuses one it cannot read`:
click and `innerText` through `frame=#own`; `frame=#boxed >> button` rejects with "cannot read". The board CSP
(`frame-src 'self'`) blocks cross-site frames, so the sandboxed frame is the refusal case.

## Concerns

| Concern | Decision |
|---|---|
| Input of a cross-site frame goes to its own session and passes through overlays | Keep it, and report overlays with the hop hit test |
| A `perspective` transform is not affine | Accept an approximate point; no code |
| Quads are up to 0.3 px off layout values | Accept; tests allow 1 px |
| Cost | Main document: no extra call. A board's own document has `window !== window.top`, so it costs one `Page.getFrameTree` per point. A framed element: about 10 ms per attempt |
| The frame step counts hidden iframes | Yes, as Playwright; `:visible` narrows it |
| Drag between the page and a same-process frame by two selectors | Allowed (same session, checked over CDP); no special rule |
| A frame navigates between two commands of one attempt | Existing transient rules; a gone child session inside a frame scope becomes `missing`. A plain ref of a gone frame still fails at once |
| `selector-execution.ts` and `snapshot.ts` were just changed by US-2661 / US-2662 | The snippets above name roles, not line numbers; read the files again first |
| Pop-up windows | Same code path (browser target); not tested separately |

## Acceptance criteria

1. Every member that takes a selector accepts `frame=`, for same-origin, cross-origin same-process, cross-site and nested frames.
2. R1 to R7 give the right result, or name the overlay.
3. `boundingBox` and element screenshots work in cross-site frames.
4. A selector without `frame=` sends the same CDP commands as before for a main-document element (of a browser page).
5. A board and `window.screen` refuse a same-process frame that their document cannot read, with the reason.
6. The new tests pass; the existing `frames` and `background` tests pass; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/locator-grammar.ts` | `FRAME_STEP_NAME` |
| `src/renderer/automation/page-scripts.ts` | `frame=` parsing and split, `MISS_REASON_SOURCE`, delete `FRAME_OFFSETS_FN` |
| `src/renderer/automation/frame-scope.ts` | new |
| `src/renderer/automation/frame-geometry.ts` | new |
| `src/renderer/automation/selector-execution.ts` | scope, `missing`, `evaluateScoped`, `ref=` scope |
| `src/renderer/automation/locator.ts` | mapping, hop hit test, recheck, `isStillAt`, hint |
| `src/renderer/automation/lost-click.ts`, `mouse.ts` | recorder in the element's window |
| `src/renderer/automation/hover-pseudo-state.ts`, `pointer-actions.ts`, `input-route-state.ts` | forced hover per session |
| `src/renderer/automation/locator-reads.ts` | query and `boundingBox` in frames |
| `src/renderer/automation/page-state.ts`, `forms.ts`, `snapshot.ts`, `queries.ts`, `drag.ts` | section 6 |
| `src/renderer/automation/input-session.ts`, `types.ts` | delete `mapPoint` |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | grammar and member lines |
| `doc/architecture/browser/automation.md`, `assets/guides/...` | text |
| `integration-test/tests/...`, `integration-test/fixtures/...` | tests above |

## Files that need no change

`action-pipeline.ts`, `focus.ts`, `keyboard.ts`, `input.ts`, `synthetic.ts`, `navigation.ts`, `page-events.ts`,
`render-lease.ts`, `user-focus.ts`, `AutomationSurface.ts`, `automation-methods.ts`, `wait-for-function.ts`,
`CdpSession.ts`, `context-loss.ts`; `BrowserTargetModel.ts`, `BoardTargetModel.ts`; `main/cdp/*` (beyond US-2661). No
`window.persephone` change (no bridge version) and no new messages.
