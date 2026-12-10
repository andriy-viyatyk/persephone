# US-2348: Declared tree item capabilities and path semantics

**Epic:** [EPIC-239](../../epics/EPIC-239.md) (TREE-1 of [area report 02](../../reviews/refactoring-2026-12/02-tree-providers.md); UIK-3 direction from the 2026-11 round)
**Status:** Planned. The dashboard entry already exists under EPIC-239 in `doc/active-work.md`.
**Next task:** [US-2349](../US-2349-tree-href-identity/README.md) builds on the path-semantics member defined here.

## Goal

Every "can this tree copy / cut / paste / delete / download / OS-drag / reveal / multi-select?" question is answered by
one function, `treeActionPolicy(provider)`, declared next to the tree capabilities. Path semantics (parent, basename,
equality, identity key) come from a declared member of the provider, not from `provider.type === "file"`. This is a
pure re-routing: no menu item, order, visibility, shortcut or dialog changes (guardrail 8).

## Background

### The problem, verified in the code

`isLocalFileProvider(provider)` (`provider.type === "file"`, `tree-provider-capabilities.ts`),
`treeTransferCapability(provider)?.sourceKind === "board"`, `provider.writable` and `provider.deleteItem` are combined
again at about 60 sites. Three different facts hide behind them:

1. **"hrefs are absolute OS paths"** (file provider): OS clipboard, OS drag-out, local fast paths in drop code, Windows
   path semantics, local search, "open with default app", terminal, reveal-by-path. All use `type === "file"`.
2. **"has a page-independent clipboard source"** (board provider): `sourceKind === "board"` is used as a proxy for
   `transfer.createClipboardSource` being present. In the code today only `ProxyTreeProvider.transfer` sets
   `sourceKind: "board"`, and it always supplies `createClipboardSource` (`FileTreeProvider.transfer` sets
   `sourceKind: "local"` and does not). So the two are equivalent today; the capability member is the right source.
3. **"may change things"** (`writable && deleteItem`, `writable && rename`, `writable && addItem`, `writable && mkdir`),
   spelled at each menu / key site.

Providers: `FileTreeProvider` (`type "file"`, has `transfer`, no `createClipboardSource`), `ProxyTreeProvider` (board
trees; has `transfer` with `createClipboardSource`; `writable` is a **getter** that depends on the accepted owner,
the root's `readOnly` and the declared capabilities), `ArchiveTreeProvider` (`type "archive"`, `writable = false`, **no
`transfer`**), `MnemeTreeProvider` (`type "mneme"`, `writable = true`, **no `transfer`**), plus the link/category
providers (no `transfer`). Verified: `grep transfer` finds nothing in `ArchiveTreeProvider.ts` / `MnemeTreeProvider.ts`.

### The two keyboard clipboard implementations

`handleTreeClipboardKeyDown` (`tree-keyboard-actions.ts`) is used by `TreeProviderViewModel.onTreeKeyDown`.
`CategoryViewModel.onKeyDown` (folder page) has its own clipboard half (same gate, same Ctrl+C/X/V mapping). Compared:

| Aspect | `handleTreeClipboardKeyDown` | `CategoryViewModel.onKeyDown` | Decision |
|---|---|---|---|
| Editable target, modifiers (`ctrl` only) | `isEditableTarget`; `!ctrl \|\| alt \|\| shift` returns | same | same |
| Provider gate | `local \|\| board` else `false` | same | same (policy `canCopy`) |
| Ctrl+V gate | `local \|\| (writable && transfer)` | same | same (policy `canPaste`) |
| Ctrl+V target | `primary ? resolveDropTarget(provider, primary).path : provider.rootPath` | `this.props.category` (open folder) | **differs; Category wins for the folder page**: new option `pasteDirectory` |
| Ctrl+C/X, empty selection | returns false, no consume | returns, no consume | same |
| Root in selection | X never; C on board never | not checked (a folder page never lists the provider root: the comment in `buildMultiItemMenuItems` says so) | inert for the folder page; keep the shared rule |
| Ctrl+X on non-local without `writable && deleteItem` | returns false | returns | same (policy `canCut`) |
| Consume | `preventDefault` **and `stopPropagation`** | `preventDefault` only | **differs; keep each**: new option `stopPropagation` (default true; Category passes false) so the user-visible event flow is unchanged |
| After the clipboard keys | n/a (Tree keeps its own Delete/F2 before the call) | continues to Ctrl+A / arrows / Delete / Escape | unchanged; the early `if (!clipboardSupported) return;` goes away because `multiSelect` is only passed for clipboard-capable providers (`CategoryEditor.categoryViewProps` is the only producer of `CategoryView` props; verified, `CategoryView` is built only by `CategoryEditor`), so `if (!this.props.multiSelect) return;` returns for the others exactly as before |

Both differences are kept through the options object; no behaviour change.

### Concurrent work: re-read, do not trust line numbers

US-2346 lands before this task and changes `ProxyTreeProvider.ts`, `board-tree-watches.ts`,
`FileTreeProvider.validateTransferName` and `ExplorerProviderRecovery.ts`. `FileTreeProvider` therefore gets both
changes (its `validateTransferName` edit from US-2346 and the `pathSemantics` member here). The implementer must re-read
those files and search by symbol; the inventory names symbols, not line numbers. US-2352 already moved
`board-tree-page.ts` to `editors/explorer/board-tree-pages.ts`.

## Design

### Owner and shape

