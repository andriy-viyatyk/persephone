//! Embedding engine (US-657).
//!
//! Turns text into a normalized 768-dim embedding vector using the ONNX model + tokenizer
//! that the provisioner (US-656) places on disk, via ONNX Runtime (`ort`) on the CPU execution
//! provider. (GPU/DirectML was benchmarked and removed — US-694: for this small int8 model with
//! dynamically-shaped per-document batches, DirectML's per-shape kernel recompilation made it
//! slower than CPU, which int8 inference already runs fast.)
//!
//! This module produces vectors only; [`crate::indexer`] writes them and [`crate::index`] searches
//! them. All inference runs on the one thread of [`worker`].
//!
//! `gte-multilingual-base` is a GTE encoder: sentence embeddings are the **CLS** token of the
//! last hidden state, L2-normalized, with **no** instruction prefix (unlike the E5/Qwen
//! families). The prefix constants below are the single place to change if a future asymmetric
//! model is adopted (D5 upgrade path) — the [`Embedder`] surface does not change.

pub mod worker;

pub use worker::{EmbedHandle, EmbedWorker};

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use ort::execution_providers::CPUExecutionProvider;
use ort::session::{builder::GraphOptimizationLevel, Session};
use ort::value::Tensor;
use serde::Serialize;
use tokenizers::Tokenizer;

use crate::config::Config;
use crate::error::{MnemeError, Result};
use crate::model::{ModelEntry, ModelStore, Stamp, VerifyError};

/// Whether text is a search query or an indexed passage — lets an implementation apply the
/// correct instruction prefix for asymmetric-retrieval models. (gte-multilingual-base treats
/// both the same; see the prefix constants.)
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EmbedKind {
    Query,
    Passage,
}

/// gte-multilingual-base uses no instruction prefix. Centralized so a future prefixed model
/// (e.g. the Qwen3 upgrade in D5) is a one-line change with no API churn.
const QUERY_PREFIX: &str = "";
const PASSAGE_PREFIX: &str = "";

/// Produces normalized embedding vectors. `Send + Sync` so it can live in an `Arc` and be
/// called from `spawn_blocking` (US-658/659).
pub trait Embedder: Send + Sync {
    /// Embed one query string → normalized `Vec<f32>` of length [`Embedder::dims`].
    fn embed_query(&self, text: &str) -> Result<Vec<f32>>;
    /// Embed a batch of passages (chunks) → one normalized vector each.
    fn embed_passages(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>>;
    /// Output dimension (768 for gte-multilingual-base).
    fn dims(&self) -> usize;
    /// Active execution provider, for status/logs (always `"CPU"`).
    fn provider(&self) -> &str;
}

/// ONNX Runtime + HuggingFace-tokenizers implementation of [`Embedder`].
pub struct OnnxEmbedder {
    session: Mutex<Session>,
    tokenizer: Tokenizer,
    dims: usize,
    provider: String,
    /// Input names declared by the model — used to decide whether to feed `token_type_ids`.
    input_names: Vec<String>,
}

impl OnnxEmbedder {
    /// Load the configured model from the provisioner cache and build an inference session.
    ///
    /// Returns [`MnemeError::ModelMissing`] if the model files are not present
    /// (run `mneme model-update` first). Inference always runs on the CPU execution provider.
    pub fn load(cfg: &Config) -> Result<Self> {
        let store = ModelStore::for_config(&cfg.model)?;
        // The provisioner is the source of truth for "is the model present + verified".
        if store.verify().is_err() {
            return Err(MnemeError::ModelMissing(format!(
                "model files missing under {}; run `mneme model-update`",
                store.dir().display()
            )));
        }
        load_entry(store.dir(), store.entry())
    }

