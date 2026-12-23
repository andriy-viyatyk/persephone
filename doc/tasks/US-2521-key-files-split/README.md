# US-2521: Key files by area, with a document check in lint

## Status

**Status:** Done
**Epic:** [EPIC-267](../../epics/EPIC-267.md)
**Finding:** NAV-1 in [11-navigability.md](../../reviews/code-review-2026-12-21/11-navigability.md)

## Goal

An agent finds the owner of a behavior with one short read. `npm run lint` fails when a key-files row, a link or a heading anchor goes stale.

## Background

Numbers from the tree of today:

- `doc/architecture/key-files.md`: 223 KB, one table, 1092 rows, 1523 paths. 157 paths are in two or more rows. Purpose length: median 104,
  163 rows over 180. Line 991 has three cells (an unescaped `|`).
- 62 of 671 backticked identifiers are not in the row's files. A few rows name paths that do not exist (`cycle-app-theme.ts`,
  `dialog-handlers.ts`, `provider-tree-node.ts`, `board-ts-project.ts`).
- `doc/architecture/folder-structure.md`: 140 KB. 319 source files are named there and not in key-files. 554 are in neither.
- Live Markdown: 237 files. History (`doc/epics`, `doc/tasks`, `doc/reviews`): about 810 broken links, almost all to deleted task folders.
- History links into `doc/architecture`, `doc/standards` or `assets/guides`: 2 are broken today (`EPIC-112.md:116` anchor `#L35`,
  `EPIC-140.md:50` `capability-bus.md`). No history link uses a heading anchor of `key-files.md`, `overview.md`,
  `folder-structure.md` or `standards/testing.md`. `doc/tasks/_template/README.md:79` links to `overview.md` (no anchor).
- `scripts/guides-check.mjs` is not part of `lint`. It checks guide links to `.md` pages, without anchors.
- Other places that name `key-files.md`: `.agents/skills/document/SKILL.md` (line 56), `doc/agents-common.md` (lines 179, 375, 397).
  `folder-structure.md`: `document/SKILL.md:25`, `review/SKILL.md:20`, `agents-common.md:157, 257`, `overview.md:968`, `key-files.md:11`.
  `qa/`, `.claude/`, `src/`, `scripts/` name neither.

## Design

### Router

`doc/architecture/key-files.md` keeps its path and title. It holds how to search (by path: grep `doc/architecture/key-files/`), the rules for a
row, and one table row per area: **link, questions it answers, folders it covers**. Under 6 KB.

### Which area owns a file

1. The subject wins over the folder: git, board trust, catalog, site extension, capability. A file with that word in its name is in that area.
2. Otherwise the folder decides, as the router table lists it.
3. A row with several files sits on the page of its first file.

The check does not enforce this rule. It enforces "one file, one row".

### Area pages

`doc/architecture/key-files/<area>.md`. Row counts are from a path sort of today's rows, before duplicates are merged. Sizes assume purposes
cut to 180 characters; merging makes them smaller, the added rows (see "Folder structure") make some larger.

| Page | Covers | Rows | KB |
|---|---|---|---|
| `app-api` | `renderer/api` (rest), `renderer/core`, `renderer/audio` | 88 | 15 |
| `main-process` | `src/main` (rest), `src/ipc` (rest) | 70 | 13 |
| `ui-theme` | `uikit`, `theme`, `i18n`, guide mounts | 71 | 12 |
| `trees-links` | tree providers, file lists, explorer, link editor, archive, category | 48 | 11 |
| `content-files` | `renderer/content`, content host, file and draft services | 54 | 8 |
| `scripting` | `renderer/scripting`, `api/types` | 67 | 11 |
| `boards-editor` | `editors/board`, toolset and tools editors, `assets/boards` | 50 | 11 |
| `editors-core` | `editors/base`, `editors/shared`, registry, settings, about, storybook | 54 | 10 |
| `automation-mcp` | `renderer/automation`, `main/cdp`, `main/mcp`, AI Vision shared files | 63 | 10 |
| `browser-editor` | `editors/browser`, browser api, `preload-webview` | 47 | 10 |
| `catalogs` | catalog, publish, install, update and release code, tools hub | 46 | 11 |
| `boards-api` | `renderer/api/boards*`, `board-*`, `shared/board` | 52 | 10 |
| `boards-host` | `main/board-*`, module service, node-script and terminal hosts | 46 | 10 |
| `pages-shell` | `api/pages`, `renderer/ui`, page manager, icons | 51 | 10 |
| `editors` | all other editors | 49 | 9 |
| `browser-main` | browser, downloads, Tor, sessions, permissions, video in main | 39 | 8 |
| `shared-build` | `src/shared` (rest), preload, `scripts`, config, sidecar crates, assets | 50 | 7 |
| `test-host` | `src/test-host`, `main/test-mode`, `integration-test` | 33 | 7 |
| `git` | every git and diff file | 42 | 6 |
| `boards-bridge` | `board-shim`, `ipc/board-bridge`, bridge version | 23 | 5 |
| `capabilities` | capability bus, client, router | 25 | 4 |
| `site-extensions` | site extension files | 16 | 3 |
| `boards-trust` | board trust and permissions | 8 | 1 |

