> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 04 Renderer core

## Summary

**Verdict: Mixed.** The structure is good. The save, draft and restore path for text files is not: it loses user work
in several ordinary cases.

What is good:

- State primitives (`core/state/`), `ListenerList`, `EventChannel`, `DisposableStore`, `SerialQueue`, `PendingRequests`
  and `WriteSessionLifecycle` are small, clear and correct as far as I could trace them.
- The page system split from the 2026-11 round landed well. `PagesModel` is the only writer of the page arrays,
  `PageNavigator` has named steps, tab policy sits in `page-tab-state.ts`, migrations sit in one dated file.
- The open pipeline (parsers, resolvers, recorded actions, `rebuild-pipe.ts`) is easy to follow.
- The startup table and the settings schema work as intended. i18n is clean.

The three biggest problems:

1. **Drafts (autosave cache) reuse the source file's codec and transformers.** `PipePair` clones the source pipe for the
   cache. That is right for encryption only. It corrupts drafts of non-UTF-8 files (B1) and drops drafts of archive
   entries (B2).
2. **Nothing in the text host checks that the document is still the one an async step started with.** Save, reload,
   lock, unlock and navigation all write their result back over newer typing (B3, B5, B9). An external change under
   unsaved edits is overwritten without a word (B6).
3. **The 28-file import cycle can break module initialization.** Today it works only because of the order in which the
   entry point happens to import things (see CORE-4).

## Coverage

- **Read in full:** `editors/content-host/*`, `editor-factory.ts`, `base/content-host-slot.ts`, `TextHostEditorModel.ts`;
  `content/`: `ContentPipe`, `PipePair`, `source-watch`, `source-recovery`, `rebuild-pipe`, `resolvers`, `parsers`,
  `open-handler`, `open-actions/*`, `builtin-schemes`, `link-utils`, all link encoders, all providers except
  `GuideProvider` and `DataUrlProvider`, both transformers, `TransferRun`, `TreeTransfer`, `copy-pipe-content`,
  `FileTreeProvider`; `api/`: `app`, `app-startup`, `app-service-registry`, `core-bootstrap`, `fs`, `file-watcher`,
  `path-watch`, `archive-service`, `settings`, `settings-effects`, `ui-preferences`, `recent`, `menu-folders`, `git`,
  `window`, `window-screen`, `window-recording`, `copy-files`, `internal/*` except `clipboard-image` and
  `PageHistoryControls`, `events/EventChannel`; `api/pages/`: all except `SecondaryViewsModel`, `IPageHost` details,
  `open-url-validation`, `panel-key`; `core/state/` except `model.ts` and `ComponentQueue`; `text-encoding`;
  `src/shared/i18n/` code; `src/renderer.ts`.
- **Partly read:** `EditorModel`, `registry.ts`, `scheme-registry.ts`, `ProxyTreeProvider`, `node-fetch.ts`,
  `library-service.ts`, `menu-bar.ts`, `settings-schema.ts`, `file-path.ts`, `scheduling.ts`, `shared/` utilities.
- **Callers read outside the area to prove a bug:** `main/page-move.ts`, `open-window(s).ts`, `path-watch-service.ts`,
  `json-file-store.ts`, `tree-drop-actions.ts`, `tree-paste-actions.ts`, `PageTabView.ts`.
- **Not opened:** `api/setup/*`, `themes.ts` and the other theme files, `languages.ts` (one part only), `proc.ts`,
  `downloads.ts`, `clipboard-history.ts`, `mneme-*`, `ts-project-*`, `proxy-tunnel.ts`, `creatable-items.ts`,
  `ArchiveTreeProvider`, `MnemeTreeProvider`, `core/traits/*`, `curl-parser`, `csv-utils`, `html-resources`,
  `pipe-resource-server` (first part only), `i18n/monaco-nls.ts`.
- Nothing was run in the app. Where a claim depends on a library (iconv, JSZip, Node streams, `btoa`), I checked that
  library behavior with a small Node script.

## Bugs

### CORE-B1: Unsaved edits to a non-UTF-8 file come back as garbage after a restart, tab move or duplicate
- **Severity:** High   - **Status:** CONFIRMED (codec step reproduced with the installed `iconv-lite`)
- **Where:** `src/renderer/content/PipePair.ts:30-35`, `src/renderer/content/ContentPipe.ts:133-138,177-183,241-244`,
  `src/renderer/editors/content-host/TextFileIOModel.ts:258-273,394`, `src/renderer/editors/editor-factory.ts:124`
- **Trigger -> result:** Open a Windows-1251 (or 1252, or UTF-16) file, type something, do not save, restart Persephone.
  The tab shows `РџСЂРёРІС–С‚` instead of `Привіт`; a UTF-16 file shows random CJK characters. Moving the tab to another
  window and Duplicate do the same.
