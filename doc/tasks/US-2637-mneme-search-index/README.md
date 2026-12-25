# US-2637: Mneme search limits and quick saves

Epic: [EPIC-285](../../epics/EPIC-285.md) (design section "US-2637" is binding). Findings: NAT-B28, NAT-B29 and the Rust "small items" of
[12-native-crates.md](../../reviews/code-review-2026-12-24/12-native-crates.md). Implement **before** US-2638.

## Goal

A search with a large `topK` or a filter over a very large root gives results, a filter that matches one chunk finds it, and a second save within
the same second with the same size is indexed. A folder name with `_` or `%` in a filter means itself.

## Background

All claims below were checked in the source and, for `sqlite-vec` 0.1.9, with a throwaway program outside the repository (same lock file).

- `IndexDb::vector_lane` (`mneme/src/index/mod.rs`) runs `k = limit * 8` and, with a filter, first collects the chunk ids and binds one parameter for
  each (`v.rowid IN (?,?,…)`). Three faults:
  1. `k` above 4096: `k value in knn query too large` (`sqlite-vec.c`, `vec0Filter_knn`), so `topK` above 512 fails.
  2. More than 32,766 parameters: `too many SQL variables`.
  3. **Not in the review:** with exactly one candidate SQLite rewrites `x IN (?)` to `x = ?`. `vec0BestIndex` then does not see an `IN`
     (`sqlite3_vtab_in` is false), the condition is applied **after** the KNN, and the chunk is found only when it is among the `k` nearest of the
     whole root. Reproduced: 0 rows.
- **A subquery works.** `v.rowid IN (SELECT …)` is taken as the rowid set (plan `INDEX 0:3{___}___[___` + `LIST SUBQUERY`). `vec0Filter_knn` reads
  it with `sqlite3_vtab_in_first/next`, sorts it and tests each row with `bsearch`. Empty subquery: 0 rows, no error. Filter without matches: 0 rows.
  One match: 1 row, however far. 33,000 matches: 40 rows. A one-row subquery is not rewritten.
- `search_hybrid` does `Vec::with_capacity(limit)`: a huge `topK` panics (release build: `panic = "abort"`, the service ends). `limit as i64` in
  `text_lane` turns `usize::MAX` into `-1` (no limit).
- No other query binds one parameter for each id: `vector_lane` is the only loop that builds a `?` list (grep for `push('?')` in `mneme/src`).
  `push_filter_sql` binds one per tag named by the caller.
- `index_one` (`mneme/src/indexer/mod.rs`) skips a file when `mtime` (whole seconds) and size match the row. `reindex_file` (used by `write`/`edit`
  through `mcp/index_follow.rs`) always reads. There is no `index_known`. `update_doc_stat` changes only `documents.mtime/size`: chunks and vectors
  stay, and `docs_without_vectors` looks only at chunks. **A content hash match never embeds again.**
- `tag_counts`, `docs_with_tag` and `push_filter_sql` use `path = ? OR path LIKE '{st}/%'`: `_` and `%` are wildcards and ASCII letter case is
  ignored. `move_below` and `ids_below` already use a range. The subtree of an existing folder is resolved to the disk's spelling before it gets
  here (`scope()` in `mcp/mod.rs` → `DocumentStore::scope` → `resolve`), so a case-sensitive range loses nothing for a caller who types another case.

## Implementation plan

### 1. `mneme/src/index/mod.rs`: search limits

- [x] Add near `NO_VECTOR`:

```rust
/// Most results of one search: the largest `k` that `sqlite-vec` takes. A larger limit is lowered to it.
pub const MAX_SEARCH_RESULTS: usize = 4096;
```

- [x] First line of `search_text`, `search_vector` and `search_hybrid`: `let limit = limit.min(MAX_SEARCH_RESULTS);`
- [x] `vector_lane`: replace everything from `let k = …` down to the `ORDER BY` push:

