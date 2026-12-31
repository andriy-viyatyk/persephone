# US-2688: Clean-up after persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md)

## Goal

What the migration to persephone-ui-kit has left without use is gone, and what stays in `src/renderer/uikit/` is only what Persephone adds to the kit.

## Part 1: without use (implemented)

- [x] **Components.** `Divider`, `Spacer` (now `createDividerElement`, `createSpacerElement` in `Panel/panel-style.ts`), `TruncatedText` (one use, now a tooltip there),
  `SelectableRow`: the repositories (`tools-hub/RepositoryList.ts`) and the namespaces of a `.env.json` file are lists of the kit.
- [x] **Options** that nobody gives: of the panel (`inset`, `borderLeft`, `borderRight`, `shadow`, `disabled`, `dimmed`, `hideWhenEmpty`), button, icon button, input, radio group,
  tag, popover, help icon, theme preview.
- [x] **Helpers.** `shared/dom-props.ts` is `NativeProps`: it writes an attribute only when its prop has changed, so what a menu or popover writes to the button stays.
  `list-navigation`, `drop-target-tracker` and the `Traited` wrapper of lists are gone; `drag-enter-counter` is in `components/tree-provider/`, which alone uses it.
- [x] **Colours.** 28 colours of the themes that nothing reads. A custom theme that sets one of them is loaded, with a warning in the console. `app.themes.contrast()` measures the status
  texts on the background of a page (`error-text/bg-default`).
- [x] **Texts.** 81 English messages without use, and they and four older ones in all language packs.
- [x] **Styles.** Selectors of elements that are gone; imports of `Panel.css` and `Text.css` beside the helper that loads them.
- [x] The dependency `@floating-ui/dom` (Excalidraw brings its own).
- [x] Repaired on the way: the layer of `BoardToolbar.css` had the wrong name; a long list of namespaces went over the edge of the page; the line in the bar of the MCP Inspector had no height.

An icon is now a direct child of an icon button. A view that changes the icon itself gives the button an element of its own as `icon` (`PageTabView`).

## Part 2: name and shape of the folder

Open: the user decides.

## Not tried

Browser sessions popover, a repository with an error, boards with a breadcrumb in their toolbar, dropping files on the folder view, custom themes, production build, Linux.
