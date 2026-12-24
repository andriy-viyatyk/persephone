//! The model's life in the running service: it arrives, fails, is downloaded and is used.
//!
//! Two small made-up files, a loopback server and a fake loader; no real model and no network.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use persephone_mneme::config::{Config, ModelConfig, RootConfig};
use persephone_mneme::embed::{EngineState, Embedder, Loader};
use persephone_mneme::error::{MnemeError, Result};
use persephone_mneme::mcp::params::*;
use persephone_mneme::mcp::results::SearchResult;
use persephone_mneme::mcp::{ModelSetup, ServerState};
use persephone_mneme::model::{DownloadLimits, ModelEntry, ModelFile, ModelStatus, ModelStore};
use persephone_mneme::roots::Timing;

/// Longest wait for anything.
const LIMIT: Duration = Duration::from_secs(20);

fn model_bytes() -> Vec<u8> {
    vec![b'm'; 4000]
}

fn tokenizer_bytes() -> Vec<u8> {
    vec![b't'; 1000]
}

// --- server ------------------------------------------------------------------------------------

#[derive(Default)]
struct Web {
    requests: AtomicUsize,
    /// Answer 500.
    broken: AtomicBool,
    /// Send half of a body and wait until this is false.
    hold: AtomicBool,
}

/// Serve the two files on a loopback port; returns the base address.
fn serve(web: &Arc<Web>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let base = format!("http://{}", listener.local_addr().unwrap());
    let web = Arc::clone(web);
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let web = Arc::clone(&web);
            thread::spawn(move || {
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                stream.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && matches!(stream.read(&mut byte), Ok(1)) {
                    head.push(byte[0]);
                }
                web.requests.fetch_add(1, Ordering::SeqCst);
                if web.broken.load(Ordering::SeqCst) {
                    let _ = stream.write_all(
                        b"HTTP/1.1 500 Broken\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                    return;
                }
                let body = if String::from_utf8_lossy(&head).contains("/model.onnx") {
                    model_bytes()
                } else {
                    tokenizer_bytes()
                };
                let headers = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let half = body.len() / 2;
                let _ = stream.write_all(headers.as_bytes());
                let _ = stream.write_all(&body[..half]);
                let started = Instant::now();
                while web.hold.load(Ordering::SeqCst) && started.elapsed() < LIMIT {
                    thread::sleep(Duration::from_millis(10));
                }
                let _ = stream.write_all(&body[half..]);
            });
        }
    });
    base
}

// --- engine ------------------------------------------------------------------------------------

#[derive(Default)]
struct Engine {
    loads: AtomicUsize,
    /// The loader fails.
    broken: AtomicBool,
    /// The loader waits for one message.
    gate: Mutex<Option<mpsc::Receiver<()>>>,
}

struct Fake;

fn vector() -> Vec<f32> {
    let mut v = vec![0.0; 768];
    v[0] = 1.0;
    v
}

impl Embedder for Fake {
    fn embed_query(&self, _: &str) -> Result<Vec<f32>> {
        Ok(vector())
    }
    fn embed_passages(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        Ok(texts.iter().map(|_| vector()).collect())
    }
    fn dims(&self) -> usize {
        768
    }
    fn provider(&self) -> &str {
        "fake"
    }
}

fn loader(engine: &Arc<Engine>) -> Loader {
    let engine = Arc::clone(engine);
    Arc::new(move |dir: &Path, _: &ModelEntry| {
        engine.loads.fetch_add(1, Ordering::SeqCst);
        if let Some(gate) = engine.gate.lock().unwrap().take() {
            let _ = gate.recv_timeout(LIMIT);
        }
        if engine.broken.load(Ordering::SeqCst) {
            return Err(MnemeError::Embed("the loader refused".into()));
        }
        if std::fs::read(dir.join("model.onnx"))? != model_bytes()
            || std::fs::read(dir.join("tokenizer.json"))? != tokenizer_bytes()
        {
            return Err(MnemeError::Embed("loaded other bytes".into()));
        }
        Ok(Arc::new(Fake) as Arc<dyn Embedder>)
    })
}

