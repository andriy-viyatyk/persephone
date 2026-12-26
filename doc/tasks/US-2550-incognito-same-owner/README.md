# US-2550: An Incognito link opens only in a page of the same owner

Epic: [EPIC-271](../../epics/EPIC-271.md). Finding: BRW2-B3 ([05-browser.md](../../reviews/code-review-2026-12-24/05-browser.md)).

## Goal

A link that the user opens in Incognito never lands in a page that an agent may read, and a link that an agent opens never lands in a
page of the user.

## Background

- **Owner** of an Incognito page: `state.openedByAgent` (`editors/browser/browser-state.ts`, default `false`). `true`: an agent may read
  the page (`shared/browser-agent-access.ts`, `agentMayAccessBrowserPage`). `false`: the user's page, agents are refused.
- It is set only in `BrowserEditor.configureMode` when the page is created, and it is never stored or copied (`getRestoreData` leaves it
  out). So it never changes during the life of an editor. Moving a page to another window, duplicating or restoring it makes a new editor
  with `false`: the page becomes the user's and the agent loses access. That is the safe direction; no change.
- `BrowserEditor.matches` uses `!options.openedByAgent || state.openedByAgent`: an agent is kept out of the user's page, but the user is
  not kept out of the agent's. `openUrlInBrowserTab` (`editors/browser/browser-pages.ts`) is the only caller of `matches`.
- **The reverse direction is not fully true today** (proved by the code, see "Ways in", rows 3 and 4). An agent's script can send
  `app.events.openRawLink` with `browserMode: "incognito"`, and `openBrowserAction` (`content/open-actions/browser.ts`) calls
  `openUrlInBrowserTab(url, { incognito: true })` without `openedByAgent`. It can also set `browserPageId` to a page of the user (any
  browser page, private or not): that branch calls `editor.addTab` or `navigate` with no access check.
- `scripting/api-wrapper/AppWrapper.ts` (`wrapEventChannel`) already stamps `sessionOnly` on the `openRawLink` / `openLink` events that
  a script sends. That is the place to stamp who sends them.
- `scripting/script-origin.ts`: `isAgentCaller(origin)` is `"agent"` or `"board"`; `originOpensAgentPages` is `"agent"` only.

### Ways into an existing Incognito page

| # | Way | Owner of the request | Today | After |
|---|---|---|---|---|
| 1 | "Open in Incognito" menu (`editors/shared/link-open-menu.ts`: link lists, Markdown preview, tree and Explorer link menus) | user | any Incognito page | user's page only |
| 2 | Agent `call` or script: `pages.openUrlInBrowserTab` / `showBrowserPage` (`PageCollectionWrapper`) | agent, `openedByAgent` set | agent's page | no change |
| 3 | Agent script: `app.events.openRawLink` / `openLink` with `browserMode: "incognito"` | agent, **flag lost** | any Incognito page | agent's page only |
| 4 | Agent or board script: the same event with `browserPageId` | agent, **not checked** | any page | refused without access |
| 5 | A click on a link in a session-only document (`resolveSessionPrivacy`, `browser-pages.ts`) | the content's privacy | user content: any page | page of that privacy |
| 6 | `window.open`, `target=_blank`, page menus, site extensions (`BrowserPageLinkOpener`, popups) | the page itself | tab of the same page | no change |
| 7 | Bookmarks in a browser page (`BrowserBookmarksModel`, `browserPageId` = its own page) | user, own page | that page | no change |
| 8 | Command line, second instance, OS link, app-window popup (`openLaunchInput`, `handleOpenUrl`) | user | never Incognito (`internal`) | no change |
| 9 | Drag of an inner tab (`BrowserTabsModel.moveTab`) | user | only within one page | no change |
| 10 | Board `persephone.openRawLink` (`board-host-rpc.ts`): no `browserMode`; inherits the board page's `sessionOnly` as row 5 | content | row 5 | row 5 |
| 11 | Board script via `persephone.call`: `pages.openUrlInBrowserTab({ incognito: true })` | not an agent page | user's page preferred | user's page only |
| 12 | "Open in browser tab" of a board session (`session-rpc.ts`), New page menu, `creatable-items.ts` | user | always a new page | no change |

