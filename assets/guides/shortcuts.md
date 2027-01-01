---
title: "Keyboard Shortcuts"
audience: both
summary: "Global and editor-specific keyboard shortcuts."
---

# Keyboard Shortcuts

## Application (Global)

These shortcuts are handled by the app shell when the keyboard or mouse event reaches it; an editor
or another document may consume an event first. Browser pages keep separate webview history and
handle their own navigation when the page receives the input; see [Browser](shortcuts.md#browser).
While a dialog is open, these shortcuts do nothing (zoom still works); see
[Keyboard in dialogs](screens/dialogs.md#keyboard-in-dialogs).

Letter shortcuts such as `Ctrl+F`, `Ctrl+Z` or `Ctrl+C` also work with a layout that types no Latin
letters (Ukrainian, Greek, …): press the key that carries that letter on the US layout.

| Shortcut | Action |
|----------|--------|
| `Ctrl+N` | New tab (ignored in a board's own window) |
| `Ctrl+Shift+N` | New window |
| `Ctrl+O` | Open — paste file path, URL, or cURL command |
| `Ctrl+S` | Save |
| `Ctrl+Shift+S` | Save As |
| `Ctrl+W` | Close tab |
| `Ctrl+F4` | Close tab (alternative) |
| `Ctrl+Tab` | Next tab |
| `Ctrl+Shift+Tab` | Previous tab |
| `Alt+Left` | Back in the active page's history |
| `Alt+Right` | Forward in the active page's history |
| Physical mouse button 4 / 5 | Back / Forward in the active page's history |
| `Ctrl++` | Zoom in |
| `Ctrl+-` | Zoom out |
| `Ctrl+0` | Reset zoom |
| `Ctrl+Mouse Wheel` | Zoom in/out |
| `Ctrl+Alt+]` | Next theme (also works with focus inside a board) |
| `Ctrl+Alt+[` | Previous theme (also works with focus inside a board) |
| `F1` | Open the User Guide, or the guide for the active editor when one is available |
| `F12` | Open Persephone's DevTools (unless an active browser page claims it for that page's DevTools) |
| `F5` | Run script (JavaScript or TypeScript) |
| `Ctrl+V` | Paste clipboard content into a new viewer tab — bitmap images (screenshots, Snipping Tool) open in the **Image Viewer**; rich HTML (Teams / Outlook conversations, Word or Excel selections, PowerPoint pictures, web-page selections) opens in the **HTML viewer**. Images are intercepted anywhere; the HTML fallback stands down when the destination handles the paste itself, including a text editor, input, grid, or other component (those paste normally). |

`F1` is handled when focus is outside a Monaco editor. When no guide is mapped to the active editor,
it opens the About page at the guide contents.

### Voice Typing

Managed microphone cleaning is configured in **Settings > General > Microphone Audio**.

Install and trust the Speech to Text board from Tools & Editors. Use `Alt+V` to start language-
preserving dictation in the focused input, or `Alt+Shift+V` to ask the provider to translate speech
to English. Wait for **Recording** if the overlay first shows **Starting microphone…**. Press either
configured shortcut again to stop and transcribe; the session keeps the action selected when it
started. Press `Esc` to cancel recording or a pending transcription. Configure both shortcuts in
**Settings > General > Voice Typing**. A shortcut can also be a tap of right `Ctrl` for normal
dictation or `Shift` + right `Ctrl` for translation; these taps remain distinct, and ordinary
right `Ctrl` combinations such as `Ctrl+C` still work.
If the original input is no longer editable when the transcript returns, Persephone copies the text
to the clipboard instead.
Silence auto-stop is off by default. You can choose 2, 3, 5, or 10 seconds in **Settings > General >
Voice Typing**; it stops after committed speech when no utterance is pending. Compatible dictation
boards such as Agent Chat can use the same setting.

### Transcript

In a Monaco text page, choose **Transcript** in the right side of the editor toolbar and select
**Microphone (me)**, **Computer audio**, or **Both**. Computer audio and Both are available on
Windows and Linux. Linux computer-audio cancellation remains unavailable because its echo tuning
has not been verified. Audio is processed locally by the selected provider. Use it for a call, a video playing on
the computer, or to dictate notes. In Both mode use headphones: without them the microphone also
hears the speakers and their words appear a second time as **Me**. While capturing, the toolbar
shows the live audio level and a **Stop** button. Stop ends capture and waits for
the provider's final response; closing the page or switching its editor away from Monaco also stops
capture. Committed utterances are appended at the end of the document without moving your current
selection. Both mode labels microphone text **Me** and computer audio text **Others**. Provider draft
text is not shown or inserted. Only one Transcript or Voice Typing session can run in an app window.

## Menus, Lists and Controls

| Key or action | What it does |
|---------------|--------------|
| `Escape` | Closes one thing, the innermost: a submenu, then its menu; a popup or list, then the dialog under it |
| Second click on the button | Closes the menu or list that the button opened |
| `Arrow Right` or `Enter` on a menu row with a submenu | Opens the submenu |
| `Arrow Left` | Closes the submenu and returns to its row |
| `Tab` | Moves past a dropdown, tag or category field without opening its list |
| Click, typing, arrows or `Space` on a dropdown | Opens its list; typing replaces the shown value with your search |
| Typing or `Arrow Down` on a tag or category field, or a click on a tag field | Opens its suggestions |
| `Arrow Up` on the first suggestion | Goes back to what you typed |
| Arrows, `Home`, `End`, `Page Up` / `Page Down` or the first letters in a list or tree | Goes to a row |
| Arrows on the splitter between two panels | Move it; `Enter` or a double-click gives the panel its first size again |
| `Alt+Arrow Down` or `F4` in a date field | Opens its calendar |
| `Space` | Toggles the focused checkbox |

In a menu with a search box, `Arrow Left` / `Arrow Right` move the text caret until it can go no
further. Closing a menu, popup or list puts the keyboard back where you were typing, unless you have
clicked somewhere else. Buttons and checkboxes show an outline when you reach them with the keyboard.

## Text Editor (Monaco)

### Editing

| Shortcut | Action |
|----------|--------|
| `Ctrl+Z` | Undo |
| `Ctrl+Shift+Z` | Redo |
| `Ctrl+X` | Cut line (or selection) |
| `Ctrl+C` | Copy line (or selection) |
| `Ctrl+V` | Paste |
| `Ctrl+Shift+V` | Paste as Markdown / HTML (Markdown and HTML files only) |
| `Ctrl+A` | Select all |
| `Ctrl+Y` | Delete line |
| `Ctrl+D` | Select next occurrence |
| `Ctrl+/` | Toggle comment |

### Find & Replace

| Shortcut | Action |
|----------|--------|
| `Ctrl+F` | Find |
| `Ctrl+H` | Replace |
| `F3` | Find next |
| `Shift+F3` | Find previous |

### Navigation

| Shortcut | Action |
|----------|--------|
| `Ctrl+G` | Go to line |
| `F12` | Go to definition |
| `Alt+F12` | Peek definition |

### Multi-Cursor & Selection

| Shortcut | Action |
|----------|--------|
| `Alt+Click` | Add cursor at click position |
| `Ctrl+Alt+Up` | Add cursor above |
| `Ctrl+Alt+Down` | Add cursor below |
| `Ctrl+D` | Add selection to next find match |
| `Ctrl+Shift+L` | Select all occurrences |
| `Shift+Alt+Up/Down/Left/Right` | Column (box) selection |

### Code

| Shortcut | Action |
|----------|--------|
| `Ctrl+Shift+P` | Command palette |
| `Ctrl+Space` | Trigger suggestions |

## Grid Editor

For complete grid documentation, see [Grid Editor](./editors/grid.md).

### Navigation

| Shortcut | Action |
|----------|--------|
| `Arrow Keys` | Move focus one cell |
| `Ctrl+Left/Right` | Jump to first/last column |
| `Ctrl+Up/Down` | Jump by one page |
| `Page Up/Down` | Move focus by one page |
| `Home/End` | Jump to first/last row |
| `Ctrl+Home` | Jump to top-left cell |
| `Ctrl+End` | Jump to bottom-right cell |
| `Tab` | Next cell (wraps to next row) |
| `Shift+Tab` | Previous cell (wraps to previous row) |

All navigation keys (except Tab) support **Shift** to extend selection.

### Editing

| Shortcut | Action |
|----------|--------|
| `Alt+Down` | Open the filter of the column |
| `Enter` / `F2` | Enter/exit cell edit mode |
| `Escape` | Cancel edit, discard changes |
| `Delete` | Clear selected cells |
| `Space` | Toggle boolean cells |
| `Ctrl+A` | Select all cells |

### Rows & Columns

| Shortcut | Action |
|----------|--------|
| `Ctrl+Insert` | Insert row(s) before selection |
| `Ctrl+Delete` | Delete selected row(s) |
| `Ctrl+Shift+Insert` | Insert column(s) before selection |
| `Ctrl+Shift+Delete` | Delete selected column(s) |

### Copy & Paste

| Shortcut | Action |
|----------|--------|
| `Ctrl+C` | Copy selection |
| `Ctrl+Shift+C` | Copy with column headers |
| `Ctrl+V` | Paste |

## Image / SVG / Mermaid Viewers

| Shortcut | Action |
|----------|--------|
| `Mouse Wheel` | Zoom in/out |
| `+` / `-` | Zoom in/out |
| `0` / `1` | Show all of it / its actual size; a double-click changes between the two |
| `Ctrl+C` | Copy image to clipboard (as PNG) |
| Drag, arrow keys | Pan when zoomed in |

## Browser

| Shortcut | Action |
|----------|--------|
| `Ctrl+=` / `Ctrl++` | Zoom the focused web page in by 5% |
| `Ctrl+-` | Zoom the focused web page out by 5% |
| `Ctrl+0` | Reset the focused web page zoom to 100% |
| `Ctrl+Mouse Wheel` | Zoom the focused web page in or out by 5% |
| `Ctrl+L` | Focus URL bar |
| `Ctrl+F` | Find in page (open search bar unless the page handles the shortcut) |
| `F3` | Next match (when find bar is open) |
| `Shift+F3` | Previous match (when find bar is open) |
| `Enter` | Navigate to URL (URL bar) / Next match (find bar) |
| `F5` | Reload page |
| `Ctrl+F5` | Hard reload (bypass cache) |
| `Ctrl+R` | Reload page |
| `Ctrl+Shift+R` | Hard reload (bypass cache) |
| `F12` | Open this browser page's DevTools |
| `Alt+Left` | Go back in this Browser page's webview history |
| `Alt+Right` | Go forward in this Browser page's webview history |
| `Alt+Home` | Go to tab's home page |
| `Escape` | Close find bar / stop loading unless the page handles it / revert URL bar |

## File Explorer Panel

### Navigation

| Shortcut | Action |
|----------|--------|
| `Arrow Up/Down` | Move the outline to another row |
| `Home` / `End` | Jump to the first/last row |
| `Page Up` / `Page Down` | Move the cursor by one page |
| `Enter` | Open the outlined row; also expands / collapses a folder |
| `Arrow Right` / `Arrow Left` | Expand / collapse the folder |
| First letters | Go to the next row that begins with them |
| `Ctrl+F` | Search files and folders by name |
| `Escape` | Close search / name filter |

### Selection

| Shortcut | Action |
|----------|--------|
| `Ctrl+Click`, `Space` | Add / remove a row from the selection |
| `Shift+Click` | Select the range from the last clicked row |
| `Ctrl+A` | Select every visible row |
| `Shift+Arrow Up/Down` | Extend the selection by one row |
| `Shift+Home` / `Shift+End` | Extend the selection to the first/last row |
| `Shift+Page Up` / `Shift+Page Down` | Extend the selection by one page |

Collapsing a folder deselects everything inside it. Selecting a folder together with items inside it acts on the folder only.

### File Operations

Every operation below applies to the whole selection when more than one row is selected, and only to the
outlined row when that is not selected.

| Shortcut | Action |
|----------|--------|
| `Ctrl+C` | Copy selected files/folders to the OS clipboard |
| `Ctrl+X` | Cut selected files/folders to the OS clipboard (not on the tree root) |
| `Ctrl+V` | Paste from the OS clipboard into the selected folder (or its parent, or the root) |
| Drag | Drag the selection to Windows Explorer, GNOME Files, or Teams (not on the tree root). Dragging onto another tree folder opens a Move/Copy/Cancel dialog; an unselected row drags alone |
| `Delete` | Delete the selected file(s)/folder(s) after a confirmation; only the rows that are shown are taken, never a row hidden by the search or a closed folder; local files go to the Recycle Bin (Trash on Linux), and a permanent delete is asked separately |
| `F2` | Rename the selected file/folder (single selection only) |

These file-operation shortcuts are disabled while typing in the panel's search box, and Ctrl+C/X/V require a real file-system folder (not archive, Mneme, or link panels).

## Sidebar

| Shortcut | Action |
|----------|--------|
| `Escape` | Close sidebar |
| `Ctrl+F` | Search in file explorer |

## Encryption Panel

| Shortcut | Action |
|----------|--------|
| `Enter` | Submit password |
| `Escape` | Cancel and close panel |

## Custom Shortcuts

Voice typing's dictation and translation shortcuts can be changed independently in **Settings >
General > Voice Typing**. Other keyboard shortcuts cannot currently be customized.
