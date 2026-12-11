# US-2394: One tab-released event and a per-tab page-remote record

**Epic:** [EPIC-247: Browser editor collaborators](../../epics/EPIC-247.md) (runs after US-2393; both edit the controller's tab release and `BrowserPageRemote`)
**Finding:** BRW-4 in [04-browser.md](../../reviews/refactoring-2026-12/04-browser.md) (B3 / `probedGenerations` was already fixed by EPIC-233)
**Guardrails served:** 11 (resources register with the scope that owns them; no step added to a hand-kept teardown list), 8 (one named owner per rule), 3 (god files only shrink: `BrowserEditor.ts` 577 lines, `BrowserPageRemote.ts` 672 lines must both end smaller), 1 (reuse `Subscription`, no new protocol code).

## Goal

`BrowserEditor` emits one `tabReleased` event (`Subscription<string>`); every collaborator with per-tab state subscribes in
its own constructor, so `releaseTab` and `dispose()` stop naming collaborators for tab work. `BrowserPopupModel` alone
releases popup input. `BrowserPageRemote` keeps one `Map<tabId, PageRemoteTabState>` record that is deleted on release.

## Background (verified against the code)

**Today's `releaseTab` (`BrowserEditor.ts`, `releaseTab = (internalTabId) => {...}`)**, in this exact order, all synchronous:

1. `releaseAutomationInputs([guest.key(tab), ...popups with popup.openerId === tab])` (fire-and-forget).
2. `tabReleaseHandlers` in registration order: `BrowserTestRun` (`tabs.delete`), then the clock `PageInitFeature`, then the
   clipboard `PageInitFeature` (constructed in that order: `testRun`, `pageClock`, `pageClipboard`). `dropTab` starts an async best-effort CDP removal.
3. `automationMenuGuard.clearTab(tab)`.
4. `popups.releaseTab(tab)`: `releasedTabs.add`, a second `releaseAutomationInputs` for popups with `rootTabId === tab`, `dropForTab`, `guest.closeOwnedPopups`.
5. `webview.clearPendingLoad(tab)`.
6. `siteExtensions.onTabReleased(tab)` (`clear` = cancel action document, drop choices, `pageRemote.notifyChanged()` if a marker or document existed; `temporary.forgetTab`).
7. `translation.onTabReleased(tab)` (stop the page controller, dispose tab-view subscriptions, delete the controller).
8. `pageRemote.onTabReleased(tab)` (`clear`, `invalidateBinding` if active, then the per-tab deletes).

**Callers.** Only `BrowserTabsModel.closeTab`, `closeOtherTabs`, `closeTabsBelow` call `model.releaseTab`; each calls
`removeMaterialized(id)` (drops the materialized flag, resolves `webview.clearLoadedWaiters`) immediately before, and removes the
tab from `state.tabs` synchronously right after. So every collaborator sees the tab still in `state.tabs` during release, and
the guest goes later, when the view is disposed (`BrowserWebviewItemView` `own(() => webview.detach(...))`).

**Today's `dispose()`**: computes the registration keys of all tabs and popups, **awaits** `releaseAutomationInputs`, then
`automationMenuGuard.dispose()`, `popups.dispose()` (releases popup inputs a second time, per-tab `dropForTab` + `closeOwnedPopups`),
`webview.dispose()` (detaches every guest, which calls `siteExtensions.onTabReleased` and `translation.onTabReleased` again, then
`pageRemote.clearViewLifecycle()`), `translation.dispose()`, `siteExtensions.dispose()`, `pageRemote.dispose()` (calls
`clearViewLifecycle()` again), `tabs.dispose()` + `bookmarks.dispose()` (awaited), `tor.dispose()`, `network.dispose()`, `super.dispose()`.

**Two popup rules (verified).** `BrowserPopupModel` stores `rootTabId` from the event's `internalTabId` and only accepts a popup
when `validOpener(openerId, rootTabId)`: `openerId === rootTabId` **or** the opener is a popup of the same root. So the set
`{popup.openerId === tab}` is a strict subset of `{popup.rootTabId === tab}` (popups opened by popups have `openerId` = a popup id).
`rootTabId` is the correct rule; the `BrowserEditor` copy is the narrower duplicate.

**Detach without release (BrowserWebviewModel.detach).** `BrowserWebviewItemView.onMount` registers `own(() => webview.detach(tabId, webview))`,
so a detach happens on every view disposal: (a) a closed tab (release already ran; detach repeats the two calls), (b) a tab that lives
but loses its view: `state.networkError` empties `pageManager` ids (`BrowserEditorView.syncShell`), `applyRestoreData` calls
`tabs.resetMaterialized` (un-materializes every non-active tab), the editor view is disposed while the editor survives, and
(c) `BrowserEditor.dispose` via `webview.dispose()`. EPIC-158 US-1899 recorded the rule: release runs only on tab removal; a view
detach keeps exactly its two effects (site-extension clear, translation end) because the full union "would drop an agent's `.app`
binding on a mere unmount". That rule stays.

**`BrowserPageRemote` per-tab state (verified).** Ten structures keyed by tab: `registrations`, `registeredTabs`, `generations`,
`warnedShapes` (`tab:gen` keys), `probedGenerations` (`tab:gen`), `activeProbes` (`tab:gen`), `lateProbeTimes`, `lateProbeTimers`,
`pendingShapeComparisons`, `liveModelAtLoadStart`. `onTabReleased` clears eight (not `warnedShapes`, `activeProbes`); `clearViewLifecycle`
clears three Maps/timers; `dispose` clears `registrations`, `generations`, `registeredTabs` and calls `clearViewLifecycle`. Late events for an
already-released tab can recreate a `generations` entry (`clear` -> `generations.set`) that nothing removes.

**Other per-tab collaborator state (verified, what each holds and whether it is released today).**

| Collaborator | Per-tab state | Released at tab close today? | Action here |
|---|---|---|---|
| `BrowserAutomationMenuGuard` | `requests` map + timers | yes, by hand in `releaseTab` | subscribe (`clearTab`) |
| `BrowserPopupModel` | `popups`, `releasedTabs` (tab ids, never pruned, bounded by tabs ever closed) | yes, by hand | subscribe; `releasedTabs` stays (it must outlive the tab to refuse late `popup-opened` events) |
| `BrowserTabsModel` | `materialized`, loaded waiters (via `removeMaterialized`) | yes, by hand at three call sites | subscribe; call sites lose the line. `faviconCache` is keyed by origin, not tab: no change |
| `BrowserWebviewModel` | `pendingLoads` (released in `releaseTab`), `webviewRefs`/`detachGuest`/`registeredGuests`/`readiness` (released by `detach`) | partly by hand | subscribe `pendingLoads`; detach stays the guest owner |
| `BrowserSiteExtensionController` | `actionDocuments`, `injectedSiteExtensions`, `actionChoices`, `temporary` per-tab record (released); **`siteDocuments`, `dismissedExtensionPrompts`, trust prompts in `state` (leak: never removed per tab)** | partial | subscribe; add the three missing deletes |
| `BrowserTranslationController` | `pageControllers`, `tabViewSubscriptions` (released); **`state[tabId]`, `generations`, `scopes`, `operations` (leak), and an in-flight `activate` is not cancelled** (it keeps `isCurrent` true and `pageController(tabId)` recreates a controller for the closed tab) | partial | subscribe; call `invalidate` and delete the leftovers |
| `BrowserPromptsModel` | `permissionPrompts` (with `internalTabId`), `localResolvers`, `blockedPopupTabId` (**leak: only cleared on navigation start**) | no | subscribe (`clearTab`) |
| `BrowserBookmarksModel` | `trackedImagesRef` (**leak: never removed per tab**) | no | subscribe (`delete`) |
| `BrowserFindModel` | none per tab (single find state, reset on `switchTab`) | n/a | none |
| `BrowserSitePermissionsModel` | one dialog state with `sourceTabId` | n/a | none (single dialog, not a per-tab store) |
| `BrowserTargetModel` | none (`CdpSession` is created per call; main frees sessions when the guest unregisters) | n/a | none |
| `BrowserGuestChannel` | none (stateless IPC wrapper) | n/a | none |
| `BrowserTestRun`, `PageInitFeature` (clock, clipboard) | `tabs` / `ids` | yes via `onTabReleased(handler)` | switch to `tabReleased.subscribe` |

## Design

**Event type: `Subscription<string>`** (`src/renderer/core/state/events.ts`), not the existing handler `Set`. Reasons: it is the
project's existing event primitive (guardrail 1), dispatch is FIFO over a snapshot (so subscription order is a defined order), and
`ListenerList.dispatchSync` isolates a throwing listener (the current `for (const handler of set) handler(id)` loop lets one throw skip every later collaborator).
`BrowserEditor` exposes `readonly tabReleased = new Subscription<string>()` and disposes it with `own`. Collaborators ignore the returned
unsubscribe function: they live exactly as long as the editor, and the emitter dies with it. `BrowserEditor.onTabReleased(handler)` is deleted; its two call sites move to `tabReleased.subscribe`.

**A second event for the guest: `BrowserWebviewModel.guestDetached` (`Subscription<string>`)**, owned by the model that owns the guest. `detach`
sends it in place of the two hand-written calls. `BrowserSiteExtensionController` and `BrowserTranslationController` subscribe to it in their
constructors for exactly today's two effects (site-extension `clear` + `temporary.forgetTab`; translation end). Their `tabReleased` handler does the same
effects plus the tab-only deletes (the leaks above). No collaborator is called by hand from two places, and a mere unmount still keeps the agent's `.app` binding (`pageRemote` does not subscribe to `guestDetached`).

**Teardown order, stated.** Two ordering constraints (EPIC-247 invariant 4):

- (A) `releaseAutomationInputs` for the tab's guest and its popups runs before the guest goes. It runs inside `tabReleased` (first non-trivial subscriber,
  `BrowserPopupModel`), synchronously, before `BrowserTabsModel` removes the tab from `state.tabs` and before the view is disposed (the only place `detach`/`guest.unregister` happen for a closed tab). On `dispose()` the release is
  awaited (`popups.inputsReleased()`) before `webview.dispose()`, as today.
