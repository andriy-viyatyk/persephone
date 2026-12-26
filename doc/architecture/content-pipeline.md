# Content Delivery Pipeline

A text document's pipe, drafts, save and encryption are in [Text documents](text-documents.md); what a board
adds to the pipeline and how content reaches a board is in [Board content delivery](board-content-delivery.md).

## Overview

The content delivery pipeline (`/src/renderer/content/`) is a unified I/O layer that decouples editors from data sources. Instead of editors reading files directly, all content flows through composable pipes that combine a data source (provider) with data effects (transformers). This makes it possible to open a file inside a ZIP archive, decrypt it on the fly, and save it back -- all transparent to the editor.

The pipeline replaces scattered file I/O calls across the codebase. It handles encoding detection, file watching, caching, and serialization for session restore.

## Registry layout

The content registry is split by the kind of extension point it owns:

- `registry.ts` maps persisted provider and transformer type names to factories and
  supplies the factories that `createPipeFromDescriptor()` (`ContentPipe.ts`) uses. It contains the built-in
  provider/transformer registrations and is also the target of the script-facing
  `io.registerProvider()` API.
- `scheme-registry.ts` maps URL schemes to paired parse and resolve hooks. It normalizes scheme
  names, dispatches both the normal open pipeline and the `source-path` reconstruction path, and
  supplies hooks with `delegate()`, `handoff()`, and descriptor-based pipe creation. `handoff()`
  owns the handled-state sequence for normal opens and preserves the pipe-reconstruction delegate
  during source-path resolution. Platform and script
  registrations have separate duplicate/replacement rules; trusted and bundled-board registrations use the
  same hook contract and an existing live pipe is never changed by a later registration.
- `builtin-schemes.ts` owns the platform scheme hooks and their scheme-specific parsing and
  resolution behavior. It registers HTTP(S), data URLs, folder/editor links, Mneme links, board,
  guide, toolset, tree-category, and Git-tree schemes. `parsers.ts` and `resolvers.ts` remain the
  event-channel adapters: they dispatch registered schemes and retain the plain-file and archive
  `!` fallbacks.
- `open-actions/` is Layer 3's table for non-content outcomes recorded by Layer 1 or Layer 2:
  browser routing, folder-page creation, capability invocation, and notices. `dispatch.ts` clears
  caller input at each platform subscriber boundary and executes only the action recorded by that
  step. `link-handoff.ts` owns the handled reset/delegate/finalize sequence. Source-path pipe
  reconstruction calls scheme hooks directly and never dispatches actions.

The `pages.openUrl` validation boundary asks `scheme-registry.ts` whether a scheme is registered,
so adding a platform or script scheme does not require a second hand-maintained allow-list. Plain
filesystem paths and archive `archive.zip!entry` paths are intentionally fallbacks rather than
scheme registrations; the file adapter takes both, and the pipe resolution splits an archive path.

### `!` in names

`findArchiveSeparator` in `core/utils/file-path.ts` is the one rule for whether a `!` separates an archive from
its entry; other code calls `isArchivePath` / `parseArchivePath` and never tests for `!` itself. A `!` counts only
after a known archive extension. In an absolute local path the disk then decides: a segment that exists under its
full name is a real name; else the separator is the `!` whose left side is an existing file, else the first one, so
a missing archive is still an archive path. UNC and device paths, URLs and relative paths are never looked at (these
functions run while a document is shown), so a real name such as `data.zip!old` on a share reads as an entry. An
answer from the disk is remembered for the current turn only.

## 3-Layer Pipeline

Opening content flows through three event-driven layers. Each layer is registered as an `EventChannel` subscriber during bootstrap. Subscribers execute in LIFO order, so later registrations act as higher-priority interceptors.

```
  Caller creates ILinkData via createLinkData(href, options?)
         │
  ┌──────▼──────────────────────────────────────────────┐
  │  Layer 1 — Parsers + scheme registry                │
  │  openRawLink → openLink                             │
  │  Dispatch schemes; retain file/archive fallbacks   │
  └──────┬──────────────────────────────────────────────┘
         │  ILinkData { href, url, target?, ...fields }
  ┌──────▼──────────────────────────────────────────────┐
  │  Layer 2 — Resolvers (resolvers.ts)                 │
  │  openLink → openContent                             │
  │  Build pipe, enrich ILinkData or record action      │
  └──────┬──────────────────────────────────────────────┘
         │  ILinkData { url, pipe, pipeDescriptor, target, action?, ... }
         ├── non-content action → open-actions/ dispatcher
  ┌──────▼──────────────────────────────────────────────┐
  │  Layer 3 — Open Handler (open-handler.ts)           │
  │  openContent → page creation                        │
  │  Pass pipe to PagesModel.lifecycle.openFile()       │
  └─────────────────────────────────────────────────────┘
```

