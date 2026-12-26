---
title: "app.pages"
audience: user
summary: "Manage open pages and tabs in the current window."
---

# app.pages

Manage open pages (tabs) in the current window.

```javascript
// Get active page
const current = app.pages.activePage;

// Open a file or folder
await app.pages.openFile("C:/data.json");

// Add an empty page
app.pages.addEmptyPage();
```

## Queries

| Member | Type | Description |
|--------|------|-------------|
| `all` | `IPage[]` | All open pages (tabs) in the current window. |
| `activePage` | `IPage \| undefined` | Active work page. Showing a right-pinned page in a popover does not change it. |
| `popoverPage` | `IPage \| undefined` | Right-pinned page currently shown in a popover, or `undefined`. |
| `groupedPage` | `IPage \| undefined` | Grouped partner of the active page. |
| `findPage(pageId)` | `IPage \| undefined` | Find a page by ID. |
| `getGroupedPage(withPageId)` | `IPage \| undefined` | Get grouped partner of a specific page. |
| `isLastPage(pageId?)` | `boolean` | True if the page is the last tab. |
| `isGrouped(pageId)` | `boolean` | True if the page is grouped (side-by-side). |

## Lifecycle

### openFile(filePath) → `Promise<IPage | undefined>`

Open a file or folder in a new or existing tab. A folder opens an editorless page whose Explorer
panel is rooted at that folder. Persephone has no separate workspace feature, workspace files,
workspace settings, or multi-root workspaces: this page is the workspace for that project folder.
Returns the page, or `undefined` if the path could not be opened.

```javascript
const p = await app.pages.openFile("C:/projects/data.json");
console.log(p?.title);

const workspacePage = await app.pages.openFile("C:/projects/my-app");
console.log(workspacePage?.workspaceFolder); // "C:/projects/my-app"

// Open a folder through Explorer's folder-editor routing
const folderPage = await app.pages.openFolder("C:/projects/my-app/src");
console.log(folderPage?.editor?.id); // e.g. "git-tree" or a claimed board editor; a plain folder opens as an Explorer page
```

### openFolder(folderPath) → `Promise<IPage | undefined>`

Open a directory. A plain folder opens as an Explorer page rooted at that folder. If Git Tree,
Mneme, or a trusted board claims the folder, it opens in that editor instead. The returned page is
the resolved page, including its editor when it has one. Passing a non-directory throws an error
that points to `openFile` for opening files.

```javascript
const folderPage = await app.pages.openFolder("C:/projects/my-app/.git");
console.log(folderPage?.editor.id, folderPage?.id);
```

### openFileWithDialog() → `Promise<IPage | undefined>`

Show the **Open** dialog (a path, URL or cURL command, or the native file dialog) and open the choice. Returns the page,
or `undefined` when you cancel or the choice opened no page here (the OS browser, for example).

```javascript
const page = await app.pages.openFileWithDialog();
```

### navigatePageTo(pageId, newFilePath, options?) → `Promise<boolean>`

Navigate an existing page to a different file. Resolves `false` when the page does not exist, you cancel, the page is closed, or a newer navigation of the page replaced this one.

Options:
- `revealLine?: number` — scroll to this line
- `highlightText?: string` — highlight occurrences of this text
- `forceTextEditor?: boolean` — force Monaco text editor

```javascript
await app.pages.navigatePageTo(page.id, "C:/other-file.json", {
    revealLine: 42,
    highlightText: "searchTerm"
});
```

### closePage(pageId) → `Promise<boolean>`

Close a page by ID. Returns `true` if closed, or `false` if the close was cancelled (e.g. the user
declined to save unsaved changes). An ID that is not currently open throws an error listing the
open page IDs; it does not return `false`.

```javascript
const closed = await app.pages.closePage(page.id);
if (!closed) {
    console.log("Close was cancelled");
}
```

### addEmptyPage() → `IPage`

Add an empty text page. Returns the new page.

### addEditorPage(editor, language, title, content?) → `IPage`

