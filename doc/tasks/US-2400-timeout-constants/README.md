# US-2400: Timeout constants per layer (AUT-10)

**Epic:** [EPIC-249](../../epics/EPIC-249.md) (Test host and test mode). **Finding:** AUT-10 in
[05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md). **Status:** Planned.
Implementation order: after US-2399, before US-2401 and US-2402.

## Goal

Every automation timeout (defaults, ceilings, poll intervals) is named and explained once in a shared module whose
ceilings are derived from the `call` bridge limits, and the test host's timeouts are one commented block with required
`Timeouts` fields and no unscaled fallbacks. No effective value changes.

## Background

### Automation layer: where the numbers are today (verified)

| Rule | Location | Value | Notes |
|------|----------|-------|-------|
| Locator action default / ceiling / retry | `src/renderer/automation/locator.ts` `DEFAULT_ACTION_TIMEOUT`, `MAX_ACTION_TIMEOUT`, `RETRY_INTERVAL`; used once in `resolveActionablePoint` | 5000 / 28000 / 100 | `Math.min(Math.max(0, t ?? default), max)`; no validation |
| `waitForFunction` default / ceiling | `src/renderer/automation/wait-for-function.ts` `DEFAULT_TIMEOUT`, `MAX_TIMEOUT` (`validateOptions`) | 10_000 / 28_000 | validated finite and `>= 0` first; in-page rAF fallback timer is a literal `100` inside the snippet |
| `waitFor` / `waitForSelector` default / ceiling / poll | `src/renderer/automation/queries.ts` `waitFor` (literal `10_000`, `AUTOMATION_WAIT_MAX_MS`, literal `Math.min(100, ...)`) | 10_000 / 595_000 / 100 | `Math.max(0, Math.min(t ?? 10_000, max))`; the `time` mode (sleep) has no clamp (EPIC-234 note: the bridge caps it) |
| Default applied a second time for `waitFor` | `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` `waitForSelector`: `options?.timeout ?? 10_000`, then `waitFor` applies it again | 10_000 | duplicate |
| Navigation / URL wait (renderer default) | `src/renderer/automation/navigation.ts` `waitForNavigationEvents`: `timeout: options.timeout ?? 10_000` | 10_000 | applied first; `CdpSession.armNavigationWait` types `timeout: number` (required) |
| Navigation / URL wait (main default + ceiling) | `src/main/cdp/cdp-waits.ts` `armNavigationWait`: non-finite or non-number becomes `10_000`, else `Math.max(1, Math.min(t, AUTOMATION_WAIT_MAX_MS))` | 10_000 / 595_000, floor 1 | applied second |
| `waitForResponse` | `src/main/cdp/cdp-waits.ts` `armResponseWait`: `undefined` becomes `10_000`; non-number, non-finite or `<= 0` throws; timer is `Math.min(timeout, AUTOMATION_WAIT_MAX_MS)`; the error text prints the unclamped `timeout` | 10_000 / 595_000 | the renderer (`navigation.ts` `waitForResponse`) passes `options` through, so main is the only default |
| `networkidle` quiet period | `src/main/cdp/cdp-waits.ts` `maybeFinish`: literal `500` | 500 | no stated reason |
| `waitForDownload` | `src/main/download-capture.ts` `DEFAULT_DOWNLOAD_WAIT_TIMEOUT_MS` (10_000), `MAX_DOWNLOAD_WAIT_TIMEOUT_MS = AUTOMATION_WAIT_MAX_MS` | 10_000 / 595_000, floor 1, rounded | `validateTimeout` |
| The ceilings' source | `src/shared/ai-vision-call-policy.ts`: `AUTOMATION_WAIT_MAX_MS = 595_000`, `DEFAULT_BRIDGE_TIMEOUT_MS = 30_000`, `AUTOMATION_BRIDGE_ALLOWANCE_MS = 5_000`; `bridgeTimeoutFor` caps the bridge at `AUTOMATION_WAIT_MAX_MS + AUTOMATION_BRIDGE_ALLOWANCE_MS` (= 600_000) | | `NAV_WAIT.defaultMs` and the `waitFor` row repeat `10_000` |

The chain the numbers come from (verified in `renderer-rpc.ts`, `ai-vision-call-policy.ts` `bridgeTimeoutFor` and
`call-tools.ts`): main's renderer RPC waits `DEFAULT_BRIDGE_TIMEOUT_MS` (30 s) unless `classifyCall` names a longer
`bridgeTimeoutMs`. `classifyCall` gives a wait member its requested wait plus the 5 s allowance, capped at 600 s.
So:

- **595 s** is the 600 s call cap minus the 5 s allowance: the renderer's own wait error arrives before the bridge's
  generic "Request timeout". It is already a named constant, but nothing names the 600 s it is derived from.
