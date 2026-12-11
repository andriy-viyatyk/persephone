# US-2382: One startup gate owner and one placeholder retry

**Epic:** [EPIC-245](../../epics/EPIC-245.md) (Window layer) · **Finding:** PLT-9 in
[07-platform-shell.md](../../reviews/refactoring-2026-12/07-platform-shell.md) · **Status:** Planned (renderer-only;
independent of US-2379..2381)

## Goal

`StartupPageRestore` becomes the single owner of the renderer startup gate: it answers "wait until pages are restored,
unless the window closed" (`whenRestored()`) and runs the window-ready handshake (`acknowledgeWindowReady()`), so
`renderer.ts` makes one call. Every startup placeholder gets one retry entry, wired in one place, that serves both the
page overlay button and the Restore Failed editor button.

## Background

Verified in code (search by symbol; line numbers drift).

**The gate today.**
- `StartupPageRestore` (`src/renderer/api/pages/StartupPageRestore.ts`) holds `settledPromise`, `readyPromise`,
  `closed`, `releaseRequested`, `retryReadiness` and `readinessFailedPages`. `begin(descriptors)` builds placeholders
  through `persistence.createStartupPlaceholder`; `release()` (called when the window is acknowledged) starts each
  restore; `acknowledgementFailed(error)` puts every placeholder into `status: "error"` with `retryPage` as its retry;
  `close()` cancels placeholders and marks ready so waiters unblock.
- `src/renderer.ts` `bootstrap` owns the handshake: after `await app.startup(rendererIndex)` and the index import it
  does `if (!readBrowserSessionId(process.argv)) setTimeout(async () => { ... }, 0)`. Inside: a `firstPaint` promise
  (1000 ms fallback timer; `requestAnimationFrame` then `setTimeout(0)`; resolves immediately if
  `document.visibilityState === "hidden"`), `startupRestore.setReadinessRetry(() => api.windowReady())`, then
  `await Promise.all([api.windowReady(), firstPaint]); startupRestore.release()`, catch →
  `startupRestore.acknowledgementFailed(error)`. `window.addEventListener("beforeunload", ... startupRestore.close())`
  is separate and stays.
- The rule "wait until settled and ready, unless closed" is written twice, both in
  `src/renderer/api/app-startup.ts`: row `mneme-and-autoload-startup` (deferred, 1500 ms) and row `startup-inputs`
  (before-mount):
  `await Promise.all([startupRestore.settled, startupRestore.ready]); if (startupRestore.isClosed) return;`.
  No other copy exists: `RendererEventsService` does not wait on the gate (it is released from the `startup-inputs`
  row), and the other consumers (`call-command.ts`, `ScriptRunner.ts` x2, `PageWrapper.ts`, `run-page-script.ts`,
  `scripting/ai-vision/root.ts`) call `waitForSettled(signal?, timeoutMs?)`, which has different semantics (abortable,
  timeout, does not wait for window readiness, does not check closed). Those stay.
- `settled`, `ready` and `isClosed` getters are used only by those two rows (grep of the whole repo).

**The event queue.** `RendererEventsService` (`src/renderer/api/internal/RendererEventsService.ts`) queues
`eOpenFile`, `eOpenDiff`, `eShowPage`, `eMovePageOut`, `eOpenUrl`, `eOpenClaimedBrowserDownload`, `eOpenExternalUrl`
and `movePageIn` (via `runAfterStartup`) until `releaseStartupEvents()`. The only caller is the `startup-inputs` row,
**after** it has opened every startup input and run `checkEmptyPage()`. So the order is: restore done and window ready →
command-line/second-instance startup inputs → queued live events. Releasing the queue from the gate directly would
let queued events run before startup inputs, which is a behaviour change.

**The two retry paths today** (`src/renderer/api/pages/PagesPersistenceModel.ts`):
- `createRestoreFailedPage(descriptor, error)` sets `editor.retry` and `page.restore.retry` to
  `lifecycle.recoverPage(page.id)`, a one-line pass-through (`PagesLifecycleModel.recoverPage`) to
  `pageRecovery.retry(pageId)`.
- `createStartupPlaceholder` then overrides **only** `page.restore.retry` with `startupRestore.retryPage(page)`. The
  Restore Failed editor's button (`RestoreFailedView`, `data-name restore-failed-retry`) still calls
  `pageRecovery.retry`, which does not run the window-readiness retry (`readinessFailedPages` / `waitForReadinessRetry`)
  and drives a separate state machine (`editor.state.retrying/error`).