- (B) Site extensions cancel before the page remote clears (`siteExtensions` subscribes before `pageRemote`).

**Subscription order = constructor order in `BrowserEditor`.** After this task the constructor creates collaborators in this order, and subscribers run in it:

| # | Subscriber (event) | Constructed at |
|---|---|---|
| 1 | `automationMenuGuard.clearTab` | first statement after `super` (moved out of the field initializer) |
| 2 | `popups` release: inputs (tab guest + `rootTabId` popups), `dropForTab`, `closeOwnedPopups` | existing 3rd |
| 3 | `tabs.removeMaterialized` | existing 4th |
| 4 | `bookmarks.trackedImagesRef.delete` | existing 5th |
| 5 | `webview.pendingLoads.delete` | existing 8th |
| 6 | `prompts.clearTab` | existing 10th |
| 7 | `siteExtensions.onTabReleased` | moved **before** `translation` (swap two lines) |
| 8 | `translation.onTabReleased` | |
| 9 | `pageRemote.onTabReleased` | existing |
| 10 | `testRun` (`tabs.delete`), clock `dropTab`, clipboard `dropTab` | existing last three |

Compared with today: the order of {inputs, menu guard, popups, pendingLoad, siteExtensions, translation, pageRemote} is reproduced (inputs now live
in step 2 next to the popup release, adjacent to and just after the guard clear, which has no input dependency). The only reordering is `testRun`, clock and clipboard,
which move from first to last; they touch only their own maps and `target.ensureReady`, which never reads state released by steps 1-9 (`popups.has(tabId)` is false for an inner tab id before and after `dropForTab`). A comment block above the constructor sequence states (A) and (B) and says a new subscriber is placed by those two rules; the code does not otherwise depend on order.

