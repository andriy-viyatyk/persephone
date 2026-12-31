> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# Review: editors that show content (CONT)

Read at Persephone `99d8b7d8f` + staged/unstaged files, kit `e3a5a82` (submodule and kit repository are the same commit). Old code: `50fe39f56`.
"Reproduced" here means: the real kit source, bundled and run in a headless Chrome 159 of my own (scripts in `cont/h/`), not in Persephone.

## 1. Verdict

The area is in good shape. The Markdown rewrite is much smaller than the old pipeline, and link resolving, the origin rules, disposal and the update of a changed text are right.
I found no lost data, no crash and no security hole. The worst problem is at the border between the kit and Persephone's document-wide handlers: the kit says "I have handled this" with
`preventDefault()`, but `GlobalEventService` does not look at it. So Ctrl+wheel (and a pinch on a touchpad) over a picture zooms the whole application too, and panning with the right button ends with a menu.
Next to it: links to GitHub headings that begin with an emoji no longer work, and the Mermaid page cannot keep its zoom, although the task document says so.

## 2. Bugs

### CONT-B1: Ctrl+wheel or a touchpad pinch over a picture zooms the picture and the whole application
- Severity: Medium. Certainty: Reproduced for the event (it reaches `document` with `defaultPrevented = true`, the picture zooms); the handler in Persephone is Traced.
- Where: `C:\projects\persephone\src\renderer\api\internal\GlobalEventService.ts` `handleWheel` (`if (e.ctrlKey) { … api.zoom(delta) }`); kit `packages/advanced/src/components/image-viewport/ImageViewport.ts` `onWheel`.
- Cause: the old `ImageViewportView.onWheel` called `preventDefault()` and `stopPropagation()`. The kit only prevents the default. `handleWheel` listens on `document` and does not check `defaultPrevented`.
- How to see it: open a picture, an SVG or a Mermaid page, hold Ctrl and turn the wheel (or pinch on a touchpad, which Chromium sends as Ctrl+wheel). On the image page Ctrl is also the key for drawing, so it happens while drawing.
- Fix: `GlobalEventService.handleWheel`: `if (!e.ctrlKey || e.defaultPrevented) return;`. Not in the kit: `preventDefault` is the right signal of a library.

### CONT-B2: Panning a picture with the right button ends with a menu ("Inspect")
- Severity: Medium. Certainty: Reproduced for the event (`contextmenu` arrives at `document`, already prevented); the way to the menu is Traced (`handleContextMenu` → `showAppPopupMenu(…, [])` → `addDefaultMenus` adds "Inspect" → the menu is shown).
- Where: `GlobalEventService.ts` `handleContextMenu`; kit `ImageViewport.ts`, the `contextmenu` listener in `onMount` (`hasPanned && button === 2`).
- Cause: same as B1. The old view called `stopPropagation()`. US-2687 wants the menu only "when nothing was dragged"; the check in the kit has no effect in Persephone.
- Same cause elsewhere: kit `Menu.ts:85` prevents `contextmenu` on an open menu, so a right click on a menu item asks for the application's menu, which replaces the open one. `showGridContextMenu` already has a `stopPropagation()` with a comment about exactly this.
- How to see it: open a picture larger than the page, zoom in, drag with the right button, let go.
- Fix: first line of `handleContextMenu`: `if (e.defaultPrevented) return;`. I found no code in Persephone that prevents the event and still expects the menu; views fill `contextMenuEvent` without preventing.

### CONT-B3: A link to a heading that begins or ends with an emoji does nothing (`[Getting started](#-getting-started)`)
- Severity: Medium (very common in READMEs from GitHub). Certainty: Reproduced (kit: `scrollToAnchor("#-getting-started")` is `false`; `oldSlug` of Persephone run in Node: no match either).
- Where: kit `packages/markdown-viewer/src/anchors.ts` `slugOf` / `findAnchor`; `C:\projects\persephone\src\renderer\editors\markdown\MarkdownView.ts` `scrollToOldAnchor`.
- Cause: GitHub makes `-getting-started` of "🚀 Getting started". The old `slugifyHeading` removed hyphens at both ends (`.replace(/^-+|-+$/g, "")`) and was used on both sides, so the link was found. `slugOf` only trims
  spaces, before it makes hyphens. `scrollToOldAnchor` strips the heading but not the wanted name. `#whats-new-` for "What's new 🎉" fails in the same way.
