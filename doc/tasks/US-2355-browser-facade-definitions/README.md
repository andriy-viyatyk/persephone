# US-2355: Browser facade definitions and script-side sub-facades

**Epic:** [EPIC-240](../../epics/EPIC-240.md) (findings SCR-3, SCR-4 (move only), BRW-5 (move only) in
[06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md) and
[04-browser.md](../../reviews/refactoring-2026-12/04-browser.md))
**Status:** Planned. First task of EPIC-240 (US-2355 -> US-2356 -> US-2358).

## Goal

Split `BrowserEditorFacade` along the script/model line: its descriptor tables move to
`scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`, the three agent-facing sub-facades move their
script halves (descriptor, argument validation, access-check call) into `scripting/api-wrapper/browser/` while their
CDP/registration halves stay in `editors/browser/`, and the init-script trio, the repeated tab-option check and the
magic identity index each get one owner. **No behaviour change and no agent-visible text change**: every `$describe` row,
`$help`, error message and refusal stays byte-identical, and `$describe` member order stays exactly as today.

## Background

### Where things are today (verified against the code)

`src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` is 814 lines (790 once US-2359 lands, see Coordination).
It holds:

- Descriptor data: `APP_MEMBER`, `PAGE_ORIGIN_NOTE`, `BROWSER_EDITOR_MEMBERS` (56 rows), `BROWSER_ELEMENTS`,
  `BROWSER_EDITOR_HELP` (about 130 lines together, top of the file).
- The init-script trio `addInitScript`, `removeInitScript`, `clearInitScripts`, each with an inline copy of the tab
  options check.
- Five copies of the `{ tabId? }` shape check that throws `"Invalid browser tab options"`: `fullscreenKey`,
  `addInitScript`, `removeInitScript`, `clearInitScripts`, `storageState`. Three copies of "default to the active tab,
  throw `No active browser tab.`, `assertTabId`": the same three init-script methods.
- `identityIndex: BROWSER_AUTOMATION_MEMBERS.length + 16`.
- Four private wrappers `aiVisionDocumentRefusal`, `aiVisionChangedRefusal`, `aiVisionMissingRefusal`,
  `aiVisionUnavailableRefusal`. Verified by grep over `src/`: nothing in the facade (or anywhere) calls the facade's
  private versions; `BrowserPageRemote.ts` defines and calls its own public methods of the same names (they stay).

`src/renderer/editors/browser/` holds the EPIC-207 collaborators. Importers (grep over the whole repo, excluding
`doc/reviews/`): **every one of them is imported only by `BrowserEditorFacade.ts`**, with one exception,
`BrowserEditor.ts` which imports `releaseBrowserClipboardTab` from `BrowserClipboardFacade.ts` (line `import {
releaseBrowserClipboardTab } from "./BrowserClipboardFacade"`, called in `releaseTab`).

| Class / file | What it is | Test-run state it creates |
|---|---|---|
| `BrowserStorageFacade.ts` | Descriptor + `clear`/`set` via `cdp().evaluate`, private-page check | none |
| `BrowserClipboardFacade.ts` | Descriptor + `arm`/`readText`/`writeText`/`clearClipboardForTestRun`; module `WeakMap` of per-tab init-script ids; `releaseBrowserClipboardTab` | init script per tab (recorder) |
| `BrowserClock.ts` | Descriptor + `install`/`fastForward`/`uninstall`; module `WeakMap` registry of per-tab init-script ids with a state subscription | init script per tab (fake clock) |
| `BrowserStorageState.ts` | `capture()` (read cookies and Web Storage), `applyForTestRun()` (set cookies, register a seeding init script and return its id), `validateStorageState` | init script (seeding) |
| `BrowserRequestRoutes.ts` | `add`/`remove` page routes, option and action validation | routes |
| `BrowserDownloadCapture.ts` | `wait()` for one download, test-power check twice, timeout validation | none |

### The describe check already sees the three sub-facades

The task brief and SCR-4 say the sub-facades are invisible to `scripts/describe-tables-check.mjs`. That was fixed by
US-2328: the script lists them in `EXTRA_DESCRIBED_CLASSES` (hard-coded `editors/browser/` paths) and in
`SUBHOST_CLASSES` (`storage` -> `BrowserStorageFacade`, `clipboard` -> `BrowserClipboardFacade`, used for the
`storage.set` / `clipboard.readText` / `clipboard.writeText` call-policy keys). Current output:
`Describe tables match: 28 facades, 7 namespace pairs, 22 call-policy keys.` What this task must do is keep that count
at 28 after the move, replace the hard-coded old paths, and make a new sub-facade file need no script edit.

### Import rules (checked in `eslint.config.mjs`)

- `scripting/` -> `editors/browser/` is allowed: no zone targets `scripting` as an importer except the generic
  `uiImportZone` (nothing imports `ui/`) and the zones where `scripting` is a forbidden *source* for `content/`,
  `components/`, `audio/`, `guides/`, `i18n/`, `automation/`, `theme/`. The facade already imports `editors/browser/*`
  statically, and so will the new files.
- `editors/` -> `scripting/` has no ESLint zone either (`BrowserPageRemote.ts`, `BrowserPopupModel.ts` already import
  `scripting/`), but EPIC-240 sets it as the layering rule: **this task adds no `editors/ -> scripting/` import.**
  `BrowserEditor.ts` keeps importing a model-half file only.
- `scripting/` is in `scripts/typecheck-strict.mjs`, so the new `scripting/api-wrapper/browser/*.ts` files must pass
  `strictNullChecks`. `editors/browser/` is not listed, but write the new model-half files strict-clean anyway.
- `isExcludedI18nFile` already excludes everything under `scripting/api-wrapper/` (subfolders included): no i18n lint
  change.

### Placement rule (EPIC-240 Design) applied to each class

