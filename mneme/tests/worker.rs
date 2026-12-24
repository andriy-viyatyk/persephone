//! The indexing worker of a root: what stays possible while it embeds, what a filter change, a
//! cancel, a removal and a failure do to a running pass.
//!
//! One fake embedder, [`Gate`], holds a batch for as long as a test wants. Every wait has a limit,
//! and a gate that a failing test leaves behind opens itself, so a failing run ends by itself.
//! Every folder is under `CARGO_TARGET_TMPDIR`.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use tokio_util::sync::CancellationToken;

use persephone_mneme::config::{Config, ModelConfig, RootConfig};
use persephone_mneme::embed::{EmbedWorker, Embedder};
use persephone_mneme::error::{MnemeError, Result};
use persephone_mneme::index::SearchFilter;
use persephone_mneme::indexer::{reindex_file, Phase, ReconcileStats, ReindexProgress};
use persephone_mneme::mcp::params::*;
use persephone_mneme::mcp::subscriptions::WatchNotifier;
use persephone_mneme::mcp::ServerState;
use persephone_mneme::roots::{Root, Roots, RootsMode, RootsOptions, Timing};

/// Longest wait for a condition.
const WAIT: Duration = Duration::from_secs(10);
/// Longest time for a call that must answer while something else is busy.
const ANSWER: Duration = Duration::from_secs(5);
/// The same with a locked index, which a write waits for.
const ANSWER_LOCKED: Duration = Duration::from_secs(20);
/// Longest time that a held batch waits for its release.
const HOLD: Duration = Duration::from_secs(60);

#[derive(Default)]
struct GateState {
    held: bool,
    /// Held batches that may go on.
    steps: usize,
    healed: bool,
    batches: Vec<Vec<String>>,
}

/// A text with `POISON` is an error, one with `oldword` has its own direction, the query `BROKEN`
/// is an error. While held, a passage batch is recorded and then waits.
#[derive(Default)]
struct Gate {
    state: Mutex<GateState>,
    opened: Condvar,
    on_batch: Mutex<Option<Box<dyn Fn() + Send>>>,
}

/// Opens the gate when dropped, also while a failing test unwinds.
struct Held(Arc<Gate>);

impl Held {
    fn release(self) {}
}

impl Drop for Held {
    fn drop(&mut self) {
        self.0.state.lock().unwrap().held = false;
        self.0.opened.notify_all();
    }
}

impl Gate {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn hold(self: &Arc<Self>) -> Held {
        self.state.lock().unwrap().held = true;
        Held(Arc::clone(self))
    }

    /// Let one held batch go on; the next one waits again.
    fn step(&self) {
        self.state.lock().unwrap().steps += 1;
        self.opened.notify_all();
    }

    fn batches(&self) -> Vec<Vec<String>> {
        self.state.lock().unwrap().batches.clone()
    }

    fn batch_count(&self) -> usize {
        self.batches().len()
    }

    /// How often a text with `part` was sent.
    fn sent(&self, part: &str) -> usize {
        self.batches().iter().flatten().filter(|t| t.contains(part)).count()
    }

    fn heal(&self) {
        self.state.lock().unwrap().healed = true;
    }

    fn embedder(self: &Arc<Self>) -> (EmbedWorker, persephone_mneme::embed::EmbedHandle) {
        EmbedWorker::start_with(Some(Arc::clone(self) as Arc<dyn Embedder>))
    }
}

fn vector(text: &str) -> Vec<f32> {
    let mut v = vec![0.0; 768];
    v[usize::from(!text.contains("oldword"))] = 1.0;
    v
}

impl Embedder for Gate {
    fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        if text == "BROKEN" {
            return Err(MnemeError::Embed("broken query".into()));
        }
        Ok(vector(text))
    }

    fn embed_passages(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        if let Some(hook) = &*self.on_batch.lock().unwrap() {
            hook();
        }
        let mut state = self.state.lock().unwrap();
        state.batches.push(texts.iter().map(|t| t.to_string()).collect());
        let (mut state, _) =
            self.opened.wait_timeout_while(state, HOLD, |s| s.held && s.steps == 0).unwrap();
        state.steps = state.steps.saturating_sub(1);
        let healed = state.healed;
        drop(state);
        if !healed && texts.iter().any(|t| t.contains("POISON")) {
            return Err(MnemeError::Embed("poisoned text".into()));
        }
        Ok(texts.iter().map(|t| vector(t)).collect())
    }

    fn dims(&self) -> usize {
        768
    }

    fn provider(&self) -> &str {
        "gate"
    }
}

