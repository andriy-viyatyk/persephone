# EPIC-262: Dialogs and focus

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Roadmap item 2.4 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). Three owners remove the causes of most dialog and
focus bugs: one owner for overlay focus (UI-1), one frame for the scaffolding that every dialog repeats (UI-2), and a view base class where a
disposed child leaves its parent by itself (UI-4). The epic also fixes the small open bugs of this area. Findings:
[10-uikit-shell.md](../reviews/code-review-2026-12-21/10-uikit-shell.md).

## Goals

- After a menu or dialog closes, the keyboard is where the user left it, and never in a closed, hidden or covered surface.
- A new dialog cannot get focus, Enter, Escape or the title wrong: the frame decides them, with the safe answer as the default.
- A closed tab leaves the memory.
- Every dialog keeps its `data-name` values, its results, its default button and its keys.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2488](../tasks/US-2488-disposed-child-leaves-parent/README.md) | A disposed child leaves its parent by itself | UI-4, UI-B11 | Done |
| [US-2489](../tasks/US-2489-overlay-focus-owner/README.md) | One owner for overlay focus | UI-1, UI-B9, UI-B10 | Done |
| [US-2490](../tasks/US-2490-dialog-frame/README.md) | `DialogFrameView`, the dialog lifecycle, and the question dialogs | UI-2 (part 1) | Done |
| [US-2491](../tasks/US-2491-dialog-frame-forms/README.md) | The form and editor dialogs on the frame | UI-2 (part 2) | Done |
| [US-2492](../tasks/US-2492-tab-strip-bugs/README.md) | Tab strip: overlapping windows, scroll button, sessions button | UI-B6, UI-B14, UI-B15 | Done |
| [US-2493](../tasks/US-2493-small-uikit-bugs/README.md) | Tooltips, tags, dropdowns, row icons, toasts | UI-B5, B7, B8, B12, B13, B16 | Done |

Order: US-2488, then US-2489, US-2490, US-2491. US-2492 and US-2493 are independent of them.

## Design (binding for the task plans)

### A disposed child (US-2488)

- `VanillaView` remembers the view that called `child()` for it. `dispose()` first takes the view out of that owner's list, then cleans up. An
  owner that is being disposed has already emptied its list, so nothing changes there; the order "children, resources, hook" stays.
- `releaseChild()` keeps its extra job: it also detaches the root. It must still do that, once, for a child of this view that disposed itself (a
  failed mount), so the parent remembers such children weakly. It ignores every other view, as before.
- `ownedViews` keeps one owner for life: disposing or releasing a view never makes it claimable again.
- Children that are not a `VanillaView` stay in the list until `releaseChild()`.
- The eight call sites of UI-B11 need no edit once the base class does this.

### Overlay focus (US-2489)

- Owner: `uikit/shared/focus-restore.ts`. `captureFocus(surface)` returns a handle with `release()`. The module keeps the stack of open surfaces.
- **The surface that takes the focus captures it.** Two places do: `DialogView`, and the menu content inside `MenuView` (every menu passes there:
  `openMenu`, the app popup menu, submenus). The four caller copies and the restore in `showAppPopupMenu` go away.
- **Capture** saves the active element. `<body>` counts as nothing. When the active element lies inside an open surface, the entry also records
  that surface.
- **Release** of a surface, in this order:
  1. Every open surface whose saved element lay in this one takes over what this one had saved. This holds in any closing order.
  2. Focus moves only when it is inside the closing surface or on `<body>`. A place the user moved to is never touched.
  3. When another surface was opened above this one, focus does not move: the upper one owns the keyboard.
  4. The target is the saved element, if it is still connected. While a dialog is open below, the target must lie in the topmost remaining
     dialog (or a surface above it); otherwise that dialog takes its first focus again.
- `restoreFocus()` and `isRestoringFocus()` stay; every restore goes through them. Tooltips read the flag.
- A dialog that is covered never takes the focus, also not when its first focus is late (`isCovered`).

### Dialog frame (US-2490, US-2491)

- `uikit/Dialog/DialogFrameView.ts`, by composition: a dialog view passes `frame.root` to `super()` and owns the frame as its child. No form
  language: bodies stay plain DOM and views. The frame owns `DialogView`, `DialogContentView`, the footer with its buttons, the mount order, first
  focus, Escape, the X, and the one Enter rule (`isDialogSubmitKey`). `setButtons()` replaces the four hand-written button lists; `setTitle()` only
  for a title that changes.