New members in `src/renderer/content/tree-providers/tree-provider-capabilities.ts` (the owner of tree capabilities),
plus a new small sibling `src/renderer/content/tree-providers/tree-path-semantics.ts` for the path implementations.
`content/` may import `core/` and `shared/` (eslint `contentZones` forbid `components/`, `scripting/` and most of
`editors/` only); `components/` and `editors/` already import `content/tree-providers/*`. No new import zone, no
exception.

```ts
// tree-path-semantics.ts
export interface TreePathSemantics {
    readonly kind: "local" | "posix";
    parent(path: string): string;                    // was treeParentPath
    basename(path: string): string;                  // was treePathBasename
    same(left: string, right: string): boolean;      // was sameTreePath
    /** Identity of an item href inside one tree (selection, expansion, node lookup).
     *  Exactly today's identityForProvider rule; US-2349 refines it. */
    key(href: string): string;
    /** Absolute agent/script input path to the href form the tree keys items by; undefined = ask provider.resolveLink. */
    inputToHref(path: string): string | undefined;
}
export const LOCAL_PATH_SEMANTICS: TreePathSemantics;   // fpDirname / fpBasename / fpNormalizeForCompare / fpIsAbsolute+fpResolve
export const POSIX_PATH_SEMANTICS: TreePathSemantics;   // the body of today's non-local branches, moved verbatim
```

```ts
// tree-provider-capabilities.ts
export function treePathSemantics(provider: ITreeProvider): TreePathSemantics {
    return (provider as ITreeProvider & { pathSemantics?: TreePathSemantics }).pathSemantics ?? POSIX_PATH_SEMANTICS;
}

export interface TreeActionPolicy {
    readonly pathSemantics: TreePathSemantics;
    /** Hrefs are absolute OS paths: OS clipboard / drag-out / local fast paths / search / open-with / terminal. */
    readonly localFilesystem: boolean;               // pathSemantics.kind === "local"
    readonly clipboard: "os-paths" | "snapshot" | "none";
    readonly canCopy: boolean;                       // clipboard !== "none"
    readonly canCopyRoot: boolean;                   // localFilesystem (a snapshot refuses the root)
    readonly canCut: boolean;                        // non-root cut: local || (snapshot && writable && deleteItem); never offered on the root
    readonly canPaste: boolean;                      // local || (snapshot && writable)
    readonly canDownload: boolean;                   // transfer.createClipboardSource present (board-style live source)
    readonly canDelete: boolean;                     // writable && !!deleteItem
    readonly canRename: boolean;                     // writable && !!rename
    readonly canCreateFile: boolean;                 // writable && !!addItem
    readonly canCreateFolder: boolean;               // writable && !!mkdir
    readonly osDrag: boolean;                        // localFilesystem (the `desktop.fileDragOut` platform feature stays at the call site)
    readonly multiSelect: boolean;                   // clipboard !== "none" (folder page: today `local || board`)
    readonly acceptsFileDrop: boolean;               // writable && (!!importFiles || !!transfer)
    readonly acceptsFolderPageDrop: boolean;         // writable && (localFilesystem || !!transfer)
    readonly reveal: "by-path" | "loaded-only";      // localFilesystem ? "by-path" : "loaded-only"
}
export function treeActionPolicy(provider: ITreeProvider): TreeActionPolicy;
```

`clipboard` is `"os-paths"` when `localFilesystem`, else `"snapshot"` when
`treeTransferCapability(provider)?.createClipboardSource` is present, else `"none"`. `sourceKind` stays on
`TreeTransferCapability` (diagnostics; the only remaining reader after this task is none outside the policy, which is
fine). `isLocalFileProvider` is **deleted** once every caller is routed (guardrail 8: no second spelling); callers use
`treeActionPolicy(p).localFilesystem` or the specific member.

`FileTreeProvider` declares `readonly pathSemantics = LOCAL_PATH_SEMANTICS;` next to `transfer` (it is a provider-declared
member, so Archive and Mneme, which have no `transfer`, get `POSIX_PATH_SEMANTICS` by default and path semantics do
not hang off `transfer`). `ITreeProvider` in `src/renderer/api/types/io.tree.d.ts` (script-facing) is **not**
changed; the member is read through the cast in `treePathSemantics`, the way `transfer` is read today.

### Member readers (every member must be read)

| Member | Readers after routing |
|---|---|
| `pathSemantics` | `tree-provider-path.ts`, `provider-tree-store.ts`, `TreeProviderViewModel` (`key`, `inputToHref`) |
| `localFilesystem` | menus (copy-path label, terminal), plural menus, `linkMenuTarget`, drop code, Explorer search / open-with, `PageWrapper`, `BoardsPanelEditorModel`, `source-context` |
| `clipboard` | `copyItemsToClipboard`, `pasteTreeClipboardInto`, `pasteOsClipboardInto`, `pruneProviderItems`, `writeBoardTreeClipboard`, `verifyClipboardSource` |
| `canCopy` | `item-menus`, `plural-actions`, `handleTreeClipboardKeyDown` |
| `canCopyRoot` | folder menu Copy, plural Copy, keyboard Ctrl+C on root |
| `canCut` | `item-menus`, `plural-actions`, keyboard Ctrl+X, `copyItemsToClipboard`, `writeBoardTreeClipboard` |
| `canPaste` | `item-menus`, `getBackgroundMenuItems`, `ProviderItemController.paste`, keyboard Ctrl+V |
| `canDownload` | file / folder / plural menus, `downloadBoardTreeItems` |
| `canDelete` | `pushEditGroup`, plural menu, `deleteItemsBatch`, both Delete-key handlers |
| `canRename` | `pushEditGroup`, F2 in `onTreeKeyDown` |
| `canCreateFile`, `canCreateFolder` | `pushEditGroup`, `getBackgroundMenuItems` |
| `osDrag` | `TreeProviderView.treeProps`, `handleOsDragStart`, `CategoryViewModel.allowsDrag` |
| `multiSelect` | `CategoryEditor.categoryViewProps` |
| `acceptsFileDrop` | `TreeProviderView.treeProps`, `CategoryViewModel.acceptsDrag` |
| `acceptsFolderPageDrop` | `CategoryViewModel.acceptsDrops` |
| `reveal` | `TreeProviderViewModel.revealItem`, `ExplorerEditorModel.revealItem` and file-selection sync |

