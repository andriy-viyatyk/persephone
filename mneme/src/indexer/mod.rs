//! Indexer — keeps the per-root SQLite index consistent with the files on disk.
//!
//! [`scan`] walks a root and brings the document rows up to date: an **mtime+size fast-path**, a
//! content hash for the candidates, and the rows of files that are gone are dropped. It writes no
//! vectors. A time of change that is too close to the read is stored as unknown, so that the next
//! pass reads the file again. [`job`] is the one thread per root that runs the scan and then embeds what has none.
//! `reindex_file` is what `write` and `edit` do in their own call.

mod job;

pub(crate) use job::IndexJob;
pub use job::{Phase, ReindexProgress};

use std::collections::HashSet;
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::ErrorCode;
use tokio_util::sync::CancellationToken;

use crate::config::RootConfig;
use crate::error::{MnemeError, Result};
use crate::index::{content_hash, DocState, IndexDb, RootIndex};
use crate::markdown::parse_document;
use crate::store::replace::remove_stale_temps;
use crate::store::walk::{keeps_row, walk_index, IndexWalk};

/// What happened to one file during [`index_one`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexOutcome {
    /// New file, or content changed → `upsert_document`.
    Indexed,
    /// Content unchanged, the stored time or size changed → `update_doc_stat` only.
    Refreshed,
    /// Nothing changed: the stored time and size matched (no read), or the time is not trusted and
    /// the content is the same.
    Skipped,
}

/// The tally of a `reindex`: the file counts of one scan and what was embedded after it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReconcileStats {
    pub scanned: usize,
    pub indexed: usize,
    pub refreshed: usize,
    pub skipped: usize,
    /// Documents that got vectors.
    pub vectorized: usize,
    pub deleted: usize,
    /// Files and folders that could not be indexed or read, and documents that did not embed.
    pub errors: usize,
}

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

/// Reconcile one file against the index. `rel` is the forward-slash path within the root;
/// `abs` is the absolute path on disk.
pub fn index_one(db: &IndexDb, rel: &str, abs: &Path) -> Result<IndexOutcome> {
    let md = std::fs::metadata(abs)?;
    let mtime = system_time_to_secs(md.modified()?);
    let state = db.doc_state(rel)?;
    // fast-path: no read, no hash.
    if state
        .as_ref()
        .is_some_and(|s| s.mtime == mtime && s.size == md.len() as i64)
    {
        return Ok(IndexOutcome::Skipped);
    }
    read_into_index(db, rel, abs, &md, state)
}

/// Like [`index_one`] but **without** the mtime+size fast-path — always reads + content-hashes.
/// `write`/`edit` use this: the caller just changed the content, so the stat-based skip is unsafe
/// (a same-length edit within the filesystem's mtime resolution would otherwise be wrongly
/// skipped). Content-hash dedup still avoids a redundant upsert when the bytes are identical.
pub fn reindex_file(db: &IndexDb, rel: &str, abs: &Path) -> Result<IndexOutcome> {
    let md = std::fs::metadata(abs)?;
    let state = db.doc_state(rel)?;
    read_into_index(db, rel, abs, &md, state)
}

/// Read and hash the file, and write what differs from `state`.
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

fn upsert(
    db: &IndexDb,
    rel: &str,
    bytes: &[u8],
    hash: &str,
    md: &std::fs::Metadata,
    mtime: i64,
    size: i64,
) -> Result<()> {
    // `title` fallback expects the file stem (no extension); the chunker / frontmatter
    // resolver derive the rest from the body.
    let stem = Path::new(rel)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel.to_string());
    let content = String::from_utf8_lossy(bytes);
    let birthtime = md.created().ok();
    let parsed = parse_document(&stem, &content, birthtime, md.modified()?);
    db.upsert_document(rel, &parsed, hash, mtime, size)
}