```rust
// before
let k = (limit.saturating_mul(8)).max(limit) as i64;
let candidates: Option<Vec<i64>> = if filter_is_empty(filter) { None } else { /* collect ids, early return */ };
let mut sql = String::from("… WHERE v.embedding MATCH ? AND k = ?");
let mut p: Vec<Value> = vec![Value::Blob(vector::to_blob(query_vec)), Value::Integer(k)];
if let Some(ids) = &candidates { /* AND v.rowid IN (?,?,…) */ }
sql.push_str(" ORDER BY v.distance");

// after
// Room for several chunks of one document; `sqlite-vec` takes no larger `k`.
let k = limit.saturating_mul(8).min(MAX_SEARCH_RESULTS) as i64;
let mut sql = String::from("… WHERE v.embedding MATCH ? AND k = ?");   // SELECT and JOINs unchanged
let mut p: Vec<Value> = vec![Value::Blob(vector::to_blob(query_vec)), Value::Integer(k)];
if !filter_is_empty(filter) {
    // A subquery: no parameter limit, and `sqlite-vec` also takes it when it has one row.
    sql.push_str(
        " AND v.rowid IN (SELECT c.id FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE 1=1",
    );
    push_filter_sql(&mut sql, &mut p, filter);
    sql.push(')');
}
sql.push_str(" ORDER BY v.distance");
```

  The aliases `c` and `d` inside the subquery hide the outer ones; the subquery is not correlated. Update the doc comment of `vector_lane`.

### 2. `mneme/src/index/mod.rs`: paths in filters

- [x] Add beside `push_filter_sql`:

```rust
/// The paths below `folder` are `>= .0` and `< .1` ('0' follows '/'). A range, never `LIKE`: `_`, `%` and
/// letter case are literal.
fn range_below(folder: &str) -> (String, String) {
    (format!("{folder}/"), format!("{folder}0"))
}

/// `d.path` is `scope` or below it.
fn push_scope_sql(sql: &mut String, p: &mut Vec<Value>, scope: &str) {
    let (low, high) = range_below(scope);
    sql.push_str("(d.path = ? OR (d.path >= ? AND d.path < ?))");
    p.extend([Value::Text(scope.to_string()), Value::Text(low), Value::Text(high)]);
}
```

- [x] `tag_counts` and `docs_with_tag`: `sql.push_str(" WHERE "); push_scope_sql(&mut sql, &mut p, st);`
- [x] `push_filter_sql`: `sql.push_str(" AND "); push_scope_sql(sql, p, st);`
- [x] `ids_below`: `WHERE path >= ?1 AND path < ?2 LIMIT ?3` with `params![low, high, limit]`.
- [x] `move_below`: `SET path = ?1 || substr(path, ?2) WHERE path >= ?3 AND path < ?4` with
  `params![to, from.chars().count() as i64 + 1, low, high]`. Keep the comment "`substr` counts characters".

### 3. Callers of the limit

- [x] `mneme/src/mcp/mod.rs`, `ServerState::search`: `let top_k = p.top_k.unwrap_or(5).min(MAX_SEARCH_RESULTS);` (import it beside `SearchFilter`).
- [x] `mneme/src/mcp/params.rs`, `SearchParams::top_k` doc comment: add "At most 4096; a larger value is lowered to it."
- [x] `mneme/src/mcp/server.rs`, description of `search`: after "pass a higher topK when you need more breadth" add ", at most 4096".
- [x] `mneme/src/main.rs`, `Command::Search`: `let top_k = top_k.unwrap_or(10).min(persephone_mneme::index::MAX_SEARCH_RESULTS);`

A value above the cap is lowered, not refused. These four one-line edits are the only ones outside `index/` and `indexer/`.

### 4. `mneme/src/indexer/mod.rs`: the untrusted time

The rule: the age of the file's time of change is measured against a moment taken **just before the content is read**. Younger than 2 s, or in
the future, is stored as "unknown". The marker is `mtime = -1` (`system_time_to_secs` never returns a negative number, so no file matches it).
No schema change.

- [x] Imports: add `Duration`; `use crate::index::{content_hash, DocState, IndexDb, RootIndex};`
- [x] Add:

