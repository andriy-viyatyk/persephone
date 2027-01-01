# US-2701: Second review, and what was left open

Part of [EPIC-293](../../epics/EPIC-293.md). It covers what has changed since the [review of 2026-12-31](../../reviews/ui-kit-review-2026-12-31.md): in Persephone
`0f7d21616..520170065`, in persephone-ui-kit `e3a5a82..af54264`. Two Opus agents, one for each repository, first only reported, and then repaired what was accepted.

## Persephone

No loss of data, no leak and no crash was found in the changes of the epic.

| Id | Cause | Repair |
|---|---|---|
| RP-1 | The Explorer remembered which file it had opened, also when the user had cancelled the save question. The next click on that file did nothing. So does 5.0.27. | It asks the page what it shows. Two UI tests |
| RP-2 | The tab strip and the list of editor categories took Ctrl+wheel for scrolling, so it didn't zoom. | Both leave it alone. The test of the tab strip checks it |
| RP-3 | After a menu the keys could be for a row that had just been taken out of the selection. | In the kit |
| RP-4 | A tree that was still loading jumped back to the selected file after the user had scrolled. | Wheel, press and key in the tree cancel a waiting reveal |
| RP-5 | A saved page of the Storybook editor came back at each start as an error. | `withoutStorybook` in `descriptor-migrations.ts` leaves it out; side panels stay. UI test |
| RP-6 to RP-8 | `recordsToCsv`, `csv-stringify`, `debounce.ts` and others without a user; comments about what is gone. | Removed, corrected |
| Found with it | An entry of the session file that is no page ended the start of the window, at each start. Persephone doesn't write such an entry itself. So was it before the epic. | Such entries are left out, the other pages open, and the file is kept as a copy. UI test |

Also corrected: texts that agents read (order of the buttons in seven dialogs, place of a notification and of the Menu Bar's splitter, two elements of Markdown), and `minor` of a menu item, which has no effect.

## persephone-ui-kit

Commit `673e192`; its `CHANGELOG.md` has all of it. The most important ones:

- **Focus:** after a menu or dialog it went to the field in which the user had written before, and not to the one they had pressed last. "Paste" in a menu went into the wrong field.
- **`showProgress`** covered a question that its own work asked; nobody could answer it.
- **A filter** opened from a filter bar closed at once while the grid was hidden.
- **A dialog** that is used again was closed by the work of the time before.
- **After a deletion** Enter opened a row that wasn't marked. The next row is outlined now.
- **Documentation for agents:** one wrong import line would have stopped a whole board; two examples for a server didn't work together. A test compares all import lines with the real exports.

## Tried

- Persephone: each new or changed UI test, and those next to the change of the focus. The new ones fail without their repair.
- Kit: 2861 unit tests, 31 of them new; the faults of focus, progress, filter, list and dialog also in Edge with real mouse and keys.

**Not tried:** a slow folder (RP-4), the wheel over the list of categories, Linux.
