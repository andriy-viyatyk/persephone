# US-2523: "Add X" recipes and a correct editor guide

Part of [EPIC-267](../../epics/EPIC-267.md). Findings NAV-3 and the guide half of EDC-5.

## Goal

A new page [`doc/standards/how-to-add.md`](../../standards/how-to-add.md) with one file checklist per common request, and a
[`doc/standards/editor-guide.md`](../../standards/editor-guide.md) that matches the code. Documentation only.

## Background

- `doc/agents-common.md` already has the row that points at `how-to-add.md` (added by the epic owner). The page does not exist yet.
- US-2524 writes "Add a main-owned provider" in `doc/architecture/capabilities.md`. Its task document lists the steps for a new
  provider, so the recipe here covers only a new **method** and links there.
- US-2522 writes the dialog how-to as "Adding a dialog" in `doc/standards/component-guide.md`.
- Code half of EDC-5 (facts on the `EDITORS` row, a lint check for facade ids) is out of scope.

### Facts of the findings that are no longer true

| Finding says | Code today |
|---|---|
| A new namespace needs `AppWrapper.ts` | `AppWrapper.ts` and `app.ts` loop over `appServiceDescriptors`; no edit |
| `app.git` returns `{ ok: true }` when Git is off | `api/git.ts` returns `NOT_RUN` (`{ ok: false, error }`); `app.git` is not a script namespace |
| `eDownloadCompleted` goes to every window | `download-service.ts` `notify` broadcasts only non-private downloads |

## Implementation plan

- [x] 1. Write `doc/standards/how-to-add.md`: a short legend (**lint** / **compile** / **SILENT**), then the recipes below,
      8-12 lines each, files in the order they are touched. Paths from `src/`.
- [x] 2. Rewrite the wrong parts of `doc/standards/editor-guide.md` (table "Editor guide corrections").
- [x] 3. Check that every path and symbol of both pages exists (script in the scratchpad) and that relative links resolve.
- [x] 4. Re-read the two anchors of other tasks (capabilities, dialog) and use the headings that exist then.
- [x] 5. `npm run lint`; `git diff --stat` for line endings.

## Recipes and evidence

Each statement is followed by the file and symbol that proves it. All paths are under `src/` unless they start with another folder.

### R1. A setting with a checkbox

Example: `browser-windows-sso` (commit `698ba35af`: `renderer/api/settings.ts`, `editors/settings/sections/BrowserProfilesSection.ts`,
`settings-catalog.ts`, `ipc/*`, `main/windows-sso.ts`, `assets/guides/screens/settings.md`, `scripting/api/settings.md`;
today also `settings-schema.ts`, `settings-effects.ts`).

| Statement | Proof | If forgotten |
|---|---|---|
| Entry with `default`, `comment` (optional `options`, `normalize`) | `renderer/api/settings-schema.ts` `SETTINGS_SCHEMA`; `settings-file.ts` `parseSettingsFile` runs `normalize` | SILENT: `settings.get<T>(key: string)` overload in `api/settings.ts` and `CheckboxField.id: string` accept any key |
| Catalog row `{ key, label, purpose }` | `editors/settings/settings-catalog.ts` `SETTINGS_CATALOG`, read by `ai-vision/namespaces/settings.ts` | SILENT: agents do not see it |
| `CheckboxField` with `appSettingsStore` | `sections/BrowserProfilesSection.ts`, `sections/WindowBehaviorSection.ts` | SILENT |
| New section: catalog section, `SETTINGS_SECTION_HEADER_METADATA`, `SECTION_VIEW_FACTORIES` | `createSettingsSectionDescriptors` throws; `SettingsView.ts` | error when Settings opens |
| Label and help text | `shared/i18n/en/settings.ts`, R11 | literal text: lint `no-hardcoded-ui-strings` |
| A setting that acts in main or a service | `api/settings-effects.ts` row with `watch` and `applyImmediately` | SILENT: applies only after restart or never |
| Effects run in every window (the file is watched per window), so the main side must accept repeats | `app-startup.ts` calls `startSettingsEffects` per renderer; `settings.ts` `applyFileValue` | SILENT |
| Guides | `assets/guides/screens/settings.md`, `assets/guides/scripting/api/settings.md` | SILENT |

### R2. An `app.*` namespace

Example: `app.languages` (commit `8702291a8`: `api/languages.ts`, `api/types/languages.d.ts`, `api/types/app.d.ts`,
`api/app-service-registry.ts`, `ai-vision/namespaces/languages.ts`, `namespaces/index.ts`, `ai-vision/root.ts`,
`assets/editor-types/languages.d.ts`, `app.d.ts`, `_imports.txt`, `assets/guides/agents/languages.md`).

