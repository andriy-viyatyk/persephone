---
title: "Markdown Preview"
audience: both
summary: "GitHub-flavored Markdown preview with search, page-wide navigation, code blocks, Mermaid, and local assets."
editorId: "md-view"
---

# Markdown Preview

Markdown files open in a rendered Preview, with Text Editor available for source editing. The
renderer supports GitHub-flavored Markdown, task lists, syntax-highlighted fenced code, and inline
Mermaid diagrams. HTML `<details><summary>` blocks render as collapsible sections; add `open` to
`<details>` to show a section expanded initially.

## How to Open

Open `.md`, `.markdown`, `.mkd`, `.mdown`, `.mkdn`, `.mdwn`, or another recognized Markdown file.
Preview is the default; choose **Text Editor** in the toolbar to edit the source. A script-created
page can use `pages.addEditorPage("md-view", "markdown", title, content)`. On a new or extensionless
page, choose **Markdown** from the tab's language menu and then choose **Preview** in the toolbar.

## Layout

```
+---------------------------------------------------------------------+
| [Nav] [Back][Forward] [Compare]  [Expand][Collapse][Compact] [Switch] |  toolbar: history and shared actions at left, section, compact and switch right
+---------------------------------------------------------------------+
| [Markdown preview] [scroll]                                         |  Markdown preview and scroll region below the toolbar
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Compare → `text-compare-left`
- Expand All Sections → `markdown-expand-all` (only when the document has `<details>` sections)
- Collapse All Sections → `markdown-collapse-all` (only when the document has `<details>` sections)
- Compact → `markdown-compact-toggle`
- Find field → `find-input`
- Previous → `find-prev`
- Next → `find-next`
- Close → `find-close`
- Editor switch and Page navigation → no entry: shell-owned controls
- Rendered document, code blocks, and minimap → no entry: generated document content

### When the Markdown find bar is open

```
+---------------------------------------------------------------------+
| [Find field] [Previous] [Next]                              [Close] |  Markdown find bar: search controls at left and close at right
+---------------------------------------------------------------------+
```

### When the Markdown minimap is visible

```
+---------------------------------------------------------------------+
| [Markdown preview]                              [Minimap]           |  preview region with the generated minimap at the right
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Page navigation and Editor switch — no entry: shell-owned controls are addressed by the shared chrome.
- Rendered Markdown controls, code-block controls, and minimap — no entry: generated document content.

## Reading and navigation

Use `Ctrl+F`, `F3`, and `Shift+F3` to search. Code blocks have Monaco highlighting;
YAML front matter is shown as code. Relative images resolve from disk.

Code blocks, Mermaid diagrams, images, and tables show a small toolbar at the block's top-right
corner when you hover over them. **Copy** shows a check mark once done; code-block Copy keeps line
breaks. **Open** shows a code block or diagram in its own editor and an image in the Image Viewer.
A table's **Copy** puts an HTML table on the clipboard for Word, Teams, and Outlook, plus
tab-separated text that Excel splits into cells; **Open in Grid editor** opens the table as a
`table.csv` grid page with the first row as column names.

When the document has `<details>` sections, **Expand All Sections** and **Collapse All Sections**
appear in the toolbar and open or close every section, nested ones included. Links to local Markdown files navigate in the same tab and use
the page Back and Forward buttons on the toolbar; see
[Tabs & Navigation](../tabs-and-navigation/index.md#page-history). Stable anchor links work within
and across documents, also for headings in Cyrillic and other scripts. Azure DevOps wiki links and
`/.attachments/` images resolve against a repository root.

## Agent API

The Markdown facade exposes the preview state. Its verified elements include `text-compare-left`,
`markdown-expand-all`, `markdown-collapse-all`, `markdown-compact-toggle`, `find-input`, `find-prev`, `find-next`, and `find-close`. Use
`page.history.back()` for page-wide navigation; `page.editor.navigateBack()` remains as a
compatibility alias. See the [Page API](../scripting/api/page.md#pagehistory). Local guide links
should use relative `.md` paths so they work in both GitHub and the guide browser.

## Errors and limits

Preview is read-only for the rendered surface; edit source through Text Editor. A missing local
image or link remains a document/resource problem rather than a Markdown parse failure. Mermaid
blocks use the Mermaid viewer's rendering rules.

A document from the web, and text from an MCP server in the MCP Inspector, is restricted: it loads only
web and inline images (no local or network-share files), drops inline styles that use URL functions
such as background images, and shows Mermaid blocks as code. Save a web document as a file to render
all of it.
