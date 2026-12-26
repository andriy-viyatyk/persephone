# US-2640: Five more recipes

Epic: [EPIC-286](../../epics/EPIC-286.md). Finding: NAV2-1
([11-navigability.md](../../reviews/code-review-2026-12-24/11-navigability.md)), with its NAV2-2 list and the
context-menu small item.

## Goal

[how-to-add.md](../../standards/how-to-add.md) gets recipes for a keyboard shortcut, a status bar or toolbar item, a
push event to boards, a member of `pages` / `page`, and a content provider with its URL scheme, plus two small changes to
existing recipes.

## Background

- Style of the page: one existing example, files in the order they are touched, 6 to 9 numbered lines, each forgotten
  step marked **lint**, **compile** or **SILENT**. Paths are under `src/` unless they start with another folder.
- The page is 10.8 KB. The additions below are about 8 KB. The limit is 25 KB.
- Documentation only. No source file changes.

## Implementation plan

- [x] Insert the five recipes below into `doc/standards/how-to-add.md`, verbatim, at the places named.
- [x] Make the two changes to existing recipes (Changes A and B).
- [x] Run `npm run lint` (document links and backticked paths) and check that the page is below 25 KB.

### Recipe 1, after "A context-menu item"

```markdown
## A keyboard shortcut

Example: `Ctrl+O` (`keymap.openFile`). A key of one editor belongs to that editor's key handler, not here.

1. `shared/keymap.ts`: `shortcut(code, label, ...modifiers)` in `keymap`.
2. `renderer/api/internal/KeyboardService.ts`: `case` in `handleKeyDown` with `matchesShortcut`, `preventDefault()`, then `if (modal) break;`. **SILENT without it: it acts behind a dialog.**
3. `matchesShortcut` ignores extra modifiers: a chord on a key that already has a `case` is handled inside it (`newPage`, `newWindow`). **SILENT: a second `case` never runs.**
4. `shared/voice-typing-shortcut.ts`: add it to `RESERVED_CHORDS`. **SILENT: Voice Typing can be set to the same chord.**
5. Keys pressed in a web page do not get there: `main/app-shortcuts.ts` `guestShortcut` and a `case` in `main/browser/BrowserGuest.ts` `handleInput` (the app window hears it only through a new `BrowserEventType`). **SILENT.**
6. Keys pressed in a board frame neither: listener in `board-shim/frame-behaviours.ts`, event in `BoardToHostEvents` (`ipc/board-bridge/frame-protocol.ts`), route in `renderer/editors/board/frame/board-host-router.ts`. Missing listener: **SILENT**; missing route: compile.
7. Labels take `formatShortcut(keymap.x)` as a `{shortcut}` parameter. **SILENT: a typed `Ctrl` is wrong on macOS.**
8. `assets/guides/`: `shortcuts.md`, `tabs-and-navigation/index.md`, `screens/menu-bar.md` for a menu bar command. **SILENT.**
```

### Recipe 2, after recipe 1

```markdown
## A status bar or text toolbar item

Example: `text-show-resources` (toolbar), the records count of the grid (status bar).

1. Toolbar of the text editors: a `VanillaView<{ host }>` that binds `host.state` to show itself (`renderer/editors/html/HtmlResourcesButtonView.ts`).
2. `renderer/editors/register-text-chrome-contributions.ts`: `registerTextChromeContribution` with `id`, `slot: "right-leading"`, `createView`. **SILENT: no button.**
3. Give it a `name`, and an element row in the facades of the editors that show it (`HTML_ELEMENTS` in `renderer/scripting/api-wrapper/HtmlEditorFacade.ts`). **SILENT: agents do not find it.**
4. The registry has no status bar slot. One text editor: the `footer` part it gives `TextEditorPageView` (`renderer/editors/grid/GridEditorView.ts`). **SILENT.**
5. An editor without a text host owns an `EditorStatusBarView`: `startContributions` or `endContributions` (the hint in `renderer/editors/image/ImageView.ts`).
6. Every status bar: `renderer/editors/base/EditorStatusBarView.ts` `onMount`; `if (host)` limits it to text hosts, as the encoding label.
7. A new slot in `text-chrome-contributions.ts` also needs its loop in `TextChromeView.ts`. **SILENT: the item is skipped.**
8. Text through `t()`: a literal is lint. The editor's page in `assets/guides/editors/`. **SILENT.**
```

### Recipe 3, after "A `window.persephone` bridge method"

