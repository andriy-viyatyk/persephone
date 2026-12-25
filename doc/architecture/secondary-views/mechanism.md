# Sidebar panel mechanism

How `secondaryView` puts an editor into the sidebar, how panels survive navigation, panel keys, persistence and dispose.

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

## Core Mechanism — the `secondaryView` setter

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

## Two Registration Patterns

### Pattern A: Separate model (ExplorerEditor)

A dedicated EditorModel subclass that is ONLY a secondary view — never becomes mainEditor.

```
PageModel
  ├── mainEditor: EditorModel (with a contentHost when text-backed)
  └── secondaryViews: [ExplorerEditor]  // separate instance
```

- Created by `attachExplorer(page, { rootPath })` (`editors/explorer/page-explorer.ts`) or during restore
- Survives navigation — `beforeNavigateAway()` never clears (Explorer is always present)
- Its "x" only closes the sidebar (hidden while the sidebar is mandatory); it is disposed when the page closes
- The **only** panel that passes `multiSelect` to `TreeProviderView` (the folder page it navigates
  to is multi-selectable too, but independently — see [Category view](category-view.md)): Ctrl/Shift+click
  builds a set that copy/cut/delete/drag act on. The plural set lives in the tree view model and is
  persisted inside `treeState.selectedHrefs`; `selectionState.selectedHref` stays single — it is the
  one-way "the main editor navigated here" channel, and adopting it collapses the set to that row.
  Layer-3 context-menu items are singular, so `handleContextMenu` bails out when its `selection`
  argument holds more than one item

### Pattern B: mainEditor as secondary (ArchiveEditorModel)

The mainEditor registers itself as a panel editor at the same time. The same model instance is both `page.mainEditor` and one of `page.panelEditors`.

```
PageModel
  ├── mainEditor: ArchiveEditorModel ←─── same instance
  └── secondaryViews: [ExplorerEditor, ArchiveEditorModel ←─── same instance]
```

- ArchiveEditorModel sets `this.secondaryView = ["archive-tree"]` in `restore()` or `setPage()`
- When user navigates to a file inside the archive, ArchiveEditorModel becomes a secondary view:
  - `beforeNavigateAway(newEditor)` checks `newEditor.sourceLink?.sourceId === this.id`
  - If the new file was opened from this archive → keeps `secondaryView` → **survives as secondary**
  - `setMainEditor()` keeps the old editor while it `contributesPanels()` or `keepAliveOnNavigation()` — it is NOT disposed
- When user navigates to an unrelated file → `beforeNavigateAway()` clears `secondaryView` → removed from sidebar → disposed

**This pattern is designed into PageModel** — `setMainEditor()` explicitly handles it.

---

## Lifecycle Hooks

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

## Navigation Flow

When user navigates to a new file (`navigatePageTo()`):

```
1. page.setMainEditor(newEditor)
   ├── oldEditor.beforeNavigateAway(newEditor)
   │   ├── Base: this.secondaryView = undefined  → removed from sidebar
   │   └── Override (ArchiveEditorModel): keep if newEditor is from this archive
   │
│   ├── newEditor attached if needed (attach() calls setPage and subscribes its panels)
│   ├── _mainEditorId = newEditor.id
│   │
│   ├── old editor contributesPanels() or keepAliveOnNavigation()
│   │   ├── true  → stays attached (no dispose)
│   │   └── false → detach, then deferred dispose + editorCache.deleteFiles
│   │
│   └── notifyMainEditorChanged()
│       ├── For each other attached editor: onMainEditorChanged(newMainEditor)
│       │   └── ArchiveEditorModel: checks sourceId, clears if unrelated
│       │   └── ExplorerEditor: updates highlight, never clears
│       └── An editor that cleared its secondaryView is detached and disposed (onEditorPanelsChanged)
```

---

## Promote / Demote Flow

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

## Panel Management

