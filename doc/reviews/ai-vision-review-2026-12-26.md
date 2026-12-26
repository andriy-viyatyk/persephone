# Review of the live ai-vision model, 2026-12-26

> **Status:** accepted on 2026-12-26; the four epics of section 8 are done, and H1 and S4 are fixed in `ai-vision` 2.1.0 (US-2673).
>
> **Reviewed:** installed Persephone 5.0.26, through the MCP `call` tool and over HTTP (`127.0.0.1:7865/mcp`), as an agent uses it.
> Source references are to branch `upcoming-v5.0.27` at `c421bc91b`.

## 1. Verdict

**The model is good. Its descriptions and hints are its strongest part. The weak part is browser automation outside the simple case:
a page in the background, a slow navigation, and content inside iframes or shadow DOM.**

| Question | Answer |
|---|---|
| Are the descriptions clear? | Yes, mostly. Short lines, useful `$help`, good error messages. A few signatures name types that are explained nowhere. |
| Do the methods work as expected? | Mostly. Pages, text, grid, files, scripts and settings behaved as described. Unknown options are ignored without a word. |
| Is the structure good? | Yes at the top level. `BrowserEditor` is one flat list of about 90 members and needs groups. `capabilities` contains an endless path. |
| Are the Playwright-like methods reliable? | On the visible page, yes: fast and correct. In four situations, no (B1 to B4), and two of those return a wrong success. |
| Are hints sent only once per session? | Yes. Verified for 11 kinds. `$help` is outside that rule and repeats everything (H1). |

Fix first: **B1** and **B2**. In both, the agent is told that something worked when it did not.

## 2. How it was tested

- A local page with forms, dialogs, pop-ups, downloads, drag and drop, delayed elements, a nested scroller, shadow DOM, a same-origin iframe,
  a cross-site iframe and 300 list rows. All test pages were incognito pages opened by the agent.
- One run of 75 checks on the visible page, then focused runs for navigation, frames, dialogs, tabs, test tools and background pages.
- One public site flow (the Playwright TodoMVC demo).
- Size measurements with `qa/tools/descriptor-report.mjs`.

**Not tested:** board automation (`BoardEditor`), site extensions, WebMCP, Tor, recording, `main.script`, more than one window, Linux, and whether a
weaker model understands the text (that is the job of `qa/surfaces/descriptor-comprehension.md`).

## 3. Browser automation

### What works well

On the visible page an action takes about 60 to 200 ms. These all worked: trusted click, double click, right click, hover, typing (also
multi-line, contenteditable, date and range), check, radio, HTML5 drag, key chords, file upload, wheel, held mouse button, strict matching with
`nth`, waiting for a late element, back / forward / reload, 404 status, new tabs, `route`, `storage`, `addInitScript`, `clock`, `clipboard`,
`waitForDownload`, `setViewport`, screenshots, and refs into a cross-site iframe and into shadow DOM.

Failure messages are specific: "Element is disabled", "covered by `<div#cover>`", a list of the ambiguous matches, "Did you mean `click`?".

### Defects

#### B1. A click on a background page returns success and does nothing (High)

**Fixed (EPIC-289).** The click did arrive, but only after 5 to 9 s; "success without an event" was real for `pressKey` and for `clickAt` on a board.

- **Seen:** `click("#save")` on a page that is not the active tab took 8 to 9 s, returned `null` (success), and the page received no pointer event at
  all. It happened in every try with the default timeout.
- **Second form:** some background pages had a 0×0 viewport, probably because another page covered them before their first layout. With a 4 s
  timeout the click on such a page fails with "covered by unknown element", which does not name
  the real reason. A `role=` read on such a page did not finish in 25 s.
- **Cause of the false success:** `assertClickWasDispatched` (`src/renderer/automation/lost-click.ts`) returns silently when the recorder saw
  neither a press nor a release. It treats "no event at all" as inconclusive.
- **Not documented:** neither the `BrowserEditor` help nor the browser guides say that a page must be visible.
- **Fix:** check visibility before trusted input. Either fail at once with "This page is in the background; call `pages.showPage(id)` first", or make
  input work there. Independently, a recorder that ran completely and saw no event should be an error for a main-frame target.
- An inactive *inner* tab addressed with `tabId` did receive its click, but after 9 s.

#### B2. `navigateAndWait` can return the previous navigation (High)

**Fixed (EPIC-289).**

- **Seen:** after a `navigateAndWait` to a slow page timed out, the next `navigateAndWait("/two")` waited for the slow page and returned
  `{ url: ".../slow", status: null }`. 6 of 6 tries. In one of them the tab also stayed on the slow page.
