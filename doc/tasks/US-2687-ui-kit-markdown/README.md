# US-2687: Markdown, search, minimap and image viewport, from persephone-ui-kit

Epic: [EPIC-293](../../epics/EPIC-293.md). Status: implemented, not reviewed.

## Goal

Markdown is shown by the kit's `MarkdownViewer`, found in with its `FindBar` and overlooked with its `Minimap`; pictures are shown by its `ImageViewport`. Persephone's own
Markdown pipeline (`remark`, `rehype`, a DOM writer), `uikit/Minimap` and `uikit/ImageViewport` are gone.

## What became of each

| Where | Now |
|-------|-----|
| `MarkdownBlockView` with its helpers | `MarkdownView`, which extends the kit's viewer and adds what is Persephone's: `markdown-links.ts` (relative links, wiki root, what content from elsewhere may load) and `markdown-blocks.ts` (diagrams, "Open in …", copying, Monaco's colours for languages the kit doesn't know) |
| Markdown page, guides on the About page | `MarkdownBodyView`: `MarkdownView`, `FindBar`, `Minimap`. What the model wants goes through one queue of events; the state of the search is in the find bar, not in the model |
| Log, MCP Inspector, Mneme results | `MarkdownView`. Mneme marks the words of the search itself (`word-marks.ts`) |
| Mermaid in a text and in the log | one `MermaidDiagramView`, given to the viewer as its block `mermaid` |
| Image, SVG, Mermaid page | `ImageViewport` directly |
| Find bar of the browser | `FindBarView` stays, because the web page searches itself, but it is drawn with the kit's classes |

`uikit/kit-markdown.ts` exports the viewer with its stylesheet and its texts. New dependencies: `marked`, `dompurify`, `highlight.js`; gone: `remark-rehype`, `rehype-raw`,
`rehype-sanitize`, `property-information` (`unified`, `remark-parse` and `remark-gfm` stay for translating a text).

Added to the kit for this: `FindBar` has `find(text)`, `text`, `count`, `place` and classes for its buttons, and Ctrl+F works on any keyboard (`isCtrlKey` in `core`); the viewer
exports `knowsLanguage`, and a button of a block can have a `name`.

## Behaviour that changed

- **Search:** the words are found together, as they were typed, and in code too. Before, each word was marked by itself, and nothing in code. A closed find bar keeps its text.
- **Compact** is the look of the board Agent Chat.
- Styles in a text may change colours and sizes, but not move something to another place; `srcset` is not used; a heading has `data-anchor` instead of an `id`.
- An image that may not be loaded is a link, or its text.
- Only what is different in a new version of a text is drawn: diagrams and opened sections stay. After a change of the theme only the diagrams are drawn anew.
- Pictures: buttons for zooming; double click goes between "all of it" and the actual size; the arrow keys move; a small SVG is enlarged. An SVG or a diagram keeps its zoom while its text is edited.
- A right click on a picture opens the menu again, when nothing was dragged.

## Checks

- `npm run typecheck`, the strict gate, import cycles, describe tables, ESLint for the changed files; the tests of the kit.
- Tried in the running application: a long document with front matter, table, tasks, footnote, code in several languages, both ways to write a diagram, a broken diagram, images, nested sections and a script that must
  not run; links to headings, to another document and its heading, back; search by keys and by script, on a Ukrainian layout; compact; opening all sections; the menu of a link; a table in the grid;
  a change of the text and of the theme; image page with zoom and drawing; SVG; Mermaid; log; a guide; MCP Inspector; find bar of the browser; the themes Persephone and Persephone Light.
- Not tried: Mneme with a running server (its marks were tried on another page), a document from the web or from a Tor page, an Azure DevOps wiki, marks beyond the edge of a picture, a production build, Linux.