- `startupRestore.retryPage(page)` = readiness retry if this page is in `readinessFailedPages`, then
  `page.restore.start(() => pageRecovery.restore(page))`.
- `StartupPageRestore.createPlaceholder` has no callers (it forwards to `createStartupPlaceholder`; `begin` calls
  `persistence.createStartupPlaceholder` directly). `recoverPage` has two callers, both in `PagesPersistenceModel`
  (above); no scripting, ai-vision, MCP, test or guide reference.

**Can both retry buttons be visible at once? No (verified by reading, to be live-checked).** `PageContentView.sync`
shows `PageLoadingShellView` (button `page-loading-retry`, wired to `page.restore.retry`) whenever
`page.restore.state.status !== "ready"` and clears the page content, so the Restore Failed editor is not mounted then.
A startup placeholder is created with status `loading`, becomes `error` on a failed restore or failed acknowledgement
(overlay with retry), and only returns to `ready` when the restore completed (page replaced, editor gone) or the
placeholder was invalidated (page being closed). The editor button is the live one only for non-startup recovery pages
(`restorePage` failures from `movePageIn`, whose `restore.state` is the default `ready`). The bug the review suspected
is therefore latent, not reachable on today's UI; unifying removes the foot-gun (a transient `ready` placeholder, a
future UI change) and the second state machine from the startup path.

**Session-window check.** `readBrowserSessionId(process.argv)` is parsed in `renderer.ts`, `api/app.ts`
(`_loadServices`, `_startupContext`) and `api/window.ts` (the `Window` constructor, which exposes
`appWindow.isSessionMode`). `appWindow` is the lazily loaded `window` service (`app-service-registry.ts`).
- `app.ts` `_startupContext` runs for the `bootstrap` phase **before** services load, so `appWindow` does not exist
  yet; a static import of `./window` would pull settings, menu bar and screen model into the core bootstrap module and
  break the lazy service load. `_loadServices` runs after `window` is loaded (registry order), but needs the same value
  as `_startupContext`. Decision: `app.ts` keeps `readBrowserSessionId` but parses it once into a private field.
- `renderer.ts` check moves into the gate, which can import `appWindow` safely: `PagesPersistenceModel` (same folder,
  same `PagesModel` graph) already imports `../window`.

## Implementation plan

Strict-null: `src/renderer/api` is in `scripts/typecheck-strict.mjs` (`src/renderer/api/pages/*`, `app.ts`,
`app-startup.ts`, `internal/*`). `src/renderer.ts` and `src/renderer/editors/restore-failed/*` are not listed; keep new
code strict-clean anyway. Run `npm run typecheck` and `npm run lint` at the end.

### 1. `src/renderer/api/pages/StartupPageRestore.ts`

- [x] Add `import { appWindow } from "../window";`.
- [x] Add a module-level helper moved verbatim from `renderer.ts`:
  ```ts
  /** Resolves after the first paint, or after 1 second when the window is hidden or never paints. */
  function waitForFirstPaint(): Promise<void> {
      return new Promise<void>((resolve) => {
          const fallback = setTimeout(resolve, 1000);
          if (document.visibilityState === "hidden") return;
          requestAnimationFrame(() => {
              setTimeout(() => { clearTimeout(fallback); resolve(); }, 0);
          });
      });
  }
  ```
- [x] Add `whenRestored` (replaces the public getters):
  ```ts
  /** Resolves when restore settled and the window was acknowledged; false when the window closed first. */
  async whenRestored(): Promise<boolean> {
      await Promise.all([this.settledPromise, this.readyPromise]);
      return !this.closed;
  }
  ```
  Evaluating `settledPromise` at call time matches the old `startupRestore.settled` read in the rows (both rows run
  after `begin`).
- [x] Add `acknowledgeWindowReady`, replacing `setReadinessRetry` + the renderer.ts block:
  ```ts
  /** The window-ready handshake: main learns the renderer can take work after the first paint. Not used by a
   *  browser-session window (it signals `browser-session-ready` instead and has no restore). */
  async acknowledgeWindowReady(windowReady: () => Promise<void>): Promise<void> {
      if (appWindow.isSessionMode) return;
      this.retryReadiness = windowReady;
      try {
          await Promise.all([windowReady(), waitForFirstPaint()]);
          this.release();
      } catch (error) {
          this.acknowledgementFailed(error);
      }
  }
  ```
