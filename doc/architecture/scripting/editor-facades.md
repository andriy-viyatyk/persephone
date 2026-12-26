# Editor Facades

Covers what `page.editor` offers for every editor (text, grid, link, preview, browser, board, Git, archive, Mneme, image, video, log and the other facades), how facades are built, `page.editorSwitches`, `pages.compare`, `pages.logView` and image export.
Browser, board and app-window automation is in [automation.md](automation.md).

Browser editor facades expose the trusted current document's `siteActions`, `runSiteAction(id)` and
`chooseSiteActionResult(token, index)` to both scripts and MCP. Invocations open their validated
results and may make network requests, including to local addresses; agents receive the same bounded
statuses and video choices as the toolbar workflow.

Facades provide safe, typed access to editor-specific features. When a page has a main editor, its
facade wraps that `mainEditor` (`EditorModel` subclass) and is exposed synchronously as
`page.editor`. The value is a discriminated union: narrow on `editor.id` before calling
editor-specific operations. Editors without an operation facade still return a
`GenericEditorFacade` with their `id` and display `name`.

| Facade access | Facade | Wraps | Key Operations |
|--------|--------|-------|----------------|
| `page.editor` | `TextEditorFacade` | `MonacoEditor` | `getSelectedText()`, `insertText()`, `replaceSelection()`, `revealLine()`, cursor position, `wordWrap`, `toggleWordWrap()` |
| `page.editor` | `GridEditorFacade` | `GridEditor` | `rows`, `columns`, `editCell()`, `addRows()`, `deleteRows()`, `addColumns()`, `deleteColumns()` |
| `page.editor` | `LinkEditorFacade` | `LinkEditor` | `links`, `categories`, `tags`, `addLink()`, `deleteLink()`, `updateLink()` |
| `page.editor` | `MarkdownEditorFacade` | `MarkdownEditor` | `viewMounted`, `html` (read-only) |
| `page.editor` | `AboutEditorFacade` | `AboutEditor` | `open()`, `back()`, `current`, `elements`, `highlight()` for the About guide browser |
| `page.editor` | `SvgEditorFacade` | `SvgEditor` | `svg` (read-only), `savePngToFile()` |
| `page.editor` | `HtmlEditorFacade` | `HtmlEditor` | `html` (read-only) |
| `page.editor` | `MermaidEditorFacade` | `MermaidEditor` | `svgUrl`, `loading`, `error` (read-only), `savePngToFile()` |
| `page.editor` | `BrowserEditorFacade` | `BrowserEditor` | `url`, `title`, shared automation, navigation, inner-tab management, document-start scripts, storage state/helpers, request routes, captured downloads, page clipboard, and fake clock |
| `page.editor` | `McpInspectorFacade` | `McpInspectorEditorModel` | `connect()`, `disconnect()`, connection params, server info, `availablePanels`, panel selection, `history`, `clearHistory()`, `showHistory()` |
| `page.editor` | `BoardEditorFacade` | `BoardEditorModel` | Board state, `getManifest()` normalized manifest snapshot, shared frame automation operations, secondary-frame selection, and reload |
| `page.editor` | `BoardInfoEditorFacade` | `BoardInfoEditorModel` | Install/properties state, including normalized manifest-backed properties |
| `page.editor` | `ToolsetEditorFacade` | `ToolsetEditorModel` | Registered toolset state/actions |
| `page.editor` | `ToolsHubEditorFacade` | `ToolsHubEditor` | Hub tab state |
| `page.editor` | `MnemeConfigEditorFacade` | `MnemeConfigEditorModel` | Mneme configuration/status/actions |
| `page.editor` | `MnemeRootEditorFacade` | `MnemeRootEditorModel` | Mneme search state/actions |
| `page.editor` | `ImageEditorFacade` | `ImageEditor` | `source`, `annotationState`, annotation tool/color/width/pin/undo/clear actions, bounded composed-PNG `read()`, `savePngToFile()` |
| `page.editor` | `VideoEditorFacade` | `VideoEditor` | source/player state, live media state, native playback controls, and VLC handoff |
| `page.editor` | `FileDiffEditorFacade` | `FileDiffEditor` | selected revisions, staged-state and read-only projection |
| `page.editor` | `ArchiveEditorFacade` | `ArchiveEditor` | archive entry snapshots, open entry, extract |
| `page.editor` | `EnvVarsEditorFacade` | `EnvVarsEditor` | namespace/profile state and model-backed variable-store actions |
| `page.editor` | `FolderViewEditorFacade` | `CategoryEditorModel` | provider/listing snapshots, category navigation, refresh |
| `page.editor` | `GitTreeEditorFacade` | `GitTreeEditorModel` | bounded history, changes/ref snapshots, refresh, open change |
| `page.editor` | `LogViewEditorFacade` | `LogViewEditor` | entry snapshots, non-blocking push, dialog read-back, clear |
| `page.editor` | `GenericEditorFacade` | Any registered editor without an operation facade | `id`, `name` only |