| Statement | Proof | If forgotten |
|---|---|---|
| Interface in `api/types/<name>.d.ts`; member on `IApp` | `api/types/languages.d.ts`, `app.d.ts` `readonly languages` | compile (registry key is `keyof IApp`) |
| Implementation in `api/<name>.ts` | `api/languages.ts` | compile |
| `defineService({ key, load, initialize? })` | `app-service-registry.ts` `_AllAppServicesRegistered` | compile |
| Scripts get it without an edit in `AppWrapper.ts` or `app.ts` | both loop over `appServiceDescriptors` | - |
| `describeX` and `registerAiVisionFor` | `ai-vision/namespaces/<name>.ts`, `namespaces/index.ts` | SILENT for the registration |
| Root row and getter | `ai-vision/root.ts` `ROOT_MEMBERS`, `AiRoot` getter (no script reads `root.ts`) | SILENT: agents cannot reach it |
| Pair in `NAMESPACE_PAIRS` | `scripts/describe-tables-check.mjs` | lint (a namespace file without a pair fails) |
| `assets/editor-types/` copy is committed | `vite.renderer.config.ts` `editorTypesPlugin` copies on dev/build | SILENT |
| Guide page under `assets/guides/scripting/api/` | `app.md`, `guides:check` | SILENT |
| A feature that can be off returns `{ ok: false, error }`, not success | `api/git.ts` `NOT_RUN` | SILENT |

### R3. A member of an `app.*` namespace

Example: `app.window.keepScreenAwake` (commit `34c5607f6`: `api/types/window.d.ts`, `api/window.ts`,
`ai-vision/namespaces/window.ts`, `assets/editor-types/window.d.ts`, `assets/guides/scripting/api/window.md`).

| Statement | Proof | If forgotten |
|---|---|---|
| Declare in the `.d.ts` | `IWindow.keepScreenAwake` | compile when the class `implements` it |
| Implement | `Window implements IWindow`, getter in `api/window.ts` | compile |
| Descriptor row, `caution` for destructive ones | `WINDOW_MEMBERS` | lint (`describe-tables-check`); `caution` SILENT |
| Commit the `editor-types` copy and the guide line | as R2 | SILENT |

### R4. An IPC method (renderer to main)

Example: `setKeepScreenAwake` (commit `34c5607f6`: `ipc/contracts/window.ts`, `ipc/main/window-handlers.ts`,
`main/keep-screen-awake.ts`, `main/main-services.ts`, `renderer/api/keep-screen-awake.ts`).

| Statement | Proof | If forgotten |
|---|---|---|
| Signature on the domain's `XxxApi` | `ipc/contracts/window.ts` `WindowApi`; `ipc/api-types.ts` `Api` | - |
| Handler in `bindDomain<XxxApi>`, first argument is the event | `ipc/main/window-handlers.ts`; `MainHandlers<XApi>` requires every key | compile |
| Call `api.name()`; no preload or proxy edit | `ipc/renderer/api.ts` proxy; `ipc/preload-channels.ts` derives from `keyof Api` | - |
| New domain: `Api` union, `initXxxHandlers` in the list | `ipc/api-types.ts`, `ipc/main/controller.ts` | union: compile; list: SILENT, calls time out |
| Default deadline 30 s; an unbounded call needs an entry in `xxxTimeoutExemptions`, and a new domain's object must be spread | `IPC_TUNING.defaultTimeoutMs`, `timeoutExemptions` in `ipc/renderer/api.ts`; `windowTimeoutExemptions` | SILENT until a slow run fails |
| Any app window may call; restrict with `bindDomain(handlers, { name: { policy } })` | `endpoint-registry.ts`, `main/ipc-sender-policies.ts` `requireNormalWindow` | SILENT |

### R5. An event from main

Example: `eKeepScreenAwakeChanged` (same commit and files as R4).

| Statement | Proof | If forgotten |
|---|---|---|
| `eName: EventObject<Payload>` on `XxxEvents`; new domain: `EventApi` union | `contracts/window.ts`, `api-types.ts` | compile at send |
| `openWindows.send` reaches **every** window | `open-windows.ts` `send` | SILENT: repeated toasts |
| One window: `openWindows.findByWindow(BrowserWindow.fromWebContents(event.sender))?.send` | `ipc/main/renderer-events.ts` | - |
| Private data goes to its owner window only | `download-service.ts` `notify` | SILENT |
| Subscribe with `rendererEvents.eName.subscribe` in an owner that is started | `api/keep-screen-awake.ts` `init`, `app-startup.ts` entry `keep-screen-awake-state` | SILENT |
| Read the current state once after subscribing | `KeepScreenAwakeModel.init` | SILENT |

