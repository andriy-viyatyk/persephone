# Editor System Architecture

## Overview

Every editor in Persephone is a top-level `EditorModel` subclass. There is one uniform editor architecture — no separation between "content-views" and "standalone" editors. Text-bearing editors (Monaco, Grid, Markdown, etc.) compose a `TextFileModel` for content I/O and expose a `CONTENT_HOST_TRAIT` so the page can switch editor types by transferring host ownership.

Each editor:
- Subclasses `EditorModel<TState>` (`/src/renderer/editors/base/EditorModel.ts`)
- Has its own state, lifecycle hooks, and reactive `state: TOneState<TState>`
- Renders a specific UI for the file type
- Is loaded asynchronously for code splitting
- Can expose a scripting facade through the current-page `page.editor` node

All editor code lives in `/src/renderer/editors/`. Construction shared by page lifecycle and
navigation code is centralized in [`editor-factory.ts`](../../src/renderer/editors/editor-factory.ts);
the editor registry owns editor-module loading and registration, while the factory composes those
modules into page-ready editor models.

## Editor Catalog

28 editor classes (32 registered editor IDs — `GridEditor` serves three IDs). The `Text host?` column indicates whether the editor exposes a `TextFileModel` through `contentHost`; these editors can switch between each other on the same page. The `Trait?` column indicates whether the editor exposes `CONTENT_HOST_TRAIT` — these participate in owner-orchestrated switching.

| Editor ID | Class | File types | Text host? | Trait? |
|-----------|-------|------------|---------------|--------|
| `monaco` | `MonacoEditor` | `*` (all — the fallback when nothing else claims the file) | ✓ | ✓ |
| `grid-json` | `GridEditor` | `.json`, `.grid.json` | ✓ | ✓ |
| `grid-csv` | `GridEditor` | `.csv`, `.grid.csv` | ✓ | ✓ |
| `grid-jsonl` | `GridEditor` | `.jsonl`, `.ndjson`, `.grid.jsonl` | ✓ | ✓ |
| `md-view` | `MarkdownEditor` | `.md`, `.markdown`, … (opens by default) | ✓ | ✓ |
| `svg-view` | `SvgEditor` | `.svg` | ✓ | ✓ |
| `html-view` | `HtmlEditor` | `.html` | ✓ | ✓ |
| `mermaid-view` | `MermaidEditor` | `.mmd`, `.mermaid` | ✓ | ✓ |
| `link-view` | `LinkEditor` | `.link.json` | ✓ | ✓ |
| `log-view` | `LogViewEditor` | `.log.jsonl` | ✓ | ✓ |
| `env-vars-view` | `EnvVarsEditor` | `.env.json` | ✓ | ✓ |
| `file-diff` | `FileDiffEditor` | (switch — "Git Diff", offered for files in a git repo) | ✓ | ✓ |
| `image-view` | `ImageEditor` | `.png`, `.jpg`, `.gif`, `.webp`, `.bmp`, `.ico` | — | — |
| `archive-view` | `ArchiveEditor` | `.zip`, `.epub`, `.docx`, `.xlsx`, etc. | — | — |
| `category-view` | `CategoryEditor` | `tree-category://` links and unclaimed directories | — | — |
| `git-tree` | `GitTreeEditorModel` | `.git` directories (resolved folder links) | — | — |
| `mneme-root` | `MnemeRootEditorModel` | `.mneme` directories (resolved folder links) | — | — |
| `browser-view` | `BrowserEditor` | (none — opened via UI) | — | — |
| `mcp-view` | `McpInspectorEditorModel` | (none — opened via UI) | — | — |
| `about-view` | `AboutEditor` | (none — opened via UI) | — | — |
| `settings-view` | `SettingsEditor` | (none — opened via UI) | — | — |
| `video-view` | `VideoEditorModel` | `.mp4`, `.mkv`, `.webm`, `.mp3`, `.flac`, `.wav`, `.ogg`, `.m3u8`, `.hls` | — | — |
| `storybook-view` | `StorybookEditorModel` | (none — opened via UI) | — | — |
| `compare` | `CompareEditor` | (triggered) | — | — |
| `board-view` | `BoardEditorModel` | folders carrying `board-manifest.json` (opened via `persephone-board://`; also acts as a custom editor for files via `fileMasks` or for folders via `folderEditorMasks` — see "Custom-Editor Boards") | — | — |
| `toolset-view` | `ToolsetEditorModel` | folders carrying `tools-manifest.json` (opened via `persephone-toolset://`) | — | — |
| `board-info` | `BoardInfoEditorModel` | (none — "+" switch entry / board toolbar … → Board properties / Tools & Editors hub / update toast) | holder | ✓ |
| `tools-hub-view` | `ToolsHubEditor` | (none — Tools & Editors panel "Open in new tab" / tab-bar "+" dropdown "Show All…") | — | — |

> **REST Client board:** REST collections are handled by the bundled board in `/assets/boards/rest-client/`, outside the native editor registry. Its manifest claims `.rest.json` files and JSON content with the `rest-client` collection marker. Board pages use the `board-editor:<root>` page editor id; scripts reach the board model through `pages[i].editor.app`.

> **Toolset editor:** `ToolsetEditorModel` is a lightweight read-only viewer for one registered *toolset* (a folder holding `tools-manifest.json` + tool scripts — the Agent Tools registry). It has no matcher rules, so it is never resolved from a filename; it is opened by the `persephone-toolset://` link scheme (encode/decode in `content/persephone-toolset-link.ts`, parsed in `parsers.ts` → `target: "toolset-view"`, built by its module's `newEditorModel` through `editor-factory.ts`, and restored by the editor registry's default no-host descriptor path). Opening it from a normal click on `tools-manifest.json` is deliberately *not* wired — that still opens the JSON in Monaco; instead the file gets an "Open Toolset" trailing icon in the Explorer tree (register-gated via `RegisterToolsetDialog` when the folder is untrusted), mirroring `board-manifest.json`'s "Open Board" icon. The view shows the manifest's metadata, a registered chip, Open-Folder / Open-Log buttons, and a card per declared tool. The registry/trust/executor layer it reads (`api/tools/`) is intentionally kept off the `app` model and every script `.d.ts`, so scripts can neither self-register nor execute tools — the same rule that keeps the internal board registry unscriptable.

> **Board editor:** `BoardEditorModel` is a Pattern-B (survive-navigation) editor. It hosts the board's `index.html` in an in-DOM cross-origin `<iframe src="board://<host>/index.html">` (no `sandbox` attribute; `host` is a stable hash of the board root minted by main; isolated by SOP + `nodeIntegrationInSubFrames: false` + a CSP that forbids remote network). The `board://` protocol is registered once on the host session and routes host→board-root. A browser-IIFE shim (`src/board-shim.ts`), inlined into the served HTML by the `board://` handler, rebuilds `window.persephone` — the bridge object — over a per-board `MessagePort` (minted by `MessageChannelMain` in main, handed off through a one-time renderer-brokered handshake): `execute()` (thin client over the main-process command runner), the integration tier (`openRawLink`, `notify`, file/folder dialogs, `readFile`/`writeFile`), and the theme/token contract (`--p-*` CSS variables injected into the served `<head>` for a themed first paint, live across theme switches). Main enforces the trusted grant snapshot for object-form manifest permissions; trusted legacy manifests without declarations temporarily retain unrestricted bridge access. The theme shortcuts travel the other way for the same SOP reason the content bridge exists: the host's global `KeyboardService` listens on the **host** document, which a cross-origin frame's keydown never reaches, so the shim (`board-shim/frame-behaviours.ts`) emits `theme.cycle` for Ctrl+Alt+`[` / `]`, and `editors/board/frame/board-host-events.ts` handles it with `themeService.cycle`. It uses the same bubble-phase `defaultPrevented` opt-out as the forwarded Ctrl+S, and — unlike `board:setStatusText`, which is main-frame-only because the footer is main-view state — it is accepted from **any** frame, since the app theme is global rather than per-board. Automation (`call` object-model automation) targets the board **frame** via CDP through `BoardTargetModel`. External boards are gated by the renderer `BoardRegistry` and show `UntrustedBoardView.ts` until trusted; bundled boards under `assets/boards/` use permissions from their shipped manifest. A missing board root shows `BoardNotFoundView.ts`. The `boards-assets/` root holds the recommended-components catalog (skins + manifest). See `assets/guides/agents/boards/index.md` for the canonical board authoring guide; scaffolding generates a board-local `CLAUDE.md` from it.

> **Board TypeScript projects:** A board can register an authorized folder containing `tsconfig.json` through `persephone.registerTypeScriptProject(root)`. The renderer registry records the root and selected project files; loading is lazy until a matching Monaco `.ts`/`.tsx` page opens. Those Monaco models use file URIs, project declarations are added as extra libraries, and watched file changes refresh IntelliSense. The project is released when its last Monaco page closes or the board bridge port is disposed. Diagnostics remain off globally; project pages expose a per-page toggle for syntactic and semantic markers. Compiler options are not applied, so these markers are not a full `tsc` run.

> **Board Info editor:** `BoardInfoEditorModel` (`board-info`) is a single screen serving two modes — **install** (an uninstalled catalog board: a Download -> Register two-step with byte progress) and **properties** (an installed board: info, a fetched-on-demand versions list for install/rollback, Uninstall/Unregister, Open board). It is a **host-capable holder**: like `BoardContentEditorModel` it adopts/yields `CONTENT_HOST_TRAIT` without ever rendering the content, so switching between text, Board Info, and a content-host board transfers the same content host with no reload or data loss. It is reached from the `"+"` editor-switch entry (which maps to this editor id, so selection is an ordinary `switchMainEditor`), the board toolbar's **… -> Board properties** menu item, the Tools & Editors hub, and the update toast. `openBoardInfo(page, opts)` replaces a page's editor in place; `openBoardInfoPage(opts)` opens a new page. When the outgoing editor is a **simple** board (or a plain `board-view`) it holds no transferable host, so `openBoardInfo` instead captures that editor's `filePath` into the Board Info state; `currentFileName()` prefers it, so the editor-switch still offers the file's real built-in peers plus the board, and **Open board** switches back to the file-viewing board rather than opening a bare one. When an outgoing editor exists without a content host, the transition calls `confirmRelease()` and leaves it installed if release is declined; a host-bearing source transfers without a release prompt because its content remains live. (A content-host source needs none of this; the transferred host already carries the file.) Install trusts nothing — registration is the separate `showTrustBoardDialog` consent step.

