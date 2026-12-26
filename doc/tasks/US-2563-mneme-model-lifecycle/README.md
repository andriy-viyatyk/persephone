# US-2563: Mneme: the model is checked once, loaded when it is there, downloaded with limits

**Epic:** [EPIC-274](../../epics/EPIC-274.md) (design section "US-2563" is binding). Third task, after US-2561 and [US-2562](../US-2562-mneme-index-worker/README.md) (`IndexJob`, its worker
`pass`, `with_embed`, `embed_query(text, limit)`, `embed_passages(texts, cancel)`; this document builds on them).
**Findings:** NAT-B7, NAT-B14, NAT-B20 ([12 Native crates](../../reviews/code-review-2026-12-24/12-native-crates.md)), and the open `status` half of NAT-B14
from [EPIC-273](../../epics/EPIC-273.md) ("For roadmap item 1.1").
**Status:** Implemented, waiting for review

## Goal

A model that arrives while Mneme runs is used without a restart, `status` costs a few file-metadata calls, a download never hangs and can always be tried
again, and a dead share does not hold up `status`.

## Background

### What the code does now (verified)

| Claim | Where | Result |
|-------|-------|--------|
| The model is asked for once per process | `embed/mod.rs` `LazyEmbedder.cell: OnceLock`, and again in `embed/worker.rs`: `resolve: FnOnce`, `ABSENT` atomic | True, in two places |
| `status` hashes both model files | `model/mod.rs` `status()` → `verify_file`, 4 KB buffer, called by `mcp/mod.rs` `build_model_status` | True |
| `provision` hashes a present file twice | `model/mod.rs:289` and `:298` | True (not in the review) |
| No timeout at all on the download | `ureq::get` with the default config | True |
| A complete `.part` fails for ever | `download_file` sends `Range` past the end; `http_status_as_error` is on, so 416 is `Error::StatusCode(416)`; `.part` stays | True |
| `_expected_bytes` is ignored | `download_file` | True |
| The manifest sizes are the real sizes | `assets/models.json`: `340000000` and `17000000` | **False.** Both are round estimates. See "The manifest size" |
| `README.md`: `model_update` is synchronous | It starts a thread and returns | **False** text |
| `wiki-guide.md`: `model_update` is deferred | It downloads | **False** text |

**The manifest size.** `bytes` is an estimate. It is used for the progress total before the server answers, and for the cap of a body with no
declared length. **Nothing else** reads it: the pinned SHA-256 is the only authority on whether a file is right, and only the length that the
server declares says whether a body ended early. `models.json` does not change.

### ureq 3.3.0 timeouts (read in the source and run against loopback servers)

`CallTimings::next_timeout(phase)` (`timings.rs`) is computed again before every socket wait. The limit of the **current** phase counts from *now*; the
limit of the **preceding** phase counts from the moment that phase ended (`record_time`).

| Setting | Measured | Meaning |
|---------|----------|---------|
| `timeout_recv_body = 2 s`, body with 1 s gaps for 8 s | succeeds | it is a limit for **one silent period**, not for the body |
| `timeout_recv_body = 2 s`, 6 s before the headers | succeeds | it does not cover the answer |
| `timeout_recv_response = 3 s`, body with 0.5 s gaps for 6 s | **fails** at 3 s, `timeout: receive response` | it caps the **whole body**. Never set it |

So ureq's own settings cannot give "a limit for the answer and for every silent period" in a clean way.

### Chosen: a transport wrapper that caps `NextTimeout`

| Way | Why / why not |
|-----|---------------|
| Reader thread + `recv_timeout` | Covers only the body (`call()` blocks too), and a silent server leaves a thread and a socket behind for ever |
| `timeout_recv_body` + `timeout_send_request` as answer limit | Depends on the phase arithmetic above; one more setting (`recv_response`) breaks large downloads |
| **Wrapper around the transport** | One rule for TLS handshake, answer, body and redirect hops; about 30 lines; checked on loopback |

The wrapper is a `Connector` chained after `DefaultConnector`; its `Transport` sets `after = min(after, silence)` in `await_input` and
`transmit_output`. Why it holds:

- **TLS:** the wrapper is outside `RustlsTransport`. `RustlsTransport::await_input` / `transmit_output` (`tls/rustls.rs`) give the received `NextTimeout`
  to their `TransportAdapter`, which gives it to the inner `TcpTransport`, which sets it as the socket read/write timeout. That is per `recv`, so every
  silent period has the limit, also inside the handshake (it runs inside the first `write_all`).
