//! The embedding thread and its two lanes.
//!
//! ONNX inference is CPU-bound and serialized behind one model session, so **one thread** owns the
//! [`Embedder`] and serves:
//!
//! - **queries** — every queued one before the next passage batch;
//! - **passages** — one batch of a document. Each indexing worker waits for its reply, so there is at
//!   most one live batch per root and the lane needs no bound.
//!
//! A caller can leave: a search after its limit, an indexing pass when it is cancelled. Its job is
//! skipped. All callers are synchronous (`spawn_blocking` and their own threads), so the handle uses
//! sync channels. Each job asks [`LazyEmbedder`] for the engine, which loads it on the first job
//! that finds the model there (off the `serve` startup path); without one an embed returns
//! `Ok(None)`.

use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use crossbeam_channel::{bounded, unbounded, Receiver, RecvTimeoutError, Sender};
use tokio_util::sync::CancellationToken;

use crate::error::{MnemeError, Result};

use super::{Embedder, EmbedKind, LazyEmbedder};

/// How often a waiting passage caller looks at its token.
const CANCEL_TICK: Duration = Duration::from_millis(50);

type Reply = Result<Option<Vec<Vec<f32>>>>;

/// One unit of work for the worker: embed `texts` as a query or as passages.
struct EmbedJob {
    texts: Vec<String>,
    kind: EmbedKind,
    /// One-shot reply: `Ok(None)` = no model (degrade), `Ok(Some(vecs))` = one vector per text.
    reply: Sender<Reply>,
    /// Cancelled: the caller has left.
    cancel: CancellationToken,
}

/// Owns the worker thread. Held alive for the process; dropping all [`EmbedHandle`]s closes the
/// queues and the thread exits. Kept as a field so the thread isn't detached accidentally.
pub struct EmbedWorker {
    _join: JoinHandle<()>,
}

/// Cloneable submit handle. Shared by the search path and the indexing workers.
#[derive(Clone)]
pub struct EmbedHandle {
    queries: Sender<EmbedJob>,
    passages: Sender<EmbedJob>,
    lazy: Arc<LazyEmbedder>,
}

impl EmbedWorker {
    /// Start the worker, which gets its engine from `lazy`.
    pub fn start(lazy: Arc<LazyEmbedder>) -> (EmbedWorker, EmbedHandle) {
        let (queries, query_jobs) = unbounded::<EmbedJob>();
        let (passages, passage_jobs) = unbounded::<EmbedJob>();
        let engine = Arc::clone(&lazy);
        let join = std::thread::Builder::new()
            .name("mneme-embed".into())
            .spawn(move || worker_loop(&engine, query_jobs, passage_jobs))
            .expect("spawn mneme embed worker");
        (EmbedWorker { _join: join }, EmbedHandle { queries, passages, lazy })
    }

    /// Start the worker with a fixed engine (tests).
    pub fn start_with(embedder: Option<Arc<dyn Embedder>>) -> (EmbedWorker, EmbedHandle) {
        Self::start(LazyEmbedder::fixed(embedder))
    }
}

impl EmbedHandle {
    /// Embed one query, ahead of queued passages. `Ok(None)` = no model (caller falls back to
    /// text). [`MnemeError::EmbedBusy`] after `limit`.
    pub fn embed_query(&self, text: &str, limit: Duration) -> Result<Option<Vec<f32>>> {
        let cancel = CancellationToken::new();
        let rx = submit(&self.queries, vec![text.to_string()], EmbedKind::Query, cancel.clone())?;
        match rx.recv_timeout(limit) {
            Ok(reply) => Ok(reply?.map(|mut v| v.remove(0))),
            Err(RecvTimeoutError::Timeout) => {
                cancel.cancel();
                Err(MnemeError::EmbedBusy)
            }
            Err(RecvTimeoutError::Disconnected) => Err(dropped()),
        }
    }

