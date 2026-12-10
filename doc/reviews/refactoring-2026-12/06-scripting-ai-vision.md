> Part of the [2026-12 refactoring review](../refactoring-review-2026-12.md). Reviewed at commit `37d0cde3` (2026-12-10); line numbers drift, so search by symbol when they no longer match.

# 06 Scripting facades and ai-vision surface: refactoring review

## Summary

Scope: editor facades and page wrappers (`scripting/api-wrapper/`), the renderer ai-vision tree (`scripting/ai-vision/`), the main-process `call` tool and main nodes (`src/main/mcp/`), the renderer MCP entry (`api/mcp/`), the script typings (`api/types/*.d.ts`) and `scripts/describe-tables-check.mjs`. The facade shape that the last round asked for is now in place. `EditorFacadeBase.describeEditor` assembles the descriptor for 24 facades. `register-editor-facades.ts` is the single editor-to-facade registry, with a guard for the `board-editor:*` family. EPIC-224 left one shared automation member group and one locator grammar. No new correlator, pending map or error envelope was found in this area. Coded errors cross `call` unchanged.

The drift is at the edges of that shape. The transport layers (main `call-tools.ts`, renderer `call-command.ts` and `request-log.ts`) decide things about members by matching regexes on the path string: which calls may wait longer than 30 s, which need startup restore, which carry sensitive data. Those lists were not updated when EPIC-206..208 added members, and they miss the `page.editor.` spelling. The automation method set (about 40 methods) is declared in three `.d.ts` interfaces and delegated by hand in three host classes. `BrowserEditorFacade` grew to 809 lines because each test power added its own validation and access check inline.

**The three biggest problems:**
1. **Call transport re-derives member semantics from path regexes** (SCR-1). The bridge-timeout list already misses `page.editor.*`, `waitForDownload`, `reload` and the Playwright aliases, so those calls fail at 30 s.
2. **The automation surface has no single owner** (SCR-2). Each new automation method needs edits in `AutomationSurface`, three host classes, three typings files and the main-process wait list. `AutomationSurface` also sits in `scripting/` but is imported by `api/window-screen.ts`.
3. **`BrowserEditorFacade` and its EPIC-207 collaborators own the private-page and test-power gates piecemeal** (SCR-3, SCR-4). The access check is written about 30 times across the facade, `PageWrapper` and eight collaborators. Some agent-facing sub-facades live in `editors/browser/` with their own descriptors, outside the describe-table check.

Board Info facade derivations (owning catalog source, installed Git ref) are covered by [01 CAT-1 and CAT-8](01-board-catalogs.md) and are not repeated here.

## Findings

### SCR-1: Call transport layers classify members by regex on the path string
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Bridge timeouts: `src/main/mcp/tools/call-tools.ts:117-123` (`BLOCKING_RENDERER_PATHS`), `:125-149` (`AUTOMATION_WAITS`, option-argument positions, 10 s default, `^pages\[[^\]]+\]\.editor\.` prefix), `:158-164` (`remoteAppBridgeTimeout`, `.editor.app` regex)
  - Startup-restore wait: `src/renderer/api/mcp/call-command.ts:31-34,41-45` (`isPageDependentPath`), again in `scripting/ai-vision/root.ts:272-273` (`ScriptNode.execute`) and `scripting/api-wrapper/PageWrapper.ts:290` (`runScript`)
  - Sensitive request-log rows: `src/renderer/api/mcp/request-log.ts:48-59` (`classify`, five member-path regexes)
  - Wait ceiling `595_000` spelled in `src/main/cdp/cdp-waits.ts:73,155`, `src/main/download-capture.ts:15`, `src/renderer/automation/queries.ts:169`
- **Problem:** Three transport modules each keep a private list of member names and argument positions that belong to the facades. Nothing ties the lists to the members, so every new member must be remembered in up to three places. They have drifted:
  - `AUTOMATION_WAITS` dates from EPIC-117. Members added since are not in it: `waitForDownload` (its own help says "at most 595 s"), `reload` (takes `timeout`), and the Playwright aliases `goto`, `goBack`, `goForward`, `waitForTimeout` (`browser-playwright-aliases.ts:23-35`).
  - The prefix regex accepts only `pages[...]` and `window.screen.`. `page.editor.waitFor…` and `app.pages[0].editor…` fall back to the 30 s default (see Bugs).
  - The restore-wait regex and the request-log regexes each parse the path differently. `capabilityAgentBridgeTimeout` (`call-tools.ts:167-198`) uses `parsePath`, which is the right tool.