- **Cause:** `armNavigationWait` (`src/main/cdp/cdp-waits.ts`) accepts any main-frame commit after it is armed. A commit is not matched to the
  navigation that the call started.
- **Fix:** stop the pending load before the new one starts, and match the commit by `loaderId`. Add a test: slow page, short timeout, next navigation.

#### B3. `waitUntil: "networkidle"` never ends on a page with a cross-site iframe (High)

**Fixed (EPIC-289).** The likely cause was right.

- **Seen:** times out on such a page (2 of 2). The same page with a same-origin iframe passes (2 of 2).
- **Likely cause:** the iframe's document request starts in the parent session and ends in the child session. The handler ignores events with a
  `sessionId`, so the request stays in `inFlight` for ever.
- **Impact:** many real pages have such a frame (ads, sign-in, payment, video).

#### B4. Frames and shadow DOM are only partly reachable (High)

**Fixed (EPIC-290).** `evaluate` and `waitFor({ text })` still read the main frame only; the member help says so.

| Content | `snapshot` | Ref | CSS, `text=`, `label=`, `role=` |
|---|---|---|---|
| Shadow DOM (open) | shown | works | **no match** |
| Cross-site iframe | shown, but at the end and not under its iframe | works | no match (documented) |
| Same-origin iframe | **missing** | none; `root` on the iframe returns only the iframe line | no match |

- An agent that reads `button "Shadow button"` in a snapshot and then uses `role=button[name="Shadow button"]` waits 5 s for "Element not found".
  Playwright's selectors do enter open shadow roots.
- A same-origin iframe can be reached only with `evaluate` or coordinates, and nothing in the snapshot says that its content was left out.
- **Fix:** include same-process frames in the snapshot, print frame content below its `Iframe` line, let the selector engines enter open shadow
  roots, and add a `frame` option or a `frame=` step for selectors. Until then, state the limits in `click.$help`.

#### B5. With dialog policy `manual`, the click that opens a dialog blocks for 25 s (Medium)

**Fixed (EPIC-289).**

The click returns `pendingReason: "running"` after 25 s and does not mention the dialog. A client that sends one call at a time cannot answer earlier.
Return at once, for example `{ pending: true, pendingReason: "page-dialog", dialog: { type, message } }`.

#### B6. Smaller points

| # | Finding | Suggested change |
|---|---|---|
| B6.1 | `select("#color", "Blue")` fails: only the option's `value` is matched. Playwright also takes the label. The error does not list the options. | Match value, then label. List up to 10 options in the error. **Fixed (EPIC-290).** |
| B6.2 | A bare ref, `click("e78")`, is read as CSS and ends in "Element not found". | If the string looks like a ref, say: pass `{ ref: "e78" }`. **Fixed (EPIC-290).** |
| B6.3 | `waitForResponse("/api/data")` needs the full URL. The timeout error does not say so. | Accept a path or glob, as `route` does, or name the rule in the error. **Fixed (EPIC-290).** |
| B6.4 | A cut snapshot says "Pass … `interactive: true`" also when that option was already set. | Suggest only what is not in use (`snapshot.ts`, the "Shortened at" line). **Fixed (EPIC-290).** |
| B6.5 | `snapshot({ root: { role: "list" } })` fails with "Cannot read properties of undefined (reading 'includes')". | Accept object locators, or give a real message. **Fixed (EPIC-290).** |
| B6.6 | `evaluate("await fetch(…)")` is a syntax error, while `script.execute` accepts top-level `await`. | Support it, or say "wrap in `async () => {}`" in the help. **Fixed (EPIC-290).** |
| B6.7 | `handleDialog` errors begin with "Error invoking remote method 'browser:handle-dialog'". | Strip the Electron prefix. **Fixed (EPIC-291).** |
| B6.8 | `css=` is not a known engine. The error is a raw `querySelector` syntax error. | Accept `css=`; agents know it from Playwright. **Fixed (EPIC-290).** |
| B6.9 | `status` is `null` when a page changes its hash while loading (TodoMVC). | Keep the document's status after a same-document change during load. **Fixed (EPIC-289).** |

## 4. Other methods

