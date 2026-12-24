//! Document Store — the filesystem abstraction over one or more wiki roots.
//!
//! Source of truth for everything downstream. Reads/writes markdown, applies
//! string-replace edits, matches by name pattern (`glob`) and by literal/regex content
//! (`grep` — a streaming scan, distinct from the future semantic Search Engine), resolves
//! `{root}/{path}` addresses (never outside a root, see [`resolve`]), and serves binary
//! attachment bytes. It is the only code that changes documents: one change per root at a time
//! (the root's edit lock), each complete or not made (see [`replace`]). Indexing is the caller's,
//! after the lock is released. The file tools (`list`/`glob`/`grep`/`read`) present the **whole root** like
//! a real filesystem — every file except `.mneme/`. Their walks start at the asked scope, which
//! only [`resolve`] can name, and leave out what cannot be read. The narrower include-allowlist +
//! ignore-rules walk ([`walk::walk_root`]) defines the **index set** the indexer/search operate
//! over; `include`/`ignore` are indexing-only and do not affect file visibility here.

pub mod address;
pub mod grep;
pub mod replace;
pub mod resolve;
pub mod text;

mod edit;
mod glob;
pub mod walk;

// The indexer drives `walk_root` (the index set). `is_indexable` lets the write path skip
// indexing non-index files.
pub use walk::{is_indexable, walk_root, WalkedFile, DEFAULT_IGNORES};

use std::collections::BTreeSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, MutexGuard, PoisonError};
use std::time::Duration;

use crate::config::{ModelConfig, RootConfig};
use crate::embed::EmbedWorker;
use crate::error::{MnemeError, Result};
use crate::roots::{Root, Roots, RootsMode, RootsOptions, Timing};

use address::{DocAddress, ScopeAddress};
use grep::{GrepOptions, GrepResult, OutputMode};
use resolve::{resolve, Leaf, Resolved};
use text::{decode_text, Decoded};

/// A file younger than this may still have an unreported creation, so replacing it is not
/// announced to the watcher.
const NOTICE_SETTLE: Duration = Duration::from_secs(2);

/// The most addresses that a question names as skipped.
pub const MAX_SKIPPED: usize = 20;

/// What a question found, and the addresses that it could not read.
#[derive(Debug)]
pub struct Matches<T> {
    pub found: T,
    pub skipped: Vec<String>,
}

/// The files and folders of a scope, as `{root}/{path}` addresses.
#[derive(Debug)]
pub struct Listing {
    pub files: Vec<String>,
    pub dirs: Vec<String>,
    /// The scope as the disk spells it, when it is there and is more than a list of all roots.
    pub scope: Option<String>,
}

#[derive(Default)]
struct Scan {
    /// Sorted by address.
    files: Vec<(String, PathBuf)>,
    dirs: Vec<String>,
    skipped: Vec<String>,
    scope: Option<String>,
    /// The scope is one file: what fails on it is the question's own failure.
    file_scope: bool,
}

impl Scan {
    /// Add what a walk of `root` met; `scope` stands for what has no path.
    fn add(&mut self, root: &str, scope: &str, found: walk::Found) {
        let address = |rel: &str| format!("{root}/{rel}");
        self.files.extend(found.files.into_iter().map(|f| (address(&f.rel), f.abs)));
        self.dirs.extend(found.dirs.iter().map(|d| address(&d.rel)));
        self.skipped.extend(found.unreadable.into_iter().filter(|u| !u.gone).map(|u| match u.rel {
            Some(rel) => address(&rel),
            None => scope.to_string(),
        }));
    }
}

/// A file or folder as it is after a change: what to index.
pub struct Changed {
    pub root: Arc<Root>,
    /// The index key: the path inside the root, as the disk spells it.
    pub rel: String,
    pub abs: PathBuf,
}

/// What a delete was aimed at.
pub struct Deleted {
    pub root: Arc<Root>,
    pub rel: String,
    pub was_dir: bool,
}

impl Root {
    /// Held over every change of the root's files. It protects no data in memory, so one
    /// poisoned by a panic is simply taken.
    fn lock_edits(&self) -> MutexGuard<'_, ()> {
        self.edits.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub struct DocumentStore {
    roots: Arc<Roots>,
}

impl DocumentStore {
    pub fn new(roots: Arc<Roots>) -> Self {
        Self { roots }
    }

