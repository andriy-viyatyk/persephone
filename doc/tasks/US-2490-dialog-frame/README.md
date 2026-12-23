# US-2490: `DialogFrameView`, the dialog lifecycle, and the question dialogs

Epic: [EPIC-262](../../epics/EPIC-262.md) (Design, "Dialog frame"). Finding: UI-2 (part 1) in
[10-uikit-shell.md](../../reviews/code-review-2026-12-21/10-uikit-shell.md).
The focus, Enter and Escape rules of [US-2444](../US-2444-dialog-keyboard/README.md) stay.

Implement after US-2489. This task uses only the public surface of `DialogView` (its props and `isCovered`), so US-2489's
internal changes do not affect it. US-2491 moves eleven of the other 12 dialogs onto the frame.

## Goal

One view owns the scaffolding of a dialog, one place ends a dialog and disposes its model, and the six question dialogs
(Confirmation, Input, Text, NamespaceCollision, RegisterToolset, TreeTransferConflict) use both. Nothing a user sees
changes, except the checkbox fix in step 5.

## Background (verified in code)

- Every dialog view builds `DialogView`, `DialogContentView`, a body panel, a footer and a fragment, and mounts each child.
  Confirmation, Input, Text and Commit each sync a changing button list in their own way.
- `showDialog` / `showPopper` (`api/dialogs/dialogs-state.ts`) never dispose the model. `model.onClose` can run more than
  once (`close` has no guard), which filters the state and sends `onDialogClosed` again.
- **A throwing view cannot break `set`.** `TOneState.stateChanged` dispatches through `ListenerList.dispatchSync`, which
  catches each subscriber's error and rethrows it in a `setTimeout`. So `dialogsState.set` returns even when
  `DialogsView.reconcile` throws. `onDialogClosed.send` isolates its listeners the same way. The only synchronous throw
  left in the close path is `model.dispose()` (a disposer of `own()`), so the resolve goes in a `finally`.
- **`model.dispose()` breaks only `own()` and `schedule`.** It sets `isLive = false` and runs the disposers; `state` still
  reads and writes. No dialog or popper model calls `own()` or `schedule` after its constructor.
- Late writes to a closed model are harmless: `InputDialogModel.press` writes `busy` in a `finally`;
  `TranslateTextPageController` keeps `activeDialog` and may call `setProgress` or `cancelTranslation()` after the close
  (the second close is ignored by the guard in step 2). Popup menu, CSV options, columns options and downloads popup
  models are created for each opening and are not reused.
- `TDialogModel` is also the base of `TextFileModel`, which is never passed to `showDialog`; nothing changes for it.
- `ModelViewSlotHost` can replace a view while the model lives (another constructor registered for the view id), and
  disposes all views on its own disposal. So the **host must not dispose models**; `showDialog` does.
- `ModelViewSlotHost.disposeSlots` skips `slot.root.remove()` when `dispose()` throws; the transparent layer then blocks
  the window.
- `ButtonView.update` does not apply `hidden` (`updateTargetedRestProps` has no `hidden`). The frame sets `root.hidden`.
- Confirmation button ids come from scripts and boards and **may repeat** (today they are keyed by index).
- `uikit/` may import only `core/`, `theme/`, itself and `shared/disposable-store.ts` (`uikitZone`). Labels therefore
  reach the frame already translated.

| Rule | Owner |
|---|---|
| Dialog scaffolding, footer buttons, first focus, submit key | `uikit/Dialog/DialogFrameView.ts` |
| One end of a dialog or popper, model disposal | `api/dialogs/dialogs-state.ts` |
| Busy flag around a model's work | `TDialogModel.runBusy` (`core/state/model.ts`) |
| Which confirmation button has focus | `initialConfirmationButton` (unchanged) |
| Which Enter submits | `isDialogSubmitKey` (unchanged) |

## Implementation plan

### 1. New `src/renderer/uikit/Dialog/DialogFrameView.ts`

- [x] Add the file:

