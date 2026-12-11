# US-2361: Agent-origin scripts reach user private pages

**Epic:** [EPIC-242](../../epics/EPIC-242.md) · **Finding:** US-2361 (recorded by EPIC-240) · **Priority:** P1 (privacy) · **Effort:** M

## Goal

No agent path reads or drives a page the user opened in Incognito or Tor mode, and none captures it through `window.screen`.
Today the `call` tree refuses such a page, but an agent-origin script (MCP `script.execute`, a board's
`persephone.call("script.execute")`, a page script an agent runs with `runScript()`) goes straight to the facade and answers.
The fix carries the caller's script origin down to the browser facade and the window screen, and asks the existing access
rule there. User scripts (F5, autoload) keep working on the user's own private pages.

## Background

### The bug (confirmed live on 2026-12-11)

A user-opened Incognito page was refused by the `call` tree (`Page.restricted()`, `PageWrapper.aiRestricted`). An MCP
`script.execute` script got `app.pages.findPage(id).editor` (a `BrowserEditorFacade`) and read `url`, `getText("h1")`,
`getValue("#pw")` (a password value), `evaluate(...)` and `snapshot()`. `app.window.screen.screenshot()` in an agent
script returned an image while the private page was visible (the `call` tree refuses `window.screen` then).

Why (verified in code):

- `PageWrapper.aiRestricted()` (`scripting/api-wrapper/PageWrapper.ts`) is the only place the rule is applied for a page
  node, and it is an AiVision descriptor gate: it exists only on the `call` tree. A script holds the facade object itself.
- `BrowserEditorFacade` members with row tier `"open"` (`browser/browser-editor-facade-definitions.ts`) call nothing;
  `BrowserAgentGate.require("open")` is a no-op by design. The shared automation members (`BROWSER_AUTOMATION_MEMBERS`:
  `click`, `evaluate`, `snapshot`, `screenshot`, `networkRequests`, locator reads, ...) go through `AutomationSurface`,
  which has no gate at all.
- `app.window` is passed straight through by `AppWrapper` (`appServiceDescriptors` loop), so `app.window.screen` is the
  real singleton `WindowScreen` (`api/window-screen.ts`). Only its AiVision descriptor (`restrictedWindowScreen` in
  `ai-vision/namespaces/window-screen.ts`) refuses.
- `ScriptContext` creates a call context only when a tip collector exists, and never records the origin
  (`"user" | "agent" | "autoload" | "board"`). The facade cannot tell who is calling.

### Two more bypasses of the same kind (found while verifying; both fixed here)

- `PageWrapper.runScript()` calls `scriptRunner.runWithResult(...)`, which hard-codes origin `"user"`
  (`ScriptRunner.runWithResult` -> `executeWithContextAndFlags(script, "user", ...)`). An agent (call tree
  `pages[i].runScript()` or an agent script) can write script text into any page and run it as a user script, which
  would read the private page unchallenged.
- `TextEditorFacade.runScript(all?)` and `runRelatedScript(all?)` (`scripting/api-wrapper/TextEditorFacade.ts`) call
  `runPageScript(...)` (`scripting/run-page-script.ts`), which also calls `runWithResult` with `"user"`. Same bypass through
  `pages[i].editor.runScript()` on a text page. Reachable from the `call` tree and from scripts (confirmed by reading the
  registry: `registerEditorFacade("monaco", ...)` builds a `TextEditorFacade` for every text page).

`PageWrapper.runScript`, `TextEditorFacade.runScript` and `runRelatedScript` are the only callers of `runWithResult`
besides the user keymap and chrome (`TextPageKeymap`, `TextChromeView`, which must stay user origin).

### The rule and its owners (guardrails 4 and 8 of the 2026-12 review)

No new access rule. Existing owners are reused:

| Rule | Owner | Reused by this task |
|---|---|---|
| "May an agent read or drive this browser page?" | `agentMayAccessBrowserPage` (`shared/browser-agent-access.ts`), re-exported by `editors/browser/agent-access.ts`; text `privateBrowserRefusal` | Through `BrowserAgentGate.requireAccess()` (the coded `private-page` error). `PageWrapper` keeps calling `agent-access.ts` directly (loads at startup). |
| Browser-editor owner of the rule | `BrowserAgentGate` (`editors/browser/BrowserAgentGate.ts`) | Gains one caller-aware method; `BROWSER_FACADE_TIERS.require` passes the flag through. |
| "Which window content may an agent drive?" (stricter: any visible private page blocks) | today a private function `restrictedWindowScreen` in `ai-vision/namespaces/window-screen.ts` | Moves to `api/window-screen.ts` as the exported `windowScreenRefusal()`; the descriptor and the agent screen both call it. |
| "Is this caller an agent?" | **new, one named predicate**: `isAgentCaller(origin)` in new `scripting/script-origin.ts` | Used by `BrowserEditorFacade`, `AppWrapper`, `PageWrapper.runScript`, `TextEditorFacade`. |
| "Does this context's opened page count as agent-opened?" | **new, named**: `originOpensAgentPages(origin)` in the same file (`origin === "agent"` only; a board's pages are NOT agent-opened, EPIC-240 / D1 rely on that) | Replaces the `openedByAgent` boolean constructor parameters of `AppWrapper` and `PageCollectionWrapper` (one fact, one carrier). |
| One entry for every automation operation | `AutomationSurface.run()` | Gains one `access?: () => void` option called first. |

### Design decisions (resolved)

1. **Origin travels in `IAiCallContext`** (`scripting/ai-vision/root.ts`) as `origin?: ScriptOrigin`. `ScriptContext` always
   sets it. Per-call contexts built elsewhere (`ai-vision/call.ts` `resolveAiCall`, `AppWrapper.call`,
   `board-host-rpc.ts`) do not need to repeat it: `PageCollectionWrapper.withCallContext(...)` re-applies the origin of the
   collection it was minted with, so a per-call context never replaces it. The two constructors that mint the origin
   (`AppWrapper`, `PageCollectionWrapper`) take the stricter type `IScriptCallContext` (origin required), so forgetting it
   is a compile error.
2. **Agent callers: `"agent"` and `"board"`.** `"user"` and `"autoload"` are not agent callers. `isAgentCaller(undefined)` is
   `false` (a page wrapper built outside a script context, which does not exist today, behaves as before).
3. **`BrowserAgentGate.require(tier, agentCaller)`**: for an agent caller tier `"open"` is enforced as `"page"`; `"page"` and
   `"test"` behave as today for everyone. A user-origin script keeps "open" open.
4. **`AppWrapper`'s `openedByAgent` constructor flag is dropped**; both wrappers derive it from the carried origin through
   `originOpensAgentPages`. This is a clean change (the only constructor call site is `ScriptContext`).
5. **`releaseFromTestRun` stays ungated** (row tier `"open"`, member carries a comment). The test runner calls it as cleanup
   and it must always work; it only undoes what a run added, and a user-opened private page can never be adopted, so there is
   nothing on such a page to undo. The lint rule gets a named exemption for it (see step 11).
6. **`window.screen` for an agent caller** is a second `WindowScreen` instance created with `{ guardPrivatePages: true }`,
   exposed through a window view (`Object.create(app.window, { screen })`) that `AppWrapper.window` returns for agent callers
   only. The view and its screen and recording are registered for AiVision with the same describe functions as the
   singletons, so the `call` tree's `window.*` paths behave exactly as today (the descriptor's `restricted` still refuses
   first; the hook is the script path's equivalent).
7. **Refusal behaviour.** Browser facade refusals throw `codedError("private-page", privateBrowserRefusal(state))` exactly as
   `requireAccess()` does. The window-screen refusal throws `codedError("private-page", <verbatim windowScreenRefusal text>)`.
   Refusal texts are not changed.
8. **`runScript` and the text facade run with the caller's origin when the caller is an agent** (`"agent"` or `"board"`),
   otherwise `"user"` as today (an `"autoload"` caller keeps getting `"user"`).

### Reachability checks done

- Playwright aliases (`ai-vision/browser-playwright-aliases.ts`) are provided by `provideBrowserPlaywrightAlias(this, name)`
  with the facade as host and call `click`, `type`, `pressKey`, `navigateAndWait`, `select`, `check`, `uncheck`, `getText`,
  `getValue`, `wait`, `back`, `forward`. All are facade methods that this task gates, so the aliases are covered with no change.
- Sub-facades `storage`, `clock`, `clipboard` (`browser/Browser*Facade.ts`) have only `page`/`test` rows and already gate
  every member through their own tier tables. Only the browser facade's three getters (`storage`, `clock`, `clipboard`, row
  tier `"open"`) are ungated today.
