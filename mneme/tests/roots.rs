//! The root registry: states of roots that cannot be served, recovery, `add` / `remove` and the
//! config file.
//!
//! Every root folder is built under `CARGO_TARGET_TMPDIR`. Intervals come from [`Timing`] and
//! folder checks are run with `check_now`, so no test waits a production interval.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use persephone_mneme::config::{Config, ModelConfig, RootConfig};
use persephone_mneme::embed::{EmbedWorker, Embedder};
use persephone_mneme::error::Result;
use persephone_mneme::mcp::params::*;
use persephone_mneme::mcp::ServerState;
use persephone_mneme::roots::{Root, RootStateKind, Roots, RootsMode, RootsOptions, Timing};

fn tmp(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("roots_{name}"));
    remove_link(&dir.join("link"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn folder(base: &Path, name: &str, files: &[(&str, &str)]) -> PathBuf {
    let dir = base.join(name);
    std::fs::create_dir_all(&dir).unwrap();
    for (file, content) in files {
        std::fs::write(dir.join(file), content).unwrap();
    }
    dir
}

fn entry(name: &str, folder: &Path) -> RootConfig {
    RootConfig {
        name: name.to_string(),
        folder: folder.to_path_buf(),
        include: vec!["*.md".to_string()],
        ignore: Vec::new(),
    }
}

/// Short start delay; the threads never check by themselves during a test.
fn timing() -> Timing {
    Timing {
        check: Duration::from_secs(600),
        no_index_retry: Duration::from_secs(600),
        startup_pass_delay: Duration::ZERO,
        pass_retry: Duration::from_secs(600),
        pass_retry_max: Duration::from_secs(600),
        ..Timing::default()
    }
}

fn model(base: &Path) -> ModelConfig {
    // An empty model folder: no embedding, also where the real model is provisioned.
    ModelConfig { path: Some(base.join("models")), ..Default::default() }
}

fn server(base: &Path, roots: Vec<RootConfig>) -> Arc<ServerState> {
    let cfg = Config { roots, model: model(base), ..Default::default() };
    ServerState::with_timing(cfg, base.join("mneme.toml"), timing()).unwrap()
}

fn registry(config: Option<PathBuf>, roots: Vec<RootConfig>, timing: Timing) -> Arc<Roots> {
    Roots::open(RootsOptions {
        config_path: config,
        roots,
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing,
        embed: EmbedWorker::start_with(None),
        notifier: None,
    })
}

fn wait(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < Duration::from_secs(20), "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn paths(root: &Root) -> Vec<String> {
    root.index().map(|i| i.read(|db| db.all_doc_paths().unwrap())).unwrap_or_default()
}

fn search(query: &str, subtree: Option<&str>) -> SearchParams {
    SearchParams {
        query: query.to_string(),
        mode: SearchMode::Text,
        subtree: subtree.map(str::to_string),
        tags: Vec::new(),
        exclude_tags: Vec::new(),
        date_range: None,
        top_k: None,
        ext: None,
    }
}

fn read(path: &str) -> ReadParams {
    ReadParams { path: path.to_string(), offset: None, limit: None }
}

#[tokio::test]
async fn missing_folder_at_start_keeps_other_roots() {
    let base = tmp("missing");
    let good = folder(&base, "good", &[("a.md", "# A\nfindme")]);
    let gone = base.join("gone");
    let state = server(&base, vec![entry("good", &good), entry("gone", &gone)]);

    let listed = state.list_roots().await.unwrap().roots;
    assert_eq!(listed[1].state, "unavailable");
    assert!(listed[1].error.as_deref().unwrap().contains("does not exist"));
    assert_eq!(state.status().await.unwrap().roots[1].state, "unavailable");

    wait("the startup pass", || {
        !futures_block(state.search(search("findme", None))).results.is_empty()
    });
    let all = state.search(search("findme", None)).await.unwrap();
    assert!(all.note.unwrap().starts_with("not searched: gone ("));
    let named = state.search(search("findme", Some("gone"))).await.unwrap_err();
    assert!(named.to_string().contains("unavailable"), "{named}");
    assert!(state.read_doc(read("gone/a.md")).await.is_err());

    state.remove_root(RemoveRootParams { root: "gone".into() }).await.unwrap();
    assert_eq!(state.list_roots().await.unwrap().roots.len(), 1);
    assert!(!gone.exists(), "remove must not create or touch the missing folder");
}

/// Await a future from a synchronous poll closure inside a tokio test.
fn futures_block<T: Send>(future: impl std::future::Future<Output = Result<T>> + Send) -> T {
    std::thread::scope(|scope| {
        scope
            .spawn(|| {
                tokio::runtime::Builder::new_current_thread()
                    .build()
                    .unwrap()
                    .block_on(future)
                    .unwrap()
            })
            .join()
            .unwrap()
    })
}

#[tokio::test]
async fn garbage_database_does_not_stop_the_start() {
    let base = tmp("garbage");
    let bad = folder(&base, "bad", &[("a.md", "# A\nrebuilt")]);
    let db = bad.join(".mneme/gte-multilingual-base-int8");
    std::fs::create_dir_all(&db).unwrap();
    std::fs::write(db.join("index-v2.db"), [b'x'; 4096]).unwrap();

    let state = server(&base, vec![entry("bad", &bad)]);
    assert_eq!(state.list_roots().await.unwrap().roots[0].state, "ready");
    wait("the rebuilt index", || state.status_blocking_doc_count() == 1);
}

trait DocCount {
    fn status_blocking_doc_count(&self) -> usize;
}

impl DocCount for Arc<ServerState> {
    fn status_blocking_doc_count(&self) -> usize {
        futures_block(self.status()).roots[0].doc_count
    }
}

#[tokio::test]
async fn locked_database_is_not_moved_and_gets_ready_when_free() {
    let base = tmp("locked");
    let dir = folder(&base, "wiki", &[("a.md", "# A\nbody")]);
    drop(persephone_mneme::index::IndexDb::open_or_create("wiki", &dir, &ModelConfig::default()).unwrap());
    let db = dir.join(".mneme/gte-multilingual-base-int8");

    let holder = rusqlite::Connection::open(db.join("index-v2.db")).unwrap();
    holder
        .execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;")
        .unwrap();

    // The open waits out SQLite's busy timeout; let the start wait for its decision.
    let cfg = Config { roots: vec![entry("wiki", &dir)], model: model(&base), ..Default::default() };
    let patient = Timing { start_wait: Duration::from_secs(30), ..timing() };
    let state = ServerState::with_timing(cfg, base.join("mneme.toml"), patient).unwrap();

    let row = &state.status().await.unwrap().roots[0];
    assert_eq!(row.state, "noIndex", "{:?}", row.error);
    state.read_doc(read("wiki/a.md")).await.unwrap();
    let err = state.search(search("body", Some("wiki"))).await.unwrap_err();
    assert!(err.to_string().contains("has no index"), "{err}");
    let moved = std::fs::read_dir(&db)
        .unwrap()
        .filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().ends_with(".bad"))
        .count();
    assert_eq!(moved, 0);

    drop(holder);
    // `reindex` of a root that is not ready opens it at once.
    let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
    state.reindex(ReindexParams { path: Some("wiki".into()) }, Default::default(), tx).await.unwrap();
    assert_eq!(state.status().await.unwrap().roots[0].state, "ready");
}

#[tokio::test]
async fn failed_add_leaves_nothing() {
    let base = tmp("failed_add");
    let dir = folder(&base, "wiki", &[]);
    // A folder where the database file belongs.
    std::fs::create_dir_all(dir.join(".mneme/gte-multilingual-base-int8/index-v2.db")).unwrap();
    let config = base.join("mneme.toml");
    std::fs::write(&config, "# mine\n").unwrap();
    let state = server(&base, Vec::new());

    let add = || AddRootParams { folder: dir.display().to_string(), name: Some("wiki".into()) };
    let first = state.add_root(add()).await.unwrap_err().to_string();
    let second = state.add_root(add()).await.unwrap_err().to_string();
    assert_eq!(first, second, "the second add must not say that the root exists");
    assert!(state.list_roots().await.unwrap().roots.is_empty());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), "# mine\n");
    assert!(dir.join(".mneme").exists(), "it was there before the add");

    // A `.mneme` that the add created is removed again when the config cannot be written.
    let fresh = folder(&base, "fresh", &[]);
    std::fs::write(&config, "roots = 1\n").unwrap();
    let params = AddRootParams { folder: fresh.display().to_string(), name: None };
    assert!(state.add_root(params).await.is_err());
    assert!(!fresh.join(".mneme").exists());
    assert!(state.list_roots().await.unwrap().roots.is_empty());
}

