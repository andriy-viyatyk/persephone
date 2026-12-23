# 12 Native Rust crates (Mneme, snip-tool, launcher)

## Summary

**Verdict: Mixed.** First review of this code, so there is no comparison with an earlier round.

What is good:

- Mneme has clear layers (`store` → `index` → `indexer` → `mcp`), small files and useful comments. The MCP adapter
  (`mcp/server.rs`) is thin. SQLite is used well: WAL, one writer, a read-only pool, versioned index paths instead of
  migrations, FTS queries that cannot fail on punctuation, no UTF-8 slicing that can panic.
- A browser page cannot reach the server: a request with an `Origin` is refused, and `Host` must be loopback.
- The model download checks SHA-256, resumes, and puts the file in place with a rename.
- `clipboard_watch.rs` and `SidecarProcess` are careful: bounded retries, a stale-child guard, one pending start.
  Clipboard, dialog and SSO code release their Windows resources. The snip runs as a short process, so nothing leaks
  into Persephone.
- The launcher falls back to starting `persephone.exe` on any pipe error, so a busy or foreign pipe loses no file.

The three biggest problems:

1. **The files are not protected as "the source of truth".** Two parallel edits of one document lose one of them
   (NAT-B1), non-UTF-8 documents are damaged by edit, save and copy (NAT-B2), `delete` with only a root name deletes the
   user's folder (NAT-B3), and no write is atomic (NAT-B5).
2. **One bad root stops the whole service** (NAT-B4), and a failed "add root" can create that state (NAT-B6). The page
   that could repair it needs the running service.
3. **The indexing job has no single owner.** The watcher thread, a blocking path and a coalesced path share one lock and
   one flag. Result: lost changes, old filters, late change notices, and file operations that wait for hours of
   embedding (NAT-B8 to NAT-B12).

Recording was part of the review scope, but the snip tool only takes still pictures; it has no recording code.

## Coverage

- **Read in full:** all of `mneme/src/`, `mneme/Cargo.toml`, README, agent guide and example config; all of
  `snip-tool/src/` and `launcher/src/`, both manifests and build scripts; `mneme-service.ts`, `sidecar-process.ts`,
  `snip-service.ts`, `clip-service-windows.ts`, `native-dialog-tracker.ts`, `windows-sso.ts`, `pipe-server.ts`,
  `launch-operand.ts`, `launcher-path.ts`; `src/renderer/api/mneme/`; `MnemeProvider.ts`, `MnemeTreeProvider.ts`,
  `mnemeLinkTraits.ts`, `mneme-link.ts`, `mneme-folder-link.ts`; `MnemeConfigEditorModel.ts`, `MnemeRootEditorModel.ts`,
  `ModelPanel.ts`, `results-to-markdown.ts`; `SourceSync.ts` (for its use with Mneme); `scripts/dev-mneme-model.mjs`.
- **Read in part:** `mneme/tests/` (test names of all files; bodies of `concurrency.rs` and parts of `model.rs`,
  `index.rs`, `document_store.rs`), `clipboard-service.ts` (first 420 lines), `RootsPanel.ts`, `tree-drop-actions.ts`,
  `delete-actions.ts`, `publish.yml`, `electron-builder.yml`, `mneme.test.mjs`.
- **Dependencies checked in the local cargo registry**, where a finding depends on them: `rmcp` 1.7, `notify` 8.2,
  `notify-debouncer-full` 0.5, `ureq` 3.3, `sqlite-vec` 0.1.9, `libsqlite3-sys` 0.35; and the MCP SDK in `node_modules`.
- **Not opened:** `MnemeRootEditorView.ts`, `MnemeConfigView.ts`, `MnemeTreeSecondaryView.ts`, the scripting facades for
  Mneme, the Tor service, `clip-service-linux.ts`, `scripts/vmp-sign.mjs`.
- Nothing was run. "CONFIRMED" means that the full path was traced in source.

## Fixes of the first round

No earlier review covered these crates.

## Bugs

### NAT-B1: Two parallel edits of one Mneme document lose one of them

- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/mcp/mod.rs:242-254`, `mneme/src/store/mod.rs:106-112`
- **Trigger -> result:** An agent sends two `edit` calls for the same file in one turn (agents do this often), or two
  clients edit it at the same time. Both answer "ok", but the file holds only one of the edits.
- **Why it happens:** `edit` reads the file, replaces text in memory and writes the whole file. The only lock is
  `st.store.read()`, a shared lock, so both calls hold it together: A reads, B reads, A writes, B writes the text
  without A's change. A reader that arrives while `fs::write` has truncated the file sees an empty document.
- **Fix:** One lock per file (or one mutation lock per root) in `DocumentStore`, held from read to rename. Use the same
  lock for write, upload, rename and delete. See NAT-1.

### NAT-B2: Documents that are not UTF-8 are damaged by edit, by saving in Persephone and by copying between roots

- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/mod.rs:108-110,271-273`; `mneme/src/mcp/mod.rs:948-963,1095-1102`;
  `src/renderer/content/providers/MnemeProvider.ts:34-46`;
  `src/renderer/content/tree-providers/mnemeLinkTraits.ts:30-38`
