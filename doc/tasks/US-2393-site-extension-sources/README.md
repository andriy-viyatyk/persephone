# US-2393: Site extension sources and a self-running action document

**Epic:** [EPIC-247: Browser editor collaborators](../../epics/EPIC-247.md) · **Finding:** BRW-2 in
[04-browser.md](../../reviews/refactoring-2026-12/04-browser.md) · **Effort:** L · **Depends on:** US-2392 (expression
builders). **Must land before:** US-2394 (it edits the controller's tab release and `BrowserPageRemote`).

## Goal

`BrowserSiteExtensionController` stops branching on "saved or temporary" and drops from 821 lines to under 450. A
`SiteExtensionSource` interface (saved and temporary implementations) carries every rule that differs by source;
`injectSelectedExtension` becomes one straight path over a source; `SiteActionDocument` owns its run, publication and
fetch state behind private fields; one `pageRemote.resetPageModel(tabId)` replaces the "clear, then reset" sequences.

## Background

### What exists today (verified against the code)

- `BrowserSiteExtensionController.ts` (821 lines) owns: trust-prompt state, per-tab document ids and injection markers,
  the `actionDocuments` map, temporary attach/detach/cleanup, `reload`, `inject` (on document ready),
  `injectSelectedExtension` (lines ~479-646, 20 `selection.kind` branches), `acceptSignal` + `acceptFetchRequest` +
  `acceptActionPublication`, `runAction`, `openActionResult`, `openActionVideo`, `chooseResult`, and the `actionChoices`
  map.
- `SiteActionDocument.ts` (111 lines) is a bag of public fields (`running`, `runVersion`, `cancelRun`, `timer`, `pending`,
  `items`, `lastPublish`, `fetchRequests`, `contextId`, `injected`, `documentId`, `host`, `id`, `hosts`, `fetchHosts`,
  `fetchKey`) that the controller writes. Its `isCurrent` and `cancelResources` branch on `source.kind`. It reaches back
  through `model.siteExtensions.actionDocuments`.
- `SiteExtensionInjection.ts` builds the injection expression and the two teardown expressions and holds
  `temporarySiteExtensionPredicate`. US-2392 moves all of that into `site-runtime-calls.ts` (see "Dependency on
  US-2392"). `TemporarySiteExtensions.ts` is a pure registry (`attach`, `remove`, `match`, `isCurrent`, `record`,
  `forgetTab`, `list`); `temporary-extension-sources.ts` resolves file sets and maps error locations.
- Callers of the controller (all stay source-compatible, see "Files that need no change"): `BrowserEditor.ts`
  (`onActiveTabChanged`, `onTabReleased`, `dispose`), `BrowserEditorView.ts` (`state`, `activePrompt`),
  `BrowserPromptBars.ts` (`trustPrompt`, `dismissPrompt`), `BrowserSiteActionsView.ts` (`actions`, `documentId`,
  `runAction`, `chooseResult`), `BrowserWebviewModel.ts` (`onDocumentReady`, `onTabReleased`, `onNavigationStarted`,
  `onNavigation`), `BrowserPageRemote.ts` (`extensionName`, `acceptSignal`), `BrowserEditorFacade.ts` (`actions`,
  `runAction`, `chooseResult`, `attachTemporary`, `detachTemporary`, `listTemporary`, `agentPrompt`, `activePrompt`,
  `trustPrompt`, `dismissPrompt`, `reload` via `site-extensions-agent.ts`), `session/session-site-script.ts`
  (`attachTemporary` with a `sourceProvider`). `actionDocuments` is not read outside the controller and
  `SiteActionDocument`.

### Everything `injectSelectedExtension` actually varies by

| Concern | Saved | Temporary | Becomes |
|---|---|---|---|
| id | extension id | `temporary-<revision>-<uuid>` (fresh per injection) | `source.id` |
| display name | `extension.name` | `entry.name ?? displayName(scriptPath)` (`"inline script"`, `path`, `path (+N files)`) | `source.name` |
| injected `host` | `pageUrl.hostname` | `entry.hostname` | `source.host` |
| hosts / fetchHosts | copies of the extension's | `[entry.hostname]` / `[]` | `source.hosts` / `source.fetchHosts` |
| params | `"{}"` | `entry.serializedParams` | `source.params` |
| page predicate (3 saved copies + 1 helper today) | `location.protocol === "https:" && location.hostname === "<host>"` | `temporarySiteExtensionPredicate(hostname, explicitPort)` | `source.pagePredicate()` (builders from US-2392) |
| "page is still this source's page" | https + same hostname | `matchTemporarySiteExtensionHost(url, [entry])?.entry === entry` | `source.matches(url)` |
| allowed | not private session, trust granted, host in `hosts` | `temporary.isCurrent(entry)` | `source.isAllowed()` (no document id; see below) |
| source loading | `fs.read(scriptPath)` | inline `source`, `sourceProvider()`, or `resolveTemporaryExtensionSources(scriptPath)` with file map for error locations | `source.loadSource()` returns `{ source, files }` |
| same extension already injected | `existing.id === id` and saved | same `revision` and temporary | `source.identity` (`saved:<id>` / `temporary:<revision>`) |
| CDP attach failed | `not-current` | `extension-error` "Browser target could not be attached for injection." | `source.failureStatus("attach")` |
| teardown of the previous extension failed | `not-current` | `extension-error` "The previous page extension could not be cleaned up." | `source.failureStatus("teardown")` |
| unowned page-side extension swept before injecting | not done | done; failure `extension-error` "A previous page extension could not be cleaned up." | `source.claimsUnownedPageExtension` + `failureStatus("unowned-teardown")` |
| document after a failed injection | removed (`clear(tabId)`) | kept, cancelled, actions emptied (the page-side marker may remain, so the next injection tears it down through the kept document) | `source.retainsFailedDocument` |
| fetch proxy | main-process fetch, `cancelSiteExtensionFetches` on cancel | resolves `"Fetch is unavailable for temporary site extensions"`, nothing to cancel | `source.fetchUnavailableReason`, `fetchText`, `cancelFetches` |
| private session | saved never runs (EPIC-186) | runs | inside `source.isAllowed()` |

The review proposed `isAllowed(documentId)` and `failureStatus(error)`. This plan changes both, on purpose:
`documentId` belongs to the tab's document, not to a source (the one controller-level document check below covers it),
and `failureStatus` is parameterised by the three failure moments above, not by an error value.

### Dependency on US-2392

US-2392 (planned in parallel, no document yet when this was written) creates
`src/renderer/editors/browser/site-runtime-calls.ts` and removes `SiteExtensionInjection`. This task consumes these
builders **by role**; the implementer uses US-2392's final names and does not re-plan them:

| Role | Name used in this plan |
|---|---|
| Injection expression (`{ host, id, policyExpression, params, runtime, source }` to `{ expression, sourceStartLine }`) | `siteExtensionInjectionExpression` |
| Teardown guarded by predicate and optional expected id (`ok`, `host-mismatch`, `not-current`) | `siteExtensionTeardownExpression(predicate, expectedId?)` |
| Teardown of an unowned extension (`none`, `ok`, `host-mismatch`) | `unownedSiteExtensionTeardownExpression(predicate)` |
| Temporary predicate | `temporarySiteExtensionPredicate(hostname, explicitPort?)` |
| Saved predicate (new, replaces the three literals) | `savedSiteExtensionPredicate(host)` |
| Invoke-action expression (2 MiB cap and 512-char message trim stay inside it) | `invokeSiteActionExpression(id)` |
| Resolve-fetch expression | `resolveSiteFetchExpression(response)` |

If US-2392 has not landed, step 0 below creates nothing: stop and land US-2392 first (epic order).

**Owner's correction (US-2392 has landed).** Use the real names from `site-runtime-calls.ts` everywhere this plan uses
a role name:

| Name in this plan | Landed name |
|---|---|
| `siteExtensionInjectionExpression` | `createInjectionExpression` |
| `siteExtensionTeardownExpression` | `createTeardownExpression` |
| `unownedSiteExtensionTeardownExpression` | `createExistingTeardownExpression` |
| `invokeSiteActionExpression` | `createInvokeActionExpression` |
| `resolveSiteFetchExpression` | `createResolveFetchExpression` |
| `temporarySiteExtensionPredicate`, `savedSiteExtensionPredicate` | unchanged |

`runAction`'s host-side trim of the CDP exception text now uses `ACTION_ERROR_MAX_LENGTH` (exported from
`site-runtime-calls.ts`); keep it that way when the body moves into `SiteActionDocument.run`. The prompt-clearing loop
at the start of `attachTemporary` (clear prompts of tabs whose page matches the attached entry) moves with it into
`TemporarySiteExtensionAttacher`, through `SiteExtensionTrustPrompts`.

