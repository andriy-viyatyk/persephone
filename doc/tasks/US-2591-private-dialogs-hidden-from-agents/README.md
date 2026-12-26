# US-2591: Dialogs, menus and notifications know the page that raised them

Epic: [EPIC-278](../../epics/EPIC-278.md). Findings: SCR2-4 and SCR2-B4 of
[07-scripting-agent-surface.md](../../reviews/code-review-2026-12-24/07-scripting-agent-surface.md).
Implemented last in the epic, because it touches the callers of the other tasks.

## Goal

An agent does not read the text, buttons, fields or items of a dialog, popup menu or notification of a user's private page. It sees that
one exists and that the user must answer it. Everything of normal pages, of the agent's own pages and of the agent's own scripts stays
fully visible.

## Background

- Dialogs are entries of `dialogsState`, added only by `showDialog` (`api/dialogs/dialogs-state.ts`). Popup menus and poppers use
  `showPopper`; the application menu is `showAppPopupMenu`. Toasts are `alertsBarModel.addAlert` (`uikit/Notification/AlertsBar.ts`),
  called by `ui.notify` (`api/ui.ts`) and by `InputDialog.ts` only. None of them records who raised it.
- Agent readers today: `attention.ts` (dialog title, message, buttons; menu item labels), the `dialogs[i]` adapters
  (`scripting/ai-vision/dialogs/`), `menus[0]`, `ui.alerts.list()`, the `alert-raised` event (`alert-watch.ts`), `window.screen` and
  `console` messages (`addAlert` logs error texts).
- `pageSessionPrivacy(page)` (`api/pages/page-session-privacy.ts`) returns `"user"`, `"agent"` or nothing. It covers both the page flag
  and a private browser editor. `"user"` is the only value that hides. US-2586 changes the inside of this function; this task uses
  nothing else from that file (only the `IPrivacyPage` type).
- Import zones: `uikit/` must not import `api/`, so a toast gets the mark as a value.
- Who is an agent: `isAgentCaller(origin)` (`scripting/script-origin.ts`): `"agent"` (MCP, `call`) and `"board"`. `"user"` (F5) and
  `"autoload"` are the user.

## Design

### Owner: `src/renderer/api/dialogs/agent-visibility.ts` (new)

One module decides the mark. It is computed once, when the thing is raised, and stored on the entry.

```ts
import { EditorId } from "../../../shared/editor-ids";
import { pageSessionPrivacy, type IPrivacyPage } from "../pages/page-session-privacy";

/** Who raised a dialog, menu or toast: a page (or a value captured from it), an agent's own script, or nobody. */
export type DialogRaiser = IPrivacyPage | "agent-script" | null | undefined;

let frontPages: (() => readonly IPrivacyPage[]) | undefined;
/** Registered by api/pages.ts (this module must not import the pages singleton). */
export function setFrontPages(provider: () => readonly IPrivacyPage[]): void { frontPages = provider; }

export function isPrivateToUser(page: IPrivacyPage): boolean { return pageSessionPrivacy(page) === "user"; }

export function isHiddenFromAgents(raiser: DialogRaiser): boolean {
    if (raiser === "agent-script") return false;
    if (raiser) return isPrivateToUser(raiser);
    return frontPages ? frontPages().some(isPrivateToUser) : true; // unknown: keep it private
}

/** The raiser for something an editor raises. A detached non-browser editor names nobody. */
export function editorRaiser(editor: (NonNullable<IPrivacyPage["mainEditor"]> & {
    readonly page?: IPrivacyPage | null;
}) | null | undefined): IPrivacyPage | undefined {
    if (!editor || (!editor.page && editor.editorId !== EditorId.browserView)) return undefined;
    return { sessionPrivacy: editor.page?.sessionPrivacy, mainEditor: editor };
}
```

`src/renderer/api/pages.ts`, after `export const pages = new PagesModel();`:

```ts
setFrontPages(() => pages.state.get().pages.filter((page) => pages.query.isPageVisible(page.id)));
```

A named page wins over the page in front: a dialog of a normal page raised while a private page is visible is not marked.

### Where the mark is stored