- **Refactor:**
  - Add one owner for forwarded-call policy: `src/shared/ai-vision-call-policy.ts`. It holds an ordered table of wait members (`{ method, optionArg, timeoutField, defaultMs }`, aliases included) and exports `AUTOMATION_WAIT_MAX_MS = 595_000`. It also exports `classifyForwardedCall(path, args)`, which uses `parsePath` and returns `{ bridgeTimeoutMs?, needsStartupRestore, logSensitivity? }`. The matcher finds the segment after `editor` (or `window.screen`) for any page spelling: `page`, `pages[i]`, `pages["id"]`, `pages.activePage`, with or without `app.`.
  - `call-tools.ts` calls it for the bridge timeout. Keep the blocking-path and capability branches as they are. `call-command.ts` calls it for the restore wait, and `request-log.ts` for sanitizing. `ScriptNode.execute` and `PageWrapper.runScript` keep their own wait, because they also run from scripts and board calls.
  - `cdp-waits.ts`, `download-capture.ts` and `automation/queries.ts` import the shared ceiling.
- **Risk / contracts:** Bridge timeouts only get longer. The 25 s `script.execute` long-poll must stay below the 30 s default (comment at `call-tools.ts:107-116`). Request-log redaction must not get weaker: keep the five classes and their placeholder texts.

### SCR-2: The automation method set is declared three times and delegated three times
- **Priority:** P1
- **Effort:** M
- **Where:**
  - Delegations: `scripting/api-wrapper/BrowserEditorFacade.ts:421-594,729-793`, `scripting/api-wrapper/BoardEditorFacade.ts:137-238`, `src/renderer/api/window-screen.ts:41-90`
  - Engine: `scripting/api-wrapper/AutomationSurface.ts:48-244`
  - Typings: `api/types/browser-editor.d.ts:224` (`IBrowserEditor`), `api/types/board-editor.d.ts:151-236` (`IBoardEditor`), `api/types/window.d.ts:93` (`IWindowScreen`). Each repeats `click`, `hover`, `count`, `mouseDown`, `wheel`, `waitForFunction`, `query` and the rest.
  - Local copies of option types: `TabOption`/`WaitForOption` in `BrowserEditorFacade.ts:38-45`, `BoardEditorFacade.ts:392-403`, `api/window-screen.ts:18-26`, `AutomationSurface.ts:37-45`
  - Import direction: `api/window-screen.ts:16` imports `scripting/api-wrapper/AutomationSurface`
- **Problem:** EPIC-206 and EPIC-208 added locator reads, pointer members and `wheel`. Each addition took a method in `AutomationSurface`, one in each of three hosts, a signature in each of three `.d.ts` files, a descriptor row, and (for waits) the main list in SCR-1. The descriptor side is already shared (`BROWSER_AUTOMATION_MEMBERS`, `AUTOMATION_MEMBER_GROUPS`); the typings and the implementation are not. `browser-editor.d.ts` grew from 384 to 581 lines largely from this. `AutomationSurface` imports only `automation/*` and `api/types`, yet it lives in `scripting/`. That makes `api/` import `scripting/` for no reason.
- **Refactor:**
  - Move `AutomationSurface.ts` to `src/renderer/automation/AutomationSurface.ts`. `automationZone` allows its imports. This removes one API -> scripting edge; update the count in `overview.md`.
  - Add `api/types/automation.d.ts` with `IAutomationMethods` and the shared option types (`IWaitForOptions`, `ITabOption`). `IBrowserEditor`, `IBoardEditor` and `IWindowScreen` extend it, using `Omit<>` only where a host differs (`window.screen` `clickAt`/`dragTo` take no `tabId`).
  - Give the delegation one home, in `automation/`: an `AutomationMethods` base that holds `protected readonly automation: AutomationSurface` and implements `IAutomationMethods`. `WindowScreen` extends it. The two editor facades cannot also extend `EditorFacadeBase`, so attach the same delegations with a prototype helper, `applyAutomationMethods(BrowserEditorFacade)`, plus declaration merging. The method list is derived from `BROWSER_AUTOMATION_MEMBERS`, so the descriptor and the implementation cannot drift. Hosts override only the members with host behaviour (browser `getText`/`exists`, window `clickAt`).