- **28 s** is the 30 s default bridge window minus a 2 s margin, for members the policy table deliberately does not list
  (locator actions, `waitForFunction`; see the comment above `CALL_MEMBER_POLICY` and EPIC-234 "Decisions made during
  implementation"). The 2 s is not written down anywhere; this task states it (its purpose is the same as the 5 s
  allowance: the renderer's error wins the race).

`wait.maxMs` in `ICallWaitPolicy` (the "renderer's own clamp below the shared ceiling") is **set by no member**, so the
policy table does not duplicate any ceiling today. Only the shared `AUTOMATION_WAIT_MAX_MS` fallback and the
`defaultMs: 10_000` rows duplicate values (guardrail 8). The doc comment at `CALL_MEMBER_POLICY` also says "raising
either clamp past 25 s means adding it here" while the clamp is 28 s: it should say "past the 28 s short ceiling".

### Documented values (must stay)

- Member help: `browser-automation-members.ts` (locator actions "retry actionability for up to 5 s";
  `waitForFunction` "timeout (default 10 s, clamped at 28,000 ms)", `polling` 10-10000 ms; `waitFor` "Polls every
  100 ms; timeout defaults to 10000 ms"); `browser-editor-facade-definitions.ts` line for `waitForDownload` ("defaults to
  10 s, at most 595 s").
- Guides: `assets/guides/agents/browser.md` (default 10 s, up to 595 s), `browser-automation.md` (waits cap the request
  at 600,000 ms; `waitForFunction` 10 s / 28 s), `web-app-tests/call-boundary-and-examples.md` (`waitForFunction` default 10 s,
  capped at 28 s), `boards/bridge-versions-browser-automation.md` (595 seconds, 28 seconds).
- Developer docs: `architecture/browser-editor.md` (wait cap 600,000 ms), `architecture/scripting.md` (bridge deadline).
- Because the values stay, the help strings and guides need **no edit**. They stay prose (see Concern 3).

### Test-host layer (verified)

- `Timeouts` (`src/test-host/client.ts:12`) declares `scale`, `cleanup`, `screenshot`, `secondInstance` optional.
  `createHostTimeouts` (`src/test-host/timeouts.ts`) always sets all of them, and the only constructor call is
  `runner.ts:56`. (`integration-test/lib/config.mjs` has its own unrelated `timeouts` object for the `.mjs` runner;
  it never imports `src/test-host`.)
- Unscaled or redundant fallbacks, all dead code today but they would bypass `--timeout-scale`: `?? 3000`
  (`browser-helpers.ts` lines 224, 230, 236, 250; `test-attempt.ts:136`; `test-file-run.ts:140`), `?? 5000`
  (`failure-bundle.ts:105`), `?? 15000` twice (`launcher.ts:225`), `timeouts.cleanup ?? timeouts.request`
  (`context-operations.ts:187`), and `scale ?? 1` (`context-operations.ts:198`, `poll-expect.ts:39`,
  `test-attempt.ts:34`, `file-hook-run.ts:27`).
- The user-timeout formula `Math.max(1, Math.round(t * scale))` is re-written at `context-operations.ts:198` (`ctx.waitFor`)
  and `poll-expect.ts:39` (`expect.poll`). `scaleTimeout` (`timeouts.ts`) is the same formula plus a `0` passthrough and a
  `2_147_483_647` cap.
- Other host numbers (not unscaled fallbacks): `browser-helpers.ts` `ADOPTION_POLL_INTERVAL_MS = 500` and
  `ADOPTION_PROMPT_TIMEOUT_MS = 120_000` (wait for the human's consent answer; deliberately unscaled), the `+ 1000`
  slack in `openBrowser` (`navigationTimeout + 1000`, `browser-helpers.ts:63`), and `Math.min(this.timeouts.poll, 200)` in
  `client.ts:56` (connect retry cap). `300_000` (default test timeout) appears in `runner.ts:91`, `test-attempt.ts:34`,
  `file-hook-run.ts:27` and `src/main/test-mode/arguments.ts:87`; **US-2401 moves it to
  `DEFAULT_TEST_TIMEOUT_MS` in `src/ipc/test-host-protocol.ts`. This task does not touch it.**
- `src/main/test-mode/`: the only timing literal is `probeProfile(..., timeoutMs = 500)` in `profile.ts` (one caller,
  a named parameter). It is app-side, unscaled and not a host timeout: no change.

### Owners (guardrail 4)

| Rule | Owner (new) | Reuses |
|------|-------------|--------|
| Bridge window, allowance, call cap and every automation default / ceiling / poll interval | new `src/shared/automation-timeouts.ts` | moves `AUTOMATION_WAIT_MAX_MS`, `DEFAULT_BRIDGE_TIMEOUT_MS`, `AUTOMATION_BRIDGE_ALLOWANCE_MS` out of `ai-vision-call-policy.ts` |
| "Clamp a requested automation timeout" | `clampAutomationTimeout(kind, value)` in the same module | replaces five hand-written `Math.min/Math.max` forms |
| Where a default is applied | the layer that validates: renderer for actions / functions / `waitFor`, main (`cdp-waits.ts`, `download-capture.ts`) for navigation / response / download | |
| Call policy wait rows' `defaultMs` | `ai-vision-call-policy.ts` reads `AUTOMATION_TIMEOUTS[...].defaultMs` | guardrail 8: one name per rule |
| Host base timeouts, scaling, unscaled human/protocol waits | `src/test-host/timeouts.ts` (stays the owner) | `scaleTimeout` |

Why a new shared module and not `ai-vision-call-policy.ts` or `capability-limits.ts`: `ai-vision-call-policy.ts` imports the
`ai-vision` package and carries the classifier, descriptor and redaction rules, so `cdp-waits.ts`, `download-capture.ts`
and `automation/queries.ts` would import all of that for six numbers (they already do for one). The call policy is a
*consumer* of the limits, not their owner. `capability-limits.ts` is the capability protocol's contract (declaration
limits, service channels), a different layer that merely has similar values (`CAPABILITY_MAX_TIMEOUT_MS = 600_000`,
`CAPABILITY_AGENT_BRIDGE_ALLOWANCE_MS = 5_000`). A dependency-free `src/shared/` module is importable by main, the
renderer automation and (if ever needed) the test host.

Import directions (verified in `eslint.config.mjs`): `automationZone` allows `src/renderer/automation` to import
`shared` ("api/, core/, IPC, and shared contracts"; `queries.ts` already imports from `shared/`); `src/main` imports
`shared/` freely (`cdp-waits.ts` already does); `sharedBoundary` allows `src/shared` to import only `shared/`, `ipc/` and
packages, and the new module imports nothing. No new zone exception.

## Implementation plan

### Part A: automation layer

- [ ] **A1. Create `src/shared/automation-timeouts.ts`** (no imports):

```ts
// Timing rules for browser, board and window automation, in one place. The ceilings come from the `call` bridge
// (src/main/renderer-rpc.ts, src/shared/ai-vision-call-policy.ts classifyCall): change a limit here and every
// clamp, default and call-policy row follows.

/** main's renderer RPC deadline when a call names none (src/main/renderer-rpc.ts). */
export const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
/** Time the bridge allows beyond a requested wait so the renderer's own timeout error arrives before the bridge's "Request timeout". */
export const AUTOMATION_BRIDGE_ALLOWANCE_MS = 5_000;
/** Longest bridge deadline the call transport grants a forwarded wait (classifyCall caps at it). */
export const MAX_CALL_BRIDGE_MS = 600_000;
/** Margin kept under the default bridge window by members the call policy does not list, for the same reason as the allowance. */
const SHORT_WAIT_MARGIN_MS = 2_000;

/** Ceiling for waits that run inside the default bridge window (locator actions, waitForFunction): 28 s. */
export const AUTOMATION_SHORT_WAIT_MAX_MS = DEFAULT_BRIDGE_TIMEOUT_MS - SHORT_WAIT_MARGIN_MS;
/** Ceiling for waits that outlive the default window (waitFor, navigation, response, download): 595 s. classifyCall adds the allowance and reaches MAX_CALL_BRIDGE_MS. */
export const AUTOMATION_WAIT_MAX_MS = MAX_CALL_BRIDGE_MS - AUTOMATION_BRIDGE_ALLOWANCE_MS;

/** How often waitFor and actionability re-check the page. */
export const AUTOMATION_POLL_INTERVAL_MS = 100;
/** waitForFunction's rAF polling still wakes this often when the page is hidden and rAF is throttled. */
export const AUTOMATION_RAF_FALLBACK_MS = 100;
/** `networkidle` counts as idle after this long with no request in flight (Playwright's value). */
export const NETWORK_IDLE_QUIET_MS = 500;

export type AutomationTimeoutKind = "action" | "function" | "wait" | "navigation" | "response" | "download";
interface IAutomationTimeout { readonly defaultMs: number; readonly minMs: number; readonly maxMs: number }

/** One row per wait kind; `defaultMs` is applied once, by the layer named in the comment. */
export const AUTOMATION_TIMEOUTS: Readonly<Record<AutomationTimeoutKind, IAutomationTimeout>> = {
    /** Actionability retry of click/type/hover/...; default: renderer (automation/locator.ts). */
    action:     { defaultMs: 5_000,  minMs: 0, maxMs: AUTOMATION_SHORT_WAIT_MAX_MS },
    /** waitForFunction; default: renderer (automation/wait-for-function.ts). */
    function:   { defaultMs: 10_000, minMs: 0, maxMs: AUTOMATION_SHORT_WAIT_MAX_MS },
    /** waitFor / waitForSelector; default: renderer (automation/queries.ts). */
    wait:       { defaultMs: 10_000, minMs: 0, maxMs: AUTOMATION_WAIT_MAX_MS },
    /** navigateAndWait / waitForNavigation / waitForURL / back / forward / reload; default: main (cdp/cdp-waits.ts). */
    navigation: { defaultMs: 10_000, minMs: 1, maxMs: AUTOMATION_WAIT_MAX_MS },
    /** waitForResponse; default: main (cdp/cdp-waits.ts). */
    response:   { defaultMs: 10_000, minMs: 0, maxMs: AUTOMATION_WAIT_MAX_MS },
    /** waitForDownload; default: main (download-capture.ts). */
    download:   { defaultMs: 10_000, minMs: 1, maxMs: AUTOMATION_WAIT_MAX_MS },
};

/** `requestedMs` raised to the kind's floor and cut to its ceiling. NaN stays NaN (callers validate first, or did not before). */
export function clampAutomationTimeout(kind: AutomationTimeoutKind, requestedMs: number): number {
    const { minMs, maxMs } = AUTOMATION_TIMEOUTS[kind];
    return Math.min(Math.max(minMs, requestedMs), maxMs);
}
```

  Rules: the module has no imports; callers use `AUTOMATION_TIMEOUTS.<kind>.defaultMs` for the default; validation
  (types, finiteness, sign) stays where it is today, because the checks differ per member. The `minMs: 0` for `response` is
  moot (main already rejects `<= 0`) and kept only so every kind has a floor.

- [ ] **A2. `src/shared/ai-vision-call-policy.ts`**: delete the three exports at lines 3-8 and import them.
  Before:
  ```ts
  export const AUTOMATION_WAIT_MAX_MS = 595_000;
  export const DEFAULT_BRIDGE_TIMEOUT_MS = 30_000;
  export const AUTOMATION_BRIDGE_ALLOWANCE_MS = 5_000;
  ...
  const NAV_WAIT: ICallWaitPolicy = { argIndex: 1, read: [{ name: "timeout", unit: "ms" }], defaultMs: 10_000 };
  ...
  waitFor: { hosts: [...], wait: { argIndex: 0, read: [...], defaultMs: 10_000 } },
  waitForSelector:   { hosts: ["browser"], wait: NAV_WAIT },
  waitForResponse:   { hosts: ["browser", "board", "screen"], wait: NAV_WAIT },
  waitForDownload:   { hosts: ["browser"], wait: NAV_WAIT_FIRST },
  ...
  const bridge = Math.min(
      requestedWaitMs(wait, effectiveArgs) + AUTOMATION_BRIDGE_ALLOWANCE_MS,
      AUTOMATION_WAIT_MAX_MS + AUTOMATION_BRIDGE_ALLOWANCE_MS,
  );
  ```
  After:
  ```ts
  import {
      AUTOMATION_BRIDGE_ALLOWANCE_MS, AUTOMATION_TIMEOUTS, AUTOMATION_WAIT_MAX_MS, DEFAULT_BRIDGE_TIMEOUT_MS, MAX_CALL_BRIDGE_MS,
  } from "./automation-timeouts";
  ...
  const waitFields = [{ name: "timeout", unit: "ms" }] as const;
  const navWait = (kind: "navigation" | "wait" | "response" | "download", argIndex: number): ICallWaitPolicy =>
      ({ argIndex, read: waitFields, defaultMs: AUTOMATION_TIMEOUTS[kind].defaultMs });
  const NAV_WAIT = navWait("navigation", 1);
  const NAV_WAIT_FIRST = navWait("navigation", 0);          // back, forward, reload, waitForNavigation
  const SELECTOR_WAIT = navWait("wait", 1);                 // waitForSelector
  const RESPONSE_WAIT = navWait("response", 1);             // waitForResponse
  const DOWNLOAD_WAIT = navWait("download", 0);             // waitForDownload
  ...
  waitFor: { ..., wait: { argIndex: 0, read: [...], defaultMs: AUTOMATION_TIMEOUTS.wait.defaultMs } },
  waitForSelector: { hosts: ["browser"], wait: SELECTOR_WAIT },
  waitForResponse: { hosts: [...], wait: RESPONSE_WAIT },
  waitForDownload: { hosts: ["browser"], wait: DOWNLOAD_WAIT },
  ...
  const bridge = Math.min(requestedWaitMs(wait, effectiveArgs) + AUTOMATION_BRIDGE_ALLOWANCE_MS, MAX_CALL_BRIDGE_MS);
  ```
  (Keep the arrow helper typed so `read` stays `readonly ICallWaitField[]`; if `as const` does not satisfy the interface,
  annotate `waitFields: readonly ICallWaitField[]`.) `SLEEP` stays `defaultMs: 0` (a sleep has no default). Update the
  comment above `CALL_MEMBER_POLICY`: "Members bounded by the short renderer ceiling (`AUTOMATION_SHORT_WAIT_MAX_MS`,
  28 s) ... raising either ceiling past `DEFAULT_BRIDGE_TIMEOUT_MS` means adding it here" (it says 25 s today). Update the
  `maxMs` doc comment to "below `AUTOMATION_WAIT_MAX_MS`" (no member uses it; leave the field, see Concern 4). Replace the
  `AUTOMATION_WAIT_MAX_MS` use in `requestedWaitMs` with the import (unchanged text).
  `npm run describe-tables:check` must still pass (it reads only each entry's `hosts`, `wait` and `sensitive`
  properties statically; `wait: NAV_WAIT`-style identifiers are already used).
- [ ] **A3. `src/main/renderer-rpc.ts`**: `import { DEFAULT_BRIDGE_TIMEOUT_MS } from "../shared/automation-timeouts";`
  (was `../shared/ai-vision-call-policy`).
- [ ] **A4. `src/renderer/automation/locator.ts`**: delete the three consts at lines 89-91; add
  `import { AUTOMATION_POLL_INTERVAL_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";`
  Before:
  ```ts
  const timeout = Math.min(Math.max(0, options.timeout ?? DEFAULT_ACTION_TIMEOUT), MAX_ACTION_TIMEOUT);
  ...
  await new Promise(resolve => setTimeout(resolve, Math.min(RETRY_INTERVAL, deadline - Date.now())));
  ```
  After:
  ```ts
  const timeout = clampAutomationTimeout("action", options.timeout ?? AUTOMATION_TIMEOUTS.action.defaultMs);
  ...
  await new Promise(resolve => setTimeout(resolve, Math.min(AUTOMATION_POLL_INTERVAL_MS, deadline - Date.now())));
  ```
  The 50 ms `waitFrame` fallback inside `actionabilityFunction()`'s page snippet is left (it is page-snippet text that AUT-1/2
  move; see "no changes").
