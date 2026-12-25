# US-2639: Page limit, name check, one place for key files

Epic: [EPIC-286](../../epics/EPIC-286.md). Findings: NAV2-4, part of NAV2-3, small items of
[11-navigability.md](../../reviews/code-review-2026-12-24/11-navigability.md). Closes the backlog item US-2522.

## Goal

A file is described in one place (the key-files pages), and `npm run lint` fails when an architecture or standards page
is too large or names a symbol that no source file has.

## Background

- `scripts/docs-check.mjs` checks key-files rows and sizes, links and prose paths. It runs in `npm run lint`.
- Four pages keep a second "Key Files" table: `browser-editor.md` and `content-pipeline.md` (removed by US-2641 and
  US-2645, which split those pages), `context-menu.md` and `trait-system.md` (removed here).
- Over 40,000 bytes today: `browser-editor`, `scripting`, `editors`, `pages-architecture`, `secondary-views`,
  `content-pipeline`, `capabilities`, `standards/model-view-pattern`. US-2641 to US-2645 split them.

## Implementation plan

Order: steps 1 to 4 can be done at once. Steps 5 and 6 come after US-2641 to US-2645, or lint fails.

- [x] 1. Key-files rows (below).
- [x] 2. `context-menu.md` and `trait-system.md`.
- [x] 3. Standards pages and `overview.md`: names and task ids.
- [x] 4. Skills, `active-work.md`, `agents-common.md`.
- [x] 5. `docs-check.mjs`.
- [x] 6. Links pass.

## 1. Key-files rows

Pages are in `doc/architecture/key-files/`. Each new row was checked by script: at most 180 characters, backticked names
in the row's files. US-2641 and US-2645 must **not** add rows for these files; they only delete their tables.

### 1a. New rows

"Table" = listed in one of the four tables and without a row. "Review" = named as worth a row. "New" = added since
`a1e2d0b09` (of all such source files only `original-fs.ts` has no row). `host-fullscreen-controller.ts` and
`setup/monaco-languages/` from the review's list have rows already.

**`browser-editor.md`**

```
| Bookmarks of a browser page: the bookmarks file as a text host with a `LinkEditor`, encryption prompt, auto-save | `/src/renderer/editors/browser/BrowserBookmarks.ts` |
| `IPageHost` of the bookmarks panels in the blank page and the bookmarks drawer (a host that is not a page; no Explorer) | `/src/renderer/editors/browser/BrowserPanelHost.ts` |
| Search history per profile, stored in a file (`searchHistoryManager`); a private page has none | `/src/renderer/editors/browser/browser-search-history.ts` |
| Network log to links with cURL text for Show Resources (`networkLogToLinks`) | `/src/renderer/editors/browser/network-log-links.ts` |
```
Source, in row order: Table; Table; Table; Table.

**`browser-main.md`**

```
| Tor IPC channels and `TorStatus` / `TorIpInfo` types (arm, start, stop, log, IP check) | `/src/ipc/tor-ipc.ts` |
| Time-window rate limit of page-opened popups and tabs, app-wide per key (`globalPopupRateLimiter`) | `/src/ipc/popup-rate-limiter.ts` |
```
Source, in row order: Table; Table.

**`automation-mcp.md`**

```
| Automation target interfaces: `IAutomationTarget`, its capabilities, synthetic input and tab info | `/src/renderer/automation/types.ts` |
```
Source, in row order: Table.

**`editors-core.md`**

```
| "Open in ..." menu items of a URL: OS browser, internal browser, each profile, incognito (`appendLinkOpenMenuItems`) | `/src/renderer/editors/shared/link-open-menu.ts` |
```
Source, in row order: Table.

**`ui-theme.md`**

```
| Renderer guide index (`getGuideIndex`) and the guide source rooted at one folder (app guides, or a board's own) | `/src/renderer/guides/index.ts`, `/src/renderer/guides/guide-source.ts` |
```
Source, in row order: Table.

