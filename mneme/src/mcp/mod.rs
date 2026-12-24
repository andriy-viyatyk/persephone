//! MCP server — the sole interface (EPIC-032 D9/D10). Exposes the MCP tool surface and
//! `mneme://` resources over **Streamable HTTP**, bound to loopback. `search` serves text /
//! vector / hybrid modes (US-657/658); `reindex` is a cancellable, progress-emitting job
//! driven through [`Roots`] (US-659) — query embeds run at interactive priority on the
//! shared worker, reads use each root's connection pool. Resource subscriptions (US-670) are
//! advertised and emitted: the watcher derives changed `mneme://{root}/{path}` URIs and an async
//! fan-out task pushes `resources/updated` / `resources/list_changed` to subscribed sessions (see
//! [`subscriptions`]).
//!
//! The tool *logic* lives on [`ServerState`] as plain async methods (callable directly in
//! tests, no HTTP); [`server::MnemeServer`] is the thin rmcp adapter. Every fs/SQLite call runs
//! inside `spawn_blocking`, and a `std::sync::Mutex` guard is never held across `.await`
//! (acquired inside the blocking closure, dropped before it returns). The tools that manage roots
//! are in [`root_tools`].

pub mod params;
pub mod results;
mod root_tools;
mod server;
pub mod subscriptions;

pub use server::{serve, MnemeServer};

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use self::subscriptions::{SubscriptionRegistry, WatchEvent, WatchNotifier};
use tokio::sync::mpsc::UnboundedReceiver;
use std::time::SystemTime;

use base64::Engine;
use tokio_util::sync::CancellationToken;

use crate::config::{Config, ModelConfig};
use crate::embed::{EmbedHandle, EmbedWorker, LazyEmbedder};
use crate::error::{MnemeError, Result};
use crate::index::{RootIndex, SearchFilter};
use crate::indexer::single_doc_index;
use crate::markdown::parse_document;
use crate::roots::{Root, Roots, RootsMode, RootsOptions, Timing};
use crate::store::address::{DocAddress, ScopeAddress};
use crate::store::grep::{GrepOptions, GrepResult, OutputMode};
use crate::store::text::{decode_text, Decoded};
use crate::store::{pick_lines, Changed, DocumentStore};

use params::*;
use results::*;

/// Shared, process-wide server state — constructed once at `serve` start and cloned (as an
/// `Arc`) into each per-session handler. The roots, their indexes and watchers belong to
/// [`Roots`].
pub struct ServerState {
    roots: Arc<Roots>,
    store: DocumentStore,
    model: ModelConfig,
    /// Submit handle for the single embedding worker (US-659) — query embeds (interactive) and
    /// the serving single-doc index path go through it. `embed_query`/`embed_passages` return
    /// `None` when no model is provisioned → callers degrade to FTS.
    embed: EmbedHandle,
    /// Tracks the single background model-download job so `model_update` returns immediately
    /// and `status.model.download` can report progress.
    model_job: Arc<ModelJob>,
    /// Resource-subscription registry (US-670). Shared across all per-session handlers and the
    /// watcher fan-out task; maps a session id → its peer + subscribed URIs.
    subscriptions: Arc<SubscriptionRegistry>,
    /// Monotonic session-id source — each `MnemeServer` (one per MCP session) claims one in `new`.
    next_session: AtomicU64,
    /// Receiver end of the watcher→fan-out channel; claimed once by `spawn_fanout` at serve start.
    watch_rx: Mutex<Option<UnboundedReceiver<WatchEvent>>>,
}

/// Background model-download job state. `run_lock` serializes downloads; `in_flight` gates a second
/// `model_update` (coalesce — don't start a parallel download) and drives the `downloading`
/// phase; `errored` flips on a failed provision so `status` can show `download.phase = error`.
#[derive(Default)]
struct ModelJob {
    run_lock: Mutex<()>,
    in_flight: AtomicBool,
    errored: AtomicBool,
}

/// A resource body to hand back to MCP — text or base64 blob — kept rmcp-type-free so
/// [`ServerState`] stays decoupled from the SDK (the adapter wraps it).
pub enum ResourceBody {
    Text(String),
    Blob(String),
}

