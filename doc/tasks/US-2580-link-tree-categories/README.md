# US-2580: Link collections: directories, categories, order, drag

**Epic:** [EPIC-277](../../epics/EPIC-277.md). **Findings:** EDT2-3, EDT2-B7, B8, B9, B10 and two small items of
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md). **Implement after US-2579.**

## Goal

In a link tree only a category is a directory; a saved link to a folder opens, moves and copies as one link.
Categories have one normal form. Imported links keep their order. Links of a never-saved collection can be dragged.
Unknown top-level keys of a `.link.json` are kept.

## Background

All five bugs exist in the code.

- **B8 / EDT2-3.** `LinkTreeProvider.linkToItem` copies the saved `isDirectory` flag. In the Collections tree, a click on such a
  link selects a "category" named like a disk path (empty list), the menu has no "Edit Link", and a drop on the row uses the
  disk path as a category. `LinkTagsSecondaryView`, `LinkHostnamesNavigationPanel` and `LinkFilterNavigationPanelView` filter
  `!item.isDirectory`, so the link is counted under its tag but not listed.
- **B7.** Only `LinkCollection.parse` strips slashes. `add`, `addMany`, `update`, `moveToCategory` keep `Work/` from the dialog.
- **B9.** `addMany` calls `unshift` once for each item, so the batch is reversed. Its only caller is `LinkEditor.importLinks`.
- **B10.** The drag identity is `provider.sourceUrl`, the file path at the time the provider was made, `""` when unsaved.
  List and tile rows with `""` are not draggable. Two unsaved collections have the same identity, so a tree drag between them
  is a "move" and nothing happens. After a first save the value stays `""`.
- **Unknown keys.** `parse` keeps `links` and `state` only.

**Where saved folder links come from:** a hand-written file, or a script (`pages.openLinks` with `isDirectory: true`). A folder
dropped from the disk or a file tree is scanned into file links; that does not change.

### One point where the epic design is not enough

The design says `linkToItem` returns `isDirectory: false` and `isLinkCategory` goes. But the main list, tiles and the Tags and
Hostnames lists do not use `linkToItem`: they draw the saved `LinkItem`, with the flag, and put it into the drag payload. With
`isLinkCategory` gone, a drag of such a row onto a category would call `renameCategoryPath` with a disk path and move nothing.
The tree item also needs a way to say "folder" for its icon and for a copy into another collection.

**Solution:** one function, `linkAsItem(link)` in `link-collection.ts`, turns a saved link into the item that trees and drags
see: `isDirectory: false`, and `icon: "folder"` when the saved flag is set. It returns every other item unchanged (no `id`, or
no flag). `linkToItem` and the two `dragstart` handlers use it. One predicate, `pointsToFolder(item)`
(`item.isDirectory || item.icon === "folder"`), in `core/traits/linkTraits.ts`, answers "is the target a folder".

### Every reader of `isDirectory` on an item from a link tree

| Reader | Gets after the change |
|---|---|
| Row icon (`createTreeProviderItemIconElement`: tree, folder page, list, pinned) | Folder icon through `pointsToFolder` |
| Bold row (`LinksListView`) | `pointsToFolder` |
| Tree click (`LinkCategoryPanel.onItemClick`) | `openLinkFromPanel`: `getNavigationUrl` gives the href; the resolver's `folder-page` action opens a **new tab with the Explorer panel at that folder** (as a click in the list does today). In a browser bookmarks page the browser opens the folder |
| Tree double click, chevron, search filter, expansion, folder watches | A leaf row |
| Folder page double click (`CategoryViewModel.onItemDoubleClick`, `CategoryEditorModel.openItem`) | Opens the folder, not an empty category view |
| Drop target (`resolveDropTarget`, `CategoryViewModel.dropKey`, `dropTargetFor`) | The link's category |
| `TreeProviderViewModel` `picked` / `selectedNode` | Category: `true`, no id. Link: `false`, id. Still distinct |
| Tree menu (`provider-item-controller`) | The link menu, not the folder menu; "Edit Link" appears |
| Link menu handler (`tree-context-menus.ts`) | Folder actions through `pointsToFolder` |
| Tooltip (`LinkCategoryPanel.getTooltip`) | The link tooltip, not the bare href |
| `canDeleteItem`, `moveItemsInto`, `resolveTraitDrop` self guard, `pruneNestedItems` | Only categories are directories. A folder link no longer prunes links "inside" its path |
| Tags / Hostnames lists | Drop the three `!item.isDirectory` filters |
| Next / previous (`getSiblingItems` in `source-context.ts`) | Still skipped, through `pointsToFolder` |
| File bytes of a dragged link (`FILE_LINK.getFiles` in `core-bootstrap.ts`) | Still no file, through `pointsToFolder` |
| Link facade (`ILinkEditor.links`), tiles, pinned panel | Read the saved link: unchanged |
| Folder view facade items, boards | Folder link: `isDirectory: false`, `icon: "folder"`. No bridge change |
| `LinkImporter.prepare` | Items without the flag are one link each; the saved flag is set from `pointsToFolder` |