- [ ] **A5. `src/renderer/automation/wait-for-function.ts`**: delete `DEFAULT_TIMEOUT` / `MAX_TIMEOUT`; import
  `AUTOMATION_RAF_FALLBACK_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout`.
  Before: `const rawTimeout = options.timeout ?? DEFAULT_TIMEOUT;` ... `return { timeout: Math.min(rawTimeout, MAX_TIMEOUT), polling: rawPolling };`
  After: `const rawTimeout = options.timeout ?? AUTOMATION_TIMEOUTS.function.defaultMs;` ... `return { timeout: clampAutomationTimeout("function", rawTimeout), polling: rawPolling };`
  In the snippet template: `}, 100);` becomes `}, ${AUTOMATION_RAF_FALLBACK_MS});` (renders as `100`, text unchanged).
  The `10`/`10_000` polling bounds are a parameter range (documented "10-10000 ms"), not a timeout: unchanged.
- [ ] **A6. `src/renderer/automation/queries.ts`**: change the import to
  `import { AUTOMATION_POLL_INTERVAL_MS, AUTOMATION_TIMEOUTS, clampAutomationTimeout } from "../../shared/automation-timeouts";`
  Before: `const timeout = Math.max(0, Math.min(options.timeout ?? 10_000, AUTOMATION_WAIT_MAX_MS));`
  After: `const timeout = clampAutomationTimeout("wait", options.timeout ?? AUTOMATION_TIMEOUTS.wait.defaultMs);`
  Before: `Math.min(100, timeout - elapsed)` After: `Math.min(AUTOMATION_POLL_INTERVAL_MS, timeout - elapsed)`.
