---
title: "Link Editor"
audience: both
summary: "Link collections with categories, tags, hostnames, views, previews, and drag-and-drop."
editorId: "link-view"
---

# Link Editor

Link Editor manages a `.link.json` collection with categories, tags, hostnames, previews, favicons,
and remembered list or tile views. A link can specify a target editor such as Browser, Image Viewer,
or Grid.

## How to Open

Open a `.link.json` file. JSON containing `"type": "link-editor"` and `"links"` can also expose the
Links switch. Agents can use `pages.addEditorPage("link-view", "json", title, content)`.

## Layout

```
+---------------------------------------------------------------------+
| [Nav] [Back][Forward] [Breadcrumb]       [Add] [View] [Search]      |  shared links toolbar: history and breadcrumb left, actions right
+---------------------------------------------------------------------+
| [Links body]                                                        |  links body below the toolbar
+---------------------------------------------------------------------+
| [Links footer]                                                      |  links footer
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- Breadcrumb, Add, View, and Search → no entry: Link Editor has no static `elements` list by design
- Page navigation and Editor switch → no entry: shared shell controls are not link-view facade elements
- Link rows, previews, and panel controls → no entry: repeated content or panel-owned controls

### When Search is active

```
+---------------------------------------------------------------------+
| [Breadcrumb] [Add] [View] [Search field]                            |  links toolbar with search active
+---------------------------------------------------------------------+
| [Filtered links body]                                               |  filtered links body below the toolbar
+---------------------------------------------------------------------+
```

### When the view mode changes

```
+---------------------------------------------------------------------+
| [Breadcrumb] [Add] [View] [Search]                                  |  links toolbar with the selected view mode
+---------------------------------------------------------------------+
| [List or tile links]                                                |  list or tile links body below the toolbar
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Breadcrumb, Add, View, Search, and all link-view controls — no entry: `LinkEditorFacade` publishes no static elements inventory.
- Link rows, previews, and panel controls — no entry: repeated content or panel-owned controls.

## Collections and actions

Filter by collection, tag, or hostname from the corresponding sidebar panels. Switch between list
and tile views; view choices are remembered per collection, tag, or hostname. Preview images and
favicons enrich links when available. Reassign links between categories, import files or folders
from Explorer, drag between windows, and set the editor a link should open. Tag and hostname filters
update their entries and counts when the collection changes. In the list the arrow keys move between
links, `Enter` opens one and `Space` selects it.

Dragging a category in the Collections tree asks first, then moves it with all its links. Delete a link
from its menu; a category has no Delete and no New File. A drop on "All" puts links at the root. A dropped
folder that cannot be read is named in a message, and the rest is imported.

## Agent API

After narrowing `page.editor.id` to `link-view`, the `LinkEditor` facade exposes link, category, and
tag snapshots together with link mutations. It has no static UI elements inventory, so its API is
documented through collection state and mutation methods rather than invented addressable controls.
See [Links format](../formats/links.md) for the JSON shape.

## Errors and limits

The page must contain valid JSON in the Links format. An invalid `link-editor` document or missing
`links` collection cannot be detected as a Links page by content alone.
