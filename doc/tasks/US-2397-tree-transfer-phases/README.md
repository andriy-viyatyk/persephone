# US-2397: Split `TreeTransfer` into phases and `copyPipeContent`

**Epic:** [EPIC-248](../../epics/EPIC-248.md) (Tree transfer phases). Finding TREE-8 in
[02-tree-providers.md](../../reviews/refactoring-2026-12/02-tree-providers.md).
**Status:** Done (2026-12-11)

## Goal

Make the cross-tree copy/move engine changeable without re-reading 480 lines: a per-call `TransferRun` owns the state
and the four phases are separate methods, and the byte copy is a standalone `copyPipeContent` helper. Behaviour,
statuses, texts and progress numbers stay exactly as they are.

## Background

All of this was verified against the code (search by symbol; line numbers drift).

### Current shape of `src/renderer/content/tree-providers/TreeTransfer.ts` (482 lines)

- Exported types: `TreeConflictAction`, `TreeTransferConflict`, `TreeTransferConflictChoice`, `TreeTransferProgress`,
  `TreeTransferItemResult`, `TreeTransferResult`, `TreeTransferOptions`, `TreeTransferSource`, `TreeTransferTarget`.
  Importers (must keep working with the same path): `src/renderer/components/tree-provider/tree-drop-actions.ts`
  (`TreeTransfer`, `TreeConflictAction`, `TreeTransferResult`), `src/renderer/api/dialogs/TreeTransferConflictDialog.ts`
  (`TreeConflictAction`, `TreeTransferConflict`, `TreeTransferConflictChoice`),
  `src/renderer/scripting/ai-vision/dialogs/tree-transfer-conflict.ts` (`TreeConflictAction`).
- `TreeTransfer.transfer()` is one ~160-line method with three phases over a `planned: PlannedItem[]` list (each holds
  the shared `result` object plus `complete`, `entry`, `tree`):
  1. **Plan**: per selected item: aborted → `cancelled`; `pathForLink` failure → `failed`; redundant selection (same
     path, or inside an earlier item) → `skipped` + `treeTransferRedundantSelection`; earlier items that sit inside this
     one become `skipped` and leave `selectedPaths`; then `stat` (missing → error), containment refusal (directory into
     its own subtree on the same backing store), `walk`, deletion-unsupported pre-check (move only, and only when the
     tree has no skipped node), `complete = !hasSkipped(tree)`, and a skipped root directory symlink → `skipped` +
     `treeTransferDirectoryLinkSkipped`. A thrown error gives `failed` (or `cancelled` when the signal is aborted) plus
     the message and `complete = false`.
  2. **Copy**: `trustworthyTotals`, then per plan (skipping items without entry/tree, `skipped`, or with failures so
     far): aborted → `cancelled` + `treeTransferCancelled`; else `copyNode`; `skipped` result → `skipped`; otherwise
     `destinationPath`, `complete`, status `copied` / `failed`; a thrown error → `cancelled` (aborted) or `failed`.
  3. **Delete moved sources** (`move && !aborted`): only plans with `complete && status === "copied"`; no deletion mode →
     `copied-not-deleted` + `treeTransferDeletionUnsupported`; `deleteTree` ok → `moved`; failure →
     `copied-not-deleted` (+ partial-delete text when some paths were already deleted). Stops at the first abort.
  4. **Cancel finalize**: the block "every status `copied` becomes `cancelled` with
     `treeTransferSourceRetainedCancelled`" is written **twice** (inside the `move` branch after the delete loop, and in
     the `else if (aborted)` branch).
- `copyNode(node, sourceProvider, sourceCapability, targetProvider, targetCapability, targetFolder, options, state, totals)`:
  nine positional parameters, mutable `state: { filesDone, bytesDone, applyToAll, failures }`. `copyFile` takes seven.
  Both state shapes are declared inline twice.
- `copyFile` mixes four jobs: opening/disposing two pipes, validating (transformers, write support, size), streaming
  (range chunking or buffered fallback), and session commit/abort with the combined cleanup errors. Five lines are
  misindented (the `treeTransferTransformedPipeUnsupported` throw, the `treeTransferBufferedLimit` throw inside `write`,
  the `treeTransferRangeTooLarge` throw, the `rangeBytes !== length` check and the `finalStat` check).

