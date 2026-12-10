# US-2345: Catalog source management out of the settings view-model

**Epic:** [EPIC-238: Catalog source owner](../../epics/EPIC-238.md) (roadmap 2.1)
**Finding:** CAT-9 ([area report 01](../../reviews/refactoring-2026-12/01-board-catalogs.md)); bug B3 is answered by keeping
the order (see Concerns). **Depends on:** US-2340 (done, staged: `reloadSources()`, `getSource()`, `isSourceEnabled()`).

## Goal

Add, remove, enable, move and refresh of catalog sources live in one renderer domain module,
`src/renderer/api/boards/board-catalog-sources.ts`, that owns the removal protocol and takes the confirmation dialogs
from the caller. The settings section stops keeping its own source list and its own IPC reads: it renders the
`boardGitCatalog` mirror and turns module results into status text.

## Background

Today `src/renderer/editors/settings/sections/BoardCatalogsSection.ts` (493 lines) mixes view and protocol:

- Own state `sources` filled by `reload()` via `api.listBoardCatalogSources()` (`:71`); `reload()` runs on
  `eBoardCatalogSourcesChanged` **and** `eBoardCatalogRefreshed` (`:53-54`) and after every action (`:117`, `:195`,
  `:226`). `BoardGitCatalog` (`board-git-catalog.ts`) already mirrors the same list: a second mirror.
- Four more `api.listBoardCatalogSources()` calls: `move` bounds check (`:130`), the removal loop (`:156`),
  `confirmRemoval` (`:201`). All other IPC calls (`api.addBoardCatalogSource`, `setBoardCatalogSourceEnabled`,
  `moveBoardCatalogSource`, `refreshBoardCatalog`, `removeBoardCatalogSource`) are made from the section. No other file
  calls them except the mirror (`board-git-catalog.ts:71`, `:174`).
- Removal protocol (`remove`, `confirmRemoval`, `sameIds`, `:142-212`): load install registry, collect the ids of boards
  with `entry.source === sourceKey`, confirm, then loop: re-read sources (must still exist, not default), reload
  registry, if the id set changed confirm again, else `boardInstallRegistry.removeBySource(key, ids)`
  (`board-install-registry.ts:186`, throws `BoardInstallRegistryChangedError` with `currentIds` when the set differs),
  then `api.removeBoardCatalogSource(key)`. Order is **detach boards first, then remove the source, no rollback**:
  decided in [EPIC-238 Notes](../../epics/EPIC-238.md) and EPIC-233 (BUG-14 is not a bug). Keep it.
