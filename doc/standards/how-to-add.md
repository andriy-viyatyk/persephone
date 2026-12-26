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
4. New section only: `SETTINGS_SECTION_HEADER_METADATA` (`settings-catalog.ts`) and `SECTION_VIEW_FACTORIES` (`SettingsView.ts`), or opening Settings throws.
5. `shared/i18n/en/settings.ts`: label and help text ([A language message](#a-language-message)). Literal text: lint.
6. Main or a service must react: row in `renderer/api/settings/settings-effects.ts` (`watch`, `applyImmediately`). **SILENT: applied late or never.**
7. The effect runs in every window, so main must accept repeated calls. **SILENT.**
8. `assets/guides/screens/settings.md`, `assets/guides/scripting/api/settings.md`. **SILENT.**

## An `app.*` namespace

Example: `app.languages`

1. `renderer/api/types/<name>.d.ts`: the interface. `types/app.d.ts`: the member on `IApp`.
2. `renderer/api/<name>.ts`, or in its subsystem folder of `renderer/api/`: the implementation.
3. `renderer/api/app-service-registry.ts`: `defineService({ key, load, initialize? })`. Missing: compile. `app` and scripts need no other edit.
4. `renderer/scripting/ai-vision/namespaces/<name>.ts`: `describeX` and its rows. A method with options: see the options step of [A script facade member](#a-script-facade-member).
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
4. A destructive member gets a `caution` on its row; a writable member with a fixed type checks it in its setter with `assertValueType` (`shared/value-type.ts`). **SILENT.**
5. A member that waits, carries secrets or takes options: see the call-policy and options steps of [A script facade member](#a-script-facade-member).
6. Commit the `assets/editor-types/` copy and add the line in `assets/guides/scripting/api/`. **SILENT.**

## A member of `pages` or `page`

Example: `pages.openFolder`, `page.save()`. There is no namespace file.

1. The behavior lives in `renderer/api/pages/` or the editor model; the wrapper forwards.
2. `renderer/api/types/pages.d.ts` (`IPageCollection`) or `page.d.ts` (`IPage`): the member.
3. `renderer/scripting/api-wrapper/PageCollectionWrapper.ts` or `PageWrapper.ts`: a method or getter. `page`: compile (not for an optional `?` member). `pages` has no `implements`: **SILENT** if the row is missing too, and signatures are not compared.
4. Same file: row in `PAGES_MEMBERS` or `PAGE_MEMBERS`. A missing row, a row without a member or without its `.d.ts` line: lint.
5. `page`: read through `this.page` (`guardedPage()` to keep agents off every private page), not `rawPage`. A member that acts on many pages leaves out those that `pageAgentRefusal` refuses. **SILENT: an agent reads a private page.**
6. `pages`: a member that opens something passes `sourceSession: this.sourceRequest`. **SILENT: the opened page may keep the wrong privacy and route.** It returns `this.opened(…)`, the page summary. **SILENT: the agent must search `pages` for the page.**
7. A destructive member gets a `caution` on its row. A writable member or a text argument with a fixed type calls `assertValueType` (`shared/value-type.ts`). **SILENT.**
8. A method with options: see the options step of [A script facade member](#a-script-facade-member).
9. Commit the `assets/editor-types/` copy. `assets/guides/scripting/api/pages.md` or `page.md`. **SILENT.**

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
7. An entry for the whole window ("Save all"): the same tab menu, as `page-tab-close-other` (a new action gets its own module in `renderer/api/pages/`). Do not hide it by the rules of the clicked tab. The locked launch board tab returns early and shows none of it. **SILENT.**
8. Editor body: `ContextMenuEvent.fromNativeEvent`; Monaco: `addAction`. See [context menus](../architecture/context-menu.md).
9. Give the item an `id` ([UI element contract](../architecture/ui-element-contract.md)). **SILENT.** A literal label: lint.

## A keyboard shortcut

Example: `Ctrl+O` (`keymap.openFile`). A key of one editor belongs to that editor's key handler, not here.

1. `shared/keymap.ts`: `shortcut(code, label, ...modifiers)` in `keymap`. `Ctrl+Alt` is AltGr on Windows, which types letters: avoid it. **SILENT.**
2. `renderer/api/internal/KeyboardService.ts`: `case` in `handleKeyDown` with `matchesShortcut`, `preventDefault()`, then `if (modal) break;`. **SILENT without it: it acts behind a dialog.**
3. `matchesShortcut` ignores extra modifiers: a chord on a key that already has a `case` already does something, and is handled inside that `case` (`newPage`, `newWindow`). **SILENT: a second `case` never runs.**
4. `shared/voice-typing-shortcut.ts`: add it to `RESERVED_CHORDS`. **SILENT: Voice Typing can be set to the same chord.**
5. Keys pressed in a web page do not get there: `main/app-shortcuts.ts` `guestShortcut` and a `case` in `main/browser/BrowserGuest.ts` `handleInput` (an app command: `sendEvent` with a new `BrowserEventType` of `ipc/browser-ipc.ts`, handled in `handleBrowserEvent` of `BrowserWebviewModel.ts`). **SILENT: the key is swallowed.**
6. Keys pressed in a board frame neither: listener in `board-shim/frame-behaviours.ts`, event in `BoardToHostEvents` (`ipc/board-bridge/frame-protocol.ts`), handler and route in `board-host-events.ts` and `board-host-router.ts` (`renderer/editors/board/frame/`; a board can send the event without a key, so think of a gate). Missing listener: **SILENT**; missing route: compile. Handlers of 5 and 6 ask `isModalOpen()` themselves. **SILENT.**
7. Labels take `formatShortcut(keymap.x)` as a `{shortcut}` parameter. **SILENT: a typed `Ctrl` is wrong on macOS.**
8. `assets/guides/`: `shortcuts.md`, `tabs-and-navigation/index.md`, `screens/menu-bar.md` for a menu bar command. **SILENT.**

## A status bar or text toolbar item

Example: `text-show-resources` (toolbar), the records count of the grid (status bar).

1. Toolbar of the text editors: a `VanillaView<{ host }>` that binds `host.state` to show itself (`renderer/editors/html/HtmlResourcesButtonView.ts`).
2. `renderer/editors/register-text-chrome-contributions.ts`: `registerTextChromeContribution` with `id`, `slot: "right-leading"`, `createView`. **SILENT: no button.**
3. Give it a `name`, and an element row in the facades of the editors that show it (`HTML_ELEMENTS` in `renderer/scripting/api-wrapper/HtmlEditorFacade.ts`). **SILENT: agents do not find it.**
4. The registry has no status bar slot. One text editor: the `footer` part it gives `TextEditorPageView` (`renderer/editors/grid/GridEditorView.ts`). **SILENT.**
5. An editor without a text host owns an `EditorStatusBarView`: `startContributions` or `endContributions` (the hint in `renderer/editors/image/ImageView.ts`).
6. Every status bar: `renderer/editors/base/EditorStatusBarView.ts` `onMount`; `if (host)` limits it to text hosts, as the encoding label.
7. A new slot in `renderer/editors/base/text-chrome-contributions.ts` also needs its loop in `TextChromeView.ts` beside it. **SILENT: the item is skipped.**
8. Text through `t()`: a literal is lint. The editor's page in `assets/guides/editors/`. **SILENT.**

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

## An event from main to boards

Example: `browserSessionEvent`. A state that the host window or page knows does not pass main: follow `pageVisible` (`onVisibilityChange`), a field of
`BoardPortInitMsg` and an event of `HostToBoardEvents` (`ipc/board-bridge/frame-protocol.ts`), set in `BoardFrameSession.ts` again after its waits, sent on a
change from `board-frame-composition.ts` (`renderer/editors/board/frame/`), received in `board-shim/`. Steps 5, 7 and 8 stay.

1. `ipc/board-bridge/port-protocol.ts`: name and payload in `MainToBoardEvents`.
2. Send `frameEvent(name, payload)` on `entry.port` inside `try` (`onSessionEvent` in `main/board-host/BoardBrowserSessions.ts`). Unknown name: compile.
3. Choose the connections: one frame (`connections.get(frameSessionId)`), one window (`entry.hostWebContents.id`), one board (`entry.root`). From outside, export a function in `main/board/board-bridge.ts`. `pushThemeToBoards` reaches every window. **SILENT.**
4. Data of a permission: check the board's grant for each connection (`boardTrustService.allows`). **SILENT.**
5. `board-shim/<area>-api.ts`: `mainPort.on(name, …)` (once per name) and a public `onX` with `Listeners`. New area: `composeApi` in `board-shim.ts`. **SILENT.**
6. Events before the frame had its port are lost: give the board the current state (boot context or a bridge method) with the subscription. **SILENT.**
7. `shared/board-bridge-version.ts`: bump and history line. **SILENT.**
8. `assets/guides/agents/boards/`: `bridge.md`, `bridge-versions.md`. A bundled board that relies on it raises `minBridgeVersion`. **SILENT.**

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

## A content provider or a URL scheme

Example: `mneme://`. A board declares its own in the manifest (`contentProviders`, [board content delivery](../architecture/board-content-delivery.md#board-provider-and-scheme-registrations)).

1. `renderer/content/providers/<Name>Provider.ts`: implements `IProvider` (compile). `writeBinary`, `stat`, `watch` are optional (**SILENT**). `toDescriptor()` is saved to disk: no secrets. **SILENT.**
2. `renderer/content/registry.ts`: `registerProvider`. **SILENT: a restored page cannot load.**
3. `renderer/content/builtin-schemes.ts`: parse and resolve hooks, `registerScheme`; resolve sets `data.pipeDescriptor` and `data.pipe`; links are `scheme://…`. **SILENT: the link is refused as a bad file path.**
4. `renderer/content/scheme-registry.ts` `HARD_RESERVED_SCHEMES` (boards may not claim it) and `renderer/editors/browser/BrowserNavigationModel.ts` `SCHEME_NAMES` (else `name:2222` typed in the address bar is a host). **SILENT.**
5. `renderer/core/utils/path-utils.ts` `resolveRelatedLink`: list it as absolute; relative links inside its documents need a branch (`resolveMnemeLink`). **SILENT: broken links.**
6. `renderer/editors/markdown/`: `allowedHrefSchemes`, `allowedSrcSchemes`, `LOCAL_DOCUMENT_SCHEMES` (`markdown-sanitize.ts`), `PATH_SCHEMES` (`rehypeMarkdownOverrides.ts`), the git root skip in `MarkdownBlockView.ts`. Security lists: not listed means no. **SILENT.**
7. Boards: `BoardContentResources.ts` (else `persephone.content.open` wants `service`, then refuses) and `BOARD_OPENABLE_SCHEMES` in `renderer/api/boards/board-host-rpc.ts` (else `openRawLink` refuses). Add only on purpose. **SILENT.**
8. `renderer/editors/base/EditorStatusBarView.ts` `PROVIDER_META` (badge) and `renderer/components/icons/favicon-cache.ts` `getHostname` (else the link gets a hostname and a favicon request). **SILENT.**
9. The provider and scheme lists of [content pipeline](../architecture/content-pipeline.md), and the feature's guide. **SILENT.**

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
2. `renderer/scripting/api-wrapper/<Name>EditorFacade.ts`: a real getter or method that forwards to the model, not `provide`. On a private page, a member that reads it asks `page-caller-access.ts` first. A writable member or a text argument with a fixed type calls `assertValueType` (`shared/value-type.ts`). **SILENT.**
3. Same file: descriptor row. Missing row: lint.
4. `renderer/api/types/<name>-editor.d.ts`: the member. Missing for a visible row: lint. Commit the `assets/editor-types/` copy. **SILENT.**
5. Waits or secrets (`browser`, `board`, `screen`): `CALL_MEMBER_POLICY` in `shared/ai-vision-call-policy.ts`, and `callWaitPolicy` or `callSensitivePolicy` on the row. **SILENT if both are missing;** one alone: lint.
6. A method with options: an entry in `renderer/scripting/ai-vision/call-options.ts`, its names typed from the `.d.ts` method. No entry: lint; other names: typecheck ([the lint check](ai-vision-descriptors.md#9-the-lint-check)).
7. `assets/guides/scripting/api/page-editor-facades.md`. **SILENT.**
8. A new facade: see [An editor](#an-editor).

## A UI test

Example: `integration-test/tests/shell/feedback/keep-screen-awake.test.mjs`

1. `integration-test/tests/<area>/<module>/<feature>.test.mjs`. **SILENT: another name never runs.**
2. Import `test` from `../../../lib/context.mjs` and export a descriptor or an array.
3. Select by `data-name`; make files with `ctx.fixture()`; add `requires: ["launch"]` for restarts, and export `alone` when the file uses something the whole computer shares ([Workers](integration-tests.md#workers)). See the [test README](../../integration-test/README.md).
4. Run the new test alone: `npm run test:ui -- --area <folder> --test "<name part>"`. Read "0 skipped" and record the result.
5. The rule: [Smoke test, not UI tests](../agents-common.md#smoke-test-not-ui-tests).
