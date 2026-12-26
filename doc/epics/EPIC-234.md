# EPIC-234: Call policy on member descriptors

## Status

**Status:** Completed
**Created:** 2026-12-10
**Completed:** 2026-12-10

## Overview

Roadmap item **1.1** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.1). The `call`
transport (`src/main/mcp/tools/call-tools.ts`), the renderer MCP entry (`src/renderer/api/mcp/call-command.ts`), the
request log (`src/renderer/api/mcp/request-log.ts`) and the test runner (`src/test-host/`) each keep a private
path-regex list of member facts: which members wait past 30 s, which need startup restore, which carry sensitive
data. The lists have drifted, which causes BUG-6 (automation waits over 25 s fail at the 30 s bridge default). The
runner also decodes agent-facing prose ("Pending:", "Attention:", "[truncated:") and error text to learn state.

This epic gives those facts one owner and one declaration next to the member, has the `call` tool echo structured
state in `_meta`, and extends the describe-table lint check so the declarations cannot drift again (guardrail 10).

Findings: SCR-1, AUT-6, AUT-7, SCR-10 (area reports
[06](../reviews/archive/refactoring-2026-12/06-scripting-ai-vision.md) and
[05](../reviews/archive/refactoring-2026-12/05-automation-test-runner.md)). Bug: BUG-6.

## Goals

- One shared module, `src/shared/ai-vision-call-policy.ts`, declares which members wait (and how their wait is read
  from the arguments) and which members are sensitive, and classifies a call path with `parsePath`. No transport, log
  or runner keeps a path-regex list of members.
- Each wait or sensitive member's descriptor row carries its policy, taken from the shared declaration.
- Long automation waits work for every page spelling (`page.editor.*`, `pages[i].editor.*`, `app.pages[...]`,
  `pages.activePage.editor.*`) and every wait member, aliases included (BUG-6). Bridge timeouts only get longer.
- The MCP request log and the runner redact through the same shared classifier. Redaction never gets weaker.
- The `call` result carries structured `_meta` for pending, attention and truncation; the runner reads `_meta` first
  and keeps its prose parse only as a fallback for older apps.
- `scripts/describe-tables-check.mjs` covers the whole facade surface in both directions and checks the policy
  declarations against the descriptors.

## Design (shared by all tasks)

**Owner:** `src/shared/ai-vision-call-policy.ts`. Imports only `ai-vision` (`parsePath`, `type IAiMember`) and other
`src/shared/` modules, so main, renderer and test-host can all import it.

- `AUTOMATION_WAIT_MAX_MS = 595_000`; `cdp-waits.ts`, `download-capture.ts` and `automation/queries.ts` import it.
- `ICallWaitPolicy`: how a member's requested wait is read from its arguments (argument index, option field or a
  numeric argument, unit, renderer default). Declared per member name for the hosts that carry automation members
  (browser editors, board editors, `window.screen`), aliases included.
- `SensitiveMemberKind`: the runner's seven kinds (`storage-state`, `storage-set`, `init-script`,
  `apply-storage-state`, `clipboard-read`, `clipboard-write`, `clipboard-reset`), declared per member path under an
  editor (`storageState`, `storage.set`, `clipboard.readText`, …), with how each kind summarizes arguments and results.
- One declaration table keyed by member path under the host; descriptor rows take their `wait` / `sensitive` from
  it, through a local `IAiMember` extension (the `ai-vision` package is not changed).
- `classifyCall(path, args)` parses the path once and returns `{ bridgeTimeoutMs?, needsStartupRestore, sensitive? }`.
  It accepts every page spelling, with or without `app.` and a `windows[i].` prefix, and never classifies under
  `editor.app` (remote models keep `remoteAppBridgeTimeout`) or `capabilities` (keeps `capabilityAgentBridgeTimeout`).
- `_meta` keys are declared next to `PERSEPHONE_CALL_RESULT_TYPE_META_KEY` (`src/shared/mcp-result-type.ts`).

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2325](../tasks/US-2325-call-wait-policy/README.md) | Shared call policy module; wait members on descriptors; bridge timeouts and startup restore | SCR-1, BUG-6 | Done |
| [US-2326](../tasks/US-2326-sensitive-member-policy/README.md) | Sensitive members on descriptors; one redaction classifier for the request log and the runner | AUT-6, SCR-1 (log) | Done |
| [US-2327](../tasks/US-2327-call-result-meta/README.md) | Structured `_meta` on `call` results; runner reads structure, not prose | AUT-7 | Done |
| [US-2328](../tasks/US-2328-describe-check-coverage/README.md) | Describe-table check covers the whole surface and the call policy | SCR-10 | Done |

Order: US-2325 → US-2326 → US-2327 → US-2328 (each builds on the previous one's shared module or descriptors).

## Notes

### 2026-12-10
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- **Decision: the shared module is the one declaration; descriptors carry it.** Main decides the bridge timeout
  before the renderer resolves the path, and main cannot import renderer descriptors (import zones). So the policy
  data lives in `src/shared/`, and each descriptor row takes its `wait` / `sensitive` value from that table, so the
  fact is visible next to the member. The describe-table check (US-2328) fails when a declaration has no descriptor
  row or a row declares a policy outside the table.
- **Decision: the `ai-vision` package is not changed.** Policy fields go on a Persephone-local `IAiMember` extension.
  A resolver `no-item` error code (AUT-7) would need a package release; the runner avoids the text match another way
  where it can, and the package change is recorded as a backlog line.
- **Decisions made during implementation** (most conservative or roadmap option): no sensitivity echo in `_meta`;
  `waitForFunction` and locator actions (28 s renderer clamps) stay out of the wait table; an extra
  `persephone/blocks` key records block roles; thrown private-page refusals carry the code `private-page` (the
  agent sees ` [private-page]` on the error line; `restricted()` paths stay uncoded); new agent-visible members
  `dialogs.count` and `menus.count` replace the runner's error-text probes; the runner's "no item" check keeps a text
  predicate (`isNoItemError`) until ai-vision has a code; `script.result` is not page-dependent.
- **Fix during verification:** a live check found that an inline-argument spelling
  (`storage.set("k","v")`) echoed the secret through the request log's passed-through result path and the runner's
  step text. Both now strip call arguments from sensitive paths (`pathWithoutCallArguments`).
- **Verified:** typecheck (strict folders) and lint after every task; `npm run build-prod`. Live: waits of 31–35 s
  through `page.editor`, `pages[id].editor`, `pages.activePage.editor` (in-path args) and `window.screen` succeed or
  return the renderer's own timeout error, not "Request timeout"; `$describe` shows no policy fields; request-log
  redaction for `storageState()` and inline `storage.set(...)`; `dialogs.count`/`menus.count`; `_meta` blocks,
  `resultType`, truncation and error through an SDK client. UI suites: 97 passed on the dev build (core/mcp,
  browser automation observe/input, shell dialogs/menus/menu-bar, browser popups/page-models); 35 passed with the new
  runner against the 2026-12-08 release build (prose fallback). The describe check fails on an orphan policy key.
- **Not verified live:** the `private-page` coded error (needs a user-opened private page), a native-dialog
  attention item, a board-host `waitFor` over 30 s. Renderer `wait(ms)` / `waitFor({time})` have no renderer clamp;
  the bridge caps them at 600 s.
- Completion: `/review` no findings; `/document` added the `_meta` paragraph to `architecture/scripting.md`;
  `/userdoc` no guide changes needed. No catalog messages changed, so no translations.