    /// Embed a batch of passages. `Ok(None)` = no model, or `cancel` was cancelled.
    pub fn embed_passages(
        &self,
        texts: &[&str],
        cancel: &CancellationToken,
    ) -> Result<Option<Vec<Vec<f32>>>> {
        let texts = texts.iter().map(|s| s.to_string()).collect();
        let rx = submit(&self.passages, texts, EmbedKind::Passage, cancel.clone())?;
        loop {
            match rx.recv_timeout(CANCEL_TICK) {
                Ok(reply) => return reply,
                // Also a disconnect: the worker drops the reply of a job that it skips.
                Err(_) if cancel.is_cancelled() => return Ok(None),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return Err(dropped()),
            }
        }
    }

    /// Cheap availability pre-check, without a job: [`LazyEmbedder::usable`].
    pub fn available(&self) -> bool {
        self.lazy.usable()
    }

    pub(crate) fn lazy(&self) -> &Arc<LazyEmbedder> {
        &self.lazy
    }
}

fn submit(
    lane: &Sender<EmbedJob>,
    texts: Vec<String>,
    kind: EmbedKind,
    cancel: CancellationToken,
) -> Result<Receiver<Reply>> {
    let (reply, rx) = bounded(1);
    lane.send(EmbedJob { texts, kind, reply, cancel })
        .map_err(|_| MnemeError::Embed("embed worker stopped".into()))?;
    Ok(rx)
}

fn dropped() -> MnemeError {
    MnemeError::Embed("embed worker dropped the reply".into())
}

fn worker_loop(lazy: &LazyEmbedder, queries: Receiver<EmbedJob>, passages: Receiver<EmbedJob>) {
    let serve = |job: EmbedJob| {
        // Skipped before the engine is asked for: a job that nobody waits for loads nothing.
        if job.cancel.is_cancelled() {
            return;
        }
        run_job(lazy.get().as_deref(), job);
    };

    loop {
        // All queued queries first.
        let mut served = false;
        while let Ok(job) = queries.try_recv() {
            serve(job);
            served = true;
        }
        if served {
            continue;
        }
        // No query pending: block until either lane has work.
        crossbeam_channel::select! {
            recv(queries) -> msg => match msg {
                Ok(job) => serve(job),
                Err(_) => break, // all handles dropped → shut down
            },
            recv(passages) -> msg => match msg {
                Ok(job) => serve(job),
                Err(_) => break,
            },
        }
    }
}

