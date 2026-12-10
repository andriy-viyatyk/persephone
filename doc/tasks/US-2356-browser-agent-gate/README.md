# US-2356: `BrowserAgentGate` and one tier table (D2)

**Epic:** [EPIC-240](../../epics/EPIC-240.md) (Browser agent gate and test-run owner)
**Status:** Planned. Second task of EPIC-240 (US-2355 -> US-2356 -> US-2358). Security-relevant.
**Findings:** SCR-4 ([06](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md)), BRW-5
([04](../../reviews/refactoring-2026-12/04-browser.md)), gating paragraph of AUT-5
([05](../../reviews/refactoring-2026-12/05-automation-test-runner.md)); decision **D2**
([roadmap §5](../../reviews/refactoring-review-2026-12.md)); guardrail 10 ("member facts live on the descriptor");
D1 must stay intact.

## Goal

Give the browser agent policy one gate with one declared tier per member. `BrowserAgentGate` (on the browser editor
model as `agentGate`) is the only browser-editor caller of `privateBrowserRefusal` and `BROWSER_TEST_POWER_REFUSAL`.
Every browser facade and sub-facade member declares its tier (`"open" | "page" | "test"`) once, on its descriptor row,
and asks the gate through that declaration. Apply D2: init scripts and the fake clock become test powers.

## Background

### Layout this plan is written against (US-2355 is already in the working tree)

Verified in the working tree on 2026-12-11 (US-2355 files are present, unstaged or staged; re-read them before
editing, line numbers drift):

- `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`: `APP_MEMBER`,
  `PAGE_ORIGIN_NOTE`, `BROWSER_EDITOR_MEMBERS` (typed `readonly IPersephoneAiMember[]`), `BROWSER_ELEMENTS`,
  `BROWSER_EDITOR_HELP`.
- Script halves in `src/renderer/scripting/api-wrapper/browser/`: `BrowserStorageFacade.ts`,
  `BrowserClipboardFacade.ts`, `BrowserClockFacade.ts`, `BrowserDownloadCapture.ts`. Each still carries its own
  access check (`requireAccess()`).
- Model halves in `src/renderer/editors/browser/`: `BrowserClipboardRecorder.ts`, `BrowserPageClock.ts`,
  `BrowserInitScripts.ts` (no gate), `BrowserStorageState.ts` (still has `requireTestPower()`),
  `BrowserRequestRoutes.ts` (no gate), `BrowserTestPowerAdoption.ts`.
- `BrowserTargetModel.assertTabOptions` / `resolveTabOption` exist; `EditorFacadeBase.identityAfter` exists.
- `scripts/describe-tables-check.mjs` finds the sub-facades by scanning `scripting/api-wrapper/browser/` for classes with
  an `aiVision` getter (no hard-coded list any more).

### The access rule and its predicates

`src/renderer/editors/browser/agent-access.ts` (dependency-free; pure predicates live in
`src/shared/browser-agent-access.ts`):

- `agentMayAccessBrowserPage(state)`: not private (Incognito/Tor), or `openedByAgent`.
- `agentMayUseBrowserTestPower(state)`: page access and (`openedByAgent` or `testPowerAdopted`).
- `privateBrowserRefusal(state)` and `BROWSER_TEST_POWER_REFUSAL`: the refusal texts (stay verbatim).

### Current gate per member (the baseline this task changes)

Terms: **page access** = refused on a user-opened Incognito/Tor page; **test power** = page access plus
`openedByAgent` or `testPowerAdopted`. "Plain Error" = `new Error(text)`, no `code`; "coded" =
`codedError("private-page", text)` (EPIC-234: the agent sees ` [private-page]` on the error line).

**Which refusal is a plain `Error` today (verified): the facade's own `requireAgentAccess()` throws a plain Error, while
`BrowserClock`, `BrowserStorageFacade` and `BrowserTestPowerAdoption` throw the coded error. Every
`BROWSER_TEST_POWER_REFUSAL` is a plain Error (facade, download capture, storage state, clipboard).** The architecture doc
(`browser-editor.md`, "a thrown refusal carries the code `private-page`") overstates this today.

**A. `BrowserEditorFacade` rows (`BROWSER_EDITOR_MEMBERS` in `browser-editor-facade-definitions.ts`)**

| Member | Current gate | Where the check is written | Refusal |
|---|---|---|---|
| `popups`, `closePopup`, `siteActions`, `runSiteAction`, `chooseSiteActionResult`, `attachTestExtension`, `detachTestExtension`, `testExtensions`, `siteExtensionTrustPrompt`, `trustSiteExtension`, `dismissSiteExtensionTrustPrompt` | page access | `BrowserEditorFacade.requireAgentAccess()`, first line of each member | plain Error |
| `fullscreen`, `exitFullscreen` | page access | `fullscreenKey()` after `assertTabOptions` (selector type check in `fullscreen` comes before) | plain Error |
| `addInitScript`, `removeInitScript`, `clearInitScripts` | **page access** | facade `requireAgentAccess()`, then `BrowserInitScripts` (no gate) | plain Error |
| `route`, `unroute` | test power | facade, first line (`agentMayUseBrowserTestPower`) | plain Error |
| `unrouteAll` | test power | by calling `unroute()` | plain Error |
| `storageState` | test power | `BrowserStorageState.capture()`, after the facade's `assertTabOptions` / `assertTabId` | plain Error |
| `applyStorageStateForTestRun` (hidden) | test power | facade AND `BrowserStorageState.applyForTestRun()` (twice) | plain Error |
| `clearClipboardForTestRun` (hidden) | test power | `BrowserClipboardFacade.requireAccess()` | plain Error |
| `waitForDownload` | test power | `BrowserDownloadCapture.wait()`, before argument validation AND again after `ensureReady` | plain Error |
| `adoptForTestRun` (hidden) | page access (the adoption grant, D1) | `BrowserTestPowerAdoption.adopt()` | coded `private-page` |
| `releaseFromTestRun` (hidden) | none | - | - |
| `url`, `title`, `getCertificate`, `navigate`, `navigateAndWait`, `back`, `forward`, `reload`, `waitForNavigation`, `waitForURL`, `waitForSelector`, `wait`, `tabs`, `activeTab`, `addTab`, `closeTab`, `switchTab`, `getText`, `getValue`, `getAttribute`, `getHtml`, `exists`, `dialogs`, `handleDialog`, `setViewport`, `clearViewport` | none | reachable only after `Page.restricted()` on the call tree (see C) | - |
| `storage`, `clock`, `clipboard` (property nodes) | none | the members of the returned sub-facade are gated (B) | - |
| `app` (`APP_MEMBER`, page-authored model) | page access | `BrowserPageRemote`: no registration for a refused page (`canAccessPage`), and `request()` / `revalidate()` return the refusal text | `{ ok: false, error }` / string, uncoded |
| `id`, `name` | none | identity rows added by `describeEditor` | - |

**B. Sub-facades (script halves in `scripting/api-wrapper/browser/`)**

| Member | Current gate | Where | Refusal |
|---|---|---|---|
| `storage.clear`, `storage.set` | page access | `BrowserStorageFacade.requireAccess()`, after `validateOptions` | coded |
| `clock.install`, `clock.fastForward`, `clock.uninstall` | **page access** | `BrowserClockFacade.requireAccess()`, after `activeTabId()` | coded |
| `clipboard.arm`, `clipboard.readText`, `clipboard.writeText` | test power | `BrowserClipboardFacade.requireAccess()` (before the active-tab lookup) | plain Error |
| `clipboard.clearClipboardForTestRun` (not a row; allow-listed) | test power | same method | plain Error |

