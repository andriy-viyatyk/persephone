//! One model file: request, resume, verify, rename.
//!
//! The bytes go to `<file>.part`, and the file gets its name only when the SHA-256 of the finished
//! `.part` is the pinned one. Every failure leaves a state from which the next try succeeds: the
//! `.part` is kept while its bytes can be continued, and deleted when they cannot.

use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use sha2::{Digest, Sha256};
use ureq::config::Config;
use ureq::http::Response;
use ureq::unversioned::resolver::DefaultResolver;
use ureq::unversioned::transport::{
    Buffers, ConnectionDetails, Connector, DefaultConnector, NextTimeout, Transport,
};
use ureq::{Agent, Body, Timeout};

use crate::error::{MnemeError, Result};
use crate::store::replace::rename_retry;

/// Longest wait for a name to resolve and for a TCP connection.
pub const CONNECT_LIMIT: Duration = Duration::from_secs(30);
/// Longest time without a byte: in the TLS handshake, before the answer and within the body.
pub const SILENCE_LIMIT: Duration = Duration::from_secs(30);

const BLOCK: usize = 64 * 1024;

#[derive(Debug, Clone, Copy)]
pub struct DownloadLimits {
    pub connect: Duration,
    pub silence: Duration,
}

impl Default for DownloadLimits {
    fn default() -> Self {
        Self { connect: CONNECT_LIMIT, silence: SILENCE_LIMIT }
    }
}

/// What a running download tells `status`.
#[derive(Default)]
pub(super) struct Live {
    /// The file that is worked on.
    pub(super) current: Option<String>,
    /// Lengths that the server declared, by file name.
    pub(super) declared: HashMap<String, u64>,
    /// A hash check runs.
    pub(super) verifying: bool,
}

pub(super) fn lock(live: &Mutex<Live>) -> MutexGuard<'_, Live> {
    live.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The in-progress download beside a destination (`model.onnx` → `model.onnx.part`).
pub(super) fn part_path(dest: &Path) -> PathBuf {
    let mut path = dest.as_os_str().to_owned();
    path.push(".part");
    PathBuf::from(path)
}

