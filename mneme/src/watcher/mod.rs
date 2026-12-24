//! File watcher — an always-on, debounced `notify` watcher per root.
//!
//! On each debounced batch of filesystem events (after a coarse ignore filter), it requests an
//! indexing pass of the root — the authoritative sync. The watcher only
//! needs to (a) avoid self-trigger, (b) wake a reconcile, and (c) hand changed
//! `mneme://{root}/{path}` URIs to the MCP subscription fan-out (US-670, via an optional
//! [`WatchNotifier`]); it does **not** decide per-file indexability (the reconcile's `walk_root`
//! is authoritative — US-654 Concern 3).
//!
//! **Self-trigger guard (Concern 2):** the per-root index lives at `<root>/.mneme/…` and, in
//! WAL mode, SQLite continuously writes `*.db-wal`/`*.db-shm` *inside the watched tree*.
//! [`is_watch_ignored`] drops any event whose root-relative path contains a [`DEFAULT_IGNORES`]
//! component (`.mneme` first), so the index's own writes can't drive an infinite reconcile loop.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use notify_debouncer_full::notify::event::ModifyKind;
use notify_debouncer_full::notify::{EventKind, RecursiveMode};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, DebouncedEvent};

use crate::error::Result;
use crate::roots::Root;
use crate::store::replace::{is_temp_name, ReplacedPaths};
use crate::store::DEFAULT_IGNORES;

/// Debounce window — coalesces a burst (e.g. a `git pull`) into a single reconcile (US-651).
const DEBOUNCE: Duration = Duration::from_millis(500);

/// An always-on recursive watcher over one root. Dropping it stops watching.
pub struct RootWatcher {
    // The debouncer owns the underlying watcher and its worker thread.
    debouncer: notify_debouncer_full::Debouncer<
        notify_debouncer_full::notify::RecommendedWatcher,
        notify_debouncer_full::RecommendedCache,
    >,
}

impl RootWatcher {
    /// Watch `folder` recursively; on each debounced batch, notify subscribers and request a
    /// coalesced pass of the root. The handler holds the root weakly, so a watcher keeps neither
    /// the root nor its index alive. Returns after the whole tree has been walked.
    pub fn start(root: &Arc<Root>, folder: &Path) -> Result<Self> {
        let name = root.name().to_string();
        let notifier = root.ctx.notifier.clone();
        let root = Arc::downgrade(root);
        let watch_path = folder.to_path_buf();
        let folder = folder.to_path_buf();
        let handler = move |result: DebounceEventResult| {
            // The pass runs on a thread of its own, so `stop` never waits for one.
            let trigger = || {
                if let Some(root) = root.upgrade() {
                    root.request_pass();
                }
            };
            match result {
                Ok(events) => {
                    let Some(owner) = root.upgrade() else {
                        return;
                    };
                    let (changed, structural) = classify_batch(&folder, &events, &owner.replaced);
                    if changed.is_empty() {
                        return;
                    }
                    if let Some(n) = &notifier {
                        for rel in &changed {
                            n.updated(format!("mneme://{name}/{rel}"));
                        }
                        if structural {
                            n.list_changed();
                        }
                    }
                    trigger();
                }
                Err(errors) => {
                    // A watch error (incl. buffer overflow / rescan) is recoverable — reconcile
                    // to resync rather than trusting incremental events, and keep watching. The
                    // document set may have shifted, so nudge subscribers to re-list (US-670).
                    for e in &errors {
                        tracing::warn!(root = %name, "watch error: {e}");
                    }
                    if let Some(n) = &notifier {
                        n.list_changed();
                    }
                    trigger();
                }
            }
        };

        let mut debouncer = new_debouncer(DEBOUNCE, None, handler)?;
        debouncer.watch(&watch_path, RecursiveMode::Recursive)?;

        Ok(Self { debouncer })
    }

    /// Stop watching and wait for the watcher's thread to end.
    pub fn stop(self) {
        self.debouncer.stop();
    }
}

/// What a batch of events changed: the paths to report as updated (each once), and whether the
/// set of names changed. A save by rename, ours or another program's, replaces a file and leaves
/// the set as it was.
pub fn classify_batch(
    folder: &Path,
    events: &[DebouncedEvent],
    replaced: &ReplacedPaths,
) -> (BTreeSet<String>, bool) {
    let removed: HashSet<&PathBuf> = events
        .iter()
        .filter(|ev| matches!(ev.kind, EventKind::Remove(_)))
        .flat_map(|ev| &ev.paths)
        .collect();
    let is_file = |path: &Path| std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file());
    let mut changed = BTreeSet::new();
    let mut structural = false;
    for ev in events {
        let from_temp = ev
            .paths
            .iter()
            .any(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(is_temp_name));
        for path in &ev.paths {
            if is_watch_ignored(folder, path) {
                continue;
            }
            let Ok(rel) = path.strip_prefix(folder) else {
                continue;
            };
            let rel = rel.to_string_lossy().replace('\\', "/");
            let arrival = match ev.kind {
                EventKind::Create(_) => true,
                EventKind::Modify(ModifyKind::Name(_)) => from_temp,
                _ => false,
            };
            if arrival {
                // Taken in any case, so the mark is used up.
                let marked = replaced.take(&rel);
                structural |= !(is_file(path) && (marked || removed.contains(path)));
            } else {
                match ev.kind {
                    EventKind::Remove(_) if !is_file(path) => {
                        replaced.forget(&rel);
                        structural = true;
                    }
                    EventKind::Modify(ModifyKind::Name(_)) => structural = true,
                    _ => {}
                }
            }
            changed.insert(rel);
        }
    }
    (changed, structural)
}

/// Coarse filter: is `path` inside an ignored directory of `root_folder`, or a temporary file?
/// Drops the index's own `.mneme/` writes (and `.git`/`node_modules`/build dirs) so they never
/// wake a reconcile.
/// Paths outside the root are treated as ignored.
pub fn is_watch_ignored(root_folder: &Path, path: &Path) -> bool {
    let rel = match path.strip_prefix(root_folder) {
        Ok(r) => r,
        Err(_) => return true,
    };
    rel.components().any(|c| {
        let name = c.as_os_str().to_string_lossy();
        DEFAULT_IGNORES.contains(&name.as_ref()) || is_temp_name(&name)
    })
}
