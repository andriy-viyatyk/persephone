//! The walks over a root (the `ignore` crate): the index walk and the file tools' walk. An entry
//! that cannot be read costs only itself and is returned as [`Unreadable`].
//!
//! The index walk applies the include allowlist and the ignore rules:
//!
//! A file is a document iff it matches include AND not ignore (D18). The two filters are
//! applied in the correct precedence — **ignore wins**:
//! - **Ignore** prunes during the walk: the root's native `.gitignore`/`.ignore`, plus the
//!   built-in defaults and per-root `ignore` patterns added as `!`-globs in an Override.
//! - **Include** is a *post-filter* on the surviving files, matched gitignore-style (so
//!   `*.md` matches at any depth). It is deliberately NOT an Override whitelist: in the
//!   `ignore` crate a whitelist override out-ranks `.gitignore`, which would wrongly
//!   resurrect a git-ignored `*.md`.
//!
//! The indexer consumes this walk, so the indexable set is defined here. The file tools
//! (`list`/`glob`/`grep`/`tree`) use [`walk_tree`], which has no filters.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::overrides::OverrideBuilder;
use ignore::WalkBuilder;

use crate::config::RootConfig;
use crate::error::{MnemeError, Result};

use super::replace::is_temp_name;

#[derive(Debug)]
pub struct WalkedFile {
    pub abs: PathBuf,
    /// Path relative to the root, forward-slash separated.
    pub rel: String,
}

/// An entry that a walk could not read.
#[derive(Debug)]
pub struct Unreadable {
    /// Path in the root, `/`-joined. `None`: the walker gave no path, so anything may be missing.
    pub rel: Option<String>,
    pub reason: String,
    /// `NotFound`: it went away during the walk.
    pub gone: bool,
}

/// Files and folders of one pass below a start. `rel` is the full path in the root.
#[derive(Debug)]
pub(crate) struct Found {
    pub files: Vec<WalkedFile>,
    pub dirs: Vec<WalkedFile>,
    pub unreadable: Vec<Unreadable>,
}

/// The index set, the temporary files met on the way (never part of it) and what could not be read.
#[derive(Debug)]
pub(crate) struct IndexWalk {
    pub files: Vec<WalkedFile>,
    pub temps: Vec<PathBuf>,
    pub unreadable: Vec<Unreadable>,
}

/// True when the index row `rel` must stay although the walk did not return it.
pub fn keeps_row(unreadable: &[Unreadable], rel: &str) -> bool {
    unreadable.iter().any(|u| match &u.rel {
        None => true,
        Some(p) => rel.strip_prefix(p.as_str()).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')),
    })
}

/// Directory names pruned from every walk. Reused by the watcher's coarse event filter
/// (US-654) so the index's own `.mneme/` WAL/SHM writes never retrigger a reconcile.
pub const DEFAULT_IGNORES: &[&str] = &[".git", ".mneme", "node_modules", "target", "dist", "build"];

/// Validate include/ignore globs by building the same matchers [`walk_root`] uses, without
/// walking. Used by `root_config` to reject a bad pattern *before* persisting/applying it,
/// so a live filter update never leaves an unreconcilable config on disk.
pub fn validate_filters(folder: &Path, include: &[String], ignore: &[String]) -> Result<()> {
    let mut inc_builder = GitignoreBuilder::new(folder);
    for g in include {
        inc_builder.add_line(None, g)?;
    }
    inc_builder.build()?;

    let mut ob = OverrideBuilder::new(folder);
    for ig in DEFAULT_IGNORES {
        ob.add(&format!("!{ig}"))?;
    }
    for ig in ignore {
        ob.add(&format!("!{ig}"))?;
    }
    ob.build()?;
    Ok(())
}