// --- server state ------------------------------------------------------------------------------

struct Setup {
    state: Arc<ServerState>,
    web: Arc<Web>,
    engine: Arc<Engine>,
    models: PathBuf,
}

impl Drop for Setup {
    fn drop(&mut self) {
        self.web.hold.store(false, Ordering::SeqCst);
        self.state.shutdown();
    }
}

fn file(name: &str, base: &str, bytes: &[u8], estimate: u64) -> ModelFile {
    ModelFile {
        filename: name.to_string(),
        url: format!("{base}/{name}"),
        sha256: hex::encode(Sha256::digest(bytes)),
        bytes: estimate,
    }
}

fn setup(name: &str) -> Setup {
    let base = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("model_lifecycle").join(name);
    let _ = std::fs::remove_dir_all(&base);
    let wiki = base.join("wiki");
    let models = base.join("models").join("files");
    std::fs::create_dir_all(&wiki).unwrap();
    std::fs::create_dir_all(&models).unwrap();
    let cfg_path = base.join("mneme.toml");
    let toml = format!("[[roots]]\nname = \"wiki\"\nfolder = '{}'\n", wiki.display());
    std::fs::write(&cfg_path, toml).unwrap();

    let web = Arc::new(Web::default());
    let url = serve(&web);
    // Estimates that differ from the real lengths.
    let entry = ModelEntry {
        name: "test-model".into(),
        precision: "int8".into(),
        version: "1".into(),
        dims: 768,
        files: vec![
            file("model.onnx", &url, &model_bytes(), 5000),
            file("tokenizer.json", &url, &tokenizer_bytes(), 900),
        ],
    };
    let cfg = Config {
        roots: vec![RootConfig {
            name: "wiki".into(),
            folder: wiki,
            include: vec!["*.md".into()],
            ignore: Vec::new(),
        }],
        model: ModelConfig { path: Some(base.join("models")), ..Default::default() },
        ..Default::default()
    };
    let engine = Arc::new(Engine::default());
    let model = ModelSetup {
        store: ModelStore::new(entry, models.clone(), DownloadLimits::default()),
        loader: loader(&engine),
    };
    let timing = Timing { startup_pass_delay: Duration::ZERO, ..Timing::default() };
    let state = ServerState::with_model(cfg, cfg_path, timing, model).unwrap();
    Setup { state, web, engine, models }
}

impl Setup {
    fn put_files(&self) {
        std::fs::write(self.models.join("model.onnx"), model_bytes()).unwrap();
        std::fs::write(self.models.join("tokenizer.json"), tokenizer_bytes()).unwrap();
    }

    fn loads(&self) -> usize {
        self.engine.loads.load(Ordering::SeqCst)
    }

    fn requests(&self) -> usize {
        self.web.requests.load(Ordering::SeqCst)
    }

    async fn model(&self) -> ModelStatus {
        self.state.status().await.unwrap().model.expect("model status")
    }

