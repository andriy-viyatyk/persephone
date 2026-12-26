# EPIC-291: Shorter and more useful answers (ai-vision review)

## Status

**Status:** Completed
**Created:** 2026-12-26
**Completed:** 2026-12-26

## Overview

Epic C of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): findings M2 to M6, B6.7, H2, H3, S3 and D4.

**The rule of this epic:** an answer holds what the agent needs for its next step, and nothing that it did not ask for.

## Goals

- A method that opens a page returns the summary of that page.
- The list of pages tells browser pages apart, and shows nothing of a page that is private to the user.
- `ui.notify` does not make an agent wait; a wrong value type and a failure in the main process are told in plain words.
- Help is never refused. `window.screen` follows the access rule of the pages that it shows.
- Reading `guides` or `capabilities` gives a short value, and every printed path can be used.
- An event about a board goes to the sessions that know this board.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2665](../tasks/US-2665-page-openers-and-list/README.md) | Page openers return the page, the page list tells pages apart | M2, M3, D4 | Done |
| [US-2666](../tasks/US-2666-notify-types-ipc-errors/README.md) | A toast does not block, and errors in plain words | M4, M5, B6.7 | Done |
| [US-2667](../tasks/US-2667-help-never-refused/README.md) | Help is never refused, and events reach the sessions that need them | M6, H3 | Done |
| [US-2668](../tasks/US-2668-guides-value-capability-paths/README.md) | A short value for guides, and capability paths that end | H2, S3 | Done |

Order: US-2665 and US-2667 at the same time, then US-2666 and US-2668 at the same time (the files of a pair do not overlap).

## Design (binding for the tasks)

### US-2665: openers and the page list

- **One rule:** a method of `pages` that opens a page, or shows one of Persephone's own pages (`show…Page`), returns this page as a `PageWrapper`, as `openFile` does; over `call` that is the page summary. Methods that move between
  known pages (`showPage`, `showNext`, `openPopover`) still return nothing: the agent has the id, and a summary after every step makes answers longer. The internal `PageModel` never leaves the wrapper: that is what the `undefined`
  result protected (US-923), and `wrap()` protects it too. An opener that was refused returns `undefined`.
- Methods that return something else today keep it (`openUrlInBrowserTab` returns the page id).
- **The list shows the address of the active tab as host and path**, without scheme, credentials, query and fragment, and cut to a fixed length. The host alone does not tell the pages apart when an agent tests one local application; the query and the
  fragment carry tokens and are left out. The full URL stays one read away (`pages[i]`). A page that is private to the user, or that came out of one, gets nothing: the same predicate as the `url` field of the summary.
- `routed` and every other field that a page summary can have is in the field list of `pages.$help`.

### US-2666: toast, types, errors

- `ui.notify` through the agent's `call` returns when the toast is on screen: `{ key, runId }`. `key` is the key of `ui.alerts`; `script.result(runId)` gives the answer of the user (the existing store of pending calls, no new option). Scripts, boards
  and `app.call` keep the promise that settles when the toast closes.
- **One owner for value types:** a function that names the member, the expected type and the type that arrived. Every writable member of the script API that takes a fixed type uses it, in the setter, so that scripts get the same message.
- **IPC framing:** one function in `src/shared/utils.ts` removes `Error invoking remote method '…': Error: `, also in the middle of a text. It is applied where errors leave for an agent (the answer of `call`, the error text of a script), so a new IPC
  method is covered without a line of its own.

### US-2667: refusals and events

- **`window.screen` follows the access rule of the pages that it shows.** A private page that the agent opened may be read by this agent through `pages[i].editor`, so a view of the window that contains it shows nothing new. A visible page that is private to the
  user still refuses the whole window, also next to a page of the agent. A screenshot of a board is a part of the same window, so it is refused while something private of the user is drawn over the board (found in the investigation). The guide already says this; the code is corrected.
- **`$help` and `$describe` are never refused.** When a call that only asks for help (no method call on the path) is refused, one owner answers from the static part of the descriptors: kind, summary, members, groups, help. No member is read and no value, live child or
  summary of the refused node is shown. The answer says that the node is refused at the moment and why.
