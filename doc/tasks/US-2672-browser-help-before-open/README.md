# US-2672: Read the help of a browser page before one is open

**Epic:** [EPIC-292](../../epics/EPIC-292.md), finding D6. **Starts after:** US-2669. **Runs with:** US-2670.

## Goal

`editors["browser-view"].$help` and `<member>.$help` explain the browser page while no page is open. Nothing is opened or read.

## Background

- `src/shared/ai-vision-refused-help.ts`: the library refuses every step from a `restricted` node; `resolveHelpAlways` answers a
  help-only path over stand-ins made from `$describe` of the refused node. `declareRefusedChild` (keys `"Kind.member"`) explains
  a child of a refused node.
- `BrowserEditorFacade.ts` already declares the static browser descriptor for `"Page.editor"` of a refused page.
- `ai-vision/namespaces/editors.ts`: `describeEditorRegistry` has methods and `languages`, no `index`, no `children`.
- Library (`dist/core/walk.js`): with `descriptor.index`, `editors["x"]` asks `index("x")`; `$help` / `$describe` of a
  restricted node is no step from it, so the library answers it itself. `help-search.js` prints a restricted child line and
  does not enter it. `$help` records nothing as seen; a plain read and every error hint do.
- Loading: `call.ts` → `ScriptContext` → `AppWrapper` → `PageWrapper` → `register-editor-facades` already loads the facade.
  No new module is loaded and no import zone is involved.

## Reproduction (dev app, no browser page open)

| Call | Answer today |
|---|---|
| `editors["browser-view"]`, `.$help`, `.navigateAndWait.$help`, `.click` | `"browser-view" is not a member of EditorRegistry. (resolved up to "editors")` |
| `editors["grid-json"]`, `editors["nope"]` | the same error with that name |
| `helpSearch("navigateAndWait")` | no `BrowserEditor` hit |

## Where the epic design needs a correction (proved by a Node prototype over `ai-vision` with the real descriptor)

1. `$help` / `$describe` of the node never reach `resolveHelpAlways`. The help-only sentence must be in the node's own help.
2. `<member>.$help` through `resolveHelpAlways` as it is: (a) `$describe` drops hidden rows, so a hidden name answers
   "not a member" (US-2669 hides more); (b) it ends with `Call it as "editors["browser-view"].x()"`, which is refused;
   (c) it starts with "Refused now:".
3. `storage`, `clock` and `clipboard` have no declaration: `clock.$help` prints one member line, and `storage.set.$help`
   silently answers for `storage`. All three descriptors are static, so declare them (this also helps a refused page).
4. "The other facades build their descriptor from a live editor" is not accurate. All 24 facade classes in
   `register-editor-facades.ts` have static kind, summary, rows and body; only the browser (`app`) and board (`app`,
   toolbar elements) add rows from the instance. Their text is written inside the `aiVision` getter, so full help for all
   means lifting it to module constants in about 23 files. Decision: keep browser only (the design), for cost, not for need.

## Implementation plan

- [x] 1. UI tests written and seen failing ("not a member of EditorRegistry").
- [x] 2. `src/shared/ai-vision-refused-help.ts`: `HelpOnlyNode { reason, callAt, describe() }`,
  `declareHelpOnlyNode` / `helpOnlyNode`, keyed by kind. `resolveHelpAlways` treats a node as help-only when its
  refusal text is the declared `reason`. `buildStandIn` then drops `Refused now:`, starts from `describe()` (hidden
  rows included), and after a member was *found* builds the stand-in path from `callAt`. An unknown member keeps the
  asked path.
- [x] 3. `BrowserEditorFacade.ts`: declares the node with the existing `describeBrowserPageStatic()` (US-2669).
  Reason: `Help only: editors["browser-view"] opens and reads no page. Open one with pages.showBrowserPage({ url })
  and call the members on pages["<id>"].editor, with the id it returns.` "Call the members on" is there because the
  shared group title says "call these on this node".
- [x] 4. `browser/Browser{Storage,Clock,Clipboard}Facade.ts`: `kind`, `summary`, `help` in a `DESCRIPTION` constant;
  `declareRefusedChild("BrowserEditor.storage" | ".clock" | ".clipboard", …)`. `members:` stays in the getter, where
  `describe-tables-check.mjs` reads it.
- [x] 5. `ai-vision/namespaces/editors.ts`: `index`, `children` (the restricted `["browser-view"]`), registry summary
  and help. `HELP_ONLY_EDITORS = { "browser-view": "BrowserEditor" }`; `editorEntry(id)` returns the help-only node,
  or an `EditorInfo` node (registry entry, guide, "members are at pages[i].editor.$help"), for any id that
  `editorRegistry.resolveDefinition` knows.
  `index` also answers the registry's own member names, because with `index()` the library sends every bracketed name
  there. A property returns its value. A method returns a small node (`methodInBrackets`) that reads as the method
  did. One difference: `editors["getAll"]` with `args` was an error and is now the same read with a
  "Nothing was called" warning.
