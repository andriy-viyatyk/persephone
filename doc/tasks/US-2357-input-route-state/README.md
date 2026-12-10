# US-2357: One input route-state registry

## Status

**Status:** Planned
**Epic:** [EPIC-240](../../epics/EPIC-240.md) (Browser agent gate and test-run owner)
**Finding:** AUT-4 in [05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md);
roadmap item 2.3, [§3.2](../../reviews/refactoring-review-2026-12.md), guardrails 8 (a rule used twice gets a name)
and 11 (hand-kept teardown lists).

## Goal

Give "what automation is holding on a CDP route" one owner: an `InputRouteState` registry in
`src/renderer/automation/input-route-state.ts` that owns the route key, held keys, held pointer buttons with their menu
leases, the last pointer point and the forced-`:hover` flag, plus one `release()` that undoes all of them for a browser
registration. `releaseAutomationInputs` keeps its name and signature and delegates to it. One `buttonFlag()` helper
replaces five copies of the button-to-bit expression.

## Background

A "route" is one CDP target: a browser registration key (`CdpSession.registrationKey`, e.g. `${editorId}/${tabId}`)
plus an optional CDP `sessionId` (an out-of-process iframe). Today its state sits in three module-level structures in
two files, and the key string is spelled three times:

| State | Where (today) | Key |
|---|---|---|
| Held keys: `heldKeysByTarget: Map<string, Map<string, KeyInputRoute>>` | `input.ts` (declared near `MODIFIER_BITS`) | `targetKey()` in `input.ts` |
| Pointer state: `pointerStatesByTarget: Map<string, PointerRouteState>` (buttons with `menuTabId`, `point`, `cdp`, `sessionId`) | top of `input.ts` | `pointerRouteKey()` in `input.ts` |
| Forced hover: `forcedHoverSessions: Set<string>` | `hover-pseudo-state.ts` | `sessionKey()` in `hover-pseudo-state.ts` |

All three format `` `${cdp.registrationKey}|${sessionId ?? ""}` ``. The CDP calls that act on forced hover
(`CSS.forcePseudoState`, `CSS.disable`) stay in `hover-pseudo-state.ts`; only its flag moves.

`releaseAutomationInputs(registrationKeys)` (`input.ts`) is the single release path. For each registration key it:

1. builds `new CdpSession(registrationKey)` and collects the union of held-key routes and pointer routes whose map key
   starts with `${registrationKey}|` (forced-hover routes are **not** part of this union);
