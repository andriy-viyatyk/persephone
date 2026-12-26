//! The life of a root: open it, check its folder, drop what a lost folder leaves behind, open it
//! again when it is back, and retire it. Every open and check runs under `Root::opening`, and no
//! lock of the registry is held during disk work.

use std::sync::{Arc, Weak};
use std::time::Instant;

use crate::index::RootIndex;
use crate::watcher::RootWatcher;

use super::place;
use super::root::{lock, Root, RootState, RootStateKind};
use super::{Roots, RootsMode};

/// How a root's thread begins.
pub(super) enum Begin {
    /// A root from the config: open it, report the decision, pass after the startup delay.
    Start { decided: crossbeam_channel::Sender<()>, started: Instant },
    /// A root that `add` has just opened.
    Added,
}

/// The thread of one root.
pub(super) fn run(
    roots: Weak<Roots>,
    root: Arc<Root>,
    woken: crossbeam_channel::Receiver<()>,
    begin: Begin,
) {
    let serve = root.ctx.mode == RootsMode::Serve;
    let delay_end = match begin {
        Begin::Start { decided, started } => {
            if let Some(roots) = roots.upgrade() {
                let _opening = lock(&root.opening);
                open_once(&roots, &root);
            }
            let _ = decided.send(());
            Some(started + root.ctx.timing.startup_pass_delay)
        }
        Begin::Added => None,
    };
    if !serve {
        return;
    }

    start_watcher(&root);
    if let Some(end) = delay_end {
        let _ = woken.recv_timeout(end.saturating_duration_since(Instant::now()));
    }
    if root.cancel.is_cancelled() {
        return;
    }
    root.request_pass();

    loop {
        let interval = match root.state().0 {
            RootStateKind::NoIndex => root.ctx.timing.no_index_retry,
            _ => root.ctx.timing.check,
        };
        let _ = woken.recv_timeout(interval);
        if root.cancel.is_cancelled() {
            return;
        }
        let Some(roots) = roots.upgrade() else { return };
        check(&roots, &root);
        let timing = root.ctx.timing;
        if root.job.retry_due(Instant::now(), timing.pass_retry, timing.pass_retry_max) {
            root.request_pass();
        }
    }
}

/// One attempt to open a root. The caller holds `root.opening`.
pub(super) fn open_once(roots: &Roots, root: &Arc<Root>) {
    if root.cancel.is_cancelled() {
        return;
    }
    let folder = root.config_folder();
    let unavailable = |reason: String| {
        let _ = root.swap_state(RootState::Unavailable(reason));
    };
    if let Err(reason) = place::check_folder(folder) {
        return unavailable(reason);
    }
    match folder.canonicalize() {
        Ok(canonical) => root.set_place(&canonical),
        Err(e) => {
            return unavailable(format!("folder cannot be opened: {}: {e}", folder.display()))
        }
    }
    if let Some(other) = roots.earlier_overlap(root) {
        return unavailable(overlap_reason(&other));
    }
    if root.ctx.mode == RootsMode::Folders {
        let _ = root.swap_state(RootState::NoIndex("index not opened".to_string()));
        return;
    }

    let id = place::folder_id(folder);
    match RootIndex::open_or_create(root.name(), folder, &root.ctx.model) {
        Ok(index) => {
            lock(&root.identity).id = id;
            let _ = root.swap_state(RootState::Ready { index: Arc::new(index), watcher: None });
        }
        Err(e) => match place::check_folder(folder) {
            Err(reason) => unavailable(reason),
            Ok(()) => {
                let _ = root.swap_state(RootState::NoIndex(e.to_string()));
            }
        },
    }
}

fn overlap_reason(other: &str) -> String {
    format!("folder overlaps root '{other}'")
}

