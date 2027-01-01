# Task Backlog

Ideas and future tasks not yet planned for implementation.

- [ ] **Follow the OS light/dark theme, all platforms.**
- [ ] **Peer network (connect Persephones across machines).** Joined ai-vision, remote trees and files, optional
  chat, over provider boards (`persephone.networking@1`) with core-owned identity, end-to-end encryption, approvals
  and channel grants; reference hub on the user's Azure VM. Five phases in
  [peer-network-roadmap.md](../reviews/archive/peer-network-roadmap.md) (idea, 2026-12-04; not yet split into epics).
  Supersedes EPIC-039's transport and pairing design.
- [ ] **Remote trees (SSH / FTP / Kudu boards).** Boards supply Explorer trees; five phases in
  [remote-trees-roadmap.md](../reviews/archive/remote-trees-roadmap.md); phases 1–4 were EPIC-217..EPIC-220 (board trees, cross-tree copy/move, SSH and FTP boards; completed 2026-11-27/28); phase 5 was EPIC-223 (Kudu board, completed 2026-12-04). Remaining ideas: the roadmap's "Later / optional" list and a longer host deadline for `writeCommit` (uploads where the commit is the whole transfer, as in the Kudu board).

## Follow-ups from EPIC-293 and EPIC-294 (persephone-ui-kit)

Before a release:

- [ ] **Full UI run on a production build**, on Windows and Ubuntu. The last full run was of a dev build (2027-01-01).

Found and not repaired:

- [ ] **A browser profile that is deleted and made again at once** gets a page that can't load (`ERR_PROXY_CONNECTION_FAILED`): `browserProfiles.remove` saves the settings before main ends the session. Seen twice under load in `browser/permissions` "a profile with a capital…".
- [ ] **The Explorer that is opened for the first time beside an open file** doesn't select that file.
- [ ] **A Markdown link `/map.md`** becomes `map.md.md` (`resolveAdoWikiLink`).
- [ ] **The script panel says nothing** when a script of the library can't be read.
- [ ] **Column settings of a grid** are lost when the window ends without closing within about 200 ms after the change.
- [ ] **`page.content` and `editor.status` of the environment variables** are empty and "ok" until the file is read (agents; older than the epics).
- [ ] **After an agent has typed into a web page while a dialog is open**, the focus stays in the web page.
- [ ] **No names for agents:** lists below selects, tags and suggestions, a mark of the minimap, the x of an input. The kit takes `title` of an element away while the mouse is on it.
- [ ] **A click in the middle of a narrow browser tab** is cut off for agents; `position` helps.

Ideas and refactoring:

- [ ] **BASE-R5, BASE-R6** of the [review](../reviews/ui-kit-review-2026-12-31.md): grid and Markdown viewer out of the first load; bundled packages not shipped a second time.
- [ ] **TREE-R3, second half:** the folder page on a list of the kit with several selected rows.
- [ ] **CONT-R4:** F3 in very long documents is slow; needs a profile first.
- [ ] **CSV:** the grid and the kit share one reader and writer; Persephone still reads with `csv-parse`.
- [ ] **UI tests:** `withUserClipboard` can hide the real error; three terminal tests run out of time on a computer that is fully busy, of which "PowerShell integration works under a Restricted policy" wasn't looked into.
- [ ] **`docs-check` doesn't see into the submodule**, so paths into `ui-kit/` are written in backticks and nothing checks them.

## Follow-ups from EPIC-292 (ai-vision review, epic D)

- [ ] **A read by `{ ref }` of a removed element answers with its old content.** `count({ ref })` gives 1 and `innerText({ ref })` the old text after the element has left the DOM; the string form `ref=e5` says that the ref is stale. Confirmed live.
- [ ] **`waitFor` takes an unknown `state`** and waits as for `hidden` ("Timed out waiting for visble selector"), and `waitFor()` without an argument fails with "Cannot read properties of undefined". Both need a plain error. Confirmed live.
- [ ] **Options that are accepted and ignored:** `dragTo` (`button`, `clickCount`, `nativeMenu`), `mouseMove` (`button`, `nativeMenu`), `mouseUp` (`nativeMenu`). The help says so since US-2670; decide whether to implement them or to take them out of the types.

## Follow-ups from EPIC-291 (ai-vision review, epic C)

- [ ] **`pages[i].grouped.$help` creates the grouped page.** The library reads a property before it explains it, and reading `grouped` has a side effect. The refused form is safe since US-2667; the ordinary one is not. Confirmed live; the clean fix is in the library (explain a member with a `caution` from its row).
- [ ] **`ui.addScreenLock()` over `call` cannot be released.** The handle with `release` does not survive the call, so the overlay stays until a reload. Found by reading in US-2666, not tried.
- [ ] **`guides.agents["ai-vision"]` is close to the default answer length.** With CRLF line endings (a Windows checkout) the page is 20,121 characters and cut by 121; the limit is 20,000. Split it, or read guides with LF. Seen in US-2668.

## Follow-ups from EPIC-290 (ai-vision review, epic B)

