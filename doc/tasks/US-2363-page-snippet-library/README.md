# US-2363: Page snippet library and shared grammar tokens

**Epic:** [EPIC-241](../../epics/EPIC-241.md) (Locator page engine). **Finding:** AUT-2, M option (snippet library, not a typed page engine).
**Order:** runs after [US-2362](../US-2362-locator-target-selection/README.md), before US-2364.

## Goal

The page snippets that describe an element, identify a node and hit-test a point each have one source in
`src/renderer/automation/page-scripts.ts`, and the locator grammar's validation tokens (regex flags, role token, engine
list, role attributes, `nth` integer) are declared once in a TypeScript module that feeds both the host object-locator
compiler and the page string parser. Agent-facing error texts do not change.

## Background

### Copies today (verified against the code)

| Rule | Copies | Differences |
|---|---|---|
| Element description | `DESCRIBE_ELEMENT_SOURCE` in `locator.ts`; inline `describe` in the recorder source in `lost-click.ts` (`armLostClickRecorder`) | Same output. The recorder copy has an extra `el.nodeType !== 1` guard (event targets can be `document` / `window`). |
| Node identity | `NODE_IDENTITY_SOURCE` in `locator.ts` (page-global `WeakMap` under `Symbol.for('persephone.automation.node-identities')`); a per-recorder `nodeIds` map and `nextId` in `lost-click.ts` | Recorder ids are only compared with each other inside one recorder (`assertClickWasDispatched`: `down.identity !== up.identity`). |
| `displayed` | Re-declared in `actionabilityFunction` (`locator.ts`); `VISIBLE_FN` (`src/shared/automation-page-primitives.ts`) declares `displayed` and `visible` from the same function bodies | Same body. |
| Hit test (point to "does the element receive the pointer") | `actionabilityFunction` hit block; `recheckHitTarget` selector-branch body; `recheckHitTarget` ref branch | Actionability: tooltip click-through, shadow-root descent (`hit.shadowRoot.elementFromPoint`), host walk (`root.host`). Selector branch: tooltip + host walk, **no shadow descent**. Ref branch: **neither** tooltip nor shadow nor host walk. |
| Regex flags | `compileLocatorObject` (`/[^dgimsuvy]/` + `new Set(flags).size !== flags.length`); `parseValue` in `selectorParserSource()` (same test) | Texts differ: "Role name regex flags are invalid." vs "Invalid regular expression flags.". |
| Role token | compiler `/^[\w-]+$/`; `parseRole` `/^([\w-]+)\s*(.*)$/` | Texts differ: "Locator role must match ^[\\w-]+$." vs "Malformed role selector." / "Malformed role selector attribute.". |
| `nth` integer | compiler `Number.isSafeInteger`; `parseStep` `/^-?\d+$/` + `Number.isSafeInteger` | "Locator nth must be a safe signed integer." vs "nth= must be a signed safe integer.". |
| Engine prefixes | compiler `LOCATOR_KEYS` (object keys, with `testId` and the `selector` key) + `engine.toLowerCase()` step names; `parseStep` prefix array `['role=', … 'ref=']` | `ref=` exists only in the string grammar; `selector` only in the object grammar. |
| Role state attributes | `parseRole` attribute regex `(name|checked|disabled|expanded|level|pressed|selected|include-hidden)`; prose `LOCATOR_GRAMMAR` "[checked] [disabled] [expanded] [level] [pressed] [selected]" | The compiler only ever emits `name`. |

