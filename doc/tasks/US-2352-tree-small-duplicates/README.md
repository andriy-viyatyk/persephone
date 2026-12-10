# US-2352: Small tree duplicates and the board-tree-page edge

**Epic:** [EPIC-239](../../epics/EPIC-239.md) · **Finding:** TREE-12 ([area report 02](../../reviews/refactoring-2026-12/02-tree-providers.md))
**Independent** of the other EPIC-239 tasks. Pure refactor: no behaviour, no persisted shape, no `window.persephone` change
(so no `BOARD_BRIDGE_VERSION` bump).

## Goal

Remove four second owners of existing rules: the Explorer provider identity (copy of `stableJson`), `isFolderWatchable`,
the `board-tree-page.ts` module sitting in `api/` while it owns Explorer logic, and the hand-rolled WebContents wait in
`module-service-supervisor.ts`. Guardrail 8 (a rule used twice gets a name), guardrail 5 (fix import direction), guardrail 3
(no new god-file growth).

## Background (verified in code)

1. **Identity copy.** `src/renderer/editors/explorer/ExplorerEditorModel.ts` declares a private `stableValue` (top of file) and
   `ExplorerEditor.providerIdentity()` which returns `JSON.stringify(stableValue({ ...descriptor, config: descriptor.config ?? null }))`
   for an object descriptor, else `JSON.stringify(descriptor)`. `src/renderer/content/tree-providers/tree-provider-identity.ts`
   has a byte-identical `stableValue` and the exported `stableJson(value) = JSON.stringify(stableValue(value))`.
   `providerIdentity` is used at exactly two places, both in-memory comparisons: the `state.subscribe` selector in the constructor
   and `ensureTreeProvider()` (compared against the field `providerIdentityForCurrent`). `grep` shows no other reader; the string
   is never written to `ExplorerEditorState`, `IEditorState`, or any persisted file. `descriptor` is either an object or `null`
   (`tree ?? (rootPath ? {type:"file", rootPath} : null)`), and `stableJson(null)` is `"null"`, equal to `JSON.stringify(null)`.
   So the replacement is **output-identical**; format cannot change.
2. **`isFolderWatchable`.** `src/renderer/components/tree-provider/provider-tree-folder-watches.ts` (bottom of file) re-declares the
   function exported from `src/renderer/content/tree-providers/tree-provider-capabilities.ts`. Same body. The file already imports
   `ClassifiedTreeWatchBatch, FolderWatchableTreeProvider` (type-only) from that module. Only one use (`provider.watchFolder` guard
   near the top of the watch method); `grep isFolderWatchable src` shows no other copy.
3. **board-tree-page.** `src/renderer/api/boards/board-tree-page.ts` exports `openBoardTreePage` and `refreshBoardTreePages`; the
   only importer is `src/renderer/api/boards/board-host-rpc.ts` (the `openTree` and `refreshTree` handlers). It imports
   `attachExplorerSync` (`editors/explorer/page-explorer`), type `ExplorerEditor`, `refreshExplorerTree`
   (`editors/explorer/explorer-tree-refresh`) and casts `page.findExplorer() as ExplorerEditor | undefined` twice
   (`matchingExplorerPage`, `refreshBoardTreePages`). `PageModel.findExplorer()` returns the generic `EditorModel` (it filters on
   `InternalEditorIds.explorer`); `IPageHost.findExplorer?()` has the same type. `page-explorer.ts` has the same cast in
   `pageDisplayTitle`. `page-explorer.ts` already imports the `ExplorerEditor` class as a value, and `PageModel` already imports
   `page-explorer.ts` (delegates), so an accessor placed in `page-explorer.ts` adds **no new import edge**; placing it on
   `PageModel` would add an `api → editors/explorer` type edge, so it does not go there.
