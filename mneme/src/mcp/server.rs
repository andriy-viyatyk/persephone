//! rmcp adapter — `MnemeServer` maps the tools and `mneme://` resources onto
//! [`ServerState`], and `serve` runs the Streamable HTTP server on loopback. Thin by design:
//! every tool delegates straight to a `ServerState` method (all the real work + blocking I/O
//! lives there), so the surface is testable without an HTTP transport.

use std::future::IntoFuture;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::*;
use rmcp::service::RequestContext;
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::{tool, tool_handler, tool_router, ErrorData as McpError, RoleServer, ServerHandler};
use tokio::net::TcpListener;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio_util::sync::CancellationToken;

use crate::config::{self, Config};
use crate::error::MnemeError;
use crate::indexer::{Phase, ReindexProgress};

use super::params::*;
use super::{ReadOutcome, ResourceBody, ServerState};

const GUIDE: &str = include_str!("../../assets/wiki-guide.md");
const GUIDE_URI: &str = "mneme://guide";
/// Readable snapshot of the `status` tool as JSON. (Subscriptions fire for document URIs
/// `mneme://{root}/{path}` via the watcher — not for this synthetic status resource.)
const STATUS_URI: &str = "mneme://status";
/// Longest silence of a `reindex` call: the last progress is sent again.
const PROGRESS_REPEAT: Duration = Duration::from_secs(4);
/// Longest wait for open requests after Ctrl-C.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(3);
/// Longest wait for blocking work when the runtime ends.
const RUNTIME_GRACE: Duration = Duration::from_secs(2);

const INSTRUCTIONS: &str = "\
Mneme is a markdown knowledge base. A root may be a wiki, notes, worklog, or any markdown folder. \
Files on disk are the source of truth; the index is derived. Address every document as {root}/{path} \
(matching the resource URI mneme://{root}/{path}, which is not percent-encoded). Use the file-like tools (read/write/edit/glob/grep/stat) \
exactly as you would local files, and search for relevance ranking. read returns images as viewable \
pictures; upload stores a binary file (image/PDF/diagram) from base64. Reorganize like a filesystem: \
mkdir creates a folder, rename moves/renames a file or folder, and delete removes a file or a \
folder (recursive) permanently; a whole root is refused (remove_root stops indexing it). write/upload \
replace the whole file in one step; edit and read take UTF-8 only. The file tools \
(read/write/edit/glob/grep/tree) see the entire root like a filesystem (only .mneme/ is hidden); \
include/ignore configure indexing/search only, not file visibility. search supports text (FTS), \
vector (semantic KNN), and hybrid (FTS + vector fused with RRF, the default) modes; vector/hybrid \
answer by text, with a note, when no model is usable. Read \
mneme://guide for the full tool reference.";

#[derive(Clone)]
pub struct MnemeServer {
    state: Arc<ServerState>,
    tool_router: ToolRouter<MnemeServer>,
    /// Stable id for this MCP session — keys its resource subscriptions in the registry.
    /// `#[derive(Clone)]` copies it, so rmcp-internal clones stay the same session.
    session: u64,
}

impl MnemeServer {
    pub fn new(state: Arc<ServerState>) -> Self {
        let session = state.next_session_id();
        Self {
            state,
            tool_router: Self::tool_router(),
            session,
        }
    }
}

fn to_mcp(e: MnemeError) -> McpError {
    McpError::internal_error(e.to_string(), None)
}

fn structured<T: serde::Serialize>(value: T) -> std::result::Result<CallToolResult, McpError> {
    let v = serde_json::to_value(value).map_err(|e| McpError::internal_error(e.to_string(), None))?;
    Ok(CallToolResult::structured(v))
}

/// `ok`, and in a second block what failed in the index.
fn ok_text(problem: Option<String>) -> CallToolResult {
    let mut content = vec![Content::text("ok")];
    content.extend(problem.map(Content::text));
    CallToolResult::success(content)
}