```ts
import { ButtonView, type ButtonViewProps } from "../Button/ButtonView";
import { createPanelElement } from "../Panel/panel-style";
import type { IconRef } from "../shared/slots";
import { VanillaView, type IMountableView } from "../shared/vanilla-view";
import { DialogContentView, type DialogContentProps } from "./DialogContentView";
import { DialogView } from "./DialogView";
import { isDialogSubmitKey } from "./dialog-keys";
import "../Button/Button.css";
import "./Dialog.css";

export interface DialogFrameButton {
    /** Identifies the button view across `setButtons` calls. Ids may repeat. */
    id: string;
    label: string;
    onClick: () => void;
    name?: string;
    variant?: ButtonViewProps["variant"];
    icon?: IconRef;
    disabled?: boolean;
    hidden?: boolean;
    /** The safe answer: it has focus when the dialog opens and no `initialFocus` is given. */
    cancel?: boolean;
    /** Left side of the footer. The footer gets its two groups from the buttons given at construction. */
    side?: "start";
}

export interface DialogFrameProps
    extends Pick<DialogContentProps, "width" | "height" | "minWidth" | "maxWidth" | "maxHeight"> {
    /** `data-name` of the dialog root. */
    name: string;
    title: string;
    icon?: IconRef;
    body: Node | Node[];
    /** Views inside the body. The frame owns them and mounts them in this order. */
    views?: IMountableView[];
    /** Footer buttons. Omit for a dialog whose buttons are part of its body. */
    buttons?: DialogFrameButton[];
    /** Escape and the header X. */
    onCancel: () => void;
    cancelOnBackdrop?: boolean;
    /** Enter in a single-line text input. */
    onSubmit?: () => void;
    /** Runs first for every key; `preventDefault()` stops the frame's Escape and Enter handling. */
    onKeyDown?: (event: KeyboardEvent) => void;
    /**
     * First focus: a button id, or a function that returns an element (nothing: no button). Default: the `cancel`
     * button, else no button. Every first focus goes through `DialogView`, so a covered dialog never takes it:
     * a body element has no `autoFocus` of its own.
     */
    initialFocus?: string | (() => HTMLElement | null | undefined);
    /** Select the text of the focused element. */
    selectInitial?: boolean | (() => boolean | undefined);
}

export class DialogFrameView extends VanillaView<DialogFrameProps> {
    private readonly dialog: DialogView;
    private readonly content: DialogContentView;
    private readonly startHost: HTMLDivElement | undefined;
    private readonly endHost: HTMLDivElement | undefined;
    private readonly buttonViews = new Map<string, ButtonView>();
    private buttons: DialogFrameButton[];
    private built = false;

    public constructor(props: DialogFrameProps) {
        const fragment = document.createDocumentFragment();
        fragment.append(...(Array.isArray(props.body) ? props.body : [props.body]));
        let startHost: HTMLDivElement | undefined;
        let endHost: HTMLDivElement | undefined;
        if (props.buttons) {
            if (props.buttons.some((button) => button.side === "start")) {
                startHost = createPanelElement({ direction: "row", gap: "sm" }, []);
                endHost = createPanelElement({ direction: "row", gap: "sm" }, []);
                fragment.append(createPanelElement(
                    { direction: "row", align: "center", justify: "between", padding: "md" },
                    [startHost, endHost],
                ));
            } else {
                endHost = createPanelElement({ direction: "row", justify: "end", gap: "sm", padding: "md" }, []);
                fragment.append(endHost);
            }
        }
        const content = new DialogContentView({
            title: props.title,
            icon: props.icon,
            onClose: props.onCancel,
            width: props.width,
            height: props.height,
            minWidth: props.minWidth,
            maxWidth: props.maxWidth,
            maxHeight: props.maxHeight,
            children: fragment,
        });
        // `this` does not exist before `super()`. A holder object passes `prefer-const` and `no-this-alias`.
        const holder: { frame?: DialogFrameView } = {};
        const dialog = new DialogView({
            name: props.name,
            onKeyDown: (event) => holder.frame?.handleKeyDown(event),
            onEscape: props.onCancel,
            onBackdropClick: props.cancelOnBackdrop ? props.onCancel : undefined,
            initialFocus: () => holder.frame?.focusTarget(),
            children: content.root,
        });

        super(props, dialog.root);
        holder.frame = this;
        this.startHost = startHost;
        this.endHost = endHost;
        this.buttons = props.buttons ?? [];
        this.dialog = this.child(dialog); // first child: disposed first, so focus is restored while content is whole
        this.content = this.child(content);
        props.views?.forEach((view) => this.child(view));
    }

    /** True when another dialog is above this one; it must not take the focus. */
    public get isCovered(): boolean { return this.dialog.isCovered; }

    /** The element of the first button with this id. */
    public button(id: string): HTMLElement | undefined {
        return this.buttonViews.get(`${id}\u00000`)?.root;
    }

    public setButtons(buttons: DialogFrameButton[]): void {
        this.buttons = buttons;
        if (this.built) this.syncButtons();
    }

    public setTitle(title: string): void {
        this.content.setTitle(title);
    }

    protected onMount(): void {
        this.props.views?.forEach((view) => view.mount());
        this.built = true;
        this.syncButtons(); // before the dialog mounts, so the first focus finds its button
        this.content.mount();
        this.dialog.mount();
    }

    private syncButtons(): void {
        if (!this.endHost) return;
        const count = new Map<string, number>();
        const keyed = this.buttons.map((button) => {
            const index = count.get(button.id) ?? 0;
            count.set(button.id, index + 1);
            return { key: `${button.id}\u0000${index}`, button };
        });
        const live = new Set(keyed.map(({ key }) => key));
        for (const [key, view] of this.buttonViews) {
            if (live.has(key)) continue;
            this.buttonViews.delete(key);
            this.releaseChild(view);
        }
        let start = 0;
        let end = 0;
        for (const { key, button } of keyed) {
            const props: ButtonViewProps = {
                name: button.name,
                variant: button.variant,
                icon: button.icon,
                disabled: button.disabled,
                onClick: button.onClick,
                children: button.label,
            };
            let view = this.buttonViews.get(key);
            if (view) view.update(props);
            else {
                view = this.child(new ButtonView(props));
                view.mount();
                this.buttonViews.set(key, view);
            }
            view.root.hidden = Boolean(button.hidden);
            const inStart = button.side === "start" && this.startHost !== undefined;
            const host = inStart ? this.startHost! : this.endHost;
            const position = inStart ? start++ : end++;
            // Move only when needed: moving a focused button would blur it.
            if (host.children[position] !== view.root) host.insertBefore(view.root, host.children[position] ?? null);
        }
    }

    private handleKeyDown(event: KeyboardEvent): void {
        this.props.onKeyDown?.(event);
        const submit = this.props.onSubmit;
        if (!submit || !isDialogSubmitKey(event)) return;
        // Before the call: submit may close the dialog, and Enter's default action would then press the control
        // that focus is restored to.
        event.preventDefault();
        submit();
    }

    /** Never an affirmative button by itself: the named element, else the cancel button, else the dialog. */
    private focusTarget(): HTMLElement {
        const { initialFocus, selectInitial } = this.props;
        let element: HTMLElement | null | undefined;
        if (typeof initialFocus === "function") element = initialFocus();
        else {
            const id = initialFocus || this.buttons.find((button) => button.cancel)?.id;
            element = id === undefined ? undefined : this.button(id);
        }
        const select = typeof selectInitial === "function" ? selectInitial() : selectInitial;
        if (element && select) {
            element.focus();
            (element as HTMLInputElement).select?.();
        }
        return element ?? this.root;
    }
}
```

