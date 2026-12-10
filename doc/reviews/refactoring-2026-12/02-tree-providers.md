> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 02 Tree providers and remote trees: refactoring review

## Summary

Since the 2026-11-15 baseline, EPIC-217 to EPIC-220 added board trees (`ProxyTreeProvider`), chunked provider writes, the cross-tree `TreeTransfer` engine, board clipboard/paste/download and per-folder board watches. That is about 5,400 added lines over 69 files. Most of the shapes from the previous round held. `ProviderTreeStore`, `ProviderTreeExpansion`, `ProviderTreeLoading`, `ProviderTreeWatchController` and `ProviderItemController` exist and are used. `TreeProviderViewModel` went from 814 to 767 lines. The host side was split into small modules (`tree-provider-dispatch`, `provider-write-sessions`, `provider-watch-subscriptions`).

What eroded is the capability contract. UIK-3 asked for declared capabilities instead of sniffing. The new work did add a strict `TreeTransferCapability`, but the UI decides almost every action by combining `isLocalFileProvider` (a `type === "file"` check), `transfer?.sourceKind === "board"`, `writable` and `deleteItem`, and it does this again at each call site. Href and path identity also split again. Security-relevant board rules (accepted owner, owned scheme, credential-free href) are written several times on both sides of the wire, and one wire result is validated three times by three hand-written validators.

**The three biggest problems:**
1. **Tree action policy is re-derived at about 40 call sites** from `type === "file"` and `sourceKind === "board"` combinations. The keyboard clipboard rules exist twice, and the drop executor exists twice, one copy in a view (TREE-1, TREE-6).
2. **Board acceptance and owned-href rules live outside the registries.** `ProxyTreeProvider` re-implements `acceptedBoardTreeProviderForRoot`, a private copy of `normalizeScheme` and two different-strength href checks, and the host repeats the credential check twice (TREE-3).
3. **The provider wire has no typed client.** Request, envelope validation and error mapping are written four times in the renderer. The tree result is validated by the host, by `moduleService.requestTree` and again by `ProxyTreeProvider.request`. Wire types (`linkKind` union, `{mkdir, rename, delete}`) are spelled five times each (TREE-4).

## Findings

### TREE-1: Tree action policy is re-derived per call site from `type === "file"` and `sourceKind === "board"`
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Predicate: `src/renderer/content/tree-providers/tree-provider-capabilities.ts:70-72` (`isLocalFileProvider` = `provider.type === "file"`), `:34-37` (`treeTransferCapability`).
  - Clipboard gates: `components/tree-provider/item-menus.ts:30-42` (private `canClipboardCopy` / `canClipboardCut` / `canPaste`), `:105`, `:142`, `:172-191`, `:211`; `plural-actions.ts:47-48`, `:73`, `:87-107`; `provider-item-controller.ts:84-91`, `:119-133`; `tree-keyboard-actions.ts:19-36`; `CategoryViewModel.ts:390-416`.
  - Same-shape checks: `tree-clipboard.ts:80-81`, `:97-98`; `tree-paste-actions.ts:14-15`, `:70`, `:80`; `tree-download-actions.ts:46-47`, `:58-59`; `CategoryViewModel.ts:456`, `:502`, `:514`; `TreeProviderView.ts:355`, `:390`, `:585`; `editors/category/CategoryEditor.ts:214`; `editors/explorer/ExplorerEditorModel.ts:144`, `:181`, `:216`, `:223`, `:256`, `:266`.
  - Raw type strings next to the helper: `drop-dispatch.ts:38`, `:55`, `:84` (`provider.type === "file"` / `!== "file"`); `tree-drag-source.ts:10` and `TreeTransfer.ts:72` (`type === "archive"`, dead: `ArchiveTreeProvider` has no `transfer`, so `treeTransferCapability` already returns undefined).
