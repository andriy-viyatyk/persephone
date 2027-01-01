# Architecture Overview

Read this before the first change to Persephone, and before creating a new module. Detail lives in the linked pages.

## Application Type

Persephone is an **Electron desktop application**, a Windows Notepad replacement for developers that also runs on
Linux. It combines:

- Monaco Editor (the VS Code engine) for text editing
- Custom editors for specific file types (grid, Markdown and more)
- A JavaScript/TypeScript execution environment for data transformation
- A built-in browser with tabs
- Boards: small local web apps that extend it

## Process Architecture

```
┌─────────────────────┬───────────────────────────────────────┐
│    Main process     │          Renderer process             │
│    (Node.js)        │   (Chromium, native VanillaView UI)   │
├─────────────────────┼───────────────────────────────────────┤
│ - Window management │ - Application shell and editors       │
│ - System tray       │ - Monaco Editor                       │
│ - File dialogs      │ - Object Model (app.*)                │
│ - Instance endpoint │ - Script execution                    │
│ - MCP HTTP server   │ - MCP call handler                    │
│ - Board trust       │ - Board frames                        │
└─────────────────────┴───────────────────────────────────────┘
              IPC between the two (src/ipc/)
```

The main process also starts helpers: Electron utility processes (board module services, board Node scripts, the
terminal host), a hidden audio window, and sidecar binaries (Tor, Mneme, the clipboard watcher).

### Key Characteristics

- **nodeIntegration: true**: the renderer has full Node.js access
- **contextIsolation: false**: Node.js is used directly in the renderer
- Scripts can `require()` any Node.js module or npm package
- Multi-window: each window has its own `app` instance

Rules that every change must keep:

- Every `ipcMain` registration authorizes its sender through `src/main/ipc/ipc-sender-guard.ts`; direct unguarded
  registrations are not allowed. See [Main-process security](main-process-security.md).
- A Persephone data file is never written with `fs.writeFile`. See [Data files](data-files.md).
- A platform branch lives in a platform backend, and availability is read from the feature table. See
  [Platform](platform.md).