All pages are under the 20,000 byte limit. No page needs a second split today.

### Row format

`| Purpose | Files |`. Purpose at most **180 characters** (backticks included). A path is repository-absolute in backticks (`/src/...`); a glob
(`*`) or a folder (trailing `/`) is allowed and needs at least one match. One file is in one row on one page; other pages link to that page.
A page may group rows under `##` headings.

Five examples:

| Before (cut) | After |
|---|---|
| "Shared Git board publish and release rules (catalog paths, file exclusions, request/result contracts and release validation; the shared release-manifest validator `parseReleaseManifest` and manifest/catalog byte caps live in ...)" | "Git board publish and release rules: catalog paths, file exclusions, request and result contracts, release validation" |
| "Tor service (main; tor.exe lifecycle + restart-based reconnect, ... **Fails closed**: `armPartition` applies the proxy *before* the daemon exists ... )" (1088 chars; the comments of `tor-service.ts` already say this) | "Tor service (main): tor.exe lifecycle and restart, per-partition SOCKS5 proxy armed before the daemon starts (fails closed), exit-IP lookup" |
| "Shared board bridge-version source of truth (`1.76.0` makes ...; `1.75.0` ...)" (the history is in the file) | "Board bridge version and its history: what each version added" |
| "Markdown heading anchors (GitHub-style slug ids + `-1`/`-2` dedupe; exports `slugifyHeading`, reused by `MarkdownBlock.scrollToAnchor` to match ... dialects meet)" (the dialect reason is in the file comment) | "Markdown heading anchors: GitHub-style slug ids with `-1`, `-2` for repeats (`slugifyHeading`)" |
| "Framework-free virtualization engine (...)" with path "`av-grid` via `/src/renderer/uikit/DataGrid/index.ts`" | "Grid virtualization engine of the av-grid package: render window, pooled cells, sticky regions, repaint" with path `/src/renderer/uikit/DataGrid/index.ts` |

## Implementation plan

- [x] 1. Split script (scratch, not committed): parse the rows, assign each to a page by ordered path rules, write the pages with the rows in
  folder order, and print rows that share a path and page sizes.
- [x] 2. Long-row report (scratch): for each row over 180 characters print the text, its files, whether a file has a header comment, and for
  each cut clause the hits of its key words in file comments, `doc/architecture/` and `doc/epics/`.
- [x] 3. Hand pass, page by page: merge duplicate paths, shorten purposes, fix stale paths and symbols (the 11 dead rows of the review are
  among them). For each cut clause:
  - already in a comment, architecture page or epic, or plain description: drop;
  - a design reason written nowhere else: one short sentence in the header comment of the source file (comments only), else the area's
    architecture page (`browser-editor`, `scripting`, `content-pipeline`, `pages-architecture`, `editors`, `state-management`,
    `secondary-views`);
  - text that belongs to a page owned by another task (`overview.md`, `capabilities.md`, `agents-common.md`, `coding-style.md`,
    `trait-system.md`, `model-view-pattern.md`, `component-guide.md`, `editor-guide.md`, `integration-tests.md`) goes to the scratch file
    `us2521-for-other-docs.md`.
  - The section "Settings storage" at the end of today's table moves to `state-management.md`.
