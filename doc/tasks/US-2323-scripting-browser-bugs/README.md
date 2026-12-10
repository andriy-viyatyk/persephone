# US-2323: Scripting and browser bugs (BUG-11, BUG-16, BUG-20)

**Epic:** [EPIC-233](../../epics/EPIC-233.md) (functional bug fixes from the 2026-12 refactoring review, roadmap item 0.2)
**Source:** [refactoring-review-2026-12.md](../../reviews/refactoring-review-2026-12.md) §2.2; area reports
`06-scripting-ai-vision.md` (bug 3), `05-automation-test-runner.md` (bug 2), `04-browser.md` (B3).

## Goal

Fix three small, local bugs: agent tips are dropped for any result that merely has a `pending` field (BUG-11), forced
`:hover` survives `releaseFromTestRun` and every other input release (BUG-16), and `BrowserPageRemote` keeps per-tab
entries after a tab is closed and never prunes `probedGenerations` (BUG-20). All three are confirmed real below. No
structural refactor is part of this task.

## Background

### BUG-11: tip gating uses a loose `pending` check, `toCallResult` uses a strict one (confirmed)

The producer is `ScriptNode` in `src/renderer/scripting/ai-vision/root.ts`. It returns exactly three pending shapes
(search `pendingReason`):

- `execute()` on a dialog race: `{ pending: true, runId, pendingReason: "dialog", attention }` (root.ts:296)
- `execute()` on the 25 s wait: `{ pending: true, runId, pendingReason: "running", message }` (root.ts:297)
- `result()` on timeout: `{ pending: true, runId, pendingReason: "running", message }` (root.ts:317)

`pendingReason` has exactly two values, `"running"` and `"dialog"`. The `$help` text at root.ts:123 documents the same
shape.