**C. Shared automation members and Playwright aliases**

`BROWSER_AUTOMATION_MEMBERS` (`scripting/ai-vision/browser-automation-members.ts`, shared with board and
`window.screen`): `snapshot`, `click`, `focus`, `hover`, `type`, `select`, `check`, `uncheck`, `clear`, `pressKey`,
`keyDown`, `keyUp`, `drag`, `fillForm`, `setInputFiles`, `evaluate`, `count`, `isVisible`, `isEnabled`, `isChecked`,
`innerText`, `allInnerTexts`, `boundingBox`, `query`, `waitForFunction`, `waitFor`, `screenshot`, `networkRequests`,
`waitForResponse`, `consoleMessages`, `pageErrors`, `clickAt`, `mouseDown`, `mouseMove`, `mouseUp`, `wheel`, `dragTo`.
They run through `AutomationSurface` -> `BrowserTargetModel` -> `CdpSession`, none of which checks access (grep for
`isIncognito|isTor|openedByAgent|private` in `automation/`, `BrowserTargetModel.ts`, `AutomationSurface.ts`: no
match). Gate: **none in the member**. On the `call` tree they are refused only because `PageWrapper.aiRestricted()`
(`PageWrapper.ts`, `restricted: () => this.aiRestricted()`) makes the `Page` node restricted and the ai-vision resolver
stops at a restricted node (`node_modules/ai-vision/dist/core/resolver.js:58`, answered before any member below it;
`$help` / `$describe` still answer). That refusal is an uncoded string (EPIC-234: "`restricted()` paths stay uncoded").

`BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` (`dblclick`, `fill`, `press`, `goto`, `selectOption`, `setChecked`, `textContent`,
`inputValue`, `waitForTimeout`, `goBack`, `goForward`): descriptor-only; `provideBrowserPlaywrightAlias` delegates to
facade methods (`click`, `type`, `navigateAndWait`, ...), so they inherit whatever those have (none).

**D. Other private-page checks in the browser editor (not member gates, listed so nothing is missed)**

| Where | What | Fate in this task |
|---|---|---|
| `BrowserPageRemote.canAccessPage` (`:167`) and `accessRefusal()` (`:561`), used in `probe`, `onReady`, `onLoadStop`, `request`, `revalidate`, `indicator(state)` | boolean / refusal text for the page-authored `app` model; `indicator` is called by `BrowserToolbarView` with the view's `props.state` | call `agentGate.mayAccess(state?)` / `accessRefusal(state?)` |
| `BrowserPopupModel.notifyAgent` (`:112`) | event-feed filter, boolean only | `agentGate.mayAccess()` |
| `BrowserTestPowerAdoption.adopt` (`:23`) | coded refusal before granting | `agentGate.requireAccess()` (kept inside `adopt()`: the adoption model protects its own invariant) |
| `PageWrapper.aiRestricted` and `aiSummary` (`PageWrapper.ts:224-284`) | call-tree `restricted()` text; hides `url` in the page summary | **unchanged**: keeps `agent-access.ts` directly (see Concerns 3) |
| `window-screen.ts` `restrictedWindowScreen` | own, stricter rule (any visible private page, no `openedByAgent` exception) | unchanged, different rule on purpose |
| `src/test-host/browser-helpers.ts:286` | shared predicate on `pages.all` flags in the runner | unchanged |
| `isPrivateBrowserSession` in `BrowserBookmarksModel`, `BrowserEditor`, `BrowserSiteExtensionController`, `BrowserTabsModel`, `BrowserToolbarView`, `SiteActionDocument`, `browser-search-history`, `browser-state`, `register-editors` | user-privacy behaviour of the UI (no bookmarks, no search history, session-only restore), not agent access | unchanged: the gate wraps only the two *agent* predicates |

### D1 evidence (the adoption path must stay the only grant)

`rg "testPowerAdopted" src` finds exactly: the field (`browser-state.ts:84`), its default `false` (`:159`), the shared
flags type (`shared/browser-agent-access.ts:10`), the read in `agent-access.ts` / `BrowserTestPowerAdoption.adopt`, and the
only two writers, `BrowserTestPowerAdoption.grant()` (sets `true`) and `release()` (sets `false`). `openedByAgent` is
written only by `BrowserEditor.configureMode` (creation with `options.openedByAgent`, passed from
`PageCollectionWrapper.showBrowserPage` when the call origin is `agent`). This task adds no writer. Boards call through
`handleBoardCall` with `ScriptContext({ origin: "board" })`, so pages a board opens are **not** agent-opened.

### Audit of callers that D2 would break (item 7)

- **UI integration tests (`integration-test/tests/`)**: `rg "addInitScript|removeInitScript|clearInitScripts|clock\."`
  finds nothing. The only affected-tier members used there are `clipboard.*` (`input.test.mjs`) and `storageState`
  (`observe.test.mjs`); both stay test power, and those tests open their pages with the MCP page-open helper
  (`pages.showBrowserPage` through `call`, `origin: "agent"` -> `openedByAgent`). No test change.
- **Web-app runner (`src/test-host/`)**: `browser-helpers.ts` `closePagesOpenedSince` calls `clearClipboardForTestRun`,
  `unrouteAll`, `clock.uninstall`, `clearInitScripts` and only then `releaseFromTestRun`, and only for `sessionPages`,
  which `usePage` adds to after `adoptPage` returned `"adopted"` (a denied or waiting adoption throws first), so every
  D2 call runs while the page holds test power. `openBrowser`'s `removeInitScript` (and `context-operations.ts:187`) target
  the page the runner just opened (`openedByAgent`). No runner change; US-2358 owns the cleanup shape.
- **`assets/test-suite-template/`, `assets/boards/`, `boards-assets/`, `assets/script-library/`, `assets/demo-board/`,
  `qa/` (except `qa/runs` outputs), `persephone-boards`, `test-boards`, `persephone-site-extensions`**: no use of the six
  members.
- **Agent-facing prose** that describes them: see the text plan below.
- Real consumers that lose access: an MCP agent calling these six members on a page the user opened (it must adopt, which
  asks the user) and a board calling them on any page (boards are not agent-origin; see Concerns 6).

## Implementation plan

Order matters: 1-3 (gate and tier helper) before 4-7 (callers); keep each file's existing line endings (the facade
files are CRLF). Preserve the **order of checks inside each member** (the gate call goes exactly where the old check
was, so argument-error vs refusal precedence is unchanged); this task is not allowed to reorder validation.

### 1. `src/renderer/editors/browser/BrowserAgentGate.ts` (new)

