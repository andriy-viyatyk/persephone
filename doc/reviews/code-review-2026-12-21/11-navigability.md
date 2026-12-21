> Part of the [2026-12-21 code review](../code-review-2026-12-21.md). Reviewed at commit `0bdca988`; line numbers drift, so search by symbol when they no longer match.

# 11 Fresh-agent navigability (whole repo)

## Summary

**Verdict: Mixed.** The code can be found and is mostly in one place per job. The documentation is accurate but too large
to use the way it tells an agent to use it, and four of its how-to pages still teach a React app.

What is good:
- `key-files.md` is accurate. Of 1,036 rows only 11 name a dead file or symbol (1.1%); in a random sample of 50 rows,
  checked against each file's exports and comments, 1 was wrong (2%). Two of 365 relative links in the live docs do not resolve, and both are the `US-XXX` example.
- Table-driven registries work for a newcomer: `register-editors.ts`, `app-service-registry.ts`, `SETTINGS_SCHEMA`,
  `describe-tables-check.mjs`. They fail at compile or lint time when a step is forgotten.
- Task ids in comments are not a problem: 61 lines in `src/` and `scripts/`, and all but about four state the reason too.

The three biggest problems:
1. **The entry documents do not fit in one read.** The Read tool returns at most 25k tokens. At about 4 characters a token,
   `key-files.md` (212 KB) is about 53k, `folder-structure.md` (136 KB) 34k and `overview.md` (112 KB) 28k. `agents-common.md`
   tells every agent with a new feature to read `overview.md`; half of that file (55 KB) is the board subsystem.
2. **How-to pages teach the removed stack.** `coding-style.md`, `trait-system.md`, `model-view-pattern.md` and `testing.md`
   show `useState`, `useCallback`, Emotion and React Testing Library. The app has no React runtime.
3. **The Git catalog code is a naming trap.** Two parallel folder pairs hold same-named files, and the kinds are chosen by
   50 `kind === "toolset"` comparisons in 16 files, where every other kind falls into the site-extension branch.

## Coverage

- **Method.** Eight feature requests traced from `agents-common.md` only; the earlier reviews were opened afterwards.
- **Read in full:** `agents-common.md`, `editor-guide.md`, `testing.md`, `components/CLAUDE.md`, `settings-schema.ts`,
  `settings-catalog.ts`, `WindowBehaviorSection.ts`, `SettingsSections.ts`, `PagesPersistenceModel.ts`, `api/git.ts`,
  `git-handlers.ts`, `item-menus.ts`, `editor-menu-items.ts`, `editor-matchers.ts`, `register-editors.ts`,
  `download-service.ts`, `api/downloads.ts`, `app-service-registry.ts`, `ai-vision/root.ts`, `page-tab-state.ts`,
  `source-watch.ts`, the shared catalog kind files.
- **Read in part:** `PageTabView.ts`, `PagesLifecycleModel.ts`, `PagesModel.ts`, `TextFileIOModel.ts`, `MonacoBodyView.ts`,
  `git-service.ts`, `themes-api.ts`, `CatalogPublishCoordinator.ts`, `overview.md`, `folder-structure.md`,
  `coding-style.md`, `model-view-pattern.md`, `trait-system.md`, `context-menu.md`.
- **Checked by script:** every path and backticked symbol in `key-files.md`; every relative link and repo path in
  `doc/architecture`, `doc/standards`, both `CLAUDE.md` files and the skills.
- **Not opened:** the bodies of `browser-editor.md`, `editors.md`, `pages-architecture.md` and `secondary-views.md`;
  `mneme/`, `launcher/`, `snip-tool/`. The 2026-11 and 2026-12 reviews were searched for docs and layout topics, not reread.

## Feature walkthroughs

"Read" is the number of source files needed to make the change safely. "Change" excludes the 17 language packs, tests and
`whats-new.md`. Nothing was implemented, so the counts are estimates from the traced path; those for (h) are the roughest.