- [ ] **A7. `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` `waitForSelector`**: drop the second default.
  Before: `const timeout = options?.timeout ?? 10_000;` ... `timeout, tabId: options?.tabId,`
  After: remove the `const`; pass `timeout: options?.timeout, tabId: options?.tabId,`. `waitFor` is the one place that applies the default
  (`undefined` and `null` both become 10_000 there, exactly as before).
- [ ] **A8. `src/renderer/automation/navigation.ts` and `CdpSession.ts`**: the renderer stops defaulting the navigation timeout;
  main (`cdp-waits.ts`) is the edge that keeps it, because it already validates the value, clamps it and is the only
  place that also defaults the response and download waits.
  Before (`navigation.ts`): `timeout: options.timeout ?? 10_000,`  After: `timeout: options.timeout,`
  Before (`CdpSession.armNavigationWait`): `timeout: number;`  After: `timeout?: number;`
  Equivalence (traced): `undefined` / `null` / `NaN` / `Infinity` / a string all reach main and become 10_000 there; before, `undefined` and
  `null` became 10_000 in the renderer, and `NaN` / `Infinity` / a string passed through and became 10_000 in main. Finite numbers are
  unchanged and clamped by main as before.
- [ ] **A9. `src/main/cdp/cdp-waits.ts`**: import `AUTOMATION_TIMEOUTS, NETWORK_IDLE_QUIET_MS, clampAutomationTimeout` from
  `../../shared/automation-timeouts` (replaces the `AUTOMATION_WAIT_MAX_MS` import from `ai-vision-call-policy`).
  Before (response): `const timeout = options.timeout === undefined ? 10_000 : options.timeout;` ... `Math.min(timeout, AUTOMATION_WAIT_MAX_MS)`
  After: `const timeout = options.timeout === undefined ? AUTOMATION_TIMEOUTS.response.defaultMs : options.timeout;` ... `clampAutomationTimeout("response", timeout)`
  (the error text keeps printing the unclamped `timeout`).
  Before (navigation): `... ? Math.max(1, Math.min(request.timeout, AUTOMATION_WAIT_MAX_MS)) : 10_000;`
  After: `... ? clampAutomationTimeout("navigation", request.timeout) : AUTOMATION_TIMEOUTS.navigation.defaultMs;`
  Before: `}, 500);` (networkidle) After: `}, NETWORK_IDLE_QUIET_MS);`
  Keep this edit local: US-2399 edits the same file for `compileWirePattern`; do not touch the pattern code.
