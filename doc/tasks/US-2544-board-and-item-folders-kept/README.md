# US-2544: Board and catalog item folders are kept until they may go

**Status:** Done
**Epic:** [EPIC-270](../../epics/EPIC-270.md)
**Findings:** CAT2-B6, CAT2-B10 ([report](../../reviews/code-review-2026-12-24/03-catalogs-tools.md)), decision D2

## Goal

Replacing an unrecorded folder from Board Info keeps the old folder until the new board is in place. Removing a toolset
or site extension that was published from its own folder only removes the registration; the folder stays.

## Background

### A. Board Info replace (CAT2-B6)

`BoardVersionInstaller.installLatest` (`src/renderer/api/boards/board-version-install.ts`) asks, then runs
`fs.removeDir(root, true)` before `installGitBoardRelease` (`board-git-install.ts`) or `downloadZipBoard`
(`board-install.ts`). A failed download loses the folder.

What each worker leaves at `root` when it fails:

| Worker | Failure | Left at `root` |
|---|---|---|
| `downloadZipBoard` | download, cancel, checksum, extract, manifest, conflict | nothing (it works in `.<id>.staging-<uuid>`) |
| `downloadZipBoard` | record write | nothing (removes the folder it created) |
| `installGitBoardRelease` | main `boardCheckoutService.install` (`src/main/board-catalog/board-checkout.ts`) | usually nothing (`cleanupCreatedInstall`); a partial checkout can leave files or an empty folder |
| `installGitBoardRelease` | any step after `api.installGitBoard` (commit, manifest, tag, conflict, record) | the whole checkout, with no record |
| `installGitBoardRelease` | `afterInstalledBoardChanged` after the record | a complete recorded install, but the call throws |

The last two rows would block putting the old folder back, so the Git worker must be fixed too (step A2).

Other facts:

- `removeOldBackups` (`board-install.ts`) silently deletes every `.<id>.old-<uuid>` folder beside a complete board. A
  replaced folder here is one the app did not make; if it cannot be put back it must not have that name.
- Board trust is stored by root. Today a trusted folder that is replaced leaves its trust on the path.
- A trusted old folder can have open board pages and a running module service (`api.stopModuleService(root)`).
- `installedBoardConflictMessage` checks the id only. A record of another board whose root is `<dir>/<id>` (a renamed
  board) is not noticed.
- Only Board Info passes `confirmReplaceFolder`; `app.boards.downloadPublished` refuses an existing folder.

### B. Remove of a published item (CAT2-B10)

- `CatalogPublishKindService.publish` (`src/main/catalog/catalog-publish-kind-service.ts`, `policy.link`) writes an
  install record whose `root` is the author's folder, with `ref: { kind: "branch" }`. A publish as pull request (or a
  refused push) writes **no** record.
- `release` writes `{ ...record, ref: { kind: "release" } }`, so a published record loses the `branch` ref.
- `CatalogInstallService.install` always writes `ref.kind === "release"` and only into `catalogInstallKinds[kind].itemRoot(id)`
  (`<data>/tools/<id>`, or the bound site extensions folder) where nothing existed. `update` accepts release refs only.
  So a `branch` record was certainly published in place.
- `update`, `revert`, `release`, `followFolder` carry a record on with a spread, so a new field travels with it.
  `detach` / `removeSource` forget records; `reconcile` drops records of deleted folders.
- `removeRecorded` (`catalog-install-service.ts`) deletes the record's folder.
- In-place publishing that writes a record was released in **v5.0.25** (renderer records, `installedToolsets.json` /
  `installedSiteExtensions.json`). Records without the new field therefore exist, and they may be published ones,
  including published-then-released ones with a `release` ref.
- File tolerance: `parseRecord` (`catalog-install-store.ts`) returns the entry as it is, extra fields included.
  v5.0.25 `isInstalledRecord` checks only known fields, keeps the object, and writes it back with a spread. So the new
  field is safe in both directions.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | Replaced folder name is `.<id>.replaced-<uuid>`, not `.old-` as the epic writes | `removeOldBackups` would later delete the user's only copy without a word. A version switch keeps `.old-`. |