- **Redirects** (GitHub → asset host): each hop is a new connection from the same connector chain, so each is wrapped. `Range` is kept on a redirect.
- **TCP connect and DNS** are before the transport exists: `timeout_connect` and `timeout_resolve`.
- **CONNECT proxy:** its handshake is inside `DefaultConnector` and uses the connect limit.

Measured with a 2 s cap: silent headers, silent body, silent TLS handshake and silence after a 302 each fail after 2 s; a body with 1 s gaps for 8 s
succeeds. An early end: with `Content-Length` (or chunked) the reader returns `UnexpectedEof "Peer disconnected"`; with neither it returns a normal
end, so only the size check sees it. With `http_status_as_error(false)` a 416 is an ordinary response.

`Connector` / `Transport` are in `ureq::unversioned`: a minor version may change them. Pin `ureq = "~3.3"`. `Cargo.lock` does not change (checked
on a copy of the manifest and lock file: `cargo tree --offline --locked` succeeds with the new requirement).

## Design

### Owners

| Rule | Owner |
|------|-------|
| Which entry, which folder, the download limits, the remembered hash checks | `model::ModelStore` (new, `model/store.rs`) |
| One file: request, resume, verify, rename | `model/download.rs` (new) |
| Is the engine there, load it, why not | `embed::LazyEmbedder` |
| Download job, `status.model` | `mcp/model_tools.rs` (new; moved out of `mcp/mod.rs`) |
| Read with a time limit, last known value | `mcp/last_known.rs` (new) |
| "Ask every ready root for a pass" | `Roots::request_pass_all` |

### Download state table

`p` = length of `<file>.part`; `D` = the length that the server declared for the whole file (200: `Content-Length`; 206: the total in
`Content-Range`, else `p` + `Content-Length`; else unknown); `E` = `bytes` of the manifest (an estimate). Limits: `CONNECT_LIMIT` = 30 s (DNS,
TCP connect), `SILENCE_LIMIT` = 30 s.

Before a request:

| State | Action |
|-------|--------|
| final file there, its hash good, not `force` | skip |
| `force` | delete `.part`, then download |
| `p > 0`, hash of `.part` good | rename, **no request** |
| `p > 0`, hash wrong | request with `Range: bytes=p-` (it is taken as unfinished) |

Answers and results (errors are `MnemeError::Download` / `Checksum`; the text is shown in `download.error`):

| Event | On disk | User reads | Next try |
|-------|---------|------------|----------|
| connect or DNS fails, no answer in time | `.part` kept | `GET <url>: <reason>` | same request |
| the server declares `D > 2 * E` (200 or 206), checked **before** `.part` is opened | nothing written, `.part` as it was | `<file>: the server declares <D> bytes, more than <2E>` | same request |
| 200 | `.part` truncated, written from 0 | — | — |
| 206, `Content-Range` starts at `p` | appended | — | — |
| 206 with another start, or no readable `Content-Range` | `.part` deleted, one new request without `Range` in the same call | — | — |
| 416 to a `Range` request (also a `.part` that is too long) | the same | — | — |
| other status (also 206/416 without `Range`) | `.part` kept | `<file>: the server answered HTTP <code>` | same request |
| read error (connection lost, early end against `D`) | `.part` kept | `<file>: the download stopped after <x> of <D or "an unknown number of"> bytes (<reason>). Try again to continue.` | resumes |
| normal end with fewer than `D` bytes | `.part` kept | the same | resumes |
| silent for `SILENCE_LIMIT` | `.part` kept | the same, reason `no data for 30 s` | resumes |
| `D` unknown and more than `2 * E` bytes (excess not written) | `.part` deleted | `<file>: the server sent more than <2E> bytes` | from 0 |
| body complete (or `D` unknown and a normal end), wrong hash | `.part` deleted | `checksum mismatch for <file>: …` | from 0 |
| write to `.part` fails (disk full) | `.part` kept | `<file>: cannot write: <reason>` | resumes |
| rename refused after `rename_retry` | complete `.part` kept, old final file untouched | `<file>: downloaded and checked, but cannot be moved into place (another program has the file open): <reason>` | hash, rename, no request |

A `.part` with a damaged beginning is resumed once, fails the hash, is deleted, and the next try starts from 0. The SHA-256 is computed over the
finished `.part` file (one `hash_file` function for download, `.part` check and load), not while streaming. It is never skipped: a file is renamed
only when its hash is the pinned one. URL and hash come only from the embedded manifest; no config key, environment variable or argument changes
them.

### Progress

`ModelStore` holds, only while a download runs, `live: Mutex<Live>` with `Live { current: Option<String>, declared: HashMap<String, u64>,
verifying: bool }`. The downloader sets `current`, stores `D` when the server answers and sets `verifying` around every hash. `provision` clears it
when it ends.

