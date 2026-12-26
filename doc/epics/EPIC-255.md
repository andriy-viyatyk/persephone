# EPIC-255: Text document core: drafts, save and encryption that never lose text

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-22

## Overview

The [2026-12-21 code review](../reviews/code-review-2026-12-21.md) found that the text host loses user work in ordinary
cases (roadmap item 1.1, the most valuable epic). Drafts are modelled as "the source pipe with another provider", four async
flows write their result over newer typing, saving never looks at the file, and encryption re-reads the disk instead of
using the document in memory. This epic gives each of these one owner. Findings:
[04-renderer-core.md](../reviews/code-review-2026-12-21/04-renderer-core.md), CORE-B1 to CORE-B8 and CORE-B10 (decision D4),
through the refactorings CORE-1, CORE-2 and CORE-3.

## Goals

- An unsaved edit survives restart, a move to another window and Duplicate for every kind of document: UTF-8, other
  encodings, archive entries, unlocked encrypted files and untitled pages. Drafts written by 5.0.25 and earlier still load.
- An unlocked encrypted document never puts plain text on the disk: not in a draft, a temporary file, an error path or at
  shutdown. A draft that cannot be written is reported.
- Text typed during a save or a reload stays and stays "unsaved". Our own save is not an external change.
- Saving over a file that changed on disk asks first (decision D1).
- A page whose draft or source could not be read can never be saved over the file as an empty document by one key press.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2458](../tasks/US-2458-draft-store/README.md) | One draft store for unsaved work | CORE-B1, B2, B8, B7 (restore), CORE-1 | Done |
| [US-2459](../tasks/US-2459-encryption-as-state/README.md) | Encryption is document state | CORE-B3, B4, CORE-3 | Done |
| [US-2460](../tasks/US-2460-source-sync/README.md) | Save and reload check the document and the file | CORE-B5, B6, B7 (save guard), B10, CORE-2 | Done |

Order: US-2458, US-2459, US-2460. They change the same files, so they are implemented one after the other. All failing
tests are written and run on the unfixed code first.

## Design (binding for the task plans)

### Terms

- **Document snapshot:** `{ content, password }` of the host state, taken synchronously. A document "is still current" when
  both values are equal to the captured ones. There is no counter that a writer can forget to raise.
- **Kinds of document:** *plain* (no password, content is not `ENC-v…`), *locked* (no password, content is `ENC-v…`),
  *unlocked* (password set, content is the plain text). `state.password` is the one fact; the pipe's `decrypt` stage follows
  it and is changed only together with it.

### US-2458: `EditorDraftStore` (`src/renderer/api/editor-draft-store.ts`)

- One store per draft file: `new EditorDraftStore({ id: () => string, name, content: () => { text, password? } | undefined })`.
  `content()` is called when the write starts, so text and password always belong together. `undefined` means "no draft".