### Layer 1 — Parsers and registered schemes

`registerRawLinkParsers()` in `parsers.ts` installs the event-channel adapters. The generic
registered-scheme adapter dispatches hooks from `scheme-registry.ts`; the platform hook
implementations are in `builtin-schemes.ts`. Each hook receives the same `ILinkData` object and
enriches it. During normal opens, its delegate continues through `app.events.openLink`; source-path
reconstruction uses a dedicated parse delegate to invoke the resolver without opening a page.
Registration order is LIFO:

Before registered-scheme dispatch, the adapter lowercases only an RFC 3986 scheme prefix with at
least two characters. The remainder of the href is preserved byte-for-byte, and one-letter drive
paths are left untouched. Scheme matching and `pages.openUrl` validation are case-insensitive; the
validation boundary returns the caller's original href, while the parser owns canonicalization.
This means URL payloads and path/query casing retain their identity as hooks and providers receive
the URL.

| Adapter | Detects | Owner |
|--------|---------|---------------|
| cURL/fetch auxiliary parser | `looksLikeHttpCommand()` (`shared/http-command/`) | `parsers.ts` |
| Registered scheme dispatcher | Platform schemes such as `https://`, `data:`, `mneme://`, `persephone-guide://`, `persephone-board://`, and `tree-category://`; script schemes use the same hook contract | `scheme-registry.ts` + `builtin-schemes.ts` |
| File fallback | Everything else, including plain paths and `file://` URLs | `parsers.ts` |

A command is untrusted text and opening it sends the request, so the app reads no local file for it: a command
that names one is not opened, and a notice says why (`core/utils/http-request.ts`).

The scripting/MCP `pages.openUrl` boundary applies the same pipeline-input validation before
dispatch. In addition to HTTP(S), `file://`, Windows/UNC paths, and `data:` URLs, it accepts
any URL whose scheme is currently registered. Built-in schemes are loaded before validation;
script registrations are session-scoped and are therefore accepted by the same registry lookup.

**Fragment extraction.** A trailing `#fragment` on an incoming href is an in-document anchor, not part of the path, so the file, `mneme://`, and `persephone-guide://` parsers split it off into the ephemeral `data.fragment` hint (URL-decoded, without the `#`) before resolving. This is done **only for real URLs** (`file://`, `mneme://`, `persephone-guide://`), never for a bare filesystem path: in a URL a literal `#` must be percent-encoded as `%23`, which makes the split unambiguous, whereas `#` is a legal character in Windows file and folder names (`C:\notes\C#\readme.md`). The HTTP parser leaves fragments in the URL, where the browser handles them.

**Mneme names.** A Mneme document has three text forms, and `src/shared/mneme-link.ts` is the only encoder and
decoder. The *address* `{root}/{path}` is what the MCP tools, `MnemeProvider` config and tree categories take. The
*link* `mneme://…`, percent-encoded where a character would break a link or Markdown, is what the rest of the app
holds. The server's *resource URI* `mneme://{root}/{path}` is unencoded and stays at the MCP boundary. Older stored
links hold the raw name: the `mneme://` parser alone opens the raw form, when the decoded document does not exist and
the raw one does.

**`file://` links.** `normalizeFileUrl()` (`link-utils.ts`) turns a link into a native path, a host into a UNC
path; a literal `#` or `?` stays part of the name. `isRemoteFileUrl()` marks a link to a share: only an act of the
user may read it, so link tiles and board content resources, which read by themselves, refuse it.

Scheme hooks can use `context.handoff()` after preparing their data. In the open phase the shared
`link-handoff.ts` helper resets `data.handled`, calls the existing delegate, then marks the data
handled. During source-path reconstruction it only calls the supplied delegate, preserving the
parse-to-resolver pipe-building path without entering page opening or changing `data.handled`.
`context.delegate()` remains available for hooks that need custom handled-state behavior. Hooks
classify outcomes; they record a typed `data.action` for non-content effects instead of showing UI,
opening pages, launching URLs, or invoking capabilities themselves.

### Layer 2 — Resolvers

