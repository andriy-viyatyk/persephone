# US-2670: Every type name and option in a member line is explained

Epic: [EPIC-292](../../epics/EPIC-292.md). Findings D1 and D2. Implement after US-2669.

## Goal

What `<member>.$help` prints is enough to use the member: no unexplained type name, no unnamed option. `npm run lint` keeps it so.

## Background

- `$help` of a member prints its `signature`, `summary` and `help`. Text rules: `doc/standards/ai-vision-descriptors.md`.
- `scripts/describe-tables-check.mjs` (run by lint) is AST only, 1357 lines. It never reads the text of a row, and its owner lists do not reach dialogs, menus, `ROOT_MEMBERS`, the main-process nodes, `events`, `clipboard` or `content-pipe`.
- `src/renderer/scripting/ai-vision/call-options.ts` names the options of each member; the values are compile checked against the `.d.ts`.

## Reproduction (dev app, port 7965)

| Call | Answer |
|---|---|
| `pages.showToolsHubPage.$help` | `showToolsHubPage(options?: { tab?: HubTabInput })` and the summary; no tab value |
| `fs.showOpenDialog.$help` | `showOpenDialog(options?: IOpenDialogOptions)`; no option name |
| `window.screen.count.$help` | `count(locator, options?)`; no option name |
| `proc.execute.$help` | `options?: IExecuteOptions`; `cwd`, `env`, `shell` appear nowhere |

A prototype over all of `src/` found 1036 static member rows. Type rule: **26 findings**. Option rule as the epic states it: 57 rows and about 140 names; 20 rows miss only `tabId`. With the recommended rule: **37 rows, 98 names**.

## The two rules

1. **Type.** A capitalized identifier in the signature of a visible row (quoted text ignored) that is not built into JavaScript must occur in the member's summary or help, or in the help of its node.
2. **Option.** Every option name that `call-options.ts` has for a visible member with an options parameter occurs in its signature, summary or help. `tabId` may also be explained by the node's help.

A row that several nodes list (the shared automation rows): a type name must be in the help of **each** node, because the reader on a host sees only that one. For `tabId` **one** node is enough (`window.screen` has no tabs).

Changes to the epic design, and why:

- `summary` counts, because `$help` prints it.
- `tabId` may come from the node: the `BrowserEditor` body says once that its members take it. Without this, 20 rows would get the line "Options: tabId." and nothing else. Only `tabId` may do so (one named constant, no list per member): a body match for `force`, `timeout`, `id` or `text` passes by accident.
- The remaining findings are useful: option names never printed anywhere (`ui`, `fs`, `proc`, catalog `sourceKey`), and `nth`, `timeout`, `force` on rows that print only `options?`.
- `…` in a signature needs no special case: the row's help lists the names.
- The `each` names of `fillForm` are not checked: a field's `options` are those of the named action.

**Built-in names** are derived, with no list: the top-level declarations of `lib.es*.d.ts` beside `ts.getDefaultLibFilePath({})`. Met today: `Function`, `RegExp`, `Promise`, `Date`. DOM libs are left out (stricter; `Node`, `Selection` could collide with our names). `Buffer` is not in them, so it is explained.

## Implementation plan

- [x] 1. Re-read `browser-editor-facade-definitions.ts` and `browser-automation-members.ts` after US-2669. Skip hidden rows (`waitForSelector`, `wait`, `exists`, `getText`); keep what US-2669 already wrote and add only what is still missing.
- [x] 2. Write the check (below), run lint, and record the findings (expect the tables below, minus what US-2669 fixed).
- [x] 3. Change the texts.
- [x] 4. Prove the check with bad rows, update the standard, run typecheck and lint, smoke test.

### Check: new file `scripts/lib/describe-row-text.mjs`

The script is too large for a second job, so the rules get their own file; it receives the script's parser, so row nodes are the same objects.

```js
export function createRowTextRules({ ts, files, source, declarationsByName, resolveImport })
// returns { checkTypeNames(diagnostics) -> rowCount, checkOptionNames(optionRows, diagnostics) }
```