- **Why it happens:** `host.setPipe(pipe)` clones the cache pipe *before* the first read, so its encoding is
  `undefined`. `readText()` then detects the encoding on the primary pipe only. Drafts are therefore written as UTF-8.
  The descriptor stores the primary pipe's encoding, so after a restart the cache pipe is cloned with `windows-1251` and
  `decodeBuffer(utf8Bytes, "windows-1251")` decodes the UTF-8 draft with the wrong codec.
- **Fix:** Drafts are always UTF-8, on write and on read, independent of the source encoding (CORE-1). The draft must not
  overwrite `state.encoding` either (`TextFileIOModel.ts:270`).

### CORE-B2: Unsaved edits to a file inside an archive are lost on restart, tab move or duplicate
- **Severity:** High   - **Status:** CONFIRMED (JSZip step reproduced)
- **Where:** `src/renderer/content/transformers/ArchiveTransformer.ts:32-52`, `TextFileIOModel.ts:258-276,392-404`,
  `PipePair.ts:30-35`
- **Trigger -> result:** Open `report.zip!data.json` (or an XML part of a `.docx`), edit, restart. The tab is marked
  modified but shows the original text. The next edit overwrites the draft file, so the first edits are gone for good.
- **Why it happens:** the cache pipe clones the `ArchiveTransformer`. Writing: `JSZip.loadAsync` gets the cache file (or
  an empty buffer), throws, and the `catch` falls back to a plain-text cache write. Reading: `ArchiveTransformer.read()`
  ignores its input and reads the entry from the archive on disk. The draft is never read. If the entry is also
  unlocked with a password, the fallback is skipped and the draft is not even written (the error is swallowed).
- **Fix:** Draft storage must not contain the archive stage (CORE-1). `doc/architecture/content-pipeline.md:416`
  describes the wrong behavior as intended and needs the same change.

### CORE-B3: Locking or unlocking an encrypted file throws away unsaved edits
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `src/renderer/editors/content-host/TextFileEncryptionModel.ts:64-98` (lock), `:104-150` (unlock),
  `src/renderer/ui/tabs/PageTabView.ts:777-781`
- **Trigger -> result, lock:** Unlock a file, edit it, click the open-lock icon on the tab before saving. The edits are
  replaced by the encrypted text from disk, with no question. The draft is overwritten too.
- **Trigger -> result, unlock:** Unlock a file, edit, do not save, restart. The tab holds the encrypted draft. Enter the
  password: the *disk* version appears, still marked modified. The next key press overwrites the draft.
- **Why it happens:** both operations clone the primary pipe and call `candidate.readText()`, which reads the source
  file. Neither looks at `state.content` or `state.modified`.
- **Fix:** Work from the document in memory. Lock: if modified, save first (or ask); otherwise encrypt `state.content`.
  Unlock: decrypt `state.content`, then attach the `DecryptTransformer` to the pipe. See CORE-3.

### CORE-B4: "Change Password" encrypts the file twice; the new password then does not open it
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `TextFileEncryptionModel.ts:28-58` (line 41), `src/renderer/editors/shared/editor-menu-items.ts:104-110`
- **Trigger -> result:** Unlock a file, right-click the tab, Change Password, enter a new one. Close and reopen the file.
  The new password is rejected. The *old* password opens it and shows another `ENC-v001:` block. From there every lock
  action answers "already encrypted". (The only way out is Make Unencrypted, reopen, then the new password.)
- **Why it happens:** `encrypt()` assumes "no DecryptTransformer" (its comment says so), but an unlocked file's pipe has
  one. `pipe.writeText(encryptedContent)` encrypts the new cipher text again with the old password. The pipe also keeps
  the old transformer, so later saves repeat it. This affects `.env.json` secret files too.
- **Fix:** Changing a password is: replace the `DecryptTransformer` with one for the new password, then write the plain
  content through the pipe. `encrypt()` must remove an existing `decrypt` stage first.

### CORE-B5: Save and reload write their result over text typed in the meantime
- **Severity:** High
  - **Status:** CONFIRMED (the risky time is a few ms for a plain local file, about 0.1 s for an encrypted file, and
  seconds for a large archive or a slow board or Mneme source)
- **Where:** `TextFileIOModel.ts:125-173` (save), `:340-376` (external change)
- **Trigger -> result, save:** Press Ctrl+S on a file from a slow source and keep typing. When the write ends, the code
  sets `modified = false` although the new text was never written. Closing the tab asks nothing and loses it. The
  watcher then fires (every own save triggers it), sees `modified === false`, and replaces the typed text with the disk
  version.
- **Trigger -> result, reload:** `onFileChanged` reads `modified` before two awaits and assigns `s.content` after them
  without looking again. Text typed during the read is replaced.
