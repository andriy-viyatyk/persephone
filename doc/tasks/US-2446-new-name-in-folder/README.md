# US-2446: One owner for a new name in a folder

## Status

**Status:** Implemented, not reviewed
**Priority:** High
**Epic:** [EPIC-253](../../epics/EPIC-253.md)
**Findings:** EDT-B2, EDT-B3 (refactoring EDT-1), decision D2
**Depends on:** US-2444 (dialog focus and Enter rule), US-2445 (parent row). Implement after both and re-read
`InputDialog.ts`, `InputDialogView.ts` and `FileTreeProvider.ts` first: the snippets below are from before those tasks.

## Goal

New File, New Folder and Rename never replace an existing item. A taken or invalid name is refused, the dialog stays
open and shows why.

## Background

### The bugs (confirmed by code trace)

All three actions are in `src/renderer/components/tree-provider/item-crud-actions.ts`. The Explorer tree and the folder
page both reach them through `ProviderItemController` (`provider-item-controller.ts`), so one fix covers both.

| Action | Path today | Result on an existing name |
|--------|------------|----------------------------|
| `createNewFile` | `FileTreeProvider.addItem` -> `writeFileSync(href, "")` | file emptied |
| `createNewFile` | `MnemeTreeProvider.addItem` -> `write` tool (`std::fs::write`) | document emptied |
| `createNewFolder` | `FileTreeProvider.mkdir` -> `mkdirSync(recursive)` | succeeds silently |
| `renameItem` | `FileTreeProvider.rename` -> `app.fs.rename` -> `renameSync` | target file replaced |

Mneme rename already refuses an existing target (`mneme/src/store/mod.rs`, `Store::rename`).

### Providers

| Provider | "Does it exist?" | Name rules | Nested name today |
|----------|------------------|------------|-------------------|
| File | `transfer.stat` (`lstat`; strict) | `validateTransferName` (separators, `.`, `..`; on Windows also forbidden characters, reserved device names, trailing dot or space) | New File refused; New Folder creates the chain; Rename moves the item |
| Board (`ProxyTreeProvider`) | `transfer.stat` (`treeStat`; `stat()` is required of a board) | `isValidTreeEntryName` | New File refused; New Folder / Rename passed to the board |
| Mneme | `stat` is a stub that always says `exists: true` | none | accepted by all three |
| Link collection | `stat` (category key or link href) | none: a "file" is a link, its name may be a URL | not a file path |
| Archive | read only | - | - |

Facts that shape the design:

- Windows resolves `notes.md.` and `NOTES.MD` to `notes.md`. A Mneme write with such a name overwrites the file, so Mneme
  needs the same local name rules and a case-aware lookup.
- Mneme tool failures are protocol errors (`map_err(to_mcp)` in `mneme/src/mcp/server.rs`), so `callTool` throws.
  `mneme-client.ts` needs no change.
- Mneme `tree` lists every file and folder except `.mneme/` (`walk_all`, `walk_dirs`), so it is a complete lookup.
- `FileTreeProvider.list` swallows errors and returns `[]`; `listIncremental` is the strict form.
- `ProxyTreeProvider.statTransferPath` removes the path-to-href mapping of a missing item, and `resolveContentHref` adds
  it back. So the existence check must run **before** `resolveContentHref` (the order below).
- `app.fs.rename` replaces an existing target and is documented for scripts. That contract does not change.

### Nested names

Neither the guides nor a test documents `a/b` in New File or New Folder. The rule keeps everything that works today and
destroys nothing:

- New Folder: a nested name creates the chain; only the last segment must be free.
- New File: nested only on a provider without a `transfer` capability (Mneme), as today.
- Rename: a single segment. A separator is now refused (today it moves the item; drag, Cut and Paste do moves).

## Design

| Rule | Owner |
|------|-------|
| A new name in a folder is valid and free | `resolveNewChild` in `tree-provider-path.ts` (all three actions) |
| Local file name rules | `assertLocalEntryName` in new `content/tree-providers/local-entry-name.ts` (File and Mneme) |
| "Differs only in letter case" | `isCaseOnlyNameChange` in `core/utils/file-path.ts` (`resolveNewChild`, `fs.rename`) |
| The file system refuses to replace | `FileTreeProvider.addItem` (`wx`), `AppFileSystem.rename` option `noReplace` |
| A dialog that stays open on failure | `InputDialogModel.press` |

