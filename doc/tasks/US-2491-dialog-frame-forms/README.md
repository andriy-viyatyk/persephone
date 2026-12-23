# US-2491: The form and editor dialogs on the frame

**Epic:** [EPIC-262: Dialogs and focus](../../epics/EPIC-262.md)
**Depends on:** [US-2490](../US-2490-dialog-frame/README.md) (`DialogFrameView`, `settleOnClose`, `TDialogModel.runBusy`)
**Finding:** UI-2 (part 2)

## Goal

Put eleven form and editor dialogs on `DialogFrameView`, so the frame decides first focus, Enter, Escape, X and the
title. Nothing a user or an agent sees changes. The twelfth, CatalogPublish, stays as it is.

## Background (verified in code)

- Each of these views builds its own `DialogView`, `DialogContentView` and footer.
- Four api models (`Commit`, `CreateBoard`, `CreateBoardVarsStorage`, `LibrarySetup`) and `TorInfo` keep a
  `viewDisposed` flag that the view sets through `model.disposeView`. After US-2490, `model.isLive` says the same.
- `handleKeyDown` of `CreateBoard`, `CreateBoardVarsStorage` and `LibrarySetup` is only the Enter rule
  (`isDialogSubmitKey`). Only the dialog views call these methods; no adapter or test does.
- `TextareaView` `autoFocus` does one thing: `focusAfterPaint(this.root)` on mount, or when the prop turns true. It does
  not set the caret or the height. `view.root` is the focusable element. So a frame `initialFocus` function that returns
  `view.root` focuses the same element, and a covered dialog no longer takes the focus.
- The frame owns the views given in `views`. The dialog view must not call `child()` for them.
- A dialog view using the frame: build the body, create the frame, `super(props, frame.root)`,
  `this.frame = this.child(frame)`, and `this.frame.mount()` first in `onMount`.
- Views type the model with its exported class. Export the classes of Password, OpenUrl, CreateBoard and
  CreateBoardVarsStorage, and delete the local `type …DialogModel` aliases.
- `ui/` and `api/` are strict (`scripts/typecheck-strict.mjs`); `editors/` is not.

### CatalogPublish stays off the frame

`components/catalog-publish/CatalogPublishDialogView.ts` (also used by BoardPublish) rebuilds its
`DialogContentView` on every state change, has no footer and no Enter rule, takes its first focus from a function, and
sends Escape, X and backdrop to one `closeDialog`. The frame would replace about five lines of wiring and need a new
`render()` in a dialog that publishes to other people, with six test files around it. The cost is higher than the gain.

## What each dialog does (must not change)

`data-name` values, button order, variants, padding and texts stay.

| | Password | OpenUrl | Commit | CreateBoard |
|---|---|---|---|---|
| `data-name` | `password-dialog`, `password-dialog-password`, `password-dialog-confirm`, `password-submit`, `password-cancel` | `open-url-dialog`, `open-url-input`, `open-url-file`, `open-url-cancel`, `open-url-submit` | `commit-dialog`, `commit-branch`, `commit-author-name`, `commit-author-email`, `commit-message` | `create-board-dialog`, `create-board-folder`, `create-board-name`, `create-board-browse`, `create-board-cancel`, `create-board-submit` |
| Result per button | submit: the password; Cancel: `undefined` | Open: `{type:"url", value}` (trimmed); File: `{type:"file"}`; Cancel: `undefined` | action: `{message, name, email, branch, button, buttonLabel}`; Cancel: `undefined` | Create: the board root; Cancel: `undefined` |
| X and Escape | `undefined` | `undefined` | `undefined` | `undefined` |
| Backdrop | nothing | nothing | nothing | nothing |
| First focus today → after | password input → same | textarea → same | message textarea → same | name input if a folder is set, else folder input → same |
| Enter | in either input: submit | textarea: new line | textarea: new line | in either input: submit |
| Ctrl+Enter | as Enter | submit | first non-Cancel button (Meta too) | as Enter |
| Busy and retry | none; a validation error stays in the dialog | none | `committing` disables all but Cancel; `onAction` `false` re-enables | `creating` disables Create; failure: toast, Create again |
| Live-updated | password, confirm, error line | value, Open disabled | inputs, button labels and disabled | inputs, status line, Create disabled |
| Size | 340–500 | 500–800 | width 520 | width 520 |
| Icon | `lock` | `open-file` | `git` | `board` |

