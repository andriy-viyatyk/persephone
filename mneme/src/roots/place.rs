//! Where a root is: its name rules, the key for the overlap test and the folder itself.

use std::path::{Path, PathBuf};

use notify_debouncer_full::file_id::{get_file_id, FileId};

use crate::error::{MnemeError, Result};

/// The trimmed name, or why it cannot name a root.
pub(super) fn normalize_name(name: &str) -> Result<String> {
    let n = name.trim();
    if n.is_empty() {
        return Err(MnemeError::InvalidRootName(name.to_string(), "empty"));
    }
    if n.contains(['/', '\\']) || n.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(MnemeError::InvalidRootName(
            name.to_string(),
            "must not contain '/', '\\', or whitespace",
        ));
    }
    Ok(n.to_string())
}

/// Comparable form of a folder path: no verbatim prefix, and no letter case on Windows.
pub(super) fn place_key(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    let plain = match text.strip_prefix(r"\\?\UNC\") {
        Some(share) => format!(r"\\{share}"),
        None => text.strip_prefix(r"\\?\").unwrap_or(&text).to_string(),
    };
    if cfg!(windows) {
        PathBuf::from(plain.to_lowercase())
    } else {
        PathBuf::from(plain)
    }
}

/// True when one folder is the other or inside it.
pub(super) fn overlaps(a: &Path, b: &Path) -> bool {
    !a.as_os_str().is_empty() && !b.as_os_str().is_empty() && (a.starts_with(b) || b.starts_with(a))
}

/// Why `folder` cannot be a root folder now.
pub(super) fn check_folder(folder: &Path) -> std::result::Result<(), String> {
    match std::fs::metadata(folder) {
        Ok(md) if md.is_dir() => Ok(()),
        Ok(_) => Err(format!("{} is not a folder", folder.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(format!("folder does not exist: {}", folder.display()))
        }
        Err(e) => Err(format!("folder cannot be opened: {}: {e}", folder.display())),
    }
}

/// Identity of the folder behind a path, when the file system has one.
pub(super) fn folder_id(folder: &Path) -> Option<FileId> {
    get_file_id(folder).ok()
}
