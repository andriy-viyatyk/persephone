# US-2470: Link collections have their own item operations

Epic: [EPIC-258](../../epics/EPIC-258.md). Findings: EDT-3 and EDT-B4 to B9 of
[09-editors-tools.md](../../reviews/code-review-2026-12-21/09-editors-tools.md), plus the small item about
`LinkBody.handleCenterDrop`.

## Goal

An action on a link changes that link (also when the file has no ids, or two links share an address), a link collection
offers no action it cannot do, a category move asks first, and an import loses no data.

Owners: `LinkCollection` owns the data rules, `LinkEditor` owns the questions and the selection after a change,
`treeActionPolicy` owns "what can this tree do", the provider only forwards by item.

## Background

All claims were checked in the code at `6017fc47c`. All findings are present.

| Bug | Cause |
|---|---|
| B4 | `link-collection.ts` `update` skips `imgSrc: undefined`; the dialog sends exactly that for an empty field |
| B5 | `filter` uses `startsWith(category)`; `list`, `moveCategory` and the count use `category + "/"` |
| B6 | `parse` accepts items without `id`; `remove(undefined)` removes all of them |
| B7 | `LinkTreeProvider` has `writable`, `addItem`, `deleteItem`, so the policy offers every file action; lookups are by `href` |
| B8 | `createLinkItem` uses `\|\|`; the importer lists a category href as a disk path, drops `target`, moves before the question |
| B9 | `LinkTreeProvider.renameCategoryPath` calls the collection directly; `LinkEditor.moveCategory` has no caller |

Facts the plan relies on:

- **Loading writes nothing.** `loadData` sets `lastSerializedData = state.data` after `publish`, so
  `hasUnserializedChanges` is false, `onDataChanged` (debounce, `flushPendingEdits` on an editor switch, `saveState`,
  `dispose`) returns without writing, and `modified` stays false. `BrowserBookmarks` saves only when the host is
  `modified`. Normalizing inside `parse` keeps this as it is.
- **`parse` is the only reader of `.link.json`.** `BrowserTabsModel`, `BrowserBookmarks.findByUrl`, the facade and
  `shared/source-context.ts` read the parsed editor state or the provider. `editor-matchers.ts` only looks for the type
  marker. `link-open.ts` `buildLinkEditorContent` only writes, with ids.
- **The link provider is not reachable from scripts or agents as a writer.** No file under `scripting/` calls
  `deleteItem`, `moveToCategory`, `renameCategoryPath`, `addItem`, `updateItem`, `importLinks` or `importFiles`;
  `FolderViewEditorFacade` only reads. `window.screen.drag` refuses HTML5 drags in the app window. So the category move
  question cannot block an agent call.
- **`updateItem` has no caller.**

## Implementation plan

