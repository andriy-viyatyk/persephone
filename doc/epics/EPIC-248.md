# EPIC-248: Tree transfer phases

## Status

**Status:** Completed (2026-12-11)
**Created:** 2026-12-11

## Overview

Roadmap item **5.2** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§4, Phase 5).
`TreeTransfer.transfer()` (`src/renderer/content/tree-providers/TreeTransfer.ts`, 482 lines) runs three phases in
one 160-line method: plan, copy and delete-moved-sources. Every phase reads and writes `plan.result.status` and
`plan.complete`, and the "cancelled after copy, source retained" rule is written twice. `copyNode` takes nine
positional parameters plus a mutable `state` bag, and `copyFile` mixes four jobs (range streaming, the buffered
fallback, progress, session cleanup). Its caller `runTreeTransfer` in
`src/renderer/components/tree-provider/tree-drop-actions.ts` takes nine parameters, three of them positional flags.

Finding: TREE-8 (area report [02](../reviews/archive/refactoring-2026-12/02-tree-providers.md)). The epic also closes
US-2354: copying out of a board tree fails when the provider's `stat()` omits `linkKind`, which the guides never
ask for.

## Goals

- `TreeTransfer` stays the owner of cross-tree copy and move (documented in `doc/architecture/content-pipeline.md`).
  Inside it, a per-call `TransferRun` holds source, target, capabilities, options, totals and counters; the phases
  are separate methods (`planItems()`, `copyPlanned()`, `deleteMovedSources()`, `finalizeCancelled()`), and the
  cancel rule is written once.
- The byte copy moves to its own module, `copyPipeContent(sourcePipe, targetPipe, { signal, onBytes })`, in the
  same folder. It owns the size check, chunking, the buffered fallback and the session commit/abort; progress
  reporting stays with the run. (TREE-8 proposed a `size` option; the helper stats the source itself, because the
  "source changed" check needs the same rule at the end.)
- `runTreeTransfer` takes an options object instead of positional flags.
- Board trees whose `stat()` omits `linkKind` can be a transfer source (US-2354).
- No behaviour change: per-item statuses (`copied`, `moved`, `skipped`, `failed`, `cancelled`,
  `copied-not-deleted`), the order of checks ("delete sources only after a complete copy"), the error texts, the
  conflict prompt and the progress numbers stay as they are. God files only shrink: `TreeTransfer.ts` ends smaller.

## Design

**US-2354 (board stat without `linkKind`).** The rule "the link kind of a tree stat is its `linkKind`, or
`directory` / `file` from `isDirectory` when the provider gives none" gets one name, `treeStatLinkKind(stat)`, next
to `PROVIDER_TREE_LINK_KINDS` in `src/ipc/module-service-channels.ts` (guardrail 8). The host normalizer
`copyTreeStat` (`src/module-service-host/tree-provider-dispatch.ts`) uses it in the `deleteMode` check (today a stat
with `deleteMode` and no `linkKind` is rejected as an invalid result because `String(undefined)` does not start with
`"directory"`), and fills `linkKind` on existing entries so the wire always carries it. The renderer's
`ProxyTreeProvider.statTransferPath` uses the same rule instead of throwing "Board tree link metadata is missing".
A `linkKind` that contradicts `isDirectory` is still rejected. The fix belongs to the board tree's transfer
capability and the host normalizer, not to `TreeTransfer`; it rides in this epic because the brief asked for it and
the files sit next to the transfer.

**US-2397 (transfer phases).** See the task document. The plan names the owner of each new piece: `TransferRun`
(private to `TreeTransfer.ts` or a sibling file), `copyPipeContent` in
`src/renderer/content/tree-providers/copy-pipe-content.ts`. No new protocol code (guardrail 1), no new provider
capability, no `window.persephone` change.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| US-2354 | Board tree stat without `linkKind` can be a transfer source | Done |
| [US-2397](../tasks/US-2397-tree-transfer-phases/README.md) | Split `TreeTransfer` into phases and `copyPipeContent` | Done |

## Notes

### 2026-12-11
- Epic created. Planning and implementation by Sonnet subagents (D6); Claude reviews and verifies.
- US-2397 plan review decisions: `copyPipeContent` has no `size` option (it stats the source itself, because the
  final "source changed" check needs the same rule); three new files (`TransferRun.ts`, `copy-pipe-content.ts`,
  `tree-transfer-model.ts`, the last one so the public types keep their path without an import cycle).
- Deliberate behaviour change (Claude's decision; the old code looked accidental): when one item's copy throws, the
  run keeps the counters and the apply-to-all choice, and the nested failures collected before the throw are listed
  before the thrown message. Before, they were dropped, so the copied count could be low after a cancel and an
  apply-to-all choice could be asked again. Statuses are unchanged.
- Live checks (dev Persephone): Demo board `demo/mem` (no `linkKind`) → local folder copied (US-2354; failed before
  with "Board tree link metadata is missing"); the conflict prompt's Cancel ends with "Cancelled" and no change;
  local same-tree and cross-page copies (5 MiB file intact; they use the local fast paths, not `TreeTransfer`).
  Archive → local is not reachable by automation (archive trees have no transfer capability or Copy item; drag is
  HTML5 drag-and-drop, which the window automation cannot perform). Local → board, multi-chunk files both ways,
  overwrite / skip / keep both, apply-to-all and cancel mid-transfer are covered by `boards/trees/transfer.test.mjs`.
- UI tests `sidebar`, `boards/trees`, `editors/folder`: 58 passed, 1 skipped (Linux-only). `build-prod` passes.
- Follow-up recorded: US-2398 (the content-provider guide omits the optional tree stat fields of bridge 1.66.0).
