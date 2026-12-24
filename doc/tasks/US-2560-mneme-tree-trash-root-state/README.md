# US-2560: Mneme tree deletes to the Recycle Bin; root state in the UI

Epic: [EPIC-273](../../epics/EPIC-273.md). Findings: NAT-B25 and the UI half of NAT-B4
([review](../../reviews/code-review-2026-12-24/12-native-crates.md)). TypeScript only.

## Goal

Delete in the Mneme tree moves the item to the Recycle Bin (Trash), and a root that is not ready shows why, with no restart needed.

## Background

- `components/tree-provider/delete-actions.ts` already owns the questions, the refusals, the permanent fallback and the refresh. A provider only
  declares `trash: TreeTrashCapability` (`tree-provider-capabilities.ts`); `FileTreeProvider.trash` is the pattern. `treeActionPolicy` then
  reports `deleteMode: "trash"`.
- `main/os/file-trash.ts` (`trashPath`) checks the path as received and refuses network paths, mapped and `subst` drives, names ending in a dot or
  space and too large files. It never deletes permanently. In a test instance it moves the item to `<userData>/test-trash`.
- Mneme contract (US-2558): `status` roots and `list_roots` roots get optional `state` (`ready` / `opening` / `noIndex` / `unavailable`) and
  `error`. No field means ready. `noIndex` serves the file tools but not search. Tool errors are MCP errors, so `callTool` throws.
- All paths below are under `src/renderer/` unless they start with `src/`, `assets/` or `integration-test/`.

## Decisions

**Root row.** It cannot offer Delete today: `getFolderMenuItems` passes `allowRenameDelete: !isRoot`, `onTreeKeyDown` skips a selection with the
root, `buildMultiItemMenuItems` hides Delete when the root is selected. No change. The trash code refuses the root as well.

**Multi-select.** `MnemeTreeSecondaryView` does not pass `multiSelect`, so there is no batch delete. `trashMany` would work if it did.

**Local path: one owner**, a private `MnemeTreeProvider.requireLocalPath(href)`:
- Address = `toMnemeAddress(href)` split at `/`. Never `mnemeDocumentPath` (it cuts at `#`). `#`, `%` and spaces stay as they are, nothing is decoded.
- The first segment equals `rootName`; at least one more; none is empty, `.`, `..`, or `.mneme` in any letter case.
- Folder = the root's `folder` from a fresh `list_roots`. Refused when the root is gone, `opening`, `unavailable`, or the folder is not absolute (a
  relative one would resolve against Persephone's working folder).
- Target = `fpResolve(folder, ...segments)`; `fpIsInside(folder, target, { allowSame: false })` must hold.
- Letter case: hrefs carry the disk's spelling. A wrong case still finds the item on Windows; on Linux it is `missing` and the tree refreshes.
- `/` in the configured folder is normalized by `fpResolve`. UNC folders and mapped drives are refused by `trashPath`, and the permanent question
  comes with the reason.
- The check is lexical, as in `FileTreeProvider`: an item seen through a folder link inside the root is treated as Explorer treats it.

**Disconnected or unavailable between question and delete.** `moveToTrash` runs after the question and throws; `deleteItemAction` shows the message
as a warning and nothing is deleted. The permanent fallback calls `deleteItem`, inside the same `try`.

**Refresh.** `deleteItemAction` calls `context.refresh()`; the watcher's `list_changed` also rebuilds the tree and its `reconcile` updates the
index. Search results already on the Mneme Root page stay until the next search, as after any other change.

**Other ways to delete a document.** `mnemeClient.delete` has one caller, `MnemeTreeProvider.deleteItem`, reached from `delete-actions.ts` only
(the permanent fallback). No script API or editor facade deletes Mneme documents; the tree has no cut and no cross-root move (drag between roots
copies). The MCP tool `delete` stays permanent (D3). `remove_root` and `index_delete` remove only the derived index.

**Root state.** Only `ready` shows counts and the index line. **Remove** is enabled in every state, **Reindex** is "try again" (its error is the
toast), filters stay usable. The config page polls while a root is `opening`; an `unavailable` root that returns shows as ready at the next status
(Reindex, reopening the page, reconnect). The Mneme Root page rechecks `list_roots` every 3 s while its root is not ready.

## Implementation plan

- [x] 1. `api/mneme/mneme-types.ts`: add the fields and the two helpers; `isStatusBusy` counts opening roots.

```ts
export type WikiRootState = "ready" | "opening" | "noIndex" | "unavailable";
// in WikiRootStatus, and in a new WikiRootInfo { name; folder; state?; error? }
state?: WikiRootState;
error?: string;

export function mnemeRootState(root: { state?: WikiRootState }): WikiRootState { return root.state ?? "ready"; }

/** What to tell the user about a root that is not ready; "" for a ready one. */
export function mnemeRootStateText(state: WikiRootState, error = ""): string {
    if (state === "opening") return t("mneme.rootOpening");
    if (state === "noIndex") return t("mneme.rootNoIndex", { error });
    if (state === "unavailable") return t("mneme.rootUnavailable", { error });
    return "";
}
// isStatusBusy, added term: status.roots.some((r) => r.state === "opening")
```

