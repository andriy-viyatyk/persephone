# EPIC-273: Mneme keeps documents safe (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 0.4 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): the Mneme service loses, damages or deletes documents
(parallel edits, other encodings, `delete` with only a root name, cut writes, paths that leave the root), and one bad root stops all of them. The
root list gets one owner with a state per root, and every file change goes through one owner. Findings:
[12 Native Rust crates](../reviews/code-review-2026-12-24/12-native-crates.md).

## Goals

- Mneme starts and serves the good roots when a folder is missing or an index is damaged, shows the reason, and the bad root can be removed.
- Two edits of one document at the same time are both kept, in every spelling of its path.
- A document in another encoding is never rewritten with replacement characters.
- No tool deletes a whole root, and no address leaves its root.
- A write is complete or did not happen.
- Deleting in the Mneme tree moves to the Recycle Bin (decision D3).
- `mneme.toml` and `.mneme` folders of today keep working. Only the derived index may be rebuilt, and the old file is moved aside.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2558](../tasks/US-2558-mneme-root-registry/README.md) | Mneme: one root registry with a state per root | NAT-2, NAT-B4, B6, B27 | Done |
| [US-2559](../tasks/US-2559-mneme-document-store/README.md) | Mneme: one safe owner of file changes | NAT-1, NAT-B1, B2, B3, B5, B18, B19 | Done |
| [US-2560](../tasks/US-2560-mneme-tree-trash-root-state/README.md) | Mneme tree deletes to the Recycle Bin; root state in the UI | NAT-B25, UI of NAT-B4 | Done |

Order: US-2558, then US-2559 (same files). US-2560 only changes TypeScript and can run beside US-2558.

## Design (binding for the tasks)

### US-2558: `Roots`

- New module `mneme/src/roots/`. `Roots` is the only list of roots in the process and the only writer of `[[roots]]` in the config file.
  `RootRegistry`, `IndexManager.roots/dbs/watchers` and `Config.roots` (after start) go away; the job manager, the store and the watcher ask `Root`.
  Shape:

  ```rust
  pub struct Roots;                       // shared as Arc
  // open(..) never fails because of one root; all(), get(name)?, add(folder, name)?, remove(name)?, set_filters(name, inc, ign)?
  pub struct Root { name, folder, filters, state, edits: Mutex<()>, .. }
  // config() -> RootConfig (current filters), folder()? (Err when unavailable), index()? (Err with the reason)
  enum RootState { Opening, Ready { index, watcher: Option<RootWatcher> }, NoIndex(String), Unavailable(String) }
  ```

- **States.** `Unavailable`: the folder is missing, the name is invalid, or the folder overlaps another root; no tool serves it. `NoIndex`: the
  folder is there but its database cannot be opened (locked, read-only folder); the file tools work, search says why it cannot. `Opening`: like
  `Unavailable`, for a moment.
- **Start does not depend on a root.** Each root is opened on its own thread. The start waits for all of them at most `START_WAIT` (5 s), so a
  dead network share cannot use up Persephone's 20 s. The state is `Ready` once the index is open; the watcher starts after that on the same
  thread, then a pass is requested.
- **Recovery.** The thread of a root stays and checks its folder every few seconds: gone → drop watcher and index, `Unavailable`; back, or the same
  path is now another folder → open again, start the watcher, request a pass. `NoIndex` is retried less often. A state change is logged once, not
  at every check. `reindex` of a root that is not ready tries to open it at once and returns the reason when that fails.
- **`status` and `list_roots` never touch the disk of a root to find its state** (they are polled): they read the state. `StatusRoot` and
  `RootInfo` get `state` (`ready` / `opening` / `noIndex` / `unavailable`) and optional `error`.
- **A question without a root** (search, grep, glob, tags, tree of all) leaves out roots that cannot answer; `search` names them in its `note`. **A
  question to one root** that cannot answer is an error with the reason, never an empty result.
- **Database.** New or not is decided by its content (no tables), not by the file. Schema, `chunks_vec` and `meta` are created in one transaction.
  *Damaged* (not a database, corrupt, tables or `meta` incomplete, another schema version inside the file) → rename the file with `-wal` and `-shm`
  to `<name>.<UTC time>.bad`, log it, build a new one; one older `.bad` is kept, removing another is logged. *Anything else* (busy, locked, no
  permission, I/O error, disk full) → `NoIndex`, nothing is moved. `meta()` must stop turning every SQLite error into "missing meta key".
- **`add_root` is one step:** check, open the index, write the config, register. If one fails, nothing of it stays, neither in memory nor in the
  file. A missing folder of *another* root does not make the overlap check fail.
