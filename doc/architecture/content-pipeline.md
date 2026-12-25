# Content Delivery Pipeline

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

### Board provider and scheme registrations

A trusted or bundled board contributes providers through the manifest's `contentProviders` array. Each
declaration pairs a persisted provider `type` with one or more URL `schemes`; the type is registered
verbatim and the scheme registry resolves those schemes through the normal Layer 1/Layer 2 hooks.
Board provider types must contain `/`, because un-namespaced provider types are reserved for the
platform. The board author therefore owns the stable namespace (`acme/torrent`, for example); it is
not derived from the mutable board display name or install path.

Provider types and schemes have one owner. Platform registrations and the hard-reserved names
(`http`, `https`, `file`, `data`, `blob`, `mneme`, and every `persephone-*` scheme) cannot be
claimed by a board. Among board registrations, the first registration wins; a later collision is
rejected and retained as a Board Info registration issue with the existing owner. A trust refresh
rebuilds board-owned registrations, so untrusted, disabled, or removed boards no longer own their names.
New independent registration issues produce a toast once and remain in Board Info; unchanged
refreshes do not repeat the toast.
`permissions: ["contentProviders"]` discloses the requested surface and participates in service
lifecycle metadata; the `contentProviders` array is the functional provider-registration axis.

The same registered-scheme lookup is used by `pages.openUrl` and by browser page-initiated
navigation. A registered custom scheme is therefore routed into `openRawLink` rather than being
left for Chromium's navigation machinery.

### Board tree providers

A `contentProviders` entry may set `tree: true`. The module service registers `list` and `stat` handlers through
`persephone.treeProviders.register`; optional `mkdir`, `rename` and `delete` handlers define the supported
mutations. The renderer's `ProxyTreeProvider` sends requests through the shared provider client, which parses every
result once (`parseProviderResult` in `src/ipc/provider-wire.ts`), and requires each file link to use a scheme owned
by that board. The calls use the module-service provider channel and its shared deadline policy.

`persephone.openTree()` opens an Explorer page for one of the caller's declared tree types. The
`{ type, config, rootPath }` descriptor is persisted and `config` stays opaque to core; a board stores connection
references there, not credentials.

A provider may implement `watch(config, path, onChange)`. The host asks the service to watch the root and the
folders expanded in each Explorer. The board decides how to detect changes and returns a synchronous disposer; a
notification makes the host list that folder again. Wanted watches are restored when the provider registers again
after a service restart. A tree without `watch` is refreshed by hand.