- `memberRows()`: in every non-`.d.ts` file of `src/` (`filesUnder("src")`), each object literal with `name`, `kind: "method" | "property"` and `summary` or `signature`, plus the helper calls `method("x", signature, summary)` / `property("x", summary)` of `board-editor-facade-definitions.ts`. So a new table needs no registration. A row with a literal name and a signature that is not static text is a diagnostic; a builder with a computed name and no static signature (page-authored `app` rows) is skipped. Fewer than 900 rows is a diagnostic (shape changed).
- `staticText(expression, file)`: string, template with `${}`, `+`, conditional (both branches), a constant of the file or a relative import (`LOCATOR_GRAMMAR`), `.trim()` / call arguments. An unknown part is `""`.
- `nodeBodies(rows)`: a descriptor literal is an object with `members` and `help`, `kind` or a spread of a constant object (`...BROWSER_DESCRIPTION`, which supplies `help`). Follow `members` through arrays, spreads, conditionals, `.map()` and identifiers, as `collectMembers` does. An unknown form gives no body, which is only stricter (catalog, panel kind rows).
- `builtInNames()` and `typeNames(signature)`: remove `'…'` and `"…"` spans, match `/(?<![\w$.])[A-Z]\w*/g`.

Messages (the script exits 1, as for its other diagnostics):

```
<file>: <member>: signature names "<Type>", which neither the member nor its node's help explains; print the values, add "<Type>: { … }" to the help, or drop the name
<file>: <member>: option "<name>" (call-options.ts) is not in its signature, summary or help
```

Changes in `scripts/describe-tables-check.mjs` (about 10 lines):

- `readOptionTable`: add `names` (the keys of the `names` literal) to each entry.
- `checkCallOptions`: collect `Map<row.node, { row, names: Set }>` for every row after `withOptions.add(key)` and every `OPTION_ROW_TABLES` row that has an entry, then call `checkOptionNames` once. A shared row under `editor.` and `window.screen.` unions the names and is reported once.
- Run section: create the rules, call `checkTypeNames(diagnostics)`, add the row count to the success line; extend the header comment.

### Texts: type findings (all 26)

| Member (file) | Type | New text |
|---|---|---|
| `fillForm` (automation members) | `IBrowserFormField` | `fillForm(fields)`; help already describes a field |
| `getById` (`namespaces/editors.ts`) | `EditorView` | `getById(id)`; "Editor information by id, as listed by getAll()." |
| `watch` (`namespaces/fs.ts`) | `IFsWatchBatch` | `callback: (batch) => void`; help "batch is { changes: [{ path, type: 'created' \| 'changed' \| 'deleted' \| 'moved', to? }], rescan?, ended? }." |
| `writeBinary` (fs) | `Buffer` | keep; help "data is a Node Buffer, which `call` cannot pass: use script.execute." |
| `showOpenDialog` (fs) | `IOpenDialogOptions` | `(options?: { title, defaultPath, filters, multiSelect })`; help "filters: [{ name, extensions }], extensions without dots." |
| `showSaveDialog` (fs) | `ISaveDialogOptions` | `(options?: { title, defaultPath, filters })`; same help |
| `showFolderDialog` (fs) | `IFolderDialogOptions` | `(options?: { title, defaultPath })` |
| `execute` (`namespaces/proc.ts`) | `IExecuteOptions` | `execute(command, options?: { cwd, env, shell, name }) -> { jobId }` |
| `confirm` (`namespaces/ui.ts`) | `IConfirmOptions` | `options?: { title, buttons, defaultButton }` |
| `input` (ui) | `IInputOptions` | `options?: { title, value, buttons, selectAll }` |
| `password` (ui) | `IPasswordOptions` | `(options?: { mode: 'encrypt' \| 'decrypt' \| 'change', message })` |
| `notify` (ui) | `NotificationType` | `type?: 'info' \| 'success' \| 'warning' \| 'error'`; help starts "type defaults to info." |
| `textDialog` (ui) | `ITextDialogOptions` | `(options: { title, text, buttons, readOnly, options, width, height })`; help "options are editor settings: { language, wordWrap, minimap, lineNumbers }." |
| `highlightElement` (ui) | `IHighlightOptions` | `options?: { title, text, all, scroll, id }` |
| `getDisplays` (`namespaces/window.ts`) | `IWindowDisplay` | `getDisplays()`; help adds "Returns [{ index, id, bounds, workArea, scaleFactor, primary, current, label? }]." |
| `moveToDisplay` (window) | `IWindowMoveResult` | drop `-> …`; help adds "Returns { display, bounds, maximized, fullscreen }." |
| `listEntries` (`ArchiveEditorFacade.ts`) | `IArchiveEntry` | `listEntries()`; help "Each entry: { path, isDirectory, size, mtime }." |
| `getManifest` (`board-editor-facade-definitions.ts`) | `IBoardManifest` | `getManifest()` |
| `reload` (board) | `IBoardReloadResult` | `reload()`; "Reload; returns { refreshed, pageId, frameReady, renderState }, with cancelled: true when the user declined." |
| `storageState` (browser definitions) | `IBrowserStorageState` | `storageState()`; help adds "Returns { cookies, origins: [{ origin, localStorage, sessionStorage }] }." |
| `route` (browser) | `BrowserRouteAction` | no change: the help that US-2669 wrote starts with "BrowserRouteAction is …", so the rule passes |
| `listItems` (`FolderViewEditorFacade.ts`) | `IFolderItem` | `listItems()` |
| `openItem` (folder view) | `IFolderItem` | `openItem(item)`; "Open one of items; navigates this page." |
| `dialogResult` (`LogViewEditorFacade.ts`) | `ILogDialogResult` | `dialogResult(id)`; "Poll a question's answer by its dialog id: { id, status, entry? }." |
| `openLinks` (`PageCollectionWrapper.ts`) | `ILink` | `openLinks(links: (string \| { title, href })[], title?)` |
| `showToolsHubPage` (pages) | `HubTabInput` | `options?: { tab: 'editors' \| 'search' \| 'tools' \| 'site-extensions' }` (the deprecated value is not printed) |