## Target shape

### `src/renderer/editors/browser/site-extension-source.ts` (new, budget 190 lines)

```ts
import { siteExtensionTrust } from "../../api/site-extension-trust";
import type { SiteExtensionRecord } from "../../api/site-extensions";
import { fs } from "../../api/fs";
import { matchTemporarySiteExtensionHost } from "../../../shared/temporary-site-extension";
import { resolveTemporaryExtensionSources, type ResolvedTemporaryExtensionSources } from "./temporary-extension-sources";
import { savedSiteExtensionPredicate, temporarySiteExtensionPredicate } from "./site-runtime-calls";
import { extensionError, type InjectionResult } from "./site-extension-result";
import type { TemporarySiteExtensionEntry, TemporarySiteExtensions } from "./TemporarySiteExtensions";

export type LoadedSiteExtensionSource = ResolvedTemporaryExtensionSources;   // { source, files }
export type SiteExtensionFailureMoment = "attach" | "teardown" | "unowned-teardown";

/** The one rule for "this URL is the https page of a saved extension's host". */
export function isSavedHostPage(url: URL, host: string): boolean {
    return url.protocol === "https:" && url.hostname === host;
}

/** Everything that differs between a saved and a temporary extension. The controller never asks which one it has. */
export interface SiteExtensionSource {
    readonly id: string;
    readonly name: string;
    readonly host: string;
    readonly hosts: string[];
    readonly fetchHosts: string[];
    readonly params: string;                                  // JSON text injected as `params`
    readonly identity: string;                                // equal identity = "the same extension"
    readonly claimsUnownedPageExtension: boolean;             // sweep a page-side extension no document owns before injecting
    readonly retainsFailedDocument: boolean;                  // keep a cancelled document after a failed injection
    readonly fetchUnavailableReason?: string;                 // set = fetch requests are answered with this text
    pagePredicate(): string;                                  // page-side `location` check
    matches(url: URL): boolean;                               // host-side URL check
    isAllowed(): boolean;                                     // policy only: private session, trust, registry revision
    loadSource(): Promise<LoadedSiteExtensionSource>;
    failureStatus(moment: SiteExtensionFailureMoment): InjectionResult;
    fetchText(fetchKey: string, url: string): Promise<{ text?: string; error?: string }>;
    cancelFetches(fetchKey: string): void;
}

export interface SavedSourceContext { isPrivateSession(): boolean }

export class SavedSiteExtensionSource implements SiteExtensionSource {
    readonly id: string; readonly name: string; readonly hosts: string[]; readonly fetchHosts: string[];
    readonly params = "{}";
    readonly claimsUnownedPageExtension = false;
    readonly retainsFailedDocument = false;
    constructor(private readonly extension: SiteExtensionRecord, readonly host: string, private readonly context: SavedSourceContext) {
        this.id = extension.id; this.name = extension.name;
        this.hosts = [...extension.hosts]; this.fetchHosts = [...extension.fetchHosts];
    }
    get identity(): string { return `saved:${this.id}`; }
    pagePredicate(): string { return savedSiteExtensionPredicate(this.host); }
    matches(url: URL): boolean { return isSavedHostPage(url, this.host); }
    isAllowed(): boolean {
        return !this.context.isPrivateSession() && siteExtensionTrust.isGranted(this) && this.hosts.includes(this.host);
    }
    async loadSource(): Promise<LoadedSiteExtensionSource> { return { source: await fs.read(this.extension.scriptPath), files: [] }; }
    failureStatus(): InjectionResult { return { status: "not-current" }; }
    fetchText(fetchKey: string, url: string) { return api.fetchSiteExtensionText(fetchKey, this.id, url); }
    cancelFetches(fetchKey: string): void { void api.cancelSiteExtensionFetches(fetchKey).catch((): undefined => undefined); }
}

export class TemporarySiteExtensionSource implements SiteExtensionSource {
    readonly id: string; readonly name: string; readonly host: string; readonly hosts: string[]; readonly fetchHosts: string[] = [];
    readonly params: string;
    readonly claimsUnownedPageExtension = true;
    readonly retainsFailedDocument = true;
    readonly fetchUnavailableReason = "Fetch is unavailable for temporary site extensions";
    static identityOf(entry: TemporarySiteExtensionEntry): string { return `temporary:${entry.revision}`; }
    constructor(readonly entry: TemporarySiteExtensionEntry, private readonly registry: TemporarySiteExtensions) {
        this.id = `temporary-${entry.revision}-${crypto.randomUUID()}`;
        this.name = entry.name ?? temporaryExtensionDisplayName(entry.scriptPath);
        this.host = entry.hostname; this.hosts = [entry.hostname]; this.params = entry.serializedParams;
    }
    get identity(): string { return TemporarySiteExtensionSource.identityOf(this.entry); }
    pagePredicate(): string { return temporarySiteExtensionPredicate(this.entry.hostname, this.entry.explicitPort); }
    matches(url: URL): boolean { return matchTemporarySiteExtensionHost(url, [this.entry])?.entry === this.entry; }
    isAllowed(): boolean { return this.registry.isCurrent(this.entry); }
    async loadSource(): Promise<LoadedSiteExtensionSource> { /* inline source, sourceProvider(), or resolveTemporaryExtensionSources(scriptPath); no scriptPath: throw new Error("Temporary extension has no scriptPath.") */ }
    failureStatus(moment: SiteExtensionFailureMoment): InjectionResult {
        return extensionError(moment === "attach" ? "Browser target could not be attached for injection."
            : moment === "teardown" ? "The previous page extension could not be cleaned up." : "A previous page extension could not be cleaned up.");
    }
    fetchText(): Promise<{ error: string }> { return Promise.resolve({ error: this.fetchUnavailableReason }); }
    cancelFetches(): void { /* no main-process fetches exist for a temporary extension */ }
}

function temporaryExtensionDisplayName(scriptPath?: string | string[]): string { /* moved verbatim from the controller */ }
```

