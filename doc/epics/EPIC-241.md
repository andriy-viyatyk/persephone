# EPIC-241: Locator page engine

## Status

**Status:** Completed
**Created:** 2026-12-11
**Completed:** 2026-12-11

## Overview

Roadmap item **2.4** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md). "Pick the element
this locator means" is one rule, but each page snippet re-implements it, and the copies disagree: actions are strict
among visible matches, reads are strict among all matches, the legacy getters and `waitFor` take the first match, the
synthetic paths filter `visibleOnly`, and forced hover indexes an already-sliced list (BUG-7). `ref` + `nth` means
something different in reads and actions. The page-side snippets copy the element description, the node identity and
the hit test (three drifted copies), and the locator grammar's validation is written twice (host object-locator
compiler and page string parser) besides the prose. Automation operations branch on `target.id === "app"` instead of
asking the target.

This epic gives locator target selection one named rule with named purposes, gives the page snippets one shared
library, lets automation operations ask the target for its capabilities, decides BUG-17 by D3, and closes US-2360.

Findings: AUT-1, AUT-2, AUT-12 ([05](../reviews/archive/refactoring-2026-12/05-automation-test-runner.md)), BUG-7, BUG-17
(D3), and the follow-up US-2360 from EPIC-240.

## Policy

- **D3 (decided 2026-12-10):** follow Playwright. Locator *reads* (`isVisible`, `isEnabled`, `isChecked`, `innerText`,
  `boundingBox`, `count`, `allInnerTexts`, `query`) count **all** matches, and `nth` picks from all matches. The help
  that said "visible matches only" is fixed. Actions (`click`, `hover`, `focus`, `type`, …) keep today's rule: strict
  among visible matches, `nth` counted after visibility filtering. Both rules are stated once in `LOCATOR_GRAMMAR`.
- **Legacy getters** (`getText`, `getValue`, `getAttribute`, `getHtml`, `exists`) and `waitFor`/`waitForSelector` keep
  first-match on purpose; the rule names that purpose (`first`).
- **Agent-facing error texts stay verbatim**: "Ambiguous selector … Use a ref, narrow the selector, or pass { nth }",
  "Strict locator matched N elements for …", "Element not found or not visible: …", the actionability texts and the
  hover hint.

## Goals

- One page-side target-selection function (`selectTargets`) inside `resolveCandidatesSource()` with named purposes
  (`action`, `read`, `first`); no snippet slices `matches` itself (AUT-1).
- One host entry for "run a body on the locator's element" (`runOnLocator` with a purpose); `ref` + `nth` defined once
  there. `locator-reads.ts`, `queries.ts`, `hover-pseudo-state.ts` and the synthetic paths in `mouse.ts` use it, and the
  `"ref" in locator ? callOnRef : evaluateWithCandidates` branch is not re-spelled per operation.
- BUG-7 fixed: `hover(sel, { nth: 1 })` keeps `:hover`, and `click(sel, { nth: 1 })` can reveal a hover-revealed
  element.
- One page snippet library in `page-scripts.ts`: element description, node identity and one hit test shared by
  actionability, the hit-target recheck (both branches) and the lost-click recorder; `displayed` from `VISIBLE_FN`;
  the unused `HitTargetRecheck.covered` removed or used (AUT-2, M option).
- Grammar validation tokens (regex flags, role token, `nth` integer) declared once and used by both the host compiler
  and the page parser (AUT-2).
- `IAutomationTarget` declares its capabilities (forced hover, click verification, native-drag guard); `mouse.ts` and
  `AutomationSurface` ask it instead of comparing `id === "app"` (AUT-12).
- US-2360 closed: after `releaseFromTestRun()` (and any other input release) no `:hover` remains on the page.

## Design

**AUT-2: M (snippet library), not L (typed page engine).** The roadmap allows either. This epic takes M:
- The grammar is not growing; the drift is in selection rules and copied helpers, which M removes.
- L adds a build step that changes the production bundle at exactly the place where the "Wn is not defined"
  minification bug happened (commit `6e81f9de`), and it needs packaged-app verification for every later change.
- M keeps the page engine a `String.raw` template, but every shared piece has one source, and the validation tokens
  the host compiler needs come from one TypeScript module that also feeds the page source. L stays possible later.

**Owners.**
- `src/renderer/automation/page-scripts.ts`: the page snippet library (resolver, `selectTargets`, describe, identity,
  hit test).
- `src/renderer/automation/locator.ts`: `runOnLocator` (the one host entry with a purpose) and the object-locator
  compiler.
- `src/shared/locator-grammar.ts` (or the name the US-2363 plan settles on): validation tokens shared by the compiler and
  the parser. Serialized page code must not call module functions (see `automation-page-primitives.ts`): only string or
  `RegExp.source` constants are interpolated.
- `src/renderer/automation/types.ts`: the capability declaration on `IAutomationTarget`.
- `src/renderer/automation/input-route-state.ts`: the release (US-2360).

