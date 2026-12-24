# US-2548: `content.open()` follows the rules of the board

Epic: [EPIC-271](../../epics/EPIC-271.md). Findings: BED-B1, BED-B6 ([14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md)).

## Goal

`persephone.content.open()` obeys the board's `network` and `fileSystem` permissions and the private or proxied session of a link.

## Background

Both bugs were confirmed in the source.

**BED-B1.** `content-open-bridge.ts` calls `BoardContentResources.open` with a `networkPolicy` (grant, MCP URL, board root) and the inbox's
session handle. `pipeFromLink` (`src/renderer/content/rebuild-pipe.ts`) first calls `resolveRegisteredSourcePath(link)`. `http` and `https` are
registered platform schemes (`builtin-schemes.ts`), and `resolveHttp` builds a pipe for every source-path call, so the branch below, which adds
`boardNetworkPolicy` and `sessionHandle`, never runs. `HttpProvider` then fetches with a plain `nodeFetch`: private addresses, `localhost`, the
MCP port and the user's own address are all reachable. The only remaining check is `network: false` (in the bridge and again after resolution).

**BED-B6.** `resolveMneme` builds a `mneme` provider and `BoardContentResources.open` lets the `mneme` type through with no permission check.

**Once the policy reaches the provider, the existing enforcement is complete** (no second copy of the rule):

- Plain path: `nodeFetch` → `doFetch` calls `assertBoardNetworkAllowed` (`src/shared/board-network-guard.ts`) for the first URL and every
  redirect, and pins the connection to the checked addresses. It refuses `localhost` (checked by address), `127/8`, `::1`, `fc/fd`, `fe80`,
  IPv4-mapped addresses, private IPv4 ranges, and the MCP endpoint (`http://127.0.0.1:<port>/mcp`) for a board without `appScripting`.
- Session path: `HttpProvider.resolveSessionHandle` calls `api.bindBoardSessionSource(handle, boardRoot)` only when the policy has a
  `boardRoot` (today never). Main (`board-handlers.ts`) reads the grant from `boardTrustService` and `bindSessionSourceToBoard` stores it with
  the handle; `serveSessionSrc` (`session-src-protocol.ts`) calls the same `assertBoardNetworkAllowed` on every hop. So the session path
  enforces the policy, with one defect (next section).

**Nothing fetches before the checks.** `pipeFromLink` only builds objects (the guide resolver reads a bundled page). The first request is
`pipe.stat()`: `HttpProvider` has no `stat`, so `ContentPipe.stat` downloads the whole resource once. Later board reads use that cached buffer.

## Differences from the epic design

1. **A routed session source would start a DNS lookup outside its proxy.** `assertBoardNetworkAllowed` calls `dns.lookup` for every host name.
   In `serveSessionSrc` that runs also for `entry.routed` (Tor or a proxied profile), where the request itself goes through `session.fetch`.
   Today this code is dead for boards (the bind never happens); the fix would switch it on and break the epic's first goal (and `.onion` would
   fail to resolve). The guard must not resolve names for a routed source (step 5).
2. The policy does not become a field of the public `ILinkData` type (`api/types/io.link-data.d.ts`, used by scripts). `sessionHandle` is
   already there; the policy travels in an internal intersection type.
3. Context items follow the local-file rule of `grantSourceReads`: they count only with `fileSystem: "board"` (or `"full"`). With
   `fileSystem: false` only the page's own source and documents delivered as sources count.

## Implementation plan

1. [x] `src/renderer/content/link-utils.ts`
   - Add the type, and read the policy in `resolveHttpPipeDescriptor`:

     ```ts
     /** Link data while a source path is resolved; the policy is never stored. */
     export type SourceLinkData = ILinkData & { boardNetworkPolicy?: BoardNetworkPolicy };
     // in resolveHttpPipeDescriptor, after the sessionHandle line
     const policy = (data as SourceLinkData | undefined)?.boardNetworkPolicy;
     if (policy) httpConfig.boardNetworkPolicy = policy;
     ```