If a member turns out to have no reader once routing is done, delete it from the policy.

### Decision: computed per call, not cached

`writable` is dynamic: `ProxyTreeProvider.writable` re-reads `currentAcceptedProvider()`, `rootReadOnly` and
`moduleService.providerTreeCapabilities` on each access, and `rename` / `deleteItem` / `mkdir` / `addItem` are getters
over it; `transfer` is a getter that builds a fresh object each access. A per-provider cache (even a `WeakMap`) would go
stale on a board refresh, trust revoke or read-only root. Callers compute the policy once at the top of one user action
(a menu build, one key press, one drag-hover) and use the local value; they never store it. The cost is a dozen
property reads per right-click or key press. Hover paths (`canTraitDrop` → `getTraitDropAction`) already call
`treeTransferCapability` per event; one policy call there is the same order of cost.

### Decision: `canPaste` / `canCut` keep today's exact conditions

`canPaste = clipboard === "os-paths" || (clipboard === "snapshot" && provider.writable)` equals today's
`isLocalFileProvider || (writable && sourceKind === "board")` for every provider that exists. `canCut` keeps
`!!provider.deleteItem` in the snapshot case, as `item-menus.ts` `canClipboardCut` does. Root rules stay at the call
sites as today (`isRoot` / `hasRoot` flags), expressed through `canCopyRoot` and "cut never on root".

## Call-site inventory (every site routes through the policy)

`policy` below means `treeActionPolicy(provider)` computed once at the top of the function. `sem` means
`treePathSemantics(provider)` (or `policy.pathSemantics`).

### components/tree-provider