- [x] Delete `createPlaceholder`, `setReadinessRetry`, and the public `settled`, `ready`, `isClosed` getters
  (no remaining users). Make `release()`, `acknowledgementFailed()` and `waitForReadinessRetry()` `private`
  (`begin()` still calls `release()` internally). Keep `waitForSettled`, `retryPage`, `close`, `begin` public.
- [x] Keep `readinessFailedPages` and `retryPage` as they are: `retryPage` is the single retry for a startup
  placeholder. Note it stays valid after `complete(id)` removed the page from `placeholders` (a failed restore is
  completed but keeps its closure), which is why the retry is bound by closure, not by a map lookup.

### 2. `src/renderer.ts`

- [x] Remove the `readBrowserSessionId` import. Before → after:
  ```ts
  // before
  if (!readBrowserSessionId(process.argv)) setTimeout(async () => {
      const startupRestore = app.pages.startupRestore;
      const firstPaint = new Promise<void>(...);
      startupRestore.setReadinessRetry(() => api.windowReady());
      try { await Promise.all([api.windowReady(), firstPaint]); startupRestore.release(); }
      catch (error) { startupRestore.acknowledgementFailed(error); }
  }, 0);
  // after
  // Deferred one task so the first paint follows `app.startup` and the renderer index import.
  setTimeout(() => { void app.pages.startupRestore.acknowledgeWindowReady(() => api.windowReady()); }, 0);
  ```
  The `setTimeout(…, 0)` after `app.startup` and `await rendererIndex` is kept; the `beforeunload` →
  `startupRestore.close()` listener is kept. `renderer.ts` gains no heavy import (`api` and `app` were already
  imported dynamically there).

### 3. `src/renderer/api/app-startup.ts`

- [x] `mneme-and-autoload-startup`:
  ```ts
  // before
  const startupRestore = context.getPages().startupRestore;
  await Promise.all([startupRestore.settled, startupRestore.ready]);
  if (startupRestore.isClosed) return;
  await autoloadService.loadScripts();
  // after
  if (!(await context.getPages().startupRestore.whenRestored())) return;
  await autoloadService.loadScripts();
  ```
- [x] `startup-inputs`:
  ```ts
  // before
  void Promise.all([pages.startupRestore.settled, pages.startupRestore.ready]).then(async () => {
      if (pages.startupRestore.isClosed) return;
      for (...) ...
  // after
  void pages.startupRestore.whenRestored().then(async (restored) => {
      if (!restored) return;
      for (...) ... (body unchanged, including checkEmptyPage and releaseStartupEvents)
  ```

### 4. One retry entry: `src/renderer/api/pages/PagesPersistenceModel.ts`

- [x] `createRestoreFailedPage` takes the retry as a parameter with the recovery default, and wires both buttons from it:
  ```ts
  // before
  createRestoreFailedPage = (descriptor: PageDescriptor, error: unknown): PageModel => {
      ...
      editor.retry = () => this.model.lifecycle.recoverPage(page.id);
      ...
      page.restore.retry = () => this.model.lifecycle.recoverPage(page.id);
  // after
  createRestoreFailedPage = (
      descriptor: PageDescriptor,
      error: unknown,
      retry: (page: PageModel) => Promise<void> = (failed) => this.model.pageRecovery.retry(failed.id),
  ): PageModel => {
      ...
      editor.retry = () => retry(page);
      ...
      page.restore.retry = () => retry(page);
  ```
- [x] `createStartupPlaceholder`: pass the startup retry and delete the override line:
  ```ts
  // before
  const page = this.createRestoreFailedPage(descriptor, new Error(t("editors.restoreFailedTitle")));
  page.restore.state.update(...);
  page.restore.retry = () => this.model.startupRestore.retryPage(page);
  // after
  const page = this.createRestoreFailedPage(descriptor, new Error(t("editors.restoreFailedTitle")),
      (placeholder) => this.model.startupRestore.retryPage(placeholder));
  page.restore.state.update(...);
  ```
- [x] `StartupPageRestore.acknowledgementFailed` keeps assigning `page.restore.retry = () => this.retryPage(page)`
  (redundant after this change). Delete that assignment so wiring lives only in `createRestoreFailedPage`.

### 5. `src/renderer/api/pages/PagesLifecycleModel.ts`

- [x] Delete `recoverPage` (the one-line pass-through) and its `// ── Multi-window operations` neighbour stays.

### 6. `src/renderer/api/app.ts`