/// What `read_doc` produced — the `server.rs` adapter maps each arm to MCP tool content. Kept
/// rmcp-type-free so [`ServerState`] stays decoupled from the SDK.
pub enum ReadOutcome {
    /// UTF-8 text file: content + parsed frontmatter (the historical `read` behavior).
    Text(ReadResult),
    /// A vision-supported image: base64 bytes + MIME + a short human note. The agent *sees* it.
    Image {
        base64: String,
        mime: &'static str,
        note: String,
    },
    /// Non-displayable binary (PDF/zip/office), a text in another encoding, or an oversized
    /// image: a typed notice, no bytes.
    Binary { note: String },
}

impl ServerState {
    /// Open the roots (each on its own thread) with their watchers and startup pass. A root
    /// that cannot be served does not fail the start.
    pub fn new(cfg: Config, config_path: PathBuf) -> Result<Arc<Self>> {
        Self::with_timing(cfg, config_path, Timing::default())
    }

    /// [`ServerState::new`] with other intervals (tests).
    pub fn with_timing(mut cfg: Config, config_path: PathBuf, timing: Timing) -> Result<Arc<Self>> {
        let roots = std::mem::take(&mut cfg.roots);
        let model = cfg.model.clone();
        let embed = EmbedWorker::start(LazyEmbedder::new(cfg));
        // Wire the watcher's resource-change fan-out (US-670): the watcher sends changed URIs on
        // this channel; `spawn_fanout` drains it into the subscription registry at serve start.
        let (notifier, watch_rx) = WatchNotifier::new();
        let roots = Roots::open(RootsOptions {
            config_path: Some(config_path),
            roots,
            model: model.clone(),
            mode: RootsMode::Serve,
            timing,
            embed,
            notifier: Some(notifier),
        });
        let embed = roots.embed_handle();
        Ok(Arc::new(Self {
            store: DocumentStore::new(Arc::clone(&roots)),
            roots,
            model,
            embed,
            model_job: Arc::new(ModelJob::default()),
            subscriptions: Arc::new(SubscriptionRegistry::default()),
            next_session: AtomicU64::new(0),
            watch_rx: Mutex::new(Some(watch_rx)),
        }))
    }

    /// Claim a unique session id for a new `MnemeServer` (one per MCP session).
    pub fn next_session_id(&self) -> u64 {
        self.next_session.fetch_add(1, Ordering::Relaxed)
    }

    /// The shared resource-subscription registry (US-670).
    pub fn subscriptions(&self) -> Arc<SubscriptionRegistry> {
        Arc::clone(&self.subscriptions)
    }

    /// Spawn the watcher→subscriber fan-out task (US-670). Idempotent: the receiver is taken once;
    /// subsequent calls are no-ops. Must run inside the tokio runtime (called from `serve`).
    pub fn spawn_fanout(self: &Arc<Self>) {
        let Some(mut rx) = self.watch_rx.lock().unwrap().take() else {
            return;
        };
        let subs = Arc::clone(&self.subscriptions);
        tokio::spawn(async move {
            while let Some(ev) = rx.recv().await {
                match ev {
                    WatchEvent::Updated(uri) => subs.notify_updated(&uri).await,
                    WatchEvent::ListChanged => subs.notify_list_changed().await,
                }
            }
        });
    }

    /// Build the full model status (`status()` + live download progress derived from the
    /// background job state). Used by `status` and `model_update`.
    fn build_model_status(&self) -> Option<crate::model::ModelStatus> {
        let mut ms = crate::model::status(&self.model).ok()?;
        let in_flight = self.model_job.in_flight.load(Ordering::SeqCst);
        let errored = self.model_job.errored.load(Ordering::SeqCst);
        ms.download = crate::model::download_progress(&self.model, in_flight, errored).ok();
        Some(ms)
    }

    // --- file-like tools ---------------------------------------------------------------------

