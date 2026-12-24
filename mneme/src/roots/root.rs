//! One registered root: its configuration, its state and the accessors the service uses.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};

use notify_debouncer_full::file_id::FileId;
use tokio_util::sync::CancellationToken;

use crate::config::{ModelConfig, RootConfig};
use crate::embed::{EmbedHandle, EmbedWorker};
use crate::error::{MnemeError, Result};
use crate::index::RootIndex;
use crate::indexer::{JobManager, ReindexProgress};
use crate::mcp::subscriptions::WatchNotifier;
use crate::store::replace::ReplacedPaths;
use crate::watcher::RootWatcher;

use super::place;
use super::{RootsMode, Timing};

/// What all roots share. Holds no root, so roots and their threads can hold it.
pub(crate) struct RootContext {
    pub(crate) model: ModelConfig,
    pub(crate) mode: RootsMode,
    pub(crate) timing: Timing,
    pub(crate) embed: EmbedHandle,
    /// Held so the worker thread lives as long as the handles.
    pub(crate) _worker: EmbedWorker,
    pub(crate) jobs: Arc<JobManager>,
    pub(crate) cancel: CancellationToken,
    pub(crate) notifier: Option<WatchNotifier>,
}

pub enum RootState {
    Opening,
    Ready { index: Arc<RootIndex>, watcher: Option<RootWatcher> },
    /// The folder is there but its database cannot be opened.
    NoIndex(String),
    /// Missing folder, invalid name or overlap: nothing is served.
    Unavailable(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RootStateKind {
    Ready,
    Opening,
    NoIndex,
    Unavailable,
}

impl RootStateKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Opening => "opening",
            Self::NoIndex => "noIndex",
            Self::Unavailable => "unavailable",
        }
    }
}

/// Identity of the folder that is open (see the folder check in `lifecycle`).
#[derive(Default)]
pub(crate) struct Identity {
    pub(crate) id: Option<FileId>,
    pub(crate) reopened_for_id: bool,
    pub(crate) unstable: bool,
}

pub struct Root {
    pub(crate) id: u64,
    name: String,
    folder: PathBuf,
    filters: RwLock<(Vec<String>, Vec<String>)>,
    /// Held only to read or swap, never during disk work.
    state: Mutex<RootState>,
    /// Problem of a `Ready` root.
    note: Mutex<Option<String>>,
    /// Overlap key of the canonical folder, from the last good check.
    place: RwLock<Option<PathBuf>>,
    pub(crate) identity: Mutex<Identity>,
    /// The state that was logged last.
    logged: Mutex<Option<(RootStateKind, Option<String>)>>,
    /// One open attempt or folder check at a time.
    pub(crate) opening: Mutex<()>,
    /// Serialises file changes inside the root.
    pub(crate) edits: Mutex<()>,
    /// Documents being replaced, for the watcher.
    pub(crate) replaced: ReplacedPaths,
    /// Cancelled by remove and shutdown.
    pub(crate) cancel: CancellationToken,
    /// Wakes the root's thread.
    pub(crate) wake: crossbeam_channel::Sender<()>,
    pub(crate) ctx: Arc<RootContext>,
}

/// Lock, also after a panic of another holder: the guarded values are swapped whole.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|p| p.into_inner())
}