### Callers and neighbours

- `runTreeTransfer` in `src/renderer/components/tree-provider/tree-drop-actions.ts` is private (not exported) and has
  nine parameters, three of them positional flags: `(sourceProvider, targetProvider, items, target, mode, sharedChoice?,
  showSummary = true, skipConfirmation = false, externalController?)`. Callers: `transferTreeItemsWithResults` (passes
  only the first five) and `transferTreeFiles` (passes `sharedChoice, false, true, operationController`).
- `pipeFromLink(href)` (`src/renderer/content/rebuild-pipe.ts`) returns an `IContentPipe`; the pipe exposes
  `transformers`, `provider` (`stat?`, `createReadStream?`, `beginWrite?`, `writeBinary?`), `stat()`, `readBinary()`,
  `writeBinary()` and `dispose()` (`src/renderer/api/types/io.pipe.d.ts`, `io.provider.d.ts`). `IProviderWrite` is
  `{ write, commit, abort }`; `abort` is idempotent.
- Constants: `MAX_BOARD_PIPE_CHUNK_BYTES` (1 MiB) and `MAX_BUFFERED_PIPE_BYTES` (256 MiB) in
  `src/shared/board-pipe-constants.ts`.
- Tests: the only integration test that touches transfer is `integration-test/tests/boards/trees/transfer.test.mjs`.
  It asserts: local to board copy (bytes intact), board to local, board a to board b, same-board subfolder copy (source
  stays), cut = copy then delete the source only after the copy (`Readme.md` gone from source, present in
  destination), a failed item (`read-fails.bin`) in a cut keeps its source and leaves no destination file, empty and
  5 MiB+37-byte multi-chunk files arrive with the same sha256 (board to local, local to board, board source `large.bin`,
  `empty.bin`), conflict `overwrite` / `skip` / `keep-both` (`Readme (1).md`) with the source retained, apply-to-all
  overwrite carried through nested file conflicts (`payload/first.txt`, `second.txt`), cancelling a slow multi-chunk
  move leaves no partial file and keeps the source, and read-only trees offer no write actions. No test names
  `copied-not-deleted` or `treeTransfer` messages directly; the statuses are observable only through the outcomes
  above.
- `doc/architecture/content-pipeline.md` (the "Cross-tree file copy and move" paragraph) and
  `doc/architecture/key-files.md` (one row) describe `TreeTransfer`.

### Owners (guardrail 4)

| New rule / piece | Owner | Reuses |
|---|---|---|
| Per-call transfer state and the four phases | `TransferRun` in `TransferRun.ts` (new, same folder) | `TreeTransferCapability` (`tree-provider-capabilities.ts`), existing `walk` / `hasSkipped` / `hasSafeDeletion` / `trustworthyTotals` / `keepBothPath` / `deleteTree` logic moved unchanged |
| Copy one pipe's bytes into another | `copyPipeContent` in `copy-pipe-content.ts` (new) | `MAX_BOARD_PIPE_CHUNK_BYTES`, `MAX_BUFFERED_PIPE_BYTES`, `IProviderWrite`, `errMessage` |
| "Cancelled after copy, source retained" | one `TransferRun.finalizeCancelled()` | - |
| Public API and entry point | `TreeTransfer` (unchanged) | - |

No new protocol code (guardrail 1: no correlator, no ack window, no error envelope), no `window.persephone` change, no
new i18n key (every `dialogs.treeTransfer*` key stays).

## Design decisions

### D1. Where `TransferRun` lives: sibling file `TransferRun.ts`

If `TransferRun` stayed in `TreeTransfer.ts`, that file would end near 400 lines (the 115-line `copyFile` leaves, but the
phases are only re-spelled, not removed). Guardrail 3 says god files only shrink and a feature needing a home gets a
collaborator with one job. So:

- `tree-transfer-model.ts` (new, ~60 lines): the nine exported types, `PlannedNode`, `PlannedItem`, and the pure helpers
  used by both the run and the byte copy (`checkSignal`, `isDirectory`, `sameKind`). This avoids a `TreeTransfer.ts`
  <-> `TransferRun.ts` import cycle (guardrail 5: no cycle dodging; type-only back-import is avoided by structure).
