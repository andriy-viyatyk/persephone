# Architecture Overview

## Editor categories

The new-page editor menu and Tools & Editors surfaces use the ordered `editor-categories` setting.
`EditorCategoriesModel` in `api/` owns its `{ id, name, items }` records, exclusive membership, and
board-pin pruning; Top is fixed first, while Other is derived from eligible unassigned editors.
Every trusted board is eligible, including file-associated boards; disabled bundled boards are
excluded. The Tools & Editors views in `editors/tools-hub/` include `EditorsTreeView`, which merges
the built-in catalog with the renderer `BoardRegistry`, and `EditorCategoriesView`, which shares
its column-flow list with the anchored new-tab popover. The previous
`pinned-editors` array migrates into Top at settings load and is removed.

> Read this document before creating new modules or making architectural changes.

## Application Type

persephone is an **Electron desktop application** — a Windows Notepad replacement designed for developers. It combines:
- Monaco Editor (VS Code engine) for text editing
- Custom editors for specific file types (Grid, Markdown, etc.)
- JavaScript/TypeScript execution environment for data transformation
- Built-in browser with multi-tab support

## Process Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Electron Application                      │
├─────────────────────┬───────────────────────────────────────┤
│    Main Process     │          Renderer Process             │
│    (Node.js)        │       (Chromium + native VanillaView) │
├─────────────────────┼───────────────────────────────────────┤
│ - Window management │ - Native VanillaView application     │
│ - System tray       │ - Monaco Editor                       │
│ - File dialogs      │ - Object Model (app.*)                │
│ - Instance endpoint │ - Script execution                    │
│ - MCP HTTP server   │ - MCP command handler                 │
│ - Native menus      │ - Editor system                       │
│ - Version service   │                                       │
└─────────────────────┴───────────────────────────────────────┘
         │                           │
         └───────── IPC ─────────────┘
              (Inter-Process Communication)
```

### Key Characteristics

- **nodeIntegration: true** — Renderer has full Node.js access
- **contextIsolation: false** — Direct Node.js in renderer
- Scripts can `require()` any Node.js module or npm package
- Multi-window support — each window has its own `app` instance

### Platform identity and feature availability

`src/shared/platform.ts` is the pure shared owner of the Node platform value and the
`isWindows`, `isLinux`, and `isMac` predicates. It has no Electron dependency, so main and
renderer code can use the same identity helpers. `src/shared/platform-features.ts` owns the
static availability matrix for platform-specific features; callers use
`getPlatformFeature(id)` for an `{ available, reason? }` result. An unavailable result also carries a `reasonMessage` catalog key. `featureUnavailableReason(id)` returns the English reason (MCP, scripting, logs, thrown errors) and `translatedFeatureUnavailableReason(id)` the same reason in the UI language. Settings sections, quick-settings entries and creatable items declare a `requiresFeature` id, which `isFeatureRequirementMet` evaluates. UI surfaces hide unavailable
features, while MCP and scripting entry points return the shared reason. The matrix describes
implemented availability. A slot may also be `"probed"` (`desktop.tray` on Linux): the static
answer is "unavailable", `platformFeatureSupport(id)` reports `"yes" | "probed" | "no"`, and the
backend decides at run time.

**Per-concern platform backends.** Each OS-facing concern (file clipboard, tray, default-browser
registration, board shortcut, executable lookup, terminal launcher, browser file-access roots) has
an owner module that declares a backend interface and selects the implementation with
`selectPlatformBackend(featureId, slots)` in `src/shared/platform-backend.ts`. The backends are
`*-windows.ts` and `*-linux.ts` files beside the owner. Selection is tied to the feature table:
when the feature is available the slot's factory runs once at selection (a missing slot throws, so
the table and the backends cannot disagree); when it is unavailable the selected backend is an
unsupported one whose every method throws `codedError("unsupported-platform", reason)`. Backend
interfaces hold methods only (no data members, no member named `then` or `toJSON`). Because the
unsupported backend throws synchronously, an owner with promise-returning backends wraps the call
in an `async` function. A caller that wants a soft answer on an unsupported platform asks the
feature table first. The renderer cannot load main-process backends, which is why the link between
table and backends runs through selection and not through the table reading the backends.

The ESLint platform-check rule in `eslint.config.mjs` counts `process.platform`, `os.platform()`
and `isLinux` / `isWindows` / `isMac` uses outside the platform modules and backends. A remaining
use is listed in the `platformChecks` allowlist as `{ max, reason }`; the budget must match the real count
and shrinks as call sites move into backends. `toForwardSlashPath` in `src/shared/platform.ts`
is the shared native-to-forward-slash path conversion.

Renderer paths go through `src/renderer/core/utils/file-path.ts`, which uses the current
platform's native path semantics. Backslashes are separators on Windows and ordinary filename
characters on POSIX; path comparisons preserve case on POSIX. Application shortcuts whose
identities are centrally owned use `src/shared/keymap.ts` for their key, modifiers, and display
label, with `Ctrl` as the primary modifier except on macOS (`Cmd`).

### Application profiles

The optional `--profile` argument selects a separate application data root at
`<Electron appData>/persephone-profiles/<name>`. Electron supplies the platform-specific
`appData` location. Names are normalized to lowercase and limited to
1–32 ASCII letters, digits, and hyphens; `default` is reserved. Without the option, the
existing data root remains in use. Main sets Electron's `userData` and `sessionData` before
acquiring the single-instance lock, and the platform-specific instance endpoint routes requests by profile.
Board window identities and shortcuts retain the profile as well. This application profile is
separate from the browser profiles that select session partitions within an application instance.

`--profile-dir <path>` overrides the data root for a named profile and requires `--profile <name>`;
using it alone is an argument error. The path is resolved to an absolute path. The profile name
still determines the instance identity, ports and endpoint routing, and board-window relaunches retain
both options.

The instance endpoint is a Windows named pipe on Windows and a Unix-domain socket under
`$XDG_RUNTIME_DIR` on Linux. If the Linux runtime directory is unset, the socket server does not
start and profile probing fails closed. On Linux, startup probes an existing socket before reclaiming
a stale socket path, and shutdown removes the socket owned by that process. Linux launches hand off
through Electron's single-instance lock and `second-instance` event; the Rust named-pipe launcher
remains Windows-only. Every pipe message, the
`second-instance` handler and the startup launch row go through `src/main/launch-dispatch.ts`; a `BOARD <path>`
message is parsed by `parseLaunchArguments` like any other launch input. The launcher passes options in
`--name=value` form, and a second instance hands its original command line over in the lock data, because
Chromium reorders the one it forwards. One `resolveBoardRoot` rule (a folder
with a board manifest) decides board paths, so the pipe cannot open a window for any other path.

Main passes the profile name to renderer windows at creation. Unconfigured named profiles use
ports 7965 (MCP), 7800 (Mneme), 7966 (video streaming), and 9052 (Tor); explicit settings
still take precedence. Named profiles do not register as the system default browser or run the
automatic application update check.

### UI test runner

The built-in UI test runner keeps execution outside the window being tested. A windowless main-
process controller starts a test-host utility process and a separate Persephone instance with a
visible window. The host imports the test file, sends requests through the instance's per-run MCP
endpoint, gathers per-test results, and returns the final exit code. This lets the host survive a
renderer crash or an app restart. `persephone-test.exe` is the console entry point that forwards
arguments and exposes the runner's output and exit status to command shells.

The Linux development test host removes `CHROME_DESKTOP` from the environment used to spawn the
test app. Electron's main process sets this variable, and inheriting it caused the child app's
Chromium zygote to exit during startup. Other inherited display, session, and test-fixture variables
are preserved. The Windows spawn environment is unchanged.

The product runner owns test execution, context APIs, page cleanup, screenshots, and per-run
reports. The repository's `integration-test/run.mjs` stays a suite wrapper: it owns test discovery,
fixtures, profile seeding, suite filters and aggregate reports. The suite contract and user guide
are documented in [UI integration tests](../standards/integration-tests.md) and the
[web-app test guide](../../assets/guides/agents/web-app-tests/index.md).

`persephone-test --reporter json-lines` streams versioned run, test, hook-failure, and completion
events to stdout while keeping ordinary diagnostics on stderr; `report.json` remains the detailed
per-run artifact.

Inside the host, `RunSession` holds the per-run state (configuration, timeouts, launcher, log, test window) and follows the current MCP
client across restarts, `RunPlan` selects and orders files and tests, and `ScopedPhase` is the timeout, setup and
failure-capture skeleton shared by test attempts and file hooks.
The human and JSON Lines reporters are separate classes fed by the same run summary. Automation wait limits live in
`src/shared/automation-timeouts.ts`, derived from the `call` bridge ceiling, so clamps in the renderer, main and call
policy follow one number. `persephone-test --init <folder>` copies the offline starter suite from
`assets/test-suite-template/` and exits without starting an app window.

### Data files

Persephone's own data files (tabs, settings, trust lists, stores, caches) follow one rule: **missing** gives defaults;
**unreadable** (parse or validation) is renamed to `<name>.<time>.bad` beside the file (newest 3 stay) and reported
once; **locked** is never overwritten; **writes** are atomic (temporary file, `fsync`, rename).
`src/shared/node/durable-file.ts` owns this for main and renderer. Do not write a data file with `fs.writeFile`.

To add a data file, pick the owner:

| Data file | Use |
|---|---|
| Main, JSON | `JsonFileStore` |
| Renderer, changed by the app and by other windows or programs | `WatchedDataFile` |
| Renderer, JSON with no merge | `readJsonData` and `fs.saveDataFile` |
| Renderer, plain text or cache | `fs.saveDataFile`, `fs.saveCacheMiscFile`, `editorCache` |
| Anything else | `durable-file.ts` |

In main, `JsonFileStore` (`src/main/json-file-store.ts`) also serializes writes. Its `notice` option names the message
for a kept file (`null` for a cache). `load` returns `ok`, `missing`, `invalid` (already moved away) or `locked`;
a save keeps a file that was not read aside first, or fails. A list that must not turn into an empty one (board trust,
site-extension trust, installed catalog items) wraps the store in `LockedList`, which refuses changes until the file is read.
`data-file-notices.ts` collects the messages and shows them in the first ready normal window. Board storage and the
clipboard history index use `durable-file.ts` directly; a damaged clipboard index is reset without a copy.
`data-temporaries.ts` removes temporary files of a crash at start. Disposal on exit waits for board storage writes and pending saves.

In the renderer, `api/data-files.ts` runs reads, writes and deletes of one path in call order (`fs.saveDataFile`,
`editorCache`), and `api/data-file-report.ts` keeps aside and reports. `api/watched-data-file.ts` (settings, menu
folders) owns parse, echo guard, debounce and merge: a change is a function of the value, applied again on every newer
content, and a save reads the file first. A store with a delayed write calls `registerDataFlusher`; `flushDataFiles`
runs those at window shutdown and waits for the queued writes.

User documents are not data files. They are written in place (a rename would break links and file identity), after the
draft and the `modified` session state are on disk, and `fsync`ed before the draft is deleted.

Trust, permission decisions, installed toolsets and site extensions, UI preferences, open windows and recent downloads are `JsonFileStore` files. The Git board
catalog source registry and each source's last successful refresh are also validated JSON files under
`data/board-sources/`; the catalog service keeps its partial `catalog.git` clone beside the refresh result.

**electron-store** (`src/main/e-store.ts`, one shared `config.json` in `userData`) holds only machine-local,
loss-tolerant scalars and caches that nothing validates, migrates or reasons about for security:
window geometry (owned by `window-geometry.ts`, keys `windowState` and `boardWindowState.<key>`), update-check timestamps
(`version-service.ts`), the published-boards catalog cache and its timestamp (`published-boards-service.ts`), and the
last-used folder per dialog kind (`dialog-folder-memory.ts`, `dialog.lastDir.<kind>`). The wrapper creates its
store on first access so Electron has already applied the active profile's `userData` path. Anything with a versioned
shape, a security meaning (grants, trust, decisions) or a migration goes in a `JsonFileStore` file; user-meaningful
configuration goes in `appSettings.json`, geometry and MRU lists in `uiPreferences` (roadmap D12). A new electron-store
key needs a reason from that list.

### Main-Process Security Boundaries

Every `ipcMain` event or invoke registration must authorize its sender through the shared
`src/main/ipc-sender-guard.ts` guard. Use `guardedIpcOn` / `guardedIpcHandle`, or the typed
`bindEndpoint` / `bindDomain` registrar (which calls the same guard); direct unguarded registrations
are not allowed. IPC request signatures and event payloads are split by domain under
`src/ipc/contracts/` and composed into `Api` / `EventApi` in `src/ipc/api-types.ts`. The renderer
client in `src/ipc/renderer/api.ts` creates typed requests from those contract keys, while
`src/ipc/main/controller.ts` initializes per-domain main-process registrars. The guard accepts only
a live main frame belonging to a Persephone `BrowserWindow` in the application session. Messages from
a browser guest's frames cannot pass that guard; they register through `guardedGuestIpcOn` on the guest's
`contents.ipc`, with an explicit sender policy such as `requireBrowserGuestPage`.

Packaged builds lock Electron fuses in `electron-builder.yml`: `RunAsNode`, `NODE_OPTIONS` (including
`NODE_EXTRA_CA_CERTS`), and Node inspector arguments are disabled; embedded asar integrity validation
and load-only-from-asar are enabled; and browser cookie encryption is enabled. Dev and release share
the same userData folder, so `scripts/dev.mjs` also turns on the cookie-encryption fuse in the dev
`electron.exe` before launch; otherwise dev drops the release build's encrypted cookies and every site
signs out. That edit invalidates the dev exe's Widevine VMP signature, so DRM playback is off in dev.
Board Node scripts
therefore run in an Electron utility process from the host built from `src/node-script-host/index.ts`,
rather than relaunching the application executable as Node. Browser downloads are tagged with the Windows
Mark-of-the-Web (`Zone.Identifier`) so Windows security features can identify internet-origin files.

The main window uses a strict content security policy. HTML previews load through the separate
`html-preview://` protocol origin, which keeps preview document policy separate from the main
window. Web pages cannot use page-initiated navigation to open Persephone's internal schemes.

