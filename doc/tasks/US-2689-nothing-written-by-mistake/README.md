# US-2689: Nothing is written by mistake

Epic: [EPIC-294](../../epics/EPIC-294.md)

## Goal

No key and no visit of a page changes or sends something that the user didn't mean. The findings are in the [review of 2026-12-31](../../reviews/ui-kit-review-2026-12-31.md). TREE-B2 is in the kit and is
repaired there.

## Dialogs: BASE-B1, CROS-B1, CROS-R2 (implemented)

- [x] **Cause.** The kit's dialog presses its main button on Enter in a field with one line. `DialogFrameView` handled Enter only for a dialog with `onSubmit`, so in all others the kit's rule won.
- [x] **Repair.** `DialogFrameView` always listens. `onSubmit` alone says what Enter does; without it Enter does nothing. The comment at `onSubmit` says so.

What Enter does in the fields with one line:

| Dialog | Before | Now | Other way |
|---|---|---|---|
| Commit: branch, author, e-mail | commits | nothing | Ctrl+Enter |
| Edit Link: address, category, target, tags, image | saves and closes | nothing | Ctrl+Enter |
| Publish, Push, Release: source, version, message, git name, e-mail | sends | nothing | its button |
| Translate: closed selects of the languages | starts | nothing | its button |
| Input, Password, Create Board, Script Library, Board Variables, Add Repository | their `onSubmit` | the same | |
| Open URL, confirmations, conflicts, trust, information | no field with one line | the same | |

In an open list of a field Enter still takes the marked item, and in the tags it adds the tag that was typed.

Tried in the application, field by field, before and after, with invented data; the publisher and the commit were replaced by ones that only count. Translate and Board Variables were read in the source, not tried
after the change.

## CSV without a header row: KGRD-B1 (implemented)

- [x] **Cause.** Without a header the keys of the columns are letters by place. The settings were remembered under the letters from before the write, so the next reading applied them to other columns, and the write
  after it changed the places in the file.
- [x] **Repair.** The CSV codec says which keys the columns have when the written text is read again (`GridDocument.keysWhenReread`). `GridColumnSettings` translates what is remembered with them: order, widths,
  hidden columns, and also filters, sorting and the cell of the keyboard. The open grid keeps its keys until the text is read again. `mirrorHostSettings` returns a function that puts the settings into the host at
  once, because a write alone changes nothing in the state of the editor.
- [x] The same fault was there in a file *with* a header row when two columns have an empty name; the repair covers it.

Tried: move, edit, to text and back, four times (before: the columns changed places each time); with a changed width, a hidden column, a sort and a filter; with two empty names in the header; with a text that
changes from outside while the grid is open; with a reload of the window.

What the user sees: after the visit in the text the columns are called a, b, c in the order of the file.

## Keys in the Explorer and in a folder page: TREE-B4, first half of TREE-R3 (implemented)

- [x] **Cause.** The arrow keys move only the marked row, and Delete, Ctrl+C, Ctrl+X and F2 took the selected ones.
- [x] **Rule.** `keyTargets` in `components/tree-provider/key-targets.ts`: the selected rows, or only the marked one when it isn't among them. Both models use it, for Delete, Ctrl+C, Ctrl+X, and in the Explorer
  also F2 and the folder that Ctrl+V pastes into. Enter was for the marked row already.
- [x] "Marked" is what is outlined (`markedRow`). After a click nothing is: a row that was just taken out of the selection with Ctrl isn't what Delete is for.
- [x] The row ".." of a folder page takes no key. A selection with Shift ends below it.
- [x] Shift with an arrow, Page Up, Page Down, Home or End selects in a folder page as in the Explorer, from the row where the user was.
- [x] When the page selects another row (a right click, for example), the arrow keys go on from there; the keyboard comes into a folder page at the selected row.

Tried with invented files: click, arrow, Delete, F2, Ctrl+C, Ctrl+X, Shift with the arrows, Home and End, Ctrl+click, Ctrl+A, the row "..", and two deletions to the end. The function that writes files to the clipboard
was replaced for it. The list of a link collection works as before.

## Strict folders: BASE-R1 (implemented)

- [x] `src/renderer/view/` and `src/renderer/controls/` are in `scripts/typecheck-strict.mjs`: 23 folders, 0 errors.

## Not tried

A folder page of an archive or a board, trees of links and of Mneme (the same code), a real commit and a real publish, Linux.

## Files

- New: `components/tree-provider/key-targets.ts`.
- `controls/DialogFrameView.ts`; `editors/grid/` (`GridColumnSettings.ts`, `GridEditor.ts`, `formats/GridCodec.ts`, `formats/csv-codec.ts`); `editors/base/` (`content-host-slot.ts`, `TextHostEditorModel.ts`);
  `components/tree-provider/` (`CategoryView.ts`, `CategoryViewModel.ts`, `ProviderTree.ts`, `TreeProviderView.ts`, `TreeProviderViewModel.ts`); `editors/link-editor/` (`LinksList.ts`, `LinksListView.ts`);
  `editors/category/CategoryEditor.ts`; `scripts/typecheck-strict.mjs`.
