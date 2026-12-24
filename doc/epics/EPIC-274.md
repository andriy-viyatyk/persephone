# EPIC-274: Mneme indexes in the background (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-24

## Overview

Roadmap item 1.1 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): indexing in Mneme has no owner. Passes run on four kinds of
threads, embedding holds what the scan needs, and a slow or failed index step is reported as a failed file operation. Each root gets one worker that
everything else only asks. The model is loaded when it is there, and one unreadable folder or one bad document no longer stops a whole root.
Findings: [12 Native Rust crates](../reviews/code-review-2026-12-24/12-native-crates.md). It builds on [EPIC-273](EPIC-273.md).

## Goals

- A finished write, edit, delete or rename is reported as done at once; an index problem is named separately and repaired in the background.
- Text search is current while embedding runs, for hours if needed. No change on disk and no filter change is lost.
- One document that cannot be embedded, one locked file or one unreadable folder costs only itself.
- A downloaded model is used without a restart, and "Ready" is true. A download never hangs and can always be tried again.
- `status` and the Mneme tree are cheap, also in a large root and while a share is dead.
- Existing indexes stay valid: `SCHEMA_VERSION` stays 2, and no vector is thrown away at the upgrade.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2561](../tasks/US-2561-mneme-scoped-walks/README.md) | Mneme: walks that start where they are asked and skip what they cannot read | NAT-B15, B16, B17; `stat` and folder notices of B10 | Done |
| [US-2562](../tasks/US-2562-mneme-index-worker/README.md) | Mneme: one indexing worker per root | NAT-3, NAT-B8, B9, B11, B13 | Done |
| [US-2563](../tasks/US-2563-mneme-model-lifecycle/README.md) | Mneme: the model is checked once, loaded when it is there, downloaded with limits | NAT-B7, B14, B20 | Done |
| [US-2564](../tasks/US-2564-mneme-client-status/README.md) | Persephone side: reindex limit, status, `stat`, reasons | NAT-B10, B12, UI of B7, B11, B14, B20 | Done |

Order: US-2561, US-2562, US-2563 (same crate, one after the other). US-2564 changes TypeScript and the UI tests; its plan and its tests come first,
because they must fail on the unfixed service.

## Design (binding for the tasks)

### US-2561: walks, watcher, `stat`

- **One walk for the file tools** in `store/walk.rs`: it starts at the scope's folder, passes the depth to `WalkBuilder::max_depth`, and returns files
  and folders of one pass. `walk_all` and `walk_dirs` go away; `list`, `list_dirs`, `glob`, `grep` and `tree` use it. Results and order stay as they are.
- **The start of a walk comes only from `resolve`.** A scope that does not resolve to something inside the root is never joined to the root folder and
  walked (a link at the start of a walk is followed). Not found stays an empty result; every other failure is an error.
- **An entry that cannot be read is skipped, logged once per walk, and named**: `Unreadable` paths come back with the entries. `glob` and `grep` name
  them in an optional `skipped` (at most 20 addresses). A question whose own folder cannot be read is an error, never an empty result. A folder with
  depth 1 does not touch what is inside its children.
- **The indexing walk** returns the same `unreadable` list. The scan keeps the rows of and below an unreadable path; when an error has no path, the scan
  deletes nothing. It deletes nothing either when the database file is no longer visible below the root folder (an unmounted drive).
- **`stat { path }`** (`ScopeAddress`): `{ exists, isDir, size?, mtime? }`, `mtime` as RFC 3339 with all digits that the file system gives, in UTC. Not
  found is `exists: false`; everything else that fails is an error.
- **Watcher:** `new_debouncer_opt` with `NoCache`. Without file ids Windows reports the two halves of a rename apart, so the classification must take a
  `Name(To)` as an arrival, drop files that came and went in one batch, and ignore "modified" of a folder: "a save sends no `list_changed`" (EPIC-273)
  must stay true for both forms.
- **Folder notices:** `resources/updated` for a path also reaches the sessions that subscribed to something below it, each with its own URI. So an open
  document of a deleted, moved or binned folder hears of it.