The jump list has no Incognito entry. Row 5 with agent content keeps going to the agent's page: that content already belongs to the
agent (EPIC-252), so this is the same owner.

Not covered on purpose: an agent that clicks "Open in Incognito" through UI automation acts as the user. The link goes into a user page,
which the agent cannot read.

Non-private pages (profiles) are shared by the user and agents as before.

## Differences from the epic design

The design says that `BrowserEditor.matches` requires the same owner. That is not enough: rows 3 and 4 never tell `matches` that the
caller is an agent. Steps 2-4 below add this.

## Implementation plan

1. [x] `src/renderer/editors/browser/BrowserEditor.ts`, `matches` (owner of the rule):

   ```ts
   // before
   ? !!state.isIncognito && (!options.openedByAgent || state.openedByAgent)
   // after: an Incognito page takes links of its own owner only
   ? !!state.isIncognito && !!state.openedByAgent === !!options.openedByAgent
   ```

2. [x] `src/renderer/api/types/io.link-data.d.ts`, beside `sessionOnly`:

   ```ts
   /** The kind of agent caller that sent this link event. Set by Persephone; never stored. */
   scriptCaller?: "agent" | "board";
   ```

   `src/shared/link-data.ts`, `cleanForStorage`: add `scriptCaller` to the fields that are taken out.
3. [x] `src/renderer/scripting/api-wrapper/AppWrapper.ts`:
   - `createEventsProxy` takes one more argument, `scriptCaller: "agent" | "board" | undefined`, passes it down to namespaces and gives it
     to `wrapEventChannel` for `openRawLink` and `openLink` only.
   - In `events`: pass `isAgentCaller(this.callerOrigin) ? this.callerOrigin : undefined` (`isAgentCaller` is already imported; narrow the
     type to `"agent" | "board"`).
   - `wrapEventChannel`: in **both** `send` and `sendAsync`, when `scriptCaller` is set and the event is an object, assign
     `event.scriptCaller = scriptCaller`. Assign always, so a value that the script put there is replaced.
4. [x] `src/renderer/content/open-actions/browser.ts`, `openBrowserAction`:
   - In the `data.browserPageId` branch, inside `editor instanceof BrowserEditor`, before `addTab` / `navigate`:

     ```ts
     // A script names the page itself, so it needs the same access as for the page's members.
     if (data.scriptCaller) editor.agentGate.requireAccess();
     ```

   - The incognito branch:

     ```ts
     // before
     await pages.openUrlInBrowserTab(data.url!, { incognito: true });
     // after
     await pages.openUrlInBrowserTab(data.url!, { incognito: true, openedByAgent: data.scriptCaller === "agent" });
     ```

5. [x] `doc/architecture/browser-editor.md`: one sentence where the agent access rule is described: an Incognito page is reused only for the
   same owner.

No change: `browser-pages.ts`, `PageCollectionWrapper.ts`, `browser-agent-access.ts`, `BrowserAgentGate.ts`, `page-session-privacy.ts`,
`link-open-menu.ts`, `session-rpc.ts`, `board-host-rpc.ts`, `RendererEventsService.ts`, `BrowserBookmarksModel.ts`. No new English messages.

## Concerns

- **More Incognito pages.** When the only Incognito page belongs to the other owner, a new page opens. This is the intended behavior.
- **A board is not an agent owner** (`originOpensAgentPages`): its Incognito links go to the user's pages, as today. It still cannot read them.
- **`browserPageId` check for a normal page:** `requireAccess` passes for every non-private page, so agents keep that route there.
- The refusal of step 4 reaches the user or the script the way other open-action errors do (`runOpenStep`); the test asserts the effect
  (no tab added), not the message.
- The stamp is a guard on the script facade, like `sessionOnly`. A script with Node access is outside this rule; not this task.

## Test

File: `integration-test/tests/browser/private-sessions/private-sessions.test.mjs`. Both tests need `main.script`
(use `withServers`, which enables scripting): `requires: ["launch"]`.

The test host's `call` and `ctx.script` are **agent** callers. A user action is a click in the app UI: `window.screen.click` with the right
button and `menus[0].click("open-in-incognito")` runs the same handler as the user's click.

