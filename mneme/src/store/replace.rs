//! The one writer: a file is written beside its target and renamed over it, so it is either
//! complete or unchanged. Also the only place that knows how temporary files are named.

use std::collections::HashSet;
use std::fs::{File, Metadata, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::error::{MnemeError, Result};

pub const TEMP_PREFIX: &str = ".mneme-tmp-";
const TEMP_SUFFIX: &str = ".tmp";
/// A temporary file of this age was left by a process that ended while writing.
const TEMP_MAX_AGE: Duration = Duration::from_secs(60 * 60);
/// Waits between the tries of a rename that another program blocks for a moment.
const RETRY_MS: [u64; 6] = [10, 20, 40, 80, 160, 320];

pub fn is_temp_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    let (prefix, suffix) = (TEMP_PREFIX.len(), TEMP_SUFFIX.len());
    bytes.len() >= prefix + suffix
        && bytes[..prefix].eq_ignore_ascii_case(TEMP_PREFIX.as_bytes())
        && bytes[bytes.len() - suffix..].eq_ignore_ascii_case(TEMP_SUFFIX.as_bytes())
}

/// Short and without the target's name, so long names work, and unique across processes.
fn temp_name() -> String {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
    format!("{TEMP_PREFIX}{}-{nanos:x}-{sequence}{TEMP_SUFFIX}", std::process::id())
}

/// Removes the temporary file unless it was renamed away.
struct Temp(Option<PathBuf>);

impl Drop for Temp {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            if let Err(e) = std::fs::remove_file(&path) {
                tracing::warn!(file = %path.display(), "cannot remove a temporary file: {e}");
            }
        }
    }
}

/// Make `bytes` the content of the file at `path`, creating it and its folders when missing.
/// A link stays a link. Returns the old modification time when a file was replaced. On failure
/// the old file is untouched.
pub fn replace_file(path: &Path, bytes: &[u8]) -> Result<Option<SystemTime>> {
    let target = match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => path.canonicalize()?,
        _ => path.to_path_buf(),
    };
    let shown = target.file_name().unwrap_or(target.as_os_str()).to_string_lossy().into_owned();
    let old = match std::fs::metadata(&target) {
        Ok(meta) => Some(meta),
        Err(e) if e.kind() == ErrorKind::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    if let Some(meta) = &old {
        if meta.is_dir() {
            return Err(MnemeError::Internal(format!("'{shown}' is a folder")));
        }
        // Checked here because on Linux a rename replaces a read-only file.
        if meta.permissions().readonly() {
            return Err(MnemeError::Internal(format!("'{shown}' is read-only")));
        }
    }
    let parent = target.parent().unwrap_or(Path::new(""));
    std::fs::create_dir_all(parent)?;

    let temp_path = parent.join(temp_name());
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    if let Some(meta) = &old {
        keep_attributes(&mut options, meta);
    }
    let mut file = options.open(&temp_path)?;
    let mut temp = Temp(Some(temp_path.clone()));
    file.write_all(bytes)?;
    if let Some(meta) = &old {
        if let Err(e) = keep_details(&file, meta) {
            tracing::debug!(file = %target.display(), "cannot carry over the file details: {e}");
        }
    }
    file.sync_all()?;
    drop(file);

    rename_retry(&temp_path, &target).map_err(|e| {
        MnemeError::Internal(format!(
            "cannot replace '{shown}': another program has it open and does not allow replacing it ({e})"
        ))
    })?;
    temp.0 = None;
    if !cfg!(windows) {
        // Makes the new name durable.
        let _ = File::open(parent).and_then(|dir| dir.sync_all());
    }
    Ok(old.and_then(|meta| meta.modified().ok()))
}

/// `rename`, tried again while another program holds a file (Windows: access denied or a
/// sharing violation).
pub(crate) fn rename_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut waits = RETRY_MS.iter();
    loop {
        let Err(e) = std::fs::rename(from, to) else {
            return Ok(());
        };
        let held = e.kind() == ErrorKind::PermissionDenied
            || (cfg!(windows) && matches!(e.raw_os_error(), Some(32 | 33)));
        match waits.next() {
            Some(&wait) if held => std::thread::sleep(Duration::from_millis(wait)),
            _ => return Err(e),
        }
    }
}

#[cfg(windows)]
fn keep_attributes(options: &mut OpenOptions, old: &Metadata) {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    const HIDDEN: u32 = 0x2;
    const SYSTEM: u32 = 0x4;
    const NOT_CONTENT_INDEXED: u32 = 0x2000;
    options.attributes(old.file_attributes() & (HIDDEN | SYSTEM | NOT_CONTENT_INDEXED));
}

#[cfg(not(windows))]
fn keep_attributes(_options: &mut OpenOptions, _old: &Metadata) {}

/// The creation time on Windows.
#[cfg(windows)]
fn keep_details(file: &File, old: &Metadata) -> io::Result<()> {
    use std::os::windows::fs::FileTimesExt;
    file.set_times(std::fs::FileTimes::new().set_created(old.created()?))
}

/// The permissions elsewhere.
#[cfg(not(windows))]
fn keep_details(file: &File, old: &Metadata) -> io::Result<()> {
    file.set_permissions(old.permissions())
}

/// Delete temporary files that no writer can still own. Best effort.
pub fn remove_stale_temps(temps: &[PathBuf]) {
    for temp in temps {
        let stale = std::fs::symlink_metadata(temp)
            .ok()
            .filter(|meta| meta.is_file())
            .and_then(|meta| meta.modified().ok()?.elapsed().ok())
            .is_some_and(|age| age > TEMP_MAX_AGE);
        if stale {
            if let Err(e) = std::fs::remove_file(temp) {
                tracing::warn!(file = %temp.display(), "cannot remove an old temporary file: {e}");
            }
        }
    }
}

/// Documents that Mneme is replacing, so the watcher can tell the rename from a new file.
#[derive(Default)]
pub struct ReplacedPaths(Mutex<HashSet<String>>);

impl ReplacedPaths {
    fn set(&self) -> MutexGuard<'_, HashSet<String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn mark(&self, rel: &str) {
        self.set().insert(rel.to_string());
    }

    /// True when `rel` was marked; the mark is used up.
    pub fn take(&self, rel: &str) -> bool {
        self.set().remove(rel)
    }

    pub fn forget(&self, rel: &str) {
        self.set().remove(rel);
    }
}
