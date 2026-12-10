# US-2362: One locator target-selection rule

**Epic:** [EPIC-241 Locator page engine](../../epics/EPIC-241.md)
**Findings:** AUT-1, BUG-7, BUG-17 under decision D3 ([review 05](../../reviews/refactoring-2026-12/05-automation-test-runner.md))
**Status:** Planned (first task of the epic; US-2363 and US-2364 apply after it)

## Progress

- [x] 1. `page-scripts.ts`: `selectTargets` added
- [x] 2. `locator.ts`: `SelectionPurpose`, `SelectionOptions`, `refSelectsElement`, `runOnLocator`, `runOnReadMatches`, `locateElementObject`, `strictReadMessageExpr`; `actionabilityFunction`, `resolveActionablePoint`, `recheckHitTarget`; `locatorFunction` removed
- [x] 3. `locator-reads.ts` on `read`
- [x] 4. `queries.ts` on `first`
- [x] 5. `hover-pseudo-state.ts` via `locateElementObject`
- [x] 6. `mouse.ts` synthetic paths and `checkState`
- [x] 7. `focus.ts`, `forms.ts`, `snapshot.ts`, `page-state.ts`, `synthetic.ts`
- [x] 8. `resolveCandidates` no longer takes `visibleOnly`/`nth`
- [x] 9. Help text, `.d.ts` (both copies), guides, architecture docs (`key-files.md` row only for the bridge clause)
- [x] 10. Bridge 1.75.0 (constant, history line, `bridge-versions.md`, `key-files.md`)
- [x] `npm run typecheck`, `npm run lint`, `npm run guides:check` pass
- [x] Live checks run (see below)

### Deviations and findings

- Follow-up (epic owner): the reveal fires only when no match is displayed, so the caller's `nth` there indexes ALL matches.
  After a successful reveal (`resolveActionablePoint` sets `revealed` only when `onNotVisible()` resolves) the action pass
  and `recheckHitTarget` select with `force: true` when `nth` is given (`actionabilityFunction` trailing parameter
  `selectAmongAll`; `ActionablePoint.selectedAmongAll`), so they act on the element the reveal hovered. Every other check
  stays non-force. Without `nth` nothing changes. This supersedes Concern 8 ("they coincide").
- `hover [".menu", { "nth": 1 }]` times out by design (hover has no reveal; the menu is hidden until its row is hovered; same
  as before the task). The acceptance row is `hover [".row", { "nth": 1 }]`: the second `.menu` becomes `visible` and stays
  so after a raw CDP `mouseMoved` to (300, 300).

## Goal

"Pick the element this locator means" is written once, as one page-side function with three named purposes (`action`,
`read`, `first`), and run through one host entry that also owns the ref-or-selector branch. Forced hover stops indexing an
already-sliced list (BUG-7), and the agent-facing help states the action rule and the read rule once each (D3, BUG-17).

## Background

### The copies today (all verified in the code, search by symbol)

`resolveCandidates(selector, mode, options, axFacts, scope)` in `resolveCandidatesSource()`
(`src/renderer/automation/page-scripts.ts`) returns a candidate list. Its `mode` is `'query'` (all matches),
`'action'` (`selectActionCandidates`: sized-visible matches, else displayed, else none; `force` returns all) or
`'intermediate'`. Its last two lines also slice (`options.visibleOnly` filter, `options.nth` slice). Every snippet then
selects from that list on its own:

| # | Where (symbol) | Rule today | Agent-facing text it throws |
|---|---|---|---|
| 1 | `actionabilityFunction` (`locator.ts`) | `resolve('action', { force })`; `matches.length > 1 && nth == null` fails; picks `matches[nth ?? 0]`; ref locator ignores `nth` | `ACTIONABILITY_FATAL: Ambiguous selector "<sel>": N visible matches (0: <describe>; …). Use a ref, narrow the selector, or pass { nth } (zero-based among visible matches).`; `ACTIONABILITY_FATAL: { nth } must be a non-negative integer.`; `ACTIONABILITY_TRANSIENT: Element not found.` |
| 2 | `recheckHitTarget` selector branch (`locator.ts`) | `resolve('action', { force: false })[nth ?? 0]`, no strictness | none (returns `matchesResolvedTarget: false`) |
| 3 | `locatorFunction` / `runOnLocator` (`locator.ts`; callers `focus.ts`, `forms.ts` x6, `mouse.ts` `checkState` x3) | `resolve('query')` filtered by `visible`; more than one visible and `nth == null` fails; `allowHidden` falls back to the single hidden match; `matches[nth ?? 0]`; ref locator ignores `nth` | `Ambiguous selector: <sel>`; `Element not found or not visible: <sel>` |
| 4 | `scalarFunction` (`locator-reads.ts`: `isVisible`, `isEnabled`, `isChecked`, `innerText`, `boundingBox`) | `resolve('query')` (ALL matches); `matches[nth]` if `nth` given; 0 selected returns `false` (`isVisible`), `null` (`boundingBox`) or throws; more than one throws | `Strict locator matched N elements for <op>; use { nth } or nth=.` (N may be 0) |
| 5 | `locatorCount` | `resolve('query')`; `nth` given gives `Number(Boolean(matches[nth]))`, else `matches.length` | none |
| 6 | `locatorAllInnerTexts` | `resolve('query')`; `nth` picks one or none; maps `innerText` | none |
| 7 | `locatorQuery` selector branch | `resolve('query')`; `nth` picks one or none; sorted in document order; first 200 | none |
| 8 | `scalar` / `locatorCount` / `locatorAllInnerTexts` / `locatorQuery` ref branches | a ref is one element; `nth > 0` selects nothing (stale refs still throw first); `scalar` slices its own string (`scalarSource.slice("(resolve) => {".length, -1)`) and fakes `resolve = () => [this]` | same texts as 4 |
| 9 | `getElementText/Value/Attribute/Html`, `elementExists` (`queries.ts`) | `resolve('query')[0]`, no strictness; ref branch is `callOnRef` | none (null / false) |
| 10 | `waitFor` selector mode (`queries.ts`) | `resolve('query')[0]` | none |
| 11 | synthetic click and hover (`mouse.ts` `clickElement`, `hoverElement`) | `resolve('query', { visibleOnly: true, nth: nth ?? 0 })[0]` | `Element not found` |
| 12 | `forceHover` (`hover-pseudo-state.ts`) | `resolve('action', { force: includeHidden, nth })` (already sliced to one element by `options.nth`), then `matches[nth ?? 0]` | `Ambiguous selector: <sel>`, `Element not found: <sel>` |
| 13 | screenshot `target` (`page-state.ts`) | `resolve('query').filter(visible)`; strict when `nth === null`; `matches[nth ?? 0]` | `Screenshot element not found or not visible.`, `Ambiguous screenshot selector: N visible matches. Use a ref, narrow the selector, or pass { nth }.`, `No visible match at { nth: N }.` |
| 14 | `setInputFiles` (`forms.ts`), `resolveSelectorRoot` (`snapshot.ts`) | `resolve('query')`, strict over ALL matches (no `nth`), `matches[0]` | `Element not found: <sel>`, `Ambiguous selector "<sel>": N matches. Use a ref or narrow the selector.`; `snapshot root selector matched no elements: <sel>`, `snapshot root selector matched N elements: <sel>` |
| 15 | `focusElementBySelector`, `fillInput` (`synthetic.ts`, legacy `{ synthetic: true }` type path) | `resolve('query')[0]`; `focusElementBySelector` also scans the whole list for a displayed alternative when the first is hidden | `Element not found: <sel>` |