Rule: state that the test run must later undo (init-script registrations, routes, clock, clipboard recorder) stays
reachable from the model, so US-2358's `BrowserTestRun` can undo it without going through a facade; descriptors,
argument validation and the access-check call go to scripting.

| Class | Decision | Reason |
|---|---|---|
| `BrowserStorageFacade` | **Moves whole** to `scripting/api-wrapper/browser/` (class name unchanged) | It creates no registration; `clear`/`set` are one `cdp().evaluate` each. A model half would be a class around two string templates. `StorageArea` type moves with it (no other importer). |
| `BrowserClipboardFacade` | **Splits.** Script half stays `BrowserClipboardFacade` in `scripting/api-wrapper/browser/`; model half becomes `editors/browser/BrowserClipboardRecorder.ts` | The recorder registration (`addInitScript` id per tab) is run state; `releaseBrowserClipboardTab` is called by `BrowserEditor.releaseTab`. |
| `BrowserClock` | **Splits.** Script half becomes `BrowserClockFacade` in `scripting/api-wrapper/browser/`; model half becomes `editors/browser/BrowserPageClock.ts` | The fake-clock registry (init-script id per tab, state subscription) is run state. The descriptor `kind` stays `"BrowserClock"` (agent-visible). |
| `BrowserStorageState` | **Stays** in `editors/browser/` | `applyForTestRun` registers the seeding init script and returns its id: the same kind of state, and `PageInitFeature` (US-2358) will build on it. It has no descriptor. `capture()` shares the file and `validateStorageState`; splitting them would separate one workflow. Facade-only importer today is not a reason to move a class the run owner will need. |
| `BrowserRequestRoutes` | **Stays** in `editors/browser/` | Routes are run state (`BrowserTestRun` records and removes them). Its option/action validation guards the CDP wire message, so it must run for any caller, including the run owner. |
| `BrowserDownloadCapture` | **Moves whole** to `scripting/api-wrapper/browser/` | One-shot wait, no registration to undo, no run state; it is argument validation, an access check and one CDP call. |
| `BrowserTestPowerAdoption`, `BrowserTestAdoptionConsent` | **Stay**, untouched | Model-side adoption (US-2317, D1); US-2356/2358 own them. |

## Implementation plan

Order matters only for step 1 (the anchor must exist before the facade uses it). Preserve each existing file's line
endings. Use `git mv` for the moved files so history follows them.

### 1. `identityAfter` anchor in `EditorFacadeBase.ts`

Verified: `BROWSER_EDITOR_MEMBERS` index 0-based is popups 0, closePopup 1, fullscreen 2, exitFullscreen 3, siteActions 4,
runSiteAction 5, chooseSiteActionResult 6, siteExtensionTrustPrompt 7, attachTestExtension 8, addInitScript 9,
removeInitScript 10, clearInitScripts 11, storageState 12, route 13, unroute 14, **unrouteAll 15**, **waitForDownload
16**. `identityIndex: BROWSER_AUTOMATION_MEMBERS.length + 16` therefore inserts `id`/`name` immediately after
`unrouteAll` and before `waitForDownload`. `identityAfter: "unrouteAll"` produces the same position
(index of `unrouteAll` + 1). No row named `unrouteAll` exists in `BROWSER_AUTOMATION_MEMBERS` or the alias members
(grep). `BoardEditorFacade` has the same pattern (`identityIndex: BROWSER_AUTOMATION_MEMBERS.length +
BOARD_AUTOMATION_TAB_MEMBERS.length`); it is out of scope and stays (US-2359 is editing that file).

`src/renderer/scripting/api-wrapper/EditorFacadeBase.ts`

```ts
// before
export interface EditorFacadeDescription {
    ...
    identitySummaries?: { id: string; name: string };
    identityIndex?: number;
    ...
}
...
if (description.identitySummaries) {
    members.splice(description.identityIndex ?? 0, 0,
        { name: "id", kind: "property", summary: description.identitySummaries.id },
        { name: "name", kind: "property", summary: description.identitySummaries.name });
}

// after
export interface EditorFacadeDescription {
    ...
    identitySummaries?: { id: string; name: string };
    /** Position of `id`/`name`: a number, or after the member with this name (survives rows added before it). */
    identityIndex?: number;
    identityAfter?: string;
    ...
}
...
if (description.identitySummaries) {
    members.splice(identityPosition(description, members), 0,
        { name: "id", kind: "property", summary: description.identitySummaries.id },
        { name: "name", kind: "property", summary: description.identitySummaries.name });
}

function identityPosition(description: EditorFacadeDescription, members: readonly IAiMember[]): number {
    if (description.identityAfter === undefined) return description.identityIndex ?? 0;
    const anchor = members.findIndex(member => member.name === description.identityAfter);
    if (anchor < 0) throw new Error(`${description.kind}: identityAfter "${description.identityAfter}" names no member.`);
    return anchor + 1;
}
```

`identityIndex` stays for the 22 facades that use 0 and for `BoardEditorFacade`. The `throw` is a developer-time failure
(static table), loud on the first `$describe` after a rename; it is not an agent-visible path.

### 2. `resolveTabOption` and `assertTabOptions` on `BrowserTargetModel`

`src/renderer/editors/browser/BrowserTargetModel.ts` (it owns `assertTabId`). Two methods, so the exact text
`"Invalid browser tab options"` is spelled once, and the shape check can be used alone by the two sites that cannot use
the full resolve (see the site table).

```ts
// add next to assertTabId
/** Throws "Invalid browser tab options" unless `options` is undefined or an object whose tabId is undefined or a string. */
assertTabOptions(options: unknown): void {
    if (options === undefined) return;
    if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("Invalid browser tab options");
    const tabId = (options as { tabId?: unknown }).tabId;
    if (tabId !== undefined && typeof tabId !== "string") throw new Error("Invalid browser tab options");
}

/** Validates `{ tabId? }`, defaults to the active tab, asserts the id: the shared start of every tab-scoped member. */
resolveTabOption(options: { tabId?: string } | undefined, method: string): string {
    this.assertTabOptions(options);
    const tabId = options?.tabId ?? this.model.state.get().activeTabId;
    if (!tabId) throw new Error("No active browser tab.");
    this.assertTabId(tabId, method);
    return tabId;
}
```