### R6. A context-menu item

Example: `open-terminal-here` (commit `554a0e2a6`; `components/tree-provider/item-menus.ts` `getFolderMenuItems`,
`api/terminal.ts`, `shared/i18n/en/shell.ts`).

| Statement | Proof | If forgotten |
|---|---|---|
| Explorer file, folder, background: `item-menus.ts`; many rows: `plural-actions.ts` | `getFileMenuItems`, `getFolderMenuItems`, `getBackgroundMenuItems` | SILENT: single menu only |
| Items by href, also in the folder page | `ui/link-menus/tree-context-menus.ts` (`linkContextMenu`) | SILENT |
| Gate with the provider policy, not the path | `treeActionPolicy` | SILENT |
| Page tab, per editor: `onGetMenuItems` | `EditorModel.onGetMenuItems`, `editors/shared/editor-menu-items.ts` | SILENT |
| Page tab, every page: `handleContextMenu`; its rules in `tabMenuAvailability` (locked board pages show editor items only) | `ui/tabs/PageTabView.ts`, `api/pages/page-tab-state.ts` | SILENT |
| Editor body: `ContextMenuEvent.fromNativeEvent(event, kind)`; Monaco: `addAction` | `editors/markdown/MarkdownBlockView.ts`, `editors/monaco/MonacoBodyView.ts`; `doc/architecture/context-menu.md` | SILENT |
| Give the item an `id`, a `t()` label | `doc/architecture/ui-element-contract.md`, R11 | SILENT |

### R7. A `window.persephone` bridge method

Example: `persephone.openTerminal` (bridge 1.73.0: `ipc/board-bridge/port-protocol.ts`, `main/board-host/rpc/terminal.ts`,
`rpc/table.ts`, `board-shim/terminal-api.ts`, `board-shim.ts`, `shared/board-bridge-version.ts`,
`assets/guides/agents/boards/bridge.md`, `bridge-versions.md`, `permissions.md`).

| Statement | Proof | If forgotten |
|---|---|---|
| Request type and `BoardPortMethods` row | `port-protocol.ts` `openTerminal` | compile |
| Handler with `permission`, `liveFrameOnly`; validate the input | `rpc/terminal.ts` `createTerminalHandlers` | permission: SILENT (open to every board) |
| New slice: merge in `createBoardRpcHandlers` | `rpc/table.ts` `satisfies BoardRpcHandlerTable` | compile |
| Method in the shim; new area: factory and `composeApi` | `board-shim/terminal-api.ts`, `board-shim.ts` | SILENT: not on `window.persephone` |
| Host-window work uses the frame protocol: `BoardToHostRequests` + `board-host-router.ts` | example `page.setTitle` | compile |
| Bump `BOARD_BRIDGE_VERSION` and add a history line | `shared/board-bridge-version.ts`; guardrail 6 | SILENT |
| Guides, with the `minBridgeVersion` to declare | `bridge.md`, `bridge-versions.md`, `permissions.md` | SILENT |

### R8. A capability method that main provides

Example: `sessions` of `terminal@1` (`shared/platform-capabilities.ts` `PLATFORM_TERMINAL_METHODS`,
`main/terminal-service.ts` `call`, bridge 1.72.0). A new provider: link to
`capabilities.md#add-a-main-owned-provider`.

| Statement | Proof | If forgotten |
|---|---|---|
| Method row: `kind`, `summary`, `args`, `returns`, `timeoutMs` (the wait limit), `agent`, `resumable` | `CapabilityMethod` in `shared/capability-contract.ts` | compile |
| `agent: true` exposes it to agents | `capability-router.ts` (`method.agent` checks) | SILENT |
| Dispatch in the service's `call` or `openChannel`, after its `authorize` | `terminal-service.ts`: `Unknown terminal method.`; `TerminalBackend` only forwards | SILENT until called |
| Board convenience API, if any | `board-shim/capability-api.ts` | SILENT |
| Version history line | `board-bridge-version.ts` (1.72.0, 1.78.0) | SILENT |

### R9. A dialog

Link only: `component-guide.md#adding-a-dialog` (heading and file from the US-2522 task document).

