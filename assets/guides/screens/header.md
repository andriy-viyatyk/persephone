---
title: "Header Strip"
audience: both
summary: "The header strip, status indicators, and the screen destinations they open."
screen: "header"
---

# Header Strip

The header strip is the app chrome across the top of every Persephone window. A regular window has
the Persephone menu, page tabs, page creation controls, window controls, and conditional status
indicators. A board window has a reduced header with the board tab and window controls. This guide
covers the header itself; the screens opened by its indicators have their own guides.

The header and its status cluster are app-owned shell elements. Use their purpose and current
visibility to decide what to point out, rather than assuming that every control is present in
every state.

## Layout

```
+---------------------------------------------------------------------+
| [P] [tab] [tab] [tab] … [+ ▾]       [right-pin] [–] [□] [×] |  header: tabs follow the menu; right-pins before controls
|                                                  [Snip][Mneme][MCP] |  status cluster bottom-right
+---------------------------------------------------------------------+
| Page area                                                           |  everything below the header strip
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Header strip → `app-header`
- Persephone menu → `persephone-menu`
- Page tabs → `page-tabs` (regular window: immediately right of the menu; board window: flush left)
- Page tabs wrapper → `page-tabs-wrapper`
- Right-pinned page chips → `right-page-tabs`
- Scroll left → `page-tabs-scroll-left`
- Scroll right → `page-tabs-scroll-right`
- Add page (regular windows only) → `page-tabs-add`
- Autoload reload → `autoload-reload`
- Zoom indicator → `zoom-indicator`
- Global mute indicator → `global-mute`
- Minimize → `window-minimize`
- Restore → `window-toggle`
- Close → `window-close`
- Status indicators → `status-indicators`
- Quick settings → `header-snip-button`
- Keep Screen Awake switch → `header-quick-settings-keep-screen-awake` (in quick settings, below Record choices and above the first separator)
- Record… → `record-region-toggle`; region choices → `record-window`, `record-page`, `record-editor` (shown after expanding Record…)
- Recording controls → `window-recording-controls` (while a recording is being prepared or captured)
- Recording indicator / elapsed time → `recording-indicator`, `recording-elapsed`
- Start / Cancel / Pause / Resume / Stop → `recording-start`, `recording-cancel`, `recording-pause`, `recording-resume`, `recording-stop` (shown according to recording state)
- Mneme → `mneme-indicator`
- MCP → `mcp-indicator`

### When a board runs in its own window

```
+---------------------------------------------------------------------+
| [locked board tab]                                  [–] [□] [×]     |  board tab flush left; window controls at the right
+---------------------------------------------------------------------+
```

The board tab remains visible even when it is the only page. In that state it has no active-tab
border or background. The board window has no separate menu button, **+** page button, or status
cluster; its locked board tab cannot be closed or moved to another window. Pages opened by the board
appear as normal tabs beside it. The **+** button is absent and `Ctrl+N` is ignored in this window.

The page-tab strip begins flush with the left edge of the header in a board window. In a regular
window the tabs follow the Persephone menu. Page Back and Forward are not header controls: they sit
on each page's toolbar, after File Explorer (see [Sidebar](sidebar.md)).

### When global mute is active

```
+---------------------------------------------------------------------+
| [P] [tabs] … [+ ▾] [right-pin] [global mute] [–] [□] [×]           |  global mute indicator before window controls
+---------------------------------------------------------------------+
```

In a board window the same indicator sits immediately before Minimize:

```
+---------------------------------------------------------------------+
| [locked board tab]                              [global mute] [–][□][×] |  global mute indicator before window controls
+---------------------------------------------------------------------+
```

### When the tabs overflow

```
+---------------------------------------------------------------------+
| [scroll left] [visible tabs]                         [scroll right] |  overflowed tab strip with arrows at both edges
+---------------------------------------------------------------------+
```

Turn the mouse wheel over the strip, or swipe sideways on a touchpad, to scroll the tabs.

### When the editor menu is open

```
+---------------------------------------------------------------------+
| [filter] [All…]                                                     |  menu header aligned to the left edge of the + caret
| [Top] [named category] [Other]                                      |  editor columns; wheel-scroll horizontally when they overflow
| [editor rows]                                                       |  choose an editor to open it
+---------------------------------------------------------------------+
```

The menu opens below the caret and can be resized from its lower-right corner; its size is
remembered. **All…** opens the **Tools & Editors** hub on **Editors**. Each editor appears in
one category, while unassigned editors appear under **Other**.

### When autoload files need a reload or the window is zoomed

```
+---------------------------------------------------------------------+
| [autoload reload] [zoom indicator]                                  |  conditional header controls at the left of the spacer
+---------------------------------------------------------------------+
```

### When Mneme or MCP is enabled

```
+---------------------------------------------------------------------+
|                                                  [Snip][Mneme][MCP] |  bottom-right status cluster, in live left-to-right order
+---------------------------------------------------------------------+
```

### When quick settings is open

```
+---------------------------------------------------------------------+
|                                          [Snip Screen]              |  quick-settings surface opened from the bottom-right status cluster
|                                          [Snip Persephone]          |
|                                          [●] Record…          [›]   |
|                                          [Keep Screen Awake] [off]  |  app-wide display-sleep request for this run
|                                          ------------------------   |
|                                          [MCP]                [on]  |
|                                          [Mneme]              [on]  |
|                                          [Clipboard listener] [on]  |  Windows only
|                                          ------------------------   |
|                                          Theme                      |
|                                          [Dark preview] [Light preview] |
|                                          [Dark]          [Light]    |  apply the chosen default theme; active choice is outlined
+---------------------------------------------------------------------+
```

### When Record… is expanded

```
+---------------------------------------------------------------------+
|                                          [●] Record…          [⌄]   |
|                                            Full window              |
|                                            Active page              |
|                                            Main editor area         |  region choices under Record…
+---------------------------------------------------------------------+
```

### When a recording is prepared or active

```
+---------------------------------------------------------------------+
| [Start] [Cancel] [● 00:00]                         [–] [□] [×]      |  prepared recording, just before Minimize
| [Pause] [Stop]   [● 00:12]                         [–] [□] [×]      |  active recording; Resume replaces Pause while paused
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Quick-settings snip, other service rows, and Dark/Light theme tiles — no entry: transient popover surface, outside the shell contract. Keep Screen Awake has an entry because its state is user-visible and app-wide.
- Split primary and split caret — no entry: internal parts of the addressable `page-tabs-add` split control.
- Editor-menu filter, **All…**, category headings, and editor rows — no entry: controls and data in the transient editor-menu popover.
- Header spacer — no entry: structural spacer, not a user control.

