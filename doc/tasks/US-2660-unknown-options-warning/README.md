# US-2660: Unknown options give a warning

**Epic:** [EPIC-289](../../epics/EPIC-289.md) · **Finding:** M1 of the
[ai-vision review](../../reviews/ai-vision-review-2026-12-26.md) · **Status:** done, reviewed with the epic

## Goal

A `call` that passes an option name the method does not know keeps its result and gains the envelope's `warning`:
`Unknown option "tiemout" for click. Did you mean "timeout"?` Scripts and boards see no change.

## Background

- The renderer entry for an agent's `call` is `aiCall` (`src/renderer/scripting/ai-vision/call.ts`). Boards use
  `resolveAiCall` and scripts use `app.call` (`AppWrapper.ts`), so a rule placed in `aiCall` reaches only agents.
- The envelope already has `warning`. `toCallResult` (`src/main/mcp/tools/call-tools.ts`) prints it also next to an
  error, and `DELIVERED_KEYS` in `call.ts` contains it, so a kept result keeps it.
- `src/shared/ai-vision-call-policy.ts` already finds a member from the path and the arguments without walking the
  tree (`parseCallTarget`, `CALL_MEMBER_POLICY`, keyed by member path). This task uses the same method.
- Main-process nodes (`src/main/mcp/ai-vision/`) need nothing: no method there takes an options object.
- The library does not export its near-name helper (`core/member-suggestion` is not in `index.d.ts`), and Persephone
  has none.

## Reproduction (dev app, own incognito page, loopback server)

| Call | Result today |
|---|---|
| `editor.click("#save", { tiemout: 5 })` | success, `null`, 106 ms |
| `editor.snapshot({ interactve: true })` | success, the tree |
| `editor.count("#save", { nht: 1 })` | success, `1` |
| `editor.navigateAndWait(url, { timeout: 8000, waitUtnil: "load" })` | success, status 200 |
| `editor.waitFor({ selector: "#nothing", timeot: 100, timeout: 300 })` | timeout error; nothing about `timeot` |
| `pages.showBrowserPage({ bogusOption: 1, incognito: true })` | success, `null` |

The defect exists.

## Design

### Owner

New module `src/renderer/scripting/ai-vision/call-options.ts`: the table of known option names, the classification of
a path, and the warning text. `aiCall` calls one function, `unknownOptionsWarning(path, args)`, before the call.
No method, facade or descriptor changes.

It reads only the path and the arguments (`args` and inline literals). It never walks the object tree, so it works
for pending, failing and kept calls.

### Why not the other places (evidence)

| Place | Result |
|---|---|
| Approval hook of `resolveCall` (`IApprovalOptions.approve`) | It gives the member row and the arguments, but **it walks the path again** after the hook answers (`walk.js`: `guarded` → `checkAgain` → `walkAgain`), always. Measured with a test tree: `pages["a"].editor.click` reads `pages` 1 → 2 times, the item and `editor` 1 → 3 times (calls are not repeated). In the dev app it **broke a working call**: `pages[id].editor.storage.set(…)` answered `changed`, "…editor.storage became another object", and did not run, because the facade is new on each read and the sub-facade is cached inside it. |
| Patch `Walk.prototype.perform` | Private API of the library, behind a deep import. The dev server pre-bundles `ai-vision` (`node_modules/.vite/deps/ai-vision.js`), so a deep import would be a second copy of the class (inferred, not tried). |
| Wrap `provide` in each descriptor | About 20 descriptor edits, and singletons (`fs`, `ui`, `proc`) have no per-call place to put the note. |
| A field on the member row | The row cannot be looked up without the walk. So the names live in a table keyed by member path, like `CALL_MEMBER_POLICY`. |

### Where the names come from

The signatures shorten lists with "…", so they are not a source. Each table entry takes its names from the `.d.ts`
method signature through a type, so `npm run typecheck` fails on a missing or an extra name:

```ts
type OptionObject<V> = Exclude<NonNullable<V>, string | number | boolean | readonly unknown[] | ((...args: never[]) => unknown)>;
type ArgumentAt<F, P extends number> = F extends (...args: infer A) => unknown ? OptionObject<A[P]> : never;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
type OptionNames<F, P extends number> = Record<KeysOfUnion<ArgumentAt<F, P>> & string, true>;

// one entry
click: { at: 1, names: { button: true, /* … */ } satisfies OptionNames<IAutomationMethods["click"], 1> },
```