    /// Build an embedder from explicit file paths (used by `load` and by tests). The session runs
    /// on the CPU execution provider (US-694 removed the DirectML/GPU path — see the module docs).
    pub fn load_from_files(onnx_path: &Path, tok_path: &Path, dims: usize) -> Result<Self> {
        let mut tokenizer =
            Tokenizer::from_file(tok_path).map_err(|e| MnemeError::Embed(e.to_string()))?;
        // Pad to the longest sequence in each batch so tensor rows align; truncate to the
        // model's max context. Chunks are ~500 tokens, well under the cap.
        configure_tokenizer(&mut tokenizer);

        let session = Session::builder()
            .map_err(embed_err)?
            .with_execution_providers([CPUExecutionProvider::default().build()])
            .map_err(embed_err)?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(embed_err)?
            // Half of the logical processors: embedding runs for long beside the user's work.
            .with_intra_threads(intra_threads())
            .map_err(embed_err)?
            .commit_from_file(onnx_path)
            .map_err(embed_err)?;

        let input_names = session.inputs().iter().map(|i| i.name().to_string()).collect();
        let provider = "CPU".to_string();
        tracing::info!(provider = %provider, dims, "embedding session ready");

        Ok(Self {
            session: Mutex::new(session),
            tokenizer,
            dims,
            provider,
            input_names,
        })
    }

    /// Tokenize + run + pool + normalize a batch. Shared core for both trait methods.
    fn encode(&self, texts: &[&str], kind: EmbedKind) -> Result<Vec<Vec<f32>>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }
        let prefix = match kind {
            EmbedKind::Query => QUERY_PREFIX,
            EmbedKind::Passage => PASSAGE_PREFIX,
        };
        let prefixed: Vec<String> = texts.iter().map(|t| format!("{prefix}{t}")).collect();

        let encodings = self
            .tokenizer
            .encode_batch(prefixed, true)
            .map_err(|e| MnemeError::Embed(e.to_string()))?;

        let batch = encodings.len();
        let seq = encodings.iter().map(|e| e.get_ids().len()).max().unwrap_or(0);
        if seq == 0 {
            return Err(MnemeError::Embed("empty tokenization".to_string()));
        }

        let mut ids = Vec::with_capacity(batch * seq);
        let mut mask = Vec::with_capacity(batch * seq);
        for e in &encodings {
            // Padding strategy guarantees every encoding is already `seq` long.
            ids.extend(e.get_ids().iter().map(|&v| v as i64));
            mask.extend(e.get_attention_mask().iter().map(|&v| v as i64));
        }

        let shape = [batch, seq];
        let ids_t = Tensor::from_array((shape, ids)).map_err(embed_err)?;
        let mask_t = Tensor::from_array((shape, mask.clone())).map_err(embed_err)?;

        let mut session = self.session.lock().unwrap();
        let outputs = if self.input_names.iter().any(|n| n == "token_type_ids") {
            let tt = Tensor::from_array((shape, vec![0i64; batch * seq])).map_err(embed_err)?;
            session
                .run(ort::inputs![
                    "input_ids" => ids_t,
                    "attention_mask" => mask_t,
                    "token_type_ids" => tt,
                ])
                .map_err(embed_err)?
        } else {
            session
                .run(ort::inputs![
                    "input_ids" => ids_t,
                    "attention_mask" => mask_t,
                ])
                .map_err(embed_err)?
        };

        // First output is the last hidden state, shape [batch, seq, dims].
        let (out_shape, data) = outputs[0].try_extract_tensor::<f32>().map_err(embed_err)?;
        let dim = *out_shape.last().ok_or_else(|| {
            MnemeError::Embed("model output has no dimensions".to_string())
        })? as usize;
        if dim != self.dims {
            return Err(MnemeError::Embed(format!(
                "model output dim {dim} != expected {}",
                self.dims
            )));
        }

        let mut out = Vec::with_capacity(batch);
        for b in 0..batch {
            // CLS pooling: token 0 of row b.
            let start = b * seq * dim;
            let mut v = data[start..start + dim].to_vec();
            l2_normalize(&mut v);
            out.push(v);
        }
        Ok(out)
    }
}

impl Embedder for OnnxEmbedder {
    fn embed_query(&self, text: &str) -> Result<Vec<f32>> {
        let mut v = self.encode(&[text], EmbedKind::Query)?;
        v.pop()
            .ok_or_else(|| MnemeError::Embed("no embedding produced".to_string()))
    }

