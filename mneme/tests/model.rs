//! Hermetic tests for the model provisioner (US-656).
//!
//! All network activity is replaced by a local `tiny_http` fixture server started on an
//! OS-assigned port (127.0.0.1:0). No real model files are downloaded; the test blobs are
//! small in-memory byte sequences.

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};
use tiny_http::{Header, Response, Server};

use persephone_mneme::config::ModelConfig;
use persephone_mneme::error::MnemeError;
use persephone_mneme::model::{
    download_file_limited, manifest, model_dir, provision_entry, DownloadLimits,
    ModelEntry, ModelFile,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Unique temp dir per test, rooted at CARGO_TARGET_TMPDIR.
fn test_dir(name: &str) -> PathBuf {
    let base = PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("us656");
    let dir = base.join(name);
    std::fs::create_dir_all(&dir).expect("create test dir");
    dir
}

/// SHA-256 of a byte slice, as lowercase hex.
fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

/// A minimal HTTP fixture entry: the blob to serve and the port the server is on.
struct Fixture {
    port: u16,
    #[allow(dead_code)]
    blob: Arc<Vec<u8>>,
}

/// Spawn a `tiny_http` server on 127.0.0.1:0.
///
/// Each request is handled in a background thread:
/// - If the `Range` header is present and the server is configured to honour it,
///   respond 206 with the sliced blob.
/// - Otherwise respond 200 with the full blob.
///
/// `honour_range`: pass `true` for 206-resumption tests, `false` to simulate servers
/// that ignore Range (returns 200 full content).
///
/// The server shuts down once `shutdown_tx` is dropped.
fn spawn_fixture(blob: Vec<u8>, honour_range: bool) -> (Fixture, std::sync::mpsc::Sender<()>) {
    let server = Server::http("127.0.0.1:0").expect("bind fixture server");
    let port = server.server_addr().to_ip().unwrap().port();
    let blob = Arc::new(blob);
    let blob_srv = Arc::clone(&blob);
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    thread::spawn(move || {
        for req in server.incoming_requests() {
            // Check if a Range header is present.
            let range_start: Option<u64> = if honour_range {
                req.headers()
                    .iter()
                    .find(|h| h.field.equiv("Range"))
                    .and_then(|h| {
                        // "bytes=<start>-"
                        let val = h.value.as_str();
                        val.strip_prefix("bytes=")
                            .and_then(|s| s.trim_end_matches('-').parse::<u64>().ok())
                    })
            } else {
                None
            };

            if let Some(start) = range_start {
                let start = start as usize;
                let slice = if start < blob_srv.len() {
                    blob_srv[start..].to_vec()
                } else {
                    Vec::new()
                };
                let len = slice.len();
                let total = blob_srv.len();
                let content_range = format!("bytes {start}-{}/{total}", total.saturating_sub(1));
                let resp = Response::from_data(slice)
                    .with_status_code(206)
                    .with_header(
                        Header::from_bytes(b"Content-Range", content_range.as_bytes()).unwrap(),
                    )
                    .with_header(
                        Header::from_bytes(b"Content-Length", len.to_string().as_bytes()).unwrap(),
                    );
                let _ = req.respond(resp);
            } else {
                let data = blob_srv.as_ref().clone();
                let len = data.len();
                let resp = Response::from_data(data).with_header(
                    Header::from_bytes(b"Content-Length", len.to_string().as_bytes()).unwrap(),
                );
                let _ = req.respond(resp);
            }

            // Stop after shutdown signal.
            if rx.try_recv().is_ok() {
                break;
            }
        }
    });
    (Fixture { port, blob }, tx)
}

/// Build a synthetic `ModelEntry` with one file pointed at `http://127.0.0.1:<port>/file`.
fn make_entry(port: u16, blob: &[u8]) -> ModelEntry {
    ModelEntry {
        name: "test-model".to_string(),
        precision: "int8".to_string(),
        version: "1".to_string(),
        dims: 4,
        files: vec![ModelFile {
            filename: "model.bin".to_string(),
            url: format!("http://127.0.0.1:{port}/model.bin"),
            sha256: sha256_hex(blob),
            bytes: blob.len() as u64,
        }],
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/// 1. Fresh download — serve a blob, verify sha256, no `.part` remains.
#[test]
fn test_fresh_download() {
    let blob = b"hello model world".to_vec();
    let (fixture, _tx) = spawn_fixture(blob.clone(), false);
    let dir = test_dir("fresh");
    let dest = dir.join("model.bin");
    let sha = sha256_hex(&blob);

    download_file_limited(
        &format!("http://127.0.0.1:{}/model.bin", fixture.port),
        &dest,
        &sha,
        blob.len() as u64,
        &DownloadLimits::default(),
    )
    .expect("download should succeed");

    assert!(dest.exists(), "dest file must exist");
    let got = std::fs::read(&dest).unwrap();
    assert_eq!(got, blob);
    let part = dir.join("model.bin.part");
    assert!(!part.exists(), ".part must be cleaned up");
}

/// 2. SHA-256 mismatch — expect `MnemeError::Checksum`, no final file, no `.part`.
#[test]
fn test_sha256_mismatch() {
    let blob = b"real content".to_vec();
    let (fixture, _tx) = spawn_fixture(blob.clone(), false);
    let dir = test_dir("mismatch");
    let dest = dir.join("model.bin");
    let wrong_sha = "0".repeat(64);

    let result = download_file_limited(
        &format!("http://127.0.0.1:{}/model.bin", fixture.port),
        &dest,
        &wrong_sha,
        blob.len() as u64,
        &DownloadLimits::default(),
    );
    assert!(
        matches!(result, Err(MnemeError::Checksum { .. })),
        "expected Checksum error, got: {result:?}"
    );
    assert!(!dest.exists(), "final file must not exist on mismatch");
    let part = dir.join("model.bin.part");
    assert!(!part.exists(), ".part must be cleaned up on mismatch");
}

/// 3. Resume 206 — pre-write partial `.part`, serve remainder via Range=206.
#[test]
fn test_resume_206() {
    let blob: Vec<u8> = (0u8..=200).collect();
    let (fixture, _tx) = spawn_fixture(blob.clone(), true); // honour Range
    let dir = test_dir("resume206");
    let dest = dir.join("model.bin");
    let sha = sha256_hex(&blob);
    let split = 50;

    // Write the first `split` bytes as .part
    let part_path = dir.join("model.bin.part");
    std::fs::write(&part_path, &blob[..split]).unwrap();

    download_file_limited(
        &format!("http://127.0.0.1:{}/model.bin", fixture.port),
        &dest,
        &sha,
        blob.len() as u64,
        &DownloadLimits::default(),
    )
    .expect("resume download should succeed");

    assert!(dest.exists());
    let got = std::fs::read(&dest).unwrap();
    assert_eq!(got, blob);
    assert!(!part_path.exists(), ".part cleaned up after resume");
}

/// 4. Server ignores Range (returns 200 full content) — restarts cleanly.
#[test]
fn test_server_ignores_range_200() {
    let blob: Vec<u8> = (0u8..=100).collect();
    let (fixture, _tx) = spawn_fixture(blob.clone(), false); // does NOT honour Range
    let dir = test_dir("ignore_range");
    let dest = dir.join("model.bin");
    let sha = sha256_hex(&blob);

    // Pre-write a stale .part to simulate an interrupted download.
    let part_path = dir.join("model.bin.part");
    std::fs::write(&part_path, b"stale junk").unwrap();

    download_file_limited(
        &format!("http://127.0.0.1:{}/model.bin", fixture.port),
        &dest,
        &sha,
        blob.len() as u64,
        &DownloadLimits::default(),
    )
    .expect("should succeed even when server ignores Range");

    let got = std::fs::read(&dest).unwrap();
    assert_eq!(got, blob);
    assert!(!part_path.exists());
}

/// 5. Already present + verified — provision is a no-op (no HTTP request is made).
#[test]
fn test_already_present_no_op() {
    let blob = b"verified content".to_vec();
    let sha = sha256_hex(&blob);
    let dir = test_dir("already_present");

    // Write the blob directly (simulating a prior download).
    let dest = dir.join("model.bin");
    std::fs::write(&dest, &blob).unwrap();

    // Point entry at a non-listening port — if provision tries to connect, it will fail.
    let entry = ModelEntry {
        name: "test-model".to_string(),
        precision: "int8".to_string(),
        version: "1".to_string(),
        dims: 4,
        files: vec![ModelFile {
            filename: "model.bin".to_string(),
            url: "http://127.0.0.1:1/model.bin".to_string(), // nothing listening
            sha256: sha.clone(),
            bytes: blob.len() as u64,
        }],
    };

    let status = provision_entry(&entry, &dir, false).expect("provision should be no-op");
    assert!(status.complete, "should be complete");
    assert!(status.files[0].verified);
    // Final file is still the original content.
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

/// 6. Force re-download — files present, `force=true` → re-downloads.
#[test]
fn test_force_redownload() {
    let blob = b"fresh content".to_vec();
    let (fixture, _tx) = spawn_fixture(blob.clone(), false);
    let dir = test_dir("force");
    let entry = make_entry(fixture.port, &blob);
    let dest = dir.join("model.bin");

    // Write a wrong file first.
    std::fs::write(&dest, b"stale").unwrap();

    let status = provision_entry(&entry, &dir, true).expect("force provision should succeed");
    assert!(status.complete);
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

/// 7. Offline path override — `cfg.model.path` pointing at dir with verified files.
#[test]
fn test_offline_path_override() {
    let blob = b"offline model bytes".to_vec();
    let sha = sha256_hex(&blob);

    // Build a fake cache dir with the file already present.
    let cache_base = test_dir("offline_cache");
    let entry_dir = cache_base.join("test-model-int8-v1");
    std::fs::create_dir_all(&entry_dir).unwrap();
    std::fs::write(entry_dir.join("model.bin"), &blob).unwrap();

    // ModelConfig pointing path at cache_base.
    let cfg = ModelConfig {
        name: Some("test-model".to_string()),
        precision: Some("int8".to_string()),
        path: Some(cache_base.clone()),
    };

    // Use provision_entry directly (target_entry would look in manifest, not needed here).
    let entry = ModelEntry {
        name: "test-model".to_string(),
        precision: "int8".to_string(),
        version: "1".to_string(),
        dims: 4,
        files: vec![ModelFile {
            filename: "model.bin".to_string(),
            url: "http://127.0.0.1:1/model.bin".to_string(), // non-listening
            sha256: sha.clone(),
            bytes: blob.len() as u64,
        }],
    };
    let dir = model_dir(&cfg, &entry).unwrap();
    let status = provision_entry(&entry, &dir, false).expect("offline provision should succeed");
    assert!(status.complete, "offline dir with valid file must be complete");
}

/// 8. Manifest parses — `manifest()` returns the expected entry.
#[test]
fn test_manifest_parses() {
    let entries = manifest().expect("manifest() must parse");
    assert!(
        !entries.is_empty(),
        "manifest must contain at least one entry"
    );
    let first = &entries[0];
    assert_eq!(first.name, "gte-multilingual-base");
    assert_eq!(first.precision, "int8");
    assert!(!first.files.is_empty());
}

/// 9. Manifest consistency — every entry has ≥1 file, model IDs unique.
#[test]
fn test_manifest_consistency() {
    let entries = manifest().expect("manifest() must parse");
    let mut seen = std::collections::HashSet::new();
    for e in &entries {
        assert!(!e.files.is_empty(), "entry '{}' has no files", e.name);
        let id = format!("{}-{}", e.name, e.precision);
        assert!(seen.insert(id.clone()), "duplicate model id: {id}");
    }
}

/// 10. Cache base and model dir resolve correctly with defaults.
#[test]
fn test_cache_base_and_model_dir() {
    let cfg = ModelConfig {
        name: None,
        precision: None,
        path: None,
    };
    // Should not error (requires OS config dir).
    let base = persephone_mneme::model::cache_base(&cfg);
    assert!(base.is_ok(), "cache_base with defaults must resolve");

    // With explicit path override.
    let tmp = test_dir("cache_base");
    let cfg2 = ModelConfig {
        name: None,
        precision: None,
        path: Some(tmp.clone()),
    };
    let base2 = persephone_mneme::model::cache_base(&cfg2).unwrap();
    assert_eq!(base2, tmp);
}

// ---------------------------------------------------------------------------
// Helper used in test_resume_206: verify we can write a partial .part and that
// the hasher from reading it matches the prefix.
// ---------------------------------------------------------------------------

/// Sanity-check that sha256 of prefix bytes matches what the hasher accumulates.
#[test]
fn test_partial_sha256_accumulation() {
    let full = b"abcdefghijklmnop".to_vec();
    let prefix = &full[..8];
    let rest = &full[8..];

    let mut h = Sha256::new();
    h.update(prefix);
    h.update(rest);
    let combined = hex::encode(h.finalize());

    let direct = sha256_hex(&full);
    assert_eq!(combined, direct, "incremental sha256 must match direct");
}

// ---------------------------------------------------------------------------
// Scripted server: one answer per connection, so that a test can cut, stall or lie.
// ---------------------------------------------------------------------------

enum Step {
    Send(Vec<u8>),
    Pause(Duration),
}

/// Longest wait of a test for a download to return.
const CALL_LIMIT: Duration = Duration::from_secs(20);

/// Serve `answers` in order on a loopback port; after the last one the port is closed. The
/// channel gets the request head of each connection.
fn scripted(answers: Vec<Vec<Step>>) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind scripted server");
    let url = format!("http://{}/model.bin", listener.local_addr().unwrap());
    let (seen, requests) = mpsc::channel();
    thread::spawn(move || {
        for steps in answers {
            let Ok((mut stream, _)) = listener.accept() else { return };
            let seen = seen.clone();
            thread::spawn(move || {
                stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                stream.set_write_timeout(Some(Duration::from_secs(5))).unwrap();
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && matches!(stream.read(&mut byte), Ok(1)) {
                    head.push(byte[0]);
                }
                let _ = seen.send(String::from_utf8_lossy(&head).to_ascii_lowercase());
                for step in steps {
                    match step {
                        // The client may have left.
                        Step::Send(bytes) => drop(stream.write_all(&bytes)),
                        Step::Pause(time) => thread::sleep(time),
                    }
                }
            });
        }
    });
    (url, requests)
}

fn head(status: &str, headers: &[String]) -> Step {
    let mut head = format!("HTTP/1.1 {status}\r\nConnection: close\r\n");
    for header in headers {
        head.push_str(header);
        head.push_str("\r\n");
    }
    head.push_str("\r\n");
    Step::Send(head.into_bytes())
}

fn length(bytes: usize) -> String {
    format!("Content-Length: {bytes}")
}

/// A whole 200 answer.
fn ok(body: &[u8]) -> Vec<Step> {
    vec![head("200 OK", &[length(body.len())]), Step::Send(body.to_vec())]
}

/// A 206 answer with `blob[from..]`.
fn partial(blob: &[u8], from: usize) -> Vec<Step> {
    let range = format!("Content-Range: bytes {from}-{}/{}", blob.len() - 1, blob.len());
    vec![
        head("206 Partial Content", &[length(blob.len() - from), range]),
        Step::Send(blob[from..].to_vec()),
    ]
}

/// Run a call on its own thread, so that one that hangs fails the test.
fn limited<T: Send + 'static>(call: impl FnOnce() -> T + Send + 'static) -> T {
    let (done, result) = mpsc::channel();
    thread::spawn(move || done.send(call()));
    result.recv_timeout(CALL_LIMIT).expect("the call did not return")
}

fn fetch(url: &str, dest: &Path, blob: &[u8], estimate: u64) -> Result<(), MnemeError> {
    let (url, dest, sha) = (url.to_string(), dest.to_path_buf(), sha256_hex(blob));
    limited(move || download_file_limited(&url, &dest, &sha, estimate, &DownloadLimits::default()))
}

/// An empty folder for one test and the paths of its file and `.part`.
fn fresh(name: &str) -> (PathBuf, PathBuf) {
    let dir = test_dir(name);
    let _ = std::fs::remove_dir_all(&dir);
    let dir = test_dir(name);
    (dir.join("model.bin"), dir.join("model.bin.part"))
}

fn blob() -> Vec<u8> {
    (0..4000u32).map(|i| (i % 251) as u8).collect()
}

/// Nothing listens here.
const CLOSED: &str = "http://127.0.0.1:1/model.bin";

#[test]
fn complete_part_is_renamed_without_a_request() {
    let blob = blob();
    let (dest, part) = fresh("complete_part");
    std::fs::write(&part, &blob).unwrap();

    fetch(CLOSED, &dest, &blob, 4000).expect("no request is needed");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
    assert!(!part.exists());
}

#[test]
fn range_not_satisfiable_starts_again() {
    let blob = blob();
    let (dest, part) = fresh("range_416");
    std::fs::write(&part, vec![7u8; 5000]).unwrap();
    let refusal = vec![head("416 Range Not Satisfiable", &[length(0)])];
    let (url, requests) = scripted(vec![refusal, ok(&blob)]);

    fetch(&url, &dest, &blob, 4000).expect("416 starts again");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
    assert!(requests.recv_timeout(CALL_LIMIT).unwrap().contains("range: bytes=5000-"));
    assert!(!requests.recv_timeout(CALL_LIMIT).unwrap().contains("range:"));
}

#[test]
fn wrong_content_range_starts_again() {
    let blob = blob();
    let (dest, part) = fresh("content_range");
    std::fs::write(&part, &blob[..1000]).unwrap();
    let (url, _requests) = scripted(vec![partial(&blob, 0), ok(&blob)]);

    fetch(&url, &dest, &blob, 4000).expect("a 206 from another start is not appended");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

#[test]
fn early_close_keeps_part_and_says_so() {
    let blob = blob();
    let (dest, part) = fresh("early_close");
    let cut = vec![head("200 OK", &[length(4000)]), Step::Send(blob[..2000].to_vec())];
    let (url, _requests) = scripted(vec![cut, partial(&blob, 2000)]);

    let error = fetch(&url, &dest, &blob, 4000).unwrap_err().to_string();
    assert!(error.contains("the download stopped after 2000 of 4000 bytes"), "{error}");
    assert!(error.contains("Try again to continue"), "{error}");
    assert_eq!(std::fs::metadata(&part).unwrap().len(), 2000);

    fetch(&url, &dest, &blob, 4000).expect("resumes");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

#[test]
fn unknown_length_short_body_is_deleted() {
    let blob = blob();
    let (dest, part) = fresh("unknown_short");
    let short = vec![head("200 OK", &[]), Step::Send(blob[..2000].to_vec())];
    let (url, _requests) = scripted(vec![short, ok(&blob)]);

    let result = fetch(&url, &dest, &blob, 4000);
    assert!(matches!(result, Err(MnemeError::Checksum { .. })), "{result:?}");
    assert!(!part.exists() && !dest.exists());
    fetch(&url, &dest, &blob, 4000).expect("starts from 0");
}

#[test]
fn declared_length_above_twice_the_estimate_is_refused() {
    let blob = blob();
    let (dest, part) = fresh("too_long_declared");
    let (url, _requests) = scripted(vec![ok(&vec![1u8; 12_000])]);

    let error = fetch(&url, &dest, &blob, 4000).unwrap_err().to_string();
    assert!(error.contains("declares 12000 bytes, more than 8000"), "{error}");
    assert!(!part.exists() && !dest.exists());
}

#[test]
fn endless_body_is_cut_off() {
    let blob = blob();
    let (dest, part) = fresh("endless");
    let endless = vec![head("200 OK", &[]), Step::Send(vec![1u8; 100_000])];
    let (url, _requests) = scripted(vec![endless]);

    let error = fetch(&url, &dest, &blob, 4000).unwrap_err().to_string();
    assert!(error.contains("more than 8000 bytes"), "{error}");
    assert!(!part.exists() && !dest.exists());
}

#[cfg(windows)]
#[test]
fn refused_rename_keeps_part() {
    use std::os::windows::fs::OpenOptionsExt;

    let blob = blob();
    let (dest, part) = fresh("refused_rename");
    std::fs::write(&dest, b"bad").unwrap();
    let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&dest).unwrap();
    let (url, _requests) = scripted(vec![ok(&blob)]);

    let error = fetch(&url, &dest, &blob, 4000).unwrap_err().to_string();
    assert_eq!(std::fs::read(&part).unwrap(), blob, "{error}");
    drop(held);
    assert_eq!(std::fs::read(&dest).unwrap(), b"bad");

    fetch(CLOSED, &dest, &blob, 4000).expect("the complete .part needs no request");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

#[test]
fn wrong_estimate_still_succeeds() {
    let blob = blob();
    for (name, estimate) in [("estimate_low", 2100), ("estimate_high", 400_000)] {
        let (dest, _part) = fresh(name);
        let (url, _requests) = scripted(vec![ok(&blob)]);
        fetch(&url, &dest, &blob, estimate).expect(name);
        assert_eq!(std::fs::read(&dest).unwrap(), blob);
    }
}

#[test]
fn wrong_hash_then_success() {
    let blob = blob();
    let (dest, part) = fresh("wrong_hash");
    let (url, _requests) = scripted(vec![ok(&vec![9u8; 4000]), ok(&blob)]);

    let result = fetch(&url, &dest, &blob, 4000);
    assert!(matches!(result, Err(MnemeError::Checksum { .. })), "{result:?}");
    assert!(!part.exists() && !dest.exists());
    fetch(&url, &dest, &blob, 4000).expect("the next try");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

// ---------------------------------------------------------------------------
// Silence limits, shortened.
// ---------------------------------------------------------------------------

fn fetch_within(url: &str, dest: &Path, blob: &[u8], silence: u64) -> Result<(), MnemeError> {
    let (url, dest, sha) = (url.to_string(), dest.to_path_buf(), sha256_hex(blob));
    let limits =
        DownloadLimits { silence: Duration::from_millis(silence), ..DownloadLimits::default() };
    limited(move || download_file_limited(&url, &dest, &sha, 4000, &limits))
}

/// Far longer than the limits of these tests.
const SILENT: Step = Step::Pause(Duration::from_secs(8));

#[test]
fn silent_answer_fails() {
    let (dest, part) = fresh("silent_answer");
    let (url, _requests) = scripted(vec![vec![SILENT]]);

    let started = Instant::now();
    let error = fetch_within(&url, &dest, &blob(), 300).unwrap_err().to_string();
    assert!(error.contains("no data for 0.3 s"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(!part.exists() && !dest.exists());
}

#[test]
fn silent_body_fails_and_resumes() {
    let blob = blob();
    let (dest, part) = fresh("silent_body");
    let stall = vec![head("200 OK", &[length(4000)]), Step::Send(blob[..2000].to_vec()), SILENT];
    let (url, _requests) = scripted(vec![stall, partial(&blob, 2000)]);

    let error = fetch_within(&url, &dest, &blob, 300).unwrap_err().to_string();
    assert!(error.contains("stopped after 2000 of 4000 bytes (no data for 0.3 s)"), "{error}");
    assert_eq!(std::fs::metadata(&part).unwrap().len(), 2000);

    fetch_within(&url, &dest, &blob, 300).expect("resumes");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}

#[test]
fn slow_but_never_silent_body_succeeds() {
    let blob = blob();
    let (dest, _part) = fresh("slow_body");
    let mut steps = vec![head("200 OK", &[length(4000)])];
    for piece in blob.chunks(200) {
        steps.push(Step::Pause(Duration::from_millis(100)));
        steps.push(Step::Send(piece.to_vec()));
    }
    let (url, _requests) = scripted(vec![steps]);

    // Twenty pauses: the whole body takes four times the limit.
    fetch_within(&url, &dest, &blob, 500).expect("no single silent period reaches the limit");
    assert_eq!(std::fs::read(&dest).unwrap(), blob);
}