- An optional `--profile <name>` selects a separate data root and its own ports and instance endpoint. It is not
  a browser profile. See [Application profiles](platform.md#application-profiles).

## Renderer Architecture

The renderer has a framework-free application shell. `src/renderer.ts` performs the asynchronous bootstrap and calls
the `mount(container)` export of `src/renderer/index.ts`. The shell, coupled components and editor bodies
are `VanillaView` classes, drawn with the components of persephone-ui-kit ([UI kit](#ui-kit)). Global styles are installed
by `theme/global-styles.ts`.

```
/src/renderer/
├── api/              # Object Model: application interfaces
├── ui/               # Application shell (layout, tabs, sidebar, dialogs)
├── editors/          # ALL editor implementations (lazy-loaded)
├── content/          # Content delivery: providers, transformers, pipes
├── scripting/        # Script execution engine and API wrappers
├── automation/       # Browser-like automation, CDP, input, snapshots
├── view/             # What every view is built on: VanillaView, keyed lists, slots, pooled rows
├── controls/         # What Persephone adds to persephone-ui-kit, and the files that load it
├── components/       # Persephone-coupled views and models
├── core/             # State primitives and utilities
├── theme/            # Colors, icons, theme definitions
└── types/            # Global type declarations
```

Folder detail: [folder-structure.md](folder-structure.md).

### Layer Responsibilities

| Layer | Responsibility | Key files |
|-------|---------------|-----------|
| **api/** | Object Model interfaces + implementations, including dialog/popover models and state | `app.ts`, `settings.ts`, `fs.ts`, `dialogs/`, `pages/`, `internal/`, `types/` |
| **ui/** | Application shell, tabs, sidebar, and native dialog/popover views | `MainPageView.ts`, `PagesView.ts`, `PageTabsView.ts` + `PageTabView.ts`, `MenuBarView.ts`, `DialogsView.ts`, `ModelViewSlotHost.ts` |
| **editors/** | File type handling, content editing | `register-editors.ts`, `base/`, `content-host/`, `monaco/`, `grid/`, `browser/`, … |
| **content/** | Content I/O pipeline — providers, transformers, pipes | `ContentPipe.ts`, `parsers.ts`, `resolvers.ts`, `providers/`, `transformers/` |
| **scripting/** | Script sandbox, API wrappers, facades | `ScriptRunner.ts`, `ScriptContext.ts`, `api-wrapper/` |
| **automation/** | Target-neutral browser-like operations, one host selector-execution entry, page-side selector grammar (open shadow roots, `frame=` steps), locator reads, predicate waits, CDP sessions, input sessions, and host-scoped refs | `selector-execution.ts`, `page-scripts.ts`, `locator-reads.ts`, `wait-for-function.ts`, `json-value.ts`, `context-loss.ts`, operation modules, target models |
| **view/** | Base class of all views, and DOM helpers: lists with keys, slots, pooled rows, `data-name` | `vanilla-view.ts`, `keyed-list.ts`, `fill-slot.ts`, `name-element.ts` |
| **controls/** | Small views for what is only a stylesheet in the kit, Persephone's dialog, menu and popover on those of the kit, and the files that load the kit; see `controls/CLAUDE.md` | `ButtonView.ts`, `InputView.ts`, `DialogFrameView.ts`, `MenuView.ts`, `kit.css`, `kit-grid.ts` |
| **components/** | Persephone-coupled components and native views only (KEEP-only) | `icons/`, `page-manager/`, `file-search/`, `tree-provider/`, `file-list/`, `file-grid/`, `git-tree/` |
| **core/** | State primitives, utilities | `state/` (TOneState, TModel), `utils/` |
| **theme/** | Design tokens, themes, static global geometry | `color.ts`, `root.css`, `themes/` |

### Dependency Rules

The following rules are enforced at error level by `import-x/no-restricted-paths` in
`eslint.config.mjs`. They apply to resolved import/export declarations and literal runtime `import()` calls; TypeScript `import("...")` type queries are not visited by this rule. The named exceptions are intentional.

1. **UI (`uiImportZone`):** the listed renderer directories outside `ui/` do not import `ui/`. The renderer composition roots may import the shell.
2. **Core (`coreBoundary`):** `core/` imports only `core/` and `shared/`, except the documented `io.tree.d.ts` imports in the two link traits and `html-resources.ts`, and `ui.d.ts` in `guard.ts`.
3. **Shared (`sharedBoundary`):** `shared/` imports no renderer or main code except the documented script declaration contracts in `link-data.ts` and `types.ts`; IPC contracts are permitted.
4. **Content (`contentZones`):** `content/` does not import `components/` or `scripting/`; editor imports are limited to the catalog, registry and browser action files. These retain file-to-editor resolution and the browser `instanceof` check.
5. **Components (`componentsZone`, `componentsScriptingZone`):** `components/` does not import `scripting/`; its only permitted editor module is the generic `editors/base/editor-catalog.ts`.
6. **View and controls (`viewZone`, `controlsZone`, Rule 6):** of `src/`, `view/` imports only `core/`, `theme/`, itself and the dependency-free `shared/disposable-store.ts`; `controls/` imports only `view/`, `core/`, `theme/` and itself.
7. **Theme (`themeZones`):** `theme/` does not import `view/`, `controls/` or application layers. It may import only the pure `shared/platform.ts` helper for platform-owned theme values; that helper has no renderer dependency. Its only permitted IPC module is `ipc/renderer/api`, used for native theme synchronization.
8. **API (`apiBoardZone`, `capabilitiesBoardZone`):** its board-editor imports are limited by the documented exceptions, and capabilities cannot import board-editor implementation.
9. **Editor base (the `editors/base` zones):** editor base does not import board or catalog implementation or domain modules, except the pure `shared/board/board-editor-id.ts` helper.
10. **Audio (`audioZone`):** `audio/` does not import other renderer layers; IPC and shared contracts remain available.
11. **Automation (`automationZone`):** `automation/` imports only `api/`, `core/`, IPC and shared contracts among the listed layers.
12. **Guides (`guidesZone`):** `guides/` does not import audio, automation, components, content, editors, i18n, scripting, theme, renderer types, `view/` or `controls/`.
13. **Internationalization (`i18nZone`):** `i18n/` does not import API, audio, automation, components, content, editors, guides, scripting, theme or renderer types; `controls/` remains allowed, which takes the translated texts.
14. **Main Git plumbing (`mainGitZone`):** `src/main/git/` imports no board or catalog module (`main/board-catalog/`, `main/catalog/`, `shared/board/`, `shared/catalog/`); they depend on it, never the reverse.
15. **Main catalogs (`mainCatalogZone`):** `src/main/catalog/` serves every catalog kind and imports neither `main/board-catalog/`, `main/board/` nor `shared/board/`; board catalog code builds on it.
16. **UI kit (`no-restricted-imports`):** everything in `src/` imports the kit by the names of its packages, never by a path into `ui-kit/`. `core/` and `shared/` can't import it at all (rules 2 and 3).

There is also no runtime import cycle in `src/`; `scripts/import-cycles-check.mjs` checks this in `npm run lint`
(type-only and lazy `import()` imports do not count).

Layer roles, for orientation (the zones above are the enforced part): `core/` is the foundation; `view/` and
`controls/` are the base of all views and know nothing of the application; `components/` holds
Persephone-coupled views (`icons/`, `page-manager/`, `file-search/`, `tree-provider/`, `file-list/`, `file-grid/`,
`git-tree/`, `pipe-status/`, `catalog-publish/`), and never a pure primitive ([where UI code
lives](../standards/where-ui-code-lives.md)); `api/` is the Object Model and service
layer; `content/` is the link and I/O pipeline; `editors/` implement page types; `scripting/` wraps `api/`, `editors/`
and `content/` for scripts; `ui/` owns shell views and wiring and imports the lower layers. `scripting/` and `editors/`
may import every layer below them.

The remaining targets are not enforced as complete boundaries. These edges exist:

1. **API -> editors:** page lifecycle, editor models and factories in `api/` depend on editors.
2. **API -> scripting:** script startup, runners and the AI-call integration cross the boundary.
3. **API -> content:** bootstrap, board providers and page lifecycle use the content pipeline.
4. **API -> components:** the creatable-item folder icon.
5. **Content -> editors:** the documented catalog, registry and browser files.
6. **Components -> editors:** the documented generic catalog file.

## UI Kit

Buttons, inputs, lists, trees, menus, dialogs, the grid and the Markdown viewer come from
[persephone-ui-kit](https://github.com/andriy-viyatyk/persephone-ui-kit), a library with a repository of its own. It is a git
submodule in `ui-kit/` at a fixed commit, and is built from its source with the rest of the renderer: an empty folder needs
`git submodule update --init`.
`tsconfig.json` (`paths`) and `vite.renderer.config.ts` (`ui-kit/vite.aliases.ts`) know its packages by name.

| Package | How it is loaded |
|---|---|
| `@persephone-ui/core` | At the start: `src/renderer.ts` loads `controls/kit.css`, and every view imports the components directly. `src/renderer/index.ts` starts its tooltips and the x of its inputs |
| `@persephone-ui/advanced` | `controls/kit-advanced.ts`, with the views that need it: trees, find bar, image viewport, tab list, path and tags fields |
| `@persephone-ui/dates` | `controls/kit-dates.ts` |
| `@persephone-ui/av-grid` | `controls/kit-grid.ts`, which loads the two above too, as the grid uses them |
| `@persephone-ui/markdown-viewer` | `controls/kit-markdown.ts` |
| `@persephone-ui/render-grid` | Directly: it has no stylesheet and no texts |

- **Import what a `kit-*.ts` exports from there, not from the package.** Each one brings the stylesheet of its package and
  gives it the translated texts. From the package itself take only types, and functions without a UI.
- **Stylesheets are in cascade layers**, in the order of `theme/style-layers.css`: `base` (native elements), `controls` (the kit
  and `controls/`), `app` (`ui/`, `components/`), `editor` (`editors/`). A rule without a layer wins over all of them.
- **Colors** come from the `--p-*` variables, which `theme/p-vars.ts` sets from the theme; the kit makes its `--pk-*` from them.
- **Texts:** `i18n/kit-texts.ts` translates them. `i18n/startup.ts` gives those of `core` to the kit at once, and the others to
  `controls/control-text.ts`, from where each `kit-*.ts` takes its own.
- **A component of the kit and a `VanillaView` fit together:** `this.child(...)` takes both. `update` of a component takes only the
  options that change, that of a view all of them. `nameElement` gives a component its `data-type` and `data-name`
  ([UI element contract](ui-element-contract.md)).
- **What belongs into the kit and what into Persephone** is in [where UI code lives](../standards/where-ui-code-lives.md) and in
  `ui-kit/docs/principles.md`. A change of the kit is committed and pushed in its repository first, then
  the submodule here.

Documentation of the kit, in the submodule: `ui-kit/docs/architecture.md`, and for each package the components with their rules,
options and examples. Start with `ui-kit/packages/core/docs/index.md`, which lists the components of `dates` and `advanced` too;
the grid is in `ui-kit/packages/av-grid/docs/index.md`, the Markdown viewer in `ui-kit/packages/markdown-viewer/docs/index.md`.

Boards get minified files of the same commit: [the UI kit in a board](boards.md#the-ui-kit-in-a-board).

## Object Model

The **Object Model** is the central concept: a single typed API (`app.*`) that native views, boards, user scripts and
coding agents use.

```
  Consumers:       Native UI │ User scripts and boards │ Coding agents
  Access:      direct import │ app / page globals      │ call paths, .d.ts types
  Object Model:  app.settings, app.fs, app.pages, app.window, app.ui, ...
  Implementation:  src/renderer/api/  (one module per interface)
```

### Key interfaces

| Interface | Type | Purpose |
|-----------|------|---------|
| `app.settings` | `ISettings` | Theme, user preferences |
| `app.themes`, `app.languages` | `IThemes`, `ILanguages` | Themes and UI language packs |
| `app.editors` | `IEditorRegistry` | Available editors, resolution |
| `app.recent` | `IRecentFiles` | Recently opened files |
| `app.fs` | `IFileSystem` | File I/O, dialogs, paths |
| `app.window` | `IWindow` | Window state, menu bar, zoom, multi-window, mute, keep awake, the `screen` automation host |
| `app.shell` | `IShell` | OS integration, screen snip, encryption, version |
| `app.ui` | `IUserInterface` | Dialogs, notifications, element highlights |
| `app.downloads` | `IDownloads` | Download tracking |
| `app.menuFolders` | `IMenuFolders` | Sidebar folder shortcuts |
| `app.pages` | `PagesModel` | Page/tab collection, lifecycle |
| `app.proc` | `IProc` | Spawn external processes and stream output |
| `app.boards`, `app.boardVars` | `IBoards`, `IBoardVars` | Board lifecycle and board variables |
| `app.siteExtensions` | `ISiteExtensions` | Site extension inventory and authoring |
| `app.capabilities` | `ICapabilities` | Unified capability client |

The type definitions in `src/renderer/api/types/*.d.ts` are compile contracts, script IntelliSense and
documentation. Service descriptors and the `ai-vision` description of the tree:
[object-model.md](object-model.md).

## Bootstrap Sequence

Each window boots through `src/renderer.ts`, after main (`src/main.ts`, `setupMainProcess()` in
`src/main/app/main-setup.ts`) has created it:

1. Locale and Monaco's messages load, then the saved theme is installed, before anything that can load Monaco.
2. `app.startup()` runs the phases of `src/renderer/api/app-startup.ts`: `bootstrap`, `services`, `before-pages`
   (registries, renderer RPC queue, page restore), `events` (handlers, then RPC ready), `before-mount`.
3. `mount(container)` runs, then `api.windowReady()` tells main the window can receive events.
4. Deferred work (Mneme, autoload scripts, MCP and clipboard settings effects) starts 1.5 seconds later.

A new service goes into the service table or a startup row, not into `App`. Phases, restore and shutdown:
[startup-and-shutdown.md](pages/startup-and-shutdown.md#startup-details).

## Key Subsystems

### State Management

Custom reactive primitives in `core/state/` (`TOneState`, `TModel`, `TComponentModel`); Object Model modules use
them internally, and every editor extends `EditorModel<TState>`. See [state-management.md](state-management.md).

### Editor System

Every editor is an `EditorModel` subclass in `editors/`, loaded with `import()` for code splitting. Text editors
expose a `TextFileModel` through `contentHost` and register `CONTENT_HOST_TRAIT`, so a page can switch between them.
Scripts reach the current editor through `page.editor` and switch with `page.editorSwitches`. The new-page menu is
grouped by the `editor-categories` setting. See [editors.md](editors.md) and the
[editor guide](../standards/editor-guide.md).

### Pages

A tab is a `PageModel` that hosts one main editor and optional secondary panels; two tabs can be grouped side by
side. See [pages-architecture.md](pages-architecture.md) and [secondary-views.md](secondary-views.md).

### Scripting System

JavaScript and TypeScript (types stripped by sucrase) run with `page`, `app` and `io` globals and full Node.js
access. API wrappers give typed access, editor facades give typed editor operations, and event subscriptions are
cleaned up when a script ends. See [scripting.md](scripting.md).

### MCP Integration

External agents control Persephone through a Streamable HTTP MCP server on loopback (default port 7865, setting
`mcp.enabled`). It advertises one tool, `call`, which walks the object model by path. Main resolves `main` and
`windows[i]` and forwards the rest to a renderer. See [mcp-server.md](mcp-server.md).

### Content Delivery Pipeline

`content/` separates editors from data sources: a pipe is a provider (bytes) with transformers (effects). Opening a
link passes one `ILinkData` object through parsers, resolvers and the open handler. Pipe state is persisted in the
page state. See [content-pipeline.md](content-pipeline.md) and [text-documents.md](text-documents.md).

### Capabilities

A capability is a versioned operation (`text.open`, `image.edit`, `audio@1`) that a platform or board provider
serves. Main resolves and authorizes the provider on every call. See [capabilities.md](capabilities.md).

### Boards

A board is a folder with a `board-manifest.json`: a local web app in a cross-origin iframe on its own `board://`
origin, with a bridge (`window.persephone`), permissions that the user grants, and optionally a Node module service.
See [boards.md](boards.md), [board-bridge.md](board-bridge.md), [board-services.md](board-services.md) and
[board-catalogs.md](board-catalogs.md).

### Browser

The built-in browser hosts Chromium `<webview>` guests. See [browser-editor.md](browser-editor.md).

### Trait System

Drag-and-drop type negotiation over native HTML5 drag events: trait sets in `core/traits/`, and a registry from
serializable ids to trait sets. See [trait-system.md](trait-system.md).

### Theming System

Colors are CSS custom properties: `color.ts` returns `var()` references and theme definitions set the values. Never
hard-code a color. See [theming.md](theming.md).

### Mneme Knowledge-Base Service

An optional Rust sidecar (`mneme/`) that indexes markdown folders for search and serves MCP. The renderer reaches it
through one shared client and the `mneme://` schemes. See [mneme.md](mneme.md).

### Clipboard History

An opt-in main-process service that stores captured clipboard items; a panel and `.clipboard` in `call` read them,
never the live OS clipboard. See [clipboard-history.md](clipboard-history.md).

### Voice Typing

Dictation into the focused editor or web page through a speech provider board. See
[voice-typing.md](voice-typing.md).

### UI Test Runner

`persephone-test` runs UI test files from a process outside the window under test. See
[ui-test-runner.md](ui-test-runner.md). When tests may run:
[Smoke test, not UI tests](../agents-common.md#smoke-test-not-ui-tests).

## Design Principles

### 1. Core First
Keep the core text editing experience fast and lightweight. Heavy features load on demand.

### 2. Async Imports for Editors
```typescript
// CORRECT - async import preserves code splitting
const { ArchiveEditorView } = await import("../archive/ArchiveEditorView");

// WRONG - static import grows the main bundle
import { ArchiveEditorView } from "../archive/ArchiveEditorView";
```

### 3. Container with Building Blocks
Persephone provides UI building blocks (toolbar, editors, grouped pages). Users bring their own integrations via
Node.js/npm; the app needs no built-in database or API integrations.

### 4. Consistent Editor Structure
Editors follow one pattern:
```
editors/<name>/
├── index.ts              # EditorModule registration (factory, matchers, native View)
├── <Name>Editor.ts       # EditorModel subclass: state, lifecycle, logic
├── <Name>BodyView.ts     # Native body composed by the page view
└── components/           # Editor-specific, optional
```

## File Naming Conventions

| Type | Convention | Example |
|------|------------|---------|
| Model/State | PascalCase.ts | `PagesModel.ts` |
| Utility | kebab-case.ts | `csv-utils.ts` |
| Types | kebab-case.d.ts | `page.d.ts`, `settings.d.ts` |
| Index | index.ts | `index.ts` |

## Related Documentation

- [Folder Structure](folder-structure.md) and [Key files](key-files.md)
- [Editors](editors.md), [Pages](pages-architecture.md), [Secondary views](secondary-views.md),
  [Browser](browser-editor.md)
- [State](state-management.md), [Scripting](scripting.md), [Object model](object-model.md)
- [Content pipeline](content-pipeline.md), [Text documents](text-documents.md), [Board content delivery](board-content-delivery.md)
- [Context Menu](context-menu.md), [Trait System](trait-system.md), [UI element contract](ui-element-contract.md)
- [Boards](boards.md), [Board bridge](board-bridge.md), [Board services](board-services.md),
  [Board catalogs](board-catalogs.md), [Capabilities](capabilities.md), [Platform capabilities](platform-capabilities.md)
- [Platform](platform.md), [Data files](data-files.md), [Main-process security](main-process-security.md),
  [MCP server](mcp-server.md), [UI test runner](ui-test-runner.md)
- [Theming](theming.md), [Mneme](mneme.md), [Clipboard history](clipboard-history.md),
  [Voice Typing](voice-typing.md)

Browser, scripting, editors, pages and secondary views are routers: their pages are in the folder of that name.
