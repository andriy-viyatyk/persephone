# Browser site extensions

Site actions, saved and temporary site extensions, and their cross-host fetch.

## Site extension actions

The site runtime retains action handlers in its main world and publishes bounded metadata over the
existing AiVision binding. Main forwards execution-context identity; `SiteActionDocument` accepts
only the current main-frame context for a tracked, trusted injected document. Publication during
injection is held until evaluation succeeds. Navigation, reload, tab closure, disposal and trust
changes invalidate the state. The toolbar and browser facade share the same run and choice paths;
result validation happens before dispatch to existing editors. On a routed page (Tor or a proxy) a
result must not leave the route (`SiteActionResults.ts`): a `url` opens as a tab of the same page,
`video` and `links` results are refused with a message, and a `markdown` result opens as source,
because the preview loads remote images directly. A page shares its extension's main
world, so the grant authorizes that page context, not an independently authenticated script.

## Site extensions

The renderer-side `SiteExtensionStore` reads immediate child folders from the configured
`site-extensions.path`, or defaults to `<userData>/data/site-extensions`. Each extension has a
manifest and a script. The store validates the manifest and exact HTTPS host names, caches the
manifest index against modification time, and reads the script fresh for each injection. If valid
extensions claim the same host, none of those claims is selected for injection. A manifest script
path is resolved relative to its extension folder and rejected when its normalized path leaves that
folder. This is a lexical check; a symlink inside the extension folder can still point outside it,
so this path check is not a filesystem sandbox.

`BrowserSiteExtensionController` coordinates saved and temporary extension injection for each
completed document through one path over `SiteExtensionSource` (saved and temporary implementations in
`site-extension-source.ts`); the page-visible runtime names and every host-to-runtime call expression live in
`shared/site-runtime-contract.ts` and `site-runtime-calls.ts`. Temporary source resolution is delegated to `temporary-extension-sources.ts`,
which validates absolute paths and reads either one script, an explicitly ordered file list, or the
direct `.js` files in a folder sorted by name. It also records each source's line range so an
injection error can be mapped back to its original file. The controller selects between saved and
temporary extensions; each source's `isAllowed()` holds its privacy and trust policy, and
`SiteActionDocument` handles page actions and fetch requests. Incognito and Tor
pages are skipped for saved extensions; temporary extensions can run there when explicitly
authorized by the agent. A matching saved extension runs in the page's
main world through CDP `Runtime.evaluate`, with the standalone site-extension runtime loaded before
the extension script; this path is not subject to the site's script CSP. Saved extensions do not run until
the user trusts them. Trust is owned by the main process and persisted separately from extension
folders. A grant records the extension id and its exact host set, so changing that set requires
consent again. Binding trust to the configured folder means changing the folder clears all grants.
The browser's in-page prompt offers Trust and Not now; Not now suppresses the prompt for that tab
until its next navigation. Trusting evaluates the matching extension in that document immediately.
An agent may trust an extension it built on the user's request and should tell the user. For
downloaded, received, or unknown-origin extensions, the user decides unless they ask the agent to
review the script and trust it for them. Page content cannot authorize trust.
The prompt is document-scoped, so a stale bar cannot grant trust after navigation or extension
changes.

Saved extensions may also declare up to 32 `requestRules`, each with a `match` pattern and the
`block` action. The process-neutral validator and compiler live in
`src/shared/site-extension-request-rules.ts`; rules are included in the persisted grant, and an
ordered rule change requires renewed consent. These rules are independent of the injected script:
the browser trust bar lists their patterns, and temporary test extensions cannot declare them.

`SiteExtensionStore.activeRequestRulesSnapshot()` builds the renderer snapshot from valid,
non-conflicting manifests whose current host and ordered rules are granted. The renderer publisher
waits for settings, the store root and trust state, then serializes its own pushes through
`SerialQueue`. A browser tab holds its initial navigation until the first push is acknowledged. If
initialization fails, it logs the failure and loads without rules; request blocking is a convenience,
not a security boundary. Each renderer window has its own queue, while every push replaces the
process-wide main snapshot. Cross-window publication ordering has not been verified, so a stale
window snapshot can replace a newer one until that behavior is coordinated or tested.

