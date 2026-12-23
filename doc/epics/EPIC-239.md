# EPIC-239: Tree item capabilities

## Status

**Status:** Completed (2026-12-10)
**Created:** 2026-12-10

## Overview

Roadmap item **2.2** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.3, "named
rules, not inline re-spellings"). The tree UI decides almost every action (copy, cut, paste, delete, download,
OS-drag, reveal) by combining `isLocalFileProvider` (`type === "file"`), `transfer?.sourceKind === "board"`,
`writable` and `deleteItem` again at about 40 call sites. Href identity and path joining are written six ways. The
board acceptance and owned-href rules are re-implemented inside `ProxyTreeProvider` instead of living in the
registries (guardrail 2). The drop executor exists twice (one copy in a view), board owner-change tracking three times
with three timing rules, and the "overwrite N items?" prompt three times.

This epic gives each of these rules one owner (guardrail 8, "a rule used twice gets a name"). It is a refactor: menu
contents and their order, keyboard shortcuts, dialog texts and buttons, drop behaviour, and the board-facing
`persephone.treeProviders.register` contract and its error codes do not change. It also fixes **BUG-18** (decision
D4): a board tree's folder page updates live.

Findings: TREE-1, TREE-2, TREE-3, TREE-5, TREE-6, TREE-9, TREE-11, TREE-12 and BUG-18 (area report
[02](../reviews/archive/refactoring-2026-12/02-tree-providers.md)). TREE-4, TREE-7 and TREE-10 were done by EPIC-236; TREE-8
(the `TreeTransfer` split) belongs to roadmap epic 5.2 and is out of scope.

## Goals

- Board tree rules live in the registries and `src/shared/board/`: one `acceptedBoardTreeProvider(type)`, one
  owned-href check, one credential-free href rule, one entry-name rule and one board path join, used by both the
  renderer and the module-service host (TREE-3).
- One `AcceptedTreeProviderTracker` answers "did the accepted owner of this tree type change" with one settle rule and
  `BoardRoot` comparison, for `ProxyTreeProvider`, `BoardTreeWatches` and `ExplorerProviderRecovery` (TREE-9).
- A board tree's folder page updates when the board reports a change, without the Explorer tree subscribing twice
  (BUG-18).
- Declared tree item capabilities, computed once from the provider's capability flags (the UIK-3 direction): one
  policy object answers copy / cut / paste / delete / download / OS-drag / reveal / multi-select, and path semantics
  come from the capability, not from the provider type (TREE-1).
- One href identity rule and one path-join rule (TREE-2).
- One live-source module for the copy / paste / download freshness checks (TREE-5) and one overwrite-clash prompt
  (TREE-11).
- One drop-execution path on `ProviderItemController`, not one in a view (TREE-6).
- The TREE-12 duplicates removed and the `api → editors` edge of `board-tree-page.ts` moved to its owner.

## Design (shared by all tasks)

**Owners.**

- `src/renderer/content/registry.ts`: `acceptedBoardTreeProvider(type)` (US-2346). `scheme-registry.ts`:
  `isOwnedBoardHref(...)` beside `isAcceptedBoardSchemeForRoot`, using the private `normalizeScheme` (US-2346).
- `src/shared/board/board-tree-path.ts`: `isCredentialFreeHref`, `isValidTreeEntryName`, `joinBoardTreePath`, imported
  by the host (`tree-provider-dispatch.ts`) and the renderer (US-2346).
- `src/renderer/content/tree-providers/accepted-tree-provider-tracker.ts`: the owner-change tracker (US-2346).
- `src/renderer/content/tree-providers/tree-provider-capabilities.ts`: the tree action policy and the path semantics
  member of the capability (US-2348).
- `src/renderer/components/tree-provider/href-utils.ts`: both identity forms (US-2349).
- `src/renderer/components/tree-provider/tree-live-source.ts`: live-selection checks (US-2350).
- `ProviderItemController`: `canDrop` / `drop`; `drop-dispatch.ts`: one executor (US-2351).

