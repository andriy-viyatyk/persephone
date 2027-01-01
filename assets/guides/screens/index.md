---
title: "Persephone Screens"
audience: both
summary: "A catalogue of Persephone's screen guides, with the window model and agent guidance for finding and highlighting elements."
screen: "index"
editorId: ["about-view", "tools-hub-view"]
---

# Persephone Screens

Use this catalogue when a question is about Persephone itself rather than the user's content:
what a control does, where to change a tab's language, how to open a folder, or how the app is
organized. The focused guides cover the [header strip](./header.md), [Menu Bar](./menu-bar.md),
[Settings](./settings.md), [page area and sidebar](./sidebar.md), [page tabs](./tabs.md),
[dialogs and transient surfaces](./dialogs.md), and the [MCP Inspector](./mcp-inspector.md).

This page is also the Tools & Editors screen guide and owns the `tools-hub-view` editor mapping.

For editor capabilities, see the [Editors catalogue](../editors/index.md). For creating and
reading pages as an agent, see [Pages & Windows](../agents/pages.md); for driving the application
window, see [Browser automation](../agents/browser.md). When the MCP `call` tool is available,
`ui.elements` provides the curated shell controls with their purposes, resolved selectors, and
current visibility. `ui.highlight(name, message?)` points at one of those controls and returns when
the highlight is drawn. `ui.guide.step(target, message, options?)` points at one **and waits for the
user** to press Skip or Next. Use one guide step per control, then call `ui.guide.end()`.
The `target` may be a curated shell name, a CSS selector, or a bare `data-name` value, so the
walkthrough can point at a control in Settings, a dialog, a board, or a browser page as well as the
header. Read that owning node's `elements` when you need its selector.
The list is curated rather than an exhaustive DOM inventory.

When a selector is needed instead of a curated name, `app.ui.highlightElement(selector, ...)` is
still reachable from `script.execute(code)`. Prefer the named highlight when possible because it
knows the purpose of each control.

## What Persephone is

Persephone is a Windows and Linux notepad replacement built for developers. It keeps Notepad's fast,
tabbed, open-anything feel and adds the VS Code editor engine (syntax highlighting, IntelliSense,
multi-cursor, and compare mode), specialized editors for structured data and diagrams, the catalog
Notebook board for `.note.json` files, link collections,
HTTP requests, a built-in browser, and a JavaScript/TypeScript runtime with full
Node.js access. Boards are small sandboxed web apps an agent can build for the user. Persephone is
deliberately a container: the app stays light, and the user or their agent brings the integrations.

That description is intentionally broad. Match it to what the user actually asked about rather
than reciting the whole catalogue.

## Anatomy of the window

Persephone has no native title bar or native menu bar. Everything lives in one header strip across
the top, and everything below it is the page area.

```
+-------------------------------------------------------------------------+
| [P] [tab] … [+] [right-pin] [-] [box] [x]               |  work tabs, right-pinned chips, and window controls
|                                                    ... Mneme  * MCP     |  status indicators
+-------------------------------------------------------------------------+
|                      | [File Explorer] [Back] [Forward] [editor controls]|
|  sidebar panels      | [active page, rendered by its editor]              |  page area
|  (when the page      |                                                  |
|   has any open)      |                                                  |
+-------------------------------------------------------------------------+
```

