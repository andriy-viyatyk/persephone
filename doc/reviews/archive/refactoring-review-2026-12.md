# Persephone refactoring review, 2026-12

> **Roadmap complete (2026-12-11).** Every §4 item is Done: US-2317 (privacy and security bugs), then EPIC-233 to
> EPIC-250 ([completed epics](../../epics/completed.md)). Guardrails 8–12 from §6 are now in `doc/agents-common.md`.
> Open follow-ups recorded during the run (Planned on the [dashboard](../../active-work.md)): US-2324, US-2339, US-2390,
> US-2391 and US-2406 (UI tests that fail or are flaky, not caused by the epics), US-2353 ("Empty" title on a tree page
> opened by `openTree`), US-2370 (`script.execute` runs a failing expression script twice), US-2398 (board
> content-provider guide misses the tree `stat()` fields), US-2404 (init scripts missing on the first reload after a
> CDP detach), US-2405 (test-controller flags without `--test` hang on an error dialog), US-2409 (five namespaces the
> describe check cannot read). Smaller items went to the [backlog](../../tasks/backlog.md), BRT-7's main-owned var store
> among them.

> Reviewed at commit `37d0cde3` (2026-12-10). Baseline: `4c874072` (2026-11-15), the end of the
> [2026-11 refactoring roadmap](refactoring-roadmap.md). Line numbers in the area reports drift; search by
> symbol when they no longer match.

## How this was produced

The 2026-11 roadmap was the last full review. This round looks only at what came after it: about 215 commits and
about 40,000 added lines in 807 source files (EPIC-180 to EPIC-232, the Linux epics, the web-app test runner, browser
hardening, remote trees, Git board catalogs, board sessions and the Terminal board).