    pub async fn read_doc(self: &Arc<Self>, p: ReadParams) -> Result<ReadOutcome> {
        let st = Arc::clone(self);
        blocking(move || {
            let (file, bytes) = st.store.read_file(&DocAddress::parse(&p.path)?)?;
            let rel = &file.rel;
            let decoded = decode_text(&bytes);

            // Any UTF-8 text, also .svg/.mmd/.html/.json.
            if let Decoded::Utf8(full) = decoded {
                let md = std::fs::metadata(&file.abs).ok();
                let birthtime = md.as_ref().and_then(|m| m.created().ok());
                let mtime = md
                    .as_ref()
                    .and_then(|m| m.modified().ok())
                    .unwrap_or_else(SystemTime::now);
                let parsed = parse_document(&file_stem(rel), full, birthtime, mtime);
                return Ok(ReadOutcome::Text(ReadResult {
                    content: pick_lines(full, p.offset, p.limit),
                    frontmatter: Frontmatter {
                        title: parsed.meta.title,
                        tags: parsed.meta.tags,
                        created: parsed.meta.created,
                        verified: parsed.meta.verified,
                    },
                }));
            }

            // A vision-supported image within the cap → image block; else a typed notice.
            let kb = bytes.len().div_ceil(1024);
            match image_mime(rel) {
                Some(mime) if bytes.len() <= MAX_INLINE_IMAGE_BYTES => Ok(ReadOutcome::Image {
                    base64: base64::engine::general_purpose::STANDARD.encode(&bytes),
                    mime,
                    note: format!("{rel} ({mime}, {kb} KB)"),
                }),
                Some(mime) => Ok(ReadOutcome::Binary {
                    note: format!(
                        "<image too large to inline: {rel} {kb} KB ({mime}); read it via the UI>"
                    ),
                }),
                None if decoded == Decoded::OtherEncoding => Ok(ReadOutcome::Binary {
                    note: format!(
                        "<not UTF-8 text: {rel} {kb} KB — another encoding; read does not show it and edit does not change it>"
                    ),
                }),
                None => Ok(ReadOutcome::Binary {
                    note: format!("<binary file: {rel} {kb} KB — not displayable as text>"),
                }),
            }
        })
        .await
    }

