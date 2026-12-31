> Area report of the [review of 2026-12-31](../ui-kit-review-2026-12-31.md), written by one reviewer. The scripts it names were temporary and aren't in the repository.

# KADV: markdown-viewer, advanced, dates

Paths without a repository name are in `C:\projects\persephone-ui-kit\packages`; "Persephone:" is `C:\projects\persephone`.
The scripts I used are in `done\` and `b.test.ts` in this folder, their output in `out*.txt`.

## 1. Verdict

The three packages are in good shape. I found no High fault: the sanitizing of Markdown holds, no address gets past the rules that Persephone had, and the incremental
redraw is sound. `marked` reads Persephone's own documents as `remark` did: of 690 files without HTML, 685 have the same number of every kind of element. Four of the other 5 have table cells beyond the header, which neither version draws; the last one differs by one emphasis.
The worst problem is in links to headings: every link to a heading that begins or ends with an emoji (the usual table of contents of a GitHub README) no longer works, and it did before.
Second is the number field of the grid's filter, which reads "0,125" as 125. The rest is small. `dates` calculates correctly (leap days, edges of the year, daylight saving).

## 2. Bugs

### KADV-B1: Links to headings with an emoji do nothing
- Severity: Medium (lost behaviour). Certainty: Reproduced.
- Where: `markdown-viewer/src/anchors.ts:4-10` (`slugOf`) and `:24-34` (`findAnchor`); the fallback in Persephone: `src/renderer/editors/markdown/MarkdownView.ts:146-157` doesn't help.
- Cause: GitHub removes the emoji but keeps the space beside it, so "🚀 Features" is `#-features` and "Usage 🎉" is `#usage-`. The old `slugifyHeading` also removed hyphens at both ends, and it was used for
  the heading and for the link, so the two met. The new `slugOf` trims spaces only: the heading is `features`, the link stays `-features`, and all three ways of `findAnchor` fail. `scrollToOldAnchor` strips
  the heading but not the link, so it fails too. The old comparison also did `normalize("NFC")`, which is gone.
- How to see it: open a document with `[Features](#-features)` and `# 🚀 Features`, click on the link. The script: `scrollToAnchor("-features")` and `("usage-")` give `false`, `("features")` gives `true`.
- Fix: in `slugOf` add `.replace(/^-+|-+$/g, "")` at the end and `.normalize("NFC")`. `findAnchor` calls it for both sides already. A test with both emoji headings.

### KADV-B2: The number filter reads "0,125" as 125 and "0,500" as 500
- Severity: Medium (a wrong filter result for everybody who writes decimals with a comma). Certainty: Reproduced.
- Where: `advanced/src/numbers/calculate.ts:54` (`isOnlyThousands` in `toNumber`); used by `NumberRange`, and so by the range filter of the grid (`av-grid/src/view/ConditionFilter.ts`, `newRangePart`).
- Cause: one comma with three digits behind it is always taken for thousands. The decision "1,200 is one thousand two hundred, 0,5 is a half" is about numbers that can be read both ways. With a leading zero there is only one way:
  nobody writes thousands as "0,125". Also `-0,250` is -250, `00,123` is 123, and `0,001*1000` is 1000.
- How to see it: filter a number column, "Range", from `0,125`. After leaving the field it shows 125.
- Fix: the pattern of thousands must begin with 1 to 9: `^[1-9]\d{0,2}(…\d{3})+$`, in both places where it is written (lines 54 and 58); make one constant function of it. "0,125" and "-0,250" into the test.

### KADV-B3: Anchors that the author named "links", "images", "title" … are lost
- Severity: Low. Certainty: Reproduced.
- Where: `markdown-viewer/src/clean.ts:30-37`.
- Cause: DOMPurify's `SANITIZE_DOM` is on by default. It drops an `id` or `name` that is also a property of `document` or of a form: `links`, `images`, `title`, `body`, `forms`, `location`, `method`, `name` … `cleanNames` would make a harmless
  `data-anchor` of it, but gets nothing. Persephone kept them before (`clobber: []`).
- How to see it: `<a name="links"></a>` and `[Links](#links)`: the link does nothing. `<a name="ok">` works.
- Fix: `SANITIZE_DOM: false` in this call, with the reason: no id or name of the text gets into the page, `cleanNames` removes all of them.

### KADV-B4: `[text]()` opens the address of the application
- Severity: Low. Certainty: Reproduced for the viewer, Traced for the rest.
- Where: `markdown-viewer/src/clean.ts:73-84` (`cleanLink`) and `MarkdownViewer.ts:89-94` (`onClick`).
- Cause: an empty address passes `isLink` and gets `href=""` and `target="_blank"`. `onClick` returns at `if (!url)` without `preventDefault`, so the browser opens a new window with the page's own address. In Persephone `setWindowOpenHandler`
  (`src/main/windows/open-window.ts:160`) sends it as `eOpenUrl`, and `handleOpenUrl` opens it as a link. Unfinished links are normal in a draft.