| | CreateBoardVarsStorage | LibrarySetup | TorInfo | TrustBoard |
|---|---|---|---|---|
| `data-name` | `create-board-vars-storage-dialog`, `…-path`, `…-browse`, `…-cancel`, `…-submit` | `library-setup-dialog`, `-folder`, `-browse`, `-copy-examples`, `-link`, `-cancel` | `tor-info-dialog` (buttons have none) | `trust-board-dialog` or `board-permission-change-dialog` (buttons have none) |
| Result per button | Create: `true`; Cancel: `undefined` | Link: the folder; Cancel: `undefined` | Close: `undefined`; Reconnect does not close | new: Cancel `false`, Trust Board `true`; changed: `"unregister"`, `"accept"` |
| X and Escape | `undefined` | `undefined` | `undefined` | new: `false`; changed: `undefined` |
| Backdrop | nothing | nothing | nothing | nothing |
| First focus today → after | path input → same | folder input → same | Close → same (`cancel`) | new: Cancel → same; changed: the dialog, no button → same |
| Enter | in the input: submit | in the input: link, if not empty | the focused button | the focused button |
| Ctrl+Enter | as Enter | as Enter | nothing | nothing |
| Busy and retry | `creating` disables Create; failure: toast, again | `linking` disables Link and shows "Linking"; failure: toast, again | Reconnect disabled while `loading` or `reconnecting`; a failure shows a note, again | none |
| Live-updated | path, Create disabled | folder, checkbox, Link label and disabled | whole body, Reconnect | board path |
| Size | width 520 | 400–600 | 460–620 | 420–640 |
| Icon | `lock` | `folder-open` | Tor or globe element | `warning` |

| | EditLink | AddRepository | TranslateText | CatalogPublish (unchanged) |
|---|---|---|---|---|
| `data-name` | `edit-link-dialog`, `edit-link-title`, `-href`, `-category`, `-target`, `-tags`, `-img-src`, `-img-clear`, `-cancel`, `-save` | `add-repository-dialog`, `board-catalog-url`, `-branch`, `-name`, `-add`, `-error`, `repositories-add-cancel` | `translate-text-dialog`, `translation-source`, `-target`, `-progress`, `-start`, `-cancel` | `catalog-publish-*`, `board-publish-*` |
| Result per button | Save: the link record; Cancel: `undefined` | Add: closes when added; Cancel: closes | Start: the controller closes with `"done"`; Cancel: `undefined` | publish outcome |
| X and Escape | `undefined` | `closeDialog` (ignored while busy) | `cancelTranslation` | `closeDialog` |
| Backdrop | nothing | `closeDialog` | nothing | `closeDialog` |
| First focus today → after | title textarea → same | URL input (first focusable) → same | Cancel → same | Cancel |
| Enter | nothing in the fields | the form submits | the focused button | the focused button |
| Ctrl+Enter | save (Meta too) | nothing extra | nothing | nothing |
| Busy and retry | none | fields and buttons disabled; on failure the focused field gets focus back | Start disabled, progress shown | controls disabled |
| Live-updated | all fields, preview, images | fields, disabled, error | title, selects, progress, disabled | all |
| Size | 500–700 | width 550 | min 420 | width 650, max height 80vh |
| Icon | `rename` | none | `confirm` | none |

## Implementation plan

The two groups have disjoint files. Each can be implemented and checked alone.

### Group 1: `ui/dialogs` and `api/dialogs`

#### 1.1 Password (`ui/dialogs/PasswordDialogView.ts`)

- [x] Delete `dialogView`, `contentView`, the two `ButtonView`s, `passwordElement`, `confirmElement`,
  `handleInputKeyDown`, both `this.listen` calls and `focusAfterPaint`.