    /// A store over folders only: no index is opened and no config file is written.
    pub fn from_roots(roots: Vec<RootConfig>) -> Result<Self> {
        Ok(Self::new(Roots::open(RootsOptions {
            config_path: None,
            roots,
            model: ModelConfig::default(),
            mode: RootsMode::Folders,
            timing: Timing::default(),
            embed: EmbedWorker::start_with(None),
            notifier: None,
        })))
    }

    pub fn roots(&self) -> &Arc<Roots> {
        &self.roots
    }

    /// The root of a scope and the path in it: as the disk spells it when it is there, so
    /// any spelling that the file tools accept finds it, else as given. Only for the path filter
    /// of index queries, which cannot leave the root: it never starts a walk.
    pub fn scope(&self, address: &ScopeAddress) -> Result<(Arc<Root>, String)> {
        let root = self.roots.get(&address.root)?;
        let found = root
            .folder()
            .and_then(|folder| resolve(&folder, &address.rel, Leaf::Follow))
            .ok()
            .filter(|r| r.meta.is_some());
        let rel = found.map_or_else(|| address.rel.clone(), |r| r.rel);
        Ok((root, rel))
    }

    /// The content of a file and where it is. Reads take no lock: a replace is atomic.
    pub fn read_file(&self, address: &DocAddress) -> Result<(Resolved, Vec<u8>)> {
        let folder = self.roots.get(&address.root)?.folder()?;
        let file = resolve(&folder, &address.rel, Leaf::Follow)?;
        let bytes = std::fs::read(&file.abs)?;
        Ok((file, bytes))
    }

    /// Read a document as UTF-8 (lossy). `offset` (1-based line) / `limit` mirror Read.
    pub fn read(&self, address: &DocAddress, offset: Option<usize>, limit: Option<usize>) -> Result<String> {
        Ok(pick_lines(&String::from_utf8_lossy(&self.read_bytes(address)?), offset, limit))
    }

    /// Raw bytes, also of files outside the include-allowlist.
    pub fn read_bytes(&self, address: &DocAddress) -> Result<Vec<u8>> {
        Ok(self.read_file(address)?.1)
    }

    /// Make `bytes` the whole content of the file, creating it and its folders when missing.
    pub fn write(&self, address: &DocAddress, bytes: &[u8]) -> Result<Changed> {
        let root = self.roots.get(&address.root)?;
        let folder = root.folder()?;
        let file = {
            let _edits = root.lock_edits();
            let file = resolve(&folder, &address.rel, Leaf::Follow)?;
            replace_document(&root, &file, bytes)?;
            file
        };
        Ok(Changed { root, rel: file.rel, abs: file.abs })
    }

    /// Exact string replacement (≈ Edit). Errors if `old` is absent, or — unless
    /// `replace_all` — non-unique, or the file is not UTF-8 text.
    pub fn edit(&self, address: &DocAddress, old: &str, new: &str, replace_all: bool) -> Result<Changed> {
        let root = self.roots.get(&address.root)?;
        let folder = root.folder()?;
        let file = {
            let _edits = root.lock_edits();
            let file = resolve(&folder, &address.rel, Leaf::Follow)?;
            let bytes = std::fs::read(&file.abs)?;
            let content = match decode_text(&bytes) {
                Decoded::Utf8(content) => content,
                Decoded::OtherEncoding => {
                    return Err(MnemeError::NotText(
                        address.to_string(),
                        "it is not UTF-8 text (another encoding); Mneme does not rewrite it",
                    ))
                }
                Decoded::Binary => {
                    return Err(MnemeError::NotText(
                        address.to_string(),
                        "it is a binary file or UTF-16 text",
                    ))
                }
            };
            let updated = edit::apply_edit(content, old, new, replace_all)?;
            replace_document(&root, &file, updated.as_bytes())?;
            file
        };
        Ok(Changed { root, rel: file.rel, abs: file.abs })
    }

    /// Create an (empty) directory, parents included (≈ `mkdir -p`).
    pub fn mkdir(&self, address: &DocAddress) -> Result<()> {
        let root = self.roots.get(&address.root)?;
        let folder = root.folder()?;
        let _edits = root.lock_edits();
        let dir = resolve(&folder, &address.rel, Leaf::Follow)?;
        std::fs::create_dir_all(&dir.abs)?;
        Ok(())
    }