- [x] Parse once:
  ```ts
  // before: readBrowserSessionId(process.argv) !== undefined  (in _loadServices and _startupContext)
  // after
  private readonly _isSessionWindow = readBrowserSessionId(process.argv) !== undefined;
  // _loadServices: descriptor.skipInitializeInSessionWindow && this._isSessionWindow
  // _startupContext: isSessionWindow: this._isSessionWindow
  ```
  The import of `readBrowserSessionId` stays (see Concerns 4).

### 7. Docs (for `/document`, not blocking this task)

- [ ] `doc/architecture/pages-architecture.md` (retry paragraph near "There are two distinct retry operations"):
  replace `PagesLifecycleModel.recoverPage` with `PageRecovery.retry`, and add that a startup placeholder retries
  through `StartupPageRestore.retryPage` from both buttons.
- [ ] `doc/architecture/key-files.md`: the `PagesLifecycleModel.ts` row mentions `recoverPage`; the
  `StartupPageRestore.ts` row gains "window-ready handshake (`acknowledgeWindowReady`), `whenRestored`".
  `doc/architecture/folder-structure.md` line for `StartupPageRestore.ts` likewise.
- [ ] No `assets/guides` change (user-visible behaviour is unchanged); no catalog message added (no translations).

## Concerns (with recommendation)

1. **Should the gate release `RendererEventsService`'s queue?** Recommend: no, it stays. It is released by the
   `startup-inputs` row after the startup inputs open and `checkEmptyPage()` runs, which fixes the order startup inputs
   → queued events. Moving the release into `whenRestored` would reorder them. The queue is a second owner of
   *queued events*, not of the gate: it has no wait logic of its own. Its flag name `startupEventsReleased` stays.
   Possible later cleanup (out of scope): the `startup-inputs` row could own the sequence "inputs, then release" in
   one `StartupPageRestore`-adjacent method; not worth a new collaborator now.
2. **Both retry buttons visible together?** No on today's UI (see Background); latent only. Recommend wiring both
   anyway. Live-check it (below).
3. **Editor state after a failed startup retry.** `startupRestore.retryPage` does not touch
   `RestoreFailedEditor.state.retrying/error` (the editor is hidden under the loading shell then), so the editor keeps
   its generic initial error text. Recommend: leave it; making the editor mirror `page.restore.state` is a separate
   cleanup and would change the editor view.