- [ ] **A10. `src/main/download-capture.ts`**: import `AUTOMATION_TIMEOUTS, clampAutomationTimeout`; delete `DEFAULT_DOWNLOAD_WAIT_TIMEOUT_MS`
  and `MAX_DOWNLOAD_WAIT_TIMEOUT_MS`.
  Before: `return DEFAULT_DOWNLOAD_WAIT_TIMEOUT_MS;` ... `return Math.min(MAX_DOWNLOAD_WAIT_TIMEOUT_MS, Math.max(1, Math.round(options.timeout)));`
  After: `return AUTOMATION_TIMEOUTS.download.defaultMs;` ... `return clampAutomationTimeout("download", Math.round(options.timeout));`

### Part A value table (before = after)

| Rule | Before | After |
|------|--------|-------|
| action default / ceiling / floor | 5000 / 28000 / 0 | `action`: 5_000 / `AUTOMATION_SHORT_WAIT_MAX_MS` = 30_000 - 2_000 = 28_000 / 0 |
| action retry | 100 | `AUTOMATION_POLL_INTERVAL_MS` 100 |
| `waitForFunction` default / ceiling | 10_000 / 28_000 | `function`: 10_000 / 28_000 |
| `waitForFunction` rAF fallback | 100 (literal in snippet) | `AUTOMATION_RAF_FALLBACK_MS` 100 (same rendered snippet) |
| `waitFor` default / ceiling / poll | 10_000 / 595_000 / 100 | `wait`: 10_000 / 600_000 - 5_000 = 595_000 / 100 |
| navigation default / ceiling / floor | 10_000 / 595_000 / 1 | `navigation`: 10_000 / 595_000 / 1 |
| response default / ceiling | 10_000 / 595_000 | `response`: 10_000 / 595_000 |
| download default / ceiling / floor | 10_000 / 595_000 / 1 | `download`: 10_000 / 595_000 / 1 |
| `networkidle` quiet period | 500 | `NETWORK_IDLE_QUIET_MS` 500 |
| bridge default / allowance / cap | 30_000 / 5_000 / 595_000 + 5_000 | 30_000 / 5_000 / `MAX_CALL_BRIDGE_MS` 600_000 |
| call-policy `defaultMs` (all wait rows) | 10_000 (`SLEEP` 0) | `AUTOMATION_TIMEOUTS[kind].defaultMs` = 10_000 (`SLEEP` 0) |

Arithmetic equivalence of the clamp: `Math.min(Math.max(min, t), max)` equals each old form for every input class:
finite (identical), `+/-Infinity` (max / min in both), `NaN` (stays NaN in both; the old forms did not guard it either),
negative (floor in both). The `waitFor` old order `Math.max(0, Math.min(t, max))` gives the same result because
`max >= 0`.

### Part B: test-host layer

