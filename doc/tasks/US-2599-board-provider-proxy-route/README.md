# US-2599: Own content provider, proxy address, boards on routed pages

## Status

**Status:** Completed
**Priority:** High
**Epic:** [EPIC-279](../../epics/EPIC-279.md)
**From:** [EPIC-271](../../epics/EPIC-271.md), [EPIC-278](../../epics/EPIC-278.md),
[backlog](../backlog.md#follow-ups-from-epic-278-private-pages-and-guests)

## Goal

A board can read its own content provider with `content.open()`. A proxy that a board names passes the same network check as a target address.
An installed board gets the content of a Tor or proxied page only when the user says so.

## Background

### 1. `content.open()` and the board's own provider

- `editors/board/model/BoardContentResources.ts` `open`: a board scheme resolves through `createBoardSchemeHooks`
  (`api/boards/custom-editor-registry.ts`) to the descriptor `{ provider: { type: "<board type>", config: { url } }, transformers: [] }`.
  The type is not `file`, `http`, `data`, `mneme` or `guide`, so the last branch always throws "does not expose a path". This holds for every
  board scheme, also the board's own. Confirmed in the code.
- Owners of "whose is it": `isAcceptedBoardSchemeForRoot` (`content/scheme-registry.ts`) for the scheme; the provider factory
  (`content/board-provider-factory.ts`) binds a `ProxyProvider` to the root that registered the type.
- `stat()` without `size` is allowed by the provider contract (`module-service-host/provider-operations.ts` answers `{ exists: true }` when the
  provider has no `stat`). `content.open()` returns `size`, so it needs one. `content-providers.md` already says that `content.open()` resolves
  the size with `stat()`.
- Reading works already: `content/pipe-resource-server.ts` uses `readRange` when the service has it, else `readBinary` (256 MB limit). Main
  (`registerBoardPipeResource`) checks that the host owns the root and that the board is trusted; no file path is involved.
- Guides promise more than works: `agents/boards/integration-tier.md` and `doc/architecture/content-pipeline.md` say "registered board schemes".
- Published boards: `torrent-viewer` `app.js` `downloadFile` calls `content.open()` on its own `torrent:` link, so **Download** of a torrent file
  always fails today. Its `stat` returns a size. `audio-player` passes playlist links that can belong to other boards; those stay refused.
  `ssh`, `ftp`, `kudu` do not call `content.open()`.

### 2. `persephone.fetch({ proxy })`

- `api/node-fetch.ts` `doFetch` `prepare()` calls `assertBoardNetworkAllowed` (`shared/board-network-guard.ts`) for the **target** only.
  `route.host:route.port` is never checked, and `api/proxy-tunnel.ts` calls `net.connect(route.port, route.host)`, which looks the name up again.
  So a board with `network: "internet"` can connect to loopback and LAN services, and send them bytes it chooses (SOCKS credentials, host).
  A board with `network: "full"` and no `appScripting` can name the app's MCP port as a proxy.
- The guard already answers every rule for a URL: network off, private ranges for `"internet"`, the MCP address and port without `appScripting`,
  and it returns the checked addresses; `pinnedLookup` connects to them.
- `parseProxy` uses a non-special URL scheme for SOCKS, so `socks5://2130706433:1080` stays unnormalized. An `http:` URL normalizes it.
- The MCP comparison is by address string. `[::ffff:127.0.0.1]` reaches the loopback MCP server and does not match `127.0.0.1`; this is true for a
  **target** URL too.
- Redirects: `doFetch` passes the same `route` to each hop.
- Other ways a board names an address: target URLs of `fetch` and `content.open()` (checked); `tor: true` (Persephone's Tor, stays); HTTP(S)
  sources through a page session (user's route, stays); browser sessions (hosts declared in the manifest, profiles are the user's);
  `openRawLink` (opens a visible page, not a board request); services and `execute` (unrestricted by design, shown in the trust dialog);
  the frame itself (CSP `connect-src 'self'`); file paths that name another computer are US-2596. No other proxy parameter exists.
- Published boards and bundled boards: none passes `proxy` to `persephone.fetch` (`torrent-viewer` has its own SOCKS setting in its service;
  `rest-client` passes no proxy). `app.fetch` and proxies that the user set in Settings are not affected: they have no board policy.

### 3. Installed boards and routed pages

- `mayLoadDirectly(page)` (`api/pages/page-source-session.ts`) is the one predicate for a routed page.
- EPIC-278 decided that bundled boards may take routed content (`CapabilitiesClient.bundledProvider`: platform or `boardRegistry.isBundled`).
  `diagram.edit` is refused for every provider. This task keeps both.
- All editor switches go through `PageModel.switchMainEditor` -> `editors/base/editor-switch.ts` `switchMainEditor` -> a strategy. Callers:
  the toolbar switch (`PageToolbarView.onSwitch`, also the `+` segment and the placeholder pages of US-2598), **Open with** of an open page
  (`ui/link-menus/open-with-editor.ts` `openWithEditor`), `page.editorSwitches.switchTo` (`scripting/ai-vision/page-editor-switches.ts`),
  Board Info (`BoardInfoEditorModel.openBoard`, `register`, `autoSwitchToNatural`), and built-in callers that only switch to built-in editors
  (`PageNavigator`, `FileDiffBodyView`, `open-env-vars.ts`). The app has no command palette entry, drag and drop or other menu that switches.
- **The EPIC-278 sentence "a board does not get the text by itself" is true for capabilities, not for a file mask at open.**
  `content/resolvers.ts` picks `editorCatalog.resolveFile(...)`, which can be an installed board, also when the link carries a routed record
  (Downloads popup **Open in Persephone**; a local file link clicked in a routed page).
- Claimed downloads (`browserUrlMasks`) pass the board as an explicit target. That is documented behaviour (`agents/boards/services.md`): the
  user clicks a download, the board gets the address and reads it through the page's session. Unchanged.

## Implementation plan

Do this after US-2596 (it changes the start of `BoardContentResources.open`; keep its check) and after US-2598.

### A. Own content provider

1. `src/renderer/content/providers/ProxyProvider.ts`: change `private readonly boardRoot: string` to `readonly boardRoot: string` in the
   constructor, with the comment `/** The board whose module service serves this provider. */`.
2. `src/renderer/editors/board/model/BoardContentResources.ts`:
   - Import `isAcceptedBoardSchemeForRoot`, `ProxyProvider` (`../../../content/providers/ProxyProvider`) and `BoardRoot`
     (`../../../../shared/board/board-root`).
   - Add above the class:

     ```ts
     /** The board's own scheme, served by the board's own provider: its service already holds what this serves. */
     function isOwnProviderPipe(link: string, pipe: IContentPipe, boardRoot: string): boolean {
         return isAcceptedBoardSchemeForRoot(link, boardRoot) && pipe.provider instanceof ProxyProvider
             && BoardRoot.tryFrom(pipe.provider.boardRoot)?.equals(boardRoot) === true
             && pipe.toDescriptor().transformers.length === 0;
     }
     ```

   - In the last branch of `open`, throw "does not expose a path" only when `!isOwnProviderPipe(link, pipe, boardRoot)`. The `service`
     check stays first:

     ```ts
     } else if (!["http", "data", "mneme", "guide"].includes(descriptor.provider.type)) {
         if (!boardRegistry.grant(boardRoot)?.allows("service")) throw BoardGrant.deny("service");
         if (!isOwnProviderPipe(link, pipe, boardRoot)) throw new Error("This registered content provider ... (text unchanged)");
     }
     ```

   - The rest (stat, size check, registration, `isCurrent` checks, release) is unchanged.

### B. The proxy is a destination

3. `src/shared/board-network-guard.ts`:
   - Add a private helper and use it on both sides of the MCP comparison (`addresses.some(... mcpAddresses ...)`):

     ```ts
     /** The address that a connection really reaches: IPv4 written as IPv6, and the unspecified IPv4 address. */
     function reachedAddress(address: string): string {
         const value = address.toLowerCase();
         const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(value);
         if (hex) {
             const [high, low] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
             return reachedAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
         }
         if (value.startsWith("::ffff:")) return reachedAddress(value.slice(7));
         return value === "0.0.0.0" ? "127.0.0.1" : value;
     }
     ```

     `isPrivateAddress` is unchanged.
   - Add:

     ```ts
     /** A proxy that a board names is its destination: the rule of a target, and only the checked addresses are connected to. */
     export async function assertBoardProxyAllowed(
         host: string, port: number, policy: BoardNetworkPolicy,
         dependencies: Parameters<typeof assertBoardNetworkAllowed>[2],
     ): Promise<{ host: string; addresses: BoardNetworkAddress[] }> {
         // An http: URL writes every IPv4 spelling (decimal, hex, short) as dotted numbers.
         const url = new URL(`http://${host.includes(":") ? `[${host}]` : host}:${port}/`);
         const addresses = await assertBoardNetworkAllowed(url, policy, dependencies);
         return { host: url.hostname.replace(/^\[|\]$/g, ""), addresses };
     }
     ```

     A host that is no URL host (an IPv6 zone id) throws here, so nothing is connected.
4. `src/renderer/api/proxy-tunnel.ts`:
   - Both members of `ProxyRoute` get `addresses?: BoardNetworkAddress[]` ("checked addresses of `host`; no second lookup"). The field is data,
     so it is part of the `agentFor` cache key and a board never shares an agent with an unpinned route.
   - Add and use in `openSocksTunnel` and `openHttpTunnel` instead of `net.connect(route.port, route.host)`:

     ```ts
     function connectProxy(route: ProxyRoute): import("net").Socket {
         return net.connect({ host: route.host, port: route.port,
             ...(route.addresses ? { lookup: pinnedLookup(route.addresses) as typeof import("dns").lookup } : {}) });
     }
     ```

     Import `pinnedLookup` and the type from `../../shared/board-network-guard`.
5. `src/renderer/api/node-fetch.ts` `doFetch`:

   ```ts
   const prepare = async (): Promise<{ addresses?: BoardNetworkAddress[]; route?: ProxyRoute }> => {
       if (!boardPolicy) return { route };
       const dependencies = { lookup: dns.lookup, isIP: net.isIP };
       let checked = route;
       // Persephone's own Tor is not the board's choice. A named proxy is checked before anything else is asked.
       if (route && !("viaTor" in route)) {
           checked = { ...route, ...await assertBoardProxyAllowed(route.host, route.port, boardPolicy, dependencies) };
       }
       const addresses = await assertBoardNetworkAllowed(urlObj, boardPolicy, dependencies,
           { resolveNames: !(route && "viaTor" in route) });
       return { route: checked, ...(route ? {} : { addresses }) };
   };
   ```

   Use `pinned.route` for `agentFor(...)`. Keep passing the original `route` to the recursive `doFetch`, so every hop is checked again.
   `isPinnedBoardRequest` still tests `!route`.

### C. Installed boards and routed content

6. New `src/renderer/api/boards/routed-content.ts` (imports only `board-registry`), the owner of "which board may take routed content":

   ```ts
   import { boardRegistry } from "./board-registry";

   /** A board the user installed can load from the network, so routed content is not given to it by itself. */
   export function mayTakeRoutedContent(boardRoot: string): boolean {
       return boardRegistry.isBundled(boardRoot);
   }
   ```

   `CapabilitiesClient.bundledProvider` uses it: `return !!root && mayTakeRoutedContent(root);`. Add the file to
   `doc/architecture/key-files/` (boards page).
7. `src/renderer/editors/base/editor-switch.ts`: the question, at the one place every switch passes.

   ```ts
   /** Who asked for the switch. Anything that does not say "user" is a script or an agent. */
   export type SwitchCaller = "user" | "script";

   export async function switchMainEditor(page: PageModel, newEditorId: string, by: SwitchCaller = "script"): Promise<void> {
       const oldEditor = page.mainEditor;
       if (!oldEditor || oldEditor.editorId === newEditorId) return;

       const candidate = editorCatalog.getSwitchCandidate(oldEditor, newEditorId);
       const strategy = editorSwitchStrategies.firstMatch(oldEditor, candidate);
       if (!strategy) throw new Error(`No editor registered for id: ${newEditorId}`);
       const { boardRoot } = candidate;
       if (boardRoot && !mayLoadDirectly(page) && !mayTakeRoutedContent(boardRoot)) {
           const name = candidate.displayLabel ?? candidate.label;
           if (by !== "user") {
               throw codedError("routed-page", `routed-page: this content came from a Tor or proxied page, and the board "${name}" `
                   + "may load content over the direct connection. Only the user can switch the page to it.");
           }
           const answer = await showConfirmationDialog({
               title: t("board.routedContentTitle"),
               message: t("board.routedContentQuestion", { name }),
               buttons: [{ id: "Open board", label: t("board.openBoard") }, dialogButton(DialogButton.cancel)],
           }, editorRaiser(oldEditor));
           // The page can have moved on while the question was open.
           if (answer !== "Open board" || page.isDisposed || page.isInert || page.mainEditor !== oldEditor) return;
       }
       await strategy.run(page, oldEditor, candidate);
   }
   ```

   Cancel has the focus (`initialConfirmationButton`). The question is asked on every such switch; nothing is remembered.
8. `PageModel.switchMainEditor(newEditorId: string, by?: SwitchCaller)` passes `by` through; `IPageHost.switchMainEditor?` gets the same
   signature (type import).
9. Pass `"user"` from: `PageToolbarView.onSwitch`; `openWithEditor`; `BoardInfoEditorModel.openBoard` and `register` (both `switchMainEditor`
   calls that open a board). `PageEditorSwitchesNode.switchTo` stays without it. `autoSwitchToNatural` stays without it (built-in editors).
10. `page-editor-switches.ts`: add to the `help` of `switchTo`: "A page with content from a Tor or proxied page refuses a board that the user
    installed with `routed-page`; the user switches it in the toolbar." The same sentence goes into `api/types/page-editor-switches.d.ts`.
11. `src/renderer/content/resolvers.ts`, file fallback: a routed link does not open an installed board by its file mask.

    ```ts
    // before
    data.target = data.target
        || editorCatalog.resolveFile(data.url!, effectivePathOf(data.url!))
        || EditorId.monaco;
    // after
    data.target = data.target || defaultEditorOf(data) || EditorId.monaco;
    ```

    ```ts
    /** The editor a file opens in. Content of a routed page gets a built-in editor instead of an installed board. */
    function defaultEditorOf(data: ILinkData): string | undefined {
        const path = effectivePathOf(data.url!);
        const editorId = editorCatalog.resolveFile(data.url!, path);
        const boardRoot = editorId ? parseBoardEditorId(editorId) : null;
        const routed = !!(data.sourceSession && data.sourceSession.route);
        return boardRoot !== null && routed && !mayTakeRoutedContent(boardRoot) ? editorRegistry.resolveId(path) : editorId;
    }
    ```

    Only the record that the link carries counts, not the focused page: an Explorer click on the user's own file does not change.
    The user can then choose the board in the toolbar and is asked.

### D. Text, version, types

12. `src/shared/i18n/en/board.ts`, two new keys (`board.openBoard` and Cancel are reused):
    - `routedContentTitle`: "Open this content in a board?"
    - `routedContentQuestion`: "This content came from a Tor or proxied page. The board \"{name}\" may load content over your direct
      connection." (note: "`{name}` is the board's displayed name. Tor is a product name.")

    The `routed-page` refusal is agent-facing English, like `permission-denied`; it is not translated.
13. `src/shared/board-bridge-version.ts`: **next version**, history line: "makes persephone.content.open() read the schemes of the board's own
    content provider, and checks the proxy of persephone.fetch() against the board's network and appScripting permissions; window.persephone is
    unchanged." Add the same to `assets/guides/agents/boards/bridge-versions.md`; a board that relies on `content.open()` of its own scheme
    declares that `minBridgeVersion`. Board pages can notice the routed-page question only as a user choice; no bridge call changes for it.

## Documentation to update at the end of the epic

- `assets/guides/agents/boards/integration-tier.md`: `content.open()` reads the schemes of the board's own provider only; `stat` must give `size`.
- `assets/guides/agents/boards/services.md`, `assets/guides/boards/content-providers.md`: the same, at the provider contract.
- `assets/guides/agents/boards/permissions.md`, `agents/boards/theme-and-assets.md`: the proxy address follows `network` and `appScripting`.
- `assets/guides/boards/trust-and-permissions.md`: the proxy rule, and the question before an installed board gets routed content.
- `assets/guides/editors/browser/network-and-agent.md`: installed boards on pages taken out of a Tor or proxied page.
- `assets/guides/scripting/api/page.md`: `switchTo` refuses with `routed-page`.
- `assets/guides/whats-new.md`: one entry for the three fixes.
- `doc/architecture/content-pipeline.md` (board content resources) and `pages-architecture.md` (private and routed pages): the new rules.

## Tests

The tests and fixtures are written; see "Test results". A control passes before and after the change.

### `integration-test/tests/boards/permissions/content-open.test.mjs`

New fixtures under `integration-test/fixtures/boards/content-open/` (copy the `none` manifest and its `index.html`; no `fileMasks`):

- `own-provider/`: `service: true`, `"service": "service.mjs"`, `contentProviders: [{ "type": "test/us2599", "schemes": ["us2599own"] }]`.
  `service.mjs` calls `persephone.providers.register("test/us2599", { readBinary, stat })`: `readBinary({ url })` returns the bytes of
  `own ${url}`; `stat({ url })` returns `{ exists: true, size }` of the same bytes, and `{ exists: true }` when the URL ends with `/nosize`.
- `other-provider/`: the same with type `test/us2599-other`, scheme `us2599other`.

1. **"content.open: a board reads the scheme of its own provider and no other"** (`requires: ["launch"]`). Trust `own-provider`,
   `other-provider`, `none`; open the first. `ctx.waitFor` on `openInBoard(own, "us2599own://a")` until `text` is `own us2599own://a` with an
   empty error. `us2599other://a`: error contains "does not expose a path". `us2599own://x/nosize`: error contains "usable resource size".
   In the `none` board, `us2599own://a`: error contains `permission-denied: "service"`. Today the first call fails with "does not expose a path".

Proxy tests (same file; `fetchInBoard`, `withRoute`, and `startHttpConnectProxy` / `startSocks5Proxy` of `capabilities/proxy/helpers.mjs`
with `fixtureUrl: ctx.httpUrl("/")`):

2. **"persephone.fetch: an internet board cannot name a local proxy"**. Board `internet`, target `http://192.0.2.1/x`. For each proxy
   `http://127.0.0.1:P`, `P-socks` as `socks5://127.0.0.1:S`, `127.0.0.1:S`, `http://localhost:P`, `socks5://[::1]:S`,
   `socks5://2130706433:S`, `http://[::ffff:127.0.0.1]:P`: the error contains `permission-denied: "network"` and both proxies report
   `connectionCount` 0. No private LAN address is used. Today the proxies are connected to.
3. **"persephone.fetch: the MCP port as proxy needs appScripting"**. Board `full`; the port of the isolated test app only: the `mcp.port`
   setting, or the port of the test host (`MCP_URL`) when the setting holds a default; the test first asserts it is neither 7865 nor 7965.
   The mapped target sends the `Host` header that the server accepts. Proxies
   `http://127.0.0.1:port`, `socks5://localhost:port`, `http://[::ffff:127.0.0.1]:port`, and the target `http://[::ffff:127.0.0.1]:port/mcp`
   without a proxy: each error contains `permission-denied: "appScripting"`. Today they connect to the MCP server.
4. **"persephone.fetch: a full board keeps its loopback proxy"**. Board `full`, target `ctx.httpUrl("/guarded?m=<uuid>")`, through the HTTP
   proxy (by `localhost`, which the proxy serves only on 127.0.0.1) and the SOCKS proxy with `user:pass@` credentials: both answer
   `guarded <uuid>`, and the SOCKS record holds the credentials. A control; it passes today.
5. **"persephone.fetch: a named proxy is connected at the address that was checked"**. Inside `withRoute`; extend `INSTALL_LOOKUP` to match
   `/us2548|us2599/` and to answer `us2599-proxy.invalid` in `dns.promises.lookup` with `127.0.0.1` (its `dns.lookup` stays refusing). Board
   `full`, proxy `http://us2599-proxy.invalid:P`: the reply is `guarded <uuid>` and `localLookups` is exactly `us2599-proxy.invalid`. Today the
   connect looks the name up again with `dns.lookup` and fails.
6. **Rewrite** "content.open: persephone.fetch looks a name up locally through a proxy, not through Tor": its named proxy is loopback, which is
   now refused before the target is looked up. Use `{ proxy: "http://192.0.2.1:9" }` (public by the rule, never connected because the target
   `us2548-private.invalid` is refused). The assertions stay.

### `integration-test/tests/browser/profiles/routed-content.test.mjs`

New fixture board `integration-test/fixtures/boards/routed-switch/`: no permissions, `fileMasks: ["*.us2599"]`,
`contentMasks: ["US2599-ROUTED"]`, `editorKind: "content-host"`, `editorName: "US-2599 Viewer"`, a static `index.html`. Trust it with
`trustFixtureBoard`, untrust in `finally`. Use `withSource` (a View Source page of a proxied profile), `clickSwitch` of
`editors/switching/helpers.mjs` and `waitForBoardDialog`.

7. **"routed content: a script cannot switch the page to an installed board"**. Set the content to `US2599-ROUTED`; take the board id from
   `editorSwitches.options`; `switchTo(id)` rejects with `routed-page`, `editor.id` stays `monaco`, and no dialog is open. Today it switches.
8. **"routed content: the user is asked before an installed board gets the page"**. `clickSwitch`; dialog "Open this content in a board?";
   `dialogs[0].click ["Cancel"]`: still `monaco`. Click again, choose "Open board": the editor is the board. Switch back to `monaco` and click
   again: the question appears again. Today there is no dialog.
9. **"routed content: a bundled board takes the page without a question"**. Content `{"type":"rest-client","requests":[]}`; `switchTo` the
   `rest-client` option succeeds. A control; it passes today.
10. **"routed content: a file link does not open in an installed board by itself"**. Write `us2599-linked.us2599` to a fixture path; make the
    source page a link list (`asLinkList`) with that path as `href`; double-click the row. The new page's editor is `monaco` and its summary
    says `routed`. Then switch with the toolbar: the question appears. Today it opens in the board.
11. Control inside 8: the same content on an ordinary new page switches by `switchTo` with no question.

Not tested: **Open in Persephone** of the Downloads popup (same resolver path as test 10).

## Test results

Run on the unfixed code (dev target, 0 skipped).

| Test | Result | Reason |
|------|--------|--------|
| content.open: a board reads the scheme of its own provider and no other | fails | "does not expose a path" for its own scheme |
| persephone.fetch: an internet board cannot name a local proxy | fails | connected to the loopback proxies ("Proxy closed the connection.") |
| persephone.fetch: the MCP port as proxy needs appScripting | fails | all four attempts reached the test app's MCP server |
| persephone.fetch: a full board keeps its loopback proxy | passes | control |
| persephone.fetch: a named proxy is connected at the address that was checked | fails | second lookup: `getaddrinfo ENOTFOUND us2599-proxy.invalid` |
| content.open: persephone.fetch looks a name up locally through a proxy, not through Tor (rewritten) | passes | control |
| routed content: a script cannot switch the page to an installed board | fails | no refusal, the page switched |
| routed content: the user is asked before an installed board gets the page | fails | no question appears |
| routed content: a bundled board takes the page without a question | passes | control |
| routed content: a file link does not open in an installed board by itself | fails | the new page's editor is the installed board |

A failing test stops at its first assertion, so the later steps of the `content.open` and routed tests have not run yet.
The mapped-address MCP bypass also works for a **target**: with `Host: 127.0.0.1:<port>`, which a board can set in `fetch` headers, the request
passes the server's host check and the server answers it.

### After the fix

`npm run typecheck` and `npm run lint` pass. Bridge version: 1.88.0.

| Selection | Result |
|-----------|--------|
| `boards/permissions` "persephone.fetch" | 5 passed, 0 failed, 0 skipped |
| `boards/permissions` "content.open" | 9 passed, 0 failed, 0 skipped |
| `browser/profiles` "routed content" | 14 passed, 0 failed, 0 skipped (the first run: 12 passed, 2 failed on the leftover toast) |
| `capabilities/proxy` "shorthand SOCKS5" | 1 passed |
| `capabilities/proxy` "HTTP CONNECT carries" | 1 passed |

### Deviations from the plan

- `editors/base` must not import `api/boards` (ESLint zone). `EditorCandidate` got `takesRoutedContent`, which the board editor source sets
  with `mayTakeRoutedContent`; `switchMainEditor` asks when a board candidate does not have it.
- `routed-content.test.mjs`: the helper `answerSwitch` closes toasts first. A "Failed to load image" toast that an earlier test of the file
  leaves covered the switch.
- The `doc/architecture/key-files/` line for `routed-content.ts` is left to the documentation step of the epic.

## Concerns and decisions

- **`stat` without `size`:** `content.open()` keeps refusing it. It promises `size`; reading up to 256 MB at open to learn it would be hidden
  and slow. The board owns the provider and can add `size`.
- **Which scheme:** own scheme and own provider. A script-registered scheme that points at a board's provider is refused. Another board's scheme
  stays refused; its service holds credentials that the calling board must not use.
- **Which boards are asked about:** every board that is not bundled, whatever its permissions. A board without `network` can still reach the
  network through `openRawLink`, a service or `execute`; EPIC-278 uses the same line for capability providers.
- **File mask at open:** covered by step 11, because EPIC-278 states the rule and the code did not hold it. No question at open: a built-in
  editor opens, and the switch asks.
- **Claimed downloads:** kept. The user clicks the download, the board gets an address, reads it through the page's session, and boards are told
  (`privateSession`). A board with `network` can still send that address directly; this is the documented limit.
- **Restore, duplicate, move to another window:** a routed page that already shows an installed board is not asked again. It is not a switch,
  and the board has had the content.
- **Session-only (Incognito or Tor) pages:** judged, not changed. Persephone keeps the page, its drafts and board page state in memory
  (`PageModel.attach` marks every editor). A board can itself save what it reads (`persephone.storage`, variables, files with `fileSystem`,
  log); that is what trusting a board means.
- **An agent that drives the window** (clicks the toolbar and the dialog) acts as the user, as with every dialog. On a user's private page the
  dialog is marked, and the agent cannot answer it.
- **Address ranges:** `isPrivateAddress` is unchanged. A public IPv4 address written as IPv6 (`::ffff:hex`) stays refused for `"internet"`.
- **Races:** the only new wait before a write is the dialog; the page is checked after it (step 7). `BoardContentResources.open` keeps its
  `isCurrent` checks. A board renamed or replaced gets no own-provider pipe until the registries name its root again.
- **Production bundle:** no new `require`; `pinnedLookup` is a static import.

## Acceptance criteria

- [x] `content.open()` returns a resource for a link of the board's own provider with `service`; other boards' links stay refused.
- [x] With `network: "internet"` a loopback, private or link-local proxy, in any spelling, is refused before a connection is made.
- [x] The MCP port as proxy or target needs `appScripting`, also with `network: "full"` and also written as `::ffff:127.0.0.1`.
- [x] A named proxy is connected at the checked address, without a second lookup; Tor and user-configured proxies work as before.
- [x] A routed page asks the user before an installed board gets it, on every switch; scripts and agents get `routed-page`.
- [x] Bundled boards switch as before. A routed link does not open in an installed board by its file mask.
- [x] Bridge version raised; the two messages added; `npm run typecheck` and `npm run lint` pass; the tests above pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/board/model/BoardContentResources.ts` | own-provider rule |
| `src/renderer/content/providers/ProxyProvider.ts` | `boardRoot` readable |
| `src/shared/board-network-guard.ts` | `assertBoardProxyAllowed`, `reachedAddress` |
| `src/renderer/api/proxy-tunnel.ts` | pinned proxy addresses |
| `src/renderer/api/node-fetch.ts` | check the named proxy on every hop |
| `src/renderer/api/boards/routed-content.ts` | new: `mayTakeRoutedContent` |
| `src/renderer/api/capabilities/CapabilitiesClient.ts` | uses it |
| `src/renderer/editors/base/editor-catalog.ts`, `src/renderer/api/boards/board-editor-source.ts` | `takesRoutedContent` on a board candidate |
| `src/renderer/editors/base/editor-switch.ts` | the question and the refusal |
| `src/renderer/api/pages/PageModel.ts`, `IPageHost.ts` | pass the caller |
| `src/renderer/editors/base/PageToolbarView.ts`, `src/renderer/ui/link-menus/open-with-editor.ts` | `"user"` |
| `src/renderer/editors/board-info/BoardInfoEditorModel.ts` | `"user"` |
| `src/renderer/content/resolvers.ts` | no installed board for a routed link |
| `src/renderer/scripting/ai-vision/page-editor-switches.ts`, `src/renderer/api/types/page-editor-switches.d.ts` | text |
| `src/shared/i18n/en/board.ts` | two keys |
| `src/shared/board-bridge-version.ts`, `assets/guides/agents/boards/bridge-versions.md` | next version |
| `integration-test/tests/boards/permissions/content-open.test.mjs`, `tests/browser/profiles/routed-content.test.mjs` | tests |
| `integration-test/fixtures/boards/content-open/{own-provider,other-provider}/`, `fixtures/boards/routed-switch/` | new fixtures |

## Files that need no change

- `src/renderer/editors/board/board-fetch.ts`: it already passes the policy and the `proxy` string to `nodeFetch`.
- `src/renderer/editors/board/frame/content-open-bridge.ts`, `src/board-shim/*`: the call and its result are the same.
- `src/main/board/board-pipe-service.ts`, `src/ipc/main/board-pipe-handlers.ts`, `content/pipe-resource-server.ts`: a provider resource works.
- `content/scheme-registry.ts`, `content/registry.ts`, `api/boards/custom-editor-registry.ts`: ownership is already recorded.
- `src/main/network/session-src-protocol.ts`: it uses the guard and gets the MCP fix from step 3.
- `editors/base/editor-switch-strategies.ts`, `editors/board/editor-switch-strategies.ts`: the gate is before them.
- `C:\projects\persephone-boards`: nothing breaks; `torrent-viewer` **Download** starts to work.