- `TreeTransfer.ts` keeps `export type { ... } from "./tree-transfer-model"` for all nine public types and
  `export class TreeTransfer` with `transfer()` as a ~25-line orchestration, so every importer's path is unchanged.
  Expected size: under 60 lines.
- `TransferRun.ts` (~330 lines): the class with state, phases, `walk` / totals / `copyNode` / `copyFile` glue / `keepBothPath`
  / `deleteTree`. It is smaller than the old file and each method has one job.
- `copy-pipe-content.ts` (~110 lines).

### D2. `copyPipeContent` signature, ownership and progress

```ts
export interface CopyPipeContentOptions {
    signal?: AbortSignal;
    /** Called with the byte count of each chunk written to a write session, and once with the full length after the buffered write. */
    onBytes?: (bytes: number) => void;
}
export async function copyPipeContent(
    sourcePipe: IContentPipe, targetPipe: IContentPipe, options: CopyPipeContentOptions = {},
): Promise<void>
```

- **`size` is not a parameter (differs from the epic text).** The helper owns the size: it must `stat` the source for the
  validation, and it must `stat` again at the end for the "source changed" check, comparing with the first value. A
  caller-supplied size would still need a second stat and would split one rule across two places. The order of checks
  (transformers, write support, `provider.stat` present, stat result valid, buffered-limit pre-check, `checkSignal`)
  stays exactly as today. The epic's `size` option is dropped; say so in the final report.
- **Pipe ownership: the caller.** `TransferRun.copyFile` resolves both hrefs, opens both pipes with `pipeFromLink`, and
  disposes both in a `finally`. The helper never opens or disposes pipes (it is then testable by hand and reusable with
  pipes from any source). Order is preserved: the write session is aborted inside the helper's `finally`, then the
  caller disposes both pipes. If the second `pipeFromLink` throws, the first pipe is disposed, as today.
- **Progress:** the helper never builds a progress object. `onBytes(chunk.byteLength)` is called exactly where
  `state.bytesDone += ...; onProgress(...)` is called today: per chunk **only when a session exists** (after
  `session.write`), and once with `bufferedLength` after `targetPipe.writeBinary` in the buffered path (before the
  trailing `checkSignal`). `TransferRun` supplies `onBytes = (n) => { this.bytesDone += n; this.reportProgress(name); }`
  and, after `copyPipeContent` resolves, `this.filesDone++; this.reportProgress(name);` (today `filesDone++` and the
  final progress call happen right after `committed = true`, inside the same `try`; the only code between is none, so
  moving them after the helper returns is equivalent).
- **Errors:** the combined texts (`treeTransferWriteCleanupAlsoFailed`, `treeTransferWriteCleanupFailed`) and the
  `{ cause }` chain move with the helper unchanged.

### D3. `runTreeTransfer` options object

```ts
interface TreeTransferRunOptions {
    /** Apply-to-all conflict choice shared by several runs of one drop. */
    sharedChoice?: { action?: TreeConflictAction };
    /** Show the per-item summary dialog when the run ends. Default true. */
    showSummary?: boolean;
    /** The caller already asked the user to confirm. Default false. */
    skipConfirmation?: boolean;
    /** Aborted when the user cancels the confirmation or the progress dialog; lets a multi-batch drop stop. */
    controller?: AbortController;
}
async function runTreeTransfer(sourceProvider, targetProvider, items, target, mode, options: TreeTransferRunOptions = {})
```

Inside: `const { sharedChoice, showSummary = true, skipConfirmation = false, controller } = options;` and `externalController`
becomes `controller`. The body is otherwise untouched.

### D4. `TransferRun` state and the phase methods