Existing helpers reused: `treeTransferCapability`, `joinTreeItemPath`, `isIncremental`, `toForwardSlashPath`,
`isValidTreeEntryName`, `fpNormalizeForCompare`, `errMessage`, and the error text pattern of `PasswordDialogView.syncError`.

## Implementation plan

Test first (epic rule): write the tests of the "Tests" section, run them on the unfixed code, record the failure here.

### 1. Messages - `src/shared/i18n/en/menus.ts`

```ts
nameAlreadyExists: { message: "\"{name}\" already exists in this folder." },
invalidName: { message: "\"{name}\" is not a valid name." },
```

`editors.fileOrFolderAlreadyExists` stays for its two other callers (board `createEmptyFile`, page rename).

### 2. `src/renderer/core/utils/file-path.ts`

```ts
/** A rename that changes only letter case: the same item on a case-insensitive file system. */
export function isCaseOnlyNameChange(oldName: string, newName: string): boolean {
    return oldName !== newName && oldName.toLowerCase() === newName.toLowerCase();
}
```

### 3. New `src/renderer/content/tree-providers/local-entry-name.ts`

Move the body of `FileTreeProvider.validateTransferName` into `export function assertLocalEntryName(name: string): void`
(same two checks, same messages). `validateTransferName` is deleted; `transfer.joinChild` and `transfer.validateName`
call the function. `FileTreeProvider` no longer imports `isWindows`.

In `eslint.config.mjs` `platformChecks`, move the `FileTreeProvider.ts` entry (`max: 1`, same reason) to
`local-entry-name.ts`.

### 4. `FileTreeProvider.ts`: the file system refuses too

```ts
// before
async addItem(item) { nodefs.writeFileSync(item.href, ""); ... }
async rename(oldPath, newPath) {
    this.requireInsideRoot(oldPath);          // US-2445
    this.requireInsideRoot(newPath);          // US-2445
    await fs.rename(oldPath, newPath);
}
// after
async addItem(item) {
    try {
        nodefs.writeFileSync(item.href, "", { flag: "wx" });
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        throw new Error(t("menus.nameAlreadyExists", { name: path.basename(item.href) }));
    }
    ...
}
async rename(oldPath, newPath) {
    this.requireInsideRoot(oldPath);          // keep
    this.requireInsideRoot(newPath);          // keep
    await fs.rename(oldPath, newPath, { noReplace: true });
}
```

Keep US-2445's `requireInsideRoot` method and both of its calls in `rename`, and leave `deleteItem` as it wrote it.

`mkdir` stays recursive: a folder that appears in between is left untouched, and a file with that name already makes
`mkdirSync` throw.

### 5. `src/renderer/api/fs.ts`

`rename(oldPath, newPath, options?: { noReplace?: boolean })`. Do not add the option to `api/types/fs.d.ts`: scripts keep
the documented behavior. In the local branch only:

```ts
const moveId = await beginPathMove(oldPath, newPath);
let succeeded = false;
try {
    // Directly before the rename, after the await: nothing else of ours runs in between.
    if (options?.noReplace && oldPath !== newPath) assertRenameTargetFree(oldPath, newPath);
    nodefs.renameSync(oldPath, newPath);
```

```ts
function assertRenameTargetFree(oldPath: string, newPath: string): void {
    try {
        nodefs.lstatSync(newPath);
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
    }
    const newName = path.basename(newPath);
    // Case-only rename: the lookup found the item itself only if no entry has exactly the new spelling.
    if (fpNormalizeForCompare(path.dirname(oldPath)) === fpNormalizeForCompare(path.dirname(newPath))
        && isCaseOnlyNameChange(path.basename(oldPath), newName)
        && !nodefs.readdirSync(path.dirname(newPath)).includes(newName)) return;
    throw new Error(t("menus.nameAlreadyExists", { name: newName }));
}
```

Remaining gap, accepted: Node has no "rename without replace". A file created by another process between the two
synchronous calls is still replaced. A `link` + `unlink` scheme is not used: it fails for folders and on file systems
without hard links, and it changes what the path watcher and `beginPathMove` see.

### 6. `MnemeTreeProvider.ts`

