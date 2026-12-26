# US-2576: Markdown search keeps the current match

Epic: [EPIC-276](../../epics/EPIC-276.md). Finding: EDC2-B9 in
[08-editors-content.md](../../reviews/code-review-2026-12-24/08-editors-content.md).

## Goal

After every render with a highlight the current match is marked. The view scrolls to it when the search moved, and
keeps its position when the document was rendered for another reason.

## Background

The bug exists today.

- `editors/markdown/MarkdownBlockView.ts`: `renderTree` replaces the whole content, so the
  `highlighted-text-active` class is lost. Only the `scrollToMatch` queue request sets it, and it also scrolls.
- `editors/markdown/MarkdownBodyView.ts`: `applyProjection` sends `scrollToMatch` only when the index or the count
  changes; `onMatchCountChange` sends it when the count changes.
- So typing `conf` then `config` with the same count leaves no mark. The same happens with no search action at all: a
  change of the file on disk, the second render after `startWikiRootLookup` (git root) and a theme change (documents
  with Mermaid).

## Design

Two rules with one owner each. The block keeps the mark over its own renders (it covers all render reasons, also the
ones the body view does not see). The body view decides when to scroll: a new search text, a new current index, or
the first matches.

## Implementation plan

- [x] `MarkdownBlockView.ts`: field `private activeMatch: number | undefined;` (undefined until a search asked for a
  match, so other users of the view get no mark). Add:

```ts
private markActiveMatch(): HTMLElement | undefined {
    this.root.querySelector(".highlighted-text-active")?.classList.remove("highlighted-text-active");
    if (this.activeMatch === undefined) return undefined;
    const span = this.root.querySelectorAll<HTMLElement>(".highlighted-text")[this.activeMatch];
    span?.classList.add("highlighted-text-active");
    return span;
}
```

  The `scrollToMatch` branch becomes:

```ts
this.activeMatch = request.index;
const span = this.markActiveMatch();
if (span) { /* the existing microtask with renderGeneration check and scrollIntoView */ }
return true;
```

  In `renderTree`, call `this.markActiveMatch();` before `this.updateMatchCount();`.
- [x] `MarkdownBodyView.ts`, `applyProjection`:

```ts
// before
const matchChanged = !previous
    || previous.currentMatchIndex !== projection.currentMatchIndex
    || previous.totalMatches !== projection.totalMatches;
if (matchChanged && projection.totalMatches > 0) {

// after
// A new render keeps the mark by itself; the view scrolls only when the search moved. The count of a new search
// text is not known yet here, and the request does nothing without a match.
const searchChanged = !!previous && previous.searchText !== projection.searchText;
const matchMoved = !previous
    || previous.currentMatchIndex !== projection.currentMatchIndex
    || previous.totalMatches === 0;
if (searchChanged || (matchMoved && projection.totalMatches > 0)) {
```

- [x] `MarkdownBodyView.ts`, `onMatchCountChange`: remove the `scrollToMatch` request (`applyProjection` covers it;
  today it moves the view when the file changes on disk):

```ts
private readonly onMatchCountChange = (count: number): void => {
    if (!this.active) return;
    if (count !== this.model.state.get().totalMatches) this.model.setMatchCount(count);
};
```

## UI test (write first)

Add to `integration-test/tests/editors/markdown/markdown.test.mjs`. Content: `# Search`, 150 filler paragraphs, three
paragraphs that each hold the word `config` once, 50 filler paragraphs. All lookups are scoped to
`[data-page-id] [data-name="markdown-scroll"]`.

1. `a longer search text with the same matches keeps the current match`: `editor.openSearch()`,
   `window.screen.type('[data-name="find-input"] input', "conf")`, wait for `totalMatches === 3` and for the active
   mark. Set the panel's `scrollTop = 0` (the user looks elsewhere). Press the keys `i`, `g`, wait for
   `searchText === "config"`. Expect one `.highlighted-text-active` with text `config`, inside the panel's visible
   rectangle (`ctx.waitFor`, the scroll is smooth). **Today:** no active mark, `scrollTop` stays `0`.
2. `a changed file keeps the current match without scrolling`: search `config`, `editor.nextMatch()`, wait for the
   view to settle, set `scrollTop = 0`, write the file again with one more paragraph at the end (`fs.write`), wait
   until `editor.html` holds it. Expect the active mark on the second match and `scrollTop === 0`. **Today:** no active
   mark.

Close the search in `finally`, as the existing find bar test does.
Run: `npm run test:ui -- --area editors/markdown --test "current match"`.

## Test results

`--test "current match"`: before the fix 0 passed, 2 failed (no active mark in both); after it 2 passed. The existing
find bar test was not run.

## Concerns

- The epic's design line says "scroll to the current match runs after every render that has a highlight". This plan
  marks after every render and scrolls only when the search moved, so that a file change or theme change does not move
  the reader. The epic line should say so.
- A file change that changes the number of matches no longer scrolls (today it does). When the current index no longer
  exists it becomes the first match and the view scrolls to it.
- The git root render can fall into a running smooth scroll. It happens once, right after the document opens; it has no
  test because its timing cannot be controlled.

## Acceptance criteria

- Both tests failed before the fix and pass after it; the existing find bar test passes.
- Next, previous and a new search text still scroll to the match.
- `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/markdown/MarkdownBlockView.ts` | keeps the mark over renders |
| `src/renderer/editors/markdown/MarkdownBodyView.ts` | when to scroll |
| `integration-test/tests/editors/markdown/markdown.test.mjs` | two tests |

No change: `MarkdownSearchState.ts`, `MarkdownBodyModel.ts`, `MarkdownEditor.ts`, `rehypeHighlight.ts`,
`about/AboutGuidePageView.ts`.
