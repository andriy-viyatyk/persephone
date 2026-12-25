# Sidebar rendering and API

How `SecondaryViewsView` renders panels, the `PageModel` methods and the `page.panels` script surface.

## Rendering in SecondaryViews

**Source:** [`SecondaryViewsView.ts`](../../../src/renderer/editors/base/secondary-views/SecondaryViewsView.ts) and the native secondary-view registry.

The native rendering loop nests: outer loop over models (`flatMap`), inner loop over each model's `secondaryView[]` panel IDs. Every `(model, panelId)` pair is rendered — there is **no** panel-id-uniqueness restriction (the page may render multiple panels of the same type — one per repo). The panel descriptor `id` is the **composite** key ([composite panel keys](mechanism.md#composite-panel-keys)); the registry lookup and the `LazySecondaryViewView panelId` prop stay **bare**:

```typescript
this.props.views.flatMap((model) => {
    const panelIds = model.state.get().secondaryView ?? [];
    return panelIds
        .filter((panelId) => secondaryViewRegistry.has(panelId))
        .map((panelId) => ({ model, panelId, key: panelKey(model.id, panelId) }));
});
```

Each descriptor is backed by a native `LazySecondaryViewView` and a native
`CollapsiblePanelStackView`. The stack's `childrenFactory(header, isOpen)` receives the
stack-created header before the content is built, so a secondary provider can create/update its
lazy child exactly once with the real header element. The secondary view's `headerHost` prop is that
stack-owned element, and `childrenFactory` is authoritative for constructing the panel content (also
when `children` is present).

The view record key and the accordion `id` are both `panelKey(model.id, panelId)` (`::`). `activePanel` (composite) is passed to `CollapsiblePanelStack` after the bare-seed resolution described in [composite panel keys](mechanism.md#composite-panel-keys).

**Panel header icon:** each panel header leads with an icon so panels from different editors are distinguishable at a glance. The icon is resolved here — **per-panel registry override first, owning-editor DOM icon otherwise** — by `createIconElement()` or `createEditorIconElement()`. Editor models that own a no-language glyph may expose `getIconElement()`; language editors use the shared file-icon resolver. The resulting `Node` is passed as `SecondaryViewProps.iconElement` to the native panel and then to `SideBarPanelHeaderView`.

**Native headers — `SideBarPanelHeaderView`:** `CollapsiblePanelStackView` owns the header `<div>` and passes it to each secondary view as `headerHost`. Each secondary view creates a [`SideBarPanelHeaderView`](../../../src/renderer/editors/base/secondary-views/SideBarPanelHeaderView.ts), which adopts its caller-owned `Node` values into that host and lays them out as `[icon] [title group] [actions] [show-main zone]`. It accepts `title: string | Node`, a generic `badge?: Node`, and `actions?: Node`; callers own the lifetime of supplied nodes and must provide fresh nodes for each host/use. Appending a node to another host moves it, so do not cache, memoise, hoist, or share one between panels or other consumers:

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

**Registry:** [`secondary-view-registry.ts`](../../../src/renderer/editors/base/secondary-views/secondary-view-registry.ts) maps panel IDs to dynamically-loaded `VanillaViewCtor<SecondaryViewProps>` classes. There is one native registration shape with no runtime renderer discriminator. [`LazySecondaryViewView`](../../../src/renderer/editors/base/secondary-views/LazySecondaryViewView.ts) owns a stable host, cancels stale dynamic imports, and explicitly disposes/removes a panel record when it retires. All built-in secondary providers use this native contract; a board secondary panel uses the native `BoardSecondaryView` and its native `BoardWebview` frame, so its panel host does not add a separate framework root.

Each registration still provides an `id`, `label`, `loadView()` factory, and optional `icon`. Alongside exact-id `register()`, `registerPrefix(prefix, definition)` serves a whole panel-id family; the `board-secondary:` family uses this so one generic `BoardSecondaryView` serves every board-declared secondary view.

## PageModel Management API

| Method | Description |
|--------|-------------|
| `attach(editor)` | Adds an editor to typed `editors[]` membership, calls `editor.setPage(this)`, and subscribes to its panel declaration. |
| `releaseEditor(editor, { dispose })` | Detaches the editor and optionally disposes it after detachment. |
| `promoteToMain(editor)` | Toggle: promotes an attached editor through `setMainEditor`; if it is already main, clears the main role while preserving its attachment. |
| `assignMain(id)` | Assigns the persisted main-editor ID while restoring a page descriptor. |
| `confirmRelease(reason)` | Asks attached editors with `needsReleaseConfirmation`, then the main editor, to release |
| `applySidebarDescriptor(descriptor)` | Restores the sidebar's `open`, `width` and active panel |
| `notifyMainEditorChanged()` | Propagates main editor change, cleans up models that cleared themselves |
| `setActivePanel(panel)` | Sets expanded panel (composite key), notifies owning model via `onPanelExpanded()` (bare id) |
| `expandPanel(panelId)` | Expands a panel. Accepts a **bare** panel-type id (resolved to the owning editor's composite key) or an already-composite key. See [composite panel keys](mechanism.md#composite-panel-keys). |
| `activePanel` / `activePanelId` | `activePanel` = composite key of the expanded panel; `activePanelId` = its **bare** panel-type id (for "is panel X expanded" checks). See [composite panel keys](mechanism.md#composite-panel-keys). |
| `findExplorer()` | Returns the ExplorerEditor from `editors[]` (if any) |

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
Explorer as a side effect. `page.panels` itself has no `close` action (the Explorer, Search, Boards and Git child nodes have `close()`):
individual panel header controls remain with their owning editors because Pattern A and Pattern B
editors have different hide/dispose lifecycles. The node exposes the four curated sidebar shell
elements (`page-nav-panel`, `secondary-views-container`, `secondary-views-stack`, and
`secondary-views-splitter`) and their `highlight(name, message?)` surface. It also provides
optional live child nodes for the fixed aliases `explorer`, `search`, `boards`, `git`,
`archive` and `fileHistory` (`ALIAS_TO_PANEL_ID`), and the getters `clipboard`, `link-category`, `link-tags`, `link-hostnames` and `mneme-tree`. A child exists only
while its registered panel is present on that page; its `id` remains the registered panel ID and
its `ownerEditorId` identifies the contributing editor instance. Specialized Explorer, Search,
Boards, and Git children expose copied state, model-backed actions, and curated panel elements. The
Explorer child can expand or collapse a folder by filesystem path; expansion loads the ancestor
folders needed to reach it.
The remaining known panel types expose the generic node contract until their specialized projections
are added. Dynamic board-secondary children are indexed by their exact registered IDs. Enumeration
and lookup read existing page state only and never create a sidebar or an absent panel.