**`content-files.md`**

```
| Source pipe of a text document: create, install, watch, retry after a failed load, save, Save As, restore | `/src/renderer/editors/content-host/TextFileIOModel.ts` |
| Encryption as document state: encrypt, lock, unlock and remove, each in the document queue; writes no file | `/src/renderer/editors/content-host/TextFileEncryptionModel.ts` |
| `data:` URL provider (read-only; the URL holds the content) | `/src/renderer/content/providers/DataUrlProvider.ts` |
```
Source, in row order: Table, Review; Table, Review; Review.

**`app-api.md`**

```
| `contextMenuEvent` and `contextMenuPromise` on the native `MouseEvent` (type augmentation) | `/src/renderer/types/events.d.ts` |
| Public exports of the trait system | `/src/renderer/core/traits/index.ts` |
| Node's `fs` without Electron's asar patch (`originalFs`): an `.asar` is a file, not a folder | `/src/renderer/core/utils/original-fs.ts` |
| Language table (`monacoLanguages`): ids, extensions and aliases; tab language menu, extension mapping, code blocks | `/src/renderer/core/utils/monaco-languages.ts` |
```
Source, in row order: Table; Table; New; Review.

**`main-process.md`**

```
| Window displays and full screen: list displays, get and set full screen, move a window to a display | `/src/main/windows/window-display-service.ts` |
```
Source, in row order: Review.

**`editors.md`**

```
| Image editor model: image from a source pipe or blob URL, disk cache for restart, annotation, PNG export | `/src/renderer/editors/image/ImageEditor.ts` |
| Mermaid editor model: debounced rendering, light mode and look options, PNG export, to Excalidraw | `/src/renderer/editors/mermaid/MermaidEditor.ts` |
```
Source, in row order: Review; Review.

**`scripting.md`**

```
| Script facade of the grid editor (`page.editor`): rows as a copy, cell, row and column edits, search, CSV options | `/src/renderer/scripting/api-wrapper/GridEditorFacade.ts` |
| Script facade of the text editor: cursor, selection, find, encryption, save, rename and the script panel | `/src/renderer/scripting/api-wrapper/TextEditorFacade.ts` |
```
Source, in row order: Review; Review.

**`trees-links.md`**

```
| File content search state and IPC (`FileSearchModel`): query, patterns, flat result rows | `/src/renderer/components/file-search/FileSearchModel.ts` |
| Explorer side panel view: header buttons, tree, context menu items and double-click | `/src/renderer/editors/explorer/ExplorerSecondaryView.ts` |
```
Source, in row order: Review; Review.

### 1b. Wrong rows (all checked against today's source; none was repaired yet)

| Page and row today | What is wrong |
|---|---|
| `editors-core.md` "Text editor keymap (F5 script execution)" | `TextPageKeymap` also owns `Ctrl+S`, Save As and `Ctrl+Shift+F` |
| `catalogs.md:11` "... and the GitHub pull-request adapter" | The adapter is `main/catalog/host-pull-request.ts`, listed at `catalogs.md:27` |
| `test-host.md:27` "Linux test-app spawn environment" | `launcher.ts` is `TestLauncher`, the whole life of the test app |
| `pages-shell.md:12` "schemes must be listed here" | The code asks `scheme-registry` (`isSchemeRegistered`) |
| `shared-build.md:58` document check | Gains names (step 5) |
| `scripting.md:7` | `api/internal.ts` is the adapter `wrapSubscription`, not an IPC service |
| `scripting.md:7-9` | `api/internal/` files with no script subject: the router says the folder decides, so `app-api` |

Replacement rows:

```
editors-core.md   | Text page keys: `Ctrl+S` save and Save As, `F5` script run, `Ctrl+Shift+F` search, `Ctrl+S` in the script panel | `/src/renderer/editors/base/TextPageKeymap.ts` |
catalogs.md       | Git board Push and Release engine in main (atomic branch and tag push, tag-only release) | `/src/main/board-catalog/board-release.ts` |
test-host.md      | `TestLauncher`: start, attach, stop, restart and second instance of the test app; its Chromium switches and environment | `/src/test-host/launcher.ts` |
pages-shell.md    | Input check of `pages.openUrl` (file path, http, file or data URL, or a registered scheme) and of the browser-tab opener | `/src/renderer/api/pages/open-url-validation.ts` |
shared-build.md   | Document check: key-files rows, page sizes, links, anchors, and paths and names in the architecture and standards pages | `/scripts/docs-check.mjs` |
app-api.md        | `wrapSubscription`: adapts a `Subscription` to the script-facing `IEvent` | `/src/renderer/api/internal.ts` |
```

Move from `scripting.md` to `app-api.md`: line 7 without `/src/renderer/api/internal.ts`; line 8 replaced by the row
below; line 9 as it is.

```
| Application keyboard shortcuts: the window key handler for `keymap` commands and `F1` help | `/src/renderer/api/internal/KeyboardService.ts` |
```

Also in `app-api.md:83` delete `, US-2145` from the purpose.

### 1c. Random sample

60 rows chosen by a seeded generator (seed 2639) were compared with the exports and first comments of their files:
**no wrong row** besides those above (rows of a whole folder were judged by their file names). One is narrow but true:
`content-files.md:47` names only `isOwnedBoardHref` of the scheme registry; leave it.

## 2. `context-menu.md` and `trait-system.md`

### 2a. `doc/architecture/context-menu.md`

The name check finds `LinkItemList`, `LinkItemTiles`, `MarkdownBody`. Reading the page against the source finds more.

| Where | Today | Correct |
|---|---|---|
| Boards note | the shim `src/board-shim.ts` renders the menu | `src/board-shim/board-context-menu.ts` (`installBoardContextMenu`) |
| ContextMenuEvent properties | no `sourceSession` | add `sourceSession?: SourceSession; // of a link that opened out of a private or routed page` |
| Target Kinds table and the note under it | `tree-provider-item` / `tree-provider-background` missing; only the explorer has a channel | rewrite, see below |
| Pattern 1 "Used by:" | `PageTab, ... FolderItem, MarkdownBlock, BrowserTabs, BrowserUrlBar, ..., List component` | `PageTabView`, `ProviderItemController` (tree and folder page), `MenuBarView`, `MarkdownBlockView`, `BrowserTabsPanel`, `BrowserUrlBarModel`, `link-item-actions.ts`, `ListBoxModel`, `TreeModel`, `ThemeSection`, `RepositoryRowView` |
| Pattern 2 "Used by:" | `BrowserWebviewModel` and "DataGrid host"; both call `stopPropagation` | `editors/browser/webview-context-menu.ts`, `views/BrowserSiteActionsView.ts`, `api/dialogs/grid-context-menu.ts`; only the grid handler has a DOM event to stop |
| EventChannel Integration, first line | "Currently wired for file explorer items" | `linkContextMenu` serves tree rows, folder pages and link-editor items; file rows of a tree are re-fired on `fileExplorer.itemContextMenu` |
| Folder page paragraph | "The Categories list/tiles (`LinkItemList` / `LinkItemTiles`)" | "The link editor's list and tiles (`LinksListView` / `LinksTilesView`)" |
| "Open with" paragraph | the Default App leaf is always there | it is there only for a path on disk (`isOnDiskPath`) |
| Markdown links | `MarkdownBlock`'s `onContextMenu`; in-place navigation "in `MarkdownBody`" | `MarkdownBlockView`; `MarkdownEditor.followLink` passes `EditorId.mdView` |
| Default Menu Items | appends Paste, Copy, Inspect "after all handler items, so custom items appear first" | `addDefaultMenus` puts **Copy** and then **Paste** at the top of the list (above the handler items) and **Inspect** at the bottom |
| Adding a bubbling handler, step 3 | union in `api/events/events.ts` | union in `core/events/context-menu.ts` and `api/types/events.d.ts` |
| Key Files section | second table | delete; write `Files: [app-api](key-files/app-api.md) (events, popup menu) and [ui-theme](key-files/ui-theme.md) (Menu).` |

