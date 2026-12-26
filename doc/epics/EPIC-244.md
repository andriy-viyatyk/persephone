# EPIC-244: Browser page ownership in main

## Status

**Status:** Completed (2026-12-11)
**Created:** 2026-12-11

## Overview

Roadmap item **3.2** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.6), the
structural follow-up to BUG-1 and BUG-2 (fixed locally by US-2317, commit `d29929a7`). Main-process page policy asks
"whose browser page is this webContents" in several ways: downloads ask `browserGuests`, then `browserPopups.getOwner`;
the permission prompt handler scans guests only; the CDP, network-log and registration-key helpers in
`browser-service-composition.ts` each fall back from guests to popups by hand. A webview guest registers only on
`dom-ready`, so a "pending" guest is in neither registry. Small security rules are re-derived beside them: "does this
session leave through Tor or a proxy" (two Tor predicates) and "which origin to name" in host-drawn surfaces (three
implementations). Unseen-mode visibility is relayed main → renderer → guest although main owns the state.

Findings: BRW-1, BRW-7, BRW-8, BRW-11 (area report [04](../reviews/archive/refactoring-2026-12/04-browser.md)).

## Goals

- One resolver in main, `pageOwnerOf(contents)`, answers "whose browser page is this" for tabs, popup windows (through
  their root guest) and pending guests. Every main-process page policy asks it: downloads, permission prompts, the CDP /
  network-log / registration-key lookups and the ai-vision signal. No policy keeps its own guest-then-popup fallback.
- "Private" stays one session fact (`isPrivatePageSession`, US-2317) and the resolver carries it, so a popup of an
  Incognito/Tor page is private for every policy whether or not a registry knows it.
- One `isRoutedSession(ses)` and one `originLabel(url, frameOrigin?)` (BRW-7).
- `PageVisibilityOverride` owns unseen-mode visibility end to end; the renderer relay goes (BRW-8).
- The small main duplicates get one name each (BRW-11).

## Design (shared by all tasks)

**Owners.**

- `src/main/browser/page-owner.ts` (US-2376): `pageOwnerOf(contents)` and the key → contents lookup for CDP. It reads
  `browserGuests`, `browserPopups` and `hostWebContents`; the registries stay the owners of their records.
- `src/main/browser/private-session.ts`: unchanged, still the one "private page session" rule.
- `browserNetworkService.isRoutedSession(ses)` (US-2377): Tor (armed, live or retired) or proxied.
- `src/shared/origin-label.ts` (US-2377): the one origin label for host-drawn surfaces, main and renderer.
- `PageVisibilityOverride` (US-2378): unseen-mode state, delivery to every frame of a guest, and the document-start
  answer.
- `src/ipc/browser-ipc.ts` (US-2377): `browserGuestKey(editorId, id)` / `parseBrowserGuestKey(key)`.

**Security invariants (every task, checked at every plan review).**

1. A popup window (and its popups) of an Incognito or Tor page resolves to its private owner for every policy: its
   download is never broadcast, never listed to agents (`getDownloads()` without a viewer), never written to
   `recentDownloads.json`, and the save folder is not remembered.
2. No policy falls through to a weaker rule for an unregistered or unknown webContents. A private-session download
   with no resolvable owner is cancelled with the notice (US-2317, kept). A browser-session webContents with no owner
   still passes the download limiter (it gets no gesture).
3. The US-2317 fixes stay in force: popups use their own `UserActivation` fed by real input and a `BrowserPopupGate`
   (one gesture per open); `main.runtime.processes` masks private pages; the client-certificate policy refuses private
   and routed sessions.
4. Permission prompts are shown only for a registered tab. A popup window or a pending guest has no prompt bar of its
   own, so its request is denied (stored "allow"/"block" decisions still apply, as today).

**Unchanged contracts.** `DownloadEntry.privateOwnerId` is the editor id (the renderer filters on it); the CDP and
network-log key string `<editorId>/<id>` stays byte-identical (agent-visible); the `popups-blocked` / `new-window`
events go to the root tab; the launch argument `--persephone-unseen-mode-enabled` stays for the first document.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2376](../tasks/US-2376-browser-page-owner/README.md) | One browser page owner resolver in main | BRW-1 | Done |
| [US-2377](../tasks/US-2377-routed-session-origin-label/README.md) | Routed session, origin label and small main duplicates | BRW-7, BRW-11 | Done |
| [US-2378](../tasks/US-2378-unseen-mode-in-main/README.md) | Unseen-mode visibility owned by main | BRW-8 | Done |