- **An event that says "read the model of this page again" goes to the sessions that have read this model.** The main process keeps these pages per session, as it keeps `seenKinds`; the renderer reports what a call has read and filters. When in doubt, the
  event is sent. `events.recent()` and `events.since()` keep the complete history.

### US-2668: guides and capabilities

- The value of `guides` and of a guide folder is a short summary; the list of entries is in the hint below it, as for every other node. `guides.tree(folder?)` returns every page as path and title; that fits into one answer, a tree with summaries does not.
- A provider that is pinned has no `providers`. The old longer path ends in an error that says what to use.
- **One owner for writing a name into a path:** a dot for an identifier, brackets otherwise. The copies in `guides.ts`, `editor-guide-help.ts` and other files use it.
- A capability method whose name is not an identifier is printed in brackets and is readable there. Only channels can have such a name, and an agent may not call a channel, so no call form is needed (found in the investigation).

## Notes

### 2026-12-26

- Models: Opus 5.6 owns the epic; Sonnet subagents investigate, implement and run the completion skills. No Codex (the user's decision for this run).
- **Not as the review says.** S3: the size report did not stop because of the provider loop (it skips `.providers[`), but because two grouped pages list each other without end; the tool skips `.grouped` now. Method names with a hyphen exist only on
  channels, which an agent may never call, so the defect is the printed path only. Its two errors were such a path and the refused `window.screen.recording`. M4: a toast of type `error` held the call for 25 s and gave no key.
- **Found on the way and fixed:** a script that ends with a page printed the private fields of the wrapper; `null` was stored as the text of a page, and the MCP Inspector and Log View members accepted any type; the help of every member below a refused node was
  refused, not only `recording`; a screenshot of a board showed a private popover of the user that lay over the board.
- **Decisions made in the owner's place:** the page list shows host and path, not the host alone (pages of one local application would look the same) and not the full URL (query and fragment carry tokens). `showPage`, `showNext`, `showPrevious` and
  `openPopover` still return nothing. `ui.notify` returns `{ key, runId }` and has no new option; answers of toasts have their own store of 32, so they push out no other result. `window.screen` is allowed beside a private page of the agent, because the
  agent reads that page through its editor anyway; a private page of the user refuses the whole window, as before. `null` as page content is an error now. `guides.tree()` gives titles only, because all summaries do not fit into one answer.
- **Changed for boards:** `persephone.call("guides")` gives names; the replacement is `persephone.call("guides.tree", { args: [] })`. `window.persephone` is unchanged, so there is no new bridge version.
- **Sizes (characters, first read of a session):** `guides` 22,394 to 3,144 (value 19,925 to 574), `guides.agents` 25,051 to 5,887, `guides.editors` 11,360 to 3,504, `guides.tree()` 8,980, overview 2,962 as before. `pages` grows by about 130 characters
  of text and 36 for each browser page with an address, and saves the second read after an opener. Only guide nodes had a value over 2,000 characters; the largest other values are `main.runtime` (899) and `capabilities["content.view"].providers` (725).
- **New owners:** `page-address.ts` (address of a list line), `value-type.ts` (`assertValueType`), `stripIpcFraming`, `call-ui-view.ts`, `ai-vision-refused-help.ts` (`resolveHelpAlways`, `declareRefusedChild`), `model-reads.ts`, `ai-vision-path.ts`
  (`childSegment`), `PagesModel.openHref`, `privateOverlayRefusal`.
- **Checks at the end:** 31 new or rewritten UI tests by name, 0 failed, 0 skipped; 6 of them again with `--prod`. typecheck, lint, `guides:check` and `i18n:check` pass; the descriptor report ends with 0 errors and without its limit. The full suite has not
  run on this code.
- **Not verified:** Linux; the user's Tor page under `window.screen` (same rule as Incognito); the native file dialog behind `openFileWithDialog`; `ui.notify` and `guides.tree` called by a board; the comprehension questions (they belong to epic D).
- Left for later: [backlog](../tasks/backlog.md), "Follow-ups from EPIC-291".
