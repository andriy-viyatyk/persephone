# US-2646: Mneme: one current story

Epic: [EPIC-286](../../epics/EPIC-286.md). Review finding NAT-7 in [12-native-crates.md](../../reviews/code-review-2026-12-24/12-native-crates.md).

## Goal

Every text about Mneme (README, agent guide, example config, tool and parameter texts, comments, architecture page, user guide) says how Mneme works now, and the unused code is gone.

## Background

- Agents read three texts: `mneme/assets/wiki-guide.md` (served as `mneme://guide`, compiled in by `include_str!` in `mneme/src/mcp/server.rs`), the `#[tool(description)]` and `INSTRUCTIONS`
  strings in that file, and the parameter doc comments in `mneme/src/mcp/params.rs` / `results.rs` (they become the JSON schemas). A change of any of them needs a rebuild of `mneme.exe`.
- Already fixed since NAT-7 was written (change nothing for these): `model_update` is described as a background download (EPIC-274); embedding is no longer inside `write`; `model_update` no longer
  names `wiki_status`; `store/walk.rs` already says the file tools use `walk_tree`.
- `DocumentStore::delete`, named as dead by the review, is live: `ServerState::delete_doc` (`mcp/mod.rs`) calls it. Keep it.
- Three texts name a document. **Address** `{root}/{path}`: what every tool takes and what `search`, `glob`, `grep` return, written as is. **Resource URI** `mneme://{root}/{path}`: what
  `resources/read`, subscriptions and the `uri` of `tree` / `timeline` use, raw, no percent-encoding (`read_resource` only strips the prefix). **Link**: Persephone's percent-encoded form for
  documents and the app (`src/shared/mneme-link.ts`, `toMnemeHref`); the server does not decode it.
- Baseline (2026-12-25, `mneme/`): `cargo test` 238 passed, 0 failed, 3 ignored (need a model). `cargo clippy --all-targets`: 5 distinct warnings (4 in the lib, repeated by "lib test"; 1 in the
  `hybrid_search` test): 3 `map_or`, 1 collapsible `if`, 1 `bool::then` closure.

## Implementation Plan

- [x] 1. Remove the dead code (part A), with its test changes.
- [x] 2. Replace the agent guide (part B).
- [x] 3. Correct the tool, instruction, parameter and result texts (part C).
- [x] 4. Correct the README (part D) and `mneme.example.toml` (part E).
- [x] 5. Correct comments and CLI texts (part F).
- [x] 6. Correct `doc/architecture/mneme.md` and `assets/guides/mneme.md` (part G).
- [x] 7. Run the checks (part H).

## A. Dead code

| Item (file) | Callers today | Tests that use it; what still covers the behavior | Decision |
|---|---|---|---|
| `chunk_plain` (`markdown/chunker.rs`) | none | none | Remove. Keep `split_capped` (used by `chunk_markdown`). |
| `SubscriptionRegistry::drop_session` (`mcp/subscriptions.rs`) | none (rmcp has no session-close hook) | none. A dead session is evicted when a send fails (`notify_updated`, `notify_list_changed`) | Remove. |
| `IndexDb::search_fts`, `FtsHit` (`index/mod.rs`) | none | `tests/index.rs`, `tests/indexer.rs`. The ranked path `search_text` uses the same `to_fts_match` | Remove. In both tests replace `search_fts(q, n)` with `search_text(q, &SearchFilter::default(), n)` (field `address` is the same; import `SearchFilter` in `indexer.rs`). In `fts_query_with_special_chars_is_sanitized_not_errored` drop the now duplicate calls and keep every query string. Keep `to_fts_match`. |
| `SearchParams::ext` (`mcp/params.rs`) | none reads it; Persephone never sends it (`MnemeRootEditorModel.runSearch`) | `tests/mcp.rs` builds `SearchParams { ext: None }` | Remove the field and that line. A caller that still sends `ext` gets the same answer as today: the struct has no `deny_unknown_fields` (schema has no `additionalProperties: false`), so the key is ignored. |
| `MnemeError::Yaml` (`error.rs`) | never constructed (`frontmatter.rs` falls back with `unwrap_or_else`) | none | Remove. |
| `IndexDb::root_name`, `RootIndex::root_name` (`index/mod.rs`, `index/pool.rs`) | none | none | Remove the methods (keep the fields that are read). |
| `model::status` (free function, `model/mod.rs`) | none (`ModelStore::status` is used) | none | Remove; line 108 doc "pure `status()` / `provision()` helpers" → "`ModelStore` and `provision()`". |
| `DocumentStore::read` (`store/mod.rs`) | none (`read_doc` uses `read_file` + `pick_lines`) | `tests/document_store.rs` (helper `read` and lines near 252, 371, 401, 567), all without offset/limit | Remove. The helper becomes `String::from_utf8_lossy(&store.read_bytes(&doc(address)).unwrap()).into_owned()`; the other calls use `read_bytes`. `pick_lines` stays. |
| `model::download_file` (`model/download.rs`, re-export in `model/mod.rs`) | none (`ModelStore` uses `fetch`) | `tests/model.rs` | Remove; tests call `download_file_limited(.., &DownloadLimits::default())`. Its doc comment moves to `download_file_limited`. |
| `OnnxEmbedder::load_from_files` (`embed/mod.rs`) | same file only | none | Make private; drop "(used by `load` and by tests)". |
| `ReadPool` (`index/pool.rs`, `pub use` in `index/mod.rs`) | `pool.rs` only | none | Make private, remove from the re-export, reword the doc link in `IndexDb::open_readonly`. |

