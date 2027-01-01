# Component guide

How to write views, and what to take from persephone-ui-kit: [Writing UI in Persephone](../../src/renderer/controls/CLAUDE.md). Read it first. Where a new view
goes: [Where UI code lives](where-ui-code-lives.md). This page has the steps for a dialog, and the rules for a view that others use.

## Adding a dialog

A dialog is a model, a view on the shared dialog frame, a registration, an adapter for agents and its
text. The paths below are under `src/renderer/` unless they start with `src/`. The named example is the
Open URL dialog: `api/dialogs/OpenUrlDialog.ts`, `ui/dialogs/OpenUrlDialogView.ts` and
`scripting/ai-vision/dialogs/open-url.ts`. For a confirmation or a single text input, call the existing
`showConfirmationDialog` (`api/dialogs/ConfirmationDialog.ts`) or input dialog
(`api/dialogs/InputDialog.ts`) instead of writing one.

1. **Model**, `api/dialogs/XDialog.ts`: an id symbol, the state interface, the result type and a
   `showXDialog()` function. `undefined` as result means the user dismissed the dialog.

   ```typescript
   export const openUrlDialogId = Symbol("openUrlDialog");
   export type OpenUrlDialogResult = { type: "url"; value: string } | { type: "file" } | undefined;

   export class OpenUrlDialogModel extends TDialogModel<OpenUrlDialogState, OpenUrlDialogResult> {
       submit = () => {
           const value = this.state.get().value?.trim();
           if (value) this.close({ type: "url", value });
       };
   }

   export function showOpenUrlDialog(): Promise<OpenUrlDialogResult> {
       const model = new OpenUrlDialogModel(new TComponentState({ value: "" }));
       return showDialog({ viewId: openUrlDialogId, model });
   }
   ```

   `showDialog` reads the result type from the model, so no cast is needed. Work that keeps the dialog
   open uses `runBusy`; a dialog that must not close on failure returns `false` from `canClose` (the
   Commit dialog). After an `await`, check `isLive`. Register listeners with `own()`.

2. **View**, `ui/dialogs/XDialogView.ts`: build a `DialogFrameView`
   (`controls/DialogFrameView.ts`) with `name` (the dialog's `data-name`), `title`, `icon`, `body`,
   `views` (the body's views, which the frame mounts and owns), `buttons` and `onCancel`. Pass
   `frame.root` to `super()`, keep the frame with `this.child(frame)` and call `frame.mount()` in
   `onMount()`. Bind state there; update the body views and call `frame.setButtons()` when a label or
   `disabled` changes. The frame owns the footer, the close button, Escape, Enter and first focus: do not
   write them by hand. Give each input, list and button a `name`. The frame scrolls `body` when the window
   is small. A class of the kit such as `Textarea` or `List` goes into `views` like any other view.

3. **Focus and keys.** Mark the safe button with `cancel: true`: it gets the first focus unless you name
   another with `initialFocus` (the example focuses its textarea). Without either, the first field is focused.
   `onSubmit` handles Enter from a single-line text input only; without it Enter does nothing there. Other
   keys, such as the example's Ctrl+Enter, go through `onKeyDown`. More in
   [What opens above the page](../../src/renderer/controls/CLAUDE.md#what-opens-above-the-page).

4. **Register the view.** A dialog in `ui/dialogs/` adds one line to
   `ui/dialogs/register-dialog-views.ts`. A dialog that belongs to a lazily loaded editor calls
   `registerDialogView` in its own model module, so it stays in the editor's chunk
   (`editors/link-editor/EditLinkDialog.ts`). **A missing registration passes typecheck and lint:** opening the
   dialog shows a "could not be shown" toast and its
   promise resolves `undefined`, as after Escape. The same when the view throws.

5. **Agent view.** Add an adapter in `scripting/ai-vision/dialogs/` (descriptor, `title`, `buttons`,
   `click`, `cancel`) and its row in `adapterFactories` in `scripting/ai-vision/dialogs/index.ts`. A
   disabled button must throw on `click`, as in the view. **Missing adapter fails silently:** agents see
   an `UnknownDialog`, which they can only cancel. **Button labels in the adapter are written
   separately from the view, so a renamed button also drifts silently.** Never expose a secret through
   an adapter. See [ai-vision descriptors](ai-vision-descriptors.md).

6. **Text.** Add keys to `src/shared/i18n/en/dialogs.ts` (the example has `openUrlTitle`,
   `openUrlPlaceholder`, `openUrlFile`; its buttons reuse `buttonCancel` and `buttonOpen`) and use
   `t()` in the view. **A missing translation fails silently** (English is shown): add the language packs
   as [localization](localization.md) describes and run `npm run i18n:check`.

## A view that others use

For views in `controls/`, `components/` and shared folders of editors.

- **File:** `<Name>View.ts` with the class `<Name>View` and its `<Name>Props`, its stylesheet `<Name>.css` beside it. Import from that file, and add no barrel files.
- **Root:** one element for the life of the view, with `data-type` in kebab-case and the `name` of the props as `data-name`: `nameElement` writes both.
- **Props say what they are for**, as in the kit: `variant`, `size`, `tone`, `disabled`, `loading`, `items`, `value`, `onChange`, `onClick`, `icon`, `placeholder`, `title`. A yes or no
  is an adjective that is `false` by default. No `style` and no `className`: something that is missing becomes a prop with a meaning.
- **Attributes and listeners** of the native element that the view passes on: `NativeProps` ([attributes](vanilla-views.md#native-attributes)).
- **The owner has the value.** A view reports a change with `onChange` and shows what the owner gives back by `update`.
- **Icons** are an `IconRef`, other contents `SlotContent`; a text is a `string`.

`DotView` (`controls/DotView.ts`) is a complete small one:

```typescript
export class DotView extends VanillaView<DotProps> {
    public constructor(props: DotProps) {
        super(props, document.createElement("span"));
        this.root.className = "pk-dot";
    }

    protected onMount(): void {
        this.applyProps();
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, tone, color, size, title } = this.props;
        nameElement(this, "dot", name);
        setData(this.root.dataset, "tone", tone);
        setData(this.root.dataset, "size", size);
        // …
    }
}
```

Every prop is applied in `onUpdate` too, also that it is not there any more. A prop, or a field of an item, that is never applied raises no error.

### Views in a view

- `child()` passes nothing on. Keep the children whose contents can change, and update each of them in the one method that shows the state.
- A view of a higher layer comes in as a function, and not as an import or a finished element: `(host) => IMountableView`, as `view` of `PopoverView`. Who calls it owns,
  mounts and disposes what it returns.
- `children` and other slots belong to the view that has them: give it all nodes together. What is appended behind its back is lost at the next update.

### Removing something

After you remove an export, search for its name and for its file, also in stylesheets and documents: neither the compiler nor the build reports an export
without use, or a selector without an element.
