# US-2344: Board Info source state in the model

**Epic:** [EPIC-238](../../epics/EPIC-238.md) (catalog source owner). **Finding:** CAT-8 in
[01-board-catalogs.md](../../reviews/refactoring-2026-12/01-board-catalogs.md). **Guardrail:** 8 in §6 of the
[review](../../reviews/refactoring-review-2026-12.md) (a rule used twice gets a name).
**Runs after** US-2340 and US-2341 (already staged: `boardGitCatalog.isSourceEnabled/confirmSourceEnabled`,
`requireGitCheckout`, `gitBoardErrorMessage`, `requireGitEntry()` in `BoardPublishModel`). Parallel tasks US-2343
(install/version routing) and US-2345 (settings section, `board-git-catalog.ts`) own other files; this task touches none
of `board-published-install.ts`, `board-install.ts`, `BoardInfoInstallModel.ts`, `boards.ts`, `board-updates.ts`,
`BoardZipVersionsModel.ts`, `board-git-catalog.ts`. Edits are anchored by symbol, not line number.

## Goal

Board Info's source section reads derived state (current ref, pinned, latest release) from `BoardSourceModel`; the view
and the scripting facade derive nothing. The "installed ref of an entry" rule gets one name in `src/shared/board/`.

## Background

### 1. The three ref derivations agree (verified)

| Site | Rule |
|---|---|
| `selectBoardOffer`, `src/shared/board/board-offer.ts` (`installedRef`) | `installed.branch` ? `{kind:"branch", name}` : `installedTag` ? `{kind:"release", version, expectedCommit: commit}` : `{kind:"commit", commit}`; returns `undefined` earlier when `commit` or `treeHash` is missing |
| `BoardSourceSectionView.render` | same order and same object shapes, with `commit ?? ""` |
| `BoardInfoEditorFacade.gitSource` | same order and shapes; returns `undefined` unless `entry.source && entry.commit` |

Object key order is identical (`kind, name` / `kind, version, expectedCommit` / `kind, commit`), so the facade's
`ref` stays byte-identical. The only difference is the missing-`commit` handling: the view falls back to `""`. That
state cannot occur for an entry with `source`: `isValidEntry` in `board-install-registry.ts` drops any Git entry
without a valid `commit` and `treeHash`, and a valid entry has either a non-empty valid `branch` or a `tag` or neither
(never both). So the offer's rule is the one used (it is the same one), and `installedBoardRef` takes a required
`commit: string`.

### 2. "Pinned" in the view differs only on states that cannot exist (verified)

View formula: `!!entry && !!entry.commit && (entry.branch !== undefined || entry.tag === undefined)`.
`isPinnedBoardRef(ref)` is `ref.kind !== "release"`. The two diverge only for (a) a missing `commit` (formula false,
ref is a commit ref) and (b) an empty-string `branch` with a tag (formula true, ref is a release). Both are rejected by
`isValidEntry` (see §1). The facade and the offer already use `isPinnedBoardRef`, so after this task all three agree by
construction. Replace without a behavior change for any loadable entry.

### 3. "Latest release" is derived twice, with one real difference

`BoardSourceSectionView.renderActions` calls `selectBoardOffer({id, version, sourceKey, isDefault}, catalog, undefined,
source.enabled)` to compute `hasLatest`; `BoardSourceModel.backToLatestRelease` calls it again for the action, but
first returns `false` when `!boardGitCatalog.isSourceEnabled(entry.source)`. In the `!installed` branch of
`selectBoardOffer` the `sourceEnabled` argument is not read, so for a **disabled** source the view enables the "Back to
latest release" button (`board-info-source-back-latest`) and the click silently does nothing. Deriving once in the model
and applying the action's rule (disabled source gives no latest release) makes the button disabled with the existing
`board.sourceNoStableRelease` title in that case. This is the only visible change; it removes a dead click. No new text.

The offer for a Git entry reduces to: source known and enabled, a mirror result exists, and the board's `newestStable`
release passes `isValidCatalogRelease`. The `offer.target.release.id !== entry.id` check is always false (the release
is found by `entry.id`) and is kept only as the cheap guard it is today.

### 4. Model inputs (every one)

`latestRelease` depends on: the registry entry (id, version, source), the mirror's source list (`getSource(key)`
exists and `enabled`; `isDefault` is irrelevant for a Git result) and the mirror's result for `entry.source`.
`currentRef` and `pinned` depend only on the entry (`version`, `tag`, `branch`, `commit`).