Registered in `resolvers.ts` via `registerResolvers()`. Each resolver uses `resolveUrlToPipeDescriptor()` (from `link-utils.ts`) to create a pipe descriptor, then `createPipeFromDescriptor()` (from `ContentPipe.ts`) to instantiate the pipe. It enriches the `ILinkData` object and forwards content outcomes on `app.events.openContent`; non-content outcomes are returned as typed actions for the action dispatcher. Each parser and resolver subscriber enters through `runOpenStep()`, which clears any action supplied by a caller before that step runs.

- **File resolver** (fallback) -- resolves file paths and archive paths (with "!") to pipe descriptors. Resolves target editor via `editorRegistry.resolveId()`. Explicit **browser intent** (`data.target === "browser"` or a `browserMode` is set) normalizes the path to a `file://` URL via `toFileUrl()` and records a browser action. A plain (non-virtual, non-archive) path is `stat`-ed via `app.fs.stat()` and, if it is a **directory**, records a folder-page action. The executor creates an empty page with the Explorer panel rooted at the folder, then assigns its id to the ephemeral `data.openedPageId` output. Directories never produce a content pipe. `openedPageId` is an output for callers such as `pages.openPath()`; it is not an input and is stripped before link data can be persisted.
- **HTTP resolver** -- resolves HTTP/HTTPS URLs to pipe descriptors. A content-extension set decides whether a URL is content or should open in the browser; once it is content, the normal editor registry resolves the built-in editor and the merged resolver may select an eligible board. URLs without recognized extensions (or explicit browser intent) record a browser action. cURL/fetch requests with `Accept` headers use header-based editor resolution.

  The set is intentionally separate from editor matching. `.pdf` remains in it with a browser-fallback override: a qualifying board wins, and without one the browser tab renders it natively. Registered built-in editors and eligible boards otherwise follow the same resolution path as local files.
- **Guide resolver** -- resolves `persephone-guide://<corpus-path>[#fragment]` to a read-only `GuideProvider` pipe targeting the Markdown editor. The corpus path is relative to the application-shipped guide index and omits the `.md` suffix; the fragment is carried as the ephemeral navigation hint. The provider's fragment-free `sourceUrl` is the stable scheme identity used in persisted source links.
- **Image-edit action** -- when `data.target === "image.edit"` and `data.url` is a `data:image/*` URL, the resolver records a capability action. The executor imports the image as a **new untitled drawing** through the image editor's open flow. Import-only: the drawing is a new page, never bound to (so never overwriting) the image source. Accepts only data URLs -- a caller with an http/file image converts it to a data URL first.

### Layer 3 — Open actions

`open-actions/dispatch.ts` consumes each recorded non-content action once and marks it handled after
execution. `browser.ts` owns browser-page routing, browser mode and OS-default policy; it also
preserves board `openExternal` grant checks, board logging, unattributed-popup confirmation, and
internal fallback behavior. `folder-page.ts` creates directory pages. An executor that opens a page in this window
(browser, folder, image edit) reports it in `openedPageId`, so the opener can return the page.
`capability.ts` invokes `image.edit` and `http.request.open` with their existing feedback, and runs a board
link handler (`capabilities.invokeLinkHandler`). `notice.ts`
shows already-translated warning or error messages. The `content` action is a no-op marker; content
continues through `openContent` to `open-handler.ts`. `cleanForStorage()` removes `action`, and
`StoredLinkData` does not include it.

| Action kind | Executor | Effect |
|---|---|---|
| `browser` | `browser.ts` | Routes to a Browser page, configured profile, internal Browser, or OS handler under the existing board policy. |
| `folder-page` | `folder-page.ts` | Creates an Explorer-rooted page and records `openedPageId`. |
| `capability` | `capability.ts` | Invokes `image.edit`, `http.request.open` or a board link handler and reports failures. |
| `notice` | `notice.ts` | Shows a warning or error notice. |
| `content` | No-op | Continues through the existing content hand-off to `openContent`. |

Browser routing honors `browserPageId` (route to a specific Browser page), `browserMode`
(`os-default` → the shell, `internal` / `profile:<name>` / `incognito` →
`pages.openUrlInBrowserTab()`), and otherwise the `link-open-behavior` setting.

When an OS-default launch originates from a board, the board's `openExternal` permission gates
launching outside Persephone. Without that permission, HTTP(S) links open in an internal Browser
tab and an info entry is appended to the board log; other schemes remain blocked and are logged as
warnings.

