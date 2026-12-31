# Component Creation Guide

> Read this before creating a new UI component. For the full set of UIKit authoring rules (data-attribute state model, controlled-component contract, trait-based data binding, naming conventions, design tokens, file template), see [`src/renderer/controls/CLAUDE.md`](../../src/renderer/controls/CLAUDE.md) — that file is the canonical reference.

## Where to put your component

Walk the decision tree from the top. Stop at the first match.

| Question | Answer | Location |
|----------|--------|----------|
| Does only this editor use it? | Yes | `src/renderer/editors/<editor-name>/components/` *(private to that editor)* |
| Is it part of the app shell — page tabs, sidebar, navigation bar, dialog — and unique to Persephone? | Yes | `src/renderer/ui/<feature>/` *(not a reusable component — owned by the screen)* |
| Does it depend on `app.*` APIs, the page model, file system, or the scripting system? | Yes | `src/renderer/components/<existing-keep-folder>/` *(valid: `icons/`, `page-manager/`, `file-search/`, `tree-provider/`, `file-list/`, `file-grid/`, `git-tree/`)* |
| Otherwise — reusable primitive with no app coupling | | `src/renderer/uikit/<ComponentName>/` *(canonical home for new reusable components)* |

See [/doc/standards/uikit-vs-components-split.md](./uikit-vs-components-split.md) for the permanent contract that defines what belongs in `uikit/` vs `components/`.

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
   write them by hand. Give each input and button a `name`, and import the stylesheet of a component whose
   view does not do it. The frame
   scrolls `body` when the window is small; a button row inside `body` gets `data-part="dialog-actions"`.