> **Published Boards catalog:** boards published to the `andriy-viyatyk/persephone-boards` GitHub repo are discoverable and installable in-app. The main-process `published-boards-service.ts` fetches the raw `boards-manifest.json` (24h-gated, cached for offline, `isSafeBoardId`-guarded against traversal ids), the renderer `published-boards.ts` model holds it reactively, and `board-install.ts` / `board-install-registry.ts` / `board-updates.ts` perform the sha256-verified download → extract → registry-record install, in-place folder-swap updates/rollbacks (never destroying a working board), and update detection. The **Tools & Editors hub** (`editors/tools-hub/`, `tools-hub-view`) — a full-page counterpart to the sidebar panel, a singleton page keyed by a fixed `PageModel` id — browses the catalog in its "Search boards" tab. Every install/properties action opens the Board Info editor above; nothing is ever trusted without the user's dialog click.

The Tools & Editors hub has Editors, Tools, Site extensions, and Search tabs. Search combines ordered Git catalog source management with Boards, Tools, and Site extensions search: All or one source can be selected in the left repository list, and the source-aware results appear on the right. The source selection and left-pane width persist with the editor state; adding a repository uses a dialog and asks the user to confirm trust before any remote fetch. Repository context menus provide enable/disable, refresh, open-page, reorder, and remove actions, with removal still checking installed items. Search retains per-source errors and retry actions, and links to repository web pages when derivable. A shared toolbar places the active tab's filter and actions together; an always-visible status footer reports scoped load and operation messages with retry actions where available.

Board catalogs continue to refresh on the board schedule; toolset and extension catalogs load when their Search sub-tab opens or the user refreshes. The Tools tab lists installed toolsets. Site extensions appear as cards with a single Trusted switch: turning it off revokes trust immediately, while turning it on requires the site's trust confirmation dialog. Installed records retain source and version, manual updates, removal, and release actions.

Board catalog entries still use enabled sources in priority order; rows show a source label when more than one source is enabled. Each source's Git entries come from its newest stable release manifest, while the built-in catalog continues to use the published ZIP manifest. Board Info identifies the source used by an installed board, and its install list labels each source's copy. Only one copy of a board id can be installed at a time across all sources, so a conflicting row directs the user to uninstall the current copy before installing another. Publish selects from enabled sources, with the first source in order selected initially; Push and Release continue to use the installed board's own source.

The Git catalog engine also feeds these renderer install and update surfaces when its last successful refresh contains a matching release. See [the architecture overview](overview.md) for the ZIP fallback, in-place adoption, mapped-folder checkout, local-change handling and refresh flow.

On a Git install, Board Info's source section shows the current ref and local status with Versions,
Branches and Commits lists. A release checkout remains on the update track; a branch or commit is
pinned until the user selects **Back to the latest release**. Switching and Discard are
confirmation-gated and use the same idle/page-release lifecycle as other board file changes. A
local board can also be published from Board Info to a registered Git catalog source; Git boards
offer Push and Release. Their review and result dialogs share the source section's operation guard
with switch and discard, and show pull-request branches or links when direct pushes are refused.
>
> A catalog entry may also declare a **screenshot** — a bare file name (`"screenshot": "screenshot.png"`) that the board carries in its folder in the catalog repo. `validateBoard` accepts it only through `isSafeAssetName`, the same bare-name charset rule that guards board ids: the value is interpolated into a raw URL, so a path separator, `..`, a leading dot or a scheme must never survive, or a hostile catalog entry could escape the board's folder or aim the app at another host. The resolved `screenshotUrl` is **derived as the catalog leaves the service** (`withScreenshotUrls`, applied to both `getPublishedBoards` returns and the `ePublishedBoardsUpdated` broadcast) rather than stored — so the cached copy holds only what the manifest said, a `PERSEPHONE_BOARDS_BRANCH` switch takes effect without a refetch, and a changed base URL is not mistaken for changed content by the cache comparison. `BoardScreenshotView.ts` renders it on the Search boards cards and both Board Info modes. The image loads straight from the repo over `https`: the app renderer sets no `img-src`/`default-src` CSP, so a remote `<img>` needs no policy change and Chromium's HTTP cache covers repeat views. It is deliberately **not** fetched through main or cached to disk — a screenshot is decoration, and the visible consequence is that screenshots do not appear offline even though the catalog itself is cached offline by design. No URL, a 404 and no network therefore all collapse to the same placeholder at an identical footprint, which is what keeps card heights from jumping. The screenshot is also **excluded from the published board ZIP** (it is catalog decoration the board never reads), so an installed board has none on disk — which is why properties mode resolves the URL by catalog id, and why a locally registered board that was never in the catalog shows the placeholder.

> **Tools & Editors hub:** `ToolsHubEditor` (`tools-hub-view`) is the page-sized sibling of the `ToolsEditorsPanel` sidebar panel, opened by the panel's "Open in new tab" button. It is a singleton — `showToolsHubPage()` builds it against a fixed `PageModel` id so `addPage` dedups to the existing page. Its native `ToolsHubView` owns the Editors / Tools / Site extensions / Search / Repositories tabs. Search has board, toolset, and site-extension sub-tabs; toolset and extension catalogs load on demand from enabled sources, while board search uses the scheduled board catalog. Repositories lists source status and counts and owns the inline add form. On Editors, the fully expanded merged tree is on the left and the category manager on the right; a horizontal splitter sizes the Categories pane in pixels and clamps it to 30–70% of the available width. A name filter appears on the right side of the tab row only on Editors; it retains matching rows and their folders, with a matching folder retaining all its boards. Tree rows show a bordered category chip, and boards with available updates show an accent Update chip. The sidebar reuses the merged tree. Category data persists in the `editor-categories` setting as ordered `{ id, name, items }` records, with fixed Top and derived Other groups. Every trusted board can belong to a category, including file-associated boards; only disabled bundled boards are excluded. The `+` menu uses the same categories through an anchored `EditorCategoriesPopoverView`, aligned to the caret's left edge, with a filter, an All action with the Tools & Editors icon, and a bottom-right resize handle. Its pixel dimensions persist in the hidden `editor-categories-popover-size` setting; both it and the category manager scroll overflowing category columns horizontally by wheel. User category blocks reorder by dragging a header onto another header, before the target.

