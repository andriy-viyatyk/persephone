# 11 Fresh-agent navigability and the developer documents (second round)

Reviewed at commit `a1e2d0b09`. Line numbers drift; search by symbol when they no longer match.

## Summary

**Verdict: Good, and clearly better than the first round (Mixed).** A fresh agent that starts at `doc/agents-common.md`
now reaches the right files with few wrong turns, and the documents it meets on the way are almost always true. The split of
`key-files.md`, `how-to-add.md`, the short `overview.md` and the dialog recipe did what they were meant to do. The folder
moves of EPIC-268 make listings useful. The new owner classes (`SourceSync`, `EditorDraftStore`, `PageTransfer`,
`PageLeave`) are easy to read: one job, stated in the header comment, and the reasons for odd steps beside them.

The three biggest problems:
1. **The recipes stop where the interesting requests start.** Five of the eight requests needed something that
   `how-to-add.md` does not cover: a keyboard shortcut, a status bar item, a push event to boards, a member of `pages`,
   a content provider with its URL scheme (NAV2-1).
2. **A new URL scheme is spelled by hand in up to nine places, and nothing fails when one is forgotten** (NAV2-2).
   The same kind of gap, one path rule written three ways, is a real bug (NAV2-B3).
3. **Three subsystem pages do not fit in one read** (`browser-editor.md` 46k tokens, `scripting.md` 31k, `editors.md`
   26k), two more take most of one (`pages-architecture.md` 20k, `secondary-views.md` 16k), and four pages keep a
   second "Key Files" table beside the checked one (NAV2-3, NAV2-4).

Following request (g) and (e) also led to two data-file bugs: `BoardSettingsStore` has a check for a locked file that
can never be true, so one locked read can wipe the settings of all boards (NAV2-B1).

## Coverage

- **Method.** The eight requests were traced from `doc/agents-common.md` before any review was opened. Token counts are
  estimates (bytes / 4) of what was opened, not measurements.
- **Read in full:** `agents-common.md`, `overview.md`, `how-to-add.md`, `task-completion.md`, `board-bridge.md`,
  `AGENTS.md`, `CLAUDE.md`, `active-work.md`, the three skills in `.agents/skills/`, `.claude/skills/release`, the key-files
  pages pages-shell, content-files, git, boards-bridge, scripting; `PagesLifecycleModel`, `PageTransfer`,
  `PagesPersistenceModel`, `PagesModel`, `KeyboardService`, `EditorDraftStore`, `editor-cache`, `SourceSync`,
  `TextFileIOModel`, `TextFileActionsModel`, `EditorStatusBarView`, `BrowserDownloadsPopup`, `builtin-schemes`, `link-utils`,
  `FileProvider`, `port-protocol`, `keymap`, `host-fullscreen-controller`.
- **Read in part:** `PageModel`, `PageCollectionWrapper`, `PageWrapper`, `TextChromeView`, `api/git.ts`, `GitRepoModel`,
  `GridEditor`, `registry.ts`, `scheme-registry.ts`, `BoardSettingsStore`, `BoardEnvStore`, `BrowserBookmarks`,
  `board-bridge.ts`, `content-pipeline.md`, `state-management.md`, `component-guide.md` (dialogs), `release-process.md`,
  `persephone-codex-dev`, the other key-files pages, EPIC-267 and EPIC-268, `whats-new.md` (5.0.26).
- **Checked by script:** every key-files path against `src/`; the 94 source files that are new since the first round; tiny
  files with one importer; equal file names; damaged comments; the "Key Files" sections; links from the epic documents.
- **Not opened:** the bodies of `browser-editor.md`, `scripting.md`, `editors.md`, `pages-architecture.md`,
  `secondary-views.md` (headings and single sections only), `boards.md` beyond its size and links, `mneme/`, `launcher/`,
  `snip-tool/`. Nothing was run.

## Feature walkthroughs

"Read" counts source files needed for a safe change; "change" excludes language packs, tests and `whats-new.md`. Every
agent also pays about 14k tokens for `agents-common.md`, `overview.md`, `key-files.md` and `how-to-add.md`.

