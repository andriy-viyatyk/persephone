---
title: "Mneme — Knowledge Base"
audience: both
summary: "An optional local knowledge base for full-text and semantic search over Markdown documents."
editorId: ["mneme-config", "mneme-root"]
---

# Mneme — Knowledge Base

**Mneme** is an optional, built-in knowledge base. Point it at one or more folders of Markdown documents and it indexes them for fast **full-text** and **semantic** (meaning-based) search. You can browse, edit, and organize those documents inside Persephone, and AI agents (Claude and others) can read, search, and maintain the same knowledge base over MCP.

Mneme is **off by default** and runs as a separate local service that Persephone launches in the background when you enable it. Persephone connects to the service over loopback HTTP. Your files on disk are always the source of truth — the search index is derived and can be rebuilt at any time.

> **Privacy:** Mneme runs entirely on your machine over loopback (`127.0.0.1`). Indexing and search are local; enabling semantic search downloads an embedding model once, after which no document data leaves your computer.

## Layout

### Mneme Config

```
+---------------------------------------------------------------------+
| [connected status]                               [MCP] [Log]        |  Mneme status bar: state at left, service actions at right; Restart appears when disconnected
+---------------------------------------------------------------------+
| [Embedding model]                                [Update/Load model]|  embedding model section header
| [Roots] [Add root]                                [Reindex all]     |  roots section header above its body
+---------------------------------------------------------------------+
```

### Mneme Root

```
+---------------------------------------------------------------------+
| [Page nav] [Back][Forward]                  [Editor switch]          |  page toolbar: history and navigation at left, switch at right
+---------------------------------------------------------------------+
| [Search query] [Text/Vector/Hybrid] [Filters]             [Search]  |  Mneme search toolbar, query and mode at left, Search at right
+---------------------------------------------------------------------+
| [include tags]                                                      |  expanded Filters panel, first filter row
| [exclude tags]                                                      |  expanded Filters panel, second filter row
| [date from] [date to]                                               |  expanded Filters panel, date range left and right
| [Clear]                                                             |  expanded Filters panel, bottom-right
| [status] [ranked results or empty state]                            |  result area below the filters
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Start Mneme → `mneme-start`
- Open Mneme settings → `mneme-open-settings`
- Open in MCP Inspector → `mneme-open-mcp-inspector`
- Open Mneme log → `mneme-open-log`
- Restart → `mneme-restart`
- Add root → `mneme-add-root`
- Reindex all → `mneme-reindex-all`
- Update/Load model → `mneme-update-model`
- Search query → `mneme-search-input`
- Search mode → `mneme-search-mode`
- Filters → `mneme-filters-toggle`
- Search → `mneme-search-run`
- Include tags → `mneme-filter-tags`
- Exclude tags → `mneme-filter-exclude-tags`
- Date from → `mneme-filter-date-from`
- Date to → `mneme-filter-date-to`
- Clear filters → `mneme-filters-clear`
- Page navigation and Editor switch → no entry: shell-owned controls

### When Mneme Config is stopped

```
+---------------------------------------------------------------------+
| [Start Mneme] [Open Mneme settings]                                 |  stopped Mneme page actions centered together
+---------------------------------------------------------------------+
```

### When Mneme Config is running or disconnected

```
+---------------------------------------------------------------------+
| [connected status]                           [Open MCP] [Open Log]  |  running or disconnected status bar; Restart appears when disconnected
+---------------------------------------------------------------------+
| [Embedding model]                                [Update model]     |  embedding model section header
| [Roots] [Add root]                                [Reindex all]     |  roots section header
+---------------------------------------------------------------------+
```

### When Mneme Root filters are open

```
+---------------------------------------------------------------------+
| [include tags]                                                      |  expanded Filters panel, first filter row
| [exclude tags]                                                      |  expanded Filters panel, second filter row
| [date from] [date to]                                               |  expanded Filters panel, date range left and right
| [Clear]                                                             |  expanded Filters panel, bottom-right
+---------------------------------------------------------------------+
```

### When Mneme Root is resolving, searching, or showing results

```
+---------------------------------------------------------------------+
| [resolving/searching/error status]                                  |  search status row above the results
| [ranked results or no-results state]                                |  result region below the search toolbar
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Page navigation and Editor switch — no entry: shell-owned controls are addressed by the shared chrome.
- Per-root dynamic reindex/remove/filter configuration controls and wiki tree rows — no entry: repeated data controls are owned by dynamic root/tree state; stable Mneme config/root facade anchors are the declared entries.