## Implementation plan

### 1. `BrowserEditor`: the event, the single emit, dispose

File `src/renderer/editors/browser/BrowserEditor.ts`.

- [x] Import `Subscription` next to `globalKeyDown` (`../../core/state/events`); delete `import { releaseAutomationInputs }`.
- [x] Replace the field and method:

```ts
// before
private readonly tabReleaseHandlers = new Set<(tabId: string) => void>();
readonly automationMenuGuard = new BrowserAutomationMenuGuard();
...
this.own(() => this.tabReleaseHandlers.clear());
...
onTabReleased(handler: (tabId: string) => void): void { this.tabReleaseHandlers.add(handler); }
releaseTab = (internalTabId: string): void => {
    const registrationKeys = [ ...];
    void releaseAutomationInputs(registrationKeys).catch((): undefined => undefined);
    for (const handler of this.tabReleaseHandlers) handler(internalTabId);
    this.automationMenuGuard.clearTab(internalTabId);
    this.popups.releaseTab(internalTabId);
    this.webview.clearPendingLoad(internalTabId);
    this.siteExtensions.onTabReleased(internalTabId);
    this.translation.onTabReleased(internalTabId);
    this.pageRemote.onTabReleased(internalTabId);
};

// after
/** "This inner tab is being released" (tab closed, or the editor is disposing). Runs before the tab leaves `state.tabs` and before its guest goes. Subscribers run in constructor order; see the ordering note in the constructor. Handlers must not assume the tab is the last one. */
readonly tabReleased = new Subscription<string>();
readonly automationMenuGuard: BrowserAutomationMenuGuard;     // assigned in the constructor
...
this.own(() => this.tabReleased.dispose());
...
releaseTab = (internalTabId: string): void => this.tabReleased.send(internalTabId);
```

- [x] Constructor: first statement after `super(state)`: `this.automationMenuGuard = new BrowserAutomationMenuGuard(this);` (it subscribes; `tabReleased` is a field initializer and exists by then). Swap the construction of `siteExtensions` before `translation` (current lines `this.translation = ...; this.siteExtensions = ...`). Add above the collaborator constructions:

```ts
// Tab release order (subscribers run in the order constructed below). Two rules only:
//  A. automation input release (BrowserPopupModel) runs before the guest goes (it sits before every guest-touching subscriber);
//  B. siteExtensions is constructed before pageRemote, so extensions cancel before the page model clears.
// Everything else is independent. A new per-tab collaborator subscribes in its own constructor.
```

- [x] Add `this.own(() => this.automationMenuGuard.dispose());` after the guard is created; delete `this.automationMenuGuard.dispose()` from `dispose()`.
- [x] `dispose()`:

```ts
// before
const registrationKeys = [ ...tabs, ...popups ];
await releaseAutomationInputs(registrationKeys).catch((): undefined => undefined);
this.automationMenuGuard.dispose();
this.popups.dispose();
this.webview.dispose();
...
// after
for (const tab of this.state.get().tabs) this.tabReleased.send(tab.id);
await this.popups.inputsReleased();      // inputs released before any guest goes (invariant 4)
this.popups.dispose();
this.webview.dispose();
...
```

