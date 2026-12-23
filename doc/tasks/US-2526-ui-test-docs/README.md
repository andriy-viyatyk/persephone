# US-2526: One document per question about UI tests

Epic: [EPIC-267](../../epics/EPIC-267.md). Finding AUT-9 in
[06-automation-testing.md](../../reviews/code-review-2026-12-21/06-automation-testing.md).

## Goal

Each question about UI tests has one place: the README for "write a test and run it", the standards page for the
contract, the skill for the agent's steps. The test files lose a comment that is not true.

## Background

| Text | Size today | Problem |
|------|-----------|---------|
| `integration-test/README.md` | 14 KB | Mixes the first steps with the contract; no sample test |
| `doc/standards/integration-tests.md` | 43 KB | Repeats itself; holds app internals |
| `.claude/skills/ui-tests/SKILL.md` | 14 KB | Repeats both; `.claude/` is not edited by this task |

- The rule about when tests may run is owned by
  [agents-common, "Smoke test, not UI tests"](../../agents-common.md#smoke-test-not-ui-tests). It now allows single
  tests (the new ones, and rewritten ones) and forbids areas and the full suite. README and standards link to it and
  do not restate it. The epic owner edits `agents-common.md`.
- `ctx.app.withOptions({ timeout?, maxLength?, dialog? })` exists (`src/test-host/app-proxy.ts`). Its options go
  through `proxyCall` to the same `runCall` as `ctx.call` (`src/test-host/context-operations.ts`). So the reason
  "the app stand-in cannot pass call options" is not true.
- The sample test is `integration-test/tests/core/smoke/file.test.mjs`.
- `doc/architecture/ui-test-runner.md` explains how the runner is built. `doc/architecture/browser-editor.md`
  section "Unseen mode and guest visibility" explains guest visibility.

## Implementation plan

1. [x] Rewrite `integration-test/README.md` (6-8 KB), in this order:
   - What it is, and a link to the run rule.
   - "Write your first test": the full text of `tests/core/smoke/file.test.mjs`, named, with a short note per step.
     Path form `tests/<area>/<module>/<feature>.test.mjs`.
   - "Helpers": one line each for `app`, `root`, `handle`, `call`, `callText`, `set`, `waitFor`, `expect`,
     `expect.poll`, `script`, `openBrowser`, `usePage`, `restartApp`, `launchSecondInstance`, `file`, `log`,
     `fixture`, `httpUrl`, `httpsUrl`, `_getClient`; `test.skip` / `only` / `fails`; file hooks.
   - "Run": `npm start`; one test `npm run test:ui -- --area core/smoke --test "open fixture"`; `--list`,
     `--with`, `--rerun-failed`, `--keep-open` with `test:ui:call`, `--attach`, `--prod`, `--app`. A skipped test
     proves nothing: give what it requires (for example `--with git`) until the summary shows `0 skipped`.
   - "Reports": `reports/latest.md`, `screenshots/`, `runs/<run-id>/<module-id>/`.
2. [x] Rewrite `doc/standards/integration-tests.md` (aim: 30 KB or less). Headings: Parts; Layout and naming; Test
   context; Requirement tags; Sandbox and isolation; Fixtures and servers; Targets and modes; Selecting tests;
   Timeouts (table from `lib/config.mjs` `BASE_TIMEOUTS`); Product host options; Page cleanup and attention;
   Reports and exit codes; Virtual desktop.
   - Take in the authoring rules that only the skill holds today: module size (about 50 tests and 3 minutes, split
     by feature), append to the owning module, UTF-8 without BOM and LF fixtures with a final newline, reset mutable
     fixtures at test start, save and close changed pages, per-test folders, area helpers in
     `tests/<area>/helpers.mjs`, no fixed sleeps (`waitFor` retries false predicates, not call errors).
   - Fix facts found wrong: "Browser storage state (F2) is planned work" (`openBrowser` takes `storageState`,
     `src/test-host/browser-helpers.ts`); wrapper argument errors exit 2 (`run.mjs` `main`), the page names only
     0, 1 and 3.
   - Drop task ids and history ("retired", "unchanged MCP tests").
   - Do not list module folders one by one; point to `--list`.
   - Check every other fact that stays against `run.mjs`, `lib/` and `src/test-host/`.
3. [x] Move to `doc/architecture/ui-test-runner.md` a short "Desktop placement" section: the registry values and
   their type and length checks, `koffi` COM vtable slots, `intptr_t` handles, the HRESULT exception, and why the
   move happens before the first `showInactive()`. These are facts about the code, not the test contract.
4. [x] Delete the false comments in `integration-test/tests/` with a Node script in the scratchpad. Pattern:
   `ctx.call(Text)? (remains|is required) because … (stand-in|call options|dialog-aware)`. Today: **172 comments in
   24 files** (50 whole `//` lines, 122 inline `/* */`). 147 of them have the wording of the finding; 25 say the
   same in other words (`folder-view`, `shell-helpers`, `sidebar-helpers`, `profiles`). Keep the line endings.
   ```js
   // before
   await /* ctx.call remains because the app stand-in cannot pass call options such as { dialog: true } or maxLength. */ ctx.call("dialogs[0].click", ["Save"], { dialog: true });
   // after
   await ctx.call("dialogs[0].click", ["Save"], { dialog: true });
   ```
5. [x] Check: a script compares each touched file with `HEAD` and fails unless the only difference is the removed
   comments; `node --check` on every touched file; `npm run lint`; all relative links and anchors of the three
   documents resolve. No UI test is run: only comments change in test files.

## Result

- README is 4.3 KB (under the 6-8 KB aim; nothing needed more). Standards page is 30.8 KB with CRLF endings (from 43 KB).
- 170 comments removed; 2 shortened to "The history holds full payloads." and "Tool schemas are long.".
- Checked: comment and token comparison with HEAD (only comments differ), `node --check` on the 24 files,
  `scripts/docs-check.mjs` (no finding in the three documents). No UI test was run.

## Where each section goes

R = README, S = standards, K = skill proposal below, A = `ui-test-runner.md`.

### `integration-test/README.md` today

| Section | Goes to |
|---------|---------|
| Intro (wrapper and product host) | R one sentence; rest deleted, repeat of S "Ownership and layout" |
| Run the suite: command list | R |
| Run the suite: targets, `--prod`, `--app`, `--open` | R one line each; S "Targets and modes" |
| Run the suite: per-attempt timeout | S "Timeouts" |
| Run the suite: profile, ports, seed, port and lock refusal | S "Sandbox and isolation" (the seed and port facts are only here) |
| Run the suite: `/refused`, boards catalog | Deleted, repeat of S "Runs and profile lifecycle" |
| Run the suite: boards checkout, tags, `--area`, `--test`, `--list`, `--rerun-failed`, Tor | S "Requirement tags", "Selecting tests"; R commands only |
| Run the suite: fake media, `LOCALAPPDATA`, board-only environment, attach | Deleted, repeat of S "Runs and profile lifecycle" |
| Wrapper and product artifacts | S "Reports"; R report paths |
| Test layout and context: layout, context members, suite helpers | R helper list; S "Layout and naming", "Test context" |
| Test layout and context: browser, board, capability folders | S, the naming rules and shared helper files only |
| Test layout and context: coded errors, loopback servers | S "Test context" |
| Test layout and context: published boards, samples | S "Fixtures and servers" |

### `doc/standards/integration-tests.md` today

| Section | Goes to |
|---------|---------|
| Ownership and layout | S "Parts" (short); `_meta` and `script.result` follow stay there |
| Runs: targets, standalone runner, `--init`, reporters, window identity | S "Targets and modes", "Product host options", "Reports"; second copy of the window identity paragraph deleted |
| Runs: Linux development, `CHROME_DESKTOP` | S "Targets and modes"; `CHROME_DESKTOP` deleted, repeat of A |
| Runs: fixture servers, certificate, `/refused`, catalog, update-release | S "Fixtures and servers" |
| Runs: per-module profile, requirements, attach, selection, Tor, seed | S "Requirement tags", "Targets and modes", "Selecting tests" |
| Runs: `LOCALAPPDATA`, board-only environment, fake media, keyring switches, unseen mode | S "Sandbox and isolation" |
| Runs: virtual desktop opt-in; `main.session.locked`, `desktopVisible` | S "Virtual desktop", "Test context" |
| Product host options (table, `test.only` and others, timeouts, unawaited calls, file hooks) | S "Product host options", "Timeouts", "Test context" |
| Product host options: cleanup, attach windows, `usePage`, `root`, failure bundle | S "Page cleanup and attention", "Targets and modes", "Test context", "Reports" |
| Product host options: trash, downloads, redaction | S "Sandbox and isolation" |
| Product host options: stand-in, `restartApp`, `waitFor`, `expect.poll`, logs | S "Test context" |
| Reports and parity | S "Reports and exit codes" |
| Authoring rules | S "Layout and naming", "Fixtures and servers", "Test context"; the second copies of `waitFor`, `expect.poll`, published boards and coded errors are deleted |
| Authoring rules: attention paragraph | S "Page cleanup and attention" |
| Minimized browser Page Visibility | S "Sandbox and isolation": two sentences (a minimized owned run reports guests as visible, popup windows do not; test file and the manual cross-origin check); the rest deleted, repeat of `browser-editor.md` "Unseen mode and guest visibility" |
| Desktop awareness and placement | S "Virtual desktop" (what a test can read and what the guard changes); adapter internals to A |

### `.claude/skills/ui-tests/SKILL.md` today (not edited)

| Section | Goes to |
|---------|---------|
| Intro and run rule | K, word for word |
| Runner paragraph (`--open`, `--attach`, fixtures, tags) | Deleted, repeat of S; K keeps the link |
| Fake media, `LOCALAPPDATA`, board-only environment | Deleted, repeat of S "Sandbox and isolation" |
| Run and fix, steps 1-5 | K, shorter |
| Add a test: fixtures, folders, published boards | Deleted, repeat of S |
| Add a test: authoring rules | S (step 2 above); K keeps the link |
| Add a test: last sentence "Run the affected area and full suite" | Deleted: it contradicts the run rule |

## Skill proposal (for the user)

Replacement text for `.claude/skills/ui-tests/SKILL.md`. The rule paragraph is copied from the file as it is now.
Check it again before pasting.

````markdown
---
name: ui-tests
description: Use when asked to run the UI tests, work on UI integration tests or test:ui, or add a UI test.
allowed-tools: Read, Grep, Glob, Bash, Edit, Write
---

# UI integration tests

Use for “run the UI tests” or “add a test for X”. The test instance is separate from the user's app. Do not use the ordinary Persephone MCP connection for it. See `doc/standards/integration-tests.md` for the complete contract.

During task or epic implementation run only individual tests: the ones you created, and existing ones you had to rewrite because the implementation changed (`npm run test:ui -- --area <folder> --test "<name part>"`; a skipped test proves nothing, so add `--with git` or what it requires). Never run a full area or the full suite during development ("Smoke test, not UI tests" in `doc/agents-common.md`). The full suite is a pre-release step the user starts; after a full run, update "Last full UI test run" in `doc/standards/release-process.md`. The US-2026 prod target is an optional draft-release post-check, never a mandatory release step.

## Run and fix

1. For the dev target `npm start` must be running (`.vite/dev-server.json`); restart it when the runner cannot validate it. `--prod` needs it stopped.
2. Run the selection with `--keep-open`. On failure read only the failing sections of `integration-test/reports/latest.md`.
3. Reproduce in the kept app: `npm run test:ui:call -- <path> '[args]'` (`--text`, `--dialog`, `--max-length N`).
4. Decide whether the app or the test is wrong and fix the owner. Do not weaken an assertion. A main-process change needs a fresh test instance.
5. Close with `npm run test:ui:call -- --close`, then run `npm run test:ui -- --rerun-failed --keep-open` until green. A green subset is not a full-suite run. Close the test app at the end; never close the user's app.

## Add a test

Follow "Write your first test" in `integration-test/README.md`, then "Layout and naming" in `doc/standards/integration-tests.md`.
````

## Concerns / Open questions

- Step 3 touches a fourth document. Without it the adapter facts are either lost or stay in the contract.
- Two inline comments also explain a large `maxLength` ("the history holds full tool and resource payloads", "tool
  schemas are long"). The plan deletes them whole; the option at the call shows the need.
- The epic owner edits `agents-common.md` for the new run rule. The README link uses the unchanged section title.

## Acceptance criteria

- README is 6-8 KB and has a real sample test, the helper list, the run commands and the report paths.
- The standards page is at most 30 KB, holds the contract only, and every rule and needed fact of today is in it,
  in `ui-test-runner.md`, or in the page named in the table.
- Neither page restates or contradicts the run rule.
- `doc/standards/integration-tests.md` and every other path that the skill names still resolve.
- No matching comment remains; the diff of `integration-test/tests/` holds removed comments only; `node --check`
  passes on every touched file.

## Files Changed

| File | Change |
|------|--------|
| `integration-test/README.md` | Rewrite |
| `doc/standards/integration-tests.md` | Rewrite, shorter |
| `doc/architecture/ui-test-runner.md` | New "Desktop placement" section |
| 24 files under `integration-test/tests/` | Comments removed |

No change: `integration-test/run.mjs`, `integration-test/lib/`, `src/`, `.claude/`, `doc/agents-common.md`.