2. [x] `src/renderer/content/scheme-registry.ts`, `resolveRegisteredSourcePath`:

   ```ts
   // before
   export async function resolveRegisteredSourcePath(path: string)
   const data: ILinkData = { href: canonicalPath, handled: false };
   // after
   export async function resolveRegisteredSourcePath(
       path: string, seed: Pick<SourceLinkData, "sessionHandle" | "boardNetworkPolicy"> = {},
   )
   const data: SourceLinkData = { ...seed, href: canonicalPath, handled: false };
   ```

3. [x] `src/renderer/content/rebuild-pipe.ts`, `pipeFromLink`: pass the options in and remove the unreachable branch.

   ```ts
   const registered = await resolveRegisteredSourcePath(link, {
       sessionHandle: options.sessionHandle,
       boardNetworkPolicy: options.boardNetworkPolicy,
   });
   if (registered) return registered;
   const descriptor = resolveUrlToPipeDescriptor(link);          // was: a data object plus an http special case
   if (descriptor) return createPipeFromDescriptor(descriptor);
   ```

4. [x] `HttpProvider.ts`: add a getter; `BoardContentResources.ts`: fail closed and make `BoardContentResourcePolicy.networkPolicy` required
   (its only caller, `content-open-bridge.ts`, always passes it).

   ```ts
   // HttpProvider: true when every request of this provider is checked against a board policy.
   get appliesBoardNetworkPolicy(): boolean {
       return this.boardNetworkPolicy !== undefined
           && (this.sessionHandle === undefined || this.boardNetworkPolicy.boardRoot !== undefined);
   }
   // BoardContentResources.open, beside the existing network === false check (ask the provider:
   // toDescriptor() omits the policy and the session handle)
   if (descriptor.provider.type === "http"
       && !(pipe.provider instanceof HttpProvider && pipe.provider.appliesBoardNetworkPolicy)) {
       throw BoardGrant.deny("network");
   }
   ```

5. [x] `src/shared/board-network-guard.ts`: `assertBoardNetworkAllowed(url, policy, dependencies, options: { resolveNames?: boolean } = {})`.
   With `resolveNames: false` no host name is looked up. An IP literal is checked as today; `localhost`, `localhost.` and `*.localhost` count as
   `127.0.0.1`; any other name gets no address check (the proxy resolves it) and returns `[]`.

   ```ts
   const family = dependencies.isIP(targetHost);
   const unresolved = !family && options.resolveNames === false;
   const addresses = family ? [{ address: targetHost, family }]
       : unresolved ? (/(^|\.)localhost\.?$/i.test(targetHost) ? [{ address: "127.0.0.1", family: 4 }] : [])
       : await dependencies.lookup(targetHost, { all: true, verbatim: true });
   if (!addresses.length && !unresolved) throw ...;   // unchanged message
   ```

   In `session-src-protocol.ts` `serveSessionSrc` pass `{ resolveNames: !entry.routed }`. The MCP host is the literal `127.0.0.1`, so nothing else
   is looked up. This covers what a proxied profile sends direct: Chromium's loopback and link-local exception applies to those literals and
   `localhost` names only (`session-proxy.ts`, `PROXY_LOOPBACK_TOO`).

6. [x] `src/renderer/content/mneme-link.ts`: add the one normalization, matching `parseMneme` + `resolveMneme` (scheme case, `#fragment`):

   ```ts
   /** `{root}/{path}` as the Mneme provider receives it, or undefined for any other link. */
   export function mnemeDocumentPath(link: string | undefined): string | undefined {
       if (!link || !/^mneme:\/\//i.test(link)) return undefined;
       return splitUrlFragment(link).url.slice(MNEME_PREFIX.length);
   }
   ```

7. [x] `BoardSourceInbox.ts`: the owner of "what this page was opened with".
   - New option `getOpened: () => { sources: (string | undefined)[]; context?: BoardSourceContext }`.
   - `enqueue()` also keeps the delivered source in `deliveredDocuments` and the context item hrefs in `deliveredContext` (Mneme paths only,
     through `mnemeDocumentPath`; `consume()` does not remove them; `dispose()` clears them).
   - Add `openedMnemeDocument(path: string, includeContext: boolean): boolean`: `path` equals one of the `getOpened().sources` or
     `deliveredDocuments`; with `includeContext`, also a `getOpened().context.items` href or `deliveredContext`. Exact string comparison of the
     resolved paths: no decoding, no `..` folding, so any other spelling is refused.
   - `BoardEditorModel` constructor passes

     ```ts
     getOpened: () => ({
         sources: [this.sourceLink?.url, this.currentFilePath(), this.contentHost?.state.get().filePath],
         context: this.initialSourceContext(),
     }),
     ```

     `this.sourceLink` is the getter (a content board keeps the link on its document); the host path covers Save As and rename.