```rust
/// A second write within the resolution of the file's time leaves time and size as they were. So a time of
/// change that is younger than this at the read is not trusted (2 s also covers FAT).
const RACY_WINDOW: Duration = Duration::from_secs(2);
/// `documents.mtime` of a document whose time is not trusted. No file has it, so the next pass reads it again.
const UNKNOWN_MTIME: i64 = -1;

/// The time to store for content that was read after `read_at`.
fn stored_mtime(modified: SystemTime, read_at: SystemTime) -> i64 {
    match read_at.duration_since(modified) {
        Ok(age) if age >= RACY_WINDOW => system_time_to_secs(modified),
        _ => UNKNOWN_MTIME, // also a time in the future
    }
}
```

- [x] Replace the bodies of `index_one` and `reindex_file` and give them one shared part:

```rust
pub fn index_one(db: &IndexDb, rel: &str, abs: &Path) -> Result<IndexOutcome> {
    let md = std::fs::metadata(abs)?;
    let mtime = system_time_to_secs(md.modified()?);
    let state = db.doc_state(rel)?;
    // fast-path: no read, no hash.
    if state.as_ref().is_some_and(|s| s.mtime == mtime && s.size == md.len() as i64) {
        return Ok(IndexOutcome::Skipped);
    }
    read_into_index(db, rel, abs, &md, state)
}

pub fn reindex_file(db: &IndexDb, rel: &str, abs: &Path) -> Result<IndexOutcome> {
    let md = std::fs::metadata(abs)?;
    let state = db.doc_state(rel)?;
    read_into_index(db, rel, abs, &md, state)
}

fn read_into_index(
    db: &IndexDb,
    rel: &str,
    abs: &Path,
    md: &std::fs::Metadata,
    state: Option<DocState>,
) -> Result<IndexOutcome> {
    let size = md.len() as i64;
    let modified = md.modified()?;
    let read_at = SystemTime::now();
    let bytes = std::fs::read(abs)?;
    let hash = content_hash(&bytes);
    let mtime = stored_mtime(modified, read_at);
    if let Some(state) = state.filter(|s| s.content_hash == hash) {
        if state.mtime == mtime && state.size == size {
            return Ok(IndexOutcome::Skipped); // read, and nothing to write
        }
        db.update_doc_stat(rel, mtime, size)?;
        return Ok(IndexOutcome::Refreshed);
    }
    upsert(db, rel, &bytes, &hash, md, mtime, size)?;
    Ok(IndexOutcome::Indexed)
}
```

- [x] Docs: `IndexOutcome::Refreshed` = "Content unchanged, the stored time or size changed"; `Skipped` = "Nothing changed: the stored time and size
  matched (no read), or the time is not trusted and the content is the same". Module comment: mention the rule.

### 5. Backlog

- [x] `doc/tasks/backlog.md`, new section `### Follow-ups from EPIC-285`, with the four lines of "Small items" below.

## Small items (Rust side of Mneme)

| Item | State | Decision |
|------|-------|----------|
| `rename` creates parents first | Gone: the source is checked first and `move_entry` removes what it created | nothing |
| Vectors without a chunk | Gone: `write_chunk_vectors` checks id and text; upsert and delete remove vectors | nothing |
| Letter case and `//` in an address | Gone: `ScopeAddress` drops empty segments, `resolve` gives the disk's spelling | nothing |
| `persist_roots` loses comments | Gone: `roots/config_file.rs` edits one entry with `toml_edit` | nothing |
| `LIKE` wildcards | Exists | this task |
| `is_indexable` ignores the ignore rules | Exists (`store/walk.rs`) | backlog |
| Move between drives | Exists (`move_entry` only renames) | backlog |
| Search lanes repeated in `main.rs` | Exists | backlog |
| Model name written several times | Exists (`model/mod.rs`, `index/path.rs`, `index/open.rs`, `scripts/dev-mneme-model.mjs`) | backlog |

Backlog lines:

```markdown
- [ ] **Mneme: a document written into an ignored folder is indexed and embedded until the next pass drops it** (`is_indexable`, `store/walk.rs`, looks only at the include list).
- [ ] **Mneme: `rename` between roots on different drives fails** (`move_entry` has no copy fallback).
- [ ] **Mneme: `mneme search` repeats the lane choice, merge and sort of `ServerState::search`** (`main.rs`).
- [ ] **Mneme: the default model name and precision are written in four places** (`model/mod.rs`, `index/path.rs`, `index/open.rs`, `scripts/dev-mneme-model.mjs`).
```

