# EPIC-247: Browser editor collaborators

## Status

**Status:** Completed (2026-12-11)
**Created:** 2026-12-11

## Overview

Roadmap item **5.1** of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md) (§3.5, §3.8).
The browser editor's renderer side regrew in four places. `BrowserSiteExtensionController` (821 lines) treats
temporary extensions as a second branch inside one 170-line method (about 20 `selection.kind === "saved" ? … : …`
branches), and still runs actions, publication and the fetch proxy by writing `SiteActionDocument` fields from
outside. The site-runtime contract (`__persephoneSiteRuntime` and its private members, the `persephone-ref:` marker)
is spelled as string literals in about eight files and reached by three call paths with three timeout, error and
"page navigated" conventions. `BrowserPageRemote` keeps about ten tab-keyed maps, and each teardown method clears a
different subset; tab release in `BrowserEditor` is a hand-kept list with a duplicate popup input release. Guest
messages are split between the view and the model, and `BrowserEditor` still runs address resolution, search
engines and navigation history.

Findings: BRW-2, BRW-3, BRW-4, BRW-9, BRW-10 (area report [04](../reviews/archive/refactoring-2026-12/04-browser.md)).

## Goals

- `SiteExtensionSource` with a saved and a temporary implementation; `injectSelectedExtension` becomes one straight
  path over a source; `SiteActionDocument` owns its run, publication and fetch state (private fields); the controller
  drops under 450 lines (BRW-2).
- The site-runtime contract is spelled once (`src/shared/site-runtime-contract.ts`) and every host-side expression is
  built by one module; one navigation-loss classifier on all three call paths (BRW-3).
- `BrowserEditor` emits one `tabReleased` event that each collaborator subscribes to; `BrowserPopupModel` alone
  releases popup input; `BrowserPageRemote` keeps one per-tab record with one `dispose()` (BRW-4, guardrail 11).
- Every parsed guest message is routed by the model; exclusive-access notice state lives in a model the view renders;
  the editor owns notification focus (BRW-9).
- Address resolution, search engines, navigation and nav history move out of `BrowserEditor` into a navigation
  collaborator (BRW-10).
- God files only shrink: `BrowserSiteExtensionController`, `BrowserPageRemote` and `BrowserEditor` all end smaller.

## Design (shared by all tasks)

**Site-runtime contract (US-2392).** `src/shared/site-runtime-contract.ts` exports the global names
(`__persephoneSiteRuntime`, `__persephoneSiteExtension`), the private member names (`__lookupElement`,
`__ownsRemote`, `__beginInvocation`, `__finishInvocation`, `__hasModel`, `__callExposed`), the host-called public
members (`invokeAction`, `resolveFetch`, `dispose`), and the ref-marker prefix and pattern. `site-extension-runtime.ts`,
`site-extension-helpers.ts` and every host file import it. One renderer module
`src/renderer/editors/browser/site-runtime-calls.ts` builds every host-side expression that touches the runtime:
injection, the teardowns (today in `SiteExtensionInjection`), the saved and temporary page predicates, invoke action,
resolve fetch, call exposed, look up element and the remote-handle bracket used by `BrowserPageRemote.request`. The
three call paths keep their transports (CDP evaluate for agent calls and actions, `webview.executeJavaScript` for board
session calls, which need structured-clone results), but all classify "the page navigated" with
`isAutomationContextLoss` (extended there if a transport reports context loss with another message; no second regex).

**Site extension source (US-2393).** A `SiteExtensionSource` interface (members as BRW-2 lists: `id`, `name`, `host`,
`hosts`, `fetchHosts`, `params`, `pagePredicate()`, `matches(url)`, `isAllowed(documentId)`, `loadSource()`,
`failureStatus(error)`, plus whatever the plan shows the straight path needs) with `SavedSiteExtensionSource` and
`TemporarySiteExtensionSource`. `SiteActionDocument` gets `run(id)`, `acceptPublication(items, contextId)` and
`acceptFetch(request, contextId)` and its fields become private. `BrowserPageRemote.resetPageModel(tabId)` replaces the
"`pageRemote.clear` then `resetForSiteExtensionReload`" sequence.

**Tab lifetime (US-2394).** `BrowserEditor` exposes one `tabReleased` event (a `Subscription<string>` or the existing
`onTabReleased(handler)` made the only path); each collaborator subscribes in its own constructor; `dispose()` emits
once per live tab and stops listing collaborators. `BrowserPageRemote` keeps a `Map<tabId, PageRemoteTabState>` whose
entry is deleted on release.