| # | Finding | Severity | Suggested change |
|---|---|---|---|
| M1 | **Unknown options are ignored.** `click("#save", { tiemout: 5 })`, `snapshot({ interactve: true })` and `showBrowserPage({ bogusOption: 1 })` all succeed. The agent believes the option took effect. | High | Add a warning part to the result, as already done for `args` on a property: `Unknown option "tiemout". Did you mean "timeout"?` **Fixed (EPIC-289).** |
| M2 | **`showBrowserPage` returns `null`,** while `openFile` and `addEditorPage` return a page summary. The agent must list the pages again to find its id. | Medium | Return the page summary. **Fixed (EPIC-291).** |
| M3 | Browser pages opened by the agent are all titled "Browser (agent)" and the `pages` list prints no URL. With several open, only the id differs. | Medium | Print the URL or host of the active tab in the child line, for pages the agent may read. **Fixed (EPIC-291).** |
| M4 | `ui.notify` returned only after the toast closed (5 s). The caution says so, but an agent never needs that wait. | Low | Return at once over `call`. **Fixed (EPIC-291).** |
| M5 | Assigning a number to `page.content` fails with "e.match is not a function". | Low | Check the type: "content takes a string". **Fixed (EPIC-291).** |
| M6 | `window.screen` is refused while an incognito page is visible, also one the agent opened. The browser guide says "user-owned" pages only. `window.screen.recording.$help` is refused too. | Low | Correct the guide or the rule. Never refuse `$help`. **Fixed (EPIC-291):** the rule was corrected; help of any refused node is answered. |

Errors are otherwise a strong point. A wrong page id lists the valid ids, a wrong member suggests the right one, and a syntax error gives the offset.

## 5. Descriptions

**Good:** one line per member with one job, cautions only where they matter, "start it before the trigger" on the wait methods, and the overview's areas.
The rules in [ai-vision-descriptors.md](../standards/ai-vision-descriptors.md) work.

| # | Finding | Suggested change |
|---|---|---|
| D1 | Some signatures name a type that no help text explains: `HubTabInput` (`showToolsHubPage`), `NotificationType` (`ui.notify`). Their `$help` only repeats the line. | Print the allowed values. Let `describe-tables-check.mjs` fail on a type name that neither the signature nor the help explains. **Fixed (EPIC-292).** |
| D2 | `navigateAndWait.$help` and `waitForURL.$help` add nothing. The `waitUntil` values are only in the `BrowserEditor` body. | Put the options in the member's own help. **Fixed (EPIC-292).** |
| D3 | Some calls use a different pattern form: `waitForResponse` and `waitForURL` take an exact URL, `route` takes a glob. | One rule for all three, or name the form in each member line. **Fixed (EPIC-290).** |
| D4 | The page field `routed` is not in the field list of `pages.$help`. | Document or remove it. **Fixed (EPIC-291).** |
| D5 | The guide `agents/browser` starts with cinema mode and TV fullscreen. The first snapshot example comes after them. | Move video to its own page. Start with: open, snapshot, act, wait. **Fixed (EPIC-292).** |
| D6 | No `BrowserEditor` help exists until a browser page is open, so an agent cannot plan before it opens one. | Let help be read by kind, for example `editors["browser-view"].$help`. **Fixed (EPIC-292).** |

## 6. Structure

**The top level is good.** The seven areas in the overview are easy to follow, and `pages[i].editor` is a clear centre. I would not move any root member.

### S1. Group the members of `BrowserEditor`

**Fixed (EPIC-292),** with nine groups.

It is the largest kind (about 11,200 characters of members and body). The shared automation methods have a title; everything after them is one flat list
in no visible order: `id` and `name` stand between `unrouteAll` and `waitForDownload`, and `url`, `navigate` and `tabs` come after the site
extension and test members. Proposed order, using the existing `IAiMember.group`:

1. **Page and navigation:** `url`, `title`, `navigateAndWait`, `navigate`, `back`, `forward`, `reload`, `waitForURL`, `waitForNavigation`
2. **Act, read, wait:** the shared methods, split into these three
3. **Tabs, pop-ups, dialogs:** `tabs`, `activeTab`, `addTab`, `switchTab`, `closeTab`, `popups`, `closePopup`, `dialogs`, `handleDialog`
4. **Test tools (agent-opened pages):** `route`, `storageState`, `addInitScript`, `clock`, `clipboard`, `waitForDownload`, …
5. **Site extension:** `siteActions`, `trustSiteExtension`, `attachTestExtension`, …
6. **View and browser controls:** `setViewport`, `fullscreen`, `elements`, `highlight`, …

Groups change no path, so existing scripts keep working.

### S2. Hide the duplicates

**Fixed (EPIC-292).** `getText` and `innerText` are both listed: measured, they do not do the same work.