- Fix: in `cleanLink` leave out `href` when the resolved address is empty (after trimming).

### KADV-B5: A footnote directly below its text isn't recognized
- Severity: Low (lost behaviour). Certainty: Reproduced.
- Where: `markdown-viewer/src/toHtml.ts:20-43`.
- Cause: the block extension has no `start`, so `marked` never ends a paragraph for it. `text[^1]\n[^1]: note` is shown as it is written. `remark-gfm` made a footnote of it, as GitHub does. With an empty line between them it works.
- Fix: give the extension `start(src)` that finds `\n {0,3}[^name]:`; check that the paragraph tokenizer of `marked` asks block extensions for it. Test for a paragraph and for a list item before it.

### KADV-B6: Front matter that begins with a comment or a quoted key becomes a heading
- Severity: Low (lost behaviour). Certainty: Reproduced.
- Where: `markdown-viewer/src/toHtml.ts:13` (`FRONT_MATTER`).
- Cause: the first line must now be `word:`. Before, any text between the two lines was front matter. `---\n# comment\ntitle: x\n---` now gives a line, a heading "comment" and a heading "title: x"; `"a": 1`, `a.b: 1` and an empty first line do the same.
- Fix: accept the block when any line of it (not only the first) looks like `key:`, with quotes and dots allowed, and allow comments and empty lines before it. A text between two rulers still isn't taken.

### KADV-B7: The date fields refuse 9999-12-31 and everything before 1900, with a wrong reason
- Severity: Low. Certainty: Reproduced for the mask, Traced for the filter.
- Where: `dates/src/components/date-input/dateMask.ts:16-25` (`dateIn`); `av-grid/src/view/DatesPart.ts:42-65` gives the field no `min` or `max`.
- Cause: without `min` and `max` only the years 1900 to 2100 are taken as typed. That is meant against typing errors, but the user of a grid filter meets real data: `9999-12-31` is the usual "no end" of a database. The field says
  "This isn't a complete date", which is wrong.
- How to see it: in a date column filter "From 9999-12-31": marked, "Apply" is disabled.
- Fix: in `DatesPart` pass the extent of the column, or `min: "0001-01-01", max: "9999-12-31"`, to the field (and only to it, so that the list of years stays short). In `dateIn`, say "too far away" as a problem of its own instead of "text".

### KADV-B8: After January 31 and February 28 the arrow key gives March 28
- Severity: Low (cosmetic). Certainty: Reproduced.
- Where: `dates/src/components/date-input/dateMask.ts:50-60`.
- Cause: the comment promises March 31 again, but `wantedDay` is only set when the user has changed the day himself. For a value that came from the page, the calendar or a paste it is 0, and the shortened day counts.
- Fix: in `settle`, when `wantedDay` is 0, take the present day before it is shortened.

### KADV-B9: MCP Inspector opens a browser tab for a link to a missing heading
- Severity: Low. Certainty: Traced.
- Where: Persephone: `src/renderer/editors/mcp-inspector/ServerInfoPanel.ts:62-65`, `src/renderer/editors/markdown/MarkdownView.ts:111-114`.
- Cause: `followLink` asks `source.onLink` first and looks for `#` afterwards. The panel's `onLink` calls `pages.openUrlInBrowserTab(href)` for everything, also for `#gone`, which is then a search for "#gone".
- Fix: in `MarkdownView.followLink` return for `#` before `source.onLink` is asked. No caller needs it.

