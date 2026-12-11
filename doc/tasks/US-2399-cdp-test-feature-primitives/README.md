# US-2399: CDP test features: shared queue, one URL-pattern compiler, restore on attach (AUT-3)

**Epic:** [EPIC-249: Test host and test mode](../../epics/EPIC-249.md) (first task; US-2400 edits `cdp-waits.ts` timeout numbers afterwards)
**Finding:** AUT-3 in [05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md)
**Guardrails served:** 1 (no new protocol code: `KeyedSerialQueue` is reused, nothing new is added), 3 (god files only
shrink: `cdp-service.ts` must end smaller), 4 (each rule has one named owner, below), 8 (a rule used twice gets a name).

## Goal

The CDP page-test features stop re-deriving shared primitives: both per-key queues become `KeyedSerialQueue`, one
`compileWirePattern` owns URL-pattern validation and the exact-vs-glob string rule, route and init-script state is
restored once per attach generation instead of on every `cdpSend`, and the attach/detach lifecycle gets a module named for
it while the test-feature module is named `cdp-page-test-features.ts`. No agent-facing behaviour changes.

## Background (verified against the code)

### 1. The two hand-rolled queues

| | `serialize` (`src/main/cdp/cdp-request-routes.ts`, bottom of file) | `withTargetLock` (`src/main/cdp/cdp-init-scripts.ts`) |
|---|---|---|
| Storage | `operationQueues: Map<string, Promise<unknown>>` | `operationsByKey: Map<string, Promise<void>>` |
| Chain | `previous.catch(noop).then(operation)` | the same, plus a `settled` tail that swallows rejection |
| Error propagation | the caller gets its own rejection; the next task still runs | the same |
| Idle cleanup | `current.finally(...)` deletes the entry if it is still the tail | `settled.finally(...)`, same rule |
| Reset | `clearKey(key)` does `operationQueues.delete(key)` | `clearKey` does not touch the queue |

`KeyedSerialQueue` (`src/shared/serial-queue.ts`) has the same semantics: tasks run one at a time in call order,
a rejection reaches only its own caller (the chain tail swallows it), and an idle key's queue is dropped. Findings:

- **Re-entrancy (deadlock check): none today.** Nothing queued calls a queued operation of the same instance and awaits it.
  Routes: `addRoute`, `removeRoutes`, `restoreRoutes` and the `onTargetAttached` task call only `activateTarget` and
  `refreshPatterns`, which do not queue. `onRequestPaused` calls `void serialize(key, () => refreshPatterns(key))`
  from an event handler (never from inside a queued task, and not awaited). Init scripts: queued bodies call
  `preparePageErrors` (`cdpPageEvents.preparePageErrorCapture`), `installRecord`, `debugger.sendCommand`; the first
  `route.attach(wc)` inside them can fire `attachTarget`, which reaches `cdpRequestRoutes.onTargetAttached`, which queues on
  the **routes** queue with `void` (a different queue). So the two modules must keep **two separate `KeyedSerialQueue`
  instances**; sharing one would make that attach path queue behind the init-script task that triggered it (still not a
  deadlock because of `void`, but needless coupling).
- **One semantic `KeyedSerialQueue` lacks:** routes' `clearKey` deletes the key's queue so a task queued after the guest
  closed does not wait for an in-flight task. With `KeyedSerialQueue` a late task waits for the in-flight one instead.
  This cannot matter: `clearKey` runs when the guest closes or the popup goes (`BrowserGuest`, `BrowserPopupRegistry`,
  `BoardHostService` via `clearCdpTargetState`), after which `browserTarget()` refuses new route calls
  ("WebContents not found or destroyed"), and an in-flight route task already checks `targetsByKey` / `cancelled`.
  The `operationQueues.delete(key)` line is dropped; nothing replaces it. (Init scripts already guard this with
  `keyEpochs`.)

### 2. The three URL-pattern validators

Wire shape: `string | { source: string; flags: string }` (`BrowserResponsePattern`, `BrowserRoutePattern` in
`src/ipc/browser-ipc.ts`). All three compile an object with `new RegExp(source, flags)`.

