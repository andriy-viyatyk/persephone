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
  - [ ] US-2370: `script.execute` ran a failing expression script twice (found by EPIC-242). `ScriptEngine.execute` (`src/renderer/scripting/script-engine.ts`) tried a statement-free script as an expression inside a `try` that also covered the awaited result, so a runtime rejection fell through to the statement path and ran the script again (side effects twice, a second rejection). Fixed: the `try` now covers only the `new Function` compile, the one failure that means "not an expression". New UI test in `core/scripting` "a failing expression script runs once and reports its error" (fails with run count 2 without the fix)
  - [ ] US-2404: After a CDP debugger detach, the first `reload` / `navigateAndWait` on a browser test page loaded without the page's init scripts (found by EPIC-249). `armNavigationWait` re-attached the debugger without restoring init scripts and routes, and the navigation it waits for starts outside CDP, so `cdpSend`'s restore came after the new document. Fixed: `cdpWaits.armNavigationWait` (`src/main/cdp/cdp-waits.ts`) awaits `restoreBrowserTestTargetState` before arming. New UI test in `browser/navigation` "init scripts run on the first reload after a debugger detach" (fails without the fix)
  - [ ] US-2405: Passing only test-controller flags without `--test` (for example `--log x.txt`, `--retries 1`) showed the generic profile-error dialog and the process waited on it (found by EPIC-249). The startup catch in `src/main.ts` chose console output only when argv held `--test`. Fixed: it now asks the parser's own rule, `hasTestControllerArguments(startupArguments)`, so any controller flag prints "Test runner arguments: …" and exits 1. Checked live: `--log x.txt`, `--retries 1`, `--test-timeout 5` and `--test x --retries abc` each print the parser message and exit 1
  - [ ] US-2303: A Board Info page restored after a window restart came back as an "Empty" tab (seen in EPIC-229). The Board Info module's own `restoreFromDescriptor` (`src/renderer/editors/board-info/index.ts`) built the editor with a fresh id instead of `descriptor.id`, so the page's `assignMain(mainEditorId)` found no editor and the page was left with none. Fixed: the restore stamps the persisted id, as the Explorer, Clipboard and Boards restores do. New UI test in `boards/info` "Board Info opened from a board page is restored after a restart" (fails without the fix)
  - [ ] US-2353: A board tree page opened by `persephone.openTree` showed the tab title "Empty" (seen in EPIC-239). US-2247 taught `pageDisplayTitle` to name an editor-less board tree page, but the tab view (`PageTabView`) and the agent-facing `PageWrapper.title` never read it. Not the same cause as US-2303. Fixed: the rule is named `editorlessPageTitle` (`src/renderer/editors/explorer/page-explorer.ts`) and both use it. `boards/trees` openTree test now checks the agent title and the tab label (fails without the fix)
  - [ ] US-2410: Two `core/mcp` UI tests failed in `--attach` mode (found 2026-12-11 while investigating US-2406). An attached run scopes every path to `windows[N]`. (1) "method calls require an argument array…": a test-host gap — the window subtree names the method from its own root in the descriptor note, and `ctx.call` compared the note with the scoped path only, so the argument-array guard never fired; fixed in `src/test-host/context-operations.ts` (either path matches). (2) "the MCP call description and root help…" reads the tree root, which an attached run deliberately cannot reach (the test adapter scopes `rawCall` too), so it now declares `requires: ["launch"]`. `core/mcp`: owned 10/10, attached 9 passed + 1 skipped
  - [ ] US-2398: The board content-provider guide documented tree `stat()` as `{ exists, isDirectory, size?, mtime? }` only (found by EPIC-248). Added the bridge 1.66.0 fields to `assets/guides/boards/content-providers.md`, checked against `copyTreeStat` and the transfer code: `href` (also for a missing destination; needed for transfers and New File), `linkKind` (must agree with `isDirectory`; symlink handling) and `deleteMode` (folders only; recursive vs empty-only; without it a moved-out folder stays). `guides:check` passes
  - [ ] US-2409: The describe-table check did not cover five root namespaces (found by EPIC-250). Decided per namespace in `scripts/describe-tables-check.mjs`: new pairs `ISettings`, `ICapabilities`, `ITools`, `IToolsets` and `IAlerts` (19 → 24); the reader skips `<x>.members` of any `createElements(...)` result (settings' mapped element rows); allow-list entries for `ICapabilities.get` / `providers` / `invoke` (agents use `capabilities["<id>"]`) and the agent-only settings rows `browserProfiles` / `defaultBrowserProfile` / `sections`; added the missing `settings.language` row. New coverage rule: every `namespaces/*.ts` file is paired or listed in `NAMESPACE_FILES_WITHOUT_INTERFACE` with a reason (`events`, `clipboard`, `index`, `ui-elements`, `ui-guide`). Mutation-checked (an extra row and an unlisted file both fail). `ai-vision-descriptors.md` §9 updated

## Planned

- *(no epic)*
  - [ ] [US-2269: Promotion follow-ups (tracking)](tasks/US-2269-promotion-follow-ups/README.md) — what US-2265 left open: 3 maintainer waits + Glama rating, Glama Auto-Release and ai-vision npm keywords (user), optional articles/pitches
  - [ ] US-2391: UI test `capabilities/audio` "computer capture delivers the fake loopback fixture" fails on Linux (Ubuntu VM) on the baseline (found by EPIC-246; also fails on a HEAD copy before EPIC-246, passed on the VM on 2026-11-27): `openCapture({ source: "computer" })` returns an id but the capture indicator never shows (audio.test.mjs:158); no error in the main or console logs — not investigated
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
