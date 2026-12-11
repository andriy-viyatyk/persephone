# US-2379: Window choice and reveal owned by `openWindows`

**Epic:** [EPIC-245: Window layer](../../epics/EPIC-245.md) (first task; US-2380 and US-2381 also edit `open-windows.ts` and follow this one)
**Findings:** PLT-6 ([07-platform-shell](../../reviews/refactoring-2026-12/07-platform-shell.md)), BRT-5 ([03-board-runtime](../../reviews/refactoring-2026-12/03-board-runtime.md))
**Guardrails in play:** 3 (god files only shrink), 4 (plans name the owner), 8 (a rule used twice gets a name)

## Goal

`openWindows` becomes the one owner of "which app window" (one focus history for every app window, named queries) and
of "reveal this window" (one `reveal(webContents)` that ends in `OpenWindow.focus()`). The link-handler router, the
browser-session "open in browser tab" and the board tree refresh stop keeping their own focus order, their own
restore/show/focus, and their own "live renderers" walk.

## Background

### The four reveals today (verified)

| Where | What it does | Differences |
|-------|--------------|-------------|
| `OpenWindow.focus` (`src/main/open-window.ts`, arrow property) | `show` if not visible, `restore` if minimized, on `windowPlatformPolicy.useWindowPosition` re-fit bounds with `ensureVisiblePosition`, then `focus` | the canonical one; used by `handleOpenFile/Diff/Url`, `openPathInNewWindow`, `showWindowPage`, `activateSomeWindow`, `openBoardWindow` |
| `BoardLinkWindowRouter.reveal` (`src/main/board-link-window-router.ts`) | `restore` if minimized, `show`, `focus`; returns early when `target === caller` | no display re-fit; called once, `capability-router.ts` (`boardLinkWindowRouter.reveal(target, callerTarget)`, just before `requestRenderer("capabilityOpen", ...)`) |
| `BrowserSessionService.openInBrowserTab` (`src/main/browser-session/BrowserSessionService.ts`) | `restore` if minimized, `show`, **`moveTop`**, `focus` | no re-fit; only app-window reveal with `moveTop` |
| `BrowserSessionWindow.showWindow` (`src/main/browser-session/BrowserSessionWindow.ts`) | `show`, `moveTop`, `focus` | owns a window that is **not** an `openWindows` record; stays |

All three app-window copies can leave an off-screen window off-screen (router, session) or skip `moveTop` (everything
else). A platform fix (for example a Linux focus-stealing rule) belongs in one place.

### Why `moveTop` exists only in `openInBrowserTab`

`git log -S moveTop`: it entered `BrowserSessionService.ts` in `cb5b0300` (EPIC-221, the "open in browser tab" feature,
2026-12-03) as a copy of `BrowserSessionWindow.showWindow` (`show`, `moveTop`, `focus`), which raises a free-floating
session window. No commit message or doc gives a reason specific to ordinary app windows (`EPIC-221.md` only describes
the user-visible feature). `src/main/test-mode/desktop-placement.ts` (`installGuards`, EPIC-211, `0ab65e57`) already
replaces `window.focus`, `window.restore`, `window.show`, `window.showInactive`, `window.moveTop`,
`window.setAlwaysOnTop` and `webContents.focus` on every test-run window with no-ops or non-activating variants
(documented in `doc/standards/integration-tests.md`, "Desktop placement"). So a `moveTop()` inside `focus()` is already
neutralized for test windows and cannot switch the user's virtual desktop.

### Focus history today (verified)

- `OpenWindows` (`src/main/open-windows.ts`) keeps `lastFocusedNormalWindow: number | undefined`, set by an `on("focus")`
  handler in `createWindow` (`if (!newWindow.boardRoot) ...`) and again in `openBoardWindow`
  (`if (!win.boardRoot) ...`, which is dead: a board window always has `boardRoot`).
  `getLastFocusedNormalRenderer()` picks the candidate (`!boardRoot`, `rendererReady`, window not destroyed) whose id
  equals `lastFocusedNormalWindow`, else the candidate with `isFocused()`, else `undefined`.
- `BoardLinkWindowRouter` (`board-link-window-router.ts`) keeps `focusSequence` and `focusOrder: Map<windowId, number>`
  for **every** window (board-mode included), fed through `openWindows.subscribeWindowCreated` (focus sets
  `++focusSequence`, `closed` deletes). `acquire` sorts live pages by `focusOrder.get(windowId) ?? 0` descending, then
  `windowId` ascending, then `pageId` ascending.
