# US-2627: Scripts get the members of the `call` tree

**Epic:** [EPIC-284](../../epics/EPIC-284.md). **Status:** Done. Findings: SCR2-1, SCR2-B2, SCR-7 (only as far as needed).

## Goal

A script has every member that the `call` tree offers, unless the difference is decided and written in the lint script. `implements` and the lint check find the next drift.

## Background

### Cause

The `call` tree reads a member as `descriptor.provide(name) ?? target[name]`. A script reads `target[name]` only. A member that only `provide` serves is `undefined` in a script.
All paths below are under `src/renderer/scripting/` when they have no other prefix.

### Every member that only `provide` serves today

| Where | Members | Decision |
|---|---|---|
| `EditorFacadeBase.describeEditor`, 23 facades that declare `elements` | `elements`, `highlight` | real |
| `PageTabNode`, `CompareModeNode`, `PageEditorSwitchesNode` (`ai-vision/page-*.ts`) | `elements`, `highlight` | real |
| `PagePanelNode` (`ai-vision/page-panels.ts`) | `elements`, `highlight` | real |
| `PagePanelsNode` | `elements`, `highlight`, `explorer`, `search`, `boards`, `git`, `archive`, `fileHistory` | real |
| `PagePanelsNode.index` (not `provide`, same effect) | `panels["clipboard"]`, `["link-category"]`, `["link-tags"]`, `["link-hostnames"]`, `["mneme-tree"]` | real (step 5) |
| `PagePanelsNode.index` | `panels["board-secondary:<id>"]` | agent only: dynamic id; scripts have `items` |
| `BrowserEditorFacade`, `BoardEditorFacade` | `app` | agent only: a remote model of another frame, not a JavaScript object with types |
| `provideBrowserPlaywrightAlias` | `dblclick`, `fill`, `press`, `goto`, `selectOption`, `setChecked`, `textContent`, `inputValue`, `waitForTimeout`, `goBack`, `goForward` | agent only: hidden aliases for Playwright names; scripts use the documented names |
| `BrowserEditorFacade` `provide` | `popups`, `storage`, `clock`, `testExtensions`, `siteExtensionTrustPrompt` | already real getters; delete the duplicate `provide` lines |
| `namespaces/settings.ts` | `elements`, `highlight`, `sections`, `browserProfiles`, `defaultBrowserProfile`; `set` is a guarded override | unchanged, agent only |
| `namespaces/boards.ts` | `assetsBaseUrl`, `manifestUrl` | unchanged, agent only (allow-listed already) |
| `namespaces/ui.ts`, `namespaces/menu-bar.ts` | `ui.elements`, `ui.highlight`, `ui.guide`, `menuBar.elements`, `menuBar.highlight` | unchanged: not typed for scripts; scripts have `app.ui.highlightElement` |

`namespaces/window-screen.ts` (`recording`) and `ui.alerts` are real members of the object. `namespaces/capabilities.ts` is dynamic and has its own script API. `dialogs`, `menus`, `events`,
`clipboard`, `script`, `helpSearch` exist only on `AiRoot` (agent surface); not part of this task.

`rest` can never resolve: no panel with id `rest` is registered (`editors/register-editors.ts`), and `ALIAS_TO_PANEL_ID` has no `rest`. It is left over from the built-in REST client
(removed in EPIC-121). Remove it from `PANEL_NODE_MEMBERS`, `page-panels.d.ts` and `assets/guides/scripting/api/page.md`.

### `.d.ts` against the classes (checked with the compiler, without edits in `src`)