Equivalence with the current inline text: current condition is `options !== undefined && (!options || typeof options !==
"object" || Array.isArray(options) || (options.tabId !== undefined && typeof options.tabId !== "string"))`. Same set of
inputs throws (null, 0, "", arrays, non-objects, non-string tabId). `options?.tabId ?? activeTabId` is unchanged, so an
empty-string `tabId` still reaches `!tabId` and throws `No active browser tab.` as today.

Per-site table (every row verified in the code; "label" is the second argument of `assertTabId`):

| Site (today) | Current order and texts | After | Difference kept |
|---|---|---|---|
| `fullscreenKey` (facade) | shape check -> `requireAgentAccess()` -> `tabId = options?.tabId ?? active` -> popup refusal `fullscreen() acts on the active tab only; popup IDs are not supported.` -> `Browser tab must be active and visible` (also when no active tab) -> `Browser tab is hidden or unavailable` | `this.model.target.assertTabOptions(options);` then the rest unchanged | **Cannot use `resolveTabOption`**: no `No active browser tab.` (it says `Browser tab must be active and visible`), no `assertTabId` (popup and unknown ids get the texts above). Shape check stays before the access check. |
| `addInitScript` (facade) | access -> `Init script source must be a string.` (TypeError) -> shape -> default tab / `No active browser tab.` -> `assertTabId(.., "addInitScript()")` -> `ensureReady` -> CDP | moves into `BrowserInitScripts.add` (step 4); `resolveTabOption(options, "addInitScript()")` | none; `ensureReady` stays (a fresh tab has no guest) |
| `removeInitScript` (facade) | access -> `Init script ID must be a string.` (TypeError) -> shape -> default / none -> `assertTabId(.., "removeInitScript()")` -> CDP (**no `ensureReady`**) | `BrowserInitScripts.remove`; label `"removeInitScript()"` | no `ensureReady`, as today |
| `clearInitScripts` (facade) | access -> shape -> default / none -> `assertTabId(.., "clearInitScripts()")` -> CDP (no `ensureReady`) | `BrowserInitScripts.clear`; label `"clearInitScripts()"` | no `ensureReady`, as today |
| `storageState` (facade) | shape -> `assertTabId(options.tabId, "storageState()")` **only when `tabId` is given** -> `capture(tabId)` (test-power refusal, then `findTab(tabId ?? active)`, `No active browser tab.` there) | `this.model.target.assertTabOptions(options); if (options?.tabId !== undefined) this.model.target.assertTabId(options.tabId, "storageState()");` | **Cannot use `resolveTabOption`**: it would throw `No active browser tab.` before `capture` gets to the test-power refusal, and would assert the active id too. An unknown `tabId` is still reported before the refusal, as today. |

Sites that look similar but are **not** changed (different order, different labels, no shape check; the access-check
calls in them belong to US-2356): `BrowserRequestRoutes.selectedTab` (labels `route()` / `unroute()`, receives a
`tabId` split from route options), `BrowserDownloadCapture` (`waitForDownload()`), `BrowserClipboardFacade.requireAccess`
(`clipboard`), `BrowserClock.activeTabId` (the `No active browser tab.` check comes before the private-page check;
labels `clock.install()` / `clock.fastForward()` / `clock.uninstall()`), `BrowserStorageState.capture`/`applyForTestRun`.
Leave a one-line comment on `resolveTabOption` naming these as candidates for the gate helper of US-2356.

### 3. Move the descriptor data: `browser-editor-facade-definitions.ts`

Create `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`, same shape as
`board-editor-facade-definitions.ts` (exported constants, no behaviour). Move **verbatim** (cut and paste, then fix only
relative import depth):

- `APP_MEMBER` (export; the board file exports its own `APP_MEMBER` with different text, they are separate modules)
- `PAGE_ORIGIN_NOTE` (export; used by `getAiVisionProxy` as `originNote`)
- `BROWSER_EDITOR_MEMBERS`
- `BROWSER_ELEMENTS`
- `BROWSER_EDITOR_HELP`

Imports of the new file (from `scripting/api-wrapper/browser/`, so one level deeper than the board file):

```ts
import type { IAiElementDeclaration, IAiMember } from "ai-vision";
import { callSensitivePolicy, callWaitPolicy, type IPersephoneAiMember } from "../../../../shared/ai-vision-call-policy";
```

Keep the `callSensitivePolicy("addInitScript")`, `callSensitivePolicy("storageState")`,
`callSensitivePolicy("applyStorageStateForTestRun")`, `callSensitivePolicy("clearClipboardForTestRun")` and
`callWaitPolicy(...)` initializers exactly (the describe check requires `helper("<key>")` with a string literal and
resolves the helper through the *row's own file* imports; the relative path above resolves to
`src/shared/ai-vision-call-policy.ts`, which is what the check compares against).

`BrowserEditorFacade.ts`:

```ts
// before
const APP_MEMBER: IAiMember = { ... };
const PAGE_ORIGIN_NOTE = "...";
...
const BROWSER_EDITOR_MEMBERS: readonly IPersephoneAiMember[] = [ ... 56 rows ... ];
const BROWSER_ELEMENTS: readonly IAiElementDeclaration[] = [ ... ];
const BROWSER_EDITOR_HELP = `...`;

// after
import { APP_MEMBER, BROWSER_EDITOR_HELP, BROWSER_EDITOR_MEMBERS, BROWSER_ELEMENTS, PAGE_ORIGIN_NOTE } from "./browser/browser-editor-facade-definitions";
```

