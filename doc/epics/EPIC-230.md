# EPIC-230: Several board catalogs

## Status

**Status:** Completed
**Created:** 2026-12-07
**Completed:** 2026-12-07

## Overview

Epic 4, the last epic of the [git board catalogs roadmap](../reviews/git-board-catalogs-roadmap.md) (section 7), from
[US-2288](../tasks/US-2288-built-in-git-board-catalogs/README.md). EPIC-226 built a source registry that only the
engine could write; this epic lets the user add, remove, order and disable catalog sources in Settings (for example a
team catalog in an Azure DevOps repo next to `persephone-boards`), and makes every board surface (published list,
install and update, editor resolution, Trust board dialog, Board Info, Publish) work with more than one source.

## Goals

- Settings lists the catalog sources (name, URL, branch, status); the user adds, removes, orders and disables them.
- Adding a catalog is confirmed as a trust decision; sign-in goes through the bundled Git Credential Manager; failures
  come back as clear errors (sign-in failed, repository not found, branch not found, no `catalog.json`, network).
- The published-boards list shows boards from every enabled source; installs and updates come from the board's own
  source.
- The source shows in the Trust board dialog and on Board Info; Publish lets the user pick the source.
- Open item 6 (data id with several catalogs) and the editor priority between sources are decided and built.

## Decisions

Made by the agent running this epic (the user delegates such decisions); the roadmap links here.

1. **Registry v2: order, name, enabled.** `board-catalog-sources.json` becomes `{ version: 2, sources: [{ key, url,
   branch, name?, enabled }] }`; the array order is the priority. A v1 file is upgraded on load (every source enabled,
   no name). The display name is the user's `name`, else derived from the URL (`owner/repo`, plus `· branch` when the
   branch is not the repo's usual `main`). Owners: source rules (URL normalization, display name) in
   `src/shared/board/catalog-source.ts`; persistence in `src/main/board-catalog/source-registry.ts`; operations on
   `CatalogService`. Typed RPCs on the existing board contract (`src/ipc/contracts/boards.ts`), no new protocol code.
2. **The default source (`persephone-boards`) cannot be removed but can be disabled.** A disabled source is not
   refreshed (on demand or in the background), is hidden from the published list and the Publish picker, and offers no
   updates; boards installed from it keep working, and enabling it again brings updates back. Reason: a machine that
   only uses a team catalog (or blocks GitHub) should not fetch `persephone-boards` every day, while removing the
   default would leave nothing to reset to.
3. **Adding = confirm, register, first refresh; a failed first refresh rolls the add back.** The Settings form takes
   URL, branch (default `main`) and an optional name. Before anything touches the network, a confirmation names the
   URL and says that boards from it can run code on this computer. The first refresh is where Git Credential Manager's
   sign-in window can open, so it gets the longer network deadline that EPIC-229 gives pushes. If it fails, the source
   is removed again (folder included) and the error is shown; nothing half-added stays in the list. A later refresh
   failure keeps the source and shows its error in the list (EPIC-226 keeps the previous result).
4. **A username in an HTTPS URL is stripped, a password is refused.** Azure DevOps "Clone" URLs look like
   `https://<org>@dev.azure.com/<org>/<project>/_git/<repo>` (EPIC-226 note); other hosts copy URLs with a username
   too. The username carries no secret and Git Credential Manager finds the account by host and path
   (`useHttpPath` for dev.azure.com), so it is dropped for every HTTPS host. `user:password@` still refuses, so a token
   never reaches the registry file.
5. **Errors are classified once, from git's own output**, by a shared rule in `src/shared/board/` (codes: sign-in
   failed, repository not found, branch not found, no `catalog.json` / invalid catalog, network, other). The engine
   returns the code with git's message; the UI shows a translated sentence plus the detail. No host-specific parsing
   beyond git's and Git Credential Manager's messages.