- `new PageWrapper(` sites: `ScriptContext`, `PageCollectionWrapper.wrap`, `PageCollectionWrapper.all`,
  `PageWrapper.grouped` (`GroupedPageWrapper`), `PageWrapper.runScript` (inner `current`). All already pass `callContext`
  through; only the content of the context changes. `new PageCollectionWrapper(`: `AppWrapper` ctor and
  `PageCollectionWrapper.withCallContext`. `withCallContext(` callers: `AiRoot.pages`, `AiRoot.page` (root.ts). `new AppWrapper(`:
  `ScriptContext` only. `AppWrapper.call` builds `{ timeoutMs, maxLength }` for a nested `AiRoot`; the origin comes from the
  collection, so nothing to add there.
- A board's `persephone.call` runs in `new ScriptContext({ origin: "board" })` (`api/boards/board-host-rpc.ts`), then
  `resolveAiCall(context, ...)`. `script.execute` inside any tree goes through `ScriptNode` -> `scriptRunner.runWithCapture`
  which is origin `"agent"`. So board calls reach this fix through both the tree (`pages[i].editor...`, origin `"board"`) and
  `script.execute` (origin `"agent"`).
- ESLint import zones: `api/window-screen.ts` already imports `./pages` transitively (through `./window-recording`) and
  `../scripting/api-wrapper/AutomationSurface`; the new imports (`shared/browser-agent-access`, `shared/coded-error`,
  `shared/editor-ids`, `./pages`) add no new zone crossing. `scripting/script-origin.ts` imports nothing. `editors/browser/`
  never imports `scripting/` (the gate receives a boolean).

## Implementation plan

Search by symbol; line numbers drift.

### 1. `src/renderer/scripting/script-origin.ts` (new; owner of "who is calling")

```ts
/** Who started a script run. Set once by ScriptContext. */
export type ScriptOrigin = "user" | "agent" | "autoload" | "board";

/**
 * The one predicate for "an agent is calling": MCP script.execute and the `call` tree ("agent") and a board's
 * persephone.call ("board"). The user's own scripts (F5, autoload) are not agent callers.
 */
export function isAgentCaller(origin: ScriptOrigin | undefined): boolean {
    return origin === "agent" || origin === "board";
}

/** Browser pages a context opens are the agent's own only for "agent"; a board's pages are not agent-opened. */
export function originOpensAgentPages(origin: ScriptOrigin | undefined): boolean {
    return origin === "agent";
}

/** The origin a page script run by this caller gets: an agent caller keeps its origin, everyone else runs as the user. */
export function scriptRunOrigin(origin: ScriptOrigin | undefined): ScriptOrigin {
    return origin !== undefined && isAgentCaller(origin) ? origin : "user";
}
```

- [ ] Create the file as above.

### 2. `src/renderer/scripting/ai-vision/root.ts` — carry the origin

```ts
// before
export interface IAiCallContext {
    readonly timeoutMs?: number;
    ...
    readonly tipCollector?: AgentTipCollector;
}
// after
import type { ScriptOrigin } from "../script-origin";

export interface IAiCallContext {
    /** Who runs the script. Set by ScriptContext; PageCollectionWrapper.withCallContext re-applies it, so per-call contexts omit it. */
    readonly origin?: ScriptOrigin;
    readonly timeoutMs?: number;
    ...
    readonly tipCollector?: AgentTipCollector;
}

/** The context a script context mints: the origin is required (a compile error to forget it). */
export type IScriptCallContext = IAiCallContext & { readonly origin: ScriptOrigin };
```

- [ ] Edit `IAiCallContext` and add `IScriptCallContext`.
- [ ] `SCRIPT_HELP` (same file): add one line after "No sandbox: full Node.js (require), files, processes and network.":
  `Browser pages the user opened in Incognito or Tor mode refuse the script API (private-page), as they do on the call tree; pages the script opens itself stay readable.`
  (Agent-facing text; `scripting/ai-vision/call-policy` tests are not involved.)
- [ ] `AiRoot` (`pages`, `page`, `window`) needs no code change.

### 3. `src/renderer/scripting/ScriptContext.ts` — always carry the origin

```ts
// before
import type { IAiCallContext } from "./ai-vision/root";
...
origin: "user" | "agent" | "autoload" | "board";
...
const isMcp = origin === "agent";
const callContext: IAiCallContext | undefined = "tipCollector" in options
    ? { tipCollector: options.tipCollector }
    : undefined;
this.page = page ? new PageWrapper(page, this.releaseList, this.outputFlags, callContext) : undefined;
this.app = new AppWrapper(this.releaseList, isMcp, this.page, callContext);

// after
import type { IScriptCallContext } from "./ai-vision/root";
import type { ScriptOrigin } from "./script-origin";
...
origin: ScriptOrigin;
...
const isMcp = origin === "agent";   // unchanged: Log View start message and ui facade only
const callContext: IScriptCallContext = { origin, tipCollector: options.tipCollector };
this.page = page ? new PageWrapper(page, this.releaseList, this.outputFlags, callContext) : undefined;
this.app = new AppWrapper(this.releaseList, this.page, callContext);
```