Then prune now-unused imports in the facade: `callSensitivePolicy`, `callWaitPolicy`, `IPersephoneAiMember`,
`IAiElementDeclaration`, `IAiMember` (check each with the TypeScript unused-import error / ESLint; keep `IAiVisible`,
`IAiVisionDescriptor`, `IAiNodeShape`, `IAiVisionShape`, `createRemoteProxy`, `DEFAULT_MAX_LENGTH`). The interfaces
`TabOption`, `WaitOption`, `BrowserNavigationOptions` stay in the facade (behavioural types, not descriptors).

`$describe` descriptor change in the facade (`get aiVision()`), the only edit there:

```ts
// before
identityIndex: BROWSER_AUTOMATION_MEMBERS.length + 16,
// after
identityAfter: "unrouteAll",
```

The check (`scripts/describe-tables-check.mjs`) follows `BROWSER_EDITOR_MEMBERS` through the relative import
(`resolveImport` + `declarationsByName`), and skips the identifier `APP_MEMBER` by name wherever it is declared: no
script change is needed for this step.

### 4. `BrowserInitScripts` collaborator (SCR-3)

New `src/renderer/editors/browser/BrowserInitScripts.ts`, next to `BrowserRequestRoutes` (placement: init-script ids are
run state; US-2358's `BrowserTestRun` records and removes them, so it must be reachable from the model). It holds tab
resolution, `ensureReady` and the CDP call; the access check stays in the facade (US-2356 replaces it with the gate).

```ts
import type { BrowserEditor } from "./BrowserEditor";

/** Init-script management for one browser page: tab resolution, readiness and the CDP call. */
export class BrowserInitScripts {
    constructor(private readonly model: BrowserEditor) {}

    async add(source: string, options?: { tabId?: string }): Promise<string> {
        if (typeof source !== "string") throw new TypeError("Init script source must be a string.");
        const tabId = this.model.target.resolveTabOption(options, "addInitScript()");
        // A tab that has not loaded yet (fresh page, inactive window) has no guest WebContents to register on.
        await this.model.target.ensureReady(tabId);
        return this.model.target.cdp(tabId).addInitScript(source);
    }

    async remove(id: string, options?: { tabId?: string }): Promise<boolean> {
        if (typeof id !== "string") throw new TypeError("Init script ID must be a string.");
        const tabId = this.model.target.resolveTabOption(options, "removeInitScript()");
        return this.model.target.cdp(tabId).removeInitScript(id);
    }

    async clear(options?: { tabId?: string }): Promise<number> {
        const tabId = this.model.target.resolveTabOption(options, "clearInitScripts()");
        return this.model.target.cdp(tabId).clearInitScripts();
    }
}
```

Facade (the access check stays first, so the order access -> type check -> options is unchanged):

```ts
// before (addInitScript; remove/clear are the same shape, 10 and 9 lines)
async addInitScript(source: string, options?: { tabId?: string }): Promise<string> {
    this.requireAgentAccess();
    if (typeof source !== "string") throw new TypeError("Init script source must be a string.");
    if (options !== undefined && (...)) throw new Error("Invalid browser tab options");
    const tabId = options?.tabId ?? this.model.state.get().activeTabId;
    if (!tabId) throw new Error("No active browser tab.");
    this.model.target.assertTabId(tabId, "addInitScript()");
    await this.model.target.ensureReady(tabId);
    return this.model.target.cdp(tabId).addInitScript(source);
}

// after
async addInitScript(source: string, options?: { tabId?: string }): Promise<string> {
    this.requireAgentAccess();
    return this.initScripts.add(source, options);
}
async removeInitScript(id: string, options?: { tabId?: string }): Promise<boolean> {
    this.requireAgentAccess();
    return this.initScripts.remove(id, options);
}
async clearInitScripts(options?: { tabId?: string }): Promise<number> {
    this.requireAgentAccess();
    return this.initScripts.clear(options);
}
```

Add `private readonly initScripts: BrowserInitScripts;` and `this.initScripts = new BrowserInitScripts(model);` beside
`requestRoutes`. The instance holds no state, so US-2358 can construct its own over the same model.

Use the new target methods in the other two sites:

```ts
// fullscreenKey, before
if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options)
    || (options.tabId !== undefined && typeof options.tabId !== "string"))) throw new Error("Invalid browser tab options");
// after
this.model.target.assertTabOptions(options);

// storageState, before
if (options !== undefined && (...)) throw new Error("Invalid browser tab options");
if (options?.tabId !== undefined) this.model.target.assertTabId(options.tabId, "storageState()");
// after
this.model.target.assertTabOptions(options);
if (options?.tabId !== undefined) this.model.target.assertTabId(options.tabId, "storageState()");
```

### 5. Delete the four dead refusal wrappers

Delete `aiVisionDocumentRefusal`, `aiVisionChangedRefusal`, `aiVisionMissingRefusal`, `aiVisionUnavailableRefusal`
(private methods between `getAiVisionProxy` and `get url`). Grep confirmed no caller in the facade; leave
`BrowserPageRemote`'s public methods alone.

### 6. Move the sub-facades

All new files are in `src/renderer/scripting/api-wrapper/browser/`; relative depth to `src/` is `../../../../`, to
`renderer/` is `../../../`.

#### 6a. `BrowserStorageFacade.ts` (moves whole)

`git mv src/renderer/editors/browser/BrowserStorageFacade.ts src/renderer/scripting/api-wrapper/browser/BrowserStorageFacade.ts`.
Change only imports:

```ts
// before
import { agentMayAccessBrowserPage, privateBrowserRefusal } from "./agent-access";
import { codedError } from "../../../shared/coded-error";
import type { BrowserEditor } from "./BrowserEditor";
import { callSensitivePolicy, toAgentMember, type IPersephoneAiMember } from "../../../shared/ai-vision-call-policy";
// after
import { agentMayAccessBrowserPage, privateBrowserRefusal } from "../../../editors/browser/agent-access";
import { codedError } from "../../../../shared/coded-error";
import type { BrowserEditor } from "../../../editors/browser/BrowserEditor";
import { callSensitivePolicy, toAgentMember, type IPersephoneAiMember } from "../../../../shared/ai-vision-call-policy";
```

Class body, `kind: "BrowserStorage"`, `callSensitivePolicy("storage.set")`, error texts, `codedError("private-page", ...)`
unchanged. The `storage.set` sensitive path rule is keyed by the call path (`ai-vision-call-policy.ts`
`CALL_MEMBER_POLICY["storage.set"]`), not by file, so request-log redaction is unaffected.

#### 6b. Clipboard: script half and model half

Model half, new `src/renderer/editors/browser/BrowserClipboardRecorder.ts` (everything that touches CDP, the recorder
source or the registration map; takes an already-resolved `tabId`):

```ts
import type { BrowserEditor } from "./BrowserEditor";
import { pageClipboardRecorderSource } from "./page-clipboard-recorder";

// Per-tab recorder init-script ids, keyed by editor. US-2358 replaces this map with PageInitFeature state.
const registrations = new WeakMap<BrowserEditor, Map<string, string>>();

export class BrowserClipboardRecorder {
    constructor(private readonly model: BrowserEditor) {}

    async arm(tabId: string): Promise<void> { await this.ensure(tabId); }

    async read(tabId: string): Promise<string | null> {
        await this.ensure(tabId);
        await this.model.target.ensureReady(tabId);
        const result: unknown = await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("read"));
        return typeof result === "string" ? result : null;
    }

    async write(tabId: string, text: string): Promise<void> {
        await this.ensure(tabId);
        await this.model.target.ensureReady(tabId);
        await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("write", text));
    }

    /** Reset the recorder and drop its registration (the registration is removed even if the reset throws). */
    async reset(tabId: string): Promise<void> {
        await this.model.target.ensureReady(tabId);
        try {
            await this.model.target.cdp(tabId).evaluate(pageClipboardRecorderSource("reset"));
        } finally {
            await removeRegistration(this.model, tabId);
        }
    }

    private async ensure(tabId: string): Promise<void> { /* body of ensureRecorder, unchanged */ }
}

/** Remove a tab's registration before its guest is released; the CDP removal is best-effort. */
export function releaseBrowserClipboardTab(model: BrowserEditor, tabId: string): void { /* unchanged */ }
// removeRegistration, removeInitScriptBestEffort: moved unchanged (private)
```

Script half, `scripting/api-wrapper/browser/BrowserClipboardFacade.ts` (git mv the old file here, then trim): keeps
`MEMBERS`, `aiVision` (including `kind: "BrowserClipboard"` and the `help` text), the `typeof text` TypeError, and
`requireAccess()` (test-power check with `BROWSER_TEST_POWER_REFUSAL`, active tab, `assertTabId(tabId, "clipboard")`).

```ts
export class BrowserClipboardFacade implements IAiVisible {
    private readonly recorder: BrowserClipboardRecorder;
    constructor(private readonly model: BrowserEditor) { this.recorder = new BrowserClipboardRecorder(model); }

    get aiVision(): IAiVisionDescriptor { /* unchanged */ }

    async arm(): Promise<void> { await this.recorder.arm(this.requireAccess()); }
    async readText(): Promise<string | null> { return this.recorder.read(this.requireAccess()); }
    async writeText(text: string): Promise<void> {
        if (typeof text !== "string") throw new TypeError("clipboard.writeText(text) requires a string.");
        await this.recorder.write(this.requireAccess(), text);
    }
    /** Hidden runner call (BrowserEditorFacade.clearClipboardForTestRun); US-2358 moves this to BrowserTestRun. */
    async clearClipboardForTestRun(): Promise<void> { await this.recorder.reset(this.requireAccess()); }

    private requireAccess(): string { /* unchanged */ }
}
```

Order of checks per member is unchanged (type check -> access -> `ensure` -> `ensureReady` -> CDP). The describe-check
allow-list entry `BrowserClipboardFacade.clearClipboardForTestRun` stays valid because the method stays public on this
class (a stale entry fails the check, so do not remove it in this task).

`BrowserEditor.ts`: one line, `import { releaseBrowserClipboardTab } from "./BrowserClipboardRecorder";` (was
`"./BrowserClipboardFacade"`); the call in `releaseTab` is unchanged. This is the only `editors/` file that changes for
the clipboard; it gains no `scripting/` import.

#### 6c. Clock: script half and model half

Model half, new `src/renderer/editors/browser/BrowserPageClock.ts`: `ClockRegistration`, `ClockRegistry`, the
`registries` `WeakMap` (US-2358 replaces it), `uninstallTab`, `registry()` and `releaseRegistryIfEmpty` are moved
verbatim from `BrowserClock.ts`; the three entry points take a resolved `tabId`:

```ts
export class BrowserPageClock {
    constructor(private readonly model: BrowserEditor) {}

    async install(tabId: string, initialTime: number): Promise<void> {
        await this.model.target.ensureReady(tabId);
        if (this.registry().tabs.has(tabId)) await this.uninstallTab(tabId);
        const source = buildBrowserClockSource(initialTime);
        /* ... addInitScript / evaluate / set(tabId, { id, initialTime }) exactly as BrowserClock.install does today ... */
    }

    async fastForward(tabId: string, ms: number): Promise<void> {
        await this.model.target.ensureReady(tabId);
        const expression = `(() => { ... clock.fastForward(${ms}); })()`;   // unchanged string
        try { await this.model.target.cdp(tabId).evaluate(expression); }
        catch { throw new Error("Could not advance browser clock."); }
    }

    async uninstall(tabId: string): Promise<void> {
        await this.model.target.ensureReady(tabId);
        await this.uninstallTab(tabId);
    }
    /* uninstallTab, registry, releaseRegistryIfEmpty: unchanged */
}
```

Script half, `git mv` `BrowserClock.ts` to `scripting/api-wrapper/browser/BrowserClockFacade.ts`, rename the class
`BrowserClockFacade` (the descriptor `kind: "BrowserClock"`, `summary`, `help`, `members`, `summarize` stay as they
are). It keeps `BrowserClockInstallOptions`, `resolveInitialTime`, the `fastForward` argument check, `activeTabId()` and
`requireAccess()` (`codedError("private-page", ...)`), and calls the model half in the same order as today:

```ts
async install(options: BrowserClockInstallOptions = {}): Promise<void> {
    const initialTime = resolveInitialTime(options);
    const tabId = this.activeTabId();
    this.requireAccess();
    this.model.target.assertTabId(tabId, "clock.install()");
    await this.clock.install(tabId, initialTime);
}
async fastForward(ms: number): Promise<void> {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) throw new TypeError("clock.fastForward(ms) requires a finite, non-negative duration.");
    const tabId = this.activeTabId();
    this.requireAccess();
    this.model.target.assertTabId(tabId, "clock.fastForward()");
    await this.clock.fastForward(tabId, ms);
}
async uninstall(): Promise<void> {
    const tabId = this.activeTabId();
    this.requireAccess();
    this.model.target.assertTabId(tabId, "clock.uninstall()");
    await this.clock.uninstall(tabId);
}
```

`private readonly clock = new BrowserPageClock(model)` in the constructor. Registry state is keyed by editor in the
module `WeakMap`, so several facade instances for one editor share it, exactly as now.

#### 6d. `BrowserDownloadCapture.ts` (moves whole)

`git mv` to `scripting/api-wrapper/browser/BrowserDownloadCapture.ts`; only the three import paths change (`../../../../ipc/browser-ipc`,
`../../../editors/browser/agent-access`, `../../../editors/browser/BrowserEditor`). Body, both test-power checks and
texts unchanged.

#### 6e. Facade imports and construction

```ts
// before
import { BrowserStorageState } from "../../editors/browser/BrowserStorageState";
import { BrowserStorageFacade } from "../../editors/browser/BrowserStorageFacade";
import { BrowserDownloadCapture } from "../../editors/browser/BrowserDownloadCapture";
import { BrowserRequestRoutes } from "../../editors/browser/BrowserRequestRoutes";
import { BrowserClipboardFacade } from "../../editors/browser/BrowserClipboardFacade";
import { BrowserClock } from "../../editors/browser/BrowserClock";
// after
import { BrowserStorageState } from "../../editors/browser/BrowserStorageState";
import { BrowserRequestRoutes } from "../../editors/browser/BrowserRequestRoutes";
import { BrowserInitScripts } from "../../editors/browser/BrowserInitScripts";
import { BrowserStorageFacade } from "./browser/BrowserStorageFacade";
import { BrowserDownloadCapture } from "./browser/BrowserDownloadCapture";
import { BrowserClipboardFacade } from "./browser/BrowserClipboardFacade";
import { BrowserClockFacade } from "./browser/BrowserClockFacade";
```

`private readonly clockFacade: BrowserClockFacade;` and `this.clockFacade = new BrowserClockFacade(model);`. The
getters `storage`, `clipboard`, `clock` and the `provide` branches (`storage` -> `storageFacade`, `clock` ->
`clockFacade`) are unchanged.

### 7. `scripts/describe-tables-check.mjs`

Replace the hard-coded `EXTRA_DESCRIBED_CLASSES` with discovery of described classes in the new folder, so a new
sub-facade is covered without editing the script (and the old stale-path comment goes away):

```js
// before
// Roadmap epic 2.3 (SCR-4) moves these files; a stale path fails the check with "class not found".
const EXTRA_DESCRIBED_CLASSES = [
    ["src/renderer/editors/browser/BrowserStorageFacade.ts", "BrowserStorageFacade"],
    ["src/renderer/editors/browser/BrowserClipboardFacade.ts", "BrowserClipboardFacade"],
    ["src/renderer/editors/browser/BrowserClock.ts", "BrowserClock"],
];
...
const facades = [...registeredFacades(), ...EXTRA_DESCRIBED_CLASSES.map(([file, className]) => ({ className, file }))];

// after
// Script halves of the browser sub-facades: every class with an `aiVision` getter in this folder is checked.
const SUB_FACADE_DIR = `${API_WRAPPER}/browser`;
const MIN_SUB_FACADES = 3;
...
function describedSubFacades() {
    const found = [];
    for (const name of readdirSync(resolve(ROOT, SUB_FACADE_DIR)).filter((entry) => entry.endsWith(".ts")).sort()) {
        const file = `${SUB_FACADE_DIR}/${name}`;
        for (const statement of source(file).statements) {
            const hasGetter = ts.isClassDeclaration(statement) && statement.name
                && statement.members.some((member) => ts.isGetAccessorDeclaration(member) && propertyName(member.name) === "aiVision");
            if (hasGetter) found.push({ className: statement.name.text, file });
        }
    }
    if (found.length < MIN_SUB_FACADES) {
        diagnostics.push(`${SUB_FACADE_DIR}: found ${found.length} described sub-facades, expected at least ${MIN_SUB_FACADES} (folder layout changed; update the check)`);
    }
    return found;
}
const facades = [...registeredFacades(), ...describedSubFacades()];
```

Also: add `readdirSync` to the `node:fs` import; keep `SUBHOST_CLASSES` as is (`storage` -> `BrowserStorageFacade`,
`clipboard` -> `BrowserClipboardFacade`; no clock key exists in `CALL_MEMBER_POLICY`); keep the
`BrowserClipboardFacade.clearClipboardForTestRun` allow-list entry. `BrowserClockFacade` uses a shorthand `members,` or a
`members` property: the finder already handles both (US-2328). `BrowserInitScripts` and the model halves have no
`aiVision` getter and live in `editors/browser/`, so they are not scanned.

Expected result: still `28 facades, 7 namespace pairs, 22 call-policy keys` (25 registered + 3 discovered).
Also verify the check can still fail: temporarily rename a row of `BrowserClockFacade` and confirm a diagnostic, then
revert (one manual run, no test code).

### 8. Verification

1. Before step 1, capture the browser editor's `$describe` and `$help` through the `call` tool for an open browser page
   (`pages[<id>].editor.$describe`, `.$help`, plus `.storage.$describe`, `.clock.$describe`, `.clipboard.$describe`) and
   save them outside the repo. After the change, capture again and diff: **must be identical**, including row order
   (the `id`/`name` rows between `unrouteAll` and `waitForDownload`).
2. `npm run typecheck` (the `scripting` strict gate covers the new files), `npm run lint` (runs
   `describe-tables-check.mjs`, ESLint import zones), `node scripts/describe-tables-check.mjs`.
3. Live spot checks on an agent-opened browser page (`pages.showBrowserPage`), comparing the texts with the baseline
   from the table above: `addInitScript(1)` -> `Init script source must be a string.`; `clearInitScripts({ tabId: 5 })`
   -> `Invalid browser tab options`; `clearInitScripts({ tabId: "nope" })` -> `clearInitScripts() received an unknown
   browser tab ID "nope".`; `storageState({ tabId: "nope" })` -> `storageState() received an unknown browser tab ID
   "nope".` (before any refusal); `fullscreen(undefined, { tabId: 5 })` -> `Invalid browser tab options`;
   `addInitScript("1") -> removeInitScript(id) -> clearInitScripts()`; `storage.set("k","v")`; `clock.install()` ->
   `fastForward(1000)` -> `uninstall()`; `clipboard.arm()` -> `writeText` -> `readText`; closing a tab after `arm()`
   still removes its recorder registration (`releaseTab` path). On a user-opened Incognito page: `clock.install()` and
   `storage.set` still return the private-page refusal with code `private-page`.
4. The web-app test runner path is untouched, but run one web-app test that uses `clearClipboardForTestRun`,
   `unrouteAll`, `clearInitScripts` (`src/test-host/browser-helpers.ts` calls them by path) to confirm the cleanup still
   works.

## Expected size

`BrowserEditorFacade.ts`: 814 lines today (counted from the file: tables and constants about 132 lines, dead wrappers
16, init-script trio about 19 lines saved, option checks 2). Expected **about 645 lines** if this task lands on the
current 814, **about 625** after US-2359 (which already trims the file to about 790 in the working tree). SCR-3's
"about 350" is reached only after US-2356 (gate checks), US-2358 (runner members) and US-2359.
`BrowserTargetModel.ts` grows by about 20 lines (142 -> about 162), a model collaborator, not a god file.
`EditorFacadeBase.ts` grows by about 10. `BrowserEditor.ts` is unchanged except one import path.

## Concerns / decisions

- **Coordination with US-2359 (in progress in the working tree).** It edits the same file: `getAiVisionProxy`, the
  `tabs` / `activeTab` getters, and the import block lines for `appCallTimeout` / `resolveBoardCallTimeout`. This plan
  does not touch those. Implement after US-2359 lands, or expect a small import-block conflict. Leave
  `getAiVisionProxy` and `PAGE_ORIGIN_NOTE`'s use site alone (only the constant's home moves).