    pub async fn write_doc(self: &Arc<Self>, p: WriteParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || {
            let written = st.store.write(&DocAddress::parse(&p.path)?, p.content.as_bytes())?;
            index_if_indexable(&st, &written)
        })
        .await
    }

    pub async fn edit_doc(self: &Arc<Self>, p: EditParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || {
            let address = DocAddress::parse(&p.path)?;
            let edited = st.store.edit(&address, &p.old_string, &p.new_string, p.replace_all)?;
            index_if_indexable(&st, &edited)
        })
        .await
    }

    /// Delete a file **or** a folder (recursive). A file drops its one index row; a folder runs a
    /// scoped reconcile, which drops every row whose file is gone, also after a partial delete.
    pub async fn delete_doc(self: &Arc<Self>, p: DeleteParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || {
            let (gone, result) = st.store.delete(&DocAddress::parse(&p.path)?)?;
            let followed = if gone.was_dir {
                reconcile_root_now(&st, gone.root.name())
            } else if let (true, Ok(index)) = (result.is_ok(), gone.root.index()) {
                index.writer().delete_document(&gone.rel)
            } else {
                Ok(())
            };
            result.and(followed)
        })
        .await
    }

    /// Create an empty folder (`mkdir`). Folders are not indexed, so there's no index follow-up;
    /// the directory-aware `tree` surfaces it immediately.
    pub async fn mkdir(self: &Arc<Self>, p: MkdirParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || st.store.mkdir(&DocAddress::parse(&p.path)?)).await
    }

    /// Move/rename a file or folder (also covers DnD move + extension change). A file in the same
    /// root moves its one index row; a folder or a move between roots runs a scoped reconcile.
    pub async fn rename(self: &Arc<Self>, p: RenameParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || {
            let (from, to) = st
                .store
                .rename(&DocAddress::parse(&p.from)?, &DocAddress::parse(&p.to)?)?;
            let same_root = from.root.name() == to.root.name();
            if to.abs.is_dir() || !same_root {
                reconcile_root_now(&st, from.root.name())?;
                if !same_root {
                    reconcile_root_now(&st, to.root.name())?;
                }
            } else {
                if let Ok(index) = from.root.index() {
                    index.writer().delete_document(&from.rel)?;
                }
                // A moved link is not indexed, as the walk does not follow one.
                if !to.abs.is_symlink() {
                    index_if_indexable(&st, &to)?;
                }
            }
            Ok(())
        })
        .await
    }

    /// Write a binary file from base64 bytes (`upload`). Stored + listable; binary is not part of
    /// the index set.
    pub async fn upload(self: &Arc<Self>, p: UploadParams) -> Result<()> {
        let st = Arc::clone(self);
        blocking(move || {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(p.content_base64.as_bytes())
                .map_err(|e| MnemeError::Internal(format!("invalid base64: {e}")))?;
            st.store.write(&DocAddress::parse(&p.path)?, &bytes)?;
            Ok(())
        })
        .await
    }

    pub async fn glob(self: &Arc<Self>, p: GlobParams) -> Result<GlobResult> {
        let st = Arc::clone(self);
        blocking(move || {
            Ok(GlobResult {
                matches: st.store.glob(&p.pattern, p.path.as_deref())?,
            })
        })
        .await
    }

    pub async fn grep(self: &Arc<Self>, p: GrepParams) -> Result<serde_json::Value> {
        let st = Arc::clone(self);
        blocking(move || {
            let output_mode = match p.output_mode {
                GrepOutputMode::FilesWithMatches => OutputMode::FilesWithMatches,
                GrepOutputMode::Content => OutputMode::Content,
                GrepOutputMode::Count => OutputMode::Count,
            };
            let line_numbers = p.line_numbers.unwrap_or(true);
            let opts = GrepOptions {
                ignore_case: p.ignore_case,
                context: p.context,
                output_mode,
                line_numbers,
            };

            // Optional metadata pre-filter: when tags/dateRange are given, restrict the scan to
            // documents the index says match. These come from `.md` frontmatter, so non-`.md`
            // indexed files (a future `ext` capability) are excluded — same limitation as
            // `search`. Without these filters there is no index round-trip.
            let allowed = if !p.tags.is_empty() || p.date_range.is_some() {
                let (roots, subtree_prefix, named) = scope(&st, p.path.as_deref())?;
                let filter = SearchFilter {
                    subtree: non_empty(subtree_prefix),
                    tags: p.tags.clone(),
                    exclude_tags: Vec::new(),
                    created_from: p.date_range.as_ref().and_then(|d| d.from.clone()),
                    created_to: p.date_range.as_ref().and_then(|d| d.to.clone()),
                };
                let (found, _) = query_roots(roots, named, |root, index| {
                    let rels = index.read(|db| db.docs_matching(&filter))?;
                    Ok(rels.into_iter().map(|rel| format!("{}/{rel}", root.name())).collect::<Vec<_>>())
                })?;
                Some(found.into_iter().flatten().collect::<HashSet<_>>())
            } else {
                None
            };

            let result = st.store.grep(&p.pattern, p.path.as_deref(), &opts)?;
            let result = match allowed {
                Some(set) => filter_grep_result(result, &set),
                None => result,
            };
            Ok(grep_to_json(result, line_numbers))
        })
        .await
    }

    // --- semantic / views --------------------------------------------------------------------

    pub async fn search(self: &Arc<Self>, p: SearchParams) -> Result<SearchResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let top_k = p.top_k.unwrap_or(5);
            let (roots, subtree_prefix, named) = scope(&st, p.subtree.as_deref())?;
            let filter = SearchFilter {
                subtree: non_empty(subtree_prefix),
                tags: p.tags.clone(),
                exclude_tags: p.exclude_tags.clone(),
                created_from: p.date_range.as_ref().and_then(|d| d.from.clone()),
                created_to: p.date_range.as_ref().and_then(|d| d.to.clone()),
            };

            // Embed the query for vector/hybrid at interactive priority (preempts bulk reindex
            // embeds on the worker). `None` (no model) → degrade to text.
            let query_vec = match p.mode {
                SearchMode::Text => None,
                SearchMode::Vector | SearchMode::Hybrid => st.embed.embed_query(&p.query)?,
            };

            // Effective lane: requested mode, but fall back to text when there's no embedder.
            let lane = match (&p.mode, &query_vec) {
                (SearchMode::Vector, Some(_)) => Lane::Vector,
                (SearchMode::Hybrid, Some(_)) => Lane::Hybrid,
                _ => Lane::Text,
            };

            let (found, not_searched) = query_roots(roots, named, |_, h| {
                // Pooled read — runs concurrently with any in-flight reindex writer.
                match lane {
                    Lane::Text => h.read(|db| db.search_text(&p.query, &filter, top_k)),
                    Lane::Vector => h.read(|db| {
                        db.search_vector(query_vec.as_ref().unwrap(), &filter, top_k)
                    }),
                    Lane::Hybrid => h.read(|db| {
                        db.search_hybrid(&p.query, query_vec.as_ref().unwrap(), &filter, top_k)
                    }),
                }
            })?;
            let mut hits: Vec<_> = found.into_iter().flatten().collect();

            // Cross-root sort by the lane's scalar: text/vector lower-is-better, hybrid higher.
            match lane {
                Lane::Hybrid => hits.sort_by(|a, b| {
                    b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal)
                }),
                Lane::Text | Lane::Vector => hits.sort_by(|a, b| {
                    a.score.partial_cmp(&b.score).unwrap_or(std::cmp::Ordering::Equal)
                }),
            }
            hits.truncate(top_k);

            let results = hits
                .into_iter()
                .map(|h| SearchHit {
                    uri: h.address,
                    title: h.title,
                    tags: h.tags,
                    snippet: h.snippet,
                    score: h.score,
                })
                .collect();
            // Only note a degrade when the user asked for vector/hybrid but no model was available.
            let mut notes = Vec::new();
            if let (SearchMode::Vector | SearchMode::Hybrid, None) = (&p.mode, &query_vec) {
                notes.push(
                    "embedding model not provisioned (run model_update); returned text-mode results"
                        .to_string(),
                );
            }
            if !not_searched.is_empty() {
                notes.push(format!("not searched: {}", not_searched.join("; ")));
            }
            let note = non_empty(notes.join("; "));
            Ok(SearchResult { results, note })
        })
        .await
    }

    pub async fn tree(self: &Arc<Self>, p: TreeParams) -> Result<TreeResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let addrs = st.store.list(p.path.as_deref())?;
            let dirs = st.store.list_dirs(p.path.as_deref())?;
            // Cap on the absolute depth (slash count) to emit. `depth` is relative to the requested
            // `path`, so add the path's own depth as the base; `None` = unbounded (full subtree).
            // NOTE: we still list the whole subtree and filter here — fine for the local store; a
            // future remote/Azure backend should push this limit into `store.list` to enumerate
            // shallowly instead.
            // Counted on the normalized address, not on the caller's spelling.
            let base = match p.path.as_deref() {
                Some(path) => {
                    let (root, rel) = st.store.scope(&ScopeAddress::parse(path)?)?;
                    let scope = ScopeAddress { root: root.name().to_string(), rel };
                    scope.to_string().matches('/').count()
                }
                None => 0,
            };
            let max_depth = p.depth.map(|d| base + d);
            // BTreeMap iterates keys sorted → DFS pre-order (a dir sorts before its children).
            let mut nodes: BTreeMap<String, bool> = BTreeMap::new();
            // Real directories first (incl. empty ones the file paths can't reveal), then files;
            // a file's intermediate path segments only fill gaps a real dir didn't already cover.
            for dir in &dirs {
                nodes.insert(dir.clone(), true);
            }
            for addr in &addrs {
                let segs: Vec<&str> = addr.split('/').collect();
                for i in 1..segs.len() {
                    nodes.entry(segs[..i].join("/")).or_insert(true);
                }
                nodes.insert(addr.clone(), false);
            }
            let entries = nodes
                .into_iter()
                .filter_map(|(path, is_dir)| {
                    let depth = path.matches('/').count();
                    if max_depth.is_some_and(|max| depth > max) {
                        return None;
                    }
                    let name = path.rsplit('/').next().unwrap_or(&path).to_string();
                    Some(TreeEntry {
                        uri: format!("mneme://{path}"),
                        name,
                        is_dir,
                        depth,
                    })
                })
                .collect();
            Ok(TreeResult { entries })
        })
        .await
    }

    pub async fn timeline(self: &Arc<Self>, p: TimelineParams) -> Result<TimelineResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let (roots, subtree_prefix, named) = scope(&st, p.subtree.as_deref())?;
            let sub = if subtree_prefix.is_empty() {
                None
            } else {
                Some(subtree_prefix.as_str())
            };
            let (found, _) = query_roots(roots, named, |root, h| {
                let mut entries = Vec::new();
                for d in h.read(|db| db.docs_with_tag("log", sub))? {
                    if !p.tags.iter().all(|t| d.tags.contains(t)) {
                        continue;
                    }
                    let date = match log_date(&d.path) {
                        Some(x) => x,
                        None => continue,
                    };
                    if p.from.as_ref().is_some_and(|f| &date < f) {
                        continue;
                    }
                    if p.to.as_ref().is_some_and(|t| &date > t) {
                        continue;
                    }
                    entries.push(TimelineEntry {
                        uri: format!("mneme://{}/{}", root.name(), d.path),
                        title: d.title,
                        date,
                        tags: d.tags,
                    });
                }
                Ok(entries)
            })?;
            let mut entries: Vec<_> = found.into_iter().flatten().collect();
            entries.sort_by(|a, b| b.date.cmp(&a.date)); // newest first
            Ok(TimelineResult { entries })
        })
        .await
    }

    pub async fn tags(self: &Arc<Self>, p: TagsParams) -> Result<TagsResult> {
        let st = Arc::clone(self);
        blocking(move || {
            let (roots, subtree_prefix, named) = scope(&st, p.subtree.as_deref())?;
            let sub = if subtree_prefix.is_empty() {
                None
            } else {
                Some(subtree_prefix.as_str())
            };
            let (found, _) = query_roots(roots, named, |_, h| h.read(|db| db.tag_counts(sub)))?;
            let mut counts: BTreeMap<String, usize> = BTreeMap::new();
            for (tag, c) in found.into_iter().flatten() {
                *counts.entry(tag).or_insert(0) += c;
            }
            Ok(TagsResult {
                tags: counts
                    .into_iter()
                    .map(|(tag, count)| TagCount { tag, count })
                    .collect(),
            })
        })
        .await
    }

    /// Download and verify the configured embedding model.
    ///
    /// If `requested_model` is Some but differs from the configured name, returns an error
    /// explaining that model switching requires a config change (deferred to US-657+).
    pub async fn model_update(
        self: &Arc<Self>,
        force: bool,
        requested_model: Option<String>,
    ) -> Result<crate::model::ModelStatus> {
        if let Some(ref req) = requested_model {
            let configured_name = self
                .model
                .name
                .as_deref()
                .unwrap_or(crate::model::DEFAULT_MODEL_NAME);
            if req != configured_name {
                return Err(MnemeError::Config(
                    "switching models is deferred; configure model in mneme.toml and re-run model-update"
                        .to_string(),
                ));
            }
        }
        // Already downloading → don't start a parallel download; just report current status.
        if self.model_job.in_flight.swap(true, Ordering::SeqCst) {
            let st = Arc::clone(self);
            return blocking(move || {
                st.build_model_status()
                    .ok_or_else(|| MnemeError::Internal("model status unavailable".to_string()))
            })
            .await;
        }

        // Dispatch the download on a background thread and return immediately — a fresh model is
        // ~340 MB and a synchronous download would outrun the MCP request timeout. Progress is
        // observable via `status.model.download`.
        self.model_job.errored.store(false, Ordering::SeqCst);
        {
            let st = Arc::clone(self);
            let job = Arc::clone(&self.model_job);
            std::thread::spawn(move || {
                let _run = job.run_lock.lock().unwrap_or_else(|p| p.into_inner());
                if let Err(e) = crate::model::provision(&st.model, force) {
                    tracing::warn!("model provision failed: {e}");
                    job.errored.store(true, Ordering::SeqCst);
                }
                job.in_flight.store(false, Ordering::SeqCst);
            });
        }

        // Immediate snapshot (final files still absent → `download.phase = downloading`).
        let st = Arc::clone(self);
        blocking(move || {
            st.build_model_status()
                .ok_or_else(|| MnemeError::Internal("model status unavailable".to_string()))
        })
        .await
    }

    /// Serve a `mneme://{root}/{path}` document/attachment: UTF-8 text as it is, byte for byte,
    /// anything else as a base64 blob.
    pub async fn read_resource_body(self: &Arc<Self>, addr: String) -> Result<ResourceBody> {
        let st = Arc::clone(self);
        blocking(move || {
            let bytes = st.store.read_bytes(&DocAddress::parse(&addr)?)?;
            Ok(match decode_text(&bytes) {
                Decoded::Utf8(text) => ResourceBody::Text(text.to_string()),
                Decoded::OtherEncoding | Decoded::Binary => {
                    ResourceBody::Blob(base64::engine::general_purpose::STANDARD.encode(&bytes))
                }
            })
        })
        .await
    }
}

