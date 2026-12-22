# US-2474: The Release dialog releases, and a retry finds its own tag

**Epic:** [EPIC-259](../../epics/EPIC-259.md). Findings: CAT-B3, B12, B14 in
[03-catalogs-tools.md](../../reviews/code-review-2026-12-21/03-catalogs-tools.md).

## Goal

The Release dialog of a toolset or site extension shows release fields and writes the notes to the tag; "Open pull request"
opens the address; releasing again after a failed link finds the release that already landed.

## Background

All three bugs are **present in the code**.

- **B3:** `CatalogPublishCoordinator` never sets `state.action` (optional in `CatalogPublishModel.ts`), and
  `CatalogPublishDialogView.render` reads `state.action ?? "publish"`. Release shows the repository list and no notes field.
  `submit` already sends `notes`, and main already uses them as the tag message. The guide
  `assets/guides/catalog-repositories.md` promises notes and the suggested next patch version; both are true after the fix.
- **B3, second defect:** `render` rebuilds every control on each state change and restores the caret only for `input` and
  `textarea` elements. `TextareaView` is a `contenteditable` `div`, so after each typed character the caret is back at the
  start and notes come out reversed. The board Release dialog uses the same view and has this today.
- **B12:** the view calls `policy.openExternal?.()`; only `BoardPublishDialog.ts` supplies it.
- **B14:** `releaseCatalogFolder` (`src/main/catalog/catalog-release.ts`) compares the remote tag's commit with
  `plan.tip` for an unchanged folder. After another push the tip is not the release commit: `releaseTagConflict`.

Facts used by the B14 fix:

- `readCatalogRemoteTag` (`catalog-remote-update.ts`) returns the **commit** id (it prefers the peeled `^{}` row).
- That commit is local when this clone made the release. It is not after the repository was removed and added again, or when
  the release was pushed from another machine. So the tag is fetched before its tree is read (`pathTree` cannot lazy-fetch).
- `linkCatalogCheckout` does not require the tip: for the source's default branch it checks `pathTree(target.commit)` and
  installs that commit.
- The check must run **before** `planFolderUpdate`: a later change of the same item on the branch would make the plan merge it
  into the local folder or report a conflict.
- On a retry the local manifest already holds the released version (`writeManifest` runs before `link`) or still the old one;
  in both cases the snapshot with the `updatedManifest` override is the released tree.

## Implementation plan

### B3

- [x] `CatalogPublishModel.ts`: `action: "publish" | "push" | "release";` (required) in `CatalogPublishState`; remove
  `openExternal?` from `CatalogPublishPolicy`.
- [x] `CatalogPublishCoordinator.ts`: `initialState` takes the action; create the state in the constructor (it needs
  `options`):

```ts
const initialState = (action: CatalogPublishState["action"]): CatalogPublishState => ({ action, sources: [], /* rest unchanged */ });
readonly state: TComponentState<CatalogPublishState>;
constructor(readonly options: CatalogPublishSurfaceOptions) {
    this.state = new TComponentState(initialState(options.action));
}
```

- [x] Same file, `asPolicy()`: add `releaseNotesPlaceholder: t("board.releaseNotesPlaceholder")` and
  `reviewSummaryText: (count) => t("board.publishLocalChanges", { count })`. These are the two optional members the release
  form needs (without the first the placeholder is "Version"). Both texts are generic; no new keys.
- [x] `BoardPublishModel` already has a required `action` and `BoardPublishDialog.getState` passes it: no change there.
- [x] `CatalogPublishDialogView.ts`: `const action = state.action;`.
- [x] Same file, keep the caret in the notes. Do not rebuild the dialog when only the notes changed (the textarea already
  shows its own text). In `render()`, first:

```ts
const rest = JSON.stringify({ ...this.dialogModel.state.get().publisher.policy.getState(), notes: undefined });
if (this.content && rest === this.renderedState) return;
this.renderedState = rest;
```

  with `private renderedState?: string;`. It must come before `clearChildren()`. The submit click reads the notes from the
  coordinator state, so nothing else depends on the render. `policy.submitLabel` and the other getters depend only on state.

### B12

- [x] `CatalogPublishDialogView.ts`: import `openExternal` from `../../api/shell/shell-calls` and `isHttpUrl` from
  `../../content/link-utils`; the link's `onClick` becomes:

```ts
onClick: () => { const url = outcome.url as string; if (isHttpUrl(url)) void openExternal(url); }
```

- [x] `BoardPublishDialog.ts`: remove `openExternal` from the policy and its import.

### B14

- [x] `catalog-remote-update.ts`, next to `readCatalogRemoteTag`:

```ts
/** Make a remote tag's commit and trees available locally. */
export async function fetchCatalogRemoteTag(location: CatalogTreeLocation, tag: string): Promise<void> {
    await runGit(catalogGitTarget({ repo: location.repo, root: location.root.path, index: location.index }),
        ["fetch", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin", `+refs/tags/${tag}:refs/tags/${tag}`],
        { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
}
```

