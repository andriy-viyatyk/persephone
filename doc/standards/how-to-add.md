# How to add X

One file checklist per common request. Files are in the order you touch them. Paths are under `src/` unless they start
with another folder.

What a forgotten step does: **lint** (`npm run lint` fails), **compile** (`npm run typecheck` fails), **SILENT**
(no check fails; you find it only by using the feature). Check the SILENT steps by hand.

## A setting with a checkbox

Example: `browser-windows-sso`

1. `renderer/api/settings/settings-schema.ts`: entry in `SETTINGS_SCHEMA` (`default`, `comment`, optional `normalize`). **SILENT: any key is accepted without it.**
2. `renderer/editors/settings/settings-catalog.ts`: row `{ key, label, purpose }` in `SETTINGS_CATALOG`. **SILENT: agents do not see the setting.**
3. The section view in `renderer/editors/settings/sections/` (small sections share `SettingsSections.ts`): `CheckboxField` with `appSettingsStore`. **SILENT: no checkbox.**
4. New section only: `SETTINGS_SECTION_HEADER_METADATA` and `SECTION_VIEW_FACTORIES` (`SettingsView.ts`), or opening Settings throws.
5. `shared/i18n/en/settings.ts`: label and help text ([A language message](#a-language-message)). Literal text: lint.
6. Main or a service must react: row in `renderer/api/settings/settings-effects.ts` (`watch`, `applyImmediately`). **SILENT: applied late or never.**
7. The effect runs in every window, so main must accept repeated calls. **SILENT.**
8. `assets/guides/screens/settings.md`, `assets/guides/scripting/api/settings.md`. **SILENT.**

## An `app.*` namespace

Example: `app.languages`

1. `renderer/api/types/<name>.d.ts`: the interface. `types/app.d.ts`: the member on `IApp`.
2. `renderer/api/<name>.ts`, or in its subsystem folder of `renderer/api/`: the implementation.
3. `renderer/api/app-service-registry.ts`: `defineService({ key, load, initialize? })`. Missing: compile. `app` and scripts need no other edit.
4. `renderer/scripting/ai-vision/namespaces/<name>.ts`: `describeX` and its rows.
5. `namespaces/index.ts`: `registerAiVisionFor`. **SILENT.**
6. `ai-vision/root.ts`: row in `ROOT_MEMBERS` and getter on `AiRoot`. **SILENT: agents cannot reach it.**
7. `scripts/describe-tables-check.mjs`: pair in `NAMESPACE_PAIRS`. Missing for a new namespace file: lint.
8. Commit the `assets/editor-types/` copy (dev and build write it). **SILENT.**
9. `assets/guides/scripting/api/<name>.md`. **SILENT.**
10. A feature that can be off returns `{ ok: false, error }`, never success (`NOT_RUN` in `renderer/api/git.ts`). **SILENT.**

## A member of an `app.*` namespace

Example: `app.window.keepScreenAwake`

1. `renderer/api/types/window.d.ts`: declare the member on the interface.
2. `renderer/api/window/window.ts`: implement it. A class that `implements` the interface: compile.
3. `renderer/scripting/ai-vision/namespaces/window.ts`: row in `WINDOW_MEMBERS`. Missing row: lint.
4. A destructive member gets a `caution` on its row. **SILENT.**
5. A member that waits or carries secrets: see the call-policy step of [A script facade member](#a-script-facade-member).
6. Commit the `assets/editor-types/` copy and add the line in `assets/guides/scripting/api/`. **SILENT.**

## An IPC method (renderer to main)

Example: `setKeepScreenAwake`

1. `ipc/contracts/<domain>.ts`: signature on the `XxxApi` interface.
2. `ipc/main/<domain>-handlers.ts`: handler in `bindDomain<XxxApi>`; the first argument is the event. Missing: compile.
3. New domain: add `XxxApi` to `Api` in `ipc/api-types.ts`. Missing: compile at the call.
4. New domain: add `initXxxHandlers` to the list in `ipc/main/controller.ts`. **SILENT: every call times out.**
5. Call `api.name()` from the renderer. The proxy and the preload types need no edit.
6. The default deadline is 30 s. A call with no bound goes into `xxxTimeoutExemptions`. **SILENT: fails only on a slow run.**
7. New domain: spread its exemption object in `ipc/renderer/api.ts`. **SILENT, same as above.**
8. Every app window may call it. Restrict with a sender `policy` in `bindDomain` (`main/ipc/ipc-sender-policies.ts`). **SILENT.**

## An event from main

Example: `eKeepScreenAwakeChanged`

1. `ipc/contracts/<domain>.ts`: `eName: EventObject<Payload>` on `XxxEvents`.
2. New domain: add `XxxEvents` to `EventApi` in `ipc/api-types.ts`. Missing: compile at the send.
3. Send from main. `openWindows.send` reaches **every** window. **SILENT: one toast per window.**
4. One window: `openWindows.findByWindow(...)?.send` (`ipc/main/renderer-events.ts`).
5. Private data goes only to the window that owns it (`notify` in `main/downloads/download-service.ts`). **SILENT.**
6. Subscribe with `rendererEvents.eName.subscribe` in an owner that is started (`app-startup.ts`). **SILENT.**
7. Read the current state once after you subscribe (`KeepScreenAwakeModel.init`). **SILENT: stale until the next event.**

## A context-menu item

Example: `open-terminal-here`

1. Explorer: `getFileMenuItems`, `getFolderMenuItems`, `getBackgroundMenuItems` (`renderer/components/tree-provider/item-menus.ts`).
2. Several selected rows: `components/tree-provider/plural-actions.ts`. **SILENT: single selection only.**
3. Items by href (also the folder page): `linkContextMenu` in `renderer/ui/link-menus/tree-context-menus.ts`. **SILENT.**
4. Gate with `treeActionPolicy`, not with the path. **SILENT.**
5. Page tab of one editor: `onGetMenuItems` of its model (helpers in `editors/shared/editor-menu-items.ts`).
6. Page tab of every page: `handleContextMenu` (`ui/tabs/PageTabView.ts`); visibility rules in `tabMenuAvailability`. **SILENT.**
7. Editor body: `ContextMenuEvent.fromNativeEvent`; Monaco: `addAction`. See [context menus](../architecture/context-menu.md).
8. Give the item an `id` ([UI element contract](../architecture/ui-element-contract.md)). **SILENT.** A literal label: lint.

## A `window.persephone` bridge method

Example: `persephone.openTerminal`

1. `ipc/board-bridge/port-protocol.ts`: request type and `BoardPortMethods` row.
2. `main/board-host/rpc/<slice>.ts`: handler; validate the input. A new slice is merged in `rpc/table.ts`. Missing: compile.
3. Set `permission` and `liveFrameOnly` on the handler. **SILENT: every board may call it.**
4. A resource it creates registers its disposal with `BoardConnectionScope` or `BoardOwnerScope`. **SILENT: leak.**
5. `board-shim/<area>-api.ts`: the method. New area: add its factory to `composeApi` in `board-shim.ts`. **SILENT: not on `window.persephone`.**
6. Work in the host window uses `BoardToHostRequests` and `board-host-router.ts` instead (`page.setTitle`). Missing: compile.
7. `shared/board-bridge-version.ts`: bump `BOARD_BRIDGE_VERSION` and add a history line. **SILENT.**
8. `assets/guides/agents/boards/`: `bridge.md`, `bridge-versions.md`, `permissions.md`. **SILENT.**
9. A bundled board that uses it raises `minBridgeVersion` in its manifest. **SILENT.**

## A board permission flag

Example: `computerAudio`

1. `shared/board/board-permissions.ts`: field of `BoardPermissionFlags` and its normalization. Missing defaults elsewhere (`NO_FLAGS` in `board-grant.ts`, the text in `renderer/api/boards/board-permission-copy.ts`): compile.
2. `shared/board/board-grant.ts` `allows`: decide what a legacy board gets. **SILENT: a legacy board gets every flag that is not excluded there.**
3. `main/board/board-trust-store.ts`: a stored record without the flag means `false`. **SILENT: a strict check drops the user's existing trust records.**
4. Enforce it where the work is done: `permission` of the bridge handler (type in `ipc/board-bridge/port-protocol.ts`, check in `main/board-host/rpc/dispatch.ts`) or `boardTrustService.allows`. **SILENT.**
5. `renderer/api/boards/board-manifest-io.ts`: `false` in the manifest of a new board. **SILENT.**
6. `assets/guides/boards/trust-and-permissions.md`, `assets/guides/agents/boards/permissions.md`. **SILENT.**

## A capability method that main provides

Example: `sessions` of `terminal@1`. A new provider: [Add a main-owned provider](../architecture/capabilities.md#add-a-main-owned-provider).

1. `shared/platform-capabilities.ts`: method row (`kind`, `summary`, `args`, `timeoutMs`, `agent`). A missing field: compile.
2. `timeoutMs` is the wait limit; `agent: false` hides the method from agents. Wrong value: **SILENT.**
3. The service (`main/terminal/terminal-service.ts`): dispatch in `call` or `openChannel`, after `authorize`. **SILENT until called.**
4. `board-shim/capability-api.ts`: the board convenience method, if any. **SILENT.**
5. `shared/board-bridge-version.ts`: bump and history line. **SILENT.**

## A dialog

See [Adding a dialog](component-guide.md#adding-a-dialog).

## An editor

See the checklist table of the [editor guide](editor-guide.md#checklist).

## A language message

Example: `shell.openTerminalHere`

1. `shared/i18n/en/<area>.ts`: the entry. New area: add it to `englishEntryCatalogs` in `en/index.ts`.
2. Use `t("area.name", params)`: `{name}` placeholders, a plural object for counts. Unknown key: compile.
3. Every pack in `assets/languages/`: the translation and its `source` hash (`hashEnglishMessage`). **SILENT in lint; run `npm run i18n:check`.**
4. Changed English text: translate again and refresh the hash. **SILENT in lint.**
5. Agent-facing text stays English ([localization](localization.md#english-text-for-agents-and-durable-developer-surfaces)). **SILENT.**

## A script facade member

Example: `setAnnotationTool` of `image-view`

1. The editor model owns the behavior.
2. `renderer/scripting/api-wrapper/<Name>EditorFacade.ts`: a real getter or method that forwards to the model, not `provide`. On a private page, a member that reads it asks `page-caller-access.ts` first. **SILENT.**
3. Same file: descriptor row. Missing row: lint.
4. `renderer/api/types/<name>-editor.d.ts`: the member. Missing for a visible row: lint. Commit the `assets/editor-types/` copy. **SILENT.**
5. Waits or secrets (`browser`, `board`, `screen`): `CALL_MEMBER_POLICY` in `shared/ai-vision-call-policy.ts`, and `callWaitPolicy` or `callSensitivePolicy` on the row. **SILENT if both are missing;** one alone: lint.
6. `assets/guides/scripting/api/page-editor-facades.md`. **SILENT.**
7. A new facade: see [An editor](#an-editor).

## A UI test

Example: `integration-test/tests/shell/keep-screen-awake/keep-screen-awake.test.mjs`

1. `integration-test/tests/<area>/<module>/<feature>.test.mjs`. **SILENT: another name never runs.**
2. Import `test` from `../../../lib/context.mjs` and export a descriptor or an array.
3. Select by `data-name`; make files with `ctx.fixture()`; add `requires: ["launch"]` for restarts. See the [test README](../../integration-test/README.md).
4. Run the new test alone: `npm run test:ui -- --area <folder> --test "<name part>"`. Read "0 skipped" and record the result.
5. The rule: [Smoke test, not UI tests](../agents-common.md#smoke-test-not-ui-tests).