const HEADER: &str = "# Mneme roots\n\n";

#[test]
fn bad_entry_and_comments_stay_in_config() {
    let base = tmp("config");
    let good = folder(&base, "good", &[]);
    let added = folder(&base, "added", &[]);
    let gone = base.join("gone");
    let good_entry = format!(
        "[[roots]]\nname = \"good\" # keep\nfolder = '{}'\nunknown = 7\n",
        good.display()
    );
    let bad_entry = format!(
        "\n# offline drive\n[[roots]]\nname = \"gone\"\nfolder = '{}'\n",
        gone.display()
    );
    let rest =
        "\n[model]\n# chosen by hand\nprecision = \"int8\"\n\n[transport]\ntoken = \"unused\"\n";
    let original = format!("\u{feff}{HEADER}{good_entry}{bad_entry}{rest}").replace('\n', "\r\n");
    let config = base.join("mneme.toml");
    std::fs::write(&config, &original).unwrap();

    let roots = registry(Some(config.clone()), vec![entry("good", &good), entry("gone", &gone)], timing());
    let text = || std::fs::read_to_string(&config).unwrap();
    let plain = || {
        let t = text();
        assert!(t.starts_with('\u{feff}'), "byte order mark lost");
        assert_eq!(t.matches('\n').count(), t.matches("\r\n").count(), "a line ending changed: {t:?}");
        t.trim_start_matches('\u{feff}').replace("\r\n", "\n")
    };

    roots.add(added.clone(), Some("added".into())).unwrap();
    let after_add = plain();
    for part in [HEADER, good_entry.as_str(), bad_entry.as_str(), rest] {
        assert!(after_add.contains(part), "{part:?} missing in {after_add:?}");
    }
    assert!(after_add.contains("name = \"added\""));

    roots.set_filters("added", None, Some(vec!["draft/**".into()])).unwrap();
    assert!(plain().contains("draft/**"));
    assert!(plain().contains(&format!("{good_entry}{bad_entry}")));

    roots.remove("added").unwrap();
    assert_eq!(text(), original);

    // The header stays when the first entry goes; its own lines go with it.
    roots.remove("good").unwrap();
    assert_eq!(plain(), format!("{HEADER}{}{rest}", bad_entry.trim_start_matches('\n')));
}