The Board and Board Info facades expose observations and screen-local actions only. Board Info's
`setInstallDir(dir)` selects an explicit filesystem path for installation, while trust and
registration remain user-mediated through `app.boards`; it does not accept secrets or trust
decisions. Toolset and Mneme facades expose copied state rather than live models; Agent Tool
credentials remain outside the scripting surface.

On a Board Info page for a Git-installed board, `page.editor.gitSource` returns copied checkout metadata, the current
release/branch/commit ref, tracked and untracked status, and any loaded release, branch or commit
lists. `loadGitSourceTab(tab)` loads the selected list (branch heads are fetched when requested).
`switchGitSource(ref)` requests a confirmed switch to a listed release, branch or commit;
`backToLatestRelease()` requests the latest stable release, and `discardGitChanges()` requests
restoration of tracked files. These actions remain confirmation-gated in Board Info. The returned
boolean reports whether the action completed; it does not bypass the window's busy check or the
board permission review on its next open.

The same facade exposes `listPublishFiles(sourceKey)` and `publish(options)` for local boards, plus
`listPushFiles()`, `listPushChanges()`, `push(options)` and `release(options)` for Git boards. Review is separate from
mutation: pass the selected paths returned by the review methods, and handle the returned
`done`, `conflict`, `refused` or `pull-request` result. Publish is limited to enabled catalog
sources and the fixed `boards/<id>` path; the board manifest must contain a version. Publish,
Push and Release can request a pull request instead of writing directly to the source branch. A
pull-request Release creates no tag; after merge, call Release again with the same version to tag
the merged commit. These methods share Board Info's busy guard and preserve engine error codes and
partial-success diagnostics; they do not bypass catalog registration or write the install registry
directly.

`page.editor.getManifest()` reads and parses the board's current manifest on each call, then returns
a defensive projection of the normalized values Persephone applies. Optional fields remain absent
when they were not authored validly; derived association defaults are not added to the snapshot.
Board Info's `properties` uses the same normalized manifest values for its manifest-backed fields
while retaining its own compatibility, registration, trust, and install state. This projection
belongs to the Persephone script facade and does not change the board-frame `persephone` bridge.

`EditorFacadeBase` in `api-wrapper/` owns shared facade identity, attachment checks, and AiVision
descriptor assembly. `editor-facade-registry.ts` maps editor IDs to factories without statically
importing editor modules; `register-editor-facades.ts` registers those factories before the first
page facade lookup. Editors without an operation facade still receive `GenericEditorFacade`.
A facade with curated controls extends `ElementEditorFacade`, and a page node with them extends
`PageElementNode`, so `elements` and `highlight` are real members that a script has too. A script
reads the object and not `restricted`, so these members ask `page-caller-access.ts` first: an agent
or a board is refused on a private page, the user's own script is not.
`editorRegistry.resolveDefinition(id)` resolves the built-in `board-view` definition for a dynamic
`board-editor:<root>` family id while leaving exact `getById()` lookups unchanged.

Rules that require editor state belong to editor models. `McpInspectorEditorModel.availablePanels`
and `setActivePanel()` own its panel list and selection; `BoardInfoEditorModel.installStateOf()`
owns the per-board install status; and `VideoEditor.play()`, `pause()`, and `seek()` own playback
against its mounted media element. Facades call these methods rather than reproducing model rules.
Board Info properties take their manifest-backed fields from the one script-field table in
`board-manifest-projection.ts`; each table entry carries its manifest key, its projection and, for
Board Info, a segment and rank so Board Info keeps its own key order.