- **Why it happens:** `state` is updated after an await with no check that the content is still the captured `text`.
- **Fix:** Keep a content version. After the write, clear `modified` and delete the draft only if the version is
  unchanged. Before applying a reload, check version and `modified` again. Skip the reload when the disk bytes are the
  ones this host just wrote. See CORE-2.

### CORE-B6: Saving silently overwrites changes another program made to the same file
- **Severity:** High   - **Status:** CONFIRMED
- **Where:** `TextFileIOModel.ts:127-135,355-381`
- **Trigger -> result:** A tab has unsaved edits. An agent, `git checkout` or another editor changes the file. The tab
  shows no sign of it. Ctrl+S replaces the other program's work, with no question. Same after a restart with a draft.
- **Second case:** a file that is deleted and created again more than 300 ms apart (a slow branch switch, a generator).
  The delete event sets `modified = true` on an unedited tab; the create event then skips the reload because of
  `modified`. The tab keeps the old text, looks edited, and a save restores the old version.
- **Why it happens:** `onFileChanged` returns for a modified document and records nothing. `saveFile` never compares the
  file with the version it loaded. `IProviderStat` already has `mtime` and `size`.
- **Fix:** Remember the source stamp at load and save. On save, a different stamp opens a dialog: Overwrite / Reload /
  Compare / Cancel. Track "deleted on disk" apart from "edited by the user".

### CORE-B7: A modified tab whose draft is missing opens empty, and saving it empties the file
- **Severity:** Medium (needs a crash or a failed draft write, but the result destroys the file)
  - **Status:** CONFIRMED
- **Where:** `TextFileIOModel.ts:258-289,414-418`, `src/renderer/api/pages/PagesPersistenceModel.ts:72`
- **Trigger -> result:** The app is killed about 0.5 to 1 s after the first edit of a saved file (power loss, forced
  restart, crash). On the next start the tab is empty and marked modified. Ctrl+S writes the empty text to the real file.
- **Why it happens:** the window state (with `modified: true`) is written 500 ms after an edit, the draft after 1000 ms.
  A save deletes the draft first and the state follows up to 500 ms later, so the gap opens again after each save. On
  restore, the `modified && cachePipe` branch does nothing when the draft does not exist. The comment "fall through to
  normal restore" is not true: the source is read only in the `else if`.
- **Fix:** No draft and a source exists: read the source, clear `modified`, and tell the user. Also write the draft
  before the window state says `modified`.

### CORE-B8: A failed draft write counts as success, and a running one is not awaited
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `TextFileIOModel.ts:334-338,384-418`, `src/renderer/content/providers/CacheFileProvider.ts:44-47`,
  `src/renderer/api/internal/save-window-state.ts:13-14`
- **Trigger -> result:**
  - The disk is full or a scanner locks the cache file: `modificationSaved` was already set to `true`, so quitting does
    not try again. For an unlocked encrypted file the error is swallowed. For a plain file the fallback throws before
    `isSavingModifications = false`, so autosave of this tab stays blocked until the app restarts.
  - Quit or move a tab while a draft is being written: `saveState()` returns at once, because `modificationSaved` is
    `true`. The window can close in the middle of a non-atomic write, or the target window can read half a file.
  - `saveState()` during a running write starts a second write to the same path at the same time.
  - One tab's failure rejects the `Promise.all` at shutdown, so the final window-state save is skipped.
- **Fix:** One serial queue per draft, write to a temporary file and rename, mark clean only after success, `flush()`
  waits for the running write, `finally` for flags, `Promise.allSettled` at shutdown. `ImageAnnotationStore.ts` already
  has the right shape. See CORE-1.

### CORE-B9: Slow navigation in a page can replace the wrong editor and drop its edits
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/pages/PageNavigator.ts:189-257`
- **Trigger -> result:** Click a slow file (remote, big, inside an archive) in the Explorer, then a small local one. The
  small file opens; seconds later the page jumps to the first file. Anything typed in between is disposed with its draft
  and without a "save changes?" question, because the question was asked before the wait. Typing into the *old* document
  while the new one loads is lost the same way.
- **Why it happens:** `confirmLeaveCurrentEditor` runs, then `buildEditor` awaits a full read, then `setMainEditor`
  replaces whatever is main at that moment. There is no navigation token.
- **Fix:** A per-page navigation counter: a newer navigation cancels the older one (dispose its editor and pipe). After
  `buildEditor`, ask again if the current main editor became modified.

### CORE-B10: Characters the file's encoding cannot hold are saved as `?`
- **Severity:** Medium   - **Status:** CONFIRMED (reproduced with `iconv-lite`)
- **Where:** `src/renderer/core/utils/text-encoding.ts:160-167`, `ContentPipe.ts:177-183`
- **Trigger -> result:** Open a Windows-1252 file, type `→`, an emoji or Cyrillic text, save. The file holds `?`. After
  the watcher reload the editor shows `?` too.
- **Why it happens:** `iconv.encode` replaces unknown characters and does not throw, so the diagnostic never runs.
- **Fix:** After encoding with a legacy codec, decode and compare. On a difference, offer "Save as UTF-8" or cancel.

### CORE-B11: HTTP redirects send `Authorization` and `Cookie` to other sites
- **Severity:** High (credential leak)   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/node-fetch.ts:232-269`
- **Trigger -> result:** A script's `app.fetch`, a board's `fetch`, or a pasted cURL link carries `Authorization` or
  `Cookie`. The server redirects to another host (common for downloads from storage or CDN hosts). The credentials go to
  that host, also when the redirect goes from `https` to `http`.