4. **`appWindow.isSessionMode` at the `app.ts` sites.** Keep `readBrowserSessionId` in `app.ts`, parsed once: the
   bootstrap-phase context is built before `appWindow` exists, and a static `./window` import would make the core
   bootstrap module heavy. Only the `renderer.ts` site is replaced (by the gate's `appWindow.isSessionMode`).
   `window.ts` remains the one other place that reads argv (it must, it is the owner).
5. **Skipping the handshake for a session window moved into the gate.** Same outcome as before (no `windowReady`, no
   `release()`); a session window has no placeholders because `restoreState` returns early for ephemeral windows.
   `isSessionMode` is evaluated when the deferred task runs, not at import time, so it is constant by then.
6. **No `window.persephone` change**, so no `BOARD_BRIDGE_VERSION` bump (guardrail 6). No new protocol code
   (guardrail 1): the `windowReady` IPC handshake and the persisted `openFiles` format are untouched.
7. **Timing.** `acknowledgeWindowReady` is awaited nowhere; `renderer.ts` calls it from the same `setTimeout(0)` and
   the first-paint logic is identical, so `windowReady` fires at the same moment. `release()` and
   `acknowledgementFailed()` becoming private must not be called from elsewhere (grep confirms only `renderer.ts`
   used them).

## Acceptance criteria

- [ ] `grep -n "Promise.all(\[.*settled" src` returns nothing; both `app-startup.ts` rows call `whenRestored()`.
- [ ] `renderer.ts` has no `readBrowserSessionId` and no `firstPaint`/`setReadinessRetry`/`release`/
  `acknowledgementFailed`; it calls `acknowledgeWindowReady` once, inside the same `setTimeout(…, 0)`.
- [ ] `createPlaceholder`, `setReadinessRetry` and `recoverPage` no longer exist; no references remain.
- [ ] A startup placeholder's `page.restore.retry` and `RestoreFailedEditor.retry` are both
  `startupRestore.retryPage(page)`; a non-startup recovery page's are both `pageRecovery.retry(page.id)`; the
  assignments live only in `createRestoreFailedPage` / `createStartupPlaceholder`.
- [ ] Event ordering unchanged: startup inputs open before queued events are released.
- [ ] `npm run typecheck` (strict gate) and `npm run lint` pass.
- [ ] Live checks (below) pass.

## Live checks (owner)

1. **Restart with several restored pages** (a text file, a folder page, a browser page, a grouped pair): the window
   shows loading shells, then all pages; the active page and grouping are as before; no page stuck on "loading".
2. **Command line / second instance during startup:** with the window restarting, run `persephone <file>` (or a
   second launch) while it loads; the file opens after the restored pages, and the queued link/diff events (open
   another file from Explorer during load) open afterwards, in order.
3. **Failed restore with retry:** edit `%APPDATA%\persephone\…\openFiles.json` (the window-state file) so one page's
   descriptor makes its editor throw on construct (e.g. an editor `id` the registry rejects, or a file path whose
   read fails), restart. Expected: that page shows the overlay with an error and Retry; fix the cause (restore the
   file), click Retry: the page restores. Also check a failing path that is non-startup: drag a page with a broken
   descriptor between windows (hard to provoke); if infeasible, state that in the QA note.
4. **Readiness failure (hard to provoke):** temporarily make `api.windowReady()` reject (dev-only throw in
   `window-handlers.ts`), restart: all placeholders show an error with Retry; remove the throw, click Retry on one:
   it restores (the readiness retry runs once and unblocks the others' retries).
5. **Close during startup:** close the window while pages are still loading (a slow network folder page); no
   unhandled errors in the log, no restored pages written back over `openFiles.json`.
6. **Browser-session window** (open one from a board with a browser session): it opens normally and does not call
   `windowReady`.
7. **Both-buttons check:** with a failed startup placeholder from step 3, confirm only the overlay Retry is visible
   (no Restore Failed editor beneath/beside it).

Per project memory, live checks that need Persephone are the agent's, not Codex's; stop any dev instance before VM
tests.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/pages/StartupPageRestore.ts` | add `whenRestored`, `acknowledgeWindowReady`, `waitForFirstPaint`; delete `createPlaceholder`, `setReadinessRetry`, public `settled`/`ready`/`isClosed`; privatize `release`, `acknowledgementFailed`, `waitForReadinessRetry`; drop the redundant retry assignment in `acknowledgementFailed` |
| `src/renderer.ts` | replace handshake block with one `acknowledgeWindowReady` call; remove `readBrowserSessionId` import |
| `src/renderer/api/app-startup.ts` | both rows use `whenRestored()` |
| `src/renderer/api/pages/PagesPersistenceModel.ts` | `createRestoreFailedPage` retry parameter (default `pageRecovery.retry`); `createStartupPlaceholder` passes `startupRestore.retryPage`, override removed |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | delete `recoverPage` |
| `src/renderer/api/app.ts` | parse the session flag once in `_isSessionWindow` |
| `doc/architecture/pages-architecture.md`, `key-files.md`, `folder-structure.md` | pointers (via `/document`) |

## Files that need NO change

- `src/renderer/api/pages/PageRecovery.ts` (`retry`/`restore` as is), `PageRestore.ts` (`retry` field stays),
  `RecoveryPlaceholder.ts`, `PagesModel.ts` (already constructs `StartupPageRestore`).
- `src/renderer/editors/restore-failed/RestoreFailedEditor.ts`, `RestoreFailedView.ts`, `restore-failed.css`
  (the editor's `retry` stays a settable field).
- `src/renderer/ui/app/PageContentView.ts`, `src/renderer/components/pipe-status/PageLoadingShellView.ts` (they call
  `page.restore.retry`).
- `src/renderer/api/internal/RendererEventsService.ts` (queue and release flag stay; `close()` calls stay).
- `src/renderer/api/window.ts` (owns `isSessionMode`), `src/shared/browser-session/session-window-arguments.ts`.
- All `waitForSettled` callers: `api/mcp/call-command.ts`, `scripting/ScriptRunner.ts`, `scripting/run-page-script.ts`,
  `scripting/api-wrapper/PageWrapper.ts`, `scripting/ai-vision/root.ts`.
- `src/ipc/contracts/window.ts`, `src/ipc/main/window-handlers.ts`, `src/main/open-window.ts` (the `windowReady`
  handshake), `src/shared/persistence.ts` (window-state format), `assets/guides/*`, `src/shared/i18n/en/*`.
