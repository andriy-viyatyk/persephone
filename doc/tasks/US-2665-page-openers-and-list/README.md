# US-2665: Page openers return the page, the page list tells pages apart

Epic: [EPIC-291](../../epics/EPIC-291.md). Review findings M2, M3 and D4 of
[ai-vision review 2026-12-26](../../reviews/ai-vision-review-2026-12-26.md).

## Goal

A method of `pages` that opens a page, or one of Persephone's own pages (`show…Page`), returns the summary of that page;
the page list shows the host and path of a browser page that the caller may read; `pages.$help` names every field of a
page summary.

## Background

| Part | Owner today |
|---|---|
| Page list lines, openers, member rows, `pages.$help` | `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` (`PAGES_MEMBERS`, `PAGES_HELP`, `aiChildren`) |
| Page summary, `url` rule | `src/renderer/scripting/api-wrapper/PageWrapper.ts` (`aiSummary`) |
| "May an agent read this browser page" | `agentMayAccessBrowserPage` (`src/shared/browser-agent-access.ts`) |
| Root overview line of the active page | `children()` in `src/renderer/scripting/ai-vision/root.ts` |
| Standalone pages | `StandalonePages.show` (`src/renderer/api/pages/standalone-pages.ts`), returns `PageModel \| undefined` |
| Browser pages | `showBrowserPage`, `openUrlInBrowserTab` (`src/renderer/editors/browser/browser-pages.ts`) |
| Link pipeline and its page id | `ILinkData.openedPageId`, set by `content/open-handler.ts` and `content/open-actions/folder-page.ts`, read by `PagesModel.openPath` |

### Why the result is `undefined` (M2)

`git log -S"scripts must not receive internal model instances"` gives one commit, `417789991` (US-923). It changed the
internal `showBrowserPage` to return the `PageModel` and added `.then(() => undefined)` in the wrapper, so that the
model does not reach a script. `showAboutPage`, `showSettingsPage`, `showMnemeConfigPage` and `showToolsHubPage` use the
same pattern. A `PageWrapper` built by the private `wrap()` keeps this protection: it holds only the page id and the
caller context and reads the model through its own checks. `openFile`, `addEditorPage`, `addDrawPage` and `openLinks`
already return it.

### What a script prints for a page today (second defect, proven)

`script.execute` with `app.pages.activePage` as the last expression answers
`{"pageId": "…", "releaseList": [], "callContext": {"origin": "agent", "tipCollector": …, "pageDialogs": …}}`: a
`PageWrapper` is printed with `JSON.stringify` (`convertToText`), which writes its private fields. After this task many
more methods return a wrapper, also in F5 scripts whose output goes to the grouped page. `PageWrapper` needs `toJSON()`.

### Openers

"Reuse" means that an open page is shown instead of a new one. "Refused" is a case that returns no page without
throwing.

| `pages` method | Returns today | After | Reuse | Refused | Internal result today |
|---|---|---|---|---|---|
| `openFile`, `openFolder` | page | same | yes (file path) | editor failed to load | `PageModel \| undefined` |
| `addEmptyPage`, `addEditorPage`, `openLinks` | page | same | no | no (throws) | `PageModel` |
| `addDrawPage` | page | same | no | no (throws) | `PageModel` |
| `showBrowserPage` | `undefined` | page | no | Tor not set up, proxy failed (toast) | `PageModel \| undefined` |
| `showAboutPage`, `showSettingsPage`, `showMnemeConfigPage`, `showToolsHubPage` | `undefined` | page | yes (fixed id) | editor failed to load (toast) | `PageModel \| undefined` |
| `showMcpInspectorPage` | `undefined` | page | no | no (throws) | `void` |
| `openDiff` | `undefined` | left page | yes (both paths) | a path is missing, or an editor failed (toast) | `void` |
| `openUrl` | `undefined` | page | yes (file, browser tab) | link opened no page here (OS browser, a board link handler, a cancelled question) | `void`; the page id is in `openedPageId` |
| `openFileWithDialog` | `undefined` | page | yes | the user cancelled | `void` |
| `openUrlInBrowserTab` | page id | same (keeps its value) | yes (browser page) | profile missing, route not available | `string \| undefined` |