- [ ] **B1. `src/test-host/client.ts:12`**: make the fields required.
  Before: `export interface Timeouts { startup: number; request: number; wait: number; poll: number; shutdown: number; scale?: number; cleanup?: number; screenshot?: number; secondInstance?: number; }`
  After: `export interface Timeouts { startup: number; request: number; wait: number; poll: number; shutdown: number; scale: number; cleanup: number; screenshot: number; secondInstance: number; }`
  (Keep `Timeouts` in `client.ts`: seven files import it from there, and US-2402 moves other code.)
- [ ] **B2. `src/test-host/timeouts.ts`**: one commented block. Replace the inline numbers:
  ```ts
  import type { Timeouts } from "./client.js";

  /** Base timeouts at `--timeout-scale 1`, in ms. `createHostTimeouts` scales every one; nothing in the host adds its own fallback. */
  const HOST_BASE_TIMEOUTS = {
      /** The app's MCP server must accept a connection (McpClient.connect deadline). */
      startup: 30_000,
      /** One MCP call, and the failure-bundle diagnostics reads; equal to the app's default bridge window (DEFAULT_BRIDGE_TIMEOUT_MS). */
      request: 30_000,
      /** ctx.waitFor / expect.poll and the ctx.openBrowser navigation when no timeout is given; equals the automation default wait. */
      wait: 10_000,
      /** Interval between polls of ctx.waitFor / expect.poll and between attention-read retries. */
      poll: 200,
      /** Reading the page list and removing init scripts while closing pages after a test or file (best effort, must not stall the run). */
      cleanup: 3_000,
      /** Each stage of stopping the app (close the client, wait for exit, wait for output streams). */
      shutdown: 5_000,
      /** One failure screenshot. */
      screenshot: 5_000,
      /** launchSecondInstance: a second instance hands its arguments to the running app and exits. */
      secondInstance: 15_000,
  } as const;

  /** Waits the host does not scale: a human answering a prompt, protocol slack, a fixed retry cap. */
  /** How often the runner asks again while the user has not answered a page-adoption consent prompt. */
  export const ADOPTION_POLL_INTERVAL_MS = 500;
  /** How long the runner waits for that answer before the test fails; a person answers, so it is not scaled. */
  export const ADOPTION_PROMPT_TIMEOUT_MS = 120_000;
  /** ctx.openBrowser: the call deadline is the navigation timeout plus this, so the navigation's own error arrives first. */
  export const NAVIGATION_CALL_SLACK_MS = 1_000;
  /** McpClient.connect retry delay is `min(poll, this)`: a high --timeout-scale must not slow connection retries. */
  export const CONNECT_RETRY_MAX_MS = 200;

  export function createHostTimeouts(scale = 1): Timeouts {
      if (!Number.isFinite(scale) || scale <= 0) throw new TypeError("--timeout-scale must be a positive finite number.");
      const scaled = (key: keyof typeof HOST_BASE_TIMEOUTS): number => scaleTimeout(HOST_BASE_TIMEOUTS[key], scale);
      return { startup: scaled("startup"), request: scaled("request"), wait: scaled("wait"), poll: scaled("poll"), cleanup: scaled("cleanup"), shutdown: scaled("shutdown"), screenshot: scaled("screenshot"), secondInstance: scaled("secondInstance"), scale };
  }
  ```
  `scaleTimeout` is unchanged. Before the edit, read each call site named in a reason comment once more and correct the
  wording if the code disagrees (reasons above were verified on 2026-12-11 against `client.ts`, `failure-bundle.ts`,
  `context-operations.ts`, `launcher.ts`, `browser-helpers.ts`). Values and the order of keys do not matter to any caller.
  The `CONNECT_RETRY_MAX_MS` comment is the stated reason for an existing `Math.min(poll, 200)`; keep the code equivalent.
- [ ] **B3. Move the unscaled literals to the block.**
  - `browser-helpers.ts`: delete the two `ADOPTION_*` consts and their comment (lines 12-16), import both from `./timeouts.js`; line 63
    `navigationTimeout + 1000` becomes `navigationTimeout + NAVIGATION_CALL_SLACK_MS`.
  - `client.ts:56`: `Math.min(this.timeouts.poll, 200)` becomes `Math.min(this.timeouts.poll, CONNECT_RETRY_MAX_MS)` (import from `./timeouts.js`; `timeouts.ts` imports only the *type* `Timeouts` from `client.ts`, so there is no runtime cycle).
- [ ] **B4. Delete the unscaled fallbacks** (each `?? literal` after a now-required field):
  - `browser-helpers.ts` lines 224, 230, 236, 250: `client.timeouts.cleanup ?? 3000` becomes `client.timeouts.cleanup`.
  - `test-attempt.ts:136`: `timeouts.cleanup ?? 3000` becomes `timeouts.cleanup`.
  - `test-file-run.ts:140`: `input.timeouts.cleanup ?? 3000` becomes `input.timeouts.cleanup`.
  - `failure-bundle.ts:105`: `client.timeouts.screenshot ?? 5000` becomes `client.timeouts.screenshot`.
  - `launcher.ts:225` (two uses): `this.timeouts.secondInstance ?? 15000` becomes `this.timeouts.secondInstance`.
  - `context-operations.ts:187`: `{ timeout: timeouts.cleanup ?? timeouts.request }` becomes `{ timeout: timeouts.cleanup }`.
  - `scale ?? 1`: `test-attempt.ts:34`, `file-hook-run.ts:27` become `timeouts.scale` / `input.timeouts.scale`.
    **Do not touch the `300_000` operand in those two lines** (US-2401).