- [ ] **`evaluate`, `waitForFunction` and `waitFor({ text })` in a frame.** They read the main frame only (the help says so). A frame is read with a `frame=` selector.
- [ ] **A drag into or out of a cross-site frame** is refused: the two sides are different CDP sessions.
- [ ] **An iframe with the role `button` or `img`** is not recognized as a frame in a snapshot, and nothing names it.
- [ ] **`role=…[include-hidden]` in a frame that is scrolled out of view** can end in `page-not-rendered`: Chromium does not answer the query there (read in the code, not run).
- [ ] **`query()` leaves one remote object unreleased** in the page for each call (older than the epic).
- [ ] **The first `label=` on a page with very many form controls is slow** (17 s with 20,000 controls, Chromium's `labels`; older than the epic).

## Follow-ups from EPIC-289 (ai-vision review, epic A)

- [ ] **Automation in a minimized window is slow and has no screenshot.** Clicks took 0.1 to 18 s, and a screenshot failed with `page-not-rendered`. The final form was tried once (2026-12-26, a small page): a click took 0.1 s and a `role=` count 1 s; a screenshot was not tried.
- [ ] **A click on a background page that opens a dialog under the policy `manual`** leaves the focus on that hidden page until the dialog is answered.
- [ ] **A wheel in a script whose page handler opens a dialog under `manual`** ends with `page-not-rendered` (read in the code, not run).
- [ ] **`waitForNavigation` right after a call that starts the navigation** timed out in 2 of 12 tries on a visible page, probably because the load was over before the wait was armed. Not proven.
- [ ] **During an operation on a background page, `window.screen` with `evaluate` or a selector** can reach the toolbar and tab titles of that page; its snapshot and screenshot cannot.
- [ ] **A board does not warn about an option that only a browser page knows** (`dialogs({ policy })`): the path does not say which of the two it is.

## Follow-ups from EPIC-130 (editors follow file and folder moves)

- [ ] **Follow moved video sources.** Pipe-backed video sources currently recover only when a
  provider becomes available, and local video sessions own no content pipe. Rebind/restart video
  playback after a confirmed source move with explicit handling for active stream state.
- [ ] **External folder renames are blocked by Persephone's watchers.** Windows refuses to rename a
  folder from outside Persephone (Windows Explorer, `git`, an agent's `mv`) while Persephone holds
  an `fs.watch` handle on a folder inside it — and every open file holds one on its parent folder.
  US-1697 suspends watchers only around in-app moves. Options: watch the nearest common ancestor
  recursively instead of each parent folder, or reopen handles lazily.
- [ ] **Explorer page follows its moved root folder**, and **non-content-host boards follow a moved
  source file** (EPIC-130 out of scope).

---

## Demo recording — the parts deferred from US-1618

[US-1618](US-1618-video-recording/README.md) adds window/page/editor recording for the user and
for agents (`window.screen.recording.*`). Left out:

- [ ] **Visual pointer for agent demos.** While an agent records a demo it drives the app through
  `call`, so viewers see things change with no cursor to follow. Add an overlay pointer the agent
  can move (and "click" with a ripple) during a recording, ideally moving automatically to the
  element an automation action targets. Lives in the app shell above page content so it is part
  of every recording region.

---

## Agent cold start — the parts deferred from US-929

[US-929](US-929-agent-cold-start/README.md) covered what an agent can do with filesystem tools
alone (settings apply on disk change, an install-root `README.txt`, settings documented in the
guides). Three things were deliberately left out.

- [ ] **Main-process ownership of global settings.** Today every renderer window actuates
  `mcp.enabled` / `mneme.enabled`, so opening two windows double-calls start/stop and correctness
  rests entirely on those functions being idempotent. The clean end state: the main process
  watches `appSettings.json` and owns starting/stopping MCP and Mneme; renderers stop calling
  `setMcpEnabled` / `setMnemeEnabled`. Removes the startup double-call and the fragile reliance
  on idempotency. Per-window settings (script library path, theme, board vars, connection models)
  stay in the renderer — the split is global-vs-per-window, not main-vs-renderer.
- [ ] **Configure the agent for the user.** The real cold-start blocker is not documentation but
  the client config. Settings already offers *Copy Config*; going from "copy this" to "write it
  for me" (the MCP entry in the user's agent config, optionally a short block appended to
  `~/.claude/CLAUDE.md` — the only file that loads on every session regardless of directory)
  removes the step a first-time user is least equipped to do. A **Claude Code plugin** published
  from the repo could carry the MCP config and the guides together and install in one command;
  worth evaluating first, as it may subsume the rest.

---

## Dependency & Platform Updates (deferred / residual from EPIC-040)

Carried over when [EPIC-040](../epics/completed.md) closed (2026-07-13). Open a fresh
dependency-update epic when the next upgrade cycle starts.

- [ ] **TypeScript 5.9 → 7.0** — deferred from US-826 (EPIC-040). TS 7 is the native Go compiler
  with no JS compiler API; `@typescript-eslint/*` peer-caps `typescript` `<6.1.0` and consumes the
  JS API, so a full swap breaks lint. Revisit once typescript-eslint ships native-TS7 support.
- [ ] **Fuses hardening** — optional security follow-up. `@electron/fuses` was dropped as a direct
  dep when Forge was removed (US-827); fuses were never actually applied in shipped builds. To
  harden the packaged binary (e.g. `RunAsNode` off, cookie-encryption on), add an electron-builder
  `afterPack` hook that flips the fuses. Not a version bump — a deliberate hardening task.
- [ ] **US-821 release-time QA (residual)** — verify in a **VMP-signed** E43 build that Widevine
  DRM playback (Netflix / Disney+ / Spotify web) is licensed and plays, and that the packaged
  NSIS installer builds and launches. Cannot be checked locally; confirm when the next signed
  build ships. (Code + docs for the Electron 43 upgrade are complete and reviewed.)

---

## Code signing — apply to SignPath Foundation

Persephone ships unsigned. Verified on an installed 4.0.20 build: `Get-AuthenticodeSignature`
on `persephone.exe` returns `NotSigned`. That is worth fixing on its own merits, and it is also
the hard prerequisite for the Windows 11 context-menu item below.

**[SignPath Foundation](https://signpath.io) signs qualifying open-source projects for free**,
OV-level, through a managed CI pipeline. Persephone is MIT-licensed with a public repo, which is
their target profile. Apply there first — every other route costs money:

| Option | Cost | Catch |
|---|---|---|
| SignPath Foundation | Free | Must qualify as OSS |
| Microsoft Store (MSIX) | Free | Store re-signs, but it is a different distribution path |
| Azure Artifact Signing (was Trusted Signing) | ~$9.99/mo | Individuals: **USA and Canada only**; organizations add EU and UK |
| OV certificate | $150–300/yr | HSM or USB token required since June 2023 — a physical token cannot be used from GitHub Actions |
| EV certificate | $400+/yr | Not worth it, see below |

- [ ] **Apply to SignPath Foundation**, then wire signing into `.github/workflows/publish.yml`.
  Note the existing Castlabs EVS step is **VMP** signing for Widevine — unrelated to Authenticode
  and not a substitute. `scripts/vmp-sign.mjs` runs on `afterSign` precisely because on Windows
  VMP signing must follow Authenticode, so an added signtool step must stay ahead of it.

Two facts that change the usual reasoning, both current as of Microsoft's April 2026 guidance:

- **Signing does not remove the SmartScreen warning.** EV's instant-bypass behavior was removed in
  2024; every certificate type now builds reputation per file hash over time. Unsigned still gets
  a materially stronger block, and enterprises may refuse unsigned binaries outright — but do not
  expect a clean first-download experience the day signing lands.
- **From 15 February 2026 certificate lifespans are capped at one year**, so multi-year prepaid
  discounts on traditional certificates are gone.

### Dependent: "Open with persephone" in the Windows 11 top-level context menu

Our Explorer entries are classic registry verbs (`*\shell\`, `Directory\shell\`,
`Directory\Background\shell\`), and Windows 11 puts **every** classic verb under *Show more
options* regardless of publisher. The modern menu only shows commands from apps implementing
`IExplorerCommand` registered through an MSIX package manifest.

VS Code does exactly this — confirmed by reading its manifest on a dev machine: a sparse package
(`Microsoft.VisualStudioCode_…_neutral`, `AllowExternalContent`) declaring
`windows.fileExplorerContextMenus` for `Directory`, `Directory\Background` and `*` — the same
three surfaces we already register — backed by a COM server (`code_explorer_command_x64.dll`).

- [ ] **Blocked on signing above.** Needs a native `IExplorerCommand` DLL (Rust + `windows-rs` is
  viable — the repo already ships three Rust binaries), a sparse MSIX manifest, and installer
  registration. The package must be signed by a certificate the machine already trusts;
  self-signed only works where the cert has been deployed to Trusted Root, so it is not an option
  for public distribution. Users can reach the current entry with Shift+right-click meanwhile.

---

## Follow-ups from the in-app guides roadmap (complete)

The in-app guides roadmap (`doc/in-app-guides-roadmap.md`, retired to git history 2026-09-08 once
implemented) closed 2026-09-07 with EPIC-092..095; `docs/` is gone and `assets/guides/` ships inside
the app. Its closing note's consolidated **Needs user check** list is carried here so nothing stays
buried in a deleted document. Two items are shaped as tasks rather than user questions, and both are
fixes at a shared surface rather than in the guides:

- **`helpSearch` does not descend into the `guides` node** (EPIC-095 gate). The root's `guides`
  member line is searchable but the node is never entered, so `guides.whatsNew` and `guides.search`
  are undiscoverable through object-model search. Degrades gracefully via the no-match hint, so it
  is polish, not a defect.
- **`PathSyntaxError` does not suggest bracket syntax for a hyphenated segment** (EPIC-092 gate).
  Fixing it at the parser fixes hyphenated paths at every root rather than per tree.

The remaining items are one user sentence each from being settled; none is blocking:

- **Front matter in the GitHub preview** (EPIC-092). A `---` block renders as a table or literal
  text depending on the viewer. Accepted because the in-app copy is canonical.
- **The API reference's long-term fate** (EPIC-092, EPIC-095). Kept, audience `user`, 16 pages, no
  usage evidence. An About-page guide-open counter would settle it and wants its own task (privacy
  shape).
- **External links to `docs/` now 404** (EPIC-095). Accepted; two one-line redirect stubs can come
  back if a published link is known.
- **Whether *Show agent guides* should be sticky** (EPIC-093). Browser state today; a persisted
  `app.settings` entry is a small follow-up.
- **Whether the guide browser needs its own search box** (EPIC-093). Deferred so the pane could
  prove itself first.
- **Screenshots stay out of the guides** (EPIC-094). Additive over finished pages if wanted.
- **`editors/index.md` shrank to a table** (EPIC-094). A bookmark to the long catalogue lands
  somewhere different.
- **The per-toolbar "?" button is declined** (EPIC-095). Additive if wanted anyway.

## Editor ideas

- [ ] **TypeScript project IntelliSense without a board.** Today project IntelliSense and the
  **Show TypeScript errors** toolbar toggle on `.ts`/`.tsx` pages exist only for folders an open
  board registered with `persephone.registerTypeScriptProject(root)` (bridge 1.47.0); a `.ts` file in
  an ordinary folder with a `tsconfig.json` gets neither. Idea: discover the nearest `tsconfig.json`
  above an opened `.ts`/`.tsx` file and register that folder automatically. The registry
  (`src/renderer/api/ts-project-registry.ts`) is keyed by owner ids that are board frame ids today,
  so this needs a non-board owner (e.g. the page) and a release rule when the last page closes. Open
  questions: cost of loading a large project on every `.ts` open (a setting, or only on demand when
  the user turns the toggle on?), and how it coexists with a board that registers the same root.
  Raised 2026-11-15 while fixing US-2002 (the toggle wrongly appeared after a word-wrap toggle).

## Recorded Epics (not currently planned)

Epics with a written design that are **not** scheduled work — recorded ideas kept out of the
dashboard so it only shows what is actually being worked on. Each doc keeps its full breakdown;
the task ids below are reserved. To pick one up, move its entry back to the **Planned** section
of [`active-work.md`](../active-work.md) along with its task list.

### De-React package 8 — teardown-rebuild renders, `{state,setState}` props, ref drilling

- **Two `lastProjection` chains** in `editors/git-tree/GitRefsView.ts` and
  `editors/markdown/MarkdownBodyView.ts` could use selector `bind()` (rest done: the
  `PopoverView` chain is gone).
- **The `{ current: T }` ref boxes** (`components/git-tree/GitTreeView.ts:204,242`) — still
  recorded. Out of scope for US-1282, which is scoped to `headerRef`.

### [EPIC-138: Persephone as a runtime for agent-built tools](../epics/EPIC-138.md)

An agent installs Persephone with one command (`winget install` / `scoop install`), writes the
user's tool as a board, and puts a shortcut for it on the user's desktop; the user runs the tool
without ever opening Persephone itself. Builds on EPIC-136's standalone board windows and adds a
`persephone` CLI on PATH, a board host mode with no tray or app notices, package-manager
publishing, and an agent guide with `llms.txt` on the site. 5 tasks: US-1778 … US-1782.

### [EPIC-039: Secure Peer-to-Peer Connections](../epics/EPIC-039.md) (Contacts, Chat, Remote Control)

End-to-end-encrypted connection between two Persephone instances — out-of-band contact pairing
(pinned public keys), chat, a `peer://` provider for editing a file on the peer's disk, remote
command control, and a remote window mirror. Persephone's own libsodium layer is the security
boundary; the transport is pluggable (MQTT backend first). 8 tasks: US-813 … US-820.
**Superseded (2026-12-04)** by the [peer network roadmap](../reviews/archive/peer-network-roadmap.md), which keeps its feature
ideas but replaces the MQTT transport and contact-file pairing with provider boards and a hub.

### [EPIC-022: LinkEditor Embedded Scripts](../epics/EPIC-022.md)

Scripts stored inside `.link.json` files, organized in a "Scripts" panel and triggered by link
events (add/update, before open), so a link collection is self-contained and portable. Runs on
the existing ScriptRunner with an injected scope; each script edits in Monaco over a virtual
`IProvider` backed by the LinkViewModel. 8 tasks: US-396 … US-403.

### [EPIC-011: Chrome Extension Support for Built-in Browser](../epics/EPIC-011.md)

Load Chrome extensions (ad blockers, password managers, devtools) into the built-in browser's
tabs, per the `electron-chrome-web-store` / profile-scoped-session approach that Flow Browser
uses on the same Castlabs fork. Manifest V3 support is only partial upstream. No task breakdown
written; the doc carries the research notes.

---

## Architecture Improvements

### Cache clean-up of a closed page reaches the new page with the same id

`mcp-ui-log` and `mcp-server-log` have fixed page ids. When the page is closed and opened again at once,
`editorCache.deleteFiles(id)` of the old page can delete the draft, or its temporary file, that `EditorDraftStore` of the
new page is writing: "Unsaved changes of MCP Log.log.jsonl could not be written to disk: ENOENT … rename". The write is
tried again after 5 seconds. Seen once on 2026-12-26 (US-2655), where the message covered the button of the test "Log
View button dialog records the selected button". The clean-up has to belong to the page instance, not to the id; the
rules for "session only" pages and queued writes must stay.

### Follow-ups from EPIC-287 (a shorter UI test run)

- [ ] **Fewer Git commands for one Publish or Release click** (see "One Publish or Release click" under EPIC-282) is also the largest saving left in the UI suite: the catalog modules take about half of its test time, and
  almost all of that is Git.
- [ ] **After a junction was made under an open Explorer, the first `expand` showed an expanded row without content and without an error;** collapse and expand again showed it. Seen while a test was written, not
  investigated. (US-2651)
- [ ] **With `--workers`, a test app that starts can take the focus** from the app of another worker on the main desktop. No test failed for it so far; `--desktop 2` avoids it. (US-2649)
- [ ] **The files that run alone** (`alone`, about 25) run one after another. A file with one clipboard test keeps all of its tests there; `sidebar/explorer` and `editors/folder` are the largest. (US-2649)

### Follow-ups from EPIC-286 (documents for agents)

Details of the NAV2 items: [11-navigability.md](../reviews/code-review-2026-12-24/11-navigability.md).

- [ ] **NAV2-2: one record per URL scheme** in `src/shared/url-schemes.ts`, with one field for each question (reserved, looks like a host name, allowed in a link, local content,
  readable by a board). Today a new scheme is spelled by hand in each list, and nothing fails when one is forgotten; the recipe "A content provider or URL scheme" in
  [how-to-add.md](../standards/how-to-add.md) names the places. The sanitizer lists are a security boundary: compare the sets before and after. Effort M.
- [ ] **NAV2-6: repair the comments that lost their task id,** and the codes that no document explains (`HS1`, `GR8`, `MO5`, `BR-IMPL2`, `Concern E`). By hand. Effort S.
- [ ] **NAV2-7: give the board half of the catalog its own names:** `src/shared/board/catalog-*.ts` has the file names and two exports of `src/shared/catalog/`. Effort S.
- [ ] **NAV2-8: tab titles as rows, not files:** the small `*-tab-title.ts` files become rows of `editors/tab-title-registry.ts`; `board` and `board-info` stay functions. Effort S.
- [ ] **The meter of the transcript toolbar is not reset when its controller changes:** `TranscriptToolbarContributionView.onUpdate` compares the new props with `this.props`,
  which `VanillaView.update` has already replaced. Keep the last controller in a field. (US-2645)
- [ ] **A board with `editorSources: "any"` is missing in the editor switch list of a document that is not a local file:** `BoardEditorSource.switchCandidates` does not ask for the flag;
  Open and Open With do. (US-2643)
- [ ] **The bookmarks drawer of the browser stays open after a click on a link;** only Escape and the backdrop close it, although the architecture page said that a click does. Decide
  which is right. (US-2641)
- [ ] **`events.wait` of a board: the cursor is shared by all frames of one board editor** (`boardEventCursor` in `renderer/api/boards/board-host-rpc.ts`), although its comment says "per frame". A wait in
  the main view can take the event that a secondary view waits for. (US-2642)
- [ ] **The help of `image.read()` says to raise `maxLength` for a big image,** but ai-vision seems to return a top-level image whole. Check and correct the text (`ImageEditorFacade`). (US-2642)
- [ ] **Mneme: `add_root` and `remove_root` send no `resources/list_changed`.** (US-2646)
- [ ] **`pages` has no compile check against `IPageCollection`** (the rest of NAV2-5): a member added only to `pages.d.ts` fails no check. Effort S. (US-2640)
- [ ] **About 77 links in the documents of EPIC-252 to 269 point to deleted task folders.** Replace a link by the plain id when its folder is deleted. (review 11, small items)
- [ ] **Small items of review 11:** untranslated texts ("Save File As" and "Save File" in `TextFileIOModel`, the badge word "Archive" in `EditorStatusBarView`), the image extension list in six places,
  `PagesPersistenceModel` with an unindented `try`, three tables for each settings section (NAV-7).

### Follow-ups from EPIC-285

- [ ] **A file that is opened from Explorer while Persephone waits for the answer to a "save changes?" question is lost when the quit then goes through** (the held launch is
  dropped with a log line, `AppLifecycle.runDisposal`). The launcher waits only 5 s for the answer. The held arguments could be given to a new start of the app. (US-2634)
- [ ] **Mneme: a document written into an ignored folder is indexed and embedded until the next pass drops it** (`is_indexable`, `store/walk.rs`, looks only at the include list).
- [ ] **Mneme: `rename` between roots on different drives fails** (`move_entry` has no copy fallback).
- [ ] **Mneme: `mneme search` repeats the lane choice, merge and sort of `ServerState::search`** (`main.rs`).
- [ ] **Mneme: the default model name and precision are written in four places** (`model/mod.rs`, `index/path.rs`, `index/open.rs`, `scripts/dev-mneme-model.mjs`).
- [ ] **The Mneme tests run nowhere automatically:** `publish.yml` only builds the crates. The end of Mneme after a crash of Persephone (`tests/serve_process.rs`) is proven on Windows only; run it once on Linux.
- [ ] **Every user of a shared machine can connect to Mneme on loopback** and call `add_root` for any folder that its owner can read (review NAT-B30). It needs an access token that Persephone creates.
- [ ] **Renaming a Mneme document from its page tab fails** (`fpDirname` / `fpJoin` on a `mneme://` link); the tree can rename it. (US-2636)
- [ ] **`pages.openUrl` refuses a raw `mneme://` link with a space;** the encoded link and `app.openRawLink` work. (US-2636)

### Follow-ups from EPIC-284 (scripts and automation)

Refactorings of the reviews of [scripting](../reviews/code-review-2026-12-24/07-scripting-agent-surface.md) and [testing](../reviews/code-review-2026-12-24/06-automation-testing.md) that no
open task takes. The SCR and AUT numbers without a 2 are described in the first round ([07](../reviews/code-review-2026-12-21/07-scripting-agent-surface.md),
[06](../reviews/code-review-2026-12-21/06-automation-testing.md)).

- [ ] **SCR-4: one loopback MCP server class** for the public and the private endpoint; both files got the same fixes twice. Effort M.
- [ ] **SCR-5: one object for each MCP client connection,** in `api/` and not in the folder of the MCP Inspector (`api/mneme-connection.ts` imports it from there). Effort M.
- [ ] **SCR-9: strict null checks for the MCP Inspector:** 58 places, no real null; create the child views in the constructor. Effort S.
- [ ] **SCR-10: one guide index in the main process;** each MCP session builds two. Effort S.
- [ ] **AUT-3: the test runner takes its request limit from the call policy,** so `site.waitFor({ timeout: 40_000 })` does not fail at 30 s. Effort S.
- [ ] **AUT-4: the CDP waits use `PendingRequests`, and the navigation wait is a class.** Take it with the next navigation bug. Effort M.
- [ ] **AUT-8: one bundle table** for `dev.mjs` and `build-prod.mjs`, one runner for the three check scripts. Effort S.
- [ ] **AUT2-5: delete old test reports:** `integration-test/reports/runs/` is never cleaned (more than 1 GB). Keep 14 days and the newest full run. Effort S.
- [ ] **Some automation waits have no limit while a frame or page is blocked;** each ends only at the bridge timeout: `waitFor`, `waitForSelector`, `waitFor({ text })` (`renderer/automation/queries.ts`)
  and the actionability retry (`locator.ts`) check the deadline between polls; `pageEventsForSender` (`cdp-page-events.ts`) waits for `Page.enable` / `Runtime.enable`; `AutomationSurface`
  readiness runs before a wait's clock. (US-2632)
- [ ] **`ui.log`, `ui.show` and dialogs of a script on a private page write into the ordinary Log View,** which is saved and which agents can read. `console` lines are not forwarded
  there. A private script needs its own session-only log page. (US-2629)
- [ ] **`ui.preventConsoleLog()` and its two siblings are forgotten** when the Log View is closed and `ui` opens it again. (US-2629)
- [ ] **An `Error` inside a script result is shown as `{}`;** the console of `main.script` has only `log`, `error`, `warn` and `info`; a TypeScript `namespace` in a script is dropped
  without a message. (US-2629)
- [ ] **`mcp.port` has no effect while the MCP server runs,** until MCP is turned off and on. (US-2630)
- [ ] **`mcp-connections.json`: each window keeps its own copy and the last write wins.** Use `watched-data-file.ts`. (US-2630)
- [ ] **MCP Inspector:** `audio` results are described and not played, and the request history has no limit. (US-2630)
- [ ] **"The action is waiting on a dialog" can name the wrong cause:** `watchForPendingDialog` reports any dialog that opens during a call. (SCR2 small items)
- [ ] **Snapshots and locators do not see the content of a same-site iframe.** Only keys without a target reach it. (US-2631)
- [ ] **Synthetic `type`** writes read-only and disabled fields; with `slowly` or into `contenteditable` of a cross-site iframe it acts on the top document. (US-2631)
- [ ] **`waitForNavigation({ waitUntil: "networkidle" })` that joins a running load** relies on Chromium's own idle signal, which a page with an open event stream never gives. (US-2632)
- [ ] **`wheel()` without a target needs a last pointer point,** but `click` and `hover` do not record it (`pointer-actions.ts`). (AUT2 small items)
- [ ] **`ctx.waitFor` checks its deadline only between two reads** (`src/test-host/poll.ts`): one slow read can hold it for 30 s. A cut at the deadline changes behavior for tests whose read is slower than the poll's timeout, so it needs a decision. (US-2633)
- [ ] **`vmp-sign.mjs` puts the EVS password into a command line** that a failing `execSync` prints. (AUT2 small items)
- [ ] **The test trash uses `rename`** (`trash.ts`), which fails when the file is on another drive than the profile. (AUT2 small items)
- [ ] **Leftovers in the automation code:** `formatAccessibilityTree`, `CdpSession.detach` with its channel, `IPageDialogSnapshot`, `IConsoleMessageOptions`; `isRecord` written twice more; the
  header of `build-prod.mjs` names eight of eleven outputs; `test-mode/mcp.ts` is a class with three wrapper functions for one number. (AUT2 small items)

### Follow-ups from EPIC-283 (keyboard, dropdowns, popovers)

Details of the UI2 items: [10-uikit-shell.md](../reviews/code-review-2026-12-24/10-uikit-shell.md).

- [ ] **UI2-3: split `PageTabView`** into tab menu, language button and drag; the view skips an equal projection, so typing no longer rebuilds the icons of the tab. Effort M.
- [ ] **UI2-4: shared icon and row slots.** `iconContent(icon)` in `uikit/shared/slots.ts` for nine call sites and one `NodeSlot` for the pooled rows; then `uikit/` can join the strict
  null checks (31 of 37 errors go). Effort S.
- [ ] **UI2-5: say which props of a UIKit view can change.** One helper applies changed attributes on every update; the hand lists and the 24 empty `*_LEGACY_KEYS` arrays go. Effort M.
- [ ] **Mouse only:** the segments of `Breadcrumb`, clickable `Tag`s, the rows of `CategoryList`, the MCP and Mneme indicators. They need a role, a tab stop and a key.
- [ ] **Windows high contrast** (`forced-colors`) has no rule: a selected row is marked by its background only and probably looks like the others.
- [ ] **"Hide status chrome while recording" is written twice** and puts the MCP indicator back to its old state even when the server started or stopped meanwhile
  (`HeaderStatusIndicatorsView`).
- [ ] **The focus color is weak in two themes:** `border.active` has a contrast below 3:1 in `solarized-light` (about 2 to 2.6) and in `default-dark` on light panels (2.9). A change of
  the palette also changes the border of every focused field. (US-2624)
- [ ] **Switching the tab with a key while the Menu Bar is open** moves the keyboard into the editor behind the bar, and Escape no longer closes the bar. (US-2626)
- [ ] **A page focuses its editor 200 ms after it is shown,** which can take the focus from a menu or list that was opened in that time. (US-2621; see also "The three
  focus-after-page-focus races")

### Follow-ups from EPIC-282 (catalogs)

- [ ] **`runWorkingCopy` leaves Git processes on Windows when its limit ends it:** simple-git kills only the launcher. Use `processTree`, as
  `git-transfer.ts` does.
- [ ] **Publishing reads an `.asar` file with Electron's patched `fs`** (`catalog-tree-builder.ts`). Use `originalFs`.
- [ ] **The Linux halves were not run on Linux:** the `/proc` lock check, the process group kill, and the disk modes of a release.
- [ ] **An interrupted install of a ZIP board leaves an unrecorded folder;** only a Git install is finished by the next one. Left-over
  `.<id>.staging-*` folders are never swept.
- [ ] **A pull-request push whose answer is lost can leave a second branch** on retry.
- [ ] **Old releases of an item that moved in its repository are not offered.**
- [ ] **Board update and delete check open pages and busy state in this window only** (`board-lifecycle.ts`).
- [ ] **A toolset update question lists new tool and env names only;** a changed command of an existing tool is not shown.
- [ ] **"New category" from the Editors tree starts the rename without `isNew`,** so Escape leaves a category without a name.
- [ ] **The Publish, Push and Release dialogs show each file name twice** (`CatalogPublishDialogView`: the text of the checkbox and the label beside it).
- [ ] **`git fsck` runs on every use of a catalog clone** (`assertHealthy`).
- [ ] **One Publish or Release click starts about 66 Git commands, one after another,** and runs `fsck`, `fetch` and `maintenance` four times
  each (`publishCatalog` / `preparePublishTip`, `linkCatalogCheckout`, the refresh after the outcome).
- [ ] **The published-boards `net.fetch` calls have no time limit;** offline, each `load()` waits again.
- [ ] **A change of the repository list drops the on-demand catalog cache,** so moving one up fetches all again.
- [ ] **Many catalog errors a user can see are fixed English texts** (most of `catalog-publish-kind-service.ts`).
- [ ] **Leftovers:** `movedTags` / `deletedTags` are stored but never read; the comment on `CatalogInstallRegistry` says "per-kind", only boards use it.

### Follow-ups from EPIC-281 (REST Client and Excalidraw)

- [ ] **The REST Client probably never shows `Set-Cookie`:** `persephone.fetch` returns a browser `Response`, and browsers drop this header there (read in
  the code, not checked live). Showing it needs an additive bridge change. (US-2611)
- [ ] **The multipart table has no content type and no file name for a part;** a pasted command that sets them gets a notice. (US-2609)
- [ ] **Small errors in board samples** (review area 13, "Small items"): `info.exitCode` in `assets/guides/boards/bridge.md` is `undefined` (the event has
  `code` and `signal`); `boards/bridge.md`, `agents/boards/bridge.md` and `agents/boards/services.md` take one stdout chunk for one JSON line (show a line
  buffer once); `demo-board/index.html` names bridge 1.70.0 (the manifest 1.71.0); `demo-board/app.js` uses `C:\` and fails on Linux.
- [ ] **`boards-assets` names old versions:** av-grid 2.12.1 (the agent guide says 2.16.0 or later), and Mermaid is described as pinned but loads `mermaid@11`.

### Left from the code review of 2026-12-24

What the [review](../reviews/code-review-2026-12-24.md#54-what-i-would-not-do-now) did not schedule on purpose and no other section here has.

- [ ] **CAT2-1: main owns the board install record and its Git transaction,** as it does for toolsets. Right in the long run; the bugs there are fixed without it. Effort L.
- [ ] **CAT2-3: one publish and release flow without policy objects** (with CAT-3 and CAT-4 of the first round). Effort L.
- [ ] **CAT2-5: the board search tab with one list of cards** instead of one group with a fixed key (`SearchBoardsTab.ts`). Effort S.
- [ ] **BED-1: frame features register their own handlers** instead of three names for each message in `board-host-router.ts`. Do it when the next group of bridge methods is added. Effort M.
- [ ] **BRW2-5: split `download-service.ts`:** the Windows mark becomes a module, one transfer a class with one state value. Effort M.
- [ ] **EDC2-3: one owner for "where the picture comes from" in the Image Viewer,** with EDC2-B10: an open image does not follow its file when that changes (traced only, not
  reproduced; it may be intended). Effort M.

### Follow-ups from EPIC-280 (terminal, capture, file watching)

Refactorings of the reviews of the [board platform](../reviews/code-review-2026-12-24/02-board-platform.md) and the [main process](../reviews/code-review-2026-12-24/01-main-services.md)
that no open task takes, and what the epic found. The PLAT numbers 3 to 10 are described in the [first round](../reviews/code-review-2026-12-21/02-board-platform.md).

- [ ] **PLAT2-3: the board host's composition moves into `board-host/`** (replaces PLAT-5): the wiring and `createBoardPort` go into
  `BoardHostService`, and `board-bridge.ts` is deleted. Effort S.
- [ ] **PLAT-3: `TerminalBackend`, `AudioBackend` and the capability backend registry only forward;** the service capability adapter still has two
  directions in one class. Effort M.
- [ ] **PLAT-4: a capture source needs a class and a profile** (`CaptureSourcePool.ts`): the `quality` and `raw` conditions are spread over the pool.
  US-2607 fixes PLAT2-B7 without it. Effort M.
- [ ] **PLAT-6: the renderer's provider lease should be a class with a fitting name** (`api/module-service/module-service.ts`), with one owner of
  watch and status intents. The B6 fix adds one more function to it. Effort M.
- [ ] **PLAT-7: the audio capture options are typed three times.** Do it with PLAT-4. Effort S.
- [ ] **PLAT-8: `applyBoardServiceTrustSnapshot` is one long method;** `ServiceTrustDirectory` could return the changes and the supervisor react to
  each. Effort M.
- [ ] **PLAT-9: capability files and types with misleading names** ("bus", three files called "capability client"). Effort S.
- [ ] **PLAT-10: one helper to open a host service channel in the renderer** (written four times). Effort S.
- [ ] **NAT-6: the snip tool's name hides most of what it does** (clipboard, dialogs, sign-in cookies). Better module and crate
  descriptions; keep the executable name (security products may know it). Effort S.
- [ ] **The disposal phases of main describe the old quit gate (MAIN2-3).** Make module services and board storage rows of the table and use one `disposeFirst`
  flag; keep the order.
- [ ] **Renderer event sets are still chosen per call in main (MAIN-5).**
- [ ] **`open-windows.ts` is still one large file (MAIN-8).**
- [ ] **`src/main/core/utils.ts` is half paths, half launch parsing, and `core/` imports from `app/` (MAIN-10).**
- [ ] **`start()` right after `stop()` can join the start that is ending, and `restartMneme` goes around `restart()` (MAIN-11).**
- [ ] **All `.exe` and `.lnk` files show the icon of the first one.** `fileIconCache.ts` in main and `SystemIconModel` in `language-icon-resolver.ts` both
  key by extension. Both need the full path as key for these types, and callers that pass only a file name must be checked.
- [ ] **`persephone-boards`: the SSH and Kudu boards carry copies of `bash.sh`** (`scripts/terminal-integration/`). Copy the version of US-2602 (it keeps `$?`, `set -e`
  and `set -u` of the remote shell), then publish both boards. Separate repository.
- [ ] **A renamed watched folder gives no event on Windows,** also when a folder above an open file is renamed and nothing watches further up. A slow check of the
  watched roots would find it. (US-2605; the row "Renaming an open Explorer root from outside is not noticed" is the same limit)
- [ ] **A click that only wants to focus the terminal opens the link under it.** Ctrl+click for links, as Windows Terminal and VS Code do. (BRD-B18, US-2603)
- [ ] **Links of the shell (OSC 8) are plain text after a terminal was attached again:** the serialize addon does not keep them. (US-2603)
- [ ] **`PIPESTATUS` in a bash `PROMPT_COMMAND` that is a string** shows one value under the shell integration. (US-2602)

### Follow-ups from EPIC-253 (file loss and dialogs)

- [ ] **An open Edit Columns popover stays after its page closes** and covers the next page. (US-2448)
- [ ] **Ctrl+S does nothing while a Grid cell editor is open.** (US-2448)
- [ ] **Mneme:** `write` has no "create only" mode, so New File checks first and then writes. It needs a sidecar
  change. (US-2446)
- [ ] **Page tab Rename** checks before it renames (a small gap) and refuses a case-only rename on Windows; it can use
  `fs.rename` with `noReplace`. Same for a case-only board rename. "Save script to library" does not validate the name.
  (US-2446)
- [ ] **Focus after a question asked from the tab menu** stays on the page body (UI-B9, UI-1). (US-2444)
- [ ] **Slovak and Lithuanian plurals:** `other` (5 and more) and `many` (decimals) are swapped or wrong in the older messages
  of `sk.lang.json` and `lt.lang.json`, for example "5 položky". (US-2447)
- [ ] **App shortcuts work behind a progress overlay** (a long delete or move): it is not in `isModalOpen`. (US-2444)
- [ ] **Recycle Bin, not verified:** Linux wording and trash, a bin that is turned off, removable and mapped drives, a
  volume mounted into a folder. (US-2447)

### Follow-ups from EPIC-252 (privacy and security fixes)

- [ ] **Redirects fail in `session.fetch(…, { redirect: "manual" })` (functional bug).** In Electron 44 the call rejects
  with "Redirect was cancelled" on any redirect. So `src/main/network/session-src-protocol.ts` (except its pinned board path)
  answers 502, and `src/main/site-extensions/site-extension-fetch-service.ts` cannot follow the redirects its guide promises. Use
  `net.request` with a `redirect` listener, with `redirectHop` from `src/shared/http-redirect.ts` where caller headers
  are carried. (US-2439)
- [ ] **HLS video sends cURL headers to every host a playlist names.** `NodeFetchHlsLoader` adds the caller's headers,
  `Cookie` and `Authorization` included, to each segment URL. Not a redirect, so `redirectHop` does not see it. (US-2439)
- [ ] **A 307/308 redirect of a stream body fails:** the body was already read by the first request. (US-2439)
- [ ] **Web text that becomes an untitled page counts as local Markdown:** Translate of a web document, a site
  extension's text result, and a board's `openContent`. Give the page a content origin. A `.mmd` file opened from a URL
  has the same gap: Mermaid's image shape loads any address in the app window. (US-2441)

### Follow-ups from US-2482 (popups and small browser bugs)

- [ ] **A navigation or reload inside a popup whose page has `beforeunload` is cancelled silently.** It needs a replay
  intent for popup windows. (US-2482)
- [ ] **"Allow" grants nothing for an `about:blank` popup or tab written by its opener:** `BrowserPopupGate.grant()` takes
  the origin from the URL. Needs `mainFrame.origin`. (US-2482)
- [ ] **`NodeFetchHlsLoader` ignores the hls.js load-policy timeouts and `onProgress`;** `nodeFetch`'s 30 s idle timeout
  applies. (US-2482)
- [ ] **`nodeFetch` never removes the abort listeners it adds to a signal;** harmless with one signal per load. (US-2482)

### Follow-ups from the full UI run of 2026-12-23

- [ ] **Boards do not draw in unseen mode.** `main.unseenMode` keeps the window and browser guests drawing, but a board frame
  runs in its own process and gets no animation frames while the window is on another virtual desktop (seen in the draw.io, PDF
  and PE viewers: `requestAnimationFrame` never fired, `visibilityState` was `visible`). An agent that works while the user is
  away then waits for a board that never finishes. Test instances turn off `CalculateNativeWinOcclusion`; the app cannot do that
  while it runs. Small to investigate: whether Electron can keep child frames awake, or say so in `main.unseenMode.$help`.

### Follow-ups from EPIC-260 (private browsing and guests)

- [ ] **Site permissions of a profile deleted before v5.0.26 stay in `browser-permissions.json`** and apply to a new profile with the same
  name. They are listed and can be revoked now; a cleanup would compare the keys with the profile list. (US-2481)
- [ ] **Each browser session window logs `permission-denied` once,** probably because it sends the capability preferences, which main accepts
  only from app windows. Harmless; the caller was not traced. (EPIC-260)
- [ ] **The Linux runner cannot run `boards/sessions`:** a session host cannot declare a port, so the test server needs port 80. (EPIC-260)

### Follow-ups from EPIC-261 (script runs)

- [ ] **A `call` that blocks the window's event loop for more than 30 s still loses its result** ("Request timeout"): main could make the run id and
  send it with the request, so the renderer can keep a result whose request has ended. (EPIC-261)

### Follow-ups from EPIC-263 (app lifecycle and page moves)

- [ ] **An editor switch can overwrite a navigation that finished during it:** `rebuildEditorOverFile` and `folderFactoryStrategy`
  (`editors/base/editor-switch-strategies.ts`) and the category strategy call `page.setMainEditor` after an `await` without checking that the main
  editor is still the one they started from. `transferHostInto` has that check.
- [ ] **"Don't Save" of a board without a text document acts at once:** it clears `modified` and tells the board to drop its page drafts, also
  when the navigation that asked is then dropped. Text and image documents keep the draft until they are really left.
- [ ] **About shows "up to date" when a manual update check fails:** `checkForUpdates` never sets `UpdateCheckResult.error`.
- [ ] **A quit that is then cancelled already ended some work:** `capability-router.ts` aborts open capability calls at `before-quit`, and
  `app.quit()` closes the hidden audio window and browser-session windows. The audio window comes back by itself. Not verified by running.
- [ ] **A failed read of the script library is an unhandled rejection** (`library-service.ts` `activate`), as before.
- [ ] **A notification hides a running progress overlay for two seconds**, so the window is not blocked then (`ProgressOverlayView`).
- [ ] **Link Script Library accepts a relative path** and creates it under the app's working folder.

### Follow-ups from EPIC-274 (Mneme indexing)

- [ ] **A Mneme index with a damaged data page that still opens is not rebuilt by itself:** a pass that meets `DatabaseCorrupt` could send the
  root through `index/open.rs`.
- [ ] **The Mneme config page's banner `mneme.noEmbeddingModel` says "Update the model in the Model tab"**, but the page has no Model tab
  (17 language packs).
- [ ] **`mneme/assets/models.json` holds estimated sizes:** exact ones would make the progress bar right before the first answer.

### Follow-ups from EPIC-272 (bundled boards)

- [ ] **Published content boards use `persephone.host.onFlush()`** (repository `persephone-boards`): `notebook`, `todo` and `force-graph` write
  their content 300 ms after the last edit, so Ctrl+S, close or an editor switch in that time misses it. Each needs one registration that
  returns the waiting text, and `minBridgeVersion` 1.81.0. `drawio-viewer` only reads.
- [ ] **A board cannot keep a drawing open for an unsaved library item:** items added while the Excalidraw library cannot be read are lost when the
  drawing closes; a content board has no question for data that is not its document.

### Follow-ups from EPIC-271 (private pages)

The larger ones are in the [review's roadmap](../reviews/code-review-2026-12-24.md#5-proposed-roadmap), items 1.5 and 1.6.

- [ ] **A page can still cause a local name lookup from a frame that a script fills** (`about:blank`, `document.write`), or from an iframe inside a
  popup, when it turns DNS prefetch on there and the pointer is over a link. Chromium has no switch for it; candidate for an Electron report. (US-2547)
- [ ] **A page can restyle the Cinema button** so that a real click meant for something else starts Cinema mode. A button outside the page's DOM
  would end it. (US-2552)
- [ ] **A board can `openRawLink` a document into its own page** and so gets read access to it as a source, for local files and Mneme documents. (US-2548)

### Follow-ups from EPIC-278 (private pages and guests)

- [ ] **Protected media can still be used from an `about:blank` popup of a Tor or Incognito page,** and from a document that a site's service worker
  builds itself: neither has response headers. Chromium has no switch per session; candidate for an Electron report. (US-2589)
- [ ] **Changing the language reloads every window** and ends its private pages and their downloads without the question that a close asks
  (`handleReloadForLanguage`; use `confirmSessionLoss`). (US-2588)
- [ ] **A normal download that is running is lost at quit without a question.** Only private pages ask now. (US-2588)
- [ ] **Downloads that automation captured in an Incognito page** can stay in the temporary folder of the computer for up to 24 hours
  (`download-capture.ts`); the end of the session could remove them. (US-2588)
- [ ] **Mute, hard reload, DOM and log reads and prompt answers do not check which window owns the guest** (rest of BRW-9 of the first review);
  `unregister` does.
- [ ] **The permission policy still holds the app window, boards and web pages in one file** (rest of BRW2-4). The rules of web pages have their own
  table now (`web-permission-rules.ts`), and the file passes the null checks.

### Follow-ups from EPIC-279 (board editor)

- [ ] **A board without `themes` can still cycle the app theme** by sending `theme.cycle` (no gate in `board-host-router.ts`). Harmless. The
  shim shares the board's realm, so the host cannot tell the user's key from the board's; a gate would break the shortcut inside boards. A real
  fix catches the key in main for the frame. (US-2600)
- [ ] **BED-4: Board Info as sections.** `BoardPropsInfo` holds the normalized manifest plus trust, install, source and service facts; the view
  is a list of section functions. Effort M; do it when Board Info next gains a field.
- [ ] **EDC-8, shared state half:** a board's shared state still lives in `BoardEditorModel`. It is small and works.
- [ ] **Tools & Editors lists name a board by its folder** (`boardIdentity.displayName(root)` in `EditorsTreeView`, `EditorCategoriesView`,
  `EditorCategoriesPopoverView`) while tabs and the Boards panel use the manifest name. (US-2600)
- [ ] **An unreadable `.boards` folder leaves the Boards panel blank,** without a message. (US-2426)
- [ ] **A link or junction inside an allowed local folder that points to a share is followed before the check:** `realpath` contacts the share and
  the canonical check of `board-file-access.ts` refuses it afterwards. A board cannot create such a link without `execute`. A check of every path
  part (`lstat`) costs more than the look-up itself (about 87 s on a 100,000 entry listing). (US-2596)
- [ ] **Disabling a bundled board while it runs takes its permissions before its page is replaced:** Excalidraw can show "library cannot be read",
  and text that still waits in the frame (up to half a second) is lost. (US-2598)
- [ ] **An untrusted stream-host board keeps the simple form after Trust** until it is opened again. (US-2598)

### Follow-ups from EPIC-277 (trees, links and Git views)

- [ ] **A folder that meets a folder of the same name "will be overwritten"**, says the question of a copy or move. The two are merged; only files with the
  same names are replaced. Needs one new message and a change in `confirmOverwriteClashes`. (US-2579)
- [ ] **Folders dropped on a Mneme tree are not imported;** the message is the raw `EISDIR` text. (US-2579)
- [ ] **Changes behind a linked folder are not seen by the Explorer** until the tree is listed again: Windows reports nothing through a junction. (US-2578)
- [ ] **Tiles of a folder page show a globe** for folders and files that have no picture. (US-2578)
- [ ] **A repository that Git refuses because of its owner** (`safe.directory`, common on network drives) looks like "no repository" on a file page. `detectRepo`
  has no way to say why; needs a result with a reason, a place in the UI and a message. The Git Tree shows Git's text. (US-2583)
- [ ] **A Git Tree opened on a linked worktree or submodule** does not notice a stage made outside Persephone: its Git folder is not below the watched folder.
  `GitRepoInfo.commonDir` has the path. (US-2582)
- [ ] **An exclude pattern such as `*.min.js` in File Search matches only in the search root**, because patterns are compared with the relative path. (US-2581)
- [ ] **The rows of a large File Search are saved with the page**, which makes the session file large. (US-2581)
- [ ] **Automation reads a name with a highlighted search match as two parts** (`shown -one.txt`). (US-2577)
- [ ] **English text outside the catalog:** `RevisionPickerView.makeLeadingRows`, `side-select-cell.ts`, `MnemeRootEditorModel`, "Restarting Mneme…"
  (`MnemeConfigEditorModel`). Listed in the [review](../reviews/code-review-2026-12-24/09-editors-tools.md#small-items).

### Follow-ups from EPIC-276 (Grid source text)

- [ ] **A Date that a script puts into a JSON row** makes the Grid write the whole row anew, so the other numbers and escapes of that row lose their
  spelling. (US-2571)
- [ ] **A CSV with old Mac line breaks (CR only) is split wrongly** when a line break is typed into a cell: `csvToRecords` then looks for LF only. Older than
  the epic. (US-2572)
- [ ] **A one-column CSV is detected again at each opening of the Grid:** after typing `a;b` into a cell it has two columns. The toolbar button shows the
  delimiter. (US-2572)
- [ ] **Search in a Grid with hundreds of sparse columns is slow** (400,000 rows and 1,000 columns: 10 s and more). It is av-grid's search over
  rows times columns. (US-2573)

### Follow-ups from EPIC-275 (documents and archives)

- [ ] **Showing a local Markdown document or a link tile can contact another computer:** an image with the address `file://host/...` (or a UNC path)
  is loaded by Chromium's own `<img>`, without a click. Documents from the web are already cleaned. A rule must keep the own images of a
  document that lies on a share. (US-2568) The same holds for a page that a board makes with `openContent`: it has no path, counts as local and
  loads `file://host/...` images when it is rendered. (US-2596)
- [ ] **Relative links in a document opened as `\\localhost\share\...` do not work:** Node's `pathToFileURL` drops the name `localhost`. (US-2568)
- [ ] **Saving an entry of an EPUB or ODF file compresses its `mimetype` entry,** which the formats want stored (JSZip recompresses every entry). Keep
  the compression of the untouched entries. (US-2565)
- [ ] **A ZIP with old names (not UTF-8) cannot be saved,** only read. JSZip cannot write such names back unchanged. (US-2565)
- [ ] **A real name like `data.zip!old` on a UNC path** is still taken for an archive entry, because the rule does not look at shares. (US-2566)

### Follow-ups from EPIC-270 (files are not lost)

- [ ] **A variables file on a drive that is not reachable answers "not configured"** instead of an error, because `fs.exists` is false. (US-2543)
- [ ] **A library script that is not UTF-8 is read and saved as UTF-8** by the script panel, so its other characters are lost. (US-2545)
- [ ] **Edit Columns, type "boolean":** any text but `false`, `no` and `0` becomes `true` without a question. (US-2542)

### Follow-ups from EPIC-267 (documents and board trust)

- [ ] **Data of a board belongs to its folder path only:** the board storage folder and the `board://` origin data (localStorage, IndexedDB)
  survive Unregister, and another board that is trusted later at the same path can read them. Use the identity of the trust record. (US-2509)
- [ ] **A folder that is replaced while the "Trust this board?" dialog is open** is trusted under its new name when it asks for the same
  permissions. Send the shown identity with the answer. (US-2509)

### Test runner follow-ups from US-2327

- ai-vision resolver: give `No item ... in ...` a `no-item` code so the test runner can drop `isNoItemError`'s text
  match (needs an ai-vision release; Persephone keeps the single text predicate until then). Also `restricted()` text
  cannot carry a code.

### Automation timeout follow-ups (found in EPIC-249, US-2400)

Each fix changes behaviour, which the US-2400 constants refactor did not allow. Size S each.

- The test host's `ctx.openBrowser({ timeout })` (`src/test-host/browser-helpers.ts`) passes the caller's timeout raw,
  while `ctx.waitFor({ timeout })` and `expect.poll` scale it by `--timeout-scale`. Decide which is intended and
  document it in the test-runner guide.

### Automation sessions and runs (found in EPIC-266)

Size S each.

- **Forced `:hover` survives a snapshot.** `hover()` forces the state with `CSS.forcePseudoState`; a later `snapshot()` calls
  `DOM.getDocument` again, and then `CSS.disable` (`clearForcedHover` in `src/renderer/automation/hover-pseudo-state.ts`) no longer clears it.
- **A board command can reach another tab of the same board** right after a remount: `resolveBoardSession` (`src/main/cdp/cdp-service.ts`) falls
  back to the first frame of that board while its own frame has no `?v=` address yet.
- **`BoardEditorModel.dispose` unregisters the main frame without its `frameSessionId`**, so it can remove the registration of a newer frame
  with the same key.
- **A runner setup failure that comes after every test has a result** (the app does not stop, an attach teardown fails) ends with exit code 1,
  but the suite report `latest.md` does not name the cause (`collectModuleReport` in `integration-test/lib/aggregate-report.mjs`).

### Board env vars are renderer-owned state that main depends on (BRT-7, recorded by EPIC-243)

The var store (`src/renderer/api/board-vars/BoardEnvStore.ts`, decryption included) lives per renderer window, and a
module service's `var.*` call goes from main to whichever window `selectRenderer` picks. This split caused the startup
deadlock fixed in `0c50f436` (a service needs a renderer to answer; the renderer, mid-restore, waits for that service),
and it will come back with any new "service asks the renderer" request. The `requireReadyWindow` fail-fast in the
adapter's policy table (`board-settings-adapter.ts`, US-2374) is only a guard. A real fix moves the var store, with
decryption, to a main-process owner with one state shared by all windows; the "create storage" and unlock prompts still
need a window. Size L; plan separately.

### "The default normal window" is spelled in two places (found in EPIC-245)

`requestRenderer` (`src/main/ipc/renderer-rpc.ts`) sends to the first normal window record when no target is given, and the
`call` tool (`src/main/mcp/tools/call-tools.ts`) re-derives the same `allWindowData().find(!boardRoot && window)` to key
its event cursor; the two must stay in step. `selectBoardSettingsRenderer` (`module-service-supervisor.ts`) picks yet
another "first live window" in registry order. EPIC-245 gave `openWindows` named queries (`byRecentFocus`,
`liveRenderers`, `readyWindowFor`) but left these three, because they need the record (to await `whenReady`) and
changing their order would change which window services and agents talk to. A small task could add one
`openWindows.defaultNormalWindow()` used by the first two and decide whether the third should follow focus order.
Size S.

### Memory growth left open by US-2264

US-2264 (2026-11-30) fixed four leaks and added `main.runtime.processes`. Measure with short stress
runs: show every page once (a restart mounts only the active page), take a baseline, repeat one
action, compare. What it left open:

- **The GPU process keeps what browsing adds.** 18 navigations over real sites in one tab: GPU
  311 → 524 MB, 483 after the page closed; a second round added ~14 MB. A simulated critical
  memory-pressure signal (`Memory.simulatePressureNotification`) returned 13 MB. Not known: whether
  it keeps creeping, and whether video is the driver (rerun with and without YouTube from a fresh
  start). Best lead for the 859 MB seen after 37 h.
- **A board service process is never stopped when its last page closes** — no idle timer
  (`src/main/module-service/module-service-supervisor.ts`). A product decision: some services are
  meant to run in the background.
- **Small host-side retention for boards:** retired navigation-return claims hold the closed
  board's iframe and model for 10 minutes (`src/renderer/api/board-navigation-return.ts`);
  `frameSessionMaps` in `src/renderer/automation/ref.ts` never deletes an entry; main-side board
  frame and host registries are cleaned only by an explicit unregister
  (`src/main/board-host/BoardFrameRegistry.ts`, `board-protocol-service.ts`);
  `boardFileAccess.picks` grows per pick (`src/main/board/board-file-access.ts`).
- **Not measured:** Log View and MCP Inspector history (no entry cap), a persistent browser
  profile's in-memory footprint, unseen mode while on, a Tor browsing run.
- **Recording:** `recording.start()` never resolves if `cancel()` runs while it waits for the
  recorder's `start` event (`src/renderer/api/window/window-recording.ts`).

### Agent-answered browser JavaScript dialogs leave Electron's native box open

*(Recorded 2026-11-17 during US-2055.)* A web page's `alert`, `confirm` and `prompt` in a browser tab
or pop-up show Electron's native message box. An agent answers it through CDP (`dialogs()` /
`handleDialog()`, or the automation auto-dismiss policy) and the page gets the answer, but the box
stays on screen: Chromium asks the dialog manager to clean up its UI (`CancelDialogs`), and
Electron's implementation does nothing. Boards avoid this because `src/board-shim/dialogs.ts`
replaces the three functions with an in-app dialog; arbitrary web pages have no such host route.
Pursue only if Electron gains a way to close or replace its JavaScript dialog UI. Until then the UI
integration tests must not open JavaScript dialogs in browser pages.

### `settleHostContent()` fires `onContentChange` for the snapshot that settles `getContent()`

Found while debugging US-1488 (EPIC-109), and **deliberately not fixed there** — the fix was written,
proved unnecessary once the real cause was found, and reverted, because it changes shared behavior
for every content-host board on the strength of code reading alone.

`settleHostContent()` in `src/board-shim.ts` resolves the waiting `getContent()` calls and then falls
through to fire every `onContentChange` callback, including for the **first** push. Both doc comments
around it say the opposite: "`getContent()` awaits the first snapshot ...; `onContentChange` fires on
each **subsequent** push" (`src/board-shim.ts:189-192`), and the same again on `onContentChange`
itself. So a board that registers before the first push processes the opening content twice.

Two installed boards register `onContentChange` *before* awaiting `getContent()` on purpose — `todo`
(`app.js:1268-1276`, with a comment saying it subscribes first so an update arriving while
`getContent()` is in flight is not missed) and `force-graph` (`app.js:924-933`). Both would still
receive the opening content through `getContent()`, so the one-line fix (`return` after settling)
looks safe — but "looks safe" is what this note exists to avoid. Whoever takes it should exercise
those two boards plus `drawio-viewer`, and decide whether the code or the documented contract is the
one that is wrong.


### The three focus-after-page-focus races (deferred out of EPIC-081)

`editors/base/TextChromeView.ts:492`, `editors/board/BoardWebview.ts:154`, and
`editors/browser/BrowserView.ts:464` each wait 100–200 ms after a page-focus event before focusing
their own element. **Recorded 2026-09-01**, deferred out of EPIC-081 after verification: P4's
`firstLayout` cannot fix them, because the element is already laid out — they are waiting for a
*competing* focus to finish. The honest fix is an ordering contract in the focus pipeline, which is
materially larger and riskier than the rest of that epic's sweep and is verifiable only by hand
across three editors. Worth doing when someone is already inside the focus path.

Note these are also raw `setTimeout`, not owner-bound `this.schedule.timeout` — EPIC-080's US-1263
swept rAF sites only. Converting them is not a fix on its own, so do not do it in isolation.

### Two more callers of `getExpandedMap()` have US-1039's hint-only blind spot

Surfaced by the `/review` pass on US-1039 (2026-08-29) and verified against source, but
deliberately **not** fixed there — widening a batch under review defeats the point of reviewing it.

`TreeModel.getExpandedMap()` returns `{ ...state.expanded }`, i.e. **explicit toggles only**. A tree
whose expansion came from the `defaultExpandedValues` hint — every restored or freshly-built tree
the user has not clicked in — reports an empty map. `buildTree` merges hint ∪ state to compensate
(`TreeProviderViewModel.ts:310-327`) and US-1039 gave `setSearchText` the same treatment via
`expandedResolver`. Two callers still take the raw map:

1. **`getState()` (`:514`) — state persistence, and the more serious of the two.** It saves
   `expandedPaths` from the raw map, so a tree restored from saved state and never clicked in would
   persist an **empty** expansion, losing it on the next launch. Note the counter-evidence before
   acting: repeated renderer reloads during US-1039 restored the full expansion every time, so
   either `getState()` is not called on that path or something else repopulates it. **Establish
   whether it actually fires before treating this as live** — it is a code-shape hazard with no
   observed symptom yet.
2. **`getExpandedPaths()` (`:685`) — shallow (1-2 character) search.** `filterTreeShallow` uses the
   expanded-path set to decide what to show, so on a hint-only tree it behaves as though nothing is
   expanded. This **matches an observation during US-1039**: a shallow search on a freshly reloaded
   tree collapsed the view to the root. Likely live, and cheap to fix with the same resolver.

The fix for both is the one already used twice: resolve through `expandedResolver` instead of
reading `getExpandedMap()` directly. Worth doing together so the class is finished rather than
three-quarters done — and worth considering whether `getExpandedMap()` itself should return the
effective map, which would remove the trap instead of patching its fourth and fifth exits.


### Five unsafe type assertions deferred by EPIC-072

Remove the two `as unknown as` casts in `src/renderer/editors/board/index.ts` and
`BoardEditorView.ts`, and three `as never` casts in `src/renderer/editors/browser/BrowserView.ts`
(rest done: the fourth browser assertion is gone).

### A content-host editor's module failure is still a silent no-op

US-1185 guarded the three silent `createEditorFromFile` call sites, but only **no-host** file editors
(those declaring `newEditorModel`: image, archive, video, category, git-tree, mneme-root, board,
toolset) load their editor module inside that call. `buildEditorById` returns a plain `TextFileModel`
host early for **any** editor registered `hasContentHost: true`, *without loading the module at all* —
it is resolved later, in `attachEditorToPage` or the view layer. So a module failure for env-vars,
file-diff or the text editors surfaces on a path nothing guards, and that is the common case. This is
the **third** silent path in the family (US-1163 covered standalone pages, US-1185 covered no-host
files); it is uncovered, and finding it cost two wrong probes because breaking a content-host editor
looks exactly like a failed fix. Worth closing so the class is finished rather than two-thirds done.

### Smoke-test the script `app` surface at runtime

The project has no test framework, so nothing exercises `app.*` through the real script path
(`ScriptContext` → `AppWrapper`). That is why `app.boardVars` shipped a full release as `undefined`
for every script while `app.boardVars` on the real singleton worked fine — the code was there, the
wrapper getter was not.

`AppWrapper` now carries a compile-time member-name check against `IApp`, which catches an omitted
getter. It cannot catch a getter that returns `undefined` because a service failed to load in
`App.initServices()` — the whole namespace block is `undefined as unknown as I…` until that runs.

- [ ] Decide on a test runner (none exists today; Vitest is the natural fit for a Vite project)
- [ ] Add a script-path smoke check asserting every `IApp` member is defined after
  `initServices()` resolves — cheap, and it covers the failure the type check cannot see
- [ ] Consider extending the member-name check to `PageCollectionWrapper` / `PageWrapper`, which
  have the same shape of gap (no `implements` clause, richer concrete return types)

### Script Service Enhancements

- [ ] Add language-change, file-open, and file-save script hooks, a registry, and configuration UI
  (rest done: the `app` namespace is available in `src/renderer/scripting/ScriptContext.ts`).
- [ ] Add a script toolbar builder for buttons and comboboxes, connect it to editor toolbars, and document
  the new hooks and toolbar APIs (rest done: existing capabilities are in `assets/guides/scripting/`).

### Script Output Mode Improvement

- [ ] Add an incremental-progress output example to `assets/guides/scripting/index.md` (rest done:
  grouped-content writes suppress default output and errors use a dialog in `ScriptRunner.ts`).

**Complexity:** Medium

---

### Undo/Redo for TextPageModel

**Goal:** Implement undo/redo at the TextPageModel level so all editors (Grid, Notebook, Markdown, etc.) inherit undo/redo support, similar to how VS Code provides undo/redo for custom editors via its text document model.

**Current State:**
- Only Monaco editor has undo/redo (via its own internal history)
- When switching from Monaco to Grid editor, Monaco unmounts and its undo/redo history is lost
- Grid editor, Notebook editor, and other editors have no undo/redo support

**Target State:**
- TextPageModel maintains an undo/redo history stack tracking content changes
- All editors that modify content through TextPageModel automatically get undo/redo
- `Ctrl+Z` / `Ctrl+Shift+Z` work in Grid editor, Notebook editor, etc.
- History survives editor switches (e.g., Monaco → Grid → Monaco)

**Tasks:**
- [ ] Design undo/redo history model in TextPageModel (operation stack with content snapshots or diffs)
- [ ] Implement `undo()` and `redo()` methods on TextPageModel
- [ ] Add global keyboard handler for `Ctrl+Z` / `Ctrl+Shift+Z` when non-Monaco editors are active
- [ ] Integrate with Grid editor data changes
- [ ] Integrate with Notebook editor changes
- [ ] Handle history limits (max stack size) to prevent memory issues
- [ ] Preserve Monaco's own undo/redo when Monaco is active (avoid double-handling)

**Complexity:** High

---

## New Features

### Hex Editor

Add a general hex/ASCII view and binary editing for files such as `.bin`, `.dat`, `.wasm`, `.exe`,
and `.dll` (rest done: `persephone-boards/boards/pe-viewer` inspects EXE/DLL metadata).

**Complexity:** Medium-High

---

### Log Viewer

Add a general `.log` viewer with live tail, regex filtering, and severity colors (rest done:
`src/renderer/editors/log-view/` and `persephone-boards/boards/agent-log-viewer` cover app and agent logs).

**Complexity:** Medium

---

### REST Client

Add `.http` file support and request history (rest done: `assets/boards/rest-client/` provides the
bundled visual REST client using `.rest.json` collections).

**Complexity:** High

---

### Regex Tester

**Goal:** Interactive regex testing tool with live match highlighting and capture group display.

Note: Users can already test regex via scripting (`page.content.match(/.../g)`), but a dedicated tool with visual highlighting of matches, named groups, and replace preview would be more convenient. Discussable.

**Complexity:** Medium

---

### JWT Decoder

**Goal:** Paste or open a JWT token, see decoded header and payload with expiration check.

Note: Already achievable via script panel (`page.content.split(".").slice(0,2).map(atob)`), but a dedicated viewer with formatted JSON output, expiration status, and signature info could be more convenient. Discussable — low effort but also low differentiation.

**Complexity:** Low

---

### Color Palette Editor

Add complementary, analogous, and triadic palette generation plus CSS and standalone palette export
(rest done: `persephone-boards/boards/theme-editor` generates theme palettes and exports theme JSON).

**Complexity:** Medium-High

---

### System Information Editor (`*.sys.json`)

**Goal:** A diagnostic editor that scans and displays comprehensive Windows system information — running processes, services, startup apps, scheduled tasks, network connections, and more — to help investigate system issues like malware, performance problems, or network connectivity.

**Motivation:**
- Investigating system issues (suspicious processes, high CPU usage, unexpected network activity) currently requires manual PowerShell/Task Manager work
- Network diagnostics (e.g., detecting a network adapter running at lower speed than expected) require separate tools
- Having a persistent `.sys.json` file allows comparing scans over time to detect new/removed processes or services — critical for identifying malware or unwanted software

**Core Features:**

1. **File-based persistence** — opens/saves `*.sys.json` files containing last scan data
2. **Refresh/Scan button** — collects system information by spawning PowerShell processes
3. **Diff highlighting** — after a new scan, highlights what's NEW and what's REMOVED compared to the previous scan stored in the file
4. **Executable path resolution** — every process/service is matched to its real executable path on disk so the user knows where it comes from

**Data to Collect (via PowerShell):**

| Category | Description |
|----------|-------------|
| Running Processes | Name, PID, executable path, CPU %, memory usage, start time, command line arguments |
| Services (all) | Name, display name, status (running/stopped), startup type, executable path |
| Startup Applications | Name, command, location (registry key or startup folder), publisher |
| Scheduled Tasks | Name, status, next run time, last run result, action (executable + args), trigger type |
| Active Network Connections | Local/remote address:port, protocol (TCP/UDP), state, owning process name + PID |
| Network Adapters | Name, speed, status, link speed vs max speed, IP configuration, DNS servers |
| Installed Software | Name, version, publisher, install date, install location |
| System Overview | OS version, uptime, CPU model, RAM total/available, disk usage |

**Additional Detail Drill-Down (not stored in scan file):**
- Per-process: open handles, loaded DLLs, digital signature / publisher info
- Per-service: dependencies, recovery actions, associated registry entries
- Per-startup item: file properties (signed?, when modified?, file size)
- Per-network connection: DNS reverse lookup of remote IPs, geolocation hints
- Windows Registry queries for known autorun locations

**System Monitoring:**
- Network adapter speed monitoring (detect when adapter negotiates lower speed than expected)
- CPU usage anomaly summary
- Disk I/O summary

**UI Concept:**
- Tabbed or accordion sections for each category (Processes, Services, Startup, Tasks, Network, etc.)
- Summary bar showing counts and key stats
- Diff indicators: green for new entries, red/strikethrough for removed entries since last scan
- Search/filter within each section
- Click on an item to see additional details (fetched on demand, not stored)

**Technical Notes:**
- Register for `*.sys.json` file pattern in EditorRegistry
- Data collection runs in main process (spawn PowerShell with appropriate commands)
- IPC channel for renderer to request scans and receive results
- Consider scan progress indicator since full system scan may take several seconds
- Store scan timestamp and machine identifier in the JSON file

**Complexity:** High

---

### WhatsApp Board (messenger access for agents via ai-vision)

**Goal:** A board that shows the user's WhatsApp chats inside Persephone, so an agent can read and
reply to messages through the existing ai-vision / board automation interface instead of a
separate MCP server.

**Motivation:**
- Recorded 2026-11-07 after a survey of existing MCP servers. Neither WhatsApp nor Viber ships an
  official MCP server; only third-party ones exist.
- Persephone already gives agents a structured way to operate boards and read their content, so
  the messenger could be one more board rather than another integration to install and configure.
- Keeps everything local and inside one tool the user already trusts and controls, with an
  explicit place to add safeguards (see Risks).

**Known open-source projects to study or reuse** (found via web search, not yet reviewed or
verified — read the code before depending on any of them):

| Project | Approach |
|---------|----------|
| `lharries/whatsapp-mcp` | Go bridge over the WhatsApp Web multi-device API, local SQLite message store, Python MCP server on top. QR-code login; re-authentication roughly every 20 days. |
| `verygoodplugins/whatsapp-mcp` | Read/send messages and chats, media download; external SQLite via `WHATSAPP_DB_PATH`. |
| `dynamolabs/whatsapp-mcp` | Broader toolset: contact list, message search, mark as read, forward, groups, archive. |
| `seejux/waha-mcp` | Wraps the WAHA HTTP API instead of connecting directly. |

Most of these are built on the same unofficial multi-device client libraries (e.g. whatsmeow in
Go, Baileys in Node). Those libraries are the real reuse candidates, not the MCP wrappers.

**Possible approaches:**
1. **Embedded WhatsApp Web** — load `web.whatsapp.com` in a built-in browser tab/board and let the
   agent drive it through the existing browser automation (`browser_snapshot` etc.). Least code,
   but it depends on WhatsApp's DOM and is fragile to UI changes.
2. **Native board over a client library** — run an unofficial client (Node/Baileys or a Go bridge)
   as a sidecar, store messages in a local DB, and render chat list + conversation in a board.
   Agent operates the board UI (and/or a script API exposed by the board). More work, much more
   robust than scraping the DOM.
3. **Wrap an existing MCP server** — run one of the servers above and put a board UI in front of
   it. Smallest delta, but reintroduces the external-server setup this idea tries to avoid.

**Possible features (first version):**
- QR-code login screen, session persistence, logout
- Chat list with unread counts and search
- Conversation view with send box (text first; media later)
- Agent-facing surface: list chats, read recent messages, send message — each send requiring user
  confirmation by default
- Optional per-chat allowlist so the agent can only see chats the user has chosen

**Risks and open questions:**
- **Terms of Service.** Unofficial clients violate WhatsApp's ToS; the account can be restricted
  or banned. Needs a clear warning in the board and probably a "use at your own risk" note in docs.
- **Prompt injection.** Incoming messages are untrusted input that an agent will read. A crafted
  message could instruct the agent to leak other chats or send messages. Mitigations: mandatory
  confirmation for outbound messages, allowlisted chats, marking message text as untrusted data
  in what the agent receives.
- **Sensitive data.** Message history can contain personal and health information. Local-only
  storage, no logging of message bodies, and an obvious way to wipe the local store are required.
- **Maintenance.** Unofficial protocols break when WhatsApp changes them; the dependency has to be
  easy to update.
- **Viber.** No comparable personal-account solution was found for Windows (the existing options
  are bot-API, business messaging, or macOS-only OCR). Out of scope for the first version; a
  generic "messenger board" abstraction could be considered later (Telegram has an official API
  and might be an easier second target).

**Initial next step:** a short spike (SPIKE) comparing approaches 1 and 2 — can an agent reliably
read and reply through embedded WhatsApp Web, and what would a sidecar client cost to maintain?

**Complexity:** High

---

## Developer Experience

| Idea | Description | Complexity |
|------|-------------|------------|
| Testing Infrastructure | Vitest setup with component tests. Postponed until core features stabilize to avoid test rewrites during refactoring. | Medium |
| Performance Monitoring | Track bundle size, startup time | Low |

---

## User Experience

| Idea | Description | Complexity |
|------|-------------|------------|
| Markdown Diagram Viewer | Zoom/pan for Mermaid diagrams in Markdown preview; option to open diagram in separate Mermaid editor page | Medium |
| Middle-click Tab Close | Close tab with middle mouse button (standard behavior) | Low |
| Sidebar Toggle Shortcut | Add `Ctrl+B` to show/hide sidebar | Low |
| Keyboard Shortcuts Panel | Add a panel to view and customize shortcuts (rest done: `assets/guides/shortcuts.md` documents them). | Medium |
| Welcome Page | Add a first-run onboarding page (rest done: `assets/guides/getting-started.md` provides a guide). | Low |
| Command Palette | VS Code-like Ctrl+Shift+P | Medium |
| Terminal: question before a multi-line paste | A right click pastes at once; without bracketed paste a text with several lines runs directly. Ask first for multi-line text, as Windows Terminal and VS Code do (Terminal board, `terminal-tab.js` `pasteClipboard`; review 2026-12-24, `13-bundled-boards.md`, small items). | Low |

---

## Documentation

| Idea | Description | Complexity |
|------|-------------|------------|
| Video Tutorials | Screen recordings of features | Medium |

### Guide routing for models that skip guides

QA against Haiku found a failure mode prose cannot fix: on **imperative** requests about the app
("change the language of this tab", "highlight this link", "open this in the built-in PDF
editor") the agent reads no guide at all, then improvises against live state — one run spent 42
tool calls rediscovering a fact `list_pages` answers in one, another closed the user's tab while
guessing. Strengthening the server `instructions` was tried and verified live; it changed
nothing on two of the three, because the instructions are part of what gets skipped. The same
test passes first try on Sonnet, which reads the guide before doing anything.

One of the three was fixed by prose after all: naming the thing precisely ("the Monaco
syntax-highlighting mode" instead of "the language") took that case from 42 tool calls and no
guide read to 15 calls opening the guide first. Worth trying **before** reaching for structure —
ambiguity, not indifference, is what sends a weak model exploring. What remains below is for the
cases where the request is already unambiguous and the guide is still skipped.

The remaining lever is **structural rather than textual** — put the correction where an agent
cannot route around it:

- Editor-related tool errors (`create_page` with an unknown editor id, `set_page_content` on a
  page with no language) name the guide *and* the fact, e.g. "there is no `pdf-view` editor; PDF
  is a board — `read_guide(\"ui-editors\")`".
- Tool descriptions for `create_page` / `list_pages` state that `language` is the Monaco
  syntax-highlighting mode and that non-text editors have none.

Worth doing only if agent-facing quality on weak models matters; on capable models the guides
already work.

### `app.editors.resolveId()` ignores board-provided editors

`app.editors.resolveId("x.pdf")` returns `"monaco"` on a machine where the **PDF Viewer board is
installed and does open `.pdf`** — so the script API contradicts what `app.pages.openFile()`
actually does. Found during QA, when a test agent used it as a sanity check and was misled.
Either resolve through the same board-aware path, or document the limitation on the method.

---

## Browser Automation

### US-370: Data protection hooks (PHI sanitization layer)

**Goal:** Add hooks to the browser automation layer that sanitize sensitive data (PHI, PII) before it is returned by `browser_snapshot` or passed to AI agents.

**Background:** EPIC-021 deferred this task. The automation layer is now stable and this would be a clean insertion point. See [EPIC-021.md](../epics/EPIC-021.md) section US-370 for the original design notes.

**Complexity:** Medium-High

---

### Redact the root `clipboard` history read and `shell.encryption` in the request log and the runner

**Goal:** The root `clipboard` namespace (`scripting/ai-vision/namespaces/clipboard.ts`: `items`, `list`, `read`) returns the user's stored clipboard history, but the shared sensitive-member classifier (`src/shared/ai-vision-call-policy.ts`) only covers members under `editor`, so the MCP request log and the test runner log those reads unredacted. Found while doing US-2326, which left it out: different trust model (the agent is granted it by `clipboard.enabled`) and a different host. The same gap (found in EPIC-288): `shell.encryption.encrypt` and `decrypt` keep their password and text arguments in the log, which lives in memory only.

**Complexity:** Low-Medium (a root-level sensitive anchor next to the `editor` one, plus per-kind rules).

---

### An automation call leaves the user's native dialog box on screen

**Goal:** An automation call made while the user's own `confirm`/`alert` box is open (`page-dialog-guard.ts`) answers the dialog through CDP (dialog policy) but leaves the box on screen; its later answer is ignored. Close the box with it, or leave the dialog to the user. Seen in US-2456. Check at the same time: the comment in `page-dialog-guard.ts` says a guest page does not wait for the answer; in the US-2456 tests a page waited in `confirm()`.

**Complexity:** Low-Medium

---

## Code signing via SignPath Foundation (shelved US-1585)

Shelved 2026-10-02. SignPath Foundation replied that it could not find enough public references
(articles, blog posts, forum or community mentions) to verify the project's reputation, and asked
for such material before a final decision. Revisit once Persephone has that public footprint;
reply to SignPath's request with the references rather than starting a new application.

What the investigation established (2026-10-01), so it need not be repeated:

- **Scope:** Authenticode-sign `persephone.exe`, `persephone-launcher.exe`, `persephone-snip.exe`,
  `mneme.exe` and the NSIS installer. Leave upstream Electron DLLs unsigned. The NSIS uninstaller
  cannot be reached by the SignPath GitHub action (electron-builder signs it mid-build) — accept it
  unsigned in v1.
- **Pipeline:** electron-builder `--win --dir` with signing and VMP off → upload the app tree,
  SignPath action → VMP-sign the returned `persephone.exe` (`scripts/vmp-sign.mjs`, Authenticode
  must come first) → `--prepackaged <dir> --win nsis zip` with `win.signExecutable: false` →
  SignPath the installer → `electron-builder publish`. Drop `latest.yml`/blockmaps (stale after
  signing; nothing consumes them).
- **Foundation terms:** OSI license, MFA, Authors/Reviewers/Approvers, a "Code signing policy"
  section on the home and download pages, manual approval of every signing request (two per
  release here — set a long `wait-for-completion` timeout).
- **Open eligibility question:** the Castlabs ECS Electron fork, the runtime-downloaded Widevine
  CDM, and the closed Castlabs EVS VMP service — asked in the application, never answered.
- **Quota:** Foundation projects have a yearly artifact-size cap; ~350 MB per signed release.
  Sign only deliberate releases behind a workflow input, not every patch tag.
- The README "Code signing policy" section was removed when the task was shelved; the privacy
  statement stays. Restore the policy section (attribution, roles, approval rule) on acceptance.

---

## Technical Debt

### Residual from closed De-React entries *(2026-08-28)*

The remaining question from [US-1132](../active-work.md) is recorded here after the De-React
programme closed.

- [ ] **Decide whether `ListBoxView`'s `rowViews` retention on eviction is correct.** It looks
  deliberate: `releaseCell` (`:405-414`) removes a view on a *kind change* and its comment says
  "never on eviction", because a recycled wrapper keeps its view (`:383`), and re-adding listeners
  on recycle "would stack an unbounded set on every pooled cell". So a view outlives an eviction on
  purpose. The open question is whether a wrapper that leaves the pool entirely — rather than being
  recycled — takes its view out of `rowViews` with it, or whether the set grows with scroll distance
  until teardown disposes it at `:104`/`:246`. Answer it by scrolling a long list and reading
  `rowViews.size`; if it tracks the pool it is fine as written and deserves a comment saying so.

### Panel roots with caller-overridden `data-type`

- [ ] **Restore a stable Panel inspection contract.** Eight existing `<Panel>` call sites pass a
  custom `data-type` through residual props, so their roots are not addressable as
  `[data-type="panel"]`; six also omit `name`. They are preserved for compatibility by US-1003's
  private `panel-root` stylesheet class, but a follow-up should give these app-specific roots a
  stable `data-type`/`data-name` contract without changing their visual behavior. Audit
  `browser_snapshot`, `app.ui.highlightElement`, and any DOM selectors before choosing whether to
  add a separate component marker or repair the callers.

| Issue | Description | Complexity |
|-------|-------------|------------|
| TypeScript Strict Mode | Enable stricter type checking | Medium |
| Reduce Bundle Size | Analyze and optimize bundle | Medium |
| Accessibility Audit | Keyboard nav, screen readers | Medium |
| Memory Leak Audit | Check for subscription leaks | Low |
| Orphaned duplicate webview repro hunt | Observed once during US-806: two live guest webContents for one browser tab (stale element stayed mounted after an abandoned view tree; pins a whole guest renderer process). Trigger unknown. A detector in `BrowserView.tsx` logs `[browser] duplicate webview mount…` when it recurs — investigate on first sighting. Evidence summary in the US-806 entry of `completed.md`. | Medium |
| Browser editor selector split | Measure and narrow toolbar updates: `src/renderer/editors/browser/BrowserView.ts` binds the entire browser state and updates the toolbar on each change (rest done: the browser uses native views). | Medium |
| Explorer tree keyboard actions (remainder) | Dim cut items (rest done: EPIC-049 added multi-selection and plural actions). | Medium |
| Board site-script calls wait for the abort when the page navigates | `webview.executeJavaScript` never settles if the guest navigates while the evaluated promise is pending (checked live in EPIC-247 / US-2392: no resolve or reject within 5 s on `loadURL` or `location.href` navigation). So a board session's site-script call (`site-model-call.ts`) on a navigating page ends only when its AbortSignal fires. Pre-existing. Race the call against the tab's navigation or document generation and reject with the context-loss error. | Low |
| `BoardNotificationFocus` duplicates `BrowserNotificationFocus` | The board editor's notification-click focus handling is a near copy of the browser editor's (seen in EPIC-247 / US-2395). Give the rule one home that both editors use (guardrail 8). | Low |
| `PageInitFeature.removeBestEffort` is a no-op after the tab goes | On tab release, `PageInitFeature` drops the tab and its best-effort CDP removal targets a tab that has already left `state.tabs` in the same tick, so the removal silently does nothing (the guest goes anyway, so nothing leaks). Pre-existing; seen in EPIC-247 / US-2394. Remove the scripts before the tab leaves the state, or drop the call. | Low |
| Quit after a draft could not be written | When a draft write fails (disk full, 30 s limit) the error toast is up and retries run, but quitting still closes the window and that unsaved text is lost. Keep the window open once and say why (`save-window-state.ts`, `RendererEventsService.handleBeforeQuit`). Seen in EPIC-255. | Medium |
| A refused bookmark save is lost when the browser tab closes | `BrowserBookmarks.dispose` saves a waiting edit, but if the bookmarks file changed on disk it only shows a toast, and the edit is gone. Ask before the tab closes, or merge by link id. Seen in EPIC-255. | Low |
| Pages made from an unlocked encrypted document are plain | Grid export, script output in the grouped page and "open in new tab" create a plain page whose draft is plain text on the disk. Decide whether such a page should inherit the encryption. Seen in EPIC-255. | Low |
| Edit Columns damages array-of-arrays rows | `rewriteRowKeys` turns an array row into an object on a rename or type change, and a column added to an array row is not written. Seen in EPIC-256 (US-2463). | Medium |
| A column added from the grid menu is not written | No write is queued until a cell changes, so the new column is lost on a switch. Seen in EPIC-256 (US-2463). | Low |
| A huge number typed into an ordinary number column is rounded | Also a kept number pasted into another number column. Only columns that already hold such numbers keep the text. Seen in EPIC-256 (US-2463). | Low |
| Edit Columns: a second key change does not reach the caption | Renaming a key twice in one popover leaves the first new key as the caption. Seen in EPIC-256 (US-2463). | Low |
| Delete a link category | The Collections tree offers no Delete for a category (it never worked). A real one needs a question with the link count. EPIC-258 (US-2470). | Low |
| Import a category dragged from another link collection | Today it is named in a message and not imported. The drag payload would have to carry the category's links. EPIC-258 (US-2470). | Low |
| Editing a bookmark from the star button clears its target editor | `BrowserBookmarksModel.showBookmarkDialog` does not give `target` to the dialog. Seen in EPIC-258 (US-2470). | Low |
| Two links with one address in Next / Random and the panel highlight | `shared/source-context.ts` and `LinkEditor.selectByHref` match by href, so they use the first one. Seen in EPIC-258 (US-2470). | Low |
| Copy and paste in the same folder makes a "name - Copy" | As Windows Explorer does. Today a message says that the items are already there. EPIC-258 (US-2471). | Low |
| A drop on a board folder page does not refresh the Explorer tree | The page lists again, the tree beside it still shows the moved file until it is refreshed. Seen in EPIC-258 (US-2469). | Low |
| Discard for toolsets and site extensions | A local change blocks an update; the only way out is Remove. It is one `CatalogCheckoutService.materialize` call (mode `restore`) now, and still needs an IPC method, the question, buttons and a guide text. | Low |
| Tools tab does not notice a manifest changed on disk | `registeredTools` reads manifests when a toolset is registered or an item changes; a manifest edited, deleted or restored outside Persephone keeps its old state (for example no Publish button) until then. Read again when the tab opens. Seen in EPIC-259. | Low |
| Renaming an open Explorer root from outside is not noticed | Windows sends no event for the watched folder itself, so the tree shows old rows until a refresh (`path-watch-service`). Seen in EPIC-258 (US-2471). | Low |
| `.asar` files outside path watching | `file-trash.ts`, `app.fs.stat` and `FileTreeProvider.stat` use Electron's patched `fs`: an `.asar` file looks like a folder and stays open, so moving it to the Recycle Bin or renaming it can fail. Seen in EPIC-264 (US-2508). | Low |
| A nested capability call can outlive the time of its parent | `deadlineAt` sent to the provider is not cut to the parent's remaining time; more than ten `open` calls at once also stack `before-quit` listeners. Seen in EPIC-264 (US-2502). | Low |
| Plural forms of `menus.truncatedResultSummary` in the Slovak and Lithuanian packs | `many` and `other` look swapped (`many` is the form for fractions there). Seen in EPIC-264. | Low |
| Normal editor keeps the old line ending after a disk change | A disk change that only switches LF/CRLF leaves the model of `MonacoEditorHostView.setValue` on the old ending, and the next edit writes the whole file with it (seen live in EPIC-269 / US-2532). `asModelText` + `pushEOL` of `MonacoDiffEditorHostView.setDiffValues` would fix it; extract the shared rule. | Low |
| Push goes to `origin` when the branch follows another remote | `push()` takes `origin` whenever it exists, while ahead/behind counts against the upstream. Some users want exactly that (pull from one remote, push to a fork), so it needs a decision. Seen in EPIC-265. | Low |
| Stage, unstage or reset of very many files fails on Windows | The paths are command-line arguments, so about 1,500 files end with `ENAMETOOLONG`. The failure is shown and nothing is changed. Send them in groups or through `--pathspec-from-file`. Seen in EPIC-265. | Medium |
| Reset of a submodule or nested repository does nothing | `git checkout` and `git clean` leave both alone and end without an error, so the row stays and nothing says why. Seen in EPIC-265. | Low |
| "Open Environment Variables" does not switch a text page | The Settings button calls `app.openRawLink`, which only activates the page when the file is already open as text; `openEnvVarsPage()` would switch it. Seen in EPIC-269 (US-2534). | Low |
| Editors installed after a wait without a check of the page | `PagesLifecycleModel.retryOpen`, `moveToTextEditor` (`host-transfer.ts`), `BoardInfoEditorModel.uninstall` / `unregister` and `open-board-info.ts` (old editor without a document) call `setMainEditor` after an `await` without looking whether the page was closed or moved on. The switch strategies have `replaceMainEditor` / `installLoadedEditor` since EPIC-276 (US-2574). | Low |

---

## Moving to Active

When ready to work on a backlog item:

1. Create task folder: `doc/tasks/US-XXX-name/`
2. Write detailed README.md
3. Add to [`active-work.md`](../active-work.md) in the Planned section
4. Remove from this file

## Adding Ideas

Feel free to add ideas here with:
- Brief description
- Rough complexity estimate
- Any initial thoughts on approach
