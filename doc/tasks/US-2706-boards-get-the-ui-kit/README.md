# US-2706: Boards get the UI kit

## Goal

An agent that builds a board in Persephone starts with persephone-ui-kit, has its files and its documentation at hand without the
internet, and finds instructions for designing a good view, not only for using the components.

This is step 4 of the kit's plan (`dev/tasks/boards-and-persephone.md` in its repository). Rewriting the published boards is not
part of it.

## Background

**Rules that are decided already** (user, 2026-12-31): a board has its own copy of the kit in `lib/ui-kit/` and never loads it from
Persephone; a copy changes only when somebody asks for it; the files lie in `assets/ui-kit/` of the app.

| What | Now |
|---|---|
| Board build of the kit | `ui-kit/scripts/board/build.mjs [folder]`, 14 files, 0.9 MB. Tried from the submodule with Persephone's `node_modules`: 0.6 s, clean commit in `VERSION.txt`, no changes in the submodule |
| Packaging | `electron-builder.yml` ships all of `assets/`, so a generated folder in it needs no new rule |
| New board | `src/renderer/api/boards/board-scaffold.ts` copies `assets/board-template/` and `assets/board-base.css`, and makes `CLAUDE.md` from `assets/guides/agents/boards/index.md` |
| `boards` namespace | `src/renderer/api/boards.ts`, types in `api/types/boards.d.ts`, descriptions in `scripting/ai-vision/namespaces/boards.ts` |
| Guides | `assets/guides/**` is read from disk by the app, by `guides.*` and by the MCP resources (`src/main/mcp/manifest.ts`). A page needs `title`, `audience` and `summary` |
| Documentation of the kit | 79 pages, 0.5 MB, with `title` and `summary`, without `audience`; links between packages are `../../dates/docs/…` |
| Two boards with the kit | Agent Chat and Excel Viewer: no `board-base.css`, `"ownPanels": true` |
| What agents are told today | `theme-and-assets.md` and `boards-assets/` recommend `.p-*` classes, the old `av-grid`, Tom Select, Flatpickr, Split.js, Tippy, `<dialog>` and marked. The kit replaces all of them |

## Design

### 1. The files in the app

- `scripts/lib/ui-kit-assets.mjs` (new) owns it: runs the kit's board build into `assets/ui-kit/`, and copies the documentation into
  `assets/guides/agents/ui-kit/<package>/`, with `audience: agent` added and the links between packages rewritten.
- `scripts/build-prod.mjs` and `scripts/dev.mjs` call it at every start; it is too fast to need a check for changes.
- Both folders are generated: in `.gitignore`, and in the `ignored` list of the watcher in `vite.renderer.config.ts`.
- The kit's build also writes `packages.json` (version, commit, date, and for each package its files and the packages it needs).
  So Persephone has no list of its own that could become wrong.

The documentation therefore always belongs to the files that are shipped. An agent reads it with
`guides.agents["ui-kit"].core.index`, or as files. For a board with an older copy, `VERSION.txt` names the pages on GitHub.

### 2. Two calls

Owner: `src/renderer/api/boards/board-ui-kit.ts` (new). No change of the board bridge.

**`boards.getUiKit(boardRoot?)`** only reads: the version in the app, its packages with their purpose, and the path of its
documentation. With a board also: which packages and version the board has, whether it is the same, and files that somebody has changed.

**`boards.copyUiKit(boardRoot, { packages?, update? })`** writes into `<board>/lib/ui-kit/`:

| The board has | What happens |
|---|---|
| no copy | gets `core` and `render-grid`, the named packages, and what those need (`av-grid` brings `dates` and `advanced`) |
| a copy of the same version | gets the missing packages; the files that are there are not touched |
| a copy of another version | an error that names both versions. With `update: true` all its packages are replaced, and the named ones added |
| other files in the folder | they stay, and the answer names them |

- The answer has the files written, the `<link>` lines in the right order, the previous version, and the address of the changelog.
- `VERSION.txt` is written last, so a copy that broke off is seen as the old version, and the same call repairs it.
- Refused: a folder without `board-manifest.json`, an unknown package, and the boards that are part of the app.
- There is no button for the user: after an update somebody has to change the code of the board where the changelog says so.

### 3. The template for a new board

- `assets/board-template/`: `.pk-page` with a header panel (title, main button) and a content panel, `app.js` as a module,
  `"ownPanels": true`. Ids, language keys and `scripts/hello.mjs` stay.
- `createBoard` copies `core` and `render-grid` through the code of part 2. `board-base.css` is no longer copied into it.
- The Demo board keeps its look and `board-base.css`, and so do all boards that exist.

### 4. The guide for agents

**Only the design of the view** (user, 2027-01-01). How a board behaves, such as when it saves, whether it asks or offers undo, and what its
menus do, is the decision of the agent that builds it. The guide gives no rules for that.

Two pages, because one half is true for every application made with the kit, and the other only for boards.

**a) `packages/core/docs/design.md` in the kit: "Design a view".** The principles that the user showed on 2027-01-01, in our own words and
for this kit:

1. *People look at it every day.* Like an editor or a file manager, not a website: calm, dense enough, no hero areas, no explanations everywhere.
2. *The frame stands still.* The page never scrolls; a list, a grid or a long form does.
3. *The work gets the room,* about 70 % of the page. The rest is a well-proportioned frame, not squeezed.
4. *Levels can be seen:* ground, panels with even gaps, headers larger than content, labels lighter than values.
5. *The important is visible at once.* The rest has its place on hover, in the details or behind a menu.
6. *What is used most is the easiest to see and to reach.*

