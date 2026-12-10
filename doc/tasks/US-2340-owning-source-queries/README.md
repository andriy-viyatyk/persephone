# US-2340: Owning-source and enabled-source queries on the mirror

**Epic:** [EPIC-238: Catalog source owner](../../epics/EPIC-238.md) (finding CAT-1 of
[01-board-catalogs](../../reviews/refactoring-2026-12/01-board-catalogs.md); guardrail 8 of
[refactoring-review-2026-12](../../reviews/refactoring-review-2026-12.md): a rule used twice gets a name).

## Goal

Give the rules "which catalog source owns this installed board" and "is that source enabled" one owner each on the
renderer mirror `boardGitCatalog` (plus `publishedBoards.entryForInstalled`), and make every renderer call site ask
that owner. After this task only `board-git-catalog.ts` spells `.source ?? …default…`, and no renderer flow except the
mirror (and the settings section, owned by US-2345) calls `api.listBoardCatalogSources()`.

## Background

- `src/renderer/api/boards/board-git-catalog.ts` (`boardGitCatalog`) already holds `sources` (kept current by
  `eBoardCatalogSourcesChanged`) and `results`. `getDefaultKey()` (line 143) is public; `syncSources()` (line 69) is the
  private single IPC read of the source list (it skips notification when the list is unchanged and prunes results of
  removed keys but does **not** pull results). `sync()` re-reads the list **and** every source's last result: too heavy
  for a re-check.
- A ZIP install has no `source` in `installedBoards.json`; it belongs to the default source. This persisted shape does
  not change.
- The inline spellings today: `installed.source ?? boardGitCatalog.getDefaultKey()` (yields `undefined` when there is
  no default), `?? ""` (feeds `getSource`/`get`), `?? "default"` (conflict label), and
  `installed ? installed.source ?? … : undefined`. "Is enabled" is spelled `getSource(k)?.enabled`,
  `!!k && !!getSource(k)?.enabled`, and via IPC `api.listBoardCatalogSources()` + `.some(key && enabled)`.
- Two modules cannot import the mirror and stay acyclic: `board-install-registry.ts` (the mirror imports it) and
  `board-git-adoption.ts` (the mirror imports it). The design below respects that (guardrail 5: no `await import()`,
  no cycle-dodging wrapper).
- `board-published-install.ts` is merged into a new module by US-2343; it is edited here only so the rule has one
  spelling everywhere.
- `BoardInfoEditorModel` already carries the owning source: `IBoardInfoProps.sourceKey` (properties mode, set in
  `loadProperties`, line 506) and `BoardInfoEditorState.sourceKey` (install mode, the selected match, set by
  `recomputeMatches`, line 620). Verified: both exist; the view and the facade re-derive instead of reading them.

## Design

### New API on `boardGitCatalog` (`board-git-catalog.ts`)

```ts
/** Owning source of an installed board: its `source` for a Git install, the default source for a ZIP install (no
 *  `source`). undefined when there is no entry or no default source is known. */
owningSourceKey(installed: InstalledBoardEntry | undefined): string | undefined {
    if (!installed) return undefined;
    return installed.source ?? this.defaultKey();
}
/** True when the key names a known, enabled source. */
isSourceEnabled(key: string | undefined): boolean {
    return !!key && !!this.getSource(key)?.enabled;
}
/** The source is the default one and enabled (the only source ZIP installs are adopted into). */
isEnabledDefaultSource(key: string | undefined): boolean {
    const source = key ? this.getSource(key) : undefined;
    return !!source?.isDefault && source.enabled;
}
/** Re-read the source list now (TOCTOU re-check after an await). One IPC read; does not pull results. */
async reloadSources(): Promise<void> { await this.syncSources(); }   // syncSources renamed, see below
/** Re-read, then answer: use after an await when an earlier check may be stale. */
async confirmSourceEnabled(key: string | undefined): Promise<boolean> {
    await this.reloadSources();
    return this.isSourceEnabled(key);
}
async confirmEnabledDefaultSource(key: string | undefined): Promise<boolean> {
    await this.reloadSources();
    return this.isEnabledDefaultSource(key);
}
```

Decisions (all open questions resolved):

1. **`getDefaultKey` becomes private** (renamed `defaultKey()`); after the replacements nothing outside the mirror
   needs it, so the "only board-git-catalog.ts" rule is enforced by the compiler, not by grep. `getSources()` stays.
