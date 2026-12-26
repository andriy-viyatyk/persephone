# US-2559: Mneme — one safe owner of file changes

**Epic:** [EPIC-273](../../epics/EPIC-273.md) (the Design section "`DocumentStore`" is binding).
**Findings:** NAT-1, NAT-B1, B2, B3, B5, B18, B19 and the small item "rename creates the parent folders before it knows that the source exists"
([12 Native Rust crates](../../reviews/code-review-2026-12-24/12-native-crates.md)).
**Depends on:** [US-2558](../US-2558-mneme-root-registry/README.md), implemented first in the same crate. This plan uses its names
(`Root.edits`, `Root.folder()`, `Root.index()`, `DocumentStore { roots }`, `config::write_file`, `RootWatcher::start(root, folder)`).

## Goal

Every address is checked by one rule and stays inside its root; every file change goes through `DocumentStore`, is complete or did not happen,
and two edits of one document are both kept. Text in another encoding and the line endings of a file are not damaged.

## Background

Today `store/mod.rs` writes with `std::fs::write` and reads with `from_utf8_lossy`; `store/address.rs` checks only `.`, `..` and an exact first
segment `.mneme`, and checks the canonical path only when the target exists; `WikiAddress` allows a bare root in every tool; `mcp/mod.rs` uses
the caller's spelling (`wa.rest`) as the index key; `edit.rs` matches bytes, so `\n` in `old_string` never matches CRLF.

### Measured on Windows 11 (NTFS, Rust 1.97, notify-debouncer-full 0.5, 500 ms window)