Kept, with the reason (test seams of the integration tests, which see only `pub` items): `DocumentStore::from_roots` (folders-only store), `walk_root` + `WalkedFile` (the one way to assert the
index set from outside; `temporary_files_are_hidden`), `provision_entry` (provision into a chosen folder), `Roots::check_now`, `IndexDb::all_doc_paths`, `is_watch_ignored`, `classify_batch`,
`covers`, `loopback_host`. The `pub const` timing values in `roots/mod.rs` stay as the grouped tuning block.

## B. `mneme/assets/wiki-guide.md`: replace the whole file

False today in the current file: "Everything else ... always works" (L11-12: a root that is not ready serves nothing or no search); "the same form as the resource URI" with no word on links (L16);
`stat` listed as scope-able with an optional root and "always provide the root" (L27-29: `search`/`tree`/`timeline`/`tags`/`reindex` may omit it); "A path in other letter case reaches the same file"
(L36: Windows only); `upload` "not indexed/searched" (L71: an uploaded file that matches `include` is indexed by the watcher); `tags`/`dateRange` "`.md` documents" (L87: indexed documents, any
`include` glob); "Daily logs live at `log/YYYY/...`" read as a rule (L59: only the `log` tag and the file name count, `timeline` / `log_date` in `mcp/mod.rs`); `search` result `uri` not said to be
an address (L93-94); `list_roots` "when not ready, the `error`" (L109: a `ready` root can carry `not watched: ...`, `roots/lifecycle.rs`); `status` "index inventory" and `index_delete` "stale"
index (L115, L119: `status` shows the active index only); limits missing.

New text:

````markdown
# Mneme — agent guide

Mneme is a **knowledge base** built on folders of markdown documents. Each registered folder is a **root**: a wiki, notes, a worklog, or any markdown folder. The **files on disk are the source of
truth**; the search index is derived and rebuilt from them.

## Addresses

| Form | Example | Use |
|---|---|---|
| Address `{root}/{path}` | `work/C# notes.md` | Every tool argument, written as is. `search`, `glob` and `grep` answer with it. |
| Resource URI `mneme://{root}/{path}` | `mneme://work/C# notes.md` | `resources/read` and subscriptions, not percent-encoded. `tree` and `timeline` answer with it in `uri`. |
| Link | `mneme://work/C%23%20notes.md` | Inside documents and in Persephone. Space, control characters and ``% # ? ( ) [ ] < > " \ ` `` are percent-encoded. |

A link is not a tool argument: remove `mneme://`, drop a `#fragment` and decode the `%XX` sequences first. `list_roots` gives the root names.

