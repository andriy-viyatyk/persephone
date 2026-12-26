# US-2562: Mneme — one indexing worker per root

**Epic:** [EPIC-274](../../epics/EPIC-274.md) (the Design section "US-2562" is binding).
**Findings:** NAT-3, NAT-B8, B9, B11, B13 ([12 Native Rust crates](../../reviews/code-review-2026-12-24/12-native-crates.md)).
**Order:** after [US-2561](../US-2561-mneme-scoped-walks/README.md) (it gives `walk_index`, `IndexWalk` and `keeps_row`, see its
"Contract with US-2562"), before [US-2563](../US-2563-mneme-model-lifecycle/README.md). [US-2564](../US-2564-mneme-client-status/README.md)
reads the new status fields. Line numbers and "today" below mean the code before US-2561.

## Goal

Each root has at most one indexing thread, and everything else only asks it. Text search is current while embedding runs, no request is lost,
one bad document costs only itself, and a finished file operation is never reported as failed because of the index. `serve` ends at Ctrl-C.

## Background

### What is true today (checked in the code)

| Claim | Where | Result |
|---|---|---|
| NAT-B8: a filter set during a pass is lost | `indexer/job.rs` `reconcile_coalesced`, `reconcile_blocking` | True for an explicit `reindex` (its pass never reads `rerun`). The coalesced path re-reads the config on a rerun, but cancels nothing. |
| NAT-B9: changes during `reindex` are not indexed | `job.rs` | True. The small gap between reading `rerun` and releasing `run_lock` is also real. |
| NAT-B11: a finished operation answers with an error | `mcp/mod.rs` `index_if_indexable`, `reconcile_root_now` | True for write, edit, folder delete, folder rename, moves. |
| NAT-B13: one batch per document, one error stops the root | `indexer/mod.rs` `reconcile_job` (`emb.embed_passages(..)?`) | True. |
| SQLite reuses a chunk id | `index/schema.rs`: `chunks.id INTEGER PRIMARY KEY` | True, measured: delete the largest id, insert, same id. `documents.id` too. |
| A cancelled `remove` can keep `.mneme` | `JobManager::cancel_and_wait` | True: a pass that waits for a vector does not look at its token, so `remove` waits 10 s and keeps the folder. |

Three facts that the review does not have:

1. **`doc_has_vectors` is very slow on `vec0`.** A lookup by `rowid` reads the vector. Measured in a release build with 2000 documents,
   8000 chunks: "chunks without vectors" with `NOT EXISTS` or `LEFT JOIN` on `chunks_vec` takes **5.9 s**; `NOT IN (SELECT rowid FROM chunks_vec)`
   2.9 ms; `NOT EXISTS` on the shadow table `chunks_vec_rowids` **1.4 ms**. Today's scan calls `doc_has_vectors` for every unchanged file.
2. **A locked index does not wait.** `index/open.rs` sets `busy_timeout=5000`, but `upsert_document` and `delete_document` use
   `unchecked_transaction` (deferred) and read first; SQLite then returns `SQLITE_BUSY` at once (measured: under 0.1 ms). `BEGIN IMMEDIATE`
   does use the busy handler (measured with a 1 s timeout: fails after 1.15 s).
3. **`serve` does not end at Ctrl-C while a client is connected.** `serve` never cancels `StreamableHttpServerConfig::cancellation_token`, so the
   client's open SSE stream keeps `axum`'s graceful shutdown waiting. After that, dropping the tokio runtime waits without a limit for
   `spawn_blocking` work, such as a `reindex` that embeds for hours (from the `rmcp` 1.7, `axum` and `tokio` sources; not run).

Deleting one present vector takes about 0.4 to 1.5 ms, so the rows of 1000 documents take seconds: the 2 s limit for a folder delete is needed.

## Design

Owners: the worker, its state and the tuning constants are in `indexer/job.rs`; the scan is in `indexer/mod.rs`; SQL is in `index/mod.rs`;
what a file operation does to the index is in the new `mcp/index_follow.rs`.

### 1. State and lock (`indexer/job.rs`)

`JobManager`, `RootContext.jobs` and the run lock go away. `Root` gets the field `pub(crate) job: IndexJob`.

```rust
// Tuning.
const PASSAGE_BATCH: usize = 8;                        // chunks in one embed job
const ENGINE_FAILURES: usize = 5;                      // documents in a row
const WAIT_TICK: Duration = Duration::from_millis(200);
const MAX_RESCAN_WAIT: Duration = Duration::from_secs(10); // most embedding time before a waiting scan

#[derive(Default)]
pub(crate) struct IndexJob {
    state: Mutex<JobState>,
    idle: Condvar,                                     // `running` became false
}

#[derive(Default)]
struct JobState {
    running: bool,                                     // the thread exists
    background: bool,                                  // a scan was asked without a waiter
    owes_scan: bool,                                   // the running pass took such a request and has not scanned yet
    current: Vec<Waiter>,                              // served by the running pass
    next: Vec<Waiter>,                                 // served by the next scan
    first: HashSet<String>,                            // documents to embed first, not yet taken by a pass
    token: CancellationToken,                          // of the running pass
    failed: HashMap<String, Failure>,                  // documents not to embed again
    progress: Option<ReindexProgress>,
    retry_at: Option<Instant>,                         // a pass with problems is asked again then
    retry_delay: Duration,                             // zero: no problem yet
}

struct Waiter { id: u64, scanned: bool, stats: ReconcileStats, reply: crossbeam_channel::Sender<Result<ReconcileStats>> } // bounded(1)
struct Failure { hash: String, reason: String }        // `hash`: documents.content_hash at the failure

impl JobState {
    fn scan_wanted(&self) -> bool { self.background || !self.next.is_empty() }
    fn wanted(&self) -> bool { self.scan_wanted() || !self.first.is_empty() }   // is there a pass to run
}
```

There is no separate "requested" flag: a queued waiter is a request by itself, so cancelling it removes the request with it.