2. **`syncSources` is renamed to the public `reloadSources`** (one method, no wrapper); internal callers in
   `sync()`, `loadOnce()` and `start()` use the new name. It does **not** pull results, deliberately: re-checks only
   need `enabled`/`isDefault`/`key`. A newly appeared key has no `results[key]` until the pull that
   `eBoardCatalogSourcesChanged` triggers anyway (the `start()` handler pulls every source after its own
   `syncSources`, which finds the list already applied and does not notify twice). `reloadSources` already prunes the
   results of removed keys, so no stale result survives. Callers that need results call `sync()` as today.
3. `confirmSourceEnabled` / `confirmEnabledDefaultSource` exist because the "re-read, then check" pair would otherwise
   be spelled seven times (guardrail 8). They are the TOCTOU form; `isSourceEnabled` is the plain form for checks with
   no await gap behind them.
4. **Missing default key: one value, `undefined`.** Call sites that need a label pick their own fallback (see
   "Behaviour changes").
5. `isEnabledDefaultSource` replaces the mirror's own four inline `isDefault && enabled` pairs (lines 47, 90, 106,
   151) as well as the adoption check, so the rule is named once.
6. A concurrent `reloadSources` pair could apply an older answer last (same risk exists today between the event handler
   and `sync()`). Not fixed here: the list changes rarely and the next event corrects it. Recorded, no sequence guard.

### `publishedBoards.entryForInstalled` (`published-boards.ts`)

```ts
/** The catalog entry of an installed board's owning source (sync, non-reactive). */
entryForInstalled(installed: InstalledBoardEntry | undefined): PublishedCatalogEntry | undefined {
    const sourceKey = boardGitCatalog.owningSourceKey(installed);
    if (!installed || !sourceKey) return undefined;
    return this.getCatalog().find((entry) => entry.id === installed.id && entry.sourceKey === sourceKey);
}
```

`getCatalog()` is built from enabled sources only, so a disabled owning source yields `undefined`, exactly as the
inline `.find(... sourceKey === key)` did.

## Implementation plan

Check each edit against the "before" text; line numbers are from the current tree.

### 1. `src/renderer/api/boards/board-git-catalog.ts`

- [x] Add `import type { InstalledBoardEntry }` from `./board-install-registry` (extend the existing import).
- [x] Rename `private async syncSources()` to public `async reloadSources()`; update its three callers (`sync`
  line 37, `loadOnce` line 43, `start` line 56) and give it the doc comment above.
- [x] Rename `getDefaultKey()` to `private defaultKey()`; add `owningSourceKey`, `isSourceEnabled`,
  `isEnabledDefaultSource`, `confirmSourceEnabled`, `confirmEnabledDefaultSource` as designed.
- [x] Replace the inline `isDefault && enabled` spellings:
  - `loadOnce` line 47: `sources.find((source) => source.isDefault && source.enabled)` stays (it searches; it needs
    the source object). No change.
  - `onRefreshed` line 90: `if (source?.isDefault && source.enabled && state?.result …)` →
    `if (this.isEnabledDefaultSource(sourceKey) && state?.result …)` (the `source` const goes away).
  - `adoptDefault` line 106: `if (!source?.isDefault || !source.enabled || !boardInstallRegistry.isLoaded()) return;`
    → `if (!this.isEnabledDefaultSource(result.sourceKey) || !boardInstallRegistry.isLoaded()) return;`
  - `refresh` line 151: `if (source.isDefault && …)` stays (`source` is the loop's own object, already fetched; no
    lookup).
- [x] Pass the guard into adoption (see step 2): `adoptDefaultSource(result, { loadRegistry: false, isAdoptable:
  (key) => this.confirmEnabledDefaultSource(key) })`.

### 2. `src/renderer/api/boards/board-git-adoption.ts` (no mirror import: avoids a cycle)

Before: private `isEnabledSource(sourceKey)` runs `api.listBoardCatalogSources()` and checks
`key && enabled && isDefault` three times per candidate (lines 8, 13, 30).

After: the signature takes the guard.

