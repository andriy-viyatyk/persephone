//! The root registry: the only owner of the root list, of each root's index and watcher, and of
//! `[[roots]]` in the config file.
//!
//! A root that cannot be served stays registered with a state and a reason, so the service
//! starts, serves the other roots and can remove it. Each root has a thread that opens it,
//! checks its folder and opens it again when it comes back.

mod config_file;
mod lifecycle;
mod place;
mod root;

pub use root::{Root, RootState, RootStateKind};

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock, TryLockError};
use std::time::{Duration, Instant};

use tokio_util::sync::CancellationToken;

use crate::config::{default_include, ModelConfig, RootConfig};
use crate::embed::{EmbedHandle, EmbedWorker};
use crate::error::{MnemeError, Result};
use crate::index::RootIndex;
use crate::indexer::{ReconcileStats, ReindexProgress};
use crate::mcp::subscriptions::WatchNotifier;
use crate::store::walk::validate_filters;

use config_file::ConfigFile;
use lifecycle::Begin;
use root::{lock, RootContext};

/// Start waits this long for all roots together.
pub const START_WAIT: Duration = Duration::from_secs(5);
/// Folder check of a ready or unavailable root.
pub const CHECK_INTERVAL: Duration = Duration::from_secs(5);
/// Next try to open a database that did not open.
pub const NO_INDEX_RETRY: Duration = Duration::from_secs(30);
/// First indexing pass after start: the service answers before it walks the files.
pub const STARTUP_PASS_DELAY: Duration = Duration::from_secs(5);
/// Longest wait for a cancelled pass.
pub const PASS_STOP_WAIT: Duration = Duration::from_secs(10);
/// First repeat of a pass with problems (no file event tells that a lock is gone); then the delay
/// doubles.
pub const PASS_RETRY: Duration = Duration::from_secs(30);
/// Longest delay between those repeats.
pub const PASS_RETRY_MAX: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Clone, Copy)]
pub struct Timing {
    pub start_wait: Duration,
    pub check: Duration,
    pub no_index_retry: Duration,
    pub startup_pass_delay: Duration,
    pub pass_stop_wait: Duration,
    pub pass_retry: Duration,
    pub pass_retry_max: Duration,
}

