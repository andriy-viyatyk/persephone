---
title: "Dialogs and Transient Surfaces"
audience: both
summary: "Application dialogs, find bars, Log View questions, unsaved-change prompts, and file-opening surfaces."
screen: "dialogs"
---

# Dialogs and Transient Surfaces

This guide covers verified surfaces that appear during an action: find bars, application modals,
Log View questions, unsaved-change prompts, and the file-opening flow. They are not permanent
shell regions. A dialog or popup exists because an action caused it to appear, so inspect the
current state before addressing it.

The architecture contract excludes transient dialogs, popup menus, and toasts from shell layout
anchors. The app-owned Find Bar names below are a narrower, contractual exception for editor-local
targets; Monaco's native widget and the operating-system file picker have no app `data-name`
selector.

## Layout

```
+---------------------------------------------------------------------+
| [active page content]                                               |  permanent page behind the transient surfaces
| [Find Bar]                                                          |  Find Bar overlay at the editor's top-right
| [modal question]                                                    |  application modal body while an action is waiting
| [modal answer controls]                                             |  modal choices at the bottom of the dialog
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Find input → `find-input` (editor-local contractual selector)
- Find previous → `find-prev` (editor-local contractual selector)
- Find next → `find-next` (editor-local contractual selector)
- Find close → `find-close` (editor-local contractual selector)
- Find Bar → `find-bar` (editor-local contractual selector)
- Modal question and answers → no entry: transient application modal outside the shell `elements` list
- Open URL dialog → no entry: transient application dialog
- Native file picker → no entry: OS surface cannot receive an app `data-name`
- Log View question controls → no entry: editor-local transient question surface

### When the Find Bar is open

```
+---------------------------------------------------------------------+
|                     [Find input] [matches] [Prev] [Next] [Close]    |  Find Bar controls in a single top-right overlay row
+---------------------------------------------------------------------+
```

### When an application modal is present

```
+---------------------------------------------------------------------+
| [modal question]                                                    |  modal dialog body while an action is waiting
|                                    [main action] [others] [Cancel]  |  modal choices at the bottom right of the dialog
+---------------------------------------------------------------------+
```

### When Open URL is followed by the native file picker

```
+---------------------------------------------------------------------+
| [Open URL dialog]                                                   |  first stage of the URL-to-OS picker flow
| [native picker]                                                     |  second stage of the URL-to-OS picker flow
+---------------------------------------------------------------------+
```

### When Unsaved Changes is open

```
+---------------------------------------------------------------------+
| [Save] [Don't save] [Cancel]                                        |  Unsaved Changes modal choice row
+---------------------------------------------------------------------+
```

### When Log View asks an inline question

```
+---------------------------------------------------------------------+
| [Log View output]                                                   |  Log View output surface
| [inline question]                                                   |  inline question below the output surface
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Modal internals, Log View question controls, and the native OS picker — no entry: transient surfaces are outside the contract, and the OS surface cannot receive an app `data-name`.

Evidence: `FindBarView.ts:33-87,127-135`, `DialogsView.ts:19-29,38-91`, and the Open URL/Unsaved Changes callers cited in the plan.

## Find and replace surfaces

The shared app-owned Find Bar is an absolute overlay used by editors such as Markdown and Browser.
Its five contractual names are:

| Element | Selector |
|---|---|
| Find Bar | `[data-name="find-bar"]` |
| Find input | `[data-name="find-input"]` |
| Previous match | `[data-name="find-prev"]` |
| Next match | `[data-name="find-next"]` |
| Close Find Bar | `[data-name="find-close"]` |

These names are stable editor-local targets. The native Monaco find/replace widget used by the
text editor is a different surface and has no persistent app-owned selector. Use the editor's
find or replace action and inspect the native widget rather than inventing an app selector.

## Keyboard in dialogs

A dialog takes the keyboard when it opens and keeps it until it closes: Tab moves between its
controls and the focused button has an outline. Escape cancels a dialog that can be cancelled.
Enter presses the focused button, and a held key repeats nothing. In a single-line text field Enter submits
a dialog that asks for little, such as a name or a password; in Commit, Edit Link, Publish, Push and
Release it does nothing (`Ctrl+Enter` commits, or saves the link). A click beside a dialog does not close it.

The main action is the first button and coloured, red when it deletes or overwrites; **Cancel** is the last.
A confirmation starts on **Cancel** or **No**, **Unsaved Changes** starts on
**Save**, and a question with other button labels starts on no button. App shortcuts and the mouse
back/forward buttons do nothing while a dialog is open; F12 and zoom still work.

When a dialog or menu closes, the keyboard goes back to where it was before, unless you have moved it somewhere else.
While a menu, popup or dropdown list is open over a dialog, Escape closes that first.

A dialog that is taller than the window keeps its title and buttons in view, and its content scrolls.
While a rename or a new file or folder is being created, only the confirm button waits: **Cancel** and
Escape still close the dialog.

## Application dialogs

The script-facing UI operations `ui.confirm`, `ui.input`, `ui.password`, and `ui.textDialog` open
blocking application dialogs. They wait for an answer or cancellation and are modal surfaces,
not regions of the shell. Explain the question and use the available answer or cancel action;
do not treat a transient dialog's internal names as a general contract.

Board JavaScript `alert()`, `confirm()`, and `prompt()` also appear here as Persephone dialogs titled
with the board name: OK (and Cancel for confirm and prompt; a prompt may be submitted empty). Every
board pauses until it is answered.

## Log View dialog entries

Log View is an inline output surface. Its interactive entries are distinct from the modal stack and
can ask the user through `pages.logView` or script UI output. The verified entry types are:

- `input.confirm` — a yes/no confirmation;
- `input.text` — a text response;
- `input.buttons` — a choice among buttons;
- `input.checkboxes` — one or more checkbox choices;
- `input.radioboxes` — one radio choice;
- `input.select` — a selection from a list.

Use the Log View page and its dialog/result API for these entries. They are inline questions, not
application shell anchors.

## Unsaved changes

Closing a modified text page can open the **Unsaved Changes** confirmation with **Save**,
**Don't Save**, and **Cancel**. Cancel leaves the page visible. Save writes the changes before
release; Don't Save discards them. The same release check applies when a modified panel or main
editor is being closed. Treat Save and Don't Save as the two choices that can destroy or preserve
the pending edits.

## Opening a file

“Open File” has two stages. Persephone first opens its application-owned Open URL dialog, where the
user chooses a URL or a file path. A File choice then opens the native operating-system file
picker, which can select one or multiple files. The OS picker is not given an app `data-name`
selector; it is outside the renderer contract. Describe the two-stage flow and use the active
dialog or native picker rather than presenting either as a permanent shell layout anchor.