- **Trigger -> result:** A `.md`, `.txt` or `.csv` file in Windows-1251, Windows-1252 or UTF-16. (a) An agent greps it
  and edits one ASCII word: every non-ASCII character in the file becomes `�` on disk. (b) The user opens it from the
  Mneme tree, changes a word and saves: same damage. (c) Dragging it to another root writes a damaged copy and reports
  success.
- **Why it happens:** `edit` uses `read_lossy` and writes the result back. `read_resource_body` decides by file
  extension (`is_text_addr`) and sends the lossy text, so Persephone never receives the real bytes and its encoding
  detection (`decodeBuffer`) cannot work. The tool `read` does check (`looks_binary`) and reports such a file as binary;
  `edit`, `grep` and `resources/read` do not use that check.
- **Fix:** `edit` refuses a file that is not valid UTF-8, with a clear message. `resources/read` returns text only when
  the bytes are valid UTF-8, else a blob; `MnemeProvider` already handles blobs, and `writeBinary` already uploads bytes
  that are not UTF-8, so the editor then keeps the encoding.

### NAT-B3: `delete` with only the root name deletes the user's folder

- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/address.rs:25-28,54-56`, `mneme/src/store/mod.rs:146-154`, `mneme/src/mcp/mod.rs:259-280`
- **Trigger -> result:** An agent calls `delete {"path":"personal"}`, for example to unregister the root. Mneme runs
  `remove_dir_all` on the root folder. On Linux everything is gone. On Windows the open index database cannot be
  deleted, so the call fails at `.mneme`, after everything the listing gave before it is already deleted; on NTFS the
  order is by name, so `.git` and `.claude` come before `.mneme`. The answer is an I/O error that does not say what was
  lost.
- **Why it happens:** An address without a path is valid (scopes need it) and resolves to the root folder. `delete`,
  `rename` and `write` do not refuse an empty path. `personal/` and `personal//` behave the same.
- **Fix:** Two parse functions: a scope may be a bare root, a document or folder address may not. All mutations use the
  second. The error says "to stop indexing, use remove_root".

### NAT-B4: One missing folder or one damaged index stops the whole Mneme service

- **Severity:** High   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/main.rs:193` (before every command);
  `mneme/src/store/roots.rs:20-27,95-104`; `mneme/src/indexer/mod.rs:403-409,480-492`; `mneme/src/index/mod.rs:116-171`
- **Trigger -> result:** The user renames or deletes one root folder, or its drive is not connected at start. Mneme
  exits with code 1 and all other roots are unavailable too. The toast says "Mneme exited with code 1"; the reason is
  only in `mneme.log`. The config page cannot remove the bad root, because it works through the running service. The
  user must edit `mneme.toml` by hand. A damaged `index-v2.db` has the same effect, although the index can be rebuilt.
- **Why it happens:** Every root is opened with `?` in a chain. A new database is also not created in one transaction:
  `execute_batch(SCHEMA_SQL)` runs statement by statement, although the comment in `schema.rs` says "applied in one
  transaction". Persephone stops Mneme with `kill()`, so a stop at that moment leaves a file without `meta`. The next
  start then fails with "missing meta key" every time.
- **Fix:** A root that cannot be opened stays registered with state "unavailable" and a reason; the service starts,
  `status` shows it, and `remove_root` works. For the database: create schema and meta in one transaction; when an
  existing database cannot be read, move it aside and build a new one, because the index is derived. Do not do this for
  a locked database.

### NAT-B5: Document and config writes are not atomic

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/mod.rs:89,100,110`; `mneme/src/config.rs:104-111`;
  `src/main/processes/sidecar-process.ts:134-149`
- **Trigger -> result:** The disk is full, the machine loses power, or the user quits Persephone or presses "Restart"
  while a write runs: the document (or `mneme.toml`) is left empty or cut. An unreadable `mneme.toml` also stops the
  service.
- **Why it happens:** `std::fs::write` truncates the target first. Persephone always stops Mneme with `proc.kill()`,
  which on Windows ends the process at once; Mneme's graceful stop reacts only to Ctrl-C. This breaks guardrail 14 ("a
  new file is fully in place before the old one goes").
- **Fix:** Write to a temporary file in the same folder, flush, rename. One helper for documents, uploads and config.
  The temporary name must be hidden from `tree` and from the index.

### NAT-B6: A failed "Add root" stays registered in memory and is saved later

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/mcp/mod.rs:631-654,1040-1045`
- **Trigger -> result:** The user adds a read-only folder or a network share where SQLite cannot create its database.
  The call fails, but the root stays in the store: a second try says "root already exists", and the file tools serve it.
  When another root is added, `persist_roots` writes both to `mneme.toml`. The next start fails completely (NAT-B4).
- **Why it happens:** `registry_mut().add()` runs first; when `index.add_root()` fails there is no rollback.
- **Fix:** Open the index first and register last, or roll back. With NAT-2 there is one registry and one step.

### NAT-B7: A downloaded embedding model is not used until Mneme restarts, while the UI says "Ready"

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/embed/mod.rs:243-257`; `mneme/src/embed/worker.rs:179-188`; `mneme/src/mcp/mod.rs:926-936`;
  `src/renderer/editors/mneme-config/MnemeConfigEditorModel.ts:424-443`