| Request | Read | Change | Same fact repeated by hand | Difficulty |
|---|---|---|---|---|
| a. Restore last closed page | 11 | 7 code + 3 guides | A setting: schema, catalog row, section view, i18n, 3 guide tables | Medium: the checkbox is easy; closing a page deletes its cache and nothing records closed pages |
| b. Copy path relative to git root | 9 | 4 + i18n | "Copy path" built in 3 tree menus and 1 tab menu; 2 git-root detectors | Easy, once the right detector is chosen |
| c. `.har` viewer | 12 | 5 code + 4 new files + 1 guide | Editor id in 3 lists | Easy: best documented request, but the guide has 4 wrong steps |
| d. Theme name for boards | 7 | 4 + 2 guides | Bridge version history in 4 places | Easy: `theme.id` and `onThemeChange` already exist |
| e. "Downloads finished" | 6 | 2 + i18n | Browser and board notices share a misleading event name | Medium: completion is sent to every window |
| f. `app.git.stash()` | 13 | 13 code + 3 guides | A git method: 5 layers; a namespace: 8 more places | Medium: long but mechanical |
| g. "Changed on disk" tab badge | 9 | 6 | Tab state field typed 4 times in one file | Medium: no page-level "source changed" signal |
| h. Fourth catalog kind | 30+ | 25+ | Kind list in 10 files, 50 comparisons in 16 files | Hard |

### Path log

**a. Setting + checkbox.**
- `agents-common.md` has no "Add a setting" row. A search of `key-files.md` for "setting" returns 55 rows (12 KB); rows
  181-183 and 447-450 are the right ones.
- Change: `src/renderer/api/settings-schema.ts`, `src/renderer/editors/settings/settings-catalog.ts`,
  `sections/WindowBehaviorSection.ts` (or a new section, which also needs `SettingsView.ts` and
  `SETTINGS_SECTION_HEADER_METADATA`), `src/shared/i18n/en/settings.ts`, `src/shared/persistence.ts`,
  `api/pages/PagesModel.ts` (the close hook) and `api/pages/PagesPersistenceModel.ts`.
- Trap: closing deletes the page's cache files (`PageModel.ts:464`, `:826`), so unsaved text of the closed page is already
  gone. Only the pages code tells you.
- Wrong turn: searching "reopen" leads to `onReopen` and `windows[i].open()`; neither is about closed pages.

**b. Copy relative path.**
- `context-menu.md` explains the bubbling well but does not say which file builds the Explorer items. The files are
  `components/tree-provider/item-menus.ts` (file and folder) and `plural-actions.ts` (many items); the tab items are in
  `editors/shared/editor-menu-items.ts` (`filePathMenuItems`), which `key-files.md:397` names.
- Wrong turn: searching "git root" gives `editors/markdown/detect-git-root.ts`. It ignores `git.enabled` and walks the
  disk. The owner for this feature is `git.detectRepoForFile` in `api/git.ts:51`.

**c. `.har` editor.** `editor-guide.md` leads straight to the right files. Its errors are listed in NAV-3.
`.har` is already mapped to JSON (`monaco-languages.ts:1079`), so the JSON grid would also offer itself unless
`SPECIALIZED_JSON_PATTERNS` (`editor-matchers.ts:40`) gets the extension; the guide does not mention that list.

**d. Theme name.** `key-files.md:891` and `:902` lead to `board-theme.ts` and `themes-api.ts`. The request is mostly done:
only a display name is missing from `BoardThemePalette` (`src/ipc/board-bridge/boot.ts:9`). Change `boot.ts`,
`board-theme.ts`, `src/board-shim.ts` (the fallback boot value) and `board-bridge-version.ts`, plus two guides. The guide is
wrong here: it calls `persephone.theme` a stale load-time snapshot, but it is a live getter (`themes-api.ts:102`, copied
with its descriptor at `primitives.ts:71`).

**e. Downloads.** `api/downloads.ts` is easy to find and `ui.notify` resolves on click. Traps: `openWindows.send` broadcasts
`eDownloadCompleted`, so a toast added there appears in every window, and private downloads must stay in their own window.
`DownloadEntry` does not say which window owns a normal download.

**f. `app.git`.** No page says how to add an `app.*` namespace. The steps come from compile errors, lint and copying
`downloads`: `ipc/git-ipc.ts`, `ipc/contracts/git.ts` (plus a timeout exemption), `ipc/main/git-handlers.ts`,
`main/git-service.ts`, `api/git.ts`, `api/types/git.d.ts`, `api/types/app.d.ts`, `api/app-service-registry.ts`,
`api-wrapper/AppWrapper.ts`, `ai-vision/namespaces/git.ts`, its `index.ts`, `ai-vision/root.ts` and
`scripts/describe-tables-check.mjs`.
Trap: `api/git.ts` returns `{ ok: true }` when Git is disabled (`:132`, `:173`). That is harmless for the panel, but an
agent calling `app.git.stash()` would be told that a stash was made.

