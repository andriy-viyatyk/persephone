# Persephone Project Guidelines

> **Shared instructions for all coding agents.** Claude Code imports this via `@doc/agents-common.md`
> in [CLAUDE.md](../CLAUDE.md); Codex is directed here by [AGENTS.md](../AGENTS.md). Agent-specific
> rules live in those two files.

## Quick Start

1. **Read this file completely**
2. **New features:** read [architecture/overview.md](architecture/overview.md)
3. **Active work:** review [active-work.md](active-work.md)
4. **Standards:** follow [standards/coding-style.md](standards/coding-style.md)

## Task Workflow (IMPORTANT)

### Finding work

On "let's work on tasks": read [active-work.md](active-work.md) (Active/Planned, plus any
**Scheduled** entry whose date has passed — mention it); if empty, ask
the user. Before starting, ask: "The next task is '[Task Title]'. Proceed, or pick a different one?"
and wait for confirmation.

### Auto-task creation

Work given without a defined task:
- **Small** (single fix): no task document; add an entry to **Active** in
  [active-work.md](active-work.md) with a generated US-XXX ID.
- **Large** (multiple files): create a task folder with README.md and a linked **Active** entry:
  `- [ ] [US-XXX: Title](tasks/US-XXX-short-name/README.md)`.
- Relates to an active epic → list it under that epic.
- Before committing, make sure a dashboard entry exists.

### Dashboard rules (STRICT)

Keep [active-work.md](active-work.md) current at every stage:
- **Task document created:** add a linked entry — `- [ ] [US-XXX: Title](tasks/US-XXX-short-name/README.md)` —
  under **Active** (starting now), **Planned** (queued), or **Scheduled** (not before a date,
  `**YYYY-MM-DD**` prefix). All three sections may hold documented tasks.
- **Work starts on a Planned task:** move it to Active.
- **Task completed:** follow [task-completion.md](standards/task-completion.md); `[x]` means reviewed (an epic task stays `[ ]` until then).

### Creating a new task ("Let's create a task for ...")

Produce a thorough task document **before** any implementation — the codebase is too large to hold in
context, and a detailed plan survives context compaction.

1. Create `doc/tasks/US-XXX-short-name/README.md`
2. **Deep investigation** — read all relevant source: renderers, models, script API wrappers, MCP
   handlers, type definitions, tests.
3. Write the document with sections: **Goal** (1-2 sentences), **Background** (existing code and
   patterns to follow), **Implementation plan** (step-by-step checklist with file paths, detailed
   enough to implement without re-reading the codebase), **Concerns / Open questions**,
   **Acceptance criteria**.
4. Add (or move) the dashboard entry under the relevant epic or "no epic", Active or Planned; the
   entry MUST link to the document; remove any old entry elsewhere.