| 2 | ZIP route moves the old folder only when the new one is extracted; Git route moves it before the checkout | ZIP has a staging folder. Git checks out into `root` (its index is keyed by the path). |
| 3 | App quit in the middle: nothing is recovered automatically | The old folder stays as `.replaced-<uuid>` and nothing deletes it. |
| 4 | After a successful replace the old trust of the path is removed | An install trusts nothing; the trust was given to the old files. After a failure trust is untouched. |
| 5 | A folder that holds a recorded install is refused (`board.gitTargetFolderExists`) | Replacing it would delete another installed board. |
| 6 | Record field `origin?: "installed" \| "published"` | Positive values for both, so "absent" means "written before this change". The parser does not validate it: an unknown value keeps the folder. |
| 7 | `publish` always writes `"published"`, also over an existing record; `install` writes `"installed"`; `release` keeps what is there | D2: the folder was published in place. Releasing an installed item does not change who made the folder. |
| 8 | A record without `origin` and with a `branch` ref is stamped `"published"` when the file is read | Certain (see Background), and a later release would erase the clue. |
| 9 | Old toolset record, `release` ref: outside `<data>/tools` → keep; inside → delete | Installs only go inside. |
| 10 | Old site extension record, `release` ref: keep | Installed and authored extensions share one folder. Keeping costs one more click (the local card removes it); deleting an author's folder cannot be undone. |
| 11 | Main deletes only when the caller confirmed deletion **and** main's own record allows it | The user's answer and the rule must both say delete; a change between question and removal can only keep more. |
| 12 | A kept folder keeps its trust revoked | "Unregister": record and trust go, files stay. |
| 13 | The local (unrecorded) site extension question also names the path and says "permanently" | It shares `askSiteExtensionRemoval` and deletes a folder too. |

## Implementation plan

### A. Board folders

Owner of "folder aside, work, delete or restore": `src/renderer/api/boards/board-install.ts`, beside
`renameReleasedFolder` and `removeBackup`, which it reuses.

- [x] **A1. `board-install.ts`: the primitives.**

```ts
/** A folder moved out of the way while another takes its place. */
export async function moveFolderAside(root: string, aside: string) {
    assertContained(fpDirname(root), aside);
    await api.stopModuleService(root); // a service holds the folder as its cwd
    await renameReleasedFolder(root, aside);
    return {
        restore: () => renameReleasedFolder(aside, root),
        discard: () => removeBackup(aside), // background; a failure only leaves the folder
    };
}

/** Replace the folder at `root` with what `work` puts there. `work` failing puts the old folder back. */
export async function replaceFolder<T>(root: string, id: string, work: () => Promise<T>): Promise<T> {
    const aside = fpJoin(fpDirname(root), `.${id}.replaced-${newInstallId()}`);
    let old: Awaited<ReturnType<typeof moveFolderAside>>;
    try { old = await moveFolderAside(root, aside); }
    catch (error) { throw new Error(t("board.failedMoveExistingFolder", { path: root, error: errMessage(error) }), { cause: error }); }
    let result: T;
    try { result = await work(); }
    catch (error) {
        try {
            await removeIfEmpty(root);   // exists and listDirWithTypes is empty → removeDir
            await old.restore();
        } catch {
            throw new Error(t("board.folderRestoreFailed", { error: errMessage(error), path: root, backup: aside }), { cause: error });
        }
        throw error;
    }
    old.discard();
    return result;
}
```

  A non-empty leftover at `root` is never deleted: the restore fails and the message names both folders.

- [x] **A2. `board-git-install.ts` `installGitBoardRelease`: leave nothing behind.** Wrap everything from the result
  checks to `boardInstallRegistry.record(entry)` in `try/catch`. On error: `await fs.removeDir(args.root, true)` (the
  folder main has just created), `api.dropGitBoardIndex({ sourceKey, boardId, root })` best effort, rethrow. Cleanup
  errors are logged and do not replace the first error. After the record, catch `afterInstalledBoardChanged` and log it
  with `console.warn`: the install has happened.
- [x] **A3. `board-install.ts` `downloadZipBoard`.** New last parameter
  `replace?: (place: () => Promise<void>) => Promise<void>`. With it, the early `fs.exists(root)` refusal is skipped.
  The final step becomes:

```ts
const place = async () => {
    await renameReleasedFolder(staging, root);
    try { await boardInstallRegistry.record({ ... }); }
    catch (error) { await fs.removeDir(root, true); throw error; }
};
if (replace && await fs.exists(root)) await replace(place);
else {
    if (await fs.exists(root)) throw new Error(`Target folder already exists: ${root}`);
    await place();
}
```

