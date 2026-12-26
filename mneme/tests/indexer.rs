//! US-654 integration tests — the indexer (reconcile + fast-path + dedup), the watcher's
//! self-trigger guard, and the always-on watcher's eventual-consistency wiring.
//!
//! Hermetic: every fixture is built under `CARGO_TARGET_TMPDIR` (nothing committed), mirroring
//! US-652/653. The deterministic core is tested through `reindex`; only one
//! test exercises the live watcher, and it polls with a bounded timeout (no fixed sleeps).

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use persephone_mneme::config::{ModelConfig, RootConfig};
use persephone_mneme::embed::{EmbedWorker, Embedder};
use persephone_mneme::index::schema::EMBED_DIM;
use persephone_mneme::index::{IndexDb, RootIndex, SearchFilter};
use persephone_mneme::indexer::{index_one, IndexOutcome, ReconcileStats};
use persephone_mneme::roots::{Roots, RootsMode, RootsOptions, Timing};
use persephone_mneme::watcher::is_watch_ignored;

fn tmp_root(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_file(root: &Path, rel: &str, content: &str) {
    let p = root.join(rel);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(p, content).unwrap();
}

fn set_mtime(path: &Path, time: SystemTime) {
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_modified(time).unwrap();
}

/// A time of change that is long settled.
fn ago(secs: u64) -> SystemTime {
    SystemTime::now() - Duration::from_secs(secs)
}

fn root_config(name: &str, folder: &Path) -> RootConfig {
    RootConfig {
        name: name.to_string(),
        folder: folder.to_path_buf(),
        include: vec!["*.md".to_string()],
        ignore: Vec::new(),
    }
}

fn open_db(name: &str, folder: &Path) -> IndexDb {
    IndexDb::open_or_create(name, folder, &ModelConfig::default()).unwrap()
}

/// One pass over the folder through the service's registry (no watcher, no startup pass).
fn reconcile(cfg: &RootConfig, embedder: Option<Arc<dyn Embedder>>) -> ReconcileStats {
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![cfg.clone()],
        model: ModelConfig::default(),
        mode: RootsMode::Index,
        timing: Timing::default(),
        embed: EmbedWorker::start_with(embedder),
        notifier: None,
    });
    roots.reindex(&cfg.name, Default::default(), |_| {}).unwrap()
}

// ---------------------------------------------------------------------------------------------
// Reconcile — the deterministic core (synchronous, no watcher)
// ---------------------------------------------------------------------------------------------

#[test]
fn reconcile_indexes_new_files_and_is_idempotent() {
    let root = tmp_root("idx_new");
    write_file(&root, "a.md", "# Alpha\nalphabody");
    write_file(&root, "sub/b.md", "# Beta\nbetabody");
    set_mtime(&root.join("a.md"), ago(60));
    set_mtime(&root.join("sub/b.md"), ago(60));
    let cfg = root_config("wiki", &root);
    let db = open_db("wiki", &root);

    let s1 = reconcile(&cfg, None);
    assert_eq!(s1.scanned, 2);
    assert_eq!(s1.indexed, 2);
    assert_eq!(s1.deleted, 0);

    let mut paths = db.all_doc_paths().unwrap();
    paths.sort();
    assert_eq!(paths, vec!["a.md".to_string(), "sub/b.md".to_string()]);
    assert_eq!(db.search_text("alphabody", &SearchFilter::default(), 10).unwrap().len(), 1);

    // Second pass: nothing changed → everything fast-path skipped.
    let s2 = reconcile(&cfg, None);
    assert_eq!(s2.scanned, 2);
    assert_eq!(s2.indexed, 0);
    assert_eq!(s2.skipped, 2);
    assert_eq!(s2.refreshed, 0);
}

#[test]
fn reconcile_reindexes_changed_content() {
    let root = tmp_root("idx_changed");
    write_file(&root, "a.md", "# A\noldterm here");
    let cfg = root_config("wiki", &root);
    let db = open_db("wiki", &root);
    reconcile(&cfg, None);
    assert_eq!(db.search_text("oldterm", &SearchFilter::default(), 10).unwrap().len(), 1);

    write_file(&root, "a.md", "# A\nnewterm here and more text");
    let s = reconcile(&cfg, None);
    assert_eq!(s.indexed, 1);
    assert_eq!(db.search_text("oldterm", &SearchFilter::default(), 10).unwrap().len(), 0);
    assert_eq!(db.search_text("newterm", &SearchFilter::default(), 10).unwrap().len(), 1);
    // No duplicate document row for the same path.
    assert_eq!(db.all_doc_paths().unwrap().len(), 1);
}