**Agent-facing changes.** D3 help text (`LOCATOR_GRAMMAR`, the read members' summaries), the matching
`api/types/*.d.ts` comments, `assets/guides/agents/browser*.md` and the web-app test guides, if they state the old rule.
Locator members are reached by boards through `window.persephone.call()`: a behaviour change there bumps
`BOARD_BRIDGE_VERSION` with a history line; a help-only change does not.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2362](../tasks/US-2362-locator-target-selection/README.md) | One locator target-selection rule | AUT-1, BUG-7, BUG-17 (D3) | Done |
| [US-2363](../tasks/US-2363-page-snippet-library/README.md) | Page snippet library and shared grammar tokens | AUT-2 | Done |
| [US-2364](../tasks/US-2364-automation-target-capabilities/README.md) | Automation target capabilities | AUT-12 | Done |
| [US-2360](../tasks/US-2360-release-leaves-hover/README.md) | Input release leaves `:hover` on the page | US-2360 | Done |

Order: US-2362 → US-2363 → US-2364; US-2360 independent.

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- US-2360 root cause (found live by the epic owner, before any change): the forced state **is** cleared by the release.
  `InputRouteState.release` reaches `clearForcedHover` and `CSS.disable` works: after `hover("button")` and
  `releaseFromTestRun()`, a raw CDP `mouseMoved` away from the button clears the red, while the same move without the
  release keeps it red (forced). What stays is the **emulated pointer**: `hover()` dispatches a trusted `mouseMoved` to
  the element, and Chromium keeps that element `:hover` until the next mouse event. No pointer state is released, and
  `hover`/`click` do not even record their point in `InputRouteState`. The repro's `button.matches(':hover')` is
  `false` in a guest page even during a real hover, so it does not tell forced from real. A raw `mouseMoved` to
  `(-1, -1)` clears the real hover.
- BUG-7 reproduced live: `hover("button", { nth: 1 })` leaves no forced hover on the second button.
- US-2360 verified live: `hover("button")` → `releaseFromTestRun()` leaves the button unhovered with no further input;
  a held `mouseDown` is still released by the same call. Typecheck and lint pass.
- US-2362 verified live (data: fixture with hidden plus visible duplicates and hover-revealed menus):
  - `click(".menu", { nth: 1 })` clicks the second menu.
  - `count(".dup")` is 3, `isVisible(".dup", { nth: 0 })` is false, and `innerText(".dup")` fails with "Strict locator
    matched 3 elements".
  - `click(".dup")` fails "Ambiguous selector … 2 visible matches".
  - The screenshot "not found" text is unchanged.
  - The implementer's run covered the full table, including the `hover(".row", { nth: 1 })` hold after a raw CDP move.
  - Typecheck, lint and guides:check pass.
- US-2363 verified:
  - Every agent-facing grammar and actionability text is identical before and after (implementer's table).
  - Live by the epic owner:
    - A role-name regex query, an exact object role click and a `role=checkbox[...]` check all work.
    - `[checked]` is read correctly.
    - `role=button[name=/x/gg]` gives "Invalid regular expression flags."
  - Typecheck and lint pass.
  - String selectors do not pierce open shadow roots (refs do). This was the same before the epic, so it was not
    changed.
- US-2364 verified:
  - The four `target.id === "app"` checks in `mouse.ts` and the duplicate click-check gate in `AutomationSurface`
    are gone; operations read `target.automationCapabilities`.
  - Live by the epic owner: a browser `hover(".b", { nth: 1 })` keeps `:hover` after a raw CDP move away, and a
    following click clears it. `window.screen.hover("button", { nth: 0 })` works.
  - Typecheck and lint pass.
- Epic end:
  - `npm run build-prod` passes.
  - UI tests `browser`, `core/mcp`, `core/scripting`, `boards/bridge` and `boards/trees`: 191 passed, 0 failed,
    2 skipped.
  - `/review` (Sonnet): no findings. `/document` and `/userdoc` (Sonnet) updated the developer docs and the agent
    guides. `guides:check` passes. No catalog messages changed, so no translations were needed.
- Plan reviews:
  - US-2362: the strict-read message is spelled once as page-side expression text (no placeholder splitting). The
    hit-target recheck stays non-strict. No new UI test (roadmap rule); the live checks use a `data:` fixture.
  - US-2363: the prose `LOCATOR_GRAMMAR` stays a literal (no state-filter list built from constants). No new UI test.
    The interpolated grammar tokens are plain strings built at module load, so the `6e81f9de` minification risk does
    not apply. `npm run build-prod` runs once at epic end.
- Decisions made by the epic owner in the user's place:
  - AUT-2 takes the M option (see Design).
  - Actions keep "strict among visible, `nth` after visibility filtering". D3 changes only the read rule and its help.
  - `ref` + `nth` stays purpose-dependent: reads treat `nth > 0` as selecting nothing, actions ignore `nth`. It is now
    defined once (`refSelectsElement`).
  - `BOARD_BRIDGE_VERSION` 1.74.0 → 1.75.0: BUG-7 changes what `hover` / `click` with `{ nth }` do through
    `persephone.call()`.
  - Object-locator and string-locator error texts for the same invalid input stay different (both verbatim). The
    shared tokens make both paths accept and reject the same inputs.
  - US-2362: after a successful hover reveal (`click` on a hidden, hover-revealed target), `{ nth }` indexes all
    matches, the same list the reveal used. Without the reveal, `nth` keeps counting visible matches. Without this,
    `click(".menu", { nth: 1 })` failed once the reveal showed only one menu.
  - US-2360: the release also moves the emulated pointer out of the page (`mouseMoved` to `(-1, -1)`), so that page
    handlers see a `mouseleave`, as when a user's mouse leaves the page.