```ts
const frame = new DialogFrameView({
    name: "password-dialog",
    title,                      // the same mode expression as today
    icon: "lock",
    minWidth: 340,
    maxWidth: 500,
    body: bodyPanel,
    views: [passwordLabel, passwordInput, ...(confirmInput && confirmLabel ? [confirmLabel, confirmInput] : [])],
    buttons: [
        { id: "submit", name: "password-submit", variant: "primary", label: submitLabel, onClick: model.submit },
        { id: "cancel", name: "password-cancel", cancel: true, label: t("dialogs.buttonCancel"),
          onClick: () => { void model.close(undefined); } },
    ],
    onCancel: () => { void model.close(undefined); },
    onSubmit: model.submit,
    initialFocus: () => passwordInput.root.querySelector<HTMLInputElement>("input"),
});
```

  The frame calls `preventDefault()` before `onSubmit`, which the deleted listener comment asked for.

#### 1.2 OpenUrl (`ui/dialogs/OpenUrlDialogView.ts`)

- [x] Remove `autoFocus: true` from the `TextareaView` props, in the constructor and in the `value` binding.
- [x] Frame: `name: "open-url-dialog"`, `views: [textareaView]`, `body: inputPanel`,
  `onKeyDown: model.handleKeyDown`, `initialFocus: () => textareaView.root`, and the buttons from one function:

```ts
function openUrlButtons(model: OpenUrlDialogModel, value: string): DialogFrameButton[] {
    return [
        { id: "file", name: "open-url-file", side: "start", icon: "open-file",
          label: t("dialogs.openUrlFile"), onClick: model.openFile },
        { id: "cancel", name: "open-url-cancel", cancel: true, label: t("dialogs.buttonCancel"),
          onClick: () => { void model.close(undefined); } },
        { id: "open", name: "open-url-submit", label: t("dialogs.buttonOpen"),
          disabled: !value.trim(), onClick: model.submit },
    ];
}
```

  The binding calls `this.frame.setButtons(openUrlButtons(this.model, value))`.

#### 1.3 Commit

- [x] `api/dialogs/CommitDialog.ts`: delete `viewDisposed` and `disposeView`; replace `actionButtonLabel`.

```ts
// before
canClose = async (result?) => { if (this.viewDisposed) return false; … };
submit: …  const closed = await this.close(…); if (this.viewDisposed) return;
export function actionButtonLabel(button: string, branchChanged: boolean): string

// after
canClose = async (result?) => { if (!this.isLive) return false; … };
submit: …  const closed = await this.close(…); if (!this.isLive) return;

/** The message of an action button that creates a branch first; otherwise the button keeps its own label. */
export function actionButtonLabelKey(button: string, branchChanged: boolean):
    "dialogs.commitCreateBranch" | "dialogs.commitPush" | undefined {
    if (!branchChanged) return undefined;
    if (button === DialogButton.commit) return "dialogs.commitCreateBranch";
    if (button === DialogButton.commitAndPush) return "dialogs.commitPush";
    return undefined;
}
```

- [x] `scripting/ai-vision/dialogs/commit.ts`: agents keep the same English strings (`englishMessage` of the two keys
  is `"Create Branch & Commit"` and `"& Push"`). Add this helper and use it in the three places that call
  `actionButtonLabel`:

```ts
import { englishMessage } from "../../../../shared/i18n/t";

function agentLabel(button: string, branchChanged: boolean): string {
    const key = actionButtonLabelKey(button, branchChanged);
    return key ? englishMessage(key) : button;
}
```

- [x] `ui/dialogs/CommitDialogView.ts`: delete `dialogView`, `contentView`, `buttonsPanel`, `buttonViews`,
  `syncButtons`, `disposeButtons`, `this.own(model.disposeView)` and `autoFocus` in both `TextareaView` props.