impl Default for Timing {
    fn default() -> Self {
        Self {
            start_wait: START_WAIT,
            check: CHECK_INTERVAL,
            no_index_retry: NO_INDEX_RETRY,
            startup_pass_delay: STARTUP_PASS_DELAY,
            pass_stop_wait: PASS_STOP_WAIT,
            pass_retry: PASS_RETRY,
            pass_retry_max: PASS_RETRY_MAX,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RootsMode {
    /// Threads stay: watch, check, retry, first pass.
    Serve,
    /// Open each index once: no watcher, no checks, no pass.
    Index,
    /// Check folders only; never touches `.mneme`.
    Folders,
}

pub struct RootsOptions {
    /// `None`: nothing is written.
    pub config_path: Option<PathBuf>,
    pub roots: Vec<RootConfig>,
    pub model: ModelConfig,
    pub mode: RootsMode,
    pub timing: Timing,
    pub embed: (EmbedWorker, EmbedHandle),
    pub notifier: Option<WatchNotifier>,
}

pub struct Roots {
    /// Config order. Held only to clone, push or remove.
    list: RwLock<Vec<Arc<Root>>>,
    /// Serialises add / remove / set_filters and the config file.
    ops: Mutex<()>,
    /// One `add` at a time, held across its disk work.
    adds: Mutex<()>,
    config: Option<ConfigFile>,
    ctx: Arc<RootContext>,
}

impl Roots {
    /// Register the roots and open each on its own thread. Never fails because of a root.
    pub fn open(options: RootsOptions) -> Arc<Self> {
        let started = Instant::now();
        let (worker, embed) = options.embed;
        let ctx = Arc::new(RootContext {
            model: options.model,
            mode: options.mode,
            timing: options.timing,
            embed,
            _worker: worker,
            cancel: CancellationToken::new(),
            notifier: options.notifier,
        });

        let mut list: Vec<Arc<Root>> = Vec::new();
        let mut threads = Vec::new();
        for mut cfg in options.roots {
            cfg.name = cfg.name.trim().to_string();
            if list.iter().any(|r| r.name() == cfg.name) {
                tracing::warn!(root = %cfg.name, "repeated root name; only the first entry counts");
                continue;
            }
            let problem = place::normalize_name(&cfg.name).err();
            let state = match &problem {
                Some(e) => RootState::Unavailable(e.to_string()),
                None => RootState::Opening,
            };
            let (root, woken) = Root::new(cfg, state, Arc::clone(&ctx));
            match problem {
                Some(_) => root.report(),
                None => threads.push((Arc::clone(&root), woken)),
            }
            list.push(root);
        }

        let roots = Arc::new(Self {
            list: RwLock::new(list),
            ops: Mutex::new(()),
            adds: Mutex::new(()),
            config: options.config_path.map(ConfigFile::new),
            ctx,
        });

        let (decided, decisions) = crossbeam_channel::unbounded();
        let count = threads.len();
        for (root, woken) in threads {
            roots.spawn(root, woken, Begin::Start { decided: decided.clone(), started });
        }
        drop(decided);
        let deadline = started + roots.ctx.timing.start_wait;
        for _ in 0..count {
            let got = match roots.ctx.mode {
                RootsMode::Serve => decisions.recv_deadline(deadline).is_ok(),
                RootsMode::Index | RootsMode::Folders => decisions.recv().is_ok(),
            };
            if !got {
                break;
            }
        }
        roots
    }

    fn spawn(
        self: &Arc<Self>,
        root: Arc<Root>,
        woken: crossbeam_channel::Receiver<()>,
        begin: Begin,
    ) {
        let weak = Arc::downgrade(self);
        let thread_root = Arc::clone(&root);
        let spawned = std::thread::Builder::new()
            .name(format!("mneme-root-{}", root.name()))
            .spawn(move || lifecycle::run(weak, thread_root, woken, begin));
        if let Err(e) = spawned {
            let _ = root.swap_state(RootState::Unavailable(format!("cannot start its thread: {e}")));
        }
    }

    /// The roots in config order.
    pub fn all(&self) -> Vec<Arc<Root>> {
        self.list.read().unwrap_or_else(|p| p.into_inner()).clone()
    }

    pub fn get(&self, name: &str) -> Result<Arc<Root>> {
        self.all()
            .into_iter()
            .find(|r| r.name() == name)
            .ok_or_else(|| MnemeError::UnknownRoot(name.to_string()))
    }

    /// The name of an earlier root whose folder overlaps this one's, by cached keys.
    fn earlier_overlap(&self, root: &Root) -> Option<String> {
        let key = root.key();
        self.all()
            .iter()
            .take_while(|other| other.id != root.id)
            .filter(|other| place::normalize_name(other.name()).is_ok())
            .find(|other| place::overlaps(&key, &other.key()))
            .map(|other| other.name().to_string())
    }

    /// The name must be free and the folder outside every other root (memory only).
    fn check_free(&self, name: &str, key: &Path) -> Result<()> {
        for other in self.all() {
            if other.name() == name {
                return Err(MnemeError::DuplicateRoot(name.to_string()));
            }
            if place::normalize_name(other.name()).is_ok() && place::overlaps(key, &other.key()) {
                return Err(MnemeError::OverlappingRoot(other.name().to_string()));
            }
        }
        Ok(())
    }

    /// Register a new root in one step: if anything fails, nothing of it stays in memory, in the
    /// config file or on disk. The name defaults to the folder's name.
    pub fn add(self: &Arc<Self>, folder: PathBuf, name: Option<String>) -> Result<Arc<Root>> {
        let name = name.unwrap_or_else(|| {
            folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        });
        let cfg = RootConfig {
            name: place::normalize_name(&name)?,
            folder,
            include: default_include(),
            ignore: Vec::new(),
        };
        if !cfg.folder.is_dir() {
            return Err(MnemeError::FolderMissing(cfg.folder));
        }
        let canonical = cfg.folder.canonicalize()?;
        let key = place::place_key(&canonical);

        // Held to the end, so `undo` cannot delete what another add uses.
        let _adds = lock(&self.adds);
        self.check_free(&cfg.name, &key)?;
        let mneme = cfg.folder.join(".mneme");
        // Only "not found" means that it is ours to undo; an unreadable one is not missing.
        let had_mneme = !matches!(
            std::fs::symlink_metadata(&mneme),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound
        );
        let undo = || {
            if !had_mneme {
                if let Err(e) = remove_dir_all_retry(&mneme) {
                    tracing::warn!(dir = %mneme.display(), "cannot remove the index folder: {e}");
                }
            }
        };
        let id = place::folder_id(&cfg.folder);
        let index = match self.ctx.mode {
            RootsMode::Folders => None,
            _ => match RootIndex::open_or_create(&cfg.name, &cfg.folder, &self.ctx.model) {
                Ok(index) => Some(Arc::new(index)),
                Err(e) => {
                    undo();
                    return Err(e);
                }
            },
        };

        let ops = lock(&self.ops);
        let written = self.check_free(&cfg.name, &key).and_then(|()| match &self.config {
            Some(config) => config.add(&cfg),
            None => Ok(()),
        });
        if let Err(e) = written {
            drop(index);
            undo();
            return Err(e);
        }
        let state = match index {
            Some(index) => RootState::Ready { index, watcher: None },
            None => RootState::NoIndex("index not opened".to_string()),
        };
        let (root, woken) = Root::new(cfg, state, Arc::clone(&self.ctx));
        root.set_place(&canonical);
        lock(&root.identity).id = id;
        root.report();
        self.list.write().unwrap_or_else(|p| p.into_inner()).push(Arc::clone(&root));
        drop(ops);
        self.spawn(Arc::clone(&root), woken, Begin::Added);
        Ok(root)
    }

    /// Unregister a root in any state. Its `.mneme` folder is deleted when this root had it open
    /// or could have: an unavailable root's folder can belong to another root.
    pub fn remove(&self, name: &str) -> Result<()> {
        let ops = lock(&self.ops);
        let root = self.get(name)?;
        if let Some(config) = &self.config {
            config.remove(name)?;
        }
        self.list.write().unwrap_or_else(|p| p.into_inner()).retain(|r| r.id != root.id);
        let (kind, index, watcher) = lifecycle::retire(&root);
        drop(ops);
        root.job.stop(name, "root removed");
        // Outside `ops`: stopping waits for the watcher's thread.
        if let Some(watcher) = watcher {
            watcher.stop();
        }

        let limit = self.ctx.timing.pass_stop_wait;
        let stopped = root.job.wait_idle(limit);
        drop(index);
        if !matches!(kind, RootStateKind::Ready | RootStateKind::NoIndex) {
            return Ok(());
        }
        // A retry of a database that did not open must end first, or it creates the folder again.
        let idle = wait_unlocked(&root.opening, limit);
        let mneme = root.config_folder().join(".mneme");
        if !stopped || !idle {
            tracing::warn!(root = %name, dir = %mneme.display(), "root is busy; index folder kept");
        } else if let Err(e) = remove_dir_all_retry(&mneme) {
            tracing::warn!(
                root = %name,
                dir = %mneme.display(),
                "removed root but failed to delete index folder: {e}"
            );
        }
        Ok(())
    }

    /// Replace a root's filter lists (an omitted one is kept), save them and request a pass.
    pub fn set_filters(
        &self,
        name: &str,
        include: Option<Vec<String>>,
        ignore: Option<Vec<String>>,
    ) -> Result<RootConfig> {
        let ops = lock(&self.ops);
        let root = self.get(name)?;
        let mut cfg = root.config();
        cfg.include = include.unwrap_or(cfg.include);
        cfg.ignore = ignore.unwrap_or(cfg.ignore);
        // Before anything changes: never save a filter that no pass can use.
        validate_filters(&cfg.folder, &cfg.include, &cfg.ignore)?;
        if let Some(config) = &self.config {
            config.set_filters(name, &cfg.include, &cfg.ignore)?;
        }
        root.store_filters(cfg.include.clone(), cfg.ignore.clone());
        drop(ops);
        // After the filters are stored: no scan with the old ones survives.
        if root.state().0 == RootStateKind::Ready {
            root.job.restart(&root);
        }
        Ok(cfg)
    }

    /// Ask for an indexing pass and wait for it. A root that is not ready is opened first; when that fails
    /// the error says why.
    pub fn reindex(
        &self,
        name: &str,
        cancel: CancellationToken,
        on_progress: impl FnMut(&ReindexProgress),
    ) -> Result<ReconcileStats> {
        let root = self.get(name)?;
        if root.state().0 != RootStateKind::Ready {
            place::normalize_name(root.name())
                .map_err(|e| root.unavailable(&e.to_string()))?;
            {
                let _opening = match root.opening.try_lock() {
                    Ok(guard) => guard,
                    Err(TryLockError::Poisoned(p)) => p.into_inner(),
                    Err(TryLockError::WouldBlock) => return Err(root.unavailable("still opening")),
                };
                if root.state().0 != RootStateKind::Ready {
                    lifecycle::open_once(self, &root);
                }
            }
            root.index()?;
            // Its thread starts the watcher.
            let _ = root.wake.send(());
        }
        root.job.request_and_wait(&root, cancel, on_progress)
    }

    /// Ask every root that can run one for a pass.
    pub fn request_pass_all(&self) {
        for root in self.all() {
            if root.state().0 == RootStateKind::Ready {
                root.request_pass();
            }
        }
    }

    pub fn embed_handle(&self) -> EmbedHandle {
        self.ctx.embed.clone()
    }

    /// Run one folder check of one root now, as its thread does on its interval.
    pub fn check_now(&self, name: &str) -> Result<()> {
        let root = self.get(name)?;
        lifecycle::check(self, &root);
        Ok(())
    }

    /// Stop the watchers, the root threads and running passes. Threads are not joined: one that
    /// is blocked on a dead share ends when its call returns.
    pub fn shutdown(&self) {
        self.ctx.cancel.cancel();
        // Waiting callers first: stopping a watcher can block.
        for root in self.all() {
            root.job.stop(root.name(), "shutting down");
        }
        for root in self.all() {
            let (_, index, watcher) = lifecycle::retire(&root);
            if let Some(watcher) = watcher {
                watcher.stop();
            }
            drop(index);
        }
    }
}

impl Drop for Roots {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Wait until nobody holds `mutex`, at most `limit`.
fn wait_unlocked(mutex: &Mutex<()>, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if !matches!(mutex.try_lock(), Err(TryLockError::WouldBlock)) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// Delete a folder, retrying briefly: on Windows a SQLite handle that was just closed can keep
/// the file locked for a moment (`os error 32`).
fn remove_dir_all_retry(dir: &Path) -> std::io::Result<()> {
    let mut attempt = 0;
    loop {
        match std::fs::remove_dir_all(dir) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) if attempt < 10 && e.raw_os_error() == Some(32) => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(e),
        }
    }
}
