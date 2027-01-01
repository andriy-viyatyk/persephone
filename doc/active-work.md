# Active Work Dashboard

Overview of all active and planned epics and tasks.

- Epic docs live in [`/doc/epics/`](epics/)
- Task details tracked in [`/doc/tasks/completed.md`](tasks/completed.md) after completion
- Ideas and future concepts in [`/doc/tasks/backlog.md`](tasks/backlog.md)

## Active

- **EPIC-293** — [Persephone moves to persephone-ui-kit](epics/EPIC-293.md)
  - [ ] [US-2679: The submodule, with the button and the icon button](tasks/US-2679-ui-kit-ground/README.md)
  - [ ] [US-2680: The Storybook editor is dropped](epics/EPIC-293.md)
  - [ ] [US-2681: Small controls from persephone-ui-kit](tasks/US-2681-ui-kit-small-controls/README.md)
  - [ ] [US-2682: What lies above the page, from persephone-ui-kit](tasks/US-2682-ui-kit-floating/README.md)
  - [ ] [US-2683: Lists and the fields with a list, from persephone-ui-kit](tasks/US-2683-ui-kit-lists/README.md)
  - [ ] [US-2684: The frame, from persephone-ui-kit](tasks/US-2684-ui-kit-frame/README.md)
  - [ ] [US-2685: Tree and Explorer, from persephone-ui-kit](tasks/US-2685-ui-kit-tree/README.md)
  - [ ] [US-2686: Data grid, from persephone-ui-kit](tasks/US-2686-ui-kit-grid/README.md)
  - [ ] [US-2687: Markdown, search, minimap and image viewport, from persephone-ui-kit](tasks/US-2687-ui-kit-markdown/README.md)
  - [ ] [US-2688: Clean-up after persephone-ui-kit](tasks/US-2688-ui-kit-clean-up/README.md)
  - [x] [US-2698: Completion: developer documents](epics/EPIC-293.md)
  - [x] [US-2699: Completion: user guides and What's New](epics/EPIC-293.md)
  - [x] [US-2700: Completion: translations](epics/EPIC-293.md)
  - [x] [US-2701: Completion: review of the changes since 2026-12-31, and what was left open](tasks/US-2701-second-review/README.md)
  - [x] [US-2702: Completion: production build](tasks/US-2702-production-build/README.md)
- **EPIC-294** — [Fixes after the review of the move to persephone-ui-kit](epics/EPIC-294.md), from the [review of 2026-12-31](reviews/ui-kit-review-2026-12-31.md); before the rest of EPIC-293
  - [ ] [US-2689: Nothing is written by mistake](tasks/US-2689-nothing-written-by-mistake/README.md)
  - [ ] [US-2690: Kit: "given" is not "changed"](tasks/US-2690-kit-given-is-not-changed/README.md)
  - [ ] [US-2691: Kit: lists and trees](tasks/US-2691-kit-lists-and-trees/README.md)
  - [ ] [US-2692: Layers: popovers, dialogs, progress](tasks/US-2692-layers/README.md)
  - [ ] [US-2693: Grid, filters and dates](tasks/US-2693-grid-filters-dates/README.md)
  - [ ] [US-2694: Content pages](tasks/US-2694-content-pages/README.md)
  - [ ] [US-2695: Trees, settings and texts of Persephone](tasks/US-2695-trees-settings-texts/README.md)
  - [ ] [US-2696: The kit's API, before boards get it](tasks/US-2696-kit-api/README.md)
  - [ ] [US-2697: UI tests after the move](tasks/US-2697-ui-tests/README.md) — implemented; second full run on Windows: 1934 passed, 2 failed, both repaired

## Planned

- *(no epic)*
  - [ ] [US-2269: Promotion follow-ups (tracking)](tasks/US-2269-promotion-follow-ups/README.md) — what US-2265 left open: 3 maintainer waits + Glama rating, Glama Auto-Release and ai-vision npm keywords (user), optional articles/pitches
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
