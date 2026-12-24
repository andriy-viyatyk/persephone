# Mneme

**Mneme** is Persephone's knowledge-base / vector-memory service — a standalone, single-binary
Rust application that indexes a tree of markdown documents for full-text and semantic search,
exposed over a single MCP interface. Files on disk are the source of truth; the index is a
derived, rebuildable artifact.

This crate is **self-contained and extraction-ready**: it builds and tests in isolation with no
dependency on the Persephone repo, so it can later be split into its own repository or used as an
Azure container build context.

> **What it does:** loads its config and a set of markdown roots; parses each document
> (frontmatter + heading chunker) into a per-root SQLite index (FTS5 + `sqlite-vec`); keeps that
> index in sync with the files via an indexer + always-on file watcher; and exposes a file-like
> tool surface over an MCP server (Streamable HTTP). Semantic search is backed by an embedding
> engine (ONNX Runtime, CPU): chunks are embedded into `chunks_vec`, and `search` serves `text`
> (FTS5 `bm25`), `vector` (KNN), and `hybrid` (FTS + KNN fused with Reciprocal Rank Fusion — the
> default) modes. FTS works with no model present; `vector`/`hybrid` degrade to text (with a note)
> until the embedding model is provisioned. A dedicated embedding worker + priority queue
> (interactive query/edit embeds preempt bulk reindex), a WAL writer + read-only connection pool
> per root, and a cancellable, progress-emitting, single-flight reindex job keep search and edit
> responsive during a bulk reindex.

## Build & test

```bash
cargo build --release    # → target/release/mneme.exe
cargo test               # integration tests (tests/)
```

The binary is built in CI (`.github/workflows/publish.yml`) and shipped beside `persephone.exe`
via electron-builder `extraFiles`. It is **not** wired into `npm start` / `npm run dist`; build it
with `cargo` directly during development.

## CLI

```bash
mneme status                # load config, list roots + indexable file counts + model status
mneme reindex [path?]       # reconcile the index with the files (sync); path "{root}" scopes
mneme watch                 # watch every root + reconcile on change (runs until Ctrl-C)
mneme serve [--port N]      # run the MCP server (Streamable HTTP, loopback /mcp) — text-search mode
mneme model-update          # download/verify the configured embedding model
mneme model-update --force  # re-download even if already present
mneme embed "<text>"        # embed text + print provider/dims/norm (debug)
mneme embed "<text>" --query  #   …treating the text as a search query
mneme search "<query>"      # ranked search across all roots (debug; --mode text|vector|hybrid, --top-k N)
mneme --config <path>       # explicit config file (else $MNEME_CONFIG, else the OS config dir)
```

## MCP surface

`mneme serve` binds loopback (`127.0.0.1`, no auth) and serves MCP over **Streamable HTTP** at
`/mcp`. It prints a single stdout readiness line (`listening on <bind>:<port>`) once bound — the
spawner waits for it — and logs to stderr. Connect MCP Inspector or a Claude chat to
`http://127.0.0.1:<port>/mcp` to drive it.