```markdown
## An event from main to boards

Example: `browserSessionEvent`. From the host window to a frame it is `HostToBoardEvents` instead.

1. `ipc/board-bridge/port-protocol.ts`: name and payload in `MainToBoardEvents`.
2. Send `frameEvent(name, payload)` on `entry.port` inside `try` (`onSessionEvent` in `main/board-host/BoardBrowserSessions.ts`). Unknown name: compile.
3. Choose the connections: one frame (`connections.get(frameSessionId)`), one window (`entry.hostWebContents.id`), one board (`entry.root`). From outside, export a function in `main/board/board-bridge.ts`. `pushThemeToBoards` reaches every window. **SILENT.**
4. Data of a permission: check the board's grant for each connection (`boardTrustService.allows`). **SILENT.**
5. `board-shim/<area>-api.ts`: `mainPort.on(name, …)` (once per name) and a public `onX` with `Listeners`. New area: `composeApi` in `board-shim.ts`. **SILENT.**
6. Events before the frame had its port are lost: give the board the current state (boot context or a bridge method) with the subscription. **SILENT.**
7. `shared/board-bridge-version.ts`: bump and history line. **SILENT.**
8. `assets/guides/agents/boards/`: `bridge.md`, `bridge-versions.md`. A bundled board that relies on it raises `minBridgeVersion`. **SILENT.**
```

### Recipe 4, after "A member of an `app.*` namespace"

```markdown
## A member of `pages` or `page`

Example: `pages.openFolder`, `page.save()`. There is no namespace file.

1. The behavior lives in `renderer/api/pages/` or the editor model; the wrapper forwards.
2. `renderer/api/types/pages.d.ts` (`IPageCollection`) or `page.d.ts` (`IPage`): the member.
3. `renderer/scripting/api-wrapper/PageCollectionWrapper.ts` or `PageWrapper.ts`: a method or getter. `page`: compile (not for an optional `?` member). `pages` has no `implements`: **SILENT** if the row is missing too, and signatures are not compared.
4. Same file: row in `PAGES_MEMBERS` or `PAGE_MEMBERS`. A missing row, a row without a member or without its `.d.ts` line: lint.
5. `page`: read through `this.page` (`guardedPage()` to keep agents off every private page), not `rawPage`. **SILENT: an agent reads a private page.**
6. `pages`: a member that opens something passes `sourceSession: this.sourceRequest`. **SILENT: the opened page may keep the wrong privacy and route.**
7. A destructive member gets a `caution` on its row. **SILENT.**
8. Commit the `assets/editor-types/` copy. `assets/guides/scripting/api/pages.md` or `page.md`. **SILENT.**
```

### Recipe 5, after "A capability method that main provides"

```markdown
## A content provider or a URL scheme

Example: `mneme://`. A board declares its own in the manifest (`contentProviders`, [content pipeline](../architecture/content-pipeline.md)).