| Request | Read | Change | Tokens before coding | Same fact repeated by hand | Difficulty |
|---|---|---|---|---|---|
| a. Reopen closed tab with unsaved text | 12 | 6 + 1 new + 3 guides | ~50k | shortcut: `keymap`, a `switch` case, menu, 2 guide tables | Medium: `PageTransfer` shows the pattern, but the hook is in a closure of `attachPage` |
| b. Git branch in the status bar | 9 | 5 + 1 new + 1 guide | ~31k | `git.enabled` test in every method of `api/git.ts` | Easy to medium |
| c. `pages.saveAll()` and menu item | 7 | 6 + 1 guide | ~34k | member: `.d.ts`, wrapper, descriptor row, guide, `assets/editor-types` | Easy |
| d. Full-screen event for boards | 9 | 6 + 3 guides | ~31k | bridge history in 3 places | Easy to medium: no recipe for a push event |
| e. Local history with a panel | 13 | 7 + 3 new + 3 guides | ~40k | setting in 4 places; panel id in 3 | Medium to hard: private and encrypted documents |
| f. Filter the download list | 3 | 2 | ~22k | none | Easy |
| g. `sftp://` read and write | 14 | 9 + 2 new + 2 guides | ~45k | the scheme list, up to 9 places | Hard |
| h. Remove duplicate rows in the grid | 8 | 4 + 2 new + 1 guide | ~33k | dialog buttons: view and agent adapter | Easy to medium |

### Path log

**a. Reopen closed tab.** key-files router -> pages-shell and content-files -> `PagesModel.ts:120` (`page.onClose`),
`PageModel.ts:744-764` (close), `:859-882` (dispose deletes the cache). `PageTransfer.giveUp` and `duplicate` are the model
to copy: save, take the descriptor, `editorCache.protectIds`, later `persistence.restorePage`. 
Wrong turns: "reopen" finds `REOPEN_TRAIT` (another file opened into the same page); "shortcut" in the key-files pages
finds board shortcuts first, and the row of `KeyboardService` is on the **scripting** page although the router says that the
folder decides (`renderer/api` is app-api). Change: `shared/keymap.ts`, `KeyboardService.ts`, `PagesModel.ts`, a new
`api/pages/ClosedPages.ts`, `PageTabView.ts`, `page-tab-state.ts`, i18n. Traps nobody writes down: "Don't Save" must still
keep the draft; a session-only page must never be remembered; keys pressed inside a web page or a board frame do not reach
`KeyboardService` (`BrowserGuest.ts:224`, `board-shim/frame-behaviours.ts:20`).

**b. Branch in the status bar.** git and editors-core pages -> `EditorStatusBarView`, `api/git.ts`. There is a registry for
contributions to the text chrome (`text-chrome-contributions.ts`), but it knows one slot, `right-leading`, which is in the
toolbar. The right change is a `footer` slot there, not a new prop. `GitRepoInfo` of the document is already detected
(`TextFileModel.detectGitRepo`), and `DirectoryWatcher` is what the Git Tree uses. Missing: a cheap "current branch" read
(`git.refs` returns all refs), and one shared watcher per repository, so that twenty tabs do not start twenty.

**c. `pages.saveAll()`.** The recipe "A member of an `app.*` namespace" uses `window` and names files that `pages` does not
have. The real places are `api/types/pages.d.ts`, `PAGES_MEMBERS` and the class in `PageCollectionWrapper.ts:26`, `:122`.
`PageWrapper.save` (`:355`) shows that agents need `"throw"`. The class comment says it implements `IPageCollection`, but it
only declares `implements IAiVisible`, so a forgotten member does not fail to compile. The menu item is easy
(`PageTabView.ts:599-680`, recipe step 6).

**d. Full screen.** The bridge recipe covers requests. A push event is `MainToBoardEvents` in `port-protocol.ts:104`; the
only broadcast is `pushThemeToBoards` (`main/board/board-bridge.ts:134`), and it goes to every window, which would be wrong
here. The source is `HostFullscreenController`, which has no key-files row; only a source search finds it. Its state
separates "the window" from "a web page went full screen", which the board event has to decide about.

