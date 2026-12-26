# Mneme

**Mneme** is Persephone's knowledge-base / vector-memory service — a standalone, single-binary
Rust application that indexes a tree of markdown documents for full-text and semantic search,
exposed over a single MCP interface. Files on disk are the source of truth; the index is a
derived, rebuildable artifact.

This crate is **self-contained and extraction-ready**. It builds and tests on its own, apart from
the icon `../assets/icon.ico` that `build.rs` puts into the Windows binary; it can later be split
into its own repository or used as an Azure container build context.

> **What it does:** loads its config and a set of markdown roots; parses each document
> (frontmatter + heading chunker) into a per-root SQLite index (FTS5 + `sqlite-vec`); keeps that
> index in sync with the files via an indexer + always-on file watcher; and exposes a file-like
> tool surface over an MCP server (Streamable HTTP). Semantic search is backed by an embedding
> engine (ONNX Runtime, CPU): chunks are embedded into `chunks_vec`, and `search` serves `text`
> (FTS5 `bm25`), `vector` (KNN), and `hybrid` (FTS + KNN fused with Reciprocal Rank Fusion — the
> default) modes. FTS works with no model present; `vector`/`hybrid` degrade to text (with a note)
> until the embedding model is provisioned. One embedding thread (queries go first), a WAL writer
> + read-only connection pool per root, and one indexing worker per root keep search and edit
> responsive while documents are embedded.

## Build & test

```bash
cargo build --release    # → target/release/mneme(.exe)
cargo test               # unit and integration tests; tests that need the model are ignored
```

The binary is built in CI (`.github/workflows/publish.yml`) and shipped beside the application executable
via electron-builder `extraFiles`. It is **not** wired into `npm start` / `npm run dist`; build it
with `cargo` directly during development.

## CLI

```bash
mneme status                # load config, list roots + file counts + model status
mneme reindex [path?]       # bring the index up to the files and wait; path "{root}" scopes
mneme watch                 # watch every root + reconcile on change (runs until Ctrl-C)
mneme serve [--port N] [--exit-with-parent]   # run the MCP server (Streamable HTTP, loopback /mcp)
mneme model-update          # download/verify the configured embedding model
mneme model-update --force  # re-download even if already present
mneme embed "<text>"        # embed text + print provider/dims/norm (debug)
mneme embed "<text>" --query  #   …treating the text as a search query
mneme search "<query>"      # ranked search across all roots (debug; --mode text|vector|hybrid, --top-k N, default 10)
mneme --config <path>       # explicit config file (else $MNEME_CONFIG, else the OS config dir)
mneme --verbose <command>   # debug log
```

## MCP surface

`mneme serve` listens on this computer only (`[transport] bind`: 127.0.0.0/8, `::1` or `localhost`;
any other address stops the start with a message that names the file and the line; no auth) and serves
MCP over **Streamable HTTP** at `/mcp`. It prints a single stdout readiness line
(`listening on <address>:<port>`, the address it listens on) once bound — the spawner waits for it — and
logs to stderr. With `--exit-with-parent` it stops when its standard input reaches the end, that is when
the program that started it is gone; without the flag standard input is never read.
`serve` also writes its log to `mneme.log` beside the config file, truncated at each start. A request with
a foreign `Origin` header is refused.
Connect MCP Inspector or a Claude chat to
`http://127.0.0.1:<port>/mcp` to drive it.