- **Module `WeakMap`s stay for now.** Moving them into model-owned instances would change `BrowserEditor` and be
  redone by `PageInitFeature` in US-2358 ("no module-level `WeakMap` state"). The model halves are keyed by editor, so a
  `BrowserTestRun` can construct `new BrowserPageClock(model)` / `new BrowserClipboardRecorder(model)` /
  `new BrowserInitScripts(model)` and reach the same state.
- **Access checks stay duplicated** in `BrowserStorageFacade`, `BrowserClockFacade` (private-page, coded error),
  `BrowserClipboardFacade`, `BrowserDownloadCapture`, `BrowserStorageState` (test power). Replacing them is US-2356's
  job; copying them verbatim into the script halves keeps this task behaviour-neutral.
- **Tier changes are not made here.** `addInitScript` and `clock.install` need only page access today (D2 makes them
  test power in US-2356). The `BrowserInitScripts` / `BrowserPageClock` model halves deliberately contain no gate.
- **New failure mode:** `identityAfter` throws if its anchor row is renamed. Intentional and developer-facing; no agent
  path changes. If the clock or any other member's rows are reordered later, the anchor still follows `unrouteAll`.
- **Where behaviour could differ:** nowhere intended. The sites that look like candidates for `resolveTabOption` and are
  deliberately left with their own order (`fullscreenKey`, `storageState`, routes, download, clipboard, clock) are
  listed above; do not "tidy" them in this task.