Notes the implementer must keep:

- `failureStatus` for the temporary source goes through `extensionError`, which applies `boundExtensionError` (control
  characters stripped, 512 chars). The three texts are short, so the bound is a no-op: output stays identical.
- `SavedSiteExtensionSource.isAllowed` replaces `isAllowed`'s saved branch and `SiteActionDocument.isCurrent`'s
  `!isPrivateBrowserSession && siteExtensionTrust.isGranted(this)`. `hosts.includes(host)` was only in the injection
  check; the document's host is by construction one of its hosts, so applying it everywhere changes nothing.
- The private-session rule lives in exactly one place: the saved source's `isAllowed()` (through the injected
  `SavedSourceContext`). The temporary source has no such branch.

### `src/renderer/editors/browser/site-extension-result.ts` (new, budget 70 lines)

Moves out of the controller (verbatim bodies): `stripExtensionErrorControls` (private), `boundExtensionError`,
`pageExtensionError`, `parseTemporaryExtensionError` (renamed `parseExtensionPageError`, private). Adds the shared result
shape and the page-result interpretation:

```ts
export type InjectionResult = { status: "injected" } | { status: "not-current" } | { status: "extension-error"; error: string };
export const INJECTED: InjectionResult = { status: "injected" };
export const NOT_CURRENT: InjectionResult = { status: "not-current" };
export function extensionError(message: string): InjectionResult { return { status: "extension-error", error: boundExtensionError(message) }; }

/** Interprets the string a page returns from the injection expression; undefined means "ok". */
export function interpretInjectionDetail(detail: string, sourceId: string, sourceStartLine: number, files: TemporaryExtensionSourceFile[]): InjectionResult | undefined {
    if (detail === "ok") return undefined;
    if (detail.startsWith("extension-error:")) {
        console.warn(`[site-extension] ${sourceId}: extension script failed`);
        const payload = parseExtensionPageError(detail.slice("extension-error:".length));
        const location = payload.stack ? mapTemporaryExtensionErrorLocation({ stack: payload.stack }, sourceStartLine, files) : undefined;
        return { status: "extension-error", error: pageExtensionError(`${location ? `${location}: ` : ""}${payload.message}`) };
    }
    if (detail === "host-mismatch" || detail === "already-injected") return NOT_CURRENT;
    return extensionError("Extension evaluation returned an unexpected result.");
}
```

### `SiteActionDocument.ts` (111 to at most 260 lines)

Constructor takes one deps object, not nine positional arguments, and never reaches back into the controller:

```ts
export interface SiteActionDocumentDeps {
    model: BrowserEditor;                // state (tabs, activeTabId), target, guest.key, pageRemote.notifyChanged
    tabId: string;
    documentId: number;
    source: SiteExtensionSource;
    isRegistered(): boolean;             // the controller still holds this document for its tab
    isDocumentCurrent(): boolean;        // the controller's one document check, bound to this tab/document/source
}
```

Public surface (everything else private; `source`, `tabId`, `documentId` readonly):

| Member | Replaces |
|---|---|
| `get id()` | `doc.id` (reads `source.id`) |
| `get injected()`, `markInjected()` | `actions.injected = true; pageRemote.notifyChanged()`; `markInjected` keeps the `isCurrent(false)` guard inside |
| `isCurrent(active)` | same checks, no `source.kind` (see below) |
| `isDocumentCurrent()` | former `isCurrentDocument` constructor argument |
| `actions(): SiteActionItem[]` | controller's `actions()` body: `injected && isCurrent(false) ? structuredClone(items) : []` |
| `run(id)` | `runAction` body (needs `contextId`, `running`, `runVersion`, `cancelRun`) |
| `choose(token, index)`, `ownsChoice(token)` | `chooseResult` and the controller's `actionChoices` map (one pending choice per document) |
| `acceptPublication(envelope, contextId)` | `acceptActionPublication`; keeps the 100 ms debounce, the key check (`type`, `items` only) and `validateSiteActions(envelope.items, false)` |
| `acceptFetch(envelope, contextId)` | `acceptFetchRequest`; keeps 4 in flight, URL at most 4096, id a safe integer at least 1, key check (`type`, `id`, `url`), the exact texts `"Too many fetch requests"` and `"Fetch failed"` |
| `acceptFetchCancel(envelope, contextId)` | the `fetch-cancel` branch of `acceptSignal` (`Object.keys(signal).length === 1`, `fetchRequests.clear()`, `source.cancelFetches`) |
| `interrupt()` | `onActiveTabChanged` body: `runVersion++; cancelRun?.(); choice = undefined` |
| `resetAfterFailure()` | temporary `clearOwnActions` branch: `cancel(); pending = undefined; items = []; notifyChanged()` |
| `cancel()`, `cancelAfterTargetDetach()` | unchanged contract; both now also drop the pending choice |