```ts
import { codedError } from "../../../shared/coded-error";
import { agentMayAccessBrowserPage, agentMayUseBrowserTestPower, BROWSER_TEST_POWER_REFUSAL, privateBrowserRefusal, type IBrowserAccessFlags } from "./agent-access";
import type { BrowserEditor } from "./BrowserEditor";

/** What a browser agent member needs: nothing of its own ("open"), page access, or test power. */
export type BrowserMemberTier = "open" | "page" | "test";

/** Re-checks the same tier after an await (power can be released while a call waits); see US-2356 step 8. */
export type AccessRecheck = () => void;

/**
 * The only browser-editor owner of the agent access rule's two predicates and refusal texts. Facade members reach it
 * through their declared tier (scripting/api-wrapper/browser/browser-member-tier.ts); model collaborators contain no
 * gate. `PageWrapper` uses agent-access.ts directly on purpose (it loads at startup and must not pull this chunk).
 */
export class BrowserAgentGate {
    constructor(private readonly model: Pick<BrowserEditor, "state">) {}

    mayAccess(state: IBrowserAccessFlags = this.model.state.get()): boolean {
        return agentMayAccessBrowserPage(state);
    }

    mayUseTestPower(state: IBrowserAccessFlags = this.model.state.get()): boolean {
        return agentMayUseBrowserTestPower(state);
    }

    /** The private-page refusal text, or undefined when access is allowed (for return-value refusals). */
    accessRefusal(state: IBrowserAccessFlags = this.model.state.get()): string | undefined {
        return agentMayAccessBrowserPage(state) ? undefined : privateBrowserRefusal(state);
    }

    /** Throws the coded `private-page` refusal (EPIC-234); same text as before. */
    requireAccess(): void {
        const state = this.model.state.get();
        if (!agentMayAccessBrowserPage(state)) throw codedError("private-page", privateBrowserRefusal(state));
    }

    /** Throws `BROWSER_TEST_POWER_REFUSAL` as a plain Error, exactly as today (it is not coded now, and stays so). */
    requireTestPower(): void {
        if (!agentMayUseBrowserTestPower(this.model.state.get())) throw new Error(BROWSER_TEST_POWER_REFUSAL);
    }

    require(tier: BrowserMemberTier): void {
        if (tier === "page") this.requireAccess();
        else if (tier === "test") this.requireTestPower();
    }
}
```

Type notes: `IBrowserAccessFlags` (from `shared/browser-agent-access.ts`, re-exported by `agent-access.ts`) already
carries `isIncognito`, `isTor`, `openedByAgent`, `testPowerAdopted`. The file imports `BrowserEditor` as a type only
(erased, no cycle) and imports nothing from `scripting/`. `BrowserEditorState` satisfies `IBrowserAccessFlags` (the
facade passes it today).

### 2. `src/renderer/editors/browser/BrowserEditor.ts`: own the gate

```ts
// add import
import { BrowserAgentGate } from "./BrowserAgentGate";
// add field, next to `readonly testPowerAdoption: BrowserTestPowerAdoption;` (~line 138)
readonly agentGate: BrowserAgentGate;
// constructor: first sub-model, before `this.popups = new BrowserPopupModel(this);` (~line 147)
this.agentGate = new BrowserAgentGate(this);
```

The gate only reads `model.state` lazily, so construction order is free; creating it first lets every later
collaborator capture it.

### 3. `src/renderer/scripting/api-wrapper/browser/browser-member-tier.ts` (new): the tier declaration and lookup

This is the scripting-side half (the model cannot import `scripting/`; `eslint.config.mjs` has no editors->scripting
zone, but `BrowserPageRemote` / `BrowserPopupModel` already import `scripting/ai-vision/event-log`, so the layering
rule is the epic design, not a lint zone: keep the model free of descriptor rows).

```ts
import type { IAiMember } from "ai-vision";
import { toAgentMember, type IPersephoneAiMember } from "../../../../shared/ai-vision-call-policy";
import type { BrowserAgentGate, BrowserMemberTier } from "../../../editors/browser/BrowserAgentGate";

/** A browser-only descriptor row: the tier is REQUIRED (compile error without it). */
export interface IBrowserAiMember extends IPersephoneAiMember {
    readonly tier: BrowserMemberTier;
}

/** Strips `tier` together with `wait` / `sensitive`: agents do not see it (the member help states the rule in prose). */
export function toBrowserAgentMember(member: IBrowserAiMember): IAiMember {
    const { tier: _tier, ...rest } = member;
    return toAgentMember(rest);
}

const TIERS: ReadonlySet<string> = new Set(["open", "page", "test"]);

export interface IBrowserTierTable<Name extends string> {
    tierOf(member: Name): BrowserMemberTier;
    /** Asks the gate for the member's declared tier ("open" does nothing). */
    require(gate: BrowserAgentGate, member: Name): void;
}

/** Builds the lookup from the rows; throws at module load (like callWaitPolicy) for a missing, invalid or duplicate tier. */
export function browserTierTable<Name extends string>(owner: string, rows: readonly (IBrowserAiMember & { readonly name: Name })[]): IBrowserTierTable<Name> {
    const byName = new Map<string, BrowserMemberTier>();
    for (const row of rows) {
        if (!TIERS.has(row.tier as string)) throw new Error(`browser-member-tier: ${owner} row "${row.name}" has no valid tier.`);
        if (byName.has(row.name)) throw new Error(`browser-member-tier: ${owner} declares "${row.name}" twice.`);
        byName.set(row.name, row.tier);
    }
    const tierOf = (member: Name): BrowserMemberTier => {
        const tier = byName.get(member);
        if (!tier) throw new Error(`browser-member-tier: ${owner} has no tier for member "${member}".`);
        return tier;
    };
    return { tierOf, require: (gate, member) => gate.require(tierOf(member)) };
}
```

Row tables are declared `as const satisfies readonly IBrowserAiMember[]` so `Name` is the union of the row names and
`requireTier("addInitScrpt")` fails `npm run typecheck`. If `as const` breaks an existing spread or `members:` typing,
fall back to `readonly IBrowserAiMember[]` (then `Name` is `string` and only the runtime check remains); the
describe-check in step 9 still enforces the declaration.

### 4. Declare the tier on every browser-only row

**4a. `browser-editor-facade-definitions.ts`.** Change the declaration and give every row of `BROWSER_EDITOR_MEMBERS` a
`tier`; export the lookup and the name type next to the rows:

```ts
// before
import { callSensitivePolicy, callWaitPolicy, type IPersephoneAiMember } from "../../../../shared/ai-vision-call-policy";
export const BROWSER_EDITOR_MEMBERS: readonly IPersephoneAiMember[] = [
    { name: "popups", kind: "property", summary: "..." },
    ...
];

// after
import { callSensitivePolicy, callWaitPolicy } from "../../../../shared/ai-vision-call-policy";
import { browserTierTable, type IBrowserAiMember } from "./browser-member-tier";
export const BROWSER_EDITOR_MEMBERS = [
    { name: "popups", kind: "property", tier: "page", summary: "..." },
    ...
] as const satisfies readonly IBrowserAiMember[];
export type BrowserFacadeMemberName = (typeof BROWSER_EDITOR_MEMBERS)[number]["name"];
/** The tier lookup of the facade rows; built at module load, so a row without a tier fails at startup. */
export const BROWSER_FACADE_TIERS = browserTierTable("BrowserEditorFacade", BROWSER_EDITOR_MEMBERS);
```

Tier per row (reason for every `open`; the rest of each row stays byte-identical except the text edits in step 11):

