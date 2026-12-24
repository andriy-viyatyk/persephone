//! Walks of the file tools: they start at their scope, skip what cannot be read and never leave
//! the root.
//!
//! Hermetic: everything is under `CARGO_TARGET_TMPDIR`. A folder without read permission is made
//! with `icacls`, which is restored when the guard drops.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use persephone_mneme::config::{Config, ModelConfig, RootConfig};
use persephone_mneme::mcp::params::*;
use persephone_mneme::mcp::ServerState;
use serde_json::{json, Value};

fn base_dir(name: &str) -> PathBuf {
    let base = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    // A folder left denied by a killed run could not be deleted.
    for left in ["wiki/locked"] {
        if base.join(left).exists() {
            allow(&base.join(left));
        }
    }
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    base
}

fn write_file(dir: &Path, rel: &str, content: &str) {
    let p = dir.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, content).unwrap();
}

fn user() -> String {
    std::env::var("USERNAME").unwrap()
}

fn icacls(folder: &Path, args: &[&str]) {
    let status = std::process::Command::new("icacls")
        .arg(folder)
        .args(args)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "icacls failed for {}", folder.display());
}

fn allow(folder: &Path) {
    icacls(folder, &["/remove:d", &user()]);
}

/// A folder that cannot be listed, as long as this lives.
struct Denied(PathBuf);

impl Denied {
    fn new(folder: PathBuf) -> Self {
        icacls(&folder, &["/deny", &format!("{}:(RD)", user())]);
        let denied = Self(folder);
        assert!(std::fs::read_dir(&denied.0).is_err(), "the folder is still readable");
        denied
    }
}

impl Drop for Denied {
    fn drop(&mut self) {
        allow(&self.0);
    }
}

/// A Windows junction; its target is inside the test's own folder.
fn junction(link: &Path, target: &Path) {
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "mklink failed for {}", link.display());
}

/// A server over the named folders of `base`, which are created.
fn server(base: &Path, roots: &[&str]) -> Arc<ServerState> {
    let cfg_path = base.join("mneme.toml");
    let mut toml = String::new();
    let mut configs = Vec::new();
    for name in roots {
        let folder = base.join(name);
        std::fs::create_dir_all(&folder).unwrap();
        toml.push_str(&format!("[[roots]]\nname = \"{name}\"\nfolder = '{}'\n", folder.display()));
        configs.push(RootConfig {
            name: name.to_string(),
            folder,
            include: vec!["*.md".to_string()],
            ignore: Vec::new(),
        });
    }
    std::fs::write(&cfg_path, toml).unwrap();
    let cfg = Config {
        roots: configs,
        // An empty model folder: text search only.
        model: ModelConfig { path: Some(base.join("models")), ..Default::default() },
        ..Default::default()
    };
    ServerState::new(cfg, cfg_path).unwrap()
}

async fn tree(state: &Arc<ServerState>, path: Option<&str>, depth: Option<usize>) -> Result<Vec<(String, bool, usize)>, String> {
    let result = state.tree(TreeParams { path: path.map(str::to_string), depth }).await;
    let tree = result.map_err(|e| e.to_string())?;
    Ok(tree.entries.into_iter().map(|e| (e.uri, e.is_dir, e.depth)).collect())
}

async fn glob(state: &Arc<ServerState>, pattern: &str, path: Option<&str>) -> Result<Value, String> {
    let params = GlobParams { pattern: pattern.to_string(), path: path.map(str::to_string) };
    let result = state.glob(params).await.map_err(|e| e.to_string())?;
    Ok(serde_json::to_value(result).unwrap())
}

async fn grep(state: &Arc<ServerState>, pattern: &str, path: Option<&str>) -> Result<Value, String> {
    let params = GrepParams {
        pattern: pattern.to_string(),
        path: path.map(str::to_string),
        ignore_case: false,
        line_numbers: None,
        context: 0,
        output_mode: GrepOutputMode::FilesWithMatches,
        tags: Vec::new(),
        date_range: None,
    };
    state.grep(params).await.map_err(|e| e.to_string())
}

async fn found_text(state: &Arc<ServerState>, query: &str) -> usize {
    let params = SearchParams {
        query: query.to_string(),
        mode: SearchMode::Text,
        subtree: None,
        tags: Vec::new(),
        exclude_tags: Vec::new(),
        date_range: None,
        top_k: None,
        ext: None,
    };
    state.search(params).await.unwrap().results.len()
}

fn entry(uri: &str, is_dir: bool, depth: usize) -> (String, bool, usize) {
    (format!("mneme://{uri}"), is_dir, depth)
}