Fields that become private: `contextId`, `fetchKey`, `fetchRequests`, `items`, `running`, `runVersion`, `lastPublish`,
`pending`, `timer`, `cancelRun`, `cancelled`, `choice` (`{ token, runVersion, expires, items }`). `host`, `hosts`,
`fetchHosts` and `documentId` are no longer stored on the document: they live on `source` (and `documentId` is in deps);
nothing outside reads them after this change (verified: the only readers were the controller's `existing.host` and the
document's own `siteExtensionTrust.isGranted(this)`).

Key bodies:

```ts
isCurrent(active: boolean): boolean {
    const state = this.deps.model.state.get();
    return !this.cancelled && this.deps.isRegistered()
        && (!active || state.activeTabId === this.tabId)
        && state.tabs.some((tab) => tab.id === this.tabId)
        && this.source.isAllowed() && this.deps.isDocumentCurrent();
}

acceptFetch(envelope: object, contextId: number): void {
    const request = envelope as { id?: unknown; url?: unknown };
    if (!this.acceptsContext(contextId)
        || Object.keys(envelope).some((key) => key !== "type" && key !== "id" && key !== "url")
        || !Number.isSafeInteger(request.id) || (request.id as number) < 1
        || typeof request.url !== "string" || request.url.length > 4096) return;
    this.contextId = contextId;
    const id = request.id as number;
    if (this.fetchRequests.has(id)) return;
    if (this.source.fetchUnavailableReason) { this.resolveFetch(id, { error: this.source.fetchUnavailableReason }); return; }
    if (this.fetchRequests.size >= 4) { this.resolveFetch(id, { error: "Too many fetch requests" }); return; }
    const respond = (result: { text?: string; error?: string }): void => {
        if (!this.fetchRequests.has(id) || !this.isCurrent(false) || this.contextId !== contextId) return;
        this.resolveFetch(id, result);
    };
    this.fetchRequests.add(id);
    void this.source.fetchText(this.fetchKey, request.url)
        .then(respond, () => respond({ error: "Fetch failed" }))
        .finally(() => this.fetchRequests.delete(id));
}

/** Shared gate of the three signals: same main-world context, still the current document. */
private acceptsContext(contextId: number): boolean {
    return this.isCurrent(false) && (this.contextId === undefined || this.contextId === contextId);
}
```

`resolveFetch` builds its expression with `resolveSiteFetchExpression(response)` (US-2392). `cancelResources` calls
`this.source.cancelFetches(this.fetchKey)` unconditionally (the temporary implementation is a no-op) and clears
`choice`. `acceptPublication` is the old `acceptActionPublication` body with `this` for `doc` and
`this.deps.model.pageRemote.notifyChanged()`.

`run(id)` is the old `runAction` body with `this` for `doc` and `tabId = this.tabId`. The first guard stays exactly
`!this.injected || this.contextId === undefined || !this.isCurrent(true)` then `not-current`; the unknown-id check keeps
`t("browser.siteActionUnknown")`; `busy`, the 60 000 ms timeout (`t("browser.siteActionTimeout")`), the cancel race, the
`timedOut` / `settled` bookkeeping, `ui.notify(t("browser.siteActionFailed", { error }), "error")` and the
`t("browser.siteActionFailure")` fallback are unchanged. The evaluated expression is `invokeSiteActionExpression(id)`
(US-2392). Keep the CDP-response-to-`Error` conversion here unless US-2392 already moved it. Result opening goes to the
collaborator below:

```ts
const outcome = await openSiteActionResult(validateSiteActionResult(result), {
    isCurrent: () => this.runVersion === runVersion && this.isCurrent(true),
    offerChoice: (items) => this.offerChoice(items, runVersion),
});
if (outcome.status === "opened") return outcome;        // an opened result already happened
return this.runVersion === runVersion && this.isCurrent(true) ? outcome : { status: "not-current" };
```

### `SiteActionResults.ts` (new, budget 70 lines)

Stateless, one job: carry out a validated `SiteActionResult`. Moves `openActionResult` (message, url, links, text, video
branches, with the same `formats` table and `ui.notify`, `app.openRawLink`, `pages.lifecycle.openLinks`,
`pages.lifecycle.addEditorPage`) and `openActionVideo` (`pages.openSiteActionVideo({ url, method: "GET", body: "", headers: item.headers ?? {} }, isCurrent)`).

```ts
export type SiteActionVideoItem = Extract<SiteActionResult, { kind: "video" }>["items"][number];
export interface SiteActionResultHooks { isCurrent(): boolean; offerChoice(items: SiteActionVideoItem[]): SiteActionOutcome }
export async function openSiteActionResult(result: SiteActionResult, hooks: SiteActionResultHooks): Promise<SiteActionOutcome>;
export async function openSiteActionVideo(item: SiteActionVideoItem, isCurrent: () => boolean): Promise<SiteActionOutcome>;
```

`openSiteActionResult` starts with `if (!hooks.isCurrent()) return { status: "not-current" }`; for more than one video
item it returns `hooks.offerChoice(result.items)`, for one it opens that item. The document's `offerChoice` creates
`crypto.randomUUID()`, stores `{ token, runVersion, expires: Date.now() + 60_000, items }` (replacing any older
choice, which is what the per-tab sweep did) and returns `{ status: "choice-required", token, choices: items.map((item) => ({ label: item.label })) }`.
`choose(token, index)` keeps every old guard (`choice.runVersion === this.runVersion`, not expired, integer index,
`isCurrent(true)`), deletes the choice first, and keeps the error path: `boundExtensionError(errMessage(error))` plus
`ui.notify(t("browser.siteActionFailed", { error }), "error")`.

### `site-extension-trust-prompt.ts` (27 to at most 110 lines)

Keeps `SiteExtensionTrustPromptData` and `SiteExtensionTrustPrompt.from`; gains `SiteExtensionTrustPrompts`, the
prompt state owner (job: which prompts are showing, which were dismissed for which document). Moved from the
controller verbatim: the `TComponentState<{ siteExtensionTrustPrompts }>`, `dismissedExtensionPrompts`, `setTrustPrompt`
(rename `set`), `clearTrustPrompt` (`clear(tabId, documentId?)`), `showTrustPrompt` (`show`, honours dismissal),
`isPromptDismissed`, `dismissPrompt` (`dismiss`), `activePrompt` (`active`), `agentPrompt` (`agent`), the snapshot filter
of `refreshTrust` (`refresh(snapshot)`), and a new `forgetTab(tabId)` = `clear(tabId)` + delete `${tabId}:` dismissal
keys (the `onNavigation` loop). Constructor takes `{ activeTabId(): string; documentId(tabId): number }`. Add
`find(tabId, documentId)` for `trustPrompt`. Behaviour (dismissed per document, cleared on navigation, refreshed on
trust snapshot, only one prompt per tab) is unchanged.

### `TemporarySiteExtensionAttacher.ts` (new, budget 100 lines)

One job: attach, detach and clean up temporary extensions across the editor's tabs. Moves `attachTemporary`,
`detachTemporary` and `cleanupTemporaryRevision` out of the controller, which keeps one-line delegates so every caller
(facade, `session-site-script.ts`) is unchanged. It receives the `TemporarySiteExtensions` registry, the editor model,
the `SiteExtensionTrustPrompts`, and a narrow host:

```ts
export interface TemporaryAttachmentHost {
    documentFor(tabId: string): SiteActionDocument | undefined;
    inject(tabId: string, entry: TemporarySiteExtensionEntry): Promise<InjectionResult>;
    discardPageExtension(tabId: string, targetAttached?: boolean): void;
}
```

`attachTemporary` collapses the three result mappings with one function (the same mapping `inject` needs, so it is a
module function in the controller file's neighbour, `site-extension-result.ts`):

```ts
export function temporaryOutcome(result: InjectionResult): { status: "injected" | "deferred" | "error"; error?: string } {
    return result.status === "injected" ? { status: "injected" }
        : result.status === "extension-error" ? { status: "error", error: result.error } : { status: "deferred" };
}
// in attach: const outcome = temporaryOutcome(await host.inject(tab.id, entry));
//            targets.push({ id: tab.id, ...outcome }); registry.record(entry, tab.id, outcome);
```

The cleanup becomes (texts verbatim):

```ts
for (const tabId of tabIds) {
    const doc = host.documentFor(tabId);
    if (!doc || doc.source.identity !== TemporarySiteExtensionSource.identityOf(entry)) continue;
    doc.cancel();
    const webview = model.webview.get(tabId);
    const current = (): boolean => host.documentFor(tabId) === doc && !!webview && model.webview.get(tabId) === webview
        && model.webview.isReady(tabId) && doc.isDocumentCurrent();
    if (!current()) {
        host.discardPageExtension(tabId, false);
        errors.push({ id: tabId, error: "The document became unavailable before extension cleanup; reload the tab to undo page effects." });
        continue;
    }
    try {
        const result = await evaluateInTarget(model.target, siteExtensionTeardownExpression(doc.source.pagePredicate(), doc.id), tabId);
        if (!current() || String(result) !== "ok") errors.push({ id: tabId, error: "The extension cleanup could not be confirmed; reload the tab to undo page effects." });
    } catch (error) {
        errors.push({ id: tabId, error: boundExtensionError(errMessage(error, "Extension cleanup failed.")) });
    }
    if (host.documentFor(tabId) === doc) {
        host.discardPageExtension(tabId);
        void model.pageRemote.probeForSiteExtensionReload(tabId).catch((): undefined => undefined);
    }
}
```

The old `current()` also compared `this.documentId(tabId) === doc.documentId`; `doc.isDocumentCurrent()` already
includes the document-id comparison, so it is dropped.

### `BrowserSiteExtensionController.ts` (821 to at most 430 lines; hard limit 450)

Keeps: `state` / `activePrompt` / `agentPrompt` / `dismissPrompt` as one-line delegates to `prompts` (so the view, prompt
bars and facade need no edit), `documentId`, `extensionName`, the lifecycle handlers, `refreshTrust`, `trustPrompt`,
`reload`, `inject` (document ready), the injection path, `acceptSignal`, and thin `actions` / `runAction` /
`chooseResult` / `listTemporary` / `attachTemporary` / `detachTemporary`. `actionDocuments` becomes private.

```ts
/** The one answer to "is this tab still on the document this work started for". */
isDocumentCurrent(tabId: string, documentId: number, matches: (url: URL) => boolean): boolean {
    if (this.documentId(tabId) !== documentId) return false;
    const webview = this.model.webview.get(tabId);
    if (!webview) return false;
    try { return matches(new URL(webview.getURL())); } catch { return false; }
}

/** Drop the tab's action document and the page model it published, so the next probe starts fresh. */
private discardPageExtension(tabId: string, targetAttached = true): void {
    this.clear(tabId, targetAttached);
    this.model.pageRemote.resetPageModel(tabId);
}
```

`isDocumentCurrent` replaces `currentDocument` (all callers pass `(url) => isSavedHostPage(url, host)`),
`pageIdentityCurrent` and the document check inside `isAllowed` (callers pass `(url) => source.matches(url)`),
`SiteActionDocument`'s `isCurrentDocument` argument (bound in `createDocument`), and the document part of `reload`'s
`isCurrent`. The remaining differences (active tab, ready, private) are real extra conditions, not alternative spellings.

Factories and shared types:

```ts
private savedSource(extension: SiteExtensionRecord, host: string): SavedSiteExtensionSource {
    return new SavedSiteExtensionSource(extension, host, { isPrivateSession: () => isPrivateBrowserSession(this.model.state.get()) });
}
private temporarySource(entry: TemporarySiteExtensionEntry): TemporarySiteExtensionSource {
    return new TemporarySiteExtensionSource(entry, this.temporary);
}
```

#### The straight path (full target shape)

```ts
private async injectSource(
    source: SiteExtensionSource, tabId: string, documentId: number,
    options: { probe?: boolean; force?: boolean } = {},
): Promise<InjectionResult> {
    const allowed = (): boolean => source.isAllowed() && this.isDocumentCurrent(tabId, documentId, (url) => source.matches(url));
    if (!allowed()) return NOT_CURRENT;
    let built: BuiltInjection;
    try { built = await this.buildInjection(source); }
    catch (error) {
        console.warn(`[site-extension] ${source.id}: extension files could not be read`);
        return extensionError(`Extension files could not be read: ${errMessage(error, "read failed")}`);
    }
    if (!allowed()) return NOT_CURRENT;
    let document: SiteActionDocument | undefined;
    let detail: string;
    try {
        const blocked = await this.prepareTab(source, tabId, documentId, allowed, options.force === true);
        if (blocked) return blocked;
        document = this.createDocument(source, tabId, documentId);
        detail = String(await evaluateInTarget(this.model.target, built.expression, tabId));
    } catch (error) {
        this.abandonDocument(document);
        console.warn(`[site-extension] ${source.id}: ${errMessage(error, "injection failed").slice(0, 256)}`);
        const location = error instanceof EvaluationError && error.exceptionLineNumber !== undefined
            ? mapTemporaryExtensionErrorLocation({ lineNumber: error.exceptionLineNumber, lineNumberIsZeroBased: true }, built.sourceStartLine, built.files)
            : undefined;
        return extensionError(`Extension evaluation failed${location ? ` at ${location}` : ""}: ${errMessage(error, "injection failed")}`);
    }
    if (!allowed() || this.actionDocuments.get(tabId) !== document) { this.abandonDocument(document); return NOT_CURRENT; }
    const failure = interpretInjectionDetail(detail, source.id, built.sourceStartLine, built.files);
    if (failure) { this.abandonDocument(document); return failure; }
    document.markInjected();
    this.setMarker(tabId, documentId, source.name);
    if (options.probe !== false) this.model.pageRemote.probeAfterSiteExtensionInjection(tabId);
    return INJECTED;
}

private async buildInjection(source: SiteExtensionSource): Promise<BuiltInjection> {
    const [loaded, runtime] = await Promise.all([source.loadSource(), api.getSiteExtensionRuntime()]);
    const built = siteExtensionInjectionExpression({
        host: source.host, id: source.id, policyExpression: source.pagePredicate(), params: source.params, runtime, source: loaded.source,
    });
    return { ...built, files: loaded.files };   // BuiltInjection = { expression, sourceStartLine, files }
}

/** Attach the target and make room for the new document. Returns a result to stop with, or undefined to go on. */
private async prepareTab(source: SiteExtensionSource, tabId: string, documentId: number, allowed: () => boolean, force: boolean): Promise<InjectionResult | undefined> {
    if (!await this.model.target.cdp(tabId).attach({ aiVisionBinding: true })) {
        console.warn(`[site-extension] ${source.id}: CDP attach failed`);
        return source.failureStatus("attach");
    }
    if (!allowed()) return NOT_CURRENT;
    await ensureTargetReady(this.model.target, tabId);
    if (!allowed()) return NOT_CURRENT;
    const existing = this.actionDocuments.get(tabId);
    if (!existing) {
        if (!source.claimsUnownedPageExtension) return undefined;
        const swept = String(await evaluateInTarget(this.model.target, unownedSiteExtensionTeardownExpression(source.pagePredicate()), tabId));
        if (!allowed()) return NOT_CURRENT;
        if (swept !== "none" && swept !== "ok") return source.failureStatus("unowned-teardown");
        if (swept === "ok") this.model.pageRemote.resetPageModel(tabId);
        return undefined;
    }
    if (existing.source.identity === source.identity && existing.isCurrent(false) && !force) {
        return existing.injected ? INJECTED : NOT_CURRENT;
    }
    const torn = await evaluateInTarget(this.model.target, siteExtensionTeardownExpression(existing.source.pagePredicate(), existing.id), tabId);
    if (!allowed()) return NOT_CURRENT;
    if (String(torn) !== "ok") return source.failureStatus("teardown");
    this.discardPageExtension(tabId);
    return undefined;
}

private createDocument(source: SiteExtensionSource, tabId: string, documentId: number): SiteActionDocument {
    this.clear(tabId);
    const document: SiteActionDocument = new SiteActionDocument({
        model: this.model, tabId, documentId, source,
        isRegistered: () => this.actionDocuments.get(tabId) === document,
        isDocumentCurrent: () => this.isDocumentCurrent(tabId, documentId, (url) => source.matches(url)),
    });
    this.actionDocuments.set(tabId, document);
    return document;
}

/** A failed injection: keep a cancelled document (temporary: the page-side marker may remain) or forget the tab (saved). */
private abandonDocument(document: SiteActionDocument | undefined): void {
    if (!document || this.actionDocuments.get(document.tabId) !== document) return;
    if (document.source.retainsFailedDocument) document.resetAfterFailure(); else this.clear(document.tabId);
}
```

Behaviour-preservation points in the rewrite (each checked against the old method):

1. The old "webview missing / saved in a private session / URL unparsable / saved and not https" early returns are all
   `!allowed()` now (`isDocumentCurrent` returns false for no webview or unparsable URL; `matches` checks https for
   saved; `isAllowed` checks private for saved).
2. The old `if (pageIdentityCurrent())` around the previous-document teardown is dropped. It was dead: the preceding
   `if (!isAllowed()) return` already contains the same identity check and nothing awaits between them. The teardown
   therefore always ran, and still does.
3. `this.clear(tabId)` before creating the document is kept (it is inside `createDocument`); the old code also cleared
   it after the previous-document branch, which `discardPageExtension` covers.
4. `console.warn` strings keep the `[site-extension] <id>:` prefix.
5. `buildInjection` rejects with the same errors as before; the old code's `isAllowed()` check between loading and
   building is the single `allowed()` check after the `try` (building is synchronous and has no side effects).

#### `reload` (full target shape)

```ts
async reload(): Promise<SiteExtensionReloadResult> {
    const tabId = this.model.state.get().activeTabId;
    const documentId = this.documentId(tabId);
    const temporary = this.temporaryFor(tabId);
    if (temporary) return this.reloadTemporary(tabId, temporary);
    const notCurrent = (): SiteExtensionReloadResult => ({ status: "not-current", registered: false });
    const host = this.readyHttpsHost(tabId);
    const current = (): boolean => host !== undefined && this.model.state.get().activeTabId === tabId
        && this.model.webview.isReady(tabId) && !isPrivateBrowserSession(this.model.state.get())
        && this.isDocumentCurrent(tabId, documentId, (url) => isSavedHostPage(url, host));
    if (host === undefined || !current()) return notCurrent();
    ... (the rest keeps the old order: trust load, findForHost, no-extension, disabled, waiting-for-user via
        this.prompts.show(SiteExtensionTrustPrompt.from(extension, tabId, documentId, host)), attach CDP,
        ensureTargetReady, re-find, re-check grant)
    const source = this.savedSource(extension, host);
    this.clear(tabId);
    const teardownResult = await evaluateInTarget(this.model.target, siteExtensionTeardownExpression(source.pagePredicate(), source.id), tabId);
    if (!current() || String(teardownResult) !== "ok") return notCurrent();
    this.discardPageExtension(tabId);
    const generation = this.model.pageRemote.documentGeneration(tabId);
    if (generation === undefined || !current()) return notCurrent();
    const injection = await this.injectSource(source, tabId, documentId, { probe: false });
    ... (same probe wait, 3 000 ms deadline, 50 ms poll, same result mapping)
}
```

`temporaryFor(tabId)` is the old try/`temporary.match(new URL(activeWebview.getURL()))` block; `readyHttpsHost` is the old
`currentHost` (also returns `undefined` in a private session). `reloadTemporary` is the old temporary branch:
not ready gives `{ status: "not-current", registered: false }`; otherwise
`injectSource(this.temporarySource(temporary), tabId, documentId, { force: true })`, mapped to
`extension-error` / `not-current` / `{ status: "injected", registered: pageRemote.getRegistration(tabId) !== undefined }`.
The saved teardown predicate was the third literal (`:393`); `source.pagePredicate()` replaces it.

#### `inject` (document ready), `trustPrompt`, `acceptSignal`

```ts
// inject: temporary branch
if (temporary) {
    this.prompts.clear(tabId);
    const result = await this.injectSource(this.temporarySource(temporary), tabId, documentId);
    this.temporary.record(temporary, tabId, temporaryOutcome(result));
    return;
}
// saved branch: same guards as today, with isDocumentCurrent(tabId, documentId, (url) => isSavedHostPage(url, host))
//   granted     -> await this.injectSource(this.savedSource(extension, host), tabId, documentId)
//   not granted -> unchanged (disabled grant: nothing; else this.prompts.show(...) unless dismissed)

// trustPrompt: prompt lookup via this.prompts.find(tabId, documentId); every currentDocument(...) call becomes
// this.isDocumentCurrent(tabId, documentId, (url) => isSavedHostPage(url, prompt.host)); the final injection is
// this.injectSource(this.savedSource(current, prompt.host), tabId, documentId).

acceptSignal(tabId: string, data: { mainContext?: boolean; executionContextId?: number }, signal: unknown): boolean {
    if (!signal || typeof signal !== "object") return false;
    const type = (signal as { type?: unknown }).type;
    if (type !== "fetch-cancel" && type !== "fetch-request" && type !== "actions-published") return false;
    const document = this.actionDocuments.get(tabId);
    const contextId = data.mainContext ? data.executionContextId : undefined;
    if (document && typeof contextId === "number") {
        if (type === "fetch-cancel") document.acceptFetchCancel(signal, contextId);
        else if (type === "fetch-request") document.acceptFetch(signal, contextId);
        else document.acceptPublication(signal, contextId);
    }
    return true;
}
```

Controller line budget (hard limit 450): imports 25, helpers and types 10, fields and constructor 18, delegates 22,
lifecycle 32, `isDocumentCurrent`/`clear`/`discardPageExtension`/`dispose`/`setMarker` 38, `trustPrompt` 20,
`reload` + helpers 75, `inject` 24, injection path 105, signals and thin delegates 40 = about 410. If the count passes
430 during implementation, stop and move `reload` (not injection) into its own file; do not leave the controller above
450.

### `BrowserPageRemote.ts`

Replace the public `resetForSiteExtensionReload(tabId)` with:

```ts
/** The page's model is gone (extension torn down or replaced): drop its registration and let the next probe run fresh. */
resetPageModel(tabId: string): void {
    this.clear(tabId);
    this.lateProbeTimes.delete(tabId);
    const generation = this.documentGeneration(tabId);
    if (generation !== undefined) this.probedGenerations.delete(`${tabId}:${generation}`);
}
```

`clear` bumps the generation first, then the probe-bookkeeping for the new generation is cleared, exactly the old order.
Note the old "document became unavailable" cleanup path called `pageRemote.clear` alone; routing it through
`resetPageModel` additionally deletes `lateProbeTimes[tabId]` and a `probedGenerations` key for a generation that was
just created, which cannot exist yet, so nothing observable changes. `probeForSiteExtensionReload` and
`probeAfterSiteExtensionInjection` stay (US-2394 reshapes this class). Remove no other member.

## Implementation plan

Order matters: each step type-checks on its own.

- [x] 0. Confirm US-2392 has landed: `site-runtime-calls.ts` exports the builders in the "Dependency on US-2392" table
      (use its names where they differ) and `SiteExtensionInjection.ts` is gone. If not, stop.
- [x] 1. Create `src/renderer/editors/browser/site-extension-result.ts` (`InjectionResult`, `INJECTED`, `NOT_CURRENT`,
      `extensionError`, `boundExtensionError`, `pageExtensionError`, `interpretInjectionDetail`, `temporaryOutcome`);
      move the helper bodies verbatim from the controller.
- [x] 2. Create `src/renderer/editors/browser/site-extension-source.ts` per "Target shape" (interface, `isSavedHostPage`,
      both implementations, `temporaryExtensionDisplayName` moved from the controller). Add `import { api }` for the
      saved fetch methods.
- [x] 3. Create `src/renderer/editors/browser/SiteActionResults.ts`.
- [x] 4. Rewrite `SiteActionDocument.ts` (deps object, private fields, `run`, `choose`, `acceptPublication`,
      `acceptFetch`, `acceptFetchCancel`, `interrupt`, `resetAfterFailure`, `markInjected`, `actions`). Delete
      `SiteActionSource`. Port bodies from `runAction`, `openActionResult` (choice part), `chooseResult`,
      `acceptActionPublication`, `acceptFetchRequest` and the `fetch-cancel` branch.
- [x] 5. Add `SiteExtensionTrustPrompts` to `site-extension-trust-prompt.ts`.
- [x] 6. Add `BrowserPageRemote.resetPageModel` and delete `resetForSiteExtensionReload` (grep: only the controller and
      the new cleanup call it).
- [x] 7. Create `TemporarySiteExtensionAttacher.ts`.
- [x] 8. Rewrite the controller: remove moved code, add `isDocumentCurrent`, `discardPageExtension`, the source
      factories, `injectSource` / `buildInjection` / `prepareTab` / `createDocument` / `abandonDocument`, the new
      `reload` / `inject` / `trustPrompt` / `acceptSignal`, delegates for the prompts and the attacher; make
      `actionDocuments` private. Replace all `this.clear(tabId); pageRemote.clear; resetForSiteExtensionReload`
      sequences with `discardPageExtension`.
- [x] 9. Grep gates (all must be empty): `selection.kind`, `source.kind`, `kind === "saved"`, `kind === "temporary"` in
      `src/renderer/editors/browser`; `location.hostname ===` outside `site-runtime-calls.ts`;
      `resetForSiteExtensionReload`; `doc.runVersion`, `doc.contextId`, `.fetchRequests`, `.pending =` outside
      `SiteActionDocument.ts`.
- [x] 10. `wc -l` gate: controller at most 450 (target 410), `SiteActionDocument.ts` at most 260, new files within their
      budgets.
- [x] 11. `npm run typecheck` and `npm run lint` (the `eslint.config.mjs` import zones must pass; no `await import()`
      tricks). Check whether the browser folder is in `scripts/typecheck-strict.mjs`; if so no new `!` and no new errors.
- [ ] 12. Manual verification (the implementer cannot launch Persephone; the owner or Claude runs these, with
      `integration-test/tests/browser/site-extensions/saved-site-extensions.test.mjs` and
      `temporary-site-extensions.test.mjs` as the regression suite; list them in the handoff):
      saved: trust prompt shown, Not now dismisses for that document only, navigation clears it, Trust injects, reload
      returns `injected` / `registered`, disabled and no-extension statuses, actions list, run, `choice-required` then
      `chooseResult`, fetch with 4 in flight and the unknown-host error, private session does not inject.
      temporary: attach with inline `source`, with `scriptPath` (file and folder), with a board `sourceProvider`, attach
      to an already-open matching tab, re-attach (revision replace and cleanup errors), detach, reload, a throwing
      script reports a mapped file:line, a private/Tor tab still injects, fetch answers the unavailable text.
- [x] 13. Update the progress checklist; do not mark the epic task `[x]` (epic deferred-review model).

## Concerns / Open questions (resolved)

1. **`isAllowed(documentId)` and `failureStatus(error)` from the review.** Resolved: `isAllowed()` takes no argument and
   the controller's one `isDocumentCurrent` carries the document id; `failureStatus(moment)` takes the three failure
   moments because the divergence is in what happens, not in an error value. Both noted in the epic's "plus whatever the
   plan shows".
2. **Two policy flags (`claimsUnownedPageExtension`, `retainsFailedDocument`).** They preserve real behaviour
   differences the review did not list. Conservative choice: keep them as named members; do not unify. A later task
   could ask whether saved should also keep a cancelled document after a failure (it leaves a stale page marker that
   makes the next attempt return `already-injected`), but that changes behaviour and is out of scope.
3. **`fetchUnavailableReason` before the in-flight cap.** Old order: duplicate id, temporary unavailable, then
   `Too many fetch requests`. Kept: an unavailable source never consumes the in-flight accounting, so a temporary
   extension never sees "Too many fetch requests".
4. **Signal parsing location.** The review names `acceptPublication(items, contextId)`. The document takes the raw
   envelope (`acceptPublication(envelope, contextId)`) so that key-set and item validation live with the state they
   protect and the controller has no protocol knowledge. Validation order and results are unchanged.
5. **Prompt state and temporary attach move out.** The controller cannot reach 450 otherwise (the estimate of a pure
   in-place rewrite is about 470). Both collaborators have one job each (guardrail 3, 4). The controller keeps one-line
   delegates so the 14 external call sites do not change; removing the delegates is a possible later cleanup, not
   part of this task.
6. **Dead `pageIdentityCurrent()` guard dropped** (behaviour point 2 above). Verified by reading: no `await` between the
   `isAllowed()` check and the guard.
7. **Source objects are per injection.** The temporary id is regenerated per injection exactly as before because a
   `TemporarySiteExtensionSource` is created per `injectSource` call. Do not cache sources on the registry entry.
8. **Bridge version.** Nothing here touches `window.persephone`; no `BOARD_BRIDGE_VERSION` bump. Board site scripts keep
   working through `attachTemporary(options, sourceProvider)` (unchanged signature).
9. **Agent-facing error texts must stay identical.** The implementer diffs these against the old code:
   `Extension files could not be read: …`, `Browser target could not be attached for injection.`,
   `A previous page extension could not be cleaned up.`, `The previous page extension could not be cleaned up.`,
   `Extension evaluation failed[ at <file:line>]: …`, `Page-derived extension error: …`,
   `Extension evaluation returned an unexpected result.`, `Extension reload failed.`, `Extension cleanup failed.`,
   `The extension cleanup could not be confirmed; reload the tab to undo page effects.`,
   `The document became unavailable before extension cleanup; reload the tab to undo page effects.`,
   `Fetch is unavailable for temporary site extensions`, `Too many fetch requests`, `Fetch failed`, `Fetch cancelled`,
   and the four i18n keys `browser.siteActionUnknown`, `.siteActionTimeout`, `.siteActionFailure`, `.siteActionFailed`.
   No new `en` catalog keys, so no translation step.

## Acceptance criteria

- `BrowserSiteExtensionController.ts` is at most 450 lines (target 410); no new file exceeds its budget; no other file
  grows past 260 lines (guardrail 3).
- No `selection.kind` / `source.kind` / `kind === "saved"` / `kind === "temporary"` anywhere in
  `src/renderer/editors/browser`; the saved predicate literal exists once (`savedSiteExtensionPredicate`, guardrail 8);
  "is this document current" exists once (`BrowserSiteExtensionController.isDocumentCurrent`) plus the saved-URL rule
  once (`isSavedHostPage`).
- `SiteActionDocument` has no public mutable field; the controller contains no `runVersion`, `contextId`, `timer`,
  `pending`, `fetchRequests`, `lastPublish` or `actionChoices`.
- `grep resetForSiteExtensionReload` is empty; the "clear then reset" sequences are `discardPageExtension` or a single
  `resetPageModel`.
- Invariants of EPIC-247 hold: `SiteExtensionReloadResult`, `SiteActionOutcome` and temporary attach/detach results are
  unchanged; `window.__persephoneSiteExtension` and teardown results (`ok`, `none`, `host-mismatch`, `not-current`)
  unchanged; saved never runs in incognito/Tor, temporary does; prompt behaviour unchanged; fetch limits (4 in flight,
  4096 URL), 60 s action timeout, 2 MiB result cap and 100 ms publish debounce keep their values; teardown order
  (site extensions cancel before the page remote clears) unchanged.
- `npm run typecheck` and `npm run lint` pass; the manual scenarios in step 12 behave as before.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/browser/BrowserSiteExtensionController.ts` | Rewritten around sources; 821 to at most 450 lines |
| `src/renderer/editors/browser/SiteActionDocument.ts` | Owns run, publication, fetch, choice; private fields; deps object; at most 260 lines |
| `src/renderer/editors/browser/site-extension-source.ts` | New: `SiteExtensionSource`, saved and temporary implementations, `isSavedHostPage` |
| `src/renderer/editors/browser/site-extension-result.ts` | New: `InjectionResult`, error bounding, `interpretInjectionDetail`, `temporaryOutcome` |
| `src/renderer/editors/browser/SiteActionResults.ts` | New: carry out a validated action result |
| `src/renderer/editors/browser/TemporarySiteExtensionAttacher.ts` | New: temporary attach, detach, cleanup |
| `src/renderer/editors/browser/site-extension-trust-prompt.ts` | Adds `SiteExtensionTrustPrompts` |
| `src/renderer/editors/browser/BrowserPageRemote.ts` | `resetPageModel` replaces `resetForSiteExtensionReload` |
| `doc/architecture/browser-editor.md`, `doc/architecture/key-files.md`, `doc/architecture/folder-structure.md` | Updated by `/document` at epic completion (new file list; `SiteExtensionInjection` is US-2392's) |

## Files that need NO change

- `src/renderer/editors/browser/TemporarySiteExtensions.ts` (registry API used as is: `attach`, `remove`, `match`,
  `isCurrent`, `record`, `forgetTab`, `list`).
- `src/renderer/editors/browser/temporary-extension-sources.ts` (`resolveTemporaryExtensionSources`,
  `mapTemporaryExtensionErrorLocation`, `validateTemporaryExtensionPath` consumed as is).
- `src/renderer/api/site-extensions.ts`, `src/renderer/api/site-extension-trust.ts`,
  `src/renderer/api/site-extensions-agent.ts`, `src/renderer/api/types/site-extensions.d.ts`,
  `src/shared/temporary-site-extension.ts`, `src/shared/site-extension-actions.ts`,
  `src/renderer/editors/browser/site-extension-actions.ts` (validation and public types untouched).
- Controller callers (public methods keep their names and signatures): `BrowserEditor.ts`, `BrowserEditorView.ts`,
  `BrowserPromptBars.ts`, `BrowserSiteActionsView.ts`, `BrowserWebviewModel.ts`,
  `src/renderer/scripting/api-wrapper/BrowserEditorFacade.ts`, `src/renderer/editors/browser/session/session-site-script.ts`,
  `site-model-call.ts`.
- `src/site-extension-runtime.ts` and `src/site-extension-helpers.ts` (page-side runtime; US-2392 owns its contract).
- Main-process fetch handlers behind `api.fetchSiteExtensionText` / `cancelSiteExtensionFetches`.
- `BrowserAgentGate` and EPIC-240/242 agent-access code (`agent-access.ts` is only read for `isPrivateBrowserSession`).
- `BrowserEditor.onTabReleased` ordering (US-2394 owns the tab-released event).

## Implementation notes

Line counts: `BrowserSiteExtensionController.ts` 811 to 424; `SiteActionDocument.ts` 112 to 249; new `site-extension-source.ts` 135,
`site-extension-result.ts` 66, `SiteActionResults.ts` 35, `TemporarySiteExtensionAttacher.ts` 105 (budget 100);
`site-extension-trust-prompt.ts` 27 to 120 (budget 110). `BrowserPageRemote.resetPageModel` replaces `resetForSiteExtensionReload`.
Gates: typecheck, lint, all step 9 greps (the only `selection.kind` hits are unrelated, in `browser-profile.ts`) and step 10 line counts pass.

Deviations: (1) the two budget overruns above (5 and 10 lines) come from doc comments and the `dispose` method;
(2) `SavedSiteExtensionSource.isAllowed` passes `this` (the copied host sets) to `siteExtensionTrust.isGranted`, matching the old
document check exactly; (3) `prepareTab` takes no `documentId` (unused); (4) tuning constants were named in
`SiteActionDocument` and the controller's reload (same values); (5) `attachTemporary`/`detachTemporary` are plain delegates
returning the attacher's promise. Step 12 (manual verification) is not run: the implementer cannot launch Persephone.