A dialog view builds the body, creates the frame, calls `super(props, frame.root)`, keeps `this.frame = this.child(frame)`,
and calls `this.frame.mount()` in `onMount` before its own bindings.

#### What the US-2491 dialogs will use

| Dialog | Footer buttons (order; `cancel` marked **c**) | First focus | Keys | Other |
|---|---|---|---|---|
| Password | `password-submit` primary, `password-cancel` c | function: password input | `onSubmit` | replaces the two input listeners |
| OpenUrl | `open-url-file` `side: "start"` with icon, `open-url-cancel` c, `open-url-submit` disabled | function: textarea view `root` | `onKeyDown` (Ctrl+Enter) | `setButtons` on value |
| Commit | ids are the button strings, Cancel c, others disabled until branch and message | function: textarea view `root` | `onKeyDown` (Ctrl/Meta+Enter) | `setButtons`, width 520 |
| CreateBoard | `create-board-cancel` c, `create-board-submit` primary, disabled | function: folder or name input | `onSubmit` | `setButtons` on folder, name, creating |
| CreateBoardVarsStorage | `create-board-vars-storage-cancel` c, `…-submit` primary, disabled | function: path input | `onSubmit` | width 520; Browse stays in the body (`views`) |
| LibrarySetup | `library-setup-link` (first), `library-setup-cancel` c | function: folder input | `onSubmit` | `setButtons` on folder, linking |
| TorInfo | Close c, Reconnect primary, `disabled`, `hidden` (proxy) | default (Close) | none | icon is a `Node`; `setButtons` from `syncState`; body unchanged |
| TrustBoard | new: Cancel c, Trust Board primary. Changed: Unregister danger, Accept primary, none marked | default (Cancel / no button) | none | `name` and title by mode; body unchanged |
| EditLink | `edit-link-cancel` c, `edit-link-save` primary | function: textarea view `root` | `onKeyDown` (Ctrl/Meta+Enter) | the view creates the frame in `onMount` and appends `frame.root` to its `display: contents` root; dynamic views stay its own |
| AddRepository | none: `<form>` with its submit and Cancel stays the body | function: URL input (**must be named**; today it is the first focusable) | native form submit, no `onSubmit` | `cancelOnBackdrop`, width 550, no icon |
| CatalogPublish | not converted: it stays as it is (the reason is in US-2491) | | | |
| TranslateText | none: Start and Cancel stay in the body (their padding sits inside the body panel) | function: `cancel.root` | none | `views`; `setTitle`; minWidth 420 |

