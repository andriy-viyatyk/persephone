# EPIC-279: Board editor (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.6 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details:
[14-board-editor.md](../reviews/code-review-2026-12-24/14-board-editor.md), and PLAT2-2 of
[02-board-platform.md](../reviews/code-review-2026-12-24/02-board-platform.md)), with three findings of [EPIC-271](EPIC-271.md) and one of
[EPIC-278](EPIC-278.md). A board page has one answer to "which file is this", "what does the toolbar hold", "which page shows this board" and
"may this board reach that computer".

**The rule of this epic:** what the user or the document owns is asked from its owner, never copied. And no permission check starts with
contacting the thing it is about to refuse.

## Goals

- After Save As or a rename a content board, the tab and the Explorer agree on the file, and the old file is never written again.
- What the user typed or chose in a board's toolbar survives an update of another control.
- What a board says while it loads is kept, and one bad argument at startup fails its own call only.
- Two frames of one board see each other's edits, and neither loses its own.
- A link of a board opens in a tab that shows the board.
- A board makes Persephone contact another computer only within its permissions: by a file path, a link, a proxy or a provider.
- A board page that cannot show its board says why and offers a way out.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2592](../tasks/US-2592-board-document-path/README.md) | One owner of a board page's document path | BED-2, BED-B4, EDC-8 (path half) | Done |
| [US-2593](../tasks/US-2593-board-toolbar-values/README.md) | The toolbar's values live in `BoardFrameChrome` | BED-3, BED-B2 | Done |
| [US-2594](../tasks/US-2594-board-startup-messages/README.md) | What a board says while it loads is kept; shim fixes | BED-B3, B5, B10, B12 | Done |
| [US-2595](../tasks/US-2595-board-frames-share-edits/README.md) | Frames of one board see each other's edits | BED-B11 | Done |
| [US-2596](../tasks/US-2596-no-contact-before-scope-check/README.md) | No contact with another computer before the scope check | EPIC-271 (UNC path) | Done |
| [US-2597](../tasks/US-2597-link-handler-page-lookup/README.md) | The page of a link handler is looked up | PLAT2-2, PLAT2-B3 | Done |
| [US-2598](../tasks/US-2598-board-pages-without-board/README.md) | Board pages that cannot show their board; bundled boards in Board properties | BED-B8, B9, B13 (B7 dropped) | Done |
| [US-2599](../tasks/US-2599-board-provider-proxy-route/README.md) | Own content provider, proxy address, boards on routed pages | EPIC-271, EPIC-278 | Done |
| [US-2600](../tasks/US-2600-board-small-items/README.md) | Small items of the board area | small items of area 14 | Done |

## Design (binding for the tasks)

### US-2592: the document path

- `model/BoardContentFile.ts` answers: the current path, the readable local path (`ensureLocalPath`, one shared promise), what is persisted, cleanup.
  The content board gives it the host's path; nothing keeps a second copy. EPIC-270 and EPIC-275 already changed part of BED-B4: reproduce what is left.
- After Save As and rename: writes go to the new file only; `getFilePath()` names the new file, also after a reload of the board and after a restart;
  opening the new file finds the tab; opening the old name does not. Checked on the files on disk.
- A materialized copy of an old source is not handed out for a new one, and is removed.
- Persisted field names stay. `getFilePath()` of simple boards stays the same.

### US-2593: toolbar values

- The model item is the value. The view record writes a user change into it before it emits, for a text box on each keystroke; only the message to the
  board waits. The record is a renderer of the item. The two placement predicates live in `board-chrome-protocol.ts`.
- A patch that names `value` wins over the user's text and cancels its waiting message; a patch that does not name it changes nothing about the value.

### US-2594: startup messages

- `statusText.set`, `muted.set`, `working` and `saveHandler` wait like the toolbar events. `save.handlerSync` goes when nothing else needs it.
- A message that cannot be copied rejects its own call when it is queued. The rest of the queue, `connected` and the handshake always follow.
- One rule in `src/shared/board/` says which `data:` images a board may open, read by main and renderer.
- The context menu is rebuilt when its element left the page. Copy and Cut are not offered for a password field.

### US-2595: edits of several frames

- The writing frame is named with each write, and every other frame gets the change. The echo guard stays for external changes only as far as it is needed.
- Before a change of one frame goes to another frame, that frame is asked for its waiting text (`BoardEditsFlush`, `RemoteEdits`).
- A write carries the version of the text it was built on. When the document moved on since then through another frame, changes of different lines are
  combined; when both changed the same lines, the later write wins as today and the board log says so.

### US-2596: no contact before the check