| file : symbol | current condition | replaced by |
|---|---|---|
| `item-menus.ts` : `canClipboardCopy` (private) | `local \|\| sourceKind==="board"` | deleted; `policy.canCopy` |
| `item-menus.ts` : `canClipboardCut` (private) | `!isRoot && (local \|\| writable && deleteItem && board)` | deleted; `!isRoot && policy.canCut` |
| `item-menus.ts` : `canPaste` (private) | `local \|\| writable && board` | deleted; `policy.canPaste` (also used by `getBackgroundMenuItems`) |
| `item-menus.ts` : `pushEditGroup` | `provider.writable && provider.rename / deleteItem / addItem / mkdir` (4 lines) | `policy.canRename / canDelete / canCreateFile / canCreateFolder` |
| `item-menus.ts` : `getFileMenuItems` copy-path vs copy-href | `!local \|\| isUrlOrCurl(href)` | `!policy.localFilesystem \|\| ...` |
| `item-menus.ts` : `getFileMenuItems` "Download to" | `sourceKind==="board"` | `policy.canDownload` |
| `item-menus.ts` : `getFolderMenuItems` copy-path/href, root-copy hide | `!local`, `!(!local && isRoot && !isUrl)` | `policy.localFilesystem` |
| `item-menus.ts` : `getFolderMenuItems` Copy | `canClipboardCopy && (!isRoot \|\| local)` | `policy.canCopy && (!isRoot \|\| policy.canCopyRoot)` |
| `item-menus.ts` : `getFolderMenuItems` "Download to" | `!isRoot && board` | `!isRoot && policy.canDownload` |
| `item-menus.ts` : `getFolderMenuItems` Open terminal | `local && getPlatformFeature("terminal.launch")` | `policy.localFilesystem && ...` |
| `plural-actions.ts` : `pruneProviderItems` | `capability?.sourceKind !== "board"` (use verified provider paths) | `policy.clipboard !== "snapshot"` (`capability` still read for `pathForLink` / `isInside`). The rule is "provider hrefs are opaque", which is the snapshot kind today; keep the comment |
| `plural-actions.ts` : `buildMultiItemMenuItems` | `copyHrefs = !local \|\| all urls`; Download: `!hasRoot && board`; clipboard group: `local \|\| board`; Cut: `!hasRoot && (local \|\| writable && deleteItem && board)`; Copy: `!hasRoot \|\| local`; Delete: `writable && deleteItem && !hasRoot` | `policy.localFilesystem`; `!hasRoot && policy.canDownload`; `policy.canCopy`; `!hasRoot && policy.canCut`; `!hasRoot \|\| policy.canCopyRoot`; `policy.canDelete && !hasRoot` |
| `plural-actions.ts` : `deleteItemsBatch` | `!writable \|\| !deleteItem` | `!policy.canDelete` |
| `provider-item-controller.ts` : `paste` | `!local: !writable \|\| sourceKind!=="board"` return | `if (!policy.canPaste) return;` |
| `provider-item-controller.ts` : `copyItemsToClipboard` | `local` -> OS clipboard; `sourceKind!=="board"` return; `cut && (!writable \|\| !deleteItem)` notify | `policy.clipboard === "os-paths"`; `policy.clipboard !== "snapshot"` return; `cut && !policy.canCut` notify (same text, `hasRoot` already handled above) |
| `provider-item-controller.ts` : `linkMenuTarget` | `isRoot && !local` | `!policy.localFilesystem` |
| `provider-item-controller.ts` : `handleOsDragStart` | `!local` | `!policy.osDrag` (platform feature check stays) |
| `provider-item-controller.ts` : `refreshClipboardSource` | `transfer?.sourceIdentity !== identity` | unchanged (identity compare, not an action) |
| `tree-keyboard-actions.ts` : `handleTreeClipboardKeyDown` | gate `local \|\| board`; V `local \|\| writable && capability`; root C on board; X on non-local needs writable && deleteItem | `policy.canCopy`; `policy.canPaste`; `hasRoot && !policy.canCopyRoot` (C); `hasRoot` (X); `!policy.canCut` (X). The six positional parameters become one options object (see step 6); no seventh positional parameter |
| `CategoryViewModel.ts` : `onKeyDown` clipboard half | duplicate of the above | **deleted**; calls `handleTreeClipboardKeyDown({ event: e, provider, selected: this.selectionItems(), copyItems, paste, pasteDirectory: this.props.category, stopPropagation: false })` |
| `CategoryViewModel.ts` : Delete key in `onKeyDown` | `provider.writable && provider.deleteItem` | `policy.canDelete` |
| `CategoryViewModel.ts` : `allowsDrag` | `writable && local` | `provider.writable && policy.osDrag` |
| `CategoryViewModel.ts` : `acceptsDrops` | `writable && (local \|\| transfer)` | `policy.acceptsFolderPageDrop` |
| `CategoryViewModel.ts` : `acceptsDrag` | `(importFiles \|\| transfer) && isFileDrag` | `policy.acceptsFileDrop && isFileDrag` (it is called after `acceptsDrops`, so the `writable` part is redundant and equal) |
| `CategoryViewModel.ts` : `multiSelect` prop doc comment | mentions `isLocalFileProvider` | reworded to `policy.multiSelect` |
| `TreeProviderViewModel.ts` : `onTreeKeyDown` Delete / F2 | `provider.writable && provider.deleteItem` / `&& provider.rename` | `policy.canDelete` / `policy.canRename` |
| `TreeProviderViewModel.ts` : `publishTree` selection filter (`findNode` with `isLocalFileProvider ? fpNormalizeForCompare ...`) | type branch, inlined twice | `const key = sem.key; findNode(tree, key(href), (nodeHref, target) => key(nodeHref) === target)` |
| `TreeProviderViewModel.ts` : `revealItem` | `!local` -> loaded-only branch | `policy.reveal === "loaded-only"` |
| `TreeProviderViewModel.ts` : `toItemHref` | `local ? (fpIsAbsolute ? fpResolve : path) : treePathHref` | `sem.inputToHref(path) ?? treePathHref(provider, path)` |
| `TreeProviderView.ts` : `treeProps` `osDragEnabled` | `local` | `policy.osDrag` |
| `TreeProviderView.ts` : `treeProps` `acceptsFileDrop` | `writable && (importFiles \|\| transfer)` | `policy.acceptsFileDrop` |
| `TreeProviderView.ts` : `onTraitDrop` import-files branch | `isLocalFileProvider(provider)` -> `dropOsFilesInto` else `model.importFiles` | `policy.localFilesystem` (the branch is reworked in US-2351; here it only re-routes) |
| `tree-clipboard.ts` : `writeBoardTreeClipboard` | `!sourceCapability \|\| sourceKind !== "board"`; later the owned clone's `sourceKind !== "board"` | `policy.clipboard !== "snapshot"` for the source; the owned clone (a `ProxyTreeProvider` whose `transfer` also has `createClipboardSource`) is checked with `treeActionPolicy(owned).clipboard !== "snapshot"`; `sourceCapability` stays for `createClipboardSource` / `assertAvailable`. Error messages unchanged. (US-2350 later folds this into `openOwnedTreeSource`) |
| `tree-clipboard.ts` : `cut && (!writable \|\| !deleteItem)` | same-shape | `cut && !policy.canCut` |
| `tree-paste-actions.ts` : `verifyClipboardSource` | `!capability \|\| sourceKind !== "board"` | `treeActionPolicy(provider).clipboard !== "snapshot"` (message unchanged) |
| `tree-paste-actions.ts` : `pasteTreeClipboardInto` OS branch | `isLocalFileProvider(targetProvider)` | `clipboard === "os-paths"` |
| `tree-paste-actions.ts` : `!writable \|\| !capability` (two places) | writable target with a transfer engine | unchanged: this is "has a transfer engine", a capability presence test, not a type derivation |
| `tree-download-actions.ts` : `downloadBoardTreeItems` | `sourceKind !== "board"`; owned `sourceKind !== "board"` | `!policy.canDownload`; `!treeActionPolicy(ownedSource).canDownload` |
| `tree-drop-actions.ts` : `moveTreeItemsInto` | `isLocalFileProvider(provider) && remaining.length` | `policy.localFilesystem`; also update the doc comment that names `isLocalFileProvider` |
| `tree-drop-actions.ts` : `copyLocalItemsInto`, `dropOsFilesInto` | `!isLocalFileProvider(provider)` | `!policy.localFilesystem` |
| `drop-dispatch.ts` : `getTraitDropAction` (3 sites) | `provider.type === "file"` (copy-local), `provider.type !== "file"` (move-tree), `transfer && provider.type !== "file"` (transfer-files) | `policy.localFilesystem` / `!policy.localFilesystem` / `targetTransfer && !policy.localFilesystem`. `policy` computed once at the top (this function runs on every drag hover and twice per hover) |
| `os-clipboard.ts` : `pasteOsClipboardInto` | `!isLocalFileProvider` | `treeActionPolicy(provider).clipboard !== "os-paths"`; update the file header comment |
| `tree-drag-source.ts` : `registerTreeDragSource` | `!transfer \|\| provider.type === "archive"` | `!treeTransferCapability(provider)` (the `"archive"` check is dead: Archive has no `transfer`) |
| `tree-provider-path.ts` : `treeParentPath`, `treePathBasename`, `sameTreePath` | `isLocalFileProvider` branches | thin delegates to `treePathSemantics(provider).parent / .basename / .same`; function names and signatures stay (callers unchanged). The non-local bodies move into `POSIX_PATH_SEMANTICS` verbatim (including the drive-root and UNC guards) |
| `provider-tree-store.ts` : `identityForProvider` | `local ? fpNormalizeForCompare(href) : href` | `treePathSemantics(provider).key(href)`; the private function stays only if it still has several callers, else inline; remove the `isLocalFileProvider` and `fpNormalizeForCompare` imports |

