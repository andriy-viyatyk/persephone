# US-2652: Merge small test modules

Epic: [EPIC-287](../../epics/EPIC-287.md). Finding: AUT2-1 (3) in
[06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md).

## Goal

Merge small test modules, so that the runner starts the test app fewer times. No test changes (one fallback in step 3).

## Background

- A module is a folder under `integration-test/tests/` that holds `.test.mjs` files directly. Nested folders are
  modules of their own. `integration-test/run.mjs` (`byModule`) starts one app with a fresh profile for each module.
  One start costs about 8.4 s (estimate from the review).
- Tests of one module share the profile. The files of a module run in the order of their paths.
- A module stays under about 50 tests and 8 minutes
  ([integration-tests.md](../../standards/integration-tests.md), "Layout and naming"; US-2653 changes that sentence
  to 8 minutes).
- Every move below keeps the folder depth. **No relative import changes**, also not `ctx.file("../../../fixtures/...")`
  in `notebook.test.mjs` and `todo.test.mjs`.
- Published boards: `closePublishedSample()` (`tests/published-boards/helpers.mjs`) closes the page and calls
  `app.boards.unregisterBoard`. That stops the board's service (`api.stopModuleService`) and removes its trust
  (`BoardLifecycle.unregister`, `src/renderer/api/boards/board-lifecycle.ts`). So one board's editor, file masks,
  capability and service are gone before the next board's test starts.
- US-2649 comes first. It adds `export const alone = "<resource>"` to test files. A module that holds both kinds of
  file costs a second start with more than one worker. For that reason every merged module here holds one kind.

## Implementation plan

### 1. Record the list before the move

- [x] Write a script in the scratchpad folder (not in the repository). For each `integration-test/tests/**/*.test.mjs`
  it imports the file and writes one line per test: file, name, `requires`, SHA-256 of `run.toString()`, and SHA-256
  of the whole file. Save the output as `before`.
- [x] Save the output of `node integration-test/run.mjs --list`.
- [x] Search the test tree and `integration-test/lib/` for an import of a `.test.mjs` file. None is expected.

### 2. Published boards: 24 modules become 6

Move each file with `git mv` from `published-boards/<board>/<board>.test.mjs` to
`published-boards/<subject>/<board>.test.mjs`. Remove the empty folders. `helpers.mjs` and `office-samples.mjs` stay.

| New module | Files (tests) | Tests | Time (rough) |
|---|---|---|---|
| `published-boards/documents` | pdf-viewer (4), word-viewer (3), excel-viewer (3), powerpoint-viewer (4), drawio-viewer (3) | 17 | about 1 min |
| `published-boards/file-inspectors` | cert-viewer (3), pe-viewer (4), font-viewer (3), sqlite-viewer (4), torrent-viewer (1), agent-log-viewer (3) | 18 | about 1 min |
| `published-boards/editors-and-games` | notebook (3), todo (3), force-graph (3), theme-editor (5), chess (4), gem-keep (3), `boards/published/published.test.mjs` (1) | 22 | about 1 min |
| `published-boards/agents` | aivision-explorer (7), claude-agent (3) | 10 | up to 2.5 min |
| `published-boards/speech` | speech-to-text (6), text-to-speech (4), translate (1) | 11 | under 1 min |
| `published-boards/audio` | audio-player (4), wake-word (4) | 8 | about 1 min |

The times are guesses from the test files, without the app start. They are not measured. Step 6 measures them.

`boards/published/published.test.mjs` moves to `published-boards/editors-and-games/published.test.mjs`. It copies and
opens the chess board, so it belongs with the published boards. Its imports (`../../helpers/...`,
`../../../lib/...`) resolve the same from the new folder. The `boards/published` module goes away.

Interference check (all 24 test files and `helpers.mjs` were read; manifests in `../persephone-boards/boards`):

- **Copies.** Each board is copied to its own folder `boards/published-checkout/<id>`. Board data, settings and
  runtimes are per board.
- **File masks.** The masks of the boards in one module do not overlap. `force-graph` also has a content mask
  (`"type": "force-graph"`); only its own sample matches it.
- **Capabilities.** `cert-viewer` (`certificate.view`), `theme-editor` (`theme.edit`), `speech-to-text`
  (`speech.transcribe`), `text-to-speech` (`speech.synthesize`), `translate` (`text.translate`), `wake-word`
  (`speech.wake`). Each has one provider among the published boards, and unregister removes it.