- **Risk / contracts:** Script signatures and descriptor text stay as they are. `describe-tables-check.mjs` must learn the new layout (SCR-10). The generated `assets/editor-types/` copy picks up the new `.d.ts` automatically.

### SCR-3: `BrowserEditorFacade` grew to 809 lines; test powers added inline validation instead of collaborators
- **Priority:** P2
- **Effort:** M
- **Where:** `scripting/api-wrapper/BrowserEditorFacade.ts`
  - Descriptor data: members `:49-104`, elements `:106-134`, help `:136-169` (about 170 lines)
  - Init scripts: `addInitScript` `:611-622`, `removeInitScript` `:673-682`, `clearInitScripts` `:684-692`
  - The same tab-options check written five times (`"Invalid browser tab options"`): `:221-222,614-615,640-641,676-677,686-687`. "Default to the active tab, refuse if none, `assertTabId`" is written three times.
  - Magic insertion point: `identityIndex: BROWSER_AUTOMATION_MEMBERS.length + 16` (`:280`). It places `id`/`name` before `waitForDownload` only because that row happens to be number 16.
  - Dead wrappers: `aiVisionDocumentRefusal`, `aiVisionChangedRefusal`, `aiVisionMissingRefusal`, `aiVisionUnavailableRefusal` (`:357-371`). They are private and have no callers; `BrowserPageRemote` calls its own copies.
- **Problem:** EPIC-207 moved routes, downloads, storage state, clock and clipboard into collaborators (`BrowserRequestRoutes`, `BrowserDownloadCapture`, …). The init-script trio and the option checks stayed inline. The facade is now the third-largest file in `scripting/` and mixes descriptor tables, option validation, CDP calls and access policy.
- **Refactor:**
  - Move the three tables to `browser-editor-facade-definitions.ts`, the same shape `board-editor-facade-definitions.ts` already uses.
  - Add `editors/browser/BrowserInitScripts.ts` (add/remove/clear, tab resolution, `ensureReady`), next to `BrowserRequestRoutes`.
  - Add one `resolveTabOption(options, method)` on `BrowserEditor.target` (it already owns `assertTabId`). It validates the shape, defaults to the active tab and asserts the id. `fullscreenKey`, `storageState` and the init-script collaborator call it.
  - Replace the numeric `identityIndex` with an anchor (`identityAfter: "unrouteAll"`) in `EditorFacadeDescription`, or put `id`/`name` at index 0 as the other 22 facades do.
  - Delete the four refusal wrappers.
  - Expected size after SCR-2 and SCR-5: about 350 lines.
- **Risk / contracts:** Error message text is agent-visible. Keep `"Invalid browser tab options"`, `"No active browser tab."` and the refusal texts. Member order in the hint changes only if `id`/`name` move; EPIC-224 owns that choice.

### SCR-4: Browser agent-access and test-power gates have no owner; agent sub-facades live in `editors/browser/`
- **Priority:** P2
- **Effort:** M
- **Where:**
  - Private-page gate (`agentMayAccessBrowserPage` then `privateBrowserRefusal`): `BrowserEditorFacade.ts:210-218` plus 15 `requireAgentAccess()` calls, `BrowserPopupModel.ts:112`, `editors/browser/BrowserStorageFacade.ts:37-40`, `BrowserClock.ts:123`, `BrowserTestPowerAdoption.ts:10`, `BrowserPageRemote.ts:167,556-558`, `PageWrapper.ts:224-227,281`
  - Test-power gate (`agentMayUseBrowserTestPower` then `BROWSER_TEST_POWER_REFUSAL`): `BrowserEditorFacade.ts:625,631,665`, `BrowserDownloadCapture.ts:10,19`, `BrowserStorageState.ts:51`, `BrowserClipboardFacade.ts:59`
  - Agent-facing classes with `IAiMember` tables in the editor folder: `editors/browser/BrowserStorageFacade.ts:7-17`, `BrowserClipboardFacade.ts:7-9`, `BrowserClock.ts:22-24` (added by EPIC-207)
