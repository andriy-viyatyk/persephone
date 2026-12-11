# Active Work Dashboard

Overview of all active and planned epics and tasks.

- Epic docs live in [`/doc/epics/`](epics/)
- Task details tracked in [`/doc/tasks/completed.md`](tasks/completed.md) after completion
- Ideas and future concepts in [`/doc/tasks/backlog.md`](tasks/backlog.md)

## Active

- *(no epic)*
  - [ ] US-2324: Two UI tests failed on the baseline (found by EPIC-233). `boards/catalog` "rolls back then updates…": an app bug since EPIC-230. Default-catalog entries from `projectPublishedCatalog` lacked `isDefault`, so `getBoardUpdateForEntry` never offered an update to a ZIP-installed board (`searchPublished`, `boards.list`, Tools hub "Update available"); the entry now carries `isDefault` and the three call sites that re-added it pass the entry as is. The ZIP branch of `selectBoardOffer` also now selects the update's version, as the git branch does (the documented `searchPublished` `version`). `capabilities/terminal` "warns when the folder disappears": the test still expected the pre-US-2318 wording "Not a folder"; it now checks "Folder not found". Implemented; `boards`, `tools/tools-hub` and `capabilities/terminal` green (142 tests)
  - [ ] US-2339: UI test `boards/extensions` "a real iframe anchor reaches the claimant" failed intermittently with "app is not a member of BoardEditor" (found by EPIC-237). A test race, not an app bug: a link opens the handler board's page, and the board exposes `app` from its own script a moment later, while `waitFor` does not retry call errors. All 12 link-handler tests shared it (a 1.5 s delayed `expose` in the fixture failed all 12). The read helpers in `link-handlers.test.mjs` now treat that one error as "nothing received yet". Implemented; `boards/extensions` green with the delay and without
  - [ ] US-2390: UI test `tools/settings-page` "Settings Content tree navigation and panel scroll-spy stay in sync" failed (found by EPIC-246). The test was wrong, not the app: the scroll-spy did select the last section, but the Content tree only draws rows in view (548 px of rows in a 492 px test window), and by the user's EPIC-111 requirement the tree never scrolls with the panels, so the last row was never drawn. The test now scrolls the tree to the bottom, as a user would, before checking `aria-selected`. Implemented; `tools/settings-page` green

## Planned

- *(no epic)*
  - [ ] US-2409: Describe-table check does not cover five root namespaces (found by EPIC-250): `settings` (its element rows come from `settingsElements.members.map(...)`, which the AST reader in `scripts/describe-tables-check.mjs` does not follow; the descriptor also has `browserProfiles` / `defaultBrowserProfile` / `sections` rows that `ISettings` lacks and lacks `ISettings.language`), `capabilities`, `tools` and `events` (descriptors with no plain `members:` list) and `clipboard` (no `.d.ts` interface). Decide per namespace: teach the reader the shape, add the missing row / interface member, or allow-list with a reason — not investigated further
  - [ ] [US-2269: Promotion follow-ups (tracking)](tasks/US-2269-promotion-follow-ups/README.md) — what US-2265 left open: 3 maintainer waits + Glama rating, Glama Auto-Release and ai-vision npm keywords (user), optional articles/pitches
  - [ ] US-2391: UI test `capabilities/audio` "computer capture delivers the fake loopback fixture" fails on Linux (Ubuntu VM) on the baseline (found by EPIC-246; also fails on a HEAD copy before EPIC-246, passed on the VM on 2026-11-27): `openCapture({ source: "computer" })` returns an id but the capture indicator never shows (audio.test.mjs:158); no error in the main or console logs — not investigated
  - [ ] US-2303: A Board Info page restored after a window restart comes back as an "Empty" tab (seen in EPIC-229; likely the source of the "Empty" tabs EPIC-227 left) — not investigated
  - [ ] US-2353: A board tree page opened by `persephone.openTree` shows the tab title "Empty" instead of the tree's name (seen in EPIC-239 live checks on the demo board's "open demo/mem tree"; unchanged with US-2352's title lookup reverted, so not caused by it; may share a cause with US-2303) — not investigated
  - [ ] US-2398: The board content-provider guide (`assets/guides/boards/content-providers.md`) documents tree `stat()` as `{ exists, isDirectory, size?, mtime? }` only; the optional fields bridge 1.66.0 added (`href`, also for a missing destination; `linkKind`; directory `deleteMode`) are mentioned only in `agents/boards/bridge-versions.md`, which points at the guide for details. Without a stat `href`, a writable board tree cannot be a transfer destination or offer New File ("cannot resolve a destination href"), and without `deleteMode` a moved-out folder stays (found by EPIC-248) — not investigated
  - [ ] US-2404: After a CDP debugger detach, the first `reload` / `navigateAndWait` on a browser test page loads without the page's init scripts (found by EPIC-249; same before the epic): `armNavigationWait` re-attaches the debugger without running `restoreBrowserTestTargetState` (`src/main/cdp/cdp-page-test-features.ts`), and the reload is a webview reload, not a `cdpSend`, so the restore runs only on the next CDP command. Routes survive (the attach hook restores them). Likely fix: restore on every attach path, or in `armNavigationWait` before arming — not investigated further
  - [ ] US-2405: Passing only test-controller flags without `--test` (for example `--log x.txt`, `--retries 1`) makes `src/main.ts` show the generic profile-error dialog (its catch prints the parser message "Test-mode options require --test …" only when `--test` is present) and the process waits on that dialog instead of printing the error and exiting 1 (found by EPIC-249; US-2401 made `--log`, `--log-dir` and `--rerun-failed` reach this path too, the other flags did before) — not investigated
  - [ ] US-2410: Two `core/mcp` UI tests fail in `--attach` mode (found 2026-12-11 while investigating US-2406; they pass in owned runs): "the MCP call description and root help expose the live object-model namespaces" gets the Window help from `$help` instead of the root help (mcp.test.mjs:29, attach scopes calls to the test window), and "method calls require an argument array…" gets no error from `ctx.call("ui.alerts.list")` without an argument array (mcp.test.mjs:183). Decide per test: attach-aware assertions or `requires: ["launch"]` — not investigated further
  - [ ] US-2370: `script.execute` runs a failing expression script twice (found by EPIC-242): `ScriptEngine.execute` (`src/renderer/scripting/script-engine.ts`) wraps the awaited expression result in the `try` meant for "not an expression", so a runtime rejection re-runs the script through the statement path — side effects happen twice, the call reports `"undefined"` with `isError: false`, and the second rejection shows an "Unhandled promise rejection" alert. Repro and fix idea: backlog "`script.execute` can drop an async IIFE's value and its rejection"
  - [ ] [US-2139: Board hotkeys](tasks/US-2139-board-hotkeys/README.md) — recorded idea, not investigated: a board declares an action with a default hotkey, the user can rebind it, and it works with no board page open