- **Why it happens:** `redirectHeaders = { ...headers }`. `isCrossOrigin` is computed but used only for
  `Sec-Fetch-Site`. Browsers, `fetch` and curl drop these headers across origins.
- **Fix:** When the origin changes, delete `authorization`, `cookie` and `proxy-authorization`, ignoring case. Also use
  `new URL(location, url)` always: `location.startsWith("http")` breaks for a relative target such as `httpdocs/x`.

### CORE-B12: A compressed response that is cut off never finishes
- **Severity:** Medium   - **Status:** CONFIRMED (stream behavior reproduced on a loopback server)
- **Where:** `src/renderer/api/node-fetch.ts:284-303,327-345`
- **Trigger -> result:** The server or network drops a gzip, br, deflate or zstd response in the middle. The reader waits
  forever: a script's `await res.text()` never returns, and an HTTP page stays "Receiving data".
- **Why it happens:** `res.pipe(gunzip)` does not forward the end of a destroyed source. The code listens for errors only
  on the decompressor, which emits nothing.
- **Fix:** Use `stream.pipeline`, or listen for `aborted`/`error`/`close` on `res` and destroy the decompressor.

### CORE-B13: Git Tree, Mneme, board and toolset links fail for paths outside Latin-1
- **Severity:** Medium   - **Status:** CONFIRMED (`btoa` throws `InvalidCharacterError`)
- **Where:** `src/renderer/content/git-tree-link.ts:19`, `mneme-folder-link.ts`, `persephone-toolset-link.ts:19`,
  `persephone-board-link.ts`
- **Trigger -> result:** A repository, wiki, board or toolset lies under a folder with a Cyrillic, Greek or CJK name (a
  Windows user name is enough for boards). Opening it does nothing or reports an error.
- **Why it happens:** `btoa(JSON.stringify(...))` accepts only code points up to 255. `folder-editor-link.ts` and
  `tree-provider-link.ts` were fixed to encode UTF-8 first; these four copies were not.
- **Fix:** One shared codec (CORE-6). It must still read the old payload form, which lives in saved sessions.

### CORE-B14: A settings file with a syntax error is replaced by defaults at the next settings change
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/settings.ts:154-158,200-233`, `src/renderer/core/utils/parse-utils.ts:63-73`
- **Trigger -> result:** The file header invites people and agents to edit `appSettings.json`. One typo while Persephone
  is closed: it starts with all defaults and says nothing. The next toggle in Settings writes the defaults over the file,
  and every setting is lost. With the app running, a typo is ignored and the next change overwrites the user's edit.
- **Why it happens:** `parseJSON5` returns `undefined`, `loadSettings` skips it, and `saveSettings` writes the whole
  state. The write is also not atomic (`fs.ts:69-76`), so a crash during a write produces such a file.
- **Fix:** On a parse error show the error and its line, keep a copy as `appSettings.invalid.json`, and do not save over
  the file until it parses or the user agrees.

### CORE-B15: The open-tabs file is not written atomically, and an unreadable one is overwritten
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/pages/PagesPersistenceModel.ts:64-82,276-282`, `src/renderer/api/fs.ts:69-76,140-144`
- **Trigger -> result:** The process dies while `openFiles{n}.json` is being written (it is rewritten on almost every
  change). On the next start all tabs of the window are gone. The first change then writes an empty list over the damaged
  file. Drafts of unsaved work stay in the cache folder, but nothing in the app can find them.
- **Why it happens:** truncate and write in place; `parseObject` returns `undefined`; `restored = true` follows anyway.
  Main's `JsonFileStore` already writes to a temporary file and renames.
- **Fix:** Atomic write for `saveDataFile`; keep one previous copy; keep an unreadable file aside (CORE-5).

