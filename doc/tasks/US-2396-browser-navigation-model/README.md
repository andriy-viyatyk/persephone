# US-2396: Browser navigation model

**Epic:** [EPIC-247: Browser editor collaborators](../../epics/EPIC-247.md)
**Finding:** BRW-10 ([area report 04](../../reviews/refactoring-2026-12/04-browser.md))
**Status:** Planned (last task of the epic; runs after US-2394 and US-2395)

## Goal

Move the address-resolution, search-engine, navigation and navigation-history code out of `BrowserEditor` into one
collaborator, `BrowserNavigationModel`, reached as `editor.navigation`. `BrowserEditor` then composes collaborators
instead of running the address bar, and ends clearly smaller. No behaviour, persisted-state shape, setting key or
script/agent contract changes.

## Background

### What `BrowserEditor.ts` holds today (577 lines; search by symbol, line numbers drift)

Nine members plus one getter form the navigation and address model (about 165 lines):

| Member | What it does |
|--------|--------------|
| `getSearchEngine()` | `SEARCH_ENGINES.find(id === state.searchEngineId) \|\| SEARCH_ENGINES[0]` |
| `get searchEngineSettingKey` (private) | `browser-private-search-engine` for incognito/Tor (`isPrivateBrowserSession`), else `browser-search-engine` |
| `applyRememberedSearchEngine()` | reads the per-mode setting into `state.searchEngineId` (called once by `createNew`) |
| `setSearchEngine(engineId)` | writes `state.searchEngineId` and the per-mode setting |
| `switchSearchEngine(engineId)` | `setSearchEngine`, then re-runs the detected/last query on the new engine via `navigate` |
| `navigate(url)` | `resolveAddressInput`, sets the active tab's `homeUrl`, `setFutureUrl` if the tab has no guest, `urlBar.syncFromUrl`, `webview.load` |
| `setFutureUrl(tabId, url)` | writes `tab.url` only while the tab has no guest |
| `commitNavigation(tabId, url, updates)` | the one runtime URL write for an attached guest; syncs the URL bar when the tab is active |
| `resolveAddressInput(url)` | trims; Windows path / UNC to `file:` URL; host:port heuristic; scheme check; bare host gets `https://`; otherwise a search URL, recording `lastSearchQuery` and (non-private only) the search history |
| `goHome()` | `navigate(activeTab.homeUrl)` if set |
| `addNavHistory(tabId, url)` | per-tab `navHistory` (most recent first, de-duplicated, capped at 100) and the hostname into the profile search history (private sessions have none) |

`updateTab` (zoom, title, loading, favicon, audible, muted) and `addTab` are not navigation rules and stay in the
editor. `addTab` stays because it is a tab command that also focuses the URL bar (it delegates to `tabs.addTab`).

State fields stay in `BrowserEditorState` (`src/renderer/editors/browser/browser-state.ts`): `searchEngineId`,
`lastSearchQuery`, per-tab `homeUrl`, `url`, `navHistory`. They are persisted by `getRestoreData` /
`applyRestoreData` in `BrowserEditor` (`searchEngineId`, `lastSearchQuery` and the tabs); the new model only reads and
writes `editor.state`.

### Existing owners (verified)

- `BrowserUrlBarModel.ts` is view-facing: it owns its own `TComponentState<BrowserUrlBarState>` (`urlInput`,
  `suggestionsOpen`, `hoveredIndex`, `searchEntries`), the input DOM ref, the focus scheduler and the key/context-menu
  handlers. It calls `model.navigate`, `model.switchSearchEngine`, `model.setSearchEngine`. It reads
  `searchHistoryManager.forSession` for suggestions only.
- `browser-search-history.ts` owns the per-profile history files (`searchHistoryManager.forSession(state)` returns
  `undefined` for private sessions via `isPrivateBrowserSession`). `search-engines.ts` owns `SEARCH_ENGINES` and
  `detectSearchEngine`. Both stay unchanged and are reused.

### Decision: new `BrowserNavigationModel`, not `BrowserUrlBarModel`

The URL bar model is the view-facing half: its state is the text box, the dropdown and the focus path. The code to
move has no view state and is called from places that have nothing to do with the URL bar: `BrowserWebviewModel`
(`commitNavigation`, `addNavHistory`, `setFutureUrl`), `BrowserShortcutTable` wiring (`goHome`), `BrowserTargetModel`,
`browser-pages.ts`, the script facade, the board page router and the open-action handler. Putting guest-commit and
history code into the URL bar model would make the webview model depend on the view-facing model and grow it past its
one job. A new model with one job (turn an address request into a tab load, and record where the tab went) is the
conservative option, and the dependency direction stays as today: the navigation model calls `urlBar.syncFromUrl`
through the editor; the URL bar calls `navigation.navigate`.