`download_status`, per file: the file named `current` counts `.part` length as done; another final file that is there counts its length as done and
as total; else the `.part` length. Total = the final file's length, else `declared`, else `E`. `phase`: `error` as below; in flight:
`verifying` when the flag is set, else `downloading`; else `done` when all files are there, else `idle`. The "part is at full size" guess goes away.

### Remembered hash check

- **Where:** memory only, in `ModelStore`: `Mutex<HashMap<PathBuf, (Stamp, bool)>>`, `Stamp { len: u64, modified: Option<SystemTime> }`. No file on
  disk (it would be a way to fake a check), so after a restart the first load hashes again.
- **Dropped** when the file's size or time differs from the stored stamp. A rename by the downloader stores `true` for the new file.
- **Recorded** only for a computed hash whose stamp is the same before and after. A file that cannot be read is not recorded, so it is tried again.
- **Two callers:** a second mutex `hashing` is held for a hash; the second caller waits, finds the record and does not hash again. Reading a record
  never takes `hashing`, so `status` never waits for a hash.
- `ModelFileStatus`: `present` = the file exists; `bytes` = its size; `verified` = present **and** no hash check of this stamp said "wrong". So
  `verified` does **not** mean that the file was hashed: before the first check every present file counts, also a truncated one. `complete` = every
  file is verified. Write exactly this in the doc comments of `ModelFileStatus.verified` and `ModelStatus.complete`.

### The engine

Before (`embed/mod.rs`):

```rust
pub struct LazyEmbedder { cell: OnceLock<Option<Arc<dyn Embedder>>>, config: Config }
pub fn get(&self) -> Option<Arc<dyn Embedder>>   // decided once
```

After:

```rust
pub type Loader = Arc<dyn Fn(&Path /*model dir*/, &ModelEntry) -> Result<Arc<dyn Embedder>> + Send + Sync>;

struct Failure { files: Option<Vec<Stamp>>, error: String }   // None: could not read, try again
struct Slot { engine: Option<Arc<dyn Embedder>>, failed: Option<Failure>, busy: bool }

pub struct LazyEmbedder {
    store: Option<Arc<ModelStore>>,  // None: no manifest entry for the configured name, or a fixed engine
    loader: Loader,
    slot: Mutex<Slot>,               // short, never held during disk work
    on_loaded: OnceLock<Box<dyn Fn() + Send + Sync>>,
}
pub fn fixed(engine: Option<Arc<dyn Embedder>>) -> Arc<Self>   // the engine is in the slot from the start; no store
```

`get()` is called **only by the embed worker thread** (checked: today's one caller is `EmbedWorker::start`; `main.rs` `search` goes through the
handle, `main.rs` `embed` uses `OnnxEmbedder::load`). So there is one load at a time and one session, with no lock across the load. State this on
`get()`; a second caller would need such a lock.

`get()`: engine in the slot → return it. Else `store.stamps()` (all files present) is `None` → `None`. A `Failure` with these stamps → `None`. Else
set `busy`, `store.verify()`, then the loader; store the engine or the `Failure`, clear `busy`. After a successful load, call `on_loaded`.

`usable()`: engine there, or (`stamps()` is some and no `Failure` with them). It never loads. So a pass **skips the embedding phase** for a `failed`
engine. When a load fails inside a pass (the first batch), or a file still cannot be read (`Failure.files` = `None` is tried again), the worker
answers `Ok(None)`: the phase ends, no document is counted in `errors` or marked, and `status.model.engine` says why.

`retry()`: drops the `Failure` (used by `model_update`). A loaded engine is never replaced or dropped; a `force` download of the pinned (same)
files is used after a restart.

**When a model arrives** (`model_update`, `mneme model-update`, hand copy): the next pass (`usable()`) or search (`get()`) sees it. `on_loaded` is
set by `ServerState` to `Roots::request_pass_all()` (through a `Weak<Roots>`), so a model that a **search** loaded also gives the old documents their
vectors. It runs after every successful load, that is at most once per process: the engine stays in the slot, so the pass it asks for does not call
it again and there is no loop. At a normal start this costs one more scan per root.

Costs when the engine is loaded: one short lock per job. When files are missing or failed: two `metadata` calls per search and per pass.

**Worker** (`embed/worker.rs`, as US-2562 leaves it: jobs with a `cancel` token, two unbounded lanes, no `Priority`): the `FnOnce` resolver,
`ensure_resolved`, the `AtomicU8` and `UNKNOWN`/`PRESENT`/`ABSENT` go away. The handle holds the `Arc<LazyEmbedder>`.

