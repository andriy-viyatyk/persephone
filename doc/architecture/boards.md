# Boards

A **Board** is a small local web application (plain HTML + JS) owned by the user, hosted in an in-DOM cross-origin
`<iframe>`. A board is any folder carrying a `board-manifest.json` identity file — it can live anywhere on disk. The
Create-board dialog defaults the target to the current Explorer root (when one is open); a board can be created at
any path.

This page covers the board model, isolation, trust, editor claims and discovery. The bridge and what a board page
does are in [board-bridge.md](board-bridge.md). Module services and providers are in
[board-services.md](board-services.md), catalogs and publishing in [board-catalogs.md](board-catalogs.md),
capabilities in [capabilities.md](capabilities.md). The author-facing contract is in the [board
guides](../../assets/guides/agents/boards/index.md).

## Board structure

**Board structure:** `board-manifest.json` (identity marker plus optional `settings`, file and folder editor
association fields, user-trust-gated for external boards — never trust flags), `index.html`, `app.js`, `style.css`,
`lib/ui-kit/` (the board's own copy of persephone-ui-kit, see [below](#the-ui-kit-in-a-board); the Demo board and older ones
have `board-base.css` instead), optional `scripts/` folder, optional `icon.svg`/`png`/`ico` (shown in tab, boards tree,
sidebar). App-owned bundled boards live under `assets/boards/<id>/`; their manifests and files are part of the
installed resources.

## Isolation

- The `board://` handler adds `charset=utf-8` to every text MIME response (HTML, JavaScript, CSS, JSON, Markdown,
  CSV, XML, YAML, SVG, and plain text). This is explicit because the injected head fragment can precede an author's
  `<meta charset>` by more than the encoding-sniffing window. Board files and pipe responses use the shared
  extension-to-MIME table in `/src/shared/mime-types.ts`.
- The board loads in a plain `<iframe src="board://<host>/index.html">` rendered in the host renderer's DOM — no
  `sandbox` attribute (a bare `sandbox` forces an opaque origin with no stable per-board storage). Each board gets a
  **distinct cross-origin** `board://<host>` origin, where `host` is a stable hash of the normalized board root
  minted by `registerBoard` in the main process. Isolation from the Node-privileged host comes from the Same-Origin
  Policy (a cross-origin child cannot reach `window.parent`), `nodeIntegrationInSubFrames: false`, and the served
  CSP — adequate for trusted, user-authorized local code. Because the iframe lives in the DOM, all host overlays
  (page-tab context menu, dropdowns, dialogs, command palette, tooltips) compose over it naturally. This mirrors VS
  Code's editor-webview model.
- The `board://` protocol is registered **once** on the shared host session and routes by **host → board root** (a
  `Map` registry, populated on board open, dropped on close). It serves the board's local files; the CSP
  (`connect-src 'self'`) blocks direct remote network access from the frame. Boards with a granted `network`
  permission can use the `persephone.fetch()` bridge, which routes requests through the app's Node HTTP client. For
  `network: "internet"`, each redirect hop is DNS-resolved and rejected if any answer is a private address; direct
  connections pin DNS lookup to those checked addresses, while requests using a configured Browser/Tor route keep
  that route. A proxy that the board names is a destination too: its address passes the same check on every hop, and the
  connection goes to a checked address. `network: "full"` permits private destinations. Requests to the app's MCP
  endpoint, under any spelling of its address, also require `appScripting`. Distinct `board://<host>` origins give
  per-board `localStorage`/IndexedDB/cookie isolation without separate session partitions. Per-board origin isolation replaces process-level isolation; the bridge remains
  bounded by the user-granted manifest permissions described below.

## Trust

**What trust is**

- Only external boards the user trusted render and run. Bundled boards under `assets/boards/` need no trust entry.
- Trust is never read from a manifest or any in-board file: a received board cannot trust itself.
- A foreign board shows the "Trust board" dialog on first open. Boards created through Persephone's API
  (`app.boards.createBoard` / `createDemoBoard`, by user or agent) are trusted at creation.
- If every caller that started a shared trust preflight has closed before the dialog opens, the request
  returns without asking; another live caller keeps the shared request active.
- Trust and permissions are separate. Trust lets a board run; the granted permissions limit its bridge.
- Boards never nest. Trust, grants and the service supervisor use each board's exact `BoardRoot.key`.

**Where it is stored**

- Main owns the decision and persists it in `trustedBoards.json` under `<userData>/data/`. Each record holds the
  root, the granted permissions and service uses, the remembered files and folders, and the board's identity.
  The older `trustedBoards.txt` path list and legacy path data are migrated from the current manifests.