- `catalogErrorMessage(code)` (`:32-41`) maps the six `CatalogErrorCode`s to `settings.boardCatalogError*` keys.
  Grep of `src/` for `boardCatalogError` / `catalogErrorMessage` shows only this file (`:108`, `:308`); the Board Info
  and published-boards code do not map catalog error codes (their Git flows use US-2341's `board-git-errors.ts`).
- Main's `toSourceEntry` (`src/main/board-catalog/catalog-service.ts:281-290`) builds
  `BoardCatalogSourceEntry.lastRefreshedAt = state.result.refreshedAt` and `lastError = state.lastError` from the same
  `CatalogRefreshState` (`src/shared/board/catalog-result.ts:38-41`) that the mirror pulls per source with
  `api.getBoardCatalogLastResult` (`pull`, `board-git-catalog.ts:112`). So the mirror's `results[key]` carries the same
  refresh time and error as a fresh `listBoardCatalogSources()` entry. The mirror's `sources` list only changes on
  `eBoardCatalogSourcesChanged`; `eBoardCatalogRefreshed` only updates `results` (`onRefreshed`, `:87`). That is why the
  section needs the results, not the source entries, for the per-row status.
- Main `moveSource` already throws `RangeError("Catalog source is already at that priority boundary.")`
  (`source-registry.ts:126`); the client bounds check only turns that into a silent no-op.
- Main `refresh` of a disabled source throws (`requireSource(enabled)` in `refreshWhileSourceLocked`); the row's Refresh
  button is disabled for disabled sources.
- Mirror `refresh()` (`board-git-catalog.ts:170`) refreshes all enabled sources, writes each result into the mirror and
  adopts the default source's result. There is no per-key variant; the section's refresh button calls the IPC directly
  and relies on the `eBoardCatalogRefreshed` event to update the mirror.
- Pattern to follow: `src/renderer/api/boards/board-published-install.ts` and `board-update-query.ts` are stateless
  domain modules written as exported functions; `boardGitCatalog` is the singleton that holds state. The settings
  section follows [model-view-pattern.md](../../standards/model-view-pattern.md): model holds state and actions, view
  only reads state.

**UI element names (kept, all produced by `BoardCatalogsSection.ts`):** `board-catalog-url`, `board-catalog-branch`,
`board-catalog-name`, `board-catalog-add`, `board-catalog-retry` (inputs/buttons, `:358-363`), form
`data-type="board-catalog-form"` (`:368`), and per source key `board-catalog-<key>-enabled`, `-move-up`, `-move-down`,
`-refresh`, `-remove` (`:296-336`). Verified by grep: no file under `integration-test/` or `assets/guides/` references
`board-catalog-*` names today (the guide names only `settings-section-board-catalogs`; `catalog.test.mjs` does not touch
the section), so the contract is the ai-vision/agent surface. The view code is not changed, so the names are untouched.

## Design (owner and reuse)

**Owner:** `board-catalog-sources.ts` is a module of **exported functions** (no state of its own; the state is the
mirror). It reuses `api.*` for the five IPC calls, `boardInstallRegistry` (`load`, `listInstalled`, `removeBySource`,
`BoardInstallRegistryChangedError`) and `boardGitCatalog` (`reloadSources`, `getSource`, new `refreshSource`).

```ts
// src/renderer/api/boards/board-catalog-sources.ts
export type AddSourceOutcome =
    | { kind: "declined" }                                                   // the user did not confirm
    | { kind: "added"; source: BoardCatalogSourceEntry }
    | { kind: "rejected"; code: CatalogErrorCode; message: string };         // main refused (clone/refresh failed)

export type RemoveSourceOutcome =
    | { kind: "cancelled" }                                                  // the user declined a confirmation
    | { kind: "source-missing" }                                             // gone (or default) after a re-read
    | { kind: "removed"; name: string }                                      // boards detached, source removed
    | { kind: "detached-not-removed"; error: string };                       // boards detached, engine removal failed

export function addSource(source: CatalogSource, name: string | undefined,
    confirm: (source: CatalogSource) => Promise<boolean>): Promise<AddSourceOutcome>;
export function removeSource(key: string,
    confirm: (boardIds: readonly string[], source: BoardCatalogSourceEntry) => Promise<boolean>): Promise<RemoveSourceOutcome>;
export function setSourceEnabled(key: string, enabled: boolean): Promise<void>;
export function moveSource(key: string, direction: "up" | "down"): Promise<void>;
export function refreshSource(key: string): Promise<void>;
```

The add confirmation is also passed in (not left to the caller to remember): the trust prompt is a security gate for
cloning a remote repository, so the module makes it impossible to add without asking. Unexpected failures (IPC error on
add, registry I/O error during removal) are **thrown**; the section keeps its existing `boardCatalogAddFailed` /
`boardCatalogOperationFailed` texts for them. `catalogErrorMessage` stays in the section (single consumer, i18n keys of
the settings catalog; the module returns the raw `CatalogErrorCode`).

## Implementation plan

### 1. Mirror: per-source refresh and source entries with fresh refresh state
File `src/renderer/api/boards/board-git-catalog.ts` (the only edit outside the section and the new module).

- [x] Extract `refreshSource(key)` from the body of `refresh()`:
```ts
// before
async refresh(): Promise<void> {
    const sources = this.getEnabledSources();
    await Promise.all(sources.map(async (source) => {
        const revision = this.sourceRevision;
        const result = await api.refreshBoardCatalog(source.key);
        if (revision !== this.sourceRevision || !this.getSource(source.key)?.enabled) return;
        this.state.update((state) => { state.results = { ...state.results, [source.key]: result }; });
        if (source.isDefault && !result.lastError && result.result) await this.adopt(result.result);
    }));
}
// after
async refresh(): Promise<void> {
    await Promise.all(this.getEnabledSources().map((source) => this.refreshSource(source.key)));
}
/** Refresh one source and land its result in the mirror at once (the main-process event then re-pulls the same state). */
async refreshSource(key: string): Promise<void> {
    const revision = this.sourceRevision;
    const result = await api.refreshBoardCatalog(key);
    const source = this.getSource(key);
    if (revision !== this.sourceRevision || !source?.enabled) return;
    this.state.update((state) => { state.results = { ...state.results, [key]: result }; });
    if (source.isDefault && !result.lastError && result.result) await this.adopt(result.result);
}
```
  Behavior of `refresh()` is unchanged (it used `source.isDefault` from the snapshot taken before the await; the
  re-read is equal because `sourceRevision` is unchanged). The settings Refresh button now also adopts the default
  source's result at once; the `eBoardCatalogRefreshed` -> `onRefreshed` path already did that, and `adopt` dedups per
  source (`adoptions` map), so there is no double run.
- [x] Add `getSourceEntries()` (owns "source entry with its latest refresh time and error"):
```ts
/** The sources with `lastRefreshedAt` / `lastError` taken from the pulled results. The source list itself only
 *  changes on the source-list event, but a refresh only updates `results`; entries without a pulled result keep the
 *  values the list call returned. Same mapping as main's `toSourceEntry`. */
getSourceEntries(): BoardCatalogSourceEntry[] {
    const { sources, results } = this.state.get();
    return sources.map((source) => {
        const state = results[source.key];
        if (!state) return source;
        const entry: BoardCatalogSourceEntry = { ...source };
        delete entry.lastRefreshedAt;
        delete entry.lastError;
        if (state.result) entry.lastRefreshedAt = state.result.refreshedAt;
        if (state.lastError) entry.lastError = state.lastError;
        return entry;
    });
}
```
  No new notification: it reads existing state; the mirror already notifies subscribers when a pulled `result` changes
  (`pull`, JSON compare) and not otherwise.

### 2. New module `src/renderer/api/boards/board-catalog-sources.ts`
- [x] Imports: `api` (`../../../ipc/renderer/api`), `boardInstallRegistry`, `BoardInstallRegistryChangedError`
  (`./board-install-registry`), `boardGitCatalog` (`./board-git-catalog`), `errMessage` (`../../../shared/utils`), types
  `BoardCatalogSourceEntry` (`shared/board/board-checkout`), `CatalogErrorCode`, `CatalogSource`, `CatalogSourceInput`.
  No import from editors or dialogs (import direction).
- [x] Private helper, written once (it replaces `sameIds` and the two inline filters):
```ts
/** Installed boards that are tracked against this source. A ZIP install (no `source`) is not detached: it belongs to
 *  the default source, which cannot be removed (so `owningSourceKey` is deliberately not used here). */
function installedIdsOf(key: string): string[] {
    return boardInstallRegistry.listInstalled().filter((entry) => entry.source === key).map((entry) => entry.id);
}
/** The source if it is still registered and removable (re-read once: other windows can change the list). */
async function removableSource(key: string): Promise<BoardCatalogSourceEntry | undefined> {
    await boardGitCatalog.reloadSources();
    const source = boardGitCatalog.getSource(key);
    return source && !source.isDefault ? source : undefined;
}
/** The main-process event refreshes the mirror too; this makes the change visible before the call returns.
 *  A failed read is not an error of the operation that already succeeded. */
async function syncMirror(): Promise<void> {
    try { await boardGitCatalog.reloadSources(); } catch { /* the source-list event is the fallback */ }
}
```
  Reading from `boardInstallRegistry.listInstalled()` here: if US-2341 adds a registry helper for "entries of a source",
  use it instead of the local filter (check `git diff` of `board-install-registry.ts` before implementing; this task
  does not edit that file).
- [x] `removeSource` (today's protocol, one loop, order kept):
```ts
export async function removeSource(key, confirm): Promise<RemoveSourceOutcome> {
    try {
        await boardInstallRegistry.load();
        let ids = installedIdsOf(key);
        for (;;) {
            const asked = await removableSource(key);
            if (!asked) return { kind: "source-missing" };
            if (!(await confirm(ids, asked))) return { kind: "cancelled" };
            const source = await removableSource(key);            // the dialog can stay open for a long time
            if (!source) return { kind: "source-missing" };
            try { await boardInstallRegistry.removeBySource(key, ids); }   // detach the boards first (no rollback, see EPIC-238)
            catch (error) {
                if (error instanceof BoardInstallRegistryChangedError) { ids = error.currentIds; continue; }  // ask again
                throw error;
            }
            try { await api.removeBoardCatalogSource(key); return { kind: "removed", name: source.displayName }; }
            catch (error) { return { kind: "detached-not-removed", error: errMessage(error) }; }
        }
    } finally { await syncMirror(); }
}
```
  `removeBySource` itself re-loads the registry and compares the id set (`board-install-registry.ts:187-193`), which
  replaces the section's explicit `sameIds` pre-compare; the retry on a changed set is the `continue`.
- [x] `addSource`: `if (!(await confirm(source))) return { kind: "declined" };` then
  `const result = await api.addBoardCatalogSource({ ...source, ...(name ? { name } : {}) });` ->
  `result.ok === true ? { kind: "added", source: result.source } : { kind: "rejected", code: result.code, message: result.message }`;
  `try/finally { await syncMirror(); }` around the IPC call only (the dialog needs no sync). The caller trims `name`.
- [x] `setSourceEnabled`, `moveSource`, `refreshSource`: one IPC call (`refreshSource` = `boardGitCatalog.refreshSource(key)`
  from step 1), each with `finally { await syncMirror(); }` (not for `refreshSource`: no list change). No bounds check
  (see Concerns).

### 3. Section model `BoardCatalogsSection.ts`
Only the model (`:19-238`) and the imports change; `CatalogSourceRowView` and `BoardCatalogsSectionView` (`:240-492`)
keep their code except `model.reload` -> `model.load` (retry button, `:394`, `:459`) and the state initializer
(`:398`).

- [x] State: `sources` stays (type `BoardCatalogSourceEntry[]`) but is derived, never fetched: remove
  `api.listBoardCatalogSources`, `rendererEvents`, `boardInstallRegistry`, `BoardInstallRegistryChangedError`, `sameIds`,
  `confirmRemoval` and the `reload`-after-action calls. New wiring:
```ts
// before
init(): void {
    this.own(rendererEvents.eBoardCatalogSourcesChanged.subscribe(() => { void this.reload(); }));
    this.own(rendererEvents.eBoardCatalogRefreshed.subscribe(() => { void this.reload(); }));
    void this.reload();
}
// after
init(): void {
    this.own(boardGitCatalog.subscribe(() => this.syncSources()));   // sources, pulled results, adoptions
    void this.load();
}
async load(): Promise<void> {          // the mirror loads once per window; Retry calls this again (a failed load() is retried)
    const generation = ++this.generation;
    this.state.update((state) => { state.loading = true; state.loadError = false; });
    try { await boardGitCatalog.load(); }
    catch {
        if (this.isLive && generation === this.generation) this.state.update((state) => { state.loading = false; state.loadError = true; });
        return;
    }
    if (!this.isLive || generation !== this.generation) return;
    this.state.update((state) => { state.sources = boardGitCatalog.getSourceEntries(); state.loading = false; state.loadError = false; });
}
private syncSources(): void { this.state.update((state) => { state.sources = boardGitCatalog.getSourceEntries(); }); }
```
  `TComponentModel.own()` takes a `() => void`; `boardGitCatalog.subscribe` returns one. `rendererEvents` is no longer
  needed because the mirror subscribes to both events itself and notifies on change only (no extra notification per
  refresh: the mirror already updates `results` on `eBoardCatalogRefreshed`).
- [x] `add()`: keep `parseCatalogSource` + invalid-URL status and the busy/status flow; replace the dialog and IPC call:
```ts
// after (inside try)
const outcome = await addSource(source, name || undefined, async (confirmed) =>
    (await showConfirmationDialog({
        title: t("settings.boardCatalogAddTitle"),
        message: t("settings.boardCatalogTrustConfirm", { url: confirmed.url }),
        buttons: [dialogButton(DialogButton.add), dialogButton(DialogButton.cancel)],
    })) === DialogButton.add && this.isLive);
if (!this.isLive) return;
if (outcome.kind === "declined") { this.setStatus(undefined); return; }
if (outcome.kind === "added") { /* clear url/branch/name; t("settings.boardCatalogAdded", { name: outcome.source.displayName }) */ }
else this.setStatus(t("settings.boardCatalogErrorWithDetail", { message: catalogErrorMessage(outcome.code), detail: outcome.message }));
```
  `finally` keeps `setBusy(false)` but drops `await this.reload()`.
- [x] `setEnabled`, `move`, `refresh` call `setSourceEnabled(key, enabled)`, `moveSource(key, direction)`,
  `refreshSource(key)` inside the existing `perform` (its `finally` drops `reload()`; texts unchanged). The
  `move` bounds check (`:130-133`) is deleted.
- [x] `remove(sourceKey)`: keep busy guard, `boardCatalogRemoveProgress` status and the outer catch; body becomes:
```ts
const outcome = await removeSource(sourceKey, async (ids, source) =>
    (await showConfirmationDialog({
        title: t("settings.boardCatalogRemoveTitle", { name: source.displayName }),
        message: ids.length
            ? t("settings.boardCatalogRemoveConfirm", { name: source.displayName, boards: ids.join("\n") })
            : t("settings.boardCatalogRemoveConfirmEmpty", { name: source.displayName }),
        buttons: [dialogButton(DialogButton.remove), dialogButton(DialogButton.cancel)],
    })) === DialogButton.remove && this.isLive);
switch (outcome.kind) {
    case "cancelled": this.setStatus(undefined); break;
    case "source-missing": this.setStatus(t("settings.boardCatalogRemoveSourceMissing")); break;
    case "removed": this.setStatus(t("settings.boardCatalogRemoved", { name: outcome.name })); break;
    case "detached-not-removed": this.setStatus(t("settings.boardCatalogRemoveEngineFailed", { error: outcome.error })); break;
}
```
  All guarded by `this.isLive` like today's catch/finally. The section no longer knows about the registry, the retry
  loop, the order or `BoardInstallRegistryChangedError`.
- [x] Imports after the change: `api` and `rendererEvents` removed; `boardGitCatalog` and the module functions added;
  `parseCatalogSource`, `getActiveLocale`, `t`, `errMessage`, dialog helpers, uikit and `settings-native` stay.
- [x] Update the state initializer `loading: true` (kept) and the key-files row (see completion notes).

### 4. Verify
- [x] `npm run typecheck`, `npm run lint` (import zones). `npm run i18n:check` unchanged (no catalog edits).
- [ ] Manual in the Settings page (Board Catalogs): list shows default + custom sources; add (decline, add invalid URL,
  add valid), enable/disable, move up/down, refresh one source (time updates without reopening the page; an error
  source shows the translated sentence plus detail), remove with and without installed boards (decline keeps
  everything), Retry after a load error is not easily reproducible: check by code that `load()` can run twice.
  Two windows: change a source in window B and confirm window A updates.

## Concerns / decisions (resolved)

- **Removal order and B3:** unchanged, by the epic decision. Confirm text, guide and `boardCatalogRemoveEngineFailed`
  are written for detach-first; a rollback would re-point entries at a possibly half-deleted clone (main deletes the
  folder before the registry record, `catalog-service.ts:124-125`). The new `detached-not-removed` outcome makes the
  state explicit and the row stays so Retry works.
- **Two small deliberate behavior changes in the removal path:** (a) if the source is already gone when the first
  confirmation would show, the user now sees `boardCatalogRemoveSourceMissing` instead of a silent cancel (the same
  text the loop already used for a later disappearance); (b) disposing the section mid-protocol no longer aborts a
  removal that is past its last dialog (today `while (... && this.isLive)` abandoned it between steps; the confirm
  callback still returns false when the view is gone, so no removal starts after a dialog nobody saw). Both are
  conservative: no extra text, no changed order.
- **Move bounds check removed:** the Move buttons are disabled at the ends from the mirror's list, which follows the
  source-list event; main is the authority and rejects an out-of-range move with a `RangeError`. In a stale-window race
  the row now shows `boardCatalogOperationFailed` with main's message instead of a silent "updated". Accepted: the
  alternative is another client-side check of the rule main owns.
- **Refresh through the mirror:** chosen (`refreshSource`). The result lands in the mirror before the call returns, and
  the `adopt` path is shared with the toolbar refresh. Cost: the mirror notifies once for the result (already true for
  the event path), nothing extra for other subscribers.
- **Load error:** the section's loading/error state now describes `boardGitCatalog.load()`, which also loads the
  install registry and pulls each source's last result. A failure of any of those shows `boardCatalogLoadFailed`
  with Retry (a failed `load()` clears its cached promise, `board-git-catalog.ts:29`). This is a slightly wider failure
  surface than a bare list read, accepted because the mirror is the single loader.
- **Conflict risk with US-2341 (parallel):** this task edits none of its files. `board-install-registry.ts` is read
  only (`listInstalled`, `removeBySource`, `BoardInstallRegistryChangedError`, `load`); re-check these names against
  that agent's staged diff before implementing. `board-git-catalog.ts` is edited here (step 1) and was last changed by
  US-2340; confirm no other staged edit to it.
- **No new i18n text, no new IPC, no `window.persephone` change** (no `BOARD_BRIDGE_VERSION` bump).
- **Not in scope:** exposing source management on `app.boards` (the module is ready for it, but the agent-facing
  signature and texts are a separate decision); a main-side atomic "detach and remove".

## Acceptance criteria

- `board-catalog-sources.ts` exists with `addSource`, `removeSource`, `setSourceEnabled`, `moveSource`,
  `refreshSource`; the add and remove dialogs are passed in.
- `BoardCatalogsSection.ts` contains no `api.` call, no `rendererEvents`, no `boardInstallRegistry`, no `sameIds`, no
  retry loop, no move bounds check; it renders `boardGitCatalog.getSourceEntries()`.
- `grep -rn "listBoardCatalogSources" src/renderer` finds only `board-git-catalog.ts`.
- Removal still detaches boards first, then removes the source; every `settings.boardCatalog*` text is unchanged; a
  refresh updates a row's time/error without reopening the page.
- All `board-catalog-*` names unchanged. `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/boards/board-catalog-sources.ts` | New: source add/remove/enable/move/refresh and the removal protocol |
| `src/renderer/api/boards/board-git-catalog.ts` | `refreshSource(key)` extracted from `refresh()`; new `getSourceEntries()` |
| `src/renderer/editors/settings/sections/BoardCatalogsSection.ts` | Model reduced to state, status text and dialogs; renders the mirror |
| `doc/architecture/key-files.md` (at `/document`) | Row for the section (`:744`) gains the new module |

## Files that need no change

- `src/main/board-catalog/*` and `src/ipc/contracts/boards.ts`: no IPC or main change (`toSourceEntry` is only the
  reference for the mapping).
- `src/renderer/api/boards/board-install-registry.ts`: used as is (US-2341 owns edits there).
- `src/shared/board/catalog-error.ts`, `src/shared/i18n/en/settings.ts`, `assets/languages/*`: no new or changed text.
- `src/renderer/api/boards.ts` (`app.boards`), Board Info files, `published-boards.ts`: do not touch source management.
- `integration-test/**`, `assets/guides/**`: no reference to `board-catalog-*` names; guide text unchanged.