- [x] **A4. `board-install.ts` `installVersion`** uses `moveFolderAside(root, backupDir)` inside its `recordWithFiles`
  callbacks; `recordWithFiles` is unchanged. Remove its own `api.stopModuleService(root)` call.

```ts
let old: Awaited<ReturnType<typeof moveFolderAside>>;
apply: async () => {
    old = await moveFolderAside(root, backupDir);
    try { await fs.rename(stagingDir, root); }
    catch (error) { await old.restore(); throw error; }
},
undo: async () => { await renameReleasedFolder(root, stagingDir); await old.restore(); },
// after success:
old!.discard();   // ! : apply ran, or recordWithFiles threw
```

  `removeOldBackups` and its pattern stay as they are.
- [x] **A5. `board-lifecycle.ts`:** two public methods on `BoardLifecycle`:
  - `releaseForReplace(root)` → `this.release(root, "updating", false)` (busy refusal, "Close board & continue").
  - `forgetReplaced(root)` → `boardRegistry.load()`, `boardRegistry.untrust(root)`, `invalidateBoardDisplayText(root)`;
    catch and `ui.notify(errMessage(error), "warning")`.

  Make `isIdle` public.
- [x] **A6. `board-version-install.ts` `installLatest`.** Before:

```ts
if (!await options.confirmReplaceFolder(root)) return undefined;
await this.recheck(entry);
try { await fs.removeDir(root, true); }
catch (error) { throw new Error(errMessage(error, t("board.failedDeleteExistingFolder")), { cause: error }); }
replaced = true;
```

  After:

```ts
if (boardInstallRegistry.getByRoot(root)) throw new Error(t("board.gitTargetFolderExists", { path: root }));
if (!await options.confirmReplaceFolder(root)) return undefined;
if (!await boardLifecycle.releaseForReplace(root)) return undefined;
replace = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!boardLifecycle.isIdle(root)) throw new Error("Board was reopened during the update — aborted (nothing changed).");
    const result = await replaceFolder(root, entry.id, work);
    await boardLifecycle.forgetReplaced(root);
    return result;
};
```

  `recheck(entry)` then runs once, on both paths. The Git `work` is `replace ? replace(install) : install()`; the ZIP
  `work` is `downloadZipBoard(entry, dir, options.installId, replace)`. `installedBoardConflictMessage` has already
  loaded the registry. `track` / progress stay around `work`. Cancel exists only during the ZIP download, before the old
  folder moves.
- [x] **A7.** `BoardInfoInstallModel` needs no change: the errors reach `setInstallUi` through `gitBoardErrorMessage`.

### B. Catalog items

- [x] **B1. `src/shared/catalog/catalog-install.ts`** owns the field and the rule.

```ts
export type CatalogInstallOrigin = "installed" | "published";
// CatalogInstallRecord:
origin?: CatalogInstallOrigin;

export type CatalogFolderRemoval = "delete" | "keep-published" | "keep-unknown";

/** What removing an item does with its folder. `toolsFolder` is where toolset installs go. */
export function catalogFolderRemoval(record: CatalogInstallRecord, toolsFolder: string): CatalogFolderRemoval {
    if (record.origin === "installed") return "delete";
    if (record.origin === "published") return "keep-published";
    if (record.origin !== undefined) return "keep-unknown";
    if (record.ref.kind === "branch") return "keep-published";
    if (record.kind !== "toolset") return "keep-unknown";
    const root = resolvedPathCompareKey(record.root);
    return root.slice(0, root.lastIndexOf("/")) === resolvedPathCompareKey(toolsFolder) ? "delete" : "keep-published";
}
```

  Add `&& a.origin === b.origin` to `sameCatalogInstall`.
- [x] **B2. `src/main/catalog/catalog-install-store.ts` `upgradeRecord`:** after the `tag` upgrade, a record that
  `parseRecord` accepts, has no `origin` and has `ref.kind === "branch"` gets `origin: "published"`. `read` already
  saves changed entries.
- [x] **B3. Writers.** `catalog-publish-kind-service.ts` `policy.link` in `publish`: add `origin: "published"` to the
  record. `catalog-install-service.ts` `install`: add `origin: "installed"`. Nothing else.
- [x] **B4. Main removal.** `src/ipc/contracts/boards.ts`: `uninstallCatalogItem` takes
  `CatalogItemKey & { commit: string; deleteFolder: boolean }`; timeout note: "Waits for in-flight operations and may
  remove the item folder." `CatalogInstallService.uninstall` passes `deleteFolder` to `removeRecorded`:

```ts
const remove = request.deleteFolder === true
    && catalogFolderRemoval(record, path.join(getDataFolder(), "tools")) === "delete";
if (remove && await assertSafeItemRoot(target.root, id) === "present") {
    await fs.rm(target.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
```

  Record removal, `dropIndex` and `forgetUndo` run in both cases.
- [x] **B5. `src/renderer/api/catalog/catalog-item-lifecycle.ts` `uninstall`:**

```ts
const removal = catalogFolderRemoval(record, await fs.resolveDataPath("tools"));
if (!(await this.policy.confirmRemove(record, removal))) ...
await api.uninstallCatalogItem({ kind: this.kind, id, commit: record.commit, deleteFolder: removal === "delete" });
...
return { removed: true, id, revokedTrust, folderKept: removal !== "delete" };
```

  `catalog-item-kind.ts`: `confirmRemove(record, removal: CatalogFolderRemoval)`; `CatalogRemoveResult` success gets
  `folderKept: boolean`.
- [x] **B6. `toolset-catalog-item.ts` `confirmRemove`.** Message and button by `removal`:

| `removal` | Message | Button | `.env` |
|---|---|---|---|
| `delete` | `tools.toolsetCatalogRemoveConfirmation` `{ name, path: record.root }` + warning when `.env` exists | `DialogButton.delete` | checked and re-checked as today |
| `keep-published` | `tools.catalogRemoveKeepPublished` `{ name, path }` | `DialogButton.remove` | not read, no warning |
| `keep-unknown` | `tools.catalogRemoveKeepUnknown` `{ name, path }` | `DialogButton.remove` | not read, no warning |

  The record and trust re-checks after the dialog stay for all three. Title stays `tools.toolsetCatalogRemoveTitle`.
- [x] **B7. `site-extension-catalog-item.ts`:** `askSiteExtensionRemoval(name, folder, removal)` picks
  `api.removeSiteExtensionConfirmation` `{ name, path }` + Delete, or one of the two `tools.catalogRemoveKeep*` keys +
  Remove. Title stays `api.removeSiteExtensionTitle`. `confirmRemove(record, removal)` passes `record.root`.
- [x] **B8. `src/renderer/api/site-extensions/site-extension-management.ts`:** the local path calls
  `askSiteExtensionRemoval(name, folder, "delete")`. The catalog path returns
  `{ removed: result.folderKept ? false : stat.exists, revokedTrust: result.revokedTrust, ...(result.folderKept ? { folderKept: true } : {}) }`.