**e. Local history.** `SourceSync.write` (`:362`) is clearly the one place before a save, and its `baseline` holds the last
file text. Traps: the baseline of an unlocked document is plain text, so a version must be stored encrypted; session-only
pages must keep nothing; the baseline is missing after a restart with a draft. The panel recipe is section 11 of
`secondary-views.md`, readable alone because the headings are good.

**f. Downloads.** `BrowserDownloadsPopup.ts` from the first search. Only trap: **Clear** would clear hidden rows too.

**g. `sftp://`.** `content-pipeline.md` explains the layers well. No page lists the places of a provider; see NAV2-2. Also
missing: where credentials belong, and that the table "Built-in Providers" omits `MnemeProvider` and `DataUrlProvider`.
The key-files row of `open-url-validation.ts` says schemes "must be listed here"; the code asks the registry
(`open-url-validation.ts:72`), and `content-pipeline.md:35` says so. That row would cost the agent a search.

**h. Duplicate rows.** `GridEditor.deleteRows` (`:619`) and "Adding a dialog" in `component-guide.md` are enough. The dialog
belongs to the lazy grid chunk, which step 4 of that recipe covers.

## Fixes of the first round

| Old id | Verdict | Note |
|---|---|---|
| NAV-1 | holds | 23 pages, 1,073 rows, checked by `docs-check.mjs`. The four "Key Files" sections were not removed (NAV2-4) |
| NAV-3 | holds, too narrow | The recipes are right where followed; common requests are missing (NAV2-1) |
| NAV-4 | mostly holds | 14 comparisons with a kind are left of 50, in 6 files. The board twins still have the same names and even the same exports (NAV2-7) |
| NAV-6 | holds | 22.6 KB. It is dense but every part earns its place, see below |
| NAV-7 | open | not planned |
| NAV-8 | holds | `src/main` has 1 file at its root. Left over: `main/core/utils.ts` imports from `main/app/` |
| NAV-9 | open | EPIC-267 left it out; 16 lines still damaged by a simple pattern, more by eye (NAV2-6) |

NAV-2, NAV-5, NAV-B1 and NAV-B2 hold: no React example is left in the standards I opened, `overview.md` is 20 KB, and
`SourceSync` compares snapshots after every wait. **Nothing of EPIC-267 or EPIC-268 made navigation worse.** Two costs are
worth knowing: 77 of the 83 task links in the documents of EPIC-252 to 269 are dead, because task folders are deleted at
completion (the "removed passages" table of US-2525 is gone this way); and `git log --follow` is needed for moved files.

### Key-files rows against the source

72 random rows (seed 11), then 24 more. Each was compared with the exports and header comments of its files.
**3 of 96 were wrong or misleading (3%)**, about the same as before, and none named a missing file:
- `editors-core.md:34` "Text editor keymap (F5 script execution)": `TextPageKeymap` also owns `Ctrl+S`, Save As and
  `Ctrl+Shift+F`. An agent that looks for the save key does not find it.
- `catalogs.md:11`: the pull-request adapter moved to `main/catalog/host-pull-request.ts`.
- `test-host.md:27` describes `TestLauncher` as "Linux test-app spawn environment".

Outside the sample: `pages-shell.md` (`open-url-validation.ts`, above) and `scripting.md:7`, which lists `api/internal.ts` as
an IPC service; it is a six-line adapter `wrapSubscription`.

**New classes are listed:** all 94 source files added since the first round have a row. 394 of 2,107 source files have none;
144 of those are 100 lines or longer. The ones worth a row: `TextFileIOModel.ts` (335 lines: Save As, rename, restore),
`host-fullscreen-controller.ts`, `window-display-service.ts`, `TextFileEncryptionModel.ts`, `DataUrlProvider.ts`,
`ImageEditor.ts`, `MermaidEditor.ts`, `GridEditorFacade.ts`, `TextEditorFacade.ts`, `FileSearchModel.ts`,
`ExplorerSecondaryView.ts`, `monaco-languages.ts`.

## Bugs

### NAV2-B1: One locked read of `board-settings.json` makes the next change delete the settings of all other boards
- **Severity:** High (data loss, but the trigger is rare)   - **Status:** CONFIRMED   - **Origin:** older; EPIC-257 added a
  check for it that cannot work
