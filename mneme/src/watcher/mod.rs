//! File watcher — an always-on, debounced `notify` watcher per root.
//!
//! On each debounced batch of filesystem events (after a coarse ignore filter), it requests an
//! indexing pass of the root — the authoritative sync. The watcher only
//! needs to (a) avoid self-trigger, (b) wake a reconcile, and (c) hand changed
//! `mneme://{root}/{path}` URIs to the MCP subscription fan-out (US-670, via an optional
//! [`WatchNotifier`]); it does **not** decide per-file indexability (the reconcile's `walk_root`
//! is authoritative — US-654 Concern 3).
//!
//! The debouncer keeps no file ids ([`NoCache`]): reading them needs a walk of the whole tree.
//! So on Windows the two halves of a rename arrive apart, and [`classify_batch`] reads a batch
//! as a whole.
//!
//! **Self-trigger guard (Concern 2):** the per-root index lives at `<root>/.mneme/…` and, in
//! WAL mode, SQLite continuously writes `*.db-wal`/`*.db-shm` *inside the watched tree*.
//! [`is_watch_ignored`] drops any event whose root-relative path contains a [`DEFAULT_IGNORES`]
//! component (`.mneme` first), so the index's own writes can't drive an infinite reconcile loop.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use notify_debouncer_full::notify::event::{ModifyKind, RenameMode};
use notify_debouncer_full::notify::{Config, EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{new_debouncer_opt, DebounceEventResult, DebouncedEvent, Debouncer, NoCache};

use crate::error::Result;
use crate::roots::Root;
use crate::store::replace::{is_temp_name, ReplacedPaths};
use crate::store::DEFAULT_IGNORES;

/// Debounce window — coalesces a burst (e.g. a `git pull`) into a single reconcile (US-651).
const DEBOUNCE: Duration = Duration::from_millis(500);

/// An always-on recursive watcher over one root. Dropping it stops watching.
pub struct RootWatcher {
    // The debouncer owns the underlying watcher and its worker thread.
    debouncer: Debouncer<RecommendedWatcher, NoCache>,
}

impl RootWatcher {
    /// Watch `folder` recursively; on each debounced batch, notify subscribers and request a
    /// pass of the root. The handler holds the root weakly, so a watcher keeps neither
    /// the root nor its index alive. It reads nothing of the tree.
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
                    let rescan = events.iter().any(|e| e.need_rescan()); // inotify overflow: no paths
                    // Also a batch of folder "modified" only (permissions given back) asks for a pass.
                    let touched = rescan
                        || events.iter().flat_map(|e| &e.paths).any(|p| !is_watch_ignored(&folder, p));
                    if !touched {
                        return;
                    }
                    let (changed, structural) = classify_batch(&folder, &events, &owner.replaced);
                    if let Some(n) = &notifier {
                        for rel in &changed {
                            n.updated(format!("mneme://{name}/{rel}"));
                        }
                        if structural || rescan {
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

        let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
            DEBOUNCE,
            None,
            handler,
            NoCache::new(),
            Config::default(),
        )?;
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
    // From all events, also those of ignored paths: what one path went through in this batch.
    let paths_of = |wanted: fn(&EventKind) -> bool| -> HashSet<&PathBuf> {
        events.iter().filter(|ev| wanted(&ev.kind)).flat_map(|ev| &ev.paths).collect()
    };
    let removed = paths_of(|k| matches!(k, EventKind::Remove(_)));
    let left = paths_of(|k| matches!(k, EventKind::Modify(ModifyKind::Name(RenameMode::From))));
    let arrived = paths_of(|k| matches!(k, EventKind::Modify(ModifyKind::Name(RenameMode::To))));
    let created = paths_of(|k| {
        matches!(k, EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To)))
    });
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
            if rel.is_empty() {
                continue; // the root itself
            }
            // Came and went inside this batch (another program's temporary file): nobody saw it.
            if created.contains(path) && left.contains(path) && std::fs::symlink_metadata(path).is_err() {
                replaced.forget(&rel);
                continue;
            }
            let arrival = match ev.kind {
                EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(RenameMode::To)) => true,
                EventKind::Modify(ModifyKind::Name(_)) => from_temp, // the paired form
                _ => false,
            };
            if arrival {
                // Taken in any case, so the mark is used up.
                let marked = replaced.take(&rel);
                structural |= !(is_file(path) && (marked || removed.contains(path) || left.contains(path)));
            } else {
                match ev.kind {
                    EventKind::Remove(_) if !is_file(path) => {
                        replaced.forget(&rel);
                        structural = true;
                    }
                    // Renamed away and another file put in its place: the names are as before.
                    EventKind::Modify(ModifyKind::Name(RenameMode::From)) => {
                        structural |= !(is_file(path) && arrived.contains(path));
                    }
                    EventKind::Modify(ModifyKind::Name(_)) => structural = true,
                    // A folder "modified" says only that something in it changed; that has its
                    // own event.
                    EventKind::Modify(_) if path.is_dir() => continue,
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
