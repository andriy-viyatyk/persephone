---
title: "Board"
audience: both
summary: "Sandboxed custom HTML applications and file editors backed by scripts and board manifests."
editorId: "board-view"
---

# Board

A Board is a custom HTML application hosted by Persephone and backed by scripts in a board folder.
Boards can be dashboards, viewers, tools, or custom editors associated with file masks.

## How to Open

Open a trusted board from the Explorer **Boards** panel, a `board-manifest.json` row, or the Editors
tree in **Tools & Editors**. Bundled boards appear under its **Built-in** folder and do not
ask for trust. Published boards can be installed from the catalog. A trusted or bundled board
declaring `fileMasks` can appear in the editor switch for matching files; a board declaring
`folderEditorMasks` can open as the editor for matching folders. See [Boards](../boards/index.md) for
the file and folder association details.

## Layout

```
+---------------------------------------------------------------------+
| [Explorer] [Back][Forward] [Text] [Board controls] […] [Switch]     |  Board toolbar: history follows Explorer; board controls and menu follow
+---------------------------------------------------------------------+
| [Board]                                  [Script panel]             |  board content and optional script panel
+---------------------------------------------------------------------+
| [script] [board start items] [spacer] [legacy text] [board end items] [pipe] [source badge?] [encoding] | Board footer status bar; the badge appears only when the page has a real content source. A board that edits no text has the bar only when the board or the source has something to show there
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- File Explorer → `board-toolbar-explorer`
- Page Back / Forward → `page-history-back`, `page-history-forward` (right after File Explorer)
- Board controls → `board-toolbar-control-<id>`, one per control the open board declares, in the order it declared them; absent when the board declares none
- Board status items → `board-status-bar-item-<id>`, one per visible item the trusted main frame declares; hidden items have no entry
- Toolbar text → no entry: a label, not a control, and empty unless the open board fills it
- … (Board actions) → `board-toolbar-more`
- Reload board / Open board log / Board properties → no entry: they are items inside the … menu, not toolbar controls
- Trust board → `board-trust`
- Editor switch and generic Page navigation → no entry: Board owns its toolbar and draws no generic shell switch
- Board webview controls → no entry: embedded board content

### When the board is untrusted

```
+---------------------------------------------------------------------+
| [Trust board]                                                       |  center of the untrusted board placeholder
+---------------------------------------------------------------------+
```

### When the board script panel is mounted

```
+---------------------------------------------------------------------+
| [Board]                                  [Script panel]             |  board webview with script panel mounted
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Board webview controls — no entry: embedded board content is addressed through the board frame automation surface.
- Generic Page navigation and Editor switch — no entry: Board uses its own toolbar and switcher.

## Board capabilities

Boards own their HTML, CSS, and JavaScript UI and can call backend scripts through the
`persephone.execute()` channel. Integration helpers cover notifications, file/folder dialogs, raw
links, and file access. The `--p-*` theme contract follows app theme changes. The board toolbar can
reload the board, show its log, and switch declared secondary views. Custom editors may either own
local file I/O or use a content host for Persephone-managed encoding, encryption, autosave, and
unsaved changes.

The File Explorer button opens a new Explorer at the board's declared working folder when it
exists. Otherwise it uses the claimed folder, the edited file's folder, or the board's folder, in
that order. If the page already has an Explorer or sidebar, the button toggles it and keeps its
current folder.

Bridge **1.46.0+** lets boards await `persephone.openRawLink(path, { revealLine, highlightText })`
to open a source file at a requested line, reusing and activating an already open matching page.
This user-visible navigation does not require the board's `fileSystem` grant and returns no file
contents. Bridge **1.57.0+** adds `{ inPlace: true }` to navigate content in the page hosting the
board, without an `appScripting` grant; normal save/discard/cancel prompts apply, and navigating
away can dispose the calling board frame before its promise settles. It cannot be combined with
`reuseKey`. A board can run a built local app with
`persephone.openRawLink(runUrl, { editor: "browser-view", reuseKey: "my-board:run" })`; the stable
key gives that board its own reusable Browser page. See the [agent bridge reference](../agents/boards/index.md).