fn tmp(name: &str) -> PathBuf {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("worker_{name}"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("wiki")).unwrap();
    dir
}

fn write(folder: &Path, rel: &str, content: &str) {
    let path = folder.join(rel);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, content).unwrap();
}

/// A base folder with the root folder "wiki" that holds `files`.
fn wiki(name: &str, files: &[(&str, &str)]) -> (PathBuf, PathBuf) {
    let base = tmp(name);
    let dir = base.join("wiki");
    for (rel, content) in files {
        write(&dir, rel, content);
    }
    (base, dir)
}

fn entry(folder: &Path) -> RootConfig {
    RootConfig {
        name: "wiki".to_string(),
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
        ..Timing::default()
    }
}

fn open(folder: &Path, mode: RootsMode, gate: &Arc<Gate>) -> (Arc<Roots>, Arc<Root>) {
    open_with(folder, mode, gate, None)
}

fn open_with(
    folder: &Path,
    mode: RootsMode,
    gate: &Arc<Gate>,
    notifier: Option<WatchNotifier>,
) -> (Arc<Roots>, Arc<Root>) {
    let roots = Roots::open(RootsOptions {
        config_path: None,
        roots: vec![entry(folder)],
        model: ModelConfig::default(),
        mode,
        timing: timing(),
        embed: gate.embedder(),
        notifier,
    });
    let root = roots.get("wiki").unwrap();
    (roots, root)
}

fn server_with(base: &Path, mode: RootsMode, timing: Timing, gate: &Arc<Gate>) -> Arc<ServerState> {
    let cfg = Config {
        roots: vec![entry(&base.join("wiki"))],
        model: ModelConfig { path: Some(base.join("models")), ..Default::default() },
        ..Default::default()
    };
    ServerState::with_embed(cfg, base.join("mneme.toml"), mode, timing, gate.embedder()).unwrap()
}

/// A server without watcher and startup pass.
fn server(base: &Path, gate: &Arc<Gate>) -> Arc<ServerState> {
    server_with(base, RootsMode::Index, timing(), gate)
}