### Callers (all found by grep over `src/`, `integration-test/`, `scripts/`, `assets/`, `doc/`)

Inside `src/renderer/editors/browser/`:

| File | Calls today | After |
|------|-------------|-------|
| `BrowserEditor.ts` `createNew` | `editor.applyRememberedSearchEngine()`, `editor.navigate(url)` | `editor.navigation.applyRememberedSearchEngine()`, `editor.navigation.navigate(url)` |
| `BrowserEditor.ts` constructor, `BrowserShortcutTable` args | `goHome: () => this.goHome()` | `goHome: () => this.navigation.goHome()` |
| `BrowserUrlBarModel.ts` | `model.navigate` (5 sites: Enter on a suggestion, Enter, `handleNavigate`, paste-and-go, `handleSuggestionSelect`), `model.switchSearchEngine`, `model.setSearchEngine` (in `searchEngineMenuItems`) | `model.navigation.navigate`, `model.navigation.switchSearchEngine`, `model.navigation.setSearchEngine` |
| `BrowserWebviewModel.ts` | `applyNavigation`: `model.commitNavigation`, `model.addNavHistory`; `restoreClaimedNavigation`: `model.setFutureUrl` | `model.navigation.commitNavigation`, `.addNavHistory`, `.setFutureUrl` |
| `BrowserToolbarView.ts` (home button, `~line 269`) | `onClick: this.model.goHome` | `onClick: this.model.navigation.goHome` (stays a stable arrow-function member) |
| `BrowserTargetModel.ts` `navigate` | `this.model.navigate(url)` | `this.model.navigation.navigate(url)` |
| `browser-pages.ts` | `startTorNavigation` and `addTabToPage`: `editor.navigate(url)`; `editor.addTab(editor.resolveAddressInput(url) \|\| undefined)` | `editor.navigation.navigate(url)`; `editor.addTab(editor.navigation.resolveAddressInput(url) \|\| undefined)` |
| `BrowserPageLinkOpener.ts` | doc comment only: "use `BrowserEditor.navigate()` / `addTab()`" | update the comment to `navigation.navigate()` |

Outside the folder:

| File | Call | After |
|------|------|-------|
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` `navigate` | `this.model.navigate(url)` inside `automation.runHostOperation` | `this.model.navigation.navigate(url)` |
| `src/renderer/api/boards/board-page-router.ts` (Run page reuse, `browser.navigate(url)`) | `browser.navigate(url)` | `browser.navigation.navigate(url)` |
| `src/renderer/content/open-actions/browser.ts` | `editor.navigate(data.url!)` | `editor.navigation.navigate(data.url!)` |

### Decision: no `navigate` delegate on the editor

The brief allowed one thin delegate if a public contract or test depended on `editor.navigate`. Checked:

- The script/agent-facing `navigate` is `IBrowserEditor.navigate` (`assets/editor-types/browser-editor.d.ts`,
  `src/renderer/api/types/browser-editor.d.ts`), implemented by `BrowserEditorFacade.navigate`. That is the facade's
  method and keeps its name; only its body changes.
- `integration-test/tests/browser/navigation/navigation.test.mjs` calls `page.editor.navigate(...)`: that is the facade
  (`page.editor` in a script / MCP context), not `BrowserEditor`.
- No file under `scripts/`, `integration-test/` or the `.d.ts` files touches `getSearchEngine`, `switchSearchEngine`,
  `setSearchEngine`, `resolveAddressInput`, `goHome`, `setFutureUrl`, `commitNavigation`, `addNavHistory`.
- EPIC-247 invariant 6 says "`editor.navigate` keeps working for its external callers". That is satisfied by updating
  every external caller (three files above) and the facade: they keep working, through `editor.navigation.navigate`.

So no delegate is kept. A leftover delegate is the "second way to do it" that the refactoring guardrails send back,
and there are only three external callers, all listed and all checked by `npm run typecheck`. If the implementer finds
another caller that typecheck does not catch (for example a script using `any`), keep exactly one line
`navigate = (url: string): void => this.navigation.navigate(url);` and say so in the review notes.

### Conventions that apply

- `doc/standards/model-view-pattern.md`: the new class is a model with one job; no view code; no DOM. It does not need
  its own `TComponentState` because the state it works on is editor state (`editor.state`), already persisted by the
  editor. Following the pattern of the sibling collaborators (`BrowserTabsModel`, `BrowserBookmarksModel`): constructor
  takes the `BrowserEditor`, exposes `readonly model`/private field, methods are arrow-function members when passed as
  callbacks.
- Guardrails 3 (god files only shrink), 4 (plans name the owner: see table below), 8 (a rule used twice gets a name:
  `resolveAddressInput` stays the single owner of address normalization, `searchEngineSettingKey` the single owner of
  the per-mode key), 11 (nothing to register: the model holds no resource, so no dispose entry).
- Import direction (`eslint.config.mjs`): the new file lives in `src/renderer/editors/browser/` and imports only
  modules that `BrowserEditor.ts` already imports from the same folder or `../../api/settings` and
  `../../../shared`. Nothing new crosses a zone. The `BrowserEditor.ts` `isWindows` max-count entry (line with
  `"src/renderer/editors/browser/BrowserEditor.ts": { max: 1 ...}`) concerns the Tor check in `createNew`, which stays
  in the editor, so it is untouched.

### Owner table (guardrail 4)

| Rule | Owner after this task | Reuses |
|------|----------------------|--------|
| Address input to URL (Windows path, host:port, scheme, search) | `BrowserNavigationModel.resolveAddressInput` | `search-engines.ts`, `searchHistoryManager.forSession` |
| Search engine choice and its per-mode setting key | `BrowserNavigationModel` (`getSearchEngine`, `setSearchEngine`, `switchSearchEngine`, `applyRememberedSearchEngine`, private `searchEngineSettingKey`) | `isPrivateBrowserSession`, `SEARCH_ENGINES`, `detectSearchEngine` |
| Active-tab navigation request | `BrowserNavigationModel.navigate`, `goHome` | `webview.load`, `urlBar.syncFromUrl` |
| Committed-URL write, future URL, nav history | `BrowserNavigationModel.commitNavigation`, `setFutureUrl`, `addNavHistory` | `searchHistoryManager.forSession` |
| URL bar text, suggestions, focus | `BrowserUrlBarModel` (unchanged) | |

## Implementation plan

Describe-by-symbol: US-2394 and US-2395 also edit `BrowserEditor.ts` (tab release, `dispose`, constructor wiring) and
`BrowserWebviewModel.ts` (guest-message routing). Do not rely on line numbers or on the exact text outside the
navigation members; apply each step by symbol and re-grep first.

- [x] **1. Create `src/renderer/editors/browser/BrowserNavigationModel.ts`.** Move the code verbatim (no behaviour
  change); only `this.` becomes `this.model.` for editor members. Skeleton:

  ```ts
  import { settings } from "../../api/settings";
  import { searchHistoryManager } from "./browser-search-history";
  import { isPrivateBrowserSession } from "./agent-access";
  import { SEARCH_ENGINES, detectSearchEngine, type SearchEngine } from "./search-engines";
  import { DEFAULT_URL, type BrowserTabData } from "./browser-state";
  import type { BrowserEditor } from "./BrowserEditor";

  /** Address resolution, search engines, tab navigation and per-tab navigation history for one browser page. */
  export class BrowserNavigationModel {
      /** Newest-first navigation history kept per tab. */
      private static readonly NAV_HISTORY_LIMIT = 100;

      constructor(private readonly model: BrowserEditor) {}

      // search engines: getSearchEngine, searchEngineSettingKey (private getter), applyRememberedSearchEngine,
      //   setSearchEngine, switchSearchEngine
      // navigation: navigate, setFutureUrl, commitNavigation, resolveAddressInput, goHome
      // history: addNavHistory
  }
  ```

  Member rewrites (before in `BrowserEditor`, after in the new class):

  ```ts
  // getSearchEngine / searchEngineSettingKey / applyRememberedSearchEngine / setSearchEngine
  const id = this.model.state.get().searchEngineId;                     // was this.state.get()
  this.model.state.update((s) => { s.searchEngineId = engineId; });     // was this.state.update

  // switchSearchEngine
  const currentUrl = this.model.currentUrl || "";                        // was this.currentUrl
  this.navigate(newUrl);                                                 // same class, unchanged

  // navigate
  const tab = this.model.activeTab; if (!tab) return;                    // was this.activeTab
  if (!this.model.webview.get(tab.id)) this.setFutureUrl(tab.id, normalizedUrl);
  this.model.urlBar.syncFromUrl(normalizedUrl);
  this.model.webview.load(tab.id, normalizedUrl);

  // setFutureUrl / commitNavigation
  if (this.model.webview.get(internalTabId)) return;                     // setFutureUrl
  if (active) this.model.urlBar.syncFromUrl(url);                        // commitNavigation

  // resolveAddressInput: same body; getSearchEngine() and state/lastSearchQuery/history through this / this.model
  searchHistoryManager.forSession(this.model.state.get())?.add(normalizedUrl);

  // goHome: const tab = this.model.activeTab; if (tab?.homeUrl) this.navigate(tab.homeUrl);

  // addNavHistory: same body; .slice(0, BrowserNavigationModel.NAV_HISTORY_LIMIT) replaces the literal 100
  ```

  Keep every member an arrow-function property exactly where it is one today (`setSearchEngine`, `switchSearchEngine`,
  `navigate`, `setFutureUrl`, `commitNavigation`, `resolveAddressInput`, `goHome`, `addNavHistory`) because they are
  passed as callbacks (`onClick: this.model.goHome`, `goHome` in the shortcut table, `searchEngineMenuItems`). Keep
  `getSearchEngine()` and `applyRememberedSearchEngine()` as ordinary methods, as today. Keep the exact comments
  (Windows-path conversion, "a private session has none", "Normalize address input and record searches"). Keep
  `require("url")` for `pathToFileURL` in place (same call as today; `url` is already required this way in the renderer,
  for example in `board-page-router.ts`).

  Preserved behaviours (do not change): per-mode keys `browser-search-engine` / `browser-private-search-engine`;
  private sessions get no search history (`forSession` returns `undefined`, `?.add` and `if (storage)` stay);
  Windows drive / UNC path to `pathToFileURL(...).href` with the silent fall-through on error; the host:port test
  `/^[^:/\s]+:\d+(?:\/|$)/` and the scheme test; bare host with `.` and no space gets `https://`; `homeUrl` is updated by
  `navigate` for the active tab; `lastSearchQuery` is set only when the input becomes a search; `addNavHistory` skips
  empty and `DEFAULT_URL`, de-duplicates and caps at 100.