- Add `validateEntryName(name: string): void { assertLocalEntryName(name); }` (the sidecar runs on the same machine).
- Replace the `stat` stub with a strict one that walks the address segment by segment, so that a folder spelled with
  other case is still found:
  - `const [root, ...segments] = toMnemeAddress(path).split("/")`, `current = root`, `isDirectory = true`.
  - Per segment: return `{ exists: false, isDirectory: false }` if `current` is a file. Call
    `mnemeClient.tree(this.requireClient(), current)`; **throw** if it returns null (never read a failure as "free").
  - Match entries with `depth === current.split("/").length` and
    `fpNormalizeForCompare(entry.name) === fpNormalizeForCompare(segment)`; none -> `exists: false`.
  - Continue with `` `${current}/${match.name}` `` and `match.isDir`.
- No exclusive create exists (`WriteParams` has `path` and `content` only), so this is check-then-write. Accepted gap;
  an exclusive `write` in the sidecar is a backlog item.
- `list`, `addItem`, `mkdir`, `rename` are unchanged.

**No caller relied on the "always exists" stub.** After this change `resolveNewChild` is the only caller of
`MnemeTreeProvider.stat`. Checked every `.stat(` and `getNavigationUrlByHref` in `src/renderer`:

| Caller | Which `stat` |
|--------|--------------|
| `PageCollectionWrapper.openFolder` (the only script path to a tree provider) | builds a `FileTreeProvider` |
| `getNavigationUrlByHref` (File, Archive, Link, Board) | their own; Mneme's returns `toMnemeHref(href)` without `stat` |
| `ArchiveEditor` | an `ArchiveTreeProvider` |
| `TransferRun`, `TreeTransfer`, `tree-live-source` | `capability.stat`; Mneme has no `transfer` capability |
| `ContentPipe`, `copy-pipe-content`, `pipe-resource-server`, `registry`, `TextFileIOModel`, board/video readers | content pipes and `IProvider`, not tree providers |
| Session restore, `MnemeRootEditorModel`, `createTreeProvider` | list and navigate only, never `stat` |

Not connected: `stat` throws "Mneme is not connected" (from `requireClient`), and only the dialog sees it, as `error`.
Today the same actions fail with that error from `addItem` / `mkdir` / `rename`.

### 7. `tree-provider-path.ts`: the owner

```ts
export interface NewChildOptions {
    /** The item being renamed; its own case-only change is not a clash. */
    renaming?: { name: string };
    /** `a/b` creates a chain; only the last segment must be free. */
    nested?: boolean;
}

/** The one rule for a new name in a folder: valid, and not taken. Returns the child's provider path. */
export async function resolveNewChild(
    provider: ITreeProvider, directory: string, name: string, options: NewChildOptions = {},
): Promise<string>
```

1. `const transfer = treeTransferCapability(provider)`; `const validate = transfer?.validateName ??
   (provider as ITreeProvider & { validateEntryName?(name: string): void }).validateEntryName?.bind(provider)`.
2. Without `validate` (link collection) the items are not files: `segments = [name]`, no validation.
3. Otherwise, when `nested`: take `provider.pathSemantics.kind === "local" ? toForwardSlashPath(name) : name` (read it
   through `treePathSemantics(provider)`), strip trailing `/`, split on `/`. When not `nested`: `[name]`.
4. Validate each segment; on any throw, throw `new Error(t("menus.invalidName", { name }))`.
5. `path = segments.reduce((folder, segment) => joinTreeItemPath(provider, folder, segment), directory)`.
6. Taken?
   - `renaming && isCaseOnlyNameChange(renaming.name, name)`: list `directory` (`listIncremental` when the path
     semantics are local and `isIncremental(provider)`, else `list`); taken only if an entry has `title === name`.
   - else `(transfer ? (await transfer.stat(path)).stat : await provider.stat(path)).exists`.
7. Taken -> `throw new Error(t("menus.nameAlreadyExists", { name }))`. Else return `path`.

### 8. `InputDialog.ts`: stay open on failure

Add to `InputDialogProps` (internal; `app.ui.input` and `IInputOptions` do not get it):

```ts
/** Work run before this button closes the dialog. A thrown error is shown and the dialog stays open. */
submit?: { button: string; run(value: string, isOpen: () => boolean): Promise<void> };
/** Set by the model. */
error?: string;
busy?: boolean;
```