Tried with `tsc --strict` against the real `.d.ts`: a missing name gives TS1360, an extra name TS2353; a union of two
methods (`IBrowserEditor["dialogs"] | IBoardEditor["dialogs"]`), an intersection (`BrowserRouteOptions & { tabId }`),
a nested type (`ISiteExtensions["catalog"]["install"]`) and an overload (`ILanguages["get"]`) work.

A generated names file was rejected: it needs a generator, a checked-in output and a staleness check, and gives no
more safety than `satisfies`.

### Keys and classification

Export `parseCallTarget` from `ai-vision-call-policy.ts` (no second path parser). For every segment that is a call
(inline arguments, or `args` on the last segment) the key is:

- after the first `editor` under `page` / `pages`: `editor.<names>` (nothing under `editor.app`);
- after `window.screen`: `window.screen.<names>`;
- else the member names from the root (`pages.showBrowserPage`, `fs.showOpenDialog`, `script.result`).

An index segment inside the key part, `$help` or `$describe` gives no key. No key means no warning.

### Which argument

Only the plain object at the entry's position is checked, and only its own top-level keys. Nested values (`args`,
`env`, `headers`, `params`, `position`) and locator objects are never read. Values are never read.

Two special entries:

- `editor.fillForm`: position 0 is an array. Check each field's keys (`name`, `locator`, `action`, `value`,
  `options`) and the keys of its `options` (union of the type, select and check option types).
- `editor.push` (Board Info) has the same name as the log view's `push(entry)`, whose argument is a free-form object.
  The entry carries `marker: "include"` (a required key of its options): without it, nothing is checked.

`editor.*` entries shared by browser and board use the union of both types. `window.screen` takes the automation
entries too (the members it inherits are the same types); only the members it declares itself have their own entry,
typed from `IWindowScreen` (`window.screen.clickAt` has an empty list: it takes no options).

### The table

`editor.` keys (shared automation; `window.screen.` has the same members from `IWindowScreen`, checkClick absent in
`click`). Types are from `api/types/browser-editor.d.ts` / `automation.d.ts`.

| Members | Position | Type: names |
|---|---|---|
| `focus` | 1 | `IBrowserActionOptions`: tabId, nth, timeout, force |
| `check`, `uncheck` | 1 | `IBrowserCheckOptions` (new): the four above plus position, modifiers, hoverFirst, synthetic |
| `click` | 1 | `IBrowserClickOptions`: tabId, button, clickCount, nativeMenu, modifiers, position, force, hoverFirst, checkClick, synthetic, nth, timeout |
| `hover` | 1 | `IBrowserHoverOptions`: tabId, position, modifiers, force, synthetic, nth, timeout |
| `type` / `clear` | 2 / 1 | `IBrowserTypeOptions`: tabId, slowly, submit, synthetic, nth, timeout, force |
| `select` | 2 | `IBrowserSelectOptions`: tabId, nth, timeout, force |
| `pressKey`, `keyDown`, `keyUp` | 1 | `IBrowserKeyboardOptions`: tabId, target, nth, timeout, synthetic, focus |
| `count`, `isVisible`, `isEnabled`, `isChecked`, `innerText`, `allInnerTexts`, `boundingBox` | 1 | `IBrowserLocatorReadOptions`: nth, tabId |
| `query` | 1 | `IBrowserQueryOptions`: nth, tabId, fields |
| `waitForFunction` | 1 | args, timeout, polling, tabId |
| `evaluate` | 1 | tabId, args |
| `waitFor` | 0 | `IWaitForOptions`: selector, state, text, textGone, time, timeout, tabId |
| `snapshot` | 0 | tabId, root, interactive, maxNodes, maxChars, values |
| `clickAt` | 1 | `IBrowserCoordinateOptions`: tabId, button, clickCount, nativeMenu |
| `dragTo` | 1 | the four above plus steps, holdMs |
| `mouseDown`, `mouseUp` | 1 | `IBrowserPointerOptions`: tabId, nth, timeout, force, position, modifiers, button, nativeMenu |
| `mouseMove` | 1 | the above plus steps |
| `wheel` | 2 | `IBrowserWheelOptions`: tabId, nth, timeout, force, modifiers, position |
| `drag` | 2 | `IBrowserDragOptions`: tabId, position, targetPosition, modifiers, force, nth, timeout, steps, holdMs |
| `setInputFiles` | 2 | `ITabOption`: tabId |
| `screenshot` | 0 | tabId, target, fullPage, format, quality, nth, timeout |
| `networkRequests` | 0 | tabId, includeBodies, maxBodyBytes |
| `waitForResponse` | 1 | timeout, tabId, includeBody, maxBodyBytes |
| `consoleMessages` / `pageErrors` | 0 | tabId, since, level / tabId |
| `fillForm` | 0 | see above |