### KADV-B10: An SVG loses zoom and place when its text is broken for a moment
- Severity: Low. Certainty: Traced.
- Where: `advanced/src/components/image-viewport/ImageViewport.ts:262-275` (`onFailed`, `setState`).
- Cause: `onFailed` forgets the picture and sets `fitted = true`, so the next good version is fitted, although `keepView` is on. The task document promises that an SVG keeps its zoom while its text is edited; while one types, it is broken with
  almost every tag. (Mermaid isn't affected: it only passes on finished pictures.)
- Fix: with `keepView`, keep the last size, zoom and place in `onFailed`, and use them as `before` in the next `onLoaded`.

### KADV-B11: Names of elements that are gone
- Severity: Low (lost `data-name`, in no document). Certainty: Traced.
- Where: Persephone: `src/renderer/editors/markdown/MarkdownBodyView.ts:19-24` (no `find-match-counter`, which the browser's bar still has); the "Copy" button had `md-block-copy` and its bar `md-block-actions`, now only
  `md-block-open` is set (`markdown-blocks.ts:45`).
- Fix: add `"find-match-counter": ".pk-find-bar-count"` to `FIND_BAR_PARTS`. In the kit give the copy button `name: "copy"` (`buttons.ts:42`), as every other button of a block can have a name, and document it; or say that both are gone on purpose.

## 3. Refactoring

### KADV-R1: The minimap copies `data-name` and `id`
- Where: `advanced/src/components/minimap/ElementCopy.ts:81-90, 183-186`.
- Problem: the copy leaves out `name` and `form`, but not `id` and `data-name`. The old minimap copied only what is in the scrolled element; the new one copies the element too. So `[data-name="markdown-scroll"]` and `[data-name="markdown"]` are now
  in every Markdown page twice, one of them small and `inert`. Whoever asks for all matches (agents, tests) gets the picture too, and in a page with ids each one is there twice.
- Proposal: a small option or a list of names to leave out, with `id` left out unless it is inside of an `<svg>` (gradients need it). `data-name` is Persephone's, so it is given by `MarkdownBodyView`.
- Worth: P2. Size: S.

### KADV-R2: A document in a git repository is always drawn twice
- Where: Persephone: `src/renderer/editors/markdown/MarkdownView.ts:96-107`.
- Problem: when the root is found, the resolver is another one, and the viewer throws everything away and draws it anew: all diagrams, all code, all images, and an opened section closes. The root matters only for addresses that begin with `/`. It was so before too,
  but the new viewer would make it easy to avoid.
- Proposal: let the resolver note whether it was asked for an address with `/` at its beginning, and draw again only then.
- Worth: P2. Size: S.

### KADV-R3: One text that can't be read takes its page away
- Where: `markdown-viewer/src/MarkdownViewer.ts:73-86` (`draw`).
- Problem: `toHtml` can throw, for example "Maximum call stack size exceeded" for 5,000 nested `>` (Reproduced). It goes out of `mount` or `update`, so in Persephone the page or the row of the log isn't built. `this.shown` is set before, so the same text isn't tried again
  either. It takes a contrived text, but the text may come from a server.
- Proposal: catch it in `draw`, show the text in a `<pre>`, and call `reportError`, as `drawOwn` does for a single block.
- Worth: P3. Size: S.

### KADV-R4: `PathInput` compares a new `value` with what is typed
- Where: `advanced/src/components/path-input/PathInput.ts:97-102`.
- Problem: when the page writes its state again with the old value, the user loses what is typed. `NumberRange` and `MaskedField` compare with the value before, "what is typed stays, when the page only writes its state again". The only user in Persephone
  (`EditLinkDialogView`) also sets `onInput`, so nothing happens there today.
- Proposal: the same rule as in the other two.
- Worth: P3. Size: S.

## 4. Checked and fine

- **Safety of Markdown**: `javascript:` with line breaks and spaces, `data:` in links, SVG and MathML, `on…`, styles with `url()` or `position`, classes, ids, inputs; code is escaped before and after colouring, also by Monaco. The fragment lives in a document of its own until
  it is clean, so nothing loads before. All rules of `markdown-sanitize.ts` for local, untrusted and routed content are in `markdown-links.ts`: schemes, no `file:` or share for foreign content, nothing from the web for routed content, diagrams only for local documents.
  Links from an image that was left out carry the source session.
- **Reading Markdown**: compared the counts of elements in 690 documents (front matter cut off) and read 35 difficult cases side by side; fences in lists (spaces and tabs), quotes, `<details>`, CRLF, four ticks: Mermaid is always recognized as finished. Long texts of 20,000 brackets, 2,000 footnotes, 600 levels of lists take less than 1 s each.
- **Incremental redraw** (`parts.ts`, `BlockDrawer.ts`): order, sources, boxes, images in changed paragraphs, opened sections, a task that changes, disposal of own blocks; the kit has a random test for it.
- Copying of code, tables (CSV, HTML), images; "Open in …"; scrolling to headings, 10 frames of waiting, place after another page; compact mode; queue of the body; menu of a link.
- `FindBar`, `findText`, `reveal`, `Marks`; `Minimap` and its follow-up of changes; `ImageViewport` (zoom steps, limits, panning, menu, keys, resize of a hidden page); `CategoryList`, `MultiTree`, `TabList`, `TagsInput`, `Suggestions`: read completely, no fault found.
- `dates`: sums in UTC, so no daylight saving; 2024, 2100, 9999 and year 1; months with 28 to 31 days; `parseDate`, `parseRange` with times behind them; day rules, ranges, masks, both calendars, presets, time input: read completely.
  `DateInput` in Mneme takes only right dates and keeps what is typed while the page updates.
- **Not done**: nothing was looked at in the running application, so no statement on looks, themes, or real scrolling. How Persephone's pages use `TabList`, `MultiTree` and `CategoryList` was not compared with the old components (other reviewers have these pages). The stories were not read.
