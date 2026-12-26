---
title: "Pages & Windows"
audience: agent
summary: "Find or open files, create pages, and work with page properties, editor types, and multi-window object-model paths."
---

# Pages & Windows

For a TV, call `window.moveToDisplay('largest')` first, then
`pages[id].editor.fullscreen()`. A video already in fullscreen is restored after the window moves
when `fullscreen` is omitted. Use `windows[i].window` and `windows[i].pages[id]` to address another live
window through MCP. `getDisplays()` returns live zero-based display indexes, DIP bounds and work
areas; indexes may change. Largest/smallest use bounds area, and `other` is relative to that window.
Host fullscreen is distinct from browser element fullscreen. See [Browser automation](browser.md)
for guest selection, privacy and iframe restrictions.
Persephone uses tabbed pages (like browser tabs). Each page has an editor and, where the editor
supports one, a **`language`** — which throughout Persephone means the **Monaco
syntax-highlighting mode** (`javascript`, `json`, `python`, …), never a UI locale or a spoken
language. Editors that are not text editors (grids, browser, boards, app pages) have
none, and `call` at `pages` reports theirs as empty or absent.

Language arguments are validated against the IDs in `editors.languages`. An unknown ID is an
error; a known language that a requested editor does not support may still use that editor's
normal Monaco fallback.

## Reading Page Content

`pages[i].content` and the page's editor facade adapt to the page type:

- **Text-based pages** (monaco, markdown, grid, mermaid, svg, …) return `{ id, title, content }` — the source text.
- **Image pages** (`image-view`, e.g. screen snips or opened image files) expose their pixels through
  `page.editor.read()`, not `pages[i].content`. It returns the displayed image with committed
  annotations in a bounded PNG result that MCP `call`
  emits as metadata text plus a native image block, and works for background (non-active) pages too.
  The default maximum longer side is 2048 pixels; pass `maxDimension` for another positive-integer
  bound. Use `page.editor.savePngToFile(path)` when the marked image belongs on disk; use
  `page.editor.saveOriginal()` to preserve original source bytes without marks.
- **Other non-text pages** (browser, board, video, PDF, …) expose their live behavior through
  `pages[i].editor`, `window.screen`, or the relevant `script.execute` facade.

`.excalidraw` pages are provided by the bundled Excalidraw board. Their `pages[i].editor` is the
board facade, not the removed `draw-view` drawing facade. `app.pages.addDrawPage(dataUrl, title?)`
continues to create a new drawing page.

## Automating Persephone's Own UI

`window.screen` drives Persephone's own window — not just web pages and boards. Use it to see and
interact with the app UI itself: the tab strip, sidebar panels, toolbars, dialogs, and the active
editor. This lets you help the user with Persephone's interface directly (find a setting, click
through a flow, reproduce a UI issue).

```
window.screen.snapshot()                                    // accessibility tree of the app window
window.screen.click({ ref: "e42" })                         // click a tab, button, tree item…
window.screen.type({ ref: "e88" }, "…")                    // type into a dialog / search field
window.screen.pressKey("Escape")                            // e.g. dismiss a menu
window.screen.screenshot()                                  // pixels of the app window
```

`window.screen.pressKey` also invokes app-window shortcuts, including zoom and voice typing. Other keys go
where the focus is, also into a board frame.

- **What you see:** the snapshot contains the app chrome plus the **active** page; a right-pinned page may appear in a popover over it. Other inactive pages are hidden, regardless of how many tabs are open. To reach another page, target it through `pages[pageId]` or click its tab.
- **What's not supported:** browser navigation and browser inner-tab management — the app window is
  not a browser. To open or switch Persephone pages, use `pages.openUrl`, `pages.showPage`, or
  the page methods.
- **Editing content:** prefer assigning `value` to `pages[i].content` or using `script.execute` over typing into the editor —
  synthetic typing into Monaco is unreliable. `window.screen.type` is for simple inputs (dialogs,
  search boxes, settings fields).
- Combine with `windows[i].window.screen` to target a specific window's UI.

### Record an app demo

`window.screen.recording.start({ region })` starts immediately. Choose `"window"`, `"page"`, or
`"editor"`; the app header shows shared pause and stop controls while the capture runs. The default
agent stop leaves the player closed and returns `{ path, durationMs, mimeType, width, height, stoppedBy }`.
Copy `path` to a durable location if the result should be kept; unsaved recordings are cleaned after
seven days. Pass `openPlayer: true` to open the built-in video player.

When writing fails, the recording stops itself and keeps the file: `stoppedBy` is `"error"` (or the
stop that found the problem) and the result has `warning`. `stop()` then returns that result, and
rejects only when nothing was kept. The player does not open for a result with a warning.