- Callers of `getLastFocusedNormalRenderer`: `capability-router.ts` (fallback for a `board-service` caller),
  `BrowserSessionService.openInBrowserTab`.

### EPIC-222 routing order (must not change)

`doc/epics/EPIC-222.md` (US-2278) and the router doc comment: (1) the caller's window when it already shows the board;
(2) else the most recently focused window that does, board-mode windows included; (3) else the caller's window, with the
ref-counted cold-open reservation. The sort tie-breaks above are part of the contract (a window never focused ranks 0).

## Design (owners)

- **New** `src/main/window-focus-history.ts`, class `WindowFocusHistory`: one job, the focus order of app windows
  (`track(window)`, `rank(windowId)`). Guardrail 3: `open-windows.ts` gets a collaborator instead of fields and
  handlers.
- `src/main/open-windows.ts` owns the named queries and `reveal`:
  - `focusRank(windowId): number` (0 when never focused);
  - `byRecentFocus({ includeBoardMode, readyOnly }): OpenWindowData[]` (live windows, most recently focused first;
    never-focused windows last, in registry order);
  - `liveRenderers({ includeBoardMode, readyOnly }): WebContents[]` (the same list as webContents, destroyed ones
    skipped);
  - `readyWindowFor(webContents): OpenWindowData | undefined` (the renderer-ready app window record that owns this
    webContents; the rule the router's `windowIdOf` and the capability router both spell today);
  - `reveal(webContents): void` (the owning `OpenWindow`'s `focus()`; no-op for a webContents it does not own).
- `OpenWindow.focus()` stays the one place that shows, restores, re-fits and focuses an app window.

## Implementation plan

### 1. `OpenWindow.focus()` decides `moveTop` once (`src/main/open-window.ts`)

Recommendation: **`focus()` calls `moveTop()`** after the show/restore/re-fit and before `focus()`.

Reason: "reveal" means the user must see the window. `moveTop` raises it without activating (Win32 `SetWindowPos
HWND_TOP`), it is a no-op on platforms/compositors that disallow it, and `focus()` alone on Windows can leave the window
under others when foreground rules refuse activation. The extra call is harmless for the existing callers (second
instance launch, tray, `showWindowPage`, `openBoardWindow` for an existing board), all of which want the window raised.
Test windows are unaffected (`desktop-placement.ts` stubs `moveTop`). Rejected alternative: drop `moveTop` from the
session path; that would silently regress "open in browser tab" on Windows, which has the only evidence of needing it.

```ts
// before
            this.window.focus();
        }
    };
// after
            this.window.moveTop();
            this.window.focus();
        }
    };
```

Also add a one-line doc comment above `focus`: `/** The one reveal of an app window: show, restore, re-fit to the display, raise, focus. */`.
No geometry code moves (US-2381 owns `ensureVisiblePosition`).

### 2. New `src/main/window-focus-history.ts`

```ts
import type { BrowserWindow } from "electron";

/** Focus order of the app windows: a higher rank means focused more recently; a never-focused window has rank 0. */
export class WindowFocusHistory {
    private sequence = 0;
    private readonly ranks = new Map<number, number>();

    track(window: BrowserWindow): void {
        const id = window.id;
        window.on("focus", () => this.ranks.set(id, ++this.sequence));
        window.once("closed", () => this.ranks.delete(id));
    }

    rank(windowId: number): number {
        return this.ranks.get(windowId) ?? 0;
    }
}
```

`window.id` is read at `track` time (the router did the same; a destroyed `BrowserWindow` throws on `id`).

### 3. `src/main/open-windows.ts`

a. Imports: `import { WindowFocusHistory } from "./window-focus-history";`.

b. Replace the field and the two handlers:

```ts
// before
    private lastFocusedNormalWindow: number | undefined;
    ...
    newWindow.window.on("focus", () => { if (!newWindow.boardRoot) this.lastFocusedNormalWindow = newWindow.window.id; });   // createWindow
    win.window.on("focus", () => { if (!win.boardRoot) this.lastFocusedNormalWindow = win.window.id; });                    // openBoardWindow
// after
    private readonly focusHistory = new WindowFocusHistory();
    ...
    this.focusHistory.track(newWindow.window);   // createWindow, same position
    this.focusHistory.track(win.window);         // openBoardWindow, same position
```

c. Replace `getLastFocusedNormalRenderer` and delete `getNormalRendererByWindowId` (verified dead: only its definition
exists in `src/`; re-grep the repo, including `scripts/` and `qa/`, before deleting). Keep `getRendererByWindowId`
(used by `capability-router.ts`).

```ts
// before
    getLastFocusedNormalRenderer(): Electron.WebContents | undefined {
        const candidates = this.windows.filter((item) => !item.boardRoot && item.rendererReady && item.window && !item.window.window.isDestroyed());
        const selected = candidates.find((item) => item.window?.window.id === this.lastFocusedNormalWindow)
            ?? candidates.find((item) => item.window?.window.isFocused());
        return selected?.window?.window.webContents;
    }
    getNormalRendererByWindowId(windowId: number) { ... }   // deleted

// after
    focusRank = (windowId: number): number => this.focusHistory.rank(windowId);

    /** Live app windows, most recently focused first; a never-focused window follows in registry order. */
    byRecentFocus = (options: { includeBoardMode: boolean; readyOnly: boolean }): OpenWindowData[] => this.windows
        .filter((item) => item.window && !item.window.window.isDestroyed()
            && (options.includeBoardMode || !item.boardRoot) && (!options.readyOnly || item.rendererReady))
        .sort((a, b) => this.focusRank(b.window.window.id) - this.focusRank(a.window.window.id));   // stable: ties keep registry order

    /** The renderers of `byRecentFocus`, destroyed webContents skipped. */
    liveRenderers = (options: { includeBoardMode: boolean; readyOnly: boolean }): WebContents[] => this.byRecentFocus(options)
        .map((item) => item.window.window.webContents).filter((contents) => !contents.isDestroyed());

    /** The renderer-ready app window record that owns `webContents`. */
    readyWindowFor = (webContents: WebContents): OpenWindowData | undefined => {
        if (webContents.isDestroyed()) return undefined;
        const record = this.findWindowDataByWindow(BrowserWindow.fromWebContents(webContents));
        return record?.rendererReady && record.window && !record.window.window.isDestroyed() ? record : undefined;
    };

    /** Reveal the app window that owns `webContents` (see `OpenWindow.focus`); a webContents this registry does not own is ignored. */
    reveal = (webContents: WebContents): void => {
        if (webContents.isDestroyed()) return;
        const window = BrowserWindow.fromWebContents(webContents);
        if (window && !window.isDestroyed()) this.findByWindow(window)?.focus();
    };

    getLastFocusedNormalRenderer(): WebContents | undefined {
        const ready = this.byRecentFocus({ includeBoardMode: false, readyOnly: true });
        const selected = ready.find((item) => this.focusRank(item.window.window.id) > 0)
            ?? ready.find((item) => item.window.window.isFocused());
        return selected?.window.window.webContents;
    }
```

(`byRecentFocus` filters make `item.window` defined; TypeScript will need `item.window!`-free access only if the
strict gate covers `src/main`; check `scripts/typecheck-strict.mjs`. If it does, type the filter result or use a small
`liveRecords()` private that returns `Array<OpenWindowData & { window: OpenWindow }>`. A `!` needs a one-line reason.)

Semantics of `getLastFocusedNormalRenderer` vs before: same when the most recently focused normal window is ready (the
normal case). Differences, both improvements, see Concern 2: when that window is not ready or gone, the next most recent
ready normal window is used instead of falling through to `isFocused()`; the `isFocused()` fallback is kept for the
"nothing ever focused" case.

d. `lastFocusedNormalWindow` has no other reader (`grep lastFocusedNormalWindow src` shows only `open-windows.ts`).
`subscribeWindowCreated` stays (used by `src/main/test-mode/TestModeLog.ts`).

Net size of `open-windows.ts`: about +20 lines (about 529 to 550). That is the cost of the shared queries; the epic's
"under 455" target is met by US-2380/US-2381, which move launch dispatch and wiring out. The focus fields and handlers
already live in the new 15-line collaborator so the file grows only by the queries.

### 4. `src/main/board-link-window-router.ts`: reservation and live-page lookup only

```ts
// before
class BoardLinkWindowRouter {
    private focusSequence = 0;
    private readonly focusOrder = new Map<number, number>();
    private readonly pending = new Map<string, PendingTarget>();

    constructor() {
        openWindows.subscribeWindowCreated((window) => {
            const id = window.id;
            window.on("focus", () => this.focusOrder.set(id, ++this.focusSequence));
            window.once("closed", () => this.focusOrder.delete(id));
        });
    }
    ...
        const selected = [...live].sort((a, b) =>
            (this.focusOrder.get(b.windowId) ?? 0) - (this.focusOrder.get(a.windowId) ?? 0)
            || a.windowId - b.windowId
            || (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0))[0];
    ...
    reveal(target, caller) { ... restore/show/focus ... }

// after
class BoardLinkWindowRouter {
    private readonly pending = new Map<string, PendingTarget>();
    ...
        const selected = [...live].sort((a, b) =>
            openWindows.focusRank(b.windowId) - openWindows.focusRank(a.windowId)
            || a.windowId - b.windowId
            || (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0))[0];
    ...
    // reveal(...) deleted
```

Tie-breaks stay identical: `focusRank` is the same number the router's map held (`++sequence` on focus, 0 when never
focused, removed on `closed`), board-mode windows are tracked because `track` is called for every `OpenWindow`; the
sort keys (rank descending, `windowId` ascending, `pageId` ascending) are character-for-character the same. One benign
difference: the router subscribed when `board-link-window-router.ts` was first imported, so windows focused before that
had rank 0; the history now starts at window creation, which only improves rank accuracy.

Also replace the private `windowIdOf` (live, renderer-ready app window id) with the named rule:

```ts
// before
    private windowIdOf(webContents: WebContents): number | undefined {
        if (webContents.isDestroyed()) return undefined;
        const window = BrowserWindow.fromWebContents(webContents);
        if (!window || window.isDestroyed()) return undefined;
        return openWindows.findWindowDataByWindow(window)?.rendererReady ? window.id : undefined;
    }
// after (method kept as a one-liner, three call sites unchanged)
    private windowIdOf(webContents: WebContents): number | undefined {
        return openWindows.readyWindowFor(webContents)?.window?.window.id;
    }
```

Then drop the `BrowserWindow` import (no other use; re-check). Update the class doc comment: it now says the router
chooses the window; `openWindows` owns focus order and reveal. The file keeps `LinkWindowLease`, `acquire`, `reserve`,
`livePages`, `windowIdOf`.

### 5. `src/main/capability-router.ts`

```ts
// before
                boardLinkWindowRouter.reveal(target, callerTarget);
// after
                if (target !== callerTarget) openWindows.reveal(target);
```

(`target === caller` stays a skip, as in the old `reveal`; the old `target.isDestroyed()` check is inside
`openWindows.reveal`.) And the caller-readiness check (same rule as `readyWindowFor`):

```ts
// before
        const callerWindow = callerTarget && !callerTarget.isDestroyed() ? BrowserWindow.fromWebContents(callerTarget) : null;
        const callerWindowData = callerWindow ? openWindows.findWindowDataByWindow(callerWindow) : undefined;
        if (!callerTarget || !callerWindowData?.rendererReady) throw codedError("no-handler");
// after
        if (!callerTarget || !openWindows.readyWindowFor(callerTarget)) throw codedError("no-handler");
```

Check that `callerWindow` / `callerWindowData` have no later use in the function (the view above shows none up to the
dispatch) and that `BrowserWindow` is still imported for other uses in the file; remove the import only if unused.

### 6. `src/main/browser-session/BrowserSessionService.ts` `openInBrowserTab`

```ts
// before
        const result = await requestRenderer("browserSessionOpenBrowserTab", { url: state.url, profile: state.profile }, { webContents: target });
        const window = BrowserWindow.fromWebContents(target);
        if (window && !window.isDestroyed()) {
            if (window.isMinimized()) window.restore();
            window.show();
            window.moveTop();
            window.focus();
        }
        return result;
// after
        const result = await requestRenderer("browserSessionOpenBrowserTab", { url: state.url, profile: state.profile }, { webContents: target });
        openWindows.reveal(target);
        return result;
```

Remove `BrowserWindow` from the electron import (its only use in this file is that block; `electronWebContents` and
`WebContents` stay). `BrowserSessionWindow.showWindow` is untouched.

### 7. `src/main/board-host/rpc/refresh-tree.ts`: use `liveRenderers` with the ready check

```ts
// before
    const otherRenderers = openWindows.windows.flatMap((windowData) => {
        if (windowData.boardRoot || !windowData.window) return [];
        const window = windowData.window.window;
        if (window.isDestroyed() || window.webContents.isDestroyed()
            || window.webContents === entry.hostWebContents) return [];
        return [window.webContents];
    });
// after
    const otherRenderers = openWindows.liveRenderers({ includeBoardMode: false, readyOnly: true })
        .filter((webContents) => webContents !== entry.hostWebContents);
```

`readyOnly: true` is a deliberate change, see Concern 1 (recommended: yes). Update the doc comment to "every other
live, renderer-ready window".

### 8. Guardrail 8 sweep: every other site that re-derives "live (ready) renderers"

| Site | Today | Verdict |
|------|-------|---------|
| `src/main/audio-service.ts` `updateStatus` and `retry` (two `for (const item of openWindows.windows) if (!item.boardRoot && item.window && !item.window.window.isDestroyed()) ...webContents.send(...)`) | broadcast to normal windows, no ready check | **Same rule, convert** with `openWindows.liveRenderers({ includeBoardMode: false, readyOnly: false })` and `.forEach((webContents) => webContents.send(...))`. `readyOnly: false` keeps semantics (a still-loading window gets the event as today; adding the ready check could drop a status a loading window would otherwise receive, and the renderer pulls with `getStatus()` only after ready). The only difference is the extra `webContents.isDestroyed()` skip, which can only prevent a throw |
| `src/main/module-service-supervisor.ts` `boardSettings.isRendererReady` (line ~96: normal, `rendererReady === true`, window not destroyed) | "is there any live ready normal renderer" | **Same rule, convert**: `isRendererReady: () => openWindows.liveRenderers({ includeBoardMode: false, readyOnly: true }).length > 0` |
| `src/main/module-service/board-settings-adapter.ts` `reinstall` (`others`: any window, board-mode included, not destroyed, webContents alive and not `previous`) | existence check of other live renderers, no ready check | **Same rule, convert**: `const others = openWindows.liveRenderers({ includeBoardMode: true, readyOnly: false }).some((webContents) => webContents !== previous);` (order is irrelevant for `some`; semantics identical) |
| `src/main/module-service-supervisor.ts` `selectBoardSettingsRenderer` (first record with a live window other than `excluded`) | needs the **record** (`data.whenReady`) and waits for readiness and main-frame load itself; board-mode included; registry order | **Different rule, leave.** It chooses "a window to wait for", not "a live renderer"; moving it to a recent-focus order would change which window services bind to. Note for a later epic if it is ever unified with the `renderer-rpc` default target |
| `src/main/renderer-rpc.ts` `requestRenderer` (the two `allWindowData().find(...)`: record by webContents, and the default "first normal window") | needs the record to await `whenReady`; accepts not-yet-ready windows by design | **Different rule, leave** (record lookup that waits, not a ready-renderer set) |
| `src/main/mcp/tools/call-tools.ts` (`allWindowData().find(!boardRoot && window)`) | picks the same default window as `requestRenderer` to key the event cursor | **Different rule, leave.** It must keep matching `requestRenderer`'s default (first normal window record); naming "the default normal window" is a separate, tiny follow-up, recorded here, not done in this task so no request routing changes |
| `src/main/open-windows.ts` internal (`mainWindow`, `hideWindows`, `showWindows`, `anyVisible`, `activateSomeWindow`, `refreshTrayAvailabilityForClose`) | window-state and tray operations on the normal window set, no renderer involved | **Different rule, leave** (tray/visibility policy is PLT-4, later epic; `activateSomeWindow` focusing the first rather than the most recent window is an existing behavior, not changed here) |
| `src/main/mcp/ai-vision/main-root.ts` (`allWindowData()`) | lists window records for the AI-vision tree | **Different rule, leave** |
| `getRendererByWindowId(windowId)` | any app window by id, ready and live (used by `capability-router.ts`) | **Keep** (already the named rule). `getNormalRendererByWindowId` has no caller: **delete** |
| `capability-router.ts` caller ready check and router `windowIdOf` | "renderer-ready app window that owns this webContents" | **Same rule, convert** to `readyWindowFor` (steps 4 and 5) |

### 9. Callers of `OpenWindow.focus()` already on the one path (confirm, no change)

`handleOpenFile`, `handleOpenDiff`, `handleOpenUrl` (`mainWin.focus()`), `openBoardWindow` (`existing.window.focus()`),
`showWindowPage` (`openWindowData.window.focus()`), `openPathInNewWindow` (`newWindow.window?.focus()`),
`activateSomeWindow` (`activeWindow?.window?.focus()`): all call the `OpenWindow.focus` arrow property, so they gain the
`moveTop` for free and nothing else changes. `makeVisible` calls `mainWin.window.show()` directly (tray "make visible
if nothing is visible"), which is show-only by intent, not a reveal; leave (PLT-4 area). `OpenWindow`'s constructor
`window.show()` calls are first-show, not reveal.

### 10. Docs touched at completion (`/document`, not now)

`doc/architecture/capabilities.md` (the router description near "the most recently focused window ... and reveals it"),
`doc/architecture/key-files.md` (new `window-focus-history.ts` row; router and `open-windows.ts` rows). No user guides
change (no UI text or behavior the user reads).

## Concerns

1. **`refreshBoardTrees` gains the ready check.** Today it requests every normal window, including one that is still
   loading; `requestRenderer` then awaits that window's `whenReady`, so a stuck load delays (or hangs) the whole refresh
   and its returned count. A loading window builds its trees fresh when it starts, so skipping it loses nothing.
   Recommendation: **yes, `readyOnly: true`** (this is the BRT-5 point). The returned count excludes skipped windows.
2. **`getLastFocusedNormalRenderer` re-expressed.** When the most recently focused normal window is not ready or already
   closed, the old code fell back to `isFocused()` (usually nothing, so `openInBrowserTab` created a new window although
   others existed); the new code uses the next most recent ready normal window. Recommendation: **accept**; a ready
   window is the better target and the "nothing ever focused" case still falls back to `isFocused()` and then
   `undefined` exactly as before.
3. **`moveTop` in `focus()`** (decided above): yes. If the live check shows an unwanted raise for the tray path on
   Windows, the fallback is to pass nothing new: revert the one line, since `openInBrowserTab` is then the only loser.
4. **Focus history starts at window creation.** Previously the router's rank began when the router module loaded; now
   earlier focus events count. It cannot change the order among windows focused after load, which is all the old
   history held. Recommendation: accept.
5. **`byRecentFocus` / `liveRenderers` return value order** relies on `Array.prototype.sort` being stable (guaranteed
   since ES2019, Node 12+). Registry order is the tie-break for never-focused windows. Recommendation: fine; the
   comment on the method states it.
6. **API surface (guardrail 4/8).** Five new members on `openWindows` (`focusRank`, `byRecentFocus`, `liveRenderers`,
   `readyWindowFor`, `reveal`), each with at least one caller after this task (`focusRank`: router and
   `getLastFocusedNormalRenderer`; `byRecentFocus`: `liveRenderers` and `getLastFocusedNormalRenderer`; `liveRenderers`:
   refresh-tree, audio-service, supervisor, adapter; `readyWindowFor`: router, capability router; `reveal`: capability
   router, session service). `getNormalRendererByWindowId` is removed.
7. **Board-mode windows hidden or minimized.** `focus()` shows and restores a board-mode window the same as a normal one
   (the router's old reveal did too). The board window's `canQuit`/hide behavior is not touched.
8. **No `window.persephone` change**, so no `BOARD_BRIDGE_VERSION` bump. No persisted format changes (EPIC-245
   invariants 4 and 6).
9. **Out of scope** (do not touch): `dispatchLaunchInputs` / `handleSecondInstance` (US-2380); `ensureVisiblePosition`
   and `saveWindowSize` (US-2381 moves them to a geometry collaborator, so `focus()` keeps calling
   `this.ensureVisiblePosition` for now); tray policy and `setCanQuit` (PLT-4).

## Acceptance criteria

- [x] `OpenWindow.focus()` shows if hidden, restores if minimized, re-fits to the display (Windows), `moveTop()`s, focuses.
- [x] `grep -rn "focusOrder\|focusSequence\|lastFocusedNormalWindow" src/main` finds nothing outside `window-focus-history.ts` naming.
- [x] No module other than `open-window.ts` calls `restore`/`show`/`moveTop`/`focus` on an **app** window to reveal it
  (`BrowserSessionWindow.showWindow`, tray `makeVisible`/`showWindows`/`hideWindows`, first-show in the `OpenWindow`
  constructor and `desktop-placement.ts` guards are the documented exceptions).
- [x] `board-link-window-router.ts` has no `reveal`, no focus map, no `BrowserWindow` import; routing order and sort
  tie-breaks are unchanged (rank desc, `windowId` asc, `pageId` asc).
- [x] `BrowserSessionService.openInBrowserTab` ends with `openWindows.reveal(target)`.
- [x] `refresh-tree.ts`, `audio-service.ts`, `module-service-supervisor.ts` (`isRendererReady`) and
  `board-settings-adapter.ts` (`reinstall`) use `openWindows.liveRenderers(...)` with the options in the sweep table.
- [x] `getNormalRendererByWindowId` removed; `getLastFocusedNormalRenderer` expressed on the focus history.
- [x] `npm run typecheck` and `npm run lint` pass (import-zone rules included).
- [ ] Live checks below pass.

### Live checks (owner runs; one at a time, a dev Persephone only)

1. **Link-handler open into a minimized board window.** Board A declares a `linkHandlers` scheme and is open in a
   board-mode window (and optionally a second normal window). Minimize the board window, then click a link of that
   scheme in a normal window. The board window restores, comes to the front and focuses; the link opens in it. Repeat
   with the board window moved partly off-screen (it is pulled back on screen). Repeat with two windows showing the
   board: the more recently focused one wins (focus window 1, then window 2, then click from a third window: window 2).
2. **Browser-session "open in browser tab" while the target window is minimized.** Open a board browser session, minimize
   the Persephone window, call `openInBrowserTab`. A browser tab with the session URL appears; the window restores
   and comes to the front above other applications.
3. **Board tree refresh across two windows.** Open the same board tree in two normal windows, change a file on disk
   from the board, call `refreshTree`. Both windows refresh; a third window that is still loading (open one and call
   immediately) does not delay the answer.
4. Smoke: second `persephone.exe file.txt` launch focuses the existing window; tray click shows it; a board launched
   twice focuses its existing window.

## Files changed

| File | Change |
|------|--------|
| `src/main/window-focus-history.ts` | New: `WindowFocusHistory` (`track`, `rank`) |
| `src/main/open-window.ts` | `focus()` adds `moveTop()` and a doc comment |
| `src/main/open-windows.ts` | Use `WindowFocusHistory`; add `focusRank`, `byRecentFocus`, `liveRenderers`, `readyWindowFor`, `reveal`; re-express `getLastFocusedNormalRenderer`; drop `lastFocusedNormalWindow` and `getNormalRendererByWindowId` |
| `src/main/board-link-window-router.ts` | Drop focus map, constructor subscription, `reveal`, `BrowserWindow` import; sort and `windowIdOf` use `openWindows` |
| `src/main/capability-router.ts` | `openWindows.reveal(target)` (skip when target is the caller); `readyWindowFor` for the caller readiness check |
| `src/main/browser-session/BrowserSessionService.ts` | `openInBrowserTab` ends with `openWindows.reveal(target)`; drop `BrowserWindow` import |
| `src/main/board-host/rpc/refresh-tree.ts` | `liveRenderers({ includeBoardMode: false, readyOnly: true })` |
| `src/main/audio-service.ts` | Two broadcasts use `liveRenderers({ includeBoardMode: false, readyOnly: false })` |
| `src/main/module-service-supervisor.ts` | `isRendererReady` uses `liveRenderers({ includeBoardMode: false, readyOnly: true })` |
| `src/main/module-service/board-settings-adapter.ts` | `reinstall` `others` uses `liveRenderers({ includeBoardMode: true, readyOnly: false })` |

## Files that need NO change

- `src/main/browser-session/BrowserSessionWindow.ts` (`showWindow` owns a window outside `openWindows`).
- `src/main/test-mode/desktop-placement.ts` (already stubs `moveTop`, `focus`, `show`, `restore`), `src/main/test-mode/TestModeLog.ts` (keeps `subscribeWindowCreated`).
- `src/main/renderer-rpc.ts`, `src/main/mcp/tools/call-tools.ts`, `src/main/mcp/ai-vision/main-root.ts`, `selectBoardSettingsRenderer` in `module-service-supervisor.ts` (different rules, see the sweep).
- `src/main/window-platform-policy.ts`, `src/main/e-store.ts`, `openWindows.json` handling, `window-states.ts`, `window-names.ts`.
- `src/shared/**`, `src/ipc/**`, `src/renderer/**`, `BOARD_BRIDGE_VERSION` (no `window.persephone` change).
- Launch dispatch (`handleSecondInstance`, `dispatchLaunchInputs`, `dispatchNormalInputs`) and tray code (`setCanQuit`, `hideWindows`, `showWindows`, `makeVisible`).