- [x] `catalog-release.ts`, `CatalogReleaseFlowPolicy`: two new members:

```ts
readonly snapshotTree: (location: TLocation, path: string, include: string[], base: string, overrides: Map<string, string>) => Promise<string>;
/** The item's tree at a published tag's commit. */
readonly taggedTree: (location: TLocation, tag: string, commit: string, path: string) => Promise<string | undefined>;
```

- [x] `releaseCatalogFolder`: build the overrides map once and put this first inside `retryOnceWhenMoved`:

```ts
const overrides = new Map([[release.manifestFile, release.updatedManifest]]);
...
const published = await policy.remoteTag(location, tag);
if (published) {
    const tree = await policy.snapshotTree(location, folderPath, include, state.base, overrides);
    // The same tree under this tag means an earlier release landed and only the steps after the push are left.
    if (await policy.taggedTree(location, tag, published, folderPath) === tree) {
        await policy.writeManifest(location, release.originalManifest, release.updatedManifest, "remote release");
        return policy.releaseDone(await policy.link(location, source, branch, published, tree, version), tag);
    }
}
const plan = await policy.planFolderUpdate(/* as now, with `overrides` */);
```

  The rest stays: a different tree still ends in `releaseTagConflict` at the existing check.
- [x] `catalog-publish-kind-service.ts`, `release` policy:
  `snapshotTree: async (target, itemPath, files, base, changed) => (await builder.snapshotFolder(target, files, itemPath, base, changed)).tree`,
  `taggedTree: async (target, tag, commit, itemPath) => { await fetchCatalogRemoteTag(target, tag); return builder.pathTree(target, commit, itemPath); }`.
- [x] `src/main/board-catalog/board-release.ts`, `flowPolicy()`: the same two with `boardTreeBuilder`; the fetch takes
  `{ ...location, id: location.boardId }`, as `BoardRemoteUpdate.remoteTag` does (add `fetchTag` there).

## Concerns

- US-2472 changes the release request and the record writing in the same service; only the two policy members are added
  here. US-2473 moves the coordinator afterwards and keeps these changes.
- A release on a source branch other than the default links the branch tip (with the same item tree), as `linkCatalogCheckout`
  does today.
- Releasing an already released version with unchanged files now succeeds instead of depending on the branch tip. It writes
  nothing to the remote.
- `identityNotice` is not set for toolsets and site extensions, in Publish either; unchanged.
- Dialog models are not merged (CAT-4 is out of scope).

## Acceptance criteria

- Release of a toolset or site extension: no repository list, notes field "Release notes (optional)", typed text stays in
  order, and is the tag message.
- "Open pull request" opens an http(s) address for all three kinds.
- After a release whose link failed, Release again succeeds although the branch moved; no push, the record names the tag's
  commit. A tag with other content is still "already released".
- `npm run typecheck` and `npm run lint` pass.

## Tests (written, not run)

`integration-test/tests/tools/catalog/release-dialog.test.mjs`:

- **"the Release dialog of a toolset has a notes field, no repository list, and writes the notes to the tag"** — types the
  notes key by key and reads the tag message from the bare repository.
- **"Release again after a pushed release could not be linked finds its own tag"** — a `.lock` file on the installed pin ref
  makes the link fail after the push; another commit is pushed; Release again.

Not covered by the suite: B12, because a fixture cannot produce an outcome with an address
(`createCatalogPullRequest` answers `PULL_REQUEST_UNSUPPORTED_HOST` for every host but github.com; check by review); the
board and site-extension kinds of B14 (same function); the fetch of a tag missing locally.
The existing tests `tools/catalog/publish-release.test.mjs` and `browser/site-extensions/catalog-publish.test.mjs` choose a
repository only in **Publish**, not in Release, so they need no change.

## Files changed

| File | Change |
|---|---|
| `src/renderer/components/catalog-publish/CatalogPublishModel.ts` | `action` required, `openExternal` gone |
| `src/renderer/components/catalog-publish/CatalogPublishCoordinator.ts` | action in state, two policy members |
| `src/renderer/components/catalog-publish/CatalogPublishDialogView.ts` | pull request link, caret in notes |
| `src/renderer/editors/board-info/BoardPublishDialog.ts` | `openExternal` gone |
| `src/main/catalog/catalog-release.ts` | landed-release check |
| `src/main/catalog/catalog-remote-update.ts` | `fetchCatalogRemoteTag` |
| `src/main/catalog/catalog-publish-kind-service.ts` | two policy members |
| `src/main/board-catalog/board-release.ts`, `board-remote-update.ts` | two policy members, `fetchTag` |

**No change:** `BoardPublishModel.ts`, `CatalogPublishDialog.ts`, `shell-calls.ts`, `catalog-tree-builder.ts`,
`git-push.ts`, i18n, `assets/guides/catalog-repositories.md`.

## Results on the unfixed code (2026-12-23)

Both tests failed as expected: the repository list was shown; the retry said "Version 1.0.1 already has a release tag pointing to
different content."

## Results after the fix

Both passed.