3. **Focus and keys.** Mark the safe button with `cancel: true`: it gets the first focus unless you name
   another with `initialFocus` (the example focuses its textarea). Without either, no button is focused.
   `onSubmit` handles Enter from a single-line text input only; other keys, such as the example's
   Ctrl+Enter, go through `onKeyDown`. See [UIKit Rule 5](../../src/renderer/controls/CLAUDE.md#rule-5--focus-trap-modal-dialogs-only).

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

## Authoring rules

**UIKit primitives** follow the rules in [`src/renderer/controls/CLAUDE.md`](../../src/renderer/controls/CLAUDE.md). Briefly:

- **Rule 1** — `data-type` (required) + `data-*` state attributes on the root element; style state via scoped attribute selectors, never via state classes. Components use co-located static CSS.
- **Rule 2** — controlled components only; the view never owns the component's primary value.
- **Rule 3** — list/collection props accept `T[] | Traited<T[]>`; resolve with `resolveTraited(items, KEY)` at the top.
- **Rule 4** — roving tabindex inside keyboard-navigable widgets (Toolbar, Tree, ListBox, SegmentedControl, Tab bar).
- **Rule 5** — focus trap inside modal dialogs.
- **Rule 6** — native composition: `this.child(view)`, `KeyedList`, `fillSlot`.
- **Rule 7** — co-located static CSS only; do not add runtime styling imports. Do not add `style=` / `className=` **on a UIKit component** (exception: `src/renderer/ui/` chrome). The `style`/`className` half of the rule scopes to UIKit components, not to raw HTML elements — an inline style object on a plain `<img>` or `<div>` in app code is fine, and is the intended escape hatch when a one-off element needs sizing that no UIKit primitive covers.
- **Rule 8** — model-view pattern (`TComponentModel`) once a component exceeds the small-and-readable threshold.
- **Rule 9** — a component exposes a framework-free `VanillaView`; follow the lifecycle, ownership, model-driver, and structural-helper contract in [`model-view-pattern.md`](./model-view-pattern.md) and [`vanilla-views.md`](./vanilla-views.md).
- **Primitive attribute contract** — never override a UIKit primitive's generated `data-type`; its CSS is keyed by that value. Use an additive class or a separate data attribute for app-specific state.
- **Icon slots** — use `IconRef` for icon-bearing props. It is `IconName | Node`: pass a registry name string where possible, or a freshly built DOM node for an icon that is not in the registry. Use plain `string` for text-bearing props, and reserve `SlotText` for the small set of props that genuinely accept rich native slot content.

Two traps are part of the contract: claiming a child view does not mount it, so call `mount()` exactly
once before inserting or returning its root; and a root whose CSS sets `display` needs a same-layer
`<root-selector>[hidden] { display: none; }` counter-rule so `.hidden = ...` remains effective. The full
lifecycle and styling details live in `controls/CLAUDE.md`.

`DialogView` owns the shared Escape boundary. Its `onKeyDown` callback runs first for every key;
when it calls `preventDefault()`, the dialog does not invoke `onEscape`. Otherwise an Escape key
prevents the browser default and invokes `onEscape`, while other keys only reach `onKeyDown`.
A dialog on `DialogFrameView` passes `onSubmit` for Enter; dialogs embedding Monaco may keep
their own keyboard boundary when the generic contract would interfere with editor handling.

Dialogs, menus, popovers and the Menu Bar give focus back themselves through `captureFocus()` in
[`uikit/shared/focus-restore.ts`](../../src/renderer/uikit/shared/focus-restore.ts); callers keep no copy. A new
surface that takes the focus uses `captureFocus()`; any other restore calls `restoreFocus()` instead of
`element.focus()`. This marks the synchronous `focusin` event as
programmatic so focus-based consumers such as tooltips do not treat teardown as a new user action.

Native attribute props are compatibility surfaces, not permission to forward every browser
attribute forever. A component may replace a broad `Omit<Native...>` with an explicit `Pick` only
after sweeping its callers, stories, and targeted setter paths; preserve every key that is
actually forwarded and keep component-owned callbacks/fields separate from native attributes. If a
live native event prop is retained, include it in the view's targeted update path as well as the
initial mount pass; otherwise a caller that changes the handler after construction will keep the
old listener. Component-owned callbacks must be removed from residual props so they are not also
installed on the root DOM element.

`ListBox` exposes `onItemDoubleClick(item, index)` for row-level double-click behavior. The item is
the original source value and the index is the resolved row index; section and disabled rows do not
emit it. A double-click still produces the normal click-selection callbacks, so the double-click
handler is additive and is appropriate for actions such as opening or revealing an item.

When `isSelected` reads caller-owned mutable state, replace the predicate when its answers change,
or pass a changing `selectionSignal` alongside the stable predicate. `selectionSignal` is an identity-
based invalidation input that repaints every row; it does not store or interpret the selection value.
`MultiListBox` uses it to notify its `ListBox` when the externally held selected-key set changes.

`TreeProps.repaintSignal` is the equivalent global invalidation input for Tree cell renderers that
read external values through stable callbacks. A changed signal repaints every row; keep local
inputs such as active index in Tree's local repaint group. `list-filter.ts` owns shared label
matching and parallel item/source filtering. `list-navigation.ts` owns the shared key-to-index
calculation, while each component explicitly supplies its clamp or wrap policy and retains its own
open, commit, and cancellation behavior.

When a parent composes a dynamic native child, `child()` establishes ownership only; it does not
forward later model or prop changes. Retain children whose rendered output can change and update
each of them from current state in the parent's `sync()`/`onUpdate()` path. Reviewing the update
calls for sibling asymmetry is a useful check; an unretained local child by itself is not evidence
of a defect when its props are static or it is held in another collection.

When the child implementation belongs to another layer, pass a caller-supplied factory such as
`(host, initialProps) => IMountableView` instead of returning a raw `Node` or importing the concrete
child across the layer boundary. `IMountableView` combines the owned root/disposal contract with a
mount method. The receiving view claims the returned handle with `child()`, mounts it, sends later
typed projections through its `update()` method, and releases it with the same ownership path.
`PopoverView` requires `contentView(host)` for its native content; Category item views use the same
pattern while `CategoryEditor` retains the editor-specific imports.

Views that expose a native `children` slot own that host. Pass the child nodes through the slot and
retain stable nodes when the slot may be refilled; do not append directly into the other view's
root. A slot implementation may replace all direct children during an update, which would remove
anything appended behind its contract.

The icon registry is the neutral boundary for reusable components. `IconName` is derived from the
single registry record in `src/renderer/theme/icon-registry.ts`. Use
`createIconElement(name, props?)` for a registry icon. For an icon component that is not in the
registry, use `createIconComponentElement(icon, props?)` from `theme/icons.ts`; `SvgIconComponent`
is a builder contract with a required `createElement` function and optional `viewBox`, not a
callable framework component. Language/file resolution lives in
`components/icons/language-icon-resolver.ts` and `icon-elements.ts`; DOM builders are passed as
native elements rather than framework-node icon values. Native callers use the icon builders from
`components/icons/icon-elements.ts` or `theme/icons.ts`; there is no generic UIKit `Icon` face.

DOM icon nodes are single-use resources: appending one to a second host moves it and leaves the
first host without an icon. Build the node at the point of use; ordinarily do not cache, memoise,
hoist, or share one node between rows, menus, buttons, or views. A narrow exception is a cache that
owns one node per logical item and never has two simultaneous consumers. Such a cache still
represents movable ownership: a direct-node consumer may skip refilling only when both the node
identity and `node.parentNode === host` match. Identity alone is not proof that virtualization has
left the node in the current host. If a statically supplied registry name is wrong, TypeScript
rejects it and the runtime resolver throws if the type boundary has been bypassed.
Runtime-sourced names must be validated at their boundary and use the visible icon placeholder; an
empty `<svg>` is never a valid fallback.

`SlotContent` is the native slot-content type exported by `view/fill-slot.ts`; it accepts
text, DOM nodes, and arrays of those values. `fillSlot` owns replacement and cleanup for a
view-owned DOM region. When the requested native nodes are already the host's exact direct
children, it preserves them in place while still advancing its generation; text content is not
compared. Framework values are not part of the UIKit slot contract; slots carry native text and
DOM nodes.

For a `Tree` row's right-side content, use `renderTrailing` for a slot value that may be rebuilt,
and `trailingElement` for a stable, caller-owned DOM node. The direct-node form is identity-aware:
the row can short-circuit when the same node remains assigned **and still has the row's host as its
parent**, avoiding needless slot teardown and reattachment. Pooled rows can move a cached node to a
different cell, so a matching node identity with a different parent must refill the host. Keep the
node owned by the caller and do not share one node between rows simultaneously.

For persistent context beside a `Tree` row's primary label, use the opt-in `getSecondaryLabel`
callback. It receives the source item and row level and returns `SlotContent`; `undefined`, `null`,
or `false` leaves no secondary host in the row. The default row renderer owns a separate host and
attaches or detaches it as pooled rows are repointed, so callers returning DOM nodes must keep each
node reusable and must not share one node between simultaneous rows. `TreeProviderView` adapts
this callback for provider items and caches reusable non-fragment nodes by item href.

`Tree` supports consumer-owned expansion through `expanded` and `onExpandedChange`. Supplying
`expanded` makes the supplied map authoritative; the callback receives the complete proposed map
for an operation. For trees whose children are fetched on demand, use `getHasChildren` to advertise
unloaded children and handle expansion through `onExpandChange`, then update `items` when the
children arrive. The tree renders the data it receives and does not load children itself.

`ListBox` uses the same trailing-slot contract. Set `trailingVisibility: "hover"` when trailing
content is a per-row action rather than persistent row information; it is hidden at rest and shown
on row hover or focus, while the default `"always"` keeps status or selection content visible.
Because the ListBox trailing host is `display: contents`, the hover opacity is applied to its
children rather than to the host itself.

For text slots, prefer `string` whenever callers supply data text. `SlotText` documents an
intentional rich-content exception; it is not a way to make every public prop framework-shaped. An
arbitrary subtree belongs in `children` or a named child slot and should cross a future view
boundary as a mounted subtree, not as a framework-specific callback.

### Removing a symbol

After removing a face, type or constant, search its symbol and its importers again: typechecking and
production builds do not detect an unused face or barrel. Import UIKit components from their defining
files; only DataGrid and Menu retain `index.ts` surfaces.

**Persephone-coupled components** (the KEEP folders inside `components/`) may import `api/`, `core/`, and `theme/` directly — that's the criterion for living in `components/` at all. They should still use UIKit primitives (`Button`, `Tooltip`, `IconButton`, `Panel`, …) for primitive rendering rather than re-implementing them. New pure primitives go to `src/renderer/uikit/`; the `components/` folders do not receive them.

### Storybook stories

Storybook stories are records consumed by the in-app component gallery. Declare a story with
`Story<P>`, where `P` is the props surface sent to its native demo view:

```ts
const buttonStory: Story<ButtonDemoProps> = {
    id: "button",
    name: "Button",
    section: "Bootstrap",
    view: ButtonDemoView,
    props: [/* PropDef names must be keys of ButtonDemoProps */],
};
```

Stories use `view: VanillaViewCtor<P>`. New demos should use a story-local `VanillaView` when the
demo needs layout context, sample content, state, or event handlers. Its constructor creates only the
stable root; create and mount child DOM and child views in `onMount()`, claim owned children with
`child()`, and release structural replacements before rebuilding them. A story's `PropDef<P>` names
are checked as `keyof P & string`, so the generic should describe the actual demo props, including
demo-only controls.

The heterogeneous story registry uses the intentionally erased `AnyStory` type; keep each story's
concrete generic at its declaration and do not replace the registry's typed array with an ad hoc cast.

`previewChildren` returns a native `Node`. A provider that supplies multiple siblings must return
one persistent element (usually a `display: contents` wrapper), never a `DocumentFragment`. Use
`editors/storybook/story-props.ts`'s `prepareStoryProps()` for verification or other rendering
paths; it is the single preparation path for empty enum values, managed values, synthetic icon
controls, and generated children.

## Naming conventions

UIKit components and Storybook demos use framework-free `VanillaView` implementations with a
`View.ts` suffix.

- Component name — PascalCase (`Button`, `MultiSelect`).
- File name — `<ComponentName>View.ts` inside the component's own subfolder.
- `data-type` attribute — kebab-case matching the component name (`data-type="multi-select"`).
- `name?: string` debug prop — every UIKit primitive accepts it and emits it as `data-name="…"` on the same root element that carries `data-type`; see `controls/CLAUDE.md` for the naming contract.
- For prop-naming guidelines, see the **Naming conventions** section in [`controls/CLAUDE.md`](../../src/renderer/controls/CLAUDE.md).

## Component file template

Use the template at the bottom of [`controls/CLAUDE.md`](../../src/renderer/controls/CLAUDE.md) — single
native root, co-located static CSS, `data-type` + `data-*` state, and `name?: string` debug prop.