- [x] **2. Wire it into `BrowserEditor.ts`.**

  ```ts
  // before: imports
  import { searchHistoryManager } from "./browser-search-history";
  import { SEARCH_ENGINES, detectSearchEngine, type SearchEngine } from "./search-engines";
  // after: delete both lines; add
  import { BrowserNavigationModel } from "./BrowserNavigationModel";

  // before
  readonly urlBar: BrowserUrlBarModel;
  // after (add next to it)
  readonly navigation: BrowserNavigationModel;

  // before (constructor, after `this.tabs = new BrowserTabsModel(this);`)
  // after: construct before webview and the shortcut table so no collaborator can reach an undefined field
  this.navigation = new BrowserNavigationModel(this);

  // before
  goHome: () => this.goHome(),
  // after
  goHome: () => this.navigation.goHome(),

  // before (createNew)
  editor.configureMode(options); editor.applyRememberedSearchEngine();
  if (options.url && !options.tor) editor.navigate(options.url);
  // after
  editor.configureMode(options); editor.navigation.applyRememberedSearchEngine();
  if (options.url && !options.tor) editor.navigation.navigate(options.url);
  ```

  Delete from the class: `getSearchEngine`, `searchEngineSettingKey`, `applyRememberedSearchEngine`,
  `setSearchEngine`, `switchSearchEngine`, `navigate`, `setFutureUrl`, `commitNavigation`, `resolveAddressInput`,
  `goHome`, `addNavHistory`. Keep `updateTab`, `addTab`, `activeTab`, `findTab`, `currentUrl`, `releaseTab`/tab-release
  wiring and restore/persist code. The model has no teardown, so `dispose()` and tab release need no new entry. Check
  the remaining imports after deletion (`settings` is still used for `tor.exe-path`; `isPrivateBrowserSession`,
  `DEFAULT_URL`, `BrowserTabData` are still used; remove anything the compiler or lint reports unused, such as
  `SearchEngine` if it was imported separately).

