# EPIC-272: Bundled boards keep what the user typed (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 0.3 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): the REST Client and Excalidraw boards lose edits, whole
collections and library items, and "Copy as cURL (cmd)" can run a part of the request body. The host learns to ask a content board for its last
edits, the REST Client gets one owner of its document, and the shared Excalidraw library is merged instead of overwritten.

## Goals

- An edit in a content board reaches the document before a save, close, reload, editor switch or page move, for every board that takes part.
- A board that does not take part, or does not answer, never blocks one of these actions.
- What the user types into a new or incomplete REST collection is kept and can be saved.
- The Excalidraw library keeps every item that any window added; a library that cannot be read is never overwritten.
- Installing an Excalidraw library from the web works, with a smaller grant than before.
- A copied `cmd` command sends exactly the request and runs nothing else.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2554](../tasks/US-2554-content-board-flush/README.md) | Content boards hand over their last edits | BRD-1, BRD-B5 | Done |
| [US-2555](../tasks/US-2555-rest-client-document-owner/README.md) | REST Client: one owner of the document | BRD-B1, BRD-B2, BRD-2 (document half) | Done |
| [US-2556](../tasks/US-2556-excalidraw-shared-library/README.md) | The Excalidraw library is shared, not overwritten | BRD-B3, BRD-B4 | Done |
| [US-2557](../tasks/US-2557-curl-cmd-quoting/README.md) | "Copy as cURL (cmd)" is safe to paste | BRD-B9 | Done |