Browser, board and other editors (`editor.` keys):

| Members | Position | Names |
|---|---|---|
| `navigateAndWait` / `back`, `forward`, `reload`, `waitForNavigation` / `waitForURL` | 1 / 0 / 1 | waitUntil, timeout, tabId |
| `waitForSelector` | 1 | state, timeout, tabId |
| `getText`, `getValue`, `getHtml`, `exists` / `getAttribute` | 1 / 2 | tabId |
| `fullscreen`, `addInitScript`, `removeInitScript`, `unroute` / `handleDialog` | 1 / 2 | tabId |
| `exitFullscreen`, `unrouteAll`, `storageState`, `clearInitScripts`, `clearViewport` | 0 | tabId |
| `dialogs` | 0 | tabId, policy |
| `route` | 2 | times, method, resourceTypes, tabId |
| `waitForDownload` | 0 | timeout |
| `setViewport` | 0 | tabId, width, height, deviceScaleFactor |
| `attachTestExtension` | 0 | host, name, scriptPath, source, params |
| `clock.install` | 0 | now |
| `storage.clear` / `storage.set` | 0 / 2 | prefix, area / area |
| `read` (image) | 0 | maxDimension |
| `publish` / `push` (marker `include`) / `release` | 0 | sourceKey, include, pullRequest / include, message, pullRequest / include, version, notes, pullRequest |
| `updateLink` | 1 | title, category, url |

Hidden Playwright aliases point at the same entry: `dblclick`→`click`, `fill`→`type`, `press`→`pressKey`,
`goto`→`navigateAndWait`, `selectOption`→`select`, `setChecked`→`check` (position 2), `textContent`→`getText`,
`inputValue`→`getValue`, `goBack`→`back`, `goForward`→`forward`.

Namespaces (full path keys; types from `api/types/<name>.d.ts`):

| Key | Position | Names |
|---|---|---|
| `pages.navigatePageTo` | 2 | revealLine, highlightText, forceTextEditor |
| `pages.openDiff` | 0 | firstPath, secondPath |
| `pages.showMcpInspectorPage` | 0 | url, name, autoConnect (the last two new in the `.d.ts`) |
| `pages.showToolsHubPage` | 0 | tab |
| `pages.showBrowserPage` | 0 | profileName, incognito, tor, url |
| `pages.openUrlInBrowserTab` / `pages.openUrl` | 1 | incognito, profileName, external / editor |
| `fs.watch` | 2 | recursive, debounceMs |
| `fs.showOpenDialog` / `showSaveDialog` / `showFolderDialog` | 0 | title, defaultPath, filters, multiSelect / without multiSelect / title, defaultPath |
| `proc.execute` | 1 | cwd, env, shell, name |
| `ui.confirm` / `ui.input` | 1 | title, buttons, defaultButton / title, value, buttons, selectAll |
| `ui.password` / `ui.notify` | 0 / 2 | mode, message / persistent |
| `ui.textDialog` | 0 | title, text, buttons, readOnly, options, width, height |
| `ui.highlightElement` | 2 | text, title, all, scroll, id |
| `ui.guide.step` | 2 | buttons, timeoutMs (no `.d.ts`; typed by hand) |
| `window.moveToDisplay` | 1 | maximize, fullscreen |
| `window.screen.recording.start` | 0 | region, openPlayer, hideStatusChrome |
| `boards.createShortcut` | 1 | linkPath, overwrite |
| `boards.downloadPublished` / `installPublished` | 1 | dir, version, sourceKey |
| `capabilities.handlers` | 1 | mime, representation |
| `languages.get` / `english` / `save` | 2 / 1 / 1 | offset, limit / offset, limit / merge |
| `menuFolders.add` | 0 | name, path, files |
| `siteExtensions.create` | 1 | name, hosts, fetchHosts, requestRules, description |
| `siteExtensions.catalog.install` / `tools.catalog.install` | 1 | sourceKey, version |
| `script.result` | 1 | timeoutMs (no `.d.ts`; typed by hand) |

