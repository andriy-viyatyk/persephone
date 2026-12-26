> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 01 Board catalogs and git: refactoring review

## Summary

The Git catalog work (EPIC-225 onward) follows the guardrails at the boundaries. Every new call goes through the typed `BoardsApi` contract with timeout exemptions. No new correlators or envelopes were added. The source, format, release-tag and error rules sit in `src/shared/board/`, and `selectBoardOffer` is the one place that picks Git or ZIP for an offer. The main-process engine is split into small services that serialize through `CatalogOperationQueue`.

The drift is inside the layers. In main, each service (`board-checkout`, `board-publish`, `board-release`, `catalog-repository`) carries its own copy of the Git plumbing helpers: object-id regex, NUL and tree-entry parsers, size limits, bounded runners, temp-index handling and request validation. Push, Release and Publish each carry their own copy of the push-and-retry loop. In the renderer, the rule "which catalog source owns this installed board" is spelled inline about 30 times in 13 files, including a view and the scripting facade. The "install this version" decision has six entry points with slightly different rules, and one of them is broken for non-default sources.

**The three biggest problems:**
1. **The owning-source rule `installed.source ?? defaultKey` and the "is that source enabled" check are re-derived everywhere** (about 30 inline copies, plus 12 IPC round trips that bypass the renderer mirror) (CAT-1).
2. **Install and version-switch routing is spread over six entry points with diverging validation.** `app.boards.downloadPublished` cannot install an older version from a custom catalog (CAT-2, bug B1).
3. **The main-process Git plumbing is copied per service.** There are three bounded runners, five object-id regexes with two different rules, four tree-entry and NUL parsers, ten source-key regexes, three private-index builders and three push/retry loops (CAT-3, CAT-4, CAT-5).

## Findings

### CAT-1: The owning catalog source of an installed board is re-derived about 30 times
- **Priority:** P1
- **Effort:** M
- **Where:**
  - `installed.source ?? boardGitCatalog.getDefaultKey()` inline: `src/renderer/api/boards/published-boards.ts:127`, `:144`, `:150`, `:152`, `:252`; `board-updates.ts:38`, `:57`, `:67`; `board-lifecycle.ts:106`, `:184`; `board-published-install.ts:30`, `:95`; `installed-board-conflict.ts:14`; `board-install-registry.ts:222`; `custom-editor-registry.ts:489`; `request-board-trust.ts:34`; `src/renderer/api/boards.ts:317`; `src/renderer/editors/board-info/BoardInfoEditorModel.ts:506-509` (four copies in one object literal), `:645`, `:651`; `BoardInfoInstallModel.ts:40`, `:54`, `:56`, `:180`, `:185`; `BoardInfoEditorView.ts:232` (a view); `src/renderer/scripting/api-wrapper/BoardInfoEditorFacade.ts:336`
  - "Catalog entry for (id, owning source)" lookup: `board-lifecycle.ts:107-108`, `:194-195`; `board-updates.ts:39`, `:68-69`; `board-update-query.ts:49`; `BoardInfoEditorView.ts:233-234`
  - "Is the source enabled", asked over IPC instead of the mirror: `BoardInfoInstallModel.ts:105`, `:120`, `:145`; `BoardSourceModel.ts:135`; `BoardPublishModel.ts:80`, `:226`; `board-published-install.ts:28`, `:38`, `:98`; `board-git-adoption.ts:36-38` (called three times per candidate); `installed-board-conflict.ts:10`