```rust
impl IndexJob {
    pub(crate) fn request(&self, root: &Arc<Root>);                       // background = true; start_if_idle
    pub(crate) fn embed_first(&self, root: &Arc<Root>, rel: &str);        // first.insert; start_if_idle. No scan asked
    pub(crate) fn restart(&self, root: &Arc<Root>);                       // filters changed
    pub(crate) fn request_and_wait(&self, root: &Arc<Root>, cancel: CancellationToken,
        on_progress: impl FnMut(&ReindexProgress)) -> Result<ReconcileStats>;
    pub(crate) fn stop(&self, name: &str, reason: &str);                  // lose, remove, shutdown; does not wait
    pub(crate) fn wait_idle(&self, limit: Duration) -> bool;              // idle.wait_timeout_while(running)
    pub(crate) fn retry_due(&self, now: Instant, first: Duration, max: Duration) -> bool;  // section 6
    pub(crate) fn progress(&self) -> Option<ReindexProgress>;
}
```

Every method locks `state` with `unwrap_or_else(PoisonError::into_inner)`. `request`, `embed_first`, `restart` and `request_and_wait` return at
once when `root.cancel.is_cancelled()` (checked under the lock; `request_and_wait` returns `root.unavailable("root removed")`).

- `start_if_idle(&mut JobState, root)`: nothing when `running`. Else `running = true` and spawn `mneme-index-<name>` with `run(Arc::clone(root))`
  **while the lock is held**. A spawn error sets `running = false`, `background = false`, answers every waiter with an error, and sets progress
  `Error` with the reason. The next request tries again.
- `restart`: `background = true`. Not running → `start_if_idle`. Running → move `current` to the front of `next`, reset each waiter's `scanned` and
  `stats`, `owes_scan = false`, `token.cancel()`. `Roots::set_filters` stores the filters **before** it calls `restart`, and a scan reads the config
  **after** its token exists, so no scan with old filters survives.
- `stop`: `background = owes_scan = false`, `retry_at = None`, clear `first`, answer all waiters in `current` and `next` with
  `RootUnavailable { name, reason }`, `token.cancel()`; when `running`, set the phase to `Cancelled`. `failed` stays.
- `request_and_wait`:
  1. `cancel` already cancelled: when not running set progress `Cancelled`, report it, return default stats.
  2. Under the lock: `failed.clear()`, push a `Waiter` to `next`, `start_if_idle`.
  3. Loop: `reply.recv_timeout(WAIT_TICK)`. A reply → report the current snapshot, return it. Then, if `cancel.is_cancelled()`: `leave(id)`; when it
     returns stats, report a snapshot with phase `Cancelled` and return `Ok(stats)`; when the waiter is not found, its reply is in the channel. Then
     report `progress` when it changed. `on_progress` runs on the caller's thread, without a lock. (The 5 s repeat is in `server.rs`, section 9.)
- `leave(id)`: in `next` → remove, nothing else. In `current` → remove; when `current` is now empty: if `owes_scan`, set `background = true` and
  `owes_scan = false`; `token.cancel()`; set the phase to `Cancelled`.

### 2. The thread

```rust
fn run(root: Arc<Root>) {
    let _guard = PanicGuard(&root);
    while let Some(start) = root.job.begin_pass(&root.cancel) {       // { token, scan: bool, first }
        let token = start.token.clone();
        if let Err(e) = pass(&root, start) {
            tracing::warn!(root = %root.name(), "indexing failed: {e}");
            root.job.fail(&token, &e, root.ctx.timing.pass_retry);
        }
    }
}
```

- `begin_pass`, one lock: not `wanted()` → `running = false`, `idle.notify_all()`, `None` (**the only normal exit**). Else a new
  `token = cancel.child_token()`, `scan = scan_wanted()`, `current.append(next)`, `owes_scan = take(background)`, `first = take(first)`. It does
  not touch `progress` (the scan sets `Scanning`; `errors` and `error` of the last snapshot are kept until a scan replaces them). It takes
  everything that made it `wanted()`, so a pass that fails, is cancelled or has no model cannot make the thread loop.
- **A pass without a scan** (`scan == false`) was asked by `embed_first` only: it embeds just the documents in `first` and leaves `errors`,
  `error` and the retry as they are. So a `write` on an idle root does not walk it. While a pass runs, `embed_first` only inserts: the
  watcher's request brings the next scan, which takes `first` and puts those documents in front; in a root without a watcher, `begin_pass`
  takes them after the queue ends.
- **A root that is not ready** is not a failed pass: when `root.index()` fails, `pass` answers the waiters in `current` with that error and
  returns `Ok`. No `Error` phase and no retry; the root's thread asks for a pass when the root is ready.
- `fail`: nothing when the token is cancelled. Else each waiter in `current` gets `MnemeError::Internal("indexing failed: {e}")`, the phase is
  `Error`, `error = e`, and a retry is planned.
- `PanicGuard::drop` acts only when `std::thread::panicking()`: `running = false`, `background = false`, answer all waiters with an error, phase
  `Error`, `notify_all`. A debug build unwinds and the next request starts a new thread; a release build aborts the process.