pub(super) fn hash_file(path: &Path) -> io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut block = vec![0u8; BLOCK];
    loop {
        match file.read(&mut block) {
            Ok(0) => return Ok(hex::encode(hasher.finalize())),
            Ok(n) => hasher.update(&block[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
}

/// Download one file to `dest_path`, continuing a `.part` that is there. `estimated_bytes` only
/// bounds what is accepted (twice that); the hash alone decides whether the file is right.
pub fn download_file(
    url: &str,
    dest_path: &Path,
    expected_sha256: &str,
    estimated_bytes: u64,
) -> Result<()> {
    let limits = DownloadLimits::default();
    download_file_limited(url, dest_path, expected_sha256, estimated_bytes, &limits)
}

/// [`download_file`] with other limits (tests).
pub fn download_file_limited(
    url: &str,
    dest_path: &Path,
    expected_sha256: &str,
    estimated_bytes: u64,
    limits: &DownloadLimits,
) -> Result<()> {
    fetch(url, dest_path, expected_sha256, estimated_bytes, limits, &Mutex::default())
}

pub(super) fn fetch(
    url: &str,
    dest: &Path,
    sha256: &str,
    estimate: u64,
    limits: &DownloadLimits,
    live: &Mutex<Live>,
) -> Result<()> {
    let name = dest
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| dest.display().to_string());
    lock(live).current = Some(name.clone());
    let part = part_path(dest);
    let cap = estimate.saturating_mul(2);
    let mut have = match std::fs::metadata(&part) {
        Ok(meta) => meta.len(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => 0,
        Err(e) => return Err(e.into()),
    };
    // A download that was complete but not moved into place needs no request.
    if have > 0 && verify_part(&part, live)? == sha256 {
        return install(&name, &part, dest);
    }

    let agent = agent(limits);
    // Repeats only after it has deleted a `.part` with bytes, so at most once.
    let (response, declared) = loop {
        let mut request = agent.get(url);
        if have > 0 {
            request = request.header("Range", format!("bytes={have}-"));
        }
        let response = request.call().map_err(|e| {
            MnemeError::Download(format!("GET {url}: {}", reason(&e, limits)))
        })?;
        let status = response.status().as_u16();
        tracing::debug!(status, url, have, "HTTP response");
        let range = content_range(&response);
        let length = response.body().content_length();
        match status {
            200 => {
                have = 0;
                break (response, length);
            }
            206 if have > 0 && range.is_some_and(|(start, _)| start == have) => {
                let total = range.and_then(|(_, total)| total);
                let declared = total.or(length.map(|rest| have.saturating_add(rest)));
                break (response, declared);
            }
            206 | 416 if have > 0 => {
                std::fs::remove_file(&part)?;
                have = 0;
            }
            _ => {
                return Err(MnemeError::Download(format!(
                    "{name}: the server answered HTTP {status}"
                )))
            }
        }
    };

    if let Some(declared) = declared {
        if declared > cap {
            return Err(MnemeError::Download(format!(
                "{name}: the server declares {declared} bytes, more than {cap}"
            )));
        }
        lock(live).declared.insert(name.clone(), declared);
    }

    let stopped = |have: u64, why: String| {
        let of = declared.map_or_else(|| "an unknown number of".to_string(), |d| d.to_string());
        MnemeError::Download(format!(
            "{name}: the download stopped after {have} of {of} bytes ({why}). Try again to continue."
        ))
    };
    let cannot_write = |e: io::Error| MnemeError::Download(format!("{name}: cannot write: {e}"));
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(have > 0)
        .truncate(have == 0)
        .open(&part)
        .map_err(cannot_write)?;
    let limit = declared.unwrap_or(cap);
    let mut reader = response.into_body().into_reader();
    let mut block = vec![0u8; BLOCK];
    loop {
        let n = match reader.read(&mut block) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => {
                let why = match e.get_ref().and_then(|inner| inner.downcast_ref::<ureq::Error>()) {
                    Some(inner) => reason(inner, limits),
                    None => e.to_string(),
                };
                return Err(stopped(have, why));
            }
        };
        if have.saturating_add(n as u64) > limit {
            drop(file);
            std::fs::remove_file(&part)?;
            return Err(MnemeError::Download(format!(
                "{name}: the server sent more than {limit} bytes"
            )));
        }
        file.write_all(&block[..n]).map_err(cannot_write)?;
        have += n as u64;
    }
    drop(file);
    if declared.is_some_and(|d| have < d) {
        return Err(stopped(have, "the connection ended early".to_string()));
    }

    let got = verify_part(&part, live)?;
    if got != sha256 {
        std::fs::remove_file(&part)?;
        return Err(MnemeError::Checksum { file: name, expected: sha256.to_string(), got });
    }
    install(&name, &part, dest)
}

fn verify_part(part: &Path, live: &Mutex<Live>) -> io::Result<String> {
    lock(live).verifying = true;
    let hash = hash_file(part);
    lock(live).verifying = false;
    hash
}

fn install(name: &str, part: &Path, dest: &Path) -> Result<()> {
    rename_retry(part, dest).map_err(|e| {
        MnemeError::Download(format!(
            "{name}: downloaded and checked, but cannot be moved into place \
             (another program has the file open): {e}"
        ))
    })?;
    tracing::info!(path = %dest.display(), "model file downloaded and verified");
    Ok(())
}

/// Start and total of a `Content-Range: bytes <start>-<end>/<total>` header.
fn content_range(response: &Response<Body>) -> Option<(u64, Option<u64>)> {
    let value = response.headers().get("content-range")?.to_str().ok()?;
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let start = range.split_once('-')?.0.trim().parse().ok()?;
    Some((start, total.trim().parse().ok()))
}

fn reason(error: &ureq::Error, limits: &DownloadLimits) -> String {
    match error {
        ureq::Error::Timeout(phase) if !matches!(phase, Timeout::Resolve | Timeout::Connect) => {
            format!("no data for {} s", limits.silence.as_secs_f64())
        }
        other => other.to_string(),
    }
}

fn agent(limits: &DownloadLimits) -> Agent {
    // No other ureq timeout: `timeout_recv_response` would also cap the whole body.
    let config = Config::builder()
        .http_status_as_error(false)
        .timeout_resolve(Some(limits.connect))
        .timeout_connect(Some(limits.connect))
        .build();
    let connector = DefaultConnector::new().chain(SilenceCap(limits.silence));
    Agent::with_parts(config, connector, DefaultResolver::default())
}

/// Limits every single wait on a connection, which ureq's timeouts cannot say: theirs cover whole
/// phases. It is outside TLS, so the handshake has the limit too, and every redirect hop gets it.
#[derive(Debug)]
struct SilenceCap(Duration);

impl<In: Transport> Connector<In> for SilenceCap {
    type Out = Capped<In>;

    fn connect(
        &self,
        _details: &ConnectionDetails,
        chained: Option<In>,
    ) -> std::result::Result<Option<Self::Out>, ureq::Error> {
        Ok(chained.map(|transport| Capped(transport, self.0)))
    }
}

#[derive(Debug)]
struct Capped<T>(T, Duration);

impl<T> Capped<T> {
    fn cap(&self, mut timeout: NextTimeout) -> NextTimeout {
        timeout.after = timeout.after.min(self.1.into());
        timeout
    }
}

impl<T: Transport> Transport for Capped<T> {
    fn buffers(&mut self) -> &mut dyn Buffers {
        self.0.buffers()
    }

    fn transmit_output(
        &mut self,
        amount: usize,
        timeout: NextTimeout,
    ) -> std::result::Result<(), ureq::Error> {
        let timeout = self.cap(timeout);
        self.0.transmit_output(amount, timeout)
    }

    fn await_input(&mut self, timeout: NextTimeout) -> std::result::Result<bool, ureq::Error> {
        let timeout = self.cap(timeout);
        self.0.await_input(timeout)
    }

    fn is_open(&mut self) -> bool {
        self.0.is_open()
    }

    fn is_tls(&self) -> bool {
        self.0.is_tls()
    }
}
