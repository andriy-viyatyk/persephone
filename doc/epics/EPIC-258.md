# EPIC-258: Tree and link operations act on the right item

## Status

**Status:** Completed
**Created:** 2026-12-22
**Completed:** 2026-12-23

## Overview

Roadmap item 1.4 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). A folder page treats its `..` row as data,
a link collection is dressed as a file tree and finds links by address instead of id, and a slow answer can replace a newer one.
This epic takes the `..` row out of the provider's items (EDT-2), gives link collections their own item operations (EDT-3) and adds
one "latest request wins" helper (EDT-6). It also makes a failed listing or search say so. Findings:
[09-editors-tools.md](../reviews/code-review-2026-12-21/09-editors-tools.md).

## Goals

- `provider.list()` returns real children only. The `..` row belongs to the folder page.
- An action on a link changes that link, also when another link has the same address or the file has no ids.
- A link collection offers no action that it cannot do. Moving a category asks first and keeps the selection.
- A late listing or Git revision never replaces the one the user chose after it.
- A folder or a search that failed says so and can be retried.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2469](../tasks/US-2469-folder-page-rows/README.md) | Folder pages own their parent row, and the latest request wins | EDT-2, EDT-6, EDT-B10, B14, B22 | Done |
| [US-2470](../tasks/US-2470-link-operations/README.md) | Link collections have their own item operations | EDT-3, EDT-B4 to B9 | Done |
| [US-2471](../tasks/US-2471-tree-failures/README.md) | Trees and searches say when they failed | EDT-B13, B15, B17, B18, B19 | Done |

Tests are written and run on the unfixed code first. US-2469 and US-2470 touch different files; US-2471 comes after both.

## Which open EDT bugs belong here

| Bug | Here? | Why |
|---|---|---|
| B4 to B9 | Yes, US-2470 | Their owner is the link collection (EDT-3) |
| B10, B14 | Yes, US-2469 | A missing "latest request wins" (EDT-6) |
| B13, B17 | Yes, US-2471 | Same tree model; small fixes |
| B15 | Yes, US-2471 | Same cause as B18: a failure is shown as "nothing there" |
| B18 | Yes, US-2471 | `list()` hides errors in the provider that EDT-2 changes |
| B19 | Yes, US-2471 | The clash check is in the drop code this epic changes |
| B22 | Yes, US-2469 | Small, in the folder page model that EDT-2 changes |
| B11, B12 | No | Working-copy Git, roadmap item 2.6 |
| B16, B20, B21 | No | Settings fields and variables: other files, other causes |

## Design (binding for the task plans)

### US-2469: folder pages

- **`LatestRequest`** (`src/renderer/core/utils/latest-request.ts`, about 20 lines): `run(load, apply, onError?)` calls `apply` or
  `onError` only when no newer `run` and no `cancel()` happened. No cache, no queue. No equivalent exists in `src/shared`,
  `src/renderer/core` or the code of EPIC-255 and EPIC-257 (`document-state.ts` compares a document, `SerialQueue` orders work).
  Used here in `CategoryViewModel.loadItems` and once per side in `FileDiffBodyModel`. Other hand-written counters stay.
- **`list()` returns real children only.** `CategoryEditorModel` side owns the parent row: one function gives the row for a provider and
  a category that is strictly inside the root, from the provider's path semantics, else nothing. The folder page shows it before the
  items for every provider; the facade's `items` starts with the same row. The row can be opened and dropped on. It is not in the
  model's items, so selection, Ctrl+A, delete, copy and drag cannot reach it; the filters for it in the tree store, the transfer listing
  and the selection code go away.
- `requireInsideRoot` in `FileTreeProvider` stays: it also protects the root itself and script calls.
- The facade's `refresh()` reloads the visible page.

### US-2470: links

- **`LinkCollection` owns the rules.** `parse` gives an id to a link without one and to the second link with the same id, and fills a
  missing `category` and `tags`. Loading a file does not mark it modified and writes nothing; the ids are written with the next real
  change. `isInCategory` is the one category test. `update` clears a field whose key is present. `moveCategory` returns the new path.