```ts
export interface AdoptDefaultSourceOptions {
    loadRegistry?: boolean;
    /** Fresh check that the source is still the enabled default one (the caller owns the source list). */
    isAdoptable: (sourceKey: string) => Promise<boolean>;
}
export async function adoptDefaultSource(result: CatalogRefreshResult, options: AdoptDefaultSourceOptions): Promise<void> {
    const { loadRegistry = true, isAdoptable } = options;
    if (!await isAdoptable(result.sourceKey)) return;
    …   // the other two `isEnabledSource(result.sourceKey)` calls become `isAdoptable(result.sourceKey)`
}
```

- [x] Delete `isEnabledSource`; drop the `api` import only if `api.adoptGitBoard` were gone (it is not: keep).
- [x] Callers: the mirror (step 1) and `board-published-install.ts` lines 67 and 114, which pass
  `{ isAdoptable: (key) => boardGitCatalog.confirmEnabledDefaultSource(key) }` (US-2343 replaces them with one call).
- Behaviour: identical freshness (one source-list read per check, as today), same predicate
  (`key && enabled && isDefault`); the read now goes through the mirror's single IPC path and also updates the mirror.

### 3. `src/renderer/api/boards/installed-board-conflict.ts` and `board-install-registry.ts` (merge)

`boardInstallRegistry.getConflict` (registry lines 219-225) and `InstalledBoardConflict` (lines 55-59) are deleted
(the registry cannot import the mirror: cycle). `installedBoardConflictMessage` becomes the one function; a sync
formatter shares the text with `BoardInfoInstallModel.installStateOf`:

```ts
/** Text for "this board id is already installed from another source". One fallback label for a missing default. */
export function installedIdConflictText(installed: InstalledBoardEntry): string {
    const key = boardGitCatalog.owningSourceKey(installed);
    const source = key ? boardGitCatalog.getSource(key)?.displayName ?? key : DEFAULT_SOURCE_LABEL;
    return t("board.installedIdConflict", { id: installed.id, source });
}

export async function installedBoardConflictMessage(id: string): Promise<string | undefined> {
    await boardInstallRegistry.load();
    // A failed mirror load keeps the last mirrored list, which is what the old IPC-failure branch did.
    await boardGitCatalog.load().catch(() => undefined);
    const entry = boardInstallRegistry.getById(id);
    return entry ? installedIdConflictText(entry) : undefined;
}
const DEFAULT_SOURCE_LABEL = "default";   // today's literal in the conflict text; not translated today
```

- [x] Remove the `api` and `BoardCatalogSourceEntry` imports from `installed-board-conflict.ts`; remove the
  `BoardCatalogSourceEntry` import from the registry only if no other use remains (`grep` it; line 24).
- [x] The conflict message no longer re-reads the source list over IPC: the label depends on the key and
  `displayName`, not on enablement, and the mirror follows `eBoardCatalogSourcesChanged`. This is the intended
  removal of the "two answers within one flow" problem (CAT-1).
- Text check: today "default" renders only when no default source exists (`getConflict` sets `sourceKey: sourceKey ??
  "default"`, and `conflict.source` is then `undefined`, so `displayName ?? sourceKey` prints `default`). The new code
  prints the same `default` there. In the same state `installStateOf` printed an empty name (`?? ""`); it now prints
  `default` (an edge that only exists without any default source; the improvement is accepted).

### 4. Mirror-backed enabled checks (replace every `api.listBoardCatalogSources()` outside the mirror and
`BoardCatalogsSection.ts`)

