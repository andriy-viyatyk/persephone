# US-2375: Page move out of `board-host/`; small board predicates

**Epic:** [EPIC-243](../../epics/EPIC-243.md) · **Findings:** BRT-6, BRT-10 ([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) ·
**Roadmap:** item 3.1 of the [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (guardrails 3 "god files only
shrink", 4 "plans name the owner", 5 "fix import direction", 6 "bridge bump" apply) · **Runs after:** US-2371..US-2374 (last task of the epic).

## Goal

The generic cross-window page move lives in `src/main/page-move.ts` (a window concern, found where someone looks for it), with only
the board owner hand-off left in `board-host/`; and four small duplicated board rules each get one named owner: the "plain board
page" predicate, the handler-link option set, the session-profile -> browser-options mapping, and (dead code) the notification
focus `.then`. No behaviour change. Nothing board-facing changes, so **`BOARD_BRIDGE_VERSION` does NOT bump**.

## Background

### Current state (verified in code, 2026-12-11)

**BRT-6 — page move.**

- `src/main/board-host/BoardPageMove.ts` (67 lines): class `BoardPageMove` with arrow property `movePageToWindow(sourceWindowIndex,
  targetWindowIndex, page, targetPageId?, dropPosition?)` and singleton `boardPageMove`; module function `boardOwnerIds(page)`
  (`page.editors.filter(isBoardEditorId(editor.editorId)).map(editor.id)`, not exported).
- Only caller: `src/main/drag-model.ts:2,24` (grep `boardPageMove|movePageToWindow|BoardPageMove` over `src` finds nothing else). `DragModel`
  is fed by `ipc/main/window-handlers.ts` (`addDragEvent`), which the tab drag/drop, the tab context-menu "Open in New Window"
  (`PageTabView.ts:646`) and `GlobalEventService` all use: every page kind goes through this one function.
- Order inside (must stay exactly): (1) find source window, return if none; (2) `boardOwnerLifetime.beginTransfer(boardOwnerIds(page),
  sourceWebContentsId)`, return if `null` (an owner already moving); (3) `eMovePageOut` to the source; (4) find / create / focus the target
  window; (5) `requestRenderer("movePageIn", { page, targetPageId }, { windowIndex }, RENDERER_REQUEST_NO_TIMEOUT, transfer.signal)`: the 30 s
  transfer deadline (`BOARD_OWNER_MOVE_TIMEOUT_MS` in `BoardOwnerLifetime.ts`) covers target readiness, the request has no timeout of its
  own; (6) on a falsy result or destroyed target, `transfer.fail()`; (7) `ensureHostWired(targetContents)` **before** (8)
  `transfer.confirm(targetContents.id, restoredOwnerIds)`; any throw -> `console.warn` + `transfer.fail()`.
- Imports today: `shared/persistence`, `shared/board/board-editor-id`, `shared/utils` (`errMessage`), `../board-bridge` (`ensureHostWired`,
  a thin export at `board-bridge.ts:76` over `boardConnections.ensureHostWired`), `../open-windows`, `../renderer-rpc`,
  `./BoardOwnerLifetime`. `src/main/page-move.ts` does not exist. `eslint.config.mjs` has no import zone targeting `src/main/*` files other
  than `main/git` (`mainGitZone`), so a new top-level main module importing `board-host/` and `board-bridge` is allowed; no cycle is
  created (the same imports already worked from `board-host/`, and `drag-model.ts` is imported only by `ipc/main/window-handlers.ts`).
- `open-windows.ts` stays untouched (god file, guardrail 3).

**BRT-10a — "plain board page"** (`state.boardRoot` set, no file, no folder). A file is `currentFilePath()` = `state.filePath ??
state.sourceLink?.filePath`; a folder is `state.folderPath`. Spellings:

| Where | Spelling | Meaning |
|---|---|---|
| `editors/board/model/BoardPageTitle.ts` `refreshCurrent` (l.20), `set` (l.27), `refresh` (l.49) | `!state.boardRoot \|\| this.options.currentFilePath() \|\| state.folderPath` (early return) | not plain |
| `editors/board/BoardEditorModel.ts` `editorId` getter (l.168) | `root && (this.currentFilePath() \|\| this.state.get().folderPath) ? boardEditorId(root) : EditorId.boardView` | has root and is not plain |
| `BoardEditorModel.restore` (l.740) | `if (this.currentFilePath() \|\| this.state.get().folderPath) this.pageTitle.discardOverride()` | not plain (root known set) |
| `BoardEditorModel.initFromBoardRoot` (l.702, 710) | `if (filePath \|\| folderPath) delete s.boardPageTitle` / `if (!filePath && !folderPath) void this.pageTitle.refresh(...)` | plain, from the **arguments** |
| `editors/board/board-tab-title.ts` (l.32-33, l.38) | `!boardModel.filePath && !boardModel.folderAnchor` (model, `folderAnchor` = `folderPath`) / `!state.filePath && !state.folderPath` (persisted state) | plain, two shapes |

The roadmap names `BoardPageTitle.ts:20,27,48` and `BoardEditorModel.ts:702,740`; the other spellings (l.168, l.710, `board-tab-title.ts`)
were found by this investigation and belong to the same rule.

**BRT-10b — handler links.** `src/renderer/api/boards/board-host-rpc.ts`, `registerBoardHostRpc` -> `openRawLink` handler: `handlerLink =
isAcceptedBoardLinkHandler(target)` is applied in three ternaries (`editor` l.202, `reuseKey` l.205, `inPlace` l.209). The
`params.inPlace` type check (l.206-208) runs **before** `inPlace` is computed and throws even for a handler link; that must stay. Built-in
schemes: the literal `["file", "http", "https", "mailto"]` in `isAllowedBoardLinkTarget` (l.76). No named owner exists: grep finds
`HARD_RESERVED_SCHEMES` in `content/scheme-registry.ts` (`http https file data blob mneme` + `persephone-*`: a *claim-refusal* list, different
semantic and contents, includes `data`/`blob`/`mneme` and lacks `mailto`), `EXTERNAL_SCHEMES` in `src/main/site-permission-store.ts`
(`http https mailto tel`, main-process site permissions) and the markdown sanitizer list. None is "schemes any board may open".
**Decision:** do not reuse any of them (different meanings, and merging would change behaviour); name the list as a local constant
`BOARD_OPENABLE_SCHEMES` next to `isAllowedBoardLinkTarget` with a one-line comment. Owner stays `board-host-rpc.ts` because this is the
board-bridge allow rule for `openRawLink`, the only reader.

**BRT-10c — session profile -> browser options.**

- `src/renderer/api/browser-sessions/session-rpc.ts` `openBrowserTab(url, profile)` (normal window, handler of
  `browserSessionOpenBrowserTab`): `kind === "profile"` -> `profileName = profile.name ?? (settings.get("browser-default-profile") ||
  undefined)`, `pages.openUrlInBrowserTab(url, profileName ? { profileName } : undefined)`, `sameProfile: true`; else
  `pages.showBrowserPage(kind === "private" ? { incognito: true, url } : { tor: true, url })`, `sameProfile: false`. **No unknown-profile check.**
- `src/renderer/editors/browser/session/open-session-page.ts` `browserOptions(profile, url): BrowserNewOptions` (session window, used by
  `openSessionPage`): same mapping plus `if (profile.name !== undefined && !browserProfiles.list().some(e => e.name === profile.name))
  throw codedError("profile-unknown", ...)`.
- Zones: `eslint.config.mjs` forbids only `api/` -> `editors/board/` (`apiBoardZone`, `capabilitiesBoardZone`), not `api/` -> `editors/browser/`;
  `session-rpc.ts` already reaches `editors/browser/session/*` with `await import(...)` (lazy chunks, the pattern for this folder). The new
  helper needs only `api/browser-profiles`, `api/settings`, `shared/*` and a **type-only** `BrowserNewOptions`, so no new zone issue.
- The session window validates the profile at session open (`openSessionPage` throws `profile-unknown`, which fails the session open), so by
  "Open in browser tab" time the profile was valid at open. The only case the missing check matters: the profile was deleted while the
  session was running.

**Dead code.** `src/renderer/editors/board/frame/board-notification-focus.ts` `BoardNotificationFocus.present` (l.35-37) still has
`void this.model.target.switchTab(this.session.tabId).then((): void => { if (!this.isCurrent(generation, frame)) return; }, (): undefined => undefined);`
The fulfilment callback does nothing; the second callback only swallows rejection.

### Plan against upcoming tasks (flagged lines)

- **US-2372** (`BoardConnectionScope` / `BoardOwnerScope`) may change how `ensureHostWired` is exported from `src/main/board-bridge.ts` and the
  shape of `BoardOwnerLifetime`. Plan below imports `ensureHostWired` from `./board-bridge` and `boardOwnerLifetime`/`BoardOwnerTransfer` from
  `./board-host/BoardOwnerLifetime`. **Re-grep both import lines before editing**; if `ensureHostWired` moved (e.g. onto `boardBridge` or
  `boardConnections`), keep the call between `requestRenderer` and `transfer.confirm` and use the new export. If `beginTransfer` was renamed
  or now returns a handle from `BoardOwnerScope`, keep the same three calls (`signal`, `fail`, `confirm`).
- **US-2373** (id vocabulary) renames `boardId` -> `frameSessionId` etc.; its `BoardOwnerId` alias would type `boardOwnerIds`' result and the
  `restoredOwnerIds` set. This task's code uses owner ids only as `string[]`; if the alias exists, annotate `boardOwnerIds(): BoardOwnerId[]`.
  The `params.boardId` read in `board-host-rpc.ts` (`handleBoardThemes`) is not touched here. If `board-host-rpc.ts` line numbers moved, find
  the `openRawLink` handler by symbol.
- **US-2374** touches `module-service/board-settings-adapter.ts`, `board-service-vars.ts`, `board-vars-bridge.ts`: disjoint from this task.
- BRT-5 (window choice, reveal, focus order, epic 3.3): **not touched**. The target-window `findWindowDataByIndex` / `createWindow` / `focus()`
  lines in the move are moved verbatim.

## Implementation plan

### Part 1: BRT-6 — page move

Owner of the rule: **new `src/main/page-move.ts`** (the cross-window move of a page, any kind). Reuses `openWindows`, `requestRenderer`, and
board-host's `boardOwnerLifetime`. The board-specific half, `boardOwnerIds(page)`, stays in board-host: exported from
`src/main/board-host/BoardOwnerLifetime.ts` (it is the owner-id vocabulary of that module, and it depends on `isBoardEditorId`).

- [ ] **1.1 `src/main/board-host/BoardOwnerLifetime.ts`:** add imports `import type { PageDescriptor } from "../../shared/persistence";` and
  `import { isBoardEditorId } from "../../shared/board/board-editor-id";` and an exported function above the class:

  ```ts
  /**
   * Every board owner of the page moves, so its lifetime (busy jobs, page-owned channel sessions) is not
   * released by the source's disposal. The descriptor lists them, busy hidden handles included.
   */
  export function boardOwnerIds(page: PageDescriptor): string[] {
      return page.editors.filter((editor) => isBoardEditorId(editor.editorId)).map((editor) => editor.id);
  }
  ```

  (Verbatim body and comment from `BoardPageMove.ts`.)
- [ ] **1.2 Create `src/main/page-move.ts`.** Plain function (no class, no singleton; one user):

  ```ts
  import type { PageDescriptor } from "../shared/persistence";
  import { errMessage } from "../shared/utils";
  import { ensureHostWired } from "./board-bridge";
  import { boardOwnerIds, boardOwnerLifetime } from "./board-host/BoardOwnerLifetime";
  import { openWindows } from "./open-windows";
  import { RENDERER_REQUEST_NO_TIMEOUT, requestRenderer } from "./renderer-rpc";

  /** Moves a page between windows; its board owners are handed from the source to the target. */
  export async function movePageToWindow(
      sourceWindowIndex: number,
      targetWindowIndex: number | undefined,
      page: PageDescriptor,
      targetPageId?: string,
      dropPosition?: { x: number; y: number },
  ): Promise<void> {
      /* body: identical to BoardPageMove.movePageToWindow, same statement order and comments */
  }
  ```

  Keep **every** comment ("Owners are marked before the source gives the page up...", "The lifetime deadline covers target readiness...",
  "A hidden handle may never mount a board there, so wire the host for its window loss."). Keep the order: `beginTransfer` -> `eMovePageOut` ->
  window find/create/focus -> `requestRenderer(... RENDERER_REQUEST_NO_TIMEOUT, transfer.signal)` -> null/destroyed check -> `ensureHostWired` ->
  `confirm`; catch -> `console.warn("Page move failed:", errMessage(error))` + `fail()`. Check that `boardOwnerLifetime` is exported by
  `BoardOwnerLifetime.ts` as the singleton the old file imported (it is: `import { boardOwnerLifetime } from "./BoardOwnerLifetime"`).
- [ ] **1.3 `src/main/drag-model.ts`:** `import { boardPageMove } from "./board-host/BoardPageMove";` -> `import { movePageToWindow } from "./page-move";`
  and `boardPageMove.movePageToWindow(` -> `movePageToWindow(`.
- [ ] **1.4 Delete `src/main/board-host/BoardPageMove.ts`** (nothing left).
- [ ] **1.5 Docs** (the task's `/document` step also covers these; list for the implementer): `doc/architecture/folder-structure.md` (~l.1305: remove the
  `BoardPageMove.ts` row from the `board-host/` tree and add `page-move.ts` to the `main/` listing), `doc/architecture/key-files.md` (~l.877: row now
  lists only `BoardOwnerLifetime.ts`; add a row "Cross-window page move" -> `/src/main/page-move.ts`), `doc/architecture/pages-architecture.md`
  (~l.509: `calls movePageToWindow() in open-windows.ts` is stale; point to `page-move.ts`), `doc/architecture/overview.md` (~l.742: the sentence
  listing main-side owners mentions the page move; fix if it names `BoardPageMove`; grep `BoardPageMove` once more).
- [ ] **1.6 Verify no cycle / zone break:** `npm run lint` (import zones) and `npm run typecheck`. `page-move.ts` -> `board-bridge.ts` ->
  `board-host/*` and `page-move.ts` -> `open-windows.ts` are the same edges the old file had; `drag-model.ts` -> `page-move.ts` is new but
  `drag-model` has no importers besides `ipc/main/window-handlers.ts`.

### Part 2: BRT-10a — one "plain board page" predicate

Owner: new tiny module **`src/renderer/editors/board/board-page-source.ts`** (pure function over the three facts; no dependency on the model,
so `board-tab-title.ts`, which is imported by the startup `tab-title-registry.ts`, does not pull in `BoardPageTitle`'s manifest I/O).

```ts
/** A "plain" board page runs a board folder only: no hosted file and no claimed folder. */
// Review change: the predicate leaves the board-root check to its callers (they all test the root already), so every call site is equivalent by construction.
export function isPlainBoardPage(source: { filePath?: string; folderPath?: string }): boolean {
    return !source.filePath && !source.folderPath;
}
```

- [ ] **2.1 `BoardEditorModel.ts`:** add a getter next to `currentFilePath()`:

  ```ts
  /** True for a board page with no hosted file and no claimed folder (titled by the manifest name). */
  get isPlainBoardPage(): boolean {
      const s = this.state.get();
      return isPlainBoardPage({ filePath: this.currentFilePath(), folderPath: s.folderPath });
  }
  ```
  - `editorId` getter (l.166-170): `const root = this.state.get().boardRoot; return root && !this.isPlainBoardPage ? boardEditorId(root) : EditorId.boardView;`
    (equivalent: `root && (file || folder)` == `root && !(root && !file && !folder)`). **Check before editing** that the getter is not called
    during `super()` construction (it only reads `this.state`, which exists then; if `this.state` could be unset at that time, keep the old
    expression and say so in the task notes).
  - `restore` (l.740): `if (!this.isPlainBoardPage) this.pageTitle.discardOverride();`. `restoredRoot` is non-empty here (`restore` threw on `!s.boardRoot`
    at l.720; l.737 assigns `matchingEntry.boardRoot`, a registered root), so the `boardRoot` conjunct does not change the branch.
  - `initFromBoardRoot` (l.702, 710): use the **arguments**, not the state, because on the switch path `state.sourceLink` may be written after
    this call (`editor-switch-strategies.ts:68`), so `currentFilePath()` is not yet the same fact: `const plain = isPlainBoardPage({
    filePath, folderPath });` computed once before `this.state.update`; l.702 `if (!plain) delete s.boardPageTitle;` l.710 `if (plain) void this.pageTitle.refresh(boardRoot, name);`
    (`boardRoot` is a non-empty string argument, so `plain` equals the old `!filePath && !folderPath`; if a caller could pass `""`, the
    old branch would have refreshed and the new would not: callers in `editors/board/index.ts:108,114,133` pass a resolved root).
- [ ] **2.2 `model/BoardPageTitle.ts`:** replace the `currentFilePath: () => string | undefined` option with `isPlainBoardPage: () => boolean` (the
  model passes `() => this.isPlainBoardPage` in the constructor at l.225-230). The three early returns become
  `if (!this.options.isPlainBoardPage()) return;` (`refreshCurrent`, `set`; they still read `state.boardRoot` afterwards, so keep a narrowing
  `const root = state.boardRoot; if (!root || !this.options.isPlainBoardPage()) return;` where the old code used `state.boardRoot` right after),
  and in `refresh`: `if (state.boardRoot !== boardRoot || !this.options.isPlainBoardPage()) return;`. `currentFilePath` was used only in these
  three places (verified by grep), so the option goes away.
- [ ] **2.3 `board-tab-title.ts`:** use the function for both shapes. Tab context: `boardModel && isPlainBoardPage({ boardRoot: boardModel.boardRoot, filePath:
  boardModel.filePath, folderPath: boardModel.folderAnchor }) && editorStateTitle === boardModel.displayNameEnglish ? boardModel.boardRoot : undefined`.
  Sidebar: `const candidateRoot = state.editor === EditorId.boardView && isPlainBoardPage(state) ? state.boardRoot : undefined;`
  (`BoardTabTitleState` has `boardRoot`, `filePath`, `folderPath`, so it satisfies the parameter shape). Behaviour is identical: both old
  conditions end in `boardRoot` (undefined root -> undefined result either way).

### Part 3: BRT-10b — handler-link options and the built-in scheme list

Owner: `src/renderer/api/boards/board-host-rpc.ts` (the only reader). Reuses `isAcceptedBoardLinkHandler` from `content/scheme-registry.ts`.

- [ ] **3.1** Replace the three ternaries with one object, keeping the inPlace validation where it is (before the value is used, throwing for
  handler links too):

  Before:
  ```ts
  const handlerLink = isAcceptedBoardLinkHandler(target);
  // A handler link focuses its claiming board; it never redirects or replaces the calling page.
  const editor = !handlerLink && typeof params.editor === "string" ? params.editor : undefined;
  const revealLine = ...; const highlightText = ...;
  const reuseKey = !handlerLink && typeof params.reuseKey === "string" ? params.reuseKey : undefined;
  if (params.inPlace !== undefined && typeof params.inPlace !== "boolean") { throw ... }
  const inPlace = !handlerLink && params.inPlace === true;
  ```
  After:
  ```ts
  const revealLine = ...; const highlightText = ...;
  if (params.inPlace !== undefined && typeof params.inPlace !== "boolean") { throw new Error("Invalid board openRawLink inPlace option."); }
  // A handler link focuses its claiming board; it never redirects or replaces the calling page.
  const { editor, reuseKey, inPlace } = isAcceptedBoardLinkHandler(target)
      ? { editor: undefined, reuseKey: undefined, inPlace: false }
      : {
          editor: typeof params.editor === "string" ? params.editor : undefined,
          reuseKey: typeof params.reuseKey === "string" ? params.reuseKey : undefined,
          inPlace: params.inPlace === true,
      };
  ```
  Types: give the object a local interface (`{ editor: string | undefined; reuseKey: string | undefined; inPlace: boolean }`) or a `const` with an
  explicit annotation so both branches unify. The rest of the handler (`isAllowedBoardLinkTarget`, `page`, image/data and reuseKey branches, `createLinkData`)
  is unchanged. Note `isAcceptedBoardLinkHandler` is now evaluated after the `inPlace` throw; it is a pure registry read, so order is not observable.
- [ ] **3.2** Name the built-in list: above `isAllowedBoardLinkTarget` add
  `/** Schemes any board may open without owning them (links to the outside world and local files). */ const BOARD_OPENABLE_SCHEMES = ["file", "http", "https", "mailto"];`
  and use `BOARD_OPENABLE_SCHEMES.includes(scheme)` at l.76. It stays here: no existing owner has these semantics (see Background).

### Part 4: BRT-10c — `sessionBrowserOptions(profile, url)`

Owner: new **`src/renderer/api/browser-sessions/session-browser-options.ts`** (next to `session-rpc.ts`; it needs only `api/` modules, so both callers import it statically; moved there from `editors/browser/session/` at review). Reuses
`browserProfiles`, `settings`, `codedError`.

```ts
import { codedError } from "../../../../shared/coded-error";
import type { BrowserSessionProfile } from "../../../../shared/browser-session/browser-session-types";
import { browserProfiles } from "../../../api/browser-profiles";
import { settings } from "../../../api/settings";
import type { BrowserNewOptions } from "../BrowserEditor";

/** The browser page options for a board browser session profile; an unknown named profile is refused. */
export function sessionBrowserOptions(profile: BrowserSessionProfile, url: string): BrowserNewOptions {
    if (profile.kind === "private") return { incognito: true, url };
    if (profile.kind === "tor") return { tor: true, url };
    if (profile.name !== undefined && !browserProfiles.list().some((entry) => entry.name === profile.name)) {
        throw codedError("profile-unknown", `Unknown browser profile "${profile.name}".`);
    }
    const name = profile.name ?? (settings.get("browser-default-profile") || undefined);
    return { url, ...(name ? { profileName: name } : {}) };
}
```

(`import type` of `BrowserNewOptions` is erased, so the helper does not load the browser chunk.)

- [ ] **4.1 `open-session-page.ts`:** delete local `browserOptions`, import `sessionBrowserOptions` from `../../../api/browser-sessions/session-browser-options`, call
  `const options = sessionBrowserOptions(profile, url);`; drop now-unused imports (`browserProfiles`, `settings`, `BrowserNewOptions` type; keep
  `codedError` which is still used for `method-not-found` etc., and `BrowserEditor`).
- [ ] **4.2 `api/browser-sessions/session-rpc.ts`:** `openBrowserTab` becomes
  ```ts
  async function openBrowserTab(url, profile) {
      import { sessionBrowserOptions } from "./session-browser-options";   // static: same folder
      const options = sessionBrowserOptions(profile, url);
      if (profile.kind === "profile") {
          const pageId = await pages.openUrlInBrowserTab(url, options.profileName ? { profileName: options.profileName } : undefined);
          return { pageId, sameProfile: true };
      }
      // Private and Tor storage is random per page, so a second page can never share the session's.
      const page = await pages.showBrowserPage(options);
      return { pageId: page?.id, sameProfile: false };
  }
  ```
  Drop the now-unused `settings` import. Lazy `import()` matches the other three handlers in this file (guardrail: editor code stays lazy).
- [ ] **4.3 Unknown-profile behaviour (decision):** the shared helper **throws `profile-unknown` for both callers**. Justification: the safer choice.
  Without the check "Open in browser tab" for a profile deleted during the session opens a tab on a profile the user no longer has (the
  profile storage is recreated implicitly); throwing refuses it with a coded error the board already handles for `open`. The visible behaviour of
  every working case (profile exists, default profile, private, Tor) is identical. Only the deleted-mid-session edge changes, from "silently
  recreate" to "error `profile-unknown`". If the owner prefers zero change, the fallback is a third parameter `{ requireKnownProfile }` set only by
  `openSessionPage`; not recommended (it keeps the duplicated rule alive as a flag). Update the comment in `src/ipc/renderer-rpc.ts:38`
  ("`browserSessionOpenPage` handlers may also fail with profile-unknown and refused") to mention `browserSessionOpenBrowserTab` as well. Check how
  `BrowserSessionService.openInBrowserTab` (main, l.178-196) forwards the error: it `await`s `requestRenderer` and lets it propagate; the rejection
  carries the code through the wire error, as `browserSessionOpenPage` already does. Verify with the live check below.

### Part 5: dead code

- [ ] **5.1 `editors/board/frame/board-notification-focus.ts` `present`:** replace
  ```ts
  void this.model.target.switchTab(this.session.tabId).then((): void => {
      if (!this.isCurrent(generation, frame)) return;
  }, (): undefined => undefined);
  ```
  with `void this.model.target.switchTab(this.session.tabId).catch((): undefined => undefined);` (rejection swallowed, as today). `generation` and `frame`
  stay used by the `isCurrent` check at the top of `present` and in `show`. Confirm `switchTab` returns a real `Promise` (it is chained with
  `.then` today), and that ESLint has no rule against `.catch` with a no-op (it has the same shape as the existing second callback).

### Part 6: verification

- [ ] `npm run typecheck` (strict folders: `src/main` and the renderer folders involved are covered by `scripts/typecheck-strict.mjs`; the new files declare their
  types, no `!`).
- [ ] `npm run lint` (import zones; no `await import()` added to break a cycle).
- [ ] Re-grep `BoardPageMove|boardPageMove` over `src` and `doc/architecture` (expect none after the doc edits).

## Concerns / Open questions

1. **Unknown profile on "Open in browser tab"** (Part 4.3): decided to throw for both callers; one deliberate edge-case behaviour change
   (profile deleted while a session runs). Flagged for the owner; fallback described above. This is the only behaviour delta in the task.
2. `initFromBoardRoot` keeps argument-based evaluation (Part 2.1): using the state-based getter there could differ when `sourceLink.filePath` is
   written after the call (switch path). The predicate is shared, the facts it is fed are the arguments there.
3. Depending on US-2372's outcome, the `ensureHostWired` import or the `beginTransfer` handle may have changed; Part 1 lists what to keep.
4. BOARD_BRIDGE_VERSION: **no bump**. No `window.persephone` surface, board-visible error code or message changes (the `profile-unknown`
   code already exists in `shared/board/board-browser-session-api.ts:27`; "Open in browser tab" already can return coded errors).

## Acceptance criteria

- `npm run typecheck` and `npm run lint` pass; `src/main/board-host/BoardPageMove.ts` is gone; `movePageToWindow` is exported from `src/main/page-move.ts`
  and is the only thing `drag-model.ts` calls; `open-windows.ts` unchanged.
- Page-move order unchanged (owners marked before `eMovePageOut`; target host wired before `confirm`; no request timeout of its own).
- One predicate `isPlainBoardPage` is the only spelling of "board root, no file, no folder" in `BoardEditorModel.ts`, `BoardPageTitle.ts`, `board-tab-title.ts`;
  one options object for handler links in `openRawLink`; one `sessionBrowserOptions` used by `session-rpc.ts` and `open-session-page.ts`;
  `BoardNotificationFocus.present` has no empty `.then`.
- Live checks (Persephone via MCP; follow the memory notes: stop the dev instance before any VM test, active page for measurements):
  1. Drag a normal text page to another window and use tab menu "Open in New Window": the page arrives, the source drops it.
  2. Same for a board page with a running job (a board job that survives): the job keeps running after the move; the owner is not released at the source.
  3. A plain board page (opened from the Boards panel) shows the manifest `name` as tab title; after a rename in the manifest it refreshes; a board
     opened on a file or a claimed folder keeps the file/folder name; its restored plain-board title override is discarded; its `editorId` is
     `board-editor:<root>`.
  4. A board link-handler link (`lhdb://...`) focuses the claiming board; a link with `editor`/`reuseKey`/`inPlace` options from a non-handler target still
     behaves (reuse key reuses the run page, `inPlace` replaces the calling page); a non-boolean `inPlace` still throws even for a handler link.
  5. A board browser session ("Open in browser tab"): profile, private and Tor sessions open the right tab; the board `open` of an unknown profile name
     still fails with `profile-unknown`.
- UI tests (`npm run test:ui`, `integration-test/`): run `tests/boards/extensions/link-handlers.test.mjs` (handler-link routing and options:
  "a link focuses the board page that is open in another window", "the caller window wins...", "pages.openUrl rejects ..."), `tests/boards/lifecycle/lifecycle.test.mjs`
  (board windows, plain board page open/rename), `tests/boards/bridge/bridge.test.mjs`, `tests/shell/tabs/tabs.test.mjs` (tab title / tab menu),
  and `tests/browser/profiles/profiles.test.mjs` (profile handling). There is **no existing UI test** for the cross-window page move or for the board browser
  session "Open in browser tab"; per project policy (no unit tests; UI suite only) none is added by this task, the live checks above cover them.

## Files Changed

| File | Change |
|---|---|
| `src/main/page-move.ts` | **new**: `movePageToWindow` (moved from `BoardPageMove.ts`, same order) |
| `src/main/board-host/BoardPageMove.ts` | **deleted** |
| `src/main/board-host/BoardOwnerLifetime.ts` | export `boardOwnerIds(page)` (+ 2 imports) |
| `src/main/drag-model.ts` | import and call `movePageToWindow` |
| `src/renderer/editors/board/board-page-source.ts` | **new**: `isPlainBoardPage(source)` |
| `src/renderer/editors/board/BoardEditorModel.ts` | `isPlainBoardPage` getter; `editorId`, `restore`, `initFromBoardRoot` use the predicate; pass `isPlainBoardPage` to `BoardPageTitle` |
| `src/renderer/editors/board/model/BoardPageTitle.ts` | option `currentFilePath` -> `isPlainBoardPage`; three early returns |
| `src/renderer/editors/board/board-tab-title.ts` | use `isPlainBoardPage` in both contexts |
| `src/renderer/api/boards/board-host-rpc.ts` | one handler-link options object; named `BOARD_OPENABLE_SCHEMES` |
| `src/renderer/api/browser-sessions/session-browser-options.ts` | **new**: `sessionBrowserOptions(profile, url)` |
| `src/renderer/editors/browser/session/open-session-page.ts` | use the helper; drop local `browserOptions` and unused imports |
| `src/renderer/api/browser-sessions/session-rpc.ts` | `openBrowserTab` uses the helper via dynamic import; drop `settings` import |
| `src/ipc/renderer-rpc.ts` | comment at ~l.38: `profile-unknown` also from `browserSessionOpenBrowserTab` |
| `src/renderer/editors/board/frame/board-notification-focus.ts` | remove the dead `.then` |
| `doc/architecture/folder-structure.md`, `key-files.md`, `pages-architecture.md`, `overview.md` | pointers to `page-move.ts` (completion `/document` step) |

## Files that need NO change

- `src/main/open-windows.ts` (god file, guardrail 3; `findWindowDataByIndex`, `createWindow` used as before), `src/main/renderer-rpc.ts`, `src/ipc/main/window-handlers.ts`
  (still calls `dragModel.addDragEvent`), `src/renderer/ui/tabs/PageTabView.ts`, `src/renderer/api/pages/PagesLifecycleModel.ts` (`movePageIn` side), `src/renderer/api/internal/RendererEventsService.ts`.
- `src/main/board-bridge.ts`, `src/main/board-host/BoardBridgeConnections.ts` (`ensureHostWired` as is; see US-2372 note); the rest of `BoardOwnerLifetime.ts` (transfer logic, 30 s deadline).
- `src/shared/board/board-editor-id.ts`, `src/shared/persistence.ts`.
- `src/renderer/content/scheme-registry.ts` (`HARD_RESERVED_SCHEMES` is a different rule), `src/main/site-permission-store.ts` (`EXTERNAL_SCHEMES`), markdown sanitizer list.
- `src/main/browser-session/BrowserSessionService.ts` (forwards the renderer's result/error as before), `src/shared/browser-session/browser-session-types.ts`, `src/shared/board/board-browser-session-api.ts`.
- `editors/board/editor-switch-strategies.ts`, `editors/board/index.ts` (callers of `initFromBoardRoot`; signature unchanged), `tab-title-registry.ts`.
- `BOARD_BRIDGE_VERSION` and its history: no bump (nothing board-facing changes).