> **Image content pipe integration:** `ImageEditor` has `ensurePipe()` to reconstruct the pipe from `filePath` on app restart (the shared helper is `content/rebuild-pipe.ts`). For non-local sources (HTTP URLs, archive entries) it reads content through the pipe and caches to disk as `{pageId}.img` for offline restart recovery; cache files are cleaned up on page dispose. Custom-editor boards reach the same outcome through `BoardEditorModel.getFilePath()` — see [Custom-Editor Boards](#custom-editor-boards).
>
> **Image URL support:** `ImageEditor` can display images from external URLs (e.g. browser context menu "Open Image in New Tab"). For HTTP URLs, an `HttpProvider` pipe is created (serializable, re-fetches on restart). The image binary is also cached to disk as a fallback. For blob URLs (REST client, drawing export), the binary is cached to disk immediately since blob URLs don't survive restart. URL-based images show a "Save Image to File" toolbar button.

> **Board AiVision:** The main board frame can publish one serializable object-model shape with `persephone.aiVision.expose(root)`. `BoardAiVisionChannel` owns registration, transport selection, timeout handling, and the `token`/`incarnation` generations; the frame's AiVision bridge carries requests through the host router. `BoardEditorFacade` exposes the resulting `createRemoteProxy` only as the conditional `app` member after the existing trust gate succeeds. `elements` and `highlight` execute in the frame that owns the controls, and a declaration tagged with a secondary-view id mounts/routes through that board frame. The shape is cleared on reload and teardown, while secondary frames share the board's root rather than registering their own.

The `.app` registration uses `reason: "register"` for a new remote and `reason: "refresh"` for
`remote.refresh()`. It also uses two generations: `token` changes on every shape publication and
keys the proxy cache, while `incarnation` changes only for a new remote and validates in-flight
requests. Thus refresh rebuilds the proxy without cancelling calls already using the same live
handlers; a reload or replacement requires the caller to read `.app` again. Refresh also records a
renderer event for the agent. A trusted board can call `remote.notify(text)` to record a short,
rate-limited board-authored event; this is distinct from `persephone.notify`, which displays a
toast.

### Board frame channels

The board shim and host renderer share the private frame protocol in
`ipc/board-bridge/frame-protocol.ts`: typed per-direction request and event maps carried by `req`,
`res`, and `evt` envelopes. `HostFrameChannel` in `src/board-shim/board-host-frame-channel.ts` is the shim-side
endpoint; `BoardFrameEndpoint` is the renderer-side endpoint and reuses `PendingRequests` and the
shared wire-error conversion. The protocol is private to the shipped shim and renderer and does not
change the public `window.persephone` contract.

`BoardFrameSession` owns one iframe's generation, host registration, handshake, current-frame check,
and retirement policy. `BoardWebview` constructs the iframe and session as a native view. A
`BoardHostRouter` installs the request and event table, applies trust and permission gates, and
delegates feature work to focused bridges under `editors/board/frame/`. Model state has separate
owners under `editors/board/model/`: the frame registry, chrome, AiVision channel, source inbox,
page-state store, and content resources. Frame retirement notifies these owners so per-frame state
is cleared with the retired generation.

### Board bridge clipboard

Trusted and bundled board frames expose `persephone.clipboard.writeImage(data)` and
`persephone.clipboard.writeText(text)`, routed through Electron's main-process clipboard. The
native path does not require the board document to be focused, which covers actions triggered from
Persephone's own toolbar where `navigator.clipboard` would reject.

### Log View text and entries

`JsonlLogDocument` keeps the text that its entries stand for. When the new text is the old text plus
complete lines, only those are parsed; else all of it is. A line that cannot be read is skipped and
reported, and the other entries stay. Entries are matched to lines by position, not by id, because a
program that starts again repeats its ids. A changed entry that is not written yet survives a new text
only when its line is unchanged.

### Grid column identity

Grid uses each column's `key` as its identity. Generated blank columns use the next available
spreadsheet-style name (`a` through `z`, then `aa`, `ab`, and so on). `GridEditor` also remembers
keys minted during an av-grid batch until `onColumnsChange` reports the committed column set;
av-grid may call `newColumn` several times before publishing the batch, so committed state alone
is not sufficient to allocate unique keys. Header-free CSV rows are normalized to the same letter
sequence, while headered CSV uses the header text as the key. A repeated header gets `a (2)`, an
empty header cell or a field past the header gets the letter of its position, and `Column.name`
keeps the original header text (`""` for the last two). The header line is written from
`Column.name`, so with a header row the caption is file text: remembered column settings do not
rename it, and changing it is an edit.

Column settings, filters, and sorting refer to these keys. When a file's detected keys change,
unmatched persisted column settings are discarded rather than applied to another column. There is
deliberately no migration from the former numeric ordinal keys: a numeric key can also be a valid
CSV header, so it does not identify which naming scheme produced it.

A persisted filter or sort naming a column that is gone is therefore routine — toggling the CSV
header row renames every column at once — and av-grid validates both loudly, failing the whole
grid over one casualty (`Unknown column "0" in filters[0]`). So `GridBodyView` passes only the
filters whose column is live, and `setGrid` applies a remembered sort only when its column is
there. Both prune on the way to av-grid rather than in state, so a filter whose column comes back
— the same header toggle, undone — is still there when it does.

Each format has a codec in `editors/grid/formats/`. `codec.parse(content, options)` returns a
`GridDocument` (`GridCodec.ts`): the rows, the columns, an optional `error`, `newRow(rowKey)` and
`serialize(rows, columns)`. Everything needed to write the text back (root shape, plain-value rows,
delimiter, line breaks, final line break) stays in that closure, so a new format fact belongs in
`parse`, not in `GridEditor`. `newRow` gives a blank row of the document's shape: a plain value in a
list of plain values, an array in a list of arrays, else an object. Numbers that a double cannot hold
are kept as source text by `utils/exact-numbers.ts`. `GridEditor` selects the codec from its editor
id, owns the CSV options, and publishes the rows to the view.

**The source text is the base of a write**, so only what the user changed gets new text. Nothing
tracks changed rows: `serialize` reads the source piece of a row again (rows are found by row key)
and keeps it only when it gives the same keys and values as the live row, so a change made by a
script needs no report and a mapping mistake cannot write stale data. `source-text.ts` holds a text
as a head, items with the gap before each one, and a tail, and writes a new list from it; it serves
the rows of all formats, JSON members and array elements. The written text is the source of the next write.
The pieces are found at the first write, so a file that is only viewed pays nothing for them; when
their number differs from the number of parsed rows, the whole text is written from the values.
`json-source.ts` (JSON and JSONL) keeps the text of the members that did not change and formats new
text like the file. `csv-source.ts` (with `csv-records.ts` for the borders of records and fields)
keeps quoting, empty lines and short rows.

The CSV delimiter has one decision, `csvDelimiterFor` in `csv-delimiter.ts`, taken at the first text
that is not blank: a delimiter chosen by the user or a script is always used, a remembered one stays
while it splits the text, else it is detected outside quoted text.

`GridEditor.canWrite` is the one write gate: it is false while the text could not be read or the
document is locked. Nothing is written then, mutators throw (`assertCanWrite`), and the view is not
editable. While no grid is mounted, the model holds the rows: releasing the grid takes the live rows
back.

Rows are plain objects, and JavaScript lists integer-like keys (`"2024"`) before all others, so the
column order cannot be read back from the rows. A codec whose format has a source order passes it to
column detection (the CSV codec does, from the header row). Serialization follows the column order,
so a CSV file with year columns saves in its original order too.

Column detection takes the keys from every row; a sample of about 1000 rows decides types and widths,
and the rows that carry a key decide for one that the sample lacks. The source-order and sampled keys
are always columns; other keys fill up to 1000 columns, and the footer (in Log View, a notice line)
shows how many are left out.

A page can start with editor settings already chosen: `PagesLifecycleModel.addEditorPage` takes an
optional internal `editorSettings` argument and stores it on the new host, as if the user had chosen
those settings earlier. The Markdown table's **Open in Grid editor** uses it to open a CSV grid with
the first row as column names. The scripting wrapper passes four arguments, so scripts cannot seed
settings. Boards reach the same path only through `openContent({ csvHeaderRow: true })`, which
`board-open-content.ts` maps to that one setting for `grid-csv`.

## Rendering Architecture

The board editor follows the same native page path: `BoardEditorView` owns the board's exclusive
branch (the board, or a placeholder under the page toolbar: not found, disabled, not trusted, content error), while
`BoardWebview`, `BoardToolbar`, `BoardNotFoundView`, `DisabledBoardView` and `UntrustedBoardView` are native views. The board iframe and any secondary board frame therefore
remain native-owned children of the page slot; a board branch mounts no other root.

```
RenderEditor
└── AsyncEditorView
    └── module.View → native VanillaView root
```

All editors flow through the same path. Every `EditorModule` has one required framework-free `View` arm, and `AsyncEditorView` mounts it directly. Native text editors compose `TextEditorPageView`, which maps retained body and contribution roots into `TextChromeView`; no-host editors that need shared page controls compose `PageToolbarView`. `EditorToolbar` and `ContentHostFooter` are native views, not editor-module arms.

**Error protection:** `AsyncEditorView` catches native editor construction, mount, update, and module-load failures and displays `NativeEditorErrorView` with the error message and optional stack.

There are two distinct module-load boundaries on the file-open path. Standalone (no-host)
editors load their `newEditorModel(filePath)` implementation while `buildEditorById` is
constructing the model; user-action callers that own a transient content pipe must guard that
operation and dispose the pipe when construction is abandoned. Text-bearing/content-host editors
are different: their synchronous attach step constructs from the registry's warmed module cache,
while the native editor `View` is loaded and mounted later by `AsyncEditorView`. A registry-cache
miss can therefore fail during synchronous `attachEditorToPage`, while a later view-module failure
is reported by the native error host. A guard around `createEditorFromFile` cannot be treated as
coverage for either later boundary; each caller or view owner must handle the boundary it owns.

The env-vars, file-diff, and board editor bodies are native `VanillaView`s. A board
host introduced by a native view must have explicit geometry in its scoped CSS when the hosted
widget cannot establish its own size.

### Monaco widget hosting

Monaco widgets are owned by two framework-free hosts in `editors/shared/`: `MonacoEditorHostView`
wraps `monaco.editor.create`, and `MonacoDiffEditorHostView` wraps
`monaco.editor.createDiffEditor`. Their `*View.ts` files own the Monaco lifecycle directly.

The hosts are uncontrolled. `initialValue`, or `initialOriginal` and `initialModified`, is read only
when the widget mounts. Later content changes go through `setValue(next)` or
`setDiffValues(original, modified)`. Those methods compare against the current model, no-op when
equal, suppress the host's own change callback while writing, use `setValue` for read-only widgets,
and otherwise replace the changed span with `executeEdits` so external updates preserve undo
history. `setDiffValues` also gives an editable right side the text's line ending, and
`resetDiffValues` replaces both sides with no undo back (another document, or a lock or unlock).
Consumers must not duplicate that policy against the raw Monaco editor.

Compare mode (`editors/compare/CompareEditor.ts`) writes text only through these two methods, so a
synced disk change never marks the right page as modified, while a user edit (undo of a synced change
included) does. A title or path change updates only the labels.

`onMount` receives the host view, not the Monaco widget. Consumers needing widget-specific APIs use
`host.getEditor()`. The hosts have no `theme` or `height` prop: Monaco's theme is global and is
defined/applied by `api/setup/configure-monaco.ts`, while sizing belongs to CSS. Each host has its
own root class and child-width rule because Monaco can collapse to zero width as a flex child.

The Text Editor's `MonacoBodyView` supplies its page-local `wordWrap` state as host options,
mapping it to Monaco's `"on"`/`"off"` values and setting `wrappingIndent: "same"`. Word-wrap
changes update the host with `update()` so they do not pass through the content synchronization
path or write an undo stop. The state is mirrored in the host's editor-settings slot; when that
slot is absent, `editor.word-wrap` is read once to seed the newly shown page, and later setting
changes do not affect an existing page. The Text Editor also registers a focused-instance Monaco
Command Palette action (`text.toggleWordWrap`) alongside its toolbar toggle.

Models created through a host are owned by it. In the single-editor host, `setModel(model,
"owned" | "borrowed")` releases an owned model it displaces; borrowed models are never disposed. The
diff host owns the one original / modified pair it creates at mount and has no model swapping. Both
detach the widget before disposing owned models, and defer that disposal to a macrotask so Monaco has
finished releasing its model references.

## EditorModel Base Class

```typescript
abstract class EditorModel<
    TState extends EditorStateBase = EditorStateBase,
    E extends ComponentQueueEvent = ComponentQueueEvent,
    Q = never,
> extends TModel<TState> {
    readonly id: string;
    readonly editorId: string;          // e.g. "grid-json", "image-view"
    readonly state: TOneState<TState>;
    readonly traits: TraitSet;
    readonly queue: ComponentQueue<E, Q>;
    readonly contentHost: TextFileModel | null;
    readonly filePath: string | undefined;
    readonly sourceLink: StoredLinkData | undefined;
    readonly language: string | undefined;
    readonly displayTitle: string;
    page: IPageHost | null;             // back-reference, set via setPage()

    // Lifecycle (three-phase)
    applyRestoreData(data: Partial<TState>): void;
    switchFrom(oldEditor: EditorModel): void;   // content-host transfer (throws if unsupported)
    restore(): Promise<void>;

    // Navigation hooks
    setPage(page: IPageHost | null): void;
    beforeNavigateAway(newEditor: EditorModel): void;
    onMainEditorChanged(newMainEditor: EditorModel | null): void;
    survivesNavigation(sourceLink?: ILinkData): boolean;  // true → skip save-prompt (editor stays on page)
    keepAliveOnNavigation(): boolean;   // true → stay attached with NO view when replaced as main
                                        // (invisible ownership handle — e.g. a busy Board whose
                                        // spawned processes must outlive its iframe)

    // Persistence
    getRestoreData(): EditorDescriptor;
    confirmRelease(closing?: boolean): Promise<boolean>;
    dispose(): void;

    // Secondary view membership (managed by setter, see secondary-views.md)
    secondaryView: string[] | undefined;

    // Icon (see "Editor icons" below)
    noLanguage: boolean;                 // default false
    getIconElement?: () => Element | undefined; // self-supplied DOM icon for noLanguage editors

    // Page-area presentation hint
    showBackgroundOrnament: boolean;     // default false; when true the page area
                                         // pins the decorative Ornament bottom-right,
                                         // behind content (Settings, About)

    // Page-tab context menu (see "Page-tab context menu" below)
    onGetMenuItems(): MenuItem[];        // default delegates to contentHost
}
```

`EditorModel<T, E, Q>` extends `TModel<T>` and keeps editor-specific request and response types on
its `ComponentQueue<E, Q>`. Cross-editor APIs use the erased `EditorModelInstance` type. Optional
behaviors with one or few implementations live in traits owned by their feature modules rather
than accumulating as hooks on this base class.

Editors expose their own lifecycle and release confirmation methods; `TDialogModel.canClose` is a dialog guard, not a universal editor contract.

## TextHostEditorModel Base Class

Every text-bearing editor that wraps a `TextFileModel` host extends
`TextHostEditorModel` (`/src/renderer/editors/base/TextHostEditorModel.ts`), a thin adapter
between `EditorModel` and the concrete editors (Monaco, Grid, Markdown, Mermaid, SVG, HTML,
Link, Draw, EnvVars, FileDiff, LogView). It composes a `ContentHostSlot`
(`/src/renderer/editors/base/content-host-slot.ts`), which owns the host-adoption lifecycle:

- `CONTENT_HOST_TRAIT` registration (host transfer on editor switch), `switchFrom`,
  `restore` (with the fallback-to-empty-host error path), the public `adoptHost(host)`
  (teardown → `descriptorChanged` forward → title/id stamp → host `state.editor` tag →
  `setPage` propagation), identity-only `getRestoreData`/`applyRestoreData`,
  `confirmRelease`/`saveState`/`setPage`/`dispose`, and the `contentHost`/`host` accessors
  plus `findCompatibleEditors`/`getNavigatorTarget`.
- A **host-subscription registry**: subclasses attach domain subscriptions via
  `registerHostSubscription(unsub)`; the whole set is torn down together on re-adopt, on
  trait extraction (switch-away), and on dispose — a subclass cannot leak a subscription by
  forgetting a release handle.
- A **content echo guard**: editors that serialize back into the host call
  `writeToHost(content, byUser?)`, and read external changes via
  `subscribeHostContent(handler)`. The shared guard matches the exact written content; a matching
  notification is consumed, while every nonmatching notification clears pending tokens before the
  handler processes the genuine external change.
- A **host-settings mirror**: `mirrorHostSettings(apply, snapshot, selector?)` seeds editor
  state from `host.getEditorState(editorId)` and mirrors later changes back with
  `setEditorState`, so per-editor view settings (Markdown `compactMode`, Mermaid
  `lightMode`, Grid columns/filters, …) survive both editor switches and app restarts.

When a view setting has an application default, the editor may seed the host slot before
installing the mirror, but the host value is authoritative once the slot exists. Monaco's Text
Editor uses this shape for `wordWrap`: it reads `editor.word-wrap` only for a newly shown page,
then preserves the page-local choice across editor switches and restarts.

The slot accepts owner options for title selection, editor-id stamping, fallback-host creation,
and attach/extract/state-change hooks. This keeps the lifecycle shared while preserving the
different title, restore, and host-state behaviors required by each owner. Board models compose
the same slot directly because they must retain their own inheritance: `BoardContentEditorModel`
adds the board's content-host error state and file-path fallback, while `BoardInfoEditorModel`
uses a no-fallback, tolerant transfer and retains its host-less file/folder behavior. The slot
does not import board code.

Subclass hooks: `displayName` (error/notify strings), `adoptHost` override (call `super`
first, then wire domain subscriptions / kick an in-adoption parse), `onHostAttached(host)`
(initial load — runs once per attached host: on `switchFrom`, in `restore()` for session restore
and open-file, and through `bootstrapFromHost()` for callers that never call `restore()`. It does NOT run on a bare `adoptHost`), `onHostExtracted()` (clear domain refs when a successor extracts the host), and
`untitledName()` (title fallback, e.g. `"untitled.link.json"`).

The board editors do not extend it: `BoardContentEditorModel` already extends
`BoardEditorModel` (single inheritance), and `BoardInfoEditorModel` deliberately deviates
from the standard lifecycle. Both compose `ContentHostSlot` with owner-specific options rather
than duplicating host transfer, persistence, subscriptions, and disposal. Board content changes
cross the frame bridge through `BoardEditorModel` virtual methods; the content-host board
implements those methods and uses the slot's guarded content subscription and write. Grid also
uses `writeToHost` and `subscribeHostContent`, so editor writes and genuine external changes share
the bounded exact-content echo guard.

## Editor icons

The glyph that represents an editor — on its page tab, in the Tools & Editors list, and at the start of its sidebar panel headers — comes from one of two sources, decided per editor:

- **`noLanguage` editors** (`noLanguage = true`) supply their own icon through `getIconElement` — e.g. `this.getIconElement = () => createIconComponentElement(GitIcon)`. These are editors with no Monaco language (Git Tree, Archive, Explorer, Storybook, …). An editor that sets `noLanguage` but no `getIconElement` shows no icon.
- **Language editors** (`noLanguage = false`, the default) derive a file-type icon from their
  `language` + `title` via the native resolver in
  `components/icons/language-icon-resolver.ts`, which resolves the language map, compound-extension
  patterns like `*.link.json` → Links, the OS system icon, then a default.

This decision is centralized in the shared **DOM-first editor-icon resolver** ([`components/icons/icon-elements.ts`](../../src/renderer/components/icons/icon-elements.ts)):

```typescript
createEditorIconElement({
    noLanguage: model.noLanguage,
    getIconElement: model.getIconElement,
    language: model.language,
    title: model.title,
});
```

`createEditorIconElement` accepts a duck-typed source rather than importing `EditorModel`, so `components/icons` stays decoupled from the editors layer. It prefers an editor's `getIconElement()` when available, then the language/file DOM resolver, and returns either `{ kind: "element", element }` or `null`. The resolver forces **no size and no color**: icons carry their own sizing, and leaving `color` unset lets the surrounding header color cascade — monochrome `currentColor` icons follow the header state, while explicitly-colored icons keep their own hue.

`getIconElement()` must return a fresh detached node for each call. A DOM node is single-use: passing the same node to a tab and a panel, or to two menu hosts, moves it to the later host and makes it disappear from the first. Build editor glyphs at the point of use rather than caching or sharing them. The theme icon module (`theme/icons.ts`) is a builder contract: `SvgIconComponent` exposes a required `createElement` function and optional `viewBox`; native callers use the builders in `components/icons/icon-elements.ts` and `theme/icons.ts`.

The Tools & Editors list keeps its **own** per-item icon in [`creatable-items.ts`](../../src/renderer/api/creatable-items.ts) (it lists editor *types*, not live models), so a new editor icon must be set there too if the editor appears in that list.

## Page-tab titles and sound controls

`EditorModel.displayTitle` is the editor-owned presentation title for a page. It defaults to the
model's English `title`; `tab-title-registry.ts` applies the formatter registered for the editor id
when the tab or open-tabs sidebar needs a localized display value. The stored editor title and
script-facing page title remain English. Board titles use the shared `boardIdentity` service for
localized manifest names while preserving the model's title ownership rules.

Sound controls use the optional `IAudibleEditor` contract in `base/audible-editor.ts`. Editors that
own audio expose current audibility, mute state, whether to show a sound control while silent, and
the mute-all action through that contract. Tab presentation can then read audio state without
depending on individual editor classes; legacy editor-state fields remain a compatibility fallback.

## Page-tab context menu

A page tab's right-click menu has two tiers. The **tab-level** items (Close, Close Others, Close to Right, Open in New Window, Duplicate, Pin/Unpin) are built with the shared helpers and constants in `PageTab.ts` and are identical for every editor — they call only page/`PagesModel` operations. The **editor-specific** items come from the editor model itself, through a single hook:

```ts
onGetMenuItems(): MenuItem[] {           // EditorModel default
    return this.contentHost?.onGetMenuItems?.() ?? [];
}
```

`PageTabView.handleContextMenu` appends `mainEditor.onGetMenuItems()` after the tab-level items and stamps `startGroup: true` on the first contributed item, so the tab owns the divider between the two tiers.

The default routes to the content host, which is the extensibility seam:

- **Text-bearing editors** get the full text-file menu for free — `TextFileModel.onGetMenuItems()` returns it, and every editor that wraps a `TextFileModel` host inherits it without per-editor code.
- **Non-text editors** override `onGetMenuItems()` to contribute their own items (Git Tree → "Open Git Root Folder" / "Copy Remote URL"; Image/Archive → the file-path items; Board → "Copy Board Path" / "Open Board Folder"). The Board editor appends its items after the base result so a content-host board retains its inherited text-file menu.
- An editor with nothing to add inherits the base default and a null content host, returning `[]` — so no disabled/irrelevant items appear.

The menu items themselves live in [`editors/shared/editor-menu-items.ts`](../../src/renderer/editors/shared/editor-menu-items.ts):

- `textFileMenuItems(host)` — Save / Save As / Rename / file-path items / encryption group. The single home of the text-file menu; `TextFileModel.onGetMenuItems()` returns it, and `TextFileModel` owns `promptRename()` (the rename dialog).
- `filePathMenuItems(filePath)` — Show in File Explorer + Copy File Path. Reusable by any editor with an on-disk path (the text host, plus standalone Image / Archive editors). Disabled (not hidden) when the path is absent.

## Text content host

`TextFileModel` owns retained content and settings, file I/O, encryption and the content pipe, including the draft of unsaved text. `EditorModel.contentHost` exposes it for text-bearing editors.

Text-bearing editors hold a `TextFileModel` through `contentHost`. The trait transfers that same model between editors without re-reading or disposing it.

### Markdown and Mermaid rendering security

Markdown rendering parses raw HTML for compatibility, then sanitizes the resulting HAST before
creating DOM nodes. Script, frame, form, style, and other active-content elements are removed, and
URL-bearing properties are checked against the Markdown link and image scheme allowlists. The
sanitizer preserves the boolean `open` attribute on `<details>`; a later HAST pass wraps the
non-`<summary>` children in `.md-details-body` for the scoped Markdown preview styling.
`markdown-sanitize.ts` also owns the content-origin policy. Only a local document (a local path or
`file:`, `mneme:`, `persephone-guide:`) may load `file:` or network-share resources and render Mermaid. In
untrusted Markdown, resource attributes (including `srcset`) keep only web image URLs, a `style` with a
function that is not known to load nothing is removed, and Mermaid blocks show as code.
`MarkdownBlockView` derives the origin from `filePath` (no path is untrusted); a caller whose text does
not come from that file passes `origin`.
Mermaid diagrams render with `securityLevel: "strict"`; error rendering is suppressed and the
temporary body container is removed after each render, including when parsing fails.

The Mermaid page toolbar offers **Look** choices (Classic, Neo, Hand-drawn) and **Layout** choices
(Dagre, ELK). The selected values are saved in the page's editor-state slot and restored per page;
new pages and invalid or absent saved values use Classic and Dagre. A selection rerenders the page
immediately. Markdown code blocks and Log View Mermaid output keep the shared renderer's Classic
look and Dagre layout, independent of Mermaid page settings. The option types, validators, and
defaults live in `editors/mermaid/mermaid-options.ts`.

## CONTENT_HOST_TRAIT

Switchable text-bearing editors expose `CONTENT_HOST_TRAIT` so any owner can transfer their host to a new editor instance:

```typescript
const CONTENT_HOST_TRAIT = new TraitKey<IContentHostTrait>("content-host");

interface IContentHostTrait {
    extractContentHost(): TextFileModel;     // detach — old editor must NOT dispose it
    adoptContentHost(host: TextFileModel): void;  // take it back after a failed switch
    releaseContentHost(): void;              // drop it without flushing or hooks
}
```

The transfer runs through the **new** editor's `switchFrom(oldEditor)` (implemented by
`ContentHostSlot`, delegated to by `TextHostEditorModel` and composed by the board holders): it
reads the old editor's `CONTENT_HOST_TRAIT`, calls
`extractContentHost()` (which writes the old editor's pending edits, tears down its host subscriptions
and detaches without disposing), preserves the old editor's `id` for cache-file continuity, then
`adoptHost()`s the extracted host. Content, file path, modifications, I/O state, encryption
all survive the switch untouched because the host is the same object.