// --- shared helpers --------------------------------------------------------------------------

/// Which retrieval lane `search` actually runs (the requested mode after the no-model fallback).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Lane {
    Text,
    Vector,
    Hybrid,
}

/// Run a blocking (fs/SQLite) closure off the async runtime — the only place lock guards live.
async fn blocking<T, F>(f: F) -> Result<T>
where
    F: FnOnce() -> Result<T> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| MnemeError::Internal(format!("blocking task failed: {e}")))?
}

/// Run one query on the index of each root of a scope. A named root that cannot answer is an
/// error. Without a name such a root is left out, and returned as "name (reason)".
fn query_roots<T>(
    roots: Vec<Arc<Root>>,
    named: bool,
    mut query: impl FnMut(&Root, &RootIndex) -> Result<T>,
) -> Result<(Vec<T>, Vec<String>)> {
    let mut answers = Vec::new();
    let mut left_out = Vec::new();
    for root in roots {
        let (error, reason) = match root.index() {
            Ok(index) => match query(&root, &index) {
                Ok(answer) => {
                    answers.push(answer);
                    continue;
                }
                Err(e) => {
                    tracing::warn!(root = %root.name(), "query failed: {e}");
                    let reason = e.to_string();
                    (e, reason)
                }
            },
            // The state was logged when it changed.
            Err(e) => (e, root.state().1.unwrap_or_else(|| "still opening".to_string())),
        };
        if named {
            return Err(error);
        }
        left_out.push(format!("{} ({reason})", root.name()));
    }
    Ok((answers, left_out))
}