- **Path tools** (`read`, `write`, `upload`, `edit`, `delete`, `mkdir`, `rename`) take a file or folder below a root; a bare root is refused. `stat` takes `{root}` or `{root}/{path}`.
- **Scopes** (`path` of `glob`, `grep`, `tree`, `reindex`; `subtree` of `search`, `timeline`, `tags`) take `{root}` or `{root}/sub`. Omit them for all roots. `reindex` of a sub path covers the whole root.
- Refused in every path: `.` and `..`, `.mneme` in any letter case, temporary names `.mneme-tmp-*.tmp`, and a link that leads outside the root or to a missing target. A link that stays inside works.
- On Windows `\` works as `/`; `:`, a trailing dot or space and device names such as `NUL` are refused; letter case does not matter. On Linux it does.
- A scope that does not exist gives an empty result. A scope that leads outside the root is an error.

## Files and documents

The file tools see the **whole root** like a file system: every file, markdown or not; only `.mneme/` is hidden. A root's `include` / `ignore` globs decide only what is **indexed** (`search`,
`tags`, `timeline`, and the `tags` / `dateRange` filters).

Optional YAML frontmatter at the top of a document:

```yaml
---
title:    My Document        # else the first H1, else the file name
tags:     [work, postgres]   # else none
created:  2026-01-15         # YYYY-MM-DD; else the file's creation time
verified: 2026-06-13         # "still valid as of"
---
```

`timeline` lists documents that carry the tag `log` and whose file name starts with `YYYY-MM-DD` (the usual place is `log/YYYY/YYYY-MM-DD.md`).

## File tools

- `read { path, offset?, limit? }` — UTF-8 text with its frontmatter; `offset` is the first line (from 1), `limit` the number of lines. A png, jpg, gif or webp of at most 5 MiB comes as a picture.
  A larger image, other binary files and text in another encoding give a notice.
- `write { path, content }` — create or replace a whole text file; parent folders are created.
- `upload { path, contentBase64 }` — create or replace a binary file from standard base64. A file that matches `include` is indexed like any other.
- `edit { path, old_string, new_string, replace_all? }` — exact replacement in a UTF-8 file. `old_string` must occur once unless `replace_all`. CRLF and LF match each other; line endings and the byte
  order mark are kept. UTF-16, other encodings and binary files are refused.
- `delete { path }` — a file, **or a folder with everything in it**, permanently (no Recycle Bin). A whole root is refused.
- `mkdir { path }` — an empty folder, with its parents.
- `rename { from, to }` — move or rename a file or folder, also between roots on one drive. An existing destination is refused, except a change of letter case only.
- `glob { pattern, path? }` — files whose address matches `pattern` (`work/**/*.md`; `*` does not cross `/`).
- `grep { pattern, path?, -i?, -n?, context?, output_mode?, tags?, dateRange? }` — regular expression over the text files (binary and UTF-16 files are skipped). `output_mode`:
  `files_with_matches` (default), `content` or `count`. `-i` ignores case; `-n` (default true) gives line numbers and `context` surrounding lines in `content`. `tags` (all required) and
  `dateRange { from?, to? }` (on `created`) keep only indexed documents.
- `stat { path }` — `{ exists, isDir, size?, mtime? }`. `mtime` is RFC 3339 UTC with nanoseconds: compare it as a string.

`write`, `upload` and `edit` replace a file in one step, so it holds the old or the new content; a read-only file is refused. `write`, `upload`, `edit`, `delete`, `mkdir` and `rename` answer `ok`
when the files are as asked. A second text block of `write`, `edit`, `delete` or `rename` names what the search index still lacks; the change to the files is made all the same.
`glob` and `grep` name up to 20 unreadable entries in `skipped`.

## Search and views

- `search { query, mode?, subtree?, tags?, excludeTags?, dateRange?, topK? }` → `{ results: [{ uri, title, tags, snippet, score }], note? }`. One result per document, best first; `uri` is an address.
  `mode` is `text` (words), `vector` (meaning) or `hybrid` (both, the default). `topK` is 5 by default and at most 4096. Use the order, not `score`: its scale differs by mode.
- `tree { path?, depth? }` → `{ entries: [{ uri, name, isDir, depth }] }`, folders also when empty. `depth` of an entry counts the `/` in its address (a root is 0). The argument `depth` limits the
  levels below `path` (`1` = its immediate children); omit it for everything. The folders above `path` are listed too.
- `timeline { subtree?, tags?, from?, to? }` → `{ entries: [{ uri, title, date, tags }] }`, newest first.
- `tags { subtree? }` → `{ tags: [{ tag, count }] }`.

## Roots and service

- `add_root { folder, name? }` — register an existing folder. `name` (default: the folder name, so give one when that has spaces) has no spaces, `/` or `\`, and is unique; a folder inside or around another root is refused.
  Indexing then runs in the background.
- `remove_root { root }` — stop serving a root; the files stay. Its `.mneme` index folder is deleted when the root is `ready` or `noIndex`.
- `list_roots {}` — `{ roots: [{ name, folder, state, error? }] }`.
- `root_config { root, include?, ignore? }` — read the globs (give neither) or replace the given list; the other stays. The root is indexed again and the change is saved to the config. `include` is
  `["*.md"]` by default and when empty.
- `reindex { path? }` — opens a root that is not ready, then waits until its files are scanned and embedded. Per root: `scanned`, `indexed`, `refreshed`, `skipped`, `vectorized` (documents that got
  vectors), `deleted`, `errors`, `error?`. You do not need it after your own changes or changes on disk.
- `status {}` — per root: `name`, `folder`, `state`, `error?`, `docCount`, `model`, `precision`, `schemaVer`, `indexPath`, `indexBytes`, `reindex?` (`phase`, `processed`, `total`, `errors`,
  `error?`); and `model`: `name`, `precision`, `version`, `dir`, `complete`, `files`, `download`, `engine` (`missing`, `idle`, `loading`, `loaded`, `failed`), `engineError?`.
- `index_delete { root, modelId, schemaVer }` — delete an index database that is no longer used, `.mneme/<modelId>/index-v<schemaVer>.db`. The active one is refused; `status` shows only that one.
- `model_update { model? }` — download and check the configured embedding model in the background; follow `status` → `model.download` (`phase`, `bytesDone`, `bytesTotal`, `error?`). `model` may only
  repeat the configured name.

## When the index or the model is not ready

**Root states** (`list_roots`, `status`; Mneme tries again by itself):

- `ready` — everything works. An `error` here is a remark, for example that the folder is not watched.
- `opening` — being opened; only `list_roots`, `status`, `root_config`, `remove_root` and `reindex` work with it.
- `noIndex` — the database cannot be opened (locked, read-only folder): file tools work; `search`, `tags`, `timeline` and the `tags` / `dateRange` filters do not.
- `unavailable` — folder missing, invalid name or overlap: the same five tools only.

A named root that cannot answer is an error. A question about all roots leaves it out; `search` names it in `note`.

**Indexing.** It starts a few seconds after Mneme and follows every change. Until a pass ends, `search` can miss documents: see `status` → `reindex.phase`. Text search has a change first, vector search
a moment later. A damaged index is renamed to `*.bad` and built again.

**Model.** `text` needs none. Without a usable model, or when the embedder stays busy for 10 s or fails, `vector` and `hybrid` answer by text and `note` says why (for example
`embedding model not provisioned (run model_update); returned text-mode results`). After a model arrives no restart is needed.

## Resources

`resources/read`: `mneme://{root}/{path}` (text for UTF-8 files, else a base64 blob), `mneme://guide` (this page), `mneme://status` (`status` as JSON). Subscribe to a document URI to get
`resources/updated` when it changes, or when a folder above it is created, moved or deleted. `resources/list_changed` says that files were added, removed or renamed, or that a root came or went.
````