- **Problem:** "Can this tree copy / cut / paste / delete / download / OS-drag / multi-select?" has no owner. Each site rebuilds the answer from four inputs. `sourceKind === "board"` appears about 20 times. It is used as a proxy for "has a page-independent clipboard source" (`createClipboardSource`), which is a capability, not a kind. The copies already differ:
  - The Ctrl+C/X/V rules are written twice: `handleTreeClipboardKeyDown` (`tree-keyboard-actions.ts:7-40`) and `CategoryViewModel.onKeyDown` (`:390-416`). The second does not use the first.
  - Cut is allowed by `item-menus.ts:34-37` when `writable && deleteItem && board`; `provider-item-controller.ts:130` and `tree-clipboard.ts:87` re-check the same thing; `tree-keyboard-actions.ts:36-37` spells it again.
  - Path semantics also branch on the type: `tree-provider-path.ts:9`, `:20`, `:38`, `provider-tree-store.ts:31-33`, `TreeProviderViewModel.ts:292-295`, `:564`, `:584`, and the reveal branch twice (`TreeProviderViewModel.revealItem` `:559-582` and `ExplorerEditorModel.revealItem` `:181-191`).
  
  The previous round's UIK-3 step 2 asked for exactly this contract. The new code added a capability object, then read it through the kind field.
- **Refactor:**
  1. Add one policy function next to the capabilities, `treeActionPolicy(provider)` in `content/tree-providers/tree-provider-capabilities.ts`. It returns `{ clipboard: "os-paths" | "snapshot" | "none", canCut, canPaste, canDelete, canDownload, osDrag, multiSelect }`. Derive `clipboard: "snapshot"` from `transfer.createClipboardSource` being present, not from `sourceKind`.
  2. Route `item-menus`, `plural-actions`, `provider-item-controller`, `tree-keyboard-actions`, `tree-clipboard`, `tree-paste-actions`, `tree-download-actions`, `CategoryEditor` and `CategoryViewModel` through it. Delete `CategoryViewModel.onKeyDown`'s clipboard half and call `handleTreeClipboardKeyDown` (it already takes a `paste(directory)` callback).
  3. Add a path-semantics member to the capability (for example `transfer.pathKind: "local" | "posix"`, or `sameTreePath` / `parentPath` methods) so `tree-provider-path.ts`, `provider-tree-store.ts` and the reveal code stop asking for the type.
  4. Replace the three raw `provider.type === "file"` checks in `drop-dispatch.ts` with the policy. Delete the two dead `"archive"` checks.
- **Risk / contracts:** No persisted data. Menu contents and their order are agent-visible through `ai-vision` and the context-menu tests. Keep every item and its visibility per provider unchanged; this is a pure re-routing. `sourceKind` stays on the capability because `TreeTransfer` may still need it for diagnostics.

### TREE-2: Href and path identity split again; path joining is spelled six ways
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `components/tree-provider/href-utils.ts:6-11` (`hrefKey`: whole href lowercased on Windows, board schemes exempt).
  - `provider-tree-store.ts:31-33` (`identityForProvider`: `fpNormalizeForCompare` for the file provider, which also normalizes separators, else raw).
  - `TreeProviderViewModel.ts:288-296` (the same rule as `identityForProvider`, inlined).
  - `content/tree-providers/ProxyTreeProvider.ts:50-52` (a private `hrefKey` that returns the href unchanged and shadows the shared name).
  - Joining: `tree-path.ts` `joinTreeChild`; `ProxyTreeProvider.ts:391-394` `joinItemPath`; `module-service-host/tree-provider-dispatch.ts:88` (`requestedPath === "/" ? ... : ...`); `tree-drop-actions.ts:99` (`?? \`${target.path}/${item.title}\``); `tree-drop-actions.ts:355-357` (`targetPath + "/" + source.title`); `FileTreeProvider.ts:91` (`fpJoin`).
  - Containment: `ProxyTreeProvider.ts:300-307` (`pathInside`) vs `FileTreeProvider.ts:97-99` (`isKeyInside`) vs `tree-drop-actions.ts:396-414`.