```ts
export class TransferRun {
    private readonly planned: PlannedItem[] = [];
    private selectedPaths: Array<{ path: string; item: ILink; index: number }> = [];
    private totals: { filesTotal?: number; bytesTotal?: number } = {};
    private filesDone = 0;
    private bytesDone = 0;
    private sharedConflictAction: TreeConflictAction | undefined;

    constructor(
        private readonly source: TreeTransferSource,
        private readonly target: TreeTransferTarget,
        private readonly sourceCapability: TreeTransferCapability,
        private readonly targetCapability: TreeTransferCapability,
        private readonly options: TreeTransferOptions,
    ) {}

    async execute(): Promise<TreeTransferResult> {
        await this.planItems();
        this.totals = this.trustworthyTotals();
        await this.copyPlanned();
        await this.deleteMovedSources();
        this.finalizeCancelled();
        const items = this.planned.map((plan) => plan.result);
        return { items, copied: this.filesDone, errors: items.flatMap(/* same as today */) };
    }
}
```

`results` (a separate array pushed in lock step with `planned` in the old code) is dropped: every `results.push(x)` was
paired with `planned.push({ result: x, ... })`, so `planned.map(p => p.result)` is the same list in the same order.

**Status-transition equivalence (old to new).** Each row is a transition in the old `transfer()` and where it lives now.
The text of each condition is copied unchanged; only the container changes.

| # | Old (inside `transfer`) | New |
|---|---|---|
| P1 | per item, `signal.aborted` → `cancelled` + `treeTransferCancelled`, `complete=false` | `planItems()`, same first check in the loop body |
| P2 | `pathForLink` throws → `failed` + message | `planItems()` |
| P3 | redundant/contained detection throws (containment unknown) → `failed` + message | `planItems()`, same try/catch around the two `compareInside` calls |
| P4 | `redundant` found → `skipped` + `treeTransferRedundantSelection`, item not added to `selectedPaths` | `planItems()` |
| P5 | contained earlier items: status `skipped`, push redundant text, `complete=false`, removed from `selectedPaths` | `planItems()` (identical loop) |
| P6 | stat missing → throw; containment refusal (directory + same `backingStoreKey` + `compareInside(path, target.folderPath)`); `walk`; move without safe deletion (and no skipped node) → deletion-unsupported; `complete = !hasSkipped`; root symlink → `skipped` + `treeTransferDirectoryLinkSkipped`; catch: aborted → `cancelled`, push message, `complete=false` | `planItems()` calls a private `planItem(plan, item, path)` that holds exactly this try/catch; check order unchanged |
| C1 | skip plans with no entry/tree, `skipped`, or non-empty `failures` (this includes planning failures and `cancelled` from plan) | `copyPlanned()`, same `continue` condition |
| C2 | aborted → `cancelled` + `treeTransferCancelled` | `copyPlanned()` |
| C3 | `copyNode` ok: `skipped` result → `complete=false`, status `skipped`; else set `destinationPath`, `complete = complete && copied.complete`, status `copied` / `failed` | `copyPlanned()`; the nested failures collected by `copyNode` are pushed to the item first (as before) |
| C4 | `copyNode` throws → `complete=false`, status `cancelled` if aborted else `failed`, push message | `copyPlanned()`; **deliberate change:** the nested failures collected before the throw are pushed first, then the message (old code dropped them); counters and the apply-to-all choice are kept. Statuses unchanged |
| D1 | `move && !aborted`; per plan: break on abort; skip unless `entry && tree && complete && status === "copied"`; no `deletionMode` → `copied-not-deleted` + `treeTransferDeletionUnsupported`; `deleteTree` ok → `moved`; failure → `copied-not-deleted` + message (partial-delete text wrapping kept) | `deleteMovedSources()`: `if (!this.options.move || this.options.signal?.aborted) return;` then the same loop |
| F1 | after the delete loop (move branch) `if aborted`: every `copied` → `cancelled` + `treeTransferSourceRetainedCancelled` | `finalizeCancelled()`: `if (!this.options.signal?.aborted) return;` then that loop, once |
| F2 | `else if (aborted)` (not a move): the same loop | the same `finalizeCancelled()` call |

Equivalence of F1/F2 into one call: old code ran the cancel loop when (move && aborted at start), (move && aborted
during the delete loop) or (not move && aborted); the new `deleteMovedSources()` is a no-op in the first and third
case and the loop in the second, and `finalizeCancelled()` runs the cancel loop whenever the signal is aborted at that
point. The set of runs is identical. "Delete sources only after a complete copy" is unchanged: the delete loop still
requires `plan.complete` and status `copied`, and a plan that failed, was skipped or cancelled never reaches it.