| Question | Result |
|---|---|
| `rename` over a file another process holds with share read+write+delete | succeeds |
| same, holder without share-delete (share 3, 1 or 0) | error 5 (access denied), target unchanged, temporary file stays |
| same, holder released after 120 ms | succeeds after 6 retries of 20 ms |
| 1000 replaces of a 200 KB file, 4 threads reading it all the time | about 30,000 reads: no error, no partial content, no rename retry |
| read-only target | error 5; target unchanged |
| hidden and system attributes of the target | **lost** (the result has only Archive) |
| creation time of the target | **lost** (the result has the temporary file's) |
| temporary file created with the Hidden attribute and `set_created`, then renamed | both kept |
| `std::path::absolute` of `…\NUL` | `\\.\NUL` (a device) |
| `…\CON`, `con.md`, `aux.txt`, `COM1`, `NUL.md`, `PRN.tar.gz` | unchanged; `fs::write` makes ordinary files |
| `absolute` of `a.`, `a ` (space), `a..`, a middle segment `a.` | dot or space removed |
| `canonicalize` of `notes/DAY.MD`, of `Notes./Day.md.` | the disk spelling `Notes\Day.md` |
| `canonicalize` of `MNEME~1` | `…\.mneme` |
| junction: inside the root / outside | the target's path (inside / outside) |
| broken junction | `canonicalize` fails (not found); `symlink_metadata` says it is a link |
| below a broken junction (`jbroken/new.md`) | `symlink_metadata` says not found: the walk up must go on to the link |
| `remove_dir_all` on a junction | removes the link only |
| `rename` of a file or folder to the same name with other letter case | succeeds |
| temporary name `<255-character name>.tmp` | error 123; a short temporary name over the long target works |
| `remove_dir_all` with one file held without share-delete | error 32, part of the folder is already deleted |

What the debouncer delivers (the path shown is the document; temporary paths are written `tmp`):

| Action | Events of one batch |
|---|---|
| replace an existing document (temporary file + rename, fast) | `Remove(doc)`, `Create(doc)`, `Modify(doc)` |
| same, temporary file older than the window | `Remove(doc)`, `Modify(Name(Both))[tmp, doc]` |
| new document through a temporary file (fast / slow) | `Create(doc)` / `Modify(Name(Both))[tmp, doc]` — no `Remove` |
| new document, replaced 100 ms later | `Create(doc)` — no `Remove` |
| replace, then another program deletes it at once | `Remove(doc)` only |
| case-only rename | `Remove(old)`, `Name(From)` old, `Name(To)` new |
| any change in a subfolder | also `Modify` of the folder |

The Windows backend of notify 8 watches without any "replace" action, so a save by rename arrives as remove + create: the current handler would
send `resources/list_changed` for it. On Linux (inotify, not measured here; from the debouncer's `push_rename_event`) a replaced target gets no
`Remove` unless it had a pending event, so the watcher also needs to be told (step 6).

## Implementation plan

### 1. `mneme/src/store/address.rs` — addresses and the one segment check

Replace `WikiAddress` with:

```rust
pub struct ScopeAddress { pub root: String, pub rel: String }  // rel "" = the whole root; '/'-joined, no empty segments
pub struct DocAddress   { pub root: String, pub rel: String }  // rel never empty
pub fn check_segment(segment: &str) -> std::result::Result<(), &'static str>;
```

- `parse`: do not trim the address (a trailing space must be seen); empty or all blank → error. On Windows only (`cfg!(windows)`) turn `\` into
  `/`; on Linux `\` is a legal name character. Split at the first `/`; empty root → error. Drop empty segments of the rest.
- `DocAddress::parse` of a bare root (`work`, `work/`, `work//`): `InvalidAddress(s, "names a whole root: give a path inside it; remove_root
  stops indexing a root and keeps its files")`.
- `check_segment` refuses: `.`, `..`; a NUL; `.mneme` in any letter case (`eq_ignore_ascii_case`); a temporary name (`replace::is_temp_name`);
  and when `cfg!(windows)`: `:` anywhere, a trailing `.` or space, a device name. Device test: `let probe = Path::new("C:\\").join(segment);`
  refuse when `std::path::absolute(&probe)` differs from `probe`. No list of names: the OS decides (on this Windows only `NUL`; on Windows 10 also
  `CON`, `con.md`, …). This must run on the raw address: verbatim paths (`\\?\…`, what `canonicalize` returns) do not translate device names.
- `Display`: `{root}` or `{root}/{rel}`.

Who uses which (every path argument in `mcp/params.rs`):

| Type | Used by |
|---|---|
| `DocAddress` | `read`, `write`, `upload`, `edit`, `delete`, `mkdir`, `rename.from`, `rename.to`, `resources/read` |
| `ScopeAddress` | `glob.path`, `grep.path`, `tree.path`, `search.subtree`, `timeline.subtree`, `tags.subtree`, `reindex.path`, CLI `reindex <path>` |
| `check_segment` | `index_delete.modelId` (also: not empty, no `/` or `\`) |
| root name only | `remove_root`, `root_config`, `index_delete.root` |

No caller sends `mkdir`, `write` or `rename` with a bare root: `MnemeTreeProvider` always builds `folder/name` (`addItem`, `mkdir`, `rename`,
`importFiles`), `MnemeProvider` holds a document address, and `mneme/tests/` has none.

### 2. `mneme/src/store/resolve.rs` (new) — the real path and the key

```rust
pub enum Leaf { Follow, Keep }   // Keep: delete and rename act on a link itself
pub struct Resolved { pub abs: PathBuf, pub rel: String, pub meta: Option<std::fs::Metadata> } // meta = symlink_metadata(abs)
pub fn resolve(folder: &Path, rel: &str, leaf: Leaf) -> Result<Resolved>;
```

1. `root = folder.canonicalize()` (a root folder that is itself a link resolves here; all comparisons use this).
2. Walk **up** from the full path to the deepest part for which `symlink_metadata` succeeds (not found → one level up; other errors → return).
3. `Keep` and the full path exists and is a link: canonicalize the parent and append the leaf as spelled on disk (`read_dir`, exact name first,
   then ignoring case). Otherwise canonicalize the existing part; a failure on a link → error "the link's target is missing".
4. If segments remain, the existing part must be a folder. Append them as given.
5. The result must start with `root` (`PathEscape`), and no component of the relative part may equal `.mneme` in any case (short names are
   already expanded by step 3).
6. `rel` = the relative path, `/`-joined. It is in the disk's spelling, so it equals what `walk_root` produces and is the only index key.

Consequences: a link to a place inside the root works and the key is the target's path; a link pointing outside is refused by every tool except
`delete`/`rename` of the link itself (`Leaf::Keep` removes or moves only the link, also a broken one). A row stored under another letter case by
an older version disappears in the next pass (the walk never produces it).

Scopes: `DocumentStore::scope(&ScopeAddress)` uses the resolved `rel` when the path exists, else the given one, so `tree`, `glob`, `grep`,
`search`, `tags` and `timeline` accept any spelling the file tools accept. `tree` counts depth from the normalized address, not the raw string.

### 3. `mneme/src/store/replace.rs` (new) — the one writer

```rust
pub const TEMP_PREFIX: &str = ".mneme-tmp-";                 // + <pid>-<nanos hex>-<seq>.tmp
pub fn is_temp_name(name: &str) -> bool;                     // prefix and ".tmp", ASCII case ignored — the only place that knows it
pub fn replace_file(path: &Path, bytes: &[u8]) -> Result<Option<SystemTime>>;  // Some(old mtime) when a file was replaced
pub fn remove_stale_temps(temps: &[PathBuf]);               // deletes those with mtime older than TEMP_MAX_AGE (1 h), best effort
const RETRY_MS: [u64; 6] = [10, 20, 40, 80, 160, 320];
```

`replace_file`:

1. If `path` is a link (config file), use `path.canonicalize()`; broken → error.
2. `metadata(target)`: not found → new file; a folder → error; `permissions().readonly()` → error `'<name>' is read-only` (needed on Linux,
   where `rename` would succeed).
3. `create_dir_all(parent)`.
4. Open `parent.join(temp name)` with `create_new`. The name is short and does not contain the target's name, so long names work, and two Mneme
   processes on one root never share a temporary file. A guard removes it on every early return.
5. Windows only, when replacing: create with the old Hidden/System/NotContentIndexed attributes (`OpenOptionsExt::attributes`).
6. `write_all`; when replacing: Windows `set_times(set_created(old.created()))`, other systems `set_permissions(old.permissions())` (guarded by
   `!cfg!(windows)`); a failure of either is logged at debug and ignored. Then `sync_all`, and close the file.
7. `rename(temp, target)`; on `PermissionDenied` or raw error 32/33 sleep the next `RETRY_MS` and try again. When the tries are used up: error
   `cannot replace '<name>': another program has it open and does not allow replacing it (<os error>)`. The old file is untouched and the guard
   removes the temporary file.
8. When `!cfg!(windows)`: `File::open(parent).and_then(|d| d.sync_all())`, result ignored.

Steps 5 and 6 need the only platform code: a `#[cfg(windows)]` helper (attributes, creation time) with an empty `#[cfg(not(windows))]` twin.
There is no `#[cfg(unix)]` line.

Users of `replace_file`: `write`, `upload`, `edit`; `config::write_file` (US-2558 makes it one
`std::fs::write`; replace its body); `index/path.rs::ensure_mneme_dir` for `.mneme/.gitignore`, when the file is missing **or empty**.

Hiding the temporary files (all through `is_temp_name`): `check_segment`; `walk_all` and `walk_root` (in `filter_entry`, so an include of `*`
does not index one; `walk_dirs` lists folders only); `watcher::is_watch_ignored`.

Removing old ones, with no extra walk of the root: in `store/walk.rs` one inner function walks the index set and returns the index files and
the temporary files it met (collected instead of dropped in `filter_entry`). `walk_root` keeps its signature and returns only the files.
`indexer::reconcile_job` calls the inner function and passes the temporary files to `remove_stale_temps`. Old ones in ignored folders
(`node_modules`) may stay; they are hidden everywhere.

### 4. `mneme/src/store/mod.rs` — operations under the root's edit lock

Add to `Root` (from the store module, so `roots/` needs only the fields):

```rust
pub fn lock_edits(&self) -> MutexGuard<'_, ()> { self.edits.lock().unwrap_or_else(PoisonError::into_inner) }
```

The mutex protects no data in memory, so a poisoned one is simply taken. `DocumentStore` keeps the handle to `Roots` that US-2558 gives it. Each
changing method gets the `Arc<Root>`, takes the lock, resolves **inside** the lock, changes the disk and returns what to index. The guard never
leaves the method, so no caller can index, embed or reconcile while holding it. Reads (`read`, `read_bytes`, walks) take no lock.

```rust
pub struct Changed { pub root: Arc<Root>, pub rel: String, pub abs: PathBuf }
write(&DocAddress, &[u8]) -> Result<Changed>        // replaces write and write_bytes
edit(&DocAddress, old, new, replace_all) -> Result<Changed>
mkdir(&DocAddress) -> Result<()>
delete(&DocAddress) -> (Deleted { root, rel, was_dir }, Result<()>)   // replaces delete and delete_path
rename(&DocAddress, &DocAddress) -> Result<(Changed /*from*/, Changed /*to*/)>
```

`write` and `edit` mark the path for the watcher (step 6) **before** the rename, when the target exists and its mtime is older than
`NOTICE_SETTLE` (2 s; a younger file may still have an unreported creation). The mtime comes from a `metadata` call under the lock.

`delete`: resolve `Leaf::Keep`; missing → "not found". A link → `remove_file`, else `remove_dir` (never its target). A folder →
`remove_dir_all`; on error, when the folder still exists: `could not delete all of '<addr>': <error>. A part of its content may already be
deleted.` A file → `remove_file`. The result is returned beside `Deleted`, so the caller also updates the index after a partial failure.

`rename`:

1. Two roots: lock in the order of the root names; the same root: lock once.
2. Resolve `from` with `Keep`. Missing → "not found" — before anything is created.
3. Resolve `to` with `Keep`. **Case only:** `to.abs == from.abs`, the requested last segment differs from the one on disk, and their
   `to_lowercase()` are equal → the destination is `from.abs.with_file_name(requested)`; the new `rel` uses the requested name. (On Linux two
   spellings are two paths, so this never applies there.)
4. Otherwise `to.meta.is_some()` → `destination already exists` (a broken link too; also the same name).
5. A folder moved into itself (`to.abs.starts_with(from.abs)`) → error, before any folder is made.
6. Create the missing parents, remembering them; `rename` with the same retry as step 3.7; on failure remove the folders this call made
   (`remove_dir`, deepest first). Another drive (error 17) keeps the OS message.

`read` returns the content as today (lossy is never reached for a document: step 5). `read_bytes` takes a `DocAddress`.

### 5. `mneme/src/store/text.rs` (new) and `edit.rs` — encodings and line endings

```rust
pub enum Decoded<'a> { Utf8(&'a str), OtherEncoding, Binary }
pub fn decode_text(bytes: &[u8]) -> Decoded<'_>;   // any NUL → Binary; else UTF-8 → Utf8; else OtherEncoding
```

It replaces `looks_binary`, `read_text_or_skip` and `is_text_addr` (all three removed). UTF-16 contains NULs, so it is `Binary` here.

| User | `Utf8` | `OtherEncoding` | `Binary` |
|---|---|---|---|
| `read` | content + frontmatter | image extension → image; else notice `<not UTF-8 text: {rel} {kb} KB …>` * | as today |
| `edit` | edited | refused (message A) | refused (message B) |
| `resources/read` | text, byte for byte (BOM kept) | base64 blob | base64 blob |
| `grep` | searched | searched (lossy) | skipped (now a NUL anywhere, not only in the first 8 KiB) |

\* The notice ends `— another encoding; read does not show it and edit does not change it>`.

- Message A: `cannot edit '{addr}': it is not UTF-8 text (another encoding); Mneme does not rewrite it`.
- Message B: `cannot edit '{addr}': it is a binary file or UTF-16 text`.

`resources/read` readers: `MnemeProvider.readBinary` and `mnemeLinkTraits.readMnemeBytes` accept `text` or `blob` and give the same bytes back;
the MCP Inspector shows both. So an `.svg` or unknown-extension text file arriving as text, and an `.md` in another encoding arriving as a blob,
need no TypeScript change; the blob is what lets Persephone detect the encoding and save it in that encoding (through `upload`; the watcher
indexes it). `write` still replaces a whole document of any encoding with the given text.

`apply_edit(content: &str, old, new, replace_all) -> Result<String>`:

1. Set aside a leading U+FEFF of `content`; strip one from `old` and `new`; put the content's one back at the end.
2. Build `norm` = content with `\r\n` → `\n`, and the sorted positions in `norm` of the `\n` that lost a `\r`. `old` and `new` normalized the same.
3. `old` empty or no `match_indices` → `EditNotFound`; more than one without `replace_all` → `EditNotUnique(n)` (same count as `str::matches`).
4. Map a match `[s, e)` back: `orig(i) = i + number of removed positions < i`. A start or end at a line break then takes or leaves the whole CRLF.
5. Line endings of the replacement: the i-th `\n` of `new` gets the ending of the i-th line break in the replaced span, further ones the last of
   that span; a span without a break gets the file's main ending (the more frequent of CRLF and LF; a tie → the first; no break → LF).
6. Copy everything outside the spans from the original unchanged, so mixed endings elsewhere stay.

```rust
// before                                                    // after
let count = content.matches(old).count();                    let norm = Normalized::of(body);
Ok(content.replacen(old, new, 1))                            // matches on norm.text, splices into the original bytes
```

### 6. `mneme/src/watcher/mod.rs` — a replaced document is not a changed list

- New in `store/replace.rs`: `ReplacedPaths(Mutex<HashSet<String>>)` with `mark(rel)`, `take(rel) -> bool`, `forget(rel)`. `Root` gets
  `pub(crate) replaced: ReplacedPaths`; the watcher closure reaches it through its `Weak<Root>`.
- Move the classification out of the handler into `pub fn classify_batch(folder, events, replaced) -> (BTreeSet<String>, bool)`:
  - per path: skip it when `is_watch_ignored` (includes temporary names); every other path goes into the set of updated documents (the set also
    stops one save from sending three `updated`);
  - `Remove`: structural only when the path is **not** a file now (`symlink_metadata`); then `forget` it;
  - `Create`, and `Modify(Name(_))` whose event also names a temporary path ("arrival"): not structural only when the path is a file **and**
    (this batch has a `Remove` of it **or** `take` returns true); call `take` in both cases so the mark is used up;
  - `Modify(Name(_))` without a temporary path: structural, as today (a case-only rename by any program still refreshes the list).

```rust
// before                                                   // after
if matches!(ev.kind, Create | Remove | Name) {              let (changed, structural) = classify_batch(&folder, &events, &replaced);
    structural = true;                                      for rel in &changed { n.updated(format!("mneme://{}/{rel}", name)) }
}                                                           if structural { n.list_changed() }
```

Why nothing is lost: every path is judged on its own against what is on disk now. Another program's delete gives `Remove` with no file
(structural); its new file gives an arrival without `Remove` or mark (structural); its own save by rename no longer refreshes the lists (the set
of names did not change). The reconcile is still triggered for every batch with a relevant path, and watch errors still send `list_changed`.
The mark covers Linux and the rare case where the debouncer splits `Remove` and `Create` into two batches.

### 7. `mneme/src/mcp/mod.rs`, `server.rs`, `params.rs`; `main.rs`; `error.rs`

- Handlers parse the address type of step 1, call the store, then index from `Changed` (`rel`, `abs`) — never from the caller's string.
  Before → after for `write_doc`: `store.write(..); resolve(&wa)?; index_if_indexable(&st, &wa, &abs)` → `let c = store.write(..)?;
  index_if_indexable(&st, &c)`.
- `index_if_indexable`: a file that is gone by now (another delete) is not an error; a root without an index is skipped (US-2558 `NoIndex`).
- `delete_doc`: folder → scoped reconcile, file → `delete_document(rel)`, both also when the delete failed partly; then return the store's result.
- `rename`: as today, with `Changed.rel` of both sides.
- `read_doc`: one `fs::read`, then `decode_text`; `read_resource_body`: the same function (drop `is_text_addr`).
- `scope()` helper: `ScopeAddress` + `DocumentStore::scope`; `None` or `""` stays "all roots" for search, tags and timeline.
- `main.rs` `reindex <path>`: the root name is `ScopeAddress::parse(p)?.root`, not the text before the first `/`.
- `error.rs`: `NotText(String, &'static str)` for the edit refusals; "read-only", "not found", "destination exists" and replace failures may stay
  `Internal` or `Io` with the messages above.

### 8. Texts

- Tool descriptions and `INSTRUCTIONS` (`server.rs`), `RenameParams` doc comment (it says "within the same root"): `write`/`upload` replace the
  whole file in one step; `edit` needs UTF-8, matches CRLF and LF alike, keeps the file's endings and byte order mark; `read` shows UTF-8 only;
  `delete` is permanent (no Recycle Bin) and refuses a whole root (`remove_root` stops indexing); `rename` refuses any existing destination,
  allows a change of letter case only, and works between roots on one drive.
- `mneme/assets/wiki-guide.md`: the same rules; a new short section "Paths and encodings" (what is refused; `\` on Windows); Resources: "text for
  UTF-8 files, a base64 blob for anything else"; drop "atomic" for moves between roots.
- `mneme/README.md`: the same in "MCP surface"; in the layout add `resolve.rs`, `replace.rs`, `text.rs`.
- `doc/tasks/backlog.md`: in the Mneme entry remove "a case-only rename fails on Windows, and"; keep the "create only" half.
- `src/renderer/content/providers/MnemeProvider.ts`: the comment of `looksBinary` names the Rust `decode_text`.

### 9. Tests (`mneme/tests/`)

Existing tests that change (besides what US-2558 changes in the fixtures):

- `document_store.rs`: `mneme_dir_hidden_and_address_rejected`, `address_parsing_rejects_traversal` (new types), `read_write_delete_roundtrip`,
  `edit_uniqueness_and_replace_all`, `read_bytes_serves_binary_attachment` (new signatures).
- `indexer.rs`: the `is_watch_ignored` test also asserts that a temporary name is ignored.
- `mcp.rs`, `subscriptions.rs`, `concurrency.rs`: no expectation changes.

New tests (link and share tests return early when `!cfg!(windows)`; links are made with `cmd /C mklink /J`):

| File | Name | Checks |
|---|---|---|
| `document_store.rs` | `address_refusals` | bare root in three spellings, `.`/`..`, `.MNEME`, temp name, `:`, trailing dot and space, `NUL` |
| | `resolved_path_uses_disk_spelling` | other case → same `rel`; `MNEME~1` refused |
| | `links_stay_inside_the_root` | inside link written through and still a link; outside and broken refused; delete removes the link only |
| | `edit_keeps_line_endings_and_bom` | CRLF multi-line, mixed file, BOM, `replace_all`, uniqueness |
| | `replace_keeps_creation_time_and_refuses_read_only` | also Hidden on Windows |
| | `write_blocked_by_another_handle_keeps_old_content` | `#[cfg(windows)]`, share mode 3: error, old bytes, no temporary file |
| | `rename_checks_source_and_target` | missing source makes no folder; broken link target; into itself; case only for file and folder |
| | `temporary_files_are_hidden` | tree, glob, grep, `walk_root` with include `*` |
| `mcp.rs` | `parallel_edits_in_different_spellings_are_all_kept` | 20 spawned edits |
| | `readers_never_see_a_partial_document` | threads read while 200 large writes run |
| | `other_encoding_is_never_rewritten` | Windows-1251 and UTF-16: `edit` error and same bytes; `read` notice; `resources/read` blob; `grep` |
| | `case_only_rename_keeps_one_index_row` | `doc_count` stays 1, search gives the new spelling |
| | `reindex_removes_old_temporary_files` | in an indexed folder: mtime 2 h ago removed, a fresh one kept |
| `subscriptions.rs` | `replacing_a_document_sends_no_list_changed` | `updated` once; 2 s without `ListChanged`; a new file still gives both |

Run only these and the changed ones: `cargo test --manifest-path mneme/Cargo.toml --test <file> <name>`.

## Progress

- [x] Step 1: addresses (`address.rs`)
- [x] Step 2: resolution (`resolve.rs`)
- [x] Step 3: the one writer (`replace.rs`), config, `.gitignore`, hidden and stale temporary files
- [x] Step 4: operations under the edit lock (`store/mod.rs`)
- [x] Step 5: encodings and line endings (`text.rs`, `edit.rs`)
- [x] Step 6: watcher (`classify_batch`)
- [x] Step 7: tool handlers, CLI, error
- [x] Step 8: texts
- [x] Step 9: tests

### Deviations from the plan

- `DocumentStore::delete` returns `Result<(Deleted, Result<()>)>`: resolving the address can fail before there is anything aimed at.
- `delete_doc` drops the index row of a file only when the delete succeeded. A file delete cannot fail partly, and the row of a file that
  is still there must stay. A folder is reconciled also after a failure.
- `delete` and `rename` also refuse a resolved path that is the root itself.
- A moved link is not indexed by `rename` (the index walk does not follow links).
- `read` uses `DocumentStore::read_file` (resolved path and bytes), so the file is read once; `read` and `read_bytes` stay for callers.
- Tests beyond step 9: `multi_line_edit_keeps_crlf` and `no_tool_takes_a_whole_root` in `mcp.rs`.

## Concerns

All decided:

- **Lost by a replace:** an explicit ACL of one file (the new file inherits the folder's), alternate data streams and hard links. `ReplaceFileW`
  would keep the first two but can fail half way and leave the old name missing; the plain rename is chosen.
- **A folder where the user may change files but not create any** can no longer be written to: the temporary file cannot be made. The write
  fails with an error and nothing is lost.
- **Other programs:** between the check and the rename of `rename`, another program can create the target; and an edit cannot merge with a save
  made by another process (a second Mneme included) in the same milliseconds. The lock is inside one process; the windows are very small.
- **Linux, not verified here:** the event shapes, the permission copy and the folder flush. A save within 2 s of the previous one can send one
  extra `list_changed` there.
- **Not in this task:** same-second same-size changes (NAT-B29), waiting reconciles (NAT-B11) and vectors written for older chunk ids
  (roadmap item 1.1); a "create only" `write` (backlog).

## Acceptance criteria

- [x] No tool changes or deletes a whole root; no address reaches outside its root or into `.mneme` by any spelling.
- [x] Parallel edits in any spelling are all kept; the index has one row per file.
- [x] A failed write leaves the old bytes and no temporary file; a reader never sees a partial document.
- [x] A save of an existing document sends `resources/updated` and no `resources/list_changed`.
- [x] UTF-8 only for `edit`; CRLF, mixed endings and BOM are kept; other encodings are unchanged byte for byte.
- [x] The cargo tests of step 9 pass.
- [x] UI tests (written by another agent, `integration-test/tests/tools/mneme/documents.test.mjs`) pass: parallel edits; refused edit of
  windows-1251 and of UTF-16; both encodings shown and saved; no delete/rename/write of a whole root; paths never leave their root; multi-line
  edit of a CRLF document.

## Files changed

| File | Change |
|---|---|
| `mneme/src/store/address.rs` | `ScopeAddress`, `DocAddress`, `check_segment` |
| `mneme/src/store/resolve.rs` | new: resolution |
| `mneme/src/store/replace.rs` | new: `replace_file`, temporary names, `ReplacedPaths` |
| `mneme/src/store/text.rs` | new: `decode_text` |
| `mneme/src/store/edit.rs` | line endings, BOM |
| `mneme/src/store/mod.rs` | operations under the lock, scopes, grep uses `decode_text` |
| `mneme/src/store/walk.rs` | hide temporary files; inner walk that also returns them |
| `mneme/src/roots/` (from US-2558) | field `replaced` |
| `mneme/src/config.rs` | `write_file` calls `replace_file` |
| `mneme/src/index/path.rs` | `.gitignore` through `replace_file` |
| `mneme/src/indexer/mod.rs` | `reconcile_job` removes old temporary files |
| `mneme/src/watcher/mod.rs` | `classify_batch`, temporary names |
| `mneme/src/mcp/mod.rs`, `server.rs`, `params.rs` | address types, index from `Changed`, content-based text, descriptions |
| `mneme/src/main.rs`, `mneme/src/error.rs` | CLI scope; new error |
| `mneme/assets/wiki-guide.md`, `mneme/README.md` | rules of step 8 |
| `mneme/tests/document_store.rs`, `mcp.rs`, `subscriptions.rs`, `indexer.rs` | step 9 |
| `doc/tasks/backlog.md`, `MnemeProvider.ts` | one half sentence; one comment |

**No change needed:** `MnemeTreeProvider.ts`, `mnemeLinkTraits.ts`, `src/renderer/api/mneme/` (the tree already allows a case-only rename,
`resolveNewChild`), `mneme/src/index/` except `path.rs`, `indexer/job.rs`, `embed/`, `markdown/`, `model/`, `mcp/results.rs`,
`mcp/subscriptions.rs`, `Cargo.toml` (no new dependency). User guide and `whats-new.md` at completion (`/userdoc`).
