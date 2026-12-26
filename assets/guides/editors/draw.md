---
title: "Excalidraw Board"
audience: both
summary: "Draw or annotate diagrams with the bundled Excalidraw board; capture screen snips and export images."
---

# Excalidraw Board

The bundled Excalidraw board provides an editable canvas for shapes, arrows, freehand marks, text,
images, and annotations. It is a board rather than a built-in editor, so it can be enabled,
disabled, or replaced independently of Persephone.

## How to Open

Open a `.excalidraw` file, choose **Excalidraw** from **Tools & Editors → Editors → Built-in**, or use an
image, SVG, Mermaid, or HTML preview's **Edit Image**, **Open in Drawing**, or **Convert to
Excalidraw** action. The board is bundled with Persephone and does not require a trust prompt.

If Excalidraw is disabled, right-click it in **Tools & Editors → Editors → Built-in** and choose **Enable**.
If no replacement handles the requested image or diagram action, Persephone shows **No image editor
is registered** or **No diagram editor is registered** and tells you how to restore the capability.

### Board model

An open drawing page exposes the Excalidraw board model at `pages[pageId].editor.app`:

- `elementCount` reports the number of elements on the canvas.
- `editorIsMounted` tells you whether the drawing editor is ready for live canvas operations.
- `contentError` says why the drawing's content cannot be read, or is `undefined`. While it is set,
  `editorIsMounted` is `false`, and reading `elementCount` or calling `addImage` throws with that reason.
- `addImage(dataUrl, options?)` inserts an image into the current drawing. Call it only when
  `editorIsMounted` is `true`; to create a new page with an image, use
  `app.pages.addDrawPage(dataUrl, title?)` instead.

## Layout

The Persephone toolbar above the board contains these board controls:

- **Theme** — switch the Excalidraw canvas between light and dark themes. The drawing follows the app
  theme until you pick the other one; switching back makes it follow the app again.
- **Copy Image** — copy the current drawing to the clipboard as an image.
- **Save as file** — save the drawing as SVG or PNG.
- **Open in new tab** — open an SVG or image export in another Persephone tab.
- **Screen Snip** — capture a screen region and insert it into the drawing.

The Excalidraw canvas below the toolbar contains the normal Excalidraw drawing tools, selection,
zoom, libraries, and canvas controls.

## Changes and unreadable drawings

Opening a drawing does not mark it as modified. The canvas background and the grid are saved with the
drawing. When the content is changed from outside (another editor, a script, an agent or a reload), the
drawing shows the new content and its Undo history is cleared.

A drawing that cannot be read (broken JSON, another type of file, a damaged or unknown element) shows
**This drawing cannot be read** with the reason, and nothing is written to it. **Open as text** opens the
content in the Text Editor; the drawing appears again as soon as it can be read. The toolbar buttons that
need the drawing are disabled meanwhile.

## Libraries

Use Excalidraw's **Library** controls to browse for a `.excalidrawlib` library. When you return to
Persephone, confirm before adding it; accepted items are merged with your existing library. A library
download is limited to 10 MB, and local or private network addresses are refused.
Configure the location at **Settings → Editors → Excalidraw → Library folder**.

There is one library for all drawings and windows. An item that you add or remove appears or
disappears in the other open drawings, and an open drawing follows changes of the library folder and
of the setting. A library file that cannot be read (locked, damaged, or in a folder that cannot be
reached) is never replaced: Persephone reports it, and saves your new items when it can be read
again. Keep the drawing open until then, because unsaved items are lost when you close it.

## Scripting

`app.pages.addDrawPage(dataUrl, title?)` is still the supported way to create a new Excalidraw
page with an image. A page opened in Excalidraw now exposes the board facade through
`pages[i].editor`; the old `IDrawEditor`, `DrawEditorFacade`, and `draw-view` editor id no longer
exist. Board-specific methods are available from the board's own facade/model as described in the
[Board guide](./board.md) and [scripting API](../scripting/api/page-editor-facades.md#editor-facades).

To route an image data URL through the general link API, request the capability rather than the
removed editor id:

```javascript
await app.openRawLink(imageDataUrl, { editor: "image.edit" });
```

This is equivalent to `app.pages.addDrawPage(imageDataUrl)`. A normal image file or an
`.excalidraw` file continues to use its ordinary content route.

## Errors and limits

Excalidraw documents are drawing scenes, not arbitrary image or SVG source. Edit the source in its
viewer, then send the rendered result to this board for annotation.
