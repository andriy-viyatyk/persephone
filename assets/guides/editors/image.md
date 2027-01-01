---
title: "Image Viewer"
audience: both
summary: "View and annotate images, zoom and pan, copy marked images, and save the original or a PNG."
editorId: "image-view"
---

# Image Viewer

Image Viewer opens raster images with zoom, pan, fit-to-window, annotation tools, clipboard copy, and save choices.

## How to Open

Open `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.bmp`, or `.ico`. HTTP(S) image URLs also open in
Image Viewer through **Open URL** (`Ctrl+O`), `app.pages.openUrl(url)`, or **Open Image in New Tab**
from the built-in browser. A script can use `app.pages.openFile(path)` for a local image; Image
Viewer is a specialized route rather than a general `pages.addEditorPage` target.

## Layout

```
+---------------------------------------------------------------------+
| [Back][Forward]                              [Save] [Open] [Copy]   |  toolbar: history left, image actions right
+---------------------------------------------------------------------+
| [Annotation panel] [Image viewport]                                 |  panel appears while drawing or pinned
|                                             [Zoom out][100%][Zoom in]|  zoom buttons: bottom-right corner of the viewport
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Save → `image-save`
- Open in Drawing → `image-open-draw`
- Copy → `image-copy`
- Image viewport and native image controls → no entry: rendered content and OS-owned surfaces

### When the image save popup is open

```
+---------------------------------------------------------------------+
| [Save as PNG] [Save original]                                       |  image save popup beside the toolbar
+---------------------------------------------------------------------+
```

The annotation panel is hidden until you hold **Ctrl** (or **Cmd** on macOS). Pin keeps it visible after you release the key. When visible, controls run down the left edge of the image: drawing tools, widths, colors, then Undo, Clear, and Pin.

Panel element names are `annotation-tool-pencil`, `annotation-tool-line`, `annotation-tool-arrow`,
`annotation-tool-rectangle`, `annotation-tool-highlighter`, `annotation-width-2`,
`annotation-width-4`, `annotation-width-8`, `annotation-color-black`, `annotation-color-white`,
`annotation-color-red`, `annotation-color-orange`, `annotation-color-yellow`, `annotation-color-green`,
`annotation-color-blue`, `annotation-color-purple`, `annotation-undo`, `annotation-clear`, and
`annotation-pin`.

### Drawn controls without `elements`

- Image save destination controls — no entry: native save dialog controls.
- Image viewport — no entry: rendered content rather than a facade control.

## Viewing and transfer

Zoom with the mouse wheel or the buttons at the bottom right, and pan by dragging with any mouse button.
Click the percentage, or double-click the image, to change between all of it and its actual size. After a
click on the image, `+` and `-` zoom, `0` shows all of it, `1` its actual size, and the arrow keys move it.
A fitted image is fitted again when the window, split or side panel changes size; an image you have
zoomed or moved keeps its zoom.
Hold **Ctrl** (or **Cmd** on macOS) to show the annotation panel and draw. Choose Pencil, Line,
Arrow, Rectangle, or Highlighter, then choose one of the black, white, red, orange, yellow, green,
blue, or purple inks. Stroke widths are Thin, Medium, and Thick. Your last tool, color, and width are
remembered for new images. **Undo** removes the last mark, **Clear** removes all marks, and
**Ctrl+Z** (**Cmd+Z** on macOS) while drawing undoes the last mark. Click **Pin** to keep the panel
open after releasing the modifier. **Ctrl+C** (**Cmd+C** on macOS) copies the image with its marks;
Copy and **Save as PNG** also include them. **Save original** preserves the original source bytes
without marks.

Marks can extend beyond the image edge; that adds white space around the marked area. Marks survive
restart. Closing a marked image asks whether to discard its annotations. **Open in Drawing** sends a
marked image as a flattened picture to the bundled Excalidraw board for further drawing. If no board provides the `image.edit`
capability, Persephone shows **No image editor is registered. Enable the board in Tools & Editors or
install a replacement.**

`Ctrl+V` can open a bitmap clipboard image in a new Image Viewer tab, unless a focused text field or
grid owns the paste. HTML-only clipboard content can open in HTML Preview; plain text is not
intercepted.

## Agent API

After narrowing `page.editor.id` to `image-view`, the Image facade exposes image state, inline
reading, and save operations. Verified elements are `image-save`, `image-open-draw`, and
`image-copy`; the save API can write PNG data to a file.

`read(options?)` returns the loaded pixels as a bounded PNG result. The default maximum longer side
is 2048 pixels; pass a positive integer `maxDimension` to choose another bound. The result includes
`width`, `height`, `originalWidth`, and `originalHeight` alongside base64 PNG data. Through MCP
`call`, it appears as metadata text plus a native inline image block, works for inactive image pages,
and does not write a file. An explicit `maxLength` is applied before image conversion, so set it to
about 1.4 times the PNG byte size plus result overhead; an empty or partial object means the bound was too
low.

```javascript
if (page.editor.id === "image-view") {
    const image = await page.editor.read({ maxDimension: 2048 });
    console.log(image.width, image.height, image.originalWidth, image.originalHeight);
}
```

## Errors and limits

An unsupported or damaged image still opens as a page but shows no picture. Drawing is off while the
image can't be read; marks saved earlier are kept and return when it can be read. If a web image can't be fetched
(for example, after a restart when its link has expired), the page shows its cached copy. With no cached copy,
Persephone shows a load-failure notification. Saving as PNG changes the
encoding; use Save original when byte-for-byte preservation matters. `read()` fails until an image is
loaded and always re-encodes pixels as PNG rather than preserving the source format.