1. `renderer/content/providers/<Name>Provider.ts`: implements `IProvider` (compile). `writeBinary`, `stat`, `watch` are optional (**SILENT**). `toDescriptor()` is saved to disk: no secrets. **SILENT.**
2. `renderer/content/registry.ts`: `registerProvider`. **SILENT: a restored page cannot load.**
3. `renderer/content/builtin-schemes.ts`: parse and resolve hooks, `registerScheme`; resolve sets `data.pipeDescriptor` and `data.pipe`; links are `scheme://…`. **SILENT: the link is refused as a bad file path.**
4. `renderer/content/scheme-registry.ts` `HARD_RESERVED_SCHEMES` (boards may not claim it) and `renderer/editors/browser/BrowserNavigationModel.ts` `SCHEME_NAMES` (else `name:2222` typed in the address bar is a host). **SILENT.**
5. `renderer/core/utils/path-utils.ts` `resolveRelatedLink`: list it as absolute; relative links inside its documents need a branch (`resolveMnemeLink`). **SILENT: broken links.**
6. `renderer/editors/markdown/`: `allowedHrefSchemes`, `allowedSrcSchemes`, `LOCAL_DOCUMENT_SCHEMES` (`markdown-sanitize.ts`), `PATH_SCHEMES` (`rehypeMarkdownOverrides.ts`), the git root skip in `MarkdownBlockView.ts`. Security lists: not listed means no. **SILENT.**
7. Boards: `BoardContentResources.ts` (else `persephone.content.open` wants `service`, then refuses) and `BOARD_OPENABLE_SCHEMES` in `renderer/api/boards/board-host-rpc.ts` (else `openRawLink` refuses). Add only on purpose. **SILENT.**
8. `renderer/editors/base/EditorStatusBarView.ts` `PROVIDER_META` (badge) and `renderer/components/icons/favicon-cache.ts` `getHostname` (else the link gets a hostname and a favicon request). **SILENT.**
9. The provider and scheme lists of [content pipeline](../architecture/content-pipeline.md), and the feature's guide. **SILENT.**
```

### Change A: a whole-window context-menu entry (recipe "A context-menu item")

Decision: yes, add a line. There is no menu of the window as a whole. The existing window-wide actions started from a
menu are `page-tab-close-other` and `page-tab-close-to-right` in the tab menu (`PageTabView.handleContextMenu`, action in
`pages.lifecycle`, visibility in `tabMenuAvailability`), so that is the home. The recipe has 8 lines; insert after line 6
and renumber:

```markdown
7. An entry for the whole window ("Save all"): the same tab menu, as `page-tab-close-other` (action in `pages.lifecycle`). The locked launch board tab returns early and shows none of it. **SILENT.**
```

### Change B: wrong step in "A setting with a checkbox", step 4

`SETTINGS_SECTION_HEADER_METADATA` is in `settings-catalog.ts`, not in `SettingsView.ts`.

```markdown
Before: 4. New section only: `SETTINGS_SECTION_HEADER_METADATA` and `SECTION_VIEW_FACTORIES` (`SettingsView.ts`), or opening Settings throws.
After:  4. New section only: `SETTINGS_SECTION_HEADER_METADATA` (`settings-catalog.ts`) and `SECTION_VIEW_FACTORIES` (`SettingsView.ts`), or opening Settings throws.
```

No other wrong step was found in the existing recipes. Checked: every named path and symbol exists where the step says,
and the claims of the facade, namespace, permission and IPC recipes match `scripts/describe-tables-check.mjs`,
`board-grant.ts` and `ipc/renderer/api.ts`. The recipes were not run.

## The checks behind "compile" and "lint"

"compile" is `npm run typecheck`, "lint" is `npm run lint`.

| Recipe, step | Claim | Check that catches it |
|---|---|---|
| Shortcut 1 | (unmarked) a use of a missing `keymap.x` fails | `tsc`, `keymap` is `as const` |
| Shortcut 6 | missing route: compile | `satisfies BoardEventHandlers` in `board-host-router.ts`, mapped over `keyof BoardToHostEvents` |
| Toolbar 8 | literal: lint | ESLint `vanilla-view/no-hardcoded-ui-strings` |
| Board event 2 | unknown name: compile | `frameEvent<E extends keyof MainToBoardEvents>`; `mainPort.on` is typed the same way |
| `page` 3 | compile | `PageWrapper implements IAiVisible, Omit<IPage, "editor" \| "grouped">` |
| `page` / `pages` 4 | lint | `describe-tables-check.mjs`: `PAGE_NODE_CLASSES`, `compareSurface` (both directions, kinds) and `checkDeclared` (visible row in the `.d.ts`) |
| `pages` 3 | SILENT | `PageCollectionWrapper implements IAiVisible` only; `checkDeclared` goes from row to `.d.ts`, never back; `AppWrapper`'s coverage type looks at `IApp` keys only |
| Provider 1 | compile | `implements IProvider` |

Shortcut 3: ESLint `no-duplicate-case` compares the source text of the tests, so `keymap.newWindow.code` beside
`keymap.newPage.code` passes.

## The scheme audit (today's source)

Searched all of `src/` for scheme lists, prefix tests and provider type tests. Against the NAV2-2 list:

| Place | In NAV2-2 | When forgotten | In the recipe |
|---|---|---|---|
| `content/registry.ts` `registerProvider` | yes | restored or rebuilt pipe gets `MissingProvider` | 2 |
| `content/builtin-schemes.ts` `registerScheme` | yes | raw link falls to the file parser: "invalid file path" notice; `pages.openUrl` rejects | 3 |
| `content/scheme-registry.ts` `HARD_RESERVED_SCHEMES` | yes | practically nothing once the platform registration exists (a board claim is refused as duplicate); the set is the guarantee | 4 |
| `editors/browser/BrowserNavigationModel.ts` `SCHEME_NAMES` | yes | `name:port` typed in the address bar becomes `http://name:port` | 4 |
| `core/utils/path-utils.ts` `resolveRelatedLink` | yes | the link is resolved as a relative file path | 5 |
| `editors/markdown/markdown-sanitize.ts` (three sets) | yes | link loses its target, image dropped, document treated as untrusted (no diagrams) | 6 |
| `editors/markdown/rehypeMarkdownOverrides.ts` `PATH_SCHEMES` | yes | a path-like link is not URL-decoded | 6 |
| `editors/markdown/MarkdownBlockView.ts` wiki root lookup | no | a git root lookup runs on a URL | 6 |
| `editors/board/model/BoardContentResources.ts` provider types | yes | a board needs `service`, then gets "does not expose a path" | 7 |
| `api/boards/board-host-rpc.ts` `BOARD_OPENABLE_SCHEMES` | no | a board's `openRawLink` is refused (`mneme` is left out today) | 7 |
| `editors/base/EditorStatusBarView.ts` `PROVIDER_META` | no | no provider badge | 8 |
| `components/icons/favicon-cache.ts` `getHostname` | no | a bogus hostname in the link collection and a favicon request | 8 |

