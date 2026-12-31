# US-2679: The submodule, with the button and the icon button

## Status

**Status:** Implemented, seen by the user; reviewed at the end of the epic
**Started:** 2026-12-31
**Priority:** High
**Epic:** [EPIC-293](../../epics/EPIC-293.md)

## Goal

Persephone gets persephone-ui-kit as a git submodule and draws its first two components with it. The button is small, but it is in 81 files and the
icon button in 73, so it shows whether the way works before the larger components follow.

## Background

- `ButtonView` and `IconButtonView` (`src/renderer/uikit/Button/`, `IconButton/`) are the only places that make `data-type="button"` and
  `"icon-button"`. The kit has no class for a button, only a stylesheet: `class="pk-button"` on a native `<button>`.
- The kit's names are resolved to its source by `vite.aliases.ts` and `paths`, in the kit itself; Persephone does the same.
- Colours: `installPVarBridge()` sets `--p-*` on `:root`. The kit calculates its `--pk-*` from them.
- `style-layers.css` has the order `base, uikit, app, editor`. `global-styles.ts` sets font and size of native buttons without a layer.

## What changes for the eye

| Today | With the kit |
|---|---|
| `default`: ground of the page, hardly seen on it | a light tint of the text colour, seen on every ground |
| `link` (47 uses): blue text with an edge | the same normal button. It was an ordinary action in most places |
| `ghost`: no ground | `quiet`: no ground until the mouse is over it |
| `primary`, `danger` | the same, rounder |
| `background: "light"` / `"dark"` (74 uses, some of other components) | not needed for buttons, as the tint fits every ground |
| Icon button: only its icon changes colour under the mouse | gets a rounded ground |
| Icon button `md`: icon of 20 px | 16 px, as everywhere |
| Icon button `active`: coloured icon | two things, see below |

`active` has two meanings today. **Switched on** (word wrap, compact view, sorting, tools of the image editor) becomes `aria-pressed`, which the kit
fills with the accent and a screen reader says. **Something is there** (page is bookmarked, a download runs, a tab plays sound) keeps a coloured icon
without a ground: the kit's icon button gets `data-tone` for it, as tag and dot have, with the new tone `accent`.

## Implementation plan

### In the kit (its own commit, pushed first)

- [x] The 11 places that don't compile with Persephone's settings: `av-grid` (6), `core` (`DualCalendar.ts`, `format.ts`, `Tree.ts`),
      `markdown-viewer/src/table.ts` (2). Its `npm run typecheck` checks with settings like Persephone's too, so this doesn't come back.
- [x] `data-tone` for `pk-icon-button`, tone `accent`, story and page for agents.
- [x] An icon in a wrapper: `ButtonView` puts icon and text into two `display: contents` elements when the text is more than plain text, and the
      kit's rules only know `> svg`.

### The ground

- [x] Submodule `ui-kit/` at the root, `https://` address, no branch tracking.
- [x] `vite.renderer.config.ts`: the kit's names, taken from the submodule's `vite.aliases.ts`, so there is one list. Watch `ui-kit/packages`, leave out
      its `dev`, `docs`, `apps`, `dist`.
- [x] `tsconfig.json`: `paths` to the source. `typecheck-strict.mjs` needs no change: it reports only its own folders.
- [x] `src/renderer/uikit/kit.css`: imports the kit's stylesheet with `layer(uikit)`; loaded at the start, after `style-layers.css`.
- [x] ESLint: ignore `ui-kit/**`; no import by a path into it.
- [x] `docs-check.mjs`: git lists the submodule as one entry that is a folder; make sure that it isn't read as a file.
- [x] GitHub: `submodules: true` at each checkout in `publish.yml`, `linux-ci.yml`, `linux-distros.yml`.
- [x] `CONTRIBUTING.md` and `doc/linux-development.md`: `git clone --recurse-submodules`, and `git submodule update --init` for an existing clone. A
      missing submodule stops `npm start` and `build-prod` with that command as the message.

### Button and icon button

- [x] `ButtonView`: class `pk-button`, variants and sizes in the kit's words; `Button.css` goes, and its imports in other files with it.
- [x] `IconButtonView`: class `pk-icon-button`; `active` is replaced by `pressed` and `tone`, `warning` becomes a tone. `chip` and
      `strikethrough` go: only the story uses them.
- [x] `hideUntilParentHover` stays Persephone's own.
- [x] `background` of the button goes, with its uses. That of other components stays for now. Sizes and variants get the kit's words where they are used:
      `small`, `quiet`; a normal button has neither.
- [x] Go through every rule that reaches into a button: `SplitButton.css`, `SegmentedControl.css`, `CollapsiblePanelStack.css`, `Dialog.css`,
      `Notification.css`, `BrowserView.css`, `ImageAnnotation.css`, `settings.css`, `AboutView.css`, `PageTab.css`, `ToolsHubStatusFooterView.css`.
- [x] The global rule for the font of native buttons has no layer, so it wins over the kit's: small buttons would get 14 px. It goes into `base`.
      Check native inputs and buttons that relied on it.

### Checks

- [x] `npm run typecheck`, `npm run lint`, `npm run build-prod`, and the kit's own tests.
- [x] In a running development copy with its own profile, in a dark and a light theme: header, sidebar, toolbars of the text, Markdown, browser and image
      pages, a dialog, a notification, settings, the Tools & Editors page. Before and after as pictures for the user.
- [x] What UI tests look for and what is gone is noted in the epic.

## Concerns

1. **It will look mixed until the frame is done**: round buttons on square panels. That is why this is on its own branch.
2. **`link` becomes a normal button.** Where it is a link in a text (About page, breadcrumb of the guides), it should look like one. These are looked at one
   by one.
3. **Icons get smaller** in larger icon buttons (20 → 16 px). If that is too small in the header, the kit gets a size for it.
4. **Boards aren't touched**: they have their own `board-base.css`.
5. **Which file belongs to whom:** a change in `ui-kit/` is a change in the other repository. It is committed and pushed there.

## Acceptance criteria

- [ ] Persephone starts and builds from a fresh clone with submodules (tried: a worktree with a copied `node_modules`; not yet: GitHub), and says what to do without them.
- [x] Every button and icon button is drawn by the kit, and `Button.css` and `IconButton.css` are gone.
- [x] Elements are found by the same `data-name`, `data-type` and `data-part`.
- [x] The kit is imported only by the names of its packages.
- [x] The user has seen it and agrees.

## What was done differently

- An icon in a wrapper needed no change of the kit: `ButtonView` puts the icon directly into the button.
- `src/renderer/uikit/shared/set-data.ts` sets a `data-` attribute or takes it away, for the views that follow.
- `active` became `pressed` for word wrap, TypeScript problems, compact view, sorting branches and the image tools, and `tone` for bookmark, translation,
  download, transcript and sound. Attention of a session and the restart of Mneme have the tone `warning`.
- In rows of a tree the buttons of an installed toolset are `quiet`; on the cards of site extensions they are normal.
- Not looked at: Git tree with its toolbar, drawing on an image, the transcript button, a board's toolbar.
