---
title: "Links Editor Format (link-view)"
audience: agent
summary: "Links editor reference: LinkItem JSON format, categories, and tags."
---

# Links Editor Format (`link-view`)
The user-facing [Links editor guide](../editors/links.md) owns the `link-view` editor mapping;
this page remains the detailed JSON format reference.

The live creation and mutation paths are `pages.addEditorPage("link-view", "json", title)`,
`pages[i].content = value`, and the `link-view` editor facade. This resource is the LinkItem format
reference; inspect `pages[i].$help` for the live projection and mutation contract.

## Creating a Links Page

```
const page = pages.addEditorPage("link-view", "json", "Bookmarks.link.json");
page.content = JSON.stringify(linksData);
```

**Required:** `language: "json"`, title ending with `.link.json`

## Root Structure

```json
{
  "links": [ ...LinkItem objects... ],
  "state": {}
}
```

| Field | Type | Description |
|-------|------|-------------|
| `links` | LinkItem[] | Array of link items |
| `state` | object | UI state (view modes, pinned links); use empty `{}` when creating |

## LinkItem Structure

Fields marked recommended or optional can be left out:

```json
{
  "id": "unique-id-1",
  "title": "Google",
  "href": "https://www.google.com",
  "category": "Search Engines",
  "tags": ["search", "daily"]
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | recommended | Unique identifier (use UUID or any unique string) |
| `title` | string | **yes** | Display title for the link |
| `href` | string | **yes** | URL (must include protocol, e.g., `https://`) |
| `category` | string | recommended | Category name (use `""` for uncategorized) |
| `tags` | string[] | recommended | Array of tag strings (use `[]` for no tags) |
| `imgSrc` | string | optional | Preview image URL for tile view |
| `target` | string | optional | Editor that opens the link, such as `"monaco"` |

A link with a missing or repeated `id` gets one from Persephone, and a missing `category` or `tags` means `""` or `[]`. Loading does not modify the file; these values are written with the next change. Keys that Persephone does not know are kept, also at the top level of the file.

## Full Example

A links collection with 3 bookmarks in 2 categories:

```json
{
  "links": [
    {
      "id": "link-1",
      "title": "Google",
      "href": "https://www.google.com",
      "category": "Search Engines",
      "tags": ["search"]
    },
    {
      "id": "link-2",
      "title": "GitHub",
      "href": "https://github.com",
      "category": "Development",
      "tags": ["code", "git"]
    },
    {
      "id": "link-3",
      "title": "Stack Overflow",
      "href": "https://stackoverflow.com",
      "category": "Development",
      "tags": ["code", "q&a"]
    }
  ],
  "state": {}
}
```

## Categories and Tags

- **Categories** are hierarchical strings separated by `/` (e.g., `"Development"`, `"Development/Tools"`). Spaces around a part, empty parts and a slash at either end are removed
- **Tags** are flat strings for cross-category labeling
- The left panel shows categories as a tree and tags as a flat list
- Links can be viewed in list mode or tile mode (with preview images)

## Errors & verification

- **`pages.addEditorPage` / content assignment accept broken content silently** — the call returns
  success; unparseable JSON shows a parse error in the editor, and valid JSON missing required
  `title` or `href` fields renders links with empty text or no address.
- **Verify**: `JSON.parse` your content before sending; to confirm the render, activate the page and
  `window.screen.snapshot()`.
- **Fixing a broken page**: content survives — read `pages[i].content`, repair, and assign it again.
