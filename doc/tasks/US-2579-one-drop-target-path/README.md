# US-2579: One kind of target path for a drop

Epic: [EPIC-277](../../epics/EPIC-277.md). Findings: EDT2-2 and EDT2-B5 in
[09-editors-tools.md](../../reviews/code-review-2026-12-24/09-editors-tools.md).

## Goal

A drop has one target path, the provider's list path. An import into a Mneme folder works, asks before it replaces a
document, and replaces nothing that the question did not name.

## Background

EDT2-B5 exists today.

- `components/tree-provider/drop-dispatch.ts`, `TreeDropTarget` has `target.path` (list path) and `importCategory`.
  `importCategory` is read only in `executeTraitDropAction`: for `import-links` and for `import-files` of a provider
  that is not a local file system.
- `TreeProviderViewModel.resolveDropTarget` sets `importCategory` to `item.href` for a folder row. For Mneme this is
  `mneme://root/folder`. `importFilesInto` passes it to `confirmOverwriteClashes`, which calls `provider.list`.
- `content/tree-providers/MnemeTreeProvider.ts`, `list` is the only path method without `toMnemeAddress`. The server
  reads `mneme:` as the root name, `list` throws, and nothing is imported. `childDepth` would be wrong too
  (`mneme://root/folder` splits into 4 parts, the address into 2).
- `CategoryViewModel.ts` already passes `importCategory: target.path`.

Two more ways to replace a document without a question, found in `importFiles` of the Mneme provider:

- Two dropped files with one name: the second upload replaces the first one, with no question and no message.
- A link dragged from a link collection is named by its **title** (`api/core-bootstrap.ts`, the `FILE_LINK` accessor of
  links). `importFiles` builds `${folder}/${name}`. A title `sub/keep.md` writes a nested document. A title `keep.md/`
  writes `keep.md`. The question compares the raw title with the listed names, finds no clash, and the document is
  replaced.

Also: `importFiles` stops at the first failure. A dropped OS folder fails in `getBytes` (`EISDIR`), so the files after
it are not imported.

What the Mneme server writes (`mneme/src/store/address.rs`, `resolve.rs`, `replace.rs`): the name as sent. It adds no
extension and renames nothing. It refuses `..`, `:`, a trailing dot or space, and device names. It drops empty segments
and, on Windows, reads `\` as `/`. An existing file keeps its spelling on the disk, and on Windows a name in another
case is the same file. So `hrefCompareKey` in `confirmOverwriteClashes` compares correctly for a plain name.

### List path against today's `importCategory`

`P` is the parent's list path, `N` the name. "New" is `target.path` (`treeItemListPath` for a folder, `item.category`
for a file row, `rootPath` for an empty area).

| Provider | Root row (old / new) | Folder row (old / new) | File row and empty area | Is the value used for an import? |
|---|---|---|---|---|
| File | `rootPath` / `rootPath` | native href / `P/N`, same folder | equal | No: `dropOsFilesInto` already takes `target.path`; no `importLinks` |
| Mneme | `root` / `root` | `mneme://root/…/N` / `root/…/N` | equal | Yes, `importFiles`. This is the fix |
| Link | `""` / `""` | `P/N` / `P/N`, equal (`list` sets `href = prefix + name`) | equal (`category`, root `""`) | Yes, `importFiles` and `importLinks` |
| Archive | equal | archive href / inner path | equal | No: not writable, no drop |
| Board (`ProxyTreeProvider`) | equal | opaque href / `P/N` (the list path) | equal | No: no `importFiles` or `importLinks`; transfers take `target.path` |

A file row never has an empty `category` except in a link tree, where `rootPath` is `""`. So `item.category` and the old
`item.category || rootPath` are equal. Folder page (`CategoryViewModel`): old and new are the same expression.