| Tier | Members |
|---|---|
| `page` | `popups`, `closePopup`, `fullscreen`, `exitFullscreen`, `siteActions`, `runSiteAction`, `chooseSiteActionResult`, `siteExtensionTrustPrompt`, `attachTestExtension`, `detachTestExtension`, `testExtensions`, `trustSiteExtension`, `dismissSiteExtensionTrustPrompt`, `adoptForTestRun` |
| `test` | `addInitScript` (D2), `removeInitScript` (D2), `clearInitScripts` (D2), `storageState`, `route`, `unroute`, `unrouteAll`, `waitForDownload`, `applyStorageStateForTestRun`, `clearClipboardForTestRun` |
| `open` | `storage`, `clock`, `clipboard` (nodes: the sub-facade rows carry the tiers), `releaseFromTestRun` (dropping power must never be refused), `url`, `title`, `getCertificate`, `navigate`, `navigateAndWait`, `back`, `forward`, `reload`, `waitForNavigation`, `waitForURL`, `waitForSelector`, `wait`, `tabs`, `activeTab`, `addTab`, `closeTab`, `switchTab`, `getText`, `getValue`, `getAttribute`, `getHtml`, `exists`, `dialogs`, `handleDialog`, `setViewport`, `clearViewport` |

Reason common to the page-content `open` members: they have no member-level check today and are reachable on the
`call` tree only after `Page.restricted()`; the table records "open", not "safe on a private page" (Concerns 1 and 2).
Add this one-line comment above `BROWSER_EDITOR_MEMBERS`: `// tier "open" = no member-level check; the call tree is gated by Page.restricted() (PageWrapper.aiRestricted).`

`APP_MEMBER` (typed `IAiMember`, skipped by the describe check by name) gets a comment, not a tier: its gate is
`BrowserPageRemote` (no registration for a refused page).

**4b. Sub-facade tables.** In each file replace the `MEMBERS` / `members` constant by an `as const satisfies readonly
IBrowserAiMember[]` table with a tier, build a lookup, and map descriptors through `toBrowserAgentMember`:

| File | Rows and tier |
|---|---|
| `BrowserStorageFacade.ts` | `clear`: `page`; `set`: `page` (both act only on the current document, equivalent to `evaluate`; not changed by D2) |
| `BrowserClipboardFacade.ts` | `arm`, `readText`, `writeText`: `test` (unchanged) |
| `BrowserClockFacade.ts` | `install`, `fastForward`, `uninstall`: `test` (D2); the table was typed `readonly IAiMember[]` with no policy fields, now `IBrowserAiMember` |

```ts
// BrowserStorageFacade.ts, before
const MEMBERS: readonly IPersephoneAiMember[] = [ { name: "clear", ... }, { name: "set", ..., sensitive: callSensitivePolicy("storage.set") } ];
// after
const MEMBERS = [
    { name: "clear", kind: "method", tier: "page", signature: "...", summary: "..." },
    { name: "set", kind: "method", tier: "page", signature: "...", summary: "...", sensitive: callSensitivePolicy("storage.set") },
] as const satisfies readonly IBrowserAiMember[];
const TIERS = browserTierTable("BrowserStorageFacade", MEMBERS);
type StorageMemberName = (typeof MEMBERS)[number]["name"];
// descriptor: members: MEMBERS.map(toBrowserAgentMember)
```

**Not tiered, by design:** `BROWSER_AUTOMATION_MEMBERS` (shared with board and `window.screen`; a browser-only field
does not belong on a shared row) and `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` (delegate to facade methods). State this once, in
the comment above `BROWSER_EDITOR_MEMBERS`: shared automation rows are refused on private pages only through
`Page.restricted()` on the `call` tree, and aliases inherit the tier of the method they delegate to. Do not add
`tier` to those files.

### 5. `BrowserEditorFacade.ts`: replace every check by the tier lookup

Remove `agentAccessRefusal`, `requireAgentAccess`, the import of `agent-access` and the `agentMay*` /
`BROWSER_TEST_POWER_REFUSAL` / `privateBrowserRefusal` references. Add:

```ts
import { BROWSER_FACADE_TIERS, type BrowserFacadeMemberName } from "./browser/browser-editor-facade-definitions";

private requireTier(member: BrowserFacadeMemberName): void {
    BROWSER_FACADE_TIERS.require(this.model.agentGate, member);
}
```

Each member calls `this.requireTier("<own name>")` in the slot of its old check (one literal per member, so the
step 9 check can verify it). Before -> after, the shapes that are not a plain one-line swap:

```ts
// fullscreen / exitFullscreen: fullscreenKey no longer gates; each member does, in the old slot
// before
private fullscreenKey(options?: { tabId?: string }): string {
    this.model.target.assertTabOptions(options);
    this.requireAgentAccess();
    ...
fullscreen(selector, options) {
    if (selector !== undefined && typeof selector !== "string") throw new Error("Selector must be a CSS selector");
    return this.model.guest.fullscreen(this.fullscreenKey(options), selector);
}
// after
private fullscreenKey(options?: { tabId?: string }): string {   // assertTabOptions moved to the callers below, text unchanged
    const state = this.model.state.get();
    ...
fullscreen(selector, options) {
    if (selector !== undefined && typeof selector !== "string") throw new Error("Selector must be a CSS selector");
    this.model.target.assertTabOptions(options);
    this.requireTier("fullscreen");
    return this.model.guest.fullscreen(this.fullscreenKey(options), selector);
}
exitFullscreen(options) {
    this.model.target.assertTabOptions(options);
    this.requireTier("exitFullscreen");
    return this.model.guest.exitFullscreen(this.fullscreenKey(options));
}

// D2: init scripts. The model call gets the re-check (step 8)
// before
async addInitScript(source, options) { this.requireAgentAccess(); return this.initScripts.add(source, options); }
// after
async addInitScript(source, options) {
    this.requireTier("addInitScript");
    return this.initScripts.add(source, options, () => this.requireTier("addInitScript"));
}
// removeInitScript / clearInitScripts: requireTier("removeInitScript" | "clearInitScripts"), no re-check (no await before the CDP call)

// routes: unrouteAll gates itself (it used to ride on unroute)
// before
async route(...) { if (!agentMayUseBrowserTestPower(this.model.state.get())) throw new Error(BROWSER_TEST_POWER_REFUSAL); const { tabId, ...routeOptions } = options ?? {}; await this.requestRoutes.add(urlOrRegex, response, routeOptions, tabId); }
async unrouteAll(options) { await this.unroute(undefined, options); }
// after
async route(...) { this.requireTier("route"); const { tabId, ...routeOptions } = options ?? {}; await this.requestRoutes.add(urlOrRegex, response, routeOptions, tabId, () => this.requireTier("route")); }
async unroute(urlOrRegex, options) { this.requireTier("unroute"); await this.requestRoutes.remove(urlOrRegex, options?.tabId, () => this.requireTier("unroute")); }
async unrouteAll(options) { this.requireTier("unrouteAll"); await this.requestRoutes.remove(undefined, options?.tabId, () => this.requireTier("unrouteAll")); }

// storageState: gate moves from BrowserStorageState.capture() into the facade, same slot (after the tab-option checks)
async storageState(options) {
    this.model.target.assertTabOptions(options);
    if (options?.tabId !== undefined) this.model.target.assertTabId(options.tabId, "storageState()");
    this.requireTier("storageState");
    return this.storageStateWorkflow.capture(options?.tabId, () => this.requireTier("storageState"));
}

// download: the facade gates (first, before argument validation, as today); the collaborator keeps only the re-check
waitForDownload(options?) { this.requireTier("waitForDownload"); return this.downloadCapture.wait(options, () => this.requireTier("waitForDownload")); }

// hidden runner members
async applyStorageStateForTestRun(state) { this.requireTier("applyStorageStateForTestRun"); return this.storageStateWorkflow.applyForTestRun(state, () => this.requireTier("applyStorageStateForTestRun")); }
async clearClipboardForTestRun() { this.requireTier("clearClipboardForTestRun"); await this.clipboardFacade.clearClipboardForTestRun(() => this.requireTier("clearClipboardForTestRun")); }
adoptForTestRun(runId?) {
    if (runId !== undefined && typeof runId !== "string") throw new Error("Invalid test run id");
    this.requireTier("adoptForTestRun");
    return this.model.testPowerAdoption.adopt(runId);
}
```