### 2. One end of a dialog: `src/renderer/api/dialogs/dialogs-state.ts`

- [x] Replace `showDialog` and `showPopper`:

```ts
// before
export async function showDialog<R>(data: IDialogViewData): Promise<R> {
    data.internalId = crypto.randomUUID();
    data.model.result = new Promise<R>(resolve => {
        data.model.onClose = res => {
            dialogsState.set(oldState => oldState.filter(item => item !== data));
            onDialogClosed.send(undefined);
            resolve(res as R);
        };
        dialogsState.set(oldState => [...oldState, data]);
    });
    return data.model.result as Promise<R>;
}

// after
/** `R` is read from the model. A dialog can always be dismissed, so the result may be `undefined`. */
type DialogRequest<R> = Omit<IDialogViewData, "model"> & { model: TDialogModel<any, R> };
type PopperRequest<R> = Omit<IPopperViewData, "model"> & { model: TPopperModel<any, R> };

/** The one end of a dialog or popper: the first close wins, the view goes, the model is disposed, the promise settles. */
function settleOnClose<R>(model: TDialogModel<any, R>, remove: () => void): Promise<R | undefined> {
    return new Promise((resolve) => {
        let settled = false;
        model.onClose = (value) => {
            if (settled) return;
            settled = true;
            try {
                remove();
                model.dispose();
            } finally {
                resolve(value);
            }
        };
    });
}

export async function showDialog<R>(data: DialogRequest<R>): Promise<R | undefined> {
    data.internalId = crypto.randomUUID();
    const result = settleOnClose(data.model, () => {
        dialogsState.set((items) => items.filter((item) => item !== data));
        onDialogClosed.send(undefined);
    });
    data.model.result = result;
    dialogsState.set((items) => [...items, data]);
    return result;
}

export async function showPopper<R>(data: PopperRequest<R>): Promise<R | undefined> {
    const result = settleOnClose(data.model, () => {
        const poppers = popperState.get();
        if (poppers.includes(data)) popperState.set(poppers.filter((popper) => popper !== data));
    });
    data.model.result = result;
    popperState.set((items) => [...items, data]);
    return result;
}
```

  `TDialogModel` and `TPopperModel` are type imports.

- [x] `src/renderer/ui/dialogs/ModelViewSlotHost.ts`, `disposeSlots`: move `slot.root.remove();` from the `try` into a
  new `finally` of the same statement. No `model.dispose()` here.

### 3. `runBusy`: `src/renderer/core/state/model.ts`

Used by CreateBoard, CreateBoardVarsStorage and LibrarySetup in US-2491. `core/` is strict.

- [x]

```ts
type BooleanKey<T> = { [K in keyof T]-?: T[K] extends boolean ? K : never }[keyof T];

// in TDialogModel
    /**
     * Run `work` with `state[flag]` set; a second call while it is set does nothing. The flag stays set on success
     * (`work` closes the dialog). On a failure it is cleared and `onError` tells the user, unless the dialog is gone.
     */
    protected async runBusy(flag: BooleanKey<T>, work: () => Promise<void>, onError: (error: unknown) => void): Promise<void> {
        if (this.state.get()[flag]) return;
        this.setFlag(flag, true);
        try {
            await work();
        } catch (error) {
            if (!this.isLive) return;
            onError(error);
            this.setFlag(flag, false);
        }
    }

    private setFlag(flag: keyof T, value: boolean): void {
        this.state.update((draft) => { (draft as Record<keyof T, unknown>)[flag] = value; });
    }
```

  If `BooleanKey<T>` in a parameter makes a subclass unassignable to `IDialogViewData`, use `keyof T`.
  `work` still returns early on `!this.isLive` after its own `await`s; `runBusy` cannot do that for it.