- **Problem:** The rule itself has one owner (`agent-access.ts`). The decision about which members it applies to does not. Some members are checked in the facade, some in a collaborator, and some only through `Page.restricted()`. To see whether a member is gated, a reader has to open up to three files. The three `editors/browser/*Facade`/`Clock` classes are script- and agent-facing (they carry `aiVision` descriptors), but they live in the editor layer. `describe-tables-check.mjs` does not see them, and they are the only ai-vision descriptors under `editors/`.
- **Refactor:**
  - Add `BrowserAgentGate` on the `BrowserEditor` model (`model.agentGate.requireAccess()`, `requireTestPower()`). It wraps the `agent-access.ts` functions and is the only caller of `privateBrowserRefusal` and `BROWSER_TEST_POWER_REFUSAL` in the browser editor.
  - Every facade member and collaborator calls the gate. Put a short comment on each facade member that is ungated on purpose (`url`, `title`, `tabs`).
  - Split each of the three sub-facades. The model half (CDP evaluation, fake-clock state, clipboard recorder) stays in `editors/browser/`. The script/agent half (descriptor, argument validation, gate call) moves to `scripting/api-wrapper/browser/` and joins the describe check.
- **Risk / contracts:** Refusal texts are agent-visible and quoted in guides; keep them verbatim. Behaviour must not change for any member. List the current gate per member before moving.

### SCR-5: The remote `.app` proxy plumbing is copied between the browser and board facades
- **Priority:** P2
- **Effort:** S
- **Where:** `BrowserEditorFacade.ts:318-355` vs `BoardEditorFacade.ts:344-389`. Both compute the timeout with `resolveBoardCallTimeout(callContext.timeoutMs, request.timeoutMs, appCallTimeout.explicit())`, build `pages["<id>"].editor.app.<path>` and spell the same `AiVision request timed out at level …` message. The tab projection is also repeated: `BrowserEditorFacade.ts:440-462` vs `BoardEditorFacade.ts:405-413`.
- **Problem:** Two hosts implement one rule: how a page-authored model is timed and how its timeout is reported. A change to the four-level timeout policy, or to the agent path spelling, must be made in both. The main-process side of the same policy (`remoteAppBridgeTimeout`) depends on it (SCR-1).
- **Refactor:** Add `scripting/ai-vision/remote-app-call.ts` with `remoteAppTimeout(callContext, request, pageId) -> { ms, error }` (and the aggregate-error builder the board needs). Both facades call it. Move `toBrowserTab` into the same shared spot (or into `automation/types.ts` next to `ITargetTab`), and use it for both browser `tabs` and `activeTab`.
- **Risk / contracts:** Keep the exact timeout message: agents and the feedback log quote it.

### SCR-6: The main-owned root names are spelled in five places
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Routing: `src/main/mcp/tools/call-tools.ts:55-56` (`main`, `guides` local; `windows`)
  - Board routing: `src/main/board-host/rpc/main-owned-call.ts:18` (`MCP_ONLY_ROOT_NAMES`), `:27`, `:35-37` (`GUIDES_ROOT_MEMBERS`)
  - Descriptors: `src/main/mcp/ai-vision/main-root.ts:31-35` (`MAIN_ROOT_MEMBERS`), `scripting/ai-vision/root.ts:87-93` (renderer `ROOT_MEMBERS` repeats `windows`, `main`, `guides`)
  - Dead and stale: `scripting/ai-vision/root.ts:55-60` (`RESERVED_ROOT_NAMES` has no importer; its comment says `guides` and `script` are "owned by later tasks", but both exist)
  - Window members: `main-root.ts:29` (`WINDOW_MEMBER_NAMES`) repeats the names of `WINDOW_MEMBERS` (`:42-54`). It had to be edited by hand when `windowId`, `name` and `desktopVisible` were added.