**Drag of a folder link into another collection.** Today it is scanned and its files are imported. After the change it arrives
as **one link** with the saved flag: the user dragged a link, not a folder. A folder from the Explorer tree or the disk has no
`icon: "folder"` and no `id`; it has `isDirectory: true` and is still scanned.

## Implementation plan

### 1. Directory meaning
- [x] `core/traits/linkTraits.ts`: add `FOLDER_LINK_ICON = "folder"` and `pointsToFolder(item: Pick<ILink, "isDirectory" | "icon">)`.
- [x] `editors/link-editor/link-collection.ts`: add `linkAsItem<T extends ILink>(link: T): ILink`:
  ```ts
  return link.id !== undefined && link.isDirectory ? { ...link, isDirectory: false, icon: FOLDER_LINK_ICON } : link;
  ```
- [x] `LinkTreeProvider.linkToItem`: spread `linkAsItem(link)` and set `isDirectory: false` (remove `!!link.isDirectory`).
      `stat()` returns `isDirectory: false` for a link.
- [x] `LinksListView` and `LinksTilesView`, `dragstart`: `items: [linkAsItem(current.link)]`. `LinksListView` bold: `pointsToFolder`.
- [x] `components/icons/icon-elements.ts`: `if (pointsToFolder(item)) return createFolderIconElement();` (keep the order after
      `git` / `mneme` / `board`; keep what US-2578 added for `isLink`).
- [x] `ui/link-menus/tree-context-menus.ts`, file handler: `if (item.isDirectory)` becomes `if (pointsToFolder(item))`.
- [x] `editors/shared/source-context.ts`, `getSiblingItems`: filter `!pointsToFolder(item)`.
- [x] `api/core-bootstrap.ts`, `getFiles`: filter `!pointsToFolder(i)`.
- [x] Remove the `!item.isDirectory` filter in `panels/LinkTagsSecondaryView.ts`, `panels/LinkHostnamesNavigationPanel.ts` and
      `LinkFilterNavigationPanelView.applyState`.
- [x] `tree-provider-capabilities.ts`: delete `isLinkCategory`; `canDeleteItem: (item) => canDelete && !(links && item.isDirectory)`
      (parameter type `Pick<ILink, "isDirectory">`, `TreeActionPolicy` too).
- [x] `tree-drop-actions.ts`, `moveItemsInto`: `isCategory` is `item.isDirectory`; drop the import.
- [x] `link-importer.ts`: direct links get `isDirectory: pointsToFolder(item)`. The scan branch is unchanged.
- [x] `LinkEditor.createLinkItem`: `isDirectory: link?.isDirectory ?? false`.

### 2. One category form
- [x] `link-collection.ts`:
  ```ts
  export function normalizeCategory(category: string | undefined): string {
      if (!category) return "";
      return category.replace(/^[\s/\\]+|[\s/\\]+$/g, "")
          .split(CATEGORY_SEPARATOR).map((part) => part.trim()).filter(Boolean).join(CATEGORY_SEPARATOR);
  }
  ```
- [x] Use it in `normalizeLinks` (parse), `add`, `addMany` (store `{ ...item, category }`), `update`, `moveToCategory` (normalize
      before the "same category" test), `movedCategoryPath` (`from` and `to`), `viewModeFor` and `setViewMode` (category key only).
