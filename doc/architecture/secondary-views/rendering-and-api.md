# Sidebar rendering and API

How `SecondaryViewsView` renders panels, the `PageModel` methods and the `page.panels` script surface.

## Rendering in SecondaryViews

**Source:** [`SecondaryViewsView.ts`](../../../src/renderer/editors/base/secondary-views/SecondaryViewsView.ts) and the native secondary-view registry.

The native rendering loop nests: outer loop over models (`flatMap`), inner loop over each model's `secondaryView[]` panel IDs. Every `(model, panelId)` pair is rendered — there is **no** panel-id-uniqueness restriction (the page may render multiple panels of the same type — one per repo). A panel is known to the stack by its **composite** key ([composite panel keys](mechanism.md#composite-panel-keys)); the registry lookup and the `LazySecondaryViewView panelId` prop stay **bare**:

```typescript
this.props.views.flatMap((model) => {
    const panelIds = model.state.get().secondaryView ?? [];
    return panelIds
        .filter((panelId) => secondaryViewRegistry.has(panelId))
        .map((panelId) => ({ model, panelId, key: panelKey(model.id, panelId) }));
});
```

The panels stand in the kit's `PanelStack` (`ui-kit/packages/core/docs/components/panel-stack.md`), where one panel is
open and the others are only their headers. Every `(model, panelId)` pair has a record with its `LazySecondaryViewView`, and
`SecondaryViewsView` turns the records into the `items` of the stack:

| Item of the stack | From |
|---|---|
| `value` | The composite key `panelKey(model.id, panelId)` (`::`) |
| `name` (`data-name` of the panel) | The bare `panelId` |
| `label`, `tooltip`, `icon`, `actions` | What the panel's view has shown in its header (below) |
| `content` | The root of its `LazySecondaryViewView` |

`activePanel` (composite) is the stack's `value`, after the bare-seed resolution described in
[composite panel keys](mechanism.md#composite-panel-keys). A click on a header calls `onActivatePanel`.

**Headers.** The stack owns the header. A panel's view says what stands in it through its prop `headerHost`
(`SidePanelHeaderHost`), and uses [`createSideBarPanelHeader`](../../../src/renderer/editors/base/secondary-views/SideBarPanelHeaderView.ts)
for it:

- **`icon`**: `SecondaryViewProps.iconElement`, which `SecondaryViewsView` has resolved: the icon of the panel's registration if it
  has one, else that of the owning editor (`createEditorIconElement()`; editors without a language have `getIconElement()`).
  It is shown already while the view loads.
- **`badge`**: an element between the icon and the title, such as the `TagView` with the name of a repository. When there is
  little room, it gives way first.
- **`title`**, `titleAttribute`: the text, and the tooltip on it.
- **`actions`**: one element at the right end, for example a panel with icon buttons. A click there doesn't open the panel.
- **`onShowMain`**: adds the button that shows the editor in the main view (`data-type="sidebar-show-main"`). `showMainTitle` is its
  tooltip (default: `shell.secondaryViewHeaderTooltip`), and with `showMainActive` it has the accent color, as the editor is
  the main one already. It is not hidden then.

An element can stand in one place only, so each panel makes its own. `update` takes all props every time; `dispose` empties the
header.

**Closed panels stay:** the view of a panel lives as long as its record, also while the panel is closed, so it keeps its header up
to date. `expanded` tells it whether it is the open one.

**Owner/view contract:** `SecondaryViewsView` receives the owner-supplied `views` list and the
`SecondaryViewsModel` as `nav`. It binds the model's `width` and `activePanel` fields directly, so
layout notifications do not pump a snapshot through the panel tree. The owner supplies two stable
commands: `onActivatePanel(panelId)` routes through `setSecondaryViewsState({ activePanel: panelId })`
and preserves panel-expansion side effects; `onResizeWidth(width)` comes once, when the user lets the splitter go, and the owner
saves the width with the page and as the preferred one for new pages (`rememberSecondaryViewsWidth`). The owner hands its
props down at every change; the view compares the panels by their composite keys, because a model can change its own
`secondaryView` list while the list of models stays the same.

The width is that of the kit's `Splitter` beside the sidebar. It
leaves the sidebar and the page 120 pixels each, and makes the sidebar smaller for as long as there is too little room.

**Reactivity:** attached editors are held outside reactive state; `panelEditors` derives the contributing editors. PageModel's page-state notifications cause the owner to re-read `panelEditors`. Once mounted, `SecondaryViewsView` binds `width` and `activePanel` directly from `SecondaryViewsModel.state`.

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