**Active panel:** `PageModel.activePanel` tracks which panel is expanded. Only one panel is expanded at a time. Its value is a **composite panel key** `` `${editorId}::${panelId}` `` (see [composite panel keys](#composite-panel-keys)) — e.g. `"a1b2…::archive-tree"`. Use `PageModel.activePanelId` to read the **bare** panel-type id (`"archive-tree"`) for "is panel X expanded" checks.

**Expand:** `page.expandPanel(panelId)` — accepts a **bare** panel-type id (resolved to the owning editor's composite key) or an already-composite key (passed through). Sets activePanel and calls `onPanelExpanded(panelId)` (bare) on the owning model. Used by models to auto-expand their panel (e.g., ArchiveEditorModel expands "archive-tree" when navigating to an archive entry).

**Close — two semantics:**
- **Hide the panel only** (default): the close handler clears `model.secondaryView = undefined`, removing its panel contribution (without disposing). The standard pattern for user-closeable panels.
- **Remove the whole Pattern B editor** (`page.releaseEditor(model, { dispose: true })`): detaches before disposing the model. Because `detach()` clears `mainEditorId` when the editor was also main, this leaves the page empty if the editor was main, and leaves a different main untouched otherwise. Used by `ArchiveSecondaryView` and by `GitTreeEditorModel.requestClose()` (the Git Tree "x"). The Git Tree "x" is intentionally **unconditional** (unlike Archive's, which hides its "x" while the editor is main), because the empty-page outcome is the intended behavior.

---

## Composite Panel Keys

**Source:** [`panel-key.ts`](../../../src/renderer/api/pages/panel-key.ts)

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
| `activePanel` storage + panel descriptor `id` (`CollapsiblePanelStackView`) | **composite** | The accordion needs a unique identity per *rendered* panel to track which one is expanded. |
| `expandPanel(id)` | **either** | A bare id resolves to the owning editor's composite; a composite is passed through. |
| `onPanelExpanded(panelId)` + the `panelExpanded` event | **bare** | Editors/subscribers reason about panel *type*, not instances. `setSecondaryViewsState` extracts the bare id from the composite before notifying. |
| `activePanelId` getter | **bare** | Convenience for "is panel X expanded" checks (Explorer/Archive use `this.page?.activePanelId === "explorer"`). |

**Seed/legacy resolution:** the default `activePanel` seed (`"explorer"`) and any legacy persisted bare value are resolved to their composite by `resolveActivePanel` (`SecondaryViewsModel.ts`, used by `PageModel`) and at render time by `SecondaryViewsView.resolveActiveKey`. When a detached owner or a restore descriptor names a panel that is no longer composed, PageModel (`_enforceActivePanelExpanded`) selects the first currently composed panel's composite key; if none exists it leaves the active key empty. After any accordion click, `activePanel` is already composite.

**Same-type dedup is a model-level concern, not a render-level one.** Re-clicking the *same* repo's `.git` reuses the existing `GitTreeEditorModel` via `matchesNavigationTarget` (see [page navigation](../pages/navigation.md)), so no duplicate model is created. Different repos correctly produce distinct models, and the sidebar renders a `"git-changes"` panel for each. `CollapsiblePanelStackView` (UIKit) is untouched — it operates on whatever id string it is given, so feeding it composite keys needs no change.

## Persistence

The sidebar's page-specific `open`, `width`, and `activePanel` state is saved with the page. The
global learned width is only a seed for a new page's first lazy sidebar model; restoring a page or
moving one between windows does not consult it.

Which panel editors a page has, and the sidebar's layout, are part of the page descriptor.
`PageModel.getDescriptor()` writes `editors[]` (each with its `getRestoreData()`), `mainEditorId` and, when the
page has a `secondaryViewsModel`, `sidebar` (`open`, `width`, `activePanel`).

On restore `PagesPersistenceModel.constructPage` builds every editor with `editorRegistry.restoreFromDescriptor`,
attaches them in order with `page.attach`, sets the main one with `assignMain` and applies the sidebar with
`applySidebarDescriptor` (`resolveActivePanel`; the sidebar closes when no panel exists). One instance exists per
editor, also when it is both main editor and panel.

---

## Dispose

When a tab closes:
1. `page.close()` → `confirmRelease()` asks the attached editors that need it, then the main editor
   ([close flow](../pages/page-model.md#close-flow-detail)).
2. `page.dispose()` cancels restore and recovery, sends `disposed`, drains deferred editor cleanup and disposes its
   subscriptions.
3. It then walks `editors[]` once: `setPage(null)`, `await editor.dispose()`, `editorCache.deleteFiles(editor.id)`;
   the `secondaryViewsModel` is disposed after it.