**BUG-7 (row 12).** `resolveCandidates` slices to one element when `options.nth` is set, so `matches[nth]` is `undefined`
for `nth >= 1`. `forceHover` throws "Element not found". Both callers swallow it, so `hover(sel, { nth: 1 })` silently does
not keep `:hover`, and `click(sel, { nth: 1 })` on a hover-revealed element cannot reveal it and times out. The root cause
is that `resolveCandidates` itself takes `nth`/`visibleOnly`: selection is spread over the resolver and its callers.

**`forceHover` with `includeHidden = true`** is called only from `clickElement`'s `onNotVisible` reveal (`mouse.ts`). That
reveal fires only after the actionability precheck found matches and none of them displayed, so at that moment the
non-force list is empty and the force list (all matches) is what the caller's `nth` means. This invariant is why one
`action` purpose with a `force` flag is enough (verified in `actionabilityFunction`: the `allMatches.length > 0 &&
!allMatches.some(displayed)` precheck throws the transient `Element is not visible.`; the retry loop in
`resolveActionablePoint` calls `onNotVisible` only for exactly that reason text).

### Ref and `nth` today

Reads: a ref is a one-element list, `nth > 0` selects nothing (`isVisible` false, `boundingBox` null, other scalars throw the
strict-0 text, `count` 0, `allInnerTexts` `[]`, `query` empty), after a stale-ref check (`resolveRef`, then release).
Actions: `nth` is ignored for a ref (`resolveActionablePoint` and `runOnLocator` call `callOnRef`). Both are observable
through `call`.

### Constraints

- Page code is a serialized string. A serialized function may not call another module function
  (`src/shared/automation-page-primitives.ts`). `selectTargets` is a function declaration inside the
  `resolveCandidatesSource()` string; both page wrappers (`makeEvaluationExpression`, `makeResolverFunction` in
  `selector-execution.ts`) interpolate that whole string before the body, so a body string can call `selectTargets(...)`
  by name with no wrapper change. Only string constants are interpolated host-side.
- No new protocol code, no unit tests (see user rule; UI integration tests are the allowed kind, see Acceptance).
- Guardrail 8 (a rule used twice gets a name): the three purposes are the names; the "ref + nth" rule gets one named host
  function.

## Design

### The rule (D3, stated once)

| Purpose | Candidate list | Strictness | `nth` | Used by |
|---|---|---|---|---|
| `action` | `resolve('action', { force })`: visible (sized) matches, else displayed ones; `force` = all | more than one fails, unless `nth` is given | zero-based index into that visibility-filtered list | actionability, recheck, `runOnLocator` callers (focus, forms, check/uncheck), synthetic click/hover, `forceHover`, screenshot target |
| `read` | `resolve('query')`: ALL matches, hidden ones too (Playwright) | the single-element reads (`isVisible`, `isEnabled`, `isChecked`, `innerText`, `boundingBox`; `setInputFiles` and snapshot `root`) fail on more than one; `count`, `allInnerTexts`, `query` take all | zero-based index into all matches | `locator-reads.ts`, `setInputFiles`, `resolveSelectorRoot` |
| `first` | `resolve('query')` | none: the first match, kept on purpose | not used | `getText`, `getValue`, `getAttribute`, `getHtml`, `exists`, `waitFor` selector mode, the legacy `{ synthetic: true }` type path |

`count` with `nth` stays `Number(Boolean(matches[nth]))` over all matches. It is `selected.length` under `read`.

### Page side: `selectTargets` (in `resolveCandidatesSource()`, after `resolveCandidates`)

```js
/** The one place that decides which matches a locator means. purpose: 'action' | 'read' | 'first'. */
function selectTargets(resolve, purpose, options = {}) {
    // options: { nth, force, allowHidden, ambiguous }
    const nth = options.nth ?? null;
    let all = purpose === 'action' ? resolve('action', { force: options.force === true }) : resolve('query');
    if (purpose === 'action' && !all.length && options.allowHidden) {
        const hidden = resolve('query');           // check/uncheck of a hidden input: one hidden match is acceptable
        if (hidden.length === 1) all = hidden;
    }
    const selected = purpose === 'first' ? all.slice(0, 1) : nth === null ? all : all[nth] ? [all[nth]] : [];
    if (options.ambiguous && selected.length > 1) throw new Error(options.ambiguous(selected.length, all));
    return { all, selected };
}
```

- `selected` is the answer; `all` is the list before `nth` (the actionability message describes it, the legacy synthetic
  focus scans it).
- Strictness is opt-in via `ambiguous` (a function from count and list to the message): the rule decides *what is
  ambiguous*, each call site owns its agent-facing wording, so every text below stays verbatim.
- `nth` is zero-based; a negative, fractional or string `nth` finds nothing (`all[nth]` is `undefined`). The actionability
  snippet keeps its own `ACTIONABILITY_FATAL` validation before calling (it is a different error class), and the host
  keeps `validateNth` in `locator-reads.ts`.
