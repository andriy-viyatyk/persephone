# Secondary Editor System

How sidebar panels work in Persephone. Covers registration, lifecycle hooks, navigation survival, rendering, persistence, and how to add new secondary views.

**Source code:** [`PageModel.ts`](../../src/renderer/api/pages/PageModel.ts), [`SecondaryViewsModel.ts`](../../src/renderer/api/pages/SecondaryViewsModel.ts), [`panel-key.ts`](../../src/renderer/api/pages/panel-key.ts), [`EditorModel.ts`](../../src/renderer/editors/base/EditorModel.ts), [`SecondaryViewsView.ts`](../../src/renderer/editors/base/secondary-views/SecondaryViewsView.ts), and the native secondary-view registry.

---

## Which sidebar

| | Page sidebar | Menu Bar |
|---|---|---|
| Belongs to | one page | the window |
| Shows | panels of the page's editors (`secondaryView`) | built-in and user folders |
| Registered in | `secondaryViewRegistry` rows in `editors/register-editors.ts` | `BuiltinFolderId` and `MENU_BAR_BUILTIN_FOLDERS` in `api/window/menu-bar.ts`; a row in `BUILTIN_FOLDER_UI` in `ui/sidebar/menu-bar-folder-ui.ts` |
| Views | `editors/base/secondary-views/` and each editor's folder | `ui/sidebar/` |
| To add one | [section 11](#11-adding-a-new-secondary-editor) | the three places above |

## Overview

PageModel owns attached editors in `editors[]`; its `panelEditors` projection selects those contributing sidebar panels. In the legacy diagrams below, `secondaryViews[]` denotes this projection rather than a stored array. Secondary views can be separate models (like ExplorerEditor) or the mainEditor itself (like ArchiveEditorModel when browsing an archive).

```
PageModel (one per tab)
  ├── mainEditor: EditorModel              // primary content area
  ├── secondaryViews: EditorModel[]      // sidebar panels
  │   ├── ExplorerEditor              // Pattern A: separate model
  │   └── ArchiveEditorModel ←── same as mainEditor  // Pattern B: mainEditor as secondary
  ├── secondaryViewsModel                   // sidebar layout: open/close/width
  ├── activePanel: string                  // which panel is expanded
  └── expandPanel(panelId)                 // expand a specific panel
```

---

## 1. Core Mechanism — the `secondaryView` setter

The `secondaryView` getter/setter on EditorModel updates the editor state. PageModel derives `panelEditors` from attached editors that contribute panels. It is `string[] | undefined` — one model can register multiple sidebar panels:

```typescript
// Setting declares panels on an attached model
model.secondaryView = ["archive-tree"];       // one panel
model.secondaryView = ["explorer", "search"]; // multiple panels

// Clearing removes the model (without disposing it)
model.secondaryView = undefined;
```

**Internally**, the setter only updates state; PageModel observes attached editor state. `PageModel.attach(editor)` adds an editor to the page's typed `editors[]` membership. `PageModel.releaseEditor(editor, { dispose })` detaches it before optionally disposing it. The page-owned sidebar state model and composite-key helpers live under `api/pages/`; the native views and registry stay under `editors/base/secondary-views/`.

---

## 2. Two Registration Patterns

### Pattern A: Separate model (ExplorerEditor)

A dedicated EditorModel subclass that is ONLY a secondary view — never becomes mainEditor.

```
PageModel
  ├── mainEditor: EditorModel (with a contentHost when text-backed)
  └── secondaryViews: [ExplorerEditor]  // separate instance
```

- Created by `PageModel.createExplorer(rootPath)` or during restore
- Survives navigation — `beforeNavigateAway()` never clears (Explorer is always present)
- Disposed when user closes the panel or the page closes
- The **only** panel that passes `multiSelect` to `TreeProviderView` (the folder page it navigates
  to is multi-selectable too, but independently — see §12): Ctrl/Shift+click
  builds a set that copy/cut/delete/drag act on. The plural set lives in the tree view model and is
  persisted inside `treeState.selectedHrefs`; `selectionState.selectedHref` stays single — it is the
  one-way "the main editor navigated here" channel, and adopting it collapses the set to that row.
  Layer-3 context-menu items are singular, so `handleContextMenu` bails out when its `selection`
  argument holds more than one item

### Pattern B: mainEditor as secondary (ArchiveEditorModel)

The mainEditor registers itself in `secondaryViews[]` simultaneously. The same model instance is both `page.mainEditor` and in `page.secondaryViews[]`.

```
PageModel
  ├── mainEditor: ArchiveEditorModel ←─── same instance
  └── secondaryViews: [ExplorerEditor, ArchiveEditorModel ←─── same instance]
```

- ArchiveEditorModel sets `this.secondaryView = ["archive-tree"]` in `restore()` or `setPage()`
- When user navigates to a file inside the archive, ArchiveEditorModel becomes a secondary view:
  - `beforeNavigateAway(newEditor)` checks `newEditor.sourceLink?.sourceId === this.id`
  - If the new file was opened from this archive → keeps `secondaryView` → **survives as secondary**
  - `setMainEditor()` checks `survivesAsSecondary = secondaryViews.includes(oldEditor)` — if true, old editor is NOT disposed
- When user navigates to an unrelated file → `beforeNavigateAway()` clears `secondaryView` → removed from sidebar → disposed

**This pattern is designed into PageModel** — `setMainEditor()` explicitly handles it.

---

## 3. Lifecycle Hooks

EditorModel provides lifecycle hooks that PageModel calls at specific moments:

| Hook | Called by | When | Base behavior | Override for |
|------|-----------|------|---------------|-------------|
| `setPage(page)` | `attach()`, `setMainEditor()` | Model attached to / detached from a page | Stores reference | Registration (e.g., ArchiveEditorModel sets `secondaryView` here) |
| `beforeNavigateAway(newEditor)` | `setMainEditor()` | Old mainEditor is about to be replaced | Clears `secondaryView` (remove self) | Conditional survival (check `newEditor.sourceLink`) |
| `onMainEditorChanged(newMainEditor)` | `notifyMainEditorChanged()` | After mainEditor was replaced | No-op | Respond to new content: highlight file in tree, clear selection, or remove self |
| `onPanelExpanded(panelId)` | `setActivePanel()` | A panel belonging to this model was expanded | No-op | Deferred reveal (scroll to highlighted item); sync derived state from the active panel |

`onPanelExpanded` runs on the **model**, so it fires whenever the active panel changes —
regardless of whether the editor's main-view component is mounted. Prefer it over a
view-level subscription for any state that must stay in sync while the editor is demoted to a
sidebar (its main view unmounts then). For example, the Link editor maps the expanded panel
(Collections / Tags / Hostnames) to its current filter + breadcrumb here, so switching panels
keeps working after navigating away to one of its links.

---

## 4. Navigation Flow

When user navigates to a new file (`navigatePageTo()`):

```
1. page.setMainEditor(newEditor)
   ├── oldEditor.beforeNavigateAway(newEditor)
   │   ├── Base: this.secondaryView = undefined  → removed from sidebar
   │   └── Override (ArchiveEditorModel): keep if newEditor is from this archive
   │
   ├── survivesAsSecondary = secondaryViews.includes(oldEditor)
   │   ├── true  → oldEditor stays alive (no dispose, no setPage(null))
   │   └── false → oldEditor.setPage(null), deferred dispose
   │
   ├── this._mainEditor = newEditor
   ├── newEditor.setPage(this)
   │
   ├── notifyMainEditorChanged()
   │   ├── For each secondary view: m.onMainEditorChanged(newMainEditor)
   │   │   └── ArchiveEditorModel: checks sourceId, clears if unrelated → dispose
   │   │   └── ExplorerEditor: updates highlight, never clears
   │   └── Cleanup: remove & dispose models that cleared their secondaryView
   │
   └── Register new editor's secondary panel if newEditor.secondaryView is set
```

---

## 4b. Promote / Demote Flow

A secondary view can be toggled into the main editor role (and back) via `promoteToMain(model)`:

**Promote** (secondary → main):
```
1. page.promoteToMain(model)           // model is attached but is not mainEditor
   └── page.setMainEditor(model)       // standard navigation lifecycle
       ├── oldEditor.beforeNavigateAway(model)
       │   └── base: this.secondaryView = undefined → removed from sidebar → disposed
       ├── model becomes mainEditor and stays attached if it still contributes panels
       ├── notifyMainEditorChanged()
```

**Demote** (main → secondary-only):
```
1. page.promoteToMain(model)           // model IS mainEditor
   ├── this._mainEditorId = null       // clear without disposing the attached model
   ├── state.mainEditorId = null       // subscribers update the UI: content area becomes empty
   ├── notifyMainEditorChanged()       // secondaries notified with null
```

`promoteToMain` uses the same `setMainEditor` lifecycle for both directions. An editor that remains a panel contributor stays attached after promotion; demoting the current main clears its main role while leaving its membership to the editor's panel contribution.

---

## 5. Panel Management

**Active panel:** `PageModel.activePanel` tracks which panel is expanded. Only one panel is expanded at a time. Its value is a **composite panel key** `` `${editorId}::${panelId}` `` (see §5a) — e.g. `"a1b2…::archive-tree"`. Use `PageModel.activePanelId` to read the **bare** panel-type id (`"archive-tree"`) for "is panel X expanded" checks.

**Expand:** `page.expandPanel(panelId)` — accepts a **bare** panel-type id (resolved to the owning editor's composite key) or an already-composite key (passed through). Sets activePanel and calls `onPanelExpanded(panelId)` (bare) on the owning model. Used by models to auto-expand their panel (e.g., ArchiveEditorModel expands "archive-tree" when navigating to an archive entry).

**Close — two semantics:**
- **Hide the panel only** (default): the close handler clears `model.secondaryView = undefined`, removing its panel contribution (without disposing). The standard pattern for user-closeable panels.
- **Remove the whole Pattern B editor** (`page.releaseEditor(model, { dispose: true })`): detaches before disposing the model. Because `detach()` clears `mainEditorId` when the editor was also main, this leaves the page empty if the editor was main, and leaves a different main untouched otherwise. Used by `ArchiveSecondaryView` and by `GitTreeEditorModel.requestClose()` (the Git Tree "x"). The Git Tree "x" is intentionally **unconditional** (unlike Archive's, which hides its "x" while the editor is main), because the empty-page outcome is the intended behavior.

---

## 5a. Composite Panel Keys

**Source:** [`panel-key.ts`](../../src/renderer/api/pages/panel-key.ts)

A panel id (`"git-changes"`, `"archive-tree"`) names a panel **type** — the registry key. It is **not** unique within a page: two models can contribute the same type. The canonical case is two open git repositories, each contributing a `"git-changes"` panel. The sidebar must render **all** of them — uniqueness restriction does not belong in the render layer.

A *rendered* panel's identity is therefore the **composite** of its owning editor id and its panel-type id:

```
panelKey(editorId, panelId) → `${editorId}::${panelId}`
```

Editor ids are UUIDs and panel-type ids are kebab-case, so `"::"` is an unambiguous separator. `panel-key.ts` exposes `panelKey()`, `parsePanelKey()` (a bare id with no separator parses to `{ editorId: "", panelId }`), `panelIdOf()`, and `isCompositePanelKey()`. These page API helpers are imported from `api/pages/`; the native views and registry remain under `editors/base/secondary-views/`.

**Bare vs. composite — the split:**

| Surface | Form | Why |
|---------|------|-----|
| `model.secondaryView = [...]` (declaration) | **bare** (`"git-changes"`) | Models declare the panel *type*. They never mint instance ids — uniqueness is the sidebar's job. |
| Registry lookup (`secondaryViewRegistry.get`) | **bare** | One registered component serves every instance of a type. |
| `activePanel` storage + `CollapsiblePanel id` | **composite** | The accordion needs a unique identity per *rendered* panel to track which one is expanded. |
| `expandPanel(id)` | **either** | A bare id resolves to the owning editor's composite; a composite is passed through. |
| `onPanelExpanded(panelId)` + the `panelExpanded` event | **bare** | Editors/subscribers reason about panel *type*, not instances. `setSecondaryViewsState` extracts the bare id from the composite before notifying. |
| `activePanelId` getter | **bare** | Convenience for "is panel X expanded" checks (Explorer/Archive use `this.page?.activePanelId === "explorer"`). |

**Seed/legacy resolution:** the default `activePanel` seed (`"explorer"`) and any legacy persisted bare value are resolved to their composite at render time in `SecondaryViews` (a bare value is matched against the rendered panels' bare ids). When a detached owner or a restore descriptor names a panel that is no longer composed, PageModel selects the first currently composed panel's composite key; if none exists it leaves the active key empty. After any accordion click, `activePanel` is already composite.

**Same-type dedup is a model-level concern, not a render-level one.** Re-clicking the *same* repo's `.git` reuses the existing `GitTreeEditorModel` via `matchesNavigationTarget` (see [pages-architecture.md §9](pages-architecture.md)), so no duplicate model is created. Different repos correctly produce distinct models, and the sidebar renders a `"git-changes"` panel for each. `CollapsiblePanelStack` (UIKit) is untouched — it operates on whatever id string it is given, so feeding it composite keys needs no change.

---

## 6. Rendering in SecondaryViews

**Source:** [`SecondaryViewsView.ts`](../../src/renderer/editors/base/secondary-views/SecondaryViewsView.ts) and the native secondary-view registry.

The native rendering loop nests: outer loop over models (`flatMap`), inner loop over each model's `secondaryView[]` panel IDs. Every `(model, panelId)` pair is rendered — there is **no** panel-id-uniqueness restriction (the page may render multiple panels of the same type — one per repo). The `CollapsiblePanel` `id` is the **composite** key (§5a); the registry lookup and the `LazySecondaryViewView panelId` prop stay **bare**:

```typescript
this.props.views.flatMap((model) => {
    const panelIds = model.state.get().secondaryView ?? [];
    return panelIds
        .filter((panelId) => secondaryViewRegistry.has(panelId))
        .map((panelId) => ({ model, panelId, key: panelKey(model.id, panelId) }));
});
```

For providers that need the stack-owned header while constructing their content, use the
`childrenFactory(header, isOpen)` form of `CollapsiblePanelStack`. It supplies the actual header
before the child is created and is authoritative when `children` is also present. This keeps the
header and lazy child in one construction path; each secondary view receives the stack-owned header
element as its `headerHost` prop.

Each descriptor is backed by a native `LazySecondaryViewView` and a native
`CollapsiblePanelStackView`. The stack's `childrenFactory(header, isOpen)` receives the
stack-created header before the content is built, so a secondary provider can create/update its
lazy child exactly once with the real header element. This avoids the old render-then-publish-
header handshake. The secondary view's `headerHost` prop is that stack-owned element, and
`childrenFactory` remains authoritative for constructing the panel content.

The stable view key stays `${model.id}-${panelId}`; the accordion identity is the composite `id`. `activePanel` (composite) is passed to `CollapsiblePanelStack` after the bare-seed resolution described in §5a.

**Panel header icon:** each panel header leads with an icon so panels from different editors are distinguishable at a glance. The icon is resolved here — **per-panel registry override first, owning-editor DOM icon otherwise** — by `createIconElement()` or `createEditorIconElement()`. Editor models that own a no-language glyph may expose `getIconElement()`; language editors use the shared file-icon resolver. The resulting `Node` is passed as `SecondaryViewProps.iconElement` to the native panel and then to `SideBarPanelHeaderView`.

**Native headers — `SideBarPanelHeaderView`:** `CollapsiblePanel` owns the header `<div>` and passes it to each secondary view as `headerHost`. Each secondary view creates a [`SideBarPanelHeaderView`](../../src/renderer/editors/base/secondary-views/SideBarPanelHeaderView.ts), which adopts its caller-owned `Node` values into that host and lays them out as `[icon] [title group] [actions] [show-main zone]`. It accepts `title: string | Node`, a generic `badge?: Node`, and `actions?: Node`; callers own the lifetime of supplied nodes and must provide fresh nodes for each host/use. Appending a node to another host moves it, so do not cache, memoise, hoist, or share one between panels or other consumers:

- the **icon** is rendered first and unwrapped so it stays a direct child of the header `<div>` — the stack's `[data-part="header"] > svg { width: 14; height: 14 }` rule sizes only direct-child SVGs;
- the **title group** (`badge` + `title`) is a flex-grow `Panel` with `width={0}` + `overflow: hidden`, so the title (`<Text truncate size="md">`) and a `truncate` `Tag` badge ellipsize as the sidebar narrows;
- the **actions** region is a `Panel` with `shrink={false}`, so the buttons stay pinned and fully visible — the label group is what gives way, never the buttons;
- the actions region is marked `data-part="header-buttons"`; `CollapsiblePanelStack` excludes that region from its header-toggle handler, so pressing a panel action does not collapse the panel;
- the **show-main zone** is a standardized right-edge button (chevron-right icon, separated by a vertical divider) that appears when the `onShowMain` prop is provided. Clicking it promotes the editor to the page's main view (`stopPropagation` prevents panel toggle). Pass `showMainTitle` to override the tooltip (default: `"Show in main view"`) and `showMainActive={true}` to tint the chevron blue when this editor is already the main view. The zone is always visible — it does not hide when already main; the active tint is the indicator instead.

This replaces per-panel hand-rolled portal + layout. Native children are directly owned by the header host, so no portal or framework-specific header root is needed. The show-main zone (`data-type="sidebar-show-main"`) remains in the `pointer-events: auto` allowlist and guards the header's hover-lighten with `:not(:has([data-type="sidebar-show-main"]:hover))` so the header bar and the zone light up independently.

**`alwaysRenderContent`:** Keeps panel content mounted when collapsed (`display: none`). Required for native providers to keep their header handle and other owned resources synchronized while a panel is collapsed.

**Owner/view contract:** `SecondaryViewsView` receives the owner-supplied `views` list and the
`SecondaryViewsModel` as `nav`. It binds the model's `width` and `activePanel` fields directly, so
layout notifications do not pump a snapshot through the panel tree. The owner supplies two stable
commands and an optional completion callback: `onActivatePanel(panelId)` routes through `setSecondaryViewsState({ activePanel: panelId })`
and preserves panel-expansion side effects; `onResizeWidth(width)` routes through
`setSecondaryViewsState({ width })` and preserves clamping and persistence mirrors; `onResizeEnd(width)`
runs after a moved gesture so the owner can persist the settled value. Owners update
the child only when the ordered `views` model list changes; a fresh array with the same model
identities is not itself a change.

The sidebar container is capped at 90% of its page area, including the half-pane area of a grouped
page. The splitter continues to report live width changes to the page model, while an optional
drag-end signal records the final moved width in the global UI-preference cache; a click without
movement does not record a value. The same splitter completion callback is used by other layout
surfaces that need to persist a settled dimension without handling every pointer move.

**Reactivity:** attached editors are held outside reactive state; `panelEditors` derives the contributing editors. PageModel's page-state notifications cause the owner to re-read `panelEditors`; it uses element-wise model identity to update the child only when the ordered list changes. Once mounted, `SecondaryViewsView` binds `width` and `activePanel` directly from `SecondaryViewsModel.state`.

**Registry:** [`secondary-view-registry.ts`](../../src/renderer/editors/base/secondary-views/secondary-view-registry.ts) maps panel IDs to dynamically-loaded `VanillaViewCtor<SecondaryViewProps>` classes. There is one native registration shape with no runtime renderer discriminator. [`LazySecondaryViewView`](../../src/renderer/editors/base/secondary-views/LazySecondaryViewView.ts) owns a stable host, cancels stale dynamic imports, and explicitly disposes/removes a panel record when it retires. All built-in secondary providers use this native contract; a board secondary panel uses the native `BoardSecondaryView` and its native `BoardWebview` frame, so its panel host does not add a separate framework root.

Each registration still provides an `id`, `label`, `loadView()` factory, and optional `icon`. Alongside exact-id `register()`, `registerPrefix(prefix, definition)` serves a whole panel-id family; the `board-secondary:` family uses this so one generic `BoardSecondaryView` serves every board-declared secondary view.

---

## 7. Persistence

The sidebar's page-specific `open`, `width`, and `activePanel` state remains in the page cache. A
global learned width is only a seed for a new page's first lazy sidebar model; restoring a page or
moving one between windows does not consult it.

Secondary view state is saved as `SecondaryModelDescriptor[]` in the PageModel sidebar cache (`_saveState()`). Each descriptor contains the model's serialized `IEditorState` from `getRestoreData()`.

On restore:
1. `restoreSidebar()` reads cache, stores descriptors as `pendingSecondaryDescriptors`
2. `restoreSecondaryViews(ownerEditor)` processes them after the mainEditor is created. The `ownerEditor` parameter is nullable — pass `null` for pages without mainEditor (Pattern A standalone secondary views).
3. **Deduplication:** If `ownerEditor` is non-null and a descriptor's ID matches `ownerEditor.id`, the existing ownerEditor instance is reused (added to `secondaryViews[]` directly, no new model created). This handles Pattern B — when mainEditor was also a secondary view before restart.

---

## 8. Dispose

When a tab closes:
1. `page.close()` → `confirmSecondaryRelease()` checks secondary views for unsaved changes
2. `page.close()` → `mainEditor.confirmRelease()` checks main editor
3. `page.dispose()` → iterates `secondaryViews[]`, calls `dispose()` on each, then disposes mainEditor
4. `page.dispose()` → `editorCache.deleteFiles(editor.id)` deletes page-level cache files (e.g., `{pageId}_nav-panel.txt`). Editor-level cache files are deleted by each `EditorModel.dispose()` call.

For Pattern B (mainEditor in secondaryViews[]), the model may be disposed twice by `dispose()`. This is safe — `EditorModel.dispose()` is idempotent (`pipe` is nulled on first call, cache file deletion is a no-op on second call).

---

## 9. PageModel Management API

| Method | Description |
|--------|-------------|
| `attach(editor)` | Adds an editor to typed `editors[]` membership, calls `editor.setPage(this)`, and subscribes to its panel declaration. |
| `releaseEditor(editor, { dispose })` | Detaches the editor and optionally disposes it after detachment. |
| `promoteToMain(editor)` | Toggle: promotes an attached editor through `setMainEditor`; if it is already main, clears the main role while preserving its attachment. |
| `assignMain(id)` | Assigns the persisted main-editor ID while restoring a page descriptor. |
| `confirmSecondaryRelease()` | Iterates modified secondaries, prompts user via `confirmRelease()` |
| `restoreSecondaryViews(ownerEditor)` | Restores from `pendingSecondaryDescriptors`, deduplicates against owner |
| `notifyMainEditorChanged()` | Propagates main editor change, cleans up models that cleared themselves |
| `setActivePanel(panel)` | Sets expanded panel (composite key), notifies owning model via `onPanelExpanded()` (bare id) |
| `expandPanel(panelId)` | Expands a panel. Accepts a **bare** panel-type id (resolved to the owning editor's composite key) or an already-composite key. See §5a. |
| `activePanel` / `activePanelId` | `activePanel` = composite key of the expanded panel; `activePanelId` = its **bare** panel-type id (for "is panel X expanded" checks). See §5a. |
| `findExplorer()` | Returns the ExplorerEditor from secondaryViews (if any) |
| `createExplorer(rootPath)` | Creates ExplorerEditor, adds to secondaryViews |

---

### Page script surface

`page.panels` is the scripting/AiVision projection of the live sidebar. It reads
`PageModel.panelEditors` in renderer order and each editor's current `secondaryView` list,
filtering ids through the secondary-view registry on every read. Items retain bare panel ids and
report the owning editor instance id (`editorId`), editor kind (`editorKind`), current label, and
expanded state. Composite accordion keys are used only internally by the renderer; the node's
`expand(panelId)` accepts bare ids and resolves duplicates to the first rendered owner, matching
`PageModel.expandPanel`. The limitation is visible through each item's distinct `editorId`.

The node's `isOpen` and `width` values observe `SecondaryViewsModel`; they report `false` and `null`
while that model is still lazy and absent. Assigning a positive finite number to `width` resizes the
sidebar and persists the preferred width. `toggleSidebar()` requires a current panel, then flips
only the model's `open` state; it never calls `toggleNavigator()` and therefore cannot create an
Explorer as a side effect. This node deliberately has no `close` action:
individual panel header controls remain with their owning editors because Pattern A and Pattern B
editors have different hide/dispose lifecycles. The node exposes the four curated sidebar shell
elements (`page-nav-panel`, `secondary-views-container`, `secondary-views-stack`, and
`secondary-views-splitter`) and their `highlight(name, message?)` surface. It also provides
optional live child nodes for the fixed aliases `explorer`, `search`, `boards`, `clipboard`, `git`,
`rest`, `archive`, and `fileHistory`. A child exists only
while its registered panel is present on that page; its `id` remains the registered panel ID and
its `ownerEditorId` identifies the contributing editor instance. Specialized Explorer, Search,
Boards, and Git children expose copied state, model-backed actions, and curated panel elements. The
Explorer child can expand or collapse a folder by filesystem path; expansion loads the ancestor
folders needed to reach it.
The remaining known panel types expose the generic node contract until their specialized projections
are added. Dynamic board-secondary children are indexed by their exact registered IDs. Enumeration
and lookup read existing page state only and never create a sidebar or an absent panel.

## 10. Existing Secondary Editors

| Model | Panel IDs | Pattern | Survival | Created by |
|-------|-----------|---------|----------|-----------|
| `ExplorerEditor` | `explorer` and optional `search` panels | A (separate) | Always survives navigation | `PageModel.createExplorer()` or restore |
| `BoardsPanelEditor` | `boards` | A (separate) | Always survives navigation | `attachExplorer()` or descriptor restore |
| `ClipboardPanelEditor` | `clipboard` | A (separate) | Always survives navigation | `attachExplorer()`, standalone Clipboard page, or descriptor restore |
| `ArchiveEditorModel` | `["archive-tree"]` | B (mainEditor) | Survives if new editor was opened from this archive | `_openArchive()` in PagesLifecycleModel |
| `LinkEditor` (links) | `["link-category", "link-tags", "link-hostnames"]` (always all 3) | B (mainEditor) | Survives own-link navigation (`sourceId` = editor id / `link-category` / `link-tag` / `link-hostname`) **or while modified** (a dirty collection survives any navigation so unsaved work is never lost); otherwise removed on external navigation. Overrides `beforeNavigateAway` / `onMainEditorChanged`; the same `modified \|\| own-source` predicate drives `survivesNavigation` (skips the save-prompt). | `adoptHost()` sets `secondaryView = LINK_PANELS` |
| `LinkEditor` (browser bookmarks) | `["link-category", "link-tags", "link-hostnames"]` | B — hosted on `BrowserPanelHost` (not `PageModel`) | Always present while the browser page is open; sidebar is mandatory-open. | `BrowserPanelHost.attach()` — called by `BrowserEditor` during bookmarks init |
| `GitTreeEditorModel` | `["git-changes"]` (label "Git") | B (mainEditor) | **Unconditional survival** — `beforeNavigateAway()` is a no-op, so the panel stays when clicking a changed file or a ref opens its Git Diff (the editor becomes secondary-only). Sole removal path is the panel's manual "x" → `requestClose()` → `page.releaseEditor(this, { dispose: true })` (tears down the whole editor). Also a per-page navigation-singleton (`matchesNavigationTarget` / `onNavigationReuse`): re-navigating to the same repo reuses this instance instead of stacking duplicates. See [Git Tree panel](#git-tree-panel) below for behavior. | `setPage()` sets `secondaryView = ["git-changes"]` on attach (unconditionally, so a session that persisted an older multi-panel array is migrated) |
| `FileDiffEditor` | `["git-diff-revisions"]` (label "File History") | B (mainEditor) | **Removed on navigation AND editor-switch** — uses the **default** `beforeNavigateAway` (clears `secondaryView`), so the "File History" panel disappears when the page navigates to another file or when the Git Diff is switched back to the Text Editor. The deliberate **opposite** of `GitTreeEditorModel`'s unconditional survival (the panel is meaningful only while its Git Diff is the main editor). | `adoptHost()` sets `secondaryView = ["git-diff-revisions"]` |
| `BoardEditorModel` (+ subclasses) | `["board-secondary:<viewId>", …]` (declared) | Board (see note) | Removed on navigation — base `beforeNavigateAway` clears the derived list; `secondaryViewDefs` is retained so a re-promoted **busy** board re-derives its panels (`onNavigationReuse()`) | Derived from `board-manifest.json` `secondaryViews` and/or `persephone.setSecondaryViews([...])` at runtime |

**Board secondary views** are a distinct mechanism layered on this system: a board declares zero-or-more views, each mapped to a `board-secondary:<viewId>` panel id (an id *family*, not a fixed set). Unlike the built-in editors above — where one registration serves one panel id — the registry resolves the **whole `board-secondary:*` family to one generic component** (`BoardSecondaryView`, prefix-aware `has()`/`get()`), and every panel renders over the **same** board model (so they share `persephone.state.*` and, for content-host boards, the content host). See [editors.md → Board Secondary Views & Shared State](editors.md#board-secondary-views--shared-state) for the full model (frames, `isMain`, shared-state bridge, automation).

### Clipboard panel

The Clipboard panel is a separate Pattern A panel editor. The normal sidebar orders Explorer,
Search, Boards, then Clipboard through each editor's `panelOrder`, so click order does not change
the composition. The dedicated Clipboard page contains only the Clipboard panel editor. Legacy
Explorer descriptors with `boardsOpen`, `clipboardOpen`, or `hideExplorer` are migrated by
`migrateLegacyExplorerPanels()` into separate panel editor descriptors, including a rewrite of the
active composite panel key. The Tools & Editors registry entry is unconditional and pinnable;
opening it reuses the fixed-ID page rather than creating another tab.

`ClipboardHistoryModel` in `api/clipboard-history.ts` owns history/status state, typed clipboard
IPC calls, event subscriptions, revision and request-generation guards, and the serialized payload
open queue. The panel view owns row DOM, focus, confirmations, and panel-specific toast handling.
The AiVision clipboard node uses the same model for fresh snapshots and raw remove/clear calls but
does not start monitoring, so reading stored payloads does not enable the live listener.

It lists stored history metadata and routes a selected payload through the host page's normal
`openRawLink` pipeline, so `.txt`, `.html`, `.png`, and `.files.txt` payloads use existing editors
rather than a clipboard-specific editor. A file list is one absolute path per line in
`<id>.files.txt`; its `dropEffect` is carried by `ClipboardHistoryItem`, and earlier `.json`
payloads remain readable. The AiVision `clipboard.read(id)` contract returns file items as
`string[]`.

The selected row is persistent navigation state (`selectionStyle: "focus"`) identifying the item
shown by the host page. Rows use the shared file-icon resolver with synthetic `.txt`, `.png`, and
`.html` inputs for text, image, and HTML items; heterogeneous file lists use the resolver's generic
extensionless file icon. The preview is the row label, followed by an outlined local-calendar time
badge (`HH:mm` for today and `-Nd HH:mm` for older dates, with a matching tooltip). The badge and
per-row Copy action share one trailing slot and swap on hover or focus, so the row does not shift.

Arrow Up/Down are handled by a capture-phase listener on the panel: each changed press steps from
the selected row, selects it, and opens it through the same host route as a click. The ListBox active
index follows selection only, so hover does not open a row or leave a stale active highlight. Opens
are serialized in strict FIFO order and ignore queued work after disposal; selection claims list
focus and completed opens restore it. Home/End/Page keys and Enter remain on the ListBox's normal
keyboard path. Copy-back triggers a fresh capture, so the panel follows the copied content to the
new top row. Removal, clearing, and listener-health/restart actions remain owned by the panel view
and the main clipboard service.
When history is disabled, the panel shows the Settings affordance and suppresses Restart while
stored rows and their clear/remove/copy/navigation actions remain available. Closing the panel
clears the Explorer contribution; if this leaves an editorless page with no composed panels,
PageModel closes that sidebar-only page after the dispatch completes.

### Git Tree panel

`GitTreeEditorModel` hosts **one** panel next to the commit graph — `"git-changes"` (label "Git") — composed over focused submodels (`changes`, `branches`, plus `gitTree` for the graph), mirroring how `BrowserEditor` composes submodels. All share the editor's repo root and refresh path. The panel body is split into three segments by an in-body `SegmentedControl` (`Changes` / `Branches` / `Tags`, default `Changes`); the active segment is persisted as `gitPanelTab` in the editor descriptor so it survives navigation + restart.

The panel is assembled from a container plus three header-less segment bodies:
- `GitPanelSecondaryView` — the registered panel: owns the shared `SideBarPanelHeaderView`, the segment `SegmentedControl`, and the segment-switch wiring.
- `GitChangesView` — the `Changes` segment (working-tree status).
- `GitRefsView` — the `Branches` (`show="branches"`) and `Tags` (`show="tags"`) segments.

**Reads.** The three submodels extend `GitRepoModel` (`components/git-tree/`), which owns the settings and probe gate, drops overtaken answers and holds the error state; a subclass says only how to load and what "empty" is. A failed read keeps the last lists of the same repository and sets `error`, which each surface (Changes, Branches / Tags, history, Diff tab, Revisions) shows as one line (`git-read-error-line.ts`) until the next good read, with no toast. Normal states (no repository, no commits, detached HEAD, no upstream) are not errors. The history model remembers how much was asked for, so reload, "Load more" and "Load all" are one request for that amount; a watcher read passes the listed history's `refsKey`, and an `unchanged` answer writes nothing, so selection and scroll position stay.

**Working-copy Git (main).** Every command goes through `runWorkingCopy` (`main/git/git-runner.ts`): only exit code 0 is success, and a caller accepts a normal "no" by its code (`acceptExit`), never by a blanket `catch`. Path lists are built only by `withPaths` (literal pathspecs after `--`). Reads parse NUL-separated output; status, refs, log and commit-file results carry `error` when Git could not be read. Every command gets fixed `-c` settings for the display options that would change what the parsers read, and Git keeps the user's SSH and password programs from the environment (`connection-environment.ts`), redacted in `GitFailure`. Catalog Git keeps none of those.

**Multiple repos coexist.** Opening a second repo's `.git` creates a second `GitTreeEditorModel`, so the page shows one panel per repo (distinct composite keys — see §5a). Each header leads with the repository name (`model.repoName`) rendered as an outlined `Tag` badge — mirroring the Git Tree editor toolbar — to disambiguate.

**Header.** Title is a static `Git (<n>)` where `<n>` is the unique changed-file count — the union of the unstaged + staged repo-relative paths, so a partially-staged file (present in both lists) is counted once; it reads plain `Git` when there are no changes. The count lives in the header (not a segment) so it stays visible while the panel is collapsed, letting the user spot which repos have changes without expanding each one. The header carries **Refresh**, the editor's sole manual **"x"** close (`requestClose()` — tears down the whole editor), and the **"Show Git Tree"** promote-to-main zone (`model.showGitTree()`). The **"AZ"** sort toggle lives in the body toolbar next to the SegmentedControl and shows only for the `Branches` / `Tags` segments.

**Commit-graph row context menu.** Right-clicking a commit row in the graph offers the same "Switch to …" actions as the Branches segment plus **"Create branch here…"** (`createBranchAt` → name prompt → `git switch -c <name> <commit>`, creating + checking out a branch at that commit; invalid/duplicate names toast). Single-commit only — disabled on a multi-row selection.

**Visibility-aware refresh.** A `GitRepoWatch` (`api/git-repo-watch.ts`: recursive, debounced 500 ms, off without
`git.enabled`) on the repo root, set in `syncGitTree()` and disposed in `dispose()`, drives `onRepoChanged()` on any repo change — including edits, staging, commits, and checkouts (the watch covers `.git`). It and the full `refresh()` reload `changes` and the **currently-visible** surfaces and mark the others stale (the watcher's reload waits for a running read and keeps an unmoved history); a stale surface reloads lazily when next revealed. Visibility is segment-aware: the `changes` submodel counts as visible only when the panel is expanded **and** the `Changes` segment is active; the `branches` submodel (shared by `Branches` and `Tags`) only when one of those segments is active. Switching segments (`setGitPanelTab`) and expanding the panel (`onPanelExpanded`) both reload the now-active segment's submodel if it went stale while hidden. To keep the watch loop-free, the reads (`git status`, `git for-each-ref`) run with `GIT_OPTIONAL_LOCKS=0` (`main/git/git-runner.ts`) so they never rewrite `.git/index` and re-trigger the watcher.

#### The Git Diff follows the repository

`FileDiffEditor.refresh()` reads `hasStaged`, the commit list and the moving revisions (`staged`, `head`) again. The
History panel's Refresh, `openChangeDiff` on the diff that is already shown, and a `GitRepoWatch` on
`GitRepoInfo.commonDir` call it. That folder holds the index and refs, also for a submodule or linked worktree. A
chosen commit stays; the default left side follows the staged state while the right side is Unstaged. A side of a
renamed file carries its old `path` in `RevSel`.

#### `Branches` / `Tags` segments (`GitRefsView`)

A refs tree built by `git-refs-tree.ts` (`buildRefsTree`) from the `GitRefs` DTO, with three fixed roots: **Branches** (local, with `/`-folder nesting), **Remotes** (one node per remote, branches nested), and **Tags** (flat). `GitRefsView` renders a subset by segment: `show="branches"` shows the Branches + Remotes roots; `show="tags"` shows the tag leaves flat.

- **Active branch** reads head-green (`REF_COLOR.head`) — icon + label — matching the graph's current-branch decoration; no selection background.
- **Ordering** is historical (most-recent-first) by default; the body-toolbar **"AZ" toggle** switches to alphabetical (persisted as `branchesAlphabetical` in the editor descriptor, shared by both ref segments). The refs read (`main/git/working-copy-status.ts`) sorts refs by committer/creator date; `buildRefsTree(refs, alphabetical)` either preserves that order (folders interleave by most-recent member) or sorts by name.
- **Hover** highlight uses the `Tree`'s controlled `activeIndex` / `onActiveChange`.
- **Click-to-reveal:** clicking a ref focuses its commit's "Comment" cell in the graph (`GitTreeModel.revealRef` via the registered `DataGridInstance` handle from `setGrid`); if the ref's tip isn't among the loaded commits, the last row is focused so "Load more / Load all" is in view. Guarded by `isTreeVisible()` (the grid is mounted only when the Git Tree is the page's main editor).
- **Switch context menu** (right-click a leaf): "Switch to Branch" (local; current branch disabled), "Switch to Remote Branch" (creates/reuses a local tracking branch), or "Switch to Tag '<name>' Commit" (detached HEAD at the tagged commit). All call `model.switchTo()`.

#### `Changes` segment (`GitChangesView`)

The working-tree view: unstaged (top) + staged (bottom) `FileGrid`s split by a `Splitter`.

- **Stage / unstage / commit.** A bar above the Staged grid carries a "Commit" button (left) + the stage/unstage arrows (right). Commit opens the modal `showCommitDialog` (`api/dialogs/CommitDialog.ts`, view `ui/dialogs/CommitDialogView.ts`) — an editable branch field, required unless HEAD is detached (red border when a required one is empty, via the UIKit `Input` `invalid` prop) + editable author Name/Email (prepopulated from git config) + message. The author identity is applied as a per-commit `-c` override (no config file is written); the `buttons` array is forward-compatible for a future "Commit and Push".

  The dialog **drives the commit itself** and is git-agnostic: the caller injects an `onAction` callback (which calls `model.changes.commit(message, identity, branch, openedBranch)`), and the dialog gates closing on it via `TDialogModel.canClose` — staying open on failure (e.g. an invalid or duplicate branch name) for a fix-and-retry, closing only on success, with its action buttons disabled while in flight (`committing`). The model compares the field with the branch checked out at that moment: the same name commits to it (an empty one keeps a detached HEAD detached); another name creates **and checks out** that branch first (`git switch -c`, which carries the staged index). If the field was not touched and HEAD moved while the dialog was open, nothing is committed and the user is told. The dialog compares the edited value against the open-time branch (`originalBranch`) and relabels the action button **"Create Branch & Commit"** in that case (the button's action identity stays `"Commit"`).
- **Stage/unstage/reset** are also available via double-click and a right-click context menu on the file grid (`FileGrid`). `git-change-paths.ts` says which paths a change touches (only the unstage of a rename also names the old path) and which resets delete the file (`?`, unstaged `A`). `working-copy-discard-guard.ts` refuses the whole reset before anything changes when it would destroy a file the user did not select.
- **Single click opens the file's Git Diff** in the page (`openChangeDiff(change, list)`). The list the click came from picks the preselected comparison: the **Staged** list opens `Last commit (HEAD) ↔ Staged` so a fully-staged file shows real changes; the **Unstaged** list keeps the editor's default `Staged ↔ Unstaged`. The selection rides the link pipeline (`diffFrom`/`diffTo` hints) — no direct editor call.

The File Diff "File History" panel (`["git-diff-revisions"]`) shows the file's filtered commit history with synthetic Unstaged/Staged rows + per-row L/R (from/to) side-select toggles bound to the editor's single `from`/`to` state. The same `from`/`to` can be **preselected when the diff opens** via the `diffFrom`/`diffTo` link hints — e.g. opening a commit's changed file in a new tab as `previous commit ↔ selected commit`. The editor exposes `applyDiffRevisions(from, to)`, consumed once on a fresh build and guarded against the default-resolution pass (`initDiffDefaults`) so an explicit selection is never overwritten.

---

## 11. Adding a New Secondary Editor

### Step 1: Create the EditorModel subclass (or use an existing mainEditor model)

**For Pattern A** (separate model):
```typescript
class MySecondaryModel extends EditorModel<MyState> {
    // Set secondaryView when ready
    setPage(page: PageModel | null): void {
        super.setPage(page);
        if (page && this.isReady) {
            this.secondaryView = ["my-panel"];
        }
    }
    
    // Decide survival on navigation
    beforeNavigateAway(newEditor: EditorModel): void {
        if (this.shouldSurvive(newEditor)) return; // keep secondaryView set
        this.secondaryView = undefined; // clear → removed from sidebar
    }
    
    // React to main editor changes
    onMainEditorChanged(newMainEditor: EditorModel | null): void {
        if (!newMainEditor || newMainEditor === this) return;
        // Update highlights, or clear secondaryView to remove self
    }
    
    // React to panel expansion
    onPanelExpanded(panelId: string): void {
        if (panelId === "my-panel") {
            // Scroll to highlighted item, refresh content, etc.
        }
    }
}
```

**For Pattern B** (mainEditor as secondary):
```typescript
class MyMainEditorModel extends EditorModel<MyState> {
    setPage(page: PageModel | null): void {
        super.setPage(page);
        if (page && this.isReady) {
            this.secondaryView = ["my-panel"]; // declares this attached model’s panels
        }
    }
    
    beforeNavigateAway(newEditor: EditorModel): void {
        if (this.isRelatedTo(newEditor)) return; // survive as secondary
        this.secondaryView = undefined; // don't survive
    }
    
    onMainEditorChanged(newMainEditor: EditorModel | null): void {
        if (!newMainEditor || newMainEditor === this) return; // guard self-notification
        if (!this.isRelatedTo(newMainEditor)) {
            this.secondaryView = undefined; // remove self if unrelated
        }
    }
}
```

### Step 2: Register panel components

In [`register-editors.ts`](../../src/renderer/editors/register-editors.ts):
```typescript
secondaryViewRegistry.register({
    id: "my-panel",
    label: "My Panel",
    loadView: async () => {
        const mod = await import("./my-editor/MySecondaryView");
        return mod.default;
    },
});
```

### Step 3: Create the native panel provider

Create a `VanillaView<SecondaryViewProps>` provider. Build a `SideBarPanelHeaderView` against `headerHost`; pass `iconElement`, a string or DOM `Node` title, an optional caller-owned `badge` node, and native action roots. Keep the panel body and all subscriptions under the view's lifecycle ownership:

```typescript
export default class MySecondaryView extends VanillaView<SecondaryViewProps> {
    private readonly model: MySecondaryModel;
    private readonly header: SideBarPanelHeaderHandle;

    public constructor(props: SecondaryViewProps) {
        super(props, createPanelElement({ name: "my-secondary-view", flex: true }));
        this.model = props.model as MySecondaryModel;
        this.header = createSideBarPanelHeader({
            headerHost: props.headerHost,
            icon: props.iconElement,
            title: "My Panel Title",
        });
    }

    protected onMount(): void {
        this.own(() => this.header.dispose());
        this.root.append(createPanelElement({ name: "my-secondary-content" }));
    }

    protected onUpdate(props: SecondaryViewProps): void {
        this.header.update({ headerHost: props.headerHost, icon: props.iconElement, title: "My Panel Title" });
    }

    protected onDispose(): void {
        this.header.dispose();
    }
}
```

A title-only panel supplies only `headerHost`, `iconElement`, and `title`. Conditional actions are native roots: mount or update the action view only while `expanded !== false`, and pass `actions: undefined` when the panel is collapsed.

`SecondaryViewProps` also carries `expanded` — `true` when this panel is the one currently expanded in the stack, `false` when it is collapsed to a header strip. Panels stay mounted while collapsed (`alwaysRenderContent`), and the native header remains synchronized, so actions that only make sense while the body is visible should be omitted when `expanded === false`. This does not gate the show-main zone: keep `onShowMain` supplied while collapsed so the chevron remains available.

To add a standardized "show main view" button at the right edge, pass `onShowMain` (a callback that calls `page.promoteToMain(model)` or an editor-specific equivalent) and optionally `showMainActive` (blue-tints the chevron when the editor is already main) and `showMainTitle` (tooltip override). The zone is always rendered when `onShowMain` is provided — never hidden, even when already main:

```typescript
this.header.update({
    headerHost: props.headerHost,
    icon: props.iconElement,
    title: "My Panel Title",
    onShowMain: this.showMain,
    showMainActive: this.model.page?.mainEditor === this.model,
    showMainTitle: "Show in main view",
});
```

### Step 4: Create or add to `secondaryViews[]`

**For Pattern A** — create the model and add it:
```typescript
const myModel = new MySecondaryModel();
page.attach(myModel);
// Or let the model self-register via setPage → this.secondaryView = [...]
```

**For Pattern B** — the mainEditor sets `secondaryView` on itself:
```typescript
// In the mainEditor model (e.g., in setPage or restore)
this.secondaryView = ["my-panel"];
// PageModel includes this attached model in panelEditors
```

---

## 12. CategoryEditor — Provider-Agnostic Folder Viewer

**Source code:** [`CategoryEditor.ts`](../../src/renderer/editors/category/CategoryEditor.ts), [`CategoryEditorModel.ts`](../../src/renderer/editors/category/CategoryEditorModel.ts)

CategoryEditor is the main content area editor for `tree-category://` links. Its native
`CategoryEditorView` renders CategoryView for any ITreeProvider — file system folders, archive
subfolders, or future link categories.

`CategoryView` (`components/tree-provider/CategoryView.ts`) owns provider-backed listing, selection,
search, drag-and-drop, and file actions. The paired tree shell is
`components/tree-provider/TreeProviderView.ts`; both are direct modules with no folder barrel.
CategoryView does not import the link editor's list/tile components. Instead, `CategoryEditor`
supplies an `itemsView(host, initialProps)` factory that creates the concrete `LinksListView` or
`LinksTilesView` and returns a typed `CategoryItemsViewHandle`. `CategoryView` claims that
handle as its child, mounts it, updates it from the current projection, and releases it when the
item arm changes or the content disappears; the stable host remains a structural slot owned by the
Category view.

This is the same caller-supplied owned-view pattern as `PopoverView`'s required
`contentView(host) => IMountableView`: the caller selects the concrete view and keeps the import
boundary, while the receiving view owns the returned handle's lifetime. The typed handle gives
CategoryView a direct update path instead of a raw `Node`-returning render callback, so projection changes and the
required grid invalidation happen in one synchronous reconciliation. The factory stays in
`CategoryEditor`, keeping `components/tree-provider/` free of static editor imports.

The Category toolbar uses the same host-oriented vocabulary. `CategoryViewProps.toolbarHost` is a
caller-owned DOM host supplied by `CategoryEditor` and attached through `PageToolbarView`; the
Category view owns and appends its search, clear, and view-mode controls there, and detaches those
controls when the host changes or the view is disposed. It does not dispose or remove the host.
`GitPanelSecondaryView`'s `toolbarHost` field is the existing house precedent for this host-passing
name.

### Provider Resolution

CategoryEditor resolves its ITreeProvider by scanning `page.panelEditors` for the
`TREE_PROVIDER_HOST_TRAIT`. It matches the `tree-category://` link's `type` and `url` against each
host's provider `type` and `sourceUrl`:

```
tree-category:// link: { type: "archive", url: "D:\archive.epub", category: "OEBPS" }
                                ↓ scan secondaryViews[]
    ExplorerEditor → treeProvider.type="file", sourceUrl="D:\temp"     → no match
    ArchiveEditorModel  → treeProvider.type="archive", sourceUrl="D:\archive.epub" → MATCH
```

The shared trait avoids concrete editor imports and keeps provider discovery independent of the
editor classes. `TreeProviderHost` in `editors/base/tree-provider-host.ts` owns the provider,
selection state, and versioned reveal signal. Explorer owns and replaces its `FileTreeProvider` as
the root changes; Archive supplies its archive provider, while Link uses the host's optional lazy
provider factory. `TreeRevealController` schedules the latest reveal against the mounted tree and
cancels superseded or disposed work.

### Navigation Survival

When CategoryEditor navigates (user double-clicks a subfolder), it passes the host's model ID as `sourceId` in the ILinkData. This ensures the secondary view's `_isOpenedFromThisArchive()` check recognizes the navigation and keeps the panel alive.

### PageModel Notification

PageModel derives `panelEditors` from attached editor state; subscribers observe page and editor state changes to update panel projections.

### Restore Timing

Provider-host traits are read from attached panel editors, while provider changes are observed from
the host's reactive `providerState`; resolution does not depend on a timed retry or concrete editor
class scan.

### Breadcrumb Navigation

CategoryEditor renders a `Breadcrumb` (UIKit) on the left of its toolbar showing the path from the provider's root (`provider.displayName` as the root chip) down to the current folder. Clicking the root chip or any intermediate chip navigates the **same page** to that ancestor — it builds a `tree-category://` link via `encodeCategoryLink({ type, url: sourceUrl, category })` and dispatches `openRawLink` with the host's model ID as `sourceId` (the same mechanism as folder double-click, so the secondary panel survives the navigation). The root chip navigates to `provider.rootPath`.

The path segmentation is provider-specific because category-path conventions differ, so it is delegated to the provider via the `ITreeProvider.getCategorySegments(category)` method:

```typescript
interface ITreeProvider {
    /** Ordered breadcrumb segments root → leaf (excludes the root chip).
     *  Each segment's `category` can be fed to encodeCategoryLink({ category }). */
    getCategorySegments(category: string): ICategorySegment[]; // { label, category }
}
```

- **LinkTreeProvider / ArchiveTreeProvider** — `category` is already a `/`-separated **relative** path (`rootPath === ""`). Both delegate to the shared `relativeCategorySegments()` helper in [`tree-provider-link.ts`](../../src/renderer/content/tree-providers/tree-provider-link.ts).
- **FileTreeProvider** — `category` is an **absolute** OS path (`rootPath === sourceUrl`). Its implementation strips the `rootPath` prefix for the segment labels but keeps `/`-joined absolute paths as each segment's navigation `category` (`readdirSync` accepts `/` on Windows).

For filesystem directory rows, `FileTreeProvider` resolves the current folder-editor claim when
the row is opened, rather than trusting the `target` cached for its displayed icon at list time.
This lets Explorer and Folder View honor a trust or manifest refresh without relisting; icons
update on the next listing. The root row uses the same folder-presentation helper through the
provider's optional `describeRoot()` hint, so it shows the same board or editor folder icon as a
child row for that folder; providers without the hint keep the default root folder icon.

`provider.list()` returns real children only, and it throws when it cannot read the folder; the tree
and the folder page show the error with Retry. The `..` row belongs to the folder page:
`parentRowFor(provider, category)` in `content/tree-providers/parent-row.ts` builds it for any
provider when the category is strictly below the root (`TreePathSemantics.parentWithin`), and
`isParentRowOf` recognizes it, including a copy that passed through the scripting facade. It opens
the parent's folder view, even when the parent folder is claimed.

The UIKit `Breadcrumb` is used with its opt-in `clipStart` prop: on overflow it shrinks within the toolbar row and clips the **start** (root) side, keeping the trailing (current) folder visible. See [`uikit/CLAUDE.md`](../../src/renderer/uikit/CLAUDE.md) for the component contract.

### Selection, Drag-and-Drop and Live Refresh

The folder page is a peer of the Explorer tree, not a read-only preview: where the provider allows
it, the same gestures work in both. `CategoryEditor` gates this with the shared
`treeActionPolicy(provider)` (in `content/tree-providers/tree-provider-capabilities.ts`), the same
policy the Explorer tree reads. Folder pages whose provider does not allow the plural actions, such
as Archive and Mneme, stay single-select.

**File safety** (tree and folder page) — the `..` row is never an item: the folder page keeps it apart from
the listed items, so selection, delete, copy and drag cannot reach it (it can be opened and dropped on). New
and Rename go through `resolveNewChild`, which never replaces an existing item; a tree with a trash capability
(local files, Mneme) deletes to the Recycle Bin / Trash and asks a separate question before a permanent delete
(`delete-actions.ts`). An overwrite check that cannot list the target stops the action with a message, and
items that already sit in the target folder are left out (`itemsToBring`, `isAlreadyInFolder` in
`api/copy-files.ts`).

**Shown selection** (tree and folder page) — an action takes only rows that are rendered now: in the filtered tree
and with every ancestor open (`selectedNodes`, `selectionItems()`). A hidden row stays selected and is left alone.
The delete question names the items it takes. The tree publishes every new tree or view of it through one
`publish`, which projects filter and expansion, prunes the selection and reconciles folder watches.

**Links on disk.** `FileTreeProvider` asks a symbolic link or junction for its target asynchronously, with a time
limit; a link to a folder is a directory item with `isLink`, a broken or unanswered one a file row. Deleting a link
removes the link only. Walks do not follow links: transfer skips a directory link, copy and file search skip links.

**Link trees** expose `TreeLinkCapability` (`treeLinkCapability(provider)`): their items are links, not files,
so delete and move take the item (two links can share an href). The policy offers no New File, and
`policy.canDeleteItem(item)` refuses a category. Only a category has `isDirectory: true` in a link tree: a saved
link to a folder is one link with `icon: "folder"` (`linkAsItem`, `pointsToFolder`). `LinkCollection` owns the data
rules (`normalizeCategory`, `isInCategory`, `movedCategoryPath`); `LinkEditor` asks the user before a category move.

What the gate turns on:

- **Selection** — Ctrl/Shift+click, Ctrl+A, `Delete`, `Escape`. Shift is tested *before* Ctrl,
  which is what makes Ctrl+Shift+click a range extend without a third rule. The set lives in
  `CategoryViewModel.state.selectedHrefs` and is transient: it is cleared when the category or
  provider changes and never persisted, because a folder page re-lists from scratch each time it
  opens. `props.selectedHref` remains the singular *primary* item — the one-way channel the
  Explorer tree shares — so the two never fight over one value.
- **Plural context menu** — replaces the single-row menu and runs the event-channel menu layer,
  matching the tree's behavior. Counts shown in the labels are the *pruned* counts.
- **Drops** — onto a folder row (into that folder) or onto whitespace, an empty-folder
  placeholder, or a file row (all meaning *the open folder*, because a file's parent **is** the
  open folder). `drop` stops propagation, which is what suppresses the global
  OS-drop fallback: one file opens as a tab, one folder as an Explorer-rooted page, and multiple
  items as a links page.
- **Drag-out** — a native OS drag (`api.startOsFileDrag`) carrying N paths, so Windows Explorer
  and Teams accept it. A native drag dropped back inside any Persephone window re-enters as an
  ordinary OS file drop, so one gesture serves external and internal targets alike.

Only *visible* items participate, and an item inside a selected folder is never acted on twice.

**Live refresh.** The page subscribes to the provider's optional `watch(callback)` and re-lists on
each tick, so it tracks changes made anywhere else — the Explorer tree beside it, another window,
Windows Explorer, or an agent. `watch` is an opt-in capability rather than part of `ITreeProvider`,
so the check is duck-typed exactly as the tree's is; the file provider implements it with one
recursive shared path watch debounced at 500ms. Main watches a folder again when it comes back
(`PathWatchRecovery`), so the listing needs no retry of its own. Re-listing never flashes, because the loading placeholder
is gated on an empty listing and the previous items stay on screen; the selection is re-validated
against the new listing, so an externally deleted file drops out instead of being carried into the
next batch action.

The Explorer tree uses classified file batches to re-list affected loaded parents and reconcile
their children, preserving loaded subtrees and valid selection. File-content changes need no
listing; unsafe batches, rescans, terminal notifications, and listing failures use a full rebuild.
Other providers can continue sending unclassified notifications. Folder watches recover after
their root is recreated and send a rescan to refresh changes missed during the gap.

The set-shaped actions themselves are shared with the Explorer tree rather than reimplemented —
see [`plural-actions.ts`](../../src/renderer/components/tree-provider/plural-actions.ts) and
[`tree-drop-actions.ts`](../../src/renderer/components/tree-provider/tree-drop-actions.ts). Both
are *target-shaped*: the drop helpers take a `DropTarget` of `{ path, title }`, not a tree node,
which is the whole reason two very different views can call them.

### Diagram

```
PageModel
  ├── mainEditor: CategoryEditor
  │   ├── decodedLink: { type, url, category }
  │   └── scans secondaryViews[] for matching treeProvider
  └── secondaryViews:
      ├── ExplorerEditor (treeProvider: FileTreeProvider)
      └── ArchiveEditorModel (treeProvider: ArchiveTreeProvider)
```

## 13. Tag-Based Navigation Panel

**Source code:** [`LinkTagsSecondaryView.ts`](../../src/renderer/editors/link-editor/panels/LinkTagsSecondaryView.ts), [`LinkTreeProvider.ts`](../../src/renderer/editors/link-editor/LinkTreeProvider.ts)

When a `LinkEditor` (links, standalone) is opened as a secondary view with available tags, the Tags navigation panel (`"link-tags"`) renders two parts:

**Top:** `LinkTagsPanel` — existing tag selector (unchanged from main editor). User selects a tag, which updates shared `LinkEditor.state.selectedTag`.

**Bottom:** `LinksList` grid with links for the selected tag. Clicking a link dispatches `openRawLink` with:
- `sourceId: "link-tag"` — signals that this link came from tag-based navigation
- `selectedTag: string` — the selected tag, stored in `ILinkData.selectedTag`
- Link is opened in the same page (if standalone) or in player if appropriate

### Provider Support

Tag-based navigation requires the secondary view's `ITreeProvider` to expose:

```typescript
interface ITreeProvider {
    readonly hasTags: boolean;
    getTags?(): ITreeTagInfo[];      // All tags with counts
    getTagItems?(tag: string): ILink[]; // Links matching a tag
}
```

`LinkTreeProvider` implements both:
- `getTags()` — aggregates unique tags from all links, with item counts
- `getTagItems(tag)` — returns all (non-directory) links with the specified tag. Empty string `""` returns all non-directory links (the "All" virtual tag).

### Shared source navigation

The shared `source-context.ts` helper captures source context for boards. Board source navigation
continues to use `navigateToSourceItem()`. The Video Player uses its native HTML media element
for audio playback and does not use source siblings for track navigation.

### ILinkData Additions

The `sourceId: "link-tag"` pattern uses a new field on `ILinkData`:

```typescript
export interface ILinkData {
    // ... other fields ...
    
    // ── Source tracking ───────────────────────────────────────────
    sourceId?: string;     // "link-tag", "archive-id", etc.
    selectedTag?: string;  // Tag name when opened from tag navigation
                           // Not persisted in sourceLink, re-read from sourceId on restore
}
```

`selectedTag` is **ephemeral** — not persisted to `sourceLink` because the player re-derives it on restore by reading `sourceLink.selectedTag` (which was set when the link was stored).