### Texts: option findings not fixed above (28 rows)

"Add" means: append this to the member's `help` (create it when there is none).

| Member | Missing | New text |
|---|---|---|
| `count` | nth | add "Options: nth (count only that match), tabId." |
| `allInnerTexts` | nth | add "Options: nth (only that match), tabId." |
| `isVisible`, `isEnabled`, `isChecked`, `innerText` | nth | add "Options: nth (zero-based, picks one of all matches), tabId." |
| `boundingBox` | nth | add "Options: nth, tabId." |
| `query` | nth | add "Options: fields, nth, tabId." |
| `screenshot` | nth | add "Options: target, fullPage, format, quality, nth, timeout, tabId." |
| `uncheck` | common options | add "Options: nth, timeout, force, position, modifiers, hoverFirst, synthetic, tabId." |
| `clear` | common options | add "Options: submit, slowly, nth, timeout, force, synthetic, tabId, as in type()." |
| `keyDown`, `keyUp` | target, focus, … | add "Options: target, focus, nth, timeout, synthetic, tabId, as in pressKey()." |
| `mouseMove` | all but steps | "Other options as mouseDown." becomes "Options: steps, position, modifiers, nth, timeout, force, tabId; the button and nativeMenu options have no effect here." |
| `mouseUp` | all | add "Options: button, position, modifiers, nth, timeout, force, tabId. nativeMenu has no effect: mouseDown decides it." |
| `dragTo` | button, clickCount, nativeMenu | add "Options: steps, holdMs, tabId. button, clickCount and nativeMenu are accepted but have no effect: it is always one left-button drag. window.screen takes steps and holdMs only." |
| `back`, `forward`, `reload`, `waitForNavigation`, `waitForURL` | waitUntil, timeout | signature `options?: { waitUntil, timeout }` (unless US-2669's help already names both) |
| board `dialogs` | policy | "Pending JavaScript dialogs; a board has no dialog policy." (the key `editor.dialogs` is shared with the browser, which has one) |
| board `handleDialog` | tabId | `handleDialog(accept, promptText?, options?: { tabId })` |
| `push` (`BoardInfoEditorFacade.ts`) | message, pullRequest | `push(options: { include, message, pullRequest })` |
| `languages.get` | offset, limit | `get(code) \| get(code, area, options?: { offset, limit })` |
| `capabilities.handlers` | representation | `handlers(id, filter?: { mime, representation })` |
| `install` (both catalogs, `namespaces/catalog.ts`) | sourceKey, version | `install(id, options?: { sourceKey, version })` |

The code ignores some typed options, and the texts say so: `mouseMove` reads neither `button` nor `nativeMenu`,
`mouseUp` does not read `nativeMenu`, and `dragTo` (`dispatchDragPoints` in `automation/drag.ts`) always drags with one
left-button press. Removing them from the `.d.ts` types would be a code change outside this task.

Example:

```ts
// before
{ name: "showFolderDialog", …, signature: "showFolderDialog(options?: IFolderDialogOptions)", … }
// after
{ name: "showFolderDialog", …, signature: "showFolderDialog(options?: { title, defaultPath })", … }
```

### Prove the check (temporary edits, then restore; no unit test)

`node scripts/describe-tables-check.mjs; echo "exit $?"` must print the message and `exit 1` for each, and `exit 0` after the restore. Record the lines here.

1. `namespaces/ui.ts`: `clearHighlights(id?)` to `clearHighlights(id?: HighlightId)`.
2. `menus/index.ts`: `click(idOrLabel)` to `click(idOrLabel: MenuKey)` (a table the old lists do not reach).
3. `namespaces/fs.ts`: remove `title, ` from the new `showSaveDialog` signature.

Result: each of the three gave its message and `exit 1` (`"HighlightId"` in `ui.ts`, `"MenuKey"` in
`menus/index.ts`, option `"title"` of `showSaveDialog` in `fs.ts`); the restored tree gave `exit 0`, 1044 member rows.
The first run, before the texts changed, had 25 type findings (`route` was already fixed by US-2669).

### Standard and smoke test

- `doc/standards/ai-vision-descriptors.md`: §2 "Keep a type name only when the summary or help explains it"; §9 two bullets for the two rules, the derived built-ins and `tabId`.
- UI tests: none. No test reads these signatures (searched `integration-test/tests`), and lint is the check.
- Smoke: read `fs.showOpenDialog.$help`, `pages.showToolsHubPage.$help`, `ui.notify.$help` and `window.screen.count.$help` in the dev app.

## Concerns

| Concern | Decision |
|---|---|
| A common word (`all`, `id`, `text`) in prose satisfies the option rule | Accept: the rule proves presence, not wording |
| A new `.d.ts` option is added to the table but not the text | Caught: that is the rule |
| Body association misses a table | Fails toward strict: the author names it in the member help |
| Type names in property summaries (`items`) are not checked | Out of scope: the epic rule is about signatures |
| Longer member lines in the browser hint | Browser changes are mostly in `help`, which lists do not print; measure the hint if US-2669 left little room under 3 % |

## Acceptance criteria

- [x] Lint fails on an unexplained type name and on an unnamed option, in any member table of `src/`.
- [x] Lint passes with no per-member exception list.
- [x] The four calls under Reproduction print the values or names (dev app). The first browser hint of an incognito page
      went from 9,359 to 9,283 characters, its `$help` from 11,323 to 11,278.
- [x] `npm run typecheck` and `npm run lint` pass (both exit 0, with the US-2672 changes in the tree).

## Files changed

| File | Change |
|---|---|
| `scripts/lib/describe-row-text.mjs` | new: the two rules |
| `scripts/describe-tables-check.mjs` | call them |
| `ai-vision/namespaces/{capabilities,catalog,editors,fs,languages,proc,ui,window}.ts`, `ai-vision/browser-automation-members.ts` | texts |
| `api-wrapper/{ArchiveEditorFacade,BoardInfoEditorFacade,FolderViewEditorFacade,LogViewEditorFacade,PageCollectionWrapper}.ts`, `api-wrapper/board-editor-facade-definitions.ts`, `api-wrapper/browser/browser-editor-facade-definitions.ts` | texts |
| `doc/standards/ai-vision-descriptors.md` | §2, §9 |

Paths without a root are under `src/renderer/scripting/`.

## Files that need no change

`call-options.ts`, the `.d.ts` files, dialogs, menus, panels, `root.ts`, `src/main/mcp/` (no findings), `assets/guides/`.
