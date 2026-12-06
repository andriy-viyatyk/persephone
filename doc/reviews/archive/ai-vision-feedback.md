# Agent feedback on driving Persephone (ai-vision)

**Started:** 2026-11-18 · **Purpose:** collect every case where an AI agent driving Persephone got stuck. That covers
the `app` object, `call` paths, `$help`, guides, `window.screen.*` and browser automation. Typical cases are a
confusing doc, a wrong guess, or something that did not work as expected. Later we review the cases that recur and
improve the model or its documentation.

Append only. Add new entries at the end and never rewrite old ones. Do not include personal data.

## Entry format

```
### YYYY-MM-DD · EPIC-XXX / US-XXXX · <agent> (e.g. Codex Luna, Claude)
- **Area:** app object / call path / $help / guide <name> / screen / browser / other
- **What the agent expected:** …
- **What actually happened:** …
- **How it was resolved:** (guess corrected, doc found elsewhere, product bug, still open)
- **Suggested improvement:** (doc wording, hint, $help text, API change), optional
```

## Entries

### 2026-11-18 · EPIC-187 / US-2066 · Codex Luna (plan)
- **Area:** app object / call path
- **What the agent expected:** That `ctx.app` is the script `IApp` type, so members missing from the `.d.ts` files (`settings.sections`, `settings.highlight`, the whole `tools` namespace) are not on the stand-in.
- **What actually happened:** The stand-in mirrors the AiVision call-tree root (`root.ts` `ROOT_MEMBERS`), which has `tools`, `settings.sections` and `settings.highlight`. The plans routed `tools.*` through `ctx.call` and marked the settings paths unverified.
- **How it was resolved:** Guess corrected in review (the US-2067 plan now uses `ctx.app.tools.*`); the settings paths worked at run time.
- **Suggested improvement:** Say in `guides/agents/web-app-tests.md` that `ctx.app` is the call-tree root, not the script `app`, and point at `$help` on the root for its members.

### 2026-11-18 · EPIC-187 / US-2066 · Codex Luna (plan)
- **Area:** guide screens/settings
- **What the agent expected:** That the names under "User-facing label → `elements` name" (for example `window.close-to-tray`) are `data-name` selectors.
- **What actually happened:** They are `elements` names; their selector is the section wrapper. The plan concluded the guide was wrong because no element had `data-name="window.close-to-tray"`.
- **How it was resolved:** Guess corrected in review; the test locates the checkbox inside its section.
- **Suggested improvement:** Add one line under that heading: these are `elements` names for `settings.elements` / `highlight`, not `data-name` values.

### 2026-11-18 · EPIC-187 / US-2066 · Codex Luna (plan)
- **Area:** guide scripting/api/settings, agents/scripting/the-app-object
- **What the agent expected:** The two guides to agree on the size of the Settings catalogue.
- **What actually happened:** One says 14 sections / 27 rows, the other 14 / 26; the live catalogue has more rows (Voice Typing, Microphone Audio).
- **How it was resolved:** Still open; the test reads `settings.sections` instead of a count.
- **Suggested improvement:** Drop the hard-coded counts or generate them from `SETTINGS_CATALOG`.

### 2026-11-18 · EPIC-187 / US-2066 · Claude (run)
- **Area:** call path / screen
- **What the agent expected:** `settings.highlight("window.close-to-tray")` to open Settings and draw the ring, as its `$help` says.
- **What actually happened:** Every app-window highlight failed with "The highlight overlay did not install." The `ai-vision` package installs the overlay with an inline `<script>`, which the main window's hash-only CSP blocks.
- **How it was resolved:** Product bug, fixed: `ui.ts` evaluates the package's `highlightOverlaySource` (the CSP allows `unsafe-eval`) before `installHighlightOverlay()`.
- **Suggested improvement:** A test now covers `settings.highlight` (`tools/settings-page`); its `$help` could also name the result shape (`{ found, count, highlighted }`).

### 2026-11-18 · EPIC-187 / US-2066, US-2065 · Claude (run)
- **Area:** app object
- **What the agent expected:** A stand-in read to return the value with its JSON type: `window.screen.evaluate` returning the string `"true"`, and `fs.read` returning file text.
- **What actually happened:** String results come back as plain text and the test client JSON-parses them, so `"true"` became `true` (a wait timed out) and `fs.read` of a `.json` file returned an object (`JSON.parse("[object Object]")` threw).
- **How it was resolved:** Tests now compare `String(value)` and read files with `ctx.callText("fs.read", ...)`. A sentence was added to `web-app-tests.md`.
- **Suggested improvement:** Consider returning strings JSON-quoted from the stand-in, or keep the documented rule: use `ctx.callText` whenever the exact string matters.

### 2026-11-18 · EPIC-187 / US-2067 · Claude (run)
- **Area:** app object / ctx.waitFor
- **What the agent expected:** That `ctx.waitFor(fn, pages => pages.find(...))` returns the page the predicate found.
- **What actually happened:** It returns the polled value (the whole page list), so `createdPage.title` was `undefined`.
- **How it was resolved:** Test fixed to find the page in the returned list.
- **Suggested improvement:** State in the `ctx.waitFor` line of `web-app-tests.md` that it resolves to the last polled value, not the predicate's result.

### 2026-11-18 · EPIC-187 / US-2067 · Claude (run)
- **Area:** screen / guide screens
- **What the agent expected:** `window.screen.type('[data-name="search-boards-filter"]', text)` to type into the documented filter control.
- **What actually happened:** "Cannot type into non-editable <div>": the `data-name` sits on the Input wrapper; the editable is its `<input>`.
- **How it was resolved:** Test types into `[data-name="search-boards-filter"] input`.
- **Suggested improvement:** Let `type`/`clear` target the single editable descendant of a named wrapper, or document that UIKit inputs carry `data-name` on the wrapper.

### 2026-11-18 · EPIC-187 / US-2067 · Codex Luna (plan) / Claude (run)
- **Area:** other (Search boards catalog)
- **What the agent expected:** An empty published-boards catalog in the test profile, and a "No boards match" message when a query matches nothing.
- **What actually happened:** The test app fetched the live catalog from GitHub at start (the seed had no check time), so the tab was full. With an empty catalog the tab keeps "No published boards available." for any query, because `renderCards` checks the entry count first. No call path reads or seeds the catalog.
- **How it was resolved:** The seed now marks the catalog as checked (no network); the test asserts the empty-catalog behaviour. Populated filtering is uncovered until Phase 7's fixture catalog.
- **Suggested improvement:** Expose a read-only `publishedBoards` listing in the call tree, and a way to point the catalog at the fixture server.

### 2026-11-18 · EPIC-187 / US-2067 · Codex Luna (plan)
- **Area:** call path / dialogs
- **What the agent expected:** A documented sequence for a call that opens a confirmation (`tools.createToolset`).
- **What actually happened:** `{ dialog: true }` is documented, but the pending result plus `dialogs[0].title` / `dialogs[0].click(...)` sequence is only shown by existing tests.
- **How it was resolved:** Copied from `tests/shell/dialogs/later.test.mjs`; it worked.
- **Suggested improvement:** Add a short dialog example to `web-app-tests.md`.

### 2026-11-18 · EPIC-187 / US-2067 · Codex Luna (plan)
- **Area:** $help / guide screens
- **What the agent expected:** Stable names for the hub's individual tabs and editor rows.
- **What actually happened:** `tools-hub-tabs` names the tab strip only; dynamic rows are not `elements`. The plan fell back to `text=` locators, which worked.
- **How it was resolved:** `text=` locators used.
- **Suggested improvement:** Say in the hub `$help` that tabs and rows are reached with `text=` locators or snapshot refs.

### 2026-11-18 · EPIC-187 / US-2068 · Codex Luna (plan)
- **Area:** guide / app object (guides)
- **What the agent expected:** That `guides["editors/grid"]` returns the same text as the shipped file, starting with the title.
- **What actually happened:** It returns the body after front matter, which starts with a blank line, so `startsWith("# Grid Editor")` failed. Where `guides` lives (the main-process root) and how to read it from a test were not documented.
- **How it was resolved:** Test trims before the prefix check; the body equality passed.
- **Suggested improvement:** State in the guides `$help` that reads return the body after front matter, unchanged.

### 2026-11-18 · EPIC-187 / US-2068 · Codex Luna (plan) / Claude (run)
- **Area:** screen
- **What the agent expected:** A unique selector for a link inside the About guide pane.
- **What actually happened:** `a[href="persephone-guide://editors/grid"]` matched two visible links; rendered guide links have no `data-name`.
- **How it was resolved:** Test passes `{ nth: 0 }`.
- **Suggested improvement:** Document the rendered link form, or scope a selector such as `[data-name="about-guide-body"] a[href=...]`.

### 2026-11-18 · EPIC-187 / US-2068 · Codex Luna (plan)
- **Area:** app object (F1)
- **What the agent expected:** A way to make an editor with no guide mapping active, to test F1's fallback to the guide contents.
- **What actually happened:** The only such editor (Storybook) is standalone, and `addEditorPage` rejects it.
- **How it was resolved:** Still open; listed as uncovered.
- **Suggested improvement:** A test-reachable page whose editor has no guide.

### 2026-11-18 · EPIC-187 / US-2065 · Codex Luna (plan)
- **Area:** guide editors/grid / $help
- **What the agent expected:** Locators for the column filter popup, the Edit Columns rows and the cell editor in the grid guide or `$help`.
- **What actually happened:** None are listed, and `GRID_EDITOR_HELP` omits the declared `grid-column-filter` element. The first plan left most of the checklist uncovered; it did not look at the `av-grid` package source in `node_modules`.
- **How it was resolved:** Review pointed at `node_modules/av-grid/dist`; the second plan found `data-cell`, `data-column-key`, `.avg-filter-button` and the rest.
- **Suggested improvement:** Add an automation note to `grid.md` naming the stable av-grid attributes, and keep `GRID_EDITOR_HELP` in sync with `GRID_ELEMENTS`.

### 2026-11-18 · EPIC-187 / US-2065 · Claude (run)
- **Area:** screen
- **What the agent expected:** `window.screen.click('.avg-header-cell[data-column-key="label"] .avg-filter-button')` to open the column filter.
- **What actually happened:** "Element is not visible": the button only shows while the header is hovered.
- **How it was resolved:** Tests call `screen.hover` on the header first.
- **Suggested improvement:** Say in `grid.md` that the filter button is hover-gated and needs `hover` before `click`.