#[test]
fn last_root_removed_and_added_again() {
    let base = tmp("empty_list");
    let dir = folder(&base, "wiki", &[]);
    let config = base.join("mneme.toml");
    // What a writer without roots leaves behind.
    std::fs::write(&config, "# my list\nroots = []\n\n[transport]\nport = 7701\n").unwrap();
    let roots = registry(Some(config.clone()), Vec::new(), timing());

    roots.add(dir.clone(), None).unwrap();
    let parsed = persephone_mneme::config::load(&config).unwrap();
    assert_eq!(parsed.roots.len(), 1);
    assert_eq!(parsed.roots[0].folder, dir);
    assert_eq!(parsed.transport.port, 7701);
    let text = std::fs::read_to_string(&config).unwrap();
    assert!(text.contains("# my list\n[[roots]]"), "{text:?}");

    roots.remove("wiki").unwrap();
    assert!(!dir.join(".mneme").exists());
    assert!(persephone_mneme::config::load(&config).unwrap().roots.is_empty());
}

#[test]
fn inline_roots_array_is_edited() {
    let base = tmp("inline");
    let a = folder(&base, "a", &[]);
    let b = folder(&base, "b", &[]);
    let config = base.join("mneme.toml");
    std::fs::write(&config, format!("roots = [{{ name = \"a\", folder = '{}' }}]\n", a.display())).unwrap();
    let roots = registry(Some(config.clone()), vec![entry("a", &a)], timing());

    roots.add(b.clone(), None).unwrap();
    roots.set_filters("a", Some(vec!["*.txt".into()]), None).unwrap();
    let loaded = persephone_mneme::config::load(&config).unwrap().roots;
    assert_eq!(loaded.len(), 2);
    assert_eq!(loaded[0].include, vec!["*.txt"]);
    assert!(std::fs::read_to_string(&config).unwrap().starts_with("roots = ["));

    roots.remove("a").unwrap();
    let loaded = persephone_mneme::config::load(&config).unwrap().roots;
    assert_eq!(loaded.len(), 1);
    assert_eq!(loaded[0].name, "b");
}

