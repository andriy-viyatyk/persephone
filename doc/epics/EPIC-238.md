# EPIC-238: Catalog source owner

## Status

**Status:** Completed
**Created:** 2026-12-10
**Completed:** 2026-12-10

## Overview

Roadmap item **2.1** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.3, "named
rules, not inline re-spellings"). In the renderer, the rule "which catalog source owns this installed board"
(`installed.source ?? boardGitCatalog.getDefaultKey()`) is spelled inline about 30 times, and "is that source enabled"
is asked over IPC about 12 times although the `BoardGitCatalog` mirror already knows. Installing or switching a version
(Git release or ZIP archive) has six entry points with diverging rules. Error codes and their messages are re-spelled
in main and renderer. Catalog source management (add, remove, enable, move) lives in a settings view-model with its
own source list. In main, `CatalogService` spreads one source's lifecycle over five maps and several guard subsets.

This epic gives each rule one named owner and makes the call sites ask it (guardrail 8). It is a refactor: persisted
files (`installedBoards.json`, `board-catalog-sources.json`, `refresh.json`), IPC contracts, coded errors, UI element
names and the agent-facing `app.boards` signatures and error texts do not change, except where a task records a
deliberate change.

Findings: CAT-1, CAT-2, CAT-6, CAT-7, CAT-8, CAT-9, CAT-10 and the open parts of CAT-12 (area report
[01](../reviews/archive/refactoring-2026-12/01-board-catalogs.md)). EPIC-235 (roadmap 1.2) already did CAT-3, CAT-4, CAT-5,
CAT-11 and the Git version compare from CAT-12, and built `src/main/git/`, `board-index-store.ts`,
`board-remote-update.ts` and `isCatalogSourceKey`; this epic builds on them.

## Goals

- One owner of "the owning catalog source of an installed board" and of "is this source enabled": query methods on
  the renderer mirror `boardGitCatalog`, plus `publishedBoards.entryForInstalled(installed)`. No file outside
  `board-git-catalog.ts` spells `.source ?? …getDefaultKey()`, and no renderer flow calls
  `api.listBoardCatalogSources()` except the mirror itself.
- One owner of "change what is installed" (`board-version-install.ts`): list versions, install latest, install an
  explicit version. The Git-or-ZIP choice for an explicit version is one shared function beside `selectBoardOffer`,
  with the prerelease policy as an argument. `app.boards.*`, Board Info and updates become thin callers. Fixes the
  remaining CAT-2 divergences.
- Catalog error codes listed once (`catalog-error.ts`); checkout and publish code-to-message mapping written once in
  the renderer; renderer Git flows throw translated messages.
- One installed-entry comparator, one "required Git checkout fields" check and one "after an installed board changed"
  refresh step.
- Board Info's source section reads derived state (current ref, pinned, latest release) from its model; the view and
  the facade derive nothing themselves.
- Catalog source management (add, remove, enable, move, refresh) moves out of the settings section model into a
  renderer domain module that `app.boards` and agents could reuse; the settings section renders the mirror.
- `CatalogService` keeps one source-phase map and one guard with the disabled-source policy written next to it;
  dead code from CAT-12 goes.

## Design (shared by all tasks)

**Owners.**

- `src/renderer/api/boards/board-git-catalog.ts` (`boardGitCatalog`, the renderer mirror) owns:
  - `owningSourceKey(installed: InstalledBoardEntry | undefined): string | undefined` — `installed.source` for a Git
    install, the default source key for a ZIP install (no `source`), `undefined` when there is no installed entry or
    no default source is known. One value for the "default key missing" case (`undefined`); call sites that need a
    display label pick their own fallback text once.
  - `isSourceEnabled(key: string | undefined): boolean` — reads the mirror.
  - A public way to re-read the source list once after an `await` (TOCTOU re-checks), instead of an IPC read at the
    call site. It must not re-pull every source's last result.
- `src/renderer/api/boards/published-boards.ts` owns `entryForInstalled(installed)` (the catalog entry of the owning
  source), because it holds the published catalog.
- `src/renderer/api/boards/board-install-registry.ts` owns `sameInstalledBoardEntry(a, b, options?)` and
  `requireGitCheckout(entry)` (translated error).