| Site | Before | After |
|------|--------|-------|
| `board-published-install.ts:28-33` | `installedBoardConflictMessage`, then IPC for `defaultKey`, then `(installed.source ?? defaultKey) !== entry.sourceKey` | `await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()])` first, then `boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey`; delete `sourceRecords`/`defaultKey`; the later `await boardGitCatalog.load()` (line 34) goes |
| `board-published-install.ts:39-42` | IPC + `.some(key && enabled)` | `if (!await boardGitCatalog.confirmSourceEnabled(sourceKey)) throw new Error(t("board.gitVersionUnavailableInSource"));` |
| `board-published-install.ts:96-97` | `installed.source ?? getDefaultKey()` and `!getSource(k)?.enabled` | `const sourceKey = boardGitCatalog.owningSourceKey(installed); if (!sourceKey \|\| !boardGitCatalog.isSourceEnabled(sourceKey)) throw …` (keep `!sourceKey \|\|` for type narrowing) |
| `board-published-install.ts:99-102` | IPC + `.some(...)` | `confirmSourceEnabled(sourceKey)` |
| `BoardInfoInstallModel.ts:105-109` | IPC + `.some(key && enabled)`, error `board.publishSourceDisabled` | `if (!await boardGitCatalog.confirmSourceEnabled(entry.sourceKey)) { …same setInstallUi… }` |
| `BoardInfoInstallModel.ts:120-123` | IPC (`enabled`), error `board.catalogSourceDisabled` | `confirmSourceEnabled(entry.sourceKey)`, same message |
| `BoardInfoInstallModel.ts:145-148` | same | same |
| `BoardSourceModel.ts:135-136` | IPC + `.some` | `if (!await boardGitCatalog.confirmSourceEnabled(entry.source)) return false;` (the `api` import stays: other `api.*` calls remain) |
| `BoardPublishModel.ts:80-85` | IPC list, then `filter(enabled)` | `await boardGitCatalog.load(); const options = boardGitCatalog.getEnabledSources().map(...)` (list shown in the picker; not a TOCTOU point because `selectSource`/`loadPublishFiles` re-check below); add `import { boardGitCatalog }`; `api` stays (other calls) |
| `BoardPublishModel.ts:225-230` `requireEnabledSource` | IPC + `.some` | `if (!await boardGitCatalog.confirmSourceEnabled(sourceKey)) throw new Error(t("board.publishSourceDisabled"));` |
| `board-git-adoption.ts`, `installed-board-conflict.ts` | IPC | steps 2 and 3 |

Also replace the mirror-reading `getSource(k)?.enabled` spellings with the named query:
`board-lifecycle.ts:185`, `:193`, `:221`, `:226` (`!boardGitCatalog.isSourceEnabled(entry.source)`);
`published-boards.ts:130` (`entries.find((entry) => boardGitCatalog.isSourceEnabled(entry.sourceKey))`);
`BoardSourceModel.ts:151` (`!boardGitCatalog.isSourceEnabled(entry.source)`). Spellings that also need `isDefault` or
`displayName` from the source object (`selectBoardOffer` call sites such as `published-boards.ts:158, 254`,
`BoardInfoInstallModel.ts:83-86`, `BoardSourceModel.ts:152-155`) keep fetching the source object once; they are not the
"owning" rule and are out of scope.

### 5. Every inline owning-source site (`grep -rn "getDefaultKey()" src/renderer` afterwards: only
`board-git-catalog.ts` may match, and it calls the private `defaultKey()`)