- `resolveCandidates` loses its `visibleOnly` and `nth` options (last two lines become `return candidates;`). After this
  task nothing indexes or slices candidates outside `selectTargets` (BUG-7's root cause is gone by construction).

### Host side: `locator.ts`

```ts
export type SelectionPurpose = "action" | "read" | "first";
export interface SelectionOptions {
    force?: boolean;       // action: all matches, hidden included (the hover reveal)
    allowHidden?: boolean; // action: accept one hidden match when none is displayed (check/uncheck)
    operation?: string;    // read: the member name in "Strict locator matched N elements for <operation>"
    missing?: { value: JsonValue }; // return this when nothing is selected instead of throwing
    strict?: boolean;      // default true for action/read: more than one selected match throws; false = no ambiguity check (recheckHitTarget)
}

/** The one definition of "ref + nth": a ref names exactly one element. Reads treat { nth } as a position in
 *  that one-element list, so nth > 0 selects nothing; actions ignore nth (the ref already disambiguates). */
export function refSelectsElement(purpose: SelectionPurpose, nth: number | undefined): boolean {
    return purpose !== "read" || nth === undefined || nth === 0;
}

/** Run `body` (page code, `this` = the selected element) on the locator's element. */
export async function runOnLocator<T>(cdp, locator, purpose, nth, body, options: SelectionOptions = {}): Promise<T>;

/** `read` only: run `body` (page code) with `matches` = the selected elements (zero, one or all). count, allInnerTexts. */
export async function runOnReadMatches<T>(cdp, locator, nth, body): Promise<T>;

/** The selected element as a remote object (forceHover keeps the object to apply CDP pseudo states). */
export async function locateElementObject(cdp, locator, purpose, nth, options?): Promise<string>;
```

All three build their page function from one private builder, so the branch lives once:

```ts
// page function text, shared tail
function selectionTail(selector: string, purpose, body: string, options): string {
    const notFound = options.missing ? `return ${JSON.stringify(options.missing.value)};`
        : purpose === "read" ? `throw new Error(${strictReadMessageExpr(options.operation, "0")});`
        : purpose === "action" ? `throw new Error('Element not found or not visible: ' + ${JSON.stringify(selector)});`
        : `throw new Error('Element not found: ' + ${JSON.stringify(selector)});`;
    return `if (!selected.length) { ${notFound} } return (function() { ${body} }).call(selected[0]);`;
}
// selector path: (resolve) => { const { selected } = selectTargets(resolve, P, { nth, force, allowHidden, ambiguous }); <tail> }
// ref path:      function() { const selected = ${refSelectsElement(purpose, nth) ? "[this]" : "[]"}; <tail> }   via callOnRef(…, true)
```

- `ambiguous` per purpose: `action` -> `() => 'Ambiguous selector: ' + <sel>`; `read` -> a function building
  `Strict locator matched <count> elements for <operation>; use { nth } or nth=.`; `first` -> none. The strict-read text
  is spelled once, as page-side expression source, in one host helper `strictReadMessageExpr(operation)` returning
  `'Strict locator matched ' + count + ' elements for <op>; use { nth } or nth=.'` (the page callback is
  `count => <that expression>`; the strict-0 `notFound` text uses the same expression with `count = 0`). No string surgery.
- The ref path runs the same tail inside `callOnRef`, so a stale ref still throws the stale-ref error first (`callOnRef`
  resolves before calling), `nth > 0` on a read ref yields the same "nothing selected" result as a selector with no match,
  and the `scalarSource.slice(...)` string surgery in `locator-reads.ts` disappears.
- `locateElementObject`: selector path is `evaluateCandidateObject(cdp, selector, <selector page function with body "return this;">)`;
  ref path is `resolveRef(cdp, ref)` (as `forceHover` does today, no `callOnRef` element coercion, `nth` ignored).
  `evaluateCandidateObject` is the existing remote-object entry in `selector-execution.ts`: no new protocol.
- `runOnReadMatches` selector path wraps `(function(matches) { body })(selected)`; ref path `function() { const matches =
  <[this] or []>; body }`. `locatorQuery` builds a remote collection, so it stays on `evaluateCandidateCollection` but its
  page function calls `selectTargets(resolve, 'read', { nth })`; the ref branch of `locatorQuery` uses
  `refSelectsElement("read", nth)` instead of its own `nth === undefined || nth === 0`.

### Decisions (conservative, so the observable results stay as today)

1. **Ref + nth.** One named function, `refSelectsElement`: reads keep "nth > 0 selects nothing", actions keep "nth is
   ignored". Unifying to one answer would change a visible result either way (rejecting `click(ref, { nth: 1 })`, or
   making `isVisible(ref, { nth: 1 })` true). Recorded in Concerns.
2. **`runOnLocator` converges on the `action` rule.** Today it filters `resolve('query')` by sized visibility; the `action`
   rule is sized, else displayed. The two differ only when no match has a size but some are displayed (zero-size
   elements): the old code said "Element not found or not visible", the new code selects the displayed element and the
   body runs. Every `runOnLocator` caller except `checkState` runs after `resolveActionablePoint`, which already fails on a
   zero-size element, so only the `checkState` first read can see the difference. Recorded in Concerns.
3. **`force` is passed only where it is passed today** (actionability, `forceHover`). The `runOnLocator` callers
   (focus, forms, `checkState`) and the synthetic paths do not pass it, as today.
4. **Screenshot target** (row 13) moves to `action` with its own three texts kept (the same zero-size edge as decision 2:
   a displayed zero-size match now reaches the existing `Screenshot element is not visible.` text).
5. **`synthetic.ts`:** `fillInput` uses `first`; `focusElementBySelector` keeps its "prefer a displayed alternative"
   scan but takes the list from `selectTargets(resolve, 'first')`'s `all`/`selected` instead of calling `resolve` itself.
   The legacy first-match behaviour is kept on purpose.
6. **Hardening while here:** `nth` is embedded with `JSON.stringify(nth ?? null)` everywhere (today `actionabilityFunction`
   is called with `${options.nth ?? "null"}` and `matches[${nth ?? 0}]`, raw interpolation of an unvalidated option). Not a
   behaviour change for numbers.

## Implementation plan

Apply in this order (each step compiles on its own; step 8 runs after all call sites moved).