- **Problem:** The "Documentation tree and text search" summary exists three times, and the list of roots that main answers exists four times. The script path is not covered: `app.call()` (`AppWrapper.ts:137-158`) resolves against `AiRoot`. `AiRoot` lists `guides` in its members but has no `guides` getter, so a script's `app.call("guides.search", …)` probably resolves to nothing (not verified at runtime).
- **Refactor:**
  - Add `src/shared/ai-vision-main-roots.ts` with entries `{ name, summary, from: "mcp" | "mcp-and-board" }`. `routeCallPath`, `routeBoardCallPath`, `MAIN_ROOT_MEMBERS`, `GUIDES_ROOT_MEMBERS` and the renderer root rows all derive from it.
  - Derive `WINDOW_MEMBER_NAMES` from `WINDOW_MEMBERS`. Delete `RESERVED_ROOT_NAMES`.
  - Decide whether `app.call("guides…")` should work. If yes, route it through the board's main-owned call path. If no, drop `guides` from the script view of the root.
- **Risk / contracts:** Root hint text is agent-visible; keep the summaries' wording (EPIC-224).

### SCR-7: "Is this a pending script result" has two definitions in four places
- **Priority:** P2
- **Effort:** S
- **Where:**
  - Producer: `scripting/ai-vision/root.ts:296-297` and `:317` build `{ pending: true, runId, pendingReason, message }` twice
  - Loose check (any `pending` field): `scripting/ai-vision/call.ts:35`, `src/main/mcp/tools/call-tools.ts:330-331`
  - Strict check (`runId` plus a known `pendingReason`): `call-tools.ts:408-412`. Its comment says a loose check is wrong because "any other value may carry a `pending` field of its own (e.g. a board model's previewStatus)".
- **Problem:** EPIC-224 tightened the check in `toCallResult` but not in the two tip-gating checks. A board model result such as `{ pending: true, … }` is shown as a normal result but still discards the agent tip (see Bugs).
- **Refactor:** Add `src/shared/ai-vision-script-result.ts` with `pendingScriptResult(runId, reason, extra)` and `isPendingScriptResult(value)`. Use them in `ScriptNode`, `aiCall`, the call-tools handler and `toCallResult`.
- **Risk / contracts:** The `{ pending, runId, pendingReason }` shape is agent-visible (`call-tools.ts:422`); keep it.

### SCR-8: `PageWrapper` reads a captured editor for some members and the live editor for others
- **Priority:** P2
- **Effort:** M
- **Where:** `scripting/api-wrapper/PageWrapper.ts`
  - Captured `model`: `title` `:114-116`, `modified` `:117`, `filePath` `:120-124`, `content` `:142-153`, `language` `:155-170`, `data` `:193-195`, `browserState` `:218-222`, `aiSummary` URL `:282`
  - Live `mainEditor`: `editor` `:172-179`, `pipe` `:146-149`, `save` `:304-310`
  - `runScript` (`:289-302`) was patched after the baseline to build a fresh `PageWrapper` from the live editor. That is a local fix for the general problem.
  - `workspaceFolder` (`:129-132`) casts Explorer state and re-derives `state.tree?.rootPath ?? state.rootPath`, though `ExplorerEditor.rootPath` (`editors/explorer/ExplorerEditorModel.ts:110-112`) already does this.
- **Problem:** A script's `page` global lives for the whole run. After `page.editorSwitches.switchTo(...)`, or a navigation that replaces the main editor, `page.editor` reports the new editor while `page.content`, `language` and `data` still read the old model. That is the "`page` binds to the old page" behaviour agents have hit. Each fix so far has patched one member.
- **Refactor:** Make the page the identity. `PageWrapper` keeps a page id (or `PageModel`) and resolves `pages.query.findPage(id)?.mainEditor` in one private getter that every member uses. Keep the constructor's `model` only for the grouped-text case where no page exists yet. `workspaceFolder` reads `explorer.rootPath`.
- **Risk / contracts:** Members keep their names and empty-page fallbacks ("Empty" title, empty content, `navigatePageTo` hints). `GroupedPageWrapper`'s `groupedContentWritten` flag must still be set.