## Object Model

The **Object Model** is the central architectural concept. It provides a single, typed API (`app.*`) that all consumers use — native views, boards, user scripts, and coding agents all access the same interfaces.

```
  Consumers:    Native UI + draw island │ User Scripts │ Coding Agents
                 │               │                │
  Access:    direct import  │  app/page globals  │  .d.ts types
                 │               │                │
  Object Model:  app.settings, app.fs, app.pages, app.window, app.ui, ...
                 │
  Implementation:  /src/renderer/api/  (one module per interface)
```

### Key interfaces

| Interface | Access | Purpose |
|-----------|--------|---------|
| `app.settings` | `ISettings` | Theme, user preferences |
| `app.editors` | `IEditorRegistry` | Available editors, resolution |
| `app.recent` | `IRecentFiles` | Recently opened files |
| `app.fs` | `IFileSystem` | File I/O, dialogs, paths |
| `app.window` | `IWindow` | Window state, Menu Bar, zoom, multi-window, global mute controls, temporary app-wide Keep Screen Awake state, and the `screen` automation host |
| `app.shell` | `IShell` | OS integration, screen snip, encryption, version |
| `app.ui` | `IUserInterface` | Dialogs, notifications, element highlights |
| `app.downloads` | `IDownloads` | Download tracking |
| `app.menuFolders` | `IMenuFolders` | Sidebar folder shortcuts |
| `app.pages` | `PagesModel` | Page/tab collection, lifecycle |
| `app.proc` | `IProc` | Spawn external processes + stream output (scripts, boards) |
| `app.capabilities` | `ICapabilities` | Unified capability client for platform and board providers |

### App service descriptors

The service-valued members of `app` are declared in the descriptor table in
[`api/app-service-registry.ts`](../../src/renderer/api/app-service-registry.ts). Each descriptor
contains the public key, a dynamic `load()` function, and an optional `initialize(value)` hook.
The table currently covers `settings`, `editors`, `recent`, `fs`, `window`, `shell`, `ui`,
`downloads`, `menuFolders`, `proc`, `boards`, `boardVars`, and `capabilities`. A type-level
exhaustiveness check keeps the table aligned with `IApp`.

`app.initServices()` walks this table in declaration order, stores each loaded value behind the
corresponding app getter, and invokes that descriptor's initializer when present. Loading and
initialization failures are recorded per service and reported after the pass; one failed service
does not prevent the remaining descriptors from being loaded. This generic path is why a service
with startup work does not require a special case in `App` (the current example is `downloads`).

`app.capabilities` is the renderer client for the unified capability system. Every call goes through
a per-owner main `CapabilityClient` and the main `CapabilityRouter`, which resolves and authorizes
the provider before dispatching to a board-service/audio backend or the typed main-to-renderer RPC
for opens. The renderer owns only the open handler and caller-window board intent dispatch. Callers
can request a page/editor without importing an editor module or duplicating page construction. The
supported ids are `text.open`,
`content.view` (with `svg`, `html`, `markdown`, `mermaid`, `grid`, or `log` representations),
`image.edit`, and `diagram.edit`. Page-producing calls return a `pageId`; diagram editing may
also return a conversion-failed result. The draw editor owns the image/diagram handlers, while
the other handlers create the declared built-in editor page. Enabled board declarations may own
editing handlers too; enabled bundled declarations are loaded from shipped manifests and use
manifest grants.

See [Capabilities](capabilities.md) for provider eligibility, client routes and legacy wrappers.

Type definitions live in `/src/renderer/api/types/*.d.ts` and serve triple duty:
1. TypeScript compilation contracts
2. Monaco IntelliSense for user scripts (auto-copied to `assets/editor-types/`)
3. Documentation via JSDoc comments

The `ai-vision` npm package describes this live object model for path-based
callers without creating a second hierarchy. Renderer wrappers and editor facades expose descriptors
next to the objects they describe; the shared resolver walks those descriptors, including dynamic
page/editor children, restricted nodes, assignments, and bounded result shaping. The MCP `call`
tool routes the process-owned `windows`, `main` and `guides` roots in main, then forwards renderer
paths to a selected window. `AppWrapper.call()` and the Board `persephone.call()` bridge are
renderer-rooted surfaces: they resolve the page/app tree only and do not execute the MCP
main-process routing, so `main.*` and `windows` are not available through either programmatic
surface. The Board bridge alone also answers `guides` from main (see the Boards section below).

An AiVision descriptor may own a `provide(name)` seam for members that are computed from renderer
state rather than stored on the described object. The renderer uses that seam for curated
`elements` declarations and `highlight(name, message?)`: declarations are indexed for discovery,
visibility is measured live from the DOM, and highlighting calls the existing overlay after
resolving the declared selector.

## Bootstrap Sequence

Each renderer window bootstraps via `src/renderer.ts`:

The entry imports `renderer/i18n/startup.ts` synchronously before bootstrap, so the active locale,
language-pack catalogs, and UIKit text overrides are ready before views are created. Bootstrap then
awaits `loadMonacoNls()` from `renderer/i18n/monaco-nls.ts` before dynamically importing the app,
settings, or renderer index modules that can load Monaco. The NLS loader uses explicit imports for
the languages Monaco ships; unsupported locales leave Monaco's own widgets in English. App-owned
tab titles are formatted by editor-specific functions registered in `editors/tab-title-registry.ts`
and exposed through `EditorModel.displayTitle`; stored and API titles remain English.

The main entry (`src/main.ts`) parses the optional application profile, sets its data paths,
acquires the single-instance lock, then calls `setupMainProcess()` from `src/main/main-setup.ts`.
Main setup establishes permission and protocol policy, initializes main-owned trust state, registers
services and IPC handlers, and starts window creation when Electron is ready.
App-level service starts are ordered by `src/main/main-services.ts` and run at the setup boundaries
around certificate selection and IPC registration, then after CDM readiness. A failed start of a row
marked `required` shows the error and ends the app; any other failure is logged.
`src/main/app-lifecycle.ts` owns the start, quit and disposal state: a second launch or pipe message is
held until the app has started and while a quit is in progress, and everything is disposed once, on
`will-quit`. The disposers (the list comes from `main-services.ts`) are all started, each isolated from
the others' failures, then pending saves are awaited, within one time limit. `OpenWindows` creates no
window and writes no window list before it has read the saved one.

After NLS is ready, the entry synchronously loads the custom theme catalog and installs the selected
theme before importing the app, IPC API, and settings in parallel. It then starts one renderer-index
import and passes that promise to `app.startup()`. The renderer index also registers shell-owned
link context-menu contributions before the ordered startup phases begin. The `bootstrap` row awaits renderer-index
readiness together with `app.init()` and `app.initSetup()`; no services begin until all three finish.

`src/renderer/api/app-startup.ts` owns the remaining ordered phases. `services` loads typed app
services, UI preferences, module-service status, filesystem and settings readiness, BoardEnvStore's
settings watcher, theme and custom-theme storage, then starts published boards, the board install
registry, and registered tools as independent background work. `before-pages` waits for settings,
loads board and editor registries, installs the renderer RPC request queue, and restores persisted
pages. `events` registers trust, navigation, alert, and content handlers in order, initializes the
four event services in parallel, marks renderer RPC ready, starts settings effects, and subscribes
to Mneme exit notifications. The settings-effects helper applies immediate effects after settings
load and keeps its own 1.5-second delay for MCP, Mneme, and clipboard effects. The separate
`deferred` row schedules Mneme status and connection startup followed by autoload scripts after
1.5 seconds; these failures are reported without blocking startup.

The final `before-mount` phase opens and locks a requested board page when launched in board mode,
then dispatches startup inputs sequentially and checks for an empty page. Bootstrap schedules
`api.windowReady()` on a zero-delay timer and returns the renderer index's `mount` callback.
`startRenderer()` invokes `mount(container)` as soon as bootstrap resolves, so the native shell is
mounted before the scheduled `windowReady` call fires.

`app.initServices()` also hydrates the renderer's synchronous UI-preference cache before
`app.initPages()` creates or restores pages. The cache reads a snapshot from the main-process
JSON owner over typed IPC; writes update the cache immediately and persist best-effort.

## Renderer Architecture

The renderer has a framework-free application shell. `src/renderer.ts` performs the asynchronous
bootstrap and calls the `mount(container)` export from `src/renderer/index.ts`. The shell,
coupled components, editor bodies, and Storybook are `VanillaView` classes. Global styles are
installed by the native `theme/global-styles.ts` module.

```
/src/renderer/
├── api/              # Object Model — application interfaces
├── ui/               # Application shell (VanillaView layout, tabs, sidebar, dialogs)
├── editors/          # ALL editor implementations (lazy-loaded)
├── content/          # Content delivery — providers, transformers, pipes
├── scripting/        # Script execution engine and API wrappers
├── automation/       # Path-based browser-like automation, CDP, input, snapshots
├── uikit/            # Standalone component library (canonical home for primitives)
├── components/       # Persephone-coupled views/models (icons, page-manager, file-search, tree-provider, file lists, git-tree)
├── core/             # State primitives and utilities
├── theme/            # Colors, icons, theme definitions
└── types/            # Global type declarations
```

### Layer Responsibilities

