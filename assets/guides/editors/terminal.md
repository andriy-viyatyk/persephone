---
title: "Terminal"
audience: user
summary: "Open a local shell in a Persephone tab or use an external terminal."
---

# Terminal

Persephone includes the Terminal board. Open it from the **+** new-page menu or Tools & Editors.
It opens a local shell in an editor tab, where commands and output remain visible alongside your
other pages. You can create more tabs and choose a saved provider target from Terminal.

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

