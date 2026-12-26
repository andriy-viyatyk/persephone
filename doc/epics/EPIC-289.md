# EPIC-289: A success is a success (ai-vision review)

## Status

**Status:** Completed
**Created:** 2026-12-26
**Completed:** 2026-12-26

## Overview

Epic A of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): findings B1, B2, B3, B5, B6.9 and M1.

**The rule of this epic:** no call reports something that did not happen, and no wait hangs on a page that is ready.

## Goals

- Trusted input on a page that is not visible reaches the page, or the call fails at once and names the way out.
- `navigateAndWait` answers with the navigation that it started, and `networkidle` ends on a page with a cross-site iframe.
- An action that opens a dialog under the policy `manual` returns at once with the dialog.
- An option name that a method does not know gives a warning next to the result.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2657](../tasks/US-2657-background-page-input/README.md) | Trusted input on a page that is not visible | B1 | Done |
| [US-2658](../tasks/US-2658-navigation-waits-own-navigation/README.md) | A navigation wait follows its own navigation | B2, B3, B6.9 | Done |
| [US-2659](../tasks/US-2659-dialog-ends-the-call/README.md) | A page dialog ends the waiting call | B5 | Done |
| [US-2660](../tasks/US-2660-unknown-options-warning/README.md) | Unknown options give a warning | M1 | Done |

## Design (binding for the tasks)

The details, the experiments and the numbers are in the task documents.

### US-2657: input on a page that is not visible

- An inactive page or inner tab is `display: none`, so Chromium draws no frame for it: input waits 5 s for each step, and a wheel, a screenshot or a `role=` read never answers. For the time of one operation the
  addressed page is drawn **behind** the visible one (a lease). The active page and its content do not change. No case that works today is refused.
- One place applies the lease and the focus guard to every member: `AutomationSurface.run`.
- Keys go to the addressed page, never to the page in which the user types; the user's focus is given back.
- A command that still cannot be answered ends at the timeout of the operation with a coded error that names the page and `pages.showPage`.
- A click whose recorder ran completely and saw no event is the error `click-not-dispatched`; the cases that prove nothing stay silent.
- A board that is not visible has no screenshot of its own (it is cut out of the window), so that call is refused and never returns the picture of another page.

### US-2658: navigation waits

- A call that starts a navigation (`navigateAndWait`, `back`, `forward`, `reload`) first drops a load that still waits for its response, then takes only the navigation with its own
  `loaderId`. `waitForNavigation` and `waitForURL` start nothing and follow no such rule.
- A navigation that is cancelled, answered with 204 or turned into a download is answered at once with what happened.
- A same-document change during a load ends nothing and keeps the status of the document.
- `networkidle` needs the `load` of the document. A request of a frame that left the process does not count. Traffic inside a cross-site frame does not count after `load`.
- `cdp-waits.ts` is split: the plumbing of a wait, the response wait, the navigation wait, the tracker of one navigation, the requests in flight.

### US-2659: page dialogs

- The existing pending reason `dialog` and the existing race are used. New between the processes is one notice without an answer and without page text.
- A dialog ends only the calls that drove its own tab. The scope of a call starts after the access check, so a private page that the agent may not use is never in it.
- The text of the page is quoted, cut, marked as page text, and is not in `_meta`.

### US-2660: unknown options

- One module owns the names, the classification of a path and the text. It reads the path and the arguments only and does not walk the tree: the approval hook of the library walks twice and broke
  `storage.set`.
- The names are a table by member path, as in `ai-vision-call-policy.ts` (guardrail 10 allows a declared table that lint compares with the rows). The type checker compares each entry with the `.d.ts` method,
  and `describe-tables-check.mjs` fails on a method with options and without an entry.
- A value of an option is never printed. A member without an entry never warns.

## Notes

### 2026-12-26

- Models: Opus 5.6 owns the epic; Sonnet subagents investigate, implement and run the completion skills. No Codex (the user's decision for this run).
- **B1 is not quite what the review says.** A browser `click` on a background page did reach the page, after 5 to 9 s; only the caller had gone on. "Success and no event" was real for `pressKey` (the keys went to the page
  in which the user types) and for `clickAt` on a background board. A wheel, a screenshot and a `role=` read never answered. All cases are fixed by the same lease.
- **B6.9 was worse:** a hash change during a load also ended the wait early (35 ms instead of 838 ms).
- 204 and download already failed at once; now the error says what happened.
- Found on the way and fixed: `history.pushState` of the old page ended the wait; an invalid URL ran to the timeout; a response body that the page never reads kept `networkidle` waiting; `handleDialog(true, null, …)` was refused;
  a screenshot of a hidden board showed the page of the user; a board that loads while it is drawn behind took the focus; the options of `check` / `uncheck` and `showMcpInspectorPage` were not declared.
- **Decisions made in the owner's place:** no refusal for a background page, except the screenshot of a board. Requests inside a cross-site frame do not count for `networkidle` after `load`. The error for "no event at all" stays
  silent on a page with its own capture listeners on `window`, because a false error is as bad as a false success. The option names are a table by path and not a field of the rows. A page dialog keeps the pending reason `dialog`.
- **New owners:** `render-lease.ts` (`runOnDrawnPage`, `answerFromDrawnPage`), `user-focus.ts`, `offstage-leases.ts` with `setSlotPresence`, `isDrawnBehind`, `cdp-guest-rendering.ts`, `cdp-navigation-wait.ts`,
  `NavigationTracker`, `InFlightRequests`, `cdp-pending-wait.ts`, `PageDialogScope`, `quotePageDialogText`, `call-options.ts` (`unknownOptionsWarning`).
- **Checks at the end:** 62 UI tests by name, 0 failed, 0 skipped; 2 of them again with `--prod`. typecheck, lint, `guides:check` and `i18n:check` pass. No new messages, bridge unchanged. The full suite has not run on this code.
- **Not verified:** a covered window; a minimized window with the final code (before it, wheel and `role=` answered in about 1 s, clicks took 0.1 to 18 s, and a screenshot failed with `page-not-rendered`); a minimized board; the focus
  guard while the app window has the focus of the operating system; dialogs of a pop-up window; the warning next to a native dialog.
- Left for later: [backlog](../tasks/backlog.md), "Follow-ups from EPIC-289".