- [ ] Apply. `tipCollector: undefined` is equivalent to the absent key for every consumer (`callContext?.tipCollector`).

### 4. `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts`

```ts
// before
constructor(
    private readonly pages: PagesModel,
    private readonly releaseList: Array<() => void>,
    /** MCP-originated context: browser pages opened here are marked as the agent's own. */
    private readonly openedByAgent = false,
    private readonly callContext?: IAiCallContext,
) {}
...
withCallContext(callContext?: IAiCallContext): PageCollectionWrapper {
    if (callContext === this.callContext) return this;
    return new PageCollectionWrapper(this.pages, this.releaseList, this.openedByAgent, callContext);
}

// after
constructor(
    private readonly pages: PagesModel,
    private readonly releaseList: Array<() => void>,
    private readonly callContext: IScriptCallContext,
) {}

/** MCP-originated context ("agent"): browser pages opened here are marked as the agent's own. */
private get openedByAgent(): boolean { return originOpensAgentPages(this.callContext.origin); }

/** A per-call context never replaces the origin this collection was minted with. */
withCallContext(callContext?: IAiCallContext): PageCollectionWrapper {
    if (callContext === this.callContext) return this;
    return new PageCollectionWrapper(this.pages, this.releaseList, { ...callContext, origin: this.callContext.origin });
}
```

- [ ] Apply; `showBrowserPage` and `openUrlInBrowserTab` keep reading `this.openedByAgent` (now the getter). `wrap` and `all`
  keep passing `this.callContext` to `new PageWrapper(...)`; no change.
- [ ] Import `IScriptCallContext` (type) and `originOpensAgentPages`.

### 5. `src/renderer/scripting/api-wrapper/AppWrapper.ts`

```ts
// before
constructor(releaseList, openedByAgent = false, private readonly contextPage?: PageWrapper, callContext?: IAiCallContext) {
    this.releaseList = releaseList;
    this._pages = new PageCollectionWrapper(app.pages, releaseList, openedByAgent, callContext);
    for (const { key } of appServiceDescriptors) {
        if (key === "fs") continue;
        Object.defineProperty(this, key, { get: () => app[key] });
    }
    Object.defineProperty(this, "fs", { get: () => this.getFsFacade() });
}

// after
constructor(releaseList, private readonly contextPage: PageWrapper | undefined, callContext: IScriptCallContext) {
    this.releaseList = releaseList;
    this._pages = new PageCollectionWrapper(app.pages, releaseList, callContext);
    const agentCaller = isAgentCaller(callContext.origin);
    for (const { key } of appServiceDescriptors) {
        if (key === "fs" || key === "window") continue;
        Object.defineProperty(this, key, { get: () => app[key] });
    }
    Object.defineProperty(this, "fs", { get: () => this.getFsFacade() });
    // An agent caller gets the window view whose `screen` refuses while a visible page is private (step 9).
    Object.defineProperty(this, "window", { get: () => agentCaller ? agentWindowView(app.window) : app.window });
}
```

- [ ] Update the exported `AppWrapper` constructor type (the `new (...)` signature appears twice at the bottom of the file) to
  `new (releaseList: Array<() => void>, contextPage: PageWrapper | undefined, callContext: IScriptCallContext): AppWrapper`.
- [ ] Update the doc comment above the constructor (remove the `@param openedByAgent` line).
- [ ] `AppWrapper.call` keeps its local `callContext = { timeoutMs, maxLength }` (no origin needed, see Design 1).

### 6. `src/renderer/scripting/api-wrapper/PageWrapper.ts` — origin-aware `runScript`

```ts
// before
const { scriptRunner } = await import("../ScriptRunner");
return scriptRunner.runWithResult(current.content, attached, language);
// after
const { scriptRunner } = await import("../ScriptRunner");
// An agent caller runs the page script as an agent (same private-page limits as script.execute); the user's call stays a user run.
return scriptRunner.runWithResult(current.content, attached, language, scriptRunOrigin(this.callContext?.origin));
```

- [ ] Import `scriptRunOrigin` from `../script-origin`.
- [ ] `PAGE_MEMBERS` row `runScript`: add `help: "Run by an agent, the script is agent-origin: the same private-page limits as script.execute."`
- [ ] `aiRestricted`, `aiSummary`, `grouped`, `wrap` unchanged. `PageWrapper.title`, `id`, `content` stay readable (see Concerns).

### 7. `src/renderer/scripting/ScriptRunner.ts` and `run-page-script.ts`

```ts
// before
runWithResult = async (script: string, page: EditorModel, language?: string): Promise<string> => {
    ...
    const { result, outputFlags } = await this.executeWithContextAndFlags(script, "user", page, undefined, language);
// after
runWithResult = async (script: string, page: EditorModel, language?: string, origin: ScriptOrigin = "user"): Promise<string> => {
    ...
    const { result, outputFlags } = await this.executeWithContextAndFlags(script, origin, page, undefined, language);
```

- [ ] Widen the `origin: "user" | "agent"` parameter of `executeWithContext` / `executeWithContextAndFlags` to `ScriptOrigin`
  (type import from `./script-origin`). `runWithCapture` still passes `"agent"`.
- [ ] Output handling in `runWithResult` (grouped page, error dialog) is unchanged for every origin.
- [ ] `run-page-script.ts`: add `origin?: ScriptOrigin` to `RunPageScriptOptions` and pass it as the fourth argument:
  `await scriptRunner.runWithResult(script, editor, language, options.origin);` (`undefined` keeps the `"user"` default).
  `TextPageKeymap` and `TextChromeView` pass nothing and stay user runs.

### 8. `src/renderer/scripting/api-wrapper/TextEditorFacade.ts` and `register-editor-facades.ts`

