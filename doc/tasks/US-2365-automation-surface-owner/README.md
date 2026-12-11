# US-2365: Automation method set declared once; `AutomationSurface` in `automation/`

**Epic:** [EPIC-242](../../epics/EPIC-242.md) · **Finding:** SCR-2 ([06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md)) ·
**Roadmap:** item 2.5 of the [2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (§3.8 god files only shrink;
guardrails 4, 8, 10 apply) · **Runs after:** US-2361 (agent access hook), **before** US-2366..2369.

## Goal

The 37-method automation set that browser pages, boards and `window.screen` share is declared in one `.d.ts` interface
(`IAutomationMethods`), delegated in one place in `automation/` (an `AutomationMethods` base plus a prototype helper for
the two facades that cannot extend it), and its engine `AutomationSurface` lives in `src/renderer/automation/`, which
removes the `api/` -> `scripting/` import in `api/window-screen.ts`.

## Background

### Current state (verified in code, 2026-12-11)

- `src/renderer/scripting/api-wrapper/AutomationSurface.ts` (243 lines). Imports only `automation/*`, `api/types/browser-editor`
  and `ipc/browser-ipc`, so it is allowed in `automation/` by `automationZone` (`eslint.config.mjs`, "imports only api/, core/,
  IPC, and shared contracts"; it forbids `scripting/`, `editors/`, `components/`, `content/`, `uikit/` etc.). `src/renderer/automation`
  is already in the strict folder list of `scripts/typecheck-strict.mjs`; `scripting/` and `api/` are too, so the move cannot
  regress `strictNullChecks`. Its one `options.textGone!` is moved unchanged.
- Callers of the surface (only these three; grep `AutomationSurface` in `src`): `scripting/api-wrapper/BrowserEditorFacade.ts`
  (`new AutomationSurface({ target: model.target, host: "browser", tipUrl, recordTip })`), `scripting/api-wrapper/BoardEditorFacade.ts`
  (`{ target: editor.target, host: "board" }`), `api/window-screen.ts` (`{ target: appTarget, host: "app" }`).
- The method set. `BROWSER_AUTOMATION_MEMBERS` (`scripting/ai-vision/browser-automation-members.ts`) has 37 rows:
  `snapshot click focus hover type select check uncheck clear pressKey keyDown keyUp drag fillForm setInputFiles evaluate count
  isVisible isEnabled isChecked innerText allInnerTexts boundingBox query waitForFunction waitFor screenshot networkRequests
  waitForResponse consoleMessages pageErrors clickAt mouseDown mouseMove mouseUp wheel dragTo`. `AutomationSurface` has exactly these
  plus `dialogs`, `handleDialog` and `runHostOperation` (not shared: the board answers dialogs through `boardDialogs`, the window has none).
- Per-host status today (P = plain one-line delegation to `this.automation.<name>`, O = own behaviour):

  | Host | Plain delegations (P) | Overrides (O) |
  |------|----------------------|---------------|
  | `BrowserEditorFacade` | all 37 | none. Browser also delegates `dialogs`, `handleDialog` (not shared, stay) |
  | `BoardEditorFacade` | all 37 | none. `dialogs`/`handleDialog` use `boardDialogs`/`answerBoardDialog` (own) |
  | `WindowScreen` | `snapshot click focus hover type select check uncheck clear pressKey keyDown keyUp drag fillForm setInputFiles evaluate count isVisible isEnabled isChecked innerText allInnerTexts boundingBox query waitForFunction waitFor screenshot networkRequests waitForResponse consoleMessages pageErrors` (31) | `clickAt`, `dragTo`, `mouseDown`, `mouseMove`, `mouseUp`, `wheel` (6): `runHostOperation(<name>, undefined, ...appTarget operation..., { passive: false, tip: false })`; `clickAt`/`dragTo` also pass `{ focusHost: false }` (and `validateCoordinates: false` for `dragTo`) |

  The four pointer overrides (`mouseDown/Move/Up`, `wheel`) are equivalent to the surface versions except that the window never
  forwards `options.tabId` (the window has no tabs). Keep them as overrides: removing them would let an undeclared `tabId`
  reach `ensureTargetReady`/the activity lease, which is a behaviour change.
- The shapes of the three typings (differences, member by member, versus the browser declaration in `browser-editor.d.ts`):

  | Member | `IBrowserEditor` | `IBoardEditor` | `IWindowScreen` |
  |--------|------------------|----------------|-----------------|
  | `click` | `IBrowserClickOptions` | same | `IWindowScreenClickOptions` = `Omit<IBrowserClickOptions, "checkClick">` |
  | `clickAt(position, options?)` | `IBrowserMousePosition`, `IBrowserCoordinateOptions` | options `{ tabId? }` | no `options` |
  | `dragTo` | `(points, options?: IBrowserDragTimingOptions)` | `options?: { tabId?; steps?; holdMs? }` | `(options: {from,to}, timing?: { steps?; holdMs? })` |
  | `mouseDown`/`mouseUp` | `IBrowserPointerOptions` | same | `IWindowScreenPointerOptions` (no `tabId`) |
  | `mouseMove` | `IBrowserMouseMoveOptions` | same | `IWindowScreenMouseMoveOptions` |
  | `wheel` | `IBrowserWheelOptions` | same | `IWindowScreenWheelOptions` |
  | `networkRequests` | `IBrowserNetworkRequestsOptions` | `{ tabId? }` | `{ tabId? }` |
  | all other 28 shared members | identical signature | identical | identical |

  Doc comments differ in wording per host (for example "selected page" vs "selected board frame" vs "app window"); several shared
  members have none on the board.
- Local copies of option types to remove: `TabOption` (`BrowserEditorFacade.ts` ~l.32, `BoardEditorFacade.ts` ~l.375, `api/window-screen.ts` l.18),
  `WaitOption` (`BrowserEditorFacade.ts` ~l.37), `WaitForOption` (`BoardEditorFacade.ts` ~l.379, `api/window-screen.ts` l.19,
  `AutomationSurface.ts` l.37) and the three inline `waitFor(options: {...})` literals in the `.d.ts` files and `BrowserEditorFacade.waitFor`.
- `api/types/*.d.ts` are copied to `assets/editor-types/` by `editorTypesPlugin()` in `vite.renderer.config.ts` (`syncTypes()`: copies every
  `*.d.ts` and rewrites `_imports.txt` from every `.d.ts` in the destination, `index.d.ts` last). `configure-monaco.ts` `loadEditorTypes()` loads
  every file listed in `_imports.txt`. So a new `api/types/automation.d.ts` needs no registration anywhere: running `npm start` or a build
  produces `assets/editor-types/automation.d.ts` and the new `_imports.txt` line (`assets/editor-types/` is tracked in git, commit the result).
  `src/renderer/api/types/**` is already excluded from the i18n lint (`isExcludedI18nFile`).
- `scripts/describe-tables-check.mjs` (run by `npm run lint`): `checkClass` compares a facade's own `classSurface()` with its descriptor rows in both directions
  (`descriptor row for a member the class does not implement` at the end of the function). After this task the 37 methods are no longer class members of
  `BrowserEditorFacade`/`BoardEditorFacade`, so this fails unless the script learns the new layout. `checkNamespacePair` reports
  `interface extends another interface; the check does not follow heritage` for `IWindowScreen` once it extends `IAutomationMethods`.
- Import cycle constraint: `automation/` must not import `scripting/`, so the descriptor array `BROWSER_AUTOMATION_MEMBERS` (it imports `ai-vision` and
  `shared/ai-vision-call-policy`) cannot be read from `automation/`. The name list therefore lives in `automation/` and the descriptor is checked against it (see plan step 4).

### The agent access hook (US-2361, lands first)

[US-2361](../US-2361-agent-scripts-private-pages/README.md) adds `access?: () => void` to `AutomationSurfaceOptions`, called first in the private `run()`
(the one entry for every operation, `runHostOperation` included). `BrowserEditorFacade` passes a `BrowserAgentGate` call that refuses a user's private
page for agent-origin callers (origin from `IAiCallContext`), and an agent-origin `window.screen` passes the window-screen privacy check. At the time of
writing that document does not exist yet: **re-read it before implementing and adapt every snippet marked `[US-2361]`** to the code it actually landed
(option name, where `WindowScreen` obtains its origin). This task moves the surface and keeps the hook as the surface owner's agent access hook; it adds no rule.

## Owners (guardrail 4)

| Rule | Owner (new) | Reuses |
|------|-------------|--------|
| The shared method names | `AUTOMATION_METHOD_NAMES` in `src/renderer/automation/automation-methods.ts` | exhaustiveness type-check against `IAutomationMethods` |
| The one delegation (`surface.<name>(...args)`) | `applyAutomationMethods` + `AutomationMethods` in the same file | `AutomationSurface` (moved, unchanged) |
| The shared signatures and option types | `src/renderer/api/types/automation.d.ts` (`IAutomationMethods`, `ITabOption`, `IWaitOptions`, `IWaitForOptions`) | `IBrowser*` option types stay in `browser-editor.d.ts` |
| Descriptor <-> implementation agreement | `scripts/describe-tables-check.mjs` | its existing `checkClass` / `checkNamespacePair` / `collectMembers` |
| Agent access check (hook) | `AutomationSurfaceOptions.access` (US-2361), still invoked in `AutomationSurface.run` | `BrowserAgentGate`, window-screen privacy check (US-2361) |

## Implementation plan

### 1. Move the engine

- [x] `git mv src/renderer/scripting/api-wrapper/AutomationSurface.ts src/renderer/automation/AutomationSurface.ts`.
- [x] Fix its imports for the new location (same-folder operations lose the `../../automation/` prefix; api/IPC gain the new depth):

```ts
// before (scripting/api-wrapper/)
} from "../../api/types/browser-editor";
import { clickAtCoordinates, ... } from "../../automation/mouse";
import type { PageDialogPolicy } from "../../../ipc/browser-ipc";
// after (automation/)
} from "../api/types/browser-editor";
import { clickAtCoordinates, ... } from "./mouse";
import type { PageDialogPolicy } from "../../ipc/browser-ipc";
```
  (apply the same `../../automation/x` -> `./x` rewrite to `focus`, `keyboard`, `forms`, `queries`, `page-events`, `page-state`, `navigation`, `locator`,
  `locator-reads`, `wait-for-function`, `types`).
- [x] Export the options type and drop the local wait type:

```ts
// before
type SurfaceHost = "browser" | "board" | "app";
interface AutomationSurfaceOptions { target: ...; host: SurfaceHost; tipUrl?: ...; recordTip?: ...; }
interface WaitForOption { selector?: string; ... tabId?: string; }
...
waitFor(options: WaitForOption): Promise<void> {
// after
import type { IWaitForOptions } from "../api/types/automation";
export type SurfaceHost = "browser" | "board" | "app";
export interface AutomationSurfaceOptions {
    target: IAutomationTarget & ISyntheticInputHost & Partial<ITabInfoTarget>;
    host: SurfaceHost;
    tipUrl?: (tabId?: string) => string | undefined;
    recordTip?: (url: string | undefined, operation: string) => void;
    /** [US-2361] unchanged from what US-2361 landed: runs first in run(); throws to refuse. */
    access?: () => void;
}
...
waitFor(options: IWaitForOptions): Promise<void> {
```
  Also type `consoleMessages`/`pageErrors`/`dialogs`/`handleDialog`/`setInputFiles` option parameters with `ITabOption` where they spell `{ tabId?: string }` (optional; do not change return types).
- [x] Do not touch `run()` / the `access` call placement (US-2361 owns it). No behaviour change.

### 2. `api/types/automation.d.ts` (new)

- [x] Create `src/renderer/api/types/automation.d.ts`. It holds the shared option types and `IAutomationMethods` with the **browser's** signatures and doc comments
  (signatures copied verbatim from `IBrowserEditor`; doc comments start from the browser text but are rewritten host-neutral: "the page/target" instead of "the browser tab"/"selected page", `tabId` described only as "a tab or frame id where the host has them"; see Concerns 2):

```ts
import type {
    IBrowserActionOptions, /* ...every IBrowser* type the 37 members use... */ IBrowserWaitState,
} from "./browser-editor";

/** Options that target a specific tab (browser tab, popup, or board frame). */
export interface ITabOption { tabId?: string }
/** Options for wait members: `timeout` in milliseconds. */
export interface IWaitOptions extends ITabOption { timeout?: number }
/** Exactly one of selector, text, textGone, time. */
export interface IWaitForOptions extends IWaitOptions {
    selector?: string;
    state?: IBrowserWaitState;
    text?: string;
    textGone?: string;
    time?: number;
}

/** Automation members shared by browser pages, boards and `window.screen`. */
export interface IAutomationMethods {
    /** Wait for one selector, text, textGone, or time condition; selector state defaults to attached. */
    waitFor(options: IWaitForOptions): Promise<void>;
    snapshot(options?: ITabOption & { root?: string | { ref: string }; interactive?: boolean; maxNodes?: number; maxChars?: number }): Promise<string>;
    // ...all 37 members, signatures exactly as in IBrowserEditor today...
}
```
  Cyclic `import type` between `automation.d.ts` and `browser-editor.d.ts` is fine for TypeScript and Monaco extra libs (type-only).
  `snapshot`'s option shape is the same literal as today (`{ tabId?; root?; interactive?; maxNodes?; maxChars? }`); `ITabOption &` is structurally identical.
  `IWaitForOptions.state` uses `IBrowserWaitState` (already `"attached" | "detached" | "visible" | "hidden"`).
- [x] `IBrowserEditor` (`api/types/browser-editor.d.ts` l.224): `export interface IBrowserEditor extends IAutomationMethods {`, add `import type { IAutomationMethods } from "./automation";`,
  and delete the 37 member declarations (every one is identical to the new base; the three-line `waitFor` literal at l.423-433 goes too). Keep every non-shared member
  (`navigate`, `getText`, `dialogs`, `handleDialog`, `setViewport`, tabs, test powers, ...) and their comments. The file shrinks by roughly 130 lines.
- [x] `IBoardEditor` (`api/types/board-editor.d.ts` l.151): `extends Omit<IAutomationMethods, "clickAt" | "dragTo" | "networkRequests">`, keep these three in the body exactly as today
  (`clickAt(position, options?: { tabId?: string })`, `dragTo(points, options?: { tabId?; steps?; holdMs? })`, `networkRequests(options?: { tabId?: string })`, with their board comments), delete the other 34
  duplicated declarations. `dialogs`, `handleDialog`, `switchTab`, `tabs`, `activeTab`, metadata stay. Prune the now-unused names from its `import type { ... } from "./browser-editor"`.
- [x] `IWindowScreen` (`api/types/window.d.ts` l.93): `extends Omit<IAutomationMethods, "click" | "clickAt" | "dragTo" | "mouseDown" | "mouseMove" | "mouseUp" | "wheel" | "networkRequests">`
  and keep those eight in the body exactly as today (`IWindowScreenClickOptions`, `IWindowScreenPointerOptions`, etc. stay exported; `clickAt(position)` has no options; `dragTo(options, timing?)`).
  Keep `recording`. Delete the other 29 declarations. Prune unused imports.
- [x] Doc-comment policy: signatures are identical for every member. Where a member is **not** redeclared in `IBoardEditor`/`IWindowScreen`, scripts see the browser wording (neutral
  text such as "selected page"). To keep text that states a real host difference, move the host's own comment into a redeclaration only for these members: window `hover`
  ("does not force CSS pseudo state" lives in the descriptor, not the `.d.ts`, so none needed), window `drag` (the HTML5-drag limitation sentence), window
  `consoleMessages`/`pageErrors`/`screenshot`/`evaluate`/`snapshot` (these read "the app window"/"Persephone's top-level renderer"), board `click` (hoverFirst), board `waitForResponse`, board
  `consoleMessages`/`pageErrors`. For those, add the member to the `Omit<>` list and redeclare it with the host's exact current signature and comment. Everything else takes the base comment.
  The implementer builds the final `Omit<>` lists from this rule and records the final lists in the Files Changed notes.

### 3. Delegation home in `automation/`

- [x] Create `src/renderer/automation/automation-methods.ts`:

```ts
import type { IAutomationMethods } from "../api/types/automation";
import { AutomationSurface, type AutomationSurfaceOptions } from "./AutomationSurface";

/** The one list of shared automation members. Keep equal to BROWSER_AUTOMATION_MEMBERS (describe-tables-check enforces it). */
export const AUTOMATION_METHOD_NAMES = [
    "snapshot", "click", "focus", "hover", "type", "select", "check", "uncheck", "clear",
    "pressKey", "keyDown", "keyUp", "drag", "fillForm", "setInputFiles", "evaluate", "count",
    "isVisible", "isEnabled", "isChecked", "innerText", "allInnerTexts", "boundingBox", "query",
    "waitForFunction", "waitFor", "screenshot", "networkRequests", "waitForResponse",
    "consoleMessages", "pageErrors", "clickAt", "mouseDown", "mouseMove", "mouseUp", "wheel", "dragTo",
] as const;

// Compile-time: every IAutomationMethods key is listed (extra names fail at the `as` cast sites below).
type ListedName = typeof AUTOMATION_METHOD_NAMES[number];
const everyMemberListed: [Exclude<keyof IAutomationMethods, ListedName>] extends [never] ? true : never = true;
void everyMemberListed;

type Delegate = (...args: unknown[]) => unknown;

/**
 * Adds a one-line delegation `this.automation.<name>(...args)` to the prototype for every shared member the class
 * does not define itself. The class must hold its `AutomationSurface` in `this.automation`.
 */
export function applyAutomationMethods(host: { prototype: object }): void {
    for (const name of AUTOMATION_METHOD_NAMES) {
        if (Object.prototype.hasOwnProperty.call(host.prototype, name)) continue; // host override
        Object.defineProperty(host.prototype, name, {
            configurable: true, writable: true, enumerable: false,
            value(this: { automation: AutomationSurface }, ...args: unknown[]) {
                // Names are checked against IAutomationMethods above, so the surface has this member.
                return (this.automation[name] as Delegate).apply(this.automation, args);
            },
        });
    }
}

/** Base for hosts that are not editor facades (`WindowScreen`). */
export class AutomationMethods {
    protected readonly automation: AutomationSurface;
    constructor(options: AutomationSurfaceOptions) { this.automation = new AutomationSurface(options); }
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export interface AutomationMethods extends IAutomationMethods {}
applyAutomationMethods(AutomationMethods);
```
  Implementer notes (final Omit lists: IBoardEditor omits clickAt, dragTo, click, networkRequests, waitForResponse, consoleMessages, pageErrors; IWindowScreen omits snapshot, click, clickAt, mouseDown, mouseMove, mouseUp, wheel, drag, dragTo, evaluate, screenshot, networkRequests, waitForResponse, consoleMessages, pageErrors; eslint-disable was needed on both the class and the interface): if `this.automation[name]` does not type-check against `AutomationSurface` (surface parameter types are the browser ones, which equal the base), cast through `unknown` once. Add the `eslint-disable`
  only if `npm run lint` reports `no-unsafe-declaration-merging` (tseslint `recommended` is on, `eslint.config.mjs:764`); `no-empty-object-type` is already off. Prototype methods are non-enumerable like class methods, and
  ai-vision invokes members by name (no own-property checks in `node_modules/ai-vision/dist`), so descriptor dispatch is unchanged.
- [x] `AutomationSurface` method return types stay as they are; the `.d.ts` base is the script-facing contract, the surface is the implementation. `consoleMessages`/`pageErrors`/`dialogs` currently have inferred return types; keep.

### 4. Hosts

- [x] **`api/window-screen.ts`**: replace the import and the 31 delegations; keep the 6 overrides and `recording`.

```ts
// before
import { AutomationSurface } from "../scripting/api-wrapper/AutomationSurface";
interface TabOption { tabId?: string }  interface WaitForOption extends TabOption { ... }
export class WindowScreen implements IWindowScreen {
    private readonly automation = new AutomationSurface({ target: appTarget, host: "app" });
    ...31 one-line delegations...
// after
import { AutomationMethods } from "../automation/automation-methods";
export class WindowScreen extends AutomationMethods implements IWindowScreen {
    constructor() { super({ target: appTarget, host: "app" /* [US-2361] , access: <the window-screen privacy check US-2361 added> */ }); }
    readonly recording = { ... unchanged ... };
    clickAt(position) { return this.automation.runHostOperation("clickAt", ...); }   // unchanged
    mouseDown / mouseMove / mouseUp / wheel / dragTo                               // unchanged
}
```
  Remove all type imports that only the deleted delegations used (keep those the 6 overrides use: `IBrowserPointerTarget`, `IBrowserPointerOptions`, `IBrowserMouseMoveOptions`, `IBrowserWheelOptions`, `IBrowserWheelDelta`). The
  import `../scripting/...` is gone. `WindowScreen` is constructed with no arguments today; check its construction site (`api/window.ts`, grep `new WindowScreen`) and keep it argument-free unless US-2361 added one.
  Any `instanceof`/field access of `automation` outside the class: none today (field is private).
- [x] **`scripting/api-wrapper/BrowserEditorFacade.ts`**: change the import to `../../automation/AutomationSurface`; add `import { applyAutomationMethods } from "../../automation/automation-methods";` and
  `import type { IAutomationMethods, ITabOption, IWaitOptions } from "../../api/types/automation";`. Delete the 37 delegations (current lines: `evaluate` 264, `snapshot` 266-276, `count`..`waitForFunction` 356-364, `click` 371,
  `hover` 374, `type` 377, `select` 380, `screenshot` 383, `focus`..`drag` 385-392, `fillForm` 394, `setInputFiles` 396, `networkRequests` 409, `check` 416, `consoleMessages`/`pageErrors` 552-558, `uncheck`/`clear` 560-562,
  `waitFor` 577-586, `waitForResponse` 600, `pressKey`/`keyDown`/`keyUp` 608-616; search by name). Keep `dialogs`, `handleDialog` (browser-only, not in `IAutomationMethods`), and every host operation
  (`navigate`, `back`, `getText`..`exists`, `setViewport`, `waitForSelector`, `waitForNavigation`, `waitForURL`, `wait`, ...). Replace local `TabOption`/`WaitOption` with `ITabOption`/`IWaitOptions` (the
  `BrowserNavigationOptions extends IWaitOptions, NavigationWaitOptions` line stays). After the class:

```ts
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export interface BrowserEditorFacade extends IAutomationMethods {}
applyAutomationMethods(BrowserEditorFacade);
```
  Prune the now unused `IBrowser*` type imports (the long line 12 shrinks a lot). The constructor keeps `this.automation = new AutomationSurface({ ... })` and **[US-2361]** its `access:` hook as landed.
  Keep the field name `automation` (the helper reads `this.automation`).
- [x] **`scripting/api-wrapper/BoardEditorFacade.ts`**: same pattern. Delete the 37 delegations (current `snapshot` 136-142 through `pageErrors` 235-237, except `dialogs`, `handleDialog`, `switchTab`, getters), the local `TabOption`/`WaitForOption`
  (l.375-386; use `ITabOption` for `dialogs`/`handleDialog`), prune imports, change the surface import, append `export interface BoardEditorFacade extends IAutomationMethods {}` + `applyAutomationMethods(BoardEditorFacade);`.
  The class `implements IBoardEditor` whose `clickAt`/`dragTo`/`networkRequests` are narrower than the merged `IAutomationMethods` versions: assignable (method parameter bivariance, narrower optional parameter), so no override is needed at runtime.
  Board has no `access` hook (US-2361 scope); do not add one here.
- [x] `window.screen` privacy and the browser gate remain exactly where US-2361 put them; this task only passes the same option through the new constructor/base.

### 5. `scripts/describe-tables-check.mjs` learns the new layout

- [x] Constants: `const AUTOMATION_METHODS_FILE = "src/renderer/automation/automation-methods.ts"; const AUTOMATION_TYPES = \`${TYPES}/automation.d.ts\`;`
- [x] `automationMethodNames()`: read `AUTOMATION_METHOD_NAMES` with `declarationsByName(AUTOMATION_METHODS_FILE)`, `unwrap()` (handles `as const`), require an array literal of string literals, else push a diagnostic (`dynamic automation method list`).
- [x] `inheritedSurface(className, file)`: returns the name set when the file contains a top-level statement `applyAutomationMethods(<className>)` (expression statement whose callee is the identifier `applyAutomationMethods` and whose first argument is the identifier `className`), else empty. When non-empty also require that the class declares a member named `automation` (property), else diagnostic `<Class>: applyAutomationMethods needs an "automation" field`.
- [x] In `checkClass`: build `surface = classSurface(classDeclaration)` then for each inherited name add `surface.set(name, "method")` unless the class defines it itself (override stays authoritative). Existing both-direction loops then work unchanged: a row without a class/inherited member fails, a member without a row fails.
- [x] New check `checkAutomationNames()` (call once in the Run section): (a) every name in `AUTOMATION_METHOD_NAMES` has a row in `BROWSER_AUTOMATION_MEMBERS` (collect it with `collectMembers` from `scripting/ai-vision/browser-automation-members.ts`, const `BROWSER_AUTOMATION_MEMBERS`, which the existing `.map(member => ({...}))` handling already follows) and vice versa; (b) the members of `IAutomationMethods` in `api/types/automation.d.ts` equal the list (reuse the `iface.members` loop of `checkNamespacePair`).
- [x] `checkNamespacePair`: replace the "does not follow heritage" diagnostic with a heritage follower. For each `heritageClauses` type `T`: if `T` is `Omit<IAutomationMethods, "a" | "b">` or `IAutomationMethods`, add the interface's members from `automation.d.ts` minus the omitted keys (literal string union); any other heritage still produces the diagnostic, so the check never silently skips an unknown base. `IWindowScreen` is checked as before (own members + inherited non-omitted ones); the omitted ones are redeclared in its body and counted there.
- [x] Update the header comment of the script, and `doc/standards/ai-vision-descriptors.md` (the passage describing what the check covers) with one sentence on the inherited automation methods.
- [x] Verify: `npm run describe-tables:check` passes; temporarily remove one name from `AUTOMATION_METHOD_NAMES`, rename one in `BROWSER_AUTOMATION_MEMBERS`, and drop `applyAutomationMethods(BoardEditorFacade)` in turn (each must fail with a specific message), then revert.

### 6. Docs touched by the move (developer docs only; the `/document` step finishes them)

- [x] `doc/architecture/overview.md` "Dependency Rules" item 2 (l.371): **API -> scripting: 8 imports** (was 9; the removed one is `api/window-screen.ts`). Keep the sentence about script startup, runners and AI-call integration. No zone exception existed only for this edge (`api/` has no `scripting/` zone); verify with `grep -n "scripting" eslint.config.mjs` after the move that nothing else needs editing.
- [x] `doc/architecture/key-files.md` rows at ~l.288, 307, 900: `AutomationSurface` path -> `/src/renderer/automation/AutomationSurface.ts`; add `/src/renderer/automation/automation-methods.ts` and `/src/renderer/api/types/automation.d.ts` to the shared-automation row (~l.669). `doc/architecture/folder-structure.md` (~l.914 remove from `api-wrapper/`, add to the `automation/` tree at ~l.955, add `automation.d.ts` to the types tree ~l.371), `doc/architecture/scripting.md` (~l.751, 1531), `doc/architecture/browser-editor.md` (~l.1742-1750, 1833 paths).

## Concerns / Decisions

1. **Name list direction.** The review wants the list "derived from `BROWSER_AUTOMATION_MEMBERS`". `automationZone` forbids `automation/` importing `scripting/`, and that table imports `ai-vision` and `shared/ai-vision-call-policy`. Decision: the list lives in `automation/` (`AUTOMATION_METHOD_NAMES`) and the descriptor is *checked against it* by `describe-tables-check` (both directions, in `npm run lint`) plus the compile-time exhaustiveness check against `IAutomationMethods`. Drift cannot reach main without a lint failure. Moving the descriptor table into `automation/` is rejected (it is agent-facing text and belongs to `scripting/ai-vision`).
2. **Doc comments (decided by the epic owner).** The shared `IAutomationMethods` comments in `api/types/automation.d.ts` are written host-neutral: say "the page/target", never "the browser tab" or "selected page"; mention `tabId` only as "a tab or frame id where the host has them". Board and window script IntelliSense must not read browser-only wording. Host redeclarations (via `Omit<>`) are kept only where behaviour really differs, as listed in step 2. Signatures are identical; the member order in agent hints is driven by descriptors, not `.d.ts`, so it does not change.
3. **Declaration merging.** Needed so `implements IBrowserEditor`/`IBoardEditor` still checks against facades whose members are attached at runtime. The one-line `eslint-disable` (with reason) is added only if lint demands it.
4. **`BrowserEditorFacade` size.** Today 632 lines: removing 37 one-liners plus the `IBrowser*` import line drops it by roughly 90-110 lines (SCR-3/SCR-5 do the remaining shrink); `browser-editor.d.ts` (583 lines) drops by roughly 130, `board-editor.d.ts` (234) by roughly 60, `window.d.ts` by about 50.
5. **No `BOARD_BRIDGE_VERSION` bump.** Nothing in `window.persephone` or the board bridge changes; `IBoardEditor` here is the script typing, not the board bridge. No unit tests (project rule); verification is typecheck, lint and one live pass.
6. **Dependency on US-2361.** If US-2361 renamed the hook or changed how `WindowScreen` gets its caller origin, follow its code. The invariant to preserve: every `run()`-routed operation (including `runHostOperation`) still calls the hook first, for browser and window.

## Acceptance criteria

- [x] `src/renderer/scripting/api-wrapper/AutomationSurface.ts` no longer exists; `src/renderer/automation/AutomationSurface.ts` does; `grep -rn "api-wrapper/AutomationSurface" src` is empty; `api/window-screen.ts` imports nothing from `scripting/`.
- [x] The 37 shared signatures are declared once (`IAutomationMethods`); `IBrowserEditor`, `IBoardEditor`, `IWindowScreen` extend it and redeclare only members that differ; no `TabOption`/`WaitOption`/`WaitForOption` local copy remains in `BrowserEditorFacade.ts`, `BoardEditorFacade.ts`, `window-screen.ts`, `AutomationSurface.ts`.
- [x] The delegation is written once (`applyAutomationMethods` in `automation/automation-methods.ts`); `WindowScreen` extends `AutomationMethods` and keeps only its 6 overrides; the two facades call `applyAutomationMethods` and keep only host members.
- [x] `npm run typecheck` (strictNullChecks gate), `npm run lint` (includes `describe-tables:check` and the import zones) pass; the three deliberate breakages in step 5 are each caught.
- [x] `assets/editor-types/automation.d.ts` exists and is listed in `_imports.txt` after a dev start or build; in a live Persephone, Monaco shows IntelliSense for `page.editor.click(`, a board `editor.clickAt(` (options `{ tabId }` only) and `app.window.screen.waitFor({` (with `selector`, `state`, `text`, `textGone`, `time`, `timeout`, `tabId`).
- [ ] Live check (Persephone MCP, after `npm start`): `call` on `pages[i].editor.$help` and `window.screen.$help` print the same member lists/order as before; `await app.window.screen.snapshot()`, a browser page `click`/`count`/`waitFor`, and a board `snapshot` all work; `window.screen.clickAt({x,y})` still takes no options; the US-2361 private-page refusal still fires for an agent-origin script on a private page.
- [x] `doc/architecture/overview.md` states API -> scripting: 8 imports; key-files/folder-structure/scripting/browser-editor docs carry the new paths.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/scripting/api-wrapper/AutomationSurface.ts` -> `src/renderer/automation/AutomationSurface.ts` | move; relative imports; export `AutomationSurfaceOptions`, `SurfaceHost`; `IWaitForOptions`; keeps `access` hook |
| `src/renderer/automation/automation-methods.ts` | new: `AUTOMATION_METHOD_NAMES`, `applyAutomationMethods`, `AutomationMethods` |
| `src/renderer/api/types/automation.d.ts` | new: `ITabOption`, `IWaitOptions`, `IWaitForOptions`, `IAutomationMethods` |
| `src/renderer/api/types/browser-editor.d.ts` | `IBrowserEditor extends IAutomationMethods`; 37 declarations removed |
| `src/renderer/api/types/board-editor.d.ts` | `IBoardEditor extends Omit<IAutomationMethods, ...>`; duplicates removed |
| `src/renderer/api/types/window.d.ts` | `IWindowScreen extends Omit<IAutomationMethods, ...>`; duplicates removed |
| `src/renderer/api/window-screen.ts` | extends `AutomationMethods`; 31 delegations and local option types removed; scripting import removed |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | 37 delegations and local option types removed; merge interface + `applyAutomationMethods` |
| `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` | same |
| `scripts/describe-tables-check.mjs` | inherited automation surface, `checkAutomationNames`, heritage following |
| `assets/editor-types/automation.d.ts`, `assets/editor-types/_imports.txt`, changed copies of `browser-editor.d.ts`, `board-editor.d.ts`, `window.d.ts` | generated by `editorTypesPlugin`; commit the result |
| `doc/architecture/overview.md`, `key-files.md`, `folder-structure.md`, `scripting.md`, `browser-editor.md`, `doc/standards/ai-vision-descriptors.md` | paths, edge count, check description |

## Files that need NO change

`eslint.config.mjs` (the moved surface only imports `api/`, IPC and `automation/`, all allowed by `automationZone`; no zone exception to add or remove), `scripts/typecheck-strict.mjs` (`automation/`, `api/`, `scripting/` already strict),
`vite.renderer.config.ts` and `configure-monaco.ts` (the new d.ts is picked up automatically), `scripting/ai-vision/browser-automation-members.ts` and every descriptor/help text, `ai-vision/namespaces/window-screen.ts`,
`api-wrapper/browser/browser-editor-facade-definitions.ts`, `board-editor-facade-definitions.ts`, `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS`, `src/shared/ai-vision-call-policy.ts` and `src/main/mcp/tools/call-tools.ts` (SCR-1 is separate), every `automation/*` operation module,
`BrowserTargetModel`/`BoardTargetModel`/`AppTargetModel`, `BOARD_BRIDGE_VERSION`, `assets/guides/` (no user-visible change).
