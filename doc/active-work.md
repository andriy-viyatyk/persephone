# Active Work Dashboard

Overview of all active and planned epics and tasks.

- Epic docs live in [`/doc/epics/`](epics/)
- Task details tracked in [`/doc/tasks/completed.md`](tasks/completed.md) after completion
- Ideas and future concepts in [`/doc/tasks/backlog.md`](tasks/backlog.md)

## Active

- *(no epic)*
  - [ ] US-2703: No empty footer below a board that has no status bar (`EditorStatusBarView.hideWhenEmpty`); implemented, seen by the user, not reviewed yet
  - [ ] US-2704: No frame around a board that has panels of its own (manifest `ownPanels`, bridge 1.93.0); implemented, seen by the user, not reviewed yet
  - [ ] US-2705: The kit's repairs from two boards (splitter, tree, date filter in a narrow window, progress cover), and the text `uikit.allTabs` in all language packs; implemented, smoke-tested, not reviewed yet
  - [ ] [US-2706: Boards get the UI kit](tasks/US-2706-boards-get-the-ui-kit/README.md) — the kit's files and documentation in the app, calls that copy and update them in a board, a new template, a guide for designing the view of a board; implemented, tests and a trial board done, not reviewed yet
  - [ ] US-2707: Icons in the headers of the side panels have the normal size (16 px, were 24), and a folder is a yellow SVG icon instead of an emoji (`FolderIcon`, `createFolderIconElement`); implemented, smoke-tested, not reviewed yet
  - [ ] US-2708: The gap between the rows of a list or tree and its scrollbar is as small as the one on the left (kit: `RenderGrid` reserves the width of its own thin bar, not that of a normal one); implemented, smoke-tested, not reviewed yet
  - [ ] US-2709: Browser address bar: typing always opens the suggestions, also in a new tab and after `Escape` (`BrowserUrlBarModel.handleUrlChange`); implemented, UI test added and passed, not reviewed yet
  - [ ] US-2710: Explorer header: a plain arrow for "Up to folder" (`level-up`), and the tree icon for Collapse All, also in the archive toolbar; implemented, smoke-tested, not reviewed yet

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