```ts
// before (TextEditorFacade)
constructor(private readonly editor: MonacoEditor, readonly id: string, readonly name: string) { ... }
runScript(all?: boolean): Promise<void> {
    this.requireTextHost();
    return runPageScript(this.editor, { all, source: "page" });
}
runRelatedScript(all?: boolean): Promise<void> {
    const host = this.requireTextHost();
    return runPageScript(this.editor, { all, source: "panel", getPanelSelection: () => host.script.getSelectedText() });
}
// after
constructor(private readonly editor: MonacoEditor, readonly id: string, readonly name: string, private readonly callContext?: IAiCallContext) { ... }
runScript(all?: boolean): Promise<void> {
    this.requireTextHost();
    return runPageScript(this.editor, { all, source: "page", origin: scriptRunOrigin(this.callContext?.origin) });
}
runRelatedScript(all?: boolean): Promise<void> {
    const host = this.requireTextHost();
    return runPageScript(this.editor, { all, source: "panel", origin: scriptRunOrigin(this.callContext?.origin), getPanelSelection: () => host.script.getSelectedText() });
}
```

```ts
// before (register-editor-facades.ts)
registerEditorFacade<MonacoEditor>("monaco", (editor, id, name) => new TextEditorFacade(editor, id, name));
// after
registerEditorFacade<MonacoEditor>("monaco", (editor, id, name, context) => new TextEditorFacade(editor, id, name, context));
```

- [ ] Apply the three edits. Type-only import of `IAiCallContext` (from `../ai-vision/root`, as `BrowserEditorFacade` does).
- [ ] Check any subclass or direct `new TextEditorFacade(` site (search by symbol); the new parameter is optional.
- [ ] `TEXT_EDITOR_MEMBERS` rows `runScript` and `runRelatedScript`: no text change needed (the `PAGE_MEMBERS` help covers the rule).

### 9. Window screen: one rule, an agent screen, an agent window view

**9a. `src/renderer/api/window-screen.ts`** — owner of the window-screen privacy rule (moved verbatim from
`ai-vision/namespaces/window-screen.ts`) and the agent hook.

```ts
// add imports
import { codedError } from "../../shared/coded-error";
import { EditorId } from "../../shared/editor-ids";
import { isPrivateBrowserSession, type IBrowserAccessFlags } from "../../shared/browser-agent-access";
import { pages } from "./pages";

/**
 * Persephone's own window is stricter than a browser page: its snapshot and screenshots include the active private page,
 * so the `openedByAgent` exception of agentMayAccessBrowserPage does not apply. Any visible Incognito/Tor page refuses.
 * One rule: the AiVision descriptor (`restricted`) and the agent screen's access hook both call it.
 */
export function windowScreenRefusal(): string | undefined {
    const visiblePages = pages.state.get().pages.filter((page) => pages.query.isPageVisible(page.id));
    for (const page of visiblePages) {
        const editor = page.mainEditor;
        if (!editor || editor.editorId !== EditorId.browserView) continue;
        const state = editor.state.get() as IBrowserAccessFlags & { isTor?: boolean; isIncognito?: boolean };
        if (isPrivateBrowserSession(state)) {
            const mode = state.isTor ? "Tor" : "incognito";
            return `Persephone's own window cannot be automated while a visible page is in ${mode} mode. `
                + "Whole-window snapshots and actions would expose that private page. Hide the private "
                + "page, including any open popover, then retry.";
        }
    }
    return undefined;
}

/** Throws the coded `private-page` refusal (same text as the call tree). */
export function requireWindowScreenAccess(): void {
    const refusal = windowScreenRefusal();
    if (refusal) throw codedError("private-page", refusal);
}
```

```ts
// before
export class WindowScreen implements IWindowScreen {
    private readonly automation = new AutomationSurface({ target: appTarget, host: "app" });
    readonly recording = {
        start: (options) => windowRecording.start(options.region, options),
        pause: ..., resume: ..., stop: ..., cancel: ..., get state() { return windowRecording.state; },
    };

// after
export interface IWindowScreenOptions {
    /** Agent callers: refuse every operation, and recording.start, while a visible page is private (windowScreenRefusal). */
    guardPrivatePages?: boolean;
}

export class WindowScreen implements IWindowScreen {
    private readonly automation: AutomationSurface;
    readonly recording;