## IImageExport

Editors that render visual content — the Mermaid preview, SVG preview, Image viewer, and HTML viewer — implement the `IImageExport` capability (`/src/renderer/editors/base/IImageExport.ts`):

```typescript
interface IImageExport {
    exportPng(): Promise<Blob>;          // rendered content as a PNG blob (natural size, 1×)
    suggestedImageName(): string;        // file basename without extension
}
```

For the rasterising editors (Mermaid, SVG, Image), export runs at the **model level and is host-independent** — it does not require a mounted view, so it works for a page that is not the active tab. The pure helpers in `/src/renderer/core/utils/image-raster.ts` do the canvas and Blob work: `rasterToPngBlob(src)` loads any source (an `image/svg+xml` data URL, a blob URL, or an http(s) URL) into an offscreen `<img>`, draws it to a canvas at natural size, and encodes a PNG. Because the browser performs the rasterisation, fonts and text render correctly — output external "SVG → PNG" tooling fails to produce. `editors/shared/image-actions.ts` owns shared copy, save, open-in-view, and edit actions; `ImageActionsToolbarView` presents those actions while each editor keeps its own export and failure policy.

The Image editor's script facade also uses `rasterToPngBlobWithDimensions(src, maxDimension)` for
its read-only inline MCP result. That helper preserves the source aspect ratio, limits the longer
side without changing the natural-size `IImageExport.exportPng()` contract, and reports both applied
and original dimensions alongside the PNG blob. It remains view-independent, so the facade can read
an inactive image page without using viewport geometry.