### CORE-B16: Closing to the tray while tabs are still restoring leaves them loading forever
- **Severity:** Medium   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/internal/RendererEventsService.ts:149-150,178-186`,
  `src/renderer/api/pages/StartupPageRestore.ts:58-61,154-162`, `PageRestore.ts:67-71`, `api/app-startup.ts:366-372`,
  `src/main/open-windows.ts:326-335`
- **Trigger -> result:** Start Persephone and close the last window before the tabs are restored (a short
  time, longer with many tabs or boards). The default setting only hides the window. Show it again
  from the tray: tabs spin forever, with no Retry.
  Files opened from Windows Explorer and tab moves into this window also do nothing until the app restarts. No tab data
  is lost: the descriptors are kept.
- **Why it happens:** `eBeforeQuit` calls `startupRestore.close()`, which is final: it invalidates every placeholder and
  makes `whenRestored()` return `false`, so `releaseStartupEvents()` never runs. `PageRestore.cancel()` leaves the state
  at `"loading"`. But the renderer lives on when main hides the window. A failed language reload has the same effect.
- **Fix:** Do not close the restore gate before the window is really going away. Main knows whether it will hide or
  destroy; let the renderer cancel only in the destroy case, or reopen the gate when the window is shown.

### CORE-B17: After a tab moves to another window, its old model stays alive and can overwrite the draft
- **Severity:** Medium   - **Status:** CONFIRMED (leak); the overwrite needs the extra steps below
- **Where:** `src/renderer/api/pages/PagesLifecycleModel.ts:552-567`, `TextFileIOModel.ts:340-381`
- **Trigger -> result:** Each move leaves the page, its editors, the file watcher and the text in the source window's
  memory. Overwrite case: move an unmodified tab, edit it in the new window, then the file is deleted on disk. The old
  model in the first window marks itself modified and writes its old text to the draft file, which has the same id. After
  a restart the new edits are gone.
- **Why it happens:** the source page is not disposed, because `dispose()` deletes the cache files that the target needs.
- **Fix:** Dispose it with its cache ids protected. `fs.protectCacheIds` / `releaseCacheIds` exist for exactly this.

### CORE-B18: Cut and paste of an item onto itself through two trees deletes it
- **Severity:** Medium (needs the user to choose Overwrite)   - **Status:** CONFIRMED
- **Where:** `src/renderer/content/tree-providers/TransferRun.ts:99-124,213-263,308-314`,
  `src/renderer/components/tree-provider/tree-paste-actions.ts` (`sameTree` test)
- **Trigger -> result:** Two trees show the same board storage with different roots (`/` and `/docs`). Cut
  `/docs/a.txt` in the first, paste into `/docs` in the second. The conflict dialog appears; Overwrite copies the file
  onto itself, and the move then deletes the source, which is the same file.
- **Why it happens:** `sourceIdentity` includes the root path, so paste treats it as two trees. `TransferRun` has
  `backingStoreKey` for "same storage" but uses it only for "folder into itself".
- **Fix:** In `planItem`: same `backingStoreKey` and destination path equal to the source path means skip.

### CORE-B19: A pending settings or side-menu change is lost when the file reloads first
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/settings.ts:133-137,179-181,200-201`, `src/renderer/api/menu-folders.ts:46-79`
- **Trigger -> result:** Settings: two windows change *different* keys within about 0.6 s; the later writer saves its old
  value of the other key, or a reload drops its pending change. Menu folders need only one window: reorder two folders
  about 0.4 s apart; the reload caused by the first save arrives before the second save and undoes the second move.
- **Why it happens:** every save writes the whole snapshot and every reload replaces the whole state. `menu-folders.ts`
  also has no echo guard.
- **Fix:** CORE-5 (keep pending keys, merge on save). For menu folders, use `createEchoGuard` now.