### content/tree-providers

| file : symbol | current | replaced by |
|---|---|---|
| `TreeTransfer.ts` : `transfer` | `source.provider.type === "archive" \|\| target.provider.type === "archive"` throws `treeTransferArchiveUnsupported` | deleted: both providers were just checked to have a `transfer`, and Archive has none, so the line can never fire. The catalog key `dialogs.treeTransferArchiveUnsupported` is then dead and is **deleted** from `src/shared/i18n/en/dialogs.ts` and every pack in `assets/languages/` (step 9b) |
| `FileTreeProvider.ts` | `transfer.sourceKind: "local"` | keep; add `pathSemantics = LOCAL_PATH_SEMANTICS` |
| `ProxyTreeProvider.ts` | `sourceKind: "board"` | keep; no `pathSemantics` (default POSIX) |
| `TreeTransfer.ts` : `TreeTransferSource/Target`, conflict `sourceKind: TransferNodeKind` (file or folder) | unrelated field of the same name | unchanged |

### editors / scripting

| file : symbol | current | replaced by |
|---|---|---|
| `editors/category/CategoryEditor.ts` : `categoryViewProps` | `multiSelect: local \|\| sourceKind==="board"` | `treeActionPolicy(provider).multiSelect` |
| `editors/explorer/ExplorerEditorModel.ts` : `revealItem` | `!local` -> loaded-only | `policy.reveal === "loaded-only"` |
| same : file-selection sync (`setActivePage`-style code near `newMainEditor`) | `!local` select without reveal; `local && fpIsInside` reveal | `reveal === "loaded-only"` / `reveal === "by-path"` |
| same : `treeProvider` change handler (clears `searchState`), `openSearch`, `setSearchState`, `openSearchResult`, `composeSecondaryView` "search" id | `!local` / `local` | `policy.localFilesystem` (search is a local-filesystem feature) |
| `editors/explorer/ExplorerSecondaryView.ts` : double-click open-with, trailing board-open action, "search in folder" menu item, search button | `local` | `policy.localFilesystem` |
| `editors/board/BoardsPanelEditorModel.ts` : `rootPath` | `!local` returns "" | `!policy.localFilesystem` |
| `scripting/api-wrapper/PageWrapper.ts` : `workspaceFolder` | `!local` returns undefined | `!policy.localFilesystem` |
| `editors/shared/source-context.ts` : `findSourceProvider`, `provider.type === "file"` (3 places) | raw type on a tree provider | `treeActionPolicy(provider).localFilesystem`; the `"link"` checks stay (link/category provider, no policy member) |

After the edits `grep -rn "isLocalFileProvider\|=== \"file\"\|=== \"archive\"" src/renderer/{components/tree-provider,editors/explorer,editors/category,content/tree-providers}` must show only
content-provider (pipe) checks that are unrelated: `link-utils.ts`, `pipe-resource-server.ts`, `BoardEditorModel.ts`,
`ImageEditor.ts`, `page-explorer.ts`, `PageModel.ts`, `BoardContentResources.ts`, `board-pipe-utils.ts`,
`ContentPipe.ts`, `EditorStatusBarView.ts`. Those inspect `pipe.provider` (the byte provider, not an `ITreeProvider`).

## Implementation plan

Order matters: land the policy and path semantics first, then route call sites, then delete the old helper.

- [x] 1. Create `src/renderer/content/tree-providers/tree-path-semantics.ts` with `TreePathSemantics`,
      `LOCAL_PATH_SEMANTICS`, `POSIX_PATH_SEMANTICS`. Move bodies verbatim from `tree-provider-path.ts`
      (`treeParentPath`, `treePathBasename`, `sameTreePath`) and the `key` rule from `identityForProvider`;
      `inputToHref` for local from `TreeProviderViewModel.toItemHref` (`fpIsAbsolute(path) ? fpResolve(path) : path`).