```ts
function commitButtons(model: CommitDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    const canCommit = !!state.message?.trim() && !!state.branch?.trim();
    const branchChanged = !!state.branch?.trim() && state.branch.trim() !== (state.originalBranch ?? "");
    return (state.buttons ?? ["Commit", "Cancel"]).map((button) => {
        const cancel = button === DialogButton.cancel;
        const key = cancel ? undefined : actionButtonLabelKey(button, branchChanged);
        const label = key ? t(key) : builtInDialogButtonLabel(button) ?? button;
        return {
            id: button,
            label,
            cancel,
            disabled: !cancel && (!canCommit || !!state.committing),
            onClick: cancel
                ? () => { void model.close(undefined); }
                : () => { void model.submit(button, label); },
        };
    });
}
```

  Frame: `name: "commit-dialog"`, `title: state.title ?? t("dialogs.commitTitle")`, `icon: "git"`, `width: 520`,
  `views: [branchInput, nameInput, emailInput, messageInput]`, `onKeyDown: model.handleKeyDown`,
  `initialFocus: () => messageInput.root`. The `branch`, `message`, `buttons` and `committing` bindings call
  `this.frame.setButtons(commitButtons(this.model))`.

**Why `isLive` is right here.** `settleOnClose` disposes the model in the same call that removes the view.

- `canClose` with a running `onAction`: `isLive` is read at entry, while the dialog is open, as `viewDisposed` is today.
- Cancel while committing: `close(undefined)` finds `isLive`, needs no `onAction`, returns `true`; the dialog closes and
  the model is disposed. The buttons stay as today (Cancel is never disabled).
- The second answer: when `onAction` then resolves `true`, `close` calls `onClose` again and the settle-once guard drops
  it (today `onDialogClosed` fires twice). `submit` returns at `!this.isLive`. When it resolves `false`, `submit` also
  returns without writing state.
- A `close` after the dialog is gone returns `false` from `canClose`.
- A rejected `onAction` leaves `committing` set, as today.

#### 1.4 The three `runBusy` models

- [x] `api/dialogs/{CreateBoard,CreateBoardVarsStorage,LibrarySetup}Dialog.ts`: delete `viewDisposed`, `disposeView`,
  `handleKeyDown` and the `isDialogSubmitKey` import. In `browse`, `if (this.viewDisposed)` → `if (!this.isLive)`.

```ts
// CreateBoard, after
submit = async () => {
    const state = this.state.get();
    const folder = state.folder.trim();
    const name = state.name.trim();
    if (!folder || !name) return;          // before runBusy: an empty field must not set the flag
    await this.runBusy("creating", async () => {
        const root = await createBoardFromTemplate(name, folder, state.template);
        if (!this.isLive) return;
        await this.close(root);
    }, (error) => ui.notify(t("dialogs.createBoardError", { error: errMessage(error) }), "error"));
};

// CreateBoardVarsStorage, after
submit = async () => {
    const path = this.state.get().path.trim();
    if (!path) return;
    await this.runBusy("creating", async () => {
        if (!(await fs.exists(path))) await fs.write(path, "{}\n");
        if (!this.isLive) return;
        settings.set("board-vars.file", path);
        await this.close(true);
    }, (error) => ui.notify(t("dialogs.createBoardVarsError", { error: errMessage(error) }), "error"));
};

// LibrarySetup, after
link = async () => {
    const { folderPath, copyExamples } = this.state.get();
    const trimmed = folderPath.trim();
    if (!trimmed) return;
    await this.runBusy("linking", async () => {
        if (!await fs.exists(trimmed)) await fs.mkdir(trimmed);
        if (!this.isLive) return;
        if (copyExamples) await copyExampleScripts(trimmed);
        if (!this.isLive) return;
        settings.set("script-library.path", trimmed);
        await this.close(trimmed);
    }, (error) => ui.notify(t("dialogs.libraryLinkError", { error: errMessage(error) }), "error"));
};
```

Old and new on every exit path (all three):

| Path | Today | With `runBusy` |
|---|---|---|
| empty field | return, flag untouched | same (checked before `runBusy`) |
| second submit while busy | return | same: the flag is set before the first `await` |
| `work` returns because the dialog closed | flag stays set | same |
| failure after the dialog closed | no toast | same (`!isLive` in `runBusy`) |
| failure while open | toast, then flag cleared | same order |
| success | close, flag stays set | same |