The `resolveUrlToPipeDescriptor()` utility is also used by tree providers to create pipes from URLs without going through the event channel system.

### Layer 3 — Open Handler

Registered in `open-handler.ts` via `registerOpenHandler()`. Uses the pipe's `logicalPath` to obtain the full file path (provider source plus a non-empty archive entry), keeping archive-path formatting with the pipe. Cleans the `ILinkData` via `cleanForStorage()` (removes pipeline-only and one-shot navigation fields) and stores the resulting `StoredLinkData` as `IEditorState.sourceLink`. Then either:
- Opens a new page via `pages.lifecycle.openFile(filePath, pipe, { sourceLink })` -- the page owns the pipe.
- Navigates an existing page via `pages.lifecycle.navigatePageTo()` (when `data.pageId` is set). The lifecycle consults its registered open interceptors before normal page navigation; `BoardPageRouter` handles single-instance board matches by delivering the source to the existing page, activating it, and disposing the incoming pipe. Otherwise normal page navigation owns or disposes the pipe according to its navigation path.

Board source delivery uses the full resolved `sourceLink.url` (including archive entry identity where applicable), with the provider URL and file path as lifecycle fallbacks. An optional private-session handle is forwarded separately as transient open context: a new editor registers it, while an existing singleton enqueues the source with it. `cleanForStorage()` strips that handle, so it is never persisted in the source link.

Normal page creation and navigation forward the ephemeral **navigation hints** to the editor: `revealLine`/`highlightText` scroll/highlight a text editor, `diffFrom`/`diffTo` (each an `ILinkDiffRevision` — `unstaged` / `staged` / `head` / `commit`, where a `commit` with an empty hash denotes the empty tree) preselect the two sides of a File Diff comparison, and `fragment` scrolls to an in-document anchor. The singleton-board route delivers its source context to the existing board page instead.

Most hints are consumed only on a **fresh editor build**, never on a reuse/activate path, so they cannot perturb an already-open page. `fragment` is the deliberate exception: an anchor link into a document that happens to be open already is still a jump request, so it is applied on every exit of both open paths — including the editor-reuse early returns and `openFile`'s existing-page dedupe — through the optional `EditorModel.revealFragment?(fragment)` hook (same opt-in shape as `onNavigationReuse?()`; editors without in-document anchors simply don't implement it). A fragment also does **not** join `revealLine`/`highlightText` in forcing the Monaco text editor: those hints address lines and therefore need Monaco, whereas an anchor must keep the language preview editor (e.g. the Markdown view) that renders the headings it points at.

The `sourceLink` (`StoredLinkData`, the persistence-safe subset of `ILinkData`) is stored in `IEditorState.sourceLink` and persisted across app restarts. It records the page's origin (URL, target editor, title, ILink metadata, HTTP fields, etc.). It is not informational only: Back/Forward, retry and boards rebuild the pipe from it, so a text document's source is changed through one method that rebases the link: see [Text documents](text-documents.md). `pipeForStoredSource()` (`rebuild-pipe.ts`) ignores a stored descriptor for a local path other than the stored file path, and rebases the link on the pipe it builds.

## Content Pipe

The content pipe implementation uses lazy original reads for write transforms and keeps a text page's unsaved work in a separate draft store, not in a second pipe (see [Text documents](text-documents.md)).

`IContentPipe` is the central abstraction. It composes one `IProvider` with zero or more `ITransformer` instances. The interfaces are in
`src/renderer/api/types/io.pipe.d.ts`, `io.provider.d.ts` and `io.transformer.d.ts`.

### Read flow

```
provider.readBinary() → transformer[0].read() → transformer[1].read() → ... → result
```

`readText()` adds encoding detection after the binary chain: `readBinary() → decodeBuffer()`.
Binary/range pipe reads accept an optional `AbortSignal`; `ContentPipe` passes it to the provider
and each transformer so cancellation reaches the underlying source. The renderer's provider-operation
policy leaves board-provider `readBinary()`, `readRange()`, and `stat()` without a deadline; teardown,
superseded work, or an explicit higher-level timeout aborts the signal instead. `stat()` still counts
against the shared control-request cap, while reads do not. `writeBinary()` and watch subscription
operations use the service request deadline. The service host does not add a second provider timer.

### Live stage status