The main-process `SiteExtensionRequestService` validates and compiles each replacement snapshot,
then owns the session's sole `webRequest.onBeforeRequest` listener. `browser-service.ts` registers
that listener from `will-attach-webview` for persistent browser-profile partitions, before the guest
starts loading; it does not create profile sessions during startup. The handler skips main-frame
requests and only evaluates requests attributed to a live webview in a non-private session whose
committed top-level URL is HTTPS. It selects rules by that top-level hostname, then tests the full
request URL, which includes requests from frames. Incognito and Tor, real popup windows, and
requests without a webContents id pass through. Rules only block; they do not redirect or synthesize
responses. Electron's attribution of cross-origin and out-of-process iframe requests to the expected
webContents remains an integration-test assumption. Trust or manifest changes take effect after the
corresponding snapshot is published; already-requested resources need a reload, and manifest edits
are observed on the store's next refresh rather than by a filesystem watcher.

The extension script publishes `window.__aiVision` through the injected runtime's `expose()` API.
The regular page-model probe then registers that shape with the browser editor. `refresh()` signals
the probe again when an extension exposes its model after the initial load probe. Injection is
tracked per document to avoid rerunning on duplicate load events. The `app.siteExtensions` agent
service can scaffold and list extensions, remove one with confirmation, and reload the trusted
extension in the active browser document without reloading the site. In-place reload runs the old
script's registered disposers, clears its remote model, reads the script again, and uses the same
trust, host, enabled, and privacy gates as normal injection. Trust or enabled-state changes do not
remove code already running in an open document; navigate or reload that document to apply them.

### Temporary test extensions

`TemporarySiteExtensions` is owned by the page's `BrowserSiteExtensionController`, outside browser
restore data and tab state. The browser facade validates the caller's private-page access before
delegating attach, detach, or list. Entries are held only in renderer memory and disappear with the
browser page. Host rules use the separate `shared/temporary-site-extension` authority parser: exact
HTTP(S) hostname and effective port, with an explicit-port match taking precedence over a no-port
default rule. The controller selects a matching temporary entry before saved trust, privacy, or
saved-store checks; a temporary error does not fall back to saved injection.

Saved and temporary sources share the same guarded injection pipeline and `SiteActionDocument`.
The document's discriminated source policy retains saved grant and non-private requirements, while
temporary policy checks the live entry revision and document URL and permits agent-authorized
Incognito and Tor tabs. The runtime receives the validated, frozen `params` value through the
injection expression's lexical scope. Temporary fetch requests are answered unavailable in the
renderer before the existing main-process broker call; the saved broker and grant checks are
unchanged. Detach invalidates the registry entry first, cancels its document resources, disposes the
runtime in a matching current document, and clears remote registration. Cleanup errors are returned
per tab because arbitrary page effects cannot always be reversed.

Temporary entries have no page-level UI (a marker bar was removed by user decision): the agent
reads `testExtensions` (`injectedTabs`, `failedTabs` with errors), and an injected script that exposes a
model shows the ordinary site-extension indicator in the address bar. Rules apply to internal browser tabs, including tab-disposition links and `window.open`,
but not separate `BrowserWindow` pop-ups; that target integration is tracked independently.

The renderer trust mirror receives authoritative snapshots over IPC. The main-process trust service
serializes file mutations and broadcasts updates to every application window. Renderer management
helpers keep folder removal and trust revocation together, while the Tools & Editors hub's Site
extensions tab lists validation status, host conflicts, trust state, and management actions.

## Site extension cross-host fetch

The manifest's separate `fetchHosts` set is part of the folder-bound grant; legacy grants migrate
to an empty set, and either host set changing requires consent again. The main-world runtime sends
bounded `fetch-request` signals through the existing binding. `BrowserSiteExtensionController`
associates them with the current trusted document and context; the guarded main broker checks the persisted grant
for each HTTPS destination and redirect. The request goes out on the **page's own session**
(`BrowserGuestRegistry.pageSession(key, sender)` resolves the tab or popup key the renderer sends to
the partition of the page that sender hosts; a key of a page that sender does not host is refused), so a Tor page or a proxied
profile keeps its route — it never uses Node's global `fetch`. It is cookieless
(`credentials: "omit"`, `cache: "no-store"`), with a ten-second deadline, three redirects, four
requests per tab, and an 8 MiB decoded UTF-8 limit. Lifecycle invalidation cancels requests and
discards late results. No DNS filtering or pinning is performed, and the shared page world can use
the extension's granted capability — through its own route, to the granted hosts only. Trust changes
abort outstanding fetches.