No edit needed: `api/pages/open-url-validation.ts` (asks the registry), `content/link-utils.ts`
`resolveUrlToPipeDescriptor` (a scheme with its own resolve hook builds its descriptor), `content/rebuild-pipe.ts`,
`core/utils/file-path.ts` `isPlainLocalPath` / `isVirtualPath` (generic), `shared/browser-navigation-policy.ts` (web pages
reach only board-claimed schemes), `shared/board/board-link-handlers.ts` (syntax only), `tree-context-menus.ts` and
`icon-elements.ts` (web-only features). The `mneme` tests in `TextFileModel.ts`, `TextFileIOModel.ts` and
`ImageEditor.ts` repair old stored links and are not needed for a new scheme. `main/core/utils.ts` turns only `http(s)`
command line arguments into links: no scheme but those can be opened from the command line.

## Concerns / Open questions

- Recipes 3 and 5 link to `content-pipeline.md` without an anchor, so the split of US-2645 does not break them. The
  existing capability recipe links `capabilities.md#add-a-main-owned-provider`: US-2645 must keep or repoint it.
- `pages` has no compile check (the gap NAV2-5 closed only for `page`). Adding `implements IPageCollection` is a source
  change and is not part of this task; if it is done later, step 3 of recipe 4 changes.
- Not for this task: the "Built-in Providers" table of `content-pipeline.md` lacks `data` and `mneme` (US-2645 touches
  that page), and the `pages-shell.md` key-files row of `open-url-validation.ts` says schemes "must be listed here",
  which is wrong (US-2639 owns the key-files rows).

## Acceptance criteria

- The five recipes and Changes A and B are in `how-to-add.md`; each recipe has at most 9 numbered lines.
- The page is below 25 KB and `npm run lint` passes.
- No file other than `how-to-add.md` and this document changes.

## Results

- Recipes and Changes A and B inserted; `how-to-add.md` is 18,182 bytes, each new recipe has at most 9 numbered lines.
- Every named file and symbol was found. `text-chrome-contributions.ts` and `TextChromeView.ts` (recipe 2, step 7) are in `renderer/editors/base/`.
- `node scripts/docs-check.mjs`: no problem in `how-to-add.md`; the 2 reported are `active-work.md` links to the US-2641 and US-2646 task documents. Full `npm run lint` not run.

## Files changed

| File | Change |
|---|---|
| `doc/standards/how-to-add.md` | five recipes, one context-menu line, one wrong step fixed |

No change: all of `src/`, `scripts/`, `assets/`, the architecture pages. The dashboard entry already exists.

## Test with fresh agents

Three new Sonnet agents got only the repository and a request, and wrote the list of files and steps:

| Request | Result | Change of the recipe |
|---|---|---|
| A shortcut `Ctrl+Alt+N`, also in web pages and boards | All files found. The recipe named neither the receiver of a guest event nor the handler of a board event, and did not warn of AltGr | Steps 1, 3, 5 and 6 |
| Boards learn of full screen | Right route, but found in the source: the recipe covered only events that main sends | The example says how a state of the host window goes to the frame |
| `pages.saveAll()` and a menu entry | All files found. Nothing said that a member for many pages leaves out private pages, or where a new action goes | `pages` step 5, context menu step 7 |