Tools: file-like `read`/`write`/`upload`/`edit`/`delete`/`mkdir`/`rename`/`glob`/`grep`/`stat`
(these present the **whole root** like a filesystem — every file, markdown or not, only `.mneme/`
hidden; `include`/`ignore` configure indexing/search, not file visibility. `read` returns
images (png/jpg/gif/webp, up to 5 MiB) as a viewable picture and other binary as a notice; `upload` stores a
binary file from base64 (indexed only when it matches `include`). `delete` removes a file **or a folder
recursively**, permanently, and refuses a whole root; `mkdir` creates an empty folder; `rename` moves/renames a
file or folder, refuses any existing destination, allows a change of letter case only and works between roots
on one drive (the index follows). `grep` scans text
files only (binary skipped) and adds `tags`/`dateRange` metadata filters over indexed documents + a `-n`
line-number toggle). `glob` and `grep` name what they cannot read in `skipped`; `stat` says whether a file or
folder exists, with its size and time of change; `search` (`mode` `text` | `vector` | `hybrid`, default `hybrid`; `vector`/`hybrid`
degrade to text with a note when no model is usable); views `tree` (lists directories incl.
empty ones)/`timeline`/`tags`;
management `add_root`/
`remove_root` (deletes `.mneme` when the root is `ready` or `noIndex`)/`list_roots`/`root_config`/`reindex`/`status`/`index_delete`/
`model_update` (downloads and verifies the configured model in the background; `status` shows the
progress). Resources: documents/attachments at `mneme://{root}/{path}` (text or base64 blob), the
agent guide at `mneme://guide`, and a JSON `status` snapshot at `mneme://status`. Resource
subscriptions are advertised (`resources.subscribe` + `listChanged`): subscribe to a document URI
and the always-on watcher emits `notifications/resources/updated { uri }` when that file changes on
disk; `notifications/resources/list_changed` follows files added, removed or renamed, a watch error, a replaced
folder, and a root becoming unavailable or usable again. A folder that is created, moved or deleted
also sends `resources/updated` for the subscribed documents below it.

`write`, `upload` and `edit` replace a file in one step (a temporary file beside it, then a rename), one change
per root at a time. `read` shows UTF-8 only; `edit` needs UTF-8, matches CRLF and LF alike and keeps the file's
line endings and byte order mark. No address leaves its root, through a link or another spelling. On Windows a
replaced file gets the folder's permissions (its own ACL and alternate streams are not carried over); creation time
and the hidden, system and not-indexed attributes are kept. On Linux its permissions are kept. Hard links are broken.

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
- Downloads each file to `<dest>.part` and continues a `.part` with `Range: bytes=<offset>-`. A 200
  answer, a 416 or a range from another position starts again from byte 0.
- Gives up after 30 s without a connection, without an answer or without a byte of the body. A
  download that stops keeps its `.part`, and the next try continues it.
- Verifies the SHA-256 of the finished `.part` and renames it only when it is the pinned one; else it
  deletes it. A complete `.part` whose rename was refused is checked and renamed without a request.
- Treats `bytes` of `assets/models.json` as an estimate: it feeds the progress bar, and a file of
  more than twice that is refused. The URL, the hash and the check cannot be set by any config.

A loaded model's files are hashed once per size and time of change. `status` reads no content: a
file that is there counts as verified until a hash check said otherwise (the CLI `mneme status`
does check).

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

Inference runs on the **CPU** execution provider; there is no GPU setting: for this small int8 model
with varying batch shapes DirectML was slower than the CPU, and the installer ships no DirectML.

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
is not usable or the embedder is busy or fails, `vector`/`hybrid` degrade to text results with a
`note`. `topK` is at most 4096.

Vectors are made in the background by the root's indexing worker, a few chunks at a time, after the
document rows are written: text search is current first, vector search a moment later. Each batch is
stored, so a restart or a cancel keeps what is done, and a model that arrives *after* a root was
indexed (`model_update`, the CLI or a copy by hand) is used without a restart: the next pass or vector
search finds it, and the missing vectors are made — no full rebuild.

A document that cannot be embedded costs only itself: it is counted in `errors` and not tried again
until it changes, a `reindex` is asked for or the service starts again (five failures in a row are a
failure of the engine, and the pass ends with an error). A pass that failed or counted errors in its
scan is repeated by itself: after 30 s, then doubling up to 30 min.