### US-2562: the worker

- `indexer/job.rs` becomes the worker. `Root::request_pass()` stays the one way to ask, `Roots::reindex` asks and waits. `JobManager` and the
  run lock go away; the state is in the root.
- **One lock for "asked" and "running".** The state behind it: `running`, `requested`, the waiters of the running and of the next pass, the documents to
  embed first, and the token of the running pass. A request sets its flag and starts the thread only when none runs; the thread ends only while it
  holds the lock and nothing is asked. So no request can fall between two steps, there is never a second thread, and an idle root has none.
- **A pass:** scan and write rows (text search is current now), delete rows, then embed what has no vectors, in steps of one batch. Before every batch
  the worker looks at its state: cancelled → stop; something asked → scan again and go on embedding. To stay fair, it embeds at least as long as
  the last scan took before it scans again.
- **Filters:** `set_filters` cancels the running scan or batch wait and asks for a pass; waiters move on to that pass. Every scan reads the filters
  again.
- **Waiting:** a waiter is served by a scan that starts after it asked. It follows the root's progress snapshot (about five times a second), repeats
  the last one every 5 s so that the client sees life, and leaves at once when it is cancelled. The pass stops when its last waiter cancels; a
  background request that this pass had not finished scanning is asked again.
- **Rows that are not in the walk** are deleted only when they were there before the walk began: a document written or renamed during a scan
  keeps its row. A file that disappears during the scan is not an error; its row goes.
- **Embedding:** one place splits into batches (`PASSAGE_BATCH` = 8 chunks). Vectors are written after each batch, and only the chunks that have none are
  embedded, so a long document continues where it stopped. A chunk id can be used again by SQLite: a vector is written only while the chunk still
  has the text that was embedded, and a new chunk removes a vector left under its id.
- **An embed error costs its document:** counted, logged, and not tried again until the document changes, a `reindex` is asked for, or the service starts
  again. Five documents in a row that fail are a failure of the engine: the pass ends with `error`, and none of the five is marked.
- **Waiting for the embedder can be cancelled.** A job whose caller has left is skipped. A search waits at most 10 s for its query vector and then answers
  by text, with a note; an engine error gives the same.
- **File operations** (`write`, `edit`, `delete`, `rename`): the answer depends only on the file. The text rows follow in the same call: `write` and `edit`
  as today; a deleted folder by path range (never `LIKE`), at most 2 s; a renamed folder in the same root by changing the paths of its rows, so its
  vectors stay. Vectors are made by the worker, these documents first. A failed index step is logged, asks for a pass, and is returned beside
  the result; the tool answers "ok" and names the problem in a second text block.
- **`ReindexProgress`** gets `errors` and `error` (the last problem of the pass), and `status.roots[].reindex` shows them.
- **A pass with problems** (an error, or files that could not be read) is asked again by the root's own thread: after 30 s, then doubling up to 30 min.
  Nothing else tells Mneme that a locked file is free again. Documents that the embedder refused do not count.
- The second copy of the pass logic (`reconcile_root`, `maybe_backfill`, inline embedding), used only by tests, goes away; the tests use `Roots`.
- **Stop:** `serve` ends at Ctrl-C within a few seconds, also during a scan, an embedding or a waiting `reindex`.
- The embedder uses half of the logical processors, at least one.

### US-2563: the model

- **Hash check** after a download and before a load, remembered by path, size and time of change. `status` reads no content: a file that is there counts
  as verified until a hash check said otherwise. The sizes in `models.json` are estimates and only feed the progress bar; the pinned hash decides.
- **The model is resolved again when its files have changed** since the last failed try. There is no "absent for ever": a pass and a search both
  notice a model that arrived, from `model_update`, from the command line, or copied by hand. After a successful `model_update` every root is asked
  for a pass.
- `status.model` gets `engine` (`missing`, `idle`, `loading`, `loaded`, `failed`) and `engineError`; the embedding phase does not run without a
  model.
