# US-2364: Automation target capabilities

**Epic:** [EPIC-241 Locator page engine](../../epics/EPIC-241.md)
**Finding:** AUT-12 in [05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md)
**Status:** Planned (runs after US-2362 and US-2363)

## Progress

- [x] 1-3. `IAutomationCapabilities` + required `automationCapabilities` on `IAutomationTarget`; set on app / browser / board targets
- [x] 4. `mouse.ts`: four conditions read capabilities; `guardAppWindowDragStart` renamed `guardNativeDragStart`
- [x] 5. `AutomationSurface.click`: own lost-click gate removed
- [x] 7. `npm run typecheck` and `npm run lint` pass
- [x] Live: `window.screen.click` on the Menu button works; browser `hover` still forces `:hover` (computed background turned blue)
- [ ] Not run live: lost-click report on a browser page, board click, app drag guard; `npm run test:ui` areas

Deviation: the comment in `provider-item-controller.ts` named `guardAppWindowDragStart`; updated to the new name.
The `mouse.ts` line numbers differ from the doc (US-2362 landed); conditions were located by symbol.

## Goal

`IAutomationTarget` declares what the host can do (forced `:hover`, click verification, native-drag guard), and the
automation operations ask the target instead of comparing `target.id === "app"`. The lost-click rule is decided in one
place. No host changes behaviour.

## Background

### Verified inventory of host-kind branches in automation

Implementers of `IAutomationTarget` (grep of `src`, `integration-test`, `scripts`; there are no mocks, tests or object
literals implementing it): exactly three classes.

- `AppTargetModel` (`src/renderer/automation/AppTargetModel.ts`, singleton `appTarget`; `get id()` returns `"app"`).
- `BrowserTargetModel` (`src/renderer/editors/browser/BrowserTargetModel.ts`; `id` is the editor model id).
- `BoardTargetModel` (`src/renderer/editors/board/BoardTargetModel.ts`; `id` is the editor model id).

Call sites that branch on host kind, and the decision for each:

| Site | Condition | Decision |
|---|---|---|
| `mouse.ts` `clickElement`, `revealOptions` | `target.id === "app"` disables the `onNotVisible` hover reveal (`forceHover(..., includeHidden = true)`) | capability `forcedHover` |
| `mouse.ts` `clickElement`, `shouldCheckClick` | `target.id !== "app"` | capability `verifiesClicks` |
| `mouse.ts` `hoverElement`, last statement | `target.id !== "app"` gates `forceHover` after the native move | capability `forcedHover` |
| `mouse.ts` `guardAppWindowDragStart` | `target.id !== "app"` returns no guard | capability `guardsNativeDrag` (**true for the app**, see below) |
| `AutomationSurface.click` | `this.options.host !== "app" && options?.checkClick !== false` | duplicate of the `shouldCheckClick` gate: **removed** |
| `AutomationSurface.fillForm` readiness tabs, `networkRequests` options | `host === "browser"` | not a capability: tab/readiness and network-log scope of the browser host. Unchanged. |
| `snapshot.ts` `buildSnapshot` / `getOwnedIframeTargets` (`host !== "board"`, `host === "browser" ? "webview" : "page"`, `host === "app" && parent.type === "webview"`) | CDP target-taxonomy of where the page lives | not a click/input capability: it describes how to find the host's iframe targets. Unchanged. |
| `page-state.ts` `takeScreenshot` (`fullPage && host !== "browser"`) | the only host-kind branch left that is a real capability (full-page capture) | one site, not in AUT-12. Unchanged; the capability object can take a `fullPageScreenshot` flag later. |
| `src/main/cdp-service.ts`, `cdp-browser-test-methods.ts`, `cdp-page-events.ts`, `CdpTarget.ts` (`kind === "app"`) | main-process CDP routing kind | different layer (main owns routing). Unchanged. |

`mouse.ts` is the only place besides `AutomationSurface` that reads `target.id` for a host decision (grep of
`src/renderer` for `.id === "app"` / `.id !== "app"`: four hits, all in `mouse.ts`).

