# US-2561: Mneme — walks that start where they are asked and skip what they cannot read

**Epic:** [EPIC-274](../../epics/EPIC-274.md) (the Design section "US-2561" is binding).
**Findings:** NAT-B15 (the watcher's start walk), NAT-B16, NAT-B17, and the `stat` and folder-notice parts of NAT-B10
([12 Native Rust crates](../../reviews/code-review-2026-12-24/12-native-crates.md)).
**Next in the same crate:** US-2562 replaces the indexing worker and uses the walk result of this task (see
[Contract with US-2562](#contract-with-us-2562)). US-2564 uses `stat` from TypeScript.

## Goal

A question about one folder reads only that folder. An entry that cannot be read costs only itself and is named. A walk never
starts outside its root. Mneme has a `stat` tool, its watcher does not walk the root to start, and an open document hears when its
folder is moved or deleted.

## Background

Today `store/walk.rs` has three walks (`walk_index`, `walk_all`, `walk_dirs`). All start at the root folder and end at the first
error (`result?`). `DocumentStore::collect` and `list_dirs` walk the whole root and use the scope as a text filter. `tree` walks
twice. `DocumentStore::scope` falls back to the caller's spelling when `resolve` fails. `watcher/mod.rs` uses `new_debouncer`,
which on Windows reads the file ID of every file in `watch()`.

### Checked claims

- **NAT-B15 is partly out of date:** since EPIC-273 a root's thread reports "decided" before `start_watcher`
  (`roots/lifecycle.rs`, `run`), so the walk no longer delays the port. It still delays the first pass and holds one ID per file
  in memory.
- **NAT-B16 and B17 are right** in the code.
- **Epic, "a folder with depth 1 does not touch what is inside its children":** nearly. `walkdir` still opens (`read_dir`) each
  child folder at the depth limit; it lists nothing and reports no error. `ignore` offers no way around this.
- **Epic, "the classification must take a `Name(To)` as an arrival":** needed, but not enough. See the measurements.

### Measured: `ignore` 0.4.26 (Windows 11, NTFS)

| Case | Result |
|---|---|
| child folder without read permission, depth `None` | `Ok` for the folder, then `Err(WithPath { path, Io })` of kind `PermissionDenied`; the walk goes on |
| same folder at the depth limit (`Some(1)`) | `Ok` for the folder, **no error** |
| the start folder itself without read permission (any depth ≥ 1) | `Ok` for the start (depth 0), then `Err` whose path **is** the start; `canonicalize` works, so `resolve` accepts it |
| folder deleted during the walk | `Ok` for the folder, then `Err` with its path, kind `NotFound` |
| missing start | one `Err` with the start's path, kind `NotFound` |
| start is a file | one `Ok` entry at depth 0, a file, for every `max_depth` |
| `max_depth(Some(0))` | only the start entry |
| unreadable `.gitignore` | **nothing**: no error and no `entry.error()`; its rules are not applied (`push_ignore_io` drops I/O errors) |
| `err.depth()` of a walk error | `None` (`Error::from_walkdir` drops it): the depth cannot identify the start |

From the source (`walkdir` 2.5.0, `DirList::next`): a failure in the **middle** of a folder listing has no path
(`Error::from_io`). It reaches the caller as `Error::Io` without `WithPath`. An invalid rule or a parent ignore file gives an error
without an `io_error()`.

### Measured: watcher events with `NoCache` (500 ms window)

| Action | Events of one batch |
|---|---|
| save through a temporary file, ours or another program's | temp: `Create`, `Modify`, `Name(From)`; doc: `Remove`, `Name(To)` |
| new document through a temporary file | temp: as above; doc: `Name(To)` |
| backup save (doc → backup, temp → doc, backup deleted) | doc: `Name(From)`, `Name(To)`, `Modify`; temp: `Create`, `Modify`, `Name(From)`; **no `Remove(doc)`**, nothing for the backup |
| two saves in one window | as one save |
| rename in a folder | `Name(From)` old, `Name(To)` new |
| rename over an existing file | `Remove` target, `Name(From)` source, `Name(To)` target |
| change of letter case only | `Remove(old)`, `Name(From)` old, `Name(To)` new |
| move to another folder of the root (file or folder) | `Remove` old, `Create` new (not a rename), `Modify` of the new parent |
| move out of the root / into the root | `Remove` / `Create` |
| folder deleted | one `Remove` of the folder, nothing per child |
| folder to the Recycle Bin | `Modify` of the folder, then `Remove` of the folder |
| a child is added, renamed or replaced in a subfolder | also `Modify` **of the folder** (a write in place gave none) |

Consequences:

1. A save by rename is unpaired: the current rule would report it as a changed list.
2. Another program's temporary file (`doc.md.swp`) was hidden by the pairing of `FileIdMap`. With `NoCache` it appears as
   `Create` + `Name(From)`, so a path that came and went inside one batch must be dropped.
3. Folder `Modify` events must not be reported as updated, or a folder notice would reach every open document of the folder at
   each save.
4. **Linux** already runs without the cache (`RecommendedCache = NoCache`, `notify-debouncer-full` `cache.rs`). inotify sends
   rename trackers, so the debouncer still pairs a rename to `Name(Both)`. The paired rules stay.

## Implementation plan

### 1. `mneme/src/store/walk.rs` — one walk for the file tools, errors collected

`walk_all` and `walk_dirs` are removed. New types (all `pub`, `Debug`):

```rust
/// An entry that a walk could not read.
pub struct Unreadable {
    /// Path in the root, `/`-joined. `None`: the walker gave no path, so anything may be missing.
    pub rel: Option<String>,
    pub reason: String,
    /// `NotFound`: it went away during the walk.
    pub gone: bool,
}

/// Files and folders of one pass below a start. `rel` is the full path in the root.
pub(crate) struct Found {
    pub files: Vec<WalkedFile>,
    pub dirs: Vec<WalkedFile>,
    pub unreadable: Vec<Unreadable>,
}

pub(crate) struct IndexWalk {
    pub files: Vec<WalkedFile>,
    pub temps: Vec<PathBuf>,
    pub unreadable: Vec<Unreadable>,
}

/// True when the index row `rel` must stay although the walk did not return it.
pub fn keeps_row(unreadable: &[Unreadable], rel: &str) -> bool;
pub(crate) fn walk_tree(start: &Path, rel: &str, max_depth: Option<usize>) -> Result<Found>;
pub(crate) fn walk_index(root: &RootConfig) -> Result<IndexWalk>;
pub fn walk_root(root: &RootConfig) -> Result<Vec<WalkedFile>>;   // unchanged signature
```

- `keeps_row`: true when some `u.rel` is `None`, or `rel == p`, or `rel` starts with `p + "/"`.
- One private function handles every `Err` of both walks:

```rust
/// `Err` when the start itself cannot be read; `None` when no entry of the walk is missing.
fn missed(err: ignore::Error, start: &Path, rel: &str) -> Result<Option<Unreadable>>
```

  1. `err.io_error()` is `None` (rule or glob problem) → `tracing::debug!`, `Ok(None)`.
  2. Take the path: `WithPath` → `path`; `WithDepth` / `WithLineNumber` → inner; `Loop` → `child`; `Partial` with one element →
     inner; else none.
  3. Path equals `start` → `Err(MnemeError::Walk(err))`.
  4. Path below `start` → `Some` with `rel` joined to the stripped path (`\` → `/`).
  5. Path outside `start` (a parent's ignore file) → log, `Ok(None)`.
  6. No path → `Some` with `rel: None`.

- `walk_tree`: the builder of today's `walk_all` (all standard filters off, `follow_links(false)`, `.mneme` and temporary names
  pruned by `filter_entry`) on `start`, with `.max_depth(max_depth)`. Sort nothing here. An entry's full rel is `rel` joined to
  `path.strip_prefix(start)`; the start entry has `rel`. A file goes to `files` (also the start). A folder goes to `dirs`,
  except when its rel is empty (the root). Links stay out, as today.
- `walk_index`: as today, but `match result { Ok(..) => .., Err(e) => unreadable.extend(missed(e, &root.folder, "")?) }`. A
  missing or unreadable root folder stays an `Err`.
- Both walks log once: one `tracing::warn!` with the number of entries with `!gone` and the first three, only when there are any.
- Update the module comment and the `walk_root` comment.

### 2. `mneme/src/store/resolve.rs` — "a part of the path is not a folder" is "not found"

`wiki/a.md/x` is not there, not a failure. Return an I/O error of kind `NotADirectory`:

```rust
// before
return Err(MnemeError::Internal(format!("a part of the path is not a folder: {rel}")));
// after
return Err(std::io::Error::new(ErrorKind::NotADirectory,
    format!("a part of the path is not a folder: {rel}")).into());
```

### 3. `mneme/src/store/mod.rs` — walks start from `resolve`

New private function, the only source of a walk start and of `stat`:

```rust
/// What is at `rel`, links followed. `None`: nothing is there.
fn locate(folder: &Path, rel: &str) -> Result<Option<Resolved>> {
    match resolve(folder, rel, Leaf::Follow) {
        Ok(found) => Ok(found.meta.is_some().then_some(found)),
        Err(MnemeError::Io(e)) if !rel.is_empty()
            && matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
        {
            std::fs::metadata(folder)?;   // a missing root folder is an error, not "nothing there"
            Ok(None)
        }
        Err(e) => Err(e),                 // escape, `.mneme`, broken link, no permission, I/O
    }
}
```

`walk_scope(folder, rel, depth) -> Result<Option<Found>>`: `locate`, then `walk::walk_tree(&start.abs, &start.rel, depth)`. A
`Walk` error of kind `NotFound` at a non-root start (deleted between the two) is `Ok(None)`.

`collect`, `resolve_scope` and `walk_scoped` become one `scan`:

```rust
#[derive(Default)]
struct Scan {
    files: Vec<(String, PathBuf)>,   // sorted by address
    dirs: Vec<String>,               // sorted
    skipped: Vec<String>,            // addresses
    scope: Option<String>,           // "{root}/{rel}" as on disk, when a non-bare scope was found
    file_scope: bool,                // the scope is one file
}
fn scan(&self, path: Option<&str>, depth: Option<usize>) -> Result<Scan>;
```

- **With a path:** `ScopeAddress::parse`, `roots.get`, `root.folder()?`, `walk_scope(..)?`. `None` → empty `Scan`.
- **Without:** each root whose `folder()` is `Ok`. A walk error: folder gone → leave the root out, as today; else log and add
  `{root}` to `skipped`. So one unreadable root does not fail a question to all.
- An `Unreadable` with `!gone` adds `{root}/{rel}` to `skipped`; with `rel: None` it adds the scope's address (something below
  it is missing). `gone` entries are not named.

Public surface:

```rust
pub const MAX_SKIPPED: usize = 20;
pub struct Matches<T> { pub found: T, pub skipped: Vec<String> }     // sorted, deduplicated, at most 20
pub struct Listing { pub files: Vec<String>, pub dirs: Vec<String>, pub scope: Option<String> }

pub fn list(&self, path: Option<&str>) -> Result<Vec<String>>;                        // unchanged
pub fn listing(&self, path: Option<&str>, depth: Option<usize>) -> Result<Listing>;   // replaces list_dirs
pub fn glob(&self, pattern, path) -> Result<Matches<Vec<String>>>;
pub fn grep(&self, pattern, path, opts) -> Result<Matches<GrepResult>>;
pub fn stat(&self, address: &ScopeAddress) -> Result<Option<std::fs::Metadata>>;
```

- `glob` does not filter `skipped` by the pattern: a skipped folder may hold matches.
- `grep` reads each file through one closure: `NotFound` → nothing; another error → when `file_scope`, return it (the question's
  own file); else add the address to `skipped`. Log the read failures once after the loop. The three output modes keep their
  code.
- `stat`: `roots.get(..)?.folder()?` (a root that is not ready is an error with its reason; `noIndex` works), then
  `locate(..)?.and_then(|r| r.meta)`.
- **`scope()` stays as it is.** It only makes the path filter of index queries (`search`, `tags`, `timeline`, `grep` with
  `tags`/`dateRange`); an index query cannot leave the root. Its doc comment must say that it never starts a walk.
- Change `pub use walk::{..}` to `{is_indexable, walk_root, WalkedFile, DEFAULT_IGNORES}` and fix the module comment.

Callers of the walks after the change:

| Caller | Start |
|---|---|
| `list`, `glob`, `grep`, `listing` (`tree`) | `scan` → `locate` |
| `stat` | `locate`, no walk |
| `search`, `tags`, `timeline` subtree; `grep` tag filter | `scope()`, index only |
| indexer | `walk_index`, the root folder |

### 4. `mneme/src/mcp/mod.rs` — `tree`, `glob`, `grep`, `stat`

`tree` uses one walk:

```rust
// at least one level, so that the root or scope node is still known with depth 0
let listing = st.store.listing(p.path.as_deref(), p.depth.map(|d| d.max(1)))?;
let base = listing.scope.as_ref().map_or(0, |s| s.matches('/').count());
let max_depth = p.depth.map(|d| base.saturating_add(d));
```

The `BTreeMap` construction stays: folders are inserted as `true`, then files as `false`. Ancestor nodes (`or_insert(true)`) are
added for **every file and every folder except the scope node itself** (before: files only). The filter by `max_depth` and the
entry building stay. So entries, order and depth numbers are those of today, with one difference: a root or scope that holds
**only empty folders** now also lists its ancestor nodes, as one with a file does. This is needed: with a depth limit the walk
no longer sees the deep files that revealed the ancestors. A missing scope and an empty root give `[]`, an empty scope folder
gives its own node only, a file scope gives the file and its ancestors.

`glob` fills `GlobResult { matches, skipped }`. `grep` passes `skipped` to `grep_to_json`, which adds `"skipped": [..]` only when
it is not empty (all three modes; the tag filter does not apply to it).

New `pub async fn stat(self: &Arc<Self>, p: StatParams) -> Result<StatResult>`:

- `exists: false, isDir: false` when the store returns `None`.
- `size` only for a file. `mtime` for both:
  `chrono::DateTime::<chrono::Utc>::from(meta.modified()?).to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)`.
  NTFS keeps 100 ns, so no digit is lost. A client must compare the string; a JavaScript `Date` keeps milliseconds only.
- A bare root is allowed. Letter case follows the disk (`resolve`). A link inside the root is followed; a link that leads
  outside, a broken link and `.mneme` are errors.

`params.rs`: `pub struct StatParams { /// `{root}` or `{root}/{path}` of a file or folder. pub path: String }`.
`results.rs`: `StatResult { exists: bool, #[serde(rename = "isDir")] is_dir: bool, size: Option<u64>, mtime: Option<String> }`
(options skipped when `None`); `GlobResult` gets
`#[serde(skip_serializing_if = "Vec::is_empty")] pub skipped: Vec<String>`.

### 5. `mneme/src/indexer/mod.rs` — only what the new walk result needs

In `reconcile_job`:

```rust
// before
let (walked, temps) = walk_index(cfg)?;
...
if !present.contains(&rel) {
// after
let IndexWalk { files: walked, temps, unreadable } = walk_index(cfg)?;
stats.errors += unreadable.iter().filter(|u| !u.gone).count();   // once, after `stats` is made
...
// An unmounted drive shows an empty folder: nothing is deleted while the database is not there.
let visible = root.db_path().exists();                            // once, before the delete loop
if visible && !present.contains(&rel) && !keeps_row(&unreadable, &rel) {
```

`reconcile_root` (tests only, removed by US-2562): use `walk_index(root)?` and the `keeps_row` test; it has no database path.

### 6. `mneme/src/watcher/mod.rs` — `NoCache` and the classification

```rust
debouncer: Debouncer<RecommendedWatcher, NoCache>,
let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
    DEBOUNCE, None, handler, NoCache::new(), notify::Config::default())?;
```

`classify_batch` keeps its signature `(BTreeSet<String>, bool)`. Before the loop it collects, from all events (also ignored
paths), `removed` (as today), `left` (paths of `Modify(Name(From))`), `arrived` (paths of `Modify(Name(To))`) and `created`
(`Create` or `Name(To)`). Per path, after the ignore and prefix checks:

```rust
if rel.is_empty() { continue; }                                        // the root itself
let gone = std::fs::symlink_metadata(path).is_err();
// Came and went inside this batch (another program's temporary file): nobody saw it.
if gone && created.contains(path) && left.contains(path) { replaced.forget(&rel); continue; }
let arrival = match ev.kind {
    EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To)) => true,
    EventKind::Modify(ModifyKind::Name(_)) => from_temp,               // paired form, as today
    _ => false,
};
if arrival {
    let marked = replaced.take(&rel);
    structural |= !(is_file(path) && (marked || removed.contains(path) || left.contains(path)));
} else {
    match ev.kind {
        EventKind::Remove(_) if !is_file(path) => { replaced.forget(&rel); structural = true; }
        // Renamed away and another file put in its place: the names are as before.
        EventKind::Modify(ModifyKind::Name(RenameMode::From)) =>
            structural |= !(is_file(path) && arrived.contains(path)),
        EventKind::Modify(ModifyKind::Name(_)) => structural = true,
        // A folder "modified" says only that something in it changed; that has its own event.
        EventKind::Modify(_) if path.is_dir() => continue,
        _ => {}
    }
}
changed.insert(rel);
```

Path equality is case-sensitive, so a change of letter case still reports a changed list.

In the handler, a pass must still be requested when only a folder `Modify` came (permissions given back, for example):

```rust
let rescan = events.iter().any(|e| e.need_rescan());          // inotify overflow: no paths
let touched = rescan || events.iter().flat_map(|e| &e.paths).any(|p| !is_watch_ignored(&folder, p));
if !touched { return; }
// updated(..) for each of `changed`; list_changed() when `structural || rescan`; then trigger()
```

Fix the comments that say the watcher walks the tree: here (`start`, module comment) and in `roots/lifecycle.rs`
(`start_watcher`, two comments; comments only).

### 7. `mneme/src/mcp/subscriptions.rs` — folder notices

```rust
/// True when a change of `changed` concerns a subscription to `subscribed`: itself or below it.
pub fn covers(changed: &str, subscribed: &str) -> bool {
    subscribed.strip_prefix(changed).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}
```

`notify_updated(uri)` snapshots `(session, peer, Vec<String>)` of the subscribed URIs that `covers` accepts and sends one
`resources/updated` **with the subscriber's own URI** for each. A failed send evicts the session and ends its loop.

A normal save gives no folder URI (step 6), so only its own subscribers re-read. A created, moved, deleted or binned folder
reaches the open documents below it; their `stat` (US-2564) says whether they are still there.

### 8. Texts

`mneme/src/mcp/server.rs`:

- New tool `stat`: "Whether a file or folder exists, with its size and time of change (≈ stat). A {root} or {root}/{path};
  links inside the root are followed. Not found is {exists:false}; a root that is not ready is an error. mtime is RFC 3339 UTC
  with nanoseconds: compare it as a string. Example: stat {"path":"personal/contacts/jane.md"} →
  {"exists":true,"isDir":false,"size":64,"mtime":"2026-06-13T10:15:30.123456700Z"}".
- `glob`, `grep`: add "Entries that cannot be read are left out and named in `skipped` (at most 20); a scope that cannot be read
  is an error. A scope that does not exist gives no results."
- `tree`: add "Folders that cannot be read are shown without content; asking for one is an error."
- `INSTRUCTIONS`: add `stat` to the file-like tools.

`mneme/assets/wiki-guide.md`: a `stat { path }` bullet in "File-like"; `skipped` in the `glob` and `grep` bullets; in "Paths and
encodings": "A scope that does not exist gives an empty result. A path that leads outside the root is an error, also as a scope.
Entries that cannot be read are skipped."; in "Resources": "A subscription to a document also gets `resources/updated` when a
folder above it is created, renamed, moved or deleted."; `stat` in the list of scope tools that take a `{root}`.

`mneme/README.md`: add `stat` to the tool list; `skipped` after the `grep` sentence; the folder notice in the subscriptions
paragraph; in the `walk.rs` line of the tree: "the index walk and the file tools' walk; unreadable entries".

No change to `assets/guides/` (user guides) in this task; US-2564 and the epic completion cover the UI.

## Contract with US-2562

- `walk_index(cfg) -> Result<IndexWalk>` with `files`, `temps`, `unreadable: Vec<Unreadable>` (types in step 1).
- `Err` means the root folder itself is missing or unreadable: the pass fails.
- A row is deleted only when **all** hold: not in `files`; `!keeps_row(&unreadable, rel)`; the database file is visible
  (`RootIndex::db_path().exists()`); and the rule of US-2562 (the row was there before the walk began).
- `keeps_row` also counts `gone` entries and every row when one entry has no path (`rel: None`). A folder that was really deleted
  loses its rows in the next pass, which its watcher event requests.
- `ReindexProgress.error` (US-2562) can use `unreadable[..].reason` for entries with `!gone`.

## Tests (`mneme/tests/`)

A folder without read permission: `icacls <folder> /deny "%USERNAME%:(RD)"` (checked on this machine), restored by a guard's
`Drop` with `/remove:d`. Each test's setup runs `/remove:d` on a left-over folder before it deletes it. These tests return early
when not Windows. A locked file needs no `icacls`: `OpenOptionsExt::share_mode(0)`.

**`tests/walks.rs`** (new; uses only today's API, so it compiles on the old code; `skipped` is read with
`serde_json::to_value`):

| Test | Does | On today's code |
|---|---|---|
| `unreadable_folder_is_skipped_and_named` | `tree`, `glob`, `grep` of all with `wiki/locked` denied | fails: each returns the walk error |
| `scoped_walk_does_not_read_other_folders` | `tree`/`glob`/`grep` of `wiki/open` with a sibling denied; no `skipped` | fails: the whole root is walked |
| `unreadable_scope_is_an_error` | `tree` depth 1, `glob`, `grep` of `wiki/locked` | passes (guard) |
| `locked_file_is_skipped_by_grep` | share mode 0: named for a folder scope, error for the file scope | fails: `grep` errors in both |
| `unreadable_folder_keeps_index_rows` | index `locked/a.md`, deny, change another file, `reindex`: ok, `errors == 1`, row still found, change indexed | fails: `reindex` errors |
| `walk_scope_never_leaves_the_root` | junction to a folder outside: `tree`, `glob`, `grep` are errors; missing scope and `wiki/a.md/x` are empty; a junction inside lists the real paths | fails: the outside link gives an empty result |
| `tree_entries_are_unchanged` | exact `(uri, isDir, depth)` lists: no path, bare root, scope, file scope, missing, empty root, empty folder, depth 0/1/2/none, a root whose only file is deep with depth 1 | passes (guard) |
| `tree_shows_ancestors_of_empty_folders` | a root with only `a/` lists `wiki` and `wiki/a` | fails: only `wiki/a` |

**`tests/watcher_events.rs`** (new; builds `DebouncedEvent`s from the measured table and calls `classify_batch` on real files;
today's API):

| Test | On today's code |
|---|---|
| `unpaired_save_is_no_list_change` (`Remove(doc)`, `From(tmp)`, `To(doc)`) | fails: structural |
| `backup_save_is_no_list_change` | fails: structural |
| `temporary_file_of_another_program_is_dropped` (`Create` + `From` of `doc.md.swp`, then the save) | fails: listed and structural |
| `folder_modify_is_not_an_update` | fails: the folder is in the set |
| `rename_case_change_and_move_are_list_changes` | passes (guard) |
| `paired_rename_from_temp_is_no_list_change` (Linux form) | passes (guard) |

**`tests/subscriptions.rs`**: add `another_programs_save_sends_no_list_changed`. Live watcher, after the fixture is reported and
the channel is drained: write `w.tmp`, move `doc.md` to `doc.md~`, move `w.tmp` to `doc.md`, delete `doc.md~`, all without a
pause. Expect `Updated(doc.md)` and no `ListChanged`. Expected to fail today (the paired rename to the backup is structural);
confirm on the old code. `replacing_a_document_sends_no_list_changed` stays unchanged and checks the real Windows events with
`NoCache`.

**`tests/stat_and_notices.rs`** (new API, does not compile on the old code):

- `stat_reports_files_folders_and_missing_paths`: file, folder, bare root, missing, below a file, other letter case.
- `stat_keeps_all_digits_of_mtime`: `set_modified` to `…123456700` ns; the string ends in `.123456700Z`.
- `stat_refuses_what_leaves_the_root`: junction outside, broken junction, `.mneme`, a root with a missing folder.
- `folder_notice_covers_documents_below`: `covers` for equal, below, sibling with the same prefix, parent.
- `keeps_row_below_unreadable_paths`: a path, a sibling with the same prefix, `rel: None`.

**Rewrite:** `tests/document_store.rs` — the `store.glob` and `store.grep` calls take `.found`.

Not tested: a listing that fails in the middle (no way to provoke it; `keeps_row` covers its rule), the database-not-visible
guard (Windows does not let an open database disappear), Linux events, a network share.

Run: `cargo test` in `mneme/`, then `cargo build --release`.

## Progress

- [x] `walk.rs`, `resolve.rs`, `store/mod.rs`
- [x] `mcp/` (`tree`, `glob`, `grep`, `stat`, texts)
- [x] `indexer/mod.rs`
- [x] `watcher/mod.rs`, `subscriptions.rs`
- [x] Guide and README
- [x] Tests; the old-code column checked on the unfixed code first

### Results on the unfixed code

| Run | Result | Failures (all for the expected reason) |
|---|---|---|
| `--test walks` | 2 passed, 6 failed | walk error (`PermissionDenied`) in the three denied-folder tests; `grep` error 32 in the locked file test; outside link gives an empty result; `wiki` missing above `wiki/a` |
| `--test watcher_events` | 2 passed, 4 failed | unpaired save, backup save and another program's temporary file are structural; the folder is in the changed set |
| `--test subscriptions another_programs_save…` | failed | `list_changed` after the backup save |

The two that pass in each of the first two runs are the guards of the tables above.

### Results after the change

`cargo test` (whole crate): all pass, 3 model tests ignored; among them `walks` 8, `watcher_events` 6, `subscriptions` 3,
`stat_and_notices` 5, `document_store` 24. `cargo build`: no warnings. `cargo build --release` was **not** run: the old
`target/release/mneme.exe` is still needed for UI tests.

### Changes against the plan

- `walk_scope(folder, rel, depth)` is `walk_from(start, depth)` after `locate`: `scan` needs the located start (its spelling,
  and whether it is a file).
- `SubscriptionRegistry::targets` lost its predicate: `notify_list_changed` is its only caller now.

## Concerns (decided)

- **`tree` with only empty folders** shows one more level of parents (step 4). Reason: exact parity would need a deep walk for
  every depth-limited call.
- **`tree` does not name what it skipped.** The epic asks it of `glob` and `grep`; a tree shows the folder, and opening it gives
  the reason.
- **An unreadable `.gitignore` is invisible** to `ignore`, so its files are indexed while it is unreadable. No row is lost.
  Accepted.
- **A scope that leads outside the root** was an empty result and is now an error (epic: every failure except not found).
- **A slow atomic save by another program** (temporary file older than the window) still sends `list_changed`: the temporary
  file was listed. Same as today.
- **Ignored folders** (`dist`, `build`, `node_modules`, …) still give no notices (`is_watch_ignored`), also not folder notices.
  `stat` covers the save check there.
- **A save whose `Remove` and `Name(To)` fall in two batches** reports a changed list once. Both come from one system call, so
  this is very rare and costs one refresh.

## Acceptance criteria

- `tree`, `glob`, `grep` with a scope read only that scope; with `depth`, `tree` lists no folder below the limit.
- One unreadable folder or locked file: the other results come back, `glob`/`grep` name it, a reindex keeps its rows.
- A scope that is itself unreadable, or leads outside the root, is an error.
- `tree` returns today's entries (except the empty-folder case above).
- `stat` answers as in step 4.
- A save, ours or another program's, sends no `list_changed`; an open document below a deleted or binned folder gets
  `resources/updated`; a save sends none to its neighbours.
- `cargo test` and `cargo build --release` pass.

## Files that need no change

`mneme/src/roots/{mod,root,config_file,place}.rs` (`lifecycle.rs`: two comments), `mneme/src/indexer/job.rs`,
`mneme/src/store/{address,replace,text,glob,grep,edit}.rs`, `mneme/src/mcp/root_tools.rs`, `mneme/src/index/*`,
`mneme/src/main.rs` (uses `list`, unchanged), `mneme/src/error.rs`, `mneme/Cargo.toml`, all TypeScript (US-2564).

## Files changed

| File | Change |
|---|---|
| `mneme/src/store/walk.rs` | one file-tool walk; `Unreadable`, `IndexWalk`, `keeps_row` |
| `mneme/src/store/resolve.rs` | "not a folder" is a not-found I/O error |
| `mneme/src/store/mod.rs` | `locate`, `scan`, `listing`, `stat`, `Matches` |
| `mneme/src/indexer/mod.rs` | keep rows of unreadable paths and of an invisible database |
| `mneme/src/watcher/mod.rs` | `NoCache`; unpaired renames, transient files, folder `Modify` |
| `mneme/src/mcp/mod.rs` | `tree` on one walk; `skipped`; `stat` |
| `mneme/src/mcp/{params,results}.rs` | `StatParams`, `StatResult`, `GlobResult.skipped` |
| `mneme/src/mcp/server.rs` | `stat` tool; descriptions |
| `mneme/src/mcp/subscriptions.rs` | `covers`; notices to subscribers below a path |
| `mneme/src/roots/lifecycle.rs` | comments |
| `mneme/assets/wiki-guide.md`, `mneme/README.md` | texts |
| `mneme/tests/{walks,watcher_events,stat_and_notices}.rs` | new |
| `mneme/tests/{subscriptions,document_store}.rs` | one test added; new return types |