One row differs and both values are wrong: a link with the saved flag `isDirectory: true` in a link tree (old: the
link's href, new: `category/title`). US-2580 makes such a link a normal row, so the value becomes `item.category`.
Nothing to do here.

### Script callers

No script API gives out a tree provider (`scripting/` exposes only `providerType`, `providerName` and `sourceUrl`), and
a board provider has no `importFiles`. So today no script calls `importFiles`. `list` accepts an href anyway (epic
design): it is the public `ITreeProvider` shape and costs one line. `LinkTreeProvider.importFiles` and
`FileTreeProvider.importFiles` take the same values as before.

## Design

- The rule "a drop has one target path" is owned by `DropTarget` in `tree-drop-actions.ts`.
- `MnemeTreeProvider` owns the rule "one item becomes one document directly in the target folder". It reuses
  `validateEntryName` (`assertLocalEntryName`), `hrefCompareKey` and the message `menus.copyDuplicateName`, as
  `FileTreeProvider.importFiles` does for byte-only items.
- A refused name writes nothing for that item. So the question never has to guess another spelling.

## Implementation plan

- [x] `components/tree-provider/drop-dispatch.ts`
  - `TreeDropTarget`: delete `importCategory`; fix the comment ("target plus the self/descendant guard href").
  - `executeTraitDropAction`: destructure `target: { target }`; call `importLinksInto(provider, action.items, target.path)`
    and `importFilesInto(provider, action.files, target.path)`.
- [x] `components/tree-provider/TreeProviderViewModel.ts`, `resolveDropTarget`:

```ts
/** The tree's drop target rule: the provider list path; a file row lands in its own category. */
private resolveDropTarget = (item: ITreeProviderItem | null): TreeDropTarget => {
    const { provider } = this.props;
    if (!item) return { guardHref: provider.rootPath, target: { path: provider.rootPath, title: provider.displayName } };
    return { guardHref: item.href, target: resolveDropTarget(provider, item) };
};
```

  US-2577 changes other parts of this file first. Find the method by name.
- [x] `components/tree-provider/CategoryViewModel.ts`, `resolveDropTarget` option:
  `return { guardHref: this.dropDirHref(item), target: this.dropTargetFor(item) };`
- [x] `components/tree-provider/tree-drop-actions.ts`: in the `DropTarget` comment, say that every action, imports
  included, gets `path`; remove the sentence about the category-href flavour.
- [x] `content/tree-providers/MnemeTreeProvider.ts`, `list`: first line `const address = toMnemeAddress(path);`, then use
  `address` for the `tree` call, the error text, `childDepth` and `category`.
- [x] Same file, `importFiles` (imports: `hrefCompareKey`, `t`, `errMessage`):

```ts
const client = this.requireClient();
const folder = toMnemeAddress(targetCategory);
const taken = new Set<string>();
const messages: string[] = [];
for (const item of items) {
    const { name } = item;
    try {
        // A separator would write another document than the one the overwrite question compared.
        try { this.validateEntryName(name); } catch { throw new Error(t("menus.invalidName", { name })); }
        const key = hrefCompareKey(name);
        if (taken.has(key)) {
            messages.push(t("menus.copyDuplicateName", { path: item.filePath ?? name, name }));
            continue;
        }
        taken.add(key);
        const bytes = Buffer.from(await item.getBytes());
        await mnemeClient.upload(client, `${folder}/${name}`, bytes.toString("base64"));
    } catch (error) {
        messages.push(`${name}: ${errMessage(error)}`);
    }
}
if (messages.length) throw new Error(messages.join("\n"));
```

  Fix the method comment: the target is a list path; a script may pass an href.

No new message. No script-facing type changes (`io.tree.d.ts` already says `targetCategory`). No bridge change.

## Tests

New module `integration-test/tests/tools/mneme/import.test.mjs`, `requires: ["mneme"]`, using `withRoot` and
`openRootPage` (`tools/mneme/helpers.mjs`, the isolated test Mneme on port 17700) and `dropOsFiles`
(`helpers/sidebar-helpers.mjs`). `dropOsFiles` works on any `tree-provider-view`, so also on the Mneme tree, with no
native drag, dialog or clipboard. Source files are under `ctx.fixture("e277/…")`, outside the root. Read results from
the disk. Write the tests first and run them on the unfixed code.

1. **"Files dropped on a Mneme folder are imported after the overwrite question"**
   - Seed `docs/notes.md` = `old`; sources `src/notes.md` = `new`, `src/extra.md` = `extra`.
   - Drop both on the row `docs`. Wait for a dialog that names `notes.md` and says "overwritten". Cancel.
     Assert: `notes.md` is `old`, `extra.md` does not exist.
   - Drop again, click Overwrite. Assert: `docs/notes.md` = `new`, `docs/extra.md` = `extra`.
   - Unfixed: no dialog; the alert "Mneme could not list" appears.
2. **"One drop of equal names and a folder keeps the first file and imports the rest"**
   - Sources `a/same.md` = `a`, `b/same.md` = `b`, folder `pack/` with one file, `c/last.md`.
   - Drop `[a/same.md, b/same.md, pack, c/last.md]` on the root row.
   - Assert: `same.md` = `a`, `last.md` exists, no `pack` in the root, an alert contains "also named" and `pack`.
   - Unfixed: `same.md` is `b`, and `last.md` is missing because the loop stops at the folder.
3. **"A link whose title has a slash does not replace a document"**
   - Seed `sub/keep.md` = `keep` and `refs.link.json` in the root, with one link: title `sub/keep.md`, href a source
     file with `new`.
   - Open the root page and click `refs.link.json` in the tree (the Mneme tree stays beside the link editor).
   - With `window.screen.evaluate`, dispatch `dragstart` on the link row, then `dragenter`, `dragover`, `drop` on the
     Mneme root row with the same `DataTransfer`, then `dragend` (the pattern of `helpers/tab-drag.mjs`).
   - Assert: an alert says that the name is not valid, and `sub/keep.md` is still `keep`.
   - Unfixed: `sub/keep.md` is `new`, with no question.
   - The steps of this test were read from the code, not run. If the tree does not stay beside the link editor, put a
     link page and the Mneme root page side by side (grouped pages) instead.

Not reached by a test: `list` with an href and `importFiles` with an href from a script (no script gets a provider).
Link trees, File and board drops keep their values (table above). The existing drop tests in
`sidebar/explorer/explorer.test.mjs` cover File. No unit tests.

## Concerns

- **A folder dropped on a Mneme tree is still not imported.** It never was. Now it gives one report line (the raw
  `EISDIR` text) and the other files arrive. Recursive import would be a new feature. If a folder of the same name
  exists, the question names it first; nothing is replaced afterwards.
- **A link title without an extension** becomes a document without an extension, as today. Not changed.
- **Link titles with `/`** are now refused for a Mneme import. Before, they made sub-folders by accident.
- **Windows 8.3 short names** as dropped names are not compared with long names. Accepted: not reachable in normal use.
- **`copyDuplicateName`** says "was left where it is". This fits an import too, and File import already uses it.

### Separate small item: "will be overwritten" for folders (decision needed, not in the plan above)

Report 09 (small items): when a folder meets a folder of the same name, the two are merged (`api/copy-files.ts`,
`copyEntry`): nothing in the target is removed, files with the same names inside are replaced. The question says
"will be overwritten", and for an OS drop it even calls the folder a "file".

A correct small fix costs:

- `local-file-actions.ts` only, about 20 lines: `transferLocalFiles` passes the names of ready items with
  `isDirectory`; `confirmOverwriteClashes` treats a clash as a merge when the source and the listed item are both
  folders, and builds the text from two parts (files to overwrite, folders to merge). Title and buttons stay.
- One new plural message `menus.mergeFolders` ("{count} folder(s) already exist here and will be merged; files with the
  same names inside will be replaced:\n{names}"), 17 packs.
- `confirmOverwriteClashes` callers: only `transferLocalFiles` needs the new argument. `importFilesInto` imports no
  folder.
- Tests: two tests in `explorer.test.mjs` wait for "overwritten" on a folder clash (`src2`, `src`) and must wait for
  "merged". One new assertion can live in the first of them.

A text-only change of the two existing messages would be wrong for plain files, so it is not proposed.

## Acceptance criteria

- [x] `importCategory` does not exist in `src/`.
- [x] A file dropped on a Mneme folder row is imported; an existing document is replaced only after the question.
- [x] One drop never replaces a document that it wrote itself, or one in another folder than the target.
- [x] A failure of one item does not stop the others, and the report names it.
- [x] `MnemeTreeProvider.list` gives the same result for an address and for its `mneme://` href.
- [x] `npm run typecheck`, `npm run lint`, the three new tests (0 skipped) and a smoke drop pass.

## Test results

| Test | Unfixed | Fixed |
|------|---------|-------|
| Files dropped on a Mneme folder are imported after the overwrite question | failed: alert `unknown root 'mneme:'`, no question | passed |
| One drop of equal names and a folder keeps the first file and imports the rest | failed: `same.md` is `b` | passed |
| A link whose title has a slash does not replace a document | failed: `sub/keep.md` is `new` | passed |
| `sidebar/explorer` "Moving two files with one name keeps both" (existing, File drop) | not run | passed |

No test was skipped. The drops of the new tests are the smoke drop. `npm run typecheck` and `npm run lint` pass.

## Deviations

- Test 3 keeps the link collection outside the root, on a page grouped beside the Mneme root page (the fallback of the
  test step). The in-root steps would also work: there the drag has to start on the `link-row` with `draggable="true"`,
  because the first two `link-row` elements are not draggable.

## Files changed

| File (under `src/renderer/` unless given) | Change |
|------|--------|
| `components/tree-provider/drop-dispatch.ts` | Remove `importCategory`; imports get `target.path` |
| `components/tree-provider/TreeProviderViewModel.ts` | `resolveDropTarget` returns two fields |
| `components/tree-provider/CategoryViewModel.ts` | Same, in the `resolveDropTarget` option |
| `components/tree-provider/tree-drop-actions.ts` | Comment only |
| `content/tree-providers/MnemeTreeProvider.ts` | `list` takes an address or href; `importFiles` checks names, reports per item |
| `integration-test/tests/tools/mneme/import.test.mjs` (repository root) | New, three tests |

## Files that need no change

`content/mneme-link.ts`, `content/tree-providers/` (`FileTreeProvider`, `ArchiveTreeProvider`, `ProxyTreeProvider`),
`editors/link-editor/LinkTreeProvider.ts`, `provider-item-controller.ts`, `local-file-actions.ts` (unless the merge text
is chosen), `api/types/io.tree.d.ts`, `assets/editor-types/`, `src/shared/i18n/en/`, the `mneme/` crate.