/// Build the per-root include matcher (default `*.md`) used by [`walk_root`] / the indexer.
/// Gitignore-style, so a bare `*.md` matches at any depth.
pub fn include_matcher(root: &RootConfig) -> Result<Gitignore> {
    let includes = if root.include.is_empty() {
        vec!["*.md".to_string()]
    } else {
        root.include.clone()
    };
    let mut inc_builder = GitignoreBuilder::new(&root.folder);
    for g in &includes {
        inc_builder.add_line(None, g)?;
    }
    Ok(inc_builder.build()?)
}

/// True when `rel` (forward-slash path within the root) is part of the **index set** — i.e. the
/// indexer would chunk/embed it. Used to keep `write`/`edit` from indexing a file the
/// next reconcile (which uses [`walk_root`]) would just drop.
pub fn is_indexable(root: &RootConfig, rel: &str) -> Result<bool> {
    Ok(include_matcher(root)?
        .matched(Path::new(rel), false)
        .is_ignore())
}

/// The index set of the root, without what could not be read (see [`walk_index`]).
pub fn walk_root(root: &RootConfig) -> Result<Vec<WalkedFile>> {
    Ok(walk_index(root)?.files)
}

fn is_temp(entry: &ignore::DirEntry) -> bool {
    entry.file_name().to_str().is_some_and(is_temp_name)
}

/// Walk the index set. A missing or unreadable root folder is an error.
pub(crate) fn walk_index(root: &RootConfig) -> Result<IndexWalk> {
    // Include allowlist as a gitignore-style matcher (post-filter, applied after pruning).
    let include = include_matcher(root)?;

    // Ignore rules added as `!`-globs (Override "ignore"). These prune the walk; the
    // native .gitignore/.ignore are honored by WalkBuilder directly.
    let mut ob = OverrideBuilder::new(&root.folder);
    for ig in DEFAULT_IGNORES {
        ob.add(&format!("!{ig}"))?;
    }
    for ig in &root.ignore {
        ob.add(&format!("!{ig}"))?;
    }
    let overrides = ob.build()?;

    let mut builder = WalkBuilder::new(&root.folder);
    builder
        .overrides(overrides)
        .hidden(false) // dotfiles handled explicitly via ignore globs, not auto-hidden
        .parents(false) // self-contained: never consult parent-dir gitignores
        .git_global(false)
        .git_ignore(true)
        .git_exclude(true)
        .require_git(false) // honor .gitignore even outside a git repo
        .ignore(true);
    let temps = Arc::new(Mutex::new(Vec::new()));
    let met = Arc::clone(&temps);
    builder.filter_entry(move |e| {
        let temp = is_temp(e);
        if temp {
            met.lock().unwrap_or_else(PoisonError::into_inner).push(e.path().to_path_buf());
        }
        !temp
    });

    let mut out = Vec::new();
    let mut unreadable = Vec::new();
    for result in builder.build() {
        let entry = match result {
            Ok(entry) => entry,
            Err(e) => {
                unreadable.extend(missed(e, &root.folder, "")?);
                continue;
            }
        };
        if !entry.file_type().map_or(false, |ft| ft.is_file()) {
            continue;
        }
        let rel = entry
            .path()
            .strip_prefix(&root.folder)
            .unwrap_or_else(|_| entry.path());
        // Include allowlist post-filter: keep only files matching an include glob.
        if include.matched(rel, false).is_ignore() {
            out.push(WalkedFile {
                abs: entry.path().to_path_buf(),
                rel: rel.to_string_lossy().replace('\\', "/"),
            });
        }
    }
    let temps = std::mem::take(&mut *temps.lock().unwrap_or_else(PoisonError::into_inner));
    log_unreadable(&root.folder, &unreadable);
    Ok(IndexWalk { files: out, temps, unreadable })
}