- **Problem:** The rule "a ZIP install (no `source`) belongs to the default catalog" is a domain rule. It is written inline at every call site, with small variations: `?? ""`, `?? "default"`, `installed ? … : undefined`. The same file often spells it two or three ways. The "enabled" check is spelled two ways. Some sites use `boardGitCatalog.getSource(key)?.enabled`, which reads the mirror. Others call `api.listBoardCatalogSources()`. That IPC handler loads every source's `refresh.json` on each call (`catalog-service.ts:42-59`). One Board Info download makes up to four such round trips. The mirror already subscribes to `eBoardCatalogSourcesChanged`, so the IPC copies add cost but no extra correctness. They also make two answers possible for the same question within one flow.
- **Refactor:** Give `BoardGitCatalog` (`board-git-catalog.ts`, which already owns sources and default key) three query methods:
  - `owningSourceKey(entry: InstalledBoardEntry): string | undefined`
  - `isSourceEnabled(key: string | undefined): boolean`
  - `catalogEntryFor(installed)`. This one needs the published catalog, so put it on `publishedBoards` as `entryForInstalled(installed)`.

  Replace every inline copy. `installedBoardConflictMessage` and `boardInstallRegistry.getConflict` then become one function. Where a flow really must re-check after an `await` (TOCTOU), call `await boardGitCatalog.sync()` once and then use the mirror. Do not add another IPC read. The view and the facade read the owning source from the model (`props.sourceKey` already exists) and never derive it themselves.
- **Risk / contracts:** No persisted change: `installedBoards.json` keeps "no `source`" for ZIP installs. Behaviour must stay identical for the default-key-missing case. Today that case yields `undefined`, `""` or `"default"` depending on the site, so pick one value and check that `getConflict`'s `"default"` label still renders.

### CAT-2: Install and version routing (Git vs ZIP) has six entry points with diverging rules
- **Priority:** P1
- **Effort:** L
- **Where:**
  - Latest install: `src/renderer/api/boards/board-install.ts:43-116` (`downloadBoard`, calls `selectBoardOffer`); `BoardInfoInstallModel.ts:73-168` (calls `selectBoardOffer` again, then `downloadBoard`, which repeats the conflict, enabled and offer checks)
  - Explicit version: `board-published-install.ts:19-82` (`downloadPublishedVersion`), `:85-127` (`installPublishedVersion`), validation `isValidExplicitRelease` `:130-139`
  - `app.boards`: `src/renderer/api/boards.ts:346-370` (`getPublishedVersions` branches on `!source?.isDefault`), `:372-409` (`downloadPublished`, its own Git branch at `:395-403`), `:411-439` (`installPublished`, its own Git branch at `:423-431`)
  - Update: `board-updates.ts:63-91` (`runBoardUpdate`); `board-lifecycle.ts:174-245` (`installVersion` / `switchGitBoard`)
- **Problem:** `selectBoardOffer` (`src/shared/board/board-offer.ts`) owns the latest-offer choice. The explicit-version choice has no owner. Each entry point decides "Git release or ZIP archive" itself, and the rules differ:
  - `isValidExplicitRelease` checks the tag shape, strict SemVer and object id. It allows prereleases.
  - `app.boards.downloadPublished` and `installPublished` accept any release with `!prerelease && !error`. They do not check the tag.
  - `isValidCatalogRelease` (offers) rejects prereleases.
  - `getPublishedVersions` reports `compatible: true` for every Git release without checking `minAppVersion`.
  - `downloadPublished` resolves the ZIP version history first, and that only exists for the default catalog. This is bug B1.

  Adopting a ZIP install before a Git switch is written twice (`board-published-install.ts:65-76` and `:107-115`). The source-enabled check runs up to three times per call.
- **Refactor:** One owner for "change what is installed": a new `src/renderer/api/boards/board-version-install.ts` (collaborator class `BoardVersionInstaller`). It exposes:
  - `listVersions(entry)` for the Board Info list and `app.boards.getPublishedVersions`
  - `installLatest(entry, dir)`
  - `installVersion(entryOrInstalled, version)`

  It uses `selectBoardOffer` for the latest version and a new shared `selectExplicitRelease(releases, boardId, version, { allowPrerelease })` in `board-offer.ts`, so the prerelease policy is one argument and not four spellings. Git work still goes through `installGitBoardRelease` and `boardLifecycle.switchGitBoard`. ZIP work still goes through `downloadBoard` and `boardLifecycle.installVersion`. `app.boards.*`, `BoardInfoInstallModel`, `BoardZipVersionsModel` and `runBoardUpdate` become thin callers. `board-published-install.ts` merges into the new module.