- **BoardEditorFacade `identityIndex`** has the same magic-number shape. Left as is (out of scope, in flight in US-2359);
  a one-line follow-up for the gate epic or a later cleanup.
- **No `BOARD_BRIDGE_VERSION` bump:** no `window.persephone` surface changes. No new UI text, no i18n.

## Acceptance criteria

- [ ] `browser-editor-facade-definitions.ts` exists in `scripting/api-wrapper/browser/` and holds `APP_MEMBER`,
      `PAGE_ORIGIN_NOTE`, `BROWSER_EDITOR_MEMBERS`, `BROWSER_ELEMENTS`, `BROWSER_EDITOR_HELP`, byte-identical text.
- [ ] `BrowserStorageFacade`, `BrowserClipboardFacade`, `BrowserClockFacade`, `BrowserDownloadCapture` live in
      `scripting/api-wrapper/browser/`; `BrowserStorageFacade.ts`, `BrowserClipboardFacade.ts`, `BrowserClock.ts`,
      `BrowserDownloadCapture.ts` no longer exist in `editors/browser/`; the model halves
      (`BrowserClipboardRecorder.ts`, `BrowserPageClock.ts`) and `BrowserInitScripts.ts` do.
- [ ] No file under `editors/` imports from `scripting/` as a result of this task; `BrowserEditor.ts` imports
      `releaseBrowserClipboardTab` from `./BrowserClipboardRecorder`.