## C. Tool, instruction, parameter and result texts

`mneme/src/mcp/server.rs`:

| Place | False or incomplete | Truth (symbol) | New text |
|---|---|---|---|
| `INSTRUCTIONS` | "until the embedding model is provisioned" only; "matching the resource URI" | busy/failed also degrade (`ServerState::search`) | "... (matching the resource URI mneme://{root}/{path}, which is not percent-encoded) ..." and "vector/hybrid answer by text, with a note, when no model is usable." |
| `upload` | "not indexed/searched" | the watcher pass indexes a file that matches `include` | "The file is stored and listable (glob); it is indexed only when it matches the root's include globs." |
| `write` | "Text/markdown only" is not enforced | `write_doc` takes any string | "For text files; use upload for binary files (images/PDFs/diagrams)." |
| `read` | no limits | `MAX_INLINE_IMAGE_BYTES`; `offset`/`limit` | "Images (png/jpg/gif/webp) up to 5 MiB are returned as a viewable image; a larger one returns a notice." |
| `grep` | no modes; "`.md` docs" | `GrepOutputMode`; filters use the index | "output_mode files_with_matches (default), content or count; -i, -n, context. Optional tags/dateRange keep only indexed documents." |
| `tree` | example omits the parent entry | `ServerState::tree` adds the folders above what it finds | example entries start with `{"uri":"mneme://personal","name":"personal","isDir":true,"depth":0}`; add "the folders above path are listed too". |
| `timeline` | "log-tagged docs under log/" | `docs_with_tag("log")` + `log_date`: any folder | "Daily-log timeline (documents tagged log whose file name starts with YYYY-MM-DD), newest first; ..." |
| `status` | "index inventory (versioned DB path + size)" | only the active index (`StatusRoot`) | "Roots, each root's active index (path + size), model, and document counts. ..." |
| `index_delete` | "identify it by the modelId + schemaVer from status" | `status` never lists an inactive one | "Delete an index database that is no longer used (refuses the active one, which status shows): .mneme/<modelId>/index-v<schemaVer>.db in the root's folder." Example `schemaVer` stays 1. |
| `list_roots` | "when not ready, the reason" | `ready` + note | "... and, when something is wrong, `error`." |
| `remove_root` | "but not for an unavailable root" | `Roots::remove`: only `Ready`/`NoIndex`, kept when busy | "Its .mneme index folder is deleted when the root is ready or noIndex ..." |
| `add_root` | no name rule | `place::normalize_name`, `check_free` | "name = ... unique, no spaces or slashes; the folder must not overlap another root" |