- [x] `parse`: rewrite the keys of `state.categoryViewMode` to the normal form (an already normal key wins), so a mode saved under
      `Work/` is found. This is in memory; loading writes nothing.
- [x] `LinkEditor`: normalize in `setSelectedCategory`, in the `mirrorHostSettings` seed of `selectedCategory`, and in
      `createLinkItem` (so `addItem` returns the stored value).
- [x] `EditLinkDialog.save`: `category: normalizeCategory(state.category)`. `PathInput` does not change.

### 3. Order
- [x] `LinkCollection.addMany`: `draft.links = [...normalized, ...draft.links];`. No spread into `unshift` (an import of a whole
      folder can be very large). Existing links that are moved (`moveExistingToCategory`) keep their position, as today.

### 4. Drag identity
- [x] `tree-provider-capabilities.ts`: the owner of the rule.
  ```ts
  /** What a drag from this tree carries. Ask at drag and drop time: a collection's file can change. */
  export function treeDragSourceId(provider: ITreeProvider): string {
      return (provider as ITreeProvider & { dragSourceId?: string }).dragSourceId ?? provider.sourceUrl;
  }
  ```
- [x] `linkTypes.ts`, `ILinkSource`: `readonly dragSourceId: string`.
- [x] `LinkEditor`: `get dragSourceId() { return this._host?.state.get().filePath || this.id; }`.
- [x] `LinkTreeProvider`: `get dragSourceId() { return this.source.dragSourceId; }`. `sourceUrl` stays: category links use it.
- [x] `TreeProviderView.getDragData`: `sourceId: treeDragSourceId(provider)`.
- [x] `drop-dispatch.ts`, `sameSource`: compare with `treeDragSourceId(provider)`; update the doc comment.
- [x] `LinksListView` / `LinksTilesView`: `dragSourceId?: string | (() => string)` (also in `LinksItemsView` props); call a
      function in `dragstart`. The string callers do not change.
- [x] `LinkBody`: pass one stable arrow `() => this.model.dragSourceId`; `handleCenterDrop` returns when the payload's source id
      equals `this.model.dragSourceId` (no `own &&` test).

The editor id is new for a duplicated page and travels with a page moved to another window, so two unsaved collections never
share it. Two windows with the same file share the path, as today.

### 5. Unknown keys
- [x] `LinkCollection`: constructor `(data, fileRoot: Record<string, unknown> = {})`. `parse` passes
      `{ ...root, links: undefined, state: undefined }`, where `root` is `parsed` when it is a plain object, else `{}`. This keeps
      the key positions. `serialize`:
  ```ts
  const root: Record<string, unknown> = { type: "link-editor", ...this.fileRoot, ...this.data };
  root.type = "link-editor";
  return JSON.stringify(root, null, 4);
  ```

### 6. Dead code and stray comments
- [x] `LinkEditor.ts`: move `IMPORT_ALL` and `MAX_LISTED_FOLDERS` below the imports; delete the comment block before
      `imageProxy` that describes a removed field; delete the two empty heading lines before "Serialization".
- [x] Delete the unused aliases `LinkCategoryPanel` (`panels/LinkCategoryPanel.ts`) and `LinkTagsPanel` (`panels/LinkTagsPanel.ts`),
      and the unused `isPipeImageSrc` (`pipe-image-src.ts`).

### 7. Documentation
- [x] `api/types/io.tree.d.ts`: `isDirectory` (a saved link to a folder in a link tree is `false`) and `icon` (`"folder"`).
- [x] `doc/architecture/secondary-views.md` (Link trees paragraph names `isLinkCategory`), `doc/architecture/trait-system.md`
      (source id rule), `doc/architecture/key-files/trees-links.md` (`normalizeCategory`, `linkAsItem`).
- [x] `assets/guides/formats/links.md` (category form, extra keys are kept), `assets/guides/whats-new.md` (bug fixes).

## Tests

