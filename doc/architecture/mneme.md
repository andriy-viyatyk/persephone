# Mneme knowledge-base service

**Mneme** is a standalone, single-binary **Rust** service (`mneme/`, alongside `launcher/` and `snip-tool/`) that
indexes a tree of markdown documents for full-text and semantic search and exposes a **single MCP interface**. The
files on disk are the source of truth; the SQLite index is a derived, rebuildable artifact.

- **Separate process, not in the Electron bundle.** Built in CI via `cargo build --release` and shipped beside
  `persephone.exe`; not wired into `npm start` / `npm run dist`. Persephone manages it as a Tor-style sidecar — an
  optional feature (off by default) that the renderer auto-launches and stops based on a settings toggle. Both it
  and the Tor daemon share one lifecycle implementation, `src/main/processes/sidecar-process.ts` (spawn → stdout-readiness
  sentinel → stop, with start dedupe and a stale-child guard); their services keep only domain concerns.
- **One transport: Streamable HTTP on loopback.** One running instance serves Persephone and external agents (e.g.
  Claude Code) at the same time. Persephone consumes it through a single shared MCP client (`mnemeConnection`,
  wrapping one auto-reconnecting `McpConnectionManager`) that refcounts resource subscriptions and multiplexes change
  notifications out to per-document watchers. Those subscriptions drive Persephone's live refresh.
- **Tools, resources, search modes and index layout** are in the crate's [README](../../mneme/README.md#mcp-surface).
- **Persephone-side integration (renderer).** Content flows through the standard delivery pipeline: `MnemeProvider`
  reads/writes/edits a document over the shared connection (with live-refresh), and `MnemeTreeProvider` browses a
  root like a filesystem. They back two link schemes — `mneme://{root}/{path}` for documents/attachments and
  `mneme-folder://` for a root. The UI surface is a config & monitoring editor (roots, include/ignore, reindex
  progress, model update, log), a root **search** editor with an Explorer-like sidebar tree (create/rename/delete,
  drag-drop import), and a provider indicator in the editor chrome. Relative `mneme://` image links open in the
  Image viewer.
- **Crate detail lives in the crate.** This section is only an architectural pointer; the crate's own
  [`mneme/README.md`](../../mneme/README.md) (module layout, MCP surface, build/test, invariants) is the primary
  reference. Mneme is kept self-contained / extraction-ready, so it follows its own Rust conventions, not the
  renderer coding standards.