```rust
fn pass(root: &Root, start: PassStart) -> Result<()> {
    let PassStart { token, mut scan, mut first } = start;
    let index = match root.index() {                    // after the token exists; a local, dropped when `pass` returns
        Ok(index) => index,
        Err(e) => { job.not_ready(&token, &e); return Ok(()) }
    };
    let mut took = Duration::ZERO;
    let mut suspects = Vec::new();                      // failures in a row, not yet marked
    loop {
        if scan {
            let started = Instant::now();
            let cfg = root.config();                    // every scan reads the filters again
            let Some(done) = indexer::scan(&index, &cfg, &token, &mut |p| job.set_progress(&token, p))? else { return Ok(()) };
            took = started.elapsed();
            job.scan_done(&token, &done);
        }
        if emb.available() == Some(false) { job.finish(&token); return Ok(()) }   // US-2563: `!emb.available()`
        first.extend(job.take_first());
        // Without a scan the queue holds only the documents in `first`.
        let mut queue = job.queue(index.read(|db| db.docs_without_vectors())?, &suspects, &first, scan);
        let (embedding, mut batches) = (Instant::now(), 0);
        loop {
            if token.is_cancelled() { return Ok(()) }
            let Some(rel) = queue.front() else { job.commit(&mut suspects); job.finish(&token); return Ok(()) };
            // Fairness: at least one batch, and at least as long as the last scan took.
            if batches > 0 && embedding.elapsed() >= took.min(MAX_RESCAN_WAIT) && job.take_requests(&token) { scan = true; break }
            let chunks = index.read(|db| db.chunks_without_vectors(rel, PASSAGE_BATCH))?;
            if chunks.is_empty() { job.doc_done(&token, rel); queue.pop_front(); continue }
            match emb.embed_passages(&texts(&chunks), &token) {
                Ok(Some(v)) if v.len() == chunks.len() => { index.writer().write_chunk_vectors(&items(chunks, v))?; /* commit suspects */ }
                Ok(None) => { job.finish(&token); return Ok(()) }        // no model, or cancelled (finish does nothing then)
                Ok(Some(_)) | Err(_) => { /* push to suspects, pop the queue; the fifth: return Err */ }
            }
            batches += 1;
        }
    }
}
```

No "model absent" value is stored in the worker: `available()` is asked before each embedding phase.

- `set_progress` writes only while the token is not cancelled, so a stale write never replaces `Cancelled`.
- `scan_done`: adds the scan's counts to every waiter in `current` with `scanned == false`, sets it, `owes_scan = false`.
- `take_requests`: false when the token is cancelled or not `scan_wanted()` (`first` alone asks for no scan). Else `current.append(next)`, `owes_scan |= take(background)`; when a
  waiter joined, clear `suspects` (its `reindex` asked to try again). The outer loop then scans again with the same token.
- `queue`: the paths of `docs_without_vectors`, without those in `suspects` and those in `failed` with the same hash; the ones in the pass's
  `first` go to the front (stable sort). Without a scan, only those.
- `doc_done`: `vectorized += 1` for every scanned waiter.
- `finish`: nothing when the token is cancelled. Else plan or clear the retry (section 6), phase `Done` (`processed = scanned`, `total`), then
  send each waiter in `current` its stats, `owes_scan = false`. A request that arrived meanwhile is seen by `begin_pass`.
- Embedding progress: phase `Embedding`, `processed` / `total` are documents of the queue; a rescan starts them again.

**The stats of a waiter.** The scan counts (`scanned`, `indexed`, `refreshed`, `skipped`, `deleted`, scan `errors`) are those of the first
complete scan that started after it asked, so `scanned = indexed + refreshed + skipped + errors` still holds. `vectorized` (now: documents that got
vectors) and embed `errors` are counted over all embedding until no document is left, also after rescans. A filter change resets them.

**Why it is fair.** A change waits at most for the last scan time (never more than 10 s) plus one batch before its scan starts, so text search stays current. Every scan is
followed by at least one batch and by as much embedding time as the scan took, at most `MAX_RESCAN_WAIT` (10 s), so embedding always advances.
The cap is for a long first scan: after a 10-minute scan, a change from outside waits 10 s and a batch for its scan, not 10 minutes.

### 3. Races

| Case | What happens |
|---|---|
| Request while the thread ends | The thread ends only inside `begin_pass`, under the lock, with `wanted() == false`. A request before it is taken; one after it finds `running == false` and starts a thread. Never two, never lost. |
| `write` / `edit` on an idle root | A pass without a scan embeds that document. The watcher's request, 0.5 s later, is a normal pass. |
| Cancel of a queued waiter | Removed from `next`; `wanted()` follows. The running pass is not touched. |
| Two waiters, one cancels | The other stays in `current` or `next`; the token is not cancelled. |
| The last waiter of a pass cancels | The pass stops. A background request that it had not scanned is asked again. Vectors left over are made after the next request. |
| Filters change during a scan or a batch wait | Token cancelled, waiters to `next`, `begin_pass` scans with the new filters at once (no fairness wait). |
| Filters change during an explicit `reindex` | The same: the waiter moves to the new pass. |
| Root lost (`lose`) | `stop` + `wait_idle`: waiters get `RootUnavailable`, the scan stops at the next file, a batch wait within 50 ms. A later request fails at `root.index()` until the root is ready again. |
| `remove` | `root.cancel` (in `retire`) then `stop`: no new thread. `wait_idle`, then the index is dropped and `.mneme` deleted. |
| Shutdown | As `remove`, without waiting. |
| The thread does not stop in time (dead share) | `running` stays true, so there is no second thread. When it returns it sees its cancelled token; a newer request gets a new pass with a new index. |
| Spawn fails / panic | See section 2. |

**Closing the index.** `pass` holds its `Arc<RootIndex>` in a local, so the worker drops it when `pass` returns, or while a panic unwinds, in both
cases before `running` becomes false (`PanicGuard` is declared before the call, so it drops after it). `remove` and `lose` hold the other `Arc`,
taken from the root's state; after `wait_idle` their own thread drops it, which closes the database, and only then `remove` deletes `.mneme`
(Windows cannot delete an open file).

**Locks.** The job lock is a leaf: no other lock is taken and no disk work or embedding is done while it is held (thread spawn is the one call).
The worker takes, one at a time: the job lock; `Root.state` (in `root.index()`); a pooled reader; `RootIndex.writer`. It never takes `Root.edits`,
`Root.opening` or a lock of `Roots`, so `lose` (which holds `opening`) and `remove` (which holds nothing) can wait for it. The writer lock is held
over the read and the row write of one file in the scan, as today, never over an embed. No send under the job lock can block (each reply channel
has room for one).

### 4. The scan (`indexer/mod.rs`)

```rust
pub(crate) struct Scan { stats: ReconcileStats, total: usize, error: Option<String> }
/// `None`: cancelled.
pub(crate) fn scan(index: &RootIndex, cfg: &RootConfig, token: &CancellationToken,
    on_progress: &mut dyn FnMut(ReindexProgress)) -> Result<Option<Scan>>;
```

