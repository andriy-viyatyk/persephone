---
title: "Boards — trust, rename and published boards"
audience: agent
summary: "Trust, forget and rename a board from script, discover/install/update published boards, and review a board before trusting it."
---

# Boards — trust, rename and published boards

### Trust, forget & rename a board

Three `app.boards` calls manage an **existing** board's lifecycle — for boards you did not
create (a folder the user points you at, or one you downloaded for review):

- **`boards.registerBoard(boardRoot)`** → `Promise<boolean>` — trust a board so it renders
  and runs. Shows a trust dialog — trust is never granted without that click. For a board you
  did not write, the decision behind it is the user's, never yours. Returns `true` if trusted (or already trusted),
  `false` if the user declines. Typical review flow: read the board's scripts/HTML, report to the
  user, then call this and let them answer the dialog.
- **`boards.unregisterBoard(boardRoot)`** → `Promise<void>` — untrust the board and remove
  its category membership. No dialog (it only reduces privilege): open board pages are released,
  the service is stopped, and pages with no other editor close. A page with another editor stays open. It throws for a
  bundled board; the user disables it instead.
- **`boards.renameBoard(boardRoot, newName)`** → `Promise<string>` — rename the board's
  folder within its parent, carrying trust, category membership and its position, and any
  catalog-install registration to the new path with **no dialog**. It stops the service and
  re-points open board pages. Returns the new root. Throws if the board is running (busy), is
  not a board, or the new name already exists. This solves "rename my board" as a single action with zero user clicks.

## Published boards — discover, install, update

Persephone ships against a curated **published-boards catalog** (a GitHub repo). Six `app.boards`
calls drive the whole lifecycle so you can do "find me a drawio viewer and install it" end-to-end
with **at most one user click per privilege-granting step**. Boards install into
`<userData>/data/boards/<id>` by default. Downloading a board **trusts nothing** — the code sits
inert on disk; only `registerBoard` (a user trust-dialog click) activates it.

- **`boards.searchPublished(query?)`** → `Promise<PublishedBoardResult[]>` — the catalog,
  filtered by a case-insensitive `query` over name/description/file-masks (omit for all), each
  result includes `version` (the latest catalog version) and is annotated with `installed`,
  `installedVersion`, `updateAvailable`, `compatible`, `size`.
  **Read-only, no dialog.** Refresh the catalog first with `boards.checkPublishedUpdates(true)`
  when you need current results; the `true` forces a refresh before the search.
- **`boards.getPublishedVersions(id)`** → `Promise<PublishedVersionResult[]>` — a board's
  version history, newest first, each flagged `compatible` (vs this app) and `installed`. For a
  Git-source board `compatible` and `minAppVersion` come from the release's manifest. Pre-releases
  are never listed or installed through `app.boards`; use Board Info for those.
  **Read-only, no dialog.**
- **`boards.downloadPublished(id, { dir?, version?, sourceKey? })`** → `Promise<string>` — download +
  sha256-verify + extract to disk and record it, **no dialog** and **without trusting**. Returns
  the local root. This is your **"can I trust this board?" entry point** — download, read the
  files, report, then let the user decide at `registerBoard`. Throws on an unknown id/version or
  an incompatible version.
- **`boards.installPublished(id, { dir?, version? })`** → `Promise<string | undefined>` — the
  interactive combo. For a not-yet-installed board it opens the **Board Info page** prefilled and
  the user walks Download → Register (the trust dialog is the consent); resolves the root once
  registered, or `undefined` if they close the page first. For an **already-installed** board with
  a `version`, it performs an update/rollback swap **with no dialog** (subject only to a
  close-pages prompt if the board is open); resolves the root, or `undefined` if the user vetoes
  that prompt. (A *fresh* install always installs the latest; for a specific fresh version use
  `downloadPublished(id, { version })` + `registerBoard(root)`.)

### Catalog retirement metadata

`retiredInAppVersion` is an optional, validated catalog discovery cutoff. A release manifest can
declare:

```json
{
  "version": "1.0.2",
  "retiredInAppVersion": "5.0.26"
}
```

Persephone versions before 5.0.26 can still discover the entry; versions at or above that cutoff
hide it from catalog search and file/folder install offers. This is not a runtime compatibility
requirement, and does not remove the catalog record used by installed-board properties or version
management. A cached record from before publication has no cutoff until refresh succeeds. Clients
that predate the field ignore it.
- **`boards.uninstallBoard(id)`** → `Promise<boolean>` — shows a confirmation that says whether the
  board folder is **deleted** or **kept** (a folder published from this computer stays; for an unknown
  origin the user chooses), then releases open board pages, stops the service, and removes trust,
  category membership and the install entry. Returns `true` if uninstalled, with or without the
  folder, `false` if cancelled. Throws if the id is not installed.
- **`boards.checkPublishedUpdates(force?)`** → `Promise<BoardUpdateInfo[]>` — refresh the
  catalog (`force: true` bypasses the periodic-check gate) and list installed boards with a
  compatible newer version. **No dialog.**