/// Forward each item; after `repeat` without one, send the last again (`None` before the first).
/// Ends when `rx` closes.
async fn pump<T: Clone>(
    mut rx: UnboundedReceiver<T>,
    repeat: Duration,
    mut send: impl AsyncFnMut(Option<&T>),
) {
    let mut last: Option<T> = None;
    loop {
        match tokio::time::timeout(repeat, rx.recv()).await {
            Ok(Some(item)) => {
                send(Some(&item)).await;
                last = Some(item);
            }
            Ok(None) => return,
            Err(_) => send(last.as_ref()).await,
        }
    }
}

#[tool_router]
impl MnemeServer {
    #[tool(description = r##"Read a document by {root}/{path} (≈ Read). A root may be a wiki, notes, worklog, or any markdown folder. UTF-8 text (markdown or not) returns content + parsed frontmatter; a text in another encoding returns a notice. Images (png/jpg/gif/webp) up to 5 MiB are returned as a viewable image; a larger one returns a notice. Other binary (pdf/zip/…) returns a short notice — fetch such files through the UI, not as text. Example: read {"path":"personal/contacts/jane.md"} → {"content":"# Jane Doe\nReach Jane at jane.doe@acme.com.","frontmatter":{"title":"Jane Doe","tags":["contact","work"],"created":"2026-06-13","verified":null}}"##)]
    async fn read(&self, Parameters(p): Parameters<ReadParams>) -> std::result::Result<CallToolResult, McpError> {
        match self.state.read_doc(p).await.map_err(to_mcp)? {
            ReadOutcome::Text(r) => structured(r),
            ReadOutcome::Image { base64, mime, note } => Ok(CallToolResult::success(vec![
                Content::image(base64, mime.to_string()),
                Content::text(note),
            ])),
            ReadOutcome::Binary { note } => Ok(CallToolResult::success(vec![Content::text(note)])),
        }
    }

    #[tool(description = r##"Write a whole document (content includes YAML frontmatter at the top), replacing the file in one step (≈ Write). Text search has it at once, vector search a moment later. A second text block names an index problem; the file is written all the same. For text files; use upload for binary files (images/PDFs/diagrams). Example: write {"path":"personal/contacts/jane.md","content":"---\ntitle: Jane Doe\ntags: [contact, work]\n---\n# Jane Doe\nReach Jane at jane@acme.com."} → "ok""##)]
    async fn write(&self, Parameters(p): Parameters<WriteParams>) -> std::result::Result<CallToolResult, McpError> {
        let problem = self.state.write_doc(p).await.map_err(to_mcp)?;
        Ok(ok_text(problem))
    }

    #[tool(description = r##"Create/overwrite a BINARY file (image/PDF/diagram) from base64 bytes, replacing it in one step. For text/markdown use write. The file is stored and listable (glob); it is indexed only when it matches the root's include globs. Example: upload {"path":"work/diagrams/arch.png","contentBase64":"iVBORw0KGgo…"} → "ok""##)]
    async fn upload(&self, Parameters(p): Parameters<UploadParams>) -> std::result::Result<CallToolResult, McpError> {
        self.state.upload(p).await.map_err(to_mcp)?;
        Ok(ok_text(None))
    }

    #[tool(description = r##"Exact string replacement in a UTF-8 document; re-indexes it (≈ Edit): text search at once, vector search a moment later. A second text block names an index problem; the file is edited all the same. CRLF and LF match each other; the file keeps its line endings and byte order mark. A file in another encoding, UTF-16 or binary is refused. Example: edit {"path":"personal/contacts/jane.md","old_string":"jane@acme.com","new_string":"jane.doe@acme.com"} → "ok""##)]
    async fn edit(&self, Parameters(p): Parameters<EditParams>) -> std::result::Result<CallToolResult, McpError> {
        let problem = self.state.edit_doc(p).await.map_err(to_mcp)?;
        Ok(ok_text(problem))
    }