| Thing | Change |
|---|---|
| Dialog | `IViewData` (`dialog-types.ts`) gets `raiser?: DialogRaiser` and `hiddenFromAgents?: boolean`. `showDialog` and `showPopper` set `data.hiddenFromAgents = isHiddenFromAgents(data.raiser)` before the state write |
| App popup menu | `ShowAppPopupMenuOptions.raiser`; `showAppPopupMenu` passes it to `showPopper` |
| Toast | `AlertData.hiddenFromAgents?: boolean` (`uikit/Notification/AlertItem.ts`); `addAlert(message, type, persistent = false, hiddenFromAgents = false)`; `console.error(message)` is skipped when hidden (agents read renderer console messages) |

`api/ui.ts` (the extra parameter is internal, not in `types/ui.d.ts`):

```ts
confirm(message, options?, raiser?: DialogRaiser)   // showConfirmationDialog(props, raiser)
input(message, options?, raiser?)                   // showInputDialog(props, raiser)
password(options?, raiser?)                         // showPasswordDialog(options, raiser)
textDialog(options, raiser?)                        // showTextDialog(options, raiser)
notify(message, type?, options?, raiser?)           // addAlert(..., isHiddenFromAgents(raiser))
```

`showConfirmationDialog`, `showInputDialog`, `showPasswordDialog`, `showTextDialog`, `showTorInfoDialog` get a `raiser?` second
parameter that goes into the `showDialog` request; `showEditLinkDialog` takes `raiser` in its parameter object. `InputDialog.ts` keeps
its direct `addAlert` call and passes the mark of its own dialog (the model remembers `raiser` and calls `isHiddenFromAgents`; give the
model a field set by `showInputDialog`).

### What an agent sees for a marked thing

| Reader | Shown |
|---|---|
| Attention text of a dialog | `Attention: a dialog of a private page of the user is open. Its title, text and buttons are hidden from agents. The user must answer it: tell them, then wait with events.wait(). dialogs[i].cancel() dismisses it and can throw away what the user is typing, so ask them first.` Item `{ kind: "dialog" }`, no title |
| `dialogs[i]` | New `dialogs/private.ts`, `PrivateDialogAdapter`: kind `PrivateDialog`, `buttons` `[]`, `click` throws, `cancel` works. No title, message, href or field member |
| Attention text of a menu | `Attention: a popup menu of a private page of the user is open; its items are hidden from agents. menus[0].close() dismisses it.` |
| `menus[0]` | `items` is `[]`, `click` throws the same sentence, `close` works |
| `ui.alerts.list()` | `{ key, type, message: "Notification of a private page (hidden from agents).", createdAt, visible, hidden: true }` |
| `ui.alerts.closeAll` | Skips hidden toasts. `close(key)` still works |
| `alert-raised` event | `An error/A warning notification of a private page appeared. Its text is hidden from agents. Tell the user; ui.alerts.close(<key>) dismisses it.` |
| `window.screen`, `window.screen.recording.start` | Refused (`private-page`) while a marked dialog, menu or drawn toast is on screen, also when no private page is visible |

`watchForPendingDialog` needs no change of its own: it returns `collectAttention()`, so a pending action gets the neutral text.

### Scripts: one view of `app.ui`

New `src/renderer/scripting/api-wrapper/ScriptUiView.ts`, built like `AgentWindowView.ts`, but one per `AppWrapper`:

```ts
export function scriptUiView(origin: ScriptOrigin, pageId: string | undefined): typeof ui
```

- A `Proxy` over `ui` that replaces `confirm`, `input`, `password`, `textDialog`, `notify` and `alerts`, binds every other function to
  `ui`, and is registered with `registerAiVisionFor(view, describeUserInterface)`.
- Raiser of the five methods: `"agent-script"` for `origin === "agent"`; else `pages.query.findPage(pageId)` (the script's page; `undefined`
  when it has none). The raiser of the view always replaces one a script passes.
- `alerts`: `agentAlerts` (masked, above) when `isAgentCaller(origin)`, else the real `ui.alerts`. Export `agentAlerts: IAlerts` from
  `api/ui.ts` beside `alerts`.
