# US-2520: No import cycles, checked in lint

## Status

**Status:** Done
**Priority:** Medium
**Epic:** [EPIC-267](../../epics/EPIC-267.md)

## Goal

No runtime import cycle in `src/`. `npm run lint` keeps it so. Behavior does not change.

## Background

A runtime edge is an import that stays in the built code: a static import, a side-effect import, a re-export or
`import x = require`. A type-only import, an import used only as a type and a lazy `import()` are not edges
(`tsconfig.json` has no `verbatimModuleSyntax`). The project has no path aliases.

Source: CORE-4 in
[04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md), and the backlog line "The production
bundle depends on an import order".

`node scripts/import-cycles-check.mjs` finds three groups on the code before the cuts:

| Group | Files | Where |
|---|---|---|
| A | 30 | renderer: pages, window, text host, capabilities, custom editor registry, icons |
| B | 6 | main: the MCP server |
| C | 2 | `renderer/content/ContentPipe.ts` and `registry.ts` |

### Group A: the edges that close it

All other edges of the group point down from `api/pages` (pages use editors, factories and icons). These point back up.

| Edge | Used for |
|---|---|
| `editors/content-host/save-questions.ts` → `api/pages.ts` | `navigation.showPage`; `query.findPage`, `isRightPinned`, `getTextFileHost`; `layout.ungroup`, `moveTabByIndex`, `groupTabs`, `enterCompareMode`; `lifecycle.addEditorPage`; `state.get().pages` |
| `editors/content-host/SourceSync.ts` → `api/pages.ts` | `persistence.writeState()` in `secureDraft` |
| `editors/content-host/TextFileActionsModel.ts` → `api/pages.ts` | `navigation.showPage` before the save question |
| `api/boards/board-link-handler-registry.ts` → `api/capabilities/CapabilitiesClient.ts` | `capabilities.boardOpenProvider()`, which only asks the client's `CapabilityIndexMirror` |
| `api/menu-bar.ts` → `api/window.ts` | `appWindow.isEphemeral` (3 places) |
| `api/pages/PagesPersistenceModel.ts` → `api/window.ts` | `appWindow.isEphemeral` (4 places) |
| `api/pages/StartupPageRestore.ts` → `api/window.ts` | `appWindow.isSessionMode` (1 place) |

`api/window.ts` → `window-screen.ts` → `api/pages.ts`, `window-recording.ts` → `api/pages.ts`, and the capability
client and dispatcher → `api/pages.ts` stay. They are correct downward uses. They close a cycle only through the edges above.

### Cuts and their effect (simulated on the graph)

| Cuts applied | Group sizes |
|---|---|
| none | 30, 6, 2 |
| 1 (text host) | 23, 6, 2 |
| 1, 2 (capability index) | 8, 6, 2 |
| 1, 2, 3 (window identity) | 6, 2 |
| 1, 2, 3, 4 (pipe factory) | 6 |
| 1, 2, 3, 4, 5 (MCP status) | none |

Cuts 1, 2 and 3 are all needed for group A. Cut 1 alone leaves 23, cut 2 alone 20, cut 3 alone 25.

### `app.window.screen` and recording

- `WindowScreen` users: scripts (`app.window.screen`; an agent gets a guarded instance from
  `scripting/api-wrapper/AgentWindowView.ts`), the AiVision registration
  (`scripting/ai-vision/namespaces/index.ts`), and `call` paths `window.screen.*`, which main forwards to the renderer.
  Main has no import of it. UI tests reach it only through `call`.
- `windowRecording` users: `AppHeaderView`, `HeaderStatusIndicatorsView`, `RecordingControlsView`,
  `api/internal/save-window-state.ts`, `editors/video/VideoEditor.ts`, `window-screen.ts`.
- `Window` keeps `readonly screen = new WindowScreen()`. The public names, the time it exists, `window.d.ts` and the
  AiVision registration do not change. No startup attach is needed: after cut 3 nothing under `api/pages` imports
  `api/window`.