Then, as a menu and not as a checklist:

- **Which layout:** many objects → grid with details beside it; up to about eight → cards; one after the other → large object and a narrow
  list; a tree for folders; numbers with their target or change for an overview
- **Where controls stand:** the parts of a page and what belongs in each; one filled button in a view; icon and text or only an icon;
  what stays in the toolbar and what goes behind "…"
- **Text and values:** numbers at the right, one date format, a status is a dot and a word, a colour has one meaning, long text is cut
- **How the states look:** loading, empty, an error, one very long name, a narrow window
- **Review:** questions to ask in front of the running page, about the view only

**b) `assets/guides/agents/boards/build-a-board.md`: "Build a board, from the wish to the finished view".** The steps an agent follows:

1. *Understand what it is for:* what people look at most, and how much data there is. Ask only what changes the design.
2. *Choose the layout* with the kit's design page, and say it to the user in two or three sentences.
3. *Scaffold:* `createBoard`, then `copyUiKit` with the packages that the layout needs.
4. *Read the pages of the components used,* not all of them.
5. *Build,* first with the real frame and the real amount of data.
6. *Look at it:* screenshots wide and 400 px wide, in a dark and a light theme, while loading, empty, with an error, with long names.
7. *Ask the review questions,* repair, and then show it to the user.

With what only the view of a board has:

- what belongs in Persephone's toolbar and footer, and what in the board's own panels; no second toolbar with the same things
- a board often lies beside other things, 400 px wide
- colours, icons and language come from Persephone, also when they change while the board is open

It is the first row of "Read next" in `boards/index.md`, is named in `boards.$help` and in the help of `createBoard`, and gets its
own MCP resource `persephone://guides/board-design`.

### 5. What the other pages say

- `theme-and-assets.md`, `toolbar-and-footer.md`, `boards-assets/README.md` and `manifest.json`: the kit is the first choice. Chart.js, Mermaid and
  SortableJS stay recommended. The components that the kit replaces stay listed for boards that use them, with a note.
  The catalog is read live by older versions too, so its text says from which version on the kit is there.
- `boards/index.md` describes the new starter files. It is at its limit of 10,000 characters, so something moves to another page.
- User guides: `boards/getting-started.md`, `theme-and-layout.md`, `published-boards.md`, and `whats-new.md`.

## Implementation plan

- [x] **Kit:** `packages.json` in the board build, with a test; `design.md`, linked from `index.md`, `page.md` and `board.md`; changelog, log, plan.
      Commit and push on the user's word, before the submodule moves.
- [x] **Files:** `scripts/lib/ui-kit-assets.mjs`, `build-prod.mjs`, `dev.mjs`, `.gitignore`, `vite.renderer.config.ts`; `guides-check-entry.ts`
      leaves the size limit out for `agents/ui-kit/` (three reference pages are longer, and the kit checks its pages itself).
- [x] **Calls:** `board-ui-kit.ts`, `boards.ts`, `types/boards.d.ts`, `namespaces/boards.ts`.
- [x] **Template:** `assets/board-template/`, `board-scaffold.ts`, `board-template-header.md`.
- [x] **Guides:** part 4b and part 5, `src/main/mcp/manifest.ts`, `boards.$help`.
- [x] **Tests:** in `integration-test/tests/boards/lifecycle/lifecycle.test.mjs` the two that look at the starter files and its button are
      rewritten; new ones for `copyUiKit` (new, added package, other version refused, `update`, foreign file stays).
- [x] **Developer pages:** `architecture/boards.md`, `folder-structure.md`, `key-files/boards-editor.md`, `.agents/skills/document/SKILL.md`.
- [x] **Trial:** one Opus agent that knows nothing of this task builds a small tool with invented data, with only the guides. What it gets
      wrong is repaired in the guides, not in its board. Done 2027-01-01: a board for the 600 things of a workshop, in the kit's look, with its own
      layout for 460 px. It found one fault of the grid (no row key when made with `rows: []`) and about 20 gaps; the fault and the gaps of the pages are repaired.

## Decisions

1. The documentation of the kit ships in the app, among the guides for agents (user, 2027-01-01).
2. The Demo board keeps its look for now; a task of its own later (user, 2027-01-01).
3. The guide is about the design of the view only, without rules for how a board behaves (user, 2027-01-01).
4. `publish.yml` stays at Node 20: the board build gives the same files with it (tried with 20.20.2).
5. The Persephone Boards extension for VS Code has its own templates and skill. Not part of this task.

## Acceptance criteria

- [x] `createBoard` gives a board that runs with the kit, in dark and light themes, without a frame around its panels, and with no error in the log.
- [x] `copyUiKit` adds, refuses and updates as in the table, and never changes a board without being asked.
- [x] `guides.agents["ui-kit"]` has the pages, and the links between them work in the app.
- [ ] A production build has `assets/ui-kit/` and the documentation, from the commit of the submodule. To be looked at in the build before the release; the
      script itself runs, also with Node 20.
- [x] The trial board follows the principles without further help.
- [x] `npm run typecheck`, `npm run lint`, `npm run guides:check` and the new and rewritten tests pass.