- **Risk / contracts:** `app.boards.downloadPublished/installPublished/getPublishedVersions` are agent-facing and documented in the guides. Keep their signatures and error texts. Decide the prerelease policy explicitly: today Board Info allows switching to a prerelease and `app.boards` refuses. Keep the "trust nothing on download" rule.

### CAT-3: Main-process Git plumbing helpers are copied in every catalog service
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Bounded runner: `src/main/board-catalog/catalog-git-runner.ts:22-56` (`runCatalogGit`), re-implemented as `catalog-repository.ts:72-94` (`runBounded`), `:96-108` (`withNetworkGit`), and the inline deadline in `:386-403` (`fetchMissingBlobs`)
  - Object id regex: `board-checkout.ts:20`, `board-index-location.ts:7`, `board-publish.ts:26`, `board-release.ts:24` (`40|64`); `catalog-repository.ts:17` and the renderer `board-install-registry.ts:73-74` and `board-published-install.ts:138` (`{40,64}`, which also accepts 41–63 characters); `src/shared/board/board-publish.ts:181`
  - Source-key regex `/^[a-f0-9]{16}$/`: `catalog-service.ts:99`, `:130`, `:142`, `:223`; `catalog-repository.ts:64`; `result-store.ts:6`; `source-registry.ts:20`; `board-checkout.ts:229`; `board-publish.ts:149`; `board-release.ts:196`; renderer `board-install-registry.ts:72`
  - Size limits: 4 MiB manifest at `board-checkout.ts:21`, `board-publish.ts:27`, `catalog-repository.ts:15`; 1 MiB catalog at `catalog-format.ts:13`, `catalog-repository.ts:14`, literal at `board-publish.ts:280`
  - NUL list parsers: `board-checkout.ts:30-35`, `board-publish.ts:41-45`, `board-release.ts:29-33`, `board-publish-review.ts:10-14`, inline in `board-index-omissions.ts:14`
  - Tree-entry parsers: `catalog-repository.ts:110-117`, `board-publish.ts:47-54`, `board-release.ts:35-42`, inline at `board-checkout.ts:306-309`
  - `{ repo, root: location.root.path, index }` target built by hand: `board-checkout.ts:246`, `:260`, `:264`; `board-publish.ts:317`, `:326`; `board-release.ts:270`, `:338`, `:352`
  - Path containment written by hand: `board-checkout.ts:368-370`, `board-publish.ts:191-193`, `board-publish-review.ts:93-95`, while `isPathInside` exists in `src/main/utils.ts:15`
  - `BoardIndexTarget` declared twice: `board-index-location.ts:9`, `board-index-omissions.ts:5`
- **Problem:** Each service grew its own helpers, so the same Git output format and the same safety limits are defined four or five times. They already disagree on which object ids are valid. A new limit or a SHA-256 edge case has to be fixed in every copy. `catalog-repository.ts` bypasses the shared runner, so its fetches have no output cap and the error has no `gitOutput` tail.
- **Refactor:**
  1. `catalog-git-runner.ts` becomes the only way to run catalog Git. Add `maxOutputBytes` and an optional `prefix` to `CatalogGitRunOptions`. `CatalogRepository` calls it with a repo-only target (no work tree).
  2. Add `src/main/board-catalog/catalog-git-format.ts` for the pure helpers: `isObjectId`, `parseNulList`, `parseTreeEntry`, `MAX_MANIFEST_BYTES`, and `catalogGitTarget(location)`.
  3. Put `isCatalogSourceKey` / `assertCatalogSourceKey` in `src/shared/board/catalog-source.ts` next to `catalogSourceIdentity`, so the renderer registry validator can use it too. Export the 1 MiB catalog limit from `catalog-format.ts`.
  4. Replace the hand-written containment checks with `isPathInside(root, candidate, { allowSame: false })`.