**Counter semantics: one deliberate change.** In the old code `copyNode` mutates a *copy* of the counters
(`state = { filesDone, bytesDone, applyToAll, failures: [] }`); the run copies them back and merges `state.failures`
into the result **only when `copyNode` returns**. When `copyNode` throws (an abort, a pre-copy error on the root node,
or a failing single file), the partial `filesDone` / `bytesDone`, an "apply to all" conflict choice and the nested
`failures` collected so far were **discarded**. That looked accidental. The new run keeps `filesDone`, `bytesDone` and
the apply-to-all choice on `TransferRun`, so they survive a thrown item (they count files actually written and the
user's real choice), and the nested failures are merged into the item before the thrown message:

```ts
// after (copyPlanned), per plan
const failures: string[] = [];
try {
    const copied = await this.copyNode(plan.tree, this.target.folderPath, failures);
    plan.result.failures.push(...failures);
    /* C3 */
} catch (error: unknown) {
    plan.result.failures.push(...failures);   // nested failures first, then the thrown message
    /* C4: complete=false, status cancelled/failed, push errMessage(error) */
}
```

`copyNode(node, destinationFolder, failures)` and `copyFile(entry, destinationPath)` take three and two parameters
because everything else is on `this`. Statuses do not change. See Concern 1.

Progress payload: the old call spread `{ ...state, ...totals, currentName }`, so the object also carried `applyToAll`
and `failures`. `TreeTransferProgress` declares only `filesDone`, `filesTotal?`, `bytesDone`, `bytesTotal?`, `currentName`,
and the one consumer (`runTreeTransfer.onProgress`) reads only those. The new `reportProgress(name)` builds exactly the
declared fields. Values and call sequence (see D2) are unchanged.

## Implementation plan

Work in this order so the tree compiles after each step.

- [x] **1. Create `src/renderer/content/tree-providers/tree-transfer-model.ts`.** Move out of `TreeTransfer.ts`, unchanged,
  with `export`: the nine public types, `PlannedNode`, `PlannedItem`, and the helpers `checkSignal(signal?)`,
  `isDirectory(kind)`, `sameKind(a, b)`. Imports: `ILink`, `ITreeProvider` types, `TransferEntry` / `TransferNodeKind`
  from `./tree-provider-capabilities`, `t` from `../../../shared/i18n/t`. `compareInside` stays with the run (it needs
  the capability).
- [x] **2. Create `src/renderer/content/tree-providers/copy-pipe-content.ts`** by moving the body of `copyFile` from the
  `try` block onward. Imports: `IContentPipe` (`../../api/types/io.pipe`), `IProviderWrite` (`../../api/types/io.provider`),
  both size constants, `errMessage`, `t`, `checkSignal` from `./tree-transfer-model`. Shape:

  ```ts
  export async function copyPipeContent(sourcePipe, targetPipe, options = {}): Promise<void> {
      const { signal, onBytes } = options;
      let session: IProviderWrite | undefined;
      let committed = false;
      let failure: unknown;
      let cleanupFailure: unknown;
      const bufferedChunks: Buffer[] = [];
      let bufferedLength = 0;
      try {
          if (sourcePipe.transformers.length || targetPipe.transformers.length) throw new Error(t("dialogs.treeTransferTransformedPipeUnsupported"));
          if (!targetPipe.provider.beginWrite && !targetPipe.provider.writeBinary) throw new Error(t("dialogs.treeTransferWriteUnsupported"));
          if (!sourcePipe.provider.stat) throw new Error(t("dialogs.treeTransferSourceSizeUnavailable"));
          const size = await readSourceSize(sourcePipe, signal);   // the stat + validation block, throws treeTransferSourceSizeUnavailable
          ...same as today...
          const write = async (chunk: Buffer): Promise<void> => {
              checkSignal(signal);
              if (session) { await session.write(chunk); onBytes?.(chunk.byteLength); }
              else {
                  bufferedLength += chunk.byteLength;
                  if (bufferedLength > MAX_BUFFERED_PIPE_BYTES) throw new Error(t("dialogs.treeTransferBufferedLimit", { limit: MAX_BUFFERED_PIPE_BYTES }));
                  bufferedChunks.push(chunk);
              }
          };
          // range loop and buffered fallback unchanged (indentation fixed)
          checkSignal(signal);
          if (session) await session.commit();
          else {
              await targetPipe.writeBinary(Buffer.concat(bufferedChunks, bufferedLength));
              onBytes?.(bufferedLength);
              checkSignal(signal);
          }
          committed = true;
      } catch (error: unknown) { failure = error; }
      finally { if (session && !committed) { try { await session.abort(); } catch (error: unknown) { cleanupFailure = error; } } }
      // combined error throws unchanged (no pipe dispose here: the caller owns the pipes)
  }
  ```

  Keep the check order and every message key as in the old code. `session.write` then `onBytes` order matches the old
  `if (session) { state.bytesDone += ...; onProgress }` that ran after the write. The `readSourceSize` helper is a
  small file-private function (the "stat must be a safe non-negative integer" rule; it is also what the final
  "source changed" comparison reuses via a plain `stat`). This step also fixes the five misindented lines.
- [x] **3. Create `src/renderer/content/tree-providers/TransferRun.ts`.** Move `walk`, `hasSkipped`, `hasSafeDeletion`,
  `trustworthyTotals` (reads `this.planned`), `copyNode`, `keepBothPath`, `deleteTree` and the plan loop into the class
  from D4. Per-method rules:
  - `planItems()` is the old plan loop; its per-item body after the redundancy bookkeeping moves to
    `private async planItem(plan: PlannedItem, item: ILink, path: string)` (the try/catch of row P6).
    The four early-out pairs (aborted, `pathForLink` failure, containment-unknown failure, redundant selection) each
    write `const result = {...}; results.push(result); planned.push({ result, complete: false })`; they become one
    private `addUnplanned(item, status, message)`. The fifth push (status `failed`, empty `failures`, filled in later by
    `planItem`) is the normal planned item and stays inline.
  - `copyPlanned()`, `deleteMovedSources()` (with `private async moveSource(plan)` for the per-plan body), and
    `finalizeCancelled()` as in the table above.
  - `copyFile(entry, destinationPath)`:

    ```ts
    // after
    private async copyFile(entry: TransferEntry, destinationPath: string): Promise<void> {
        const { signal } = this.options;
        checkSignal(signal);
        const sourceHref = this.source.provider.resolveLink(entry.path);
        const destinationHref = await this.targetCapability.resolveContentHref(destinationPath);
        const sourcePipe = await pipeFromLink(sourceHref);
        let targetPipe: IContentPipe;
        try { targetPipe = await pipeFromLink(destinationHref); }
        catch (error: unknown) { sourcePipe.dispose(); throw error; }
        try {
            await copyPipeContent(sourcePipe, targetPipe, {
                signal,
                onBytes: (bytes) => { this.bytesDone += bytes; this.reportProgress(entry.name); },
            });
            this.filesDone++;
            this.reportProgress(entry.name);
        } finally {
            sourcePipe.dispose();
            targetPipe.dispose();
        }
    }
    ```

    Note: if `copyPipeContent` throws, `filesDone++` is skipped (old: `filesDone++` was after `committed = true` inside the
    `try`, so a throw before it also skipped it). An `onProgress` callback that throws after commit is the one case that
    differs in theory (old: caught as `failure`, file already committed, still reported as failed; new: same throw
    propagates, same result). No change in outcome.
  - Collision rule inside `copyNode` (apply-to-all, keep-both, symlink and kind-mismatch refusals) moves verbatim,
    reading/writing `this.sharedConflictAction` instead of `state.applyToAll`.
  - `compareInside(capability, parent, child)` stays a file-private function here.
  - `reportProgress(name)`: `this.options.onProgress?.({ filesDone, bytesDone, ...this.totals, currentName: name })`.
- [x] **4. Slim `src/renderer/content/tree-providers/TreeTransfer.ts`:**

  ```ts
  // after
  export type { TreeConflictAction, TreeTransferConflict, TreeTransferConflictChoice, TreeTransferProgress,
      TreeTransferItemResult, TreeTransferResult, TreeTransferOptions, TreeTransferSource, TreeTransferTarget } from "./tree-transfer-model";

  export class TreeTransfer {
      /** Copy or move selected links between supported live tree providers. */
      async transfer(source: TreeTransferSource, target: TreeTransferTarget, options: TreeTransferOptions = {}): Promise<TreeTransferResult> {
          const sourceCapability = treeTransferCapability(source.provider);
          const targetCapability = treeTransferCapability(target.provider);
          if (!sourceCapability || !targetCapability) throw new Error(t("dialogs.treeTransferUnsupported"));
          if (!target.provider.writable) throw new Error(t("dialogs.treeTransferReadOnly"));
          const targetFolder = await targetCapability.stat(target.folderPath);
          if (!targetFolder.stat.exists || !isDirectory(targetFolder.kind) || targetFolder.kind === "directory-symlink") {
              throw new Error(t("dialogs.treeTransferInvalidDestination"));
          }
          return new TransferRun(source, target, sourceCapability, targetCapability, options).execute();
      }
  }
  ```

  The head checks stay in `TreeTransfer` (they run before any item is planned and throw instead of producing item
  results). Use `export type {...} from` so the class file needs no value import for them; the same file imports the
  types it uses by name for the signature.
- [x] **5. `runTreeTransfer` options object** in `src/renderer/components/tree-provider/tree-drop-actions.ts` (D3):

  ```ts
  // before
  const result = await runTreeTransfer(sourceProvider, targetProvider, sourceItems, target, mode, sharedChoice, false, true, operationController);
  // after
  const result = await runTreeTransfer(sourceProvider, targetProvider, sourceItems, target, mode,
      { sharedChoice, showSummary: false, skipConfirmation: true, controller: operationController });
  ```

  `transferTreeItemsWithResults` keeps `runTreeTransfer(sourceProvider, targetProvider, items, target, mode)` (all defaults).
  Rename `externalController` to `controller` inside the function. Do not change the confirm dialog, progress, abort
  wiring or the summary behaviour. Leave the `TreeTransfer` / `TreeConflictAction` / `TreeTransferResult` import
  untouched (path unchanged).
- [x] **6. Verify.** `npm run typecheck` and `npm run lint` (the import-zone rules apply to the three new files; the
  new files import only from the same folder, `api/types`, `rebuild-pipe` and `shared`, as `TreeTransfer.ts` did).
  Check that `grep` finds `treeTransferSourceRetainedCancelled` exactly once in `src/renderer`. The implementer does
  not run the UI tests; the epic owner runs `integration-test/tests/boards/trees/transfer.test.mjs` at epic end.

Note (not an implementer step): the epic owner runs `/document` at epic close to update the "Cross-tree file copy and
move" paragraph in `doc/architecture/content-pipeline.md` and the row in `doc/architecture/key-files.md` (add
`TransferRun.ts`, `copy-pipe-content.ts`, `tree-transfer-model.ts`). No user guide change and no translation work.