New Target Kinds table and note:

```markdown
| Kind | Source | Target type |
|------|--------|-------------|
| `"tree-provider-item"` | Row of a tree or folder page | `ITreeProviderItem` |
| `"tree-provider-background"` | Empty space of a tree or folder page | — |
| `"link-item"` | Link editor item | `ILink` |
| `"link-pinned"` | Pinned link | `LinkItem` |
| `"file-explorer-item"` | Only the re-fire on `fileExplorer.itemContextMenu` | `IFileTarget` |
| `"page-tab"` | Tab bar | — |
| `"sidebar-background"` | Menu Bar left panel, empty space | — |
| `"markdown-link"` | Link in the Markdown preview | — |
| `"browser-url-bar"` | URL bar | — |
| `"browser-tab"` | Browser internal tab | — |
| `"generic"` | List, tree and other components | — |

The union also holds `file-explorer-background`, `sidebar-folder`, `browser-webview`, `grid-cell`, `graph-node` and
`graph-area`; no code of the app creates them. `linkContextMenu` carries `tree-provider-item` and `link-item`.
```

### 2b. `doc/architecture/trait-system.md`

The name check finds nothing here. Wrong or forbidden:

1. Heading `### Only drags this document started (US-2145)`: delete ` (US-2145)` (no link uses the anchor).
2. `setTraitDragData` comment "Also sets effectAllowed = "move"": add the fourth parameter
   `effectAllowed: DataTransfer["effectAllowed"] = "move"` to the signature and write "Sets effectAllowed (default "move")".
3. The numbered dispatch order under "File Content Drops" is old: it has no transfer between providers. Replace the list
   (keep the paragraphs around it) by:

```markdown
`resolveTraitDrop` answers with one action for each drop mode (move and copy):

1. **Same source** (`LINK` and `getSourceId(data) === treeDragSourceId(provider)`): a move in the provider (`move`:
   file rename, or category change in a collection), or `move-tree` when the source provider has the same
   `backingStoreKey` and the files are not local. Copy mode copies local files (`copy-local`).
2. **Transfer**: the source provider is in this window, both providers have a `transfer` capability
   (`treeTransferCapability`) and the target is writable (another source, or copy mode). A board-scheme link whose
   source provider is not reachable gives `transfer-source-unavailable`.
3. **Links**: the target implements `importLinks` and links are allowed: store them by href (`import-links`; a
   duplicate href moves to the target category).
4. **File content** (`FILE_LINK.getFiles`): a writable target with `transfer` that is not the local file system takes
   `transfer-files`; else `importFiles` takes `import-files`. For the local-file provider `dropOsFilesInto` offers
   **Move / Copy / Cancel** (Move only for real files with a `filePath`), applied by `transferLocalFiles`.
5. Else nothing. There is no rename fallback.
```

   Re-read `components/tree-provider/drop-dispatch.ts` (`resolveTraitDrop`) while doing it; a same-source item that
   falls through step 1 must still match the text.
4. Registration Map, row `OsFile`, drop targets: add the File tree (`FileTreeProvider.importFiles`).
5. "see [secondary-views.md](secondary-views.md) §12": link pass (US-2644 moves the section).
6. Key Files section: delete; write `Files: [app-api](key-files/app-api.md) (traits) and [ui-theme](key-files/ui-theme.md) (Tree).`

## 3. Names and ids in other pages