### Shape

```ts
/** What the host behind an automation target can do. Operations ask these instead of comparing `target.id`. */
export interface IAutomationCapabilities {
    /** `CSS.forcePseudoState` `:hover` can be applied (and kept) on page elements: hover keeps `:hover`, click reveals hover-only elements. */
    readonly forcedHover: boolean;
    /** A trusted left click is verified with the lost-click recorder (`lost-click.ts`). */
    readonly verifiesClicks: boolean;
    /**
     * A synthetic drag starting on a `draggable` element becomes a native OS drag whose modal loop blocks the
     * main process, so the drag must cancel `dragstart` and report it (`guardAppWindowDragStart`).
     */
    readonly guardsNativeDrag: boolean;
}
```

Naming note: the finding lists `supportsForcedHover`, `verifiesClicks`, `guardsNativeDrag` and says "the app target sets
them false". For `guardsNativeDrag` that is inverted: today only the app target has the guard
(`if (target.id !== "app") return undefined`). The property is therefore **true for the app and false for browser and
board**. `forcedHover` drops the `supports` prefix to match the other two names.

### Behaviour table (host x capability, today vs after)

| Host | `forcedHover` | `verifiesClicks` | `guardsNativeDrag` |
|---|---|---|---|
| app (`window.screen`, `pageId: "app"`) | false | false | **true** |
| browser | true | true | false |
| board | true | true | false |

| Operation | Host | Today | After |
|---|---|---|---|
| `clickElement` hover reveal (`onNotVisible`) | app | none (also none when `hoverFirst === false` or `synthetic`) | same (`forcedHover` false) |
| | browser, board | `forceHover(..., includeHidden)` unless `hoverFirst === false` or `synthetic` | same |
| `clickElement` lost-click recorder | app | never | never |
| | browser, board | armed when `checkClick !== false` and `button === "left"` | same |
| `hoverElement` after native move | app | no `forceHover` | same |
| | browser, board | `forceHover(...)`, failure swallowed | same |
| `dispatchDragPoints` app guard | app | `dragstart` listener, error "drag cannot perform HTML5 drag-and-drop in the app window ..." | same |
| | browser, board | none | same |
| `AutomationSurface.click` | app | forces `checkClick: false` into `clickElement` | passes options through; `clickElement` skips the check (`verifiesClicks` false) |
| | browser, board | `checkClick = options?.checkClick !== false` | `options` as given; `clickElement` applies `options.checkClick !== false` (same value) |

The `AutomationSurface` change is equivalent for every host: `clickElement` already evaluates
`options.checkClick !== false && button === "left" && <host verifies>`. Passing the caller's `options` through yields the
same truth value as the pre-computed boolean (undefined and true both mean "check"). Internal callers
(`forms.ts`, `keyboard.ts`, `checkState` in `mouse.ts`) already pass `checkClick: false` straight to `clickElement` and
never went through the `AutomationSurface` gate.

Calls that do not branch and stay unconditional (verified): `clearForcedHover` / `clearForcedHoverForLocator` in
`clickAtCoordinates`, `dragCoordinates`, `dragElements`, `hoverElement`, `clickElement` and `pointer-actions.ts` run on
every host including the app today. They only clear forced state (a no-op where none was forced), so they are not
capabilities and keep running.

### Agent-facing check

No agent-facing text changes. Verified:
- `window.persephone.call()` member names, arguments and results are unchanged; `BOARD_BRIDGE_VERSION`
  (`src/shared/board-bridge-version.ts`) is **not** bumped (guardrail 6 not triggered).
- `$help`/`$describe` text in `src/renderer/scripting/ai-vision/browser-automation-members.ts` documents the user-level
  `checkClick` option, which is unchanged. The drag-guard error string stays byte-identical.
- `assets/guides/agents/browser-automation.md`, `assets/guides/agents/boards/bridge-versions-browser-automation.md` and
  `assets/guides/scripting/api/page-editor-facades.md` mention `checkClick` as an option only; no host rule is stated
  that changes.
