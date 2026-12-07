# US-2306: Boards from several sources

Epic: [EPIC-230](../../epics/EPIC-230.md); prerequisite: US-2304. This is a plan, not implementation.

## Goal

Show and install boards from enabled catalog sources in priority order, and preserve the installed source for updates, editor selection, trust, Board Info and publishing.

## Background

[EPIC-230 decisions 6–10](../../epics/EPIC-230.md) are binding. [EPIC-227](../../epics/EPIC-227.md) keeps the default source's `boards-manifest.json` display data, per-board ZIP fallback, default-only ZIP adoption and last-good/background refresh; [EPIC-229](../../epics/EPIC-229.md) decision 10 keeps one install entry per ID. See also [roadmap §§5–7](../../reviews/git-board-catalogs-roadmap.md). The board-data ID remains the root folder name, so changing it to include a source is prohibited.

Current facts: `published-boards-service.ts` fetches only the default raw manifest and default ZIP versions; `published-boards.ts` mirrors it. `CatalogRefreshResult` already contains `sourceKey`, `boards`, releases, and the newest stable/prerelease's normalized manifest; older releases have their manifest removed in `refresh-flow.ts`. A blob-less clone does not have screenshot blobs unless fetched. `boardGitCatalog.load()` pulls each source and adopts only the default. `catalog-service.ts` uses `sourceKeyForDefault` only when an RPC omits its key; `BoardCatalogSourceEntry.isDefault` identifies the default. Keep that fallback for backward-compatible default-only callers, and pass explicit keys for every source-specific call. `board-install-registry.ts` replaces by ID on `record`; `downloadBoard()` checks the destination root, so an ID installed elsewhere can currently be overwritten in the registry. `selectBoardOffer()` treats every no-source install as ZIP and requires a ZIP entry even for an installed Git update. `board-update-query.ts`, `board-updates.ts`, `board-lifecycle.ts`, and several Board Info and script lookups join on ID alone.

`SearchBoardsTab.ts` currently groups by usage and keys cards by ID; `BoardInfoEditorModel.ts` stores `catalogId`, restores it, and adds the first ID match; `BoardInfoInstallModel.ts` keys progress by ID. `custom-editor-registry.ts` retains trusted-then-bundled enumeration order rather than sorting; `board-editor-source.ts` reduces by numeric priority, keeping the first tie. `BoardSourceModel.ts` already passes `entry.source` to release, branch and commit lists, while ZIP versions use `getBoardVersions(id)`. `BoardPublishModel.open()` already has a picker but currently lists every source. `request-board-trust.ts` builds both trust disclosures without source information. The Board Info facade exposes catalog matches and `boards.searchPublished()` exposes entries; both currently have ID-only actions.

## Needs from US-2304