Module `integration-test/tests/editors/links/link-operations.test.mjs`, names start with `Link categories:`. Use its helpers.
Write them and run them on the unfixed code first. Synthetic files under `us-2580/`. Clean up with `closePagesCreatedSince`
(`helpers/shell-helpers.mjs`), which answers "Don't Save" for unsaved pages.

1. **A link to a folder opens the folder.** Folder with `inside.txt`; one link with `isDirectory: true` and a tag. Assert the tree
   row shows the folder icon. Right-click: the menu has `edit-link`. Expand the Tags panel, click the tag: the bottom list has
   the link. Click the tree row: a new page opens and shows `inside.txt`.
   Fails today: no `edit-link`, the list lacks the link, the click opens no page.
2. **A dragged folder link stays one link.** Collections A (folder link, category `Archive` with another link) and B. Drag the
   **list row** from A to B's `All`: B has one link, the folder href, `isDirectory: true`. Do the same from the **tree row** into
   C. In A, drag the list row onto the tree row `Archive`: its category is `Archive`, `isDirectory` still `true`.
   Fails today: B gets `inside.txt`. The last step is a guard that passes today.
3. **A category has one form.** Edit a link: type `W` in Category, click the suggestion `Work`, Save. Then
   `editor.addLink(url, title, " Work // Sub/ ")`. Saved categories are `Work` and `Work/Sub`; the `Work` tree row has no child
   with an empty label. Fails today: `Work/` and the raw string.
4. **A dropped folder keeps its order.** Folder with `a.txt`, `b.txt`, `c.txt`; target has one link `Old`. `startDrag` with a
   folder item (as in the large-import test), drop on `All`. Saved titles: `a.txt, b.txt, c.txt, Old`.
   Fails today: `c.txt, b.txt, a.txt, Old`.
5. **Unsaved collections can be dragged.** A and B made with `app.pages.addEditorPage("link-view", "json", title, content)`.
   Tree row of A onto B's `All`: B has the link. List row of A onto A's tree category: moved, no new link. Save A with
   `withSaveDialogAnswer` (`helpers/save-dialog.mjs`), drag its list row onto a second category: moved, count unchanged.
   Fails today: the tree drag changes nothing in B; the list row carries no data.
6. **Extra keys survive a change.** File keys `version, links, meta, state`. Pin a link and save: keys are
   `type, version, links, meta, state` with the same values. Fails today: `version` and `meta` are gone.

**Not reached:** a drag between two windows (the identity is a plain string in the same payload); the view mode key rewrite
(only old files have such keys); a Mneme drop of a folder link (needs Mneme; same predicate as the list above).

**Existing tests:** none changes. `link-operations.test.mjs` "Cancelling a large folder import" and "Own items dropped on the
list" use a folder item without `id` and a category row; both are still scanned. `links.test.mjs` reads the facade, which is
unchanged. Run these two and the existing "no delete or new file for a category" and "Moving a category asks first" tests.

## Concerns

- **Overlap with US-2578 and US-2579.** US-2579 removes `importCategory`; imports get `target.path`, so a drop on a folder link
  row is right once the link is not a directory. US-2578 may edit `icon-elements.ts`: keep both changes. No conflict in
  `TreeProviderViewModel.ts`: this task does not change it.
- **`icon: "folder"` is visible to scripts** in folder view items. It is the documented icon hint. A script that passes such an
  item to `pages.openLinks` saves a link with that icon; it still shows and behaves as a folder link.
- **Trimming each part** changes `Work / Sub` to `Work/Sub` on the next change of that file. This is intended.
- **A mixed drop** of files and folders lists the direct files first, then the folder contents, as the importer does today.
- **Old behavior that goes away:** dragging a saved folder link to another collection no longer imports the folder's files.
  Dragging the folder from the Explorer still does.

## Acceptance criteria

- [x] Only category rows of a link tree have `isDirectory: true`; `isLinkCategory` does not exist.
- [x] A saved folder link shows a folder icon, opens its folder, can be edited, and is listed under its tags and host.
- [x] A dragged folder link stays one link with its saved flag.
- [x] No mutation stores a category with a slash at an end or an empty part; loading alone does not modify the page.
- [x] Imported links keep their order.
- [x] Unsaved collections: rows drag; another collection imports, the same one moves, also after Save.
- [x] Unknown top-level keys stay, `type` first.
- [x] `npm run typecheck`, `npm run lint`, the new tests and the named existing tests pass.