`showPage`, `openPopover`, `showNext` and `showPrevious` keep returning nothing: they move between pages that the caller
already knows, and a summary after every move makes answers longer. Also unchanged: `navigatePageTo` (boolean),
`closePage`, `closePopover`, `group`, `pinTab`, `compare.enter`, `logView.push`.

### Callers

- **User script (origin `user`)**: gets the `PageWrapper`. For a private page that it opened (`incognito: true`,
  `openedByAgent` false) `page.editor` works as before; the printed summary has title `Browser`, `isIncognito` and no
  `url` (the `url` rule does not depend on the caller). The script reads the address with `page.editor.url`.
- **Agent** (`call`, `script.execute`): the page summary. A returned page that is private to the user is shown as its
  summary (the library does not refuse a returned node); that summary has no web text: the title of a private page is the
  constant `Browser`, and a session-only page gives `Private page`.
- **Board**: `pages` is reachable through `persephone.call` (`api/boards/board-host-rpc.ts` → `resolveAiCall`, grant
  `appScripting`). The board now receives the summary object instead of no value. `window.persephone` does not change,
  so **no `BOARD_BRIDGE_VERSION` bump**. `src/main/board-host/rpc` has no `pages` method.

### State of the summary at the moment of return

| Opener | State |
|---|---|
| `showBrowserPage({ url })` | `url` is already the requested URL (with query and fragment), before the document loads. Title is `Browser` or `Browser (agent)`. |
| `showBrowserPage({ tor: true, url })` | `url` is `about:blank` until Tor is connected. |
| Standalone pages, `openFile`, `openUrl` for a file | complete (`openUrl` uses `sourceId: "app-api"`, so the handler awaits `restore.ready`). |
| `openFileWithDialog` | complete only after `await page.restore.ready` (added below). |

## Reproduction (dev app, loopback server, agent-opened Incognito pages)

| Call | Result today |
|---|---|
| `pages.showBrowserPage` `{ incognito: true, url }` | `null` |
| the same in `script.execute` | `String(result)` is `"undefined"`; the new page is found only by comparing `pages.all` |
| `pages` with three browser pages on one host, paths `/app/login`, `/app/users/42/settings`, `/app/reports` | three lines `Page: "Browser (agent)" id=<uuid> (browser-view)`, no address |
| root overview, active page | `active work page: "Browser (agent)" (browser-view)` |
| `script.execute` `app.pages.findPage(id)` | `{ pageId, releaseList, callContext }` |

Sizes of `pages` (characters, shared dev app with 12 other pages open):

| Read | no own browser page | 3 own browser pages |
|---|---|---|
| first plain read of a session (value + members + children) | 5,712 | 5,991 |
| repeated read | 2,039 | 2,318 |
| `pages.$help` | 6,426 | 6,705 |

A second first read with 7 pages open (857 characters of page lines, one of them restricted): **4,986**.

**First plain read after the change: today's size + 40 characters of member rows (`showBrowserPage` +12, `openUrl` −38,
`openFileWithDialog` +44, `openDiff` +22), plus about 36 characters (at most 90) for each readable browser page in the
list.** That is about 5,030 in the 7-page state and about 6,140 in the 15-page state with three own browser pages
(against the budget of 6,000 for a first hint; 5,991 of it is there today). The kind summary stays as it is (131
characters). Titles cost nothing extra unless they hold a quote or a backslash. The `PAGES_HELP` body is not part of the
first read; it grows by about 250.

## Design

### A. Openers

One private helper in `PageCollectionWrapper` turns an internal result into the returned value:

```ts
/** What every opener returns: the wrapper of the page, never the internal model. */
private async opened(opening: Promise<PageModel | undefined>): Promise<PageWrapper | undefined> {
    return this.wrap(await opening);
}
```

The internal methods that return `void` today return the page: the owner of "which page did this open" is `PagesModel`
and the lifecycle, not the wrapper.

### B. The address in a list line

Owner of the text: a new dependency-free file `src/renderer/scripting/ai-vision/page-address.ts`, `shortPageAddress(url)`.
Owner of the predicate: a private getter `summaryUrl` of `PageWrapper`, used by the `url` field and by the new
`listAddress` getter. Used in two places: the `pages` child line and the root overview's active page line.

| Active tab URL | Address |
|---|---|
| `http:`, `https:` | host (with port) + path; no scheme, user name, password, query, fragment |
| `file:` | `file:` + (`//server` for a share) + path |
| `about:` | `about:blank` (scheme + path) |
| `data:`, `blob:`, `view-source:` and other schemes | the scheme only (`data:`) |
| `chrome-error:`, empty, not a URL | nothing |

Cut: a host longer than 48 characters keeps its end (the registrable domain) after `…`; a result longer than 80 is cut
in the middle with `…`, so two pages that differ at the end of a long path still differ.

One line, not to be mistaken: every character outside printable ASCII, and `"`, is percent-encoded after the URL parser
(Chromium keeps `"` in a host name; spaces, control characters and non-ASCII in a path are already encoded, and an IDN
host is punycode). The address therefore is one token without spaces or quotes, after `address=`. The page title in the
same line comes from the web page for a normal browser page, so it is written with `JSON.stringify` (a quote or line
break in a title cannot end the title early).

Line after:

```
pages[3] — Page: "Browser (agent)" id=1f0c… (browser-view) address=127.0.0.1:3000/app/reports ← active
page — Page: active work page: "Browser (agent)" (browser-view) address=127.0.0.1:3000/app/reports
```

A page private to the user, and a session-only page, get no `address=`.

### C. Printed pages

`PageWrapper.toJSON()` returns the page summary.

## Implementation plan

Write the UI tests first and see them fail. US-2667 runs at the same time: read `root.ts` again directly before the edit.

- [x] 1. `src/renderer/scripting/ai-vision/page-address.ts` (new)

```ts
const MAX_ADDRESS = 80;
const MAX_HOST = 48;

/** One token: no space, quote, control or non-ASCII character, whatever the URL parser let through. */
const oneToken = (text: string): string => text.replace(/[^\x21-\x7e]|"/gu, (char) => encodeURIComponent(char));

function cutMiddle(text: string): string {
    if (text.length <= MAX_ADDRESS) return text;
    const head = Math.ceil((MAX_ADDRESS - 1) * 0.6);
    return `${text.slice(0, head)}…${text.slice(head - (MAX_ADDRESS - 1))}`;
}

/** Host and path of a browser tab's URL for a listing line; query and fragment can carry tokens and are left out. */
export function shortPageAddress(url: string | undefined): string | undefined {
    if (!url) return undefined;
    let parsed: URL;
    try { parsed = new URL(url); } catch { return undefined; }
    const { protocol, pathname } = parsed;
    const host = oneToken(parsed.host);
    const path = oneToken(pathname);
    if (protocol === "http:" || protocol === "https:") {
        return cutMiddle((host.length > MAX_HOST ? `…${host.slice(1 - MAX_HOST)}` : host) + path);
    }
    if (protocol === "file:") return cutMiddle(`file:${host ? `//${host}` : ""}${path}`);
    if (protocol === "about:") return cutMiddle(`about:${path}`);
    return protocol === "chrome-error:" ? undefined : protocol;
}
```

`text.slice(head - (MAX_ADDRESS - 1))` is the tail (negative index).

- [x] 2. `PageWrapper.ts`
  - Import `shortPageAddress`.
  - Add:

```ts
/** The `url` field of the summary: the active tab of a browser page that is not private to the user. */
private get summaryUrl(): string | undefined {
    const state = this.browserState();
    if (this.sessionRefused || !state || !agentMayAccessBrowserPage(state)) return undefined;
    return (this.mainEditor as unknown as BrowserEditor).currentUrl || undefined;
}

/** Host and path of the summary's url, for a listing line. */
get listAddress(): string | undefined { return shortPageAddress(this.summaryUrl); }

/** What a script's printed result and JSON.stringify show: the page summary, not the wrapper's fields. */
toJSON(): Record<string, unknown> {
    return this.rawPage ? this.aiSummary() : { kind: "Page", id: this.id, closed: true };
}
```

  - In `aiSummary`, before → after:

```ts
// before
if (agentMayAccessBrowserPage(state)) {
    const url = (this.mainEditor as unknown as BrowserEditor).currentUrl;
    if (url) summary.url = url;
}
// after
const url = this.summaryUrl;
if (url) summary.url = url;
```

- [x] 3. `scripts/describe-tables-check.mjs`, `MEMBER_ALLOWLIST`: add
  `"PageWrapper.listAddress": "host fact for listings (host and path of a readable browser page)"` and
  `"PageWrapper.toJSON": "how a page prints as a script result"`.

- [x] 4. `root.ts`, `children()`:

```ts
// before
summary: active.sessionRefused ? "active work page: \"Private page\"" : `active work page: "${active.title}" (${active.editor.id})`
// after
const address = active.listAddress;
summary: active.sessionRefused ? "active work page: \"Private page\""
    : `active work page: ${JSON.stringify(active.title)} (${active.editor.id})${address ? ` address=${address}` : ""}`
```

- [x] 5. `PageCollectionWrapper.ts`, `aiChildren`:

```ts
// before
summary: `"${hidden ? "Private page" : page.title}" id=${page.id} (…)${workspace}${active}${popover}`,
// after
const address = page.listAddress ? ` address=${page.listAddress}` : "";
summary: `${JSON.stringify(hidden ? "Private page" : page.title)} id=${page.id} (…)${workspace}${address}${active}${popover}`,
```

- [x] 6. `PageCollectionWrapper.ts`, methods (add the `opened` helper of design A; remove the US-923 comment):

```ts
openDiff(params)            { return this.opened(this.pages.lifecycle.openDiff(params, { sourceSession: this.sourceRequest })); }
openFileWithDialog()        { return this.opened(this.pages.openFileWithDialog()); }
showAboutPage()             { return this.opened(this.pages.standalonePages.show("about-page")); }
showSettingsPage()          { return this.opened(this.pages.standalonePages.show("settings-page")); }
showMcpInspectorPage(o)     { return this.opened(this.pages.showMcpInspectorPage(o)); }
showMnemeConfigPage()       { return this.opened(this.pages.standalonePages.show("mneme-config-page")); }
showToolsHubPage(o)         { return this.opened(this.pages.standalonePages.show("tools-hub-page", o)); }
showBrowserPage(o)          { return this.opened(this.pages.showBrowserPage({ ...o, openedByAgent: this.openedByAgent })); }
openUrl(href, o)            { /* same validation */ return this.opened(this.pages.openHref(href, { editor: o?.editor, sourceSession: this.sourceRequest })); }
```

  Return type of each: `Promise<PageWrapper | undefined>`. The dynamic `app` import in `openUrl` goes away. `showPage`,
  `openPopover`, `showNext` and `showPrevious` do not change.

- [x] 7. `src/renderer/api/pages/PagesModel.ts` and `src/renderer/api/app.ts`

  Two owners, one each: `sendRawLink` (private) is the only code in `PagesModel` that sends a link and learns the opened
  page, used by `openPath` and `openHref`; `openHref` is the only sender of a script or agent href, used by
  `pages.openUrl` and `App.openRawLink`.