```rust
pub fn start(lazy: Arc<LazyEmbedder>)
pub fn start_with(embedder: Option<Arc<dyn Embedder>>)  // = start(LazyEmbedder::fixed(embedder))
// per job: a cancelled job is skipped first (it never loads), then the job runs with lazy.get()
pub fn available(&self) -> bool                         // was Option<bool>; = lazy.usable(), not through the queue
pub(crate) fn lazy(&self) -> &Arc<LazyEmbedder>         // for ServerState
// unchanged from US-2562: embed_query(text, limit), embed_passages(texts, cancel)
```

A load runs inside the job that needs it. So a search during a load gets `EmbedBusy` after `QUERY_WAIT` (10 s), and a pass that waits for its batch
can still be cancelled.

### Fit with US-2562

- **One line changes in the pass** (`indexer/job.rs` `pass`): `if emb.available() == Some(false)` → `if !emb.available()`. No "absent" value is
  stored outside `LazyEmbedder`. `Ok(None)` from `embed_passages` already ends the pass through `finish`, without errors.
- **Retry:** an engine that loaded and then fails (five documents in a row) ends the pass with `Err`, so the root's thread asks again after
  `Timing.pass_retry`, with its doubling delay. A **failed load** is not such a failure: the pass ends cleanly, no retry is planned, and only new
  files, `model_update` or a restart try the load again.
- **A request from `on_loaded`** reaches a running pass as `background = true`; it rescans once (`take_requests`) and goes on embedding. The call
  comes from the embed thread, which holds no lock then; the job lock is a leaf.
- **`request_pass_all`** asks only `Ready` roots: a pass on another root would fail and plan a retry.
- **Search notes:** US-2562's table stays; only its `Ok(None)` row depends on the engine (step 3).
- **Stop:** `ServerState::shutdown` (US-2562) needs nothing for a download. The job runs on a plain `std::thread`, which the runtime does not wait
  for; it ends with the process. `.part` stays and the next download resumes it (or renames it, when complete). A pass asked by a job that ends
  during the stop returns at once (`root.cancel`). The status read threads of `LastKnown` are plain threads too.

### `status.model.engine` and `engineError`

Taken from the slot plus the stamps that the same `status` call already read for `files`. Only the short `slot` lock. First match wins:

| `engine` | When | `engineError` |
|----------|------|---------------|
| `loaded` | engine in the slot (until the process ends) | absent |
| `loading` | `busy` (hash check or session build runs) | absent |
| `missing` | a file is absent | absent |
| `failed` | a `Failure` with the current stamps, or with none | the reason: `model.onnx does not match the pinned SHA-256; run model_update`, `cannot read <file>: …`, or the loader's error |
| `idle` | files are there, not loaded, no failure | absent |

**What the user sees right after a start.** The UI counts `idle` with `complete` as "Ready" (US-2564). Nothing has read the files then. A load
happens only when something has to be embedded (a new or changed document, a document without vectors) or searched by vector; a start pass with
nothing to embed only calls `usable()`. When that first load fails, the next poll shows `failed` with the reason (and `verified: false` after a hash
mismatch). With an up-to-date index and no vector search, a damaged file stays `idle` until the first of these.

`failed` → `idle`/`missing` when the files change or after `model_update`. `ModelStatus` gets `engine: Option<EngineState>` (lowercase) and
`engine_error: Option<String>` (`engineError`), both skipped when `None`; the CLI leaves them `None`.

### `model_update`

```rust
#[derive(Default)] struct ModelJob(Mutex<JobState>);   // running: bool, error: Option<String>
```

- Name check as today. No `ModelStore` → the error of `model::target_entry`.
- `running` → answer the current status, start nothing.
- Else set `running`, clear `error`, start the thread: `store.provision(force)` inside `catch_unwind`. Success → `self.embed.lazy().retry()`,
  `roots.request_pass_all()`. Failure or panic → `error`. Then `running = false`. (Release builds have `panic = "abort"`; the catch is for dev and
  test builds.)
- Everything already there: the same path; nothing is downloaded, a failed engine is tried again, every root gets a pass.
- `status.model.download`: `phase` as today (see "Progress"; `error` only while `error` is set **and** a file is missing or not verified), new field `error: Option<String>`.

### `status` with a dead share

```rust
// mcp/last_known.rs
pub(super) struct LastKnown<K, V> { slots: Mutex<HashMap<K, Slot<V>>>, finished: Condvar }
struct Slot<V> { started: u64, done: u64, value: Option<V> }    // a read is under way when started > done
pub(super) fn refresh(self: &Arc<Self>, asks: Vec<(K, Box<dyn FnOnce() -> V + Send>)>, limit: Duration) -> Vec<Option<V>>
```