- **`LinkEditor` owns the questions** and the selection after a change. The unused second path of `moveCategory` goes.
- **One link capability** on the provider (beside `transfer` and `trash` in `tree-provider-capabilities.ts`): its presence says "the
  items are links, not files", and it holds the operations by item (`deleteLink(item)`, `moveLinks(items, category)`). `treeActionPolicy`
  reads it: no New File, and no Delete for a category. The href forms of `ITreeProvider` stay for callers that have no id.
- **Delete for a category is not offered.** It never worked; deleting many links at once is a new feature (backlog).
- **Import:** editor defaults only where the field is `undefined`; `target` is copied; links that exist already are moved after the
  question, not before. A dragged item that is not a readable folder (a category of another collection, a folder that cannot be read) is
  named in a message; a relative path is never read from the disk.

### US-2471: failures

- `FileTreeProvider.list` and `MnemeTreeProvider.list` throw. The tree and the folder page already show an error and Retry.
- An overwrite check that cannot list the target stops the action with a message; it never means "no clash".
- Retry reloads with force. A type change takes the new item without the old children.
- `buildTree` reads the search text after the listing. The rest of EDT-5 stays in the backlog.
- The file search keeps its error in the state and shows it in the status line.
- Pasting or dropping a copy into the folder where the items already are says that they are already there; items from other folders in
  the same paste are still copied. A "name - Copy" duplicate is a new feature (backlog).

## Decisions

- None of D1 to D8 applies.
- EDT-4, EDT-5, EDT-7 to EDT-10 stay in their roadmap items or in the backlog.

## Notes

### 2026-12-22

- Epic created. The code of all listed findings was read at commit `6017fc47c`; all are present.
- Tests first: on the unfixed code all 25 new and rewritten tests failed, each for the expected reason.

### 2026-12-23

- Final checks: the 25 tests passed in one run; `typecheck`, `lint`, `guides:check`, `i18n:check` (17 packs complete) and
  `build-prod` passed. `build-prod` ran in a copy of the staged files, so the running dev app was not restarted.
- Live in the running app: a folder page with its `..` row, a folder that was moved away and came back, a link file without ids
  (opens unmodified; one deleted link leaves the others), the menu of a category.
- No other existing test was run. The pre-release run must cover `editors/links`, `editors/folder`, `boards/trees`, `sidebar`,
  `tools/git`, `tools/mneme`, `core/files` and `browser` (bookmarks use the Link editor).

## Changes to the design during planning and review

- **US-2469:** EDT-B14 is narrower than the review says: opening another folder builds a new page view, so only overlapping
  reloads of one page could show an old listing. A second hole in Git Diff is closed too: after a commit was shown on the right,
  Undo on "Unstaged" wrote the commit's text into the working file. Archive and board folder pages have the `..` row now.
- **US-2470:** the id of a link without one comes from its content, so a second read of the file gives the same id. View modes
  follow a moved category. "Add bookmark" saves what its dialog shows; empty fields are no longer filled from the filter. A
  category also lost "Open in New Tab" and "Show in File Explorer", which could not work. A saved link to a folder is a link,
  not a category (`isLinkCategory`).
- **US-2471:** the last good tree is kept over a failed listing, so expansion and selection survive. The folder page has a Retry
  button. A copy by drag inside the Explorer asks before it overwrites; before, it replaced files with the same name after "Copy N
  items?" only. A file whose folder cannot be listed still opens in a board editor.

## Known limits

- Windows reports nothing when the Explorer root itself is renamed from outside, so the tree notices it at the next refresh.
- Not verified by a test: a real drop from the OS file manager, the copy by drag inside the Explorer, Delete and drag of a saved
  link to a folder, and opening a file in a board editor when its folder cannot be listed.
- Follow-ups are in the [backlog](../tasks/backlog.md).
