//! Where an address really leads: the path on disk and its spelling there.
//!
//! The nearest existing part of the path is canonicalized, so links, short names and letter case
//! are settled before the path is compared with the root. The relative path in the spelling of the
//! disk is the key of the index; the caller's spelling is never used as one.

use std::ffi::OsString;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use crate::error::{MnemeError, Result};

/// What to do when the last segment is a link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Leaf {
    /// Read and write act on the target.
    Follow,
    /// Delete and rename act on the link itself.
    Keep,
}

#[derive(Debug)]
pub struct Resolved {
    pub abs: PathBuf,
    /// `/`-joined path inside the root, as the disk spells it.
    pub rel: String,
    /// `symlink_metadata` of `abs`; `None` when nothing is there.
    pub meta: Option<std::fs::Metadata>,
}

/// Resolve `rel` (checked by [`super::address`]) in the root at `folder`.
pub fn resolve(folder: &Path, rel: &str, leaf: Leaf) -> Result<Resolved> {
    let root = folder.canonicalize()?;
    let mut existing = root.clone();
    existing.extend(rel.split('/').filter(|s| !s.is_empty()));

    // Walk up to the deepest part that is there. A link counts, also a broken one.
    let mut missing: Vec<OsString> = Vec::new();
    let meta = loop {
        match std::fs::symlink_metadata(&existing) {
            Ok(meta) => break meta,
            Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => {
                let Some(name) = existing.file_name().map(OsString::from) else {
                    return Err(e.into());
                };
                missing.push(name);
                existing.pop();
            }
            Err(e) => return Err(e.into()),
        }
    };

    let is_link = meta.file_type().is_symlink();
    let mut abs = match (existing.parent(), existing.file_name()) {
        (Some(parent), Some(name)) if leaf == Leaf::Keep && is_link && missing.is_empty() => {
            let parent = parent.canonicalize()?;
            let name = disk_name(&parent, name)?;
            parent.join(name)
        }
        _ => existing.canonicalize().map_err(|e| {
            if is_link {
                MnemeError::Internal(format!("the link's target is missing: {rel}"))
            } else {
                e.into()
            }
        })?,
    };
    if !missing.is_empty() {
        if !abs.is_dir() {
            let reason = format!("a part of the path is not a folder: {rel}");
            return Err(std::io::Error::new(ErrorKind::NotADirectory, reason).into());
        }
        abs.extend(missing.iter().rev());
    }

    let inside = abs.strip_prefix(&root).map_err(|_| MnemeError::PathEscape)?;
    let mut segments = Vec::new();
    for component in inside.components() {
        let Component::Normal(name) = component else {
            return Err(MnemeError::PathEscape);
        };
        let name = name.to_string_lossy();
        if name.eq_ignore_ascii_case(".mneme") {
            return Err(MnemeError::InvalidAddress(rel.to_string(), ".mneme is reserved for the index"));
        }
        segments.push(name.into_owned());
    }
    let meta = std::fs::symlink_metadata(&abs).ok();
    Ok(Resolved { abs, rel: segments.join("/"), meta })
}

/// The name of an entry of `parent` as the disk spells it: exact first, then ignoring case.
fn disk_name(parent: &Path, name: &std::ffi::OsStr) -> Result<OsString> {
    let wanted = name.to_string_lossy().to_lowercase();
    let mut other_case = None;
    for entry in std::fs::read_dir(parent)? {
        let found = entry?.file_name();
        if found == name {
            return Ok(found);
        }
        if found.to_string_lossy().to_lowercase() == wanted {
            other_case = Some(found);
        }
    }
    Ok(other_case.unwrap_or_else(|| name.to_os_string()))
}