| | Response wait: `armResponseWait` (`cdp-waits.ts`) | URL wait: `armNavigationWait` (`cdp-waits.ts`, only when `kind === "url"`) | Route / unroute: `compilePattern` (`cdp-request-routes.ts`) |
|---|---|---|---|
| String meaning | exact equality (`url === pattern`) | exact equality | glob (`globToRegex`, anchored `^...$`; `*` is `[^/]*`, `**` is `.*`, `\*` and `\\` escape) |
| String length | any, including empty | any, including empty | 1 to `MAX_ROUTE_URL_PATTERN_CHARS` (2000) |
| Object shape | `isRecord`, `source` string, `flags` string (flags **required**), extra keys ignored | `isRecord`, `source` string, `flags` undefined or string (flags **optional**), extra keys ignored | keys exactly `source`/`flags` (extra keys **rejected**), both strings (flags **required**) |
| `source` length | no limit, empty allowed | no limit, empty allowed | 1 to 2000 |
| Match | `lastIndex = 0` then `.test(url)` | same | `matches()` resets `lastIndex` then `.test(url)` |
| Extra output | none | none | `kind`, canonical `source`/`flags` from the compiled `RegExp`, and `key` (JSON of kind/source/flags) used by `unroute(pattern)` to find routes |
| Not-a-pattern error | `waitForResponse requires a URL string or RegExp.` | `waitForURL requires a string or RegExp URL pattern.` | `A route pattern must be a URL glob or a regular expression descriptor.` |
| Invalid regex error | `waitForResponse received an invalid regular expression.` | `waitForURL received an invalid regular expression.` | `The route regular expression or its flags are invalid.` |
| Length error | none | none | `Route URL patterns must contain 1 to 2000 characters.` (string and `source` alike) |

The documented semantics (kept): `route()` / `unroute()` take a glob string or a regex descriptor
(`assets/guides/agents/browser-request-routing.md`); `waitForResponse()` / `waitForURL()` take an exact string or a regex
(`assets/guides/agents/browser.md`).

**Renderer (`src/renderer/automation/navigation.ts`, `toWirePattern`).** It does a different job: it converts the three
user-facing forms (`string`, `RegExp`, `{ regex, flags? }`) into the wire shape, always sending `flags` as a string, and
throws method-prefixed messages for a bad `{ regex }` descriptor. A bad regex source throws the native `SyntaxError` here
first, so main's "invalid regular expression" messages are in practice reachable only from a caller that bypasses the
renderer. It is **not** a duplicate of the main rule: main re-validates untrusted IPC input (a trust boundary) and owns the
string semantics, the renderer owns the shape conversion. Leave `toWirePattern` and `BrowserRequestRoutes.ts` alone.

### 3. Why test-target state is restored on every raw command