- [ ] `BrowserTargetModel` has `assertTabOptions` and `resolveTabOption`; the string `"Invalid browser tab options"`
      appears exactly once in `src/`; every site in the table keeps its texts, order and `assertTabId` label.
- [ ] `identityAfter: "unrouteAll"` replaces the numeric index; `$describe` output (member order and text) for the
      browser editor, `storage`, `clock`, `clipboard` is identical before and after.
- [ ] The four dead refusal wrappers are gone from the facade.
- [ ] `node scripts/describe-tables-check.mjs` reports `28 facades, 7 namespace pairs, 22 call-policy keys`;
      `npm run lint` and `npm run typecheck` pass; no ESLint import-zone error.
- [ ] `BrowserEditorFacade.ts` is at most about 650 lines.
- [ ] Live spot checks in step 8.3 give the same texts and results as before.

## Files changed

| File | Change |
|---|---|
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` | New: the five descriptor constants moved from the facade |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | Tables, dead wrappers and inline checks removed; init-script delegation; new imports; `identityAfter` |
| `src/renderer/scripting/api-wrapper/EditorFacadeBase.ts` | `identityAfter` field and `identityPosition` helper |
| `src/renderer/scripting/api-wrapper/browser/BrowserStorageFacade.ts` | Moved from `editors/browser/` (imports only) |
| `src/renderer/scripting/api-wrapper/browser/BrowserClipboardFacade.ts` | Moved and reduced to the script half; delegates to the recorder |
| `src/renderer/scripting/api-wrapper/browser/BrowserClockFacade.ts` | Moved from `BrowserClock.ts`, renamed, reduced to the script half |
| `src/renderer/scripting/api-wrapper/browser/BrowserDownloadCapture.ts` | Moved from `editors/browser/` (imports only) |
| `src/renderer/editors/browser/BrowserClipboardRecorder.ts` | New: model half (recorder registration, CDP, `releaseBrowserClipboardTab`) |
| `src/renderer/editors/browser/BrowserPageClock.ts` | New: model half (registry, CDP) |
| `src/renderer/editors/browser/BrowserInitScripts.ts` | New: add/remove/clear collaborator |
| `src/renderer/editors/browser/BrowserTargetModel.ts` | `assertTabOptions`, `resolveTabOption` |
| `src/renderer/editors/browser/BrowserEditor.ts` | One import path (`BrowserClipboardRecorder`) |
| `scripts/describe-tables-check.mjs` | Discover described classes in `scripting/api-wrapper/browser/`; drop `EXTRA_DESCRIBED_CLASSES`; add `readdirSync` |
| Deleted from `editors/browser/` | `BrowserStorageFacade.ts`, `BrowserClipboardFacade.ts`, `BrowserClock.ts`, `BrowserDownloadCapture.ts` (moved) |

### Docs the `/document` step must update (do not edit now)

- `doc/architecture/browser-editor.md`: file table rows for `BrowserStorageState`/`BrowserStorageFacade`,
  `BrowserRequestRoutes`, `BrowserDownloadCapture`, `BrowserClipboardFacade`, `BrowserClock` (about lines 517-521); the
  collaborators paragraph (about 1475-1493) and the `BrowserClock` sentence (about 1516); add the definitions file,
  `BrowserInitScripts`, `BrowserPageClock`, `BrowserClipboardRecorder`.
- `doc/architecture/folder-structure.md`: the `editors/browser/` tree (about 591-597) and the `api-wrapper/` tree
  (about 916, add the `browser/` folder).
- `doc/architecture/key-files.md`: rows for browser facade (about 301), init scripts and storage state (448),
  routing (449), downloads (450), clipboard (451), clock (452).
- `doc/architecture/scripting.md`: the `api-wrapper/` tree (about 1541).
- `doc/standards/ai-vision-descriptors.md` section 9: the `EXTRA_DESCRIBED_CLASSES` sentence (about line 138) becomes
  "every class with an `aiVision` getter in `scripting/api-wrapper/browser/` is checked".

### Files that need NO change

`src/renderer/editors/browser/BrowserStorageState.ts`, `BrowserRequestRoutes.ts` (stay, see placement table),
`BrowserTestPowerAdoption.ts`, `BrowserTestAdoptionConsent.ts`, `BrowserPageRemote.ts` (its public refusal methods are
used internally), `BrowserPopupModel.ts`, `agent-access.ts`, `page-clipboard-recorder.ts`, `browser-clock-script.ts`,
`src/renderer/scripting/api-wrapper/PageWrapper.ts`, `BoardEditorFacade.ts` (its `identityIndex` stays),
`register-editor-facades.ts` and `editor-facade-registry.ts` (the facade is registered by class, not by file),
`src/renderer/scripting/ai-vision/browser-automation-members.ts`, `browser-playwright-aliases.ts`,
`src/shared/ai-vision-call-policy.ts` (keys are call paths: `storage.set`, `clipboard.readText`, `clipboard.writeText`,
`addInitScript`, `storageState`, `applyStorageStateForTestRun`, `clearClipboardForTestRun` keep working because the
rows keep their `callSensitivePolicy("<key>")` initializers), `src/renderer/api/types/browser-editor.d.ts` and the
`assets/editor-types/` copy, `src/test-host/browser-helpers.ts` (calls members by path), `eslint.config.mjs`,
`scripts/typecheck-strict.mjs`, guides under `assets/guides/` (no agent-visible text changes).