- [ ] **B5. Use `scaleTimeout` for user timeouts.** Import it from `./timeouts.js` where missing.
  - `context-operations.ts:198`: `Math.max(1, Math.round(options.timeout * (timeouts.scale ?? 1)))` becomes `scaleTimeout(options.timeout, timeouts.scale)`
    (the `options.timeout === undefined ? timeouts.wait : ...` shape stays).
  - `poll-expect.ts:39`: same, with `dependencies.timeouts.scale`.
  - Observable differences, both documented in Concern 2: a `ctx.waitFor` `timeout` of `0` is now `0` (was `1`) in the `wait-start` log field and
    the timeout message; values above 2_147_483_647 are capped (`expect.poll` already rejects `<= 0`, `NaN`, `Infinity`). For
    every positive finite input within range the result is identical.

### Part B value table (before = after at scale 1; scaled values unchanged for any scale)

| Key | Before | After |
|-----|--------|-------|
| startup / request / wait / poll | 30_000 / 30_000 / 10_000 / 200 | same, in `HOST_BASE_TIMEOUTS` |
| cleanup / shutdown | 3_000 / 5_000 | same |
| screenshot / secondInstance | 5_000 / 15_000 | same |
| `?? 3000` / `?? 5000` / `?? 15000` fallbacks | dead (field always set) | removed |
| `ADOPTION_POLL_INTERVAL_MS` / `ADOPTION_PROMPT_TIMEOUT_MS` | 500 / 120_000 (local in `browser-helpers.ts`) | same, exported from `timeouts.ts` |
| `openBrowser` call slack | `+ 1000` | `NAVIGATION_CALL_SLACK_MS` 1_000 |
| connect retry cap | `200` | `CONNECT_RETRY_MAX_MS` 200 |
| `300_000` default test timeout | in four files | unchanged here (US-2401 owns it) |

## Concerns / Open questions

1. **Placement (decided):** a new dependency-free `src/shared/automation-timeouts.ts` (see Background "Owners"). The
   three constants now in `ai-vision-call-policy.ts` move there and the five importers update; no re-export is left behind.
2. **`scaleTimeout` differs from the old formula in two corner cases (decided: accept):** `timeout: 0` for `ctx.waitFor` yields `0` instead of
   `1` (one read then the timeout error either way; only the `wait-start` log value and the message text change), and values above
   2_147_483_647 are capped. `expect.poll` already rejects `0`. Recommendation: accept; the alternative is a second
   helper that keeps the old formula, which re-creates the duplicate this task removes.
3. **Member help and guide text stay prose (decided):** interpolating constants into the `$describe` help strings would make
   the describe check and agent-facing text depend on a module import for no gain, and the values are unchanged. The
   constants file carries the numbers' reason; if a value ever changes, search `browser-automation-members.ts`,
   `browser-editor-facade-definitions.ts` and the guides for "28", "595" and "10 s" (listed in Background).
4. **`ICallWaitPolicy.maxMs` is unused (decided: leave):** no member sets it. Removing it is a separate cleanup; this task only
   updates its comment so it points at `AUTOMATION_WAIT_MAX_MS`.
5. **The 2 s margin is stated, not discovered:** the 28 s ceiling (30 s - 2 s) has no recorded reason beyond EPIC-206/234; the
   module comment gives the same reason as the 5 s allowance. If a reviewer knows another reason, only that comment changes.
6. **NaN deadline hazard, left as is (recommendation: not this task):** `NaN` timeouts (reachable only from an in-app script, not from JSON
   `call` arguments) make `resolveActionablePoint` and `waitFor` loop without a deadline. Fixing it changes behaviour, which this epic
   forbids; record it in `doc/tasks/backlog.md` if the user agrees.
7. **`waitForResponse` timeout message prints the unclamped value (left as is):** a wait of 700_000 ms reports "after 700000 ms" though it
   times out at 595_000. Correcting the text is a behaviour change; out of scope.
8. **`ctx.openBrowser({ timeout })` is not scaled while `ctx.waitFor({ timeout })` is (left as is):** `navigationTimeout = options.timeout ?? waitTimeout`
   passes the user value raw. Documented behaviour unclear; flagged for the user, not changed here.
9. **Not moved (decided):** call-tools bridge numbers for blocking paths and remote `.app` calls (`remoteAppBridgeTimeout` 120_000 / `+ 5_000`,
   `events.wait` 50_000 / 110_000, `SCRIPT_RUN_WAIT_MS` 25_000) belong to other contracts (events, boards, script runs), and
   `capability-limits.ts` keeps its own `600_000` / `5_000` because they are protocol limits that happen to be equal. Mention in the
   module comment that they are separate. `mouse.ts` `holdMs` and `wait-for-function.ts` polling bounds are parameter ranges, not timeouts.
   `src/main/cdp/cdp-drag-intercept.ts` (5000) and `cdp-request-routes.ts` (`MAX_ROUTE_DELAY_MS`) are CDP test-feature code owned by US-2399.
10. **No bridge bump, no catalog messages:** no `window.persephone` change and no UI text change.

## Acceptance criteria

- [ ] `src/shared/automation-timeouts.ts` exists, has no imports, and every constant and table row has a one-line reason.
- [ ] `grep -nE "28_?000|595_?000|10_000" src/renderer/automation src/main/cdp src/main/download-capture.ts` finds no automation timeout
  literal (the `polling` / `holdMs` ranges and `ai-vision-call-policy.ts` rows excepted), and `AUTOMATION_WAIT_MAX_MS`,
  `DEFAULT_BRIDGE_TIMEOUT_MS` and `AUTOMATION_BRIDGE_ALLOWANCE_MS` are defined only in the new module.
- [ ] Every value in the two value tables is the same before and after; navigation, response, download, `waitFor` and `waitForFunction`
  default and ceiling behaviour is unchanged (member help and guides untouched).