Notes: (a) `adoptForTestRun` gets the page-tier gate and `adopt()` keeps its own `agentGate.requireAccess()`; the double
check is intentional (the adoption model must never grant on a refused page, whoever calls it). The run-id type check
stays first, as today. (b) `releaseFromTestRun` is `open`: no call. (c) `storage` / `clock` /
`clipboard` getters, `url`, `title`, ... are `open`: no call (the step 9 check fails if an `open` method contains a
`requireTier` literal, so a gate cannot be added without changing the row).

### 6. Sub-facade classes: same pattern

```ts
// BrowserStorageFacade.ts, after (remove requireAccess, agentMay*, privateBrowserRefusal, codedError imports)
async clear(options = {}) { const { area, prefix } = validateOptions(options); this.requireTier("clear"); ... }
async set(key, value, options = {}) { <typeof check>; const { area } = validateOptions(options); this.requireTier("set"); ... }
private requireTier(member: StorageMemberName): void { TIERS.require(this.model.agentGate, member); }

// BrowserClockFacade.ts, after: gate stays in the old slot (after activeTabId(), before assertTabId); re-check passed to the model half
async install(options = {}) {
    const initialTime = resolveInitialTime(options);
    const tabId = this.activeTabId();
    this.requireTier("install");
    this.model.target.assertTabId(tabId, "clock.install()");
    await this.clock.install(tabId, initialTime, () => this.requireTier("install"));
}
// fastForward / uninstall identical shape with their own names

// BrowserClipboardFacade.ts, after: requireAccess() splits into the gate call and the tab lookup (old order: gate, then active tab)
async arm() { this.requireTier("arm"); await this.recorder.arm(this.activeTabId(), () => this.requireTier("arm")); }
async readText() { this.requireTier("readText"); return this.recorder.read(this.activeTabId(), () => this.requireTier("readText")); }
async writeText(text) { <typeof check first, as today>; this.requireTier("writeText"); await this.recorder.write(this.activeTabId(), text, () => this.requireTier("writeText")); }
/** Hidden runner path: the facade row `clearClipboardForTestRun` is gated by BrowserEditorFacade (US-2358 moves this to BrowserTestRun). */
async clearClipboardForTestRun(recheck?: AccessRecheck) { await this.recorder.reset(this.activeTabId(), recheck); }
private activeTabId(): string { const tabId = this.model.state.get().activeTabId; if (!tabId) throw new Error("No active browser tab."); this.model.target.assertTabId(tabId, "clipboard"); return tabId; }
```

Note the clipboard `typeof text` check currently runs before `requireAccess` (verified); keep that order. The hidden
`BrowserClipboardFacade.clearClipboardForTestRun` is a public class method without its own row (the describe check
allow-lists it); it is only reachable from the facade, which has already gated it; say so in its doc comment.

### 7. Model classes: no gate; the checks move out

- `BrowserStorageState.ts`: delete `requireTestPower()` and the import of `agent-access`; `capture(tabId?, recheck?)`
  and `applyForTestRun(value, recheck?)` call `recheck?.()` right after their `await this.model.target.ensureReady(...)`.
- `BrowserRequestRoutes.ts`: `add(..., tabId?, recheck?)` and `remove(pattern?, tabId?, recheck?)` call `recheck?.()`
  right after `ensureReady`.
- `BrowserInitScripts.ts`: `add(source, options?, recheck?)` calls `recheck?.()` after `ensureReady`. `remove` / `clear`
  have no await before their CDP call: no parameter.
- `BrowserPageClock.ts`: `install(tabId, initialTime, recheck?)`, `fastForward(tabId, ms, recheck?)`,
  `uninstall(tabId, recheck?)`: `recheck?.()` right after the first `ensureReady`.
- `BrowserClipboardRecorder.ts`: `arm`, `read`, `write`, `reset` take a trailing `recheck?` and call it after the
  first `ensureReady` (inside `ensure()` for `arm`/`read`/`write`: pass it through).