Evidence: `MainPageView.ts:108-129,160-201`, `MainPage.css:16-28`, and `PageTabsView.ts:35-84`.

## Header strip

| Element | What it is for | Selector |
|---|---|---|
| Header strip | The top application chrome | `[data-name="app-header"]` |
| Persephone glyph | Opens the Menu Bar, the app's only menu | `[data-name="persephone-menu"]` |
| Tab strip | Work pages and left-pinned tabs; tabs can be reordered, moved to another window, or opened in the tab menu | `[data-name="page-tabs"]` |
| Tab strip scroll area | The scrollable wrapper around tabs | `[data-name="page-tabs-wrapper"]` |
| Scroll arrows | Appear only when tabs overflow | `[data-name="page-tabs-scroll-left"]`, `[data-name="page-tabs-scroll-right"]` |
| Add-page split button | The main action adds an empty page; its arrow opens the editor menu | `[data-name="page-tabs-add"]` |
| Right-pinned page chips | Compact icon chips that open a page in a popover without switching the work page | `[data-name="right-page-tabs"]` |
| Autoload reload | Appears when changed autoload scripts need re-running | `[data-name="autoload-reload"]` |
| Zoom indicator | Appears only when the window is zoomed and resets zoom on click | `[data-name="zoom-indicator"]` |
| Window controls | Minimize, maximize/restore, and close | `[data-name="window-minimize"]`, `[data-name="window-toggle"]`, `[data-name="window-close"]` |
| Global mute indicator | Before window controls while one or more boards mute Persephone playback; click to release every board mute across app windows | `[data-name="global-mute"]` |

