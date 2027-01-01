# US-2719: A clear mark on the active tab of a browser page

**Status:** Recorded idea (2027-01-01). Not investigated and not planned in detail. Before
implementation this document needs the full investigation and plan required by
[agents-common.md](../../agents-common.md) ("Creating a new task").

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
