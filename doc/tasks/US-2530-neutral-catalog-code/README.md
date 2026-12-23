# US-2530: Neutral catalog code in neutral places

## Status

**Status:** Done
**Epic:** [EPIC-268](../../epics/EPIC-268.md)
**Finding:** CAT-5 ([03-catalogs-tools.md](../../reviews/code-review-2026-12-21/03-catalogs-tools.md))

## Goal

Whoever looks for "who owns repositories" finds a neutral service in `src/main/catalog/`, and the layers are Git, then catalogs, then boards.
Behavior stays the same.

## Background

`boardCatalogService` (`CatalogService` in `src/main/board-catalog/catalog-service.ts`) owned the repositories of all kinds and the board results.
`main/catalog` imported `main/board-catalog` 10 times and was imported back 15 times. There were two `catalog-repository.ts`, each with a class
`CatalogRepository`.

## Implementation

### Moves and renames

| Before | Now |
|---|---|
| `main/board-catalog/source-registry.ts` | `main/catalog/catalog-source-registry.ts` |
| `main/board-catalog/catalog-operation-queue.ts` | `main/catalog/catalog-operation-queue.ts` |
| `main/board-catalog/board-branch-ref.ts`: `boardBranchRef`, `BOARD_BRANCH_*` | `main/catalog/catalog-branch-ref.ts`: `catalogBranchRef`, `CATALOG_BRANCH_*` |
| `main/board-catalog/catalog-repository.ts`: `CatalogRepository` | `main/board-catalog/board-catalog-repository.ts`: `BoardCatalogRepository` |
| `prepareBoardBranch` | `prepareBranchTip`, the name of the engine's method |
| `shared/board/catalog-source.ts`, `shared/board/catalog-error.ts` | `shared/catalog/`, same names |
| `BoardCatalogSourceEntry` and `AddCatalogSourceResult` in `shared/board/board-checkout.ts` | `CatalogSourceEntry` and `AddCatalogSourceResult` in `shared/catalog/catalog-source.ts` |
| `renderer/api/boards/board-catalog-sources.ts` | `renderer/api/catalog/catalog-source-actions.ts` (`catalog-sources.ts` there is the mirror) |
| IPC `listBoardCatalogSources`, `addBoardCatalogSource`, `setBoardCatalogSourceEnabled`, `moveBoardCatalogSource`, `removeBoardCatalogSource` | the same names without `Board` |
| IPC event `eBoardCatalogSourcesChanged` | `eCatalogSourcesChanged` |

`getBoardCatalogLastResult`, `refreshBoardCatalog` and `eBoardCatalogRefreshed` keep their names: they are about the board results.

### The split

`CatalogSourceService` (`main/catalog/catalog-source-service.ts`, `catalogSourceService`) and `BoardCatalogResults`
(`main/board-catalog/board-catalog-results.ts`, `boardCatalogResults`):

| Member of the old `CatalogService` | Owner now |
|---|---|
| `listSources`, `initialize`, `requireSource` | `CatalogSourceService`, unchanged |
| `listBoardCatalogSources` | `CatalogSourceService.listSourceEntries` |
| `addSource`, `removeSource`, `setSourceEnabled`, `moveSource` | `CatalogSourceService`, unchanged |
| `refresh`, `refreshWhileSourceLocked`, `getLastResult`, `resolveRelease` | `BoardCatalogResults`, unchanged |

A new source is accepted only after its first refresh, and that refresh reads the board catalog. So the source service needs something from the
layer above. It states that as the interface `CatalogSourceContent` (`getState`, `refreshStaged`, `settled`, `forget`). `BoardCatalogResults`
implements it and connects itself when its module loads; the IPC handlers and the scheduler import that module, so it is connected before the
first call. The service passes on only the time and the error of the last refresh, never a board result.

`CatalogPublishKindService` used the board repository for branch tips and blobs. It now uses `OnDemandCatalogRepository`, which has the engine of
its own kind; the three methods depend only on policy values that are the same for all engines (source key, branch check, branch ref).

### Order and shared state

