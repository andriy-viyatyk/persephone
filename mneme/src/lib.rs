//! Mneme — knowledge-base / vector-memory service.
//!
//! It loads its config and a set of markdown roots, parses each document (frontmatter + heading
//! chunker) into a per-root SQLite index (FTS5 + `sqlite-vec`), keeps the index in sync with the
//! files (indexer + always-on file watcher), embeds chunks with a local ONNX model on the CPU,
//! and serves a file-like tool surface over an MCP server (Streamable HTTP) with `text`,
//! `vector` and `hybrid` search. One embedding thread, a WAL writer + read-only connection pool
//! per root and one indexing worker per root keep search and edit responsive while it embeds.
//!
//! `serve` prints only the readiness line `listening on <address>:<port>` to stdout; diagnostics
//! go through `tracing` to stderr. See the crate README.

pub mod config;
pub mod embed;
pub mod error;
pub mod index;
pub mod indexer;
pub mod markdown;
pub mod mcp;
pub mod model;
pub mod roots;
pub mod store;
pub mod watcher;
