# EPIC-293: Persephone moves to persephone-ui-kit

## Status

**Status:** Active
**Created:** 2026-12-31
**Completed:**

## Overview

Persephone's UIKit has been rebuilt as libraries of their own in [persephone-ui-kit](https://github.com/andriy-viyatyk/persephone-ui-kit):
rounded components on rounded panels, with Persephone's colours and sizes. This epic puts them into Persephone, component by component, until
nothing of the old components is left. Boards get the kit after this epic, not in it.

## Goals

- Persephone draws its UI with the kit, from the kit's source, which is a git submodule at a fixed commit.
- What an agent, a script or a test uses to find an element (`data-name`, `data-type`, `data-part`) stays.
- The old components, their stylesheets and the package `av-grid` are gone at the end.
- Persephone can be released from `upcoming-v5.0.28` at any time while this is going on.

## Linked Tasks

| Task | Title | Status |
|------|-------|--------|
| [US-2679](../tasks/US-2679-ui-kit-ground/README.md) | The submodule, with the button and the icon button | Implemented |
| [US-2680](#us-2680-the-storybook-editor-is-dropped) | The Storybook editor is dropped, as the kit has a storybook | Implemented |
| [US-2681](../tasks/US-2681-ui-kit-small-controls/README.md) | Small controls: checkbox, radio, switch, slider, segmented control, tag, dot, spinner, progress bar, input, textarea, label | Implemented |
| [US-2682](../tasks/US-2682-ui-kit-floating/README.md) | All that lies above the page: popover, menu, tooltip, dialog, notification, progress, split button | Implemented |
| [US-2683](../tasks/US-2683-ui-kit-lists/README.md) | Lists: list, select, multi-select, category list, breadcrumb, path, tags and date input | Implemented |
| [US-2684](../tasks/US-2684-ui-kit-frame/README.md) | The frame: panels, toolbars, splitters, collapsible panels, tabs of the browser page | Implemented |
| [US-2685](../tasks/US-2685-ui-kit-tree/README.md) | Tree and Explorer | Implemented |
| [US-2686](../tasks/US-2686-ui-kit-grid/README.md) | Data grid | Implemented |
| [US-2687](../tasks/US-2687-ui-kit-markdown/README.md) | Markdown viewer, search, minimap, image viewport | Implemented |
| [US-2688](../tasks/US-2688-ui-kit-clean-up/README.md) | Clean-up: components, options, colours and texts without use; `uikit/` divided into `view/` and `controls/` | Implemented |
| — | Code review of the epic ([done 2026-12-31](../reviews/ui-kit-review-2026-12-31.md)); its fixes and the UI tests are [EPIC-294](EPIC-294.md) | Done |
| US-2698 | Completion: developer documents | Done |
| US-2699 | Completion: user guides and What's New | Done |
| US-2700 | Completion: 102 new texts in 17 languages | Done |
| [US-2701](../tasks/US-2701-second-review/README.md) | Completion: review of what has changed since the review of 2026-12-31, and what was left open | Done |
| [US-2702](../tasks/US-2702-production-build/README.md) | Completion: production build, tried out with 549 UI tests | Done |

A task gets its number and its document when its turn comes, because each one changes what the next one finds.

## Design (binding for the tasks)

1. **The old components are dropped, not wrapped** (user, 2026-12-31). What has behaviour, such as select, menu, popover, dialog, tree, is used as the
   kit's class directly, where it is needed; the old class is deleted. The kit's `View` has `root`, `mount`, `update` and `dispose`, so
   `this.child(...)` takes it. Its `update` takes only what changes, the old ones take everything.
   **What is only a stylesheet in the kit** (button, icon button, input, checkbox, panel) has no class there. For these a small view of
   Persephone's own stays, with `name`, icon, click and `VanillaView`, as they are made in more than 80 files.
2. **The attributes for finding elements stay:** `data-type`, `data-name`, `data-part`, `data-disabled`. `data-variant` and `data-size` get the
   kit's words, as the kit draws by them; nothing outside of the UIKit reads them on a button.
3. **The kit's stylesheets are in the layer `uikit`.** Without a layer they would win over every rule of Persephone.
4. **Only package names are imported** (`@persephone-ui/core`), never a path into `ui-kit/`, so the kit can come from npm later. ESLint checks it.
5. **The kit is a general library, not Persephone's** (user, 2026-12-31). Something that is missing there goes through `ui-kit/docs/principles.md` before it is
   added: common functionality goes into the component; for something specific the component gets a stable class, a state attribute or a hook, and Persephone does
   the rest; rich functionality becomes a second component made from the basic one, in the kit's package `advanced`. What only Persephone has stays here: page tabs, tree providers, Mermaid. The folder `uikit/` stays for Persephone's own parts; whether it gets another name and shape is
   decided when cleaning up, when it is known what is left in it.
6. **The old stylesheet goes in the task that replaces the component.** An option that means nothing any more is removed with its uses.
7. **What lies above the page is exchanged in one task.** The kit puts it into the browser's top layer, and its dialogs are native modal ones. An old
   menu opened from a new dialog would be behind it and couldn't be clicked.
8. **The kit's commit is pushed first**, then Persephone's pointer to it.

### US-2680: The Storybook editor is dropped

Decided by the user on 2026-12-31. Gone: `editors/storybook/`, all `*.story.ts`, the page `storybook-page`, the editor id `storybook-view`, its texts in
all languages, its icon, and the UIKit's toolbar, which only stories used. It is done first, so that no story has to be adapted.

## How the work is done

- In the main folder `C:\projects\persephone` (user, 2026-12-31), so that the user sees every change in their own running `npm start`. Before that it
  was a worktree. For its own checks Claude opens a second window from the same dev server, with the profile `dev`.
- On the branch `ui-kit`, from `upcoming-v5.0.28`, which is merged into it from time to time. It goes back when Persephone looks like one piece
  again and has been reviewed.
- Claude does the work, with Opus agents where one is needed, and no Codex (user, 2026-12-31).
- The user looks at each task in the running application before the next one starts.

### Completion is done once, at the end

Decided by the user on 2026-12-31, for this epic only. It replaces [task-completion.md](../standards/task-completion.md) for the single tasks, because
nearly all of the renderer is touched, and much of it several times.

- **Not per task:** `/review`, `/document`, `/userdoc`, translations, moving tasks to `completed.md`. A finished task stays `[ ]` (implemented, not reviewed).
- **No UI tests until the end** (user): none is written, changed or run. Afterwards all are updated and the full suite is run.
- **Still per task:** `npm run typecheck`, `npm run lint`, a build when the bundler is concerned, and a look at what was changed in a running Persephone.
- **In between, write down what the end needs:** the list below gets what a task leaves open, such as a document that is wrong now or something
  that UI tests look for and that is gone.
- **The branch isn't merged and nothing is released from it before the review**, unless the user decides otherwise.

### Left for the end

- `npm run docs:check` names files and types in the documents that are gone; it isn't run as a gate until then.
- Documents that name the storybook: `doc/architecture/`, `doc/standards/` (component guide), `src/renderer/controls/CLAUDE.md`,
  `assets/guides/scripting/api/editors.md`.
- UI tests: `[data-active]` on an icon button is now `aria-pressed` or `data-tone`; `data-size` is `small` or not there, `data-variant` has the kit's words.
- UI tests and guides: `grid-search-clear`, `link-editor-search-clear`, `edit-link-img-clear` and `board-toolbar-control-<id>-clear` are gone (the kit's x is
  `.pk-clear`). `data-checked`, `data-invalid` and `data-has-start`/`-end` are gone: the native `checked` and `aria-invalid`. `data-type="checkbox"` and `"radio"`
  are on the `<label>` around the native input. A segment is a `<label>` with a radio button.
- UI tests, after US-2682: `data-type="menu-row"` and `menu-list` are `.pk-menu-item` and `.pk-menu-list` (`data-name` stays), `[data-type="tooltip"]` is `.pk-tooltip`,
  `dialog-content` and `alert-item` are gone, buttons in the footer of a dialog are `.pk-dialog-buttons > button` without `data-type`. A row of a menu has
  `aria-disabled` and `data-active` instead of `data-disabled` and `data-hovered`.
- UI tests, after US-2683: `data-type="list-item"` is `.pk-list-item`, `[data-selected]` is `aria-selected`, `[data-active]` stays; rows of links keep the name
  `link-row`; `list-box` is `list`, `file-list` or `open-tabs`; `category-list-root` rows are `.pk-list-item`; `edit-link-category` is the input itself;
  `file-list-search-clear` is `.pk-clear`; pinned links are rows of the list `pinned-links-list`, without `pinned-item`.
- UI tests, after US-2684: `data-type="panel"` of toolbars is `toolbar`; `collapsible-panel` has the attribute `open` instead of `data-state`, its header is a
  `summary.pk-panel-header`; `browser-tabs-root [data-tab-item]` is `browser-tabs-list .pk-tab` (`.pk-tab-close`, `.pk-tab-add`); `[data-type="splitter"]` stays.
- UI tests, after US-2685: `data-type="tree-item"` is `.pk-list-item` (`data-name="tree-row"` in the Explorer and its relatives), `[data-selected]` is `aria-selected`, `[data-state="open"]` is
  `aria-expanded`, `.tree-chevron` is `.pk-list-arrow`. `tree-provider-folder-retry` is only there when old items are still shown; else "Retry" is a button in `[data-note]`. The search finds from the
  first letter on, and folders too. Boards and tools: `data-type` is `boards-tree` and `tools-tree` on the tree itself.
- UI tests, after US-2686: classes `avg-…` are `pk-grid-…`, `[data-type="data-grid"]` is gone (`data-name` is on the grid itself, `git-tree` and `file-grid` are around it), the Edit Columns
  button is `grid-edit-columns`, and its grid has no `visible` and `newFilterType`; a filter is `.pk-grid-filter-popover` with `.pk-list-item` rows, and no `avg-text-filter-…`.
- UI tests, after US-2687: `.markdown-block` is `.pk-markdown`, `md-block-actions` is `.pk-markdown-buttons` with "Copy" as its first button (`md-block-open` stays a `data-name`), `.highlighted-text` is a highlight of the
  browser without elements (ask `page.editor.totalMatches`), headings have `data-anchor` and no `id`, parts of the minimap are `.pk-minimap-mark` and `.pk-minimap-copy`, `image-container` and `zoom-indicator` are
  `.pk-image-viewport-content` and `.pk-image-viewport-bar`. The find bar of a Markdown page is always there, hidden while it is closed.
- UI tests and guides, after US-2688: `tabs-panel-host` is `browser-tabs-root` (guides `editors/browser/layout.md`, `network-and-agent.md`); rows of repositories are `.pk-list-item` and keep their names, `aria-selected` instead of `data-selected`; an icon is a direct child of
  its icon button. `app.themes.contrast()` has other names for the status texts.
- Documents that describe the old Markdown view: `doc/architecture/`, `src/renderer/controls/CLAUDE.md`; user guides `editors/markdown.md`, those of the image, SVG and Mermaid pages.
- Documents that describe the old grid: `src/renderer/controls/CLAUDE.md`, `src/renderer/components/CLAUDE.md`, `doc/architecture/`; user guides about the Grid editor (filters, columns) and `page.editor.filters`.
- Documents that describe the old tree: `doc/architecture/` (trait-system, key-files, secondary-views), `doc/standards/`, `src/renderer/components/CLAUDE.md`; user guides about the Explorer's search and keys.
- Documents that describe the old frame: `secondary-views` (header host), `browser-editor`, `component-guide`, `src/renderer/controls/CLAUDE.md`; user guides with pictures or descriptions of
  the side panels and browser tabs.
- Documents that describe the old lists: `doc/architecture/` (context-menu, overview, trait-system, ui-element-contract, secondary-views/panels,
  key-files/ui-theme), `doc/standards/` (component-guide, uikit-vs-components-split, vanilla-views), `src/renderer/components/CLAUDE.md`.
- Translations: the new texts in `uikit` (`resetZoom` is gone there), `mneme.searchMode`, `shell.resizeGroupedPages` and `browser.tabs`, in all languages.
- Documents that describe the old overlays: `src/renderer/controls/CLAUDE.md`, `doc/architecture/context-menu.md`, `ui.d.ts` (`notifyProgress` says "centered").
- `src/renderer/controls/CLAUDE.md` is still the authoring guide of the old components: rewrite it for `view/` and `controls/`. `doc/standards/uikit-vs-components-split.md` needs a new name and content; `data-type`, layer and path
  names with `uikit` in `doc/architecture/`.
- Layer `components` of `PagePipeStatusView.css` and `PipeStageListView.css` isn't in the order of `style-layers.css`, so it wins over all others.
- A page of the Storybook editor that is still open in a saved session: what the user sees on start.
- UI tests, after EPIC-294: `tree-provider-folder-retry` is `[data-name="try-again"]` in the tree, in a row below the folder; Enter in a field of the Commit, Edit Link and Publish dialogs does nothing; the arrow of a split
  button is the menu's button (`aria-expanded`). New tests worth writing: an edit after an editor was switched survives an end that wasn't normal; the focus stays in the Explorer after a click on a file.
- Translations, after EPIC-294: `uikit.selectFound`, `uikit.countOfAll`, `uikit.resize`, `uikit.yearFarAway`, `browser.searchHistory`, `browser.navigationHistory`.
- `recordsToCsv` in `core/utils/csv-utils.ts` has no caller, and with it the package `csv-stringify`; look first whether a guide offers it to scripts.
- Documents, after EPIC-294: `doc/standards/localization.md` and `doc/architecture/key-files/ui-theme.md` describe `control-text.ts` as it was; `doc/architecture/context-menu.md` (is `stopPropagation` in it?).

## Notes

### 2026-12-31
- Order decided by the user: Persephone first, then boards, because this epic will still change the kit.
- Tried: Persephone's TypeScript accepts the kit's source but for 10 small errors, 11 with strict null checks. They are repaired in the kit.
- Persephone's window sets the `--p-*` colours already (`src/renderer/theme/p-vars.ts`), and the heights of controls are the same.
