//! MCP tool request types — `Deserialize` for JSON-RPC input + `JsonSchema` so rmcp can
//! publish each tool's `inputSchema`. `schemars` is used through rmcp's re-export
//! (`rmcp::schemars`) to avoid a version-skew dependency.

use rmcp::schemars;
use serde::Deserialize;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct ReadParams {
    /// `{root}/{path}` address of the document.
    pub path: String,
    /// 1-based first line to return.
    pub offset: Option<usize>,
    /// Maximum number of lines to return.
    pub limit: Option<usize>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct WriteParams {
    /// `{root}/{path}` address to write.
    pub path: String,
    /// The WHOLE file content (frontmatter is YAML text at the top, exactly like a real file).
    pub content: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct UploadParams {
    /// `{root}/{path}` address to write.
    pub path: String,
    /// File bytes, base64 (STANDARD).
    #[serde(rename = "contentBase64")]
    pub content_base64: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct EditParams {
    /// `{root}/{path}` address.
    pub path: String,
    /// Exact text to replace; must occur once unless `replace_all`.
    pub old_string: String,
    /// The text that takes its place.
    pub new_string: String,
    /// Replace every occurrence.
    #[serde(default)]
    pub replace_all: bool,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct DeleteParams {
    /// `{root}/{path}` address.
    pub path: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct MkdirParams {
    /// `{root}/{path}` address of the (empty) folder to create.
    pub path: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct RenameParams {
    /// Current `{root}/{path}` address of the file or folder.
    pub from: String,
    /// New `{root}/{path}` address. Must not already exist, except as `from` in other letter case.
    pub to: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct GlobParams {
    /// Glob matched against the full `{root}/{path}` address (e.g. `personal/contacts/*.md`).
    pub pattern: String,
    /// Extra `{root}` or `{root}/sub` narrowing; the `pattern` already carries the root, so this
    /// is rarely needed (e.g. `personal`).
    pub path: Option<String>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GrepOutputMode {
    #[default]
    FilesWithMatches,
    Content,
    Count,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct GrepParams {
    /// Regular expression (Rust syntax), scanned over the text files; binary and UTF-16 skipped.
    /// Not FTS.
    pub pattern: String,
    /// The `{root}` or `{root}/sub` to scan (e.g. `personal` or `personal/contacts`).
    pub path: Option<String>,
    /// Case-insensitive match.
    #[serde(default, rename = "-i")]
    pub ignore_case: bool,
    /// Show line numbers in Content mode (default true). `-n: false` suppresses them.
    #[serde(rename = "-n")]
    pub line_numbers: Option<bool>,
    /// Lines of context before/after each match (Content mode).
    #[serde(default)]
    pub context: usize,
    /// `files_with_matches` (default), `content` or `count`.
    #[serde(default)]
    pub output_mode: GrepOutputMode,
    /// Document must carry every one of these tags (indexed documents only).
    #[serde(default)]
    pub tags: Vec<String>,
    /// Restrict to documents whose `created` date is in range (indexed documents only).
    #[serde(rename = "dateRange")]
    pub date_range: Option<DateRange>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum SearchMode {
    Text,
    Vector,
    #[default]
    Hybrid,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct DateRange {
    /// Inclusive lower bound (ISO `YYYY-MM-DD`) against `created`.
    pub from: Option<String>,
    /// Inclusive upper bound (ISO `YYYY-MM-DD`).
    pub to: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct SearchParams {
    pub query: String,
    /// `text` (FTS only), `vector` (semantic KNN), or `hybrid` (FTS + KNN fused with RRF).
    /// Default `hybrid`. `vector`/`hybrid` answer by text (with a `note`) when no model is usable
    /// or the embedder is busy or fails.
    #[serde(default)]
    pub mode: SearchMode,
    /// Scope to a `{root}` or `{root}/sub` (e.g. `personal` or `personal/contacts`).
    pub subtree: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default, rename = "excludeTags")]
    pub exclude_tags: Vec<String>,
    #[serde(rename = "dateRange")]
    pub date_range: Option<DateRange>,
    /// Max results (default 5 — small by default to keep agent context lean; callers
    /// that need breadth pass an explicit higher value). The Persephone UI sends 20. At most 4096; a
    /// larger value is lowered to it.
    #[serde(rename = "topK")]
    pub top_k: Option<usize>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct StatParams {
    /// `{root}` or `{root}/{path}` of a file or folder.
    pub path: String,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct TreeParams {
    /// The `{root}` or `{root}/sub` to list (e.g. `personal` or `personal/contacts`).
    pub path: Option<String>,
    /// Max levels below `path` to return: `1` = the `path` node plus its immediate children,
    /// `2` = two levels down, etc. Omit for the full subtree (every descendant). A UI tree view
    /// sends `1` and loads deeper levels lazily on expand; agents may pass a larger value or omit
    /// it to pull everything in one call.
    pub depth: Option<usize>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct TimelineParams {
    /// Additional tags the daily-log entry must also carry.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Inclusive date lower bound (ISO `YYYY-MM-DD`, parsed from the filename).
    pub from: Option<String>,
    /// Inclusive date upper bound (ISO `YYYY-MM-DD`).
    pub to: Option<String>,
    /// Scope to a `{root}` or `{root}/sub` (e.g. `personal`).
    pub subtree: Option<String>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct TagsParams {
    /// Scope to a `{root}` or `{root}/sub` (e.g. `personal`).
    pub subtree: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct AddRootParams {
    /// Absolute OS path of the folder to register (must exist).
    pub folder: String,
    /// Root id used in `mneme://{name}/…` URIs (default: the folder basename); unique, no spaces
    /// or slashes.
    pub name: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct RemoveRootParams {
    /// Registered root name.
    pub root: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct RootConfigParams {
    /// Registered root name.
    pub root: String,
    /// New include allowlist globs. Omit (together with `ignore`) to read the current config;
    /// provide it to replace the include list (the omitted filter is left unchanged).
    pub include: Option<Vec<String>>,
    /// New ignore globs (gitignore-style, on top of the built-in defaults). Omit (together with
    /// `include`) to read; provide it to replace the ignore list.
    pub ignore: Option<Vec<String>>,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct ReindexParams {
    /// The `{root}` or `{root}/sub` to reconcile (e.g. `personal`).
    pub path: Option<String>,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct IndexDeleteParams {
    /// Registered root name.
    pub root: String,
    /// `<model>-<precision>` index identity (e.g. `gte-multilingual-base-int8`).
    #[serde(rename = "modelId")]
    pub model_id: String,
    /// Schema version of the index DB to delete.
    #[serde(rename = "schemaVer")]
    pub schema_ver: u32,
}

#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct ModelUpdateParams {
    /// Only the configured model name is accepted; omit it. To use another model, set `[model]` in
    /// mneme.toml and restart Mneme.
    pub model: Option<String>,
}