- For each key, `want = started + 1`: only a read that **starts after this call** counts, so a count right after a `write` is correct.
- No read under way → start one on its own thread. One under way → wait for it, then start ours. So at most one read per key at any time.
- Wait on `finished` until all keys have `done >= want` or the common deadline (`ROOT_READ_LIMIT` = 1 s) passes. Return each key's last value.
- Slots of keys that are no longer asked, with no read under way, are removed.

`K` = `Root.id`; `V` = `Result<Inventory, String>` with `doc_count`, `model`, `precision`, `schema_ver`, `index_bytes`. The read is
`index.read(doc_count, meta)` plus `std::fs::metadata(index.db_path())`, on an `Arc<RootIndex>` that the thread drops before it stores the result.
`index_path` comes from `index.db_path()` in memory. A root that never answered shows zeros, as a root that is not ready does. An `Err` value sets
`row.error`, as today.

## Implementation plan

### Step 1: `model/`

- [x] `model/download.rs` (new): move `download_file`, `part_path`; add

```rust
pub const CONNECT_LIMIT: Duration = Duration::from_secs(30);
pub const SILENCE_LIMIT: Duration = Duration::from_secs(30);
#[derive(Debug, Clone, Copy)] pub struct DownloadLimits { pub connect: Duration, pub silence: Duration }  // Default = constants
pub fn download_file(url, dest_path, expected_sha256, estimated_bytes) -> Result<()>         // default limits
pub fn download_file_limited(url, dest_path, expected_sha256, estimated_bytes, limits: &DownloadLimits) -> Result<()>
pub(super) fn fetch(url, dest_path, sha256, estimate, limits, live: &Mutex<Live>) -> Result<()>  // the two above call it
pub(super) fn hash_file(path: &Path) -> io::Result<String>                                    // 64 KiB buffer
struct SilenceCap(Duration);        // Connector
struct Capped<T>(T, Duration);      // Transport
```

```rust
let config = Config::builder()
    .http_status_as_error(false)
    .timeout_resolve(Some(limits.connect))
    .timeout_connect(Some(limits.connect))
    .build();   // no other timeout: timeout_recv_response would cap the whole body
let agent = Agent::with_parts(config, DefaultConnector::new().chain(SilenceCap(limits.silence)), DefaultResolver::default());
```

  Follow the state table: hash a non-empty `.part` first; then a `loop` that requests, and `continue`s only after it deleted a non-empty `.part`
  (so at most twice). `D` comes from `response.body().content_length()` or `Content-Range`. Body: read in 64 KiB steps, count, refuse
  `have + n > D.unwrap_or(2 * estimate)` (ureq already ends a body at its `Content-Length`); after a normal end, `have < D` → "stopped"; then the
  hash. Rename with `crate::store::replace::rename_retry`. A timeout is recognised by the `ureq::Error::Timeout` in the error (for a read error:
  `e.get_ref()` downcast), and worded `no data for <silence> s`.
- [x] `model/store.rs` (new): `Stamp`, `Checks`, `ModelStore`:

```rust
pub fn new(entry: ModelEntry, dir: PathBuf, limits: DownloadLimits) -> Arc<Self>
pub fn for_config(cfg: &ModelConfig) -> Result<Arc<Self>>
pub fn entry(&self) -> &ModelEntry;  pub fn dir(&self) -> &Path
pub(crate) fn stamps(&self) -> Option<Vec<Stamp>>
pub fn verify(&self) -> std::result::Result<(), VerifyError>   // Mismatch(file) | Unreadable(file, io::Error)
pub fn status(&self) -> ModelStatus                            // metadata + records only
pub fn provision(&self, force: bool) -> Result<ModelStatus>
pub(crate) fn download_status(&self, in_flight: bool, error: Option<String>) -> ModelDownloadStatus
```

  `provision`: skip a present file whose check is good; else download, record `true`. `live` and `download_status` as under "Progress".
  `stamps()` is some when every file is present.
- [x] `model/mod.rs`: keep manifest types, `cache_base`, `model_dir`, `target_entry`. `provision`, `provision_entry`, `status` become one-line calls of
  `ModelStore`; `verify_file` and `download_progress` go away. Add `engine`, `engine_error` to `ModelStatus`, `error` to `ModelDownloadStatus`.
  Update the module comment.
- [x] `mneme/Cargo.toml`: `ureq = { version = "~3.3", … }` with a comment that names `ureq::unversioned`.

### Step 2: `embed/`