### CORE-B20: `app.fs.delete()` and `mkdir()` hide failures; a "moved" file can stay behind
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/fs.ts:87-108,232-239,302-309`, `src/renderer/api/copy-files.ts:95-107`
- **Trigger -> result:** Move a file to another drive while a program holds it open. The copy works, the delete fails, and
  the paste reports success with two copies left. A script's `await app.fs.delete(path)` also resolves for a locked file.
- **Why it happens:** `_unlinkFile` and `_ensureDir` return `false`, and the public methods ignore it. `types/fs.d.ts:162`
  promises a no-op only for a *missing* file.
- **Fix:** Throw from the public methods. `deleteCacheFile` already does.

### CORE-B21: Changing the script library folder twice quickly can leave the old folder active
- **Severity:** Low   - **Status:** CONFIRMED
- **Where:** `src/renderer/api/library-service.ts:49-54,97-108,202-228`
- **Trigger -> result:** The first folder is slow (network), the second is fast. The first scan ends last, shows its
  scripts and replaces `this.watcher`, so the second watcher can no longer be stopped.
- **Fix:** Check that `libraryPath` is still the current setting after each await.

## Refactorings

### CORE-1: One `DraftStore` for unsaved work, instead of a cloned pipe
- **Priority:** P1   - **Effort:** M
- **Where:** `content/PipePair.ts`, `content/providers/CacheFileProvider.ts`, `TextFileIOModel.ts:334-418`,
  `editors/image/ImageAnnotationStore.ts`, cache methods in `api/fs.ts:444-534`
- **Problem:** A draft is an internal file with its own rules, but it is modelled as "the source pipe with another
  provider". Encoding, archive stage and error handling of the *source* leak in (B1, B2, B8). The write state is two
  booleans plus a debounce gate, and a second, better implementation exists for image annotations.
- **Refactor:** `api/editor-draft-store.ts`, class `EditorDraftStore(id, name?)`: `write(text, cipher?)`, `read(cipher?)`,
  `flush()`, `clear()`, `exists()`. It owns UTF-8, the `SerialQueue`, temporary file plus rename, the dirty flag, and
  the rule "encrypt when the document is unlocked; never fall back to plain text". The cipher is the primary pipe's
  `decrypt` transformer, nothing else. `ImageAnnotationStore` keeps only its serialization. Delete `PipePair`,
  `CacheFileProvider` and the `"cache"` provider registration. Move the cache methods and the protection set out of
  `fs.ts` at the same time (this is the open part of the 2026-11 finding CORE-15).
- **Payoff:** B1, B2, B8 and half of B7 go away and cannot come back. "Where is unsaved text stored?" has one answer.
- **Risk / contracts:** Drafts written by older versions must still load. Use a new file name (for example
  `{id}_draft.txt`) and read the old `{id}.txt` once with the old rules. Keep the `{id}_` prefix: duplicate and cleanup
  depend on it. `io` scripts can name the `cache` provider in theory; check the guides before removing it.

### CORE-2: A document version and a source stamp in the text host
- **Priority:** P1   - **Effort:** M
- **Where:** `TextFileIOModel.ts` (save, `onFileChanged`, restore), `TextFileModel.ts:195-203`
- **Problem:** Four async flows write `content`, `modified`, `deleted` and `encoding` with no shared rule for "is my
  result still valid?". Conflict detection does not exist.
- **Refactor:** A collaborator `SourceSync` in `content-host/` owns: the content version (raised by every content
  change), the last known source stamp (`mtime`, `size`), and three operations: `save()`, `reload()`,
  `checkBeforeSave()`. Results are applied through one `applyIfCurrent(version, change)`. `TextFileIOModel` keeps pipe
  setup, rename and restore. The conflict dialog sits in `api/dialogs/`. Compare can reuse the existing compare mode.
- **Payoff:** Removes the bug class of B5 and B6. Every editor on the text host gets it (grid, Markdown, boards, ...).
- **Risk / contracts:** Providers without `stat` (Mneme) have no stamp: fall back to "changed event seen since load".
  The echo of an own save must not count as an external change.

### CORE-3: Encryption as document state, not as pipe re-reads
- **Priority:** P1   - **Effort:** S
- **Where:** `TextFileEncryptionModel.ts` (all), `DecryptTransformer.ts`
- **Problem:** Five operations each mix "read the disk", "swap the pipe", "change content" and "mark modified" in a
  different order, with an extra branch for "no pipe". `encrypted`, `password` and the transformer can disagree.
- **Refactor:** Name the states: plain, locked, unlocked(cipher). One private `transition(next, content)` sets pipe stage,
  content and flags together. Lock, unlock, change password and remove encryption compute the next content from memory
  and call it. Only an explicit save writes the file. Update `assets/guides/encryption.md`, which already says that.
- **Payoff:** B3 and B4 go away. The dialog mode becomes a lookup on the state.
- **Risk / contracts:** `BrowserBookmarks.ts:55` and `BoardEnvStore.ts:140` call `decrypt()` and rely on later saves
  encrypting again. The script facade members stay.

### CORE-4: End the 28-file import cycle with four small cuts
- **Priority:** P2   - **Effort:** S
- **Where:** `TextFileActionsModel.ts:4`, `api/boards/board-link-handler-registry.ts:44`, `api/window.ts:5-6`,
  `api/menu-bar.ts:4`, `api/window-recording.ts:2`, `api/window-screen.ts:11`
- **Real cause:** `api/pages.ts` creates the `PagesModel` singleton, the top of the layer. Low-level modules import it for
  one call each: the text host (`showPage` before the save prompt), window recording, window screen, and the capability
  client. `window.ts` pulls in screen and recording, so everything that needs `appWindow` reaches `pages`. The icon
  resolver reaches it through `custom-editor-registry -> board-link-handler-registry -> CapabilitiesClient`.
- **Can it break initialization? Yes.** `pages.ts` runs `new PagesModel()` at load, and `MonacoEditor` needs its base
  class at load. I simulated the evaluation order from the static imports. Starting from `renderer.ts` and `index.ts`
  there is no violation today. If the cycle is entered first at `TextHostEditorModel`, `PagesModel`, `PageModel`,
  `PagesLifecycleModel`, `PagesPersistenceModel`, `standalone-pages`, `board-page-router`, `StartupPageRestore`,
  `menu-bar` or `window-screen`, a class is used before it exists. 25 modules outside the cycle would trigger that if
  they were loaded first, for example `GridEditor`, `MarkdownEditor` and `PagesView`. So one reordered import can stop
  the app from starting. `window-recording.ts:55-56` already carries a comment that works around it.
- **Refactor (smallest change; the simulation gives 28 -> 23 -> 8 -> 2 -> 0):**
  1. The text host asks its page: give `IPageHost` an optional `show()`, set by `PagesModel.attachPage` next to `onClose`.
     Fold the two methods of `TextFileActionsModel` into `TextFileModel` and delete the file.
  2. Export the `CapabilityIndexMirror` instance from `capabilities/capability-index.ts`. The link-handler registry asks
     the index, not the client.
  3. `window.ts` does not construct `WindowScreen`. The startup table attaches it (`appWindow.screen` stays the public
     name).
  4. `new MenuBarModel(() => this.isEphemeral)` instead of importing `appWindow`.
- **Payoff:** Load order stops mattering for this group. Add the cycle check to `npm run lint` so it stays at zero.
- **Risk / contracts:** `app.window.screen` must exist before scripts and the AI-vision registration
  (`scripting/ai-vision/namespaces/index.ts:61`). No `await import()` to hide an edge (guardrail 5).

### CORE-5: One durable store for renderer data files
- **Priority:** P2   - **Effort:** M
- **Where:** `settings.ts:122-240`, `PagesPersistenceModel.ts:50-82`, `menu-folders.ts:36-79`, `recent.ts`,
  `custom-theme-storage.ts:98-103`, `languages.ts:64-67`, `fs.ts:69-76,435-436`; model: `src/main/json-file-store.ts`
- **Problem:** Each file has its own load, watch, debounce and write. Only two write atomically, with two copies of the
  same helper. None keeps a damaged file. Two overwrite newer data on reload.
- **Refactor:** Step 1 (S): `fs.writeAtomic()` with a unique temporary name; `saveDataFile` uses it; delete the two
  private copies. Step 2 (M): a small `WatchedDataFile<T>` owning parse, "invalid: keep aside and report", echo guard,
  debounce and `merge(disk, pending)`. Settings pass a per-key merge. Menu folders and settings use it; the session file
  uses only the durable part, because no other process edits it.
- **Payoff:** B14, B15 and B19 go away in one place. A new data file does not copy five rules again.
- **Risk / contracts:** Keep comment insertion and `emitChanges` semantics in `settings.ts`. Rename over an open file can
  fail on Windows for a moment; retry a few times.

### CORE-6: One codec for `scheme://base64(JSON)` links
- **Priority:** P2   - **Effort:** S
- **Where:** `content/git-tree-link.ts`, `mneme-folder-link.ts`, `persephone-toolset-link.ts`, `persephone-board-link.ts`,
  `folder-editor-link.ts:23-48`, `tree-providers/tree-provider-link.ts`