- [x] **3. Switch the in-folder callers** (exact replacements listed in the Callers table):
  `BrowserUrlBarModel.ts` (5 `navigate` sites, `switchSearchEngine`, `setSearchEngine`), `BrowserWebviewModel.ts`
  (`commitNavigation`, `addNavHistory`, `setFutureUrl`), `BrowserToolbarView.ts` (home button `onClick`),
  `BrowserTargetModel.ts` (`navigate`), `browser-pages.ts` (3 sites), `BrowserPageLinkOpener.ts` (doc comment).

  ```ts
  // before (BrowserUrlBarModel.handleNavigate)
  this.model.navigate(urlInput);
  // after
  this.model.navigation.navigate(urlInput);
  ```

- [x] **4. Switch the external callers:** `BrowserEditorFacade.navigate` (`this.model.navigation.navigate(url)`),
  `board-page-router.ts` (`browser.navigation.navigate(url)`), `content/open-actions/browser.ts`
  (`editor.navigation.navigate(data.url!)`). The facade method name and its `runHostOperation("navigate", ...)` wrapper
  do not change.

- [x] **5. Verify nothing is left.** `rg "(model|editor|browser|this)\.(navigate|goHome|resolveAddressInput|getSearchEngine|setSearchEngine|switchSearchEngine|applyRememberedSearchEngine|setFutureUrl|commitNavigation|addNavHistory)\b" src/renderer`
  must show only `navigation.`-qualified calls, the facade's own `navigate`, and unrelated `PageHistory` /
  `PageNavigator` / board-shim hits.

- [x] **6. Gates.** `npm run typecheck`, `npm run lint` (import-zone errors must stay at zero; no new zone exception),
  and check `BrowserEditor.ts` line count dropped (see acceptance criteria).

- [ ] **7. Live check** (the implementer cannot launch Persephone from Codex; a Claude or Sonnet agent with a running
  app does it, one browser page at a time): open a browser page; type `example.com` (becomes `https://example.com`),
  `C:\Windows\win.ini` (becomes a `file:` URL), `localhost:3000` (kept as host:port, no search), `big buck bunny`
  (becomes a search URL on the selected engine and appears in the URL bar suggestions); switch engine on a search
  results page (re-searches on the new engine); press the home button and Alt+Home; confirm back/forward still update
  the URL bar (commit path); open an incognito page, search, and confirm the private engine setting key changed while
  `browser-search-engine` did not and the suggestions list stays empty; restart and confirm `searchEngineId` and the
  last query restore. From a script: `page.editor.navigate("example.com")` still works.

- [ ] **8. Task bookkeeping:** keep the dashboard entry under EPIC-247 and the epic's task table; per the deferred
  review model the completion skills run for the whole epic, not for this task.

## Concerns / Open questions (resolved)

1. **New model vs `BrowserUrlBarModel`.** Resolved: new model (see Background). Reason: the URL bar is view-facing and
   the commit/history paths belong to the webview side.
2. **Delegate `editor.navigate`.** Resolved: none (see Background). Only three non-facade callers exist; the script
   contract is the facade, whose name is unchanged. The conservative fallback (one delegate line) is described in the
   Background in case an uncaught caller shows up.
3. **State location.** Resolved: stays in `BrowserEditorState`; the model reads and writes `editor.state`. Moving it
   would change `getRestoreData`/`applyRestoreData` and the persisted shape for no gain.
4. **Mutual dependency URL bar <-> navigation.** Both reach each other through the editor lazily (calls inside methods,
   never in constructors), as `BrowserUrlBarModel` and the editor do today. Construct `navigation` before `webview`; the
   URL bar is constructed later but is only used after construction completes (`createNew` calls
   `navigation.navigate` after the constructor returns).
5. **Magic number 100.** Becomes one named, commented constant on the class (project rule: tuning constants grouped).
   The value does not change.
6. **Overlap with US-2394 / US-2395.** Those tasks edit the constructor, `releaseTab` / `dispose` and
   `BrowserWebviewModel` message routing, but not the navigation members. If US-2394 moved `releaseTab` wiring, nothing
   in this task depends on it. Resolve conflicts by symbol, not by line.