As today, a board or folder that is already being created is finished after Cancel; only the answer is dropped.

#### 1.5 The three views

- [x] `ui/dialogs/CreateBoardDialogView.ts`: frame `name: "create-board-dialog"`, `title`, `icon: "board"`,
  `width: 520`, `body: statusPanel`, `views: [folderInput, nameInput, browseButton]`,
  `onSubmit: () => { void model.submit(); }`,
  `initialFocus: () => (model.state.get().folder.trim() ? nameInput : folderInput).root.querySelector<HTMLInputElement>("input")`.
  Buttons `create-board-cancel` (`cancel`) and `create-board-submit` (primary), built by one function from state;
  the `folder`, `name` and `creating` bindings call `setButtons`.
- [x] `ui/dialogs/CreateBoardVarsStorageDialogView.ts`: the same shape; `icon: "lock"`, `width: 520`,
  `views: [pathInput, browseButton]`, first focus the path input; `path` and `creating` call `setButtons`.
- [x] `ui/dialogs/LibrarySetupDialogView.ts`: `icon: "folder-open"`, `minWidth: 400`, `maxWidth: 600`,
  `views: [folderInput, folderLabel, browseButton, copyExamplesCheckbox]`,
  `onSubmit: () => { void model.link(); }`, first focus the folder input. Buttons `library-setup-link` (first, no
  variant) and `library-setup-cancel` (`cancel`); `folderPath` and `linking` call `setButtons`.
- [x] In all three delete `this.own(model.disposeView)`, `focusAfterPaint`, the element fields and `onKeyDown`.

#### 1.6 TorInfo

- [x] `api/dialogs/TorInfoDialog.ts`: delete `viewDisposed` and `disposeView`; each `this.viewDisposed` →
  `!this.isLive`. `postCreate` runs after `showDialog`, when the model is live.
- [x] `ui/dialogs/TorInfoDialogView.ts`: body unchanged.

```ts
function torButtons(model: TorInfoDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    return [
        { id: "close", cancel: true, label: t("dialogs.torClose"),
          onClick: () => { void model.close(undefined); } },
        { id: "reconnect", variant: "primary", label: t("dialogs.torReconnect"),
          disabled: state.loading || state.reconnecting, hidden: state.mode !== "tor",
          onClick: () => { void model.reconnect(); } },
    ];
}
```

  Frame: `name: "tor-info-dialog"`, the same title and `icon` element, `minWidth: 460`, `maxWidth: 620`,
  `views: [spinnerView]`. `syncState` ends with `this.frame.setButtons(torButtons(this.model))`.

#### 1.7 TrustBoard (`ui/dialogs/TrustBoardDialogView.ts`)

- [x] Body unchanged. No `initialFocus`, no `onSubmit`, no `cancelOnBackdrop`.

```ts
const answer = (value: TrustBoardDialogResult) => () => { void model.close(value); };
const buttons: DialogFrameButton[] = change
    ? [
        { id: "unregister", variant: "danger", label: t("dialogs.trustUnregister"), onClick: answer("unregister") },
        { id: "accept", variant: "primary", label: t("dialogs.trustAccept"), onClick: answer("accept") },
    ]
    : [
        { id: "cancel", cancel: true, label: t("dialogs.trustCancel"), onClick: answer(false) },
        { id: "trust", variant: "primary", label: t("dialogs.trustBoard"), onClick: answer(true) },
    ];
const frame = new DialogFrameView({
    name: change ? "board-permission-change-dialog" : "trust-board-dialog",
    title: change ? t("board.permissionChangeTitle") : t("dialogs.trustTitle"),
    icon: "warning",
    minWidth: 420,
    maxWidth: 640,
    body: bodyPanel,
    buttons,
    onCancel: answer(change ? undefined : false),
});
```

**No default becomes more permissive.**

- Focus: new board, the `cancel` button (today the first focusable, which is Cancel). Changed permissions, no button is
  marked `cancel`, so the frame focuses the dialog itself, as today's `initialFocus` does.
