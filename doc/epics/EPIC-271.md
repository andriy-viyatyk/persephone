# EPIC-271: Private pages stay private (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 0.2 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): the places where something about a private or proxied
page, a user's document or the user's clipboard gets to a place that it was promised not to reach. Each fix closes the leak at its owner and gets
a UI test that fails without the fix, where the suite can reach it.

## Goals

- A page behind Tor or a proxy cannot make Persephone look up a name over the user's own DNS.
- `content.open()` of a board follows the same network, session and file rules as every other path of that board.
- What the user copies in an Incognito or Tor page is not stored in a clipboard history, neither ours nor the one of Windows.
- The user's Incognito links never land in a page that an agent may read.
- Deleting a browser profile, or clearing its data, leaves nothing that the user typed or visited.
- Only the user's click starts Cinema mode, never a page.
- The UI tests neither read the user's clipboard into a log nor lose what is on it.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2547](../tasks/US-2547-no-dns-hints/README.md) | Pages cannot start name lookups outside their proxy | BRW2-B1 | Done |
| [US-2548](../tasks/US-2548-board-content-open-rules/README.md) | `content.open()` follows the rules of the board | BED-B1, BED-B6 | Done |
| [US-2549](../tasks/US-2549-private-copies-not-recorded/README.md) | Copies from private pages are not recorded | BRW2-B2 | Done |
| [US-2550](../tasks/US-2550-incognito-same-owner/README.md) | An Incognito link opens only in a page of the same owner | BRW2-B3 | Done |
| [US-2551](../tasks/US-2551-profile-search-history/README.md) | Clearing a browser profile clears everything it kept | BRW2-B6 | Done |
| [US-2552](../tasks/US-2552-cinema-mode-by-user-only/README.md) | Cinema mode starts only by the user's click | BRW2-B10 | Done |
| [US-2553](../tasks/US-2553-tests-keep-the-clipboard/README.md) | Tests keep the user's clipboard private and whole | AUT2-B4 | Done |

## Design (binding for the tasks)

### US-2547: name lookups

- One switch in `src/main/app/main-setup.ts`, set before `app` is ready, with the reason beside it. It applies to every renderer of the app, so
  it holds for Tor, proxied profiles, Incognito, boards and popups alike. No per-session variant.
- **Changed after the measurement:** the switch is only the default of a document. One `meta` tag of the page turns prefetch on again, and then the
  pointer over a link resolves its name. A small preload (`src/preload-dns-opt-out.ts`), registered once per browser session, opts every document
  out first, which is final for that document. It also reaches popups.
- **Measure, do not assume.** A netLog of the session shows a host resolver request for the hinted name, or none. Use names under `.localhost`
  (nothing leaves the computer). Measure each hint with and without the switch: the `dns-prefetch` link tag, the same as a `Link:` response header,
  a page that turns prefetching on itself (`<meta http-equiv="x-dns-prefetch-control" content="on">` and the response header) with ordinary
  links, `preconnect`, `modulepreload` / `preload`, speculation rules, WebTransport. The first ones may not listen to the same setting.
- The check becomes a step of the recurring Electron upgrade ([US-1757](../tasks/US-1757-castlabs-electron-upgrade/README.md)).

### US-2548: `content.open()`

- A request on a route that the user chose (Tor, a proxied profile) and a Tor fetch of a board check no name with the local resolver. A proxy that
  the board names keeps the local check, because it could reach the local network.
- The rule "internet only" keeps its owner (the network policy that `nodeFetch` and the bound session source enforce). The bug is that the options
  get lost on the way: `pipeFromLink` hands `sessionHandle` and `boardNetworkPolicy` to `resolveRegisteredSourcePath`, and the HTTP resolution
  writes them into the provider config. The unreachable branch goes. No second copy of the rule.
- `BoardContentResources.open` refuses an HTTP pipe without a policy (fail closed), so a future resolution path cannot lose it silently.
- A Mneme document needs `fileSystem: "full"`, like any other file outside the board folder, unless it is the page's own source or an item that the
  user opened the board with. No new permission. The refusal is `BoardGrant.deny("fileSystem")`, before anything is read.

### US-2549: copies from private pages