4. **Supervisor.** `src/main/module-service-supervisor.ts`: `waitForBoardSettingsReady` (module top) uses `onWebContentsGone(contents, ..., { events: ["destroyed","render-process-gone"] })`
   plus abort handling and a `settled` flag. `selectBoardSettingsRenderer` (further down) does the same for `contents.isLoadingMainFrame()`
   with five hand-removed listeners (`did-finish-load`, `did-fail-load`, `destroyed`, `render-process-gone`, abort). Differences that must be kept:
   - ready wait: renderer gone → **rejects** `ServiceError("window-unavailable", "The renderer became unavailable.")`; abort → rejects `signal.reason ?? ServiceError("window-unavailable")`.
   - load wait: `did-finish-load`, `did-fail-load`, `destroyed`, `render-process-gone` → all **resolve**; abort → rejects `signal?.reason ?? ServiceError("window-unavailable")`; the caller then rechecks `isDestroyed()`.
   - `onWebContentsGone` supports only `destroyed | render-process-gone | did-navigate`, so `did-finish-load` / `did-fail-load` stay as direct listeners.
5. **How a board reaches board-tree-page.** Board code calls `persephone.openTree({type, config, rootPath, title?})` / `persephone.refreshTree({type, config, rootPath?})`
   (`src/board-shim/bridge-actions-api.ts` → `mainPort.rpc("openTree"|"refreshTree")`) → renderer `registerBoardHostRpc` handlers
   `openTree` / `refreshTree` in `src/renderer/api/boards/board-host-rpc.ts` → `openBoardTreePage(pages, params, params.boardRoot)` /
   `refreshBoardTreePages(...)`. The demo board `assets/demo-board/app.js` has buttons `openTree` ("demo/mem" provider, "Demo service tree")
   and `refreshTree`.
6. **Dependency rules.** `eslint.config.mjs` has no zone forbidding `api → editors/explorer` (only `api → editors/board`, `apiBoardZone`),
   and none forbidding `editors → api`. `doc/architecture/overview.md` ("The remaining targets…", item 1) records `API -> editors: 72 imports`
   as an unenforced target. After this task `board-tree-page.ts` contributes 3 → 1 such imports (the `board-host-rpc` → `board-tree-pages` edge),
   so the count drops by 2 (to 70). `board-host-rpc.ts` is the board-bridge RPC server and keeps the edge by design (the area report says so).

## Implementation plan

### A. Use `stableJson` for the Explorer identity
- [x] `src/renderer/editors/explorer/ExplorerEditorModel.ts`: delete `function stableValue`; add
  `import { stableJson } from "../../content/tree-providers/tree-provider-identity";` (the file already imports `tree-provider-factory` from the same folder; `editors → content` is allowed).
- [x] Replace the body of `providerIdentity`:
```ts
// before
const descriptor = tree ?? (rootPath ? { type: "file", rootPath } : null);
if (descriptor && typeof descriptor === "object") {
    return JSON.stringify(stableValue({ ...descriptor, config: descriptor.config ?? null }));
}
return JSON.stringify(descriptor);
// after
const descriptor = tree ?? (rootPath ? { type: "file", rootPath } : null);
return stableJson(descriptor && { ...descriptor, config: descriptor.config ?? null });
```
  `descriptor && {...}` is `null` when `descriptor` is null, giving `"null"` exactly as before. Keep the name `providerIdentity` and the `providerIdentityForCurrent` field.