- [x] `embed/mod.rs`: new `LazyEmbedder` as above, `Loader`, `EngineState { Missing, Idle, Loading, Loaded, Failed }`, with
  `pub fn new(config: Config) -> Arc<Self>` (unchanged signature, loader = `OnnxEmbedder::load_from_files` on `model.onnx`, `tokenizer.json`),
  `pub fn with(store, loader) -> Arc<Self>`, `pub fn fixed(engine)`, `usable`, `state(&self, files: Option<&[Stamp]>) -> (EngineState,
  Option<String>)`, `retry`, `set_on_loaded`, `store`. `OnnxEmbedder::load` uses `ModelStore::for_config`, `verify()`, `ModelMissing` as today.
- [x] `embed/worker.rs`: hold the `LazyEmbedder` instead of the resolver; `available() -> bool`; update the module comment and the two unit tests.
- [x] `indexer/job.rs` `pass`: the one line, `emb.available() == Some(false)` → `!emb.available()`.

### Step 3: server

- [x] `roots/mod.rs`: `pub fn request_pass_all(&self)` — `request_pass()` for every root in state `Ready`.
- [x] `mcp/model_tools.rs` (new): `ModelJob`, `model_update`, `model_status` (was `build_model_status`; adds `download`, `engine`, `engine_error`).
- [x] `mcp/mod.rs`: field `store: Option<Arc<ModelStore>>`; the test seam, beside `with_embed` of US-2562:

```rust
pub struct ModelSetup { pub store: Arc<ModelStore>, pub loader: Loader }
pub fn with_model(cfg: Config, config_path: PathBuf, timing: Timing, model: ModelSetup) -> Result<Arc<Self>>
// = with_embed(cfg, config_path, RootsMode::Serve, timing,
//              EmbedWorker::start(LazyEmbedder::with(Some(model.store), model.loader)))
```

  `with_timing` stays as US-2562 has it (`with_embed` with `LazyEmbedder::new(cfg)`). `with_embed` takes `store` from `handle.lazy().store()`, else
  `ModelStore::for_config(&cfg.model).ok()` (a fixed test engine; unknown name → none, as today), and after `Roots::open` calls
  `handle.lazy().set_on_loaded(..)`. Status and `model_update` use `store` and `self.embed.lazy()`. Only Rust code can call the seam. In `search`,
  the `Ok(None)` row of US-2562's table: when the engine is `failed`, the note is `embedding engine failed (<error>); returned text-mode results`,
  else the note as today.
- [x] `mcp/last_known.rs` (new) with its unit tests; `mcp/root_tools.rs`: `status` builds all rows from memory, then one `refresh` for the ready roots.
- [x] `main.rs` `Status`: `ModelStore::for_config`, `let _ = store.verify();`, `store.status()` — the CLI command is not polled and keeps a real
  check.

### Step 4: texts

- [x] `mcp/server.rs`, `model_update` description: background download; poll `status` (not `wiki_status`) for `model.download.{phase,bytesDone,bytesTotal,
  error}` and `model.engine`; a second call during a download starts nothing; afterwards every root is indexed again for vectors. `status` description:
  add `model.engine` / `engineError`, and that counts may be the last known ones when a folder does not answer.
- [x] `assets/wiki-guide.md`: replace "`model_update { model? }` — deferred in this build (no embeddings)" with the text above; extend the `status` line.
- [x] `README.md`: management paragraph (`model_update` is background, not synchronous); "Model provisioning" (limits, state table in short,
  hash over the finished file, `bytes` is an estimate, `status` reads no content); "Hybrid search" last paragraph (a model that arrives is used without a restart);
  "Concurrency & responsiveness" (the engine is resolved again when files change); module layout (`model/{store,download}.rs`, `mcp/{model_tools,
  last_known}.rs`).

## Tests

Loopback only, made-up entries, folders under `CARGO_TARGET_TMPDIR`. The default limits are never waited for. Never `Config::default()` for the model.

**`tests/model.rs`** (server helper on `std::net::TcpListener`, one scripted answer per connection):