- Enter: no `onSubmit`, so only a focused button answers.
- Escape and X: `false` or `undefined`, as today. `request-board-trust.ts` trusts only `true` or `"accept"`.
- Backdrop: nothing.

### Group 2: editor dialogs

#### 2.1 EditLink (`editors/link-editor/EditLinkDialogView.ts`)

- [x] Keep the `display: contents` root, the field views and their `mountChild`, and the two `SubtreeSwap`s.
- [x] Remove `autoFocus: true` from the title `TextareaView`, in `onMount` and in `syncState`.
- [x] Delete the two footer `ButtonView`s, `footer`, `contentView` and `dialogView`.

```ts
const frame = this.child(new DialogFrameView({
    name: "edit-link-dialog",
    title: state.dialogTitle,
    icon: "rename",
    minWidth: 500,
    maxWidth: 700,
    body: bodyPanel,
    buttons: [
        { id: "cancel", name: "edit-link-cancel", cancel: true, label: t("common.cancel"),
          onClick: () => { void this.model.close(undefined); } },
        { id: "save", name: "edit-link-save", variant: "primary", label: t("dialogs.buttonSave"),
          onClick: this.model.save },
    ],
    onCancel: () => { void this.model.close(undefined); },
    onKeyDown: this.model.handleKeyDown,
    initialFocus: () => titleView.root,
}));
this.root.append(frame.root);
frame.mount();
```

  The frame is created after the field views, so the disposal order stays: fields, then dialog.

#### 2.2 AddRepository (`editors/tools-hub/AddRepositoryDialogView.ts`)

- [x] Build the `form`, its labels and the status element in the constructor (moved from `onMount`). This removes the
  placeholder `div` child of `DialogView`.

```ts
const frame = new DialogFrameView({
    name: "add-repository-dialog",
    title: t("tools.addRepositoryTitle"),
    width: 550,
    body: form,
    views: [...inputs, submit, cancel],
    onCancel: model.closeDialog,
    cancelOnBackdrop: true,
    // Without this the frame focuses the dialog: the buttons are in the body, so there is no `cancel` button.
    initialFocus: () => inputs[0].root.querySelector<HTMLInputElement>("input"),
});
```

  `onMount` calls `this.frame.mount()`, adds the `submit` listener, subscribes and renders. No `onSubmit`: the native
  form submit stays.

#### 2.3 TranslateText (`editors/monaco/contributions/translate/TranslateTextDialogView.ts`)

- [x] The body (with its Start and Cancel row) is unchanged.

```ts
const frame = new DialogFrameView({
    name: "translate-text-dialog",
    title: t("translation.dialogTitle"),
    icon: "confirm",
    minWidth: 420,
    body,
    views: [source, target, progress, start, cancel],
    onCancel: model.cancelTranslation,
    // Not the first field: a Select opens its list on focus.
    initialFocus: () => cancel.root,
});
```

  `this.content.setTitle(state.title)` → `this.frame.setTitle(state.title)`. Delete `dialog` and `content`; keep the
  view fields that `sync()` updates, without `this.child`.

## Concerns (resolved)

- **The first focus of the textarea dialogs** moves from `TextareaView` to `DialogView`. The one difference: a covered
  dialog does not take it, which is the epic's rule.
- **The order of disposal** of field views against the dialog changes where the views move into `views`: the frame's
  `DialogView` is disposed first, so focus returns while the content is whole.
- **`actionButtonLabel` returning a key** needs the adapter edit in 1.3, with the same strings for agents.
- **Enter in the Password and LibrarySetup inputs** is now handled on the dialog root instead of on the inputs or in the
  model. The rule function is the same.

## Tests

Existing coverage (not edited, not run):