Order: US-2376 → US-2377 → US-2378. US-2377 edits the download service after US-2376 reshapes it.

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision (epic): popup windows and pending guests do not prompt for permissions.** They have no prompt bar; showing
  a popup's prompt in the opener tab would ask the user about a window they are not looking at. Kept as today (deny),
  now decided through the resolver instead of by registry miss.
- **Decision (US-2376, at review): a popup can never lose its guards.** `applyPopupPageGuards` (once per contents, a
  `WeakSet`) runs from the creation guard and again from `guardPopupWindow`, so a popup the creation predicate misses is
  guarded as before; this also keeps the non-idempotent `guardPageDialogs` from running twice. The network logger uses
  the registry-only `registeredPageOwnerOf` (no pending classification on the request path).
  `browser-service-composition.ts` keeps the two tab-only senders (prompt bar, ai-vision signal) so `main-services.ts`
  stays a table.
- **US-2376 verified:** typecheck and lint pass; live on a local test server: a normal-tab download is listed to agents
  (`main.downloads.getDownloads()`); an Incognito-tab download and a download from a popup window of an Incognito page
  start (Save dialog, temp file) but are absent from the agent list; in the Incognito popup a `window.open` on a timer
  is blocked, a click opens exactly one window, and `Notification.requestPermission()` resolves `denied` with no prompt,
  while the tab's own request shows its prompt bar; `main.runtime.processes` names the popup process `[private page]`.
  Not verified live: completion and `recentDownloads.json` (an agent may only cancel the Save dialog; covered by code and
  the downloads UI suite), the pending-popup script-window probe, Tor.
- **Decision (US-2377): no source URLs in the Mark-of-the-Web for private or routed downloads.** `recordsDownloadSource`
  writes `ReferrerUrl`/`HostUrl` only for a direct, non-private session; Incognito, Tor (armed, live or retired) and
  proxied downloads get `ZoneId=3` alone (before: only a live Tor partition skipped them). The board-claim path passes
  `isRoutedSession` as `routed`, so an armed or retired Tor session's claimed download no longer takes the direct pinned
  fetch (`session-src-protocol.ts`): a real DNS/socket leak in the old code.
- **US-2377 verified:** typecheck and lint pass; live: a popup window title reads `http://127.0.0.1:18744 — EPIC244
  popup` after the move to `originLabel`. Not verified live: the dialog box title (agent automation answers page
  dialogs, so no box shows), Mark-of-the-Web contents (the Save dialog cannot be confirmed by an agent), Tor.
- **Found (pre-existing, not from this epic):** closing a popup window while its download's Save dialog is open leaves
  the dialog open with no parent window (the download stays pending until the dialog is answered). Backlog entry added.
- **Fix (US-2378, at verification): `PageVisibilityOverride.start()` sweeps existing webContents.** The implementation
  tracked only guests created after `start()`; the owner added a sweep of `webContents.getAllWebContents()` (track each
  guest, watch each host's `did-attach-webview`) so a guest that exists before the service starts still gets the
  document-start answer and the subframe broadcasts.
- **Decision (US-2378): pinned subframes are visible too.** `pin` now broadcasts to every frame of the guest, so a pinned
  page's iframes read the same state as its top document (before: only the top document was rewritten).
- **US-2378 verified:** typecheck and lint pass; the relay names are gone from `src`; live: with unseen mode on, a
  minimized window's page and its same-origin iframe both stay `visible`; turning it off flips both to `hidden` once,
  turning it on again flips both back. The UI suites `browser` and `core/unseen-mode` pass (124 passed, Tor skipped:
  opt-in). The minimized-visibility test fails only while another window covers the test window after `restore`
  (Chromium's own occlusion state, unseen mode off); it passes with the dev window minimized and failed the same way
  with US-2378 stashed.
- **Review (epic): no blocking findings.** One fix applied: the private-download fail-closed rule treats an empty owner id
  like a missing one (`!owner.editorId`), so a popup whose root key does not parse is cancelled, never recorded as an
  ordinary download. Unreachable with real keys; closes the gap exactly.