- `AppWrapper.ts`: add `"ui"` to the skipped keys of the descriptor loop and define `ui` with `scriptUiView(callContext.origin, contextPage?.id)`
  (cache in the closure).
- `ai-vision/namespaces/ui.ts`: `describeUserInterface(instance)` returns `new AlertsNode((instance as IUserInterface).alerts)` for
  `alerts` (cache per instance in a `WeakMap`); `AlertsNode` calls the `IAlerts` that it got instead of the module functions, and the
  `alertsNode` singleton goes. Verify that `AiRoot`'s `ui` getter returns `this.app.ui`.

So a user's F5 script and its `app.call("ui.alerts.list")` see everything; an agent's `execute_script` with `app.ui.alerts.list()` sees the
masked list.

`DialogsNode` and `MenusNode` take `constructor(private readonly hidePrivate = true)`. `AiRoot` passes
`isAgentCaller(this.options.callContext?.origin ?? "agent")`, so a user script's `app.call("dialogs[0].title")` still works. `attention.ts`
uses the default.

## Callers

Searched with `grep` over `src/renderer` and `src/main` for `showDialog`, `show*Dialog`, `showPopper`, `showAppPopupMenu`,
`ui.confirm|input|password|textDialog|notify`, `addAlert`, `createProgress|showProgress|notifyProgress`, `eBoardNotify`, `logRemoteNotify`.

**Rule for every call not listed below:** it names nobody and takes the fallback (the page in front). These are shell, settings, tools,
explorer, git, mneme, clipboard, catalog, tree-action, speech, terminal, recording and update messages, and the `guard(...)` reporter. They
follow a user action on what is on screen, or carry no page content. Change nothing there.

**Named callers** (pass the raiser). `E` = `editorRaiser(<the editor model>)`.

| File (`src/renderer/`) | Calls | Raiser |
|---|---|---|
| `editors/content-host/save-questions.ts` | `askSaveProblem`, `askSourceChanged` (new last parameter `raiser`), `askOverConflict` | `E` |
| `editors/content-host/TextFileActionsModel.ts` | "Save changes" `ui.confirm` in `confirmRelease` | `E` |
| `editors/content-host/TextFileEncryptionModel.ts` | password dialog and all toasts | `E` |
| `editors/content-host/TextFileIOModel.ts`, `TextFileModel.ts` | all toasts, rename `ui.input` | `E` |
| `editors/content-host/SourceSync.ts` | `notifyNotSaved`, save and reload failure toasts | `E` |
| `editors/base/host-transfer.ts` | `report` toast | `E` of the source editor |
| `editors/base/script-panel/ScriptPanel.ts` | `askSourceChanged`, save input, confirm, failure toast | `E` |
| `scripting/ScriptRunner.ts` | script error `textDialog` | `E` of the script's editor |
| `editors/monaco/contributions/translate/TranslateTextPageController.ts` | `showDialog` (`raiser`), every toast, download consent | `{ sessionPrivacy: sessionOnly \|\| undefined }` from the value already read at the start |
| `api/translation/TranslationWorkflow.ts` | `downloadTranslationRoute` gets a `raiser` argument and passes it to its confirm and toast | from the two callers |
| `editors/image/ImageEditor.ts`, `editors/shared/image-actions.ts`, `ImageActionsToolbarView.ts` | load, export, save toasts; discard confirm | `E` |
| `editors/html/HtmlEditor.ts`, `HtmlResourcesButtonView.ts` | toasts | `E` |
| `editors/video/VideoEditor.ts`, `VideoStreamSession.ts` | error `textDialog`, toast | `E` of the video editor |
| `editors/link-editor/LinkEditor.ts` | confirms, import/move toasts, `showEditLinkDialog` | `this.page` (an embedded list has none: fallback) |
| `api/pages/PageModel.ts`, `PageNavigator.ts`, `PageHistory.ts` | restore-discard confirm, "not found" and "failed to open" toasts | the page |
| `editors/browser/browser-page-menu.ts`, `BrowserPageLinkOpener.ts`, `BrowserNavigationModel.ts`, `BrowserSitePermissionsModel.ts` | toasts | `E` of the browser editor |
| `editors/browser/BrowserTorModel.ts` | `showTorInfoDialog` (it shows the Tor log) | `E` |
| `editors/browser/BrowserBookmarksModel.ts` | missing-file confirm, `showEditLinkDialog` | `E` |
| `editors/browser/BrowserBookmarks.ts` | `init({ silent, raiser })`: unreadable toast, password dialog; `BrowserBookmarksModel` passes `E` | `E` |
| `editors/browser/translation/BrowserTranslationController.ts` | all toasts, download consent | `E` |
| `editors/browser/site-extensions/SiteActionDocument.ts`, `SiteActionResults.ts` | toasts | `E` |
| `editors/browser/views/BrowserSiteActionsView.ts`, `webview-context-menu.ts` | toast; `showAppPopupMenu` option `raiser` | `E` |
| `editors/browser/test-run/BrowserTestAdoptionConsent.ts` | consent confirm (about a page the agent may access) | `pages.query.findPage(pageId)` |
| `editors/board/BoardEditorModel.ts`, `BoardContentEditorModel.ts`, `frame/content-host-bridge.ts` | close and save confirm, toasts | `E` |
| `api/boards/board-host-rpc.ts` | failure toast | `pages.query.findPage(ownerId)` |
| `ui/dialogs/board-dialog-controller.ts` | page `alert`/`confirm`/`prompt` of a board | `pages.query.findPage(record.pageId)` |
| `content/open-actions/browser.ts` | external-link confirm (shows the URL) | `data.sessionOnly ? { sessionPrivacy: data.sessionOnly } : undefined` |

