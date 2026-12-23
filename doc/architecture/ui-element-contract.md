# UI Element Addressing Contract

How elements of the Persephone shell are addressed by MCP agents
driving the app window through `window.screen.snapshot()` / `window.screen.click()`, by injected
overlay scripts, and by tests.

## The convention: `data-name`

UIKit primitives accept a `name` prop and emit it as `data-name` on their root element — `Panel`,
`Button`, `IconButton`, `SplitButton`, `ListBox`, `Splitter`, `Tree`, `Select`, `Tag`, `Text` and
others. Plain DOM elements in the shell set the attribute directly.

```ts
new IconButtonView({ name: "menubar-settings", /* … */ });  // ui/sidebar/MenuBarView.ts → [data-name="menubar-settings"]
this.root.dataset.name = "app-header";                      // ui/app/AppHeaderView.ts → [data-name="app-header"]
```

`className` is not an addressing mechanism. The semantic classes that do exist (`app-header`,
`mcp-indicator`) exist to drive styles from a stylesheet — they are free to change with the styling.
`data-name` is the handle.

## `data-name` vs `data-type` / `data-part` / state attributes

Four distinct roles, and the tab strip uses all of them:

| Attribute | Role | Example |
|---|---|---|
| `data-name` | What kind of element this is | `data-name="page-tab"` |
| `data-type` | Structural marker used by component logic and CSS selectors | `data-type="page-tab"` |
| `data-part` | A named part *inside* a component | `data-part="title-label"` |
| `data-component` | Stable kind marker for an inspectable native component root | `data-component="panel"` |
| `data-page-id` | Which `PageModel` owns this repeated root; identity, not element kind or state | `data-page-id="<page id>"` on `page-slot` and `page-tab` |
| `data-*` state | Which instance / what state | `data-active`, `data-pinned`, `data-modified` |

`data-name` is not unique when an element repeats. Every open tab carries
`data-name="page-tab"`; the state attributes select among them:

```
[data-name="page-tab"][data-active]                          the active tab
[data-name="page-tab"][data-active] [data-name="tab-language"]  its language button
[data-name="page-tab"][data-pinned]                          pinned tabs
```

`data-type` and `data-part` are **load-bearing** — `PageTabsView` and `RightPageTabsView` query
`[data-type="page-tab"]`, and `ui/tabs/PageTab.css` selects on `data-part`. Never
remove or rename them in the course of adding a `data-name`.

`data-component` is an additive inspection marker. Native `Panel` roots emit both
`data-component="panel"` and `data-type="panel"`; the component marker remains stable when an
app-specific caller must override `data-type` for its own styling. It is not a replacement for
`data-type`, `data-part`, or state attributes.

`data-page-id` is the identity attribute for repeated page roots. It is combined with `data-name`
and carries the same stable `PageModel.id` returned by `PageWrapper.id`; it is distinct from
`data-type` and state attributes such as `data-active`. Page-owned selectors use the identity as
their scope: `[data-page-id="<page id>"][data-name="page-tab"]` addresses a tab root, while
`[data-page-id="<page id>"] [data-name="tab-language"]` addresses a control inside that page's
slot or tab. The page slot itself is `[data-page-id="<page id>"][data-name="page-slot"]`.

## The public-contract rule

A shell `data-name` **quoted in an agent-facing guide** (for example,
`assets/guides/agents/*.md` or `assets/guides/screens/*.md`) is part of Persephone's agent-facing
API, not an internal label. The values listed in the table below are quoted there.

- **Renaming one is a documentation change.** Update the guide in the same commit, or an agent
  will confidently point a user at an element that no longer exists.
- **Adding one is always safe.** New names cost nothing and break nothing.
- **Everything else stays a debug label.** A `name` on some `Panel` inside an editor carries no
  stability promise; only the table below is contractual.

## Shell selectors

The always-visible chrome, top to bottom.

### Header strip