- **Where:** `src/renderer/api/board-settings/BoardSettingsStore.ts:118-125`, `:186-193`, `:202-210`;
  `src/renderer/content/source-recovery.ts:10`
- **Trigger -> result:** Another program (antivirus, backup, sync) holds `board-settings.json` when a window first reads it.
  All boards see empty settings. The next change of any board setting writes a file with only that one value.
- **Why it happens:** `TextFileModel.restore()` swallows a failed read, so the store asks `model.io.providerError`. That
  value comes from `reportProviderError`, which keeps the old message (`undefined`) unless the error is a
  `MissingProviderError`. A locked file never sets it. The store then parses `""` as `{}`, keeps the model, and `set()` writes
  the whole object with `writeDataPath`. `SourceSync` knows the truth in its private `readFailed` (`SourceSync.ts:79`).
- **Fix:** Do not use a text document model for this file. `watched-data-file.ts` is the owner for a data file that other
  windows change (guardrail 15) and already separates "locked" from "missing". Smaller fix: a public `sourceUnread` getter on
  `SourceSync`, checked here and in NAV2-B2.

### NAV2-B2: A locked or unreadable board variables file counts as an empty one
- **Severity:** Medium   - **Status:** CONFIRMED   - **Origin:** older
- **Where:** `src/renderer/api/board-vars/BoardEnvStore.ts:168-190`, `:145-166`
- **Trigger -> result:** The `.env.json` file is locked, or on a network drive that fails for a moment, when it is first
  read. `ensureLoaded()` answers `ok`; every `persephone.var.get()` returns `undefined`, so a board connects with missing
  secrets or asks for them again. It stays so until the file changes or the setting is changed.
- **Why it happens:** same swallowed read; here nothing asks for an error at all, and `loadedPath` is set, so it is not read
  again. Writes are safe: `change()` reloads first and throws.
- **Fix:** as NAV2-B1: return `{ status: "error" }` when the source was not read, and do not keep the model.

