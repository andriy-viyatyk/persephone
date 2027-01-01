# Window startup and shutdown

How a window boots (services, pages, events) and how closing, the tray and quit work. The page model itself is in [page-model.md](page-model.md).

## Window Bootstrap Lifecycle

Main starts in `src/main.ts`: it parses and applies the optional profile, acquires the single-instance
lock, and calls `setupMainProcess()` from `src/main/app/main-setup.ts`. The renderer loads locale and
Monaco NLS first, then synchronously installs the saved theme before loading the app, IPC API, and
settings. It starts one renderer-index import and passes its promise to `app.startup()`, whose
bootstrap phase waits for that import together with `app.init()` and `app.initSetup()` before any
services start. [Startup details](#startup-details) lists the ordered phases; [the overview](../overview.md#bootstrap-sequence)
has the short form.

The remaining phases load app services and settings, initialize registries and the renderer RPC
queue before restoring pages, then register and initialize event handlers before marking RPC ready.
Independent background services remain non-blocking. A deferred callback starts Mneme status and
connection plus autoload scripts after 1.5 seconds. Before mounting, board-mode windows open and
lock their requested board page, then dispatch startup inputs. The kind of window (board or browser session) is
fixed by its launch arguments: `windowIdentity` (`api/window/window-identity.ts`). Page code imports it, not `api/window/window`.

Bootstrap schedules `api.windowReady()` on a zero-delay timer and returns `renderer/index.ts`'
`mount` callback. `startRenderer()` invokes that callback before the timer fires. The shell and editor
views use native `VanillaView` classes; browser pages own Chromium `<webview>` elements and board
pages host board content in an iframe.

### Startup details

**Renderer entry.** `src/renderer.ts` imports `renderer/i18n/startup.ts` synchronously, so the locale, language-pack
catalogs and the texts of the UI kit are ready before views are created. It awaits `loadMonacoNls()`
(`renderer/i18n/monaco-nls.ts`) before any import that can load Monaco. The loader imports the languages Monaco
ships explicitly; other locales leave Monaco's widgets in English. Tab titles of the app are formatted by functions in
`editors/tab-title-registry.ts` and exposed as `EditorModel.displayTitle`; stored and API titles stay English.

**Main process.** `setupMainProcess()` sets permission and protocol policy, initializes main-owned trust state,
registers services and IPC handlers, and creates windows when Electron is ready. `src/main/app/main-services.ts` orders
the service starts at the setup boundaries around certificate selection and IPC registration, then after CDM
readiness. A failed start of a row marked `required` shows the error and ends the app; any other failure is logged.
`src/main/app/app-lifecycle.ts` owns start, quit and disposal: a second launch or pipe message waits until the app has
started and while a quit is in progress, and everything is disposed once, on `will-quit`. The disposers (listed in
`main-services.ts`) all start, each isolated from the others' failures, then pending saves are awaited, within one
time limit. `OpenWindows` creates no window and writes no window list before it has read the saved one.

**Phases** (`src/renderer/api/app-startup.ts`). The entry passes the renderer index import to `app.startup()`; the
renderer index also registers the shell's link context-menu contributions first.

| Phase | Work |
|---|---|
| `bootstrap` | Waits for the renderer index, `app.init()` and `app.initSetup()` before any service starts |
| `services` | Typed app services (`app.initServices()`), UI preferences, module-service status, filesystem and settings readiness, board variable and keep-awake watchers, theme and custom-theme storage; published boards, the board install registry, the board Git catalog and registered tools start in the background |
| `before-pages` | Waits for settings, loads the board and editor registries, installs the renderer RPC queue, restores pages |
| `events` | Registers trust, navigation, alert and content handlers in order, starts the five event services in parallel, marks renderer RPC ready, applies settings effects; then voice typing, the browser sessions mirror and Mneme exit notices |
| `deferred` | After 1.5 s: Mneme status and connection, then autoload scripts; failures are reported and block nothing |
| `before-mount` | Board-mode windows open and lock their board page; startup inputs are dispatched; an empty page is made if needed |

The settings effects apply immediate effects after settings load and keep their own 1.5 s delay for MCP, Mneme and
clipboard. `app.initServices()` also fills the renderer's synchronous UI-preference cache from the main-process JSON
owner over typed IPC, before `app.initPages()`; writes update the cache at once and persist best-effort.

```mermaid
graph TD
    M["main.ts: profile + single-instance lock"] --> S["setupMainProcess: security, services, IPC, window"]
    S --> R["renderer.ts: locale startup + Monaco NLS"]
    R --> T["synchronous theme install"]
    T --> P["parallel imports: app, IPC API, settings"]
    P --> I["bootstrap barrier: renderer index + app.init + app.initSetup"]
    I --> V["services phase: app services, settings and theme storage"]
    V --> G["before-pages: registries + RPC queue + page restore"]
    G --> L["events: handlers, event services, RPC ready"]
    L --> D["deferred background startup scheduled for 1.5 seconds"]
    D --> B["before-mount: optional board-mode page open and lock"]
    B --> W["schedule windowReady on zero-delay timer"]
    W --> O["dispatch startup inputs"]
    O --> C["return mount callback"]
    W --> C["return mount callback"]
    C --> H["startRenderer mounts native shell before timer"]
    H --> U["Page operations"]
```

**Layer 1 — Services** (`app.initServices()`): Walks the descriptor table in
`api/app-service-registry.ts` in declaration order. Each descriptor dynamically loads one
service-valued `app.*` member and may provide an `initialize(value)` hook; the current initializer
is `downloads.init()`. Values are installed behind the root app getters, and load/initialize
failures are recorded and reported after the pass so one service does not abort the rest. This
layer includes `capabilities`, whose handlers are seeded from editor capability declarations.

**Layer 2 — Pages** (`app.initPages()`): Restores pages from persistent storage. Saving is suppressed for the whole of the restore. Restore attaches pages one at a time, and each `attachPage` subscribes the page and its editors to the debounced save, so a save that fired mid-restore would serialise an empty or partial page list over the real session — normally harmless because a later save wins, but permanent if the window is closed or reloaded inside that window. `PagesPersistenceModel` gates both the debounced wrapper and `saveState` itself, because some call sites save without the debounce. The gate re-schedules rather than drops, so a suppressed save still runs once restore completes.

`StartupPageRestore` first creates placeholders for persisted descriptors and waits for the renderer's `windowReady()` acknowledgement before constructing their content. This keeps board-backed providers and other page restore work that calls renderer RPC from blocking startup before the main process can answer. The readiness wait is outside `PagesPersistenceModel.init()`, so the restore-save gate does not wait on work that itself needs the window to become ready. Startup inputs and background autoload wait for startup restore to settle and readiness to complete.

The save gate tracks *restore in progress* and nothing else, and is released in a `finally`. A persisted page that fails to restore remains as a recovery placeholder with Retry and Close actions, so the original descriptor is retained until the user retries successfully or closes the page. `PageRecovery` owns identity-checked replacement after a successful retry; `StartupPageRestore` owns the startup placeholder set, readiness retries, and completion signal. A `schemaVersion` bump still discards every page by design. Persistence must keep working after failures; switching saving off because one descriptor failed would turn a recoverable page into a session that never persists again.

Cold-start inputs are consumed separately by the `startup-inputs` entry of `app-startup.ts` (`api.getStartupInputs()`, then `context.openStartupInput` for each), after which the queued runtime events are released (`releaseStartupEvents`). Main selects launch operands and parses them into a typed list of file, HTTP(S) URL, diff, and board-folder inputs. A board input opens its board window from main; when a cold start has one, main dispatches all its inputs itself. The same parser handles Electron's `second-instance` event and launcher-pipe messages (see [platform.md](../platform.md)); relative paths use the working directory supplied by each entry point. The renderer dispatches startup inputs through the retained `RendererEventsService` only after the raw-link pipeline is registered. Files and URLs use the normal link pipeline, with launch URLs marked for internal-browser handling; diffs open through the page diff flow. After all inputs are dispatched, the app ensures an empty page exists if needed. The development launcher forwards arguments after `npm start --` to Electron, and all valid cold-start operands are opened in order.

**Layer 3 — Events** (`app.initEvents()`): Initializes 5 internal event services (GlobalEventService, KeyboardService, WindowStateService, RendererEventsService, CopySourcePrivacyService) that subscribe to DOM events and IPC channels, including the raw-link open pipeline.

**Ready signal** (`api.windowReady()`): Tells the main process this window is fully initialized. The main process waits for this before sending page move requests (`movePagePrepare` / `movePageIn`, `ipc/renderer-rpc.ts`). This is critical for multi-window operations.

The main process clears a window's renderer-ready state when its renderer exits or a main-frame
navigation commits a new document. A navigation canceled and redirected elsewhere does not replace
the renderer, so it keeps its existing ready state.

**Implementation:** [`/src/renderer.ts`](../../../src/renderer.ts), [`/src/renderer/api/app.ts`](../../../src/renderer/api/app.ts)

## Window Shutdown, Tray, and Quit

Closing a window is a round-trip, not an event. The main process cannot let a window
die until the renderer has flushed its page state to disk, so every close is refused
once and then completed on the renderer's reply.

```mermaid
sequenceDiagram
    participant U as User / Tray
    participant W as OpenWindow — main
    participant R as Renderer
    participant OW as OpenWindows — main

    U->>W: close
    W->>W: event.preventDefault()
    W->>R: eBeforeQuit
    Note over W: 2 s to answer
    R->>OW: saving (before each step, 40 s each)
    R->>R: save all page state
    R->>OW: close (canQuit)
    alt last window AND no quit in progress AND !canQuit
        OW->>W: hide() — app stays resident
    else
        OW->>W: destroy() → window-all-closed → app.quit()
    end
```

**The close is always prevented first.** `OpenWindow`'s `close` handler calls
`event.preventDefault()` and starts the handshake in `window-close.ts`; the window is only ever really
disposed of through `OpenWindow.close()` → `win.destroy()`, which bypasses the
`close` event entirely.

**Hiding is what keeps the app alive.** A hidden `BrowserWindow` still counts as
open, so `window-all-closed` does not fire and `app.quit()` is never reached —
which is the whole mechanism behind close-to-tray. Destroying the last window
instead lets `window-all-closed` run. The `window.close-to-tray` setting is simply a
choice between those two paths.

**A quit can be cancelled.** `before-quit` starts the quit state (`app-lifecycle.ts`). A "cancel"
answer from any window ends it: a normal window is put on screen, close-to-tray works again,
windows that the quit asked and that answer later stay open, and held launches run. Until then a
second launch focuses the windows the quit is waiting for.

**What "save all page state" means** (`save-window-state.ts`). Every page is asked to save; one
failure does not stop the others, and the window state is written anyway before the error reaches the
caller. The window recording is ended first; a recording or a page save longer than 30 s is given up.
The renderer runs one close at a time. A quit still completes after a failed save (the draft store has reported it); a language
reload does not happen. During normal use `PagesPersistenceModel.saveState` writes text drafts before
a state file that says `modified`.
`flushDataFiles` runs last, also for windows with no pages to save, so pending settings and other data writes finish.
A session file that was locked at start is kept aside before the first write.
A window can be saved while its tabs are still restoring: a placeholder writes its retained descriptor,
so a window that stays open after the save (tray, cancel, failed language reload) keeps restoring.

**Policy rides on the reply, because main cannot read settings.** The main process
never loads `appSettings.json` — settings live in the renderer. Rather than mirror
the value over a second IPC channel and keep it in sync per window, the renderer
resolves it at the moment it answers and sends the decision in the `canQuit`
boolean of its "close" answer. Nothing to synchronize, and no startup race: whichever window is closing
has the current value by definition.

**Four guards decide the outcome**, all in `OpenWindows.setCanQuit`:

| Guard | Effect |
|---|---|
| Quit state | Set by any quit (`appLifecycle.isQuitting`); overrides close-to-tray until the quit is cancelled |
| Last normal window | Non-last and board windows always really close; only the last one can hide |
| `canQuit` | The renderer-resolved `window.close-to-tray` setting |
| Tray reachability | `trayService.resolveLastWindowClose(canQuit)` quits when no reachable tray icon exists, so a hide cannot strand the app; board windows and test instances pass `canQuit` true |

A window that a cancelled quit asked is kept on screen (`keepAfterCancel`).

**The handshake** (`WindowClose`, one per window):

| Phase | Entered by | Limit |
|---|---|---|
| starting | a close request before the window is ready | asked when ready, or after 30 s |
| asked | `eBeforeQuit` sent | 2 s, then destroyed |
| saving | a "saving" answer | 40 s until the next answer, then destroyed |
| prompting | a "prompting" answer (the user is asked) | none; another close request asks again |
| idle | a "cancel" or "close" answer | none; answers are ignored |

A window whose renderer is gone or whose document failed to load is destroyed, in any phase but idle
and on a close request. A new document in the window (reload) is asked again.

Every reveal loads such a window again: `OpenWindow.show()` / `focus()` and the `focus` event of the window call
`reloadIfGone()`. Only a request for the window reloads it, so a renderer that crashes at each load does not loop.
The new renderer restores from the state file and the drafts.

**An unresponsive renderer force-closes.** A limit calls `OpenWindow.close()` directly, skipping all
guards — so a hung last window is destroyed and the app quits regardless of the setting. This is
deliberate: hiding a renderer that never answered would leave a frozen window behind
the tray icon, looking like a working background app until the user clicks it.

**Whether a closed window is remembered** is decided in `OpenWindows.windowOnClose`.
A secondary window's persisted state (`openFiles<index>.json`) survives only if some
page is **modified or pinned**, or the file cannot be read; otherwise the file is deleted and
the window slot is dropped. The last window is exempt from the check entirely — its state is always
kept, which is what makes a normal quit restore the session. Remembered windows are
reopenable from the app bar's "Open Tabs" menu.

**Board-mode windows use the same BrowserWindow lifecycle with a separate registry.** They are
not written to `openWindows.json`, do not restore or save normal page-session state, and keep
bounds per board root. Closing a board window always closes it; close-to-tray applies to normal
windows only. A board window is excluded from default external-open routing, while its own pages,
explicit window-index targeting and tab transfers continue to use the combined live-window lookup.
Its locked board page cannot be closed or moved out of the window.

**Implementation:** [`/src/main/windows/open-window.ts`](../../../src/main/windows/open-window.ts),
[`/src/main/windows/open-windows.ts`](../../../src/main/windows/open-windows.ts),
[`/src/main/windows/window-close.ts`](../../../src/main/windows/window-close.ts),
[`/src/main/windows/window-readiness.ts`](../../../src/main/windows/window-readiness.ts),
[`/src/main/app/app-lifecycle.ts`](../../../src/main/app/app-lifecycle.ts),
[`/src/main/windows/tray-service.ts`](../../../src/main/windows/tray-service.ts),
[`/src/main/windows/window-states.ts`](../../../src/main/windows/window-states.ts),
[`/src/renderer/api/window/window.ts`](../../../src/renderer/api/window/window.ts) (`signalReadyToQuit`)
