# Persephone code review, 2026-12-21

> **Status:** the roadmap ([§5](#5-proposed-roadmap)) is done, in EPIC-252 to EPIC-268 (2026-12-22 and 2026-12-23). Nine bugs of Appendix A that were
> never on the roadmap (EDC-B6, B7, B10, B15 to B17, EDT-B16, B20, B21) are fixed in EPIC-269. The full UI suite has not run on this code yet.
> Reviewed at commit `0bdca988` plus the uncommitted US-2437 audio work. Line numbers in the area reports drift; search
> by symbol when they no longer match.

## 1. Verdict

**The structure is in good shape. Correctness at the edges is not, and that is where the next round should go.**

The two earlier rounds did their job. The area reports found that most target shapes landed (one exception is PLAT-6,
proposed in 2026-11), and that most behaviors have one findable owner. The board permission checks held up: no way for a
board to skip a grant was found. Near-verbatim copies are rare (70 windows of eight or more lines in 2,104 files).

What this round found instead is **bugs that lose user data in ordinary use**. Earlier rounds asked "who owns this
rule?". This one also asked "what happens when two things overlap, or a step fails?". Several of the worst were
reproduced in a running test instance (§2.1).

So this roadmap differs from the last two: **fix bugs first, and do a refactoring only where it removes a class of bugs or
saves a new agent real time.** The 19 P3 refactorings can wait (§5.7).

## 2. Bugs

The eleven reports hold 189 bug entries. Seven are the same bug found by two agents, so there are **182 distinct bugs: 27
High, about 102 Medium, 53 Low**. All are listed in the [appendix](#appendix-a-all-bugs).

How sure is each one?

| Mark | Meaning |
|---|---|
| **Reproduced** | I made it happen in an isolated test instance of the app |
| **Traced** | I followed the code path myself, on top of the agent's trace |
| Confirmed | The agent traced the full path; I did not repeat it |
| Plausible | One link in the chain is not proven; the report says which |

Every High bug below is Reproduced or Traced. Medium and Low bugs were only spot-checked: **reproduce them before
fixing**.

### 2.1 Files and text are lost

| Bug | What happens | Checked |
|---|---|---|
| [EDT-B1](code-review-2026-12-21/09-editors-tools.md) | **Folder page: Ctrl+A, then Delete deletes the parent folder.** The `..` row is selected too, and "drop nested items" removes everything else. The dialog asks about `".."`; confirming deletes the parent permanently, with files you never selected. Needs keyboard focus in the view. | Fixed (EPIC-253) |
| [EDT-B2](code-review-2026-12-21/09-editors-tools.md) | **New File with a name that exists empties that file**, without a question. | Fixed (EPIC-253) |
| [EDT-B3](code-review-2026-12-21/09-editors-tools.md) | Rename to a name that exists replaces the other file, without a question. | Fixed (EPIC-253) |
| [EDC-B1](code-review-2026-12-21/08-editors-content.md) | **A comma-separated `.grid.csv` opened directly shows only column `a`. Editing one cell removes all other columns.** Also after adding a column in Text and going back to Grid. | Fixed (EPIC-253) |
| [EDC-B2](code-review-2026-12-21/08-editors-content.md) | A failed editor switch leaves the page without its document. `[{"a":1},null]` to Grid is enough. | Fixed (EPIC-256) |
| [CORE-B6](code-review-2026-12-21/04-renderer-core.md) | Saving overwrites a change another program made to the file, without a question. Likely often: agents and Git edit the same files. | Reproduced |
| [CORE-B5](code-review-2026-12-21/04-renderer-core.md) | Text typed while a save or a re-read is running is replaced by the disk version. Milliseconds for a local file, longer for archives and remote sources. Also NAV-B1, NAV-B2, EDC-B13. | Traced |
| [CORE-B1](code-review-2026-12-21/04-renderer-core.md) | Unsaved edits to a non-UTF-8 file come back as garbage after a restart, tab move or duplicate. | Traced |
| [CORE-B2](code-review-2026-12-21/04-renderer-core.md) | Unsaved edits to a file inside an archive are lost in the same cases. | Traced |
| [CORE-B3](code-review-2026-12-21/04-renderer-core.md) | Locking an encrypted file, or unlocking it after a restart, drops unsaved edits. | Traced |
| [CORE-B4](code-review-2026-12-21/04-renderer-core.md) | **Change Password encrypts twice; the new password then fails.** Recoverable: enter the old password, then the new one. | Traced |
| [EDC-B3](code-review-2026-12-21/08-editors-content.md) | Edit Columns: swapping two keys loses the values of one. | Fixed (EPIC-253) |
| [EDC-B4](code-review-2026-12-21/08-editors-content.md) | Added or deleted grid rows revert after Compare mode. | Fixed (EPIC-256) |
| [EDC-B5](code-review-2026-12-21/08-editors-content.md) | CSV with a header: duplicate headers and extra fields are dropped on edit. | Fixed (EPIC-256) |
| [PLAT-B1](code-review-2026-12-21/02-board-platform.md) | An interrupted write breaks a board's storage: every later read fails. | Fixed (EPIC-257) |
| [PLAT-B2](code-review-2026-12-21/02-board-platform.md) | A page move that fails half way loses the tab (rare). Also MAIN-B19. | Fixed (EPIC-263) |
| [MAIN-B1](code-review-2026-12-21/01-main-services.md) | Starting Persephone twice quickly can overwrite the saved window list, so other windows are not restored. | Fixed (EPIC-263) |

### 2.2 Privacy and security

| Bug | What happens | Checked |
|---|---|---|
| [BRW-B1](code-review-2026-12-21/05-browser.md) | **`main.networkLog` gives any agent the full URLs of your Incognito and Tor pages.** Same kind of leak as BUG-3 of the last round, one node further. | Fixed (EPIC-252) |
| [CORE-B11](code-review-2026-12-21/04-renderer-core.md) | `Authorization` and `Cookie` headers follow a redirect to another site: `app.fetch`, board `fetch`, cURL links. HTTP video does the same (MAIN-B13). | Fixed (EPIC-252) |
| [CAT-B7](code-review-2026-12-21/03-catalogs-tools.md) | A secrets file named `.ENV` is preselected for publishing; the check is case-sensitive. **I rate this High**, the report says Medium: the result is a secret in a public repository. | Fixed (EPIC-252) |
| [BRW-B2](code-review-2026-12-21/05-browser.md) | View Source, DOM and similar pages opened from a private page are saved to disk. | Fixed (EPIC-252) |
| [EDC-B8](code-review-2026-12-21/08-editors-content.md) | Markdown from the web or an MCP server can load `file:` and network-share resources through `style` or `srcset`. | Fixed (EPIC-252) |
| [MAIN-B20](code-review-2026-12-21/01-main-services.md) | The terminal lookup prefers a program in the current folder. | Fixed (EPIC-252) |

### 2.3 Main features that do not work

| Bug | What happens | Checked |
|---|---|---|
| [UI-B1](code-review-2026-12-21/10-uikit-shell.md) | Confirmation dialogs get no keyboard focus, and Escape does not close them. The report adds that typing can reach the document behind. Regression from August. | Fixed (EPIC-253) |
| [CAT-B1](code-review-2026-12-21/03-catalogs-tools.md) | Removing a toolset that was published in place breaks all toolset catalog functions, and nothing in the app repairs it. | Fixed (EPIC-259) |
| [CAT-B2](code-review-2026-12-21/03-catalogs-tools.md) | Release is always refused for toolsets and site extensions installed from a catalog. | Fixed (EPIC-259) |
| [SCR-B1](code-review-2026-12-21/07-scripting-agent-surface.md) | A script that runs longer than its `call`, or overlaps another run, loses `ui`. | Fixed (EPIC-261) |
| [SCR-B2](code-review-2026-12-21/07-scripting-agent-surface.md) | Scripts that end in `});` or a multi-line call fail with `SyntaxError`. | Fixed (EPIC-261) |
| [SCR-B3](code-review-2026-12-21/07-scripting-agent-surface.md) | Non-ASCII text in a large MCP request is corrupted without an error. | Fixed (EPIC-254) |
| [AUT-B1](code-review-2026-12-21/06-automation-testing.md) | If you answer a page's dialog yourself, all later automation on that tab fails. | Fixed (EPIC-254) |
| [AUT-B2](code-review-2026-12-21/06-automation-testing.md) | The test runner's `expect()` passes on a promise that was not awaited, and `.not` matchers pass on `undefined`. | Fixed (EPIC-254) |

### 2.4 In the uncommitted US-2437 work

All three were fixed before the task closed (commit `19e84ece`): PLAT-B12 (a second full-quality consumer is refused during a microphone restart) and PLAT-B13
(the microphone may stay on after a release during a restart; plausible). PLAT-B4 (silent capture after a quick stop and
start) is older, but sits in the same class.

### 2.5 Why 657 UI tests did not catch these

- **The test does not do what the user does.** The dialog test sends Escape to the dialog element, so it passes without
  focus. The grid helper opens the file as text first, and so skips the broken path. The publish test checks only that
  the folder is gone.
- **Single steps, never overlaps.** No test types during a save, or changes a file behind an unsaved tab.
- **The runner itself can report green without checking** (AUT-B2, AUT-B3, AUT-B4).

## 3. The causes behind the bugs

Eight causes explain most of the High and Medium bugs. Each names the refactoring that removes it.

### 3.1 A result is written without asking "is this still current?"

Code reads state, waits, then writes the result over whatever happened meanwhile. Seen in save and reload (CORE-B5), page
navigation (CORE-B9), Git Diff (EDT-B10: old text can end up in your file), folder listing (EDT-B14), library folder
switch (CORE-B21) and audio capture (PLAT-B4, B12, B13).

**Target:** a small `LatestRequest` helper for loads (EDT-6), and `SourceSync` with a content version and a source stamp
for documents (CORE-2). `SourceSync` also gives the missing "file changed on disk" check (CORE-B6).

### 3.2 Unsaved text has no owner of its own

A draft is written through a *copy of the file's own pipe*, so it inherits the file's encoding, archive step and
encryption. That suits encryption only. A failed draft write counts as done, and can switch autosave off for that page
(CORE-B8, EDC-B14).

**Target:** one `EditorDraftStore`: always UTF-8, written atomically, encrypted when the document is unlocked (CORE-1).
Encryption becomes a document state with named transitions that never re-read the disk (CORE-3).

### 3.3 "Unreadable" is treated as "empty"

A damaged or locked file is read as empty, and the next save makes the loss permanent: settings (CORE-B14), open tabs
(CORE-B15), all `JsonFileStore` files (MAIN-B9). Several files are also written in place, so a crash can damage them in the
first place (PLAT-B1, CORE-B15).

**Target:** one atomic writer for main and renderer (MAIN-7, CORE-5), with one rule: missing gives defaults; unreadable is
kept aside and reported, and never overwritten.

### 3.4 Destructive actions do not check their target

New File, Rename, Delete on `..`, pasting an item onto itself (CORE-B18), and a download that deletes the old file before
the new one is in place (BRW-B12).

**Target:** one owner for "a new name in this folder" (EDT-1). The `..` row stops being an item (EDT-2). As a second guard,
delete refuses any path that is not strictly inside the tree root.

### 3.5 Edits go back through a view that does not hold everything

The grid rebuilds the file from its visible columns, and the CSV reader has already dropped what does not fit (EDC-B1, B5,
B11, B12). The link collection is shown as a file tree and gets file actions that do not fit it (EDT-B4 to B9).

**Target:** column preferences can never remove data columns (EDC-1); the grid codec says what it can write back, behind
one `canWrite` check (EDC-3); link collections own their operations, by id (EDT-3).

### 3.6 Handing something over in two steps, with no way back

The editor switch takes the document from the old editor before the new one accepts it (EDC-B2). The page move takes the
page out before the target has it (PLAT-B2). The startup window list is saved before it is loaded (MAIN-B1).

**Target:** the host transfer as one transaction (EDC-2), an `AppLifecycle` owner in main (MAIN-1), and `PageTransfer`
(CORE-8).

### 3.7 The same fact is stored twice

Catalog installs were recorded in main *and* in the renderer; that caused CAT-B1 and CAT-B2 (fixed in EPIC-259). Boards, toolsets and
extensions share one Git engine; toolsets and extensions now share one lifecycle too. Private-page rules are
applied per reader, so a new reader forgets them (BRW-B1).

**Target:** one main-owned install record plus one `CatalogItemLifecycle` (CAT-1, CAT-2); a `PageNetworkLog` that knows its
owner (BRW-1); private sessions owned by main (BRW-2); both done in EPIC-260.

### 3.8 Shared behavior without a shared owner

Six copies of overlay focus handling, and dialogs that each repeat the same scaffolding (UI-1, UI-2). Two script compilers
that guess the last expression with regular expressions (SCR-2). Three hand-kept lists for ending a service process
(PLAT-1). Three owners of CDP child sessions that detach each other (AUT-1).

## 4. Can a fresh agent find its way?

One agent played a newcomer and traced eight feature requests, knowing only `agents-common.md`. **The code is findable; the
documents are the slow part.**

| Request | Difficulty | What made it so |
|---|---|---|
| "Copy path relative to git root" menu item | Easy | |
| Read-only `.har` editor | Easy | Best documented, though the guide has wrong steps |
| Theme name for boards | Easy | Already exists |
| "Restore last closed page" setting | Medium | Nothing records closed pages |
| "Download finished" notification | Medium | The event goes to every window |
| `app.git.stash()` | Medium | About 13 code files, no recipe |
| "Changed on disk" tab badge | Medium | No page-level signal |
| A fourth catalog kind | **Hard** | 50 `kind === "toolset"` checks in 16 files; "else" means site extension |

- **`key-files.md` is accurate but too big.** Only 11 of 1,036 rows are wrong, but it is about 53,000 tokens, more than one
  read allows. Split it by area and check it in lint (NAV-1).
- **Four how-to pages still teach React and Emotion**, which the app no longer has (NAV-2, UI-3).
- **There is no recipe for the commonest jobs**: a setting, an `app.*` member, an IPC method, a menu item, a dialog
  (NAV-3, UI-3). The editor guide names 7 of about 12 places, and 4 of its statements are wrong (EDC-5).
- **`src/main` has 157 files in one folder**, and several subsystems are split between the root and their own folder
  (MAIN-3).
- **A 28-file import cycle** works today only because of import order. Four small cuts end it (CORE-4).

## 5. Proposed roadmap

Effort: S is under half a day, M is a few days, L is more, as the agents estimated. Each numbered line is about one epic,
unless it says otherwise.

### 5.1 Phase 0: stop the losses (standalone tasks, start now)

Small direct fixes. They do not wait for the refactoring that later removes the cause.

- **0.1 Files: done** in [EPIC-253](../epics/EPIC-253.md): EDT-B1 (guard and row exclusion, not EDT-2), EDT-B2 and EDT-B3
  (through EDT-1), EDC-B1 (through EDC-1), EDC-B3, BRW-B12, and the Recycle Bin (D3). (CAT-B7: done in EPIC-252.)
- **0.2 Privacy and security: done** in [EPIC-252](../epics/EPIC-252.md), with CAT-B7 (through CAT-6), EDC-B9 and BRW-B2
  (D5) added. BRW-B1, CORE-B11 with MAIN-B13, EDC-B8 (through EDC-7), MAIN-B20.
- **0.3 Dialogs: done** in EPIC-253: UI-B1, UI-B3 (Enter on Cancel submits), UI-B4 (empty titles), with UI-B2 added.
- **0.4 Test runner: done** in [EPIC-254](../epics/EPIC-254.md): AUT-B2, AUT-B3, AUT-B4.
- **0.5 US-2437: done** in commit `19e84ece`: PLAT-B4, B12 and B13, fixed in `CaptureSourcePool` and `StereoPcmCapture`.
- **0.6 Quick wins: done** in EPIC-254: SCR-B3, SCR-B7, CORE-B13 (its codec covers CORE-6 except moving `openToolset`),
  BRW-B11, AUT-B1. Added: an emptied CSV in the Grid stays a valid file.

### 5.2 Phase 1: documents and data

- **1.1 Text document core: done** in [EPIC-255](../epics/EPIC-255.md): CORE-1, CORE-2, CORE-3. Fixes CORE-B1 to B8, with
  CORE-B10 (D4) added.
- **1.2 Durable files: done** in [EPIC-257](../epics/EPIC-257.md): MAIN-7 and CORE-5, with PLAT-B1, MAIN-B8, B9, B10 and
  CORE-B14, B15, B19.
- **1.3 Grid write-back and editor switch: done** in [EPIC-256](../epics/EPIC-256.md): EDC-2 and EDC-3, with EDC-B2, B4, B5,
  B11 and B12. (EDC-1: done in EPIC-253.)
- **1.4 Tree and link operations: done** in [EPIC-258](../epics/EPIC-258.md): EDT-2, EDT-3 and EDT-6, with EDT-B4 to B10, B13,
  B14, B15, B17, B18, B19 and B22. (EDT-1: done in EPIC-253.)

### 5.3 Phase 2: owners for the remaining causes

- **2.1 Catalog items: done** in [EPIC-259](../epics/EPIC-259.md): CAT-1 and CAT-2, with CAT-7 (NAV-4 without its file moves), all open
  CAT-B bugs (B1 to B6, B8 to B17) and CORE-B18. (CAT-6 and CAT-B7: done in EPIC-252.)
- **2.2 Private browsing and guests: done** in [EPIC-260](../epics/EPIC-260.md): BRW-1, BRW-2, BRW-3, BRW-5 and BRW-7, with BRW-B3 to B7, B9, B10 and
  B13 to B18. BRW-B8 does not exist on the pinned Electron.
- **2.3 Script runs: done** in [EPIC-261](../epics/EPIC-261.md): SCR-1, SCR-2 and SCR-3, with all open SCR-B bugs (B1, B2, B4 to B6, B8 to
  B13). SCR-4 and SCR-5 were not needed for them.
- **2.4 Dialogs and focus: done** in [EPIC-262](../epics/EPIC-262.md): UI-1, UI-2 and UI-4, with all open UI-B bugs (B5 to B16). The publish
  dialog keeps its own scaffolding. (UI-B1 to B4: done in EPIC-253.)
- **2.5 App and service lifecycle: done** in [EPIC-263](../epics/EPIC-263.md) (MAIN-1, MAIN-6 and CORE-8, with MAIN-B1, B7, B11, B18, B19, B21, B23,
  B25, PLAT-B2, PLAT-B14 and CORE-B9, B16, B17, B20, B21) and [EPIC-264](../epics/EPIC-264.md) (PLAT-1 and PLAT-2, with PLAT-B3, B5 to B8, B10,
  B11, B15 to B19, MAIN-B5, B6, B12, B14 to B17, B24 and CORE-B12).
- **2.6 Working-copy Git: done** in [EPIC-265](../epics/EPIC-265.md): MAIN-2 and EDT-4, with MAIN-B2 to B4, EDT-B11 and EDT-B12.
- **2.7 Automation sessions and actions: done** in [EPIC-266](../epics/EPIC-266.md): AUT-1 and AUT-5, with AUT-B5 to B19. AUT-2 and AUT-4 were
  not needed for them. (AUT-B1 to B4: done in EPIC-254.)

### 5.4 Phase 3: documents for agents (can run beside Phases 0 to 2)

**Done** in [EPIC-267](../epics/EPIC-267.md):

- NAV-1, NAV-2, NAV-3, UI-3, NAV-5, NAV-6, PLAT-11, AUT-9 and the guide half of EDC-5, with a document check in `npm run lint`. The guardrails of
  section 7 are in `doc/agents-common.md`.
- CORE-4 and two more cycles that the check found, with a cycle check in `npm run lint`.

It touches almost no code and makes every later task cheaper.

### 5.5 Phase 4: folder moves (last, each alone in one commit)

**Done** in [EPIC-268](../epics/EPIC-268.md): BRW-8 (`editors/browser`), CORE-10 (`renderer/api`), MAIN-3 (`src/main`) and CAT-5 (neutral catalog
code, with the split of `CatalogService` and an import zone), each alone in one commit.

### 5.6 Order

0 comes first. Then 1.1 before 1.3, because both change the text host. 1.2 before 2.1, because the install store needs the
durable writer. 1.4, 2.3, 2.4 and 2.6 are independent of each other.

### 5.7 What I would not do now

- **P3 refactorings** (19 of 110): put them in the backlog. Do one when a task is in that file anyway.
- **Merging Select, MultiSelect and Autocomplete models.** Only the view code is really the same (UI-5).
- **Merging ListItem and TreeItem rows.** Share the icon and label slots, not the rows (UI-6).
- **Splitting files only because they are long.** `BoardEditorModel` (918 lines) and `GridEditor` (825) are readable; split
  them along the lines in EDC-8 and EDC-3, not by size.
- **Moving boards onto the new catalog lifecycle.** Let toolsets and extensions prove it first.

## 6. Decisions for you

| # | Question | Recommendation |
|---|---|---|
| D1 | Saving when the file changed on disk: what should happen? | Ask: Overwrite, Reload, or Compare. |
| D2 | New File or Rename with a name that exists? | Refuse and keep the dialog open with a message. No overwrite option. |
| D3 | Deleting in Explorer is permanent today. Use the Recycle Bin? | Yes for local files; fall back to permanent with a clear question where there is no bin. Boards already use it. |
| D4 | Typing characters the file's encoding cannot hold (saved as `?` today)? | Ask to save as UTF-8. |
| D5 | Pages opened out of a private page: allow, but never save them? | Yes, with a page-level "session only" flag. |
| D6 | SCR-3 lets more agent calls return "still running, ask for the result". This changes what agents see. OK? | Yes. Today those results are lost. |
| D7 | Do the folder moves at all? | Yes, but last. The `key-files.md` split gives most of the benefit earlier. |
| D8 | Who implements? | Codex or Sonnet agents as in earlier rounds. I would review 1.1, 0.2 and 2.2 line by line. |

## 7. Proposed guardrails

These add to the twelve in `doc/agents-common.md`. Each targets a cause from §2.5 or §3.

13. **Check after waiting.** Code that writes state after an `await` first checks that its input is still current
    (`LatestRequest`, or the document version).
14. **Never replace what the user did not name.** Creating and renaming fail on an existing target. Replacing needs a
    question that names the file. A new file is fully in place before the old one goes.
15. **Unreadable is not empty.** Data files go through the durable store: atomic writes, and an unreadable file is kept and
    reported.
16. **Take over before letting go.** Moving a document, page or session between owners either finishes or leaves the old
    owner intact.
17. **A test does what the user does.** It opens the file, presses the key and reads the file on disk the way a user
    would. A fixed bug gets a test that fails without the fix.

## 8. How this was produced

- **Scope:** all of `src/` (about 270,000 lines in 2,200 files), plus `scripts/`, the structure of `integration-test/`, and
  the developer docs. **Not reviewed:** the Rust crates, the bundled boards, the Persephone Boards repository.
- **Method:** static scans (import cycles, copied code, unused exports, null checks, unhandled promises), then eleven Opus
  5.6 agents at high effort, each with one area. I then checked the High claims in the source and reproduced six bugs in
  the isolated UI-test instance, using throwaway files.
- **Limits:** the agents did not read everything; each report's Coverage section lists what was skipped. Most bugs come from
  reading, not running. No area covered `BoardToolbar`, `board-chrome-protocol`, `api/board-settings` or `api/board-vars`
  in depth.

| # | Area | Verdict | Bugs (High) | Refactorings (P1) |
|---|---|---|---|---|
| 01 | [Main process services and windows](code-review-2026-12-21/01-main-services.md) | Mixed | 25 (1) | 11 (2) |
| 02 | [Board platform across processes](code-review-2026-12-21/02-board-platform.md) | Mixed, leaning Good | 19 (2) | 11 (3) |
| 03 | [Catalogs, installs, Tools & Editors](code-review-2026-12-21/03-catalogs-tools.md) | Mixed | 17 (2) | 8 (2) |
| 04 | [Renderer core and pages](code-review-2026-12-21/04-renderer-core.md) | Mixed | 21 (7) | 10 (3) |
| 05 | [Browser](code-review-2026-12-21/05-browser.md) | Mixed, leaning Good | 18 (1) | 10 (3) |
| 06 | [Automation and testing](code-review-2026-12-21/06-automation-testing.md) | Mixed | 19 (2) | 11 (1) |
| 07 | [Scripting, agent surface, MCP](code-review-2026-12-21/07-scripting-agent-surface.md) | Mixed | 13 (3) | 10 (3) |
| 08 | [Editor framework, board and content editors](code-review-2026-12-21/08-editors-content.md) | Mixed | 17 (5) | 11 (4) |
| 09 | [Tool editors and trees](code-review-2026-12-21/09-editors-tools.md) | Mixed | 22 (3) | 10 (3) |
| 10 | [UIKit and shell](code-review-2026-12-21/10-uikit-shell.md) | Mixed | 16 (1) | 9 (3) |
| 11 | [Fresh-agent navigability](code-review-2026-12-21/11-navigability.md) | Mixed | 2 (2) | 9 (4) |

**Same bug, two entries:** NAV-B1, NAV-B2 and EDC-B13 are CORE-B5. EDC-B14 is part of CORE-B8. MAIN-B19 is PLAT-B2. MAIN-B8
is CORE-B15. CAT-B16 is PLAT-B9.

Finding ids restart in this review: `AUT-1` or `CAT-1` here is not the same finding as in the 2026-12 review.

## Appendix A: all bugs

Severity and status are the area report's own. §2 says which ones were checked again.

| ID | Severity | Status | Bug |
|---|---|---|---|
| [MAIN-B1](code-review-2026-12-21/01-main-services.md) | High | Fixed (EPIC-263) | A second launch during startup creates a window before the saved windows are loaded |
| [PLAT-B1](code-review-2026-12-21/02-board-platform.md) | High | Fixed (EPIC-257) | Board storage is written in place, so an interrupted write destroys all of a board's data |
| [PLAT-B2](code-review-2026-12-21/02-board-platform.md) | High | Fixed (EPIC-263) | A page move that fails after the source gave the page up loses the tab |
| [CAT-B1](code-review-2026-12-21/03-catalogs-tools.md) | High | Fixed (EPIC-259) | Removing a toolset that was published in place breaks all toolset catalog functions for good |
| [CAT-B2](code-review-2026-12-21/03-catalogs-tools.md) | High | Fixed (EPIC-259) | Release always fails for a toolset or site extension that was installed from a catalog |
| [CORE-B1](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-255) | Unsaved edits to a non-UTF-8 file come back as garbage after a restart, tab move or duplicate |
| [CORE-B2](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-255) | Unsaved edits to a file inside an archive are lost on restart, tab move or duplicate |
| [CORE-B3](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-255) | Locking or unlocking an encrypted file throws away unsaved edits |
| [CORE-B4](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-255) | "Change Password" encrypts the file twice; the new password then does not open it |
| [CORE-B5](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-255) | Save and reload write their result over text typed in the meantime |
| [CORE-B6](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-255) | Saving silently overwrites changes another program made to the same file |
| [CORE-B11](code-review-2026-12-21/04-renderer-core.md) | High | Fixed (EPIC-252) | HTTP redirects send `Authorization` and `Cookie` to other sites |
| [BRW-B1](code-review-2026-12-21/05-browser.md) | High | Fixed (EPIC-252) | `main.networkLog` shows agents the URLs of the user's Incognito and Tor pages |
| [AUT-B1](code-review-2026-12-21/06-automation-testing.md) | High | Fixed (EPIC-254) | A dialog the user answered blocks all later automation on that tab |
| [AUT-B2](code-review-2026-12-21/06-automation-testing.md) | High | Fixed (EPIC-254) | Wrong assertions pass: un-awaited promises and negated matchers on the wrong type |
| [SCR-B1](code-review-2026-12-21/07-scripting-agent-surface.md) | High | Fixed (EPIC-261) | A script that outlives its `call` loses the `ui` global; overlapping runs mix their logs |
| [SCR-B2](code-review-2026-12-21/07-scripting-agent-surface.md) | High | Fixed (EPIC-261) | Ordinary scripts fail with `SyntaxError` or return `undefined` |
| [SCR-B3](code-review-2026-12-21/07-scripting-agent-surface.md) | High | Fixed (EPIC-254) | Non-ASCII text in a large MCP request is corrupted |
| [EDC-B1](code-review-2026-12-21/08-editors-content.md) | High | Fixed (EPIC-253) | Grid hides columns that are not in the remembered column settings; the next CSV edit deletes them |
| [EDC-B2](code-review-2026-12-21/08-editors-content.md) | High | Fixed (EPIC-256) | A failed editor switch leaves the page without its document |
| [EDC-B3](code-review-2026-12-21/08-editors-content.md) | High | Fixed (EPIC-253) | Edit Columns loses data when keys are swapped or shifted |
| [EDC-B4](code-review-2026-12-21/08-editors-content.md) | High | Fixed (EPIC-256) | Rows added or deleted in the Grid come back wrong after Compare mode |
| [EDC-B5](code-review-2026-12-21/08-editors-content.md) | High | Fixed (EPIC-256) | CSV with a header row: duplicate header names and extra fields are dropped on edit |
| [EDT-B1](code-review-2026-12-21/09-editors-tools.md) | High | Fixed (EPIC-253) | In a folder page, Ctrl+A then Delete deletes the parent folder |
| [EDT-B2](code-review-2026-12-21/09-editors-tools.md) | High | Fixed (EPIC-253) | New File with an existing name silently empties that file |
| [EDT-B3](code-review-2026-12-21/09-editors-tools.md) | High | Fixed (EPIC-253) | Rename onto an existing file replaces it silently |
| [UI-B1](code-review-2026-12-21/10-uikit-shell.md) | High | Fixed (EPIC-253) | Confirmation dialogs never take keyboard focus |
| [NAV-B1](code-review-2026-12-21/11-navigability.md) | High | Fixed (EPIC-255) | Text typed while a save is running is marked as saved, then replaced by the disk version |
| [NAV-B2](code-review-2026-12-21/11-navigability.md) | High | Fixed (EPIC-255) | An external file change can overwrite text typed while the file is being re-read |
| [MAIN-B2](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-265) | Git commands that fail quietly are reported as success |
| [MAIN-B3](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-265) | Renamed files lose their old path in the status list |
| [MAIN-B4](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-265) | A commit's file list is wrong for non-ASCII names, merges and renames |
| [MAIN-B5](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-264) | One unreadable file stops the whole file search |
| [MAIN-B6](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-264) | Changing the Tor SOCKS port breaks every Tor page |
| [MAIN-B7](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-263) | The 2-second force-close can destroy a window that is still saving |
| [MAIN-B8](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-257) | The file that lists a window's tabs is written in place |
| [MAIN-B9](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-257) | `JsonFileStore` treats an unreadable file as empty, then the next save replaces it |
| [MAIN-B12](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-264) | Seeking in an HTTP video leaves upstream connections open |
| [MAIN-B13](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-252) | Video headers are sent to another site after a redirect |
| [MAIN-B16](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-264) | Clipboard history can store content marked "do not store" |
| [MAIN-B19](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-263) | A failed page move loses the page |
| [MAIN-B20](code-review-2026-12-21/01-main-services.md) | Medium | Fixed (EPIC-252) | Terminal lookup prefers a program in the current folder |
| [PLAT-B3](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-264) | Reloading a window leaves its old board frames alive in main |
| [PLAT-B4](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (US-2437) | A capture source can be stopped under a consumer that just joined it |
| [PLAT-B5](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-264) | Translation errors lose their code, so the "download the missing model" retry never runs |
| [PLAT-B6](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-264) | A board service cannot use a capability that has an `open` method |
| [PLAT-B7](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-264) | One unreadable entry makes `persephone.listFolder()` fail for the whole folder |
| [PLAT-B8](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-264) | Two calls at first use start two terminal hosts, and the first caller waits 10 s and fails |
| [PLAT-B9](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-259) | A disk error during a board download is an uncaught exception in main |
| [PLAT-B10](code-review-2026-12-21/02-board-platform.md) | Medium | Fixed (EPIC-264) | Accepting a permission change drops the board's remembered files and folders |
| [CAT-B3](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | The Release dialog for toolsets and site extensions is shown as a Publish form |
| [CAT-B4](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | A Git board whose entry left the catalog cannot be uninstalled, deleted or renamed |
| [CAT-B5](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | One unreadable `refresh.json` disables every repository and makes the hub retry without end |
| [CAT-B6](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | Changing the site extensions folder leaves catalog extensions stuck |
| [CAT-B7](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-252) | A secrets file named `.ENV` is published by default on Windows |
| [CAT-B8](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | Installing or updating one item fetches every enabled repository again and waits for the slowest |
| [CAT-B9](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | A failed update cannot be rolled back when offline or after a publish |
| [CAT-B10](code-review-2026-12-21/03-catalogs-tools.md) | Medium | Fixed (EPIC-259) | Install records can be lost when two writes overlap |
| [CORE-B7](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-255) | A modified tab whose draft is missing opens empty, and saving it empties the file |
| [CORE-B8](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-255) | A failed draft write counts as success, and a running one is not awaited |
| [CORE-B9](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-263) | Slow navigation in a page can replace the wrong editor and drop its edits |
| [CORE-B10](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-255) | Characters the file's encoding cannot hold are saved as `?` |
| [CORE-B12](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-264) | A compressed response that is cut off never finishes |
| [CORE-B13](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-254) | Git Tree, Mneme, board and toolset links fail for paths outside Latin-1 |
| [CORE-B14](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-257) | A settings file with a syntax error is replaced by defaults at the next settings change |
| [CORE-B15](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-257) | The open-tabs file is not written atomically, and an unreadable one is overwritten |
| [CORE-B16](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-263) | Closing to the tray while tabs are still restoring leaves them loading forever |
| [CORE-B17](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-263) | After a tab moves to another window, its old model stays alive and can overwrite the draft |
| [CORE-B18](code-review-2026-12-21/04-renderer-core.md) | Medium | Fixed (EPIC-259) | Cut and paste of an item onto itself through two trees deletes it |
| [BRW-B2](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-252) | Content opened out of a private page becomes an ordinary page that is saved to disk |
| [BRW-B3](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | An Incognito or Tor session outlives its page when the page moves to another window or its window closes |
| [BRW-B4](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | A permission request made while a page is loading is denied, and its bar stays on screen but does nothing |
| [BRW-B5](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | Saved site permissions of a profile with a capital letter or a space cannot be listed, revoked or deleted |
| [BRW-B6](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | Results of a site action ignore the page's proxy or Tor route |
| [BRW-B7](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | A Tor page stays usable when its proxy could not be set |
| [BRW-B8](code-review-2026-12-21/05-browser.md) | Medium | Not reproducible (EPIC-260) | A page can use a permission of the site the user is going to |
| [BRW-B9](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | A same-document navigation cancels an open permission prompt |
| [BRW-B10](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-260) | A page can open a popup window that the user cannot close |
| [BRW-B11](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-254) | Typing `localhost:3000` in the URL bar searches the web |
| [BRW-B12](code-review-2026-12-21/05-browser.md) | Medium | Fixed (EPIC-253) | A failed save destroys both the old file and the new download |
| [AUT-B3](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-254) | A test file that fails to import can disappear, and an empty selection exits 0 |
| [AUT-B4](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-254) | An aborted run loses its unreached tests and overwrites the rerun list |
| [AUT-B5](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | A snapshot makes response waits and board events go deaf |
| [AUT-B6](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | Any failed CDP command on a board replaces its session and resets dialog policy and page events |
| [AUT-B7](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | `pressKey` silently does something else for an unknown modifier or key |
| [AUT-B8](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | A drag uses a source point from before the page scrolled to the target |
| [AUT-B9](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | `check()` / `uncheck()` do not wait for the element, and take 5 s for a styled checkbox |
| [AUT-B10](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | Keys held with `keyDown` do not apply to mouse actions |
| [AUT-B11](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | `waitFor` and actions with `role=` stop with an error while the page re-renders or navigates |
| [AUT-B12](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | A one-time delayed route reaches the real server |
| [AUT-B14](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | `waitForURL` returns before the page has loaded |
| [AUT-B15](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | The snapshot help says field values are never shown, but they are |
| [AUT-B16](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | A short clipboard text corrupts the run reports |
| [AUT-B17](code-review-2026-12-21/06-automation-testing.md) | Medium | Fixed (EPIC-266) | A second `npm start`, or `build-prod`, destroys the running dev build |
| [SCR-B4](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | A `script.execute` result over 20,000 characters comes back as an empty object |
| [SCR-B5](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | `script.result` can lose a finished run |
| [SCR-B6](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | `tools.execute` and other slow members are cut at 30 s and their result is lost |
| [SCR-B7](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-254) | Script errors no longer show where the script failed |
| [SCR-B8](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | `main.script.execute` runs the last statement twice |
| [SCR-B9](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | An expired MCP session is answered with 400, so clients do not reconnect |
| [SCR-B10](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | The MCP Inspector mixes up saved stdio servers that share a command |
| [SCR-B11](code-review-2026-12-21/07-scripting-agent-surface.md) | Medium | Fixed (EPIC-261) | A transport warning kills a working MCP client connection and leaks it |
| [EDC-B6](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-269) | `persephone.pageState` of a content-host board is lost on restart, and its files stay in the cache |
| [EDC-B7](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-269) | One image that cannot be decoded blocks the final session save, and such pages no longer open |
| [EDC-B8](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-252) | Web Markdown can still make the app window load `file:` / UNC resources |
| [EDC-B9](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-252) | Markdown breaks links and images that contain percent-escapes |
| [EDC-B10](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-269) | Compare mode marks a file as modified when it only changed on disk |
| [EDC-B11](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-256) | Script and agent calls can overwrite a file the Grid could not read |
| [EDC-B12](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-256) | Editing one cell can change the rest of a JSON file |
| [EDC-B13](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-255) | Text typed while a changed file is being re-read is lost |
| [EDC-B14](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-255) | One failed autosave turns autosave off for that page |
| [EDC-B15](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-269) | Headings in Cyrillic and other non-Latin scripts have no anchors |
| [EDC-B16](code-review-2026-12-21/08-editors-content.md) | Medium | Fixed (EPIC-269) | Ctrl+F in Markdown and Ctrl+Z in image drawing do not work with a non-Latin keyboard layout |
| [EDT-B4](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | Removing a link's image never saves |
| [EDT-B5](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | Selecting a category also shows links of categories that only start with the same letters |
| [EDT-B6](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | Deleting one link without an id deletes all links without an id |
| [EDT-B7](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | The Collections tree offers file actions that do nothing or create broken links |
| [EDT-B8](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | Links dropped on "All" land in the selected category, and imports lose data |
| [EDT-B9](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | Moving a category by drag skips the confirmation and leaves the old category selected |
| [EDT-B10](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | In Git Diff, a late revision can overwrite the "Unstaged" side, and typing then saves the old text |
| [EDT-B11](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-265) | Any file change in the repository throws away loaded Git history |
| [EDT-B12](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-265) | After a failed commit on a new branch, the dialog cannot commit any more |
| [EDT-B13](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | "Retry" on a folder that failed to refresh does nothing, and one local case never recovers |
| [EDT-B14](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | A slow folder listing can replace the folder you moved to |
| [EDT-B15](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-258) | A failed file search says "No results" |
| [EDT-B16](code-review-2026-12-21/09-editors-tools.md) | Medium | Fixed (EPIC-269) | Typing fast in a board's text setting can lose characters |
| [UI-B2](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-253) | Global shortcuts work behind an open modal dialog |
| [UI-B3](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-253) | Enter on Cancel submits the dialog |
| [UI-B4](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-253) | Four dialogs show an empty title |
| [UI-B5](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-262) | Dragging a file out of the Explorer tree switches off all tooltips |
| [UI-B6](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-262) | A tab dropped on an overlapping window does nothing |
| [UI-B7](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-262) | A tag typed just before Save is lost |
| [UI-B8](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-262) | Tab leaves a dropdown open |
| [UI-B11](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-262) | Closed tabs stay in memory |
| [UI-B13](code-review-2026-12-21/10-uikit-shell.md) | Medium | Fixed (EPIC-262) | Toast messages are dropped without being shown, and their promise never settles |
| [MAIN-B10](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-257) | A failed save of `openWindows.json` leaves a window that cannot be closed |
| [MAIN-B11](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-263) | After a cancelled quit, close-to-tray stops working |
| [MAIN-B14](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-264) | Two videos opened at the same moment break the video server |
| [MAIN-B15](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-264) | A video session expires while its page is still open |
| [MAIN-B17](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-264) | The clipboard watcher's "no answer" check never fires |
| [MAIN-B18](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-263) | Waiting for a window that never becomes ready has no limit |
| [MAIN-B21](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-263) | Named-profile launches can fail or open an extra page |
| [MAIN-B22](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-261) | Script workers can hang their caller and outlive their window |
| [MAIN-B23](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-263) | A renderer reload leaves commands, Tor leases and searches running |
| [MAIN-B24](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-264) | Changes to `.asar` files are dropped by path watching |
| [MAIN-B25](code-review-2026-12-21/01-main-services.md) | Low | Fixed (EPIC-263) | A failed update check counts as done |
| [PLAT-B11](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-264) | Boards trusted long ago show a permission change that does not exist |
| [PLAT-B12](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (US-2437) | A second full-quality consumer is refused while the microphone restarts (US-2437, uncommitted) |
| [PLAT-B13](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (US-2437) | The microphone can stay on after its last consumer left during a restart (US-2437, uncommitted) |
| [PLAT-B14](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-263) | `requestRenderer` ignores its timeout and signal until the window is ready |
| [PLAT-B15](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-264) | A window reload aborts a resumable channel as "cancelled", not "detached" |
| [PLAT-B16](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-264) | The end of a shell's output can be lost when it exits under backpressure |
| [PLAT-B17](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-264) | `storage.get()` breaks on names every object has |
| [PLAT-B18](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-264) | Deleting `ui.log` can stop a board's logging until restart |
| [PLAT-B19](code-review-2026-12-21/02-board-platform.md) | Low | Fixed (EPIC-264) | The first watch on a board provider is subscribed twice |
| [CAT-B11](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | A toolset name conflict blocks all toolset catalog actions, including the one that would solve it |
| [CAT-B12](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | "Open pull request" does nothing after publishing a toolset or site extension |
| [CAT-B13](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | An old adoption record blocks publishing the item from another folder |
| [CAT-B14](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | Retrying a release after a failed link reports "already released" |
| [CAT-B15](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | A failed ZIP install or update of a board leaves a half-finished state |
| [CAT-B16](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | A disk error during a board download is an uncaught exception in main |
| [CAT-B17](code-review-2026-12-21/03-catalogs-tools.md) | Low | Fixed (EPIC-259) | Items from a disabled repository show a hex key as their source name |
| [CORE-B19](code-review-2026-12-21/04-renderer-core.md) | Low | Fixed (EPIC-257) | A pending settings or side-menu change is lost when the file reloads first |
| [CORE-B20](code-review-2026-12-21/04-renderer-core.md) | Low | Fixed (EPIC-263) | `app.fs.delete()` and `mkdir()` hide failures; a "moved" file can stay behind |
| [CORE-B21](code-review-2026-12-21/04-renderer-core.md) | Low | Fixed (EPIC-263) | Changing the script library folder twice quickly can leave the old folder active |
| [BRW-B13](code-review-2026-12-21/05-browser.md) | Low | Fixed (EPIC-260) | Clicking a link to a blocked address sends the tab back one page |
| [BRW-B14](code-review-2026-12-21/05-browser.md) | Low | Fixed (EPIC-260) | A page can renew its free automatic download by reloading itself |
| [BRW-B15](code-review-2026-12-21/05-browser.md) | Low | Fixed (EPIC-260) | hls.js requests with custom headers are never cancelled |
| [BRW-B16](code-review-2026-12-21/05-browser.md) | Low | Fixed (EPIC-260) | "Allow" for blocked popups does nothing when a popup window asked |
| [BRW-B17](code-review-2026-12-21/05-browser.md) | Low | Fixed (EPIC-260) | The dismiss button of one failed download clears the whole list |
| [BRW-B18](code-review-2026-12-21/05-browser.md) | Low | Fixed (EPIC-260) | Tor pages can reach services on the user's own machine directly |
| [AUT-B13](code-review-2026-12-21/06-automation-testing.md) | Low | Fixed (EPIC-266) | Response bodies of cross-site iframes are never returned |
| [AUT-B18](code-review-2026-12-21/06-automation-testing.md) | Low | Fixed (EPIC-266) | Hook and file-cleanup failures are missing from the suite report |
| [AUT-B19](code-review-2026-12-21/06-automation-testing.md) | Low | Fixed (EPIC-266) | Two quick main-process rebuilds can start two dev apps |
| [SCR-B12](code-review-2026-12-21/07-scripting-agent-surface.md) | Low | Fixed (EPIC-261) | Two first requests start two private MCP servers; the first one then refuses everything |
| [SCR-B13](code-review-2026-12-21/07-scripting-agent-surface.md) | Low | Fixed (EPIC-261) | Smaller confirmed bugs |
| [EDC-B17](code-review-2026-12-21/08-editors-content.md) | Low | Fixed (EPIC-269) | Drawing on an image that appeared later lands in the wrong place |
| [EDT-B17](code-review-2026-12-21/09-editors-tools.md) | Low | Fixed (EPIC-258) | A tree rebuilt while you type in its search box shows the previous filter |
| [EDT-B18](code-review-2026-12-21/09-editors-tools.md) | Low | Fixed (EPIC-258) | A folder that cannot be read looks empty |
| [EDT-B19](code-review-2026-12-21/09-editors-tools.md) | Low | Fixed (EPIC-258) | Pasting into the same folder asks to overwrite, then does nothing |
| [EDT-B20](code-review-2026-12-21/09-editors-tools.md) | Low | Fixed (EPIC-269) | `persephone.var.show()` fails when the variables file is open in another editor |
| [EDT-B21](code-review-2026-12-21/09-editors-tools.md) | Low | Fixed (EPIC-269) | Failures in Browser Profiles settings are silent |
| [EDT-B22](code-review-2026-12-21/09-editors-tools.md) | Low | Fixed (EPIC-258) | Folder View `refresh()` does not refresh the page |
| [UI-B9](code-review-2026-12-21/10-uikit-shell.md) | Low | Fixed (EPIC-262) | After a context-menu dialog closes, keyboard focus is lost |
| [UI-B10](code-review-2026-12-21/10-uikit-shell.md) | Low | Fixed (EPIC-262) | Closing one of two dialogs takes focus from the other |
| [UI-B12](code-review-2026-12-21/10-uikit-shell.md) | Low | Fixed (EPIC-262) | File icons can go blank in virtual lists |
| [UI-B14](code-review-2026-12-21/10-uikit-shell.md) | Low | Fixed (EPIC-262) | The scroll-right button is missing in board windows with many tabs |
| [UI-B15](code-review-2026-12-21/10-uikit-shell.md) | Low | Fixed (EPIC-262) | The sessions button of a tab cannot close its popover |
| [UI-B16](code-review-2026-12-21/10-uikit-shell.md) | Low | Fixed (EPIC-262) | A tooltip can open at the window corner after its control is gone |

## Appendix B: all refactorings

| ID | Priority | Effort | Refactoring |
|---|---|---|---|
| [MAIN-1](code-review-2026-12-21/01-main-services.md) | P1 | M | One owner for the app lifecycle (startup gate, quit state, disposal) |
| [MAIN-2](code-review-2026-12-21/01-main-services.md) | P1 | M | Give working-copy Git one runner and NUL-based parsers |
| [PLAT-1](code-review-2026-12-21/02-board-platform.md) | P1 | M | One owner for the end of a service process |
| [PLAT-2](code-review-2026-12-21/02-board-platform.md) | P1 | M | Write the router's invocation guard once |
| [PLAT-4](code-review-2026-12-21/02-board-platform.md) | P1 | M | Give a capture source a class and a profile (US-2437, uncommitted) |
| [CAT-1](code-review-2026-12-21/03-catalogs-tools.md) | P1 | L | One main-owned install record and transaction for toolsets and site extensions |
| [CAT-2](code-review-2026-12-21/03-catalogs-tools.md) | P1 | M | One lifecycle class for catalog items instead of two copied flows |
| [CORE-1](code-review-2026-12-21/04-renderer-core.md) | P1 | M | One `DraftStore` for unsaved work, instead of a cloned pipe |
| [CORE-2](code-review-2026-12-21/04-renderer-core.md) | P1 | M | A document version and a source stamp in the text host |
| [CORE-3](code-review-2026-12-21/04-renderer-core.md) | P1 | S | Encryption as document state, not as pipe re-reads |
| [BRW-1](code-review-2026-12-21/05-browser.md) | P1 | M | A `PageNetworkLog` class with an owner, and a separate session request hook |
| [BRW-2](code-review-2026-12-21/05-browser.md) | P1 | M | Main owns the life of a private session |
| [BRW-3](code-review-2026-12-21/05-browser.md) | P1 | M | Register a guest once |
| [AUT-1](code-review-2026-12-21/06-automation-testing.md) | P1 | M | One owner for attached CDP child sessions |
| [SCR-1](code-review-2026-12-21/07-scripting-agent-surface.md) | P1 | S | Make `ui` a context property and remove the global |
| [SCR-2](code-review-2026-12-21/07-scripting-agent-surface.md) | P1 | M | One script compiler for the renderer and the main process |
| [SCR-3](code-review-2026-12-21/07-scripting-agent-surface.md) | P1 | M | One registry for calls that outlive their request |
| [EDC-1](code-review-2026-12-21/08-editors-content.md) | P1 | S | Give remembered grid columns an owner that cannot remove data |
| [EDC-2](code-review-2026-12-21/08-editors-content.md) | P1 | M | Make the host transfer one transaction with one attach |
| [EDC-3](code-review-2026-12-21/08-editors-content.md) | P1 | M | Let the grid codec describe how to write back |
| [EDC-7](code-review-2026-12-21/08-editors-content.md) | P1 | S | One content-origin policy for rendered Markdown |
| [EDT-1](code-review-2026-12-21/09-editors-tools.md) | P1 | S | One owner for "a new name in this folder" |
| [EDT-2](code-review-2026-12-21/09-editors-tools.md) | P1 | M | Take the `..` row out of the provider's items |
| [EDT-3](code-review-2026-12-21/09-editors-tools.md) | P1 | M | Give link collections their own item operations |
| [UI-1](code-review-2026-12-21/10-uikit-shell.md) | P1 | M | One owner for overlay focus |
| [UI-2](code-review-2026-12-21/10-uikit-shell.md) | P1 | M | `DialogFrameView` for the shared dialog scaffolding |
| [UI-3](code-review-2026-12-21/10-uikit-shell.md) | P1 | S | Write the dialog how-to and remove the React examples |
| [NAV-1](code-review-2026-12-21/11-navigability.md) | P1 | M | Split `key-files.md` by area and stop describing the same file in two maps |
| [NAV-2](code-review-2026-12-21/11-navigability.md) | P1 | M | Remove the React and Emotion era from the standards |
| [NAV-3](code-review-2026-12-21/11-navigability.md) | P1 | S | Add an "Add X" page and fix the editor guide |
| [NAV-4](code-review-2026-12-21/11-navigability.md) | P1 | L | One record per catalog kind, and one folder layout for catalogs |
| [MAIN-3](code-review-2026-12-21/01-main-services.md) | P2 | M | Group the 157 files at the root of `src/main/`. **Done (EPIC-268)** |
| [MAIN-4](code-review-2026-12-21/01-main-services.md) | P2 | S | One helper for one-shot `persephone-snip` commands |
| [MAIN-5](code-review-2026-12-21/01-main-services.md) | P2 | S | Name the rules for "the renderer that owned this is gone" |
| [MAIN-6](code-review-2026-12-21/01-main-services.md) | P2 | S | Move window readiness into `OpenWindows` |
| [MAIN-7](code-review-2026-12-21/01-main-services.md) | P2 | S | One atomic file writer |
| [MAIN-8](code-review-2026-12-21/01-main-services.md) | P2 | S | Split `video-stream-server.ts` |
| [MAIN-9](code-review-2026-12-21/01-main-services.md) | P2 | M | Turn `path-watch-service.ts` into classes |
| [PLAT-3](code-review-2026-12-21/02-board-platform.md) | P2 | M | Remove the hops that only forward |
| [PLAT-5](code-review-2026-12-21/02-board-platform.md) | P2 | S | One facade for board host lifecycle |
| [PLAT-6](code-review-2026-12-21/02-board-platform.md) | P2 | M | Make the renderer's provider lease a class with its real name |
| [PLAT-7](code-review-2026-12-21/02-board-platform.md) | P2 | S | One contract for audio capture options (US-2437, uncommitted) |
| [PLAT-8](code-review-2026-12-21/02-board-platform.md) | P2 | M | Split the trust snapshot handling out of the supervisor |
| [PLAT-9](code-review-2026-12-21/02-board-platform.md) | P2 | S | Name the capability files and types for what they are |
| [PLAT-11](code-review-2026-12-21/02-board-platform.md) | P2 | S | Put the call path into the architecture doc |
| [CAT-3](code-review-2026-12-21/03-catalogs-tools.md) | P2 | M | Replace the callback policies of publish and release with a concrete workspace class |
| [CAT-4](code-review-2026-12-21/03-catalogs-tools.md) | P2 | M | One publish dialog model |
| [CAT-5](code-review-2026-12-21/03-catalogs-tools.md) | P2 | M | Put neutral code in neutral places with neutral names. **Done (EPIC-268)** |
| [CAT-6](code-review-2026-12-21/03-catalogs-tools.md) | P2 | S | One publish exclusion rule |
| [CORE-4](code-review-2026-12-21/04-renderer-core.md) | P2 | S | End the 28-file import cycle with four small cuts |
| [CORE-5](code-review-2026-12-21/04-renderer-core.md) | P2 | M | One durable store for renderer data files |
| [CORE-6](code-review-2026-12-21/04-renderer-core.md) | P2 | S | One codec for `scheme://base64(JSON)` links |
| [CORE-7](code-review-2026-12-21/04-renderer-core.md) | P2 | S | Split `node-fetch.ts` by job |
| [BRW-4](code-review-2026-12-21/05-browser.md) | P2 | S | Split the permission policy into app-window and web-page policies |
| [BRW-5](code-review-2026-12-21/05-browser.md) | P2 | S | One module for browser partitions and profile keys |
| [BRW-6](code-review-2026-12-21/05-browser.md) | P2 | M | One owner for "open something out of this page" |
| [BRW-7](code-review-2026-12-21/05-browser.md) | P2 | S | One fail-closed route state for Tor, proxied and Incognito pages |
| [BRW-8](code-review-2026-12-21/05-browser.md) | P2 | S | Give `editors/browser/` subfolders. **Done (EPIC-268)** |
| [BRW-9](code-review-2026-12-21/05-browser.md) | P2 | S | Always check the owner in browser IPC |
| [AUT-2](code-review-2026-12-21/06-automation-testing.md) | P2 | S | One result ledger for a test run |
| [AUT-3](code-review-2026-12-21/06-automation-testing.md) | P2 | S | Take the runner's request deadline from the call policy |
| [AUT-4](code-review-2026-12-21/06-automation-testing.md) | P2 | M | Put CDP waits on `PendingRequests` and give the navigation wait a class |
| [AUT-5](code-review-2026-12-21/06-automation-testing.md) | P2 | M | One action pipeline for "wait, act, confirm" |
| [AUT-6](code-review-2026-12-21/06-automation-testing.md) | P2 | M | Shared test helpers, and the matcher that is missing |
| [AUT-7](code-review-2026-12-21/06-automation-testing.md) | P2 | S | Remove the second runner in `integration-test/lib` |
| [AUT-8](code-review-2026-12-21/06-automation-testing.md) | P2 | S | One bundle table and one TypeScript entry runner for `scripts/` |
| [AUT-9](code-review-2026-12-21/06-automation-testing.md) | P2 | S | One document for the UI tests, and remove a wrong comment |
| [SCR-4](code-review-2026-12-21/07-scripting-agent-surface.md) | P2 | M | One loopback MCP server class for the public and the private endpoint |
| [SCR-5](code-review-2026-12-21/07-scripting-agent-surface.md) | P2 | M | Give each MCP client connection its own object |
| [SCR-6](code-review-2026-12-21/07-scripting-agent-surface.md) | P2 | S | Finish moving path rules into the call policy |
| [SCR-7](code-review-2026-12-21/07-scripting-agent-surface.md) | P2 | M | Split the sidebar panel node by panel kind |
| [SCR-8](code-review-2026-12-21/07-scripting-agent-surface.md) | P2 | S | Stop writing member lists in five Markdown places |
| [SCR-9](code-review-2026-12-21/07-scripting-agent-surface.md) | P2 | S | Make the MCP Inspector strict |
| [EDC-4](code-review-2026-12-21/08-editors-content.md) | P2 | M | Delete the "same view, different model" code from the editor views |
| [EDC-5](code-review-2026-12-21/08-editors-content.md) | P2 | S | Adding a content editor: make the registry complete and correct the guide |
| [EDC-6](code-review-2026-12-21/08-editors-content.md) | P2 | M | Markdown search should not rebuild the document |
| [EDC-8](code-review-2026-12-21/08-editors-content.md) | P2 | M | Move shared state and content path out of `BoardEditorModel` |
| [EDC-9](code-review-2026-12-21/08-editors-content.md) | P2 | S | `CompareEditor` is a view; use the shared diff host for syncing |
| [EDT-4](code-review-2026-12-21/09-editors-tools.md) | P2 | M | One base for the three Git models |
| [EDT-5](code-review-2026-12-21/09-editors-tools.md) | P2 | S | One projection function in `TreeProviderViewModel` |
| [EDT-6](code-review-2026-12-21/09-editors-tools.md) | P2 | S | A small shared "latest request wins" helper |
| [EDT-7](code-review-2026-12-21/09-editors-tools.md) | P2 | M | Split `tree-drop-actions.ts` by user model and drop its unused results |
| [EDT-8](code-review-2026-12-21/09-editors-tools.md) | P2 | S | Make the Mneme config views readable |
| [UI-4](code-review-2026-12-21/10-uikit-shell.md) | P2 | S | A disposed child leaves its parent by itself |
| [UI-5](code-review-2026-12-21/10-uikit-shell.md) | P2 | M | One dropdown field under `Select`, `MultiSelect` and `Autocomplete` |
| [UI-6](code-review-2026-12-21/10-uikit-shell.md) | P2 | S | Shared slot code for `ListItem` and `TreeItem` |
| [UI-7](code-review-2026-12-21/10-uikit-shell.md) | P2 | S | `PopoverView` and `openMenu` handle their own anchor |
| [UI-8](code-review-2026-12-21/10-uikit-shell.md) | P2 | M | Split `PageTabView` by job |
| [NAV-5](code-review-2026-12-21/11-navigability.md) | P2 | S | Put `overview.md` in reading order and move the board half out |
| [NAV-6](code-review-2026-12-21/11-navigability.md) | P2 | S | Trim `agents-common.md` to what every session needs |
| [NAV-7](code-review-2026-12-21/11-navigability.md) | P2 | M | One declaration per setting |
| [MAIN-10](code-review-2026-12-21/01-main-services.md) | P3 | S | Separate launch parsing from `utils.ts` |
| [MAIN-11](code-review-2026-12-21/01-main-services.md) | P3 | S | Let `SidecarProcess` own restart |
| [PLAT-10](code-review-2026-12-21/02-board-platform.md) | P3 | S | One helper to open a host service channel in the renderer |
| [CAT-7](code-review-2026-12-21/03-catalogs-tools.md) | P3 | S | Use the kind descriptor instead of `kind === "toolset"` |
| [CAT-8](code-review-2026-12-21/03-catalogs-tools.md) | P3 | S | Give toolsets and site extensions the missing Discard action |
| [CORE-8](code-review-2026-12-21/04-renderer-core.md) | P3 | S | Move window transfer and duplicate out of `PagesLifecycleModel` |
| [CORE-9](code-review-2026-12-21/04-renderer-core.md) | P3 | S | Merge the tiniest files in `content/` |
| [CORE-10](code-review-2026-12-21/04-renderer-core.md) | P3 | S | Group the flat `api/` root. **Done (EPIC-268)** |
| [BRW-10](code-review-2026-12-21/05-browser.md) | P3 | S | Simplify the one-shot media grants |
| [AUT-10](code-review-2026-12-21/06-automation-testing.md) | P3 | S | Drop the paths for older apps from the test host |
| [AUT-11](code-review-2026-12-21/06-automation-testing.md) | P3 | S | Small structure fixes in the test host |
| [SCR-10](code-review-2026-12-21/07-scripting-agent-surface.md) | P3 | S | One guide index in the main process |
| [EDC-10](code-review-2026-12-21/08-editors-content.md) | P3 | S | Image annotations: size and tool list need one owner |
| [EDC-11](code-review-2026-12-21/08-editors-content.md) | P3 | S | `ImageActionsToolbarView` should not know its hosts |
| [EDT-9](code-review-2026-12-21/09-editors-tools.md) | P3 | M | Move the shared link rows out of `editors/link-editor` |
| [EDT-10](code-review-2026-12-21/09-editors-tools.md) | P3 | S | Fold small near-copies |
| [UI-9](code-review-2026-12-21/10-uikit-shell.md) | P3 | S | Put `uikit/` under the strict null check |
| [NAV-8](code-review-2026-12-21/11-navigability.md) | P3 | M | Group the flat files of `src/main` by subject |
| [NAV-9](code-review-2026-12-21/11-navigability.md) | P3 | S | Repair comments damaged by the task-id removal |