### R10. An editor

Link only: `editor-guide.md` (its checklist table).

### R11. A language message

Example: `shell.openTerminalHere` (`shared/i18n/en/shell.ts`, `assets/languages/de.lang.json` entry and hash).

| Statement | Proof | If forgotten |
|---|---|---|
| Entry in the area file; new area: `englishEntryCatalogs` | `en/shell.ts`, `en/index.ts` `MessageKey` | compile |
| `t("area.name", params)`; `{name}` placeholders, plural object for counts | `shared/i18n/t.ts`, `doc/standards/localization.md` | literal: lint |
| Every pack in `assets/languages/` with its `source` hash | `hashEnglishMessage` | SILENT in lint: only `npm run i18n:check` |
| Changed English text: refresh the hash | same | SILENT (stale) |
| Agent-facing text stays English | `localization.md` "English text for agents" | SILENT |

### R12. A script facade member

Example: `setAnnotationTool` of `image-view` (commit `7e1183878`: `ImageEditorFacade.ts`, `api/types/image-editor.d.ts`,
`assets/editor-types/image-editor.d.ts`, `assets/guides/scripting/api/page-editor-facades.md`, `whats-new.md`).

| Statement | Proof | If forgotten |
|---|---|---|
| Model owns the behaviour, the facade forwards | `ImageEditorFacade.setAnnotationTool` -> `editor.annotations.setTool` | - |
| Descriptor row | `IMAGE_EDITOR_MEMBERS` | lint |
| `.d.ts` member and the `editor-types` copy | facades do not `implements` the interface | SILENT |
| A member that waits or carries secrets (`browser`, `board`, `screen` hosts): `CALL_MEMBER_POLICY` + `callWaitPolicy` / `callSensitivePolicy` on the row | `shared/ai-vision-call-policy.ts`; guardrail 10 | SILENT when both are missing; a half step is lint |
| Guide | `page-editor-facades.md` | SILENT |
| A new facade: see the editor guide | R10 | - |

### R13. A UI test

Example: `integration-test/tests/shell/keep-screen-awake/keep-screen-awake.test.mjs`.

| Statement | Proof | If forgotten |
|---|---|---|
| `tests/<area>/<module>/<feature>.test.mjs`, discovered by the name | `integration-test/README.md` "Test layout and context" | SILENT: never runs |
| `import { test } from "../../../lib/context.mjs"`, export a descriptor or array | same | error |
| Select by `data-name`; `ctx.fixture()` for files; `requires: ["launch"]` for restarts | same; `ui-element-contract.md` | - |
| Run the new test alone and read "0 skipped"; record the result | `agents-common.md` "Smoke test, not UI tests" | SILENT: a skipped test proves nothing |

## Editor guide corrections

Checked statement by statement.

| Guide says | Code | Change |
|---|---|---|
| Non-text example: `getDescriptor(): HostDescriptor`, `type: "myType"`, `TOneState`, `editorId = "my-editor"` | `EditorModel.getRestoreData(): EditorDescriptor`; state is `IEditorState` without `type`; modules use `TComponentState` | New example shaped like `ImageEditor` |
| "Default states carry `id: ""`, never generate an id in the module" | True for text-host editors; `image`, `video`, `archive`, `category` default factories call `crypto.randomUUID()` | Say which |
| Row has `name: "My Editor"`; option table has `name` | `EditorRow.nameKey: MessageKey`; also `mcpHint`, `folderIcon`, `sessionOnly` | Fix |
| `editor-ids.ts` derives constants from the union | Hand-written `EditorId` object, `satisfies Record<string, EditorView>` | Fix |
| Facade: "factory map in `PageWrapper.ts`" | `registerEditorFacade` in `api-wrapper/register-editor-facades.ts` | Fix; add `IFacadeEditorId` and `IEditorFacade` of `api/types/page.d.ts` |
| Matcher `content` has a named tier | `content?(): boolean`; tier is `CONTENT_DETECTED` (60) | Fix |
| Tiers: `50` for board editors; no `25` | `FILE_DIFF_HOST` 25, `MONACO_HOST` 50; board priority is its manifest number | Rewrite the list from `editor-matchers.ts` |
| PDF editor exists ("Image, PDF...") | No PDF editor | Remove |
| Image editor is a "read-only image viewer" | It has annotations, `modified` and save (`ImageEditor.ts`) | Fix |
| Secondary views register in `secondary-view-registry.ts` | `secondaryViewRegistry.register(...)` calls are in `register-editors.ts` | Fix |
| A standalone editor's `newEditorModel` is only for path-derived state | Without it a file open wraps a text host, and `wrapContentHost` throws "does not wrap a text host" | Say so |
| No word on traits | `editors/base/editor-traits.ts` | One line each, below |
| Missing places | 12-row table below | Checklist table |

