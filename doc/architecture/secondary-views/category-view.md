# Category view and tag panel

How `CategoryEditor` finds a tree provider among the sidebar panels, and how tag navigation in the Links sidebar works.

## CategoryEditor — Provider-Agnostic Folder Viewer

**Source code:** [`CategoryEditor.ts`](../../../src/renderer/editors/category/CategoryEditor.ts), [`CategoryEditorModel.ts`](../../../src/renderer/editors/category/CategoryEditorModel.ts)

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
                                ↓ scan page.panelEditors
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

- **LinkTreeProvider / ArchiveTreeProvider** — `category` is already a `/`-separated **relative** path (`rootPath === ""`). Both delegate to the shared `relativeCategorySegments()` helper in [`tree-provider-link.ts`](../../../src/renderer/content/tree-providers/tree-provider-link.ts).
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

The UIKit `Breadcrumb` is used with its opt-in `clipStart` prop: on overflow it shrinks within the toolbar row and clips the **start** (root) side, keeping the trailing (current) folder visible. See [`controls/CLAUDE.md`](../../../src/renderer/controls/CLAUDE.md) for the component contract.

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
The delete question names the items it takes. The tree publishes every new tree or filter view through one
`publish`, which projects filter and expansion, prunes the selection and reconciles folder watches; expand and
collapse do the same in `publishExpansionChange`.

**Links on disk.** `FileTreeProvider` asks a symbolic link or junction for its target asynchronously, with a time
limit; a link to a folder is a directory item with `isLink`, a broken or unanswered one a file row. Deleting a link
removes the link only. Walks do not follow links: transfer skips a directory link, copy and file search skip links.

**File-row tooltips.** `FileTreeProvider` offers the optional `fileDetails` capability. `TreeProviderView` reads it only after a file row's tooltip opens and formats the file size and modified time beneath its path; folders keep the path-only tooltip. A caller-supplied `getTooltip` takes precedence and does not trigger the capability. The stat is bounded and unavailable metadata leaves the path tooltip intact.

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
- **Drag-out** (local trees only, where the platform has `desktop.fileDragOut`) — a native OS drag
  (`api.startOsFileDrag`) carrying N paths, so Windows Explorer
  and Teams accept it. A native drag dropped back inside any Persephone window re-enters as an
  ordinary OS file drop, so one gesture serves external and internal targets alike.

Only *visible* items participate, and an item inside a selected folder is never acted on twice.

**Live refresh.** The page subscribes through `watchTreeFolder` to the provider's optional
`watchFolder` (board trees) or `watch` and re-lists on each tick, so it tracks changes made anywhere else — the Explorer tree beside it, another window,
Windows Explorer, or an agent. Both are opt-in capabilities rather than part of `ITreeProvider`,
so the check is duck-typed; the file provider implements it with one
recursive shared path watch debounced at 500ms. Main watches a folder again when it comes back
(`PathWatchRecovery`), so the listing needs no retry of its own. Re-listing never flashes, because the loading placeholder
is gated on an empty listing and the previous items stay on screen; the selection is re-validated
against the new listing, so an externally deleted file drops out instead of being carried into the
next batch action.

The Explorer tree uses classified file batches to re-list affected loaded parents and reconcile
their children, preserving loaded subtrees and valid selection. File-content changes need no
listing; unsafe batches, rescans, and listing failures use a full rebuild (an ended batch is ignored).
Other providers can continue sending unclassified notifications. Folder watches recover after
their root is recreated and send a rescan to refresh changes missed during the gap.

The set-shaped actions themselves are shared with the Explorer tree rather than reimplemented —
see [`plural-actions.ts`](../../../src/renderer/components/tree-provider/plural-actions.ts) and
[`tree-drop-actions.ts`](../../../src/renderer/components/tree-provider/tree-drop-actions.ts). Both
are *target-shaped*: the drop helpers take a `DropTarget` of `{ path, title }`, not a tree node,
which is the whole reason two very different views can call them.

### Diagram

```
PageModel
  ├── mainEditor: CategoryEditor
  │   ├── decodedLink: { type, url, category }
  │   └── scans page.panelEditors for matching treeProvider
  └── page.panelEditors:
      ├── ExplorerEditor (treeProvider: FileTreeProvider)
      └── ArchiveEditorModel (treeProvider: ArchiveTreeProvider)
```

## Tag-Based Navigation Panel

**Source code:** [`LinkTagsSecondaryView.ts`](../../../src/renderer/editors/link-editor/panels/LinkTagsSecondaryView.ts), [`LinkTreeProvider.ts`](../../../src/renderer/editors/link-editor/LinkTreeProvider.ts)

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
uses `navigateToSourceItem()`. The Video Player uses its native HTML media element
for audio playback and does not use source siblings for track navigation.

### ILinkData Additions

The `sourceId: "link-tag"` pattern uses a new field on `ILinkData`:

```typescript
export interface ILinkData {
    // ... other fields ...
    
    // ── Source tracking ───────────────────────────────────────────
    sourceId?: string;     // "link-tag", "archive-id", etc.
    selectedTag?: string;  // Tag name when opened from tag navigation
                           // Persisted in sourceLink
}
```

`selectedTag` is persisted in `sourceLink` (`cleanForStorage` in `shared/link-data.ts` keeps it); `getSiblingItems` reads it to take the siblings from the same tag.