```javascript
await window.screen.recording.start({ region: "editor" });
const result = await window.screen.recording.stop();
await app.fs.copyFile(result.path, "C:/Videos/persephone-demo.mp4");
```

## Multi-Window Support

Persephone supports multiple windows. Each window has a stable `windowIndex` (starting from 0) and its own set of pages.

### Discovering Windows

Use `call` at `windows` to see all windows and their status:

```json
[
  { "windowIndex": 0, "status": "open", "pageCount": 3, "activePageId": "abc", "pages": [...] },
  { "windowIndex": 1, "status": "closed", "pageCount": 2, "activePageId": "def", "pages": [...] }
]
```

- **open** — window is visible and running
- **closed** — window was closed but its pages are persisted (e.g. had unsaved changes)

### Targeting a Window

All tools accept an optional `windowIndex` parameter:

```
call({ path: "windows[1].pages[0].content" })
call({ path: "windows[0].pages" })
call({ path: "windows[1].pages.addEditorPage", args: [{ title: "Notes" }] })
```

If `windowIndex` is omitted, the first open window is used (backward compatible).

### Reopening Closed Windows

Closed windows cannot be targeted directly by other calls. Use the window's `open` member to reopen them first:

```
call({ path: "windows[1].open" })  // Reopens window 1 with its persisted pages
```

After reopening, you can target the window with any tool using `windowIndex`.

## Browser Profiles

Persephone's built-in browser groups pages by **profile** — each profile is an isolated cookie/login session (separate cookies, storage, and cache). Only the profile that holds a site's authenticated session can act on that site; using the wrong-profile page silently fails (not logged in).

### Profile fields on browser pages

`pages`, `windows`, and the browser page descriptors expose profile identity for `browser-view` pages:

| Field | Description |
|-------|-------------|
| `profileName` | Profile name. `""` = the built-in default profile. |
| `isIncognito` | `true` for incognito sessions (no cookies/history). |
| `isTor` | `true` for Tor browsing sessions. |
| `url` | The **active tab's** URL. A browser page hosts multiple internal tabs — use `pages[i].editor.tabs` to enumerate them all. Omitted for a page private to the user. `windows` does not include `url`. |

A `pages` method that opens a page (`show…Page` too) returns its page summary; `openUrlInBrowserTab` returns the id.
The list shows `address=` (host and path) of a browser page that you may read.

### Discovering configured profiles

`settings.browserProfiles` returns the configured profile names and `settings.defaultBrowserProfile`
returns the default:

```json
{ "version": "4.0.3", "pageCount": 2, "activePageId": "abc",
  "browserProfiles": ["work", "personal"], "defaultBrowserProfile": "work" }
```

### Targeting a profile

Browser pages expose profile identity in `pages`; target the exact page with its returned id:

- **`profileName`** — is an opening option for `pages.openUrlInBrowserTab` (`""` = default profile).
  Must be `""` or a name from `settings.browserProfiles`; another name opens nothing.
- **`pageId`** — targets an exact browser page from `pages`; use it to disambiguate when
  several pages share a profile.

```
await pages.openUrlInBrowserTab("https://outlook.com", { profileName: "work" })
await pages["abc"].editor.click({ ref: "e12" })
```

Targeting through `pages[pageId].editor` addresses the resolved page. Showing a right-pinned page
opens its popover while leaving the active page identity alone; keep the returned page id instead of
relying on mutable active-page state.

The exact resolution algorithm (including how board pages participate and why an untargeted call can land on a board) is in `persephone://guides/browser` → "Page targeting resolution". Rule of thumb: **always pass `pageId` when you care which page you hit** — the active page can change between your calls (the user, or another agent on the same Persephone, can switch tabs).

### Opening a URL in a profile

`pages.openUrlInBrowserTab` reuse is profile-matched: with `profileName` it adds the tab to (and
focuses) an existing page of that profile, or creates a new page with that profile — it never
attaches to a different-profile page. It first reuses the active matching Browser page; otherwise
it selects another matching page or creates one.

```
pages.openUrlInBrowserTab("https://outlook.com", { profileName: "work" })
→ abc-123
```

`pages.openUrlInBrowserTab` returns its `pageId` — capture it and use
`pages[pageId].editor` instead of relying on mutable active-page state. The id can arrive before
the document is ready, so wait before the first action.

### Privacy

The user's Incognito and Tor pages are **never automatable**: never matched by `profileName`, a direct `pageId` gets a privacy refusal, `url` is never exposed. Those that you opened are yours to read and drive.
That refusal happens before Persephone probes a page for a page-authored `.app` model; see the
[Browser guide](./browser.md) for the optional model and its `page:` origin label.
Scripts run through `script.execute`, `runScript()` or a board's `persephone.call` are bound by the same refusal; the user's own F5 scripts are not.