- Main sends one full board snapshot over typed IPC. The renderer `BoardRegistry` in `src/renderer/api/boards/`
  is its read-only mirror for trusted and enabled bundled boards. Disabled bundled boards are not permitted.

**Identity rule**

- A record belongs to the manifest's `author` and `name` at its root (missing field = empty text).
- Another identity there ends the record: its permissions and remembered paths are gone, the event is written to
  the board log, and the board is asked about like a new one. This includes a board that renames itself.
- A record without a stored identity adopts the board found there. If its folder is gone while the drive is
  present, it is marked to match no board.

**No-manifest rule**

- A root without a readable manifest gets no permissions, no service and no dialog. The record is kept as it is,
  and the board gets its grants back when the manifest can be read.
- Such a board cannot be trusted. A failed manifest read is not cached.

**Rename**

- `app.boards.renameBoard` moves the record to the new root (`moveBoardTrust`). It reads no manifest and grants
  nothing, so a pending permission change stays pending. A record already at the new root is replaced.

**Permission change**

- A changed `permissions` or `uses` set needs the user's acceptance before the new set is used. Reductions apply
  without a prompt.
- The trust dialog and Board Info list the enabled capabilities and mark broad ones **Full access**.
- For object-form `permissions`, the main-process bridge and the device-permission policy enforce the grant.
  Manifests without a declaration, or with the old string-array form, keep legacy behavior and warn.
- Bundled boards are granted what their shipped manifest declares.

**Remembered paths**

- Remembered files and folders live on the record and end with trust. Accepting a permission change keeps the
  stored paths the dialog showed.
- They are looked up by the `BoardRoot` key of the root that the board was opened by. Real paths only compare files.

**Entry checks**

- `recheckBoardAt` compares a root with the last rebuild before board code is loaded or started: a `board://`
  file request, a service start, a program or script start from a board page (every runner event), a terminal
  launch and a browser-session script. A replaced folder ends trust there; a manifest that broke or came back
  triggers a rebuild. A root whose manifest can no longer be read also has its watches and browser sessions closed.
- The check first waits for a running trust change, because the records change before the consumers get the new
  snapshot. So it must not be called inside the trust queue. It waits until every consumer holds the new snapshot,
  not until the processes that the old one allowed have stopped: a snapshot listener applies it before it returns,
  and the stops finish outside the queue. A service start waits for a stop of the same board.
- `board://` serves no file of a root that has no grant.

**Owners**

- `BoardRoot` (`src/shared/board/board-root.ts`) validates absolute roots and owns their comparison keys.
  `BoardGrant` (`board-grant.ts`) owns permission projection and comparison. Do not parse manifests, compare roots
  or check permissions elsewhere.
- `src/main/board/board-manifest-reader.ts` is main's only normalized, mtime-checked manifest reader.

## Reload and failure reporting

**Reload & failure reporting:** Boards do not auto-reload; the manual **Reload board** action in the toolbar's **…**
menu and `pages[i].editor.reload()` remount the iframe to pick up edited files. Each main-frame load appends a
`----- board loaded -----` separator to `ui.log`; earlier service output and diagnostics remain available across
reloads. All board-log writes are serialized by the main-process writer in `src/main/board/board-log.ts`, and the file is
bounded at 256 KiB by trimming toward its last ~128 KiB on overflow. Ordinary boards keep `ui.log` under their board
root; bundled boards use `<userData>/board-logs/<id>/ui.log` (on Windows,
`%APPDATA%\persephone\board-logs\<id>\ui.log`). Load failures funnel into that log and a toast; the main process
reports navigation failures, the shim reports CSP and uncaught author errors, and a handshake watchdog flags a board
whose bridge never connects.

## The UI kit in a board

- **A board has its own copy** of the kit's files in `lib/ui-kit/` and never loads them from Persephone, so a new Persephone can't break
  a board that works, and the same board runs in the VS Code extension. A copy changes only when somebody asks for it.
- **The files come from the submodule.** `scripts/lib/ui-kit-assets.mjs` runs the kit's board build into `assets/ui-kit/` and copies the kit's
  documentation to `assets/guides/agents/ui-kit/<package>/`, at every `npm start` and production build. Both folders are
  generated and not in Git, so files and documentation always belong to the same commit. `packages.json` beside them is the only list of files and needs.
- **`src/renderer/api/boards/board-ui-kit.ts`** has the two calls: `boards.getUiKit` only reads, `boards.copyUiKit` adds packages, refuses a
  copy of another version, and replaces it with `update: true`. It writes `VERSION.txt` last, so the same call repairs a copy that broke off.
  A new blank board gets `core` through the same code.
