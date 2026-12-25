# Key files: catalogs

Git and ZIP catalogs of boards, tools and site extensions: listing, install, update, publish and release. Design: [catalogs](../board-catalogs.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| Main-process mapped board checkout engine (per-root Git index and installed pin; install, switch with rollback, local-change status/discard, ZIP adoption and list queries) | `/src/main/board-catalog/board-checkout.ts` |
| Main-process private board index store (index location and pin resolution, catalog/board Git targets, omission marking, index refresh and install with backup/restore and pin move) | `/src/main/board-catalog/board-index-store.ts` |
| Main-process board location (validated catalog board location from a request) | `/src/main/board-catalog/board-location.ts` |
| Main-process mapped board publish flow (file review and the publish IPC methods; construction and push live in the tree builder and remote update) | `/src/main/board-catalog/board-publish.ts`, `/src/main/board-catalog/board-publish-review.ts` |
| Git board Push and Release engine in main (atomic branch and tag push, tag-only release) and the GitHub pull-request adapter | `/src/main/board-catalog/board-release.ts` |
| Main-process board remote update (push with retry marker, remote tag/branch checks, refresh-and-link with per-flow link errors) | `/src/main/board-catalog/board-remote-update.ts` |
| Main-process board tree builder (folder tree, replacement commit, snapshot, catalog reads at a tip) | `/src/main/board-catalog/board-tree-builder.ts` |
| Main-process scheduler of the board catalog refresh | `/src/main/board-catalog/catalog-scheduler.ts` |
| Catalog sources (repositories) of every kind in main: `CatalogSourceService` (list, add, remove, enable, move, `requireSource`), registry, operation queue | `/src/main/catalog/catalog-source-service.ts`, `/src/main/catalog/catalog-source-registry.ts`, `/src/main/catalog/catalog-operation-queue.ts` |
| `BoardCatalogResults`: board catalog of each source in main (refresh, last result, release lookup) with release validation and stored results | `/src/main/board-catalog/board-catalog-results.ts`, `/src/main/board-catalog/board-catalog-repository.ts`, `/src/main/board-catalog/refresh-flow.ts`, `/src/main/board-catalog/result-store.ts` |
| Board download service (main; streamed `net.fetch` → temp file + incremental sha256, throttled `eBoardInstallProgress`, digest check) | `/src/main/board/board-download-service.ts` |
| `CatalogCheckoutService` (per-item index, verified install, switch, status) and the index, pin and left-over lock rules of every kind | `/src/main/catalog/catalog-checkout.ts`, `/src/main/catalog/catalog-index-store.ts`, `/src/main/catalog/toolset-checkout-policy.ts` |
| `materializeCheckout`: the one way an item's files change (download and dry run first, offline apply, put-back) | `/src/main/catalog/catalog-materialize.ts` |
| Cancellable catalog changes of a window (`catalogOperations`; Cancel works until files change) | `/src/main/catalog/catalog-operations.ts` |
| Links inside an item: path look-up through real folders only, and the refusal before a change or review | `/src/main/catalog/catalog-item-links.ts` |
| Repository list file (unreadable entries kept and skipped) and the clone folder's marker that allows its deletion | `/src/main/catalog/catalog-source-list.ts`, `/src/main/catalog/catalog-source-folder.ts` |
| Rules around a push: the item must still be listed, one "pushed but not linked" message, pull-request warnings | `/src/main/catalog/catalog-push-rules.ts` |
| `CatalogInstallService`: install, update, revert, uninstall and detach transactions; follows a moved extensions folder and drops records of deleted folders | `/src/main/catalog/catalog-install-service.ts`, `/src/main/catalog/catalog-install-kinds.ts` |
| `CatalogInstallStore`: the one install record per kind and id (`installedToolsets.json`, `installedSiteExtensions.json`) | `/src/main/catalog/catalog-install-store.ts`, `/src/shared/catalog/catalog-install.ts` |
| Folder of a recorded catalog item (`locate`) and the check that it is safe to write or delete (`assertSafeItemRoot`) | `/src/main/catalog/catalog-item-root.ts` |
| Main-process kind-neutral catalog publish and release services (file review, source branch push, namespaced release tags, conflict checks, remote update and pull-request support) | `/src/main/catalog/catalog-publish.ts`, `/src/main/catalog/catalog-publish-review.ts`, `/src/main/catalog/catalog-publish-kind-service.ts`, `/src/main/catalog/catalog-publish-kinds.ts`, `/src/main/catalog/catalog-release.ts`, `/src/main/catalog/catalog-remote-update.ts`, `/src/main/catalog/host-pull-request.ts` |
| Main shared catalog snapshot engine: per-source blob-less clone, safe tag fetch, tree lookup, strict UTF-8 manifests, private refs | `/src/main/catalog/catalog-repository.ts`, `/src/main/catalog/catalog-branch-ref.ts`, `/src/main/catalog/catalog-manifest-batch.ts` |
| Main-process on-demand catalog loading (per-kind manifest reads and batched release summaries; no scheduled fetch) | `/src/main/catalog/on-demand-catalog-repository.ts`, `/src/main/catalog/on-demand-catalog-service.ts` |
| Published-boards catalog service in main: manifest fetch, cache and offline copy, versions, safe ids and screenshot URLs | `/src/main/board/published-boards-service.ts` |
| Catalog source management (add with trust confirmation, remove with installed-board handling, enable/disable, move, refresh) | `/src/renderer/api/catalog/catalog-source-actions.ts` |
| Progress with Cancel and translated errors of a catalog file change | `/src/renderer/api/catalog/catalog-download-progress.ts` |
| "Remove from tools": removes a catalog toolset as an item, unregisters any other | `/src/renderer/api/catalog/toolset-removal.ts` |
| Board install registry (`installedBoards.json`): one entry per board id, source metadata, `recordWithFiles`, stale cleanup | `/src/renderer/api/boards/board-install-registry.ts` |
| Board ZIP install workers (`downloadZipBoard`, `installVersion`) and folder replacement (`moveFolderAside`, `replaceFolder`); callers use the version installer | `/src/renderer/api/boards/board-install.ts` |
| Folder names of a board version swap and the repair of a cut-off swap (`recoverCutOffSwap`) | `/src/renderer/api/boards/board-swap-recovery.ts` |
| What board Uninstall does with the folder (`boardFolderRemoval`) | `/src/shared/board/board-folder-removal.ts` |
| Board update detection and run (`getBoardUpdate`, `listBoardUpdates`, `runBoardUpdate`) | `/src/renderer/api/boards/board-updates.ts` |
| Board version installer: the one owner of listing, installing and switching versions, from Git release or ZIP | `/src/renderer/api/boards/board-version-install.ts` |
| Installed-board source conflict rule (one install per id across catalog sources, with the owning source display name) | `/src/renderer/api/boards/installed-board-conflict.ts` |
| Post-change refresh of an installed board (display-text cache, install registry, board registry, custom editors) | `/src/renderer/api/boards/installed-board-refresh.ts` |
| Published catalog board display names and descriptions (locale/base-locale lookup from catalog `localized` metadata, preserving English source fields) | `/src/renderer/api/boards/published-board-display-text.ts` |
| Published-boards renderer model: multi-source catalog, `listEntries`, install and update state, file and folder matching | `/src/renderer/api/boards/published-boards.ts` |
| Renderer mirror of main's catalog install records (`catalog-installs.ts`), renderer texts and icon per kind (`catalog-kind-ui.ts`) | `/src/renderer/api/catalog/catalog-installs.ts`, `/src/renderer/api/catalog/catalog-kind-ui.ts` |
| `CatalogItemLifecycle` (load, install, update, removal, publish, release and detach, one instance per kind) and its `CatalogItemKind` policy | `/src/renderer/api/catalog/catalog-item-lifecycle.ts`, `/src/renderer/api/catalog/catalog-item-kind.ts`, `/src/renderer/api/catalog/catalog-lifecycles.ts`, `/src/renderer/api/catalog/catalog-release-selection.ts` |
| On-demand toolset and site-extension catalog mirrors (session cache, source failures and explicit refresh) | `/src/renderer/api/catalog/on-demand-catalog.ts`, `/src/renderer/api/catalog/catalog-sources.ts` |
| Site-extension catalog policy (permission confirmation, trust and checks) | `/src/renderer/api/catalog/site-extension-catalog-item.ts`, `/src/renderer/api/site-extensions/site-extension-catalog.ts` |
| Toolset catalog policy (confirmation texts, checks, trust and registry refresh) | `/src/renderer/api/catalog/toolset-catalog-item.ts`, `/src/renderer/api/tools/toolset-catalog.ts` |
| Shared catalog publishing and release dialog coordinator (file review, user-selected version, push/PR result, per-kind state updates) | `/src/renderer/components/catalog-publish/CatalogPublishCoordinator.ts` |
| Editor category manager and shared 236px column-flow list | `/src/renderer/editors/tools-hub/EditorCategoriesView.ts`, `/src/renderer/editors/tools-hub/EditorCategoryColumnListView.ts` |
| Merged Editors tree (Built-in root plus trusted-board tree, open/update/trust/category actions) | `/src/renderer/editors/tools-hub/EditorsTreeView.ts` |
| Search repository list, details, dialog, actions and status | `/src/renderer/editors/tools-hub/RepositoriesModel.ts`, `/src/renderer/editors/tools-hub/RepositoriesView.ts`, `/src/renderer/editors/tools-hub/RepositoryRowView.ts`, `/src/renderer/editors/tools-hub/RepositoryDetailsView.ts`, `/src/renderer/editors/tools-hub/AddRepositoryDialog.ts`, `/src/renderer/editors/tools-hub/AddRepositoryDialogView.ts`, `/src/renderer/editors/tools-hub/tools-hub-status.ts`, `/src/renderer/editors/tools-hub/ToolsHubStatusFooterView.ts` |
| Published-board search tab (native hub Search sub-tab; discoverable catalog filter/grouping and Board Info actions) | `/src/renderer/editors/tools-hub/SearchBoardsTab.ts` |
| Site Extensions hub tab: cards, trust switch, remove, conflicts, install, update, publish and release | `/src/renderer/editors/tools-hub/SiteExtensionsTab.ts`, `/src/renderer/editors/tools-hub/card-detail.ts` |
| Tools & Editors hub: Editors, Tools, Site extensions and Search with repository management | `/src/renderer/editors/tools-hub/ToolsHubEditor.ts`, `/src/renderer/editors/tools-hub/ToolsHubView.ts`, `/src/renderer/editors/tools-hub/SearchRepositoriesLayoutView.ts`, `/src/renderer/editors/tools-hub/SearchHubView.ts`, `/src/renderer/editors/tools-hub/CatalogSearchView.ts` |
| Trusted-toolsets sidebar tab (native list with open/remove actions) | `/src/renderer/editors/tools-hub/TrustedToolsListView.ts` |
| Shared bundled-board replacement selection and catalog retirement visibility policy | `/src/shared/board/board-bundled-replacement.ts`, `/src/shared/board/board-retirement.ts` |
| Mapped-checkout contracts, board update-offer policy and editor-claim priority (`installedBoardRef`, `ExplicitReleasePolicy`) | `/src/shared/board/board-checkout.ts`, `/src/shared/board/board-offer.ts`, `/src/shared/board/board-editor-priority.ts` |
| Git board publish and release rules: catalog paths, file exclusions, request and result contracts, release validation | `/src/shared/board/board-publish.ts` |
| Shared Git catalog engine policies for every catalog kind: validation, release tags, version fields, per-kind paths and IDs, board source and result contracts | `/src/shared/catalog/catalog-kind.ts`, `/src/shared/catalog/catalog-kinds.ts`, `/src/shared/catalog/catalog-format.ts`, `/src/shared/catalog/catalog-release.ts`, `/src/shared/catalog/catalog-manifest.ts`, `/src/shared/board/catalog-kind.ts`, `/src/shared/board/catalog-format.ts`, `/src/shared/board/catalog-release.ts`, `/src/shared/catalog/catalog-source.ts`, `/src/shared/board/catalog-result.ts`, `/src/shared/catalog/catalog-error.ts` |
| Catalog publish request and path rules, shared owner of the default exclusions and the never-published secret paths (`isSecretPath`) | `/src/shared/catalog/catalog-publish.ts` |