The rest of `dispose()` (webview, translation, siteExtensions, pageRemote, tabs, bookmarks, tor, network, `super`) is the editor-lifetime
disposal of each collaborator and keeps its order; those calls are not tab work and stay (`tabs.dispose`/`bookmarks.dispose` are awaited, so they cannot move into the synchronous `own` store). The `s = this.state.get()` read stays where it is.

### 2. `BrowserAutomationMenuGuard`

File `src/renderer/editors/browser/BrowserAutomationMenuGuard.ts`.

- [x] Add `constructor(model: BrowserEditor) { model.tabReleased.subscribe((tabId) => this.clearTab(tabId)); }` with `import type { BrowserEditor } from "./BrowserEditor";`. (Only construction site is `BrowserEditor.ts`.)

### 3. `BrowserPopupModel` is the only owner of popup input release

File `src/renderer/editors/browser/BrowserPopupModel.ts`.

- [x] One private helper holds the three `releaseAutomationInputs` call sites (popup-closed, release, dispose) and tracks them so `dispose` can await:

```ts
private readonly pendingInputReleases = new Set<Promise<void>>();
private releaseInputs(keys: string[]): void {
    if (!keys.length) return;
    const release = releaseAutomationInputs(keys).catch((): undefined => undefined).finally(() => this.pendingInputReleases.delete(release));
    this.pendingInputReleases.add(release);
}
async inputsReleased(): Promise<void> { await Promise.all([...this.pendingInputReleases]); }
```
  (write it so `release` is declared before use in `finally`; `const release: Promise<void> = ...` with the self-delete inside `.then(cleanup, cleanup)`).
- [x] Constructor: `model.tabReleased.subscribe((tabId) => this.releaseTab(tabId));` before the `load` loop.
- [x] `releaseTab` becomes private and covers the tab guest too, with the single rule `rootTabId`:

```ts
// before (BrowserPopupModel)                       // and in BrowserEditor: tab guest key + popups with openerId === tab
releaseTab(tabId) { this.releasedTabs.add(tabId);
    void releaseAutomationInputs([...this.popups.values()].filter(p => p.rootTabId === tabId).map(p => key(p.id))).catch(...);
    this.dropForTab(tabId); void guest.closeOwnedPopups(key(tabId)).catch(...); }
// after
private releaseTab(tabId: string): void {
    this.releasedTabs.add(tabId);
    this.releaseInputs([this.model.guest.key(tabId), ...[...this.popups.values()]
        .filter((popup) => popup.rootTabId === tabId).map((popup) => this.model.guest.key(popup.id))]);
    this.dropForTab(tabId);
    void this.model.guest.closeOwnedPopups(this.model.guest.key(tabId)).catch((): void => undefined);
}
```
- [x] `dispose()`: `this.disposed = true; this.unsubscribe(); this.popups.clear();` (the per-tab input release, `dropForTab` and `closeOwnedPopups` loop is gone: `BrowserEditor.dispose` emitted `tabReleased` for every live tab first). Update the `popup-closed` branch to `this.releaseInputs([this.model.guest.key(popup.id)])`.

### 4. `BrowserTabsModel`

File `src/renderer/editors/browser/BrowserTabsModel.ts`.

- [x] Constructor: `model.tabReleased.subscribe((tabId) => this.removeMaterialized(tabId));`.
- [x] Delete the `this.removeMaterialized(...)` lines directly before `this.model.releaseTab(...)` in `closeTab`, `closeOtherTabs` (inside the loop), `closeTabsBelow` (inside the loop). `dispose` keeps its own loop (the emit already ran; the loop is idempotent and clears `materialized`).

### 5. `BrowserBookmarksModel`, `BrowserPromptsModel`

- [x] `BrowserBookmarksModel` constructor: `this.subscriptions.add(...)` is for its own store; use `model.tabReleased.subscribe((tabId) => { this.trackedImagesRef.delete(tabId); });`.
- [x] `BrowserPromptsModel` constructor body (`constructor(private readonly model: BrowserEditor) {}`): `model.tabReleased.subscribe((tabId) => this.clearTab(tabId));`. `clearTab` already drops the tab's prompts and `localResolvers` and resets `blockedPopupCount` when `blockedPopupTabId` is the tab. (A pending board-scheme prompt dropped on tab close is documented as "not called when the prompt is dropped".)

### 6. `BrowserWebviewModel`: `guestDetached`, own `pendingLoads`

File `src/renderer/editors/browser/BrowserWebviewModel.ts`.

```ts
// before
detach(...) { ... this.model.siteExtensions.onTabReleased(tabId); this.model.translation.onTabReleased(tabId); this.readiness.release(tabId); ... }
clearPendingLoad(tabId: string): void { this.pendingLoads.delete(tabId); }
dispose = () => { ...; for (...) this.detach(...); this.model.pageRemote.clearViewLifecycle(); };
constructor(model: BrowserEditor) { this.model = model; }
// after
/** Fired after a guest is removed from a tab (tab closed, view unmounted, editor disposed). Not "tab released": the tab may live on. */
readonly guestDetached = new Subscription<string>();
detach(...) { ...; this.guestDetached.send(tabId); this.readiness.release(tabId); ... }   // clearPendingLoad deleted
dispose = () => { ...; for (...) this.detach(...); this.guestDetached.dispose(); };
constructor(model: BrowserEditor) { this.model = model; model.tabReleased.subscribe((tabId) => { this.pendingLoads.delete(tabId); }); }
```
- [x] Add `import { Subscription } from "../../core/state/events"` (extend the existing `browserUrlChanged` import). Delete `clearPendingLoad` and the `clearViewLifecycle` call. The `send` stays between `registeredGuests` and `readiness.release`, the same position as the two calls it replaces (no listener reads `readiness`).

