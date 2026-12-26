# Script Library, Autoload and Type Definitions

Library imports, IntelliSense, the script panel, the setup wizard, autoload scripts and the script API type definitions.
How globals reach a module is in [runner.md](runner.md#execution-model).

## Script Library Imports

When a script library folder is linked (via `script-library.path` setting), scripts can import library modules:

```javascript
const { greet } = require("library/utils/helpers");
const config = require("library/config");
```

- `require("library/...")` resolves to `{script-library.path}/...`
- Supports `.ts` and `.js` files — TypeScript files are transpiled via sucrase; `.js` files with ES module syntax (`export`/`import`) are also transpiled (imports transform only)
- Extension auto-resolution: tries exact path, `.ts`, `.js`, `/index.ts`, `/index.js`
- Relative requires within library modules work naturally (e.g., `require('./db-config')` inside a library file)

- **Module cache:** `customRequire()` deletes the specific module from `require.cache` before loading it when the target is a `library/` id or a file inside the library folder, and `moduleRequire` does the same for a relative target inside the library folder. So each such module is compiled with the current context's bindings, and autoload reloads pick up changed dependencies before the next user run.
- **Cache clearing on file changes:** `ScriptLibrary` owns a dirty flag, initially true. `prepare()` clears the full library cache and resets the flag when a library path exists and the flag is dirty. The file watcher marks it dirty after a library scan. With no library path, the flag stays dirty.

- When the library is not linked, `customRequire("library/...")` throws a descriptive error.

Implementation: `ScriptLibrary.ts` owns lazy sucrase loading, TypeScript transpilation, library extension preparation, and cache invalidation. It supplies the synchronous transform getter to `library-require.ts`, which provides `registerLibraryExtensions()` (`.ts` and `.js` handlers via `require.extensions`), `resolveLibraryModule()` (path resolution), and `clearLibraryRequireCache()`. The existing path watcher remains in `library-require.ts` and clears old and new library roots. The `customRequire` function is created per-context in `ScriptContext.createCustomRequire()`.

## Library IntelliSense

Monaco provides IntelliSense (autocomplete, type checking) for library modules. When a script library folder is linked, all library `.ts`/`.js` files are registered with Monaco via `addExtraLib()`, and compiler options include `paths: { "library/*": ["file:///library/*"] }` so that `import`/`require` of `library/...` paths resolve to the registered virtual files.

- Lazy-loaded: `loadLibraryIntelliSense()` is called from `initMonaco()` (in `configure-monaco.ts`)
- Live updates: subscribes to `libraryService.state` changes, disposes old extra-lib registrations and re-registers on library changes
- Path completion: a `CompletionItemProvider` triggers inside `require("library/...")` strings, suggesting folders and files from the library. Folders show with folder icon and re-trigger suggestions; files show without extension (matching runtime auto-resolution). Registered once per language (JS/TS), reads `allFiles` dynamically.
- Implementation: `/src/renderer/api/setup/library-intellisense.ts`

## Script Panel Library Integration

The script panel toolbar includes a **script selector dropdown** (Select) and a **save button** for loading/saving scripts from the `script-panel/` folder in the library.

**Script selector dropdown:**
- Lists scripts from `script-panel/{pageLanguage}/` and `script-panel/all/` (prefixed with `all/` to distinguish)
- First entry is always "(unsaved script)" representing the ad-hoc script
- Selecting a script reads the file and loads its content into the editor
- Subscribes to `libraryService.state` for live refresh when library files change; the model then reads the selected script again, unless the panel has edits of its own

**Save button (SaveIcon):**
- Disabled when content is unmodified (for selected library scripts); always enabled for ad-hoc scripts (acts as "save as")
- Ad-hoc script: shows `InputDialog` with filename input + radio buttons for folder choice (`{language}` or `all`)
- Selected library script: overwrites the file; when the file changed since the panel read it, the panel asks first and `saveScript()` of the text editor facade throws without writing
- Ctrl+S shortcut triggers save when script panel editor is focused
- Creates `script-panel/{folder}/` directory if it doesn't exist; shows overwrite confirmation if file exists

**State:** `ScriptPanelState` includes `selectedScript: string | null` (file path) and `dirty: boolean` (modification indicator). Both are persisted to cache and restored on app restart.

- Implementation: `/src/renderer/editors/base/script-panel/ScriptPanel.ts` (`ScriptPanelModel`, which owns selection, save and open in tab) and `ScriptPanelView.ts` (native view); the dropdown entries come from `/src/renderer/scripting/script-library-actions.ts`

## Library Setup Wizard

When no library is linked, actions that need the library (sidebar "Select Folder", settings "Browse...", script panel save) open the **Library Setup Dialog** instead of a raw folder picker.

**Dialog:** `showLibrarySetupDialog()` — async `TDialogModel` pattern, returns `Promise<string | undefined>` (linked path or cancelled).
- Folder input field + "Browse..." button (Electron folder dialog)
- "Copy example scripts" checkbox (default: checked) — copies bundled examples from `assets/script-library/` to the target folder, skipping files that already exist
- Creates target folder if it doesn't exist
- Saves path to `script-library.path` setting on success

**Bundled example scripts** (`assets/script-library/`):
- `script-panel/all/` — example, base64-encode, base64-decode
- `script-panel/plaintext/` — sort-lines, parse-jwt-token
- `script-panel/json/` — format-json
- `utils/helpers.ts` — shared module demonstrating `require("library/...")`
- `script-panel/xml/` — docx-to-markdown, xlsx-sheet-to-csv
- `autoload/register-all.ts` — autoload registration example
- `file-scripts/file-properties.ts` — shows the properties of a file

**Copy logic:** `copyExampleScripts(targetPath)` in `library-service.ts` — resolves asset path via `api.getAppRootPath()`, recursively copies files, never overwrites existing.

- Implementation: `/src/renderer/api/dialogs/LibrarySetupDialog.ts`

## Autoload Scripts

Registration scripts in the Script Library's `autoload/` subfolder are loaded automatically when the window opens. They subscribe to application events via `app.events` and persist for the window session.

### Convention

```typescript
// autoload/01-custom-menu.ts
export function register() {
    app.events.fileExplorer.itemContextMenu.subscribe((event) => {
        event.items.push({ label: "Custom Action", onClick: () => { ... } });
    });
}
```

Scripts must export a named `register` function. Files without it are skipped (utility modules). Loading order is alphabetical by filename (prefix with `01-`, `02-` to control order).

### Architecture

```
AutoloadRunner (scripting/)
    │
    ├── autoloadService (api/autoload-service.ts)  ← thin wrapper for lifecycle
    │
    ├── loadScripts()
    │     ├── scan autoload/ once; return if no .ts/.js files
    │     ├── scriptLibrary.prepare()
    │     ├── new ScriptContext({ origin: "autoload", libraryPath })
    │     └── for each .ts/.js in autoload/ (sorted):
    │           ├── context.customRequire(filePath)  ← always-fresh, injects context
    │           └── mod.register()     ← await if async
    │
    ├── markNeedsReload()  ← called by LibraryService on file changes
    │     └── Sets state.needsReload = true (reactive via TOneState)
    │
    └── dispose()  ← ScriptContext.dispose(), unsubscribes all; supersedes a load in progress
```

**Bootstrap:** The deferred startup task `mneme-and-autoload-startup` (`api/app-startup.ts`, `delayMs: 1500`, skipped in session windows) loads the scripts after startup restore, so window rendering is not blocked.

**Reload:** When `LibraryService` detects file changes, it calls `markNeedsReload()`. A yellow refresh button appears in the header (next to zoom indicator). User clicks to reload all scripts (disposes old context, loads fresh).

**Latest load wins:** `dispose()` raises a generation number. A load that started before it (a second reload, or the library being unlinked) stops at its next check, disposes its own context, and changes no state and shows no notification.

**Error handling:** All-or-nothing. If any `register()` throws, all subscriptions from all scripts are unsubscribed, error notification shown.

**State:** `AutoloadRunner.state` is a `TOneState<{ isLoaded, needsReload }>`. The `autoload-reload` button in `ui/app/AppHeaderView.ts` subscribes to this state.

## Type Definitions

Script API types are defined in `/src/renderer/api/types/`:

| File | Defines |
|------|---------|
| `index.d.ts` | Global declarations: `app: IApp`, `page: IPage \| undefined`, `ui: IUiLog`, `io: IIoNamespace`, `styledText()`, `preventOutput()`, `require()` |
| `app.d.ts` | `IApp` — root application interface |
| `page.d.ts` | `IPage` — page/tab interface |
| `pages.d.ts` | `IPageCollection` — pages management |
| `page-panels.d.ts` | `IPagePanel`, `IPagePanels`, and panel child nodes — live page sidebar panel surface, including the Boards panel roots and permitted-state records |
| `archive-editor.d.ts` | `IArchiveEditor` — archive entries and extraction |
| `env-vars-editor.d.ts` | `IEnvVarsEditor` — environment-variable state and actions |
| `folder-view-editor.d.ts` | `IFolderViewEditor` — provider-backed folder navigation |
| `git-tree-editor.d.ts` | `IGitTreeEditor` — Git history, refs, and changes |
| `log-view-editor.d.ts` | `ILogViewEditor` — Log View entries and non-blocking output |
| `window.d.ts` | `IWindow`, `IWindowScreen`, `IMenuBar` — window, global mute inspection/release, Keep Screen Awake state, app-window automation, and Menu Bar controls |
| `common.d.ts` | `IDisposable`, `IEvent`, `Language`, `EditorView` |
| `boards.d.ts` | `IBoards` — `app.boards` board lifecycle + published-catalog operations |
| `board-editor.d.ts` | `IBoardEditor` — board metadata, trust/render state, shared automation, secondary views, and reload |
| `capabilities.d.ts` | `ICapabilities` — built-in content-opening and editing handoffs |
| `board-info-editor.d.ts` | `IBoardInfoEditor` — Board Info install/properties snapshots, Git source lists/status, and confirmation-gated checkout actions |
| `toolset-editor.d.ts` | `IToolsetEditor` — registered toolset state and open/refresh actions |
| `tools.d.ts` | `ITools`, `IToolsets` — root-only Agent Tools call-tree contract (not an `app.tools` property) |
| `tools-hub-editor.d.ts` | `IToolsHubEditor` — Tools & Editors hub tab state |
| `mneme-config-editor.d.ts` | `IMnemeConfigEditor` — Mneme service, root, model, and reindex state/actions |
| `mneme-root-editor.d.ts` | `IMnemeRootEditor` — Mneme root search state and actions |
| `board-vars.d.ts` | `IBoardVars` — `app.boardVars` admin access to the board secrets store (get/set/list per namespace, unrestricted — unlike a board's own sandboxed `persephone.var.*`) |
| `text-editor.d.ts` | `ITextEditor` — Monaco editor operations |
| `grid-editor.d.ts` | `IGridEditor` — grid editor operations |
| `link-editor.d.ts` | `ILinkEditor` — link manager operations |
| `markdown-editor.d.ts` | `IMarkdownEditor` |
| `svg-editor.d.ts` | `ISvgEditor` |
| `html-editor.d.ts` | `IHtmlEditor` |
| `mermaid-editor.d.ts` | `IMermaidEditor` |
| `video-editor.d.ts` | `IVideoEditor` |
| `file-diff-editor.d.ts` | `IFileDiffEditor` |
| `compare.d.ts` | `ICompareMode`, `IComparePair` |
| `browser-editor.d.ts` | `IBrowserEditor` plus browser/board/app-window automation result types |
| `ui.d.ts` | `IUserInterface`, `IAlerts`, `IAlert`, `ITextDialogOptions`, `ITextDialogResult`, `IHighlightOptions`, `IHighlightResult` — dialogs, notifications, alert inspection, and element highlights |
| `ui-log.d.ts` | `IUiLog`, `IUiDialog`, `IUiShow`, `IProgress`, `IGrid`, `IGridColumn`, `IDialogResult`, `IStyledTextBuilder`, `IStyledLogBuilder` — Log View UI facade |
| `about-editor.d.ts` | `IAboutEditor` — About guide browser |
| `automation.d.ts` | `IAutomationMethods` — shared browser, board and app-window automation members |
| `downloads.d.ts` | `IDownloads` — `app.downloads` |
| `editors.d.ts` | `IEditorRegistry` — `app.editors` |
| `element-highlights.d.ts` | `IElementHighlights` — `elements` and `highlight` |
| `events.d.ts` | `IAppEvents` and the event channel types |
| `fs.d.ts` | `IFileSystem` — `app.fs` |
| `generic-editor.d.ts` | `IGenericEditor` — editors without an operation facade |
| `image-editor.d.ts` | `IImageEditor` |
| `io.d.ts` | `IIoNamespace` — the `io` global |
| `io.link-data.d.ts` | `ILinkData` — the link pipeline record |
| `io.pipe.d.ts` | `IContentPipe` |
| `io.provider.d.ts` | `IProvider` |
| `io.transformer.d.ts` | `ITransformer` |
| `io.tree.d.ts` | `ITreeProvider` and `ILink` |
| `languages.d.ts` | `ILanguages` — `app.languages` |
| `mcp-inspector-editor.d.ts` | `IMcpInspectorEditor` |
| `menu-folders.d.ts` | `IMenuFolders` — `app.menuFolders` |
| `page-editor-switches.d.ts` | `IPageEditorSwitches` |
| `page-history.d.ts` | `IPageHistory` |
| `page-tab.d.ts` | `IPageTab` |
| `proc.d.ts` | `IProc` — `app.proc` |
| `recent.d.ts` | `IRecentFiles` — `app.recent` |
| `settings.d.ts` | `ISettings` — `app.settings` |
| `shell.d.ts` | `IShell` — `app.shell` |
| `site-extensions.d.ts` | `ISiteExtensions` — `app.siteExtensions` |
| `themes.d.ts` | `IThemes` — `app.themes` |

These files serve dual purpose: TypeScript type checking **and** IDE IntelliSense for script authors.