- **Safe by default.** The caller marks one button as the cancel button. Without `initialFocus` the frame focuses that button; without a cancel
  button it focuses no button. It never picks an affirmative button by itself. Escape and the X call `onCancel`, which is required. A backdrop click
  cancels only where it does today. Enter submits only when the caller gives `onSubmit`, and only from a single-line input.
- **One end of a dialog.** `showDialog` and `showPopper` settle once: the first `onClose` wins, the view goes, `model.dispose()` runs, then the
  promise resolves, also when a view throws while it goes. So a model reads `isLive` after an `await`; all `disposeView` functions and
  `viewDisposed` flags go. Listeners a model holds are registered with `own()`.
- `TDialogModel.runBusy(flag, work, onError)` replaces the busy, message and retry block of three models. The message stays with the caller, because
  `core/` must not import `ui`.
- `showDialog` infers its result type from the model. Views use the exported model class instead of a second type.
- A conversion changes no visible behavior. For each dialog the plan has a row: `data-name` values, results per button, X, Escape and backdrop, first
  focus, Enter and Ctrl+Enter, busy state, what is live-updated. After the conversion each dialog is opened once in the running app.

### Small bugs (US-2492, US-2493)

- UI-B6: a web page can forge the drop data, so it carries only a random drag id. The source window tells main at `dragstart` which page it drags;
  main keeps that one record, takes every window index from the IPC sender, and uses the record once, for a drop or for a new window.
- UI-B8: a small shared helper closes a dropdown when focus leaves its field and its list. Not UI-5.
- UI-B13: the bar draws the newest toast also behind three errors; only an older info, success or warning toast is pushed out, through its `onClose`.
- UI-B15: the three callers pass `outsideClickIgnoreSelector` for their own button, as the other callers do. Not UI-7.
- UI-B16 is only plausible: reproduce first.

## Decisions

- D8: Opus and Sonnet agents. No other decision of the review touches this epic.

Decisions made during the work, most conservative option each:

- **CatalogPublish (also used by BoardPublish) stays off the frame.** It rebuilds its content on every state change, has no footer and no Enter
  rule, and publishes to other people; the frame would replace about five lines. All 17 other dialogs are on it: Confirmation, Input, Text,
  NamespaceCollision, RegisterToolset, TreeTransferConflict, Password, OpenUrl, Commit, CreateBoard, CreateBoardVarsStorage, LibrarySetup, TorInfo,
  TrustBoard, EditLink, AddRepository, TranslateText.
- **The frame keeps the keyboard when a pressed button becomes disabled or goes away** (busy, then a failure): the focus moves to the dialog, so
  Escape works. Before, it was lost to `<body>`.
- **"Apply to all" in the conflict question of a tree move** now shows its state and can be unchecked.
- **A tab dropped where another program or window accepts the drag** opens no new window; only a drop that nothing accepts does.
- **A toast behind three errors** is drawn fourth instead of being dropped.

## Left out

- UI-3 (documents), UI-5 to UI-9.
- Small items of the report, except the root of a failed dialog view (`ModelViewSlotHost`) and `actionButtonLabel`. `role="dialog"` was left: it
  changes what page snapshots show.
- [US-2494](../tasks/US-2494-dialog-faults-from-live-check/README.md): four older faults found in the live check.

## Notes

### 2026-12-23

- Epic created. EPIC-253 already gave `DialogView` a stack of open dialogs, a late first focus and a hand-over of the saved element, so part of
  UI-B9 and UI-B10 may no longer happen. US-2489 checks what is left.
- Tests: the user's rule for this review run (2026-12-22) replaces "agents never run the UI suite": an agent runs only the tests that a task
  created or rewrote, once before and once after the fix, never an area.
- UI-B9 and UI-B10 as written no longer happened after EPIC-253. The same causes still failed in other places: menus whose caller kept no copy left
  the focus on `<body>`, and a dialog that closed under a menu pulled the focus out of it. Those are fixed and tested here.
- UI-B16 reproduced: a control removed while hovered showed its tooltip at the window corner.
- Every converted dialog was opened once in an isolated instance and compared with its table; no difference came from the conversion.
- `/review` found nothing above Low. The unused `autoFocus` prop of `DialogView` was removed.

## Known limits

- Not checked with a real mouse: a tab drag between overlapping windows, onto the desktop, and the values of `dropEffect` on Linux. The test sends
  drag events to the real handlers of two windows. Escape with the pointer outside the source window probably still opens a new window, as before.
- Not opened live: the Tor form of the network dialog, Commit & Push, a successful Add repository.
- If the user goes back to a lower one of two unrelated open menus and closes it first, the focus ends on `<body>`.
- Focus that moves into a web page or board frame does not close a dropdown by itself; a press there does.