- Why the order comment in `ScriptContext.ts` exists: if `AppWrapper` is loaded first, it loads `window-screen`, which
  loads `pages`, which reaches `window.ts`. `window.ts` then runs `new WindowScreen()` before `window-screen` has run.
  Cut 3 removes the way from `pages` to `window.ts`, so the comment goes. The same is true for the comment in
  `window-recording.ts`.

## Implementation plan

Keep the line endings of every edited file.

### Cut 1: the text host asks its page

- [x] New `src/renderer/api/pages/document-pages.ts`: interface `IDocumentPages` and class `DocumentPages`. It owns what
  the window's pages do for a text document. Move `comparablePage` and the body of `openDiskCompare` from
  `save-questions.ts` into it, unchanged except `pages.` → `this.pages.`.

```ts
export interface IDocumentPages {
    show(documentId: string): void;
    writeSession(): Promise<unknown>;
    canCompareWithDisk(document: TextFileModel): boolean;
    openDiskCompare(document: TextFileModel, disk: SourceText): void;
}

export class DocumentPages implements IDocumentPages {
    constructor(private readonly pages: PagesModel) {}
    show(documentId: string): void { this.pages.navigation.showPage(documentId); }
    writeSession(): Promise<unknown> { return this.pages.persistence.writeState(); }
    canCompareWithDisk(document: TextFileModel): boolean { return !!this.comparablePage(document); }
    // openDiskCompare, private comparablePage
}
```

  `PagesModel`, `TextFileModel` and `SourceText` are `import type`.
- [x] `api/pages/IPageHost.ts`: add `readonly documentPages?: IDocumentPages;` with a one-line comment: set by
  `PagesModel.attachPage`.
- [x] `api/pages/PageModel.ts`: add `documentPages?: IDocumentPages;` next to `onClose`.
- [x] `api/pages/PagesModel.ts`: `readonly documentPages: DocumentPages`, created in the constructor;
  `attachPage` sets `page.documentPages = this.documentPages;`. `detachPage` does not clear it: every method looks the
  page up in the collection, as today.
- [x] `save-questions.ts`: keep `askSaveProblem`; delete `comparablePage`, `openDiskCompare` and the imports that only
  they use (`pages`, `canGroupLocked`, `pageSessionPrivacy`, `PageModel`, `EditorId`, `EditorView`).

```ts
// before
if (model.page) pages.navigation.showPage(model.id);
if (comparable && comparablePage(model)) {
// after
model.page?.documentPages?.show(model.id);
if (comparable && model.page?.documentPages?.canCompareWithDisk(model)) {
```

- [x] `SourceSync.ts`:

```ts
// before
await pages.persistence.writeState().catch((): void => undefined);
openDiskCompare(this.model, problem.disk);
// after
const documentPages = this.model.page?.documentPages; // before the draft flush
await documentPages?.writeSession().catch((): void => undefined);
this.model.page?.documentPages?.openDiskCompare(this.model, problem.disk);
```

- [x] `TextFileActionsModel.ts`:

```ts
// before
pages.navigation.showPage(this.model.state.get().id);
// after
this.model.page?.documentPages?.show(this.model.state.get().id);
```

Keep the argument as the document id (`findPage` matches page ids and editor ids).

### Cut 2: the link-handler registry asks the index

- [x] `api/capabilities/capability-index.ts`: `export const capabilityIndex = new CapabilityIndexMirror();` after the class.
- [x] `api/capabilities/CapabilitiesClient.ts`: `private readonly index = capabilityIndex;`. `boardOpenProvider` stays
  (`api/terminal.ts` uses it).
- [x] `api/boards/board-link-handler-registry.ts`:

```ts
// before
import { capabilities } from "../capabilities/CapabilitiesClient";
? capabilities.boardOpenProvider(boardRoot, claim.binding.capability, claim.binding.version)
// after
import { capabilityIndex } from "../capabilities/capability-index";
? capabilityIndex.boardOpenProvider(boardRoot, claim.binding.capability, claim.binding.version)
```

`loadIndex()` stays in the `capabilities` service descriptor, which fills the same instance.

### Cut 3: the window identity is a leaf module

- [x] New `src/renderer/api/window-identity.ts`, the one reader of the two launch arguments:

```ts
import { readBrowserSessionId } from "../../shared/browser-session/session-window-arguments";

const BOARD_ROOT_ARGUMENT = "--persephone-board-root=";
const boardArgument = process.argv.find((argument) => argument.startsWith(BOARD_ROOT_ARGUMENT));
const boardRoot = boardArgument ? decodeURIComponent(boardArgument.slice(BOARD_ROOT_ARGUMENT.length)) : undefined;
const browserSessionId = readBrowserSessionId(process.argv);

/** What kind of window this is, fixed by its launch arguments. */
export const windowIdentity = {
    boardRoot,
    browserSessionId,
    isBoardMode: boardRoot !== undefined,
    isSessionMode: browserSessionId !== undefined,
    /** Windows whose pages are not the user's persisted tab set (board and browser-session windows). */
    isEphemeral: boardRoot !== undefined || browserSessionId !== undefined,
} as const;
```

- [x] `api/window.ts`: delete `_boardRoot`, `_browserSessionId`, their reading in the constructor and the
  `readBrowserSessionId` import. The getters `isBoardMode`, `isSessionMode`, `browserSessionId`, `isEphemeral` and
  `boardRoot` stay and return the `windowIdentity` field.
- [x] `api/menu-bar.ts`, `api/pages/PagesPersistenceModel.ts`, `api/pages/StartupPageRestore.ts`: replace the
  `appWindow` import with `windowIdentity`; `appWindow.isEphemeral` → `windowIdentity.isEphemeral`,
  `appWindow.isSessionMode` → `windowIdentity.isSessionMode`.
- [x] `api/app.ts`: `_isSessionWindow = windowIdentity.isSessionMode;` (the same rule, read in one place).
- [x] `scripting/ScriptContext.ts`: delete the two comment lines above the `script-ui` import. Leave the import order.
- [x] `api/window-recording.ts`:

```ts
// before
// Subscribed per page/editor session, never at module load: this module is reached from `app`
// (app → window → window-screen), so `pages` may not be initialized yet at that point.
// after
// Subscribed per recording session of a page or editor region.
```

### Cut 4: the pipe module builds pipes

- [x] Move `createPipeFromDescriptor` from `content/registry.ts` to `content/ContentPipe.ts`, next to `createPipe`.
  `ContentPipe.ts` imports `createProviderFromDescriptor` and `createTransformerFromDescriptor` from `./registry`, and
  `IPipeDescriptor` already. Delete the `ContentPipe` import (and unused pipe types) in `registry.ts`. No re-export.
- [x] Change the import in `content/resolvers.ts`, `content/rebuild-pipe.ts` (join with its `ContentPipe` import),
  `content/scheme-registry.ts`, `editors/board/model/BoardContentResources.ts`,
  `editors/content-host/TextFileModel.ts`.

The registry still runs its built-in registrations before any pipe is built, because `ContentPipe.ts` imports it.

### Cut 5: the MCP status is passed in

The HTTP server owns its status. `MainMcpNode` gets it where the object tree is made.

- [x] `main/mcp/ai-vision/main-services.ts`: replace the `mcp-http-server` import.

```ts
import type { McpSessionSnapshot } from "../session-snapshots";

/** The public MCP server's state; `mcp-http-server.ts` supplies it. */
export interface McpServerStatus {
    isRunning(): boolean;
    url(): string;
    clientCount(): number;
    sessions(): McpSessionSnapshot[];
}

export class MainMcpNode implements IAiVisible {
    constructor(private readonly server: McpServerStatus) {}
    get running() { return this.server.isRunning(); }
    // url, clientCount, sessions the same way
}

export class MainNode implements IAiVisible {
    readonly mcp: MainMcpNode;
    constructor(readonly windows: WindowsNode, mcpStatus: McpServerStatus) { this.mcp = new MainMcpNode(mcpStatus); }
}
```

- [x] `main-root.ts`: `MainAiRoot(mcpStatus, onGuideRead?)`; `readonly main: MainNode` is set in the constructor.
- [x] `tools/call-tools.ts`: `callTools(ctx, tips, mcpStatus)`.
- [x] `server-factory.ts`: `createMcpServer(tips, mcpStatus)`.
- [x] `mcp-http-server.ts`:

```ts
const mcpStatus: McpServerStatus = {
    isRunning: isMcpHttpServerRunning, url: getMcpUrl,
    clientCount: getMcpClientCount, sessions: getMcpSessionSnapshots,
};
const createServer = (tips: AgentTipsRegistry) => createMcpServer(tips, mcpStatus);
// host: createServer
export function startMcpHttpServerService(dependencies: { statusChanged: () => void }): void {
    statusChanged = dependencies.statusChanged;
    initializePrivateMcpEndpoints({ statusChanged: dependencies.statusChanged, createServer });
}
```

- [x] `private-session-endpoints.ts`: drop the `server-factory` import. `PrivateMcpEndpointStartDependencies` gets
  `createServer: (tips: AgentTipsRegistry) => McpServerInstance`. `initializePrivateMcpEndpoints` stores it; the host
  option is `createServer: (tips) => { if (!createServer) throw new Error("Private MCP endpoint is not initialized"); return createServer(tips); }`.
  The service starts in phase `setup-after-certificate-before-ipc`, before any module service can ask for an endpoint.
- [x] `mcp-session-host.ts`: the comment on `createServer` says: "Injected: the public server builds it with its own
  status, and the private endpoints receive it at start."

### The check

- [x] `scripts/import-cycles-check.mjs`: esbuild removes the types of each file, `vite` `parseSync` lists what is left.
  Strongly connected groups; the shortest cycle of each with file, line and import. No allowlist. It fails on fewer than
  1500 files or 5000 imports, and on a relative specifier that names no file. About 2 seconds for 2100 files.
- [x] `package.json`:
  `"lint": "eslint . && node scripts/describe-tables-check.mjs && node scripts/import-cycles-check.mjs"`,
  and `import-cycles:check`.

One limit: the script reads one file at a time, so `export { SomeType } from "./x"` without `type` counts as an edge.
Write `export type`.

Proof, run on throwaway files that are deleted again:

| Case | Result |
|---|---|
| two files that import values from each other | exit 1 |
| the same with `import type` | exit 0 |
| a class used only as a type | exit 0 |
| lazy `import()` back | exit 0 |
| `export { b } from`, `export * from` | exit 1 |
| `class A extends B` | exit 1 |
| side-effect imports; `import x = require`; a folder `index` file | exit 1 |
| `export type { A } from`; a `.d.ts` with a value import | exit 0 |
| an empty folder; 2 files with `--min-files 1500` | exit 1 |

### Documents

- [x] `doc/architecture/content-pipeline.md`: `createPipeFromDescriptor()` is in `ContentPipe.ts`; the Compare page is in
  `api/pages/document-pages.ts`.
- [x] `doc/architecture/state-management.md`: the pipe registry line.
- [ ] Key files (in the page that US-2521 gives them): window identity; document pages; Compare with the disk version.
- [ ] `doc/architecture/overview.md`, Dependency Rules (US-2524): no runtime import cycle, checked by lint.

## Load order after the cuts

With no cycle, every module runs after all modules it imports, from whichever module the graph is entered. So
"used before initialization" through imports cannot happen. Side effects at load (`new PagesModel()`, `new Window()`,
provider registrations, `registerAiVisionFor`) each use only what their module imports.

- `pages` and `appWindow` are still created in the `services` startup phase, by the `window` and `capabilities` service
  loads.
- `CapabilitiesClient` is no longer loaded by the custom editor registry. Its service descriptor loads it, before the
  `before-pages` phase.
- The check cannot see a dependency without an import (a global, an event sent before someone subscribes). None of the
  cuts adds one.
- The proof for the bundle is the built app (`--prod`) at the end of the epic.

## Concerns

None open. A text document reaches the pages only through `model.page`:

- A host gets its page when an editor on a page adopts it, and keeps it during an editor switch (the lending editor does
  not clear it, and the new one sets it again on install).
- A page gets `documentPages` in `attachPage`, and `detachPage` does not clear it, so a page that is closing or being
  moved still has it. Every `PageModel` that reaches the window goes through `attachPage`.
- Before `attachPage` the page is not in the collection: `showPage` and Compare did nothing for it, and its session entry
  is not written.