/// Index the just-written file when it is part of the **index set** (matches the root's include
/// allowlist): a brief writer-locked upsert, then embed the one document at interactive priority
/// (US-658/659). Non-indexable files are stored + listable but never indexed, so the next
/// reconcile won't drop a row this write created. A root without an index does nothing: the file
/// operation succeeded.
fn index_if_indexable(st: &Arc<ServerState>, changed: &Changed) -> Result<()> {
    let Ok(index) = changed.root.index() else {
        return Ok(());
    };
    if crate::store::is_indexable(&changed.root.config(), &changed.rel)? {
        match single_doc_index(&index, &changed.rel, &changed.abs, &st.embed) {
            // Deleted or moved by a later call: nothing to index.
            Err(MnemeError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {}
            result => {
                result?;
            }
        }
    }
    Ok(())
}

/// Scoped synchronous reconcile of one root — run after a folder-level mutation (recursive delete,
/// folder/cross-root rename) so the index follows the filesystem. The reconcile drops rows for
/// files no longer present and indexes any new ones, so no per-prefix index surgery is needed. A
/// root without an index is a no-op.
fn reconcile_root_now(st: &Arc<ServerState>, root: &str) -> Result<()> {
    if st.roots.get(root).and_then(|r| r.index()).is_err() {
        return Ok(());
    }
    match st.roots.reindex(root, CancellationToken::new(), |_| {}) {
        Ok(_) | Err(MnemeError::RootUnavailable { .. } | MnemeError::RootNoIndex { .. }) => Ok(()),
        Err(e) => Err(e),
    }
}

/// Resolve a scope: `Some("{root}/sub")` → (that root, "sub", named); `None` → (all roots, "").
fn scope(st: &Arc<ServerState>, subtree: Option<&str>) -> Result<(Vec<Arc<Root>>, String, bool)> {
    match subtree.filter(|s| !s.is_empty()) {
        Some(s) => {
            let (root, rel) = st.store.scope(&ScopeAddress::parse(s)?)?;
            Ok((vec![root], rel, true))
        }
        None => Ok((st.roots.all(), String::new(), false)),
    }
}

fn non_empty(s: String) -> Option<String> {
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn file_stem(rel: &str) -> String {
    Path::new(rel)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel.to_string())
}

/// Extract a `YYYY-MM-DD` date from a daily-log filename (`log/2026/2026-06-13.md`).
fn log_date(rel: &str) -> Option<String> {
    let stem = Path::new(rel).file_stem()?.to_string_lossy().into_owned();
    let s = stem.get(0..10)?;
    let b = s.as_bytes();
    let ok = b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit);
    ok.then(|| s.to_string())
}