- [x] 2. In `tree-provider-capabilities.ts` add `treePathSemantics`, `TreeActionPolicy`, `treeActionPolicy`. Keep
      `isLocalFileProvider` until step 12.
- [x] 3. `FileTreeProvider.ts`: `readonly pathSemantics = LOCAL_PATH_SEMANTICS;` beside `transfer`.
- [x] 4. `tree-provider-path.ts` and `provider-tree-store.ts`: delegate to the semantics (inventory rows above).
- [x] 5. `item-menus.ts`, `plural-actions.ts`: replace the three private predicates and every inline condition. Compute
      `const policy = treeActionPolicy(provider)` once per exported function. Keep every `startGroup` expression
      character-for-character apart from the condition.
- [x] 6. `provider-item-controller.ts`, `tree-keyboard-actions.ts`, `tree-clipboard.ts`, `tree-paste-actions.ts`,
      `tree-download-actions.ts`. In `tree-keyboard-actions.ts` replace the six positional parameters of
      `handleTreeClipboardKeyDown` with one options object (the area report criticises positional-flag signatures,
      TREE-6):

      ```ts
      export interface TreeClipboardKeyDownOptions {
          event: KeyboardEvent;
          provider: ITreeProvider;
          selected: ITreeProviderItem[];
          primary?: ITreeProviderItem;
          copyItems: (items: ITreeProviderItem[], cut: boolean) => Promise<void>;
          paste: (directory: string) => Promise<void>;
          /** Overrides the paste target (the folder page pastes into its open folder). */
          pasteDirectory?: string;
          /** Default true; the folder page keeps its old preventDefault-only consume. */
          stopPropagation?: boolean;
      }
      export function handleTreeClipboardKeyDown(options: TreeClipboardKeyDownOptions): boolean;
      ```
      Update both callers: `TreeProviderViewModel.onTreeKeyDown` (passes `primary: node?.data`) and
      `CategoryViewModel.onKeyDown`.
- [x] 7. `CategoryViewModel.ts`: delete the clipboard half of `onKeyDown`, call the shared handler with
      `{ stopPropagation: false, pasteDirectory: this.props.category }`; route `allowsDrag`, `acceptsDrops`,
      `acceptsDrag`, the Delete key. Before:

      ```ts
      const capability = treeTransferCapability(provider);
      const clipboardSupported = isLocalFileProvider(provider) || capability?.sourceKind === "board";
      if (!clipboardSupported) return;
      if (e.ctrlKey && !e.altKey && !e.shiftKey) { ... c / x / v ... }
      if (!this.props.multiSelect) return;
      ```
      After:
      ```ts
      if (handleTreeClipboardKeyDown({
          event: e, provider, selected: this.selectionItems(),
          copyItems: this.itemController.copyItemsToClipboard, paste: this.itemController.paste,
          pasteDirectory: this.props.category, stopPropagation: false,
      })) return;
      if (!this.props.multiSelect) return;
      ```
      (`ProviderItemController.isEditableTarget` early return stays; the handler repeats it harmlessly.)
- [x] 8. `TreeProviderViewModel.ts`: `onTreeKeyDown` Delete/F2, `publishTree` selection filter, `revealItem`, `toItemHref`.
      Net line count must not grow (guardrail 3): the removals above outweigh the added `treeActionPolicy` imports;
      re-count with `wc -l` before finishing (753 now). `CategoryViewModel.ts` (686) and `TreeProviderView.ts` (630) also
      must not grow.
- [x] 9. `TreeProviderView.ts`, `drop-dispatch.ts`, `tree-drop-actions.ts`, `os-clipboard.ts`, `tree-drag-source.ts`,
      `TreeTransfer.ts` (delete the dead archive line only).
- [x] 9b. Delete the `treeTransferArchiveUnsupported` entry from `src/shared/i18n/en/dialogs.ts` and from every
      `assets/languages/*.lang.json` pack. Deletion only, with the Edit tool (never a shell or `node -e`; see the
      encoding rule for non-English text). Then `npm run i18n:check` must report every pack complete (`N/N`) with no
      stale hashes.
- [x] 10. Editors / scripting rows (`CategoryEditor`, `ExplorerEditorModel`, `ExplorerSecondaryView`,
      `BoardsPanelEditorModel`, `PageWrapper`, `source-context`).
- [x] 11. Update comments that name `isLocalFileProvider` (`CategoryViewModel` prop doc, `tree-drop-actions` doc block,
      `os-clipboard.ts` header).
- [x] 12. Delete `isLocalFileProvider`; grep proves no use remains (`grep -rn isLocalFileProvider src`).
- [x] 13. `npm run typecheck` (the strict gate covers `content`, `components`, `api`, `scripting`; `editors` is not
      strict, but keep new code strict-clean) and `npm run lint` (import zones must stay green; no new zone or
      exception). No unit tests (project rule).

### Before / after, representative

`item-menus.ts`:

```ts
// before
function canClipboardCut(provider: ITreeProvider, isRoot: boolean): boolean {
    return !isRoot && (isLocalFileProvider(provider)
        || (!!provider.writable && !!provider.deleteItem && treeTransferCapability(provider)?.sourceKind === "board"));
}
// after: deleted; in getFolderMenuItems
const policy = treeActionPolicy(provider);
if (policy.canCopy) { if (!isRoot && policy.canCut) { ...cut item... } ... }
```

`drop-dispatch.ts`:

```ts
// before
if (sameSource && forceCopy && provider.type === "file") { ... }
// after
const policy = treeActionPolicy(provider);            // once, at the top
if (sameSource && forceCopy && policy.localFilesystem) { ... }
```

## Concerns

- **Behaviour parity of `canCut` for local:** the file provider is always cut-capable on non-root rows today even if
  `deleteItem` is absent; `canCut` keeps that (the `deleteItem` requirement applies to the snapshot case only).
  `FileTreeProvider.writable` is a constant `true`, so no runtime flip.
- **`canPaste` for local ignores `writable`:** same as today (the menus never checked it); the policy keeps it.
- **A snapshot provider without `createClipboardSource` presence:** `ProxyTreeProvider.transfer.createClipboardSource`
  is always present but throws when the factory is not installed or the owner is gone; the policy answers "declared",
  the action still checks availability (`assertAvailable`, the throw is caught and shown as today).
- **`multiSelect` semantics:** only the folder page (`CategoryEditor`) derives it. The Explorer tree passes
  `multiSelect: true` (`ExplorerSecondaryView`); that stays, so the Explorer tree on an archive or Mneme root still
  multi-selects. Not changed here (menus would differ otherwise).
- **Mneme is `writable` and has no `transfer`:** clipboard `"none"`, `canPaste` false, `acceptsFolderPageDrop` false
  (matches today: no Copy/Cut/Paste in its menus, folder page refuses drops), but `canDelete/canRename/...` follow its
  methods. Verified identical to today's conditions row by row.
- **Archive:** `writable = false` so every mutating member is false; `clipboard` is `"none"` (no `transfer`).
- **Keyboard option names:** `stopPropagation` default `true` preserves the Explorer tree; the folder page passes
  `false`. If a later task finds nothing above the folder page needs the event, it can drop the option; do not decide
  that here.
- **US-2349 coordination:** `TreePathSemantics.key` is exactly today's `identityForProvider` rule (local:
  `fpNormalizeForCompare`; else the raw href). `treeItemKey(provider, href)` in `href-utils.ts` is then
  `treePathSemantics(provider).key(href)` with whatever refinement US-2349 chooses; add a join member there
  (`join(folder, name)`) if TREE-2 needs it. This task adds no `join` and does not touch `hrefKey`, `sameHref`,
  `hrefCompareKey` or path joining.