- Members: `schedule()` (mark dirty, debounce), `flush()` (write now if dirty, wait for the running write, **reject** if the
  current text could not be written), `read()`, `clear()`, `dispose()` (cancel the timer, wait for the running write, so no
  file appears after the page's cache files were deleted).
- It owns: UTF-8 without detection; one `SerialQueue`; a temporary file in the cache folder with the same `{id}_` prefix,
  written, synced and renamed; dirty state cleared only when the written snapshot is still the newest; encryption when a
  password is present, and **no fallback to plain text**; retry with a delay after a failure; one visible error toast per
  failure streak; memory-only ids (session-only pages), also when the page is marked during a running write.
- File name: `{id}_draft.txt`. The old `{id}.txt` is read only when the new file does not exist, with the *old-draft rules*:
  strict UTF-8 wins; else a BOM; else the source encoding from the descriptor. (Old drafts are UTF-8 text in most cases,
  including non-UTF-8 sources and archive entries, but a rename, Save As or restart made some of them use the source
  encoding. BOM-less UTF-16 must not be taken for UTF-8 with NUL characters.) After reading, the text is written in the new
  form; only when that write succeeded is the old file deleted, even while cache ids are protected during restore. Until
  then it stays.
- `PipePair`, `CacheFileProvider` and the `cache` provider registration go away. `ImageAnnotationStore` keeps only its
  serialization and uses the store with its present file name.
- The cache-file methods, the protection set and the memory-only set move from `api/fs.ts` to
  `src/renderer/api/editor-cache.ts`. No behavior change; `app.fs` never documented them.
- **Restore:** a draft never changes `state.encoding`. A draft that exists but cannot be read is an error (the page becomes
  the existing "restore failed" placeholder with Retry), never "no draft". No draft: load the source, clear `modified`, tell
  the user. Untitled and no draft: an empty, unmodified untitled page.
- **Window state:** `PagesPersistenceModel.saveState` flushes text drafts before it writes `modified: true`.
- **Shutdown, language reload:** every page is asked to save, one failure does not stop the others, the window state is
  written anyway, and the error is then reported to the caller (a language reload is not done after a failure). A running
  draft write longer than about 1 s tells main to keep waiting, with an upper limit. **Move and Duplicate** stop with a
  message when the draft could not be written; the page stays where it is.

### US-2459: encryption as document state

- One private `transition(content, password, …)` in `TextFileEncryptionModel` sets pipe stage, content, password, `encrypted`,
  `encoding` and `modified` in one synchronous step. All operations compute the next content **from memory** and run in the
  document's operation queue; if the document changed while the key was derived, they compute again.
- Lock: encrypts the text in memory; `modified` stays as it was. Unlock: decrypts the text in memory; `modified` stays.
  Encrypt, Change Password, Make Unencrypted: change the document and mark it modified. **Only a save writes the file.**
  Change Password keeps the document unlocked, now with the new password.
- Encrypted documents are UTF-8 text on disk and inside: the transition gives the pipe the encoding `utf-8`
  (`IContentPipe.clone({ encoding })`), because the `decrypt` stage works on UTF-8.
- Save As of an unlocked document keeps the encryption (it wrote plain text before). Make Unencrypted is the way to a plain
  file.
- Untitled documents follow the same rules although they have no pipe.
- Undo right after an unlock must not bring the cipher text back into the unlocked document.

### US-2460: `SourceSync` (`src/renderer/editors/content-host/SourceSync.ts`)

- Owns the last known source state: `baseline` (the document snapshot that equals the file, in memory only) and `stamp`
  (`mtime` + `size`) with the file's own encoding, both persisted in the host descriptor so that a restart with a draft
  still notices a changed file, and so that a file is read correctly after Encrypt changed the document to UTF-8. A stamp
  without `mtime` proves nothing.
- All operations of one document (save, reload, watcher event, encryption change) run in one `SerialQueue`. **No dialog is
  ever open inside the queue.** Results are applied only if the snapshot is still current.
- **Watcher event:** same stamp as known: nothing (this is how our own save stays quiet). Document without edits: reload, if
  it is still without edits after the read. Document with edits: remember that the file changed; the text stays.
  "Edits" means `modified` **and** the snapshot differs from the baseline, so a file that is deleted and created again
  reloads into an unedited tab. A deleted file still marks the tab modified, keeps its draft and asks on close, as today.
- **Reload of an unlocked document** reads the raw text: cipher text that the password opens stays unlocked; other cipher
  text shows as locked; plain text becomes a plain document.
- **Save:** (1) queue: compare the stamp; if it differs, or there is no stamp and a change event was seen, read the file; the
  same text as the baseline or as the document is no conflict. A source that exists but was never read successfully is a
  conflict. (2) outside the queue: resolve the problem. (3) queue: write, take the new stamp and baseline, clear `modified`
  and the draft only if the snapshot is still current.
- **`onProblem`** of `saveFile`: `"ask"` (default; keyboard, menus, close question), `"notify"` (no dialog: a toast that opens
  the question when clicked; returns `false`), `"throw"` (scripts and agents: an error that says what changed and what to
  do; nothing is written).
- **Question (D1):** Overwrite, Reload, Compare, Cancel; the focus starts on Cancel (EPIC-253 rule). One question per
  document at a time; a second save joins it. Reload says that it replaces the edits; in the Text editor Undo brings them
  back. Compare opens the disk version in a new grouped page in compare mode; for an encrypted document that page is unlocked
  with the same password, so its draft is encrypted too. Compare is left out where the document has no page that can be
  grouped.
- **Characters the encoding cannot hold (D4):** the same step asks "Save as UTF-8" or Cancel. Not a new flow.
- **Callers:** keyboard, menus, close question: ask. Script and agent `save()` / `saveFile()`: throw. Browser bookmarks
  autosave: notify, and it must save again after text that arrived during a write. Boards (`host.save()`, Ctrl+S in the
  frame): ask when the page is the active one, else notify. Board variables: reload the file first, apply the one key, save
  with throw.

## Changes to the design during planning

- **US-2458:** an empty *old* draft of a page with a source counts as "no draft": the old writer truncated the file first, so
  a crash left it empty. Hosts without a page (bookmarks, board variables, board settings) write no draft any more: they
  get a new random id on each load, so the draft could never be read back. A moved page's old window stops watching and
  writing (`TextFileModel.handOver`); the rest of CORE-B17 (the model stays in memory) is still open.
- **US-2459:** the session file no longer holds `editorSettings` (Grid column names, filters, selected tags) of a document that
  is locked or unlocked, because they repeat document text. An editor can never write into a locked document. Editors that
  write late (Links, Env Vars, Grid, Log view) register `flushPendingEdits`, called before an encryption change, a save and a
  reload. ASCII cipher text is always decoded as UTF-8: the charset detector reads about 1 in 100 such files as UTF-7.
- **US-2460:** a page restored from a draft without a trusted stamp (a session of an older version, Mneme) compares once at its
  first save and asks when the texts differ; otherwise a change made while the app was closed would be overwritten.
  "Overwrite" covers the file text the user was asked about, not a newer one.

## Decisions

- **D1** (confirmed by the user): ask Overwrite / Reload / Compare, plus Cancel.
- **D4** (review recommendation): ask to save as UTF-8. It is the same step of the same save path, so it is part of US-2460.
- CORE-B9 (slow navigation) and CORE-B17 (the old model after a window move, CORE-8) stay in their roadmap items.
- Saving a user's file still writes in place. A crash during that write is roadmap item 1.2.

## For roadmap item 1.3 (Grid write-back)

Use `document-state.ts` (snapshot rule) and `TextHostEditorModel.flushPendingEdits` instead of new ones. The Grid already
serializes a queued write before a save, a reload and an encryption change. Still open there: a pending write must be
dropped when the host content changed since it was scheduled, and boards that debounce `host.setContent` can still write an
older text over a reload.

## Notes

### 2026-12-22

- Epic created. All claims of the review checked against the code at commit `7a4eb3d2`; all eight bugs are present.
- Tests were written first. On the unfixed code 50 of the 58 planned tests failed, each for the recorded reason (drafts 11
  of 14, encryption 15 of 17, save and reload 24 of 27); the others guard behavior that must stay.
- Plans and the whole diff were reviewed line by line. The review added: a failed write that cut the file off counts as an
  edit, a bookmark added just before its tab closes is saved, and three fixes after the last test run (below).
- UI tests: the full suite (`--with git,mneme`) was stopped by the user's decision after 103 modules: 793 passed, 0 failed,
  5 skipped. `tools/test-runner` and `tools/tools-hub` did not finish.
- **Written after that run and not covered by it:** a moved page's old window can no longer save through a waiting
  "was not saved" toast (`handOver` disposes `SourceSync`); an unlocked document is not turned into a plain one by a file
  that is empty for a moment; the window state waits for one draft write, not until typing stops
  (`EditorDraftStore.flushOnce`); and the new test "unlocked encrypted pages, a file and a ZIP entry, survive Duplicate and
  a move" in `drafts.test.mjs`, which has never run.
- Live smoke test in the running app passed: save, external change on an unedited tab, a refused script save and its way
  out, and a windows-1251 file. Not smoke-tested, because they need a dialog or a restart: the questions, encryption,
  restore, Duplicate and move.
- `build-prod` was not run at the close; it passed the same evening, on commit `163ead7c8`.
- An older version of Persephone does not know `{id}_draft.txt`. Started on the same profile while unsaved drafts exist, it
  shows such pages empty and modified.
- Known limits are in the task documents; follow-ups are in the [backlog](../tasks/backlog.md).