/// Max image bytes inlined as a vision block in a tool result (Claude vision is ~5 MB/image).
/// Larger images return a notice instead — they remain readable through the UI's `resources/read`.
const MAX_INLINE_IMAGE_BYTES: usize = 5 * 1024 * 1024;

/// Vision-supported image MIME for a path's extension, or `None`. `image/*` only — these are the
/// types a Claude Code MCP client renders as a vision block from a tool result. SVG is omitted on
/// purpose: it is UTF-8 text (handled by the text path) and not a vision MIME.
fn image_mime(rel: &str) -> Option<&'static str> {
    match rel.rsplit('.').next().map(str::to_ascii_lowercase).as_deref() {
        Some("png") => Some("image/png"),
        Some("jpg" | "jpeg") => Some("image/jpeg"),
        Some("gif") => Some("image/gif"),
        Some("webp") => Some("image/webp"),
        _ => None,
    }
}

/// Retain only the grep entries whose `{root}/{path}` address is in `allowed` (metadata filter).
fn filter_grep_result(result: GrepResult, allowed: &HashSet<String>) -> GrepResult {
    match result {
        GrepResult::Files(files) => {
            GrepResult::Files(files.into_iter().filter(|a| allowed.contains(a)).collect())
        }
        GrepResult::Counts(counts) => {
            GrepResult::Counts(counts.into_iter().filter(|(a, _)| allowed.contains(a)).collect())
        }
        GrepResult::Content(items) => {
            GrepResult::Content(items.into_iter().filter(|(a, _)| allowed.contains(a)).collect())
        }
    }
}

fn grep_to_json(result: GrepResult, line_numbers: bool) -> serde_json::Value {
    use serde_json::json;
    match result {
        GrepResult::Files(files) => json!({ "mode": "files_with_matches", "files": files }),
        GrepResult::Counts(counts) => json!({
            "mode": "count",
            "counts": counts
                .into_iter()
                .map(|(uri, count)| json!({ "uri": uri, "count": count }))
                .collect::<Vec<_>>(),
        }),
        GrepResult::Content(items) => json!({
            "mode": "content",
            "matches": items
                .into_iter()
                .map(|(uri, lines)| json!({
                    "uri": uri,
                    "lines": lines
                        .into_iter()
                        .map(|l| {
                            let mut obj = serde_json::Map::new();
                            if line_numbers {
                                obj.insert("lineNumber".to_string(), json!(l.line_number));
                            }
                            obj.insert("text".to_string(), json!(l.text));
                            obj.insert("isMatch".to_string(), json!(l.is_match));
                            serde_json::Value::Object(obj)
                        })
                        .collect::<Vec<_>>(),
                }))
                .collect::<Vec<_>>(),
        }),
    }
}