**Invariants (checked at every plan review).**

1. Agent- and board-facing results do not change: `SiteExtensionReloadResult`, `SiteActionOutcome`, temporary attach
   / detach targets, error codes `no-model`, `not-a-method`, `page-navigated`, `result-not-cloneable`, `script-error`,
   and the teardown results `ok`, `none`, `host-mismatch`, `not-current`.
2. The page-visible names `window.__persephoneSiteRuntime`, its public members, `window.__persephoneSiteExtension`
   and the `persephone-ref:<n>:` + 32 `x` marker stay byte-identical.
3. Privacy: saved extensions never run in incognito/Tor sessions; temporary ones do (EPIC-186). Agent access to page
   models goes through `BrowserAgentGate` (EPIC-240/242); nothing in this epic widens what a private page exposes.
4. Teardown order: site extensions cancel before the page remote clears; `releaseAutomationInputs` runs before the
   guest goes.
5. Fetch proxy limits (4 in flight, 4096-char URL), the 60 s action timeout, the 2 MiB action result cap and the
   100 ms publish debounce keep their values.
6. Search-engine setting keys (`browser-search-engine`, `browser-private-search-engine`) and private sessions having no
   search history stay as they are; `editor.navigate` keeps working for its external callers.
7. The fullscreen and pointer-lock notices still name the origin before page content can draw over them.
8. No `window.persephone` change is expected; if a plan touches it, `BOARD_BRIDGE_VERSION` is bumped with a history
   line.
9. Guardrails 1–12. In particular: one named owner per rule (8), resources register with their scope (11), god files
   only shrink (3).

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2392](../tasks/US-2392-site-runtime-contract/README.md) | Site-runtime contract and one host call module | BRW-3 | Done |
| [US-2393](../tasks/US-2393-site-extension-sources/README.md) | Site extension sources and a self-running action document | BRW-2 | Done |
| [US-2394](../tasks/US-2394-browser-tab-lifetime/README.md) | One tab-released event and a per-tab page-remote record | BRW-4 | Done |
| [US-2395](../tasks/US-2395-guest-message-routing/README.md) | One owner for guest-message routing | BRW-9 | Done |
| [US-2396](../tasks/US-2396-browser-navigation-model/README.md) | Browser navigation model | BRW-10 | Done |

Order: US-2392 first (US-2393 builds its expressions with it). US-2393 before US-2394 (both edit the controller's
tab release and `BrowserPageRemote`). US-2395 and US-2396 last; both edit `BrowserWebviewModel` and `BrowserEditor`.

## Notes

### 2026-12-11
- Epic created by the roadmap autorun (Opus owner; Sonnet agents investigate and implement, per D6).
- BUG-20 / B3 (`probedGenerations` pruning) was fixed by EPIC-233. EPIC-240 added `BrowserEditor.onTabReleased` and
  `PageInitFeature` (the clock and clipboard registries BRW-4 named), so US-2394 finishes that shape rather than
  starting it.
- Completed. File sizes: `BrowserEditor.ts` 577 → 424, `BrowserSiteExtensionController.ts` 821 → 434,
  `BrowserWebviewModel.ts` 349 → 324, `BrowserWebviewItemView.ts` 202 → 189, `BrowserPageRemote.ts` 672 → 665.
  No `window.persephone` change (no bridge bump), no new catalog messages.
- Decisions made in the owner's place: the three result trims stay deliberate differences (US-2392);
  `failureStatus(moment)` and `isAllowed()` take no document id, prompt state and temporary attach left the controller
  (US-2393); two events, `tabReleased` and `guestDetached`, because a guest can go while its tab stays (US-2394); the
  router is owned by the webview model, and notification focus reads the page id at click time instead of caching it
  (US-2395); no `editor.navigate` delegate, callers use `editor.navigation` (US-2396).
- `/review` added "execution context was destroyed" to the context-loss list, which the dropped
  `/destroyed|navigated/i` board-call regex used to cover.
- Follow-ups in the backlog: board site-script calls wait for the abort when the page navigates (`executeJavaScript`
  never settles, checked live), `BoardNotificationFocus` duplicates `BrowserNotificationFocus`, and
  `PageInitFeature.removeBestEffort` is a no-op after the tab goes.