`HitTargetRecheck.covered` is computed in all three recheck return statements and read nowhere: `mouse.ts` (the only
caller of `recheckHitTarget`, in `clickElement`'s pre-press loop) reads `checked.matchesResolvedTarget` and
`checked.description`. Verified by grep over `src/`: no other reader. It is removed.

### Constraint: serialized page code never calls module functions

`src/shared/automation-page-primitives.ts` states the rule: functions serialized with `toString()` must not call another
module function, because the production build renames them (commit `6e81f9de`, "Wn is not defined"). Everything in this
task that reaches the page is either a **string constant** interpolated into the page source, or a **`RegExp.source` /
string constant** from the grammar module. No grammar function is called from page code. Host-side compiler code may call
anything.

## Decisions

1. **Shared describe adopts the `el.nodeType !== 1` guard.** Output for real elements is identical; the guard only
   changes the `document` / `window` event-target case from a thrown `TypeError` to `'unknown element'`, which is what the
   recorder needs and no other caller can regress (hit-test results and match results are elements or null).
2. **Lost-click recorder uses the shared node identity; its private `WeakMap` and `nextId` are deleted.** Reason: the
   private map exists only because the snippet was a separate string; the identity rule ("the Nth distinct node the
   automation saw in this window") is already page-global and the recorder runs in the same window as the actionability
   snippet that created that state, so no new page footprint appears (the `Symbol.for` key is created by every action's
   `identity(el)` call anyway). A shared identity also lets a later evidence message compare an event target with the
   clicked `ActionablePoint.identity`. Cost: none; ids stay small integers, compared only for equality. Guardrail 8 (a
   rule used twice gets a name).
3. **Shared hit test returns `{ hit, reaches }`.** `hit` is the final element after tooltip click-through and shadow
   descent (what `describe(hit)` names in the "covered by" message and what the ancestor-clipping branch inspects);
   `reaches` is `hit === el || el.contains(hit)` extended through the shadow-host walk. The tooltip click-through side
   effect (`pointerEvents = 'none'` on the open Persephone tooltip) stays inside the hit test, as today, and now also runs
   before the recheck (selector branch already did; ref branch did not).
4. **`HitTargetRecheck.covered` is removed** (no reader). `HitTargetRecheck` becomes `{ matchesResolvedTarget, description }`.
5. **The two recheck branches share one page tail.** A module-private builder `recheckTail(action)` in `locator.ts`
   returns the page code that, given `el` in scope, computes identity, runs the hit test and returns the record. The
   selector branch and the ref branch differ only in how `el` is obtained (US-2362's selection vs `this`). This removes
   the third copy rather than re-spelling the hit test twice.
6. **Grammar module location: `src/shared/locator-grammar.ts`.** `eslint.config.mjs`: `automationZone` lets
   `renderer/automation/` import `shared/`; `sharedBoundary` lets `shared/` import only `shared/`, `ipc/` and packages,
   which a constants-only module satisfies. `src/shared/automation-page-primitives.ts` is the existing precedent for a
   page-side rule shared by several consumers, and `shared/` stays reachable from any layer. No new zone exception is needed.
7. **Error texts stay verbatim, including the pairs that differ between the object and string paths.** The objective
   "same error from object and string" is therefore **not** met by unifying texts; see Concerns. What becomes impossible is
   *semantic* drift: both paths accept and reject exactly the same flags, role names and integers.

## Implementation plan

Apply after US-2362 lands. US-2362 rewrites match selection inside `resolveCandidatesSource()` and the "pick
`matches[nth]`" lines of `actionabilityFunction` / `recheckHitTarget`, adds a purpose to `runOnLocator`, and edits the
Strictness paragraph of `LOCATOR_GRAMMAR`. This task edits the same two functions at different places; locate every edit
below by function and snippet, not by line.

### Step 0. Record "before" error texts

Before editing, through the Persephone MCP `call` tool on a browser page, capture the exact message for each case in the
acceptance table (object locator and string, via `click`) and keep them in the run notes; they must be identical after.

### Step 1. Create `src/shared/locator-grammar.ts` (constants only)

No imports, no functions that page code needs. Exports (names are the plan; keep them):

```typescript
/** Locator grammar tokens shared by the host object-locator compiler and the page selector parser.
 *  Page code only ever receives these as interpolated source text (see automation-page-primitives.ts). */

/** Engine step names, in object-key order. The object key for `testid` is `testId`. */
export const LOCATOR_ENGINE_NAMES = ["role", "label", "placeholder", "testid", "title", "alt", "text"] as const;
/** String-grammar-only scope step. */
export const REF_ENGINE_NAME = "ref";
/** Object-grammar-only raw selector key. */
export const SELECTOR_KEY = "selector";

/** `[…]` flags: any character outside this set is invalid. */
export const REGEX_INVALID_FLAG_SOURCE = "[^dgimsuvy]";
/** Role name token (the compiler anchors it; the parser captures it). */
export const ROLE_NAME_SOURCE = "[\\w-]+";
/** Signed decimal integer text for `nth=` (the safe-integer range check stays `Number.isSafeInteger`). */
export const NTH_INTEGER_SOURCE = "^-?\\d+$";
/** Role attributes the string grammar accepts, in the parser's order. */
export const ROLE_ATTRIBUTES = ["name", "checked", "disabled", "expanded", "level", "pressed", "selected", "include-hidden"] as const;

export function hasInvalidRegexFlags(flags: string): boolean {   // host only
    return new RegExp(REGEX_INVALID_FLAG_SOURCE).test(flags) || new Set(flags).size !== flags.length;
}
```

`LOCATOR_KEYS` in `locator.ts` becomes
`[...LOCATOR_ENGINE_NAMES.map(name => (name === "testid" ? "testId" : name)), SELECTOR_KEY] as const`-equivalent so
`Object locator requires exactly one of: role, label, placeholder, testId, title, alt, text, selector.` stays
byte-identical (order preserved above).

### Step 2. Move the snippet library into `page-scripts.ts`

Add (exported, plain template strings; Step 2 keeps `FRAME_OFFSETS_FN`, `VISIBLE_FN` as they are):

```typescript
// before: locator.ts (private) and lost-click.ts (inline copy)
// after: page-scripts.ts
export const DESCRIBE_ELEMENT_SOURCE = `el => {
    if (!el || el.nodeType !== 1) return 'unknown element';
    …body unchanged…
}`;   // keep the `\\s+` escaping exactly as in locator.ts (non-raw template)

export const NODE_IDENTITY_SOURCE = `el => { …unchanged… }`;

/** (el, x, y) => { hit, reaches }. Pure DOM; no outer references. */
export const HIT_TEST_SOURCE = `(el, x, y) => {
    let hit = document.elementFromPoint(x, y);
    /* A Persephone tooltip left open by the previous action is not an obstruction. Make it
       click-through and leave it so … (comment moved verbatim from actionabilityFunction) */
    const tooltip = hit?.closest('[data-type="tooltip"]');
    if (tooltip) {
        tooltip.style.pointerEvents = 'none';
        hit = document.elementFromPoint(x, y);
    }
    while (hit?.shadowRoot?.elementFromPoint) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
    }
    let reaches = hit === el || el.contains(hit);
    let root = el.getRootNode();
    while (!reaches && root instanceof ShadowRoot) {
        reaches = root.host === hit || root.host.contains(hit);
        root = root.host.getRootNode();
    }
    return { hit, reaches };
}`;
```

Every snippet is an arrow-function expression embedded as `const name = ${SOURCE};`, so no snippet calls a module
function. The snippets live above `resolveCandidatesSource()`; keep the header comment "Keep this module independent of
callers".

### Step 3. Interpolate grammar tokens into the page parser (`page-scripts.ts`, `selectorParserSource()`)

`selectorParserSource()` is a `String.raw` template; substitutions are inserted as cooked strings, so the constants above
(which contain a single backslash after cooking) land in the page regex literals unchanged. Replace only the four spots:

```javascript
// before (parseValue)
if (/[^dgimsuvy]/.test(flags) || new Set(flags).size !== flags.length) throw new Error('Invalid regular expression flags.');
// after
if (/${REGEX_INVALID_FLAG_SOURCE}/.test(flags) || new Set(flags).size !== flags.length) throw new Error('Invalid regular expression flags.');

// before (parseRole)
const match = /^([\w-]+)\s*(.*)$/.exec(source.trim());
// after
const match = /^(${ROLE_NAME_SOURCE})\s*(.*)$/.exec(source.trim());

// before (parseRole attribute regex)
const attribute = /^(name|checked|disabled|expanded|level|pressed|selected|include-hidden)(?:\s*(=|!=|~=|\^=|\$=|\*=|>|<)\s*(.*))?$/.exec(content);
// after
const attribute = /^(${ROLE_ATTRIBUTES.join("|")})(?:\s*(=|!=|~=|\^=|\$=|\*=|>|<)\s*(.*))?$/.exec(content);

// before (parseStep)
if (!/^-?\d+$/.test(nth[1])) throw new Error('nth= must be a signed safe integer.');
const engines = ['role=', 'label=', 'placeholder=', 'testid=', 'title=', 'alt=', 'text=', 'ref='];
// after
if (!/${NTH_INTEGER_SOURCE}/.test(nth[1])) throw new Error('nth= must be a signed safe integer.');
const engines = ${JSON.stringify([...LOCATOR_ENGINE_NAMES, REF_ENGINE_NAME].map(name => name + "="))};
```

`/${NTH_INTEGER_SOURCE}/` yields `/^-?\d+$/`: the `$/` inside a template is fine because `${` is only special as `${`; verify the substituted text in
the browser (Step 8). `ROLE_ATTRIBUTES.join("|")` contains `-` only in `include-hidden`, outside a character class: valid.
Role-name `parseRole` captures `(${ROLE_NAME_SOURCE})` so the page and compiler tokens cannot diverge.

### Step 4. Host compiler uses the same tokens (`locator.ts`, `compileLocatorObject`)

```typescript
// before
if (engine === "role" && !/^[\w-]+$/.test(raw)) throw new Error("Locator role must match ^[\\w-]+$.");
// after
if (engine === "role" && !new RegExp(`^${ROLE_NAME_SOURCE}$`).test(raw)) throw new Error("Locator role must match ^[\\w-]+$.");
// hoist the RegExp to a module-level const ROLE_NAME_PATTERN = new RegExp(`^${ROLE_NAME_SOURCE}$`);

// before
if (typeof flags !== "string" || /[^dgimsuvy]/.test(flags) || new Set(flags).size !== flags.length) {
// after
if (typeof flags !== "string" || hasInvalidRegexFlags(flags)) {

// before
if (value.nth !== undefined && (typeof value.nth !== "number" || !Number.isSafeInteger(value.nth))) throw …
// after (unchanged condition; NTH_INTEGER_SOURCE is page-only because the host receives a number)
```

The message text `"Locator role must match ^[\\w-]+$."` is kept as a literal so the agent-facing text stays verbatim (the token
and the text are linked by the module's doc comment, not by construction). `ownStep` keeps
`engine.toLowerCase()`-based step names; `testId` becomes `testid=` as before.

### Step 5. `locator.ts` imports the library

Replace the two private consts with `import { DESCRIBE_ELEMENT_SOURCE, NODE_IDENTITY_SOURCE, HIT_TEST_SOURCE, FRAME_OFFSETS_FN, VISIBLE_FN } from "./page-scripts";`
and delete the two definitions.

### Step 6. `actionabilityFunction` (locator.ts)

```javascript
// before
const describe = ${DESCRIBE_ELEMENT_SOURCE};
const identity = ${NODE_IDENTITY_SOURCE};
const displayed = el => { const style = getComputedStyle(el); return style.visibility !== 'hidden' && style.display !== 'none'; };
// after
const describe = ${DESCRIBE_ELEMENT_SOURCE};
const identity = ${NODE_IDENTITY_SOURCE};
const hitTest = ${HIT_TEST_SOURCE};
${VISIBLE_FN}
```

`VISIBLE_FN` also declares `visible`, unused in this function and harmless (the resolver snippet already declares both).
The hit block becomes:

```javascript
// before: tooltip + elementFromPoint + shadow loop + host walk (about 20 lines)
if (!force && hitTest) {
    const x = localX + bounds.left, y = localY + bounds.top;
    let hit = document.elementFromPoint(x, y);
    …
    let reaches = …;
    if (!reaches) { … }
}
// after
if (!force && hitTestEnabled) {
    const x = localX + bounds.left, y = localY + bounds.top;
    const { hit, reaches } = hitTest(el, x, y);
    if (!reaches) { …unchanged: scroll-into-view of an ancestor hit, clipping-ancestor walk, "covered by " + describe(hit) … }
}
```

The existing parameter is named `hitTest = true`; rename it to `checkHit` (a local rename inside the serialized function
and in the two call sites in `resolveActionablePoint`, which pass the value positionally, so no call changes) so it does
not shadow the new `hitTest` snippet. The clipping/ancestor logic and all `ACTIONABILITY_*` texts stay byte-identical.

### Step 7. `recheckHitTarget` (locator.ts)

```typescript
export interface HitTargetRecheck {
    matchesResolvedTarget: boolean;
    description: string;          // covered removed
}

function recheckTail(action: ActionablePoint): string {
    // Page code; expects `el` (the element the locator resolved to) in scope.
    return `const describe = ${DESCRIBE_ELEMENT_SOURCE};
        const identity = ${NODE_IDENTITY_SOURCE};
        const hitTest = ${HIT_TEST_SOURCE};
        const { hit } = hitTest(el, ${JSON.stringify(action.x)}, ${JSON.stringify(action.y)});
        return { matchesResolvedTarget: identity(el) === ${action.identity}, description: describe(hit) };`;
}
```

- **Selector branch:** keep US-2362's way of obtaining `el` (today `resolve('action', { force: false })` and indexing by
  `nth`); if no element, return `{ matchesResolvedTarget: false, description: 'unknown element' }`; otherwise append
  `${recheckTail(action)}`. Delete the inline `elementFromPoint` / tooltip / host-walk lines and the `covered` field.
- **Ref branch:** `function() { const el = this; ${recheckTail(action)} }`; the `catch` returns
  `{ matchesResolvedTarget: false, description: action.description }`.

This is the behaviour change of this task, deliberate: the selector branch gains shadow-root descent and the ref branch
gains tooltip click-through, shadow descent and the host walk. `mouse.ts` needs no edit (it reads only
`matchesResolvedTarget` and `description`).

### Step 8. `lost-click.ts` uses the shared snippets

In the `armLostClickRecorder` source:

```javascript
// before
const nodeIds = new WeakMap();
let nextId = 1;
const describe = el => { if (!el || el.nodeType !== 1) return 'unknown element'; … };
const listener = event => {
    const target = event.target;
    if (!nodeIds.has(target)) nodeIds.set(target, nextId++);
    records.push({ …, description: describe(target), identity: nodeIds.get(target) });
};
// after
const describe = ${DESCRIBE_ELEMENT_SOURCE};
const identity = ${NODE_IDENTITY_SOURCE};
const listener = event => {
    const target = event.target;
    records.push({ type: event.type, button: event.button, detail: event.detail,
        description: describe(target), identity: identity(target) });
};
```

Caution: `identity(target)` calls `WeakMap.set` with the event target; `document` / `window` are valid WeakMap keys
(objects), so the guard-less path of the old code is preserved. `lost-click.ts` imports `DESCRIBE_ELEMENT_SOURCE` and
`NODE_IDENTITY_SOURCE` from `./page-scripts` (same folder; no new zone).

### Step 10. Verify and clean up

- `npm run typecheck` (strict folders: `scripts/typecheck-strict.mjs`; the new file must not add errors), `npm run lint`
  (import zones).
- Grep: `elementFromPoint` in `src/renderer/automation/` appears only in `page-scripts.ts` (plus `snapshot.ts`'s
  viewport-centre probe, which is not a hit test); `DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE` are defined once;
  `covered:` no longer appears in `locator.ts`; `/[^dgimsuvy]/` appears nowhere outside `locator-grammar.ts`.
- `npm run build-prod` succeeds (the packaged run is the epic owner's, once at epic end).

## Overlap with US-2362 (apply after it)

| Function / snippet | US-2362 changes | This task changes |
|---|---|---|
| `actionabilityFunction` | `resolve('action', …)`, ambiguity check, `matches[nth ?? 0]` (selection, `selectTargets`) | Header consts (`displayed`, `hitTest`), the hit-test block below the stability checks |
| `recheckHitTarget` selector branch | how `el` is picked (`matches[nth ?? 0]`, possibly `runOnLocator`) | the code after `el` is known (hit test, identity, return object) |
| `recheckHitTarget` ref branch | probably none (it uses `this`) | whole tail via `recheckTail` |
| `runOnLocator` / `locatorFunction` | purpose parameter | none |
| `LOCATOR_GRAMMAR` | Strictness paragraph | nothing (the prose stays a literal) |

If US-2362 turns the selector branch of `recheckHitTarget` into a `runOnLocator(...)` call, keep its body as "page code
that has `el` as `this`" and use `recheckTail` unchanged inside it; adapt Step 7's selector bullet to that shape.

## Concerns / Open questions (all resolved conservatively)

0. **Minification risk does not apply to the new code.** The interpolated values are plain strings built at module load from constants and string templates, not `toString()` of functions, so nothing is renamed by the production build. `build-prod` is still run once (epic end, by the epic owner).

1. **"Same error text from object and string" cannot be literally true without changing agent-facing text.** Today the
   object path says "Role name regex flags are invalid." / "Locator role must match ^[\\w-]+$." / "Locator nth must be a
   safe signed integer.", and the string path says "Invalid regular expression flags." / "Malformed role selector
   attribute." / "nth= must be a signed safe integer.". The instruction is to keep every text verbatim, so the acceptance
   criterion is **per path unchanged**, and the shared tokens guarantee both paths accept/reject the same inputs.
   Aligning the texts is a separate, deliberate agent-facing change (it would need QA text re-check); not done here.
2. **Role token difference is not unified by the token alone.** The compiler requires the whole `role` value to be a
   token; the parser accepts `role=<token> [attr]…` (token followed by attributes). Both now use `ROLE_NAME_SOURCE`; the
   surrounding anchoring differs on purpose.
3. **Behaviour changes in the hit test** (listed under Step 7): recheck on a shadow-root target no longer mis-reports; a
   ref click through an open Persephone tooltip now neutralizes the tooltip at recheck time too. Neither alters a message
   an agent sees (the recheck's `description` is used only in "Element kept changing before the click").
4. **`BOARD_BRIDGE_VERSION`:** no `window.persephone` change and no member behaviour change visible to boards (error
   texts identical): no bump.
5. **Typed page engine (L) is not started.** The shared module keeps it possible: its constants are already
   source-text, not functions.
6. **No unit tests** (project rule). Verification is typecheck, lint, live MCP checks and the existing UI tests.

## Acceptance criteria

- `npm run typecheck`, `npm run lint` pass; `src/shared/locator-grammar.ts` introduces no import-zone exception.
- One definition each of `DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE` and `HIT_TEST_SOURCE`, all in `page-scripts.ts`;
  `lost-click.ts` and `locator.ts` import them; no private `nodeIds` map in `lost-click.ts`.
- `actionabilityFunction` has no local `displayed`; `HitTargetRecheck` has no `covered`.
- `npm run build-prod` succeeds; the live checks below run in the dev app (the epic owner runs the packaged build once at epic end).
- Live checks (Persephone MCP `call`, a browser page, dev app; shadow root via a `data:` page that attaches an open shadow root):

| Check | Expected |
|---|---|
| Click an element while a Persephone tooltip is open over it (`window.screen` or a browser page, hover then `click`) | click lands; no "covered by" error |
| Click a button inside an **open shadow root** (`data:` page or a page that attaches one; the plain selector or `{ ref }`) | click lands; recheck does not report a replaced target |
| `click("#covered")` on `integration-test/fixtures/http/browser/automation/input-controls.html` | timeout message `Timed out after … ms: Element does not receive pointer events; covered by <…>.` naming the cover |
| Click an element clipped by a scrolling ancestor | message `Element is clipped by <…>.` unchanged |
| Object `{ role: "button", name: { regex: "x", flags: "gg" } }`, string `role=button[name=/x/gg]` | object: `Role name regex flags are invalid.`; string: `Invalid regular expression flags.` (both identical to Step 0) |
| Object `{ role: "bad role" }`; string `role=bad role!` | object: `Locator role must match ^[\w-]+$.`; string: `Malformed role selector attribute.` (identical to Step 0) |
| Object `{ role: "button", nth: 1.5 }`; string `role=button >> nth=1.5` | object: `Locator nth must be a safe signed integer.`; string: `nth= must be a signed safe integer.` (identical to Step 0) |
| Valid object and string locators with `name` regex flags `i`, `nth` -1, `testid=`, `ref=` scope | still resolve and click |
| A trusted left click whose press target is replaced before release | `click-not-dispatched` message still names both descriptions |

- Related UI tests pass: `integration-test/tests/browser/automation/input/input.test.mjs` (notably "actionability rejects
  hidden, covered, and disabled targets; force bypasses checks", "strict actions reject ambiguous visible matches and nth
  selects one", "hover applies CSS pseudo state and click reveals hidden targets once", "click and hover deliver browser
  pointer input…", "label locators…"), `integration-test/tests/browser/automation/observe/observe.test.mjs`,
  `integration-test/tests/browser/page-tools/page-tools.test.mjs`, `integration-test/tests/browser/navigation/navigation.test.mjs`
   tests that call it (`integration-test/tests/boards/**` selected by grep for `click(`). Run per `doc/standards/integration-tests.md`.
   No new UI test or fixture is added (roadmap rule); shadow-root behaviour is checked live with a `data:` page.

## Files Changed

| File | Change |
|---|---|
| `src/shared/locator-grammar.ts` | **New.** Engine names, regex-flag, role-name, `nth`, role-attribute constants; `hasInvalidRegexFlags` (host only). |
| `src/renderer/automation/page-scripts.ts` | Add and export `DESCRIBE_ELEMENT_SOURCE` (with nodeType guard), `NODE_IDENTITY_SOURCE`, `HIT_TEST_SOURCE`; interpolate the grammar tokens in `selectorParserSource()` (flags, role token, role attributes, `nth`, engine prefixes). |
| `src/renderer/automation/locator.ts` | Delete private describe/identity consts and the local `displayed`; import the library and `locator-grammar`; `actionabilityFunction` uses `VISIBLE_FN` and `hitTest`; add `recheckTail`; remove `HitTargetRecheck.covered`; compiler uses `hasInvalidRegexFlags`, the shared role token and derived `LOCATOR_KEYS`. |
| `src/renderer/automation/lost-click.ts` | Use shared describe and node identity; delete the private identity map. |

## Files that need NO change

- `src/renderer/automation/mouse.ts`: reads only `matchesResolvedTarget` and `description` of `HitTargetRecheck`; its `recheckHitTarget(action, options.nth)` call stays (US-2362 may change the signature, not this task).
- `src/shared/automation-page-primitives.ts`: `VISIBLE_FN` already provides `displayed`; the module keeps its "no module calls" comment.
- `src/renderer/automation/selector-execution.ts` (wraps `resolveCandidatesSource` / `selectorPreflightSource`; their signatures stay), `ref.ts`, `snapshot.ts` (its `elementFromPoint` is a viewport-centre probe, not a hit test), `focus.ts`, `locator-reads.ts`, `queries.ts`, `synthetic.ts`, `page-state.ts`.
- `src/site-extension-helpers.ts` (uses `automation-page-primitives`, not the snippet library).
- `src/renderer/scripting/ai-vision/browser-automation-members.ts` (`LOCATOR_GRAMMAR` prose stays a literal), `eslint.config.mjs` (no new zone or exception), `BOARD_BRIDGE_VERSION`, `assets/guides/**` and `api/types/*.d.ts` (no agent-visible text changes), translations.

## Progress

- [x] Step 0: "before" error texts captured through MCP `click` (all six grammar texts, covered, clipped, tooltip, shadow ref, valid locators)
- [x] Step 1: `src/shared/locator-grammar.ts`
- [x] Step 2: `DESCRIBE_ELEMENT_SOURCE`, `NODE_IDENTITY_SOURCE`, `HIT_TEST_SOURCE` in `page-scripts.ts`
- [x] Step 3: `selectorParserSource()` interpolates the grammar tokens
- [x] Step 4: compiler uses `hasInvalidRegexFlags`, `ROLE_NAME_PATTERN`, derived `LOCATOR_KEYS`
- [x] Steps 5-7: `locator.ts` imports the library; `actionabilityFunction` uses `hitTest` and `VISIBLE_FN`; `recheckTail` feeds both recheck branches; `covered` removed
- [x] Step 8: `lost-click.ts` uses the shared describe and identity
- [x] Step 10: `npm run typecheck` and `npm run lint` pass; greps clean; live checks identical to "before" (build-prod left to the epic owner)

## Deviations

- Adapted to US-2362's shape: the selector branch of `recheckHitTarget` is `runOnLocator(..., "action", nth, "const el = this; " + recheckTail, { strict: false, force, missing })`; the ref branch keeps `callOnRef` with `function() { const el = this; ... }` and its catch. US-2362's selection lines are untouched.
- `LOCATOR_KEYS` is typed `readonly string[]` (derived at runtime), so the `as readonly string[]` casts at its two `includes` call sites were dropped.
- The tooltip live check used a `<div data-type="tooltip">` overlay in a `data:` page (the hit test keys on that attribute), not a real Persephone tooltip. Shadow-root click went through `{ ref }`: string selectors do not pierce shadow roots (unchanged by this task).
