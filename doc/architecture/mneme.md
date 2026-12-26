# Mneme knowledge-base service

**Mneme** is a standalone, single-binary **Rust** service (`mneme/`, alongside `launcher/` and `snip-tool/`) that
indexes a tree of markdown documents for full-text and semantic search and exposes a **single MCP interface**. The
files on disk are the source of truth; the SQLite index is a derived, rebuildable artifact.

- **Separate process, not in the Electron bundle.** Built in CI via `cargo build --release` and shipped beside
  the application executable; not wired into `npm start` / `npm run dist`. Persephone manages it as a Tor-style sidecar — an
  optional feature (off by default) that the renderer auto-launches and stops based on a settings toggle. Both it
  and the Tor daemon share one lifecycle implementation, `src/main/processes/sidecar-process.ts` (spawn → stdout-readiness
  sentinel → stop, with start dedupe and a stale-child guard); their services keep only domain concerns.
  Persephone starts Mneme with `--exit-with-parent`, so Mneme ends when the app is gone, also after a crash, and a
  failed start shows the `error: …` line of Mneme as the reason (`failureReason`).
- **One transport: Streamable HTTP on loopback.** One running instance serves Persephone and external agents (e.g.
  Claude Code) at the same time. It accepts a loopback bind address only and has no authentication. Persephone consumes it through a single shared MCP client (`mnemeConnection`,
  wrapping one auto-reconnecting `McpConnectionManager`) that refcounts resource subscriptions and multiplexes change
  notifications out to per-document watchers. Those subscriptions drive Persephone's live refresh.
- **One owner per kind of change (crate).** The root registry alone owns the root list, each root's index and watcher,
  and the `[[roots]]` config. A bad root does not stop the service: it has a state (`opening`, `ready`, `noIndex`,
  `unavailable`) and a reason. The Document Store alone changes files: one change per root at a time, each complete or
  not made, never outside the root. The renderer shows the root state and does not list a root that cannot serve files.
  Each root's indexing worker (`IndexJob`) alone runs passes; `index_follow` updates the text rows after a file
  operation. `ModelStore` owns the model files and their hash checks, `LazyEmbedder` loads the model when it is there,
  `last_known` bounds the disk reads of `status`, and `walk_tree` is the one walk of the file tools.
- **Tools, resources, search modes and index layout** are in the crate's [README](../../mneme/README.md#mcp-surface).
  `resources/read` answers with text for a UTF-8 file and with a base64 blob for anything else.
- **Persephone-side integration (renderer).** Content flows through the standard delivery pipeline: `MnemeProvider`
  reads/writes/edits a document over the shared connection (with live-refresh; `stat` asks the service), and `MnemeTreeProvider` browses a
  root like a filesystem. They back two link schemes — `mneme://{root}/{path}` for documents/attachments and
  `mneme-folder://` for a root. The UI surface is a config & monitoring editor (roots, include/ignore, reindex
  progress, model update, log), a root **search** editor with an Explorer-like sidebar tree (create/rename/delete,
  drag-drop import), and a provider indicator in the editor chrome. A delete in that tree moves the item to the
  Recycle Bin (the renderer resolves the local path; the MCP `delete` tool is permanent). Relative `mneme://` image
  links open in the Image viewer.
- **Crate detail lives in the crate.** This page is only an architectural pointer; the crate's own
  [`mneme/README.md`](../../mneme/README.md) (module layout, MCP surface, build/test, invariants) is the primary
  reference. Mneme is kept self-contained / extraction-ready, so it follows its own Rust conventions, not the
  renderer coding standards.