1. `let before: HashMap<String, DocState> = index.read(|db| db.doc_states())?;` **before the walk**.
2. `walk_index(cfg)?` gives `IndexWalk { files, temps, unreadable }`; `remove_stale_temps`; `errors` starts at the number of unreadable entries
   with `!gone`.
3. For each file: check the token; `let outcome = index_one(&index.writer(), &rel, &abs);` then `match outcome` (a guard in the scrutinee lives to
   the end of the `match`). `MnemeError::Io` with `NotFound` → not an error, remove `rel` from `present`. A busy or locked database ends the scan
   with `Err` (every further file would wait 5 s; the retry of section 6 takes over). Another error → count it, keep the row.
4. Sweep. A row is deleted only when all hold: it is in `before`; not in `present`; `!keeps_row(&unreadable, rel)`; the database file is visible (`index.db_path().exists()`, asked
   once before the sweep, not per row); and, under the writer lock, `doc_state(rel)` still equals the state in `before`. So a document written, renamed or changed during the scan
   keeps its row. Check the token per row.
5. `error` is `{rel}: {reason}` of the last file that failed, or of the first unreadable entry with `!gone` (the reason alone when it has no path).

`index_one(db, rel, abs)` and `reindex_file(db, rel, abs)` lose the `embedder` argument; `IndexOutcome::VectorBackfilled` goes away.

### 5. Writes and vectors (`index/mod.rs`)

The database file, the schema and `SCHEMA_VERSION` (2) do not change.

**Every write transaction is `BEGIN IMMEDIATE`** (`upsert_document`, `delete_document`, `write_chunk_vectors`, `delete_below`, `move_below`):