Bridge **1.48.0+** lets a board open a board folder it is authorized to list with
`persephone.openBoard(folder)`. The target board follows the normal trust flow; set
`minBridgeVersion: "1.48.0"` when relying on this method.

Bridge **1.47.0+** lets a board register a TypeScript project folder with
`persephone.registerTypeScriptProject(root)`. Text pages that edit `.ts` or `.tsx` files under it
then get project IntelliSense, and a **Show TypeScript errors** toolbar toggle appears on those pages.
The highlighted errors are a subset of what `tsc --noEmit` reports. A page that was already open
when the project registered keeps its text, cursor and scroll but loses its undo history.

## Trust and safety

Installed or otherwise untrusted boards show the **Trust this board?** gate before rendering because
their bridge access must be approved. The dialog lists the permissions requested in the board's
manifest; enabled permissions are enforced, and higher-risk entries such as running programs,
app scripting, or full file/network access are marked **Full access**. With all permissions off, a
board can still show its own pages, work with its currently opened document, copy to the clipboard,
and open links inside Persephone. Bundled boards supplied by Persephone skip the trust gate.

Trust is remembered per board root, together with the `name` and `author` in the board's manifest; a
change of either asks again. A trusted parent folder does not trust boards inside it; each
board must pass its own trust gate. If a trusted board adds a permission or raises an access level,
opening or reloading it shows **Board permissions
changed**: the kept (check), added (**+**) and removed (struck-through **−**) permissions in one list,
with **Accept** or **Unregister board** (a catalog install is uninstalled). Closing the dialog takes
the board off its page and asks again next time. Permission reductions
apply without a prompt. API-created boards
from `app.boards.createBoard` and `createDemoBoard` scaffold and auto-trust their board; the
installed/published-board path still uses the user trust gate.

If a bundled board is disabled while its page is open, the page shows the untrusted screen until the
board is enabled again. Removing or unregistering a board closes its open pages and stops its
background service.

A board without a permissions object, including one using the old list format, is shown as
**Unrestricted** for compatibility. These boards are deprecated and will stop working in a future
Persephone release. The trust dialog warns on first trust, and opening an already-trusted board
shows a persistent warning. Ask the agent that built it to add a `permissions` object. For the full
permission list and file access scopes, see [Boards](../boards/trust-and-permissions.md#service-declarations-in-board-manifestjson).

## Agent API

After narrowing `page.editor.id` to `board-view` or `board-editor:<root>`, the `BoardEditor` facade exposes trust/render state,
manifest metadata, reload, status, declared secondary views, snapshots, clicks, typing, evaluation,
screenshots, network requests, and frame selection. Verified chrome elements include
`board-toolbar-explorer`, `board-toolbar-more`, and `board-trust`. A trusted board that publishes `persephone.aiVision.expose(root)` also exposes
its optional named model at `page.editor.app`, with help, hints, state, methods, elements, and
highlighting in the owning frame. Board iframe content without that model is reached through
snapshots rather than the chrome inventory.

A board's `alert()`, `confirm()` and `prompt()` open a Persephone dialog in the app window, titled
with the board name. Agents see it in `window.screen.snapshot()` and can answer it there, through
the MCP dialog notice, or with the board page's `dialogs()` / `handleDialog()`. While it is open
every board pauses (boards share one renderer process); closing the page or reloading the window
cancels it. Child `about:blank` and `srcdoc` frames a board creates still use native dialogs.

The app's `board-info` id is a separate screen-owned content-host exception: the page lifecycle can
accept it through `pages.addEditorPage` because its registration has `hasContentHost: true`. This does
not make `board-info` one of the 23 editor guide pages, and the old blanket claim that every app/tool
page is rejected is incorrect.

## Errors and limits

Untrusted content remains restricted until the user answers the trust prompt. A board can be trusted
but still fail to load because of its manifest, script, or iframe content; use its status and log for
diagnosis. See [Boards](../boards/index.md) for manifests and custom editors.