| File | Before | After |
|---|---|---|
| `standards/ai-vision-descriptors.md:35` | `IPageSummary` | `ILinkData` |
| `standards/coding-style.md:383` | `MAX_TABS`, `DEFAULT_ENCODING` | `MAX_PAGE_HISTORY_ENTRIES`, `DEFAULT_WIDTH` |
| `standards/uikit-vs-components-split.md:22` | `FileIcon`, `LanguageIcon`, and board icon cache/glyph | File, language and editor icons (`createFileIconElement`, `resolveFileIcon`), board icon and favicon caches |
| same, lines 26-27 | `FileIcon` (three times) | "file icons" without backticks |
| `architecture/overview.md:103` | "the documented US-1824 exceptions" | "the documented exceptions" |

Pages that are being split hold the other names. Their tasks correct them; step 5 shows what is left.

| Page (lines of today's page) | Names no source file has | Owner |
|---|---|---|
| `browser-editor.md` | `registerAssetProtocol` (is `registerAppAssetProtocol`), `windowOpenHandler` (is `setWindowOpenHandler`), `_iconHint`, `startButtons`, `TextField`, `imageProxySource`, `linkModel`, `onGetLinkMenuItems` | US-2641 |
| `scripting.md` | `BoardAiVisionRegistrationMsg`, `AutoloadReloadButton`, `IPageInfo` | US-2642 |
| `editors.md` | `EditorToolbar`, `ContentHostFooter`, `attachEditorToPage`, `setCaptureElement`, `getBoardEditorAssociation`, `FooterStatus` | US-2643 |
| `pages-architecture.md` | `openStartupInputs`, `eMovePageIn`, `ensurePipeOwner`, `ensureBoardIdle`, `restoreSidebar`, `confirmSecondaryRelease`, `IPageInfo`, `_explorerRootForPanels`, `hasTextSelection`, `SecondaryModelDescriptor` | US-2644 |
| `secondary-views.md` | `createExplorer`, `survivesAsSecondary`, `CollapsiblePanel`, `SecondaryModelDescriptor`, `_saveState`, `restoreSidebar`, `pendingSecondaryDescriptors`, `restoreSecondaryViews`, `confirmSecondaryRelease`, `_openArchive`, `initDiffDefaults` | US-2644 |
| `content-pipeline.md` | `PathWatchService`, `watchSourceMove` | US-2645 |
| `standards/model-view-pattern.md` | `playNext`, `onModel`, `OwnProps`, `OWN_KEYS`, `revealVersion` (some are example names: rename to `My…`, or correct) | US-2645 |

## 4. Skills and dashboard

### 4a. `.agents/skills/review/SKILL.md`

Replace everything from `### Architecture docs` up to (not including) `### Key rules to validate` by:

```markdown
### Which pages

Find the pages of what the diff touches in
[overview.md, Related Documentation](../../../doc/architecture/overview.md#related-documentation) and in the
Documentation Map of `doc/agents-common.md`, and read them. A large subsystem page is a router: read it, then the page
in its folder that it names. Always read `overview.md`, `folder-structure.md` and `doc/standards/coding-style.md`.
```

### 4b. `.agents/skills/document/SKILL.md`

- Section 1: replace the file table and the sentence before it by the following; keep the "For each doc" bullets.

```markdown
Find the pages of what changed in [overview.md, Related Documentation](../../../doc/architecture/overview.md#related-documentation)
and in the Documentation Map of `doc/agents-common.md`. A large subsystem page is a router: read it, then the page in
its folder that it names. Compare those pages with the current code. Each page stays under 40,000 bytes and names in
backticks only what the source has (`node scripts/docs-check.mjs`).
```

- Section 2: replace the table by: "The standards pages are in the Documentation Map (coding style, editor guide,
  components, model and view, recipes in `how-to-add.md`)." Keep the last sentence.
- Section 4: replace the first paragraph ("EPIC-094 replaced ...") by:

```markdown
The user (About guide browser) and the agent (`guides.<path>`) read the same pages: `assets/guides/screens/` (one per
screen) and `assets/guides/editors/` (one per editor, each with a unique `editorId`). The URIs
`persephone://guides/ui` and `ui-editors` alias their indexes.
```

  Delete the second paragraph ("These pages serve both audiences ...") but keep its sentence "nothing fails when they rot
  ... Check them whenever a change touched:" in front of the bullet list.
- Replace the whole passage from "**Layout is now documented deliberately ...**" to the end of "Purpose still comes first
  ... makes it necessary." by:

```markdown
**Layout is part of the contract.** Every screen and editor page has a `## Layout` schema and every `elements` entry a
`where` phrase: when a screen changes, correct them, do not remove them. `/userdoc` owns the method
(`.agents/skills/userdoc/SKILL.md`); this skill only notices that a shell or registry change makes it necessary.
```

The `.claude/skills/` wrappers need no change.

### 4c. `doc/active-work.md`, "How This Dashboard Works"

Replace the three parts "Starting work", "Completing a standalone task" and "Completing an epic" by:

```markdown
### Starting and completing work

Move an epic or task from **Planned** to **Active** when it starts. `[ ]` means not reviewed, `[x]` means reviewed.
The completion steps are in [standards/task-completion.md](standards/task-completion.md).
```

## 5. `scripts/docs-check.mjs`

Rules:

- **Size:** every `.md` under `doc/architecture/` and `doc/standards/`, 40,000 bytes of LF text; key-files pages keep
  20,000, `key-files.md` 6,000, `folder-structure.md` 25,000. No exceptions.
- **Names:** same pages without `key-files/` (it has its own, stricter check). Fenced code is skipped. A word of a
  backtick span is checked when it is longer than 3 characters and is camelCase, two-part PascalCase, `UPPER_SNAKE`, or
  directly followed by `(`. A dotted name is checked part by part. It must be a word, a file name or a folder name of
  some tracked source file (comments count).
- **Not complained about:** plain words, CSS, commands, values (by the word rule); `<name>` patterns; recipe names
  (`Xxx`, `My…`, `showX…`, `eName`); `PREFIX_*`; four external names with a reason in the script.
- **Standards are covered:** after step 3 and US-2645 there are no false alarms there beyond the external list.
- **Cost:** `docs-check` alone 2.0 s → 3.4 s (median of 5; 3,558 source files). `npm run lint` is dominated by ESLint.
- **Not caught:** a gone name that is one lowercase word (`page.gone`), or a name that survives only in a comment.

Before adding to `EXTERNAL_NAMES`, check that the name is right. An entry no page uses is removed after the splits
(`IUnknown`, `ERR_PROXY_CONNECTION_FAILED`, `sendBeacon`, `userAgentData` are all used today).

A tested full copy was run from the repository root; its patch against today's script:

```diff
@@ -4,5 +4,7 @@
  *  - relative links and heading anchors of the live documents, and history links into the
  *    architecture, standards and guide pages;
- *  - repository paths written in backticks in the architecture and standards pages.
+ *  - repository paths written in backticks in the architecture and standards pages;
+ *  - the size of every architecture and standards page;
+ *  - names written in backticks in those pages: each one must be in a source file.
  *
  * The file list comes from git, so path compares are case-sensitive on every platform and
@@ -15,4 +17,6 @@ import { posix } from "node:path";
 const PURPOSE_LIMIT = 180;
 const PAGE_LIMIT = 20_000;
+const DOC_PAGE_LIMIT = 40_000;
+const DOC_PAGES = /^doc\/(architecture|standards)\/.*\.md$/;
 const SIZE_LIMITS = { "doc/architecture/key-files.md": 6_000, "doc/architecture/folder-structure.md": 25_000 };
 const ROUTER = "doc/architecture/key-files.md";
@@ -106,7 +110,6 @@ function checkKeyFiles() {
 
 function checkSizes() {
-    const pages = files.filter((file) => file.startsWith(PAGE_DIR));
-    for (const file of [...pages, ...Object.keys(SIZE_LIMITS)]) {
-        const limit = SIZE_LIMITS[file] ?? PAGE_LIMIT;
+    for (const file of files.filter((file) => DOC_PAGES.test(file))) {
+        const limit = SIZE_LIMITS[file] ?? (file.startsWith(PAGE_DIR) ? PAGE_LIMIT : DOC_PAGE_LIMIT);
         const size = Buffer.byteLength(read(file));
         if (size > limit) fail(file, 1, `${size} bytes, over the ${limit} limit (split it)`);
@@ -195,8 +198,63 @@ function checkProsePaths() {
 }
 
+// ---- names in prose --------------------------------------------------------------------------
+
+/** Where a name can be defined: every tracked text file of the app, its build and its tests. */
+const NAME_SOURCES = /^(src|scripts|assets|boards-assets|integration-test|mneme|launcher|snip-tool|build|patches|\.github)\/|^[^/]+$/;
+/** Documents, binaries, third-party bundles and lock files. This script too: its list below would answer itself. */
+const NOT_SOURCES = /\.(md|png|jpe?g|gif|ico|icns|bmp|mp4|webm|wasm|woff2?|ttf|exe|dll|node|zip|gz|db)$|^assets\/(vendor|excalidraw|libarchive)\/|\.min\.js$|(^|\/)(package-lock\.json|Cargo\.lock)$|^scripts\/docs-check\.mjs$/;
+
+/** Names that the pages use and no source file contains. Each states why it is right all the same. */
+const EXTERNAL_NAMES = new Map([
+    ["IUnknown", "Windows COM interface"],
+    ["sendBeacon", "web API, navigator.sendBeacon"],
+    ["userAgentData", "web API, navigator.userAgentData"],
+    ["ERR_PROXY_CONNECTION_FAILED", "Chromium network error"],
+]);
+
+/** A name made up for a recipe: `XxxEvents`, `MyEditor`, `IMyTarget`, `showXDialog`, `eName`. */
+const PLACEHOLDER = /xxx|^(show)?X[A-Z]|^I?My[A-Z]|^my[A-Z]|^eName$/i;
+
+/**
+ * Only words that can be nothing but a code name: camelCase or PascalCase with two parts, UPPER_SNAKE_CASE, or a
+ * word written as a call. Plain words, CSS, commands and values are never checked.
+ */
+const isCodeName = (word, next) => word.length > 3 && !word.endsWith("_")
+    && (next === "(" || /[a-z0-9][A-Z]|[A-Z]{2}[a-z]|^_*[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(word));
+
+function sourceWords() {
+    const words = new Set();
+    for (const file of files) {
+        if (!NAME_SOURCES.test(file) || NOT_SOURCES.test(file)) continue;
+        for (const [word] of readFileSync(file, "utf8").matchAll(/[A-Za-z_$][\w$]*/g)) words.add(word);
+        for (const part of file.split(/[/.]/)) words.add(part);
+    }
+    return words;
+}
+
+function checkProseNames() {
+    const words = sourceWords();
+    for (const file of files) {
+        if (!DOC_PAGES.test(file) || file.startsWith(PAGE_DIR)) continue;
+        eachLine(file, (line, number) => {
+            for (const [, span] of line.matchAll(/`([^`]+)`/g)) {
+                // `<name>Editor` and `renderer/<ComponentName>View.ts` are patterns, not names.
+                const text = span.replace(/[\w$]*<(?:[a-z][\w -]*|[A-Za-z]*Name)>[\w$]*|…[\w$]*/g, " ");
+                for (const match of text.matchAll(/[A-Za-z_$][\w$]*/g)) {
+                    const word = match[0];
+                    if (!isCodeName(word, text[match.index + word.length]) || words.has(word)) continue;
+                    if (PLACEHOLDER.test(word) || EXTERNAL_NAMES.has(word)) continue;
+                    fail(file, number, `no source file has the name \`${word}\` (correct it, or add it to EXTERNAL_NAMES with a reason)`);
+                }
+            }
+        });
+    }
+}
+
 checkKeyFiles();
 checkSizes();
 checkLinks();
 checkProsePaths();
+checkProseNames();
 
 if (failures.length > 0) {
```

Also in `doc/agents-common.md`, Commands: `npm run lint` comment gets ", page sizes and names" after "document links".

## 6. Links pass and the maps (last step)

1. Run `node scripts/docs-check.mjs`. Fix each broken link and heading with the "Links for the last pass" lists of
   US-2641 to US-2645, and each name it still reports.
2. Search for section numbers and unlinked anchors that the check cannot see: `§`, "section 1" near a split page name
   (known: `trait-system.md` "§12"). Code comments that name a split page: grep `src/` for `architecture/`.
3. `architecture/overview.md`: the old page names stay as entrances, so the list and the links stay. Fix only what
   step 1 reports (`pages-architecture.md#startup-details` is one). Under Related Documentation add one line:
   `Browser, scripting, editors, pages and secondary views are routers; their pages are in the folder of that name.`
4. `architecture/folder-structure.md`: it lists source and asset folders, not document folders. No change.
5. `doc/agents-common.md` (22,648 bytes today, grow by at most ~200): the Documentation Map rows keep their targets.
   Add under the table, adjusted to the folders that the split tasks really made:
   `Large pages are routers; their pages are in a folder of the same subject. docs-check limits a page to 40,000 bytes.`
   In "Dashboard rules" replace the "Task completed" bullet by:
   `- **Task completed:** follow [task-completion.md](standards/task-completion.md) (`[x]` means reviewed; an epic task stays `[ ]` until the review).`
6. `doc/tasks/backlog.md`: remove the item that ends in "(US-2522)".

## Concerns / Open questions

None open.

- The new lint rules fail until US-2641 to US-2645 are in the tree: commit the script with them or after them.
- A source change that renames a symbol now fails lint until the page is corrected. That is the purpose.

## Acceptance criteria

- No "Key Files" table in `doc/architecture/` outside `key-files.md` and `key-files/`.
- Every file of the former tables has a row; the rows of 1b are corrected.
- `node scripts/docs-check.mjs` passes, `npm run lint` passes.
- Probe: a page of 40,001 bytes and a backticked `noSuchThing()` each make `docs-check` fail (then revert).
- The two skills name no list of pages; `active-work.md` and `task-completion.md` agree about `[x]`.
- `doc/agents-common.md` grew by at most about 200 bytes.

## Files Changed

| File | Change |
|---|---|
| `scripts/docs-check.mjs` | page limit, name check |
| `doc/architecture/key-files/{browser-editor,browser-main,automation-mcp,editors-core,ui-theme,content-files,app-api,main-process,editors,scripting,trees-links,catalogs,test-host,pages-shell,shared-build}.md` | rows |
| `doc/architecture/context-menu.md`, `trait-system.md` | corrections, table removed |
| `doc/architecture/overview.md` | task id, one line in Related Documentation |
| `doc/standards/{ai-vision-descriptors,coding-style,uikit-vs-components-split}.md` | names |
| `.agents/skills/review/SKILL.md`, `.agents/skills/document/SKILL.md` | pointers instead of lists |
| `doc/active-work.md`, `doc/agents-common.md`, `doc/tasks/backlog.md` | completion rule, map note, US-2522 |

No change: `doc/architecture/folder-structure.md`, `key-files.md`, `.claude/skills/`, application source, `package.json`.

## Results of the last steps

- Links pass: every link into a split page points to the page with the answer. `doc/agents-common.md` grew by 221 bytes. `overview.md` also lists the content pages, which it never did.
- `PLACEHOLDER` lost its `i` flag after the review: it had let every word pass that starts with `x`.
- `npm run lint`: exit 0. The backlog item US-2522 is removed.
