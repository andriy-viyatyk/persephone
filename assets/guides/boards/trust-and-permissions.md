---
title: "Boards — trust and permissions"
audience: both
summary: "The board trust gate, the board-manifest.json minBridgeVersion and permissions object, what each permission grants, network and file access."
---

# Boards — trust and permissions

## Board trust gate

**Each board must be trusted before it renders or runs.** Trust is the first gate; the board's `permissions` in `board-manifest.json` are a second gate that limits what its bridge can do. The Trust board dialog lists the permissions the board requests in plain language. Permissions marked **Full access** can reach everything your user account can. A board with every permission off can still show its own pages, work with the document opened in it, copy to the clipboard, and open links inside Persephone.

- **Boards you create** (via **"New board"**, `app.boards.createBoard()`, or the `boards.createBoard` call path) are **auto-trusted immediately** — no prompt appears.
- **Foreign boards** (any board Persephone did not create for you) show a **Trust board** dialog on first open:

  The dialog lists the board's requested permissions, one per line with a check mark, before you decide. Review the list carefully; **Run programs and scripts**, **App scripting**, and unrestricted file or network access are marked **Full access**. Only trust boards you created or fully understand. If you're not sure about a board, ask your AI agent to review its scripts before trusting it.

- **Boards panel discovery does not grant permission.** The Boards panel also lists folders directly inside the Explorer root's `.boards` folder when they contain `board-manifest.json`. Discovery does not parse the manifest or trust the board. An untrusted entry stays behind the existing trust view; click it to review the permissions before deciding. The entry remains listed after you untrust it while it is still inside `.boards`, and its files remain on disk.

- **Trust is per exact board root**, remembered across app restarts together with the permissions you granted. Trusting a parent folder does not trust boards inside it; each board must pass its own trust gate. Once trusted, you are not prompted again unless the board asks for new or broader permissions (see below), or its `name` or `author` changes. Trust is stored in `%APPDATA%\persephone\data\trustedBoards.json` on Windows or `~/.config/persephone/data/trustedBoards.json` by default on Linux.
- **Trust belongs to one board in one folder.** Persephone remembers the folder together with the `name` and `author` from `board-manifest.json`. If another board is put into that folder, or the name or author changes (by an update or an edit), Persephone asks you again, and the files and folders remembered for the earlier board are dropped.
- **A manifest that cannot be read gives no permissions.** Trust is kept, and the board works as before once the file is fixed.
- **Renaming a board with `app.boards.renameBoard` keeps its trust.** A permission change you have not yet accepted stays waiting. A folder renamed or moved outside Persephone is asked about again.
- **Link schemes are disclosed.** When a board claims URL schemes (link handlers), the Trust board dialog names them: links in those schemes open the board and hand it text it must treat as untrusted. Changing a board's link schemes does not show the permissions dialog again, and a link in a web page still asks for your consent for that site first.
- **Catalog source is shown.** For a catalog-installed board, the dialog includes the source name,
  repository URL, and branch above the permission list. Check that line as well as the permissions
  before trusting the board. Board Info shows the same source details for an installed board.
- **Permission changes need your decision.** If a trusted board adds a permission or raises its access level, the next open or reload shows a **Board permissions changed** dialog. It lists every permission once: a check for kept permissions, **+** for added ones, and a struck-through **−** for removed ones. When you have remembered files or folders for the board, the dialog says how many stay (its tooltip lists them) and **Accept** keeps them; unregistering drops them. Choose **Accept** to grant the new set, or **Unregister board** to untrust it (a board installed from the catalog is uninstalled, after a confirmation). Closing the dialog decides nothing: the board is taken off its page (a page left empty closes) and the dialog appears again the next time you open it. Reducing permissions takes effect without a prompt. Updating an installed board does not itself ask again unless its declared permissions, `name` or `author` change.

Changing a legacy board to an object-form permissions set also asks for trust once, even if the new
set is narrower than the old unrestricted access.

Boards whose manifest has no permissions declaration, or uses the old list format, are **Unrestricted** for compatibility and retain broad legacy access. These boards are deprecated and will stop working in a future Persephone release. The first-trust dialog explains this; opening an already-trusted affected board shows a persistent warning toast. Ask the agent that built the board to add a `permissions` object.

> Only trust boards you created or fully understand. The dialog's permission list shows what bridge access you are granting; review any **Full access** entry carefully.

**How to have it reviewed:** [Reviewing a board before you trust it](../agents/board-review.md) is the checklist to hand your AI agent — what trusting actually grants, what to look for in the board's scripts, and why a board that downloads code and runs it cannot be reviewed at all.

## Service declarations in `board-manifest.json`

Boards may declare `minBridgeVersion`, an object-form `permissions` set, and a board-relative `service` entry:

```json
{
  "minBridgeVersion": "1.30.0",
  "permissions": {
    "execute": false,
    "service": true,
    "fileSystem": false,
    "openExternal": false,
    "appScripting": false,
    "network": false,
    "clipboardRead": false,
    "camera": false,
    "microphone": false,
    "computerAudio": false,
    "geolocation": false,
    "notifications": false,
    "themes": false
  },
  "service": "scripts/service.mjs"
}
```

The minimum bridge is a compatibility requirement. The permissions object is enforced: each enabled
flag is a grant, and every omitted or false flag is denied. `fileSystem` can be `false`, `"board"`
(the board folder and files selected in its dialogs), or `"full"` (any file you can access).
`network` can be `false`, `"internet"` (public internet addresses), or `"full"` (also this computer
and the local network). A board can read the exact document currently opened in its simple editor
with `fileSystem: false`; this does not allow it to read another path or write files. Its own
`board://` assets remain available. Use object-form permissions and set `minBridgeVersion` to at
least `1.30.0`. A declared service is shown in Board Info and in the live
`app.boards.list()` status payload.

These grants control host APIs exposed to the board frame; they are not an OS sandbox for processes.
A declared service runs in a Node utility process, and `execute`/`executeNode` start ordinary Node/OS
processes. Those processes can access your files and network under your user account even when the
manifest sets `fileSystem: false` and `network: false`. In particular, `network: false` does not mean
the board's service is offline, and `fileSystem: false` does not block direct Node file access.

With `network: "internet"`, Persephone checks every address returned by DNS and connects only to
those checked addresses. A request is blocked if any answer is a local or private address, which
prevents a public hostname from being redirected to your local network through DNS rebinding.
The proxy that a board names in `persephone.fetch()` is checked like the target address, before any
connection.

Content from a Tor or proxied page does not go to a board you installed by itself, because the board
may load it over your direct connection. It opens in a built-in editor; if you switch to the board in
the toolbar, Persephone asks first. Scripts and agents are refused. Bundled boards are not asked about.

Requests that go through Tor, or through the proxy of the Tor or proxied page a download came from,
are not looked up on your computer (the proxy resolves the name); local addresses written as numbers
and `localhost` are still blocked.

The permission list in the trust dialog uses these meanings:

| Permission | Access it grants |
|---|---|
| `execute` | Run programs and scripts on this computer. **Full access.** |
| `service` | Run a background program while Persephone is open. **Full access.** |
| `fileSystem: "board"` / `"full"` | Read and write the board folder and files selected in its dialogs, or any file you can access. `content.open()` of a Mneme document needs `"full"`, unless the page was opened with it (`"board"` also covers the items in the list it was opened with). These grants also allow `openBoard()` for folders the board can list. Target-board trust remains a separate user decision. `"full"` is **Full access**. |
| `openExternal` | Open links or files in your browser or another app. |
| `appScripting` | Control Persephone, run app scripts, open and change pages, and use agent tools. **Full access.** |
| `network: "internet"` / `"full"` | Allows the frame's host-mediated remote requests through `persephone.fetch()` and HTTP(S) `content.open()`, to public internet services or also this computer and your local network. `"full"` is **Full access**. `false` denies those frame requests; it does not block a service or child process from networking. |
| `clipboardRead` | Read the contents of your clipboard. |
| `camera`, `microphone`, `computerAudio`, `geolocation` | Use your camera or microphone, capture audio playing on your computer, or read this device's location. Computer audio capture is available on Windows and Linux. Cancellation is currently unavailable on Linux because its echo tuning has not been verified. |
| `notifications` | Show desktop notifications. |
| `themes` | Create, change, delete, and apply app themes. This does not grant `appScripting`. |
| `browserSessions` | Open the listed websites in your browser profiles signed in as you, run the board's own script there, and read anything you can see there; the dialog also shows the board's stated purpose. **Full access.** This applies to every browser profile you have, including ones already signed in to those sites; the board chooses which. While a board has a session open, its page tab shows a sessions button (see [Page Tabs](../screens/tabs.md)). Adding a session, widening its sites, or changing its script or purpose asks you again; removing a session or narrowing its sites does not. |

The board frame's CSP also blocks direct remote `fetch()`/XHR connections. `openExternal` is a
separate permission for launching links in the OS browser or another app; it does not control service
network access. When **Settings → Link Open Behavior** is set to the OS default browser, an HTTP(S) link opened by a
board without `openExternal` opens in Persephone's internal Browser tab instead, with an info line
in the board log. That Browser page follows its own session and network settings, not the board
frame's `persephone.fetch()` grant. Other external schemes remain blocked and show the existing
warning. Grant `openExternal` when a board needs to open links in the OS browser or another app.

`fileSystem: false` still allows a simple board to read the exact document currently open in that
board. It cannot use this exception to read another path or write files. Boards can copy to the
clipboard and show in-board messages without asking for these permissions; `clipboardRead` only
controls reading clipboard contents.