Back and Forward are on each non-Browser editor toolbar, after File Explorer; Browser keeps its own
navigation toolbar. See [Page Area and Sidebar](./sidebar.md) for placement and
[Tabs & Navigation](../tabs-and-navigation/index.md#page-history) for behavior. The header's detailed
controls and conditional status indicators are in [Header Strip](./header.md).
Tabs, grouping, and restore behavior are in [Page Tabs](./tabs.md). The shared page-area frame and
its page-owned panels are in [Page Area and Sidebar](./sidebar.md). The Menu Bar is the app's file
browser, tab switcher, and Settings entry point; its controls and destinations are in [Menu Bar](./menu-bar.md).

## Layout

```
+---------------------------------------------------------------------+
| [About card: version, update, links]       | [Guide browser]        |  About: card left, browser right
+---------------------------------------------------------------------+
| [contents tree]                             | [selected guide page] |  About contents or selected guide page
+---------------------------------------------------------------------+
```

```
+---------------------------------------------------------------------+
| [Editors] [Tools] [Site extensions] [Search]        [actions] [filter] |  Tools & Editors: tabs, active-tab actions, and filter
+---------------------------------------------------------------------+
| [Editors tree] [splitter] [Categories]                              |  Editors tab: tree left, resizable Categories pane right
+---------------------------------------------------------------------+
```

### User-facing label → `elements` name

- About page → `about-root`
- About content → `about-content`
- About card → `about-card`
- Check for updates → `about-check-updates`
- GitHub Repository → `about-github`
- Report an issue → `about-report-issue`
- Download / Open release page → `about-update-download`
- What's New update → `about-update-whats-new`
- About splitter → `about-splitter`
- Guide browser → `about-guide-browser`
- What's New → `about-whats-new`
- Open What's New → `about-whats-new-open`
- Resources → `about-resources`
- Repository → `about-resource-repository`
- Issues → `about-resource-issues`
- Boards → `about-resource-boards`
- MCP setup → `about-resource-mcp-setup`
- Show agent guides → `about-show-agent-guides`
- Guide tree → `about-guide-tree`
- Selected guide page → `about-guide-page`
- Guide breadcrumbs → `about-guide-breadcrumbs`
- Back → `about-guide-back`
- Open in tab → `about-guide-open-in-tab`
- Guide body → `about-guide-body`
- Tools Hub tabs → `tools-hub-tabs`
- Repositories panel → `repositories-view`
- Search sub-tabs → `tools-hub-search-tabs`
- Boards / Tools / Site extensions → `tools-hub-search-tab-boards`, `tools-hub-search-tab-tools`, `tools-hub-search-tab-site-extensions`
- Hub filter → `tools-hub-filter`
- Boards refresh → `search-boards-refresh`

### When a selected guide page is open

```
+---------------------------------------------------------------------+
| [Back] [Breadcrumbs]                                  [Open in tab] |  selected guide page header
+---------------------------------------------------------------------+
| [Guide body]                                                        |  selected guide body below its header
+---------------------------------------------------------------------+
```

### When the Tools & Editors hub is open

```
+---------------------------------------------------------------------+
| [Editors] [Tools] [Site extensions] [Search]        [actions] [filter] |  hub tab row
+---------------------------------------------------------------------+
| [expanded Editors tree] [splitter] [Categories]                     |  Editors tab: tree left and category manager right
+---------------------------------------------------------------------+
```

The splitter sets the width of the Categories pane; both sides always keep at least 240 pixels. The tree starts fully expanded. Its name filter keeps matching rows and their folders;
matching a folder keeps all its boards. Tree rows can show a bordered category chip and an accent
**Update** chip when a board update is available.

The **Search** tab has **Boards**, **Tools**, and **Site extensions** sub-tabs. The hub's top-row
filter and refresh action follow the active tab. The left panel lists registered repositories; select
one for its details, or choose **All**. Use **Add repository** to open the source dialog.

The hub footer appears while there is something to say: repository operations, catalog errors and retry
actions, and site-extension reload notices. Source-specific details and errors remain available when a repository is selected.

```
+---------------------------------------------------------------------+
| [Repositories] [Add repository] | [Boards] [Tools] [Site extensions] |
| [All and repository sources]    | [selected-source details/results] |
+---------------------------------------------------------------------+
| [status text] [Retry when available]                                 |  hub footer, only while it has a message
+---------------------------------------------------------------------+
```

### Drawn controls without `elements`

- Individual guide-tree rows, breadcrumb links, and dynamic hub body rows — no entry: data-driven content; the stable tree/browser or tab-root entry is the addressable anchor.

Evidence: `AboutView.ts:135-237`, `AboutGuidePageView.ts:104-150`, and `ToolsHubView.ts:45-123`.

The **Site extensions** tab lists installed entries with a name/host filter and a single **Trusted**
switch on each card. Turning it off revokes trust; turning it on opens the trust confirmation.
Cards link to their hosts and show problem badges only when needed. **Open folder** and remove
actions are available on each card.
For badge meanings and the reload notice, see the [Site Extensions guide](../site-extensions.md).

## About guide browser

About is a fixed page with the version card on the left and the guide browser on the right. The
contents view provides the guide tree, summaries, an optional **Show agent guides** filter, inline
What's New, and Resources. Each page is listed as a link-coloured title beside its summary; click
the title, or move to the row with the arrow keys and press Enter, and the guide renders in the
right pane with breadcrumbs, **Back**, and **Open in tab**; the latter opens a read-only
`persephone-guide://...` Markdown tab. A rendered guide scrolls against a minimap at the right
edge, the same one Markdown Preview uses, and has no scrollbar of its own.

| Element | Selector |
|---|---|
| About root / version card | `[data-name="about-root"]`, `[data-name="about-card"]` |
| Guide browser / contents tree | `[data-name="about-guide-browser"]`, `[data-name="about-guide-tree"]` |
| Agent-guide filter | `[data-name="about-show-agent-guides"]` |
| What's New / Resources | `[data-name="about-whats-new"]`, `[data-name="about-resources"]` |
| Guide page / breadcrumbs / body | `[data-name="about-guide-page"]`, `[data-name="about-guide-breadcrumbs"]`, `[data-name="about-guide-body"]` |
| Back / Open in tab | `[data-name="about-guide-back"]`, `[data-name="about-guide-open-in-tab"]` |

### Tools & Editors controls

| Element | Selector |
|---|---|
| Hub tabs / Repositories panel | `[data-name="tools-hub-tabs"]`, `[data-name="repositories-view"]` |
| Search sub-tabs | `[data-name="tools-hub-search-tabs"]` |
| Add repository / repository status | `[data-name="repositories-add-open"]`, `[data-name="repositories-status"]` |
| Hub footer / status | `[data-name="tools-hub-footer"]`, `[data-name="tools-hub-status"]` |
| Repository source row / error / retry | `[data-name^="repositories-source-"]` |

The Menu Bar's **About** item and the global `F1` shortcut open this browser at guide
contents. `F1` opens the guide matching the active editor when one is mapped; with no match it
opens About at contents. The ordinary About item preserves an existing guide-browser location,
while User Guide explicitly returns to contents.

## Pointing at an element on screen

Describing a small grey indicator in the corner rarely lands. Draw a highlight instead: an orange
ring around the element and a card with your text and a **Close** button. The look is fixed in every
theme and context, so the user can tell that the callout came from their agent.

### In a board or participating browser page

A trusted board that exposes an AiVision model, or a web page that uses the `ai-vision` package's
`expose(root)`, can be highlighted through its own model:

```js
pages[pageId].editor.app.highlight("submit", "This is the button that submits the form.");
```

The board or page declares the control and its selector; Persephone runs the overlay in the frame
that owns it. A board declaration may name a secondary view, which Persephone mounts before
highlighting there. If `.app` is absent, use `snapshot()` and its refs instead. On a browser page,
an outline set with `evaluate()` remains a page-owned temporary style, not a Persephone overlay.

If a web page needs an explanation, style one element directly and explain the change in chat:

```js
() => { const element = document.querySelector("#submit"); if (!element) return { found: false }; element.style.outline = "2px solid #F97316"; element.style.outlineOffset = "2px"; element.scrollIntoView({ block: "nearest" }); return { found: true }; }
```

Say what was outlined and why, then clear the same properties. This mutates the page's own styles,
unlike the app-window overlay, so keep it to one element and restore it when finished.

## Answering "where is X?" reliably

1. **Prefer purpose over position.** "The Persephone glyph in the top-left corner opens the menu"
   survives a redesign; "the third button from the left" does not.
2. **Check that the element exists before pointing at it.** Zoom, overflow arrows, the reload
   button, Mneme, MCP, the language button, and the sidebar are conditional. A `found: false`
   result from `highlight` is the check.
3. **Look before describing** when the state is uncertain: `window.screen.snapshot()` shows the
   chrome plus the active page, with a right-pinned page popover potentially over it.
4. **Highlight, then explain.** One highlight call and a sentence in chat beat a paragraph of
   layout description.

## Errors & verification

| Symptom | Meaning | Fix |
|---|---|---|
| `{ found: false, count: 0 }` | The selector matched nothing, usually because the target is conditional | Check the current state or snapshot the app window |
| `{ found: false, error: "invalid CSS selector: …" }` | The selector is malformed | Fix the selector; it is reported, not thrown |
| `count` is larger than `highlighted` | `all: true` matched more than the 20-ring cap | Narrow the selector |
| Highlight vanished | Its target left the screen after a page switch, Menu Bar close, or panel collapse | Re-highlight after restoring the UI state |
| `.app` is absent | The board or page has not published an AiVision model | Use `snapshot()` and its returned refs, or explain that the model is unavailable |
| `fetch("app-asset://…")` fails in a browser page | Browser pages cannot access app assets | Use the plain-border form above |
| A tab has no language button | Its editor declares no language | Say that there is no syntax-highlighting language to change |
| A tab has no title | It is pinned and shows only icons | Read its title from `pages` |
| `[data-name="menu-bar"]` exists but no menu is visible | The backdrop is always in the DOM and is hidden when closed | Click `[data-name="persephone-menu"]` to open it |

Selectors listed by these screen guides are stable contracts. A `data-name` inside an editor,
dialog, or popup menu that is not listed here is a debug label; use `window.screen.snapshot()` for
those surfaces.

## Where to go next

- [Editors catalogue](../editors/index.md) — what each editor is for and how to open it.
- [Pages & Windows](../agents/pages.md) — editor IDs, languages, title suffixes, and page operations.
- [Browser automation](../agents/browser.md) — snapshots, refs, clicking, typing, and app-window driving.
- [Boards](../boards/index.md) — building a custom mini web app for the user.
