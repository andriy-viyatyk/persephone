# Context Menu Architecture

## Overview

persephone uses a custom context menu system that replaces the native browser context menu. Right-click anywhere in the application shows a styled popup menu with context-specific items. The system uses **DOM event bubbling** — child components attach menu items to the native `contextmenu` event, and a global listener collects and displays them.

> **Boards are the exception.** A board runs in a cross-origin `board://` iframe and cannot reach the renderer's UI tree or `showAppPopupMenu`, so it can't participate in the bubbling system described here. Instead, the injected board shim (`src/board-shim/board-context-menu.ts`, `installBoardContextMenu`) renders its **own** minimal, vanilla-DOM context menu inside the frame — Open/Copy Link, Open Image in New Tab / Copy Image / Save Image As…, Cut/Copy/Paste, and Copy — themed from the injected `--p-*` variables. A board opts out by calling `preventDefault()` on the `contextmenu` event (bubble phase), the same convention it uses for Ctrl+S and link-click routing.

## Event Flow

```
User right-clicks
    |
    v
    Native onContextMenu handler (deepest child)
    -> ContextMenuEvent.fromNativeEvent(e, targetKind)
    -> Pushes items to ctxEvent.items
    |
    v  (DOM event bubbles up)
Native onContextMenu handler (parent)
    -> Reuses same ContextMenuEvent via fromNativeEvent()
    -> Pushes more items
    -> Optionally fires EventChannel (sendAsync) for script integration
    -> Attaches promise to the native event's contextMenuPromise expando
    |
    v  (DOM event bubbles to document)
GlobalEventService.handleContextMenu()
    -> e.preventDefault() (blocks native menu)
    -> Awaits contextMenuPromise if present
    -> Calls showAppPopupMenu(x, y, event.items)
    |
    v
AppPopupMenuModel
    -> Adds default items (Copy, Paste, Inspect)
    -> Opens as a popper: AppPopupMenuView with a MenuView
```

`showAppPopupMenu` accepts `skipDefaults` for menus that must contain only caller-supplied items;
this suppresses clipboard entries as well as Inspect. The browser site-action menu uses this option
and closes when its document or published tree changes.

## ContextMenuEvent on the Native Event

All context menu handlers communicate through a shared `ContextMenuEvent` object attached to the native DOM event.
Native handlers receive a `MouseEvent` directly and share the event expando through bubbling.

```typescript
// Type augmentation (src/renderer/types/events.d.ts)
declare global {
    interface MouseEvent {
        contextMenuEvent?: ContextMenuEvent<unknown>;
        contextMenuPromise?: Promise<boolean>;
    }
}
```

### Creating or reusing the event

Use the static helper — it creates the event on first call and returns the existing one on subsequent calls:

```typescript
const ctxEvent = ContextMenuEvent.fromNativeEvent(e, "my-target-kind");
ctxEvent.items.push({ label: "My Item", onClick: () => { ... } });
```

The first handler to call `fromNativeEvent()` sets the `targetKind`. Subsequent handlers in the bubbling chain reuse the same event object, so `targetKind` always reflects the deepest (most specific) component.

### ContextMenuEvent properties

```typescript
class ContextMenuEvent<T> extends BaseEvent {
    readonly targetKind: ContextMenuTargetKind;  // Source identifier
    target: T;                                    // Typed target data
    items: MenuItem[];                            // Mutable menu items
    handled: boolean;                             // Short-circuit flag (from BaseEvent)
    sourceSession?: SourceSession; // of a link that opened out of a private or routed page
}
```

- `targetKind` — string literal identifying the source (see Target Kinds below)
- `target` — typed data about what was right-clicked (e.g., `IFileTarget` for files)
- `items` — mutable array; handlers push, splice, or replace items freely
- `handled` — set to `true` by EventChannel subscribers to short-circuit the async pipeline

### Target Kinds

