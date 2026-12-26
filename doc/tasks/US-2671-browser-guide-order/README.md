# US-2671: The browser guide starts with the work

Epic: [EPIC-292](../../epics/EPIC-292.md). Review finding D5. Documentation only.
## Goal
`guides.agents.browser` starts with one short example: open, snapshot, act, wait, read. Video and the
test tools are on pages of their own.

## Background
- Rules: [guide-structure.md](../../standards/guide-structure.md): page at most 20,000 characters, aim for
  7-15 KB, move text verbatim, repoint anchors (`guides:check` checks `.md` links, not anchors).
- Guide pages are found by folder: a new page needs no registry or MCP resource entry. Sizes below are
  characters after the front matter, LF.

## Reproduction

`assets/guides/agents/browser.md` has 17,450 characters. It starts with a web-test link, cinema mode and TV
fullscreen. The first snapshot example comes after them. No example shows open to read.

Checked in the dev app (own loopback page, incognito page opened by the agent):

| Claim | Result |
|---|---|
| The example below works as written (`showBrowserPage`, `navigateAndWait`, `snapshot`, `type` and `click` by ref, `waitFor` text, `innerText`) | Yes |
| The five test-tool rows under "All three hosts share these operations" are true | **No.** `window.screen.addInitScript` is not a member. These rows are only in `BROWSER_EDITOR_MEMBERS`. |
| "`storageState()` is available only on pages opened with `ctx.openBrowser()` or adopted" | **No.** It works on a page from `pages.showBrowserPage` (`agentMayUseBrowserTestPower`: `openedByAgent`). |
| "There is currently a small dispatch race" of `waitForDownload` and the click | **Not proven wrong.** Two MCP requests in one session, 20 runs: the wait IPC left 42-58 ms before `mousePressed` every time. In one script the order is fixed (both pass `ensureReady`, IPC is FIFO). Two HTTP requests still have no guaranteed order. Keep the text; three `web-app-tests` pages say the same. |
| `agents/pages.md` points to "Page targeting resolution" in the browser guide | **Stale.** No page has this heading. |

## Implementation plan

All paths are under `assets/guides/`. "Verbatim" means: change only links, heading level and what is listed here.

### 1. New page `agents/browser-video.md` (975 characters)