- **Risk / contracts:** Pure refactor. The `refresh.json`, `board-catalog-sources.json` and `installedBoards.json` validators must keep accepting existing files. Tightening `{40,64}` to `40|64` is safe because Git never writes other lengths.

### CAT-4: Push, Release and Publish each own a copy of the remote-update loop
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Loops: `src/main/board-catalog/board-release.ts:58-110` (`push`), `:112-193` (`release`); `board-publish.ts:96-145` (`publish`)
  - Push-rejection handling: `board-publish.ts:133-136`, `board-release.ts:103-106`, `:157-161`, `:181-185`
  - Request validation: `board-checkout.ts:228-237`, `board-publish.ts:148-154`, `board-release.ts:195-213`
  - Source lookup: `board-publish.ts:62`, `:81`; `board-release.ts:215-220`
  - Post-push link: `board-publish.ts:308-323` (`refreshAndLink`), `board-release.ts:324-343` (`link`)
  - `BoardReleaseService` reaching into `BoardPublishService`'s public helpers (`listPublishFilesWhileLocked`, `expandSelection`, `buildFolderTree`, `buildCommit`, `requireIdentity`), which are public only for that reason: `board-release.ts:50`, `:88-89`, `:147-148`, `:230-231`, `:259`
- **Problem:** The "snapshot → prepare tip → compare trees → rebase or fail → build commit → push → classify → retry once → refresh and link" sequence is written out three times. The rebase block in `push` and `release` is the same down to the variable names. Rejection classification has four copies, each with its own retry counter and its own message. `BoardPublishService` exposes tree and commit builders as public methods because Release needs them, so the publish service is two things: the Publish flow and a Git object builder.
- **Refactor:** Split by job:
  - `BoardTreeBuilder` (new `board-tree-builder.ts`): `buildFolderTree`, `buildCommit`, `pathTree`, `treeChanges`. Moved out of `BoardPublishService`.
  - `BoardRemoteUpdate` (new `board-remote-update.ts`): owns `pushWithRetry(location, refspecs, { onMoved })` (one `classifyBoardPushRejection` call site, one attempt counter) and `link(location, source, branch, commit, tree, version)`.
  - `catalogBoardLocation(request, { requireCommit })`: one validating factory for `PublishLocation` and `BoardLocation`, plus a `requireRegisteredSource(key)` on `CatalogService`.

  Publish, Push and Release keep their own decision logic (tag-only release, pull request, identical-content link), but each becomes a short sequence of calls.
- **Risk / contracts:** Wire results (`BoardPushResult`, `BoardReleaseResult`, `PublishGitBoardResult`) and the coded errors `BOARD_PUSH_REJECTED`, `BOARD_PUBLISH_CONFLICT` and `BOARD_ID_TAKEN` must not change. The user-visible "pushed but not linked, retry with the same content" recovery path must keep working. That ordering is subtle, so keep it intact when moving code.