- **`status` never waits for a disk:** the document count and index size of a root are read with a limit of 1 s for all roots together, else the last known
  values are used; at most one read per root is under way.
- **Download:** limits for the connection, the answer and every silent period of the body (30 s). A complete `.part` is checked and renamed without a
  request; 416 starts again once in the same call; a body that ends early keeps the `.part` and says so; a body far longer than expected is cut
  off. The rename is retried briefly, and the complete `.part` stays when it is refused. `download.error` has the reason.
- **Test seam:** the manifest entry and the loader are passed in by tests in Rust. No config key, environment variable or argument changes the URL,
  the hash or the check.

### US-2564: Persephone

- `mnemeClient.reindex` passes `resetTimeoutOnProgress` and a limit for silence; no total limit. **Cancel** still works.
- `MnemeProvider.stat` and `MnemeTreeProvider.stat` use the tool, without a fallback: the service ships in the same installer. So the check before a save does not depend on a notice.
- "Ready" is `complete` and the engine has not failed. The reasons of a failed engine, a failed download and a failed pass are shown.
- A status poll does not start while one runs, and an older answer never replaces a newer one.

## Decisions

- Vectors of a written document are no longer made inside the `write` call. Text search has it at once, vector search a moment later.
- Damage that still opens (a bad data page met during a pass) is not rebuilt automatically: backlog.

## Notes

### 2026-12-24
- Every test uses folders, configs and ports made for it. The user's roots, config and model are never used; no model is downloaded. What needs
  the real model is listed as not run.

### Results

- **UI tests** (`integration-test/tests/tools/mneme/indexing.test.mjs`): four new tests failed on the unfixed code for the expected reasons (table in
  US-2564) and pass now, also the nine tests of `documents.test.mjs`, whose helper moved. Two of the new ones pass with `--prod`.
- **Crate:** `cargo build --release` and the whole `cargo test` pass; the tests that fail on the old code were run on it first (tables in the task
  documents). Three tests that need the real model stay ignored: not run.
- **Live check** with own folders, config and port, 8,000 documents: an index of the old build is used unchanged (0 documents indexed again); a reindex
  under a limit of 2 s ends after 6 s because progress resets it, and times out without; a locked index gives an error with the reason and is clean
  again by itself after 33 s; a stop in the middle of a scan takes 10 ms; 50 MB peak memory without a model; one folder of the tree 11 ms (before:
  55 ms). **Cancel** works for one root and in **Reindex all**.
- **NAT-B13:** running out of memory by one large batch was not measured (it needs the model); batches of 8 chunks remove the cause.
- **NAT-B15:** since EPIC-273 the walk no longer delayed the port, only the first pass; `NoCache` removes it.
- **Found on the way and fixed:** SQLite uses chunk ids again, so a vector of an old text could end up on a new chunk; the check "has vectors" read
  every vector (seconds for some thousand chunks); a locked index failed at once instead of using its 5 s limit; `serve` could not end at Ctrl-C
  while a client was connected; **Cancel** in **Reindex all** did nothing.
- **Accepted limits:** with an index that another process holds, a file operation answers after up to about 10 s. Cancelling a `reindex` also stops the
  embedding of older documents until the next change or `reindex`. A downloaded file counts as verified until its first hash check in this process, which
  comes before every load. A load that failed for another reason than its files is tried again only after `model_update` or a restart.
- **Not checked:** the real model and a real download (vector search, load time, processor use), Linux (compiled only by CI), a real network share.

## For later roadmap items

- **Where to ask:** `Root::request_pass()` (background), `IndexJob::embed_first` (one document, no scan), `Roots::reindex` (wait). The job lock is a leaf.
- **1.12:** `serve_until` (`mcp/server.rs`) is the place for NAT-B26: another reason to cancel its `stop` token.
- **2.1 (NAT-7):** README "Index layout" still shows `index-v1.db`, and its module tree lacks `mcp/subscriptions.rs`.
- **Tests:** `Ctrl+S` on a deleted document opens the native Save As dialog; a test must not press it.