**Unchanged contracts.** Menu items, their order and visibility per provider (agent-visible through ai-vision and the
context-menu tests); keyboard shortcuts; dialog texts and buttons (`DialogButton.overwrite`, the transfer conflict
dialog); each drop `action.kind` → user action mapping; persisted Explorer state (`selectedHref`, expanded paths:
stored as written, compared through the key); the board-facing tree provider contract, its shapes and its error codes
(`provider-invalid-result`).

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2346](../tasks/US-2346-board-tree-owner-rules/README.md) | Board tree acceptance, owned-href, name and path rules in the registries; one owner-change tracker | TREE-3, TREE-9 | Done |
| [US-2347](../tasks/US-2347-board-folder-page-watch/README.md) | Board folder pages update live | BUG-18 | Done |
| [US-2348](../tasks/US-2348-tree-action-policy/README.md) | Declared tree item capabilities and path semantics | TREE-1 | Done |
| [US-2349](../tasks/US-2349-tree-href-identity/README.md) | One href identity and one path-join rule | TREE-2 | Done |
| [US-2350](../tasks/US-2350-tree-live-source-and-clashes/README.md) | One live-source module and one overwrite-clash prompt | TREE-5, TREE-11 | Done |
| [US-2351](../tasks/US-2351-one-drop-executor/README.md) | One drop-execution path | TREE-6 | Done |
| [US-2352](../tasks/US-2352-tree-small-duplicates/README.md) | Small tree duplicates and the board-tree-page edge | TREE-12 | Done |

Order: US-2346 → US-2347; US-2348 → US-2349 → US-2350 → US-2351; US-2352 independent.

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- Decisions taken by the owner in the user's place (conservative option each time):
  - Owner-change settling: one module-level settle listener in `accepted-tree-provider-tracker.ts` (trackers settle
    first, then listeners, in one microtask) instead of a tracker per tree type inside `ExplorerProviderRecovery`.
  - `isValidTreeEntryName` rejects `\`, `/` and NUL on every host, as the old copies did (the first draft let `\`
    through; fixed in review).
  - The dead catalog key `dialogs.treeTransferArchiveUnsupported` was removed from the English catalog and all 17
    packs; no new catalog text in this epic.
  - `hrefKey` is now separator-insensitive on Windows for non-board hrefs (it already was case-insensitive); board
    hrefs stay compared as written. Archive and Mneme hrefs are still case-folded on Windows by this key, as before.
  - US-2350: the paste "cut unavailable" check now runs before the item re-list (planned in the task), so a missing
    item on a read-only source reports "cut unavailable" instead of "no longer available".
- Found during live checks and recorded as Planned, both not caused by this epic:
  - US-2353: a board tree page opened by `persephone.openTree` shows the tab title "Empty".
  - US-2354: copying out of a board tree fails when the provider's `stat()` omits `linkKind` (the Demo board does).
- Fixed during live checks: the bundled Demo board's `demo/mem` tree listed `pulse.txt` with the same href as
  `demo.txt`, so every second listing was rejected as `provider-invalid-result` and the BUG-18 demo could not show.
  `pulse.txt` now has its own href `mem://pulse` (`assets/demo-board/scripts/service.mjs`).
- Verification (2026-12-10, cold `npm start`): typecheck and lint after every task; live checks on the Demo board's
  `demo/mem` tree (the folder page and the Explorer tree both add and drop `pulse.txt` every 5 s with no input and keep
  updating after navigating the page to a file; board item context menu; board Copy → local Paste prompt), local tree
  Copy/Paste and the "Overwrite?" clash prompt (Cancel kept the file). Drag-and-drop cannot be driven by automation
  (HTML5 drag) and is covered by the UI tests. UI tests: `sidebar`, `boards/trees`, `editors/folder`, `editors/links`,
  `shell/menus`, `tools/clipboard`: 72 passed, 0 failed, 1 skipped (Linux-only).
- `/review` (2026-12-10): no architecture concerns in the staged source; no code changed by the review. Checked: owner
  rules live in the registries and `src/shared/board/`; tracker disposal (`ProxyTreeProvider.lifetime`,
  `BoardTreeWatches`, `ExplorerProviderRecovery`); no new `!` assertions; no `isLocalFileProvider` or
  `getTraitDropAction` readers left; `dialogs.treeTransferArchiveUnsupported` has no reader (Archive provider declares
  no `transfer`, so the removed guard was dead); `hrefKey`/`normalizeHref` stay consistent (`hrefCompareKey` maps `\` to
  `/`); `npm run typecheck` and `npm run lint` pass. Left for `/document`: stale references to the moved
  `api/boards/board-tree-page.ts` and the removed `isLocalFileProvider` in `architecture/key-files.md` (lines 223, 706),
  `architecture/secondary-views.md` (690) and `architecture/trait-system.md` (467). Informational: `pageExplorer()` uses
  `instanceof ExplorerEditor`, so a duplicated module instance (dev HMR) would return undefined where the old cast did not.