- **Problem:** UIK-3 step 3 established `hrefKey` as the one identity helper for selection, membership and watch matching. The store and the view model now use a second rule. Both are "case-insensitive on Windows", but they disagree on separators: `hrefKey("C:/a")` is not `hrefKey("C:\\a")`, while `fpNormalizeForCompare` treats them as equal. Which one applies depends on which file you are in. The board provider's private `hrefKey` adds a third name for "identity". Joining is re-derived at each call site, including fallbacks that bypass `transfer.joinChild` and its name validation.
- **Refactor:** Make `href-utils.ts` own both forms: `hrefKey(href)` for opaque hrefs and `treeItemKey(provider, href)` that delegates to the provider's path semantics from TREE-1 step 3. Have `provider-tree-store.ts` and `TreeProviderViewModel.publishWatchTree` call it. Rename the private helper in `ProxyTreeProvider` (or drop it; board hrefs are already case-sensitive in `hrefKey`). Replace the two hand-joined fallbacks in `tree-drop-actions.ts` with `transfer.joinChild` when a capability exists and `joinTreeChild` otherwise. On the host, keep the `expectedPath` rule but name it (`joinBoardTreePath` in `shared/board/board-tree-path.ts`) so the renderer's `joinItemPath` can import the same function.
- **Risk / contracts:** `selectedHref` and expanded paths are persisted in Explorer state (`TreeProviderViewSavedState`). Keep stored values as written and compare through the key; do not rewrite them.