### 1. `src/renderer/automation/page-scripts.ts`: add `selectTargets`

- [ ] Append `selectTargets` (above) as a second function declaration in the `String.raw` returned by
  `resolveCandidatesSource()`, after the closing `}` of `resolveCandidates`. Do not touch `selectorParserSource()` or the
  parser (US-2363 owns validation tokens).
- [ ] Do not remove `visibleOnly`/`nth` from `resolveCandidates` yet (step 8).

### 2. `src/renderer/automation/locator.ts`: host entries

- [ ] Add `SelectionPurpose`, `SelectionOptions`, `refSelectsElement`, the private page-function builder, `runOnLocator`
  (new signature), `runOnReadMatches`, `locateElementObject` and `strictReadMessageExpr` as designed. Import `JsonValue` type
  from `./json-value`, `evaluateCandidateObject` from `./selector-execution`, `resolveRef` from `./ref`.
- [ ] Delete `locatorFunction` and the old `runOnLocator(cdp, locator, nth, body, allowHidden)`.
- [ ] `actionabilityFunction`: replace the selection lines. Before:

```js
if (!force) {
    const allMatches = resolve('query');
    if (allMatches.length > 0 && !allMatches.some(displayed)) throw new Error('ACTIONABILITY_TRANSIENT: Element is not visible.');
}
const matches = resolve('action', { force });
if (matches.length > 1 && nth == null)
    throw new Error('ACTIONABILITY_FATAL: Ambiguous selector ' + JSON.stringify(selector) + ': ' + matches.length + ' visible matches (' + matches.slice(0, 5).map((m, i) => i + ': ' + describe(m)).join('; ') + (matches.length > 5 ? '; …' : '') + '). Use a ref, narrow the selector, or pass { nth } (zero-based among visible matches).');
if (nth != null && (!Number.isInteger(nth) || nth < 0))
    throw new Error('ACTIONABILITY_FATAL: { nth } must be a non-negative integer.');
el = matches[nth ?? 0];
```

  After (the precheck stays: it is an existence/visibility test, not a selection; the two checks swap order, which is safe
  because the ambiguity check only fires for `nth == null` and the validation only for `nth != null`):

```js
if (!force) { /* precheck unchanged */ }
if (nth != null && (!Number.isInteger(nth) || nth < 0))
    throw new Error('ACTIONABILITY_FATAL: { nth } must be a non-negative integer.');
const { selected } = selectTargets(resolve, 'action', { nth, force, ambiguous: (count, all) =>
    'ACTIONABILITY_FATAL: Ambiguous selector ' + JSON.stringify(selector) + ': ' + count + ' visible matches (' + all.slice(0, 5).map((m, i) => i + ': ' + describe(m)).join('; ') + (all.length > 5 ? '; …' : '') + '). Use a ref, narrow the selector, or pass { nth } (zero-based among visible matches).' });
el = selected[0];
```

- [ ] `resolveActionablePoint`: `${options.nth ?? "null"}` becomes `${JSON.stringify(options.nth ?? null)}`. The ref call
  (`callOnRef(... actionabilityFunction() ... call(this, null, null, null, ...))`) is unchanged (ref ignores `nth`, as
  `refSelectsElement("action", …)` says; the host does not route actions through `runOnLocator` because actionability needs
  its own retry loop and `ACTIONABILITY_*` errors).
- [ ] `recheckHitTarget` selector branch: replace the `resolve('action', { force: false })` and `matches[nth ?? 0]` lines
  by `runOnLocator(action.cdp, action.locator, "action", nth, bodyWithThis, { missing: { value: { matchesResolvedTarget:
  false, covered: false, description: "unknown element" } } })`, where the body is the current page code with `el` replaced
  by `this` (keep the hit-test text below it untouched; US-2363 replaces it). The ref branch (`callOnRef` + try/catch)
  stays as is. `nth` typing: `number | undefined` unchanged. The call is NON-STRICT: pass `strict: false` (a new
  `SelectionOptions` flag; default `true` for `action` and `read`, and the builder then omits the `ambiguous` callback
  from the `selectTargets` options). If a second visible match appears between actionability and the recheck, `selected`
  is the whole list and the body uses `selected[0]` when `nth` is null, exactly as today (`matches[nth ?? 0]`); it must
  not throw "Ambiguous selector". The re-resolve in `clickElement` is triggered by `matchesResolvedTarget: false`, as now.

### 3. `src/renderer/automation/locator-reads.ts`: reads on `read`

- [ ] Delete `selectMatches`. Keep `validateNth`, `STATE_FN`, `QUERY_FIELDS` etc.
- [ ] `scalar`: replace the selector/ref branches with one call. The per-operation page body gets `const el = this;`
  in front (it already uses `el`):

```ts
const result = await runOnLocator<T>(cdp, locator, "read", options.nth, `const el = this; ${operationBody(operation)}`,
    { operation, missing: operation === "isVisible" ? { value: false } : operation === "boundingBox" ? { value: null } : undefined });
```

  Keep the post-processing for `boundingBox` refs (the `createInputSession(...).mapPoint` code and the OOPIF throw), which is
  host-side. `scalarFunction`'s `visible`/`FRAME_OFFSETS_FN` pieces move into `operationBody`.
- [ ] `locatorCount`: `runOnReadMatches<number>(cdp, locator, options?.nth, "return matches.length;")`. (`Number(Boolean(matches[nth]))`
  equals `selected.length`; a ref gives 1 for nth 0 or none, 0 for nth > 0, as before.) The `resolveRef`/`releaseObject`
  dance goes away: `callOnRef` already resolves, so a stale ref still throws. One edge differs: a ref that resolves to a
  node with no element parent now throws `callOnRef`'s "resolved to a #document node" text instead of counting 1. Recorded
  in Concerns.
- [ ] `locatorAllInnerTexts`: `runOnReadMatches<string[]>(cdp, locator, options?.nth, "return matches.map(el => el instanceof HTMLElement ? el.innerText : '');")`.
  (The ref branch today returns `this.innerText ?? ''`; for an HTMLElement ref this is the same; a non-HTML element ref
  now gives `''` like selectors, today `undefined ?? ''` is also `''`.)