### 4. Inferred result type and casts

`api/`, `ui/` and `core/` are strict (`scripts/typecheck-strict.mjs`); `uikit/` and `editors/` are not.

- [x] Delete the `as Promise<…>` after `showDialog` and write the return type on the function where it had none:

| File | Return type | Note |
|---|---|---|
| `ConfirmationDialog.ts` | `Promise<string \| undefined>` | `Promise<string>` was wrong: Escape answers `undefined`. Consumers only compare or `?? null` |
| `InputDialog.ts` | `Promise<InputResult \| undefined>` | |
| `TextDialog.ts` | `Promise<TextDialogResult \| undefined>` | |
| `NamespaceCollisionDialog.ts` | `Promise<boolean>`, `async`, `return (await showDialog(…)) === true` | `boolean` was wrong for a cancel; `board-namespace.ts` keeps its type |
| `RegisterToolsetDialog.ts` | declared `Promise<boolean>` kept, same `=== true` | |
| `TreeTransferConflictDialog.ts` | `Promise<TreeTransferConflictChoice \| undefined>` (unchanged) | |
| `CommitDialog.ts`, `PasswordDialog.ts` | `Promise<CommitResult \| undefined>`, `Promise<string \| undefined>` | |
| `OpenUrlDialog.ts`, `CreateBoardDialog.ts`, `LibrarySetupDialog.ts` | declared types kept | |
| `TrustBoardDialog.ts`, `editors/link-editor/EditLinkDialog.ts` | declared types kept | |
| `TorInfoDialog.ts` | `openInfoDialog`: `Promise<void>` | `return result;` |

  `showPopper<void>` calls, `showDialog<"done" | undefined>` in `TranslateTextPageController` and the dialogs without
  casts need no edit.

### 5. The six dialogs

`data-name` values, button order, variants, padding, sizes and texts stay as they are.

| | Confirmation | Input | Text | NamespaceCollision | RegisterToolset | TreeTransferConflict |
|---|---|---|---|---|---|---|
| `data-name` | `confirmation-dialog` | `input-dialog`, `input-dialog-input`, `input-dialog-radio`, `input-dialog-error` | `text-dialog` | `namespace-collision-dialog` | `register-toolset-dialog` | `tree-transfer-conflict-dialog`, `…-apply-all`, `tree-transfer-{overwrite,keep-both,skip,cancel}` |
| Result per button | the button id | `{ value, button, buttonLabel, selectedOption }` | `{ text: editorText, button, buttonLabel }` | Cancel `false`, Register anyway `true` (primary) | Cancel `false`, Register `true` (primary) | `{ action, applyToAll }`; Cancel: `cancelTransfer()`, `undefined` |
| X and Escape | `undefined` | `undefined` | `undefined` (Escape via `model.handleKeyDown`) | `false` | `false` | `model.cancel` |
| Backdrop | nothing | nothing | nothing | nothing | nothing | `model.cancel` |
| First focus today → after | `initialConfirmationButton`, else no button → same | input, selected if `selectAll` → same | dialog root, then Monaco → same | Cancel (first focusable) → Cancel (`cancel`) | Cancel → Cancel (`cancel`) | Cancel → Cancel (`cancel`) |
| Enter | the focused button | in the input: `defaultButton`, else first; not when empty without `allowEmpty` | Monaco's | the focused button | the focused button | the focused button |
| Ctrl+Enter | nothing | nothing | Monaco's | nothing | nothing | nothing |
| Busy | none | `submit`: input read-only, submit button disabled, input focused | none | none | none | none |
| Live-updated | title, message, buttons | message, value, error, busy, buttons, radio | title, text, readOnly, options, buttons | namespace, root | details, tool lines | checkbox (new, below) |
| Size | 300–800 | 340–800 | width `\|\| 600`, height `\|\| 400` | 420–640 | 440–680 | none |
| Icon | `confirm` | `confirm` | `confirm` | `warning` | `warning` | none |