```rust
// before
let tx = self.conn.unchecked_transaction()?;
// after: a private `fn begin(&self) -> Result<Transaction<'_>>`
let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
```

So another process that holds the index is waited for up to `busy_timeout` (5 s). A file operation can then take up to about 10 s (its own wait
and a scan that holds the writer lock while it waits) and answers with the problem only after that.

```rust
pub fn doc_states(&self) -> Result<HashMap<String, DocState>>;
pub fn docs_without_vectors(&self) -> Result<Vec<(String, String)>>;          // (path, content_hash), by path
pub fn chunks_without_vectors(&self, rel: &str, limit: usize) -> Result<Vec<(i64, String)>>;  // by ordinal
pub fn write_chunk_vectors(&self, items: &[(i64, String, Vec<f32>)]) -> Result<()>;  // was (id, vector)
```

- "Without a vector" is `NOT EXISTS (SELECT 1 FROM chunks_vec_rowids r WHERE r.rowid = c.id)`. The shadow table is part of the database format of
  `sqlite-vec` 0.1; say so in a comment. `doc_has_vectors` becomes `chunks_without_vectors(rel, 1)?.is_empty()`; `chunk_texts_for` and
  `embed_document_chunks` are removed.
- `write_chunk_vectors`: inside its transaction, write an item only when `SELECT 1 FROM chunks WHERE id=?1 AND text=?2` finds it. The same id with
  the same text may take the vector: a vector depends only on the text.
- `upsert_document`: after each chunk insert, `DELETE FROM chunks_vec WHERE rowid=?1` (removes a vector left under a reused id; costs about 2 µs
  when there is none).

### 6. Failures and the retry

**A failed document and a failed engine.** An `Err` of `embed_passages` (or a wrong number of vectors) costs its document. A database error ends
the pass instead.

- `suspects` holds the distinct documents that failed in a row. A written batch commits them to `failed` and empties it; so does the end of the
  queue. They are left out of the queue, so none is tried twice in one pass.
- The fifth one: the pass returns `Err(MnemeError::Embed("five documents in a row failed: {reason}"))`; the five are dropped, not marked.
- `failed` is in memory: cleared by a restart of the service and by `request_and_wait`; an entry does not apply once the document's hash differs.
- A waiter's `errors` gets +1 per failed document.

**Retry.** A locked file, an unreadable folder or a busy index sends no file event when it is free again. So a pass that ended with `Err`, or whose
scan had `errors > 0`, is asked again by the root's thread. Refused documents do not count.

- In `fail`, and in `finish` when the last scan had errors: `if retry_at.is_none() { retry_at = now + max(retry_delay, pass_retry) }`.
  In `finish` without scan errors: `retry_at = None`, `retry_delay = 0`.
- `retry_due(now, pass_retry, max)`: true when `retry_at <= now`; then `retry_at = None` and `retry_delay = min(2 * max(retry_delay, pass_retry), max)`.
  So the delays are 30 s, 60 s, … 30 min; other passes with problems in
  between neither move a pending retry nor double the delay.
- `roots/mod.rs` `Timing` gets `pass_retry` (`PASS_RETRY` = 30 s) and `pass_retry_max` (`PASS_RETRY_MAX` = 30 min).
- `roots/lifecycle.rs` `run`, after `check(&roots, &root);`:
  `if root.job.retry_due(Instant::now(), root.ctx.timing.pass_retry, root.ctx.timing.pass_retry_max) { root.request_pass(); }`. The loop wakes every 5 s
  (`CHECK_INTERVAL`), so the first retry comes within 35 s. `Index` and `Folders` modes have no loop and no retry.

### 7. Cancel in the embed worker (`embed/worker.rs`)

```rust
struct EmbedJob { texts, kind, reply, cancel: CancellationToken }
pub fn embed_query(&self, text: &str, limit: Duration) -> Result<Option<Vec<f32>>>;   // timeout: Err(MnemeError::EmbedBusy)
pub fn embed_passages(&self, texts: &[&str], cancel: &CancellationToken) -> Result<Option<Vec<Vec<f32>>>>;
```

- `Priority` is removed: queries use the first lane, passages the second. The second lane becomes `unbounded` (each worker waits for its reply, so
  there is at most one live job per root).
- The worker skips a job whose `cancel` is cancelled.
- `embed_passages` polls the reply every 50 ms and returns `Ok(None)` when `cancel` is cancelled. `embed_query` waits `limit`, then cancels its job.
- `available()` is not changed here; US-2563 makes it a `bool`.
- New error `MnemeError::EmbedBusy` (`"the embedder is busy"`).
- `search` (`mcp/mod.rs`), `const QUERY_WAIT: Duration = Duration::from_secs(10)`; every failure answers by text:

  | Result | Note |
  |---|---|
  | `Ok(None)` | as today (model not provisioned) |
  | `Err(EmbedBusy)` | `the embedder is busy; returned text-mode results` |
  | other `Err(e)` | `{e}; returned text-mode results` |

- `main.rs` `Search`: `embed_query(&query, Duration::from_secs(600))?` (a CLI command may load the model first).
- `embed/mod.rs` `load_from_files`: `.with_intra_threads((available_parallelism() / 2).max(1))`.

### 8. File operations

```rust
pub async fn write_doc(..)  -> Result<Option<String>>;   // Some: the index problem; the file operation was done
pub async fn edit_doc(..)   -> Result<Option<String>>;
pub async fn delete_doc(..) -> Result<Option<String>>;
pub async fn rename(..)     -> Result<Option<String>>;
```

New `mcp/index_follow.rs` (`index_if_indexable` moves here, `reconcile_root_now` is removed):

```rust
const FOLDER_ROWS_LIMIT: Duration = Duration::from_secs(2);
const FOLDER_ROWS_BATCH: usize = 20;                    // documents per transaction
pub(super) fn written(changed: &Changed) -> Option<String>;
pub(super) fn deleted(gone: &Deleted, complete: bool) -> Option<String>;
pub(super) fn renamed(from: &Changed, to: &Changed) -> Option<String>;
```

Every failed step is logged, calls `root.request_pass()`, and returns
`index not updated: <error>. The file is as requested; Mneme updates the search index in the background.` A side without an index (`root.index()`
is `Err`) is skipped without a problem. No step holds `Root.edits` (the store has released it).

| Case | Rows in the same call |
|---|---|
| write, edit | indexable: `reindex_file(&index.writer(), rel, abs)` (`NotFound` is ignored), then `root.embed_first(rel)` |
| file delete | `delete_document(rel)` |
| folder delete | `delete_below(rel, FOLDER_ROWS_BATCH)` until it returns 0; after `FOLDER_ROWS_LIMIT` stop, `request_pass()`, and return `the folder was deleted; the rest of its search rows is removed in the background`. The writer lock is free between batches. The limit is checked between batches (a locked index can hold one batch 5 s). |
| partly failed delete | none; `request_pass()` (the scan removes what is gone). The tool returns the delete error, as today. |
| file rename, same root | `delete_document(from)`, then as write for `to` (a moved link is not indexed) |
| folder rename, same root | `move_below(from, to)`, then `request_pass()` (ignore rules of the new place) |
| file move between roots | `delete_document` in the source, as write in the target |
| folder move between roots | the folder-delete steps in the source; `request_pass()` on the target, whose scan makes the rows and vectors |

"Folder" means `symlink_metadata(&to.abs)` is a real folder.

```rust
/// Delete up to `limit` documents below `folder`, in one transaction. Returns how many.
pub fn delete_below(&self, folder: &str, limit: usize) -> Result<usize>;
/// The rows below `from` take the same paths below `to`, in one transaction.
pub fn move_below(&self, from: &str, to: &str) -> Result<()>;
```

Both use the range `path >= folder || '/' AND path < folder || '0'` (`'0'` is the character after `'/'`; `documents.path` has BINARY collation, so
`_`, `%` and letter case are literal). `move_below` first removes the rows already below `to` (stale: the folder did not exist on disk, or a
running scan indexed it between the rename and this step), with `remove_doc_rows`, then
`UPDATE documents SET path = ?to || substr(path, ?n) WHERE <range of from>` with `?n = from.chars().count() + 1` (`substr` counts characters).
A case-only folder rename has two disjoint ranges, so it needs nothing special. Chunk ids do not change, so the vectors stay.

`mcp/server.rs`: `fn ok_text(problem: Option<String>)` answers `ok` and, when there is one, the problem as a second text block. Persephone reads no
text of these answers (`mneme-client.ts`). `upload` and `mkdir` pass `None`.

### 9. Progress and status

`ReindexProgress` and `ReindexProgressDto` get `errors: usize` and `error: Option<String>` (DTO: skipped when `None`). `errors` is: files and
folders the last scan could not index or read, plus documents that have no vectors because they failed (`failed` with the same hash, and
`suspects`). `error` is the last such problem (`<rel>: <reason>`, for example `locked/a.md: …`), or the reason of a failed pass. Both stay until a
pass without problems. `status.roots[].reindex` shows them; the `reindex` tool result does not change.

**A progress message at least every 5 s from the start of the call** (`mcp/server.rs` `reindex`). This also covers the time before the first
snapshot (a root that is being opened, a pass that is being waited for). The loop of the pump task becomes a function:

```rust
const PROGRESS_REPEAT: Duration = Duration::from_secs(4);
/// Forward each item; after `repeat` without one, send the last again (`None` before the first). Ends when `rx` closes.
async fn pump<T: Clone>(rx: UnboundedReceiver<T>, repeat: Duration, send: impl AsyncFnMut(Option<&T>));
```

For `None` the notification is `progress 0`, no total, `message: "scanning"`.

### 10. Stop of `serve` (`mcp/server.rs`)

```rust
// before
axum::serve(listener, app).with_graceful_shutdown(async { let _ = tokio::signal::ctrl_c().await; }).await?;
// after: serve_until(listener, state, stop: CancellationToken); a spawned task cancels `stop` at ctrl_c
let config = StreamableHttpServerConfig::default()
    .with_allowed_origins([origin]).with_cancellation_token(stop.child_token());   // ends the SSE streams