## Publish a board from Board Info

When the user asks to publish a board, use the open **Board Info** page's editor facade (the
`board-info` page editor), not the `app.boards` install methods above. See the [Board Info editor
facade reference](../../scripting/api/page-editor-facades.md#board-info-editor-facade) for the
complete result types and cautions.

- For a local board, call `listPublishFiles(sourceKey)` and then
  `publish({ sourceKey, include, pullRequest? })`. The source key must identify a catalog already
  registered in Persephone. Review the returned file rows and pass selected paths; Publish always
  uses `boards/<id>` and requires `board-manifest.json` with a `version`.
- Any path segment starting with `.env` (any letter case) is refused; a tracked one blocks `push` and
  `release` until the local file is deleted or renamed.
- For a Git board, call `listPushFiles()` before `push({ include, message?, pullRequest? })` or
  `release({ include, version, notes?, pullRequest? })`. `listPushChanges()` lists the tracked files that
  go along automatically (`modified`, `deleted`, `kept`); `include` selects untracked candidates. Release requires a new strict SemVer version.
- Inspect `result.kind`: `done`, `conflict`, `refused`, and `pull-request` need different handling.
  A pull-request result leaves Publish unlinked; merge it, then publish the same content again. A
  Release pull request creates no tag; after merge, release the same version again to tag it.

Pull-request mode pushes a branch. Persephone creates the request when GitHub credentials are
available; otherwise, use the returned branch on the source host. These calls do not open the
Board Info dialog, choose files automatically, or turn a pull-request result into a completed
publish.

### Reviewing a board before trusting it

When the user asks *"can I trust this board?"* (or you're about to register one they didn't
author), **review it before `registerBoard`**:

1. `const root = await boards.downloadPublished(id)` (or use a folder the user points you at).
2. Read **every** file in the folder — `index.html`, `app.js`, all of `scripts/`, any bundled JS.
   The iframe CSP blocks remote network from the board page; trusted boards can also use
   `persephone.fetch(url, init)` to make remote requests through Persephone, optionally with
   `{ tor: true }` or `{ proxy: "host:port" }`. That API sends only the supplied headers, is not
   subject to browser CORS, and returns a standard `Response`. Backend `scripts/` run as full OS
   processes with the user's privileges and are NOT sandboxed — that is where risk lives.
3. Flag: data exfiltration (unexpected network hosts / uploads), credential or filesystem access
   beyond the board's stated purpose, destructive `persephone.execute` usage (deletes, overwrites,
   shelling out to dangerous commands), obfuscated/minified logic that hides intent, and above all
   **anything that downloads code and runs it** — that is code the user has not seen and which can
   change after they trust it.
4. Report your findings to the user, then call `boards.registerBoard(root)` — the trust
   decision is theirs. Never trust a board on your own judgement; when they have asked for it to be
   trusted, answering the dialog carries out their decision.

The full checklist — what trust actually grants, what to grep for and why, vendored-library
supply chain, command injection, and when to re-review (an update keeps the board's existing
trust) — is <!-- board-template:exclude -->[Reviewing a board before you trust it](../board-review.md)<!-- /board-template:exclude -->,
`guides.agents["board-review"]`.

These members are `call` paths on `boards.*`; read `boards.$help` for the live signatures and cautions.

### Model coverage by open mode

Which published boards publish a page model at `pages[id].editor.app`, and in which open modes. A board
without one is driven through its UI (`window.screen.*`) and its own guide.

| Board | `editor.app` | Open modes |
|---|---|---|
| `agent-log-viewer` | No | File-backed `.jsonl` |
| `aivision-explorer` | No | Direct board |
| `audio-player` | Yes (full only) | Direct board/catalog/playlist; plain audio is light mode with no model |
| `audio-recorder` | No | Direct board |
| `cert-viewer` | No | File-backed certificate formats |
| `chess` | Yes | Direct board |
| `claude-agent` | Yes | Direct board |
| `drawio-viewer` | Yes | File-backed `.drawio`; direct board |
| `excel-viewer` | Yes | File-backed `.xls`/`.xlsx`; direct board |
| `font-viewer` | No | File-backed font formats |
| `force-graph` | Yes | File-backed `.fg.json`; direct board |
| `gem-keep` | No | Direct board |
| `notebook` | Yes | File-backed `.note.json`; main editor frame |
| `pdf-viewer` | Yes | File-backed `.pdf`; direct board |
| `pe-viewer` | No | File-backed PE formats |
| `powerpoint-viewer` | Yes | File-backed `.pptx`; direct board |
| `speech-to-text` | No | Direct board |
| `sqlite-viewer` | Yes | File-backed database formats; direct board |
| `text-to-speech` | No | Direct board |
| `theme-editor` | Yes | Direct board |
| `todo` | Yes | File-backed `.todo.json`; direct board; main editor frame only |
| `torrent-viewer` | No | File-backed `.torrent` |
| `translate` | No | Direct board |
| `wake-word` | No | Direct board |
| `word-viewer` | Yes | File-backed `.docx`; direct board |
