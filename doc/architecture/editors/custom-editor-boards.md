# Board editor claims

How a board becomes the editor of a file type or folder, and what it gets for a source that is not a local file. Content-host boards are in [content-host boards](content-host-boards.md), the board page itself in [board editor](board-editor.md).

## Custom-Editor Boards

A trusted or bundled **Board** can register itself as the editor for a file type, so it appears in the editor switch next to Monaco (and can become the default open target) — the same extensibility the built-in editors have, but authored entirely outside Persephone's static editor table. A board declares the association in its `board-manifest.json`:

- `fileMasks` — glob masks (`*`, `?`) matched against the file **basename** (e.g. `["*.drawio"]`, `["*.grid.json"]`). A wildcard-free entry is read by shape: one that starts with a dot or contains none at all is an **extension** (`"drawio"`, `".drawio"` → `*.drawio`), while one with a dot inside it is a whole **file name** kept exact (`"DASHBOARD.md"`, `"package.json"`) — that is how a board claims one specific file rather than a file type.
- `contentMasks` — case-insensitive regular-expression sources tested against the first 64 KiB of page content. A match adds the board to the editor-switch options, including for untitled pages; it never selects the default editor when a file opens. This axis is independent of `fileMasks`, and malformed or oversized expressions are ignored.
- `folderMasks` — optional folder globs that **narrow** `fileMasks` to certain locations (e.g. `fileMasks: ["DASHBOARD.md"]` + `folderMasks: ["*/tasks"]` claims only a dashboard that sits in a `tasks` folder, not every `DASHBOARD.md`).
- `folderEditorMasks` — optional folder globs that match the **folder itself**, creating a
  folder-editor association even when the board has no `fileMasks` or `contentMasks`.
- `folderEditorPriority` — optional folder-resolution priority for `folderEditorMasks`; a board
  becomes the default folder editor only when it strictly exceeds the matching built-in priority.