2. per route, inside a `try`: key-up for every held key (`dispatchKeyUp`), then, when the pointer state has a `point`,
   `Input.dispatchMouseEvent` `mouseReleased` at that point for each held button with `buttons` = the mask of the
   buttons that remain, deleting each button after its release; then `clearPointerRoute` when no buttons remain.
   Menu leases (`menuTabId`) are **not** released here (the page's `automationMenuGuard` is cleared by its caller);
3. on a thrown error: context loss (`isAutomationContextLoss`) clears that route silently
   (`clearTargetInputState`: held keys + pointer route), any other error is remembered if it is the first;
4. after all routes of the registration: `clearForcedHoverForRegistration(cdp)` (EPIC-233, BUG-16), which tries every
   forced-hover route of the registration, rethrows the first failure; the caller ignores context loss and remembers
   any other first failure;
5. after all registrations: rethrow the first remembered failure.

Forced hover persists across agent steps on purpose: `forceHover` (after a hover, or a reveal in `clickElement`)
sets the flag and it is cleared only by an explicit release or by the existing clear points that run before the next
pointer action (`clearForcedHoverForLocator`, `preparePointerAction`, `clickAtCoordinates`, `dragCoordinates`).
None of that changes.

The button expression `button === "left" ? 1 : button === "right" ? 2 : 4` appears five times, confirmed:
`input.ts` (`pointerButtonsMask`), `mouse.ts` (`clickElement` `buttonFlag` const; `clickAtCoordinates` inline),
`pointer-actions.ts` (`mouseDown` and `mouseUp`).

`input.ts` also has a wrong header: "Keyboard input for browser automation" while its first 95 lines are pointer state
and the release path.

**Callers of `releaseAutomationInputs`** (all keep working unchanged; the function stays exported from `input.ts`):

| Caller | File | Use |
|---|---|---|
| `BrowserEditor.releaseTab` | `src/renderer/editors/browser/BrowserEditor.ts` | tab guest + its popups, fire-and-forget |
| `BrowserEditor.dispose` | same | all tabs + popups, awaited, errors swallowed |
| `BrowserPopupModel` (3 sites: popup closed, `releaseTab`, `dispose`) | `src/renderer/editors/browser/BrowserPopupModel.ts` | popup guest keys, fire-and-forget |
| `board-frame-composition.ts` | `src/renderer/editors/board/frame/board-frame-composition.ts` | `${model.id}/${session.tabId}`, fire-and-forget |
| `BrowserEditorFacade.releaseFromTestRun` | `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | all tabs + popups, awaited, errors propagate to the runner |

US-2358 (`BrowserTestRun.release()`) will call this same function; it needs no change here.

**Other users of the state that stay as they are:** `keyboard.ts`, `forms.ts` and `synthetic.ts` import only
`pressKey`, `typeMappedCharacter`, `dispatchKeyDown`, `dispatchKeyUp`, `pressSyntheticKey` from `./input`;
`mouse.ts` imports `clearForcedHover`/`forceHover` from `./hover-pseudo-state` and helpers from `./pointer-actions`.

**Scope boundary.** BUG-7 (`forceHover` with `nth >= 1`) is roadmap epic 2.4 and is **not** fixed here. BUG-16
(`releaseAutomationInputs` clears forced hover) was done by EPIC-233 and is only moved behind the registry.

**ESLint and strict null checks.** `src/renderer/automation` is in `scripts/typecheck-strict.mjs`
(`strictDirectories`), so the new module must pass `strictNullChecks` (`npm run typecheck`). The only zone that covers
it is `automationZone` in `eslint.config.mjs` (forbids `audio`, `components`, `content`, `editors`, `guides`, `i18n`,
`scripting`, `theme`, `types`, `uikit`); the new module imports only `type { CdpSession }` from `./CdpSession` and
`isAutomationContextLoss` from `./context-loss`, both inside `automation/`, so no zone is hit.

## Design

**Owner.** `InputRouteState` in `input-route-state.ts` owns route-keyed state and the undo order. The CDP key
dispatch and the CDP hover disable stay where they are (`input.ts` key layout/dispatch, `hover-pseudo-state.ts`
CSS), so `release()` takes them as an `undo` argument instead of importing them. This is plain dependency injection,
not a cycle dodge: the registry sits below `input.ts` and `hover-pseudo-state.ts` (both import it; it imports nothing
from them), which keeps the import graph acyclic without `await import()`.

**Storage.** The registry keeps the three maps it replaces (held keys, pointer states, forced-hover set) as private
members, all keyed by the one `routeKey()`. It does **not** merge them into one record per route, because today's
observable behaviour depends on their separate lifetimes: `heldKeys()` creates an empty held-keys entry that is
removed only by `releaseHeldKey`; `findPointerState` iterates pointer states only; the release route union excludes
forced-hover routes. A merged record would change those without a gain.

**Reuse.** `isAutomationContextLoss` (`context-loss.ts`) classifies errors in `release`, as today.

### API of `input-route-state.ts`

```ts
import type { CdpSession } from "./CdpSession";

export type PointerButton = "left" | "middle" | "right";
export type KeyInputRoute = "cdp" | "electron";

export interface PointerRouteState {
    cdp: CdpSession;
    sessionId?: string;
    point?: { x: number; y: number };
    buttons: Map<PointerButton, { menuTabId?: string }>;
}

/** The CDP `buttons` bit of one pointer button (left 1, right 2, middle 4). */
export function buttonFlag(button: PointerButton): number {
    return button === "left" ? 1 : button === "right" ? 2 : 4;
}

/** The CDP `buttons` bitmask of a set of held buttons. */
export function buttonsMask(buttons: Iterable<PointerButton>): number {
    let mask = 0;
    for (const button of buttons) mask |= buttonFlag(button);
    return mask;
}

/** What `release` needs from the CDP-facing modules, injected so this module imports neither. */
export interface IInputRouteUndo {
    keyUp(cdp: CdpSession, key: string, sessionId: string | undefined): Promise<void>;
    clearHover(cdp: CdpSession, sessionId: string | undefined): Promise<void>;
}

export function routeKey(cdp: CdpSession, sessionId?: string): string {
    return `${cdp.registrationKey}|${sessionId ?? ""}`;
}

export class InputRouteState {
    private readonly keysByRoute = new Map<string, Map<string, KeyInputRoute>>();
    private readonly pointerByRoute = new Map<string, PointerRouteState>();
    private readonly forcedHoverRoutes = new Set<string>();

    // keys
    heldKeys(cdp: CdpSession, sessionId?: string): Map<string, KeyInputRoute>;   // get-or-create, as today
    releaseHeldKey(cdp: CdpSession, key: string, sessionId?: string): void;      // delete key; drop empty map

    // pointer
    getPointerState(cdp: CdpSession, sessionId?: string): PointerRouteState | undefined;
    findPointerState(cdp: CdpSession): PointerRouteState | undefined;            // same registration; prefers a state with buttons
    ensurePointerState(cdp: CdpSession, sessionId?: string): PointerRouteState;
    clearPointerRoute(cdp: CdpSession, sessionId?: string): void;
    pointerButtonsMask(state: PointerRouteState | undefined): number;            // buttonsMask(state.buttons.keys()), 0 if no state

    // forced :hover (the flag only; the CDP calls stay in hover-pseudo-state.ts)
    markForcedHover(cdp: CdpSession, sessionId?: string): void;
    hasForcedHover(cdp: CdpSession, sessionId?: string): boolean;
    unmarkForcedHover(cdp: CdpSession, sessionId?: string): void;

    /** Context loss: forget held keys and the pointer route of one target (was `clearTargetInputState`). */
    clearTarget(cdp: CdpSession, sessionId?: string): void;

    /** Undo everything held on every CDP session of one browser registration. See "Release order". */
    release(cdp: CdpSession, undo: IInputRouteUndo): Promise<void>;
}

export const inputRouteState = new InputRouteState();
```

Method bodies are today's bodies moved: `heldKeys`/`releaseHeldKey` from `input.ts`, the pointer methods from the top
of `input.ts` (replace `pointerRouteKey(...)` with `routeKey(...)`), `findPointerState` filters on
`state.cdp.registrationKey !== cdp.registrationKey` exactly as before.

### Release order (must stay identical)

```ts
async release(cdp: CdpSession, undo: IInputRouteUndo): Promise<void> {
    const registrationKey = cdp.registrationKey;
    const prefix = `${registrationKey}|`;
    let failure: unknown;
    const routes = new Set<string>();
    for (const route of this.keysByRoute.keys()) if (route.startsWith(prefix)) routes.add(route);
    for (const route of this.pointerByRoute.keys()) if (route.startsWith(prefix)) routes.add(route);
    for (const route of routes) {
        const sessionId = route.slice(prefix.length) || undefined;
        const state = this.pointerByRoute.get(route);
        try {
            const keys = this.keysByRoute.get(route);
            if (keys) for (const key of [...keys.keys()]) await undo.keyUp(cdp, key, sessionId);       // 1. keys up
            if (state?.point) {
                for (const button of [...state.buttons.keys()]) {                                      // 2. buttons up, at the last point,
                    const remaining = buttonsMask([...state.buttons.keys()].filter(held => held !== button)); // with the remaining mask
                    await cdp.send("Input.dispatchMouseEvent", {
                        type: "mouseReleased", x: state.point.x, y: state.point.y, button,
                        buttons: remaining, clickCount: 1,
                    }, sessionId);
                    state.buttons.delete(button);
                }
            }
            if (state && state.buttons.size === 0) this.clearPointerRoute(cdp, sessionId);             // 3. routes cleared
        } catch (error: unknown) {
            if (isAutomationContextLoss(error)) this.clearTarget(cdp, sessionId);                      // context loss: silent clear
            else if (failure === undefined) failure = error;
        }
    }
    let hoverFailure: unknown;                                                                         // 4. forced hover last
    for (const route of [...this.forcedHoverRoutes]) {
        if (!route.startsWith(prefix)) continue;
        try { await undo.clearHover(cdp, route.slice(prefix.length) || undefined); }
        catch (error: unknown) { if (hoverFailure === undefined) hoverFailure = error; }
    }
    if (hoverFailure !== undefined && !isAutomationContextLoss(hoverFailure) && failure === undefined) failure = hoverFailure;
    if (failure !== undefined) throw failure;
}
```

Notes on equivalence with the code it replaces:

- The old `releaseAutomationInputs` built the `CdpSession` and looped over the registration keys; the loop and the
  "rethrow the first failure after every registration was tried" stay in `releaseAutomationInputs`, which catches
  each `release` call and remembers the first error.
- The old hover step was `clearForcedHoverForRegistration` (tries every forced-hover route, rethrows the first
  failure) and the caller then ignored context loss and remembered any other failure. `hoverFailure` reproduces that
  exactly (first failure of all routes, then the context-loss filter). Do not "improve" it: the old rule can drop a
  later real failure behind an earlier context loss, and that stays.
- The hover step runs even when route handling remembered a failure (no early return), as before.
- `isAutomationContextLoss` is imported by `input-route-state.ts` from `./context-loss` (it imports only
  `shared/utils`).

## Implementation plan

- [ ] **1. Create `src/renderer/automation/input-route-state.ts`** with the API and the `release` body from the two
  sections above, including the `hoverFailure` form. File header comment: "Per-route input state held by browser
  automation: held keys, held pointer buttons, last pointer point and forced :hover, keyed by registration key plus CDP
  session id, with one release." Imports: `import type { CdpSession } from "./CdpSession";`,
  `import { isAutomationContextLoss } from "./context-loss";`.

- [ ] **2. Edit `src/renderer/automation/input.ts`.**
  - Header: replace the comment with

    ```ts
    // before
    /**
     * Keyboard input for browser automation.
     *
     * Key layout derived from Playwright's USKeyboardLayout
     * (Apache 2.0, originally from Puppeteer/Google).
     */
    // after
    /**
     * Keyboard key layout and trusted key dispatch for browser automation, plus the single release entry point for
     * held input (`releaseAutomationInputs`). Held keys, pointer buttons and forced :hover live in
     * `input-route-state.ts`.
     *
     * Key layout derived from Playwright's USKeyboardLayout
     * (Apache 2.0, originally from Puppeteer/Google).
     */
    ```
  - Delete lines from `export type PointerButton` through `clearTargetInputState` and the whole body of
    `releaseAutomationInputs` (the pointer state, `pointerRouteKey`, `getPointerState`, `findPointerState`,
    `ensurePointerState`, `clearPointerRoute`, `pointerButtonsMask`, `clearTargetInputState`). Replace with:

    ```ts
    import { clearForcedHover } from "./hover-pseudo-state";
    import { inputRouteState, type KeyInputRoute } from "./input-route-state";

    /** Release held keys, pointer buttons and forced :hover for each browser registration owned by a page. */
    export async function releaseAutomationInputs(registrationKeys: readonly string[]): Promise<void> {
        let failure: unknown;
        for (const registrationKey of registrationKeys) {
            try {
                await inputRouteState.release(new CdpSession(registrationKey), { keyUp: dispatchKeyUp, clearHover: clearForcedHover });
            } catch (error: unknown) {
                if (failure === undefined) failure = error;
            }
        }
        if (failure !== undefined) throw failure;
    }
    ```
    `dispatchKeyUp` is a function declaration later in the file (hoisted), so the order in the file is fine.
    `CdpSession` and `isAutomationContextLoss` imports stay (both still used). Remove the
    `clearForcedHoverForRegistration` import.
  - Remove `type KeyInputRoute = ...`, `heldKeysByTarget`, `targetKey`, `heldKeys`, `releaseHeldKey` (about lines
    200-216) and use the registry. `modifierMask(keys: ReadonlyMap<string, KeyInputRoute>)` stays.

    ```ts
    // before (dispatchKeyDown)
    const keys = heldKeys(cdp, sessionId);
    ...
    if (isAutomationContextLoss(error)) clearTargetInputState(cdp, sessionId);
    // after
    const keys = inputRouteState.heldKeys(cdp, sessionId);
    ...
    if (isAutomationContextLoss(error)) inputRouteState.clearTarget(cdp, sessionId);
    ```
    Same replacement at every `heldKeys(...)` call (`dispatchKeyDown`, `dispatchKeyUp`, `pressMappedKey`, `pressKey`,
    `typeMappedCharacter`), `releaseHeldKey(cdp, key, sessionId)` in `dispatchKeyUp`'s `finally`
    (`inputRouteState.releaseHeldKey`), and both `clearTargetInputState` sites (`dispatchKeyDown`,
    `dispatchKeyUp`).
  - `clearTargetInputState` is not used outside `input.ts` (verified by search), so it is removed, not re-exported.
  - `PointerButton` and `PointerRouteState` were exported from `input.ts`; only `pointer-actions.ts` imports
    `PointerButton`. Do not re-export from `input.ts`.

- [ ] **3. Edit `src/renderer/automation/hover-pseudo-state.ts`.** Remove `forcedHoverSessions`, `sessionKey` and
  `clearForcedHoverForRegistration` (its only caller was `input.ts`; the registry's `release` now iterates the
  routes). Keep `clearForcedHover` exported (the registry's `undo.clearHover`, plus the mouse paths).

    ```ts
    // before
    const forcedHoverSessions = new Set<string>();
    ...
    const key = sessionKey(cdp, sessionId);
    ...
    forcedHoverSessions.add(key);
    ...
    if (!forcedHoverSessions.has(key)) return;
    ...
    forcedHoverSessions.delete(key);
    // after
    import { inputRouteState } from "./input-route-state";
    ...
    inputRouteState.markForcedHover(cdp, sessionId);
    ...
    if (!inputRouteState.hasForcedHover(cdp, sessionId)) return;
    ...
    inputRouteState.unmarkForcedHover(cdp, sessionId);   // in the existing `finally`
    ```
    In `forceHover`, the `const key = sessionKey(...)` line is deleted; `markForcedHover` stays where
    `forcedHoverSessions.add(key)` is (after the last `CSS.forcePseudoState`, inside the `try`). In `clearForcedHover`
    drop the `key` const and keep the `try`/`catch`/`finally` as is.

- [ ] **4. Edit `src/renderer/automation/pointer-actions.ts`.** Change the import:

    ```ts
    // before
    import {
        MODIFIER_BITS, clearPointerRoute, ensurePointerState, findPointerState, getPointerState, pointerButtonsMask,
    } from "./input";
    import type { PointerButton } from "./input";
    // after
    import { MODIFIER_BITS } from "./input";
    import { buttonFlag, inputRouteState } from "./input-route-state";
    import type { PointerButton } from "./input-route-state";
    ```
    and route every state call through `inputRouteState.` (`ensurePointerState`, `getPointerState`,
    `findPointerState`, `clearPointerRoute`, `pointerButtonsMask`); the sites are in `preparePointerAction`,
    `mouseDown`, `mouseMove`, `mouseUp`, `wheel` and `dispatchMouseEvent`. To keep the diff small, a local
    destructuring is **not** allowed (methods use `this`); write `inputRouteState.x(...)`. Replace the two button
    expressions:

    ```ts
    // before (mouseDown)
    buttons: pointerButtonsMask(state) | (button === "left" ? 1 : button === "right" ? 2 : 4),
    // after
    buttons: inputRouteState.pointerButtonsMask(state) | buttonFlag(button),
    // before (mouseUp)
    const remaining = pointerButtonsMask(existing) & ~(button === "left" ? 1 : button === "right" ? 2 : 4);
    // after
    const remaining = inputRouteState.pointerButtonsMask(existing) & ~buttonFlag(button);
    ```
    `clearForcedHoverForLocator` and `preparePointerAction` keep calling `clearForcedHover` from
    `./hover-pseudo-state` (unchanged).

- [ ] **5. Edit `src/renderer/automation/mouse.ts`.** `import { buttonFlag } from "./input-route-state";` and replace
  both copies:

    ```ts
    // before (clickElement)
    const button = options.button ?? "left";
    ...
    const buttonFlag = button === "left" ? 1 : button === "right" ? 2 : 4;
    ...
    type: "mousePressed", x: action.x, y: action.y, button, buttons: buttonFlag,
    // after
    ... (delete the buttonFlag const)
    type: "mousePressed", x: action.x, y: action.y, button, buttons: buttonFlag(button),
    // before (clickAtCoordinates)
    { type: "mousePressed", ...point, button, buttons: button === "left" ? 1 : button === "right" ? 2 : 4, clickCount: count }
    // after
    { type: "mousePressed", ...point, button, buttons: buttonFlag(button), clickCount: count }
    ```
    The local `const buttonFlag` in `clickElement` is deleted so it does not shadow the import. Nothing else in
    `mouse.ts` changes (`clearForcedHover` and `forceHover` imports stay; `checkState` and the drag helpers use
    literal `buttons: 1`/`0` and are out of scope).

- [ ] **6. Callers.** No code change: `BrowserEditor.ts`, `BrowserPopupModel.ts`, `board-frame-composition.ts` and
  `BrowserEditorFacade.ts` keep importing `releaseAutomationInputs` from `automation/input`. Do not move the export to
  the new module (it needs the key dispatch and hover clear, which live in `input.ts` and `hover-pseudo-state.ts`).

- [ ] **7. Verify.**
  - `npm run typecheck` (strict gate covers `automation/`; the new module has no `!`) and `npm run lint` (import
    zones; no `await import()` was added).
  - Search that no `heldKeysByTarget`, `pointerStatesByTarget`, `forcedHoverSessions`, `pointerRouteKey`, `targetKey`,
    `sessionKey`, `clearTargetInputState`, `clearForcedHoverForRegistration` remain, and that
    `button === "left" ? 1` appears only in `buttonFlag`.
  - The integration suite needs a running Electron app, which Codex cannot start, so the owner runs
    `integration-test/tests/browser/automation/input/input.test.mjs` (held keys, buttons, hover; includes release
    paths) and `integration-test/tests/browser/popups/popups.test.mjs` (popup release) through the `ui-tests` skill.
  - Live check on a running Persephone (owner): `mouseDown` left on a browser page, then `releaseFromTestRun` (or
    close the tab) and confirm the page saw `mouseup`; hold `keyDown("Shift")` then release and confirm `keyup`;
    `hover` an element (forced `:hover`), run `releaseFromTestRun`, confirm `:hover` style is gone; hover again,
    then `mouseMove` elsewhere and confirm the forced hover is cleared by the existing pre-action clear.

## Concerns / decisions

- **`release` takes an `undo` argument.** Reason: key-up needs `dispatchKeyEvent`/electron routing in `input.ts` and
  forced-hover disable needs CDP calls in `hover-pseudo-state.ts`; importing either into the registry would create a
  cycle (both import the registry). Alternative rejected: moving key dispatch into the registry (grows the registry
  into a second `input.ts`).
- **Three maps kept inside one class** instead of one merged record per route, to keep today's lifetime semantics
  (see Design). No behaviour change; the win is one owner, one key spelling, one release.
- **The hover failure rule stays exactly as it was** (first failure of all routes, then the context-loss filter),
  even though it can drop a later real failure behind an earlier context loss. Not fixed here.
- **Menu leases are still not released by `release`** (the page's `automationMenuGuard.clearTab` / `dispose` does it,
  e.g. `BrowserEditor.releaseTab`; `releaseFromTestRun` calls `clearTab` per tab). Changing that is out of scope; a
  lease in the registry is data only.
- **BUG-7** (`forceHover` with `nth >= 1`) is untouched; it belongs to roadmap epic 2.4.
- **No agent-facing change**: no descriptor, `$help`, guide, `d.ts` or bridge change, so no `BOARD_BRIDGE_VERSION`
  bump and no i18n. No new unit tests (project policy).
- **Documentation at completion** (`/document`): `doc/architecture/folder-structure.md` lists `input.ts` as "Legacy
  input strategy implementation used by synthetic.ts", which is stale; add `input-route-state.ts` there and a row in
  `doc/architecture/key-files.md` (next to "Best-effort browser CSS hover pseudo-state forcing") and fix the
  `input.ts` description. Epic task: reviews are deferred to the epic.
- US-2358 builds `BrowserTestRun.release()` on `releaseAutomationInputs`; its signature is unchanged here, so the two
  tasks are independent (as the epic order says).

## Acceptance criteria

- [ ] `src/renderer/automation/input-route-state.ts` exists and is the only place that spells the route key, holds
  the held-key, pointer-state and forced-hover state, and defines `buttonFlag`.
- [ ] `input.ts`, `pointer-actions.ts`, `mouse.ts` and `hover-pseudo-state.ts` hold no module-level route maps and
  call `routeKey`/the registry instead of spelling `` `${registrationKey}|${sessionId ?? ""}` ``.
- [ ] `button === "left" ? 1 : button === "right" ? 2 : 4` exists exactly once (inside `buttonFlag`).
- [ ] `input.ts` header describes key layout, key dispatch and the release entry point, not only "Keyboard input".
- [ ] `releaseAutomationInputs(registrationKeys: readonly string[]): Promise<void>` keeps its name, signature and all
  five callers unchanged; release order is keys up, buttons released at the last point with the remaining mask,
  routes cleared, then forced hover cleared; context loss clears silently; the first other failure is rethrown after
  every registration has been tried.
- [ ] Forced `:hover` still persists across agent steps and is cleared only by an explicit release or the existing
  pre-action clear points.
- [ ] `npm run typecheck` (strict gate) and `npm run lint` pass; no `await import()` added.
- [ ] The `automation/input` and `popups` UI tests pass; the live checks in step 7 behave as before.

## Files changed

| File | Change |
|---|---|
| `src/renderer/automation/input-route-state.ts` | **New.** `InputRouteState`, `inputRouteState`, `routeKey`, `buttonFlag`, `buttonsMask`, `PointerButton`, `PointerRouteState`, `KeyInputRoute`, `IInputRouteUndo` |
| `src/renderer/automation/input.ts` | Fix header; remove pointer maps, held-keys map, `targetKey`, `clearTargetInputState`; `releaseAutomationInputs` delegates to the registry; key dispatch reads held keys through the registry |
| `src/renderer/automation/hover-pseudo-state.ts` | Flag moves to the registry; remove `forcedHoverSessions`, `sessionKey`, `clearForcedHoverForRegistration` |
| `src/renderer/automation/pointer-actions.ts` | Import state functions and `PointerButton` from the registry; use `buttonFlag` (2 sites) |
| `src/renderer/automation/mouse.ts` | Use `buttonFlag` (2 sites); drop the local `buttonFlag` const |
| `doc/architecture/folder-structure.md`, `doc/architecture/key-files.md` | At completion (`/document`): add the new module, fix `input.ts` description |

**Files that need no change:** `src/renderer/automation/CdpSession.ts`, `context-loss.ts`, `keyboard.ts`, `forms.ts`,
`synthetic.ts`, `locator.ts`, `input-session.ts`, `types.ts`; `src/renderer/editors/browser/BrowserEditor.ts`,
`BrowserPopupModel.ts`; `src/renderer/editors/board/frame/board-frame-composition.ts`;
`src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`; `eslint.config.mjs` and `scripts/typecheck-strict.mjs`
(no new zone, `automation/` is already strict); ai-vision descriptors, guides, `api/types/*.d.ts`, `BOARD_BRIDGE_VERSION`.