- **App settings.** Only `theme-editor` changes the app theme and adds custom themes. Its `cleanupThemeEditor`
  restores the theme and deletes the themes. The settings tests of `claude-agent`, `speech-to-text` and
  `text-to-speech` only read, and close the Settings page.
- **Services and processes.** `claude-agent`, `speech-to-text`, `text-to-speech`, `translate`, `torrent-viewer`,
  `wake-word`: unregister stops the service. `sqlite-viewer`'s process ends asynchronously; only the next copy of the
  same board touches its folder, and `registerPublishedBoard` retries the delete.
- **Speech.** Nothing is installed or downloaded. `speech-to-text` asserts that its recorder is disabled, and
  `text-to-speech` asserts that `speak` is refused. So the `speech` module uses no audio device.
- **Claude Agent.** It asserts an empty SDK folder and no `test-home/.claude/projects`. No other board in `agents`
  writes there. `agent-log-viewer` writes its `.claude` samples under `boards-samples/`, and it is in another module.
- **Theme Editor and Todo** run in one app: `theme-editor` sorts before `todo` and restores the theme in `finally`.
- **Audio.** `audio-player` plays a sound and `wake-word` records from the fake microphone. Each closes its page.
  The wake-word tests check the capture indicator, which playback does not show.

### 3. Other modules

Paths are under `integration-test/tests/`. Use `git mv`. Fixture folders stay where they are.

| New module | Moved files | Stays in the module | Tests | Starts saved |
|---|---|---|---|---|
| `core/desktop-state` (new) | `core/desktop-awareness/desktop-awareness.test.mjs`, `core/desktop-requirement/desktop-requirement.test.mjs`, `core/unseen-mode/minimized-page-visibility.test.mjs`, `core/unseen-mode/unseen-mode.test.mjs` | none | 7 | 2 |
| `editors/graphics-preview` (new) | `editors/html/html.test.mjs`, `editors/svg/svg.test.mjs`, `editors/mermaid/mermaid.test.mjs` | none | 11 | 2 |
| `shell/feedback` (new) | `shell/notifications/notifications.test.mjs`, `shell/tooltips/tooltips.test.mjs`, `shell/keep-screen-awake/keep-screen-awake.test.mjs` | none | 6 | 2 |
| `shell/tabs` | `shell/grouping/grouping.test.mjs` | the 4 files of `shell/tabs` | 23 | 1 |
| `boards/lifecycle` | `boards/info/info.test.mjs`, `boards/frame-sessions/frame-sessions.test.mjs` | `board-placeholders`, `lifecycle` | 23 | 2 |
| `browser/automation/observe` | `browser/automation/routes/routes.test.mjs`, `browser/automation/snapshot-values/snapshot-values.test.mjs` | `observe.test.mjs` | 24 | 2 |
| `browser/automation/actions` | `browser/automation/frames/frames.test.mjs` | `actions.test.mjs` | 22 | 1 |
| `capabilities/providers` (new) | `capabilities/speech/discovery.test.mjs`, `capabilities/translate/translate.test.mjs` | none | 8 | 1 |
| `sidebar/panels` | `sidebar/boards-discovery/boards-discovery.test.mjs` | `other-panels.test.mjs` | 8 | 1 |

Each of these modules should stay far under the limit (a guess from the test files).

Interference check:

- **`core/desktop-state`.** All four files are about window visibility. `desktop-awareness` and
  `minimized-page-visibility` restore the window in `finally`; `desktop-requirement` restores it in `afterAll`.
  `minimized-page-visibility` and `unseen-mode` restore `main.unseenMode`. The file hooks stay per file.
- **`editors/graphics-preview`.** All three files use `tests/helpers/clipboard.mjs` with `restoreClipboard` as
  `afterEach`, so they are one kind (`clipboard`). Their fixture folders do not overlap.
- **`shell/feedback`.** Order: keep-screen-awake, notifications, tooltips. Notification tests close all toasts in
  `finally`. The Keep Screen Awake test turns the switch off again but leaves the quick-settings popover open. The
  popover hangs from a header button; the tooltip test hovers the tab strip's add button. Confirm in step 6 that the
  popover does not cover it. Fallback, only if it does: the tooltip test first closes the popover with Escape in
  its own setup. That changes one test file, and its body hash in step 6.