    #[tool(description = r##"Delete a file, OR a folder and everything under it (recursive — like rm -r), permanently (no Recycle Bin); the index follows. A second text block names an index problem or rows that are removed in the background; the files are deleted all the same. A whole root is refused: remove_root stops indexing a root and keeps its files. Example: delete {"path":"personal/contacts/jane.md"} → "ok"; delete {"path":"personal/old-notes"} → "ok" (removes the folder and all its documents)."##)]
    async fn delete(&self, Parameters(p): Parameters<DeleteParams>) -> std::result::Result<CallToolResult, McpError> {
        let problem = self.state.delete_doc(p).await.map_err(to_mcp)?;
        Ok(ok_text(problem))
    }

    #[tool(description = r##"Create an empty folder (≈ mkdir -p; parents created as needed). Folders aren't indexed; the new folder shows up in tree right away. Files are created with write/upload — you don't need mkdir first (write creates parent folders). Example: mkdir {"path":"personal/projects/2026"} → "ok""##)]
    async fn mkdir(&self, Parameters(p): Parameters<MkdirParams>) -> std::result::Result<CallToolResult, McpError> {
        self.state.mkdir(p).await.map_err(to_mcp)?;
        Ok(ok_text(None))
    }

    #[tool(description = r##"Move or rename a file or folder (also extension changes — the index follows). A second text block names an index problem; the move is done all the same. Refuses any existing destination; a change of letter case only is allowed. Works between roots on one drive. Example: rename {"from":"personal/draft.md","to":"personal/notes/2026/plan.md"} → "ok" (moves + renames); rename {"from":"personal/old","to":"personal/archive"} → "ok" (renames a folder and all its contents)."##)]
    async fn rename(&self, Parameters(p): Parameters<RenameParams>) -> std::result::Result<CallToolResult, McpError> {
        let problem = self.state.rename(p).await.map_err(to_mcp)?;
        Ok(ok_text(problem))
    }