A listing may mark a folder `readOnly: true`. On the tree root it disables writes for that connection's Explorer
tree even when the provider type supports writes; the service still enforces its own access rules. Copy and move
between trees use `TreeTransfer` (see [Content Pipe](#content-pipe)). URL scheme claims of boards are described in
[Board link handlers](capabilities.md#board-link-handlers).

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
dispatch. In addition to HTTP(S), `file://`, Windows/UNC paths, and `data:` URLs, it accepts the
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
internal fallback behavior. `folder-page.ts` creates directory pages and reports `openedPageId`.
`capability.ts` invokes `image.edit` and `http.request.open` with their existing feedback. `notice.ts`
shows already-translated warning or error messages. The `content` action is a no-op marker; content
continues through `openContent` to `open-handler.ts`. `cleanForStorage()` removes `action`, and
`StoredLinkData` does not include it.

| Action kind | Executor | Effect |
|---|---|---|
| `browser` | `browser.ts` | Routes to a Browser page, configured profile, internal Browser, or OS handler under the existing board policy. |
| `folder-page` | `folder-page.ts` | Creates an Explorer-rooted page and records `openedPageId`. |
| `capability` | `capability.ts` | Invokes `image.edit` or `http.request.open` and reports failures. |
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

The `sourceLink` (`StoredLinkData`, the persistence-safe subset of `ILinkData`) is stored in `IEditorState.sourceLink` and persisted across app restarts. It records the page's origin (URL, target editor, title, ILink metadata, HTTP fields, etc.). It is not informational only: Back/Forward, retry and boards rebuild the pipe from it, so a text document's source changes only through `TextFileIOModel.setSource()`, which rebases the link. `pipeForStoredSource()` (`rebuild-pipe.ts`) ignores a stored descriptor for a local path other than the stored file path, and rebases the link on the pipe it builds.

## Content Pipe

The content pipe implementation uses lazy original reads for write transforms and keeps a text page's unsaved work in a separate draft store, not in a second pipe.

`IContentPipe` is the central abstraction. It composes one `IProvider` with zero or more `ITransformer` instances.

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
backing store, same path): the entry point leaves it out and `TransferRun` skips it, so it is never
deleted as a moved source. Among the other operations, same-tree rename and local-to-local copy keep
their provider fast paths. When the target provider supports chunked writes, files stream through
bounded reads and writes; otherwise the existing bounded write path applies.

A transfer source needs `stat()` to report whether an entry is a directory. `treeStatLinkKind(stat)`
(`src/ipc/module-service-channels.ts`) is the one rule for the stat's `linkKind`: it uses the reported
`linkKind` and otherwise derives it from `isDirectory`. The host (`copyTreeStat`) and
`ProxyTreeProvider.statTransferPath` both use it, so a board tree `stat()` without `linkKind` works as a
source, and a `deleteMode` on a directory without `linkKind` is accepted.

### Conditional capabilities

- `writable` -- true only if the provider is writable AND all transformers implement `write`.
- `watch` -- delegates to `provider.watch()` if supported. Returns a `() => void` disposer.

### Following moved file sources

Local file watches are owned by the main-process `PathWatchService`; renderer providers subscribe
through the shared path-watch client. The service reports a `moved` change only after validating
that the old path is missing and the destination exists. Moves initiated by Persephone register
an intent before the filesystem operation. External file renames can be followed when the same OS
watcher reports the destination and its file identity (`dev` and `ino`) matches the subscribed
file. The board bridge translates this internal event to its existing deleted/created contract.

A lost watch is recovered by main, for every renderer consumer. A subscription whose watcher ends (folder
deleted, or a drive or share away) keeps its record and waits; `PathWatchRecovery`
(`/src/main/os/path-watch-recovery.ts`) checks it again, serially per volume, with growing delays and no timer
when nothing waits. A deleted target gives a `deleted` change, a target that cannot be reached gives nothing,
and a target that is there again gives `rescan`. `probePath` (`/src/main/os/path-watch-paths.ts`) is the one rule
for deleted versus unreachable. A subscription made while its volume is away is accepted and waits. Board `watch`
is the exception: it sets `endOnLoss` and still ends with `removed` or `error`. `ended` for renderer subscriptions
means only "no more" (`error` when the subscription could not start, `revoked`). The path-watch diagnostics summary
shows how many subscriptions wait (`waitingCount`).

`FileProvider.watch()` forwards a confirmed move as `("moved", { newPath })`. Pipe owners use
`watchSourceMove()` to handle it separately from ordinary change/recovery notifications. They
rebind with `IContentPipe.cloneForMovedSource(newPath)`, which creates a provider for the new path
and updates path-aware transformers such as `ArchiveTransformer` while preserving other
transformers and encoding. Text editors change their source through `TextFileIOModel.setSource()`,
the one writer of pipe, `filePath`, `title` and `sourceLink`; it disposes the old pipe and watches
the new source. Text and image editors rebase `sourceLink` with `rebaseSourceLink()` and do not
reread the open content.

### Missing providers and recovery

`createProviderFromDescriptor()` preserves a valid descriptor even when its provider type is not
currently registered. It returns a restorable `MissingProvider` whose `toDescriptor()` returns the
original descriptor unchanged; an operation rejects with a typed error naming the provider and,
when available, its declaring board. A malformed descriptor (not an object or without a string
`type`) still throws immediately.

The placeholder waits for provider declarations to finish their initial load, then resolves a
trusted or bundled board's registered factory on demand and caches the resulting delegate. This
lets a pipe restored while its board was untrusted recover on a later operation after registration
is refreshed, without replacing the pipe or its descriptor. The delegate's optional capabilities
are forwarded dynamically: `stat()` falls back to reading and measuring when needed, and ranged
stream support appears only after the delegate exposes it. Registry availability notifications
remain available to watchers so persisted pages can retry after declarations change. `ProxyProvider`
owns lazy service acquisition; the registry does not acquire a service lease or impose an additional
deadline on provider reads.

## Built-in Providers

| Provider | Type | Writable | Watch | Description |
|----------|------|----------|-------|-------------|
| `FileProvider` | `file` | Yes | Yes | Local file read/write via `fs`. Debounced watch (300ms). |
| `ArchiveEntryProvider` | `archive-entry` | ZIP formats | Yes | One entry of an archive through `archiveService`; watches the archive file. Stored as `file` + `archive`. |
| `HttpProvider` | `http` | No | No | HTTP/HTTPS fetch via `nodeFetch`; adds the content-pipe default User-Agent only when the caller supplied none. Supports method, headers, body. Re-fetches on each read (no internal caching). |
| `GuideProvider` | `guide` | No | No | Read-only access to application-shipped Markdown guides through `persephone-guide://`; strips front matter and returns UTF-8 body bytes. |
| `ProxyProvider` | board-declared type | Depends on service | Service-defined | Renderer-side delegate to a trusted board's module service over that window's optional `MessagePort` lease. Whole-resource fallback reads and writes are bounded by the buffered payload limit; providers may also expose ranged reads. Provider-operation deadlines and control-request classification are defined by the renderer policy. |

A source that was opened through a session (a `session-src` handle) is never fetched without one.

All providers implement `toDescriptor()` for serialization and `sourceUrl` for display/identity. `FileProvider.stat()` answers `exists: false` only when the file is really not there; a locked or denied file, or a drive or share that is away, throws. `HttpProvider` builds request headers at call time so its default `CONTENT_USER_AGENT` is not written into the descriptor; an explicitly supplied User-Agent, including one with different casing, wins. `nodeFetch` remains header-neutral because REST requests must send exactly the headers the user supplied. `GuideProvider` is the intentional encoding exception: its packaged corpus has a known UTF-8 encoding, so it decodes the source to remove front matter before returning body bytes.

## Board stream-host delivery

`editorKind: "stream-host"` is the no-materialization custom-editor variant. Persephone owns the
page's `IContentPipe` but does not create the text-host or cache-file path used by `content-host`,
and it does not call `ensureContentPath()` for the board. `persephone.host.streamUrl()` is available
to both content-host and stream-host pages and returns an origin-local
`board://<host>/__pipe/<pageId>` URL.

The range path deliberately stays renderer-mediated because the renderer owns the composed pipe:

```
board fetch(Range)
  → board:// protocol handler in main
  → BoardPipeService → board-pipe:read IPC
  → board-pipe-handler in the owning renderer
  → page's IContentPipe
  → byte reply back through main
```

The handler parses one inclusive byte range, returns `206` with `Content-Range` and
`Accept-Ranges: bytes`, and returns `416` with `bytes */<total>` for an unsatisfiable range. A
transformer-free provider with `createReadStream()` is read directly for bounded chunks; transformed
pipes and providers without a stream are read through a bounded in-memory buffer. Each IPC chunk is
limited to 1 MiB and fallback buffering is limited to 256 MiB. A board-backed `ProxyProvider` uses
that direct ranged path when its service implementation supplies `readRange`; otherwise a range is
buffered before it is sent to the board. Cancellation releases the pending request even when the
provider does not observe the signal; cooperative providers can also stop their underlying work.

## Board content resources

`persephone.content.open(link, options?)` resolves a file path, `file:` URL, archive entry,
HTTP(S) URL, `data:` URL, or registered board scheme without creating a page. It eagerly resolves
the logical post-transform size, then returns `{ url, size, contentType }`, where `url` is an
origin-local `board://<host>/__pipe/resource/<opaque-id>` endpoint for in-frame consumers such as
`fetch`, media elements, and pdf.js. The endpoint supports byte ranges and is owned by the calling
board frame/page: reload, replacement, and page close revoke it and release pending reads. Because
size resolution can wait on an unbounded provider read, a positive `timeoutMs` is an explicit
escape hatch; it aborts and disposes the pending resource.

A board's own scheme, served by its own content provider, opens with the `service` permission; the provider's `stat`
must give `size`. A scheme of another board is refused.

A resource follows the rules of the board. An HTTP(S) link needs the `network` permission, and its `HttpProvider` must
carry the board's network policy and the page's session handle; `BoardContentResources.open` refuses a pipe without the
policy. A request on a route that the user chose (Tor, a proxied profile) looks up no name with the local resolver. A
file outside the board's scope needs file access, and so does a Mneme document: `fileSystem: "full"`, unless it is the
page's own source or a document that the board was opened with (with `fileSystem: "board"`, also one of its context
items).

## Media editor delivery

For pipe-backed sources, the video/audio editor keeps the page's `IContentPipe` as the source of
truth. HLS (`.m3u8`) URLs remain direct player sources; local and HTTP sources use a main-side HTTP
streaming session, while archive entries and other non-local sources use the same session backed by
the owning renderer's pipe. The editor publishes that pipe under a fresh opaque resource id in the
renderer-local board-pipe handler; the main process claims the id for the requesting renderer when
creating the session, rejecting ids already registered as resources. The session reads ranges by
that id, including transformed/archive data, so the player does not need a materialized source
file. Sessions are transient: replacing the source or disposing the editor deletes the session and
unregisters its resource, and the streaming URL is not persisted. When a page id is available, it
is retained only as cleanup metadata. VLC uses the session URL for non-HLS sources, keeping the
in-app player and external player on the same source.

The video editor classifies HLS, HTTP, local-file and pipe-backed sources in one start flow. A
reopen can transfer a newly resolved pipe to the existing editor only when its pipe-backed source
is in a failed state; healthy sources leave the fresh pipe with the page lifecycle to dispose.
Pipe-backed video, image and text editors use `source-watch.ts` to subscribe to source changes,
provider recovery, and moved-file events through one disposer. Each editor supplies callbacks for
its existing behavior; moved sources are rebuilt with the archive-entry path preserved. The helper
reuses `source-recovery.ts` for typed provider-error reporting, which deduplicates repeated
notifications when its caller supplies the previous error message. Video stream-session lifecycle,
including request ids and pipe-resource registration, is owned by `VideoStreamSession` in the video
editor folder.

Window recordings are written as temporary MP4 or WebM files under the app data `recordings`
folder, then opened through the normal video-editor path when requested by the user. A recorder-
owned recording page offers Save as… and Discard. Closing that page deletes its unsaved file after
the last duplicate page closes; app quit, window close, and moving the page to another window keep
the file. A recording that fails, or whose window goes away, keeps what was written (under the partial
name when the rename fails); only Cancel and an empty file delete it. Startup cleanup removes empty partials and
temporary recordings older than seven days.

## Built-in Transformers

| Transformer | Type | Persistent | Description |
|-------------|------|------------|-------------|
| `ArchiveTransformer` | `archive` | Yes | The stage that scripts build and the stored form names; a `file` pipe of the same archive becomes an `ArchiveEntryProvider`. |
| `DecryptTransformer` | `decrypt` | No | AES-GCM encrypt/decrypt via `shell.encryption`. Non-persistent -- password must never be serialized to disk. |

The `persistent` flag controls whether the transformer appears in `toDescriptor()` output. Non-persistent transformers are excluded from serialization but still participate in `clone()` (in-memory only).

## Text document: pipe, drafts, save and encryption

A text host (`TextFileModel`) has one pipe, to its source, owned by `TextFileIOModel`, whose
`setSource()` is the only writer of pipe, `filePath`, `title` and `sourceLink` after construction. Unsaved work
and the knowledge of what the source holds are kept beside it. Four rules hold for every operation:

- A document is `{ content, password }`, its **snapshot** (`document-state.ts`). A result computed
  asynchronously is applied only while the snapshot it was made from is still current, so text typed
  meanwhile stays. There is no version counter.
- Save, reload, watcher events and encryption changes of one document run in one queue
  (`SourceSync.queue`). No dialog is open inside the queue.
- An editor that writes into the host late (debounce) overrides
  `TextHostEditorModel.flushPendingEdits()`. It is called before a save, a reload and an encryption
  change. Text held in another frame is asked for first, through `TextFileModel.remoteEdits`
  (see [the content bridge](editors.md#custom-editor-boards)).
- An unlocked encrypted document never reaches the disk as plain text.

### Drafts

`EditorDraftStore` (`api/editor-draft-store.ts`) owns one draft file, `{id}_{name}.txt` in the cache
folder: `{id}_draft.txt` for text, `{id}_annotations.txt` for image annotations. It takes the text and
password when the write starts, writes UTF-8 to a temporary file and renames it, and encrypts when
there is a password, with no plain-text fallback. A failed write is reported once per failure streak
and retried. `flush()` rejects when the text cannot be written; `dispose()` waits for a running write,
so no file appears after the page's cache files were deleted. For a session-only page the id is kept
in memory (`editorCache.keepInMemory`) and no file is written. Hosts without a page (`skipSave`)
write no draft.

A draft waits for a pause, but at most 10 seconds after the first change that no write has taken, so a
text that never pauses (a streaming log) is written too. The window state follows the same rule
(`debounce`'s `maxWait`, `limitedDelay` in `shared/utils.ts`).

Restore reads the draft of a `modified` host; a draft never changes `state.encoding`. A draft that
exists but cannot be read throws `DraftReadError`, and the page becomes the "restore failed"
placeholder. A missing draft loads the source and tells the user. A `{id}.txt` draft, the old form, is
read when the new file does not exist (`decodeLegacyDraft`) and is deleted only after the new form is
written.

The other cache files of a page belong to `editorCache` (`api/editor-cache.ts`).

### Source state and save

`SourceSync` (`editors/content-host/SourceSync.ts`) owns the **baseline** (the snapshot equal to the
source, in memory only) and the **stamp** (`mtime` and `size`) with the source's own encoding, both
persisted in the host descriptor. A stamp without `mtime` cannot prove that a file is unchanged.

A watcher event with the known stamp is ignored, which is how our own save stays quiet. A document
without edits is reloaded; one with edits keeps its text and remembers that the source changed. A
deleted source marks the document modified and keeps the draft. A reload keeps an unlocked document
unlocked when its password opens the new cipher text, and never unlocks a locked one.

`SourceSync.loadError` is set while the source exists, or cannot be judged, and was never read: the text is
unknown, not empty. A missing file is not a load error; the document is marked deleted. A `stat` that throws never
marks a document deleted or modified. While `loadError` is set the page shows its loading shell with the reason and
Retry instead of the editor (`api/pages/page-load-state.ts`), nothing is shown, drafted, saved or encrypted, and a
script that reads or writes the content gets the reason as an error (`TextFileModel.assertLoaded`). Retry, a
watcher event, a provider becoming available and opening the file again load it again. A Mneme document that is not
connected yet has the `waiting` kind. A page with a draft shows the draft.

A save compares the stamp first and reads the source when the stamp is suspect. Text equal to the
baseline or the document is no conflict. After the
write, `modified` and the draft are cleared only if the snapshot is still current. Characters the
encoding cannot hold also stop the save. So does a save over a source that was not read exactly (bytes shown as
`U+FFFD`): `SourceSync` keeps that fact beside the baseline and asks before the first save that would change those
bytes. What happens to a stopped save depends on the caller:

| `saveFile` mode | Used by | On a problem |
|---|---|---|
| `ask` (default) | keyboard, menus, close question, visible board page | Dialog: Overwrite, Reload, Compare or Cancel; "Save as UTF-8" or Cancel for encoding; save anyway or Cancel for text not read exactly |
| `notify` | bookmarks autosave, board page that is not visible | Toast that opens the dialog when clicked |
| `throw` | scripts, agents, board variables | `SaveRefusedError`; nothing is written |

The dialogs are in `save-questions.ts`, the Compare page in `api/pages/document-pages.ts`, the script-facing messages in
`save-errors.ts`. Compare opens the disk version in a grouped page in compare mode, unlocked with the
same password when the document is encrypted.

### Encryption

Encryption is document state: `state.password` set means **unlocked** (content is plain text),
cipher content without a password means **locked**, anything else is **plain** (`documentKind`).
`TextFileEncryptionModel` computes every change from the text in memory and applies pipe stage,
content, password, flags and encoding in one synchronous transition. Only a save writes the file.
Lock and unlock leave `modified` as it was; Encrypt, Change Password and Make Unencrypted set it.
Encrypted documents are UTF-8 (`pipeForDocument`), and Save As of an unlocked document stays
encrypted. A locked document is not writable by its editors, and view settings of a document that is
not plain stay out of the session file.

## Encoding Detection

[`decodeBuffer()`](../../src/renderer/core/utils/text-encoding.ts) detects text encoding with this priority:

1. **BOM detection** (O(1)) -- UTF-8-BOM (`EF BB BF`), UTF-16LE (`FF FE`), UTF-16BE (`FE FF`)
2. **Above 20MB** -- its own path, so that the cost of detection stays bounded: ASCII cipher text; a given encoding
   other than UTF-8; strict UTF-8; damaged UTF-8 (more valid non-ASCII characters than replacements); jschardet on a
   sample of the lines that are not ASCII; the fallback of step 7
3. **ASCII cipher text** (`ENC-v…`) -- UTF-8, whatever the override says; its random Base64 must not be guessed at
4. **Explicit override** -- if encoding was previously detected and passed in. A *remembered* legacy encoding
   (from an earlier read, not asked for by a caller) is first passed through `rememberedEncoding()`: bytes that are
   UTF-8 with non-ASCII characters are read as UTF-8, because another program converted the file. A pure ASCII file
   keeps the legacy codec. `app.fs.read(path, encoding)` and `pipe.clone({ encoding })` are asked, and obeyed. When
   `SourceSync` finds such a conversion under unsaved edits, the next save writes UTF-8.
5. **jschardet** -- statistical detection when confidence is above `DETECTION_MIN_CONFIDENCE` (`0.05`). jschardet 4 uses lower scores for valid single-byte encodings than earlier releases, so the threshold is intentionally low; UTF-8 and ASCII usually score much higher.
6. **UTF-8 probe** -- decode as UTF-8 and check for replacement characters (`U+FFFD`)
7. **Fallback** -- Windows-1251 on Windows. Elsewhere, use a supported legacy charset parsed from
   `LC_ALL`, `LC_CTYPE`, or `LANG`; if none is supported, use UTF-8.

The result's `exact` is false when the text holds `U+FFFD` and encoding it again does not give the same bytes; a
real `U+FFFD` in a file is exact.

The detector recognizes Windows-1252 and BOM-less UTF-16 when jschardet identifies them. The detected encoding is stored on the pipe (`pipe.encoding`) and persisted in `IPipeDescriptor` so that write-back uses the same encoding. `encodeString()` handles the reverse, including BOM insertion for UTF-8-BOM and UTF-16 variants, and `canEncode()` tells whether an encoding can hold a text unchanged. The threshold is defined in `text-encoding.ts` as `DETECTION_MIN_CONFIDENCE`.

## Pipe Serialization

Pipes serialize to `IPipeDescriptor` for session persistence (stored in `IEditorState.pipe`):

```typescript
interface IPipeDescriptor {
    provider: IProviderDescriptor;       // { type, config }
    transformers: ITransformerDescriptor[]; // [{ type, config }, ...]
    encoding?: string;                   // detected encoding
}
```

Key rules:
- Only transformers with `persistent === true` are included. `DecryptTransformer` (password) is excluded.
- `createPipeFromDescriptor()` in `ContentPipe.ts` reconstructs a pipe from its descriptor using registered factories.
- Provider and transformer types are registered at module load time in `registry.ts` (e.g., `registerProvider("file", ...)`, `registerTransformer("archive", ...)`). Script-owned provider registrations can replace earlier script-owned entries; platform-owned entries remain first-wins and report a duplicate.

## Key Files

| File | Purpose |
|------|---------|
| `/src/renderer/content/ContentPipe.ts` | `ContentPipe` class -- pipe implementation |
| `/src/renderer/content/registry.ts` | Provider/transformer factory registry |
| `/src/renderer/content/scheme-registry.ts` | Parse/resolve registry for platform and script URL schemes, including source-path reconstruction |
| `/src/renderer/content/builtin-schemes.ts` | Built-in URL-scheme hooks and browser/content resolution |
| `/src/renderer/content/parsers.ts` | Layer 1 -- scheme dispatch plus plain-file and cURL/fetch adapters |
| `/src/renderer/content/resolvers.ts` | Layer 2 -- fallback resolver and registered-scheme dispatch |
| `/src/renderer/content/open-actions/dispatch.ts` | Layer 3 -- executes typed non-content actions recorded by parser/resolver steps |
| `/src/renderer/content/link-handoff.ts` | Shared handled-state sequence for scheme hand-offs |
| `/src/renderer/content/rebuild-pipe.ts` | Rebuilds pipes from persisted source paths or source links, preferring saved pipe descriptors where available |
| `/src/renderer/content/source-recovery.ts` | Provider-availability recovery watches and shared typed provider-error reporting |
| `/src/renderer/content/link-utils.ts` | URL → pipe descriptor resolution and shared URL path/fragment helpers |
| `/src/renderer/content/open-handler.ts` | Layer 3 -- page creation from pipe |
| `/src/renderer/core/utils/text-encoding.ts` | Shared text codec: encoding detection (`decodeBuffer`) and encoding (`encodeString`) |
| `/src/renderer/content/providers/FileProvider.ts` | Local file provider |
| `/src/renderer/content/providers/ArchiveEntryProvider.ts` | Archive entry provider |
| `/src/renderer/content/archive-entry-form.ts` | Stored form of an archive entry; `isFileBackedPipe` |
| `/src/renderer/content/providers/HttpProvider.ts` | HTTP/HTTPS provider |
| `/src/renderer/content/providers/GuideProvider.ts` | Read-only application guide provider |
| `/src/renderer/guides/guide-source.ts` | Renderer `GuideSource` over the packaged guide corpus |
| `/src/renderer/guides/index.ts` | Shared renderer guide index and page/tree accessors |
| `/src/renderer/content/transformers/ArchiveTransformer.ts` | Archive entry transformer (`archive`; ZIP-based writes supported) |
| `/src/renderer/content/transformers/DecryptTransformer.ts` | AES-GCM encryption transformer |
| `/src/renderer/api/types/io.pipe.d.ts` | `IContentPipe`, `IPipeDescriptor` type definitions |
| `/src/renderer/api/types/io.provider.d.ts` | `IProvider`, `IProviderDescriptor` type definitions |
| `/src/renderer/api/types/io.transformer.d.ts` | `ITransformer`, `ITransformerDescriptor` type definitions |
| `/src/renderer/editors/content-host/TextFileIOModel.ts` | Source pipe, watch, Save As, rename, restore |
| `/src/renderer/editors/content-host/SourceSync.ts` | Baseline and stamp; save, reload and watcher events |
| `/src/renderer/editors/content-host/document-state.ts` | Snapshot, document kind, pipe for a document |
| `/src/renderer/editors/content-host/TextFileEncryptionModel.ts` | Encryption state transitions |
| `/src/renderer/api/editor-draft-store.ts` | Draft files of unsaved work |
| `/src/renderer/scripting/api-wrapper/IoNamespace.ts` | Script `io` namespace exposing pipe APIs |

## Related Documentation

- [Architecture Overview](./overview.md#content-delivery-pipeline) -- the pipeline in one paragraph
- [Editors](./editors.md) -- Editor system that consumes pipes
- [Scripting](./scripting.md) -- Script `io` namespace for pipe access
- [Pages Architecture](./pages-architecture.md) -- Page lifecycle and pipe ownership