- **`shell/tabs`.** `grouping` asserts only its own page ids, and one compare pair; the runner closes the pages of
  earlier tests.
- **`boards/lifecycle`.** `info` and `frame-sessions` untrust their boards in `finally`. `info` restores its manifest
  and closes the page that it restored after a restart. The lifecycle tests look up their own boards.
- **`observe`, `actions`.** Each test opens its own browser page and closes it. `routes` and `snapshot-values` start
  their own servers on port 0; `routes` calls `unrouteAll`.
- **`capabilities/providers`.** Different capability ids (`speech.synthesize`, `text.translate`). `translate`
  restores the setting `browser-translate-target`. Neither uses an audio device. `capabilities/voice` uses the
  microphone, so `speech` does not go there.
- **`sidebar/panels`.** `boards-discovery` closes its page and untrusts its two boards. `other-panels` asserts an
  empty Boards panel for another folder, and looks for its own file in Recent Files.

### 4. One kind per module (with US-2649 in place)

- [x] Look at the `alone` export of every moved file and of the files that stay in a target module. A merged module
  holds one kind:
  - `core/desktop-state`: all four files have `export const alone = "foreground"`. Without it on
    `unseen-mode.test.mjs` the module is mixed. Without it on `desktop-requirement.test.mjs` its untagged
    minimize and restore tests could run in another part than the tests that depend on them.
  - `editors/graphics-preview`: all three `"clipboard"`.
  - `published-boards/audio`: both files `"audio"`, or neither, as US-2649 decided for audio.
  - All other merged modules: no file has `alone`. If US-2649 marked one, undo that merge or move the file to a
    module of the same kind.
- [x] A missing `alone` line is added as one line. No test body changes.

**Note for US-2649** (moves done before it, so step 4 is open). Add these `alone` lines there:

| Merged module | Files | `alone` |
|---|---|---|
| `core/desktop-state` | `desktop-awareness`, `desktop-requirement`, `minimized-page-visibility`, `unseen-mode` | `"foreground"` in all four (`unseen-mode` needs the explicit line) |
| `editors/graphics-preview` | `html`, `mermaid`, `svg` | `"clipboard"` in all three |
| every other merged module, also `published-boards/audio` | all | none |

### 5. Documents

- [x] `doc/standards/integration-tests.md`, "Published boards": the layout is
  `tests/published-boards/<subject>/<board-id>.test.mjs`. List the six subjects. A new board's file goes into the
  module of its subject; a new module needs a new subject.
- [x] `doc/standards/integration-tests.md`, "Sandbox and isolation", last bullet:
  `tests/core/unseen-mode/minimized-page-visibility.test.mjs` becomes
  `tests/core/desktop-state/minimized-page-visibility.test.mjs`.
- [x] `doc/standards/how-to-add.md` (line 222): `tests/shell/keep-screen-awake/...` becomes
  `tests/shell/feedback/keep-screen-awake.test.mjs`.
- [x] `.claude/skills/ui-tests/SKILL.md` (line 89): the new published-boards layout, not "one module per board".
- [x] `assets/guides/agents/boards/testing.md` (line 49): the tests live in
  `integration-test/tests/published-boards/<subject>/<board-id>.test.mjs`.

### 6. Check

- [x] Run the list script again (`after`). Compare by test name, `requires` and body hash: both lists have the same
  multiset, 1,792 tests. Compare the file hash too: every moved file is identical, except a line added in step 4.
  Every changed path is in the tables above.
- [x] `node integration-test/run.mjs --list`: same totals as before (1,792 tests, same skipped count); 33 module
  folders fewer.
- [x] Run the merged modules. They count as rewritten in this epic. Use one command, with US-2649 in place:
  `npm run test:ui -- --workers 2 --area published-boards/documents,published-boards/file-inspectors,published-boards/editors-and-games,published-boards/agents,published-boards/speech,published-boards/audio,core/desktop-state,editors/graphics-preview,shell/feedback,shell/tabs,boards/lifecycle,browser/automation/observe,browser/automation/actions,capabilities/providers,sidebar/panels`.
  Record the result here, with each module's duration (limit: about 8 minutes).

## Starts and saving

| | Before | After |
|---|---|---|
| App starts, default run (Windows, with the boards checkout) | 124 | 91 |
| App starts with `--with git,mneme,network,tor,mic` | 127 | 94 |