    /// Delete a file, a link (never its target), or a folder and all its contents. The inner
    /// result is returned beside what was aimed at, so the index can follow a delete that
    /// failed in the middle.
    pub fn delete(&self, address: &DocAddress) -> Result<(Deleted, Result<()>)> {
        let root = self.roots.get(&address.root)?;
        let folder = root.folder()?;
        let (rel, was_dir, result) = {
            let _edits = root.lock_edits();
            let found = resolve(&folder, &address.rel, Leaf::Keep)?;
            let meta = entry_meta(&found, address)?;
            let was_dir = meta.is_dir();
            let result: Result<()> = if meta.file_type().is_symlink() {
                // A link to a folder is removed as a folder on Windows.
                std::fs::remove_file(&found.abs)
                    .or_else(|_| std::fs::remove_dir(&found.abs))
                    .map_err(MnemeError::from)
            } else if was_dir {
                std::fs::remove_dir_all(&found.abs).map_err(|e| {
                    if found.abs.exists() {
                        MnemeError::Internal(format!(
                            "could not delete all of '{address}': {e}. A part of its content may already be deleted."
                        ))
                    } else {
                        e.into()
                    }
                })
            } else {
                std::fs::remove_file(&found.abs).map_err(MnemeError::from)
            };
            (found.rel, was_dir, result)
        };
        Ok((Deleted { root, rel, was_dir }, result))
    }

    /// Move or rename a file, folder or link. An existing destination is refused; a change of
    /// letter case only is a rename. Returns the source and the destination.
    pub fn rename(&self, from: &DocAddress, to: &DocAddress) -> Result<(Changed, Changed)> {
        let from_root = self.roots.get(&from.root)?;
        let to_root = self.roots.get(&to.root)?;
        let (from_folder, to_folder) = (from_root.folder()?, to_root.folder()?);
        let (source, target) = {
            // Two roots are locked in the order of their names.
            let (first, second) = match from_root.name().cmp(to_root.name()) {
                std::cmp::Ordering::Less => (&from_root, Some(&to_root)),
                std::cmp::Ordering::Equal => (&from_root, None),
                std::cmp::Ordering::Greater => (&to_root, Some(&from_root)),
            };
            let _first = first.lock_edits();
            let _second = second.map(|root| root.lock_edits());

            let source = resolve(&from_folder, &from.rel, Leaf::Keep)?;
            entry_meta(&source, from)?;
            let mut target = resolve(&to_folder, &to.rel, Leaf::Keep)?;
            match case_only(&source, &target, to) {
                Some(renamed) => target = renamed,
                None if target.meta.is_some() => {
                    return Err(MnemeError::Internal(format!("destination already exists: {to}")))
                }
                None if target.abs.starts_with(&source.abs) => {
                    return Err(MnemeError::Internal(format!("cannot move '{from}' into itself")))
                }
                None => {}
            }
            move_entry(&source.abs, &target.abs)?;
            (source, target)
        };
        Ok((
            Changed { root: from_root, rel: source.rel, abs: source.abs },
            Changed { root: to_root, rel: target.rel, abs: target.abs },
        ))
    }

    /// List files and folders (**also empty ones**) of a `{root}` or `{root}/sub` scope (omitted
    /// = all roots), at most `depth` levels below the scope. Feeds `tree`.
    pub fn listing(&self, path: Option<&str>, depth: Option<usize>) -> Result<Listing> {
        let scan = self.scan(path, depth)?;
        Ok(Listing { files: scan.files.into_iter().map(|(a, _)| a).collect(), dirs: scan.dirs, scope: scan.scope })
    }

    /// List files as `{root}/{path}` addresses; `path` scopes to a `{root}` or `{root}/sub`
    /// (omitted = all roots).
    pub fn list(&self, path: Option<&str>) -> Result<Vec<String>> {
        Ok(self.listing(path, None)?.files)
    }

    /// Find documents by path/name pattern (≈ Glob). The pattern is matched against the
    /// full `{root}/{path}` address; `path` pre-scopes to a root/sub-prefix. What was skipped
    /// is not filtered by the pattern: a skipped folder may hold matches.
    pub fn glob(&self, pattern: &str, path: Option<&str>) -> Result<Matches<Vec<String>>> {
        let matcher = glob::compile_glob(pattern)?;
        let scan = self.scan(path, None)?;
        let found = scan.files.into_iter().map(|(a, _)| a).filter(|a| matcher.is_match(a.as_str())).collect();
        Ok(Matches { found, skipped: named(scan.skipped) })
    }

