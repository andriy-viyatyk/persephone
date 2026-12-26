# Board content delivery

What a board adds to the content pipeline (providers, schemes and tree providers) and how content reaches a board or
a media editor. The pipe itself is in the [content delivery pipeline](content-pipeline.md).

## Board provider and scheme registrations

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

## Board tree providers

A `contentProviders` entry may set `tree: true`. The module service registers `list` and `stat` handlers through
`persephone.treeProviders.register`; optional `mkdir`, `rename` and `delete` handlers define the supported
mutations. The renderer's `ProxyTreeProvider` sends requests through the shared provider client, which parses every
result once (`parseProviderResult` in `src/ipc/provider-wire.ts`), and requires the link of each file and folder to use a
scheme owned by that board and to carry no credentials. The calls use the module-service provider channel and its shared deadline policy.

`persephone.openTree()` opens an Explorer page for one of the caller's declared tree types. The
`{ type, config, rootPath }` descriptor is persisted and `config` stays opaque to core; a board stores connection
references there, not credentials.

A provider may implement `watch(config, path, onChange)`. The host asks the service to watch the root and the
folders expanded in each Explorer, and the folder that a folder page shows. The board decides how to detect changes and returns a synchronous disposer; a
notification makes the host list that folder again. Wanted watches are restored when the provider registers again
after a service restart. A tree without `watch` is refreshed by hand.

A listing may mark a folder `readOnly: true`. On the tree root it disables writes for that connection's Explorer
tree even when the provider type supports writes; the service still enforces its own access rules. Copy and move
between trees use `TreeTransfer` (see [Content Pipe](content-pipeline.md#content-pipe)). URL scheme claims of boards are described in
[Board link handlers](capabilities.md#board-link-handlers).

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
Pipe-backed video, image and text editors use `source-watch.ts` to subscribe to a source through
one disposer. Each editor supplies callbacks for the events it needs: the image and text editors
take source changes, provider recovery and moved files, the video editor takes provider recovery
only. Moved sources are rebuilt with the archive-entry path preserved. Typed provider errors are
reported through `source-recovery.ts`, which deduplicates repeated notifications when its caller
supplies the previous error message. Video stream-session lifecycle,
including request ids and pipe-resource registration, is owned by `VideoStreamSession` in the video
editor folder.

Window recordings are written as temporary MP4 or WebM files under the app data `recordings`
folder, then opened through the normal video-editor path when the recording was started with
`openPlayer` (the header menu does this; a script or an agent has to ask for it) and ended
without a warning. A recorder-
owned recording page offers Save as… and Discard. Closing that page, or navigating it to something else, deletes
its unsaved file when no other page shows it; app quit, window close, and moving the page to another window keep
the file. A recording that fails, or whose window goes away, keeps what was written (under the partial
name when the rename fails); only Cancel and an empty file delete it. Startup cleanup removes empty partials and
temporary recordings older than seven days.