- `BrowserDownloadCapture.ts` (script half): drop the `agent-access` import and both inline checks;
  `wait(options?, recheck?)` keeps its argument validation and calls `recheck?.()` in the `.then` after `ensureReady`
  (that is today's second check).
- `BrowserTestPowerAdoption.ts`: `if (!agentMayAccessBrowserPage(state)) throw codedError(...)` becomes
  `this.model.agentGate.requireAccess();` (same coded error and text); drop the now-unused imports. `grant()` and
  `release()` are untouched.
- `BrowserPageRemote.ts`: `canAccessPage = () => this.model.agentGate.mayAccess()`; `indicator(state)` uses
  `this.model.agentGate.mayAccess(state)`; `accessRefusal()` returns `this.model.agentGate.accessRefusal()`; drop the
  `agent-access` import.
- `BrowserPopupModel.ts`: `this.model.agentGate.mayAccess()` in `notifyAgent`; drop the import.

`US-2358` (`BrowserTestRun`, `PageInitFeature`) calls these collaborators without a facade and without a `recheck`; the
parameter is optional on purpose. Fold the re-check into `PageInitFeature` there if it still fits.

### 8. Why the re-check (await-then-act gaps)

Every test-tier member that awaits `ensureReady` between its gate and its effect can lose power in that window:
`releaseFromTestRun()` (`BrowserTestPowerAdoption.release()`) flips `testPowerAdopted` off, and a timed-out test's
cleanup can overlap an in-flight call. A late `addInitScript` or `route` would then register on a page the user owns
after the run released it, and an init script survives until the tab closes. Verified awaits after the gate:
`addInitScript` (`BrowserInitScripts.add`), `route` / `unroute` / `unrouteAll`, `storageState`
(`capture`), `applyStorageStateForTestRun`, `clipboard.arm` / `readText` / `writeText` / reset, `clock.install` /
`fastForward` / `uninstall`, `waitForDownload` (already re-checked today). No gap: `removeInitScript` and
`clearInitScripts` (no await before the CDP call), `storage.set` / `storage.clear` (one `evaluate`, page tier, and
`isIncognito` / `isTor` / `openedByAgent` never change after creation, so a page-tier decision cannot change mid-call).
Before D2 the same gap existed for `route` and the others but not for `addInitScript` / `clock.*` (page access cannot be
revoked), which is why D2 makes the re-check necessary now.

### 9. `scripts/describe-tables-check.mjs`: check that every browser row declares a tier, and that the declaration is used

Add one `checkBrowserTiers()` after `checkCallPolicy()` (same AST-only style, reusing `rowsByOwner`, `property`,
`findClass`):

1. For the owners `BrowserEditorFacade` and every sub-facade found by `describedSubFacades()`, every row whose
   `row.file` is under `${API_WRAPPER}/browser/` must have `property(row.node, "tier")` with a string literal in
   `open | page | test`; otherwise `"<file>: <Owner>.<name>: browser row needs tier: \"open\" | \"page\" | \"test\""`.
   (Rows from `ai-vision/` - shared automation members and aliases - are exempt; `APP_MEMBER` is not collected.)
2. Declared vs used: for each such row that has a class member of the same name, the member's text contains
   `requireTier("<name>")` if and only if the tier is not `open`. Failure messages: `"<Owner>.<name>: tier \"test\" but no requireTier(\"<name>\") call"` /
   `"<Owner>.<name>: tier \"open\" but the member calls requireTier"`. Rows without a class member (hidden alias rows) are skipped.
3. Update the header comment and `doc/standards/ai-vision-descriptors.md` section 9 (one bullet: "Browser tiers").

Run `node scripts/describe-tables-check.mjs` after step 4 and expect step 1 to be clean and step 2 to fail until step 5
and 6 are done; the script runs inside `npm run lint`.

### 10. Do not change

`agent-access.ts` keeps its exports (`PageWrapper` and the gate use it; update only its header comment to name the gate),
`PageWrapper.ts`, `window-screen.ts`, `src/shared/browser-agent-access.ts`, `src/test-host/**`,
`BrowserTestAdoptionConsent.ts`, `BrowserTargetModel.ts`, the shared automation rows and aliases.

### 11. Agent-facing text for D2 (exact wording)

One sentence is used everywhere: **`Agent-opened or test-adopted pages only.`** (the sentence `route` and `waitForDownload`
already carry). Edit only the places below; member lines (`summary`) do not change, `$describe` order does not
change, `tier` is never shown.

**Descriptor rows (`browser-editor-facade-definitions.ts`)**

- `addInitScript` help: `"Agent-opened or test-adopted pages only. Not in the current document. Covers the main frame and same-process child frames, not out-of-process iframes. Survives reload and cross-origin navigation; removed when the tab closes. Source at most 1,000,000 chars; 50 per tab. Opening DevTools pauses them until the next automation call. Uncaught errors: pageErrors()."`
- `removeInitScript`: add `help: "Agent-opened or test-adopted pages only."`
- `clearInitScripts`: add `help: "Agent-opened or test-adopted pages only."`
- `storageState` help: prepend `Agent-opened or test-adopted pages only. ` to the current help (tier unchanged, stated for the first time on the row).
- `route`, `waitForDownload`: unchanged.
- `BROWSER_EDITOR_HELP`: unchanged (it states only the private-page rule, not tiers; the per-member sentence is the single owner of each member's tier, per standards section 3).

**Sub-facade nodes**

- `BrowserClockFacade.help`: prepend `Agent-opened or test-adopted pages only. ` before `To fake time from startup: ...`.
- `BrowserClipboardFacade` descriptor `help`: prepend the same sentence before `Call arm() before the page action. ...`.
- `BrowserStorageFacade` descriptor: add `help: "Acts on the current document only, like evaluate(); no test power needed."`

**`src/renderer/api/types/browser-editor.d.ts`** (then confirm `assets/editor-types/browser-editor.d.ts` is regenerated
identically; the two are byte-identical in git today and `folder-structure.md` says the Vite plugin copies it):

- `addInitScript`: `/** Register source to run unchanged before scripts in future documents in the selected browser tab. Test power: agent-opened or test-adopted pages only. */`
- `removeInitScript`: `/** Remove one init script previously registered on the selected browser tab. Test power. */`
- `clearInitScripts`: `/** Remove all init scripts registered on the selected browser tab and return their count. Test power. */`
- `storageState`: add `/** Cookies and current-origin Web Storage of the selected tab. Test power; sensitive. */`
- `clock` property: `/** Page-scoped fake clock controls. Test power: agent-opened or test-adopted pages only. */`
- `clipboard` property: `/** Page-scoped clipboard observation and one-shot test paste input. Test power. */`
- `IBrowserStorage`: one-line comment `/** Acts on the current document only; no test power needed. */`

**Guides (`assets/guides/agents/`; run `npm run guides:check` after)**

- `browser.md` table row: `addInitScript`, `removeInitScript`, `clearInitScripts` -> append ` Test power: agent-opened or test-adopted pages only.`
- `browser.md` row `clock`: append ` Test-power pages only.` (same wording style as the `route` row).
- `browser.md`, section "Init scripts at document start": after the first paragraph add `Init scripts are a test power: they need a page opened by the agent (pages.showBrowserPage over MCP, ctx.openBrowser()) or adopted with ctx.usePage(); a page the user opened is refused until the user approves the adoption prompt, and user-opened incognito/Tor pages cannot be adopted.`
- `browser.md`, the storage sentence `These helpers follow normal page access.` -> `storage.clear and storage.set follow normal page access (they act on the current document, like evaluate()); storageState() is a test power.`
- `browser.md`, "Page fake clock": append to the first sentence of the section `This is a test power (agent-opened or test-adopted pages only).`
- `temporary-site-extensions.md` (line ~11-20): after `... use the separate browser-editor addInitScript(...) ... methods.` add `Init scripts are a test power: agent-opened or test-adopted pages only.`
- `web-app-tests/browser-models-and-playwright.md` table row `addInitScript`, `storageState`, `clock`: replace `Supported with Persephone scope and cleanup rules.` with `Test powers: pages opened by the run or adopted with ctx.usePage(); Persephone cleanup rules apply.`
- `web-app-tests/call-boundary-and-examples.md` is at 20,179 characters and passes `guides:check` today; it already tells the reader to use `ctx.openBrowser()` / `ctx.usePage()` for these calls. **Do not edit it** (no headroom check has been made); if a change is wanted, keep it net-zero length and re-run `guides:check`.
- `web-app-tests/index.md`, `attached-runs-and-results.md`, `run-options.md`, `browser-request-routing.md`: no change (all examples use `ctx.openBrowser()` / `ctx.usePage()`; the routing page already says test power).
- `boards/bridge-versions.md`: new first paragraph, before the `1.73.0` one:
  `Bridge `1.74.0` makes the browser-editor init-script members (`addInitScript`, `removeInitScript`, `clearInitScripts`) and the page clock (`clock.install`, `clock.fastForward`, `clock.uninstall`) test powers through `window.persephone.call()`, like `route()`, `clipboard`, `storageState()` and `waitForDownload()`: they work only on a page the agent opened or one adopted for a test run, and a page a board opened is not agent-opened. `window.persephone` is unchanged. Boards that need them declare `minBridgeVersion: "1.74.0"` and adopt the page first (`adoptForTestRun()`, which asks the user for a page they opened).`
- `boards/bridge-versions-browser-automation.md`: in the `1.61.0` paragraph, after `...limited to test-power pages; the newest matching route wins.` add `Since 1.74.0 the init-script members are test powers too.`; in the clock sentence replace `This extends Bridge 1.61.0 without another version bump.` with `This extends Bridge 1.61.0; since 1.74.0 the clock is a test power.`
- `assets/guides/whats-new.md`, "Version 5.0.25 (Upcoming)", Improvements: one bullet, `Browser init scripts and the page clock are test powers: agents can use them only on pages they opened or adopted for a test run, like request routing.`

**Bridge version (`src/shared/board-bridge-version.ts`)**

```ts
// add after the 1.73.0 comment line
// 1.74.0 makes browser init scripts (addInitScript, removeInitScript, clearInitScripts) and the page clock (clock.install, clock.fastForward, clock.uninstall) test powers of persephone.call(); window.persephone is unchanged.
export const BOARD_BRIDGE_VERSION = "1.74.0";   // was 1.73.0
```

The only other places that spell the version (`rg "1\.73\.0"` over the repo, excluding `.vite`, `node_modules`, `qa/runs`): the guides above,
`assets/demo-board/index.html` (a "1.73.0+" note about `openTerminal`, stays), `doc/architecture/key-files.md` (the
bridge-version row: add the `1.74.0` clause), `doc/tasks/completed.md` (history, no change).

**Docs for the completion step (`/document`, not part of the implementation)**: `doc/architecture/browser-editor.md`
(the "Browser test powers" section ~1473, the private-page paragraph ~1735, the file table ~516: add
`BrowserAgentGate.ts`, `browser-member-tier.ts`), `doc/architecture/scripting.md` (~702), `doc/architecture/key-files.md`
(rows at 444 and 988), `doc/standards/ai-vision-descriptors.md` section 9.

### 12. Verification

1. `npm run typecheck` (the `scripting` folder is strict), `npm run lint` (ESLint zones and `describe-tables-check`),
   `npm run guides:check`.
2. Grep: `rg "agentMayAccessBrowserPage|agentMayUseBrowserTestPower|privateBrowserRefusal|BROWSER_TEST_POWER_REFUSAL" src/renderer`
   lists only `editors/browser/BrowserAgentGate.ts`, `editors/browser/agent-access.ts`,
   `scripting/api-wrapper/PageWrapper.ts` and the comment in `window-screen.ts`. `rg "requireAgentAccess"` finds nothing.
3. `$describe` of `pages[i].editor`, `.storage`, `.clock`, `.clipboard` shows no `tier` field and the member order is
   unchanged (compare with a `$describe` taken before the change).
4. Live (MCP, an agent-opened page from `pages.showBrowserPage`): `addInitScript`, `removeInitScript`, `clearInitScripts`,
   `clock.install` -> `fastForward` -> `uninstall`, `storage.set`, `clipboard.arm`, `route` all work.
5. Live (a normal page the user opened, no adoption): `addInitScript`, `removeInitScript`, `clearInitScripts`, `clock.install`
   now fail with the `BROWSER_TEST_POWER_REFUSAL` text (plain error); `storage.set` / `storage.clear` still work;
   `adoptForTestRun()` still asks the user (D1).
6. Live (a page the user opened in Incognito or Tor): every member that refuses today still refuses; the facade members
   that were plain errors now carry ` [private-page]`; `pages[i].editor.url` and the shared automation members are
   refused through the page node as before.
7. One web-app runner run that uses `ctx.openBrowser`, `ctx.usePage`, `clock.install` and `addInitScript`: the cleanup
   log shows `clock-uninstalled ok`, `init-scripts-cleared ok`, `test-power-released ok`.

## Concerns

1. **`open` means "no member-level check", not "safe on a private page".** `getText`, `getHtml`, `getValue`,
   `getAttribute`, `exists`, `navigate*`, `evaluate`, `snapshot`, `screenshot` and the other content members are `open`
   only because `Page.restricted()` stops the call tree first. Keeping them `open` preserves today's behaviour (this
   task must not change any member's behaviour except D2). With the table in place, making any of them `page` is a
   one-word change plus one `requireTier` line; whether to do that is for the epic owner (see item 8).
2. **Where private pages are enforced for shared automation members.** One statement, kept in the comment above
   `BROWSER_EDITOR_MEMBERS`: shared automation rows (`BROWSER_AUTOMATION_MEMBERS`) have no tier; on a private
   user-opened page they are refused solely by `PageWrapper.aiRestricted()` on the `call` tree.
3. **Why `PageWrapper` does not use the gate.** `PageWrapper` evaluates a raw state snapshot of whatever editor the page
   holds (`this.model.state.get() as IBrowserPrivacyState`), may run before a `BrowserEditor` exists, and is part of the
   startup bundle; importing `BrowserAgentGate` would pull the browser editor chunk into it (the existing reason for the
   dependency-free `agent-access.ts`). Its two uses (`restricted()` text and hiding `url` in the summary) are
   state-based, not member gates, and stay on `agent-access.ts`. The gate's own use of `agent-access.ts` keeps one
   definition of the rule.
4. **Refusal texts and codes.** Texts are byte-identical. `private-page` coding: the 15 facade members that threw a
   plain Error now throw the coded error (same text), which matches the EPIC-240 policy and the clock/storage/adoption
   behaviour; the visible effect is ` [private-page]` on the error line. `BROWSER_TEST_POWER_REFUSAL` is **not** coded
   today and stays a plain Error. A private user page asking for a test member still gets the test-power text, not the
   private-page text, as today.
5. **No reordering.** Every gate call sits where its old check sat, including the odd orders (`storageState` and
   `fullscreen`: argument/tab checks first, `clock`: active-tab lookup first, `clipboard.writeText`: `typeof` first).
   Moving all gates to the front is a separate, optional follow-up.
6. **D2 is a breaking change for two callers, by design.** An MCP agent using these six members on a page the user
   opened now needs adoption (user prompt, D1). A board cannot reach them on a page it opened either: `handleBoardCall`
   runs `ScriptContext({ origin: "board" })`, so `PageCollectionWrapper.showBrowserPage` does not set `openedByAgent`;
   the board must call the hidden `adoptForTestRun()` (consent prompt outside a test window). No board in this repo,
   `persephone-boards`, `test-boards` or `persephone-site-extensions` uses the six members. Hence the bridge bump and the
   guide text. Verify live on a board `call` (item 5 of the verification list can be repeated through the board bridge).
7. **Doc inaccuracy found.** `doc/architecture/browser-editor.md` (~1735) says a thrown refusal carries `private-page`;
   before this task only clock, storage and adoption did. The document step corrects it.
8. **Out of scope, for the epic owner: scripts reach private pages' automation members.** Confirmed by reading, not by a
   live run: in `script.execute` (and in any MCP-run script), `app.pages[i].editor` / `page.editor` is built by
   `editorFacadeRegistry.create` (`PageWrapper.editor`) and returns the `BrowserEditorFacade` directly. The
   `Page.restricted()` refusal exists only in the ai-vision resolver, which a script does not go through. The shared
   automation members and the `open` members (`click`, `evaluate`, `snapshot`, `screenshot`, `getText`, `getHtml`,
   `navigate`, `networkRequests`, `consoleMessages`, ...) have no check, so a script can drive and read a user-opened
   Incognito/Tor page; the facade members that call a gate (`popups`, `siteActions`, `attachTestExtension`,
   `storageState`, `route`, ...) do refuse. `doc/architecture/browser-editor.md` (~1739) already records "This
   browser-automation boundary does not constrain trusted `script.execute`", so this is a documented stance, not a
   regression, but it conflicts with "private pages the user opened stay refused on every path". If the owner wants it
   closed, the table makes it cheap: tier the content members `page`. Not changed here. A live run in an MCP session on a
   user-opened Incognito page (`script.execute` with `app.pages[i].editor.getText("body")`) would confirm it.
9. **Generated `.d.ts` copy.** `assets/editor-types/browser-editor.d.ts` is a tracked, generated copy of
   `src/renderer/api/types/browser-editor.d.ts` (identical blobs today); after editing the source, start the dev build once
   (or copy the file) so the tracked copy matches, and check `git diff --stat` shows both.
10. **`as const` typing.** If `as const satisfies readonly IBrowserAiMember[]` conflicts with the existing `members:`
    spreads or with `describeEditor`'s `readonly IAiMember[]`, fall back to a plain `readonly IBrowserAiMember[]`
    annotation and keep the runtime table (step 3). The describe-check (step 9) is the static net either way.
11. **Hand-off to US-2358.** `BrowserTestRun` will call `BrowserInitScripts`, `BrowserPageClock`,
    `BrowserClipboardRecorder`, `BrowserStorageState` and `BrowserRequestRoutes` directly while it holds power; they stay
    gate-free and the `recheck` parameters stay optional. The tier table does not describe the run owner.
12. **No i18n, no UI text, no unit tests** (project rule). The guides edit is agent-facing prose only.

## Acceptance criteria

- [ ] `BrowserAgentGate` exists in `src/renderer/editors/browser/`, is created as `BrowserEditor.agentGate`, and its
      `requireAccess()` throws `codedError("private-page", privateBrowserRefusal(state))`, `requireTestPower()` throws
      `new Error(BROWSER_TEST_POWER_REFUSAL)`; texts unchanged.
- [ ] In `src/renderer/editors` and `src/renderer/scripting` the four identifiers `agentMayAccessBrowserPage`,
      `agentMayUseBrowserTestPower`, `privateBrowserRefusal`, `BROWSER_TEST_POWER_REFUSAL` appear only in
      `BrowserAgentGate.ts`, `agent-access.ts`, `PageWrapper.ts` and a comment in `window-screen.ts`.
- [ ] Every row of `BROWSER_EDITOR_MEMBERS` and of the storage, clipboard and clock tables has a required `tier`; a row
      without one fails `npm run typecheck` and, at module load, `browserTierTable` throws.
- [ ] Every non-`open` facade or sub-facade member calls `requireTier("<its name>")`; no member calls an `agentMay*`
      predicate; `describe-tables-check` fails for a missing tier and for a declared/used mismatch.
- [ ] Tier changes (D2), and only these: `addInitScript`, `removeInitScript`, `clearInitScripts`, `clock.install`,
      `clock.fastForward`, `clock.uninstall` move from page access to test power. All other members keep their gate.
- [ ] `storage.set` / `storage.clear` remain page access; `route`, `unroute`, `unrouteAll`, `storageState`,
      `applyStorageStateForTestRun`, `clipboard.*`, `clearClipboardForTestRun`, `waitForDownload` remain test power.
- [ ] After the awaited `ensureReady` in each test-tier member that has one (list in step 8) the tier is re-checked.
- [ ] `testPowerAdopted` is still set only by `BrowserTestPowerAdoption.grant()` and cleared by `release()`; no new
      path grants test power; user-opened Incognito/Tor pages are refused on every member that refused them before.
- [ ] `$describe` output has no `tier` field and the same member order; the rows' help and node help carry the new
      sentence exactly as listed in step 11; `browser-editor.d.ts` (and its generated copy), the guides and the bridge
      history are updated; `BOARD_BRIDGE_VERSION` is `1.74.0` with its history line.
- [ ] `npm run typecheck`, `npm run lint`, `npm run guides:check` pass; the live checks in step 12 are done.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/browser/BrowserAgentGate.ts` | New: `BrowserAgentGate`, `BrowserMemberTier`, `AccessRecheck` |
| `src/renderer/editors/browser/BrowserEditor.ts` | `agentGate` field, created first in the constructor |
| `src/renderer/editors/browser/agent-access.ts` | Header comment only (names the gate) |
| `src/renderer/editors/browser/BrowserPageRemote.ts` | `canAccessPage`, `accessRefusal`, `indicator` use the gate |
| `src/renderer/editors/browser/BrowserPopupModel.ts` | `notifyAgent` uses the gate |
| `src/renderer/editors/browser/BrowserTestPowerAdoption.ts` | `adopt()` uses `agentGate.requireAccess()` |
| `src/renderer/editors/browser/BrowserStorageState.ts` | Remove `requireTestPower`; `recheck` parameters |
| `src/renderer/editors/browser/BrowserRequestRoutes.ts` | `recheck` parameters |
| `src/renderer/editors/browser/BrowserInitScripts.ts` | `recheck` on `add` |
| `src/renderer/editors/browser/BrowserPageClock.ts` | `recheck` on `install`, `fastForward`, `uninstall` |
| `src/renderer/editors/browser/BrowserClipboardRecorder.ts` | `recheck` on `arm`, `read`, `write`, `reset` |
| `src/renderer/scripting/api-wrapper/browser/browser-member-tier.ts` | New: `IBrowserAiMember`, `toBrowserAgentMember`, `browserTierTable` |
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` | `tier` on every row, `BROWSER_FACADE_TIERS`, `BrowserFacadeMemberName`, D2 help text |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | Remove `requireAgentAccess` family; `requireTier` per member; `recheck` plumbing; `unrouteAll` gates itself |
| `src/renderer/scripting/api-wrapper/browser/BrowserStorageFacade.ts` | Tier table, `requireTier`, `help` |
| `src/renderer/scripting/api-wrapper/browser/BrowserClipboardFacade.ts` | Tier table, `requireTier`, tab lookup split from the gate, help sentence |
| `src/renderer/scripting/api-wrapper/browser/BrowserClockFacade.ts` | Tier table (D2: `test`), `requireTier`, help sentence |
| `src/renderer/scripting/api-wrapper/browser/BrowserDownloadCapture.ts` | Inline checks removed; `recheck` parameter |
| `scripts/describe-tables-check.mjs` | `checkBrowserTiers()` |
| `src/renderer/api/types/browser-editor.d.ts` and `assets/editor-types/browser-editor.d.ts` | Test-power comments |
| `src/shared/board-bridge-version.ts` | `1.74.0` and history comment |
| `assets/guides/agents/browser.md`, `temporary-site-extensions.md`, `web-app-tests/browser-models-and-playwright.md`, `boards/bridge-versions.md`, `boards/bridge-versions-browser-automation.md`, `assets/guides/whats-new.md` | D2 wording, bridge history |
| `doc/standards/ai-vision-descriptors.md`, `doc/architecture/browser-editor.md`, `scripting.md`, `key-files.md` | Completion-step documentation |

### Files that need no change

`src/renderer/scripting/api-wrapper/PageWrapper.ts`, `PageCollectionWrapper.ts`, `AutomationSurface.ts`,
`src/renderer/scripting/ai-vision/browser-automation-members.ts`, `browser-playwright-aliases.ts`,
`namespaces/window-screen.ts`, `src/shared/browser-agent-access.ts`, `src/shared/ai-vision-call-policy.ts` (the tier is
browser-local, not a call-policy field), `src/renderer/editors/browser/BrowserTargetModel.ts`,
`BrowserTestAdoptionConsent.ts`, the `isPrivateBrowserSession` UI callers (bookmarks, tabs, toolbar, search history,
site extensions, `register-editors.ts`), `src/test-host/**` (runner cleanup still works while the page holds power),
`integration-test/**`, `assets/test-suite-template/**`, `assets/boards/**`, `boards-assets/**`,
`assets/guides/agents/browser-request-routing.md`, `web-app-tests/index.md`, `web-app-tests/call-boundary-and-examples.md`
(at its size limit, see step 11), `web-app-tests/attached-runs-and-results.md`, `web-app-tests/run-options.md`,
`eslint.config.mjs` (no new zone needed), `scripts/typecheck-strict.mjs`.
