# US-2358: `BrowserTestRun`, `PageInitFeature` and one runner release

**Epic:** [EPIC-240](../../epics/EPIC-240.md) (finding AUT-5 in
[05-automation-test-runner.md](../../reviews/refactoring-2026-12/05-automation-test-runner.md), BRW-5 in
[04-browser.md](../../reviews/refactoring-2026-12/04-browser.md), decision D1 of the
[2026-12 review](../../reviews/refactoring-review-2026-12.md) §5, guardrails 1 and 11)
**Status:** Planned. Runs after US-2355, US-2356 and US-2357; security-relevant (test powers, user pages).

> **US-2355, US-2356 and US-2357 have landed.** The plan below uses placeholder names in places; the "Re-sync
> checklist" at the end gives the real names and signatures and overrides the plan where they differ. Approved by the
> epic owner with decisions 1-7 as written (decision 5: storage seeding records through `BrowserInitScripts`).

## Goal

The browser editor owns one `BrowserTestRun` that records what a test run added to a page (init scripts, request
routes, the fake clock, the clipboard isolation) and undoes exactly that, plus held input and the adoption, in one
`release()`. The web-app runner makes one `releaseFromTestRun` call per adopted page and logs one structured result,
and a release no longer removes routes or init scripts that existed before the run adopted the page. Clock, clipboard
recorder and the per-tab registration bookkeeping share one `PageInitFeature` helper with per-editor state instead of
two module-level `WeakMap`s.

## Background

### What exists today (verified against the code)

**The runner resets adopted pages with five calls that remove everything**
(`src/test-host/browser-helpers.ts`, `closePagesOpenedSince`, the `for (const pageId of sessionPages)` loop).
`sessionPages` holds only pages adopted with `ctx.usePage()` (`usePage`, `state.sessionPages` in
`src/test-host/context-operations.ts`); pages created by `ctx.openBrowser()` go to `ownedPages` and are *closed* at
cleanup, not reset. For each adopted page the runner calls, in order: `clearClipboardForTestRun`, `unrouteAll`,
`clock.uninstall`, `clearInitScripts`, `releaseFromTestRun`, logging `clipboard-cleared`, `request-routes-cleared`,
`clock-uninstalled`, `init-scripts-cleared`, `test-power-released`. On a user-owned page this is the AUT-5 bug:
`unrouteAll()` and `clearInitScripts()` delete routes and init scripts the user or another script registered
*before* adoption. Nothing else reads those action names (grep over `src/`, `assets/`, `doc/standards`, `scripts/`,
`qa/`: only `browser-helpers.ts`; `json-lines-reporter.ts`, `test-log.ts` and the integration tests do not match on
them; the guides only say "cleanup clears …" in prose).

**`BrowserEditorFacade.releaseFromTestRun()`** releases held input for every tab and popup
(`releaseAutomationInputs(registrationKeys)`), clears the automation menu guard per tab, then calls
`this.model.testPowerAdoption.release()`. It returns `Promise<void>` and has **no** access check. That order matters
for the fallback below: the old call *drops the adoption*, and the old sequence ends with it so the earlier steps (clipboard
and routes need test power) still run with power.

**Test-run state lives in the facade and in module state.**
- `BrowserClock.ts`: module `registries = new WeakMap<BrowserEditor, ClockRegistry>()`; tab-close cleanup through a
  `model.state.subscribe` that prunes tabs no longer open.
- `BrowserClipboardFacade.ts`: module `registrations = new WeakMap<BrowserEditor, Map<tabId, id>>()`; tab-close cleanup
  through the exported `releaseBrowserClipboardTab(model, tabId)`, called from `BrowserEditor.releaseTab`
  (`BrowserEditor.ts`, the `releaseBrowserClipboardTab(this, internalTabId)` line).
- `BrowserStorageState.applyForTestRun` registers a seeding init script and returns its id; the runner removes it after
  the first navigation (`openBrowser` `finally` in `browser-helpers.ts`, through the `removeInitScript` callback built in
  `context-operations.ts` `openBrowser`).
- `addInitScript` / `removeInitScript` / `clearInitScripts` and `route` / `unroute` are facade methods that call
  `CdpSession` directly; nothing records what a run added.

**Main process identity.** Init scripts already have ids (`cdp-init-scripts.ts`: `randomUUID()` per record, removal by
id, returns false when unknown). **Routes have none**: `cdp-request-routes.ts` `addRoute` returns `void`;
`removeRoutes` removes every route whose pattern key equals the pattern, or all routes when no pattern is given;
`CdpSession.addRequestRoute` returns `Promise<void>` and `removeRequestRoutes(pattern?)` removes by pattern; the IPC
types are `BrowserRouteRequest` / `BrowserRouteRemovalRequest` in `src/ipc/browser-ipc.ts`; the handlers are in
`src/main/cdp/cdp-browser-test-methods.ts` (`addRequestRoute`, `removeRequestRoutes`) and are forwarded unchanged by
`src/ipc/main/cdp-handlers.ts`. A route with `times` removes itself after its last use (`onRequestPaused`).

**Ownership and teardown.** `BrowserEditor` owns `testPowerAdoption` (`BrowserTestPowerAdoption`) and a hand-kept
`releaseTab(internalTabId)` list (input release, clipboard hook, menu guard, popups, webview, site extensions,
translation, page remote). Guardrail 11 sends "one more line in a teardown list" back. `TModel.own(fn)` registers a
disposal on the model's `DisposableStore` (`this.own(...)` is used in the `BrowserEditor` constructor).

**D1 is implemented by US-2317.** `testPowerAdopted` is written in exactly two places:
`BrowserTestPowerAdoption.grant()` (true) and `release()` (false); the initial value `false` is in `browser-state.ts`.
`agentMayUseBrowserTestPower(state)` = `agentMayAccessBrowserPage(state) && (openedByAgent || testPowerAdopted)`.
`adopt()` refuses private user pages first (`codedError("private-page", privateBrowserRefusal(state))`), grants freely
for `openedByAgent` pages and when `api.getTestAdoptionPolicy()` says no consent is needed, and otherwise asks the user
once per `(runId, pageId)` through `BrowserTestAdoptionConsent`. This task must not add another writer.

### Decisions (with reasons)

**1. Route identity: yes, add ids (internal IPC only).** "Undo exactly what the run added" is impossible with
pattern-based removal: `unroute(pattern)` would also delete a user route registered for an equivalent pattern before
adoption. The change is small and uses the existing primitives (no new channel, correlator or error envelope; guardrail
1): `addRequestRoute` already round-trips through `invokeUnwrapped`, so it returns a string; the existing
`removeRequestRoutes` channel gets an optional `id` field next to `pattern` (mutually exclusive). The agent-facing
`route()` / `unroute()` / `unrouteAll()` keep their signatures and still return `void`. Ids are `randomUUID()` per route
record, the same as init-script ids. An expired `times` route or a route already removed by `unroute()` simply
returns "removed 0" by id; the release counts it as `alreadyGone`, not as an error.

