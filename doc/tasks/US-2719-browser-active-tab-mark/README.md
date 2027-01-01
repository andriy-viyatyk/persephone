# US-2719: A clear mark on the active tab of a browser page

**Status:** Completed 2027-01-02, approved by the user. The change is commit `3b8c4dc` of persephone-ui-kit.

## Goal

In the narrow tab list of a browser page, the user sees at a glance which tab is active. Decision of the user
(2027-01-01): a border in the accent color around the active tab. A green dot beside the icon was the first idea and is dropped.

## Why

Reported by the user with a screenshot (2027-01-01): six tabs of npmjs.com, all with the same red icon, in the narrow list
where only icons are seen. The active tab has only a slightly lighter background, so it is hard to find. It is worst when
several tabs are from one site, because then the icons don't help either.

## Where it is

- `src/renderer/editors/browser/views/BrowserTabsPanel.ts` makes the items (`toItem`) and gives the active tab to `TabList`
  as `value`. `TabList` is a component of persephone-ui-kit (`@persephone-ui/advanced`).
- The background of the active tab is the kit's rule `.pk-tab[data-selected]` (`--pk-selected-rest`).

## What was done

Only `packages/advanced/src/components/tab-list/tab-list.css` of the kit, and its changelog. Persephone's own code is unchanged.

- **The edge is an overlay**, `.pk-tabs .pk-tab[data-selected]::after`, in `--pk-accent-edge`. It takes no room, so nothing moves. A shadow on the
  tab itself didn't work: in a narrow list the tab is as wide as when it has grown and is cut off, so the right side was missing.
- **2px in a narrow list, 1px in a wide one**, where the title and the x show the active tab too.
- **Every `TabList` has it**; `TabBar` keeps its line.
- **With the keyboard focus** the edge becomes the focus ring (`--pk-focus`). So the ring is also whole on a narrow active tab; it was cut off before.
- **Monokai:** the edge is light grey there, and is seen.

Checked on 2027-01-02: all eight themes, both directions, a click, the arrow keys, and closing the active tab in the storybook; switching and
closing with six tabs of one icon in the browser page of the development Persephone (Persephone, Monokai and Light Modern). Kit: typecheck and
2907 tests pass. There is no new test: it is only a style, and the tests of the kit have no layout.

Boards have their own copy of the kit, so the Terminal board gets the border when its copy is updated.

## Notes for planning (proposals, not decisions)

- **The border belongs in the kit**, in the stylesheet of the tab list (`.pk-tab[data-selected]`), because Persephone has no styles for the
  parts of a kit component. Make it in the kit's repository, not in the submodule, and follow its `docs/principles.md`.
- **Who else gets it:** the Terminal board and every other user of `TabList`, and `TabBar` shares code with it. Decide whether the border is
  for all of them, only for the narrow list, or an option.
- **Not the same as the keyboard focus.** A focused tab may have an outline in the accent color too. Both have to be told apart, also when
  the active tab has the focus.
- **No jump:** the border must not change the size of the tab or move the icon when another tab becomes active.
- **Weak accent:** the accent of Monokai (`#49483e`) is almost grey, so the border may hardly be seen there. Check it first.
- **Wide list:** decide whether the mark is shown there too, where the title and the x are seen.

## Acceptance criteria

- With several tabs of one site in the narrow list, the active one is found at a glance, in every built-in theme.
- The border follows the active tab at once: on a click, with the keyboard, and when the active tab is closed.
- It is told apart from the keyboard focus, and nothing moves when the active tab changes.
- It doesn't hide the sign of a tab that plays sound, the spinner, or the line that joins a group.