Seven Opus agents each reviewed one area. They read the new code, the code around it, and checked whether the new
code reuses the shapes and helpers the last round set up. Each report cites file:line evidence. I checked the
security and privacy claims myself (see [Fix now](#2-fix-now-bugs)).

| # | Area | Report | Findings (P1) |
|---|---|---|---|
| 01 | Board catalogs, Git, install / publish / release | [01-board-catalogs.md](refactoring-2026-12/01-board-catalogs.md) | 12 (3) |
| 02 | Tree providers, board trees, cross-tree transfer | [02-tree-providers.md](refactoring-2026-12/02-tree-providers.md) | 12 (3) |
| 03 | Board runtime: sessions, link handlers, owner lifetime, terminal@1, env vars | [03-board-runtime.md](refactoring-2026-12/03-board-runtime.md) | 10 (1) |
| 04 | Browser editor, browser services, security hardening, site extensions | [04-browser.md](refactoring-2026-12/04-browser.md) | 11 (2) |
| 05 | Browser automation, CDP, web-app test runner, test mode | [05-automation-test-runner.md](refactoring-2026-12/05-automation-test-runner.md) | 12 (3) |
| 06 | Scripting facades, ai-vision surface, MCP, script typings | [06-scripting-ai-vision.md](refactoring-2026-12/06-scripting-ai-vision.md) | 11 (2) |
| 07 | Platform layer and Linux, window management, startup, settings, themes | [07-platform-shell.md](refactoring-2026-12/07-platform-shell.md) | 10 (2) |

Total: 78 findings (16 P1), plus about 25 bugs found in passing.

## 1. Verdict

**The guardrails held.** No area added a new correlator, ack window or error envelope. Every `window.persephone`
change bumped `BOARD_BRIDGE_VERSION` (1.69 to 1.72). Board rules went to `src/shared/board/`. The god files the last
round named shrank: `BoardEditorModel` went from 1,522 to 912 lines, `TreeProviderViewModel` from 814 to 767, and
Board Info lost about 400 lines to new collaborators. New features mostly arrived as small single-purpose modules.
That is a real change from the accretion the 2026-11 review found.

**The new drift is one level down, and the guardrails do not catch it.** It has four forms:

1. **Named rules spelled inline.** A rule exists, but call sites re-spell it instead of calling it:
   `installed.source ?? defaultKey` about 30 times (CAT-1), tree actions decided from `type === "file"` and
   `sourceKind === "board"` at about 40 sites (TREE-1), locator strictness in about 7 page snippets (AUT-1), and 121
   `isLinux` / `isWindows` branches in feature code (PLT-1).
2. **Plumbing copied per new service.** Each catalog service has its own Git runner, object-id regex and NUL parser
   (CAT-3). `TerminalService` copies `AudioService` (BRT-3). There are three write-session state machines (TREE-7) and
   four hand-written provider-wire validators (TREE-4).
3. **Member semantics inferred from path strings.** The `call` transport decides which members may wait past 30 s,
   which need startup restore and which carry sensitive data by matching regexes on the call path. These lists live in
   three places and have already drifted (SCR-1, AUT-6). This has caused a live bug: long automation waits fail at
   30 s.
4. **Lifetimes nobody declared.** Teardown is a hand-kept list again in the browser page remote (BRW-4) and in board
   resource cleanup (BRT-1). The browser test powers have no owner, so the runner hard-codes a five-step reset
   (AUT-5).

Most of this is P2 work. It is cheaper now, while each rule has 3–30 copies, than later.

## 2. Fix now: bugs

These are bugs, not refactors. Fix them as standalone tasks before the refactoring epics. Fix the privacy and
security ones first.

### 2.1 Privacy and security

**Done 2026-12-10:** BUG-1 to BUG-5 fixed by US-2317 (see [completed tasks](../../tasks/completed.md)).

| ID | Bug | Status | Report |
|---|---|---|---|
| BUG-1 | **A private download can be recorded as a normal one.** `DownloadService.privateOwner()` treats a non-persistent session as private only if the guest registry knows the webContents. An incognito/Tor popup window (and possibly a tab whose first navigation is the download) is not registered. The download is then broadcast to every window, listed to agents, written to `recentDownloads.json`, and skips the download limiter. | Code path confirmed (`download-service.ts:198-222`); runtime scenario not reproduced | 04 B1, BRW-1 |
| BUG-2 | **Popup windows can open more windows without a fresh user gesture.** The popup's activation flag is set by its first focus and never used up (`popup-policy.ts:83-98`); only the app-wide 3-per-2 s limit applies. | Reasoned from code | 04 B2, BRW-1 |
| BUG-3 | **`main.runtime.processes` shows Incognito and Tor page URLs.** `collectOwners()` lists every webContents' URL (origin + path) with no partition filter, while every other agent path refuses private pages. | Confirmed (`main-process-metrics.ts:50-69`) | 06 bug 2 |
| BUG-4 | **Any agent can grant itself test powers on a page the user opened.** `adoptForTestRun()` is hidden but callable over `call`. It refuses only private pages. Test powers include `storageState` (HttpOnly cookies). | Confirmed (`BrowserTestPowerAdoption.ts:8-12`); intent needs [your decision](#5-decisions) (D1) | 06 bug 4 |
| BUG-5 | The launcher pipe's `BOARD` message opens a board window for any path, skipping the folder and manifest checks that the other entry points apply. Low impact: the pipe is per-user. Predates the baseline. | Reasoned from code | 07 bug 3 |

### 2.2 Functional

| ID | Bug | Report |
|---|---|---|
| BUG-6 | Automation waits over 25 s fail at the 30 s bridge default for `page.editor.*` / `app.pages[...]` paths and for `waitForDownload`, `reload`, `goto`, `goBack`, `goForward`, `waitForTimeout`. Fixed properly by SCR-1. | 06 bug 1 |
| BUG-7 | `forceHover` fails for `nth >= 1` (it slices, then indexes the slice). `hover({nth:1})` silently loses `:hover`; `click({nth:1})` on a hover-revealed element times out. | 05 bug 1 |
| BUG-8 | The launcher pipe sends a file or diff to a window that may still be loading (when only a board window is open). The second-instance path has the fix (`open-windows.ts:225`); the pipe path does not. | 07 bug 1, PLT-2 |
| BUG-9 | `app.boards.downloadPublished(id, { version, sourceKey })` fails with "Version not found" for older versions of a board that exists only in a custom catalog. | 01 B1 |
| BUG-10 | The tray IPC snapshot reports `false` on Windows, where the tray exists. | 07 PLT-4 |
| BUG-11 | Agent tips are dropped for any board or page result that has a `pending` field. | 06 bug 3 |
| BUG-12 | Dropping `readme.md` onto a folder holding `README.md` on Windows overwrites it without asking (case-sensitive name compare in `importFilesInto`). Predates the baseline. | 02 bug 2 |
| BUG-13 | The manifest UTF-8 check in `catalog-repository.ts` never fires; a non-UTF-8 manifest is accepted with replacement characters. | 01 B2 |
| BUG-14 | Removing a catalog source drops the boards' install entries before the main-process removal; if removal fails, the boards stop being tracked as catalog installs. | 01 B3, CAT-9 |
| BUG-15 | English platform-reason strings are inserted into translated messages (`MicrophoneAudioSection.ts:50`, `TranscriptToolbarContributionView.ts:38`). | 07 bug 2 |
| BUG-16 | `releaseFromTestRun` likely leaves forced `:hover` on adopted pages (not reproduced). | 05 bug 2 |
| BUG-17 | Locator reads (`isVisible`, `innerText`, `boundingBox`) count all matches; the help says visible matches only. Code or help is wrong: [decision](#5-decisions) D3. | 05 bug 3 |
| BUG-18 | A board tree's folder page never updates on its own: `CategoryViewModel` subscribes through `watch`, `ProxyTreeProvider` implements only `watchFolder`. May be deliberate scope ([decision](#5-decisions) D4). | 02 bug 1 |
| BUG-19 | The terminal host posts `host-error` when a session port is missing, but `TerminalService.onHostMessage` has no branch for it; the channel record lingers. Low impact. | 03 |
| BUG-20 | `BrowserPageRemote` never prunes `probedGenerations`, and closing a tab leaves `generations` / `registeredTabs` entries (small leak). | 04 B3 |
| BUG-21 | `TreeProviderViewModel.dropOsFilesInto` has no callers; the view calls the drop action directly and skips the model's rebuild. | 02 bug 3 |

Dead code and drift risks the reports also note (no task needed alone; fold them into the matching epic): host vs
renderer status-text length rule (02 bug 4), a no-op `.then` in `board-notification-focus.ts` (03), unused
`catalogRefreshFlow` / `registerSource` / `boardBranchRef` (CAT-12), unused `RESERVED_ROOT_NAMES` (SCR-6), and six
window-owned browser-session endpoints with no caller (BRT-4, [decision](#5-decisions) D5).

## 3. Cross-cutting themes

Several findings in different areas are one problem. Fix each theme once, across areas.

### 3.1 Member semantics belong on the member descriptor (SCR-1, AUT-6, AUT-7, SCR-10)

The `call` transport (`call-tools.ts`), the renderer MCP entry (`call-command.ts`), the request log (`request-log.ts`)
and the test runner each keep their own path-regex list of member facts: which members are long waits, which need
startup restore, which are sensitive. The lists differ already. The test runner also decodes agent-facing prose
("Pending:", "Attention:") and matches error text to learn about state.

**Target:** declare these facts on the facade member descriptors (`sensitive`, `wait: { optionArg, maxMs }`), next to
the member. One shared module (`src/shared/ai-vision-call-policy.ts`) classifies a resolved call with `parsePath`, and
the `call` tool echoes the result in `_meta`, so the runner reads structure instead of prose. As a first step, before
the descriptor route, one shared `sensitive-members.ts` replaces the two redaction lists. Fixes BUG-6.

### 3.2 Browser agent access and test powers need one owner (BRW-5, AUT-5, AUT-4, SCR-3, SCR-4)

The access rule itself lives once (`agent-access.ts`). Which member it applies to is decided in the facade, in eight
collaborators, or through `Page.restricted()`. The private-page and test-power checks appear about 30 times. The
EPIC-207 test-runner collaborators (clock, storage, routes, clipboard) sit in `editors/browser/` but serve only the
facade, and each has its own guard and teardown. On an adopted user page the runner's reset clears *all* routes and
init scripts, not only the ones it added. The gating tiers look accidental: `clock.install()` needs only page access,
but `route()` needs test power.

**Target:**
- `BrowserAgentGate` on the browser editor model (`requireAccess()`, `requireTestPower()`), with each member's tier
  declared in one table beside the descriptors.
- `BrowserTestRun`, owned by the editor, which records what the run added and undoes exactly that in one
  `release()`, together with the input state from AUT-4.
- A small `PageInitFeature` helper shared by clock, clipboard and storage seeding.
- The script-facing halves of the sub-facades move to `scripting/api-wrapper/browser/`, so the describe check sees
  them.

This also shrinks `BrowserEditorFacade` (809 lines). D1 and D2 decide the policy.

### 3.3 Named rules, not inline re-spellings (CAT-1, CAT-7, TREE-1, TREE-2, TREE-3, BRT-10, SCR-7, AUT-12, PLT-3)

The common drift this round. A rule exists as a concept, but each call site re-derives it from raw fields. Examples:
- the owning catalog source of a board (CAT-1);
- the actions a tree item allows (TREE-1: `isLocalFileProvider` plus `sourceKind === "board"` plus `writable`, at
  about 40 sites);
- href identity and path joining, written six ways (TREE-2);
- the board acceptance rule, re-implemented inside `ProxyTreeProvider` (TREE-3);
- "is a pending script result", which has two definitions (SCR-7);
- "is feature X available", re-derived next to the feature table (PLT-3).

**Target:** each rule is one named function in its owner module, and call sites ask it. For trees that means
declared item capabilities (`canCopy`, `canPaste`, `canReveal`, …) computed once from the provider capability flags,
which is the UIK-3 direction from the last round. For catalogs it means one `catalogSourceOf(installed)` and an
enabled-source mirror in the renderer. See the new guardrail 8 in [§6](#6-new-guardrails).

### 3.4 Shared plumbing on the second copy (CAT-3, CAT-4, CAT-5, TREE-4, TREE-7, BRT-3, BRT-8, AUT-3, BRW-6, PLT-10)

When a second service of the same kind arrived, it copied the first one instead of extracting from it:
- **Git (CAT-3, CAT-4, CAT-5):** three bounded Git runners, five object-id regexes, four NUL parsers, three
  push-and-retry loops and three private-index builders.
- **Main-owned channels (BRT-3, BRT-8):** `TerminalService` copies `AudioService`'s channel lifecycle.
- **Provider wire (TREE-4):** no typed client, so four hand-written validators.
- **Write sessions (TREE-7):** three state machines, two of which poll with `setTimeout(0)`.
- **CDP queues (AUT-3):** `cdp/` test features hand-roll queues instead of using `KeyedSerialQueue`.
- **File-access policy (BRW-6):** the Windows and Linux versions duplicate the containment engine.

**Targets** (each is one module with one job):
- `main/git/` plumbing: runner, object ids, tree parsing, temp index and push-with-retry.
- A generic main-owned capability channel backend, which `AudioService` and `TerminalService` both configure.
- A typed `ProviderWireClient` with one validator per result.
- One write-session state machine with an awaited drain.
- One path-containment engine with per-platform root lists.

### 3.5 Declared lifetimes instead of teardown lists (BRT-1, BRT-2, BRT-4, BRT-9, BRW-4, TREE-9)

Board resources in main now have two scopes. The connection scope is one board frame: watches, service channels,
browser sessions. The owner scope is one board editor, which can move between windows: jobs and resumable channels.
Each new resource picks a scope ad hoc and wires its teardown through three files. The ids that name these scopes
mean different things in different APIs (BRT-2): "boardId" is an editor id in one contract and a per-frame nonce in
another. In the renderer, `BrowserPageRemote` keeps about ten per-tab maps, and each teardown method clears a
different subset of them (BRW-4).

**Target:** two explicit scope objects in board-host (`BoardConnectionScope` and `BoardOwnerScope`), each with a
`DisposableStore`, where every resource registers its own disposal. Board-host contracts use one id vocabulary, and
frame keys come from a typed constructor and parser. The browser page remote gets one per-tab record with one
`dispose()`.

### 3.6 "Whose page / which window" has several owners (BRW-1, BRW-7, BRT-5, PLT-2, PLT-5, PLT-6, PLT-9)

Main-process page policy (downloads, popups, permission prompts) finds the page's owner by guest-registry lookup.
Popups and unregistered guests fall through to weaker rules, which caused BUG-1 and BUG-2. In the window layer,
"reveal a window" is written four times and launch-input dispatch twice; one copy of each already lacks a fix the
other has (BUG-8).

**Target:**
- One `pageOwnerOf(webContents)` resolver in main. It covers tabs, popup windows (through their opener) and pending
  guests, and every page policy uses it.
- `openWindows` owns window choice and reveal.
- One launch-input dispatcher serves both the second-instance path and the pipe path.

### 3.7 The platform layer needs its backend shape (PLT-1, PLT-3, PLT-4, PLT-7, PLT-8, PLT-10, BRW-6)

The multiplatform roadmap decided "each OS-facing owner gets per-platform collaborators beside it". Only the
clipboard-files concern got that shape. Elsewhere, Windows code stays inline and each function starts with
`if (isLinux) return linuxX()`. The ESLint rule counts only `process.platform`, so the checks moved to `isLinux` /
`isWindows`: 121 uses in 53 files, including settings views. Per-platform rules are written two or three times (board
shortcut extension, relaunch arguments, executable lookup for Tor, VLC and terminal).

**Target:**
- One backend interface per concern (`clip`, `tray`, `desktop entry`, `executable lookup`, `file-access roots`),
  with a `*-windows.ts` and a `*-linux.ts` implementation.
- The feature table reads from the backends (`isSupported()`), so the table and the backends cannot disagree.
- One `featureUnavailableReason(id)` replaces the 13 copied reason lookups.
- The ESLint rule extends to `isLinux` / `isWindows` outside the platform folders and backends.

### 3.8 Files that grew again

These went against guardrail 3 ("god files only shrink"):

| File | Growth | Findings |
|---|---|---|
| `BrowserSiteExtensionController.ts` | 576 → 821 lines | BRW-2 |
| `BrowserEditorFacade.ts` | 618 → 809 lines | SCR-3 (resolved by §3.2) |
| `BrowserPageRemote.ts` | 588 → 669 lines | BRW-4 |
| `open-windows.ts` | 455 → 517 lines | PLT-5 |
| `provider-dispatch.ts` | 412 → 499 lines | TREE-10 |
| `api/types/browser-editor.d.ts` | 384 → 581 lines | SCR-2 |

In `BrowserSiteExtensionController`, one method branches on "saved or temporary extension" about 20 times. The fix
is a `SiteExtensionSource` interface with a saved and a temporary implementation.

## 4. Proposed roadmap

Smaller than the 2026-11 roadmap: no layering phase, and most items are M or S. Each line is one epic unless noted.
The order puts shared primitives before the epics that consume them.

### Phase 0: Bugs (standalone tasks, start now)

- **0.1 Privacy and security:** BUG-1 to BUG-5. **Done** (US-2317, 2026-12-10).
- **0.2 Functional:** BUG-7 to BUG-21, grouped by area. BUG-6 can wait for epic 1.1, or get a stopgap that adds the
  missing members to `AUTOMATION_WAITS` now. **Done** (EPIC-233, 2026-12-10): BUG-8..BUG-13, BUG-15, BUG-16 and
  BUG-19..BUG-21 fixed; BUG-14 is deliberate (not a bug); BUG-6, BUG-7, BUG-17 and BUG-18 stay with epics 1.1, 2.4
  and 2.2.

### Phase 1: Shared primitives and declarations

- **1.1 Call policy on descriptors** (§3.1): SCR-1, AUT-6, AUT-7, SCR-10. Unblocks 2.3. **Done** (EPIC-234,
  2026-12-10): `src/shared/ai-vision-call-policy.ts` declares wait and sensitive members, descriptors reference it,
  `call` results carry `_meta`, and the describe check covers the surface and the policy; BUG-6 fixed.
- **1.2 Main Git plumbing** (§3.4): CAT-3, CAT-4, CAT-5, CAT-11, and the version compare from CAT-12. **Done**
  (EPIC-235, 2026-12-10): `src/main/git/` owns the bounded runner, output parsers, temp index and push-with-retry;
  `src/shared/git-object-id.ts` and `isCatalogSourceKey` are the single id and key rules; `board-index-store.ts` is
  the one private-index owner; Publish, Push and Release run over `board-tree-builder.ts` and
  `board-remote-update.ts`; one release-manifest validator; Git version compare through `compareVersions`.
- **1.3 Typed provider wire and one write session** (§3.4): TREE-4, TREE-7, TREE-10. **Done** (EPIC-236,
  2026-12-10): `src/ipc/provider-wire.ts` parses every provider result once and `provider-client.ts` is the one
  renderer client; `src/shared/write-session-lifecycle.ts` drives the file, proxy and host write sessions (abort awaits
  the running operation); status subscriptions and an operation handler table moved out of `provider-dispatch.ts`
  (499 → 188 lines).
- **1.4 Main-owned capability channel backend** (§3.4): BRT-3, BRT-8, BRT-9. **Done** (EPIC-237, 2026-12-10):
  `src/main/main-channel-table.ts` owns the live channel records of a main-owned backend (quota, finish once,
  owner-gone watch, re-authorization) and `AudioService` / `TerminalService` configure it; `src/shared/abortable.ts`
  is the one abort race; `assertCallerUses` is the one "caller declared this use" check; the resumable-open rule
  lives in `src/main/capability-resume/resumable-open.ts`; the terminal host session is a `TerminalSession` class with
  one teardown path.

### Phase 2: Owners for re-derived rules

- **2.1 Catalog source owner:** CAT-1, CAT-2, CAT-6, CAT-7, CAT-8, CAT-9, CAT-10, CAT-12. **Done** (EPIC-238,
  2026-12-10): the renderer mirror `boardGitCatalog` owns "owning source of an installed board" and "is this source
  enabled"; `board-version-install.ts` is the one Git/ZIP install and version-switch owner (`selectExplicitRelease`
  beside `selectBoardOffer`); `catalog-error.ts` lists the catalog codes once and `board-git-errors.ts` maps checkout
  and publish codes to messages once; `board-catalog-sources.ts` owns source add, remove, enable, move and refresh;
  `CatalogService` keeps one source-phase map and one `requireSource` guard. Source removal keeps the detach-first
  order (no atomic removal; see the epic notes).
- **2.2 Tree item capabilities:** TREE-1, TREE-2, TREE-3, TREE-5, TREE-6, TREE-9, TREE-11, TREE-12. **Done**
  (EPIC-239, 2026-12-10): `acceptedBoardTreeProvider` (registry) and `isOwnedBoardHref` (scheme registry) own board
  tree acceptance, and `board-tree-path.ts` the entry-name, path-join and credential-free href rules for both the host
  and the renderer; one `AcceptedTreeProviderTracker` with one settle rule; `treeActionPolicy(provider)` declares the
  item capabilities and path semantics once (`isLocalFileProvider` removed); `hrefKey` / `treeItemKey` are the two
  identity forms and `joinTreeItemPath` the one join; `tree-live-source.ts` owns the freshness checks and
  `confirmOverwriteClashes` the clash prompt; `ProviderItemController.canDrop` / `drop` run the one executor
  `executeTraitDropAction`; `board-tree-pages.ts` moved to `editors/explorer`. BUG-18 fixed (D4): `watchTreeFolder`
  gives folder pages the board's per-folder watch. TREE-8 stays with 5.2.
- **2.3 Browser agent gate and test-run owner** (§3.2): BRW-5, AUT-5, AUT-4, SCR-3, SCR-4, SCR-5. After D1 and D2.
  **Done** (EPIC-240, 2026-12-11): `BrowserAgentGate` (`model.agentGate`) owns the private-page and test-power checks,
  and every browser facade and sub-facade row declares its tier (`open` / `page` / `test`), enforced by
  `describe-tables-check`; D2 makes init scripts and the page clock test powers (bridge 1.74.0). `BrowserTestRun`
  records what a run added (route ids, init-script ids, clock, clipboard recorder) from the adoption grant and undoes
  exactly that with held input and the adoption in one `releaseFromTestRun()`; the runner logs one
  `test-run-released` entry (old five steps only for an app without `testRunStatus`). `PageInitFeature` replaces the
  clock and clipboard `WeakMap`s; script halves moved to `scripting/api-wrapper/browser/` with the facade definitions;
  `InputRouteState` owns held input and forced `:hover`; `remoteAppTimeout` is shared by the browser and board facades.
  D1 unchanged. Follow-ups: US-2360 (forced `:hover` survives release, pre-existing), US-2361 (agent-origin scripts on
  user private pages).
- **2.4 Locator page engine:** AUT-1, AUT-2, AUT-12, plus BUG-7 and BUG-17 (decided by D3).
  **Done** (EPIC-241, 2026-12-11): one page-side `selectTargets` with purposes `action` (strict among visible matches),
  `read` (D3: all matches, help fixed) and `first` (legacy getters, `waitFor`), reached through one host entry
  (`runOnLocator` / `runOnReadMatches` / `locateElementObject`); `ref` + `nth` defined once. BUG-7 fixed (`hover` and
  `click` with `{ nth }`; bridge 1.75.0). AUT-2 took M: one snippet library in `page-scripts.ts` (describe, identity,
  hit test) and grammar tokens in `src/shared/locator-grammar.ts`; L stays possible later. `IAutomationTarget`
  declares `automationCapabilities`. US-2360 closed: the release moves the emulated pointer out of the page.
- **2.5 Automation surface owner:** SCR-2 (one declaration of the automation method set, `AutomationSurface` moves
  to `automation/`), SCR-6, SCR-7, SCR-8, SCR-9, SCR-11.
  **Done** (EPIC-242, 2026-12-11): US-2361 first: agent-origin scripts (`script.execute`, an agent's `runScript()`, a
  board's `persephone.call`) are held to the private-page rule through `BrowserAgentGate` and the surface's access hook,
  and `window.screen` refuses them while a private page is visible (bridge 1.76.0). The automation method set is
  declared once (`api/types/automation.d.ts`, `automation/automation-methods.ts`); `AutomationSurface` lives in
  `automation/` and owns the access hook. Main-owned roots in `src/shared/ai-vision-main-roots.ts`; one pending-result
  producer; `PageWrapper` reads the live editor; one board manifest field table with Board Info ranks; SCR-11 items.

### Phase 3: Lifetimes, identity and windows

- **3.1 Board resource scopes** (§3.5): BRT-1, BRT-2, BRT-4, BRT-6, BRT-7, BRT-10.
  **Done** (EPIC-243, 2026-12-11): `BoardConnectionScope` (one frame) and `BoardOwnerScope` (one board editor) in
  `board-host/`, each a `DisposableStore` (moved to `src/shared/disposable-store.ts`); watches, service channels, browser
  sessions and TS projects register with the connection scope, jobs and page-channel owners with the owner scope; the
  dispose callbacks and trust-recheck exports are gone. One id vocabulary (`src/shared/board/board-ids.ts`), the frame
  registry builds the key and stores `ownerId`/`tab` (no parser needed). One record per browser session; D5 applied (six
  window-owned session endpoints deleted). Generic page move in `src/main/page-move.ts`; board-var request policy table
  and one parser; `isPlainBoardPage`, `sessionBrowserOptions`, handler-link options. BRT-7's structural fix (a
  main-owned var store) is a backlog entry.
- **3.2 Browser page ownership in main** (§3.6): BRW-1, BRW-7, BRW-8, BRW-11. This is the structural follow-up to
  BUG-1 and BUG-2.
  **Done** (EPIC-244, 2026-12-11): `pageOwnerOf(contents)` in `src/main/browser/page-owner.ts` resolves tabs, popup
  windows (through their root guest) and pending guests, with the private fact from `isPrivatePageSession`; downloads,
  permission prompts, the network log, the CDP key lookup and the ai-vision signal all ask it, and the per-call-site
  guest-then-popup fallbacks are gone. A private download with no known owner is still cancelled; popups and pending
  guests never prompt. One `isRoutedSession` (Tor armed/live/retired or proxied; no Mark-of-the-Web source URLs for
  private or routed downloads, and claimed downloads of armed/retired Tor sessions no longer take the direct fetch), one
  `originLabel`, one guest key builder/parser, one download filename sanitizer. `PageVisibilityOverride` delivers
  unseen-mode visibility to every frame from main (sender-guarded `guardedGuestIpcOn`); the renderer relay is gone.
- **3.3 Window layer** (§3.6): PLT-2, PLT-5, PLT-6, PLT-9, BRT-5.
  **Done** (EPIC-245, 2026-12-11): `openWindows` owns one focus history (`WindowFocusHistory`) and the named queries
  `byRecentFocus` / `liveRenderers` / `readyWindowFor`, and `reveal` ends in `OpenWindow.focus()` (now also `moveTop`);
  the link router, "open in browser tab" and tree refresh use them. `src/main/launch-dispatch.ts` is the one launch
  dispatcher (second instance, pipe, startup row, `openBoardWindow` / `openNewWindow` IPC); pipe `BOARD` goes through
  `parseLaunchArguments`, and one `resolveBoardRoot` (folder + manifest) serves every path, CLI `--board` included.
  `WindowGeometry` owns bounds and the Linux policy; `open-windows.ts` 529 → 450 lines, `open-window.ts` 470 → 335.
  `StartupPageRestore` owns the startup gate (`whenRestored`, `acknowledgeWindowReady`) and each placeholder has one
  retry entry.

### Phase 4: Platform backends

- **4.1 Per-concern platform backends** (§3.7): PLT-1, PLT-3, PLT-4, PLT-7, PLT-8, PLT-10, BRW-6.
  **Done** (EPIC-246, 2026-12-11): `selectPlatformBackend(featureId, { win32, linux })` (`src/shared/platform-backend.ts`)
  selects every backend by its feature id; a missing slot fails at load and an unsupported platform gets one backend that
  throws `unsupported-platform` with the table's reason. The table gains a `"probed"` slot (`desktop.tray` on Linux) and
  one reason rule (`featureUnavailableReason` / `translatedFeatureUnavailableReason`, `requiresFeature` on settings
  sections, quick settings and creatable items). Owner + `*-windows.ts` / `*-linux.ts` backends for clipboard files,
  default-browser registration (one `formatDesktopEntry`), board shortcuts, external executables (Tor, VLC, terminal;
  configured paths are validated), the terminal launcher, the tray (`TrayService` owns availability and the
  last-window-close decision) and file-access roots (one containment engine; Windows junctions into protected folders
  are now refused). `ClipboardHistoryStore` owns history persistence (`clipboard-service.ts` 948 → 623 lines). The
  ESLint platform rule counts `isLinux` / `isWindows` / `isMac` too, every remaining use has a `{ max, reason }` entry,
  and `toForwardSlashPath` replaces 19 copies of the separator ternary.

### Phase 5: File splits and test-host plumbing

- **5.1 Browser editor:** BRW-2, BRW-3, BRW-4, BRW-9, BRW-10.
  **Done** (EPIC-247, 2026-12-11): `src/shared/site-runtime-contract.ts` spells the page-visible runtime names and the
  ref marker once and `site-runtime-calls.ts` builds every host-to-runtime call; `SiteExtensionSource` (saved and
  temporary) feeds one `injectSource` path and `SiteActionDocument` runs itself (controller 821 → 434 lines).
  `BrowserEditor.tabReleased` is one Subscription that every per-tab collaborator joins in its constructor (emitted per
  tab on dispose; `guestDetached` for a guest that goes while its tab stays), and `BrowserPageRemote` keeps one
  `PageRemoteTabState` per tab. `BrowserGuestMessageRouter` owns guest-message routing, `BrowserExclusiveAccessModel`
  the full-screen / pointer-lock notice state, and `BrowserNavigationModel` (`editor.navigation`) address resolution,
  search engines and nav history (`BrowserEditor.ts` 577 → 424 lines).
- **5.2 Tree transfer:** TREE-8.
  **Done** (EPIC-248, 2026-12-11): `TreeTransfer` stays the owner and entry point (482 → 27 lines); a per-call
  `TransferRun` runs the plan, copy, delete-moved-sources and cancel-finalize phases with the cancel rule written once;
  `copyPipeContent(sourcePipe, targetPipe, { signal, onBytes })` owns the byte copy (it stats the source itself, so no
  `size` option); `runTreeTransfer` takes an options object. A thrown item now keeps the counters and the apply-to-all
  choice. US-2354 fixed: `treeStatLinkKind` derives a missing `linkKind` from `isDirectory` for the host and the
  renderer.
- **5.3 Test host and test mode:** AUT-3, AUT-8, AUT-9, AUT-10, AUT-11.
  **Done** (EPIC-249, 2026-12-11): the CDP test features share `KeyedSerialQueue`, one `compileWirePattern` keeps the
  exact-vs-glob rule, and route/init-script state is restored once per debugger attach (`CdpTarget.attachGeneration`;
  lifecycle in `cdp-lifecycle.ts`, `cdp-service.ts` 350 → 325 lines). `src/shared/automation-timeouts.ts` states the
  28 s / 595 s limits once; test-host `Timeouts` are required and user timeouts go through `scaleTimeout`.
  `src/ipc/test-host-protocol.ts` owns the test-instance options, log file names and host configuration; main parses
  them once and one option table drives controller-flag detection and parsing. `RunSession` / `RunPlan` /
  `ScopedPhase` replace the threaded run fields, and `run-summary.ts`, `HumanReporter` and `AttachedSession` empty the
  runner's `finally` (`runner.ts` 227 → 135 lines).

### Phase 6: Lock it in

- Add the new guardrails ([§6](#6-new-guardrails)) to `doc/agents-common.md` and to the delegated planning briefs.
- Extend the platform ESLint rule (from 4.1) and the describe-table check (from 1.1).

**Done** (EPIC-250, 2026-12-11): guardrails 8–12 are in `doc/agents-common.md`, each naming its owner or check; the
planning brief (`persephone-codex-dev`, step 1 and the step 2 review list) and the `/review` checklist check 1–12.
Both checks run in `npm run lint`: the platform rule needed no change after 4.1, and the describe check now compares
19 namespace descriptors with their `.d.ts` interfaces (was 7). Five namespaces it cannot read yet are US-2409.

**Parallelism.** Phases 1 and 2 touch separate areas, so 1.2 + 2.1, 1.3 + 2.2 and 1.1 + 2.3 can run as pairs. In
Phase 3, epic 3.2 depends on nothing in Phase 2.

## 5. Decisions

**Decided 2026-12-10:** D1–D5 accepted as recommended. D6: Sonnet subagents replace Codex for this roadmap. They
plan, implement and run the completion skills (`/review`, `/document`, `/userdoc`). Claude reviews each plan against
this document and verifies each result.

| # | Question | Recommendation |
|---|---|---|
| D1 | `adoptForTestRun()` lets any `call` client give itself test powers (HttpOnly cookies through `storageState`, routes, clipboard isolation) on a normal page the user opened. Keep this, limit it, or require consent? | Limit adoption to pages in the test window or pages the run opened. Adopting a user's own page asks the user once per run. |
| D2 | Should everything that changes future documents (init scripts, `clock.install`, storage seeding) need test power, like `route()` does? This is an agent-facing change. | Yes. Use one tier table (§3.2). |
| D3 | Locator reads: follow Playwright (count all matches; fix the help) or the help (visible matches only; fix the code)? | Follow Playwright and fix the help. The locator grammar is Playwright-style everywhere else. |
| D4 | Board-tree folder pages do not update live (BUG-18). Implement or document as a limitation? | Implement it: adapt `watch` onto `watchFolder` in `ProxyTreeProvider` as part of 2.2. |
| D5 | Six window-owned browser-session endpoints (`browserSessionOpen` and the rest) have no caller. Delete or keep for a planned feature? | Delete. Re-add when a feature needs them. |
| D6 | Who implements? | **Decided:** Sonnet subagents plan, implement and complete. Claude writes the epic docs and reviews every plan; for 2.3 and 3.2 (security-relevant), Claude checks the plan against this document. |

## 6. New guardrails

These target the new drift forms from [§1](#1-verdict). They add to the seven guardrails in `doc/agents-common.md`.

8. **A rule used twice gets a name.** When a plan needs a rule that already exists (owning source, item
   capability, href identity, feature availability), it calls the owner's function. Re-spelling the condition from
   raw fields at a call site is sent back.
9. **Extract on the second copy.** A second service of the same kind (a second Git flow, a second main-owned
   channel backend, a second write session, a second platform backend) extracts the shared part from the first,
   instead of copying it.
10. **Member facts live on the descriptor.** Whether a member is sensitive, may wait past 30 s or needs test power is
    declared on its facade descriptor. No transport, log or runner keeps a path-regex list of members.
11. **Resources register with a declared scope.** A new board, page or tab resource registers its disposal with the
    scope that owns it (`DisposableStore`). Adding a step to a hand-kept teardown list is sent back.
12. **Platform branches live in backends.** Feature code asks a backend or the feature table. `isLinux` /
    `isWindows` outside the platform folders needs a stated reason (enforced by ESLint after 4.1).

## 7. What held, and should be kept

- The shared protocol primitives. No area added protocol code; the terminal host uses `PendingRequests` and the
  wire error.
- Shared board rules in `src/shared/board/`, the typed `BoardsApi` contract, and `selectBoardOffer` as the one
  Git-or-ZIP decision for an offer.
- Board feature collaborators, such as `BoardPageTitle` and the notification-focus module, instead of growth in
  `BoardEditorModel`.
- The browser hardening classes (`UserActivation`, `BrowserPopupGate`, `DownloadRequestLimiter`,
  `BrowserUnloadGuard`), and navigation policy in one shared module.
- The facade base and registry (`EditorFacadeBase.describeEditor`, `register-editor-facades.ts`), and EPIC-224's
  single automation member group and locator grammar.
- The tree shapes from the last round: `ProviderTreeStore`, `ProviderTreeExpansion`, `ProviderItemController`, and
  the split host-side dispatch modules.
- `main-services.ts` as one table, `PageRecovery` as its own class, and theme rules in `default-themes.ts`.

## Appendix: all findings

| ID | Priority | Effort | Title |
|---|---|---|---|
| [CAT-1](refactoring-2026-12/01-board-catalogs.md) | P1 | M | The owning catalog source of an installed board is re-derived about 30 times |
| [CAT-2](refactoring-2026-12/01-board-catalogs.md) | P1 | L | Install and version routing (Git vs ZIP) has six entry points with diverging rules |
| [CAT-3](refactoring-2026-12/01-board-catalogs.md) | P1 | M | Main-process Git plumbing helpers are copied in every catalog service |
| [CAT-4](refactoring-2026-12/01-board-catalogs.md) | P2 | M | Push, Release and Publish each own a copy of the remote-update loop |
| [CAT-5](refactoring-2026-12/01-board-catalogs.md) | P2 | S | The private board index is built three different ways |
| [CAT-6](refactoring-2026-12/01-board-catalogs.md) | P2 | S | Error codes and their messages are re-spelled in main and renderer |
| [CAT-7](refactoring-2026-12/01-board-catalogs.md) | P2 | S | Installed-entry equality, Git-field checks and post-change refresh are spelled per module |
| [CAT-8](refactoring-2026-12/01-board-catalogs.md) | P2 | S | Board Info source view and facade re-derive model state |
| [CAT-9](refactoring-2026-12/01-board-catalogs.md) | P2 | M | Catalog source management lives in a settings view-model with its own mirror |
| [CAT-10](refactoring-2026-12/01-board-catalogs.md) | P2 | M | `CatalogService` source lifecycle is five maps, three queues and per-method guard subsets |
| [CAT-11](refactoring-2026-12/01-board-catalogs.md) | P3 | S | The refresh flow re-validates release manifests with its own copy of the rules |
| [CAT-12](refactoring-2026-12/01-board-catalogs.md) | P3 | S | Dead code and small duplicated rules |
| [TREE-1](refactoring-2026-12/02-tree-providers.md) | P1 | M | Tree action policy is re-derived per call site from `type === "file"` and `sourceKind === "board"` |
| [TREE-2](refactoring-2026-12/02-tree-providers.md) | P2 | M | Href and path identity split again; path joining is spelled six ways |
| [TREE-3](refactoring-2026-12/02-tree-providers.md) | P1 | S | Board acceptance and owned-href rules are re-implemented outside the registries |
| [TREE-4](refactoring-2026-12/02-tree-providers.md) | P1 | M | The provider wire has no typed client; one result is validated three times |
| [TREE-5](refactoring-2026-12/02-tree-providers.md) | P2 | S | Live-selection verification and the owned-source dance are copied three times |
| [TREE-6](refactoring-2026-12/02-tree-providers.md) | P2 | M | Drop execution is written twice, and one copy lives in a view |
| [TREE-7](refactoring-2026-12/02-tree-providers.md) | P2 | M | Three write-session state machines, two of them polling |
| [TREE-8](refactoring-2026-12/02-tree-providers.md) | P2 | M | `TreeTransfer` is three phases in one method; `copyFile` mixes four jobs |
| [TREE-9](refactoring-2026-12/02-tree-providers.md) | P2 | S | Board owner-change tracking is written three times with three timing rules |
| [TREE-10](refactoring-2026-12/02-tree-providers.md) | P2 | S | `provider-dispatch.ts` grew; status subscriptions were not extracted like watches |
| [TREE-11](refactoring-2026-12/02-tree-providers.md) | P2 | S | Conflict handling has four spellings and two user models |
| [TREE-12](refactoring-2026-12/02-tree-providers.md) | P3 | S | Small duplicates and an import-direction edge |
| [BRT-1](refactoring-2026-12/03-board-runtime.md) | P1 | M | Board resource teardown is threaded as callbacks, with two undeclared lifetimes |
| [BRT-2](refactoring-2026-12/03-board-runtime.md) | P2 | M | "boardId", "ownerId" and "pageId" mean different things in different board-host APIs |
| [BRT-3](refactoring-2026-12/03-board-runtime.md) | P2 | M | `TerminalService` copies `AudioService`'s main-owned channel backend instead of sharing it |
| [BRT-4](refactoring-2026-12/03-board-runtime.md) | P2 | M | Per-session browser-session state lives in three maps, and the window-owned session API has no caller |
| [BRT-5](refactoring-2026-12/03-board-runtime.md) | P2 | S | Window choice and reveal rules are re-derived outside `openWindows` |
| [BRT-6](refactoring-2026-12/03-board-runtime.md) | P3 | S | The generic page move now lives in `board-host` |
| [BRT-7](refactoring-2026-12/03-board-runtime.md) | P2 | S | Board env vars in services: method-name special cases and validation in three places |
| [BRT-8](refactoring-2026-12/03-board-runtime.md) | P3 | S | "Is this open resumable" is decided in two backends |
| [BRT-9](refactoring-2026-12/03-board-runtime.md) | P3 | M | The terminal host session is a 288-line closure with two teardown paths |
| [BRT-10](refactoring-2026-12/03-board-runtime.md) | P3 | S | Small duplicated predicates in the new code |
| [BRW-1](refactoring-2026-12/04-browser.md) | P1 | M | Main-process page policy is keyed by guest-registry membership, so popups and unregistered guests fall through |
| [BRW-2](refactoring-2026-12/04-browser.md) | P1 | L | `BrowserSiteExtensionController` is a god class again (821 lines, saved/temporary branching inline) |
| [BRW-3](refactoring-2026-12/04-browser.md) | P2 | M | The site-runtime contract is spelled in about eight host files and reached by three call paths |
| [BRW-4](refactoring-2026-12/04-browser.md) | P2 | M | Tab and editor teardown are hand-kept lists again, with duplicate and diverging steps |
| [BRW-5](refactoring-2026-12/04-browser.md) | P2 | M | Test-runner page-environment collaborators sit in the editor folder, serve only the facade, and each spells its own guard |
| [BRW-6](refactoring-2026-12/04-browser.md) | P2 | S | The Windows and Linux file-access policies duplicate the containment engine |
| [BRW-7](refactoring-2026-12/04-browser.md) | P2 | S | Small security rules are re-derived in main: "is this session routed" and "which origin to name" |
| [BRW-8](refactoring-2026-12/04-browser.md) | P2 | S | Unseen-mode visibility is relayed main → renderer → guest, and the renderer holds frame state |
| [BRW-9](refactoring-2026-12/04-browser.md) | P3 | S | Guest-message routing is split between the view and the model |
| [BRW-10](refactoring-2026-12/04-browser.md) | P3 | M | `BrowserEditor` still holds address resolution, search engines and nav history |
| [BRW-11](refactoring-2026-12/04-browser.md) | P3 | S | Minor duplicates in main |
| [AUT-1](refactoring-2026-12/05-automation-test-runner.md) | P1 | M | Locator target selection is re-derived in each page snippet, with different rules |
| [AUT-2](refactoring-2026-12/05-automation-test-runner.md) | P2 | M (snippet library) / L (typed page engine) | Page-side snippets are copied instead of shared, and the locator grammar lives in three forms |
| [AUT-3](refactoring-2026-12/05-automation-test-runner.md) | P2 | M | `cdp/` test features re-derive shared primitives and restore state on every command |
| [AUT-4](refactoring-2026-12/05-automation-test-runner.md) | P2 | S | The renderer's per-route input state is spread over three module maps with no common release |
| [AUT-5](refactoring-2026-12/05-automation-test-runner.md) | P1 | M | Browser test-run state has no owner, so the runner hard-codes the reset list |
| [AUT-6](refactoring-2026-12/05-automation-test-runner.md) | P1 | M | The sensitive-member list (redaction) is kept twice as path regexes |
| [AUT-7](refactoring-2026-12/05-automation-test-runner.md) | P2 | M | The runner's MCP client parses agent-facing prose and error text |
| [AUT-8](refactoring-2026-12/05-automation-test-runner.md) | P2 | M | Run, attempt and hook plumbing is threaded by hand and repeated |
| [AUT-9](refactoring-2026-12/05-automation-test-runner.md) | P2 | S | `runner.ts` mixes orchestration, attached-session teardown and human reporting |
| [AUT-10](refactoring-2026-12/05-automation-test-runner.md) | P2 | S | Timeout rules are magic numbers spread across layers |
| [AUT-11](refactoring-2026-12/05-automation-test-runner.md) | P2 | M | Test-mode wiring: options parsed three times, protocol spelled in several places, one service with two jobs |
| [AUT-12](refactoring-2026-12/05-automation-test-runner.md) | P3 | S | Automation operations branch on host kind instead of asking the target |
| [SCR-1](refactoring-2026-12/06-scripting-ai-vision.md) | P1 | M | Call transport layers classify members by regex on the path string |
| [SCR-2](refactoring-2026-12/06-scripting-ai-vision.md) | P1 | M | The automation method set is declared three times and delegated three times |
| [SCR-3](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | M | `BrowserEditorFacade` grew to 809 lines; test powers added inline validation instead of collaborators |
| [SCR-4](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | M | Browser agent-access and test-power gates have no owner; agent sub-facades live in `editors/browser/` |
| [SCR-5](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | S | The remote `.app` proxy plumbing is copied between the browser and board facades |
| [SCR-6](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | S | The main-owned root names are spelled in five places |
| [SCR-7](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | S | "Is this a pending script result" has two definitions in four places |
| [SCR-8](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | M | `PageWrapper` reads a captured editor for some members and the live editor for others |
| [SCR-9](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | S | The board manifest script projection lists its fields four times |
| [SCR-10](refactoring-2026-12/06-scripting-ai-vision.md) | P2 | S | The describe-table check covers only part of the surface |
| [SCR-11](refactoring-2026-12/06-scripting-ai-vision.md) | P3 | S | Small items in the new code |
| [PLT-1](refactoring-2026-12/07-platform-shell.md) | P1 | M | Platform branching lives in feature code; there is no backend-per-concern shape |
| [PLT-2](refactoring-2026-12/07-platform-shell.md) | P1 | S | Two launch-input dispatch paths; the loading-window fix landed in only one |
| [PLT-3](refactoring-2026-12/07-platform-shell.md) | P2 | M | The feature table is read by consumers, not by backends; consumers re-derive its answers |
| [PLT-4](refactoring-2026-12/07-platform-shell.md) | P2 | S | Tray availability is split across four modules, and its IPC answer is wrong on Windows |
| [PLT-5](refactoring-2026-12/07-platform-shell.md) | P2 | M | `OpenWindow` and `OpenWindows` are regrowing; geometry policy and window wiring are spread out |
| [PLT-6](refactoring-2026-12/07-platform-shell.md) | P2 | S | "Reveal a window" is written four times; two copies bypass `OpenWindow.focus` |
| [PLT-7](refactoring-2026-12/07-platform-shell.md) | P2 | M | External-tool executables (Tor, VLC, terminal) re-derive their platform rule in four layers |
| [PLT-8](refactoring-2026-12/07-platform-shell.md) | P2 | S | The clipboard persistence split is a 12-callback bag, not the store last round asked for |
| [PLT-9](refactoring-2026-12/07-platform-shell.md) | P3 | S | The startup gate has four owners and placeholders have two retry paths |
| [PLT-10](refactoring-2026-12/07-platform-shell.md) | P3 | S | Linux desktop-entry writing is duplicated in small ways |