| Class / interface | Mismatch | Wrong side and fix |
|---|---|---|
| all facades and nodes above | `elements`, `highlight`, panel aliases missing in the class | class (this task) |
| `ArchiveEditor`, `BoardEditor`, `BoardInfoEditor`, `BrowserEditor`, `EnvVarsEditor`, `FolderViewEditor`, `GitTreeEditor`, `McpInspector`, `MnemeConfigEditor`, `MnemeRootEditor`, `TextEditor`, `GridEditor`, `ToolsHubEditor`, `ToolsetEditor` facades | the `.d.ts` has no `elements` / `highlight`, the descriptor offers them | `.d.ts` |
| `IPageEditorSwitches`, `IPagePanelNode` | no `highlight` in the `.d.ts` | `.d.ts` |
| `FileDiff`, `Grid`, `Html`, `Image`, `Link`, `Markdown`, `Mermaid`, `Svg`, `Text`, `Video`, `McpInspector` facades | `id: string`, `.d.ts` has a literal | class: declare the literal type |
| `GenericEditorFacade` | `id: string` (`.d.ts`: `IGenericEditorId`); no `kind` | class: narrow `id`; add `readonly kind = "Editor" as const` (documented, so it exists) |
| `McpInspectorFacade.history` | returns `McpRequestEntry[]` (`timestamp?`) | class type only: `McpSession.logRequest` always sets `timestamp`; return `IMcpInspectorEditor["history"]` with a cast |
| `IBoardsPanel.openToolset` | `.d.ts` says `void`, the class returns a Promise | `.d.ts`: `Promise<void>` |
| `PageWrapper` / `IPage` | `editor` (registry type, not the union), `grouped` | keep: `implements Omit<IPage, "editor" \| "grouped">` |
| `PageCollectionWrapper` / `IPageCollection` | every method returns `PageWrapper`; `logView` | no `implements` (not a facade or a page node); `AppWrapper.ts` explains the same case |
| `PageHistoryNode`, browser sub-facades | none | add `implements IPageHistory`; sub-facades unchanged |

No `.d.ts` member other than the ones above is missing from a class.

### Who may reach a private page