6. **Open item 6, the same board id in two catalogs: one installed board per id, and the data id does not change.**
   `boardDataIdFromRoot()` keys the board-data folder (`board-data/<id>`, `board-process-environment.ts`) by the root's
   folder name, which is the board id for every install. Two installs of one id from two sources would share that
   data folder even with separate roots, and putting the source into the data id would change it for boards that
   already became git boards in place (EPIC-227 adoption, EPIC-229 publish) and lose their data. So the published list
   shows a board id once per source, labeled, but installing an id that is already installed (from any source or the
   zip catalog) is refused with a message naming the installed board's source; the user uninstalls it first. The
   install registry keeps one entry per id (EPIC-229 decision 10 already relies on that); install roots stay
   `<parent>/<id>`. An installed board's updates and Board Info lists come from its own `source` only.
7. **The published list is labeled, not grouped.** Entries are ordered by source priority, then as today; each entry
   shows its source name when more than one source is enabled (one source: the list looks as it does today). Entries
   for every source other than `persephone-boards` are built from the git refresh's newest stable release manifest (no
   screenshot, no download size: a blob-less clone holds neither); a `boards-manifest.json` in another source is
   ignored, because its archive URLs and screenshots point at that repo's release assets and files, which would need a
   second, per-host asset path. Reason for labels: grouping would split the same id's entries apart and needs a second
   layout; a label answers "where is this from" with no new UI structure.
8. **Editor priority between sources.** The manifest's `editorPriority` decides first, as today. On a tie, a local
   board (not catalog-installed) wins, then boards in Settings source order. One shared comparator in
   `src/shared/board/`, applied where the board registry orders its entries, so every consumer agrees.
9. **Source shown on the Trust board dialog and on Board Info** for a catalog-installed board: the source's display
   name plus URL and branch. A zip install belongs to the default source.
10. **Publish picks among the enabled sources**, the first in Settings order preselected. Everything else about
    Publish, Push and Release stays as EPIC-229 built it (Push and Release use the board's own source).
11. **Removing a source with installed boards:** the confirmation lists them; their install entries are dropped (the
    folders, trust, grants and data stay), so they become local boards with no updates. Reason: deleting user folders
    on a Settings click would be destructive; keeping entries that point at a removed source would leave dead update
    paths.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2304](../tasks/US-2304-catalog-sources-engine/README.md) | Catalog sources engine: registry v2, add/remove/order/enable, URL cleanup, error codes | Done |
| [US-2305](../tasks/US-2305-settings-board-catalogs/README.md) | Settings: Board catalogs section (list, add with trust confirmation, order, disable, remove) | Done |
| [US-2306](../tasks/US-2306-boards-from-several-sources/README.md) | Boards from several sources: published list, install/update, editor priority, source in Trust dialog, Board Info and Publish | Done |

Order: US-2304 first; US-2305 and US-2306 build on its RPCs.

## Not in this epic