Where a toast or dialog of these files runs after an `await` and the editor may be gone, take `const raiser = editorRaiser(...)` before the
`await`.

`BrowserProfileNetworkModel`, `board-lifecycle.ts`, `board-shortcut.ts`, the transcript controller and `capability-feedback.ts` carry no page
content: fallback.

### Main process

1. **Board toasts.** `main/board-host/rpc/events.ts` `runNotify` adds `ownerId: entry.ownerId` to the `eBoardNotify` payload;
   `ipc/contracts/boards.ts`: `eBoardNotify: EventObject<BoardNotifyMsg & { ownerId?: string }>`. `RendererEventsService.handleBoardNotify`
   passes `data.ownerId ? pages.query.findPage(data.ownerId) : undefined` as the raiser. A field on an existing event, not a new protocol.
   `ownerId` is the board editor id; `findPage` also matches editor ids.
   The other senders (`download-service.ts`, `data-file-notices.ts`, load failure) keep the fallback.
2. **Native page dialogs.** `browser/page-dialog-guard.ts` titles the box with the page's origin, and agents read that title
   (`windows[i].nativeDialog`, attention). `windows/native-dialog-tracker.ts`: `withNativeDialog(window, kind, operation, options?: { hideTitle?: boolean })`
   counts hidden boxes per window; `getNativeDialogState` omits `title` and `cancelNativeDialogs` returns `titles: []` while the count is
   above zero. The guard passes `hideTitle: pageOwnerOf(contents)?.isPrivate === true`. Main does not know who opened the page, so the title
   of an agent's private page is hidden too (safe side). Check that the import of `page-owner` passes the cycle check; else pass an
   `isPrivate` callback into `guardPageDialogs`.

## Implementation plan

- [ ] `agent-visibility.ts` and the registration in `api/pages.ts`.
- [ ] `dialog-types.ts`, `dialogs-state.ts`, `showPopupMenu.ts`, the `show*Dialog` parameters, `EditLinkDialog.ts`.
- [ ] `AlertItem.ts`, `AlertsBar.ts`, `api/ui.ts` (`raiser` parameters, `listAlerts`/`agentAlerts`), `types/ui.d.ts`
  (`IAlert.hidden?: boolean`, "Set for agents when the text is hidden"), `InputDialog.ts`.
- [ ] `dialogs/private.ts`; `dialogs/index.ts` (`getAdapter`: `entry.hiddenFromAgents && this.hidePrivate` before the factory lookup);
  `menus/index.ts`; `attention.ts` (`formatDialog`, `formatPopupText`); `root.ts`.