- [ ] Defaults are applied once per kind: no `?? 10_000` in `navigation.ts` or `BrowserEditorFacade.waitForSelector`.
- [ ] `Timeouts` fields are all required; no `?? 3000`, `?? 5000`, `?? 15000`, `scale ?? 1` or `cleanup ?? timeouts.request` remains in
  `src/test-host`; `Math.round(options.timeout * ...)` no longer appears (`scaleTimeout` is used).
- [ ] `timeouts.ts` lists every host base timeout with a reason; the `300_000` default is untouched.
- [ ] `npm run typecheck` and `npm run lint` pass (lint includes `describe-tables:check`; `eslint.config.mjs` import zones unchanged).
- [ ] UI tests pass (no new tests; project rule): `integration-test/tests/browser/automation/observe/observe.test.mjs` (waitFor,
  waitForSelector, waitForURL, waitForNavigation, waitForResponse and their timeout errors),
  `integration-test/tests/browser/automation/input/input.test.mjs` (action timeout "Timed out after 100 ms" text),
  `integration-test/tests/browser/downloads/downloads.test.mjs` (`waitForDownload`),
  `integration-test/tests/browser/navigation/navigation.test.mjs`, `integration-test/tests/browser/page-models/page-models.test.mjs`,
  `integration-test/tests/browser/popups/popups.test.mjs`, and `integration-test/tests/core/mcp/mcp.test.mjs` (call transport).
  Every `npm run test:ui` run also exercises the test host (`createHostTimeouts`, cleanup, failure capture); run one suite once
  with the wrapper's `--timeout-scale` option to prove the scaled path.

## Files changed

| File | Change |
|------|--------|
| `src/shared/automation-timeouts.ts` | **New**: bridge limits, ceilings, poll intervals, `AUTOMATION_TIMEOUTS`, `clampAutomationTimeout` |
| `src/shared/ai-vision-call-policy.ts` | Import limits instead of defining them; wait rows use `AUTOMATION_TIMEOUTS`; cap uses `MAX_CALL_BRIDGE_MS`; comment fixes |
| `src/main/renderer-rpc.ts` | Import `DEFAULT_BRIDGE_TIMEOUT_MS` from the new module |
| `src/main/cdp/cdp-waits.ts` | Defaults and clamps from the table; `NETWORK_IDLE_QUIET_MS` (local edit only) |
| `src/main/download-capture.ts` | Default and clamp from the table; two local consts deleted |
| `src/renderer/automation/locator.ts` | Action default / ceiling / retry from the module |
| `src/renderer/automation/wait-for-function.ts` | Default / ceiling / rAF fallback from the module |
| `src/renderer/automation/queries.ts` | `waitFor` default / ceiling / poll from the module |
| `src/renderer/automation/navigation.ts` | Remove the duplicate navigation default |
| `src/renderer/automation/CdpSession.ts` | `armNavigationWait` option `timeout?: number` |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `waitForSelector` stops applying a second default |
| `src/test-host/client.ts` | `Timeouts` fields required; `CONNECT_RETRY_MAX_MS` |
| `src/test-host/timeouts.ts` | One commented block; unscaled constants exported; `createHostTimeouts` returns `Timeouts` |
| `src/test-host/browser-helpers.ts` | Unscaled consts imported from `timeouts.ts`; `cleanup` fallbacks removed |
| `src/test-host/context-operations.ts` | `cleanup` fallback and `scale ?? 1` removed; `scaleTimeout` for `ctx.waitFor` |
| `src/test-host/poll-expect.ts` | `scaleTimeout` for `expect.poll` |
| `src/test-host/test-attempt.ts`, `test-file-run.ts`, `file-hook-run.ts` | `cleanup` / `scale` fallbacks removed (`300_000` untouched) |
| `src/test-host/failure-bundle.ts`, `launcher.ts` | `screenshot` / `secondInstance` fallbacks removed |
| `doc/architecture/key-files.md` | `/document` at completion: add the new module (row beside the call-policy row) |

## Files that need NO changes

- `src/renderer/scripting/ai-vision/browser-automation-members.ts`, `browser-editor-facade-definitions.ts`, `assets/guides/**`,
  `doc/architecture/browser-editor.md`, `doc/architecture/scripting.md`: values and wording stay true.
- `src/shared/capability-limits.ts`, `src/main/capability-client.ts`, `src/main/mcp/tools/call-tools.ts`,
  `src/renderer/scripting/ai-vision/namespaces/{events,ui-guide}.ts`, `root.ts`: other contracts (Concern 9).
- `src/renderer/automation/mouse.ts` (`holdMs` 0-10000), the `waitForFunction` `polling` bounds, `snapshot.ts`
  (`IFRAME_AX_TREE_TIMEOUT_MS`, already named), and the 50 ms `waitFrame` fallback in the `locator.ts` snippet.
- `src/main/cdp/cdp-drag-intercept.ts`, `cdp-request-routes.ts`, URL-pattern code (US-2399).
- `src/main/test-mode/**` (including `profile.ts` `probeProfile` 500 and `arguments.ts` `300_000`, US-2401),
  `src/ipc/test-host-protocol.ts`, `src/test-host/runner.ts` (its `createHostTimeouts(...)` call and the `300_000` in the
  `run-start` event stay), `src/test-host/test-timeout.ts`, `src/test-host/poll.ts`.
- `integration-test/lib/config.mjs` and the other `.mjs` runner files (separate `timeouts` object).
- `eslint.config.mjs` (no zone change), `BOARD_BRIDGE_VERSION`, `src/shared/i18n/en/`, `assets/languages/`.
