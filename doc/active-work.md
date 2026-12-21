# Active Work Dashboard

Overview of all active and planned epics and tasks.

- Epic docs live in [`/doc/epics/`](epics/)
- Task details tracked in [`/doc/tasks/completed.md`](tasks/completed.md) after completion
- Ideas and future concepts in [`/doc/tasks/backlog.md`](tasks/backlog.md)

## Active


## Planned

- *(no epic)*
  - [ ] US-2436: Moving a tab to another window can read its cache before the source window saved it (found 2026-12-21 by US-2435): `src/main/page-move.ts` `movePageToWindow` sends `eMovePageOut` to the source without waiting, then immediately asks the target to `movePageIn`; the source's `movePageOut` awaits `page.saveState()` (PagesLifecycleModel.ts ~539) but nothing orders that before the target restores, so a pending cache write (unsaved text, US-2435 image annotations) can be missed. Proposed fix: make move-out an awaited typed `requestRenderer` request that completes `saveState()` before `movePageIn`; handle failure without deleting source data; keep board-owner transfer ordering. Needs a main-process restart and manual move testing; add a UI test for moving a marked image tab if the runner can drive a move
  - [ ] US-2433: Terminal sessions do not open in owned UI-test instances (found 2026-12-21 by US-2432): `capabilities["terminal.session"].open({})` (and `{ shell: "cmd" }` / `"powershell"`) returns `open-failed` ("The terminal process did not open successfully.") in an owned test instance, while the same call opens a shell in a `--open` dev instance. Owned instances redirect `LOCALAPPDATA` for every child (`src/main/test-mode/local-app-data.ts`); the terminal host or node-pty may depend on it — not investigated. When fixed, add a `boards/bundled` UI test that opens the bundled Terminal with `{ cwd }` and runs `pages[id].editor.app.tabs[0].run("echo …")` (US-2432 removed that test because it could not pass)
  - [ ] [US-2269: Promotion follow-ups (tracking)](tasks/US-2269-promotion-follow-ups/README.md) — what US-2265 left open: 3 maintainer waits + Glama rating, Glama Auto-Release and ai-vision npm keywords (user), optional articles/pitches
  - [ ] US-2391: UI test `capabilities/audio` "computer capture delivers the fake loopback fixture" fails on Linux (Ubuntu VM) on the baseline (found by EPIC-246; also fails on a HEAD copy before EPIC-246, passed on the VM on 2026-11-27): `openCapture({ source: "computer" })` returns an id but the capture indicator never shows (audio.test.mjs:158); no error in the main or console logs — not investigated
  - [ ] [US-2139: Board hotkeys](tasks/US-2139-board-hotkeys/README.md) — recorded idea, not investigated: a board declares an action with a default hotkey, the user can rebind it, and it works with no board page open
  - [ ] US-2429: Linux UI tests hang behind a locked GNOME login keyring (found 2026-12-20 in the Ubuntu VM): every persistent session of a dev/test instance (`defaultSession`, `persist:browser-*`) blocks its first network request until the keyring unlock prompt is answered, so all browser-page navigations and catalog fetches time out (in-memory partitions work). Workaround: type the VM password into the prompt once per boot. Proposed fix, not investigated: owned test instances on Linux pass Chromium's `--password-store=basic` (through the Linux platform backend), since the test profile is throwaway; then drop the unlock step from `doc/linux-development.md`
  - [ ] US-2430: UI tests `boards/catalog` "rolls back then updates an open installed board…" and "confirming catalog uninstall removes files…" fail on the Ubuntu VM (pass on Windows; found 2026-12-20): `ctx.app.boards.installPublished(…)` / `uninstallBoard(…)` are awaited for their final value while their confirmation dialog ("Board is open", "Delete board") opens, and on the slower VM the call reply comes back as `{ pending: true }` (the action waits on a dialog), which the test host turns into "is still pending". Not investigated: decide whether such calls should be made with `{ dialog: true }` and their outcome read from state afterwards (as the site-extension update test does), or whether the app's pending reply is too eager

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
