# Editor registration and construction

How an editor is registered, constructed, scripted and grouped into categories, and where a new one starts. Which editor opens what is in [switching](switching.md).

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
    restoreFromDescriptor?(descriptor: EditorDescriptor, context: EditorRestoreContext): Promise<EditorModel | null>;
        // restores one persisted descriptor that this module owns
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
one row per editor (`{ id, nameKey, guidePath?, hasContentHost?, load, … }`), with
`match` derived from `EDITOR_MATCHERS[id]`. Matcher-free standalone editors make no matching
claims. Each row's `load` keeps a literal `import("./…")` so Vite code splitting is preserved,
and row order breaks equal-tier matches.
`sessionOnly?(descriptor)` marks a descriptor that must never be written to the window-state
file nor restored from one (the browser row answers true for incognito and Tor pages);
`PagesPersistenceModel` asks `editorRegistry.isSessionOnly()` on every save and restore and drops
the whole page.
`capabilities?` on the definition declares built-in handoffs owned by the editor; the loop fills it
from `PLATFORM_CAPABILITIES` (`src/shared/platform-capabilities.ts`). The renderer capability service
seeds `app.capabilities` from these declarations at startup, keeping page/editor construction in
the editor registry while exposing a stable handoff surface to scripts and other callers.

## Editor Construction Paths

All construction is registry-driven; there are three paths:

- **Open a file (text-bearing).** The open flow builds a `TextFileModel` host,
  and `editors/editor-factory.ts` constructs the editor named by `host.state.editor` via
  `editorRegistry.createEditorSync` and calls `adoptHost(host)`; `restore()` follows. The file-open path leaves the load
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
  (restore) — see [Owner-Orchestrated Switching](switching.md#owner-orchestrated-switching). During restore, an editor module may own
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
| `page.editor` | `BoardEditorFacade` | `BoardEditorModel` |
| `page.editor` | `BoardInfoEditorFacade` | `BoardInfoEditorModel` |
| `page.editor` | `ToolsetEditorFacade` | `ToolsetEditorModel` |
| `page.editor` | `ToolsHubEditorFacade` | `ToolsHubEditor` |
| `page.editor` | `MnemeConfigEditorFacade` | `MnemeConfigEditorModel` |
| `page.editor` | `MnemeRootEditorFacade` | `MnemeRootEditorModel` |
| `page.editor` | `GenericEditorFacade` | Any registered editor without an operation facade |

Facades live in `/src/renderer/scripting/api-wrapper/`. Interfaces in `/src/renderer/api/types/*.d.ts`.

The structured-data and navigation facades expose copied model snapshots and model-owned actions;
they do not inspect mounted views or hand out live state arrays. Every facade
that extends `ElementEditorFacade` (all but the Link facade and `GenericEditorFacade`) also publishes
curated `elements` and `highlight(name, message?)` descriptors for the surface's addressable controls.
The Log View facade is also available as the `pages.logView` collection node, which points at the
fixed `mcp-ui-log` page and supports non-blocking output plus dialog read-back.

`page.editor` is a read-only discriminated facade union. Use `page.editorSwitches.switchTo(id)` to
change editors; the operation uses the same merged option projection as the toolbar and verifies
that the awaited switch completed. The switch projection is shared by
`PageToolbarView` and `PageEditorSwitchesNode` through
`editorCatalog.switchOptions()` (`/src/renderer/editors/base/editor-catalog.ts`);
`editor-switch-options.ts` builds the open-with list.

## Editor categories

The new-page editor menu and the Tools & Editors surfaces use the ordered `editor-categories` setting.
`EditorCategoriesModel` (`api/editor-categories.ts`) owns its `{ id, name, items }` records, exclusive
membership and board-pin pruning. Top is fixed first; Other is derived from eligible unassigned editors. A board ref
is `board:<root>`; every trusted board is eligible, also a file-associated one, and a disabled bundled board is
not. In `editors/tools-hub/`, `EditorsTreeView` merges the built-in catalog with the renderer `BoardRegistry`,
and `EditorCategoriesView` shares its column-flow list with the anchored new-tab popover. The old
`pinned-editors` array is moved into Top at settings load and removed.

A list of all boards does not wait for their files: it starts with folder names and the default glyph. The names and icons
are read through `boardReadQueue`, a few milliseconds per frame, because `app.fs` reads synchronously. `boardIdentity.onChanged`
then notifies at most once per frame with the roots that changed, and `EditorCategoryColumnListView` changes only the
names and icons of its rows while the rows themselves stay the same.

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

## EditorRegistry API

```typescript
editorRegistry.register(definition)                // Register an EditorDefinition
editorRegistry.getById(id)                         // Exact editor definition lookup
editorRegistry.resolveDefinition(id)               // Exact lookup, then board-editor:<root> → board-view
editorRegistry.getAll()                            // Get all registered definitions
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
The registry owns extension/language/content matching internally.

## Adding a New Editor

See [Editor Creation Guide](../../standards/editor-guide.md) for the full recipe with code samples.