- [x] 2. `api/mneme/mneme-client.ts`: `listRoots` returns `{ roots: WikiRootInfo[] }`.
- [x] 3. `content/tree-providers/MnemeTreeProvider.ts`: add the capability and the path owner
  (imports `api` from `../../../ipc/renderer/api`, `fpResolve`, `fpIsInside`, `fpIsAbsolute`, `TreeTrashCapability`). Update the class comment.

```ts
/** Deletes of the tree go here; `deleteItem` removes permanently and is the fallback after a second question. */
readonly trash: TreeTrashCapability = {
    moveToTrash: async (href) => api.moveToTrash(await this.requireLocalPath(href)),
};

private async requireLocalPath(href: string): Promise<string> {
    const [rootName, ...segments] = toMnemeAddress(href).split("/");
    const refused = () => new Error(`Refused: "${href}" is not an item inside the Mneme root "${this.rootName}".`);
    if (rootName !== this.rootName || !segments.length
        || segments.some((s) => !s || s === "." || s === ".." || s.toLowerCase() === ".mneme")) throw refused();
    const root = (await mnemeClient.listRoots(this.requireClient()))?.roots.find((r) => r.name === rootName);
    if (!root) throw refused();
    const state = mnemeRootState(root);
    if (state === "opening" || state === "unavailable") throw new Error(mnemeRootStateText(state, root.error));
    if (!fpIsAbsolute(root.folder)) throw refused();
    const target = fpResolve(root.folder, ...segments);
    if (!fpIsInside(root.folder, target, { allowSame: false })) throw refused();
    return target;
}
```

- [x] 4. `editors/mneme-config/RootsPanel.ts`, `RootRowView` (`ready = mnemeRootState(root) === "ready"`):
  - New `stateText` span after `top`, `dataset.name = "mneme-root-error-<root>"`, text `mnemeRootStateText(...)`, hidden when ready, color
    `error` for `noIndex` / `unavailable`, `light` for `opening`.
  - Hide `docs`, `bytes`, `indexInfo`, the active dot and text when not ready (keep the dot and text as fields).
  - Not ready: ignore `root.reindex` (progress only from a manual reindex), hide `errorText`, pass `[]` to `staleList`.
  - `reindexProps`: `bgActive` only when ready. `removeProps`: `disabled: ready && (manual || bgActive)`.
- [x] 5. `editors/mneme-config/MnemeConfigEditorModel.ts`: `loadIndexInventory` gives `[]` for a root that is not ready (no walk of a dead share,
  no "stale" delete button for an index that cannot be told from the active one). `reindex` catch (not aborted): also `await this.refreshStatus()`.
- [x] 6. `editors/mneme-root/MnemeRootEditorModel.ts`: state gets `rootState: WikiRootState` (default `"ready"`) and `rootReason?: string`.
  - `resolveRoot` sets both from the matched root.
  - `refreshRootState()`: `list_roots`, find by `rootName`, update both; errors and a missing root leave them.
  - One timer (`ROOT_RECHECK_MS = 3000`, commented constant) runs while `rootState !== "ready"`; stopped when ready and in `dispose`.
  - Also call `refreshRootState` on `connected` when `rootName` is set, and first in `runSearch`; return there if the root is not ready.
  - `restore()` resets `rootState` to `"ready"` with `rootName`.
- [x] 7. `editors/mneme-root/MnemeRootEditorView.ts`: add `rootState`, `rootReason` to `RootProjection`. Not ready: `resultKindFor` returns
  `"initial"`, the message is `mnemeRootStateText(...)`, the Search button is disabled.
- [x] 8. `editors/mneme-root/MnemeTreeSecondaryView.ts`: pick both fields. Show the tree for `ready` and `noIndex`; for `opening` /
  `unavailable` release it and show the state text (error color for `unavailable`). The next `TreeProviderView` rebuilds with the saved state.
