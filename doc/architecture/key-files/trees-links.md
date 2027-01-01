# Key files: trees and links

Tree providers, Explorer, file lists, link editor, archive and folder pages. Design: [secondary views](../secondary-views.md), [context menus](../context-menu.md). [All areas](../key-files.md).

| Purpose | Files |
|---|---|
| File list in the kit's grid (range select, sorting, range copy): core types and native view | `/src/renderer/components/file-grid/FileGrid.ts`, `/src/renderer/components/file-grid/FileGridView.ts` |
| Flat file list (icons, one click opens): the kit's list with the files as rows; core types and native view | `/src/renderer/components/file-list/FileList.ts`, `/src/renderer/components/file-list/FileListView.ts` |
| FileSearch native view and pooled result row | `/src/renderer/components/file-search/FileSearchRowView.ts` |
| File-search view: progress bindings, invalidation from the first changed row, cell renderer | `/src/renderer/components/file-search/FileSearchView.ts` |
| Base of the boards and tools trees (`RootsTree`), and its compacted tree builder: path roots to folder and leaf nodes | `/src/renderer/components/RootsTree.ts`, `/src/renderer/components/roots-tree-build.ts` |
| Folder page view model: list and tiles, search, multi-selection, plural menus, drops, drag-out; selection is not persisted | `/src/renderer/components/tree-provider/CategoryViewModel.ts` |
| Delete questions and flow (`deleteItemAction`, `deleteItemsBatch`): Recycle Bin where supported, separate permanent-delete question | `/src/renderer/components/tree-provider/delete-actions.ts` |
| Tree-provider drop dispatcher (`resolveTraitDrop`, `executeTraitDropAction`): move, link import or file import with self guards | `/src/renderer/components/tree-provider/drop-dispatch.ts` |
| Tree item identity (`hrefKey`, `treeItemKey`) under the provider's path semantics, and self or descendant drop checks | `/src/renderer/components/tree-provider/href-utils.ts` |
| Shared tree-provider item actions (create file/folder, rename, and OS-clipboard paste with caller-provided refresh) | `/src/renderer/components/tree-provider/item-crud-actions.ts` |
| Shared tree-provider item/background menus (single-item operations, writable-provider gates, and terminal/open actions) | `/src/renderer/components/tree-provider/item-menus.ts` |
| Explorer OS clipboard (Cut, Copy, Paste with Windows Explorer; `copyPathsToOsClipboard`) | `/src/renderer/components/tree-provider/os-clipboard.ts` |
| Shared plural tree-provider actions (`pruneNestedItems` drops items already covered by a selected folder; `buildMultiItemMenuItems` builds the plural clipboard/delete menu) | `/src/renderer/components/tree-provider/plural-actions.ts` |
| Shared provider-item controller (CRUD context, item/background and plural menus, drag items, OS drag-out, Delete/F2/clipboard keys, and batch delete for tree and folder views) | `/src/renderer/components/tree-provider/provider-item-controller.ts` |
| Which folders of a provider tree are open, also those not loaded yet (`ProviderTreeExpansion`) | `/src/renderer/components/tree-provider/provider-tree-expansion.ts` |
| Which rows a key such as Delete is for: the selected ones, or the row the keyboard is on (`keyTargets`) | `/src/renderer/components/tree-provider/key-targets.ts` |
| Nested drag enter/leave counter per drop target (`DragEnterCounter`), for the folder page | `/src/renderer/components/tree-provider/drag-enter-counter.ts` |
| Provider tree data store: root builds, child listing on expansion, generation guards, watch-batch refresh | `/src/renderer/components/tree-provider/provider-tree-store.ts`, `/src/renderer/components/tree-provider/tree-provider-node.ts`, `/src/renderer/components/tree-provider/provider-tree-folder-watches.ts` |
| Provider tree folder loading: deduplicated child requests, invalidation, and re-listing loaded folders after rebuilds | `/src/renderer/components/tree-provider/provider-tree-loading.ts` |
| Watch of a provider tree: change batches refresh the loaded folders, or the tree is built again | `/src/renderer/components/tree-provider/provider-tree-watch-controller.ts` |
| Tree drop actions for Explorer tree and folder page (`moveItemsInto`, `importFilesInto`, `dropOsFilesInto`) | `/src/renderer/components/tree-provider/tree-drop-actions.ts` |
| Local copy and move dialog flow (`transferLocalFiles`: question, overwrite check `confirmOverwriteClashes`, progress, report) | `/src/renderer/components/tree-provider/local-file-actions.ts` |
| Tree live source (resolves the owned, page-independent source and its transfer capability for clipboard and drop actions, with caller-chosen unavailable wording) | `/src/renderer/components/tree-provider/tree-live-source.ts` |
| New name in a tree folder (`resolveNewChild`: the one rule for New File, New Folder and Rename, valid and not taken; a case-only rename is not a clash) | `/src/renderer/components/tree-provider/tree-provider-path.ts` |
| Rows of a provider tree (`ProviderTree`): the kit's `MultiTree` with nodes, icons, loading, clicks and drag and drop; `ProviderTreeOwner` is what it asks its view | `/src/renderer/components/tree-provider/ProviderTree.ts` |
| Provider tree view (tree, search field, messages, dragging), folder page view, and lazy file details in tooltips | `/src/renderer/components/tree-provider/TreeProviderView.ts`, `/src/renderer/components/tree-provider/CategoryView.ts`, `/src/renderer/components/tree-provider/file-details-tooltip.ts` |
| Provider tree view model (Explorer, Archive, Mneme, link categories): build, search, reveal, saved state, and the selection (`selectedNodes`: only rendered rows, `dragItemsFor`) | `/src/renderer/components/tree-provider/TreeProviderViewModel.ts` |
| Accepted tree provider tracker: follows the board that owns a provider type and reports owner changes, for Explorer, folder pages and watches | `/src/renderer/content/tree-providers/accepted-tree-provider-tracker.ts` |
| File tree provider (filesystem listing, folder presentation and folder-editor resolution, watch classification, file details); a link to a folder is a folder item with `isLink` | `/src/renderer/content/tree-providers/FileTreeProvider.ts` |
| Mneme link traits (`MnemeLink`: `LINK` + `FILE_LINK`) | `/src/renderer/content/tree-providers/mnemeLinkTraits.ts` |
| Mneme tree provider (browse a root like a filesystem; create/rename, delete to Recycle Bin; drag-drop import) | `/src/renderer/content/tree-providers/MnemeTreeProvider.ts` |
| Parent `..` row rules (`parentRowFor`, `isParentRowOf`) and local file name rules (`assertLocalEntryName`) | `/src/renderer/content/tree-providers/parent-row.ts`, `/src/renderer/content/tree-providers/local-entry-name.ts` |
| Board tree provider (validated listing/stat, writable-tree file creation through a transfer-resolved content href, optional mutations, and board-owned folder watch subscriptions) | `/src/renderer/content/tree-providers/ProxyTreeProvider.ts`, `/src/renderer/content/tree-providers/board-tree-watches.ts`, `/src/module-service-host/tree-provider-dispatch.ts`, `/src/module-service-host/provider-watch-subscriptions.ts`, `/src/module-service-host/provider-status-subscriptions.ts` |
| Tree path semantics a provider declares: parent, basename, equality, item key, input path to href, `parentWithin` | `/src/renderer/content/tree-providers/tree-path-semantics.ts` |
| Tree provider factory (maps built-in and accepted board tree types to providers) | `/src/renderer/content/tree-providers/tree-provider-factory.ts` |
| Cross-tree copy/move engine (entry point and owner; per-call phases in `TransferRun`; per-file content copy in `copyPipeContent`; public types and helpers in the model file) | `/src/renderer/content/tree-providers/TreeTransfer.ts`, `/src/renderer/content/tree-providers/TransferRun.ts`, `/src/renderer/content/tree-providers/copy-pipe-content.ts`, `/src/renderer/content/tree-providers/tree-transfer-model.ts` |
| Archive editor view (native page toolbar and archive content surface) | `/src/renderer/editors/archive/ArchiveEditorView.ts` |
| Category editor view (native page toolbar and provider-backed category surface) | `/src/renderer/editors/category/CategoryEditor.ts` |
| Folder view modes: inheritance from parent folders, `folderViewMode.json` shared between windows, unknown modes ignored | `/src/renderer/editors/category/FolderViewModeService.ts` |
| Board tree page opening and descriptor identity (validates caller ownership, reuses matching Explorer pages, and restores board tree roots) | `/src/renderer/editors/explorer/board-tree-pages.ts`, `/src/renderer/content/tree-providers/tree-provider-identity.ts` |
| Explorer model's file-tree provider, navigation state, search state, listing/open operations, and tree-host trait | `/src/renderer/editors/explorer/ExplorerEditorModel.ts` |
| Explorer provisioning for a page (`toggleNavigator`): auto-init beside a required sidebar, root folder from panel editors or board page | `/src/renderer/editors/explorer/page-explorer.ts` |
| Native Explorer Search panel (vanilla secondary view over `FileSearchView`) | `/src/renderer/editors/explorer/SearchSecondaryView.ts` |
| Link editor data owner: parse, serialize, filtering, view modes, pins, mutations, category form (`normalizeCategory`), a link as trees and drags see it (`linkAsItem`) | `/src/renderer/editors/link-editor/link-collection.ts` |
| Link editor folder scan and duplicate-aware import | `/src/renderer/editors/link-editor/link-importer.ts` |
| Link editor model lifecycle (host-backed structured data, pending-serialize dirty state, release and host-extraction flushes) | `/src/renderer/editors/link-editor/LinkEditor.ts` |
| Native link editor page composition, body, and chrome (list/tiles switching, pinned links, and tooltip content) | `/src/renderer/editors/link-editor/LinkEditorView.ts`, `/src/renderer/editors/link-editor/LinkBody.ts`, `/src/renderer/editors/link-editor/PinnedLinksPanelView.ts` |
| Shared Link editor Tags/Hostnames navigation panel | `/src/renderer/editors/link-editor/LinkFilterNavigationPanelView.ts` |
| Shared Link editor list/tile items and row actions | `/src/renderer/editors/link-editor/LinksItemsView.ts`, `/src/renderer/editors/link-editor/link-item-actions.ts`, `/src/renderer/editors/link-editor/FaviconRowTracker.ts` |
| Link editor side panels: categories, tags and hostnames | `/src/renderer/editors/link-editor/panels/` |
| Archive-entry image resolver (`resolvePipeImageSrc`): reads through the pipe into a capped blob-URL cache | `/src/renderer/editors/link-editor/pipe-image-src.ts` |
| Routed image source resolver (`ImageRoute`, `resolveRoutedSrc`): rewrites remote `src` for a Tor or proxied page | `/src/renderer/editors/link-editor/routed-src.ts` |
| File content search state and IPC (`FileSearchModel`): query, patterns, flat result rows | `/src/renderer/components/file-search/FileSearchModel.ts` |
| Explorer side panel view: header buttons, tree, context menu items and double-click | `/src/renderer/editors/explorer/ExplorerSecondaryView.ts` |
