//! Model provisioner.
//!
//! Downloads and verifies the configured embedding model files into a local cache directory:
//! [`store`] owns the files of one model and their hash checks, [`download`] gets one file.
//!
//! The bundled manifest (`assets/models.json`) declares all known model entries.
//! The active entry is selected by `ModelConfig.name` + `ModelConfig.precision`
//! (defaults: `gte-multilingual-base` / `int8`).
//!
//! Cache layout:
//! ```text
//! <cache_base>/<name>-<precision>-v<version>/
//!   model.onnx
//!   tokenizer.json
//! ```

mod download;
mod store;

pub use download::{
    download_file, download_file_limited, DownloadLimits, CONNECT_LIMIT, SILENCE_LIMIT,
};
pub use store::{ModelStore, VerifyError};
pub(crate) use store::Stamp;

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::ModelConfig;
use crate::embed::EngineState;
use crate::error::{MnemeError, Result};

// --- manifest types ----------------------------------------------------------

const MANIFEST_BYTES: &[u8] = include_bytes!("../../assets/models.json");

pub const DEFAULT_MODEL_NAME: &str = "gte-multilingual-base";
pub const DEFAULT_PRECISION: &str = "int8";

/// A single file within a model entry.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModelFile {
    pub filename: String,
    pub url: String,
    pub sha256: String,
    pub bytes: u64,
}

/// A single model entry in the manifest.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ModelEntry {
    pub name: String,
    pub precision: String,
    pub version: String,
    pub dims: u32,
    pub files: Vec<ModelFile>,
}

/// Top-level manifest structure.
#[derive(Debug, Deserialize)]
struct Manifest {
    #[allow(dead_code)]
    schema: u32,
    models: Vec<ModelEntry>,
}

// --- status types ------------------------------------------------------------

/// Per-file download/verify status.
#[derive(Debug, Clone, Serialize)]
pub struct ModelFileStatus {
    pub filename: String,
    pub present: bool,
    /// The file is there and no hash check of its present size and time said "wrong". It does
    /// **not** mean that the file was hashed: before the first check every present file counts,
    /// also a truncated one.
    pub verified: bool,
    pub bytes: u64,
}

/// Live model-download progress, from the files (present ones and `.part`) against the lengths that
/// the server declared, else the manifest's estimates. `phase` is `idle`/`downloading`/`verifying`/`done`/`error`.
/// Surfaced on `status.model.download` so the editor can show a progress bar without holding
/// the (now background) `model_update` call open.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadStatus {
    pub phase: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    /// Why the download failed; only with `phase = error`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Overall model status returned by `status()` and `provision()`.
#[derive(Debug, Clone, Serialize)]
pub struct ModelStatus {
    pub name: String,
    pub precision: String,
    pub version: String,
    pub dir: String,
    /// Every file is `verified` (see [`ModelFileStatus::verified`]).
    pub complete: bool,
    pub files: Vec<ModelFileStatus>,
    /// Live download progress when a background `model_update` is in flight (or errored).
    /// `None` from the pure `status()` / `provision()` helpers — the MCP server fills it in.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download: Option<ModelDownloadStatus>,
    /// State of the embedding engine; filled in by the MCP server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engine: Option<EngineState>,
    /// Why the engine failed.
    #[serde(rename = "engineError", skip_serializing_if = "Option::is_none")]
    pub engine_error: Option<String>,
}

// --- public helpers ----------------------------------------------------------

/// Parse and return the bundled manifest.
pub fn manifest() -> Result<Vec<ModelEntry>> {
    let m: Manifest = serde_json::from_slice(MANIFEST_BYTES)
        .map_err(|e| MnemeError::Internal(format!("models.json parse error: {e}")))?;
    Ok(m.models)
}

/// Resolve the local cache base directory.
///
/// If `cfg.path` is Some, use it directly; otherwise fall back to
/// `<os-config-dir>/persephone/data/mneme/models`.
pub fn cache_base(cfg: &ModelConfig) -> Result<PathBuf> {
    if let Some(ref p) = cfg.path {
        return Ok(p.clone());
    }
    dirs::config_dir()
        .map(|d| d.join("persephone").join("data").join("mneme").join("models"))
        .ok_or_else(|| MnemeError::Internal("cannot determine OS config directory".to_string()))
}

/// Resolve the directory for a specific model entry.
pub fn model_dir(cfg: &ModelConfig, entry: &ModelEntry) -> Result<PathBuf> {
    let base = cache_base(cfg)?;
    let dir_name = format!("{}-{}-v{}", entry.name, entry.precision, entry.version);
    Ok(base.join(dir_name))
}

/// Find the target manifest entry matching `cfg.name` + `cfg.precision`.
pub fn target_entry(cfg: &ModelConfig) -> Result<ModelEntry> {
    let name = cfg.name.as_deref().unwrap_or(DEFAULT_MODEL_NAME);
    let precision = cfg.precision.as_deref().unwrap_or(DEFAULT_PRECISION);
    let entries = manifest()?;
    entries
        .into_iter()
        .find(|e| e.name == name && e.precision == precision)
        .ok_or_else(|| {
            MnemeError::Config(format!(
                "no manifest entry for model '{name}' precision '{precision}'"
            ))
        })
}

/// Provision a model entry into `base_dir` (tests).
///
/// Files that are already present and verified are skipped unless `force` is true.
pub fn provision_entry(entry: &ModelEntry, base_dir: &Path, force: bool) -> Result<ModelStatus> {
    let store = ModelStore::new(entry.clone(), base_dir.to_path_buf(), DownloadLimits::default());
    store.provision(force)
}

/// Download and verify the configured model's files into the cache.
pub fn provision(cfg: &ModelConfig, force: bool) -> Result<ModelStatus> {
    ModelStore::for_config(cfg)?.provision(force)
}

/// The on-disk status of the configured model, without reading content (see
/// [`ModelFileStatus::verified`]).
pub fn status(cfg: &ModelConfig) -> Result<ModelStatus> {
    Ok(ModelStore::for_config(cfg)?.status())
}