let server = axum::serve(listener, app).with_graceful_shutdown(async move {
    signal.cancelled().await;
    std::thread::spawn(move || state.shutdown());       // answers waiting `reindex` calls, stops workers and watchers
});
tokio::select! { r = server.into_future() => r?, _ = after(stop, SHUTDOWN_GRACE /* 3 s */) => {} }
// in `serve`, after block_on: rt.shutdown_timeout(Duration::from_secs(2));
```

`ServerState::shutdown()` calls `Roots::shutdown()`. In `Cargo.toml` add `"time"` to the `tokio` features (the lock file does not change). The
embed thread and a running batch end with the process.

### 11. Test seam

```rust
/// [`ServerState::with_timing`] with another embed worker (tests).
pub fn with_embed(cfg: Config, config_path: PathBuf, mode: RootsMode, timing: Timing,
    embed: (EmbedWorker, EmbedHandle)) -> Result<Arc<Self>>;
```

`with_timing` builds `EmbedWorker::start(LazyEmbedder::new(cfg))` and calls it with `RootsMode::Serve`. No config key or argument. US-2563 adds its own seam beside it.

## Implementation plan

- [x] **Step 0:** add `ServerState::with_embed`; write `mneme/tests/worker.rs` with the tests that need only existing calls; run them and record
      which fail.
- [x] `index/mod.rs`: section 5, `delete_below`, `move_below`; fix the test in `index/pool.rs`.
- [x] `embed/worker.rs`, `embed/mod.rs`, `error.rs`: section 7.
- [x] `indexer/job.rs`: replace `JobManager` with `IndexJob`, `run`, `pass` (sections 1, 2, 6, 9).
- [x] `indexer/mod.rs`: `scan` (section 4). Remove `reconcile_root`, `maybe_backfill`, `reconcile_job`, `WorkKind`, `single_doc_index`,
      `set_progress`, `finish`.
- [x] `roots/root.rs`: field `job`; `progress()` → `job.progress()`; `request_pass()` → `job.request(self)`; remove `reconcile()` and
      `RootContext.jobs`.
- [x] `roots/mod.rs`: `Timing.pass_retry`, `pass_retry_max`; `reindex` → `root.job.request_and_wait`; `set_filters` → `root.job.restart`;
      `remove` → `job.stop`, `job.wait_idle(limit)`, no `forget`; `shutdown` → `job.stop` for every root **before** the watchers are stopped.
- [x] `roots/lifecycle.rs`: `lose` uses `job.stop(name, reason)` then `job.wait_idle(pass_stop_wait)` instead of `cancel_and_wait`; `run` asks
      for the retry (section 6).
- [x] `mcp/index_follow.rs` (new), `mcp/mod.rs`, `mcp/server.rs`, `mcp/results.rs`: sections 7 to 10.
- [x] `main.rs`: the `embed_query` call.
- [x] Tests and texts (below). `cargo test` in `mneme/` (`cargo build --release` is left for after the review).

## Tests

`mneme/tests/worker.rs` (new). One fake embedder `Gate`: `hold()` / `release()` (a `Condvar`, each wait at most 60 s), records every passage
batch; a text with `POISON` is an `Err`; a passage with `oldword` gets the vector `[1,0,…]`, any other `[0,1,0,…]`; the query `BROKEN` is an `Err`.
Every wait in a test is `wait(what, condition)` with a 10 s limit; every call that must answer runs under a 5 s limit (20 s with a locked index);
no sleep sets an order.

"Scan gate": the test holds `root.index()?.writer()`, starts the `reindex`, and waits for `progress` `Scanning` with `total > 0`. The walk has
run and the scan is blocked at its first file.

"Old": **F** fails on today's code through existing calls; **S** the same after step 0; **N** uses new API or guards the new code.

| Test | Does | Why it fails today | Old |
|---|---|---|---|
| `change_during_a_reindex_is_indexed` | held batch in a `reindex`; change a scanned file; `request_pass`; text search finds the new word before `release` | the blocking pass never reads `rerun` | F |
| `new_file_is_searchable_while_embedding_is_held` | `Serve` mode, startup pass held; add a file | the pass holds the run lock | F |
| `request_at_the_end_of_a_pass_is_not_lost` | `Index` mode, 300 times: write a file, `request_pass`, wait for its row | the gap is very small: usually passes; guards the new exit | N |
| `filters_set_during_a_reindex_apply_at_once` | held batch; `set_filters`; rows follow before `release`; the `reindex` returns `scanned == 1` | NAT-B8 | F |
| `filters_set_during_a_scan_are_used` | scan gate; `set_filters`; release the writer | NAT-B8 | F |
| `file_written_during_a_scan_keeps_its_row` | scan gate; write a new file and `reindex_file` it through the held writer | the row list is read after the files: the row is deleted | N (signature); run once with `None` as fourth argument on old code |
| `file_gone_during_a_scan_is_not_an_error` | scan gate; delete a file | `errors == 1` | F |
| `file_operations_answer_while_embedding_is_held` | server; held batch; write, edit, rename, folder rename, delete, folder delete each answer; text search follows | they wait for the embedder or the run lock | S |
| `index_failure_does_not_fail_the_file_operation` | another connection runs `BEGIN IMMEDIATE`; write, edit, rename, delete are `Ok`, disk changed, a problem returned; after release the search follows the disk | they return `Err` | S (the `is_ok` part) |
| `failed_pass_is_retried_without_a_file_event` | `Serve`, `pass_retry` 200 ms, `check` 100 ms; index locked; add a file; wait until the status has `error`; release: the row appears, `error` is gone | nothing asks again | N |
| `write_on_an_idle_root_embeds_without_a_scan` | server in `RootsMode::Index`; put `other.md` on disk; `write_doc` `a.md`: `a.md` gets vectors, `other.md` is not in the index | guard: a `write` must not walk the root | N |
| `a_failing_document_costs_only_itself` | a, b (`POISON`), c: a and c get vectors, `errors == 1` in stats and status; a second pass does not send b; a changed b is embedded | the root stops at b | F |
| `five_failures_in_a_row_end_the_pass` | six `POISON` documents: `reindex` is `Err`, phase `Error`; after healing the embedder, `request_pass` embeds all | no error names the engine; documents are not marked | N |
| `long_document_is_embedded_in_batches` | 20 `##` sections: every batch ≤ 8, all chunks have vectors | one batch of 20 | F |
| `embedding_advances_while_requests_arrive` | 40 chunks; the embedder calls `request_pass` in every batch; the `reindex` ends with all vectors | passes today; guards fairness | N |
| `edit_during_embedding_leaves_no_old_vector` | batch of `oldword` held; `write_doc` new text; release; `search_vector([1,0,…])` gives distance > 1 | the write waits behind the held batch | S |
| `cancel_ends_a_reindex_while_a_batch_is_held` | cancel: returns, phase `Cancelled`; after `release` no further batch | the wait cannot be cancelled | F |
| `cancel_of_one_of_two_waiters` | second `reindex` queued and cancelled; the first completes with all vectors | the second waits on the run lock | F |
| `remove_while_a_batch_is_held` | `remove` returns within 5 s, `.mneme` gone, the waiting `reindex` gets an error | waits 10 s, keeps `.mneme` | F |
| `shutdown_while_a_batch_is_held` | `shutdown`: the waiting `reindex` returns | it waits for the batch | F |
| `renamed_folder_keeps_its_vectors` | folders `a_%`, `aX%`, `a_%0`; rename `a_%`: the new paths have vectors at once, others unchanged, no new batch | re-embeds, or waits | S |
| `deleted_folder_takes_only_its_rows` | the same names, delete `a_%` | passes today (guard for the range) | N |
| `search_answers_by_text_when_the_embedder_fails` | query `BROKEN`: results and a note | `search` returns the error | S |

