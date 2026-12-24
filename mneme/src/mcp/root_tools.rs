//! The tools that manage roots and their indexes. They work in every root state.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

use crate::error::{MnemeError, Result};
use crate::index::RootIndex;
use crate::indexer::ReindexProgress;
use crate::roots::{Root, RootStateKind};
use crate::store::address::{check_segment, ScopeAddress};

use super::last_known::Read;
use super::params::*;
use super::results::*;
use super::{blocking, ServerState};

impl ServerState {
    pub async fn list_roots(self: &Arc<Self>) -> Result<ListRootsResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let roots = st.roots.all();
            Ok(ListRootsResult {
                roots: roots
                    .iter()
                    .map(|r| {
                        let (state, error) = r.state();
                        RootInfo {
                            name: r.name().to_string(),
                            folder: r.config().folder.display().to_string(),
                            state: state.as_str().to_string(),
                            error,
                        }
                    })
                    .collect(),
            })
        })
        .await
    }

    pub async fn add_root(self: &Arc<Self>, p: AddRootParams) -> Result<AddRootResult> {
        let st = Arc::clone(self);
        blocking(move || {
            // The root's thread indexes it in the **background**: a real wiki holds thousands of
            // docs and a synchronous pass would outrun the MCP request timeout. Progress is
            // observable via `status.roots[].reindex`.
            let cfg = st.roots.add(PathBuf::from(&p.folder), p.name)?.config();
            Ok(AddRootResult {
                name: cfg.name,
                folder: cfg.folder.display().to_string(),
            })
        })
        .await
    }

    pub async fn remove_root(self: &Arc<Self>, p: RemoveRootParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || st.roots.remove(&p.root)).await
    }

    /// Read or update a root's `include`/`ignore` filters. With both omitted this is a pure
    /// read; otherwise the given list(s) replace the filter(s), are saved to `mneme.toml` and
    /// the root is indexed again in the background.
    pub async fn root_config(self: &Arc<Self>, p: RootConfigParams) -> Result<RootConfigResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let cfg = if p.include.is_none() && p.ignore.is_none() {
                st.roots.get(&p.root)?.config()
            } else {
                st.roots.set_filters(&p.root, p.include, p.ignore)?
            };
            Ok(RootConfigResult {
                name: cfg.name,
                folder: cfg.folder.display().to_string(),
                include: cfg.include,
                ignore: cfg.ignore,
            })
        })
        .await
    }

    /// Ask one or all roots for an indexing pass and wait for it (cancellable). Runs off the async runtime;
    /// `cancel` (the MCP request's `ct`) stops it cleanly mid-pass, and each progress snapshot
    /// is streamed on `progress_tx` as `(root, snapshot)` for the adapter to forward as an MCP
    /// `notifications/progress`. A root that is not ready is opened first. Returns the per-root
    /// stats.
    pub async fn reindex(
        self: &Arc<Self>,
        p: ReindexParams,
        cancel: CancellationToken,
        progress_tx: UnboundedSender<(String, ReindexProgress)>,
    ) -> Result<ReindexResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let named = p.path.is_some();
            let targets: Vec<String> = match p.path.as_deref() {
                Some(path) => vec![ScopeAddress::parse(path)?.root],
                None => st.roots.all().iter().map(|r| r.name().to_string()).collect(),
            };
            let mut roots = Vec::new();
            for name in targets {
                let tx = progress_tx.clone();
                let root_name = name.clone();
                let result = st.roots.reindex(&name, cancel.clone(), move |pr| {
                    let _ = tx.send((root_name.clone(), pr.clone()));
                });
                let (s, error) = match result {
                    Ok(stats) => (stats, None),
                    Err(e) if named => return Err(e),
                    Err(e) => (Default::default(), Some(e.to_string())),
                };
                roots.push(ReindexRoot {
                    name,
                    scanned: s.scanned,
                    indexed: s.indexed,
                    refreshed: s.refreshed,
                    skipped: s.skipped,
                    vectorized: s.vectorized,
                    deleted: s.deleted,
                    errors: s.errors,
                    error,
                });
            }
            Ok(ReindexResult { roots })
        })
        .await
    }

    pub async fn status(self: &Arc<Self>) -> Result<StatusResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let mut rows = Vec::new();
            let mut asks: Vec<(u64, Read<Inventory>)> = Vec::new();
            let mut asked = Vec::new();
            for root in st.roots.all() {
                let mut row = status_row(&root);
                if root.state().0 == RootStateKind::Ready {
                    if let Ok(index) = root.index() {
                        asked.push(rows.len());
                        row.index_path = index.db_path().display().to_string();
                        asks.push((root.id, Box::new(move || read_inventory(index))));
                    }
                }
                rows.push(row);
            }
            let answers = st.inventory.refresh(asks, ROOT_READ_LIMIT);
            for (at, answer) in asked.into_iter().zip(answers) {
                match answer {
                    Some(Ok(counts)) => counts.fill(&mut rows[at]),
                    Some(Err(e)) => rows[at].error = Some(e),
                    // Never answered: zeros, as for a root that is not ready.
                    None => {}
                }
            }
            Ok(StatusResult { roots: rows, model: st.model_status() })
        })
        .await
    }

    pub async fn index_delete(self: &Arc<Self>, p: IndexDeleteParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || {
            let active_id = crate::index::path::model_id(&st.model);
            // Ignoring case: on Windows another spelling is the same folder.
            if p.model_id.eq_ignore_ascii_case(&active_id) && p.schema_ver == crate::index::schema::SCHEMA_VERSION {
                return Err(MnemeError::Internal(
                    "refusing to delete the active index DB; switch model/schema first".to_string(),
                ));
            }
            // The model id is one folder name below `.mneme`.
            let id = &p.model_id;
            if id.is_empty() || id.contains(['/', '\\']) || check_segment(id).is_err() {
                return Err(MnemeError::Internal(format!("invalid modelId: {id}")));
            }
            let folder = st.roots.get(&p.root)?.folder()?;
            let db_file = folder
                .join(".mneme")
                .join(&p.model_id)
                .join(format!("index-v{}.db", p.schema_ver));
            if db_file.exists() {
                std::fs::remove_file(&db_file)?;
                for ext in ["-wal", "-shm"] {
                    let sib = db_file.with_file_name(format!("index-v{}.db{ext}", p.schema_ver));
                    let _ = std::fs::remove_file(sib);
                }
            }
            Ok(())
        })
        .await
    }
}