Add a page with a specific editor, language, and title. Optionally provide initial content.
The language must be one of the IDs in [`app.editors.languages`](./editors.md#languages); a
language that is known but unsupported by the requested editor may still use the editor's normal
fallback behavior.

```javascript
// Add an empty grid page
app.pages.addEditorPage("grid-json", "json", "My Data");

// Add a page with pre-filled content
app.pages.addEditorPage("monaco", "markdown", "Notes", "# Hello\n");
```

### addDrawPage(dataUrl, title?) → `Promise<IPage>`

Create a new Excalidraw board page with an embedded image. The image is converted to an Excalidraw
scene with the image element pre-inserted. This method is unchanged even though the old
`draw-view` editor id and drawing-editor facade were removed.

- `dataUrl` — image as a data URL (e.g., `"data:image/png;base64,..."`)
- `title` — optional suggested page title; `.excalidraw` is appended when it is missing. The
  default final title is `"untitled.excalidraw"`, so a supplied title of `"foo"` opens as
  `"foo.excalidraw"`.

```javascript
// Capture something as a data URL, then open in Excalidraw
const drawPage = await app.pages.addDrawPage(dataUrl, "annotated-screenshot.excalidraw");
```

### openLinks(links, title?) → `IPage`

Create a standalone link collection page from an array of links or URL/path strings. The Categories panel appears in the sidebar; clicking a link navigates the page's main area to that file or URL.

- `links` — array of `ILink` objects or plain URL/path strings
- `title` — optional page title; `.link.json` is appended automatically if not already present (default: `"untitled.link.json"`)

When a plain string is passed, the filename part of the path is used as the display title. Full `ILink` objects let you specify categories, tags, and other metadata.

**`ILink` fields:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `title` | `string` | Yes | Display name for the link. |
| `href` | `string` | Yes | URL or file path. |
| `category` | `string` | Yes | Folder path (use `""` for root, `"Folder/Subfolder"` for nesting). |
| `tags` | `string[]` | Yes | Metadata tags (can be empty `[]`). |
| `isDirectory` | `boolean` | Yes | `true` if the item is a folder/container, `false` for leaf links. |
| `id` | `string` | No | Unique ID (auto-generated if omitted). |
| `imgSrc` | `string` | No | Preview image URL or path (shown in tile view). |
| `target` | `string` | No | Preferred editor or capability for opening this link (e.g., `"image-view"`, `"monaco"`, or `"image.edit"`). When set, the link uses that target instead of auto-detection. |

```javascript
// From file paths — titles are derived from filenames
app.pages.openLinks(["C:/data/report.csv", "C:/data/summary.txt"], "Reports");

// From ILink objects with categories and tags
app.pages.openLinks([
    { title: "API Docs", href: "https://docs.example.com", category: "Reference", tags: ["api"], isDirectory: false },
    { title: "Tutorial", href: "https://tutorial.example.com", category: "Learning", tags: ["tutorial"], isDirectory: false },
], "Bookmarks");

// Mixed — strings and ILink objects together
app.pages.openLinks([
    "C:/notes/todo.md",
    { title: "Project Repo", href: "https://github.com/org/repo", category: "Code", tags: [], isDirectory: false },
], "My Links");
```

### openDiff(params) → `Promise<IPage | undefined>`

Open a diff view for two files side by side. Returns the left page, or `undefined` when one of the files could not be
opened.

```javascript
await app.pages.openDiff({
    firstPath: "C:/file-v1.txt",
    secondPath: "C:/file-v2.txt"
});
```

### showAboutPage() → `Promise<IPage | undefined>`

Open the About page and return it.

### showSettingsPage() → `Promise<IPage | undefined>`

Open the Settings page and return it.

### showMcpInspectorPage(options?) → `Promise<IPage | undefined>`

Open an MCP Inspector page for connecting to and testing MCP servers, and return it.

Options:
- `url?: string` — pre-fill the server URL
- `name?: string` — pre-fill the connection name
- `autoConnect?: boolean` — connect at once; needs `url`

```javascript
await app.pages.showMcpInspectorPage({ url: "http://127.0.0.1:7865/mcp" });
```

### showMnemeConfigPage() → `Promise<IPage | undefined>`

Open the Mneme configuration and monitoring page and return it.

```javascript
await app.pages.showMnemeConfigPage();
```

### showToolsHubPage(options?) → `Promise<IPage | undefined>`

Open the **Tools & Editors** hub, optionally selecting its `editors`, `search`, `tools`, or
`site-extensions` tab, and return it.

```javascript
await app.pages.showToolsHubPage({ tab: "tools" });
```

### showBrowserPage(options?) → `Promise<IPage | undefined>`

Open a new browser page and return it. The page is returned before the URL has loaded, so wait for the content before
you act. Returns `undefined` when no page could be opened.

Options:
- `profileName?: string` — browser profile to use
- `incognito?: boolean` — open in incognito mode
- `tor?: boolean` — open using the Tor network (requires Tor to be configured in Settings). The page's proxy is applied before the page opens, so nothing can load outside Tor; if that fails, a notification is shown and **no page is opened**. A `url` passed alongside `tor` will not load until Tor finishes connecting — reload the page once the status dot turns green.
- `url?: string` — initial URL

```javascript
const page = await app.pages.showBrowserPage({ url: "https://github.com" });
await page?.editor.waitFor({ text: "Sign in" });
```

### openUrlInBrowserTab(url, options?) → `Promise<string | undefined>`

Open a plain web page or search query in a browser tab, reusing an existing browser page when possible.
Resolves to the Persephone page ID before the document necessarily finishes loading; it returns
`undefined` if no page could be opened (for example, when Tor cannot be configured). Wait for the
page to load before querying or interacting with it.

Options:
- `incognito?: boolean`
- `profileName?: string`
- `external?: boolean` — open in OS default browser instead

```javascript
const pageId = await app.pages.openUrlInBrowserTab("https://docs.github.com");
if (pageId) {
    const page = app.pages.findPage(pageId);
    await page?.editor.waitForNavigation();
    console.log(page?.title);
}
```

Use `openUrlInBrowserTab` for a web page or search query. For a URL naming a file or other content
source, use [`openUrl`](pages.md#openurlurl-options--promiseipage--undefined) so the normal content pipeline can choose the editor.

### openUrl(url, options?) → `Promise<IPage | undefined>`

Open a supported URL or file path through Persephone's content-delivery pipeline. The pipeline may
choose an editor or fall back to a browser; pass `editor` to request a specific editor. It returns
the page, or `undefined` when the link opened no page here (the OS browser, a board's link handler, a
cancelled question): then inspect `app.pages.all`. It also accepts
registered in-app links such as `tree-category://`, `git-tree://`, `mneme-folder://`, and
`folder-editor://`; the Explorer creates the last form for a trusted board claiming a folder.

```javascript
await app.pages.openUrl("file:///C:/notes/readme.md");
await app.pages.openUrl("https://example.com/data.json", { editor: "monaco" });
```

## Navigation

| Method | Description |
|--------|-------------|
| `showPage(pageId)` | Activate a work page. For a right-pinned page, open its popover without changing `activePage`. |
| `openPopover(pageId)` | Show a right-pinned page in its popover without changing `activePage`. |
| `closePopover()` | Close the popover without changing `activePage`. |
| `showNext()` | Activate the next tab (wraps around). |
| `showPrevious()` | Activate the previous tab (wraps around). |

## Layout

| Method | Description |
|--------|-------------|
| `moveTab(fromId, toId)` | Move a tab to a new position. |
| `pinTab(pageId, side?)` | Pin a tab on the left (default) or right. Right-pinned pages open as popovers and cannot be grouped. |
| `unpinTab(pageId)` | Unpin a tab. |
| `group(leftPageId, rightPageId)` | Group two pages side by side. |
| `ungroup(pageId)` | Remove a page from its group. |

```javascript
// Show a right-pinned page without changing the active work page
app.pages.pinTab(page.id, "right");
app.pages.openPopover(page.id);
console.log(app.pages.activePage?.title, app.pages.popoverPage?.title);
app.pages.closePopover();

// Group current page with its output
const outputPage = app.pages.addEmptyPage();
app.pages.group(page.id, outputPage.id);
```