Several members do the same work: `waitForSelector` and `waitFor`; `wait` and `waitFor({ time })`; `exists` and `count`; `getText` and `innerText`.
Keep them callable but unlisted, as the Playwright aliases (`fill`, `press`, `goto`) already are. Note that `getText` takes the first match
while `innerText` is strict, so say which one to use.

### S3. `capabilities` contains itself

**Fixed (EPIC-291).** The size report stopped for another reason: two grouped pages list each other. A name with a hyphen belongs to a channel, which an agent cannot call, so only the printed path was wrong.

`capabilities["text.open"].providers["persephone"].providers["persephone"]…` never ends, because a pinned provider returns a full `CapabilityNode` that
has `providers` again (`namespaces/capabilities.ts`). It fills `helpSearch` results with repeated paths, and the size report stopped at its limit of
900 nodes. A pinned node should have no `providers`.

The same node prints a path that cannot be called: `capabilities["agent.session"].list-sessions`. It must be `["list-sessions"]`.

### S4. `helpSearch` ranks poorly

**Fixed (US-2673, `ai-vision` 2.1.0).**

- "open a file" returns `explorer.openSearch()`, `settings.elements` and `fs.showOpenDialog()` first. `pages.openFile` is not in the first five.
- "click a button in a web page" puts a board page's `click` first and does not say that a browser page has it too.
- One member appears twice (its line and its `$help`), and shared members appear once per host.
- **Fix:** match whole words in member names first, merge results by member, and list the hosts in one entry.

## 7. Hints and size

**Hint memory works as described.**

| Check | Result |
|---|---|
| Same path read twice (`pages`, `fs`, `window`, `window.screen`, browser editor, `boards`, `settings`, …) | Member list the first time only. Example: `fs` 2,262, then 111 characters |
| Another instance of the same kind (`pages[0]`, then `pages[1]`) | Not repeated |
| Members shared by `window.screen` and a browser page | Not repeated for the second host |
| `hints: "always"` / `"never"` | Both respected; a `never` read does not use up the first hint |
| Call without a path | Resets the memory |
| Two sessions | Separate memories |
| Error on a kind not seen yet | Sends the member list, and counts as sent |

| # | Finding | Suggested change |
|---|---|---|
| H1 | **`$help` always repeats the full member list,** also right after the hint sent it, and with `hints: "never"`. `pages.$help` is 6,207 characters each time. Reading `$help` also does not count as sent: the next plain read sends the members again. | Leave out members that this session already has ("members: sent earlier; `hints: "always"` repeats them"), and count `$help` as sent. **Fixed (US-2673, `ai-vision` 2.1.0):** `$help` then prints the names, and says how to get the lines again. |
| H2 | **Reading `guides` returns about 22,400 characters every time.** 19,900 are a cut JSON tree with entries such as `"…": "2 more fields"`. The hint below it (2,500 characters) already holds the useful list. | Return a short summary as the value, like other nodes. Keep the full tree behind a method. **Fixed (EPIC-291).** |
| H3 | Every new session starts with an event about a changed board shape, for a page the agent never used. | Send this event only for pages the agent has read. **Fixed (EPIC-291).** |

## 8. Roadmap

Four epics, one after another. A wrong success is worse than an error, so it comes first. Each epic document holds its own design.

| Epic | Findings | Result for the agent | Status |
|---|---|---|---|
| A. A success is a success | B1, B2, B3, B5, B6.9, M1 | No call reports something that did not happen, and no wait hangs on a page that is ready | [EPIC-289](../epics/EPIC-289.md) Done |
| B. Frames, shadow DOM, locators | B4, B6.1 to B6.6, B6.8, D3 | What a snapshot shows can be addressed, and what cannot be shown is named | [EPIC-290](../epics/EPIC-290.md) Done |
| C. Shorter and more useful answers | M2 to M6, B6.7, H2, H3, S3, D4 | Fewer calls and fewer characters for the same knowledge | [EPIC-291](../epics/EPIC-291.md) Done |
| D. Help and structure | S1, S2, D1, D2, D5, D6 | Members are found faster; comprehension questions run before and after | [EPIC-292](../epics/EPIC-292.md) Done |

**Not in these epics:** H1 (`$help` repeats the member list) and S4 (`helpSearch` ranking) are code of the `ai-vision` library
(`core/hint`, `core/help-search`). They were released afterwards as `ai-vision` 2.1.0 (US-2673).

B1, B2, B3 and B4 each need a UI test that fails without the fix. The current tests appear to use a visible page and complete navigations, which would
explain why these were not found; I did not check the suite for this.