- **Problem:** Six copies of the same encode/decode. Two were fixed for Unicode, with two different formats; four were not.
- **Refactor:** `content/link-payload.ts`: `encodeLinkPayload(prefix, value)`, `decodeLinkPayload(prefix, raw, guard)`.
  Always write the `v1.` UTF-8 form; read `v1.`, the unmarked UTF-8 form and the old Latin-1 form. Each scheme keeps a
  typed two-line wrapper. Move `openToolset()` out of the link file: it runs the app, it is not a codec.
- **Payoff:** B13 goes away. A new scheme cannot repeat it.
- **Risk / contracts:** Links are stored in sessions, link files and Mneme pages. The readers must keep the old forms.

### CORE-7: Split `node-fetch.ts` by job
- **Priority:** P2   - **Effort:** S
- **Where:** `src/renderer/api/node-fetch.ts:143-439` (`doFetch`, 297 lines, five nested levels)
- **Problem:** Redirect policy, proxy and pinning, decompression, stream bridge, abort and upload share one closure.
  Two bugs hid in it (B11, B12).
- **Refactor:** `redirectRequest(from, response, headers)`: pure, owns method, header and origin rules.
  `openBodyStream(res, signal)`: decompression and the web-stream bridge on `pipeline`. `doFetch` keeps the request.
- **Payoff:** The security rule is readable on its own. **Risk:** board network checks must still run on every hop.

### CORE-8: Move window transfer and duplicate out of `PagesLifecycleModel`
- **Priority:** P3   - **Effort:** S
- **Where:** `PagesLifecycleModel.ts:488-622`
- **Problem:** Move-in, move-out and duplicate share one hard topic, "who owns the editor ids and cache files now", but
  sit between file opening and closing (633 lines). The rule is spread over comments.