#[test]
fn repeated_name_keeps_the_first() {
    let base = tmp("repeated");
    let a = folder(&base, "a", &[]);
    let b = folder(&base, "b", &[]);
    let inside = folder(&base, "a/inside", &[]);
    let config = base.join("mneme.toml");
    let text = "# untouched\n";
    std::fs::write(&config, text).unwrap();
    let roots = registry(
        Some(config.clone()),
        vec![entry("a", &a), entry("a", &b), entry("has space", &b), entry("nested", &inside)],
        timing(),
    );

    let all = roots.all();
    assert_eq!(all.len(), 3);
    assert_eq!(all[0].config().folder, a);
    assert_eq!(all[0].state().0, RootStateKind::Ready);
    assert_eq!(all[1].state().0, RootStateKind::Unavailable);
    let nested = all[2].state();
    assert_eq!(nested.0, RootStateKind::Unavailable);
    assert!(nested.1.unwrap().contains("overlaps root 'a'"));

    roots.remove("has space").unwrap();
    roots.remove("nested").unwrap();
    assert!(!b.join(".mneme").exists());
    assert_eq!(std::fs::read_to_string(&config).unwrap(), text);
}

/// Point `link` at `target`: a junction on Windows (no privilege needed), a symlink elsewhere.
fn make_link(link: &Path, target: &Path) {
    #[cfg(windows)]
    {
        let status = std::process::Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "mklink failed");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

/// Remove the link itself, never what it points at.
fn remove_link(link: &Path) {
    #[cfg(windows)]
    let _ = std::fs::remove_dir(link);
    #[cfg(unix)]
    let _ = std::fs::remove_file(link);
}

#[test]
fn vanished_folder_returns_and_is_watched() {
    let base = tmp("vanished");
    let target = folder(&base, "target", &[("a.md", "# A\none")]);
    let link = base.join("link");
    make_link(&link, &target);
    let roots = registry(None, vec![entry("wiki", &link)], timing());
    let wiki = roots.get("wiki").unwrap();
    wait("the startup pass", || paths(&wiki) == ["a.md"]);

    remove_link(&link);
    roots.check_now("wiki").unwrap();
    let (kind, reason) = wiki.state();
    assert_eq!(kind, RootStateKind::Unavailable);
    assert!(reason.unwrap().contains("does not exist"));
    assert!(wiki.folder().is_err());

    make_link(&link, &target);
    roots.check_now("wiki").unwrap();
    assert_eq!(wiki.state(), (RootStateKind::Ready, None));
    std::fs::write(target.join("b.md"), "# B\ntwo").unwrap();
    wait("the new file", || paths(&wiki) == ["a.md", "b.md"]);
    remove_link(&link);
}

#[test]
fn retargeted_folder_is_opened_again() {
    let base = tmp("retarget");
    let first = folder(&base, "first", &[("first.md", "# First")]);
    let second = folder(&base, "second", &[("second.md", "# Second")]);
    let link = base.join("link");
    make_link(&link, &first);
    let roots = registry(None, vec![entry("wiki", &link)], timing());
    let wiki = roots.get("wiki").unwrap();
    wait("the startup pass", || paths(&wiki) == ["first.md"]);

    remove_link(&link);
    make_link(&link, &second);
    roots.check_now("wiki").unwrap();
    assert_eq!(wiki.state().0, RootStateKind::Ready);
    wait("the other folder", || paths(&wiki) == ["second.md"]);
    remove_link(&link);
}

/// Blocks the first passage embedding until the test lets it go.
struct Gate {
    held: AtomicBool,
    release: Mutex<crossbeam_channel::Receiver<()>>,
}

impl Embedder for Gate {
    fn embed_query(&self, _: &str) -> Result<Vec<f32>> {
        Ok(vec![0.0; 768])
    }

    fn embed_passages(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        if !self.held.swap(true, Ordering::SeqCst) {
            // Longer than any wait of a test: what has to happen before the release must do so.
            let _ = self.release.lock().unwrap().recv_timeout(Duration::from_secs(60));
        }
        Ok(texts.iter().map(|_| vec![0.0; 768]).collect())
    }

    fn dims(&self) -> usize {
        768
    }

    fn provider(&self) -> &str {
        "gate"
    }
}

#[test]
fn filters_set_during_a_pass_apply_before_its_batch_returns() {
    let base = tmp("filters");
    let dir = folder(&base, "wiki", &[("a.md", "# A\nbody"), ("skip.md", "# Skip\nbody")]);
    let (release, held) = crossbeam_channel::unbounded();
    let gate = Arc::new(Gate { held: AtomicBool::new(false), release: Mutex::new(held) });
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![entry("wiki", &dir)],
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing: timing(),
        embed: EmbedWorker::start_with(Some(gate.clone() as Arc<dyn Embedder>)),
        notifier: None,
    });
    let wiki = roots.get("wiki").unwrap();
    wait("the held pass", || gate.held.load(Ordering::SeqCst));
    assert_eq!(paths(&wiki), ["a.md", "skip.md"]);

    roots.set_filters("wiki", None, Some(vec!["skip.md".into()])).unwrap();
    wait("the new filters", || paths(&wiki) == ["a.md"]);
    release.send(()).unwrap();
}