/// `wiki` with `a.md`, `open/b.md` and `locked/c.md`, all holding "needle".
fn locked_fixture(name: &str) -> (Arc<ServerState>, PathBuf) {
    let base = base_dir(name);
    for rel in ["a.md", "open/b.md", "locked/c.md"] {
        write_file(&base.join("wiki"), rel, "# Doc\nneedle\n");
    }
    (server(&base, &["wiki"]), base.join("wiki"))
}

#[tokio::test]
async fn unreadable_folder_is_skipped_and_named() {
    if !cfg!(windows) {
        return;
    }
    let (state, wiki) = locked_fixture("walks_skipped");
    let _denied = Denied::new(wiki.join("locked"));

    let entries = tree(&state, None, None).await.unwrap();
    assert!(entries.contains(&entry("wiki/locked", true, 1)));
    assert!(entries.contains(&entry("wiki/open/b.md", false, 2)));
    assert!(!entries.iter().any(|e| e.0.ends_with("c.md")));

    let found = glob(&state, "**/*.md", None).await.unwrap();
    assert_eq!(found["matches"], json!(["wiki/a.md", "wiki/open/b.md"]));
    assert_eq!(found["skipped"], json!(["wiki/locked"]));

    let found = grep(&state, "needle", None).await.unwrap();
    assert_eq!(found["files"], json!(["wiki/a.md", "wiki/open/b.md"]));
    assert_eq!(found["skipped"], json!(["wiki/locked"]));
}

#[tokio::test]
async fn scoped_walk_does_not_read_other_folders() {
    if !cfg!(windows) {
        return;
    }
    let (state, wiki) = locked_fixture("walks_scoped");
    let _denied = Denied::new(wiki.join("locked"));

    let entries = tree(&state, Some("wiki/open"), None).await.unwrap();
    assert_eq!(
        entries,
        vec![entry("wiki", true, 0), entry("wiki/open", true, 1), entry("wiki/open/b.md", false, 2)]
    );
    let found = glob(&state, "**/*.md", Some("wiki/open")).await.unwrap();
    assert_eq!(found["matches"], json!(["wiki/open/b.md"]));
    assert_eq!(found["skipped"], Value::Null);
    let found = grep(&state, "needle", Some("wiki/open")).await.unwrap();
    assert_eq!(found["files"], json!(["wiki/open/b.md"]));
    assert_eq!(found["skipped"], Value::Null);
}