- **Refactor:** `PageTransfer` next to `PageRecovery`: `giveUp()`, `accept()`, `duplicate()`, and the protected dispose of
  B17. The file shrinks by about 130 lines.
- **Payoff:** The handover rule has one owner. **Risk:** board owner ids returned to `main/page-move.ts` stay the same.

### CORE-9: Merge the tiniest files in `content/`
- **Priority:** P3   - **Effort:** S
- **Where:** `providers/provider-client.ts` (27 lines), `provider-operation-error.ts` (9), `proxy-provider-errors.ts` (16),
  `provider-write-chunk.ts` (9); `open-actions/folder-page.ts` (11), `notice.ts` (9); `link-handoff.ts` (11);
  `board-provider-factory.ts` (10, a wrapper around `new ProxyProvider`)
- **Problem:** Understanding one provider call takes five files. The split came from extraction rounds, not from reuse.
- **Refactor:** One `provider-client.ts` with the error classes and the chunk check. `folder-page` and `notice` go into
  `dispatch.ts`. `handoff` goes into `scheme-registry.ts`. `createBoardProvider` is replaced by the constructor call, if
  no import zone needs it.
- **Payoff:** Fewer hops for a new reader. No behavior change. **Risk:** check the import zones in `eslint.config.mjs`.

### CORE-10: Group the flat `api/` root
- **Priority:** P3   - **Effort:** S (mechanical, but touches many imports)
- **Where:** `src/renderer/api/` (79 files directly in the folder)
- **Problem:** Unrelated services sit side by side: five theme files, four Mneme files, seven site-extension files, five
  settings files, five window files. A fresh agent cannot see which files belong together.
- **Refactor:** Subfolders `window/`, `theme/`, `mneme/`, `settings/`, `site-extensions/`. Keep `fs.ts`, `app.ts`,
  `pages.ts`, `ui.ts` in place. Do it in one commit, with no other change.
- **Payoff:** The folder shows the subsystems. **Risk:** merge conflicts with open work; update `key-files.md`.

## Small items

- `TextFileIOModel.ts:138-151`: Save As of an *unlocked* encrypted file writes plain text without a warning. The comment
  shows it is deliberate, but the user is not told. Ask, or keep the encryption.
- `TextFileIOModel.ts:192-197`: a case-only rename (`readme.md` to `README.md`) is refused on Windows as "already exists".
- `TextFileIOModel.ts:406`: a `console.log` runs on every autosave of an untitled page.
- `TextFileIOModel.ts:60`: the legacy branch splits at the first `!`; use `isArchivePath` / `parseArchivePath`, or a file
  in a folder named `foo!` is treated as an archive.
- `TextFileEncryptionModel.ts:44-46`: after `encrypt()` wrote the file, the tab is still marked modified.
- Closing a window for good removes its state file but not its pages' cache files (script panels); nothing cleans them.
- `ArchiveTransformer.write` bypasses the per-archive queue of `archiveService`. Two entries of one ZIP saved at the same
  time can lose one, and ZIP files are written in place.
- `HttpProvider.toDescriptor` stores request headers, including cookies and tokens from a pasted cURL command, in the
  session file in plain text. Decide whether secret headers should survive a restart.
- `api/git.ts`: twenty methods repeat the same "enabled / root / catch" guard; one helper covers them. `commit()`, `stage()`
  and `switchTo()` answer `{ ok: true }` when Git is off, so the caller believes the commit happened. Return a refusal.
- `settings.ts:33-34`: the file header text is broken ("the agent can call / Start with a bare call").
- `PageModel.ts:173`: a comment line of question marks (broken encoding). `:62-63` says popover sizes are fractions; they are
  pixels. `EditorModel.ts:236-238,322-338`: doc comments of removed members sit above unrelated members.
- `RendererEventsService.ts:18-22`: "Will be updated in to delegate to app.pages" is out of date.
- `pages-architecture.md:68` names the removed event `eMovePageIn`; `persistence.ts` says `openFiles.txt`, the file is
  `openFiles{windowIndex}.json`.
- `core/state/events.ts:36-65` still holds app broadcasts (keyboard, browser URL, sidebar) next to the primitive.
- Dead: `core/utils/debounce.ts`, `api/events/index.ts` (no importers), `listRegisteredSchemes`,
  `WikiReindexResult`. `core/utils/format-bytes.ts` is a one-line re-export with four importers.
- `PagesLayoutModel.enterCompareMode` / `exitCompareMode` resolve the pair by hand; `PagesQueryModel.isInCompareMode` has
  the same code. One `pairOf(pageId)` would do.
- `cycles.txt` also lists `ContentPipe.ts <-> registry.ts`. It is harmless today (used only inside functions). Passing the
  provider factory into `clone()` removes it.