`script.execute` has no options object (`code, pageId, language` are positional). `capabilities[...]` payloads,
`.app` models, log entries, grid rows, `cookies` and headers have no entry.

### Option names that the code reads and the `.d.ts` did not declare

| Member | Names | Evidence | Decision |
|---|---|---|---|
| `check`, `uncheck` | position, modifiers, hoverFirst, synthetic | `automation/mouse.ts` `checkState`, `action-pipeline.ts`, `locator.ts` | Add `IBrowserCheckOptions` |
| `pages.showMcpInspectorPage` | name, autoConnect | `mcp-inspector-pages.ts` | Add to `IPageCollection` |
| navigation, click family, snapshot, `navigatePageTo`, `showBrowserPage` | kind, urlPattern, adoptInProgress, reveal, stableWaitMs, host, prefix, title, pipe, openedByAgent | internal plumbing | Leave undeclared; an agent that passes one is warned |

`board-editor.d.ts` declares less for `clickAt` / `dragTo` than the shared code accepts; the union with the browser
types covers it, no change.

### Warning text

- Near name (the library's rule: same name in another case, else edit distance 1, or 2 for names of 5+ characters;
  the library does not export it, so `call-options.ts` has the one copy):
  `Unknown option "tiemout" for click. Did you mean "timeout"?`. A short name with swapped letters (`nht` for `nth`)
  is two edits, so it lists the options instead.
- No near name (all such names of one object together):
  `Unknown option "bogusOption" for showBrowserPage. Its options: incognito, profileName, tor, url.`
  Plural: `Unknown options "a", "b" for …`. Empty list: `… for clickAt, which takes no options.`
- `fillForm`: `Unknown option "slowyl" for fillForm field 1. Did you mean "slowly"?`
- One `warning` string, one line per sentence. At most 5 names per object, then `and N more`. A name is quoted with
  `JSON.stringify`, invisible format characters removed, cut at 40 characters. **A value is never printed.**

What the agent gets (separate content blocks, `_meta["persephone/blocks"]` = `body`, `warning`, then `hint`):

```
null
Warning: Unknown option "tiemout" for click. Did you mean "timeout"?
```

For a failed call:

```
Error: Timed out waiting for attached selector "#nothing" after 305 ms (timeout 300 ms). (resolved up to "pages[\"…\"].editor")
Warning: Unknown option "timeot" for waitFor. Did you mean "timeout"?
```

## Implementation plan

- [x] 1. Write the UI tests (below) and see the named ones fail.
- [x] 2. `src/shared/ai-vision-call-policy.ts`: export `parseCallTarget` and `ICallTarget`. No behavior change.
- [x] 3. New `src/renderer/scripting/ai-vision/call-options.ts`:
  - the types above; entry `{ at, names, each?, marker? }` (`each` = the nested `options` names of `fillForm`);
  - four object literals the lint can read: `AUTOMATION_OPTIONS` (prefix `editor.`), `EDITOR_OPTIONS`
    (`editor.`), `SCREEN_OPTIONS` (`window.screen.`), `ROOT_OPTIONS` (full keys), and
    `ALIAS_OPTIONS` (`goto: "navigateAndWait"`, … ; `setChecked` with position 2); compose one `Map`;
  - `export function unknownOptionsWarning(path: string, args?: readonly unknown[]): string | undefined`
    (classification, plain-object test, near name, text). It never throws.
  - `ScriptNode` / `GuideNode` types are hand-written literals (`{ timeoutMs: true }`), no import needed.
- [x] 4. `call.ts`:

```ts
// before
return delivery.envelope && !resolved.error ? deliveredResult(request.path, delivery) : resolved;
// after (optionWarning = unknownOptionsWarning(request.path ?? "", request.args), computed once at the top of aiCall)
const answer = delivery.envelope && !resolved.error ? deliveredResult(request.path, delivery) : resolved;
return withWarning(answer, resolved.reason ? undefined : optionWarning);   // a refused path called nothing
```

`withWarning(result, text)` appends to an existing `warning` with `"\n"`. Apply it also to the two pending answers
built in `aiCall` (`raced.kind === "dialog"` and `"running"`), so the typo is told at once.
- [x] 5. `src/main/mcp/tools/call-tools.ts`: where a native dialog replaces the answer (`response.result = { path,
  pending: true, runId, attention, … }`), keep `warning`:
  `...(result.warning ? { warning: result.warning } : {})`.
