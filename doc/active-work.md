# Active Work Dashboard

Overview of all active and planned epics and tasks.

- Epic docs live in [`/doc/epics/`](epics/)
- Task details tracked in [`/doc/tasks/completed.md`](tasks/completed.md) after completion
- Ideas and future concepts in [`/doc/tasks/backlog.md`](tasks/backlog.md)

## Active

- *(no epic)*
  - [ ] US-2716: No "Settings" heading above the Settings page, the page tab shows the name already (`SettingsView`); implemented, smoke-tested, not reviewed yet
  - [ ] US-2717: A local `npm run dist` packs only the build output of `.vite`, not dev logs and leftover folders (`electron-builder.yml`); implemented, an installer built with the same file list has the normal size, not reviewed yet
  - [ ] US-2718: Fixes from the full UI test runs on Windows and Ubuntu: Ctrl+A no longer acts on a hidden page, a page that was just shown does not take the keyboard from the open Menu Bar, a log page opened again right after it was closed keeps its draft, and a new browser profile does not get the permissions or the stopped session of a deleted one with the same name, and a Tor page opened from a link no longer puts the caret in the address bar while Tor connects; outdated or wrong tests corrected, 5 new ones; on Linux the right button moves an image while drawing (persephone-ui-kit); implemented, affected tests pass, not reviewed yet

## Planned

- *(no epic)*
  - [ ] [US-2269: Promotion follow-ups (tracking)](tasks/US-2269-promotion-follow-ups/README.md) — what US-2265 left open: 3 maintainer waits + Glama rating, Glama Auto-Release and ai-vision npm keywords (user), optional articles/pitches
  - [ ] [US-2139: Board hotkeys](tasks/US-2139-board-hotkeys/README.md) — recorded idea, not investigated: a board declares an action with a default hotkey, the user can rebind it, and it works with no board page open
  - [ ] [US-2719: A clear mark on the active tab of a browser page](tasks/US-2719-browser-active-tab-mark/README.md) — recorded idea, not investigated: in the narrow tab list the active tab is hard to find when several tabs have the same icon; decided: a border in the accent color around it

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

### Starting and completing work

Move an epic or task from **Planned** to **Active** when it starts. `[ ]` means not reviewed, `[x]` means reviewed.
The completion steps are in [standards/task-completion.md](standards/task-completion.md).

### Creating new work

- **New epic:** Add to Planned with link to its doc in `/doc/epics/` — but only when it is
  genuinely next up. An epic that is a recorded idea rather than scheduled work belongs in
  [`/doc/tasks/backlog.md`](tasks/backlog.md) under "Recorded Epics", with its doc's
  **Status** set to `Backlog`. Move it here when work is about to start.
- **New task (with epic):** Add as sub-item under the epic
- **New task (standalone):** Add under `*(no epic)*`

### Task ID Format

`US-XXX` — sequential number. `EPIC-XXX` — sequential number.