- `page` is null for a host that is not on a page yet, and after its page let it go. Hosts that never have a page set
  `skipSave`, so no draft is pending for them. `secureDraft` takes `documentPages` before it waits for the draft.
- `BrowserPanelHost` (bookmarks) is the other `IPageHost`. Its document has `skipSave`, and it has no `documentPages`:
  no tab to show and nothing to compare with, as for a page outside the collection.

## Acceptance criteria

- [x] `node scripts/import-cycles-check.mjs` exits 0 with no allowlist, and `npm run lint` runs it.
- [ ] `npm run typecheck` and `npm run lint` pass.
- [x] No new `await import()`, no wrapper module.
- [ ] The smoke list passes in the dev app; the built app starts at the end of the epic.

## Smoke list (dev app, throwaway files)

Restart the dev app for the main-process changes.

1. Start: the session is restored.
2. Edit a file, change it on disk, save: the question appears; Compare opens the grouped disk page.
3. Close a modified tab: the tab is shown, the question appears.
4. Lock or unlock an encrypted throwaway file, or restart with an unsaved draft of a file in an archive: text is correct.
5. Menu Bar opens and closes. A board window has no Menu Bar and does not change the saved session.
6. `call`: `window.screen.snapshot()`, `window.screen.recording.state`, `main.mcp.clientCount`, `main.mcp.sessions`.
7. Record the page for a few seconds and stop: the player opens.
8. A script that reads `app.window.screen` runs.
9. A board with a link handler: its link opens the board.

## UI tests that cover this (not run now)

`core/documents/` (save-reload, drafts, encryption, navigation-order), `editors/compare/`, `core/session/`,
`core/startup/`, `core/mcp/`, `capabilities/recording/`, `boards/extensions/link-handlers`, `boards/window-reload/`,
`shell/tabs/page-transfer`. No test is added: the check in lint guards the structure.

## No changes needed

`api/window-screen.ts`, `api/types/window.d.ts`, `scripting/ai-vision/namespaces/`, `AgentWindowView.ts`,
`api/app-service-registry.ts`, `api/app-startup.ts`, `editors/content-host/TextFileModel.ts` (except the one import),
`main/main-services.ts`, `vite.renderer.config.ts`, `scripts/build-prod.mjs`.

## Files

| File | Change | Cut |
|---|---|---|
| `scripts/import-cycles-check.mjs` | new (written) | check |
| `package.json` | lint scripts | check |
| `doc/tasks/backlog.md`, `doc/architecture/state-management.md` | backlog line removed; pipe registry line | check, 4 |
| `src/renderer/api/pages/document-pages.ts` | new | 1 |
| `src/renderer/api/pages/IPageHost.ts`, `PageModel.ts`, `PagesModel.ts` | `documentPages` | 1 |
| `src/renderer/editors/content-host/save-questions.ts`, `SourceSync.ts`, `TextFileActionsModel.ts` | use `model.page` | 1 |
| `src/renderer/api/capabilities/capability-index.ts`, `CapabilitiesClient.ts` | shared instance | 2 |
| `src/renderer/api/boards/board-link-handler-registry.ts` | use the index | 2 |
| `src/renderer/api/window-identity.ts` | new | 3 |
| `src/renderer/api/window.ts`, `menu-bar.ts`, `app.ts` | use the identity | 3 |
| `src/renderer/api/pages/PagesPersistenceModel.ts`, `StartupPageRestore.ts` | use the identity | 3 |
| `src/renderer/scripting/ScriptContext.ts`, `src/renderer/api/window-recording.ts` | comments | 3 |
| `src/renderer/content/ContentPipe.ts`, `registry.ts` | move the factory | 4 |
| `src/renderer/content/resolvers.ts`, `rebuild-pipe.ts`, `scheme-registry.ts`, `src/renderer/editors/board/model/BoardContentResources.ts`, `src/renderer/editors/content-host/TextFileModel.ts` | import path | 4 |
| `src/main/mcp-http-server.ts`, `src/main/mcp/server-factory.ts`, `tools/call-tools.ts`, `ai-vision/main-root.ts`, `ai-vision/main-services.ts`, `private-session-endpoints.ts`, `mcp-session-host.ts` | status passed in | 5 |
