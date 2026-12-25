# Page navigation

The sidebar context of a page, `navigatePageTo()`, Back/Forward history and Markdown in-page navigation.

## PageModel — Sidebar and Navigation Context

PageModel is the tab container that owns the sidebar layout (open/close/width via `secondaryViewsModel`), panel selection (`activePanel`), and the attached panel editors. Explorer tree, selection, and search state belong to `ExplorerEditor`; Boards and Clipboard are independent panel editors. PageModel survives navigation — when the user navigates to a new file, only `page.mainEditor` changes while the PageModel (and its sidebar) stays intact.

**Source:** [`/src/renderer/api/pages/PageModel.ts`](../../../src/renderer/api/pages/PageModel.ts)

### Mandatory sidebar and auto-Explorer

`PageModel.sidebarMandatory` is a computed boolean. It is `true` when an attached panel editor contributes panels, does not opt into an optional sidebar, **and** that kind of editor is the page's content: the page has no main editor, or the main editor is itself such a contributor. Explorer, Boards, and Clipboard panel editors are optional; Link, Archive, Git Tree, and board-declared secondary views keep the sidebar mandatory while they are the content. A contributor that only survives as a sidebar panel beside an unrelated main editor (a Git Tree after the page navigated on to a file) does not, so the sidebar stays closeable and the toolbar's File Explorer toggle stays visible.

When `sidebarMandatory` is `true`:
- `setSecondaryViewsState({ open: false })` is ignored — the close request is silently clamped to `open: true`.
- The sidebar close ✕ button and the toggle affordance are hidden.

This is enforced in `_enforceMandatoryOpen()`, called whenever panel editors attach or detach. It also calls `_maybeAutoInitExplorer()`.

**`_maybeAutoInitExplorer()`** — when the sidebar becomes mandatory and no Explorer exists yet, this method queues a microtask to auto-create an Explorer rooted at the panel editor's file folder (resolved via `explorerRootForPanels()`). The deferred-microtask design means a persisted Explorer that is re-attached synchronously during session restore is always found by the guard (`findExplorer()` returns it), so no duplicate is created. If the panel editor has no file path (e.g., a new unsaved file), the Explorer is not created.

### Navigation pattern

Board-specific opens are owned by [`BoardPageRouter`](../../../src/renderer/api/boards/board-page-router.ts), registered when `PagesModel` is constructed. `PagesLifecycleModel` exposes a generic open-interceptor list; before ordinary `openFile()` deduplication and before `PageNavigator`, it gives interceptors the request. An interceptor can take the request or continue with rewritten options. The router uses this hook for single-instance routing on both open and navigate requests, preserving the established ordering and keeping board rules out of the lifecycle.

For a board whose normalized manifest declares `singleInstance: true`, matching claimed file names (when `singleInstanceMasks` is present) route to one page per renderer window. A matching existing page receives the source URL and optional transient session handle through the board-owned `OPEN_CONTEXT_TRAIT`; the incoming pipe is disposed and navigation does not replace the page selected by the caller. The router also owns bundled-board page creation, capability-handler pages, board Run pages and board-specific page queries. Other requests continue through the normal page lifecycle.

In `navigatePageTo()` ([`PageNavigator.ts`](../../../src/renderer/api/pages/PageNavigator.ts)):

```
1. page = findPage(pageId); ticket = page.leave.begin()  // before the first await; then the open interceptors
2. await page.restore.ready                              // runNavigation
3. same file with revealLine / highlightText?            // short-circuit: switch to Monaco, reveal
4. leaveThen(page, ..., reuse)                           // ask about unsaved changes unless survivesNavigation;
                                                         // reusableEditor: navigation singleton, else an editor
                                                         // already open for this file (short-circuits, see below)
5. buildEditor (with sourceLink; selects the preview editor; a missing file gives a toast and an empty text page)
6. leaveThen(page, ..., attach)                          // ask again if the document changed, then markSource,
                                                         // history capture, page.setMainEditor, registerOpenSession
7. commitHistory
8. finishNavigation                                      // onShow / onFocus / saveState
```

