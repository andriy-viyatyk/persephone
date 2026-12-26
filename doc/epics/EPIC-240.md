# EPIC-240: Browser agent gate and test-run owner

## Status

**Status:** Completed 2026-12-11
**Created:** 2026-12-11

## Overview

Roadmap item **2.3** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.2). The
browser access rule itself has one owner (`agent-access.ts`), but which member it applies to is decided in the
facade, in eight collaborators, or only through `Page.restricted()`: the private-page and test-power checks are spelled
about 30 times. The EPIC-207 test-power collaborators (clock, storage, routes, clipboard, downloads) sit in
`editors/browser/` but serve only the facade; three of them carry agent descriptors outside the describe check. The
test-run state (routes, init scripts, clock, clipboard isolation, held input) has no owner, so the web-app runner
hard-codes a five-step reset, and on an adopted user page that reset removes *everything* (all routes, all init
scripts), not only what the run added. The gating tiers look accidental: `addInitScript` and `clock.install()` need
only page access, while `route()` needs test power. `BrowserEditorFacade` grew to 814 lines.

This epic gives the browser agent policy one gate with one declared tier per member, gives the test run one owner
that undoes exactly what the run added, moves the script-facing halves of the sub-facades into `scripting/`, gives the
per-route input state one registry, and shares the remote `.app` call plumbing with the board facade.

Findings: BRW-5 ([04](../reviews/archive/refactoring-2026-12/04-browser.md)), AUT-4, AUT-5
([05](../reviews/archive/refactoring-2026-12/05-automation-test-runner.md)), SCR-3, SCR-4, SCR-5
([06](../reviews/archive/refactoring-2026-12/06-scripting-ai-vision.md)).

## Policy (decided 2026-12-10, roadmap §5)

- **D1 (adoption):** test powers on a page need the agent to have opened it, or adoption. Adoption is free only for
  pages in the test window or a test instance (runner-created window) and for agent-opened pages; adopting a page the
  user opened asks the user **once per run** and page. US-2317 already implemented this
  (`BrowserTestPowerAdoption`, `BrowserTestAdoptionConsent`, `api.getTestAdoptionPolicy`). This epic must keep it
  intact: no new path may set `testPowerAdopted` or grant a test power without going through `adopt()`.
- **D2 (tiers):** everything that changes future documents needs test power, the same as `route()`: init scripts
  (`addInitScript`, `removeInitScript`, `clearInitScripts`), the clock (`clock.install`, and with it `fastForward` /
  `uninstall`), storage seeding (`applyStorageStateForTestRun`, already test power) and the clipboard recorder
  (already test power). There is one tier table. This is an agent-facing change.
- **Private pages:** Incognito/Tor pages the user opened stay refused on every path, test runner included. Refusal
  texts (`privateBrowserRefusal`, `BROWSER_TEST_POWER_REFUSAL`, `TEST_ACCESS_DENIED`) stay verbatim; a private-page
  refusal thrown by a browser member carries the `private-page` code (EPIC-234).

## Goals

- `BrowserAgentGate` on the browser editor model (`model.agentGate`): `requireAccess()`, `requireTestPower()` and the
  refusal text; it is the only browser-editor caller of `privateBrowserRefusal` and `BROWSER_TEST_POWER_REFUSAL`.
- Each browser facade and sub-facade member declares its tier (`"open"` / `"page"` / `"test"`) once, on its
  descriptor row, beside the descriptors (guardrail 10). Facade members and collaborators ask the gate through that
  declaration; no member re-spells the check.
- `BrowserTestRun`, owned by `BrowserEditor`, records what a run added (init-script ids, routes, clock, clipboard
  isolation, storage seeding) and undoes exactly that in one `release()`, together with the held input (AUT-4) and the
  adoption. The runner makes one `releaseFromTestRun` call and logs one structured result.
- A small `PageInitFeature` helper (install now, register for future documents, remove, tab-close disposal) serves
  clock and clipboard recorder (storage seeding records through `BrowserInitScripts`); no module-level `WeakMap` state.
- The script-facing halves of the storage, clipboard and clock sub-facades move to `scripting/api-wrapper/browser/`
  and join the describe check; the facade's descriptor tables move to `browser-editor-facade-definitions.ts`.
- One `InputRouteState` registry for held keys, held buttons, last point and forced `:hover`, with one `release`.
- One remote `.app` call timeout helper shared by the browser and board facades.
- `BrowserEditorFacade` shrinks from 814 lines.

## Design (shared by all tasks)

**Owners (new modules).**

- `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`: `BROWSER_EDITOR_MEMBERS`,
  `BROWSER_ELEMENTS`, `BROWSER_EDITOR_HELP` (US-2355); the per-member tier lives on these rows (US-2356).
- `src/renderer/scripting/api-wrapper/browser/`: the script halves `BrowserStorageFacade`, `BrowserClipboardFacade`,
  `BrowserClockFacade` (descriptor, argument validation, gate call) (US-2355); `BrowserInitScripts` collaborator if the
  plan places it here.
- `src/renderer/editors/browser/BrowserAgentGate.ts` (US-2356). Model layer: it cannot import `scripting/`; the
  scripting side maps a member to its tier and calls the gate.
- `src/renderer/editors/browser/BrowserTestRun.ts` and `PageInitFeature.ts` (US-2358).
- `src/renderer/automation/input-route-state.ts` (US-2357).
- `src/renderer/scripting/ai-vision/remote-app-call.ts` (US-2359).