```ts
/** Send a link through the pipeline; the page that it opened, restored. */
private sendRawLink = async (data: ILinkData, find?: () => PageModel | undefined): Promise<PageModel | undefined> => {
    const { app } = await import("../app");
    await app.events.openRawLink.sendAsync(data);
    const page = find?.() ?? (data.openedPageId ? this.query.findPage(data.openedPageId) : undefined);
    await page?.restore.ready;
    return page;
};

/** An href from a script or an agent. */
openHref = (href: string, options?: { editor?: string; sourceSession?: SourceSessionRequest }) =>
    this.sendRawLink(createLinkData(href, { sourceId: "app-api", target: options?.editor, sourceSession: options?.sourceSession }));
```

  - `openPath`: keep the `!filePath` check and the normalization, then
    `return this.sendRawLink(createLinkData(normalizedPath, { sourceSession: options?.sourceSession }), () => this.query.findPageByFilePath(normalizedPath));`
    (move its comment about `openedPageId` to this line).
  - `app.ts`: `openRawLink` keeps its signature and its `Promise<void>` result; its body becomes
    `await this.pages.openHref(href, options);`, and the `createLinkData` import goes away. The added wait for
    `restore.ready` changes nothing: `open-handler.ts` already awaits it for `sourceId: "app-api"` content, and browser and
    folder pages start no restore. Every caller of `app.openRawLink` runs after the pages are initialized.
  - `openFileWithDialog` returns the page. The user's menu and shortcut call it without a `catch`, so a failed restore
    (the page shows its error) must not reject:

```ts
openFileWithDialog = async () => {
    const pageId = await (await import("../dialogs/OpenFileCommands")).openFileWithDialog();
    const page = pageId ? this.query.findPage(pageId) : undefined;
    await page?.restore.ready.catch((): void => {});
    return page;
};
```

  - `showMcpInspectorPage`: the annotation `Promise<void>` becomes `Promise<PageModel>`.
- [x] 8. `src/renderer/api/dialogs/OpenFileCommands.ts`: `sendOpenRawLink` keeps the data object and returns
  `data.openedPageId`; `openFileWithDialog` and `openFileFromDialog` return `Promise<string | undefined>`.
- [x] 9. `src/renderer/editors/mcp-inspector/mcp-inspector-pages.ts`: return the result of `model.lifecycle.addPage(…)`
  (`Promise<PageModel>`).
- [x] 10. `PagesLifecycleModel.openDiff`: return type `Promise<PageModel | undefined>`; the early returns give
  `undefined`; end with `return existingFirst;`. `RendererEventsService` ignores the result (no change).
- [x] 11. `src/renderer/content/open-actions/browser.ts`: the browser action reports its page, so `openUrl` of a web URL
  returns it. Add one helper in `openBrowserAction` / `launchExternal` and use it for every
  `pages.openUrlInBrowserTab` call: `data.openedPageId = await pages.openUrlInBrowserTab(data.url!, options);`. In the
  `browserPageId` branch set `data.openedPageId = data.browserPageId` when the editor is a `BrowserEditor`.
  `src/renderer/content/open-actions/capability.ts`: `data.openedPageId = (await openImageForEdit(…)).pageId;`.
  A consequence: `openFile` with a web URL now also returns the browser page.
- [x] 12. Texts in `PageCollectionWrapper.ts`
  - The kind summary does not change ("Page openers return a page summary …" is already the rule).
  - `showBrowserPage`: signature `showBrowserPage(options?: { profileName, incognito, tor, url }) -> page summary`,
    summary `Open a new browser page.`, help adds `It is returned before the url loads: wait with pages["<id>"].editor.waitFor(…) before you act.`
  - `openUrl`: signature `openUrl(url, options?: { editor }) -> page summary`, summary
    `Open a file-like URL through the content pipeline.`, help adds `Returns nothing when the link opened no page here (the OS browser, a board's link handler): then look in pages.`
  - `openFileWithDialog`: summary `Show the open dialog to the user; returns the chosen page, or nothing when cancelled.`
  - `openDiff`: summary `Open two files side by side in compare mode; returns the left page.`
  - `PAGES_HELP`, the "Page summary" paragraph becomes:

```
Page summary: { kind, id, title, editor, language, filePath, modified, pinSide, pinned, active }; when they
apply also workspaceFolder, note (a tab with no editor), loadError, routed (content of a Tor or proxied page:
loads nothing remote by itself) and, on a browser page, profileName, isIncognito, isTor, openedByAgent, url
(not on a page private to the user). A user's session-only page gives kind, id, title, pinSide, pinned and
active only. A method that opens a page, or one of Persephone's own pages (show...Page), returns this
summary, or nothing when no page opened; openUrlInBrowserTab returns the page id. Address the page
afterwards as pages["<id>"].
```

- [x] 13. `src/renderer/api/types/pages.d.ts`: the return types of step 6 (`Promise<IPage | undefined>`); in each comment "returns the page" and, for `openUrl`, replace the two lines
  "Returns void because … inspect `pages` after awaiting this method." with the undefined case. The dev server copies the
  file to `assets/editor-types/pages.d.ts` (`editorTypesPlugin` in `vite.renderer.config.ts`); both are tracked: check
  that the copy changed, copy it by hand if no dev server runs.
- [x] 14. Guides
  - `assets/guides/scripting/api/pages.md`: headings and text of `openFileWithDialog`, `openDiff`, the `show*Page`
    methods, `showBrowserPage`, `openUrl` (remove "does not return the opened page ID"). Fix the link
    `pages.md#openurlurl-options--promisevoid` to the new heading anchor (`npm run lint` checks it).
  - `assets/guides/agents/pages.md`: in "Profile fields", `url` is "Omitted for a page private to the user (the user's
    Incognito or Tor page)"; in "Privacy", "their `url` is never exposed" is true only for the user's pages (an agent's own
    Incognito and Tor pages are readable and show `url`): correct the first paragraph. Add under "Browser Profiles" one
    paragraph: every opener and `show…Page` returns a page summary (field list: `pages.$help`), and the list shows `address=` (host and
    path) of a browser page. In the standalone editor table, remove "pass `{ atContents: true }` …" (the script method
    takes no argument) and say that the methods return the page.
  - `assets/guides/agents/browser.md`: where `pages[i].editor` is introduced, one sentence: open with
    `pages.showBrowserPage({ incognito: true, url })` (returns the page summary, use its `id`) or
    `pages.openUrlInBrowserTab(url)` (returns the id).
  - `assets/guides/agents/index.md`: habit 1 "Target explicitly" names `showBrowserPage`, `openUrl` and the page summary;
    the table row of `openUrl` says "→ page summary".
  - `assets/guides/agents/scripting/the-app-object.md`: comments of `openDiff` and `showBrowserPage`: "returns
    the page".
  - `assets/guides/whats-new.md`, 5.0.27 Improvements: one bullet (read the file again before the edit).
- [x] 15. Developer docs: `doc/architecture/pages/collection.md` (openers paragraph: every opener returns a
  `PageWrapper`, never the `PageModel`; `openUrlInBrowserTab` the id; `openHref` beside `openPath`, also the sender behind `app.openRawLink`),
  `doc/architecture/key-files/scripting.md` (one row for `page-address.ts`).
- [x] 16. `npm run typecheck`, `npm run lint`, `npm run guides:check`.
- [x] 17. QA text `qa/surfaces/editors/browser.md`, test W.10, "Verify": the first call returns the page summary.

## UI tests

Run: `npm run test:ui -- --area browser/navigation --test "page openers" --with virtual-desktop --desktop 2` and the same
with `--area browser/private-sessions --test "page list"`.

