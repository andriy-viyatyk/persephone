# Where UI code lives

Take the first row that fits.

| The code | Lives in |
|---|---|
| is used by one editor only | `src/renderer/editors/<editor-name>/` |
| is a part of the shell: page tabs, menu bar, sidebar, the views of dialogs | `src/renderer/ui/<feature>/` |
| needs the application: `app.*`, the page model, files, file icons, IPC, and several places use it | `src/renderer/components/<folder>/` |
| is what many applications need | the kit: [next section](#the-kit) |
| is Persephone's addition to the kit: its icons, names, texts or menus around a class of the kit | `src/renderer/controls/` |
| has nothing to see: how views are built, owned and filled | `src/renderer/view/` |

A new one in `view/` or `controls/` is rare. Most UI is composed in the folder of its user from what is there. A wrapper that only holds a layout stays there too.

## The kit

[persephone-ui-kit](https://github.com/andriy-viyatyk/persephone-ui-kit) is a git submodule in `ui-kit/`, at a fixed commit, and Persephone compiles its source.
It is a general library: nothing in it is there for Persephone alone. What may go into it, and how, is in
[Writing UI in Persephone](../../src/renderer/controls/CLAUDE.md#when-something-is-missing-in-the-kit).

## Who may import what

ESLint checks these; the zones are in `eslint.config.mjs` and explained in the
[overview](../architecture/overview.md#dependency-rules).

- `view/`: only `core/`, `theme/`, itself and `shared/disposable-store.ts`.
- `controls/`: only `view/`, `core/`, `theme/` and itself. So neither has `app`, `t()` or an editor. What they need comes as a prop or a function.
- `components/`: not `ui/`, not `scripting/`, and of `editors/` only `base/editor-catalog.ts`.
- Nothing outside of `ui/` imports `ui/`. So the model of a dialog is in `api/dialogs/` and its view in `ui/dialogs/`.
- All import the kit by the names of its packages, never by a path into `ui-kit/`.

## Examples

- A slider with marks: not in Persephone. A general slider is in the kit, and the marks are a wish for it.
- A list of files with their icons: `components/file-list/`, as it needs Persephone's file icons.
- A panel that only the Link editor shows: `editors/link-editor/`.
- A form that several settings sections use: `editors/settings/fields/`.
- The menu with Persephone's icons and item ids: `controls/MenuView.ts`, a subclass of the kit's menu.

When a view *could* use `app.*` but the same can be given to it as a prop, give it as a prop.

See also: [Writing UI in Persephone](../../src/renderer/controls/CLAUDE.md), the [folders of `components/`](../../src/renderer/components/CLAUDE.md) and the
[component guide](component-guide.md), which has the steps for a dialog.