Order: US-2554 first (the other two boards' tasks use it); then the rest.

## Design (binding for the tasks)

### US-2554: the flush request

- **Board side:** `persephone.host.onFlush(callback)` returns an unsubscribe function. The callback returns the document text, or `undefined` when
  nothing waits; it may return a promise. The shim writes the returned text through the same path as `setContent()`, only when it differs from the
  document, and then answers. The answer carries no text. So a late answer is not lost while the page still holds the document: its `content.set`
  arrives as a normal edit.
- **Boundary:** one new method `content.flush` in the `HostToBoardRequests` map, sent with `BoardFrameEndpoint.request` (`PendingRequests`, its
  timeout, the wire error). The shim tells the host whether a callback is registered, with the same replay after the frame load that the save
  handler has. **The host asks only a frame with a registered callback**, so all other boards cost nothing.
- **Limit: 2 seconds** for one request, a named constant with this reason: a healthy board answers in milliseconds, a drawing with large images in a
  few hundred, and a user accepts two seconds on a close but not five. After a timeout the host does not ask that frame again until the
  late answer came, so one close waits at most once. A timeout or an error in the callback is logged in the board's log, never shown as a failed save.
- **Host side:** the existing hook `flushPendingEdits` stays synchronous. The document gets an asynchronous step before it, for editors whose text
  is in another frame (`BoardContentEditorModel` registers it, `ContentHostSlot` and `TextFileModel` own it as they own the synchronous one). An
  editor without it must keep its timing: no added `await` that changes the order of today's saves.
- **Where it is awaited** (the plan checks each one, and looks for more): save and Save As, reload and a change of the file on disk, encrypt /
  decrypt, closing a tab and leaving it by navigation, the editor switch (before the old editor gives the document up), the page move to another
  window, saving the window state (quit, language reload), reloading the board, a new grant that rebuilds the frame. The decision whether to ask "save
  changes?" is made after the step, also when the document was not modified before.
- Ctrl+S needs no second mechanism in the shim: every save goes through the host, and the host asks.
- `BOARD_BRIDGE_VERSION` 1.81.0 with a history line; board guides and agent guides describe `onFlush`.
- Excalidraw uses it in this task; the REST Client in US-2555.

### US-2555: one owner of the REST document

- The main frame owns the document, the response cache and the selection. New class `CollectionDocument` in its own file: parse, normalize, operations,
  the waiting save, `flush()`. `RestClientModel` keeps the request run and the view state; the views are not restructured (roadmap item 1.8).
- **The panel frame never reads or writes the document, the cache or the selection.** It draws a snapshot (id, name, method, collection, selected id)
  from `persephone.state` and sends commands. No URL, header, body or response enters the shared state. Only the main frame writes the
  snapshot, only the panel writes commands; two quick commands must both arrive. The panel can load first and then shows nothing until the snapshot is there.
- **An empty document** shows a default request that is not in the document yet. Opening it does not mark the page as modified. With the first
  change of the user, the request itself is added and then changed.
- **Normalize in one function** (`normalizeRequest`), with the defaults of the built-in editor (removed in `8bab479f6`). Unknown fields are kept. A
  field with a type that cannot be converted without loss is an error on the page, not an empty list. A missing or repeated id is replaced by one
  that is unique in the file and the same for the same text at every read, so that waiting edits and the selection still find their request.
  Opening such a file does not mark it as modified.
- A save that fails keeps the page marked as modified and the edits waiting.

### US-2556: the shared library

- **Owner of the file:** main writes it. `persephone.writeFile` gets an option for a conditional write: it replaces the file only when the file still
  holds the text that the caller read (or still does not exist), else it fails with the code `conflict`. Main runs these writes one after the
  other for one path, and writes with `writeFileAtomic`. Additive bridge change: 1.82.0. The task plan first checks that no existing
  method already does this.
- **Owner of the merge:** a new file `src/library-store.js` in the board. Load, three-way merge by item id (last list seen, this drawing, the file),
  conditional write, retry after `conflict` with a limit. A removal is a difference to the last list seen, never "not in my list".
- **Unreadable is not empty:** only "not found" means empty. A locked, unreachable or damaged library blocks saving and is reported once with the path;
  the items that the user adds meanwhile are written when the file can be read again. The file is never replaced or moved.
- The library follows the file and the setting `library-path` while a drawing is open. After a change of the folder nothing of the old library is
  written into the new one. The older `library` key is read.
- **Install from the web:** `persephone.fetch` with `network: "internet"`; `library-fetch.cjs` goes. Size limit. The URL comes from a web page, so the
  network policy matters: a loopback or private address must be refused. The tests use a loopback fixture and must not weaken the policy in the product.

### US-2557: the `cmd` command

- One quoting function, in two steps: first the rule of the C runtime that curl reads its arguments with (backslashes are doubled only before a
  quote or at the end), then `^` for `cmd.exe`, including the quotes themselves, so that `cmd` never enters its quoted mode. `%` must not
  expand, a line break must arrive as a line break. URL, method and every header go through the same function; the method also in the
  bash format.
- **Measured while planning:** a paste into `cmd` treats a tab, CR, Esc and Backspace as keys (CR runs the rest), and characters after the
  8190th of one line run as new commands. So long lines are split, and a request with such a character is refused with a message. Tabs and CRLF in a
  body that is valid JSON become spaces and LF. A URL or header name that curl would read as an option or a local file is refused.
- **Proof:** the test starts its own `cmd.exe`, gives it the produced text as typed input, and a loopback server compares the received body, method and
  headers byte for byte; a harmless marker proves that nothing else ran.

## Notes

### 2026-12-24

- Decision used: D1 (Phase 0 first).
- The view half of BRD-2 (views that update instead of being rebuilt), BRD-3 and BRD-4 stay in roadmap item 1.8.
- **All six bugs were reproduced** by the new tests, which failed for the expected reason on the unfixed code. BRD-B22 (the Requests panel deletes
  saved responses) ended with the single owner; its test failed on the unfixed code before it reached the check of the cache.
- **The limit of the flush** is 2 seconds, and an unanswered request is not repeated, so a board that hangs costs one wait. A board without a
  callback is never asked. Only a board that takes part can be waited for.
- **Changed behavior that follows from the flush:** Reload of a board with a waiting edit asks "save changes?"; a change on disk no longer replaces an
  edit that waits in the board.
- **Decisions made in the owner's place:** a collection whose field has a type that cannot be converted shows an error instead of an empty list (the
  old built-in editor dropped the value); library items that were added and never written move along to a new library folder; a library
  download is limited to 10 MB; "Copy as cURL (cmd)" refuses a request with a control character instead of changing it, except whitespace in valid JSON.
- **Found by the review skill and fixed:** a save removed blank form rows from the open request; a second flush could answer before a slow
  callback had handed over its text; a page closed during the wait of an editor switch; a poll every 5 seconds while no library folder exists.
- **Not checked:** a paste by hand into a real console or Windows Terminal (it writes the user's clipboard); the flush before encryption, a grant change,
  a page move, Duplicate and the quit of a board window (read only); a callback that throws; the public Excalidraw library site.
- **Left open:** roadmap item 1.8 of the review, and the [backlog](../tasks/backlog.md#follow-ups-from-epic-272-bundled-boards) (published boards can use
  `onFlush`; library items that cannot be saved).