Other places:

- `tests/roots.rs`: `timing()` gets the two new fields. Rewrite `filters_set_during_a_pass_are_used_by_the_repeat` to wait for `["a.md"]`
  **before** `release` (gate limit 60 s, so old code fails). New `lost_root_stops_a_held_pass`: junction, held batch, remove the link,
  `check_now` returns within 5 s; link back, `check_now`, rows and vectors complete. `removed_root_closes_its_database`: `request_pass()` instead
  of `reconcile()`.
- `tests/index.rs`: `upsert_removes_a_vector_left_under_a_reused_id` (put a row in `chunks_vec` with `rusqlite`, upsert, `doc_has_vectors` is
  false; fails today); `vector_is_written_only_for_the_embedded_text`; `write_waits_for_a_locked_index` (release the other connection's lock from
  a thread after 300 ms; `upsert_document` succeeds; fails today).
- `embed/worker.rs` unit tests: adapt the three; add `query_wait_is_limited_and_the_job_is_skipped`.
- `indexer/job.rs` unit test `retry_delay_doubles_and_resets` (on `JobState` with given instants).
- `mcp/server.rs` unit tests: `serve_ends_with_an_open_stream` (port 0, `initialize` and the `GET` stream over a `std::net::TcpStream` with a 5 s
  read limit, cancel `stop`, `serve_until` returns within 5 s); `pump_repeats_while_silent` (`repeat` 20 ms: a send before the first item, and the
  last item again).
- `tests/indexer.rs`, `hybrid_search.rs`, `index_search.rs`: replace `reconcile_root` with `Roots` in `RootsMode::Index`
  (`EmbedWorker::start_with(..)`, `roots.reindex`), then read through `root.index()` (`index_search`: drop `Roots` and open the `IndexDb`).
  `index_one` calls lose their last argument.
- `tests/concurrency.rs`: `coalesced_reconcile_is_idempotent` becomes two `reindex` calls.
- `tests/mcp.rs`: the `edit` helper maps the new result to `()`.

Not run: the real model (`#[ignore]` tests), and Ctrl-C in a terminal (try it with `mneme serve --config <temporary file>`).

## Results on the unfixed code

`cargo test --test worker` with only `ServerState::with_embed` added. The run ends by itself (16 s): 18 failed, 4 passed.
`failed_pass_is_retried_without_a_file_event` needs `Timing.pass_retry` and was added with the fix.

| Test | Failed with | As expected |
|---|---|---|
| `change_during_a_reindex_is_indexed` | timed out waiting for the change | yes |
| `new_file_is_searchable_while_embedding_is_held` | timed out waiting for the new file | yes |
| `filters_set_during_a_reindex_apply_at_once` | timed out waiting for the new filters | yes |
| `filters_set_during_a_scan_are_used` | `scanned` 2, not 1 | yes |
| `file_written_during_a_scan_keeps_its_row` | the row of `new.md` was deleted (run with `None` as fourth argument) | yes |
| `file_gone_during_a_scan_is_not_an_error` | `errors` 1 | yes |
| `file_operations_answer_while_embedding_is_held` | `write` did not answer | yes |
| `index_failure_does_not_fail_the_file_operation` | `write`: database is locked | yes |
| `a_failing_document_costs_only_itself` | `reindex`: poisoned text | yes |
| `five_failures_in_a_row_end_the_pass` | the error is the first document's, not the engine's | yes |
| `long_document_is_embedded_in_batches` | one batch of 20 | yes |
| `edit_during_embedding_leaves_no_old_vector` | `write` did not answer | yes |
| `cancel_ends_a_reindex_while_a_batch_is_held` | `reindex` did not answer | yes |
| `cancel_of_one_of_two_waiters` | the second never reports progress (run lock) | yes |
| `remove_while_a_batch_is_held` | `remove` did not answer | yes |
| `shutdown_while_a_batch_is_held` | `reindex` did not answer | yes |
| `renamed_folder_keeps_its_vectors` | `folder rename` did not answer (at first its setup failed: `vectorized` counted only backfills, so the setup now counts batches) | yes, after the test fix |
| `search_answers_by_text_when_the_embedder_fails` | `search` returns the error | yes |