8. [x] `BoardContentResources.open`, inside the `try` and before `pipe.stat`:

   ```ts
   if (descriptor.provider.type === "mneme") {
       const mode = boardRegistry.grant(boardRoot)?.fileSystemMode() ?? false;
       if (mode !== "full"
           && !this.options.inbox.openedMnemeDocument(String(descriptor.provider.config.path), mode === "board")) {
           throw BoardGrant.deny("fileSystem");
       }
   }
   ```

9. [x] `src/shared/board-bridge-version.ts`: `1.80.0` and a history line: "1.80.0 makes persephone.content.open() follow the board's network
   permission and the page's session for HTTP(S), and its file access for Mneme documents; window.persephone is unchanged." Behaviour-only
   changes were bumped before (1.75, 1.76, 1.79). If another task of this release takes 1.80.0 first, share or take the next number.

10. [x] `src/renderer/api/node-fetch.ts`, `doFetch` `prepare()`: `persephone.fetch` with `tor` must not look the name up over
    the user's own DNS. An IP literal and `localhost` names are still checked (step 5). The Tor route carries a mark
    (`viaTor`), so it survives the redirect recursion. With `proxy`, and unrouted, the name is resolved and checked as
    before (unrouted also pins the connection). The two differ because a Tor exit cannot reach the local network and Tor
    is where the user expects no lookup, while a proxy that the board named can reach local names, so skipping the check
    there would weaken "internet only". The proxy's own address stays unchecked.

    ```ts
    const addresses = await assertBoardNetworkAllowed(
        urlObj, boardPolicy, { lookup: dns.lookup, isIP: net.isIP }, { resolveNames: !(route && "viaTor" in route) },
    );
    ```

### Callers of the changed functions

| Caller | Today | After |
|---|---|---|
| `BoardContentResources.open` | policy and handle lost | both reach the provider |
| `pipeForStoredSource` from `PagesLifecycleModel` (retry with a handle) | handle lost when it has to resolve the path again | handle used |
| `pipeFromPersistedSource` (`VideoStreamSession`, passes no handle) | stored descriptor or plain resolution | unchanged |
| `pipeForStoredSource` (`PageHistory`, `BoardEditorModel`, `BoardStreamEditorModel`) | no options | unchanged |
| `pipeFromLink` / `pipeFromSourcePath` without options (video, tree providers, image, links, router) | plain resolution | unchanged |

### Files that need no change

`content-open-bridge.ts`, `board-fetch.ts`, `builtin-schemes.ts`, `content/registry.ts` (already passes both config fields),
`board-handlers.ts`, `pipe-resource-server.ts`, `board-grant.ts`, the board shim, `io.link-data.d.ts`.

## Concerns and decisions

- **A second `open()` of a private source.** `consumeSessionHandle` removes the handle after the first successful `open()`; a second `open()` of
  the same link then fails with "The private session for this source has expired" and never goes direct. A failed or refused open keeps the
  handle for 5 minutes. Today the first open goes direct and only the second fails. Decision: keep it. The fix neither breaks nor repairs it; a
  board that needs the bytes again keeps them or asks the user to open the link again.
- **A refusal on the session path reads as `HTTP 502`** (`serveSessionSrc` answers a status, `HttpProvider` drops the body). Accept it.
- **Script schemes** that resolve to HTTP now fail for boards (no policy on their pipe). This is the fail-closed rule; before it they bypassed it.
- **Routed sources** cannot be checked for names that the proxy resolves to a private address. That is the price of no local lookup.
- **Delivered documents are per page** (local grants are per board root until restart). After a move to another window or a restart only the
  page's own source and stored context remain. Fail closed; accepted.