/// Longest wait of `status` for the databases of all roots together.
const ROOT_READ_LIMIT: Duration = Duration::from_secs(1);

/// What `status` reads from a root's database and its file, or why it cannot.
pub(super) type Inventory = std::result::Result<Counts, String>;

#[derive(Clone)]
pub(super) struct Counts {
    doc_count: usize,
    model: String,
    precision: String,
    schema_ver: u32,
    index_bytes: u64,
}

impl Counts {
    fn fill(self, row: &mut StatusRoot) {
        row.doc_count = self.doc_count;
        row.model = self.model;
        row.precision = self.precision;
        row.schema_ver = self.schema_ver;
        row.index_bytes = self.index_bytes;
    }
}

/// Takes the index, so that it is dropped before the result is stored.
fn read_inventory(index: Arc<RootIndex>) -> Inventory {
    let (doc_count, meta) = index
        .read(|db| -> Result<_> { Ok((db.doc_count()?, db.meta()?)) })
        .map_err(|e| e.to_string())?;
    Ok(Counts {
        doc_count,
        model: meta.model,
        precision: meta.precision,
        schema_ver: meta.schema_version,
        index_bytes: std::fs::metadata(index.db_path()).map(|m| m.len()).unwrap_or(0),
    })
}

/// One `status` row, from memory.
fn status_row(root: &Root) -> StatusRoot {
    let (state, error) = root.state();
    StatusRoot {
        name: root.name().to_string(),
        folder: root.config().folder.display().to_string(),
        state: state.as_str().to_string(),
        error,
        doc_count: 0,
        model: String::new(),
        precision: String::new(),
        schema_ver: 0,
        index_path: String::new(),
        index_bytes: 0,
        reindex: root.progress().map(ReindexProgressDto::from),
    }
}