- `IAutomationCapabilities` is internal (renderer automation layer). It is not added to any `api/types/*.d.ts`.

### Guardrails

- Guardrail 8 (a rule used twice gets a name): the "app skips X" rule is currently spelled four times in `mouse.ts` and
  once more in `AutomationSurface`. After this task each rule has one named owner, the target's declaration.
- Guardrail 4 (plans name the owner): owner of the capability declaration is `src/renderer/automation/types.ts`
  (`IAutomationCapabilities`); each target class owns its own values; `mouse.ts` only reads them.
- Import zones (`eslint.config.mjs`): the edits add no new imports across zones. `BrowserTargetModel` and
  `BoardTargetModel` already import types from `../../automation/types`. `mouse.ts` and `AutomationSurface.ts` gain no
  imports.

## Coordination with parallel tasks

Edits are described by function and condition. Re-find them by symbol after US-2362 and US-2363 land.

| Task | Overlap in this task's files | How to handle |
|---|---|---|
| US-2362 (runs first) | Rewrites the synthetic click/hover branches and the `forceHover` calls in `mouse.ts` (`clickElement`'s `revealOptions` / `onNotVisible`, `hoverElement`'s trailing `forceHover`). The condition text around them is what this task changes. | Re-read `clickElement` and `hoverElement` first. Replace only the `target.id === "app"` / `!== "app"` **conditions**; keep whatever US-2362 did to the `forceHover` arguments, `nth` handling and the synthetic paths. If US-2362 moved the reveal into a helper, change the condition in that helper. |
| US-2363 | `locator.ts` hit tests and `page-scripts.ts` snippets. No overlap with `mouse.ts` conditions, `types.ts`, the target classes or `AutomationSurface.click`. | None. `recheckHitTarget` / lost-click recorder snippets are untouched here. |
| US-2360 | `input-route-state.ts` release path. No overlap. | None. |
| Others | `types.ts` and the three target classes may also be touched if US-2362 adds anything to `IAutomationTarget` (it should not). | Add the new member next to existing ones; resolve any merge by keeping both. |

## Implementation plan

- [ ] **1. `src/renderer/automation/types.ts`**: add `IAutomationCapabilities` (shape above) and a required member on
  `IAutomationTarget`:

  ```ts
  // before
  export interface IAutomationTarget {
      /** Editor model ID (for page identification). */
      readonly id: string;
  // after
  export interface IAutomationTarget {
      /** Editor model ID (for page identification). */
      readonly id: string;

      /** What this host can do; automation operations ask instead of comparing `id`. */
      readonly automationCapabilities: IAutomationCapabilities;
  ```

  Required (not optional) so `npm run typecheck` flags any implementer that forgets it.

- [ ] **2. `src/renderer/automation/AppTargetModel.ts`**: in class `AppTargetModel`, after `get id()`:

  ```ts
  readonly automationCapabilities: IAutomationCapabilities = {
      forcedHover: false,        // the app window is not a guest page; CSS.forcePseudoState is not used on it
      verifiesClicks: false,     // window.screen clicks have no lost-click check
      guardsNativeDrag: true,    // an HTML5 drag in the app window would start a native OS drag and freeze main
  };
  ```

  Add `IAutomationCapabilities` to the existing `import type { ... } from "./types"`. Update the class doc comment
  only if it lists these behaviours (it does not).

- [ ] **3. `src/renderer/editors/browser/BrowserTargetModel.ts`** and
  **`src/renderer/editors/board/BoardTargetModel.ts`**: add the same literal with
  `{ forcedHover: true, verifiesClicks: true, guardsNativeDrag: false }` and the type import. Two identical literals
  is acceptable (three-line declarations on separate classes); do not add a shared constants module.