## Concerns / Open questions

1. **Deliberate small behaviour change (decided).** The old code discarded a thrown item's partial counters, apply-to-all
   choice and nested failure messages (see D4). The new run keeps them: after a failed or cancelled item, the copied
   count and the progress numbers include files already written, and an apply-to-all choice is not asked again; nested
   failures collected before a throw are listed before the thrown message. Statuses do not change.
2. **Epic text said `copyPipeContent(..., { size, ... })`.** The plan drops `size` (D2): the helper needs its own two
   `stat` calls for the "source changed" check, so a caller-resolved size would only duplicate the rule. Confirm.
3. **Three new files vs the epic's "TransferRun in `TreeTransfer.ts` or a sibling".** Chosen: sibling
   (`TransferRun.ts`) plus `tree-transfer-model.ts` so the public types keep their path and no import cycle appears.
   If the reviewer prefers fewer files, the model file can be folded into `TransferRun.ts`, but then `copy-pipe-content.ts`
   would import `checkSignal` from the run (a cycle); the model file is the cleaner place.
4. **No new tests (project policy).** Equivalence is argued in the transition table; the integration suite above is the
   check. The cancel/delete paths are only partly covered (no test asserts `copied-not-deleted` or the retained-cancelled
   text); the implementer must re-read the table against the diff.