### 7. `BrowserSiteExtensionController` (apply on top of US-2393's version)

- [x] Constructor: `model.webview.guestDetached.subscribe((tabId) => this.releaseGuest(tabId));` and `model.tabReleased.subscribe((tabId) => this.onTabReleased(tabId));` (`webview` is constructed before `siteExtensions`, and the swap in step 1 keeps `siteExtensions` before `pageRemote`).
- [x] `releaseGuest(tabId)` = today's body (`clear(tabId); temporary.forgetTab(tabId);`). `onTabReleased(tabId)` = `releaseGuest` plus the missing per-tab deletes:

```ts
private onTabReleased(tabId: string): void {
    this.releaseGuest(tabId);
    this.siteDocuments.delete(tabId);
    for (const key of this.dismissedExtensionPrompts) if (key.startsWith(`${tabId}:`)) this.dismissedExtensionPrompts.delete(key);
    this.clearTrustPrompt(tabId);
}
```
  `documentId(tabId)` then answers `0` for the released tab, so any in-flight injection (`this.documentId(tabId) !== documentId`) reads as not current, which is the safe answer. Make `onTabReleased` private; no outside caller remains (`BrowserEditor`, `BrowserWebviewModel` no longer call it). If US-2393 renamed or split `clear`/`forgetTab`, keep one release method and one detach method with the same split.

### 8. `BrowserTranslationController`

- [x] Constructor: `editor.webview.guestDetached.subscribe((tabId) => this.releaseGuest(tabId));` and `editor.tabReleased.subscribe((tabId) => this.onTabReleased(tabId));`.
- [x] Split today's `onTabReleased` body into `private releaseGuest(tabId)` (unchanged lines: stop controller, dispose tab-view subscriptions, delete controller). New release adds the leftovers:

```ts
private onTabReleased(tabId: string): void {
    this.invalidate(tabId);            // cancels in-flight operation + provider scope, bumps generation
    this.releaseGuest(tabId);
    this.generations.delete(tabId);    // an in-flight activate() sees isCurrent() === false and stops
    this.state.update((states) => { delete states[tabId]; });
}
```
  Verify `TOneState.update` accepts `delete` on its draft (it already assigns `states[tabId] = ...`); if the draft is a plain mutable copy this works, otherwise use `{ ...rest }` replace via `state.set`.

### 9. `BrowserPageRemote`: one per-tab record

New file `src/renderer/editors/browser/BrowserPageRemoteTabState.ts`:

```ts
import type { BrowserAiVisionRegistration } from "./BrowserPageRemote";

/** Everything `BrowserPageRemote` keeps for one inner tab; deleted from the map on release. */
export class PageRemoteTabState {
    registration: BrowserAiVisionRegistration | undefined;
    /** True once a model registered in this tab; survives `clear` (what `hasRegisteredTab` reports). */
    everRegistered = false;
    /** Document generation: bumped by every `clear`, starts at 0, survives `clear`. */
    generation = 0;
    /** The (only ever current) generation already probed / already warned about an oversized shape. */
    probedGeneration: number | undefined;
    warnedGeneration: number | undefined;
    activeProbe: { generation: number; promise: Promise<void> } | undefined;
    lateProbeTime: number | undefined;
    lateProbeTimer: ReturnType<typeof setTimeout> | undefined;
    pendingShapeComparison: { generation: number; shape: string } | undefined;
    liveModelAtLoadStart: boolean | undefined;

    dispose(): void {
        if (this.lateProbeTimer) clearTimeout(this.lateProbeTimer);
        this.lateProbeTimer = undefined;
    }
}
```

Why single numbers equal the old `tab:gen` sets: every read, add and delete of `probedGenerations`, `warnedShapes`, `activeProbes` uses the tab's **current** generation (`documentGeneration`) and generations only increase, so an entry for an older generation can never be queried again. `activeProbe`'s completion callback keeps identity compare (`state.activeProbe?.promise === active`), so a stale probe cannot delete a newer one.

In `BrowserPageRemote.ts`:

- [x] Replace the ten fields with `private readonly states = new Map<string, PageRemoteTabState>();` and a helper:

```ts
/** The tab's record; created on first write, only for a tab still in `state.tabs` (a late event for a released tab must not recreate it). */
private tabState(tabId: string): PageRemoteTabState | undefined {
    let state = this.states.get(tabId);
    if (!state && this.model.state.get().tabs.some((tab) => tab.id === tabId)) { state = new PageRemoteTabState(); this.states.set(tabId, state); }
    return state;
}
```
  `notifyTimes`, `token`, `bindingVersion`, `disposed` stay (editor-wide).