## Tests

Write them first and run them on the unfixed code; record both results here. Debug builds use `target/debug`, so a running Mneme does not block them.

`mneme/tests/index_search.rs` (new tests; use `populated` or `upsert_document` with `parse_document`; vectors through
`chunks_without_vectors` + `write_chunk_vectors`, dimension `index::schema::EMBED_DIM`):

| Test | Does | Unfixed |
|------|------|---------|
| `search_takes_a_limit_above_the_vector_cap` | `populated`, vectors for all chunks; `search_vector(…, 600)` and `search_hybrid(…, usize::MAX)` give the 3 documents | `k value in knn query too large`; hybrid: capacity panic |
| `a_filter_that_matches_one_chunk_finds_it` | 9 documents with a vector equal to the query, 1 with tag `only` and an orthogonal vector; `search_vector` with tag `only`, limit 1 → that document; tag `none` → empty | first assert: 0 hits |
| `a_filter_over_more_chunks_than_sqlite_has_parameters` | one document with tag `big`, its chunk vectored; a second `rusqlite::Connection` on `db.db_path()` inserts 33,000 chunk rows **without vectors** in one statement; `search_vector` with tag `big` → 1 hit | `too many SQL variables` |
| `scope_names_are_literal` | rows `my_notes/a.md`, `myXnotes/b.md`, `My_Notes/c.md` (tag `log`), put in with `upsert_document`; `tag_counts`, `docs_with_tag`, `docs_matching` for `my_notes` find one; `docs_matching` for `my_notes/a.md` finds the file | 3 instead of 1 |

The insert of the third test (measured: 33,000 *vectors* take 11 s and 210 MB in a debug build, so only the candidates are plain rows):

```sql
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 33000)
INSERT INTO chunks (doc_id, ordinal, heading, text) SELECT ?1, i, NULL, 'filler' FROM n;
```

`mneme/tests/indexer.rs` (helper `set_mtime(path, time)`: `File::options().write(true).open(..)?.set_modified(time)`; call it after each write):

| Test | Does | Unfixed |
|------|------|---------|
| `a_second_save_with_the_same_time_and_size_is_indexed` | T = now + 30 s (never older than the window, however slow the machine); write `[ ]`, set T, `Indexed`; write `[x]`, set T → `Indexed` | `Skipped` |
| `a_settled_time_is_trusted` | T = now − 60 s; `Indexed`; same-size other content, set T → `Skipped` (no read); stored mtime = seconds of T | passes (guards the cost) |
| `an_unsettled_time_is_stored_as_unknown` | T = now + 30 s; `Indexed`, stored `-1`; again `Skipped`; write a vector; set now − 60 s → `Refreshed`, vector still there; again `Skipped` | stored mtime is real |

Tests that change:

- `indexer.rs::index_one_outcomes_indexed_skipped_refreshed` **fails** with the rule: it expects `Refreshed` for a rewrite of a just-written file.
  Set now − 120 s before the first call and now − 60 s after the identical rewrite; remove the 1.1 s sleep.
- `indexer.rs::reconcile_indexes_new_files_and_is_idempotent` (`skipped == 2`, `refreshed == 0`) and
  `concurrency.rs::repeated_reindex_is_idempotent` (`skipped == 3`) still pass, but only while less than 2 s lie between the two passes. Set the
  files' time into the past after writing them.
- No other test asserts `skipped` or `refreshed` (`worker.rs` only copies the fields).

Run: `cargo test --manifest-path mneme/Cargo.toml --test index_search --test indexer --test concurrency`; at completion the whole crate's
`cargo test` and `cargo build --release` (task-completion.md). Turn Mneme off in the dev app before a release build. Never use the user's roots.

No UI test: the UI sends `topK` 20, a large filtered vector search needs a model, and the same-second save depends on file times that the Rust
tests set exactly.

## Concerns (resolved)

- **Cost on an existing large index: none.** Rows written by today's code hold the real time, and the fast path compares exactly what it compares
  today; `stored_mtime` and `SystemTime::now()` run only after a fast-path miss. A row that is already stale from NAT-B29 stays so until its file
  changes; the index is not rebuilt.