fn wait(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < WAIT, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

async fn wait_async(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(start.elapsed() < WAIT, "timed out waiting for {what}");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// Run a call that must answer within `limit`.
fn within<T: Send + 'static>(what: &str, limit: Duration, call: impl FnOnce() -> T + Send + 'static) -> T {
    let (tx, rx) = crossbeam_channel::bounded(1);
    std::thread::spawn(move || tx.send(call()));
    rx.recv_timeout(limit).unwrap_or_else(|_| panic!("{what} did not answer"))
}

async fn answer<T>(what: &str, limit: Duration, call: impl Future<Output = T>) -> T {
    tokio::time::timeout(limit, call).await.unwrap_or_else(|_| panic!("{what} did not answer"))
}

/// A `reindex` on a thread of its own.
struct Reindex {
    done: crossbeam_channel::Receiver<Result<ReconcileStats>>,
    cancel: CancellationToken,
    seen: Arc<Mutex<Option<ReindexProgress>>>,
}

impl Reindex {
    fn start(roots: &Arc<Roots>) -> Self {
        let (tx, done) = crossbeam_channel::bounded(1);
        let cancel = CancellationToken::new();
        let seen = Arc::new(Mutex::new(None));
        let (roots, token, last) = (Arc::clone(roots), cancel.clone(), Arc::clone(&seen));
        std::thread::spawn(move || {
            tx.send(roots.reindex("wiki", token, |p| *last.lock().unwrap() = Some(p.clone())))
        });
        Self { done, cancel, seen }
    }

    fn answer(&self) -> Result<ReconcileStats> {
        self.done.recv_timeout(ANSWER).expect("reindex did not answer")
    }
}

fn paths(root: &Root) -> Vec<String> {
    root.index().map(|i| i.read(|db| db.all_doc_paths().unwrap())).unwrap_or_default()
}

fn found(root: &Root, word: &str) -> Vec<String> {
    let index = root.index().unwrap();
    let hits = index.read(|db| db.search_text(word, &SearchFilter::default(), 10).unwrap());
    let mut found: Vec<String> = hits.into_iter().map(|h| h.address).collect();
    found.sort();
    found
}

fn has_vectors(root: &Root, rel: &str) -> bool {
    let index = root.index().unwrap();
    index.read(|db| db.doc_state(rel).unwrap().is_some() && db.doc_has_vectors(rel).unwrap())
}

fn search_params(query: &str, mode: SearchMode) -> SearchParams {
    SearchParams {
        query: query.to_string(),
        mode,
        subtree: None,
        tags: Vec::new(),
        exclude_tags: Vec::new(),
        date_range: None,
        top_k: Some(20),
        ext: None,
    }
}

async fn search(state: &Arc<ServerState>, word: &str) -> Vec<String> {
    let result = state.search(search_params(word, SearchMode::Text)).await.unwrap();
    let mut found: Vec<String> = result.results.into_iter().map(|h| h.uri).collect();
    found.sort();
    found
}

async fn status_json(state: &Arc<ServerState>) -> serde_json::Value {
    serde_json::to_value(state.status().await.unwrap()).unwrap()["roots"][0].clone()
}

fn write_params(path: &str, content: &str) -> WriteParams {
    WriteParams { path: path.to_string(), content: content.to_string() }
}

fn edit_params(path: &str, old: &str, new: &str) -> EditParams {
    EditParams {
        path: path.to_string(),
        old_string: old.to_string(),
        new_string: new.to_string(),
        replace_all: false,
    }
}

fn rename_params(from: &str, to: &str) -> RenameParams {
    RenameParams { from: from.to_string(), to: to.to_string() }
}

fn delete_params(path: &str) -> DeleteParams {
    DeleteParams { path: path.to_string() }
}

/// `reindex` of the server's one root, on a task of its own.
fn server_reindex(state: &Arc<ServerState>) -> tokio::task::JoinHandle<Result<ReconcileStats>> {
    let state = Arc::clone(state);
    tokio::spawn(async move {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let params = ReindexParams { path: Some("wiki".into()) };
        let row = state.reindex(params, CancellationToken::new(), tx).await?.roots.remove(0);
        Ok(ReconcileStats {
            scanned: row.scanned,
            indexed: row.indexed,
            refreshed: row.refreshed,
            skipped: row.skipped,
            vectorized: row.vectorized,
            deleted: row.deleted,
            errors: row.errors,
        })
    })
}

async fn reindexed(state: &Arc<ServerState>) -> ReconcileStats {
    answer("reindex", WAIT, server_reindex(state)).await.unwrap().unwrap()
}

/// The vectors of the server's one root, read through a second connection to its database.
fn server_index(base: &Path) -> persephone_mneme::index::IndexDb {
    persephone_mneme::index::IndexDb::open_readonly("wiki", &database(base)).unwrap()
}

fn database(base: &Path) -> PathBuf {
    base.join("wiki/.mneme/gte-multilingual-base-int8/index-v2.db")
}

fn embedded(base: &Path, rel: &str) -> bool {
    let db = server_index(base);
    db.doc_state(rel).unwrap().is_some() && db.doc_has_vectors(rel).unwrap()
}

#[test]
fn change_during_a_reindex_is_indexed() {
    let (_base, dir) = wiki("change", &[("a.md", "# A\nbody"), ("z.md", "# Z\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let held = gate.hold();
    let running = Reindex::start(&roots);
    wait("the held batch", || gate.batch_count() == 1);

    write(&dir, "a.md", "# A\nbody and freshword");
    root.request_pass();
    // The worker takes the request between two batches.
    gate.step();
    wait("the change", || found(&root, "freshword") == ["wiki/a.md"]);

    held.release();
    running.answer().unwrap();
}

#[test]
fn new_file_is_searchable_while_embedding_is_held() {
    let (_base, dir) = wiki("new_file", &[("a.md", "# A\nbody"), ("z.md", "# Z\nbody")]);
    let gate = Gate::new();
    let held = gate.hold();
    let (notifier, mut changes) = WatchNotifier::new();
    let (_roots, root) = open_with(&dir, RootsMode::Serve, &gate, Some(notifier));
    wait("the held startup pass", || gate.batch_count() == 1);

    write(&dir, "b.md", "# B\nfreshword");
    wait("the watcher", || changes.try_recv().is_ok());
    // The watcher asks right after it reports; asking again makes the order certain.
    root.request_pass();
    gate.step();
    wait("the new file", || found(&root, "freshword") == ["wiki/b.md"]);
    held.release();
}

#[test]
fn request_at_the_end_of_a_pass_is_not_lost() {
    let (_base, dir) = wiki("end_of_pass", &[]);
    let gate = Gate::new();
    let (_roots, root) = open(&dir, RootsMode::Index, &gate);
    for i in 0..300 {
        let rel = format!("n{i:03}.md");
        write(&dir, &rel, "# N\nbody");
        root.request_pass();
        wait(&rel, || {
            root.index().unwrap().read(|db| db.doc_state(&rel).unwrap().is_some())
        });
    }
}

#[test]
fn filters_set_during_a_reindex_apply_at_once() {
    let (_base, dir) = wiki("filters_embed", &[("a.md", "# A\nbody"), ("skip.md", "# Skip\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let held = gate.hold();
    let running = Reindex::start(&roots);
    wait("the held batch", || gate.batch_count() == 1);

    roots.set_filters("wiki", None, Some(vec!["skip.md".into()])).unwrap();
    wait("the new filters", || paths(&root) == ["a.md"]);
    held.release();
    assert_eq!(running.answer().unwrap().scanned, 1);
}

/// Scan gate: the test holds the writer, so a scan waits at its first file, after its walk.
fn wait_for_scan(running: &Reindex) {
    wait("the scan", || {
        running.seen.lock().unwrap().as_ref().is_some_and(|p| p.phase == Phase::Scanning && p.total > 0)
    });
}

#[test]
fn filters_set_during_a_scan_are_used() {
    let (_base, dir) = wiki("filters_scan", &[("a.md", "# A\nbody"), ("skip.md", "# Skip\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let index = root.index().unwrap();
    let writer = index.writer();
    let running = Reindex::start(&roots);
    wait_for_scan(&running);

    roots.set_filters("wiki", None, Some(vec!["skip.md".into()])).unwrap();
    drop(writer);
    assert_eq!(running.answer().unwrap().scanned, 1);
    assert_eq!(paths(&root), ["a.md"]);
}

#[test]
fn file_written_during_a_scan_keeps_its_row() {
    let (_base, dir) = wiki("written_in_scan", &[("a.md", "# A\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let index = root.index().unwrap();
    let writer = index.writer();
    let running = Reindex::start(&roots);
    wait_for_scan(&running);

    write(&dir, "new.md", "# New\nbody");
    reindex_file(&writer, "new.md", &dir.join("new.md")).unwrap();
    drop(writer);
    running.answer().unwrap();
    assert_eq!(paths(&root), ["a.md", "new.md"]);
}

#[test]
fn file_gone_during_a_scan_is_not_an_error() {
    let (_base, dir) = wiki("gone_in_scan", &[("a.md", "# A\nbody"), ("b.md", "# B\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let index = root.index().unwrap();
    let writer = index.writer();
    let running = Reindex::start(&roots);
    wait_for_scan(&running);

    std::fs::remove_file(dir.join("b.md")).unwrap();
    drop(writer);
    assert_eq!(running.answer().unwrap().errors, 0);
    assert_eq!(paths(&root), ["a.md"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn file_operations_answer_while_embedding_is_held() {
    let (base, dir) = wiki(
        "operations",
        &[
            ("a.md", "# A\nalpha"),
            ("b.md", "# B\nbeta"),
            ("gone.md", "# G\ngamma"),
            ("old/d.md", "# D\ndelta"),
            ("sub/c.md", "# C\nepsilon"),
        ],
    );
    let gate = Gate::new();
    let state = server(&base, &gate);
    let held = gate.hold();
    let running = server_reindex(&state);
    wait_async("the held batch", || gate.batch_count() == 1).await;

    let write = state.write_doc(write_params("wiki/new.md", "# N\nwritten"));
    answer("write", ANSWER, write).await.unwrap();
    let edit = state.edit_doc(edit_params("wiki/a.md", "alpha", "edited"));
    answer("edit", ANSWER, edit).await.unwrap();
    let rename = state.rename(rename_params("wiki/b.md", "wiki/b2.md"));
    answer("rename", ANSWER, rename).await.unwrap();
    let folder = state.rename(rename_params("wiki/old", "wiki/moved"));
    answer("folder rename", ANSWER, folder).await.unwrap();
    let delete = state.delete_doc(delete_params("wiki/gone.md"));
    answer("delete", ANSWER, delete).await.unwrap();
    let delete = state.delete_doc(delete_params("wiki/sub"));
    answer("folder delete", ANSWER, delete).await.unwrap();

    assert_eq!(search(&state, "written").await, ["wiki/new.md"]);
    assert_eq!(search(&state, "edited").await, ["wiki/a.md"]);
    assert_eq!(search(&state, "beta").await, ["wiki/b2.md"]);
    assert_eq!(search(&state, "delta").await, ["wiki/moved/d.md"]);
    assert!(search(&state, "gamma").await.is_empty());
    assert!(search(&state, "epsilon").await.is_empty());
    assert!(!dir.join("sub").exists());

    held.release();
    answer("reindex", WAIT, running).await.unwrap().unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn index_failure_does_not_fail_the_file_operation() {
    let (base, dir) = wiki("locked", &[("a.md", "# A\nalpha"), ("b.md", "# B\nbeta"), ("c.md", "# C\ngamma")]);
    let gate = Gate::new();
    let state = server(&base, &gate);
    reindexed(&state).await;

    let other = rusqlite::Connection::open(database(&base)).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();

    let named = |done: Result<Option<String>>| {
        let problem = done.expect("the file operation").expect("an index problem");
        assert!(problem.starts_with("index not updated: "), "{problem}");
    };
    let write = state.write_doc(write_params("wiki/new.md", "# N\nwritten"));
    named(answer("write", ANSWER_LOCKED, write).await);
    let edit = state.edit_doc(edit_params("wiki/a.md", "alpha", "edited"));
    named(answer("edit", ANSWER_LOCKED, edit).await);
    let rename = state.rename(rename_params("wiki/b.md", "wiki/b2.md"));
    named(answer("rename", ANSWER_LOCKED, rename).await);
    let delete = state.delete_doc(delete_params("wiki/c.md"));
    named(answer("delete", ANSWER_LOCKED, delete).await);

    assert!(dir.join("new.md").exists() && dir.join("b2.md").exists());
    assert!(!dir.join("b.md").exists() && !dir.join("c.md").exists());

    other.execute_batch("ROLLBACK").unwrap();
    let start = Instant::now();
    loop {
        if search(&state, "written").await == ["wiki/new.md"]
            && search(&state, "edited").await == ["wiki/a.md"]
            && search(&state, "beta").await == ["wiki/b2.md"]
            && search(&state, "gamma").await.is_empty()
        {
            break;
        }
        assert!(start.elapsed() < ANSWER_LOCKED, "the search does not follow the disk");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_pass_is_retried_without_a_file_event() {
    let (base, dir) = wiki("retry", &[("a.md", "# A\nbody")]);
    let gate = Gate::new();
    let timing = Timing {
        check: Duration::from_millis(100),
        pass_retry: Duration::from_millis(200),
        ..timing()
    };
    let state = server_with(&base, RootsMode::Serve, timing, &gate);
    wait_async("the startup pass", || embedded(&base, "a.md")).await;

    let other = rusqlite::Connection::open(database(&base)).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    write(&dir, "b.md", "# B\nfreshword");
    let start = Instant::now();
    while status_json(&state).await["reindex"]["error"].is_null() {
        assert!(start.elapsed() < ANSWER_LOCKED, "status names no problem");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    other.execute_batch("ROLLBACK").unwrap();
    let start = Instant::now();
    while search(&state, "freshword").await.is_empty()
        || !status_json(&state).await["reindex"]["error"].is_null()
    {
        assert!(start.elapsed() < ANSWER_LOCKED, "nothing asked again");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn write_on_an_idle_root_embeds_without_a_scan() {
    let (base, dir) = wiki("idle_write", &[]);
    let gate = Gate::new();
    let state = server(&base, &gate);
    write(&dir, "other.md", "# O\nbody");

    let done = state.write_doc(write_params("wiki/a.md", "# A\nbody"));
    answer("write", ANSWER, done).await.unwrap();
    wait_async("the vectors", || embedded(&base, "a.md")).await;
    assert!(server_index(&base).doc_state("other.md").unwrap().is_none());
}

#[test]
fn a_failing_document_costs_only_itself() {
    let (_base, dir) = wiki("poison", &[("a.md", "# A\nbody"), ("b.md", "# B\nPOISON"), ("c.md", "# C\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);

    let stats = Reindex::start(&roots).answer().unwrap();
    assert_eq!((stats.errors, stats.vectorized), (1, 2));
    let status = root.progress().unwrap();
    assert_eq!(status.errors, 1);
    assert!(status.error.unwrap().starts_with("b.md: "));
    assert!(has_vectors(&root, "a.md") && has_vectors(&root, "c.md"));
    assert!(!has_vectors(&root, "b.md"));

    write(&dir, "d.md", "# D\nbody");
    root.request_pass();
    wait("the second pass", || has_vectors(&root, "d.md"));
    assert_eq!(gate.sent("POISON"), 1, "a failed document is not sent again");

    write(&dir, "b.md", "# B\nhealthy now");
    root.request_pass();
    wait("the changed document", || has_vectors(&root, "b.md"));
    wait("a clean status", || root.progress().unwrap().errors == 0);
}

#[test]
fn five_failures_in_a_row_end_the_pass() {
    let files: Vec<(String, String)> =
        (0..6).map(|i| (format!("p{i}.md"), format!("# P\nPOISON {i}"))).collect();
    let files: Vec<(&str, &str)> = files.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    let (_base, dir) = wiki("engine", &files);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);

    let error = Reindex::start(&roots).answer().unwrap_err();
    assert!(error.to_string().contains("five documents"), "{error}");
    assert_eq!(root.progress().unwrap().phase, Phase::Error);

    gate.heal();
    root.request_pass();
    wait("all vectors", || (0..6).all(|i| has_vectors(&root, &format!("p{i}.md"))));
}

#[test]
fn long_document_is_embedded_in_batches() {
    let body: String = (0..20).map(|i| format!("## S{i}\nsection {i}\n\n")).collect();
    let (_base, dir) = wiki("batches", &[("long.md", &body)]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);

    Reindex::start(&roots).answer().unwrap();
    let sizes: Vec<usize> = gate.batches().iter().map(Vec::len).collect();
    assert!(sizes.iter().all(|&n| n <= 8), "{sizes:?}");
    assert_eq!(sizes.iter().sum::<usize>(), 20);
    assert!(has_vectors(&root, "long.md"));
}

#[test]
fn embedding_advances_while_requests_arrive() {
    let body: String = (0..40).map(|i| format!("## S{i}\nsection {i}\n\n")).collect();
    let (_base, dir) = wiki("fair", &[("long.md", &body), ("other.md", "# O\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let asked = Arc::downgrade(&root);
    *gate.on_batch.lock().unwrap() = Some(Box::new(move || {
        if let Some(root) = asked.upgrade() {
            root.request_pass();
        }
    }));

    Reindex::start(&roots).answer().unwrap();
    assert!(has_vectors(&root, "long.md") && has_vectors(&root, "other.md"));
}

#[tokio::test(flavor = "multi_thread")]
async fn edit_during_embedding_leaves_no_old_vector() {
    let (base, _dir) = wiki("old_vector", &[("a.md", "# A\noldword")]);
    let gate = Gate::new();
    let state = server(&base, &gate);
    let held = gate.hold();
    let running = server_reindex(&state);
    wait_async("the held batch", || gate.batch_count() == 1).await;

    let done = state.write_doc(write_params("wiki/a.md", "# A\nanother text"));
    answer("write", ANSWER, done).await.unwrap();
    held.release();
    answer("reindex", WAIT, running).await.unwrap().unwrap();
    wait_async("the vectors", || embedded(&base, "a.md")).await;

    let hits = server_index(&base).search_vector(&vector("oldword"), &SearchFilter::default(), 5).unwrap();
    assert!(hits[0].score > 1.0, "the old vector is on the new text: {hits:?}");
}

#[test]
fn cancel_ends_a_reindex_while_a_batch_is_held() {
    let (_base, dir) = wiki("cancel", &[("a.md", "# A\nbody"), ("b.md", "# B\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let held = gate.hold();
    let running = Reindex::start(&roots);
    wait("the held batch", || gate.batch_count() == 1);

    running.cancel.cancel();
    running.answer().unwrap();
    assert_eq!(root.progress().unwrap().phase, Phase::Cancelled);
    held.release();
    // Nothing to wait for: this only gives a wrong further batch the time to appear.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(gate.batch_count(), 1);
}

#[test]
fn cancel_of_one_of_two_waiters() {
    let (_base, dir) = wiki("two_waiters", &[("a.md", "# A\nbody"), ("b.md", "# B\nbody")]);
    let gate = Gate::new();
    let (roots, root) = open(&dir, RootsMode::Index, &gate);
    let held = gate.hold();
    let first = Reindex::start(&roots);
    wait("the held batch", || gate.batch_count() == 1);

    let second = Reindex::start(&roots);
    wait("the second to follow", || second.seen.lock().unwrap().is_some());
    second.cancel.cancel();
    second.answer().unwrap();
    held.release();
    assert_eq!(first.answer().unwrap().vectorized, 2);
    assert!(has_vectors(&root, "a.md") && has_vectors(&root, "b.md"));
}

#[test]
fn remove_while_a_batch_is_held() {
    let (_base, dir) = wiki("remove", &[("a.md", "# A\nbody")]);
    let gate = Gate::new();
    let (roots, _root) = open(&dir, RootsMode::Index, &gate);
    let held = gate.hold();
    let running = Reindex::start(&roots);
    wait("the held batch", || gate.batch_count() == 1);

    let removing = Arc::clone(&roots);
    within("remove", ANSWER, move || removing.remove("wiki")).unwrap();
    assert!(!dir.join(".mneme").exists());
    assert!(running.answer().is_err());
    held.release();
}

#[test]
fn shutdown_while_a_batch_is_held() {
    let (_base, dir) = wiki("shutdown", &[("a.md", "# A\nbody")]);
    let gate = Gate::new();
    let (roots, _root) = open(&dir, RootsMode::Index, &gate);
    let held = gate.hold();
    let running = Reindex::start(&roots);
    wait("the held batch", || gate.batch_count() == 1);

    let stopping = Arc::clone(&roots);
    within("shutdown", ANSWER, move || stopping.shutdown());
    assert!(running.answer().is_err());
    held.release();
}

/// Folders whose names are patterns to `LIKE`, and one that sorts next to the first.
const ODD_FOLDERS: [(&str, &str); 3] =
    [("a_%/one.md", "# A\nbody"), ("aX%/two.md", "# B\nbody"), ("a_%0/three.md", "# C\nbody")];

#[tokio::test(flavor = "multi_thread")]
async fn renamed_folder_keeps_its_vectors() {
    let (base, _dir) = wiki("folder_rename", &ODD_FOLDERS);
    let gate = Gate::new();
    let state = server(&base, &gate);
    reindexed(&state).await;
    wait_async("the vectors", || embedded(&base, "a_%/one.md")).await;
    assert_eq!(gate.batch_count(), 3);
    let _held = gate.hold();

    let done = state.rename(rename_params("wiki/a_%", "wiki/moved"));
    answer("folder rename", ANSWER, done).await.unwrap();
    for rel in ["moved/one.md", "aX%/two.md", "a_%0/three.md"] {
        assert!(embedded(&base, rel), "{rel}");
    }
    assert!(server_index(&base).doc_state("a_%/one.md").unwrap().is_none());
    assert_eq!(gate.batch_count(), 3, "nothing is embedded again");
}

#[tokio::test(flavor = "multi_thread")]
async fn deleted_folder_takes_only_its_rows() {
    let (base, _dir) = wiki("folder_delete", &ODD_FOLDERS);
    let gate = Gate::new();
    let state = server(&base, &gate);
    reindexed(&state).await;

    let done = state.delete_doc(delete_params("wiki/a_%"));
    answer("folder delete", ANSWER, done).await.unwrap();
    assert_eq!(server_index(&base).all_doc_paths().unwrap(), ["aX%/two.md", "a_%0/three.md"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn search_answers_by_text_when_the_embedder_fails() {
    let (base, _dir) = wiki("broken_query", &[("a.md", "# A\nBROKEN")]);
    let gate = Gate::new();
    let state = server(&base, &gate);
    reindexed(&state).await;

    let params = search_params("BROKEN", SearchMode::Hybrid);
    let result = state.search(params).await.expect("an answer by text");
    assert_eq!(result.results.len(), 1);
    let note = result.note.unwrap();
    assert!(note.contains("broken query") && note.contains("text-mode"), "{note}");
}
