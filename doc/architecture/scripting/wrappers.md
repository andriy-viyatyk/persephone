# Page, App and Collection Wrappers

What `PageWrapper`, `AppWrapper` and `PageCollectionWrapper` do.
The members a script calls are in [globals.md](globals.md) and [app.md](app.md).

Three wrapper classes provide safe script access to the application:

## PageWrapper

Wraps one open page, implements `IPage`, and holds only the page id. The page and its main
editor are looked up on every member read, so an editor switch or a navigation that replaces the
main editor is visible to the next read (a script's `page.content` follows the new editor). This
page-first identity is also required because a tab can remain open after its main editor is
detached. `scriptEditorId` is set only when the script runs from a secondary text editor of the
page; content-level members then read that editor and everything else follows the main editor:

```typescript
class PageWrapper {
    constructor(
        pageId: string,
        releaseList: Array<() => void>,
        outputFlags?: ScriptOutputFlags,
        callContext?: IAiCallContext,
        scriptEditorId?: string,
    );

    // Page identity remains available even when there is no editor
    get id(): string { return pageId; }
    get content(): string { return contentEditor?.contentHost?.state.get().content ?? ""; }
    set content(v: string) { contentEditor?.contentHost?.changeContent(v); }

    // Grouped page auto-creation (returns GroupedPageWrapper)
    get grouped(): PageWrapper {
        // An agent or a board is refused on a private-session page.
        if (!pages.query.getGroupedPage(this.pageId)?.mainEditor) pages.layout.requireGroupedText(this.pageId);
        else pages.layout.inheritGroupedSource(this.pageId);
        const grouped = pages.query.getGroupedPage(this.pageId)!;
        return new GroupedPageWrapper(grouped.id, this.releaseList, this.outputFlags, this.callContext);
    }

    // Current facade (synchronous, read-only)
    get editor(): IEditorFacade { ... }

    // Toolbar switch node
    get editorSwitches(): IPageEditorSwitches { ... }

    // Run this page's content as a script (same as F5)
    async runScript(): Promise<string> { ... }
}

// Subclass that tracks writes to grouped page content
class GroupedPageWrapper extends PageWrapper {
    set content(value: string) {
        super.content = value;
        this.flags.groupedContentWritten = true;  // suppresses default output
    }
}
```

For an editorless page, `PageCollectionWrapper.all`, `activePage`, `findPage`, and grouped-page
queries still return a wrapper. Its page properties remain readable and actionable: the title is
`"Empty"`, `content` and `language` read as empty, `editor.id` is empty and there is no `.editor`
child, while tab actions, panels, and page identity continue to work. `editorSwitches.current` and
`options` are also empty. The page can be made useful again with
`pages.navigatePageTo(pageId, filePath)`, or closed with `pages.closePage(pageId)`; it is not omitted
from the collection, so numeric indices now include it and indices after it differ from the old
editor-only projection. The editorless `data` value is
a fresh non-persistent object because no editor owns a script data bag.

`pinned` remains the legacy left-pin boolean; `pinSide` reports `"left"`, `"right"`, or
`undefined`. `pages.activePage` remains the active work page when a right-pinned page is displayed
over it. `pages.popoverPage` identifies that displayed page, and `pages.openPopover(id)` /
`pages.closePopover()` control the overlay without changing `activePage`. `pages.showPage(id)` opens
the popover when `id` is right-pinned. Right-pinned pages cannot be grouped or closed, and attempts
to perform restricted operations through scripts or MCP fail through the same model checks as UI
actions.

`PageWrapper.panels` is a live `PagePanelsNode` for the page's secondary-view sidebar. Its
`items` projection follows the current `panelEditors` order and reads each owner's current
`secondaryView` list, so navigation and editor state changes are visible without recreating a
page wrapper. Each item reports the bare registered panel id, its current label, the owning
editor instance `editorId`, the owning editor kind `editorKind`, and whether that rendered
instance is expanded. Board-prefix labels are resolved from the owning board's current
declarations (`title`, then view id, then `"View"`).

The node also exposes optional live children for the addressable panel aliases `explorer`, `search`,
`boards`, `git`, `archive`, and `fileHistory`, and has getters for the panel ids `clipboard`,
`link-category`, `link-tags`, `link-hostnames`, and `mneme-tree`.
Children are returned only when the corresponding panel is currently contributed to that page;
their `state`, curated `elements`, and model-backed actions are supplied by the owning panel
model. Dynamic board-secondary panel IDs remain discoverable by their exact registered IDs. Panel
child enumeration is side-effect free: it does not create the sidebar or an absent Explorer.

`panels.expand(panelId)` accepts bare ids only. If duplicate owners contribute the same bare id,
the first rendered owner is selected, while each item's `editorId` identifies the distinct owner;
composite sidebar keys are not part of this script surface. `isOpen` is a read-only observation of
the sidebar model; `width` can also be assigned a positive number, which resizes the sidebar. Before
the lazy model exists they report `false` and `null`, respectively. `toggleSidebar()` flips only the existing whole-sidebar open state and throws when
the page has no panels; it does not invoke the navigator's Explorer-creation path. There is no
page-level close action: individual panel header controls remain responsible for the owning
editor's hide-versus-dispose lifecycle. The node also exposes the curated sidebar `elements`
and `highlight(name, message?)` surface.

A script result or `JSON.stringify` that holds a `PageWrapper` shows the page summary (`toJSON`), not the wrapper's fields.

## AppWrapper

Wraps the `app` singleton and mirrors `IApp`. Delegates most properties directly. Wraps `pages` in `PageCollectionWrapper`. `fetch` delegates directly to `app.fetch` (Node.js HTTP client with full header control — see `src/renderer/api/node-fetch.ts`).

`PageWrapper` declares `implements IAiVisible, Omit<IPage, "editor" | "grouped">`. The other wrappers do not implement the script-facing interfaces: they intentionally return richer concrete types (`PageCollectionWrapper` for `pages`, `PageWrapper` for each page, and an `unknown`-typed lazy proxy for `events`).

`AppWrapper` defines a getter for each key of `appServiceDescriptors`, so a namespace in that table reaches scripts. `ui` is a view for the calling script, and an agent caller also gets its own view of `window` and `capabilities`. The other `IApp` members are written by hand, and a **member-name** check at the bottom of the file covers them:

```ts
type AssertNever<T extends never> = T;
type _AppWrapperCoversFixedIApp = AssertNever<
    Exclude<Exclude<keyof IApp, AppServiceKey>, keyof AppWrapper>
>;
```

It is fully type-erased (no runtime cost) and names the offender on failure. It verifies names, not shapes — a getter returning the wrong type still compiles.

## PageCollectionWrapper

Wraps `PagesModel` and mirrors `IPageCollection`. Its `all` projection follows the open
`PageModel` list in tab order, including pages whose `mainEditor` is `null`; all page query methods
return `PageWrapper` instances instead of raw `EditorModel` values. This keeps the scripting page
surface aligned with the visible tab strip. `pages.openFile(path)` accepts files and plain folders;
a plain folder opens an editorless page whose Explorer is rooted there. `pages.openFolder(path)`
validates the directory, opens plain folders through that Explorer-page route, and opens folders
claimed by Git Tree, Mneme, or a board through their Explorer row link. Persephone has no separate
workspace feature, workspace files, workspace settings, or multi-root workspaces: a page with a
project-folder Explorer root is the equivalent workspace, exposed as `page.workspaceFolder` (and
omitted for pages without a local-folder Explorer or for archive browsing). Local absolute
filesystem paths are normalized before they become link data, so Windows paths display with their
canonical separators; URL schemes and archive inner paths keep their own spelling.