Passed, as guards: `request_at_the_end_of_a_pass_is_not_lost`, `embedding_advances_while_requests_arrive`,
`deleted_folder_takes_only_its_rows`, `write_on_an_idle_root_embeds_without_a_scan`.

## Results after the change

- `cargo test`: 191 passed, 0 failed, 3 ignored (real model). `cargo test --test worker` (23 tests, 33 s): five runs in a row and one with
  `--test-threads=16` passed.
- `cargo build`: no warnings. `cargo clippy --all-targets`: its warnings are on lines that this task did not write.
- Not run: the real model, Ctrl-C in a terminal, `cargo build --release`.

### Deviations from the plan

- A request is taken between two batches, so a change is not found while the one batch in flight is held. `change_during_a_reindex_is_indexed`
  and `new_file_is_searchable_while_embedding_is_held` let exactly one batch through and look while the next is held.
- A file rename whose old row cannot be removed does not try the new one: the pass that is asked for makes it, and the call does not wait
  for the lock twice (it took more than 20 s).
- `suspects` is in `JobState`, so that the progress snapshot counts them. `vectorized` counts a document when its last vector is written, not
  one that the queue finds already done.
- `serve_ends_with_an_open_stream` allows 2 s, less than the grace time; with 5 s it would pass without the cancellation token.
- The scratch folder of the test in `index/pool.rs` is now under `target/tmp`.

## Texts

| File | Change |
|---|---|
| `mneme/README.md` | intro (lines 19-22): one worker per root. "Embedding happens inline…" (148-153): background, in batches, kept on restart, retry of a pass with problems. "Concurrency & responsiveness": the two lanes, cancel, the 10 s query limit; replace the `JobManager` bullet with the worker. Source tree: `indexer/`, `mcp/index_follow.rs` |
| `mneme/assets/wiki-guide.md` | `write` / `edit`: text search at once, vectors a moment later. `delete` / `rename`: a second text block names an index problem. `search`: text with a note also when the embedder is busy or fails. `reindex`: waits until scanned and embedded; a failed document is counted in `errors` |
| `mcp/server.rs` descriptions | `write` ("indexes it synchronously"), `edit`, `delete`, `rename`, `search`, `reindex`, `status` (`reindex.errors` / `error`), the same way |
| Module comments | `indexer/mod.rs`, `indexer/job.rs`, `embed/mod.rs` (header lines 8-11), `embed/worker.rs`, `lib.rs` ("single-flight reindex job manager"), the doc comments of `delete_doc`, `rename`, `index_if_indexable` |

## Concerns (decided)

- **Cancel stops embedding.** If a `reindex` joined a pass that was already embedding for a background request, its cancel also stops that work.
  The user asked to stop; the next change or `reindex` continues where it stopped.
- **A waiter in a busy root** is answered when no document is left without vectors. Constant changes delay it; progress keeps arriving, and it can
  cancel.
- **Shadow table.** `chunks_vec_rowids` is internal to `sqlite-vec`, but it is on disk in every index, so an upgrade cannot rename it silently.
  Every test that checks vectors would fail. The public alternatives take seconds.
- **A scan can wait for a dead share** while it holds the writer lock, and a file operation on that root waits with it, as today.
- A folder moved between roots is found by search only after the target's scan.
- Vectors of `upload`ed Markdown come with the watcher's pass, as today.

## Acceptance criteria

- At most one `mneme-index-*` thread per root, none for an idle root; `JobManager`, `reconcile_root`, `maybe_backfill`, `embed_document_chunks`
  and `single_doc_index` are gone.
- While embedding is held: changes are found by text search, filter changes apply, file operations answer, cancel and `remove` return.
- No vector of an old text is on a new chunk. A renamed folder keeps its vectors.
- An existing index opens unchanged (`SCHEMA_VERSION` 2) and is not embedded again.
- One failing document leaves the others embedded; status names it.
- A failed index step leaves the file operation successful and is named in a second text block.
- A pass with problems is repeated without a file event; `status` names the path until a pass is clean.
- A `reindex` call sends progress at least every 5 s from its start.
- `serve` ends within a few seconds with a client connected.
- `cargo test` passes.

## Files that need no change

`mneme/src/store/{mod,walk,replace,resolve,address,text,grep,glob,edit}.rs`, `watcher/mod.rs`, `index/{open,pool (its test only),schema,path,vector}.rs`,
`mcp/{params,root_tools,subscriptions}.rs`, `config.rs`, `model/`, `markdown/`, `roots/{config_file,place}.rs`,
`tests/{document_store,subscriptions,model,embed}.rs`, and everything under `src/` of Persephone (US-2564).

## Files changed

| File | Change |
|---|---|
| `mneme/src/indexer/job.rs` | `IndexJob`: state, worker, waiters, retry |
| `mneme/src/indexer/mod.rs` | `scan`; old pass and single-document code removed |
| `mneme/src/index/mod.rs` | immediate write transactions, missing-vector queries, checked vector write, folder ranges |
| `mneme/src/index/pool.rs` | its unit test |
| `mneme/src/embed/worker.rs`, `embed/mod.rs` | cancel, query limit, no `Priority`; half of the processors |
| `mneme/src/error.rs` | `EmbedBusy` |
| `mneme/src/roots/{mod,root,lifecycle}.rs` | call the root's `job`; retry timing |
| `mneme/src/mcp/index_follow.rs` | new: rows after a file operation |
| `mneme/src/mcp/{mod,server,results}.rs` | results with a problem, search fallback, `with_embed`, shutdown, progress fields and repeat, descriptions |
| `mneme/src/main.rs` | `embed_query` limit |
| `mneme/src/lib.rs` | comment |
| `mneme/Cargo.toml` | `tokio` feature `time` |
| `mneme/README.md`, `mneme/assets/wiki-guide.md` | texts |
| `mneme/tests/worker.rs` | new |
| `mneme/tests/{indexer,hybrid_search,index_search,index,concurrency,roots,mcp}.rs` | adapted and added tests |