Providers and transformers may expose a transient `status` snapshot and an optional
`onStatusChange(callback)` subscription. A status has a state (`idle`, `connecting`, `active`,
`done`, or `error`) and may include text, detail, byte progress (`loaded` and optional `total`),
and a byte-per-second rate. Status is runtime state; it is not written to the persisted pipe
descriptor.

`IContentPipe.stages` returns fresh read-only snapshots in read order: the provider first, then
each transformer. Every entry has its `role`, `type`, `displayName`, and optional current `status`.
`summary` returns an error status when a stage has errored, otherwise the most recently updated
stage status; it is `undefined` when no stage has reported status. Subscribe to
`pipe.onStatusChange(callback)` to observe changes across all stages. The pipe attaches to a
stage's own status notifications only while it has listeners and returns a disposer from each
subscription.

The built-in board `ProxyProvider` forwards service-provider status through this same stage
contract. Status observation does not start a board service by itself; it waits until an operation
has attached a live service lease. Board service providers implement `status(config, emit)` and
return a disposer, as described in the board authoring guide.

### Write flow

```
result → ... → transformer[1].write(data, readOriginal) → transformer[0].write(data, readOriginal) → provider.writeBinary()
```

Transformers are walked in reverse order. Each receives the new data and a lazy `readOriginal()` callback for the original data at that stage. `ArchiveTransformer` invokes it to rebuild the archive around the modified entry; transforms that do not need the original avoid reading the provider. The callback memoizes each stage and returns an empty buffer when the provider has no existing content.

`writeText()` encodes the string first: `encodeString() → writeBinary()`.

### Archive entries

A pipe on an archive entry has one `ArchiveEntryProvider` and no `archive` transformer. Its stored form is
unchanged: a `file` provider plus a first `archive` transformer. `content/archive-entry-form.ts` converts between
the two for `createPipe()`, `createPipeFromDescriptor()` and `toDescriptor()`, so code that asks for the stored
type uses `toDescriptor()`, and code that asks whether a pipe reads a local file uses `isFileBackedPipe()`. The
provider's `sourceUrl` is the archive file. Its `stat()` answers for the entry, with the archive's `mtime`, and
carries the archive's `stamp`.

`archiveService` is the only writer of an archive; `ArchiveTransformer.write` only builds bytes. Every change runs
through its `rewrite()`: one at a time per archive, across windows by a Web Lock (`core/utils/window-lock.ts`);
reads take no window lock. The archive is **fully saved or unchanged**: a complete sibling is renamed over it
(`replaceExistingFile`), after a check that the archive did not change meanwhile. It is never written in place: an
archive with several hard links, or in a folder where no file can be created, is refused, as are a locked or
read-only one and one whose entry names cannot be kept. A missing archive is not created.

Board providers may opt into transactional chunked writes by declaring `writable: true` and
implementing `writeBegin(config, { signal })`, `writeChunk(handle, bytes, { signal })`,
`writeCommit(handle, { signal })`, and `writeAbort(handle)`. The renderer exposes these through
`IProvider.beginWrite()`; each chunk is at most 1 MiB and a service may hold up to 16 open write
sessions. Operations use the shared provider deadline and cancellation aborts the session. A
provider that does not implement the complete chunked-write contract keeps the bounded
`writeBinary()` path (up to 256 MiB). All three write sessions (file, proxy, host) share
`WriteSessionLifecycle` (`src/shared/write-session-lifecycle.ts`); abort waits for the running
operation to finish before cleanup.

Cross-tree file copy and move are owned by `TreeTransfer` in
`content/tree-providers/TreeTransfer.ts`, the entry point. Each call creates a `TransferRun`
(`TransferRun.ts`), which holds the per-call state and runs the phases: plan (walk and validate
source trees), copy (resolve name conflicts, create destination folders and copy files), delete moved
sources (only after their complete copy succeeded), and cancel finalization. Per-file content
copying lives in `copyPipeContent(sourcePipe, targetPipe, { signal, onBytes })`
(`copy-pipe-content.ts`): size check, range chunking, buffered fallback, and write-session commit or
abort; the caller owns both pipes. Public types and small helpers are in `tree-transfer-model.ts`.
Tree UI entry points call `runTreeTransfer` (`components/tree-provider/tree-drop-actions.ts`, which
takes an options object) for different-tree operations. `isTransferOntoItself`
(`tree-provider-capabilities.ts`) is the one rule for an item that would be written onto itself (same
backing store, same path): `runTreeTransfer` leaves it out and `TransferRun` skips it, so it is never
deleted as a moved source. Among the other operations, same-tree rename and local-to-local copy keep
their provider fast paths. When the target provider supports chunked writes, files stream through
bounded reads and writes; otherwise the existing bounded write path applies.

