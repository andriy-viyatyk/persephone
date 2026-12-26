//! The index rows after a file operation, in the same call. The file operation is done by now, so a
//! step that fails here does not fail it: it is logged, asks for a pass and is returned as a text.
//! A root without an index is skipped. No step holds `Root::edits`.

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::error::{MnemeError, Result};
use crate::index::RootIndex;
use crate::indexer::reindex_file;
use crate::roots::Root;
use crate::store::{is_indexable, Changed, Deleted};

/// Longest time that a call removes the rows of a deleted folder.
const FOLDER_ROWS_LIMIT: Duration = Duration::from_secs(2);
/// Documents per transaction; the writer lock is free between them.
const FOLDER_ROWS_BATCH: usize = 20;

/// Index a written document when it is part of the **index set** (the root's include list), and
/// have its vectors made first. Other files are stored and listed but never indexed, so no scan
/// drops a row that a write made.
pub(super) fn written(changed: &Changed) -> Option<String> {
    let index = changed.root.index().ok()?;
    let rows = || -> Result<bool> {
        if !is_indexable(&changed.root.config(), &changed.rel)? {
            return Ok(false);
        }
        let done = reindex_file(&index.writer(), &changed.rel, &changed.abs);
        match done {
            // Deleted or moved by a later call: nothing to index.
            Err(MnemeError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            done => done.map(|_| true),
        }
    };
    match rows() {
        Ok(true) => {
            changed.root.job.embed_first(&changed.root, &changed.rel);
            None
        }
        Ok(false) => None,
        Err(e) => Some(problem(&changed.root, e)),
    }
}

/// `complete`: false when a part of it could not be deleted; a scan then removes what is gone.
pub(super) fn deleted(gone: &Deleted, complete: bool) -> Option<String> {
    if !complete {
        gone.root.request_pass();
        return None;
    }
    let index = gone.root.index().ok()?;
    if gone.was_dir {
        return folder_deleted(&gone.root, &index, &gone.rel);
    }
    let removed = index.writer().delete_document(&gone.rel);
    removed.err().map(|e| problem(&gone.root, e))
}

pub(super) fn renamed(from: &Changed, to: &Changed) -> Option<String> {
    let same_root = from.root.name() == to.root.name();
    // A link is not a folder here: the walk does not follow one, so it has no rows.
    let folder = std::fs::symlink_metadata(&to.abs).is_ok_and(|m| m.is_dir());
    let index = from.root.index().ok();
    if folder {
        let done = index.and_then(|index| {
            if same_root {
                // The paths change and the vectors stay.
                let moved = index.writer().move_below(&from.rel, &to.rel);
                moved.err().map(|e| problem(&from.root, e))
            } else {
                folder_deleted(&from.root, &index, &from.rel)
            }
        });
        // The ignore rules of the new place; in another root also the rows themselves.
        to.root.request_pass();
        return done;
    }
    if let Some(index) = index {
        let removed = index.writer().delete_document(&from.rel);
        if let Err(e) = removed {
            // The pass that this asks for makes the new row too: no second wait for a locked index.
            to.root.request_pass();
            return Some(problem(&from.root, e));
        }
    }
    // A moved link is not indexed.
    if to.abs.is_symlink() {
        return None;
    }
    written(to)
}

/// Remove the rows below a folder that is gone, for at most [`FOLDER_ROWS_LIMIT`].
fn folder_deleted(root: &Arc<Root>, index: &RootIndex, folder: &str) -> Option<String> {
    let started = Instant::now();
    loop {
        let removed = index.writer().delete_below(folder, FOLDER_ROWS_BATCH);
        match removed {
            Ok(0) => return None,
            Err(e) => return Some(problem(root, e)),
            Ok(_) if started.elapsed() >= FOLDER_ROWS_LIMIT => {
                root.request_pass();
                return Some(
                    "the folder was deleted; the rest of its search rows is removed in the background"
                        .to_string(),
                );
            }
            Ok(_) => {}
        }
    }
}

fn problem(root: &Arc<Root>, error: MnemeError) -> String {
    tracing::warn!(root = %root.name(), "index not updated: {error}");
    root.request_pass();
    format!(
        "index not updated: {error}. The file is as requested; Mneme updates the search index in the background."
    )
}