## Scheduled

Tasks that must not start before a date. When the date arrives, move the entry to **Active** (or
**Planned**) and investigate it as usual.

- [ ] **2027-01-03** — [US-1609: Remove the legacy (undeclared) board permission fallback](tasks/US-1609-remove-legacy-board-permissions/README.md) — ends the EPIC-119 / US-1608 deprecation period
- [ ] **2027-02-01** — [US-1757: Upgrade Castlabs Electron (recurring)](tasks/US-1757-castlabs-electron-upgrade/README.md) — recurring every ~3 months; when picked up, first schedule the next round (step 0 of the doc)
- [ ] **2027-02-15** — [US-2019: Dependency refresh (recurring)](tasks/US-2019-dependency-refresh/README.md) — recurring every ~3 months; when picked up, first schedule the next round (step 0 of the doc). Watch list includes TypeScript 7

Recorded epic ideas live in [`tasks/backlog.md`](tasks/backlog.md).

---

## How This Dashboard Works

### Structure

Each section (Active / Planned) lists epics as top-level items and tasks as sub-items:

```
- **EPIC-XXX** — [Title](epics/EPIC-XXX.md)
  - [ ] US-YYY: Task title
  - [x] US-ZZZ: Completed task title
- *(no epic)*
  - [ ] US-AAA: Standalone task
```

### Scheduled work

The **Scheduled** section holds tasks with a not-before date, written as `**YYYY-MM-DD**` at the
start of the entry and sorted by date. Agents reading the dashboard should mention any entry whose
date has passed. When it is due, move it to Active or Planned.

### Starting work

1. Move an epic or task from **Planned** to **Active**
2. Mark the task `[ ]` → `[x]` when done

### Completing a standalone task (no epic)

1. Mark task `[x]` in Active section
2. Move it to [`/doc/tasks/completed.md`](tasks/completed.md)
3. Remove from this dashboard

### Completing an epic

1. All tasks under the epic should be `[x]`
2. Move the entire epic block (with tasks) to [`/doc/epics/completed.md`](epics/completed.md)
3. Remove from this dashboard

### Creating new work

- **New epic:** Add to Planned with link to its doc in `/doc/epics/` — but only when it is
  genuinely next up. An epic that is a recorded idea rather than scheduled work belongs in
  [`/doc/tasks/backlog.md`](tasks/backlog.md) under "Recorded Epics", with its doc's
  **Status** set to `Backlog`. Move it here when work is about to start.
- **New task (with epic):** Add as sub-item under the epic
- **New task (standalone):** Add under `*(no epic)*`

### Task ID Format

`US-XXX` — sequential number. `EPIC-XXX` — sequential number.