| Kind | Source | Target type |
|------|--------|-------------|
| `"tree-provider-item"` | Row of a tree or folder page | `ITreeProviderItem` |
| `"tree-provider-background"` | Empty space of a tree or folder page | — |
| `"link-item"` | Link editor item | `ILink` |
| `"link-pinned"` | Pinned link | `LinkItem` |
| `"file-explorer-item"` | Only the re-fire on `fileExplorer.itemContextMenu` | `IFileTarget` |
| `"page-tab"` | Tab bar | — |
| `"sidebar-background"` | Menu Bar left panel, empty space | — |
| `"markdown-link"` | Link in the Markdown preview | — |
| `"browser-url-bar"` | URL bar | — |
| `"browser-tab"` | Browser internal tab | — |
| `"generic"` | List, tree and other components | — |

The union also holds `file-explorer-background`, `sidebar-folder`, `browser-webview`, `grid-cell`, `graph-node` and
`graph-area`; no code of the app creates them. `linkContextMenu` carries `tree-provider-item` and `link-item`.

## Two Handler Patterns

### Pattern 1: Bubbling handlers (most common)

Handlers push items to `ContextMenuEvent.items` and let the event bubble to `GlobalEventService`:

```typescript
onContextMenu = (e: MouseEvent) => {
    const ctxEvent = ContextMenuEvent.fromNativeEvent(e, "my-kind");
    ctxEvent.items.push(
        { label: "Action 1", onClick: () => { ... } },
        { label: "Action 2", onClick: () => { ... }, startGroup: true },
    );
    // Neither preventDefault nor stopPropagation: the event has to reach GlobalEventService
};
```

**Used by:** `PageTabView`, `ProviderItemController` (tree and folder page), `MarkdownView`, `BrowserTabsPanel`,
`BrowserUrlBarModel`, `link-item-actions.ts`, `ThemeSection`.

A list or tree of the kit has no context menu of its own. `addListMenu(list, itemsOf)` (`controls/list-rows.ts`) gives it
one of this pattern: `itemsOf` gets the row under the mouse, or `undefined` for the empty place below the rows, and returns
the items. `MenuBarView`, `RepositoriesView`, `EditorsTreeView`, `RootsTree`, `GitRefsView`, `FileListView` and
`ClipboardSecondaryView` use it. Where the row needs more than items, a view listens for `contextmenu` itself and asks
`list.itemOf(event)` for the row, as `TreeProviderView` does.

### Pattern 2: Non-bubbling handlers (direct display)

Some editors manage their own menus entirely, bypassing the bubbling system:

```typescript
// Build items manually, call showAppPopupMenu directly
const items: MenuItem[] = [ ... ];
showAppPopupMenu(clientX, clientY, items);
```

**Used by:** `editors/browser/webview-context-menu.ts`, `views/BrowserSiteActionsView.ts` and `showGridContextMenu`
(`api/dialogs/grid-context-menu.ts`), which a page gives its grid as `onGridContextMenu`.

`GlobalEventService` shows no menu for an event whose default is prevented. So whoever shows a menu of their own for a DOM
event calls `preventDefault()`, as the grid and the menu of the kit do, and doesn't have to stop the event.

## EventChannel Integration (Script Extension)

The EventChannel system allows scripts to subscribe to context menu events and modify items. `linkContextMenu` serves tree rows, folder pages and link-editor items; file rows of a tree are re-fired on `fileExplorer.itemContextMenu`.

### How it works

1. **Item handler** sets the typed `target` on the event
2. **Container handler** (parent in the DOM tree) fires `sendAsync()` after all built-in items are collected
3. The promise is attached to the native event's `contextMenuPromise` expando
4. `GlobalEventService` awaits the promise before showing the menu
5. Scripts see all items and can push, remove, or replace them

### Example: TreeProviderView

```
TreeProviderView: contextmenu on the tree, itemOf(event) gives the row
    -> onItemContextMenu: sets target, pushes file/folder items (Layer 1)
    -> Fires linkContextMenu.sendAsync (Layer 2)
       -> tree-context-menus handler adds "Open in New Tab", etc.
       -> Re-fires on fileExplorer.itemContextMenu (compat bridge, same items array)
          -> Scripts add/modify items
    -> Calls onContextMenu prop (Layer 3, parent additions)
    -> Attaches promise to contextMenuPromise
    |
    v  (bubbles)
GlobalEventService
    -> Awaits contextMenuPromise
    -> showAppPopupMenu with final items (copies array to avoid Immer freeze)
```