- **Trigger -> result:** The user enables Mneme with at least one root, Persephone opens the config page, the user
  clicks **Load model**. After the download the page and the header turn green, but every search is still text only and
  says "embedding model not provisioned (run model_update)". Existing documents get no vectors.
- **Why it happens:** The worker asks for the model once, on the first job. The startup reconcile (5 s) or the first
  search finds no model and stores `ABSENT` for the life of the process. `provision` does not reset it, no reindex
  follows, and neither the TypeScript side nor the guide mentions a restart. `isModelReady` checks only the files on
  disk.
- **Fix:** After a successful `provision`, tell the worker to resolve the model again, then request a pass for every
  root. `status` should also report "loaded", and the UI should use that for "Ready".

### NAT-B8: New include/ignore filters are lost when they are set while the root is being indexed

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/indexer/job.rs:123-155`, `mneme/src/indexer/mod.rs:519-552,600-615`,
  `mneme/src/mcp/mod.rs:735-752`
- **Trigger -> result:** The user adds a large root (indexing starts), sees too many files and sets `ignore`. The answer
  is "filters applied", but the running pass goes on with the old filters, and so does the repeat pass. The unwanted
  documents stay in search until some later file change wakes the new watcher.
- **Why it happens:** `reconcile_coalesced` with the new config finds the lock taken, sets `rerun` and returns. The
  running loop repeats with the `cfg` that it was started with.
- **Fix:** The job reads the root's current config at the start of every pass; a filter change cancels the running pass
  and starts a new one.

### NAT-B9: File changes during a manual reindex are not indexed

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/indexer/job.rs:105-119,134-137,151-154`
- **Trigger -> result:** While `reindex` runs, or the pass that follows a folder delete or rename, a file that was
  already scanned is changed on disk. The watcher sets `rerun`, and nobody reads it. The index keeps the old text until
  the next file event in that root. In `reconcile_coalesced` there is also a small gap between reading `rerun` and
  releasing the lock.
- **Why it happens:** Only the coalesced path honours the flag. `reconcile_blocking` clears it at the start and ignores
  it at the end, also when the client cancels.
- **Fix:** See NAT-3: one "pending" flag that is read and cleared under the same lock as "running".

### NAT-B10: Change notices wait for the whole indexing pass, so a save can overwrite newer text without a question

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/watcher/mod.rs:60-102`; `notify-debouncer-full` `lib.rs:644-664`;
  `src/renderer/editors/content-host/SourceSync.ts:340-344,471-481`
- **Trigger -> result:** A `git pull` brings many notes, and embedding them takes minutes. During that time an agent
  changes a document that is open in Persephone. The page does not refresh. The user edits and saves, and the agent's
  text is overwritten without the "changed on disk" question.
- **Why it happens:** The watcher runs the full reconcile, embedding included, inside the debouncer's own callback. The
  debouncer has one thread, so the next batch, with its `resources/updated` notices, waits. `MnemeProvider` has no
  `stat`, so `SourceSync` knows about a change only from such a notice.
- **Fix:** The watcher only sends notices and requests a pass; the pass runs on its own thread (NAT-3). Also give
  `MnemeProvider` a `stat` (mtime and size, for example through a small MCP tool), so the check before a save does not
  depend on notices.

### NAT-B11: Folder delete, folder rename and moves wait for the running indexing pass and then report failure

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/mcp/mod.rs:269-270,307-312,1018-1026` and `228-254`; `mneme/src/indexer/job.rs:113-118`
- **Trigger -> result:** During the first indexing of a large root the user deletes or renames a folder in the Mneme
  tree. The folder is changed at once, but the call waits for the running pass, then runs a full pass with embedding.
  After 60 s the MCP client gives up, and Persephone shows a failure for an operation that worked. In the same way,
  `write` and `edit` return an error when only the indexing step failed.
- **Why it happens:** `reconcile_root_now` uses the blocking path, and its error becomes the result of the file
  operation.
- **Fix:** The result of a file operation depends only on the file. For a folder, delete the index rows by path prefix,
  then request a background pass. An index failure is logged and shown in `status`.