```bash
mneme embed  "how do I cancel my subscription" --query   # → provider, dims=768, L2-norm≈1, sample
mneme search "how do I cancel my subscription"           # ranked hits (--mode text|vector|hybrid)
```

## Concurrency & responsiveness

Embedding is CPU-bound and serialized behind one model session, and can run for hours on a large
root. Search, edits and changes on disk do not wait for it:

- **One embedding thread, two lanes.** `embed/worker.rs` owns the model session. It serves all queued
  **queries** before the next **passage** batch (8 chunks). A caller can leave: a search after 10 s
  (it answers by text, with a note), an indexing pass when it is cancelled; its job is skipped.
  Without a usable model every embed returns `None` and callers degrade to FTS; a failed load is tried
  again when the model's files change or after `model_update`. The model uses half of the logical
  processors.
- **WAL writer + read-only pool per root.** `index/pool.rs`'s `RootIndex` pairs the single writer
  (`Mutex<IndexDb>`) with a small pool of read-only connections over the same WAL DB. Searches and
  `status` read from the pool — concurrently with the writer, seeing the last committed
  snapshot. `sqlite-vec` is a process-global auto-extension, so KNN works on pooled readers too.
- **One indexing worker per root.** `indexer/job.rs` runs at most one thread per root, which the
  watcher, the startup, filter changes, file operations and `reindex` only ask. A pass scans and
  writes the rows, then embeds; between two batches it takes new requests and scans again, after
  embedding at least as long as its last scan took (at most 10 s). `reindex` waits for its pass,
  streams MCP progress (at least every 5 s when the client sends a `progressToken`) and leaves at
  once on `notifications/cancelled`. `status` shows each root's latest
  `{phase, processed, total, errors, error}`.
- **File operations** update the text rows in the same call; only vectors are made later. A renamed
  folder keeps its rows and vectors. A failed index step does not fail the operation: the answer names
  it in a second text block.

`serve` ends within a few seconds after Ctrl-C, also during a scan, an embedding or a waiting `reindex`.

## Crate-wide invariants

- **stdout of `serve` carries one line**, the readiness line, which tells a parent process (Persephone)
  that it is listening before it connects; diagnostics go to **stderr** through `tracing`. The other CLI
  commands print their result to stdout.
- **Single transport.** Mneme speaks MCP over **Streamable HTTP** only — used by both Persephone and
  AI agents, so one running instance serves many clients. It listens on loopback only, with no auth.
- **One owner of roots.** Only `roots/` changes the root list, opens or closes an index and a watcher, and writes
  `[[roots]]`. A root's problem becomes its state; it never fails the start.