- [ ] `alert-watch.ts` passes the mark to `logAlertRaised(key, type, message, hidden)` in `event-log.ts`.
- [ ] `window-screen.ts`, in `windowScreenRefusal` before the page loop:

  ```ts
  const onScreen = dialogsState.get().some((dialog) => dialog.hiddenFromAgents)
      || getVisibleAppPopupMenu()?.hiddenFromAgents
      || visibleAlerts(alertsBarModel.state.get().alerts).some((alert) => alert.hiddenFromAgents);
  if (onScreen) return "Persephone's own window cannot be automated while a dialog, menu or notification of a private page is on screen. "
      + "Ask the user to answer it (dialogs[i].cancel(), menus[0].close() or ui.alerts.close(key) dismiss it), then retry.";
  ```
- [ ] Two event paths that carry page text: `editors/board/frame/notify-bridge.ts` returns early when
  `model.page && isPrivateToUser(model.page)`; `editors/log-view/index.ts` wraps `reportDialogAnswered` so that for a private page the button
  label is replaced by `"(hidden)"`.
- [ ] `ScriptUiView.ts`, `AppWrapper.ts`, `namespaces/ui.ts`, `namespaces/ui-alerts.ts`.
- [ ] The named callers of the table.
- [ ] Main: board toasts and native title.
- [ ] Agent texts (rows about 100 characters, `doc/standards/ai-vision-descriptors.md`; `npm run lint` runs the table check):
  - `dialogs/index.ts` help, add: `A dialog of the user's private page shows no text; only cancel() works. Ask the user first.`
  - `menus/index.ts` help, add: `A menu of the user's private page shows no items; close() works.`
  - `ui-alerts.ts` help, add: `hidden: true marks a toast of the user's private page: its text is not shown.`
  - `window-screen.ts` help, last line: `Refused while a visible page is private, or a private page's dialog, menu or toast is on screen.`
  - `assets/guides/agents/pages.md` (privacy section): a short paragraph "Dialogs, menus and notifications of the user's private page".
  - `assets/guides/agents/events.md`, `browser.md` (private-page paragraph), `scripting/index.md` (pending dialog): one sentence each.
  - `assets/guides/scripting/api/ui.md`: `hidden` in `alerts.list()`; a user's own script always sees the text.
- [ ] `npm run typecheck`, `npm run lint`.

No new i18n message (agent texts are English and not translated). `window.persephone` does not change, so no `BOARD_BRIDGE_VERSION` bump.

## Tests

New module `integration-test/tests/browser/private-sessions/agent-dialogs.test.mjs`. Move `mainScript`, `withServers`, `anchorPage`,
`withLinks` (with an optional `urls` pair) and `browserPageIds` from `private-sessions.test.mjs` into `private-sessions/helpers.mjs`.
`userOpen(url)` gives a **user's** Incognito page; `openBrowserPage(ctx, url, { incognito: true })` gives an **agent's**. All tests declare
`requires: ["launch"]`.

Helpers for the new module:

- `dom(code)`: `ctx.call("script.execute", [code], { dialog: true })` (the test's own DOM clicks; `window.screen` is refused).
- `agentReply(path, args)`: a second `McpClient` (`integration-test/lib/client.mjs`, `MCP_URL`, `createTimeouts`), `rawCall`, returns the
  JSON of all content blocks. This is the text an agent really reads, attention included.
- `notify(message)`: `mainScript` sends `eBoardNotify` `{ message, type: "warning", persistent: true }` to the app window: a toast with no
  named page, as main sends one.

| Test | Steps | Assertions | Unfixed code |
|---|---|---|---|
| `the bookmark dialog of the user's Incognito page is hidden from an agent` | Set `browser-incognito-bookmarks-file` to an empty fixture list; `userOpen(urlA)`; click `url-bookmark-toggle` with `dom`; wait for `dialogs.count === 1` | `agentReply("pages.all")` and `agentReply("dialogs[0]")` contain "private page", and neither `urlA` nor "Add Bookmark"; reading `dialogs[0].href` and `.linkTitle` gives no value; `dialogs[0].click("Save")` fails; after `pages.showPage(mdId)` (private page hidden) `window.screen.snapshot` fails with "private page"; `dialogs[0].cancel()` closes it and the list file is unchanged | The reply holds the URL and the title; the snapshot succeeds |
| `the Save changes question of a page taken out of an Incognito page is hidden` | `userOpen(urlA)`; View Source through the page menu (`dom`); in the new page click into the editor and type one character with `webContents.sendInputEvent` from `mainScript`; `pages.closePage(id)` with `{ dialog: true }` | Attention and `dialogs[0]` contain neither "Unsaved" nor "save the changes"; `dialogs[0].click("Don't Save")` fails; `cancel()` keeps the page. Cleanup: close again and press "Don't Save" with `dom` | Title and message are returned |
| `a notification over the user's private page reaches no agent reader` | `userOpen(urlA)`; `notify("us2591-secret")`; then show `mdId` | `ui.alerts.list()`, an agent script `return JSON.stringify(app.ui.alerts.list())` and `events.recent()` do not contain the marker, the entry has `hidden: true`; `window.screen.snapshot` fails; `ui.alerts.closeAll()` keeps it; `ui.alerts.close(key)` removes it and the snapshot works | Every reader holds the marker |
| `a user's own script still reads a hidden notification` | As above; then a `.js` file opened from the fixture folder, run with F5: it writes `JSON.stringify(app.ui.alerts.list())` to a file | The file contains the marker | Passes (guard) |
| `dialogs and notifications of normal and agent pages stay visible` | Agent's Incognito page: star button, read `dialogs[0].href`, cancel. With a user's private page in front: an agent script `app.ui.notify("us2591-mine", "warning")` and a pending `app.ui.confirm("us2591-question")`; then `pages.closePage` of an agent's typed View Source page | `href` is the page URL; the marker and the question are readable in `ui.alerts.list()` and `dialogs[0].message`; the close question shows its title | Passes (guard) |
| `a notification of a normal page stays visible` | Normal page in front; `notify("us2591-plain")` | Text readable, no `hidden` | Passes (guard) |
| `the native alert of a user's Incognito page has no title for an agent` (also `requires: "windows"`) | A loopback page that calls `alert()` from a button; `userOpen`; click it with a `mainScript` input event; wait for `windows[0].nativeDialog.open` | `title` is empty and `agentReply("pages.all")` does not contain `127.0.0.1:<port>`; then `windows[0].nativeDialog.dismiss()` | The title is the origin |

No existing test changes behaviour: the bookmark tests of `browser/profiles/profiles.test.mjs` use normal pages.

Not tested: board toasts of a session-only board page.

### Results

Run before the fix (`ui.sh US-2591-b --area browser/private-sessions`, 0 skipped):

| Test | Before the fix | After the fix |
|---|---|---|
| bookmark dialog hidden | Fails: `pages.all` holds "Add Bookmark" | Passes |
| Save changes question hidden | Fails: the reply holds "Unsaved" and "save the changes" | Passes |
| notification reaches no agent reader | Fails: `ui.alerts.list()` holds the marker | Passes |
| user's own script reads a hidden notification | Passes (guard) | Passes |
| normal and agent pages stay visible | Passes (guard) | Passes |
| notification of a normal page | Passes (guard) | Passes |
| native alert has no title | Fails: the reply holds the server's host and port | Passes |

The notification test also opens the context menu of the user's Incognito page (right click in the webview): no
items, no address in the attention text, `click` fails, `close()` works.

### Implementation notes

- `TextFileModel` is a content host, not an editor, so the content-host callers pass `model.page` instead of
  `editorRaiser(model)` (a detached document names nobody, as designed).
- Guide paths: the pending-dialog sentence is in `assets/guides/agents/scripting/index.md`.

## Edge cases

| Case | What happens |
|---|---|
| Private page closed while its dialog or toast is open | The stored mark stays |
| Private page in the background, async toast | The named caller hides it |
| Page moved to another window | It keeps its privacy; dialogs do not move |
| Restart, session restore | Private and session-only pages are not saved; no dialog survives. A board `alert` listed again after a renderer reload names its page, or takes the fallback |
| Several windows | Each renderer marks and masks its own; `windows[i]...` calls are answered by that renderer |
| Toast before the pages module loaded | No front-page provider: hidden |
| Board script (`persephone.call`, `script.execute` of a board) | Masked like an agent; its own dialogs are raised by its page |
| Autoload script | No page: fallback |
| Two dialogs, one private | Each is marked alone; `window.screen` is refused while the private one is open |

## Concerns (resolved)

1. **Not a sandbox.** An agent's `execute_script` runs in the renderer and can read the DOM directly; `main.script` (user setting) can read
   anything. This task closes the object model, `call`, attention, events and the screen automation, which is what SCR2-4 reports. Recorded,
   not changed.
2. **Fail-closed cost.** A dialog that an agent's action raises and that names no page (board trust, register toolset) is neutral while the
   user's private page is in front. The user must answer these anyway, and the call's own result or error is unchanged.
3. **Progress overlays are not marked.** Their labels come from file and tree operations and from scripts, not from web pages; they block
   the window and only `window.screen` reads them.
4. **`ui.highlight` and `ui.guide`** return counts and visibility, no text: no change. `elements` trees are shell controls or the page's own
   (refused for a private page).
5. **Downloads** of private pages are already not in `downloads.*`; download toasts carry no file name or URL.
6. **Additions to the epic design**, needed for its goal: the `window.screen` refusal for marked things on screen, the native dialog title,
   and `ownerId` on the board toast event.

## Acceptance criteria

- [ ] No agent reader listed above returns title, text, buttons, fields or items of a marked dialog, menu or toast.
- [ ] `cancel()` / `close()` still dismiss them; the texts say that they are hidden and that the user must answer.
- [ ] Normal pages, agent pages and agent scripts are unchanged, also while a user's private page is in front.
- [ ] A user's own script reads all toasts.
- [ ] `npm run typecheck`, `npm run lint`, the new tests (0 skipped).

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/dialogs/agent-visibility.ts` (new), `api/pages.ts` | The rule and its front-page provider |
| `api/dialogs/{dialog-types,dialogs-state,showPopupMenu,ConfirmationDialog,InputDialog,PasswordDialog,TextDialog,TorInfoDialog}.ts`, `editors/link-editor/EditLinkDialog.ts` | `raiser`, mark |
| `uikit/Notification/{AlertItem,AlertsBar}.ts` | Mark, no console text |
| `api/ui.ts`, `api/types/ui.d.ts` | Raiser parameters, masked list |
| `scripting/ai-vision/{attention,alert-watch,event-log,root}.ts`, `dialogs/{index,private}.ts`, `menus/index.ts` | Neutral entries |
| `scripting/ai-vision/namespaces/{ui,ui-alerts,window-screen}.ts`, `scripting/api-wrapper/{ScriptUiView,AppWrapper}.ts` | Script view, help texts |
| `api/window/window-screen.ts` | Refusal |
| `editors/board/frame/notify-bridge.ts`, `editors/log-view/index.ts` | No private page text in events |
| Files of the named-caller table, `api/internal/RendererEventsService.ts` | Pass the raiser |
| `main/board-host/rpc/events.ts`, `ipc/contracts/boards.ts` | `ownerId` on the toast event |
| `main/browser/page-dialog-guard.ts`, `main/windows/native-dialog-tracker.ts` | No title |
| `assets/guides/agents/{pages,events,browser}.md`, `scripting/index.md`, `assets/guides/scripting/api/ui.md` | Texts |
| `integration-test/tests/browser/private-sessions/{agent-dialogs.test,helpers,private-sessions.test}.mjs` | Tests |

## Files that need no change

`page-session-privacy.ts`; the other `dialogs/*.ts` adapters; `dialog-view-registry.ts` and the dialog views; `progressModel.ts`;
`namespaces/{events,downloads}.ts`; `page-compare.ts`; `BrowserPageRemote.ts` and `BrowserPopupModel.ts` (already gated by the agent
access rule); `main/downloads/download-service.ts`.