### 2026-11-18 · EPIC-187 / US-2065 · Claude (run)
- **Area:** app object / runner
- **What the agent expected:** That closing a page with `pages.closePage` in `finally` always succeeds.
- **What actually happened:** A grid page left modified returned a pending "Unsaved Changes" dialog. The runner's per-test cleanup does not answer a leftover dialog, so every later test in the module failed at "starting" with an unexpected-attention error (19 failures from one).
- **How it was resolved:** Tests use the discard-aware `closePage` helper from `tests/editors/helpers.mjs`.
- **Suggested improvement:** Have runner cleanup dismiss an "Unsaved Changes" dialog for test-owned pages (Don't Save), so one stray dialog cannot fail the rest of a module.

### 2026-11-18 · EPIC-187 / US-2065 · Claude (run)
- **Area:** guide editors/grid
- **What the agent expected:** CSV header detection: a CSV whose first line looks like a header opens with `csvWithColumns` true.
- **What actually happened:** There is no detection; every CSV opens with `csvWithColumns` false until the CSV options change it.
- **How it was resolved:** Test sets the header option explicitly.
- **Suggested improvement:** Say in `grid.md` that a CSV opens without a header row by default.

### 2026-11-18 · EPIC-187 / US-2065 · Claude (run)
- **Area:** other (scripting)
- **What the agent expected:** `require("electron").clipboard` in `ctx.script` to save and set the clipboard for a paste test, and `ctx.script("await a; await b")` on one line.
- **What actually happened:** `clipboard` is undefined in the renderer; `navigator.clipboard.readText/writeText` works. The one-line form failed to parse ("Unexpected token ';'"); statements on separate lines with a bare final expression work.
- **How it was resolved:** Test uses `navigator.clipboard` with one statement per line.
- **Suggested improvement:** Document in the scripting guide that the last line must be a bare expression, and how to reach the clipboard.

### 2026-11-18 · EPIC-187 / US-2065 · Codex Luna (implementation)
- **Area:** screen
- **What the agent expected:** `window.screen.drag` to reorder grid columns by dragging a header.
- **What actually happened:** The app window refuses HTML5 drag-and-drop ("the source element is draggable"), as its `$help` already says.
- **How it was resolved:** Test removed; column reordering is uncovered.
- **Suggested improvement:** None beyond the existing `$help`; a planning checklist line "no HTML5 drags in the app window" would have saved the round trip.

### 2026-11-18 · EPIC-187 / US-2065 · Claude (run)
- **Area:** app object (grid facade)
- **What the agent expected:** That `editor.rows` reflects the active column filter.
- **What actually happened:** `rows` is the full data set; only `visibleRowCount` follows filters and search.
- **How it was resolved:** Assertion removed; `visibleRowCount` checks the filter.
- **Suggested improvement:** Say in the facade `$help` that `rows` ignores search and filters.

### 2026-11-18 · EPIC-187 / US-2065 · Claude (run)
- **Area:** guide editors/grid
- **What the agent expected:** Per the guide, sorting or filtering disables row insertion and deletion (Ctrl+Insert / Ctrl+Delete).
- **What actually happened:** Since the av-grid move the editor always passes `canAddRows: true`, so Ctrl+Insert adds a row while sorted.
- **How it was resolved:** Still open: the test stays failing and is listed in EPIC-187's open items.
- **Suggested improvement:** Either restore the rule in `GridBodyView` (its projection must react to sort and filter changes) or change the guide.

### 2026-11-18 · EPIC-188 / US-2072 · Codex Luna (plan)
- **Area:** app object / guide editors/folder
- **What the agent expected:** That `pages.openFile(folderPath)` opens the folder in Folder View, based on the guide's short instruction to click a folder in File Explorer.
- **What actually happened:** `pages.openFile(folderPath)` opens an editorless workspace page with Explorer rooted at that folder. To reach `category-view`, the test must open a parent workspace and double-click a child-folder row; the facade has no direct folder-opening method.
- **How it was resolved:** Read the `pages.openFile` help in `PageCollectionWrapper.ts`, the Explorer panel node in `page-panels.ts`, and `FileTreeProvider.getNavigationUrl`; use a snapshot ref and `window.screen.click(..., { clickCount: 2 })` on a child folder row.
- **Suggested improvement:** Add a short test-authoring note to `folder.md` that `pages.openFile(folder)` creates a workspace page, and show how a folder row opens Folder View.

### 2026-11-18 · EPIC-188 / US-2072 · Codex Luna (plan)
- **Area:** $help / guide editors/folder / screen
- **What the agent expected:** A stable named control or facade setter for switching Folder View between list and tile modes.
- **What actually happened:** The guide and facade expose the current mode, but the facade has no setter and only `category-breadcrumb` is curated. The view-mode button has no accessible label or `data-name`; source inspection found its `data-type="icon-button"` under `[data-name="category-search-host"]`. Its popup menu exposes mode ids through `menus[0]`.
- **How it was resolved:** Use `[data-name="category-search-host"] button[data-type="icon-button"]` when the search input is empty, then `app.menus[0].click("tiles-landscape")` / `click("list")`; verify `editor.viewMode`.
- **Suggested improvement:** Add the View Mode button and mode-menu ids to the guide or add a curated Folder View element/action.

### 2026-11-18 · EPIC-188 / US-2071 · Codex Luna (plan) / Claude (run)
- **Area:** $help / screen (MCP Inspector)
- **What the agent expected:** Stable names for the Inspector's tool-argument fields, and `<textarea>` elements for string arguments.
- **What actually happened:** `McpInspectorFacade` `$help` says argument fields are not listed; the plan typed into `[data-type="mcp-tool-arg-form"] textarea` by `nth`. That selector hit Monaco's hidden textarea of the `args` field ("covered by view-line"); UIKit's Textarea is a contenteditable `div[data-type="textarea"]`.
- **How it was resolved:** Test types into `[data-type="mcp-tool-arg-form"] [data-type="textarea"]` with `nth`, and fills only the string `path` argument (object/array arguments are Monaco editors).
- **Suggested improvement:** Name each argument field (`mcp-arg-<name>`) in `ToolArgForm`, and say in the UIKit/screens guide that Textarea is contenteditable.

### 2026-11-18 · EPIC-188 / US-2071 · Codex Luna (plan)
- **Area:** guide screens/mcp-inspector
- **What the agent expected:** An end-to-end example: open the Inspector, select a tool, enter schema-driven arguments, call it, read the result.
- **What actually happened:** Neither the guide nor `web-app-tests.md` has one, and the facade has no `callTool`; the flow (and that a self-connection to the app's own MCP endpoint works) was inferred from source.
- **How it was resolved:** Plan derived from source; the self-connection worked at run time.
- **Suggested improvement:** Add a short "call a tool from the Inspector" recipe to `screens/mcp-inspector.md`.

### 2026-11-18 · EPIC-188 / US-2071 · Claude (run)
- **Area:** screen
- **What the agent expected:** `window.screen.click("text=Tools")` to click the Tools segment.
- **What actually happened:** Unquoted `text=` is a substring match: it also matched `<code>tools.search()</code>` and `tools.execute(...)` in the server instructions and failed as ambiguous.
- **How it was resolved:** Test uses the exact quoted form `text="Tools"`.
- **Suggested improvement:** State in `window.screen` `$help` that `text=foo` is a case-insensitive substring match and `text="Foo"` is exact, and suggest the exact form first.

### 2026-11-18 · EPIC-188 / US-2071 · Claude (run)
- **Area:** app object
- **What the agent expected:** `ctx.expect(await editor.availablePanels).toBe(undefined)` for a disconnected Inspector, as the facade says "undefined".
- **What actually happened:** Values cross the call boundary as JSON, so `undefined` arrives as `null`.
- **How it was resolved:** Test compares with `null`.
- **Suggested improvement:** Say in `web-app-tests.md` that `undefined` results arrive as `null`.

### 2026-11-18 · EPIC-188 / US-2071 · Claude (run)
- **Area:** app object / call options
- **What the agent expected:** Reading `editor.history` through the stand-in.
- **What actually happened:** The history holds full tool and resource payloads; the read was truncated ("truncated without maxLength"), and the stand-in cannot pass `maxLength` (EPIC-186 open item).
- **How it was resolved:** Test reads it with `ctx.call(path, undefined, { maxLength: 2000000 })`.
- **Suggested improvement:** Let the stand-in pass call options, or raise the default reply size for test runs.

### 2026-11-18 · EPIC-188 / US-2069 · Codex Luna (implementation) / Claude (run)
- **Area:** $help dialogs
- **What the agent expected:** A documented way to tell "no dialog is open" when reading `dialogs[0]`.
- **What actually happened:** `dialogs` `$help` documents `cancel()` but not the empty case. The implementation guessed the error text "Cannot read properties of undefined (reading 'title')"; the real error is `No item 0 in "dialogs"`. It also read `dialogs[0].cancel` without `[]` arguments, which reads the member instead of calling it.
- **How it was resolved:** Claude fixed both in `browser-helpers.ts`; a probe run confirmed the cleanup.
- **Suggested improvement:** Document in the `dialogs` `$help` that an empty index fails with `No item 0 in "dialogs"`, and expose `dialogs.length`.

### 2026-11-18 · EPIC-188 / US-2074 · Codex Luna (plan) / Claude (run)
- **Area:** app object (pages.openFile)
- **What the agent expected:** That `pages.openFile(<repo>/.git)` opens Git Tree, because the `.git` folder matcher routes it there.
- **What actually happened:** `openFile(folder)` always opens an editorless workspace page rooted at that folder (`editor: null`); Git Tree opens from the Explorer's `.git` row. Recurrence of the EPIC-188 / US-2072 `pages.openFile(folderPath)` entry above.
- **How it was resolved:** Test opens the repository as a workspace page and clicks the `.git` row in its Explorer.
- **Suggested improvement:** Say in `git-tree.md` and the `pages.openFile` `$help` that folder markers (`.git`, `.mneme`) apply to Explorer rows, not to `openFile`.

### 2026-11-18 · EPIC-188 / US-2074, US-2072 · Claude (run)
- **Area:** screen (accessibility snapshot)
- **What the agent expected:** Explorer rows named by the item name (`treeitem ".git"`, `treeitem "project"`).
- **What actually happened:** Row names carry prefixes: `treeitem "Expand .git"`, `treeitem "Expand 📁 project"`, Folder View rows are `generic "📁 project"`, and in tile mode a row is named by its full path. The root row's name carries the full path, so a substring match on "project" hit it through `C:\projects\…`.
- **How it was resolved:** Tests match the whole name with up to two prefix tokens or a preceding path separator.
- **Suggested improvement:** Give tree rows an `aria-label` equal to the item name, and keep the expand chevron's label out of the row name.

### 2026-11-18 · EPIC-188 / US-2074 · Claude (run)
- **Area:** screen / Git Tree
- **What the agent expected:** Commit rows in an interactive snapshot, to click one by ref.
- **What actually happened:** History rows are drawn grid cells and an interactive snapshot does not list them.
- **How it was resolved:** Test waits with `window.screen.waitFor({ text })` and clicks `text="update notes"`.
- **Suggested improvement:** Say in `git-tree.md` that commit rows are reached by text locators (or add `selectCommit(hash)` to the facade).

### 2026-11-18 · EPIC-188 / US-2074 · Codex Luna (implementation) / Claude (run)
- **Area:** other (test structure)
- **What the agent expected:** That removing the fixture folder in `finally` is safe.
- **What actually happened:** `rmSync` threw EPERM (the app still watched the folder for a moment) and the `finally` error replaced the real assertion error in the report.
- **How it was resolved:** Fixture folders are reset at test start only.
- **Suggested improvement:** Add to the authoring rules in `web-app-tests.md`: never let `finally` throw; reset fixtures at the start.

### 2026-11-18 · EPIC-188 / US-2072 · Claude (run)
- **Area:** app object (Folder View facade)
- **What the agent expected:** `editor.rootPath` to be the opened folder.
- **What actually happened:** It is the tree provider's root (the workspace folder); `categoryPath` is the opened folder.
- **How it was resolved:** Test asserts both.
- **Suggested improvement:** Say "the provider root, e.g. the workspace folder, not the shown folder" in the `rootPath` summary.

### 2026-11-18 · EPIC-188 / US-2072 · Claude (run)
- **Area:** screen / menus
- **What the agent expected:** `window.screen.click(...)` on the view-mode button, then `menus[0].click(mode)`.
- **What actually happened:** A click that opens a popup menu returns attention, which the `app` stand-in rejects; every menu read and click must go through `ctx.call(..., { dialog: true })`. A `menus[0].click` that opens a dialog did not return `{ pending: true }`. The menu left open then failed every later test in the module.
- **How it was resolved:** Tests use dialog-aware `ctx.call`; the runner cleanup now closes a stray popup menu.
- **Suggested improvement:** Add a popup-menu example next to the dialog example in `web-app-tests.md`.

### 2026-11-18 · EPIC-188 / US-2072 · Claude (run)
- **Area:** app object (Folder View facade) / guide editors/folder
- **What the agent expected:** `editor.items` of a subfolder to list only its entries.
- **What actually happened:** Below the provider root the list starts with a `..` parent row (FileTreeProvider); neither the guide nor the facade mentions it.
- **How it was resolved:** Test expects the `..` row.
- **Suggested improvement:** Mention the `..` row in `folder.md` and the `items` summary.

### 2026-11-18 · EPIC-188 / US-2072 · Claude (run)
- **Area:** guide editors/folder
- **What the agent expected:** "Each folder remembers its list or tile layout" to mean a subfolder starts in list mode.
- **What actually happened:** A subfolder without its own choice inherits the nearest parent's mode (`FolderViewModeService`).
- **How it was resolved:** Test expects the inherited mode; `folder.md` now says so.
- **Suggested improvement:** None beyond the guide fix.

### 2026-11-18 · EPIC-188 / US-2072 · Claude (run) / Codex Luna (implementation)
- **Area:** screen (snapshot)
- **What the agent expected:** `snapshot({ interactive: true, root: '[data-name="category-breadcrumb"]' })` to list the breadcrumb segments.
- **What actually happened:** It returned an empty string: breadcrumb segments are not interactive controls. Codex also could not tell whether snapshots expose `data-part`.
- **How it was resolved:** Test uses a plain snapshot and reads `data-part` with `window.screen.evaluate`.
- **Suggested improvement:** Say in `window.screen` `$help` that `interactive: true` keeps only controls and can return an empty string.

### 2026-11-18 · EPIC-188 / US-2073 · Codex Luna (plan)
- **Area:** guide agents/tools / editor matching
- **What the agent expected:** That the toolset's execution log opens in Log View; and that the guide's "not a direct `app.tools` property in scripts" applies to tests.
- **What actually happened:** `tools-execution.log` opens in Monaco; `tools` is on the call-tree root that `ctx.app` mirrors.
- **How it was resolved:** Plan read the raw log text with `ctx.callText`; tests use `ctx.app.tools`.
- **Suggested improvement:** Name the log's editor in `agent-tools.md`, and add the call-tree note to `agents/tools.md`.

### 2026-11-18 · EPIC-188 / US-2073 · Codex Luna (implementation)
- **Area:** guide agent-tools
- **What the agent expected:** The exact error text the toolset editor shows for an invalid manifest.
- **What actually happened:** Not documented; found in the English i18n catalog.
- **How it was resolved:** Test asserts the catalog text.
- **Suggested improvement:** List the invalid-manifest state's text in `agent-tools.md`.

### 2026-11-18 · EPIC-188 / US-2075 · Codex Luna (plan)
- **Area:** app object / native dialogs (Mneme)
- **What the agent expected:** A `mneme` call-tree node, or a way to add a root without the native folder picker.
- **What actually happened:** There is no top-level `mneme` node, and Add root opens a native picker the call tree cannot confirm.
- **How it was resolved:** Test registers the root through the Mneme Config page's MCP Inspector button and Mneme's own `add_root` tool.
- **Suggested improvement:** Add `addRoot(folder, name)` to the Mneme Config facade.

### 2026-11-18 · EPIC-188 / US-2075 · Claude (run)
- **Area:** screen / Mneme Root
- **What the agent expected:** A click on a Mneme tree folder row to expand it, and the Mneme Root facade to stay readable after opening a document.
- **What actually happened:** A row click selects the folder; ArrowRight (or the chevron) expands it. Opening a document navigates the same page to Markdown, so Mneme Root members are gone (`selectedDocumentHref` does not exist).
- **How it was resolved:** Test presses ArrowRight, searches before opening the document, and checks the page title.
- **Suggested improvement:** Say in `mneme.md` that documents open in the same page.

### 2026-11-18 · EPIC-188 / US-2075 · Claude (run)
- **Area:** screen / app object
- **What the agent expected:** `window.screen.click('text="<root name>"')` to hit the root row on the Mneme Config page.
- **What actually happened:** The Inspector page was active and its tool result showed the same name, so the click went there; the Config page was hidden.
- **How it was resolved:** Test calls `pages.showPage("mneme-config-page")` first.
- **Suggested improvement:** None: an agent must activate the page it wants to click.

### 2026-11-18 · EPIC-188 / US-2075 · Claude (run)
- **Area:** app object / call options
- **What the agent expected:** Reading the Mneme Inspector's `tools` and `selectedTool` through the stand-in.
- **What actually happened:** Truncated without `maxLength` (long tool schemas). Recurrence of the US-2071 history entry above.
- **How it was resolved:** `ctx.call` with `maxLength`.
- **Suggested improvement:** As in the US-2071 entry.

### 2026-11-18 · EPIC-188 / US-2074 · Claude (run)
- **Area:** runner
- **What the agent expected:** That per-test cleanup closes every page a test opened.
- **What actually happened:** Cleanup's page list dropped pages whose `editor` is `null`, so workspace pages a test opened stayed open.
- **How it was resolved:** Fixed in `src/test-host/browser-helpers.ts`.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-189 / US-2076 · Claude (run)
- **Area:** browser (`pages[i].editor.reload`)
- **What the agent expected:** That `reload()` resolves after the reloaded document is in place, like `back()` and `forward()` (EPIC-186 open item).
- **What actually happened:** It called the toolbar's `reloadOrStop()` and resolved at once; on a page that was still loading it stopped the load instead of reloading.
- **How it was resolved:** Product bug, fixed: `reload(options?)` always reloads and waits through the navigation waiter, resolving `{ url, status }`. Covered by two `browser/navigation` tests.
- **Suggested improvement:** None beyond the fix; `agents/browser.md` lists `reload` with the other navigation waits.

### 2026-11-18 · EPIC-189 / US-2081 · Codex Luna (plan)
- **Area:** call path (`downloads`) / native dialogs
- **What the agent expected:** A setting or call path to choose where a browser download is saved, so a test can download without user input.
- **What actually happened:** Every download opened the native Save dialog, which no call path can answer; the `downloads` `$help` does not mention it. The plan reported the whole download checklist as blocked.
- **How it was resolved:** Call gap closed: an app launched by the test runner saves downloads to `<profile>/test-downloads` without the dialog (`src/main/test-mode/downloads.ts`), documented in `agents/web-app-tests.md`.
- **Suggested improvement:** Say in the `downloads` `$help` that a normal app asks where to save and a test instance does not.

### 2026-11-18 · EPIC-189 / US-2081 · Codex Luna (plan)
- **Area:** screen (downloads popup)
- **What the agent expected:** Named controls for every action in the downloads popup.
- **What actually happened:** Clear and Open in Persephone have `data-name`s, but the row's Cancel button has only its localized text, and the guide has no example of driving the popup.
- **How it was resolved:** The test finds Cancel by text inside `[data-name="downloads-list"]` through a snapshot ref.
- **Suggested improvement:** Name the row buttons (`downloads-cancel`, `downloads-dismiss`, `downloads-show-in-folder`) and list them in `editors/browser/layout.md`.

### 2026-11-18 · EPIC-189 / US-2081 · Claude (run)
- **Area:** call path (`downloads.downloads`)
- **What the agent expected:** A completed download's `receivedBytes` to equal its size.
- **What actually happened:** It kept the value from the last throttled progress event (0 for a 29-byte file), in `app.downloads` and in the popup.
- **How it was resolved:** Product bug, fixed: the completion event now carries the final byte counts.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-189 / US-2081 · Claude (run)
- **Area:** screen (downloads popup)
- **What the agent expected:** A click on the popup's Cancel button to cancel a running download.
- **What actually happened:** Nothing happened: the popup rebuilt every row on each progress event (every 500 ms), so the button under the pointer was replaced between press and release. A user's click could be lost the same way.
- **How it was resolved:** Product bug, fixed: rows update their progress in place and are rebuilt only when an entry's status changes.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-189 / US-2081 · Claude (run)
- **Area:** call path (`downloads`) / test isolation
- **What the agent expected:** That the downloads popup shows only the test's own download.
- **What actually happened:** The download list is app-wide; finished entries from earlier tests added more `downloads-open` buttons and the click failed as ambiguous (3 visible matches).
- **How it was resolved:** Each test calls `downloads.clearCompleted()` at its start.
- **Suggested improvement:** Mention in `web-app-tests.md` that download history is shared across tests in one app run.

### 2026-11-18 · EPIC-189 / US-2080 · Codex Luna (plan) / Claude (epic)
- **Area:** guide editors/browser (bookmarks)
- **What the agent expected:** From the epic checklist, that the star button adds and removes a bookmark.
- **What actually happened:** The star opens Add Bookmark, or Edit Bookmark when the URL is already saved; removal is the Delete item in the bookmark row's context menu. The guide names the star only as "Add Bookmark" and describes neither the edit nor the delete path. Claude's epic text was the wrong guess.
- **How it was resolved:** Plan corrected in review; the test covers add, edit and delete through the row menu.
- **Suggested improvement:** Describe the star's add/edit behavior and the drawer row menu in `editors/browser/index.md`.

### 2026-11-18 · EPIC-189 / US-2080 · Codex Luna (plan)
- **Area:** call path (`ctx.openBrowser`)
- **What the agent expected:** That `ctx.openBrowser()` gives the new page's id, needed for `pages.showPage` and `pages[id]`.
- **What actually happened:** It returns only the editor handle; the plans diffed `pages.all` before and after to find the id.
- **How it was resolved:** A shared helper (`tests/browser/helpers.mjs` `openBrowserPage`) returns `{ id, editor }`.
- **Suggested improvement:** Expose the page id on the returned handle (`editor.pageId`) or return `{ id, editor }`.

### 2026-11-18 · EPIC-189 / US-2080 · Codex Luna (plan)
- **Area:** guide editors/browser / dialogs
- **What the agent expected:** A documented locator and sequence for bookmark rows in the drawer and for the Add/Edit Bookmark dialog.
- **What actually happened:** Neither guide shows them; the rows and the `dialogs/edit-link` adapter were traced through the Link editor source.
- **How it was resolved:** Found in source.
- **Suggested improvement:** Add a bookmarks recipe to `editors/browser/layout.md` (star, dialog fields, drawer rows, row menu).

### 2026-11-18 · EPIC-189 / US-2080 · Claude (run)
- **Area:** app object / dialogs
- **What the agent expected:** `pages.showPage(id)` (through the stand-in) to work while the Edit Bookmark dialog was open, before typing into it.
- **What actually happened:** The call returned the dialog's attention and the stand-in rejected it.
- **How it was resolved:** The test drops the activation while the modal is open; `window.screen` reaches the dialog anyway.
- **Suggested improvement:** Note next to the dialog example in `web-app-tests.md` that every stand-in call fails while a dialog is open; use `ctx.call(..., { dialog: true })` until it closes.

### 2026-11-18 · EPIC-189 / US-2080 · Claude (run)
- **Area:** screen (inactive pages)
- **What the agent expected:** `document.querySelector('[data-name="bookmarks-drawer-root"]')` from `window.screen.evaluate` to return the active page's drawer.
- **What actually happened:** Inactive pages stay mounted, so it returned the other browser page's drawer. Recurrence of the inactive-page DOM trap (`persephone-mcp-verification-gotchas`).
- **How it was resolved:** Tests pick the element with an `offsetParent`.
- **Suggested improvement:** Say in the `window.screen.evaluate` `$help` that the DOM holds every open page and only the active one is visible.

### 2026-11-18 · EPIC-189 / US-2080 · Claude (run)
- **Area:** screen (bookmarks drawer)
- **What the agent expected:** `text="<bookmark title>"` to address the bookmark row.
- **What actually happened:** The title shows twice (the Collections tree lists links, and the list row), so the click was ambiguous; with `nth: 0` the right-click hit the tree row, whose menu (`edit-link`, `copy-href`) has no Delete.
- **How it was resolved:** The test right-clicks `[data-name="link-row-wrapper"]`.
- **Suggested improvement:** Document that the drawer's Collections tree also shows links, and name its rows.

### 2026-11-18 · EPIC-189 / US-2080 · Codex Luna (implementation)
- **Area:** other (dead code)
- **What the agent expected:** That the bookmarks drawer closes after a bookmark opens, as `BrowserBookmarksModel.handleBookmarkLinkClick` does.
- **What actually happened:** That method has no callers since EPIC-023; the drawer opens links through the Link editor's embedded path and stays open.
- **How it was resolved:** Assertion dropped (no documented contract).
- **Suggested improvement:** Remove `handleBookmarkLinkClick`, or wire it if the drawer should close.

### 2026-11-18 · EPIC-189 / US-2080 · Claude (run)
- **Area:** other (Link editor panels)
- **What the agent expected:** After a bookmark is deleted, the drawer no longer shows it.
- **What actually happened:** The list showed "No links yet", but the Hostnames list kept "127.0.0.1 1" and the Collections tree kept the deleted link.
- **How it was resolved:** Product bug, partly fixed: the Tags and Hostnames lists now refresh on every change (`LinkFilterNavigationPanelView`). The Collections tree is still stale; the test stays failing (open item).
- **Suggested improvement:** Fix the category tree refresh after a link is deleted.

### 2026-11-18 · EPIC-189 / US-2082 · Codex Luna (plan)
- **Area:** $help (browser facade `elements`)
- **What the agent expected:** `url-site-permissions` and `browser-permission-prompt` in the browser facade's `elements`, since the layout guide lists them.
- **What actually happened:** `BROWSER_ELEMENTS` omits both (and the prompt's `permission-allow`, `permission-block`, `permission-origin`); they were traced in the view source.
- **How it was resolved:** Tests use those `data-name`s through `window.screen`.
- **Suggested improvement:** Add them to `BROWSER_ELEMENTS` so `elements` matches the guide.

### 2026-11-18 · EPIC-189 / US-2082 · Codex Luna (implementation) / Claude (run)
- **Area:** browser (`editor.waitFor`)
- **What the agent expected:** `waitFor({ selector: "#result", text: "granted" })` to wait for that text in that element.
- **What actually happened:** "Expected exactly one of 'selector', 'text', 'textGone', or 'time'." The options are exclusive, which `agents/browser.md` does not say.
- **How it was resolved:** `waitFor({ text: "granted" })`.
- **Suggested improvement:** State in the `waitFor` `$help` and the Waits table that exactly one condition is allowed, and how to wait for text inside one element.

### 2026-11-18 · EPIC-189 / US-2082 · Codex Luna (implementation) / Claude (run)
- **Area:** screen (site permissions popover)
- **What the agent expected:** The "Ask" hint inside the permission's switch button, and still visible after Allow.
- **What actually happened:** The hint is a sibling of the switch inside `[data-part="permission-row"]`, and a saved Allow or Block hides it; the plan's selector found nothing, and the Allow expectation was wrong.
- **How it was resolved:** Tests read the hint from the row and expect it hidden after a choice.
- **Suggested improvement:** Describe the row structure and the Ask hint in `editors/browser/layout.md`.

### 2026-11-18 · EPIC-189 / US-2082 · Claude (run)
- **Area:** browser (pop-ups and inner tabs)
- **What the agent expected:** To click the fixture page again after a burst of `window.open` calls.
- **What actually happened:** Each allowed pop-up opens as a new inner tab and becomes the active tab, so `editor.click("#single")` looked in the pop-up tab ("Element not found").
- **How it was resolved:** The test switches back to the fixture tab with `switchTab` before each click.
- **Suggested improvement:** Say in `agents/browser.md` that a tab-disposition pop-up becomes the active tab and page actions follow it.

### 2026-11-18 · EPIC-189 / US-2079 · Codex Luna (plan)
- **Area:** guide editors/browser (layout)
- **What the agent expected:** Selectors for the tab panel's `+` button and the page zoom presets in the layout guide.
- **What actually happened:** Only `tabs-panel-host` and `toolbar-page-zoom` are listed; `[data-add-tab]` and `zoom-preset-<percent>` were found in source.
- **How it was resolved:** Found in source; the tests passed.
- **Suggested improvement:** List both in `editors/browser/layout.md`.

### 2026-11-18 · EPIC-189 / US-2079 · Claude (run)
- **Area:** browser (`pressKey`)
- **What the agent expected:** `editor.pressKey("Control+=")` with focus in the page to zoom the page, as the guide says the shortcut does.
- **What actually happened:** Automation key input reaches the page (it saw `keydown` with `ctrlKey`) but not the guest's `before-input-event` handler, so Persephone's browser shortcuts (`Ctrl+=`, `Ctrl+-`, `Ctrl+0`, `Ctrl+R`, `F5`, `F12`) never run.
- **How it was resolved:** Call gap recorded: the keyboard zoom test was dropped (uncovered), and `agents/browser.md` now says these shortcuts do not run from `pressKey`.
- **Suggested improvement:** Route automation key input through the same shortcut handler, or offer `editor.zoom` / `setZoom` on the facade.

### 2026-11-18 · EPIC-189 / US-2079 · Claude (run)
- **Area:** app object
- **What the agent expected:** `window.screen.evaluate("... getAttribute('aria-expanded')")` to return the string `"false"`.
- **What actually happened:** It came back as boolean `false` and the wait timed out. Recurrence of the EPIC-187 / US-2066 JSON-parsed string entry; it hit two more tests here (reload counter `1` versus `"1"`).
- **How it was resolved:** Tests compare `String(value)` or numbers.
- **Suggested improvement:** As in the earlier entry; three epics in a row now.

### 2026-11-18 · EPIC-189 / US-2079 · Claude (run)
- **Area:** other (session file)
- **What the agent expected:** Browser tab state at `openFiles0.json` `pages[].state.tabs`.
- **What actually happened:** Schema 4 keeps it at `pages[].editors[].state.tabs`; the wait never matched.
- **How it was resolved:** Test reads the editors array.
- **Suggested improvement:** None; tests should prefer restoring and reading the live page over parsing the session file.

### 2026-11-18 · EPIC-189 / US-2078 · Codex Luna (plan)
- **Area:** guide editors/browser (URL bar)
- **What the agent expected:** From the guide, that typing in the URL bar filters the visited-page history.
- **What actually happened:** Focusing lists the tab's visited pages; once you type, it lists earlier search queries that match. The plan flagged an app bug.
- **How it was resolved:** Guide sentence corrected; filtering search queries is uncovered (recording a search needs the internet).
- **Suggested improvement:** None beyond the guide fix.

### 2026-11-18 · EPIC-189 / US-2078 · Codex Luna (plan)
- **Area:** call path (`pages.openUrlInBrowserTab`)
- **What the agent expected:** A new Persephone page for each `openUrlInBrowserTab` call.
- **What actually happened:** With a regular browser page active it adds an inner tab to that page and returns its id; the `$help` does not say so.
- **How it was resolved:** Found in `browser-pages.ts`; the test asserts the reuse.
- **Suggested improvement:** Say "reuses the active browser page as a new inner tab" in the `$help`.

### 2026-11-18 · EPIC-189 / US-2078 · Codex Luna (implementation) / Claude (run)
- **Area:** browser / screen (toolbar state)
- **What the agent expected:** To read Back/Forward as disabled on a page just opened by `openBrowser`, and the Reload/Stop label from the button's `title`.
- **What actually happened:** A page opened by `openBrowser` starts on a blank tab and then navigates, so Back is enabled. Toolbar icon buttons have no `title` attribute or accessible name; their label is a hover tooltip, so snapshots list them as unnamed `button`s.
- **How it was resolved:** The no-history case uses a fresh `addTab(url)` tab; the Stop label is read from the tooltip after `hover`.
- **Suggested improvement:** Give `IconButtonView` an `aria-label` from its `title`, so snapshots name toolbar buttons.

### 2026-11-18 · EPIC-189 / US-2078 · Claude (run)
- **Area:** screen / menus
- **What the agent expected:** The search-engine chip's menu under `menus[0]`.
- **What actually happened:** It is a UIKit `openMenu` popover (`search-engine-menu`), not an application popup menu, so `menus` was empty. Which menus appear in `menus` is not documented.
- **How it was resolved:** The test clicks the engine inside `[data-name="search-engine-menu"]` with `window.screen`.
- **Suggested improvement:** Document in the `menus` `$help` which menus it lists, or list UIKit menus there too.

### 2026-11-18 · EPIC-190 / US-2085 · Claude (run)
- **Area:** screen / browser (reading list text)
- **What the agent expected:** That the bookmarks drawer's `textContent` (read with `window.screen.evaluate`) shows what the Collections tree displays.
- **What actually happened:** Virtualized trees and lists keep recycled rows attached but hidden, so `textContent` still contained a deleted bookmark after the tree had redrawn. EPIC-189 recorded this as an app bug ("the Collections tree keeps a deleted link") and left the test failing.
- **How it was resolved:** Not an app bug. The test reads `innerText`, which skips hidden rows; the EPIC-189 open item is closed.
- **Suggested improvement:** Say in `agents/browser.md` and the screens guide that virtualized lists keep hidden pooled rows, so read `innerText` or a snapshot, never `textContent`.

### 2026-11-18 · EPIC-190 / US-2086 · Claude (run)
- **Area:** call path (`pages[i].editor`)
- **What the agent expected:** `getText`, `getValue`, `getAttribute`, `getHtml` and `exists` on a browser page, as the browser guide's host table and the editor's own `$help` ("read a value with getValue()") say.
- **What actually happened:** All five failed with `"getValue" is not a member of BrowserEditor`. They existed on the script facade but were missing from the call-tree describe table.
- **How it was resolved:** Product bug fixed: the five members are in `BROWSER_EDITOR_MEMBERS`.
- **Suggested improvement:** A check that every facade method the guides name is a describe-table member.

### 2026-11-18 · EPIC-190 / US-2086 · Codex Luna (plan) / Claude (run)
- **Area:** browser (`keyDown` / `pressKey`)
- **What the agent expected:** `keyDown("Shift")`, `pressKey("b")`, `keyUp("Shift")` to type "B", as `$help` says keyDown/keyUp keep modifier state across calls.
- **What actually happened:** The page saw `b` without `shiftKey`. Held keys were stored per `CdpSession` object, and the browser target creates a new one for every operation.
- **How it was resolved:** Product bug fixed: held keys are keyed by the target's CDP registration key.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-190 / US-2086 · Claude (run)
- **Area:** browser (`type` on a new page)
- **What the agent expected:** `type("#field", "kept")` right after `ctx.openBrowser` to fill the page field.
- **What actually happened:** About one run in six the text went into Persephone's URL bar: the trusted click focused the field inside the page, but the app window's focus stayed on the new tab's URL bar.
- **How it was resolved:** Product bug fixed: a trusted click (and a `pressKey` without `target`) focuses the page's webview first, as a real click does.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-190 / US-2086 · Codex Luna (plan)
- **Area:** $help (`select`)
- **What the agent expected:** One answer to whether `select()` hit-tests the pointer.
- **What actually happened:** The guide and `automation/forms.ts` say it does not; the call-tree `select` summary and the editor `$help` said it does.
- **How it was resolved:** `$help` and the summary corrected to the source behavior.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-190 / US-2086 · Codex Luna (implementation) / Claude (run)
- **Area:** guide agents/browser (`force`)
- **What the agent expected:** `click(covered, { force: true })` to activate the covered element.
- **What actually happened:** `force` skips the actionability checks, but the trusted click is still dispatched at the element's coordinates, so the covering element receives it (Playwright behaves the same).
- **How it was resolved:** The test asserts the forced click resolves and the cover receives it.
- **Suggested improvement:** Add "the click still lands on whatever is on top at that point" to the `force` sentence.

### 2026-11-18 · EPIC-190 / US-2087 · Codex Luna (plan)
- **Area:** call path (`waitForURL` / `waitForResponse`)
- **What the agent expected:** To pass a RegExp to `waitForURL` / `waitForResponse`, as the guide's example does.
- **What actually happened:** A `call` (and the test stand-in) carries only JSON, so no RegExp can be passed; the RegExp overloads were unreachable for agents.
- **How it was resolved:** Call gap closed: both accept `{ regex, flags? }`; the browser guide shows it. Covered by the observe tests.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-190 / US-2087 · Codex Luna (plan, implementation)
- **Area:** $help (`networkRequests`)
- **What the agent expected:** The member signature to list `includeBodies` and `maxBodyBytes`, as the guide and facade do.
- **What actually happened:** The shared automation member listed only `tabId`; the plan routed the call through `ctx.call` for nothing (the stand-in accepts the options).
- **How it was resolved:** Signature and summary updated.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-190 / US-2087 · Codex Luna (plan, implementation)
- **Area:** other (test context)
- **What the agent expected:** To assert a browser `screenshot()` result's shape from a test.
- **What actually happened:** `ctx.call` decodes text only and rejects image blocks; the test context has no image result helper.
- **How it was resolved:** Screenshots stay uncovered in the suite.
- **Suggested improvement:** An image-returning context helper, or a `screenshot({ path })` option that saves to a file.

### 2026-11-18 · EPIC-190 / US-2087 · Claude (run)
- **Area:** browser (JavaScript dialogs)
- **What the agent expected:** A `prompt()` dialog under the `manual` policy, answered with `handleDialog(true, "text")`, as the `promptText` parameter suggests.
- **What actually happened:** `window.prompt()` throws in Electron guest pages, so no dialog is ever raised and the wait timed out.
- **How it was resolved:** The guide now says `prompt()` is unavailable; the manual-policy test uses `confirm`; `promptText` is uncovered.
- **Suggested improvement:** Mark `promptText` in `$help` as unused in browser pages, or implement a prompt dialog.

### 2026-11-18 · EPIC-190 / US-2087 · Claude (run)
- **Area:** app object
- **What the agent expected:** `evaluate(...)` returning the strings `"false"` / `"true"`, and `getCertificate()` / `hostsChangedSinceTrust` returning `undefined`.
- **What actually happened:** Strings came back as booleans, and `undefined` came back as `null`. Recurrence of the EPIC-187 / US-2066 JSON-parsed string entry (fourth epic in a row), now with `undefined` becoming `null` too.
- **How it was resolved:** Tests compare booleans and accept `null`.
- **Suggested improvement:** Say in `web-app-tests.md` that `undefined` crosses the boundary as `null`.

### 2026-11-18 · EPIC-190 / US-2087 · Codex Luna (implementation)
- **Area:** other (test context)
- **What the agent expected:** `ctx.expect(x).toBeLessThanOrEqual(n)`.
- **What actually happened:** `ctx.expect` has only `toBe`, `toEqual`, `toContain` and `toBeTruthy`; the guide lists them, but the agent guessed Jest's API.
- **How it was resolved:** `ctx.expect(x <= n).toBeTruthy()`.
- **Suggested improvement:** None; the guide is right. Numeric comparisons could be added.

### 2026-11-18 · EPIC-190 / US-2088 · Codex Luna (plan, implementation) / Claude (run)
- **Area:** $describe (page models)
- **What the agent expected:** The editor's `$describe` to include the `app` model's members under `members[i].node.members`.
- **What actually happened:** The `app` entry is `{ name: "app", kind: "property", node: true, ... }`: `node` only says a child node exists. All six WebMCP tests waited for nested members that never appear.
- **How it was resolved:** Tests read `pages[id].editor.app.$describe` once `app` is present.
- **Suggested improvement:** Document `$describe`'s `node: true` flag in the browser guide (the shape is only in the `ai-vision` README).

### 2026-11-18 · EPIC-190 / US-2088 · Codex Luna (plan)
- **Area:** guide agents/browser (page models)
- **What the agent expected:** That a page model always groups WebMCP tools at `app.webmcp`, and a way to read `$describe`'s structure from the browser guide.
- **What actually happened:** Source uses `webmcp_2` when the page's model already has `webmcp`; `$describe`'s shape is documented only in `node_modules/ai-vision/README.md`. A static fixture page also has to hand-write the remote contract because `ai-vision/remote` is not served.
- **How it was resolved:** Fixture kept collision-free; the inline remote follows `BrowserPageRemote.ts`.
- **Suggested improvement:** Mention the collision name and link the `$describe` contract from the guide.

### 2026-11-18 · EPIC-190 / US-2088 · Codex Luna (implementation)
- **Area:** other (test context docs)
- **What the agent expected:** The test guides to list `ctx.httpsUrl()`.
- **What actually happened:** It was added in this epic (US-2083) and was only in `test-setup.mjs`.
- **How it was resolved:** Documented at epic close.
- **Suggested improvement:** None.

### 2026-11-18 · EPIC-190 / US-2089 · Claude (run)
- **Area:** call path (`siteExtensionTrustPrompt`)
- **What the agent expected:** A `hosts` array on the prompt, as the guide says the prompt "shows its id and hosts".
- **What actually happened:** The prompt is `{ status, name, id, host, otherHosts, fetchHosts, note }`: the current page's host plus the others.
- **How it was resolved:** Tests read `host` and `otherHosts`.
- **Suggested improvement:** Give the prompt's field names in `agents/site-extensions.md`.

### 2026-11-18 · EPIC-190 / US-2089 · Claude (run)
- **Area:** app object (`editor.app`)
- **What the agent expected:** `await editor.app` to return the site model's values.
- **What actually happened:** Reading a node returns its description (`{ kind: "SiteExtension" }`); values come from its members (`editor.app.status`). Three tests waited on the wrong read.
- **How it was resolved:** Tests read members.
- **Suggested improvement:** One sentence in `web-app-tests.md`: awaiting a node returns its summary, not an object of its values.

### 2026-11-18 · EPIC-190 / US-2089 · Codex Luna (implementation) / Claude (run)
- **Area:** site extensions (`url` action result)
- **What the agent expected:** A `{ kind: "url" }` action to open a new Persephone page.
- **What actually happened:** With a browser page active it opens as a new inner tab of that page. Recurrence of the EPIC-189 / US-2078 `openUrlInBrowserTab` reuse entry.
- **How it was resolved:** The test checks the editor's tabs.
- **Suggested improvement:** Say where each action result opens in the site-extensions guide.

### 2026-11-18 · EPIC-190 / US-2089 · Codex Luna (plan, implementation)
- **Area:** guide agents/site-extensions
- **What the agent expected:** The guide to name `trustSiteExtension()`'s `changed` status, the Trust bar's selector, and how to observe the end of `siteExtensions.remove()`'s confirmation.
- **What actually happened:** `changed` is mentioned only in prose; `site-extension-trust` and the remove `{ pending: true }` handshake were found in source; `create()` refuses a second extension for a claimed host, so a conflict can only be made by writing a manifest.
- **How it was resolved:** Found in source.
- **Suggested improvement:** A short table of `trustSiteExtension()` results and the remove handshake; list `site-extension-trust` in the browser elements.

### 2026-11-18 · EPIC-190 / US-2089 · Claude (run)
- **Area:** call path (`pages.showPage`)
- **What the agent expected:** `pages.showPage({ id })`.
- **What actually happened:** It takes the id string; the error lists the open ids. Recurrence of the known `showPage` id-string trap.
- **How it was resolved:** The test passes the string.
- **Suggested improvement:** None; the error message was clear.

### 2026-11-18 · EPIC-190 / US-2090 · Codex Luna (plan, implementation) / Claude (run)
- **Area:** browser (Show Resources)
- **What the agent expected:** A `call` member or a `menus[0]` entry for Show Resources, a page titled `<title> — Resources`, and network links whose URL is `curl '<url>'`.
- **What actually happened:** It is reachable only through `toolbar-more` and a UIKit menu (not `menus`); the page is titled `<title> — Resources.link.json`; network links are full cURL commands with `-H` headers.
- **How it was resolved:** The test clicks the menu text, expects the `.link.json` title and matches the cURL prefix.
- **Suggested improvement:** A `showResources()` member on the browser editor; document the result shape.

### 2026-11-18 · EPIC-190 / US-2090 · Codex Luna (plan, implementation)
- **Area:** guide agents/browser (cinema mode)
- **What the agent expected:** Agent guidance for cinema mode.
- **What actually happened:** Only the user guide describes it; that a video attaches after 1 s / 3 s retries (`data-cinema-attached`) and that the button is a `div[title="Cinema Mode"]` were found in preload source.
- **How it was resolved:** Found in source; the tests passed.
- **Suggested improvement:** Two lines in `agents/browser.md`.

### 2026-11-18 · EPIC-190 / US-2090 · Codex Luna (plan)
- **Area:** other (Tor tests)
- **What the agent expected:** That the `tor` requirement tag provides a configured `tor.exe`.
- **What actually happened:** Tags only enable tests; the seeded profile has no `tor.exe-path`. The new network test reads `PERSEPHONE_TEST_TOR_EXE`.
- **How it was resolved:** Recorded in the test and the epic.
- **Suggested improvement:** Document the variable next to `--with tor`.

### 2026-11-18 · EPIC-190 / US-2089 · Claude (run)
- **Area:** site extensions (`url` action result) / settings
- **What the agent expected:** `runSiteAction("url")` (and `app.openRawLink(url)` from a script) to open the URL in a Persephone page.
- **What actually happened:** With the default `link-open-behavior` (`default-browser`) an http(s) URL goes to the OS default browser, so nothing appeared in Persephone and the test waited in vain; the test instance launched the machine's browser on loopback fixture URLs. With `internal-browser`, a URL opened as a new tab of the same browser page made the action report `not-current` although it had opened.
- **How it was resolved:** The suite seed now sets `link-open-behavior` to `internal-browser`. Product bug fixed: an opened result reports `opened`.
- **Suggested improvement:** Say in `agents/site-extensions.md` that a `url` result follows `link-open-behavior`.

### 2026-11-18 · EPIC-190 / US-2086 · Claude (run)
- **Area:** screen (`pressKey` shortcuts)
- **What the agent expected:** `window.screen.pressKey("Control+l")` on a browser page opened at a URL to focus the URL bar, as the EPIC-189 navigation test asserted.
- **What actually happened:** That test passed only because of the late URL-bar focus fixed in this epic: the URL bar already had focus. Ctrl+L is a browser-root shortcut, and keys sent while the webview holds focus reach the page instead.
- **How it was resolved:** The test focuses a browser toolbar control first, as a user who clicked the toolbar would.
- **Suggested improvement:** Say in the browser guide which shortcuts need focus in Persephone's chrome rather than in the page.

### 2026-11-18 · EPIC-191 / US-2091 · Codex Luna (plan)
- **Area:** guide agents/boards (index, testing)
- **What the agent expected:** `boards.createBoard`/`createDemoBoard` to return `{ boardRoot }` and `boards.openBoard` to return `{ opened, pageId, title }`, as the boards hub and testing page said.
- **What actually happened:** Both return the root path as a string; `openBoard` resolves with no value. The page id has to be read from `pages.activePage.id` or found by `editor.boardRoot`.
- **How it was resolved:** Found in `boards.d.ts` and `boards.ts`; Claude corrected both guide pages.
- **Suggested improvement:** None further; consider returning the page id from `openBoard` if agents keep needing it.

### 2026-11-18 · EPIC-191 / US-2091 · Codex Luna (plan)
- **Area:** guide agents/boards/index (starter files)
- **What the agent expected:** The blank starter's `app.js` to have a `boardScript()` helper that calls `persephone.execute()`, as the hub said.
- **What actually happened:** The starter button only shows a local translated result, the manifest has `execute: false`, and `scripts/hello.js` is unused.
- **How it was resolved:** Claude corrected the hub; the test wires the button and grants `execute` itself.
- **Suggested improvement:** None further.

### 2026-11-18 · EPIC-191 / US-2091, US-2093 · Codex Luna (plan)
- **Area:** other (bridge source map)
- **What the agent expected:** The bridge channel types in `src/ipc/board-bridge-channels.ts`, as Claude's brief named it.
- **What actually happened:** That file does not exist; the protocol lives in `src/ipc/board-bridge/` (`port-protocol.ts`, `frame-protocol.ts`).
- **How it was resolved:** Found by search; the brief's path came from a stale note.
- **Suggested improvement:** Name the current bridge protocol files in `key-files.md` next to the shim.

### 2026-11-18 · EPIC-191 / US-2094 · Codex Luna (plan)
- **Area:** call path (`boards.*` services)
- **What the agent expected:** `boards.requestService`, `startService` and `stopService` on the call tree, as on the script `app.boards`.
- **What actually happened:** The `boards` descriptor did not list them, so an agent could not drive a board service over `call`.
- **How it was resolved:** Call gap closed: Claude added the three members to the `boards` namespace.
- **Suggested improvement:** Done.

### 2026-11-18 · EPIC-191 / US-2094 · Codex Luna (plan) / Claude (run)
- **Area:** call path (`pages.openFile` on a folder) / guide agents/boards/folder-editor
- **What the agent expected:** `pages.openFile(folderPath)` to open the folder in the board that claims it.
- **What actually happened:** It opens an editorless workspace page rooted at the folder (`editor: null`, `workspaceFolder`). The claim applies when the folder is opened as page content, e.g. by clicking it in the Explorer.
- **How it was resolved:** The test opens the parent as a workspace and clicks the folder row.
- **Suggested improvement:** One line in `folder-editor.md`: how an agent opens a claimed folder, and that `pages.openFile(folder)` makes a workspace page.

### 2026-11-18 · EPIC-191 / US-2094 · Claude (run)
- **Area:** call path (board editor `id`)
- **What the agent expected:** A board that claims a folder to show `editor.id === "board-view"`.
- **What actually happened:** A board opened as the editor of a file or folder reports `board-editor:<root>`; `board-view` is only the board's own page.
- **How it was resolved:** Test expectation corrected.
- **Suggested improvement:** Say so in `folder-editor.md` beside the claim description.

### 2026-11-18 · EPIC-191 / US-2091 · Claude (run)
- **Area:** app object (`ctx.waitFor` on a dialog path)
- **What the agent expected:** `ctx.waitFor("dialogs[0].title", ...)` to poll a dialog's title.
- **What actually happened:** A path wait cannot pass `{ dialog: true }`, so every poll failed with "unexpected attention". Recurrence of the EPIC-187/188 dialog call-option entries.
- **How it was resolved:** `waitForBoardDialog` in `tests/boards/helpers.mjs` polls with `ctx.call(..., { dialog: true })`.
- **Suggested improvement:** Let `ctx.waitFor` take call options, or show the callback pattern in `web-app-tests.md`.

### 2026-11-18 · EPIC-191 / US-2094 · Claude (run)
- **Area:** call path (`editorSwitches.options`)
- **What the agent expected:** `editorSwitches.options` to be a list of editor id strings (`toContain("monaco")`).
- **What actually happened:** It is a list of `{ id, label, title }` objects.
- **How it was resolved:** Tests map to ids.
- **Suggested improvement:** State the element shape in the `options` member summary.

### 2026-11-18 · EPIC-191 / US-2091, US-2094 · Claude (run)
- **Area:** board automation (`pages[i].editor` of a board)
- **What the agent expected:** Board automation (`waitFor`, `evaluate`) to work right after `pages.openFile` of a board-claimed file, and `frameReady` to stay true after `boards.renameBoard`.
- **What actually happened:** Until the frame mounts, every automation call fails with "Board frame not ready for CDP (still loading?)", even `waitFor({ selector })`. A rename reloads the frame, so `frameReady` is briefly false.
- **How it was resolved:** Tests wait for `editor.frameReady === true` first.
- **Suggested improvement:** Let board `waitFor` wait for the frame within its timeout, or say in `boards/testing.md` to wait for `frameReady` after opening, renaming or reloading.

### 2026-11-18 · EPIC-191 / US-2091 · Claude (run)
- **Area:** app object (`ctx.waitFor` callbacks)
- **What the agent expected:** A `waitFor` callback that calls `editor.evaluate` during a board reload to be retried.
- **What actually happened:** The call threw while the frame was replaced, and `waitFor` does not retry call errors. Recurrence of the "waitFor retries false predicates, not call errors" entry.
- **How it was resolved:** The callback catches and returns `null`.
- **Suggested improvement:** None beyond the earlier entry.

### 2026-11-18 · EPIC-191 / US-2091 · Codex Luna (plan, implementation) / Claude (run)
- **Area:** $help (`boards.createShortcut`)
- **What the agent expected:** `createShortcut` to return the absolute path string, as the member summary said ("returns its absolute path").
- **What actually happened:** It returns `{ linkPath }` (the hub guide was right; the summary was not).
- **How it was resolved:** Test reads `.linkPath`; Claude corrected the member summary.
- **Suggested improvement:** Done.

### 2026-11-18 · EPIC-191 / US-2091 · Claude (run)
- **Area:** call path (`windows[i]`)
- **What the agent expected:** `windows[i].pages` to be the window's page list.
- **What actually happened:** It is a summary node (`{ kind: "Pages", count, activePageId }`); the list is `windows[i].pages.all`. The `windows[i]` summary also reported `pageCount: 0` for a board window whose `pages.count` was 1. Recurrence of "awaiting a node returns its summary".
- **How it was resolved:** Test reads `windows[i].pages.all`.
- **Suggested improvement:** Make the `windows[i]` summary's `pageCount` agree with `pages.count`.

### 2026-11-18 · EPIC-191 / US-2093 · Codex Luna (implementation) / Claude (run)
- **Area:** board bridge (error shape)
- **What the agent expected:** A denied `persephone.call` to reject with `error.code === "permission-denied"`, as the file APIs do.
- **What actually happened:** The file APIs' errors carry `code`; the `call` denial has only the message `permission-denied: "appScripting" is not enabled in board-manifest.json`.
- **How it was resolved:** Test checks the message prefix.
- **Suggested improvement:** Give every bridge permission error the same `code`, or document the message prefix as the contract in `permissions.md`.

### 2026-11-18 · EPIC-191 / US-2092 · Claude (run)
- **Area:** other (web-app test runner)
- **What the agent expected:** `editor.evaluate("async () => { try { ... } catch (e) { return String(e); } }")` to return the caught error text.
- **What actually happened:** The product test host treated any string result starting with `Error: ` as a failed call, so the step failed with the page's own error text.
- **How it was resolved:** Product bug fixed in `src/test-host/client.ts`: only `isError` replies fail a step.
- **Suggested improvement:** Done.

### 2026-11-18 · EPIC-191 / US-2092 · Codex Luna (plan)
- **Area:** guide agents/boards/permissions (permission change dialog)
- **What the agent expected:** A Decline button on the permissions-changed dialog that keeps the old grants.
- **What actually happened:** It offers `Unregister board` and `Accept`; `cancel()` dismisses it, keeps the old grants, removes the board from the page, and the next open asks again.
- **How it was resolved:** Found in `trust-board.ts` and `TrustBoardDialog.ts`; tests use `cancel()`.
- **Suggested improvement:** Describe the dismiss path in `permissions.md`.

### 2026-11-18 · EPIC-191 / US-2092 · Codex Luna (plan)
- **Area:** guide agents/boards/permissions (what a flag gates)
- **What the agent expected:** Every permission flag to make the matching bridge call reject.
- **What actually happened:** `notifications`, `clipboardRead` and the device flags are iframe feature policies, `notify()` and clipboard writes are ungated, and a denied `openExternal` is blocked and logged to `ui.log` while `openRawLink` still resolves.
- **How it was resolved:** Only the rejecting gates are tested; the rest is listed as uncovered.
- **Suggested improvement:** A table in `permissions.md`: flag, what it gates, and how a denial shows (rejection, feature policy, log line).

### 2026-11-18 · EPIC-191 / US-2092 · Codex Luna (plan) / Claude (run)
- **Area:** call path (Board Info)
- **What the agent expected:** A `boards.*` or board editor member that opens Board Info, and `properties.manifestVersion` to be the schema version.
- **What actually happened:** Board Info opens only from the board toolbar's UIKit menu (`board-toolbar-more` → Board properties); `manifestVersion` is the manifest's own `version` string.
- **How it was resolved:** The test clicks the menu with `window.screen`; the expectation was corrected to `"1.2.3"`.
- **Suggested improvement:** A `showInfo()` member on the board editor; say in the Board Info `$help` that `manifestVersion` is the board's `version`.

### 2026-11-18 · EPIC-191 / US-2093 · Codex Luna (plan)
- **Area:** guide agents/boards/settings
- **What the agent expected:** A call-tree member to set or reset a board's declared setting.
- **What actually happened:** Board settings are written only through the Settings page section; the bridge has `settings.get` and `onChange` only.
- **How it was resolved:** Tests drive the Settings page UI.
- **Suggested improvement:** Say so in `settings.md`, with the section's `data-name` (`settings-section-board-<namespace>`).

### 2026-11-18 · EPIC-191 / US-2093 · Codex Luna (plan)
- **Area:** app object (`version`)
- **What the agent expected:** `persephone.version` in a board to equal the app version.
- **What actually happened:** It is `BOARD_BRIDGE_VERSION` (1.58.0); `ctx.app.version` is the product version.
- **How it was resolved:** The test compares to the bridge constant.
- **Suggested improvement:** None; the bridge guide says it, but a one-line contrast would help.

### 2026-11-18 · EPIC-191 / US-2091 · Codex Luna (implementation)
- **Area:** call path (`boards.list()` optional fields)
- **What the agent expected:** Absent optional listing fields (`installed`, `service`, `deprecationNote`) to arrive as `null`.
- **What actually happened:** They are omitted from the object, not `null`.
- **How it was resolved:** Checked with `Object.hasOwn`.
- **Suggested improvement:** Note in `web-app-tests.md` that an `undefined` property is dropped from objects, while a bare `undefined` result arrives as `null`.

### 2026-11-18 · EPIC-191 / US-2091 · Claude (run)
- **Area:** board automation (during a board reload)
- **What the agent expected:** After accepting the permissions-changed dialog (which reloads the board), `editor.evaluate` and `editor.reload()` to wait for the new frame or fail fast.
- **What actually happened:** `reload()` rejects at once with "Board frame not ready for CDP (still loading?)" while the accept-triggered load runs, and an `evaluate` issued while the old frame is torn down can block for the caller's whole 15 s wait, so a polling `waitFor` gets one poll. Intermittent; seen only in full runs.
- **How it was resolved:** The test polls `reload()` until it reports `frameReady: true`, then reads the frame.
- **Suggested improvement:** Make board automation wait (bounded) for the frame being loaded instead of blocking or rejecting; document the pattern in `boards/testing.md` meanwhile.

### 2026-11-18 · EPIC-192 / US-2097, US-2098 · Codex Luna (implementation) / Claude (run)
- **Area:** $help (capability `open` methods)
- **What the agent expected:** `capabilities["diagram.edit"].open(...)` to return what its `$help` "Returns:" line said: `{ status, imageOnly }`.
- **What actually happened:** The call returns the envelope `{ pageId, result: { status, imageOnly } }`. The guide (`capabilities/client-and-wire.md`) documents the envelope, but `$help` printed only the manifest's `returns`, which describes `result`.
- **How it was resolved:** Product fix: the `Returns:` line of an `open` method now shows `{ pageId?: string; result: … }`. The tests read `result.result.*` and `result.pageId`.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-192 / US-2098 · Codex Luna (implementation)
- **Area:** call path (`capabilities`)
- **What the agent expected:** `capabilities.invoke(id, payload, { version })`, the script API from `capabilities.d.ts`, to exist on the call tree.
- **What actually happened:** The call tree has no `invoke`; a capability is a child node with its methods: `capabilities["http.request.open"].open(payload)`.
- **How it was resolved:** Test corrected after the run.
- **Suggested improvement:** Recurrence of the EPIC-187 / US-2066 entry (`ctx.app` is the call-tree root, not the script `IApp`). The capabilities guide could show the call-tree form next to the script form.

### 2026-11-18 · EPIC-192 / US-2098 · Codex Luna (plan and implementation)
- **Area:** guide boards/custom-editors, REST Client board guide
- **What the agent expected:** Opening a plain `.json` file whose content matches the REST Client `contentMasks` to open the REST Client editor.
- **What actually happened:** A content match only adds the board to the page's editor switch (`custom-editors.md`, `contentMasks` row); the file opens in the text editor. The REST Client board guide reads as if the content decides the editor.
- **How it was resolved:** Test rewritten: open, find the `REST Client` option in `editorSwitches.options`, switch to it.
- **Suggested improvement:** Say in the REST Client board guide that matching content is offered in the editor switch, not opened directly.

### 2026-11-18 · EPIC-192 / US-2097 · Claude (run)
- **Area:** app object (`pages[id].editor` after a switch)
- **What the agent expected:** `ctx.app.pages[id].editor.boardRoot`, read through a stand-in captured while the board was the editor, to keep working after `editorSwitches.switchTo("monaco")`.
- **What actually happened:** The stand-in is a path, re-resolved on each read; after the switch `pages[id].editor` is the TextEditor and `boardRoot` is not a member.
- **How it was resolved:** Test corrected: read `boardRoot` before switching.
- **Suggested improvement:** One line in `web-app-tests.md`: a stand-in names a path, not an object; after an editor switch the same path reaches the new editor.

### 2026-11-18 · EPIC-192 / US-2097 · Codex Luna (implementation)
- **Area:** app object (value shapes)
- **What the agent expected:** `await ctx.app.pages[id].content` of an `.excalidraw` page to be the JSON text.
- **What actually happened:** The stand-in JSON-parsed the text into an object, so `JSON.parse` failed with "[object Object] is not valid JSON".
- **How it was resolved:** Test corrected to `ctx.callText(`pages[…].content`)`.
- **Suggested improvement:** Recurrence of the value-shape entries (JSON-looking strings are parsed across `call`); the brief warned about it and the plan still read `content` through the stand-in.

### 2026-11-18 · EPIC-192 / US-2097, US-2098 · Codex Luna (implementation) / Claude (run)
- **Area:** call path (`pages.closePage`) / runner cleanup
- **What the agent expected:** `pages.closePage(id)` to close a page opened by a capability (`image.edit`, `diagram.edit`, `http.request.open`) or an edited drawing.
- **What actually happened:** Those pages are untitled or modified, so closing raises "Unsaved Changes"; the test's own close left the dialog open and the runner failed the test for it.
- **How it was resolved:** Tests leave unsaved pages to the runner's per-test cleanup, which answers Don't Save without failing the test.
- **Suggested improvement:** Say in `web-app-tests.md` that unsaved pages should be left to cleanup, or add a discard option to `pages.closePage`.

### 2026-11-18 · EPIC-192 / US-2097, US-2098 · Codex Luna (plan)
- **Area:** call path (board content-host save)
- **What the agent expected:** A save member on a board content-host page (`pages[id].editor` of an `.excalidraw` or `.rest.json` page), like the text editor's `saveFile()`.
- **What actually happened:** The board editor facade has no save member; the only call path is `editorSwitches.switchTo("monaco")` then `pages[id].editor.saveFile()`.
- **How it was resolved:** Tests switch to Monaco to save.
- **Suggested improvement:** A page-level `save()` member, or `saveFile()` on the board content-host facade.

### 2026-11-18 · EPIC-192 / US-2097, US-2098 · Codex Luna (plan and implementation)
- **Area:** guide editors/draw, REST Client board guide
- **What the agent expected:** The guides to name the board's remote model path and when it is ready.
- **What actually happened:** The model is `pages[id].editor.app` (found in `BoardEditorFacade` and the board's `index.html`); it registers some time after `frameReady`, so a read right after the frame is ready can fail.
- **How it was resolved:** Tests poll the model with a try/catch callback until it answers.
- **Suggested improvement:** Name `pages[id].editor.app` and its main members in `draw.md`, and say in `boards/testing.md` to poll `editor.app` after `frameReady`.

### 2026-11-18 · EPIC-192 / US-2097, US-2098 · Codex Luna (plan)
- **Area:** call path (`boards.list()` and bundled boards)
- **What the agent expected:** Bundled boards (Excalidraw, REST Client) to appear in `boards.list()` with `trusted: true`, so a test can find their root.
- **What actually happened:** `boards.list()` lists trusted, installed and open boards; a bundled board is allowed without user trust and is neither listed nor `trusted`.
- **How it was resolved:** Tests get the root from an opened page (`pages[id].editor.boardRoot`).
- **Suggested improvement:** A `bundled` flag in `boards.list()`, or a sentence in the boards hub on how to find a bundled board's root.

### 2026-11-18 · EPIC-192 / US-2096 · Codex Luna (plan)
- **Area:** call path (Board Info install flow)
- **What the agent expected:** Board Info Download and Register to be facade members.
- **What actually happened:** They are UI buttons only (`board-info-download`, `board-info-register`); the facade exposes snapshots and `setInstallDir`.
- **How it was resolved:** Tests click them with `window.screen.click` after activating the page.
- **Suggested improvement:** Recurrence of the EPIC-191 / US-2092 Board Info entry (no call member for Board Info actions).

### 2026-11-18 · EPIC-192 / US-2096 · Claude (run)
- **Area:** call path (returned board roots)
- **What the agent expected:** `boards.downloadPublished(id, { dir })` to return `${dir}/${id}` as the test built it.
- **What actually happened:** Roots come back in Windows form with backslashes; the test compared against a forward-slash string.
- **How it was resolved:** Test corrected to `path.join(dir, id)`.
- **Suggested improvement:** Recurrence of the EPIC-191 path comparisons (`sameRoot`); say in `boards/testing.md` that roots are OS paths and should be compared normalized.

### 2026-11-18 · EPIC-192 / US-2096 · Claude (run)
- **Area:** call path (`searchPublished` fields)
- **What the agent expected:** `searchPublished()` entries to carry `latestVersion` next to `installedVersion` and `updateAvailable`.
- **What actually happened:** The latest catalog version is `version`; `latestVersion` exists only on `boards.list()[i].installed`.
- **How it was resolved:** Test corrected to `version`.
- **Suggested improvement:** Use one name for the latest catalog version in both results, or say in the `searchPublished` summary that `version` is the latest.

### 2026-11-18 · EPIC-192 / US-2099 · Codex Luna (plan)
- **Area:** board automation (`reload()` during a reload)
- **What the agent expected:** The "Board frame not ready for CDP" rejection of `pages[i].editor.reload()` to come from the reload itself.
- **What actually happened:** It came from the automation pre-flight (`automationBegin`, the pending-dialog check), which needs a ready frame before any host operation runs; reload never needed one.
- **How it was resolved:** Product fix: reload skips the frame pre-flights; frame automation waits up to 5 s for a loading frame; a CDP call whose frame is replaced retries once on the new frame. The EPIC-191 test workaround is gone.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-192 / US-2095 · Codex Luna (plan)
- **Area:** call path (catalog refresh)
- **What the agent expected:** `boards.searchPublished()` to fetch the catalog when the cache is empty.
- **What actually happened:** It honours the 24-hour gate; only `boards.checkPublishedUpdates(true)` forces a fetch. In the test seed the gate is set far in the future, so every catalog test forces it first.
- **How it was resolved:** Each catalog test starts with `checkPublishedUpdates(true)`.
- **Suggested improvement:** Say in `published-boards.md` that `checkPublishedUpdates(true)` is the way to refresh the catalog before a search.

### 2026-11-18 · EPIC-192 / US-2096 · Codex Luna (implementation)
- **Area:** app object (method calls)
- **What the agent expected:** A stand-in method call to start only when awaited, so a pending `installPublished` could not run while the test drives Board Info.
- **What actually happened:** Method calls are sent at once and return a real Promise (`app-proxy.ts` `apply`); property reads are lazy and start on `await`.
- **How it was resolved:** Found in source; the test starts the call, drives the page, then awaits the Promise.
- **Suggested improvement:** Say in `web-app-tests.md` that method calls start immediately and can be awaited later, while property reads start on `await`.

### 2026-11-18 · EPIC-193 / US-2100 · Codex Luna (plan)
- **Area:** published board docs (pdf-viewer)
- **What the agent expected:** The PDF Viewer board's `CLAUDE.md` to describe how it wins `.pdf` files: priority 200 over a built-in PDF editor at 100.
- **What actually happened:** Its manifest says `editorPriority: 100`, and Persephone has no built-in `.pdf` matcher (`editor-matchers.ts`); the board wins only because Monaco's fallback is tier 0. The plan had to trace the editor catalog to be sure which editor opens the file.
- **How it was resolved:** The area helper checks that the opened page is the registered board (`board-editor:` id and normalized `boardRoot`). Recorded as a `persephone-boards` open item in EPIC-193.
- **Suggested improvement:** Fix the board's `CLAUDE.md`; say in `boards/published-boards.md` how a board's `editorPriority` compares with built-in matchers (built-in wins a tie).

### 2026-11-18 · EPIC-193 / US-2100, US-2101, US-2102, US-2103 · Codex Luna (plan)
- **Area:** board model discovery (`pages[id].editor.app`)
- **What the agent expected:** To learn a published board's model members from `$help` or a guide.
- **What actually happened:** With no running app, the members were only in each board's `*-aivision.js` `MEMBERS` list; four plans each re-derived that `ctx.app` is the call-tree root, the script `IApp` is something else, and the board model sits at `pages[id].editor.app` (`BoardEditorFacade.ts`). Font, PE and Certificate viewers have no model and no `guides/` at all, so the plans read `app.js` for DOM selectors.
- **How it was resolved:** Source reading; tests drive the model where it exists and `editor.evaluate` otherwise.
- **Suggested improvement:** One table in `boards/published-boards.md`: which published boards publish `editor.app`, and where their member list lives. Recurrence of the EPIC-187 `ctx.app` entry and the EPIC-192 draw.md model-path entry.

### 2026-11-18 · EPIC-193 / US-2101, US-2103 · Codex Luna (plan)
- **Area:** board model readiness
- **What the agent expected:** `frameReady === true` to mean the board's model and document are ready.
- **What actually happened:** The model registers later and loads its document asynchronously (`isLoaded`, `getStats().tableCount`).
- **How it was resolved:** Every test polls a model member with the call wrapped in try/catch.
- **Suggested improvement:** Recurrence of the EPIC-192 US-2097/US-2098 entry (model registers after `frameReady`). A shared "wait for the board model" helper or a `editor.app` readiness note in `boards/testing.md` would end it.

### 2026-11-18 · EPIC-193 / US-2101 · Codex Luna (plan)
- **Area:** published board model (word-viewer, powerpoint-viewer)
- **What the agent expected:** Word headings as `<h1>`..`<h6>` in the rendered document; one slide index convention in the PowerPoint viewer.
- **What actually happened:** docx-preview renders headings as paragraphs with `docx_headingN` classes (the model reads those); the PowerPoint model is 1-based while its renderer stores a 0-based index.
- **How it was resolved:** Tests read headings through `getMarkdown()` / `getOutline()` and navigate with the 1-based `goToSlide(2)`.
- **Suggested improvement:** Prefer the model over DOM reads in the board guides' examples; state "1-based" next to every slide or page member.

### 2026-11-18 · EPIC-193 / US-2103 · Codex Luna (plan) / Claude (run)
- **Area:** published board model (sqlite-viewer) result shapes
- **What the agent expected:** The guide's "rows" wording to give the result shape; a table entry from `getTables()` to carry `rows`.
- **What actually happened:** `query()` returns `{ columns, rows: [{ row, cells }], rowCount, totalRows, sql }`, found only in source; `getTables()` entries carry `rowCount` (and `unreadable` when a count failed). The test guessed `rows` and failed on the first run.
- **How it was resolved:** Source reading for `query()`; the `getTables()` assertion corrected to `rowCount` after the run.
- **Suggested improvement:** Put one example result for `query()` and `getTables()` in the board's `guides/agent.md`.

### 2026-11-18 · EPIC-193 / US-2103 · Codex Luna (plan)
- **Area:** published board docs (torrent-viewer)
- **What the agent expected:** "Metadata only until you open something" (manifest description, README) to mean opening a `.torrent` makes no network requests, so a trackerless sample could be tested offline.
- **What actually happened:** Opening resolves the torrent through WebTorrent with default options, which start DHT discovery (`scripts/service.mjs:103-112`, `node_modules/webtorrent/index.js:130-158`); "metadata only" means no payload download. The manifest also declares `network: false`, which covers only `persephone.fetch()`, not the board's Node service.
- **How it was resolved:** The board is left uncovered in EPIC-193.
- **Suggested improvement:** The board's README should say that opening joins DHT; an offline "inspect metadata" mode (`dht: false`) would make it testable. `boards/permissions.md` could say plainly that `network: false` does not restrict a `service`.

### 2026-11-18 · EPIC-193 / US-2100 · Claude (review)
- **Area:** board editor id
- **What the agent expected:** The board editor id to equal `board-editor:` plus the root string the test holds.
- **What actually happened:** The registry keeps the root as registered (`custom-editor-registry.ts:66`), which can differ in separators or case from the test's `ctx.fixture` path.
- **How it was resolved:** Plan corrected before implementation: check the `board-editor:` prefix and compare the suffix with a normalized root (`samePublishedRoot`).
- **Suggested improvement:** Recurrence of the EPIC-191 / EPIC-192 path-comparison entries (`sameRoot`).

### 2026-11-18 · EPIC-193 / US-2103 · Claude (run)
- **Area:** board processes after `pages.closePage`
- **What the agent expected:** Closing a board page to end the board's `executeNode` process before the call returns, so the next test can delete and re-copy the board folder.
- **What actually happened:** The process is tree-killed with a fire-and-forget `taskkill` (`command-runner.ts`); for a moment it still holds `lib/vec0.dll` in the sqlite-viewer copy, and the next test's copy failed with EBUSY/EPERM.
- **How it was resolved:** The published-board helper's `rm` retries (`maxRetries`, `retryDelay`).
- **Suggested improvement:** Say in `boards/testing.md` that board processes end shortly after the page closes, not when `closePage` returns.

### 2026-11-18 · EPIC-193 · Claude (run)
- **Area:** screen (`window.screen.click` actionability)
- **What the agent expected:** A trusted click to scroll its target into view, as the `$help` implies by checking actionability.
- **What actually happened:** It scrolled only when the element was outside the window. A button inside the window but clipped by the Settings page's scroll panel failed for 5 s with "covered by <div.panel-root>" — its own ancestor. This was one of the two causes of the intermittent EPIC-185 env-vars test.
- **How it was resolved:** Product fix in `automation/locator.ts`: when the hit element is an ancestor of the target, scroll the target into view and retry.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-193 / US-2101 · Codex Luna (implementation) / Claude (run)
- **Area:** published board model (powerpoint-viewer) load failure
- **What the agent expected:** A minimal OOXML deck (presentation, two slides, layout, master, theme) to render, or the board to report why not.
- **What actually happened:** The board showed "This deck has no slides." and `editor.app.isLoaded` stayed false, with no console message, page error or model member saying why. The vendored pptx-preview swallows its parse errors: it needs repeated line styles in the theme and `p:defaultTextStyle` in `presentation.xml`, and finds slides from content-type overrides sorted by file name, not from `p:sldIdLst`.
- **How it was resolved:** Claude opened the sample in a kept-open instance and read the board text; Codex added the missing parts and confirmed two slides by running the vendored parser in Node.
- **Suggested improvement:** The board could expose a load error (`getStats().error` or a console warning) instead of an empty deck, so an agent can tell a bad file from an empty one.

### 2026-11-18 · EPIC-194 / US-2104 · Claude (review)
- **Area:** app object (property assignment)
- **What the agent expected:** That `ctx.app.pages[id].editor.app.searchText = "…"` sets a writable board-model property, as the model's `$help` marks `searchText` `writable`.
- **What actually happened:** The stand-in had no `set` trap, so the assignment only stored a property on the local proxy function and nothing reached the app; the test context had no way to send the `call` tool's `value` field at all.
- **How it was resolved:** Call gap closed: `ctx.set(path, value)` sends an assignment, and assigning through `ctx.app` now throws and names `ctx.set` (`src/test-host/app-proxy.ts`, `context.ts`, `client.ts`; `web-app-tests.md`).
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-194 / US-2104 · Codex Luna (plan)
- **Area:** call path (board content-host save)
- **What the agent expected:** The Todo and Notebook guides ("save the page", "Ctrl+S saves") to name the call path that saves a content-host board page.
- **What actually happened:** Neither names one; the route (`editorSwitches.switchTo("monaco")`, then `editor.saveFile()`) was found only in the REST Client test.
- **How it was resolved:** Plan used the known route; tests passed.
- **Suggested improvement:** Recurrence of the EPIC-192 "board content-host save" entry: a page-level `save()` member would remove the editor switch.

### 2026-11-18 · EPIC-194 / US-2104 · Codex Luna (plan)
- **Area:** published board docs (notebook)
- **What the agent expected:** `notebook/CLAUDE.md` to describe the Categories & Tags secondary view.
- **What actually happened:** It calls `nav.js` a placeholder, while `nav.js` implements the view (rendering, selection, editing).
- **How it was resolved:** Planned from source; the secondary-view test passed.
- **Suggested improvement:** Board owner: update `notebook/CLAUDE.md`.

### 2026-11-18 · EPIC-194 / US-2104, US-2105 · Claude (review)
- **Area:** published board model result shapes
- **What the agent expected:** Model entries such as Todo `lists[0]` to equal `{ name, total, undone }`, and Force Graph `links` entries to equal `{ source, target }`.
- **What actually happened:** Entries read through `call` can carry a `kind` field (`TodoList`, `TodoTag`), so `toEqual` on the whole object would fail.
- **How it was resolved:** Plans corrected before implementation to compare fields one by one.
- **Suggested improvement:** Recurrence of the EPIC-193 "result shapes only in source" entries; `web-app-tests.md` could say that model objects may include `kind`.

### 2026-11-18 · EPIC-194 / US-2105 · Codex Luna (plan)
- **Area:** guide boards/testing
- **What the agent expected:** `boards/testing.md` to show how a test opens a board that has no file type (Theme Editor, Chess, Gem Keep).
- **What actually happened:** It covers the published-sample helper only; the `boards.openBoard` flow came from `tests/boards/helpers.mjs`.
- **How it was resolved:** The area helper `openPublishedBoard` was added.
- **Suggested improvement:** Mention `openPublishedBoard` next to `openPublishedSample` in the testing docs.

### 2026-11-18 · EPIC-194 / US-2105 · Codex Luna (plan)
- **Area:** capability `open` result, published board model result shapes (force-graph, theme-editor)
- **What the agent expected:** The guides to give the shapes of `nodes`, `saveAs`, `rename`, `deleteThemeCore` and a capability `open` result.
- **What actually happened:** Force Graph `nodes` is an indexed collection (`.ids`, lookups), not the file's array; the Theme Editor return values and the `{ pageId?, result }` wrapper were found only in source.
- **How it was resolved:** Source reading; the tests passed.
- **Suggested improvement:** Recurrence of the EPIC-193 "result shapes only in source" entries; one example result per method in each board's `guides/agent.md`.

### 2026-11-18 · EPIC-194 / US-2106 · Claude (review)
- **Area:** published board model values (chess, gem-keep)
- **What the agent expected:** Chess `lastMove.color` to be `"w"` (the engine's code) and Gem Keep's starting gold to be the level file's `gold` (300).
- **What actually happened:** `lastMove()` maps the color to `"white"` (`chess/app.js:98-103`); the gold is multiplied by the default difficulty's factor 0.85, so Green Meadow starts with 255 (`gem-keep/js/game.js:23-27`, `js/data.js:63-66`).
- **How it was resolved:** Plan corrected before implementation; the tests passed.
- **Suggested improvement:** None for the boards; a plan should follow a value through every transform before asserting it.

### 2026-11-18 · EPIC-194 / US-2105 · Claude (run)
- **Area:** call result envelope (`pending` field)
- **What the agent expected:** `pages[id].editor.app.previewStatus` (Theme Editor) to return `{ status, hasPreview, superseded, pending }`.
- **What actually happened:** While `pending` was `true`, every read came back as "Pending: script execution is still in progress." with `{ pending: true }`: `toCallResult` treated any result object with `pending: true` as `script.execute`'s still-running marker. The test client then threw "still pending", and four waits timed out.
- **How it was resolved:** Product bug, fixed in `src/main/mcp/tools/call-tools.ts`: only a result with a string `runId` and `pendingReason` `"running"` or `"dialog"` is the script marker.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-194 / US-2105 · Claude (run)
- **Area:** published board model (theme-editor) `previewStatus`
- **What the agent expected:** `previewStatus.pending` to become `false` once a draft refresh finishes, so tests can wait on it.
- **What actually happened:** It stays `true` forever after the first edit: `queueDraftRefresh` stores the timeout id in `state.previewTimer` and never clears it after the timer fires (`theme-editor/app.js:1283-1312`), and `pending` includes `!!state.previewTimer` (`app.js:1667`).
- **How it was resolved:** Board bug, recorded as an EPIC-194 open item; one test asserts that `pending` settles and stays failing, the others wait on the derived colors or the contrast result instead.
- **Suggested improvement:** Board owner: reset `state.previewTimer = 0` when the timer fires.

### 2026-11-18 · EPIC-194 / US-2105 · Claude (run)
- **Area:** call path (large results)
- **What the agent expected:** `ctx.app.themes.list()` to return the full theme list.
- **What actually happened:** The result is truncated (five of eight themes) and the client throws "truncated without maxLength"; the stand-in cannot pass `maxLength`.
- **How it was resolved:** `ctx.call("themes.list", [], { maxLength: 1000000 })`.
- **Suggested improvement:** Recurrence of the EPIC-188 "truncated without maxLength" entries; `themes.list` could take an option to return ids and names only.

### 2026-11-18 · EPIC-194 / US-2105 · Codex Luna (implementation) / Claude (run)
- **Area:** published board model (theme-editor) after delete
- **What the agent expected:** Cleanup to `revert()` the draft and delete each created theme id, after the test had already called `deleteThemeCore()`.
- **What actually happened:** `revert()` throws "This saved theme was removed. Choose another starting theme." once the draft's source theme is gone, and `themes.delete` throws for an id the test already deleted; both failed otherwise passing tests in cleanup.
- **How it was resolved:** Cleanup reverts first as best effort and deletes only ids still listed.
- **Suggested improvement:** The Theme Editor `$help` could say what `revert` does after its theme was deleted.

### 2026-11-18 · EPIC-194 / US-2106 · Codex Luna (implementation) / Claude (run)
- **Area:** published board DOM (gem-keep)
- **What the agent expected:** `[data-name^="level-"]` to select only the level cards.
- **What actually happened:** It also matched the menu section `data-name="level-menu"`, so the list had four entries.
- **How it was resolved:** Selector scoped to `#level-list`.
- **Suggested improvement:** None; a prefix selector needs a scope.

### 2026-11-18 · EPIC-194 · Claude (plan)
- **Area:** published board docs (translate)
- **What the agent expected:** From the README ("model discovery and downloading may require a network connection"), that opening the board without downloading anything stays offline.
- **What actually happened:** Opening the board opens its management channel, whose snapshot fetches the model registry from `firefox.settings.services.mozilla.com` (`scripts/service.mjs:206-207`, `scripts/translation-assets.mjs:147-172`), and its data root is the user's real `%LOCALAPPDATA%\Persephone\board-data\translate`, not the Persephone profile (`translation-assets.mjs:29-32`).
- **How it was resolved:** Translate left uncovered in EPIC-194.
- **Suggested improvement:** Board owner: say that opening the board contacts the registry; take the data root from the board's storage location so a test profile isolates it.

### 2026-11-18 · EPIC-194 / US-2106 · Codex Luna (plan)
- **Area:** guide boards/index
- **What the agent expected:** An AI Vision models page under `guides/agents/boards/`.
- **What actually happened:** The hub points to `guides/agents/ai-vision.md` instead.
- **How it was resolved:** Used that guide plus board source.
- **Suggested improvement:** None; the link works, but the hub could say the page lives one level up.

### 2026-11-18 · EPIC-194 / US-2104 · Claude (review)
- **Area:** app object (property assignment)
- **What the agent expected:** That `ctx.app.pages[id].editor.app.searchText = "…"` sets a writable board-model property, as the model's `$help` marks `searchText` `writable`.
- **What actually happened:** The stand-in had no `set` trap, so the assignment only stored a property on the local proxy function and nothing reached the app; the test context had no way to send the `call` tool's `value` field at all.
- **How it was resolved:** Call gap closed: `ctx.set(path, value)` sends an assignment, and assigning through `ctx.app` now throws and names `ctx.set` (`src/test-host/app-proxy.ts`, `context.ts`, `client.ts`; `web-app-tests.md`).
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-194 / US-2104 · Codex Luna (plan)
- **Area:** call path (board content-host save)
- **What the agent expected:** The Todo and Notebook guides ("save the page", "Ctrl+S saves") to name the call path that saves a content-host board page.
- **What actually happened:** Neither names one; the route (`editorSwitches.switchTo("monaco")`, then `editor.saveFile()`) was found only in the REST Client test.
- **How it was resolved:** Plan used the known route; tests passed.
- **Suggested improvement:** Recurrence of the EPIC-192 "board content-host save" entry: a page-level `save()` member would remove the editor switch.

### 2026-11-18 · EPIC-194 / US-2104 · Codex Luna (plan)
- **Area:** published board docs (notebook)
- **What the agent expected:** `notebook/CLAUDE.md` to describe the Categories & Tags secondary view.
- **What actually happened:** It calls `nav.js` a placeholder, while `nav.js` implements the view (rendering, selection, editing).
- **How it was resolved:** Planned from source; the secondary-view test passed.
- **Suggested improvement:** Board owner: update `notebook/CLAUDE.md`.

### 2026-11-18 · EPIC-194 / US-2104, US-2105 · Claude (review)
- **Area:** published board model result shapes
- **What the agent expected:** Model entries such as Todo `lists[0]` to equal `{ name, total, undone }`, and Force Graph `links` entries to equal `{ source, target }`.
- **What actually happened:** Entries read through `call` can carry a `kind` field (`TodoList`, `TodoTag`), so `toEqual` on the whole object would fail.
- **How it was resolved:** Plans corrected before implementation to compare fields one by one.
- **Suggested improvement:** Recurrence of the EPIC-193 "result shapes only in source" entries; `web-app-tests.md` could say that model objects may include `kind`.

### 2026-11-18 · EPIC-194 / US-2105 · Codex Luna (plan)
- **Area:** guide boards/testing
- **What the agent expected:** `boards/testing.md` to show how a test opens a board that has no file type (Theme Editor, Chess, Gem Keep).
- **What actually happened:** It covers the published-sample helper only; the `boards.openBoard` flow came from `tests/boards/helpers.mjs`.
- **How it was resolved:** The area helper `openPublishedBoard` was added.
- **Suggested improvement:** Mention `openPublishedBoard` next to `openPublishedSample` in the testing docs.

### 2026-11-18 · EPIC-194 / US-2105 · Codex Luna (plan)
- **Area:** capability `open` result, published board model result shapes (force-graph, theme-editor)
- **What the agent expected:** The guides to give the shapes of `nodes`, `saveAs`, `rename`, `deleteThemeCore` and a capability `open` result.
- **What actually happened:** Force Graph `nodes` is an indexed collection (`.ids`, lookups), not the file's array; the Theme Editor return values and the `{ pageId?, result }` wrapper were found only in source.
- **How it was resolved:** Source reading; the tests passed.
- **Suggested improvement:** Recurrence of the EPIC-193 "result shapes only in source" entries; one example result per method in each board's `guides/agent.md`.

### 2026-11-18 · EPIC-194 / US-2106 · Claude (review)
- **Area:** published board model values (chess, gem-keep)
- **What the agent expected:** Chess `lastMove.color` to be `"w"` (the engine's code) and Gem Keep's starting gold to be the level file's `gold` (300).
- **What actually happened:** `lastMove()` maps the color to `"white"` (`chess/app.js:98-103`); the gold is multiplied by the default difficulty's factor 0.85, so Green Meadow starts with 255 (`gem-keep/js/game.js:23-27`, `js/data.js:63-66`).
- **How it was resolved:** Plan corrected before implementation; the tests passed.
- **Suggested improvement:** None for the boards; a plan should follow a value through every transform before asserting it.

### 2026-11-18 · EPIC-194 / US-2105 · Claude (run)
- **Area:** call result envelope (`pending` field)
- **What the agent expected:** `pages[id].editor.app.previewStatus` (Theme Editor) to return `{ status, hasPreview, superseded, pending }`.
- **What actually happened:** While `pending` was `true`, every read came back as "Pending: script execution is still in progress." with `{ pending: true }`: `toCallResult` treated any result object with `pending: true` as `script.execute`'s still-running marker. The test client then threw "still pending", and four waits timed out.
- **How it was resolved:** Product bug, fixed in `src/main/mcp/tools/call-tools.ts`: only a result with a string `runId` and `pendingReason` `"running"` or `"dialog"` is the script marker.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-194 / US-2105 · Claude (run)
- **Area:** published board model (theme-editor) `previewStatus`
- **What the agent expected:** `previewStatus.pending` to become `false` once a draft refresh finishes, so tests can wait on it.
- **What actually happened:** It stays `true` forever after the first edit: `queueDraftRefresh` stores the timeout id in `state.previewTimer` and never clears it after the timer fires (`theme-editor/app.js:1283-1312`), and `pending` includes `!!state.previewTimer` (`app.js:1667`).
- **How it was resolved:** Board bug, recorded as an EPIC-194 open item; one test asserts that `pending` settles and stays failing, the others wait on the derived colors or the contrast result instead.
- **Suggested improvement:** Board owner: reset `state.previewTimer = 0` when the timer fires.

### 2026-11-18 · EPIC-194 / US-2105 · Claude (run)
- **Area:** call path (large results)
- **What the agent expected:** `ctx.app.themes.list()` to return the full theme list.
- **What actually happened:** The result is truncated (five of eight themes) and the client throws "truncated without maxLength"; the stand-in cannot pass `maxLength`.
- **How it was resolved:** `ctx.call("themes.list", [], { maxLength: 1000000 })`.
- **Suggested improvement:** Recurrence of the EPIC-188 "truncated without maxLength" entries; `themes.list` could take an option to return ids and names only.

### 2026-11-18 · EPIC-194 / US-2105 · Codex Luna (implementation) / Claude (run)
- **Area:** published board model (theme-editor) after delete
- **What the agent expected:** Cleanup to `revert()` the draft and delete each created theme id, after the test had already called `deleteThemeCore()`.
- **What actually happened:** `revert()` throws "This saved theme was removed. Choose another starting theme." once the draft's source theme is gone, and `themes.delete` throws for an id the test already deleted; both failed otherwise passing tests in cleanup.
- **How it was resolved:** Cleanup reverts first as best effort and deletes only ids still listed.
- **Suggested improvement:** The Theme Editor `$help` could say what `revert` does after its theme was deleted.

### 2026-11-18 · EPIC-194 / US-2106 · Codex Luna (implementation) / Claude (run)
- **Area:** published board DOM (gem-keep)
- **What the agent expected:** `[data-name^="level-"]` to select only the level cards.
- **What actually happened:** It also matched the menu section `data-name="level-menu"`, so the list had four entries.
- **How it was resolved:** Selector scoped to `#level-list`.
- **Suggested improvement:** None; a prefix selector needs a scope.

### 2026-11-18 · EPIC-194 · Claude (plan)
- **Area:** published board docs (translate)
- **What the agent expected:** From the README ("model discovery and downloading may require a network connection"), that opening the board without downloading anything stays offline.
- **What actually happened:** Opening the board opens its management channel, whose snapshot fetches the model registry from `firefox.settings.services.mozilla.com` (`scripts/service.mjs:206-207`, `scripts/translation-assets.mjs:147-172`), and its data root is the user's real `%LOCALAPPDATA%\Persephone\board-data\translate`, not the Persephone profile (`translation-assets.mjs:29-32`).
- **How it was resolved:** Translate left uncovered in EPIC-194.
- **Suggested improvement:** Board owner: say that opening the board contacts the registry; take the data root from the board's storage location so a test profile isolates it.

### 2026-11-18 · EPIC-194 / US-2106 · Codex Luna (plan)
- **Area:** guide boards/index
- **What the agent expected:** An AI Vision models page under `guides/agents/boards/`.
- **What actually happened:** The hub points to `guides/agents/ai-vision.md` instead.
- **How it was resolved:** Used that guide plus board source.
- **Suggested improvement:** None; the link works, but the hub could say the page lives one level up.

### 2026-11-18 · EPIC-195 · Claude (plan)
- **Area:** published board docs (claude-agent)
- **What the agent expected:** That an offline subset of Agent Chat (its UI, settings, the "no CLI" error state) could be opened in the test profile.
- **What actually happened:** Opening the board lists sessions on load (`app.js:1617`), which reads the user's real `~/.claude/projects` (`scripts/providers/claude.mjs:290`), resolves the real `claude` and `codex` CLIs from `PATH` (`scripts/claude-executable.mjs:15`, `scripts/providers/codex.mjs:55`) and keeps its data in the real `%LOCALAPPDATA%\Persephone\board-data\claude-agent` (`scripts/service.mjs:31-33,159-161`). The test instance inherits the user's environment.
- **How it was resolved:** claude-agent left uncovered in EPIC-195. Recurrence of the EPIC-194 Translate entry (a board's data root outside the profile).
- **Suggested improvement:** A test-mode environment sandbox for board processes (`USERPROFILE`, `LOCALAPPDATA`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `PATH`), or boards taking their data root from the board storage location.

### 2026-11-18 · EPIC-195 · Claude (plan)
- **Area:** test helper (published-board copy)
- **What the agent expected:** That copying a board from the checkout copies only the board.
- **What actually happened:** `registerPublishedBoard` copied git-ignored runtime files too: every board's `ui.log` and Agent Log Viewer's `cache/summaries.json`, both written from the user's own sessions, so they would have entered the test profile.
- **How it was resolved:** The helper skips `ui.log`, `node_modules/`, `.git/`, `*.zip` and the board's plain `.gitignore` entries (US-2107).
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-195 / US-2107 · Codex Luna (plan)
- **Area:** published board docs (agent-log-viewer)
- **What the agent expected:** The record shapes the viewer accepts in a guide or the board's `CLAUDE.md`.
- **What actually happened:** Neither gives them; they were read from `scripts/parsers/claude-code.mjs`, `codex.mjs` and `session-model.mjs`.
- **How it was resolved:** Doc found elsewhere (source).
- **Suggested improvement:** Board owner: a short "accepted records" note in `CLAUDE.md`. Recurrence of the EPIC-194 "result shapes only in board source" entries.

### 2026-11-18 · EPIC-195 / US-2107 · Codex Luna (plan)
- **Area:** guide boards/folder-editor, boards/files-and-app-access (call gap)
- **What the agent expected:** That a folder matching the board's `folderMasks` could be opened in Agent Log Viewer's session list through `call`.
- **What actually happened:** `folderMasks` only narrows which `.jsonl` files the board claims (`src/shared/board/board-masks.ts:173-183`); `pages.openFile(folder)` opens a workspace. The board's list view opens only through `persephone.openFolderDialog()`, a native dialog an agent can dismiss but not answer.
- **How it was resolved:** Session list, sorting, content search and the daily chart left uncovered.
- **Suggested improvement:** The manifest guide could say plainly that `folderMasks` is not a folder claim. A test-mode answer for native open dialogs would make picker-only views testable.

### 2026-11-18 · EPIC-195 / US-2107 · Codex Luna (plan)
- **Area:** boards.* (call gap)
- **What the agent expected:** A way to set a board setting (`showCost`) from `call` and restore it.
- **What actually happened:** Board settings are read-only for the board, and neither `boards.*` nor the board editor facade has a setting reader or writer.
- **How it was resolved:** The estimated-cost display left uncovered.
- **Suggested improvement:** `boards.settings(root)` get/set, mirroring the Board Info settings form.

### 2026-11-18 · EPIC-195 / US-2107 · Codex Luna (implementation) / Claude (run)
- **Area:** published board DOM (agent-log-viewer)
- **What the agent expected:** The first `.out` in an opened tool block to be the tool result.
- **What actually happened:** It is the tool input; the result is the second `.out` (`app.js:815-826`).
- **How it was resolved:** The test reads every `.out`.
- **Suggested improvement:** None; a board without `data-name`s leaves selectors to source reading.

### 2026-11-18 · EPIC-195 / US-2107 · Claude (run)
- **Area:** board automation `evaluate`
- **What the agent expected:** `join('\n')` inside an expression string to stay a two-character escape.
- **What actually happened:** The expression was a JS double-quoted literal, so `\n` became a real newline inside a single-quoted string in the page, a syntax error. The failure line named only the `evaluate` call.
- **How it was resolved:** `join(' ')`.
- **Suggested improvement:** `evaluate` errors could include the page's SyntaxError message.

### 2026-11-18 · EPIC-195 / US-2108 · Codex Luna (plan)
- **Area:** published board docs (aivision-explorer)
- **What the agent expected:** The board's `CLAUDE.md` to match the board.
- **What actually happened:** It quotes version `1.0.5` / `minAppVersion` `5.0.3` (`CLAUDE.md:50`; the manifest says `1.1.0` / `5.0.10`), and its Run & test section suggests inspecting `editor.app`, which this board does not expose.
- **How it was resolved:** Used the manifest and `app.js`.
- **Suggested improvement:** Board owner: update the key-files line and say the board has no `.app` model.

### 2026-11-18 · EPIC-195 / US-2108 · Codex Luna (plan)
- **Area:** guide ai-vision, events
- **What the agent expected:** A list of event kinds and what raises each, to pick a harmless trigger for a test.
- **What actually happened:** Not documented; found in `event-log.ts`. The first choice, `ui.notify(..., "warning")` (an `alert-raised` event), returns a Promise that settles only on dismissal. The second, `page-activated`, is not recorded for switches the agent asked for (`pages.showPage`), which only the `events` `$help` mentions.
- **How it was resolved:** Claude chose a `remote-notify` raised from the board frame.
- **Suggested improvement:** A kinds table in `guides/agents/ai-vision.md` (kind, raised by, carries path).

### 2026-11-18 · EPIC-195 / US-2108 · Claude (review)
- **Area:** guide boards/bridge (`aiVision.expose`)
- **What the agent expected:** From the guide's example `persephone.aiVision.expose(model)`, that any plain object can be exposed.
- **What actually happened:** `expose` throws "The exposed root must carry an AiVision descriptor." The root needs an `aiVision` property (`{ kind, summary, members }`), as in `chess/app.js:754-811`.
- **How it was resolved:** The test exposes `{ aiVision: { kind, summary, members: [] } }`.
- **Suggested improvement:** `boards/bridge.md` could show the minimal descriptor next to `expose(model)` and link the authoring section of `ai-vision.md`.

### 2026-11-18 · EPIC-195 / US-2108 · Codex Luna (implementation) / Claude (run)
- **Area:** board automation (`click` timing)
- **What the agent expected:** The board's DOM to show the result of a `click` or `type` when the call returns.
- **What actually happened:** The call returns once the event is dispatched; the board then awaits `$describe`, `helpSearch` or an Invoke over the bridge. Four tests read stale DOM (tree not yet expanded, selection not yet changed, Events tab still hidden).
- **How it was resolved:** Every action is followed by a `ctx.waitFor` on the expected DOM state.
- **Suggested improvement:** `guides/agents/boards/testing.md` could say that `click` does not wait for the board's async handler. Recurrence of the "board model ready only after `frameReady`" entries.

### 2026-11-18 · EPIC-195 / US-2108 · Codex Luna (implementation) / Claude (run)
- **Area:** call path (value shapes)
- **What the agent expected:** `editor.evaluate` returning a string to arrive as that string.
- **What actually happened:** The test client JSON-parses string results: `"[28]"` arrived as `[28]`, and JSON text arrived already parsed, so `JSON.parse` threw on `[object Object]`.
- **How it was resolved:** Evaluations return `{ text }` objects.
- **Suggested improvement:** Recurrence of the EPIC-187/188 "values change shape across `call`" entries.

### 2026-11-18 · EPIC-195 / US-2108 · Codex Luna (plan) / Claude (run)
- **Area:** published board UI (aivision-explorer)
- **What the agent expected:** Selecting a help-search hit to leave the Agent tab's returned value unchanged.
- **What actually happened:** The tab shows "Not read yet." for a selected path that has not been read (`app.js:407-418`), which is the correct sign that nothing was invoked.
- **How it was resolved:** The test asserts "Not read yet." plus an unchanged page count.
- **Suggested improvement:** None.

### 2026-11-18 · EPIC-195 / US-2108 · Claude (run)
- **Area:** board bridge `persephone.call("events.wait")`
- **What the agent expected:** A board's `events.wait()` loop to receive each new event, as an MCP session does.
- **What actually happened:** A board call carries no event cursor, so every `events.wait()` from a board started at 0 and returned the oldest retained event at once. AiVision Explorer's Events tab never showed a new event (its loop even sleeps 250 ms on a replay, `app.js:861-865`).
- **How it was resolved:** Product bug, fixed in `src/renderer/api/boards/board-host-rpc.ts`: each board frame keeps its own cursor, starting at the log's position and moving to every event a wait returns.
- **Suggested improvement:** None beyond the fix.

### 2026-11-18 · EPIC-195 / US-2108 · Codex Luna (plan)
- **Area:** pages (call gap)
- **What the agent expected:** A way to create a board page that was never activated, to see the Explorer's "activate and refresh" hint.
- **What actually happened:** `boards.openBoard` activates the page, and `pages.addEditorPage` refuses standalone board editors.
- **How it was resolved:** Left uncovered.
- **Suggested improvement:** None needed; a rare state.

### 2026-11-18 · EPIC-196 / US-2110 · Codex Luna (plan)
- **Area:** $help (`window.screen.recording.start`)
- **What the agent expected:** The member signature to list every option `start` accepts.
- **What actually happened:** The descriptor shows `start({ region, openPlayer? })`; the help text and the implementation also accept `hideStatusChrome`.
- **How it was resolved:** The plan uses only `region` and `openPlayer`.
- **Suggested improvement:** Add `hideStatusChrome?` to the signature in `namespaces/window-screen.ts`.

### 2026-11-18 · EPIC-196 / US-2110 · Codex Luna (plan)
- **Area:** call path `ui.elements` / guide screens/header
- **What the agent expected:** The header's microphone capture indicator in the curated `ui.elements` list, next to the global mute indicator.
- **What actually happened:** The source renders `[data-name="audio-capture-indicator"]`, but neither `ui.elements` nor `screens/header.md` lists it.
- **How it was resolved:** The test reads the element's `hidden` state through `window.screen.evaluate`.
- **Suggested improvement:** Add the indicator to the header element declarations and to `screens/header.md`.

### 2026-11-18 · EPIC-196 · Claude (plan)
- **Area:** guide agents/audio (test environment)
- **What the agent expected:** Agents and test authors to be able to tell, from the guides, whether microphone and loopback audio in a test instance are real.
- **What actually happened:** Nothing documented a test-mode audio source, so the US-2110 and US-2111 plans assumed capture tests needed no tag and would run under `--attach` too, where the borrowed app has a real microphone.
- **How it was resolved:** The review required `requires: ["launch"]` on every capture, playback and voice test; US-2109 added the fake device to owned test instances only.
- **Suggested improvement:** The epic-close documentation states which runs have the fake device and that attach never does.

### 2026-11-18 · EPIC-196 / US-2110 · Codex Luna (implementation)
- **Area:** guide agents/audio (`cancelComputerAudio` versions)
- **What the agent expected:** The plan's bridge `1.53.0` / app `5.0.18` minimums to cover every option the fixture uses.
- **What actually happened:** The guide requires bridge `1.54.0` and app `5.0.19` for `cancelComputerAudio`; the version rules are spread over two paragraphs and the methods table does not repeat them.
- **How it was resolved:** The fixture declares the higher minimums.
- **Suggested improvement:** A per-option minimum-version table in `agents/audio.md`.

### 2026-11-18 · EPIC-196 / US-2110 · Codex Luna (implementation)
- **Area:** guide agents/web-app-tests (`ctx.expect`)
- **What the agent expected:** Common matchers such as `toBeGreaterThan` or `toMatch`.
- **What actually happened:** The product host offers only `toBe`, `toEqual`, `toContain` and `toBeTruthy`; the guide does not list them.
- **How it was resolved:** Assertions rewritten as `ctx.expect(<boolean expression>).toBe(true)`.
- **Suggested improvement:** List the supported matchers in `web-app-tests.md`.

### 2026-11-18 · EPIC-196 / US-2111 · Codex Luna (implementation)
- **Area:** call path `pages.addEditorPage`
- **What the agent expected:** The `$help` signature to state the return value.
- **What actually happened:** Only source and older tests show that it returns the page model (with `.id`).
- **How it was resolved:** The test reads `.id` from the result.
- **Suggested improvement:** Name the return shape in the member summary.

### 2026-11-18 · EPIC-196 / US-2110 · Codex Luna (implementation) / Claude (run)
- **Area:** guide agents/audio (chunk size)
- **What the agent expected:** Every capture chunk to be exactly 6,400 bytes, as the guide said ("Each emitted chunk contains 3,200 samples").
- **What actually happened:** With `cancelComputerAudio`, the first chunk was 1,790 bytes: a discontinuity (the loopback reference starting) deliberately flushes the samples collected so far so the next `timeMs` stays exact (`PcmAudioCapture.resetAfterDiscontinuity`). The same guide paragraph also said to derive duration from the buffer length, so it contradicted itself.
- **How it was resolved:** Guide corrected (chunks are normally 6,400 bytes; a discontinuity flushes a shorter one). The test asserts full chunks are 6,400 bytes and none is longer.
- **Suggested improvement:** Done in the guide.

### 2026-11-18 · EPIC-196 / US-2110 · Codex Luna (implementation) / Claude (run)
- **Area:** call path (argument shapes)
- **What the agent expected:** An `ArrayBuffer` argument to reach a board model method.
- **What actually happened:** `call` rejects it: "args[1].data is not a plain object".
- **How it was resolved:** The test passes the bytes as a number array and the board builds the buffer.
- **Suggested improvement:** Recurrence of the "values change shape across `call`" entries; `web-app-tests.md` could say arguments must be JSON.

### 2026-11-18 · EPIC-196 / US-2111 · Codex Luna (implementation) / Claude (run)
- **Area:** screen (`window.screen.pressKey`)
- **What the agent expected:** `pressKey("Alt+V")` on a focused editor to start voice typing, as a user's key press does.
- **What actually happened:** Nothing happened. Voice typing (and Ctrl+= zoom) are read in the main process's `before-input-event`, and keys sent through CDP `Input.dispatchKeyEvent` never reach it. A probe showed `webContents.sendInputEvent` does. No other route starts voice typing.
- **How it was resolved:** Voice typing via the shortcut, its overlay and its missing-provider alert are uncovered; the Transcript toolbar covers the shared capture and provider path.
- **Suggested improvement:** Either route app-window `pressKey` through `webContents.sendInputEvent`, or say in `guides/screens` and the `pressKey` summary that main-process shortcuts (zoom, voice typing) cannot be pressed this way.

### 2026-11-18 · EPIC-196 / US-2111 · Codex Luna (implementation) / Claude (run)
- **Area:** screen (`window.screen.evaluate` / `click` selectors)
- **What the agent expected:** `document.querySelector('[data-name="transcript-button"]')` to find the active page's toolbar.
- **What actually happened:** Inactive pages stay mounted; the first match was a hidden page's toolbar with no client rects, so the wait never ended.
- **How it was resolved:** Selectors are scoped to `[data-name="page-slot"][data-page-id="<id>"]`.
- **Suggested improvement:** Recurrence of the inactive-pages-stay-mounted theme; `guides/screens` could recommend the page-slot scope.

### 2026-11-18 · EPIC-196 / US-2111 · Codex Luna (implementation) / Claude (run)
- **Area:** pages (`pages.closePage` on a modified page)
- **What the agent expected:** `pages.closePage(id)` in `finally` to close the page.
- **What actually happened:** Transcript had modified the page, so close raised Unsaved Changes, the next call (`boards.unregisterBoard`) failed and cleanup reported a leftover dialog.
- **How it was resolved:** The test leaves the unsaved page for runner cleanup, which answers Don't Save.
- **Suggested improvement:** The `closePage` summary could mention the prompt for modified pages and the `{ dialog: true }` pattern.

### 2026-11-18 · EPIC-197 / US-2113 · Codex Luna (plan)
- **Area:** board model (Audio Player `editor.app`)
- **What the agent expected:** Opening a `.wav` sample in the Audio Player to expose its `pages[i].editor.app` model.
- **What actually happened:** A plain audio file opens the board in light mode, which never creates the model (`audio-player/app.js:284-317`); only a catalog, a playlist or the bare board gets one. Nothing in the model's `$help` or the board docs says which open paths have it.
- **How it was resolved:** Found in source; the playback test opens the bare board and calls `editor.app.play(path)`, and a separate light-mode test checks the DOM only.
- **Suggested improvement:** Board owner: say in the board's `CLAUDE.md`/`$help` summary that light mode (an audio file opened directly) has no model. Generally, `boards` guides could tell agents to expect a missing `editor.app` when a board has several modes.

### 2026-11-18 · EPIC-197 / US-2113 · Codex Luna (plan)
- **Area:** board model (Audio Player)
- **What the agent expected:** A `previous()` method next to `next()`.
- **What actually happened:** The model has `play`, `pause` and `next` only; the plan called `previous()`. Caught in review against the member list (`ai-vision.js:159-205`).
- **How it was resolved:** The test clicks the board's `[data-name="previous-track"]` button.
- **Suggested improvement:** Recurrence of "guessed members"; reading `$help` before writing calls avoids it. Board owner could add `previous()` for symmetry.

### 2026-11-18 · EPIC-197 / US-2113 · Codex Luna (plan)
- **Area:** test helper (`openPublishedSample`)
- **What the agent expected:** `openPublishedSample(ctx, id, sampleRel)` to open a file generated anywhere under `ctx.fixture(...)`.
- **What actually happened:** It opens `ctx.fixture("boards-samples/" + sampleRel)` (`tests/published-boards/helpers.mjs:14-19`); generated files elsewhere cannot be opened through it. The ui-tests skill only says reusable samples live under `fixtures/boards-samples/<board-id>/`.
- **How it was resolved:** Caught in review; generated samples go under `boards-samples/<board-id>/<test>/`.
- **Suggested improvement:** One line in the ui-tests skill: `sampleRel` is relative to `boards-samples/`, and generated samples must be written there.

### 2026-11-18 · EPIC-197 / US-2113 · Codex Luna (implementation) / Claude (run)
- **Area:** board DOM vs model values
- **What the agent expected:** The light-mode track chip to show the same title as `getNowPlaying().title` (file name with `.wav`).
- **What actually happened:** The chip strips the extension (`visualizer.js` `getTrackInfo`); the model keeps it. The test timed out on the wrong title.
- **How it was resolved:** Claude fixed the expectation (one line).
- **Suggested improvement:** None for Persephone; a guess about display text should be checked against the code that renders it.

### 2026-11-18 · EPIC-197 / US-2115 · Codex Luna (plan, implementation) / Claude (run)
- **Area:** board docs (Wake Word), synthetic audio
- **What the agent expected:** From the board README's loudness fallback, that the fake microphone's synthetic sweep would pass enrollment and open the review dialog, so the plan dropped EPIC-197's "rejected as non-speech" expectation.
- **What actually happened:** Enrollment rejected it with a quality reason ("Check recording") and no review dialog; two tests timed out. The board's `CLAUDE.md` (Silero VAD rejects synthetic audio) was right and the README's fallback describes only the case where the VAD model fails to load.
- **How it was resolved:** Claude probed the status sequence; Codex rewrote the tests to assert the rejection and that nothing is stored, and listening without an enrollment reports `no-enrollments`. Positive listen/stop is uncovered.
- **Suggested improvement:** Board owner: README should say the loudness gate is a fallback only when the VAD model fails to load.

### 2026-11-18 · EPIC-197 / US-2114, US-2115 · Codex Luna (plan)
- **Area:** call path `capabilities[...]` (channels, hidden methods)
- **What the agent expected:** To call `describe`, `delete`, `enroll`, `listen` and `transcribe` through `capabilities["<id>"]`.
- **What actually happened:** Channel methods are discovery-only and `agent: false` methods are hidden from the agent tree; only `call`-kind, agent-visible methods run. The guide says so, but `$help` lists `describe` with "Channel is discovery-only for agents", which reads like a callable method at first.
- **How it was resolved:** Tests open the board page's own service channel through `editor.evaluate(() => persephone.service.openChannel(...))`.
- **Suggested improvement:** `capabilities.$help` could suggest the alternative for testing a provider's channel (the provider page's own service channel, or a fixture consumer board).

### 2026-11-18 · EPIC-197 / US-2114 · Codex Luna (implementation) / Claude (run)
- **Area:** call path (error codes)
- **What the agent expected:** A rejected capability call to throw an error with `code: "rejected"`, as `agents/capabilities/errors-agent-calls-examples.md` lists codes and says unknown ids "throw `no-handler`".
- **What actually happened:** The renderer throws a coded error, but the `call` envelope carries only the message (`src/main/mcp/tools/call-tools.ts` `toCallResult`: `Error: <message> (resolved up to ...)`), so `.code` is gone for agents and tests. Two tests failed on `null`.
- **How it was resolved:** Tests assert the provider's documented message and that the call rejects. Recorded as an open item.
- **Suggested improvement:** Carry the error code in the call envelope (`Error [rejected]: …`) and in `ctx.call` errors, or say in the guide that agents see only the message.

### 2026-11-18 · EPIC-197 / US-2114 · Codex Luna (implementation) / Claude (run)
- **Area:** board UI text
- **What the agent expected:** Not-installed rows and status to contain the word "missing" (the message keys are `models.missing` and `missing`).
- **What actually happened:** The English strings are "Not installed" and "Install the runtime and model to get started."; four waits timed out.
- **How it was resolved:** Tests read the strings from the board's `lang/en.json`.
- **Suggested improvement:** Recurrence of guessed display text; assert pack strings, never key names.

### 2026-11-18 · EPIC-197 / US-2114 · Codex Luna (implementation) / Claude (run)
- **Area:** screen (Settings page, board settings)
- **What the agent expected:** Every board setting row to carry `data-name="board-setting-<id>"`.
- **What actually happened:** Checkbox and folder settings had no `data-name` (`BoardSettingsSection.ts` did not pass `name` to them), so the `use-gpu` row was not found.
- **How it was resolved:** Product bug, fixed by Claude; the test passes unchanged.
- **Suggested improvement:** Done.

### 2026-11-18 · EPIC-197 / US-2114, US-2115 · Codex Luna (plan)
- **Area:** board models
- **What the agent expected:** An `editor.app` model on the speech boards.
- **What actually happened:** Speech to Text, Text to Speech and Wake Word expose none; tests drive their DOM and service channels.
- **How it was resolved:** DOM selectors from board source.
- **Suggested improvement:** Recurrence of the EPIC-195 "no board model" entry.

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (plan)
- **Area:** app object / `proc`
- **What the agent expected:** To drive an `app.proc.execute()` handle through `ctx.app.proc...` paths, with its members listed in `$help`.
- **What actually happened:** The handle has methods and takes callbacks, which cannot cross `call`; `proc.$help` describes only `execute` (`scripting/ai-vision/namespaces/proc.ts:3`). The handle contract is only in `api/types/proc.d.ts` and the scripting guide.
- **How it was resolved:** Tests run the handle inside `ctx.script()` and return plain data.
- **Suggested improvement:** `proc.$help` could name the handle members (`getText`, `getJson`, `getBytes`, `on`, `write`, `endStdin`, `kill`) and say the handle is script-only.

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (plan)
- **Area:** `proc` options
- **What the agent expected:** `shell: false` to take an argument list, and a documented way to run Node from a test.
- **What actually happened:** `execute(command, options)` takes one command string and never sends argv (`api/proc.ts:69`); the test host's `process.execPath` is Persephone, whose packaged build cannot run as Node.
- **How it was resolved:** `shell: false` is tested with `cmd.exe` fed through stdin; Node one-liners rely on `node` on `PATH` (inherited from the suite runner), with a preflight that fails clearly.
- **Suggested improvement:** Say in `proc.d.ts` how `shell: false` treats the command string, and in the web-app test guide which executables a test may assume.

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (plan, implementation)
- **Area:** terminal / menus
- **What the agent expected:** An API for "Open terminal here", and a menu item id `open-terminal-here`.
- **What actually happened:** The action exists only in the Explorer and menu-bar folder context menus (`item-menus.ts:191`, `menu-bar-folder-ui.ts:81`), and the menu-bar item has a label and no id.
- **How it was resolved:** Tests right-click the folder row and use `menus[0].click("Open Terminal here")` (labels are accepted when no id matches).
- **Suggested improvement:** Give the menu item a stable id, like the other context-menu items.

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (plan) / Claude (review)
- **Area:** UI text (terminal warning)
- **What the agent expected:** The invalid-folder warning to read "Failed to open terminal." (the message key passed to the toast).
- **What actually happened:** `errMessage(err, fallback)` uses the thrown message when there is one, so the toast says `Not a folder: <path>` (`terminal-launcher.ts:34`); the key is only the fallback.
- **How it was resolved:** Caught in review; the test asserts the thrown text through `ui.alerts.list()`.
- **Suggested improvement:** Recurrence of guessed display text; read what reaches the toast, not the fallback key.

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (implementation) / Claude (review)
- **Area:** terminal (`terminal.command`)
- **What the agent expected:** A fixture `.cmd` ending in `exit /b 0` to close the console window that "Open terminal here" opens.
- **What actually happened:** The launcher runs `cmd /c start "" /D <dir> <command>`; `start` runs a batch file under `cmd /K`, so `exit /b` ends only the batch and the window stays open. Nothing in the setting comment or guides says how the command is launched.
- **How it was resolved:** Claude changed it to a plain `exit` before the run; no window was left behind.
- **Suggested improvement:** The `terminal.command` setting comment could say the command is started with `start`, so a batch file keeps its window unless it calls `exit`.

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (implementation) / Claude (run)
- **Area:** test context (`ctx.waitFor`)
- **What the agent expected:** `ctx.waitFor(fn, list => list.find(...))` to return the element the predicate found.
- **What actually happened:** It returns the polled value (the whole alert list), so `warning.type` was `undefined`.
- **How it was resolved:** Claude fixed the test to find the element in the returned list.
- **Suggested improvement:** Recurrence of the `waitFor` return-value entry; a one-line example in `web-app-tests.md` (`const list = await waitFor(...); list.find(...)`).

### 2026-11-18 · EPIC-198 / US-2117 · Codex Luna (implementation) / Claude (run)
- **Area:** call path (open popup menu)
- **What the agent expected:** To call `fs.removeDir` while a context menu was open.
- **What actually happened:** Every `call` made while a popup menu is open returns "Attention: a popup menu is open", which `ctx.call`/`ctx.app` treat as a failure unless `{ dialog: true }` is passed.
- **How it was resolved:** Claude made the test remove the folder from the test host with `node:fs`.
- **Suggested improvement:** Say in `web-app-tests.md` that the attention rule covers open menus as well as dialogs.

### 2026-11-18 · EPIC-198 / US-2118 · Codex Luna (implementation) / Claude (run)
- **Area:** screen selectors (popups)
- **What the agent expected:** The board toolbar's "more" menu to render inside its page slot, so it scoped `[data-name="board-menu"]` under `[data-name="page-slot"][data-page-id=…]`.
- **What actually happened:** Popup menus and popovers render outside the page slot; the scoped selector found nothing. The browser translation popover (US-2116) had the same problem.
- **How it was resolved:** Claude dropped the page-slot scope for the menu; Codex did the same for the popover.
- **Suggested improvement:** The inactive-pages advice ("scope to the page slot") should add "except popups, menus and dialogs, which render at the window root".

### 2026-11-18 · EPIC-198 · Claude (plan)
- **Area:** guide (board services)
- **What the agent expected:** Claude's epic checklist said a board service stops after its last page closes.
- **What actually happened:** `agents/boards/services.md:13,18` says a service can run with no board page open; nothing stops it on the last page. Codex flagged the conflict in its plan.
- **How it was resolved:** The checklist was corrected; the test asserts the service keeps running and stops only through `boards.stopService`.
- **Suggested improvement:** None for Persephone; read the guide before writing a checklist.

### 2026-11-18 · EPIC-198 / US-2118 · Codex Luna (plan)
- **Area:** `$help` (pages)
- **What the agent expected:** `pages.openFile()` to be fully described in `$help`.
- **What actually happened:** The root help gives a one-line summary (`root.ts:60,171`); its return value and behavior are only in `api/types/pages.d.ts:59-64`.
- **How it was resolved:** Read the type file.
- **Suggested improvement:** Recurrence of thin method summaries in `$help`; signatures with return types would answer it.

### 2026-11-18 · EPIC-198 / US-2119 · Codex Luna (plan, implementation)
- **Area:** guide (scripting), app object (`fetch`)
- **What the agent expected:** `app.fetch` in the app-object guide, and a usable result through `ctx.app.fetch`.
- **What actually happened:** `agents/scripting/the-app-object.md` does not mention `fetch` (it is in `api/types/app.d.ts:111,222-251`), and a `Response` cannot cross `call`.
- **How it was resolved:** Tests call `app.fetch` in `ctx.script()` and return a JSON projection.
- **Suggested improvement:** Add `app.fetch` (with `proxy` and `tor`) to the app-object guide.

### 2026-11-18 · EPIC-198 / US-2119 · Codex Luna (implementation) / Claude (run)
- **Area:** call values (browser `evaluate`)
- **What the agent expected:** `editor.evaluate("document.body.textContent")` on a page whose body is JSON text to return that text.
- **What actually happened:** The string came back decoded into an object, so `toContain` failed.
- **How it was resolved:** Claude changed the expression to read the echoed field (`JSON.parse(...).url`).
- **Suggested improvement:** Recurrence of "values change shape across `call`": a JSON-looking string result is parsed. `ctx.callText` keeps the text; the guide could say so next to `evaluate`.

### 2026-11-18 · EPIC-198 / US-2116 · Codex Luna (implementation) / Claude (run)
- **Area:** board manifest (compatibility)
- **What the agent expected:** A fixture board with object-form `permissions` and legacy `serviceInterfaces` (copied from the 9a transcriber fixture) to appear in `capabilities.$help`.
- **What actually happened:** Without `minBridgeVersion` the board is incompatible (`version-utils.ts:71-78`), so the capability registry drops its declarations (`board-trust-snapshot-builder.ts:140`), while the legacy host channel still uses it (the Monaco Translate toolbar appeared). `$help` gives no hint why the provider is missing.
- **How it was resolved:** Claude probed it live; Codex added `minBridgeVersion`. Recorded as an open item (the two paths disagree).
- **Suggested improvement:** `capabilities.$help` could list trusted boards whose declarations were dropped and why, and the legacy service list should apply the same compatibility rule.

### 2026-11-18 · EPIC-198 / US-2116 · Codex Luna (implementation) / Claude (run)
- **Area:** dialogs (renderer dialog attention)
- **What the agent expected:** To poll the Translate text dialog's visibility and the page list with plain calls while the dialog was open.
- **What actually happened:** Every call returned "Attention: dialog is open" and threw; the open dialog then made the next two tests fail at their first call.
- **How it was resolved:** Codex routed every call made while the dialog may be open through `{ dialog: true }` and closed the dialog in cleanup.
- **Suggested improvement:** Recurrence of the dialog-attention entries. The runner's cleanup could close a dialog left by a failed test before the next test starts.

### 2026-11-18 · EPIC-198 / US-2116 · Codex Luna (implementation) / Claude (run)
- **Area:** call path (method without args)
- **What the agent expected:** `ctx.call("ui.alerts.list", undefined, { dialog: true })` to invoke `list()`.
- **What actually happened:** Without an args array the path is read as a property, which returns the method's descriptor ("Call it as ui.alerts.list()"). The wait timed out on that object.
- **How it was resolved:** Claude passed `[]`.
- **Suggested improvement:** `ctx.call` could throw when a method path is read without args, instead of returning the descriptor.

### 2026-11-18 · EPIC-198 / US-2116 · Codex Luna (implementation) / Claude (run)
- **Area:** app object (`pages.openUrlInBrowserTab`)
- **What the agent expected:** `openUrlInBrowserTab()` to return a page object with `id`.
- **What actually happened:** It resolves to the page id string (`api/types/pages.d.ts:144-148`), so `page.id` was `undefined` and the next path was `pages[undefined]`.
- **How it was resolved:** Claude used the returned id.
- **Suggested improvement:** Recurrence of "guessed members"; reading the signature avoids it.

### 2026-11-18 · EPIC-198 / US-2116 · Codex Luna (plan)
- **Area:** capabilities (legacy projection)
- **What the agent expected:** A `speech.synthesize` provider declared through `serviceInterfaces` to offer the callable `speak()`/`stop()` the synthesis guide describes.
- **What actually happened:** The legacy projection makes every operation a channel (`capability-contract.ts:19-24,51-60`); only a `capabilities` declaration with `methods` gives callable ones.
- **How it was resolved:** The speech fixture uses the `capabilities` form.
- **Suggested improvement:** The speech guides could say that the callable methods need the `capabilities` form.

### 2026-11-18 · EPIC-198 / US-2116 · Codex Luna (implementation)
- **Area:** screen selectors (browser translation)
- **What the agent expected:** The browser translation popover and its state to be reachable by `data-name` or through the call tree.
- **What actually happened:** The popover uses `data-translation-popover-content` and `data-translation-label` (`BrowserTranslationPopoverContentView.ts:23`), and its state is not in the call tree.
- **How it was resolved:** Tests read the label attributes and the page text.
- **Suggested improvement:** Add `data-name` to the popover per the UI element contract.

### 2026-11-18 · EPIC-198 / US-2120 · Claude (fix)
- **Area:** call path (error codes)
- **What the agent expected:** Capability errors to keep their code over `call` (open since EPIC-197).
- **What actually happened:** The code is dropped inside the `ai-vision` package's resolver (`errMessage`), before `toCallResult` sees it.
- **How it was resolved:** The capabilities agent tree now appends `[code: <code>]` to the message, and the test host sets `error.code` from it; the two EPIC-197 speech tests now assert `rejected`. Other namespaces still lose codes.
- **Suggested improvement:** Carry `code` in the `ai-vision` resolver's error envelope so every namespace keeps it.

### 2026-11-18 · EPIC-199 / US-2121 · Codex Luna (plan)
- **Area:** other (feedback log accuracy)
- **What the agent expected:** That the browser translation popover has no `data-name`, as the EPIC-198 / US-2116 entry says.
- **What actually happened:** The popover root already carries `data-name="translation-source-popover"` and its language select `translation-source-language`. It is portaled to the window root, so it is outside the page scope that `BROWSER_ELEMENTS` uses.
- **How it was resolved:** Guide corrected: `editors/browser/layout.md` names both selectors for `window.screen` use.
- **Suggested improvement:** When a feedback entry names a missing `data-name`, check the portaled overlay layer as well as the page slot.

### 2026-11-18 · EPIC-199 / US-2121 · Codex Luna (implementation)
- **Area:** screen
- **What the agent expected:** A `window.screen.getAttribute(selector, name)` member, as on the browser editor.
- **What actually happened:** `"getAttribute" is not a member of WindowScreen`. The app window reads attributes through `window.screen.evaluate`.
- **How it was resolved:** Guess corrected in the test.
- **Suggested improvement:** None beyond the `$help` hint, which already lists the real members.

### 2026-11-18 · EPIC-199 / US-2121 · Codex Luna (implementation)
- **Area:** screen
- **What the agent expected:** That a UIKit `IconButton`'s `title` is a DOM `title` attribute, and that the browser Home button is titled "Home".
- **What actually happened:** `IconButtonView` renders `title` as a tooltip, so the attribute is absent. Home is titled "Go to {url}" when the tab has a home URL, which the first opened page sets.
- **How it was resolved:** Test reads the snapshot name, which US-2121 now derives from `title` (`aria-label`).
- **Suggested improvement:** Assert accessible names from the snapshot, not DOM `title` attributes.

### 2026-11-18 · EPIC-199 / US-2121 · Codex Luna (implementation)
- **Area:** screen
- **What the agent expected:** That Folder View list rows are tree rows, so the US-2121 tree-row naming would name them `treeitem "<name>"`.
- **What actually happened:** Folder View rows are CategoryView `generic` rows named `"<icon> <name>"` (for example `generic "📁 project"`); only UIKit Tree rows are `treeitem`s. Three Folder View tests timed out.
- **How it was resolved:** Test matcher restored for generic rows.
- **Suggested improvement:** `editors/folder.md` could say which rows are treeitems and which are generic rows.

### 2026-11-18 · EPIC-199 / US-2121 · Claude (run)
- **Area:** screen
- **What the agent expected:** Tree rows named with their count, as before (`treeitem "Stylesheets 1"` in a Link Collection).
- **What actually happened:** After US-2121 a tree row is named by its label only; the count is trailing content and no longer part of the name.
- **How it was resolved:** Decision recorded in EPIC-199; the HTML test reads the row's trailing text for the count.
- **Suggested improvement:** Mention in the screens guide that tree row counts and actions are trailing content, read from the DOM.

### 2026-11-18 · EPIC-199 / US-2122 · Codex Luna (plan)
- **Area:** guide agents/index, agents/pages
- **What the agent expected:** The guides to match the call results.
- **What actually happened:** `agents/index.md` implied `boards.openBoard` returns a page id (it resolves with no value), and `agents/pages.md` showed an object result for `openUrlInBrowserTab` (it returns the page-id string).
- **How it was resolved:** Guides corrected in US-2122.

### 2026-11-18 · EPIC-199 / US-2123 · Codex Luna (implementation)
- **Area:** call path (voice typing)
- **What the agent expected:** That pressing the voice-typing shortcut twice in a row (start, stop) inserts the transcript.
- **What actually happened:** Voice typing inserts committed segments live while recording; stopping straight after the start had captured no audio, so nothing was inserted.
- **How it was resolved:** Test waits for the text while recording, then presses the shortcut to stop.
- **Suggested improvement:** Say in the voice-typing guide that text arrives during recording, not on stop.

### 2026-11-18 · EPIC-199 / US-2124 · Codex Luna (plan)
- **Area:** guide agents/pages, agents/boards/folder-editor
- **What the agent expected:** A call that opens a folder the way an Explorer row does.
- **What actually happened:** None existed, and `FileTreeProvider.getNavigationUrlByHref` routes a directory as a generic category, unlike an Explorer row.
- **How it was resolved:** US-2124 added `pages.openFolder(path)` on a shared `FileTreeProvider.getFolderNavigationUrl` helper.

### 2026-11-18 · EPIC-199 / US-2124 · Claude (run)
- **Area:** call path
- **What the agent expected:** `pages.openFolder` to return the page for every route.
- **What actually happened:** It returned `null` for a `.git` folder and a board folder claim. The Layer 3 open handler did not report the page it opened through `data.openedPageId`; only the folder-page action did.
- **How it was resolved:** Product bug fixed in `src/renderer/content/open-handler.ts`.

### 2026-11-18 · EPIC-199 / US-2126 · Codex Luna (plan)
- **Area:** guide agents/boards
- **What the agent expected:** The epic's shorthand: bundled boards are never in `boards.list()`, and a missing `minBridgeVersion` drops capability declarations.
- **What actually happened:** A bundled board is listed while it has an open page, and the `minBridgeVersion` rule applies to object-form `permissions` (it must be 1.30.0 or newer).
- **How it was resolved:** Guides state the source-supported rules.

### 2026-11-19 · EPIC-199 / US-2125 · Codex Luna (implementation)
- **Area:** call path (test host)
- **What the agent expected:** That its audit had found every test relying on the old `JSON.parse` coercion of string results.
- **What actually happened:** The full suite found six more: DOM `textContent` and attribute reads compared with `true` / `false` or a number (`observe`, `temporary-site-extensions`, `tabs`, `image`, `aivision-explorer`).
- **How it was resolved:** Tests now assert the exact strings.
- **Suggested improvement:** `web-app-tests.md` now says strings stay strings; grep for `toBe(true|false|<number>)` on DOM reads when changing value handling.

### 2026-11-19 · EPIC-199 / US-2125 · Codex Luna (implementation)
- **Area:** call path, app object
- **What the agent expected:** That a script could set `page.data.x` and a call could read `pages[id].data.x`; and that `ctx.waitFor` on `dialogs[0].title` would retry until a dialog opened.
- **What actually happened:** The value never appeared over `call`; and path polling stops on the first call error (`No item 0 in "dialogs"`), because `waitFor` retries false predicates, not errors.
- **How it was resolved:** The test reads `pages[id].content` and `pinned`; dialog waits poll a path that exists before the dialog opens.
- **Suggested improvement:** Say in `web-app-tests.md` that a polled path must resolve before the state arrives.

### 2026-11-19 · EPIC-199 / US-2123 · Claude (run)
- **Area:** browser
- **What the agent expected:** `type()` on a contenteditable to replace its text after the US-2123 key routing change.
- **What actually happened:** It failed once in the full suite: `type()` selects with Ctrl+A, which now takes the Electron input route, and that route is not ordered with the CDP text insertion that follows.
- **How it was resolved:** Product fix: `forms.ts` selects the editing host's content in the page instead of pressing Ctrl+A.
- **Suggested improvement:** Agents mixing a Ctrl/Alt shortcut with `type()` straight after should wait for the shortcut's effect first.

### 2026-11-19 · EPIC-200 / US-2128 · Codex Luna (plan)
- **Area:** board guide audio-player / $help
- **What the agent expected:** The Audio Player's `CLAUDE.md` and model summary to say when `editor.app` exists.
- **What actually happened:** Neither said that a plain audio file opened directly runs in light mode, which never creates the model; the plan had to find it in `app.js`.
- **How it was resolved:** Doc gap fixed in US-2128 (board `CLAUDE.md` and the model summary/help in all 18 packs).

### 2026-11-19 · EPIC-200 / US-2129 · Codex Luna (plan)
- **Area:** board guide powerpoint-viewer
- **What the agent expected:** The board notes to say where a parse failure is reported.
- **What actually happened:** `CLAUDE.md` described an overlay and a notification, but the vendored parser swallowed required-part errors, so a broken deck showed "no slides" with nothing in the console or the model.
- **How it was resolved:** Product bug fixed in US-2129 (parser rethrows, `editor.app.error`, console warning, docs updated).

### 2026-11-19 · EPIC-200 / US-2130 · Codex Luna (plan)
- **Area:** board guides pdf-viewer, notebook, aivision-explorer, wake-word, agent-log-viewer
- **What the agent expected:** Board author notes that match the source.
- **What actually happened:** It confirmed the five epic rows and found two more stale pdf-viewer claims (a built-in PDF editor that no longer exists, `minAppVersion` 4.0.18 instead of 5.0.10).
- **How it was resolved:** Doc fixes in US-2130.

### 2026-11-19 · EPIC-200 / US-2128 · Claude (run)
- **Area:** screen / board automation
- **What the agent expected:** `editor.click('[data-name="next-track"]')` to click the Audio Player's Next button, as the earlier Previous click did.
- **What actually happened:** The transport buttons are hidden with `pointer-events: none` until the transport is hovered, so the click failed with "Element does not receive pointer events; covered by <div.transport>". With 3-second WAV fixtures the first track also ended and auto-advanced during the test, so the next run saw "Element is disabled" instead.
- **How it was resolved:** Test hovers `.transport` before clicking, as a user would, and uses 30-second fixtures.
- **Suggested improvement:** When the hit target is an ancestor whose `:hover` would reveal the element, say so in the click error ("hover the ancestor first"), or note hover-revealed controls in `guides/agents/web-app-tests.md`.

### 2026-11-19 · EPIC-200 / US-2131 · Codex Luna (plan)
- **Area:** board guide gem-keep
- **What the agent expected:** A Gem Keep model to document, since the epic lists a Gem Keep convention among the model conventions.
- **What actually happened:** Gem Keep publishes no `editor.app`; its state stays inside the game closure.
- **How it was resolved:** The plan adds a mounted agent guide for the starting-gold rule and marks the board as having no model in the coverage table.

### 2026-11-19 · EPIC-200 / US-2131 · Codex Luna (implementation)
- **Area:** board guide sqlite-viewer
- **What the agent expected:** The planned SQLite result examples to cover every method from the guide alone.
- **What actually happened:** `getView()` also reports `sql` and `resultRowCount`, and the CSV and Markdown exports include a `Row` column; neither was in the guide, so the plan's examples had to be corrected from `sqlite-aivision.js`.
- **How it was resolved:** Doc gap fixed in US-2131 (example results for every method).

## Summary of themes

Written 2026-11-18, when the UI test roadmap closed (EPIC-187 to EPIC-198, about 225 entries). Counts are rough: an
entry can touch more than one theme.

| Theme | Seen (about) | Suggested improvement |
|---|---|---|
| Docs and `$help` missing or too thin (a member, return shape or behavior only in a `.d.ts` or the source) | 45 | Generate `$help` signatures with return types from the `.d.ts` files, and add a "see also" line to the type file or guide for each namespace. |
| Published-board models and board docs that differ from the board's behavior | 35 | A per-board `ai-vision` review when a board ships: every model member listed in its `$help`, and README claims checked against the code. |
| Reach gaps: no `data-name`, no call-tree route, no stable menu id | 20 | Enforce the UI element contract in review: every interactive control and popup gets a `data-name`, every menu item an id. |
| Guessed member names and return shapes | 13 | Make `ctx.app` reject unknown members with the list of real ones (as `$help` hints do), so a guess fails at its first call. |
| Dialog and popup-menu attention on ordinary calls | 11 | Document that attention covers menus as well as dialogs, and let the runner close a dialog left by a failed test before the next test. |
| Values changing shape over `call` (JSON-looking strings parsed, truncation, binary arguments) | 10 | Keep strings as strings in the `call` envelope, and make truncation explicit in the value, not only in a side note. |
| `ctx.waitFor` returning the polled value, and other async-state waits | 10 | One example in `web-app-tests.md`: `const list = await waitFor(...); list.find(...)`. |
| Selector scoping (inactive pages stay mounted; popups render outside the page slot) | 6 | A shared helper that scopes to the active page and, for popups, to the window root, named in the test guide. |
| Main-process shortcuts unreachable from `pressKey` | 5 | Deliver key presses through `webContents.sendInputEvent` so `before-input-event` sees them. |
| Display text guessed from message keys or fallbacks | 4 | Assert strings from `src/shared/i18n/en/` or the board's `lang/en.json`, and read what actually reaches the toast. |
| Error codes lost over `call` | 3 | Done: `ai-vision` 1.4.0 keeps `code` in the resolver envelope; `call` shows `Error [<code>]: …` in every namespace (EPIC-199 / US-2124). |

### 2026-11-19 · EPIC-201 / US-2136 · Codex Luna (implementation)
- **Area:** other (integration-test `ctx.expect`)
- **What the agent expected:** A Jest-style `.not` modifier, so `ctx.expect(path).not.toContain("\npm\\")` asserts absence.
- **What actually happened:** `ctx.expect` has no `.not` (`src/test-host/context.ts:23`); the call threw "Cannot read properties of undefined (reading 'toContain')" when the suite ran.
- **How it was resolved:** Guess corrected by Claude: `ctx.expect(path.includes("\npm\\")).toBe(false)`.
- **Suggested improvement:** List the exact matcher set in `guides/agents/web-app-tests.md` and say there is no `.not`; or add `not` to the test host.

### 2026-11-19 · EPIC-201 / US-2136 · Codex Luna (implementation)
- **Area:** board bridge (`persephone.execute`)
- **What the agent expected:** `persephone.execute("cmd.exe /d /c set")` to print the child environment, as it does from Node's `spawn(..., { shell: true })`.
- **What actually happened:** Inside a board it returned empty stdout with exit code 0, while `execute("set")` and `execute("echo hi")` printed normally. A nested `cmd.exe /c` under the runner's shell loses its output.
- **How it was resolved:** Test changed to `execute("set")`. The nested-cmd behavior is still open (not investigated).
- **Suggested improvement:** Note in the bridge guide that `execute()` already runs through `cmd.exe`, so commands should not wrap themselves in another `cmd.exe /c`.

### 2026-11-19 · EPIC-201 / US-2133 · Codex Luna (plan)
- **Area:** guide web-app-tests / published-board tests
- **What the agent expected:** That the runner's `network.log` could prove a published board made no network request on open.
- **What actually happened:** `network.log` records the app's browser-session requests only; a board service's Node requests are invisible to it, so "opens offline" cannot be asserted from the log.
- **How it was resolved:** The Translate test asserts an observable side effect instead (the registry cache file is never written).
- **Suggested improvement:** Say in `doc/standards/integration-tests.md` what `network.log` covers and that service traffic needs a board-side signal.

### 2026-11-19 · EPIC-201 / US-2135 · Codex Luna (plan)
- **Area:** published board model (torrent-viewer)
- **What the agent expected:** An `editor.app` model to read the torrent's state and whether it had joined the swarm.
- **What actually happened:** Torrent Viewer published no AiVision model and had no agent guide.
- **How it was resolved:** US-2135 added a model with `mode`, `online` and `peerCount`; the test reads it.

### 2026-11-19 · EPIC-201 / US-2136 · Codex Luna (plan)
- **Area:** published board docs (claude-agent)
- **What the agent expected:** A mounted agent guide for Agent Chat, as other published boards have.
- **What actually happened:** Agent Chat had none; its README and CLAUDE.md were the only description of the `editor.app` model.
- **How it was resolved:** US-2133 added `guides/index.md` and `guides/agent.md` with one example result per model method.

### 2026-12-06 · EPIC-224 / US-2286 · Claude Haiku, Codex Luna (comprehension bank and gate)
- **Area:** call path (shared member group title)
- **What the agent expected:** Members listed under the heading `automation (shared; …):` to sit on a sub-node, so it sent `pages[i].editor.automation.snapshot` and `window.screen.automation.snapshot`.
- **What actually happened:** Six after-run sessions built paths through the label; one answer (Luna F7) was wrong. The heading is printed at member indentation, so an identifier-like title reads as a member.
- **How it was resolved:** Reworded once: the title now reads `Shared automation methods, called on this node itself (e.g. <this path>.snapshot()); …`. None of the 28 reruns sent an `automation` segment.
- **Suggested improvement:** A group title must not look like an identifier. Standard rule in `doc/standards/ai-vision-descriptors.md`.

### 2026-12-06 · EPIC-224 / US-2286 · Claude Haiku, Codex Luna (comprehension bank and gate)
- **Area:** $help (facts deleted by the trim)
- **What the agent expected:** These facts, which the trim had removed or moved behind `<member>.$help`: `menus[0].click(idOrLabel)` matching and `close()` (Menus body); the language for `addEditorPage("grid-json", …)`; the `push([{ type: "output.markdown", … }])` shape in the server instructions; "reusing the active browser page" for `openUrlInBrowserTab`.
- **What actually happened:** Extra calls, or a wrong score, on F6, E7, E2 and gate G.8.
- **How it was resolved:** Reworded once: a short Menus body, the grid-json/json example in the `addEditorPage` summary, the push example in the instructions, and "reusing the active browser page as a new tab". E2, E7 and G.8 are fixed. F6 scores better than baseline; its extra calls pay for a fallback (`window.screen`) that the baseline never gave.

### 2026-12-06 · EPIC-224 / US-2286 · Claude Haiku (comprehension bank A6)
- **Area:** $help (board secondary views)
- **What the agent expected:** That the secondary view's tab id is the `id` from `secondaryViews` (`"nav"`), or that a generic PagePanel (no elements) could not be driven at all.
- **What actually happened:** Round 1 scored W, P, P. The text said "board-secondary:<viewId> frames" but did not say that this string is the tab id.
- **How it was resolved:** Second reword: `tabs`, `switchTab` and the BoardEditor body give the id `"board-secondary:<viewId>"`, and the PagePanel help points at `pages[i].editor`. Round 2 scored C 3/3. It still makes 5–8 calls, all on whether a collapsed panel must be expanded first.
- **Suggested improvement:** Say in BoardEditor whether a secondary frame can be driven while its panel is collapsed.

### 2026-12-06 · EPIC-224 / US-2286 · Codex Luna (comprehension bank A4, N1)
- **Area:** $help / value size
- **What the agent expected:** A4: that the BrowserEditor body says `window.screen` cannot see web content (the fact lived only in WindowScreen). N1: one read of `boards` to give every root (the baseline printed all 76 boards with roots on every read).
- **What actually happened:** A4 scored P in one run of three. N1: the capped children carried no roots, and one run read `boards[0..75]` one by one (80 calls). Later runs called `boards.list()`, which is cut at the default `maxLength` (about 26,000 chars for 76 boards) and needs a second read.
- **How it was resolved:** A4: one clause in the BrowserEditor body, C 3/3. N1: the `childrenMore` pointer says the entries carry no roots, and `list()` says it is one read-only call that needs a higher `maxLength` for many boards. Now C 3/3 at 6 calls against a baseline of P at 3. The uncapped children were not restored: they cost 9,600 chars on every `boards` read.
- **Suggested improvement:** Give `list()` a compact shape, or give a concrete `maxLength` figure.

### 2026-12-06 · user report · AiVision Explorer board (persephone.call)
- **Area:** board `persephone.call()` / root members
- **What the agent expected:** That every root member the overview lists can be read from a board, as it can from the MCP `call` tool.
- **What actually happened:** Expanding `guides` failed with "has no AiVision descriptor". The MCP tool answers `guides`, `main` and `windows` in the main process; a board call goes straight to the hosting window, which lists those names but holds no value for them.
- **How it was resolved:** The board RPC (`src/main/board-host/rpc/main-owned-call.ts`) answers `guides` from the main process under the same `appScripting` grant, and rejects `main` and `windows` with a clear MCP-only error. The root summaries of `windows` and `main` say "(MCP only)". The VS Code extension already serves its own `guides` to boards.
- **Suggested improvement:** Script `app.call()` in the renderer has the same gap for `guides`.