Each model builds its own source before delegating: Mermaid uses its rendered SVG data URL (rendering on demand via `renderMermaid` when the preview has not been generated), SVG builds the `image/svg+xml` data URL from host content, and the Image viewer rasterises the displayed image URL. The shared `ImageViewport` UIKit component's clipboard copy shares the same canvas path (`imageElementToPngBlob`). Its zoom/pan model is view-local; the editor models remain responsible for source data and export capabilities.

The Image viewer's annotation state is owned by `ImageAnnotationModel`, while `ImageAnnotationView` and `ImageAnnotationPanelView` render and edit that state. `ImageAnnotationModel` also owns the natural image size, which `ImageEditor.loadAnnotationDimensions()` alone measures. While the size is unknown (the image does not load, or has no raster size) there is no drawing, nothing is written, and stored marks stay on disk. Committed marks use natural-image pixel coordinates and are stored separately from the page descriptor in a versioned `<editor-id>_annotations.txt` cache file, managed by `ImageAnnotationStore`. Restore validates the shape and image dimensions before adopting marks; invalid or size-mismatched data is discarded. The store serializes debounced writes, clears an empty cache, and flushes before editor state is saved. Image editors declare their duplicate-cache ownership through `EditorModel.ownsDuplicateCache()`, so duplication copies both cached image bytes and annotation data under the new editor id.

`ImageEditor.exportPng()` composites the original image and committed marks at native resolution, including white paper where a mark extends beyond an image edge. Copy, Save as PNG, `savePngToFile()`, and `read()` use this composition; `read()` then applies its bounded-size conversion. Save original continues to write source bytes unchanged. Opening a marked image in Drawing hands off a flattened PNG, leaving the original image and its annotations intact. Committed marks set the editor's modified state and prompt on ordinary release; undoing or clearing the last mark removes that state and cache. A release reason lets board-window shutdown preserve annotations without a discard prompt.

The **HTML viewer captures differently**, and is the one implementer whose `exportPng()` is *not* headless. Its content renders in a sandboxed iframe loaded from the isolated `html-preview://` origin, with a preview-specific CSP separate from the strict main-window policy. For a plain local file source, the preview protocol serves the current editor text at the root URL and can serve sibling resources from the source file's containing folder; canonical path checks confine those requests to that folder. Other HTML sources have no local resource root. The CSP permits same-origin preview resources and the supported web, data, and blob sources while blocking `file:` access. Each preview gets its own origin and its storage is cleared when the preview is removed. The document is cross-origin to the renderer, so it cannot be rasterised to a canvas. Instead `exportPng()` captures the **live on-screen iframe** pixel-for-pixel (WYSIWYG — the image matches exactly what is displayed) via the `capturePageRegion` IPC endpoint, which runs `webContents.capturePage(rect)` in the main process with the rect scaled by the window zoom factor. This requires a mounted, visible view and throws otherwise. The view reports the iframe element to the model through `setCaptureElement`, and the model derives the capture rect from its `getBoundingClientRect()`. Its toolbar exposes Copy and Open in browser actions plus a "…" menu (Save as PNG / Open in Image View / Edit Image). Open in browser is shown for plain local and HTTP(S) sources and opens their source URL (the saved file for local sources), not unsaved editor text. The menu's Open in Image View action feeds the captured blob to `pages.openImageInNewTab`; Edit Image sends a data URL through the image-edit open pipeline (using the shared `blobToDataUrl` helper).