impl Root {
    pub(crate) fn new(
        cfg: RootConfig,
        state: RootState,
        ctx: Arc<RootContext>,
    ) -> (Arc<Self>, crossbeam_channel::Receiver<()>) {
        static NEXT_ID: AtomicU64 = AtomicU64::new(1);
        let (wake, woken) = crossbeam_channel::unbounded();
        let root = Arc::new(Self {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            name: cfg.name,
            folder: cfg.folder,
            filters: RwLock::new((cfg.include, cfg.ignore)),
            state: Mutex::new(state),
            note: Mutex::new(None),
            place: RwLock::new(None),
            identity: Mutex::new(Identity::default()),
            logged: Mutex::new(None),
            opening: Mutex::new(()),
            edits: Mutex::new(()),
            replaced: ReplacedPaths::default(),
            cancel: ctx.cancel.child_token(),
            wake,
            ctx,
        });
        (root, woken)
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// The folder as the config spells it, whatever the state.
    pub(crate) fn config_folder(&self) -> &Path {
        &self.folder
    }

    /// Name, folder and current filters.
    pub fn config(&self) -> RootConfig {
        let (include, ignore) = self.filters.read().unwrap_or_else(|p| p.into_inner()).clone();
        RootConfig {
            name: self.name.clone(),
            folder: self.folder.clone(),
            include,
            ignore,
        }
    }

    pub(crate) fn store_filters(&self, include: Vec<String>, ignore: Vec<String>) {
        *self.filters.write().unwrap_or_else(|p| p.into_inner()) = (include, ignore);
    }

    /// The folder of a root whose files can be served.
    pub fn folder(&self) -> Result<PathBuf> {
        match &*lock(&self.state) {
            RootState::Ready { .. } | RootState::NoIndex(_) => Ok(self.folder.clone()),
            RootState::Opening => Err(self.unavailable("still opening")),
            RootState::Unavailable(reason) => Err(self.unavailable(reason)),
        }
    }

    pub fn index(&self) -> Result<Arc<RootIndex>> {
        match &*lock(&self.state) {
            RootState::Ready { index, .. } => Ok(Arc::clone(index)),
            RootState::NoIndex(reason) => Err(MnemeError::RootNoIndex {
                name: self.name.clone(),
                reason: reason.clone(),
            }),
            RootState::Opening => Err(self.unavailable("still opening")),
            RootState::Unavailable(reason) => Err(self.unavailable(reason)),
        }
    }

    pub(crate) fn unavailable(&self, reason: &str) -> MnemeError {
        MnemeError::RootUnavailable {
            name: self.name.clone(),
            reason: reason.to_string(),
        }
    }

    /// State and reason, from memory. A `Ready` root has a reason when something is wrong.
    pub fn state(&self) -> (RootStateKind, Option<String>) {
        match &*lock(&self.state) {
            RootState::Ready { .. } => (RootStateKind::Ready, lock(&self.note).clone()),
            RootState::Opening => (RootStateKind::Opening, None),
            RootState::NoIndex(reason) => (RootStateKind::NoIndex, Some(reason.clone())),
            RootState::Unavailable(reason) => (RootStateKind::Unavailable, Some(reason.clone())),
        }
    }

    pub(crate) fn state_lock(&self) -> MutexGuard<'_, RootState> {
        lock(&self.state)
    }

    /// Swap the state unless the root is removed. Returns the old one, which the caller drops
    /// outside the lock; a removed root gives the new one back.
    pub(crate) fn swap_state(&self, new: RootState) -> std::result::Result<RootState, RootState> {
        let old = {
            let mut state = lock(&self.state);
            if self.cancel.is_cancelled() {
                return Err(new);
            }
            std::mem::replace(&mut *state, new)
        };
        self.report();
        Ok(old)
    }

    pub(crate) fn set_note(&self, note: Option<String>) {
        *lock(&self.note) = note;
        self.report();
    }

    /// Log a state change once, and tell subscribers when the root stops or starts to be served.
    pub(crate) fn report(&self) {
        let now = self.state();
        if now.0 == RootStateKind::Opening {
            return;
        }
        let before = {
            let mut logged = lock(&self.logged);
            if logged.as_ref() == Some(&now) {
                return;
            }
            logged.replace(now.clone())
        };
        match (&now.0, &now.1) {
            (RootStateKind::Ready, None) => tracing::info!(root = %self.name, "root is ready"),
            (kind, reason) => tracing::warn!(
                root = %self.name,
                "root is {}: {}",
                kind.as_str(),
                reason.as_deref().unwrap_or("")
            ),
        }
        if let (Some(before), Some(notifier)) = (before, &self.ctx.notifier) {
            if (before.0 == RootStateKind::Unavailable) != (now.0 == RootStateKind::Unavailable) {
                notifier.list_changed();
            }
        }
    }

    pub(crate) fn set_place(&self, canonical: &Path) {
        *self.place.write().unwrap_or_else(|p| p.into_inner()) = Some(place::place_key(canonical));
    }

    /// Key for the overlap test, without reading the folder.
    pub(crate) fn key(&self) -> PathBuf {
        if let Some(key) = self.place.read().unwrap_or_else(|p| p.into_inner()).clone() {
            return key;
        }
        let absolute = std::path::absolute(&self.folder).unwrap_or_else(|_| self.folder.clone());
        place::place_key(&absolute)
    }

    pub fn progress(&self) -> Option<ReindexProgress> {
        self.ctx.jobs.progress_for(self.id)
    }

    /// Ask for an indexing pass on a thread of its own.
    pub fn request_pass(self: &Arc<Self>) {
        let root = Arc::clone(self);
        std::thread::spawn(move || root.reconcile());
    }

    /// One coalesced indexing pass on the calling thread.
    pub fn reconcile(&self) {
        self.ctx.jobs.reconcile_coalesced(self);
    }
}