`mneme/src/mcp/params.rs`:

| Field | New doc comment |
|---|---|
| `SearchParams::mode` | "... `vector`/`hybrid` answer by text (with a `note`) when no model is usable or the embedder is busy or fails." |
| `GrepParams::tags` / `date_range` | "(`.md` frontmatter only)" → "(indexed documents only)" |
| `GrepParams::pattern` | "Regular expression (Rust syntax), scanned over the text files; binary and UTF-16 skipped. Not FTS." |
| `GrepParams::output_mode` | "`files_with_matches` (default), `content` or `count`." |
| `TimelineParams::to` | "Inclusive date upper bound (ISO `YYYY-MM-DD`)." |
| `TreeParams::depth` | keep; true (`MnemeTreeProvider.list` sends 1). |
| `ModelUpdateParams::model` | "Only the configured model name is accepted; omit it. To use another model, set `[model]` in mneme.toml and restart Mneme." |
| `EditParams`, `DeleteParams` | add: `path` "`{root}/{path}` address."; `old_string` "Exact text to replace; must occur once unless `replace_all`."; `new_string`; `replace_all` "Replace every occurrence." |
| `AddRootParams::name` | "... (default: the folder name); unique, no spaces or slashes." |

`mneme/src/mcp/results.rs`: module doc: drop "the draft MCP surface documents" → "camelCase field names". `SearchHit::score`: "cosine distance" → "L2 distance" (`chunks_vec` is `vec0(float[768])`
with the default metric; same fix in the doc of `IndexDb::search_vector`). `ReindexRoot::vectorized`: "Documents that got vectors in this pass." (`IndexJob::doc_done`). `SearchHit::uri`: add "The
address `{root}/{path}`, without `mneme://`."

`mneme/src/mcp/model_tools.rs` error text: "switching models is deferred; configure model in mneme.toml and re-run model-update" → "only the configured model is accepted; to use another, set [model] in
mneme.toml and restart Mneme". Update the assertion in `tests/mcp.rs` (near line 537) to "only the configured model".

## D. `mneme/README.md`