### B. Import `isFolderWatchable`
- [x] `src/renderer/components/tree-provider/provider-tree-folder-watches.ts`: change line 2 to a value import:
```ts
// before
import type { ClassifiedTreeWatchBatch, FolderWatchableTreeProvider } from "../../content/tree-providers/tree-provider-capabilities";
// after
import { isFolderWatchable, type ClassifiedTreeWatchBatch } from "../../content/tree-providers/tree-provider-capabilities";
```
  Delete the local `function isFolderWatchable`. Drop `FolderWatchableTreeProvider` from the import only if the file no longer references it (check with grep; the guard's type predicate now comes from the import). Remove the now-unused `ITreeProvider` import if nothing else uses it.
  Components may import content (no zone); `tree-provider-capabilities.ts` is already imported by this file.

### C. Move `board-tree-page.ts` to `editors/explorer/board-tree-pages.ts` with a typed accessor
- [x] `src/renderer/editors/explorer/page-explorer.ts`: add the single typed accessor (no cast, `instanceof`, same style as `explorerOwner` in `scripting/ai-vision/page-panels.ts`):
```ts
/** The page's Explorer as its concrete type (`PageModel.findExplorer()` is generic). */
export function pageExplorer(page: PageModel): ExplorerEditor | undefined {
    const explorer = page.findExplorer();
    return explorer instanceof ExplorerEditor ? explorer : undefined;
}
```
  and use it in `pageDisplayTitle` instead of `page.findExplorer() as ExplorerEditor | undefined`. (Other `findExplorer() as ExplorerEditor` casts in `BoardsPanelEditorModel`, `PageWrapper` are outside the tree area; leave them, they can adopt `pageExplorer` later.)
- [x] `git mv src/renderer/api/boards/board-tree-page.ts src/renderer/editors/explorer/board-tree-pages.ts` and fix its imports (it now sits in `editors/explorer/`):
```ts
import type { BoardOpenTreeRequest, BoardRefreshTreeRequest } from "../../../shared/board/board-tree-request";
import { isBoardOpenTreeRequest } from "../../../shared/board/board-tree-request";
import { isValidBoardTreePath } from "../../../shared/board/board-tree-path";
import type { PagesModel } from "../../api/pages/PagesModel";
import { PageModel } from "../../api/pages/PageModel";
import { attachExplorerSync, pageExplorer } from "./page-explorer";
import type { ExplorerEditor } from "./ExplorerEditorModel";
import { refreshExplorerTree } from "./explorer-tree-refresh";
import { acceptedBoardTreeProviderForRoot, whenProviderDeclarationsReady } from "../../content/registry";
import { boardTreeBackingStoreIdentity, boardTreeSourceIdentity } from "../../content/tree-providers/tree-provider-identity";
```
  Body changes only: `const explorer = pageExplorer(page);` in `matchingExplorerPage` and `refreshBoardTreePages` (drop both casts). `let explorer: ExplorerEditor | undefined;` in `openBoardTreePage` keeps the type import. Function names and logic unchanged. File name: `board-tree-pages.ts` (as the report says).
- [x] `src/renderer/api/boards/board-host-rpc.ts`: `import { openBoardTreePage, refreshBoardTreePages } from "../../editors/explorer/board-tree-pages";`. This is the only importer (grep `board-tree-page`).
- [x] No `await import()`, no wrapper module: `board-host-rpc` imports the owner directly. Cycle check: nothing in `editors/explorer/` imports `board-host-rpc`; `board-tree-pages.ts` is imported only by `board-host-rpc`, so no new cycle.
- [x] Do **not** add an eslint zone. Run `npm run lint` to confirm the error-level zones pass (esp. `apiBoardZone`: the target is `editors/explorer`, not `editors/board`).
- [ ] Docs to note for the `/document` step (not done in this task): `doc/architecture/key-files.md` row "Board tree page opening and descriptor identity" lists `/src/renderer/api/boards/board-tree-page.ts` → new path `/src/renderer/editors/explorer/board-tree-pages.ts`. `doc/architecture/overview.md` "remaining targets" item 1 says `72 imports` and is dated "as of EPIC-177"; the specific count is a snapshot, so it needs a one-line update only if /document refreshes counts (this move is -2). The text near `persephone.openTree()` (overview.md ~line 472) does not name the file; no change.

### D. Fold the load wait in the supervisor
- [x] `src/main/module-service-supervisor.ts`: extract one local helper next to `waitForBoardSettingsReady` and rebuild both waits on it. Keep it module-private (no new file; guardrail 3 neutral, the file shrinks).
```ts
type WebContentsWaitOutcome = "resolve" | "reject";

/** Waits for `arm`'s settle callback, the renderer going away, or an abort. Cleanup lives here once. */
function waitOnWebContents(
    contents: WebContents,
    signal: AbortSignal | undefined,
    onGone: WebContentsWaitOutcome,
    arm: (settle: (error?: unknown) => void) => () => void,
): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        let settled = false;
        let disarm = (): void => {};
        const disposeGone = onWebContentsGone(
            contents,
            () => finish(onGone === "reject" ? new ServiceError("window-unavailable", "The renderer became unavailable.") : undefined),
            { events: ["destroyed", "render-process-gone"] },
        );
        const finish = (error?: unknown): void => {
            if (settled) return;
            settled = true;
            signal?.removeEventListener("abort", onAbort);
            disposeGone();
            disarm();
            if (error !== undefined) reject(error);
            else resolve();
        };
        const onAbort = (): void => finish(signal?.reason ?? new ServiceError("window-unavailable"));
        signal?.addEventListener("abort", onAbort, { once: true });
        disarm = arm(finish);
        // `arm` may settle synchronously, before `disarm` was assigned.
        if (settled) disarm();
        if (signal?.aborted) onAbort();
    });
}
```
- [x] `waitForBoardSettingsReady` becomes:
```ts
async function waitForBoardSettingsReady(ready: Promise<unknown>, contents: WebContents, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw signal.reason ?? new ServiceError("window-unavailable");
    await waitOnWebContents(contents, signal, "reject", (settle) => {
        ready.then(() => settle(), (error: unknown) => settle(error));
        return () => {};
    });
}
```
- [x] The load wait in `selectBoardSettingsRenderer` becomes:
```ts
if (contents.isLoadingMainFrame()) {
    await waitOnWebContents(contents, signal, "resolve", (settle) => {
        const onLoaded = (): void => settle();
        contents.once("did-finish-load", onLoaded);
        contents.once("did-fail-load", onLoaded);
        return () => {
            contents.removeListener("did-finish-load", onLoaded);
            contents.removeListener("did-fail-load", onLoaded);
        };
    });
    if (data.window.window.isDestroyed() || data.window.window.webContents.isDestroyed()) return undefined;
}
```
  Behaviour preserved: finish/fail/gone resolve, abort rejects with `signal?.reason ?? ServiceError("window-unavailable")`, post-check of `isDestroyed()` unchanged, no timeout added. `did-navigate` is intentionally not in the events list (the original did not listen to it).
  Note: the original ready wait's `ServiceError` message for gone is kept.
- [x] Confirm `ServiceError` and `onWebContentsGone` are already imported (they are). Check no other file has the same `isLoadingMainFrame` pattern: `grep -rn "isLoadingMainFrame" src/main` and fold only if it is the same wait (not expected; do not widen).

### Other duplicates of these helpers in the tree area
`grep` for `stableValue`, `isFolderWatchable`, `findExplorer() as ExplorerEditor` found only the sites above (plus the two non-tree `findExplorer` casts listed in C). No further tree-area duplicate qualifies; TREE-1/2/3/5/6/9/11 are their own tasks.

## Concerns (resolved)

- **Is the Explorer identity persisted?** No: used only as a store-subscribe selector and the `providerIdentityForCurrent` compare. Also the output is unchanged (see Background 1), so even a hypothetical reader sees no difference.
- **Where does the typed accessor live?** In `page-explorer.ts` (the Explorer provisioning module), not on `PageModel`/`IPageHost`: `PageModel` is in `api/` and typing its return as `ExplorerEditor` adds an `api → editors/explorer` type import, which this task is trying to reduce. `instanceof` instead of a cast also fails safe if an editor id ever collides.
- **Does `board-host-rpc` still import from `editors/`?** Yes, one edge, accepted: it is the board RPC host that must call the Explorer-owned page logic. No `await import()` or wrapper is used (guardrail 5). The unenforced `api → editors` target is reduced, not closed.
- **Timing in the supervisor.** The helper keeps the same registration order (abort listener, then the arm, then the aborted check) and the same outcomes; the ready wait's `signal.reason` fallback matches the old behaviour. Reviewer must verify the gone-before-settle path in `finish` once.
- **No tests.** Per project policy no unit tests are added; verification is typecheck, lint and the live checks below.

## Acceptance criteria

- [ ] `ExplorerEditorModel.ts` has no `stableValue`; `providerIdentity` uses `stableJson`; Explorer provider switching behaves as before.
- [ ] `isFolderWatchable` is declared only in `tree-provider-capabilities.ts`.
- [ ] `src/renderer/api/boards/board-tree-page.ts` no longer exists; `editors/explorer/board-tree-pages.ts` has no `as ExplorerEditor` cast; `board-host-rpc.ts` is its only importer.
- [ ] `module-service-supervisor.ts` has no hand-removed listener list; both waits use `waitOnWebContents`.
- [ ] `npm run typecheck` and `npm run lint` pass (error-level import zones included); `scripts/typecheck-strict.mjs` strict folders (`api`, `components`, `content`, `main/git` etc.) stay clean; `src/renderer/editors` and `src/main` are not strict folders, so no new `!` is needed.
- [ ] Live checks pass (below).

## Live checks (owner, after implementation)

1. Start Persephone. Open the demo board (`assets/demo-board`), run its **openTree** button: a page titled "Demo service tree" opens with the Explorer panel expanded. Press it again: the same page is focused (reuse by `boardTreeSourceIdentity`), no second page.
2. Run **refreshTree**: result count is the number of open matching pages (1) and the tree reloads.
3. Open a local folder in Explorer, then switch the Explorer root (Open folder elsewhere): the tree reloads for the new root (identity change path). Re-open the same root: no reload.
4. In a local folder tree expand a folder, create a file externally: the folder updates (folder-watch guard path).
5. Cold start after quitting with an Explorer page open: the Explorer restores with its tree and selection (the identity string is not persisted).
6. Supervisor: with a board that starts a module service, open the app and start/stop the service; also open a second window while the first is loading (load wait) and close it mid-load: no hang, service start either completes or fails with `window-unavailable`.

## Files with no changes

`src/renderer/content/tree-providers/tree-provider-identity.ts` (already the owner), `tree-provider-capabilities.ts`, `src/renderer/api/pages/PageModel.ts` and `IPageHost.ts` (accessor lives in `page-explorer.ts`), `src/shared/board/board-tree-request.ts`, `src/shared/board/board-tree-path.ts`, `src/board-shim/bridge-actions-api.ts` and all `window.persephone` surface (no `BOARD_BRIDGE_VERSION` bump), `src/main/webcontents-lifetime.ts`, `eslint.config.mjs`, `scripts/typecheck-strict.mjs`, `BoardsPanelEditorModel.ts`, `PageWrapper.ts`, docs and guides (done by `/document`).

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/editors/explorer/ExplorerEditorModel.ts` | remove `stableValue`; `providerIdentity` uses `stableJson` |
| `src/renderer/components/tree-provider/provider-tree-folder-watches.ts` | import `isFolderWatchable`; delete the local copy |
| `src/renderer/editors/explorer/page-explorer.ts` | add `pageExplorer()`; `pageDisplayTitle` uses it |
| `src/renderer/api/boards/board-tree-page.ts` → `src/renderer/editors/explorer/board-tree-pages.ts` | moved; imports fixed; casts replaced by `pageExplorer` |
| `src/renderer/api/boards/board-host-rpc.ts` | import path |
| `src/main/module-service-supervisor.ts` | `waitOnWebContents` helper; both waits use it |
| `doc/architecture/key-files.md`, `doc/architecture/overview.md` | `/document` step: new path; optional import-count refresh (72 → 70) |
