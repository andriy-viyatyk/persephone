---
title: "Terminal"
audience: user
summary: "Open a local shell in a Persephone tab or use an external terminal."
---

# Terminal

Persephone includes the Terminal board. Open it from the **+** new-page menu or Tools & Editors.
It opens a local shell in an editor tab, where commands and output remain visible alongside your
other pages. You can create more tabs and choose a saved provider target from Terminal.

## Tabs, links and keys

**Restart** on an ended terminal opens the same shell in the same place of the list and in the folder the tab
was opened in. A right click pastes at once, also a text of several lines. A click opens a web link. A link
whose text differs from its address shows the real target when you point at it.

Right-click a tab, or its floating title when the panel is collapsed, for **Close**, **Close Other Tabs** and **Close Tabs Below**. The middle mouse button closes a tab too. Closing a tab ends its shell.

A dot on the icon of a tab tells its state: yellow when the shell has ended, red when it failed, blue while an agent works
in it. A terminal that runs has none. Drag the edge of the tab panel to change its width; the narrowest one shows only the icons.

**Find** marks every place, also in the output above, shows how many there are, and starts at the newest. `Enter` or `F3` goes
to the next one, with `Shift` to the previous one, and `Escape` closes it.

| Keys | Action |
| --- | --- |
| Ctrl+Shift+C | Copy the selection |
| Ctrl+Shift+V | Paste |
| Ctrl+Shift+T | New terminal |
| Ctrl+Shift+PageUp / PageDown | Previous or next terminal |
| Ctrl+Shift+F | Find |
| Ctrl+Up / Ctrl+Down on a focused tab row | Move the tab |
| Delete on a focused tab row | Close the terminal |

## Open Terminal here

Folder menus include **Open Terminal here**. In **Settings → General → Terminal**, choose its
target:

- **Persephone Terminal** (default) opens the bundled board and starts a local session in that
  folder.
- **External terminal** starts the configured system terminal. The **Terminal command** setting
  applies only to this choice; leave it empty to let Persephone detect an available terminal. Set a name
  found on `PATH` or a full path; a relative path is refused.

If the bundled board is disabled or unavailable, Persephone notifies you and tries the external
terminal. That fallback works only when external terminal launching is supported and an executable
can be started. A shell or working-directory error from the bundled board is reported directly and
does not start a second terminal.

Terminal sessions run on the local computer by default. SSH requires a separate terminal provider
that supplies a saved connection; installing the bundled board alone does not configure SSH.

## Board identity and existing installs

The bundled board is available without a trust prompt. If a trusted installed or local board has
the same author and name, the bundled copy becomes active while the other folder, grants, install
record, and settings remain. Board Info identifies the replacement and retains the existing
Uninstall or Unregister action. Disabling the bundled board makes the trusted copy eligible again.