5. Link to the epic if applicable (update the epic's task table).
6. Present the document to the user; highlight concerns.
7. **Wait for user review — do NOT implement** until the user says "let's implement".

Do not rush investigation; a missed pattern here means rework later.

### During implementation

- Update the task progress checklist
- Ask when uncertain
- Do NOT commit automatically — wait for the user to request commits

### Commit messages — co-author attribution

Every commit must attribute **every** agent that produced any part of the work (authoring,
investigation, review) — the committing agent is often not the authoring one, so attribution is the
committer's job. Trailers, exact casing:

- Claude → `Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>`
- Codex → `Co-authored-by: Codex <noreply@openai.com>`

A delegated task normally earns both, including when Codex only wrote the task document.

### Completing a task (user-initiated)

**Do NOT run completion steps automatically after implementation** — the user tests manually first
and may need more changes. Proceed only when the user says "let's complete the task" (or similar).

**Then read [standards/task-completion.md](standards/task-completion.md) in full and follow it. It is
mandatory, also for epics and for Rust crates.** The order: acceptance criteria → live smoke test →
`/review` → `/document` → `/userdoc` → translations → dashboard → ask before deleting a task folder.
Do not skip a step unless the user says so or that page says that it does not apply.

An epic is reviewed as a whole. Its tasks stay `[ ]` (implemented, not reviewed) until the skills have
run; `[x]` means reviewed. Review is mandatory before an epic closes.

#### Smoke test, not UI tests

- **Check every change** with `npm run typecheck`, `npm run lint` and a short live smoke test in the running
  Persephone: use the changed feature once the way a user does. Use your own pages and throwaway files, and
  close them afterwards.
- **Write tests.** Add a test for new behavior or a fixed bug where the suite can reach it, and rewrite or
  remove a test whose functionality changed or no longer exists.
- **Run individual tests only.** During a task or an epic an agent may run the tests it created, and existing
  tests that had to be rewritten because the implementation changed:
  `npm run test:ui -- --area <folder> --test "<name part>"`. Record the result in the task document, or say that
  the test has not been run. A skipped test proves nothing: add what it requires (`--with git`, for example)
  and look for "0 skipped".
- **Never run a full area or the full suite**, also not at completion or after `/review`. It takes too long. The
  full suite is an optional step before a release that runs only when the user asks for it.
- **Tests are an instrument to find bugs, not a goal.** After a full run, fix what it found and run only the failed
  tests again; when they pass, that is enough for a release. Don't propose another full run to be sure
  ([What the tests are for](standards/what-tests-are-for.md)).

#### Translations at completion

New or changed English messages in `src/shared/i18n/en/` reach **every** built-in pack in
`assets/languages/` before the task or epic closes: see
[task-completion.md](standards/task-completion.md#translations-at-completion).

## Documentation Map

| Need to...                    | Read...                                                |
|-------------------------------|--------------------------------------------------------|
| Understand architecture       | [architecture/overview.md](architecture/overview.md) |
| Find the file that owns a behavior | [architecture/key-files.md](architecture/key-files.md) — one page per area |
| Learn folder structure        | [architecture/folder-structure.md](architecture/folder-structure.md) |
| Add a setting, `app.*` / `page` member, shortcut, IPC method, menu or toolbar item, board event, URL scheme, … | [standards/how-to-add.md](standards/how-to-add.md) |
| Add a new editor              | [standards/editor-guide.md](standards/editor-guide.md) |
| Work with boards              | [architecture/boards.md](architecture/boards.md) |
| Work with another subsystem (data files, platform, MCP server, security, theming, …) | the page that [architecture/overview.md](architecture/overview.md#related-documentation) links |
| Modify the browser editor     | [architecture/browser-editor.md](architecture/browser-editor.md) |
| Write any UI (controls, lists, menus, dialogs, styles, names) | [`src/renderer/controls/CLAUDE.md`](../src/renderer/controls/CLAUDE.md); a dialog, a shared view: [standards/component-guide.md](standards/component-guide.md) |
| Decide where UI code goes     | [standards/where-ui-code-lives.md](standards/where-ui-code-lives.md) |
| Work with context menus       | [architecture/context-menu.md](architecture/context-menu.md) |
| Work with drag-and-drop       | [architecture/trait-system.md](architecture/trait-system.md) |
| Build complex components      | [standards/model-view-pattern.md](standards/model-view-pattern.md) |
| Understand state management   | [architecture/state-management.md](architecture/state-management.md) |
| Work with pages/tabs          | [architecture/pages-architecture.md](architecture/pages-architecture.md) |
| Address a UI element / add `data-name` | [architecture/ui-element-contract.md](architecture/ui-element-contract.md) |
| Write agent-facing `call` text (members, `$help`, cautions) | [standards/ai-vision-descriptors.md](standards/ai-vision-descriptors.md) |
| Add sidebar panels            | [architecture/secondary-views.md](architecture/secondary-views.md) |
| Work with scripting system    | [architecture/scripting.md](architecture/scripting.md) |
| Work with capabilities (board/platform/agent) | [architecture/capabilities.md](architecture/capabilities.md) |
| Check coding style            | [standards/coding-style.md](standards/coding-style.md) |
| Run or add UI integration tests | [integration-test/README.md](../integration-test/README.md); the contract: [standards/integration-tests.md](standards/integration-tests.md) |
| Complete a task or an epic    | [standards/task-completion.md](standards/task-completion.md) |
| Set up Linux development in WSL | [linux-development.md](linux-development.md) |
| Write or split a guide page   | [standards/guide-structure.md](standards/guide-structure.md) |
| Add or update translated UI text | [standards/localization.md](standards/localization.md) |
| See active/planned work       | [active-work.md](active-work.md) |
| See future ideas              | [tasks/backlog.md](tasks/backlog.md) |
| Publish a new build           | [standards/release-process.md](standards/release-process.md) |
| Test MCP documentation        | [qa/README.md](../qa/README.md) (including [surface QA](../qa/surfaces/README.md)) |
| User documentation            | [assets/guides/index.md](../assets/guides/index.md) |

The browser, scripting, editors, pages and secondary-views pages are routers: read one, then the page it names.

## Project Overview

Persephone (formerly js-notepad) is a Windows Notepad replacement for developers: Electron + Monaco
Editor, extending classic notepad with code editing and a JavaScript/TypeScript execution environment.

**Design philosophy:** core stays fast and lightweight; editors load on demand via async imports;
developer-focused data tooling; the app is a container — users bring integrations via Node.js/npm.

**Key features:** Monaco editor (IntelliSense, multi-cursor, compare), script executor (`page`
object transforms content), grid editors (JSON/CSV with sorting/filtering/Excel paste), markdown
preview, and the bundled REST Client board for `.rest.json` collections.

## Tech Stack

- **Runtime:** Electron 44 — [Castlabs ECS](https://github.com/castlabs/electron-releases) fork with Widevine DRM (nodeIntegration: true, contextIsolation: false)
- **Frontend:** framework-free `VanillaView` classes with the components of persephone-ui-kit, a git submodule in `/ui-kit` (empty: `git submodule update --init`); no React
- **Editor:** Monaco
- **State:** custom reactive primitives (TOneState, TGlobalState, TComponentState, TModel)
- **Build:** Vite 8 (rolldown) — `scripts/dev.mjs` (dev + HMR), `scripts/build-prod.mjs`, electron-builder
- **Styling:** static/co-located CSS in layers; no Emotion

## Commands

```bash
npm start           # Development mode (Vite dev server + HMR)
npm run dist        # Build NSIS installer + ZIP
npm run dist:publish # Build and publish to GitHub Releases (draft)
npm run lint        # ESLint, describe tables, import cycles, document links, page sizes and names, key-files pages, bundled-board copies and repeated test helpers
npm run typecheck   # TypeScript checks plus the strictNullChecks gate in scripts/typecheck-strict.mjs
```

If an existing install does not pick up the git-pinned Electron upgrade, a plain `npm install`
may leave the old package in place and skip its binary download. For the current pin, run
`npm install --save-dev electron@github:castlabs/electron-releases#v44.9.3+wvcus`, then
`node node_modules/electron/install.js` to download the runtime.

## Where Things Are

| Folder | Holds | Start with |
|--------|-------|------------|
| `/src/main` | Electron main process | |
| `/src/ipc` | Inter-process communication | |
| `/src/shared` | Types and rules that both processes use | `types.ts` (`IEditorState`) |
| `/src/renderer/api` | Object Model: `app.settings`, `app.pages`, `app.fs`, `app.proc`, … | `app.ts`; tabs: `pages/PagesModel.ts`, one tab: `pages/PageModel.ts`; files: `fs.ts`; events: `events/EventChannel.ts` |
| `/src/renderer/ui` | Application shell: MainPage, tabs, sidebar, dialogs | |
| `/src/renderer/editors` | ALL editors (text, grid, markdown, compare, board, …) | `base/EditorModel.ts`, `base/editorRegistry.ts`, `base/editor-matchers.ts` (file → editor) |
| `/src/renderer/content` | Content delivery: providers, transformers, pipes | |
| `/src/renderer/scripting` | Script execution, wrappers, editor facades, worker | |
| `/src/renderer/automation` | Path-based browser-like automation, CDP, snapshots | |
| `/src/renderer/audio` | Hidden audio window, capture sources, playback, DSP | |
| `/src/renderer/view` | What every view is built on: `VanillaView`, keyed lists, slots, pooled rows | `vanilla-view.ts` |
| `/src/renderer/controls` | What Persephone adds to the kit: small views, dialogs, menus, panel and text helpers, the files that load the kit | [`CLAUDE.md`](../src/renderer/controls/CLAUDE.md) |
| `/src/renderer/components` | Shared views that need the application: icons, file lists, trees, page manager | [`CLAUDE.md`](../src/renderer/components/CLAUDE.md) |
| `/src/renderer/core` | State primitives (`state/`), utilities (`utils/file-path.ts` for paths) | |
| `/src/renderer/theme` | Styling | `color.ts` (color tokens) |
| `/boards-assets` | Recommended-components catalog for Boards | |
| `/ui-kit` | Submodule persephone-ui-kit; has its own rules and repository | `packages/core/docs/index.md` |
| `/assets` | Static assets: `guides/` (user guides, shipped inside the app: About page and `F1`), board templates, agent files | |
| `/doc` | Developer documentation; epics in `/doc/epics` | |
| `/.agents/skills` | Canonical shared skills: review, document, userdoc | |
| `/.claude/skills` | Claude-only skills, and pointers to the three shared ones | |

This table stays short. New or changed key files go into the pages of
[key-files.md](architecture/key-files.md).

## Refactoring guardrails

The [2026-11 roadmap](reviews/archive/refactoring-roadmap.md) and the
[2026-12 review](reviews/archive/refactoring-review-2026-12.md) removed duplicated rules, protocols and teardown lists; the
[code review of 2026-12-21](reviews/code-review-2026-12-21.md) removed the causes of lost data. These
keep them from coming back; a plan or change that breaks one is sent back:

1. **No new protocol code.** A new cross-process message uses the shared primitives for its boundary (service
   channel, `PendingRequests`, the wire error, the typed RPC, the frame method maps). A new correlator, ack window or
   error envelope is a review blocker.
2. **Board rules live in `src/shared/board/` and the board registries.** No `kind === "legacy"` branch, manifest
   reader, root normalizer or "trusted or bundled" check anywhere else.
3. **God files only shrink** (2026-11 roadmap §2.3, 2026-12 review §3.8). A feature that needs a home gets a new
   collaborator class with one job.
4. **Plans name the owner.** Every plan says which module owns each new rule and which existing helper it reuses.
   A special case at a call site where an extension point exists (editor sources, switch strategies, traits, open
   interceptors) is sent back.
5. **Fix import direction, do not dodge it.** The error-level import zones in `eslint.config.mjs` must pass; they are
   the enforced half of the "Dependency Rules" in [architecture/overview.md](architecture/overview.md). There is no
   runtime import cycle in `src/` (`scripts/import-cycles-check.mjs`, no allowlist); move the code to its owner. No
   `await import()` to break a cycle, no wrapper module whose only job is getting past a zone, and a new zone exception
   states its reason in the config and in `overview.md`.
6. **A `window.persephone` change bumps `BOARD_BRIDGE_VERSION`** and adds a history line.
7. **Strict folders stay strict.** Folders listed in `scripts/typecheck-strict.mjs` must pass `strictNullChecks`
   (`npm run typecheck`). Fix the declared type first; a `!` needs a one-line reason; a null-check fix never changes a
   runtime condition. Add a folder to the list only when it reports zero errors.
8. **A rule used twice gets a name.** Call the owner's function instead of re-spelling the condition from raw fields:
   for example `treeActionPolicy`, `hrefKey` / `treeItemKey`, `boardGitCatalog.owningSourceKey`, `pageOwnerOf`,
   `featureUnavailableReason`. A new rule gets one named function in its owner module.
9. **Extract on the second copy.** A second service of the same kind extracts the shared part from the first instead of
   copying it, as `src/main/git/`, `main-channel-table.ts`, `write-session-lifecycle.ts` and `provider-wire.ts` did.
10. **Member facts live on the descriptor.** Wait limits and sensitivity are declared through
    `src/shared/ai-vision-call-policy.ts`, and a browser member's tier (`open` / `page` / `test`) on its row. No
    transport, log or runner keeps a path-regex list of members. `scripts/describe-tables-check.mjs` (in `npm run lint`)
    fails on drift.
11. **Resources register with a declared scope.** A board resource registers its disposal with `BoardConnectionScope`
    (one frame) or `BoardOwnerScope` (one board editor); a resource of a service process joins
    `ModuleServiceProcess.scope`; a browser tab resource joins
    `BrowserEditor.tabReleased` and keeps its per-tab state in one record (as `PageRemoteTabState` does). Adding a
    step to a hand-kept teardown list is sent back.
12. **Platform branches live in backends.** Feature code asks a backend (`selectPlatformBackend`) or the feature table.
    The `platform-check/no-scattered-platform-checks` ESLint rule fails any `isLinux` / `isWindows` / `isMac` /
    `process.platform` outside the platform modules and backends; its `platformChecks` allowlist only shrinks, and each
    entry states its reason. See [standards/coding-style.md](standards/coding-style.md#platform-specific-behavior).
13. **Check after waiting.** Code that writes state after an `await` first checks that its input is still current:
    `LatestRequest` for loads that can overtake each other, `takeSnapshot` / `isCurrent` (`document-state.ts`) for a
    document, the ticket of `PageLeave` for a navigation.
14. **Never replace what the user did not name.** Creating and renaming fail on an existing target (`resolveNewChild`,
    `fs.rename` with `noReplace`). Replacing needs a question that names the file. A new file is fully in place before the
    old one goes (`src/shared/node/durable-file.ts`).
15. **Unreadable is not empty.** Data files go through the durable stores: `JsonFileStore` in main (with `LockedList` for a
    list), `watched-data-file.ts` or `data-files.ts` in the renderer. They write atomically; an unreadable file is kept and
    reported, a locked one is never overwritten.
16. **Take over before letting go.** Moving a document, page or session between owners either finishes or leaves the old
    owner intact: `transferHostInto` for a document, `PageTransfer` with main's `page-move.ts` for a page.
17. **A test does what the user does.** It opens the file, presses the key and reads the file on disk the way a user would.
    A fixed bug gets a test that fails without the fix.

## Critical Patterns

### 1. Dynamic Imports for Editors
Always `import()` editor code (keeps code splitting):
```typescript
// Good
const { ArchiveEditorView } = await import("../archive/ArchiveEditorView");
// Bad — increases bundle size
import { ArchiveEditorView } from "../archive/ArchiveEditorView";
```

### 2. Script Context (`page`, `app`, `io`)
Scripts read and write `page.content` and `page.grouped`, reach an editor through its typed facade (`page.editor`, after
`page.editorSwitches.switchTo("grid-json")` for example), and build pipes with `io.createPipe(...)`. Examples:
[globals.md](architecture/scripting/globals.md) and [assets/guides/scripting](../assets/guides/scripting/index.md).

### 3. Grouped Pages
Two tabs can be grouped side-by-side; accessing `page.grouped` auto-creates the grouped page;
script output goes to it.

### 4. State Management
Object Model APIs in `/src/renderer/api/`; state primitives in `/src/renderer/core/state/`;
see [state-management.md](architecture/state-management.md).

### 5. Content Delivery Pipeline
Every open goes through three layers that enrich one `ILinkData`: parsers (`openRawLink`) → resolvers (`openLink`) →
the open-actions dispatcher or the open handler. Content comes from a pipe: `createPipe(provider, ...transformers)`.
`SourceSync` saves and reloads a text host, `EditorDraftStore` keeps unsaved drafts. Read
[content-pipeline.md](architecture/content-pipeline.md) (open) and [text-documents.md](architecture/text-documents.md) (load, save) before you change it.

### 6. Event Channels
`EventChannel.send()` is synchronous, freezes the event, and calls subscribers FIFO. Its
`sendAsync()` pipeline awaits subscribers newest-first, letting late subscribers (e.g. the open
handler) intercept before earlier ones; it stops when the event is marked handled.

## Coding Standards (Quick Reference)

- **TypeScript** for all new code
- **Static/co-located CSS** for native views; editor-owned generated-content and integration styling in scoped local CSS
- **Framework-free renderer views** — use `VanillaView` classes and explicit model/view lifecycles
- **Direct imports** over barrel imports (avoids circular deps)
- **Meaningful names** — descriptive, no abbreviations
- **No hardcoded colors** — only `import color from "../../theme/color"`; never hex, `rgb()`/`rgba()`, or named colors. Missing color → add to `color.ts` and all themes in `/src/renderer/theme/themes/`.
- **No direct `require("path")`** — use `file-path` (`/src/renderer/core/utils/file-path.ts`); only `file-path.ts` itself imports `path`.
- **No hand-rolled error stringification** — a caught value is `unknown`; use `errMessage(e, fallback?)` from `/src/shared/utils.ts`, never `e instanceof Error ? e.message : String(e)` or `(e as Error).message`. If the whole catch is "toast and carry on", use `guard(label, fn)` from `/src/renderer/core/utils/guard.ts`.
- **No direct `require("fs")`** — use `app.fs` (`/src/renderer/api/fs.ts`); only `fs.ts` and documented exceptions (see `coding-style.md`).

Complete standards: [standards/coding-style.md](standards/coding-style.md).