### SCR-9: The board manifest script projection lists its fields four times
- **Priority:** P2
- **Effort:** S
- **Where:** `scripting/api-wrapper/board-manifest-projection.ts:13-41` (type pick), `:58-62` (key order for `projectBoardManifest`), `:66-105` (per-field copy); `BoardInfoEditorFacade.ts:161-209` (key order again, nine `copyDefined` calls). `copyDefined` is defined in both files (`board-manifest-projection.ts:174-180`, `BoardInfoEditorFacade.ts:116-122`).
- **Problem:** The last round asked for `properties` to reuse the manifest projection (SHL-10). It now does, but it re-lists 25 field names to keep the JSON key order. A manifest field added to the projection does not reach Board Info `properties` unless a third list is edited too.
- **Refactor:** Keep one ordered table, `BOARD_MANIFEST_SCRIPT_FIELDS: [{ key, project }]`. `projectBoardManifestFields` iterates it, and both callers spread its result. Board Info adds only its own extras (root, trust, catalog fields, permission lines). Export one `copyDefined`.
- **Risk / contracts:** `IBoardManifest` and `IBoardInfoProperties` key order is visible to agents. Keep the current order in the table.

### SCR-10: The describe-table check covers only part of the surface
- **Priority:** P2
- **Effort:** S
- **Where:** `scripts/describe-tables-check.mjs:7-33` (hand-kept facade list), `:83-97` (knows three member files by name suffix), `:232-238` (facade methods must appear in the table, one direction only), `:241-261` (`IBoards` is the only `.d.ts` interface compared)
- **Problem:** The script is a cheap guard that runs inside `npm run lint`. Its coverage stops early:
  - A facade added to `register-editor-facades.ts` but not to `FACADE_FILES` is not checked.
  - A descriptor row for a method that no longer exists passes.
  - Getters (properties) are never compared.
  - The 24 namespace descriptors (`ai-vision/namespaces/*`) are not compared with their `.d.ts` interfaces. `fs` and `IBrowserEditor` match today (checked during this review), but nothing keeps them matching.
  - The SCR-4 sub-facades are invisible to it.
- **Refactor:**
  - Read the facade list from `register-editor-facades.ts`.
  - Compare both directions. A hidden row (`hidden: true`) may lack a `.d.ts` entry, never an implementation.
  - Include public getters.
  - Add a small pair table `{ interface, file, membersConst }` for the namespaces, starting with `IBoards`, `IFileSystem`, `IShell` and `IWindow`.
  - Resolve imported member arrays by following the import path, not by suffix matching.
- **Risk / contracts:** None at runtime. This is a lint script, not a test suite.

### SCR-11: Small items in the new code
- **Priority:** P3
- **Effort:** S
- **Where / Problem / Refactor:**
  - `scripting/ai-vision/root.ts:272`: `await import("../../api/pages")` does not dodge a cycle. The same file statically imports `renderer-script-target.ts`, which statically imports `api/pages` (`renderer-script-target.ts:1`). Use a static import.
  - `api/mcp/call-command.ts:32`: same case. Its siblings `request-log.ts` and `log-view-access.ts` import `api/pages` statically, and `call-command.ts` is loaded through the same `mcp-call-rpc.ts`. Use a static import. The `aiCall` dynamic import below it is the recorded API -> scripting edge; leave it.
  - `src/main/mcp/ai-vision/test-window-operations.ts:35,48`: a main-process node's errors name the test runner's CLI flag (`--window`). Let the runner word its own flag. Keep neutral text here ("selector requires a window index, name: or title substring").
  - `BrowserEditorFacade.ts:156-157`: the help hand-lists the Playwright alias names that `BROWSER_PLAYWRIGHT_ALIAS_MEMBERS` already holds. Build the line from the table.
  - `PageCollectionWrapper.ts:252-266` (`openFolder`, US-2266): the facade decides how a folder opens (category view → bare path, claimed folder → `getFolderNavigationUrl`). `FileTreeProvider.getNavigationUrl` (`content/tree-providers/FileTreeProvider.ts:247-258`) owns the same choice. Move it to one `FileTreeProvider` method, or to `pages.openFolder`, and call it from both.