In `InputDialogModel`:

- A private `closed` flag, set by wrapping `close` in the constructor (`close` is an arrow field of `TDialogModel`).
- `press(buttonId): Promise<boolean>`, the single way a button answers:
  - `running` -> return `false` (double Enter, double click).
  - Build the `InputResult` from the current state (as today).
  - No `submit`, another button, or an empty value without `allowEmpty` -> `return this.close(result)`.
  - Otherwise set `running`, `busy: true`, `error: undefined`; `await submit.run(value, () => !this.closed)`.
  - On throw: if closed, `ui.notify(errMessage(error), "warning")`; else set `error: errMessage(error)`. Return `false`.
  - On success: if closed, return `false`; else `return this.close(result)`. Reset `running` / `busy` in `finally`.
- `setValue`: ignore while `busy`; clear `error`.
- The Enter handling (as US-2444 leaves it) keeps its empty-value guard and calls `press(chosenButtonId)` instead of
  `close(...)`. A Cancel chosen by that rule still just closes.

Cancel and Escape stay usable while busy.

### 9. `InputDialogView.ts` and `scripting/ai-vision/dialogs/input.ts`

- View: add `press` to the local model type; button click calls `void this.model.press(button.id)`.
- View: bind `state.error` to a text element (`createTextElement(error, { color: "error", size: "sm" })`,
  `data-name="input-dialog-error"`) added to and removed from `inputPanel` under the input, as
  `PasswordDialogView.syncError` does.
- View: bind `state.busy`: `readOnly` on the `InputView`, `disabled` on the `submit.button` button.
- Adapter: `click()` must go through `press`, otherwise `dialogs[0].click("Create")` would close without doing the work:
  `return await modelWith<{ press(button: string): Promise<boolean> }>(this.entry).press(selected.id);`
  What the agent gets back: `true` when the dialog closed (success, as `closeWithResult` returns today); `false` when
  the answer was refused, with the dialog still open and `dialogs[0].error` saying why (it can then set a new name and
  click again, or `cancel()`). Existing flows that click Create or Rename with a free name still get `true`, as do
  clicks on dialogs without `submit` (for example the page rename in `shell/tabs`). Update the `click` member summary.
  Add an `error` property (member row: "Why the last answer was refused; the dialog is still open.").

### 10. `item-crud-actions.ts`

Replace `ui.input` with `showInputDialog` (import from `../../api/dialogs/InputDialog`) and do the work inside `submit`.
`newChildHref(provider, path)` now takes the resolved path: `transfer ? transfer.resolveContentHref(path) :
provider.resolveLink(path)`.

```ts
let changed = false;
await showInputDialog({
    message: t("menus.enterFileName"), title: t("menus.newFile"),
    buttons: [DialogButton.create, DialogButton.cancel],
    submit: { button: DialogButton.create, run: async (value, isOpen) => {
        const name = value.trim();
        const path = await resolveNewChild(provider, directory, name, { nested: !treeTransferCapability(provider) });
        if (!isOpen()) return;                       // cancelled while checking
        await addItem({ href: await newChildHref(provider, path), title: name, category: directory, tags: [], isDirectory: false });
        changed = true;
        if (!isOpen()) void context.refresh();       // cancelled while creating
    } },
});
if (changed) await context.refresh();
```

- Call `provider.addItem(...)` / `provider.mkdir(...)` on the provider (keep `this`; the guard at the top stays).
- New Folder: `nested: true`, then `provider.mkdir(path)`.
- Rename: `if (value === item.title || value.trim() === item.title) return;` (closes, nothing renamed; the untrimmed test
  covers a name that already ends in a space). Then `resolveNewChild(provider, item.category, value.trim(),
  { renaming: { name: item.title } })`, `isOpen()` check, `provider.rename(context.getItemPath(item), path)`.
- Errors are no longer caught here: the dialog shows them, including a failed create or rename. An error with an empty
  message needs the old fallback: wrap the body and rethrow `new Error(errMessage(error, t("menus.failedCreateFile")))`
  (`failedCreateFolder`, `failedRename`).

### 11. `tree-drop-actions.ts`: same-tree moves through `provider.rename`