- Azure DevOps write tests, pull requests on Azure DevOps (roadmap's Azure DevOps test task).
- Linux checks (roadmap's Linux test task).
- Removing the zip catalog (a later release, roadmap section 8).
- Adding a catalog from a link (open item 8: Settings only for now).

## Notes

### 2026-12-07
- Epic created. Test catalog: private GitHub repo `andriy-viyatyk/persephone-catalog-test` (branches `main` with
  `foo`, `foo-v2`, `bar`; `feature-x`; `pb-mirror`, a `persephone-boards` mirror with `catalog.json`, which collides
  with the default source's ids; `publish-test`). A branch `no-catalog` (one orphan commit, no `catalog.json`) was
  added for the error test and is deleted at the end of the epic.
- US-2304 implemented (Codex, Luna) and verified live in dev Persephone through the main-script context
  (`boardCatalogService.addSource`): invalid URL and `user:pw@` URL refused before any network; missing repo →
  `repository-not-found`; missing branch → `branch-not-found`; branch without `catalog.json` → `invalid-catalog`;
  unresolvable host → `network`; re-adding the default → refused as already registered; failed adds left no
  `board-sources/<key>` folder. `https://<user>@github.com/...` was stored without the username. Two test sources
  added, reordered and one disabled: the registry file is version 2 in that order, and a refresh of the disabled
  source is refused. Lint found three `preserve-caught-error` errors Codex reported as passing; fixed (`cause` is the
  caught error). Not verified: Azure DevOps sign-in (no Azure DevOps catalog; part of the roadmap's Azure DevOps test
  task), v1 migration of a real v1 file (the dev profile's file was upgraded on load, not inspected before), two
  windows.
- US-2305 implemented (Codex, Luna) and checked live in Settings → Integrations → Board Catalogs: the list shows the
  sources in order with status; adding `publish-test` through the form showed the trust confirmation, refreshed and
  listed it; adding a missing repo showed "Repository not found." plus git's detail; Move up and the Enabled checkbox
  changed the engine's order and state; Remove (no installed boards) removed the source. Fixed after the check: the
  Retry button showed although nothing had failed (the button's display rule beats its `hidden` attribute, so a plain
  holder is hidden), the source list now comes before the add form, the last-refresh line shows the time too, and the
  remove confirmation has its own sentence when no boards are installed from the source. Remove with installed
  boards is checked with US-2306.
- US-2306 Part A (Codex, Luna): source-qualified catalog projection, one-install-per-id guard, source-aware offers and
  updates, editor-priority comparator. A cold start then left the renderer unresponsive (window painted, every
  renderer call timed out, one core busy): a feedback loop. Part A made `publishedBoards.load()` load the git mirror
  and the install registry, `boardGitCatalog.load()` re-synced and notified on every call, and the install registry
  notified on every load, while their subscribers (published list, Board toolbar, editors tree, editor registry)
  call those loads, so each notification fanned out into more loads. Fixed: the git mirror loads once (events keep it
  current; `sync()` re-reads for actions that just changed a catalog), no-op updates no longer notify, and the
  published list loads the install registry only when it is not loaded. After a cold start both test sources' boards
  appear in `boards.searchPublished()` next to the default source's.
- US-2306 Part B (Codex): source-qualified published rows and Board Info actions, source provenance in trust and
  properties, enabled-source Publish picker with revalidation, and source-aware scripting/version selection. Board Info
  install selection and tiles moved to collaborators; `BoardInfoEditorModel.ts` is 717 lines and
  `BoardInfoEditorView.ts` is 505 lines (HEAD: 726 and 641). `npm run typecheck` passed with 18 strict folders and
  zero errors; `npm run lint` passed with the describe-table check.
- US-2306 checked live after Part B, with the test repo's `main`, `feature-x` and `pb-mirror` branches registered as
  sources: `boards.searchPublished()` rows carry `sourceKey` and `sourceDisplayName`; `foo` downloaded from `main`,
  then downloading `foo` from `feature-x` was refused ("Board foo is already installed from
  andriy-viyatyk/persephone-catalog-test. Uninstall it before choosing another catalog copy."), and `chess` from
  `pb-mirror` was refused naming `persephone-boards` (the user's installed copy was not touched); the Search boards
  list labels each row with its source and shows the pb-mirror `chess` row with the conflict sentence and a disabled
  Install; the Trust board dialog for the downloaded `foo` carried the source (name, URL, branch) and was cancelled;
  removing the `main` source in Settings listed `foo` in the confirmation, dropped its install entry and kept its
  folder. Not checked live: editor priority between sources (no two test boards claim the same mask; the comparator is
  one function in `src/shared/board/board-editor-priority.ts`), the Publish source picker, Board Info's source line
  for an installed board, Azure DevOps.
- Cleanup: all test sources removed (only the default source is registered, its folder is the only one under
  `board-sources/`), the scratch `foo` folder deleted, the `no-catalog` branch deleted from the test repo; the
  user's installed boards and data were not touched.
- Completion (Codex, Luna): `/review` found no clear defect; its one judgement-level note is the existing
  reload-before-write install registry, which does not serialize installs or removals across windows (EPIC-227
  decision 11, unchanged). `/document` updated `key-files.md`, `overview.md` and `editors.md`; `/userdoc` updated the
  Settings, published boards and trust guides. 55 new messages translated into all 17 packs: `npm run i18n:check`
  1967/1967 for every pack, `npm run guides:check` passed (142 pages).
