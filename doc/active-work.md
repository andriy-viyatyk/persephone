# Active Work Dashboard

Overview of all active and planned epics and tasks.

- Epic docs live in [`/doc/epics/`](epics/)
- Task details tracked in [`/doc/tasks/completed.md`](tasks/completed.md) after completion
- Ideas and future concepts in [`/doc/tasks/backlog.md`](tasks/backlog.md)

## Active

- *(none)*

## Planned

- *(no epic)*
  - [ ] [US-2269: Promotion follow-ups (tracking)](tasks/US-2269-promotion-follow-ups/README.md) — what US-2265 left open: 3 maintainer waits + Glama rating, Glama Auto-Release and ai-vision npm keywords (user), optional articles/pitches
  - [ ] US-2303: A Board Info page restored after a window restart comes back as an "Empty" tab (seen in EPIC-229; likely the source of the "Empty" tabs EPIC-227 left) — not investigated
  - [ ] [US-2139: Board hotkeys](tasks/US-2139-board-hotkeys/README.md) — recorded idea, not investigated: a board declares an action with a default hotkey, the user can rebind it, and it works with no board page open
  - [ ] [US-2288: Built-in git and git-based board catalogs](tasks/US-2288-built-in-git-board-catalogs/README.md) — investigated 2026-12-06, see [git-board-catalogs-roadmap.md](reviews/git-board-catalogs-roadmap.md): bundle git (dugite-native); board catalogs become git repos (several sources, branch per source), versions are git tags (the existing `<id>-v<semver>` tags, so zip installs are adopted without reinstall), install maps one board folder onto today's install folder; publish a local board and switch tags/branches/commits from Board Info. Epic 1 [EPIC-225](epics/EPIC-225.md) completed 2026-12-06; epic 2 [EPIC-226](epics/EPIC-226.md) completed 2026-12-06; epic 3 [EPIC-227](epics/EPIC-227.md) completed 2026-12-07; epic 6 [EPIC-228](epics/EPIC-228.md) completed 2026-12-07 (staged in `persephone-boards`, needs the `SITE_DEPLOY_TOKEN` secret for the site deploy); epic 5 [EPIC-229](epics/EPIC-229.md) completed 2026-12-07; epic 4 [EPIC-230](epics/EPIC-230.md) completed 2026-12-07. All six epics are built; remaining: the Linux test task and the Azure DevOps test task (roadmap "Testing tasks", not yet written), removing the zip catalog in a later release, and open items 1, 7 and 8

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
