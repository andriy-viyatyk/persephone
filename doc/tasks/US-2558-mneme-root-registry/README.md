# US-2558: Mneme: one root registry with a state per root

**Epic:** [EPIC-273](../../epics/EPIC-273.md) (its "US-2558: `Roots`" design is binding).
**Findings:** NAT-2, NAT-B4, NAT-B6, NAT-B27 in [12 Native Rust crates](../../reviews/code-review-2026-12-24/12-native-crates.md).

## Goal

`Roots` is the only owner of the root list, of each root's index and watcher, and of `[[roots]]` in `mneme.toml`. A bad root has a state and a
reason; Mneme starts, serves the other roots, and can remove it. A root that goes away and comes back is indexed and watched again.

## Background (verified in the code)

**Today.** The list exists four times: `RootRegistry` (`store/roots.rs`), `IndexManager.roots/dbs/watchers` (`indexer/mod.rs:391-406`),
`ServerState.config.roots` (`mcp/mod.rs`), and a `RootConfig` copy in each watcher closure and pass. `main.rs:193` opens `DocumentStore` before
every command, so one missing folder ends even `model-update`. `add_root` registers first and opens later, with no rollback.
`config::save` writes the whole merged config, environment and `--port` values included.

**Database** (bundled SQLite 3.50.2, rusqlite 0.37; checked with a probe program):

- Garbage or a 5-byte file: `Connection::open` succeeds; `PRAGMA journal_mode=WAL` fails with `NotADatabase` (26).
- A file cut in half or shorter: the same PRAGMA, or the first read, fails with `DatabaseCorrupt` (11). A file cut by 1 byte **opens**.
- A 0-byte file has no tables. A `-wal` without its database is deleted by SQLite when a new database is opened.
- `CREATE VIRTUAL TABLE ... vec0` and `fts5` work inside `BEGIN IMMEDIATE`; rollback leaves no objects.
- Another connection with `BEGIN EXCLUSIVE` does **not** block a WAL reader. With `PRAGMA locking_mode=EXCLUSIVE` it does: `DatabaseBusy` (5).
- A read-only database file opens without error, and such a root can be searched. A folder at the database path gives `CannotOpen` (14).
- Windows: an open database cannot be renamed (OS error 32), so a database that another process holds is never moved.

**Libraries.**

- `Debouncer` drop only sets a flag; the closure, and all it holds, lives until the debouncer thread exits. `Debouncer::stop()` joins it.
- `notify` 8.2 on Windows removes a watch without any event when the folder is deleted or a read fails. Only a check notices it.
- `watch()` walks the whole tree (`FileIdMap`) before it returns.
- The Windows watcher is `Send` but not `Sync`, so the state that holds it needs a `Mutex`, not an `RwLock`.
- `notify_debouncer_full::file_id::get_file_id` identifies a folder (volume + file index; device + inode). No new dependency.
- `toml_edit` 0.22.27 keeps comments, unknown keys and value spelling, but writes **LF** and drops a **BOM**.

## Design

### Files

| New file | One job | Lines, about |
|----------|---------|------|
| `mneme/src/roots/mod.rs` | `Roots`: list, `open`, `get`, `all`, `add`, `remove`, `set_filters`, `reindex`, `shutdown`; constants | 300 |
| `mneme/src/roots/root.rs` | `Root`, `RootState`, `RootContext`, accessors, `request_pass` | 200 |
| `mneme/src/roots/lifecycle.rs` | the root's thread: open, check, lose, return, retire | 250 |
| `mneme/src/roots/place.rs` | name rules, overlap key, folder identity | 120 |
| `mneme/src/roots/config_file.rs` | `toml_edit` changes of one `[[roots]]` entry | 220 |
| `mneme/src/index/open.rs` | open, create, verify, classify, move aside | 220 |
| `mneme/src/mcp/root_tools.rs` | `impl ServerState`: `list_roots`, `add_root`, `remove_root`, `root_config`, `reindex`, `status`, `index_delete` | 320 |

`IndexManager`, `store/roots.rs` (`RootRegistry`) and `config::save` are deleted. `mcp/mod.rs` loses about 350 lines.

### Types