### NAT-B12: "Reindex" in the config page stops after 60 seconds

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/api/mneme/mneme-client.ts:27-37`; MCP SDK `shared/protocol.js` (`DEFAULT_REQUEST_TIMEOUT_MSEC
  = 60000`, `resetTimeoutOnProgress` is `false` by default)
- **Trigger -> result:** Reindex of a root that needs more than one minute. After 60 s the user sees "Reindex failed:
  Request timed out". The SDK also sends a cancel message, so the server stops the pass, although progress messages
  arrived all the time.
- **Fix:** Pass `resetTimeoutOnProgress: true` and a longer `timeout`. The server sends progress per document, so one
  long document needs a margin (or NAT-B13 fixed).

### NAT-B13: All chunks of a document are embedded in one batch, and one failure stops the rest of the root

- **Severity:** Medium   - **Status:** the unlimited batch and the stop are CONFIRMED; running out of memory is PLAUSIBLE (not
  measured)   - **Origin:** older
- **Where:** `mneme/src/embed/mod.rs:134-176`; `mneme/src/indexer/mod.rs:301-319,334-341`
- **Trigger -> result:** One Markdown file of about 1 MB (an export, a long log) gives about 500 chunks of about 500
  tokens. The attention scores of one layer alone need about 500 × 12 × 500 × 500 × 4 bytes = 6 GB. The machine swaps or
  the runtime returns an error. That error leaves `reconcile_job` through `?`, so all documents after this one stay
  without vectors. The next pass has the same work list in the same order and stops at the same file.
- **Also:** the comments call one job "tens of ms", and search latency depends on it: an interactive query waits for the
  whole running batch.
- **Fix:** Split into batches of 8 to 16 chunks in one place (`EmbedHandle::embed_passages` or the worker). Handle an
  embed error per document: count it, log it, go on.

### NAT-B14: Every status call reads and hashes the 357 MB model

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/model/mod.rs:144-160,338-364`; `mneme/src/mcp/mod.rs:165-171,846`;
  `src/renderer/api/mneme/mneme-status.ts:33,109`;
  `src/renderer/editors/mneme-config/MnemeConfigEditorModel.ts:81,255-273`
- **Trigger -> result:** While Mneme is enabled, every Persephone window asks for the status every 30 s, and each answer
  reads and hashes both model files. In the config page this happens every 1.5 s while a root is indexed, also when the
  previous call is still running, so it competes with the embedding. On a slow disk a call passes the 10 s limit and the
  header shows "no model".
- **Fix:** Verify after a download and once when the model is loaded, and remember the result by path, size and mtime.
  `status` compares only size and mtime. The poll should not start a call while one runs.

### NAT-B15: Start waits for a walk over every file of every root; a large root can pass the 20 s limit

- **Severity:** Medium   - **Status:** PLAUSIBLE (the walk before readiness is confirmed; the time for a given number of files
  was not measured)   - **Origin:** older
- **Where:** `mneme/src/watcher/mod.rs:118-119`; `notify-debouncer-full` `cache.rs:71-89` and `lib.rs:551-582`;
  `mneme/src/mcp/server.rs:346-364`; `src/main/processes/mneme-service.ts:23`
- **Trigger -> result:** A root that is a code repository with `node_modules`, or a folder on a slow share. On Windows
  the debouncer collects the file ID of every file in `watch()`: it opens each file, does not skip `.git` or
  `node_modules`, and follows links. This happens before the port is opened. After 20 s Persephone kills the process,
  and this repeats at every start. `add_root` has the same wait while it holds the index lock.