- [ ] `locatorQuery`: selector branch body becomes
  `const { selected } = selectTargets(resolve, 'read', { nth: ${JSON.stringify(options.nth ?? null)} }); const matches = selected.slice().sort(...); return { total: matches.length, elements: matches.slice(0, MAX) };`;
  ref branch `total = refSelectsElement("read", options.nth) ? 1 : 0`. Import `refSelectsElement` from `./locator`
  (value import; `locator-reads.ts` imports only a type from `locator` today; there is no import cycle because `locator.ts`
  does not import `locator-reads.ts`).
- [ ] Remove now-unused imports (`callOnRef`, `resolveRef` if unused, `evaluateWithCandidates`, `VISIBLE_FN` if moved).

### 4. `src/renderer/automation/queries.ts`: legacy getters on `first`

- [ ] `getElementText/Value/Attribute/Html` and `elementExists` each become one `runOnLocator(cdp, locator, "first",
  undefined, "<body>", { missing: { value: null } })` (`exists`: body `return true;`, `missing: { value: false }`). Bodies are
  the existing ref bodies (`return this.textContent ?? null;`, `return this.value ?? null;`,
  `return this.getAttribute(${JSON.stringify(attribute)}) ?? null;`, `return this.innerHTML ?? null;`), so the selector
  and ref paths share one body. The stale-ref error for `exists(ref)` is preserved (`callOnRef`).
- [ ] `waitFor` selector mode: `const el = selectTargets(resolve, 'first').selected[0];` instead of `resolve('query')[0]`.

### 5. `src/renderer/automation/hover-pseudo-state.ts`: BUG-7

Before:

```ts
targetObjectId = "ref" in locator
    ? await resolveRef(cdp, locator.ref)
    : await evaluateCandidateObject(cdp, locator.selector, `(resolve) => {
        const matches = resolve('action', { force: ${includeHidden}, nth: ${nth ?? "undefined"} });
        if (matches.length > 1 && ${nth === undefined}) throw new Error('Ambiguous selector: ' + ${JSON.stringify(locator.selector)});
        const element = matches[${nth ?? 0}];
        if (!element) throw new Error('Element not found: ' + ${JSON.stringify(locator.selector)});
        return element;
    }`);
```

After (signature `forceHover(cdp, locator, nth?, includeHidden = false)` unchanged, so `mouse.ts` call sites and US-2364's
edits are untouched):

```ts
targetObjectId = await locateElementObject(cdp, locator, "action", nth, { force: includeHidden });
```

- [ ] Drop the now-unused `resolveRef` / `evaluateCandidateObject` imports (keep `getRefSessionId`). The error texts change
  from `Element not found: <sel>` to `Element not found or not visible: <sel>`; both callers swallow the error, so no agent
  sees it.

### 6. `src/renderer/automation/mouse.ts`: synthetic paths

Only the two synthetic blocks change (lines about 34-39 and 120-125; not `revealOptions`, not the `target.id` conditions,
which US-2364 owns). Before:

```ts
if ("selector" in locator) {
    await evaluateWithCandidates(action.cdp, locator.selector,
        `(resolve) => { const matches = resolve('query', { visibleOnly: true, nth: ${options.nth ?? 0} }); const el = matches[0]; if (!el) throw new Error('Element not found'); el.click(); }`);
} else {
    await callOnRef(action.cdp, locator.ref, "function() { this.click(); }");
}
```

After:

```ts
await runOnLocator<void>(action.cdp, locator, "action", options.nth, "this.click();");
```

and for hover: `runOnLocator<void>(action.cdp, locator, "action", options.nth, SYNTHETIC_HOVER_BODY)` with the existing two
`dispatchEvent` lines as a module constant (the page-side and ref-side copies of that text merge, guardrail 8).

- [ ] `checkState`: add `"action"` to the three `runOnLocator` calls (signature `cdp, locator, "action", options.nth, body, { allowHidden: true }`;
  the old fifth argument `true`).
- [ ] Drop unused imports (`callOnRef`, `evaluateWithCandidates`; keep `getRefSessionId`, used in `checkState`).
- [ ] `forceHover(...)` call sites in `mouse.ts` (`clickElement`'s `onNotVisible`, `hoverElement`'s tail): unchanged.

### 7. Remaining call sites

- [ ] `focus.ts`: `runOnLocator<boolean>(baseCdp, locator, "action", options.nth, body)` (the ref ternary above it is
  now redundant, since `runOnLocator` owns the branch: replace the whole `const focused = "ref" in locator ? ... : ...` by
  the one call).
- [ ] `forms.ts`: add `"action"` as the third argument of the six `runOnLocator` calls (lines near 27, 35, 42, 58, 86, 146).
  `setInputFiles` page body: `const { selected } = selectTargets(resolve, 'read', { ambiguous: count => 'Ambiguous selector "' + <sel> + '": ' + count + ' matches. Use a ref or narrow the selector.' }); if (!selected.length) throw new Error('Element not found: ' + <sel>); return selected[0];`.
- [ ] `snapshot.ts` `resolveSelectorRoot`: same shape with its two texts (`snapshot root selector matched no elements: <sel>`,
  `snapshot root selector matched N elements: <sel>`).
- [ ] `page-state.ts` screenshot target: `const { selected } = selectTargets(resolve, 'action', { nth, ambiguous: count => 'Ambiguous screenshot selector: ' + count + ' visible matches. Use a ref, narrow the selector, or pass { nth }.' }); if (!selected.length) throw new Error(nth === null ? 'Screenshot element not found or not visible.' : 'No visible match at { nth: ' + nth + ' }.'); const chosen = selected[0];` and drop the local `.filter(visible)`/`VISIBLE_FN` use if nothing else needs it (the rect-size check below stays).
- [ ] `synthetic.ts`: `fillInput`: `const el = selectTargets(resolve, 'first').selected[0];`. `focusElementBySelector`:
  `const { all, selected } = selectTargets(resolve, 'first'); let el = selected[0];` and the existing displayed-alternative
  loop iterates `all`.

### 8. Remove the resolver's selection options

- [ ] `page-scripts.ts` `resolveCandidates`: replace
  `if (options.visibleOnly) candidates = candidates.filter(visible); return options.nth === undefined ? candidates : candidates.slice(options.nth, options.nth + 1);`
  with `return candidates;`. Grep must show no remaining `visibleOnly` and no `resolve(..., { ..., nth` anywhere in `src`.
  (`options.force` and `options.refs` stay.)