- [x] 6. `ai-vision/root.ts`, `ROOT_OVERVIEW`: names `editors["browser-view"].$help` (+74 chars).
- [x] 7. `PageCollectionWrapper.ts`, `showBrowserPage.help`: names the same path (+69 chars).
- [x] 8. `window-screen.test.mjs`: `storage.items.$help` moved to the unknown names, `storage.set.$help` added.
- [x] 9. Docs: `agent-call.md`, `ai-vision-descriptors.md` §10, `key-files/scripting.md`; one line in `whats-new.md`.

## UI tests

`integration-test/tests/core/mcp/browser-help.test.mjs`:

1. `browser help: read before a page is open` — `$help`, `$describe`, `<member>.$help` (a hidden row, `clock`,
   `clock.install`, `storage.set`, `clipboard.arm`, an unknown name); members are named at `pages["<id>"].editor`;
   the page count is unchanged.
2. `browser help: nothing but help is answered` — a call, a read and `tabs[0]` are refused; `editors["nope"]` is an
   error; `helpSearch("browser members")` has the node and no hit path below it; `editors["grid-json"]`;
   `app.editors` and `app.call` in a script; the page count is unchanged.
3. `browser help: registry members in brackets answer as before`.

`reply()` moved to `integration-test/tests/helpers/mcp-reply.mjs`, shared with `refused-help.test.mjs`.

Results (2026-12-26): before the change tests 1 and 2 failed ("not a member of EditorRegistry", `.click` not
refused) and 3 passed. After it: `--area core/mcp --test "browser help"` 3 passed, `--test "refused help"` 1 passed,
`--area browser/private-sessions --test "help below a refused node"` 1 passed, all 0 skipped. `npm run typecheck`,
`npm run lint`, `npm run guides:check` exit 0.

Sizes (dev app, no browser page open): overview 2,962 → 3,036; `pages.showBrowserPage.$help` 470 → 539. A plain read
of `editors["browser-view"]` is 9,360 chars, its `$help` 11,439.

## Concerns (decided)

- **Seen lists.** A plain read or a refused step prints the full list (about 9,700 chars) and records the list and the
  group keys. A later real page then prints no members (with `app`: names of the shared groups only). The content is the
  same and the agent has it; a call with no path resets. No change. `$help` records nothing.
- **Member names in brackets** (`editors["languages"]`) must keep working (paths are a contract): `index(key)` answers
  the registry's member names before it looks for an editor id (step 5). Checked in test 3.
- **Boards, scripts (`app.call`).** `$help` of the node works; `<member>.$help` is refused there, as for any refused node.
  `app.editors["browser-view"]` stays `undefined` in a script: an index is not a member.
- **US-2670 at the same time** may edit `editors.ts`, `PageCollectionWrapper.ts` and the sub-facade rows. Read each
  file again before editing and change only the lines named here.
- **No change** to `editors.d.ts` or `describe-tables-check.mjs` (the registry rows stay the same).

## Acceptance criteria

- [x] With no browser page: `$help`, `$describe` and `<member>.$help` of `editors["browser-view"]` answer, hidden rows and
  `storage` / `clock` / `clipboard` members included, and no answer says to call a method on `editors`.
- [x] Every other step is refused with the way to open a page; the number of pages does not change.
- [x] Refused private pages answer as before (`Refused now`), now with sub-node members.
- [x] Both test runs pass with 0 skipped; typecheck and lint pass.

## Files changed

| File | Change |
|---|---|
| `src/shared/ai-vision-refused-help.ts` | help-only node |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | declare it |
| `src/renderer/scripting/api-wrapper/browser/Browser{Storage,Clock,Clipboard}Facade.ts` | declare sub-nodes |
| `src/renderer/scripting/ai-vision/namespaces/editors.ts` | `index`, `children`, texts |
| `src/renderer/scripting/ai-vision/root.ts`, `api-wrapper/PageCollectionWrapper.ts` | name the path |
| `integration-test/tests/core/mcp/browser-help.test.mjs` (new), `core/mcp/refused-help.test.mjs`, `helpers/mcp-reply.mjs` (new), `browser/private-sessions/window-screen.test.mjs` | tests |
| `doc/architecture/scripting/agent-call.md`, `doc/architecture/key-files/scripting.md`, `doc/standards/ai-vision-descriptors.md`, `assets/guides/whats-new.md` | docs |

## Files that need no change

`call.ts`, `call-tools.ts` (`editors` is a renderer path), `EditorFacadeBase.ts`, `editor-facade-registry.ts`,
`editor-guide-help.ts`, the other editor facades, `api/editors.ts`, `editors.d.ts`, `eslint.config.mjs`, `ai-vision`.