### CAT-5: The private board index is built three different ways
- **Priority:** P2
- **Effort:** S
- **Where:** `src/main/board-catalog/board-checkout.ts:137-154` (`adopt`), `:335-359` (`ensureIndex`), `board-index-omissions.ts:30-56` (`installBoardIndexAndPin`); `refreshIndex` at `board-checkout.ts:393-398` and inline at `board-release.ts:301-302`; temp-index names at `board-checkout.ts:137`, `:346`, `board-publish.ts:182`, `:248`, `board-index-omissions.ts:31-32`
- **Problem:** "Read the tree into a temp index, mark ZIP omissions, refresh, rename into place, move the pin" has three implementations. Only `installBoardIndexAndPin` keeps a backup and restores it on failure. Only the checkout copies refresh the stat cache. Each one invents a temp-file suffix. `markBoardIndexOmissions` already lives in the shared helper module, so the checkout service half-reuses it.
- **Refactor:** Make `board-index-omissions.ts` (rename it `board-index-store.ts`) own the private index: `installIndex(target, { commit, tree, manifestText, refresh })` with the backup/restore behaviour, plus `refreshIndex(target)` and `tempIndexPath(target, purpose)`. `adopt`, `ensureIndex`, publish link and release link all call it. Merge `board-index-location.ts` into the same module, since it computes the paths this module writes.
- **Risk / contracts:** On-disk layout `catalog.git/board-index/<sha256(root key)>` and ref namespace `refs/persephone/installed/` must not change, because existing installs depend on them.

### CAT-6: Error codes and their messages are re-spelled in main and renderer
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Catalog error code list: `src/shared/board/catalog-error.ts:1-7` (the type), re-listed at `catalog-service.ts:316-321` (`getCatalogErrorCode`) and `result-store.ts:69-72` (`isCatalogErrorCode`); `refresh-flow.ts:128-129` extracts only `invalid-catalog`
  - Checkout code to message: `board-lifecycle.ts:279-286`, `BoardInfoInstallModel.ts:129-134`, `BoardSourceModel.ts:284-292`; publish code to message: `BoardPublishModel.ts:190-198`
  - `"code" in error` written by hand at the four sites above, while `isCoded` exists in `src/shared/coded-error.ts:10`
  - Coded error built by hand: `board-git-publish.ts:29-32` (instead of `codedError(BOARD_ID_TAKEN, …)`)
  - Untranslated user-facing errors in renderer flows: `board-git-publish.ts:23`, `:25`, `:30`, `:34`, `:42`, `:51`, `:100`, `:111`, `:115`, `:127`; `BoardPublishModel.ts:114`, `:171`, `:235`
- **Problem:** Adding a catalog error code means editing three lists, and `refresh-flow` already loses `sign-in-failed` and the other codes carried on an error object. The checkout and publish code-to-message maps are the same ternary chain in four places. The Git install flow uses `t()` while the parallel publish flow throws English strings.
- **Refactor:**
  - `catalog-error.ts`: export `CATALOG_ERROR_CODES`, `isCatalogErrorCode` and `catalogErrorCodeOf(error, detail)`. Use the last one in `CatalogService`, `CatalogRefreshFlow` and `result-store`.
  - Renderer: add `src/renderer/api/boards/board-git-errors.ts` with `gitBoardErrorMessage(error, fallbackKey)`, built on `isCoded`, covering checkout and publish codes. The lifecycle, Install, Source and Publish models call it.
  - Move the English throws to `board.*` catalog keys.
- **Risk / contracts:** `CatalogErrorCode` values are persisted in `refresh.json`. Coded errors cross IPC through the wire error, so keep the codes. New i18n keys need translations in all packs at completion.

### CAT-7: Installed-entry equality, Git-field checks and post-change refresh are spelled per module
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Equality: `board-git-install.ts:18-22` (`sameEntry`, exported as `sameInstalledGitEntry` at `:117`), `board-git-publish.ts:13-17`, `board-git-adoption.ts:41-52` (two), `board-install-registry.ts:246-252` (`sameInstalledBoardEntry`). `board-lifecycle.ts:217`, `:220` and `:226` mix two of them in one method.
  - Required Git fields: `requireGitString` (`board-git-install.ts:24-27`, translated), `requireGitEntryField` (`board-git-publish.ts:126-129`, English), inline at `BoardPublishModel.ts:114`, `:171`, `:235`, `BoardSourceModel.ts:82`
  - Post-change refresh (`invalidateBoardDisplayText` + `boardRegistry.reload` + `customEditorRegistry.refresh`): `board-git-install.ts:63-65`, `board-git-publish.ts:66-68`, `:121-123`, `board-install.ts:64-65`, `:228-230`, private `refreshAfterGitChange` at `board-lifecycle.ts:272-277`
  - Dead branch: `board-git-adoption.ts:26-29` (`if (sameAdoptedEntry(…)) continue; continue;`)