- [x] 4. Folder structure: rewrite `folder-structure.md` as the folder tree with one line per folder, the renderer registry note where it is
  about folders, "When to Create New Folders" and "Import Conventions" (fix the `Button/Button` example to `ButtonView`). Under 25 KB.
  Of the 319 files that only this page names, add to key-files only those a change would start at: files of `api/`, `main/`, `ipc/` and
  `shared/` that no row covers, and the entry files of a folder that has no row. Sub-views and declaration files join the row of their folder
  (one row for the settings sections, one glob row for `api/types/*.d.ts`). The other files, and the 554 in neither map, get nothing.
- [x] 5. `scripts/docs-check.mjs` (see below).
- [x] 6. Fix what the check finds in live documents. Today: `assets/guides/boards/published-boards.md:144` (`../boards-assets/`),
  `qa/surfaces/dialogs.md:133`, `browser-editor.md:984`; in history `EPIC-112.md:116` and `EPIC-140.md:50`.
- [x] 7. `.agents/skills/document/SKILL.md`: key files are "a row on the area page under `doc/architecture/key-files/`" (purpose at most 180
  characters, one row per file, `node scripts/docs-check.mjs`); `folder-structure.md` describes folders, not files.
  `.agents/skills/review/SKILL.md:20` stays true ("Where files belong").
- [x] 8. Run `node scripts/docs-check.mjs`, `npm run lint`, `npm run typecheck`; show each failure kind on a temporary broken input and revert.

### Check design: `scripts/docs-check.mjs`

Plain Node, no dependencies, no build step. The file list comes from one `git ls-files` call, so generated folders are never read. Each failure prints `file:line message`.

1. **Key-files pages** (`doc/architecture/key-files/*.md`): every table row has exactly two cells; purpose at most 180 characters; page at
   most 20,000 bytes counted with LF line ends (router 6,000; `folder-structure.md` 25,000); every path exists; no file path is in two rows
   (globs and folders are not counted as files); every page is linked from the router.
2. **Symbols:** a backticked text in a row that has the form of a name (`name`, `a.b`, `name()`) must occur as a whole word, each part of
   `a.b` separately, in one of the row's files. Any other backticked text (with spaces, `-`, `/`, `*`, quotes) is not checked. To write a word
   that is not a symbol, leave out the backticks.
3. **Links and anchors** in live documents: `doc/*.md`, `doc/architecture/**`, `doc/standards/**`, `CLAUDE.md`, `AGENTS.md`,
   `src/**/CLAUDE.md`, `README.md` files (not under `assets/vendor`), `.agents/skills/**`, `.claude/skills/**`, `.claude/rules/**`,
   `assets/guides/**`, `qa/**` (not `qa/runs`). Targets exist; `#anchor` of a `.md` target matches a GitHub slug (code spans keep their text,
   repeats get `-1`, `<a id>` counts). A leading `/` means the repository root. Fenced code and external URLs are skipped, as are
   `installed-boards/` and links with the `US-XXX` placeholder. In `assets/guides`, a link from one guide page to another `.md` page is left to
   `guides:check`; anchors, other files and links that leave the folder are checked here.
4. **History** (`doc/epics`, `doc/tasks`, `doc/reviews`, `qa/runs`): only links whose target is in `doc/architecture/`, `doc/standards/` or
   `assets/guides/` must resolve. All other history links are not checked (about 810 point at deleted task folders). Cost today: 2 fixes.
5. **Repo paths in prose** (`doc/architecture/**`, `doc/standards/**`): a backticked text that starts with `src/`, `/src/`, `scripts/` or
   `doc/` exists. Skipped: text with `* < > { } [ …`, and names that start with `My` or contain `XXX`/`Xxx`. 525 such texts today, 3 misses.

The check runs at the end of the epic too, so a file that US-2509 or US-2520 moves is caught.

## Concerns / Open questions