- `BoardFileAccessService` first checks the **spelling** of a path. A path that names another computer (UNC, `//host/`, mixed slashes, `\\?\UNC\`, `\\.\`,
  `file://host/`) goes on only when the spelling already lies in what the board may use: its own root, a picked or remembered path, a delivered source,
  or full file access. Everything else is refused at once, without `realpath`, `stat`, name lookup or a native dialog.
- The rule covers every way in: all file methods, `watch`, `rememberFile` / `rememberFolder`, `getFileAccess`, `openBoard`, TypeScript projects, the hosted
  read, files under a root (`authorizeInsideRoot`: `board://`, browser session scripts), `setWorkingFolder`, icon files, start folders of the file dialogs,
  `content.open()`, `openContent` and `openRawLink`.
- The second, canonical check stays as it is.
- A mapped drive is not refused: the user connected it, and its host is not chosen by the board.

### US-2597: link handlers

- As in PLAT2-2: a reservation by root exists only while a page opens. An open page of the board is found through `boardPageRouter` each time. A route is
  settled in one method. A frame gets only requests of its own board root.

### US-2598: pages without a board

- The placeholder pages carry the page toolbar with the editor switch. A disabled bundled board says so and offers **Enable**.
- Board properties of a bundled board: "Bundled with Persephone", and **Disable** in place of Unregister.

### US-2599: provider, proxy, routed pages

- `content.open()` accepts the scheme of the board's own content provider (with the `service` permission) and of no other board.
- The proxy that a board names is a destination: its address passes the same check as a target address, on every hop, before a connection is made.
- An installed board on a page with a route: the user is asked before the text goes to it; a script or an agent is refused. Bundled boards follow what
  `mayLoadDirectly` already decides for them.

### US-2600: small items

- The small items of area 14 that are still open and need a few lines. The larger ones go into the backlog. BED-1 and BED-4 are not part of this epic.

## Order

Planning at the same time. The tests of all tasks are written and run on the unfixed code first. Then US-2592, US-2595 one after the other
(both change the content board); US-2593, US-2596, US-2597 beside them; US-2594 after US-2595 (shim and bridge version); US-2598 and US-2599; US-2600 last.
The bridge version rises once for each task that changes what a board can notice.

## Notes

### 2026-12-24

- No decision of section 6 (D1-D6) touches this epic.

### Changes to the design during planning

- **US-2592:** EPIC-270 had already fixed the tab, the Explorer and the restart half of BED-B4. Left were the running board (`getFilePath()`, `getSourceUrl()`),
  main's read exception and watch, a renamed archive entry, and two frames that read the source twice. `state.filePath` stays as the saved copy; it is
  never read while a document exists. Frames learn of a move by a private `document.moved` event.
- **US-2595:** a write carries the text it was built on, not a version number: the host then needs no history. An answer of `onFlush` that touches the
  same lines loses to the newer text (it is the older edit); every other write wins as before. Both write a line to the board log. The same rule fixes the
  backlog row "A board can write an older text over a reload". The review's "no shipped board does this" was wrong: the published Notebook and Todo do.
- **US-2596:** a board with `service` or `execute` is not refused by `openRawLink`, `setWorkingFolder`, `source.navigate` and the start folder of a dialog, because
  its own programs reach any computer. The file methods follow `fileSystem` only.
- **US-2597:** a waiting request follows the board to another tab, a running one ends with `handler-closed`. A tab left empty on purpose rejects all.
- **US-2599:** EPIC-278 said that an installed board never gets routed text by itself. That was not true for a file mask at open; fixed here.
- **BED-B7 dropped:** a restart with a Git catalog update and 8, then 16 slow manifests restored folder and stream boards correctly each time. The window that the
  review describes exists in the code, but could not be hit.
- **BED-B13 existed:** image and icon were painted together.

### Result

- **All bugs except BED-B7 existed** and were reproduced by the new tests on the unfixed code, for the expected reason.
- **Found and fixed on the way:** `getFilePath()` failed for a source whose address has a query; a sidebar view's `onFlush` was never asked, so its waiting text was
  not saved; `[::ffff:127.0.0.1]` reached Persephone's own MCP port past the `appScripting` rule, as a target too; a board that reloaded during its start lost the
  request it was opened for; `alwaysOpensNewPage` could leave requests in a queue that nobody read; an SVG opened in place was shown as a broken PNG; an agent's
  `boards.unregisterBoard` of a bundled board reported success and did nothing.
- **Changed after the review of the code:** the device spelling `\\?\UNC\` counted every computer as one share for start folders; a routed page's record is also
  inherited where an installed board would open by its file mask; the working folder may be on the share of the hosted document; only text that a board
  writes at once in its `onFlush` counts as a flush answer; a view whose write crossed another view's text gets the current text again.
- **Decisions made in the owner's place:** the later write wins when two views change the same lines, except a flush answer, which is the older edit; an installed
  board on a routed page is asked about at every switch, and a script is refused; an untrusted board keeps its folder name in the Boards panel, a trusted
  one shows its manifest name; `boards.unregisterBoard` throws for a bundled board; the file that a page was opened with stays readable for the board after Save As.
- **Bridge versions 1.83.0 to 1.89.0**, one for each task that a board can notice. No published board needs a change; Notebook, Todo and Torrent Viewer gain
  from the fixes.
- **Known limits:** see the [backlog](../tasks/backlog.md#follow-ups-from-epic-279-board-editor).
- **Not checked:** Linux; a real share on another computer (the tests use a stand-in, and the loopback share for the allowed cases); a real mapped drive; the real Tor network;
  the published Notebook by hand.