- **Existing boards:** none stops working. Searched `assets/boards`, `assets/demo-board`, `boards-assets` and the published boards repository:
  no board opens `mneme:` links without `fileSystem: "full"` (Audio Player has it) and no `network: "internet"` board calls `content.open()`.
  Torrent Viewer and Audio Player declare `network: false`, so their HTTP `content.open()` is refused today already.

### Other forms of link through `content.open()`

`data:` and `persephone-guide:` read nothing of the user's. `…/x.zip!entry` on HTTP is just a URL (no archive step); a local archive is
authorized by its file path. `persephone-board:` and the other virtual links become a `file` descriptor with a URL as path, which main refuses
(`:` in a path). Board-claimed link handlers do not resolve. `file:` URLs and UNC paths go to `authorizeBoardFilePath`.

### Found, not part of this task (report to the user)

- `board-file-access.ts` `resolve` calls `realpath` before the scope check, so a UNC path makes an SMB connection to any host, also for a board
  without permissions (all board file APIs, not only `content.open()`).
- `content.open()` of a board-claimed **content provider** scheme always throws "does not expose a path": the descriptor type is the board's
  provider type, not one of the allowed ones (since US-1596; the demo board's button and the guides promise it). Read in code, not run.
- `persephone.fetch({ proxy })` does not check the proxy's own address. (The local lookup of a Tor `fetch` is step 10; a `proxy` `fetch` keeps it.)
- A board can `openRawLink` a document with its own editor and so receives it as a source. Same today for local files.

## Test

New module `integration-test/tests/boards/permissions/content-open.test.mjs`.

**Before the fix** (dev build, second desktop): 7 of 7 fail for the expected reason, 0 skipped. Loopback is read by the
`internet` board; the claimed Incognito download answers `HTTP 403`; the session-path test counts 2 requests; both Mneme
refusals are "Mneme is not connected"; the routed `content.open()` and the proxied `fetch` (the earlier form of the seventh
test) each look `us2548.invalid` up locally.

**After the fix:** 7 of 7 pass, 0 skipped (6 in one run; the seventh after a test repair: a Tor `fetch` leaves the daemon
running for 60 s, so the test now shuts it down itself). `npm run typecheck` and `npm run lint` pass.

**As built:** the `none` board also declares `editorSources: "any"`, and the own-source test names it in `openUrl`
(`{ editor: "board-editor:<root>" }`): a `mneme:` link does not pick a board by its file mask. No test needs Mneme.
The routed tests replace `dns.lookup` in main and in the windows for names holding `us2548` (answered there with
`ENOTFOUND` and recorded), after a `.localhost` probe proves the replacement is in the path; no `.invalid` name reaches a
DNS server. A seventh test covers `persephone.fetch` (step 10): with `tor: true` (the fake Tor) nothing is looked up and the IP literal
and `localhost` controls are refused; with `proxy` a name that resolves to a private address is looked up and refused. It
was rewritten after the run above and has not been run on the unfixed code.

**Support:** fixture boards under `integration-test/fixtures/boards/content-open/`: `internet`, `full`, `none` (no permissions; `editorKind:
"simple"`, `fileMasks: ["*.us2548"]`), `claim-full` and `claim-internet` (`browserUrlMasks` for their own `name=us2548-full*` /
`name=us2548-internet*`). In `integration-test/lib/http-fixtures.mjs` add `/guarded?m=<marker>[&cookie=1][&name=<file>]`: it counts requests per
marker (and those with cookie `us2548=1`), answers 403 when `cookie=1` and the cookie is missing, and sends an attachment when `name` is set;
`/guarded/stats?m=<marker>` returns the counts. Boards are driven with `editor.evaluate` calling `persephone.content.open(url)` and `fetch`.

| Test | Steps | Asserts | Fails today because |
|---|---|---|---|
| internet board cannot reach loopback; full board can | Trust `internet` and `full`; `open()` the fixture URL in each | `internet`: error has `permission-denied: "network"`, count 0. `full`: text read, count 1 | `internet` gets the text |
| private claim is read through the page's session | Trust `claim-full`; Incognito page sets cookie `us2548=1`, clicks the guarded download; `open()` the same URL in the board | text read; 2 requests, both with the cookie | direct request has no cookie: 403 |
| the session path enforces the board's network | Same with `claim-internet` | `open()` fails; count stays 1 (the download) | a second request reaches the server |
| Mneme needs file access | `none`: `open("mneme://us2548/secret.md")`; `full`: the same link | `none`: `permission-denied: "fileSystem"`. `full`: another error (Mneme not connected) | error is "Mneme is not connected" |
| own Mneme source is allowed | `app.pages.openUrl("mneme://us2548/own.us2548")` opens `none`; `open()` that link with `#x`, then `…/other.us2548` | first: no `permission-denied`; second: `permission-denied` | second is not refused |
| routed source is not looked up locally | Proxied profile with a loopback proxy (as `tests/browser/profiles/route.test.mjs`); claim by `claim-internet` of `http://us2548.invalid/...`; `open()` | text read; the proxy recorded two requests | direct fetch fails; with steps 1-4 only, the local lookup fails |

No test needs the `mneme` requirement: the refusal comes before any call to Mneme. Redirects to a private address need a
public first hop and are covered by code reading only.

## Acceptance criteria

- [ ] An `internet` board's `content.open()` of a private, loopback or MCP address is refused, also through a session and after a redirect.
      (Tested: loopback, direct and through a session. MCP, private ranges and redirects: the shared guard, code reading only.)
- [x] A download claimed from an Incognito, Tor or proxied page is read through that page's session, with its cookies.
      (Tested: Incognito with the cookie, proxied through its proxy. Tor uses the same handle; not tested.)
- [x] No local DNS lookup happens for a routed source. (Proxied source and Tor `fetch`.)
- [ ] An HTTP pipe without a board policy is refused. (Code reading only: no path builds one now.)
- [x] A Mneme document other than the page's sources needs `fileSystem: "full"` (context items: `"board"`); refused before Mneme is called.
      (Tested: another document refused, own source and `"full"` allowed. The `"board"` context items are not tested.)
- [ ] `npm run typecheck`, `npm run lint` and the new tests pass; a short smoke test in the dev app.
      (The first part passes; the manual smoke test has not been done.)

## At epic end

- `doc/architecture/content-pipeline.md` "Board content resources" (the two rules).
- `assets/guides/agents/boards/permissions.md` (the `network` row: applies to redirects and private-page sources; `fileSystem`: Mneme
  documents), `files-and-app-access.md` and `integration-tier.md` (Mneme rule; one `open()` per private source).
- `assets/guides/boards/trust-and-permissions.md` (`fileSystem` / `network` rows), `bridge-integration.md`, `custom-editors-advanced.md`.
- `assets/guides/whats-new.md`, Version 5.0.26, Bug Fixes: "**Boards' `content.open()` follows their permissions.** It now respects the
  internet-only network permission, reads a download from an Incognito or Tor page through that page's session, and needs full file access for
  Mneme documents the board was not opened with (bridge `1.80.0`)."
- No new English messages; no translations.

## Files Changed

| File | Change |
|---|---|
| `src/renderer/content/link-utils.ts` | `SourceLinkData`; policy into the HTTP descriptor |
| `src/renderer/content/scheme-registry.ts` | `resolveRegisteredSourcePath` takes the seed |
| `src/renderer/content/rebuild-pipe.ts` | pass options; remove unreachable branch |
| `src/renderer/content/providers/HttpProvider.ts` | `appliesBoardNetworkPolicy` |
| `src/renderer/content/mneme-link.ts` | `mnemeDocumentPath` |
| `src/renderer/editors/board/model/BoardContentResources.ts` | fail closed; Mneme check |
| `src/renderer/editors/board/model/BoardSourceInbox.ts` | opened and delivered documents |
| `src/renderer/editors/board/BoardEditorModel.ts` | `getOpened` |
| `src/shared/board-network-guard.ts` | `resolveNames` |
| `src/main/network/session-src-protocol.ts` | no lookup for routed sources |
| `src/renderer/api/node-fetch.ts` | no lookup for a board `fetch` through Tor |
| `src/shared/board-bridge-version.ts` | 1.80.0 |
| `integration-test/lib/http-fixtures.mjs` | `/guarded` |
| `integration-test/fixtures/boards/content-open/*` | 5 fixture boards |
| `integration-test/tests/boards/permissions/content-open.test.mjs` | new tests |