- **Windows' history and other tools:** a copy that Persephone itself writes for a private or session-only page (the context menu of a web page,
  links and code of a session-only document) carries the format `ExcludeClipboardContentFromMonitorProcessing`. Our own watcher already obeys it.
  The option belongs to `toClipboard` / `htmlToClipboard` and `system-clipboard.ts`; callers do not build formats.
- **Our history:** `captureChange` skips a copy that Persephone's own process owns while the page in front of the user is private: the focused
  contents is a private page (`pageOwnerOf`), or the focused app window shows a private or session-only page. One predicate, evaluated when
  the event arrives, before any await. When it cannot be answered, the copy of a normal page is still recorded.
- Copies made in normal pages, in Monaco and in other programs are recorded as before.

### US-2550: same owner

- `BrowserEditor.matches` requires the same owner for Incognito pages. When none matches, a new page opens.
- A link event that an agent's or a board's script sends says so (`scriptCaller`), so the rule also holds for `app.events.openRawLink`.

### US-2551: profile data

- `browserProfiles.remove` and `clearData` clear the search history, also in the memory of every open window; `remove` deletes the file.
- An open page of a deleted proxied profile stays on its proxy; before, it went direct (found while planning).
- Main gets one function that empties a session. It serves the end of a private session and "clear profile data".

### US-2552: Cinema mode

- The child's preload tells main over IPC, which a page cannot do. Main keeps no state: it forwards the notice to `senderFrame.parent`. The
  window message stays only to tell the parent *which* frame element it is; the parent acts when both carry the same session id.
- The Cinema button is part of the page's DOM, so a page can click it by script. Its handler requires `event.isTrusted`.

### US-2553: tests and the clipboard

- `saveClipboard` / `restoreClipboard` of `capture-guard.test.mjs` move to `integration-test/tests/helpers/` and serve all tests that write the
  clipboard. The content never leaves the main process of the test app.

## Notes

### 2026-12-24

- Decisions used: D1 (Phase 0 first). D5 (protected media and notifications in private pages) is covered by none of these bugs. No roadmap item
  named it, so it is now part of 1.5 in the review.
- BRW2-1 (one record for privacy and route) stays in roadmap item 1.5; nothing here starts it.
- **Tests that need the clipboard** are proved with stand-ins inside the main process of the test app (`electron.clipboard`, the watcher
  process), because the user may be working. What this leaves unproven is listed in the tasks.
- **All bugs of the app were reproduced** by the new tests, which failed for the expected reason (one of the 19 is a control and passed). The test
  of `persephone.fetch` was rewritten later; only its first form ran on the unfixed code. AUT2-B4 was read, and its test was seen to fail with a
  helper broken on purpose, because the old code writes the real clipboard.
- **The first goal is met except for rare frames:** a frame that a script fills, or an iframe inside a popup, can still cause a lookup when the page
  turns prefetch on and the pointer is over a link.
- **Found while planning and fixed here:** one `meta` tag defeats the DNS switch (US-2547); switching the session path of boards on would have started
  a local lookup of a proxied name (US-2548); an agent's script could put a tab into the user's Incognito page (US-2550); a deleted proxied
  profile sent its open pages direct (US-2551); eight more test files could overwrite the user's clipboard, and one more read it into the log (US-2553).
- **Decisions made in the owner's place:** a copy from the sidebar or a dialog while a private page is in front is not recorded; "Clear data" also
  clears the search history, without a new message; a page of an unlisted profile keeps no search history; a private source can be opened once by a
  board, as before; the runner refuses a test file that reads the system clipboard.
- **Measured** (stand-alone Electron, loopback): every hint in the table of US-2547. **Only read:** a board's redirect
  to a private address, and the MCP port rule on the session path.
- **Not checked:** real copies with Ctrl+C and the history of Windows (US-2549 has a manual check); the rewritten clipboard tests, because they write the
  real clipboard; a download claimed from a Tor page; pointer-over in a cross-origin iframe.
- **Old test logs** on a developer's computer can hold clipboard text. US-2553 has a command that lists the file names; nothing was deleted.
- **Left open:** see the [backlog](../tasks/backlog.md#follow-ups-from-epic-271-private-pages) and roadmap items 1.5 and 1.6 of the review.
