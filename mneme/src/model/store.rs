//! The configured model on disk: which files, the download limits and the remembered hash checks.
//!
//! A hash check reads hundreds of megabytes, so its result is remembered by the file's size and
//! time of change. Only in memory: a record on disk would be a way to fake a check.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::SystemTime;

use crate::config::ModelConfig;
use crate::error::Result;

use super::download::{self, part_path, DownloadLimits, Live};
use super::{
    model_dir, target_entry, ModelDownloadStatus, ModelEntry, ModelFile, ModelFileStatus,
    ModelStatus,
};

/// What tells that a file is still the one that was looked at.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stamp {
    len: u64,
    modified: Option<SystemTime>,
}

fn stamp(path: &Path) -> std::io::Result<Stamp> {
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() {
        return Err(std::io::Error::other("not a file"));
    }
    Ok(Stamp { len: meta.len(), modified: meta.modified().ok() })
}

/// Why the model's files cannot be loaded.
#[derive(Debug, thiserror::Error)]
pub enum VerifyError {
    #[error("{0} does not match the pinned SHA-256; run model_update")]
    Mismatch(String),
    #[error("cannot read {0}: {1}")]
    Unreadable(String, std::io::Error),
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct ModelStore {
    entry: ModelEntry,
    dir: PathBuf,
    limits: DownloadLimits,
    /// Result of the last hash check of a file, and what the file was then.
    checks: Mutex<HashMap<PathBuf, (Stamp, bool)>>,
    /// Held across a hash, so that a second caller waits for the record. Reading one never takes it.
    hashing: Mutex<()>,
    live: Mutex<Live>,
}

impl ModelStore {
    pub fn new(entry: ModelEntry, dir: PathBuf, limits: DownloadLimits) -> Arc<Self> {
        Arc::new(Self {
            entry,
            dir,
            limits,
            checks: Mutex::default(),
            hashing: Mutex::new(()),
            live: Mutex::default(),
        })
    }

    /// The store of the configured model, from the bundled manifest.
    pub fn for_config(cfg: &ModelConfig) -> Result<Arc<Self>> {
        let entry = target_entry(cfg)?;
        let dir = model_dir(cfg, &entry)?;
        Ok(Self::new(entry, dir, DownloadLimits::default()))
    }

    pub fn entry(&self) -> &ModelEntry {
        &self.entry
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Of all files; `None` while one is missing.
    pub(crate) fn stamps(&self) -> Option<Vec<Stamp>> {
        self.entry.files.iter().map(|f| stamp(&self.dir.join(&f.filename)).ok()).collect()
    }

    /// Hash every file that has no record for its present size and time.
    pub fn verify(&self) -> std::result::Result<(), VerifyError> {
        let mut first = Ok(());
        for file in &self.entry.files {
            let problem = match self.check(file) {
                Ok(true) => continue,
                Ok(false) => VerifyError::Mismatch(file.filename.clone()),
                Err(e) => VerifyError::Unreadable(file.filename.clone(), e),
            };
            first = first.and(Err(problem));
        }
        first
    }

    fn record(&self, path: &Path, now: &Stamp) -> Option<bool> {
        let mut checks = lock(&self.checks);
        match checks.get(path) {
            Some((then, good)) if then == now => Some(*good),
            Some(_) => {
                checks.remove(path);
                None
            }
            None => None,
        }
    }

    fn check(&self, file: &ModelFile) -> std::io::Result<bool> {
        let path = self.dir.join(&file.filename);
        if let Some(good) = self.record(&path, &stamp(&path)?) {
            return Ok(good);
        }
        let _one = lock(&self.hashing);
        let before = stamp(&path)?;
        if let Some(good) = self.record(&path, &before) {
            return Ok(good);
        }
        let good = download::hash_file(&path)? == file.sha256;
        // A file that changed under the hash is checked again the next time.
        if stamp(&path)? == before {
            lock(&self.checks).insert(path, (before, good));
        }
        Ok(good)
    }

    /// From file metadata and the records; reads no content.
    pub fn status(&self) -> ModelStatus {
        let files: Vec<ModelFileStatus> = self
            .entry
            .files
            .iter()
            .map(|file| {
                let path = self.dir.join(&file.filename);
                let now = stamp(&path).ok();
                let present = now.is_some();
                ModelFileStatus {
                    filename: file.filename.clone(),
                    present,
                    verified: now.as_ref().is_some_and(|s| self.record(&path, s) != Some(false)),
                    bytes: now.map_or(0, |s| s.len),
                }
            })
            .collect();
        ModelStatus {
            name: self.entry.name.clone(),
            precision: self.entry.precision.clone(),
            version: self.entry.version.clone(),
            dir: self.dir.display().to_string(),
            complete: files.iter().all(|f| f.verified),
            files,
            download: None,
            engine: None,
            engine_error: None,
        }
    }

    /// Download the files that are missing or wrong; with `force` all of them.
    pub fn provision(&self, force: bool) -> Result<ModelStatus> {
        std::fs::create_dir_all(&self.dir)?;
        let result = self.entry.files.iter().try_for_each(|file| self.provision_file(file, force));
        *download::lock(&self.live) = Live::default();
        result?;
        Ok(self.status())
    }

    fn provision_file(&self, file: &ModelFile, force: bool) -> Result<()> {
        let dest = self.dir.join(&file.filename);
        if force {
            match std::fs::remove_file(part_path(&dest)) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        } else {
            {
                let mut live = download::lock(&self.live);
                live.current = Some(file.filename.clone());
                live.verifying = true;
            }
            let good = matches!(self.check(file), Ok(true));
            download::lock(&self.live).verifying = false;
            if good {
                tracing::debug!(file = %file.filename, "already present and verified — skip");
                return Ok(());
            }
        }
        tracing::info!(file = %file.filename, force, "downloading model file");
        download::fetch(&file.url, &dest, &file.sha256, file.bytes, &self.limits, &self.live)?;
        // The downloader checked the hash of what it moved there.
        if let Ok(now) = stamp(&dest) {
            lock(&self.checks).insert(dest, (now, true));
        }
        Ok(())
    }

    /// Progress from the files on disk and what a running download declared. `error` is why the
    /// last download failed, shown while a file is still missing or wrong.
    pub(crate) fn download_status(
        &self,
        in_flight: bool,
        error: Option<String>,
    ) -> ModelDownloadStatus {
        let error = error.filter(|_| !self.status().complete);
        let live = download::lock(&self.live);
        let (mut bytes_done, mut bytes_total, mut all_there) = (0, 0, true);
        for file in &self.entry.files {
            let dest = self.dir.join(&file.filename);
            let whole = stamp(&dest).ok().map(|s| s.len);
            let part = std::fs::metadata(part_path(&dest)).ok().map(|m| m.len());
            let declared = live.declared.get(&file.filename).copied();
            all_there &= whole.is_some();
            let current = live.current.as_deref() == Some(file.filename.as_str());
            let (done, total) = match (whole, part) {
                // Being downloaded again beside an old file.
                (old, Some(part)) if current => (part, declared.or(old).unwrap_or(file.bytes)),
                (Some(len), _) => (len, len),
                (None, part) => (part.unwrap_or(0), declared.unwrap_or(file.bytes)),
            };
            bytes_done += done;
            bytes_total += total;
        }
        let phase = if error.is_some() {
            "error"
        } else if in_flight && live.verifying {
            "verifying"
        } else if in_flight {
            "downloading"
        } else if all_there {
            "done"
        } else {
            "idle"
        };
        ModelDownloadStatus { phase: phase.to_string(), bytes_done, bytes_total, error }
    }
}