Today the model refreshes on: `boardInstallRegistry.subscribeInstalled` (entry changed, then `scheduleRefresh`) and
`boardGitCatalog.subscribe`, which fires for any mirror change but only acts when the entry source's `result` object
changed (then `scheduleRefresh`). A change of the source list alone (enable/disable) triggers nothing today; the view
only recomputed because it called the mirror directly on every render. Moving the derivation into state therefore needs a
cheap recompute on **every** mirror notification, not only on a result change.

### 5. Other facts checked

- `BoardInfoSourceController` is the only constructor of `BoardSourceModel` and `BoardPublishModel` and always passes the
  guard (`new BoardSourceModel(root, this.onChanged, this.guard)`). `BoardPublishModel` already requires it.
  `setBusy` in `BoardSourceModel` is used only for the no-guard path.
- Publish list/load pairs: `listPublishFiles(sourceKey)` / `loadPublishFiles(sourceKey, generation)` and
  `listPushFiles()` / `loadPushFiles(generation)`. They differ in: guards (list checks `mode`, `busy`; load checks
  `current(generation)`), whether the result is returned (list returns copies) and whether `sourceKey` is written to state
  (list writes it; callers of load already set it). The selection rule (`included` paths) and the state write are
  duplicated verbatim.
- `TComponentState.update` uses immer; a draft assigned a shared mirror object would freeze it. The state therefore stores
  `latestRelease` as `{ version, commit }`, never the mirror's `CatalogRelease`.
- The facade `gitSource` shape is declared in `src/renderer/api/types/board-info-editor.d.ts` (`IBoardInfoGitSource`,
  mirrored in `assets/editor-types/board-info-editor.d.ts`) and described in `doc/architecture/scripting.md` and the
  facade's member table. Fields and values stay the same; neither `.d.ts` nor the docs change.
- UI element names in the source section (`board-info-source-*`, `board-info-push`, `board-info-release`) are used by
  `BoardSourceSection.css` and `assets/guides/boards/index.md`; none is renamed or removed.
- No test file references these classes (no unit-test work; guidelines).

## Implementation plan

### Step 1. `installedBoardRef` in `src/shared/board/board-checkout.ts`

Add after `isPinnedBoardRef`:

```ts
/** The checkout ref an installed Git board is on: its branch, else its release tag, else the bare commit. */
export function installedBoardRef(entry: { version: string; tag?: string; branch?: string; commit: string }): BoardCheckoutRef {
    if (entry.branch) return { kind: "branch", name: entry.branch };
    if (entry.tag) return { kind: "release", version: entry.version, expectedCommit: entry.commit };
    return { kind: "commit", commit: entry.commit };
}
```

### Step 2. `selectBoardOffer` (`src/shared/board/board-offer.ts`)

Import `installedBoardRef` next to `isPinnedBoardRef`. Replace the `installedRef` ternary:

```ts
// before
const installedRef: BoardCheckoutRef = installed.branch
    ? { kind: "branch", name: installed.branch }
    : installedTag
        ? { kind: "release", version: installed.version, expectedCommit: installedCommit }
        : { kind: "commit", commit: installedCommit };
// after
const installedRef = installedBoardRef({ version: installed.version, tag: installedTag,
    branch: installed.branch, commit: installedCommit });
```

`BoardCheckoutRef` stays imported (still used by `BoardOfferTarget`).

### Step 3. `BoardSourceModel` state and derivation (`src/renderer/editors/board-info/BoardSourceModel.ts`)

State additions (imports: `installedBoardRef`, `isPinnedBoardRef` from `board-checkout`):

```ts
export interface BoardSourceState {
    ...
    entry?: InstalledBoardEntry;
    /** The ref the installed entry is on; undefined without an entry. */
    currentRef?: BoardCheckoutRef;
    /** The entry is on a branch or a bare commit (not on a release). */
    pinned: boolean;
    /** The newest stable release the owning source offers; undefined when the source is unknown or disabled, has no
     *  result, or offers no valid stable release. */
    latestRelease?: { version: string; commit: string };
    ...
}
const initialState = () => ({ tab: "versions", pinned: false, ... });
```

One derivation method, used by every site that assigns `state.entry`:

```ts
private deriveEntryState(entry: InstalledBoardEntry | undefined): Pick<BoardSourceState, "currentRef" | "pinned" | "latestRelease"> {
    if (!entry?.source || !entry.commit) return { currentRef: undefined, pinned: false, latestRelease: undefined };
    const currentRef = installedBoardRef({ ...entry, commit: entry.commit });
    return { currentRef, pinned: isPinnedBoardRef(currentRef), latestRelease: this.latestReleaseOf(entry.source, entry) };
}

private latestReleaseOf(sourceKey: string, entry: InstalledBoardEntry): { version: string; commit: string } | undefined {
    const source = boardGitCatalog.getSource(sourceKey);
    if (!source?.enabled) return undefined;
    const offer = selectBoardOffer({ id: entry.id, version: entry.version, sourceKey, isDefault: source.isDefault },
        boardGitCatalog.get(sourceKey), undefined, true);
    if (offer?.target.kind !== "git" || offer.target.release.id !== entry.id) return undefined;
    const { version, commit } = offer.target.release;
    return { version, commit };
}
```

Apply it at the three assignment sites (use `Object.assign(state, this.deriveEntryState(entry))` next to the entry
assignment, inside the same `state.update` so there is one notification):

- `refreshStatus` success update: `state.entry = current; Object.assign(state, this.deriveEntryState(current)); ...`
- `refreshEntry` "has entry" update: `state.entry = entry; Object.assign(state, this.deriveEntryState(entry));`
- `refreshEntry` "no Git entry" update: `state.entry = undefined; Object.assign(state, this.deriveEntryState(undefined));`
  (`deriveEntryState` always returns all three keys, with explicit `undefined` values for the empty case, so no stale
  `latestRelease` survives the assign.)

Recompute on every mirror notification (the catalog subscription), in addition to the existing result-change refresh:

```ts
this.catalogUnsubscribe = boardGitCatalog.subscribe(() => {
    this.syncDerivedState();
    const source = ...; // unchanged result-change check and scheduleRefresh
});

/** Source enabled/disabled or a new result changes the latest release without any registry change. */
private syncDerivedState(): void {
    const entry = this.state.get().entry;
    const derived = this.deriveEntryState(entry);
    const state = this.state.get();
    if (derived.pinned === state.pinned && derived.latestRelease?.version === state.latestRelease?.version
        && derived.latestRelease?.commit === state.latestRelease?.commit) return;
    this.state.update((draft) => { Object.assign(draft, derived); });
}
```

`currentRef` and `pinned` cannot change from a mirror notification, so drop the `pinned` comparison and compare only
`latestRelease` (version and commit). Registry changes reach
`refreshEntry` through the unchanged `subscribeInstalled` path, so every input is covered: entry (refresh paths), source
list and results (mirror subscription).

### Step 4. `backToLatestRelease` uses `latestRelease`

```ts
// before: isSourceEnabled check, boardGitCatalog.get/getSource, selectBoardOffer, release.id check
// after
async backToLatestRelease(): Promise<boolean> {
    const { entry, busy, latestRelease } = this.state.get();
    if (!entry?.source || busy || this.disposed || !latestRelease) return false;
    return this.switchTo({ kind: "release", version: latestRelease.version, expectedCommit: latestRelease.commit });
}
```

`switchTo` still re-checks the source with `boardGitCatalog.confirmSourceEnabled` after the dialog (TOCTOU), unchanged.

### Step 5. Required guard in `BoardSourceModel`

```ts
// before
constructor(private root: string, private readonly onChanged: () => Promise<void>, private readonly guard?: BoardOperationGuard) {
    if (guard) this.ownGuardSubscription = guard.state.subscribe(...);
private ownGuardSubscription?: () => void;
// after
private readonly guardUnsubscribe: () => void;
constructor(private root: string, private readonly onChanged: () => Promise<void>, private readonly guard: BoardOperationGuard) {
    this.guardUnsubscribe = guard.state.subscribe((busy: boolean) => this.state.update((state) => { state.busy = busy; }), (state: { busy: boolean }) => state.busy);
```

`switchTo` and `discard`: `const release = this.guard.acquire(); if (!release) return false;`, `finally { release(); }`; delete the
`if (!this.guard) this.setBusy(...)` lines and the private `setBusy`. `dispose()` calls `this.guardUnsubscribe()`.

### Step 6. `BoardSourceSectionView` reads state only

Remove imports of `boardGitCatalog`, `selectBoardOffer`, `isPinnedBoardRef` and the `BoardCheckoutRef` type import (keep
`BoardReleaseEntry`). Header block in `render`:

```ts
const entry = state.entry;
const ref = state.currentRef;
if (entry && ref) {
    const refLabel = ref.kind === "branch" ? t("board.sourceBranchAt", { name: ref.name, commit: (entry.commit ?? "").slice(0, 8) })
        : ref.kind === "release" ? t("board.sourceReleaseRef", { version: ref.version })
        : t("board.sourceCommitRef", { commit: ref.commit.slice(0, 8) });
    header.append(text(refLabel, { size: "sm", bold: true }));
    if (state.pinned) header.append(text(t("board.sourceUnreleased"), { size: "sm", color: "warning" }));
}
```

(Texts and keys are the existing ones.) In `renderActions` delete the `pinned`, `catalog`, `source`, `latestOffer` and
`hasLatest` locals:

```ts
const hasLatest = !!state.latestRelease;
if (state.pinned) this.addButton(actions, { name: "board-info-source-back-latest", ..., disabled: state.busy || !hasLatest,
    title: hasLatest ? t("board.sourceBackLatest") : t("board.sourceNoStableRelease"), ... });
```

Everything else (including `releaseRow`'s `current` check on `entry.tag`/`entry.commit`) stays. Not a derived-state
duplicate of the ref rule: it compares a release row with the entry.

### Step 7. Facade reads model state (`BoardInfoEditorFacade.ts`)

Remove the `isPinnedBoardRef` import (and the `IBoardInfoGitRef` local ref ternary; keep the `IBoardInfoGitRef` type import
if still used by `switchGitSource`, which it is):

```ts
get gitSource(): IBoardInfoGitSource | undefined {
    const state = this.editor.gitSourceModel?.state.get();
    const entry = state?.entry;
    if (!state || !entry?.source || !entry.commit || !state.currentRef) return undefined;
    return {
        id: entry.id, root: entry.root, version: entry.version,
        ref: { ...state.currentRef },   // a copy: the state object is frozen
        pinned: state.pinned,
        tab: state.tab, ...unchanged
```

`{ ...state.currentRef }` yields the same keys in the same order as before, so the agent-visible JSON is byte-identical.
The summary block (`summary.gitSource = { ref: gitSource.ref, pinned: gitSource.pinned, ... }`) is unchanged.

### Step 8. `BoardPublishModel`: one file loader

Replace the four methods `loadPublishFiles`, `loadPushFiles`, and the bodies of `listPublishFiles`, `listPushFiles` with one
private loader (`src/renderer/editors/board-info/BoardPublishModel.ts`); a generation is optional so the two facade-facing
list methods keep applying their result unconditionally, as today:

```ts
/** Read the publish (local board, one source) or push (installed Git board) file list into state. A caller that can be
 *  superseded passes its generation and the state is left alone when it is stale. Returns copies. */
private async loadFiles(request: { kind: "publish"; sourceKey: string } | { kind: "push" }, generation?: number): Promise<BoardPublishFile[] | undefined> {
    let files: BoardPublishFile[];
    if (request.kind === "publish") {
        await this.requireEnabledSource(request.sourceKey);
        const id = this.boardId;
        if (!id) throw new Error(t("board.publishInvalidId"));
        files = await api.listBoardPublishFiles({ sourceKey: request.sourceKey, root: this.root, boardId: id });
    } else {
        const { entry, source, commit, treeHash } = await this.requireGitEntry();
        files = await listInstalledGitBoardPushFiles({ sourceKey: source, boardId: entry.id, root: entry.root, commit, treeHash });
    }
    if (generation !== undefined && !this.current(generation)) return undefined;
    this.state.update((state) => {
        if (request.kind === "publish") state.sourceKey = request.sourceKey;
        state.files = files.map((file) => ({ ...file }));
        state.selected = files.filter((file) => file.included).map((file) => file.path);
    });
    return files.map((file) => ({ ...file }));
}
```

Callers:

- `open`: `if (options[0]) await this.loadFiles({ kind: "publish", sourceKey: options[0].key }, generation);` and
  `else await this.loadFiles({ kind: "push" }, generation);`
- `selectSource`: `await this.loadFiles({ kind: "publish", sourceKey }, generation)` and drop its separate
  `await this.requireEnabledSource(sourceKey);` (the loader performs it first, same order as today: enabled check, then read).
- `listPublishFiles(sourceKey)`: keep the `mode`/`boardId`/`busy` guard line, then
  `return (await this.loadFiles({ kind: "publish", sourceKey })) ?? [];` (never `undefined` without a generation; use a
  non-null return type by splitting the generation overload if preferred).
- `listPushFiles()`: keep the `mode`/`busy` guard, then `return (await this.loadFiles({ kind: "push" })) ?? [];`.

`state.sourceKey = request.sourceKey` in `open` and `selectSource` is a no-op (already that value), and
`listPublishFiles` kept writing it, so state results are identical. `requireGitEntry()` and `requireEnabledSource()` are
unchanged. `submit` keeps its own `requireGitEntry()` call (it needs `entry.branch`).

### Step 9. Verify

- `npm run typecheck` and `npm run lint` (import zones: view no longer imports `api/boards/board-git-catalog`).
- `grep -n "boardGitCatalog\|selectBoardOffer\|isPinnedBoardRef" src/renderer/editors/board-info/components/BoardSourceSectionView.ts`
  returns nothing; `grep -rn "kind: \"commit\", commit" src/renderer/scripting src/renderer/editors/board-info` returns nothing.
- Live check (Persephone, Git-installed board, mine to run): Board Info shows the ref label and "Unreleased" for a branch
  or commit checkout; the Back-to-latest button is enabled with a stable release, disabled with the "no stable release"
  title after disabling the source in Settings (no reload), enabled again on re-enable; `page.editor.gitSource` JSON for the
  same board before and after is identical.

## Concerns

1. **Disabled source now disables the button** (§3). Chosen because the action already refuses in that state; the
   alternative (keep an enabled button that does nothing) is the bug-shaped half of the current duplication.
2. **Mirror notifications fire often** (every pull). `syncDerivedState` is O(1) lookups and updates state only when the
   latest release changed, so no extra renders.
3. **Facade `ref` is now copied from frozen state** with a spread; the type is structurally `IBoardInfoGitRef`.
4. **`latestRelease` stored as `{version, commit}`** (not the mirror object) to avoid freezing mirror data through immer.
5. **Optional generation** on `loadFiles` keeps `listPublishFiles`/`listPushFiles` behavior (apply unconditionally). Making
   them generation-aware would silently drop results when `open` supersedes them.
6. **Guardrail 6** (bridge version): no `window.persephone` change. **No new i18n text**; existing keys only.

## Acceptance criteria

- [x] `installedBoardRef` exists in `board-checkout.ts` and is the only place that builds a ref from an installed entry
      (offer, model; the facade and view read `state.currentRef`).
- [x] `BoardSourceState` has `currentRef`, `pinned`, `latestRelease`; they update on registry changes and on mirror source
      list / result changes.
- [x] `BoardSourceSectionView` imports neither `boardGitCatalog` nor `selectBoardOffer`, nor `isPinnedBoardRef`.
- [x] `backToLatestRelease` reads `latestRelease`; the button is disabled for a disabled source.
- [x] `BoardSourceModel`'s guard is required; no `if (this.guard)` or `setBusy` remains.
- [x] `BoardPublishModel` has one `loadFiles`; `loadPublishFiles` and `loadPushFiles` are gone.
- [x] `gitSource` JSON identical (fields, values, key order); no `.d.ts`, guide or `data-name` change.
- [x] `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/board/board-checkout.ts` | add `installedBoardRef` |
| `src/shared/board/board-offer.ts` | use `installedBoardRef` |
| `src/renderer/editors/board-info/BoardSourceModel.ts` | derived state, `syncDerivedState`, required guard, `backToLatestRelease` |
| `src/renderer/editors/board-info/components/BoardSourceSectionView.ts` | read `currentRef`/`pinned`/`latestRelease`; drop catalog and offer imports |
| `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` | read ref and pinned from model state |
| `src/renderer/editors/board-info/BoardPublishModel.ts` | one `loadFiles` |

## Files that need no change

`BoardInfoSourceController.ts` (already passes the guard), `BoardInfoEditorModel.ts`, `BoardInfoSourceAreaView.ts`,
`BoardSourceSection.css`, `src/renderer/api/types/board-info-editor.d.ts` and `assets/editor-types/board-info-editor.d.ts`
(shape unchanged), `assets/guides/boards/index.md` (element names unchanged), `doc/architecture/scripting.md`,
`board-install-registry.ts`, `board-git-catalog.ts` (US-2345), and the US-2343 files listed at the top.