Common setup: write a Markdown file `us-2550/links.md` (`ctx.fixture`, `ctx.app.fs.write`) with two links to
`fixturePage(ctx, "profiles", "storage.html")` + `?m=us2550-a` and `?m=us2550-b`; open it with `ctx.app.pages.openFile` (opens as
`md-view`). Helper `userOpen(url)`: `activatePage(ctx, mdPageId)` (the screen facade refuses while a private page is visible), then
`ctx.call("window.screen.click", ['[data-page-id="<id>"] [data-name="markdown-scroll"] a[href="<url>"]', { button: "right" }],
{ dialog: true })` and `ctx.call("menus[0].click", ["open-in-incognito"], { dialog: true })`. Find new pages by comparing `pages.all` ids;
add every new one to `owned.pages`.

1. **"a link the user opens in Incognito does not join an agent's page"**
   1. `openBrowserPage(ctx, fixture, { incognito: true })`: the agent's page A.
   2. `userOpen(urlA)`. Wait for a new `browser-view` page U with `isIncognito === true` and no `openedByAgent`.
      Assert that `pages[A].editor.tabs` still has 1 tab.
   3. `userOpen(urlB)`. Wait until main lists two webviews whose URL holds `us2550-a` and `us2550-b` (as `holdSession` does, with
      `electron.webContents.getAllWebContents()`), and assert that both have the same `session` and that no further page exists.
   - Fails today: step 2 finds no new page; A gets a second tab.
2. **"an agent's Incognito link does not join the user's page"**
   1. `userOpen(urlA)` with no Incognito page open: the user's page U.
   2. `ctx.script`:
      `await app.events.openRawLink.sendAsync(io.createLinkData(urlB, { target: "browser", browserMode: "incognito" }))`.
   3. Wait for a new `browser-view` page with `openedByAgent === true`; assert that its `editor.tabs` holds `urlB`.
   4. `ctx.script` sends `urlA + "&n=2"` with `target: "browser", browserPageId: U` (catch and ignore an error). Then assert that main lists
      no webview with `n=2` after the page list has settled, and that `pages.all` did not grow.
   - Fails today: step 3 finds no new page (the tab is added to U), and step 4 adds a tab to U.

Not tested: rows 6-10 (unchanged code).

### Results on the unfixed code

- "a link the user opens in Incognito does not join an agent's page": FAILED as expected (the agent's page has 2 tabs, expected 1).
- "an agent's Incognito link does not join the user's page": FAILED as expected (no new page for the agent's link; step 4 is not reached).

Each test first waits until the link loads somewhere, so the failure names the wrong place.

### Results on the fixed code

Both new tests PASS (run singly, 0 skipped). `typecheck` and `lint` pass. Not tested: reuse of non-private pages (that code did
not change).

## Acceptance criteria

- [x] With only an agent's Incognito page open, "Open in Incognito" opens a new page; the agent's page keeps its tabs.
- [x] With a user's Incognito page open, "Open in Incognito" adds a tab to it.
- [x] An agent script's Incognito link event opens in an agent's page, never in the user's; with `browserPageId` of a private user page it
  adds nothing.
- [ ] Non-private pages are reused as before.
- [x] `npm run typecheck` and `npm run lint` pass; the two new tests pass.

## At epic end

- `doc/architecture/browser-editor.md` (step 5).
- User guides: `assets/guides/editors/browser/network-and-agent.md` if it describes which Incognito page a link opens in;
  a `whats-new.md` line.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/browser/BrowserEditor.ts` | `matches` requires the same owner |
| `src/renderer/api/types/io.link-data.d.ts` | `scriptCaller` field |
| `src/shared/link-data.ts` | `scriptCaller` is not stored |
| `src/renderer/scripting/api-wrapper/AppWrapper.ts` | Stamps `scriptCaller` on link events |
| `src/renderer/content/open-actions/browser.ts` | Passes the owner; checks access for `browserPageId` |
| `doc/architecture/browser-editor.md` | One sentence |
| `integration-test/tests/browser/private-sessions/private-sessions.test.mjs` | Two tests |