#[test]
fn reconcile_drops_deleted_files() {
    let root = tmp_root("idx_deleted");
    write_file(&root, "a.md", "# A\nkeepme");
    write_file(&root, "b.md", "# B\ndropme");
    let cfg = root_config("wiki", &root);
    let db = open_db("wiki", &root);
    reconcile(&cfg, None);
    assert_eq!(db.all_doc_paths().unwrap().len(), 2);

    std::fs::remove_file(root.join("b.md")).unwrap();
    let s = reconcile(&cfg, None);
    assert_eq!(s.deleted, 1);
    assert_eq!(db.all_doc_paths().unwrap(), vec!["a.md".to_string()]);
    assert_eq!(db.search_text("dropme", &SearchFilter::default(), 10).unwrap().len(), 0);
}

#[test]
fn index_one_outcomes_indexed_skipped_refreshed() {
    let root = tmp_root("idx_outcomes");
    let abs = root.join("a.md");
    write_file(&root, "a.md", "# A\nsameterm content");
    let db = open_db("wiki", &root);

    set_mtime(&abs, ago(120));
    // New file → Indexed.
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Indexed);
    // Unchanged stat → Skipped.
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Skipped);

    // Rewrite identical bytes (mtime moves, content hash identical) → Refreshed.
    std::fs::write(&abs, "# A\nsameterm content").unwrap();
    set_mtime(&abs, ago(60));
    assert_eq!(
        index_one(&db, "a.md", &abs).unwrap(),
        IndexOutcome::Refreshed
    );

    // Genuine content change → Indexed.
    std::fs::write(&abs, "# A\ndifferentterm now").unwrap();
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Indexed);
}

#[test]
fn a_second_save_with_the_same_time_and_size_is_indexed() {
    let root = tmp_root("idx_same_second");
    let abs = root.join("a.md");
    let db = open_db("wiki", &root);
    // In the future: never older than the window, however slow the machine.
    let time = SystemTime::now() + Duration::from_secs(30);

    write_file(&root, "a.md", "# A\n- [ ] task");
    set_mtime(&abs, time);
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Indexed);
    write_file(&root, "a.md", "# A\n- [x] task");
    set_mtime(&abs, time);
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Indexed);
}

#[test]
fn a_settled_time_is_trusted() {
    let root = tmp_root("idx_settled");
    let abs = root.join("a.md");
    let db = open_db("wiki", &root);
    let time = ago(60);

    write_file(&root, "a.md", "# A\n- [ ] task");
    set_mtime(&abs, time);
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Indexed);
    // Other content of the same size with the same time: the file is not read.
    write_file(&root, "a.md", "# A\n- [x] task");
    set_mtime(&abs, time);
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Skipped);
    let secs = time.duration_since(UNIX_EPOCH).unwrap().as_secs() as i64;
    assert_eq!(db.doc_state("a.md").unwrap().unwrap().mtime, secs);
}

#[test]
fn an_unsettled_time_is_stored_as_unknown() {
    let root = tmp_root("idx_unsettled");
    let abs = root.join("a.md");
    let db = open_db("wiki", &root);

    write_file(&root, "a.md", "# A\nbody");
    set_mtime(&abs, SystemTime::now() + Duration::from_secs(30));
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Indexed);
    assert_eq!(db.doc_state("a.md").unwrap().unwrap().mtime, -1);
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Skipped);

    let items: Vec<_> = db
        .chunks_without_vectors("a.md", 10)
        .unwrap()
        .into_iter()
        .map(|(id, text)| (id, text, vec![0.5; EMBED_DIM as usize]))
        .collect();
    db.write_chunk_vectors(&items).unwrap();

    set_mtime(&abs, ago(60));
    assert_eq!(
        index_one(&db, "a.md", &abs).unwrap(),
        IndexOutcome::Refreshed
    );
    assert!(
        db.doc_has_vectors("a.md").unwrap(),
        "the same content is not embedded again"
    );
    assert_eq!(index_one(&db, "a.md", &abs).unwrap(), IndexOutcome::Skipped);
}