**2. When recording starts: at the start of a run, not "always"; a run starts at the grant in `adopt()`.**
- A run opens when `BrowserTestPowerAdoption.grant()` turns `testPowerAdopted` from false to true (`testRun.begin()`).
  An `adopt()` on an already adopted page keeps the open run (the runner re-adopts per test; each `release()` ends the
  run, so the next adoption starts a fresh one).
- Recording "always" is rejected: it would make `release()` remove what the user or another script added before the
  runner arrived, which is the AUT-5 bug, only moved into the model. Recording from `adopt()` makes the boundary
  exactly the moment the runner took the page.
- Pre-run items are never recorded, so release never touches them. Two documented edge cases: (a) `clock.install()`
  during a run replaces a pre-run clock registration (replace semantics are the documented clock behaviour), and
  release then uninstalls the run's clock without restoring the old one; (b) `clipboard.arm()` during a run with a
  pre-run recorder registration leaves that registration unrecorded and untouched (the clipboard is "ensure"
  semantics: register once).
- A run records only while it is open. `addInitScript`, `route`, the clock and the clipboard recorder are recorded
  only when `testRun.isActive`.
- **Agent-opened pages (`openedByAgent`) that are never adopted** (the pages `ctx.openBrowser()` creates, or any page an
  MCP agent opened): there is no run unless the runner opens one, because nothing on such a page is foreign: it was
  created by the agent. The runner closes `openBrowser` pages at cleanup (`closePagesOpenedSince`, `newPages`
  loop), and closing drops the records (tab release) and the main process clears the registrations with the guest
  (`cdpInitScripts.clearKey`, `cdpRequestRoutes.clearKey`). The one run-owned item on such a page is the storage
  seeding script: `applyStorageStateForTestRun` is a runner-only member, so on a page that is `openedByAgent` it calls
  `testRun.begin()` (recording only; it grants nothing, the call has already passed the test-power check) and the
  seeding script is recorded. The runner still removes it by id after the first navigation (unchanged); if that
  fails, a later `releaseFromTestRun` or the page close removes it. The runner does not release `openBrowser` pages
  (it closes them), so that record is a safety net, not a new runner step.
- Records of a closed tab are dropped when the tab is released (decision 4). The records of a page die with the
  editor (`dispose`).