- [x] 6. `.d.ts`: `browser-editor.d.ts` add `IBrowserCheckOptions extends IBrowserActionOptions { position?;
  modifiers?; hoverFirst?; synthetic? }` and use it in the `check`/`uncheck` variant of `IBrowserFormField`;
  `automation.d.ts` `check` / `uncheck` take it; `pages.d.ts` `showMcpInspectorPage(options?: { url?; name?;
  autoConnect? })`; `window.d.ts` rename the first parameter of `IWindowScreen.dragTo` from `options` to `points`
  (it is not an options object). The dev server copies the files to `assets/editor-types/`.
- [x] 7. `browser-automation-members.ts`: the `check` row help lists position, modifiers, hoverFirst, synthetic.
- [x] 8. `scripts/describe-tables-check.mjs`, new rule:
  - read the four tables and the alias map (AST: keys, `at`, and the `OptionNames<I["member"] …, N>` text of
    `satisfies`);
  - every visible method row of the checked owners whose `.d.ts` signature has a parameter named `options`, `opts`,
    `filter` or `timing`, **or typed by an object literal or an `…Options` / `…Filter`**, needs an entry (key = call path
    of the owner + member) at that position. So `openDiff`, `updateLink` and `menuFolders.add` are found by their type.
    Required coordinates (`clickAt.position`, `dragTo.points`) are listed in `NOT_OPTION_PARAMETERS` with a reason;
  - the entry's `satisfies` type names the interface that declares the method, for each host (so a board's own
    signature must be in the union);
  - every `I["member"]` in an entry names the key's member and `N` is the entry's `at`;
  - every key has a descriptor row and an options parameter (stale entries fail). `catalog.install` rows come from
    `catalog.ts`; `script.result` and `ui.guide.step` have no `.d.ts` and are listed in `HAND_TYPED_OPTIONS`;
  - each alias whose provider arrow has an `options` parameter is in `ALIAS_OPTIONS` at that position.
  `fillForm` is added by hand (its argument is a list).
- [x] 9. `doc/architecture/scripting/agent-call.md` (one paragraph) and `doc/standards/ai-vision-descriptors.md` §9
  (the new lint rule).
- [x] 10. Run the tests, `npm run typecheck`, `npm run lint`.

## UI tests

New module `integration-test/tests/core/mcp/unknown-options.test.mjs`. A local `raw(ctx, path, args)` helper reads
`ctx._getClient().rawCall` and returns the `body`, `warning`, `error` blocks by `persephone/blocks` (as
`tests/core/scripting/pending-calls.test.mjs` does). Browser tests open `browser/automation/actions-click.html`
with `openBrowserPage` and close it in `finally`.

| Test name | Steps | Without the fix |
|---|---|---|
| `unknown options: a misspelled click option is named with a suggestion` | `click("#pad", { tiemout: 5 })`; warning equals the click text; `evaluate` shows one `click` event | fails |
| `unknown options: a name with no near name lists the options` | `window.screen.snapshot({ bogusOption: 1234567 })`; warning lists `tabId`, `interactive`; no `1234567` in it | fails |
| `unknown options: inline literals and aliases are checked` | path `…editor.snapshot({"interactve":true})`; `goto(url, { waitUtnil: "load" })` | fails |
| `unknown options: a failing call keeps its error and gains the warning` | `waitFor({ selector: "#nothing", timeot: 1, timeout: 300 })`; `isError`, error block and warning block | fails |
| `unknown options: fillForm names a wrong field key and field option` | fixture `editable.html` (or any input); field with `vale: 1` next to a `check`/`type` action and `options: { slowyl: true }` | fails |
| `unknown options: a pending call and its kept result keep the warning` | `ui.confirm("US-2660", { titel: "x" })` → pending has the warning; `dialogs[0].click ["OK"]`; `script.result(runId)` has it | fails |
| `unknown options: a misspelled storage option warns and the value is still set` | `editor.storage.set("k", "v", { are: "local" })`; warning; `evaluate` reads `v` | fails |
| `unknown options: correct calls and free-form objects get no warning` | `click("#pad", { timeout: 2000 })`; `click({ role: "button", name: "Pad" })`; `evaluate(fn, { args: [{ tiemout: 1 }] })`; a log-view page: `editor.push({ type: "output.text", text: "x" })` | passes (guard) |
| `unknown options: a script that passes an unknown option gets no warning` | `script.execute` with `return await page.editor.count("body", { nht: 1 })` and the page id; same result, no warning block | passes (guard) |