```rust
// roots/mod.rs — the named constants, one commented block
pub const START_WAIT: Duration = Duration::from_secs(5);         // start waits this long for all roots together
pub const CHECK_INTERVAL: Duration = Duration::from_secs(5);     // folder check of a ready or unavailable root
pub const NO_INDEX_RETRY: Duration = Duration::from_secs(30);    // next try to open a database that did not open
pub const STARTUP_PASS_DELAY: Duration = Duration::from_secs(5); // first indexing pass after start (was RECONCILE_DELAY)
pub const PASS_STOP_WAIT: Duration = Duration::from_secs(10);    // longest wait for a cancelled pass

#[derive(Clone, Copy)] pub struct Timing { pub start_wait, pub check, pub no_index_retry, pub startup_pass_delay, pub pass_stop_wait } // Default
pub enum RootsMode {
    Serve,   // threads stay: watch, check, retry, first pass
    Index,   // open each index once; no watcher, no checks, no pass; wait for all (CLI reindex, search)
    Folders, // check folders only; never touches `.mneme` (CLI status, DocumentStore::from_roots)
}
pub struct RootsOptions {
    pub config_path: Option<PathBuf>, // None: nothing is written
    pub roots: Vec<RootConfig>,
    pub model: ModelConfig,
    pub mode: RootsMode,
    pub timing: Timing,
    pub embed: (EmbedWorker, EmbedHandle), // tests pass EmbedWorker::start_with(..)
    pub notifier: Option<WatchNotifier>,
}

pub struct Roots {
    list: RwLock<Vec<Arc<Root>>>, // config order; held only to clone, push, remove
    ops: Mutex<()>,               // serialises add / remove / set_filters and the config file
    adds: Mutex<()>,              // one `add` at a time, held across its disk work (never taken by remove or set_filters)
    config: Option<ConfigFile>,
    ctx: Arc<RootContext>,
}
impl Roots {
    pub fn open(options: RootsOptions) -> Arc<Self>;                       // never fails because of a root
    pub fn all(&self) -> Vec<Arc<Root>>;
    pub fn get(&self, name: &str) -> Result<Arc<Root>>;                    // UnknownRoot
    pub fn add(self: &Arc<Self>, folder: PathBuf, name: Option<String>) -> Result<Arc<Root>>;
    pub fn remove(&self, name: &str) -> Result<()>;
    pub fn set_filters(&self, name: &str, include: Option<Vec<String>>, ignore: Option<Vec<String>>) -> Result<RootConfig>;
    pub fn reindex(&self, name: &str, cancel: CancellationToken, on_progress: impl FnMut(&ReindexProgress)) -> Result<ReconcileStats>;
    pub fn embed_handle(&self) -> EmbedHandle;
    pub fn check_now(&self, name: &str) -> Result<()>;                     // one `check` of one root (tests)
    pub fn shutdown(&self);                                                // also called by Drop
}

// roots/root.rs
pub(crate) struct RootContext {
    model: ModelConfig, mode: RootsMode, timing: Timing,
    embed: EmbedHandle, _worker: EmbedWorker,
    jobs: Arc<JobManager>, cancel: CancellationToken, notifier: Option<WatchNotifier>,
}
pub enum RootState { Opening, Ready { index: Arc<RootIndex>, watcher: Option<RootWatcher> }, NoIndex(String), Unavailable(String) }
pub enum RootStateKind { Ready, Opening, NoIndex, Unavailable }          // as_str(): "ready" "opening" "noIndex" "unavailable"
pub struct Root {
    id: u64,                             // unique in the process: key of the job manager
    name: String,
    folder: PathBuf,                     // as written in the config
    filters: RwLock<(Vec<String>, Vec<String>)>,
    state: Mutex<RootState>,             // held only to read or swap, never during disk work
    note: Mutex<Option<String>>,         // problem of a Ready root (not watched, index read failed)
    place: RwLock<Option<PathBuf>>,      // overlap key of the canonical folder, from the last good check
    identity: Mutex<Identity>,           // { id: Option<FileId>, reopened_for_id: bool, unstable: bool }
    opening: Mutex<()>,                  // one open attempt at a time (thread and `reindex`)
    pub(crate) edits: Mutex<()>,         // taken by US-2559 only
    cancel: CancellationToken,           // child of ctx.cancel; cancelled by remove and shutdown
    wake: crossbeam_channel::Sender<()>, // wakes the root's thread
    ctx: Arc<RootContext>,
}
impl Root {
    pub fn name(&self) -> &str;
    pub fn config(&self) -> RootConfig;                   // name, folder, current filters; no disk
    pub fn folder(&self) -> Result<PathBuf>;              // Ready or NoIndex; else RootUnavailable
    pub fn index(&self) -> Result<Arc<RootIndex>>;        // Ready; else RootUnavailable or RootNoIndex
    pub fn state(&self) -> (RootStateKind, Option<String>); // no disk; `note` is the error of a Ready root
    pub fn progress(&self) -> Option<ReindexProgress>;
    pub fn request_pass(self: &Arc<Self>);                // spawns a thread that calls `reconcile`
    pub fn reconcile(&self);                              // jobs.reconcile_coalesced(self), on the calling thread
}
```