| Line | Now | Truth | New |
|---|---|---|---|
| 8-10 | "no dependency on the Persephone repo" | `build.rs` reads `../assets/icon.ico` on Windows | "This crate builds and tests on its own, apart from the icon `../assets/icon.ico` that `build.rs` puts into the Windows binary; ..." |
| 26-27 | `mneme.exe`; "integration tests (tests/)" | Linux has `mneme`; `src` has unit tests | `target/release/mneme(.exe)`; "unit and integration tests; tests that need the model are ignored" |
| 30-31 | "beside `persephone.exe`" | `electron-builder.yml` both platforms | "beside the application executable" |
| 38 | "indexable file counts" | `store.list` counts every file | "list roots + file counts + model status" |
| 40 | "— text-search mode" | all three modes are served | delete those words |
| 45-46 | no default for `--top-k`, `-v` missing | `main.rs` | "--top-k N, default 10"; add `mneme --verbose <command>   # debug log` |
| after 58 | (missing) | `serve` writes `mneme.log` beside the config, truncated at each start; a request with a foreign `Origin` header is refused (`with_allowed_origins` in `server.rs`) | add one sentence each |
| 63-64 | pictures with no limit; `upload` "(listable, not indexed)" | 5 MiB; `include` | "up to 5 MiB"; "(indexed only when it matches `include`)" |
| 68-69 | "`.md` docs" | indexed documents | "over indexed documents" |
| 73-74 | management list lacks `root_config`; "except for an unavailable root" | `Roots::remove` | add `root_config`; "(deletes `.mneme` when the root is `ready` or `noIndex`)" |
| 80 | "add/remove/rename emit ... list_changed" | `RootWatcher`, `Root::report`, `lifecycle` | "`list_changed` follows files added, removed or renamed, a watch error, a replaced folder, and a root becoming unavailable or usable again." |
| 85-86 | "gets the folder's permissions: on Windows ..." | `store/replace.rs` `keep_details` | "On Windows a replaced file gets the folder's permissions (its own ACL and alternate streams are not carried over); creation time and the hidden, system and not-indexed attributes are kept. On Linux its permissions are kept. Hard links are broken." |
| 133-137 | history of DirectML | keep the reason only | "Inference runs on the **CPU** execution provider; there is no GPU setting: for this small int8 model with varying batch shapes DirectML was slower than the CPU, and the install needs no DirectML." |
| 139-141 and 170-171 | the same `embed` example twice | | keep one, in "Hybrid search" |
| 156-157 | degrade only without a model | also busy / failed | "When the model is not usable or the embedder is busy or fails, ..."; add "`top_k` is at most 4096." |
| 167-168 | repeated after "met a file or folder that it could not read" | `scan_errors > 0` | "A pass that failed or counted errors in its scan is repeated ..." |
| 205-208 | "Never `println!` outside ... `status`" | `reindex`, `model-update`, `embed`, `search` also print | "**stdout of `serve` carries one line**, the readiness line; diagnostics go to stderr through `tracing`. The other CLI commands print their result to stdout." |
| 220-275 | tree lacks `lib.rs`, `mcp/subscriptions.rs`; "EP selection"; "plain-text fallback" | CPU only; `chunk_plain` removed | add both files; drop "EP selection" and "; plain-text fallback"; `store/mod.rs`: "read/write/edit/delete/mkdir/rename/stat/listing/glob/grep over roots" |
| 284 | `index-v1.db` | `SCHEMA_VERSION = 2` | `index-v2.db` |
| 289-292 | tables lack `doc_tags`; "populated during indexing when a model is present" | `schema.rs`; `indexer/job.rs` | add `doc_tags`; "filled in the background when a model is usable" |
| 299-301 | "`reindex`, shortly after start, and ... watcher" | also filter change, file operations, model arrival, root reopen, retry | list these |

The unit of line numbers is the current file. Lines not listed were checked against the code and stay.

## E. `mneme/mneme.example.toml`

| Line | Now | New |
|---|---|---|
| 3 | "... < MNEME_-prefixed env vars < CLI flags" | "... < environment variables `MNEME_ROOTS`, `MNEME_MODEL`, `MNEME_TRANSPORT` (each replaces the whole section; `config::load`) < the `--port` flag." |
| 4 | "--config flag < $MNEME_CONFIG < ..." (order reversed) | "Config file: `--config`, else `$MNEME_CONFIG`, else `<os-config-dir>/persephone-mneme/mneme.toml`." |
| 7 | "(US-653+)" | delete |
| 12 | "must exist" | "absolute path; a root whose folder is missing is `unavailable` until it returns" |
| 31 | "Read by US-656/657 ... from US-653 on." | delete |
| 36 | "(US-656)" | delete |

## F. Comments and CLI texts

Rule: remove task ids (`US-n`, `EPIC-n`, `D<n>`, "Concern n", "Phase 1") and words that only tell history; keep the reason. Find them with
`grep -rnE "US-[0-9]+|EPIC-[0-9]+|\bD[0-9]{1,2}\b|Concern|Phase 1|deferred|Reserved|future" mneme/src mneme/Cargo.toml` — the result after the task must be empty except ordinary words
("reserved for the index / temporary files" in `store/address.rs` and `resolve.rs`, "a time in the future" in `indexer/mod.rs`). Also clean `mneme/Cargo.toml` section headers ("US-653: index + markdown layers" → "index + markdown layers";
"wiki_grep streaming scan (Concern 6 ...)" → "grep streaming scan").

False comments to rewrite, not only trim:

