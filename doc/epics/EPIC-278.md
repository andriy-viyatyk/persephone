# EPIC-278: Private pages and guests (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.5 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details:
[05-browser.md](../reviews/code-review-2026-12-24/05-browser.md), [07-scripting-agent-surface.md](../reviews/code-review-2026-12-24/07-scripting-agent-surface.md)
and CORE2-5 of [04-renderer-core.md](../reviews/code-review-2026-12-24/04-renderer-core.md)). What is taken out of a private or routed web page keeps its
privacy and its route, a private session ends completely, and an agent does not read the dialogs of a user's private page.

**The rule of this epic:** when the privacy or the route of something is unknown, refuse it or keep it private. Never fall back to the direct
connection. This holds for errors, restarts, session restore, pages moved between windows, and pages taken out of a Tor or proxied page.

## Goals

- A page taken out of a Tor or proxied page loads nothing over the direct connection. Its links open on the route that they came from.
- A page of a browser profile that does not exist any more loads nothing.
- The end of a private session ends its downloads and its handles. The user is asked before a running download is lost.
- Tor pages get no protected media and no notifications; Incognito pages ask.
- A click on a download link keeps the site's actions and an open permission request. A crashed page says so.
- An agent learns that a dialog or a notification of a user's private page exists, and nothing about its content.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2585](../tasks/US-2585-page-editors-one-constructor/README.md) | "Session only" is applied where a page's editor is created | CORE2-5 | Done |
| [US-2586](../tasks/US-2586-pages-keep-their-route/README.md) | One record for what a page inherits: privacy and route | BRW2-1, BRW2-B4 | Done |
| [US-2587](../tasks/US-2587-document-left-signal/README.md) | One "document left" signal per tab; crashed pages; the find bar | BRW2-2, B5, B7, B8 | Done |
| [US-2588](../tasks/US-2588-private-session-ends-downloads/README.md) | The end of a private session ends its downloads and handles | BRW2-3, B9 | Done |
| [US-2589](../tasks/US-2589-private-page-permissions/README.md) | Protected media and notifications in private pages | D5, half of BRW2-4 | Done |
| [US-2590](../tasks/US-2590-missing-profile-refused/README.md) | A missing profile and a missing Tor load nothing | left by EPIC-271 | Done |
| [US-2591](../tasks/US-2591-private-dialogs-hidden-from-agents/README.md) | Dialogs and notifications know the page that raised them | SCR2-4, SCR2-B4 | Done |

## Design (binding for the tasks)

### US-2585: one constructor for page editors

- The constructing functions of `editor-factory.ts` take the session fact and mark the id in memory before the first write. No call site calls
  `editorCache.keepInMemory` for a page editor by hand any more. One `newTextPageEditor(...)` replaces the six repeated lines.
- It is done first, because US-2586 then changes one parameter instead of ten call sites.

### US-2586: privacy and route in one record

- `SourceSession = { privacy?: "user" | "agent"; route?: SourceRoute }`, with `SourceRoute = "tor" | "incognito" | "profile:<name>"` (`"profile:"` is the
  default profile). `route` is set only when the browser page is routed (Tor, a proxy) or when its route is not known (not ready, failed).
- **One field carries it everywhere** (`sourceSession`, in place of `sessionOnly`): the page, link data, capability context, page descriptor. An opener that
  passes the field on passes both facts; there is no second field that can be forgotten. `false` still means "not derived from the focused page".
- The module that owns the rules (`page-session-privacy.ts`, renamed after what it holds) answers: what is inherited, `isSessionOnlyPage`, and
  `mayLoadDirectly(page)`. A route value that is not understood counts as routed.
- **What a routed page does:**
  - No HTML preview: the page says why. A content policy is not enough (preconnect, WebRTC and navigation pass it).
  - Markdown preview: no remote image, media or frame is requested.
  - Link lists: no remote thumbnail and no favicon request, also in tooltips and in the link dialog.
  - Every `http(s)` link opens in a browser page on the same route, whatever its file type: an image, JSON or video address too, because the HTTP provider
    and the video player would fetch it directly. Tor: a Tor page of the same owner, else a new one. A profile: a page of that profile. When that is not
    possible, the link is refused with a message.
  - A destination that the user names for one link ("Open in Default Browser", another profile) is the user's decision and is followed.
  - A board or a capability provider that could load remote content does not get the text by itself.
- `BrowserPageLinkOpener` is the only place that opens something out of a browser page: "Show Resources" and the results of site actions move there. The
  two menus only build items; "View Source" and "View Actual DOM" are written once, and a failed fetch gives a message.
- **Saved:** the record of a page from a proxied profile is saved with the page, so a restart keeps it. A private page is still never saved.
- A script whose page closes during the run takes the record at its start (the privacy part of SCR2-B7).

### US-2587: the document is left

- `documentLeft: Subscription<tabId>` on `BrowserEditor`, sent at `did-navigate` and at a crash. Per-document collaborators (translation, page model, site
  extensions, prompts, find) subscribe in their constructors. `onNavigationStarted` and the manual calls at a reload go. Site extensions run
  before the page model. Main settles permission requests at `did-navigate`.
- Crash: main ends full screen, settles requests and sends `guest-crashed`. The tab shows a panel with Reload, and its sound mark goes. Reads of a crashed
  page are refused at once instead of waiting for ever.
- `BrowserFindModel` follows the active tab itself and stops the search in the tab that is left.

### US-2588: the end of a private session

- `private-session.ts` announces the end of a partition once. The download service and `session-src` listen; nobody else ends private downloads.
  `watchingHost`, `discardWithPrivateHost`, `discardUnsaved` and the branch in `dispose` go.