Run: `npm run test:ui -- --area core/mcp --test "unknown options" --with virtual-desktop --desktop 2`.

## Test runs

`npm run test:ui -- --area core/mcp --test "unknown options" --with virtual-desktop --desktop 2`

- Before the change: 2 passed (the two guards), 7 failed (no `warning` block), 0 skipped.
- After the change: 9 passed, 0 failed, 0 skipped.

`npm run typecheck` and `npm run lint`: exit 0 (142 option-name keys).

## Drift checks (throwaway edits, restored)

| Edit of `call-options.ts` | Result |
|---|---|
| Entry `hover` removed | lint fails: `editor.hover` (browser and board) and `window.screen.hover` have no entry |
| Entry `bogusMember` added | lint fails: stale, no descriptor row, takes no options |
| Extra alias; `fs.watch` at 1; `IBoardEditor["dialogs"]` dropped | lint fails on each of the three |
| `holdMs` removed from `window.screen.dragTo` | typecheck fails (TS1360) |

An in-memory compile also added an extra name to every typed entry and removed one from every entry: each of the 119
entries is rejected, so none of them is checked against `any`.

## Concerns (decided)

1. **Browser or board is not visible in the path.** `editor.*` uses the union, so a board stays silent for
   `dialogs({ policy })`, `networkRequests({ includeBodies })` and `reload(options)`. Accepted: a missed warning,
   never a wrong one.
2. **Unusual spellings** (`page["editor"]`, a node kept as a value) give no warning. Accepted.
3. **Another editor method may reuse a table name with a free-form object.** Today only the log view's `push`
   does (handled by `marker`). A new one is caught only by review: the lint rule checks options parameters, not
   free-form ones.
4. **Members that already reject unknown names** (`route`, `window.moveToDisplay`) show their error and the warning.
5. **`window.screen` members typed with `tabId`** ignore it without a word. The names follow the `.d.ts`; narrowing
   `IWindowScreen` is not part of this task.
6. **Tips and truncation** are unchanged: the warning is not an error and is added after the result is shaped. The
   request log shows the answer as the agent got it, so it shows the warning too, as it does any `warning`.
7. **Boards and scripts** never reach `aiCall`, so they see no change. No `window.persephone` change, no bridge bump.

## Acceptance criteria

- The review's three calls answer with their result and a `warning` naming the option.
- A correct call, a free-form object and a script call have no warning.
- A failed or pending call, and its kept result, carry the warning; no value appears in it.
- `npm run typecheck` fails when a name is missing or extra; `npm run lint` fails when an options method has no
  entry.

## Files changed

| File | Change |
|---|---|
| `src/renderer/scripting/ai-vision/call-options.ts` | New owner module |
| `src/renderer/scripting/ai-vision/call.ts` | Add the warning to the envelope |
| `src/renderer/automation/AutomationSurface.ts` | `check` / `uncheck` take `IBrowserCheckOptions` |
| `src/renderer/api/window/window-screen.ts` | `dragTo` parameter renamed to `points` |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | `showMcpInspectorPage` signature |
| `doc/architecture/key-files/scripting.md` | Row for `call-options.ts` |
| `src/shared/ai-vision-call-policy.ts` | Export `parseCallTarget` |
| `src/main/mcp/tools/call-tools.ts` | Keep `warning` on a native-dialog pending answer |
| `src/renderer/api/types/{browser-editor,automation,pages,window}.d.ts`, `assets/editor-types/*` | Option types |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | `check` help |
| `scripts/describe-tables-check.mjs` | Drift rule |
| `doc/architecture/scripting/agent-call.md`, `doc/standards/ai-vision-descriptors.md` | Notes |
| `integration-test/tests/core/mcp/unknown-options.test.mjs` | New tests |

## Files that need no change

`node_modules/ai-vision`, `root.ts`, the editor facades, the namespace descriptors, `AppWrapper.ts`,
`src/renderer/api/boards/board-host-rpc.ts`, `src/renderer/api/mcp/call-command.ts`, `src/main/mcp/ai-vision/*`.