| File, place | False | New |
|---|---|---|
| `lib.rs` module doc | build history; "text-search mode"; "stdout is never used" | One paragraph: what the modules do today (the README list), and "`serve` prints only the readiness line `listening on <address>:<port>` to stdout." |
| `config.rs` module doc and `ModelConfig` | "US-652 only acts on roots"; model cache "should use the same base"; "inert" | The sources and their order as in part E. "The config is `persephone-mneme/mneme.toml`; models are cached under `persephone/data/mneme/models` (`model::cache_base`)." `ModelConfig`: "Embedding model: name, precision, cache folder." |
| `main.rs` `Serve`, `Status` docs (shown by `--help`) and status output | "— text-search mode"; "indexable file counts"; "indexable file(s)" | "Run the MCP server (Streamable HTTP, loopback)."; "Load config and report roots, file counts and the model."; "{count} file(s)" |
| `store/mod.rs` module doc and re-export comment | "walk::walk_root defines the index set ... The indexer drives `walk_root`" | The indexer uses `walk_index`; `walk_root` is that walk without the unreadable entries. Drop "future semantic Search Engine". |
| `store/mod.rs` `grep` doc | "over the indexable set"; filters "reserved" | "Regex scan over the root's text files (the whole root); `tags`/`dateRange` are applied by the caller from the index." |
| `store/grep.rs` module doc | the same, plus history | "A streaming regex scan over text files, with Grep's output modes, on the `regex` crate." |
| `walk.rs` `is_indexable` doc | "next reconcile (which uses walk_root)" | "(`walk_index`)" |
| `watcher/mod.rs` module doc | "the reconcile's `walk_root` is authoritative" | "`walk_index`" |
| `mcp/mod.rs` `grep` comment | "non-.md indexed files (a future `ext` capability) are excluded" | State what the code does: the filters keep the documents that the index holds (any `include` glob). Read the lines around it first and keep the true limitation, if any. |
| `index/mod.rs` | module doc names `search_fts`; `SearchFilter` "vector lane ... graft on"; `content_hash` "US-654 calls this" | remove / "Metadata filters of all search lanes and tag queries." |
| `index/schema.rs` `EMBED_DIM`, `chunks_vec` | "stays empty until US-657/658" | "768, the dimension of gte-multilingual-base; the worker fills `chunks_vec`." |
| `index/path.rs` defaults | history | "The configured model, also before it is downloaded: FTS works without it, so the path is stable." |
| `markdown/chunker.rs` `MAX_CHUNK_CHARS` | "until the real tokenizer lands" | "Section size cap in characters (about 500 tokens)." |

## G. Persephone documents

`doc/architecture/mneme.md`: line 8 "beside `persephone.exe`" → "beside the application executable"; line 35 "This section" → "This page". All other sentences and names are true.

`assets/guides/mneme.md`:

| Line | Truth | Change |
|---|---|---|
| 22, 74-83 | `MnemeConfigView.ts` (about line 79) shows **Restart** only when not connected | Running bar: `[connected status] [MCP] [Log]`; add that **Restart** appears when disconnected. Line 145: "**Restart Mneme** (shown when disconnected)". |
| 189 | `stat` is missing | add `stat` |
| 193 | `mcp-setup/available-tools.md` does not cover Mneme | replace the last sentence with "Agents read the full tool reference in the `mneme://guide` resource." |

Other guides that name Mneme (`mcp-setup/index.md`, `whats-new.md`, scripting pages) were checked for the statements on addresses and settings: no change.

## H. Checks

In `mneme/`: `cargo test` (all must pass; 238 today, the count changes only if a test is added or removed; 3 ignored), `cargo clippy --all-targets` (at most the 5 baseline warnings; no new one,
also no dead-code warning), `cargo build --release`. In the repo root: `npm run lint` (document links and names in `doc/architecture/`).

Tests that read guide or tool texts: **none** compares `wiki-guide.md`, `INSTRUCTIONS` or a tool description (searched `mneme/tests` and `integration-test/tests/tools/mneme`). The only asserted texts
touched are the `model_update` error (`tests/mcp.rs`) and the "not provisioned" note (`tests/model_lifecycle.rs`, unchanged). `integration-test/.../mneme.test.mjs` cites the user guide in a comment only.
No new test: the task changes texts and removes code.

