//! Per-root SQLite index — schema owner + document upsert/delete + the reads of the indexer.
//!
//! One [`IndexDb`] is bound to one wiki root (the `.mneme/` folder lives inside the root, D12);
//! `documents.path` holds the forward-slash `rel` path within that root, and full
//! `{root}/{rel}` addresses are built from the `root_name` the DB was opened with. The index is
//! a derived, rebuildable artifact — the files on disk stay the source of truth.
//!
//! Holds every SQL statement: the document and vector writes, the reads of the indexer and the
//! `search` lanes. `search_fts` is a minimal FTS query.

mod open;
pub mod path;
pub mod pool;
pub mod schema;
pub mod vector;

pub use pool::{ReadPool, RootIndex};

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Transaction, TransactionBehavior};
use sha2::{Digest, Sha256};

use crate::config::ModelConfig;
use crate::error::{MnemeError, Result};
use crate::markdown::ParsedDoc;

use schema::EMBED_DIM;

/// A chunk `c` without a vector. `chunks_vec_rowids` is the shadow table of `sqlite-vec` 0.1, part
/// of the database format; a lookup in `chunks_vec` itself reads the vector and takes seconds.
const NO_VECTOR: &str = "NOT EXISTS (SELECT 1 FROM chunks_vec_rowids r WHERE r.rowid = c.id)";

pub struct IndexDb {
    conn: Connection,
    root_name: String,
    db_path: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Meta {
    pub model: String,
    pub precision: String,
    pub dims: u32,
    pub schema_version: u32,
}

/// Stored per-document state for reconcile dedup (US-654).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocState {
    pub content_hash: String,
    pub mtime: i64,
    pub size: i64,
}

/// A minimal FTS hit — `address` is the full `{root}/{rel}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FtsHit {
    pub address: String,
    pub heading: Option<String>,
    pub snippet: String,
}

/// Metadata filters for [`IndexDb::search_text`] / `tag_counts` / `docs_with_tag` (US-655).
/// All FTS-compatible (plain SQL predicates) — the vector lane + RRF graft on in US-658.
#[derive(Debug, Clone, Default)]
pub struct SearchFilter {
    /// Rel-path prefix within the root (`""`/`None` = whole root).
    pub subtree: Option<String>,
    /// Document must carry every one of these tags.
    pub tags: Vec<String>,
    /// Document must carry none of these tags.
    pub exclude_tags: Vec<String>,
    /// Inclusive `documents.created` lower bound (ISO `YYYY-MM-DD`).
    pub created_from: Option<String>,
    /// Inclusive `documents.created` upper bound.
    pub created_to: Option<String>,
}

/// One `search` result row — one per document, best chunk wins the snippet.
#[derive(Debug, Clone, PartialEq)]
pub struct TextHit {
    pub address: String,
    pub title: String,
    pub tags: Vec<String>,
    pub snippet: String,
    /// FTS5 `bm25()` — **lower is better** (may be negative). Callers sort ascending.
    pub score: f64,
}

/// Effective document metadata read back from the index (`timeline`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocMeta {
    pub path: String,
    pub title: String,
    pub created: Option<String>,
    pub verified: Option<String>,
    pub tags: Vec<String>,
}

/// SHA-256 of bytes as a lowercase hex string (documents.content_hash). US-654 calls this for
/// reconcile dedup decisions; US-653 uses it to store complete rows.
pub fn content_hash(bytes: &[u8]) -> String {
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    hex::encode(digest)
}

impl IndexDb {
    /// Open (or create) the per-root index at `<root_folder>/.mneme/<modelId>/index-v<N>.db`.
    /// An intact database is not written to; a damaged one is moved aside and built again
    /// (see [`open`]).
    pub fn open_or_create(root_name: &str, root_folder: &Path, model: &ModelConfig) -> Result<Self> {
        let (conn, db_path) = open::open_database(root_folder, model)?;
        Ok(Self {
            conn,
            root_name: root_name.to_string(),
            db_path,
        })
    }