- **What a recent write costs:** one extra read and hash at the next pass, then (age ≥ 2 s) one `UPDATE` and the fast path again. After a
  `git checkout` of many files: one extra read of each, once. No parse, no embedding.
- **A time in the future** (copied from a machine with a wrong clock): read and hashed at every pass until the clock passes it; nothing is written
  while the content is the same.
- **A network drive with another clock:** ahead by X, files changed in the last X + 2 s count as unsettled (only reads). Behind by more than 2 s,
  a fresh file looks settled, so the NAT-B29 case stays for that setup. Accepted: a fix needs the server's clock.
- **`scan` statistics:** an unchanged, unsettled file counts as `skipped`; `refreshed` still means "the stored stat changed". A pass more than 2 s
  after a write reports that file as `refreshed` once.
- **`write`/`edit`** now stores `-1` for the file it wrote; `reindex_file` can return `Skipped`, and its one caller treats every outcome alike.
- **Above 512 results** the vector lane reads at most 4096 chunks, so documents with many chunks can leave fewer hits than asked. Accepted.
- **A filter without matches** now runs the KNN scan with an empty set instead of returning early (about 0.1 s for 33,000 vectors).

## Acceptance criteria

- [x] `topK` 600 and very large values give results in all three modes; the service stays up.
- [x] A filter over more than 32,766 chunks, and one that matches a single chunk, give vector results.
- [x] Two same-size saves with the same file time are both indexed; a matching hash embeds nothing.
- [x] A pass over unchanged settled files reads none of them.
- [x] `_`, `%` and letter case in a subtree are literal.
- [x] The new tests fail on the unfixed code (except `a_settled_time_is_trusted`) and pass after; the crate's `cargo test` passes.

## Implementation notes

**Unfixed code** (`cargo test --test index_search --test indexer --test concurrency`): 16 passed, 6 failed, 1 ignored.

| Test | Failure |
|------|---------|
| `search_takes_a_limit_above_the_vector_cap` | `k value in knn query too large, provided 4800 and the limit is 4096` |
| `a_filter_that_matches_one_chunk_finds_it` | `left: []`, `right: ["wiki/far.md"]` |
| `a_filter_over_more_chunks_than_sqlite_has_parameters` | `too many SQL variables` |
| `scope_names_are_literal` | `left: [("log", 3)]`, `right: [("log", 1)]` |
| `a_second_save_with_the_same_time_and_size_is_indexed` | `left: Skipped` |
| `an_unsettled_time_is_stored_as_unknown` | stored mtime is the file's time, not `-1` |

With the `search_vector(…, 600)` line removed, `search_hybrid(…, usize::MAX)` on the unfixed code did not reach the capacity panic: the vector lane
failed first with `k value in knn queries must be greater than or equal to 0`.

**Fixed code:** the three test files and the whole crate pass (`cargo test`: 228 passed, 0 failed, 3 ignored, they need the model). `cargo build
--release`, `npm run typecheck` and `npm run lint` exit 0. `cargo clippy --all-targets`: 8 warning lines before and after. The crate was not
formatted before (`cargo fmt --check`: 496 hunks, 494 after); only hunks of this task's lines were formatted. The long `search` description in
`mcp/server.rs` stays as it was.

The third test inserts the rows with a `SELECT` for the document id instead of a bound `?1`. The backlog section stands beside the other
"Follow-ups" sections, not at the end of the file.

## Files changed

| File | Change |
|------|--------|
| `mneme/src/index/mod.rs` | cap, subquery, `range_below` / `push_scope_sql` |
| `mneme/src/indexer/mod.rs` | untrusted time |
| `mneme/src/mcp/mod.rs`, `mcp/params.rs`, `mcp/server.rs`, `main.rs` | `topK` cap, one line each |
| `mneme/tests/index_search.rs`, `indexer.rs`, `concurrency.rs` | tests |
| `doc/tasks/backlog.md` | four lines |

**No change needed:** `index/schema.rs`, `open.rs`, `path.rs`, `pool.rs`, `vector.rs`, `indexer/job.rs`, `mcp/index_follow.rs`, `store/`,
`watcher/`, `roots/`, all TypeScript, guides.