Front matter, `# Video and element fullscreen`, `Return to [Browser automation](./browser.md).`
Then, verbatim from `browser.md`: the text under `## Video and element fullscreen` ("TV: ..." to "relative to
that window."), then the paragraph "For cinema mode on an attached video, ...".

### 2. New page `agents/browser-test-tools.md` (7,636 characters)

Front matter, `# Browser test tools`, `Return to [Browser automation](./browser.md).`, "These members exist on browser
pages only, not on boards or `window.screen`."

Then, in this order, all from `browser.md`:

- [x] A `| Member | Purpose |` table with the rows `addInitScript...`, `route...`, `storageState, storage`, `clipboard`, `clock`, taken out of the shared table.
- [x] `## Capturing a download in a web-app test` (was `###`), verbatim.
- [x] `## Init scripts at document start`: its first two paragraphs ("On browser pages, ..." and "Init scripts are a test power: ..."), verbatim.
- [x] `## Storage state` (new heading): the paragraphs "`storageState()` captures ..." to "once per test run." Fix the last sentence:

  ``available only on pages opened with `ctx.openBrowser()` or adopted`` becomes
  ``available only on pages opened by the agent (`pages.showBrowserPage` over MCP, `ctx.openBrowser()`) or adopted``.

- [x] `## Page-scoped test clipboard` and `## Page fake clock` (were `###`), verbatim.
- [x] `## Request routes` (new heading): the paragraph "`route(urlOrRegex, response, options?)`, `unroute(pattern?)`, and `unrouteAll()` provide ...".

### 3. `agents/browser.md` (10,404 characters) - done

Outline, in order:

1. Front matter and `# Browser automation`: unchanged. Delete the line "For repeatable web-app regression checks, ..." ("Read next" has the link).
2. `## Open, snapshot, act, wait` (new): seven `call` lines (open incognito, `navigateAndWait`, `snapshot`,
   `type`, `click`, `waitFor`, `innerText`), then "Take refs from the latest snapshot. An open with a `url`
   can return before the document is ready, so wait before the first action."
3. The paragraph "Open a browser page with `pages.showBrowserPage(...)` ...", verbatim.
4. `## Snapshots and refs` (new heading): from "Use `pages[i].editor` for browser pages and boards." to "not a native `<textarea>`.", verbatim with the JS example.
5. `## Hosts and members`: the introduction; the shared table without the five rows of step 2 (13 rows stay); the host table with the new browser row below; the two `window.screen` privacy paragraphs; then the `window.screen.recording` paragraph, moved up from "Page models".
6. `## Page models and WebMCP tools`: verbatim, without the recording paragraph.
7. `## Read next`: add two rows after the "Wait for elements..." row.

The new browser row (in `browser.md`) adds `url`, `title`, `popups`, `closePopup`, `fullscreen`,
`exitFullscreen`, `getCertificate` and the site actions, links the test tools, and names `waitForSelector`,
`wait`, `exists` and `getText` only as not listed. The two new "Read next" rows are for the two new pages.

### 4. Hidden members on the other pages (US-2669)

- [x] `agents/browser-waits.md`, table row: `` `waitFor` / `waitForSelector` `` becomes `` `waitFor` ``.
- [x] Same page, paragraph below: ``polls every 100 ms. `selector` and `waitForSelector` take every locator form`` becomes ``polls every 100 ms; `time` is in seconds. `selector` takes every locator form``.
- [x] `agents/browser-automation.md`, end of the reads paragraph:

```
before: (hidden too) and `{ nth }` picks from all, unlike actions; `getText`, `getValue`,
        `getAttribute`, `getHtml`, `exists` and `waitFor` use the first match.
after:  (hidden too) and `{ nth }` picks from all, unlike actions; `getValue`, `getAttribute`, `getHtml`
        and `waitFor` use the first match. `innerText(locator, { nth: 0 })` reads the text of the first
        match; the unlisted `getText` reads its raw `textContent` and gives `null` for no match.
```

- [x] `scripting/api/page-editor-facades.md`: ``provide `waitForSelector()`, `waitForNavigation()`,`` becomes ``provide `waitForNavigation()`,``.
- [x] `agents/web-app-tests/browser-models-and-playwright.md`, row of the hidden aliases (`selectOption`, ...): after "Hidden accepted aliases." add ```getText` and `wait` are not listed either.`` The alias table and the `$` hint quote what the code does; keep them.

### 5. Links and anchors - done

| File under `agents/` | Old target | New target |
|---|---|---|
| `browser-automation.md` (test clipboard) | `./browser.md#page-scoped-test-clipboard` | `./browser-test-tools.md#page-scoped-test-clipboard` |
| `browser-automation.md` ("Other operations") | `./browser.md`, text "Browser" | `./browser-test-tools.md`, text "Browser test tools" |
| `browser-waits.md` | `./browser.md#capturing-a-download-in-a-web-app-test` | `./browser-test-tools.md#capturing-a-download-in-a-web-app-test` |
| `temporary-site-extensions.md` | `./browser.md#init-scripts-at-document-start` | `./browser-test-tools.md#init-scripts-at-document-start` |
| `web-app-tests/index.md` ("storage state") | `../browser.md#init-scripts-at-document-start` | `../browser-test-tools.md#storage-state` |
| `boards/bridge-versions-browser-automation.md` ("for lifecycle details") | `../browser.md` | `../browser-test-tools.md`, text "Browser test tools" |
| `pages.md` ("Host fullscreen is distinct ...") | `browser.md`, text "Browser automation" | `browser-video.md`, text "Browser video" |

- [x] `agents/pages.md`: delete the sentence "The exact resolution algorithm (...) is in `persephone://guides/browser` → "Page targeting resolution"." and keep "Rule of thumb: ...". The page has 19,963 of 20,000 characters, so it must not grow.

### 6. Check

- [x] `npm run guides:check` and `npm run lint` pass.
- [x] No old anchor is left: search `assets/` for `browser.md#`; no hit.
- [x] In the dev app, `guides.agents.browser`, `guides.agents["browser-video"]` and `guides.agents["browser-test-tools"]` read in full.
- [x] Navigation question (only this one): **"A video plays in a browser page. How do you show it fullscreen on the TV, the largest display?"**
  Find it with `guides.search("fullscreen TV")`; the hits include `agents/browser-video`.
  Key: `window.moveToDisplay('largest')` (or `windows[i].window`), then `pages["<id>"].editor.fullscreen()`
  with no selector; the tab must be active and visible; `exitFullscreen()` leaves.

## Implementation record

- `guides:check` passed (150 pages), `npm run lint` passed, no `browser.md#` link in `assets/`.
- The three pages read in full through `guides.agents...` in the dev app. `guides.search` "cinema mode" and
  "fake clock" find the new pages. The navigation question is not yet asked.
- Line endings: `browser.md` stays LF; the two new pages and the other pages are CRLF.
- Open: when this was checked, US-2669 had not yet hidden `getText`, `exists`, `waitForSelector` and `wait`.
  "Not listed but still callable" and "the unlisted `getText`" are true only after it lands.

Old `browser.md` (HEAD) against the three new pages, by sentence: 171 old units, 8 not found as they were; all
4 old code blocks are present unchanged. No moved text is lost.

| Old text not found as it was | What happened |
|---|---|
| "For repeatable web-app regression checks, see ..." | Deleted; "Read next" has the link |
| `## Video and element fullscreen` | Now the `#` title of `browser-video.md` |
| Four `###` headings: download, init scripts, test clipboard, fake clock | Now `##` in `browser-test-tools.md` |
| Browser host table row | Replaced by the new row (step 3) |
| "`storageState()` is available only on pages opened with `ctx.openBrowser()` or adopted ..." | Fixed sentence (step 2) |

Text in the new pages that the old page did not have: the example and its two sentences; the headings
"Open, snapshot, act, wait", "Snapshots and refs", "Storage state", "Request routes" and "Browser test tools";
the introductions of the two new pages; the new browser row; two "Read next" rows; the fixed `storageState()`
sentence. Also moved inside `browser.md` or to another page, unchanged: the `window.screen.recording` paragraph,
the cinema mode paragraph and the five test-tool table rows.

## UI tests
None: no code changes and no test reads these texts. `guides:check`, lint and the live read cover it.

**Result of the navigation question** (Claude Haiku, 2026-12-26, one MCP session): correct, 4 calls: overview, `guides.search`, `helpSearch`, `guides["agents/browser-video"]`. It named `window.moveToDisplay` with `largest`, `fullscreen()` without a selector, the visible tab and `exitFullscreen()`.

## Concerns

**Changed after the implementation (owner of the epic):** `getText` stays a listed member, because it differs from `innerText` (US-2669). `browser.md`, `browser-automation.md` and `browser-models-and-playwright.md` say so now; where this plan calls `getText` unlisted, the guides are right.

| Concern | Decision |
|---|---|
| Is a test-tools page needed? | Yes. Without it `browser.md` has about 17,000 characters, over the 7-15 KB aim. |
| Verbatim moves and new text | New text: the example, three headings, one introduction on the test page, the browser row, two "Read next" rows and the fixes above. |
| `waitForDownload` race text | Stays (not proven wrong). |
| `persephone://guides/browser` no longer holds video and test tools | Keep one resource. "Read next" gives the object-model paths; `manifest.ts` does not change. |
| A user reads the video text | Users read `editors/browser/index.md`, which has its own fullscreen and TV text. No change there. |
| `whats-new.md` | No line. Pages of agent guides move; no behavior changes. |
| US-2669 runs at the same time | No shared file. The text here names its hidden members, so both ship together. |
| `browser-automation.md` stays above 15 KB (about 17,900) | Under the limit; a split is not part of D5. |

## Acceptance criteria

- `browser.md` starts with the example and has at most 11,000 characters.
- Video and test tools are on their own pages, found by "Read next" and `guides.search`.
- No browser page names `waitForSelector`, `wait`, `exists` or `getText` other than to say it is not listed.
- The shared table holds only members that all three hosts have.
- `guides:check` and lint pass; no link points to a moved heading.
- The navigation question is answered with the key.

## Files changed

| File (under `assets/guides/`) | Change |
|---|---|
| `agents/browser.md` | New order, example, browser row |
| `agents/browser-video.md`, `agents/browser-test-tools.md` | New |
| `agents/browser-automation.md`, `agents/browser-waits.md`, `agents/pages.md` | Links, hidden members, stale sentence |
| `agents/temporary-site-extensions.md`, `agents/web-app-tests/index.md`, `agents/boards/bridge-versions-browser-automation.md` | One link each |
| `agents/web-app-tests/browser-models-and-playwright.md`, `scripting/api/page-editor-facades.md` | Hidden members |

## Files that need no change

- Links to `browser.md` that stay correct: `agents/ai-vision.md`, `agents/events.md`, `screens/index.md`,
  `editors/browser/network-and-agent.md`, `mcp-setup/available-tools.md`, `mcp-setup/available-resources.md`.
- `agents/index.md`, `guides/index.md`, `agents/browser-frames.md`, `agents/browser-request-routing.md`,
  `src/main/mcp/manifest.ts`, `register-editors.ts`, `scripts/guides-check-entry.ts` (no hub). No descriptor or
  help under `src/` names a heading or a new path.
- `qa/surfaces/editors/browser-gmail.md` (`guides.agents.browser` is still the start); `qa/runs/`, `doc/epics/`,
  `doc/reviews/` and `completed.md` are history. `.agents/`, `.claude/`, `boards-assets/`, `integration-test/`:
  no reference.
