# EPIC-293: Persephone moves to persephone-ui-kit

## Status

**Status:** Completed
**Created:** 2026-12-31
**Completed:** 2027-01-01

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
| US-2679 | The submodule, with the button and the icon button | Done |
| [US-2680](#us-2680-the-storybook-editor-is-dropped) | The Storybook editor is dropped, as the kit has a storybook | Done |
| US-2681 | Small controls: checkbox, radio, switch, slider, segmented control, tag, dot, spinner, progress bar, input, textarea, label | Done |
| US-2682 | All that lies above the page: popover, menu, tooltip, dialog, notification, progress, split button | Done |
| US-2683 | Lists: list, select, multi-select, category list, breadcrumb, path, tags and date input | Done |
| US-2684 | The frame: panels, toolbars, splitters, collapsible panels, tabs of the browser page | Done |
| US-2685 | Tree and Explorer | Done |
| US-2686 | Data grid | Done |
| US-2687 | Markdown viewer, search, minimap, image viewport | Done |
| US-2688 | Clean-up: components, options, colours and texts without use; `uikit/` divided into `view/` and `controls/` | Done |
| — | Code review of the epic ([done 2026-12-31](../reviews/ui-kit-review-2026-12-31.md)); its fixes and the UI tests are [EPIC-294](EPIC-294.md) | Done |
| US-2698 | Completion: developer documents | Done |
| US-2699 | Completion: user guides and What's New | Done |
| US-2700 | Completion: 102 new texts in 17 languages | Done |
| US-2701 | Completion: review of what has changed since the review of 2026-12-31, and what was left open | Done |
| US-2702 | Completion: production build, tried out with 549 UI tests | Done |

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

What was left for the end is done (US-2698 to US-2702). What is still open is in the [backlog](../tasks/backlog.md#follow-ups-from-epic-293-and-epic-294-persephone-ui-kit).

## Notes

### 2026-12-31
- Order decided by the user: Persephone first, then boards, because this epic will still change the kit.
- Tried: Persephone's TypeScript accepts the kit's source but for 10 small errors, 11 with strict null checks. They are repaired in the kit.
- Persephone's window sets the `--p-*` colours already (`src/renderer/theme/p-vars.ts`), and the heights of controls are the same.
