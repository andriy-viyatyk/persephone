# Key files: content and files

The content pipeline, content host, saving, drafts, watching and file services. Design: [content pipeline](../content-pipeline.md), [data files](../data-files.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Archive I/O (ZIP/RAR/7z/TAR); the only writer of an archive (`rewrite`: fully saved or unchanged) | `/src/renderer/api/archive-service.ts` |
| File copy and move operations for local tree providers (`planCopy` decides, `runCopy` does; `isAlreadyInFolder` is the "already there" rule) | `/src/renderer/api/copy-files.ts` |
| Renderer data files: per-path queue, shutdown flush, keep aside and report | `/src/renderer/api/data-files.ts`, `/src/renderer/api/data-file-report.ts` |
| Page cache files (read, copy, delete, protection, memory-only ids) | `/src/renderer/api/editor-cache.ts` |
| Draft files of unsaved work (`EditorDraftStore`, `DraftReadError`) | `/src/renderer/api/editor-draft-store.ts` |
| Renderer file and directory watchers | `/src/renderer/api/file-watcher.ts` |
| File operations | `/src/renderer/api/fs.ts` |
| Renderer path-watch client (local reference-counted subscriptions over IPC) | `/src/renderer/api/path-watch.ts` |
| Data file that other windows or programs change too (pending changes, echo guard, debounce, merge); settings file parse and serialize | `/src/renderer/api/watched-data-file.ts`, `/src/renderer/api/settings/settings-file.ts` |
| Stored form of an archive entry (`file` + `archive`) and `isFileBackedPipe` | `/src/renderer/content/archive-entry-form.ts` |
| Board pipe content-type helper (logical extension and archive-entry MIME mapping for ranged resource responses) | `/src/renderer/content/board-pipe-utils.ts` |
| Board provider factory (constructs the renderer-side service delegate) | `/src/renderer/content/board-provider-factory.ts` |
| Built-in URL-scheme hooks | `/src/renderer/content/builtin-schemes.ts` |
| Content pipe and `createPipeFromDescriptor`, including moved-source cloning | `/src/renderer/content/ContentPipe.ts` |
| `folder-editor://` link routing for board folder editors and built-in folder views | `/src/renderer/content/folder-editor-link.ts` |
| Scheme hand-off handled-state sequence | `/src/renderer/content/link-handoff.ts` |
| Payload codec of `scheme://base64(JSON)` links (keeps saved Latin-1 bytes; `v1.` UTF-8 above U+00FF) | `/src/renderer/content/link-payload.ts` |
| Link resolution and URL path/fragment helpers, including virtual-pipe source detection | `/src/renderer/content/link-utils.ts` |
| `mneme-folder://` link format (encode/decode a root) | `/src/renderer/content/mneme-folder-link.ts` |
| `mneme://` addresses: the only encoder and decoder of a link, and the server's resource URI (`toMnemeHref`/`toMnemeAddress`) | `/src/shared/mneme-link.ts` |
| Non-content link actions (browser routing, folder pages, pinned board capabilities and notices) | `/src/renderer/content/open-actions/` |
| Typed link-action dispatch (clears caller input and executes the action recorded by each parser/resolver step) | `/src/renderer/content/open-actions/dispatch.ts` |
| Open handler (Layer 3) | `/src/renderer/content/open-handler.ts` |
| Open a local file in Persephone: built-in editor, board or Monaco language; reveals an open page | `/src/renderer/content/open-in-persephone.ts` |
| Open with the default app; reports the failure that shell.openPath returns as text instead of throwing | `/src/renderer/content/open-with-default-app.ts` |
| Link parsers (Layer 1) | `/src/renderer/content/parsers.ts` |
| `persephone-board://` link scheme (encode/decode; dispatched by the registered-scheme adapter to `target: "board-view"`) | `/src/renderer/content/persephone-board-link.ts` |
| `persephone-toolset://` link scheme (encode/decode + `openToolset`; dispatched by the registered-scheme adapter to `target: "toolset-view"`) | `/src/renderer/content/persephone-toolset-link.ts` |
| Board pipe resource server (owning renderer): page pipes and content resources, ranges, streaming and buffered providers | `/src/renderer/content/pipe-resource-server.ts` |
| Archive entry provider (read and write one entry, stat and watch of the archive) | `/src/renderer/content/providers/ArchiveEntryProvider.ts` |
| File provider (including typed moved-source watch events) | `/src/renderer/content/providers/FileProvider.ts` |
| Guide provider (read-only packaged guide content; scheme identity and front-matter stripping) | `/src/renderer/content/providers/GuideProvider.ts` |
| HTTP provider (content-only default User-Agent; `nodeFetch` remains header-neutral) | `/src/renderer/content/providers/HttpProvider.ts` |
| Mneme content provider (read/write/edit a document, live-refresh) | `/src/renderer/content/providers/MnemeProvider.ts` |
| Board provider wire client: the one renderer request, result parsing and error mapping of providers and write sessions, plus shared status text | `/src/renderer/content/providers/provider-client.ts`, `/src/ipc/provider-wire.ts`, `/src/shared/provider-status.ts` |
| Board provider delegate (read/write, optional ranged read, stat and watch over the renderer service lease; operation deadlines and control cap are policy-driven) | `/src/renderer/content/providers/ProxyProvider.ts` |
| Content-pipe rate sampling | `/src/renderer/content/RateMeter.ts` |
| Pipe rebuild from persisted source data (`pipeFromSourcePath`, `pipeFromPersistedSource`, `pipeForStoredSource` for a stored link and path) | `/src/renderer/content/rebuild-pipe.ts` |
| Content pipe registry and script-provider shape validation, with cached verdicts and diagnostics | `/src/renderer/content/registry.ts` |
| Pipe resolvers (Layer 2; HTTP content extensions and eligible board claims inform browser-vs-content routing; `.pdf` retains its browser fallback) | `/src/renderer/content/resolvers.ts` |
| URL scheme registry (`isOwnedBoardHref` tells whether a board currently owns an href's declared scheme) | `/src/renderer/content/scheme-registry.ts` |
| Load errors of a source (`LoadError`, `toLoadError`, waiting and unavailable errors) | `/src/renderer/content/source-errors.ts` |
| "Is this source missing for sure" (`isSourceMissing`), for Back/Forward and navigation | `/src/renderer/content/source-presence.ts` |
| Typed provider-error reporting for source recovery | `/src/renderer/content/source-recovery.ts` |
| Shared content-pipe source watching, moved-source rebuilding and source-link rebasing (`rebaseSourceLink`, `renamedPipe`) | `/src/renderer/content/source-watch.ts` |
| Content transformers: one archive entry, and AES-GCM decrypt and encrypt | `/src/renderer/content/transformers/ArchiveTransformer.ts`, `/src/renderer/content/transformers/DecryptTransformer.ts` |
| Document snapshot and kind (plain, locked, unlocked) | `/src/renderer/editors/content-host/document-state.ts` |
| Refused script/agent save errors | `/src/renderer/editors/content-host/save-errors.ts` |
| Save conflict and encoding dialogs | `/src/renderer/editors/content-host/save-questions.ts` |
| Save, reload and source-change checks of a text document (baseline, stamp, document queue) | `/src/renderer/editors/content-host/SourceSync.ts` |
| Text of a document held in another frame: `RemoteEdits`, the asynchronous step before the synchronous pending-edits flush | `/src/renderer/editors/content-host/remote-edits.ts` |
| Text file content actions | `/src/renderer/editors/content-host/TextFileActionsModel.ts` |
| Content host model | `/src/renderer/editors/content-host/TextFileModel.ts` |
| ILinkData helpers (pipeline fields and persistence-safe `cleanForStorage()` boundary) | `/src/shared/link-data.ts` |
| Shared filename-extension to MIME-type lookup for board files, pipes, and media | `/src/shared/mime-types.ts` |
| Atomic writer and data-file read states for main and renderer (`writeFileAtomic`, `readDataFile`, `keepAside`, `replaceFile`, `moveFileOver`, stale temporaries) | `/src/shared/node/durable-file.ts` |
| Shared path containment check | `/src/shared/path-containment.ts` |
| Inclusive byte-range parsing and response-header helpers for board pipes | `/src/shared/range-utils.ts` |
| Safe file name for captured downloads (automation capture, test host) | `/src/shared/safe-download-filename.ts` |
| What the window's pages do for a text document (`IDocumentPages`): show it, write the session, Compare with the disk version | `/src/renderer/api/pages/document-pages.ts` |
| Source pipe of a text document: create, install, watch, retry after a failed load, save, Save As, restore | `/src/renderer/editors/content-host/TextFileIOModel.ts` |
| Encryption as document state: encrypt, lock, unlock and remove, each in the document queue; writes no file | `/src/renderer/editors/content-host/TextFileEncryptionModel.ts` |
| `data:` URL provider (read-only; the URL holds the content) | `/src/renderer/content/providers/DataUrlProvider.ts` |
