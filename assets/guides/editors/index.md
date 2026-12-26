---
title: "Editors"
audience: both
summary: "An overview of Persephone's editors and the file types and features they support."
---

# Editors

Every file page uses one editor, and some files offer toolbar switches. Use this catalogue to find
the screen, its script-facing `editorId`, and the detailed guide.

The [screen catalogue](../screens/index.md) owns the `tools-hub-view` mapping because the Tools &
Editors hub is an application screen; this page remains the editor catalogue.

The catalogue families are **Text and code**, **Structured data**, **Viewers and previews**, and
**Web and custom apps**. The bundled Excalidraw board has its own guide at
[Excalidraw Board](./draw.md).

| Editor | editorId | What it opens | Guide |
|---|---|---|---|
| Text Editor | `monaco` | Text, code, scripts, and unknown files | [Text Editor](./monaco.md) |
| Grid Editor | `grid-json`, `grid-csv`, `grid-jsonl` | JSON, CSV, and JSONL tables | [Grid Editor](./grid.md) |
| Link Editor | `link-view` | `.link.json` link collections | [Links](./links.md) |
| REST Client board | `board-editor:<root>` | `.rest.json` HTTP collections | [REST Client](./rest-client.md) |
| Terminal board | `board-editor:<root>` | Local shell sessions and terminal tabs | [Terminal](./terminal.md) |
| Environment Variables | `env-vars-view` | Board environment profiles | [Environment Variables](./env-vars.md) |
| Log View | `log-view` | `.log.jsonl` structured log output | [Log View](./log-view.md) |
| Markdown Preview | `md-view` | Markdown documents | [Markdown Preview](./markdown.md) |
| HTML Preview | `html-view` | HTML documents | [HTML Preview](./html.md) |
| SVG Preview | `svg-view` | SVG documents | [SVG Preview](./svg.md) |
| Mermaid Viewer | `mermaid-view` | `.mmd` and `.mermaid` diagrams | [Mermaid](./mermaid.md) |
| Image Viewer | `image-view` | Raster image files | [Image Viewer](./image.md) |
| Video Player | `video-view` | Video, audio, and streams | [Video Player](./video.md) |
| Archive Editor | `archive-view` | Compressed archives and entries | [Archive Editor](./archive.md) |
| Folder View | `category-view` | Folders and archive directories | [Folder View](./folder.md) |
| Browser | `browser-view` | Web pages and web resources | [Browser](browser/index.md) |
| Board | `board-view` | Trusted or bundled custom HTML applications | [Board](./board.md) |
| Git Tree | `git-tree` | Repository history and Git status | [Git Tree](./git-tree.md) |
| Git Diff | `file-diff` | Revisions of a Git-tracked file | [Git Diff](./file-diff.md) |

## How a user gets to an editor

Open a file and its extension normally selects the editor. You can also use the arrow beside **+**
to choose an editor from its category list or **All…** for the **Tools & Editors** hub, or open that hub from
the Menu Bar. Files with more than one applicable editor expose switch buttons in the page toolbar.
On a new or extensionless page, choose a language from the tab's language menu to make its matching
editor switch available. Markdown, JSON, CSV, JSONL, HTML, and Mermaid use their selected language;
an untitled or extensionless XML page can use **SVG Preview**. A named `.xml` file remains in
**Text Editor**.
The [screen catalogue](../screens/index.md) documents the surrounding Explorer, tabs, sidebar, and
[Menu Bar](../screens/menu-bar.md) chrome. Window-owned [Screen Snip](../screens/header.md) is
documented with the header; the [Excalidraw Board guide](./draw.md) covers drawing and snip handoff.

The catalog Notebook board opens `.note.json` files and provides its own guides. Install it from the catalog, then open an existing file or create an empty one. To create from a new text page, rename its tab to `untitled.note.json`, select Notebook in the editor switch, and save. There is no dedicated New Notebook entry.

## Switching editors

The default and switchable combinations include JSON with Grid, Markdown with Preview, `.link.json` with Links, `.rest.json` with REST Client,
`.excalidraw` with the bundled Excalidraw board, `.svg` and `.html` with Preview, and
`.mmd`/`.mermaid` with Mermaid.
CSV, JSONL, and NDJSON can use Grid; Git Diff is offered for text files in a repository when Git
integration is enabled. Git integration is on by default, and Persephone includes Git. Working-copy
operations use a suitable system Git when available, then fall back to the bundled Git; choose the
executable in Settings → Git Integration. Archives, images, and audio/video normally have one specialized editor.

Content detection can add a switch without a special filename: Links requires `"type": "link-editor"` and `"links"`.
The REST Client board recognizes `.rest.json` files and JSON content with `"type": "rest-client"` and `"requests"`. Log View is narrower: it accepts `.log.jsonl`, or JSONL
content carrying a `"type": "log.*"` marker, not arbitrary JSONL.

App and tool pages are not editor pages in this catalogue. Open their dedicated routes from the
[screens catalogue](../screens/index.md): [Settings](../screens/settings.md), [MCP Inspector](../screens/mcp-inspector.md),
the Tools & Editors menu, and the Mneme screens with details in [Mneme Knowledge Base](../mneme.md).
The Git Integration Setting is part of [Settings](../screens/settings.md); MCP Inspector can also be
opened with `app.pages.showMcpInspectorPage({ url })`. Most of these ids are deliberately outside
this editor catalogue; `board-info` is the content-host exception to the usual app-page
`pages.addEditorPage` restriction and remains screen-owned.

## Things that are no longer built in

There is no built-in Todo editor. A `.todo.json` file opens as ordinary JSON in Text, with a Grid
switch when its data is an array of objects. Install the [Todo board](../boards/published-boards.md#published-boards-catalog--discover-install-update)
for the full task-list experience.

There is no built-in PDF viewer. A local PDF opens in Text and shows a binary warning; a PDF at an
HTTP URL uses Chromium in [Browser](browser/layout.md). Install the published [PDF Viewer board](../boards/published-boards.md#published-boards-catalog--discover-install-update)
for search, thumbnails, outline, and zoom. Boards are installed from **Tools & Editors** ->
**Search → Boards**, then trust when prompted.

## Errors & verification

If a file's special editor cannot load it, the file opens in the Text editor with a message.

If `pages.addEditorPage` reports an unknown editor, use a supported built-in id and the matching
language/suffix guidance in [the scripting page guide](../scripting/api/page.md). Bundled board
pages, including REST Client, are opened through their file or board entry rather than
`pages.addEditorPage`. A standalone editor such as Browser, Image Viewer, Archive, or Video Player
is opened through its specialized route rather than an arbitrary add-page call. Parse errors usually
mean the content does not match the editor's format; the detailed page and the linked format guide
are the next check. If a switch is missing, verify the filename suffix and the content marker listed
above. Mneme is off by default; enable it in Settings when its pages are absent. Git integration is
on by default; if Git features are missing, check that Git Integration is enabled and review the
selected executable and status in Settings.

The editor pages own the `editorId` mappings. The detailed agent and format references link back to
their user-facing editor pages without claiming those IDs, so F1 and the guide browser have one
unambiguous destination for each editor.

## Where to go next

- [Screen catalogue](../screens/index.md) for application chrome and app-owned pages.
- [Scripting](../scripting/index.md) and the [page API](../scripting/api/page.md) for facades and page creation.
- [Boards](../boards/index.md) for published boards and custom editors.
- [Browser](browser/layout.md) for browser, board, and app-window automation.