| Layer | Responsibility | Key files |
|-------|---------------|-----------|
| **api/** | Object Model interfaces + implementations, including dialog/popover models and state | `app.ts`, `settings.ts`, `fs.ts`, `dialogs/`, `pages/`, `internal/`, `types/` |
| **ui/** | Application shell, tabs, sidebar, and native dialog/popover views; compatibility faces where required | `MainPageView.ts`, `PagesView.ts`, `PageTabsView.ts` + `PageTabView.ts`, `MenuBarView.ts`, `DialogsView.ts`, `ModelViewSlotHost.ts` |
| **editors/** | File type handling, content editing | `registry.ts`, `text/`, `grid/`, `browser/`, etc. |
| **content/** | Content I/O pipeline — providers, transformers, pipes | `ContentPipe.ts`, `parsers.ts`, `resolvers.ts`, `providers/`, `transformers/` |
| **scripting/** | Script sandbox, API wrappers, facades | `ScriptRunner.ts`, `ScriptContext.ts`, `api-wrapper/` |
| **automation/** | Target-neutral browser-like operations, one host selector-execution entry, page-side selector grammar, locator reads, predicate waits, CDP sessions, input sessions, and host-scoped refs | `selector-execution.ts`, `page-scripts.ts`, `locator-reads.ts`, `wait-for-function.ts`, `json-value.ts`, `context-loss.ts`, operation modules, target models |
| **uikit/** | Standalone reusable framework-free component library built from `VanillaView` classes and native DOM builders | `Button/`, `Menu/`, `Tree/`, `ListBox/`, `Select/`, `DataGrid/` (the av-grid boundary), … — import from defining files; see `uikit/CLAUDE.md` |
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
5. **Components (`componentsZone`, `componentsScriptingZone`):** non-story `components/` does not import `scripting/`; its only permitted editor module is the generic `editors/base/editor-catalog.ts`.
6. **UIKit (`uikitZone`, Rule 6):** non-story `uikit/` imports only `core/`, `theme/` and itself among renderer layers, plus the one dependency-free file `shared/disposable-store.ts` (exception stated in `uikitZone`); it does not import other `shared/` modules, IPC, main, renderer composition roots, host or preload modules. Stories retain the UI boundary.
7. **Theme (`themeZones`):** `theme/` does not import UIKit or application layers. It may import only the pure `shared/platform.ts` helper for platform-owned theme values; that helper has no renderer dependency. Its only permitted IPC module is `ipc/renderer/api`, used for native theme synchronization.
8. **API (`apiBoardZone`, `capabilitiesBoardZone`):** its board-editor imports are limited by the documented US-1824 exceptions, and capabilities cannot import board-editor implementation.
9. **Editor base (the `editors/base` zones):** editor base does not import board implementation or domain modules, except the pure `shared/board/board-editor-id.ts` helper.
10. **Audio (`audioZone`):** `audio/` does not import other renderer layers; IPC and shared contracts remain available.
11. **Automation (`automationZone`):** `automation/` imports only `api/`, `core/`, IPC and shared contracts among the listed layers.
12. **Guides (`guidesZone`):** `guides/` does not import audio, automation, components, content, editors, i18n, scripting, theme, renderer types or UIKit.
13. **Internationalization (`i18nZone`):** `i18n/` does not import API, audio, automation, components, content, editors, guides, scripting, theme or renderer types; UIKit remains allowed.
14. **Main Git plumbing (`mainGitZone`):** `src/main/git/` imports neither `main/board-catalog/` nor `shared/board/`; board code depends on it, never the reverse.

Layer roles, for orientation (the zones above are the enforced part): `core/` is the foundation; `uikit/` is the
standalone component library (the contract that lets it become a separate package); `components/` holds
Persephone-coupled views (`icons/`, `page-manager/`, `file-search/`, `tree-provider/`, `file-list/`, `file-grid/`,
`git-tree/`, `pipe-status/`), and new pure primitives go in `uikit/` instead; `api/` is the Object Model and service
layer; `content/` is the link and I/O pipeline; `editors/` implement page types; `scripting/` wraps `api/`, `editors/`
and `content/` for scripts; `ui/` owns shell views and wiring and imports the lower layers. `scripting/` and `editors/`
may import every layer below them.

The remaining targets are not enforced as complete boundaries (counts as of EPIC-177, 2026-11-14):

1. **API -> editors:** 72 imports; API page lifecycle, editor models and factories still depend on editors. Roadmap Phase 7 (remaining) records this edge.
2. **API -> scripting:** 8 imports; script startup, runners and AI-call integration still cross the boundary. Roadmap Phase 7 (remaining) records this edge.
3. **API -> content:** 20 imports; bootstrap, board providers and page lifecycle use the content pipeline. Roadmap Phase 7 (remaining) records this edge.
4. **API -> components:** 1 import, the creatable-item folder icon. Roadmap Phase 7 (remaining) records the edge; Phase 2 item 2.4 owns icon boundary cleanup.
5. **Content -> editors:** 7 imports remain through the documented catalog, registry and browser files. Roadmap Phase 7 (remaining) records these seams.
6. **Components -> editors:** 1 import remains through the documented generic catalog file. Roadmap Phase 7 (remaining) records this seam.

## Key Subsystems

### 1. State Management

See [state-management.md](./state-management.md).

- Custom reactive primitives in `core/state/` (TOneState, TModel, TComponentModel)
- Object Model interfaces in `api/` use these primitives internally
- `EditorModel<TState>` base class for all editors

### 2. Editor System

See [editors.md](./editors.md).

- All editors in `/editors/` — every editor is an `EditorModel` subclass (32 editor IDs as of current catalog)
- Text-bearing editors expose a `TextFileModel` through `contentHost` and register `CONTENT_HOST_TRAIT` for owner-orchestrated switching
- Dynamic loading via `import()` for code splitting
- Scripting facades expose the current editor API through `page.editor`; `page.editorSwitches` mirrors
  the page toolbar's editor choices and performs verified editor switches

### 3. Scripting System

See [scripting.md](./scripting.md).

- JavaScript/TypeScript execution with `page`, `app`, and `io` globals
- TypeScript transpilation via sucrase (lazy-loaded, type stripping only)
- Full Node.js access for scripts; renderer UI frameworks are not part of the script context
- API wrappers (AppWrapper, PageWrapper) provide safe, typed access
- Editor facades (28 operation facades plus GenericEditorFacade) for typed current-editor operations;
  narrow the union by `page.editor.id`
- Auto-cleanup of event subscriptions on script completion
- Monaco IntelliSense via `.d.ts` files

### 4. MCP Integration (Model Context Protocol)

- External AI agents (Claude Desktop, Claude Code) control persephone via a Streamable HTTP MCP server
- Protocol: MCP over HTTP at `http://127.0.0.1:{port}/mcp` (default port 7865)
- Main process: `mcp-http-server.ts` accepts connections using `@modelcontextprotocol/sdk`; `McpSessionHost` owns shared transport session lifecycle, while public and private listeners retain their separate admission and authorization policies. The client instructions, 18 focused guide resources, and the single advertised tool live under `main/mcp/` as data plus one generic registrar.
- Main-to-renderer requests use the typed RPC in `src/ipc/renderer-rpc.ts`, implemented by `src/main/renderer-rpc.ts` and `src/renderer/api/renderer-rpc.ts`. Its method map covers MCP `call`, board-host operations and capability `open`; the RPC owns readiness (the wait for a starting window counts into the request timeout; a request fails when its document is replaced), pending-request correlation, cancellation, timeout selection, and wire-error handling. Capability `open` uses the router's deadline and therefore selects the no-timeout mode.
- The renderer's MCP `call` handler adapts requests to the MCP result shape and records MCP traffic in the request log. Board-host RPC methods use their own handlers and do not appear as MCP requests; they work independently of the optional MCP HTTP server.
- The manifest advertises exactly one tool, `call`. Agent Tools are reached through the root-only
  `tools` node like every other capability: `tools.search` discovers tools, `tools.execute` runs
  them, and `tools.unregisterToolset` revokes a registered root without deleting its folder. There
  is no manifest-trimming flag, because there is nothing left to trim.
- The `call` MCP tool is routed in main: `main` and `windows[i]` are resolved against main-process descriptors, while the remainder is forwarded to the selected renderer and resolved against its AiVision root. Main-process script evaluation is a separately settings-gated branch (`Settings → MCP Server → Allow main-process scripts`); `AppWrapper.call()` does not provide that branch.
- The main-process `runtime.processes` property provides a point-in-time snapshot of Electron process memory, CPU, uptime, and hosted window/webview/frame URLs, sorted by private memory where available and working set otherwise. URL query strings and fragments are omitted, and processes hosting Incognito or Tor pages report `[private page]` instead of a URL (`isPrivatePageSession`, `src/main/browser/private-session.ts`); private memory is available on Windows.
- MCP `call` result shaping is general-purpose: when any resolved member returns `{ type: "image", data, mimeType }` or `{ image: { data, mimeType }, ...metadata }`, the main-process adapter emits metadata as text plus a native MCP image content block. The capability is not specific to browser screenshots.
- Renderer `call` results can carry a leading attention block for open renderer dialogs, popup menus, and unanswered inline Log View dialogs. Each inline dialog is reported once per renderer while unresolved. If the action itself opens a blocking renderer dialog, or runs longer than the bridge allows, the call returns a pending result with a `runId` (read with `script.result`) while the action continues; a subsequent `call` can inspect `dialogs[i]` and use its adapter's `click(button)` or `cancel()` path. Popup menus are exposed as `menus[0]` with read-only item snapshots and `click(label)` / `close()` actions.
- The renderer AiVision root also exposes curated `ui.elements` declarations with live visibility and resolved selectors, plus `ui.highlight(name, message?)`, which delegates to the app highlight overlay and resolves once the overlay is drawn. The element list is intentionally curated rather than an exhaustive DOM inventory.
- Native file, folder, and message-box dialogs are tracked per application window in main. An ordinary renderer result may carry non-actionable native attention while an asynchronous native dialog remains open; `windows[i].nativeDialog.dismiss()` can cancel dialogs owned by that window without selecting or confirming a path. Synchronous native dialogs cannot be reported while they block main's event loop. A bridge timeout is converted to `pending` only when the tracker still reports an active native dialog. An in-flight MCP renderer request suppresses the synchronous beforeunload confirmation so an agent-triggered navigation can finish without blocking main.
- Page and editor reads use the `call` object model: `pages[i].content` returns text, while `pages[i].editor.*` exposes structured editor and image operations. Non-text pages report the relevant editor facade or resource path.
- Multi-window support: `call` accepts optional `windowIndex` and can address `windows[i]`; `windows[i].open()` reopens a closed window with its persisted pages.
- Browser profile support: browser pages report `profileName` / `isIncognito` / `isTor` / active-tab `url`; `settings.browserProfiles` and `settings.defaultBrowserProfile` provide profile discovery, and `pages[i].editor.*` provides deterministic automation.
- App-window automation: `window.screen.*` drives Persephone's own UI, including the tab strip, sidebar, dialogs, and active editor; `window.screen.recording` captures the full app window or crops the active page/editor and returns a temporary video file. `windows[i].window.screen` selects another window.
- Log View integration: `pages.logView.push()` is the non-blocking MCP output path over the managed `mcp-ui-log` page; it returns dialog IDs for later `dialogResult()` reads, while script `ui` output shares the same page.
- MCP resources: all 18 focused guides from `assets/guides/` are exposed at `persephone://guides/*`, along with `persephone://guides/full`. Resources are documents; operational discovery comes from `call` hints and `$help`.
- The shipped guide corpus lives under `assets/guides/` and is indexed by the shared code in `src/shared/guides/`, used by both the main-process `guides` node and the About guide browser. Pages carry `title`, `audience`, and `summary` metadata, with optional `screen` and single- or list-valued `editorId` mappings. `guides.<path>.layout` extracts a page's `## Layout` section for screen-oriented guidance; pages without that section return the explicit no-schema result.
- MCP validation: `api/mcp/ui-push-validation.ts` validates Log View dialog entries and output content for the shared `pages.logView.push` path.
- Opt-in via `mcp.enabled` setting — server starts/stops dynamically based on setting changes
- Port is configurable via `mcp.port` setting (default `7865`)
- Script execution uses `ScriptRunner.runWithCapture()` for headless operation with console capture
- Status broadcasting: main process pushes `eMcpStatusChanged` events to all windows on server start/stop and session connect/disconnect — renderer `Window` class holds reactive `mcpRunning`/`mcpClientCount` state, UI shows a title-bar indicator
- Session lifecycle: each client gets one Streamable HTTP session (`McpServer` + transport) held by `McpSessionHost`. A session is evicted on explicit `DELETE`, on the public listener's idle-timeout reaper (closes sessions with no open event stream and no traffic for 30 min; swept every 60 s; each request bumps per-session activity), or on a listener's capacity policy. All eviction paths funnel through `transport.close()` and the transport's `onclose` cleanup. A request for an unknown session id (or one another token owns) gets 404, so the client starts a new session; a request that needs an id and has none gets 400. The public capacity eviction skips sessions with an open stream and lets the cap be exceeded when all have one; the private per-token limit prefers a session without a stream but still evicts the oldest. Sessions deliberately outlive a dropped SSE stream so reconnecting clients keep working; without the public reaper, clients that quit without sending `DELETE` would leak sessions indefinitely.
- In-app board agents use a separate lazy HTTP listener bound to `127.0.0.1` on an OS-assigned port. Main issues per-session 32-byte bearer tokens only to running, trusted services whose granted snapshot includes `appScripting`; service identity comes from the supervisor's captured process record. The private endpoint uses the same `createMcpServer()` surface, but its tokens and transports are isolated from the external listener and survive transport idle eviction until explicit or lifecycle revocation. Limits are 64 issued tokens, 64 active private transports, and four transports per token.
- MCP status retains external `running` and `clientCount` semantics and reports `inAppAgentCount` separately. The header indicator appears for either endpoint; `mcp.enabled` and Settings control only the external listener.

### 5. Content Delivery Pipeline

Unified content I/O layer in `/src/renderer/content/` that decouples editors from data sources.

**Architecture:**
- **IProvider** — data backend (FileProvider, HttpProvider). Reads/writes raw bytes.
- **ITransformer** — data effect applied in chain (ArchiveTransformer, DecryptTransformer). Bidirectional read/write.
- **IContentPipe** — composes a provider with transformers. Handles encoding detection (`readText()`/`writeText()`).
- **IPipeDescriptor** — serializable pipe state for persistence across app restarts.

**3-layer open flow** (all layers pass a single `ILinkData` object):
1. **Parsers** (`parsers.ts`): parse raw href, enrich ILinkData (`openRawLink` → `openLink`)
2. **Resolvers** (`resolvers.ts`): build pipe + resolve target editor (`openLink` → `openContent`)
3. **Open Handler** (`open-handler.ts`): consume pipe, create page

**Unsaved work:** a text host has one pipe, to its source. Drafts of unsaved text go to `EditorDraftStore` (`api/editor-draft-store.ts`); save, reload and source changes go through `SourceSync`. See [content-pipeline.md](./content-pipeline.md#text-document-pipe-drafts-save-and-encryption).

**Script access:** The `io` global namespace exposes providers, transformers, `createPipe()`, `createLinkData()`, and `linkToLinkData()` to scripts.

Trusted boards extend the same pipeline through manifest `contentProviders` declarations. Provider
types are author-namespaced (they must contain `/`), and schemes and provider types have one
owner: platform/reserved names are protected and the first trusted board registration wins.
Unknown persisted provider types restore as a restorable missing provider; a trusted board whose
service is still starting uses the pending state and lazy module-service acquisition.

A provider declaration may also set `tree: true`. Its module service registers `list` and `stat`
handlers through `persephone.treeProviders.register`; optional `mkdir`, `rename`, and `delete`
handlers define the supported mutations. The renderer's `ProxyTreeProvider` sends requests through the
shared provider client, which parses every result once (`parseProviderResult` in `src/ipc/provider-wire.ts`),
and requires each file link to use a scheme owned by that board. `persephone.openTree()`
opens an Explorer page for one of the caller's declared tree types. The `{ type, config,
rootPath }` descriptor is persisted and `config` remains opaque to core; boards should store
connection references there rather than credentials. These operations use the existing
module-service provider channel and its shared deadline policy.

Trusted boards can also claim URL schemes with `linkHandlers`, binding each claim to one of their
own capabilities with an `open` method. These claims use the registered-scheme pipeline: content
providers keep precedence, accepted link handlers pin the action to the claiming board, and the
capability router delivers the original URL as an intent payload. Main selects the target window
for these link actions, reusing and focusing an existing page for that board in any window when
available; otherwise the caller's window opens it. Delivery still uses the existing capability
open RPC and provider authorization.

Tree providers may also implement `watch(config, path, onChange)`. The host asks the service to
watch the root and folders effectively expanded in each Explorer; the board decides how to detect
changes and returns a synchronous disposer. A notification causes the host to re-list that folder.
Desired watches are restored when the provider registers again after a service restart. Trees
without `watch` remain browsable and refresh manually.

Tree listings may mark a folder `readOnly: true`; when that marker is returned for the tree root,
the renderer disables writes for that connection's Explorer tree even if the provider type also
supports writes. The service still enforces its own access rules. Cross-tree copy and move share
the `TreeTransfer` engine; it streams content through provider pipes, uses transactional chunked
writes when the destination supports them, and removes move sources only after complete copies.

Custom-editor boards may use `editorKind: "stream-host"` to keep the platform-owned pipe in memory
and receive `persephone.host.streamUrl()`. The resulting
`board://<host>/__pipe/<pageId>` URL is served by main through the owning renderer, which applies
Range requests to the page's pipe without materializing a cache file.

### 6. Trait System

See [trait-system.md](./trait-system.md).

- Universal mechanism for drag-and-drop type negotiation — replaces React-DnD and ad-hoc string checks
- Core primitives in `core/traits/`: `TraitKey<T>`, `TraitSet`, `Traited<V>`, `traited()`, `isTraited()`
- `TraitRegistry` maps serializable `TraitTypeId` strings to `TraitSet` objects (bridges DnD serialization boundary)
- All drag-and-drop is native HTML5; `setTraitDragData`/`getTraitDragData`/`hasTraitDragData`/`resolveTraits` utilities in `core/traits/dnd.ts`
- Only `ILink` has a registered TraitSet; other `TraitTypeId` values are type discriminators for within-component reorder

### 7. Theming System

- CSS Custom Properties — `color.ts` returns `var()` references, and theme definitions set actual values on `:root`
- Theme-independent design tokens are emitted as `--space-*`, `--gap-*`, `--radius-*`, `--size-*`, and `--font-*` variables on `:root`; numeric exports remain available for JavaScript calculations
- Built-in theme definitions live in `src/renderer/theme/themes/` (8 themes: 6 dark and 2 light); named custom themes are derived from stored base colors and overrides in `src/renderer/theme/custom-theme.ts`
- `themeState` in `src/renderer/theme/theme-state.ts` is the shared `{ id, isDark }` snapshot; Monaco, canvas, webview, and other native consumers use `get()` and `subscribe()`
- `resolveColor()` in `src/renderer/theme/themes/index.ts` is the single JavaScript path for resolving a theme color to a concrete value; CSS continues to use `var(--color-...)`
- Startup: synchronous theme and custom-theme reads plus an inline `<script>` in `index.html` provide flash-free startup. A saved built-in or custom theme is applied immediately; missing or invalid selections fall back to Persephone, the default for new settings files. Custom theme files store base colors and overrides, so newly introduced color variables are derived when loaded.
- `app.themes` exposes theme discovery, derivation, contrast reporting, forking, preview, persistence, and application to scripts and MCP. Boards can use the corresponding `persephone.themes.*` bridge only when their manifest grants `themes: true`.

### 8. Mneme Knowledge-Base Service

**Mneme** is a standalone, single-binary **Rust** service (`mneme/`, alongside `launcher/` and `snip-tool/`) that indexes a tree of markdown documents for full-text and semantic search and exposes a **single MCP interface**. The files on disk are the source of truth; the SQLite index is a derived, rebuildable artifact.

- **Separate process, not in the Electron bundle.** Built in CI via `cargo build --release` and shipped beside `persephone.exe`; not wired into `npm start` / `npm run dist`. Persephone manages it as a Tor-style sidecar — an optional feature (off by default) that the renderer auto-launches and stops based on a settings toggle. Both it and the Tor daemon share one lifecycle implementation, `src/main/sidecar-process.ts` (spawn → stdout-readiness sentinel → stop, with start dedupe and a stale-child guard); their services keep only domain concerns.
- **One transport — Streamable HTTP on loopback** (`127.0.0.1/mcp`, no auth locally). The same server serves Persephone *and* external agents (e.g. Claude Code) concurrently. Persephone consumes it through a single shared MCP client (`mnemeConnection`, wrapping one auto-reconnecting `McpConnectionManager`) that refcounts resource subscriptions and multiplexes change notifications out to per-document watchers.
- **Tool surface** (bare, file-like names): `read`/`write`/`upload`/`edit`/`delete`/`mkdir`/`rename`/`glob`/`grep` (addresses are `{root}/{path}`; the whole root is visible like a filesystem — `include`/`ignore` only scope indexing/search), `search` (`text` FTS5 / `vector` sqlite-vec KNN / `hybrid` RRF default, model on DirectML→CPU via `ort`), views `tree`/`timeline`/`tags`, and management `add_root`/`remove_root`/`list_roots`/`reindex`/`status`/`model_update`/`root_config`/… Resources: documents/attachments at `mneme://{root}/{path}`, the agent guide at `mneme://guide`, and a status snapshot at `mneme://status`; resource subscriptions (`subscribe` + `listChanged`) drive Persephone's live refresh.
- **Index is versioned & rebuildable** — `.mneme/<model>-<precision>/index-v<schemaVer>.db` per root; a model/precision or schema-version change selects a fresh DB (full rebuild from files), no migration code.
- **Persephone-side integration (renderer).** Content flows through the standard delivery pipeline: `MnemeProvider` reads/writes/edits a document over the shared connection (with live-refresh), and `MnemeTreeProvider` browses a root like a filesystem. They back two link schemes — `mneme://{root}/{path}` for documents/attachments and `mneme-folder://` for a root. The UI surface is a config & monitoring editor (roots, include/ignore, reindex progress, model update, log), a root **search** editor with an Explorer-like sidebar tree (create/rename/delete, drag-drop import), and a provider indicator in the editor chrome. Relative `mneme://` image links open in the Image viewer.
- **Crate detail lives in the crate.** This section is only an architectural pointer; the crate's own [`mneme/README.md`](../../mneme/README.md) (module layout, MCP surface, build/test, invariants) is the primary reference. Mneme is kept self-contained / extraction-ready, so it follows its own Rust conventions, not the renderer coding standards.

### 9. Clipboard History

Clipboard history is an opt-in, off-by-default main-process service. When enabled, it starts the
Rust `clipboard-watch` sidecar, validates its JSON-lines change protocol, captures text, HTML, PNG,
and Windows file-list payloads, and stores an index plus payload files below the application data
directory. File-list payloads are written as one absolute path per line in `<id>.files.txt`; the
copy/cut `dropEffect` is stored on the history item, while `.json` file-list payloads from older
builds remain readable. The capture hash includes the primary flavour so text and file-list
payloads with the same bytes do not collide. Captures are serialized through one mutation queue,
duplicate primary payloads are promoted rather than repeated, and the configured item cap evicts
the oldest payload files.

The renderer reaches the service through typed IPC. The always-listed and pinnable Clipboard item
in Tools & Editors opens a fixed-ID singleton page that attaches only the `ClipboardPanelEditor`, so it
composes only the Clipboard panel. The panel supports copy/open/remove/clear actions and
listener-health monitoring; its disabled state offers Settings while stored rows remain usable.
Each row resolves a leading icon from its clipboard flavour, keeps the preview text primary, and
uses an outlined local-calendar time badge that shares the trailing slot with the hover/focus Copy
action. The selected row is persistent page-navigation state; Arrow Up/Down select and open from
that row through the normal host route, while the panel serializes those opens in FIFO order and
restores list focus after navigation. A successful copy follows the recaptured item to its new top
row. The Settings page owns `clipboard.enabled` and `clipboard.max-items`. The AiVision root exposes
`.clipboard` only when history is enabled, reads file-list payloads as `string[]`, and never reads
the live OS clipboard.
The service asynchronously reads MIME payloads using Electron's main-process `ClipboardItem` API
and restores available text, HTML and PNG flavours in one write; file lists use the Windows helper.
Renderer text and PNG writes cross typed IPC to the main-process clipboard for focus independence
and compatibility with other history tools. Chromium
renderer writes that do reach the OS clipboard carry `CanIncludeInClipboardHistory = 0` and are
owned there by Electron's main process; the watcher is given that process id as its sole trusted
owner and ignores only that marker for that owner. `ExcludeClipboardContentFromMonitorProcessing`
remains an unconditional exclusion. This captures copies from Monaco and internal browser tabs
without making capture depend on the source editor or page.

### 10. Board Subsystem

A **Board** is a small local web application (plain HTML + JS) owned by the user, hosted in an in-DOM cross-origin `<iframe>`. A board is any folder carrying a `board-manifest.json` identity file — it can live anywhere on disk. The Create-board dialog defaults the target to the current Explorer root (when one is open); a board can be created at any path.

**Security model:**
- The `board://` handler adds `charset=utf-8` to every text MIME response (HTML, JavaScript, CSS, JSON, Markdown, CSV, XML, YAML, SVG, and plain text). This is explicit because the injected head fragment can precede an author's `<meta charset>` by more than the encoding-sniffing window. Board files and pipe responses use the shared extension-to-MIME table in `/src/shared/mime-types.ts`.
- The board loads in a plain `<iframe src="board://<host>/index.html">` rendered in the host renderer's DOM — no `sandbox` attribute (a bare `sandbox` forces an opaque origin with no stable per-board storage). Each board gets a **distinct cross-origin** `board://<host>` origin, where `host` is a stable hash of the normalized board root minted by `registerBoard` in the main process. Isolation from the Node-privileged host comes from the Same-Origin Policy (a cross-origin child cannot reach `window.parent`), `nodeIntegrationInSubFrames: false`, and the served CSP — adequate for trusted, user-authorized local code. Because the iframe lives in the DOM, all host overlays (page-tab context menu, dropdowns, dialogs, command palette, tooltips) compose over it naturally. This mirrors VS Code's editor-webview model.
- The `board://` protocol is registered **once** on the shared host session and routes by **host → board root** (a `Map` registry, populated on board open, dropped on close). It serves the board's local files; the CSP (`connect-src 'self'`) blocks direct remote network access from the frame. Boards with a granted `network` permission can use the `persephone.fetch()` bridge, which routes requests through the app's Node HTTP client. For `network: "internet"`, each redirect hop is DNS-resolved and rejected if any answer is a private address; direct connections pin DNS lookup to those checked addresses, while requests using a configured Browser/Tor route keep that route. `network: "full"` permits private destinations. Requests to the app's MCP endpoint also require `appScripting`. Distinct `board://<host>` origins give per-board `localStorage`/IndexedDB/cookie isolation without separate session partitions. Per-board origin isolation replaces process-level isolation; the bridge remains bounded by the user-granted manifest permissions described below.
- Trust is **per external board**: only boards the user has explicitly trusted render, while app-owned bundled boards under `assets/boards/` render without a trust entry. Main owns the persisted decision and grant snapshots in `trustedBoards.json` under `<userData>/data/` (migrating the older `trustedBoards.txt` path list); main broadcasts one full board snapshot over typed IPC, and the renderer `BoardRegistry` in `src/renderer/api/boards/` is its reactive mirror and synchronous lookup for trusted and enabled bundled boards. The snapshot carries identity, grants, service uses, and file-access grants. Trust is never read from a manifest or any in-board file — a received board cannot self-trust. Foreign boards prompt a "Trust board" dialog on first open; boards created through Persephone's own API (`app.boards.createBoard`/`createDemoBoard`, user or agent) are auto-trusted at creation. `BoardRoot` in `src/shared/board/board-root.ts` owns absolute-root validation and canonical comparison keys, and `BoardGrant` in `src/shared/board/board-grant.ts` owns permission projection and grant comparisons. Board-specific manifest parsing, root policy and permission checks use these shared models and the board registries rather than local copies. Boards never nest; trust, grants and the service supervisor use each board's exact `BoardRoot.key`, and `src/main/board-manifest-reader.ts` is main's only normalized, mtime-checked board manifest reader. The board snapshot is the renderer's known-board inventory; disabled bundled boards are omitted from permitted lookups.

Trust and capability grants are separate. Main persists each trusted root with the normalized permission set granted at trust time in `trustedBoards.json`; legacy path-list data is migrated by reading the current manifest. For object-form `permissions`, the main-process bridge and device-permission policy enforce the grant set. A manifest permission change requires re-trust before the new set is used; reductions can reconcile without a prompt. The trust dialog and Board Info list enabled capabilities and identify broad grants as **Full access**. Manifests without declared permissions still use the legacy unrestricted behavior for now and produce a persistent migration warning; the old string-array form is also supported during this transition. Bundled boards use their shipped manifest permissions as their grant set. Remembered files and folders are stored on the trust record and end with trust; when the user accepts a permission change of a trusted board, the record keeps the stored paths that the dialog showed.

**Module services and trust synchronization:** A board manifest may declare `service` as a Node ESM
entry resolved from the board root. The related manifest axes are `permissions` and
`minBridgeVersion`; object-form permissions are enforced capability grants, while the trust
decision controls whether the board runs at all. The legacy string-array and missing-permissions
forms retain their transition behavior; legacy services start only when the old array names
`service`.
The platform hosts a declared service in an Electron `utilityProcess`, started lazily on the first
request or explicit start — never at application launch. A board can query
`persephone.service.status()` without starting the process and explicitly stop it with
`persephone.service.stop()`; main owns process start, the bounded restart budget, the ready/probe
handshake deadline, and teardown on untrust and application quit. Its sanitized environment includes
the resolved main-process UI locale as `PERSEPHONE_LOCALE`, set at spawn and updated in each running
host in place through the `locale-changed` parent control message when that effective locale changes.
The host consumes this control message by updating `process.env.PERSEPHONE_LOCALE`; it is not sent
to service callbacks and does not restart the service. The shared
`src/main/board-process-environment.ts` funnel also adds `PERSEPHONE_BOARD_DATA` to board service
and board-launched process environments. The default Windows profile uses
`%LOCALAPPDATA%\Persephone\board-data\<id>`; Linux, named profiles, and test instances use
`<userData>/board-data/<id>`. The host does not create the folder, and named profiles do not
migrate existing data automatically. Boards without the variable use the legacy LocalAppData path
on Windows.
Module services receive an allowlisted environment: Linux passes `HOME`, XDG, locale, and POSIX
process variables, while Windows retains its Windows system and user variables.
This is a process environment contract and changes no bridge protocol or version. The supervisor
delegates service state and process lifecycle to `src/main/module-service/process.ts`, trust indexing to
`src/main/module-service/trust-directory.ts`, channel delivery to
`src/main/module-service/channel-broker.ts`, and settings, MCP endpoint, and capability
requests to their adapters under `src/main/module-service/`. The facade keeps the public supervisor API.
`board-trust-service.ts` loads
the trust file before windows are restored, serializes trust mutations, and derives the service
eligibility snapshot from trusted roots and bundled manifests. Service starts and port requests
wait for this initial load. Main writes the trust file through a same-directory temporary file and
rename. `board-trust-subscribers.ts` publishes the complete board snapshot through
`board-snapshot-broadcaster.ts`; the renderer's `BoardRegistry` applies that snapshot without
per-board grant pulls.

Board frames can also call `persephone.service.openChannel(openMessage)` to open a direct
MessagePort pair to their own service. Main owns only channel IDs, frame ownership, generation, and
the 16-per-frame / 128-per-service caps; application messages bypass main. The host renderer routes
the page endpoint to the exact `BoardFrameSession` iframe. The service registers one
`persephone.service.onChannel((channel, openMessage, info) => ...)`; same-board opens include
`info.page.boardId`, while cross-board opens add `info.interface` and descriptive `info.caller` fields.
Both directions use the shared `ServiceChannel` protocol in `src/shared/service-channel.ts`, with
ordered sequence numbers, cumulative acknowledgements, bounded in-flight delivery and a common
wire-error shape. The Node utility-process host uses the shared Electron adapter in
`src/shared/service-channel-node.ts`. Renderer-targeted ports are delivered
by `channelId` through `src/renderer/api/service-channel-ports.ts`, while board-frame ports remain
owned by their board views. The protocol rejects payloads over the 1 MiB serialized cap. Board frames
have no Node integration, so page-to-service traffic is count-bounded only. Reload, service exit,
trust loss, and quit close channels with their lifecycle codes. Service channels and provider
renderer leases are separate port paths.

Bridge version **1.56.0** brings board service channels onto the shared protocol contract: common
`payload-too-large`, `rejected`, and `channel-closed` errors, plus delivery of messages that arrive
before the consumer subscribes. `BOARD_BRIDGE_VERSION` is the source of truth for the bridge
requirement.

Cross-board `persephone.services.list()` discovery is rebuilt from the main-owned trusted service
snapshot. A consumer's persisted exact `(interface id, version)` `uses` grant is checked before
listing and connecting; providers must independently be trusted, declare the interface, and hold
the `service` permission. Main refreshes the trust snapshot at list/connect time, keeps opaque
provider keys mapped to canonical roots, and transfers channel endpoints directly between the
consumer frame and provider utility process. Channel traffic never travels through RPC results.
Provider revocation closes its channels with `untrusted`; service-permission loss closes them with
`permission-denied`; consumer page teardown closes its owned channels with `renderer-reloaded`.
Ordinary local caller identity uses a SHA-256 root hash so the provider never receives a local path.

Persephone also has a narrowly scoped host-service channel for Voice Typing. It connects only to a
trusted provider declaring `speech.transcribe@1`, after checking the provider's current trust,
service permission, and interface declaration. Since the app is not a board consumer, this path
does not require a board `uses` grant; it sends caller `{ id: "persephone", name: "Persephone" }`
and the exact interface metadata. The channel is owned and closed by the module-service supervisor
with the provider's normal lifecycle.

The renderer's app-level `VoiceTypingService` owns shortcut/settings synchronization and creates a
`VoiceTypingSession` for each dictation; the overlay binds to its state. `SpeechSessionClient`
decodes the existing provider channel, and `MicrophoneCapture` owns arm/clear IPC, microphone setup,
PCM capture and microphone-setting updates. The service claims renderer-targeted ports by their
main-issued `channelId` through `serviceChannelPorts`; board-frame ports remain with their owning
board views. The wire target is `ServiceChannelTarget { kind: "renderer" }`, while host-service
`info.page.boardId` labels remain unchanged for providers.
When the captured default input disappears or Windows promotes a different default microphone,
`MicrophoneCapture` reopens the current default stream; `PcmAudioCapture` replaces the live stream
without ending the Voice Typing or Transcript session. The same restart path refreshes Transcript's
loopback reference when the default speakers change.
Main's per-window `VoiceTypingController` keeps transcription and translation shortcuts and activity
state so it can consume matching keydowns before the focused editor or embedded browser handles
them. The default shortcuts are `Alt+V` and `Alt+Shift+V`; a configured right Ctrl tap or
Shift+right Ctrl tap is
recognized on key release only when no other key was pressed during the tap. The selected shortcut
sets the speech mode for that session. Translation is requested through the optional
`speech.transcribe@1` opening field, and the overlay identifies translation when the provider
advertises support. Voice Typing captures the exact app or browser guest `WebContents` at start. The
renderer opens microphone capture in parallel with provider channel setup and buffers audio until
the provider accepts the channel; the overlay reports startup until audio begins flowing. A
short-lived, one-shot app-main-frame audio grant authorizes capture.
Voice Typing can stop after a configured period without new provider text. This output-based
inactivity stop applies only to live providers, which emit drafts or committed segments during
recording; the existing microphone-silence stop remains a separate option.
On result, main checks the captured
target's focused frame and active editable element, then inserts into that same target. Main-frame
targets use `WebContents.insertText()`; focused child frames use their own document's
`execCommand("insertText")`, since `insertText()` can crash Chromium for cross-origin child-frame
focus. Monaco's EditContext element is considered editable. If the captured target or insertion
check is unavailable, main copies the transcript to the clipboard instead of redirecting it to a
different target.

The static service host imports the entry before sending `ready` and owns lifecycle messages for
entries using `persephone.service.onRequest()` and `onShutdown()`. Request handlers are registered
during top-level evaluation; their return values become responses, and rejections preserve a
structured error code and message. Shutdown callbacks run sequentially in registration order, and
the host attempts all callbacks before reporting a failed exit. Entries using raw
`process.parentPort` listeners retain ownership of the legacy lifecycle and request protocol during
the compatibility transition.

Host-managed services also expose `persephone.settings.get(id)` and `onChange(callback)`. Main
derives the board identity from the active service record and routes dedicated, generation-bound
IPC requests to a ready renderer. That renderer validates the board root, initializes the shared
`BoardSettingsStore` watcher, and calls the same settings bridge used by board pages; services
therefore receive manifest defaults, stored-value validation, and effective reset values without
adding a settings permission. The host fans one renderer subscription out to local callbacks and
removes it when the final disposer runs. Main pins the renderer for the subscription and reinstalls
it after renderer navigation or loss, while subscription tokens prevent stale delivery to a restarted
service. This service API is part of bridge **1.42.0**; raw-protocol service entries do not receive it.

**Browser-download claims:** Main derives accepted, normalized `browserUrlMasks` claims from
trusted and enabled bundled boards alongside the service snapshot. Trusted roots retain persisted
list order, bundled roots sort by bundle id, and the first compatible source to claim a mask wins.
The main-owned claims feed `download-service.ts` synchronously at Electron's `will-download`
boundary. On a match, Electron's native download is cancelled and the renderer routes the claimed
URL to `openRawLink` with the winning board target. Ordinary downloads are staged in a temporary
file while an asynchronous Save As dialog is open; the UI exposes the completed transfer as
`awaitingPath` until the user chooses a destination. For a private or non-persistent
Browser session (Tor, incognito, or a proxied profile), main also issues a short-lived opaque `session-src://` handle bound to that URL and
session; the provider can fetch through the originating session without exposing its partition
identity to the renderer. A board-bound handle also carries the board's granted network policy;
main checks permissions and DNS-pins each request and redirect hop before connecting. This preserves
the page's request session, but does not make later swarm connections anonymous. The Browser-download
claim flow has been exercised end to end. This is a download-only path; ordinary scheme routing
remains separate in the Browser webContents handoff and the registered-scheme pipeline.

**Single-instance boards:** A board may opt into `singleInstance: true` in its manifest. For a
matching board target, additional claimed-source opens in the same renderer window reveal the
existing board page and enqueue the new source URL there instead of creating another page. This is
per-window routing; boards that do not opt in keep the ordinary multi-page behavior.

**Board-owned browser sessions:** A board may declare named `permissions.browserSessions` entries
with allowed hosts and a script path contained by its root. The user grants this permission with
the board's other permissions; changing the declaration requires renewed trust. The board opens a
session through `persephone.browserSession.open()`, selecting a named profile, Private, or Tor.
Main owns the session window and browser partition, and closes it when its owning board page or
bridge connection ends. The site script uses the existing main-world site-extension runtime and is
injected only on declared hosts. While hidden, main blocks navigation outside those hosts and sends
an attention event; when shown, the window exposes its real address bar and allows sign-in and
provider pop-ups. Site-script methods return their structured-clone results directly to the board.
This path is separate from agent browser automation and its bounded `.app` projection.

**Bridge (`window.persephone`):**
- `persephone.call(path, options?)` is a page-scoped bridge operation over the board's MessagePort. The renderer resolves the AiVision tree using the Board's hosting page (not whichever tab is active), returns JSON-safe shaped values with hints disabled, and rechecks Board trust for every call. It exposes the renderer tree plus one main-owned root: the main-process board RPC (`board-host/rpc/main-owned-call.ts`) answers `guides` paths itself under the same `appScripting` grant, because the renderer only lists that name. `main` and `windows` are MCP-only and reject with a not-found error.
- Board `.app` registration has two lifecycles. The main frame's initial `expose()` (and a new remote after reload or a second `expose()`) sends `reason: "register"`; `remote.refresh()` sends `reason: "refresh"` when the same live remote republishes a changed shape. `BoardAiVisionChannel` increments `token` for every shape publication so the facade rebuilds its proxy, but increments `incarnation` only for a new remote. The token is the proxy-cache/shape-generation key; the incarnation is the in-flight-request validity key, so refresh replaces the cached shape without cancelling requests already using the same live handlers.
- An `<iframe>` cannot run an Electron preload/`contextBridge`, so the bridge is delivered over a `MessagePort` RPC instead. Main mints a `MessageChannelMain` port pair **per board**; the renderer brokers a one-time handshake — it requests a port on mount and, on the iframe's `load`, transfers `port1` into the frame with explicit `targetOrigin: "board://<host>"`. Thereafter the board talks **directly** to a main-process handler over the duplex port (the host is out of the data path). `src/board-shim.ts` is the composition root for the browser-only modules in `src/board-shim/`: `MainPortChannel` owns the main port queue, RPC and routing; `HostFrameChannel` owns the frame protocol; and feature factories own each API namespace and its state. The root installs listeners before author code runs and assigns `window.persephone` synchronously. The `board://` handler inlines the browser IIFE into served board HTML `<head>`. Port-dependent calls made before the handshake queue, then flush on connect.
- The private port RPC contract is `BoardPortMethods` in `src/ipc/board-bridge/port-protocol.ts`: each method maps positional `params` to a result type, and `BoardRpcMethod` is derived from its keys. Requests, replies, and fire-and-forget events use typed `req`/`res`/`evt` envelopes with the shared `RequestId` and `WireError` contract. The shim and main dispatcher use the same request/reply correlation; `call` is an RPC method and runner/notify traffic is typed events. Main composes per-domain handlers under `src/main/board-host/rpc/`; each table entry may declare a permission and live-frame requirement, enforced centrally before the domain handler runs. Runtime argument validation remains necessary because board code is untrusted, and failures use coded `BoardRpcError`s.
- Main-side ownership is split by lifetime: `BoardHostService` coordinates board/frame lifecycle endpoints; `BoardFrameRegistry` indexes mounted frame identity; each `BoardBridgeConnection` owns the state and teardown for one port; `BoardBridgeConnections` owns the live connection index; `BoardJobRetention` owns busy-owner jobs and sink reaping; `BoardOwnerLifetime` owns page-scoped board owners and the confirmed hand-off during cross-window moves; the generic `src/main/page-move.ts` drives that hand-off. Resources register their own disposal with a scope: watches, service channels, browser sessions and TypeScript projects on the connection scope (`BoardConnectionScope`, per frame), jobs and page-channel owners on the owner scope (`BoardOwnerScope`, per board editor; both extend `BoardScope`). A window reload ends the old document's frames (their connection scopes, `board://` registrations and pipes) but keeps the page's owners, so a busy board keeps its jobs and one that is not busy loses them; a crash or a closed window releases the owners too. Ids come from `src/shared/board/board-ids.ts`, and `BoardFrameRegistry` owns the frame key. `src/main/board-bridge.ts` composes these collaborators and the RPC domains. Native open/save/folder dialog implementations live in `src/main/native-dialogs.ts`, below the IPC and board-host layers that call them.
- The board↔host-renderer frame channel is a separate private protocol: `req`/`res`/`evt` envelopes with per-direction method maps. The shim-side `HostFrameChannel` and renderer-side `BoardFrameEndpoint` reuse `PendingRequests` and the shared wire error. `BoardFrameSession` owns frame liveness and retirement; `BoardHostRouter` applies trust and permission gates before delegating to feature bridges. `BoardWebview` remains the native iframe view, while frame and model collaborators own protocol handlers and per-frame state. This private protocol ships with the shim and renderer and does not alter `window.persephone`.
- `execute(commandLine, opts)` — thin client over `command-runner.ts` in the main process. Returns an `IExecuteHandle` (buffered: `getText`/`getJson`/`getBytes`; streaming: `on("stdout"|"stderr"|"exit"|"error")`, `write`, `kill`). `opts.name` gives a job a caller-chosen name — the re-association key for `getJobs()` (below). The same main-process command runner backs `app.proc.execute()` in scripts.
- Integration tier ( `openBoard(folder)` opens a folder this board can list through the normal target trust flow; main-process `openRawLink` accepts absolute paths plus `file:`, `http:`, `https:`, `mailto:`, PNG data URLs, and `torrent:`; `registerTypeScriptProject(root)` enables project IntelliSense for Monaco `.ts`/`.tsx` pages under a registered root; awaitable `openRawLink` navigation and board-owned Run pages are also available; host-managed service settings (`persephone.settings.get/onChange`) and `format: "multiline"` for board string settings; `trashFile(path)` (Recycle Bin, authorized like a write); optional `singleInstanceMasks` manifest routing, `source.navigate(href)`, and page visibility via `page.visible` / `page.onVisibilityChange()`): `openRawLink(href, opts?)` (optional `{ editor }` requests a specific editor — e.g. `"md-view"` — routed via `ILinkData.target`), `openBoard(folder)` (requires list-equivalent `fileSystem` authorization), `notify(msg, type)`, `openFileDialog` / `saveFileDialog` / `openFolderDialog`, `readFile(path, opts?)` / `writeFile(path, data, opts?)`, `listFolder(path, opts?)`, `rememberFolder(path)` / `rememberFile(path)`, `getFileAccess(path)`, `watch(path, callback, opts?)`, `trashFile(path)`, and `registerTypeScriptProject(root)` / `unregisterTypeScriptProject(root)`. Project registration requires access to a folder with `tsconfig.json`, loads files lazily when a matching Monaco page opens, and is released when the board port closes or the project is unregistered; the `.ts`/`.tsx` page models receive project file URIs and declarations are registered as extra libraries. The per-page TypeScript error toggle requests syntactic and semantic diagnostics without enabling Monaco's global diagnostics. `source.navigate(href)` is limited to an item in the hosting page's initial Explorer or Link Editor source context. `page.visible` is true for the active page or its grouped companion and is independent of window minimization; `page.setMuted()` / `page.onMuteToggle()` control the board's page-tab mute indicator. Object-form `fileSystem` grants scope reads, writes, dialogs, listings, grants, and watches: `false` permits reads and watches only for the exact local document hosted by that board frame; `"board"` allows the board folder and paths picked or explicitly granted; `"full"` allows any accessible path. Watches use folder `list` or file `read` authorization, deliver only absolute classified paths inside that canonical scope, and end on port disposal or when access is revoked. Relative paths resolve against the board root; file encodings include text, `base64`, and `binary`. The 1.42.0 service bridge also exposes `persephone.mcp.issueSessionEndpoint()` with `url`, bearer `headers`, `token`, and idempotent `revoke()`; issuing requires the granted `appScripting` permission, and the host revokes active handles on service shutdown.
- Board page navigation (bridge **1.46.0**; in-place navigation added in **1.57.0**): `persephone.openRawLink(href, options)` returns a promise that settles after navigation. `{ inPlace: true }` targets the page hosting the board, resolved from the verified board owner rather than the active tab; it cannot be combined with `reuseKey`. Normal page save/discard/cancel handling applies, and a successful navigation can dispose the calling frame before the promise settles. `revealLine` and `highlightText` reveal a location in a text file, including when that file is already open; file identity is normalized so URL/path and separator variants reuse one page. `{ editor: "browser-view", reuseKey }` opens a transient Browser Run page owned by the calling board root and key. Repeating the same URL hard-reloads its active Browser tab; changing the URL navigates it. Web URL path and query case remain significant when deciding whether to reload. Ordinary Browser link reuse skips owned Run pages. Local file navigation remains ungated by `fileSystem` grants because it reveals no file contents to the board. Renderer failures are shown to the user and rethrown to callers that await `openRawLink()`.
- Native clipboard writes: `persephone.clipboard.writeImage(data)` accepts encoded image bytes and `persephone.clipboard.writeText(text)` writes text through Electron's main-process clipboard. This path is focus-independent, which matters when a board action is triggered from Persephone's own toolbar and the board document is not focused; `navigator.clipboard` can reject that same write.
  - Renderer-owned board settings (bridge version **1.13.0**): `persephone.settings.get(id)` reads the effective value of a setting declared by the calling board, and `persephone.settings.onChange(callback)` receives effective values after a user changes or resets one. The board bridge is read-only; Persephone owns both the declarations and stored values. Bridge version **1.14.0** adds `persephone.getSourceUrl()` for non-materializing source identity handoff. Bridge version **1.15.0** adds `persephone.service.stop()` for explicit main-owned service stopping. Bridge version **1.16.0** adds read-only `persephone.service.status()`, which never starts the service. Bridge version **1.17.0** adds runtime `persephone.source.onOpen(callback)` events when another claimed source is routed to a single-instance board page; the event contains `url` and `sourceUrl`, and the initial source remains available through `getSourceUrl()`. Bridge version **1.19.0** adds the optional `discardPage` argument to `persephone.intent.resolve(value, options)` and the `alwaysOpensNewPage` manifest capability field. Bridge version **1.21.0** adds optional `representation` to capability discovery and manifest declarations. Bridge version **1.22.0** adds host-managed module-service request and shutdown handlers with structured service errors. Bridge version **1.24.0** adds optional `privateSession: true` to source-open events and `persephone.source.initialSourcePrivateSession` for the initial source returned by `getSourceUrl()`. Bridge version **1.36.0** adds registration-time `persephone.locale.code` and board-pack `persephone.i18n.t()` / `has()` with per-key fallback. Bridge version **1.37.0** adds the initial `source.initialSourceContext` and per-open `context` snapshots on `source.onOpen()` events; the initial snapshot is persisted with the source link, while runtime snapshots are transient. Bridge version **1.40.0** adds optional `singleInstanceMasks` to the board manifest so matching claimed file names route to the singleton page while other files use ordinary pages, `persephone.source.navigate(href)` to navigate within the hosting page's delivered initial source context, and `persephone.page.visible` / `onVisibilityChange()` for page-level visibility, including pages grouped beside the active page. Bridge version **1.42.0** adds `format: "multiline"` for string settings in the host's Settings page; boards that depend on it should declare `minBridgeVersion: "1.42.0"`. It also adds service-side `persephone.mcp.issueSessionEndpoint()`, which returns a per-agent `url`, bearer `headers`, `token`, and idempotent `revoke()` method. Issuance requires the board's granted `appScripting` permission because MCP provides full app control; the host revokes active handles during service shutdown.
- Process retention (busy boards): by default, everything a board spawned is tree-killed when its iframe unloads (page navigation or board reload). `setBoardBusy(true)` opts out — main keys job sinks by the owning `BoardEditorModel` id (stable across mounts) and keeps a busy owner's jobs when the port is disposed. The owner lifetime survives a cross-window move: main marks every board owner on the page in transit before source disposal, then binds restored owners to the target window once `movePageIn` accepted the page, or returns them to the source when the page stays; closing the page or app still releases them. On re-open the board reinitializes itself: `getBoardBusy()` (carried in the port handshake) and `getJobs()` — live jobs including previous board lifetimes, re-associated by the `execute()` `name`, control-only (kill/stdin work; no output streaming, output produced while unloaded is dropped). The Boards panel shows a green "running" dot for busy boards.
- Resumable capability channels: a channel method may declare `resumable: true`. For a board page, main supplies its provider a per-page, per-provider opaque owner key. Frame disposal without an explicit close detaches the channel; the provider may retain its session and reattach it to the same page. Page-owner release closes retained sessions. Cross-window moves use the same owner hand-off as busy jobs, so source-window teardown does not release the sessions before the target confirms the page.
- Theme/tokens: `--p-*` CSS variables are injected into the served HTML `<head>` at serve time by the `board://` handler, so the first paint is themed (no white flash). Live theme switches are pushed host→board over the port. Also available as `persephone.theme` / `persephone.tokens` (snapshots) and `persephone.getTheme()` / `persephone.getTokens()` (live). `persephone.onThemeChange(cb)` fires on every switch.
- Theme operations: boards with the `themes: true` manifest grant receive the asynchronous `persephone.themes.*` API over the MessagePort. Preview is scoped to the requesting frame and ends on its close, reload, or navigation; the grant is separate from app scripting and from the `theme.edit` capability.
- Plain-board page lifecycle: `persephone.page.setModified()` drives the existing page/tab modified state, and `persephone.onSaveRequest()` registers the board's asynchronous save handler. Persephone uses the normal save/discard/cancel release prompt for tab close, page navigation, editor switch, and board reload; a rejected, failed, or cancelled save keeps the page open. The board owns persistence of its draft.

Service requests deliberately use two channels. An ordinary request goes through main with
`app.boards.requestService(boardRoot, message)` or, from the board frame,
`persephone.service.request(message)`. The renderer `MessagePort` lease is a separate host-renderer
channel reserved for Phase C's high-volume provider traffic; a service is not required to implement
that port at all. Each host `WebContents` has an independent lease to the service host. The supervisor
releases only that window's lease when its renderer navigates, crashes, closes, or reacquires; the
host scopes pending provider requests and watch subscriptions to that lease. Process and service
status remain service-scoped and continue to reach every open window. A request API must not assume
that a lease is attached. When a board declares a content provider, `ProxyProvider` uses its window's
renderer lease for provider operations, including optional ranged reads. The renderer applies the
single operation policy: `readBinary`, `readRange`, and `stat` have no deadline, while `writeBinary`
and watch subscription changes use the service request deadline. Only `readBinary` and `readRange`
are exempt from the shared control-request cap; `stat` remains a control request. The host owns no
provider-operation timer and releases cancelled requests when it receives the renderer's cancel
message. Unavailable leases surface as typed provider-unavailable errors.

`persephone.storage` is a JSON key/value store in a per-board folder under
`<userData>/data/board-storage/`, keyed by the SHA-256 hash of the canonical board root. The folder
contains `store.json` and a `board.json` metadata sidecar. Frame and service calls share one
main-owned store and one per-board mutation queue, so neither process writes a substitute file.
Storage is available while the service process is alive, including during `starting` before `ready`;
loading persisted state before declaring readiness is a normal service startup shape.

Board settings use a separate renderer-owned plaintext store at `<userData>/data/board-settings.json`.
A board declares scalar settings (`string`, `boolean`, `number`, or `enum`) in its manifest; both
non-empty `author` and `name` are required so the persisted namespace remains portable across board
copies. The Settings page registers trusted and bundled declarations as board-owned panels, while
`BoardSettingsStore` persists user overrides and resolves the manifest default whenever an override
is absent. Reset removes the override, which causes the current manifest default to be delivered to
the board. The Excalidraw board declares `library-path` itself, so `drawing.library-path` is no
longer part of Persephone's typed settings catalog. The board-settings bridge imports a non-empty
user-selected legacy value once, skips the legacy path that is already the board's
`<userData>/data/excalidraw-lib` fallback, and records completion explicitly so resetting the board
setting does not trigger the import again.

Bridge version **1.44.0** adds `persephone.voiceTyping.autoStopSilenceMs` and
`onAutoStopSilenceChange(callback)` for boards that follow the shared Voice Typing silence timeout;
`0` disables auto-stop. Bridge **1.43.0** adds `format: "multiselect"` for string board settings.
Its options may carry display labels, while defaults and persisted values remain comma-separated
strings; boards that use the control should declare `minBridgeVersion: "1.43.0"`.

### Capabilities

The main capability registry and router unify platform and eligible board providers. Unified
clients bind a provider key and main reauthorizes it for each request. `call` and `channel` methods
route to board services; `open` methods dispatch through the renderer and retain caller-window
board intent routing, request deadlines, cancellation and typed failures. See
[Capabilities](./capabilities.md) for client paths, lifecycle and limits.

**Reload & failure reporting:** Boards do not auto-reload; the manual **Reload board** action in the toolbar's **…** menu and `pages[i].editor.reload()` remount the iframe to pick up edited files. Each main-frame load appends a `----- board loaded -----` separator to `ui.log`; earlier service output and diagnostics remain available across reloads. All board-log writes are serialized by the main-process writer in `src/main/board-log.ts`, and the file is bounded at 256 KiB by trimming toward its last ~128 KiB on overflow. Ordinary boards keep `ui.log` under their board root; bundled boards use `<userData>/board-logs/<id>/ui.log` (on Windows, `%APPDATA%\persephone\board-logs\<id>\ui.log`). Load failures funnel into that log and a toast; the main process reports navigation failures, the shim reports CSP and uncaught author errors, and a handshake watchdog flags a board whose bridge never connects.

**Board structure:** `board-manifest.json` (identity marker plus optional `settings`, file and folder editor
association fields, user-trust-gated for external boards — never trust flags), `index.html`, `app.js`, `style.css`,
`board-base.css` (shared base: page defaults + themed scrollbars, plus an opt-in `.p-*` chrome
layer carrying the app's control metrics), optional `scripts/` folder, optional
`icon.svg`/`png`/`ico` (shown in tab, boards tree, sidebar). App-owned bundled boards live under
`assets/boards/<id>/`; their manifests and files are part of the installed resources.

**Chrome parity:** `board-base.css` carries an opt-in class layer — `.p-toolbar`, `.p-btn` (+ variant modifiers), `.p-input` / `.p-select`, `.p-sep`, `.p-spacer`, `.p-toolbar-title` — whose metrics are ported from the app's own `uikit/Toolbar.tsx`, `Button.tsx`, `Input.tsx` and `tokens.ts` and expressed through the `--p-*` contract. It exists because boards are agent-authored: an agent left to invent its own chrome reliably produces a bar half again too tall (comfortable-looking vertical padding on a control) painted on `--p-panel`, a *content* surface, rather than the darker `--p-bg-dark` the app's chrome uses. The layer also encodes the app's control-size split, which is the failure that survives an author getting the bar height right: a toolbar control is the **small** tier (24px, 12px text — every editor toolbar in the app passes `size="sm"`), while the 26px medium size belongs on a page or in a dialog. `.p-btn` therefore defaults to 26px but takes the small metrics automatically inside a `.p-toolbar`, with `.md` as the escape hatch — a bar of medium buttons looks plausible in isolation and only reads as oversized next to the app's own chrome, so it is not a mistake an author catches by looking at the board alone. Opt-in by class rather than by element, so a vendored library's own controls — av-grid, flatpickr, tom-select, all loaded *after* `board-base.css` — keep their styling. The stylesheet is **copied at creation, not linked**, so it is a snapshot: changing it affects new boards only, and an existing board keeps the copy it was created with until someone overwrites it.

**Lifecycle & open-by-link:** `app.boards` is the renderer Object Model API for board lifecycle — `createBoard` / `createDemoBoard` / `openBoard`, plus registration, rename, and published-catalog operations. Its invariant is *the API requests, the user's dialog click grants*: scripts can drive the discover→download→review→register→update lifecycle but cannot self-trust. The `boards.*` call paths expose this lifecycle to agents. `createShortcut()` creates a Windows shortcut, and `openBoardWindow()` creates or focuses a standalone board-mode window; both require an absolute board root that is trusted or bundled, and are available through both `boards.*` and `app.boards.*`. `openBoard()` remains the ordinary-tab operation. A board is opened through the canonical `openRawLink` pipeline; a resolved direct-folder board uses a validated `folder-editor://` link and is constructed with the claimed folder separately from its installed root.

Trusted boards and enabled bundled boards may extend editor switching with manifest `fileMasks`, narrowing `folderMasks`,
switch-only `contentMasks`, or direct-folder `folderEditorMasks`/`folderEditorPriority`. Direct
folder claims match the folder itself, compete with built-in folder priorities, and pass the
claimed absolute path to the board as `getFolderPath()`; `boardRoot` remains the installed board
root. Content masks can identify an untitled or otherwise unmatched page without changing which
editor wins file-open resolution. A trusted board that declares a safe `guides` folder contributes
an isolated guide mount under `installed-boards/<board-id>/`, shared by the About browser, `F1`,
MCP guide tree, and guide search.

Bundled boards are app-owned rather than user-trusted: they are discovered from the installed
resources, never copied or written to the persisted trusted-board records, and do not show a trust dialog. The
Built-in tab presents their creatable item and its Disable action; disabling a board removes its
file masks and capability/provider/scheme registrations through the same reactive rebuild.
`selectActiveBoardSources()` in `src/shared/board/board-bundled-replacement.ts` also resolves
same-identity collisions: an enabled, compatible bundled board replaces a trusted installation
across the active registry and service snapshot. The trusted files, grants, and installed record
remain intact; persisted page roots and category pins resolve through the registry's replacement
map, so disabling the bundled board makes the trusted installation eligible again.

**Git board catalog and checkout:** `src/shared/board/` owns validation for `catalog.json`, exact `<board-id>-v<semver>` release tags, source URLs and branches, SemVer ordering, refresh results, checkout refs and update offers. The main-process `boardCatalogService` in `src/main/board-catalog/` keeps one blob-less `catalog.git` clone per source under `data/board-sources/`, fetches the configured branch and tags, batches missing release manifests by object id, and preserves the last successful result after a failed refresh. `catalog-scheduler.ts` refreshes registered sources shortly after startup and daily; `catalog-operation-queue.ts` serializes operations per source and installed root. The `board-checkout.ts` engine installs each catalog subfolder into the existing board root with a per-root index in the catalog clone. A private ref pins the installed commit, and registry metadata records the source, tag or branch, commit and tree hash. Updates and ref switches reject tracked local edits, recheck compatibility and target identity before changing files, and roll back failed tree application. Adoption of a ZIP install hashes the existing files and writes registry/index metadata without replacing those files. The main-script diagnostic scope can inspect catalog state; renderer operations use typed board IPC.

Toolsets and site extensions use the shared Git catalog snapshot engine in `src/main/catalog/`, with kind policy in `src/shared/catalog/` and board-specific behavior remaining under `src/shared/board/` and `src/main/board-catalog/`. Their `tools-catalog.json` and `extensions-catalog.json` files and `tools/<id>/v<semver>` and `extensions/<id>/v<semver>` tags are loaded only when the user opens their Search surfaces or explicitly refreshes; the daily board scheduler does not fetch them. A branch with no catalog file is an empty catalog, so publishing can create its file; a remote with no refs is rejected as an empty repository. Publish and release use the common review dialog and typed catalog IPC. `src/shared/catalog/catalog-publish.ts` owns what is left out for every kind: secret paths (`.env*`, any case) are never published.

Main owns the install record of a toolset or site extension. `CatalogInstallStore` keeps one record per kind and id and broadcasts a snapshot with a revision, which every window mirrors. `CatalogInstallService` changes the files and the record inside the item's root and source lock: the renderer names the item and the commit it saw, and main takes the folder from its own record. A failed step leaves the item as it was, and `revert` takes back the last install or update from local objects. An entry this version cannot read stays in the file. The record of a deleted folder is dropped only when the parent folder is there. In the renderer, one `CatalogItemLifecycle` per kind runs the flows, and `CatalogItemKind` holds what differs: texts, checks, trust and list refresh. Boards keep their own flow and `CatalogInstallRegistry`.

To add an on-demand kind, add it to `OnDemandCatalogKind` and `CatalogKindDescription`; the compiler then lists each `Record<OnDemandCatalogKind, ...>` to fill: the descriptor and summary in `src/shared/catalog/`; the install root, record file and repository in `src/main/catalog/`; and the texts, lifecycle (with its `CatalogItemKind` and `OnDemandCatalog`) and call descriptions in the renderer. Also add its tag namespace in `catalog-kinds.ts`.

`boardPublishService` and `boardReleaseService` add mapped-folder writes for local boards: Publish reviews files, builds a catalog commit and pushes it; Push replaces only the board subtree on the current branch tip, preserving unrelated catalog changes; Release updates the manifest version and atomically pushes the commit and annotated tag. When a branch moves, the services rebuild on the new tip once, first bringing non-overlapping remote board changes into the installed folder; overlapping edits return both changed-file lists. A protected-branch refusal can push a `persephone/<id>-<short hash>` branch and open a GitHub pull request using the credential already configured for Git. Release after a merged pull request can tag the matching tip without another commit. Commit construction uses a scratch index populated from the board tree and tolerates missing blobs in the partial catalog clone; it does not materialize other boards' files. Board Info owns these actions and its script facade exposes separate review and mutation methods.

**Published catalog:** boards published to a GitHub repo (`andriy-viyatyk/persephone-boards`) can be discovered and installed in-app. The main-process `published-boards-service.ts` fetches the raw `boards-manifest.json` (24h-gated, cached for offline use, and `isSafeBoardId`-guarded so a traversal/separator `id` never becomes an install path); a `board-download-service.ts` streams the per-board release ZIP with an incremental sha256 verify. On the renderer, `published-boards.ts` holds the catalog reactively, and `board-install.ts` / `board-install-registry.ts` / `board-updates.ts` handle the sha256-verified download → extract → registry-record install (which trusts *nothing* — the code lands on disk inert for review), in-place folder-swap updates and rollbacks that never destroy a working board, and silent update detection. Installation and properties both flow through the **Board Info editor** (`editors/board-info/`); registration is always the separate `showTrustBoardDialog` consent step, so an installed catalog board is indistinguishable from a locally-authored trusted board once registered. A catalog entry may declare a **screenshot** — a bare file name, guarded like the `id` because it is interpolated into a raw URL, and resolved to a URL as the catalog leaves the service rather than stored with it. It is shown on the catalog surfaces, loaded directly from the repo, and excluded from the release ZIP. The optional `retiredInAppVersion` manifest field hides an entry from discovery at and after that app version; it does not make an installed board incompatible or remove its catalog record from Board Info and version management. Older cached records have no retirement cutoff until a refresh supplies it. See [editors.md](editors.md) for the full catalog contract.

The source registry stores ordered `{ key, url, branch, name?, enabled }` entries (version 2); version 1 entries migrate as enabled sources without custom names. The built-in `persephone-boards` source is always registered but can be disabled. Disabled sources are not refreshed and do not contribute published entries or update offers. Each enabled Git source has its own clone and refresh result. The renderer projects the built-in ZIP catalog and each other source's newest stable release manifests into one list, preserving source order and showing source labels when multiple sources are enabled. A board id can be installed only once across all sources, because its data directory remains keyed by id; installs and updates resolve through that installed board's own source. The source is identified in the Trust board dialog and Board Info, while Publish targets an enabled source chosen by the user. Editor claims use manifest priority first, then prefer local boards, then the configured source order.

For a board with a matching release in the last successful Git refresh, the published list installs and updates through the Git checkout engine; the ZIP remains the fallback for boards without a current Git release. After a successful refresh, matching ZIP installs are adopted in place by recording their Git tree and index. The published manifest remains the source of display metadata. A Git-installed board waits for the next successful Git refresh when updates are unavailable rather than falling back to ZIP. Board Info exposes release, branch and commit lists, the checked-out ref and local status; switching refs or discarding tracked edits asks for confirmation. Untracked files are preserved by discard, and a board switched to a branch or commit can return to the latest stable release.

**Discovery & switching:** Boards are listed wherever a `BoardsTree` is rendered — a shared, fully-expanded tree (folders compacted VS Code-style; `BoardsTreeView.ts` over `components/roots-tree-build.ts`) fed from the renderer `BoardRegistry`, with the Boards panel adding local `.boards` discovery. The same root-tree builder also supplies the registered-toolsets tree. The **Explorer-sibling "Boards" panel** (`BoardsSecondaryView`, backed by `ExplorerEditor` exactly like Search) lists permitted board roots beneath the Explorer root plus manifest-bearing direct children of its `.boards` folder; untrusted discoveries open the existing trust view, and discovery does not grant permission. The global **"Tools & Editors → Editors" tree** (`EditorsTreeView.ts`) lists all trusted boards across roots alongside built-in editors. Boards are assignable alongside built-in editors through ordered membership in the `editor-categories` setting, owned by `EditorCategoriesModel` (`api/editor-categories.ts`, board refs are `board:<root>`); every trusted board can be assigned, including file-associated boards, while disabled bundled boards are excluded. The Explorer also adds an "Open Board" trailing button on `board-manifest.json` rows; the row's normal click still opens the JSON in Monaco. An open board carries its own Persephone toolbar (`BoardToolbar`): a File Explorer button that creates a sidebar Explorer rooted at the board's declared working folder, then the claimed folder, edited file's folder, or board folder. `persephone.setWorkingFolder(path)` sets a transient trusted-main-frame declaration without changing the folder claim; the path is rechecked when the Explorer opens. An existing Explorer or sidebar only toggles and keeps its current root and state. The rest of the toolbar has a text slot, and a single … button (`board-toolbar-more`) whose menu holds Reload board, Open board log and Board properties (→ Board Info). Those three are recovery and inspection actions that a working board never needs, so they sit one level down rather than competing with the controls the board itself declares; the update-available dot rides on the … button, since it is now the only place that cue can appear. The text slot is **empty** unless the open board fills it with `persephone.toolbar.setText()`; it used to fall back to the board root path, which spent the toolbar's whole flexible span on something the user had just chosen and could not act on. The path remains reachable through … → Board properties and the tab's Copy Board Path, and is the slot's tooltip while a board's text is shown. A board may also declare its own controls into that toolbar — `persephone.toolbar.set()`/`update()` push a descriptor array from a fixed catalog (button, toggle, menu, select, segmented, input, breadcrumb) and each interaction is delivered back as an action event; Persephone renders and themes them, caps them at eight. Breadcrumbs share the flexible text slot, hiding but retaining its text until removed. Segmented controls provide a joined row of selectable options and require bridge 1.28.0. Each control is registered under `board-toolbar-control-<id>` so an agent can address them. Both the controls and the text are transient: a reload retires them until the board declares them again. Opening a file whose mask a not-yet-installed catalog board claims adds a `"+"` segment to the editor switch (`Text | +`) that leads to the Board Info install screen. The "Tools & Editors" sidebar panel has an "Open in new tab" button that opens the full-page **hub** (`editors/tools-hub/`), whose "Search boards" tab browses the published catalog.

The Explorer, Boards, and Clipboard panels are separate optional panel editors ordered by their
`panelOrder` values. The Boards panel reads the current Explorer root through its page host; the
Clipboard panel owns no Explorer state. The clipboard panel view renders `ClipboardHistoryModel`
state from `api/clipboard-history.ts`.

Boards can also declare transient footer text and buttons with `persephone.statusBar.set()`/`update()`; they use the shared editor status bar and stable `board-status-bar-item-<id>` selectors. This surface requires board bridge version 1.27.0.

**MCP automation:** Boards expose `pages[i].editor.*` for snapshots, interactions, evaluation, reload, and secondary-frame selection. Board pages appear in `pages` with `editor: "board-view"` and a `selectedBoard` field.

**Recommended components** in `boards-assets/`: a catalog of 11 vetted libraries — av-grid (the default data grid; **no skin**, it reads `--p-*` itself), plus 10 with pre-built skins (Tabulator, Chart.js, Flatpickr, Tom Select, marked/highlight.js, Mermaid, Split.js, SortableJS, Tippy.js, native `<dialog>`). Described in `boards-assets/manifest.json`; adoption playbook in `boards-assets/README.md`.

## Design Principles

### 1. Core First
Keep the core text editing experience fast and lightweight. Heavy features load on-demand.

### 2. Async Imports for Editors
```typescript
// CORRECT - async import preserves code splitting
const getArchiveModule = async () =>
    (await import("../editors/archive")).default;

// WRONG - synchronous import increases main bundle
import archiveModule from "../editors/archive";
```

### 3. Container with Building Blocks
persephone provides UI building blocks (toolbar, editors, grouped pages). Users bring their own integrations via Node.js/npm — the app doesn't need built-in database or API integrations.

### 4. Consistent Editor Structure
Every editor follows the same pattern:
```
/editors/[name]/
├── index.ts              # EditorModule registration (factory + matchers; required native View)
├── [Name]Editor.ts       # EditorModel subclass — state, lifecycle, business logic
├── [Name]BodyView.ts      # Native body composed by the page view
└── components/           # Editor-specific (optional)
```

## File Naming Conventions

| Type | Convention | Example |
|------|------------|---------|
| Model/State | PascalCase.ts | `PagesModel.ts`, `GridViewModel.ts` |
| Utility | kebab-case.ts | `csv-utils.ts` |
| Types | kebab-case.d.ts | `page.d.ts`, `settings.d.ts` |
| Index | index.ts | `index.ts` |

## Related Documentation

- [Folder Structure](./folder-structure.md) — Detailed folder organization
- [Editors](./editors.md) — Editor system architecture
- [Browser Editor](./browser-editor.md) — Multi-process browser editor
- [State Management](./state-management.md) — State patterns and primitives
- [Scripting](./scripting.md) — Script execution and API wrappers
- [Pages Architecture](./pages-architecture.md) — Pages lifecycle and submodels
- [Context Menu](./context-menu.md) — Context menu event flow, bubbling, and EventChannel integration
- [Trait System](./trait-system.md) — Drag-and-drop type negotiation, TraitRegistry, native HTML5 DnD patterns