| Site | Before | After |
|------|--------|-------|
| `src/renderer/api/boards.ts:317` | `!!inst && (inst.source ?? getDefaultKey()) === b.sourceKey` | `!!inst && boardGitCatalog.owningSourceKey(inst) === b.sourceKey` |
| `board-lifecycle.ts:106-108` (`uninstall`) | `sourceKey` const + `getCatalog().find(...)` | `const catalogEntry = publishedBoards.entryForInstalled(installed);` |
| `board-lifecycle.ts:184-185,194-195` (`installVersion`) | `installed.source ?? getDefaultKey()`; `!sourceKey \|\| !getSource(k)?.enabled`; later `getCatalog().find(...)` | `const sourceKey = boardGitCatalog.owningSourceKey(installed); if (!boardGitCatalog.isSourceEnabled(sourceKey)) return false;` after release: `\|\| !boardGitCatalog.isSourceEnabled(sourceKey)`; `catalogEntry = publishedBoards.entryForInstalled(installed)`. The `installed.source` branch above already returns, so `sourceKey` is the default key here. |
| `board-updates.ts:36-42` (`getBoardUpdate`) | `sourceKey`, `find`, `get(sourceKey ?? "")`, `!!sourceKey && !!getSource(sourceKey)?.enabled` | `const sourceKey = boardGitCatalog.owningSourceKey(inst); const cat = publishedBoards.entryForInstalled(inst); getBoardUpdateForEntry(inst, cat, …, sourceKey ? boardGitCatalog.get(sourceKey) : undefined, boardGitCatalog.isSourceEnabled(sourceKey))` |
| `board-updates.ts:50-59` (`listBoardUpdates`) | three mirror callbacks | `listBoardUpdatesByRoot(boardInstallRegistry.listInstalled(), publishedBoards.getCatalog(), (min) => publishedBoards.isCompatible(min))` (callbacks removed, see below) |
| `board-updates.ts:67-72` (`runBoardUpdate`) | same as `getBoardUpdate` | same replacement as `getBoardUpdate` (`currentCatalogEntry = publishedBoards.entryForInstalled(current)`) |
| `board-update-query.ts:38-60` | params `getSourceState`, `isSourceEnabled`, `resolveSourceKey` with defaults | drop the three params; import `boardGitCatalog` and compute `const sourceKey = boardGitCatalog.owningSourceKey(installed)`, `sourceKey ? boardGitCatalog.get(sourceKey) : undefined`, `boardGitCatalog.isSourceEnabled(sourceKey)`. The callers `listBoardUpdates` and `PublishedBoards.listEntries` were the only ones and passed identical mirror lookups. No import cycle (mirror imports neither). The `catalog` param stays (callers pass the already-built catalog). `getBoardUpdateForEntry`'s signature is unchanged. |
| `published-boards.ts:127` (`resolveEntry`) | `installed ? installed.source ?? getDefaultKey() : sourceKey` | `installed ? boardGitCatalog.owningSourceKey(installed) : sourceKey` |
| `published-boards.ts:138-145` | `listBoardUpdatesByRoot(…3 callbacks)` | `listBoardUpdatesByRoot(installedEntries, catalog, (min) => this.isCompatible(min))` |
| `published-boards.ts:149-156` | `isOwningSource = (installed?.source ?? default) === board.sourceKey`; `installedSourceKey = installed ? … : undefined` | `const installedSourceKey = boardGitCatalog.owningSourceKey(installed); const isOwningSource = installedSourceKey === board.sourceKey;` (rest unchanged) |
| `published-boards.ts:251-252` | `(installed?.source ?? default) === board.sourceKey ? installed : undefined` | `boardGitCatalog.owningSourceKey(installed) === board.sourceKey ? installed : undefined` |
| `custom-editor-registry.ts:489` | `installed?.source ?? (installed ? getDefaultKey() : undefined)` | `const catalogSource = boardGitCatalog.owningSourceKey(installed);` |
| `request-board-trust.ts:34` | `install ? install.source ?? getDefaultKey() : undefined` | `boardGitCatalog.owningSourceKey(install)` |
| `BoardInfoEditorModel.ts:506-509` | four inline copies in the props literal | see "Board Info model" below |
| `BoardInfoEditorModel.ts:645, 651` (`register`) | `(installed?.source ?? default) !== entry.sourceKey` | `boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey`; `boardGitCatalog.owningSourceKey(current) !== entry.sourceKey` (`current?.root !== root \|\|` stays) |
| `BoardInfoInstallModel.ts:40` | `sourceKey ?? (installed ? … : undefined)` | extracted method, below |
| `BoardInfoInstallModel.ts:54-58` (`installStateOf`) | inline owning rule + `?? ""` + hand-built message | `const installedEntry = boardGitCatalog.owningSourceKey(candidate) === entry.sourceKey ? candidate : undefined; if (candidate && !installedEntry) return { installState: "error", conflict: true, error: installedIdConflictText(candidate) };` (import from `installed-board-conflict`) |
| `BoardInfoInstallModel.ts:180, 185` (`deleteDownload`) | inline | `boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey`; `boardGitCatalog.owningSourceKey(current) !== entry.sourceKey` |
| `BoardInfoEditorView.ts:232-234` | re-reads the registry and the default key | read the model: `const screenshotUrl = info.catalogId && info.sourceKey ? props.catalog.find((board) => board.id === info.catalogId && board.sourceKey === info.sourceKey)?.screenshotUrl : undefined;` and remove `installedEntry`, `installedSource`, and the `boardGitCatalog` and `boardInstallRegistry` imports if no other use remains (grep both) |
| `BoardInfoEditorFacade.ts:335-338` (`cancelDownload`) | inline `installed ? … : undefined` | `const selectedSource = this.editor.installModel.preferredSourceKey(catalogId, sourceKey);` and remove the unused `boardInstallRegistry`/`boardGitCatalog` imports if nothing else uses them (grep first) |
| `installed-board-conflict.ts:14`, `board-install-registry.ts:222` | | step 3 |
| `board-published-install.ts:30-31, 96` | | step 4 |