- **`package.json`** (owner): add `&& node scripts/docs-check.mjs` to `lint`.
- **Speed:** 2.8 to 3 s on the development machine, of which git takes 0.6 s and reading the files most of the rest.
- **Other tasks edit the same tree.** A page or heading that another task removes breaks history links into `doc/architecture`; the task
  that removes it fixes them.

## Results

### Paths

Path compare before and after the split, case-sensitive, over all rows: every existing path of the old table is in an area page. Dropped:

| Path as written | Why |
|---|---|
| `ai-vision/dom` | a package entry, not a repository file; the `ai-vision` package has one row on `/package.json` |
| `ui-element-contract.md`, `TreeItem.css`, `index.md` | written in full instead |
| `/src/renderer/api/cycle-app-theme.ts` | no such file; its row described a removed service |
| `/src/ipc/main/dialog-handlers.ts`, `/src/renderer/api/mcp/board-ts-project.ts` | no such files |
| `/src/renderer/components/tree-provider/provider-tree-node.ts` | replaced by `tree-provider-node.ts` |

About 40 files that only `folder-structure.md` named got a row; so did `document-pages.ts` and `window-identity.ts`.

### Cut text

Of 163 rows over 180 characters, 8 were merged into another row and the rest were shortened. Outcome of what was cut (rows, found by a
keyword scan for reasons, then checked in the sources):

| Outcome | Rows |
|---|---|
| plain description, dropped | about 110 |
| reason that a file comment (or the ESLint zone, `coding-style.md`) already states, dropped | about 45 |
| reason moved to a header comment | 2: `tor-src-protocol.ts` (`?u=`), `BoardScreenshotView.ts` (offline) |
| moved to a page | 1: the "Settings storage" section, to `state-management.md` |
| for a page owned by another task | none |

### Router test

Each question is answered by one router line: permission check of a board (`boards-trust`, which links the three other check points); who
saves a file (`content-files`); Explorer context menu items (`trees-links`); tab restore after a restart (`pages-shell`); how an agent
clicks an element (`automation-mcp`); where a download is handled (`browser-main`); what `window.persephone` is (`boards-bridge`); where a
setting is defined (`app-api`, settings views in `editors-core`).

### Check proof

Each line is the output for one temporary broken input, reverted afterwards.

```
git.md:47 a row has 3 cells, not 2 (escape "|" as "\|")
git.md:47 purpose is 181 characters, over 180
git.md:47 no such path: /Package.json
git.md:48 /LICENSE already has a row in doc/architecture/key-files/git.md:47
git.md:47 `noSuchSymbol` is not in the row's files (remove the backticks if it is not a name)
git.md:1 the page is not linked from key-files.md
git.md:1 21688 bytes, over the 20000 limit (split it)
key-files.md:1 6495 bytes, over the 6000 limit (split it)
git.md:47 broken link: no-such.md
git.md:52 no such heading: #twice-2
EPIC-267.md:84 broken link: ../architecture/no-such.md
editors.md:934 no such path: src/renderer/no-such.ts
```

## Acceptance criteria

- [x] `key-files.md` is a router; every page is under 20,000 bytes; every purpose is at most 180 characters; no file has two rows.
- [x] `folder-structure.md` is under 25 KB and lists folders, not files.
- [x] `node scripts/docs-check.mjs` passes in about 2 seconds, and each of its checks is shown to fail on a broken input.
- [x] No design reason of a removed text is lost.

## Files changed

| File | Change |
|---|---|
| `doc/architecture/key-files.md` | router |
| `doc/architecture/key-files/*.md` | new, 23 area pages (1.5 to 15 KB) |
| `doc/architecture/folder-structure.md` | folders only |
| `scripts/docs-check.mjs` | new |
| `.agents/skills/document/SKILL.md` | how to add a row |
| `doc/architecture/state-management.md`, `browser-editor.md` and other area pages | moved reasons, broken path |
| source files | header comments only |
| `assets/guides/boards/published-boards.md`, `qa/surfaces/dialogs.md`, `EPIC-112.md`, `EPIC-140.md` | broken links |

Not changed: `overview.md`, the standards owned by other tasks, `CLAUDE.md`, `AGENTS.md`, `.claude/`, `package.json`, `doc/active-work.md`.