| Test | What it does | On today's code |
|------|--------------|-----------------|
| `complete_part_is_renamed_without_a_request` | `.part` = whole blob, URL port 1 | fails: connect error. Runs |
| `range_not_satisfiable_starts_again` | `.part` longer than the blob; 416, then 200 | fails: `Download`. Runs |
| `wrong_content_range_starts_again` | 206 from byte 0 to a `Range` request, then 200 | fails: checksum. Runs |
| `early_close_keeps_part_and_says_so` | half with `Content-Length`, close; then 206 | fails only on the message. Runs |
| `unknown_length_short_body_is_deleted` | no `Content-Length`, half, close; then success | guard (passes today) |
| `declared_length_above_twice_the_estimate_is_refused` | `Content-Length` of three times `bytes`: an error, no byte in `.part` | fails: checksum, not "declares". Runs |
| `endless_body_is_cut_off` | no `Content-Length`, more than twice the estimate | fails: checksum, not "more than". Runs |
| `refused_rename_keeps_part` (`cfg(windows)`) | a bad final file held with `share_mode(0)`; release; try again with port 1 | fails: connect error on the second try. Runs |
| `wrong_estimate_still_succeeds` | `bytes` far below and far above the real length (both above half of it) | guard (passes today) |
| `silent_answer_fails` | accepts, sends nothing; limits 300 ms | new function; today it would hang |
| `silent_body_fails_and_resumes` | headers, half, silence; then 206 | the same |
| `slow_but_never_silent_body_succeeds` | gaps 100 ms, total far above 500 ms limit | guard |
| `wrong_hash_then_success` | wrong bytes of the right size, then right ones | guard (passes today) |

Keep the existing tests; `test_resume_206` already sends the right `Content-Range`.

### Results on the unfixed code