### `integration-test/tests/browser/navigation/page-openers.test.mjs` (new)

Use `fixturePage(ctx, "tabs", …)` and `closeBrowserPage` from `../helpers.mjs`.

1. **`page openers: showBrowserPage returns the page and its id drives it`**: `const page = await
   ctx.app.pages.showBrowserPage({ incognito: true, url })`; expect `kind: "Page"`, `editor: "browser-view"`,
   `openedByAgent: true`, `url`; wait for the fixture text with `ctx.app.pages[page.id].editor.evaluate`; close.
2. **`page openers: every opener returns the page that it opens`**: write two files with `ctx.app.fs.write`.
   `openDiff` returns the page whose `filePath` is the first file; `openUrl(second)` returns the page of the second;
   `showSettingsPage()` twice returns id `settings-page` both times; `showToolsHubPage({ tab: "tools" })`,
   `showAboutPage()`, `showMnemeConfigPage()` return their fixed ids; `showMcpInspectorPage()` returns `editor:
   "mcp-view"`; `openUrl` of the fixture web URL with `{ editor: "monaco" }` returns a page. Close what was opened.
3. **`page openers: a script that ends with an opener prints the page summary`**: `ctx.app.script.execute("return await
   app.pages.showSettingsPage()")`; the parsed text has `id: "settings-page"` and no `callContext`.
4. **`page openers: the page list tells two browser pages apart and shows no query`**: open two Incognito pages with
   `…/tabs.html?token=secret-one#frag` and a second fixture path that is longer than 80 characters (a missing file is
   fine). From `ctx.call("pages.$describe").children` take the line of each id: each holds `address=<host>/<path>` (the
   long one holds `…`), and neither holds `secret`, `?` or `#`. `ctx.call("$describe")`: the `.page` child holds the
   address of the active page.

### `integration-test/tests/browser/private-sessions/page-list.test.mjs` (new, `requires: ["launch"]`)

**`page list: a user's Incognito page shows no address`**: `withServers` + `withLinks`; `userOpen(urlA)`,
`newBrowserPage`. In `pages.$describe` the line of that page has `restricted`, no `address=`, no `storage.html`, no
`us2550-a`; the `.page` child of `$describe` has no `address=`; `ctx.app.pages.findPage(userPage)` returns a summary
with `title: "Browser"` and no `url`.

Test 2 also opens the fixture web URL with `openUrl` without `editor` and expects the browser page (step 11).

5. **`page openers: openFileWithDialog returns the chosen page, and nothing when cancelled`** (test 5 of the first
   file): a script awaits the method while the test answers the app's Open dialog, once with a file path and once with
   Cancel. The branch through the native file dialog has no test.

The page list test reads the active page's line of `$describe` and checks its `restricted` mark;
`pages.activePage` itself is refused for a user's Incognito page.

### Results (2026-12-26)

- Before the change: tests 1 to 4 of `page-openers.test.mjs` failed (4 of 4), because the openers answered
  `undefined`. `page-list.test.mjs` and test 5 were not run against the old code; the page list test guards a rule that
  the old code met.
- After: `page openers` 5 passed, 0 skipped; `page list` 1 passed, 0 skipped.
- Neighbouring tests, each by name, all passed: Open URL dialog (`shell/dialogs`), MCP inspector page, guide as a
  Markdown tab, HTTP image, web Markdown, Open Diff with a locked side, file link with a host, saved unprefixed links,
  page transfer (target closed), `pages.openUrl` rejects, board link through `openRawLink`, agent's Incognito link,
  cURL command with a local file, site actions.
- `typecheck`, `lint`, `guides:check` pass. `agents/pages.md` was at the 20000 character limit, so the new text there
  is short.
- First read of `pages` in the dev app: 4,350 characters with 3 pages open, 4,761 with 3 own browser pages added (6
  pages); a repeated read 637 and 1,048. A browser page's line is about 137 characters.