Two places move by `provider.rename` after asking only "move?", so a taken target must be refused. Neither goes through
`FileTreeProvider`, so `noReplace` does not cover them, and a board's `rename` may replace. Use the owner:

1. `moveTreeItemsWithResults` (board drag `move-tree`, and cut/paste within one board tree), inside its `try`:

```ts
// before
const newPath = joinTreeItemPath(provider, target.path, item.title);
// after
const newPath = await resolveNewChild(provider, target.path, item.title);
```

2. `moveItemsInto`, the `provider.rename && remaining.length === 1` branch (Mneme): move the `newPath` line into the
   `try` after the confirmation, as `await resolveNewChild(provider, targetPath, source.title)`.

Both catch blocks already report the message. Moves the user confirmed with **Overwrite** never reach `provider.rename`:
every `confirmOverwriteClashes` caller (`moveFilesInto`, `pasteOsClipboardInto`, the local copy and file import
branches) goes on to `copyPathsInto` / `importFiles`. `copy-files.ts` calls `app.fs.rename` without `noReplace`, so a
confirmed overwrite still works.

### 12. Guides

Add one sentence to `assets/guides/editors/folder.md` (file actions) and
`assets/guides/tabs-and-navigation/file-explorer-and-panels.md` (File operations): a name that exists or is not valid is
refused and the dialog stays open; nothing is overwritten. Run `npm run guides:check`.

## Tests

Extend `integration-test/tests/sidebar/explorer/explorer.test.mjs` with one test, "New File, New Folder and Rename never
replace an existing item", using `openExplorerFixture` with `keep.txt`, `other.txt`, `Case.txt`, `sub/.keep`. Open each
dialog from the tree context menu (Rename also with F2), type the name, press **Enter with no `target`**, and read the
disk with `node:fs`.

| Step | Expected | Without the fix |
|------|----------|-----------------|
| New File `keep.txt` | content unchanged; dialog open; `dialogs[0].error` names `keep.txt` | file is empty, dialog gone |
| then type `fresh.txt`, Enter | error cleared, file created, dialog closed | - |
| New Folder `sub`, then `made` | refused and open; then `made` exists | dialog closes silently |
| Rename `other.txt` to `keep.txt` | both files keep their content; dialog open | `keep.txt` replaced, `other.txt` gone |
| Rename `other.txt`, Enter unchanged | dialog closed, no notification, file in place | - |
| Rename `Case.txt` to `case.txt` | `readdir` returns `case.txt`; Explorer shows `case.txt` | - (guards the case-only rule) |
| Linux only: rename `Case.txt` while `case.txt` exists | refused, both kept | replaced |

The existing test "Explorer context menu creates, renames, and deletes fixture entries" must stay green (success path);
"Explorer keeps native filename separators distinct during rename" covers a backslash name on Linux.

Mneme: add a short block to "Mneme Root browses, searches, and opens a fixture document"
(`integration-test/tests/tools/mneme/mneme.test.mjs`, `requires: ["mneme"]`): New File `MNEME-FIXTURE.md` in `notes` on
Windows (the exact name on Linux) is refused and the document keeps its marker. Run it with `--with mneme` when the
sidecar is available; otherwise record the Mneme path as unverified.

### Test results

- Before the fix (Windows): the Explorer test failed with `Expected "" toBe "Keep me.\n"` (New File emptied `keep.txt`);
  the Mneme block (`--with mneme`) failed with `Expected "" toContain "mneme fixture marker"`.
- After the fix: both pass. Modules `sidebar/explorer`, `editors/folder` and `shell/dialogs`: 35 passed, 0 failed.
  `npm run typecheck`, `npm run lint` and `npm run guides:check` pass.
- Not verified: the Linux-only step of the Explorer test (different file with the other letter case). A double Enter and
  `dialogs[0].click` on a refused answer have no dedicated test step.

## Concerns / decisions

- **Mneme case-only rename** fails on Windows today and still does: `Store::rename` sees the target as existing. It now
  shows that error under the field. Fixing it is a sidecar change (backlog).
- **8.3 short names** need no rule: `lstat` finds them, so they count as taken.
- **Rename with a separator** is now refused (see "Nested names").
- **Link collections** get the existence check only (a duplicate href in that category); no name rules, because a name
  there can be a URL. Whether New File belongs on links is EDT-B7 / EDT-3, not this task.