**Overlapping navigations.** The navigation requested last wins. [`PageLeave`](../../../src/renderer/api/pages/PageLeave.ts)
(`page.leave`) gives each navigation a ticket with an `AbortSignal` at the moment it is requested, before the interceptors
and, for Back and Forward, before the source checks. A newer ticket, or `removePage` (close, move to another window),
aborts it: the older navigation disposes what it built, reports nothing, adds no history entry and resolves `false`.
After the build the save question is asked again when the main editor is another one or has edits newer than the answer
(`EditorModel.unsavedStamp()`), and there is no `await` between that check and `setMainEditor`. A page has one open
question per document: every single-editor question on a page goes through `page.leave.ask()`.

**Step 2 — save-prompt gate.** `confirmRelease()` prompts to save unsaved changes, but it fires *before* the page knows whether the old editor will actually be released. An editor that demotes to a sidebar panel instead of being disposed (see Step 6) is not losing anything, so prompting would be spurious. The optional `survivesNavigation(sourceLink)` hook lets the old editor declare it will stay on the page; when it returns `true`, the prompt is skipped. The base implementation returns `false` (prompt as before). `LinkEditor` returns `true` when the editor is modified (a dirty collection survives *any* navigation so unsaved work is never lost) or when the incoming `sourceLink.sourceId` identifies one of its own panel clicks — the same `modified || own-source` predicate that drives its `beforeNavigateAway` / `onMainEditorChanged` panel-survival decision, keeping the gate and the survival outcome consistent. The save prompt still fires on a genuine close, which routes through `confirmRelease()` on a separate path.

**Step 3 — navigation-singleton reuse.** A Pattern B editor that survives navigation (`GitTreeEditorModel` and `MnemeRootEditorModel`) is a **per-page singleton**: navigating *back* to it must reuse the surviving instance, not build a second one (duplicates would pile up as redundant surviving panels). Two optional `EditorModel` hooks express this:

- `matchesNavigationTarget?(target, filePath)` — the editor returns `true` when a navigation request names the same logical resource it already represents. `GitTreeEditorModel` matches a `git-tree` target whose decoded `repoRoot` equals its own; `MnemeRootEditorModel` matches a `mneme-root` target whose root folder equals its own (so a *different* Mneme root opens a second instance + panel).
- `onNavigationReuse?()` — called after the reused instance is promoted back to main, so it can refresh data that may have gone stale. `GitTreeEditorModel` calls `refresh()`.

`navigatePageTo()` (`reusableEditor`) scans `page.editors` for a `matchesNavigationTarget` hit *before* creating an editor. On a hit it promotes that instance with `setMainEditor` (or just refreshes if it is already main) and returns — no duplicate is created. The hooks are generic; any future survivable singleton editor can opt in without touching the page layer.

A third optional hook, `revealFragment?(fragment)`, follows the same shape for in-document anchors. When the opening link carried a `#fragment` (extracted by the Layer 1 parsers — see [content-pipeline.md](../content-pipeline.md)), `navigatePageTo()` and `openFile()` call it on the editor they land on. Unlike the other navigation hints it is applied on **every** exit of both methods, reuse short-circuits included, because an anchor link into an already-open document is still a jump request. `MarkdownEditor` implements it by queueing an `anchor` event on its `ComponentQueue`, which buffers until the view mounts, so the call is safe before the body exists.

**Step 4 — already-open-file reuse.** Independent of the singleton hooks, the page may already hold an editor whose backing file *is* the navigation target — most commonly a modified editor that survived an earlier navigation and now lingers as a sidebar panel (e.g. a dirty `LinkEditor`). Re-selecting that file (an Explorer click on the same path) should restore that very instance, with its unsaved edits and panels, not spawn a second one beside it. `PageModel.findEditorByFilePath(filePath)` finds such an editor — unwrapping text-bearing editors to their content host, where `filePath` lives, so it matches the same property `mainEditor` exposes. `navigatePageTo()` promotes the match back to main with `setMainEditor` and returns; an explicit content-host `target` must still match the existing editor's `editorId`, so "open this file in a different view" is never hijacked. The unused incoming pipe is disposed.

Page lookup compares local-file identities after path normalization, so file URLs and native paths,
slash differences, and drive-letter case do not create duplicate pages. If a navigation request also
contains `revealLine` or `highlightText` and the target is already the main editor's file, the
navigator reuses that editor and applies the requested reveal. It promotes the page to Monaco first
when necessary; it does not rebuild an already-open text model just to reveal a location. The same
behavior is used by `openFile()` and link opens, including board `openRawLink` requests.