    /// Open an **existing** index DB read-only (a member of the [`pool::ReadPool`], US-659). No
    /// schema creation — the writer's `open_or_create` owns that. `query_only` + the read-only
    /// open flags guarantee this connection never writes, so it reads committed WAL snapshots
    /// concurrently with the writer. `sqlite-vec`'s auto-extension applies to every connection,
    /// so KNN works here too.
    pub fn open_readonly(root_name: &str, db_path: &Path) -> Result<Self> {
        schema::register_sqlite_vec();
        use rusqlite::OpenFlags;
        let conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        )?;
        conn.execute_batch("PRAGMA query_only=ON; PRAGMA busy_timeout=5000;")?;
        Ok(Self {
            conn,
            root_name: root_name.to_string(),
            db_path: db_path.to_path_buf(),
        })
    }

    pub fn root_name(&self) -> &str {
        &self.root_name
    }

    /// The on-disk path of this versioned index DB (`status` inventory). US-655.
    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn meta(&self) -> Result<Meta> {
        let get = |key: &str| -> Result<String> {
            self.conn
                .query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
                .map_err(|e| match e {
                    rusqlite::Error::QueryReturnedNoRows => {
                        MnemeError::Schema(format!("missing meta key '{key}'"))
                    }
                    other => MnemeError::Sqlite(other),
                })
        };
        Ok(Meta {
            model: get("model")?,
            precision: get("precision")?,
            dims: get("dims")?.parse().unwrap_or(EMBED_DIM),
            schema_version: get("schema_version")?.parse().unwrap_or(0),
        })
    }

    /// A write transaction. `IMMEDIATE`, so that a locked database is waited for (`busy_timeout`):
    /// a transaction that reads first and then writes fails at once.
    fn begin(&self) -> Result<Transaction<'_>> {
        Ok(Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?)
    }

    /// Delete-then-insert. Replaces any existing rows for `rel_path` with the parsed document.
    /// The new chunks have no vectors. All in one transaction.
    pub fn upsert_document(
        &self,
        rel_path: &str,
        doc: &ParsedDoc,
        content_hash: &str,
        mtime: i64,
        size: i64,
    ) -> Result<()> {
        let tx = self.begin()?;

        if let Some(doc_id) = doc_id_for(&tx, rel_path)? {
            // The document row too, else the UNIQUE(path) constraint trips.
            remove_document(&tx, doc_id)?;
        }

        tx.execute(
            "INSERT INTO documents (path, title, created, verified, content_hash, mtime, size)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                rel_path,
                doc.meta.title,
                doc.meta.created,
                doc.meta.verified,
                content_hash,
                mtime,
                size
            ],
        )?;
        let doc_id = tx.last_insert_rowid();

        for tag in &doc.meta.tags {
            tx.execute(
                "INSERT OR IGNORE INTO doc_tags (doc_id, tag) VALUES (?1, ?2)",
                params![doc_id, tag],
            )?;
        }

        {
            let mut ins_chunk = tx.prepare(
                "INSERT INTO chunks (doc_id, ordinal, heading, text) VALUES (?1, ?2, ?3, ?4)",
            )?;
            let mut ins_fts = tx.prepare("INSERT INTO chunks_fts (rowid, text) VALUES (?1, ?2)")?;
            let mut del_vec = tx.prepare("DELETE FROM chunks_vec WHERE rowid=?1")?;
            for (i, c) in doc.chunks.iter().enumerate() {
                ins_chunk.execute(params![doc_id, c.ordinal as i64, c.heading, c.text])?;
                let chunk_id = tx.last_insert_rowid();
                // SQLite uses ids again: a vector left under this one is of another text.
                del_vec.execute([chunk_id])?;
                // The FTS copy is enriched with the chunk heading — and the document title on
                // the first chunk — so a term that appears only in a heading or the title is
                // still matched by text-mode search (the body alone misses it, e.g. an H1
                // "Docker …" when the body only says "Dockerfile"). The stored `chunks.text`
                // stays body-only (used for display + the vector snippet).
                let mut fts = String::new();
                if i == 0 && !doc.meta.title.is_empty() {
                    fts.push_str(&doc.meta.title);
                    fts.push('\n');
                }
                if let Some(h) = &c.heading {
                    fts.push_str(h);
                    fts.push('\n');
                }
                fts.push_str(&c.text);
                ins_fts.execute(params![chunk_id, fts])?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    pub fn delete_document(&self, rel_path: &str) -> Result<()> {
        let tx = self.begin()?;
        if let Some(doc_id) = doc_id_for(&tx, rel_path)? {
            remove_document(&tx, doc_id)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Delete up to `limit` documents below `folder`, in one transaction. Returns how many.
    pub fn delete_below(&self, folder: &str, limit: usize) -> Result<usize> {
        let tx = self.begin()?;
        let ids = ids_below(&tx, folder, limit as i64)?;
        for &id in &ids {
            remove_document(&tx, id)?;
        }
        tx.commit()?;
        Ok(ids.len())
    }

    /// The rows below `from` take the same paths below `to`, in one transaction. Chunk ids stay, so
    /// the vectors stay. Rows already below `to` are stale: the folder was not there before.
    pub fn move_below(&self, from: &str, to: &str) -> Result<()> {
        let tx = self.begin()?;
        for id in ids_below(&tx, to, -1)? {
            remove_document(&tx, id)?;
        }
        // A range, never `LIKE`: `_`, `%` and letter case are literal. '0' follows '/'.
        // `substr` counts characters.
        tx.execute(
            "UPDATE documents SET path = ?2 || substr(path, ?3)
             WHERE path >= ?1 || '/' AND path < ?1 || '0'",
            params![from, to, from.chars().count() as i64 + 1],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn doc_state(&self, rel_path: &str) -> Result<Option<DocState>> {
        Ok(self
            .conn
            .query_row(
                "SELECT content_hash, mtime, size FROM documents WHERE path=?1",
                [rel_path],
                |r| {
                    Ok(DocState {
                        content_hash: r.get(0)?,
                        mtime: r.get(1)?,
                        size: r.get(2)?,
                    })
                },
            )
            .optional()?)
    }

    /// The stored state of every document, by path.
    pub fn doc_states(&self) -> Result<HashMap<String, DocState>> {
        let mut stmt = self.conn.prepare("SELECT path, content_hash, mtime, size FROM documents")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get(0)?, DocState { content_hash: r.get(1)?, mtime: r.get(2)?, size: r.get(3)? }))
        })?;
        Ok(rows.collect::<rusqlite::Result<HashMap<_, _>>>()?)
    }

    pub fn all_doc_paths(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT path FROM documents ORDER BY path")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Refresh just the filesystem stat for an unchanged document — the content hash matched
    /// but `mtime`/`size` moved (e.g. `touch`, `git checkout`). Avoids a redundant re-parse +
    /// re-upsert on the next reconcile (the mtime+size fast-path then hits). US-654.
    pub fn update_doc_stat(&self, rel_path: &str, mtime: i64, size: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE documents SET mtime=?2, size=?3 WHERE path=?1",
            params![rel_path, mtime, size],
        )?;
        Ok(())
    }

    /// Count of indexed documents (the `status` index-vs-disk report). US-654.
    pub fn doc_count(&self) -> Result<usize> {
        let n: i64 = self
            .conn
            .query_row("SELECT count(*) FROM documents", [], |r| r.get(0))?;
        Ok(n as usize)
    }

    /// Minimal FTS query (proves the index + seeds early text search). Returns hits as full
    /// `{root}/{rel}` addresses with a snippet. The ranked, filtered, hybrid `search` with
    /// RRF + vectors is US-655/658.
    pub fn search_fts(&self, query: &str, limit: usize) -> Result<Vec<FtsHit>> {
        let match_expr = to_fts_match(query);
        if match_expr.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT d.path, c.heading, snippet(chunks_fts, 0, '[', ']', '…', 12)
             FROM chunks_fts
             JOIN chunks c    ON c.id = chunks_fts.rowid
             JOIN documents d ON d.id = c.doc_id
             WHERE chunks_fts MATCH ?1
             ORDER BY rank
             LIMIT ?2",
        )?;
        let root = self.root_name.clone();
        let rows = stmt.query_map(params![match_expr, limit as i64], move |r| {
            let path: String = r.get(0)?;
            Ok(FtsHit {
                address: format!("{root}/{path}"),
                heading: r.get(1)?,
                snippet: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Ranked, filtered FTS text search (`search` text mode). One row per document — the
    /// best-ranking chunk wins the snippet — with the metadata filter applied as SQL predicates
    /// (subtree prefix, tags include/exclude, `created` range). `score` = bm25 (lower is better).
    pub fn search_text(&self, query: &str, filter: &SearchFilter, limit: usize) -> Result<Vec<TextHit>> {
        Ok(self.text_lane(query, filter, limit)?.into_iter().map(|(_, h)| h).collect())
    }

    /// Vector KNN lane (`search` vector mode). Pre-filters candidate chunk-ids by the
    /// metadata filter, runs a constrained KNN over `chunks_vec`, collapses to one row per
    /// document (the nearest chunk wins the snippet), best-first by distance. `score` = cosine
    /// distance (lower is better). `query_vec` must be the normalized query embedding.
    pub fn search_vector(&self, query_vec: &[f32], filter: &SearchFilter, limit: usize) -> Result<Vec<TextHit>> {
        Ok(self.vector_lane(query_vec, filter, limit)?.into_iter().map(|(_, h)| h).collect())
    }

    /// Hybrid lane (`search` hybrid mode). Runs the text + vector lanes and fuses them
    /// per-document with Reciprocal Rank Fusion. Best-first by RRF score (**higher is better**).
    pub fn search_hybrid(
        &self,
        query: &str,
        query_vec: &[f32],
        filter: &SearchFilter,
        limit: usize,
    ) -> Result<Vec<TextHit>> {
        let text = self.text_lane(query, filter, limit)?;
        let vecs = self.vector_lane(query_vec, filter, limit)?;

        // Keep the richest hit per doc (prefer the text snippet; fall back to the vector one).
        let mut by_doc: HashMap<i64, TextHit> = HashMap::new();
        for (doc_id, hit) in &vecs {
            by_doc.entry(*doc_id).or_insert_with(|| hit.clone());
        }
        for (doc_id, hit) in &text {
            by_doc.insert(*doc_id, hit.clone()); // text wins the snippet when present
        }

        let text_ids: Vec<i64> = text.iter().map(|(id, _)| *id).collect();
        let vec_ids: Vec<i64> = vecs.iter().map(|(id, _)| *id).collect();
        let fused = vector::rrf_merge(&text_ids, &vec_ids);

        let mut hits = Vec::with_capacity(limit);
        for (doc_id, rrf) in fused.into_iter().take(limit) {
            if let Some(mut h) = by_doc.remove(&doc_id) {
                h.score = rrf; // RRF: higher is better
                hits.push(h);
            }
        }
        Ok(hits)
    }

    /// Rel-paths (`documents.path`) of every document matching the metadata filter — for callers
    /// (e.g. `grep`) that need to restrict a non-FTS scan to tag/date/subtree-matching docs.
    /// Reuses the shared [`push_filter_sql`] predicates so the filter semantics match `search`.
    pub fn docs_matching(&self, filter: &SearchFilter) -> Result<Vec<String>> {
        let mut sql = String::from("SELECT d.path FROM documents d WHERE 1=1");
        let mut p: Vec<Value> = Vec::new();
        push_filter_sql(&mut sql, &mut p, filter);
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(p), |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?)
    }

    /// FTS lane keeping the internal `doc_id` so the hybrid lane can fuse on it. One row per
    /// document, best-first by bm25 (ascending rank).
    fn text_lane(&self, query: &str, filter: &SearchFilter, limit: usize) -> Result<Vec<(i64, TextHit)>> {
        let match_expr = to_fts_match(query);
        if match_expr.is_empty() {
            return Ok(Vec::new());
        }
        let mut sql = String::from(
            "SELECT d.id, d.path, d.title, bm25(chunks_fts) AS score,
                    snippet(chunks_fts, 0, '[', ']', '…', 12) AS snip
             FROM chunks_fts
             JOIN chunks c    ON c.id = chunks_fts.rowid
             JOIN documents d ON d.id = c.doc_id
             WHERE chunks_fts MATCH ?",
        );
        let mut p: Vec<Value> = vec![Value::Text(match_expr)];
        push_filter_sql(&mut sql, &mut p, filter);
        // Headroom so per-document dedup (best chunk wins) can still fill `limit` documents.
        sql.push_str(" ORDER BY rank LIMIT ?");
        p.push(Value::Integer((limit as i64).saturating_mul(8).max(limit as i64)));

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(p), |r| {
            Ok((
                r.get::<_, i64>(0)?,    // doc_id
                r.get::<_, String>(1)?, // path
                r.get::<_, String>(2)?, // title
                r.get::<_, f64>(3)?,    // score (bm25)
                r.get::<_, String>(4)?, // snippet
            ))
        })?;

        let mut seen = HashSet::new();
        let mut hits = Vec::new();
        for row in rows {
            let (doc_id, path, title, score, snippet) = row?;
            if !seen.insert(doc_id) {
                continue; // already kept this document's best chunk
            }
            hits.push((
                doc_id,
                TextHit {
                    address: format!("{}/{}", self.root_name, path),
                    title,
                    tags: self.tags_for_doc(doc_id)?,
                    snippet,
                    score,
                },
            ));
            if hits.len() >= limit {
                break;
            }
        }
        Ok(hits)
    }

    /// Vector KNN lane keeping the internal `doc_id`. Pre-filters candidate chunk-ids by the
    /// metadata filter (when present), runs a `rowid IN (…)`-constrained KNN, collapses to one
    /// row per document (nearest chunk wins), best-first by distance.
    fn vector_lane(&self, query_vec: &[f32], filter: &SearchFilter, limit: usize) -> Result<Vec<(i64, TextHit)>> {
        let k = (limit.saturating_mul(8)).max(limit) as i64;

        // Pre-filter: candidate chunk-ids matching the metadata filter (skipped when no filter).
        let candidates: Option<Vec<i64>> = if filter_is_empty(filter) {
            None
        } else {
            let mut sql =
                String::from("SELECT c.id FROM chunks c JOIN documents d ON d.id = c.doc_id WHERE 1=1");
            let mut p: Vec<Value> = Vec::new();
            push_filter_sql(&mut sql, &mut p, filter);
            let mut stmt = self.conn.prepare(&sql)?;
            let ids = stmt
                .query_map(params_from_iter(p), |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if ids.is_empty() {
                return Ok(Vec::new()); // filter excludes everything → no vector hits
            }
            Some(ids)
        };

        let mut sql = String::from(
            "SELECT v.distance, c.doc_id, c.heading, c.text, d.path, d.title
             FROM chunks_vec v
             JOIN chunks c    ON c.id = v.rowid
             JOIN documents d ON d.id = c.doc_id
             WHERE v.embedding MATCH ? AND k = ?",
        );
        let mut p: Vec<Value> = vec![Value::Blob(vector::to_blob(query_vec)), Value::Integer(k)];
        if let Some(ids) = &candidates {
            sql.push_str(" AND v.rowid IN (");
            for (i, id) in ids.iter().enumerate() {
                if i > 0 {
                    sql.push(',');
                }
                sql.push('?');
                p.push(Value::Integer(*id));
            }
            sql.push(')');
        }
        sql.push_str(" ORDER BY v.distance");

        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(p), |r| {
            Ok((
                r.get::<_, f64>(0)?,            // distance
                r.get::<_, i64>(1)?,            // doc_id
                r.get::<_, Option<String>>(2)?, // heading
                r.get::<_, String>(3)?,         // chunk text
                r.get::<_, String>(4)?,         // path
                r.get::<_, String>(5)?,         // title
            ))
        })?;

        let mut seen = HashSet::new();
        let mut hits = Vec::new();
        for row in rows {
            let (distance, doc_id, heading, text, path, title) = row?;
            if !seen.insert(doc_id) {
                continue; // already kept this document's nearest chunk
            }
            hits.push((
                doc_id,
                TextHit {
                    address: format!("{}/{}", self.root_name, path),
                    title,
                    tags: self.tags_for_doc(doc_id)?,
                    snippet: snippet_from(heading.as_deref(), &text),
                    score: distance,
                },
            ));
            if hits.len() >= limit {
                break;
            }
        }
        Ok(hits)
    }

    /// True if every chunk of `rel_path` has a vector. A document without chunks (or an unknown
    /// path) has nothing to embed.
    pub fn doc_has_vectors(&self, rel_path: &str) -> Result<bool> {
        Ok(self.chunks_without_vectors(rel_path, 1)?.is_empty())
    }

    /// `(path, content_hash)` of every document with a chunk that has no vector, by path.
    pub fn docs_without_vectors(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT d.path, d.content_hash FROM documents d
             WHERE EXISTS (SELECT 1 FROM chunks c WHERE c.doc_id = d.id AND {NO_VECTOR})
             ORDER BY d.path"
        ))?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Up to `limit` chunks `(id, text)` of a document that have no vector, in ordinal order: the
    /// next embedding batch.
    pub fn chunks_without_vectors(&self, rel_path: &str, limit: usize) -> Result<Vec<(i64, String)>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT c.id, c.text FROM chunks c JOIN documents d ON d.id = c.doc_id
             WHERE d.path = ?1 AND {NO_VECTOR}
             ORDER BY c.ordinal LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![rel_path, limit as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Store `(chunk_id, embedded text, vector)` triples in one transaction. A vector is written only
    /// while the chunk still has the embedded text: the document can change meanwhile, and SQLite
    /// uses ids again. The same text under the same id may take it, as a vector depends only on
    /// the text.
    pub fn write_chunk_vectors(&self, items: &[(i64, String, Vec<f32>)]) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        if let Some((_, _, v)) = items.iter().find(|(_, _, v)| v.len() != EMBED_DIM as usize) {
            return Err(MnemeError::Embed(format!(
                "embedding dim {} != index dim {EMBED_DIM}",
                v.len()
            )));
        }
        let tx = self.begin()?;
        {
            let mut same = tx.prepare("SELECT 1 FROM chunks WHERE id=?1 AND text=?2")?;
            let mut del = tx.prepare("DELETE FROM chunks_vec WHERE rowid=?1")?;
            let mut ins = tx.prepare("INSERT INTO chunks_vec (rowid, embedding) VALUES (?1, ?2)")?;
            for (id, text, v) in items {
                if !same.exists(params![id, text])? {
                    continue;
                }
                del.execute([id])?;
                ins.execute(params![id, vector::to_blob(v)])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Distinct tags + document counts (`tags`), optionally scoped to a rel-path prefix.
    pub fn tag_counts(&self, subtree: Option<&str>) -> Result<Vec<(String, usize)>> {
        let mut sql = String::from(
            "SELECT t.tag, count(*) FROM doc_tags t JOIN documents d ON d.id = t.doc_id",
        );
        let mut p: Vec<Value> = Vec::new();
        if let Some(st) = subtree.filter(|s| !s.is_empty()) {
            sql.push_str(" WHERE (d.path = ? OR d.path LIKE ?)");
            p.push(Value::Text(st.to_string()));
            p.push(Value::Text(format!("{st}/%")));
        }
        sql.push_str(" GROUP BY t.tag ORDER BY t.tag");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(p), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as usize))
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Documents carrying `tag` (`timeline` uses `"log"`), optionally scoped to a rel-path
    /// prefix. Returns effective metadata; the caller derives the timeline date from the filename.
    pub fn docs_with_tag(&self, tag: &str, subtree: Option<&str>) -> Result<Vec<DocMeta>> {
        let mut sql = String::from(
            "SELECT d.id, d.path, d.title, d.created, d.verified
             FROM documents d
             JOIN doc_tags t ON t.doc_id = d.id AND t.tag = ?",
        );
        let mut p: Vec<Value> = vec![Value::Text(tag.to_string())];
        if let Some(st) = subtree.filter(|s| !s.is_empty()) {
            sql.push_str(" WHERE (d.path = ? OR d.path LIKE ?)");
            p.push(Value::Text(st.to_string()));
            p.push(Value::Text(format!("{st}/%")));
        }
        sql.push_str(" ORDER BY d.path");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(p), |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (doc_id, path, title, created, verified) = row?;
            out.push(DocMeta {
                tags: self.tags_for_doc(doc_id)?,
                path,
                title,
                created,
                verified,
            });
        }
        Ok(out)
    }

    fn tags_for_doc(&self, doc_id: i64) -> Result<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT tag FROM doc_tags WHERE doc_id = ?1 ORDER BY tag")?;
        let rows = stmt.query_map([doc_id], |r| r.get::<_, String>(0))?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}

/// Append the shared `SearchFilter` predicates (subtree prefix, tags include/exclude, `created`
/// range) to a query that already exposes the `documents` alias `d`. Shared by the text and
/// vector lanes so both filter identically.
fn push_filter_sql(sql: &mut String, p: &mut Vec<Value>, filter: &SearchFilter) {
    if let Some(st) = filter.subtree.as_deref().filter(|s| !s.is_empty()) {
        sql.push_str(" AND (d.path = ? OR d.path LIKE ?)");
        p.push(Value::Text(st.to_string()));
        p.push(Value::Text(format!("{st}/%")));
    }
    for tag in &filter.tags {
        sql.push_str(" AND EXISTS (SELECT 1 FROM doc_tags t WHERE t.doc_id = d.id AND t.tag = ?)");
        p.push(Value::Text(tag.clone()));
    }
    for tag in &filter.exclude_tags {
        sql.push_str(" AND NOT EXISTS (SELECT 1 FROM doc_tags t WHERE t.doc_id = d.id AND t.tag = ?)");
        p.push(Value::Text(tag.clone()));
    }
    if let Some(from) = &filter.created_from {
        sql.push_str(" AND d.created >= ?");
        p.push(Value::Text(from.clone()));
    }
    if let Some(to) = &filter.created_to {
        sql.push_str(" AND d.created <= ?");
        p.push(Value::Text(to.clone()));
    }
}

/// Sanitize a free-form user query into a safe SQLite FTS5 `MATCH` expression.
///
/// `search` accepts ordinary prose, but FTS5 parses the `MATCH` string as a
/// query *expression* — so metacharacters that appear in normal text (hyphens,
/// colons, quotes, `*`, parentheses, and the bareword operators `AND`/`OR`/`NOT`/
/// `NEAR`) are interpreted as syntax and make the query error out. For example
/// `My-App EDW` fails with `no such column: App` because FTS5 reads the
/// hyphen as a column-filter operator.
///
/// We tokenize on whitespace and wrap each token in double quotes (doubling any
/// embedded `"`), turning every token into a literal phrase. FTS5 implicitly ANDs
/// the phrases, so normal multi-term search semantics are preserved while every
/// operator is neutralized. Tokens with no alphanumeric content tokenize to an
/// empty phrase (which FTS5 rejects), so they are dropped. An all-whitespace or
/// operator-only query yields an empty string; callers treat that as "no FTS
/// match" (the vector lane still contributes in hybrid mode).
fn to_fts_match(query: &str) -> String {
    query
        .split_whitespace()
        .filter(|tok| tok.chars().any(char::is_alphanumeric))
        .map(|tok| format!("\"{}\"", tok.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether a filter constrains nothing — lets the vector lane skip the candidate-id pre-filter
/// and run an unconstrained KNN.
fn filter_is_empty(filter: &SearchFilter) -> bool {
    filter.subtree.as_deref().map_or(true, str::is_empty)
        && filter.tags.is_empty()
        && filter.exclude_tags.is_empty()
        && filter.created_from.is_none()
        && filter.created_to.is_none()
}

/// Build a short search snippet for the vector lane (FTS supplies its own via `snippet()`):
/// the heading (when present) plus a truncated slice of the chunk text.
fn snippet_from(heading: Option<&str>, text: &str) -> String {
    const MAX: usize = 200;
    let body: String = text.chars().take(MAX).collect();
    let body = body.trim();
    match heading {
        Some(h) if !h.is_empty() => format!("{h} — {body}"),
        _ => body.to_string(),
    }
}

fn doc_id_for(conn: &Connection, rel_path: &str) -> Result<Option<i64>> {
    Ok(conn
        .query_row("SELECT id FROM documents WHERE path=?1", [rel_path], |r| r.get(0))
        .optional()?)
}

/// Remove one document with everything that belongs to it.
fn remove_document(conn: &Connection, doc_id: i64) -> Result<()> {
    remove_doc_rows(conn, doc_id)?;
    conn.execute("DELETE FROM documents WHERE id=?1", [doc_id])?;
    Ok(())
}

/// Ids of the documents below `folder`; `limit` -1 for all.
fn ids_below(conn: &Connection, folder: &str, limit: i64) -> Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM documents WHERE path >= ?1 || '/' AND path < ?1 || '0' LIMIT ?2",
    )?;
    let rows = stmt.query_map(params![folder, limit], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

/// Remove a document's chunk-derived rows that FK cascade can't reach (the virtual tables).
/// `chunks` + `doc_tags` are cascaded when the `documents` row is deleted; `chunks_fts` and
/// `chunks_vec` (vec0) are virtual and must be deleted by `rowid` explicitly.
fn remove_doc_rows(conn: &Connection, doc_id: i64) -> Result<()> {
    let chunk_ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM chunks WHERE doc_id=?1")?;
        let rows = stmt.query_map([doc_id], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for id in &chunk_ids {
        conn.execute("DELETE FROM chunks_fts WHERE rowid=?1", [id])?;
        conn.execute("DELETE FROM chunks_vec WHERE rowid=?1", [id])?;
    }
    Ok(())
}