/// What a walk error means: `Err` when the start itself cannot be read; `None` when no entry of
/// the walk is missing.
fn missed(err: ignore::Error, start: &Path, rel: &str) -> Result<Option<Unreadable>> {
    let Some(io) = err.io_error() else {
        // A bad rule or glob: the entries are all there.
        tracing::debug!("walk: {err}");
        return Ok(None);
    };
    let gone = io.kind() == ErrorKind::NotFound;
    let reason = err.to_string();
    let Some(path) = error_path(&err) else {
        return Ok(Some(Unreadable { rel: None, reason, gone }));
    };
    if path == start {
        return Err(MnemeError::Walk(err));
    }
    let Ok(below) = path.strip_prefix(start) else {
        // A parent's ignore file.
        tracing::debug!("walk: {err}");
        return Ok(None);
    };
    Ok(Some(Unreadable { rel: Some(join_rel(rel, below)), reason, gone }))
}

/// The entry that a walk error is about, when the walker says so.
fn error_path(err: &ignore::Error) -> Option<&Path> {
    match err {
        ignore::Error::WithPath { path, .. } => Some(path),
        ignore::Error::WithDepth { err, .. } | ignore::Error::WithLineNumber { err, .. } => error_path(err),
        ignore::Error::Loop { child, .. } => Some(child),
        ignore::Error::Partial(errors) if errors.len() == 1 => error_path(&errors[0]),
        _ => None,
    }
}

/// The path in the root of `below`, a path under the folder at `rel`.
fn join_rel(rel: &str, below: &Path) -> String {
    let below = below.to_string_lossy().replace('\\', "/");
    match (rel.is_empty(), below.is_empty()) {
        (true, _) => below,
        (_, true) => rel.to_string(),
        _ => format!("{rel}/{below}"),
    }
}

/// Once per walk; what only went away during it is not worth a warning.
fn log_unreadable(start: &Path, unreadable: &[Unreadable]) {
    let failed: Vec<&str> = unreadable.iter().filter(|u| !u.gone).map(|u| u.reason.as_str()).collect();
    if !failed.is_empty() {
        let first = failed.iter().take(3).copied().collect::<Vec<_>>().join("; ");
        tracing::warn!(start = %start.display(), count = failed.len(), "entries cannot be read: {first}");
    }
}

/// The file tools' walk from `start`, which is at `rel` in its root: EVERY file and folder,
/// independent of the index filters, so the root is browsable like a real filesystem. The only
/// pruned paths are `.mneme/` (Mneme's own derived index) and temporary files. `start` must come
/// from `resolve`: a link at the start is followed. A file start is returned as the one file.
pub(crate) fn walk_tree(start: &Path, rel: &str, max_depth: Option<usize>) -> Result<Found> {
    let mut builder = WalkBuilder::new(start);
    builder
        .standard_filters(false) // no .gitignore/.ignore/hidden/parents/global
        .hidden(false)
        .parents(false)
        .git_global(false)
        .git_ignore(false)
        .git_exclude(false)
        .ignore(false)
        .follow_links(false) // never escape the root via a symlinked dir
        .max_depth(max_depth)
        // Prune the index dir (never descend) and hide temporary files.
        .filter_entry(|e| e.file_name() != ".mneme" && !is_temp(e));

    let mut found = Found { files: Vec::new(), dirs: Vec::new(), unreadable: Vec::new() };
    for result in builder.build() {
        let entry = match result {
            Ok(entry) => entry,
            Err(e) => {
                found.unreadable.extend(missed(e, start, rel)?);
                continue;
            }
        };
        let Some(kind) = entry.file_type() else {
            continue;
        };
        let walked = WalkedFile {
            abs: entry.path().to_path_buf(),
            rel: join_rel(rel, entry.path().strip_prefix(start).unwrap_or_else(|_| entry.path())),
        };
        if kind.is_file() {
            found.files.push(walked);
        } else if kind.is_dir() && !walked.rel.is_empty() {
            found.dirs.push(walked); // the root itself is not a child node
        }
    }
    log_unreadable(start, &found.unreadable);
    Ok(found)
}