**Multi-selection.** In a multi-select tree or folder page (the Explorer panel and, for local-file
providers, the folder-content view), Layer 1 builds a plural menu
(`Copy Paths (N)` / `Cut (N)` / `Copy (N)` / `Delete (N)`) when the right-clicked row is part of a
selection of more than one; a right-click outside the selection moves the selection to that row and
builds the ordinary single-row menu. Layer 2 subscribers still receive one `event.target` — the
right-clicked row — so a handler that adds a singular action to a plural menu is possible in
principle; none does today. Layer 3 gets the selection explicitly: the `onContextMenu` prop is
called as `(event, selection)`, where `selection` is the pruned set the menu acts on (`[target]` for
a single row). A parent adding singular actions returns early when `selection.length > 1` — the
Explorer does this for *Make Root* and *Search in Folder*. The plural set is deliberately **not** a
field on the shared `ContextMenuEvent`: only this one consumer would ever set it.

The folder-content view (`CategoryView`, shown on a page when a folder is opened from
the Explorer) fires the **same** `linkContextMenu` channel for its file/folder items. So
the href-based items ("Open in New Tab", "Open in New Window", "Open with",
"Show in File Explorer", "Open in Browser", …) are defined once in
`ui/link-menus/tree-context-menus.ts`
and appear identically in the Explorer tree and the folder page. The link editor's list and tiles (`LinksListView` /
`LinksTilesView`) fire it too. A right-click on empty space in `CategoryView` adds "New
File" / "New Folder" scoped to the open category (gated on a writable provider), mirroring
the tree's `onBackgroundContextMenu`.

Where the folder page is multi-selectable it builds the same plural menu from the same
`buildMultiItemMenuItems` helper as the tree and runs the Layer 2 event-channel menu subscribers
for plural selections too. Subscribers receive the ordinary event whose `target` is the
right-clicked row; they do not receive the selection as part of `ContextMenuEvent`. The per-row
hover action buttons remain singular and always confirm.

"Open with" is offered on **files only**. It contains the resolved default editor first,
other compatible built-in editors, eligible file-mask board matches, and, only for a path on disk
(`isOnDiskPath`), a final **Default App** leaf (`shell.openPath` via `Endpoint.openPath`). The file target is revalidated when a leaf is
chosen; a fresh open passes the chosen editor as the explicit content target, while an already-open
file page is activated and switched in place. Recent Files builds the same submenu through its
separate `RecentFileListView` context-menu callback. A folder's "Show in File Explorer" is already
that same `shell.openPath` call — on a
directory it opens an Explorer window there — so a second entry would duplicate it. On a file
"Show in File Explorer" is `shell.showItemInFolder`, which reveals rather than opens, hence
the separate item. `shell.openPath` does not throw on failure; it resolves with an error
string (typically "no application is registered for this extension"), which is why
`Endpoint.openPath` returns that string instead of discarding it as the older `showFolder`
endpoint does — otherwise an unopenable file looks like a menu item that does nothing.

Double-clicking a file in the Explorer tree continues to run the OS action directly, giving the panel
Windows-Explorer behavior for formats Persephone has no editor for. The first of the two
clicks has already opened the file in a Persephone tab, so it opens in both places: the
alternative is debouncing every single click, and single-click navigation is the tree's hot
path. Directories are routed to a separate `onFolderDoubleClick` hook and keep
expand/collapse.

### Markdown links

`MarkdownView` (`showLinkMenu`) builds its own items rather than firing `linkContextMenu` —
its target is an anchor in rendered HTML, not an `ILink` tree item. It offers "Open in New Tab"
first, then "Copy Link", then the browser items for `http(s)` links.

"Open in New Tab" is the pointer-only equivalent of Ctrl+click, which the view already
supports: a plain click navigates the current page in place (pushing the document onto the
page back-stack), and a click with a key or the middle button opens it in a new tab through the same
`openLink` as the menu item. Both are offered because a link can be followed with
one hand on the mouse. It is shown for every href except `http(s)` — already served by the
"Open in …Browser" items — and `#` anchors, which scroll in place and have no document to open.