    fn embed_passages(&self, texts: &[&str]) -> Result<Vec<Vec<f32>>> {
        self.encode(texts, EmbedKind::Passage)
    }

    fn dims(&self) -> usize {
        self.dims
    }

    fn provider(&self) -> &str {
        &self.provider
    }
}

fn load_entry(dir: &Path, entry: &ModelEntry) -> Result<OnnxEmbedder> {
    OnnxEmbedder::load_from_files(
        &dir.join("model.onnx"),
        &dir.join("tokenizer.json"),
        entry.dims as usize,
    )
}

/// Builds an engine from the model's folder, after the hash check.
pub type Loader = Arc<dyn Fn(&Path, &ModelEntry) -> Result<Arc<dyn Embedder>> + Send + Sync>;

/// `status.model.engine`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineState {
    Missing,
    Idle,
    Loading,
    Loaded,
    Failed,
}

struct Failure {
    /// The files that failed. `None`: they could not be read, so the next call tries again.
    files: Option<Vec<Stamp>>,
    error: String,
}

impl Failure {
    /// Is there no point in another try with these files?
    fn holds(&self, files: &[Stamp]) -> bool {
        self.files.as_deref() == Some(files)
    }
}

#[derive(Default)]
struct Slot {
    engine: Option<Arc<dyn Embedder>>,
    failed: Option<Failure>,
    busy: bool,
}

/// The process embedder, loaded when it is first needed and the model is there. A failed load is
/// tried again when the files have changed, so a model that arrives is used without a restart.
pub struct LazyEmbedder {
    /// `None`: no manifest entry for the configured model, or a fixed engine.
    store: Option<Arc<ModelStore>>,
    loader: Loader,
    /// Held briefly, never during disk work.
    slot: Mutex<Slot>,
    on_loaded: OnceLock<Box<dyn Fn() + Send + Sync>>,
}

impl LazyEmbedder {
    pub fn new(config: Config) -> Arc<Self> {
        let store = ModelStore::for_config(&config.model)
            .map_err(|e| tracing::warn!("no embedding model: {e}"))
            .ok();
        let loader: Loader = Arc::new(|dir, entry| Ok(Arc::new(load_entry(dir, entry)?) as _));
        Self::build(store, loader, None)
    }

    /// Another model and way to load it (tests).
    pub fn with(store: Arc<ModelStore>, loader: Loader) -> Arc<Self> {
        Self::build(Some(store), loader, None)
    }

    /// An engine that is there from the start, or none for good.
    pub fn fixed(engine: Option<Arc<dyn Embedder>>) -> Arc<Self> {
        let loader: Loader = Arc::new(|_, _| Err(MnemeError::Embed("no loader".into())));
        Self::build(None, loader, engine)
    }

    fn build(
        store: Option<Arc<ModelStore>>,
        loader: Loader,
        engine: Option<Arc<dyn Embedder>>,
    ) -> Arc<Self> {
        Arc::new(Self {
            store,
            loader,
            slot: Mutex::new(Slot { engine, ..Slot::default() }),
            on_loaded: OnceLock::new(),
        })
    }

    fn slot(&self) -> MutexGuard<'_, Slot> {
        self.slot.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn store(&self) -> Option<&Arc<ModelStore>> {
        self.store.as_ref()
    }