- `editorPriority` — the board's slot on the same numeric resolution ladder the built-in editors use (monaco 0 / markdown 10 / compound names 20 / viewers 100 / category 200 — see [Editor Resolution](switching.md#editor-resolution)). The board becomes the **default** editor for its masks only when this strictly exceeds the best built-in claimant; omitted/`0` makes it a switch option only. Note the floor is not always 0: a board claiming a Markdown file competes with `md-view` at 10, so it needs `editorPriority` above **10** — not merely above 0 — to open by default.
- `editorName` — the switch-widget label (falls back to the manifest `name`, then the folder name).
- `editorSources` — `"local"` (default) or `"any"`: whether the board may be offered for a **non-local** source (an archive entry, an `http(s)` URL). Default-closed on purpose — see [Non-Local Sources](#non-local-sources).

These fields are honored only for trusted boards and enabled bundled boards
([Bundled boards](../boards.md#bundled-boards)).

**The mask predicates.** `matchesBoardMasks(filePathOrName, fileMasks, folderMasks)` is the single
entry point for the file axis — every consumer (the registry and published-catalog matchers) goes
through it rather than testing masks itself. A board claims a file iff the **basename** matches one
of `fileMasks` and either there are no folder masks or the file's **parent folder** matches one of
them. Folder masks only narrow: a board with no `fileMasks` has no file association even when
`folderMasks` is present. The separate `matchesFolderEditorMasks(folderPath, folderEditorMasks)`
predicate matches the absolute folder itself; a folder-only association is valid.

A folder mask is a path **suffix**, so it need not spell out the drive or root, and it is separator-aware: `*` and `?` stop at `/` while `**` crosses it. That is what makes `*/tasks` mean "exactly one segment above a `tasks` folder"; `tasks` matches a folder of that name at any depth, `**/dev/tasks` spans intermediate segments, and an absolute mask such as `c:/projects/acme/**` scopes a board to one tree. Masks are normalized to lowercase forward-slash form (a trailing slash is accepted and ignored) and matched case-insensitively.

Callers may pass a bare file **name** where no path is available, such as a page title or a board's `persephone.icons.forFiles(names)` request. In that case the folder gate cannot be evaluated, so folder-scoped boards are excluded from icon resolution rather than lending their icon to every matching name. Local file-icon surfaces that have the full path can resolve the scoped board icon when the parent folder matches. Editor-open resolution and editor switching also use the full path and honor the folder scope; the explicit Open with menu lists file-mask matches independently of folder scope so users can choose a board for a particular file.

**Two registries, one catalog.** Board editors are runtime-discovered, so they are **not** injected into the static `editorRegistry`. They live in the reactive `customEditorRegistry` (`api/boards/custom-editor-registry.ts`), which enumerates trusted roots plus the app-owned bundled-board registry, reads each manifest, and maps files to claiming boards. It reacts to trust, bundled-source, and disabled-board changes and re-reads manifests on refresh. `BoardEditorSource` adapts that registry to the `EditorCatalog` contract; the source is registered in the renderer startup table before page restoration. Each associated board is a distinct **virtual editor id** `board-editor:<boardRoot>` (`boardEditorId` / `parseBoardEditorId`), where the remainder after the prefix is the board root verbatim (original case; may contain `:` and `\` — parse by prefix, never by split).

**Merged resolution.** `editorCatalog.resolveFile(filePath, matchPath?)` asks each source for a claim and returns the highest priority; exact ties stay with the earlier source, so built-in editors win board ties. `BoardEditorSource` applies the non-local eligibility gate to simple boards (see [Non-Local Sources](#non-local-sources)). The optional `matchPath` separates two questions about the same open: locality is judged on the **original** URL (`isPlainLocalPath`), while mask and built-in matching use the **effective** path, so an `archive.zip!doc.pdf` entry is matched as `doc.pdf` without being mistaken for a local file. File-open callers use the catalog, keeping dynamic board IDs out of internal built-in registry lookups.

Bundled and trusted board matches use the same priority ladder: built-ins win exact ties, and
ties between boards go to a local board, then to the source order (`compareBoardEditorPriority`). The bundled Excalidraw board declares priority `50`,
which is sufficient because Monaco is the remaining `.excalidraw` fallback at priority `0`, while
a trusted replacement at the same board priority wins by the board-origin tie rules.

For folders, `editorCatalog.resolveFolder(folderPath)` performs the analogous priority merge over
the built-in folder resolver and trusted or bundled `folderEditorMasks`. Folder switch candidates
keep source order: built-in candidates first, then board candidates.
The registry is intentionally inert until a board is trusted or shipped as enabled bundled content;
a manifest that only declares the new folder axis does not affect ordinary folder opening otherwise.

**Construction & switch.** When resolution yields a `board-editor:<root>` id, `editor-factory.ts` decodes the root and builds a `BoardEditorModel` initialized with the target path. For a folder target, `createEditorFromFolder(editorId, folderPath)` validates that the virtual id still claims that folder, then calls the board's folder factory with the board root and claimed folder as independent values. `PageModel.switchMainEditor` delegates to `editor-switch.ts`, which resolves an `EditorCandidate` through the catalog and dispatches to the first matching registered strategy. The board module owns content-host and simple-board strategies; the shared strategy module owns host transfer, folder factory and generic file rebuild. The toolbar and open-with callers use the same catalog candidate metadata, including board labels and transition type. Folder switch candidates preserve built-in-first order, while a currently open board remains a valid current candidate if trust refresh removes it from newly selectable candidates.

**The switch list while the board is active.** The catalog combines built-in candidates with `BoardEditorSource.switchCandidates(model)`. The board source derives board matches from the current path or folder anchor, includes content matches for a live host, and adds the install action when matching catalog boards are available. The built-in source uses the same registry queries as built-in editor switches; for simple boards, the catalog still includes language-appropriate built-in candidates from the file name. The catalog keeps built-in candidates first, then board candidates, and includes the current editor when it is otherwise absent.

**Identity & persistence.** A `BoardEditorModel` acting as a custom editor reports its `editorId` as the dynamic `board-editor:<root>` so the switch widget matches; `getRestoreData()` pins the persisted id to `"board-view"` and stores `boardRoot` beside the independent `filePath` or `folderPath`. Restore revalidates a folder claim against the current trusted registry before constructing it, and an invalid claim falls back to Folder View rather than inferring the folder from the installed board root. MCP/automation board detection uses `isBoardEditorId` (true for both `"board-view"` and any `board-editor:<root>`); match such a page by its `boardRoot` / `selectedBoard` and, for folder boards, its claimed folder.

The board's optional `persephone.setWorkingFolder(path)` declaration is transient and generation-scoped. It chooses the starting folder for a newly created File Explorer without changing the persisted `folderPath` claim or restore descriptor; the toolbar falls back to the claimed folder, edited file's folder, then board root. Existing Explorer or sidebar state is preserved.

A plain board page uses the manifest `name` for its tab title and persists the last manifest title it applied. Restore and **Reload board** re-read that name, so the tab follows a rename. The model only replaces a title it still owns (the board-folder fallback or its prior manifest title); an explicitly retitled page keeps its title. Older saved pages without the ownership field treat their current title as manifest-owned.

**File delivery.** The associated file path rides `ILinkData.filePath` (persisted, never baked into the `persephone-board://` URL) → `BoardEditorState.filePath` → `BoardEditorModel.currentFilePath()` → `BoardPortInitMsg.filePath`, and reaches the board as the async bridge method `persephone.getFilePath()`. The board reads/writes the file with the existing top-level `persephone.readFile()` / `writeFile()`. For object-form permissions, `fileSystem: false` still permits `readFile()` of this frame's exact current local hosted path; other reads, writes, and file dialogs remain denied. `"board"` and `"full"` grant the additional scopes described by the board permission policy. This is the **simple** custom-editor kind.

**Source-panel context.** `source-context.ts` converts Explorer-folder and Link Editor source state into the bounded `BoardSourceContext` snapshot sent to a board. The initial snapshot travels with `sourceLink` and is restored with the page; each later `source.onOpen()` event carries a snapshot for that open, but runtime snapshots are not persisted. `persephone.source.navigate(href)` (bridge 1.40.0) accepts only an href from the hosting page's initial snapshot, so a board can navigate its source queue without gaining arbitrary page-navigation access. The shared type lives in `shared/board-source-context.ts`; local files delivered through a context receive session-only read access.

### Non-Local Sources

A simple board reads an ordinary path, but Persephone opens plenty of things that are not one — an entry inside an archive (`archive.zip!doc.pdf`), an `http(s)` URL, a pipe with transformers. Locality is `isPlainLocalPath()` (`core/utils/file-path.ts`): any URL scheme of two or more characters is non-local, including slash-less ones such as `magnet:` and `data:`, while a one-letter prefix (`C:\…`) is a drive. Two mechanisms let a simple board serve those without learning anything about them.

**The declarative gate — `editorSources`.** `BoardEditorSource` refuses to offer a non-local source to a *simple* board unless its manifest says `editorSources: "any"`; a content-host board is always eligible (Persephone owns its content either way). The switch list (`switchCandidates`) offers a simple board only for a local path, also with `editorSources: "any"`. The gate is **default-closed**, and deliberately so: a board that reads its file with `persephone.readFile(path)` — the common shape — would break on a source that has no readable path, and the failure would be invisible to an author who only ever tests local files. Opting in is one manifest field, and the decision is made *before* any board code runs, which is why it has to be declarative rather than something a board could opt into by calling an API.

For HTTP(S) URLs, the scheme resolver treats an extension claimed by an eligible board as content intent, so normal editor resolution can open it in that board. Explicit browser routing still takes precedence.

**The mechanism — materialization.** `persephone.getFilePath()` resolves to a readable **local** path (a board without a file gets `undefined`, and a session-only page refuses the copy). A plain local file returns its own path untouched, with no I/O. Anything else is read through the page's content pipe and written to a cache file named after the source (so the board's file-name label stays meaningful), memoized per source path (`BoardContentFile`; Save As or a rename drops the copy) — the cache file outlives the iframe, so a board reload or `pages[i].editor.reload()` re-resolves for free. It is read-only: the cache is never written back through the pipe.

So a board has **no source-specific code at all** — one `getFilePath()` → `readFile()` path serves every source. What does change is the contract's edges, and a board must handle both: the call can be **slow** (for a URL it completes only after the whole download, since a content pipe read is all-or-nothing), and it can **reject** (missing archive entry, HTTP failure) instead of returning a path. A board that starts its heavy UI work in parallel with the call, and reports a rejection instead of leaving a blank frame, behaves correctly for every source.

## Bundled board exception

Boards shipped under `assets/boards/<id>/` need no trust entry or trust dialog ([Bundled boards](../boards.md#bundled-boards)).
External boards require the per-board trust flow ([Trust](../boards.md#trust)).