fn run_job(emb: Option<&dyn Embedder>, job: EmbedJob) {
    let result = match emb {
        None => Ok(None), // no model — callers degrade to FTS / skip embedding
        Some(e) => match job.kind {
            EmbedKind::Query => e.embed_query(&job.texts[0]).map(|v| Some(vec![v])),
            EmbedKind::Passage => {
                let refs: Vec<&str> = job.texts.iter().map(String::as_str).collect();
                e.embed_passages(&refs).map(Some)
            }
        },
    };
    let _ = job.reply.send(result); // the caller may have left
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const LIMIT: Duration = Duration::from_secs(10);

    /// A fake embedder that records call order and sleeps, so the priority/backpressure
    /// behaviour is observable without a real ONNX model.
    struct SleepyEmbedder {
        order: Arc<std::sync::Mutex<Vec<String>>>,
        started: Arc<AtomicUsize>,
        sleep: Duration,
    }

    impl Embedder for SleepyEmbedder {
        fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
            self.started.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(self.sleep);
            self.order.lock().unwrap().push(text.to_string());
            Ok(vec![0.0; 768])
        }
        fn embed_passages(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
            self.started.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(self.sleep);
            self.order.lock().unwrap().push(texts.join(","));
            Ok(texts.iter().map(|_| vec![0.0; 768]).collect())
        }
        fn dims(&self) -> usize {
            768
        }
        fn provider(&self) -> &str {
            "sleepy"
        }
    }

    fn sleepy(sleep_ms: u64) -> (Arc<SleepyEmbedder>, Arc<std::sync::Mutex<Vec<String>>>) {
        let order = Arc::new(std::sync::Mutex::new(Vec::new()));
        let emb = Arc::new(SleepyEmbedder {
            order: Arc::clone(&order),
            started: Arc::new(AtomicUsize::new(0)),
            sleep: Duration::from_millis(sleep_ms),
        });
        (emb, order)
    }

    #[test]
    fn queries_go_before_queued_passages() {
        let (emb, order) = sleepy(40);
        let (_w, h) = EmbedWorker::start_with(Some(emb as Arc<dyn Embedder>));

        // Flood the bulk lane from a background thread; once the worker picks up the first bulk
        // job (and is busy in its 40 ms sleep), enqueue an interactive job. It must run before
        // the remaining bulk jobs.
        let hb = h.clone();
        let bulk = std::thread::spawn(move || {
            for i in 0..6 {
                let _ = hb.embed_passages(&[&format!("bulk{i}")], &CancellationToken::new());
            }
        });
        std::thread::sleep(Duration::from_millis(10)); // let the first bulk job start
        h.embed_query("INTERACTIVE", LIMIT).unwrap();
        bulk.join().unwrap();

        let log = order.lock().unwrap().clone();
        let interactive_pos = log.iter().position(|s| s == "INTERACTIVE").unwrap();
        let last_bulk_pos = log.iter().rposition(|s| s.starts_with("bulk")).unwrap();
        // The interactive job jumped ahead of at least some still-queued bulk jobs.
        assert!(
            interactive_pos < last_bulk_pos,
            "interactive should preempt queued bulk: {log:?}"
        );
    }

    #[test]
    fn no_model_returns_none() {
        let (_w, h) = EmbedWorker::start_with(None);
        assert_eq!(h.embed_query("x", LIMIT).unwrap(), None);
        assert_eq!(h.embed_passages(&["a", "b"], &CancellationToken::new()).unwrap(), None);
        assert!(!h.available());
    }

    #[test]
    fn a_model_that_arrives_is_used() {
        use crate::model::{DownloadLimits, ModelEntry, ModelFile, ModelStore};
        use sha2::{Digest, Sha256};

        let dir = std::env::temp_dir().join(format!("mneme-arrives-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let entry = ModelEntry {
            name: "test".into(),
            precision: "int8".into(),
            version: "1".into(),
            dims: 768,
            files: vec![ModelFile {
                filename: "model.onnx".into(),
                url: String::new(),
                sha256: hex::encode(Sha256::digest(b"model")),
                bytes: 5,
            }],
        };
        let store = ModelStore::new(entry, dir.clone(), DownloadLimits::default());
        let (engine, _order) = sleepy(0);
        let loader: super::super::Loader = Arc::new(move |_, _| Ok(engine.clone() as _));
        let (_w, h) = EmbedWorker::start(LazyEmbedder::with(store, loader));

        assert_eq!(h.embed_query("x", LIMIT).unwrap(), None);
        assert!(!h.available());
        std::fs::write(dir.join("model.onnx"), b"model").unwrap();
        assert!(h.available());
        assert!(h.embed_query("x", LIMIT).unwrap().is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn passages_roundtrip_through_worker() {
        let (emb, _order) = sleepy(0);
        let (_w, h) = EmbedWorker::start_with(Some(emb as Arc<dyn Embedder>));
        let out = h.embed_passages(&["a", "b", "c"], &CancellationToken::new()).unwrap().unwrap();
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].len(), 768);
        assert!(h.available());
    }

    #[test]
    fn query_wait_is_limited_and_the_job_is_skipped() {
        let (emb, order) = sleepy(300);
        let (_w, h) = EmbedWorker::start_with(Some(emb as Arc<dyn Embedder>));
        let busy = h.clone();
        let batch = std::thread::spawn(move || busy.embed_passages(&["batch"], &CancellationToken::new()));
        std::thread::sleep(Duration::from_millis(50)); // let the batch start

        let late = h.embed_query("LATE", Duration::from_millis(20));
        assert!(matches!(late, Err(MnemeError::EmbedBusy)), "{late:?}");
        batch.join().unwrap().unwrap();
        h.embed_query("NEXT", LIMIT).unwrap();
        assert_eq!(*order.lock().unwrap(), ["batch", "NEXT"]);
    }
}