| Element | Selector |
|---|---|
| Header strip | `[data-name="app-header"]` |
| Menu button (Persephone glyph) — opens the Menu Bar | `[data-name="persephone-menu"]` |
| Tab strip | `[data-name="page-tabs"]` |
| Right-pinned tab strip | `[data-name="right-page-tabs"]` |
| Tab strip scroll area | `[data-name="page-tabs-wrapper"]` |
| Tab strip scroll arrows (only when tabs overflow) | `[data-name="page-tabs-scroll-left"]`, `[data-name="page-tabs-scroll-right"]` |
| Add-page button (split button — click adds, arrow opens the editor menu) | `[data-name="page-tabs-add"]` |
| Autoload reload button (only when scripts need reloading) | `[data-name="autoload-reload"]` |
| Zoom indicator (only when zoomed) | `[data-name="zoom-indicator"]` |
| Window minimize / maximize-restore / close | `[data-name="window-minimize"]`, `[data-name="window-toggle"]`, `[data-name="window-close"]` |

### Status indicators (bottom-right of the header strip)

| Element | Selector |
|---|---|
| Global mute override (visible only while active; hidden otherwise) | `[data-name="global-mute"]` |
| Indicator cluster | `[data-name="status-indicators"]` |
| Quick settings trigger (legacy Snip name; the green "…") | `[data-name="header-snip-button"]` |
| Mneme indicator (only when Mneme is enabled) | `[data-name="mneme-indicator"]` |
| MCP indicator (only when the MCP server is running) | `[data-name="mcp-indicator"]` |
| Audio capture indicator (only while audio is being captured) | `[data-name="audio-capture-indicator"]` |

### A page tab

| Element | Selector |
|---|---|
| Any tab | `[data-name="page-tab"]` |
| The active tab | `[data-name="page-tab"][data-active]` |
| Language / editor-type button | `[data-name="tab-language"]` |
| Close (or ungroup) button | `[data-name="tab-close"]` |
| Mute button (only when audible or muted) | `[data-name="tab-sound"]` |
| Tab title text | `[data-part="title-label"]` |

State attributes available on a tab: `data-active`, `data-modified`, `data-pinned`, `data-temp`,
`data-deleted`, `data-grouped`, `data-has-encryption`, `data-popover-open`.

`page.tab` supplies page-scoped selectors for the tab root and its controls. Its `title` property
is the real page title even when a pinned tab hides title text on screen; do not infer it from the
tab's DOM. Reading or highlighting `page.tab` does not activate the page.

Two tab shapes do not match the common case, and both occur in ordinary use:

- **Editors that declare `noLanguage`** (most non-text editors) have **no**
  `[data-name="tab-language"]` button. In its place is `[data-part="empty-language"]` showing the
  editor's icon. Treat a missing language button as "this editor has no language", not as a
  failed selector.
- **A pinned tab renders no title text.** `[data-part="title-label"]` exists but is empty — the
  tab shows only icons, and the file path lives in a hover tooltip. Read a page's title from
  `pages`, never from the tab's DOM.
- **Right-pinned tabs live in the header's right strip.** They retain the `page-tab` root and are
  identified by `[data-mode="right"]`; `data-popover-open` marks the one currently displayed over
  the active page. A right-pinned tab is not the active tab when its popover is open.

### Menu Bar (opens from the Persephone glyph)

| Element | Selector |
|---|---|
| Backdrop — always in the DOM; `display: none` when closed, so presence is not openness | `[data-name="menu-bar"]` |
| Sliding panel | `[data-name="menu-bar-content"]` |
| Open File / New Window / About / Settings | `[data-name="menubar-open-file"]`, `[data-name="menubar-new-window"]`, `[data-name="menubar-about"]`, `[data-name="menubar-settings"]` |
| Category column / action row | `[data-name="menubar-categories"]`, `[data-name="menubar-toolbar"]` |
| Category list (Open Tabs, Recent Files, Tools & Editors, Script Library, user folders) | `[data-name="menubar-folders"]` |
| Right-hand content pane | `[data-name="menubar-content"]` |
| Add Folder region / button | `[data-name="menubar-add-folder"]`, `[data-name="menubar-add-folder-button"]` |
| Width splitter | `[data-name="menubar-splitter"]` |