Two shared entry points sit on top of `exportPng()`: `savePngViaDialog(source)` (prompts for a path; backs the editors' toolbar "Save" actions and surfaces failures as a toast) and `writePngToFile(source, filePath)` (writes directly; backs the `savePngToFile(filePath)` script-facade method). The Image viewer additionally offers a "Save original" action that writes the source bytes in their original format without re-encoding.

## Owner-Orchestrated Switching

Editor switching is initiated by the owner (the page), not by the editor itself. `PageModel.switchMainEditor(newEditorId)` — implemented in [`editor-switch.ts`](../../src/renderer/editors/base/editor-switch.ts), reached through a thin dynamic-import delegate on the page — creates the new editor via `editorRegistry.createEditor(newEditorId)` and hands it the old one:

```typescript
const newEditor = await editorRegistry.createEditor(newEditorId);
await transferHostInto(page, oldEditor, newEditor);   // switchFrom → restore → setMainEditor
```

`transferHostInto` (`editors/base/host-transfer.ts`) is the only owner of that sequence. A failure
before the install gives the host back to the old editor and disposes the new one without letting it
write into the document.

A new editor that is loaded after a wait is installed by the same file. `installLoadedEditor`
disposes it when the page closed or got another main editor meanwhile (`transferHostInto` ends with
it). Rebuild-over-file and the folder strategies, which load a new editor instead of transferring a
host, go through `replaceMainEditor`: it asks to leave the old document and loads, and when that
document changed during the load it disposes the new editor, asks and loads again.

For non-text editors (Image, Browser, etc.) without `CONTENT_HOST_TRAIT`, there is no host to transfer — switching is a plain create+swap.

When the **source** is host-less but the **target** is a built-in file editor, a plain create+swap is not enough — the target has no host to adopt and its `switchFrom` would have nothing to build over. This happens when switching back from the Board Info install page ("+"), or from the host-less Archive viewer that claims zip-based files (`.xlsx`/`.docx`/`.pptx`). In that case `switchMainEditor` dispose-and-rebuilds the target over the file (`createEditorFromFile(filePath, …)`), reading the source editor's `filePath` (which host-less editors like Archive expose via a getter override). The Board Info target itself is exempt — its tolerant `switchFrom` captures the source's `filePath` so the install page can still match catalog editors and keep the file name.

Folder editors are a second host-less switching case. `category-view`, `git-tree`, and
`mneme-root` expose a verified `folderAnchor` and return the registered folder candidates for
that directory from `findCompatibleEditors()`. When switching between those candidates, the
switcher asks the target module's `newEditorModelForFolder(anchorFolder)` factory to preserve
the editor-specific interpretation of the same directory. Switching to Folder View builds its
category link from the page's matching Explorer provider, preserving the provider type and
source URL needed by the category editor; a self-rooted file provider is the fallback outside
Explorer pages. An editor whose marker no longer resolves simply has no compatible folder
switch options.

Trusted or bundled boards can join this host-less folder family independently of their file association. A
board declares `folderEditorMasks` to match the folder itself and optional `folderEditorPriority`
to compete for the default folder editor; these fields are a separate manifest axis from
`folderMasks`, which only narrows file associations. The merged folder resolver compares trusted
board claims with the built-in resolver (strictly-greater priority; built-ins win ties), while the
switch list keeps built-ins first and appends matching board candidates in registry order. A resolved
board uses the generic `folder-editor://` link, which carries `{ editorId, anchorFolder }` as
UTF-8-safe base64 JSON; its lifecycle path validates the current trusted claim before constructing
the board.

## EditorModule Interface & Registration

Each editor folder's `index.ts` exports an `EditorModule` — the lazily-loaded half of the
registration (`/src/renderer/editors/base/editorRegistry.ts`):

```typescript
interface EditorModule {
    createEditor(): EditorModel;         // factory for a new instance (default state, id: "")
    newEditorModel?(filePath?: string): Promise<EditorModel>;
        // file-open factory for standalone (no-host) editors whose construction depends on
        // the opened path — decoding a link (git-tree, mneme-root, board, toolset, category),
        // seeding path-derived state (image, video), or reading the target (archive)
    newEditorModelForFolder?(anchorFolder: string): Promise<EditorModel>;
        // folder-open/switch factory for editors that claim a filesystem directory;
        // the editor derives its own state from the verified folder anchor
    // The required native main editor arm.
    View: VanillaViewCtor<{ model: EditorModel }>;
}
```

`View` is required. Page views compose their body views directly. The registry stores and
returns the native constructor as-is. All chrome
callers use native views, and `AsyncEditorView` mounts the module's `View` directly.

The eagerly-registered half is the `EditorDefinition` (`id`, `name`, optional `guidePath`,
`hasContentHost`, `match?`, `loadModule`). `guidePath` is the canonical path in the packaged
guide corpus, without `.md`; it is used by editor-facade help and the active-page guide entry
points. Registration lives in `/src/renderer/editors/register-editors.ts` as a **table + loop**:
one row per editor (`{ id, name, guidePath?, hasContentHost?, capabilities?, load }`), with
`match` derived from `EDITOR_MATCHERS[id]`. Matcher-free standalone editors make no matching
claims. Each row's `load` keeps a literal `import("./…")` so Vite code splitting is preserved,
and row order breaks equal-tier matches.
`sessionOnly?(descriptor)` marks a descriptor that must never be written to the window-state
file nor restored from one (the browser row answers true for incognito and Tor pages);
`PagesPersistenceModel` asks `editorRegistry.isSessionOnly()` on every save and restore and drops
the whole page.
`capabilities?` declares built-in handoffs owned by the editor. The renderer capability service
seeds `app.capabilities` from these declarations at startup, keeping page/editor construction in
the editor registry while exposing a stable handoff surface to scripts and other callers.

## Editor Construction Paths

All construction is registry-driven; there are three paths:

- **Open a file (text-bearing).** The open flow builds a `TextFileModel` host, restores it,
  and `editors/editor-factory.ts` constructs the editor named by `host.state.editor` via
  `editorRegistry.createEditorSync` and calls `adoptHost(host)`. The file-open path leaves the load
  hook to the `restore()` that follows; `createEditorFromContentHost`, for callers that never call
  `restore()`, also calls `bootstrapFromHost()`. It must stay
  **synchronous** — it sits under the sync scripting APIs (`addEditorPage`, `openLinks`,
  `addEmptyPage`, `page.grouped`) — so `createEditorSync` reads the registry's module cache,
  which `preloadContentHostModules()` warms in the background at the end of registration.
  Monaco is the one static exception (the guaranteed-sync floor): the startup empty page and
  `requireGroupedText` construct it before the preload can be assumed complete.
- **Open a file (standalone).** `buildEditorById` asks the module for `newEditorModel(filePath)`;
  a no-host id without one (browser, settings, …) is never a file-open target and falls back
  to a text host.
- **Editor switch / session restore.** `editorRegistry.createEditor(id, instanceId?)` +
  `switchFrom(oldEditor)` (switch) or `editorRegistry.restoreFromDescriptor(descriptor, context)`
  (restore) — see Owner-Orchestrated Switching above. During restore, an editor module may own
  its persisted descriptor through `restoreFromDescriptor`; otherwise the registry uses the
  descriptor's host and the editor definition's `hasContentHost` metadata to select the default
  host or standalone restore path. The page persistence model normalizes page-level descriptors,
  asks the registry to restore each editor, attaches the returned editors, then applies the page
  sidebar. `createEditor` awaits the module load, then delegates to `createEditorSync`, so the
  id-stamp rule lives once: modules construct with `id: ""`, and only a real (non-empty)
  `instanceId` is stamped.

## Scripting Facades

Editor facades provide safe, typed script access through the current-page `page.editor` node. Each
operation facade wraps the page's `mainEditor` (an `EditorModel` subclass) directly — there is no
separate view-model layer. The union is discriminated by `id`; registered editors without an
operation facade use `GenericEditorFacade`, which exposes only identity metadata.

| Facade access | Facade | Wraps |
|--------|--------|-------|
| `page.editor` | `TextEditorFacade` | `MonacoEditor` |
| `page.editor` | `GridEditorFacade` | `GridEditor` |
| `page.editor` | `LinkEditorFacade` | `LinkEditor` |
| `page.editor` | `MarkdownEditorFacade` | `MarkdownEditor` |
| `page.editor` | `AboutEditorFacade` | `AboutEditor` |
| `page.editor` | `SvgEditorFacade` | `SvgEditor` |
| `page.editor` | `HtmlEditorFacade` | `HtmlEditor` |
| `page.editor` | `MermaidEditorFacade` | `MermaidEditor` |
| `page.editor` | `BrowserEditorFacade` | `BrowserEditor` |
| `page.editor` | `McpInspectorFacade` | `McpInspectorEditorModel` |
| `page.editor` | `ImageEditorFacade` | `ImageEditor` |
| `page.editor` | `VideoEditorFacade` | `VideoEditor` |
| `page.editor` | `FileDiffEditorFacade` | `FileDiffEditor` |
| `page.editor` | `ArchiveEditorFacade` | `ArchiveEditor` |
| `page.editor` | `EnvVarsEditorFacade` | `EnvVarsEditor` |
| `page.editor` | `FolderViewEditorFacade` | `CategoryEditorModel` |
| `page.editor` | `GitTreeEditorFacade` | `GitTreeEditorModel` |
| `page.editor` | `LogViewEditorFacade` | `LogViewEditor` |
| `page.editor` | `GenericEditorFacade` | Any registered editor without an operation facade |

Facades live in `/src/renderer/scripting/api-wrapper/`. Interfaces in `/src/renderer/api/types/*.d.ts`.

The structured-data and navigation facades expose copied model snapshots and model-owned actions;
they do not inspect mounted views or hand out live state arrays. Grid,
Environment Variables, Archive, Folder View, Git Tree, and Log View also publish curated
`elements` and `highlight(name, message?)` descriptors where the surface has addressable controls.
The Log View facade is also available as the `pages.logView` collection node, which points at the
fixed `mcp-ui-log` page and supports non-blocking output plus dialog read-back.

`page.editor` is a read-only discriminated facade union. Use `page.editorSwitches.switchTo(id)` to
change editors; the operation uses the same merged option projection as the toolbar and verifies
that the awaited switch completed. The switch projection is shared by
`PageToolbarView` and `PageEditorSwitchesNode` through
`/src/renderer/editors/base/editor-switch-options.ts`.

## Editor categories

The new-page editor menu and the Tools & Editors surfaces use the ordered `editor-categories` setting.
`EditorCategoriesModel` (`api/editor-categories.ts`) owns its `{ id, name, items }` records, exclusive
membership and board-pin pruning. Top is fixed first; Other is derived from eligible unassigned editors. A board ref
is `board:<root>`; every trusted board is eligible, also a file-associated one, and a disabled bundled board is
not. In `editors/tools-hub/`, `EditorsTreeView` merges the built-in catalog with the renderer `BoardRegistry`,
and `EditorCategoriesView` shares its column-flow list with the anchored new-tab popover. The old
`pinned-editors` array is moved into Top at settings load and removed.

## Editor Resolution

When a file is opened:

```
File path → editorRegistry.resolve(filePath) → EditorModule → createEditor() / newEditorModel(filePath) → Render
```

`resolve` uses the `file` matcher axis and chooses the highest nonnegative tier; equal tiers keep
registration order. Named tiers are defined once in `editor-matchers.ts`: Monaco's file fallback
is 0, Markdown's default is 10, specialized file names are 20, exclusive viewers are 100, and
`tree-category://` pseudo-paths are 200. Markdown sits at 10 because Persephone is used far more
as a documentation *viewer* than as a Markdown editor, and its extension set comes from the shared
Monaco language table (`getLanguageByExtension`). Content detection does not affect file-open
resolution.

All editor registration is in `/src/renderer/editors/register-editors.ts`; matcher rules are in
`/src/renderer/editors/base/editor-matchers.ts`. `EditorMatcher` has one contract: optional
`file`, `language`, `content`, `folder`, and `host` rules. An absent tier means no claim. Language
results can separately express support without a switch offer or reject a language. The
`EditorRegistry.QUERY_RULES` table declares each query's axes, score direction, selection and tie
rule; `rank()` evaluates the matcher rules and owns the single stable sort.

The query rules preserve the distinct callers: file open sorts file claims descending and selects the
first; language switch sorts language tiers ascending; preview excludes Monaco, requires a language
tier and rejects files that fail an existing file matcher, then selects the last ascending result;
language validation falls back only on explicit `valid: false`; folder open selects the first
highest-tier claim and folder switch returns all claims ascending.

Folder matchers are synchronous: Category View claims every directory at tier 0, while Git Tree
and Mneme claim enabled, marker-verified `.git` and `.mneme` directories at tier 20. The marker
probe is isolated in `/src/renderer/editors/base/folder-markers.ts` because the registry contract
is synchronous. `resolveForFolder` selects the highest tier, with registration order breaking
ties; `getFolderEditors` returns all claimants in ascending tier order.

The Git Tree view remembers its column order/width layout and bottom-panel height through
the global UI-preference cache. The editor model keeps page-local state for the current instance;
the view seeds only missing values for a newly opened page and writes settled splitter values after
a moved gesture.

`FileTreeProvider` uses the resolved id and its optional `folderIcon` metadata for tree rows,
while `folder-editor-link.ts` maps the id and
anchor to the existing category, Git Tree, or Mneme link scheme.

## Custom-Editor Boards

A trusted or bundled **Board** can register itself as the editor for a file type, so it appears in the editor switch next to Monaco (and can become the default open target) — the same extensibility the built-in editors have, but authored entirely outside Persephone's static editor table. A board declares the association in its `board-manifest.json`:

- `fileMasks` — glob masks (`*`, `?`) matched against the file **basename** (e.g. `["*.drawio"]`, `["*.grid.json"]`). A wildcard-free entry is read by shape: one that starts with a dot or contains none at all is an **extension** (`"drawio"`, `".drawio"` → `*.drawio`), while one with a dot inside it is a whole **file name** kept exact (`"DASHBOARD.md"`, `"package.json"`) — that is how a board claims one specific file rather than a file type.
- `contentMasks` — case-insensitive regular-expression sources tested against the first 64 KiB of page content. A match adds the board to the editor-switch options, including for untitled pages; it never selects the default editor when a file opens. This axis is independent of `fileMasks`, and malformed or oversized expressions are ignored.
- `folderMasks` — optional folder globs that **narrow** `fileMasks` to certain locations (e.g. `fileMasks: ["DASHBOARD.md"]` + `folderMasks: ["*/tasks"]` claims only a dashboard that sits in a `tasks` folder, not every `DASHBOARD.md`).
- `folderEditorMasks` — optional folder globs that match the **folder itself**, creating a
  folder-editor association even when the board has no `fileMasks` or `contentMasks`.
- `folderEditorPriority` — optional folder-resolution priority for `folderEditorMasks`; a board
  becomes the default folder editor only when it strictly exceeds the matching built-in priority.
- `editorPriority` — the board's slot on the same numeric resolution ladder the built-in editors use (monaco 0 / markdown 10 / compound names 20 / viewers 100 / category 200 — see [Editor Resolution](#editor-resolution)). The board becomes the **default** editor for its masks only when this strictly exceeds the best built-in claimant; omitted/`0` makes it a switch option only. Note the floor is not always 0: a board claiming a Markdown file competes with `md-view` at 10, so it needs `editorPriority` above **10** — not merely above 0 — to open by default.
- `editorName` — the switch-widget label (falls back to the manifest `name`, then the folder name).
- `editorSources` — `"local"` (default) or `"any"`: whether the board may be offered for a **non-local** source (an archive entry, an `http(s)` URL). Default-closed on purpose — see [Non-Local Sources](#non-local-sources).

These fields are honored only for trusted boards and enabled bundled boards. Bundled boards are
discovered from `assets/boards/`, are not added to the trust file, and are presented in the
Built-in editor list; disabling one removes its editor and other manifest registrations live.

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
board-to-board ties follow registry order. The bundled Excalidraw board declares priority `50`,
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

**The declarative gate — `editorSources`.** `BoardEditorSource` refuses to offer a non-local source to a *simple* board unless its manifest says `editorSources: "any"`; a content-host board is always eligible (Persephone owns its content either way). The gate is **default-closed**, and deliberately so: a board that reads its file with `persephone.readFile(path)` — the common shape — would break on a source that has no readable path, and the failure would be invisible to an author who only ever tests local files. Opting in is one manifest field, and the decision is made *before* any board code runs, which is why it has to be declarative rather than something a board could opt into by calling an API.

For HTTP(S) URLs, the scheme resolver treats an extension claimed by an eligible board as content intent, so normal editor resolution can open it in that board. Explicit browser routing still takes precedence.

**The mechanism — materialization.** `BoardEditorModel.getFilePath()` always resolves to a readable **local** path. A plain local file returns its own path untouched, with no I/O. Anything else is read through the page's content pipe and written to a cache file named after the source (so the board's file-name label stays meaningful), memoized per source path (`BoardContentFile`; Save As or a rename drops the copy) — the cache file outlives the iframe, so a board reload or `pages[i].editor.reload()` re-resolves for free. It is read-only: the cache is never written back through the pipe.

So a board has **no source-specific code at all** — one `getFilePath()` → `readFile()` path serves every source. What does change is the contract's edges, and a board must handle both: the call can be **slow** (for a URL it completes only after the whole download, since a content pipe read is all-or-nothing), and it can now **reject** (missing archive entry, HTTP failure) where before it could only return a path or `undefined`. A board that starts its heavy UI work in parallel with the call, and reports a rejection instead of leaving a blank frame, behaves correctly for every source.

### Content-Host Boards

A custom-editor board can go one step further and let Persephone own the file the way it does for every built-in editor. The `board-manifest.json` field `editorKind` selects the variant:

- **`"simple"`** (default, or absent) — the direct-`filePath` case above: the board gets a path and reads/writes it itself.
- **`"content-host"`** — Persephone builds the board **with a `TextFileModel`** (the same host that backs Monaco/Grid). Persephone keeps the file, the content pipe, encoding detection, encryption, drafts, save checks, and dirty tracking; the board works with the content through the injected `persephone.host.*` bridge instead of a raw path. `editorKind` is honored only for a trusted board and is carried through `getBoardEditorAssociation` → `CustomEditorMatch` so construction can pick the model without re-reading the manifest.

**The model — `BoardContentEditorModel`** (`editors/board/BoardContentEditorModel.ts`) subclasses `BoardEditorModel`, inheriting the iframe / trust / toolbar / automation / icon machinery unchanged and adding only the host composition (template: `MonacoEditor`). It composes a private `_host: TextFileModel` and registers `CONTENT_HOST_TRAIT`, so it **switches with the built-in editors by transferring the same host** — no reload, no data loss — exactly like Monaco↔Grid:

- `get contentHost()` → the composed host (base board returns `null`).
- `switchFrom(oldEditor)` extracts the old editor's host via `CONTENT_HOST_TRAIT`, preserves `oldEditor.id` (cache-file continuity), and `adoptHost()`s it.
- `restore()` runs the board validation (`super.restore()`), then ensures a host — an already-adopted one, one rebuilt from the persisted descriptor, or a fresh `newTextFileModel(filePath)`; a restore failure sets `contentHostError` (drives an empty state in the view).
- `getRestoreData()` adds `host: this._host?.getDescriptor()` while still pinning `editorId: "board-view"`; **`d.host` present on a `board-view` descriptor is the content-host-vs-plain discriminator** at restore.
- `saveState()` / `confirmRelease()` delegate to the host, and `skipSave = false` — so the tab's unsaved dot, the "save changes?" release prompt, and the tab-menu Save all work through the host, like every text editor.
- `findCompatibleEditors()` returns **all** built-in editors accepting the composed host — via `editorRegistry.findEditorsAccepting(host)`, the *same* call the built-in editors make — plus this board. So a content-host board offers the **identical** switch set to the built-in editors that accept the same file (e.g. `Text Editor` alongside the board itself), letting the user reach Monaco as well as the natural viewer. It applies **no** `isPlainLocalPath` gate — content-host boards edit `https://` / archive / encrypted files too. `findEditorsAccepting` reads the host's `filePath ?? title`, so an **untitled page** stays resolvable and the user can switch back after renaming a fresh page to a matching name (e.g. `untitled` → `diagram.drawio`); before the host is adopted it falls back to the single natural built-in id.
- `get editorId()` always reports the virtual `board-editor:<root>` whenever a board root is set — a content-host board is *always* a custom file editor, so (unlike the base `BoardEditorModel`, which reports it only once a `filePath` exists) it keeps that id even on an untitled page. This is what lets `switchMainEditor` recognize the board boundary (via `parseBoardEditorId`) when switching back to a built-in editor, and lets the switch widget highlight the active option. Persistence is unaffected — `getRestoreData()` still pins `"board-view"`.
- **No busy retention** (`keepAliveOnNavigation()` / `survivesNavigation()` → `false`; `setBusy()` is a no-op + `console.warn`). The host transfers out on switch, so a surviving host-less board would be a broken zombie, and duplicating the host would give two unsynchronized writers of the same file.
- **Footer + Script panel parity.** `BoardEditorView` renders the shared `EditorStatusBarView` (`editors/base/`) below every board iframe: pipe status always; a provider badge only when the pipe has a real content source (virtual placeholder pipes for board, Git Tree, and similar pages have none); the `script` toggle, encoding label and `ScriptPanel` **whenever `model.contentHost` is set** — so a content-host board gets the same footer and script-run affordance the built-in text editors get from `TextChromeView`. Plain boards (no host) get the footer without the text-host parts (`board-status-bar`). A board can also contribute its own **footer status text** (e.g. a Todo board's item count) via `persephone.setStatusText(text)` — it lands in the footer's `footerContributions` slot (between the script toggle and the provider/encoding), the same slot the built-in Grid editor fills. It rides the board→host-renderer `postMessage` channel as `statusText.set`, is routed only from the **main** frame (a secondary frame can't hijack the main footer), and stored as transient `BoardEditorState.statusText` (stripped from persistence, cleared on restore, re-set by the board on load). An isolated `FooterStatus` subscriber renders it so a frequently-changing count re-renders only the label, never the board iframe. `""` clears it; it works on plain boards too.

**Construction & switch & persistence** use `createBoardEditor()` in `editors/board/index.ts` to resolve the board association and editor kind once for plain, file, folder, and restore specs. `BoardEditorModel` retains that kind for its lifetime; stream-host pages use `BoardStreamEditorModel`. The factory restores the legacy `draw-view` descriptor as a board and selects it after construction. Content-host switches transfer the host in both directions without release confirmation; `PagesPersistenceModel` uses the factory for restore before its generic host branch. `BoardEditorSource` applies the non-local eligibility rule to both resolution and switch candidates: content-host boards remain available for pipe-backed files, while simple boards require `editorSources: "any"` (see [Non-Local Sources](#non-local-sources)). A content-host board can also remain a candidate for an untitled page renamed to a matching file name; simple boards still require a real local file.

**The content bridge — `persephone.host.*`.** The host is a renderer-side object, so its bridge rides the board↔host-renderer channel (`postMessage`), not the main `MessagePort`. `ContentHostBridge` attaches its frame to the model's `BoardContentFrames`, which pushes the content and language into each frame after load and on changes and takes the frame's writes ([board bridge](board-bridge.md#bridge-windowpersephone)); the board posts `setContent` and `save` requests back. The shim exposes `persephone.host.getContent()`, `setContent()`, `onContentChange(cb)`, `getLanguage()`, and `save()`. **These are safe to call in any order** — a board reached via the editor-switch runs its `load()` before the handshake lands, so `getContent()` / `getLanguage()` **await the handshake internally** and only *then* resolve (content-host board) or reject (plain board); no ready-gate is needed and the editor-switch empty-render trap is gone. `onContentChange()` always registers the callback — on a plain board no content push ever arrives, so it simply never fires. `setContent()` updates the shim's own local replica before posting, so a `getContent()` immediately after returns the just-written value (read-your-own-write); a frame's own write does not re-fire *its own* `onContentChange` unless the host combined it with another change (the other frames do receive it). **Automatic Ctrl+S:** the shim registers a `window`-level keydown handler (before any author script) that requests a save unless a board handler already called `preventDefault()` — so saving works with zero board code. The DrawIO viewer board (read-only; edits happen in Monaco after a host transfer) is the reference implementation.

**Text that still waits in the frame.** A board that debounces `setContent()` registers `persephone.host.onFlush(callback)`; the callback returns the text, or `undefined` when nothing waits. Only a text that the board writes at once inside the callback counts as part of the answer. The shim writes a returned text that differs from the document as a `content.set` marked `flushed`, then answers the host's `content.flush` request with no text. `content.set` and the answer arrive in order, and a late `content.set` still applies while the frame is current. Every frame of the board may register (`content.flushHandler`). Only a frame with a registered callback is asked, so editors without a frame and other boards add no wait.

`TextFileModel.remoteEdits` (`content-host/remote-edits.ts`) is the asynchronous step before the synchronous `flushPendingEdits()`. `ContentHostSlot` registers the board editor's source, and `BoardEditsFlush` asks each frame that registered; a frame is also asked before another frame's change is sent to it. `pull()` returns no promise when nobody has to be asked; keep the `if (pull) { await pull; ... }` form, so that other editors keep their timing, and check after the wait that the step's input is still current. It is awaited before save and Save As, reload and a source change, encryption changes, the release prompt and the decision whether to show it (close, navigation, board reload or removal), an editor switch, a page move or duplicate, saving window state, a board-window quit and a grant change that rebuilds the frame (not a revocation). One request waits at most 2 seconds. A timeout or a callback error goes to the board log and does not fail the operation; after a timeout the frame is not asked again until the late answer arrives.

The separate `persephone.statusBar` catalog places start items after the optional script toggle and before the spacer; `align: "end"` items follow the unchanged legacy `footer-contributions` status text and precede pipe status. Its visible start slot takes flexible width and truncates plain text; `variant: "chip"` text items (bridge 1.42.0) render as non-stretching bordered pills, while hidden items create no DOM or automation declaration. Items and declarations belong to the live trusted main-frame generation and clear on reload, replacement, error, teardown, and restore. Boards using the API require bridge version `1.27.0`.

### Board Secondary Views & Shared State

A board is not limited to its main iframe — it can contribute one or more **secondary views**, each a second `board://` iframe rendered in its own sidebar panel and wired to the same board model as the main view. This is what lets a board pair a main view with a coordinated sidebar panel (a task list + its Lists/Tags panel, for example). Available to **every** board — plain, custom-editor, and content-host alike — because it lives on the base `BoardEditorModel`.

**Declaration.** A board declares its views in `board-manifest.json`:

```jsonc
"secondaryViews": [
  { "id": "lists", "html": "lists.html", "title": "Lists" },
  { "id": "detail", "title": "Detail" }   // html omitted → served from index.html
]
```

Each decl is `{ id, html?, title? }`. `html` defaults to the main entry (`index.html`), so a board can point every view at one file and branch on its role. View ids containing `::` (the composite-panel-key separator) are rejected/normalized at the manifest-read and `setSecondaryViews` boundaries. The manifest reader is **independent of `fileMasks` / `getBoardEditorAssociation`** — secondary views are general board functionality, not part of the custom-editor axis.

**The panel family.** Each declared view maps to a stable panel id `board-secondary:<viewId>` (helpers in `editors/board/board-secondary.ts`). The base model seeds `state.secondaryViewDefs` from the manifest (persisted set wins on restore) and derives `state.secondaryView = defs.map(d => "board-secondary:" + d.id)` — the bare panel-id list the shell reads (see [secondary-views.md](secondary-views.md)). The `secondary-view-registry` resolves the whole `board-secondary:*` family to **one generic provider**, `BoardSecondaryView` (`editors/board/BoardSecondaryView.ts`), via prefix-aware `has()`/`get()` at the native secondary-view host. `SecondaryViewProps` carries the `panelId` and DOM `iconElement`, so the one provider reads *which* view it is → strips the prefix → looks up the `secondaryViewDefs` entry → renders a native `SideBarPanelHeaderView` with a `BoardWebview` frame. Every panel gets the **same `BoardEditorModel` instance**, preserving the single-model pattern.

**Multi-frame safety — the `isMain` role.** `BoardWebview` creates a `BoardFrameSession` with the frame's entry (default `index.html`) and **`isMain` role**. All frames of a board share one model, so only the main session updates the model's current iframe, appends the `----- board loaded -----` separator to `ui.log`, and takes focus; a secondary session cannot clobber the shared automation target. Each frame still mints its **own** `MessagePort` (own `boardId`), so `execute`/`readFile`/etc. work in every frame; they share the one model, hence the one shared state and (content-host) the one content host. **Job reaping is per-sink:** a secondary frame's port disposal (`disposeBoardPort(boardId)`) reaps only its own sink; the whole owner (`model.id`) is reaped only from `BoardEditorModel.dispose()` (page close) — so closing a secondary panel never tree-kills the main frame's spawned processes.

**The shared-state bridge — `persephone.state.*`.** Mirrors the `persephone.host.*` precedent: it rides the board↔host-renderer `postMessage` channel, not the main `MessagePort`, and is injected into **all** board frames. The board API is `state.init(defaults, { restorableKeys })`, `get()`, `set()`, `merge()`, and `onChange(cb)`. State is **authoritative on the Persephone side** (`BoardEditorState.sharedState` on the base model). Writes **round-trip through the host**: `SharedStateBridge` applies a frame's `set`/`merge`/`init` to the shared model, and the composition pushes the resulting sync to every live frame, including the originator, stamped with a monotonic model sequence; the shim keeps a pure replica and applies a push only when its sequence exceeds the last applied, so seed-on-load vs. writes are order-independent. The writing frame observes its own change one sub-millisecond round-trip later — `onChange` is the source of truth. **Persistence is opt-in per key:** `getRestoreData()` persists only selected restorable keys (nothing if a board never calls `init`), so a board can hold large/transient state without bloating the open-pages file. `secondaryViewDefs` (small) persists in full.

**Role & runtime control.** Each frame's role reaches the board as `persephone.view` — `"main"` for the main frame, or the view's `id` for a secondary frame — delivered synchronously at boot via a `view=<role>` URL query param on the iframe `src` (alongside the `?v=<boardId>` nonce), read from `location.search` before any author script runs. So one HTML file can encapsulate every view and branch on `persephone.view`. Any frame can replace the board's whole set of secondary views at runtime with `persephone.setSecondaryViews([...])` (`[]` removes them all); the sidebar reacts live via the existing slice subscription.

**Navigation (Pattern A).** A board that contributes panels is **not** kept alive as a sidebar contributor when its main view navigates away — the base `EditorModel.beforeNavigateAway` already clears the derived `state.secondaryView`, so the panels are removed and the board is disposed normally. `secondaryViewDefs` is retained (not wiped) so a re-promoted **busy** board re-derives its panels via `onNavigationReuse()`. Keeping a board alive on the page via its secondary views is a future concern, orthogonal to the existing busy-process retention for plain boards.

**Automating secondary views (frames-as-tabs).** `call` object-model automation maps each board frame — main + each declared secondary view — onto the `ITabbedTarget` **tab** abstraction, so `pages[i].editor.tabs` enumerates them and `switchTab(tabId)` switches to one. The session registers each frame under its own CDP key `${model.id}/${tab}`; the main-only board-loaded separator and autofocus stay on the main session. `BoardFrameRegistry` owns the per-tab frame map and active tab id, and `BoardTargetModel` is its only active-tab writer. Its `switchTab` **opens + activates the sidebar panel** so the target frame mounts before automation drives it. Frames are resolved by their unique `?v=<nonce>`, disambiguating multiple tabs of the same board and the lingering pre-reload frame after a remount.

**Debugging observability.** The shim mirrors `console.error`/`console.warn` from every board frame to the board's `ui.log` via a `board:log` host-frame message (alongside its existing uncaught-error / unhandled-rejection / CSP detectors) — `console.log`/`info` are deliberately not mirrored. Every source writes through the main-process `src/main/board/board-log.ts`, which serializes writes and bounds the log at 256 KiB, trimming toward the last ~128 KiB on overflow. Main-frame loads append a `----- board loaded -----` separator, preserving prior history while the board remains open. Bundled-board logs resolve under `<userData>/board-logs/<id>/ui.log`; the toolbar asks main for the path before opening it. The `pages[i].editor.reload()` MCP tool is deterministic: it registers a `BoardEditorModel.waitForFrameLoad()` waiter **before** issuing the reload, awaits the remounted main frame's load + CDP re-registration, and returns `frameReady` — so a snapshot right after refresh can no longer hit the stale pre-reload frame (a `frameReady: false` timeout still reports `refreshed: true`, signalling the agent to check `ui.log` rather than snapshot garbage). Other frame automation methods wait for the selected frame to load, and main retries an in-flight CDP command when reload replaces its frame registration.

## Editor Folder Structure

Every editor follows this pattern:

```
/editors/[name]/
├── index.ts               # EditorModule export — factory + matchers
├── [Name]Editor.ts        # EditorModel subclass (state, lifecycle, business logic)
├── [Name]BodyView.ts      # Native body, or [Name]View.ts for a standalone main view
├── components/            # Editor-specific components (optional)
└── utils/                 # Editor-specific utilities (optional)
```

## Editor Switching

`EditorCatalog` composes the built-in registry with registered `EditorSource`s. The built-in
source adapts registry resolution and candidates; `BoardEditorSource` keeps trust and manifest
matching in the board module. The catalog selects a resolution by strict priority comparison
(built-in wins an exact tie) and composes switch candidates in source-registration order, removes
duplicate IDs, includes the current editor if needed, and moves the install action to the end.
The board source is registered by the renderer startup table before page restore.

Text-bearing editors (those with `contentHost` + `CONTENT_HOST_TRAIT`) support switching views (e.g., JSON text -> Grid view):

```typescript
// Get candidates for the active editor and its page context
const candidates = editorCatalog.switchCandidates(editor);
if (candidates.length > 1) {
    // Render switch buttons in the toolbar
}
```

`PageModel.switchMainEditor(newEditorId)` resolves the catalog candidate, then dispatches to the
first matching registered `EditorSwitchStrategy`. Base strategies handle folder factories,
content-host transfer, and rebuild-over-file; Board Info, Category, and Board modules register
their own strategies. Strategy ordering preserves special-case precedence, including Board Info
before generic file rebuilds. Host transfer still uses `switchFrom(oldEditor)` (see
[Owner-Orchestrated Switching](#owner-orchestrated-switching)).

For a text-host page, the built-in source starts with `model.findCompatibleEditors()`, which calls
`editorRegistry.findEditorsAccepting(host)`. The registry supplies the live host language and its
file path, falling back to the title when there is no path. The `host-switch` query ranks the
`host`, `file`, `language`, and `content` axes using the first matching axis tier, then sorts
descending; ties keep registration order. This lets language-only editors appear on extensionless
or untitled pages while filename-gated editors retain their safeguards. Monaco's host tier is 50,
Git Diff's host tier is 25 only when `gitRepo` is set, specialized file tiers are 20, language
switch tiers are 10, and detected content is 60. Thus a content-detected Log View precedes Monaco.

Because the toolbar observes `host.state`, including language and git detection, its candidates
are recomputed when that state changes. This is how every text editor inherits the File Diff
switch without per-editor UI code (see [state-management.md](state-management.md#host-centric-git-detection)).

### Content-Based Editor Detection

The Link editor embeds a `"type"` property in its JSON content:
- `"type": "link-editor"` → link-view

This allows the correct switch button to appear even when the file name does not match its
expected pattern. Detection uses fast regex checks (no JSON parse) through the matcher `content`
rule. The Link editor detects its JSON marker; Log View detects its JSONL marker. In host-switch
ranking, the named `CONTENT_DETECTED` tier (60) outranks Monaco's `MONACO_HOST` tier (50). The
bundled REST Client board independently recognizes its collection marker through manifest
`contentMasks`; board content matching remains outside file-open resolution.

### Link editor serialization

`LinkEditor` serializes structured changes to its text host after a short debounce. Its `modified`
state also compares current data with the last serialized snapshot, so a change still inside that
debounce is treated as unsaved. It flushes serialization before the release prompt and before the
host is extracted during an editor switch, ensuring the prompt and the next editor see the latest
collection.

## Bundled board exception

Boards shipped under `assets/boards/<id>/` are app-owned registrations. They render without a
trust-file entry or trust dialog, participate in the same custom-editor and capability registries,
and appear as Built-in creatable items with a Disable action. External boards still require the
per-board trust flow described above.

## EditorRegistry API

```typescript
editorRegistry.register(module)                    // Register an EditorModule
editorRegistry.getById(id)                         // Exact editor definition lookup
editorRegistry.resolveDefinition(id)               // Exact lookup, then board-editor:<root> → board-view
editorRegistry.getAll()                            // Get all registered modules
editorRegistry.resolve(fileName)                   // Best definition for a file name (file axis)
editorRegistry.rank(input)                         // Apply the declared QUERY_RULES ranking
editorRegistry.resolveId(fileName)                 // Resolve just the editor ID
editorRegistry.findEditorsAccepting(host)          // All ids accepting a live content host (sees language)
editorRegistry.validateForLanguage(editor, lang)   // Validate editor/language combo
editorRegistry.getSwitchOptions(lang, filePath)    // Get UI switch options ([] when fewer than 2 apply)
editorRegistry.getPreviewEditor(lang, filePath)    // Get auto-preview editor for the file
editorRegistry.createEditor(id)                    // Create an EditorModel instance
```

`getById()` remains exact for callers that need a registered definition. `resolveDefinition()` is
the family-aware lookup used where a dynamic `board-editor:<root>` ID needs the built-in board
definition (facade name/help and editor rendering); it does not alter file or folder resolution.
The registry owns extension/language/content matching internally (no external `registry.ts` to
delegate to).

## Adding a New Editor

See [Editor Creation Guide](../standards/editor-guide.md) for the full recipe with code samples.