- **`remove_root`** works in every state. It deletes `.mneme` only when this root had it open or could have (not for `Unavailable`: the folder can
  belong to another root).
- **Config file.** Add, remove and filter changes edit only their own `[[roots]]` entry with `toml_edit` (already in `Cargo.lock` through `toml`; no
  download): other sections, comments, unknown keys and bad entries stay as they are, and values from the command line or the environment do not
  get into the file. A config that cannot be parsed still ends the start with an error: it is never replaced.
- A repeated root name in a hand-written file: the first counts, the second is logged and left in the file.
- Indexing jobs keep their entry points (roadmap item 1.1 replaces them), but take the root, not a copy of its config, and read the config at the
  start of every pass.

### US-2559: `DocumentStore`

- **Addresses.** `ScopeAddress` (may be a bare root) and `DocAddress` (never). Every tool that changes something, and `read`, takes a `DocAddress`. The
  error for a bare root says that `remove_root` stops indexing. One segment check for both: no `.`, `..`, empty segments collapsed; on Windows no
  `:`, no trailing dot or space, no device name (ask the OS through `std::path::absolute`), `.mneme` in any letter case. Linux keeps names that
  are legal there. `index_delete` checks its `modelId` with the same function.
- **Resolution** gives the real path and the relative path in the spelling of the disk, which is also the key of the index. The nearest existing
  parent is canonicalized; the result must be inside the canonical root and not inside its `.mneme` (also through a short name such as `MNEME~1`). A
  link whose target is missing is refused, not written through.
- **One edit lock per root** (`Root.edits`), held from the read to the rename by write, upload, edit, mkdir, rename and delete. A move between roots
  takes both in a fixed order. Reads take no lock, because a replace is atomic. Indexing runs after the lock is released.
- **`replace_file(path, bytes)`**, also used for the config: a new temporary file in the folder of the real target, flush, rename with a few retries
  while Windows refuses. A link stays a link. Permissions and, on Windows, the creation time are carried over (`created` falls back to
  it). A read-only target is refused as today. On failure the old file is untouched and the temporary file is removed.
- **Temporary names** have one pattern and one function that knows it: hidden from tree, glob, grep, the index and change notices, and not
  addressable. An indexing pass removes ones older than an hour.
- **Notices.** Replacing an existing document must arrive as `resources/updated` only, as today. A rename event would add
  `resources/list_changed` at every save, and every Mneme tree would list all its folders again.
- **`decode_text(bytes)`** is the only answer to "is this text?": `Utf8`, `OtherEncoding` (no NUL, not UTF-8), `Binary`. `read` and `edit` take only `Utf8`;
  `edit` refuses with a message that names the reason. `resources/read` sends text only for `Utf8`, else a blob. `grep` still searches
  `OtherEncoding`, because it changes nothing.
- **Line endings.** `edit` matches with line endings treated as equal and writes the ending of the place it replaces (the file's main one when
  the replaced text has none). All other bytes of the file stay as they are, also in a file with mixed endings.
- `rename` checks the source before it creates folders, refuses every existing target (a broken link too), and allows a change of letter case only.
- A folder delete that fails in the middle says that a part may already be deleted.

### US-2560: TypeScript

- `MnemeTreeProvider.trash` (`TreeTrashCapability`): the local path is the root's folder from `list_roots` plus the relative path, checked to be inside
  the root and not the root; then `api.moveToTrash`. Questions, refusals and the permanent fallback stay in `delete-actions.ts`. `deleteItem`
  still calls the tool `delete`. The watcher updates the index.
- `mneme-types.ts` gets the new optional fields; without them a root counts as ready. The row in `RootsPanel` shows the state and the reason; **Remove**
  always works, **Reindex** is "try again" there. The Mneme Root page shows the reason instead of a failed list.
- Messages in all packs, guide `mneme.md`, `whats-new.md`.

## Decisions

- D3: tree → Recycle Bin; tools delete permanently, a whole root is refused. NAT-B25 moved here from roadmap item 1.12.
- The review asks for "one lock per path"; this uses one per root. An edit takes milliseconds, and only this also covers a folder that is
  renamed or deleted while a document in it is edited.
- The review has two root states; `NoIndex` is a third one, because a locked index must not take the documents away.
- `grep` keeps finding text in documents that are not UTF-8.

## For roadmap item 1.1

What the next epic finds in the code, and what this one left to it:

- **Where to start:** `Root` (`mneme/src/roots/root.rs`) holds the current filters and the index; `Root::request_pass()` is the one way to ask for a
  background pass and `Roots::reindex` for a foreground one. NAT-3's worker can replace `JobManager` behind these two; nothing else starts a pass.
  Each root already has a thread (`lifecycle.rs`), but it must stay free for the folder checks: do not embed on it.