**Board Info model (the view and facade derive nothing).** In `BoardInfoEditorModel.ts` add one module-level function
and use it twice (the props literal and the `_gitCatalogSub` handler, lines 396-405, which today re-derives the same
three fields):

```ts
function owningSourceProps(installed: InstalledBoardEntry | undefined): Pick<IBoardInfoProps,
    "sourceKey" | "sourceDisplayName" | "sourceUrl" | "sourceBranch"> {
    const key = boardGitCatalog.owningSourceKey(installed);
    const source = key ? boardGitCatalog.getSource(key) : undefined;
    return {
        sourceKey: key,
        sourceDisplayName: installed ? source?.displayName ?? key : undefined,
        sourceUrl: installed ? source?.url ?? key : undefined,
        sourceBranch: installed ? source?.branch ?? "" : undefined,
    };
}
```

- props literal: replace lines 506-509 with `...owningSourceProps(reg),`.
- `_gitCatalogSub` (the `else` branch): before it read `props.sourceKey` from state and rewrote display/url/branch. It
  now looks the entry up and rewrites all four, so a changed default key also refreshes `sourceKey` of a ZIP install:
  ```ts
  const props = this.state.get().props;
  if (props?.isCatalogInstall) {
      const fresh = owningSourceProps(boardInstallRegistry.getByRoot(props.root));
      this.state.update((state) => {
          if (!state.props || state.props.root !== props.root) return;
          Object.assign(state.props, fresh);
      });
  }
  ```
  (verify `boardInstallRegistry` is imported in the model: it is used at line 644.)

**`BoardInfoInstallModel.preferredSourceKey`** (one owner of lines 40 and facade 336):

```ts
/** Explicit source, else the owning source of the installed board with this catalog id. */
preferredSourceKey(catalogId: string | undefined, sourceKey?: string): string | undefined {
    const installed = catalogId ? boardInstallRegistry.getById(catalogId) : undefined;
    return sourceKey ?? boardGitCatalog.owningSourceKey(installed);
}
```
`recomputeMatches` line 39-40 becomes `const preferred = this.preferredSourceKey(catalogId, sourceKey);` (delete the local
`installed`).

## Behaviour changes (precise)

| Case: no default source known | Today | After | Why acceptable |
|---|---|---|---|
| `getConflict` / `installedBoardConflictMessage` label | `default` | `default` | unchanged (`DEFAULT_SOURCE_LABEL`) |
| `BoardInfoInstallModel.installStateOf` conflict label | empty string | `default` | same text as the other conflict path; only reachable with no default source |
| `getBoardUpdate`/`runBoardUpdate` source state | `get("")` → `undefined` | `undefined` | `results[""]` never exists |
| `published-boards.ts:155` `installedElsewhere` | `sourceKey ?? ""`, `displayName ?? key ?? ""` | unchanged (`""` kept: the type requires strings and this is a display fallback chosen at that one site) | out of rule scope; own fallback stays at the one site |
| Board Info `sourceBranch` for an install with no source object | `""` | `""` | unchanged |
| `isOwningSource` when `installed` is `undefined` | `(default === board.sourceKey)` (true for default-catalog boards) | `false` | only consumers (`installedForSource`, `installedElsewhere`) both require `installed`; result identical |
| Conflict check reads | one IPC read of every source per call | mirror (event-current) | no persisted or visible change; removes the extra IPC (CAT-1 problem) |
| Adoption/enabled re-checks | IPC read | `reloadSources` (same single IPC read, now also refreshing the mirror) | same freshness |

Persisted files, IPC contracts, error codes, UI element names, `app.boards` signatures/texts and the facade's
`gitSource` shape are unchanged.

## Concerns / decisions

- **Why not make adoption import the mirror:** the mirror imports adoption; a back-import is a cycle (guardrail 5).
  Passing `isAdoptable` keeps adoption dependency-free and the mirror the only owner of the rule.
- **`reloadSources` subscribers:** it notifies subscribers when the list changed. Re-check call sites run inside user
  actions, not inside subscribers, so no feedback loop (the reason `load()` must not re-sync on every call).