After the build, read once through: `mneme --help`, and `tools/list` plus `resources/read mneme://guide` against a server with a temporary config and temporary root (never the user's `mneme.toml`).

## Concerns

- **`whats-new.md`: no line.** No behavior that a user sees changes: texts for agents, a CLI help and status label, and removed unused code. The userdoc rule asks for notable user-visible changes.
- **No translation work:** no message in `src/shared/i18n/en/` changes.
- **Outside this task, for the epic owner:** the Persephone message `mneme.noEmbeddingModel` says "Update the model in the Model tab", and the config editor has no tab. Fixing it changes all language
  packs.
- **Not changed:** the CLI `search --mode` treats an unknown mode as `text` and reports "no model". It is a behavior of a debug command, not a text.
- The guide is compiled into the binary: an installed Mneme shows the new guide only from the next build.

## Acceptance Criteria

- No statement listed in parts C to G remains; the guide names all 22 tools with their parameters, the limits (topK 5 / 4096, 20 skipped entries, 5 MiB pictures), the three address forms and the
  root, indexing and model states.
- The `grep` of part F finds no task id or history word in `mneme/src` and `mneme/Cargo.toml`.
- The items of part A are removed or private; `ext` sent by a caller is ignored.
- Part H passes.

## Results (2026-12-25)

- `cargo test`: 238 passed, 0 failed, 3 ignored. `cargo clippy --all-targets`: the 5 baseline warnings, no new one. `cargo build --release`: exit 0.
  `npm run lint`: exit 0. `mneme/target` is not tracked; no tracked build file changed.
- Read-through against a self-started server (temporary config, root and port; stopped by its own process id): `--help`, `tools/list` (22 tools),
  `resources/read mneme://guide` (equal to the file), the `model_update` error, `search` with `ext` sent (ignored).
- Part F `grep`: only ordinary words remain (`IntoFuture` / `into_future`, "a time in the future", "a future asymmetric model" in `embed/mod.rs`).

Where the code differs from the plan (the code was followed):

- Part E and `config.rs`: `MNEME_MODEL` and `MNEME_TRANSPORT` do not replace the whole section. `figment` merges tables key by key; only
  `MNEME_ROOTS` (a list) is replaced.
- Guide: `delete` and `rename` act on a link that leads outside the root; `glob` / `grep` / `tree` neither list nor follow links; temporary files are
  hidden too; a root name and a `glob` pattern are case-sensitive; an unknown root is an error; only `glob` / `grep` / `tree` refuse a scope that leads
  outside; `root_config` reindexes only a `ready` root; `remove_root` keeps `.mneme` of a busy root; an invalid root name is not retried;
  `resources/list_changed` does not follow `add_root` / `remove_root`; `reindex` is needed for a root that is not watched.
- `ext: None` was also in `tests/{model_lifecycle,roots,walks,worker}.rs`. `tests/model.rs` had one more `download_file` call (helper `fetch`).
- The `RootIndex::root_name` field was read only by the removed method, so it went too.
- README: the installer ships no DirectML (the binary still imports the system `directml.dll`); the parameter is `topK`.

## Files Changed

| File | Change |
|---|---|
| `mneme/assets/wiki-guide.md` | replaced (B) |
| `mneme/README.md`, `mneme/mneme.example.toml` | D, E |
| `mneme/src/mcp/{server,params,results,model_tools,mod,subscriptions}.rs` | texts, comments, `drop_session`, `ext` |
| `mneme/src/index/{mod,pool,schema,path}.rs` | `search_fts`, `FtsHit`, `root_name`, `ReadPool`, comments |
| `mneme/src/store/{mod,grep,walk}.rs` | `DocumentStore::read`, comments |
| `mneme/src/model/{mod,download}.rs`, `mneme/src/embed/mod.rs` | dead functions, visibility, comments |
| `mneme/src/{lib,config,main,error}.rs`, `mneme/src/markdown/{chunker,frontmatter}.rs`, `mneme/src/watcher/mod.rs`, `mneme/Cargo.toml` | comments, CLI texts, `chunk_plain`, `Yaml` |
| `mneme/tests/{index,indexer,mcp,document_store,model}.rs` | follow the removals and the error text |
| `doc/architecture/mneme.md`, `assets/guides/mneme.md` | G |

No change: `mneme/src/roots/`, `mneme/src/indexer/`, `mneme/assets/models.json`, `mneme/build.rs`, everything under `src/` (the renderer),
`assets/guides/whats-new.md`.