| What | Where it was | Now |
|---|---|---|
| Operation queue (one operation per source, root before source) | the global `catalogOperationQueue` | the same object, moved; both classes use it |
| `phases` (adding, removing), `lifecycleQueue`, `removalQueue` | `CatalogService` | `CatalogSourceService`; refresh asks through `requireSource`, with the same options and texts |
| `refreshCalls`, `inFlight` (one running refresh per source) | `CatalogService` | `BoardCatalogResults` |
| Removal waits for a running refresh before it takes the lock | read `inFlight` | `content.settled(key)`, at the same place |
| Removal in the lock: install records, files, registry, then memory | clear the result store, `refreshCalls`, `inFlight` | `content.forget(key)` does these three, in this order, as the last step |
| Rollback of an add, and orphan folders at start | clear the result store only | `content.forget(key)`; the two maps never hold a key that is not registered |
| `eCatalogSourcesChanged` | after the registry was saved, inside the lock (add, enable, move) or after it (remove) | the same |
| `eBoardCatalogRefreshed` | after a refresh in the lock, not after the first refresh of an add | the same |
| Start | the scheduler calls `initialize`, then refreshes each source; `addSource` calls `initialize` too | the same calls, on the class that owns them |
| Stop | nothing to stop; the scheduler has its own timer | the same |

### Names on disk stay

- `board-catalog-sources.json`: `src/main/catalog/catalog-source-registry.ts:56`; the format and version 2 are untouched.
- `board-sources/<key>/`: `src/main/catalog/catalog-source-service.ts:183` and `:270`, `src/main/catalog/catalog-repository.ts:86`
  (`catalog.git`) and `src/main/board-catalog/result-store.ts:71` (`refresh.json`).
- The private Git refs in each clone, `refs/persephone/board-branches/`: `src/main/catalog/catalog-branch-ref.ts`.

### Import zones

- New `mainCatalogZone`: `main/catalog/` imports neither `main/board-catalog/`, `main/board/` nor `shared/board/`.
- `mainGitZone` and the zone of `editors/base` also name the catalog folders, because modules they already refused moved there.

## Concerns

- `main.script.execute` had `boardCatalogService` in its scope. It now has `catalogSourceService` and `boardCatalogResults`; the help text
  and the scripting guide for agents name them. No test, guide or bundled script used the old name.
- `connectContent` is a late connection. A constructor argument is not possible: the services in `main/catalog/` import the source service, and only
  the layer above can make the content. Calling the service unconnected fails with an error that says so.

## Acceptance criteria

- [x] After the moves and renames alone, 4 of 525 files of the production build differ (`main.js` and the renderer chunks `api`,
  `board-git-catalog` and `tools-hub`), and with the renames applied to the old build only the renamed repository class and one comment remain.
- [x] The split changes `main.js` only. Every changed statement was read: all are the ones listed above.
- [x] The new zone reports a value import of `main/board-catalog`, an import of `main/board` and a type import of `shared/board`; the wider
  `mainGitZone` reports an import of `main/catalog`. All were tried and taken back.
- [x] `npm run typecheck` and `npm run lint` pass.
- [x] "board tags are fetched and pruned when the upstream release tag is removed" (existing, unchanged) passes with `--prod`.
- [x] Live, development app, local fixture repository: add with the trust question, add again (refused), refresh, disable, refresh while disabled
  (refused), enable, move, remove; a wrong branch and removing the default source are refused; adding, removing and refreshing at the same
  time gives the expected refusals, one shared refresh, and `eBoardCatalogRefreshed` before `eCatalogSourcesChanged`. The profile's data is as before.

No UI test had to change: none uses a renamed name.

## Files changed

| File | Change |
|---|---|
| `src/main/catalog/catalog-source-service.ts` | from `board-catalog/catalog-service.ts`, sources only |
| `src/main/board-catalog/board-catalog-results.ts` | new, the board half |
| `src/main/catalog/on-demand-catalog-repository.ts`, `catalog-publish-kind-service.ts` | branch tips and blobs from the engine of the kind |
| `src/ipc/contracts/boards.ts`, `src/ipc/main/board-handlers.ts` | IPC names |
| `src/main/mcp/ai-vision/main-script.ts`, `main-services.ts` | script scope |
| `eslint.config.mjs` | zones |
| Other files | imports and renamed identifiers |
