# EPIC-290: Frames, shadow DOM, locators (ai-vision review)

## Status

**Status:** Completed
**Created:** 2026-12-26
**Completed:** 2026-12-26

## Overview

Epic B of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): findings B4, B6.1 to B6.6, B6.8 and D3.

**The rule of this epic:** what a snapshot shows can be addressed, and what cannot be shown or addressed is named.

## Goals

- A snapshot prints the content of every frame below its own `Iframe` line, also in nested frames, and names a frame that cannot be read.
- `CSS`, `text=`, `label=`, `role=` and the attribute engines enter open shadow roots.
- One selector step, `frame=`, addresses content in a frame, in every member that takes a selector.
- The point of an element in a frame is right, and the hit test and the lost-click check see every frame around it.
- `select` takes labels, a bare ref is explained, one URL pattern rule serves waits and routes, `evaluate` takes top-level `await`.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2661](../tasks/US-2661-snapshot-frame-content/README.md) | A snapshot shows the content of every frame | B4, B6.4, B6.5 | Done |
| [US-2662](../tasks/US-2662-selectors-in-shadow-dom/README.md) | Selectors enter open shadow roots | B4, B6.2, B6.8 | Done |
| [US-2663](../tasks/US-2663-selectors-in-frames/README.md) | Address content in a frame by selector | B4 | Done |
| [US-2664](../tasks/US-2664-select-patterns-evaluate/README.md) | Select by label, one URL pattern, `await` in evaluate | B6.1, B6.3, B6.6, D3 | Done |

Order: US-2661 and US-2664 at the same time (their files do not overlap), then US-2662, then US-2663.

## Design (binding for the tasks)

### US-2661: snapshot of frames

- For each `Iframe` line the snapshot asks which frame the element owns (`DOM.describeNode` gives `frameId`). A frame with its own CDP session is read there; a frame of the same process is read with
  `Accessibility.getFullAXTree({ frameId })` in the session of its parent. Both ways are recursive, and the lines go below the `Iframe` line. A page without an `Iframe` line makes no extra call.
- The prefix of a ref names a **CDP session**, not a frame: an element in a same-process frame has the plain ref of its session (`e123`, or `f1-e123` inside a cross-site frame 1). A `backendDOMNodeId` is unique in its
  process, so no new ref form is needed. Pointer actions on such a ref miss in a cross-origin frame of the same process until US-2663 repairs the coordinates.
- The number of a frame session stays the same while the frame lives, also over a new or a scoped snapshot. A full snapshot drops the frames that are gone. `ref.ts` owns the numbers.
- A frame whose content cannot be read says so on its `Iframe` line, with the reason.
- **Access:** a browser page may be read as before (all its frames). A board or the app window enters a same-process frame only when the parent document could do it itself (`contentDocument` is not null). A cross-site frame
  of a board is named and not entered. Main answers which rule holds (`cdpOwnedFrames`), because main knows the kind of the target.
- `root` takes every locator form. The hint of a shortened snapshot suggests only what is not in use.

### US-2662: open shadow roots

- One function in `page-scripts.ts` answers "the roots below this scope": the scope and every open shadow root in it. With one root the engines run exactly as before.
- CSS: each root is asked natively. A selector with a combinator is also matched over the composed tree (`x-card button`), as Playwright does.
- One order over all roots: a host, its light children, then its shadow content. Strictness, `nth` and `query` use this order. (Playwright lists the light matches of one CSS selector first; the order here is the one that an agent sees in a snapshot.)
- `text` and `textGone` of `waitFor` also read open shadow roots.
- `css=` is the name of the CSS engine in the string grammar only; the object form keeps `selector`.
- `waitFor({ selector })` and `waitForSelector` take every locator form, like `root` of a snapshot (found in US-2661: a ref ends in a TypeError).
- A selector that looks like a ref (`e78`, `f1-e78`, `[ref=e78]`) and matches nothing is answered with the ref form. An action answers at once.

### US-2663: `frame=`

- **Choice: a selector step, not an option.** `frame=#pay >> role=button[name="Pay"]`. A step works wherever a selector works: actions, reads, waits, `within` of an object locator, `fillForm` fields, `target`, snapshot `root`.
  An option would be a new name in about 30 option objects, their types and `call-options.ts`, and could not name a different frame for the source and the target of one call or for `waitForSelector(selector)`.