Tools: file-like `read`/`write`/`upload`/`edit`/`delete`/`mkdir`/`rename`/`glob`/`grep`
(these present the **whole root** like a filesystem — every file, markdown or not, only `.mneme/`
hidden; `include`/`ignore` configure indexing/search, not file visibility. `read` returns
images (png/jpg/gif/webp) as a viewable picture and other binary as a notice; `upload` stores a
binary file from base64 (listable, not indexed). `delete` removes a file **or a folder
recursively**, permanently, and refuses a whole root; `mkdir` creates an empty folder; `rename` moves/renames a
file or folder, refuses any existing destination, allows a change of letter case only and works between roots
on one drive (the index follows). `grep` scans text
files only (binary skipped) and adds `tags`/`dateRange` metadata filters over `.md` docs + a `-n`
line-number toggle); `search` (`mode` `text` | `vector` | `hybrid`, default `hybrid`; `vector`/`hybrid`
degrade to text with a note when no model is provisioned); views `tree` (lists directories incl.
empty ones)/`timeline`/`tags`;
management `add_root`/
`remove_root` (also deletes the root's `.mneme` index folder, except for an unavailable root)/`list_roots`/`reindex`/`status`/`index_delete`/
`model_update` (downloads/verifies the configured model — synchronous, may take minutes on
first run). Resources: documents/attachments at `mneme://{root}/{path}` (text or base64 blob), the
agent guide at `mneme://guide`, and a JSON `status` snapshot at `mneme://status`. Resource
subscriptions are advertised (`resources.subscribe` + `listChanged`): subscribe to a document URI
and the always-on watcher emits `notifications/resources/updated { uri }` when that file changes on
disk; add/remove/rename emit `notifications/resources/list_changed`.

`write`, `upload` and `edit` replace a file in one step (a temporary file beside it, then a rename), one change
per root at a time. `read` shows UTF-8 only; `edit` needs UTF-8, matches CRLF and LF alike and keeps the file's
line endings and byte order mark. No address leaves its root, through a link or another spelling. A replaced file
gets the folder's permissions: on Windows its own ACL and alternate streams are not carried over, and hard links are broken.

A bad root does not stop the service: it has a state (`opening`, `ready`, `noIndex`, `unavailable`) and a
reason in `list_roots` and `status`, and Mneme opens it again when it can.

## Model provisioning

FTS-based `search` works with no model on disk. Downloading the embedding model enables
vector/hybrid search. To download and verify the default model:

```bash
mneme model-update          # download gte-multilingual-base-int8 to the default cache
mneme model-update --force  # re-download even if files are already verified
mneme status                # also shows model dir + complete: true/false
```

The provisioner:
- Downloads each file to `<dest>.part`, feeding a SHA-256 hasher as bytes arrive.
- Sends `Range: bytes=<offset>-` if a `.part` already exists (resume support).
- If the server returns 200 instead of 206 (ignores Range), discards the stale `.part` and
  restarts from byte 0.
- On completion verifies SHA-256; on mismatch deletes `.part` and returns an error.
- On success renames `.part` → final path (atomic on Windows via `MoveFileEx`/`rename`).

Cache layout:
```
<cache_base>/<name>-<precision>-v<version>/
  model.onnx
  tokenizer.json
```

Default cache base: `<os-config-dir>/persephone/data/mneme/models`. Override with
`[model] path = "..."` in `mneme.toml` (see `mneme.example.toml`).

## Embedding engine

Once the model is provisioned, the embedding engine turns text into a normalized **768-dim**
vector via ONNX Runtime (`ort`) + HuggingFace `tokenizers`. `gte-multilingual-base` is a GTE
encoder: the sentence embedding is the **CLS** token of the last hidden state, L2-normalized, with
**no** instruction prefix (unlike the E5/Qwen families).

Inference runs on the **CPU** execution provider — there is no GPU setting. A DirectML/GPU path
was implemented and benchmarked, but for this small int8 model with dynamically-shaped
per-document batches, DirectML repeatedly recompiled kernels per input shape (stalling with the GPU
idle) and came out **slower** than CPU, which already runs int8 inference fast. It was removed —
simpler, and the install carries no DirectML dependency.

```bash
mneme embed "how do I cancel my subscription" --query   # → provider, dims=768, L2-norm≈1, sample
```

## Hybrid search

During indexing, each chunk's passage embedding is written into `chunks_vec` (keyed by chunk
rowid). `search` then offers three modes:

- **text** — FTS5 `bm25()` ranking (works with no model).
- **vector** — KNN over `chunks_vec`. Metadata filters (subtree / tags / date) become a
  candidate-id pre-filter (`WHERE rowid IN (…)`) so the KNN only ranks matching chunks. Vectors
  are L2-normalized, so the default L2 metric orders identically to cosine.
- **hybrid** (default) — runs both lanes and fuses them per-document with **Reciprocal Rank
  Fusion** (`score = Σ 1/(60 + rank)`). FTS catches exact identifiers; vector catches paraphrases.

Results are one row per document (best chunk wins the snippet) and **returned best-first** — the
`score` field is a mode-dependent ranking scalar, so rely on order, not the number. When the model
is not provisioned, `vector`/`hybrid` degrade to text results with a `note`.