- [ ] **4. `src/renderer/automation/mouse.ts`**, four conditions (by function):
  - `clickElement`, the `revealOptions` expression:

    ```ts
    // before
    const revealOptions = options.hoverFirst === false || options.synthetic || target.id === "app"
    // after
    const revealOptions = options.hoverFirst === false || options.synthetic || !target.automationCapabilities.forcedHover
    ```

  - `clickElement`, `shouldCheckClick`:

    ```ts
    // before
    const shouldCheckClick = options.checkClick !== false && button === "left" && target.id !== "app";
    // after
    const shouldCheckClick = options.checkClick !== false && button === "left" && target.automationCapabilities.verifiesClicks;
    ```

  - `hoverElement`, the last statement:

    ```ts
    // before
    if (target.id !== "app") await forceHover(action.cdp, locator, options.nth).catch((): undefined => undefined);
    // after
    if (target.automationCapabilities.forcedHover) await forceHover(action.cdp, locator, options.nth).catch((): undefined => undefined);
    ```

    (Keep whatever argument list US-2362 gives `forceHover`; only the condition changes.)

  - `guardAppWindowDragStart`: rename to `guardNativeDragStart` (it is no longer app-named) and change the first line:

    ```ts
    // before
    function guardAppWindowDragStart(target: IAutomationTarget): ... {
        if (target.id !== "app") return undefined;
    // after
    function guardNativeDragStart(target: IAutomationTarget): ... {
        if (!target.automationCapabilities.guardsNativeDrag) return undefined;
    ```

    Update the one caller in `dispatchDragPoints` (`const appDragGuard = ...` becomes `nativeDragGuard`, with its two
    uses `appDragGuard?.blocked` and `appDragGuard?.dispose()`). Keep the doc comment (it explains why the app window
    needs it) and the thrown error text byte-identical.

- [ ] **5. `src/renderer/scripting/api-wrapper/AutomationSurface.ts`**, `click`: remove the second gate.

  ```ts
  // before
  click(locator, options) {
      const checkClick = this.options.host !== "app" && options?.checkClick !== false;
      return this.run("click", options?.tabId, () => clickElement(this.target, resolveElementLocator(locator), { ...options, checkClick }), { passive: false, tip: true });
  }
  // after
  click(locator, options) {
      return this.run("click", options?.tabId, () => clickElement(this.target, resolveElementLocator(locator), options), { passive: false, tip: true });
  }
  ```

  `clickElement`'s `options` parameter defaults to `{}`, so an `undefined` options is fine. `this.options.host` stays
  (used by `snapshot`, `fillForm`, `screenshot`, `networkRequests`).

- [ ] **6. Docs**: no developer-doc table row changes meaning. In `doc/architecture/key-files.md` the app-target row
  (about `/src/renderer/automation/AppTargetModel.ts`) and the lost-click / hover-pseudo-state rows may gain a short
  clause "target capabilities (`IAutomationCapabilities`) in `automation/types.ts`"; this is left to `/document` at
  epic completion (deferred review model). No user guide changes (`/userdoc` has nothing to add).

- [ ] **7. Verify**: `npm run typecheck` (strict gate; confirms all three implementers set the member), `npm run lint`
  (import zones). Then the live checks below.

## Concerns / decisions

- **`guardsNativeDrag` polarity** (see Naming note): true for the app, false for browser and board. This differs from
  the finding's "the app target sets them false". Resolved in the plan above; the table is the contract.
- **Board hosts and native drag**: a board is an iframe inside the app window, yet it has no guard today. This task does
  not add one (behaviour must not change). If a board drag is ever found to start a native drag, the fix is one value on
  `BoardTargetModel`.
- **Browser popup windows** go through `BrowserTargetModel` and keep the browser capabilities (same as today: their id is
  the browser editor id, never `"app"`).
- **Inline literals** (browser and board identical): a shared constant would be a new module for a three-line value;
  rejected for now. A fourth host that wants the same values can extract on the second copy (guardrail 9) at that time.
- Nothing about `id` changes: `AppTargetModel.id` stays `"app"` (used for identification elsewhere, e.g. page ids).