- [x] Rewrite the accessors on the record, semantics unchanged:
  - `getRegistration` -> `this.states.get(tabId)?.registration`; `hasRegisteredTab` -> `this.states.get(tabId)?.everRegistered === true`.
  - `documentGeneration` -> `tab not in state.tabs ? undefined : (this.states.get(tabId)?.generation ?? 0)` (undefined for a tab not in state; generation survives `clear`).
  - `set` -> `const state = this.tabState(tabId); if (!state) return false;` after the existing `disposed`/generation check; assign `state.registration = {...}; state.everRegistered = true;`.
  - `clear` -> `const state = this.tabState(tabId); if (!state) return; state.generation++; if (state.registration) { state.registration = undefined; this.notifyChanged(); }`.
  - `clearAll` -> `for (const [tabId, state] of this.states) if (state.registration) this.clear(tabId);` (drops the trailing `registrations.clear()`).
  - `mayHaveRegistration` / `waitForRegistration` -> `this.states.get(tabId)?.activeProbe` with `activeProbe.generation === generation`.
  - `onNavigation` -> after `clear`, `state.pendingShapeComparison = undefined; state.liveModelAtLoadStart = undefined` via `this.states.get(tabId)`. `onInPageNavigation`: `this.states.get(tabId)?.liveModelAtLoadStart === true`. `onLoadStart`: `const s = this.tabState(tabId); if (s) s.liveModelAtLoadStart = !!s.registration;`.
  - `resetForSiteExtensionReload`: `state.lateProbeTime = undefined; if (state.probedGeneration === generation) state.probedGeneration = undefined;`. `probeAfterSiteExtensionInjection`: same probed reset, then `void this.probe(tabId)`.
  - `probe`: `if (state.probedGeneration === generation) return Promise.resolve(); state.probedGeneration = generation;` and the `activeProbe` assignment/cleanup on the record. `probeGeneration` warning: `if (state.warnedGeneration !== generation) { state.warnedGeneration = generation; console.warn(...) }`. `settleShapeComparison`, `reprobe`, `scheduleLateProbe` read/write the record fields (`lateProbeTime`, `lateProbeTimer`, `pendingShapeComparison`).
  - **US-2393's `resetPageModel(tabId)`** (= `clear(tabId)` then `resetForSiteExtensionReload(tabId)`): if it already exists, it keeps that body; if not, do not add it here (US-2393 owns it). `resetForSiteExtensionReload` stays public for it. Order matters: `clear` first (generation bump), then reset (acts on the new generation), as today.
- [x] Subscribe in the constructor: `model.tabReleased.subscribe((tabId) => this.onTabReleased(tabId));` (keep `constructor(private readonly model: BrowserEditor)`). New release (still public-free, private):

```ts
private onTabReleased(tabId: string): void {
    this.clear(tabId);                                            // notify once, as today
    if (this.model.state.get().activeTabId === tabId) this.invalidateBinding();
    // The tab leaves state.tabs in the same tick (BrowserTabsModel); ids are never reused.
    this.states.get(tabId)?.dispose();
    this.states.delete(tabId);
}
```
- [x] Delete `clearViewLifecycle`. `dispose()`:

```ts
dispose(): void {
    this.disposed = true;
    for (const state of this.states.values()) state.dispose();
    this.states.clear();
    this.changed.dispose();
}
```
  (the old "bump generations, then clear them" loop was dead code).
- [x] Line count: `BrowserPageRemote.ts` must end under 672 lines (target about 640); if it does not, report instead of adding code.

### 10. `PageInitFeature`, `BrowserTestRun`

- [x] `PageInitFeature` constructor: `model.onTabReleased((tabId) => this.dropTab(tabId));` -> `model.tabReleased.subscribe((tabId) => this.dropTab(tabId));`.
- [x] `BrowserTestRun` constructor: `model.onTabReleased((tabId) => { this.tabs.delete(tabId); });` -> `model.tabReleased.subscribe((tabId) => { this.tabs.delete(tabId); });`. `PageInitFeature`'s doc comment "when the tab is released" stays true.

### 11. Verify

- [x] `npm run typecheck` and `npm run lint` clean (the browser folder is in the strict list: no new `!`).
- [x] `wc -l src/renderer/editors/browser/BrowserEditor.ts src/renderer/editors/browser/BrowserPageRemote.ts` both smaller than 577 and 672; record the numbers in the task notes.
- [x] `grep -rn "onTabReleased\|clearViewLifecycle\|clearPendingLoad\|popups.releaseTab" src` finds only the private release methods and their `subscribe` lines.
- [x] Manual check in a running Persephone via MCP (no unit tests): open a browser page with three tabs, one with a site extension and one with an action document; close a tab that has a popup and a held key (`page.editor` automation) and confirm the popup closes and no input stays held; close the tab with the model-publishing page and confirm `pageRemote` registration disappears and the `.app` indicator updates; mount/unmount the view (switch to a page with `networkError`, or restore data) and confirm the agent binding stays; close the editor with tabs open and confirm no error in the console and that `released inputs` still run before the guests unregister.