- Also lost: the comparison in NFC (a heading written with combining accents). Rare; the same line fixes it.
- How to see it: a file with `## 🚀 Getting started` and the link `[x](#-getting-started)`; click it. The same for `page.editor.revealFragment` and a link from another document.
- Fix: in the kit, third step of `findAnchor`: compare both sides without hyphens at their ends and with `normalize("NFC")`. Then also strip `wanted` in `scrollToOldAnchor`, or it can go for non-ASCII headings only.

### CONT-B4: The Mermaid page loses zoom and place at every change of the text, look, layout or light mode
- Severity: Medium (US-2687 lists "an SVG or a diagram keeps its zoom while its text is edited"; for the Mermaid page this can never happen; the old page didn't either). Certainty: Traced.
- Where: `C:\projects\persephone\src\renderer\editors\mermaid\MermaidEditor.ts` `renderDebounced` and `renderImmediately` (`s.svgUrl = ""`); `MermaidBodyView.ts` `applyProjection`.
- Cause: each new render first empties `svgUrl`. `applyProjection` then has the content key `"loading"`, and `contentSwap` disposes the viewport. The next picture gets a new viewport, so `keepView: true` is never used.
  For the same reason the overlay with the spinner (`loading && !!svgUrl`) is never shown.
- How to see it: open a `.mmd`, zoom in, let a script or an agent change `page.content`, or press the light mode button.
- Fix: in `MermaidEditor` leave `svgUrl` as it is while `loading` is true and empty it only on an error or when the page is routed. Before that check the readers of `svgUrl` (`renderForAction`, line 329, and the disabled rule of the toolbar
  buttons in `ImageActionsToolbarView`): they take a filled `svgUrl` for "up to date", so they need `!loading` too, or Copy would copy the old diagram.

### CONT-B5: After each search in the Mneme root page the search field has lost the focus
- Severity: Medium for keyboard users. Certainty: Reproduced for the field (disable and enable a focused kit `Textarea`: focus gone; the old way with `tabindex="-1"` kept it); the caller is Traced.
- Where: `C:\projects\persephone\src\renderer\editors\mneme-root\MnemeRootEditorView.ts` `queryProps` (`disabled = resolving || searching`); kit `packages/core/src/components/textarea/Textarea.ts` `showState` (removes `tabindex` when disabled).
- How to see it: type a query, Enter, wait for the results, go on typing: nothing arrives.
- Fix: in `queryProps` use `readOnly` instead of `disabled` while `searching` (the kit keeps `tabindex` then), and `disabled` only while `resolving`. Not checked in a running Mneme.

### CONT-B6: Ctrl+C on a picture copies an old text selection instead of the picture
- Severity: Low. Certainty: Reproduced (a paragraph selected, then a click on the picture: the `copy` event goes to the paragraph; `onCopy` is not called). Without a selection, or when the selected text is in a hidden page, it works.
- Where: kit `ImageViewport.ts`, `this.listen(root, "copy", …)`.
- Cause: Chromium sends `copy` to the element with the selection, not to the one with the focus, and a click on `user-select: none` does not clear a selection. The old view listened to `keydown`, which goes to the focus.
- How to see it: two grouped pages, a Markdown page and a picture. Select a word in the text, click on the picture, Ctrl+C, paste.
- Fix (kit): clear the selection outside of the viewport when it gets the focus by a press (`getSelection()?.removeAllRanges()` in `pan`), or take Ctrl+C in `onKeyDown` with `isCtrlKey(event, "c")`.

### CONT-B7: An SVG loses its zoom when one version of its text in between is broken
- Severity: Low. Certainty: Reproduced (zoom 6 → valid change: 6 → broken text: state "failed" → valid text again: 1.92, fitted).
- Where: kit `ImageViewport.ts` `onFailed` / `setState` (`picture = undefined`, `fitted = true`); used by `src/renderer/editors/svg/SvgBodyView.ts`.
- Fix (kit): with `keepView`, remember size, zoom and place when loading fails, and use them for the next picture that loads.

### CONT-B8: Front matter that begins with a comment or a quoted key is shown as a big heading
- Severity: Low. Certainty: Reproduced (`---\n# made by a tool\ntitle: A\n---` becomes `<hr><h1>…</h1><h2>title: A</h2>`).
- Where: kit `packages/markdown-viewer/src/toHtml.ts` `FRONT_MATTER` (the first line has to be `[\w-]+:`).
- Cause: the old rule took everything between the two `---` when it was not empty. The new one is stricter, so that a text between two rules isn't taken for data.
- Fix (kit): also allow comment lines, empty lines and `"key":` / `'key':` before the first key.

### CONT-B9: MCP Inspector: the height of the result is forgotten when another tool is chosen
- Severity: Low. Certainty: Traced.
- Where: `C:\projects\persephone\src\renderer\editors\mcp-inspector\ToolsPanel.ts`, class `ToolsDetailView`: `new Splitter({ size: "30%" … })`.
- Cause: the old `ToolsPanelView` kept `resultHeight` and gave it to each new detail view. The detail view is made anew for each tool (`key = tool:<name>`), and the size now lives only in its splitter.
- How to see it: make the result area large, call a tool, select the next tool: it is 30% again.
- Fix: keep the size in `ToolsPanelView`, give it to the detail view, and store it in the splitter's `onChange` and in `toggleResult`.

### CONT-B10: Five documented elements of the image editor don't exist (older than the migration)
- Severity: Low. Certainty: Traced; the same in `50fe39f56`.
- Where: `C:\projects\persephone\src\renderer\scripting\api-wrapper\ImageEditorFacade.ts:17` says `annotation-pencil`, `-line`, `-arrow`, `-rectangle`, `-highlighter`; `ImageAnnotationPanelView.ts` names the buttons `annotation-tool-<tool>`.
- How to see it: `page.editor.highlight("annotation-pencil")` finds nothing. `annotation-undo`, `-clear`, `-pin`, colours and widths are right.
- Fix: in the facade use `annotation-tool-${name}` for the five tools.

### CONT-B11: A link to a heading inside a closed section does nothing
- Severity: Low; the old view was the same. Certainty: Reproduced (`scrollToAnchor` returns `true`, the `<details>` stays closed, nothing scrolls).
- Where: kit `MarkdownViewer.scrollToAnchor`. The kit's find bar does open the sections (`reveal.ts`), so the two behave differently.
- Fix (kit): open all `<details>` around the place before scrolling.

## 3. Refactoring

### CONT-R1: One rule for what `document` does as a last resort
- Where: `src/renderer/api/internal/GlobalEventService.ts`.
- Problem: `handlePastedImage` respects `defaultPrevented`, `handleWheel` and `handleContextMenu` don't. With the old components everybody added a `stopPropagation()`; the kit cannot know that it has to.
- Proposal: all fallbacks begin with `if (event.defaultPrevented) return;`, and the reason stands once at the class. Then the `stopPropagation()` in `showGridContextMenu` is no longer needed. This fixes B1 and B2.
- Worth: P1. Size: S.

### CONT-R2: Views that pretend to take another model
- Where: `src/renderer/editors/svg/SvgBodyView.ts` `onUpdate`; `src/renderer/editors/markdown/MarkdownEditorView.ts`.
- Problem: `SvgBodyView.onUpdate` compares `model` with `this.props.model`, but `VanillaView.update` has already stored the new props, so the check can never throw. In `MarkdownEditorView` the toolbar can change its model, while the body is bound to the first one
  for ever and gets no update, so another model would show a wrong text without an error.
- Proposal: the model is fixed for the life of the view, as `ImageView` and `VideoView` do it: a field, and an error for another one. Remove `bindState` / `stateSubscription` from the toolbar.
- Worth: P3. Size: S.

### CONT-R3: Every document in a repository is drawn twice when it opens
- Where: `src/renderer/editors/markdown/MarkdownView.ts` `findWikiRoot` and `resolverFor`.
- Problem: when the root of the repository is known, a new resolver is made, and with a new resolver the viewer draws everything from the beginning (all diagrams too). The old code did the same. Measured in the kit: 850 ms more for a text of 480 KB with 41,000 elements; not felt with a normal one.
- Proposal: only when the text has a link or an image that begins with `/`: let the resolver note whether it was asked for one, and make a new one only then.
- Worth: P3. Size: S.

### CONT-R4: F3 in a long document
- Where: kit `FindBar.step` → `goTo` → `showPlace` / `reveal`.
- Problem: one step costs about as much as the document is large: 22 ms at 46 KB, 120 to 270 ms at 470 KB, with the minimap up to 470 ms, independent of the number of hits. Holding F3 feels slow there. I did not find out which call forces it; the single operations alone (highlight, scrolling,
  reading rectangles) were not measurable.
- Proposal: profile it once in the kit's story with a large text.
- Worth: P3. Size: S to find, M at most to fix.

## 4. Checked and fine

- **Markdown page:** `MarkdownView`, `MarkdownBodyView`, `MarkdownBodyModel`, `MarkdownEditor`, its toolbar. Events that come before the view is there wait in the queue and are handled after everything is mounted. Scroll place on page focus, anchor with
  retries, compact, counting and opening sections. Disposal: `MarkdownView` ends its blocks, `MermaidDiagramView` its theme subscription, the find bar its highlights and observer. `detectGitRoot` that ends after dispose or after a change of the path is ignored.
- **Links and images:** `markdown-links.ts` against the old overrides and sanitizer, branch by branch. The rules for content from elsewhere and for routed content are the same; loading attributes such as `srcset` and `poster` are gone altogether; styles are an allow list now. Links open through the same pipeline
  with the right source session; middle button and Ctrl open a new tab; the menu of a link has the same items.
- **Blocks:** copying of code, table, image and diagram; "Open in …"; Monaco's colours for other languages; Azure DevOps `::: mermaid`; no diagrams for foreign content.
- **Changed text:** only what is different is drawn; sections and diagrams stay (read in `parts.ts`, tried by script). Costs: 480 KB first 0.8 s, a change 0.5 s, minimap 0.9 s.
- **Image page:** drawing against panning (`canPan`), tool panel beside the viewport, focus for Ctrl, hint, copy with marks; the viewport while it is hidden.
- **SVG and Mermaid page** but for B4 and B7, **Mermaid in the log**, **log**: Markdown, text, progress, MCP request, all dialog items.
- **MCP Inspector:** all panels, relative links of a resource, links of the server's instructions, transport and saved connections. **Mneme config** and **root** (marks are removed on dispose). **About** with tree, breadcrumbs and guide page.
- **HTML, video, compare, Monaco page** with transcript and translation, **script panel** with its splitter, `TextChromeView`, page toolbar and status bar as far as they changed, `FindBarView` of the browser.
- **Facades and types:** `MarkdownEditorFacade` (all members still work; `searchText`, `totalMatches` are right directly after `setSearchText` because the queue is synchronous while the view is there), element names of the
  SVG, Mermaid, HTML, video, MCP, Mneme, About and log facades against the new code; `assets/editor-types` equals `src/renderer/api/types`.
- **Boards:** the terminal board's new `popup-menu.js`, tab menu, shell menu.

Not done: nothing was looked at in a running Persephone; colours and layout were not judged; Linux; `GridOutputView` of the log, secondary views and `GridEditorFacade` belong to others; the inside of the Markdown viewer, `Minimap` and `FindBar` only as far as Persephone uses them.