/// Watch a `Ready` root that is not watched. True when a watcher was stored.
fn start_watcher(root: &Arc<Root>) -> bool {
    // Weak: a removal while the watcher starts must be able to close the database.
    let index = match &*root.state_lock() {
        RootState::Ready { index, watcher: None } => Arc::downgrade(index),
        _ => return false,
    };
    // No lock here: starting the watcher may wait for the disk.
    match RootWatcher::start(root, root.config_folder()) {
        Ok(started) => {
            let mut started = Some(started);
            if let RootState::Ready { index: current, watcher } = &mut *root.state_lock() {
                if !root.cancel.is_cancelled() && std::ptr::eq(index.as_ptr(), Arc::as_ptr(current)) && watcher.is_none() {
                    *watcher = started.take();
                }
            }
            match started {
                Some(unused) => {
                    unused.stop();
                    false
                }
                None => {
                    root.set_note(None);
                    true
                }
            }
        }
        Err(e) => {
            root.set_note(Some(format!("not watched: {e}")));
            false
        }
    }
}

/// One folder check of one root (the table of actions per state).
pub(super) fn check(roots: &Roots, root: &Arc<Root>) {
    if place::normalize_name(root.name()).is_err() {
        return;
    }
    let reopened = {
        let _opening = lock(&root.opening);
        if root.cancel.is_cancelled() {
            return;
        }
        match root.state().0 {
            RootStateKind::Ready => check_ready(roots, root),
            _ => {
                open_once(roots, root);
                true
            }
        }
    };
    if root.ctx.mode != RootsMode::Serve {
        return;
    }
    // A watcher that did not start before is tried again here.
    if start_watcher(root) || (reopened && root.state().0 == RootStateKind::Ready) {
        root.request_pass();
    }
}

/// True when the root was opened again.
fn check_ready(roots: &Roots, root: &Arc<Root>) -> bool {
    let folder = root.config_folder();
    let problem = match place::check_folder(folder) {
        Err(reason) => Some(reason),
        Ok(()) => roots.earlier_overlap(root).map(|other| overlap_reason(&other)),
    };
    if let Some(reason) = problem {
        lose(root, RootState::Unavailable(reason));
        return false;
    }
    let db_missing = root.index().is_ok_and(|index| !index.db_path().exists());
    if !folder_replaced(root) && !db_missing {
        return false;
    }
    tracing::info!(root = %root.name(), "folder or index was replaced; opening it again");
    lose(root, RootState::Opening);
    open_once(roots, root);
    if let Some(notifier) = &root.ctx.notifier {
        notifier.list_changed();
    }
    true
}

/// True when the path now leads to another folder than the one that is open.
fn folder_replaced(root: &Root) -> bool {
    let now = place::folder_id(root.config_folder());
    let mut identity = lock(&root.identity);
    if identity.unstable || now.is_none() || identity.id.is_none() {
        return false;
    }
    if identity.id == now {
        identity.reopened_for_id = false;
        return false;
    }
    if identity.reopened_for_id {
        // Some network shares give no stable id: stop using it for this root.
        identity.unstable = true;
        tracing::warn!(root = %root.name(), "folder id is not stable; only the folder is checked");
        return false;
    }
    identity.reopened_for_id = true;
    true
}

/// Drop what belongs to the folder that is gone. New calls get the new state at once.
fn lose(root: &Root, next: RootState) {
    let reason = match &next {
        RootState::Unavailable(reason) => reason.clone(),
        _ => "its folder was replaced".to_string(),
    };
    let Ok(old) = root.swap_state(next) else { return };
    if let RootState::Ready { index, watcher } = old {
        root.job.stop(root.name(), &reason);
        if let Some(watcher) = watcher {
            watcher.stop();
        }
        if !root.job.wait_idle(root.ctx.timing.pass_stop_wait) {
            tracing::warn!(root = %root.name(), "indexing pass did not stop");
        }
        drop(index);
    }
    root.set_note(None);
    lock(&root.identity).id = None;
}

/// End a root (remove, shutdown). Returns the state it had, its index and its watcher: the
/// caller stops the watcher (which can block on a dead share) and then drops the index.
pub(super) fn retire(root: &Root) -> (RootStateKind, Option<Arc<RootIndex>>, Option<RootWatcher>) {
    let kind = root.state().0;
    root.cancel.cancel();
    let _ = root.wake.send(());
    let old = std::mem::replace(
        &mut *root.state_lock(),
        RootState::Unavailable("root removed".to_string()),
    );
    match old {
        RootState::Ready { index, watcher } => (kind, Some(index), watcher),
        _ => (kind, None, None),
    }
}