## Acceptance criteria

- [ ] `IAutomationTarget` has a required `automationCapabilities`; `AppTargetModel`, `BrowserTargetModel` and
  `BoardTargetModel` set the values in the table; `npm run typecheck` and `npm run lint` pass.
- [ ] `grep` of `src/renderer` for `id === "app"` / `id !== "app"` finds no hit in `mouse.ts`; `AutomationSurface.click`
  no longer reads `host` for the lost-click rule (one gate, in `clickElement`).
- [ ] Live, through the Persephone MCP `call` tool (dev app running; one check at a time):
  - `window.screen` click: `window.screen.click("<a visible button>")` succeeds; clicking an element whose handler
    changes on `mouseup` or detaches itself never reports `click-not-dispatched` (no lost-click check); clicking a
    hover-only element does not force `:hover` (no reveal attempt; the "hover its container first" hint appears).
  - `window.screen` drag of a `draggable` element returns the "drag cannot perform HTML5 drag-and-drop in the app
    window" error and the app stays responsive; a splitter drag still works.
  - Browser page: `hover("#hover-row")` leaves `:hover` forced and a hover-revealed menu clickable;
    `click(...)` on a hover-revealed element reveals it (`hoverFirst` default).
  - Board page: `click` on a button verifies the click (a button whose handler is removed before `mouseup`, or a covered
    point, still raises `click-not-dispatched`); `hover` keeps `:hover`.
- [ ] UI tests: `npm run test:ui -- browser/automation/input` (covers `hover applies CSS pseudo state and click reveals
  hidden targets once` and pointer delivery, the forced-hover and click paths). Also run the `shell` area for
  `window.screen` click/drag users (`integration-test/tests/shell/menus`, `shell/tabs`, `shell/dialogs`), and a boards
  area test that clicks (`integration-test/tests/boards/info`). No new test is added (no unit tests; the existing UI
  suite is the guard).
- [ ] No agent-facing text, `api/types/*.d.ts` or `BOARD_BRIDGE_VERSION` change.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/automation/types.ts` | Add `IAutomationCapabilities`; add required `automationCapabilities` to `IAutomationTarget` |
| `src/renderer/automation/AppTargetModel.ts` | Declare capabilities (false, false, true) |
| `src/renderer/editors/browser/BrowserTargetModel.ts` | Declare capabilities (true, true, false) |
| `src/renderer/editors/board/BoardTargetModel.ts` | Declare capabilities (true, true, false) |
| `src/renderer/automation/mouse.ts` | Four `target.id` conditions become capability reads; `guardAppWindowDragStart` renamed `guardNativeDragStart` |
| `src/renderer/scripting/api-wrapper/AutomationSurface.ts` | `click` drops its own lost-click gate |

## Files that need NO change

- `src/renderer/automation/snapshot.ts`, `page-state.ts`, `page-events.ts`: host-kind use there is target taxonomy or the
  full-page screenshot support, not part of AUT-12 (see inventory).
- `src/renderer/automation/lost-click.ts`, `hover-pseudo-state.ts`, `pointer-actions.ts`, `input-route-state.ts`,
  `locator.ts`, `page-scripts.ts`: the mechanisms themselves; capabilities only decide whether `mouse.ts` calls them.
- `src/renderer/automation/forms.ts`, `keyboard.ts`: pass `checkClick: false` to `clickElement` directly.
- `src/renderer/api/window-screen.ts`, `BrowserEditorFacade.ts`, `BoardEditorFacade.ts`: construct `AutomationSurface`
  with `host`, still needed for the non-capability branches.
- `src/main/cdp-service.ts` and the `src/main/cdp/*` files: main-process `kind === "app"` routing.
- `src/renderer/scripting/ai-vision/browser-automation-members.ts`, `assets/guides/**`, `src/renderer/api/types/**`,
  `src/shared/board-bridge-version.ts`: nothing agent-facing changes.
- `eslint.config.mjs`: no new import edge.