#[test]
fn reconcile_skips_non_markdown_and_ignored_dirs() {
    let root = tmp_root("idx_filter");
    write_file(&root, "doc.md", "# Doc\nindexme");
    write_file(&root, "notes.txt", "not markdown");
    write_file(&root, "node_modules/dep.md", "# Dep\nignored");
    let cfg = root_config("wiki", &root);
    let db = open_db("wiki", &root);

    let s = reconcile(&cfg, None);
    assert_eq!(s.indexed, 1);
    assert_eq!(db.all_doc_paths().unwrap(), vec!["doc.md".to_string()]);
}

// ---------------------------------------------------------------------------------------------
// Watcher self-trigger guard (unit, no timing)
// ---------------------------------------------------------------------------------------------

#[test]
fn watcher_ignores_mneme_and_default_dirs() {
    let root = Path::new("/wiki");
    // The index's own WAL/SHM writes must never wake a reconcile (else: infinite loop).
    assert!(is_watch_ignored(root, &root.join(".mneme/m/index-v1.db-wal")));
    assert!(is_watch_ignored(root, &root.join(".git/HEAD")));
    assert!(is_watch_ignored(root, &root.join("node_modules/x/readme.md")));
    // Temporary files of a replace are not changes.
    assert!(is_watch_ignored(root, &root.join("notes/.mneme-tmp-1-a-1.tmp")));
    // A normal document is not ignored.
    assert!(!is_watch_ignored(root, &root.join("notes/today.md")));
    // A path outside the root is treated as ignored.
    assert!(is_watch_ignored(root, Path::new("/elsewhere/a.md")));
}

// ---------------------------------------------------------------------------------------------
// Watcher live wiring (eventual consistency, bounded poll)
// ---------------------------------------------------------------------------------------------

/// Poll `db` until `pred` holds or the timeout elapses; returns whether it held. Reads through
/// the root's read-only pool (US-659).
fn poll_until(db: &Arc<RootIndex>, timeout: Duration, pred: impl Fn(&IndexDb) -> bool) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if db.read(|d| pred(d)) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    false
}

#[test]
fn watcher_reconciles_on_add_edit_delete() {
    let root = tmp_root("idx_watch");
    write_file(&root, "seed.md", "# Seed\nseedterm");
    // No model: hermetic and FTS-only even where the real one is provisioned.
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![root_config("wiki", &root)],
        model: ModelConfig::default(),
        mode: RootsMode::Serve,
        timing: Timing { startup_pass_delay: Duration::ZERO, ..Timing::default() },
        embed: EmbedWorker::start_with(None),
        notifier: None,
    });
    let db = roots.get("wiki").unwrap().index().unwrap();
    // The startup pass indexes the seed file; the watcher starts before it.
    assert!(
        poll_until(&db, Duration::from_secs(8), |d| d
            .search_text("seedterm", &SearchFilter::default(), 10)
            .map(|h| !h.is_empty())
            .unwrap_or(false)),
        "the startup pass did not index the seed file"
    );

    let timeout = Duration::from_secs(8);

    // Add.
    write_file(&root, "added.md", "# Added\naddedterm");
    assert!(
        poll_until(&db, timeout, |d| d
            .search_text("addedterm", &SearchFilter::default(), 10)
            .map(|h| !h.is_empty())
            .unwrap_or(false)),
        "watcher did not index the added file in time"
    );

    // Edit.
    write_file(&root, "added.md", "# Added\neditedterm");
    assert!(
        poll_until(&db, timeout, |d| d
            .search_text("editedterm", &SearchFilter::default(), 10)
            .map(|h| !h.is_empty())
            .unwrap_or(false)
            && d.search_text("addedterm", &SearchFilter::default(), 10).map(|h| h.is_empty()).unwrap_or(false)),
        "watcher did not pick up the edit in time"
    );

    // Delete.
    std::fs::remove_file(root.join("added.md")).unwrap();
    assert!(
        poll_until(&db, timeout, |d| d
            .all_doc_paths()
            .map(|p| !p.contains(&"added.md".to_string()))
            .unwrap_or(false)),
        "watcher did not drop the deleted file in time"
    );

    roots.shutdown();
}