    /// The engine, loading it first when its files are there; `None` without a usable model.
    ///
    /// Only the embedding thread calls this, so there is one load at a time and one session
    /// without a lock across the load. A second caller would need such a lock.
    pub fn get(&self) -> Option<Arc<dyn Embedder>> {
        if let Some(engine) = &self.slot().engine {
            return Some(Arc::clone(engine));
        }
        let store = self.store.as_ref()?;
        let files = store.stamps()?;
        {
            let mut slot = self.slot();
            if slot.failed.as_ref().is_some_and(|f| f.holds(&files)) {
                return None;
            }
            slot.busy = true;
        }
        let loaded = match store.verify() {
            Ok(()) => (self.loader)(store.dir(), store.entry()).map_err(|e| Failure {
                files: Some(files),
                error: e.to_string(),
            }),
            Err(e) => Err(Failure {
                files: match e {
                    VerifyError::Mismatch(_) => Some(files),
                    VerifyError::Unreadable(..) => None,
                },
                error: e.to_string(),
            }),
        };
        let mut slot = self.slot();
        slot.busy = false;
        match loaded {
            Ok(engine) => {
                slot.failed = None;
                slot.engine = Some(Arc::clone(&engine));
                drop(slot);
                if let Some(on_loaded) = self.on_loaded.get() {
                    on_loaded();
                }
                Some(engine)
            }
            Err(failure) => {
                tracing::warn!("cannot load the embedding model ({}) — FTS-only", failure.error);
                slot.failed = Some(failure);
                None
            }
        }
    }

    /// Is there an engine, or files that are worth a try? Never loads.
    pub fn usable(&self) -> bool {
        if self.slot().engine.is_some() {
            return true;
        }
        let Some(files) = self.store.as_ref().and_then(|store| store.stamps()) else {
            return false;
        };
        !self.slot().failed.as_ref().is_some_and(|f| f.holds(&files))
    }

    /// The state and, when failed, why. `files` as the caller read them.
    pub(crate) fn state(&self, files: Option<&[Stamp]>) -> (EngineState, Option<String>) {
        let slot = self.slot();
        if slot.engine.is_some() {
            return (EngineState::Loaded, None);
        }
        if slot.busy {
            return (EngineState::Loading, None);
        }
        let Some(files) = files else {
            return (EngineState::Missing, None);
        };
        match &slot.failed {
            Some(f) if f.files.is_none() || f.holds(files) => {
                (EngineState::Failed, Some(f.error.clone()))
            }
            _ => (EngineState::Idle, None),
        }
    }

    /// Forget a failed load, so that the next call tries again.
    pub fn retry(&self) {
        self.slot().failed = None;
    }

    /// Run `f` after a successful load. Only the first one set counts.
    pub fn set_on_loaded(&self, f: impl Fn() + Send + Sync + 'static) {
        let _ = self.on_loaded.set(Box::new(f));
    }
}

// --- pure helpers (unit-testable without a model) --------------------------------------------

fn intra_threads() -> usize {
    std::thread::available_parallelism().map_or(1, |n| (n.get() / 2).max(1))
}

fn embed_err<E: std::fmt::Display>(e: E) -> MnemeError {
    MnemeError::Embed(e.to_string())
}

/// Configure batch-longest padding and truncation to the model's max context.
fn configure_tokenizer(tokenizer: &mut Tokenizer) {
    use tokenizers::{PaddingParams, PaddingStrategy, TruncationParams};
    tokenizer.with_padding(Some(PaddingParams {
        strategy: PaddingStrategy::BatchLongest,
        ..Default::default()
    }));
    let _ = tokenizer.with_truncation(Some(TruncationParams {
        max_length: MAX_SEQ_LEN,
        ..Default::default()
    }));
}

/// Model max context (gte-multilingual-base supports 8192 with NTK RoPE scaling).
const MAX_SEQ_LEN: usize = 8192;

/// L2-normalize in place. A zero vector is left untouched (no NaN).
pub fn l2_normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 0.0 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_unit_norm() {
        let mut v = vec![3.0f32, 4.0];
        l2_normalize(&mut v);
        let norm = (v[0] * v[0] + v[1] * v[1]).sqrt();
        assert!((norm - 1.0).abs() < 1e-6);
        assert!((v[0] - 0.6).abs() < 1e-6);
        assert!((v[1] - 0.8).abs() < 1e-6);
    }

    #[test]
    fn normalize_zero_vector_no_nan() {
        let mut v = vec![0.0f32, 0.0, 0.0];
        l2_normalize(&mut v);
        assert!(v.iter().all(|x| *x == 0.0));
    }
}