**g. Tab badge.** The signal is `TextFileIOModel.onFileChanged` (`:340`); image and video pages watch their source
separately (`ImageEditor.ts:136`, `VideoStreamSession.ts:206`), so there is no page-level place for "source changed". In
`PageTabView.ts` a new field is written in `EditorTabState`, `EditorProjection`, `emptyEditorProjection` and
`selectEditorState` (`:32-100`). Also change `PagesNavigationModel.showPage` (clear on activation), `PageTab.css`, i18n and
`ai-vision/page-tab.ts`. Reading this path uncovered NAV-B1 and NAV-B2.

**h. Fourth catalog kind.** `catalog-kind.ts` looks like the single extension point and is not. See NAV-4.

## Bugs

### NAV-B1: Text typed while a save is running is marked as saved, then replaced by the disk version
- **Severity:** High   - **Status:** CONFIRMED (traced in code, not reproduced live)
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:125-172`, `:340-383`
- **Trigger -> result:** Press Ctrl+S and keep typing before the write finishes (a slow disk, a network share or a board
  provider makes the window longer). The page shows as unmodified although it holds newer text. About 300 ms later the
  watcher reports the save itself, and the editor content is replaced by the older saved text.
- **Why it happens:** `saveFile` takes `text` at `:125`, awaits `writeText` and `deleteCacheFile`, then sets
  `modified = false` without comparing the current content with `text`. The watcher does not filter Persephone's own writes
  (`FileProvider.ts:65-94`). `onFileChanged` sees `modified === false`, reads the file and assigns `content`, and
  `MonacoBodyView.syncHost` (`:265`) puts it in the editor. Even without the watcher event, the newer text counts as saved.
- **Fix:** After the write, clear `modified` only if `state.content === text`. Otherwise keep it modified and schedule the
  cache save again.

### NAV-B2: An external file change can overwrite text typed while the file is being re-read
- **Severity:** High   - **Status:** CONFIRMED (traced in code, not reproduced live)
- **Where:** `src/renderer/editors/content-host/TextFileIOModel.ts:340-383`
- **Trigger -> result:** A formatter, `git pull` or an agent rewrites an open, unmodified file while the user starts typing.
  The typed characters disappear.
- **Why it happens:** `modified` is read once at `:344`, before `await stat()` and `await pipe.readText()`. The update at
  `:368` writes the disk content without checking `modified` again. Nothing orders two overlapping runs either, so an older
  read can finish last.
- **Fix:** After the read, stop if the page became modified, if `this.model.pipe !== pipe`, or if a newer run started
  (a generation counter). Fix it together with NAV-B1.

## Refactorings

Ordered by how much time each saves a fresh agent.

### NAV-1: Split `key-files.md` by area and stop describing the same file in two maps
- **Priority:** P1   - **Effort:** M
- **Where:** `doc/architecture/key-files.md`, `doc/architecture/folder-structure.md`
- **Problem:** One flat table of 1,036 rows with no headings. A search for "board" returns 327 rows (80 KB), "catalog" 61
  rows (20 KB). Rows are up to 1,013 characters long and repeat design notes. 154 files appear in more than one row
  (`GitTreeView.ts` in four: 546, 799, 801, 808; `board-shim.ts` in seven). `folder-structure.md` describes 830 of the same
  files again, so each moved file means two edits, and 435 source files are in neither.
- **Refactor:**
  - `key-files.md` becomes a short router: one line per area with a link to `key-files/<area>.md` (pages, editors, boards,
    catalogs, browser, git, trees, scripting, main process, UIKit, test host). Aim for under 20 KB per area.
  - A row is purpose, path and at most about 150 characters. Longer reasoning moves to the file's header comment or the
    area's architecture page. Only 502 of 2,039 source files start with a header comment.
  - `folder-structure.md` keeps folders and the "When to create new folders" table, and drops the per-file lines.
  - Add a small lint script, like `guides:check`: every path exists, every backticked symbol exists, no row is over the
    length limit.
- **Payoff:** Finding an owner costs one 5k-token read instead of several noisy searches; one map to maintain; the 11 dead
  rows cannot come back.
- **Risk / contracts:** `.agents/skills/document` and `agents-common.md` name both files and must change together.

### NAV-2: Remove the React and Emotion era from the standards
- **Priority:** P1   - **Effort:** M
- **Where:** `doc/standards/testing.md` (all); `coding-style.md:125-160` (hooks, inline functions in render), `:160`,
  `:264-317` (Emotion); `trait-system.md:246-393` (every drag-and-drop example uses `useCallback` and `React.DragEvent`),
  `:15-19`; `model-view-pattern.md:509`, `:591-616`, `:777-875`; `component-guide.md:23`; `uikit/CLAUDE.md:155-160`, `:621`
- **Problem:** `agents-common.md` says the renderer is framework-free, then sends the agent to pages with React code. An
  agent adding drag-and-drop gets only React examples. `testing.md` says there are no automated tests and plans Vitest,
  while the repo has a UI integration suite. `trait-system.md:19` says `Traited` is not used by components, but UIKit
  resolves it and `component-guide.md` requires it.
- **Refactor:** Delete `testing.md`; `integration-tests.md` is the real page. Rewrite the trait examples from a current
  `VanillaView` source such as `PageTabView.handleDragStart` / `handleDrop`. Delete the conversion and migration sections;
  the conversion is finished.
- **Payoff:** A new agent stops choosing between two contradicting styles. About 15 KB less to read.
- **Risk / contracts:** None; docs only.

### NAV-3: Add an "Add X" page and fix the editor guide
- **Priority:** P1   - **Effort:** S
- **Where:** new `doc/standards/how-to-add.md`, a row in the `agents-common.md` map, `doc/standards/editor-guide.md`
- **Problem:** The commonest requests (a setting, an `app.*` namespace, an IPC method, a context-menu item, a bridge method)
  have no recipe. The editor guide has one and was the fastest path, but it contains errors:
  - Step 5 shows `name: "My Editor"`; the row needs `nameKey`, an i18n key (`register-editors.ts:139`).
  - Step 7 says the facade map is in `PageWrapper.ts`; it is `api-wrapper/register-editor-facades.ts`.
  - Step 2 uses `getDescriptor(): HostDescriptor`; `EditorModel` has `getRestoreData(): EditorDescriptor` (`:358`).
  - Step 6 says `editor-ids.ts` derives its constants from the union; it is a hand-written object.
  - It cites a built-in PDF editor that no longer exists and calls the image editor read-only.
- **Refactor:** One page with a checklist of files per request, 8-12 lines each, taken from the path logs above. Name the
  traps: the broadcast in (e), the "disabled means ok" result in (f), the bridge version bump in (d).
- **Payoff:** Removes most of the search work in requests a, b, d, e and f.
- **Risk / contracts:** Keep it to file lists, or it becomes another document that ages.

### NAV-4: One record per catalog kind, and one folder layout for catalogs
- **Priority:** P1   - **Effort:** L
- **Where:** `src/main/catalog/`, `src/main/board-catalog/`, `src/shared/catalog/`, `src/shared/board/catalog-*.ts`,
  `src/renderer/api/catalog/`, `src/renderer/components/catalog-publish/`, `src/renderer/editors/tools-hub/`
- **Problem:**
  - 50 comparisons with `"toolset"` in 16 files; 27 are ternaries whose else branch means "site extension"
    (`catalog-publish-kinds.ts:42`, `:73-78`, `catalog-install-service.ts:81-90`, `CatalogPublishCoordinator.ts:37-43`).
    A fourth kind would compile once the unions are widened and then install or publish as a site extension.
  - The union `"toolset" | "siteExtension"` is spelled in 10 files.
  - `CatalogKindDescription.installParent` and `registration` look like the extension point, but nothing dispatches on them.
    Their only readers compare the constants with themselves (`catalog-install-kinds.ts:47`, `:58`, `:64`, `:75`), and
    boards say `not-implemented` although board installs work.
  - `catalog-repository.ts`, `catalog-format.ts`, `catalog-kind.ts`, `catalog-release.ts` and `catalog-result.ts` each exist
    at least twice. The shared engine imports from the board side (`on-demand-catalog-repository.ts:2`, `:5`).
- **Refactor:** One `OnDemandCatalogKind` type and one `Record<OnDemandCatalogKind, ...>` per process: in main the parser,
  repository, publish policy and install root; in the renderer the labels, install, record and trust functions. A missing
  kind then fails to compile. Delete the two unused slots. Rename the board adapters to `board-catalog-*.ts`, and move
  `catalog-source.ts` and `catalog-error.ts` from `shared/board` to `shared/catalog`.
- **Payoff:** Request (h) should go from 25+ edited files to about 8 (estimate), and a wrong-branch bug class disappears.
- **Risk / contracts:** Published tag names, catalog file names and stored install records must not change. The catalog area
  report should own the final shape.

### NAV-5: Put `overview.md` in reading order and move the board half out
- **Priority:** P2   - **Effort:** S
- **Where:** `doc/architecture/overview.md`, `doc/agents-common.md`
- **Problem:** The page every new feature starts from opens with "Editor categories" (`:3-14`), before it says what the app
  is. Lines 597-889 (55 KB of 112 KB) are the board subsystem and capabilities, part of which `capabilities.md`
  also covers.
- **Refactor:** Keep application type, processes, layers, dependency rules, startup and one paragraph with a link per
  subsystem, under 30 KB. Move the board part to `architecture/boards.md`.
- **Payoff:** Saves about 20k tokens for each agent that follows the Quick Start.
- **Risk / contracts:** `eslint.config.mjs` and guardrail 5 refer to "Dependency Rules"; keep that heading.

### NAV-6: Trim `agents-common.md` to what every session needs
- **Priority:** P2   - **Effort:** S
- **Where:** `doc/agents-common.md` (25 KB, about 6k tokens in every session)
- **Problem:** The guardrails and the documentation map earn their place. These parts do not:
  - "Completing a task" (4.3 KB) matters only at the end of a task.
  - "Content Delivery Pipeline" (1.4 KB) repeats `content-pipeline.md`.
  - "Key Files" and "Folder Structure (Summary)" (3.7 KB) overlap.
  - "the four `components/` folders": there are nine.
- **Refactor:** Move the completion steps to `standards/task-completion.md`, linked from one line that says it is mandatory.
  Merge the folder summary and key files into one table. Add the "Add X" row from NAV-3. Target 16 KB.
- **Payoff:** About 2k tokens per session, and the guardrails stand out more.
- **Risk / contracts:** Codex reads the same file through `AGENTS.md`, which refers to its completion rules. An agent that
  skips the link would skip completion steps, so the pointer line must be explicit.

### NAV-7: One declaration per setting
- **Priority:** P2   - **Effort:** M
- **Where:** `settings-schema.ts`, `settings-catalog.ts`, `SettingsView.ts:77`, `src/shared/i18n/en/settings.ts`,
  `assets/guides/screens/settings.md`, `assets/guides/scripting/api/settings.md`
- **Problem:** A setting's meaning is written by hand in the schema comment, the catalog `purpose`, the UI help text and the
  guides. A section is listed in three tables keyed by the same id: `SETTINGS_CATALOG`, `SETTINGS_SECTION_HEADER_METADATA`
  and `SECTION_VIEW_FACTORIES`. They have drifted: the MCP section title is `groupTitleMcp` in one and `mcpTitle` in the
  other. `browser-default-network`, `browser-incognito-network` and the two search-engine keys are in neither the catalog nor the settings guides.
  Allowed values of the two voice-typing timeouts are written twice (`settings-schema.ts:70-71` and `:109-112`).
- **Refactor:** Put the header fields (`helpKey`, `headerPlacement`, one `titleKey`) in the catalog section and delete the
  metadata table. Build normalizers from `options`. Generate the key table of `scripting/api/settings.md` from the schema.
- **Payoff:** Adding a checkbox touches the schema, one catalog row, one view and one i18n key.
- **Risk / contracts:** Agents read the catalog text through `settings.sections`; keep its shape.

### NAV-8: Group the flat files of `src/main` by subject
- **Priority:** P3   - **Effort:** M
- **Where:** `src/main` (157 files directly in the folder; 24 start with `board-`, 7 with `browser-`, 7 with `window-`)
- **Problem:** `board-host/`, `board-catalog/`, `browser/`, `browser-session/` and `cdp/` exist, but `board-trust-*.ts`,
  `board-protocol-service.ts`, `browser-service.ts`, `cdp-service.ts` and `cdp-key-input.ts` sit beside them. A listing does
  not show where a subject ends.
- **Refactor:** Move files only, no logic: `main/board/` (trust, protocol, pipe, shortcut, storage), the browser and cdp
  files into their folders, `main/window/`, `main/terminal/`, `main/downloads/`. Leave `src/shared` and `src/renderer/api`
  flat, apart from the eight `site-extension*` files in `api/`, which can become `api/site-extensions/`.
- **Payoff:** A folder listing answers "what belongs to boards in main".
- **Risk / contracts:** `eslint.config.mjs` zones and the `platformChecks` allowlist name paths, and so do `key-files.md` and
  the build scripts. Do it after NAV-1, in one commit per folder.

### NAV-9: Repair comments damaged by the task-id removal
- **Priority:** P3   - **Effort:** S
- **Where:** about 30 comments, mostly in `src/renderer/api/git.ts` (`:96`, `:127`, `:145`, `:158`) and
  `src/main/git-service.ts` (`:10-11`, `:323`, `:350`, `:366`, `:392`); also `GitTreeModel.ts:73`, `EditorModel.ts:247`,
  `cdp-service.ts:122`, `command-runner.ts:298`, `GridEditor.ts:452`, `PageWrapper.ts:76`
- **Problem:** Removing ids left fragments such as "`* ). Tracked paths are restored`" and "Log/show/diff arrive with as
  further endpoints". The `git-service.ts` header still says it "exposes exactly two operations"; it exports 20.
- **Refactor:** Rewrite each by hand; delete the "v1" paragraph in `git-service.ts`.
- **Payoff:** The files for request (f) read correctly.
- **Risk / contracts:** None.

## Small items

- Dead rows in `key-files.md`: 270 (`ai-vision+1.4.0.patch`), 596 (`cycle-app-theme.ts`), 599 (`reconnectTor`), 602
  (`usePipeImageSrc`), 735 (`provider-tree-node.ts`), 739 (`operationNodes`), 850 (`resolveEditorIdForFile`), 929
  (`dialog-handlers.ts`), 953 (`uninstallCatalogBoard`), 1004 (`buildToolsTree`), 1047 (`board-ts-project.ts`), and 939,
  whose table cell is broken by an unescaped `|`.
- `key-files.md:356` says `PageTab.ts` has menu and drag helpers; they are in `page-tab-state.ts`.
- `key-files.md:1045` repeats the bridge history and stops at 1.76.0; the bridge is at 1.78.0. The row should only link to
  `board-bridge-version.ts`.
- `assets/guides/boards/theme-and-layout.md:79-82` calls `persephone.theme` a snapshot; it is a live getter.
- `assets/guides/getting-started.md:194` quotes a tray checkbox label that does not match the UI (`settings.keepRunningTray`).
- `overview.md:361` lists `registry.ts` and `text/` under `editors/`; neither exists. `:922` cites `GridViewModel.ts`.
- `components/CLAUDE.md` and `uikit-vs-components-split.md` omit `catalog-publish/`, `pipe-status/` and `roots-tree-build.ts`.
- `folder-structure.md` import example uses `uikit/Button/Button`; the file is `ButtonView.ts`.
- `CategoryEditor.ts` exports `CategoryEditorView`, against the `XxxEditorView.ts` rule in the editor guide.
- `eBoardNotify` also carries plain browser download warnings (`download-service.ts`); `eNotify` would be honest.
- `download-service.ts` builds "claimed this download..." in English instead of using the i18n catalog.
- The image extension list is written five times: `editor-matchers.ts:53`, `builtin-schemes.ts:78`,
  `ArchiveTreeProvider.ts:15`, `FileTreeProvider.ts:30`, `path-utils.ts:72`. Only the last has `.avif`.
- `editor-menu-items.ts:39` mentions a standalone PDF editor that no longer exists.
- Task ids without a usable reason: `editor-matchers.ts:39`, `context-operations.ts:70`, `BrowserTargetModel.ts:154`.
- Tiny-file folders (`ipc/main`: 20 of 34 files are 30 lines or fewer; `ipc/contracts`: 11 of 21) are fine: one file per
  domain, named the same on both sides.