- `src/renderer/api/boards/installed-board-refresh.ts` (new, leaf module) owns `afterInstalledBoardChanged(root)`
  (display-text invalidation, install registry load, board registry reload, custom editor refresh). A method on
  `boardLifecycle` would close an import cycle with `board-git-install.ts` (guardrail 5).
- `src/renderer/api/boards/board-git-errors.ts` (new) owns checkout and publish code-to-message mapping, built on
  `isCoded` from `src/shared/coded-error.ts`.
- `src/renderer/api/boards/board-version-install.ts` (new, collaborator class) owns version listing and install
  routing; `src/shared/board/board-offer.ts` gains `selectExplicitRelease(...)`.
- `src/renderer/api/boards/board-catalog-sources.ts` (new) owns source add, remove, enable, move and refresh. The
  confirmation dialog is passed in by the caller.
- `src/shared/board/catalog-error.ts` owns `CATALOG_ERROR_CODES`, `isCatalogErrorCode` and `catalogErrorCodeOf`.
- `src/main/board-catalog/catalog-service.ts` owns the source phase map and the one `requireSource` guard.

**Unchanged contracts.** `installedBoards.json` (a ZIP install keeps "no `source`"), `board-catalog-sources.json`,
`refresh.json` (persisted `CatalogErrorCode` values and release `error` strings), the `BoardsApi` IPC contract, coded
errors crossing IPC, `board-catalog-*` UI element names, the `app.boards` method signatures and their error texts,
the Board Info facade's `gitSource` shape, and the published tag format `<id>-v<version>`.

**Source removal order (decision, see Notes).** Removal keeps today's order: detach the boards (drop their install
entries, they become local) first, then remove the source in main. The confirm text, the guide and the failure
message are written for this order.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2340](../tasks/US-2340-owning-source-queries/README.md) | Owning-source and enabled-source queries on the mirror | CAT-1 | Done |
| [US-2341](../tasks/US-2341-installed-entry-rules-and-git-errors/README.md) | Installed-entry rules, Git error messages and translated renderer errors | CAT-6 (renderer), CAT-7 | Done |
| [US-2342](../tasks/US-2342-catalog-service-lifecycle/README.md) | `CatalogService` source lifecycle, catalog error codes in main, dead code | CAT-10, CAT-6 (main), CAT-12 | Done |
| [US-2343](../tasks/US-2343-board-version-installer/README.md) | One install and version-switch owner | CAT-2 | Done |
| [US-2344](../tasks/US-2344-board-info-source-state/README.md) | Board Info source state in the model | CAT-8 | Done |
| [US-2345](../tasks/US-2345-catalog-source-management/README.md) | Catalog source management out of the settings view-model | CAT-9 | Done |

Order: US-2340 and US-2342 first (renderer and main, independent), then US-2341, then US-2343, US-2344 and US-2345.

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision: source removal keeps the detach-first order; no rollback.** EPIC-233 found today's order deliberate
  (BUG-14): the confirm dialog and the guide say the boards "become local", and the failure message says so. The
  alternative (main removal first, or roll back the install entries on failure) is worse here: main deletes the
  source folder before it drops the registry record, so a failed removal can leave a half-deleted clone, and restored
  install entries would then point at it. US-2345 moves the protocol into a domain owner and keeps the order and all
  texts. Recorded instead of an atomic removal.
- **Verification.** `npm run typecheck` (strict gate 0 errors) and `npm run lint` after every task; `npm run
  build-prod` once. Live in a dev instance against a private test catalog: add a source, move it, refresh, disable and
  enable it (a disabled source's entries leave the catalog); `getPublishedVersions` for a Git source (real
  `minAppVersion`) and the default source (ZIP history); `downloadPublished` of an explicit Git version; version
  switches with `installPublished` (Git on the custom source, Git on the default source, with and without
  `sourceKey`); the id-conflict text; `checkPublishedUpdates` reporting the custom-source update; remove with an
  installed board (confirm text, Cancel, Remove, the board becomes local). UI tests `boards/catalog`, `boards/info`,
  `boards/published`, `boards/lifecycle`: 25 passed, 1 failed (the known US-2324 rollback `updateAvailable`
  assertion; the ZIP rollback before it passes). Not verified live: a fresh ZIP install (every default-source version
  has a Git release, so the ZIP fallback is not reachable with the real catalog), the Tools-hub update button
  (`runBoardUpdate`).