- **Problem:** Optimistic-concurrency checks ("is the registry entry still the one I read") are the core safety of these flows. Five comparators with different field sets (with and without `installedAt`, `tag` or `branch`) make it unclear which check a flow really does. The refresh triad is copied in five places, and some copies skip one step: `board-install.ts:64-65` skips the display-text invalidation.
- **Refactor:** `board-install-registry.ts` owns `sameInstalledBoardEntry(a, b, { ignoreInstalledAt? })` and `requireGitCheckout(entry): { source, commit, treeHash }` (translated). Delete the other comparators. Make `refreshAfterGitChange` public on `boardLifecycle` as `afterInstalledBoardChanged(root)` and call it from install, publish and ZIP update.
- **Risk / contracts:** None external. Check each replaced comparator's field set, because `recordUpdate`'s guard uses the strict one.

### CAT-8: Board Info source view and facade re-derive model state
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Installed ref from an entry: `src/shared/board/board-offer.ts:63-67`, `src/renderer/editors/board-info/components/BoardSourceSectionView.ts:44-55`, `BoardInfoEditorFacade.ts:234-238`
  - "Pinned" re-derived with its own formula: `BoardSourceSectionView.ts:197`, not `isPinnedBoardRef`
  - "Latest release" offer: `BoardSourceSectionView.ts:198-202` and `BoardSourceModel.ts:148-160`
  - List and load pairs: `BoardPublishModel.ts:101-108` / `:216-223` and `:110-120` / `:232-240`
  - `BoardSourceModel`'s optional guard (`:52`, `:124`, `:145`, `:169`, `:183`) is never absent; `BoardInfoSourceController.ts:69` always passes it
- **Problem:** The model-view standard puts logic in the model. Here the view calls `selectBoardOffer` and reads `boardGitCatalog` directly to decide button state. The model has its own copy of the same decision for the action. The ref derivation exists three times. If the offer rules change, the button and the action can disagree.
- **Refactor:**
  - Add `installedBoardRef(entry)` to `src/shared/board/board-checkout.ts` next to `isPinnedBoardRef`, and use it in the offer, the model and the facade.
  - `BoardSourceModel` computes `currentRef`, `pinned` and `latestRelease` into its state on refresh. The view only reads state, and `backToLatestRelease` uses `latestRelease`.
  - Collapse the publish list/load pairs into one private loader that takes a generation.
  - Make the guard required.
- **Risk / contracts:** The facade's `gitSource` shape is agent-facing (`board-info-editor.d.ts`). Keep its fields.

### CAT-9: Catalog source management lives in a settings view-model with its own mirror
- **Priority:** P2
- **Effort:** M
- **Where:** `src/renderer/editors/settings/sections/BoardCatalogsSection.ts:49-238` (model), own source list at `:53-54`, `:67-78`; removal protocol at `:142-212`; client-side move bounds at `:128-136`; parallel mirror in `board-git-catalog.ts:59-90`
- **Problem:** `BoardGitCatalog` already mirrors the source list and listens to the same two events, but the settings model keeps its own list from IPC. More importantly, "remove a source" is a cross-store domain operation: confirm the installed ids, `boardInstallRegistry.removeBySource`, then `api.removeBoardCatalogSource`, with a retry loop when the set changes. It lives in a settings section model, so `app.boards` and agents cannot reuse it. It is also non-atomic. If the engine removal fails (`:185-187`), the boards have already lost their install entries, but the source and their pins stay.
- **Refactor:** Move add, remove, enable and move into `boardGitCatalog`, or a small `board-catalog-sources.ts` next to it: `removeSource(key, confirm: (ids) => Promise<boolean>)`, with the confirmation dialog passed in by the caller. The settings model renders `boardGitCatalog.getSources()` and calls these methods. For removal, do the engine removal first, and drop registry entries only after it succeeds, or roll them back on failure.
- **Risk / contracts:** UI element names (`board-catalog-*`) are used by the UI tests and the ai-vision contract. Keep the confirmation texts.