- **How to design a board** is for agents: `guides/agents/boards/build-a-board.md` has the steps and what only a board has, and the kit's
  `design.md` how a good view looks. Both are about the view only; how a board behaves is decided by the agent that builds it.

## Older boards: the chrome layer

**Chrome parity:** `board-base.css` carries an opt-in class layer — `.p-toolbar`, `.p-btn` (+ variant modifiers),
`.p-input` / `.p-select`, `.p-sep`, `.p-spacer`, `.p-toolbar-title` — whose sizes are those of the app's own toolbars,
buttons and inputs (`theme/tokens.ts`), expressed through the `--p-*` contract. New boards have the kit instead; only the Demo board still gets this file.
It exists because boards are agent-authored: an agent left to invent its own chrome reliably produces a bar half
again too tall (comfortable-looking vertical padding on a control) painted on `--p-panel`, a *content* surface,
rather than the darker `--p-bg-dark` the app's chrome uses. The layer also encodes the app's control-size split,
which is the failure that survives an author getting the bar height right: a toolbar control is the **small** tier
(24px, 12px text, as in every editor toolbar of the app), while the 26px medium size belongs on a page
or in a dialog. `.p-btn` therefore defaults to 26px but takes the small metrics automatically inside a `.p-toolbar`,
with `.md` as the escape hatch — a bar of medium buttons looks plausible in isolation and only reads as oversized
next to the app's own chrome, so it is not a mistake an author catches by looking at the board alone. Opt-in by
class rather than by element, so a vendored library's own controls — av-grid, flatpickr, tom-select, all loaded
*after* `board-base.css` — keep their styling. The stylesheet is **copied at creation, not linked**, so it is a
snapshot: changing it affects new Demo boards only, and an existing board keeps the copy it was created with until
someone overwrites it.

## Lifecycle and open-by-link

**Lifecycle & open-by-link:** `app.boards` is the renderer Object Model API for board lifecycle — `createBoard` /
`createDemoBoard` / `openBoard`, plus registration, rename, and published-catalog operations. Its invariant is *the
API requests, the user's dialog click grants*: scripts can drive the discover→download→review→register→update
lifecycle but cannot self-trust. The `boards.*` call paths expose this lifecycle to agents. `createShortcut()`
creates a Windows shortcut, and `openBoardWindow()` creates or focuses a standalone board-mode window; both require
an absolute board root that is trusted or bundled, and are available through both `boards.*` and `app.boards.*`.
`openBoard()` remains the ordinary-tab operation. A board is opened through the canonical `openRawLink` pipeline; a
resolved direct-folder board uses a validated `folder-editor://` link and is constructed with the claimed folder
separately from its installed root.

## Editor claims

Trusted boards and enabled bundled boards may extend editor switching with manifest `fileMasks`, narrowing
`folderMasks`, switch-only `contentMasks`, or direct-folder `folderEditorMasks`/`folderEditorPriority`. Direct
folder claims match the folder itself, compete with built-in folder priorities, and pass the claimed absolute path
to the board as `getFolderPath()`; `boardRoot` remains the installed board root. Content masks can identify an
untitled or otherwise unmatched page without changing which editor wins file-open resolution. A trusted board that
declares a safe `guides` folder contributes an isolated guide mount under `installed-boards/<board-id>/`, shared by
the About browser, `F1`, MCP guide tree, and guide search.