Verified as correct and kept (shortened): the decision tree, `TextHostEditorModel` hooks, `onHostAttached` paths, the switch
order in `host-transfer.ts`, the failed-load rule (`restoreOpenedEditor`), the view shapes (`PageToolbarView`,
`EditorStatusBarView`, `TextEditorPageView`, `overflowVisible` in the video toolbar), Monaco host rules, matcher axes and
`QUERY_RULES`, the board `editorPriority` rule (`EditorCatalog.resolve` uses `>`).

### Trait lines

| Trait | Line for the guide | Who adds / reads |
|---|---|---|
| `TEXT_NAVIGATION_TRAIT` | go to a line, highlight text, focus | Monaco / `api/pages/open-request.ts`, `TextEditorFacade` |
| `FRAGMENT_NAV_TRAIT` | scroll to a `#anchor` of the opened link | Markdown / `open-request.ts` |
| `REOPEN_TRAIT` | the open file is opened again: take the new pipe (return true) | Video / `PagesLifecycleModel` |
| `TEXT_SELECTION_TRAIT` | selected text for "run script" and `page.editor` | Monaco / `TextChromeView`, `run-page-script.ts` |
| `FRESH_EMPTY_TRAIT` | an untouched empty page is replaced by the first opened file | Monaco / `PagesModel` |

### The 12-row table against today's code

All 12 rows still exist. `assets/editor-types/` is added to rows 2 and 6.

| # | Place | If forgotten |
|---|---|---|
| 1 | `editors/<name>/` | compile (row `load`) |
| 2 | `EditorView` in `api/types/common.d.ts` + `EditorId` in `shared/editor-ids.ts` | compile (`satisfies`, row `id`) |
| 3 | Row in `editors/register-editors.ts` | SILENT: unknown id at run time |
| 4 | `nameKey` message; every language pack | key: compile; packs: SILENT (`i18n:check`) |
| 5 | `base/editor-matchers.ts`; `SPECIALIZED_JSON_PATTERNS` for a `.json` suffix | SILENT: claims nothing; the JSON grid also offers itself |
| 6 | Facade class, `types/<name>-editor.d.ts`, `types/index.d.ts` | SILENT: `GenericEditorFacade` |
| 7 | `api-wrapper/register-editor-facades.ts` | SILENT: same; missing descriptor rows: lint |
| 8 | `IFacadeEditorId` and `IEditorFacade` in `api/types/page.d.ts` | SILENT: typed as generic |
| 9 | `shared/platform-capabilities.ts` when it serves `content.view` | SILENT |
| 10 | `api/creatable-items.ts`; `DEFAULT_PINNED_EDITORS` | SILENT |
| 11 | `link-editor/EditLinkDialogView.ts` `targetEditorValues` + `links.target*` label | SILENT |
| 12 | Guide pages: own page, `editors/index.md`, `agents/pages.md`, `scripting/api/page-editor-facades.md`; row `guidePath` | SILENT |

## Concerns / Open questions

1. **Two links to headings that do not exist yet** (US-2524 capabilities, US-2522 dialog). The doc check of US-2521 would
   fail on them until those tasks land. Fallback: link the file without an anchor and name the heading in text.
2. R6 and R13 have statements that nothing in the code enforces. They are marked SILENT and not expanded.
3. `how-to-add.md` will be about 9 KB. Recipes keep the table's columns as short lines, not as tables.
4. `editor-guide.md` shrinks: the "Checklist" list is replaced by the 12-row table; Monaco host detail is kept but shortened.

## Acceptance criteria

- `how-to-add.md` has recipes R1-R13, each 8-12 lines or a link, each with `Example:` and the silent steps marked.
- `editor-guide.md` has none of the wrong statements above, the checklist table and the five trait lines, and no React.
- Every path and symbol in both pages exists; relative links resolve (except concern 1 if the other task has not landed).
- `npm run lint` passes. No code file changes.

## Files changed

| File | Change |
|---|---|
| `doc/standards/how-to-add.md` | new |
| `doc/standards/editor-guide.md` | corrected, checklist table, traits |
| `doc/tasks/US-2523-how-to-add/README.md` | this document |

No change: `doc/agents-common.md` (the map row is there), source files, `assets/`.