### Settings page

The Settings page is a height-constrained two-pane editor: a fixed two-level Content tree sits
beside the vertically scrollable inner panel stack. The tree and outer panels are stable
addressing handles; the section names are box-bearing containers for highlighting, not individual
controls. The grouped catalog rows and their setting-key purposes are supplied by
`settings.sections`. The existing `data-type` values remain unchanged, including
`data-type="settings-section"` on each section root. Section selectors target the
`.settings-section-wrapper` box, not the `display: contents` section root. The panel stack owns
the Settings scroll boundary. Clicking a group targets its first visible section; clicking a
section scrolls that section into view. As the panel stack scrolls, the scroll-spy selects the
topmost visible section and keeps tree selection in sync without moving the Content pane.
Programmatic scroll settles before the spy resumes, and the final section remains selected when
the stack reaches its bottom.

| Element | Selector |
|---|---|
| Settings root | `[data-name="settings-root"]` |
| Settings content | `[data-name="settings-content"]` |
| Content pane | `[data-name="settings-content-pane"]` |
| Content tree | `[data-name="settings-content-tree"]` |
| Panel stack | `[data-name="settings-panels"]` |
| General group row | `[data-name="settings-content-group-general"]` |
| Editors group row | `[data-name="settings-content-group-editors"]` |
| Browser group row | `[data-name="settings-content-group-browser"]` |
| Integrations group row | `[data-name="settings-content-group-integrations"]` |
| Theme section row | `[data-name="settings-content-section-theme"]` |
| Window Behavior section row | `[data-name="settings-content-section-window-behavior"]` |
| Clipboard section row | `[data-name="settings-content-section-clipboard"]` |
| Terminal section row | `[data-name="settings-content-section-terminal"]` |
| File Search section row | `[data-name="settings-content-section-file-search"]` |
| Editor Behavior section row | `[data-name="settings-content-section-editor-behavior"]` |
| Script Library section row | `[data-name="settings-content-section-script-library"]` |
| Video Player section row | `[data-name="settings-content-section-video-player"]` |
| Drawing Library section row | `[data-name="settings-content-section-drawing-library"]` |
| Browser Profiles section row | `[data-name="settings-content-section-browser-profiles"]` |
| Default Browser section row | `[data-name="settings-content-section-default-browser"]` |
| Site Extensions section row | `[data-name="settings-content-section-site-extensions"]` |
| Links section row | `[data-name="settings-content-section-link-behavior"]` |
| MCP Server / Mneme section row | `[data-name="settings-content-section-mcp"]` |
| Git Integration section row | `[data-name="settings-content-section-git-integration"]` |
| Board Environment Variables section row | `[data-name="settings-content-section-board-vars"]` |
| Microphone Audio setting controls (consumer-requested loopback uses these existing controls) | `[data-name="microphone.clean"]`, `[data-name="microphone.attenuation-db"]`, `[data-name="microphone.notches"]` |
| Theme outer panel | `[data-name="settings-panel-theme"]` |
| Window Behavior outer panel | `[data-name="settings-panel-window-behavior"]` |
| Clipboard outer panel | `[data-name="settings-panel-clipboard"]` |
| Terminal outer panel | `[data-name="settings-panel-terminal"]` |
| File Search outer panel | `[data-name="settings-panel-file-search"]` |
| Editor Behavior outer panel | `[data-name="settings-panel-editor-behavior"]` |
| Script Library outer panel | `[data-name="settings-panel-script-library"]` |
| Video Player outer panel | `[data-name="settings-panel-video-player"]` |
| Drawing Library outer panel | `[data-name="settings-panel-drawing-library"]` |
| Browser Profiles outer panel | `[data-name="settings-panel-browser-profiles"]` |
| Default Browser outer panel | `[data-name="settings-panel-default-browser"]` |
| Site Extensions outer panel | `[data-name="settings-panel-site-extensions"]` |
| Links outer panel | `[data-name="settings-panel-link-behavior"]` |
| MCP Server / Mneme outer panel | `[data-name="settings-panel-mcp"]` |
| Git Integration outer panel | `[data-name="settings-panel-git-integration"]` |
| Board Environment Variables outer panel | `[data-name="settings-panel-board-vars"]` |
| View Settings File button | `[data-name="settings-view-file"]` |
| Theme section | `[data-name="settings-section-theme"]` |
| Window Behavior section | `[data-name="settings-section-window-behavior"]` |
| Editor Behavior section | `[data-name="settings-section-editor"]` |
| Browser Profiles section | `[data-name="settings-section-browser-profiles"]` |
| Links section | `[data-name="settings-section-link-behavior"]` |
| Default Browser section | `[data-name="settings-section-default-browser"]` |
| Site Extensions section | `[data-name="settings-section-site-extensions"]` |
| File Search section | `[data-name="settings-section-file-search"]` |
| Clipboard section | `[data-name="settings-section-clipboard"]` |
| MCP Server / Mneme section | `[data-name="settings-section-mcp"]` |
| Git Integration section | `[data-name="settings-section-git-integration"]` |
| Board Environment Variables section | `[data-name="settings-section-board-vars"]` |
| Script Library section | `[data-name="settings-section-script-library"]` |
| Drawing Library section | `[data-name="settings-section-drawing-library"]` |
| Video Player section | `[data-name="settings-section-video-player"]` |
| Terminal section | `[data-name="settings-section-terminal"]` |

