# EPIC-286: Documents for agents (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-25
**Completed:** 2026-12-25

## Overview

Roadmap item 2.1 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): NAV2-1, NAV2-3, NAV2-4 and small items
([11-navigability.md](../reviews/code-review-2026-12-24/11-navigability.md)), NAT-7 ([12-native-crates.md](../reviews/code-review-2026-12-24/12-native-crates.md)) and
BRD-5 ([13-bundled-boards.md](../reviews/code-review-2026-12-24/13-bundled-boards.md)).

**The rule of this epic:** an agent finds the answer in one read of one page, and what it reads there is true today.

## Goals

- The five common jobs that had no recipe have one, and each step and symbol of it exists.
- Every architecture and standards page fits in one read. A check keeps it so, with no exception list.
- One file is described in one place: the key-files pages.
- Mneme's documents, tool texts and comments tell how it works now.
- A new board starts from files that follow the board guide.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2639](../tasks/US-2639-docs-check-key-files/README.md) | Page limit, name check, one place for key files | NAV2-4, part of NAV2-3, small items | Done |
| [US-2640](../tasks/US-2640-recipes/README.md) | Five more recipes | NAV2-1 | Done |
| [US-2641](../tasks/US-2641-split-browser-page/README.md) | Split `browser-editor.md` | NAV2-3 | Done |
| [US-2642](../tasks/US-2642-split-scripting-page/README.md) | Split `scripting.md` | NAV2-3 | Done |
| [US-2643](../tasks/US-2643-split-editors-page/README.md) | Split `editors.md` | NAV2-3 | Done |
| [US-2644](../tasks/US-2644-split-pages-pages/README.md) | Split `pages-architecture.md` and `secondary-views.md` | NAV2-3 | Done |
| [US-2645](../tasks/US-2645-split-smaller-pages/README.md) | Split `content-pipeline.md`, `capabilities.md`, `model-view-pattern.md` | NAV2-3 | Done |
| [US-2646](../tasks/US-2646-mneme-one-story/README.md) | Mneme: one current story | NAT-7 | Done |
| [US-2647](../tasks/US-2647-blank-board-template/README.md) | The blank board template follows the guide | BRD-5 | Done |

Not here, in the backlog: NAV2-2, NAV2-6, NAV2-7, NAV2-8.

## Design (binding for the tasks)

### The split (US-2641 to US-2645)

- **Limit: 40,000 bytes for every page in `doc/architecture/` and `doc/standards/`** (about 10,000 tokens), checked by `scripts/docs-check.mjs`, no exceptions. The key-files pages keep
  their smaller limits. `capabilities.md` (41 KB), `model-view-pattern.md` (43 KB) and `content-pipeline.md` (54 KB) are split too: each holds a second subject that is read on its own.
- The old page name stays as the entrance. For the five big pages it becomes a short router (what the subsystem is, which page answers what); the new pages are in a folder with the subsystem's
  name (`browser/`, `scripting/`, `editors/`, `pages/`, `secondary-views/`), as `key-files.md` and `key-files/` do. The three smaller ones keep their main subject and get one new neighbor.
- Each new page starts with one or two lines that say what it answers.
- Text moves as it is. A line changes only when it is wrong, repeated, or a link. Every old line is accounted for by a script.
- A wrong sentence is corrected from the source, not copied.
- The key-files tables of architecture pages are not moved: a file has its row in the key-files pages only. A fact of such a row that is written nowhere else goes into the prose.

### Names in the pages (US-2639)

`docs-check` also fails when an architecture page names a symbol in backticks that no source file contains. The backlog asked for it (US-2522); the split is the moment to repair the names.

### The template (US-2647)

`execute` stays `false`: a new board has no power that its author did not ask for. The example call is therefore a comment in `app.js` that works as soon as the author sets the permission.

## Notes

### 2026-12-25

- Models: Opus 5.6 owns the epic, Sonnet 5.6 subagents plan, implement and run the completion skills. For the split tasks one agent planned and, after the review of the plan, also moved the text, because a second
  agent would have to read the whole old page again. None of the decisions D1 to D6 of the review applies.
- **Nothing was lost.** A script compared each non-empty line of the eight old pages with the new pages. 6,775 lines: 5,913 are there unchanged, 518 are reworded because they were wrong or a link, 10 moved to a page
  that existed before, 334 are gone on purpose (261 of the old file tables, 32 of a diagram with wrong names, the rest repetitions, headings and wrong lines). No line is without an account.
- **What was checked.** The planning agents compared the main claims of each section with the source and found about 170 wrong or old statements. Other agents then read the sections that had only been moved, about
  1,200 statements, and corrected 87 more. Not checked: behavior of Chromium and Electron, and a few items that each task document lists under "Second reading".
- The page names that a reader knows stay as routers of 1 to 3 KB. The largest new page has 26 KB. One question about a proxied browser page cost a fresh agent 22 KB of reading; the old page alone had 191 KB.
- **Decisions made in the owner's place:** one limit of 40,000 bytes without exceptions, so three smaller pages were split too; `docs-check` also fails for a name in backticks that no source file has (four external
  names are listed with a reason); the skills `review` and `document` point to the map of pages instead of a copy of it; the dashboard rules say in one place that `[x]` means reviewed; the blank template keeps
  `execute: false` and shows the script call in a comment.
- NAT-7: `DocumentStore::delete` is in use and stays. Also removed, because nothing called them: `MnemeError::Yaml`, `root_name`, `model::status`, `DocumentStore::read`, `download_file`. A caller that still sends
  `ext` to `search` gets the same answer as before.
- **Found on the way, in the backlog:** the cursor of `events.wait` is shared by the frames of a board; a board with `editorSources: "any"` is missing in the switch list of a remote document; the transcript meter is not
  reset; the bookmarks drawer stays open after a click; Mneme sends no `list_changed` for `add_root` and `remove_root`.
- **Checks at the end:** typecheck, lint and `guides:check` exit 0. `cargo test` 238 passed, 3 ignored (they need a model), clippy without a new warning, release build exit 0. UI tests: one new and one rewritten test
  passed, 0 skipped; the new one failed on the old template (30.6 px instead of 24 px) and passed again with `--prod`. The template was looked at in a dark and a light theme.
- No bridge change (1.91.0), no new messages. The full UI suite has not run on this code.