    #[tool(description = r##"Find files by path/name glob against the full {root}/{path} (≈ Glob). Lists EVERY file in the root — markdown and non-markdown alike (.html/.png/.pdf/…), like a filesystem; only .mneme/ is hidden. (include/ignore configure indexing/search, not file listing.) Entries that cannot be read are left out and named in `skipped` (at most 20); a scope that cannot be read is an error. A scope that does not exist gives no results. Example: glob {"pattern":"personal/contacts/*"} → {"matches":["personal/contacts/jane.md","personal/contacts/jane.png"]}"##)]
    async fn glob(&self, Parameters(p): Parameters<GlobParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.glob(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Literal/regex content scan over the root's text files (≈ Grep); binary files (and UTF-16) are skipped; not FTS. output_mode files_with_matches (default), content or count; -i, -n, context. Optional tags/dateRange keep only indexed documents. Entries that cannot be read are left out and named in `skipped` (at most 20); a scope that cannot be read is an error. A scope that does not exist gives no results. Example: grep {"pattern":"acme\\.com","path":"personal"} → {"mode":"files_with_matches","files":["personal/contacts/jane.md"]}"##)]
    async fn grep(&self, Parameters(p): Parameters<GrepParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.grep(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Ranked search (mode text|vector|hybrid, default hybrid) with optional subtree/tags/excludeTags/dateRange filters; subtree scopes to a {root} or sub-path within it (e.g. personal or personal/contacts; omit to search all roots); topK caps the result count (default 5, kept small to conserve context — pass a higher topK when you need more breadth, at most 4096); one row per doc {uri,title,tags,snippet,score}, best-first (rely on order, not the score). Roots that cannot be searched are named in `note`. vector/hybrid answer by text, with a note, when no model is provisioned or the embedder is busy or fails. Example: search {"query":"how do I reach Jane","mode":"hybrid","subtree":"personal"} → {"results":[{"uri":"personal/contacts/jane.md","title":"Jane Doe","tags":["contact","work"],"snippet":"Jane Doe — Reach Jane at jane.doe@acme.com.","score":0.0166}]}"##)]
    async fn search(&self, Parameters(p): Parameters<SearchParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.search(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Category/document tree as a flat depth-first list of {uri,name,isDir,depth} (depth = absolute slash count of the address); path scopes to a {root} or sub-category (e.g. personal or personal/contacts); optional depth limits levels below path (1 = the path node + its immediate children; omit for the whole subtree). The folders above path are listed too. Folders that cannot be read are shown without content; asking for one is an error. Example: tree {"path":"personal/contacts","depth":1} → {"entries":[{"uri":"mneme://personal","name":"personal","isDir":true,"depth":0},{"uri":"mneme://personal/contacts","name":"contacts","isDir":true,"depth":1},{"uri":"mneme://personal/contacts/jane.md","name":"jane.md","isDir":false,"depth":2}]}"##)]
    async fn tree(&self, Parameters(p): Parameters<TreeParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.tree(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Whether a file or folder exists, with its size and time of change (≈ stat). A {root} or {root}/{path}; links inside the root are followed. Not found is {exists:false}; a root that is not ready is an error. mtime is RFC 3339 UTC with nanoseconds: compare it as a string. Example: stat {"path":"personal/contacts/jane.md"} → {"exists":true,"isDir":false,"size":64,"mtime":"2026-06-13T10:15:30.123456700Z"}"##)]
    async fn stat(&self, Parameters(p): Parameters<StatParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.stat(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Daily-log timeline (documents tagged log whose file name starts with YYYY-MM-DD), newest first; subtree/tags/from/to filter. Example: timeline {"subtree":"personal"} → {"entries":[{"uri":"mneme://personal/log/2026/2026-06-13.md","title":"2026-06-13","date":"2026-06-13","tags":["log"]}]}"##)]
    async fn timeline(&self, Parameters(p): Parameters<TimelineParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.timeline(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Distinct tags + document counts (autocomplete / free-form vocabulary); subtree scopes. Example: tags {"subtree":"personal"} → {"tags":[{"tag":"contact","count":1},{"tag":"work","count":1}]}"##)]
    async fn tags(&self, Parameters(p): Parameters<TagsParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.tags(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Register a new root (folder = existing OS path; name = the id used in mneme:// URIs — unique, no spaces or slashes, defaults to the folder basename; the folder must not overlap another root). If it fails, nothing is registered. Example: add_root {"folder":"C:/Users/me/personal","name":"personal"} → {"name":"personal","folder":"C:/Users/me/personal"}"##)]
    async fn add_root(&self, Parameters(p): Parameters<AddRootParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.add_root(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Remove a root by name. Works also for a root that is not ready. Its .mneme index folder is deleted when the root is ready or noIndex (the index is derived — re-add the folder to rebuild it). Example: remove_root {"root":"personal"} → "ok""##)]
    async fn remove_root(&self, Parameters(p): Parameters<RemoveRootParams>) -> std::result::Result<CallToolResult, McpError> {
        self.state.remove_root(p).await.map_err(to_mcp)?;
        Ok(ok_text(None))
    }

    #[tool(description = r##"List registered roots with their state (ready, opening, noIndex, unavailable) and, when something is wrong, `error`. Example: list_roots {} → {"roots":[{"name":"personal","folder":"C:/Users/me/personal","state":"ready"}]}"##)]
    async fn list_roots(&self) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.list_roots().await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Read or update a root's include/ignore glob filters. These are INDEXING filters only — they decide what search/FTS index, NOT what the file tools (glob/grep/tree/read) list or read (those see the whole root). Omit both include and ignore to read; provide either to update (the given list replaces that filter, the omitted one is kept). Updates apply live — the root is reindexed (newly-matching files added, no-longer-matching removed) — and persist to mneme.toml. include defaults to ["*.md"] (an empty include falls back to that default); ignore is gitignore-style on top of the built-in defaults (.git, .mneme, node_modules, target, dist, build). Example: root_config {"root":"personal","include":["*.md","*.txt"]} → {"name":"personal","folder":"C:/Users/me/personal","include":["*.md","*.txt"],"ignore":[]}"##)]
    async fn root_config(&self, Parameters(p): Parameters<RootConfigParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.root_config(p).await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Reconcile the index with the files and wait until they are scanned and embedded; path scopes to a {root}. A root that is not ready is opened again first. Cancellable, emits progress notifications at least every 5 s (send a progressToken), returns per-root stats: errors counts files and documents that could not be indexed or embedded. Example: reindex {"path":"personal"} → {"roots":[{"name":"personal","scanned":1,"indexed":0,"refreshed":0,"skipped":1,"vectorized":0,"deleted":0,"errors":0}]}"##)]
    async fn reindex(
        &self,
        Parameters(p): Parameters<ReindexParams>,
        ctx: RequestContext<RoleServer>,
    ) -> std::result::Result<CallToolResult, McpError> {
        // Stream reconcile progress to the client when it opted in with a progressToken; cancel
        // when the client sends notifications/cancelled (ctx.ct).
        let token = ctx.meta.get_progress_token();
        let peer = ctx.peer.clone();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let progress = tokio::spawn(pump(rx, PROGRESS_REPEAT, async move |item: Option<&(String, ReindexProgress)>| {
            let Some(token) = token.clone() else { return };
            let (progress, total, message) = match item {
                Some((root, p)) => (
                    p.processed as f64,
                    Some(p.total as f64),
                    format!("{root}: {}", p.phase.as_str()),
                ),
                None => (0.0, None, Phase::Scanning.as_str().to_string()),
            };
            let _ = peer
                .notify_progress(ProgressNotificationParam {
                    progress_token: token,
                    progress,
                    total,
                    message: Some(message),
                })
                .await;
        }));
        let result = self.state.reindex(p, ctx.ct.clone(), tx).await.map_err(to_mcp)?;
        let _ = progress.await;
        structured(result)
    }

    #[tool(description = r##"Roots, each root's active index (path + size), model, and document counts. Each root has `state` and, when something is wrong, `error`; `reindex` is the latest indexing progress, with `errors` (files and documents with a problem) and `error` (the last one). `model.engine` is missing, idle (not loaded yet), loading, loaded or failed, with the reason in `engineError`; `model.download` has a failed download's reason in `error`. The counts of a root whose folder does not answer within 1 s are the last known ones. Example: status {} → {"roots":[{"name":"personal","folder":"C:/Users/me/personal","state":"ready","docCount":1,"model":"gte-multilingual-base","precision":"int8","schemaVer":2,"indexPath":"C:/Users/me/personal/.mneme/gte-multilingual-base-int8/index-v2.db","indexBytes":4096}],"model":{"name":"gte-multilingual-base","precision":"int8","complete":true}}"##)]
    async fn status(&self) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.status().await.map_err(to_mcp)?)
    }

    #[tool(description = r##"Delete an index database that is no longer used (refuses the active one, which status shows): .mneme/<modelId>/index-v<schemaVer>.db in the root's folder. Example: index_delete {"root":"personal","modelId":"gte-multilingual-base-int8","schemaVer":1} → "ok""##)]
    async fn index_delete(&self, Parameters(p): Parameters<IndexDeleteParams>) -> std::result::Result<CallToolResult, McpError> {
        self.state.index_delete(p).await.map_err(to_mcp)?;
        Ok(ok_text(None))
    }

    #[tool(description = r##"Download/verify the configured embedding model into the cache (enables vector/hybrid search). Returns immediately and downloads in the background; poll status (model.download.{phase,bytesDone,bytesTotal,error}, model.engine) for progress. A second call during a download starts nothing. Afterwards every root is indexed again for vectors. Example: model_update {} → {"name":"gte-multilingual-base","precision":"int8","version":"1","complete":false,"files":[...],"download":{"phase":"downloading","bytesDone":12345678,"bytesTotal":357000000}}"##)]
    async fn model_update(&self, Parameters(p): Parameters<ModelUpdateParams>) -> std::result::Result<CallToolResult, McpError> {
        structured(self.state.model_update(false, p.model).await.map_err(to_mcp)?)
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for MnemeServer {
    fn get_info(&self) -> ServerInfo {
        // Identify as Mneme — rmcp's default `from_build_env()` would report the rmcp crate
        // name/version ("rmcp"/"1.7.0") to every client (incl. the Persephone MCP Inspector).
        ServerInfo::new(
            ServerCapabilities::builder()
                .enable_tools()
                .enable_resources()
                // Live refresh: clients subscribe to mneme://{root}/{path}; the watcher
                // emits resources/updated, and add/remove/rename emit resources/list_changed.
                .enable_resources_subscribe()
                .enable_resources_list_changed()
                .build(),
        )
        .with_server_info(
            Implementation::new("persephone-mneme", env!("CARGO_PKG_VERSION")).with_title("Mneme"),
        )
        .with_instructions(INSTRUCTIONS)
    }

    async fn list_resources(
        &self,
        _request: Option<PaginatedRequestParams>,
        ctx: RequestContext<RoleServer>,
    ) -> std::result::Result<ListResourcesResult, McpError> {
        // Register this session's peer so it receives resources/list_changed broadcasts even if it
        // never subscribes to a specific document (e.g. a tree view).
        self.state.subscriptions().touch(self.session, &ctx.peer);
        let guide = RawResource::new(GUIDE_URI, "Mneme agent guide").no_annotation();
        let status = RawResource::new(STATUS_URI, "Mneme service status").no_annotation();
        Ok(ListResourcesResult::with_all_items(vec![guide, status]))
    }

    async fn list_resource_templates(
        &self,
        _request: Option<PaginatedRequestParams>,
        _ctx: RequestContext<RoleServer>,
    ) -> std::result::Result<ListResourceTemplatesResult, McpError> {
        let template = RawResourceTemplate {
            uri_template: "mneme://{root}/{path}".to_string(),
            name: "Document or attachment".to_string(),
            title: None,
            description: Some(
                "Read a document or binary attachment by its {root}/{path} address.".to_string(),
            ),
            mime_type: None,
            icons: None,
        }
        .no_annotation();
        Ok(ListResourceTemplatesResult::with_all_items(vec![template]))
    }

    async fn read_resource(
        &self,
        request: ReadResourceRequestParams,
        ctx: RequestContext<RoleServer>,
    ) -> std::result::Result<ReadResourceResult, McpError> {
        self.state.subscriptions().touch(self.session, &ctx.peer);
        let uri = request.uri;
        if uri == GUIDE_URI {
            return Ok(ReadResourceResult::new(vec![ResourceContents::text(GUIDE, uri)]));
        }
        if uri == STATUS_URI {
            let status = self.state.status().await.map_err(to_mcp)?;
            let json = serde_json::to_string_pretty(&status).map_err(|e| {
                McpError::internal_error(
                    "failed to serialize status",
                    Some(serde_json::json!({ "error": e.to_string() })),
                )
            })?;
            return Ok(ReadResourceResult::new(vec![ResourceContents::text(json, uri)]));
        }
        let addr = uri.strip_prefix("mneme://").ok_or_else(|| {
            McpError::resource_not_found("unknown uri scheme", Some(serde_json::json!({ "uri": uri })))
        })?;
        let body = self
            .state
            .read_resource_body(addr.to_string())
            .await
            .map_err(to_mcp)?;
        let contents = match body {
            ResourceBody::Text(text) => ResourceContents::text(text, uri),
            ResourceBody::Blob(b64) => ResourceContents::blob(b64, uri),
        };
        Ok(ReadResourceResult::new(vec![contents]))
    }

    async fn subscribe(
        &self,
        request: SubscribeRequestParams,
        ctx: RequestContext<RoleServer>,
    ) -> std::result::Result<(), McpError> {
        // Record (session, uri) → peer; the watcher fan-out pushes resources/updated for it.
        self.state
            .subscriptions()
            .subscribe(self.session, &ctx.peer, request.uri);
        Ok(())
    }

    async fn unsubscribe(
        &self,
        request: UnsubscribeRequestParams,
        _ctx: RequestContext<RoleServer>,
    ) -> std::result::Result<(), McpError> {
        self.state
            .subscriptions()
            .unsubscribe(self.session, &request.uri);
        Ok(())
    }
}

/// Run the MCP server over Streamable HTTP on `bind:port` (loopback). Builds a tokio runtime
/// (so the CLI's other commands stay synchronous), prints the single stdout readiness line once
/// the listener is bound, and serves until Ctrl-C.
pub fn serve(
    cfg: Config,
    config_path: PathBuf,
    bind: &str,
    port: u16,
    exit_with_parent: bool,
) -> crate::error::Result<()> {
    // Before anything is opened: an address of the network ends the start.
    let host = config::listen_host(&config_path, bind)?;
    if cfg.transport.token.is_some() {
        tracing::warn!(
            "`[transport] token` has no effect: Mneme has no access token and listens only on this computer"
        );
    }
    for key in cfg.transport.unknown.keys() {
        tracing::warn!("unknown key `[transport] {key}` is ignored");
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    let served = rt.block_on(async move {
        let stop = CancellationToken::new();
        if exit_with_parent {
            // Before the roots are opened, which can take seconds.
            stop_at_end_of_input(stop.clone());
        }
        let state = ServerState::new(cfg, config_path)?;
        if stop.is_cancelled() {
            state.shutdown();
            return Ok(());
        }
        // Start the watcher→subscriber fan-out now that we're inside the tokio runtime.
        state.spawn_fanout();
        let listener = TcpListener::bind((host.as_str(), port)).await?;
        let address = listener.local_addr()?;
        // `localhost` is a name: what it led to must be this computer too.
        if !address.ip().is_loopback() {
            return Err(MnemeError::Config(format!(
                "Mneme listens only on this computer, and \"{host}\" leads to {}",
                address.ip()
            )));
        }
        // The single allowed stdout line — the spawner (Persephone) waits for it before connecting.
        // Not `println!`: a closed pipe must not end the process.
        let _ = writeln!(std::io::stdout(), "listening on {address}");
        tracing::info!("mneme MCP server listening on {address}/mcp");
        let ctrl_c = stop.clone();
        tokio::spawn(async move {
            let _ = tokio::signal::ctrl_c().await;
            ctrl_c.cancel();
        });
        let authority = if host.contains(':') {
            format!("[{host}]")
        } else {
            host.clone()
        };
        let origin = format!("http://{authority}:{}", address.port());
        serve_until(listener, state, host, origin, stop).await
    });
    // A blocking call, such as one on a dead share, does not keep the process.
    rt.shutdown_timeout(RUNTIME_GRACE);
    served
}

/// Cancel `stop` when standard input ends. On a thread of its own: a blocked read must not hold
/// the runtime's shutdown.
fn stop_at_end_of_input(stop: CancellationToken) {
    std::thread::spawn(move || {
        // The end, or a pipe that cannot be read: the parent is gone either way.
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
        tracing::info!("standard input closed; stopping");
        stop.cancel();
    });
}

/// Serve on `listener` until `stop` is cancelled, then at most [`SHUTDOWN_GRACE`] longer.
async fn serve_until(
    listener: TcpListener,
    state: Arc<ServerState>,
    host: String,
    origin: String,
    stop: CancellationToken,
) -> crate::error::Result<()> {
    let service = StreamableHttpService::new(
        {
            let state = Arc::clone(&state);
            move || Ok(MnemeServer::new(Arc::clone(&state)))
        },
        LocalSessionManager::default().into(),
        // Any request carrying an Origin is a browser page; agent clients send none. Allowing
        // only this server's own origin refuses every browser Origin. Host is
        // restricted to loopback names and the address that is listened on. The token ends the open
        // streams, which would else keep the graceful shutdown waiting.
        StreamableHttpServerConfig::default()
            .with_allowed_hosts(["localhost".into(), "127.0.0.1".into(), "::1".into(), host])
            .with_allowed_origins([origin])
            .with_cancellation_token(stop.child_token()),
    );
    let app = axum::Router::new().nest_service("/mcp", service);
    let signal = stop.clone();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        signal.cancelled().await;
        // Answers waiting `reindex` calls; on a thread, as stopping a watcher can block.
        std::thread::spawn(move || state.shutdown());
    });
    tokio::select! {
        served = server.into_future() => served?,
        _ = async {
            stop.cancelled().await;
            tokio::time::sleep(SHUTDOWN_GRACE).await;
        } => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpStream;

    use crate::config::ModelConfig;
    use crate::embed::EmbedWorker;
    use crate::roots::{RootsMode, Timing};

    use super::*;

    /// A server without roots; its config file is never written.
    fn state() -> Arc<ServerState> {
        // `CARGO_TARGET_TMPDIR` exists only for integration tests.
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/tmp/serve");
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = Config {
            model: ModelConfig { path: Some(dir.join("models")), ..Default::default() },
            ..Default::default()
        };
        let embed = EmbedWorker::start_with(None);
        ServerState::with_embed(cfg, dir.join("mneme.toml"), RootsMode::Serve, Timing::default(), embed)
            .unwrap()
    }

    /// Send one request and return the connection with the start of its answer.
    fn request(port: u16, head: &str, body: &str) -> (TcpStream, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let request = format!(
            "{head} /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json, text/event-stream\r\n\
             Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len(),
        );
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        let mut buffer = [0; 1024];
        while !answer.contains("\r\n\r\n") {
            let read = stream.read(&mut buffer).unwrap();
            assert!(read > 0, "{answer}");
            answer.push_str(&String::from_utf8_lossy(&buffer[..read]));
        }
        (stream, answer)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn serve_ends_with_an_open_stream() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let stop = CancellationToken::new();
        let origin = format!("http://127.0.0.1:{port}");
        let host = "127.0.0.1".to_string();
        let server = tokio::spawn(serve_until(listener, state(), host, origin, stop.clone()));

        let stream = tokio::task::spawn_blocking(move || {
            let initialize = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}"#;
            let (_, answer) = request(port, "POST", initialize);
            let session = answer
                .lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(name, _)| name.eq_ignore_ascii_case("mcp-session-id"))
                .map(|(_, value)| value.trim().to_string())
                .expect("a session id");
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let get = format!(
                "GET /mcp HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: text/event-stream\r\nMcp-Session-Id: {session}\r\n\r\n"
            );
            stream.write_all(get.as_bytes()).unwrap();
            let mut buffer = [0; 1024];
            let read = stream.read(&mut buffer).unwrap();
            let head = String::from_utf8_lossy(&buffer[..read]).into_owned();
            assert!(head.starts_with("HTTP/1.1 200"), "{head}");
            stream
        })
        .await
        .unwrap();

        stop.cancel();
        // Under the grace time: the stream itself has to end.
        tokio::time::timeout(SHUTDOWN_GRACE - Duration::from_secs(1), server)
            .await
            .expect("serve did not end")
            .unwrap()
            .unwrap();
        drop(stream);
    }

    #[tokio::test]
    async fn pump_repeats_while_silent() {
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        let (seen_tx, mut seen) = tokio::sync::mpsc::unbounded_channel();
        let pumping = tokio::spawn(pump(rx, Duration::from_millis(20), async move |item: Option<&u32>| {
            let _ = seen_tx.send(item.copied());
        }));
        let mut next = async || {
            tokio::time::timeout(Duration::from_secs(5), seen.recv()).await.unwrap().unwrap()
        };
        assert_eq!(next().await, None, "before the first item");
        tx.send(7).unwrap();
        while next().await != Some(7) {}
        assert_eq!(next().await, Some(7), "the last one again");
        drop(tx);
        tokio::time::timeout(Duration::from_secs(5), pumping).await.unwrap().unwrap();
    }
}