- **Case-only rename of an open page and the tree row:** the tree keys local rows case-insensitively on Windows. If the
  test shows a stale row or tab title, fix it where the refresh compares titles and record it here.
- Same-tree moves on board and Mneme trees now refuse a taken target (step 11).

## Other places that create or rename by name

| Place | Verdict |
|-------|---------|
| Page tab / text file Rename (`TextFileIOModel.renameFile`, `TextFileModel.promptRename`) | checks first, so no silent loss; refuses a case-only rename on Windows, accepts separators, has a check-to-rename gap. **Backlog** (can call `fs.rename` with `noReplace`) |
| Board create and rename (`board-scaffold.ts`, `board-lifecycle.ts`), tool scaffold | refuse an existing folder. Fine; a case-only board rename is likely refused. **Backlog** |
| Save script to library (`script-library-actions.ts`) | asks before overwrite. Fine; the name is not validated. **Backlog** |
| Themes | saved by id, `rename` changes the display name. Fine |
| Git tree "create branch" | git refuses an existing branch. Fine |
| `MnemeConfigEditorModel` add root | names a root, not a file. Out of scope |
| Link editor add / categories | links, not files (EDT-3) |
| `app.fs.write` / `app.fs.rename` for scripts | documented replace behavior, **keep** |
| Agent call tree | no create or rename member on the Explorer; agents answer these same dialogs (covered by step 9) |

## Acceptance criteria

- [x] New File, New Folder and Rename with a taken name change nothing on disk; the dialog stays open with a message that
      names the item.
- [x] An invalid name is refused the same way; a corrected name then works.
- [ ] Case-only rename works on Windows (verified); on Linux a different file with the other case is not replaced (not run).
- [x] Unchanged name closes the dialog without an error or a rename.
- [x] A double Enter runs the action once; the error clears when the text changes.
- [x] `dialogs[0].click` behaves like the button.
- [x] Other `showInputDialog` callers behave as before.
- [x] Tests failed before the fix (record here) and pass after; `npm run typecheck` and `npm run lint` pass.

## User-visible changes

- A taken or invalid name keeps the dialog open with a message (was: silent overwrite, or a toast).
- Rename no longer moves an item through a typed path.

New English keys: `menus.nameAlreadyExists`, `menus.invalidName` (translate at epic completion).

## Files changed

| File | Change |
|------|--------|
| `src/shared/i18n/en/menus.ts` | two messages |
| `src/renderer/core/utils/file-path.ts` | `isCaseOnlyNameChange` |
| `src/renderer/content/tree-providers/local-entry-name.ts` | new: local name rules |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | uses it; `wx`; `noReplace` |
| `src/renderer/content/tree-providers/MnemeTreeProvider.ts` | real `stat`, `validateEntryName` |
| `src/renderer/api/fs.ts` | `rename` option `noReplace` |
| `src/renderer/components/tree-provider/tree-provider-path.ts` | `resolveNewChild` |
| `src/renderer/components/tree-provider/item-crud-actions.ts` | three actions use it inside `submit` |
| `src/renderer/api/dialogs/InputDialog.ts` | `submit`, `error`, `busy`, `press` |
| `src/renderer/ui/dialogs/InputDialogView.ts` | error line, busy state, `press` |
| `src/renderer/scripting/ai-vision/dialogs/input.ts` | `click` through `press`; `error` |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | two same-tree moves use `resolveNewChild` |
| `eslint.config.mjs` | move one `platformChecks` entry |
| `assets/guides/editors/folder.md`, `assets/guides/tabs-and-navigation/file-explorer-and-panels.md` | one sentence each |
| `integration-test/tests/sidebar/explorer/explorer.test.mjs` | new test |
| `integration-test/tests/tools/mneme/mneme.test.mjs` | short refusal block |

**No change needed:** `provider-item-controller.ts`, `item-menus.ts`, `TreeProviderViewModel.ts`, `CategoryViewModel.ts`,
`ProxyTreeProvider.ts`, `ArchiveTreeProvider.ts`, `LinkTreeProvider.ts`, `TransferRun.ts`,
`api/ui.ts`, `api/types/*.d.ts`, `mneme-client.ts`, `mneme/` (Rust), `TextFileIOModel.ts`.