- **Risk / contracts:** None of these change agent-visible text except the `--window` message, which only the test runner reads.

## Bugs found in passing

1. **Automation waits over 25 s fail at 30 s for common spellings.** `automationWaitBridgeTimeout` (`src/main/mcp/tools/call-tools.ts:130-149`) matches only `^pages\[...\]\.editor\.` and `^window\.screen\.`. Its method set is missing `waitForDownload`, `reload` and the aliases `goto`, `goBack`, `goForward` and `waitForTimeout`. For example, `page.editor.waitForSelector("#x", { timeout: 40000 })`, `pages[0].editor.waitForDownload({ timeout: 60000 })` or `pages[0].editor.goto(url, { timeout: 60000 })` use the default 30 s bridge timeout (`src/main/renderer-rpc.ts:12`) and return `Request timeout` while the renderer is still waiting. Found by reading the code; not reproduced. Fix with SCR-1.
2. **`main.runtime.processes` exposes URLs of user-opened Incognito/Tor pages.** `collectOwners` (`src/main/mcp/ai-vision/main-process-metrics.ts:51-70`) walks every WebContents and frame, webview guests included, and reports origin plus path. Nothing filters private partitions. Elsewhere the agent is refused those URLs: `PageWrapper.ts:281-284`, `agent-access.ts`, and the closed-window summaries (`main-root.ts:128`, "identity only, never the url"). Suggested fix: skip owners whose session partition is incognito or Tor, or report `"[private page]"`. `browser-network-service.ts:39-41` already has the partition patterns.
3. **Agent tips are dropped for any result that has a `pending` field.** `call.ts:35` and `call-tools.ts:331` treat `{ pending: true }` from a board or page model as a pending script. `toCallResult` (`call-tools.ts:408-412`) does not. Minor; fix with SCR-7.
4. **Test powers can be self-granted (needs a decision).** `adoptForTestRun()` is a hidden but callable member (`BrowserEditorFacade.ts:70,653`). It sets `testPowerAdopted` on any page that is not private (`BrowserTestPowerAdoption.ts:8-12`). After that, `storageState()` (HttpOnly cookies), `route()` and `applyStorageStateForTestRun()` work on a page the user opened. `BROWSER_TEST_POWER_REFUSAL` says "pages the user opened are refused". The test runner is itself an MCP client, so this may be intended. If so, the refusal text overstates the rule. If not, adoption needs a runner token, or it should be limited to agent-opened or test-window pages.

## What is already good

- **Facade base and registry.** `EditorFacadeBase.describeEditor` gives all 24 facades one descriptor assembly (identity rows, element scoping, guide help). `register-editor-facades.ts` with the family guard closes last round's SHL-9.
- **Model logic moved back to models.** The MCP Inspector panel list now lives on the model (`McpInspectorFacade.ts:276-278`, SHL-10). The Board Info install state comes from `installModel.installStateOf` instead of a facade copy.
- **One shared automation group** (`AUTOMATION_MEMBER_GROUPS`, `LOCATOR_GRAMMAR`). The main process records printed groups in `seenKinds`, so the 40 lines are sent once per session across browser, board and `window.screen`.
- **Board facade definitions** (`board-editor-facade-definitions.ts`): descriptor data in its own file, the facade keeps behaviour. Use the same shape for the browser facade (SCR-3).
- **EPIC-207 collaborators** (`BrowserRequestRoutes`, `BrowserDownloadCapture`, `BrowserStorageState`): each test power has a small class with one job. SCR-3 asks for the init scripts to follow.
- **Main nodes are small and composed.** `TestWindowOperations` and `main-process-metrics.ts` are separate collaborators, and `MainNode` composes them. The capability bridge timeout parses the path with `parsePath` and reads declared method timeouts from the router. That is the model SCR-1 should copy.
- **Coded errors** cross `call` intact: `Error [code]: …` in `toCallResult`, and `codedError("invalid-params")` validation in `call-command.ts`.