Page Back and Forward are not header controls; see [Page Area and Sidebar](sidebar.md) for their
toolbar position and behavior. The `+` button creates an empty page with `Ctrl+N`; its arrow offers the editors and browser
profiles the user can start from. `Ctrl+Shift+N` opens a new window. The tab strips' language,
close, sound, title, and state controls belong to [Page Tabs](./tabs.md). Right-pinned chips sit
after the flexible space and before window controls; selecting one opens or closes its page
popover while the active work page stays selected.

## Status indicators

The status cluster sits at the bottom-right of the header. It is small and muted, and each item is
conditional.

| Element | What it is for | Selector |
|---|---|---|
| Indicator cluster | Container for status indicators | `[data-name="status-indicators"]` |
| Quick settings trigger (legacy Snip name) | Opens quick settings with **Snip Screen**, **Snip Persephone**, and service switches; a capture opens in a new Image View page | `[data-name="header-snip-button"]` |
| Keep Screen Awake | Switch below the Record choices and above the first separator; asks the system to keep the display awake across app windows for the current run | `[data-name="header-quick-settings-keep-screen-awake"]` |
| Mneme indicator | Appears when Mneme is enabled; green means the embedding model is ready, yellow means semantic search is unavailable, and grey means enabled but not running | `[data-name="mneme-indicator"]` |
| MCP indicator | Appears while the MCP server is running; it shows idle status or the connected-client count and opens the MCP request log | `[data-name="mcp-indicator"]` |

The indicators are entry points, not the screen guides for their destinations. Quick settings contains
the two snip actions, **Record…**, **Keep Screen Awake**, live switches for MCP, Mneme, and (on
Windows) the clipboard listener, then a **Theme** block with compact **Dark** and **Light** preview buttons. Choose either
button to apply its saved default theme; the currently active choice is outlined. The popover stays
open so you can switch back immediately. Set the two defaults independently by right-clicking a
theme tile in [Settings](./settings.md#theme). Expand
**Record…** to choose **Full window**, **Active page**, or **Main editor area**. While the recording is
being prepared or captured, controls appear immediately before Minimize. They provide Start/Cancel
before capture begins, then Pause or Resume and Stop with the elapsed time. Click anywhere on a
service row to toggle it; the popover stays open so you can change several services at once. Mneme's Config &
monitoring and root search editors are documented in [Mneme](../mneme.md), and MCP connection
inspection is documented in [MCP Inspector](./mcp-inspector.md). The Snip actions open an Image View
page after capture. Press `Escape` or `Alt+F4` to cancel. If the capture fails, a message says so, and
starting a snip while one is open does nothing. On GNOME, **Snip Screen** opens the interactive Screenshot portal picker. GNOME
also saves the image under `~/Pictures/Screenshots/` and copies it to the clipboard; Persephone
attempts to delete the returned screenshot file after reading it. If deletion fails, the helper
warns on stderr and still opens the captured image. Other desktops may behave differently.

**Keep Screen Awake** asks the system to keep the display awake without needing video playback. It
applies to all Persephone windows during the current app run and turns off when the app quits. When
enabled, the quick-settings trigger turns orange and its title says that Keep Screen Awake is on.
The request does not override an explicit lock or a system policy.

The header's conditional controls are not errors when absent. Check the current state with
`ui.elements` or `window.screen.snapshot()` before describing one. Use `ui.highlight` to point at a
named control; `ui.guide.step` points at one and waits for the user. For a control outside the
header, pass its CSS selector or bare `data-name` instead. A visible backdrop for the Menu
Bar is also not proof that the Menu Bar is open; its `[data-name="menu-bar"]` element remains in the
DOM while closed.