**3. Runner fallback must probe first (the review's "fallback when the result is not structured" is not safe).**
An older app's `releaseFromTestRun` returns nothing and has *already released the adoption*; the old steps that
follow (`clearClipboardForTestRun`, `unrouteAll`) need test power and would be refused. So the runner decides *before*
releasing. The new app answers a hidden read-only `testRunStatus` member; an older app answers `is not a member of
BrowserEditor.` (the same text `client.ts` already matches with `/ is not a member of [^.]+\./`). Only that error selects
the old sequence; any other probe error is treated as a new app (the release call then reports its own failure).
The result is also type-checked (`isBrowserTestRunRelease`); a non-structured result from a page that answered the
probe is logged as a runner error, not retried.

**4. Tab-close disposal on a declared scope.** `BrowserEditor` gets one subscription point,
`onTabReleased(handler)`, replacing the hard-coded `releaseBrowserClipboardTab(this, tabId)` line in `releaseTab`
(the line is removed, not supplemented). `BrowserTestRun` and each `PageInitFeature` subscribe in their constructors;
the handler set is cleared with `this.own(...)` in the editor constructor. Adding a tab-scoped collaborator later is
a subscription, not an edit of `releaseTab`.

**5. Storage seeding does not use `PageInitFeature`; it goes through `BrowserInitScripts`.** `PageInitFeature` is a
per-tab single registration with a page-side undo (clock, clipboard). Storage seeding is a one-shot script whose id is
returned to the runner, has no page-side state and no uninstall step. Forcing it into the helper would add a flag-only
mode. Both paths share one recording choke point instead: every init script registration goes through
`BrowserInitScripts.add` (user and seeding scripts, recorded as ids) or `PageInitFeature` (recorded as the feature).
No other code calls `CdpSession.addInitScript` (acceptance criterion). The epic owner may overrule this; it costs about
20 lines to flip.

**6. Gating of `releaseFromTestRun` and `testRunStatus`.** `releaseFromTestRun` keeps its present behaviour of being
callable without an access check: it only undoes state that exists on pages that passed `adopt()` or `openedByAgent`,
and it must always be able to drop the adoption. In US-2356's tier table: `releaseFromTestRun` = `"open"`;
`testRunStatus` = `"page"` (private user pages refused, counts only). `adoptForTestRun` is as today. D1 is untouched
(see "D1 and private pages").

**7. Bridge version: no bump.** No `window.persephone` member is added or changes meaning. `releaseFromTestRun`,
`clearClipboardForTestRun`, `applyStorageStateForTestRun` and the new `testRunStatus` are `hidden: true` descriptor
rows; the only observable change is that `releaseFromTestRun()` returns an object instead of nothing. (US-2356 bumps
`BOARD_BRIDGE_VERSION` for the D2 tier change; this task adds nothing to that line unless US-2356's history entry should
also mention the hidden return value; optional one sentence in
`assets/guides/agents/boards/bridge-versions-browser-automation.md`, not a version.)

## Implementation plan

Names below assume the US-2355 split. Where US-2355 chose other names, use its names and keep the roles.

### 1. Route ids in the main process and IPC

- [ ] `src/ipc/browser-ipc.ts`
  - Add `export type BrowserRouteId = string;` near `BrowserInitScriptId`.
  - `BrowserRouteRemovalRequest`: add `id?: BrowserRouteId`.

  ```ts
  // before
  export interface BrowserRouteRemovalRequest { registrationKey: string; pattern?: BrowserRoutePattern; }
  // after: pattern and id are mutually exclusive; neither removes every route of the target
  export interface BrowserRouteRemovalRequest { registrationKey: string; pattern?: BrowserRoutePattern; id?: BrowserRouteId; }
  ```

- [ ] `src/main/cdp/cdp-request-routes.ts`
  - `import { randomUUID } from "node:crypto";`
  - `RouteRecord` gets `id: string`.
  - `addRoute` returns the id; `removeRoutes` accepts `id`, returns the number of removed routes.

  ```ts
  // before
  export async function addRoute(key, wc, cdp, request): Promise<void> {
      await serialize(key, async () => {
          ...
          const records = [...current, { pattern, response, options, order: nextOrder++ }];
          routesByKey.set(key, records);
          await activateTarget(key, wc, cdp);
          await refreshPatterns(key);
      });
  }
  // after
  export async function addRoute(key, wc, cdp, request): Promise<string> {
      return serialize(key, async () => {
          ...
          const record: RouteRecord = { id: randomUUID(), pattern, response, options, order: nextOrder++ };
          routesByKey.set(key, [...current, record]);
          await activateTarget(key, wc, cdp);
          await refreshPatterns(key);
          return record.id;
      });
  }
  ```

  ```ts
  // removeRoutes: allowed fields ["registrationKey", "pattern", "id"]
  if (request.pattern !== undefined && request.id !== undefined) {
      throw new Error("A browser route removal request names a pattern or an id, not both.");
  }
  if (request.id !== undefined && typeof request.id !== "string") throw new Error("The browser route id must be a string.");
  const pattern = request.pattern === undefined ? undefined : compilePattern(request.pattern);
  const current = routesByKey.get(key) ?? [];
  const next = request.id !== undefined ? current.filter((route) => route.id !== request.id)
      : pattern ? current.filter((route) => route.pattern.key !== pattern.key) : [];
  const removed = current.length - next.length;
  ... (unchanged cancel / activateTarget / refreshPatterns) ...
  return removed;   // function returns Promise<number>
  ```

  Keep the existing "unsupported fields" error text style. Routes still survive detach/re-attach (records stay in
  `routesByKey`; ids with them).
- [ ] `src/main/cdp/cdp-browser-test-methods.ts`: `addRequestRoute` returns `Promise<string>` (`return cdpRequestRoutes.addRoute(...)`);
  `removeRequestRoutes` returns `Promise<number>`. `src/ipc/main/cdp-handlers.ts` forwards the value already; no change.
- [ ] `src/renderer/automation/CdpSession.ts`

  ```ts
  // before
  addRequestRoute(request: Omit<BrowserRouteRequest, "registrationKey">): Promise<void> {
  // after
  addRequestRoute(request: Omit<BrowserRouteRequest, "registrationKey">): Promise<BrowserRouteId> {
  ```

  `removeRequestRoutes(pattern?)` keeps its signature (`Promise<void>`: `await` the invoke and drop the count). Add

  ```ts
  /** Remove one route by the id `addRequestRoute` returned; false when it is already gone (removed, or its `times` ran out). */
  async removeRequestRoute(id: BrowserRouteId): Promise<boolean> {
      const request: BrowserRouteRemovalRequest = { registrationKey: this.regKey, id };
      return (await invokeUnwrapped<number>(BrowserChannel.removeRequestRoutes, request)) > 0;
  }
  ```

  (use the existing `invokeUnwrapped` typing; add the generic if it has none, or cast once.)
- [ ] `BrowserRequestRoutes.add` (`src/renderer/editors/browser/BrowserRequestRoutes.ts`, unchanged location unless
  US-2355 moved it) returns the id and records it:

  ```ts
  // before
  async add(pattern, response, options?, tabId?): Promise<void> {
      ...
      await this.model.target.cdp(selectedTabId).addRequestRoute({ pattern: wirePattern, response, options });
  }
  // after
  async add(pattern, response, options?, tabId?): Promise<BrowserRouteId> {
      ...
      const id = await this.model.target.cdp(selectedTabId).addRequestRoute({ pattern: wirePattern, response, options });
      this.model.testRun.recordRoute(selectedTabId, id);
      return id;
  }
  ```

  The facade's `route()` awaits `add` and returns `void` (the id never reaches the agent). `remove(pattern?)` is
  unchanged (user `unroute` semantics stay pattern-based; stale record ids are handled by "already gone").

### 2. `BrowserInitScripts` records (after US-2355)

- [ ] `BrowserInitScripts` (US-2355, `editors/browser/` or `scripting/api-wrapper/browser/` per its plan; it must be
  callable from the model side: if US-2355 puts it in `scripting/`, the model-side callers below cannot import it, so
  keep the model operation in `editors/browser/BrowserInitScripts.ts` and let the facade call it).
  `add(tabId, source)` does `ensureReady` + `cdp.addInitScript(source)` + `this.model.testRun.recordInitScript(tabId, id)`;
  `remove(tabId, id)` does `cdp.removeInitScript(id)` + `testRun.forgetInitScript(tabId, id)`; `clear(tabId)` does
  `cdp.clearInitScripts()` + `testRun.forgetInitScripts(tabId)`. No facade code calls `CdpSession.addInitScript`.

### 3. `PageInitFeature`

- [ ] New `src/renderer/editors/browser/PageInitFeature.ts`. One instance per feature and per editor; owns the
  `tabId -> registration id` map that used to be a module `WeakMap`.

  ```ts
  export interface PageInitFeatureOptions {
      label: "clock" | "clipboard";
      /** Verbatim error texts of the feature (kept from the old classes). */
      errors: { register: string; install: string; remove: string };
      /** Page-side expression evaluated before the registration is removed (clock: uninstall, clipboard: reset). */
      undoSource: string;
  }

  export class PageInitFeature implements ReleasableTestRunFeature {
      readonly label: "clock" | "clipboard";
      private readonly ids = new Map<string, string>();
      constructor(private readonly model: BrowserEditor, private readonly options: PageInitFeatureOptions) {
          model.onTabReleased((tabId) => this.dropTab(tabId));
      }
      has(tabId: string): boolean { return this.ids.has(tabId); }

      /** Install in the current document and register for future documents.
       *  `replace`: an existing registration is uninstalled first (clock). Otherwise an existing registration is kept and
       *  only the current document is (re)installed (clipboard). */
      async install(tabId: string, source: string, mode: "replace" | "ensure"): Promise<void> { ... }

      /** Page-side undo, then remove the registration, then forget the tab. Both steps always run; one error text at the end. */
      async remove(tabId: string, options?: { force?: boolean }): Promise<void> { ... }

      /** Called by BrowserTestRun.release for a recorded tab. */
      release(tabId: string): Promise<void> { return this.remove(tabId); }

      /** Tab closed: forget it and remove the registration best-effort while its guest still exists. */
      private dropTab(tabId: string): void { ... }
  }
  ```

  Behaviour to keep exactly:
  - `install(replace)` (clock): `ensureReady(tabId)`; if a registration exists, `remove` it first; register
    (`cdp.addInitScript`; failure -> `new Error(errors.register)`); `cdp.evaluate(source)` (failure -> remove the new
    registration best-effort, then `new Error(errors.install)`); record the id. Clock texts: "Could not register browser
    clock for future documents.", "Could not install browser clock in the current document.", "Could not fully uninstall
    browser clock.".
  - `install(ensure)` (clipboard): register only when `!has(tabId)`; always `cdp.evaluate(source)` after; errors
    propagate as today (no rollback, as in `ensureRecorder`).
  - `remove`: if no registration and `!force`, return. Evaluate `undoSource` (catch -> failed), `cdp.removeInitScript(id)`
    (catch -> failed), delete the entry, call `this.model.testRun.forgetFeature(tabId, this)`, throw
    `new Error(errors.remove)` if failed. `force` (used only by the `clearClipboardForTestRun` alias) evaluates the page
    side even without a registration, as `clearClipboardForTestRun` does today. Clipboard `errors.remove` is a new text
    ("Could not fully reset browser clipboard."); the member is sensitive (`clipboard-reset`) so
    `SENSITIVE_REQUEST_FAILURE` / the policy failure text replaces it in every agent-visible place.
  - Recording: after a successful registration `install` calls
    `this.model.testRun.recordFeature(tabId, this)` only when it **created** the registration (replace mode always;
    ensure mode only when `!has` before). The testRun ignores the call when no run is open.
  - `dropTab(tabId)`: delete the entry; if it had one, `void removeBestEffort(...)` exactly like
    `removeInitScriptBestEffort` today (`ensureReady` + `removeInitScript`, swallow errors). The clock did not remove its
    registration on tab close before; doing so is harmless (the guest goes away) and keeps one behaviour.
  - `ReleasableTestRunFeature` is a two-member interface exported by `BrowserTestRun.ts`:
    `{ readonly label: "clock" | "clipboard"; release(tabId: string): Promise<void> }`.
- [ ] Delete the module `registries` (`BrowserClock.ts`) and `registrations` (`BrowserClipboardFacade.ts`) state and
  the `releaseBrowserClipboardTab` export (and its import in `BrowserEditor.ts`). The model halves (names per US-2355;
  here `BrowserClockModel`, `BrowserClipboardModel`) become fields of the editor:

  ```ts
  // BrowserEditor.ts, constructor, after this.target / testPowerAdoption
  this.testRun = new BrowserTestRun(this);
  this.pageClock = new BrowserClockModel(this);        // owns new PageInitFeature(this, { label: "clock", ... })
  this.pageClipboard = new BrowserClipboardModel(this);  // owns new PageInitFeature(this, { label: "clipboard", ... })
  this.own(() => this.testRun.dispose());
  ```

  The script halves (US-2355) fetch `model.pageClock` / `model.pageClipboard` instead of keeping state, so a facade
  created per access no longer needs a `WeakMap`. The clock keeps `initialTime` bookkeeping if it needs it
  (nothing reads `initialTime` today; drop it).
- [ ] Clock model keeps: `resolveInitialTime`, `fastForward` evaluate with "Could not advance browser clock.", the
  `buildBrowserClockSource(initialTime)` source, and `install` = `feature.install(tabId, source, "replace")`.
  Clipboard model keeps `readText` / `writeText` / `arm` over `feature.install(tabId, pageClipboardRecorderSource("install"), "ensure")`
  and gains `resetForTestRun(tabId)` = `feature.remove(tabId, { force: true })`.
- [ ] `BrowserEditor.onTabReleased` (new; replaces the clipboard hook line):

  ```ts
  // before (releaseTab)
  void releaseAutomationInputs(registrationKeys).catch((): undefined => undefined);
  releaseBrowserClipboardTab(this, internalTabId);
  this.automationMenuGuard.clearTab(internalTabId);
  // after
  void releaseAutomationInputs(registrationKeys).catch((): undefined => undefined);
  for (const handler of this.tabReleaseHandlers) handler(internalTabId);
  this.automationMenuGuard.clearTab(internalTabId);
  ```

  ```ts
  private readonly tabReleaseHandlers = new Set<(tabId: string) => void>();
  /** Subscribe to "this inner tab is being released" (runs before its guest goes). Lives as long as the editor. */
  onTabReleased(handler: (tabId: string) => void): void { this.tabReleaseHandlers.add(handler); }
  // constructor: this.own(() => this.tabReleaseHandlers.clear());
  ```

  Handlers must not throw (`dropTab` is `void` + best-effort).

### 4. `BrowserTestRun`

- [ ] New `src/renderer/editors/browser/BrowserTestRun.ts`, constructed in the `BrowserEditor` constructor next to
  `testPowerAdoption` (field `readonly testRun: BrowserTestRun`). Imports: `releaseAutomationInputs` (stays in
  `automation/input.ts` after US-2357; use whatever module US-2357 leaves the unchanged-name export in),
  `BrowserRouteId`, the shared result type, `errMessage` from `src/shared/utils`. It imports nothing from `scripting/`.

  ```ts
  interface TabRecord {
      initScripts: Set<string>;
      routes: Set<string>;
      features: Set<ReleasableTestRunFeature>;
  }

  export class BrowserTestRun {
      private active = false;
      private readonly tabs = new Map<string, TabRecord>();
      private releasing: Promise<BrowserTestRunRelease> | undefined;

      constructor(private readonly model: BrowserEditor) {
          model.onTabReleased((tabId) => { this.tabs.delete(tabId); });
      }

      get isActive(): boolean { return this.active; }

      /** Open a run. Records only; grants no power (BrowserTestPowerAdoption stays the only writer of `testPowerAdopted`). */
      begin(): void { this.active = true; }

      recordInitScript(tabId: string, id: string): void { this.record(tabId)?.initScripts.add(id); }
      forgetInitScript(tabId: string, id: string): void { this.tabs.get(tabId)?.initScripts.delete(id); }
      forgetInitScripts(tabId: string): void { this.tabs.get(tabId)?.initScripts.clear(); }
      recordRoute(tabId: string, id: string): void { this.record(tabId)?.routes.add(id); }
      recordFeature(tabId: string, feature: ReleasableTestRunFeature): void { this.record(tabId)?.features.add(feature); }
      forgetFeature(tabId: string, feature: ReleasableTestRunFeature): void { this.tabs.get(tabId)?.features.delete(feature); }

      status(): BrowserTestRunStatus { ... }   // version 1, active, counts

      release(): Promise<BrowserTestRunRelease> {
          this.releasing ??= this.runRelease().finally(() => { this.releasing = undefined; });
          return this.releasing;
      }

      dispose(): void { this.tabs.clear(); this.active = false; }

      private record(tabId: string): TabRecord | undefined {   // undefined while no run is open
          if (!this.active) return undefined;
          let record = this.tabs.get(tabId);
          if (!record) { record = { initScripts: new Set(), routes: new Set(), features: new Set() }; this.tabs.set(tabId, record); }
          return record;
      }
  }
  ```

  `runRelease()`:
  1. `const wasActive = this.active; const records = [...this.tabs]; this.tabs.clear(); this.active = false;`
     (new additions while releasing are not recorded; the runner releases sequentially).
  2. For each `[tabId, record]` whose tab still exists (`this.model.findTab(tabId)`), in this order, each in its own
     `step()` so one failure does not stop the rest:
     - features: `await feature.release(tabId)`; counts `removed.clock` / `removed.clipboard`.
     - routes: `ensureReady(tabId)` once per tab, then `await cdp.removeRequestRoute(id)` per id; `true` ->
       `removed.routes++`, `false` -> `alreadyGone.routes++`.
     - init scripts: `cdp.removeInitScript(id)`; `true` -> `removed.initScripts++`, `false` -> `alreadyGone.initScripts++`.
  3. Held input: `releaseAutomationInputs([...all tab keys, ...all popup keys])` (the same key list `releaseFromTestRun`
     builds today); item `"input"`.
  4. `for (const tab of this.model.state.get().tabs) this.model.automationMenuGuard.clearTab(tab.id)` (as today).
  5. Always last: `this.model.testPowerAdoption.release()` (cannot fail; the adoption is released even when every
     earlier step failed).
  6. Return the structured result. `step(item, tabId, fn)` catches, pushes `{ item, tabId?, message }`
     (`errMessage(error)`; for `"clipboard"` the fixed text `"Could not reset the page clipboard."`, because the
     clipboard-reset policy treats page-derived text as sensitive).

  When no run was open, `runRelease` still performs steps 3-5 (so a runner that calls it on an unadopted page keeps
  today's behaviour: held input released, adoption cleared) and returns `wasActive: false` with zero removals.
- [ ] New shared result type `src/shared/browser-test-run-release.ts` (shared because the renderer produces it and
  `src/test-host/` consumes it, like `shared/browser-agent-access.ts`):

  ```ts
  export interface BrowserTestRunRelease {
      version: 1;
      wasActive: boolean;
      removed: { initScripts: number; routes: number; clock: number; clipboard: number };
      alreadyGone: { initScripts: number; routes: number };
      errors: Array<{ item: "init-script" | "route" | "clock" | "clipboard" | "input"; tabId?: string; message: string }>;
  }
  export interface BrowserTestRunStatus {
      version: 1;
      active: boolean;
      recorded: { initScripts: number; routes: number; features: number };
  }
  export function isBrowserTestRunRelease(value: unknown): value is BrowserTestRunRelease { ... } // version === 1 and the fields above
  ```

  The result carries counts, tab ids and fixed error texts only: no sources, patterns, URLs or clipboard text.

### 5. Adoption and the facade (D1 intact)

- [ ] `BrowserTestPowerAdoption.grant()` is the only place that begins a run through adoption:

  ```ts
  // before
  private grant(): TestAdoptionResult {
      this.model.state.update((current) => { current.testPowerAdopted = true; });
      return "adopted";
  }
  // after
  private grant(): TestAdoptionResult {
      if (!this.model.state.get().testPowerAdopted) this.model.testRun.begin();   // a re-adoption keeps the open run
      this.model.state.update((current) => { current.testPowerAdopted = true; });
      return "adopted";
  }
  ```

  `release()` is unchanged (still the only writer of `false`); it is now called from `BrowserTestRun`. Update its doc
  comment to say so. Nothing else sets `testPowerAdopted`.
- [ ] Facade `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` (after US-2355/US-2356; only delegation):

  ```ts
  // before
  async releaseFromTestRun(): Promise<void> {
      const registrationKeys = [ ...tabs, ...popups ];
      await releaseAutomationInputs(registrationKeys);
      for (const tab of this.model.state.get().tabs) this.model.automationMenuGuard.clearTab(tab.id);
      this.model.testPowerAdoption.release();
  }
  async clearClipboardForTestRun(): Promise<void> { await this.clipboardFacade.clearClipboardForTestRun(); }
  // after
  releaseFromTestRun(): Promise<BrowserTestRunRelease> { return this.model.testRun.release(); }
  get testRunStatus(): BrowserTestRunStatus { return this.model.testRun.status(); }
  async clearClipboardForTestRun(): Promise<void> {          // alias for the clipboard part of the release
      const tabId = ...active tab, assertTabId(tabId, "clipboard"), as clearClipboardForTestRun does today;
      await this.model.pageClipboard.resetForTestRun(tabId);
  }
  ```

  Remove the `releaseAutomationInputs` import from the facade if nothing else uses it. `route()` keeps returning
  `void`. `applyStorageStateForTestRun(state)` keeps its test-power gate (via US-2356's gate) and delegates to
  `BrowserStorageState.applyForTestRun`.
- [ ] `BrowserStorageState.applyForTestRun` (`editors/browser/BrowserStorageState.ts`) registers through
  `BrowserInitScripts.add` and opens the run for a page the run itself opened:

  ```ts
  // before
  return session.addInitScript(source);
  // after
  if (this.model.state.get().openedByAgent) this.model.testRun.begin();   // an adopted page already has its run
  return this.initScripts.add(tab.id, source);                           // records the id; the runner still removes it after navigation
  ```

  (`BrowserStorageState` receives the `BrowserInitScripts` instance in its constructor; the facade passes it.)
- [ ] Descriptor rows (the facade definitions file after US-2355, `scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`):
  - `releaseFromTestRun`: `signature: "releaseFromTestRun(): Promise<{ version, wasActive, removed, alreadyGone, errors }>"`, summary "Web-app test runner: undo what this run added to the page, release held input and test access; returns what was removed.", `hidden: true`.
  - new row `testRunStatus` (`kind: "property"`, `hidden: true`, summary "Web-app test runner: whether a run is open on this page and how much it recorded; its presence tells the runner the app supports one-call release.").
  - `clearClipboardForTestRun`: summary "Web-app test runner: reset the page clipboard recorder (the clipboard part of releaseFromTestRun); kept for older runners.", still `sensitive: callSensitivePolicy("clearClipboardForTestRun")`.
  - `applyStorageStateForTestRun`: summary "...; the run records the seeding script so release removes it if the runner did not."
  - `route` help: replace "routes are page-scoped and removed at test cleanup" with "routes are page-scoped; the test runner removes the routes it added when it releases the page".
  - `addInitScript` help: append "A test run removes only the scripts it added."
  - Tier declarations (US-2356 table): `testRunStatus` "page", `releaseFromTestRun` "open" (reason in decision 6).
  - `scripts/describe-tables-check.mjs`: the allowlist entry `"BrowserClipboardFacade.clearClipboardForTestRun"` is stale after the clipboard split; drop it if the check reports it unused, and confirm the new hidden rows are accepted (`npm run describe-tables:check`).
- [ ] `src/shared/ai-vision-call-policy.ts`: no change. `clearClipboardForTestRun` stays `clipboard-reset`;
  `releaseFromTestRun` and `testRunStatus` stay unclassified because their results contain no page data (verify:
  `sensitiveKindOfPath` returns nothing for them, and the runner's `log.redactor` is not needed for the result). The
  only page-derived text in a release result is an `errMessage` from clock or route/init-script removal; the clipboard
  error text is fixed (see 4.6).

### 6. Runner: one release call, one log entry

- [ ] `src/test-host/browser-helpers.ts`, `closePagesOpenedSince`: replace the body of the `for (const pageId of sessionPages)`
  loop with `await releaseAdoptedPage(...)`.

  ```ts
  async function releaseAdoptedPage(client: McpClient, pageId: string, log: LogHostEvent, cleanupTimeout: number, testWindow: TestWindowOwner, errors: string[]): Promise<void> {
      const editor = `pages[${JSON.stringify(pageId)}].editor`;
      if (await appSupportsTestRun(client, editor, cleanupTimeout, testWindow)) {
          try {
              const result = await boundedCall(client, `${editor}.releaseFromTestRun`, [], cleanupTimeout, testWindow);
              if (!isBrowserTestRunRelease(result)) throw new Error("The app returned an unexpected test run release result.");
              log("cleanup", { action: "test-run-released", pageId, ok: result.errors.length === 0, wasActive: result.wasActive,
                  removed: result.removed, alreadyGone: result.alreadyGone, errors: result.errors });
              for (const item of result.errors) errors.push(`Could not release ${item.item} on adopted page ${pageId}: ${item.message}`);
          } catch (error) {
              const message = `Could not release test access on adopted page ${pageId}: ${errMessage(error)}`;
              errors.push(message);
              log("cleanup", { action: "test-run-released", pageId, ok: false, error: message });
          }
          return;
      }
      await legacyAdoptedPageReset(...);   // the current five steps, moved verbatim, with their current log actions
  }
  ```

  - `appSupportsTestRun`: `boundedCall(client, `${editor}.testRunStatus`, ...)`; resolves `true`; rethrows
    `EnvironmentStopError` (as the other cleanup helpers do); returns `false` only when
    `/ is not a member of [^.]+\./.test(errMessage(error))`; any other error returns `true` (the release call that
    follows reports the failure; the old sequence must never run against an app that does know the new release).
  - `legacyAdoptedPageReset`: today's loop body unchanged (clipboard, `unrouteAll`, clock, `clearInitScripts`,
    `releaseFromTestRun`), so a runner attached to an older app behaves as before, including the five log actions.
  - Remove the five "start" log lines (`clear-clipboard`, `clear-request-routes`, `uninstall-clock`, `clear-init-scripts`)
    from the new path; the single `test-run-released` entry replaces `clipboard-cleared`, `request-routes-cleared`,
    `clock-uninstalled`, `init-scripts-cleared` and `test-power-released`.
  - Import `isBrowserTestRunRelease` from `../shared/browser-test-run-release.js` (the file already imports shared modules with `.js`).
- [ ] No change to `openBrowser`'s `removeInitScript` callback (`context-operations.ts`) or to the `finally` removal;
  after US-2356 that call is `removeInitScript` on an `openedByAgent` page, which has test power, so it keeps working.
- [ ] `src/test-host/failure-bundle.ts`, `test-attempt.ts`, `test-file-run.ts`, `context-operations.ts`, `client.ts`,
  `json-lines-reporter.ts`: no change (they pass `sessionPages` through; none reads the old action names).

### 7. Documentation and agent-facing text

- [ ] Guides (check `npm run guides:check` after; keep net character count flat):
  - `assets/guides/agents/browser-request-routing.md` (~line 101): "At run cleanup, the runner calls `unrouteAll()` on adopted
    pages before releasing their test-power adoption; pages opened by `ctx.openBrowser()` close and clear routes during
    guest teardown." -> "At run cleanup, the runner removes the routes the run added to an adopted page (routes that existed before
    `ctx.usePage()` stay) and releases the adoption; pages opened by `ctx.openBrowser()` close and clear routes during guest teardown."
  - `assets/guides/agents/browser.md` (~lines 182-183): "The test runner uninstalls clocks on adopted pages before clearing their remaining init scripts" -> "The test runner uninstalls the clock a run installed on an adopted page when it releases the page; ...".
  - `assets/guides/agents/web-app-tests/browser-models-and-playwright.md` (~lines 64-66 and 178-180): "Cleanup releases adopted-page test access and resets test-owned clipboard recording, routes, fake clock, and init-script registrations" -> add "only those the run added; routes, init scripts or a clock that existed before `ctx.usePage()` are left in place"; "At run cleanup the runner clears routes on every adopted page before releasing test access" -> "removes the routes the run added".
  - `assets/guides/agents/web-app-tests/call-boundary-and-examples.md` (~lines 198 and 312): "cleanup clears its init scripts automatically" -> "cleanup removes the init scripts the run added"; "Run cleanup calls `unrouteAll()` on adopted pages before releasing adoption" -> "Run cleanup removes the routes the run added on adopted pages before releasing adoption".
  - `assets/guides/agents/web-app-tests/index.md` (~lines 135-136 and 155-156): clipboard "Adopted-page cleanup resets the recorder ..." keep, add "(only if the run armed it)"; clock "Runner cleanup does this for adopted pages before clearing their init scripts" -> "Runner cleanup uninstalls a clock the run installed on an adopted page".
  - `assets/guides/agents/web-app-tests/attached-runs-and-results.md` (~lines 92-94 and 103-104): "Cleanup clears init-script registrations and releases adoption even if its later page snapshot fails" -> "Cleanup removes the init scripts, routes, clock and clipboard isolation the run added and releases adoption ..."; "Adopted-page cleanup also resets the page clipboard recorder before clearing init scripts and releasing test access" -> "Adopted-page cleanup resets the clipboard recorder the run armed, then releases test access". Add one sentence: the `tests.log` `cleanup` entry for an adopted page is now a single `test-run-released` event listing what was removed and any per-item errors (older apps still log the five previous actions).
  - Optional one sentence in `assets/guides/agents/boards/bridge-versions-browser-automation.md` (~line 43): `releaseFromTestRun()` now returns a structured result. No version change.
  - Not edited: `browser-automation.md` line 63 and `scripting/api/page-editor-facades.md` line 94 (held input release is unchanged).
- [ ] Developer docs (the `/document` step at task or epic completion handles these; listed so the implementer knows
  the pointers): `doc/architecture/browser-editor.md` "Browser test powers" (add `BrowserTestRun`, `PageInitFeature`, run start/records, "Routes are removed when explicitly cleared or during test cleanup" -> "the routes the run added"), `doc/architecture/key-files.md` (rows near lines 444 and 452), `doc/architecture/folder-structure.md` (near lines 590 and 597).

## Concerns / Open questions (decided here, flagged for the epic owner)

1. **Runner fallback is not "when the result is not structured".** See decision 3: an old `releaseFromTestRun` has already
   dropped the adoption, so the old sequence cannot run after it. The `testRunStatus` probe fixes the order. Cost: one
   extra read per adopted page at cleanup.
2. **Storage seeding does not use `PageInitFeature`** (decision 5); it uses the same recording choke point
   (`BrowserInitScripts.add`).
3. **`begin()` from `applyStorageStateForTestRun`.** It is the only place a run opens without `adopt()`. It grants no
   power (the call is already past the test-power check), only recording, and only for `openedByAgent` pages. If the
   owner prefers a single entry point, the alternative is that the runner's `openBrowser` calls `adoptForTestRun` on
   its page (free for agent pages); that needs the run id plumbed into `openBrowser` and was judged more invasive.
4. **`ensureReady` in release.** A recorded tab that was unloaded since gets materialized (loaded) before its routes
   or scripts are removed, the same as the old clipboard/clock steps did. A closed tab is skipped.
5. **Items added while `release()` runs** are not recorded (the run closes at the start). The runner releases
   sequentially, so this only matters to a script that races the runner.
6. **Failed removals are not retried.** The record is taken before removal; the error is reported per item. The page
   close (or the next `adopt()`) is the backstop; the main process also clears everything with the guest.
7. **`clearInitScripts()` / `unrouteAll()` called by a test during the run** still remove pre-run items (explicit agent
   action, documented). Records pointing at removed items become "already gone".
8. **Error-text changes.** The clipboard feature's removal failure text changes (hidden sensitive member; the policy
   text replaces it everywhere an agent can see it). The clock texts are verbatim.
9. **Sensitivity.** `releaseFromTestRun` results are not classified sensitive: only counts, internal tab ids and
   error texts. If a reviewer wants zero page-derived text, replace `errMessage` with fixed per-item texts in step 6
   of `runRelease`; it changes nothing else.

## D1 and private pages (how this keeps the policy intact)

- `testPowerAdopted` is still written only in `BrowserTestPowerAdoption` (`grant()` true, `release()` false). `BrowserTestRun`
  calls `testPowerAdoption.release()` and never sets the flag; `begin()` only starts recording.
- `adopt()` is unchanged: private user pages are refused first with the `private-page` code; the user consent prompt
  for a user-opened page is still asked once per `(runId, pageId)`; free adoption only for agent-opened pages, runner
  windows and test instances.
- Private (Incognito/Tor) pages the user opened cannot be adopted, so no run opens on them and nothing can be recorded
  there; `testRunStatus` is tier `"page"` and refuses them; `releaseFromTestRun` on such a page only drops local input
  state and the (never set) adoption flag. Refusal texts are not touched.
- Release can only remove ids that this editor recorded (`BrowserRouteId`/init-script id, per tab, per editor), and the
  main process scopes every removal by `registrationKey` + `browserGuests.owned` (existing check in `browserTarget`),
  so a record cannot be used to touch another page.

## Acceptance criteria

- [ ] `npm run typecheck`, `npm run lint` (includes `describe-tables:check`) and `npm run guides:check` pass.
- [ ] `rg "addInitScript\(" src/renderer` finds `CdpSession.addInitScript` calls only in `BrowserInitScripts` and `PageInitFeature`.
- [ ] `rg "WeakMap" src/renderer/editors/browser/BrowserClock* src/renderer/editors/browser/BrowserClipboard*` finds none; `releaseBrowserClipboardTab` is gone.
- [ ] `rg "testPowerAdopted = " src` shows only `BrowserTestPowerAdoption.ts` (plus the state default in `browser-state.ts`).
- [ ] Live check, user-opened page adopted with `ctx.usePage()` (consent given): a route, an init script and (D2) clock registered
  by the user/another script BEFORE adoption survive the cleanup; the route, init script, clock and clipboard recorder added
  by the test are gone; adoption is released; held keys/buttons/forced hover are released.
- [ ] Live check: a test route with `times: 1` that expired and a route removed with `unroute(pattern)` during the test
  are reported as `alreadyGone`, not as errors.
- [ ] Live check: a second `ctx.usePage()` on the same page in the next test starts a fresh run (records empty, adoption asked per the
  existing policy).
- [ ] Live check: `ctx.openBrowser(url, { storageState })` still seeds, the runner still removes the script after navigation, and a
  later `releaseFromTestRun` on that page reports nothing left to remove.
- [ ] Live check: closing an inner tab mid-run drops its records (no error in the release result) and the clock/clipboard
  registration of that tab is not left in `PageInitFeature`.
- [ ] A runner pointed at an older app (`--attach`, app without `testRunStatus`) still resets an adopted page with the five old steps and logs the old actions; against the new app the `tests.log` cleanup entry for an adopted page is one `test-run-released` event.
- [ ] `releaseFromTestRun` result and the `tests.log` entry contain no clipboard text, route patterns, script sources or URLs.
- [ ] Guides updated as listed; `window.persephone` and `BOARD_BRIDGE_VERSION` unchanged by this task.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/browser/BrowserTestRun.ts` | New: run owner, records, `release()`, `status()` |
| `src/renderer/editors/browser/PageInitFeature.ts` | New: install/remove/tab-drop helper for clock and clipboard |
| `src/shared/browser-test-run-release.ts` | New: release/status result types and `isBrowserTestRunRelease` |
| `src/renderer/editors/browser/BrowserEditor.ts` | `testRun`, `pageClock`, `pageClipboard`, `onTabReleased`; clipboard hook line removed from `releaseTab` |
| `src/renderer/editors/browser/BrowserTestPowerAdoption.ts` | `grant()` begins the run; `release()` doc comment |
| `src/renderer/editors/browser/BrowserClock.ts` (model half after US-2355) | Use `PageInitFeature`; drop module `WeakMap` |
| `src/renderer/editors/browser/BrowserClipboardFacade.ts` (model half after US-2355) | Use `PageInitFeature`; drop module `WeakMap` and `releaseBrowserClipboardTab`; `resetForTestRun` |
| `src/renderer/editors/browser/BrowserStorageState.ts` | Seeding script through `BrowserInitScripts.add`; `begin()` for agent-opened pages |
| `src/renderer/editors/browser/BrowserRequestRoutes.ts` | `add` returns the id and records it |
| `BrowserInitScripts` (from US-2355) | add/remove/clear record into `testRun` |
| `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` | `releaseFromTestRun` / `testRunStatus` / `clearClipboardForTestRun` delegate; remove inline release code |
| `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts` (after US-2355) | Hidden rows and help text; tiers for the new members |
| `src/renderer/scripting/api-wrapper/browser/` clock/clipboard script halves (after US-2355) | Fetch `model.pageClock` / `model.pageClipboard` |
| `src/renderer/automation/CdpSession.ts` | `addRequestRoute` returns the id; `removeRequestRoute(id)` |
| `src/ipc/browser-ipc.ts` | `BrowserRouteId`; `id` on the removal request |
| `src/main/cdp/cdp-request-routes.ts` | Route ids; remove by id; return counts |
| `src/main/cdp/cdp-browser-test-methods.ts` | Return values of `addRequestRoute` / `removeRequestRoutes` |
| `src/test-host/browser-helpers.ts` | `releaseAdoptedPage`, probe, legacy fallback, one log entry |
| `scripts/describe-tables-check.mjs` | Stale allowlist entry after the clipboard split (if reported) |
| `assets/guides/agents/browser-request-routing.md`, `browser.md` | Cleanup wording |
| `assets/guides/agents/web-app-tests/{browser-models-and-playwright,call-boundary-and-examples,index,attached-runs-and-results}.md` | Cleanup wording; one `tests.log` sentence |
| `assets/guides/agents/boards/bridge-versions-browser-automation.md` | Optional one sentence (no version) |
| `doc/architecture/{browser-editor,key-files,folder-structure}.md` | Pointers (at `/document`) |

### Files that need no change

`src/renderer/editors/browser/agent-access.ts` and `src/shared/browser-agent-access.ts` (predicates unchanged);
`BrowserTestAdoptionConsent.ts`; `BrowserAutomationMenuGuard.ts` (called, not edited); `src/main/cdp/cdp-init-scripts.ts` (ids and
removal by id exist); `src/ipc/main/cdp-handlers.ts` (forwards return values); `src/shared/ai-vision-call-policy.ts`
(`clearClipboardForTestRun` already `clipboard-reset`; nothing new is sensitive);
`src/renderer/api/types/browser-editor.d.ts` and `assets/editor-types/browser-editor.d.ts` (the runner members are
hidden and not declared); `src/test-host/context-operations.ts`, `client.ts`, `failure-bundle.ts`, `test-attempt.ts`,
`test-file-run.ts`, `json-lines-reporter.ts`, `test-log.ts`; `BrowserDownloadCapture.ts`; `PageWrapper.ts`;
`BrowserPopupModel.ts` (still releases its own popup input); `assets/guides/agents/browser-automation.md` and
`scripting/api/page-editor-facades.md` (held-input wording stays true).

## Re-sync checklist (for the epic owner, before implementation)

1. US-2355 (landed; names below replace the placeholders above):
   - Clock model half: `BrowserPageClock` in `src/renderer/editors/browser/BrowserPageClock.ts` (module `registries`
     WeakMap, `install(tabId, initialTime)`, `fastForward(tabId, ms)`, `uninstall(tabId)`). Read "`BrowserClockModel`" /
     "`BrowserClock.ts`" above as this class and file. Its script half is
     `src/renderer/scripting/api-wrapper/browser/BrowserClockFacade.ts` (kind `"BrowserClock"`).
   - Clipboard model half: `BrowserClipboardRecorder` in `src/renderer/editors/browser/BrowserClipboardRecorder.ts`
     (module `registrations` WeakMap, `arm`/`read`/`write`/`reset(tabId)`, exported `releaseBrowserClipboardTab`,
     imported by `BrowserEditor.ts`). Read "`BrowserClipboardModel`" / "`BrowserClipboardFacade.ts` (model half)" above as
     this class and file; `resetForTestRun(tabId)` replaces `reset(tabId)`. Its script half is
     `src/renderer/scripting/api-wrapper/browser/BrowserClipboardFacade.ts`.
   - Both model halves are created per facade access today (`new BrowserPageClock(model)`); this task makes them the
     editor fields `pageClock` / `pageClipboard` and the script halves read those fields.
   - `BrowserInitScripts` (`src/renderer/editors/browser/BrowserInitScripts.ts`) keeps its US-2355 signatures
     `add(source, options?: { tabId })`, `remove(id, options?)`, `clear(options?)`; it resolves the tab itself
     (`target.resolveTabOption`). Recording goes inside these methods after the CDP call succeeds, using the resolved
     tab id. `BrowserStorageState.applyForTestRun` calls `initScripts.add(source, { tabId: tab.id })`.
   - `BrowserRequestRoutes` and `BrowserStorageState` did not move (`src/renderer/editors/browser/`).
   - The facade definitions file is `src/renderer/scripting/api-wrapper/browser/browser-editor-facade-definitions.ts`;
     `scripts/describe-tables-check.mjs` now discovers described classes in `scripting/api-wrapper/browser/`
     (no `EXTRA_DESCRIBED_CLASSES` list any more).
   - Model-side code never imports `scripting/`.
2. US-2356 (landed):
   - Every row of `BROWSER_EDITOR_MEMBERS` carries a required `tier` (`as const satisfies readonly IBrowserAiMember[]`,
     `scripting/api-wrapper/browser/browser-member-tier.ts`); a facade member whose row is not `"open"` calls
     `this.requireTier("<own name>")` in the slot of its check, and an `"open"` member must not call it
     (`scripts/describe-tables-check.mjs` `checkBrowserTiers` enforces both). So the new hidden row is
     `{ name: "testRunStatus", kind: "property", tier: "page", hidden: true, ... }` and the getter starts with
     `this.requireTier("testRunStatus")`; `releaseFromTestRun` stays `tier: "open"` with no `requireTier` call.
   - The gate is `model.agentGate` (`editors/browser/BrowserAgentGate.ts`). `BrowserTestRun`, `PageInitFeature` and the
     model halves never call it.
   - Model collaborators take an optional trailing `recheck?: AccessRecheck` called right after their awaited
     `ensureReady`: `BrowserInitScripts.add(source, options?, recheck?)`, `BrowserRequestRoutes.add(pattern, response,
     options?, tabId?, recheck?)` / `remove(pattern?, tabId?, recheck?)`, `BrowserStorageState.capture(tabId?, recheck?)` /
     `applyForTestRun(value, recheck?)`, `BrowserPageClock.install/fastForward/uninstall(..., recheck?)`,
     `BrowserClipboardRecorder.arm/read/write/reset(..., recheck?)`. Keep these parameters: `PageInitFeature.install` and
     `remove` take the same optional `recheck` and call it after `ensureReady`; the script halves keep passing
     `() => this.requireTier("<name>")`. `BrowserTestRun.release()` passes none.
   - `clearClipboardForTestRun` on the facade keeps `this.requireTier("clearClipboardForTestRun")` before delegating to
     `this.model.pageClipboard.resetForTestRun(tabId, () => this.requireTier("clearClipboardForTestRun"))`.
   - `BOARD_BRIDGE_VERSION` is already 1.74.0 (D2). This task adds no version; the optional sentence in
     `bridge-versions-browser-automation.md` goes into the 1.74.0 text if written.
3. US-2357 (landed): `releaseAutomationInputs(registrationKeys)` keeps its name and module (`src/renderer/automation/input.ts`);
   it releases keys, buttons and forced `:hover` through `inputRouteState.release`. `BrowserTestRun` imports it from
   there. (Known pre-existing bug US-2360: the forced `:hover` survives this release; not in this task.)
4. Re-run the greps in "Background" (`addInitScript(`, `testPowerAdopted`, the five cleanup action names) on the landed code.