`error.rs` gets `RootUnavailable { name, reason }` ("root 'x' is unavailable: …") and `RootNoIndex { name, reason }` ("root 'x' has no index: …").

**No cycle.** `Roots → Root → state → RootWatcher → closure → Weak<Root>`. `RootContext` and `JobManager` hold no `Root`. A root's
thread holds
`Weak<Roots>`, `Arc<Root>` and the wake receiver; pass threads hold `Arc<Root>`. So `Drop for Roots` can end everything.

**Locks.** `list`, `state`, `filters`, `place`, `note`, `identity` are held for a clone or a swap only. An old state's watcher and index are
dropped **after** the `state` lock is released. No disk access of a root happens under `list`, `state` or `ops` (the config file is not a root).

### Registration (in `Roots::open`, no disk access)

In config order: trim the name. A name seen before is logged and **not registered** (the entry stays in the file). A name that is empty or has
`/`, `\` or whitespace is registered as `Unavailable` (so `remove_root` can remove it) and gets no thread. Then one thread per root
(`mneme-root-<name>`), and `open` waits for each thread's first decision: at most `timing.start_wait` in `Serve`, without limit in the other modes.
A root that is not decided stays `Opening`.

### Overlap (`place.rs`)

`place_key(path)`: strip `\\?\` / `\\?\UNC\`, lower-case on Windows. A root's key is its canonical folder when known (`place`), else
`std::path::absolute(folder)`. Two roots overlap when one key `starts_with` the other. A root is compared only with roots **earlier** in the list
that have a valid name, using cached keys: a missing or dead folder of another root is never read and never makes the check fail. Every check
round repeats the test, so a link overlap that two parallel openings missed is found within one interval and the later root loses.

### The life of a root (`lifecycle.rs`)

`open_once(root)`, under `opening`; each failure sets the state and returns:

1. `std::fs::metadata(folder)`: `NotFound` → `Unavailable("folder does not exist: <folder>")`; another error → `Unavailable("folder cannot be
   opened: <folder>: <error>")`; not a directory → `Unavailable("<folder> is not a folder")`. `check` uses the same function (in `place.rs`).
2. `canonicalize`, publish `place`; overlap → `Unavailable("folder overlaps root '<n>'")`.
3. `Folders` mode: `NoIndex("index not opened")`, done.
4. Remember `get_file_id(folder)` (`None` if the call fails).
5. `RootIndex::open_or_create` → error → if the folder is gone `Unavailable`, else `NoIndex(error)`.
6. Under `state`: if `root.cancel` is cancelled, drop the new index; else `Ready { index, watcher: None }`.

The thread:

1. `open_once`, report the decision. Modes other than `Serve`: exit.
2. If `Ready`: start the watcher (no lock held; it may walk for a long time), then store it only if the state is still `Ready` with the same
   `Arc` (`Arc::ptr_eq`) and not cancelled, else `stop()` it. A start error leaves the root `Ready` with `note = "not watched: …"`; the next
   check tries again.
3. Wait what is left of `startup_pass_delay` (counted from `Roots::open`), on the wake channel; then `request_pass()`.
4. Loop: wait on the wake channel with the interval of the state (`check`, or `no_index_retry` for `NoIndex`); leave when cancelled; run `check`.

`check(root)` (tests call it through `Roots::check_now`):

| State | Test | Action |
|-------|------|--------|
| Ready | folder is not a directory, or overlap | **lose**, `Unavailable` |
| Ready | the folder id differs (see below), or `index.db_path()` does not exist | **lose** to `Opening`, then open again |
| Ready | no watcher | start it, then `request_pass` |
| NoIndex | — | `open_once`; if `Ready`: watcher, pass |
| Unavailable | folder is a directory and no overlap | `open_once`; if `Ready` or `NoIndex` as above |

**Folder id.** It counts only when both ids are `Some` and `unstable` is false; the reopen it causes sets `reopened_for_id`. If the id differs
again at the next check (some network shares have no stable id), set `unstable`, log once and stop using the id for this root. A check with an
equal id clears `reopened_for_id`.

**lose** (in this order): swap the state (new calls get the reason at once); `watcher.stop()`; `jobs.cancel_and_wait(id, pass_stop_wait)`; drop
the index. The database closes when the last `Arc<RootIndex>` goes: the running pass, a tool call that is searching or indexing, and nothing
else (the watcher closure holds only `Weak<Root>`). Clear `note` and the stored id (the two flags stay).

A state change is logged once (`warn` when it gets worse, `info` when it is ready again): compare with the last logged kind and reason. After
start, a change to or from `Unavailable` sends `resources/list_changed`.

Every swap of `state` (lose, open, watcher store) checks `root.cancel` under the state lock, so a removed root never becomes `Opening` or `Ready`.

**Retire** (remove, shutdown): cancel `root.cancel`, send on `wake`, swap the state to `Unavailable("root removed")`, stop the watcher. Threads
are never joined: a thread blocked on a dead share ends when the call returns, sees `cancel`, and drops what it opened.

### The database (`index/open.rs`)

`IndexDb::open_or_create(name, folder, model)` keeps its signature (tests and `RootIndex` use it).

1. `ensure_mneme_dir`, create the model folder, `Connection::open`.
2. `PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`
3. Count `type='table'` in `sqlite_master`. Zero → `BEGIN IMMEDIATE`, count again (another process), then `SCHEMA_SQL`, `chunks_vec` and the four
   `meta` rows, `COMMIT`. A kill at any point leaves a file with no tables, which counts as new.
4. Else verify: tables `documents`, `doc_tags`, `chunks`, `chunks_fts`, `chunks_vec`, `meta`; the keys `model`, `precision`, `dims`,
   `schema_version`; `schema_version == SCHEMA_VERSION`. Indexes are not required. Nothing is written, so an intact database of today is unchanged.

**Damaged** = error code `DatabaseCorrupt` or `NotADatabase` from any of steps 1–4 (extended codes included); or a verify failure (missing table,
missing or non-text `meta` value, other version). **Everything else** (`DatabaseBusy`, `DatabaseLocked`, `CannotOpen`, `ReadOnly`,
`PermissionDenied`, `SystemIoFailure`, `DiskFull`, `SQLITE_ERROR`, any `std::io` error) is returned as it is and nothing is moved.

```rust
enum OpenFailure { Damaged(String), Other(MnemeError) }
fn try_open(path: &Path, model: &ModelConfig) -> std::result::Result<Connection, OpenFailure>;
fn move_aside(db: &Path) -> Result<()>; // the connection is already dropped
```

- `move_aside`: stamp `%Y%m%dT%H%M%SZ` (add `-2`, `-3` … if taken). Rename `index-v2.db` to `index-v2.db.<stamp>.bad` first; if that fails
  (in use), return the error. Then `-wal` and `-shm` to `index-v2.db-wal.<stamp>.bad` and `…-shm.<stamp>.bad`.
- Limit: the new set and **one older** set. Older sets of the same database name are removed, with a log line for each.
- No loop: one move per call, then one more `try_open`; and a process-wide set of paths already moved aside — a path damaged a second time is
  returned as `Schema` error (root `NoIndex`), not moved.
- `meta()`: only `QueryReturnedNoRows` is "missing meta key"; other SQLite errors are returned as `MnemeError::Sqlite`.

### add_root and remove_root

```rust
// Before (mcp/mod.rs): registry_mut().add(..)?; index.add_root(..)?; spawn_reconcile(); persist_roots(&st)?;
// After (Roots::add):
let root_cfg = check(folder, name)?;     // name valid and free; folder is a directory; canonicalize; no overlap (memory only)
let _adds = self.adds.lock();             // held to the end, so `undo` cannot delete what another add uses
let had_mneme = folder.join(".mneme").exists();
let index = RootIndex::open_or_create(..).map_err(|e| { undo(); e })?;   // no lock held
let _ops = self.ops.lock();
recheck_name_and_overlap()?;             // failure: drop(index), undo()
self.config.add(&root_cfg)?;             // failure: drop(index), undo(); the file is unchanged
self.list.push(root);                    // state Ready { index, watcher: None }
spawn_root_thread(root);                 // starts at step 2: watcher, then pass (no startup delay)
```

`undo()` removes `.mneme` only when `had_mneme` was false, and runs only while `adds` is held: a second add of the same folder waits, then fails on
the overlap or name check before it opens anything. A watcher that does not start no longer fails the add.

`remove`, under `ops`: find the root; `config.remove(name)` (failure: nothing changes); take it out of `list`; retire it; release `ops`; then
`jobs.cancel_and_wait`, `jobs.forget`, drop the index, and delete `.mneme` with the existing `remove_dir_all_retry` (moved to `roots/`).

| State at removal | `.mneme` |
|------------------|----------|
| `Ready`, `NoIndex` | deleted; a failure is logged, the root is removed anyway |
| `Ready`, but the pass did not stop in `pass_stop_wait` | kept, logged |
| `Unavailable` | kept: the folder can belong to another root |
| `Opening` | kept: it was not opened yet; the thread drops what it opens |

`set_filters`, under `ops`: merge with the current lists, `validate_filters` (no disk), write the file, store the lists, then `request_pass()` if
`Ready`. It works in every state. The watcher is **not** restarted: it has no copy of the filters.

### Config file (`config_file.rs`)

```rust
pub(crate) struct ConfigFile { path: PathBuf }
impl ConfigFile {
    fn add(&self, root: &RootConfig) -> Result<()>;      // name, folder, include, ignore
    fn remove(&self, name: &str) -> Result<()>;
    fn set_filters(&self, name: &str, include: &[String], ignore: &[String]) -> Result<()>;
}
```

One private `edit(|doc: &mut DocumentMut|)`: read (`NotFound` → empty text; another error → return it); remember BOM and whether the text has
`\r\n`; strip the BOM; parse (error → `MnemeError::Config`, the file is not written); change; to string; restore `\r\n`
(`replace("\r\n", "\n").replace('\n', "\r\n")`) and the BOM; create the parent folder; `config::write_file(path, text)` (`std::fs::write`;
**US-2559 replaces the body of this one function**).

- The entry is the first whose `name`, trimmed, equals the root's name, in `[[roots]]` (`ArrayOfTables`) or inline `roots = [{…}]`.
- Add: no `roots` key, or `roots = []` (what today's writer leaves with no roots) → `[[roots]]`; move a comment above the old key to the first
  table. A non-empty inline array gets an inline table. Any other type of `roots` is a `Config` error.
- Remove from `[[roots]]`: comment lines above the entry that a blank line separates from it (for example the file header) move to the next entry,
  or to the document's trailing text. Comments directly above the entry go with it.
- An entry that is not in the file (from `MNEME_ROOTS`): remove and filter changes log a warning and succeed.
- Untouched entries keep their exact spelling. Today's writer (`toml::to_string_pretty`) writes Windows paths as literal strings
  (`'C:\…'`), which `toml_edit` keeps.
- `Cargo.toml`: `toml_edit = "0.22"`. It resolves to the locked 0.22.27 with `--offline`; `Cargo.lock` gains one dependency line.

### Jobs, watcher, store

`JobManager` stays, is crate-internal, and is keyed by `Root::id`, so a removed root's thread cannot take the job of a new root of the same name.
`indexer` still exports `Phase` and `ReindexProgress`. `reconcile_job` does not change.

```rust
pub(crate) fn reconcile_blocking(&self, root: &Root, cancel: CancellationToken, on_progress) -> Result<ReconcileStats>;
pub(crate) fn reconcile_coalesced(&self, root: &Root);
pub(crate) fn cancel_and_wait(&self, id: u64, limit: Duration) -> bool; // try_lock poll; does not remove the job
pub(crate) fn progress_for(&self, id: u64) -> Option<ReindexProgress>;
pub(crate) fn forget(&self, id: u64);
// Before: the loop repeats with the `cfg` it was started with.
// After, inside each iteration, with the run lock held and the token stored:
let Ok(index) = root.index() else { break };
let cfg = root.config();
reconcile_job(&index, &cfg, &root.ctx.embed, &token, &job.progress, &mut noop)
```

The token of a coalesced pass is `root.cancel.child_token()`. A blocking pass uses a child of the caller's token; `cancel_and_wait` cancels it.

`RootWatcher::start(root: &Arc<Root>, folder: &Path) -> Result<Self>` and `fn stop(self)` (`Debouncer::stop`). The closure holds `Weak<Root>`,
the folder, the name and the notifier; it sends the notices as today and calls `root.request_pass()` in place of the pass itself. So `stop()`
never waits for a pass.

`DocumentStore { roots: Arc<Roots> }` with `new(roots)`; `from_roots(configs)` stays (a `Folders` registry, no config file). `resolve` uses
`roots.get(name)?.folder()?`. A named scope that is unavailable is an error; a scope without a root skips roots whose `folder()` is an error, and
a root whose walk fails while its folder is no longer a directory. `walk.rs` still takes `&RootConfig` (`root.config()`).

### `main.rs`

| Command | Roots | Bad root |
|---------|-------|----------|
| `model-update`, `embed` | none (no `DocumentStore::open`) | not affected |
| `serve` | `ServerState::new` (`Serve`) | served as a state |
| `watch` | `Serve`, no notifier; `park()` | logged, retried |
| `reindex [path]` | `Index`; `roots.reindex` per target | one named: `error: root 'x' is unavailable: …`, exit 1. All: the good ones run, each bad one prints its reason, exit 1 |
| `search` | `Index` | skipped, one stderr line each |
| `status` | `Folders` | the row shows the reason in place of the file count; exit 0 |

`ServerState::new(cfg, config_path)` keeps its signature (add `with_timing` for tests). `ServerState` holds `roots`, `store: DocumentStore`
(no `RwLock`), `model`, `embed`; the fields `index`, `config`, `config_path`, `jobs` go.

### MCP answers

- `StatusRoot` and `RootInfo` get `state: String` and `error: Option<String>` (skipped when `None`). `list_roots` reads memory only.
- `status`: state from memory. Only a `Ready` root is read for `docCount`, meta and size; if that read fails, that row gets `error` and zeros, and
  the call succeeds. Other states: zeros and empty strings.
- `reindex`: a root that is not `Ready` is opened at once (`opening.try_lock`; busy → "root 'x' is still opening"). One named root that stays
  bad: the error. All roots: its row has zero counts and a new `error` field.
- `search`, `tags`, `timeline`: named root → `root.index()?`; all roots → skip. `search` adds to `note`
  `not searched: <name> (<reason>); …`, joined with the no-model note by `; `.
- `glob`, `tree`, `grep`: named `Unavailable` root → error; all → skip; `NoIndex` is served. `grep` with `tags` or `dateRange` needs the index:
  named → error, all → that root has no matches.
- `read`, `write`, `edit`, `delete`, `rename`, `mkdir`, `upload`, `resources/read`: need `folder()`. The index follow-up (`index_if_indexable`,
  row delete, `reconcile_root_now`) does nothing when `root.index()` is an error: the file operation succeeded.
- `root_config` and `remove_root` work in every state. `index_delete` needs `folder()`.

Text changes in `mcp/server.rs` tool descriptions:

- `list_roots`: "List registered roots with their state (ready, opening, noIndex, unavailable) and, when not ready, the reason."
- `status`: add "Each root has `state` and, when something is wrong, `error`."
- `remove_root`: "Remove a root by name. Works also for a root that is not ready. Its .mneme index folder is deleted,
  but not for an unavailable root."
- `search`: add "Roots that cannot be searched are named in `note`." `reindex`: add "A root that is not ready is opened again first."
- `add_root`: add "If it fails, nothing is registered."

`mneme/assets/wiki-guide.md`: under "Tools → Management" change the `add_root` / `remove_root` / `list_roots`, `reindex` and `status` lines the same
way, and add a short "Root states" paragraph: `unavailable` (folder missing, invalid name or overlap: no tool serves it), `noIndex` (files work,
search does not), `opening`; Mneme retries by itself; a damaged index is renamed to `*.bad` and rebuilt.

`mneme/README.md`: "Module layout" (add `roots/`, `index/open.rs`, `mcp/root_tools.rs`; remove `store/roots.rs`, `IndexManager`, "save"),
"Index layout" (`.bad` files and their limit), one sentence on root states under "MCP surface".

## What this task does for NAT-B8 and NAT-B15

| Finding | Removed by this design | Stays for roadmap item 1.1 |
|---------|------------------------|----------------------------|
| B8 (filters lost) | each pass reads the current filters, so the repeat pass uses the new ones | the running pass is not cancelled; a filter set during an explicit `reindex` waits for the next change (NAT-B9) |
| B15 (start walks every file) | `watch()` runs on the root's thread after `Ready`: not before the port opens, not inside `add_root` | the walk itself (`FileIdMap`, `node_modules`, links); use `NoCache` |

## Implementation Plan

- [x] 1. `Cargo.toml`: `toml_edit`; `error.rs`: two variants; `lib.rs`: `pub mod roots;`; `config.rs`: replace `save` with `write_file`.
- [x] 2. `index/open.rs`; `IndexDb::open_or_create` calls it; fix `meta()`.
- [x] 3. `roots/place.rs`, `roots/config_file.rs`.
- [x] 4. `indexer/job.rs` signatures and the per-pass config read; `watcher/mod.rs`.
- [x] 5. `roots/root.rs`, `lifecycle.rs`, `mod.rs`; delete `IndexManager`, `RECONCILE_DELAY`, `store/roots.rs`.
- [x] 6. `store/mod.rs` on `Arc<Roots>`.
- [x] 7. `mcp/mod.rs`, `mcp/root_tools.rs`, `results.rs`, `server.rs`; `main.rs`.
- [x] 8. Tests (below), then `cargo build --manifest-path mneme/Cargo.toml --offline` without warnings.
- [x] 9. `wiki-guide.md`, `README.md`, comments that name `IndexManager` (`embed/mod.rs`, `index/pool.rs`).

## Tests

Short intervals come from `Timing`; `Roots::check_now` triggers a check. No test waits `CHECK_INTERVAL`, `NO_INDEX_RETRY` or `STARTUP_PASS_DELAY`.
Every destructive case uses a folder under `CARGO_TARGET_TMPDIR`.

**Changed** (their API goes away):

| Test | Change |
|------|--------|
| `document_store.rs` `root_add_invariants`, `invalid_root_name_rejected` | use `Roots::add` (`Index` mode, no config file) |
| `indexer.rs` `watcher_reconciles_on_add_edit_delete` | `Roots` in `Serve`, pass delay 0; `roots.get("wiki")?.index()` |
| `subscriptions.rs` `watcher_emits_resource_updated_and_list_changed` | same, with the notifier |
| `concurrency.rs` `blocking_reconcile_…`, `cancelled_reconcile_…`, `coalesced_reconcile_…`, `real_reindex_…` (ignored) | `Index` mode; `roots.reindex`, `root.reconcile()`, `root.progress()` |
| `index.rs` `schema_version_mismatch_is_an_error` | becomes `wrong_schema_version_is_moved_aside_and_rebuilt` |

`tests/mcp.rs` compiles unchanged and must pass where run.

**New** (`mneme/tests/roots.rs`, database cases in `index.rs`):

| Name | Proves |
|------|--------|
| `missing_folder_at_start_keeps_other_roots` | state `unavailable` with reason; other root searches; `search` note names it; `remove_root` works and leaves the folder alone |
| `intact_database_of_today_keeps_its_rows` | build with today's steps (`SCHEMA_SQL` + `chunks_vec` + meta by plain SQL), insert a row, open: row is there, no `.bad` |
| `garbage_database_is_moved_aside_and_rebuilt` | new database, one `.bad` set |
| `cut_creation_is_moved_aside_and_rebuilt` | `SCHEMA_SQL` only, no `meta` rows |
| `wrong_schema_version_is_moved_aside_and_rebuilt` | replaces the old test |
| `zero_byte_database_is_new` | no `.bad` |
| `only_one_older_bad_set_is_kept` | two planted old sets plus a damage → two sets |
| `locked_database_is_not_moved_and_gets_ready_when_free` | holder with `locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT` → `noIndex`, `read` works, no `.bad`; drop → `ready` |
| `failed_add_leaves_nothing` | a folder at the database path: `add_root` fails; list and file unchanged; a second add gives the same error, not "exists" |
| `bad_entry_and_comments_stay_in_config` | two roots, one missing: add, filter change, remove; header, comments, unknown key, `[model]`, CRLF, bad entry unchanged |
| `inline_roots_array_is_edited` | `roots = [{…}]` |
| `repeated_name_keeps_the_first` | one root served, both entries stay |
| `vanished_folder_returns_and_is_watched` | the root is a junction (`cmd /c mklink /J`) on Windows, a symlink elsewhere: remove the link → `unavailable`; recreate → `ready`, a new file is indexed |
| `retargeted_folder_is_opened_again` | point the link at another folder: the index shows that folder's documents |
| `filters_set_during_a_pass_are_used_by_the_repeat` | an `Embedder` that blocks on a channel holds the pass; `set_filters`; release; dropped documents leave the index |

## Deviations made in implementation

- `tests/mcp.rs` did not stay unchanged: its `setup` passed the root in memory without writing the file, and
  filter changes now only edit an entry that the file holds. `setup` writes that entry.
- `start_watcher` holds the index weakly while the watcher walks, so a removal can close the database.
- `remove` also waits (at most `pass_stop_wait`) for a running open attempt before it deletes `.mneme`, so a
  retry cannot create the folder again. If the wait ends first, the folder is kept and logged.
- Names with control characters are invalid too (a NUL cannot name a thread).
- `Root` also keeps the last logged state (`logged`) to log each change once.
- A lost and reopened root (other folder behind the path) logs one info line; it sends no `list_changed`.
- The config file is not rewritten when a change leaves its text the same.
- Not run: `real_reindex_is_cancellable_completable_and_reads_stay_responsive` (needs the model).

## Concerns (decided)

- **Damage that opens** (for example a file cut by 1 byte, or a bad data page) is not rebuilt: queries fail, `status` shows the error for that
  root, and remove + add rebuilds it. A full `quick_check` at every start is too slow.
- **Windows:** a root folder with an open database cannot be renamed or deleted from outside. "Disappears" means a lost drive or share, or a link.
- **A short share outage** (less than one check interval) can end the watch without a trace; the folder looks unchanged, so it is not restarted
  until the next restart. `reindex` still brings the index up to date.
- **File ids on some network shares** are not stable: one extra reopen, then the id is ignored for that root and only the folder is checked.
- **`status` reads the database of a ready root** for `docCount`. On a share that just died it can block until the check drops the index.
- **`.bad` limit** is two sets (the new one and one older), which is the meaning of "one older `.bad` is kept".

## Acceptance Criteria

- [x] With one missing folder and one garbage database, `serve` prints the readiness line, the good root works, and the bad ones show their state.
- [x] An intact database of today opens with its rows: no `.bad`, no rebuild (test).
- [x] A locked database is never moved; the root is `noIndex` and its files can be read. A read-only database opens and is searched, as today (seen in a probe, no test).
- [x] A failed `add_root` leaves nothing in memory, in `mneme.toml`, or a `.mneme` folder that it created.
- [x] Add, remove and filter changes leave every other byte of `mneme.toml` (comments, unknown keys, bad entries, BOM, CRLF) as it was.
- [x] A lost folder becomes `unavailable`; when it is back it is indexed and watched again without a restart.
- [x] No root list or root config is held outside `Roots`; the crate builds offline without warnings; the tests above pass.

## Files Changed

| File | Change |
|------|--------|
| `mneme/Cargo.toml`, `mneme/Cargo.lock` | `toml_edit` |
| `mneme/src/roots/{mod,root,lifecycle,place,config_file}.rs` | new |
| `mneme/src/index/open.rs` | new |
| `mneme/src/index/mod.rs` | `open_or_create` uses `open.rs`; `meta()` errors |
| `mneme/src/indexer/mod.rs` | `IndexManager`, `RECONCILE_DELAY` removed |
| `mneme/src/indexer/job.rs` | keyed by root id; config and index read per pass |
| `mneme/src/watcher/mod.rs` | `Weak<Root>`, `stop()`, pass requested |
| `mneme/src/store/mod.rs`, `store/roots.rs` | uses `Roots`; `roots.rs` deleted |
| `mneme/src/mcp/{mod,server,results}.rs`, `mcp/root_tools.rs` | root tools moved; states; descriptions |
| `mneme/src/{main,config,error,lib}.rs` | per-command roots; `write_file`; variants |
| `mneme/src/embed/mod.rs`, `index/pool.rs` | comments only |
| `mneme/tests/{roots,index,document_store,indexer,concurrency,subscriptions}.rs` | as listed |
| `mneme/README.md`, `mneme/assets/wiki-guide.md` | as listed |

**No change:** `markdown/`, `model/`, `embed/worker.rs`, `index/{schema,path,vector}.rs`, `store/{address,edit,glob,grep,walk}.rs`, `mcp/{params,subscriptions}.rs`,
`tests/{embed,hybrid_search,index_search,mcp,model}.rs`, `mneme.example.toml`, and all TypeScript (US-2560).

**Left to US-2559:** addresses, atomic writes (`config::write_file` and documents), the use of `Root.edits`, encodings, `delete` of a bare root.