    /// Literal/regex content scan over the indexable set (≈ Grep). Streaming scan, not
    /// FTS5. `tags`/`dateRange` filters are reserved for US-653 (need frontmatter/index).
    pub fn grep(&self, pattern: &str, path: Option<&str>, opts: &GrepOptions) -> Result<Matches<GrepResult>> {
        let re = grep::compile(pattern, opts.ignore_case)?;
        let Scan { files, mut skipped, file_scope, .. } = self.scan(path, None)?;
        let mut failed: Option<(usize, String)> = None;
        // The text of one file; `None` when there is nothing to search in it.
        let mut text_of = |addr: &str, abs: &Path| -> Result<Option<String>> {
            match searchable_text(abs) {
                Ok(text) => Ok(text),
                // Deleted since the walk.
                Err(MnemeError::Io(e)) if e.kind() == ErrorKind::NotFound => Ok(None),
                Err(e) if file_scope => Err(e),
                Err(e) => {
                    failed.get_or_insert_with(|| (0, format!("{addr}: {e}"))).0 += 1;
                    skipped.push(addr.to_string());
                    Ok(None)
                }
            }
        };
        let found = match opts.output_mode {
            OutputMode::FilesWithMatches => {
                let mut out = Vec::new();
                for (addr, abs) in files {
                    if let Some(text) = text_of(&addr, &abs)? {
                        if grep::has_match(&text, &re) {
                            out.push(addr);
                        }
                    }
                }
                GrepResult::Files(out)
            }
            OutputMode::Count => {
                let mut out = Vec::new();
                for (addr, abs) in files {
                    if let Some(text) = text_of(&addr, &abs)? {
                        let c = grep::count_matches(&text, &re);
                        if c > 0 {
                            out.push((addr, c));
                        }
                    }
                }
                GrepResult::Counts(out)
            }
            OutputMode::Content => {
                let mut out = Vec::new();
                for (addr, abs) in files {
                    if let Some(text) = text_of(&addr, &abs)? {
                        let lines = grep::scan_content(&text, &re, opts.context);
                        if !lines.is_empty() {
                            out.push((addr, lines));
                        }
                    }
                }
                GrepResult::Content(out)
            }
        };
        if let Some((count, first)) = failed {
            tracing::warn!(count, "grep: files cannot be read, first: {first}");
        }
        Ok(Matches { found, skipped: named(skipped) })
    }

    /// The metadata of a file or folder, links followed; `None` when nothing is there.
    pub fn stat(&self, address: &ScopeAddress) -> Result<Option<std::fs::Metadata>> {
        let folder = self.roots.get(&address.root)?.folder()?;
        Ok(locate(&folder, &address.rel)?.and_then(|found| found.meta))
    }