## Files changed

| File (under `src/renderer/` unless noted) | Change |
|---|---|
| `editors/link-editor/link-collection.ts` | `normalizeCategory`, `linkAsItem`, order, extra keys |
| `editors/link-editor/LinkTreeProvider.ts` | Links are not directories; `dragSourceId` |
| `editors/link-editor/LinkEditor.ts`, `linkTypes.ts` | `dragSourceId`, normal category, saved flag; comments |
| `editors/link-editor/LinkBody.ts`, `LinksListView.ts`, `LinksTilesView.ts`, `LinksItemsView.ts` | Live drag id, `linkAsItem` |
| `editors/link-editor/link-importer.ts`, `EditLinkDialog.ts` | Keep the flag; normal category |
| `editors/link-editor/LinkFilterNavigationPanelView.ts`, `panels/*.ts`, `pipe-image-src.ts` | Filters, dead code |
| `editors/shared/source-context.ts`, `api/core-bootstrap.ts`, `ui/link-menus/tree-context-menus.ts` | `pointsToFolder` |
| `components/icons/icon-elements.ts`, `core/traits/linkTraits.ts` | Folder predicate and icon |
| `content/tree-providers/tree-provider-capabilities.ts` | `treeDragSourceId`; remove `isLinkCategory` |
| `components/tree-provider/tree-drop-actions.ts`, `drop-dispatch.ts`, `TreeProviderView.ts` | Plain category test; drag id |
| `api/types/io.tree.d.ts` | Comments |
| `integration-test/tests/editors/links/link-operations.test.mjs` | Six tests |
| `doc/architecture/`, `assets/guides/` | Section 7 |

## Files that need no change

`TreeProviderViewModel.ts`, `CategoryViewModel.ts`, `CategoryView.ts` (drags only local files), `CategoryEditor*.ts`,
`link-open.ts`, `PinnedLinksPanelView.ts`, `LinkCategoryPanel` behavior, `LinkEditorFacade.ts`, `link-editor.d.ts`,
`PathInput`, `mnemeLinkTraits.ts`, `content/resolvers.ts`, `src/shared/i18n/` (no new message), board bridge.

## Test results

`npm run test:ui -- --area editors/links --test "Link categories:" --with virtual-desktop,git --desktop 2`

| Test (`Link categories:`) | Before the change | After |
|---|---|---|
| A link to a folder opens the folder | failed: no `edit-link`, not listed under the tag, no page opened | passed |
| A dragged folder link stays one link | failed: B and C got `inside.txt` | passed |
| A category has one form | failed: `Work/`, ` Work // Sub/ `, one unnamed row | passed |
| A dropped folder keeps its order | failed: `c.txt, b.txt, a.txt, Old` | passed |
| Unsaved collections can be dragged | failed: nothing imported, the list row carried no data | passed |
| Extra keys of the file survive a change | failed: `version` and `meta` gone | passed |

Existing tests, all passed after the change: "Cancelling a large folder import changes nothing", "Own items dropped on the
list do nothing and an unreadable folder is named", "A link collection offers no delete or new file for a category",
"Moving a category asks first and keeps the selection and view mode", "Link editor facade mutations update snapshots and
save the collection". No test skipped.

Throwaway check through the test app (module removed afterwards), passed: a collection with categories `Work/`,
` A // B `, `\X\`, `Work / Sub`, a view mode saved under `Work/`, unknown keys (top level, state, link) and a folder link
was opened and closed with the file unchanged byte for byte; after pinning one link the saved file differed only by the
pin, `type`, the normal form of the categories and of the view mode key, and `tags: []` on the link that had none.

## Deviations

- `LinkCollection.moveCategory`, `LinkEditor.moveCategory` also normalize their `from` argument, which is used to cut the
  prefix of the moved categories.
- `isArchivePath` import of `pipe-image-src.ts` went with the unused `isPipeImageSrc`.
- Test 1 checks its three results in one assertion, so the run on the old code showed all three failures.