`git log -S restoreBrowserTestTargetState -- src/main` finds one commit, `8569ee47` ("Page environment for web-app tests ...
(EPIC-207)", 2026-11-22). It added the `await restoreBrowserTestTargetState(...)` line to `cdpSend` together with the init
script, route and storage features and moved them out of `cdp-service.ts`. Neither the commit message nor EPIC-207 / the
tasks state a reason for the per-command call. The design intent is recoverable from the code and the routes guide
("DevTools can take ownership of the debugger. Routes pause while CDP is detached; declarative routes are retained and Fetch
patterns are restored on the next automation attach"):

- The debugger can detach without Persephone asking (DevTools opened on the guest, renderer crash, `cdpDetach`). On detach
  `CdpTarget.handleDetach` runs the `onDetached` callbacks registered in `attachTarget`: init-script records lose their
  `cdpIdentifier` (they must be re-added with `Page.addScriptToEvaluateOnNewDocument`), route transient state is dropped,
  page-event and network state is cleared.
- Nothing re-attaches by itself. The next call that goes through `attachTarget` (`cdpSend`, `cdpAttach`, any feature module's
  `target.attach(wc)`) re-attaches. `attachTarget` then runs `onBrowserTestTargetAttached`, which does **only** the
  synchronous part for init scripts (`onTargetAttached` clears identifiers and advances the generation) and a fire-and-forget
  `serialize(activate + refreshPatterns)` for routes. **Init scripts are never re-installed by the attach hook**, only by
  `restoreInitScripts`, so a restore call after attach is load-bearing.
- `cdpSend` does that restore before **every** command, and awaits it, so the command that follows a re-attach (for example
  `Page.navigate`) runs after routes are re-armed and init scripts re-registered. The per-command repetition is a
  simplification, not a requirement: once restored for an attach generation, nothing but another attach or detach can make
  the state stale, because `addRoute` / `registerInitScript` / `removeRoutes` / `removeInitScript` / `clearInitScripts`
  keep it current themselves.
- Cost today, per command on a routed page: a serialized `Fetch.enable` round trip (`restoreRoutes` -> `refreshPatterns`).
  With init scripts: `preparePageErrorCapture` (`pageEventsForSender`, which awaits `ensureNetworkCollector` and
  `enableDomain` calls, cheap when already enabled) plus a queue hop. It also re-sends `Fetch.enable` while requests may be
  paused, which was not verified to be harmless.

Callers of `restoreBrowserTestTargetState`: `cdpSend` (browser kind only) and `cdpAttach` (browser kind only).

**Generations today.** `cdp-init-scripts.ts` keeps `attachGenerations: WeakMap<WebContents, number>`, advanced on attach and
on detach, read only by `installRecord` to discard an identifier returned after a detach/re-attach raced the install
(`attachGenerations.get(wc) === generation && cdp.attached`). `CdpTarget` (`src/main/cdp/CdpTarget.ts`) owns the attach
lifecycle (`ensureAttached`, `handleDetach`) and has no generation of its own.

### 4. The lifecycle and the size of `cdp-service.ts`

`createCdpLifecycleMethods` (`cdp-browser-test-methods.ts`, about 50 lines) builds `cdpAttach` / `cdpDetach` and takes
`resolveTarget`, `resolveBoardSession`, a getter for the AiVision callback and `clearTransientTargetState` as parameters.
`cdp-service.ts` is 350 lines and already holds `attachTarget` (the attach hook list) and `clearTransientTargetState`.
Inlining the factory into `cdp-service.ts` would add about 40 lines (to about 390): a guardrail 3 violation, and the file
is the thing the review calls a growing composition point. So the lifecycle goes to a new `src/main/cdp/cdp-lifecycle.ts`
(Concern 1) and takes `attachTarget` and `clearTransientTargetState` with it; `cdp-service.ts` ends at about 320 lines.

Importers of `cdp-browser-test-methods` (code): only `src/main/cdp-service.ts`. Docs that name it:
`doc/architecture/browser-editor.md` (line ~519), `doc/architecture/folder-structure.md` (~1350),
`doc/architecture/key-files.md` (~515). Historical task docs and review reports are left as they are.

## Implementation plan

Order matters: the generation move (step 1) first, then queues, then patterns, then restore, then the file moves.

### Step 1: `CdpTarget` owns the attach generation

Owner of the rule "which attach session is this": `CdpTarget` (it owns `ensureAttached` / `handleDetach`).

`src/main/cdp/CdpTarget.ts`

```ts
// before
private isAttached = false;
...
public ensureAttached(): boolean {
    if (this.isAttached) return false;
    this.webContents.debugger.attach("1.3");
    this.isAttached = true;

// after
private isAttached = false;
private generation = 0;
...
/** Counts attach sessions of this target; it changes every time the debugger attaches again. */
public get attachGeneration(): number {
    return this.generation;
}

public ensureAttached(): boolean {
    if (this.isAttached) return false;
    this.webContents.debugger.attach("1.3");
    this.isAttached = true;
    this.generation++;
```

`src/main/cdp/cdp-init-scripts.ts`: delete `attachGenerations`, `advanceAttachGeneration`; in `installRecord` read the
generation from the target; `onTargetAttached` / `onTargetDetached` keep resetting identifiers (drop the advance call, and
since both bodies become identical, keep one private `forgetInstalledIdentifiers(webContents)` used by both exports).

```ts
// before
const generation = attachGenerations.get(target.webContents) ?? 0;
...
if (attachGenerations.get(target.webContents) === generation && target.cdp.attached) {
// after
const generation = target.cdp.attachGeneration;
...
if (target.cdp.attachGeneration === generation && target.cdp.attached) {
```

Equivalence: a detach during the install makes `attached` false; a detach plus re-attach changes `attachGeneration`.

### Step 2: both queues become `KeyedSerialQueue`

`src/main/cdp/cdp-request-routes.ts`

```ts
// before
const operationQueues = new Map<string, Promise<unknown>>();
...
function serialize<T>(key: string, operation: () => Promise<T>): Promise<T> { ... }
// after
import { KeyedSerialQueue } from "../../shared/serial-queue";
const operations = new KeyedSerialQueue();
// serialize() deleted; its five call sites become operations.run(key, ...):
//   addRoute, removeRoutes, onTargetAttached, restoreRoutes, onRequestPaused (refreshPatterns after times runs out)
```

`clearKey`: delete the `operationQueues.delete(key);` line (Background 1, last bullet).

`src/main/cdp/cdp-init-scripts.ts`

```ts
// before
const operationsByKey = new Map<string, Promise<void>>();
function withTargetLock<T>(key: string, operation: () => Promise<T>): Promise<T> { ... }
// after
import { KeyedSerialQueue } from "../../shared/serial-queue";
const operations = new KeyedSerialQueue();
// withTargetLock() deleted; its four call sites (ensureRestored, registerInitScript, removeInitScript,
// clearInitScripts) become operations.run(target.key, async () => { ... })
```

Two instances, one per module (Background 1).

### Step 3: `src/main/cdp/url-pattern.ts` (new, the owner of URL-pattern rules)

Owner of: wire-pattern validation, the regex-descriptor shape, the pattern length limit, the exact-vs-glob string rule, the
glob grammar (`globToRegex`, `escapeRegex` move here from `cdp-request-routes.ts`), and the match step (including the
`lastIndex = 0` reset). Reuses `isRecord` from `src/shared/utils`. Call sites keep owning their error **texts** (agent-facing,
unchanged) and pass them in.

```ts
import { isRecord } from "../../shared/utils";

export interface WirePatternErrors {
    /** Neither a string nor a valid regex descriptor. */
    shape: string;
    /** `new RegExp(source, flags)` threw. */
    invalidRegex: string;
    /** Only when `limit` is set: a string or `source` of 0 or more than `limit.max` characters. */
    length?: string;
}

export interface WirePatternOptions {
    /** A string pattern means: `exact` equality (waits) or a URL `glob` (routes). */
    stringMode: "exact" | "glob";
    /** Whether the regex descriptor must carry `flags` (routes and response waits) or may omit it (URL waits). */
    flags: "required" | "optional";
    /** Reject descriptor keys other than `source` and `flags` (routes). */
    strictKeys?: boolean;
    /** 1..max characters for a string and for a regex `source` (routes). */
    limit?: { max: number };
    errors: WirePatternErrors;
}

export interface CompiledWirePattern {
    kind: "exact" | "glob" | "regex";
    /** Canonical `RegExp.source` / `flags` for regex; the original string for exact and glob (flags ""). */
    source: string;
    flags: string;
    /** Stable identity, equal for patterns that match the same way (unroute-by-pattern). */
    key: string;
    test(url: string): boolean;
}

export function compileWirePattern(value: unknown, options: WirePatternOptions): CompiledWirePattern;
```

Behaviour, copied from the three validators (no behaviour change):

- `typeof value === "string"`: if `options.limit` and (`length === 0` or `> max`) throw `errors.length`; `exact` returns
  `{ kind: "exact", ..., test: (url) => url === value }`; `glob` compiles `new RegExp(globToRegex(value))` and returns
  `{ kind: "glob", source: value, flags: "", key: JSON.stringify(["glob", value, ""]), test }`.
- otherwise it must satisfy `isRecord(value) && typeof value.source === "string"` and (`flags: "required"` ? `typeof value.flags === "string"` : `value.flags === undefined || typeof value.flags === "string"`) and, when `strictKeys`, no key other than `source` / `flags`; else throw `errors.shape`.
- `limit` on `value.source` (non-empty, at most `max`) throws `errors.length`, checked after the shape check, as today.
- `new RegExp(value.source, value.flags)` in a try; a throw becomes `errors.invalidRegex`. `source` / `flags` / `key` come from the
  compiled expression (`matcher.source`, `matcher.flags`, `JSON.stringify(["regex", source, flags])`), as in `compilePattern`.
  `test` sets `lastIndex = 0` then `.test(url)`.

Call sites:

`cdp-waits.ts` `armResponseWait`:
```ts
// before
let matches: (url: string) => boolean;
if (typeof pattern === "string") matches = url => url === pattern;
else if (isRecord(pattern) && ...) { ... } else throw new Error("waitForResponse requires a URL string or RegExp.");
// after
const matches = compileWirePattern(pattern, {
    stringMode: "exact", flags: "required",
    errors: {
        shape: "waitForResponse requires a URL string or RegExp.",
        invalidRegex: "waitForResponse received an invalid regular expression.",
    },
}).test;
```
(`.test` is a closure-based function, not a method needing `this`; implement `test` as an arrow so extraction is safe. In `armNavigationWait` and `armResponseWait` keep the call at the same place as the current validation, so error precedence against the timeout checks is unchanged.)

`cdp-waits.ts` `armNavigationWait`: replace the `typeof request.urlPattern === "string" ... else throw new Error("waitForURL requires a string or RegExp URL pattern.")` block inside `if (kind === "url")` with
`urlMatches = compileWirePattern(request.urlPattern, { stringMode: "exact", flags: "optional", errors: { shape: "waitForURL requires a string or RegExp URL pattern.", invalidRegex: "waitForURL received an invalid regular expression." } }).test;`
`import { isRecord }` stays used elsewhere in the file (many uses).

`cdp-request-routes.ts`: delete `compilePattern`, `globToRegex`, `escapeRegex`, `CompiledPattern`, `MAX_ROUTE_URL_PATTERN_CHARS` usage moves to a const next to the call. Add

```ts
const MAX_ROUTE_URL_PATTERN_CHARS = 2_000; // stays here: the documented route limit
const ROUTE_PATTERN_OPTIONS: WirePatternOptions = {
    stringMode: "glob", flags: "required", strictKeys: true, limit: { max: MAX_ROUTE_URL_PATTERN_CHARS },
    errors: {
        shape: "A route pattern must be a URL glob or a regular expression descriptor.",
        invalidRegex: "The route regular expression or its flags are invalid.",
        length: `Route URL patterns must contain 1 to ${MAX_ROUTE_URL_PATTERN_CHARS} characters.`,
    },
};
const compilePattern = (value: unknown) => compileWirePattern(value, ROUTE_PATTERN_OPTIONS);
```
`RouteRecord.pattern` becomes `CompiledWirePattern`; `matches()` uses `route.pattern.test(request.url)` (drops the manual
`lastIndex` reset); `removeRoutes` keeps comparing `route.pattern.key`.

Message changes: **none**. The three call sites keep every current text; the differences between the three validators
(flags required vs optional, extra keys, length limits) stay as explicit options, not harmonized (Concern 2).

### Step 4: restore once per attach generation

Design (the conservative one): keep the restore **awaited in `cdpSend` before the command** (so the command after a
re-attach still runs after routes and init scripts are re-armed, exactly as today), but make it run its work only once per
`(CdpTarget, attachGeneration)` per key, with the in-flight promise shared by concurrent callers. A re-attach (including after a
DevTools detach) changes `attachGeneration`, so the next command restores again. Rejected alternative: do the restore from the
attach hook (`attachTarget`) and make `cdpSend` skip it. The hook is synchronous and fire-and-forget (that is why routes
needed `restoreRoutes` in `cdpSend` as a join point), the first command after a re-attach could race ahead of init-script
re-registration, and the hook has no `resolveBoardSession` / route target without more plumbing. The lazy once-per-generation
record gives the same "once per attach" cost with the same ordering guarantee.

Owner of the rule "restore page test state after an attach": the (renamed) `src/main/cdp/cdp-page-test-features.ts`
(`restoreBrowserTestTargetState`, the one function both `cdpSend` and `cdpAttach` already call).

```ts
// before
export async function restoreBrowserTestTargetState(key, webContents, target, resolveBoardSession): Promise<void> {
    const cdp = target.attach(webContents);
    await cdpInitScripts.restoreInitScripts({ key, webContents, cdp },
        () => cdpPageEvents.preparePageErrorCapture(key, target, resolveBoardSession));
    await cdpRequestRoutes.restoreRoutes(key, webContents, cdp);
}

// after
interface RestoreRecord { cdp: CdpTarget; generation: number; done: Promise<void> }
const restores = new Map<string, RestoreRecord>();

/** Re-arm init scripts and routes once per attach session of the target; later calls in the same session share the result. */
export function restoreBrowserTestTargetState(key, webContents, target, resolveBoardSession): Promise<void> {
    const cdp = target.attach(webContents);              // may attach, so read the generation after it
    const generation = cdp.attachGeneration;
    const current = restores.get(key);
    if (current && current.cdp === cdp && current.generation === generation) return current.done;
    const done = (async () => {
        await cdpInitScripts.restoreInitScripts({ key, webContents, cdp },
            () => cdpPageEvents.preparePageErrorCapture(key, target, resolveBoardSession));
        await cdpRequestRoutes.restoreRoutes(key, webContents, cdp);
    })();
    const record: RestoreRecord = { cdp, generation, done };
    restores.set(key, record);
    done.catch((): void => { if (restores.get(key) === record) restores.delete(key); }); // a failed restore is retried by the next command
    return done;
}
```
and `clearBrowserTestCdpState(key)` also does `restores.delete(key)`. Import `CdpTarget` as a type in that file.

Why this provably keeps routes and init scripts across a detach / re-attach:

1. Detach: `CdpTarget.handleDetach` runs the `attachTarget` detach callbacks (`cdpInitScripts.onTargetDetached` clears
   identifiers, `cdpRequestRoutes.onTargetDetached` drops transient state). Records and route definitions are kept.
2. Re-attach: `ensureAttached()` increments `attachGeneration`, so `restores.get(key).generation !== generation` and the
   next `cdpSend` / `cdpAttach` runs a full restore. The old record is never reused.
3. A detach and re-attach that races an in-flight restore: the in-flight record carries the old generation, so the next
   call starts a new restore; the old `installRecord` discards its identifier via the generation check (Step 1).
4. State changes inside a generation (`addRoute`, `registerInitScript`, removals, `times` running out) keep routes and
   scripts current themselves through the same queues, so skipping the repeat restore loses nothing. Init scripts added
   in the generation are installed by `registerInitScript` itself.
5. Guest close / popup close: `clearCdpTargetState` -> `clearBrowserTestCdpState` drops the restore record with the rest of
   the key state.
6. No new re-entrancy: nothing the restore body calls (`preparePageErrorCapture`, `installRecord`, `activateTarget`,
   `refreshPatterns`) calls `cdpSend` or `restoreBrowserTestTargetState`, so sharing the promise cannot self-wait.

Effect: after the first command in an attach session, `cdpSend` costs one `Map.get` and an already-settled promise on the
test-feature side: no `Fetch.enable` round trip, no `preparePageErrorCapture`, no queue hop.

### Step 5: rename `cdp-browser-test-methods.ts`, add `cdp-lifecycle.ts`

1. `git mv src/main/cdp/cdp-browser-test-methods.ts src/main/cdp/cdp-page-test-features.ts`. Keep the exported names
   (`clearBrowserTestCdpState`, `onBrowserTestTargetAttached`, `onBrowserTestTargetDetached`,
   `restoreBrowserTestTargetState`, `createBrowserTestCdpMethods`) to keep the diff small; add a one-line file header
   ("Init scripts, request routes, storage state and download capture for browser pages: attach hooks, restore and IPC handlers").
   Remove `createCdpLifecycleMethods` from it, and with it the now unused `CdpAttachOptions` and `cdpAiVisionBinding`
   imports (`TargetResolver` / `BoardSessionResolver` types stay: `createBrowserTestCdpMethods` uses them).
2. New `src/main/cdp/cdp-lifecycle.ts` (one job: attach/detach lifecycle of a webContents debugger). It receives, from
   `cdp-service.ts`, `attachTarget` and `clearTransientTargetState` (moved), and `createCdpLifecycleMethods` (moved, same
   body). Keep the `getAiVisionSignal` getter parameter as today (the callback is set by `startCdpService`, which stays in
   `cdp-service.ts`).

```ts
// src/main/cdp/cdp-lifecycle.ts
export function attachTarget(wc: WebContents): CdpTarget { /* body moved unchanged from cdp-service.ts */ }
export function clearTransientTargetState(key: string): void { /* moved unchanged */ }
export function clearCdpTargetState(key: string): void { /* moved: transient + cdpPageTestFeatures.clearBrowserTestCdpState */ }
export function createCdpLifecycleMethods(resolveTarget, resolveBoardSession, getAiVisionSignal) { /* moved; cdpDetach uses clearTransientTargetState directly, so that parameter is dropped */ }
```
   `cdpAttach` still calls `restoreBrowserTestTargetState` (from `cdp-page-test-features.ts`) after `target.attach(wc)`.
   `cdp-lifecycle.ts` imports `cdp-page-test-features`, not the other way (no cycle). `cdp-service.ts` imports `attachTarget`
   from `cdp-lifecycle.ts`; `resolveTarget` stays in `cdp-service.ts` and is passed in (it needs `attachTarget`, which would
   otherwise cycle).
3. `cdp-service.ts`: replace `import * as cdpBrowserTestFeatures from "./cdp/cdp-browser-test-methods"` with imports of
   `./cdp/cdp-page-test-features` (for `createBrowserTestCdpMethods` and `restoreBrowserTestTargetState`) and
   `./cdp/cdp-lifecycle`; delete `attachTarget`, `clearTransientTargetState`, `clearCdpTargetState` bodies (re-export
   `clearCdpTargetState` from `cdp-lifecycle`: `export { clearCdpTargetState } from "./cdp/cdp-lifecycle";` because
   `BoardHostService`, `BoardPopupRegistry`, `browser-service` import it from `cdp-service`; those importers stay untouched);
   the `cdpService` object spreads `createCdpLifecycleMethods(resolveTarget, resolveBoardSession, () => onAiVisionSignalCallback)`;
   `cdpSend` calls `cdpPageTestFeatures.restoreBrowserTestTargetState(...)`. Fix the file header ("debugger lifecycle composition"
   now points at `cdp-lifecycle.ts`). Expected size about 320 lines (from 350).

### Step 6: documentation pointers

`doc/architecture/browser-editor.md` (~519), `doc/architecture/folder-structure.md` (~1350), `doc/architecture/key-files.md`
(~515): replace the `cdp-browser-test-methods.ts` row with `cdp-page-test-features.ts` (init scripts, routes, storage state,
downloads; once-per-attach restore) and add `cdp-lifecycle.ts` and `url-pattern.ts` rows. `/document` at epic completion
finishes this; list it here so the rename is not missed.

## Verification

The project has no unit tests (do not add any); the scripted UI suite plus live checks are the check.

- `npm run typecheck` and `npm run lint` (import-direction zones).
- UI suite modules that exercise the touched paths (all under `integration-test/tests/browser/`, run with
  `npm run test:ui -- --area browser`):
  - `automation/observe/observe.test.mjs`: `waitForURL` exact and regex, invalid regex (`{ regex: "(" }`), `waitForResponse`
    exact, regex, HTTP error status.
  - `popups/popups.test.mjs`: `waitForResponse` / `waitForURL` on popup tabs (`~line 250`).
  - `navigation/navigation.test.mjs`, `automation/input/input.test.mjs`, `page-tools/page-tools.test.mjs`,
    `downloads/downloads.test.mjs`: every step goes through `cdpSend`, so they cover the new restore guard and the
    attach/detach lifecycle.
- **Gap:** no UI test registers an init script or a route (a search of `integration-test/tests` for `addInitScript`,
  `route(`, `unroute` finds none). Live check by Claude through the Persephone MCP, on a browser page opened by the agent:
  1. `addInitScript` (sets a window flag), `route("**/echo", { body })`, navigate, confirm flag and mocked body.
  2. Detach the debugger (`cdp.detach()` through `cdpDetach`, or open DevTools on the page), then run any automation call and
     navigate again: flag still set, route still fulfils (proves restore on re-attach), and a Fetch.enable is sent only once
     for that re-attach (watch the main-process log or count `Fetch.enable` via a temporary log line, then remove it).
  3. `unroute("**/echo")` by pattern (proves the `key` identity), `unrouteAll`, `clearInitScripts`.
  4. Invalid patterns give the same texts as before: `route("")`, `route({ source: "(", flags: "" }, ...)` via the call path,
     `waitForURL` / `waitForResponse` with `{ regex: "(" }`.
  5. Close the tab; open another; confirm no stale restore record effects (new page has no scripts or routes).

## Concerns / Open questions

1. **Where the lifecycle goes (decided, flag for the epic owner).** AUT-3 says move `cdpAttach` / `cdpDetach` into
   `cdp-service.ts`. Doing that grows the file by about 40 lines and breaks guardrail 3, so this plan puts them, together
   with `attachTarget` and `clearTransientTargetState`, in `src/main/cdp/cdp-lifecycle.ts` and makes `cdp-service.ts`
   shrink. Recommendation: accept. If the owner insists on `cdp-service.ts`, the lifecycle can be inlined, but the file then
   ends near 390 lines.
2. **The three validators are not harmonized.** Flags required vs optional, extra-key rejection and length limits remain as
   explicit `WirePatternOptions`. Harmonizing (for example rejecting extra keys in waits) would change agent-facing
   behaviour, which EPIC-249 forbids. The renderer always sends `{ source, flags: string }`, so `flags: "optional"` is only
   reachable from non-renderer IPC callers. Recommendation: keep it explicit now; a later task can drop the options.
3. **Why per-command restore was added is not documented.** The commit and EPIC-207 do not say. The plan infers it from the
   code (attach hook only re-arms routes asynchronously and never re-installs init scripts) and keeps the awaited-before-
   command ordering. If the real reason was something else (for example page-error capture re-arm after navigation), it is
   not covered: `preparePageErrorCapture` state is cleared only on detach and `clearKey`, both of which change the
   generation or drop the record. Verify with live check 2.
4. **Re-sending `Fetch.enable` while requests are paused** was not verified to be harmful; the plan removes the repeat, so
   it no longer matters beyond one call per attach.
5. **`CdpTarget.attachGeneration` replaces the init-script generation map.** Small and removes a second owner of "which
   attach session"; if the owner prefers zero change to `CdpTarget`, export a getter from `cdp-init-scripts.ts` instead
   (`attachGeneration(wc)`) and read it in `cdp-page-test-features.ts`. Recommendation: the `CdpTarget` version.
6. **Export names keep the "BrowserTest" wording** after the file rename, to keep the diff small. A follow-up rename is
   optional.
7. **Out of scope, left alone:** timeout numbers in `cdp-waits.ts` (`10_000`, `AUTOMATION_WAIT_MAX_MS` use) and
   `download-capture.ts` (US-2400), test-host and test-mode files.

## Acceptance criteria

- [ ] `serialize` and `withTargetLock` are gone; `cdp-request-routes.ts` and `cdp-init-scripts.ts` each use their own
      `KeyedSerialQueue` instance; no other behaviour of the queues changed.
- [ ] `src/main/cdp/url-pattern.ts` exports `compileWirePattern`; `compilePattern`, `globToRegex`, `escapeRegex` and the two
      inline wait validators no longer exist; all three call sites use it.
- [ ] Every agent-facing error text of the three call sites is byte-identical to before (listed in Background 2); route
      glob and `waitForResponse` / `waitForURL` exact-string semantics unchanged.
- [ ] After the first command of an attach session, `cdpSend` does not send `Fetch.enable` or run `preparePageErrorCapture`
      again; after a detach and re-attach, routes and init scripts work again.
- [ ] `src/main/cdp/cdp-browser-test-methods.ts` no longer exists; `cdp-page-test-features.ts` and `cdp-lifecycle.ts` do;
      every importer is updated; `cdp-service.ts` is shorter than 350 lines.
- [ ] `npm run typecheck`, `npm run lint` pass; the UI test modules above pass; live checks 1 to 5 done.
- [ ] No `window.persephone` change (no `BOARD_BRIDGE_VERSION` bump), no catalog message, no new IPC channel.

## Files changed

| File | Change |
|---|---|
| `src/main/cdp/CdpTarget.ts` | `attachGeneration` getter, incremented in `ensureAttached` |
| `src/main/cdp/cdp-init-scripts.ts` | `KeyedSerialQueue` replaces `withTargetLock`; generation map removed, reads `cdp.attachGeneration` |
| `src/main/cdp/cdp-request-routes.ts` | `KeyedSerialQueue` replaces `serialize` (drop `operationQueues.delete`); `compilePattern` becomes a call to `compileWirePattern`; glob helpers removed; `matches` uses `pattern.test` |
| `src/main/cdp/url-pattern.ts` | New: `compileWirePattern`, `CompiledWirePattern`, glob grammar |
| `src/main/cdp/cdp-waits.ts` | Response and URL pattern validation replaced by `compileWirePattern` (messages unchanged) |
| `src/main/cdp/cdp-browser-test-methods.ts` -> `cdp-page-test-features.ts` | Renamed; lifecycle factory removed; once-per-attach restore record |
| `src/main/cdp/cdp-lifecycle.ts` | New: `attachTarget`, `clearTransientTargetState`, `clearCdpTargetState`, `createCdpLifecycleMethods` (moved) |
| `src/main/cdp-service.ts` | Imports updated; moved functions removed; `clearCdpTargetState` re-exported; header fixed |
| `doc/architecture/browser-editor.md`, `folder-structure.md`, `key-files.md` | Pointer rows for the renamed and new modules |
| `doc/epics/EPIC-249.md`, `doc/active-work.md` | Status/dashboard as the work progresses |

## Files that need NO changes

- `src/renderer/automation/navigation.ts` (`toWirePattern`), `src/renderer/editors/browser/BrowserRequestRoutes.ts`,
  `src/renderer/automation/CdpSession.ts`: shape conversion on the renderer side, not the same rule (Background 2).
- `src/shared/serial-queue.ts`: used as is.
- `src/ipc/browser-ipc.ts`, `src/ipc/main/cdp-handlers.ts`: wire types and channels unchanged.
- `src/main/board-host/BoardHostService.ts`, `src/main/browser/BrowserPopupRegistry.ts`, `src/main/browser-service.ts`,
  `src/main/browser/BrowserGuest.ts`: keep importing `clearCdpTargetState` from `cdp-service` (re-export).
- `src/main/cdp/cdp-page-events.ts`, `cdp-network-collector.ts`, `cdp-ai-vision-binding.ts`, `cdp-drag-intercept.ts`,
  `cdp-storage-state.ts`, `src/main/download-capture.ts`: untouched (timeouts in `download-capture.ts` belong to US-2400).
- `src/test-host/**`, `src/main/test-mode/**`: other EPIC-249 tasks.
- `assets/guides/**`: no user-visible behaviour change (the routes guide's "restored on the next automation attach" stays true).