5. **Scope.** `ProxyTreeProvider.ts` and `module-service-host/tree-provider-dispatch.ts` are out of scope; this task only
   calls provider members (`resolveLink`, `mkdir`, `writable`, the capability).
6. **`BOARD_BRIDGE_VERSION`:** not affected (no `window.persephone` change).

## Acceptance criteria

- `TreeTransfer.ts` is under 80 lines; `TransferRun.ts` is smaller than the old `TreeTransfer.ts` (482 lines); no method
  has more than four parameters; `copyNode` and `copyFile` have three and two.
- `TreeTransfer.transfer(source, target, options)` and all nine exported types keep their import path and shape; the
  dialog and ai-vision imports compile unchanged.
- The "cancelled after copy, source retained" rule exists once (`finalizeCancelled`); the five `results.push` /
  `planned.push` pairs became one `addUnplanned`.
- `copyPipeContent` owns transformer refusal, write-support check, size validation, range chunking, the three range
  checks, the buffered fallback, session commit/abort and the combined cleanup errors; it does not open or dispose
  pipes. Its `onBytes` calls match the old `onProgress` call sites one to one (per chunk with a session; once after the
  buffered write).
- Every status transition in the table behaves as before: no `copied-not-deleted` or `moved` before a complete copy;
  an aborted run ends with `cancelled` (never `copied`) for unfinished items. The only change is Concern 1 (counters
  and apply-to-all survive a thrown item; nested failures are kept).