A transfer source needs `stat()` to report whether an entry is a directory. `treeStatLinkKind(stat)`
(`src/ipc/module-service-channels.ts`) is the one rule for the stat's `linkKind`: it uses the reported
`linkKind` and otherwise derives it from `isDirectory`. The host (`copyTreeStat`) and
`ProxyTreeProvider.statTransferPath` both use it, so a board tree `stat()` without `linkKind` works as a
source, and a `deleteMode` on a directory without `linkKind` is accepted.

### Conditional capabilities

- `writable` -- true only if the provider is writable and no transformer declares `writable: false` (the archive
  transformer does for a format other than ZIP).
- `watch` -- delegates to `provider.watch()` if supported. Returns a `() => void` disposer.

## Built-in Providers

| Provider | Type | Writable | Watch | Description |
|----------|------|----------|-------|-------------|
| `FileProvider` | `file` | Yes | Yes | Local file read/write via `fs`. Debounced watch (300ms). |
| `ArchiveEntryProvider` | `archive-entry` | ZIP formats | Yes | One entry of an archive through `archiveService`; watches the archive file. Stored as `file` + `archive`. |
| `HttpProvider` | `http` | No | No | HTTP/HTTPS fetch via `nodeFetch`; adds the content-pipe default User-Agent only when the caller supplied none. Supports method, headers, body. Keeps the result of the first full read; `createReadStream()` fetches again, and a `clone()` starts empty. |
| `GuideProvider` | `guide` | No | No | Read-only access to application-shipped Markdown guides through `persephone-guide://`; strips front matter and returns UTF-8 body bytes. Reads through `GuideSource` (`src/renderer/guides/guide-source.ts`). |
| `DataUrlProvider` | `data` | No | No | Decodes a `data:` URL; the content is in the descriptor. |
| `MnemeProvider` | `mneme` | Yes | Yes | One Mneme document. Writes text with `write` and binary content with `upload`; watches the resource; `stat()` gives size and `mtime`; raises `SourceWaitingError` while Mneme is not connected. |
| `ProxyProvider` | board-declared type | Depends on service | Service-defined | Renderer-side delegate to a trusted board's module service over that window's optional `MessagePort` lease. Whole-resource fallback reads and writes are bounded by the buffered payload limit; providers may also expose ranged reads. Provider-operation deadlines and control-request classification are defined by the renderer policy. |

A source that was opened through a session (a `session-src` handle) is never fetched without one.

All providers implement `toDescriptor()` for serialization and `sourceUrl` for display/identity. `FileProvider.stat()` answers `exists: false` only when the file is really not there; a locked or denied file, or a drive or share that is away, throws. `HttpProvider` builds request headers at call time so its default `CONTENT_USER_AGENT` is not written into the descriptor; an explicitly supplied User-Agent, including one with different casing, wins. `nodeFetch` remains header-neutral because REST requests must send exactly the headers the user supplied. `GuideProvider` is the intentional encoding exception: its packaged corpus has a known UTF-8 encoding, so it decodes the source to remove front matter before returning body bytes.

## Built-in Transformers

| Transformer | Type | Persistent | Description |
|-------------|------|------------|-------------|
| `ArchiveTransformer` | `archive` | Yes | The stage that scripts build and the stored form names; a `file` pipe of the same archive becomes an `ArchiveEntryProvider`. |
| `DecryptTransformer` | `decrypt` | No | AES-GCM encrypt/decrypt via `shell.encryption`. Non-persistent -- password must never be serialized to disk. |

The `persistent` flag controls whether the transformer appears in `toDescriptor()` output. Non-persistent transformers are excluded from serialization but still participate in `clone()` (in-memory only).

## Related Documentation

- [Architecture Overview](./overview.md#content-delivery-pipeline) -- the pipeline in one paragraph
- [Text documents](./text-documents.md) -- the pipe of a document, drafts, save and encryption
- [Board content delivery](./board-content-delivery.md) -- board providers, stream hosts, content resources, media
- [Editors](./editors.md) -- Editor system that consumes pipes
- [Scripting](./scripting.md) -- Script `io` namespace for pipe access
- [Pages Architecture](./pages-architecture.md) -- Page lifecycle and pipe ownership
