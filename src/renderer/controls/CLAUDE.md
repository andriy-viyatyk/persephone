# Writing UI in Persephone

Persephone draws its UI with **persephone-ui-kit**, a library of its own in the git submodule `ui-kit/`. Around it are two folders:

- `src/renderer/view/`: what every view is built on. `VanillaView`, `KeyedList`, `SubtreeSwap`, `fillSlot`, `nameElement`, `PooledRowHost`.
- `src/renderer/controls/`: what Persephone adds to the kit. Small views, the frame of dialogs, menus, panel and text helpers, and the files
  that load the kit.

Where else UI code may live: [where-ui-code-lives.md](../../../doc/standards/where-ui-code-lives.md).

**Read the page of a component before you use it.** The index with one page for each is `ui-kit/packages/core/docs/index.md`; `dates`, `advanced`,
`av-grid` and `markdown-viewer` have their own `docs/index.md` beside it. Options, members and keys are there and not here.

## What to take

| You need | Take |
|---|---|
| Button, icon button, input, checkbox, switch, radio buttons, tag, dot, spinner, progress bar | `ButtonView`, `IconButtonView`, `InputView`, `CheckboxView`, `SwitchView`, `RadioGroupView`, `TagView`, `DotView`, `SpinnerView`, `ProgressBarView` from `controls/`. In the kit they are only a class on an element |
| An icon button that is there only sometimes | `ToggledIconButton` |
| An input with a label above it, in a dialog | `createInputField` (`input-field.ts`) |
| Select, multi-select, textarea, segmented control, splitter, stack of panels, breadcrumb | the class of the kit, from `@persephone-ui/core` |
| List, tree | `List`, `Tree` of the kit: [below](#lists-and-trees) |
| Tags, path input, category list, tab list, image viewport, minimap, tree with multi-selection | `controls/kit-advanced` |
| Date input | `controls/kit-dates` |
| Table with columns | `AVGrid` from `controls/kit-grid`: [below](#grids) |
| Markdown | `MarkdownView` (`editors/markdown/MarkdownView.ts`); it uses `controls/kit-markdown` |
| Menu, context menu, popover, dialog, toast, progress | never the kit directly: [below](#what-opens-above-the-page) |
| Tooltip | `title` on the element, or `title` of the button view. For more than a text: `setTooltip` of the kit |
| Layout box, line, free space | `createPanelElement`, `createDividerElement`, `createSpacerElement` (`panel-style.ts`) |
| Text with a size and colour | `createTextElement` (`text-style.ts`) |
| Checkbox, choice, path or number that is a setting | the fields in `editors/settings/fields/` with `appSettingsStore`; the steps are in [how-to-add.md](../../../doc/standards/how-to-add.md#a-setting-with-a-checkbox) |
| Toolbar or status bar of an editor | `PageToolbarView`, `TextChromeView`, `EditorStatusBarView` in `editors/base/` |

- Import the kit by the name of its package, `@persephone-ui/core`, never by a path into `ui-kit/` (lint).
- Import `advanced`, `dates`, `av-grid` and `markdown-viewer` through `controls/kit-*.ts`: these files load the stylesheet and the translated texts.
  Something that is missing in their `export` line is added there. `import type` may name the package.
- A small button inside a row of a list is a plain `<button class="pk-icon-button">`, as in `NamespaceList` (`editors/env-vars/EnvVarsBodyView.ts`).

A new small view in `controls/` is right when the kit has only a class for it and it is made in several places. Something with behaviour
that the kit has is not wrapped. A subclass or a function in the folder of its user is enough for one place.

## Writing a view

A view extends `VanillaView` directly. Lifecycle and models: [model-view-pattern.md](../../../doc/standards/model-view-pattern.md); binding, updates and
selectors: [vanilla-views.md](../../../doc/standards/vanilla-views.md).

- **Constructor** (public): makes the root and the children. No listeners, timers or measuring there (lint).
- **`onMount()`**: builds the DOM, mounts the children, `listen()`, `bind()`. **`onUpdate(props)`** changes what is there. It is not a render pass.
- **Each child: `this.child(view)` once, and `mount()` once.** `child()` only makes it yours: it is disposed with you. A view that wasn't mounted is an
  empty element, without an error. So look into the DOM first when something is blank.
- **To remove a child: `releaseChild(view)`.** `dispose()` alone leaves the element in the page.
- Several nodes that come and go: `KeyedList`. One branch of several: `SubtreeSwap`. Don't clear and rebuild: focus, scroll position and typed text are lost.
- Never write into an element that belongs to another view. `fillSlot` owns the host that it is given.
- `hidden` needs help when your stylesheet sets `display` on the element: add `<selector>[hidden] { display: none; }` in the same layer.
  Elements of `createPanelElement` and `createTextElement` and the components of the kit have it.
- Semantic elements: `<button>` for what is clicked, with `type="button"`. Everything works with the keyboard, and the focus ring stays.

### A component of the kit in a view

It has `root`, `mount()`, `update()` and `dispose()`, so `child()` takes it. From `editors/svg/SvgBodyView.ts`:

```ts
const viewport = nameElement(this.child(new ImageViewport({
    src: addressOf(model.host?.state.get().content ?? ""),
    alt: "SVG Preview",
    // …
})), "image-view");
this.root.append(viewport.mount());
this.ownSubscription(model.host.state.subscribe((content: string) => viewport.update({ src: addressOf(content) }), ({ content }) => content));
```

Two kinds of `update`, and mixing them up is the most common mistake:

| | `update` takes |
|---|---|
| Component of the kit | only what changes: `select.update({ value })`. Same value: nothing happens |
| `VanillaView`, also `ButtonView` and `InputView` | **all props**. One that is left out is gone: name, title, handler. Build them in one function for the constructor and `update`, as `inputProps()` in `NamespaceListView` |

- **The kit keeps what the user enters**, and tells you with `onChange`. To refuse a choice give the old value: `update({ value: old })`.
  `CheckboxView`, `SwitchView` and `RadioGroupView` are different: they show a new value only when you give it back.
- **An array is a change when it is another array.** Don't map the items again when nothing in them has changed; `FileListView` and
  `PinnedLinksPanelView` compare first. After a change in place a list has `refresh()`.
- The root of a view may be that of its one component: `super(props, list.root)`, then `this.child(list)` (`FileListView`).

## Names for agents and tests

Scripts, agents and UI tests find elements by `data-name`, see the [UI element contract](../../../doc/architecture/ui-element-contract.md).

- Nearly all views of `controls/`, `createPanelElement` and `DialogFrameView` have `name`. That of `InputView` and `CheckboxView` is on the element around the
  native input.
- For a component of the kit: `nameElement(view, type, name)` of `view/name-element.ts`, which writes `data-type` and `data-name` and returns the view. The type is the
  kind in kebab-case, such as `list`, `select`, `splitter`.
- Give a name to every button, input, list, dialog, menu and popover, also in a small view. Names are English, in kebab-case, and begin with the place: `commit-branch`.
- Items have a name too: `name` of an item of a list, `id` of a menu item, `name` or `id` of a dialog button.
- What the kit draws by itself has fixed names and classes: `ui-kit/packages/core/docs/testing.md`.
- `data-type` and `data-part` (a region inside a view) are for stylesheets and code. Don't style by `data-name`.
- State is an attribute, not a class: the one of HTML or ARIA (`disabled`, `aria-selected`, `aria-pressed`), else `data-…`. Without the state the attribute is gone:
  `data-x="false"` still matches `[data-x]`. `setData` of `view/` does that with `undefined`.

## Texts

- In all folders but `view/` and `controls/` use `t("area.name")` where the view is built, never in a constant of the module.
- `view/` and `controls/` can't import the catalog (lint). A default text there is a key of `control-text.ts`, read with `controlText()`.
- The kit's own texts are translated in `i18n/kit-texts.ts`. A new one is a compile error there until it has a message:
  [localization.md](../../../doc/standards/localization.md#texts-of-controls-and-of-the-kit).
- `label` of a list, select or tree is what a screen reader says. Give it also when no label is seen.

## Icons

- Props of Persephone take an `IconRef`: a name of `theme/icon-registry.ts`, or an element. **Options of the kit take names of the kit's own icons**, so give
  them an element: `icon: createIconElement("git")` from `view/slots.ts`. `MenuView` and `DialogFrameView` do it for you.
- Files and folders: `components/icons/icon-elements.ts`. It loads some later: redraw in `subscribeFileIconElements`.
- **An icon element has one place.** Put into a second one it is gone from the first, without an error. Make it where you use it; a cache has one for each item, as
  `iconOf` in `RootsTree`.
- The kit sizes an icon that lies directly in its button, field or row. Elsewhere give it `width` and `height`.

## Styles

- A stylesheet lies beside its view, which imports it. Everything in it is in a layer: `@layer base, controls, app, editor;`
  (`theme/style-layers.css`). `controls/` uses `controls`, `ui/` and `components/` use `app`, editors use `editor`. The kit is in `controls`, so your rules win
  without tricks. Rules outside of a layer win over everything: don't write any.
- Begin selectors at your own root: `[data-type="file-grid"]` or a class of your own.
- To change a part of the kit use a class or variable that its page describes, below your own root:
  `[data-type="boards-tree"] [data-untrusted] > .pk-list-label`. Never use `--_pk-…`.
- No fixed colours. `--pk-…` for what stands beside the kit's components (surfaces, text, borders, heights, gaps: `ui-kit/packages/core/docs/theme.md`),
  `--color-…` for Persephone's other colours, `color` of `theme/color.ts` in code. Look at it in a dark and in a light theme.
- Pages lie on panels: `createPanelElement({ surface: true })` is a panel of the kit. No panel in a panel, and `--pk-gap-panels` between them.
- `style` from code is for what is measured or calculated, and for the width of a single field. A `className` that is set again removes `pk-…`: use `classList`.
- Details, and the layers of each folder: [coding-style.md](../../../doc/standards/coding-style.md#styling-with-static-css).

## Lists and trees

`List` for rows below each other, `Tree` for branches; both draw only what is in view, also for 100,000 rows. Examples: `PinnedLinksPanelView`
(`editors/link-editor/`) for a list, `GitRefsView` (`editors/git-tree/`) for a tree.

- **A list fills its container, which needs a height.** In a dialog, or with something right below its last row, give it `maxRows` instead.
- Put your own data into the item: `interface FileRow extends ListItem { file: FileListItem }`. Callbacks give you the item.
- `value` is what tells an item from the others. `onChange`: another one is selected. `onOpenItem`: double click or Enter. `selectable: false`: one click opens.
- **Context menu:** `this.own(addListMenu(list, (row) => items))` of `list-rows.ts`, not the kit's `menu`: scripts add their items to Persephone's one.
- `trailing` is a function for long lists. What is there only under the mouse: `trailingVisibility: "hover"`, and the same action in the context menu.
- To draw a row in another way extend the class and override `showItem(element, item)` with `super`. Rows are used again for other items: **write every state each
  time, also that it isn't there** (`RepositoryList`).
- After a drop `indexAfterDrop` gives the new place.
- A tree of files or links is `TreeProviderView`, folders with boards or tools are a `RootsTree`, files below each other are `FileListView`, a table of files `FileGridView`
  (all in `components/`).
- Rows that no list can show, such as tiles or a log: [virtualized views](../../../doc/standards/vanilla-views.md#virtualized-dom-views).

## What opens above the page

The kit puts it into the top layer of the browser and keeps the order: Escape closes the top one, the focus goes back. Write no `z-index`, no Escape listener
and no code that gives the focus back.

**Menu of a button**, from `editors/browser/views/BrowserToolbarView.ts`. The function is asked each time it opens:

```ts
this.pageMenu = this.child(new MenuView({ name: "page-menu", button: this.moreButton.root, placement: "bottom-end", items: () => getPageMenuItems(this.model) }));
```

Without `button` you call `menu.open(anchor)` or `menu.toggle(anchor)`. A menu and a popover have no place in the DOM and no `mount()`.

**Context menu:** add items to the event, `ContextMenuEvent.fromNativeEvent(event, kind).items.push(…)`, and let it go on: no `stopPropagation()`. Persephone shows them
together with those of the places around it. See [context-menu.md](../../../doc/architecture/context-menu.md).

**Popover** with a view in it: `PopoverView`, with `view: (host) => new MyView(…)`. It is made when the popover opens and disposed when it closes, so
forget your reference to it in `onClose`. The view may take `host` as its root, `super(props, host)`: then it is a column that scrolls, and the class of the host stays
(`classList`). When a model keeps in its state whether it is open: `setOpen(open)` and `onDismiss`. Example: `components/pipe-status/PagePipeStatusView.ts`.

**Dialog:** a model, a view with `DialogFrameView`, a registration and an adapter for agents, in the steps of
[Adding a dialog](../../../doc/standards/component-guide.md#adding-a-dialog). Never `ask()`, `askText()` or `new Dialog()` of the kit: agents and scripts wouldn't see them.
Questions are `showConfirmationDialog`, one text is `showInputDialog`. In the frame:

- Views in the body go into `views`. The frame owns and mounts them; don't call `child()` for them.
- Enter does something only with `onSubmit`, in an input with one line. A list, a textarea and a button keep their Enter.
- The focus goes to the `cancel` button, unless you name an element in `initialFocus`: `inputElement` of an `InputView`, `root` of a `Textarea`. For a list it is not its
  root, but `list.root.querySelector<HTMLElement>("[role=listbox]")`, for a tree `[role=tree]`.
- After `frame.mount()` in `onMount()` a `bind` for each part of the state gives the views their values, and `setButtons` the buttons their `disabled` (`CommitDialogView`).
- A list in a dialog: `maxRows`, a `label`, a name by `nameElement`, and `onOpenItem` for a double click and Enter.

**Toast:** `ui.notify(text, type)` of `api/ui.ts`. **Progress over the window:** `createProgress(label).show(promise)` of `controls/progressModel.ts`.

An editor that takes the focus by itself asks `isPageAutoFocusBlocked()` (`api/dialogs/dialogs-state.ts`) first: a dialog, a popover or the sidebar may have the keyboard.

## Grids

`AVGrid.create(element, options)` from `controls/kit-grid`. It isn't a view: `this.own(() => grid.dispose())`. Example: `components/file-grid/FileGridView.ts`; with
editing: `editors/grid/GridBodyView.ts`. `update()` takes only what changes, and has new rows only from a new array. `onGridContextMenu: showGridContextMenu` shows
Persephone's menu. Give it `name` for agents. In a flex column its container needs `minHeight: 0`, or it never gets smaller.
Documentation: `ui-kit/packages/av-grid/docs/index.md`.

## When something is missing in the kit

The kit is for many applications, Persephone is one of them. Read `ui-kit/docs/principles.md` first, then take the first of these that is enough:

1. Do it here: your own class below your own root, a variable, a subclass of the component (`ui-kit/packages/core/docs/extending.md`).
2. The kit gets a class, a state attribute or a hook, and Persephone does the rest.
3. The kit gets a new component made from the basic one, in `advanced`. An option of a basic component is only for what most applications expect.

A change of the kit is made in its repository, by the rules of `ui-kit/CLAUDE.md`, with its tests and documentation. **It is committed and pushed there first, and then
Persephone commits the new pointer `ui-kit`.** The other way round nobody else can build Persephone. Like every commit, both wait for the user's request.

## Before you are done

- `npm run typecheck` and `npm run lint`. They don't see a child without `mount()`, a list without height, an icon that was moved or a wrong layer.
- Look at it in the running application: with the mouse and with the keyboard alone, in a dark and in a light theme, in a narrow window.