## Concerns and decisions

| Concern | Decision |
|---|---|
| The design says a "session only" page gets no address. In the code "session only" (`isSessionOnlyPage`) also covers the agent's own Incognito pages. | It means the user's session-only page (`sessionRefused`), the same predicate as `url`, as the design says in the same sentence. The agent's own private pages show an address. |
| `openUrl` is documented as returning nothing. | It opens a page, so the one rule applies. `openedPageId` reports it; cases without a page return nothing. |
| `showPage`, `openPopover`, `showNext`, `showPrevious`. | Keep returning nothing (epic goal: shorter answers). |
| `app.openRawLink` sends the same link as `openUrl`. | One owner, `openHref` (step 7); its result stays `void`. |
| A wrapper prints its internal fields. | `toJSON()` (step 2). Not in the epic design; needed so that the openers print the summary. |
| Web text in a list line. | Address is encoded to one token; titles are written with `JSON.stringify`. |
| The address shows only the active inner tab. | Enough to tell pages apart; `pages[i].editor.tabs` lists the others. |
| Other listings: `windows[i].pages` (main, `main-root.ts`), events, errors that list page ids, the `.grouped` child of a page, `pages.compare.pairs`. | No address. None lists several browser pages for the agent to choose from, and `windows` must not show URLs. |
| `boards.openBoard` and `page.grouped` also open pages. | Not methods of `pages`; not in this task. |
| A Tor page shows `address=about:blank` until connected. | True at that moment; leave it. |

## Acceptance criteria

- Every method in the table "Openers" returns the value of the column "After", over `call`, in scripts and for boards;
  `showPage`, `openPopover`, `showNext` and `showPrevious` still return nothing, and `app.openRawLink` stays `void`.
- A script whose last expression is a page prints the summary.
- A readable browser page shows `address=` in the `pages` list and in the root overview; no query, fragment, credential or
  scheme of a web URL appears there; the user's private pages show none.
- `pages.$help` names every field that `aiSummary` can give.
- The UI tests pass; `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/scripting/ai-vision/page-address.ts` | new: `shortPageAddress` |
| `src/renderer/scripting/api-wrapper/PageWrapper.ts` | `summaryUrl`, `listAddress`, `toJSON` |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | openers return the page, list line, texts |
| `src/renderer/scripting/ai-vision/root.ts` | active page line |
| `src/renderer/api/pages/PagesModel.ts`, `PagesLifecycleModel.ts` | `sendRawLink`, `openHref`, return types |
| `src/renderer/api/app.ts` | `openRawLink` uses `openHref` |
| `src/renderer/api/dialogs/OpenFileCommands.ts` | return the page id |
| `src/renderer/editors/mcp-inspector/mcp-inspector-pages.ts` | return the page |
| `src/renderer/content/open-actions/browser.ts`, `capability.ts` | set `openedPageId` |
| `src/renderer/api/types/pages.d.ts`, `assets/editor-types/pages.d.ts` | return types and comments |
| `scripts/describe-tables-check.mjs` | two allow-list entries |
| guides of step 14, `doc/architecture/pages/collection.md`, `doc/architecture/key-files/scripting.md`, `qa/surfaces/editors/browser.md` | text |
| `integration-test/tests/browser/navigation/page-openers.test.mjs`, `browser/private-sessions/page-list.test.mjs` | new tests |

## Files that need no change

`src/shared/browser-agent-access.ts` and `editors/browser/agent-access.ts` (the predicate is used as it is),
`editors/browser/browser-pages.ts` (already returns the page or the id), `standalone-pages.ts` (already returns the
page), `call-options.ts` (no option changes), `AppWrapper.ts`, `board-host-rpc.ts`, `src/main/**`,
`src/shared/board-bridge-version.ts`, `assets/languages/` (no new messages). No existing test expects the old `undefined`
result of an opener.
