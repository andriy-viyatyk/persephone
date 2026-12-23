# US-2494: Dialog faults found in the live check of EPIC-262

Recorded, not investigated. Found on 2026-12-23 while every dialog was opened once for [EPIC-262](../../epics/EPIC-262.md). All of them were
there before that epic.

1. **The "file already exists" question of a tree move cannot be answered with the mouse.** The progress overlay (`.progress-overlay`,
   z-index 200) covers the dialog (z-index 100) while the transfer waits for the answer. The keyboard works. Dialog:
   `ui/dialogs/TreeTransferConflictDialogView.ts`; overlay: `ProgressOverlayView`. Most serious of the four.
2. **No dialog shows its header icon.** `DialogContentView.createHeader` creates `iconHost` and never appends it, so `syncIcon` fills an element
   outside the document. The same for `headerButtonsHost`. Fixing it changes the look of every dialog: look at each one.
3. **Link Script Library can save a folder that was not created.** With "copy examples" off, a path such as `...\bad|name` saves the setting and
   closes without an error.
4. **Ctrl+Enter in the title field of Edit Link does not save**, although it is the first focused field. In the other fields it does. The
   single-line textarea handles Enter first.

Also seen in the code, not checked live: `PopoverView.applyProps` sets `data-type` back to `popover` on every update, so an updated menu loses
`data-type="menu"`, which `MenuView` uses to recognize a press inside a submenu.

Items 1, 3, 4 and the `data-type` note are done in [US-2500](../US-2500-small-core-and-dialog-faults/README.md). Item 2 (header icons) is done here on 2026-12-23: the user chose to show them, 16 px.