    constructor(options: IWindowScreenOptions = {}) {
        const access = options.guardPrivatePages ? requireWindowScreenAccess : undefined;
        this.automation = new AutomationSurface({ target: appTarget, host: "app", ...(access ? { access } : {}) });
        this.recording = {
            start: async (startOptions: { region: RecordingRegion; openPlayer?: boolean; hideStatusChrome?: boolean }) => {
                access?.();
                return windowRecording.start(startOptions.region, startOptions);
            },
            pause: () => windowRecording.pause(),
            resume: () => windowRecording.resume(),
            stop: () => windowRecording.stop("agent"),
            cancel: () => windowRecording.cancel(),
            get state() { return windowRecording.state; },
        };
    }
```

- [ ] Apply. Keep the `readonly recording` type compatible with `IWindowScreen["recording"]` (declare the field type as
  `IWindowScreen["recording"]` if inference does not match; `start` must return `Promise<...>` as `windowRecording.start` does).
- [ ] Every other method of the class stays as it is: all reach `this.automation.*` or `this.automation.runHostOperation`,
  which both go through `run()`, so the hook covers them. `window.ts` keeps `new WindowScreen()` (no guard for the user's own
  UI and the `call` tree's descriptor path).
- [ ] Only `recording.start` is gated; `pause`/`resume`/`stop`/`cancel`/`state` stay callable so an agent can always end a
  recording it started (see Concerns).

**9b. `src/renderer/scripting/ai-vision/namespaces/window-screen.ts`**

```ts
// before
function restrictedWindowScreen(): string | undefined { ...loop over pages... }
...
restricted: restrictedWindowScreen,
// after
import { windowScreenRefusal } from "../../../api/window-screen";
...
restricted: windowScreenRefusal,
```

- [ ] Delete `restrictedWindowScreen` and now unused imports (`pages`, `EditorId`, `IBrowserAccessFlags`). Keep the descriptor
  help text and member rows unchanged (`WINDOW_SCREEN_HELP` already says "Refused while a visible page is in Incognito or Tor
  mode."). `scripts/describe-tables-check.mjs` reads `describeWindowScreen` (`{ fn: "describeWindowScreen" }`); the member
  list does not change.
- [ ] Update the comment above `recordingMembers` (it explains the stricter boundary): point it at `windowScreenRefusal`.

**9c. `src/renderer/scripting/api-wrapper/AgentWindowView.ts` (new)** — the window an agent caller sees.

```ts
import { registerAiVisionFor } from "ai-vision";
import { WindowScreen } from "../../api/window-screen";
import type { Window } from "../../api/window";
import { describeWindow } from "../ai-vision/namespaces/window";
import { describeWindowRecording, describeWindowScreen } from "../ai-vision/namespaces/window-screen";

let view: Window | undefined;

/**
 * `app.window` for an agent caller: the real window, except `screen` refuses while a visible page is private.
 * Registered for AiVision with the same describe functions as the singletons (ai-vision/namespaces/index.ts), so the
 * `call` tree's `window.*` paths read exactly as before. One shared instance: the guard keeps no per-script state.
 */
export function agentWindowView(realWindow: Window): Window {
    if (!view) {
        const screen = new WindowScreen({ guardPrivatePages: true });
        view = new Proxy(realWindow, {
            get: (target, prop, receiver) => prop === "screen" ? screen : Reflect.get(target, prop, receiver),
        });
        registerAiVisionFor(view, describeWindow);
        registerAiVisionFor(screen, describeWindowScreen);
        registerAiVisionFor(screen.recording, describeWindowRecording);
    }
    return view;
}
```

- [ ] Create the file. A Proxy with only a `get` trap is used (not `Object.create`) for write safety: reads stay live, and a write
  made through the view (`this._windowIndex = ...` in a method, a future setter) goes through the default `set` trap to the real window
  instead of landing as an own property on a copy and silently diverging. `Window` has no `#private` fields, so methods and getters
  run fine with `this` = the proxy. `registerAiVisionFor` / `getAiVision` key a WeakMap by object identity, so a Proxy key works;
  `describeWindow(instance)` only reads members (`windowIndex`, `isMaximized`, `menuBarOpen`, `zoomLevel`). Check that
  `app.window`'s static type is the `Window` class (`app-service-registry.ts` loads `appWindow`); import the type from
  `../../api/window`.
- [ ] `ai-vision/namespaces/index.ts` stays as it is (it registers the singleton window, screen and recording); the view registers
  only its own three instances.

### 10. `AutomationSurface` access hook — `src/renderer/scripting/api-wrapper/AutomationSurface.ts`

```ts
// before
interface AutomationSurfaceOptions {
    target: IAutomationTarget & ISyntheticInputHost & Partial<ITabInfoTarget>;
    host: SurfaceHost;
    tipUrl?: (tabId?: string) => string | undefined;
    recordTip?: (url: string | undefined, operation: string) => void;
}
...
): Promise<T> {
    const tabs = options.readinessTabs ?? [tabId];
// after
interface AutomationSurfaceOptions {
    target: ...;
    host: SurfaceHost;
    /** Agent access hook. Called first by run() (so for every operation, runHostOperation included); throws to refuse.
     *  The browser host passes the private-page gate for an agent caller, the agent window.screen the window-screen rule;
     *  a board or the user's own window passes none. Stays on the surface when it moves to automation/ (US-2365). */
    access?: () => void;
    tipUrl?: ...;
    recordTip?: ...;
}
...
): Promise<T> {
    this.options.access?.();
    const tabs = options.readinessTabs ?? [tabId];
```

- [ ] Apply. `run()` is `async`, so a throw becomes a rejected promise, like every other refusal of these members.
- [ ] No other change in the file: no per-method edits (the hook is the single entry).

### 11. Browser gate, tier table, facade and lint rule

**11a. `src/renderer/editors/browser/BrowserAgentGate.ts`**

```ts
// before
require(tier: BrowserMemberTier): void {
    if (tier === "page") this.requireAccess();
    else if (tier === "test") this.requireTestPower();
}
// after
/** An agent caller is held to page access even on a tier "open" member; the user's own scripts are not. */
requireAgentCallerAccess(agentCaller: boolean): void {
    if (agentCaller) this.requireAccess();
}

require(tier: BrowserMemberTier, agentCaller = false): void {
    if (tier === "open") this.requireAgentCallerAccess(agentCaller);
    else if (tier === "page") this.requireAccess();
    else this.requireTestPower();
}
```

- [ ] Apply. Update the file/class doc comment: "`open` means open to the user's own scripts; an agent caller needs page access."
- [ ] `src/renderer/editors/browser/agent-access.ts` header comment: add "and agent-origin scripts" to the list in its first
  sentence; no code change.

**11b. `scripting/api-wrapper/browser/browser-member-tier.ts`**

```ts
// before
require(gate: BrowserAgentGate, member: Name): void;
...
return { tierOf, require: (gate, member) => gate.require(tierOf(member)) };
// after
/** Asks the gate for the member's declared tier ("open" only constrains an agent caller). */
require(gate: BrowserAgentGate, member: Name, agentCaller?: boolean): void;
...
return { tierOf, require: (gate, member, agentCaller) => gate.require(tierOf(member), agentCaller) };
```

(The sub-facades' `TIERS.require(this.model.agentGate, member)` calls keep compiling: the parameter is optional and their
rows are `page`/`test`.)

**11c. `scripting/api-wrapper/BrowserEditorFacade.ts`**

```ts
import { isAgentCaller } from "../script-origin";

// constructor: add the hook
this.automation = new AutomationSurface({
    target: model.target,
    host: "browser",
    access: () => this.model.agentGate.requireAgentCallerAccess(this.agentCaller),
    tipUrl: ...,
    recordTip: ...,
});

// helpers
/** True when an agent (script.execute, the call tree, a board's persephone.call) is calling this facade. */
private get agentCaller(): boolean { return isAgentCaller(this.callContext?.origin); }

private requireTier(member: BrowserFacadeMemberName): void {
    BROWSER_FACADE_TIERS.require(this.model.agentGate, member, this.agentCaller);
}
```

Members and how each is gated (every row of tier `"open"`):

| Member(s) | Gate |
|---|---|
| `evaluate`, `snapshot`, `count`, `isVisible`, `isEnabled`, `isChecked`, `innerText`, `allInnerTexts`, `boundingBox`, `query`, `waitForFunction`, `click`, `hover`, `type`, `select`, `screenshot`, `focus`, `clickAt`, `dragTo`, `mouseDown`, `mouseMove`, `mouseUp`, `wheel`, `drag`, `fillForm`, `setInputFiles`, `networkRequests`, `check`, `uncheck`, `clear`, `pressKey`, `keyDown`, `keyUp`, `consoleMessages`, `pageErrors`, `waitFor`, `waitForResponse`, and the rows `dialogs`, `handleDialog` | `this.automation.<op>(...)` -> `run()` -> the `access` hook. No edit. |
| `navigate`, `back`, `forward`, `navigateAndWait`, `reload`, `getText`, `getValue`, `getAttribute`, `getHtml`, `exists`, `waitForSelector`, `waitForNavigation`, `waitForURL`, `wait`, `setViewport`, `clearViewport` | `this.automation.runHostOperation(...)` -> `run()` -> the hook. No edit (`back`/`forward`/`navigateAndWait`/`reload` validate their options before `run()`; a malformed argument can be reported before the refusal, which discloses nothing). |
| `url`, `title`, `getCertificate`, `tabs`, `activeTab`, `addTab`, `closeTab`, `switchTab`, `storage`, `clock`, `clipboard` | Direct: add `this.requireTier("<name>");` as the **first statement** of the getter/method. |
| `releaseFromTestRun` | Stays ungated; add a comment (see 5). |
| `id`, `name` | Constructor fields, stay readable. |

```ts
// before
get url(): string | undefined { return this.model.currentUrl; }
// after
get url(): string | undefined {
    this.requireTier("url");
    return this.model.currentUrl;
}
// before
get tabs(): IBrowserTab[] {
    const target = this.model.target;
// after
get tabs(): IBrowserTab[] {
    this.requireTier("tabs");
    const target = this.model.target;
// before
get storage(): IBrowserStorage { return this.storageFacade; }
// after
get storage(): IBrowserStorage { this.requireTier("storage"); return this.storageFacade; }
```

(Same one-line pattern for `title`, `getCertificate`, `activeTab`, `addTab`, `closeTab`, `switchTab`, `clock`, `clipboard`.)

- [ ] `aiVision` -> `summarize` reads `this.tabs`, `this.url`, `this.title`, `this.activeTab`. It runs only after the page's
  `restricted()` check on the call tree, so it cannot reach a refused page; for an accessible page the gate passes. Verify
  during the live check that `pages` listing and `pages[i]` of an accessible page still summarize.
- [ ] The facade's `provide` closure reads `this.storageFacade`, `this.clockFacade` (private fields), `this.popups` (already
  tier `page`), so the call tree is not affected by the new getter gates.
- [ ] `releaseFromTestRun` comment: `// Not gated on purpose: the runner calls it as cleanup and it must always work. It only undoes what a run added, and a user-opened private page can never be adopted, so there is nothing to undo on one.`

**11d. `scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`** — comments and help

```ts
// before
// tier "open" = no member-level check; the call tree is gated by Page.restricted() (PageWrapper.aiRestricted).
// Shared automation rows (BROWSER_AUTOMATION_MEMBERS) carry no tier: on a private user-opened page they are refused only
// through Page.restricted() on the call tree. Playwright aliases inherit the tier of the method they delegate to.
// after
// tier "open" = open to the user's own scripts; an agent caller (script.execute, a board's persephone.call) is held to page
// access (BrowserAgentGate.require). Members that run through AutomationSurface are gated by its `access` hook, the rest call
// requireTier. The call tree is additionally gated by Page.restricted() (PageWrapper.aiRestricted).
// Shared automation rows (BROWSER_AUTOMATION_MEMBERS) carry no tier: the same hook gates them. Playwright aliases inherit the
// tier of the method they delegate to.
```

- [ ] Apply the comment change.
- [ ] `BROWSER_EDITOR_HELP`: change the sentence `Private (Incognito/Tor) pages the user opened are refused; pages the agent opened are allowed.`
  to `Private (Incognito/Tor) pages the user opened are refused, in scripts too; pages the agent opened are allowed.`

**11e. `scripts/describe-tables-check.mjs` — keep `npm run lint` green (`checkBrowserTiers`)**

Today the rule is "the member calls `requireTier("<name>")` if and only if the tier is not `open`". Direct `open` members now call
`requireTier`, so the check fails until it is changed. New rule: every browser row's member either calls `requireTier("<name>")`,
or (tier `open` only) delegates through `this.automation.` (the hook gates it), or is named in a small exemption table with a
reason; a `page`/`test` row must still call `requireTier("<name>")`.

```js
// before (inside checkBrowserTiers)
if (tier === "open") {
    if (text.includes("requireTier(")) diagnostics.push(`...tier "open" but the member calls requireTier`);
} else if (!text.includes(`requireTier("${row.name}")`)) {
    diagnostics.push(`...tier "${tier}" but no requireTier("${row.name}") call`);
}
// after
const gated = text.includes(`requireTier("${row.name}")`);
if (tier === "open") {
    const viaSurface = text.includes("this.automation.");   // AutomationSurface.run() calls the access hook
    if (!gated && !viaSurface && !allowed(`${className}.${row.name}`)) {
        diagnostics.push(`${file}: ${className}.${row.name}: tier "open" member must call requireTier("${row.name}") or go through this.automation (agent callers need page access)`);
    }
} else if (!gated) {
    diagnostics.push(`${file}: ${className}.${row.name}: tier "${tier}" but no requireTier("${row.name}") call`);
}
```

- [ ] The one exemption reuses the existing `MEMBER_ALLOWLIST` and `allowed(key)` helper (a stale entry already fails the check): add
  `"BrowserEditorFacade.releaseFromTestRun": "tier open, ungated on purpose: runner cleanup must always work; nothing to undo on a user-opened private page"`.
  Do not add a second exemption mechanism.
- [ ] Update the doc comment above `checkBrowserTiers`.
- [ ] `doc/standards/ai-vision-descriptors.md` ("Browser tiers" bullet, ~line 151): replace "if and only if the tier is not `open`"
  with the new rule.

### 12. Bridge version (`src/shared/board-bridge-version.ts`)

Boards reach these paths through `persephone.call()` (`script.execute`, `pages[i].runScript`): a board script that used to read a
user-opened private page now gets the refusal. Behaviour change, so bump.

```ts
// add above the constant
// 1.76.0 makes persephone.call() script.execute and page-script runs agent-origin everywhere: a user-opened Incognito or Tor browser page, and window.screen while one is visible, now refuse them as they already refused the call tree; window.persephone is unchanged.
export const BOARD_BRIDGE_VERSION = "1.76.0";   // was 1.75.0
```

- [ ] Constant and history line (format above, one line, ends with `window.persephone is unchanged.`).
- [ ] `assets/guides/agents/boards/bridge-versions.md`: new first paragraph `Bridge 1.76.0 ...` in the style of the `1.75.0`
  paragraph (state the behaviour; no `minBridgeVersion` needed). File is 14,883 chars; page limit 20,000.
- [ ] `doc/architecture/key-files.md` row for `board-bridge-version.ts` (~line 993): prepend a `1.76.0` clause.

### 13. Documentation

- [ ] `doc/architecture/browser-editor.md`, "Target resolution and privacy" (~line 1764-1771). Replace the last sentence
  "This browser-automation boundary does not constrain trusted `script.execute`." with: "Agent-origin scripts (`script.execute`,
  a board's `persephone.call`, an agent-run `runScript()`) meet the same boundary: `ScriptContext` records the origin in
  `IAiCallContext`, `isAgentCaller` (`scripting/script-origin.ts`) names an agent caller, `BrowserAgentGate.require` enforces
  tier `open` as `page` for one, and `AutomationSurface.access` gates the shared automation members. `app.window.screen` for an
  agent caller is a guarded `WindowScreen` (`api/window-screen.ts`, rule `windowScreenRefusal`). A script still has full
  Node.js and the user's privileges; the gate covers the script API surface only."
- [ ] Same file, "Browser test powers" (~line 1480-1483): `"open"` is now "open to the user's own scripts; an agent caller is held
  to page access". Also the file-table row for `BrowserAgentGate.ts` (~line 518) if it enumerates its methods.
- [ ] `doc/architecture/scripting.md`: (a) ~line 703, the tier sentence (same wording as above); (b) ~line 1366 (ScriptContext
  constructor step 3) and ~line 1620 (Execution Model): origin is carried in `IAiCallContext`; `isAgentCaller` is `"agent"` or
  `"board"`; `runScript()` and `TextEditorFacade.runScript()` keep an agent caller's origin; AppWrapper/PageCollectionWrapper
  derive `openedByAgent` from `"agent"` only.
- [ ] `doc/architecture/key-files.md`: add `scripting/script-origin.ts` and `scripting/api-wrapper/AgentWindowView.ts`; extend the
  `AutomationSurface` row (~288) with "access hook"; extend the app-window screen row (~307) with `windowScreenRefusal` and the
  guarded agent screen.
- [ ] Guides (each must keep `npm run guides:check` passing: page limit 20,000 chars; measured before: `browser.md` 16,500,
  `pages.md` 17,688): `assets/guides/agents/browser.md` ~line 192-193 (`window.screen` ... "It refuses to automate while that page
  is a user-owned incognito or Tor page.") add "also from `script.execute`"; `assets/guides/agents/pages.md` Privacy section
  (~line 183-185): add one sentence "Scripts run through `script.execute`, `runScript()` or a board's `persephone.call` are bound by
  the same refusal; the user's own F5 scripts are not."
- [ ] Agent-facing strings changed: `SCRIPT_HELP` (step 2), `BROWSER_EDITOR_HELP` (11d), `PAGE_MEMBERS` `runScript` help (step 6).
- [ ] `src/renderer/api/types/page.d.ts` (`runScript`, ~line 94) and `text-editor.d.ts` (`runScript`): if their comment says the run is
  a user run, add "(an agent caller's run is agent-origin)"; otherwise leave.
- [ ] No English i18n catalog message is added or changed (all refusal texts already exist as literals), so no translation work.

### 14. Verification (live, via MCP; no unit tests by project rule)

- [ ] `npm run typecheck` and `npm run lint` (lint includes `scripts/describe-tables-check.mjs`) pass.
- [ ] Open an Incognito page **by hand** (browser menu "New incognito page"; do not open it from a script, because an agent run
  would mark it agent-opened). Navigate it to any page with a password input and type a value.
- [ ] MCP `script.execute`, with that page's id: `const e = app.pages.findPage(id).editor;` then each of `e.url`, `e.title`,
  `e.tabs`, `await e.getText("h1")`, `await e.getValue("#pw")`, `await e.evaluate("1")`, `await e.snapshot()`,
  `await e.screenshot()`, `await e.navigate("about:blank")`, `await e.wait(1)`, `await e.networkRequests()`,
  `await e.dialogs()`, `e.storage`, `e.getCertificate()` each throws with code `private-page` and the existing refusal text;
  `e.id` and `e.name` read. `app.pages.all.map(p => p.editor.id)` still works. Playwright aliases (`e.textContent("h1")`) refuse.
- [ ] `app.window.screen.snapshot()`, `.screenshot()`, `.click(...)`, and `app.window.screen.recording.start({ region: "window" })`
  refuse with the window-screen text while the private page is visible; after switching to a normal page they work.
- [ ] Open an Incognito page **from the agent** (`pages.showBrowserPage({ incognito: true, url })`): the same script reads it.
- [ ] User F5: a page script run with F5 (or the Run button) that reads the user's private page (`app.pages.all[i].editor.getText("h1")`)
  still works; `pages[i].runScript()` called from a user script still works.
- [ ] MCP `call` path `pages[i].runScript()` on a page whose script reads the private page: the script run is refused (error text in
  the result). Same through `pages[i].editor.runScript()` on a text page.
- [ ] `call` tree unchanged: root hint, `pages` listing with the private page active (shows `[restricted: ...]`), `pages[i]` of the private
  page refused, `window.screen` refused with the same text, `window.screen.recording` refused, `helpSearch("screen")` does not throw, and
  `pages[i].editor.url` of an accessible page answers.
- [ ] A board with `appScripting`: `persephone.call({ path: "script.execute", ... })` against the private page refuses.

## Concerns / Open questions

All questions are resolved; the items below are recorded limits.

1. **Out of scope: the script still has full Node.js** (`require("fs")`, `child_process`, network) and the user's privileges. The gate
   covers the script API surface only (EPIC-242 policy). `script.execute` already carries the caution "runs arbitrary code with the
   user's privileges". No sandboxing is proposed. The settings-gated `main.script` is outside this task.
2. **Page-tier asymmetry for user scripts (pre-existing).** Rows of tier `page` or `test` (`storage.set`, `popups`, `siteActions`,
   `route`, ...) refuse on a user's private page for every caller, user scripts included. This task does not change that; only tier
   `open` gets origin awareness, as the epic owner specified.
3. **Tab title and page id stay readable.** `PageWrapper.title`, `id`, `content` (empty for a browser page), `pinned` and the
   `pages` listing summary are not gated, matching the `call` tree's listing; a private page's tab title is the constant `"Browser"`
   (browser-editor.md, "Incognito Indicator"). `PageWrapper.aiSummary` already omits `url` for a refused page.
4. **Recording started earlier.** `recording.start` is refused while a private page is visible, but `stop()` is not, so a recording an
   agent started before the user opened a private page still records it and `stop()` returns the file. The `call` tree refuses `stop`
   while the private page is visible but returns the same file afterwards, so the gap is not new; closing it needs a recording-level
   rule (stop on private page appearance) and is recorded here, not fixed.
5. **`app.call("script.execute", ...)` inside a user script runs agent-origin** (it already did: `ScriptNode` always uses
   `runWithCapture` with `"agent"`). Stricter than the caller, never looser.
6. **Output of an agent-run `runScript()`** still goes to the grouped page (unchanged `runWithResult` output handling) and pages the
   run opens are agent-opened (origin `"agent"`) or not (origin `"board"`), which is correct for the caller.
7. **`BrowserPageRemote`** (`editor.app`, the page-authored model, reachable on the `call` tree) uses `agentGate.mayAccess()` without a
   caller flag and refuses a private non-agent page for everyone; unchanged, and not reachable as a script property.
8. **Other namespaces** an agent script can reach (`app.shell`, `app.ui`) are the same objects the `call` tree exposes; this task does
   not widen or narrow them. A screenshot through any other namespace would be a separate finding.
9. **Test runner.** The web-app test runner (`src/test-host`) already refuses user-opened private pages with the same shared predicate and
   drives public pages through `script.execute`; those calls are agent-origin on pages that pass the gate, so nothing changes for it.
   `releaseFromTestRun` stays callable for exactly that reason.

## Acceptance criteria

- [ ] Agent-origin `script.execute` on a user-opened Incognito page: every `BrowserEditorFacade` member except `id`, `name` and
  `releaseFromTestRun` throws the coded `private-page` error with the existing refusal text; the shared automation members
  (`click`, `evaluate`, `snapshot`, `screenshot`, `networkRequests`, locator reads, `consoleMessages`, ...) and the Playwright aliases
  refuse too; `app.window.screen` automation, `screenshot()` and `recording.start` refuse while a private page is visible.
- [ ] The same script on an agent-opened Incognito page works.
- [ ] A user F5 script and a user-run `pages[i].runScript()` still read the user's own private page; an agent-called `runScript()`
  (`PageWrapper` or `TextEditorFacade`) runs as an agent and does not.
- [ ] A board's `persephone.call("script.execute")` is an agent caller (refused on a user private page) and its opened pages are not
  agent-opened (EPIC-240 / D1 intact).
- [ ] `call` tree behaviour is unchanged: hints, the `pages` listing with a private page active, the `window.screen` refusal text and
  `window.*` descriptors.
- [ ] `AppWrapper` and `PageCollectionWrapper` take no `openedByAgent` flag; `isAgentCaller` is the single predicate and no call site
  re-spells `origin === "agent" || origin === "board"`.
- [ ] `npm run typecheck` and `npm run lint` pass; `BOARD_BRIDGE_VERSION` is 1.76.0 with a history line and `bridge-versions.md`
  paragraph; `npm run guides:check` passes.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/scripting/script-origin.ts` | New: `ScriptOrigin`, `isAgentCaller`, `originOpensAgentPages`, `scriptRunOrigin` |
| `src/renderer/scripting/ai-vision/root.ts` | `IAiCallContext.origin`, `IScriptCallContext`, `SCRIPT_HELP` line |
| `src/renderer/scripting/ScriptContext.ts` | Always build a call context with the origin; new `AppWrapper` signature |
| `src/renderer/scripting/api-wrapper/AppWrapper.ts` | Drop `openedByAgent` param; agent `window` view; constructor types |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | Derive `openedByAgent`; `withCallContext` keeps the origin |
| `src/renderer/scripting/api-wrapper/PageWrapper.ts` | `runScript` runs with the caller's origin; `runScript` help |
| `src/renderer/scripting/ScriptRunner.ts` | `runWithResult` takes an origin; widen origin types |
| `src/renderer/scripting/run-page-script.ts` | `origin` option passed to `runWithResult` |
| `src/renderer/scripting/api-wrapper/TextEditorFacade.ts` | Take `callContext`; `runScript`/`runRelatedScript` pass the origin |
| `src/renderer/scripting/api-wrapper/register-editor-facades.ts` | Pass the context to `TextEditorFacade` |
| `src/renderer/scripting/api-wrapper/AutomationSurface.ts` | `access` option called first in `run()` |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `agentCaller`, hook, `requireTier` in direct `open` members, `releaseFromTestRun` comment |
| `src/renderer/scripting/api-wrapper/browser/browser-member-tier.ts` | `require(gate, member, agentCaller?)` |
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` | Tier comment, `BROWSER_EDITOR_HELP` sentence |
| `src/renderer/scripting/api-wrapper/AgentWindowView.ts` | New: guarded window view for agent callers |
| `src/renderer/editors/browser/BrowserAgentGate.ts` | `requireAgentCallerAccess`, `require(tier, agentCaller)` |
| `src/renderer/editors/browser/agent-access.ts` | Header comment only |
| `src/renderer/api/window-screen.ts` | `windowScreenRefusal`, `requireWindowScreenAccess`, `guardPrivatePages` option, gated `recording.start` |
| `src/renderer/scripting/ai-vision/namespaces/window-screen.ts` | Use `windowScreenRefusal`; delete the private copy |
| `scripts/describe-tables-check.mjs` | New tier rule with one named exemption |
| `src/shared/board-bridge-version.ts` | 1.76.0 and history line |
| `assets/guides/agents/boards/bridge-versions.md` | `1.76.0` paragraph |
| `assets/guides/agents/browser.md`, `assets/guides/agents/pages.md` | One sentence each (privacy now covers scripts) |
| `doc/architecture/browser-editor.md`, `doc/architecture/scripting.md`, `doc/architecture/key-files.md`, `doc/standards/ai-vision-descriptors.md` | Doc updates listed in step 13 |
| `src/renderer/api/types/page.d.ts`, `src/renderer/api/types/text-editor.d.ts` | Only if the `runScript` comment claims a user run |

## Files that need NO change

- `src/renderer/scripting/ai-vision/call.ts` (it already builds an `"agent"` context; its per-call context needs no origin) and
  `src/renderer/api/boards/board-host-rpc.ts` (`origin: "board"` already set).
- `src/renderer/scripting/AutoloadRunner.ts`, `src/renderer/scripting/api-wrapper/BoardEditorFacade.ts` (a board host has no private
  mode; it uses `AutomationSurface` without a hook), `src/renderer/scripting/ai-vision/browser-playwright-aliases.ts`,
  `ai-vision/browser-automation-members.ts`.
- `src/renderer/editors/browser/BrowserPageRemote.ts`, `BrowserTestPowerAdoption.ts`, `BrowserEditor.ts` (gate is already
  `model.agentGate`), the sub-facades `browser/BrowserStorageFacade.ts`, `BrowserClockFacade.ts`, `BrowserClipboardFacade.ts`.
- `src/shared/browser-agent-access.ts` (the rule is reused as is), `src/test-host/*`.
- `src/renderer/api/window.ts` (keeps the singleton `new WindowScreen()`), `src/renderer/scripting/ai-vision/namespaces/index.ts`
  (still registers the singleton window, screen and recording), `src/renderer/scripting/ai-vision/namespaces/window.ts`,
  `src/renderer/api/types/window.d.ts`.
- `TextPageKeymap.ts`, `TextChromeView.ts` (user runs; no origin option passed), `src/renderer/api/app-service-registry.ts`.
- i18n catalogs and language packs (no catalog message changes).