/// What a complete [`scan`] found.
pub(crate) struct Scan {
    stats: ReconcileStats,
    total: usize,
    /// The last file that failed, or the first entry that could not be read.
    error: Option<String>,
}

/// Bring the document rows of a root up to date. Per-file errors are logged and counted; a locked
/// database ends the scan. The writer lock is taken for one file at a time, so a file operation
/// slips in between. `None`: cancelled.
pub(crate) fn scan(
    index: &RootIndex,
    cfg: &RootConfig,
    token: &CancellationToken,
    on_progress: &mut dyn FnMut(ReindexProgress),
) -> Result<Option<Scan>> {
    // Before the walk: a row that appears or changes from here on is not the sweep's.
    let before = index.read(|db| db.doc_states())?;
    // The index set (include/ignore); the file tools see more.
    let IndexWalk { files, temps, unreadable } = walk_index(cfg)?;
    remove_stale_temps(&temps);
    let mut stats = ReconcileStats::default();
    stats.errors += unreadable.iter().filter(|u| !u.gone).count();
    let mut failed = None;
    let total = files.len();
    let mut report = |processed| {
        on_progress(ReindexProgress { phase: Phase::Scanning, processed, total, ..Default::default() })
    };
    report(0);

    let mut present: HashSet<&str> = HashSet::with_capacity(total);
    for (i, file) in files.iter().enumerate() {
        if token.is_cancelled() {
            return Ok(None);
        }
        present.insert(&file.rel);
        let outcome = index_one(&index.writer(), &file.rel, &file.abs);
        match outcome {
            Ok(IndexOutcome::Indexed) => stats.indexed += 1,
            Ok(IndexOutcome::Refreshed) => stats.refreshed += 1,
            Ok(IndexOutcome::Skipped) => stats.skipped += 1,
            // Deleted or moved since the walk: not an error, and its row goes.
            Err(MnemeError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                present.remove(file.rel.as_str());
                continue;
            }
            // Every further file would wait for the lock as well.
            Err(e) if is_locked(&e) => return Err(e),
            Err(e) => {
                stats.errors += 1;
                tracing::warn!(file = %file.rel, "index failed: {e}");
                failed = Some(format!("{}: {e}", file.rel));
            }
        }
        stats.scanned += 1;
        report(i + 1);
    }

    // An unmounted drive shows an empty folder: nothing is deleted while the database is not there.
    if index.db_path().exists() {
        for (rel, state) in &before {
            if token.is_cancelled() {
                return Ok(None);
            }
            if present.contains(rel.as_str()) || keeps_row(&unreadable, rel) {
                continue;
            }
            let writer = index.writer();
            // Written, renamed or removed since the walk began: the row stays.
            let deleted = writer.doc_state(rel).and_then(|now| {
                if now.as_ref() != Some(state) {
                    return Ok(false);
                }
                writer.delete_document(rel).map(|()| true)
            });
            match deleted {
                Ok(deleted) => stats.deleted += usize::from(deleted),
                Err(e) if is_locked(&e) => return Err(e),
                Err(e) => {
                    stats.errors += 1;
                    tracing::warn!(file = %rel, "delete failed: {e}");
                    failed = Some(format!("{rel}: {e}"));
                }
            }
        }
    }

    let error = failed.or_else(|| {
        unreadable.iter().find(|u| !u.gone).map(|u| match &u.rel {
            Some(rel) => format!("{rel}: {}", u.reason),
            None => u.reason.clone(),
        })
    });
    tracing::info!(root = %cfg.name, ?stats, "scan complete");
    Ok(Some(Scan { stats, total, error }))
}

/// Another process or connection holds the database.
fn is_locked(error: &MnemeError) -> bool {
    matches!(
        error,
        MnemeError::Sqlite(rusqlite::Error::SqliteFailure(e, _))
            if matches!(e.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
}

/// Convert a `SystemTime` to epoch seconds (`documents.mtime` storage + fast-path compare).
fn system_time_to_secs(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}