- `runTreeTransfer` takes `(sourceProvider, targetProvider, items, target, mode, options?)`; both callers updated; no
  positional boolean remains.
- No hand-rolled error stringification (`errMessage` only), no `require("fs")` / `require("path")`, no hardcoded color,
  no new i18n key, no `window.persephone` change.
- `npm run typecheck` and `npm run lint` pass; the `treeTransferSourceRetainedCancelled` grep finds one use.

## Files changed

| File | Change |
|---|---|
| `src/renderer/content/tree-providers/tree-transfer-model.ts` | New: public types, `PlannedNode`, `PlannedItem`, `checkSignal`, `isDirectory`, `sameKind` |
| `src/renderer/content/tree-providers/copy-pipe-content.ts` | New: `copyPipeContent` (moved from `copyFile`; indentation fixed) |
| `src/renderer/content/tree-providers/TransferRun.ts` | New: `TransferRun` with `planItems`, `copyPlanned`, `deleteMovedSources`, `finalizeCancelled`, `copyNode`, `copyFile`, walk/delete helpers |
| `src/renderer/content/tree-providers/TreeTransfer.ts` | Shrinks to the entry point and type re-exports |
| `src/renderer/components/tree-provider/tree-drop-actions.ts` | `runTreeTransfer` options object; second caller updated |
| `doc/architecture/content-pipeline.md`, `doc/architecture/key-files.md` | Pointers updated at `/document` time |

## Files that need no change

- `src/renderer/content/tree-providers/tree-provider-capabilities.ts` (`TreeTransferCapability`, `TransferEntry` as is)
- `src/renderer/api/dialogs/TreeTransferConflictDialog.ts` and `src/renderer/scripting/ai-vision/dialogs/tree-transfer-conflict.ts`
  (their `TreeTransfer` type imports keep resolving through the re-exports)
- `src/renderer/content/rebuild-pipe.ts`, `src/shared/board-pipe-constants.ts`, `src/renderer/api/types/io.pipe.d.ts`,
  `io.provider.d.ts`
- `src/shared/i18n/en/` and every pack in `assets/languages/` (no catalog change)
- `src/renderer/content/tree-providers/ProxyTreeProvider.ts` and `src/module-service-host/tree-provider-dispatch.ts`
  (out of scope for this task)
- `integration-test/` (no new tests; `tests/boards/trees/transfer.test.mjs` is run by the epic owner at epic end)
- `assets/guides/` (no user-visible change)