`PageWrapper.aiRestricted()` refuses (a) a session-only page (`sourceSession.privacy === "user"`) and (b) a browser page in Incognito or Tor that the agent did not open. The `call` tree stops
there. A script reads the object: `PageWrapper`'s `page` getter throws for (a) only. So an agent's script (or a board's) can read existing members of a user's private browser page today.
`BrowserEditorFacade`'s own members are gated by their tier (`BrowserAgentGate`). `script-origin.ts#isAgentCaller` is the test for "agent or board"; the user's own script is not one.

**One rule, new owner module `scripting/page-caller-access.ts`:**

```ts
/** Why an agent may not use this page, or undefined. The one rule behind Page.restricted() and the members a script reads directly. */
export function pageAgentRefusal(page: PageModel | undefined): string | undefined {
    if (!page) return undefined;
    if (page.sourceSession?.privacy === "user") return SESSION_ONLY_REFUSAL;
    const main = page.mainEditor;
    if (main?.editorId !== EditorId.browserView) return undefined;
    const state = main.state.get() as IBrowserAccessFlags;
    return agentMayAccessBrowserPage(state) ? undefined : privateBrowserRefusal(state);
}

export function assertCallerMayAccessPage(page: PageModel | undefined, origin: ScriptOrigin | undefined): void {
    if (!isAgentCaller(origin)) return;
    const refusal = pageAgentRefusal(page);
    if (refusal) throw codedError("private-page", refusal);
}
```

It reuses `editors/browser/agent-access.ts` (predicates and texts). `PageWrapper.aiRestricted()` becomes `return pageAgentRefusal(this.rawPage);` (`sessionRefused` and `browserState()` stay).

**How the objects get it:**

- Page nodes: a constructor argument `assertAccess: () => void`. `PageWrapper` passes `() => assertCallerMayAccessPage(this.rawPage, this.callContext?.origin)`.
- `CompareModeNode`: `PageCollectionWrapper.compare` passes `this.callContext.origin`. The node checks both pages of the active pair.
- Editor facades: `EditorFacadeBase` gets `bindCaller(origin)`, which stores the origin in a `#` field and works only once (a script cannot replace it).
  `editorFacadeRegistry.create` calls `facade.bindCaller?.(callContext?.origin)` for every facade (add `bindCaller?` to `IEditorFacade`), so no factory changes for this.
  The check uses `this.editorModel?.page`. `PageCollectionWrapper.logView` does not go through the registry; the Log View page is never private.

### Access table (after = `assertCallerMayAccessPage` for an agent or a board)

| New member | Reachable today by an agent's script | Guard today | Guard after |
|---|---|---|---|
| editor facade `elements`, `highlight` | no (undefined) | session-only: `page.editor` throws; private browser: none needed | getter and method check the facade's page |
| `page.tab.elements`, `.highlight` | no | none (`tab` is built on `rawPage`) | check the page |
| `page.editorSwitches.elements`, `.highlight` | no | session-only: host provider throws on use | check the page |
| `page.panels.elements`, `.highlight` | no | session-only: host provider throws on use | check the page |
| `page.panels.<alias>`, `panels["<id>"]`, `panels.index()` | only through the undocumented `panels.provide()` / `index()` | session-only: throws; private browser: none | check before the node is returned, also when the panel is absent |
| every member of a panel node held by the caller | as above | as above | the node's `record` resolver checks at each read |
| `app.pages.compare.elements`, `.highlight` | no | none (`pairs` hides session-only titles) | refuse when either page of the active pair is refused |

Also a change for the `call` tree: `pages.compare.elements` / `highlight` refuse when the active pair holds a session-only page. All other call-tree paths are stopped by `restricted` first.

The user's own script is never refused. `highlight` still shows the page it points at, as the call tree does.

## Implementation plan

Order: tests first (see Tests), then 1 to 9.

1. **`src/renderer/api/types/element-highlights.d.ts`** (new): `IUiElement { name; purpose; where?; selector; visible }` and
   `IElementHighlights { readonly elements: readonly IUiElement[]; highlight(name: string, message?: string): Promise<IHighlightResult> }`.
   Make every editor interface of the 23 facades, `IPageTab`, `ICompareMode`, `IPageEditorSwitches`, `IPagePanels`, `IPagePanelNode` extend it and delete their own `elements` / `highlight`
   copies (`IPagePanelElement` goes). `ILinkEditor` and `IGenericEditor` have no elements. `vite.renderer.config.ts` copies the files to `assets/editor-types/`; commit the copies.
2. **`scripting/page-caller-access.ts`** (new, above) and the change in `PageWrapper.aiRestricted()`.
3. **`scripting/ai-vision/element-highlights.ts`** (new): `ElementSet = ReturnType<typeof createElements> & { declarations }`, two helpers `readElements(set)` and `runHighlight(set, name, message)` (they take
   the value from `set.provide(...)`), and the node base:
   ```ts
   export abstract class PageElementNode implements IElementHighlights {
       constructor(protected readonly assertAccess: () => void) {}
       protected abstract elementSet(): ElementSet;   // createElements with the same declarations, scope and options as today
       get elements(): readonly IUiElement[] { this.assertAccess(); return readElements(this.elementSet()); }
       highlight(name: string, message?: string): Promise<IHighlightResult> { this.assertAccess(); return runHighlight(this.elementSet(), name, message); }
   }
   ```
4. **Nodes** `page-tab.ts`, `page-compare.ts`, `page-editor-switches.ts`: extend `PageElementNode`, move the `createElements` call into `elementSet()`, remove `provide` from `aiVision`
   (`members: [...X_MEMBERS, ...set.members]`, `elements: set.declarations`), add `implements`. `PageCompare` overrides the check with the pair's two pages. `page-history.ts`: `implements IPageHistory`.
5. **Split the panel nodes.** New folder `scripting/ai-vision/panels/`:
   | File | Content |
   |---|---|
   | `panel-records.ts` | `RenderedPanel`, `projectPanels(host)`, `panelLabel`, `panelKind`, `panelState`, ref sampling, `ALIAS_TO_PANEL_ID` |
   | `panel-elements.ts` | `panelElements(kind)` (the four tables) |
   | `page-panel-node.ts` | `PagePanelNode extends PageElementNode implements IPagePanelNode`: `id`, `label`, `ownerEditorId`, `expanded`, `state`, `close`, `aiVision`, `PANEL_COMMON_MEMBERS`, `PANEL_HELP` |
   | `explorer-panel-node.ts` | `ExplorerPanelNode implements IExplorerPanel` and its member table |
   | `search-panel-node.ts` | `SearchPanelNode implements ISearchPanel` |
   | `boards-panel-node.ts` | `BoardsPanelNode implements IBoardsPanel` |
   | `git-panel-node.ts` | `GitPanelNode implements IGitPanel` |
   | `create-panel-node.ts` | picks the class by `panelKind` of the record at creation; `generic` (archive, file history, clipboard, link, mneme, board views) is `PagePanelNode` |
   `ai-vision/page-panels.ts` keeps `PagePanelsNode`. Move code, do not change it; break the long lines. Keep texts, member order and `state`.
   `aiVision` still computes `kind` from the record **at each read**: `members: [...PANEL_COMMON_MEMBERS, ...(this.kind === "generic" ? [] : this.kindMembers), ...set.members]`.
   **Owner changes after a node was handed out:** the node keeps its panel id and resolves the record at each read. A new owner of the same class (the only case for a fixed id) is read
   by the same node. A removed panel gives `id ""`, `state {}`, `undefined` values, the same "… unavailable" errors and `kind: "PagePanel"`, as today.
   `PagePanelsNode`: extends `PageElementNode`, `implements IPagePanels`. Delete `provide` and `PANEL_NODE_MEMBERS`'s `rest` row. Add
   `private panel(panelId)` (calls `assertAccess()`, returns a node or `undefined`; the node's resolver is `() => { this.assertAccess(); return this.resolveRecord(panelId); }`),
   used by `index()` and by one getter for each of `explorer`, `search`, `boards`, `git`, `archive`, `fileHistory`, `clipboard`, `link-category`, `link-tags`, `link-hostnames`, `mneme-tree`
   (`get ["link-tags"]()`). Type the last five in `IPagePanels` as `IPagePanelNode | undefined`. `items` returns the same records as today.
6. **Editor facades.** `EditorFacadeBase`: `bindCaller`, `protected elementSet(): ElementSet | undefined` (default `undefined`); `describeEditor` takes elements from it; remove
   `elements` and `highlightOptions` from `EditorFacadeDescription`; `provide?: IAiVisionDescriptor["provide"]` is passed through unchanged.
   New `api-wrapper/ElementEditorFacade.ts`: `ElementEditorFacade<T> extends EditorFacadeBase<T> implements IElementHighlights`, constructor
   `(id, name, declarations | (() => declarations), highlightOptions?)`; `elementSet()` uses `pageScopeSelector(pageId)` and `activatePageAndWaitForLayout(pageId)` as
   `describeEditor` does today, reading declarations and page at each call; `elements` / `highlight` check `assertCallerMayAccessPage(this.editorModel?.page, origin)` first.
   The 23 facades extend it and pass their `*_ELEMENTS` to `super`. `BoardEditorFacade` passes the function and `{ all: true }`; `BrowserEditorFacade` passes `{ all: true }`.
   `BrowserEditorFacade.provide` keeps `app` and the aliases only and returns `undefined` otherwise; `BoardEditorFacade.provide` keeps `app` only.
7. **`implements` and type fixes** from the `.d.ts` table, including the literal `id` types (`register-editor-facades.ts`: pass the literal as the other factories do; grid and generic cast once).
   `PageWrapper implements IAiVisible, Omit<IPage, "editor" | "grouped">`. Pass the guard / origin to `tab`, `editorSwitches`, `panels`, `compare`.
8. **`scripts/describe-tables-check.mjs`:**
   - `isElementMembers` rows: for classes, add synthetic rows `elements` (property) and `highlight` (method) instead of skipping; a class that extends `ElementEditorFacade` or
     `PageElementNode` gets the public members of that base in its surface. Both directions then apply. Namespaces stay as now.
   - New list `PAGE_NODE_CLASSES` (class, file, member constants): the four nodes, `PagePanelsNode`, `PagePanelNode` and its four subclasses (surface includes `PagePanelNode`'s; rows =
     common + kind table + element rows), `PageWrapper` (`PAGE_MEMBERS`), `PageCollectionWrapper` (`PAGES_MEMBERS`). `children`, `index` and helpers that are not members go to
     `MEMBER_ALLOWLIST` with a reason (`PageWrapper.sessionRefused`, `hasEditor`, `ready`, `withCallContext`, `sourceRequest`, the five id getters, `bindCaller` if seen).
   - **`provide` rule:** walk `api-wrapper/**`, `ai-vision/**` (not `dialogs`, `menus`). In a `provide` property or method, each literal compared with `name` needs
     `MEMBER_ALLOWLIST["<Owner>.<literal>"]` with a reason (also the namespace rows of the first table; `settings.set` with "guarded override of a real method"). A `provide` that is
     `<x>.provide` of a `createElements` result is allowed only in `namespaces/`; anywhere else it fails. `ALIAS_PROVIDERS` gets a `reason` field. `description.provide` pass-through is allowed.
   - `REGISTRY` / facade count unchanged. Show the failure: delete `highlight` from `PageElementNode`, then delete the `highlight` row of one node table; record both outputs here.
9. **Documents:** `doc/standards/ai-vision-descriptors.md` §9 (node classes, element rows, `provide` rule, "a member is a real getter or method"); `assets/guides/scripting/api/page.md`
   (remove `rest`; `panels["clipboard"]` stays true); `doc/architecture/key-files.md` page for scripting (new files). Editor guides: `/userdoc` at completion.

### Before → after

```ts
// EditorFacadeBase.describeEditor: before, the two members exist only in the descriptor
elementDescriptor = { elements: declarations, provide: description.provide ? description.provide(elements.provide) : elements.provide };
// after, they are on the object (ElementEditorFacade) and provide only carries agent-only values
const set = this.elementSet();
if (set) descriptorMembers = [...members, ...set.members];
// ...{ ...(set ? { elements: set.declarations } : {}), ...(description.provide ? { provide: description.provide } : {}) }

// GridEditorFacade: before
export class GridEditorFacade extends EditorFacadeBase<GridEditor> implements IAiVisible {
    constructor(private readonly editor: GridEditor, readonly id: string, readonly name: string) { super(id, name); this.setEditor(editor); }
// after
export class GridEditorFacade extends ElementEditorFacade<GridEditor> implements IAiVisible, IGridEditor {
    constructor(private readonly editor: GridEditor, readonly id: IGridEditor["id"], readonly name: string) { super(id, name, GRID_ELEMENTS); this.setEditor(editor); }

// PageWrapper: before
get panels(): PagePanelsNode { return new PagePanelsNode(() => this.page ?? null); }
// after
private readonly assertAccess = () => assertCallerMayAccessPage(this.rawPage, this.callContext?.origin);
get panels(): PagePanelsNode { return new PagePanelsNode(() => this.page ?? null, this.assertAccess); }
```

## Descriptor comparison (before / after)

Script `epic284-describe.mjs` in the session scratchpad (`C:/Users/…/scratchpad/`), run as `node epic284-describe.mjs <out>`. It uses the dev app, opens its own pages, reads `$help` and
summaries (pages, compare, log view, `settings`, `ui`, `boards`, `window`, page nodes, 11 editors, panels explorer/search/boards/rest) and closes the pages.
The "before" output is taken: `scratchpad/us2627/describe-before.txt` (two runs differ only in browser tab ids, which the script now masks).
Run it after the change to `us2627/describe-after.txt` and `diff`. **Only expected difference:** the `rest` row leaves `PagePanels` `$help`, and `panels.rest` answers "not a member"
instead of `null`. Any other difference is a defect.

Changes that the script does not read: a `generic` or Boards panel node no longer has the Explorer methods that the one old class exposed without describing them;
`panels.clipboard` (and the other four ids) also resolves with a dot.

## Concerns and decisions

- **Owner decision (reviewer): existing members of a user's private browser page are closed here too.** In `PageWrapper` the host or page provider that `panels`, `history` and
  `editorSwitches` get calls `assertAccess()` first (the private helper `guardedPage()`). So an agent's script is refused for every member of these three nodes, as for a session-only
  page. `tab` (identity facts; the title of a private browser page is the constant "Browser"), `id`, `title`, `pinned`, `modified` and `compare.pairs` stay as they were. The `call`
  tree does not change by this: `restricted` comes first. `releaseFromTestRun` is on the editor facade and is not touched.
- **An agent caller is refused before any side effect** (no activation, no highlight): the check comes before the element set is used.
- **`ui.elements` and `menuBar.elements` stay agent only** (namespaces are not changed by this epic). They are allow-listed with a reason.
- **`highlight` of a user's script** goes through `withAgentNavigation` (in `activatePageAndWaitForLayout`), so the activation is not reported as a user event. Unchanged behaviour of that
  helper; not changed here.
- **`call` tree method calls** now invoke class methods with `this` = the node. ai-vision calls `method.apply(node, args)`, so this works.
- **JSON of a node or facade** does not change: the new getters are on the prototype.
- God files: `page-panels.ts` shrinks; no file grows by more than the guard lines.

## Edge cases

| Case | Result |
|---|---|
| Panel absent | getter returns `undefined` (refused caller: throws `private-page`) |
| Page closed while a script holds a node | as today: empty values; `highlight` fails with "did not become visible" or a not-found result |
| Unknown element name | the same ai-vision error as the call tree |
| Editorless page | `page.editor` is `GenericEditorFacade` (no `elements`); `tab` and `editorSwitches` still have them |
| Log View facade before the page exists (`app.pages.logView`) | `elements` lists unscoped selectors, as today; reading does not create the page |
| Agent opened the private page itself (`openedByAgent`) | allowed |
| Board script on a user's private page | refused (`isAgentCaller`) |
| No active compare pair | `compare.elements` lists controls with the no-pair scope, as today; no check |

## Tests

Run the new tests on the unfixed code first and write both results here.

**`integration-test/tests/core/scripting/script-members.test.mjs`** (`--area core --test "script members"`):

1. `script members: the guide examples run as scripts` — open a throwaway folder and two files; run by `ctx.app.script.execute(code, pageId)`:
   `await page.tab.highlight("page-tab")`; `await page.panels.explorer.listItems()` (names the fixture files); `page.panels.width = 320`;
   `await page.panels.highlight("secondary-views-container")`; `page.panels.explorer.openSearch(); page.panels.search.id`; `page.panels.rest === undefined`;
   group the two files, `app.pages.compare.enter(id)`, `await app.pages.compare.highlight("compare-exit")`, `exit`. Then `app.ui.clearHighlights()`; each result has `found: true`.
   Unfixed: `highlight is not a function`, `explorer` undefined. Fixed: passes.
2. `script members: two editors highlight and list their controls` — a text page and a grid page: `await page.editor.highlight("text-word-wrap-toggle")`,
   `await page.editor.highlight("grid-search")`, `page.editor.elements.length > 0`, `page.editorSwitches.highlight("page-editor-switch")` on a JSON page. Unfixed: not a function.

**`integration-test/tests/browser/private-sessions/script-members.test.mjs`** (`--area browser --test "script members"`, `requires: ["launch"]`, reuse `withServers`, `withLinks`, `userOpen`):

3. `script members: an agent's script is refused on a user's private browser page` — the user opens a link in Incognito. The agent script takes `const p = app.pages.findPage(id)` and tries each
   in its own `try`, returning `error.code`: `p.tab.elements`, `p.tab.highlight("page-tab")`, `p.editorSwitches.elements`, `p.panels.elements`, `p.panels.highlight("page-nav-panel")`,
   `p.panels.explorer`, `p.panels["clipboard"]`, `p.editor.elements`, `p.editor.highlight("url-input")`, `p.history.entries`, `p.panels.items`, `p.editorSwitches.current`. All are `private-page`.
   Then the same list is the text of a JavaScript page that the test runs with the Run key (F5), which makes it a user script: no entry is `private-page`.
   Unfixed: the agent part gets `undefined` / `TypeError`.
4. `script members: an agent's script is refused on a session-only page, the user's script is not` — from two of the user's Incognito pages use the page menu "View Source" (as
   `page-tools.test.mjs#choosePageMenu`), group the two source pages, enter compare. Agent: `p.tab.elements`, `p.tab.highlight`, `p.panels.elements`, `p.panels.explorer`,
   `p.editorSwitches.elements`, `app.pages.compare.elements`, `app.pages.compare.highlight("compare-exit")` are `private-page` (`p.editor` already throws). F5 script: none refused.
   Unfixed: `TypeError` / `undefined`.

Existing tests: none becomes wrong (no test reads `panels.rest`; descriptor answers do not change). Run `editors/compare` "compare mode shows grouped text changes" and one Explorer panel test by name.

## Implementation notes

- `PageElementNode` takes `access` as an optional constructor argument and calls it from a `protected assertAccess()`. `CompareModeNode` overrides that method (a `super()` argument
  cannot read `this`).
- `pageAgentRefusal` takes `IPageHost`, which a facade's editor has.
- Panel names with a hyphen are getters with string names (`get "link-tags"()`).
- `describe-tables-check.mjs`: element rows are added to every class that extends an element base. A `<createElements result>.provide` in a namespace counts as the names `elements`
  and `highlight`, so `ISettings`, `IUserInterface` and `IMenuBar` have allow-list reasons for both. More new reasons: `PagePanelNode.close` (every panel object has it, a generic
  panel does not describe it), `IUserInterface.alerts`, `IWindowScreen.recording`, the two `.app` members, and the host members of `PageWrapper`, `PageCollectionWrapper` and
  `PagePanelsNode`.
- `storage` and `clock` of the browser facade are now read through their getters by the `call` tree as well. The getter checks the tier "open" (page access for an agent), which
  `restricted` already covers.
- Test 4 uses one Incognito page and "View Source" twice: two links that the user opens in Incognito join one browser page.

### Test results

| Test | Before | After |
|---|---|---|
| core: guide examples run as scripts | failed: `page.tab.highlight is not a function` | passed, 0 skipped |
| core: two editors highlight and list their controls | failed: `page.editor.highlight is not a function` | passed, 0 skipped |
| browser: refused on a user's private browser page | failed: entries "allowed" or "is not a function" | passed, 0 skipped |
| browser: refused on a session-only page | failed: the same | passed, 0 skipped |

Existing tests run after the change, both passed: editors "compare mode shows grouped text changes", boards "opening a claimed folder selects its board editor".

Descriptor comparison (`us2627/describe-after.txt`): the `rest` rows and the `panels.rest` answers differ, as expected. The only other difference is the `errorMessage` summary of the
MCP Inspector, which US-2630 changed.

### The lint check fails on drift

Run on a copy of `src/` in the scratchpad.

- `highlight` removed from `PageElementNode`: nine lines such as `page-tab.ts: PageTabNode.highlight: descriptor row for a member the class does not implement` (every node class).
- The node tables hold no `highlight` row (the base adds it), so the `active` row of `TAB_MEMBERS` was removed: `page-tab.ts: PageTabNode.active: public getter missing from AiVision
  describe table`.
- `name === "recording"` renamed in `window-screen.ts`: `IWindowScreen / IWindowRecording.video: served by provide only, so a script does not have it; ...`.

### Third direction: every visible row is in the `.d.ts`

Added after the implementation. `checkDeclared` reports a visible row that the `.d.ts` interface of the class does not have. It takes the `implements I…` clause (with `extends`,
`Omit` and the automation base). `PageWrapper` is compared with `IPage` (its `implements` omits `editor` and `grouped` for their types only), `PageCollectionWrapper` with
`IPageCollection`, and each browser sub-facade with `IBrowserStorage` / `IBrowserClock` / `IBrowserClipboard`. It found no gap on the current code: no `.d.ts` or allow-list change.
On a copy of `src/`, removing `isOpen` from `IPagePanels`, `uninstall` from `IBrowserClock` and `logView` from `IPageCollection` failed with one line each, such as
`PagePanelsNode.isOpen: descriptor row not in its .d.ts interface; a script author never learns of it`.

## Acceptance criteria

- [x] Every member in the first table marked "real" works in a script; every other one has a `MEMBER_ALLOWLIST` (or `ALIAS_PROVIDERS`) reason.
- [x] Facades and page nodes compile with `implements I…`; the type table is fixed on the side named there.
- [x] Tests 1 to 4 fail before and pass after, "0 skipped".
- [x] The descriptor comparison shows only the `rest` difference.
- [x] `npm run typecheck` and `npm run lint` pass; the check is shown to fail for a removed member.
- [x] An agent or board script gets `private-page` from every new member of a session-only page or a user's private browser page; the user's script does not.

## Files changed

| File | Change |
|---|---|
| `src/renderer/scripting/page-caller-access.ts` | new: the rule |
| `src/renderer/scripting/ai-vision/element-highlights.ts` | new: element helpers and node base |
| `src/renderer/scripting/ai-vision/page-{tab,compare,editor-switches,history,panels}.ts` | real members, guard, `implements` |
| `src/renderer/scripting/ai-vision/panels/*.ts` | new: panel node classes (step 5) |
| `src/renderer/scripting/api-wrapper/EditorFacadeBase.ts`, `ElementEditorFacade.ts` (new), 23 `*Facade.ts`, `GenericEditorFacade.ts`, `LinkEditorFacade.ts` | real members, `implements`, `id` types |
| `src/renderer/scripting/api-wrapper/{PageWrapper,PageCollectionWrapper,editor-facade-registry,register-editor-facades}.ts` | guard and origin |
| `src/renderer/api/types/*.d.ts` (+ `element-highlights.d.ts`), `assets/editor-types/*` | types |
| `scripts/describe-tables-check.mjs` | nodes, element rows, `provide` rule |
| `assets/guides/scripting/api/page.md`, `doc/standards/ai-vision-descriptors.md`, `doc/architecture/key-files.md` pages | documents |
| the two test files above | new |

## Files that need no change

`node_modules/ai-vision`, `scripting/ai-vision/namespaces/*`, `ai-vision/dialogs`, `ai-vision/menus`, `ai-vision/root.ts`, `ai-vision/page-elements.ts`, `script-origin.ts`, `AppWrapper.ts`,
`editors/browser/agent-access.ts`, `BrowserAgentGate.ts`, `api-wrapper/browser/*` sub-facades, `automation/*`, `BOARD_BRIDGE_VERSION` (no `window.persephone` change).
