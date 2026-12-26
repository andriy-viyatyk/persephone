# Agent Tree Nodes

The special nodes of the `call` tree: menu bar, settings, clipboard history, `ui.guide`, argument checks, `elements`, `guides`, dialogs and menus, `boards` and `tools`.
Path resolution is in [agent-call.md](agent-call.md).

## Menu bar, settings and clipboard

The Menu Bar is a nested model at `app.window.menuBar`. It owns live folder discovery and
selection: `folders` contains the four built-in folders and configured user folders, and
`open(folderId?)` accepts a folder ID and rejects unknown IDs. The older `openMenuBar(panelId?)`
remains a lenient compatibility operation; it does not replace the strict model surface.

The Settings descriptor adds a computed grouped `sections` catalog with explicit group metadata
and generated setting-row elements, plus key-named `elements` and `highlight(key)`. Highlighting
opens or activates the Settings page, waits for its named box-bearing section wrapper, and then
delegates to the shared overlay; the section roots themselves retain `display: contents`. The
inner Settings panel stack owns scrolling: Content-tree clicks scroll to the first section in a
group or to the selected section, and the scroll-spy selects the topmost visible section (the last one when scrolled to the bottom) without
scrolling the Content pane. The Clipboard section owns
`clipboard.enabled` and `clipboard.max-items`; the Microphone Audio section exposes the
`microphone.clean`, `microphone.attenuation-db`, and `microphone.notches` setting rows to
`elements` and `highlight(key)`. Consumer-requested loopback also runs DTLN noise cleaning when
`microphone.clean` is off; there is no separate loopback setting. The clipboard root is exposed to
AiVision only while history is enabled, on a platform that has clipboard history (Windows). Three real settings have no Settings-page row (`tab-recent-languages`,
`search-max-file-size`, and `editor-categories`) and remain available through `get`/`set`. The
`editor-categories` value is an ordered `{ id, name, items }[]`; Top is fixed first and Other is
derived from eligible unassigned refs. The old `pinned-editors` array migrates into Top when
`editor-categories` is not stored yet, and is removed; MCP Object Model `settings.get`/`settings.set` observes the same setting.
The AiVision descriptor's `set` seam refuses only the self-severing
`mcp.enabled` and `mcp.port` changes; direct `app.settings.set` is unchanged. Computed catalog
lookups use own-property checks so prototype names are not treated as setting keys.

The ClipboardHistory AiVision node is read-only for stored payload access and exists only while
`clipboard.enabled` is true. `clipboard.read(id, flavor?)` returns text and HTML as strings, file
items as `string[]` of absolute paths, and images as PNG image records. File lists are read from
one path per line in the current `.files.txt` payload; the reader also accepts the earlier
`.json` watcher payload. The node reads stored files through `app.fs`, never the live OS clipboard;
`remove` and `clear` remain explicit destructive operations.

## `ui.guide`

The `ui.guide` node is implemented by
`/src/renderer/scripting/ai-vision/namespaces/ui-guide.ts` and provided by the UI namespace in
`/src/renderer/scripting/ai-vision/namespaces/ui.ts`; it draws a curated control highlight and
waits for the user's button choice. Its target can be a curated shell name, a CSS selector, or a
bare `data-name`, so controls owned by a page or settings node can be guided after reading that
node's live `elements` declarations.

## Arguments, elements, guides and dialogs

Positional arguments for shared call-surface operations are checked by the package's
process-neutral `argument-validation` module. It reports the rejected value and runtime type, validates required
and optional parameters, numeric bounds, and live choices, and supplies a copy-paste usage example.
Array choice rules validate both the array itself and each element before a mutation is delegated.
Domain-specific validators remain at boundaries where they carry richer local invariants; they are
not replaced merely to make all validation implementations share a module.