### TREE-3: Board acceptance and owned-href rules are re-implemented outside the registries
- **Priority:** P1
- **Effort:** S
- **Where:**
  - `content/tree-providers/ProxyTreeProvider.ts:396-403` (`currentAcceptedProvider`) re-implements `content/registry.ts:236-244` (`acceptedBoardTreeProviderForRoot`: trusted, `tree`, declared root equals accepted owner).
  - `editors/explorer/ExplorerProviderRecovery.ts:82-86` (`isCurrentAcceptedBoard`), a third spelling.
  - Accepted-root equality repeated inside `ProxyTreeProvider`: `:171-174`, `:322-323`, `:424-427`.
  - Scheme normalization copied from the private `normalizeScheme` (`content/scheme-registry.ts:55-57`) at `ProxyTreeProvider.ts:180` and `:312`.
  - Owned-href check written twice with different strength: `ProxyTreeProvider.list` `:176-184` (scheme declared + owner) vs `validateOwnedHref` `:309-319` (adds URL parse and credential rejection). `list()` does not call `rememberListedItems` (`:321-329`), which does the stronger check.
  - Host: `module-service-host/tree-provider-dispatch.ts:90-95` (inline credential check in `copyTreeItems`) next to `validTreeHref` `:128-135` (same rule, used only by `copyTreeItems`' sibling `copyTreeStat`).
  - Name validation: `ProxyTreeProvider.ts:230-234`, `FileTreeProvider.ts:201-204` (same first line), `tree-provider-dispatch.ts:83-84`.
- **Problem:** Guardrail 2 says board rules live in `src/shared/board/` and the board registries. "Which board owns this tree type right now" is a trust decision; the registry has a function for it and the provider re-derives it. The owned-href rule decides which links a board tree may hand the renderer. It exists in three places with two strengths. The host does reject credentials today, so the weaker renderer copy is not exploitable, but nothing ties the copies together.
- **Refactor:**
  1. Add `acceptedBoardTreeProvider(type): { boardRoot, schemes } | undefined` to `content/registry.ts` (built from the existing `acceptedBoardTreeProviderForRoot`). Use it in `ProxyTreeProvider.currentAcceptedProvider`, `requireAcceptedProvider` and `ExplorerProviderRecovery.isCurrentAcceptedBoard`.
  2. Add `isOwnedBoardHref(href, boardRoot, declaredSchemes)` to `scheme-registry.ts`, next to `isAcceptedBoardSchemeForRoot`, using `normalizeScheme`. Call it from one `ProxyTreeProvider.recordListedItems()` that both `list()` and `listTransferChildren()` use.
  3. Move the credential-free URL rule (`new URL`, no `username` / `password`, no `@` in authority) to `shared/board/board-tree-path.ts` as `isCredentialFreeHref`. Use it in `copyTreeItems`, `copyTreeStat` and the renderer check.
  4. One `isValidTreeEntryName` in the same shared file for the three name checks. `FileTreeProvider` keeps its extra Windows rules on top.
- **Risk / contracts:** The host's accepted shapes (`ProviderTreeItem`, `ProviderTreeStat`) and its error messages are the board author's contract. Keep the error codes (`provider-invalid-result`) unchanged.

### TREE-4: The provider wire has no typed client; one result is validated three times
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Renderer request + envelope check + error mapping, four times: `api/module-service.ts:402-447` (`requestTree`), `content/tree-providers/ProxyTreeProvider.ts:418-462` (`request`), `content/providers/ProxyProvider.ts:121-143` (`request`), `content/providers/proxy-write-session.ts:15-35`.
  - Three validators for the same tree result: host `module-service-host/tree-provider-dispatch.ts:75-126` (`copyTreeItems` / `copyTreeStat`), renderer `module-service.ts:425-444` (re-checks `stat.linkKind`, `deleteMode`, `size`), then `ProxyTreeProvider.request` `:443-452` and every caller re-checks `result.operation` (`:168`, `:240`, `:259`, `:284`, `:334`).
  - `ProxyTreeProvider.request` catches the coded error from `requestTree` and rebuilds it (`:455-457`).
  - Duplicated wire types: the link-kind union in `ipc/module-service-channels.ts:221`, `module-service-host/service-api.ts:51`, `tree-provider-capabilities.ts:3`, `FileTreeProvider.ts:224`, `module-service.ts:432`. The `{ mkdir; rename; delete }` shape in `module-service-channels.ts:288`, `tree-provider-dispatch.ts:26`, `:204`, `module-service.ts:64`, `:622`. The implementation interface twice: `tree-provider-dispatch.ts:13-20` (`TreeProviderImplementation`) and `service-api.ts:64-71` (`TreeProviderImplementationDeclaration`).
  - Host/renderer copies: `copyProviderStatus` (`provider-dispatch.ts:468-495` and `ProxyProvider.ts:36-69`, with different behaviour: the host truncates `text` to 120, the renderer rejects it), `isUint8Array`, `isRecord`.
- **Problem:** Each new provider operation adds another hand-written request/validate/map block, and each new field must be added to up to three validators. This is the "rule in one place" problem at the wire. The renderer's correlator in `module-service.ts` (its own `pending` map, `:23`, `:340-396`) predates the baseline and is out of scope, but `requestTree` builds on it instead of narrowing it.
- **Refactor:**
  1. Put the per-operation result shapes and validators in one module both sides can import (`ipc/module-service-channels.ts` already holds the types; add `ipc/provider-wire.ts` with `parseProviderResult(operation, value)`). The host keeps its strict copy-out (`copyTreeItems` / `copyTreeStat` own size limits and path rules). The renderer only checks the envelope and the operation tag through that parser.
  2. Add one renderer client, `content/providers/provider-client.ts`: `providerRequest<Op>(boardRoot, message, signal): Promise<ProviderSuccess<Op>>`. It owns transport, `providerResultError` and `mapProviderRequestError`. `ProxyProvider`, `ProxyTreeProvider` and `beginProxyWriteSession` call it. `moduleService.requestTree` goes away.
  3. Name the shared types in the ipc module: `ProviderTreeLinkKind`, `ProviderTreeCapabilities`. Make `service-api.ts` re-export `TreeProviderImplementation` instead of re-declaring it.
  4. Move `copyProviderStatus` to `shared/` and pick one rule for long `text` (the host one, truncation).
- **Risk / contracts:** The private host↔renderer wire ships together (roadmap §7), so shapes can move freely. The board-facing `persephone.treeProviders.register` contract and its error codes must not change.

### TREE-5: Live-selection verification and the owned-source dance are copied three times
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Re-list parents and verify each item by href/title/category/isDirectory: `components/tree-provider/tree-clipboard.ts:105-117`, `tree-paste-actions.ts:17-29`, `tree-download-actions.ts:25-39`.
  - Cut verification (`pathForLink` → `stat` → `deletionMode`): `tree-clipboard.ts:118-129` and `tree-paste-actions.ts:30-42`.
  - "Create clipboard source, check it is a board source, `assertAvailable`": `tree-clipboard.ts:95-104` and `tree-download-actions.ts:53-61`.
  - Item-to-link copy: `tree-clipboard.ts:61-71` (`selectedLink`) and `tree-download-actions.ts:13-23` (`toLink`).
- **Problem:** Three entry points (copy, paste, download) each do the same freshness check against the live board tree. They differ only in the error message key. A change to what counts as "the same item" has to be made three times.
- **Refactor:** New `components/tree-provider/tree-live-source.ts` with `openOwnedTreeSource(provider)`, `verifyLiveSelection(provider, items, { cut, missingMessage })` and `toTreeLink(item)`. The three modules call them. The clipboard record logic in `tree-clipboard.ts` stays where it is.
- **Risk / contracts:** User-visible messages differ per entry point (`treeClipboardItemUnavailable` vs `treeTransferLiveSourceUnavailable`); pass the key in, do not merge them.

### TREE-6: Drop execution is written twice, and one copy lives in a view
- **Priority:** P2
- **Effort:** M
- **Where:**
  - `components/tree-provider/TreeProviderView.ts:545-590` (`canTraitDrop`, `onTraitDrop`).
  - `components/tree-provider/CategoryViewModel.ts:609-660` (`canDropOn`, `performDrop`).
  - Dead model method: `TreeProviderViewModel.ts:736-747` (`dropOsFilesInto`, no callers; the view calls the raw action at `TreeProviderView.ts:586` without the model's rebuild and with a different target rule, `resolveDropTarget` vs `importCategoryFor`).
  - `drop-dispatch.ts:21-28`: six positional parameters, two of them booleans; both hosts call it twice per hover (`forceCopy` false, then true), computing `resolveDropTarget` twice.
- **Problem:** `getTraitDropAction` is a good pure resolver, but executing its result (a nine-branch `if` over `action.kind`) is copied. The copies already differ. The tree decides "same source" from the link trait's source id, while the folder page uses `action.sourceProvider.sourceUrl`. The tree rebuilds after some branches but not others. The tree's copy sits in a `VanillaView`, against `doc/standards/model-view-pattern.md` (the view renders; the model holds logic).
- **Refactor:** Add `executeTraitDropAction(action, { provider, target, mode, importLinks?, importFiles? }): Promise<boolean>` to `drop-dispatch.ts` (or `tree-drop-actions.ts`), returning "changed". Put `canDrop(target, payload)` and `drop(target, payload, event)` on `ProviderItemController`, which both models already own; each model supplies the refresh. `TreeProviderView` forwards to its model. Give `getTraitDropAction` an options object, and a single call that reports both move and copy acceptance. Delete `TreeProviderViewModel.dropOsFilesInto`.
- **Risk / contracts:** Drop behaviour is covered by the UI tests (EPIC-218 transfer tests). Keep each `action.kind` → user action mapping as it is today, including which confirm dialog appears.

### TREE-7: Three write-session state machines, two of them polling
- **Priority:** P2
- **Effort:** M
- **Where:** `content/providers/file-write-session.ts:23-123`, `content/providers/proxy-write-session.ts:48-120`, `module-service-host/provider-write-sessions.ts:29-147`. Busy-wait loops at `file-write-session.ts:89` and `proxy-write-session.ts:98` (`while (busy) await setTimeout(0)`). Chunk-limit error types differ: `file-write-session.ts:43-45` throws `Error`, `proxy-write-session.ts:65-67` throws `ProviderOperationError("provider-payload-too-large")`. `file-write-session.ts:5` uses `require("fs")` and is not in the `doc/standards/coding-style.md` exception list (`:342-358`).
- **Problem:** "open / busy / committed / aborted, abort waits for the running operation, signal abort triggers abort, settle once" is the same lifecycle in all three. The host version awaits the in-flight operation promise (`session.operation`). The two renderer versions poll the event loop instead. Each version re-spells state checks (`assertOpen`, `assertOperation`, `require`) and `finish()` bookkeeping. A fourth provider with chunked writes would copy one of them again.
- **Refactor:** Extract `shared/write-session-lifecycle.ts`: a small class that owns state, the current operation promise, signal wiring and a one-shot settle callback, with `run(op)` and `abort(cleanup)`. `FileWriteSession` and `ProxyWriteSession` supply only their I/O (`handle.write` / rename; `writeChunk` / `writeCommit` / `writeAbort` requests). Optionally the host `ProviderWriteSessions` uses it per session. Use one error for an oversized chunk (`ProviderOperationError("provider-payload-too-large")`). Add `file-write-session.ts` to the `require("fs")` exceptions next to `FileProvider.ts`, or fold it into `FileProvider.ts`'s exception.
- **Risk / contracts:** `IProviderWrite` is script-facing (`api/types/io.provider`). Keep its methods and the "terminated / cancelled" error texts that scripts may match.

### TREE-8: `TreeTransfer` is three phases in one method; `copyFile` mixes four jobs
- **Priority:** P2
- **Effort:** M
- **Where:** `content/tree-providers/TreeTransfer.ts:67-227` (`transfer`: plan, copy and delete phases with per-item status mutation); `:207-213` and `:215-221` (identical abort-finalization blocks); `:272-331` (`copyNode`, nine positional parameters plus a mutable `state` bag); `:346-459` (`copyFile`: range streaming, buffering fallback, progress, session cleanup). In the caller, `components/tree-provider/tree-drop-actions.ts:229-239` (`runTreeTransfer`, nine parameters including three positional flags).
- **Problem:** The engine is correct-looking and well guarded, but it is hard to change safely. Every phase reads and writes `plan.result.status` and `plan.complete`. The same cancel rule is written twice. `copyFile` cannot be reused or reasoned about apart from the transfer loop.
- **Refactor:** Keep `TreeTransfer` as the owner (it is documented in `doc/architecture/content-pipeline.md:243-249`). Inside it, introduce a per-call `TransferRun` holding source, target, capabilities, options, totals and counters. Split `planItems()`, `copyPlanned()`, `deleteMovedSources()` and `finalizeCancelled()`. Move the byte copy into `copyPipeContent(sourcePipe, targetPipe, { size, signal, onBytes })` in the same folder; it owns chunking, buffering and the session commit/abort. Give `runTreeTransfer` an options object (`{ sharedChoice, showSummary, confirm, controller }`).
- **Risk / contracts:** Per-item statuses (`copied`, `moved`, `skipped`, `failed`, `cancelled`, `copied-not-deleted`) feed the summary dialog and the UI tests. Keep the order of checks, especially "delete sources only after a complete copy".

### TREE-9: Board owner-change tracking is written three times with three timing rules
- **Priority:** P2
- **Effort:** S
- **Where:** `content/tree-providers/ProxyTreeProvider.ts:528-540` (`subscribeForOwnerChanges`, one microtask, string `!==`); `content/tree-providers/board-tree-watches.ts:34-36`, `:103-114` (`onAvailability`, one microtask, string `===`); `editors/explorer/ExplorerProviderRecovery.ts:22-23`, `:41-45`, `:146-155` (two nested microtasks, `BoardRoot.equals`). `ProxyTreeProvider.ts:116-122` hands `BoardTreeWatches` three callbacks (`getAccepted`, `requireAccepted`, `subscribeAvailability`) to reach the same state.
- **Problem:** All three answer "did the accepted owner of this tree type change, after board refresh has settled". Each has its own copy of the "wait until synchronous claims settle" heuristic, and they disagree on how long to wait and on how to compare roots (plain string vs `BoardRoot.equals`).
- **Refactor:** One `AcceptedTreeProviderTracker` in `content/tree-providers/` (built on TREE-3's `acceptedBoardTreeProvider`). It exposes `current`, `require()` and an `onOwnerChanged` event with one settle rule and `BoardRoot` comparison. `ProxyTreeProvider` owns one and passes it to `BoardTreeWatches`. `ExplorerProviderRecovery` subscribes to the same settle rule instead of its double microtask.
- **Risk / contracts:** Restart and recovery behaviour after a board refresh or trust change is user-visible (EPIC-220 restore-after-window-ready). Verify a board reload, a trust revoke and a service restart by hand.

### TREE-10: `provider-dispatch.ts` grew; status subscriptions were not extracted like watches
- **Priority:** P2
- **Effort:** S
- **Where:** `module-service-host/provider-dispatch.ts` (412 → 499 lines). Status subscribe/unsubscribe inline at `:281-372`. `statusUnsubscribe` (`:286-297`) is the same code as `unsubscribeProviderWatch` (`provider-watch-subscriptions.ts:11-22`). The operation `if` chain at `:180-394`. Type-name check written twice: `provider-dispatch.ts:98` and `tree-provider-dispatch.ts:34-36`.
- **Problem:** The watch half moved to `provider-watch-subscriptions.ts`, but the status half (throttling, `settingUp`, flush timer) stayed inline. The file keeps growing with each operation. Guardrail 3 says god files only shrink.
- **Refactor:** Move status subscriptions to `provider-status-subscriptions.ts`, sharing the unsubscribe function with watches. Turn the operation chain into a handler table keyed by `ProviderOperation` (`PROVIDER_OPERATION_POLICY` already lists them), with tree operations delegated to `treeProviders.execute`. Share one `isNamespacedProviderType`.
- **Risk / contracts:** Status throttling (250 ms) and the `null` clear event are board-visible pipe behaviour; keep them.

### TREE-11: Conflict handling has four spellings and two user models
- **Priority:** P2
- **Effort:** S
- **Where:** `components/tree-provider/tree-drop-actions.ts:423-436` (`moveFilesInto`), `:474-482` (`importFilesInto`), `:525-538` (`dropOsFilesInto`): three copies of "list target, find clashing names, confirm overwrite". `TreeTransfer.ts:289-310` plus `api/dialogs/TreeTransferConflictDialog.ts`: per-item overwrite / keep both / skip.
- **Problem:** Local operations ask one batch "overwrite N items?" question. Board and cross-tree operations ask per item and offer "keep both". `content-pipeline.md:246-248` keeps local fast paths on purpose, which is fine. But the three batch prompts are copies and already differ (two compare with `hrefCompareKey`, one compares raw names, see Bugs).
- **Refactor:** One `confirmOverwriteClashes(provider, targetPath, names, { titleKey, messageKey })` in `tree-drop-actions.ts`, using `hrefCompareKey`. Do not merge the two user models unless product asks for it.
- **Risk / contracts:** Dialog texts and button names are UI-test and agent-visible (`DialogButton.overwrite`); keep them.

### TREE-12: Small duplicates and an import-direction edge
- **Priority:** P3
- **Effort:** S
- **Where:**
  - `editors/explorer/ExplorerEditorModel.ts:40-49` (`stableValue`) and `:115-121` (`providerIdentity`) copy `content/tree-providers/tree-provider-identity.ts:3-16` (`stableJson`).
  - `components/tree-provider/provider-tree-folder-watches.ts:105-107` re-declares `isFolderWatchable`, exported at `tree-provider-capabilities.ts:58-60`.
  - `api/boards/board-tree-page.ts:6-8` adds three `api → editors` imports (`page-explorer`, `ExplorerEditor`, `explorer-tree-refresh`) and casts `page.findExplorer() as ExplorerEditor` at `:18` and `:40`. That edge is a recorded, unenforced target (`doc/architecture/overview.md:368`).
  - `main/module-service-supervisor.ts:319-340`: the `isLoadingMainFrame` wait hand-rolls listener cleanup next to `waitForBoardSettingsReady` (`:41-59`), which uses `onWebContentsGone`.
- **Problem:** Each is small, but each is a second owner of an existing rule.
- **Refactor:** Use `stableJson` for the Explorer identity. Import `isFolderWatchable`. Move `board-tree-page.ts` to `editors/explorer/board-tree-pages.ts`, typed through an Explorer accessor on `PageModel` instead of a cast. `board-host-rpc` still imports it, but the logic sits with its owner. Fold the load wait into the `onWebContentsGone` helper.
- **Risk / contracts:** The Explorer identity string is compared, not persisted. Check that before changing its format.

## Bugs found in passing

1. **Board folder pages never live-refresh.** `CategoryViewModel.subscribeWatch` (`components/tree-provider/CategoryViewModel.ts:237-251`) only subscribes through `isWatchable` (`provider.watch`). `ProxyTreeProvider` implements only `watchFolder` (`ProxyTreeProvider.ts:226-228`). A board tree's folder page (opened through `getNavigationUrl` → `encodeCategoryLink`) does not update when the board reports a change; the Explorer tree beside it does. This may be deliberate scope for EPIC-220, but no doc says so.
2. **`importFilesInto` compares names case-sensitively** (`tree-drop-actions.ts:474-475`, `existing.has(i.name)`). The two sibling prompts use `hrefCompareKey`. On Windows, a byte-only drop (for example a Mneme document) of `readme.md` onto a folder with `README.md` reaches `FileTreeProvider.importFiles` (`FileTreeProvider.ts:300-311`) and overwrites without asking. Pre-existing (baseline line 203), still present.
3. **`TreeProviderViewModel.dropOsFilesInto` is dead** (`:736-747`). The view calls the action directly (`TreeProviderView.ts:586`) and skips the model's `buildTree()`. For local trees the file watch hides this; the method should be removed or used (see TREE-6).
4. **Renderer and host disagree on long status text.** The host truncates `text` to 120 and `detail` to 512 (`provider-dispatch.ts:471-477`). The renderer rejects longer values (`ProxyProvider.ts:46-52`). The host copy-out runs first, so today this only matters for a non-host sender. Noted as a drift risk, not a live bug.

## What is already good

- The previous round's split held: `ProviderTreeStore`, `ProviderTreeExpansion`, `ProviderTreeLoading`, `ProviderTreeWatchController` and `ProviderItemController` are in use, and `TreeProviderViewModel` shrank slightly instead of growing.
- `TreeTransferCapability` is an explicit, strict contract (paths, kinds, containment that may answer "unknown", deletion mode). `TreeTransfer` refuses rather than guesses when containment is unknown.
- `getTraitDropAction` is a pure resolver returning a typed action union. Only its execution is duplicated.
- The host side was split into single-job modules (`tree-provider-dispatch`, `provider-write-sessions`, `provider-watch-subscriptions`, `owner-release`), and `relay-ends.ts` keeps reserved close codes out of board hands in one place.
- `boardTreeSourceIdentity` / `boardTreeBackingStoreIdentity` are shared by the provider and `board-tree-page.ts`, and `acceptedBoardTreeProviderForRoot` lives in the registry. TREE-3 only asks the remaining callers to use it.
- `module-service-host/main-requests.ts` uses the shared `PendingRequests`; no new correlator was added in this area.