### CAT-10: `CatalogService` source lifecycle is five maps, three queues and per-method guard subsets
- **Priority:** P2
- **Effort:** M
- **Where:** `src/main/board-catalog/catalog-service.ts:22-28` (`refreshCalls`, `inFlight`, `removing`, `stagedSources`, `pendingIdentities`, `removalQueue`, `lifecycleQueue`, plus the shared `catalogOperationQueue`); guards at `:61-63`, `:65-68`, `:102-104`, `:131-135`, `:143-147`, `:158`, `:176`; duplicate entry mapping at `:42-59` and `:281-290`; `resolveRelease` overload at `:191-205`
- **Problem:** A source is "adding", "ready", "disabled" or "removing", but that state is spread over several collections. `removing` even starts as `""` and gets the identity later. Each public method checks a different subset: `assertSourceAvailable` ignores `stagedSources`, while `refresh` checks both. The checkout, publish and release services pick `assertSourceAvailable` or `assertSourceEnabled` per method, so the rule for which operations a disabled source allows is implicit. The entry projection is written twice, and `resolveRelease` uses a positional overload that only exists for one legacy caller.
- **Refactor:** One `Map<key, { phase: "adding" | "removing"; identity }>` replaces `removing`, `stagedSources` and `pendingIdentities`. Add one guard, `requireSource(key, { enabled: boolean })`, used by every caller, with the disabled-source policy written next to it. `toSourceEntry` serves `listBoardCatalogSources`. Make `resolveRelease(sourceKey, id, version)` the only signature.
- **Risk / contracts:** The add-rollback and remove-wait ordering is concurrency-sensitive. Keep the order of the queue and lock calls exactly.