    async fn wait_model(&self, what: &str, done: impl Fn(&ModelStatus) -> bool) -> ModelStatus {
        let started = Instant::now();
        loop {
            let status = self.model().await;
            if done(&status) {
                return status;
            }
            assert!(started.elapsed() < LIMIT, "{what}: {status:?}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    async fn update(&self) {
        self.state.model_update(false, None).await.unwrap();
    }

    async fn write_two(&self) {
        for name in ["a", "b"] {
            let params = WriteParams {
                path: format!("wiki/{name}.md"),
                content: format!("# {name}\nsharedword {name}"),
            };
            self.state.write_doc(params).await.unwrap();
        }
    }

    async fn search(&self, mode: SearchMode) -> SearchResult {
        search(&self.state, mode).await
    }

    /// Vector search finds both documents once they have vectors.
    async fn wait_both_vectors(&self) {
        let started = Instant::now();
        loop {
            let found = self.search(SearchMode::Vector).await;
            if found.note.is_none() && found.results.len() == 2 {
                return;
            }
            assert!(started.elapsed() < LIMIT, "{:?} {}", found.note, found.results.len());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

async fn search(state: &Arc<ServerState>, mode: SearchMode) -> SearchResult {
    let params = SearchParams {
        query: "sharedword".into(),
        mode,
        subtree: None,
        tags: Vec::new(),
        exclude_tags: Vec::new(),
        date_range: None,
        top_k: None,
        ext: None,
    };
    state.search(params).await.unwrap()
}

// --- tests -------------------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread")]
async fn downloaded_model_is_used_without_restart() {
    let s = setup("downloaded");
    s.write_two().await;
    assert_eq!(s.model().await.engine, Some(EngineState::Missing));
    let note = s.search(SearchMode::Hybrid).await.note.expect("a note without a model");
    assert!(note.contains("not provisioned"), "{note}");

    s.update().await;
    s.wait_model("downloaded", |m| {
        m.complete && matches!(m.engine, Some(EngineState::Loaded | EngineState::Idle))
    })
    .await;
    s.wait_both_vectors().await;
    assert_eq!(s.loads(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn model_copied_by_hand_is_used() {
    let s = setup("copied");
    s.write_two().await;
    assert_eq!(s.search(SearchMode::Text).await.results.len(), 2);

    s.put_files();
    s.search(SearchMode::Vector).await;
    s.wait_both_vectors().await;
    assert_eq!(s.loads(), 1);
    assert_eq!(s.requests(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn status_does_not_hash() {
    let s = setup("no_hash");
    std::fs::write(s.models.join("model.onnx"), b"wrong").unwrap();
    std::fs::write(s.models.join("tokenizer.json"), b"wrong").unwrap();

    let model = s.model().await;
    assert!(model.complete && model.files.iter().all(|f| f.verified), "{model:?}");
    assert_eq!(model.engine, Some(EngineState::Idle));
    assert_eq!(s.loads(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn status_does_not_read_the_model_again() {
    let s = setup("no_reread");
    s.put_files();
    assert!(s.search(SearchMode::Vector).await.note.is_none());

    let path = s.models.join("model.onnx");
    let modified = std::fs::metadata(&path).unwrap().modified().unwrap();
    std::fs::write(&path, vec![b'x'; 4000]).unwrap();
    let file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
    file.set_modified(modified).unwrap();
    drop(file);

    let model = s.model().await;
    assert!(model.complete, "{model:?}");
    assert_eq!(model.engine, Some(EngineState::Loaded));
}

#[tokio::test(flavor = "multi_thread")]
async fn replaced_file_of_same_size_is_found_at_load() {
    let s = setup("replaced");
    s.put_files();
    std::fs::write(s.models.join("model.onnx"), vec![b'x'; 4000]).unwrap();

    let note = s.search(SearchMode::Vector).await.note.expect("a note");
    assert!(note.contains("embedding engine failed") && note.contains("SHA-256"), "{note}");
    let model = s.model().await;
    assert_eq!(model.engine, Some(EngineState::Failed));
    assert!(model.engine_error.as_deref().unwrap().contains("model.onnx does not match"));
    assert!(!model.files[0].verified && !model.complete, "{model:?}");
    assert_eq!(s.loads(), 0);
    let json = serde_json::to_value(&model).unwrap();
    assert_eq!(json["engine"], "failed");
    assert!(json["engineError"].is_string(), "{json}");
}

#[tokio::test(flavor = "multi_thread")]
async fn engine_that_cannot_load_shows_its_reason() {
    let s = setup("cannot_load");
    s.put_files();
    s.engine.broken.store(true, Ordering::SeqCst);

    for _ in 0..2 {
        let note = s.search(SearchMode::Vector).await.note.expect("a note");
        assert!(note.contains("the loader refused"), "{note}");
    }
    assert_eq!(s.loads(), 1);

    let file = std::fs::OpenOptions::new().write(true).open(s.models.join("model.onnx")).unwrap();
    file.set_modified(std::time::SystemTime::now() - Duration::from_secs(3600)).unwrap();
    drop(file);
    s.search(SearchMode::Vector).await;
    s.search(SearchMode::Vector).await;
    assert_eq!(s.loads(), 2);

    s.update().await;
    s.wait_model("updated", |m| m.download.as_ref().unwrap().phase == "done").await;
    // The job clears the failure just before it is done.
    s.search(SearchMode::Vector).await;
    s.search(SearchMode::Vector).await;
    assert_eq!(s.loads(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn concurrent_searches_load_one_engine() {
    let s = setup("concurrent");
    s.put_files();
    let (open, gate) = mpsc::channel();
    *s.engine.gate.lock().unwrap() = Some(gate);

    let searches: Vec<_> = (0..4)
        .map(|_| {
            let state = Arc::clone(&s.state);
            tokio::spawn(async move { search(&state, SearchMode::Vector).await })
        })
        .collect();
    s.wait_model("loading", |m| m.engine == Some(EngineState::Loading)).await;
    open.send(()).unwrap();
    for running in searches {
        let found = running.await.unwrap();
        assert!(found.note.is_none(), "{:?}", found.note);
    }
    assert_eq!(s.loads(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_engine_is_not_a_document_error() {
    let s = setup("not_a_document");
    s.engine.broken.store(true, Ordering::SeqCst);
    s.write_two().await;
    s.put_files();

    for _ in 0..2 {
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let params = ReindexParams { path: Some("wiki".into()) };
        let done = s.state.reindex(params, Default::default(), tx).await.unwrap();
        assert_eq!(done.roots[0].errors, 0);
    }
    assert_eq!(s.loads(), 1);
    let status = s.state.status().await.unwrap();
    let progress = status.roots[0].reindex.as_ref().unwrap();
    assert_eq!((progress.errors, progress.error.as_deref()), (0, None));
    assert_eq!(status.model.unwrap().engine, Some(EngineState::Failed));
}

#[tokio::test(flavor = "multi_thread")]
async fn progress_uses_the_declared_length() {
    let s = setup("declared");
    std::fs::write(s.models.join("tokenizer.json"), tokenizer_bytes()).unwrap();
    s.web.hold.store(true, Ordering::SeqCst);
    s.update().await;

    let model = s
        .wait_model("half", |m| m.download.as_ref().unwrap().bytes_done == 3000)
        .await;
    let download = model.download.unwrap();
    assert_eq!(download.phase, "downloading");
    // The declared 4000, not the estimated 5000, and the tokenizer that is there.
    assert_eq!(download.bytes_total, 5000);

    s.web.hold.store(false, Ordering::SeqCst);
    s.wait_model("done", |m| m.download.as_ref().unwrap().phase == "done").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn failed_download_then_success() {
    let s = setup("failed_download");
    s.web.broken.store(true, Ordering::SeqCst);
    s.update().await;
    let model = s
        .wait_model("error", |m| m.download.as_ref().unwrap().phase == "error")
        .await;
    let json = serde_json::to_value(&model).unwrap();
    let error = json["download"]["error"].as_str().unwrap();
    assert!(error.contains("model.onnx: the server answered HTTP 500"), "{error}");

    s.web.broken.store(false, Ordering::SeqCst);
    s.update().await;
    let model = s.wait_model("complete", |m| m.download.as_ref().unwrap().phase == "done").await;
    assert!(model.complete);
    assert_eq!(model.download.unwrap().error, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn second_model_update_starts_nothing() {
    let s = setup("second_update");
    s.web.hold.store(true, Ordering::SeqCst);
    s.update().await;
    s.wait_model("half", |m| m.download.as_ref().unwrap().bytes_done == 2000).await;
    s.update().await;
    thread::sleep(Duration::from_millis(200));
    assert_eq!(s.requests(), 1);

    s.web.hold.store(false, Ordering::SeqCst);
    s.wait_model("done", |m| m.download.as_ref().unwrap().phase == "done").await;
    assert_eq!(s.requests(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn model_update_with_everything_there() {
    let s = setup("all_there");
    s.put_files();
    s.update().await;
    let model = s.wait_model("done", |m| m.download.as_ref().unwrap().phase == "done").await;
    assert_eq!(model.download.unwrap().error, None);
    assert_eq!(s.requests(), 0);
}