- [x] **B9. Result types.** `api/types/site-extensions.d.ts`: `folderKept?: boolean` ("The registration was removed and
  the folder kept."); comment of `remove`: "Ask, then remove the extension and its trust grant; a folder published from
  this computer stays." `assets/editor-types/site-extensions.d.ts` is the copy the Vite plugin makes; keep it in step.
  `api/tools/toolset-catalog.ts`: `ToolsetCatalogRemoveResult` success gets `folderKept?: boolean`, set only when true.
- [x] **B10. `call` descriptors.**
  - `scripting/ai-vision/namespaces/catalog.ts`, toolset `uninstall`: summary "Remove an installed catalog toolset after
    confirmation."; help "The user must confirm. An installed toolset's folder is deleted permanently, with its .env. A
    folder published from this computer stays and only the registration goes; the result then has folderKept: true.";
    caution "may permanently delete the toolset folder and local .env".
  - `namespaces/site-extensions.ts`, `remove`: summary "Remove an extension and revoke its trust, after the user
    confirms."; caution "blocks on the user; may delete files permanently (a folder published from this computer stays)".

### C. Messages

`src/shared/i18n/en/board.ts`:

| Key | Text |
|---|---|
| `folderWillBeDeleted` (changed) | `The folder "{path}" already exists and will be replaced. It is deleted only after the new board is installed. Continue?` |
| `failedMoveExistingFolder` (new) | `The existing folder "{path}" could not be moved aside, so nothing was changed: {error}` |
| `folderRestoreFailed` (new) | `The install failed ({error}) and the old folder could not be put back at "{path}". Its files are in "{backup}".` |
| `failedDeleteExistingFolder` | removed (also from every language pack) |

`src/shared/i18n/en/api.ts`:

| Key | Text |
|---|---|
| `removeSiteExtensionConfirmation` (changed) | `Permanently delete site extension "{name}" and its folder "{path}"?` |

`src/shared/i18n/en/tools.ts`:

| Key | Text |
|---|---|
| `toolsetCatalogRemoveConfirmation` (changed) | `Permanently delete {name} and its folder "{path}"?` |
| `catalogRemoveKeepPublished` (new) | `Remove "{name}"? Only the registration is removed. Its folder was published from this computer, so it stays: {path}` |
| `catalogRemoveKeepUnknown` (new) | `Remove "{name}"? Persephone cannot tell whether this folder was installed or made on this computer, so only the registration is removed and the folder stays: {path}` |

`toolsetCatalogRemoveEnvWarning` is unchanged. The language packs follow at completion
([task-completion.md](../../standards/task-completion.md#translations-at-completion)).

### D. Documentation (at completion)

- `assets/guides/catalog-repositories.md`, "Update and remove": replace the sentence "asks first, then deletes the
  item's folder and its trust, also for an item you published from your own folder" with: an installed item's folder is
  deleted permanently; an item published from this computer is only unregistered and its folder stays; the question
  says which. An older site extension install whose origin is unknown also stays, and its local card then deletes it.
  Also: a removed toolset must be registered again to be published again, and publishing changed files over an already
  published entry is refused ("occupied").
- `assets/guides/agents/site-extensions.md`: `remove(id)` returns `{ removed, revokedTrust, folderKept? }`.
- `assets/guides/whats-new.md`: one bug-fix entry for both.

## Concerns (decided, recorded)

- **Pull-request publish** writes no record, so the item stays local: a toolset's Remove only unregisters; a site
  extension's × deletes, with the path and "Permanently" in the question. The same holds after the repository of a
  published item is removed (records are forgotten).
- **Publishing again after removal** works when the files equal the published ones (`publishCatalog` links them).
  Changed files are refused as "occupied" because there is no record to release from. This is how publishing already
  behaves without a record and is not changed here.
- **Boards have the same outcome, by another code path, and are not fixed here.** `publishLocalGitBoard`
  (`board-git-publish.ts`) records the author's own folder as an install; Board Info then offers **Uninstall**, and
  `boardLifecycle.uninstall` → `delete` removes the folder (the question says "permanently", names no path). D2 names
  toolsets and extensions only; it needs its own task.
- Another window can hold the old board folder open; the move then fails and nothing changes.

## Tests

Run on the changed code on 2026-12-24: all new, rewritten and extended tests passed, 0 skipped, also the existing "a ZIP update whose backup cannot be deleted".

**Baseline (before the source change):** all new, rewritten and extended tests failed on the unfixed code for the
predicted reason, the Git replace test included (the folder was gone). Not yet run on the changed code.

Only folders in the test profile and local fixture remotes. Run each new or rewritten test alone.

### New: `integration-test/tests/boards/catalog/board-replace-folder.test.mjs`

Each test creates `<dir>/<id>/mine.txt` under `ctx.fixture`, calls `app.boards.installPublished(id, { dir })` without
awaiting, clicks `[data-name="board-info-download"]`, and answers "Folder already exists" with "Delete & continue" (as
the Board Info test in `catalog.test.mjs` does). Cleanup closes the page, uninstalls and removes `dir`.

| Test | Expects | Today |
|---|---|---|
| ZIP, `us2095-bad-sha` (checksum fails) `[launch]` | the match shows `installState: "error"`; `mine.txt` intact; `dir` lists only `us2095-bad-sha` | the folder is gone |
| ZIP, `us2095-versioned` success `[launch]` | manifest installed, `mine.txt` gone, no `.replaced-*` folder left (`waitFor`), record present, board not trusted | passes; guards the new path (trust part: register the old folder first, which fails today) |
| Git source, bare remote renamed away after the catalog refresh, so the checkout cannot fetch `[launch, git]` | error state, `mine.txt` intact, no record, no `.replaced-*` | the folder is gone |
| Folder that cannot be moved (`denyAccess` on the folder `(DE)` and on `dir` `(DC)`) `[launch, windows]` | error text contains "could not be moved aside"; `mine.txt` intact; nothing downloaded into `root` | files are deleted or the message differs |

The Git test relies on the catalog clone fetching blobs on demand; confirm that when writing it (the install must fail at
the checkout, after the old folder moved).

For the trust check, `trustFixtureBoard` on an old folder that has a manifest, then assert the replaced board is not
trusted. The restore-failure message has no test: it needs a failure between two renames that the suite cannot cause.
`a ZIP update whose backup cannot be deleted still records the new version` (`board-install-failures.test.mjs`) covers
the changed `installVersion`; run it (`[windows]`) without rewriting.

### Catalog items

`integration-test/tests/helpers/catalog-items.mjs` needs no change.

| File | Test | Change | Why it fails today |
|---|---|---|---|
| `tools/catalog/install-record.test.mjs` | "a toolset published in place outside the tools folder is removed …" (**rewrite**) | the dialog message contains `root` and "stays"; answer "Remove"; `root` and its files exist; record, trust line and pin gone | button is "Delete", folder deleted |
| `tools/catalog/publish-release.test.mjs` | publish-and-release test, last step (**rewrite**) | after publish, release and update the record still has `origin: "published"`; Remove keeps `root` | folder deleted |
| `tools/catalog/install-record.test.mjs` | new: record written by an older version | publish in place, delete `origin` from the record in the file, `ctx.restartApp()`; `waitRecord` shows `origin: "published"`; remove keeps the folder. Second item: an installed toolset with `origin` deleted is still deleted | folder deleted; no field |
| `browser/site-extensions/catalog-publish.test.mjs` | publish-and-release test, new last step | `siteExtensions.remove(id)`: "Remove"; result has `folderKept: true`, `removed: false`; folder exists; record gone; the card is listed, untrusted | folder deleted |
| `browser/site-extensions/catalog-install.test.mjs` | "confirmed install … and uninstalls" (**extend**) | the question contains "Permanently" and the folder path; folder deleted | message has neither |
| `browser/site-extensions/catalog-install.test.mjs` | new: installed record without `origin` | delete the field, restart, remove: folder stays; then × / `remove` on the local card shows the path and deletes it | first removal deletes |
| `tools/catalog/catalog-install.test.mjs` | existing install/uninstall test (**extend**) | the question contains "Permanently", `root` and the `.env` warning | message has no path |

Other removals in the existing catalog tests are of installed items: title and "Delete" stay.

## Acceptance criteria

- [x] A failed or cancelled Board Info replace leaves the old folder, its files and its trust as they were.
- [x] A successful replace leaves no old folder, and the new board is not trusted.
- [x] A folder that could not be put back keeps a name that nothing deletes, and the message names it.
- [x] Removing an item published in place keeps the folder; record and trust are gone.
- [x] Removing an installed item deletes the folder after a question with the full path and "Permanently".
- [x] Old records follow decisions 8-10.
- [x] `npm run typecheck`, `npm run lint` pass; the new and rewritten tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/boards/board-install.ts` | `moveFolderAside`, `replaceFolder`; ZIP and version switch use them |
| `src/renderer/api/boards/board-git-install.ts` | no leftover after a failed install |
| `src/renderer/api/boards/board-version-install.ts` | replace instead of delete |
| `src/renderer/api/boards/board-lifecycle.ts` | `releaseForReplace`, `forgetReplaced`, public `isIdle` |
| `src/shared/catalog/catalog-install.ts` | `origin`, `catalogFolderRemoval`, `sameCatalogInstall` |
| `src/main/catalog/catalog-install-store.ts` | stamp old published records |
| `src/main/catalog/catalog-publish-kind-service.ts` | `origin: "published"` |
| `src/main/catalog/catalog-install-service.ts` | `origin: "installed"`; keep or delete |
| `src/ipc/contracts/boards.ts` | `deleteFolder` |
| `src/renderer/api/catalog/{catalog-item-lifecycle,catalog-item-kind,toolset-catalog-item,site-extension-catalog-item}.ts` | questions and results |
| `src/renderer/api/site-extensions/site-extension-management.ts`, `api/types/site-extensions.d.ts`, `assets/editor-types/site-extensions.d.ts`, `api/tools/toolset-catalog.ts` | results |
| `src/renderer/scripting/ai-vision/namespaces/{catalog,site-extensions}.ts` | descriptors |
| `src/shared/i18n/en/{board,api,tools}.ts`, `assets/languages/*` | messages |
| `assets/guides/...` (section D) | documentation |
| tests (see Tests) | new and rewritten |

**No change needed:** `catalog-install-registry.ts`, `board-install-registry.ts`, `catalog-item-root.ts`,
`catalog-publish.ts`, `ipc/main/board-handlers.ts` (passes the request through), `BoardInfoInstallModel.ts`.