#[tokio::test]
async fn unreadable_scope_is_an_error() {
    if !cfg!(windows) {
        return;
    }
    let (state, wiki) = locked_fixture("walks_scope_error");
    let _denied = Denied::new(wiki.join("locked"));

    assert!(tree(&state, Some("wiki/locked"), Some(1)).await.is_err());
    assert!(glob(&state, "**/*.md", Some("wiki/locked")).await.is_err());
    assert!(grep(&state, "needle", Some("wiki/locked")).await.is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn locked_file_is_skipped_by_grep() {
    use std::os::windows::fs::OpenOptionsExt;

    let base = base_dir("walks_locked_file");
    write_file(&base.join("wiki"), "f/busy.md", "needle");
    write_file(&base.join("wiki"), "f/free.md", "needle");
    let _held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(base.join("wiki/f/busy.md"))
        .unwrap();
    let state = server(&base, &["wiki"]);

    let found = grep(&state, "needle", Some("wiki/f")).await.unwrap();
    assert_eq!(found["files"], json!(["wiki/f/free.md"]));
    assert_eq!(found["skipped"], json!(["wiki/f/busy.md"]));
    assert!(grep(&state, "needle", Some("wiki/f/busy.md")).await.is_err());
}

#[tokio::test]
async fn unreadable_folder_keeps_index_rows() {
    if !cfg!(windows) {
        return;
    }
    let base = base_dir("walks_keep_rows");
    let state = server(&base, &["wiki"]);
    let wiki = base.join("wiki");
    state
        .write_doc(WriteParams {
            path: "wiki/locked/a.md".to_string(),
            content: "# A\nlockedterm".to_string(),
        })
        .await
        .unwrap();
    let _denied = Denied::new(wiki.join("locked"));
    write_file(&wiki, "other.md", "# Other\nchangedterm");

    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    let result = state
        .reindex(ReindexParams { path: Some("wiki".to_string()) }, Default::default(), tx)
        .await
        .unwrap();
    assert_eq!(result.roots[0].errors, 1);
    assert_eq!(found_text(&state, "lockedterm").await, 1);
    assert_eq!(found_text(&state, "changedterm").await, 1);
}

#[tokio::test]
async fn walk_scope_never_leaves_the_root() {
    if !cfg!(windows) {
        return;
    }
    let base = base_dir("walks_leave");
    let wiki = base.join("wiki");
    write_file(&wiki, "a.md", "needle");
    write_file(&wiki, "sub/s.md", "needle");
    write_file(&base.join("outside"), "secret.md", "needle");
    junction(&wiki.join("out"), &base.join("outside"));
    junction(&wiki.join("in"), &wiki.join("sub"));
    let state = server(&base, &["wiki"]);

    assert!(tree(&state, Some("wiki/out"), None).await.is_err());
    assert!(glob(&state, "**/*", Some("wiki/out")).await.is_err());
    assert!(grep(&state, "needle", Some("wiki/out")).await.is_err());

    for missing in ["wiki/nope", "wiki/a.md/x"] {
        assert!(tree(&state, Some(missing), None).await.unwrap().is_empty(), "{missing}");
        let found = glob(&state, "**/*", Some(missing)).await.unwrap();
        assert_eq!(found["matches"], json!([]), "{missing}");
        let found = grep(&state, "needle", Some(missing)).await.unwrap();
        assert_eq!(found["files"], json!([]), "{missing}");
    }

    let found = glob(&state, "**/*", Some("wiki/in")).await.unwrap();
    assert_eq!(found["matches"], json!(["wiki/sub/s.md"]));
}

#[tokio::test]
async fn tree_entries_are_unchanged() {
    let base = base_dir("walks_tree");
    let wiki = base.join("wiki");
    write_file(&wiki, "a.md", "a");
    write_file(&wiki, "b/c/d.md", "d");
    write_file(&wiki, "b/e.txt", "e");
    std::fs::create_dir_all(wiki.join("empty")).unwrap();
    write_file(&base.join("deep"), "x/y/z.md", "z");
    let state = server(&base, &["blank", "deep", "wiki"]);

    let root = entry("wiki", true, 0);
    let a = entry("wiki/a.md", false, 1);
    let b = entry("wiki/b", true, 1);
    let c = entry("wiki/b/c", true, 2);
    let d = entry("wiki/b/c/d.md", false, 3);
    let e = entry("wiki/b/e.txt", false, 2);
    let empty = entry("wiki/empty", true, 1);
    let deep = entry("deep", true, 0);
    let x = entry("deep/x", true, 1);
    let y = entry("deep/x/y", true, 2);
    let z = entry("deep/x/y/z.md", false, 3);

    let whole = vec![root.clone(), a.clone(), b.clone(), c.clone(), d.clone(), e.clone(), empty.clone()];
    let all: Vec<_> = [deep.clone(), x.clone(), y, z].into_iter().chain(whole.clone()).collect();
    assert_eq!(tree(&state, None, None).await.unwrap(), all);
    assert_eq!(tree(&state, Some("wiki"), None).await.unwrap(), whole);
    assert_eq!(tree(&state, None, Some(0)).await.unwrap(), vec![deep.clone(), root.clone()]);
    assert_eq!(
        tree(&state, None, Some(1)).await.unwrap(),
        vec![deep.clone(), x.clone(), root.clone(), a.clone(), b.clone(), empty.clone()]
    );
    assert_eq!(
        tree(&state, Some("wiki"), Some(2)).await.unwrap(),
        vec![root.clone(), a, b.clone(), c.clone(), e.clone(), empty]
    );
    assert_eq!(tree(&state, Some("deep"), Some(1)).await.unwrap(), vec![deep, x]);

    let scoped = vec![root.clone(), b.clone(), c.clone(), d.clone(), e.clone()];
    assert_eq!(tree(&state, Some("wiki/b"), None).await.unwrap(), scoped);
    assert_eq!(
        tree(&state, Some("wiki/b"), Some(1)).await.unwrap(),
        vec![root.clone(), b.clone(), c.clone(), e]
    );
    assert_eq!(tree(&state, Some("wiki/b"), Some(0)).await.unwrap(), vec![root.clone(), b.clone()]);
    let file = vec![root.clone(), b, c, d];
    for depth in [None, Some(0), Some(1)] {
        assert_eq!(tree(&state, Some("wiki/b/c/d.md"), depth).await.unwrap(), file, "{depth:?}");
    }

    assert!(tree(&state, Some("wiki/nope"), None).await.unwrap().is_empty());
    assert!(tree(&state, Some("blank"), None).await.unwrap().is_empty());
    assert_eq!(tree(&state, Some("wiki/empty"), None).await.unwrap(), vec![entry("wiki/empty", true, 1)]);
}

#[tokio::test]
async fn tree_shows_ancestors_of_empty_folders() {
    let base = base_dir("walks_tree_empty");
    std::fs::create_dir_all(base.join("wiki/a")).unwrap();
    let state = server(&base, &["wiki"]);
    assert_eq!(
        tree(&state, Some("wiki"), None).await.unwrap(),
        vec![entry("wiki", true, 0), entry("wiki/a", true, 1)]
    );
}