Board Run pages use a separate transient ownership path. A board opens a Browser page with
`openRawLink(url, { editor: "browser-view", reuseKey })`; ownership is keyed by the normalized
board root and the board's reuse key, so requests cannot select a user's Browser page or another
board's Run page. A session-only or routed board page gets no Run page: its link takes the ordinary
open pipeline. Ownership is runtime-only and disappears when the page closes or the app restarts.
`BoardPageRouter` creates a fresh Browser page on first use, then navigates that page when the URL
changes or hard-reloads it when the active Browser tab already shows the requested URL. URL
comparison normalizes scheme and host case, and local file URL path case; web URL path and query
case remain significant. Ordinary `openUrlInBrowserTab()` searches skip board-owned Run pages.

**Step 6** — `page.setMainEditor(newEditor)` is the high-level editor swap method on PageModel. The whole swap is in [the navigation flow](../secondary-views/mechanism.md#navigation-flow); the rule that matters here:
- Checks survival: a panel contributor (`contributesPanels()`) demotes to the sidebar; a `keepAliveOnNavigation()` editor stays attached with **no view at all** — an invisible ownership handle. The one current keep-alive editor is a **busy Board**: its spawned processes outlive its iframe, so the model stays on the page to tie their lifetime to the page (page close disposes it, which reaps the jobs). Re-navigating to the same board promotes the surviving handle back to main via the `matchesNavigationTarget` singleton reuse (Step 3). `movePageOut` disposes keep-alive editor models, while main's page-owner hand-off preserves the owner's jobs and resumable sessions until the target confirms the restored page. Session restore drops a persisted non-main board descriptor entirely (busy is transient; its processes died with the app), so no zombie handle survives a restart.

**Note:** The raw `mainEditor` setter (without lifecycle) is for low-level construction such as session restore. `setMainEditor()` is the high-level method for navigation.

**Step 8 — navigation does not steal sidebar focus.** All three exits of `navigatePageTo()` send `onShow` unconditionally but gate `onFocus` on `!isFocusInSidebar()` ([`core/utils/focus-utils.ts`](../../../src/renderer/core/utils/focus-utils.ts) — true when `document.activeElement` is inside the secondary-views container). Rationale: `onFocus` drives editor autofocus (the native `TextChromeView` refocuses the page root + `model.focus()`), which is wanted on page *activation* — tab switch, new page — but not on *navigation* driven from a sidebar panel (an Explorer tree click), where the user is still working in the panel (e.g. walking the tree with the keyboard). Activation paths (`showPage`, page-close fallback, the new-tab `openFile` flow) send `onFocus` unconditionally, so keyboard-driven tab switches focus the editor even when the sidebar held focus. Editors with mount-time autofocus (Monaco, Grid) apply the same `isFocusInSidebar()` guard, since a fresh mount happens on navigation too.

**`beforeNavigateAway(newEditor)`** lets the old editor inspect `newEditor.sourceLink` to decide whether to keep itself as a secondary view. The base implementation clears `secondaryView`. Subclasses like ArchiveEditorModel override to check `newEditor.sourceLink?.sourceId === this.id`.

**`notifyMainEditorChanged()`** calls `onMainEditorChanged(newMainEditor)` on each secondary view. Each editor reacts independently: ExplorerEditor clears selection if the new editor wasn't opened from Explorer, ArchiveEditorModel checks if the new main editor was opened from its archive — if not, it clears `secondaryView` and is cleaned up.

### Page-wide navigation history

`PageModel.history` is a `PageHistory` shared across editor swaps, so each tab remembers its own
navigation destinations regardless of which editor opened them. New in-place page navigations
capture the current addressable editor on Back; a successful replay transfers the departing editor
to the opposite stack. A committed new navigation clears Forward. Each stack holds at most 50 entries,
ordered oldest first, with the next destination at the end. Untitled content without a file path or
source URL cannot be captured.

`PageHistory` persists `historyBack` and `historyForward` in the page descriptor, so stacks survive
session restore and page transfer. Descriptor migration converts the earlier Markdown-only
`navBack` entries to the new Back stack. Entries retain a source-link descriptor internally so the
original editor and content pipe can be reconstructed; the script-facing `page.history.entries`
projection exposes only `title`, `filePath`, and `target`.

Each editor toolbar places Back and Forward immediately after its File Explorer button. The buttons
show the next destination in their tooltip and disable when that direction is empty; they are hidden
for Browser pages. Alt+Left/Right and physical mouse buttons 4/5 invoke the same page-history
actions for the active non-Browser page. A right-pinned page popover remains part of the active
work page. Browser webview navigation keeps its independent history and controls.

`page.history` and `pages[i].history` expose `canGoBack`, `canGoForward`, both projected stacks,
and `back()` / `forward()`. The methods resolve `true` only when a move commits, `false` for a
normal no-op, and reject on an actual failure. Replay failures are reported once to the user before
the rejection reaches script callers; toolbar and gesture callers handle the rejection without a
second notification. The Markdown script facade's `navigateBack()` is an old alias of `page.history.back()` that
discards the boolean result.

### Markdown in-page navigation

The Markdown ("Preview") view navigates within the current page when the user clicks a link to a local Markdown file, and scrolls to `#fragment` anchors.

- **Interception.** `MarkdownBodyView` installs a capture-phase native click listener on its scroll container. A plain left-click on an anchor whose resolved href is a local markdown file — detected by `isLocalMarkdownHref` (`src/renderer/editors/markdown/markdown-nav.ts`: a `file://` URL ending in `.md`/`.markdown`, fragment ignored for the extension test) — is intercepted and dispatches `openRawLink` with `pageId` set (so the pipeline navigates this page in place rather than opening a new tab) and `target: "md-view"` (so the target stays in the rendered Preview). A **same-document** link (a bare `#fragment`) is intercepted too, but only scrolls — it is not a document change, so no link event is dispatched. Every other link — non-markdown files, `http(s)`, images, `mailto:` — is left untouched and keeps its normal behavior. Page-wide history is captured by the ordinary page-navigation path.
- **Anchors.** A cross-document anchor arrives as the `fragment` navigation hint and reaches the editor through `revealFragment`, which queues an `anchor` event on the editor's `ComponentQueue`; a same-document one is handled directly by the click interceptor. `MarkdownBodyView` retries the queued scroll command over a short `requestAnimationFrame` ladder while its `MarkdownBlockView` is rendering. Heading ids come from the `rehypeHeadingIds` plugin (sibling of `rehypeHighlight`), which slugs heading text GitHub-style (letters, marks and numbers of any script) and disambiguates duplicates with `-1`, `-2`; author-supplied ids arriving as raw HTML are never overwritten.

Anchor resolution is deliberately tolerant, trying four passes in order: the exact id, a case-insensitive id, the slug of the fragment against the slug of each heading's text, then the old ASCII-only slugs (`data-legacy-anchor`), so links written for them keep working. The third pass is what absorbs the difference between anchor dialects — Azure DevOps writes `#rtb.rul.2` for a heading GitHub would slug as `rtbrul2` — since slugifying both sides makes them meet. All queries are scoped to the block's root element rather than `document`, because several Markdown views can be mounted at once and the Minimap additionally clones the rendered content, so ids are not unique document-wide. A fragment that matches nothing leaves the document at the top with no error.

Two timing details matter. The scroll is **synchronous and instant** (not the smooth, microtask-deferred scroll the search uses), because an anchor is a starting position rather than a movement, and because the caller needs the resulting `scrollTop` immediately. `MarkdownBodyView` records that value into its scroll-restore projection: every navigation sends `onFocus` right after `revealFragment`, and the view's scroll-restore would otherwise snap the reader straight back to the top. Since the queued event can also arrive before the native block has committed its DOM, a failed lookup is retried over a short `requestAnimationFrame` ladder before giving up silently.

---

The About guide pane reuses `MarkdownBodyView` through the narrower `MarkdownBodyModel` host
interface, with guide contents supplied by the shared renderer `GuideIndex`. The standalone body
factory and `MarkdownSearchState` keep the same search transitions as the full Markdown editor. It
is not a `PageModel` or `MarkdownEditor`; its Back action is the guide-browser history, while
**Open in tab** sends the guide's `persephone-guide://` identity through the ordinary Markdown
content pipeline.

The sidebar panels of a page (`panelEditors`, registration, survival, persistence) are on
[Secondary Editor System](../secondary-views.md).