The one difference for a covered dialog: the input field is no longer focused behind another dialog (`focusAfterPaint`
ignored that; `DialogView` does not). That is the epic's rule.

- [x] **Confirmation** (`ui/dialogs/ConfirmationDialogView.ts`). Remove `dialogView`, `contentView`, `buttonsPanel`,
  `buttonViews`, `syncButtons`, `disposeButtons`.

```ts
function frameButtons(model: ConfirmationDialogModel): DialogFrameButton[] {
    return ((model.state.get().buttons ?? []) as DialogButtonDefinition[]).map((button) => ({
        id: button.id,
        label: dialogButtonLabel(button),
        onClick: () => { void model.close(button.id); },
    }));
}

// constructor
const frame: DialogFrameView = new DialogFrameView({
    name: "confirmation-dialog",
    title: state.title ?? t("dialogs.confirmationTitle"),
    icon: "confirm",
    minWidth: 300,
    maxWidth: 800,
    body: createPanelElement({ direction: "column", paddingX: "xxl", paddingY: "xl" }, [messageElement]),
    buttons: frameButtons(model),
    onCancel: () => { void model.close(undefined); },
    initialFocus: () => {
        const { buttons = [], defaultButton } = model.state.get();
        const id = initialConfirmationButton(buttons as DialogButtonDefinition[], defaultButton);
        return id === undefined ? undefined : frame.button(id);
    },
});
super(props, frame.root);
this.frame = this.child(frame);

// onMount
this.frame.mount();
this.bind(this.model.state, (state) => state.message, (message) => { this.messageElement.textContent = message; });
this.bind(this.model.state, (state) => state.title,
    (title) => this.frame.setTitle(title ?? t("dialogs.confirmationTitle")));
this.bind(this.model.state, (state) => state.buttons, () => this.frame.setButtons(frameButtons(this.model)));
```

- [x] **Input model** (`api/dialogs/InputDialog.ts`). Export the class. Delete `closed`, the constructor and the
  `isDialogSubmitKey` import. In `press`: `() => this.isLive` for `isOpen`, `!this.isLive ? false : await this.close(result)`,
  and `if (!this.isLive)` in the `catch`. Replace `handleKeyDown`:

```ts
    /** Enter in the input. */
    submitDefault = (): void => {
        const state = this.state.get();
        if (!state.buttons?.length || (!state.allowEmpty && !state.value?.trim())) return;
        void this.press(state.defaultButton || normalizeDialogButton(state.buttons[0]).id);
    };
```

  `isLive` gives what `closed` gave: `close` has no `canClose`, so it calls `onClose` in the same synchronous turn, and
  `onClose` disposes the model before `close` returns. Every path that closes the dialog (button, X, Escape, agent,
  board controller) goes through `close`. Nothing reads the flag between those two points.

- [x] **Input view.** Use `InputDialogModel` instead of the local type. Remove `KeyedList`, `buttonViews`, `buttonsPanel`,
  `buttonProps`, `syncButtons`, `focusAfterPaint`.

```ts
const frame = new DialogFrameView({
    name: "input-dialog",
    title: state.title ?? t("dialogs.inputTitle"),
    icon: "confirm",
    minWidth: 340,
    maxWidth: 800,
    body: radioPanel ? [inputPanel, radioPanel] : inputPanel,
    views: radioGroupView ? [inputView, radioGroupView] : [inputView],
    buttons: frameButtons(model),
    onCancel: () => { void model.close(undefined); },
    onSubmit: model.submitDefault,
    initialFocus: () => inputView.root.querySelector<HTMLInputElement>("input"),
    selectInitial: () => model.state.get().selectAll,
});

function frameButtons(model: InputDialogModel): DialogFrameButton[] {
    const state = model.state.get();
    return ((state.buttons ?? []) as DialogButtonDefinition[]).map((button) => ({
        id: button.id,
        label: dialogButtonLabel(button),
        disabled: Boolean(state.busy) && state.submit?.button === button.id,
        onClick: () => { void model.press(button.id); },
    }));
}
```

  The view still keeps `inputView` and `radioGroupView` as fields to update them (the frame owns them; no `this.child`).
  The `busy` and `buttons` bindings call `this.frame.setButtons(frameButtons(this.model))`; `busy` still focuses the input.