    /// Walk a scope. A named root that cannot serve files is an error; without a scope such
    /// roots are left out, and one that fails is named as skipped.
    fn scan(&self, path: Option<&str>, depth: Option<usize>) -> Result<Scan> {
        let mut scan = Scan::default();
        if let Some(path) = path {
            let address = ScopeAddress::parse(path)?;
            let root = self.roots.get(&address.root)?;
            let folder = root.folder()?;
            let Some(start) = locate(&folder, &address.rel)? else {
                return Ok(scan);
            };
            let scope = ScopeAddress { root: root.name().to_string(), rel: start.rel.clone() }.to_string();
            if let Some(found) = walk_from(&start, depth)? {
                scan.file_scope = start.meta.as_ref().is_some_and(|m| m.is_file());
                scan.add(root.name(), &scope, found);
                scan.scope = Some(scope);
            }
        } else {
            for root in self.roots.all() {
                let Ok(folder) = root.folder() else {
                    continue;
                };
                let found = locate(&folder, "").and_then(|start| match start {
                    Some(start) => walk_from(&start, depth),
                    None => Ok(None),
                });
                match found {
                    Ok(Some(found)) => scan.add(root.name(), root.name(), found),
                    Ok(None) => {}
                    // A folder that just disappeared is left out.
                    Err(_) if !folder.is_dir() => {}
                    Err(e) => {
                        tracing::warn!(root = %root.name(), "cannot be read: {e}");
                        scan.skipped.push(root.name().to_string());
                    }
                }
            }
        }
        scan.files.sort_by(|a, b| a.0.cmp(&b.0));
        scan.dirs.sort();
        Ok(scan)
    }
}

/// What is at `rel`, links followed. `None`: nothing is there. The only source of a walk start.
fn locate(folder: &Path, rel: &str) -> Result<Option<Resolved>> {
    match resolve(folder, rel, Leaf::Follow) {
        Ok(found) => Ok(found.meta.is_some().then_some(found)),
        Err(MnemeError::Io(e))
            if !rel.is_empty() && matches!(e.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) =>
        {
            std::fs::metadata(folder)?; // a missing root folder is an error, not "nothing there"
            Ok(None)
        }
        // Escape, `.mneme`, broken link, no permission, I/O.
        Err(e) => Err(e),
    }
}

/// Walk from a located start. `None`: it was deleted since it was located.
fn walk_from(start: &Resolved, depth: Option<usize>) -> Result<Option<walk::Found>> {
    match walk::walk_tree(&start.abs, &start.rel, depth) {
        Ok(found) => Ok(Some(found)),
        Err(MnemeError::Walk(e))
            if !start.rel.is_empty() && e.io_error().is_some_and(|io| io.kind() == ErrorKind::NotFound) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// The addresses of a `skipped` answer: sorted, each once, at most [`MAX_SKIPPED`].
fn named(skipped: Vec<String>) -> Vec<String> {
    skipped.into_iter().collect::<BTreeSet<_>>().into_iter().take(MAX_SKIPPED).collect()
}

/// Write a document through the one writer and tell the watcher that it is a replacement.
fn replace_document(root: &Root, file: &Resolved, bytes: &[u8]) -> Result<()> {
    let settled = file.meta.as_ref().is_some_and(|meta| {
        let age = meta.modified().ok().and_then(|t| t.elapsed().ok());
        meta.is_file() && age.is_some_and(|age| age > NOTICE_SETTLE)
    });
    // Before the rename: the watcher may see it at once.
    if settled {
        root.replaced.mark(&file.rel);
    }
    let written = replace::replace_file(&file.abs, bytes);
    if written.is_err() {
        root.replaced.forget(&file.rel);
    }
    written.map(|_| ())
}

/// The metadata of what a delete or rename acts on; never the root itself.
fn entry_meta<'a>(found: &'a Resolved, address: &DocAddress) -> Result<&'a std::fs::Metadata> {
    if found.rel.is_empty() {
        return Err(MnemeError::Internal(format!("'{address}' is the root itself")));
    }
    found
        .meta
        .as_ref()
        .ok_or_else(|| MnemeError::Internal(format!("not found: {address}")))
}

/// The destination of a rename that changes only the letter case of the source's own name.
fn case_only(source: &Resolved, target: &Resolved, to: &DocAddress) -> Option<Resolved> {
    // On Linux two spellings are two paths, so this never applies there.
    if target.abs != source.abs {
        return None;
    }
    let requested = to.rel.rsplit('/').next()?;
    let on_disk = source.abs.file_name()?.to_str()?;
    if requested == on_disk || requested.to_lowercase() != on_disk.to_lowercase() {
        return None;
    }
    let rel = match source.rel.rsplit_once('/') {
        Some((parent, _)) => format!("{parent}/{requested}"),
        None => requested.to_string(),
    };
    Some(Resolved { abs: source.abs.with_file_name(requested), rel, meta: target.meta.clone() })
}

/// Rename, creating the missing parents. When the rename fails, they are removed again.
fn move_entry(from: &Path, to: &Path) -> Result<()> {
    let parent = to.parent().unwrap_or(to);
    // Deepest first.
    let missing: Vec<&Path> = parent.ancestors().take_while(|p| !p.exists()).collect();
    let moved = std::fs::create_dir_all(parent).and_then(|()| replace::rename_retry(from, to));
    if moved.is_err() {
        for dir in missing {
            let _ = std::fs::remove_dir(dir);
        }
    }
    Ok(moved?)
}

/// The lines of `text` from the 1-based `offset`, at most `limit`; both omitted: all of it.
pub(crate) fn pick_lines(text: &str, offset: Option<usize>, limit: Option<usize>) -> String {
    if offset.is_none() && limit.is_none() {
        return text.to_string();
    }
    let start = offset.unwrap_or(1).saturating_sub(1);
    let lines = text.lines().skip(start);
    let picked: Vec<&str> = match limit {
        Some(n) => lines.take(n).collect(),
        None => lines.collect(),
    };
    picked.join("\n")
}

/// The text that `grep` searches: binary files are skipped, another encoding is read with
/// replacement characters (a search changes nothing).
fn searchable_text(p: &Path) -> Result<Option<String>> {
    let bytes = std::fs::read(p)?;
    Ok(match decode_text(&bytes) {
        Decoded::Binary => None,
        Decoded::Utf8(text) => Some(text.to_string()),
        Decoded::OtherEncoding => Some(String::from_utf8_lossy(&bytes).into_owned()),
    })
}