- The value is one step that finds the iframe element (CSS, or an engine such as `title="Payment"`, or `ref=e12`). `nth=` directly after it picks one of several; more than one frame without `nth=` is an error. Steps before it
  narrow the search, steps after it run in the document of the frame. Nested frames are chained. A frame that is not there yet is waited for like an element that is not there yet.
- The one parser of the grammar (`page-scripts.ts`) splits the chain. `selector-execution.ts` stays the single host entry: it finds the frame, then runs the rest in the document of the frame (its session and its own window).
  A selector without `frame=` takes the path of today.
- Access follows the rule of US-2661, from the same source.
- **Coordinates:** one function maps a point of a frame's document to the page, hop by hop from the content quad of the `<iframe>` element against the size of the frame's viewport, for refs and selectors, so borders, padding, scrolling,
  nesting, scaling, rotation and zoom are in it. It replaces `FRAME_OFFSETS_FN`, which knows no scaling and nothing of a cross-origin frame in the same process.
- **Hit test:** at each hop the point must reach the `<iframe>` element in the parent document. An overlay over a frame is reported as for any element.
- **Lost click:** the recorder is armed in the window of the element, so a click in a same-process frame is checked like a click in the page.
- An element of the main document costs no extra call.

### US-2664

- `select`: an exact `value` first, then the label. The error lists up to 10 options, and none for a control that looks like it holds a secret.
- URL patterns: one rule in `src/main/cdp/url-pattern.ts` for `waitForResponse`, `waitForURL` and `route`: the exact URL, a glob (`*` within a path segment, `**` anything, `\*` a literal asterisk), or, for a string that starts with `/`,
  the same compared with the path on any host. An exact URL that matches today still matches. The timeout error names the pattern and what it was compared with, never a URL of the page.
- `evaluate`: a string runs as today. Only when it does not compile, and `await` is the reason, it runs again with the console semantics of Chromium (`replMode`). Nothing has run before that, so nothing runs twice.

## Notes

### 2026-12-26

- Models: Opus 5.6 owns the epic; Sonnet subagents investigate, implement and run the completion skills. No Codex (the user's decision for this run).
- **B4 was worse than the review says.** Cross-site content was not only at the wrong place, it was not indented and missing inside a same-origin frame; a scoped snapshot renumbered the frames, so an old ref could name another frame. By ref, `click`, `hover`,
  `drag` and `pressKey` in a cross-origin frame of the same process reported success and did nothing, and an overlay of the page over a frame was not noticed.
- Found on the way and fixed: a click on a shadow host was "covered" by its own content; `type` into a contenteditable in a shadow root failed; `isEnabled` ignored `aria-disabled` on a host; `waitFor({ selector: { ref } })` ended in a TypeError; five
  frames that do not answer took 7.5 s; `boundingBox` and an element screenshot were refused in cross-site frames; synthetic typing in a frame appended, or crashed a cross-site page.
- **Decisions made in the owner's place:** `frame=` is a selector step (reason above). The order over shadow roots is the one of a snapshot, not Playwright's. One URL rule for waits and routes: equality is always tried first, so an exact URL still
  matches; the one edge is a full URL with a literal `*`, where another URL that fits the glob can now end the wait earlier (`\*` pins it). `window.screen` keeps reading every frame session of the app window, as before; a board enters only frames
  that its own document can read. A bare ref fails at once in an action, also when an element with such a tag name would appear later.
- **New owners:** `composed-tree.ts` (open shadow roots, order, combinators), `frame-documents.ts` (`FrameDocuments.locate`: which document a frame holds, and the access rule), `frame-scope.ts` (`frame=`), `frame-geometry.ts` (points and hit test through
  frames), `secret-field.ts`, `frameNumber` in `ref.ts`, `GoneRefError`, `refSelectorHint`, `compileUrlString` in `url-pattern.ts`.
- **Speed:** a page without frames makes no extra command. Without shadow roots the only new cost is one walk over the elements: 50,000 elements, CSS 0.3 to 2.7 ms, `text=` 62 to 64 ms, `label=` 17 to 20 ms.
- **Checks at the end:** 43 new or rewritten UI tests by name, 0 failed, 0 skipped; 2 of them again with `--prod`. typecheck, lint, `guides:check` and `i18n:check` pass. No new messages, bridge unchanged. The full suite has not run on this code.
- **Not verified:** Linux; pop-up windows with frames (same code path); a `perspective` transform around a frame (the point is approximate); a URL wait on a crashed page.
- Left for later: [backlog](../tasks/backlog.md), "Follow-ups from EPIC-290".