The strict reader is `toCallResult` in `src/main/mcp/tools/call-tools.ts` (~line 408-412): it accepts a result as a
pending script result only when `typeof candidate.runId === "string"` and `pendingReason` is `"running"` or
`"dialog"`; the comment there explains why ("any other value may carry a `pending` field of its own (e.g. a board
model's previewStatus)").

Two sites decide "do not attach a tip" with a loose check, so any value with a truthy `pending` field loses its tip:

1. `src/renderer/scripting/ai-vision/call.ts:34-35` (`aiCall`):
   `const script = result.result as { pending?: boolean; isError?: boolean } | undefined;`
   `if (result.error || result.pending || script?.pending || script?.isError) tipCollector.discard();`
2. `src/main/mcp/tools/call-tools.ts:330-331` (the `call` tool handler):
   `const script = envelope.result as { pending?: boolean; isError?: boolean } | undefined;`
   `if (!response.error && !envelope.error && !envelope.pending && !script?.pending && !script?.isError && observations) { envelope.tip = ... }`

The envelope-level `pending` (`result.pending`, `envelope.pending`) is a different thing: it is the native-dialog /
attention marker built in `attention.ts:100` and `call-tools.ts:292` (`{ path, pending: true, attention }`, no
`runId`). That one is correct as is and stays.

Real results with a `pending` field that are not a script run: `events.wait` returns `{ pending: true, waitedMs, ... }`
on timeout (`namespaces/events.ts:113`), `ui-guide.ts:171` returns `{ pending: true, waitedMs, target, ... }`, and board
models can expose their own `pending`. All of these currently lose the tip.

The rule is then used in 3+ places across renderer and main (call.ts, call-tools.ts tip gate, `toCallResult` at lines
410-412, 416, 435, 455) and `toCallResult` spells it as a local ad-hoc expression. Guardrail 8 ("a rule used twice
gets a name") applies: the rule gets one name in `src/shared/` and every site calls it.

Import rules: `eslint.config.mjs` `sharedBoundary` (line ~671) lets `src/shared/**` import only `shared/`, `ipc/` and
external packages. The new module has no imports, so it passes. Renderer and main may both import from
`src/shared`. Precedent for a tiny single-rule shared module: `src/shared/mcp-result-type.ts`,
`src/shared/ai-vision-timeout.ts`.

Two other places in `src/test-host/` (`browser-helpers.ts:429`, `context-operations.ts:226`) test `pending` on script
results too; they run in the test host, check a similar marker for a different purpose (throw when a script is still
pending), and are out of scope here (see Concerns).

### BUG-16: forced `:hover` survives release (confirmed)

- `hoverElement` (`src/renderer/automation/mouse.ts:110-133`) ends with `forceHover(action.cdp, locator, ...)`, which
  applies `CSS.forcePseudoState` and records `sessionKey(cdp, sessionId)` (`${registrationKey}|${sessionId ?? ""}`) in
  the module-level set `forcedHoverSessions` (`src/renderer/automation/hover-pseudo-state.ts:7`, `:71`).
- `clearForcedHover(cdp, sessionId)` (hover-pseudo-state.ts:82-93) is the only function that ends it (`CSS.disable`,
  then drops the key). It is called only by pointer actions (`mouse.ts`, `pointer-actions.ts`: before the next click,
  drag, move, etc.). It tolerates detach / not-enabled errors.
- `releaseAutomationInputs(registrationKeys)` (`src/renderer/automation/input.ts:56-87`) builds its list of routes
  only from `heldKeysByTarget` and `pointerStatesByTarget`. A route with only forced hover is in neither map, and
  even for a route that is, the loop never touches `forcedHoverSessions`. The `input.ts` header comment and doc
  string say "held keys and pointer buttons". So forced hover is never cleared by release.
- `BrowserEditorFacade.releaseFromTestRun` (`src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts:658-666`) calls
  `releaseAutomationInputs(registrationKeys)`, clears menu guards, and releases adoption. After a test run the adopted
  page, which now belongs to the user again, keeps `:hover` applied to the last hovered element and its composed
  ancestors until some later automation pointer action happens to run on that same route (it may never).

All callers of `releaseAutomationInputs`, to decide where the fix belongs:

| Caller | When | Mid-session on a live tab? |
|---|---|---|
| `BrowserEditorFacade.releaseFromTestRun` | test run ends | no (the bug case) |
| `BrowserEditor.releaseTab` (`BrowserEditor.ts:199-202`) | tab closing | no (teardown) |
| `BrowserEditor.dispose` (`:212-217`) | editor dispose | no |
| `BrowserPopupModel` (`:35`, `:77`, `:87`) | popup closed / tab release / dispose | no |
| `board-frame-composition.ts:57` | board frame retired | no |

Every caller is a teardown or hand-back; none sits between two agent steps. "Keep forced hover across agent steps"
(the comment at mouse.ts:131-133, and the clear-before-next-pointer-action design) is unaffected by clearing on
release, because release is never called between steps. For the teardown callers clearing is harmless (and also stops
`forcedHoverSessions` from keeping a key for a closed tab forever; `clearForcedHover` already swallows
detach/closed errors and always drops the key in its `finally`). Decision: the fix belongs in
`releaseAutomationInputs`, so every release path clears it with one change, not in `releaseFromTestRun` only.

Import check: `input.ts` imports only `CdpSession`, `ipc/browser-ipc`, `context-loss`. `hover-pseudo-state.ts` imports
`CdpSession` (type), `ref`, `selector-execution`, `shared/utils`, `locator` (type); none of them import `input.ts`
(`ref.ts` imports `CdpSession` and `shared/utils`; `selector-execution.ts` imports `CdpSession`, `page-scripts`,
`ref`). No cycle. The `automation/` import zone (line ~722) allows this.

### BUG-20: `BrowserPageRemote` per-tab entries are not pruned (confirmed)

`src/renderer/editors/browser/BrowserPageRemote.ts`:

- State: `registeredTabs: Set<string>` (:74), `generations: Map<string, number>` (:75), `probedGenerations: Set<string>`
  (:77, keys `${tabId}:${generation}`).
- `probe()` (:451-470) adds `${tabId}:${generation}` to `probedGenerations` (:463) and nothing ever removes keys
  except two deliberate `delete`s for a *re-probe* of the current generation (`resetForSiteExtensionReload` :250,
  `probeAfterSiteExtensionInjection` :260). So the set grows by one entry per document generation (every navigation
  bumps the generation via `clear()`), for the life of the editor.
- `set()` adds to `registeredTabs` (:144); only `dispose()` clears it (:239).
- `onTabReleased(tabId)` (:213-222) calls `clear(tabId)`, which does `generations.set(tabId, +1)` (:150), so it
  *adds or bumps* a `generations` entry for a closed tab. It deletes `pendingShapeComparisons`, `liveModelAtLoadStart`,
  `lateProbeTimes` and the late-probe timer, but not `generations`, `registeredTabs` or `probedGenerations`.
- `dispose()` clears `generations` and `registeredTabs` but not `probedGenerations` (harmless: the object is dropped
  with the editor).

Consumers of `generations` / `registeredTabs`, to check pruning is safe:

- `documentGeneration(tabId)` (:113-116) returns `undefined` when the tab is not in `state.tabs`, else
  `generations.get(tabId) ?? 0`. Every generation compare goes through it (`set` :131, `probe` :456, `clearIfCurrent`
  :155, `reprobe` :268, :390, :511, `BrowserSiteExtensionController.ts:401`). A missing entry reads as generation 0.
- `hasRegisteredTab` (:111) is used in `onNavigation` (:181), `onInPageNavigation` (:196) and :304: all for a live tab.

Why pruning at release is safe, from the three callers of `BrowserEditor.releaseTab` (`BrowserTabsModel.ts:91`, `:139`,
`:159`): each calls `releaseTab(id)` and then, in the same synchronous run, removes the tab from `state.tabs`
(`closeTab`: `state.update` at :92; `closeOtherTabs`: :142; `closeTabsBelow`: :161). Any asynchronous continuation of a
stale probe therefore runs after the tab left `state.tabs`, so `documentGeneration` returns `undefined` regardless of
the deleted entry, and `set()` refuses (`undefined !== generation`). A reset-to-0 stale-generation reuse would need the
same tab id to come back; ids come from `createInternalTabId()` (`browser-state.ts:112`, `bt-${nextInternalTabId++}`,
monotonic), so a closed id is not re-created in the same editor. A tab that is "re-registered" can only be a
different id, whose entries are separate. (If an id could return it would start at generation 0 with no prior
`probedGenerations` entries, which is the correct fresh state.)

The only synchronous window is `clear()`'s `notifyChanged()` inside `onTabReleased`, before the state update; a
subscriber reading `documentGeneration` there would see `0` instead of N+1 for the closing tab. Nothing relevant
keeps that value (registration already deleted), so this is harmless. Delete the entries after `clear(tabId)` so the
notification still fires first.

## Implementation plan

### 1. BUG-11: one named strict rule, used at all sites

- [x] Create `src/shared/ai-vision-script-result.ts` (no imports):

```ts
/** `script.execute` / `script.result` marker for a run that has not finished (src/renderer/scripting/ai-vision/root.ts). */
export type PendingScriptReason = "running" | "dialog";

export interface IPendingScriptResult {
    readonly pending: true;
    readonly runId: string;
    readonly pendingReason: PendingScriptReason;
    readonly message?: string;
    readonly attention?: { readonly text?: unknown };
}

/**
 * True only for script.execute's own pending marker. Any other value can carry a `pending` field of its own
 * (`events.wait`, ui-guide steps, a board model's status), and must not be treated as a pending script run.
 */
export function isPendingScriptResult(value: unknown): value is IPendingScriptResult {
    if (!value || typeof value !== "object") return false;
    const candidate = value as { pending?: unknown; runId?: unknown; pendingReason?: unknown };
    return candidate.pending === true
        && typeof candidate.runId === "string"
        && (candidate.pendingReason === "running" || candidate.pendingReason === "dialog");
}
```

  The rule adds `pending === true` to what `toCallResult` checked; the producer always sets it, and `toCallResult`
  re-checked `scriptResult?.pending === true` at every use, so behaviour there is identical.

- [x] `src/renderer/scripting/ai-vision/root.ts` (producer, lines ~296, 297, 317): import
  `type { IPendingScriptResult }` and append `satisfies IPendingScriptResult` to the three returned object literals so a
  future change to the shape fails to compile at the producer. No runtime change.

  ```ts
  // before
  return { pending: true, runId, pendingReason: "dialog", attention: raced.attention };
  // after
  return { pending: true, runId, pendingReason: "dialog", attention: raced.attention } satisfies IPendingScriptResult;
  ```

- [x] `src/renderer/scripting/ai-vision/call.ts` (`aiCall`, lines 33-37):

  ```ts
  // before
  const script = result.result as { pending?: boolean; isError?: boolean } | undefined;
  if (result.error || result.pending || script?.pending || script?.isError) tipCollector.discard();
  // after
  const script = result.result as { isError?: boolean } | undefined;
  if (result.error || result.pending || isPendingScriptResult(result.result) || script?.isError) tipCollector.discard();
  ```
  add `import { isPendingScriptResult } from "../../../shared/ai-vision-script-result";`

- [x] `src/main/mcp/tools/call-tools.ts` tip gate (lines 330-333):

  ```ts
  // before
  const script = envelope.result as { pending?: boolean; isError?: boolean } | undefined;
  if (!response.error && !envelope.error && !envelope.pending && !script?.pending && !script?.isError && observations) {
  // after
  const script = envelope.result as { isError?: boolean } | undefined;
  if (!response.error && !envelope.error && !envelope.pending && !isPendingScriptResult(envelope.result) && !script?.isError && observations) {
  ```

- [x] `toCallResult` in the same file (lines ~408-412 and the uses at ~416, 435, 455): replace the local `candidate`
  expression with the shared function, so the name is the single owner:

  ```ts
  // before
  const candidate = rest.result && typeof rest.result === "object" ? rest.result as { pending?: unknown; pendingReason?: unknown; runId?: unknown; attention?: { text?: unknown }; message?: unknown } : undefined;
  const scriptResult = candidate && typeof candidate.runId === "string"
      && (candidate.pendingReason === "running" || candidate.pendingReason === "dialog") ? candidate : undefined;
  ...
  if (scriptResult?.pending === true) {
  ...
  } else if (!rest.pending && scriptResult?.pending !== true) {
  ...
  const resultType = !rest.pending && rest.error === undefined && scriptResult?.pending !== true
  // after
  const scriptResult = isPendingScriptResult(rest.result) ? rest.result : undefined;
  ...
  if (scriptResult) {
  ...
  } else if (!rest.pending && !scriptResult) {
  ...
  const resultType = !rest.pending && rest.error === undefined && !scriptResult
  ```
  Keep the existing explanatory comment above it, pointing to `isPendingScriptResult`. The agent-visible text
  (`Pending: ...`, the `{ pending, runId, pendingReason }` JSON block) is unchanged. `scriptResult.attention.text`
  is `unknown` now, which the existing `typeof ... === "string"` check at ~419 already handles; `scriptResult.message`
  is `string | undefined`, so the `typeof scriptResult.message === "string"` check stays valid.
  The `ICallEnvelope.pending?: boolean` field (line 349) stays: it is the envelope-level marker.

### 2. BUG-16: clear forced hover on release

- [x] `src/renderer/automation/hover-pseudo-state.ts`: add next to `clearForcedHover`, reusing it:

  ```ts
  /** Clear every forced pseudo state this module holds for one browser registration (all CDP sessions of it). */
  export async function clearForcedHoverForRegistration(cdp: CdpSession): Promise<void> {
      const prefix = `${cdp.registrationKey}|`;
      let failure: unknown;
      for (const key of [...forcedHoverSessions]) {
          if (!key.startsWith(prefix)) continue;
          try {
              await clearForcedHover(cdp, key.slice(prefix.length) || undefined);
          } catch (error: unknown) {
              if (failure === undefined) failure = error;
          }
      }
      if (failure !== undefined) throw failure;
  }
  ```
  The key format is the existing `sessionKey` (`${registrationKey}|${sessionId ?? ""}`); the `|` in the prefix prevents
  `bt-1` matching `bt-10` (same technique as `releaseAutomationInputs` lines 61-62).

- [x] `src/renderer/automation/input.ts`, in `releaseAutomationInputs`, after the `for (const route of routes)` loop
  inside the per-registration loop:

  ```ts
  // before
          }
      }
      if (failure !== undefined) throw failure;
  // after
          }
          try {
              await clearForcedHoverForRegistration(cdp);
          } catch (error: unknown) {
              if (!isAutomationContextLoss(error) && failure === undefined) failure = error;
          }
      }
      if (failure !== undefined) throw failure;
  ```
  add `import { clearForcedHoverForRegistration } from "./hover-pseudo-state";` and update the doc string to "Release
  held keys, pointer buttons and forced :hover ...". Do not use `await` ordering that skips a registration when an
  earlier one failed: the structure above matches the existing "record first failure, continue" pattern.

- [x] No change to `BrowserEditorFacade.releaseFromTestRun` (it already calls `releaseAutomationInputs`) or to any
  other caller.

### 3. BUG-20: prune per-tab entries on tab release

- [x] `src/renderer/editors/browser/BrowserPageRemote.ts`, `onTabReleased` (lines 213-222), add after the existing
  `lateProbeTimers.delete(tabId)`:

  ```ts
  // before
          this.lateProbeTimers.delete(tabId);
      }
  // after
          this.lateProbeTimers.delete(tabId);
          // The tab is leaving state.tabs in the same tick (BrowserTabsModel), so documentGeneration() answers undefined
          // for any late probe; ids are never reused, so nothing can compare against a deleted generation.
          this.generations.delete(tabId);
          this.registeredTabs.delete(tabId);
          for (const key of this.probedGenerations) if (key.startsWith(`${tabId}:`)) this.probedGenerations.delete(key);
      }
  ```
  `clear(tabId)` stays first in the method so the registration removal and `notifyChanged()` still fire. Deleting
  from a `Set` while iterating it is well-defined in JS. This does not touch the existing navigation-time bumps; the
  one-entry-per-navigation growth of `probedGenerations` for a *live* tab remains and is owned by BRW-4 (per-tab record,
  epic 5.1): it is bounded by navigations of open tabs, and is released when the tab closes.
- [x] No new teardown list, no change to `BrowserEditor.releaseTab`.

## Concerns / Open questions

None blocking. Notes:

- Structural follow-ups owned by later epics, not planned here: SCR-7 (the pending-result and tip plumbing duplicated
  between renderer `call.ts` and main `call-tools.ts`) goes to roadmap epic 2.5; AUT-4 / AUT-5 (`BrowserTestRun`,
  `InputRouteState`: one per-route record for held keys, pointer state and forced hover, which would make this
  hover-release gap impossible) go to epic 2.3; BRW-4 (one per-tab record for the page remote, instead of several
  parallel maps pruned one by one) goes to epic 5.1. This task adds one small named rule (BUG-11) and one more prune
  line group (BUG-20) in the places those epics will rework.
- Epic 2.5 (SCR-7) adds the `pendingScriptResult(...)` producer helper to this same module,
  `src/shared/ai-vision-script-result.ts`, so the module name is chosen to match SCR-7's proposal.
- `script?.isError` in the two tip gates is also a loose read of the result, but `isError` is part of the
  `runWithCapture` result shape and no other known result carries it; the review did not flag it. Left unchanged.
- `src/test-host/browser-helpers.ts:429` and `src/test-host/context-operations.ts:226` read `pending` / `runId` on
  script results loosely. Different process (test host), purpose (throw when still pending), and not in the review's
  list; out of scope. They can adopt `isPendingScriptResult` later without change to it.
- Hover release timing: with the fix, `releaseFromTestRun` clears hover with CDP calls that are awaited; a page that
  is closing is handled (`clearForcedHover` swallows detach/not-attached/closed; `isAutomationContextLoss` errors are
  ignored in `releaseAutomationInputs`; callers that do not await already `.catch(() => undefined)`).

## Acceptance criteria

1. `npm run typecheck`, `npm run lint` (including the `shared/` import zone) and `npm run build-prod` pass.
2. `isPendingScriptResult` exists once, in `src/shared/ai-vision-script-result.ts`; `call.ts`, the `call-tools.ts` tip
   gate and `toCallResult` all call it; `rg "pending\?: boolean" src/renderer/scripting/ai-vision/call.ts src/main/mcp/tools/call-tools.ts`
   shows only `ICallEnvelope.pending` (envelope-level). Check by search.
3. Agent-visible output of a genuine pending script run is byte-identical to before: `script.execute` that blocks on
   a dialog / runs over 25 s still shows `Pending: ...`, the attention text and the
   `{ "pending": true, "runId", "pendingReason" }` block, and still has no tip. **Live check** (Persephone MCP
   `call`): `script.execute` with `await new Promise(r => setTimeout(r, 30000))` returns the `running` marker;
   `script.result(runId)` then completes.
4. A non-script result with a `pending` field keeps its tip. **Live check** best effort: run a `call` that both
   triggers a tip observation (open a URL a tip rule matches) and whose result carries `pending: true` (for example
   `events.wait` with a short `timeoutMs` after the action); the response includes the `--- tip (...) ---` block.
   If no tip rule can be triggered together with such a result in one call, record that this was verified by reading
   the three call sites.
5. Forced hover is cleared by release. **Live check** (browser page open in the running app, via `call`):
   `pages[i].editor.hover(<selector>)`, confirm with `pages[i].editor.evaluate("document.querySelector(<selector>).matches(':hover')")`
   (true), call `pages[i].editor.releaseFromTestRun()` (hidden method), then evaluate again: false. Before the fix the
   second evaluate stays true.
6. Closing a browser tab does not break the page model of the remaining tabs. **Live check**: open two browser tabs on
   pages with an ai-vision page model, close one, and confirm the other tab's page model is still read through
   `pages[i].editor` and that navigating it re-registers. The pruning itself is verified by reading
   (`generations`, `registeredTabs` and the tab's `probedGenerations` keys are removed in `onTabReleased`; there is
   no MCP-visible handle for them).
7. No English UI message changes (`src/shared/i18n/en/` untouched, so no translation work). No `window.persephone`
   change, so no `BOARD_BRIDGE_VERSION` bump. No unit tests added.

## Files Changed

| File | Change |
|------|--------|
| `src/shared/ai-vision-script-result.ts` | New: `PendingScriptReason`, `IPendingScriptResult`, `isPendingScriptResult` |
| `src/renderer/scripting/ai-vision/root.ts` | `satisfies IPendingScriptResult` on the three pending literals (type-only) |
| `src/renderer/scripting/ai-vision/call.ts` | Tip discard uses `isPendingScriptResult(result.result)` |
| `src/main/mcp/tools/call-tools.ts` | Tip gate and `toCallResult` use `isPendingScriptResult` |
| `src/renderer/automation/hover-pseudo-state.ts` | New `clearForcedHoverForRegistration(cdp)` reusing `clearForcedHover` |
| `src/renderer/automation/input.ts` | `releaseAutomationInputs` also clears forced hover per registration |
| `src/renderer/editors/browser/BrowserPageRemote.ts` | `onTabReleased` prunes `generations`, `registeredTabs`, `probedGenerations` |

## Files that need NO changes

- `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` (`releaseFromTestRun` already calls
  `releaseAutomationInputs`).
- `src/renderer/automation/mouse.ts`, `pointer-actions.ts` (clear-before-next-pointer-action stays as is).
- `src/renderer/editors/browser/BrowserEditor.ts`, `BrowserTabsModel.ts`, `BrowserPopupModel.ts`,
  `src/renderer/editors/board/frame/board-frame-composition.ts` (callers of release; teardown paths, unchanged).
- `src/renderer/scripting/ai-vision/attention.ts`, `namespaces/events.ts`, `namespaces/ui-guide.ts` (they return the
  envelope / other `pending` shapes that must not count as a script run).
- `src/renderer/scripting/ai-vision/agent-tip-collector.ts` (`pending` there is an internal promise array).
- `src/test-host/*` (see Concerns), `eslint.config.mjs` (no new zone or exception), `assets/guides/`, `src/shared/i18n/`.