Tests first: write [the tests](#tests), run only the new file on the unfixed code, check that each fails for the stated
reason, then implement.

### 1. `editors/link-editor/link-collection.ts`: the rules

- [x] Add two exported functions:

```ts
/** `category` is `parent` or inside it. An empty parent holds everything. */
export function isInCategory(category: string | undefined, parent: string): boolean {
    if (!parent) return true;
    return category === parent || !!category?.startsWith(parent + CATEGORY_SEPARATOR);
}

/** The path `from` gets when it is moved into `to`; undefined when the move changes nothing or goes into itself. */
export function movedCategoryPath(from: string, to: string): string | undefined {
    if (!from || isInCategory(to, from) && to) return undefined;
    const leaf = from.slice(from.lastIndexOf(CATEGORY_SEPARATOR) + 1);
    const next = to ? to + CATEGORY_SEPARATOR + leaf : leaf;
    return next === from ? undefined : next;
}
```

- [x] `parse`: normalize every object entry. Non-object entries are skipped by the loop, so a `null` entry still fails in
  `buildIndex` as today, and a string entry is still not written to (assigning a property to it would throw).

```ts
// before
for (const link of links) {
    if (link.category) link.category = link.category.replace(/^[/\\]+|[/\\]+$/g, "");
}
// after
const isMissing = (id: unknown) => id === undefined || id === null || id === "";   // 0 is an id
const taken = new Set<unknown>(links.map((link) => link?.id).filter((id) => !isMissing(id)));
const seen = new Set<unknown>();
for (const link of links) {
    if (typeof link !== "object" || link === null) continue;
    link.category = link.category ? link.category.replace(/^[/\\]+|[/\\]+$/g, "") : "";
    link.tags = link.tags ?? [];
    if (isMissing(link.id) || seen.has(link.id)) link.id = derivedId(link, taken);
    seen.add(link.id);
}
```

  `derivedId(link, taken)`: `"auto-" + fnv1aHash(JSON.stringify([link.href, link.title, link.category]))` with a `-2`,
  `-3` suffix while the id is in `taken`; adds the result to `taken`. Reuse `fnv1aHash` from
  `src/shared/i18n/hash.ts`. The id comes from the content, so a second parse of the same file gives the same ids.
  A number id stays a number.
- [x] `filter`: `filtered.filter((link) => isInCategory(link.category, criteria.category))`.
- [x] `buildIndex`: `splitWithSeparators(link.category, CATEGORY_SEPARATOR)` instead of `"/\\"`. The tree and the filter
  never treated `\` as a level; now the counts agree. `parse` still strips leading and trailing `\`.
- [x] `update`: `if ("imgSrc" in patch) link.imgSrc = patch.imgSrc;`
- [x] `moveCategory` returns the new path and re-keys the view modes:

```ts
moveCategory(from: string, to: string): string | undefined {
    const next = movedCategoryPath(from, to);
    if (next === undefined) return undefined;
    this.mutate((draft) => {
        for (const link of draft.links) {
            if (isInCategory(link.category, from)) link.category = next + link.category.slice(from.length);
        }
        const modes = draft.state.categoryViewMode;
        if (!modes) return;
        for (const key of Object.keys(modes)) {
            if (!isInCategory(key, from)) continue;
            const moved = next + key.slice(from.length);
            modes[moved] = modes[moved] ?? modes[key];   // a mode the target already has wins
            delete modes[key];
        }
    });
    return next;
}
```

### 2. `editors/link-editor/LinkTreeProvider.ts`

- [x] `list`: `else if (isInCategory(cat, categoryPath))` (the direct-child branch stays first).
- [x] Add the capability. Categories never reach it (the policy refuses), and lookups are by id:

```ts
readonly links: TreeLinkCapability = {
    deleteLink: async (item) => {
        if (item.id !== undefined) await this.source.deleteLink(item.id, true);
    },
    moveLinks: async (items, category) => {
        for (const item of items) {
            if (item.id !== undefined) this.source.moveLinkToCategory(item.id, category);
        }
    },
};
```

- [x] `renameCategoryPath`: `await this.source.moveCategory(sourcePath, targetCategory);`
- [x] `updateItem`: build the patch from the keys present:

```ts
const { title, href: nextHref, category, tags } = changes;
this.source.updateLink(link.id, {
    title, href: nextHref, category, tags,
    ...("imgSrc" in changes ? { imgSrc: changes.imgSrc } : {}),
});
```

- [x] `importLinks`: pass `items` unchanged: `this.source.importLinks(items, { moveExistingToCategory: targetCategory })`.
  The importer applies the target category.
- [x] `deleteItem(href)` and `moveToCategory(hrefs)` stay for callers that have no id.

### 3. `content/tree-providers/tree-provider-capabilities.ts`: one link capability

```ts
/** A tree whose items are links, not files: operations take the item, because two links can share an href. */
export interface TreeLinkCapability {
    deleteLink(item: ILink): Promise<void>;
    moveLinks(items: ILink[], category: string): Promise<void>;
}

export function treeLinkCapability(provider: ITreeProvider): TreeLinkCapability | undefined {
    return (provider as ITreeProvider & { links?: TreeLinkCapability }).links;
}
```

In `TreeActionPolicy` add `canDeleteItem(item: Pick<ILink, "isDirectory">): boolean;` and keep `canDelete` ("the tree has
a delete at all", still used by cut):

```ts
const links = treeLinkCapability(provider);
// ...
canDeleteItem: (item) => canDelete && !(links && item.isDirectory),
canCreateFile: writable && !!provider.addItem && !links,
```

For every other provider `canDeleteItem` equals `canDelete`.

### 4. `components/tree-provider/`: use the policy and the capability

Call sites of `policy.canDelete`:

| Call site | Change |
|---|---|
| `item-menus.ts` `pushEditGroup` | `allowRenameDelete && policy.canDeleteItem(item)` |
| `plural-actions.ts` `buildMultiItemMenuItems` | `!hasRoot && items.every((item) => policy.canDeleteItem(item))` |
| `TreeProviderViewModel.ts` `onTreeKeyDown` | `e.key === "Delete" && nodes.every((n) => policy.canDeleteItem(n.data))` |
| `delete-actions.ts` `deleteItemsBatch` | also return `"none"` when `!items.every((item) => policy.canDeleteItem(item))` |
| `CategoryViewModel.ts` (Delete key) | none: it calls `deleteItemsBatch`, which refuses; that file belongs to another task |
| `tree-paste-actions.ts` (cut), `canCut` | none: link trees have no clipboard |

The background menu has no Delete; tree rows have no hover buttons.

- [x] `delete-actions.ts`: `deleteItemAction` starts with `if (!treeActionPolicy(provider).canDeleteItem(item)) return;`
  (replaces the `writable` / `deleteItem` test). Add one helper and use it in `deleteOneDirectly` and
  `deleteManyDirectly`:

```ts
/** Permanent removal: by item for a link tree, by href for every other tree. */
async function removeItem(provider: ITreeProvider, item: ILink): Promise<void> {
    const links = treeLinkCapability(provider);
    if (links) await links.deleteLink(item);
    else await provider.deleteItem?.(item.href);
}
```

  `trashOne` / `trashMany` keep `deleteItem` (a link tree has no trash capability).
- [x] `tree-drop-actions.ts` `moveItemsInto`: put the capability before `moveToCategory`:

```ts
const links = treeLinkCapability(provider);
if (links && remaining.length) {
    await links.moveLinks(remaining, targetPath);
} else if (provider.moveToCategory && remaining.length) {
```

  Update the function's branch-order comment.
- [x] **Two links with the same href in a tree.** The tree selects by href, so both rows highlight and `findNode` returns
  the first. Right-click > Delete and drag already pass the node under the pointer, so with the capability they act on
  the right link. Only the Delete key resolves from hrefs. In `tree-provider-node.ts` add `findNodes(tree, href)` (all
  matches, `sameHref`). In `TreeProviderViewModel.ts`:

```ts
/** The row the user last clicked or right-clicked. Only a link tree can have two rows with one href. */
private picked: Pick<ITreeProviderItem, "id" | "isDirectory"> | undefined;

private selectedNode(tree: TreeProviderNode, href: string): TreeProviderNode | null {
    if (!treeLinkCapability(this.props.provider)) return findNode(tree, href);
    const matches = findNodes(tree, href);
    if (matches.length < 2) return matches[0] ?? null;
    const { picked } = this;
    return matches.find((n) => !!picked && n.data.id === picked.id && n.data.isDirectory === picked.isDirectory) ?? null;
}
```

  Set `this.picked = node.data` at the top of `onItemClick` and `onItemContextMenu`; use `selectedNode` in
  `selectedNodes` and `primaryNode`. An ambiguous href with nothing picked resolves to nothing, so the key does nothing
  rather than delete another link. The selection highlight is unchanged.

### 5. `editors/link-editor/LinkEditor.ts` and `linkTypes.ts`

- [x] `linkTypes.ts` `ILinkSource`: add `moveCategory(from: string, to: string): Promise<void>;`
- [x] `moveCategory` (keep it, it gets its caller):

```ts
moveCategory = async (from: string, to: string): Promise<void> => {
    const newPath = movedCategoryPath(from, to);
    if (newPath === undefined) return;
    const count = this.state.get().data.links.filter((l) => isInCategory(l.category, from)).length;
    if (!count) return;
    const result = await ui.confirm(/* links.moveCategoryConfirmation, as today, toCategory: newPath */);
    if (result !== DialogButton.move) return;
    if (this.collection.moveCategory(from, to) === undefined) return;
    this.publish((s) => {
        const selected = s.selectedCategory;
        if (selected && isInCategory(selected, from)) s.selectedCategory = newPath + selected.slice(from.length);
    });
};
```

  Cancel changes nothing. Link ids do not change, so the link selection and the pins stay.
- [x] `createLinkItem`: editor defaults only for `undefined`, and copy `target`:

```ts
// before                                                         // after
link?.category || defaults.category || ""                         link?.category ?? defaults.category ?? ""
link?.tags?.length ? link.tags : defaults.tags || []              link?.tags ?? defaults.tags ?? []
link?.title || defaults.title || ""                               link?.title ?? defaults.title ?? ""
                                                                  target: link?.target,
```

  `LinkTreeProvider.addItem` passes through unchanged (its only caller, New File, is no longer offered on a link tree).
- [x] `importLinks`: no change before the question.

```ts
const target = opts?.moveExistingToCategory;
let prepared = await this.importer.prepare(items, this.state.get().data.links, target, SCAN_LIMIT);
if (prepared.limitReached) {
    // the question as today; Cancel returns here with nothing changed
    prepared = await this.importer.prepare(items, this.state.get().data.links, target, 0);
}
let moved = 0;
for (const { id, category } of prepared.moves) {
    if (this.collection.moveToCategory(id, category)) moved++;
}
if (prepared.links.length) this.collection.addMany(prepared.links.map((link) => this.createLinkItem(link)));
if (moved || prepared.links.length) this.publish();
```

  Messages:
  1. `prepared.unreadable` not empty: one `"warning"` toast `t("links.foldersNotImported", { names })`, names joined
     with `", "`, at most 5, then `t("menus.andMoreItems", { count })`.
  2. Nothing added and `moved > 0`: `links.movedLinks` (as today).
  3. Nothing added, nothing moved, nothing unreadable: `links.allLinksAlreadyExist`. Not shown when a folder was unreadable.
  4. More than one added: `links.importedLinks` (as today).
- [x] The broken comment block above `imageProxy` is left as it is.

### 6. `editors/link-editor/link-importer.ts`

- [x] `prepare(items, existingLinks, targetCategory?, limit = 100)` returns
  `{ links, moves: { id: string; category: string }[], unreadable: string[], limitReached }`. Remove the
  `onExistingMoved` callback: an existing direct item whose category differs from `targetCategory` goes into `moves`.
  Scanned files that exist already are still only skipped.
- [x] Category of a new link: `targetCategory ?? collectionCategory(item.category)`, so a tree drop (also `""`, "All")
  wins, and a drop on the center list leaves `undefined` for the editor default. Scanned folders use the same rule.

```ts
/** A dragged item's category counts only when it is a collection category, not the folder or URL of a file tree. */
function collectionCategory(category: string | undefined): string | undefined {
    if (!category || fpIsAbsolute(category) || /^[a-z][a-z0-9+.-]+:\/\//i.test(category)) return undefined;
    return category;
}
```

- [x] Direct items: `title: item.title || undefined`, `tags: item.tags?.length ? item.tags : undefined`,
  `imgSrc`, `target: item.target`.
- [x] `scanFolders`: before listing, `if (!fpIsAbsolute(folder.href)) { unreadable.push(folder.title || folder.href);
  continue; }`; the `catch` of `listDirWithTypes` pushes the name the same way. So a category of another collection
  (`Work`) and a `mneme://` folder are named and never read from the disk; the rest is still imported.

### 7. `editors/link-editor/LinkBody.ts` `handleCenterDrop`

```ts
const own = this.model.treeProvider?.sourceUrl;
if (own && linkTrait.getSourceId?.(payload.data) === own) return;   // our own list or tree
```

This covers the center list and the Collections tree of the same collection (both send `sourceUrl`). The same rule as
`sameSource` in `drop-dispatch.ts`. An untitled collection has an empty `sourceUrl`, so it is never taken for another one's
source: a drop between two untitled collections still imports.

### 8. Text for agents and users

- [x] `src/shared/i18n/en/links.ts`:
  `foldersNotImported: { message: "Could not read these folders, so nothing was imported from them: {names}" }`.
  Translations are done by another step (`npm run i18n:check`).
- [x] `scripting/api-wrapper/LinkEditorFacade.ts`: `addLink` passes `{ href: url, title, category }` (no `?? ""`), so an
  omitted value still takes the current filter and an explicit `""` means none. `addLink` summary:
  `"Add a link. An omitted title or category takes the current filter; pass \"\" for none."` Same sentence in the
  `addLink` comment of `api/types/link-editor.d.ts` (`assets/editor-types/link-editor.d.ts` is its build copy).
- [x] `assets/guides/formats/links.md`:
  - "Every field is required unless marked optional": `id`, `category`, `tags` become "recommended"; say that a missing
    `id` (or a repeated one) gets one from Persephone, a missing `category` / `tags` mean `""` / `[]`, and the file is
    written with them only at the next change. Add the optional `target` row.
  - Replace "**Common mistake:** Omitting `tags` or `category` will break the editor..." with that sentence, and narrow
    "valid JSON missing required LinkItem fields renders a broken/empty editor or crashes it" and "include `tags: []` and
    `category: ""`" to match.
- [x] `assets/guides/editors/links.md`, "Collections and actions": dragging a category in the Collections tree asks
  first and moves all its links; a link can be deleted from its menu, a category has no Delete and no New File; a drop
  on "All" puts links at the root; a folder that cannot be read is named and the rest is imported.

## Tests

New file `integration-test/tests/editors/links/link-operations.test.mjs`. The suite is not run as a whole or by area;
only these new tests are run (before and after the fix).

Helpers to add to `tests/editors/links/helpers.mjs` (dialog helpers come from `tests/helpers/sidebar-helpers.mjs`):

- `treeRow(label)`: JS expression that finds, inside `[data-name="link-category-panel"]`, the `[role="treeitem"]` whose
  first text line is exactly `label`. `linkRow(title)`: the `[data-name="link-row"]` containing `title`.
- `rightClick(ctx, target)`: mark the element with `data-test-target` and click the mark with `{ button: "right" }` (the
  `nth` of a screen click does not follow `querySelectorAll`); returns the ids of `menus[0].items`.
- `startDrag(ctx, sourceExpr, items?)` and `dropOn(ctx, targetExpr)`: `window.screen.drag` refuses HTML5 drags, so
  dispatch events with `window.screen.evaluate`. `startDrag` creates `new DataTransfer()`, keeps it in
  `window.__testDrag` with the source, dispatches `dragstart`; when `items` is given, it reads the
  `application/persephone-trait` JSON, replaces `data.items` and writes it back (the nonce stays). `dropOn` dispatches
  `dragenter`, `dragover`, `drop` on the target and `dragend` on the source. A page can be activated between the two.
  Never start a drag on a file-tree row: it starts a real OS drag.
- `saveAndRead(ctx, page)`: wait for `modified` true, focus `[data-name="link-editor-root"]`, press `Control+S`, wait
  for `modified` false, return the parsed file.
- `toastText(ctx)`: text of all `[data-type="notification"]`.

All data is made up (`example.com`).

| # | Test and steps | Failure on the unfixed code |
|---|---|---|
| 1 | **No ids.** File with links First, Second, Third without `id`, `category`, `tags`. Open: `modified` false; switch to Monaco and back: still false and the disk bytes are unchanged (guard). Right-click row Second > `link-delete` > Delete. Save: the file holds First and Third, each with an `id`. | All three links are removed (the question names First). |
| 2 | **Same href.** Links "One" and "Two" with one href (ids `one`, `two`), "Other" in category `Archive`. In the tree right-click "Two", press Escape, focus the tree, press Delete: the question contains "Two"; Cancel. Drag row "Two" onto `Archive`; save: `two` is in `Archive`, `one` at the root. Then right-click "Two" in `Archive` > Delete > Delete; save: `two` gone, `one` there. | The Delete key question names "One". |
| 3 | **Work and Workshop.** Links in `Work` and `Workshop`. Click the tree row `Work`: the list shows only the `Work` link. | The `Workshop` link is listed too. |
| 4 | **Clear image.** Link with `imgSrc` (a small `data:` image) and `target`. Row menu `link-edit`, click `edit-link-img-clear`, `edit-link-save`, save: no `imgSrc` in the file, `target` unchanged. | `imgSrc` is still in the file (the page may not even become modified). |
| 5 | **Menus.** Link in `Work`. Right-click tree row `Work`: the menu ids contain neither `delete` nor `new-file`. Click the row, press Delete: no dialog. Expand `Work`, right-click the link row: `delete` present, `new-file` absent. | The category menu has `delete` and `new-file`. |
| 6 | **Category move.** Links in `Work`, `Work/Sub`, `Archive`; `state.categoryViewMode.Work = "tiles-landscape"`. Click `Work`. Drag `Work` onto `Archive`: the question says "Move 2 links". Cancel: `modified` false, tree unchanged. Drag again, Move: the list still shows the moved links, view mode still Landscape; save: categories `Archive/Work`, `Archive/Work/Sub`, mode under `Archive/Work`. | No question appears. |
| 7 | **Drop on All.** Page A has a link in `Work`; page B has link "New" in category `Elsewhere`. Select `Work` in A, activate B, `startDrag` on B's row, activate A, `dropOn(treeRow("All"))`, save A: "New" has category `""`. | Category is `Work`. |
| 8 | **Cancelled import.** A temporary folder with 101 files. Page A has link X in `Work`. Page B has a row to drag; `startDrag` with items `[X, { title: "bulk", href: folder, isDirectory: true, category: "", tags: [] }]`; drop on A's "All": question "Import Folder"; Cancel: A not modified, X still in `Work`. | X has moved to the root and A is modified. |
| 9 | **Own items and foreign category.** Page A: drag its own list row onto `[data-name="link-editor-center"]`: no notification, not modified. Same for its own tree category row. Then drag page B's tree category `zz-no-such-folder` onto A's "All": a toast contains "Could not read these folders" and the name; A's link count unchanged. | Own row: toast "All items already exist in this collection". |
| 10 | **Center drop keeps data.** Page A with `Work` selected. Page B link "Viewer" with `target: "monaco"` and no category: drop on A's center. Then a second drag with rewritten items: one link whose `category` is an absolute folder path. Save: "Viewer" has `target: "monaco"` and category `Work`; the second link has category `Work`. | `target` is missing and the second category is the disk path. |

In test 9 run the foreign-category part on A's tree, not the center, so the unfixed run also shows its own toast
("All items already exist"). Check that the unfixed run fails at the stated assertion, not in a helper.

### Results on the unfixed code

Run on 2026-12-22. The test names start with `Link operations:`, so `--test "Link operations:"` runs only them.
All 10 fail at the named assertion. The guards of test 1 (loading writes nothing) pass. After the fix (2026-12-22) all 10 pass, including the assertions after the
first failing one; the tests were not changed. `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.

| # | Result | Failure text | After the fix |
|---|---|---|---|
| 1 | fails | `Expected [] toEqual ["First", "Third"]` | passes |
| 2 | fails | `Expected "...delete \"One\"?..." toContain "Two"` | passes |
| 3 | fails | `Expected ["Alpha", "Beta"] toEqual ["Alpha"]` | passes |
| 4 | fails | `imgSrc`: `Expected "data:image/gif;base64,..." toBe ""` | passes |
| 5 | fails | `Expected ["delete", "new-file"] toEqual []` | passes |
| 6 | fails | `No question before the category move` | passes |
| 7 | fails | `Expected {"New": "Work", ...} toEqual {"New": "", ...}` | passes |
| 8 | fails | `Expected true toBe false` (the page is modified) | passes |
| 9 | fails | `Expected "All items already exist in this collection" toBe ""` | passes |
| 10 | fails | `viewerTarget` `(missing)`, `filedCategory` the folder path | passes |

## Concerns (decided)

| Decision | Reason |
|---|---|
| Ids come from a hash of href, title and category, not `randomUUID` | A re-parse (external change, editor switch, the double load in `BrowserBookmarks.init`) keeps the same ids, so selection, row keys and an open edit dialog stay attached. No carry-over code. |
| Normalized ids, categories and tags are written only with the next real change | Loading must not modify a file. Pins made in the app are saved together with the ids they point to. |
| `\` in a category is an ordinary character | The tree and filter already treat it so; only the index split on it. |
| One capability `links` plus `policy.canDeleteItem` | One answer for menus and keys; other providers unchanged. |
| A selection that mixes links and categories offers no Delete | Deleting a category is not offered. |
| An ambiguous href with no picked row makes the Delete key do nothing | Never delete a link the user did not choose; switching tree selection to ids would touch every tree. |
| A drop on a tree target sets the category; a drop on the center list keeps a dragged link's collection category | As today. A file tree's folder path or URL is not a category. |
| A root link of another collection dropped on the center takes the selected category | As today. |
| "Add bookmark" and Edit save what the dialog shows: an empty category, tags or title stays empty | Today the bookmarks filter fills them in although the dialog showed them empty. |
| The facade keeps its defaults for omitted arguments | No change for existing scripts except an explicit `""`. |

## Acceptance criteria

- A file without ids opens unmodified; deleting, editing or pinning one link affects only that link.
- With two links of one href, delete and move act on the one the user chose.
- Selecting `Work` lists only `Work` and its subcategories.
- Clearing an image URL saves; nothing else is cleared.
- A link collection offers no New File and no Delete for a category.
- Moving a category asks with the link count; Cancel changes nothing; the selection and view modes follow.
- A drop on "All" lands at the root; a cancelled import changes nothing; `target` survives; an unreadable folder is named
  and no relative path is read.
- Dropping a collection's own items on its center list does nothing.
- Other tree providers behave as before; `npm run typecheck` and `npm run lint` pass.

## Found, not fixed here

- `BrowserBookmarksModel.showBookmarkDialog` does not give `target` to the dialog, so editing a bookmark from the star
  button clears its target.
- `shared/source-context.ts` and `LinkEditor.selectByHref` match by href, so Next/Random and the panel highlight use the
  first of two links with one href.
- A folder page of a link category (reached only by a `tree-category://` link) still draws a delete button on category
  rows that now does nothing; hiding it needs a per-row rule in `LinksListView` / `LinksTilesView`, which another task
  is changing.

## Files that need no change

- `editors/link-editor/`: `LinksListView.ts`, `LinksTilesView.ts`, `LinksItemsView.ts` (another task), `EditLinkDialog.ts`,
  `EditLinkDialogView.ts`, `link-item-actions.ts`, `link-open.ts`, `PinnedLinksPanelView.ts`, `panels/*`.
- `components/tree-provider/`: `CategoryViewModel.ts`, `provider-tree-store.ts` (another task), `item-crud-actions.ts`,
  `tree-keyboard-actions.ts`, `provider-item-controller.ts`, `tree-drag-source.ts`, `drop-dispatch.ts`,
  `tree-paste-actions.ts`, `TreeProviderView.ts`, `CategoryView.ts`, `href-utils.ts`.
- `content/tree-providers/FileTreeProvider.ts` and the other providers; `api/types/io.tree.d.ts` (`ITreeProvider` keeps
  its members); `editors/browser/*`; `scripting/ai-vision/dialogs/edit-link.ts`.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/editors/link-editor/link-collection.ts` | `parse` normalizes; `isInCategory`, `movedCategoryPath`; `update` clears `imgSrc`; `moveCategory` returns the path |
| `src/renderer/editors/link-editor/LinkTreeProvider.ts` | `links` capability; category test; `renameCategoryPath` through the editor; patch by present keys |
| `src/renderer/editors/link-editor/LinkEditor.ts` | category move question and selection; defaults for `undefined` only; moves after the question; messages |
| `src/renderer/editors/link-editor/linkTypes.ts` | `ILinkSource.moveCategory` |
| `src/renderer/editors/link-editor/link-importer.ts` | returns moves and unreadable folders; category rule; `target` |
| `src/renderer/editors/link-editor/LinkBody.ts` | ignore own drags on the center list |
| `src/renderer/content/tree-providers/tree-provider-capabilities.ts` | `TreeLinkCapability`, `canDeleteItem`, no New File for links |
| `src/renderer/components/tree-provider/delete-actions.ts` | `canDeleteItem`, `removeItem` |
| `src/renderer/components/tree-provider/item-menus.ts` | `canDeleteItem` |
| `src/renderer/components/tree-provider/plural-actions.ts` | `canDeleteItem` |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | move links by item |
| `src/renderer/components/tree-provider/tree-provider-node.ts` | `findNodes` |
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | picked row for a repeated href; `canDeleteItem` |
| `src/renderer/scripting/api-wrapper/LinkEditorFacade.ts` | `addLink` arguments and summary |
| `src/renderer/api/types/link-editor.d.ts` (+ `assets/editor-types/` copy) | `addLink` comment |
| `src/shared/i18n/en/links.ts` | `foldersNotImported` |
| `assets/guides/formats/links.md`, `assets/guides/editors/links.md` | format and actions |
| `integration-test/tests/editors/links/link-operations.test.mjs`, `helpers.mjs` | new tests and helpers |

## Added during the epic review

- `isLinkCategory(provider, item)` (`tree-provider-capabilities.ts`): a category is a directory row without an id. A saved link that
  points to a folder (`isDirectory: true`) is a link, so Delete and drag work on it.
- `ui/link-menus/tree-context-menus.ts`: a category also offered "Open in New Tab" and "Show in File Explorer", because its href
  has no scheme. Only an absolute path gets them. Test 5 checks it (failed before the change, passes after).

## Progress

- [x] Tests written and run on the unfixed code
- [x] Implementation
- [x] New tests pass; typecheck and lint