- **`request_pass` spawns a thread per call**, and a request that arrives just as a coalesced pass ends can be lost (the gap of NAT-B9).
- **NAT-B8, open half:** a filter change does not cancel the running pass, and one set during an explicit `reindex` waits for the next change.
- **NAT-B10:** the pass no longer runs on the debouncer's thread, so change notices are not held back by embedding any more. Open: `MnemeProvider.stat`.
  A `stat` tool is needed, not `tree` calls. After a folder goes to the bin, an open document of it is not marked deleted (one event, for the folder).
- **NAT-B11 is unchanged:** a failed index step still makes a finished write, edit or folder delete answer with an error. `Changed` and `Deleted` (from
  `DocumentStore`) already carry what the index step needs.
- **NAT-B15, open half:** the watcher still walks the whole tree (`FileIdMap`), now on the root's thread and after the port is open: `NoCache`.
- **NAT-B14 and `status`:** a ready root's database is still read for the document count; on a share that has just died this holds up the answer.
- **NAT-B16 is unchanged:** one unreadable folder or locked file still fails `glob`, `tree` and `grep` without a scope for all roots.
- **Damage that still opens** (a bad data page) is not rebuilt: that root's queries fail with the reason, remove and add rebuilds it. A pass that meets
  `DatabaseCorrupt` could send the root through `index/open.rs` again.
- **Temporary files** (`store/replace.rs`): keep `walk_index` returning them and `remove_stale_temps` in the scan.
- **Never** hold `Root.edits` while indexing, and take index keys only from `Resolved.rel`, never from the caller's address.
- At start every root requests its first pass on its own, so several roots are scanned at the same time.

## Notes

### 2026-12-24
- Every test and reproduction uses folders made for it. The Mneme of the installed app and its roots are never used.

### UI tests on the unfixed code (2026-12-24)

`integration-test/tests/tools/mneme/documents.test.mjs` and `roots.test.mjs`, written and run before the fixes. All 11 failed for the expected reason:

| Test | Finding | What happened |
|------|---------|---------------|
| parallel edits | NAT-B1 | several of 12 edits missing on disk; some calls answered "string not found" |
| edit of windows-1251 | NAT-B2 | accepted, bytes changed |
| edit of UTF-16 | NAT-B2 | refused only because the text was not found |
| windows-1251 / UTF-16 shown and saved | NAT-B2 | the page shows replacement characters |
| whole root | NAT-B3 | `delete` removed `.git/config` of the root before it failed |
| paths never leave their root | NAT-B18 | folder, `written.md`, `uploaded.bin` and `moved.md` were made outside through a junction; `.MNEME/x.md` written |
| CRLF | NAT-B19 | "string not found for edit" |
| tree delete | NAT-B25 | the question says only "Are you sure you want to delete …?" |
| missing root folder | NAT-B4 | Mneme did not start: `folder does not exist` |
| damaged index | NAT-B4 | Mneme did not start: `file is not a database` |

- NAT-B18 (a) is slightly different from the review: `wiki/C:/folder/new.md` resolved relative to the current folder of the process on that drive.

### Results

- **UI tests** on the fixed code: the 11 new tests and the 2 rewritten ones of `tools/mneme` pass together (0 skipped); the two "Mneme starts with …" tests
  also pass with `--prod`. The test helper waits for the config page, which Persephone brings to the front once when there is no model.
- **Crate:** `cargo build --release` and the whole `cargo test` pass. Three tests that need the embedding model stay ignored: not run.
- **Seen to fail on the old code in cargo tests:** parallel edits, partial reads (78 of 1234), CRLF, other encodings, bare root, missing folder, damaged
  database. NAT-B6 and B27 have tests, but these need the new API and were not run on the old code.
- **Live check** with own folders, config and port: an index and a `mneme.toml` made by the old build are used unchanged by the new one; 25 forced stops in
  the middle of writes damaged no document and left at most 5 temporary files, which the next pass removed once they were an hour old. The old build
  also survived 25 forced stops, so NAT-B5 was only seen as partial reads.
- **Review findings fixed here:** one failing query no longer fails a question to all roots; removing a root on a dead share does not hold up the others.
- **Accepted limits:** a replaced file loses its own ACL, alternate streams and hard links, as with Persephone's other atomic writes. An earlier config
  entry with a missing folder still blocks a later one that overlaps it; the row says so, and removing the entry helps.
- **Not checked:** Linux (compiled only by CI: watcher events, permission copy, folder flush), a real network share and an unplugged drive (a removed and
  restored folder link stood in for it), vector search.