- [US-2304's contract](../US-2304-catalog-sources-engine/README.md) supplies `listBoardCatalogSources(): Promise<BoardCatalogSourceEntry[]>` in priority order, with `key`, `url`, `branch`, `name?`, `displayName`, `enabled`, `isDefault`, `lastRefreshedAt?`, and `lastError?: { at, code, message }`. This task consumes `key`, `url`, `branch`, `displayName`, `enabled`, and `isDefault`; status fields serve Settings. `getBoardCatalogLastResult(sourceKey)` returns the full last state, including a last-good result and possible `lastError`; `refreshBoardCatalog(sourceKey)` refreshes an enabled source.
- US-2304 specifies `addBoardCatalogSource`, `setBoardCatalogSourceEnabled`, `moveBoardCatalogSource`, and `removeBoardCatalogSource`, and `eBoardCatalogSourcesChanged: EventObject<{}>` after committed add/remove/order/enable changes. This task listens and re-reads the list; it does not manage these operations. Disabled sources skip/refuse on-demand and background refresh, retain their cached result, and the disabled default remains registered.
- `eBoardCatalogRefreshed { sourceKey }` also fires after a failed refresh. Re-read `getBoardCatalogLastResult(sourceKey)`, retain its last-good result and error, and adopt only after a successful result with no `lastError`; the event itself is not proof of success.
- US-2305 removes affected installed entries in the renderer via `board-install-registry.removeBySource` after source removal and updates the install mirrors; US-2304 does not remove them. US-2306 consumes that registry change for editor ordering and local status.

## Implementation plan

Work in two independently reviewable parts, in order. Owners below keep board rules in `src/shared/board/` and board registries. Use existing typed board RPC and `MainSnapshotMirror`/`TGlobalState`, never a new protocol, dynamic-import workaround or import-zone wrapper. `BoardInfoEditorModel.ts` and `BoardInfoEditorView.ts` may have wiring moved out but must not grow; extract their install-list/state work into collaborators. The roadmap §2.3 god files only shrink.

### Part A — source-qualified catalog, installs and priority

1. **Source mirror and data.** In `src/renderer/api/boards/board-git-catalog.ts`, retain ordered source records alongside result states, subscribe to US-2304's source-list broadcast, pull last results by explicit key, drop removed keys, and publish one reactive snapshot when source metadata/order changes. On every `eBoardCatalogRefreshed`, including failure, re-read the full state; retain the last-good result and error and do not adopt when `lastError` is present. Guard async pulls against stale results from removal/reordering; never trigger adoption for a disabled default. Keep `adoptDefaultSource()` strictly default-only. Expose lookup by key, ordered enabled sources, and default key, including disabled default for identifying ZIP installs. Use `isDefault`, not a duplicated URL comparison. On manual refresh use `refreshBoardCatalog(key)` for each enabled source and force `getPublishedBoards(true)` only if default enabled; retain last-good data on failures. `publishedBoards.load()` must wait for the source mirror and install registry before building the projection; no network on ordinary result reads.

   ```ts
   // Before: source selected implicitly for every row
   boardGitCatalog.get(installed?.source ?? boardGitCatalog.getDefaultKey() ?? "")
   // After: the candidate source is explicit; installed updates use their own source
   boardGitCatalog.get(board.sourceKey)
   ```

2. **Catalog presentation data.** Add source-qualified renderer catalog entry types and a stable identity helper in `src/shared/board/` (a tuple-encoded `[sourceKey, id]`, not concatenation with an ambiguous separator). Keep the existing raw default `PublishedBoardInfo`/`PublishedBoardsCatalog` wire contract in `src/ipc/api-param-types.ts`; define a projection with `sourceKey`, optional archive and screenshot/size, and explicit source metadata instead of inventing dummy archives or zero sizes. In `src/shared/board/published-catalog-projection.ts` reuse the normalized release manifest, `normalizeFileMasks`, `normalizeFolderMasks`, `boardUsageGroup`, and the release-validity rule extracted from `selectBoardOffer`. For every enabled non-default source, always map each board's newest valid stable release manifest to name (falling back to ID if absent), description, file/folder associations, editor kind, standalone, version and compatibility; omit screenshot and size. Ignore its `boards-manifest.json` even when present, and omit boards without a valid stable release. Keep the default source's existing manifest rows, ZIP fallback, fetch/cache and test override unchanged, including before its first Git refresh. Preserve source order and each source's existing row order; do not deduplicate IDs across sources. Normalized release manifests have no catalog `localized` field, so use their name and description as provided. No new asset RPC, refresh-result fields or validator are needed.

   ```ts
   // Before: one raw catalog
   return catalog?.boards ?? [];
   // After: one ordered projection per enabled source, keyed by [sourceKey, id]
   return enabledSources.flatMap((source) => projectSource(source, lastResult(source.key), defaultCatalog));
   ```

3. **One installed ID, explicit operation intent.** In `src/renderer/api/boards/board-install-registry.ts`, own the availability check by ID and resolve an installed entry's source as `entry.source ?? defaultKey`; expose a source-qualified conflict result with installed root and source metadata. Reuse `BoardRoot` and reload before mutations. Separate fresh install from update/switch: fresh installs refuse *any* existing ID, even same root or untrusted/ZIP; legitimate updates/rollbacks address the installed entry and its own source. In `board-install.ts`, `board-git-install.ts`, `board-published-install.ts`, and `BoardInfoInstallModel.ts`, check ID after registry reload **before** folder deletion, network, extraction, or Git checkout, and recheck immediately before recording. Do not let `record()` silently replace a different root/source on fresh install; retain an explicit same-entry update path for adoption, switches and Publish. Surface a localized refusal naming the installed source (ZIP = default); if its source record is unavailable, identify it by key rather than guessing. `installedBoards.json` stays one entry per ID and `<parent>/<id>` stays unchanged. Preserve EPIC-227 decision 11’s reload-before-write, non-transactional cross-window model; do not invent a lock/ack protocol. Recheck after asynchronous work and report a conflict without replacing the existing entry if another window won.

   ```ts
   // Before: only the selected destination is checked
   let installed = boardInstallRegistry.getByRoot(root);
   // After: fresh install checks ID globally before touching the destination
   const conflict = boardInstallRegistry.getById(entry.id);
   if (conflict) throw installedIdConflict(conflict);
   ```

4. **Offers, updates and version lists.** Make `src/shared/board/board-offer.ts` own source-matching and ZIP eligibility: an uninstalled default row may choose a valid Git release or its own ZIP; a non-default row requires its own valid Git release and never falls back to the default ZIP; an installed Git board uses only its recorded source and never ZIP; a ZIP board belongs to default and may adopt only there. Do not require a display/ZIP row for a Git update. An enabled check must suppress updates even when a disabled source has a cached last-good result; it must not prevent a board running. Keep moved-tag, pinned and compatibility rules using `isPinnedBoardRef`, `hasMovedBoardTag`, and `compareVersions`. Apply this in `board-update-query.ts`, `board-updates.ts`, `board-lifecycle.ts`, `board-published-install.ts`, `published-boards.ts`, and `BoardSourceModel.backToLatestRelease()`. Replace `Map<id, row>`/`.find(id)` with `[sourceKey,id]` lookup; for an installed board derive source from its registry entry, including ZIP default. Git versions/branches/commits continue using `listGitBoardReleases(entry.source, id)`, `listGitBoardBranches`, `listGitBoardCommits`; ZIP `getBoardVersions(id)` is default-only. Explicit-version install must query the chosen source's Git releases and enforce valid matching releases, not require ZIP versions. Revalidate source/enabled state and target after asynchronous prompts.

5. **Editor priority and install candidates.** Add one comparator in `src/shared/board/board-editor-priority.ts`: descending relevant manifest priority, then local (no catalog install entry, including bundled/local) before catalog-installed, then ascending source registry index; stable prior enumeration order for complete ties or missing/removed source. ZIP maps to default; disabled installed sources retain their registry order and remain usable. In `custom-editor-registry.ts`, join trusted roots to `boardInstallRegistry.getByRoot()` using `BoardRoot`, obtain ordered keys from the source mirror, and apply the comparator in the registry's file and folder query ordering with the appropriate `priority`/`folderEditorPriority` (content candidates retain stable tie order). Subscribe to install/source changes, rebuild or re-sort and notify; clean up subscriptions. Avoid a registry–catalog import cycle by passing plain snapshots into the shared comparator.

   ```ts
   // Before: reduce retains whichever equal-priority entry happened to be first
   item.priority > best.priority ? item : best
   // After: registry returns comparator-ordered matches; first wins after eligibility filter
   const winner = boards[0];
   ```

   Apply the same to folder resolution in `board-editor-source.ts`; keep file host eligibility filtering before choosing the winner. For `switchCandidates()` file and folder, use the registry's ID availability check for `catalogBoardsForFile/Folder`: only a truly uninstalled ID can cause the install candidate; an installed but untrusted match must not be advertised as a fresh install. Preserve the existing Board Info navigation affordance when already in Board Info.

**Part A handoff:** Finish steps 1–5 and run `npm run typecheck` and `npm run lint` before handing off. Adjust `src/renderer/editors/tools-hub/SearchBoardsTab.ts`, `src/renderer/editors/board-info/BoardInfoInstallModel.ts`, `BoardInfoEditorModel.ts`, `BoardInfoEditorView.ts`, `src/renderer/api/boards.ts`, and `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts` minimally for the source-qualified projection and optional archive/size: propagate the new types, guard absent assets and use a deterministic source-qualified lookup where required. Also update affected declarations in `src/renderer/api/types/boards.d.ts` and `board-info-editor.d.ts` if their existing required size prevents compilation. Do not use dummy archives or sizes. Keep god files from growing by extracting any needed wiring into collaborators. Part B completes source labels, duplicate-row actions, selection, script contracts and presentation; it can start in a fresh session from this document and Part A's passing tree.

### Part B — surfaces, automation and validation

6. **Published list and Board Info install tiles.** In `src/renderer/editors/tools-hub/SearchBoardsTab.ts`, replace ID-only card/list keys and open actions with the source-qualified identity, render source `displayName` when more than one source is enabled, omit size/screenshot when absent, and show the localized installed-source conflict on every duplicate row with its install action disabled. Only the owning source row may show its installed/update state and Properties/Update; other rows explain the conflict. Existing usage groups reorder sources globally, so render a single labeled list ordered by source then existing row order (do not create source groups); retain search and existing filters. Update `detailsKey` for source, enabled-count, conflict and optional assets so reactive changes redraw.

   Pass `{ catalogId, sourceKey }` through `src/renderer/editors/board-info/open-board-info.ts` and persisted Board Info state/restore; old saved ID-only state resolves deterministically to the first enabled source in priority order. Move match selection, identity-keyed progress/cancel, and tile rendering from `BoardInfoEditorModel.ts`/`BoardInfoEditorView.ts` into `BoardInfoInstallModel.ts` and a new `components/BoardInfoInstallListView.ts`; keep the original files no larger. Source-qualify all `listEntries().find(...)`, tile IDs, actions, `register`, `deleteDownload`, and active download state; source cannot change beneath an active action. `BoardInfoInstallModel.download()` checks duplicate before its existing folder-delete confirmation, and uses the exact projected source and optional archive. Keep normal trust/register flow for an already downloaded owning row.

   ```ts
   // Before
   openBoardInfoPage({ catalogId: id });
   // After
   openBoardInfoPage({ catalogId: id, sourceKey: entry.board.sourceKey });
   ```

7. **Trust and Board Info provenance.** Add a small board-registry-owned source resolver using `boardInstallRegistry.getByRoot`, `BoardRoot` and the source mirror. `request-board-trust.ts` loads it for both first-trust and permission-change dialogs; pass optional `{ displayName, url, branch }` through `src/renderer/api/dialogs/TrustBoardDialog.ts`, render it in `src/renderer/ui/dialogs/TrustBoardDialogView.ts` beside the path. Local boards have no source line; ZIP uses default even when disabled. Add the same information to `BoardInfoSourceController.ts` and `components/BoardInfoSourceAreaView.ts` for both Git and ZIP installs, reactively updating on rename/reorder/enable. Keep it visible even if updates are disabled. Reflect the disclosure in `src/renderer/scripting/ai-vision/dialogs/trust-board.ts` if it copies dialog props. Never derive source from the board manifest or guess the default for a Git entry.

8. **Publish.** `BoardPublishModel.open("publish")` consumes `listBoardCatalogSources()`, filters `enabled`, preserves order, labels from `displayName` with URL and branch, and preselects the first. `components/BoardPublishDialogView.ts` already has `SelectView` and `board.publishNoSources`; retain it and disable submission when none. Re-read/validate enabled source before `selectSource`, `listPublishFiles`, and submit, including script facade entry points; a source disabled while the dialog is open cannot be newly published to. Existing `publishLocalGitBoard()` keeps the selected `sourceKey` and its ID conflict check. Push and Release continue using `entry.source` in `board-git-publish.ts`, without a picker or behavioral change.

   ```ts
   // Before
   const options = sources.map((source) => ({ ...source, label: `${source.url} (${source.branch})` }));
   // After
   const options = sources.filter((source) => source.enabled).map(sourceOption);
   ```

9. **Script and AI surfaces.** In `src/renderer/api/types/boards.d.ts` and `src/renderer/api/boards.ts`, add `sourceKey` and `sourceDisplayName` to `searchPublished` rows and optional `sourceKey` to `downloadPublished` and `installPublished` options. In `src/renderer/api/types/board-info-editor.d.ts` and `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts`, expose those source fields on matches and add optional `sourceKey` to `cancelDownload`. ID-only calls select the first enabled matching source; for installed IDs use the installed source. Cancellation follows the same resolution. Version lookup uses the installed source, or for an uninstalled ID with no `sourceKey`, the first enabled source that lists it; an optional selector chooses a source explicitly. Keep `size` optional where absent; never invent zero. Briefly update `src/renderer/scripting/ai-vision/namespaces/boards.ts` and facade help to explain source selection. These host scripting surfaces do not change `window.persephone` or `BOARD_BRIDGE_VERSION`.

10. **Copy, checks and manual scenarios.** Add all new user-visible labels, empty/conflict/disabled/error text to flat catalogs in `src/shared/i18n/en/board.ts`, `tools.ts` and `dialogs.ts` as appropriate, using `t()` with whole-message placeholders; use `englishMessage()` where a UI message is also agent-facing. Use only `theme/color` tokens. Run `npm run typecheck` and `npm run lint`; no unit tests or harnesses. Manually exercise two enabled sources in both orders with a colliding ID, a default ZIP install, Git installs, non-default sources both with and without `boards-manifest.json` (both ignored), differing editor priorities and ties, source disable/re-enable/removal, failed refresh with last-good cache, two windows, and no enabled sources. Verify explicit and ID-only script paths, Board Info restoration and both trust modes; check that no file or registry entry changes after a refused duplicate. Record actual checks and results at implementation time. Translation to all packs happens at epic completion under `doc/agents-common.md`.

## Concerns

- US-2304 must provide the specified `eBoardCatalogSourcesChanged` event along with the existing `listBoardCatalogSources`, `getBoardCatalogLastResult`, `refreshBoardCatalog`, and `eBoardCatalogRefreshed` APIs. Its fields, event name and behavior above are the integration contract, not a request to reopen decisions.
- The existing registry is renderer-written with reload-before-write, not an atomic cross-window transaction (EPIC-227 decision 11). Simultaneous fresh installs can race; recheck before recording and never knowingly replace a different entry, but do not claim cross-window atomicity or add an ad-hoc locking protocol. Verify sequential two-window behavior and document the residual concurrent race.
- Git-only manifests do not contain ZIP sizes or screenshots. Optional types must propagate through UI and script contracts without accessing `archive.size` blindly. Refresh results retain only the newest manifests; explicit older Git versions need `listGitBoardReleases` and checkout validation, not the display projection.
- `boards-manifest.json` is fetched only for the built-in source; non-default catalogs ignore it even if present. Preserve cached last-good data on fetch errors and avoid leaking credentials into URLs, errors or script data.
- No EPIC-230 decision is impossible in the inspected code. Current root-only duplicate checks and usage grouping contradict the intended future behavior and are implementation work, not reasons to change decisions. The existing no-transaction design leaves a concurrent cross-window race; achieving a stronger guarantee would require a separate shared transaction design.

## Acceptance criteria

- [ ] Enabled sources appear in registry order, each source's rows retain its catalog order, duplicate IDs remain separate and show source labels whenever more than one source is enabled; disabled sources disappear without a fetch. Source-list and refresh broadcasts update every window.
- [ ] Default display metadata and per-board ZIP fallback remain intact; every non-default source ignores `boards-manifest.json` and uses valid newest-stable-release manifest data without screenshot or size. No cross-source ZIP fallback.
- [ ] Any fresh install of an already installed ID is refused before files change, names the installed source including ZIP default, and is refused after another window has registered the ID; updates, switches, versions and Board Info lists use only the installed source. Default-only ZIP adoption, pins and data roots are preserved.
- [ ] File and folder priority use the same comparator: numeric priority first, local on tie, then source order; file host filters and existing content behavior remain correct. Install candidate and all install buttons agree on ID availability.
- [ ] Both trust modes and Git/ZIP Board Info show the correct display name, URL and branch; local boards do not acquire invented provenance. Disabled installed boards continue running and receive no update offers.
- [ ] Publish offers only enabled sources in order and selects the first; empty and mid-dialog disable cases are handled. Push/Release stay tied to the installed source.
- [ ] Catalog and Board Info script/AI results identify each source, operations can target duplicate rows and old ID-only calls are deterministic. No bridge version change without a real bridge change.
- [ ] Typecheck and lint pass; the manual scenarios above are recorded. No tests or harnesses are added.

## Files changed

| File | Planned change |
| --- | --- |
| `src/shared/board/board-offer.ts`, new `src/shared/board/board-editor-priority.ts` and new `src/shared/board/published-catalog-projection.ts` | Source-aware offer, single ordering, projection and row identity rules. |
| `src/renderer/api/boards/board-git-catalog.ts`, `published-boards.ts` | Ordered source mirror, broadcasts, projection, refresh and subscriptions. |
| `src/renderer/api/boards/board-install-registry.ts`, `board-install.ts`, `board-git-install.ts`, `board-published-install.ts`, `board-lifecycle.ts`, `board-update-query.ts`, `board-updates.ts` | ID guard, explicit install/update intent, source-scoped offers and update joins. |
| `src/renderer/api/boards/custom-editor-registry.ts`, `board-editor-source.ts` | Shared comparator and correct install candidates. |
| `src/renderer/editors/tools-hub/SearchBoardsTab.ts` | Ordered source-qualified cards, provenance and conflict UI. |
| `src/renderer/editors/board-info/open-board-info.ts`, `BoardInfoEditorModel.ts`, `BoardInfoEditorView.ts`, `BoardInfoInstallModel.ts`, new `components/BoardInfoInstallListView.ts` | Source-qualified navigation, persisted selection, install state and extracted tiles; god files do not grow. |
| `src/renderer/editors/board-info/BoardInfoSourceController.ts`, `BoardSourceModel.ts`, `components/BoardInfoSourceAreaView.ts`, `BoardPublishModel.ts`, `components/BoardPublishDialogView.ts` | Source display, own-source actions and enabled Publish picker. |
| `src/renderer/api/boards/request-board-trust.ts`, `src/renderer/api/dialogs/TrustBoardDialog.ts`, `src/renderer/ui/dialogs/TrustBoardDialogView.ts`, `src/renderer/scripting/ai-vision/dialogs/trust-board.ts` | Provenance in both trust disclosures and agent surface. |
| `src/renderer/api/boards.ts`, `src/renderer/api/types/boards.d.ts`, `src/renderer/api/types/board-info-editor.d.ts`, `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts`, `src/renderer/scripting/ai-vision/namespaces/boards.ts` | Source-aware scripting, versions, optional sizes and help. |
| `src/shared/i18n/en/board.ts`, `tools.ts`, `dialogs.ts` | Localized user-facing copy. |

**Files that need NO change in US-2306:** `src/main/board-catalog/catalog-repository.ts`, `src/main/board-catalog/refresh-flow.ts`, `src/main/board-catalog/result-store.ts`, `src/main/published-boards-service.ts`, `src/shared/board/catalog-result.ts` and `src/ipc/api-param-types.ts` (consume the US-2304 result and unchanged default ZIP path; no non-default display-manifest or screenshot changes); `src/ipc/contracts/boards.ts` and `src/ipc/main/board-handlers.ts` (consume US-2304's existing contract; no asset RPC); `src/renderer/api/boards/board-git-adoption.ts` (US-2304 guards default-only adoption); `src/renderer/api/boards/board-git-publish.ts` (already records selected source and Push/Release use installed source, unless enforcing enabled Publish at the coordinator requires a small guard); `src/shared/board/board-data-id.ts` (identity is unchanged); `src/main/board-catalog/board-checkout.ts` (checkout already takes source key); `src/board-shim.ts` and bridge version/history (no `window.persephone` change); `doc/active-work.md` and `doc/epics/EPIC-230.md` (explicitly out of scope). Reassess a listed no-change file only if implementation uncovers a concrete dependency, not as a pretext for moving rules outside their owners.