### NAV2-B3: A `!` in a folder or file name is taken for an archive entry in three places
- **Severity:** Medium   - **Status:** CONFIRMED (traced, not run)   - **Origin:** older
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:46-53`; `src/renderer/core/utils/file-path.ts:135`
  (`isPlainLocalPath`); `src/renderer/api/git.ts:52`
- **Trigger -> result:** With a bookmarks file or board variables file such as `D:\!work\bookmarks.link.json`, the bookmarks
  or variables are empty: the text host reads folder `D:\` as an archive. For any `Report!.xlsx` or a project under
  `C:\!dev\`: boards that edit local files are not offered (`board-editor-source.ts:34`, `:48`), Git File Diff is not
  offered, and `page.workspaceFolder` is `undefined` (`PageWrapper.ts:171`).
- **Why it happens:** the rule has an owner, `isArchivePath` / `parseArchivePath` (`file-path.ts:32`, `:42`), which accepts
  `!` only after an archive extension and says why. These three places write their own `includes("!")` / `indexOf("!")`.
  Normal opens use the owner, so the file itself opens fine and the missing features look random.
- **Fix:** call `isArchivePath` in all three; `ensurePipe` becomes `resolveUrlToPipeDescriptor` plus
  `createPipeFromDescriptor`. If the user's profile folder contains `!`, this bug also triggers NAV2-B1.

## Refactorings

Ordered by the time each saves a fresh agent.

### NAV2-1: Five more recipes in `how-to-add.md`
- **Priority:** P1   - **Effort:** S   - **Where:** `doc/standards/how-to-add.md` (10.7 KB today)
- **Problem:** The recipes that exist were followed for a setting (`browser-windows-sso`) and a bridge method
  (`openTerminal`): every step and symbol is right. These requests have none, and each has silent steps:
  - **A keyboard shortcut:** `shared/keymap.ts`; a case in `KeyboardService.handleKeyDown` with `isModalOpen`; keys inside a
    web page need `BrowserGuest.handleInput`, inside a board `frame-behaviours.ts`; labels through `formatShortcut`; two guides.
  - **A status bar or text toolbar item:** `text-chrome-contributions.ts` and `register-text-chrome-contributions.ts`.
  - **An event that main pushes to boards:** `MainToBoardEvents`, send per window and not as the theme does, `mainPort.on` in
    `board-shim/`, read the state once after subscribing, version bump.
  - **A member of `pages` or `page`:** the wrapper and its descriptor table; no namespace file.
  - **A content provider or URL scheme:** the list of NAV2-2.
- **Refactor:** 6 to 9 lines each, in the style of the page.   - **Payoff:** removes most searching in requests a, b, c, d, g.
- **Risk / contracts:** none.

### NAV2-2: One record per URL scheme
- **Priority:** P2   - **Effort:** M
- **Where:** `content/registry.ts:496-515`, `content/builtin-schemes.ts:266-276`, `content/scheme-registry.ts:46`
  (`HARD_RESERVED_SCHEMES`), `editors/browser/BrowserNavigationModel.ts:17` (`SCHEME_NAMES`),
  `editors/markdown/markdown-sanitize.ts:6`, `:17`, `:51`, `editors/markdown/rehypeMarkdownOverrides.ts:17`,
  `core/utils/path-utils.ts:21-37`, `editors/board/model/BoardContentResources.ts:84`
- **Problem:** Each list answers its own question about a scheme (reserved, looks like a host name, allowed in a link, local
  content, relative links inside it, readable by a board). A new scheme misses one without any error; `sftp:22/x` would be
  opened as a host in the URL bar.
- **Refactor:** a table in `shared/url-schemes.ts` with one row per own scheme and a field per question; the lists become
  filters over it. `path-utils.ts` is in `core/`, which may import `shared/`. The security lists keep "not listed means no".
- **Payoff:** request (g) edits one row instead of seven lists; the reviewer sees every decision at once.
- **Risk / contracts:** the sanitizer lists are a security boundary: compare the generated sets with today's before and after.

### NAV2-3: Split the five big architecture pages the way `boards.md` was split
- **Priority:** P2   - **Effort:** M
- **Where:** `browser-editor.md` (184 KB), `scripting.md` (128 KB), `editors.md` (105 KB), `pages-architecture.md` (81 KB),
  `secondary-views.md` (66 KB)
- **Problem:** The first three do not fit in one read (25k tokens). Headings are good, so an agent can grep them, but it
  has to know that. In `browser-editor.md` a wrong sentence can live long: "Layer 2" says `MainPageView` broadcasts key events;
  `KeyboardService.ts:88` does.
- **Refactor:** Browser: overview and tabs, privacy and Tor and network, permissions and downloads, automation and test
  powers, site extensions. Scripting: runner, facades, AiVision tree. A size limit of 40 KB per page in
  `docs-check.mjs` keeps it so.   - **Payoff:** a browser task reads 8k tokens instead of 46k.
- **Risk / contracts:** links into headings; `docs-check` finds them.

### NAV2-4: Remove the second "Key Files" tables
- **Priority:** P2   - **Effort:** S
- **Where:** `browser-editor.md:464` (19 KB), `content-pipeline.md:531`, `context-menu.md:317`, `trait-system.md:474`
- **Problem:** 143 of their 163 files are also in the key-files pages. "One file has one row" is checked only there, so every
  change of a browser file has two descriptions to update.
- **Refactor:** move the 20 missing files to the key-files pages, delete the four sections, link instead.
- **Payoff:** 23 KB less, one place to maintain.   - **Risk / contracts:** none.

### NAV2-5: Let the compiler check the wrappers of `pages` and `page`
- **Priority:** P2   - **Effort:** S   - **Where:** `scripting/api-wrapper/PageCollectionWrapper.ts:122`, `PageWrapper.ts`
- **Problem:** `AppWrapper` has a type check that fails when a member is missing; these two only say in a comment that they
  implement their interface.   - **Refactor:** `implements IPageCollection, IAiVisible`, or the same type check where return
  types differ on purpose.   - **Payoff:** request (c) cannot forget the wrapper or the `.d.ts`.
- **Risk / contracts:** real differences may show up; list them with the reason.

### NAV2-6: Repair the comments that lost their task id (NAV-9 of the first round)
- **Priority:** P3   - **Effort:** S
- **Where:** `api/git.ts:7`, `:96`, `:127`, `:137`, `PagesLifecycleModel.ts:390` ("did nothing at all — shape, one path
  over"), `command-runner.ts:300`, `BoardEnvStore.ts:62`, `GitChangesModel.ts:80`, `EditorModel.ts:255`, `GridEditor.ts:370`,
  `FileDiffEditor.ts:65`, `GitTreeEditorModel.ts:37`, `:339`, `ExplorerEditorModel.ts:35`, `PageWrapper.ts:77`,
  `markdown-nav.ts:6`; also codes that no document explains: `HS1` (29 times), `GR8`, `MO5`, `BR-IMPL2`, `Concern E`
- **Problem:** The sentences start with a full stop or miss their subject; the codes point to deleted plans.
- **Refactor:** by hand; replace `HS1` by "the per-editor settings on the host" (`editorSettings`).
- **Payoff:** the files of requests (a) and (b) read correctly. The 42 comments with a task id are not a problem: the
  eight I read give the reason too.   - **Risk / contracts:** none.

### NAV2-7: Give the board half of the catalog its own names
- **Priority:** P3   - **Effort:** S   - **Where:** `src/shared/board/catalog-format.ts`, `catalog-kind.ts`,
  `catalog-release.ts`, `catalog-result.ts` beside the same four names in `src/shared/catalog/`
- **Problem:** `CatalogReleaseTag` and `LatestCatalogReleases` are exported by both `catalog-release.ts` files; auto-import
  and search pick either. The board types are called `Catalog`, `CatalogBoard`, `CatalogRelease` without "Board".
- **Refactor:** `board-catalog-format.ts` and so on, and a `Board` prefix on the types.   - **Payoff:** ends the last part of
  the naming trap.   - **Risk / contracts:** type names only; published file and tag names stay.

### NAV2-8: Tab titles as rows, not files
- **Priority:** P3   - **Effort:** S   - **Where:** ten `*-tab-title.ts` files of 6 to 8 lines and `editors/tab-title-registry.ts`
- **Problem:** ten one-caller files, most with a single comparison of the stored English title with one message.
- **Refactor:** a row `[EditorId.x]: ["message.key", ...]` for the simple ones; keep `board` and `board-info` as functions.
- **Payoff:** nine files less, and an editor adds one row.   - **Risk / contracts:** stored titles stay English.

## The documents as a system

**`doc/agents-common.md`** (22.6 KB, about 5.7k tokens per session) is worth its cost.
- *Keep:* guardrails (5.3 KB; they stop real mistakes), Documentation Map (3.6 KB), Where Things Are, the smoke-test rule.
- *Could move:* "Creating a new task" (1.2 KB) to the task template, where `.claude/rules/task-docs.md` already repeats half
  of it; "Commit messages" could name the trailer without a model name, which is already old.
- *Could go:* "Script Context", "Grouped Pages" and "State Management" in Critical Patterns: each is one link of the map.
- Together about 2 KB. Not urgent.

**Said in several places.** The dashboard rules are in `agents-common.md`, `active-work.md` and `task-completion.md`, and they
disagree: `active-work.md` says `[x]` "when done", the other two say `[x]` means reviewed. The bridge history is in
`board-bridge-version.ts`, `board-bridge.md` and `bridge-versions.md`; the second only lists what the third lacks, so adding
six lines to the guide ends it. The rule about UI tests now agrees everywhere I looked.

**Out of date.** `.agents/skills/review` and `document` tell their agents that `editors.md` covers the "content-view pattern,
ContentViewModel"; the class is gone and `editors.md:5` says there is no such separation. Both skills still list only seven
of the 28 architecture pages, so a change to boards, capabilities or the content pipeline is reviewed and documented without
being told to read their pages. `document/SKILL.md` spends about 2 KB on what EPIC-094 reversed; the rule fits in three lines.

**Good and complete:** `overview.md`, `board-bridge.md`, `how-to-add.md`, `task-completion.md`, `AGENTS.md`, the release skill
(a pointer with the three stops). `release-process.md` keeps the record of the last full test run inside step 0, which works.

**User guides.** Sampled against EPIC-252 to 269: saving with Overwrite / Reload / Compare (`getting-started.md:131`),
encryption (`:58`), drafts after a restart (`:136`), Recycle Bin (`folder.md:83`, `menu-bar.md:53`, `shortcuts.md:247`), private
browsing (`browser/layout.md:236`), refused saves for scripts (`api/page.md:58`), last expression of a script. All match. One
is stale: `agents/languages-glossary.md` explains **Delete** as "Permanently deletes a file or item" in all 17 language tables.

## Structure of the code

- **Folders:** `src/main`, `editors/browser` and `api/pages` read well now. `renderer/api` still has 48 files at its root that
  belong to about ten subjects (drafts and cache, boards, capabilities, RPC, TypeScript projects). `src/shared` has 79 at its
  root; the five site-extension files and nine `browser-*` entries are ready groups. `content-host/` and its draft store and cache
  live under two parents (`editors/`, `api/`), which `content-files.md` hides well.
- **Tiny files:** 118 files of 25 lines or fewer have one importer. Most are right (platform backends, RPC slices, en
  catalogs). Not worth a file: the tab titles (NAV2-8), `api/events/BaseEvent.ts` (one re-export), `uikit/Menu/Menu.ts` (2 lines).
- **Names that do not say the job:** `api/internal.ts` (beside the folder `api/internal/`), `api/dialogs/grid-context-menu.ts`
  (no dialog), `TextFileModel extends TDialogModel` (`TextFileModel.ts:62`), `renderer-rpc.ts` in three folders,
  `BoardFrameRegistry` in main and in the renderer for different registries, `board-shim.ts` against `board-bridge.ts`.
- **Files that most need a clearer owner,** by size, fan-out and number of jobs:

| File | Why |
|---|---|
| `editors/board/BoardEditorModel.ts` (922 lines, fan-out 48) | sources, trust, title, keep-alive and dirty state in one class |
| `api/pages/PageModel.ts` (894) | sidebar rules (`_enforce*`, Explorer auto-init) belong beside `SecondaryViewsModel` |
| `ui/tabs/PageTabView.ts` (787) | menu building inside the view; `buildPageTabMenu(page)` would serve requests a and c |
| `editors/board-info/BoardInfoEditorModel.ts` (793, fan-out 38) | install, Git, publish and properties |
| `editors/browser/BrowserEditor.ts` (fan-out 42) | coordinator of about twenty sub-models |
| `editors/link-editor/LinkEditor.ts` (811) | data, selection and panel survival |
| `editors/grid/GridEditor.ts` (780) | rows, columns, settings and serialization |
| `api/boards/custom-editor-registry.ts` (658, fan-out 25) | file claims, folder claims and content claims |
| `api/pages/PagesLifecycleModel.ts` (556) | `openFile` is 130 lines; three empty section headers are left (`:107`, `:541`, `:554`) |
| `api/board-settings/BoardSettingsStore.ts` | a data file kept by a text document model (NAV2-B1) |

The other area reports own the shape of these; this list only says where a newcomer slows down.

## Open refactorings of the first round

| Old id | State | Note |
|---|---|---|
| NAV-4 | mostly done | rest is NAV2-7 |
| NAV-7 | open | still three tables per section (`settings-catalog.ts:51`, `SettingsView.ts:77`); the recipe makes it bearable. P3 now |
| NAV-9 | open | NAV2-6 |

## Small items

- `how-to-add.md` says for a context-menu item of every page `handleContextMenu`; the method is right, but a menu entry for the
  whole window ("Save all", "Reopen closed tab") has no obvious home; name one.
- `TextFileIOModel.ts:117`: the dialog titles "Save File As" and "Save File" are not translated; `renameFile` uses
  `err.message ||` instead of `errMessage`.
- `EditorStatusBarView.ts`: the badge word "Archive" is not translated.
- `PagesPersistenceModel.ts:221-306`: the body of the `try` is not indented, which hides the scope of 85 lines.
- The image extension list still exists in six places; only `path-utils.ts:71` and `mime-types.ts` know `.avif`.
- `editor-menu-items.ts:39` still mentions a standalone PDF editor.
- `browser-editor.md` cites US-2145 and US-2142, `overview.md` US-1824, `trait-system.md:178` a task id in a heading; the
  `document` skill forbids all of these.
- `EPIC-*.md`: replace links to deleted task folders by plain ids when the folder is deleted (77 dead links).