- **`confirm*` not added for the conflict message:** label does not depend on enablement, so `load()` is enough.
- **US-2341/US-2343 overlap:** `sameInstalledBoardEntry`, `requireGitCheckout`, the refresh triad and the routing
  rules are untouched. `board-published-install.ts:37` (`installed?.source ?? entry.sourceKey`) is a different rule
  (the entry's own source, not the default) and is left for US-2343.
- **`BoardCatalogsSection.ts`** keeps its four `api.listBoardCatalogSources()` calls until US-2345.
- **Settings / guides / i18n:** no UI text, guide or catalog message changes; no translation work. No
  `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump.

## Acceptance criteria

- [ ] `grep -rn "getDefaultKey" src/renderer` finds nothing (the method is private `defaultKey`); `grep -rn
  "\.source ??" src/renderer` finds no owning-source spelling outside `board-git-catalog.ts`.
- [ ] `grep -rn "listBoardCatalogSources" src/renderer` matches only `board-git-catalog.ts` and
  `settings/sections/BoardCatalogsSection.ts`.
- [ ] `boardInstallRegistry.getConflict` and `InstalledBoardConflict` are gone; one conflict text builder is used by
  `installedBoardConflictMessage` and `installStateOf`.
- [ ] `BoardInfoEditorView` and `BoardInfoEditorFacade` contain no owning-source derivation.
- [ ] `npm run typecheck` and `npm run lint` pass (import zones included; no new cycle).
- [ ] Manual (running app, or Codex via MCP): Board Info properties for a ZIP install and a Git install show the same
  source name/URL/branch as before; installing a board whose id is installed from another source shows the
  "already installed from {source}" message; disabling the owning source mid-download aborts with the unchanged
  messages; the board updates toast and `app.boards.checkPublishedUpdates()` agree.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/boards/board-git-catalog.ts` | new queries, `reloadSources`, private `defaultKey`, `isEnabledDefaultSource`, adoption guard |
| `src/renderer/api/boards/board-git-adoption.ts` | `isAdoptable` option replaces IPC `isEnabledSource` |
| `src/renderer/api/boards/installed-board-conflict.ts` | merged conflict function, `installedIdConflictText` |
| `src/renderer/api/boards/board-install-registry.ts` | remove `getConflict`, `InstalledBoardConflict` |
| `src/renderer/api/boards/published-boards.ts` | `entryForInstalled`; five owning-source sites; drop callbacks |
| `src/renderer/api/boards/board-update-query.ts` | read the mirror, drop three callback params |
| `src/renderer/api/boards/board-updates.ts` | use `owningSourceKey`, `entryForInstalled`, `isSourceEnabled` |
| `src/renderer/api/boards/board-lifecycle.ts` | `uninstall`, `installVersion`, enabled checks |
| `src/renderer/api/boards/board-published-install.ts` | mirror reads, `confirmSourceEnabled`, adoption option |
| `src/renderer/api/boards/custom-editor-registry.ts` | line 489 |
| `src/renderer/api/boards/request-board-trust.ts` | line 34 |
| `src/renderer/api/boards.ts` | line 317 |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts` | `owningSourceProps`, `register` |
| `src/renderer/editors/board-info/BoardInfoInstallModel.ts` | `preferredSourceKey`, `installStateOf`, `deleteDownload`, three re-checks |
| `src/renderer/editors/board-info/BoardInfoEditorView.ts` | read `info.sourceKey` |
| `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` | `cancelDownload` uses the model |
| `src/renderer/editors/board-info/BoardSourceModel.ts` | `confirmSourceEnabled`, `isSourceEnabled` |
| `src/renderer/editors/board-info/BoardPublishModel.ts` | mirror list and `confirmSourceEnabled` |

**No change needed:** `src/renderer/editors/settings/sections/BoardCatalogsSection.ts` (US-2345);
`src/shared/board/board-offer.ts`; `src/main/**` (US-2342); `board-install.ts`, `board-git-install.ts`,
`board-git-publish.ts` (no owning-source or IPC source-list use; verified by grep); `BoardSourceSectionView.ts`,
`BoardInfoInstallListView.ts`, `SearchBoardsTab.ts`, `EditorsTreeView.ts`, `BoardToolbar.ts` (only `getEnabledSources`
or source-object reads); `boards.ts:351,386` (`source?.isDefault` for version routing, US-2343). Update the
`key-files.md` row for the mirror at `/document` time (mention the owning-source queries).