### 9. Help text (D3), exact changes

`src/renderer/scripting/ai-vision/browser-automation-members.ts`:

- `LOCATOR_GRAMMAR` first sentence: `nth (zero-based, picks one of several visible matches)` becomes
  `nth (zero-based; on actions it picks among the visible matches, on reads among all matches)`.
- Replace the `Strictness:` paragraph with:

```
Strictness, actions (click, hover, type, select, check, drag, …): more than one visible match fails at once. Narrow
the locator, use a ref, or pass { nth } (zero-based, counted after visibility filtering).
Strictness, reads: hidden matches count too (as in Playwright). isVisible, isEnabled, isChecked, innerText and
boundingBox fail on more than one match of any kind; { nth } (zero-based) picks from all matches. count, allInnerTexts
and query take every match, or the one { nth } picks. getText, getValue, getAttribute, getHtml, exists and waitFor use
the first match. snapshot root, waitFor selector and waitForSelector take only a selector string or a ref.
```

- `click` summary stays (`several visible matches fail unless { nth } (zero-based) picks one` is an action statement).
- Read members: `isVisible` summary `Visible now; no match is false, several fail.` -> `Visible now; no match is false, several matches (hidden included) fail.`;
  `count` `Number of matches now; a valid direct ref counts as one.` -> `Number of matches now (hidden included); a valid direct ref counts as one.`;
  `innerText` `innerText of exactly one element.` -> `innerText of exactly one element (hidden matches count).`;
  `allInnerTexts` `innerText of every match; [] when none.` -> `innerText of every match, hidden included; [] when none.`;
  `boundingBox` summary gains `several matches fail` after `null when hidden`. Keep each member line near the 100-char
  budget of `doc/standards/ai-vision-descriptors.md`; run `node scripts/describe-tables-check.mjs` after editing.

Other places that state the rule (every one found; the first four need text changes, the rest are listed to say "no change"):

| File | Current text | Change |
|---|---|---|
| `src/renderer/api/types/browser-editor.d.ts` line ~59 (locator comment) | `Selector nth= selects from the raw ordered union; action option { nth } selects after final visibility filtering.` | append `Read options { nth } select from all matches, hidden included.` |
| same file, line ~154 (screenshot `nth`) | `Zero-based among visible matches when target is a selector matching several.` | unchanged (screenshot is an `action`) |
| same file, lines ~370-383 (read doc comments) | `count`: `nth selects a zero-based match`; `isVisible`: `zero matches returns false and multiple matches are strict`; `innerText`; `allInnerTexts`; `boundingBox`: `Read a visible element's CSS-pixel box` | add `among all matches (hidden included)` to `count`, `isVisible`, `innerText`, `allInnerTexts` and `or null when it is not visible; several matches fail` to `boundingBox` |
| `assets/editor-types/browser-editor.d.ts` | generated copy of the file above (`vite.renderer.config.ts` `editor-types` plugin copies `src/renderer/api/types/*.d.ts`; the copy is tracked) | make the identical edits (or let `npm start` regenerate it and commit the diff) |
| `assets/guides/agents/browser-automation.md` lines ~16-17, ~199, ~262-271 | `Selector actions resolve visible matches strictly…`; `For actions, { nth } counts visible matches…`; the read sentences (`count` and `allInnerTexts` allow multiple matches; `isVisible` … strict for multiple; …) | in the paragraph at ~262 add: `Reads count all matches, hidden ones included, and { nth } picks from all of them (unlike actions); getText, getValue, getAttribute, getHtml, exists and waitFor use the first match.`; `boundingBox` sentence: `returns null for no visible match` -> `returns null when the one match is not visible`; lines 16-17 and 199 are action statements (no change) |
| `assets/guides/agents/web-app-tests/call-boundary-and-examples.md` line ~337-339 | `an action option { nth } counts after visible-match filtering. Read members are immediate: multi-match scalar reads are strict, while count, allInnerTexts, and query return lists.` | append `Reads count all matches, hidden ones included, and a read { nth } picks from all of them.` |
| `assets/guides/agents/boards/bridge-versions-browser-automation.md` lines ~75-76 (`Single-element reads use strict matching; pass { nth } to choose a zero-based match.`) | | add `Reads count all matches, hidden ones included.` and the bump sentence below |
| `doc/architecture/browser-editor.md` lines ~1766-1773 ("Shared input and actionability") | says query/read "do not enforce the same single-match rule; queries preserve their existing first-match behavior" and "page-scripts.ts builds the in-page selector code with each caller's existing strictness, including visible-only and nth resolution" | rewrite to: `selectTargets` (page-scripts.ts) is the one selection rule with purposes `action` / `read` / `first`; `runOnLocator` (locator.ts) is the one host entry; ref + nth is `refSelectsElement` |
| `doc/architecture/scripting.md` line ~797 | `action option { nth } selects among visible action matches` | add `read option { nth } selects among all matches` |
| `doc/architecture/key-files.md` (the `locator.ts` / `page-scripts.ts` / bridge-version rows) | describe the old entry | the `/document` skill updates them at completion |

No change: `assets/guides/agents/browser.md`, `boards/testing.md` (`Use { nth } to disambiguate matching selectors` is an
action statement), `scripting/api/page-editor-facades.md` and `window.md` (action statements and text-engine nth),
`web-app-tests/browser-models-and-playwright.md` (the Playwright table already says "action/read `{ nth }`"),
`qa/surfaces/descriptor-comprehension.md` (about `click`), `qa/runs/**` (historical records), `src/test-host/**` (greps for
`nth`, `isVisible`, `innerText`, `boundingBox`, `locator` find nothing: the runner calls members through `call` and states no
selection rule).

### 10. Bridge version

Reads and actions keep their results except BUG-7 (`hover`/`click` with `nth >= 1` now works through `window.persephone.call()`)
and the zero-size edge cases. That is a behaviour change visible through `call`, so:

- [ ] `src/shared/board-bridge-version.ts`: add above the constant and bump:

```ts
// 1.75.0 makes locator selection one rule: hover and click with { nth } now reveal and hold :hover on the nth match (was silently dropped); reads count all matches, as documented; window.persephone is unchanged.
export const BOARD_BRIDGE_VERSION = "1.75.0";   // was 1.74.0
```