The item omits `ILinkData.target`, unlike the in-place navigation of `MarkdownEditor.followLink`, which
passes `EditorId.mdView`. An existing page keeps its current editor unless told otherwise, so
navigating in place must name the editor; a new page has none to keep and picks from the file
name via `EDITOR_MATCHERS`. Passing `"md-view"` here would render a linked `.ts` file as
markdown. Omitting `pageId` is what makes the open handler call `openFile` (new tab) instead
of `navigatePageTo`.

### Script subscription example

```typescript
app.events.fileExplorer.itemContextMenu.subscribe((event) => {
    if (event.target.name === "package.json") {
        event.items.push({
            label: "Generate Dependency Report",
            onClick: () => { /* run script */ },
        });
    }
});
```

## Default Menu Items

`showAppPopupMenu()` calls `AppPopupMenuModel.addDefaultMenus()`, which adds:

1. **Copy** — if text is selected (via `window.getSelection()`)
2. **Paste** — if clipboard has text and a text input/editable element is focused
3. **Inspect** — opens DevTools at click position (unless `skipInspect: true`)

**Copy** and then **Paste** go to the top of the list, above the handler items; **Inspect** goes to the bottom.

A second `showAppPopupMenu()` call supersedes one that is still reading the clipboard. A button passes itself as the
`anchor` option: a second press on it closes the menu.

## MenuItem Interface

```typescript
interface MenuItem {
    label: string;              // Display text
    onClick?: () => void;       // Click handler
    icon?: any;                 // Icon registry name or freshly built DOM Node (left side)
    disabled?: boolean;         // Greyed out, not clickable
    invisible?: boolean;        // Hidden from menu
    startGroup?: boolean;       // Separator line above this item
    hotKey?: string;            // Display shortcut text (right side)
    selected?: boolean;         // true: has a check mark and is highlighted first; false: could have one
    id?: string;                // Identifier, written as data-name on the row
    items?: MenuItem[];         // Submenu items (renders arrow icon)
    minor?: boolean;            // Has no effect
}
```

## Menu View

The menu itself is the kit's: keys, submenus, size and place are described in
`ui-kit/packages/core/docs/components/menu.md`. `MenuView` (`/src/renderer/controls/MenuView.ts`) extends it and adds only what is Persephone's: it takes
`MenuItem`s as above, puts in the icons of Persephone, and gives the search field, which a menu of more than 20 items has,
its translated text.

- **`showAppPopupMenu`** opens one at a point, or at the `anchor` button. It is a popper, so `popupMenu` in `call` and
  `closeAppPopupMenu` reach it.
- **A button with a menu that is always the same** has a `MenuView` of its own: `new MenuView({ name, button, items })`. The
  kit opens and closes it with the button, and `SplitButtonView` is made in this way.

## Adding a New Context Menu

### For a new bubbling handler

1. Import `ContextMenuEvent` from `api/events/events`
2. In your `onContextMenu` handler:
   ```typescript
   const ctxEvent = ContextMenuEvent.fromNativeEvent(e, "your-target-kind");
   ctxEvent.items.push(...yourItems);
   ```
3. Add your target kind to `ContextMenuTargetKind` union in `core/events/context-menu.ts` and `api/types/events.d.ts`
4. Call neither `preventDefault` nor `stopPropagation`: the event has to reach `GlobalEventService`

### For a non-bubbling handler (canvas, IPC, etc.)

1. Build your `MenuItem[]` array
2. Call `showAppPopupMenu(x, y, items)` directly
3. Call `e.preventDefault()`, so that `GlobalEventService` shows no second menu

### For EventChannel integration (scriptable context menu)

1. Define a target interface (e.g., `IMyTarget`) in `api/types/events.d.ts`
2. Add an EventChannel to `AppEvents` (in `api/events/AppEvents.ts`)
3. In the deepest handler: set `ctxEvent.target` with typed data
4. In a parent handler (after all items collected): fire `sendAsync()` and attach promise to `contextMenuPromise`
5. Add the interface to `IAppEvents` in `api/types/events.d.ts`
6. Update `IApp` or event types for IntelliSense

Files: [app-api](key-files/app-api.md) (events, popup menu) and [ui-theme](key-files/ui-theme.md) (menu view).