Board-contributed rows use the same `group:<group-id>` / `section:<section-id>` value scheme and
corresponding `settings-content-group-<group-id>`,
`settings-content-section-<section-id>`, and `settings-panel-<section-id>` names. An empty
Boards group is not rendered.

### Page area

| Element | Selector |
|---|---|
| Page navigation control (opens the Explorer sidebar) | `[data-name="page-nav-panel"]` |
| Page-history Back / Forward (page toolbar after the Explorer control, board toolbar after `board-toolbar-explorer`; acts on that toolbar's page; absent on Browser pages) | `[data-name="page-history-back"]`, `[data-name="page-history-forward"]` |
| Content region below the header | `[data-name="app-content"]` |
| Page host (all pages live here) | `[data-name="pages-container"]` |
| The active page's editor container | `[data-name="page-editor"]` |
| An empty page | `[data-name="page-empty"]` |
| Browser-page site-extension trust prompt / explanation | `[data-name="site-extension-trust-prompt"]`, `[data-name="site-extension-trust-prompt-copy"]` |
| Page pipe status trigger (in the editor status bar) | `[data-name="page-pipe-status"]` |
| Editor status bar (footer): text hosts and content-host boards | `[data-name="text-chrome-footer"]` |
| Editor status bar: image / video / archive / stream-host board | `[data-name="image-status-bar"]`, `[data-name="video-status-bar"]`, `[data-name="archive-status-bar"]`, `[data-name="board-status-bar"]` |
| Pipe status popover | `[data-name="page-pipe-status-popover"]` |
| Pipe stage list | `[data-name="pipe-stage-list"]` |
| Pipe stage row | `[data-name="pipe-stage"]` |
| Sidebar panel container (only when a page has panels open) | `[data-name="secondary-views-container"]` |
| Sidebar panel stack | `[data-name="secondary-views-stack"]` |
| Sidebar width splitter | `[data-name="secondary-views-splitter"]` |
| Explorer folder expand/collapse chevron | `[data-name="explorer-folder-expand"]` (scope to the Explorer panel) |

The Boards panel leaf names repeat. Scope them to `[data-name="explorer-boards"]`, then match
the row text or the panel's `boardEntries` state by root; `data-name` is a kind selector, not a
board identity. `boards-board` means the board is permitted. `boards-board-untrusted` means the
discovered board is not permitted and opens the existing trust view when clicked. Discovery does
not grant permission. `pages[id].panels.boards.boardEntries` returns copied `{ root, trusted }`
records, where `trusted` means permitted by the board registry.

| Boards panel permitted board leaf (repeats) | `[data-name="explorer-boards"] [data-name="boards-board"]` |
| Boards panel untrusted discovered board leaf (repeats) | `[data-name="explorer-boards"] [data-name="boards-board-untrusted"]` |

These names repeat when pages are grouped. Scope a page's trigger through its containing
`[data-name="page-slot"][data-page-id="<page id>"]`. The popover is a transient overlay; it
emits the owning `data-page-id`, so its stage list can be scoped by
`[data-name="page-pipe-status-popover"][data-page-id="<page id>"]`.

### About guide browser

About is a fixed page with the version card and the guide browser. Its contents view and selected
guide view expose the following stable targets:

| Element | Selector |
|---|---|
| About root / version card | `[data-name="about-root"]`, `[data-name="about-card"]` |
| Guide browser / contents tree | `[data-name="about-guide-browser"]`, `[data-name="about-guide-tree"]` |
| Agent-guide filter | `[data-name="about-show-agent-guides"]` |
| What's New / Resources | `[data-name="about-whats-new"]`, `[data-name="about-resources"]` |
| Guide page / breadcrumbs / body | `[data-name="about-guide-page"]`, `[data-name="about-guide-breadcrumbs"]`, `[data-name="about-guide-body"]` |
| Back / Open in tab | `[data-name="about-guide-back"]`, `[data-name="about-guide-open-in-tab"]` |

### Board footer item selectors

Board-declared status-bar items are an editor-internal exception to the general rule against
listing every editor sub-element: agent-authored buttons and labels are explicit host automation
targets. Each visible item publishes the stable selector
`[data-name="board-status-bar-item-<id>"]` in `BoardEditor.elements` while its trusted main frame
is live. The id is validated against the board status-bar id format. Hidden catalog entries have
no DOM node and no declaration; declarations are retired with the frame generation.

### Monaco Transcript controls

The Transcript contribution is part of the Monaco editor toolbar. Its source menu is a transient
UIKit menu; the named item selectors remain stable across locales:

| Element | Selector |
|---|---|
| Transcript start / stop button | `[data-name="transcript-button"]`, `[data-name="transcript-stop"]` |
| Transcript audio level | `[data-name="transcript-level"]` |
| Source menu | `[data-name="transcript-source-menu"]` |
| Both / Computer audio / Microphone (me) | `[data-name="transcript-mode-both"]`, `[data-name="transcript-mode-computer-audio"]`, `[data-name="transcript-mode-microphone-me"]` |

### Inspectable panel roots

Panel roots that are useful inspection targets expose the stable selector
`[data-component="panel"][data-name="…"]`. The current named roots are:

| Panel | Selector |
|---|---|
| TreeProvider error / empty message | `[data-component="panel"][data-name="tree-provider-error"]` / `[data-component="panel"][data-name="tree-provider-empty"]` |
| TreeProvider search | `[data-component="panel"][data-name="tree-provider-search"]` |
| Board Info | `[data-component="panel"][data-name="board-info-editor"]` |
| Search boards | `[data-component="panel"][data-name="search-boards-tab"]` |
| Tools hub | `[data-component="panel"][data-name="tools-hub"]` |
| Toolset | `[data-component="panel"][data-name="toolset-editor"]` |
| Script library | `[data-component="panel"][data-name="sidebar-script-library"]` |

These names are debug/inspection handles rather than uniqueness guarantees. Existing app-specific
`data-type` values remain available to component CSS; in particular, TreeProvider message and
search roots retain their `tree-provider-*` types.

### Tools & Editors search hub

The Search tab exposes named sub-tabs and actions for its on-demand toolset and site-extension
catalog results. Result action names include the catalog id; disabled Install / Installed actions
remain inspectable by name.

| Element | Selector |
|---|---|
| Main tabs: Editors / Tools / Site extensions / Search | `[data-name="tools-hub-tab-editors"]`, `[data-name="tools-hub-tab-tools"]`, `[data-name="tools-hub-tab-site-extensions"]`, `[data-name="tools-hub-tab-search"]` |
| Search sub-tab control / Boards / Tools / Site extensions | `[data-name="tools-hub-search-tabs"]`, `[data-name="tools-hub-search-tab-boards"]`, `[data-name="tools-hub-search-tab-tools"]`, `[data-name="tools-hub-search-tab-site-extensions"]` |
| Hub filter and Search refresh | `[data-name="tools-hub-filter"]`, `[data-name="tools-hub-search-refresh"]` |
| Repository list / All / Add / repository item | `[data-name="repositories-view"]`, `[data-name="repositories-all"]`, `[data-name="repositories-add-open"]`, `[data-name="repositories-source-<key>"]` |
| Repository dialog / fields / submit / cancel | `[data-name="add-repository-dialog"]`, `[data-name="board-catalog-url"]`, `[data-name="board-catalog-branch"]`, `[data-name="board-catalog-name"]`, `[data-name="board-catalog-add"]`, `[data-name="repositories-add-cancel"]` |
| Repository details retry / hub footer status | `[data-name="repositories-source-<key>-retry"]`, `[data-name="tools-hub-footer"]`, `[data-name="tools-hub-status"]` |
| Toolset result action for id `<id>` | `[data-name="catalog-search-toolset-<id>"]` |
| Site extension result action for id `<id>` | `[data-name="catalog-search-siteExtension-<id>"]` |
| Installed site-extension trust switch | `[data-name="site-extension-trusted-<id>"]` |
| Installed toolset update / remove | `[data-name="catalog-toolset-update-<id>"]`, `[data-name="catalog-toolset-remove-<id>"]` |
| Installed site extension update / remove | `[data-name="catalog-siteExtension-update-<id>"]`, `[data-name="site-extension-remove-<id>"]` (the row's × button, also for local extensions) |
| Local toolset / site extension publish | `[data-name="catalog-publish-toolset-<id>"]`, `[data-name="catalog-publish-site-extension-<id>"]` |
| Installed catalog release | `[data-name="catalog-toolset-release-<id>"]`, `[data-name="catalog-siteExtension-release-<id>"]` |

### Catalog publish and release dialog

The shared publish/release dialog is used by toolset and site-extension row actions and by the
matching agent catalog calls. Select the source explicitly before submitting Publish.

| Element | Selector |
|---|---|
| Dialog root / source select | `[data-name="catalog-publish-dialog"]`, `[data-name="catalog-publish-toolset-source"]`, `[data-name="catalog-publish-siteExtension-source"]` |
| Version field for action and kind | `[data-name="catalog-publish-toolset-version"]`, `[data-name="catalog-publish-siteExtension-version"]`, `[data-name="catalog-release-toolset-version"]`, `[data-name="catalog-release-siteExtension-version"]` |
| Submit, cancel, error, and outcome | `[data-name="catalog-publish-toolset"]`, `[data-name="catalog-publish-siteExtension"]`, `[data-name="catalog-release-toolset"]`, `[data-name="catalog-release-siteExtension"]`, `[data-name="catalog-publish-cancel"]`, `[data-name="catalog-publish-error"]`, `[data-name="catalog-publish-outcome"]` |
| Git identity recovery fields | `[data-name="catalog-publish-git-name"]`, `[data-name="catalog-publish-git-email"]` (Board Info retains `[data-name="board-git-name"]` and `[data-name="board-git-email"]`) |

Search owns the catalog source list on its left and repository results on its right. Settings >
Integrations > Catalogs opens Search. The add dialog can also be opened from Search's no-catalog
state. Search source retry for kind `<kind>` remains `[data-name="catalog-search-<kind>-<sourceKey>-retry"]`.

## Scope

This contract covers the **shell** — the chrome around the content. An editor's own internals are
deliberately not enumerated: they vary per editor type, they are numerous, and an agent reaches
them perfectly well through the accessibility tree returned by
`window.screen.snapshot()`. Exhaustive `data-name` coverage inside editors would be
maintenance with no consumer.

Transient surfaces (dialogs, popup menus, toasts) are likewise out of scope. An agent that needs
one has just caused it to appear and can snapshot it.