- **Not touched, on purpose:** drop execution (US-2351), live-source helpers (US-2350: the duplicated "create clipboard
  source / check kind" code is only re-routed to the policy here), href identity (US-2349).
- **`window.persephone`:** nothing in this task touches the board bridge; no `BOARD_BRIDGE_VERSION` bump. The
  board-facing `treeProviders.register` contract is untouched.
- **ai-vision / agent-visible text:** no change to descriptors, member docs or `data-name`s.
- **Docs:** `/document` at epic completion updates `doc/architecture/key-files.md` (line about `isLocalFileProvider`),
  `doc/architecture/secondary-views.md` (the `isLocalFileProvider` mention near the Explorer search text) and adds the
  two new files to the index.

## Acceptance criteria

- [ ] `treeActionPolicy` and `treePathSemantics` exist in `content/tree-providers/` and are the only place that reads
      `provider.type`, `transfer.sourceKind` or `createClipboardSource` to decide an action.
- [ ] `isLocalFileProvider` is gone; no `type === "file"` or `"archive"` check on an `ITreeProvider` remains in
      `components/tree-provider`, `editors/explorer`, `editors/category`, `editors/shared/source-context.ts`,
      `content/tree-providers`, `PageWrapper`, `BoardsPanelEditorModel`.
- [ ] `CategoryViewModel.onKeyDown` has no clipboard logic of its own.
- [ ] Context menus on a file row, folder row, root row, multi-selection and background are identical (items, order,
      group separators, labels) for the file provider, a writable board tree, a read-only board tree, an archive tree
      and a Mneme tree.
- [ ] Ctrl+C / X / V behave as before in the Explorer tree and in the folder page (target folder, propagation).
- [ ] `TreeProviderViewModel.ts`, `CategoryViewModel.ts`, `TreeProviderView.ts` line counts are not greater than before.
- [ ] `npm run typecheck` and `npm run lint` pass; no new eslint zone or exception.
- [ ] `dialogs.treeTransferArchiveUnsupported` is removed from the English catalog and every language pack;
      `npm run i18n:check` reports every pack complete with no stale hashes.
- [ ] `handleTreeClipboardKeyDown` takes one options object; both callers updated.
- [ ] Every `TreeActionPolicy` member has at least one reader after routing (see "Member readers"); unread members are deleted.

## Tests and live checks

UI tests that exercise the re-routed code (run the relevant modules with `npm run test:ui -- --area <area>`; see
`.claude/skills/ui-tests/SKILL.md`):

- `integration-test/tests/sidebar/explorer/explorer.test.mjs`: Explorer context menu create/rename/delete; OS file
  clipboard copy/move (Ctrl+C/X/V path); drag fails safely (OS drag).
- `integration-test/tests/editors/folder/folder-view.test.mjs`: folder page create/rename/delete, OS-clipboard
  copy/move (folder-page keyboard handler), and "Archive Folder View ... exposes no write actions" (archive policy).
- `integration-test/tests/boards/trees/transfer.test.mjs`: board copy/paste/cut menus, "read-only trees offer Copy and
  Download to... but no write actions", "board item menus expose Download to...".
- `integration-test/tests/boards/trees/mutations-and-provider.test.mjs`: board tree create/rename/delete, read-only
  connection, "tree item menus expose no local import, reveal, or terminal actions".
- `integration-test/tests/sidebar/search/search.test.mjs`, `sidebar/panels/other-panels.test.mjs` (Explorer search is
  gated by `localFilesystem`).
- `integration-test/tests/boards/trees/open-browse.test.mjs` and `loading-errors-and-restore.test.mjs` (selection and
  expansion restore through `sem.key`).

No existing test presses Ctrl+C/X/V on the folder page or the board tree. The owner should check these live:

1. Right-click a file, a folder, the tree root and a multi-selection in (a) a local Explorer tree, (b) a writable board
   tree, (c) a read-only board tree, (d) an archive tree, (e) a Mneme tree. Compare against the previous build:
   same items, order and separators; Download to... only on board rows; no Cut on any root; Copy on the root only for
   the local tree; Open terminal here only local.
2. Ctrl+C / Ctrl+X / Ctrl+V in the local Explorer tree and in a local folder page (paste lands in the open folder) and
   in a board tree and board folder page; Ctrl+X on a read-only board tree does nothing; Ctrl+V on a read-only board
   tree does nothing; Ctrl+C on a board root does nothing.
3. Delete key and F2 in the tree and the folder page; Delete on a read-only provider does nothing.
4. Reveal of the active file in a local tree (expands ancestors) and in a board tree (only when loaded); expandPath via
   the script API on a local tree with `C:/a/b`-style input.
5. Explorer search button and "Search in folder" appear only for local trees.

## Files with no changes

- `src/renderer/api/types/io.tree.d.ts` (script-facing `ITreeProvider`; `pathSemantics` is read through a cast)
- `src/renderer/content/tree-providers/ArchiveTreeProvider.ts`, `MnemeTreeProvider.ts` (default POSIX semantics)
- `src/renderer/content/tree-providers/ProxyTreeProvider.ts` (keeps `sourceKind: "board"` and its `transfer`)
- `src/renderer/components/tree-provider/href-utils.ts`, `tree-path.ts` (US-2349), `item-crud-actions.ts`
  (`newChildHref` joins through `transfer`; US-2349/2351), `tree-live-source` (does not exist yet; US-2350)
- `src/renderer/editors/explorer/board-tree-pages.ts` (moved there from `api/boards/board-tree-page.ts` by US-2352),
  `src/shared/board/*`, the module-service host, `src/shared/board-bridge-version.ts`, `eslint.config.mjs`,
  `scripts/typecheck-strict.mjs`. (`src/shared/i18n/**` and `assets/languages/**` change only for the one key deletion.)
- Content-provider (`pipe.provider.type`) checks: `link-utils.ts`, `pipe-resource-server.ts`, `PageModel.ts`,
  `page-explorer.ts`, `ImageEditor.ts`, `BoardEditorModel.ts`, `BoardContentResources.ts`, `board-pipe-utils.ts`,
  `ContentPipe.ts`, `EditorStatusBarView.ts`

## Files Changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/tree-path-semantics.ts` | new: `TreePathSemantics`, local and POSIX implementations |
| `src/renderer/content/tree-providers/tree-provider-capabilities.ts` | add `treePathSemantics`, `TreeActionPolicy`, `treeActionPolicy`; delete `isLocalFileProvider` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | declare `pathSemantics` |
| `src/renderer/content/tree-providers/TreeTransfer.ts` | delete the dead `"archive"` check |
| `src/shared/i18n/en/dialogs.ts`, `assets/languages/*.lang.json` (every pack) | delete the `treeTransferArchiveUnsupported` entry |
| `src/renderer/components/tree-provider/item-menus.ts` | drop the three private predicates; route through the policy |
| `src/renderer/components/tree-provider/plural-actions.ts` | route through the policy |
| `src/renderer/components/tree-provider/provider-item-controller.ts` | route through the policy |
| `src/renderer/components/tree-provider/tree-keyboard-actions.ts` | route; add `options` (`stopPropagation`, `pasteDirectory`) |
| `src/renderer/components/tree-provider/tree-clipboard.ts`, `tree-paste-actions.ts`, `tree-download-actions.ts` | route kind checks through the policy |
| `src/renderer/components/tree-provider/CategoryViewModel.ts` | delete clipboard key half; route drag/drop/delete gates |
| `src/renderer/components/tree-provider/TreeProviderViewModel.ts` | route keys, selection filter, reveal, `toItemHref` |
| `src/renderer/components/tree-provider/TreeProviderView.ts` | route `osDragEnabled`, `acceptsFileDrop`, import branch |
| `src/renderer/components/tree-provider/drop-dispatch.ts`, `tree-drop-actions.ts`, `os-clipboard.ts`, `tree-drag-source.ts` | route; delete dead archive check |
| `src/renderer/components/tree-provider/tree-provider-path.ts`, `provider-tree-store.ts` | delegate to path semantics |
| `src/renderer/editors/category/CategoryEditor.ts` | `multiSelect` from the policy |
| `src/renderer/editors/explorer/ExplorerEditorModel.ts`, `ExplorerSecondaryView.ts` | search, open-with, reveal through the policy |
| `src/renderer/editors/board/BoardsPanelEditorModel.ts`, `src/renderer/scripting/api-wrapper/PageWrapper.ts`, `src/renderer/editors/shared/source-context.ts` | `localFilesystem` instead of the type string |