- [x] **Text view.** Body is `editorPanel`; `onKeyDown: model.handleKeyDown`, `onCancel: () => model.close(undefined)`,
  `initialFocus: () => undefined` (the shell holds the keyboard until Monaco takes it). Buttons:
  `{ id, label, onClick: () => model.close({ text: model.editorText, button: id, buttonLabel: label }) }`. `onMount`:
  `this.frame.mount()`, then create and mount `MonacoEditorHostView` as today, with
  `onMount: (host) => { if (!this.frame.isCovered) host.getEditor().focus(); }`. Delete `buttonViews`, `syncButtons`,
  `disposeButtons`.
- [x] **NamespaceCollision, RegisterToolset views.** Body is `bodyPanel`; buttons
  `{ id: "cancel", label, cancel: true, onClick: () => model.close(false) }` and
  `{ id: "register", label, variant: "primary", onClick: () => model.close(true) }`; `onCancel: () => model.close(false)`.
  Drop the two button fields. The bindings stay (`detailsElement.parentElement` is still the body panel).
- [x] **TreeTransferConflict view.** `body`, `views: [checkbox]`, `onCancel: model.cancel`, `cancelOnBackdrop: true`,
  buttons with `id` = action or `"cancel"`, `name` = today's `data-name`, `cancel: true` on Cancel. Delete the
  `disposeView` call and the empty `onDispose`. Fix the checkbox: it is a controlled `CheckboxView` that nothing updates,
  so today it never shows as checked and cannot be unchecked. Add after `frame.mount()`:

```ts
this.bind(this.model.state, (state) => state.applyToAll, (checked) => this.checkbox.update({
    name: "tree-transfer-conflict-apply-all", checked,
    children: t("dialogs.treeTransferApplyToAll"), onChange: this.model.setApplyToAll,
}));
```

- [x] **TreeTransferConflict model.** In the constructor add
  `this.own(() => signal.removeEventListener("abort", this.abortHandler));` after `addEventListener`. Delete `disposeView`,
  and the `removeEventListener` in `choose` (the close removes the listener). `cancel` still reads
  `this.signal`.
- [x] `npm run typecheck`, `npm run lint`. Open each of the six once (below).

## Opening each dialog for a manual check

Use throwaway files, folders and boards.

| Dialog | How |
|---|---|
| Confirmation | script: `await app.ui.confirm("Q", { buttons: ["Keep", "Delete"] })`, or Ctrl+W on a modified tab |
| Input | `await app.ui.input("Name", { value: "a", selectAll: true })`, or F2 (Rename) on an Explorer file |
| Text | `await app.ui.textDialog({ title: "T", text: "x", buttons: ["OK"] })` |
| Password | `await app.ui.password({ mode: "encrypt" })` |
| OpenUrl | `+` (new page) menu → Open URL, or `call pages.openFileWithDialog` |
| Commit | Git Tree page of a throwaway repository → Changes → stage a file → Commit |
| CreateBoard | Boards sidebar panel → Create board |
| CreateBoardVarsStorage | Settings → board variables storage → Create |
| LibrarySetup | Settings → Script library → Browse |
| TorInfo | Tor browser page → info button in the toolbar; proxy form: the proxy chip of a proxied profile page |
| TrustBoard | open an untrusted throwaway board and trust it; changed form: add a permission to its manifest and reopen |
| NamespaceCollision | trust two throwaway boards that declare the same env-variables namespace |
| RegisterToolset | `call tools.createToolset("name", "<throwaway folder>")` |
| TreeTransferConflict | Explorer: drag a file onto a folder that has a file of the same name |
| EditLink | Links editor → add or edit a link; or the Browser's bookmark star |
| AddRepository | Tools page → search repositories → Add repository (`repositories-add-open`) |
| CatalogPublish | Board Info of a board → Publish (or Push / Release) |
| TranslateText | text page toolbar → Translate (needs a translation provider) |

## Statements that become false

- [x] `src/renderer/uikit/CLAUDE.md`, Rule 5, first bullet. After "or return the dialog root to focus no button" add:
  "A dialog built on `DialogFrameView` does not take the first focusable element: it focuses the button marked `cancel`,
  or no button; name another with `initialFocus`." In the second bullet, after "(`uikit/Dialog/dialog-keys.ts`)" add
  "; `DialogFrameView` does this when the dialog passes `onSubmit`".
- [x] `doc/standards/component-guide.md` (the `DialogView` paragraph): replace "Dialog-specific Enter behavior may remain
  on the input, and" with "A dialog on `DialogFrameView` passes `onSubmit` for Enter;".