- **One owner of file changes.** Only `store/` changes documents (under the root's edit lock, through `replace.rs`).
  A path reaches the disk only through `address.rs` and `resolve.rs`.
- **The index is disposable, the files are not.** A damaged database is moved aside and rebuilt.

## Module layout

```
src/
├─ main.rs        CLI (clap): serve / reindex / watch / status / model-update / embed / search
├─ lib.rs         the library's modules
├─ config.rs      Config + figment load (file + env + flags)
├─ embed/         Embedding engine — ort session + tokenizer, CPU
│  ├─ mod.rs      Embedder trait, OnnxEmbedder (load/encode/CLS-pool/L2-normalize),
│  │              LazyEmbedder (loads the model when it is there; engine state)
│  └─ worker.rs   EmbedWorker thread + EmbedHandle — two lanes (queries > passages)
├─ error.rs       MnemeError
├─ model/         Model provisioner — download/verify embedding model files
│  ├─ mod.rs      manifest, cache_base, model_dir, status types
│  ├─ store.rs    ModelStore: the configured model's files, remembered hash checks, provision
│  └─ download.rs one file: request, resume, silence limit, verify, rename
├─ store/         Document Store
│  ├─ mod.rs      read/write/edit/delete/mkdir/rename/stat/listing/glob/grep over roots
│  ├─ address.rs  {root}/{path} parsing + the one check of a path segment
│  ├─ resolve.rs  the real path inside the root and the disk spelling (the index key)
│  ├─ replace.rs  the one writer (temporary file + rename), temporary names
│  ├─ text.rs     UTF-8, another encoding or binary
│  ├─ walk.rs     the index walk and the file tools' walk; unreadable entries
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
│  └─ chunker.rs  heading-based chunker + size cap (pulldown-cmark)
├─ index/         per-root SQLite index (bundled SQLite + FTS5 + sqlite-vec)
│  ├─ mod.rs      IndexDb — open_or_create / open_readonly / meta / upsert / delete / doc_state;
│  │              search_text (FTS) / search_vector (KNN) / search_hybrid (RRF);
│  │              chunks_without_vectors + write_chunk_vectors; delete_below / move_below
│  ├─ open.rs     create / verify / move a damaged database aside
│  ├─ pool.rs     RootIndex (Mutex writer + read-only ReadPool over the WAL DB)
│  ├─ schema.rs   DDL + SCHEMA_VERSION + sqlite-vec auto-extension registration
│  ├─ vector.rs   f32 BLOB packing + Reciprocal Rank Fusion (rrf_merge)
│  └─ path.rs     versioned path + modelId + .mneme/.gitignore
├─ indexer/       keeps the index in sync with the files
│  ├─ mod.rs      scan (walk → rows) / index_one / reindex_file
│  └─ job.rs      the root's worker: requests, passes, embedding, waiters, retry
├─ watcher/       always-on debounced notify watcher per root
│  └─ mod.rs      RootWatcher (requests a pass on change; .mneme self-trigger guard)
└─ mcp/           MCP server (sole interface) — Streamable HTTP, loopback
   ├─ mod.rs      ServerState (tool logic, spawn_blocking) + serve glue
   ├─ index_follow.rs  the index rows after a file operation
   ├─ model_tools.rs  model_update (the download job) and status.model
   ├─ last_known.rs  status reads with a time limit
   ├─ root_tools.rs  list_roots / add_root / remove_root / root_config / reindex / status / index_delete
   ├─ server.rs   MnemeServer — rmcp tool_router + ServerHandler (resources)
   ├─ subscriptions.rs  resource subscriptions and the watcher's notifications
   ├─ params.rs   tool request types (Deserialize + JsonSchema)
   └─ results.rs  tool result types (Serialize → structured content)
```

## Index layout

The index is a **derived, rebuildable** artifact — one SQLite DB per wiki root, inside the root:

```
<wiki-root>/.mneme/
├─ .gitignore                          "*" — the index self-excludes from version control
└─ <modelId>/index-v<schemaVer>.db     e.g. gte-multilingual-base-int8/index-v2.db
```

The path encodes the `(model+precision, schema version)` identity: a model/precision or schema
change selects a *new* path → a fresh DB → full rebuild from the files, with old DBs kept (no
migration code). Tables: `documents` (effective frontmatter + content hash + mtime/size), `doc_tags`,
`chunks` (heading + text + ordinal), `chunks_fts` (FTS5), `chunks_vec` (`sqlite-vec` vec0 —
one normalized passage embedding per chunk, filled in the background when a model is usable),
`meta` (model, precision, dims, schema version). FTS-only text search works with no model present.

A damaged database (not a database, corrupt, tables or `meta` incomplete, another schema version inside) is
renamed with its `-wal`/`-shm` to `<name>.<UTC time>.bad` and built again; the new set and one older are
kept. A database that is busy, locked or unreadable is never moved.

The index is kept current by the **indexer**: a scan (walk → mtime+size fast-path → content-hash
dedup → index new / re-process changed / drop deleted) followed by embedding, on the root's worker.
It is asked for by `reindex`, shortly after start, by an always-on debounced `notify` **watcher**
whenever files change on disk, by a filter change, by file operations, when a model arrives, when a
root is opened again, and as the retry of a pass with problems.

See [`mneme.example.toml`](mneme.example.toml) for the documented config.
