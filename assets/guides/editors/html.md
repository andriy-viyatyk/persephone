---
title: "HTML Preview"
audience: both
summary: "Sandboxed live HTML preview with JavaScript, resource extraction, and image capture."
editorId: "html-view"
---

# HTML Preview

HTML Preview runs a live, sandboxed rendering of an HTML document. It is useful for testing a page,
capturing its current appearance, and collecting the resources it references.

## How to Open

Open an `.html`, `.htm`, or `.xhtml` file and choose **Preview** in the page toolbar. The source
remains available in Text Editor; agents can create an HTML content page with
`pages.addEditorPage("html-view", "html", title, content)`. On a new or extensionless page, choose
**HTML** from the tab's language menu and then choose **Preview** in the toolbar.

## Layout

```
+---------------------------------------------------------------------+
| [Nav] [Back][Forward] [Compare] [Resources] [Copy] [Globe] [More] [Switch] | toolbar: history and compare left; resources and preview actions right
+---------------------------------------------------------------------+
| [HTML preview]                                                      |  sandboxed HTML preview below the toolbar
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Compare → `text-compare-left`
- Show Resources → `text-show-resources`
- Copy → `html-copy`
- Open in browser → no HTML facade element entry
- More → `html-more`
- Page navigation and Editor switch → no entry: shell-owned controls
- HTML preview content and its embedded controls → no entry: sandboxed preview content

### When the HTML image-actions popup is open

```
+---------------------------------------------------------------------+
| [Save as PNG] [Open in Image View] [Edit Image]                     |  transient HTML image-actions popup
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- HTML image-actions popup items — no entry: transient popup actions have no stable facade handles.
- Page navigation and Editor switch — no entry: shell-owned controls are addressed by the shared chrome.

## Preview and capture

JavaScript runs inside the isolated preview and updates as the source changes. Links within the page
(`#section`, or the `#/page` tabs of a prototype) work; links to other pages do nothing, so use
**Open in browser** to follow them. **Show Resources**
extracts images, scripts, stylesheets, media, fonts, iframes, favicons, and links into a categorized
link collection. Favicons open in Image Viewer, and audio and video resources open in Video Player.
Capture the rendered page at its current window size to **Copy**, **Save**, open in
Image Viewer, or open in Excalidraw for annotation. If no board provides the `image.edit`
capability, Persephone shows **No image editor is registered. Enable the board in Tools & Editors or
install a replacement.** For a plain local HTML file, the preview can load relative CSS, JavaScript,
and image files from the same folder; it cannot load sibling files outside that folder. Preview pages
cannot access `file:///` URLs, and each preview uses temporary storage that is cleared when the
preview closes.

Choose **Open in browser** (globe) to open the source in a Browser page. This button appears for
plain local files and HTTP(S) pages. For a local file, the Browser opens the saved file, so it does
not include unsaved changes from the preview.

## Agent API

After narrowing `page.editor.id` to `html-view`, the HTML facade exposes preview state. Verified
elements include `text-compare-left`, `text-show-resources`, `html-copy`, and `html-more`.

## Errors and limits

The capture reflects the current viewport, not an abstract full-page layout. Resource extraction and
scripts are limited by the preview's sandbox and the document's loading rules.