**Layering.** `editors/browser/` keeps the model halves (CDP evaluation, fake-clock state, clipboard recorder, the
gate, the test run). `scripting/api-wrapper/browser/` holds descriptors, argument validation and the gate call.
`PageWrapper` keeps calling the dependency-free `agent-access.ts` (it loads at startup and must not pull the browser
chunk). No `await import()` to dodge a zone; the ESLint import zones must pass.

**Unchanged contracts.** Refusal texts and error messages quoted by agents and guides (`"Invalid browser tab
options"`, `"No active browser tab."`, the `AiVision request timed out at level …` text); hidden runner members keep
their names (`adoptForTestRun`, `releaseFromTestRun`, `applyStorageStateForTestRun`, `clearClipboardForTestRun`); the
runner keeps working against an older app (it probes the hidden `testRunStatus` member first and uses the old cleanup
sequence only when the app does not know it). Member order in `$describe` changes only where a task says so.

**Agent-facing changes.** D2 tiers (US-2356): `$help`, descriptor rows, `api/types/browser-editor.d.ts`, the guides
(`assets/guides/agents/browser*.md`, `web-app-tests/`), and the board bridge history. Boards reach these members
through `window.persephone.call()`, so the tier change bumps `BOARD_BRIDGE_VERSION` with a history line. The runner's
`tests.log` cleanup actions change shape (US-2358).

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2355](../tasks/US-2355-browser-facade-definitions/README.md) | Browser facade definitions and script-side sub-facades | SCR-3, SCR-4 (move), BRW-5 (move) | Done |
| [US-2356](../tasks/US-2356-browser-agent-gate/README.md) | `BrowserAgentGate` and one tier table (D2) | SCR-4, BRW-5, D2 | Done |
| [US-2357](../tasks/US-2357-input-route-state/README.md) | One input route-state registry | AUT-4 | Done |
| [US-2358](../tasks/US-2358-browser-test-run/README.md) | `BrowserTestRun`, `PageInitFeature` and one runner release | AUT-5, D1 | Done |
| [US-2359](../tasks/US-2359-remote-app-call/README.md) | Shared remote `.app` call timeout | SCR-5 | Done |

Order: US-2355 → US-2356 → US-2358; US-2357 and US-2359 independent (US-2358 uses US-2357's release).

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- D1 was implemented by US-2317 (BUG-4); this epic keeps it and moves the release side into `BrowserTestRun`.
- Decisions made by the epic owner in the user's place:
  - `BOARD_BRIDGE_VERSION` 1.73.0 → 1.74.0 for D2: boards reach these members through `persephone.call()`, and a page
    a board opens is not agent-opened, so boards now need adoption for init scripts and the clock.
  - `storage.set` / `storage.clear` stay page tier (they act only on the current document, like `evaluate`).
  - The whole clock node (`install`, `fastForward`, `uninstall`) is test tier.
  - Facade members that threw a plain Error for private pages now throw the coded `private-page` error (same text);
    `BROWSER_TEST_POWER_REFUSAL` stays uncoded.
  - Test-tier members re-check the tier after their awaited `ensureReady`, so a call that loses power mid-flight does not
    register on a released user page.
  - Tier `"open"` members (`getText`, `navigate`, …) and the shared automation members stay unchecked at member level;
    on the `call` tree `Page.restricted()` refuses private pages. Scripts reaching them is recorded as US-2361, not
    changed here (user scripts on the user's own private pages must keep working).
  - US-2358: routes get internal ids; a run starts at the adoption grant (not "always"); storage seeding records
    through `BrowserInitScripts` rather than `PageInitFeature`; the runner probes a hidden `testRunStatus` before the
    one-call release and falls back to the old five steps only when the app does not know it (an old
    `releaseFromTestRun` already drops the adoption, so "fall back when the result is not structured" is unsafe).
- US-2355 verified: `$describe` of the browser editor and its storage/clock/clipboard nodes byte-identical before and
  after (live); `BrowserEditorFacade.ts` 814 → 627 lines.
- Found in live checks: forced `:hover` survives `releaseFromTestRun()` (US-2360, pre-existing, reproduced with the
  HEAD automation files).
- Verification:
  - `npm run typecheck` (strict gate 0 errors), `npm run lint` (describe tables 28 facades, 22 call-policy keys),
    `npm run guides:check` and `npm run build-prod` pass.
  - UI tests (browser, core/mcp, core/scripting, boards/bridge): 158 passed, 0 failed, 2 skipped by requirements.
  - Temporary `ctx.usePage` test in the owned test window: one `test-run-released` entry with removal counts, an
    unrouted route as `alreadyGone`, no errors.
  - Live in the dev app:
    - Agent-opened page: all D2 members work. Board-opened page: D2 members refused; `adoptForTestRun` shows the
      consent dialog once per run id, and a declined run is refused without a new prompt.
    - Board-opened incognito page: every gated member refused (`[private-page]` on page tier), and the `call` tree
      refuses too.
    - `releaseFromTestRun()` removed the run's init script, route, clock and clipboard recorder and kept the
      pre-adoption init script and route.
    - `$describe` diffs: identical for US-2355; only the planned help texts for US-2356.
- Completion: `/review` (no findings), `/document` (browser-editor, scripting, folder-structure, key-files,
  ai-vision-descriptors), `/userdoc` by Sonnet agents. No catalog messages changed (no translations).