## Concerns / Open questions (resolved)

1. **`Subscription<string>` or the handler set?** `Subscription<string>`. It is the existing primitive, has defined FIFO order and per-listener error isolation, and has a `dispose` the editor's `own` already needs. Keeping the `Set` would leave a second event implementation next to it.
2. **One event or two (release vs guest detached)?** Two, and they are different facts. A detach happens whenever a view is disposed (unmount, `networkError`, restore, editor dispose) while the tab lives; EPIC-158 US-1899 fixed that release must not run then. `guestDetached` is owned by `BrowserWebviewModel` (it causes it), `tabReleased` by `BrowserEditor`. Only the two collaborators bound to the guest (site extensions, translation) subscribe to the first.
3. **`releaseAutomationInputs` for the tab guest: who owns it?** `BrowserPopupModel`, the one place that already needs `guest.key(...)` for the tab and its popups, and it is subscribed second so it runs before every guest-touching subscriber. A separate "input release" subscriber would add a second owner of the same rule (guardrail 8). Its name is popup-centred; renaming it is out of scope.
4. **Dispose must still await input release.** Today `dispose()` awaits `releaseAutomationInputs` before any guest unregisters; a fire-and-forget subscriber would weaken that. `popups.inputsReleased()` keeps it, and `releaseTab` stays fire-and-forget as today.
5. **Emitting `tabReleased` for every live tab in `dispose()`.** This runs `PageInitFeature.dropTab` (best-effort CDP removal), `BrowserTestRun`, prompts, bookmarks and the rest per tab, which `dispose` skipped before. All of them already tolerate an absent target (`removeBestEffort` swallows errors; the others only touch their own maps), and the editor is going away. Accepted: one rule ("tab leaves, for any reason") beats two code paths. Observed and not changed here: `PageInitFeature.removeBestEffort` awaits `ensureReady` and then `cdp(tabId)`; because the tab is removed from `state.tabs` in the same tick, that `cdp` call throws "unknown tab" and the removal is silently skipped (harmless, the guest and its init scripts die with the tab). Not part of this task.
6. **Constructor order is the order contract.** Two rules (A, B) are written as a comment next to the constructor sequence; a test for it is not proposed (project policy: no unit tests). The only reordering versus today (`testRun`, clock, clipboard now last; `siteExtensions` constructed before `translation` to keep the current relative order) is justified above. Leak fixes (prompts, bookmarks, translation, site extension leftovers) run in the same event and are independent of the order.
7. **`rootTabId` vs `openerId`.** Verified: `rootTabId` is the superset (`validOpener` admits popups of popups). One rule, in `BrowserPopupModel`. `releasedTabs` is never pruned (tab ids bounded by tabs ever closed, a handful of short strings); it must outlive the tab to refuse late `popup-opened` events, so it stays.
8. **Is `clearViewLifecycle` still needed?** No. It is called only from `BrowserWebviewModel.dispose` and again from `BrowserPageRemote.dispose`; with the record, `PageRemoteTabState.dispose()` clears the timer and `dispose()` disposes every record. Deleted.
9. **Behaviors preserved.** `documentGeneration` is `undefined` for a tab not in `state.tabs`, `generation ?? 0` otherwise, and survives `clear`; `hasRegisteredTab` stays true after `clear` and false after release; the `clear` notification still fires once on release; `tabState` refuses to create a record for a released tab (a small leak fix: today a late `onLoadStop` can recreate a `generations` entry).
10. **Not in this task.** `BrowserTabsModel.faviconCache` (per origin, not per tab), `BrowserSitePermissionsModel` (single dialog), `BrowserTargetModel`/`BrowserGuestChannel` (stateless), moving clipboard/clock registrations into `BrowserTargetModel` (BRW-4's last bullet; EPIC-240's `PageInitFeature` already gave them one owner and one `tabReleased` hook, and the epic does not list it), `BrowserClock`/`BrowserClipboardFacade` module `WeakMap`s (already replaced by `PageInitFeature`).

## Acceptance criteria