Evidence: `MnemeConfigView.ts:54-87`, `ModelPanel.ts:87-113`, `RootsPanel.ts:46-68`, and `MnemeRootEditorView.ts:296-415`.

## Enabling Mneme

1. Open **Settings** (sidebar button or the **Tools & Editors** panel).
2. Scroll to the **Mneme (vector memory)** section.
3. Check **Enable Mneme**.

Persephone launches the Mneme service and connects to it over loopback HTTP. If the helper cannot start, Persephone stays open and shows a notification with the failure reason. Mneme listens only on this computer: a `bind` address in `mneme.toml` that is not loopback stops the start, and the notification names the line. A `token` setting has no effect. A status line then shows **Running / Stopped**, the server URL (e.g. `http://127.0.0.1:7700/mcp`), and a **Copy URL** button.

- **Port** — defaults to `7700`, or `7800` in a named [application profile](./getting-started.md#separate-application-profiles). To change it, toggle Mneme **off**, edit the port, then toggle it back **on** (the port field is locked while Mneme is running).
- When disabled (the default), the service is never launched and no indexing happens.

## Config & monitoring editor

Open it from the **Tools & Editors** panel → **Tools** (or from the **+** menu under its assigned category or **Other**). This is where you manage roots, indexing, and the embedding model.

When the page says Mneme is stopped, **Start Mneme** enables Mneme if it is off, or restarts the service if it is already enabled.

- **Roots** — add one or more folders ("roots") to index. Each root gets a small `.mneme` store folder holding its index. Remove a root to stop indexing it — your documents are never deleted.
- **Root state** — a root whose folder or index cannot be opened shows the reason. **Remove** always works, **Reindex** tries again. A missing
  folder or drive is picked up again when it returns; the other roots keep working.
- **Damaged index** — a search index that is damaged is renamed to `*.bad` and built again from your files.
- **Include / ignore** — per-root glob patterns control which files are indexed and searched. They do **not** hide files from browsing: the whole folder stays navigable; include/ignore only scope what search looks at.
- **Reindex** — rebuild or refresh a root's index. Long-running reindexing shows live progress, and an always-on watcher keeps the index in sync automatically as files change on disk. It runs as long as it needs; **Cancel** stops it. A filter change also takes effect during indexing.
- **Indexing problems** — a folder or file that cannot be read is skipped; the rest of the root is listed and searched, and the root's row names the problem. Mneme tries again later by itself.
- **Index inventory** — each root's indexed file counts and status at a glance.
- **Embedding model** — full-text search works with no model. On first run, download the embedding model from the model panel using **Load model**; Mneme fetches and verifies it in the local model cache. Semantic (**vector** / **hybrid**) search needs this model; until then, those searches fall back to full-text with a note. A downloaded model is used without a restart, and the panel shows it as **Ready**. When the download or the model fails, the panel shows the reason.

  When the model is not downloaded or cannot be loaded, the model panel header shows a yellow **"Model not loaded — semantic search unavailable"** warning, and the button reads **Load model** (highlighted) instead of **Update model**.

  > **First-run prompt:** If Mneme is enabled but no embedding model has been downloaded yet, Persephone automatically opens the Mneme config editor shortly after start so you can set up the model. This happens once per session — once the model is provisioned, it no longer auto-opens.

Toolbar buttons:

- **Restart Mneme** (shown when disconnected) — restart the background service.
- **Open in MCP Inspector** — open the running service in the [MCP Inspector](screens/mcp-inspector.md#mcp-inspector) to explore its tools and resources.
- **Open Mneme log** — open the service log file in a text editor for troubleshooting.

## Searching a knowledge base

In the **File Explorer**, any folder that is a Mneme root shows a **`.mneme`** entry — visible only while Mneme is enabled, mirroring the `.git` entry shown for git repositories. Click the `.mneme` row to open the **Mneme** editor directly; its separate **Open Mneme Root** button is no longer needed. Use the Editor switch in the page toolbar to choose **Folder View** when you need to browse the `.mneme` folder's own contents, then switch back to Mneme. Use the chevron (or `ArrowRight`/`ArrowLeft` on the keyboard) to expand or collapse the row. Ordinary folders still open in Folder View and do not show an editor switch.

**Search modes** (selector next to the search box):

- **Hybrid** (default) — combines full-text and semantic search: exact terms *and* meaning-based matches.
- **Text** — classic full-text search; always available, no model needed.
- **Vector** — purely semantic / meaning-based search; needs the embedding model.

Type a query and press **Enter** or click **Search**. Results are ranked best-first and rendered as Markdown — each hit shows the document title, a snippet, and its tags, and links straight to the document. If semantic search is not available (for example, no model is downloaded), a note explains that the search fell back to full-text.

**Filters** (below the search box):

- **Include tags** / **Exclude tags** — narrow results to, or away from, documents carrying specific tags.
- **Created from** / **to** — restrict results to a document creation-date range. Type a date, or choose it from the calendar that the button in the field (or `F4`) opens.

## Browsing & organizing documents

The **Mneme** sidebar panel shows the root as a navigable tree — like the File Explorer, but backed by the knowledge base:

- **Open** a document by clicking it. Markdown opens in Preview; images and other attachments open in the appropriate viewer.
- **Create, rename, delete** files and folders directly in the tree. Delete moves a file or folder to the Recycle Bin (Trash on Linux). If it
  can't go there, a second question comes before it is deleted permanently. Agents' `delete` is permanent and refuses a whole root.
- **Other encodings** — a document that is not UTF-8 is shown and saved in its own encoding. An agent's `edit` of it is refused.
- **Before Mneme connects** — an open Mneme document waits and loads once Mneme is connected.
- **Changes by agents** — saving a document that an agent or another program changed asks **Overwrite / Reload / Compare**; an open document that was removed is marked deleted, and **Save** then opens **Save As**, as for a deleted local file.
- **Drag-and-drop import** — drop files from Windows Explorer or GNOME Files onto a folder or root of the tree to add them to the knowledge base. Persephone asks before it replaces a document; of two dropped files with the same name only the first is imported, and a message names what was not imported.
- **Move & copy** — drag documents within a root to move them; drag between two different roots (even across separate windows) to copy them.
- **Drag to Link editor** — drag a document node from the Mneme tree onto a category in the Collections panel (or onto the main links area) of an open Link editor to create a `mneme://` link to that document.
- **Copy Path** — right-click a tree node and choose **Copy Path** to copy its full `mneme://{root}/{path}` URL to the clipboard.

## Opening documents & `mneme://` links

Documents and attachments are linked as `mneme://{root}/{path}`. In a link, a space, `%`, `#`, `?`, brackets, `<`, `>`, `"`, `\` and the backtick are percent-encoded (`C# notes.md` is `mneme://{root}/C%23%20notes.md`); the Mneme tools take `{root}/{path}` as written. Older links that hold the raw name still open. A relative `mneme://` link inside a document opens its target in Persephone — Markdown in Preview, images in the Image Viewer, and PDFs in the Text Editor unless the [PDF Viewer board](boards/published-boards.md#published-boards-catalog--discover-install-update) is installed. Right-clicking a node in the Mneme tree and choosing **Copy Path** copies this full URL to the clipboard so you can paste it anywhere.

## AI agent integration (MCP)

Mneme exposes a single **MCP** interface, so AI agents can read, search, and maintain your knowledge base with the same operations you use:

- **File-like tools** — `read`, `write`, `edit`, `delete`, `glob`, `grep`, `mkdir`, `rename`, `upload`, `stat` — addressing documents as `{root}/{path}`.
- **`search`** — text, vector, or hybrid.
- **Views & management** — `tree`, `timeline`, `tags`, `add_root`, `reindex`, `status`, `model_update`, and more.

The same running service serves Persephone *and* external agents at the same time. Point any MCP client (Claude Desktop, Claude Code, or the built-in [MCP Inspector](screens/mcp-inspector.md#mcp-inspector)) at the Mneme URL shown in Settings (e.g. `http://127.0.0.1:7700/mcp`) — the Settings page also shows a ready-to-paste server entry for agent configuration. Agents read the full tool reference in the `mneme://guide` resource.