Nothing else in `doc/standards/` or `doc/architecture/` becomes false.

## Concerns (resolved)

- **Repeated button ids:** keyed by id and occurrence, so `["A", "A"]` still shows two buttons.
- **A dialog whose view constructor or mount throws** stays in `dialogsState` and never settles. That is today's behavior
  and is not changed: a dialog "ends" only through `close`.
- **`first close wins`:** `close` still returns `true` for a second call; only the effect is ignored.
- **Initial focus runs again** when a dialog above closes and this one takes the focus back, so `selectAll` selects again.
- **`TreeTransferConflict` with an already aborted signal** never closes by itself; unchanged.

## Tests

Existing coverage: `shell/dialogs/dialogs.test.mjs` (confirm, input, text, two dialogs),
`shell/dialogs/keyboard.test.mjs` (focus, Enter, no button for unknown labels), and the dialog steps in `shell/tabs`,
`sidebar/explorer`, `tools/mneme` and `capabilities/translate`. None needs an edit, so none of them is run.

- [x] New `integration-test/tests/shell/dialogs/lifecycle.test.mjs` (helpers from `shell-helpers.mjs`):
  1. **A dialog answered twice settles once with the first answer.** Script
     `confirm(…, { buttons: ["First", "Second"] })`, then write its answer and the answer of a following
     `confirm("next")`. In one `window.screen.evaluate`, click First and then Second. The first answer is `First`, the
     "next" dialog is open and unanswered, and only one dialog is in the DOM.
  2. **Repeated button labels are both shown.** `confirm(…, { buttons: ["Same", "Same"] })`: two buttons, neither
     focused; clicking the second answers `Same`.

Only the new tests of this epic are run, once before the change and once after it:

```
npm run test:ui -- --area shell/dialogs --test "settles once"
npm run test:ui -- --area shell/dialogs --test "Repeated button labels"
```

Both are expected to pass before the change: they guard behavior that the frame must keep.

- Result before: both passed (1/1 each).
- Result after: both passed (1/1 each). The 12 tests of `dialogs.test.mjs` and `keyboard.test.mjs` also passed, one by one.

## Acceptance criteria

- [x] The six dialogs build no `DialogView`, `DialogContentView` or button list of their own.
- [x] Each of them matches its column in the step 5 table when opened in the running app.
- [x] A closed dialog or popper model has `isLive === false`; its promise settles once.
- [x] No `as Promise<…>` follows a `showDialog` call.
- [x] A dialog view that throws while it is disposed leaves no overlay behind.
- [x] `npm run typecheck` and `npm run lint` pass.

## Files changed

| File (under `src/renderer/` unless noted) | Change |
|---|---|
| `uikit/Dialog/DialogFrameView.ts` (new) | the frame |
| `api/dialogs/dialogs-state.ts` | one end, disposal, inferred result |
| `core/state/model.ts` | `runBusy` |
| `ui/dialogs/ModelViewSlotHost.ts` | remove the root in `finally` |
| `api/dialogs/{Confirmation,Input,Text,NamespaceCollision,RegisterToolset,TreeTransferConflict}Dialog.ts` | casts; Input and TreeTransfer model cleanup |
| `api/dialogs/{Commit,CreateBoard,LibrarySetup,OpenUrl,Password,TorInfo,TrustBoard}Dialog.ts`, `editors/link-editor/EditLinkDialog.ts` | casts only |
| `ui/dialogs/{Confirmation,Input,Text,NamespaceCollision,RegisterToolset,TreeTransferConflict}DialogView.ts` | on the frame |
| `uikit/CLAUDE.md`, `doc/standards/component-guide.md` | two corrections |
| `integration-test/tests/shell/dialogs/lifecycle.test.mjs` (new) | two tests |

**No change needed:** `DialogView.ts`, `DialogContentView.ts`, `Dialog.css`, `dialog-keys.ts`, `Dialog.story.ts`,
`dialog-types.ts`, `dialog-view-registry.ts`, `register-dialog-views.ts`, `DialogsView.ts`, `PoppersView.ts`,
`board-dialog-controller.ts`, `scripting/ai-vision/dialogs/*` (they read the same state and call `close`, `press`,
`choose`, `cancel`, `setApplyToAll`), `TranslateTextPageController.ts`, `eslint.config.mjs`, i18n catalogs.
