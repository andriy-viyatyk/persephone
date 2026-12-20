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
- **Task completed:** mark `[x]` and follow completion rules (standalone → completed.md; epic task → stays until epic completes).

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

> Canonical `/review`, `/document`, `/userdoc` skill definitions live in
> [`.agents/skills/`](../.agents/skills/). Codex discovers them natively and spawns one sub-agent
> per skill per [AGENTS.md](../AGENTS.md); Claude Code runs them as slash commands via thin
> wrappers in `.claude/skills/`.

**Rust implementations (`mneme/`, `launcher/`, `snip-tool/`):** skip `/review` (no Rust rules) and
`/userdoc` (standalone binaries, not user-facing UI); verify `cargo build --release` and
`cargo test` instead. Run `/document` only if a developer doc needs a pointer to new top-level
structure — the crate's own `README.md` is its primary documentation.

#### Standalone tasks (no epic)

1. Verify acceptance criteria
2. Run the UI tests for the affected areas and fix the failures — see [UI tests at completion](#ui-tests-at-completion)
3. Run `/review` — validate against architecture docs; if it changed code, rerun step 2's selection
4. Run `/document` — update developer docs in `/doc/`
5. Run `/userdoc` — update the user-facing guides in `/assets/guides/`
6. Translate new UI text — see [Translations at completion](#translations-at-completion)
7. Update dashboard: mark `[x]`, move to [tasks/completed.md](tasks/completed.md), remove from dashboard
8. Task folder cleanup (if any): **ask user before deleting**

Steps 2-6 are mandatory unless the user explicitly says to skip.

Work that edits `assets/guides/` also passes `npm run guides:check` (page limit 20,000 characters, hubs
10,000; see [standards/guide-structure.md](standards/guide-structure.md)).

#### Epic tasks — deferred review model

`/review`, `/document`, `/userdoc` are scoped to the **epic**, not individual tasks (avoids
re-reviewing the same code).

- **Task within an epic completed:** verify acceptance criteria; keep it `[ ]` on the dashboard;
  do NOT run the skills unless the user asks.
- **User requests review mid-epic** ("review done tasks"): run the UI tests for the areas those
  tasks touched (below), then the three skills over all implemented-but-unreviewed tasks, then mark
  them `[x]`.
- **Completing the epic:** run the UI tests for the areas the epic's unreviewed tasks touched, then
  the skills for those tasks, and mark them `[x]`; translate new UI text (below); move the entire
  epic block to [epics/completed.md](epics/completed.md) and remove from dashboard; ask before
  deleting task folders.

**Summary:** `[ ]` = implemented but unreviewed; `[x]` = reviewed. Review is mandatory before an
epic closes.

#### UI tests at completion

The UI suite ([standards/integration-tests.md](standards/integration-tests.md)) runs long, so it is
a completion step, not an implementation step:

- **During implementation:** do not run the suite or whole areas. A test the task adds or rewrites
  may be run on its own (its module with `--area`) to check that it works.
- **At completion:** run every area the work touched, plus the areas of tests it added or changed,
  in one `npm run test:ui -- --area <prefixes> --keep-open` run (add `--with git`, `network` and so
  on when those tests need it). Fix the app when it is wrong and the test when the change made it
  out of date; never bend an assertion to current behavior. Rerun the failures until green, then the
  whole selection once more.
- **Order:** tests before `/review`, so the review also sees the fixes the tests forced. If
  `/review` changes code, rerun the selection.
- The full suite runs only when the user asks.

#### Translations at completion

If the work added or changed English catalog messages in `src/shared/i18n/en/`, add them to
**every** built-in pack in `assets/languages/` before the task or epic closes, following
[standards/localization.md](standards/localization.md), the
[language-pack guide](../assets/guides/agents/languages.md) and its glossary (copy the current
`hashEnglishMessage()` value into `source`). Done means `npm run i18n:check` reports every pack
complete (`N/N`) with no stale hashes. Work that changed no catalog messages skips this step.

## Documentation Map

| Need to...                    | Read...                                                |
|-------------------------------|--------------------------------------------------------|
| Understand architecture       | [architecture/overview.md](architecture/overview.md) |
| Learn folder structure        | [architecture/folder-structure.md](architecture/folder-structure.md) |
| Add a new editor              | [standards/editor-guide.md](standards/editor-guide.md) |
| Modify the browser editor     | [architecture/browser-editor.md](architecture/browser-editor.md) |
| Add a UI component            | [standards/component-guide.md](standards/component-guide.md) — see also [`src/renderer/uikit/CLAUDE.md`](../src/renderer/uikit/CLAUDE.md) |
| UIKit vs components/ split    | [standards/uikit-vs-components-split.md](standards/uikit-vs-components-split.md) |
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
| Run or add UI integration tests | [standards/integration-tests.md](standards/integration-tests.md) |
| Set up Linux development in WSL | [linux-development.md](linux-development.md) |
| Write or split a guide page   | [standards/guide-structure.md](standards/guide-structure.md) |
| Add or update translated UI text | [standards/localization.md](standards/localization.md) |
| Styling / inline-style inventory | [architecture/styling-inventory.md](architecture/styling-inventory.md) |
| See active/planned work       | [active-work.md](active-work.md) |
| Find the file that owns a behavior | [architecture/key-files.md](architecture/key-files.md) |
| See future ideas              | [tasks/backlog.md](tasks/backlog.md) |
| Publish a new build           | [standards/release-process.md](standards/release-process.md) |
| Test MCP documentation        | [qa/README.md](../qa/README.md) (including [surface QA](../qa/surfaces/README.md)) |
| User documentation            | [assets/guides/index.md](../assets/guides/index.md) |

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
- **Frontend:** framework-free `VanillaView` classes; the shipped renderer has no React runtime
- **Editor:** Monaco
- **State:** custom reactive primitives (TOneState, TGlobalState, TComponentState, TModel)
- **Build:** Vite 8 (rolldown) — `scripts/dev.mjs` (dev + HMR), `scripts/build-prod.mjs`, electron-builder
- **Styling:** static/co-located CSS; no Emotion; editor-local CSS for generated content and third-party hosts

## Commands

```bash
npm start           # Development mode (Vite dev server + HMR)
npm run dist        # Build NSIS installer + ZIP
npm run dist:publish # Build and publish to GitHub Releases (draft)
npm run lint        # ESLint
npm run typecheck   # TypeScript checks plus the strictNullChecks gate in scripts/typecheck-strict.mjs
```

If an existing install does not pick up the git-pinned Electron upgrade, a plain `npm install`
may leave the old package in place and skip its binary download. For the current pin, run
`npm install --save-dev electron@github:castlabs/electron-releases#v44.9.3+wvcus`, then
`node node_modules/electron/install.js` to download the runtime.

## Folder Structure (Summary)

```
/src
  /main              # Electron main process
  /renderer          # VanillaView frontend
    /api             # Object Model — app.settings, app.pages, app.fs, app.proc, etc.
    /ui              # Application shell — MainPage, tabs, sidebar, dialogs
    /editors         # ALL editors (text, grid, markdown, compare, board, …)
    /content         # Content delivery — providers, transformers, pipes
    /audio           # Hidden audio window, reusable capture sources, playback, and DSP
    /scripting       # Script execution, wrappers, editor facades, worker
    /automation      # Path-based browser-like automation, CDP, snapshots
    /uikit           # Standalone component library (canonical home for reusable primitives)
    /components      # Persephone-coupled views/models (icons, page-manager, file-search, tree-provider, file lists, git-tree)
    /core            # State primitives, utilities
    /theme           # Styling
  /ipc               # Inter-process communication
/boards-assets       # Recommended-components catalog for Boards (manifest + 11 components, 10 skins)
/assets              # Static assets (board-template/, demo-board/, agent/, guides/, editor-types/, …)
/doc                 # Developer documentation
  /epics             # Epic tracking
/.agents
  /skills            # Canonical shared skills: review, document, userdoc (native Codex skills)
/.claude
  /skills            # Claude-only skills (persephone-codex-dev, mcp-test-agent, …) + thin pointer wrappers
                     # for the three shared skills above
```

The `/assets/guides/` corpus is the canonical in-app copy shipped inside the app; users read it in
the About page or with `F1`.

New reusable UI primitives go in `uikit/`; the four `components/` folders are persephone-coupled and
never receive new pure primitives — see
[standards/uikit-vs-components-split.md](standards/uikit-vs-components-split.md) and
[`src/renderer/uikit/CLAUDE.md`](../src/renderer/uikit/CLAUDE.md).
Full details: [architecture/folder-structure.md](architecture/folder-structure.md).

## Refactoring guardrails

The [2026-11 roadmap](reviews/archive/refactoring-roadmap.md) and the
[2026-12 review](reviews/refactoring-review-2026-12.md) removed duplicated rules, protocols and teardown lists. These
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
   the enforced half of the "Dependency Rules" in [architecture/overview.md](architecture/overview.md). No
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
    (one frame) or `BoardOwnerScope` (one board editor), each a `DisposableStore`; a browser tab resource joins
    `BrowserEditor.tabReleased` and keeps its per-tab state in one record (as `PageRemoteTabState` does). Adding a
    step to a hand-kept teardown list is sent back.
12. **Platform branches live in backends.** Feature code asks a backend (`selectPlatformBackend`) or the feature table.
    The `platform-check/no-scattered-platform-checks` ESLint rule fails any `isLinux` / `isWindows` / `isMac` /
    `process.platform` outside the platform modules and backends; its `platformChecks` allowlist only shrinks, and each
    entry states its reason. See [standards/coding-style.md](standards/coding-style.md#platform-specific-behavior).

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
```javascript
const data = JSON.parse(page.content);
const output = page.grouped;
output.content = JSON.stringify(result);
await output.editorSwitches.switchTo("grid-json");

// Typed editor access via facades
if (output.editor.id === "grid-json") {
    output.editor.addRows(5);
}

// Content pipe API — providers, transformers, events
const pipe = io.createPipe(new io.HttpProvider(url, { headers }));
const text = await pipe.readText();
await app.events.openRawLink.sendAsync(io.createLinkData(url));
```

### 3. Grouped Pages
Two tabs can be grouped side-by-side; accessing `page.grouped` auto-creates the grouped page;
script output goes to it.

### 4. State Management
Object Model APIs in `/src/renderer/api/`; state primitives in `/src/renderer/core/state/`;
see [state-management.md](architecture/state-management.md).

### 5. Content Delivery Pipeline
3-layer pipeline in `/src/renderer/content/`; one `ILinkData` object is enriched by each layer:
- **Layer 1 (Parsers):** reads `data.href`, sets `data.url` (`openRawLink` → `openLink`)
- **Layer 2 (Resolvers):** sets `data.pipe` (temporal) + `data.pipeDescriptor` (persisted) + `data.target`, or records a typed non-content `data.action`
- **Layer 3:** the open-actions dispatcher executes recorded non-content actions; content continues to the open handler, which consumes `data.pipe` and creates/navigates a page. `cleanForStorage(data)` builds `sourceLink` without transient actions.

Board `linkHandlers` claims enter this same scheme registry after content-provider claims and record a capability action pinned to the claiming board. Main chooses an existing page for that board across live windows when possible; delivery still uses the existing capability `open` route.

Content pipes (`IContentPipe`) compose a provider (data source) with transformers (data effects):
```typescript
const pipe = createPipe(new FileProvider(filePath), new ArchiveTransformer(entry));
const text = await pipe.readText();  // FileProvider → ArchiveTransformer → decode
```
TextFileIOModel uses dual pipes: primary (source file) + cache (auto-save). Pipe state persists in
`IEditorState.pipe` (`IPipeDescriptor`) for restore across restarts.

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

## Key Files

**Full index: [architecture/key-files.md](architecture/key-files.md)** — purpose→path lookup
for every subsystem, including design reasoning. Below is only the short list needed on almost any task.

| Purpose                     | File                                              |
|-----------------------------|---------------------------------------------------|
| Shared types (IEditorState) | `/src/shared/types.ts`                            |
| App object model            | `/src/renderer/api/app.ts`                        |
| Page/tab management         | `/src/renderer/api/pages/PagesModel.ts`           |
| Page container (tab)        | `/src/renderer/api/pages/PageModel.ts`            |
| Editor base class           | `/src/renderer/editors/base/EditorModel.ts`       |
| Editor registry             | `/src/renderer/editors/base/editorRegistry.ts`    |
| File→editor matchers        | `/src/renderer/editors/base/editor-matchers.ts`   |
| File operations             | `/src/renderer/api/fs.ts`                         |
| Path utilities              | `/src/renderer/core/utils/file-path.ts`           |
| State primitives            | `/src/renderer/core/state/`                       |
| Event channel system        | `/src/renderer/api/events/EventChannel.ts`        |
| UIKit library               | `/src/renderer/uikit/`                            |
| UIKit authoring rules       | `/src/renderer/uikit/CLAUDE.md`                   |
| Color tokens                | `/src/renderer/theme/color.ts`                    |

### Keeping the index current

When `/document` runs, new/changed key files go in [key-files.md](architecture/key-files.md) —
**not** the short list above. Add a row here only when a file is needed on most tasks; this file
must stay small enough to load every session.