#[test]
fn lost_root_stops_a_held_pass() {
    let base = tmp("lost_held");
    let target = folder(&base, "target", &[("a.md", "# A\none"), ("b.md", "# B\ntwo")]);
    let link = base.join("link");
    make_link(&link, &target);
    let (release, held) = crossbeam_channel::unbounded();
    let gate = Arc::new(Gate { held: AtomicBool::new(false), release: Mutex::new(held) });
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![entry("wiki", &link)],
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing: timing(),
        embed: EmbedWorker::start_with(Some(gate.clone() as Arc<dyn Embedder>)),
        notifier: None,
    });
    let wiki = roots.get("wiki").unwrap();
    wait("the held pass", || gate.held.load(Ordering::SeqCst));

    remove_link(&link);
    let started = Instant::now();
    roots.check_now("wiki").unwrap();
    assert!(started.elapsed() < Duration::from_secs(5), "the check waited for the batch");
    assert_eq!(wiki.state().0, RootStateKind::Unavailable);

    make_link(&link, &target);
    roots.check_now("wiki").unwrap();
    release.send(()).unwrap();
    wait("rows and vectors", || {
        paths(&wiki) == ["a.md", "b.md"]
            && wiki.index().is_ok_and(|index| {
                index.read(|db| db.docs_without_vectors().unwrap()).is_empty()
            })
    });
    remove_link(&link);
}

#[test]
fn removed_root_closes_its_database() {
    let base = tmp("remove_ready");
    let dir = folder(&base, "wiki", &[("a.md", "# A")]);
    let roots = registry(None, vec![entry("wiki", &dir)], timing());
    let wiki = roots.get("wiki").unwrap();
    wait("the startup pass", || paths(&wiki) == ["a.md"]);

    roots.remove("wiki").unwrap();
    assert!(!dir.join(".mneme").exists(), "an open database would keep the folder");
    assert_eq!(wiki.state().0, RootStateKind::Unavailable);
    wiki.request_pass();
    assert!(!dir.join(".mneme").exists());
}

#[tokio::test]
async fn a_failing_query_leaves_only_that_root_out() {
    let base = tmp("query_error");
    let doc = "---\ntags: [log]\n---\n# A\nfindme";
    let good = folder(&base, "good", &[("2026-01-01.md", doc)]);
    let bad = folder(&base, "bad", &[("2026-01-02.md", doc)]);
    let state = server(&base, vec![entry("good", &good), entry("bad", &bad)]);
    for _ in 0..1000 {
        let status = state.status().await.unwrap();
        if status.roots.iter().all(|r| r.doc_count == 1) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }

    // The database stays open and `Ready`; only its queries fail now.
    let index = state.status().await.unwrap().roots[1].index_path.clone();
    let db = rusqlite::Connection::open(index).unwrap();
    db.execute_batch("DROP TABLE chunks_fts; DROP TABLE doc_tags;").unwrap();

    let found = state.search(search("findme", None)).await.unwrap();
    assert_eq!(found.results.len(), 1);
    assert_eq!(found.results[0].uri, "good/2026-01-01.md");
    let note = found.note.unwrap();
    assert!(note.contains("not searched: bad ("), "{note}");
    assert!(state.search(search("findme", Some("bad"))).await.is_err());

    let tags = state.tags(TagsParams { subtree: None }).await.unwrap();
    assert_eq!(tags.tags.len(), 1);
    assert_eq!(tags.tags[0].count, 1);
    assert!(state.tags(TagsParams { subtree: Some("bad".to_string()) }).await.is_err());

    let timeline = state.timeline(TimelineParams::default()).await.unwrap();
    assert_eq!(timeline.entries.len(), 1);

    let grep = state
        .grep(GrepParams {
            pattern: "findme".to_string(),
            path: None,
            ignore_case: false,
            line_numbers: None,
            context: 0,
            output_mode: GrepOutputMode::FilesWithMatches,
            tags: vec!["log".to_string()],
            date_range: None,
        })
        .await
        .unwrap();
    assert_eq!(grep["files"], serde_json::json!(["good/2026-01-01.md"]));
}