33 starts saved: published boards 19 (24 modules and `boards/published` become 6), other modules 14. About
33 x 8.4 s = 277 s, about 4.6 minutes. This is an estimate.

## Modules that stay

| Module (tests) | Reason |
|---|---|
| `boards/sessions` (4) | Listens on port 80 (`port-80`, must run alone). Merging it with a parallel neighbor costs a second start. |
| `shell/snip` (4) | Replaces `spawn` in the main process, hides and shows every window of the app and restarts it. No neighbor of the same subject. |
| `core/smoke` (2) | The check of a first start on a fresh profile, and the example that `integration-test/README.md` links. |
| `core/virtual-desktop` (1) | Skipped without `--with virtual-desktop --desktop`, so it starts no app in a normal run. |
| `browser/automation/dialogs` (5) | Sends Win32 input to a native box (`native-dialog`, must run alone). Its neighbors run in parallel. |
| `capabilities/recording` (5), `browser/tabs` (5), `core/open-links` (5), `sidebar/watching` (5), `editors/env-vars` (5), `tools/guides` (5), `shell/lifecycle` (5) | More than four tests; not merged in this task. |
| `tools/mneme`, `tools/git` | No runnable test without `--with`; many tests with it. |
| `tools/catalog`, `tools/tools-hub`, `boards/catalog`, `browser/site-extensions` | US-2653. |

## Concerns

- **First shared profile.** The interference check is from reading the code. Only step 6 proves it.
- **`published-boards/agents`** is likely the slowest new module, because `aivision-explorer` has seven long tests
  on the live object tree. It is far under the limit, so `claude-agent` stays with it.
- **Old identities.** A test is identified by file and name. A saved `reports/last-failed.json` or a baseline from
  before the move reports the old paths as gone. Run the list again after the merge.

## Acceptance criteria

- [x] The same test names, `requires` and bodies before and after (script of step 6). No test added or removed. The only allowed differences are
  an `alone` line of step 4 and the fallback of step 3.
- [x] Six modules under `published-boards/`; `boards/published` and the other emptied folders are gone.
- [x] No merged module has more than 50 tests or runs longer than about 8 minutes.
- [x] No merged module holds both a file with `alone` and a file without it (see Background).
- [x] The tests of the merged modules pass, or a failure is shown to happen also before the move.
- [x] The documents of step 5 name the new paths.

## Files changed

| Files | Change |
|---|---|
| `integration-test/tests/published-boards/<board>/*.test.mjs` (24) and `tests/boards/published/published.test.mjs` | Moved to six subject folders |
| `integration-test/tests/{core,editors,shell,boards,browser,capabilities,sidebar}/...` (the files of step 3) | Moved |
| `doc/standards/integration-tests.md`, `doc/standards/how-to-add.md` | New paths and layout |
| `.claude/skills/ui-tests/SKILL.md`, `assets/guides/agents/boards/testing.md` | New published-boards layout |

No change needed: `integration-test/run.mjs`, `lib/`, `test-setup.mjs`, `fixtures/`, `seed/`,
`tests/published-boards/helpers.mjs`, `tests/published-boards/office-samples.mjs`, every `tests/**/helpers.mjs`,
`eslint.config.mjs`, `scripts/`, `doc/architecture/key-files/test-host.md` (it names folders that stay),
`integration-test/README.md`.

## Results (2026-12-25)

- 1,797 tests before and after the move, the same names, tags, bodies and files. Modules: 128 to 95 at this point (with the catalog split of US-2653 it is 102).
- The merged modules ran with two workers: all passed, except once `US-2622 The filter of the new page list highlights the first match` (`shell/tabs`): Arrow Down had no effect. It passed in 4 later runs and in a loop
  of 360 repetitions with two workers. The cause is not known.
- Times with app start: `documents` 41 s, `file-inspectors` 42 s, `editors-and-games` 48 s, `agents` 31 s, `speech` 39 s, `audio` 32 s, `boards/lifecycle` 79 s, `shell/tabs` 107 s, `observe` 28 s, `actions` 40 s,
  `providers` 22 s, `sidebar/panels` 26 s, `shell/feedback` 15 s (the popover did not cover the button), `core/desktop-state` 26 s.
- Not run: `editors/graphics-preview` as a whole (it writes the clipboard); its test `Open in Drawing ...` ran in US-2651.