Descriptors may provide computed members through `provide(name)` when the advertised value is not
a property on the target object. They may also declare curated screen controls separately from
the live value: `elements` is indexed by help search, while the shared element helper supplies
live `visible` state and the `highlight(name, message?)` action. An element declaration may also
carry an optional free-text `where` phrase. The phrase is included in the resolved `elements`
value and in matching `helpSearch` hits, so an agent can discover both the purpose and the screen
region from either path. `provide` is descriptor-owned:
the resolver asks it for the named member before reading `target[name]`, so a descriptor can expose
these computed controls without threading renderer runtime state through every `resolveCall`
caller. A script does not go through `provide`: a member that scripts have is a real getter or
method, and `provide` keeps only agent-only values (checked by `describe-tables-check.mjs`). Visibility is measured from the renderer DOM; declarations do not attempt to infer an
exhaustive element inventory. `highlight` delegates to the existing overlay and resolves once the
overlay is drawn; the user dismisses it afterward.

The `guides` root is backed by the shared guide index in `/src/shared/guides/`. The value of the root
and of a folder is names only (`folders`, `pages` and a `read` line); titles and summaries are in the
hint, which lists the live children. `guides.tree(folder?)` returns every page below as
path → title, small enough to fit the default result length; it is a member of the root only, so a
folder cannot hide a page named `tree`. A page read through
`guides.<path>` returns Markdown with valid front matter removed; `guides.<path>.layout` returns
the body of its `## Layout` section or an explicit no-schema message. `guides.search()` searches
titles, summaries, headings, table rows, and body text independently of descriptor help search.
It splits identifiers such as `helpSearch` into searchable words, matches word prefixes, ignores
common query filler when substantive words are present, and ranks hits that cover more query words
first. Equal-coverage hits prefer titles/summaries/headings/table rows/body by match type, then
built-in guides over installed-board guides. Guide front matter accepts `title`,
`audience`, `summary`, optional `screen`, and either one `editorId` or a list of editor IDs. The
editor mapping is used by the active-page guide entry points, while `screen` remains page metadata.
The `board` editorId token lets an installed-board guide claim its own board for F1; it is excluded
from duplicate-editorId diagnostics because the token intentionally appears in multiple boards.
Trusted installed boards that declare a safe `guides` folder are mounted under
`guides.installed-boards.<board-id>` (the id comes from the board's folder name); each mount is contained within that board's folder and is
resolved dynamically so trust, installation, and removal are reflected without an app restart.

The renderer root includes live transient-surface nodes: `dialogs` adapts the registered dialog
view entries by `viewId`, exposing safe fields plus `click(button)` and `cancel()`, while
`menus[0]` adapts the currently open application popup and its nested items with `click(idOrLabel)`
and `close()`. The password dialog adapter deliberately exposes no value. The renderer `call`
entry collects these surfaces before returning and races a newly opened blocking dialog, returning
an `ICallResult` with `pending: true`, `attention` and `runId` (read with `script.result`) while the underlying action remains in
progress; a subsequent call answers the live `dialogs[i]` node. Main merges tracked native-dialog
attention into forwarded renderer results and turns only the typed renderer-RPC timeout error
into a pending result while a native dialog is still active. Native dialogs are never driven by
AiVision: asynchronous file/folder/message-box calls are reported per window, while synchronous
native calls block main's event loop and cannot be reported in real time. `app.call()` and the
Board `persephone.call()` bridge keep their plain-value contracts and do not carry this MCP result
envelope.

## `boards` and `tools`

The renderer root includes `boards` for local board inventory/lifecycle and published-catalog
operations, plus a root-only `tools` namespace for registered Agent Tool search, execution, toolset
inspection, refresh, user-mediated scaffolding, unregistration, and `tools.catalog`. The toolset
catalog searches and refreshes enabled Git sources on demand and exposes confirmation-gated install,
update, uninstall, review, publish, and release operations. `unregisterToolset(root)` accepts
only a root currently listed by `tools.toolsets`, removes its persisted trust, awaits the registry
rebuild, and leaves the folder on disk. Tool results expose environment-variable names, never
values; absent optional fields are omitted during shaping rather than emitted as `undefined`.