See [Custom-Editor Boards](editors/custom-editor-boards.md#custom-editor-boards) for the editor kinds and resolution.

## Bundled boards

Bundled boards are app-owned rather than user-trusted: they are discovered from the installed resources, never
copied or written to the persisted trusted-board records, and do not show a trust dialog. The Built-in tab presents
their creatable item and its Disable action; disabling a board removes its file masks and capability/provider/scheme
registrations through the same reactive rebuild. `selectActiveBoardSources()` in
`src/shared/board/board-bundled-replacement.ts` also resolves same-identity collisions: an enabled, compatible
bundled board replaces a trusted installation across the active registry and service snapshot. The trusted files,
grants, and installed record remain intact; persisted page roots and category pins resolve through the registry's
replacement map, so disabling the bundled board makes the trusted installation eligible again.

A board page cannot import app source, so a bundled board carries committed copies: the REST Client's
`lib/http-command.js` is built from `src/shared/http-command/` (`npm run build-rest-client-lib`), and
`scripts/bundled-boards-check.mjs` (in `npm run lint`) fails when it is out of date. Terminal and REST Client are built
with persephone-ui-kit and, like every board, have a copy of their own in `lib/ui-kit/` (the commit is in its `VERSION.txt`).
A new kit reaches them only when somebody copies it from `assets/ui-kit/` and looks at the board.

A board page that cannot show its board (not found, not trusted, disabled, content error) shows the reason under the
page toolbar, with its editor switch. A disabled bundled board offers **Enable** there, and its Board properties has
Disable or Enable in place of Unregister.

## Discovery and switching

**Discovery & switching:** Boards are listed wherever a boards tree is rendered — a shared, fully-expanded tree
(folders compacted VS Code-style; `BoardsTree.ts`, which extends `components/RootsTree.ts`) fed from the renderer
`BoardRegistry`, with the Boards panel adding local `.boards` discovery. The tree of registered toolsets
(`editors/tools/ToolsTree.ts`) extends the same class. The **Explorer-sibling "Boards" panel** (`BoardsSecondaryView`, backed by
`ExplorerEditor` exactly like Search) lists permitted board roots beneath the Explorer root plus manifest-bearing
direct children of its `.boards` folder; untrusted discoveries open the existing trust view, and discovery does not
grant permission. The global **"Tools & Editors → Editors" tree** (`EditorsTreeView.ts`) lists all trusted boards
across roots alongside built-in editors. Boards are assignable alongside built-in editors through ordered membership
in the `editor-categories` setting, owned by `EditorCategoriesModel` (`api/editor-categories.ts`, board refs are
`board:<root>`); every trusted board can be assigned, including file-associated boards, while disabled bundled
boards are excluded. The Explorer also adds an "Open Board" trailing button on `board-manifest.json` rows; the row's
normal click still opens the JSON in Monaco. An open board carries its own Persephone toolbar (`BoardToolbar`): a
File Explorer button that creates a sidebar Explorer rooted at the board's declared working folder, then the claimed
folder, edited file's folder, or board folder. `persephone.setWorkingFolder(path)` sets a transient
trusted-main-frame declaration without changing the folder claim; the path is rechecked when the Explorer opens. An
existing Explorer or sidebar only toggles and keeps its current root and state. The rest of the toolbar has a text
slot, and a single … button (`board-toolbar-more`) whose menu holds Reload board, Open board log and Board
properties (→ Board Info). Those three are recovery and inspection actions that a working board never needs, so they
sit one level down rather than competing with the controls the board itself declares; the update-available dot rides
on the … button, which is the only place for that cue. The text slot is **empty** unless the open board fills it
with `persephone.toolbar.setText()`; it does not show the board root path, which the user cannot act on. The path
remains reachable through … → Board properties and the tab's Copy Board Path, and is the slot's tooltip while a
board's text is shown. A board may also declare its own controls into that toolbar —
`persephone.toolbar.set()`/`update()` push a descriptor array from a fixed catalog (button, toggle, menu, select,
segmented, input, breadcrumb) and each interaction is delivered back as an action event; Persephone renders and
themes them, caps them at eight. The item in `BoardFrameChrome` holds a
control's value: the view writes a user change into it (a text box on each keystroke) and only the message to the board
waits. A `set()`, or a patch that names `value`, wins and cancels that message. Breadcrumbs share the flexible
text slot, hiding but retaining its text until removed. Segmented controls are a joined row of selectable options. Each control is registered under
`board-toolbar-control-<id>` so an agent can address them. Both the controls and the text are transient: a reload
retires them until the board declares them again. Opening a file whose mask a not-yet-installed catalog board claims
adds a `"+"` segment to the editor switch (`Text | +`) that leads to the Board Info install screen. The "Tools &
Editors" sidebar panel has an "Open in new tab" button that opens the full-page **hub** (`editors/tools-hub/`),
whose "Search boards" tab browses the published catalog.

The Explorer and Boards panels are separate optional panel editors ordered by their `panelOrder` values. The Boards
panel reads the current Explorer root through its page host.

## Automation and libraries

**MCP automation:** Boards expose `pages[i].editor.*` for snapshots, interactions, evaluation, reload, and
secondary-frame selection. Board pages appear in `pages` with `editor: "board-view"` and a `selectedBoard` field.

**Recommended components** in `boards-assets/`: a catalog of 11 vetted libraries, for what the kit doesn't have (charts, diagrams,
kanban boards) and for older boards; an entry with a `kit` field is replaced by the kit. They are av-grid
(**no skin**, it reads `--p-*` itself), plus 10 with pre-built skins (Tabulator, Chart.js, Flatpickr, Tom Select,
marked/highlight.js, Mermaid, Split.js, SortableJS, Tippy.js, native `<dialog>`). Described in
`boards-assets/manifest.json`; adoption playbook in `boards-assets/README.md`.