Embedding happens **inline** under the per-root index lock: a first-time bulk reindex is slow (the
dedicated worker + priority queue + progress notifications that make it responsive are described in
[Concurrency & responsiveness](#concurrency--responsiveness)); incremental single-document embeds
are fast. If the model is provisioned *after* a root
was already indexed, the next reconcile **backfills** vectors for the existing documents (the
mtime+size fast-path still re-embeds a document that has no vectors yet) — no full rebuild.

```bash
mneme embed  "how do I cancel my subscription" --query   # → provider, dims=768, L2-norm≈1, sample
mneme search "how do I cancel my subscription"           # ranked hits (--mode text|vector|hybrid)
```

## Concurrency & responsiveness

Embedding is CPU-bound and serialized behind one model session, so Mneme must keep search and
edit prompt while a bulk reindex runs. Three pieces cooperate:

- **One embedding worker + priority queue.** A dedicated thread (`embed/worker.rs`) owns the model
  session and drains two lanes: an unbounded **interactive** lane (a search query, a just-edited
  doc) and a bounded **bulk** lane (reindex batches → backpressure). It serves all queued
  interactive jobs before each bulk job, so an interactive embed's worst-case wait during a
  reindex is one in-flight bulk batch. Submit through the cloneable `EmbedHandle`; with no model
  provisioned every embed returns `None` and callers degrade to FTS.
- **WAL writer + read-only pool per root.** `index/pool.rs`'s `RootIndex` pairs the single writer
  (`Mutex<IndexDb>`) with a small pool of read-only connections over the same WAL DB. Searches and
  `status` read from the pool — concurrently with the writer, seeing the last committed
  snapshot (eventually consistent during a reindex). `sqlite-vec` is a process-global
  auto-extension, so KNN works on pooled readers too.
- **Cancellable, single-flight reindex job.** `indexer/job.rs`'s `JobManager` runs the two-phase
  `reconcile_job` (scan/upsert under brief per-file writer locks → embed off the lock on the
  worker → write vectors in brief locked batches). `reindex` runs a fresh pass and streams
  MCP progress notifications (when the client sends a `progressToken`); the client's
  `notifications/cancelled` (`ctx.ct`) stops it cleanly mid-pass — already-written vectors persist
  and a follow-up reconcile finishes the remainder idempotently. The watcher and the deferred
  startup reconcile trigger **coalesced** passes (a burst collapses to one extra pass); `status`
  reports each root's latest `{phase, processed, total}` snapshot.

## Crate-wide invariants

- **stdout is not for ad-hoc output.** All diagnostics go through `tracing` to **stderr**. stdout is
  reserved for the single startup readiness line the MCP HTTP server prints so a parent
  process (Persephone) knows it is listening before connecting. Never `println!` outside that
  readiness handshake or the `status` command's human-facing report.
- **Single transport.** Mneme speaks MCP over **Streamable HTTP** only — used by both Persephone and
  AI agents, so one running instance serves many clients. Local binds `127.0.0.1` with no auth;
  networked/Azure adds bearer/OAuth.
- **One owner of roots.** Only `roots/` changes the root list, opens or closes an index and a watcher, and writes
  `[[roots]]`. A root's problem becomes its state; it never fails the start.
- **One owner of file changes.** Only `store/` changes documents (under the root's edit lock, through `replace.rs`).
  A path reaches the disk only through `address.rs` and `resolve.rs`.
- **The index is disposable, the files are not.** A damaged database is moved aside and rebuilt.

## Module layout

```
src/
├─ main.rs        CLI (clap): serve / reindex / watch / status / model-update / embed / search
├─ config.rs      Config + figment load (file + env + flags)
├─ embed/         Embedding engine — ort session + tokenizer, CPU
│  ├─ mod.rs      Embedder trait, OnnxEmbedder (load/encode/CLS-pool/L2-normalize), EP selection,
│  │              LazyEmbedder (shared build-once cell for the index + search paths)
│  └─ worker.rs   EmbedWorker thread + EmbedHandle — priority queue (interactive > bulk)
├─ error.rs       MnemeError
├─ model/         Model provisioner — download/verify embedding model files
│  └─ mod.rs      manifest, cache_base, model_dir, download_file, provision, status
├─ store/         Document Store
│  ├─ mod.rs      read/write/edit/delete/read_bytes/list/glob/grep over roots
│  ├─ address.rs  {root}/{path} parsing + the one check of a path segment
│  ├─ resolve.rs  the real path inside the root and the disk spelling (the index key)
│  ├─ replace.rs  the one writer (temporary file + rename), temporary names
│  ├─ text.rs     UTF-8, another encoding or binary
│  ├─ walk.rs     include-allowlist + ignore-rules walk (the `ignore` crate)
│  ├─ glob.rs     glob (globset)
│  ├─ grep.rs     grep streaming regex scan + output modes
│  └─ edit.rs     string-replace edit
├─ roots/         the only owner of the root list, their indexes and watchers
│  ├─ mod.rs      Roots — open/get/add/remove/set_filters/reindex; timing constants
│  ├─ root.rs     Root, its state and accessors
│  ├─ lifecycle.rs  a root's thread: open, check, lose, return, retire
│  ├─ place.rs    name rules, overlap key, folder identity
│  └─ config_file.rs  edits one `[[roots]]` entry of the config, keeps the rest
├─ markdown/      frontmatter parse + heading chunker
│  ├─ mod.rs      parse_document → ParsedDoc { meta, chunks }
│  ├─ frontmatter.rs  split `---` block, resolve title/tags/created/verified (read-time fallbacks)
│  └─ chunker.rs  heading-based chunker + size cap (pulldown-cmark); plain-text fallback
├─ index/         per-root SQLite index (bundled SQLite + FTS5 + sqlite-vec)
│  ├─ mod.rs      IndexDb — open_or_create / open_readonly / meta / upsert / delete / doc_state;
│  │              search_text (FTS) / search_vector (KNN) / search_hybrid (RRF);
│  │              chunk_texts_for + write_chunk_vectors (embed split)
│  ├─ open.rs     create / verify / move a damaged database aside
│  ├─ pool.rs     RootIndex (Mutex writer + read-only ReadPool over the WAL DB)
│  ├─ schema.rs   DDL + SCHEMA_VERSION + sqlite-vec auto-extension registration
│  ├─ vector.rs   f32 BLOB packing + Reciprocal Rank Fusion (rrf_merge)
│  └─ path.rs     versioned path + modelId + .mneme/.gitignore
├─ indexer/       keeps the index in sync with the files
│  ├─ mod.rs      reconcile_root (sync, inline embed) / reconcile_job (2-phase, off-lock embed,
│  │              cancellable + progress) / index_one / single_doc_index
│  └─ job.rs      JobManager — single-flight per root, progress snapshots, cancellation
├─ watcher/       always-on debounced notify watcher per root
│  └─ mod.rs      RootWatcher (requests a coalesced pass on change; .mneme self-trigger guard)
└─ mcp/           MCP server (sole interface) — Streamable HTTP, loopback
   ├─ mod.rs      ServerState (tool logic, spawn_blocking) + serve glue
   ├─ root_tools.rs  list_roots / add_root / remove_root / root_config / reindex / status / index_delete
   ├─ server.rs   MnemeServer — rmcp tool_router + ServerHandler (resources)
   ├─ params.rs   tool request types (Deserialize + JsonSchema)
   └─ results.rs  tool result types (Serialize → structured content)
```

## Index layout

The index is a **derived, rebuildable** artifact — one SQLite DB per wiki root, inside the root:

```
<wiki-root>/.mneme/
├─ .gitignore                          "*" — the index self-excludes from version control
└─ <modelId>/index-v<schemaVer>.db     e.g. gte-multilingual-base-int8/index-v1.db
```

The path encodes the `(model+precision, schema version)` identity: a model/precision or schema
change selects a *new* path → a fresh DB → full rebuild from the files, with old DBs kept (no
migration code). Tables: `documents` (effective frontmatter + content hash + mtime/size),
`chunks` (heading + text + ordinal), `chunks_fts` (FTS5), `chunks_vec` (`sqlite-vec` vec0 —
one normalized passage embedding per chunk, populated during indexing when a model is present),
`meta` (model, precision, dims, schema version). FTS-only text search works with no model present.

A damaged database (not a database, corrupt, tables or `meta` incomplete, another schema version inside) is
renamed with its `-wal`/`-shm` to `<name>.<UTC time>.bad` and built again; the new set and one older are
kept. A database that is busy, locked or unreadable is never moved.

The index is kept current by the **indexer**: a reconcile (walk → mtime+size fast-path →
content-hash dedup → index new / re-process changed / drop deleted) runs synchronously
(`mneme reindex`) and as a deferred, non-blocking job shortly after start, while an always-on
debounced `notify` **watcher** wakes a reconcile whenever files change on disk outside Mneme.

See [`mneme.example.toml`](mneme.example.toml) for the documented config.