| Dialog | Tests under `integration-test/tests/` |
|---|---|
| Password | `core/documents/{encryption,save-reload}`, `core/files/files`, `shell/dialogs/dialogs` |
| OpenUrl | `shell/dialogs/entrypoints` |
| Commit | none |
| CreateBoard | `shell/dialogs/later`, `sidebar/boards-discovery`, `boards/lifecycle` |
| CreateBoardVarsStorage | `shell/dialogs/later` |
| LibrarySetup | `shell/dialogs/later`, `shell/dialogs/entrypoints` |
| TorInfo | none (needs Tor) |
| TrustBoard | `shell/dialogs/later`, `boards/permissions`, `boards/lifecycle`, `helpers/boards.mjs` |
| EditLink | `editors/links/link-operations`, `browser/profiles` |
| AddRepository | `tools/tools-hub/repositories` |
| TranslateText | `capabilities/translate` |

- [x] New `integration-test/tests/shell/dialogs/forms.test.mjs` (helpers from `shell-helpers.mjs`), group 1:
  1. **Open URL has the keyboard in its text field and Open is disabled while it is empty.** Press Ctrl+O. The active
     element is inside `[data-name="open-url-dialog"]` and is `[data-name="open-url-input"]`; the
     `open-url-submit` button is disabled; after typing text it is enabled. Cancel.
  2. **Enter in a password confirmation that does not match keeps the dialog open with an error.** Script
     `app.ui.password({ mode: "encrypt" })`, type two different values, press Enter in the second input. The dialog is
     open and shows `Passwords do not match`. Cancel.

Only these two are run, once before the change and once after it:

```
npm run test:ui -- --area shell/dialogs --test "Open URL has the keyboard"
npm run test:ui -- --area shell/dialogs --test "password confirmation that does not match"
```

Both are expected to pass before the change: they guard behavior that the frame must keep.

- Result before: both new tests passed (1/1 each) on the unchanged code.
- Result after: both pass. Also passed one at a time: the five `later` tests, both `entrypoints` tests, link-operations "Clearing the image of a link", repositories "Add action opens the dialog" (`--with git`), translate "Monaco Translate creates".

## Acceptance criteria

- [x] The eleven dialogs build no `DialogView`, `DialogContentView` or footer button views of their own.
- [x] Each of them matches its column in the tables above when opened in the running app. (Not opened: the Tor form of TorInfo; Commit & Push and
  a successful Add repository were not pressed.)
- [x] No `viewDisposed` or `disposeView` is left in `src/renderer/api/dialogs/`.
- [x] Agents read the same Commit button labels as before.
- [x] `npm run typecheck` and `npm run lint` pass.

## Files changed

| File (under `src/renderer/` unless noted) | Group | Change |
|---|---|---|
| `ui/dialogs/{Password,OpenUrl,Commit,CreateBoard,CreateBoardVarsStorage,LibrarySetup,TorInfo,TrustBoard}DialogView.ts` | 1 | on the frame |
| `api/dialogs/CommitDialog.ts` | 1 | `isLive`, `actionButtonLabelKey` |
| `api/dialogs/{CreateBoard,CreateBoardVarsStorage,LibrarySetup}Dialog.ts` | 1 | `runBusy`, `isLive`, Enter handler removed |
| `api/dialogs/TorInfoDialog.ts` | 1 | `isLive` |
| `api/dialogs/{Password,OpenUrl,CreateBoard,CreateBoardVarsStorage}Dialog.ts` | 1 | export the model class |
| `scripting/ai-vision/dialogs/commit.ts` | 1 | label helper |
| `integration-test/tests/shell/dialogs/forms.test.mjs` (new) | 1 | two tests |
| `editors/link-editor/EditLinkDialogView.ts` | 2 | on the frame |
| `editors/tools-hub/AddRepositoryDialogView.ts` | 2 | on the frame |
| `editors/monaco/contributions/translate/TranslateTextDialogView.ts` | 2 | on the frame |

**No change needed:** `uikit/Dialog/*`, `uikit/Textarea/TextareaView.ts`, `components/catalog-publish/*`,
`editors/board-info/BoardPublishDialog.ts`, `editors/link-editor/EditLinkDialog.ts`,
`editors/tools-hub/AddRepositoryDialog.ts`, `TranslateTextPageController.ts`, `api/boards/request-board-trust.ts`,
`api/dialogs/{TrustBoardDialog,dialogs-state}.ts`, the other adapters in `scripting/ai-vision/dialogs/`, i18n catalogs.
