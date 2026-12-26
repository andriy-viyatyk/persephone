//! The `stat` tool, folder notices and the rows a scan keeps.
//!
//! Hermetic: everything is under `CARGO_TARGET_TMPDIR`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use persephone_mneme::config::{Config, ModelConfig, RootConfig};
use persephone_mneme::mcp::params::StatParams;
use persephone_mneme::mcp::results::StatResult;
use persephone_mneme::mcp::subscriptions::covers;
use persephone_mneme::mcp::ServerState;
use persephone_mneme::store::walk::{keeps_row, Unreadable};

fn base_dir(name: &str) -> PathBuf {
    let base = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    base
}

/// A server over `base/wiki` (created) and a root `gone` whose folder is not there.
fn server(base: &Path) -> Arc<ServerState> {
    let cfg_path = base.join("mneme.toml");
    let mut toml = String::new();
    let mut roots = Vec::new();
    std::fs::create_dir_all(base.join("wiki")).unwrap();
    for name in ["wiki", "gone"] {
        let folder = base.join(name);
        toml.push_str(&format!("[[roots]]\nname = \"{name}\"\nfolder = '{}'\n", folder.display()));
        roots.push(RootConfig {
            name: name.to_string(),
            folder,
            include: vec!["*.md".to_string()],
            ignore: Vec::new(),
        });
    }
    std::fs::write(&cfg_path, toml).unwrap();
    let cfg = Config {
        roots,
        model: ModelConfig { path: Some(base.join("models")), ..Default::default() },
        ..Default::default()
    };
    ServerState::new(cfg, cfg_path).unwrap()
}

async fn stat(state: &Arc<ServerState>, path: &str) -> Result<StatResult, String> {
    state.stat(StatParams { path: path.to_string() }).await.map_err(|e| e.to_string())
}

#[tokio::test]
async fn stat_reports_files_folders_and_missing_paths() {
    let base = base_dir("stat_reports");
    let state = server(&base);
    std::fs::create_dir_all(base.join("wiki/Sub")).unwrap();
    std::fs::write(base.join("wiki/Sub/a.md"), "12345").unwrap();

    let file = stat(&state, "wiki/Sub/a.md").await.unwrap();
    assert!(file.exists && !file.is_dir && file.size == Some(5) && file.mtime.is_some());
    for folder in ["wiki/Sub", "wiki"] {
        let found = stat(&state, folder).await.unwrap();
        assert!(found.exists && found.is_dir && found.size.is_none() && found.mtime.is_some(), "{folder}");
    }
    for missing in ["wiki/nope", "wiki/nope/a.md", "wiki/Sub/a.md/x"] {
        let found = stat(&state, missing).await.unwrap();
        assert!(!found.exists && !found.is_dir && found.size.is_none() && found.mtime.is_none(), "{missing}");
    }
    if cfg!(windows) {
        assert_eq!(stat(&state, "wiki/sub/A.MD").await.unwrap().size, Some(5));
    }
    assert!(stat(&state, "nosuchroot/a.md").await.is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn stat_keeps_all_digits_of_mtime() {
    let base = base_dir("stat_mtime");
    let state = server(&base);
    let path = base.join("wiki/a.md");
    std::fs::write(&path, "a").unwrap();
    let time = UNIX_EPOCH + Duration::new(1_780_000_000, 123_456_700);
    std::fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();

    let mtime = stat(&state, "wiki/a.md").await.unwrap().mtime.unwrap();
    assert!(mtime.ends_with(".123456700Z"), "{mtime}");
}

#[cfg(windows)]
#[tokio::test]
async fn stat_refuses_what_leaves_the_root() {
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

    let base = base_dir("stat_leaves");
    let state = server(&base);
    std::fs::create_dir_all(base.join("outside")).unwrap();
    junction(&base.join("wiki").join("out"), &base.join("outside"));
    junction(&base.join("wiki").join("broken"), &base.join("nowhere"));

    for path in ["wiki/out", "wiki/broken", "wiki/.mneme", "gone", "gone/a.md"] {
        assert!(stat(&state, path).await.is_err(), "{path}");
    }
}

#[test]
fn folder_notice_covers_documents_below() {
    let doc = "mneme://wiki/a/b.md";
    assert!(covers(doc, doc));
    assert!(covers("mneme://wiki/a", doc));
    assert!(!covers("mneme://wiki/a", "mneme://wiki/ab.md"));
    assert!(!covers(doc, "mneme://wiki/a"));
}

#[test]
fn keeps_row_below_unreadable_paths() {
    let unreadable = |rel: Option<&str>| {
        vec![Unreadable { rel: rel.map(str::to_string), reason: "denied".to_string(), gone: false }]
    };
    let locked = unreadable(Some("a/locked"));
    assert!(keeps_row(&locked, "a/locked"));
    assert!(keeps_row(&locked, "a/locked/x.md"));
    assert!(!keeps_row(&locked, "a/locked2.md"));
    assert!(!keeps_row(&locked, "a/x.md"));
    assert!(keeps_row(&unreadable(None), "anything.md"));
    assert!(!keeps_row(&[], "a.md"));
}