- `BrowserEditor.releaseTab` is `this.tabReleased.send(id)`; there is no `onTabReleased(handler)`, no `tabReleaseHandlers`, no registration-key computation and no `releaseAutomationInputs` import in `BrowserEditor.ts`.
- `BrowserEditor.dispose` has no registration-key computation and no per-collaborator tab cleanup; it emits `tabReleased` for each live tab and awaits `popups.inputsReleased()` before `webview.dispose()`.
- `BrowserPopupModel` is the only file besides `BrowserTestRun.runRelease` and `board-frame-composition.ts` that calls `releaseAutomationInputs` for a browser editor, and it releases by `rootTabId` once per tab (no second pass in `dispose`).
- `BrowserWebviewModel.detach` calls no collaborator by hand; it sends `guestDetached`. No collaborator is called from two places.
- `BrowserPageRemote` has one `Map<tabId, PageRemoteTabState>`, no `clearViewLifecycle`, and no record survives a tab's release (`states.has(tabId) === false`).
- Leak fixes: after closing a tab, `siteDocuments`, `dismissedExtensionPrompts`, trust prompts, translation `state`/`generations`, prompt state and `trackedImagesRef` hold nothing for it, and an in-flight translation for it stops.
- Teardown order (A) and (B) holds: input release runs before the guest unregisters (also in `dispose`), and site extensions cancel before the page remote clears.
- Agent- and board-facing results are unchanged (EPIC-247 invariants 1-3, 8); no `window.persephone` change, so no `BOARD_BRIDGE_VERSION` bump.
- `BrowserEditor.ts` < 577 lines and `BrowserPageRemote.ts` < 672 lines; `npm run typecheck` and `npm run lint` pass.
- The manual checks in step 11 pass in a running Persephone.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/browser/BrowserEditor.ts` | `tabReleased` event, one-line `releaseTab`, guard moved to constructor, order comment, `dispose` emits per tab and awaits `popups.inputsReleased()`, `siteExtensions` constructed before `translation`; remove `onTabReleased`, handler set, key computation, import |
| `src/renderer/editors/browser/BrowserPageRemote.ts` | ten per-tab structures -> `states` map; subscribe in constructor; remove `clearViewLifecycle`; simpler `dispose` |
| `src/renderer/editors/browser/BrowserPageRemoteTabState.ts` | new: `PageRemoteTabState` record with `dispose()` |
| `src/renderer/editors/browser/BrowserPopupModel.ts` | subscribe; single `rootTabId` rule including the tab guest; `releaseInputs` + `inputsReleased`; `releaseTab` private; shorter `dispose` |
| `src/renderer/editors/browser/BrowserWebviewModel.ts` | `guestDetached` event; `pendingLoads` subscription; remove `clearPendingLoad`, hand calls and `clearViewLifecycle` call |
| `src/renderer/editors/browser/BrowserSiteExtensionController.ts` | subscribe to `guestDetached` and `tabReleased`; `releaseGuest` vs `onTabReleased` (+ per-tab leak deletes); `onTabReleased` private |
| `src/renderer/editors/browser/BrowserTranslationController.ts` | subscribe to both events; `releaseGuest` vs `onTabReleased` (invalidate, delete leftovers) |
| `src/renderer/editors/browser/BrowserAutomationMenuGuard.ts` | constructor subscribes (`clearTab`) |
| `src/renderer/editors/browser/BrowserTabsModel.ts` | subscribe `removeMaterialized`; drop the three call-site lines |
| `src/renderer/editors/browser/BrowserPromptsModel.ts` | subscribe `clearTab` |
| `src/renderer/editors/browser/BrowserBookmarksModel.ts` | subscribe: delete `trackedImagesRef[tabId]` |
| `src/renderer/editors/browser/PageInitFeature.ts`, `BrowserTestRun.ts` | `model.onTabReleased(...)` -> `model.tabReleased.subscribe(...)` |
| `doc/active-work.md`, `doc/epics/EPIC-247.md` | status updates at implementation |

## Files that need NO change

- `src/renderer/editors/browser/BrowserTargetModel.ts` (no per-tab state), `BrowserGuestChannel.ts` (stateless), `BrowserFindModel.ts`, `BrowserSitePermissionsModel.ts` (single dialog), `BrowserWebviewReadiness.ts` (released by `detach`/`removeMaterialized`).
- `src/renderer/editors/browser/BrowserWebviewItemView.ts` (still `own(() => webview.detach(...))`).
- `src/renderer/automation/input.ts`, `src/renderer/automation/input-route-state.ts` (`releaseAutomationInputs` unchanged).
- `src/renderer/core/state/events.ts` (`Subscription` is used as is), `src/shared/disposable-store.ts`.
- `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts` and the other facades (no caller of `releaseTab`/`onTabReleased`), `BrowserTestRun.runRelease` (its own `releaseAutomationInputs` is the test-run release, a different operation).
- Main process and `window.persephone` (no change, no `BOARD_BRIDGE_VERSION` bump).

## Implementation notes

- Line counts: `BrowserEditor.ts` 577 -> 566; `BrowserPageRemote.ts` 666 (not 672 as the plan stated, after US-2393) -> 665, plus a new 25-line `BrowserPageRemoteTabState.ts`. The ~640 target for `BrowserPageRemote.ts` was not reached (the per-tab accessors cost nearly what the ten maps did); no extra code was added.
- Deviations: (1) step 7 uses US-2393's shape: `onTabReleased` = `releaseGuest` + `siteDocuments.delete` + `prompts.forgetTab` (which owns the dismissal keys and trust prompt). (2) step 9 kept `resetPageModel` (clear first, then reset the late-probe time and the probed generation) on the per-tab record; `resetForSiteExtensionReload` no longer exists. (3) `BrowserPopupModel.releaseInputs` self-removes with `.then(finish, finish)` instead of `.catch().finally()`.
- Checks: `npm run typecheck` and `npm run lint` clean; the step 11 grep finds only the private release methods and their `subscribe` lines. The manual MCP check was not run.