- **Fix:** Use `new_debouncer_opt` with `NoCache` (Mneme does not use the paired rename events, only "something
  changed"), or start the watchers after the readiness line. The first is one line and also saves memory.

### NAT-B16: One unreadable folder or locked file breaks tree, search by name, grep and indexing for the whole root

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/walk.rs:106,145,180`; `mneme/src/store/mod.rs:200,211,223`
- **Trigger -> result:** A folder without read permission, or a folder that is deleted during the walk: `tree`, `glob`
  and `grep` return an error, the Mneme tree in Persephone does not open, and the reconcile ends with "error", so
  nothing in the root is indexed. `grep` also fails when one file is locked by another program.
- **Fix:** Skip and log an entry that cannot be read. For the reconcile, also remember that the walk was incomplete and
  do not delete index rows below the skipped folder.

### NAT-B17: Each expanded folder in the Mneme tree walks the whole root twice

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/mod.rs:159-171,237-249`; `mneme/src/mcp/mod.rs:488-503`;
  `src/renderer/content/tree-providers/MnemeTreeProvider.ts:60-104`
- **Trigger -> result:** `tree {path, depth: 1}` lists all files and then all folders of the root, `.git` and
  `node_modules` included, and filters in memory. After each change notice every expanded folder is listed again, and
  `stat` lists once per path segment. In a root with some 100,000 files the calls pass the client's 10 s limit and the
  tree shows an error.
- **Why it happens:** `collect` and `list_dirs` walk from `root.folder` and use the scope only as a text filter. The
  note in the code says "the whole subtree", but it is the whole root. A scoped `glob` and `grep` have the same cost.
- **Fix:** Start the walk at the scoped folder and pass the depth to `WalkBuilder::max_depth`; collect files and folders
  in one walk.

### NAT-B18: A path can leave the root when the file does not exist yet

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/address.rs:32-39,52-66`
- **Trigger -> result:** (a) Windows: `write {"path":"wiki/D:/folder/new.md"}` creates `D:\folder\new.md`, because
  `PathBuf::push` with a drive replaces the path. (b) A junction or symlink inside the root that points outside: `write`
  to `wiki/link/new.md` creates the file outside, because the check runs only when the target exists. `mkdir`, `upload`
  and the target of `rename` have the same hole. `.MNEME/` or `.mneme./` also passes the check for the index folder on
  Windows.
- **Why it matters:** The crate promises "no traversal outside a root". The damage is limited: only new files, and a
  client that can call `add_root` can already register any folder.
- **Fix:** Refuse segments that are not one normal path component (drive, `:`, trailing dot or space, reserved names);
  compare `.mneme` without letter case on Windows; canonicalize the nearest existing parent, not only the full path.

### NAT-B19: Edits with more than one line fail on files with Windows line endings

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/store/edit.rs:7-23`; `mneme/src/store/mod.rs:63-75`
- **Trigger -> result:** A note with CRLF. `read` with `offset` or `limit` returns lines joined with `\n`. The agent
  copies two lines into `old_string`, and `edit` answers "string not found for edit". With a one-line `old_string` and a
  `new_string` of several lines, the file gets mixed line endings.
- **Fix:** When the file uses CRLF, convert `\n` in `old_string` and `new_string` to `\r\n` before the replacement, as
  other agent edit tools do.

### NAT-B20: The model download can hang for ever or fail for ever

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/model/mod.rs:184-214,241-256,275`; `mneme/src/mcp/mod.rs:911-936`; `ureq` 3.3
  `config.rs:867,894-908`
- **Trigger -> result:** (a) The connection dies without a close (sleep, VPN change). `ureq` has no read timeout by
  default, so the thread waits for ever, `in_flight` stays true, and "Load model" does nothing until a restart. (b) The
  `.part` file is complete but was not renamed (killed in between, or the rename was refused by a virus scanner). The
  next try asks for the range after the end, the server answers 416, `ureq` turns that into an error, and `.part` is
  never deleted. Every later try fails the same way.
- **Fix:** Set connect and read timeouts. When `.part` already has the expected size, verify and rename it without a
  request; on 416 delete it and start again. `download_file` already receives `_expected_bytes` and ignores it. The
  tests cover 206 and 200, not 416.

### NAT-B21: Alt+F4 on the snip overlay leaves the Persephone windows hidden

- **Severity:** Medium   - **Status:** CONFIRMED by reading (standard Win32 behavior, not run)   - **Origin:** older
- **Where:** `snip-tool/src/overlay.rs:120-124,293-366`; `src/main/processes/snip-service.ts:25-68`
- **Trigger -> result:** One monitor, "Snip Screen" (it hides the windows). The user presses Alt+F4 to cancel. The
  overlay closes, but the helper stays in its message loop without a window. The promise never settles, so
  `showWindows()` never runs, and Persephone looks closed. The same happens when every `CreateWindowExW` call fails.
- **Why it happens:** `wnd_proc` handles neither `WM_CLOSE` nor `WM_DESTROY`, so the default handler destroys the window
  and nobody posts the quit message. `create_monitor_gdi` does not check `hwnd`. The TypeScript side has no way out.
- **Fix:** Treat `WM_CLOSE` like Escape (`PostQuitMessage(0)`), and also `WM_DESTROY` when it is the last overlay.
  Return a cancel when no window was created.

### NAT-B22: A snip that is dragged past the left or top edge of its monitor contains extra pixels

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `snip-tool/src/overlay.rs:247-276`
- **Trigger -> result:** Two monitors. The user starts on the right monitor at x = 100 and drags 50 px into the left
  monitor. The highlight shows 0 to 100, but the picture contains 0 to 150.
- **Why it happens:** `x = sx.max(0)`, but the width stays `sw`, which still includes the negative part. The same for
  the top.
- **Fix:** Clamp both edges: `right = min(sx + sw, mon.width)`, `w = right - x`; the same for y.

### NAT-B23: The launcher cannot open a relative path on a network drive

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `launcher/src/main.rs:51-87`
- **Trigger -> result:** In a terminal on a mapped drive (`Z:\docs`) or a share: `persephone-launcher notes.txt`.
  Nothing opens, neither in the running app nor with a new start.
- **Why it happens:** `canonicalize` returns `\\?\UNC\server\share\docs\notes.txt`. `clean_path` removes only `\\?\`, so
  the message is `OPEN UNC\server\share\…`, which main resolves against its own folder and drops as missing.
- **Fix:** Use `std::path::absolute`, which the file already uses for `--profile-dir`, instead of `canonicalize` and
  `clean_path`.

### NAT-B24: Mneme documents with a space, a bracket or `#` in the name cannot be opened from links

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/editors/mneme-root/results-to-markdown.ts:21-26`;
  `src/renderer/content/builtin-schemes.ts:24-30`; `src/renderer/content/link-utils.ts:74-85`
- **Trigger -> result:** (a) The search finds `personal/My Note.md`. The result title is shown as plain text `[My
  Note](mneme://personal/My Note.md)`, because Markdown does not allow a space in a link address. An unbalanced `)` cuts
  the address. (b) A click on `C# notes.md` in the Mneme tree opens the address `mneme://root/C`, which does not exist:
  `parseMneme` cuts at the first `#`. The comment on `splitUrlFragment` warns about this for Windows paths.
- **Fix:** One rule for the `mneme://` address in `content/mneme-link.ts`: the form in links is percent-encoded (at
  least space, `#`, `%`, `(`, `)`), and the scheme's parser decodes it. `rewriteLink` already decodes `mneme:` links
  once, so check that a link is decoded in exactly one place.

### NAT-B25: Deleting in the Mneme tree is permanent and the question does not say so

- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/content/tree-providers/MnemeTreeProvider.ts:173-177`;
  `src/renderer/components/tree-provider/delete-actions.ts:108-117`; `mneme/src/store/mod.rs:146-154`
- **Trigger -> result:** The same folder in the Explorer goes to the Recycle Bin (the owner's rule for deletes). From
  the Mneme tree the user sees "Are you sure you want to delete "Projects"?", clicks Delete, and the folder is gone.
- **Fix:** Mneme always runs on the same machine, so the provider can offer the trash capability with the local path
  (root folder from `list_roots` plus the relative path); the watcher updates the index. If that is not wanted, use the
  "Delete permanently" question. For agents, the tool text already says "like rm -r".

### NAT-B26: On Linux, Mneme keeps running after a crash of Persephone and blocks the next start

- **Severity:** Medium   - **Status:** PLAUSIBLE (no code on either side ends it; the crash was not tried)   - **Origin:** older
- **Where:** `mneme/src/mcp/server.rs:362-369`; `src/main/processes/mneme-service.ts:107-113`
- **Trigger -> result:** Persephone's main process crashes. On Windows, Node puts its child processes into a job that
  ends with the parent. Linux has no such thing, so Mneme stays, port 7700 is in use, and every later start fails with
  "Mneme exited with code 1" until the user finds and kills the process.
- **Fix:** Mneme watches its stdin when a flag such as `--exit-with-parent` is given and stops at end of file.
  `clipboard-watch` already does exactly this, and `SidecarProcess.stopAndWaitGracefully` already closes stdin. This
  also gives a clean stop for NAT-B5.

### NAT-B27: A root that disappears while Mneme runs is not watched again

- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `notify` 8.2 `windows.rs` (`handle_event`: `ERROR_ACCESS_DENIED` and other errors call `unwatch`);
  `mneme/src/watcher/mod.rs:103-114`
- **Trigger -> result:** A USB or network drive is disconnected and comes back. The library removes the watch and only
  writes to the `log` crate. From then on, changes in this root are not indexed, and open documents do not refresh,
  until a restart. `status` still shows the root as fine.
- **Also:** the comment "A watch error (incl. buffer overflow / rescan)" is wrong on Windows. This version of `notify`
  ignores an overflow without an error. The index still catches up, because the next pass walks everything, but notices
  for single documents are lost.
- **Fix:** With root states (NAT-2): check the folder at the start of a pass and at `status`; when it is back, start the
  watcher again and request a pass.

### NAT-B28: Search limits: many results or a filter over a very large root return an error

- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/index/mod.rs:490-530`; `sqlite-vec.c:7111` (`k` at most 4096); `sqlite3.c:14262` (32,766
  parameters)
- **Trigger -> result:** `topK` above 512 (`k = limit * 8`), or a tag, date or subtree filter that matches more than
  about 32,700 chunks: vector and hybrid search fail with an SQL error instead of giving results.
- **Fix:** Limit `k` to 4096. Put the candidate query into the SQL as `rowid IN (SELECT …)` or a temporary table.

### NAT-B29: A second save within the same second with the same size is not indexed

- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/indexer/mod.rs:77-81,372-376`
- **Trigger -> result:** `[ ]` becomes `[x]` and back, or a digit changes, twice within one second. The index reads the
  first version, and the second has the same size and the same second. The text stays old until the file changes again.
- **Fix:** Store the time in milliseconds or nanoseconds (bump `SCHEMA_VERSION`), or do not trust a time that is less
  than two seconds before the read.

### NAT-B30: The documented access token does nothing

- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `mneme/src/config.rs:53-66`; `mneme/mneme.example.toml` (`[transport]`); `mneme/src/mcp/server.rs:340-363`
- **Trigger -> result:** Someone sets `bind = "0.0.0.0"` and `token = "…"` as the example shows. No code reads the
  token. The server listens on the network, and the only barrier is the `Host` check, which a client can fake.
- **Also:** on loopback, every user of the same machine can connect and call `add_root` for any folder that the owner
  can read. This matters only on shared machines.
- **Fix:** Refuse a bind address that is not loopback until a token check exists, and remove `token` from the example.

### NAT-B31: The launcher does not understand `file:` addresses, although main does

- **Severity:** Low   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `launcher/src/main.rs:47-59`; `src/main/app/launch-operand.ts:4-12`
- **Trigger -> result:** `persephone-launcher file:///C:/docs/a.txt` becomes `<current folder>\file:///C:/docs/a.txt`,
  and nothing opens. With `persephone.exe` the same argument works.
- **Fix:** NAT-4.

## Refactorings

### NAT-1: `DocumentStore` becomes the one safe owner of file changes

- **Priority:** P1   - **Effort:** M   - **Where:** `mneme/src/store/mod.rs`, `store/address.rs`, `store/edit.rs`, `config.rs`
- **Problem:** Every mutation calls `std::fs` directly with a path that was checked elsewhere, or not at all. Locking,
  atomic writes, encoding, line endings and "not the root itself" have no owner. The same question "is this text?" has
  three answers: `looks_binary`, `read_text_or_skip` and `is_text_addr`.
- **Refactor:** (1) `DocAddress` (never empty) and `ScopeAddress` (may be a root) with one strict segment check. (2) One
  private `replace_file(path, bytes)`: temporary file, flush, rename; `config::save` uses it too. (3) One lock per path
  around read, change and replace. (4) One function `decode_text(bytes) -> Text | Binary` for read, edit, grep and
  resources.
- **Payoff:** Removes NAT-B1, B2, B3, B5, B18 and B19 in one module. A new file tool gets these rules without extra
  code.
- **Risk / contracts:** `resources/read` returns a blob for text that is not UTF-8. Persephone handles that already.

### NAT-2: One root registry with a state per root

- **Priority:** P1   - **Effort:** M   - **Where:** `store/roots.rs`, `indexer/mod.rs` (`IndexManager.roots`, `dbs`, `watchers`),
  `mcp/mod.rs` (`ServerState.config`, `add_root`, `remove_root`, `root_config`)
- **Problem:** The root list exists four times: in `RootRegistry`, in `IndexManager.roots`, in `Config.roots`, and as a
  copy inside each watcher and each running pass. Every operation updates them by hand in its own order, with no
  rollback. That is the cause of NAT-B4, B6, B8 and B27.
- **Refactor:** `Roots` owns `name -> Root { config, state: Ready(index, watcher) | Unavailable(reason) }` and is the
  only writer of the `[[roots]]` part of the config. `DocumentStore` and the job manager ask it for the current config;
  nobody keeps a copy. `status` gets a `state` and an `error` per root, and the config page shows them.
- **Payoff:** A bad root is a row with an error text, not a service that does not start.
- **Risk / contracts:** New optional fields in `status`; update `mneme-types.ts`.

### NAT-3: One indexing worker per root; everything else only requests a pass

- **Priority:** P1   - **Effort:** M   - **Where:** `mneme/src/indexer/job.rs`, `indexer/mod.rs`, `watcher/mod.rs`, `mcp/mod.rs`
- **Problem:** Passes run on four kinds of threads (debouncer, one-shot threads, request threads, startup thread)
  through two entry points with different rules. The embedding phase, which can take hours, holds the same lock as the
  scan, which takes seconds. Files changed on disk are not even found by text search until all embedding is done.
- **Refactor:** `JobManager::request(root)` sets a pending flag and wakes the root's one worker; `request_and_wait` is
  the same plus a wait for the explicit `reindex`. The worker loop: take the flag, scan, delete, then embed in small
  steps; when the flag is set again, go back to the scan. Work that is left over is found by `doc_has_vectors`, as
  today.
- **Payoff:** Removes NAT-B8 to NAT-B11. Text search is fresh during a long embedding. Three thread spawns disappear.
- **Risk / contracts:** Tests in `tests/mcp.rs` expect the index to be current directly after a folder delete or rename;
  prefix deletes keep that for deletes, and the rename test needs a wait.

### NAT-4: The launcher sends the arguments and the folder; main resolves them

- **Priority:** P2   - **Effort:** S   - **Where:** `launcher/src/main.rs`, `src/main/app/pipe-server.ts`, `src/main/core/utils.ts:169`
- **Problem:** The rules for `diff`, `--board`, addresses and relative paths exist in Rust and in
  `parseLaunchArguments`. They already differ (NAT-B23, NAT-B31), and every new launch form needs both.
- **Refactor:** Add one pipe message, for example `ARGS <json: {cwd, args}>`, that goes into `parseLaunchArguments(args,
  cwd)`. The launcher keeps only `--profile` and `--profile-dir`, which it needs to find the pipe. Without a pipe it
  starts `persephone.exe` with the original arguments and folder. Keep the old messages in main for one release.
- **Payoff:** About 80 lines of Rust go away, and a new launch form is one change.
- **Risk / contracts:** Launcher and app are installed together. During an update a new launcher can meet an old running
  app: the old app ignores the unknown line, so the launcher must handle that (send the old messages too, or wait for an
  answer).

### NAT-5: One runner for the one-shot commands of the native helper

- **Priority:** P2   - **Effort:** S   - **Where:** `snip-service.ts:32-60`, `clip-service-windows.ts:9-68`,
  `native-dialog-tracker.ts:79-124`, `windows-sso.ts:62-105`; `snip-tool/src/dialogs.rs:43-58`, `clipboard.rs:190-201`
- **Problem:** "Start `persephone-snip` with arguments, collect stdout, check the code, parse JSON" is written five
  times. Only the SSO call has a time limit, so a hung owner window in `dialog-cancel` (`SendMessageW` waits for the
  other process) blocks its caller for ever. In Rust, the JSON escape exists twice with different results for control
  characters.
- **Refactor:** `src/main/processes/native-helper.ts` with `getNativeHelperPath()` and `runNativeHelper(args, { stdin?,
  timeoutMs?, quiet? }): Promise<Buffer | undefined>`. The callers keep their own parsing. `quiet` keeps the SSO rule
  that output is never logged. In Rust, use `clipboard::json_escape` everywhere (move it to `json.rs`).
- **Payoff:** Every call has a limit; a new helper command needs one function.
- **Risk / contracts:** The snip itself has no time limit by design.

### NAT-6: The snip tool's name hides most of what it does

- **Priority:** P3   - **Effort:** S   - **Where:** `snip-tool/`, `electron-builder.yml`, `publish.yml`, `getSnipToolPath`
- **Problem:** `persephone-snip` also reads, writes and watches the clipboard, closes native dialogs and gets Windows
  sign-in cookies. Five of its seven Windows commands have nothing to do with a snip. A fresh agent does not look for
  SSO code there.
- **Refactor:** At least the function and module names on the TypeScript side (NAT-5) and the crate description.
  Renaming the executable is optional and touches installer, workflow and docs.
- **Payoff:** The owner of a native Windows feature is found by name.
- **Risk / contracts:** Security products may have rules for the old file name; that is a reason to keep it.

### NAT-7: Give Mneme's documentation one current story

- **Priority:** P2   - **Effort:** S   - **Where:** `mneme/README.md`, `mneme/assets/wiki-guide.md`, module comments in `mneme/src`
- **Problem:** Several texts describe an earlier stage, and agents read them. The guide that agents get says
  "`model_update` — deferred in this build (no embeddings)", while the same page says that it is needed for vector
  search. It calls `reindex` "synchronous". The README says `serve` is "text-search mode", that embedding happens
  "inline under the per-root index lock", that `model_update` is synchronous, and shows `index-v1.db`. `main.rs` calls
  `serve` "a stub until US-655". `store/mod.rs` and `walk.rs` say that list, glob and grep use "this one walk"; they use
  `walk_all`. `config.rs` says that only `roots` is used. The text of `model_update` names the tool `wiki_status`, which
  is now `status`.
- **Refactor:** Describe the current state and remove the task numbers that only tell history. Remove dead code at the
  same time: `chunk_plain`, `SubscriptionRegistry::drop_session`, `DocumentStore::delete` and `search_fts` (the last two
  are used by tests only), `SearchParams.ext`.
- **Payoff:** Agents do not avoid a working tool, and a reader does not search for behavior that is gone.
- **Risk / contracts:** None.

## Open refactorings of the first round

None: this area was not reviewed in the first round.

## Small items

- `.github/workflows/publish.yml` only builds the crates; the existing `mneme/tests/` never run automatically. No
  existing test covers parallel edits, CRLF, non-UTF-8 text, a missing root at start, a damaged database, a filter
  change during a pass, or a link that points outside the root.
- `cargo build` in the workflow has no `--locked`, so a release can use other dependency versions than the committed
  lock file.
- The default model name and precision are written four times: `model/mod.rs:30`, `index/path.rs:15`,
  `index/mod.rs:132`, `scripts/dev-mneme-model.mjs`.
- `main.rs` (`Search`) repeats the lane choice, merge and sort of `ServerState::search`; it could call it.
- `readMnemeBytes` in `mnemeLinkTraits.ts` is a copy of `MnemeProvider.readBinary` ("Mirrors …"); call the provider.
- `normPath` (`MnemeRootEditorModel.ts`) and `normalizePath` (`mneme-client.ts`) repeat `fpNormalizeForCompare`, and
  both ignore letter case on Linux too.
- `MnemeTreeProvider.list` says "A tool error comes back as text, which parses to null". Mneme returns a protocol error,
  so the call rejects; the comment is wrong, the code is safe.
- `LIKE '{subtree}/%'` treats `_` and `%` in folder names as wildcards: a search in `my_notes` also finds `myXnotes`.
- `is_indexable` ignores the ignore rules: a document written into an ignored folder is indexed and embedded, then
  dropped by the next pass.
- `rename` creates the parent folders of the target before it knows that the source exists, so a failed rename leaves
  empty folders. A move between roots on different drives fails (no copy fallback).
- `write_chunk_vectors` after a parallel edit or delete leaves vector rows without a chunk; they take places in the `k`
  nearest results.
- An address that differs from the disk in letter case, or has `//`, creates a second index row until the next pass.
- `persist_roots` rewrites `mneme.toml` with `toml::to_string_pretty`: comments are lost, and values from environment
  variables and `--port` are saved into the file.
- `runSearch` in `MnemeRootEditorModel` has no guard against overlapping searches: a slow first answer can replace a
  newer one (`LatestRequest`).
- `clipboard-write` trims each path, so a file name that starts with a space cannot be copied.
- `startScreenSnip` returns `null` both for "cancelled" and for "the helper is missing or crashed"; the user sees
  nothing in the second case. A second snip can start while the first is open.
- `SetForegroundWindow` in the snip can be refused by Windows after Persephone hid its windows; then Escape does not
  work until the first click. The right mouse button always works.
- Window class `JsNotepadSnipOverlay` still has the old product name.
- Known and in the backlog: a rename that changes only letter case fails on Windows, and `write` has no "create only"
  mode.