- [x] 9. Scripting.
  - `api/types/mneme-config-editor.d.ts`, `IMnemeRootStatus`: `readonly state: "ready" | "opening" | "noIndex" | "unavailable";`
    `readonly error?: string;` with a doc comment: counts and index fields mean nothing unless `state` is `ready`.
  - `scripting/api-wrapper/MnemeConfigEditorFacade.ts`, `copyRootStatus`: `state: mnemeRootState(root)`, `error` when set. `roots` summary:
    "Registered roots: state (ready/opening/noIndex/unavailable), error (the reason), document count, index status." Add to `MNEME_CONFIG_HELP`:
    "removeRoot works in every state; reindex(root) retries a root that is not ready and fails with the reason."
  - `api/types/mneme-root-editor.d.ts` and `MnemeRootEditorFacade.ts`: add `rootState` (member summary "ready, opening, noIndex or
    unavailable."); `error` returns `state.error ?? state.rootReason`, summary "Root-resolution error or why the root is not ready, or undefined."
- [x] 10. `src/shared/i18n/en/mneme.ts` (English keys and all 17 packs):

```ts
rootOpening: { message: "Opening the root…", note: "Mneme root whose folder and search index are being opened." },
rootUnavailable: { message: "Root unavailable: {error}" },
rootNoIndex: { message: "Search is unavailable: {error}", note: "Mneme root whose files work but whose search index cannot be opened." },
```

  Add the three keys to every pack in `assets/languages/`: be, de, es, et, fr, hu, it, ja, ko, lt, lv, pl, pt-BR, ro, sk, uk, zh-CN. No other new
  keys: delete questions and refusals are in `menus`, buttons in `mneme` / `common`.
- [x] 11. `assets/guides/mneme.md`:
  - "Browsing & organizing documents", replace the delete part of the "Create, rename, delete" bullet: "Delete moves a file or folder to the
    Recycle Bin (Trash on Linux). If it can't go there, a second question comes before it is deleted permanently. Agents' `delete` is permanent."
  - "Config & monitoring editor", new bullet: "**Root state** — a root whose folder or index cannot be opened shows the reason. **Remove** always
    works, **Reindex** tries again. A missing folder or drive is picked up again when it returns; the other roots keep working."
- [x] 12. `assets/guides/whats-new.md`, 5.0.26: in "Deleted files go to the Recycle Bin" write "in Explorer, folder pages, library folders and the
  Mneme tree". Under Bug Fixes: "**Mneme keeps documents safe.** Parallel edits, other encodings and interrupted writes no longer damage
  documents, a tool can't delete a whole root, and one bad root no longer stops the others: its row shows why."
- [x] 14. Checks: `npm run typecheck`, `npm run lint`, `npm run guides:check`, `npm run i18n:check`. Record the results here.
  Result: `typecheck`, `lint` and `guides:check` exit 0; `i18n:check` waits for the packs (epic end). UI tests not run.

## Concerns (resolved)

- Trash does not take Mneme's per-root edit lock. An agent edit that already read the file can write it again; the bin still holds the old one.
- A folder link inside a root that points outside is not resolved by Persephone (see Decisions). The permanent fallback goes through the `delete`
  tool, which applies the Rust containment rule.
- For roadmap item 1.1 (with NAT-B10, a real `stat`): after a folder goes to the bin, an open document in it is not marked deleted (one
  event for the folder only), and a later save writes it again. Nothing is lost. A document moved to the bin itself
  gives a read error, as after the `delete` tool today. No `stat` through `tree` now: it walks the whole root (NAT-B17).
- `mnemeDocumentPath` cuts a `mneme://` link at `#`, so a document with `#` in its name may not open from its link. Older, not part of this task.

## Acceptance criteria

- Delete on a file or folder in the Mneme tree asks "Move … to the Recycle Bin?" and moves it; the tree and the search index follow.
- On a network or mapped-drive root, a second question with the reason comes before a permanent delete.
- The root row offers no Delete; the trash code refuses the root, `.mneme` and anything outside the root folder.
- A root that is not ready shows its state and reason on the config page without "0 docs"; Remove works; Reindex retries.
- The Mneme Root page shows the reason and recovers within seconds once the root is ready, without a restart.
- With a Mneme that sends no `state`, everything behaves as ready.
- Scripts read `state` and `error`. All packs, guide and What's New are updated; the four checks pass.
- UI tests, written outside this task, pass: `tools/mneme/documents.test.mjs` (delete a document and a folder in the tree) and
  `tools/mneme/roots.test.mjs` (a root missing at start shows `mneme-root-error-<name>`; Remove works).

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/mneme/mneme-types.ts` | state fields, `mnemeRootState`, `mnemeRootStateText`, busy while opening |
| `src/renderer/api/mneme/mneme-client.ts` | `listRoots` type |
| `src/renderer/content/tree-providers/MnemeTreeProvider.ts` | `trash`, `requireLocalPath` |
| `src/renderer/editors/mneme-config/RootsPanel.ts` | state line, hidden counts, buttons |
| `src/renderer/editors/mneme-config/MnemeConfigEditorModel.ts` | inventory, refresh after a failed reindex |
| `src/renderer/editors/mneme-root/` (model, view, tree view) | root state, message, recheck |
| `src/renderer/api/types/mneme-config-editor.d.ts`, `mneme-root-editor.d.ts` | new members |
| `src/renderer/scripting/api-wrapper/MnemeConfigEditorFacade.ts`, `MnemeRootEditorFacade.ts` | members, descriptor text |
| `src/shared/i18n/en/mneme.ts`, `assets/languages/*.lang.json` | three keys |
| `assets/guides/mneme.md`, `assets/guides/whats-new.md` | texts |

**No change needed:** `delete-actions.ts`, `item-menus.ts`, `plural-actions.ts`, `provider-item-controller.ts`, `tree-provider-capabilities.ts`,
`FileTreeProvider.ts`, `content/mneme-link.ts`, `src/main/os/file-trash*.ts`, `src/ipc/`, `mneme-status.ts`, `mneme-connection.ts`,
`SourceSync.ts`, `MnemeProvider.ts`, `mneme/`.
