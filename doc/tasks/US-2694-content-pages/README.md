# US-2694: Content pages: Markdown, pictures, diagrams, log, Mneme

Part of [EPIC-294](../../epics/EPIC-294.md). In persephone-ui-kit (commit `b0cf88f`) and in Persephone. What changed in the kit is in its `CHANGELOG.md`.

## Goal

A link in a document leads where its author meant, a picture and a diagram keep their zoom while their text is written, and Persephone leaves alone what a component has handled itself.

## What was done

| Finding | Cause | Repair |
|---|---|---|
| **CONT-R1, B1, B2** | The menu and the zoom of the application came also when a component had handled the event with `preventDefault()`. | `GlobalEventService` looks at `defaultPrevented`. `showGridContextMenu` needs no `stopPropagation()` any more; without items it still shows "Inspect". |
| **KADV-B1, CONT-B3** | GitHub leaves a hyphen for the space beside an emoji. | Kit: hyphens at the ends don't count, on both sides. The same in `scrollToOldAnchor` of `MarkdownView`. |
| **KADV-B3, B4, B5** | Anchors called "links" or "title" were dropped; `[text]()` led to the page itself; a footnote needed an empty line before it. | Kit. |
| **KADV-B6, CONT-B8** | Front matter had to begin with a simple key. | Kit: comments, empty lines, quoted and dotted keys may come first. |
| **KADV-B9** | `MarkdownView` asked `onLink` before it looked for `#`. | The other way round; a link to a missing heading does nothing, everywhere. |
| **KADV-B11** | Names of elements were lost. | `find-match-counter` is back; the kit's "Copy" button has the name `copy`. `md-block-actions` is gone on purpose, the bar has the class `pk-markdown-buttons`. |
| **CONT-B11** | A heading in a closed section can't be scrolled to. | Kit: the section opens. Old links (`#rsum` for "Résumé") too. |
| **KADV-R1** | The minimap copied `data-name`, so a page had each name twice. | Kit: `leaveOut`; `MarkdownBodyView` gives `data-name`. |
| **KADV-R2, CONT-R3** | Another resolver of addresses drew the whole document again. | Kit: only the parts with other addresses. Nothing to do here. |
| **KADV-R3** | An error in reading a text took its page away. | Kit: the text is shown as it is written. |
| **CONT-B4** | Each new drawing emptied `svgUrl`, and with it went the viewport. | The last diagram stays in the state while the next one is made; `MermaidEditor.svgUrl` is that of the present text, for buttons, export and scripts. `MermaidBodyView` has one viewport for its life, hidden while there is an error. |
| **CONT-B7, KADV-B10** | A broken SVG in between lost the zoom. | Kit. |
| **CONT-B6** | The browser sends `copy` to the selected text, not to the picture. | Kit: the viewport takes Ctrl+C itself. |
| **CONT-B10** | The facade named five buttons that don't exist. | `annotation-tool-pencil` and so on, as the buttons are called. |
| **CONT-B5** | The search field of a Mneme root was disabled while it searched, and lost the focus. | It is read-only meanwhile. Enter doesn't start a second search. |
| **CONT-B9** | The height of the result lived in the view of one tool. | `ToolsPanelView` keeps it. A double click on the splitter still gives 30 %. |
| **CONT-R2** | Views had code for another model that couldn't work. | The Markdown, SVG and Mermaid views have one model for their life. |

## How it was tried

In an application of its own (profile `dev`), with invented files, real clicks, keys and wheel:

- **Markdown:** links to headings with an emoji before and behind, to `links`, into a closed section, an old link, one without an address, one to a missing heading (no new page); front matter with a comment, a footnote; right click on a link and on text.
- **A document in a repository** with a link and an image that begin with `/`, a diagram and code: diagram and code are drawn once.
- **Pictures:** Ctrl and wheel zoom only the picture, on a Markdown page still the application. Dragging with the right button ends without a menu, a right click opens it.
- **Ctrl+C** with a text selected elsewhere, on a picture, an SVG and a diagram: one PNG each. The call to the clipboard was caught before it left the window.
- **SVG and Mermaid page:** zoomed, then a new text, a broken one, a right one: zoom and place stay. While a diagram is made its buttons are disabled, and the error of a broken one is shown. The light mode button keeps the zoom too.
- **Menus:** on a cell, a header and the empty part of a grid, a table in the log, the empty part of the Explorer, a page tab, an open menu.
- **MCP Inspector** with an invented server: links in its instructions; the height of the result over two tools, by dragging and by double clicks.
- **Mneme root:** the field, with a search that was only pretended (no Mneme ran); what is typed after it arrives.
- **Image page:** `highlight` finds the drawing tools by their new names.

**Not tried:** a search in a running Mneme, a touchpad, drawing on a picture while zooming, Linux. No UI test was run or written, as decided in EPIC-293.

## Files

- `src/renderer/api/`: `internal/GlobalEventService.ts`, `dialogs/grid-context-menu.ts`
- `src/renderer/editors/markdown/`: `MarkdownView.ts`, `MarkdownBodyView.ts`, `MarkdownEditorView.ts`
- `src/renderer/editors/mermaid/`: `MermaidEditor.ts`, `MermaidBodyView.ts`, `MermaidEditorView.ts`
- `src/renderer/editors/`: `svg/SvgBodyView.ts`, `shared/ImageActionsToolbarView.ts`, `mneme-root/MnemeRootEditorView.ts`, `mcp-inspector/ToolsPanel.ts`
- `src/renderer/scripting/api-wrapper/`: `ImageEditorFacade.ts`, `MermaidEditorFacade.ts`
- `ui-kit` at `b0cf88f`