7. **`BOARD_BRIDGE_VERSION`.** No `window.persephone` change; no bump.
8. **Documentation.** `doc/architecture/browser-editor.md` names `BrowserEditor.resolveAddressInput()`,
   `BrowserEditor.navigate()` (lines about 116, 216, 255, 328, 1958) and `BrowserWebviewModel.commitNavigation` (about
   243 and 250; the code calls `editor.commitNavigation` from the webview model's `applyNavigation`). These are updated
   by the epic's `/document` run, not by this task; list them in the epic's document pass. `assets/guides/` describe
   the script facade only, so no user-guide change.

## Acceptance criteria

- [x] `src/renderer/editors/browser/BrowserNavigationModel.ts` exists and owns the eleven members listed above;
  `BrowserEditor` has none of them and exposes `readonly navigation: BrowserNavigationModel`.
- [ ] `BrowserEditor.ts` is clearly smaller: at most about 420 lines against 577 before this task (the target is about
  165 lines fewer plus the one import, one field and one constructor line; whatever US-2394 and US-2395 changed first
  is measured from the file as it stands when this task starts, and the count must drop by at least 140 lines).
- [ ] No caller outside the new model uses the old editor members (step 5 grep is clean); no `navigate` delegate on the
  editor unless justified in the review notes.
- [ ] Behaviour unchanged: the live check in step 7 passes; per-mode search-engine setting keys, private-session
  no-history, Windows path to file URL, host:port heuristic, `homeUrl` updates, 100-entry history cap and
  `lastSearchQuery` persistence all behave as before.
- [ ] `page.editor.navigate(...)` (script and MCP facade) still works; `integration-test/tests/browser/navigation`
  keeps passing without edits.
- [ ] `npm run typecheck` and `npm run lint` pass; no new import-zone exception and no new `await import()`.
- [ ] No change to persisted state keys, settings keys, `BOARD_BRIDGE_VERSION`, or any `window.persephone` member.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/browser/BrowserNavigationModel.ts` | New: the moved members |
| `src/renderer/editors/browser/BrowserEditor.ts` | Remove the moved members and three imports; add `navigation` field, construction, `createNew` and shortcut-table call sites |
| `src/renderer/editors/browser/BrowserUrlBarModel.ts` | `model.navigate` x5, `switchSearchEngine`, `setSearchEngine` go through `model.navigation` |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | `commitNavigation`, `addNavHistory`, `setFutureUrl` go through `model.navigation` |
| `src/renderer/editors/browser/BrowserToolbarView.ts` | Home button `onClick` to `model.navigation.goHome` |
| `src/renderer/editors/browser/BrowserTargetModel.ts` | `navigate` to `model.navigation.navigate` |
| `src/renderer/editors/browser/browser-pages.ts` | `navigate` x2, `resolveAddressInput` through `editor.navigation` |
| `src/renderer/editors/browser/BrowserPageLinkOpener.ts` | Doc comment only |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `navigate` body calls `model.navigation.navigate` |
| `src/renderer/api/boards/board-page-router.ts` | Run-page reuse calls `browser.navigation.navigate` |
| `src/renderer/content/open-actions/browser.ts` | `editor.navigation.navigate` |
| `doc/active-work.md`, `doc/epics/EPIC-247.md` | Status only (at close) |

## Files that need NO change

- `src/renderer/editors/browser/browser-state.ts` (state fields, `DEFAULT_URL`, defaults)
- `src/renderer/editors/browser/browser-search-history.ts`, `search-engines.ts`, `agent-access.ts`, `url-display.ts`
- `src/renderer/editors/browser/BrowserShortcutTable.ts` (receives `goHome` as an action callback; only the editor's
  wiring line changes)
- `src/renderer/editors/browser/BrowserTabsModel.ts`, `BrowserBookmarksModel.ts`, `BrowserSiteExtensionController.ts`,
  `BrowserPageRemote.ts` (US-2393/2394 territory), `BrowserGuestChannel.ts`
- `src/renderer/settings` schema (`src/renderer/api/settings-schema.ts`): the two search-engine keys are unchanged
- `assets/editor-types/browser-editor.d.ts`, `src/renderer/api/types/browser-editor.d.ts`: the script-facing
  `navigate(url)` is the facade's, unchanged
- `integration-test/tests/browser/navigation/navigation.test.mjs` and the rest of the integration suite (calls the facade)
- `assets/guides/**` and `assets/languages/**` (no UI text, no user-visible change)
- `src/renderer/automation/navigation.ts` (a different `navigate` on automation targets)
- `eslint.config.mjs` (no new zone; the `BrowserEditor.ts` platform-branch entry concerns the Tor check that stays)

## Implementation notes

- BrowserEditor.ts went 566 -> 424 lines (-142). Steps 7 (live check) and 8 not done by the implementer; no deviations from the plan. No 
avigate delegate kept; typecheck and lint clean.