### CAT-11: The refresh flow re-validates release manifests with its own copy of the rules
- **Priority:** P3
- **Effort:** S
- **Where:** `src/main/board-catalog/refresh-flow.ts:12-29` (`releaseError`), `:36-38`, `:84-87` (each manifest's JSON parsed up to three times); compare `parseBoardCheckoutManifest` in `src/shared/board/board-checkout.ts:109-124`
- **Problem:** The JSON parse, "must be an object", `parseBoardManifest` and version checks, with the same error texts, exist in both places. The only difference is that refresh compares against the tag version while checkout requires strict SemVer. If the manifest rules change, the two drift.
- **Refactor:** Add `parseReleaseManifest(text, tagVersion): { manifest } | { error }` in `board-checkout.ts`. `parseBoardCheckoutManifest` and `refresh-flow` both use it, and the refresh flow parses each blob once.
- **Risk / contracts:** Release `error` strings are persisted in `refresh.json` and shown in Board Info. Keep the texts.

### CAT-12: Dead code and small duplicated rules
- **Priority:** P3
- **Effort:** S
- **Where:**
  - `catalogRefreshFlow` export (`refresh-flow.ts:153`): unused. It builds a second `CatalogRepository` and `CatalogResultStore`.
  - `CatalogSourceRegistry.registerSource` (`source-registry.ts:71-82`): unused, duplicates `commitStagedSource`.
  - `boardBranchRef` (`board-branch-ref.ts:3`): unused. Callers concatenate `BOARD_BRANCH_NAMESPACE` (`board-checkout.ts:285`, `catalog-repository.ts:255`, `:258`), and `board-checkout.ts:212` hard-codes `refs/persephone/board-branches/*`.
  - Release tag format `RELEASE_TAG` (`board-release.ts:27`) is separate from its parser `parseCatalogReleaseTag` (`catalog-release.ts:15-28`).
  - `git-binary.ts:71-85` has its own `parseVersion` and `isSupportedVersion`, beside `src/shared/version-utils.ts`.
  - Clone-or-check-health block repeated in `catalog-repository.ts:226-241` and `:270-287`.
  - Dead ternary at `catalog-repository.ts:462-464`.
- **Problem:** Small, but each one is a second place to edit. The unused `catalogRefreshFlow` is a trap: using it would give a second result-store instance.
- **Refactor:**
  - Delete the dead exports.
  - Add `formatCatalogReleaseTag(id, version)` to `catalog-release.ts`.
  - Use `boardBranchRef` everywhere, including the fetch refspec.
  - Have `git-binary` compare versions with `compareVersions`.
  - Extract `ensureClone(key, source, deadline)` in `CatalogRepository`.
- **Risk / contracts:** The tag format `<id>-v<version>` is a published convention (catalog repos, guides). Keep it byte-identical.

## Bugs found in passing

- **B1: `app.boards.downloadPublished(id, { version, sourceKey })` fails for older versions from a non-default catalog.** `src/renderer/api/boards.ts:383-388` resolves the version through `publishedBoards.getVersions(id)`. That is `api.getBoardVersions(id)`, which fetches only the default catalog's `versions-manifest.json` (`src/main/published-boards-service.ts:285-297`). This runs before the Git branch at `:395`. For a board that exists only in a custom catalog, `vm` is `null` and the call throws `Version not found`. The Git release is never consulted. (Covered by CAT-2.)
- **B2: The manifest UTF-8 validity check in the catalog refresh can never fire.** `parseManifestBatch` (`src/main/board-catalog/catalog-repository.ts:177-201`) re-encodes the string that `git.raw` already decoded, so the round-trip check at `:195` always passes. A non-UTF-8 manifest instead fails the size check (U+FFFD is 3 bytes). The fallback at `:483-487` then reads it with replacement characters, so the manifest is accepted rather than rejected. Low impact, but the documented rejection does not happen. The fix is to read blobs as a Buffer, or drop the dead check.
- **B3 (minor): removing a catalog source is not atomic.** `BoardCatalogsSection.ts:171-187` drops the registry entries before the engine removal. If `removeBoardCatalogSource` fails, the boards are no longer tracked as catalog installs, but the source, its clone and their installed pins remain. (Covered by CAT-9.)

## What is already good

- **No new protocol code.** All catalog, checkout and publish calls go through the typed `BoardsApi` contract (`src/ipc/contracts/boards.ts`) with documented `boardTimeoutExemptions`. Coded errors cross IPC through the shared wire error.
- **Shared rules live in `src/shared/board/`**: source URL/branch normalization and identity (`catalog-source.ts`), catalog format (`catalog-format.ts`), release tags (`catalog-release.ts`), error redaction and classification (`catalog-error.ts`), and publish rules (`board-publish.ts`). `selectBoardOffer` is a good single source of truth for latest offers and updates, and `projectPublishedCatalog` cleanly keeps the IPC contract stable.
- **Main reuses existing primitives:** `KeyedSerialQueue` and `SerialQueue` (`catalog-operation-queue.ts`), `coalescePendingCall`, `JsonFileStore` with validators and migration (`source-registry.ts`, `result-store.ts`), and `codedError`.
- **Git binary selection is owned by one module** (`git-binary.ts`). `git-service.ts` dropped its own binary handling and uses `workingCopyGit`.
- **The Board Info editor shrank** after its source, publish, install and ZIP-versions logic moved into collaborators. The god-file guardrail holds. Keep that split; CAT-8 only moves the remaining derived state from view to model.
- **The renderer mirror (`BoardGitCatalog`)** dedups pulls with a revision counter and suppresses no-op notifications. CAT-1 builds on it rather than replacing it.