- **Running download:** cancelled, its partial file is deleted. **Finished, waiting for a path or kept after a failed save:** deleted with the session,
  except while its Save dialog is open: that dialog finishes, and the file is saved where the user says. **Saved file:** never touched; only the entry
  goes from the list.
- Closing a private page or its window with running downloads asks first, through the existing question of the page's close.
- The Save dialog of a private page is told not to add the file to the recent files of Windows.

### US-2589: permissions

- One rule table for web pages, read by the check and by the request, with the kind of the session (Tor, Incognito, profile). A private session
  of unknown kind counts as Tor. Protected media and notifications: refused in Tor without a question, asked in Incognito (the answer lives as long as the
  session), as today in profiles.
- An answer names the origin that the bar showed; main refuses it for any other origin.

### US-2590: profiles and Tor without a route

- A browser profile that is not in the list has no route: a new, restored, moved or linked page of it opens nothing and says that the profile does not
  exist. **Decision:** the open pages of a profile that is deleted stop in the same way, in every window, and only then its data is cleared. Before, they
  stayed on the last route and went on writing data that the user had just deleted.
- A Tor page points at a dead proxy until Persephone's own Tor is ready, so another program on that port gets no request (backlog, EPIC-264).

### US-2591: dialogs, menus and notifications

- What the app shows is marked when it is raised: by the page that raised it, else by the page in front. When a user's private page is visible and nobody
  named a page, it is marked private. The mark stays when the page closes. A dialog of an agent's own script is never marked.
- An agent sees a neutral entry for a marked dialog, menu or notification: that it exists, its severity, and that the user must answer it. `cancel` stays
  possible for a dialog. The texts of the `call` tree and of `$help` say what is hidden.

## Order

Planning at the same time. The tests of all tasks are written and run on the unfixed code first, because a change of the app restarts it under a running
test. Implementation: US-2585, US-2586 one after the other; US-2587, US-2589 and US-2588 beside them where files do not overlap; US-2590 after US-2586;
US-2591 last, because it touches the callers of the others.

## Notes

### 2026-12-24

- Decision used: D5.
- BRW2-5 (split the download service) is not done; it is in section 5.4 of the review.

### Changes to the design during planning

- **US-2586:** the route has a fourth value, `"unknown"` (a download whose page is gone). Diagrams are not drawn on routed pages. A category page over a
  link list passed no route and loaded its thumbnails directly; it asks now.
- **US-2587:** an error page also ends the document (it sends no `did-navigate`). Main has its own refusal for a crashed page, because popups and
  automation do not pass through the tab.
- **US-2588:** moving a private page to another window ends its session too, so it asks as well. The sweep of temporary files at quit stays.
- **US-2589:** measured: the permission handlers have no say over protected media (the check is called and its answer is ignored). The switch that works is
  the permissions policy of the document, so private sessions get `encrypted-media=()` in their response headers. The page's preload reports a
  refusal, and in Incognito the normal bar asks; Allow reloads the page.
- **US-2590:** the data of a deleted profile is emptied before its entry goes (a failure keeps the profile) and again when its pages are gone. When the
  settings file exists and cannot be read, no page has a route, also not the default profile and Incognito.
- **US-2591:** the window's own screen automation is refused while a hidden dialog, menu or notification is on screen, and the native `alert()` box of a
  private page has no title for agents.

### Result

- **All bugs existed** and were reproduced by the new tests on the unfixed code, for the expected reason. BRW2-B9 is fixed after the documentation of Electron and Windows; the
  test checks the option that the dialog gets. No native dialog was opened and nobody's list of recent files was read.
- One suspected defect did not exist: the find bar of a restored tab showed the right numbers.
- **Found and fixed on the way:** a routed page fetched its source directly after a restart, because the session handle is not stored; category pages, the tags panel and
  bookmarks of a routed page loaded pictures directly; an unknown or misspelled profile name opened a direct page; an unreadable settings file meant "no proxy"; closing one page of a profile
  removed the service workers of the others; a profile named `default` shared the data of the built-in one; Tor pages could talk to a foreign program on the Tor port; a link for a
  new Tor page was lost when the first start failed; the address of an error page could not be loaded again; Escape counted as a click; every page could recognise
  Persephone by an attribute; an answer in Site permissions could go to another site after a redirect; the native `alert()` box told agents the address of a private page.
- **Privacy part of SCR2-B7:** the output of a script whose page closed during the run keeps the record of that page. The rest of SCR2-B7 stays in roadmap item 1.11.
- **BRW2-4:** the types and the rules of web pages are done with D5; the split of the file is in the backlog.
- **Decisions made in the owner's place:** open pages of a deleted profile stop in every window, and unsaved input in them is lost (the question says so); a name that is not in the list opens
  nothing; after a damaged settings file was set aside, browser pages stay closed until a restart; moving a private page asks before its downloads are lost; an agent may cancel a hidden
  dialog but not answer it; a destination that the user names for one link leaves the route; diagrams and HTML previews are not drawn on routed pages; Allow for protected media reloads
  the page.
- **Known limits:** an `about:blank` popup of a private page can still use protected media; a page of an older session file has no route; a user can switch a routed page to an installed
  board, which gets the text. See the [backlog](../tasks/backlog.md#follow-ups-from-epic-278-private-pages-and-guests).
- **A download stalled for more than 10 seconds in three early test runs.** It did not repeat. A stand-alone Electron script without Persephone showed the same kind of stall (one of 80 files was
  created 2.3 s late), so the file scan of the computer is the likely cause; it is not proven.
- **Not checked:** Linux; Widevine with a real license server; quit with a running private download and hiding to the tray (they use the same code as closing a window); the real Tor network;
  a board's claimed download after a restart.