- [ ] `assets/guides/agents/boards/bridge-versions.md`: new first paragraph `Bridge 1.75.0 …` (same style as the `1.74.0` paragraph, no
  `minBridgeVersion` need unless a board depends on `hover({ nth })`).
- [ ] `doc/architecture/key-files.md` row for `board-bridge-version.ts` (`1.74.0` clause): add `1.75.0`.
- [ ] `npm run guides:check` passes (page limit 20,000 characters; `browser-automation.md` is the near-limit page, so measure
  before and trim a sentence elsewhere if the added text pushes it over).

No new UI tests (roadmap rule); the live checks below are the verification and the existing UI suite runs at epic end.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/automation/page-scripts.ts` | add `selectTargets`; `resolveCandidates` returns `candidates` (no `visibleOnly`/`nth`) |
| `src/renderer/automation/locator.ts` | `SelectionPurpose`, `SelectionOptions`, `refSelectsElement`, `runOnLocator` (purpose), `runOnReadMatches`, `locateElementObject`, `strictReadMessageExpr`; `actionabilityFunction` and `recheckHitTarget` selection lines; remove `locatorFunction` |
| `src/renderer/automation/locator-reads.ts` | scalars, `locatorCount`, `locatorAllInnerTexts`, `locatorQuery` on the shared entries; delete `selectMatches` and the ref string surgery |
| `src/renderer/automation/queries.ts` | getters, `exists`, `waitFor` on `first` |
| `src/renderer/automation/hover-pseudo-state.ts` | `forceHover` target via `locateElementObject` (BUG-7) |
| `src/renderer/automation/mouse.ts` | synthetic click/hover via `runOnLocator`; `checkState` call signature |
| `src/renderer/automation/focus.ts`, `forms.ts`, `snapshot.ts`, `page-state.ts`, `synthetic.ts` | call sites on `selectTargets` / new `runOnLocator` signature |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | `LOCATOR_GRAMMAR` and five read summaries |
| `src/renderer/api/types/browser-editor.d.ts`, `assets/editor-types/browser-editor.d.ts` | comments |
| `src/shared/board-bridge-version.ts` | 1.75.0 + history line |
| `assets/guides/agents/browser-automation.md`, `web-app-tests/call-boundary-and-examples.md`, `boards/bridge-versions-browser-automation.md`, `boards/bridge-versions.md` | rule text, bump paragraph |
| `doc/architecture/browser-editor.md`, `scripting.md`, `key-files.md` | rule text, entry points, version row |

### Files that need NO change

`src/renderer/automation/ref.ts`, `selector-execution.ts` (wrappers already expose `selectTargets` to bodies, only
`resolveCandidatesSource()` text changes), `input.ts`, `keyboard.ts`, `pointer-actions.ts`, `lost-click.ts`,
`input-route-state.ts`, `wait-for-function.ts`, `types.ts` (US-2364), `AutomationSurface.ts`, `BrowserEditorFacade.ts`,
`browser-playwright-aliases.ts`, `src/test-host/**`, every file under `src/main`, the parser half of `page-scripts.ts`
(`selectorParserSource`, US-2363).

## Overlap with the other EPIC-241 tasks

| Task | Lines both touch | Rule |
|---|---|---|
| US-2363 (applies after this) | `locator.ts`: `actionabilityFunction` header (this task edits only the selection lines `resolve('query')`...`el = matches[...]`; 2363 edits the consts and the hit-test block), `recheckHitTarget` (this task changes only how the selector branch gets `el`; 2363 replaces the hit-test body and the ref tail), the bottom of the file (`runOnLocator`, mine alone). `page-scripts.ts`: this task adds `selectTargets` after `resolveCandidates`; 2363 adds the shared snippets elsewhere in the file. `LOCATOR_GRAMMAR`: mine (Strictness only; 2363 leaves the literal). | land this first; 2363 re-finds by symbol |
| US-2364 | `mouse.ts`: only the two synthetic blocks here; `revealOptions`, `shouldCheckClick`, the `forceHover(...)` statement in `hoverElement` and `guardAppWindowDragStart` conditions are 2364's and are not edited here. The `forceHover` argument list is unchanged on purpose. | 2364 reads the post-2362 file |
| US-2360 | none (`input-route-state.ts`, `pointer-actions.ts`; `hover-pseudo-state.ts` only for the target lookup, which 2360 does not edit) | independent |

## Concerns / Open questions (all resolved conservatively)

1. **Ref + nth stays purpose-dependent** (reads: nth > 0 selects nothing; actions: nth ignored) but is now defined once in
   `refSelectsElement`. Alternative for the epic owner: make actions reject `nth > 0` on a ref. That changes a visible
   result and needs the bump anyway; not done here.
2. **Zero-size edge.** `runOnLocator` callers and the screenshot target now select a displayed zero-size match where they
   used to report "not found / not visible" (decision 2 and 4). Reachable in practice only for `check`/`uncheck` and the
   screenshot, with no sized match at all.
3. **`count(ref)` / `allInnerTexts(ref)` on a ref that resolves to a non-element node without an element parent** now throw
   `callOnRef`'s text instead of returning 1 / `''`. Snapshot refs are element or text-node refs (text nodes have a parent
   element and are coerced), so only a `#document` ref is affected.
4. **Bridge bump.** 1.75.0 is required by the BUG-7 fix. If the epic owner prefers to treat BUG-7 as a pure bug fix, drop
   step 10; nothing else depends on it.
5. **Error texts moved into the host builder** (`Ambiguous selector: <sel>`, `Strict locator matched N elements for <op>;
   use { nth } or nth=.`, `Element not found or not visible: <sel>`) are character-for-character the ones in the table
   above. The actionability text stays in `actionabilityFunction` because it needs the page-side `describe`, which US-2363
   moves.
6. **`resolve('query')` in the actionability precheck** and the intermediate-mode calls inside `resolveCandidates` are not
   target selection and are left alone (the precheck decides the transient "not visible" reason).
7. **`nth` injection hardening** (decision 6) also applies to `locator-reads.ts` where `validateNth` already guards.
8. The reveal pass of `click` with `nth` (`forceHover(..., nth, true)`) indexes into the all-matches list while the
   actionability pass indexed the visible list. They coincide because the reveal fires only when no match is displayed
   (see Background); no code change, but do not widen the reveal to run when some matches are displayed.

## Acceptance criteria

- [ ] `grep` over `src/renderer/automation` finds no `matches[`, `.slice(` on candidates, `visibleOnly` or `resolve(..., { ..., nth` outside
  `selectTargets` (page-scripts.ts); `"ref" in locator ? callOnRef` appears only in the shared builder, `locateElementObject`
  and the explicit retry loop of `resolveActionablePoint`.
- [ ] `npm run typecheck`, `npm run lint`, `node scripts/describe-tables-check.mjs`, `npm run guides:check` pass.
- [ ] Agent-facing texts are unchanged (compare before/after with the same inputs): `Ambiguous selector "…": N visible matches (…). Use a ref, narrow the selector, or pass { nth } (zero-based among visible matches).`; `Strict locator matched N elements for <op>; use { nth } or nth=.`; `Element not found or not visible: …`; `Timed out after N ms: Element is not visible. If it appears on hover, hover its container first with hover().`
- [ ] The existing automation tests pass (run at epic end) (`integration-test/tests/browser/automation/input/input.test.mjs`: strict actions and `nth`, hover and reveal, `queries` test, `label` counts; `observe.test.mjs`: `waitFor selector states track attachment and visibility`, `waitForSelector`) and the `nth` users in `tests/editors/{grid,links,markdown,text}` and `tests/tools/{guides,mneme}` (they click the app window with `{ nth }`).
- [ ] Live checks through the Persephone MCP `call` tool on a browser page (`pages[i].editor.<member>`, arguments as a
  JSON array). Open the fixture with `pages.showBrowserPage({ url })` using this `data:` URL (percent-encode when passing):
  `data:text/html,<style>.menu{visibility:hidden}.row:hover .menu{visibility:visible}</style><ul><li class="dup" style="display:none">h</li><li class="dup">a</li><li class="dup">b</li></ul><div class="row">R0 <button class="menu" onclick="(window.c=window.c||[]).push(0)">m0</button></div><div class="row">R1 <button class="menu" onclick="(window.c=window.c||[]).push(1)">m1</button></div><button id="reset">reset</button>`.
  It has three `.dup` (the first `display:none`, then two visible) and two `.menu` buttons, each hidden until its own row
  is hovered and each recording its click in `window.c`. Substitute `.dup` and `.menu` as in the table.

| Call | Expected |
|---|---|
| `click [".dup"]` | fails: `Ambiguous selector ".dup": 2 visible matches …` (action rule) |
| `click [".dup", { "nth": 0 }]` | clicks the first VISIBLE duplicate (index 1 in the DOM) |
| `count [".dup"]` | `3` (read counts hidden) |
| `count [".dup", { "nth": 0 }]` | `1`; `{ "nth": 3 }` gives `0` |
| `isVisible [".dup"]` | throws `Strict locator matched 3 elements for isVisible; use { nth } or nth=.` |
| `isVisible [".dup", { "nth": 0 }]` | `false` (the hidden one: reads index ALL matches); `{ "nth": 1 }` gives `true` |
| `allInnerTexts [".dup"]` | three entries, hidden one first |
| `innerText [".dup", { "nth": 2 }]` | the second visible duplicate's text |
| `getText [".dup"]` | the first (hidden) match's text (the `first` purpose) |
| `boundingBox [".dup", { "nth": 0 }]` | `null` |
| `query [".dup", { "nth": 1, "fields": ["text", "visible"] }]` | one row |
| `hover [".row", { "nth": 1 }]` then `evaluate ["() => getComputedStyle(document.querySelectorAll('.menu')[1]).visibility"]` | `visible`; before this task, forced hover was dropped (BUG-7) |
| after `hover [".row", { "nth": 1 }]`, move the pointer WITHOUT clearing the forced state: the public `mouseMove` runs `preparePointerAction`, which clears forced hover first, so use a raw CDP move from `script.execute` (pageId = the browser page): `const { ipcRenderer } = require('electron'); const m = page.editor.model; const key = m.guest.key(m.state.get().activeTabId); await ipcRenderer.invoke('browser:cdp-send', key, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x: 300, y: 300 });` then read the computed style of the second `.menu` | `visible`: forced `:hover` is held on the nth element and its composed ancestors (before this task it reverted to `hidden`). Note: with US-2360 implemented, `releaseFromTestRun()` moves the pointer out of the page, so do not release between hover and the read |
| with the pointer elsewhere, `click [".menu", { "nth": 1 }]` | reveals the second row's menu via the hover reveal and clicks it (before: times out with the hover hint) |
| `click [{ "ref": "<ref of .menu 0>" }, { "nth": 1 }]` | still clicks the ref element (actions ignore nth on a ref) |
| `isVisible [{ "ref": "<same ref>" }, { "nth": 1 }]` | `false` (reads: nth > 0 on a ref selects nothing); `count` of the same gives `0` |
| `click [".dup", { "synthetic": true, "nth": 0 }]` | clicks the same element as the trusted click |
| `getText ["nope"]` | `null`; `exists ["nope"]` gives `false` |
| `screenshot [{ "target": ".dup", "nth": 0 }]` | captures the first visible duplicate; without `nth` it fails `Ambiguous screenshot selector: 2 visible matches …` |

- [ ] `LOCATOR_GRAMMAR` (read `click.$help`) states the action rule and the read rule once each; `BOARD_BRIDGE_VERSION` is `1.75.0`
  with its history line.

### Which UI tests cover this

- Existing: `integration-test/tests/browser/automation/input/input.test.mjs` (`strict actions reject ambiguous visible
  matches and `nth` selects one`, `hover applies CSS pseudo state and click reveals hidden targets once`, `queries return
  text, value, attribute, HTML, and existence results`, `select`, `check and uncheck`, `fillForm`, `synthetic input uses
  the compatibility event path`, `setInputFiles`, `label locators` with `count`); `observe/observe.test.mjs` (`waitFor`
  states). Not covered today: read-side `nth`, hidden plus visible duplicates, `hover`/`click` with `nth`, reads with refs and `nth`.
- No new UI test is added; the live-check table is the verification for the uncovered cases.