Log View script output uses one normalizer for `ui.*` and `pages.logView.push()`. Its `source`
option keeps the strict writer validation for `push` while preserving the more permissive legacy
script behavior. `LogEntryHandle<TEntry>` supplies the shared rich-handle runtime used by text,
markdown, Mermaid, grid, and progress output; each configured handle retains its existing public
properties and optional open/completion actions.

Facade source: `/src/renderer/scripting/api-wrapper/`

`page.editorSwitches` is the script-facing projection of the page toolbar's editor-switch widget. It
exposes `current`, the merged toolbar `options` (`{ id, label }`), and `switchTo(id)`. The options
list is what the toolbar offers, including compatible editors and board/install entries; `switchTo`
accepts any registered editor id and verifies that the awaited switch actually changed the main
editor. Its implementation is `/src/renderer/scripting/ai-vision/page-editor-switches.ts`, using the
shared projection in `/src/renderer/editors/base/editor-switch-options.ts`.

`pages.compare` is the page-collection node for active side-by-side compare pairs. Its `pairs`
projection identifies both pages and their file paths; `enter(pageId)` and `exit(pageId)` accept
either side and throw diagnostics when grouping, comparability, or active compare state is missing.
Its two page-scoped controls are implemented by `/src/renderer/scripting/ai-vision/page-compare.ts`.

`pages.logView` is the page-collection node for the fixed `mcp-ui-log` Log View. It returns the
same `LogViewEditorFacade` used by a `log-view` page's `page.editor`, resolving the standalone page
if it exists. **Reading never creates it** — the facade's host-backed state reads as `undefined`
until the page exists, and only a write (`push`, `clear`, `toggleTimestamps`) get-or-creates and
focuses it. That asymmetry is deliberate: `helpSearch` walks every `node: true` property and every
declared child, and `logView` is both, so a get-or-create getter made every `helpSearch(...)` open
and focus the Log View page as a side effect of a search. `push(entries)` renders entries immediately
and returns entry/dialog IDs; it does not wait for inline dialog answers. `dialogResult(id)` reports
whether an inline dialog is unresolved or resolved, while the user answers it in the Log View page.
An unanswered inline dialog is included in MCP attention once per renderer while it remains
unresolved; subsequent calls do not repeat that message. The attention tracker forgets it when it
is answered or removed, so a later new dialog can be reported.

The Mermaid, SVG, and Image editors expose `savePngToFile(filePath)` — they rasterise their
rendered output to PNG and write it to disk. This is the same capability used by each editor's
toolbar "Save" action, surfaced to scripts and to MCP agents (which call it via `script.execute`,
then read the written file). The rendering is host-independent and runs at the model level, so it
works even when the page is not the active tab; the Mermaid editor renders on demand if its preview
has not been generated yet. The underlying capability is the `IImageExport` interface (see
[registration.md](../editors/registration.md)).

The Image editor additionally exposes `read(options?)`, which returns a plain `{ type: "image",
data, mimeType: "image/png", width, height, originalWidth, originalHeight }` record for the MCP
`call` image-result path. It re-encodes the loaded runtime image and committed annotations through the headless raster helper,
defaults to a 2048-pixel maximum longer side, preserves aspect ratio, and does not write a file or
depend on the active page's viewport. Callers may provide a positive integer `maxDimension`; a
missing runtime URL is reported as an unavailable/loading error. AiVision result shaping
returns a top-level image result whole, regardless of `call.maxLength`; other string and structured
results remain bounded. `app.call()` and a board's `persephone.call()` default to an unbounded
transport-size limit for programmatic results; an explicit `maxLength` still applies to non-image
results. The MCP `call` tool keeps its 20,000-character
default because its result is agent-facing text.

`annotationState` is a read-only snapshot of drawing mode, pin state, selected tool/color/width, and
committed mark count. `setAnnotationTool`, `setAnnotationColor`, `setAnnotationWidth`,
`setAnnotationPinned`, `undoAnnotation`, and `clearAnnotations` call the same editor model used by
the panel. They work for inactive pages without focusing them. PNG reads and saves include marks;
`saveOriginal()` preserves source bytes, while `openInDrawingEditor()` flattens marks into the image
handed to the Drawing editor. Annotation methods and shapes are declared in
`/src/renderer/api/types/image-editor.d.ts` and mirrored to `assets/editor-types/` for Monaco.
Interface definitions: `/src/renderer/api/types/*.d.ts`