Pages opened out of a private page (source, DOM, resources, images, links, claimed downloads) are
**session only** and never saved to disk. You are refused the ones that come from the user's private
pages (listed as `Private page`); you can read the ones that come from your own.

### Dialogs, menus and notifications of the user's private page

You learn that they exist, not what they say: no dialog title, message, buttons or fields, no menu
items, no toast text. `dialogs[i].cancel()`, `menus[0].close()` and `ui.alerts.close(key)` dismiss
them; only the user can answer a dialog, so tell them and wait with `events.wait()`. A dismissal can
throw away what they are typing, so ask first. `window.screen` is refused while one is on screen.

## The `page` Object

The active work page (tab). Available as a global in scripts. A right-pinned page can appear in a
popover over it without becoming active; inspect `app.pages.popoverPage` to find that page.

| Property | Type | Description |
|----------|------|-------------|
| `id` | `string` | Unique page identifier (read-only) |
| `title` | `string` | Display title (read-only) |
| `content` | `string` | Text content (**read/write**) |
| `language` | `string` | Language ID, e.g. `"json"`, `"typescript"` (**read/write**) |
| `editor` | `string` | Editor type, e.g. `"monaco"`, `"grid-json"` (**read/write**) |
| `filePath` | `string?` | File path if backed by a file (read-only) |
| `modified` | `boolean` | Has unsaved changes (read-only) |
| `loadError` | `string?` | Why the content could not be loaded (read-only). While set, `content`, `editor` and `save()` throw |
| `pinned` | `boolean` | Whether the tab is pinned on the left; right-pinned pages are false |
| `pinSide` | `"left"` \| `"right"` \| `undefined` | This page's tab pin side (read-only) |
| `data` | `object` | In-memory storage, persists across script runs |
| `grouped` | `IPage` | Grouped (side-by-side) partner page — auto-creates if none exists |
| `save()` | `Promise<boolean>` | Save this page's content host; an untitled page opens Save As and returns dialog attention while waiting for the user's choice. Throws without writing on a conflict (below) |

`save()` writes nothing and throws when the file changed on disk after the page loaded or last saved it and
holds other text than the page. For a plain file there are two ways out, then call `save()` again: keep the
page's text with `await app.fs.write(path, page.content)` (pass the file's encoding when it is not UTF-8), or
take the file's text with `page.content = await app.fs.read(path)`. For an encrypted or non-file document, ask
the user to press Ctrl+S in Persephone and choose. It also throws when the file's encoding cannot hold some
characters of the page: remove them, or ask the user to choose **Save as UTF-8**. It also throws when the file
holds bytes that could not be read as text and saving would replace them: ask the user to press Ctrl+S. In a
script the error's `code` is `source-changed`, `source-unreadable` (the file could not be read to check it),
`encoding-lossy` or `decoding-inexact`.

### Right-pinned page popover

`app.pages.activePage` remains the page the user works on while a right-pinned page is shown over it.
`app.pages.popoverPage` returns that page wrapper, or `undefined`; `openPopover(id)` and
`closePopover()` open and close the popover without changing active identity. The collection still
includes every page, so use `app.pages[pageId]` (or `app.pages.findPage(pageId)`) to address a page.

```javascript
app.pages.pinTab(pageId, "right");
app.pages.openPopover(pageId);
const popover = app.pages.popoverPage;
app.pages.closePopover();
```

### Workspaces

Persephone has no separate workspace feature, workspace files, workspace settings, or multi-root
workspaces. A workspace is a page whose Explorer panel is rooted at a project folder; that page is
Persephone's equivalent of a VS Code workspace. Open such a workspace page with
`pages.openFile(folderPath)`. Use `pages.openFolder(folderPath)` to open a folder through the same
Folder View, Git Tree, Mneme, or trusted board routing as an Explorer row; it returns the resolved
page summary, and rejects a non-directory with guidance to use `pages.openFile` for files. Several
such workspace pages may be open at once, one per page. Read
`pages[i].workspaceFolder` to find each page's workspace root; it is absent when the page has no
folder Explorer or is browsing an archive.

### Editor Types

**Creatable with `pages.addEditorPage`** (content-hosting editors — see the table below for the
required `language` and title suffix):

`"monaco"` · `"grid-json"` · `"grid-csv"` · `"grid-jsonl"` · `"md-view"` · `"link-view"` · `"svg-view"` · `"html-view"` · `"mermaid-view"` · `"log-view"`

**Standalone editors** — `pages.addEditorPage` rejects these with a hint; open them the way listed:

| Editor | What it is | How to open |
|--------|------------|-------------|
| `browser-view` | Built-in web browser | `pages.openUrlInBrowserTab(url, options)` |
| `board-view` | A Board (your mini web-app) | `boards.openBoard(root)` |
| REST Client board | HTTP request collections | Open a `.rest.json` file or the bundled REST Client board from the **+** menu |
| `image-view` / `archive-view` / `video-view` | File viewers | `script.execute`: `await app.pages.openFile(path)` |
| `mcp-view` | MCP Inspector | `pages.showMcpInspectorPage()` (returns the page) |
| `about-view` / `settings-view` | App pages | `pages.showAboutPage()` / `pages.showSettingsPage()` (return the page) |
| `category-view`, `tools-hub-view`, `toolset-view`, `board-info`, `file-diff`, `env-vars-view`, and other ids you may see in `pages` | Internal app views | Opened by the app itself — read them, don't create them |

### Creating Pages with Specialized Editors

For the live creation language and title-suffix constraints, inspect `pages.$help`; the table below
is the complete editor reference. `pages.addEditorPage(editor, language, title, content?)` accepts
optional initial content as its fourth positional argument.

| Editor | Required `language` | Title suffix | Example |
|--------|-------------------|------------------------|---------|
| `monaco` (default) | any (`plaintext`, `javascript`, `json`, etc.) | — | `"script.js"` |
| `md-view` | **`markdown`** | — | `"README.md"` |
| `grid-json` | **`json`** | `.grid.json` (optional) | `"Data.grid.json"` or `"Data"` |
| `grid-csv` | **`csv`** | — | `"Data"` |
| `link-view` | **`json`** | `.link.json` (**required**) | `"Bookmarks.link.json"` |
| `svg-view` | **`xml`** | `.svg` (**required**) | `"Logo.svg"` |
| `html-view` | **`html`** | — | `"Page.html"` |
| `mermaid-view` | **`mermaid`** | — | `"Diagram"` |
| `grid-jsonl` | **`jsonl`** | — | `"Logs"` |
| `log-view` | **`jsonl`** | `.log.jsonl` (optional) | `"Output.log.jsonl"` |

A grid editor that shows an error (unreadable text or a locked file) refuses writes: its row, cell and
column changes throw and `content` is left as it is.

**Initial content:** Structured editors expect valid JSON content on creation. **Read the dedicated resource guide BEFORE creating pages with these editors** — incorrect JSON will crash the editor:
- **Links:** Read `persephone://guides/links` for LinkItem format. Empty: `{"links":[],"state":{}}`
### REST Client board

REST Client is a bundled board, not an editor accepted by `pages.addEditorPage`. Open a `.rest.json`
file or choose REST Client from the **+** menu. For collection format, request editing, and live
agent operations, read the [REST Client board guide](../installed-boards/rest-client/index.md).
Scripts should select its page by the `board-editor:` editor id prefix, then use
`pages[i].editor.app` for the board model.

## Grouped Pages (Script Output)

When a script runs, the **return value** is written to a grouped (side-by-side) output page. You can configure the output page:

```javascript
// Return value becomes the output content
const data = JSON.parse(page.content);
page.grouped.language = "json";
page.grouped.editorSwitches.switchTo("grid-json");
return data.filter(item => item.active);
```

Access `page.grouped` to auto-create a grouped page. Set `page.grouped.language` and call `page.grouped.editorSwitches.switchTo(id)` before returning.

## Errors & verification

What failures actually look like, and how to check your work (verified against the app):

- **`pages.addEditorPage` does NOT validate content.** Creating a structured-editor page (links) with broken content returns a normal `{ id, title }` success — the
  failure happens at render time, in the editor:
  - **Unparseable JSON** → the editor shows a parse error in place of content (e.g.
    `Unexpected token 'h', "this is not"… is not valid JSON`).
  - **Valid JSON with a missing required field** → the editor **crashes** into an error
    boundary: the page shows `Editor crashed` with the exception (e.g.
    `TypeError: note.tags is not iterable`) and a stack trace.
 - For the live raw-content versus rendered-editor boundary, inspect `pages[i].$help`; the
   longer failure examples above remain the reference for diagnosing the editor.
- **Wrong `editor` id** → `pages.addEditorPage` errors with `Unknown editor '…'. Valid editors: …`.
  A standalone editor id (e.g. `browser-view`) errors with a hint telling you the right call path.
- **`Page not found: <id>`** — the page was closed since you got the id; call at `pages`.
- **Every call result is authoritative** — if `pages.addEditorPage` returned an error, no page was
  created; there is nothing to clean up.