`cargo test --offline --test model` (the tests that need only today's functions): 21 tests, 14 passed, 7 failed, as the table says.

- Failed: `complete_part_is_renamed_without_a_request` (connection refused), `range_not_satisfiable_starts_again` (`http status: 416`),
  `wrong_content_range_starts_again` (checksum), `early_close_keeps_part_and_says_so` (the message is `Peer disconnected`),
  `declared_length_above_twice_the_estimate_is_refused` (checksum), `endless_body_is_cut_off` (checksum),
  `refused_rename_keeps_part` (connection refused on the second try).
- Passed (guards): `unknown_length_short_body_is_deleted`, `wrong_estimate_still_succeeds`, `wrong_hash_then_success`, and the ten older tests.
- Not compilable before the change: the three tests with their own limits, and `tests/model_lifecycle.rs`.

**`tests/model_lifecycle.rs`** (new; `ServerState::with_model`, two small files, loopback `tiny_http`; the fake loader counts its calls, reads both
files and fails unless they are the expected bytes, then returns a fake `Embedder` of 768 dims). New API, so none runs on the old code.

| Test | What it does / what is wrong today |
|------|------------------------------------|
| `downloaded_model_is_used_without_restart` | two documents written without a model; `status` says `missing`, hybrid search has a note; `model_update`; poll until `engine = loaded` or `idle` and complete; vector search returns both, no note. Today: absent for ever |
| `model_copied_by_hand_is_used` | the same, but the files are written into the folder; a search triggers the load and `on_loaded`; later vector search finds both |
| `status_does_not_hash` | a wrong file in place → `verified: true`, loader calls 0. Today `status` hashes and says false |
| `status_does_not_read_the_model_again` | after a load, overwrite `model.onnx` with other bytes of the same size and restore the old time with `File::set_modified`; `status` still says verified. Only a read of the content could see it |
| `replaced_file_of_same_size_is_found_at_load` | wrong content, new time, then a search: `engine = failed`, `engineError` names SHA-256, `verified: false`, loader calls 0 |
| `engine_that_cannot_load_shows_its_reason` | loader returns an error; two searches → one call; search note has the reason; `set_modified` → one more call; `model_update` → one more |
| `concurrent_searches_load_one_engine` | slow loader, four searches → one call, `status` answers `loading` meanwhile |
| `failed_engine_is_not_a_document_error` | loader fails; `reindex` over documents without vectors: `Ok`, `errors` = 0, `engine = failed`, no `reindex.error`; a second `reindex` calls no loader |
| `progress_uses_the_declared_length` | `bytes` wrong, server holds after half: `bytesTotal` = `Content-Length`, phase `downloading` |
| `failed_download_then_success` | 500: `download.phase = error`, `download.error` has the code; then `model_update` → complete, `error` gone |
| `second_model_update_starts_nothing` | the server holds the answer; two calls → one request |
| `model_update_with_everything_there` | no request (URL counts 0), no error |

The `Timing` of these tests is `Timing { startup_pass_delay: …, ..Timing::default() }`, so `pass_retry` stays 30 s and no retry runs in a test.

**Unit tests:** `embed/worker.rs`: `no_model_returns_none` (`!available()`), `a_model_that_arrives_is_used` (a `ModelStore` over an empty folder: a job gives `None`; after the files are written, a
vector).
`mcp/last_known.rs`: `slow_read_returns_last_value_within_limit` (a closure that blocks on a channel; `refresh` ends at the limit with the old value),
`one_read_per_key_under_way` (counter), `value_is_from_a_read_after_the_call`. Today `status` has no limit at all.
`tests/mcp.rs` `status_reports_inventory` stays unchanged and must pass.

**Not run:** the real model, a real download, a real dead share, a TLS server that goes silent after the handshake (shown from the source above).

### Results after the change

- `cargo test --offline` of the crate: all pass (`model` 24, `model_lifecycle` 12, unit tests 19, no other target failed); the three
  `#[ignore]` tests that need the real model were not run. `--test model --test model_lifecycle` passed five times in a row.
- `cargo build --offline`: no warnings.

### Differences from the plan

- `LazyEmbedder::state` is `pub(crate)`: `Stamp` is internal.
- The server's field is `store_of_model` (`store` is the document store).
- While a file is downloaded again beside an old one, its total is the declared length (else the old file's, else the estimate), so that
  the done bytes cannot pass the total.
- Both test files use a scripted `std::net::TcpListener` server, not `tiny_http`: it can cut, stall and hold a body.

## Concerns (decided)

- **The manifest sizes are estimates.** The user can fill in exact ones later; nothing depends on it. An estimate must stay above half of the real
  size, or the download is refused; the current two are meant as the approximate sizes.
- **`mneme model-update` while the service downloads:** both may append to one `.part`; the hash then fails and the next try starts from 0. No lock
  file: rare and self-healing.
- **A file that is being copied by hand** counts as verified in `status` until a load. A load then fails on the hash; the size or time changes when
  the copy goes on or ends, so it is checked again.
- **A file replaced after the engine loaded** is noticed at the next start. The engine in memory is good.
- **A load failure with unchanged files** (for example out of memory) is not tried again by itself; `model_update` or a restart does.
- **A timed-out status read** holds its `Arc<RootIndex>`; after `remove_root` the index folder may then stay ("cannot delete", logged). It needs a
  dead share.
- The model folder's `metadata` calls in `status` are not under the 1 s limit: the model is local in every shipped setup.

## Acceptance criteria

- [ ] A wrong `bytes` estimate does not change the outcome of a download or a load.
- [ ] A model that arrives by `model_update`, CLI or copy gives vector search without a restart, also for documents indexed before.
- [ ] `status` reads no model content; a replaced file is found before a load.
- [ ] No download call waits longer than the limits in silence; every failure in the state table can be retried and succeeds.
- [ ] No file is renamed or loaded unless its SHA-256 is the pinned one; no setting changes URL, hash or check.
- [ ] `status.model.engine`, `engineError`, `download.error` as specified.
- [ ] `status` returns within about 1 s when a root's read hangs, and shows correct counts right after a write.
- [ ] README, guide, tool descriptions and module comments are true. `cargo test` of the crate passes.

## Files that need no change

`mneme/assets/models.json`, `Cargo.lock`, `mneme/src/index/`, `mneme/src/store/` (`rename_retry` is already `pub(crate)`), `mneme/src/markdown/`, `mneme/src/watcher/`,
`mneme/src/roots/{lifecycle,root,config_file,place}.rs`, `mneme/src/config.rs`, `mneme/src/error.rs`, `mneme/src/mcp/{params,results,subscriptions}.rs`,
`mneme/tests/{embed,roots,concurrency}.rs`, `scripts/dev-mneme-model.mjs`, all TypeScript (US-2564 reads the new fields).

## Files changed

| File | Change |
|------|--------|
| `mneme/Cargo.toml` | `ureq` `~3.3` |
| `mneme/src/model/mod.rs` | thin public functions, new status fields |
| `mneme/src/model/store.rs` | new: entry, folder, remembered checks, provision |
| `mneme/src/model/download.rs` | new: state table, limits, transport wrapper |
| `mneme/src/embed/mod.rs` | `LazyEmbedder` resolves again; engine state; loader |
| `mneme/src/embed/worker.rs` | source per job; `available() -> bool` |
| `mneme/src/indexer/job.rs` | one line: `!emb.available()` |
| `mneme/src/roots/mod.rs` | `request_pass_all` |
| `mneme/src/mcp/mod.rs` | `with_model`, `ModelSetup`, search note, model code moved out |
| `mneme/src/mcp/model_tools.rs` | new: download job, model status |
| `mneme/src/mcp/last_known.rs` | new: read with limit |
| `mneme/src/mcp/root_tools.rs` | `status` uses it |
| `mneme/src/mcp/server.rs` | two tool descriptions |
| `mneme/src/main.rs` | CLI `status` checks the hash |
| `mneme/tests/model.rs`, `mneme/tests/model_lifecycle.rs` | new tests |
| `mneme/README.md`, `mneme/assets/wiki-guide.md` | texts |
