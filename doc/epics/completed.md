## EPIC-293 — Persephone moves to persephone-ui-kit

Completed 2027-01-01. Persephone's own UIKit is gone: its UI is drawn with [persephone-ui-kit](https://github.com/andriy-viyatyk/persephone-ui-kit), general libraries of their own in a git submodule (`ui-kit/`), built from their source. What Persephone adds is in
`src/renderer/view/` and `src/renderer/controls/`. New for the user: a new look, grid filters with conditions, ranges and periods, a list of columns, zoom buttons for pictures, search in Markdown by phrase, more keys, and dialogs with the main button first. The
package `av-grid`, the Storybook editor and 28 unused theme colours are gone. Reviewed twice, documents, guides and 17 languages brought up to date. The packaged program passed 536 of 549 chosen UI tests; the others are explained and, but for an older race, corrected. The full suite has not run on
a production build. All by Claude with Opus agents. [Epic doc](EPIC-293.md).

- [x] US-2679: the submodule, with the button and the icon button.
- [x] US-2680: the Storybook editor is dropped; the kit has a storybook.
- [x] US-2681: small controls.
- [x] US-2682: what lies above the page: popover, menu, tooltip, dialog, notification, progress, split button.
- [x] US-2683: lists, and the fields with a list.
- [x] US-2684: the frame: panels, toolbars, splitters, tabs of the browser page.
- [x] US-2685: tree and Explorer.
- [x] US-2686: data grid.
- [x] US-2687: Markdown, search, minimap and image viewport.
- [x] US-2688: clean-up; `uikit/` is `view/` and `controls/`.
- [x] US-2698: developer documents.
- [x] US-2699: user guides and What's New.
- [x] US-2700: translations.
- [x] US-2701: second review and its repairs.
- [x] US-2702: production build, tried with 549 UI tests.

## EPIC-294 — Fixes after the review of the move to persephone-ui-kit

Completed 2027-01-01. The repairs of the [review of 2026-12-31](../reviews/ui-kit-review-2026-12-31.md): 63 bugs in Persephone and in the kit, two of them High, and the names of the kit's API before boards get copies of it. Found with it, and older than the move: after a switch of the editor the
last edits were lost when the window ended without closing. Two full runs of the UI tests on Windows (1901 and 1934 passed); all failures were repaired. Bridge 1.92.0: the last messages of a channel that the other side has closed reach a late listener. [Epic doc](EPIC-294.md).

- [x] US-2689: nothing is written by mistake.
- [x] US-2690: kit: "given" is not "changed".
- [x] US-2691: kit: lists and trees.
- [x] US-2692: layers: popovers, dialogs, progress.
- [x] US-2693: grid, filters and dates.
- [x] US-2694: content pages.
- [x] US-2695: trees, settings and texts of Persephone.
- [x] US-2696: the kit's API, before boards get it.
- [x] US-2697: UI tests after the move, two full runs.

## EPIC-292 — Help and structure (ai-vision review)

Completed 2026-12-26. Epic D, the last one, of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): S1, S2, D1, D2, D5 and D6. The members of a browser page are listed in groups in the order of the work; boards and
`window.screen` share the groups read, act and wait. `waitForSelector`, `wait` and `exists` are no longer listed and still work. Navigation members explain `waitUntil`, the result and `tabId` in their own help. Lint fails on a type name or an option name that
the help of a member does not explain, over all 1,044 member rows. `editors["browser-view"].$help` explains a browser page before one is open. The browser guide starts with open, snapshot, act, wait; video and test tools have their own pages. Comprehension
questions with Haiku and Sonnet, one run each: 11 of 12 right before, 12 of 12 after, with 71 and 88 % fewer characters read when no page is open. Bridge unchanged, no new messages. Epic, plan review, scoring and checks by Opus 5.6; plans, code, tests,
review and documents by Sonnet 5.6. New and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-292.md).

- [x] US-2669: browser members in groups, duplicates unlisted, options in the member's help.
- [x] US-2670: every type name and option in a member line is explained.
- [x] US-2671: the browser guide starts with the work.
- [x] US-2672: read the help of a browser page before one is open.

## EPIC-291 — Shorter and more useful answers (ai-vision review)

Completed 2026-12-26. Epic C of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): M2 to M6, B6.7, H2, H3, S3 and D4. A method of `pages` that opens a page returns it, and the page list shows host and path of a browser page,
but nothing of the user's private pages. `ui.notify` over `call` returns `{ key, runId }` at once. A value of the wrong type is refused with the member and both types, and no error keeps Electron's IPC framing. `$help` and `$describe` are answered below a
refused node from static text only; `window.screen` is allowed beside a private page of the agent and refused beside one of the user, and a board screenshot is refused under a private popover, dialog or toast of the user. Events about a changed model go to
the sessions that have read it. The first read of `guides` is 3,144 characters instead of 22,394; `guides.tree()` lists all pages. A pinned provider has no `providers`, and every printed capability path can be used. Bridge unchanged, no new messages. Epic,
plan review and checks by Opus 5.6; plans, code, tests, review and documents by Sonnet 5.6. New and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-291.md).

- [x] US-2665: page openers return the page, the page list tells pages apart.
- [x] US-2666: a toast does not block, and errors in plain words.
- [x] US-2667: help is never refused, and events reach the sessions that need them.
- [x] US-2668: a short value for guides, and capability paths that end.

## EPIC-290 — Frames, shadow DOM, locators (ai-vision review)

Completed 2026-12-26. Epic B of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): B4, B6.1 to B6.6, B6.8 and D3. A snapshot prints the content of every frame below its own line, also nested, and names a frame that
it cannot read; frame numbers stay the same while a frame lives. Selectors enter open shadow roots, and the step `frame=` addresses content in same-origin, cross-origin, cross-site and nested frames in every member that takes a selector. Points in
a frame are right with borders, padding, scrolling, scaling, rotation and zoom, for refs too; an overlay over a frame and a lost click in a frame are reported. `select` takes labels, a bare ref is explained at once, `css=` is known, snapshot `root`
and `waitFor` take every locator form, one URL rule (exact, glob, `/path`, regex) serves `waitForResponse`, `waitForURL` and `route`, and `evaluate` takes top-level `await`. Bridge unchanged, no new messages. Epic, plan review and checks by
Opus 5.6; plans, code, tests, review and documents by Sonnet 5.6. New and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-290.md).

- [x] US-2661: a snapshot shows the content of every frame.
- [x] US-2662: selectors enter open shadow roots.
- [x] US-2663: address content in a frame by selector.
- [x] US-2664: select by label, one URL pattern, `await` in evaluate.

## EPIC-289 — A success is a success (ai-vision review)

Completed 2026-12-26. Epic A of the [ai-vision review of 2026-12-26](../reviews/ai-vision-review-2026-12-26.md): B1, B2, B3, B5, B6.9 and M1. An operation on a page, inner tab or board that is not visible has it drawn behind the visible page,
so input, a wheel, a screenshot and a `role=` read answer in about 0.1 s instead of 9 s or never; the user keeps the page and the focus, and keys no longer go to the page in which the user types. A click that the page never received is an error.
`navigateAndWait`, `back`, `forward` and `reload` answer for their own navigation; `networkidle` ends on a page with a cross-site iframe. Under the dialog policy `manual` a call that opens a dialog returns at once with the dialog and
a `runId`. A misspelled option gives a warning; its names are checked against the `.d.ts` files by typecheck and lint. Bridge unchanged, no new messages. Epic, plan review and checks by Opus 5.6; plans, code, tests, review and documents by
Sonnet 5.6. New and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-289.md).

- [x] US-2657: trusted input on a page that is not visible.
- [x] US-2658: a navigation wait follows its own navigation.
- [x] US-2659: a page dialog ends the waiting call.
- [x] US-2660: unknown options give a warning.

## EPIC-288 — File encryption with its own salt (code review round two)

Completed 2026-12-25. Roadmap item 2.3, the last one, of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): UI2-B5, decision D4. New encryptions are `ENC-v002`: a random salt and IV for each one, 600,000 PBKDF2 rounds
instead of 100,000, and an authenticated prefix. Every `ENC-v001` text stays readable (proven with texts that the old code wrote) and changes format at its next save, never by opening or unlocking. A wrong password, a damaged text and a text
of a newer Persephone each say so. 5.0.25 and earlier show a new file as locked and cannot open it; the guide explains both formats. An unlock takes about 50 ms longer. Bridge unchanged, three new messages in all 17 packs. Epic, plan review and
checks by Opus 5.6; plan, code, tests, review and documents by Sonnet 5.6. New and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-288.md).

- [x] US-2654: encryption format `ENC-v002`.

## EPIC-287 — A shorter UI test run (code review round two)

Completed 2026-12-25. Roadmap item 2.2 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): AUT2-1 to AUT2-3 with AUT-10, AUT-11 and the tests that accept two behaviors. `npm run test:ui -- --workers 2` runs
modules in two test apps, each with its own profile, ports, fixture servers and Git route; a file that uses what the whole computer shares (`export const alone`) runs alone, discovery finds a missing mark, and low memory lowers the
number of workers. `--open` starts the same test instance as every other run. Tests say `ctx.expect.rejects(fn, { message, code })`, also in the test runner for users; shared steps have one owner and lint refuses a second copy. 128
modules became 102. The built-in Git on Windows is started without its wrapper, so publishing and releasing take about a fifth less time. 1,792 tests before, 1,796 after: 1 removed, 1 merged, 6 new. 327 tests with all catalog
modules took 43.5 minutes with two workers; a full run is estimated at 85 to 100 minutes and has not run on this code. Bridge unchanged, no new messages. Epic, plan review and checks by Opus 5.6; plans, code, review and documents by
Sonnet 5.6. [Epic doc](EPIC-287.md).

- [x] US-2648: one way to start a test app.
- [x] US-2649: run modules at the same time.
- [x] US-2650: `ctx.expect.rejects` and test host leftovers.
- [x] US-2651: shared test helpers.
- [x] US-2652: merge small modules.
- [x] US-2653: catalog modules, each rule once.

## EPIC-286 — Documents for agents (code review round two)

Completed 2026-12-25. Roadmap item 2.1 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): NAV2-1, NAV2-3, NAV2-4, NAT-7 and BRD-5. The five big architecture pages are routers now, with 40 pages
behind them; `content-pipeline.md`, `capabilities.md` and `model-view-pattern.md` gave their second subject to a page of its own. A script accounts for every old line, and about 250 wrong statements were corrected from
the source. Lint limits each architecture and standards page to 40,000 bytes and fails for a name that the source does not have; a file is described only in the key-files pages. Five new recipes (shortcut, status bar
or toolbar item, event to boards, member of `pages` or `page`, URL scheme) were tried by fresh agents. Mneme's README, agent guide and tool texts describe how it works now, and its unused code is gone. A new blank board
uses the `.p-*` styles, its own `style.css` and an `executeNode` example. Bridge unchanged, no new messages. Epic, plan review and checks by Opus 5.6; plans, text, code and review by Sonnet 5.6. New and rewritten UI
tests run by name; the full suite has not run on this code. [Epic doc](EPIC-286.md).

- [x] US-2639: page limit, name check, one place for key files.
- [x] US-2640: five more recipes.
- [x] US-2641: split `browser-editor.md`.
- [x] US-2642: split `scripting.md`.
- [x] US-2643: split `editors.md`.
- [x] US-2644: split `pages-architecture.md` and `secondary-views.md`.
- [x] US-2645: split `content-pipeline.md`, `capabilities.md`, `model-view-pattern.md`.
- [x] US-2646: Mneme, one current story.
- [x] US-2647: the blank board template follows the guide.

## EPIC-285 — Snip tool and launcher (code review round two)

Completed 2026-12-25. Roadmap item 1.12 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): NAT-4 and NAT-5 with NAT-B21 to B24, B26 and B28 to B31. The launcher sends the arguments as typed
and its folder, main alone decides what they mean and answers; relative names on a share and `file:` addresses open, an old app gets the arguments through `persephone.exe`. One runner starts every one-shot command
of the native helper, with a limit and an honest result; a snip that is cancelled or fails brings the windows back, a failure is shown, and the picture holds exactly the marked area. A `mneme://` link is encoded and
decoded in one module, so every document name opens, and old links keep working. Mneme answers large searches, indexes a second save in the same second without a new index, listens only on loopback and says why it did
not start, and ends with Persephone (proven on Windows only). Bridge unchanged, no new messages. Epic, plan review and checks by Opus 5.6; plans, code, review and documents by Sonnet 5.6. New UI tests run by name; the
full suite has not run on this code. [Epic doc](EPIC-285.md).

- [x] US-2634: the launcher sends the arguments, main resolves them.
- [x] US-2635: one runner for the native helper; the snip always ends.
- [x] US-2636: one form of the `mneme://` address.
- [x] US-2637: Mneme search limits and quick saves.
- [x] US-2638: Mneme ends with Persephone and listens only on loopback.

## EPIC-284 — Scripts and automation (code review round two)

Completed 2026-12-25. Roadmap item 1.11 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): SCR2-1, SCR2-3 and AUT2-4 with SCR2-B2, B3, B5, B6, the rest of B7, and AUT2-B1 to B3 and
B5 to B9. Scripts have the members that agents see (`highlight`, `elements`, `page.panels.explorer`), agent and board scripts are refused them on private pages, and lint compares descriptor, class and `.d.ts`.
The Log View compares text: lines of other programs are shown, a broken line hides nothing, no old entry is written over a newer line. A script has one `console` from the start; `BigInt`, `Map` and `Set`
survive in results; workers read proxied values. MCP Inspector follows the argument schema, and MCP off and on ends with the last wish. Keys go to the frame that was named or has the focus, app shortcuts stay
with the page, and typing waits for a read-only field and then says so. Waits include their arming and end at their own timeout. A crash of a tested app is named at once, saved failures leave the list only when they
passed or are gone, and tests use no Git settings of the user. Bridge unchanged, no new messages. Epic, plan review and checks by Opus 5.6; plans, code, review and documents by Sonnet 5.6. New and rewritten UI
tests run by name; the full suite has not run on this code. [Epic doc](EPIC-284.md).

- [x] US-2627: scripts get the members of the `call` tree.
- [x] US-2628: the Log View keeps every line.
- [x] US-2629: script console, results and workers.
- [x] US-2630: MCP Inspector arguments, MCP server restart.
- [x] US-2631: keys and typing reach the named element.
- [x] US-2632: waits end when they should.
- [x] US-2633: test runs say what happened.

## EPIC-283 — Keyboard, dropdowns, popovers (code review round two)

Completed 2026-12-25. Roadmap item 1.10 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): UI2-1 and UI2-2 with UI2-B1 to B4 and B6 to B19. One stack knows every open
dialog, menu, popover and the Menu Bar (`focus-restore.ts`): closing gives the caret back to where the user was typing, one Escape closes the innermost surface, and a held key stops with what it
closed. `MenuToggle` makes a second click close a menu. `Select` and `MultiSelect` share `DropdownFieldView`: a list opens by click, typing or keys and not by focus, and the highlight is always a
row that can be chosen; `Autocomplete` is deleted. Long dialogs scroll between a fixed title and fixed buttons, a dialog whose view fails is reported and removed, Cancel works during a rename.
Checkboxes work with the keyboard, buttons show a focus ring, pasted text can be undone. The newest error is always drawn, fitted images and the Markdown minimap follow their page, Open Tabs marks the
active page at once. Bridge 1.91.0 (disabled select options). Two messages in every pack. Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New
and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-283.md).

- [x] US-2621: popovers, menus and the Menu Bar share one owner of open surfaces.
- [x] US-2622: one dropdown field; `Autocomplete` is deleted.
- [x] US-2623: dialogs stay usable: size, focus, failure, Cancel.
- [x] US-2624: checkbox, buttons and text fields with the keyboard.
- [x] US-2625: toasts, images and the Markdown minimap.
- [x] US-2626: the lists of the Menu Bar stay current.

## EPIC-282 — Catalogs (code review round two)

Completed 2026-12-25. Roadmap item 1.9 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): CAT2-2 and CAT2-4 with CAT2-B1 to B5, B7 to B9, B11 to B16 and the board
side of CAT2-B10. Main owns the list of registered toolsets (`ToolsetTrustService`), checks it in the message that starts a tool, and unregistering stops running tools in every window. The
files of a catalog item change in one place (`CatalogCheckoutService.materialize`): download and dry run first, then a short offline step that is taken back file by file. Downloads end after
180 s without data instead of a total time, can be cancelled, and leave no Git process; a lock file is removed only when it is provably left over. A release shows the tracked changes it
sends and keeps executable marks; Push and Release link the right commit, on every branch and from a disabled repository. Git follows junctions inside an item, so the app refuses them; an
item behind a linked folder or mapped drive works, and an item that moved in its repository gets updates. Uninstall of a board that was published in place keeps the folder, and interrupted
installs, switches and version swaps are repaired. A bad repository entry costs only itself. 31 messages in every pack; the bridge did not change. Epic, plan review and checks by
Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and rewritten UI tests run by name; the full suite has not run on this code. [Epic doc](EPIC-282.md).

- [x] US-2614: main owns the list of registered toolsets.
- [x] US-2615: a catalog checkout prepares, then applies.
- [x] US-2616: a release shows what it sends and keeps the executable mark.
- [x] US-2617: push and release end in one consistent state.
- [x] US-2618: items behind links, and items moved in their repository.
- [x] US-2619: board uninstall keeps an author's folder; interrupted board installs.
- [x] US-2620: a bad repository entry costs only itself.

## EPIC-281 — REST Client and Excalidraw (code review round two)

Completed 2026-12-24. Roadmap item 1.8 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): the views of BRD-2, BRD-3, BRD-4 and BRD-6 with BRD-B6 to B8 and B10 to B15,
and what EPIC-272 left. `src/shared/http-command/` is the one reader and writer of cURL (bash, cmd, PowerShell) and fetch commands for the app and, bundled and checked in `npm run lint`, for
the board; what a command cannot carry is refused with a reason, and a link that needs a local file sends nothing. The REST Client builds its views once and changes them in place, and every edit
carries the id of its request. A response is text or binary by its type or bytes, and each can be saved as received. The Excalidraw board is split into modules with texts in 18 languages; a drawing
that cannot be read is shown with its reason and never written, one that was only opened stays unmodified, and the background counts as a change. One new app message in every pack; the bridge did not
change. Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and rewritten UI tests run by name, all passed; the full suite has not run on
this code. [Epic doc](EPIC-281.md).

- [x] US-2609: cURL and fetch commands have one owner.
- [x] US-2610: REST Client views update in place.
- [x] US-2611: responses are text or binary by what they are.
- [x] US-2612: the Excalidraw board in modules.
- [x] US-2613: a drawing changes only when the user changes it.

## EPIC-280 — Terminal, capture, file watching (code review round two)

Completed 2026-12-24. Roadmap item 1.7 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): PLAT2-1 with PLAT2-B1, B2 and B4 to B9, MAIN2-1 and MAIN2-2 with MAIN2-B1, B2 and
B7 to B10, and BRD-B16 to B20. One class decides whether a pty runs (`PtyFlow`), and output never ends a shell. Shell integration leaves prompt, `$?`, exit codes, Enter key, history and execution
policy alone. The Terminal board writes through one queue, and a resumed screen ends with the last prompt marker. Window sizes and check times live in `AppStateStore` (`appState.json`, imported
once from the untouched `config.json`); `electron-store` is gone. The path-watch service brings lost watches back by itself (`PathWatchRecovery`, `probePath`: deleted is not unreachable), without a
check on a window's or main's thread. A crashed window loads again when it is shown, a lost microphone is reported and the recording kept, grants belong to the root a board was opened by, and a
slow service stop holds up nobody else. Three new messages in every pack; bridge 1.90.0. Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and
rewritten UI tests run one by one, all passed; the full suite has not run on this code. [Epic doc](EPIC-280.md).

- [x] US-2601: one place that decides whether the pty may run.
- [x] US-2602: shell integration leaves the user's shell alone.
- [x] US-2603: Terminal board: links, order of the exit message, `run` after a resume.
- [x] US-2604: window sizes and check times move to the durable store.
- [x] US-2605: the path-watch service owns recovery.
- [x] US-2606: crashed windows, browser registration, sidecar input; small items of main.
- [x] US-2607: a lost microphone is reported.
- [x] US-2608: board access and service leases; small items of the board platform.

## EPIC-279 — Board editor (code review round two)

Completed 2026-12-24. Roadmap item 1.6 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): BED-2, BED-3 and PLAT2-2 with BED-B2 to B5, B8 to B13, PLAT2-B3 and
BRD-B21, three findings of EPIC-271 and one of EPIC-278. `BoardContentFile` owns the path of a board page, and running frames learn of a move; the toolbar's values live in
`BoardFrameChrome`; what a board says while it loads waits for the connection, and a value that cannot be copied fails its own call. Several views of one board
share their edits by lines (`BoardContentFrames`, `merge-lines.ts`). A path on another computer is refused by its spelling before anything is contacted
(`namesAnotherComputer`, `mayContact`), a proxy that a board names is checked like a target, and an installed board gets routed content only after a question. A link of a
board finds a tab that shows it (`BoardCapabilityDispatcher`). Pages without a board keep the editor switch; a disabled bundled board offers Enable. Seven new messages in every pack;
bridge 1.83.0 to 1.89.0. Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and rewritten UI tests run one by one, all
passed; the full suite has not run on this code. [Epic doc](EPIC-279.md).

- [x] US-2592: one owner of a board page's document path.
- [x] US-2593: the toolbar's values live in `BoardFrameChrome`.
- [x] US-2594: what a board says while it loads is kept; shim fixes.
- [x] US-2595: frames of one board see each other's edits.
- [x] US-2596: no contact with another computer before the scope check.
- [x] US-2597: the page of a link handler is looked up.
- [x] US-2598: board pages that cannot show their board; bundled boards in Board properties.
- [x] US-2599: own content provider, proxy address, boards on routed pages.
- [x] US-2600: small items of the board area.

## EPIC-278 — Private pages and guests (code review round two)

Completed 2026-12-24. Roadmap item 1.5 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): BRW2-1 to BRW2-3 with BRW2-B4, B5 and B7 to B9, CORE2-5, SCR2-4
with SCR2-B4, decision D5, and what EPIC-271 left. What is taken out of a page carries one record, `SourceSession` (privacy and route), through every opener, the
page and its descriptor; routed content loads nothing directly (`mayLoadDirectly`), its links open on the same route, and a source that was opened through a
session is never fetched without one. `documentLeft` ends the state of a document; a crashed page says so. The end of a private session is announced once and
ends its downloads and handles; the user is asked before. Tor refuses protected media and notifications, Incognito asks (`web-permission-rules.ts` and a
permissions policy header). A missing profile, unread settings and a Tor that is not ready have no route. Dialogs, menus and notifications of a user's private
page are neutral for agents (`agent-visibility.ts`). Fourteen new messages and one changed in every pack; no bridge change. Epic, plan review and checks by Opus 5.6; plans, code,
review, documents and translations by Sonnet 5.6. New and rewritten UI tests run one by one, all passed; the full suite has not run on this code.
[Epic doc](EPIC-278.md).

- [x] US-2585: "session only" is applied where a page's editor is created.
- [x] US-2586: one record for what a page inherits: privacy and route.
- [x] US-2587: one "document left" signal per tab; crashed pages; the find bar.
- [x] US-2588: the end of a private session ends its downloads and handles.
- [x] US-2589: protected media and notifications in private pages.
- [x] US-2590: a missing profile and a missing Tor load nothing.
- [x] US-2591: dialogs and notifications know the page that raised them.

## EPIC-277 — Trees, links and Git views (code review round two)

Completed 2026-12-24. Roadmap item 1.4 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): EDT2-2 to EDT2-4 with EDT2-B3 to B12, and MAIN2-B3 to
B5. Delete, copy, cut and drag take only rows that are rendered, and the delete question names them; `TreeProviderViewModel` projects and publishes in
one place. A link to a folder is a folder with a mark (`isLink`), and deleting it never touches its target. A drop has one target path. In a link tree
only a category is a directory, in one normal form. Search rows stay outside reactive state, and an exclude name means whole folder names. The Git Diff
follows the repository (`GitRepoWatch`, `GitRepoInfo.commonDir`). Working-copy Git keeps five named connection variables of the user's environment
(`connection-environment.ts`), drops values that could start a file of the repository, and has a fixed output format. Folder view modes use
`WatchedDataFile` under a window lock. One new message in every pack; no bridge change. Epic, plan review and checks by Opus 5.6; plans, code, review and
documents by Sonnet 5.6. New and rewritten UI tests run one by one, all passed; the full suite has not run on this code. [Epic doc](EPIC-277.md).

- [x] US-2577: one projection of the tree; actions take only the rows that are shown.
- [x] US-2578: links to folders are shown as folders.
- [x] US-2579: one kind of target path for a drop.
- [x] US-2580: link collections: directories, categories, order, drag.
- [x] US-2581: file search: collapse results, exact exclusions.
- [x] US-2582: the Git Diff follows the repository.
- [x] US-2583: Git runs with the user's connection programs and a fixed output format.
- [x] US-2584: folder view modes are shared between windows.

## EPIC-276 — Grid keeps the text nobody touched (code review round two)

Completed 2026-12-24. Roadmap item 1.3 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): EDC2-1 with EDC2-B2, B3, B5, B6 and B7, and
EDC2-2 with EDC2-B8, EDC2-B4 and EDC2-B9. The Grid writes from the source text of the file: `serialize` reads the piece of each row again and keeps it
only when it gives the values of the live row (`source-text.ts`, `json-source.ts`, `csv-source.ts`), so one cell edit changes one place and nobody has to
report which rows were touched. One decision about the CSV delimiter (`csv-delimiter.ts`), shown on the toolbar; a chosen one is kept. Columns come from
every row, up to 1,000. `replaceMainEditor` and `installLoadedEditor` own "install the new editor after a wait". A web image uses its cached copy after a
restart; Markdown search keeps the current match. One new message in every pack; no bridge change. Epic, plan review and checks by Opus 5.6; plans, code,
review, documents and translations by Sonnet 5.6. New and rewritten UI tests run one by one, all passed; the full suite has not run on this code.
[Epic doc](EPIC-276.md).

- [x] US-2571: JSON and JSONL rows are written from their source text.
- [x] US-2572: CSV rows are written from their source text; one decision about the delimiter.
- [x] US-2573: columns of every row; a fast test for exact numbers.
- [x] US-2574: one owner for "install the new editor after a wait".
- [x] US-2575: a remote image page uses its cached copy after a restart.
- [x] US-2576: Markdown search keeps the current match.

## EPIC-275 — Documents and archives (code review round two)

Completed 2026-12-24. Roadmap item 1.2 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): CORE2-B2, B4, B6 to B9 and NAV2-B3, with
CORE2-2, CORE2-3 and the rest of CORE2-4. `archiveService.rewrite` is the only writer of an archive: one at a time per archive and across windows, a
complete new file renamed over the old one, or a refusal with the reason. An archive entry is a source (`ArchiveEntryProvider`) with the stored form
of the released versions. `SourceSync.loadError` says that a document was never read: every text editor and content board shows the reason and Retry,
and nothing is saved, drafted or read by a script as empty. `findArchiveSeparator` decides about `!` in names by looking at what exists. `file://`
links to a share open on a click only. Drafts wait at most 10 seconds; a remembered legacy encoding gives way to UTF-8. Thirteen new messages in
every pack; no bridge change. Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and
rewritten UI tests run one by one, all passed; the full suite has not run on this code. [Epic doc](EPIC-275.md).

- [x] US-2565: an archive entry is a source with one writer per archive.
- [x] US-2566: one rule for `!` in names.
- [x] US-2567: a failed load is a state of the document.
- [x] US-2568: `file://` links to a network share.
- [x] US-2569: drafts of text that never pauses; strict UTF-8 before a remembered codec.
- [x] US-2570: large files in a TypeScript project; options of a pasted cURL command.

## EPIC-274 — Mneme indexes in the background (code review round two)

Completed 2026-12-24. Roadmap item 1.1 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): NAT-B7 to B17 and NAT-B20, with NAT-3. Each
root has at most one indexing worker (`IndexJob`), which everything else only asks: it scans, so text search is current, and embeds in batches of 8
chunks between requests. A file operation is reported as done, with an index problem named beside it; a pass with problems repeats itself. Walks
start at the asked folder and skip what they cannot read; the watcher no longer walks the root. The model is checked once, loaded when it is there and
downloaded with limits (`ModelStore`, `LazyEmbedder`). Persephone has no 60 s limit for a reindex, checks a Mneme document with the new tool `stat`
before a save, and shows the reasons of failures. One new message in every pack; existing indexes stay valid. Epic, plan review and checks by Opus 5.6;
plans, code, review, documents and translations by Sonnet 5.6. New and rewritten UI tests run one by one, all passed; the full suite has not run on this
code. [Epic doc](EPIC-274.md).

- [x] US-2561: walks that start where they are asked and skip what they cannot read.
- [x] US-2562: one indexing worker per root.
- [x] US-2563: the model is checked once, loaded when it is there, downloaded with limits.
- [x] US-2564: reindex limit, status, `stat` and reasons in Persephone.

## EPIC-273 — Mneme keeps documents safe (code review round two)

Completed 2026-12-24. Roadmap item 0.4 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): NAT-B1 to B6, B18, B19, B25 and B27, with
NAT-1 and NAT-2; NAT-B8, B10 and B15 in part. `Roots` is the only owner of the root list, the indexes, the watchers and `[[roots]]` in `mneme.toml`: a bad
root has a state and a reason, and comes back by itself; a damaged index is moved aside and rebuilt. `DocumentStore` is the only owner of file changes:
one edit lock per root, `replace_file` (temporary file and rename), addresses that cannot name a whole root or leave it, UTF-8 only for `edit`, line
endings kept. The Mneme tree deletes to the Recycle Bin; the tools delete permanently and refuse a whole root. Three new messages in every pack. Epic,
plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and rewritten UI tests run one by one, all
passed; the full suite has not run on this code. [Epic doc](EPIC-273.md).

- [x] US-2558: one root registry with a state per root.
- [x] US-2559: one safe owner of file changes.
- [x] US-2560: the Mneme tree deletes to the Recycle Bin; root state in the UI.

## EPIC-272 — Bundled boards keep what the user typed (code review round two)

Completed 2026-12-24. Roadmap item 0.3 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): BRD-B1 to BRD-B5, BRD-B9 and BRD-B22, with
BRD-1 and the document half of BRD-2. The host asks a content board for its last edits (`persephone.host.onFlush`, `RemoteEdits`, at most 2 seconds)
before a save, close, reload, switch or move; `CollectionDocument` is the one owner of a REST collection, and the Requests panel only draws and sends
commands; `library-store.js` merges the shared Excalidraw library and writes it with the conditional `writeFile`; libraries install through
`persephone.fetch` with `network: "internet"`; a copied `cmd` command is quoted for curl and for `cmd.exe`. Bridge `1.81.0` and `1.82.0`; five new
messages in every pack of the REST Client. Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6.
New and rewritten UI tests run one by one, all passed; the full suite has not run on this code. [Epic doc](EPIC-272.md).

- [x] US-2554: content boards hand over their last edits.
- [x] US-2555: REST Client, one owner of the document.
- [x] US-2556: the Excalidraw library is shared, not overwritten.
- [x] US-2557: "Copy as cURL (cmd)" is safe to paste.

## EPIC-271 — Private pages stay private (code review round two)

Completed 2026-12-24. Roadmap item 0.2 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): BRW2-B1, BRW2-B2, BRW2-B3, BRW2-B6,
BRW2-B10, BED-B1, BED-B6 and AUT2-B4. DNS prefetch is off for every renderer, and a preload opts each document of a browser session out;
`content.open()` carries the board's network policy and the page's session, and refuses a pipe without a policy; `private-copy.ts` keeps copies from
private pages out of clipboard histories; Incognito pages take links of their own owner only; `emptySession` serves the end of a private session and
"clear data", which also removes the search history; a frame enters Cinema mode only with a notice through main; `tests/helpers/clipboard.mjs` keeps
the user's clipboard. Bridge `1.80.0`; no new messages. Epic, plan review and checks by Opus 5.6; plans, code, review and documents by Sonnet 5.6.
New UI tests run one by one, all passed; the full suite has not run on this code. [Epic doc](EPIC-271.md).

- [x] US-2547: pages cannot start name lookups outside their proxy.
- [x] US-2548: `content.open()` follows the rules of the board.
- [x] US-2549: copies from private pages are not recorded.
- [x] US-2550: an Incognito link opens only in a page of the same owner.
- [x] US-2551: clearing a browser profile clears everything it kept.
- [x] US-2552: Cinema mode starts only by the user's click.
- [x] US-2553: tests keep the user's clipboard private and whole.

## EPIC-270 — Files are not lost (code review round two)

Completed 2026-12-24. Roadmap item 0.1 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md): EDT2-B1, EDT2-B2, CORE2-B1, CORE2-B3,
CORE2-B5, EDC2-B1, NAV2-B1, NAV2-B2, CAT2-B6, CAT2-B10, SCR2-B1, MAIN2-B6, with EDT2-1, CORE2-1 and SCR2-2. `fs.removeDir` never follows a junction,
and a lint rule forbids recursive `rmSync`; `copy-files.ts` plans a copy or move before it runs; `TextFileIOModel.setSource` is the one writer of a
document's source; text that was not decoded exactly asks before a save; board settings are a `WatchedDataFile`; an install record knows whether
its folder was published in place; a failed recording is kept. No bridge change; 19 new or changed messages in every pack.
Epic, plan review and checks by Opus 5.6; plans, code, review, documents and translations by Sonnet 5.6. New and rewritten UI tests run one by one, all
passed; the full suite has not run on this code. [Epic doc](EPIC-270.md).

- [x] US-2538: permanent delete keeps what junctions point to.
- [x] US-2539: one owner for local copy and move.
- [x] US-2540: one place that changes the source of a text document.
- [x] US-2541: text that was not decoded exactly asks before a save.
- [x] US-2542: a column changed to "number" keeps every value.
- [x] US-2543: unread board settings and variables are not empty.
- [x] US-2544: board and catalog item folders are kept until they may go.
- [x] US-2545: the library script of the panel gets one owner.
- [x] US-2546: a recording survives a failed last step.

## EPIC-269 — Editor bugs the roadmap missed

Completed 2026-12-23. Nine bugs of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) that no epic had picked up (EDC-B6, B7, B10,
B15 to B17, EDT-B16, B20, B21). An image that cannot be read opens and never stops a session save; Compare mode writes disk changes through the
diff host, so only an edit of the user marks a file as modified; a board's page state follows the live editor id. Letter shortcuts and heading
anchors work for non-Latin scripts through `src/shared/shortcut-keys.ts` and a Unicode slug with a fallback to the old ones. Board text settings
keep what is typed, and failed profile actions and path fields show a message. No bridge change, no new translated text.
Epic, plan review and checks by Opus 5.6; plans, code, review and documents by Sonnet 5.6. 29 new UI tests, run one by one, all passed; the full
suite has not run on this code. [Epic doc](EPIC-269.md).

- [x] US-2531: images that cannot be read, or appear later.
- [x] US-2532: Compare mode sync and board page state.
- [x] US-2533: shortcuts and heading anchors for non-Latin scripts.
- [x] US-2534: settings fields, silent failures and the variables page.

## EPIC-268 — Folder moves

Completed 2026-12-23. Phase 4 and the last epic of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (BRW-8, CORE-10, MAIN-3, CAT-5).
`editors/browser/`, `renderer/api/` and `src/main/` have one folder per subsystem; 253 files moved with their names, and the production build stayed the
same except for comments that name paths. The repositories of every catalog kind now belong to `CatalogSourceService` in `src/main/catalog/`;
`BoardCatalogResults` in `src/main/board-catalog/` has the board half, and import zones keep the order Git, catalogs, boards. Names on disk are
unchanged. No bridge change, no new translated text, no behavior change for the user.
Planned and implemented by Opus 5.6 with a script; reviewed by Sonnet 5.6. Two existing UI tests ran on the production build, both passed; the full suite
has not run on this code. [Epic doc](EPIC-268.md).

- [x] US-2527: subfolders in `editors/browser/`.
- [x] US-2528: subfolders in `renderer/api/`.
- [x] US-2529: the root of `src/main/` grouped by subsystem.
- [x] US-2530: neutral catalog code in neutral places, `CatalogService` split.

## EPIC-267 — Documents for agents, import cycles and board trust

Completed 2026-12-23. Phase 3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (NAV-1 to 3, NAV-5, NAV-6, UI-3, PLAT-11, AUT-9,
EDC-5 guide half, CORE-4). `key-files.md` is a router over 23 area pages, `overview.md` went from 116 to 19 KB with its subsystems on their own pages,
the standards no longer teach React, and `how-to-add.md` has a checked recipe for the common requests. `agents-common.md` holds guardrails 13-17 and
the user's new UI test rule. The source has no runtime import cycle; lint checks that, and the documents. A board trust record belongs to the board
(`author` and `name`) and not only to its folder: a rename grants nothing, and another board at the path is asked about. No bridge change, no new
translated text.
Planned and implemented by Sonnet 5.6; plans and the code diff reviewed by Opus 5.6. Only the new and rewritten UI tests were run (user's rule): all
passed, on the production build; the full suite has not run on this code. [Epic doc](EPIC-267.md).

- [x] US-2509: board trust follows the board.
- [x] US-2520: no import cycles, checked in lint.
- [x] US-2521: key files by area, with a document check in lint.
- [x] US-2522: standards without React, and a dialog how-to.
- [x] US-2523: "Add X" recipes and a correct editor guide.
- [x] US-2524: a short overview, a boards page, the capability call path.
- [x] US-2525: agents-common trimmed, guardrails 13-17.
- [x] US-2526: one document per question about UI tests.

## EPIC-266 — Automation sessions and actions

Completed 2026-12-23. Roadmap item 2.7 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (AUT-1, AUT-5 and AUT-B5 to B19).
`ChildSessions` (`src/main/cdp/cdp-child-sessions.ts`) owns every attached frame session, so a snapshot no longer silences response waits and board
events. `actOn` (`action-pipeline.ts`) gives click, hover, check and element screenshots one wait; drags press where the source is after the page
scrolled. One key parser refuses unknown names, and held modifiers reach the mouse. A one-time delayed route no longer reaches the real server,
`waitForURL` applies `waitUntil`, and snapshots say that they show values (`values: false` hides them). Run reports keep their own words, and a second
`npm start` or a production build cannot destroy the running development build. No bridge change, no new translated text.
Planned and implemented by Sonnet 5.6; plans and the code diff reviewed by Opus 5.6. Only the new UI tests and three existing ones were run (user's
rule): all passed, 48 on the production build too; the full suite has not run on this code. [Epic doc](EPIC-266.md).

- [x] US-2514: one owner for attached frame sessions.
- [x] US-2515: one action pipeline: wait, act, confirm.
- [x] US-2516: keys: clear errors, and held keys that reach the mouse.
- [x] US-2517: delayed routes, URL waits and field values in snapshots.
- [x] US-2518: run reports that stay correct and complete.
- [x] US-2519: one guard for the running development build.

## EPIC-265 — Working-copy Git

Completed 2026-12-23. Roadmap item 2.6 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (MAIN-2, EDT-4, MAIN-B2 to B4, EDT-B11
and B12). `runWorkingCopy` (`src/main/git/git-runner.ts`) decides what a Git failure is, so a quiet hook or a pull conflict is no longer reported as
done. Status, history and commit files are read from NUL lists, and a failed read says so. Paths are literal, and a guard stops Reset from
destroying files that were not selected (`[ab].txt`, a folder or a junction at a file's place; found in this epic). `GitRepoModel` is the base of the
three Git models: loaded history stays when a file is saved. No bridge change; two new messages in 17 languages.
Planned and implemented by Sonnet 5.6; plans and the code diff reviewed by Opus 5.6. Only the new UI tests were run (user's rule): all passed, 15
of 16 on the production build too; the full suite has not run on this code. [Epic doc](EPIC-265.md).

- [x] US-2511: one runner for working-copy Git, and changes that hit only the named files.
- [x] US-2512: status, history and commit files from NUL lists.
- [x] US-2513: one base for the three Git models.

## EPIC-264 — Services and board platform

Completed 2026-12-23. Second half of roadmap item 2.5 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (PLAT-1, PLAT-2 and 21
bugs). `ModuleServiceProcess.scope` (on the new `ResourceScope`) holds what belongs to a board service process, and one end releases it whatever
ended the process. `CapabilityInvocation` is the one guard around a capability call; no check got weaker. A window reload ends its old board frames
and keeps busy boards and resumable sessions. A permission change keeps the remembered paths that its dialog showed. The clipboard history no
longer stores content marked "do not store". The Tor port setting takes effect, a search skips and counts what it cannot read, and cut-off
responses, dropped video requests and the last output of a shell are handled. No bridge change; two new messages in 17 languages.
Planned and implemented by Sonnet 5.6; plans and the code diff reviewed by Opus 5.6. Only the new and rewritten UI tests were run (user's rule):
all passed, on the production build too; the full suite has not run on this code. [Epic doc](EPIC-264.md).

- [x] US-2501: one owner for the end of a service process.
- [x] US-2502: `CapabilityInvocation`, one guard for every capability call.
- [x] US-2503: a window reload ends its old board frames.
- [x] US-2504: board files, storage, log, terminal output and provider calls.
- [x] US-2505: a permission change keeps what the user accepted.
- [x] US-2506: clipboard history stores only what it was told about.
- [x] US-2507: video server lifetime and cut-off responses.
- [x] US-2508: search over unreadable files, `.asar` changes, Tor port.
- [x] US-2510: board variables with names that every object has (found and fixed in this epic).

## EPIC-263 — App lifecycle and page moves

Completed 2026-12-23. First half of roadmap item 2.5 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (MAIN-1, MAIN-6, CORE-8).
`AppLifecycle` (`src/main/app-lifecycle.ts`) owns start, quit and the one disposal run: a launch before the window list is read is held, a cancelled
quit leaves a working app, each disposer runs once and is awaited. `WindowReadiness` and `WindowClose` own the wait for a window and its close
handshake, so no wait is endless and a window that still saves is not destroyed. `PageTransfer` and `page-move.ts` move a page between windows with
exactly one owner at every moment, also over a crash. `PageLeave` lets the newest navigation of a page win. No bridge change, no new messages.
Planned and implemented by Sonnet 5.6; plans and the code diff reviewed by Opus 5.6. Only the new and rewritten UI tests were run (user's rule):
all passed; the full suite has not run on this code. [Epic doc](EPIC-263.md).

- [x] US-2495: `AppLifecycle`: startup gate, quit state, one disposal.
- [x] US-2496: waiting for a window, and closing one that still saves.
- [x] US-2497: `PageTransfer`: a page move that finishes or changes nothing.
- [x] US-2498: the newest navigation of a page wins.
- [x] US-2499: reload, named-profile launch and update check.
- [x] US-2500: file errors, library folder, and three dialog faults.

## EPIC-262 — Dialogs and focus

Completed 2026-12-23. Roadmap item 2.4 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (UI-1, UI-2, UI-4 and every open UI-B
bug). A disposed `VanillaView` leaves its parent's list by itself, so closed tabs leave the memory. `captureFocus` (`uikit/shared/focus-restore.ts`)
is the one owner of overlay focus: dialogs and menus capture and release, callers keep no copy. `DialogFrameView` owns the scaffolding, footer,
first focus, Escape and Enter of 17 dialogs and never picks an affirmative button by itself; the publish dialog keeps its own. `showDialog` settles
a dialog once and disposes its model. A tab drag between windows is one record in main, named by a random id. No bridge change, no new messages.
Planned and implemented by Sonnet 5.6; plans and the code diff reviewed by Opus 5.6. Only the 21 new UI tests and a few tests of the rewritten
dialogs were run (user's rule): all passed; the full suite has not run on this code. [Epic doc](EPIC-262.md).

- [x] US-2488: a disposed child leaves its parent by itself.
- [x] US-2489: one owner for overlay focus.
- [x] US-2490: `DialogFrameView`, the dialog lifecycle, and the question dialogs.
- [x] US-2491: the form and editor dialogs on the frame.
- [x] US-2492: tab strip: overlapping windows, scroll button, sessions button.
- [x] US-2493: tooltips, tags, dropdowns, row icons, toasts.

## EPIC-261 — Script runs

Completed 2026-12-23. Roadmap item 2.3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (SCR-1, SCR-2, SCR-3 and every open
SCR-B bug). `ui` is a property of the script's own context (`script-ui.ts`), so scripts can overlap and outlive their call. One compiler
(`src/shared/script-compiler.ts`, parser `acorn`, now a declared dependency) decides what a script returns in the renderer and in main; 189 script
runs were compared before and after. `PendingCallRegistry` keeps the result of every forwarded call that was slow or stopped at a dialog;
`script.result(runId)` reads it, more than once, for five minutes. Expired MCP sessions get 404, the MCP Inspector keeps a connection through a
warning, and workers end with their window. No bridge change, no new messages. Planned and implemented by Sonnet 5.6; plans and the code diff
reviewed by Opus 5.6. Only the 21 new UI tests were run (user's rule): all passed; the full suite has not run on this code.
[Epic doc](EPIC-261.md).

- [x] US-2483: `ui` belongs to the script's context.
- [x] US-2484: one script compiler.
- [x] US-2485: one registry for calls that outlive their request.
- [x] US-2486: MCP server and MCP Inspector bugs.
- [x] US-2487: small script-run bugs.

## EPIC-260 — Private browsing and guests

Completed 2026-12-23. Roadmap item 2.2 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (BRW-1, BRW-2, BRW-3, BRW-5, BRW-7,
every open BRW-B bug except B8, which does not exist on Electron 44.9.3). Main registers a guest once, when its `<webview>` attaches and before
its first request (`guest-registration.ts`; the identity travels in `webpreferences`). `private-session.ts` opens and ends Tor and Incognito
sessions with their page, window or renderer. `state.route` decides in the renderer what may load, and `will-attach-webview` refuses a browser
partition without a route; a session whose proxy cannot be applied sits on a dead proxy. The network log has two readers, `forHost` and
`forAgent`. `browser-partition.ts` owns partition strings and the permission-file key; strings and files are unchanged. No bridge change; 3 new
messages in all 17 packs. Planned and implemented by Sonnet 5.6; plans and the whole code diff reviewed by Opus 5.6. Only the new and changed UI
tests were run (user's rule): all passed; the full suite has not run on this code. [Epic doc](EPIC-260.md).

- [x] US-2477: a network log that knows its page.
- [x] US-2478: a guest is registered once, when it attaches.
- [x] US-2479: main owns the life of a private session.
- [x] US-2480: one fail-closed route state.
- [x] US-2481: one module for browser partitions and profile keys.
- [x] US-2482: popups that close, and small browser bugs.

## EPIC-259 — Catalog items

Completed 2026-12-23. Roadmap item 2.1 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (CAT-1, CAT-2, CAT-7 with NAV-4,
every open CAT-B bug) and CORE-B18. Main owns the install record of toolsets and site extensions (`CatalogInstallStore`, the same two files as
before, so nothing is migrated) and changes files and record in one lock (`CatalogInstallService`: install, update, revert, uninstall, detach).
The renderer has one `CatalogItemLifecycle` with a small policy per kind. Boards keep their own flow; their record knows the catalog path, and
files and record change as one step. No bridge change; 3 new and 2 removed messages in all 17 packs. Planned and implemented by Sonnet 5.6; plans and
the main-process and data-loss diffs reviewed by Opus 5.6. Only the 22 new UI tests were run (user's rule): all passed; the full suite has not
run on this code. [Epic doc](EPIC-259.md).

- [x] US-2472: main owns the install record and its transactions.
- [x] US-2473: one lifecycle class for toolsets and site extensions.
- [x] US-2474: the Release dialog releases, and a retry finds its own tag.
- [x] US-2475: board installs survive failures and a changed catalog.
- [x] US-2476: pasting an item onto itself through two trees never deletes it.

## EPIC-258 — Tree and link operations act on the right item

Completed 2026-12-23. Roadmap item 1.4 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) (EDT-2, EDT-3, EDT-6).
`provider.list()` returns real items only and throws when it cannot read; the folder page owns its `..` row (`parentRowFor`).
Link collections have their own operations by item (`TreeLinkCapability`, `policy.canDeleteItem`), with the data rules in
`LinkCollection` and the questions in `LinkEditor`. `LatestRequest` is the one "latest request wins" helper. Failed listings and
searches say so and can be retried. No bridge change; 3 new messages in all 17 packs. Planned and implemented by Sonnet 5.6; plans
and the whole diff reviewed by Opus 5.6. Only the 25 new and rewritten UI tests were run (user's rule): all passed; the full suite
has not run on this code. [Epic doc](EPIC-258.md).

- [x] US-2469: folder pages own their parent row; a late listing or Git revision never replaces a newer one.
- [x] US-2470: link actions change the chosen link; categories offer only what works; imports lose nothing.
- [x] US-2471: trees, folder pages and file search say when they failed; pasting in place says the items are there.

## EPIC-257 — Durable files

Completed 2026-12-22. Roadmap item 1.2 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md).
`src/shared/node/durable-file.ts` is the one atomic writer for main and renderer, with one rule for data files: missing gives
defaults, unreadable is kept as `<name>.<time>.bad` (newest 3) and reported once, locked is never overwritten. `JsonFileStore`,
board storage, the session file, drafts and the other data files use it; `WatchedDataFile` (settings, menu folders) merges
changes that are not saved yet with what other windows and programs wrote; `LockedList` guards the trust lists. A user's
document is still written in place, after its draft is on disk. During an editor switch the page keeps its document, and a file
whose editor cannot load it opens in the Text editor. No bridge change; 18 new messages in all 17 packs. Planned and
implemented by Sonnet 5.6; plans and the whole diff reviewed by Opus 5.6. Only the 18 new UI tests and the 5 "Failed switch"
tests were run (user's rule): all passed; the full suite has not run on this code. [Epic doc](EPIC-257.md).

- [x] US-2465: one atomic writer; main's stores keep what they cannot read, and board storage survives a crash.
- [x] US-2466: settings, side menu, open tabs and the renderer's other data files are durable; no lost setting change.
- [x] US-2467: Ctrl+S, the close question and the session work during an editor switch; a failed load opens as text.

## EPIC-256 — Grid write-back and editor switch that never lose data

Completed 2026-12-22. Roadmap item 1.3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). `transferHostInto`
is the one owner of moving a document between editors: it finishes or gives the document back, and the new editor loads it once.
Each grid format returns a `GridDocument` that knows how to write its own text back (duplicate and empty headers, extra fields,
line breaks, the JSON root shape, plain values, numbers a double cannot hold), and one `canWrite` gate refuses changes while the
text could not be read. No bridge change; one new message in all 17 packs. Planned and implemented by Sonnet 5.6; plans and the
whole diff reviewed by Opus 5.6. Only the 22 new UI tests were run (user's rule): all passed; the full suite has not run on this
code. [Epic doc](EPIC-256.md).

- [x] US-2462: a failed editor switch gives the document back; one switch loads it once.
- [x] US-2463: a cell edit changes that cell only; the Grid never writes over text it could not read.
- [x] US-2464: rows survive Compare mode; a waiting write never replaces newer text.

## EPIC-255 — Text document core: drafts, save and encryption that never lose text

Completed 2026-12-22. Roadmap item 1.1 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md) with CORE-B10
(decision D4) added. Three owners replace the cloned draft pipe, the unchecked async flows and the disk re-reads:
`EditorDraftStore` (UTF-8 drafts, atomic, encrypted or not at all, old drafts migrate), `document-state.ts` with
`TextFileEncryptionModel.transition` (lock, unlock and password changes work in memory; only a save writes), and `SourceSync`
(one queue per document, baseline and stamp, the question when the file changed on disk). Cache files moved from `fs.ts` to
`editor-cache.ts`. No bridge change; 25 new messages in all 17 packs. Planned and implemented by Sonnet 5.6; plans and the
whole diff reviewed line by line by Opus 5.6. UI tests, full suite stopped by the user's decision after 103 modules: 793
passed, 0 failed, 5 skipped; three small fixes and one new test came after it and were not run.
[Epic doc](EPIC-255.md).

- [x] US-2458: unsaved text survives restart, move and Duplicate for every encoding, archive entries and encrypted files.
- [x] US-2459: lock, unlock, Change Password and Make Unencrypted keep the text and write nothing before a save.
- [x] US-2460: a save or reload never replaces newer text; saving over a changed file asks; lossy encodings ask for UTF-8.

## EPIC-254 — A test runner that cannot pass by mistake, and seven quick bug fixes

Completed 2026-12-22. Roadmap items 0.4 and 0.6 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md),
plus one data-loss bug from the backlog. The test runner refuses promises and wrong types in `expect`, fails a test that
does not await a host call (`TestLifetime`), always keeps a file that cannot load, treats an empty selection as an error,
and records unreached tests in one place (`RunPlan.markNotRun`). Path links share one codec (`content/link-payload.ts`)
that keeps the bytes of every saved link. No bridge change and no new messages. Planned and implemented by Sonnet 5.6,
plans and code diffs reviewed by Opus 5.6. Final gate, the whole suite with `--with git,mneme` because the runner change
affects every area: 757 passed, 0 failed, 6 skipped. After the review edits: `tools/test-runner` and `core/smoke` 14
passed, 0 failed. [Epic doc](EPIC-254.md).

- [x] US-2450: assertions cannot pass by mistake; a host call without `await` fails the test.
- [x] US-2451: no test disappears from a run; zero selected tests is an error; aborted runs keep their rerun list.
- [x] US-2452: streamed text is decoded once; invalid JSON in an MCP request answers 400.
- [x] US-2453: script errors show their name and the line of the script.
- [x] US-2454: Git Tree, wiki, board and toolset links work for any path; saved links still open.
- [x] US-2455: `localhost:3000` and `myserver:8080` in the URL bar are addresses.
- [x] US-2456: a page dialog that was closed by anybody no longer blocks automation on the tab.
- [x] US-2457: an emptied CSV keeps its header line.

## EPIC-253 — Stop file loss in everyday actions, and make dialogs work from the keyboard

Completed 2026-12-22. Roadmap items 0.1 and 0.3 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md),
with UI-B2, EDT-1, EDC-1 and decision D3 added. Explorer deletes go to the Recycle Bin through one owner
(`src/main/file-trash.ts`), with a separate question before a permanent delete. A new name in a folder has one rule
(`resolveNewChild`), remembered Grid columns can never remove data (`GridColumnSettings`), and a file is replaced only by
a rename of the finished new one (`src/main/replace-file.ts`). Dialogs take the focus; a confirmation starts on the button
that changes nothing. No bridge change; 25 new messages, translated into all 17 packs. Planned and implemented by
Sonnet 5.6, plans and code diffs reviewed by Opus 5.6. Final gate, 14 areas with `--with git,mneme`: 515 passed, 2 failed,
4 skipped; one failure was a race in a clipboard test (fixed, green twice), the other depends on a visible desktop
(`core/unseen-mode`). After the last changes: `shell/dialogs`, `editors/folder`, `sidebar/explorer` and `tools/tools-hub`
46 passed, 0 failed. Follow-ups are in the backlog. [Epic doc](EPIC-253.md).

- [x] US-2444: dialogs take keyboard focus; one Enter rule; titles; no app shortcuts behind a modal.
- [x] US-2445: the `..` row of a folder page is never an item; no delete or rename outside the tree root.
- [x] US-2446: New File, New Folder and Rename refuse a taken or invalid name and keep the dialog open.
- [x] US-2447: Explorer deletes go to the Recycle Bin / Trash; permanent only after its own question.
- [x] US-2448: the Grid never drops columns; Edit Columns keeps values when keys are swapped, shifted or added.
- [x] US-2449: a failed download save keeps the old file and the download, with Save again.

## EPIC-252 — Privacy and security fixes from the 2026-12-21 review

Completed 2026-12-22. Roadmap item 0.2 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md), with CAT-B7
and BRW-B2 added. Each fix gives a rule one named owner: agent readers of the network log, `redirectHop`, the publish
exclusion and secret-path rules, the Markdown content origin, the Windows PATH-only program search, and the session-only
page flag (decision D5). The plans also found and fixed a third redirect follower with the same leak (`session-src`), a
folder holding only `.env` that was published by default, and Mermaid blocks as a second way to load local addresses.
`BOARD_BRIDGE_VERSION` 1.79.0; one new message, translated into all 17 packs. Planned and implemented by Sonnet 5.6,
plans and code diffs reviewed by Opus 5.6. Final gate, 15 areas with `--with git`: 552 passed, 2 failed, 7 skipped; one
failure was an outdated Settings test (fixed), the other depends on a visible desktop. After the review changes: 302
passed, 1 failed (a race in a new test, fixed and green four times), 2 skipped. Follow-ups are in the backlog.
[Epic doc](EPIC-252.md).

- [x] US-2438: private pages kept out of the agent-readable network log.
- [x] US-2439: `Authorization`, `Cookie` and `Proxy-Authorization` dropped on a redirect to another origin.
- [x] US-2440: one publish exclusion rule that ignores case; `.env*` is never published, for all three kinds.
- [x] US-2441: one content-origin policy for rendered Markdown; percent-escapes in URLs kept.
- [x] US-2442: executable lookup searches PATH only; every program Persephone chooses starts by absolute path.
- [x] US-2443: "session only" pages for content opened out of an Incognito or Tor page.

## EPIC-251 — Tools and site extensions from git catalogs

Completed 2026-12-13. Toolsets (Agent Tools) and site extensions now install, update, publish and release through the
same git catalog repositories as boards, with no promotion: their catalogs load on demand when Search opens. One
kind-neutral catalog engine serves all three kinds (separate catalog files, kind-prefixed tags `tools/<id>/v<semver>`
and `extensions/<id>/v<semver>`); boards keep the daily refresh. Tools & Editors has Search sub-tabs for Boards, Tools
and Site extensions and a Repositories tab that owns the source list. Publish adopts a local folder in place (a
main-owned adoption record authorizes it; trust and registration stay as they were) and one dialog view serves Board
Info, toolsets and site extensions. In-app guide `catalog-repositories`; 73 messages translated into all 17 packs.
Planned, reviewed and implemented by Codex (Luna), plans reviewed and UI gates run and fixed by Claude; the publish gate
also fixed three pre-existing Board Info dialog bugs (stuck "Working…", ignored input, one-shot dialog). Final gate
`boards/catalog,tools/catalog,browser/site-extensions,tools/tools-hub --with git`: 74 passed, 0 failed, 1 skipped.
The site page (US-2422) moved to the dashboard for the user. [Epic doc](EPIC-251.md).

- [x] US-2416: kind-neutral catalog engine, per-kind descriptors, kind-prefixed tags, boards-only daily refresh.
- [x] US-2417: on-demand catalog load for toolsets and site extensions (tag fetch, manifest batch, session cache).
- [x] US-2418: install, update and remove site extensions from a catalog (install = trust).
- [x] US-2419: install, update and remove toolsets from a catalog (install = registration, `.env` untouched).
- [x] US-2420: Tools & Editors redesign with Search sub-tabs.
- [x] US-2423: Repositories tab and Search empty states.
- [x] US-2421: publish and release toolsets and site extensions; shared publish/release dialog; neutral publish code
  extracted from the board flow. Open question left to the user: Remove on a toolset published from its own folder
  deletes that folder.

## EPIC-250 — Lock in the refactoring guardrails

Completed 2026-12-11. Phase 6, the last item of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md):
guardrails 8–12 (named rules, extract on the second copy, member facts on the descriptor, declared resource scopes,
platform branches in backends) are in `doc/agents-common.md`, each pointing at its owner or check; the delegated
planning brief and the `/review` checklist check guardrails 1–12. Both enforcing checks run in `npm run lint`; the
describe-table check now compares 19 namespace descriptors with their `.d.ts` interfaces (was 7). Docs, skills and a
lint script only: no runtime change, no bridge bump, no catalog messages. Done by Claude directly; completion skills by
Sonnet agents (`/document` and `/userdoc`: nothing to update). [Epic doc](EPIC-250.md).

- [x] US-2407: guardrails 8–12 in `doc/agents-common.md`, the `persephone-codex-dev` planning brief and the `/review`
  checklist (whose stale React/Emotion rules were replaced with the `VanillaView` and CSS rules).
- [x] US-2408: platform ESLint rule and describe-table check confirmed in `npm run lint`; 12 more namespace pairs,
  allow-list honoured for interface members on namespace pairs. Follow-up: US-2409 (five namespaces not yet read).

## EPIC-249 — Test host and test mode

Completed 2026-12-11. Roadmap item 5.3 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(AUT-3, AUT-8, AUT-9, AUT-10, AUT-11): the CDP test features use `KeyedSerialQueue`, one URL-pattern compiler and a
restore that runs once per debugger attach; automation timeouts have one shared, commented module; the test-instance
options and host configuration live in `src/ipc/test-host-protocol.ts`; the runner is split into `RunSession`,
`RunPlan`, `ScopedPhase`, a run summary, two reporters and an attached session (`runner.ts` 227 → 135 lines). No
board-facing change (no bridge bump), no new catalog messages. Two deliberate behaviour changes: `ctx.waitFor` /
`expect.poll` timeouts go through `scaleTimeout`, and `--log`, `--log-dir`, `--rerun-failed` count as controller
flags. Investigated and implemented by Sonnet agents, plans reviewed and results verified by Claude, completion skills
by Sonnet agents. [Epic doc](EPIC-249.md).

- [x] US-2399: `compileWirePattern` (`src/main/cdp/url-pattern.ts`), `KeyedSerialQueue` in init scripts and routes,
  restore once per `CdpTarget.attachGeneration`, lifecycle in `cdp-lifecycle.ts`, `cdp-browser-test-methods.ts` renamed
  `cdp-page-test-features.ts`.
- [x] US-2400: `src/shared/automation-timeouts.ts` (28 s / 595 s limits tied to the `call` window), required test-host
  `Timeouts`, no unscaled fallbacks.
- [x] US-2401: test-instance build/parse, log file names and `HostConfiguration` in `src/ipc/test-host-protocol.ts`;
  main parses instance options once; one controller option table; the virtual-desktop probe moved to
  `desktop-awareness.ts`.
- [x] US-2402: `RunSession`, `RunPlan`, `openPhase` / `ScopedPhase` shared by test attempts and file hooks.
- [x] US-2403: `run-summary.ts`, `HumanReporter`, `AttachedSession`, `JsonLinesReporter.completeUnreached`.

## EPIC-248 — Tree transfer phases

Completed 2026-12-11. Roadmap item 5.2 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(TREE-8), plus US-2354: `TreeTransfer` stays the owner and entry point (482 → 27 lines); a per-call `TransferRun`
runs the plan, copy, delete-moved-sources and cancel-finalize phases (the "cancelled, source retained" rule is written
once), and `copyPipeContent` owns the byte copy. No board-facing change (no bridge bump), no new catalog messages. One
deliberate behaviour change: after a failed or cancelled item the copied count and progress include files already
written, and an apply-to-all conflict choice is not asked again. Investigated and implemented by Sonnet agents, plans
reviewed and results verified by Claude, completion skills by Sonnet agents. [Epic doc](EPIC-248.md).

- [x] US-2354: `treeStatLinkKind(stat)` (`src/ipc/module-service-channels.ts`) derives a missing `linkKind` from
  `isDirectory`; the host `copyTreeStat` and `ProxyTreeProvider.statTransferPath` use it, so a board tree whose
  `stat()` omits `linkKind` (the Demo board's `demo/mem`) can be copied out of, and a directory `deleteMode` without
  `linkKind` is accepted.
- [x] US-2397: `TransferRun.ts` (state and phases, `copyNode` with three parameters), `copy-pipe-content.ts`
  (`copyPipeContent(sourcePipe, targetPipe, { signal, onBytes })`; the caller owns the pipes),
  `tree-transfer-model.ts` (public types, re-exported by `TreeTransfer.ts`); `runTreeTransfer` takes an options object.

## EPIC-247 — Browser editor collaborators

Completed 2026-12-11. Roadmap item 5.1 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(BRW-2, BRW-3, BRW-4, BRW-9, BRW-10): the browser editor's site-extension, tab-lifetime, guest-message and navigation
rules each get one owner. `BrowserEditor.ts` 577 → 424 lines, `BrowserSiteExtensionController.ts` 821 → 434.
Behaviour-preserving; no board-facing change (no bridge bump), no new catalog messages. Investigated and implemented by
Sonnet agents, plans reviewed and results verified by Claude, completion skills by Sonnet agents.
[Epic doc](EPIC-247.md).

- [x] US-2392: `src/shared/site-runtime-contract.ts` spells the page-visible runtime names and the ref marker once;
  every host-to-runtime call expression lives in `site-runtime-calls.ts`; `SiteExtensionInjection.ts` removed.
- [x] US-2393: `SiteExtensionSource` with saved and temporary implementations (`site-extension-source.ts`), one
  `injectSource` path; `SiteActionDocument` runs itself; trust-prompt state and temporary attach have their own files.
- [x] US-2394: one `tabReleased` Subscription (emitted per tab on dispose) plus `guestDetached`; collaborators
  subscribe in their constructors; `BrowserPageRemote` keeps one `PageRemoteTabState` per tab.
- [x] US-2395: `BrowserGuestMessageRouter` (one exhaustive switch, `notificationClick` folded into `GuestMessage`) and
  `BrowserExclusiveAccessModel` (notice state and timer; the notice view only renders).
- [x] US-2396: `BrowserNavigationModel` (`editor.navigation`): address resolution, search engines, navigate, Home and
  nav history; callers use it directly.

## EPIC-246 — Per-concern platform backends

Completed 2026-12-11. Roadmap item 4.1 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(PLT-1, PLT-3, PLT-4, PLT-7, PLT-8, PLT-10, BRW-6): every platform-specific feature is an owner plus `*-windows.ts` /
`*-linux.ts` backends selected by its feature id, the feature table has one reason rule, and the ESLint platform rule
covers `isLinux` / `isWindows` / `isMac` with a reason for every remaining use (guardrail 12). No board-facing change
(no bridge bump). Behaviour changes: configured Tor and VLC paths are validated (a missing file reports "not found");
Windows junctions into protected folders are refused by File System Access; macOS creates no tray. Investigated and
implemented by Sonnet agents, plans reviewed and results verified by Claude (Windows and the Ubuntu VM), completion
skills by Sonnet agents. [Epic doc](EPIC-246.md).

- [x] US-2383: `selectPlatformBackend` (`src/shared/platform-backend.ts`); `featureUnavailableReason`,
  `translatedFeatureUnavailableReason`, `isFeatureRequirementMet`; `requiresFeature` on settings sections, quick
  settings and creatable items; clipboard files backend; two unused feature ids removed.
- [x] US-2384: default-browser registration and board-shortcut backends (`board-shortcut.ts`, `launcher-path.ts`), one
  `formatDesktopEntry`, `boardLaunchArguments` as flag/value pairs, `boardRelaunchCommand`.
- [x] US-2385: `external-executable.ts` (`desktop.executableLookup`) for Tor, VLC and the terminal; terminal launcher
  backends with `validateTerminalRequest`; shared settings fields for executable paths.
- [x] US-2386: `TrayService` (`tray-service.ts` + backends) owns tray availability and the last-window-close decision;
  `"probed"` table slot; `desktop.closeToTray` removed; `tray-setup.ts` gone.
- [x] US-2387: `ClipboardHistoryStore` (`clipboard-history-store.ts`); `clipboard-service.ts` 948 → 623 lines.
- [x] US-2388: one containment engine in `file-system-access-policy.ts` with Windows/Linux root backends
  (`browser.fileSystemAccess`).
- [x] US-2389: `platformChecks` `{ max, reason }` allowlist (37 files, 78 uses) with a stale-budget check;
  `toForwardSlashPath` replaces 19 copies.

## EPIC-245 — Window layer

Completed 2026-12-11. Roadmap item 3.3 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(PLT-2, PLT-5, PLT-6, PLT-9, BRT-5): `openWindows` owns window choice and reveal, one launch dispatcher serves every
launch path, geometry and launch handling left the window registry, and the renderer startup gate has one owner. No
board-facing change (no bridge bump). Behaviour changes: every app-window reveal also raises (`moveTop`) and re-fits;
`--board` on any launch path needs a folder with `board-manifest.json`; a cold start opens every `--board` operand;
board tree refresh skips windows that are still loading. Investigated and implemented by Sonnet agents, plans reviewed
and results verified by Claude, completion skills by Sonnet agents. [Epic doc](EPIC-245.md).

- [x] US-2379: `WindowFocusHistory` (`src/main/window-focus-history.ts`); `openWindows.focusRank`, `byRecentFocus`,
  `liveRenderers`, `readyWindowFor`, `reveal`; the link router, "open in browser tab" and tree refresh use them;
  `OpenWindow.focus()` is the one reveal.
- [x] US-2380: `src/main/launch-dispatch.ts` (second instance, pipe, startup row, `openBoardWindow` / `openNewWindow`
  IPC); pipe `BOARD` through `parseLaunchArguments`; one `resolveBoardRoot` rule.
- [x] US-2381: `WindowGeometry` (`src/main/window-geometry.ts`); `OpenWindows.attachWindow`; voice-typing request checks
  in `voice-typing-handlers.ts` with one `requireOpenWindow`. `open-windows.ts` 529 → 450 lines, `open-window.ts`
  470 → 335.
- [x] US-2382: `StartupPageRestore.whenRestored()` and `acknowledgeWindowReady()`; one retry entry per placeholder;
  `recoverPage` and `createPlaceholder` removed.

## EPIC-244 — Browser page ownership in main

Completed 2026-12-11. Roadmap item 3.2 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(BRW-1, BRW-7, BRW-8, BRW-11), the structural follow-up to the US-2317 privacy fixes: one resolver in main,
`pageOwnerOf(contents)`, answers "whose browser page is this" for tabs, popup windows and pending guests, and every
main-process page policy asks it. No board-facing change (no bridge bump). Behaviour changes: no Mark-of-the-Web source
URLs for private or routed downloads; claimed downloads of armed/retired Tor sessions no longer take the direct fetch;
a pinned page's subframes read unseen-mode visibility too. Investigated and implemented by Sonnet agents, plans reviewed
and results verified by Claude, completion skills by Sonnet agents. [Epic doc](EPIC-244.md).

- [x] US-2376: `src/main/browser/page-owner.ts` (`pageOwnerOf`, `pageOwnerOfId`, key → contents for CDP, log
  attribution); downloads, permission prompts, network log, CDP and ai-vision use it; popup guards once per contents.
- [x] US-2377: `isRoutedSession`, `originLabel` (`src/shared/origin-label.ts`), `browserGuestKey`/`parseBrowserGuestKey`,
  `src/shared/safe-download-filename.ts`, download-capture lifetime via `onWebContentsGone`.
- [x] US-2378: `PageVisibilityOverride` delivers unseen-mode visibility to every frame from main
  (`guardedGuestIpcOn`, `requireBrowserGuestPage`); the renderer relay is gone.

## EPIC-243 — Board resource scopes

Completed 2026-12-11. Roadmap item 3.1 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(BRT-1, BRT-2, BRT-4, BRT-6, BRT-7, BRT-10; D5): board resources in main register with a declared scope, the
connection scope (one frame) or the owner scope (one board editor that can move between windows). No board-facing
change (no bridge bump); one app-internal behaviour change: a board browser session URL off the declared hosts is
refused for visible sessions too, and "Open in browser tab" refuses a deleted named profile (`profile-unknown`).
Investigated and implemented by Sonnet agents, plans reviewed and results verified by Claude, completion skills by
Sonnet agents. [Epic doc](EPIC-243.md).

- [x] US-2371: one service record per browser session (opaque site-script reader and owner context);
  `BrowserSessionSiteScripts.ts` and the six window-owned session endpoints deleted (D5); tightened open-time host check.
- [x] US-2372: `BoardScope`, `BoardConnectionScope`, `BoardOwnerScope`; `DisposableStore` in `src/shared/`; watches,
  service channels, sessions, TS projects, jobs and page-channel owners register with their scope.
- [x] US-2373: `src/shared/board/board-ids.ts`; the frame registry builds the key and stores `ownerId`/`tab`;
  `frameSessionId` naming; sessions carry the real page id.
- [x] US-2374: `parseBoardVarRequest` and the per-method renderer request policy table.
- [x] US-2375: generic page move in `src/main/page-move.ts`; `isPlainBoardPage`, handler-link options,
  `sessionBrowserOptions`, dead code removed.

## EPIC-242 — Automation surface owner

Completed 2026-12-11. Roadmap item 2.5 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(SCR-2, SCR-6, SCR-7, SCR-8, SCR-9, SCR-11) plus the privacy bug US-2361: agent-origin scripts no longer reach a
browser page the user opened in Incognito/Tor mode, and the automation surface has one owner in `automation/`.
Agent-facing changes: `script.execute`, an agent's `runScript()` and a board's `persephone.call` get `private-page` on
user private pages and on `window.screen` while one is visible (bridge 1.76.0); `app.call()` refuses `windows`, `main`
and `guides` paths with a clear error; a script's `page` follows the page's current editor. Investigated and
implemented by Sonnet agents, plans reviewed and results verified by Claude, completion skills by Sonnet agents.
[Epic doc](EPIC-242.md).

- [x] US-2361: `script-origin.ts` (`isAgentCaller`), origin on every script call context, `BrowserAgentGate`
  `requireAgentCallerAccess`, the `AutomationSurface` access hook, the agent `app.window` view (`AgentWindowView.ts`)
  and `windowScreenRefusal`; bridge 1.76.0.
- [x] US-2365: `api/types/automation.d.ts` and `automation/automation-methods.ts` (`AUTOMATION_METHOD_NAMES`,
  `applyAutomationMethods`, `AutomationMethods`); `AutomationSurface` moved to `automation/`; describe-tables check.
- [x] US-2366: `src/shared/ai-vision-main-roots.ts` feeds MCP routing, board routing, the main and renderer root rows
  and the test host; `WINDOW_MEMBER_NAMES` derived; `RESERVED_ROOT_NAMES` deleted.
- [x] US-2367: `pendingScriptResult` / `pendingScriptMarker`; static `api/pages` import in `root.ts`; neutral window
  selector errors; alias help line built from the table; `FileTreeProvider.getFolderOpenUrl()`.
- [x] US-2368: `PageWrapper` takes a page id and reads the page's live editor on every member.
- [x] US-2369: one ordered `BOARD_MANIFEST_SCRIPT_FIELDS` table with Board Info segments and ranks; one `copyDefined`.

## EPIC-241 — Locator page engine

Completed 2026-12-11. Roadmap item 2.4 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(AUT-1, AUT-2, AUT-12, BUG-7, BUG-17 by D3) plus the EPIC-240 follow-up US-2360: one locator target-selection rule
with named purposes, one page snippet library (M option), and automation targets that declare their capabilities.
Agent-facing changes: locator reads count all matches and `nth` picks from all matches (D3, help fixed); `hover` and
`click` with `{ nth }` hold and reveal the right element (bridge 1.75.0); an input release leaves no `:hover`.
Investigated and implemented by Sonnet agents, plans reviewed and results verified by Claude, completion skills by
Sonnet agents. [Epic doc](EPIC-241.md).

- [x] US-2362: `selectTargets` (`action` / `read` / `first`) in the page resolver; `runOnLocator`, `runOnReadMatches`,
  `locateElementObject` and `refSelectsElement` in `locator.ts`; BUG-7 fixed in `forceHover`; D3 help and bridge
  1.75.0.
- [x] US-2363: shared describe, node identity and hit-test snippets in `page-scripts.ts`; grammar tokens in
  `src/shared/locator-grammar.ts` used by the object-locator compiler and the page parser; `covered` removed.
- [x] US-2364: `IAutomationTarget.automationCapabilities` (`forcedHover`, `verifiesClicks`, `guardsNativeDrag`)
  replaces the `target.id === "app"` checks in `mouse.ts` and `AutomationSurface`.
- [x] US-2360: the input release moves the emulated pointer out of the page after `CSS.disable`.

## EPIC-240 — Browser agent gate and test-run owner

Completed 2026-12-11. Roadmap item 2.3 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(BRW-5, AUT-4, AUT-5, SCR-3, SCR-4, SCR-5) with decisions D1 (kept as implemented by US-2317) and D2: one browser agent
gate with one declared tier per member, and one owner of the test run that undoes exactly what the run added.
Agent-facing changes: init scripts and the page clock are test powers (bridge 1.74.0); facade private-page refusals
carry the `private-page` code; `releaseFromTestRun()` returns a structured result and the runner logs one
`test-run-released` entry. Investigated and implemented by Sonnet agents, plans reviewed and results verified by
Claude, completion skills by Sonnet agents. [Epic doc](EPIC-240.md).

- [x] US-2355: `browser-editor-facade-definitions.ts`, `BrowserInitScripts`, `assertTabOptions` / `resolveTabOption`;
  script halves of storage, clipboard, clock and downloads moved to `scripting/api-wrapper/browser/` (model halves
  `BrowserPageClock`, `BrowserClipboardRecorder`); `BrowserEditorFacade` 814 → 627 lines.
- [x] US-2356: `BrowserAgentGate` and a required `tier` on every browser row, checked by `describe-tables-check`; D2;
  tier re-check after awaited `ensureReady`.
- [x] US-2357: `InputRouteState` registry for held keys, buttons, last point and forced `:hover`, with one `release`.
- [x] US-2358: `BrowserTestRun`, `PageInitFeature`, route ids, `testRunStatus` probe and one runner release.
- [x] US-2359: `remoteAppTimeout` shared by the browser and board `.app` calls; `toBrowserTab` projection.

## EPIC-239 — Tree item capabilities

Completed 2026-12-10. Roadmap item 2.2 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(TREE-1, TREE-2, TREE-3, TREE-5, TREE-6, TREE-9, TREE-11, TREE-12) and BUG-18 (decision D4): each tree rule gets one
owner. Refactor: menus, shortcuts, dialogs, drop behaviour and the board tree provider contract are unchanged; a
board tree's folder page now updates live. Investigated and implemented by Sonnet agents, plans reviewed and results
verified by Claude, completion skills by Sonnet agents. [Epic doc](EPIC-239.md).

- [x] US-2346: `acceptedBoardTreeProvider`, `isOwnedBoardHref` and the `board-tree-path.ts` rules shared by host and
  renderer; one `AcceptedTreeProviderTracker` for `ProxyTreeProvider`, `BoardTreeWatches` and
  `ExplorerProviderRecovery`.
- [x] US-2347: `watchTreeFolder` gives the folder page the board's per-folder watch (BUG-18).
- [x] US-2348: `treeActionPolicy(provider)` and `tree-path-semantics.ts`; `isLocalFileProvider` and the dead
  `dialogs.treeTransferArchiveUnsupported` key removed.
- [x] US-2349: `hrefKey` / `treeItemKey` identity forms and `joinTreeItemPath`; private copies removed.
- [x] US-2350: `tree-live-source.ts` and `confirmOverwriteClashes` replace three freshness checks and four clash
  prompts.
- [x] US-2351: `resolveTraitDrop` + `executeTraitDropAction` behind `ProviderItemController.canDrop` / `drop`; the view
  copy of the executor removed.
- [x] US-2352: TREE-12 duplicates removed; `board-tree-page.ts` moved to `editors/explorer/board-tree-pages.ts`.

## EPIC-238 — Catalog source owner

Completed 2026-12-10. Roadmap item 2.1 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(CAT-1, CAT-2, CAT-6, CAT-7, CAT-8, CAT-9, CAT-10, open parts of CAT-12): each catalog rule gets one named owner and
the call sites ask it. Refactor, with the deliberate behavior changes recorded in the task docs; persisted files, IPC
contracts and `app.boards` signatures are unchanged. Source removal keeps the detach-first order (decision in the epic
notes). Investigated and implemented by Sonnet agents, plans reviewed and results verified by Claude, completion skills
by Sonnet agents. [Epic doc](EPIC-238.md).

- [x] US-2340: `boardGitCatalog` owns `owningSourceKey`, `isSourceEnabled`, `confirmSourceEnabled` and
  `reloadSources`; `publishedBoards.entryForInstalled`; `installedIdConflictText`; no renderer flow reads the source
  list over IPC besides the mirror.
- [x] US-2341: `sameInstalledBoardEntry`, `requireGitCheckout`, `afterInstalledBoardChanged`
  (`installed-board-refresh.ts`) and `board-git-errors.ts`; renderer Git flows throw translated messages (8 new
  `board.*` keys).
- [x] US-2342: `CatalogService` keeps one source-phase map and one `requireSource` guard; `catalog-error.ts`,
  `formatCatalogReleaseTag`, `BOARD_BRANCH_FETCH_REFSPEC`; dead code removed.
- [x] US-2343: `board-version-install.ts` (`boardVersionInstaller`) is the one Git/ZIP install and version-switch
  owner, with `selectExplicitRelease` in `board-offer.ts`; `board-published-install.ts` deleted.
- [x] US-2344: Board Info's source section reads `currentRef`, `pinned` and `latestRelease` from `BoardSourceModel`
  state; `installedBoardRef` shared.
- [x] US-2345: `board-catalog-sources.ts` owns source add, remove, enable, move and refresh; the settings section
  renders the mirror.

## EPIC-237 — Main-owned capability channel backend

Completed 2026-12-10. Roadmap item 1.4 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(BRT-3, BRT-8, BRT-9): the channel machinery `TerminalService` copied from `AudioService` becomes one generic
main-owned channel table that both configure, the resumable-open rule lives once in `capability-resume/`, and the
terminal host session is a class with one teardown path. Refactor only: `terminal@1` / `audio@1` contracts, error codes
and texts, channel limits and resume semantics are unchanged. Investigated and implemented by Sonnet agents, plans
reviewed and results verified by Claude, completion skills by Sonnet agents. [Epic doc](EPIC-237.md).

- [x] US-2336: `src/main/capability-resume/resumable-open.ts` (`isResumableOpen`, `shouldDetach`,
  `registerOwnerRelease`) used by the board-service backend, the channel broker and the terminal service;
  `terminal-resume.ts` deleted.
- [x] US-2337: `src/shared/abortable.ts` and `src/main/main-channel-table.ts` (quota reservation, finish once with
  `onClose`, owner-gone watch, re-authorize loop) replace both services' copies; `assertCallerUses` exported from
  `capability-router.ts`; `muteApp` on a second, quota-free table.
- [x] US-2338: `TerminalSession` class (one state, `end`, `unbindChannel`) in `src/terminal-host/session.ts`; shell
  resolution and spawn in `session-launch.ts`; one `isTerminalSize`.

## EPIC-236 — Typed provider wire and one write session

Completed 2026-12-10. Roadmap item 1.3 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(TREE-4, TREE-7, TREE-10): one renderer client and one result parser for the provider wire, one write-session state
machine for file, proxy and host chunked writes (abort awaits the running operation instead of polling), and a
smaller host `provider-dispatch.ts`. Refactor only: board-facing registration, wire error codes, `IProviderWrite` and
status throttling are unchanged. Investigated and implemented by Sonnet agents, plans reviewed and results verified by
Claude, completion skills by Sonnet agents. [Epic doc](EPIC-236.md).

- [x] US-2333: `src/ipc/provider-wire.ts` (`parseProviderResult`, `providerFailure`) and `provider-client.ts`
  (`providerRequest`) replace `moduleService.requestTree` and three hand-written request/validate/map blocks; wire
  types and `copyProviderStatus` (`src/shared/provider-status.ts`) declared once.
- [x] US-2334: `src/shared/write-session-lifecycle.ts` (`WriteSessionLifecycle`) drives `FileWriteSession`,
  `ProxyWriteSession` and the host `ProviderWriteSessions`; one oversized-chunk error.
- [x] US-2335: `provider-status-subscriptions.ts` and the `provider-operations.ts` handler table; `provider-dispatch.ts`
  499 → 188 lines; one `isNamespacedProviderType`.

## EPIC-235 — Main Git plumbing

Completed 2026-12-10. Roadmap item 1.2 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(CAT-3, CAT-4, CAT-5, CAT-11, version compare from CAT-12): the catalog services' private copies of Git runners,
object-id and source-key regexes, output parsers, board-index builders and push-retry loops become one generic
`src/main/git/` module plus board-side owners. Refactor only: wire results, coded errors, messages and on-disk layout
are unchanged. Investigated and implemented by Sonnet agents, plans reviewed and results verified by Claude, completion
skills by Sonnet agents. [Epic doc](EPIC-235.md).

- [x] US-2329: `src/main/git/git-runner.ts` (one bounded runner, repo-only or mapped) and `git-output.ts` replace
  `catalog-git-runner.ts` and every local parser; `src/shared/git-object-id.ts` and `isCatalogSourceKey` are the
  single rules for main and renderer.
- [x] US-2330: `board-index-store.ts` (`installIndex` with temp index, omissions, backup/restore and pin move;
  `refreshIndex`) serves install/adopt, index repair, publish link and release link; `git-temp-index.ts`.
- [x] US-2331: `git-push.ts` (classifier, `pushRefspecs`, `retryOnceWhenMoved`), `board-location.ts`,
  `board-tree-builder.ts`, `board-remote-update.ts`; `board-publish.ts` 313→144 lines, `board-release.ts` 343→216.
- [x] US-2332: `parseReleaseManifest` validates release manifests once for checkout and refresh; `git-binary.ts`
  compares versions with `compareVersions`.
- **Verified** live on a test-only branch of a private test catalog: refresh, install, switch, status, discard, adopt,
  index rebuild, Push, Release (commit + tag, and tag-only), Publish and identical re-publish; UI suites 19 passed, 1
  known failure (US-2324). **Not checked live:** moved/refused pushes, `didLand`, pull-request creation, ZIP omissions.

## EPIC-234 — Call policy on member descriptors

Completed 2026-12-10. Roadmap item 1.1 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md)
(SCR-1, AUT-6, AUT-7, SCR-10; fixes BUG-6): one shared declaration of wait and sensitive members replaces the private
path-regex lists in the `call` transport, the MCP entry, the request log and the test runner. Planned and implemented
by Sonnet agents, plans reviewed and results verified by Claude, completion skills by Sonnet agents.
[Epic doc](EPIC-234.md).

- [x] US-2325: `src/shared/ai-vision-call-policy.ts` (`CALL_MEMBER_POLICY`, `classifyCall`) owns wait members and
  startup restore; descriptor rows take `wait:` from it and `toAgentMember` keeps it out of `$describe`; automation
  waits past 30 s work for every page spelling and alias (BUG-6).
- [x] US-2326: sensitive members on descriptors; the request log and the runner redact through the same classifier,
  including inline-argument spellings.
- [x] US-2327: `call` results carry `_meta` (`persephone/pending|attention|truncated|blocks|error`,
  `call-result-meta.ts`); the runner reads it first and keeps the prose parse for older apps; new `dialogs.count`,
  `menus.count`; private-page refusals carry the `private-page` code.
- [x] US-2328: `scripts/describe-tables-check.mjs` checks 28 facades and 7 namespace pairs in both directions and
  every call-policy key against its descriptor row.
- **Verified** live on Windows: 31–35 s waits, `$describe`, request-log redaction, `_meta`; UI suites 97 passed (dev)
  and 35 passed against the previous release build. **Not checked live:** the `private-page` code, a native-dialog
  attention item, a board-host wait over 30 s.

## EPIC-233 — Functional bug fixes from the 2026-12 refactoring review

Completed 2026-12-10. Roadmap item 0.2 of the [2026-12 refactoring review](../reviews/archive/refactoring-review-2026-12.md):
small local fixes for BUG-8..BUG-16 and BUG-19..BUG-21, grouped by area; the structural follow-ups stay with the later
roadmap epics each task names. BUG-14 (catalog source removal order) was found to be deliberate and messaged, so it
was left as is. Planned and implemented by Sonnet agents, plans reviewed and results verified by Claude, completion
skills by Sonnet agents, translations by Claude. [Epic doc](EPIC-233.md).

- [x] US-2320: Platform shell bugs — the launcher pipe waits for a loading window (`openWindows.dispatchLaunchInputs`,
  shared with the second-instance path); the tray IPC answers from the feature table plus the Linux probe; platform
  reasons in the microphone settings and Transcript menu are translated (`reasonMessage`,
  `translatedUnavailableReason`; two new messages in all 17 packs); terminal-host `host-error` carries the channel id
  and closes the channel.
- [x] US-2321: Board catalog bugs — `downloadPublished(id, { version, sourceKey })` resolves a custom catalog's older
  release from its Git releases; catalog refresh reads manifest blobs as bytes and marks a non-UTF-8 manifest's release
  invalid; BUG-14 not a bug.
- [x] US-2322: Tree drop bugs — byte-only drops compare names with `hrefCompareKey` (case-insensitive on Windows); the
  dead `TreeProviderViewModel.dropOsFilesInto` is gone.
- [x] US-2323: Scripting and browser bugs — `isPendingScriptResult` (`src/shared/ai-vision-script-result.ts`) is the
  one rule, so agent tips survive non-script `pending` results; `releaseAutomationInputs` clears forced `:hover`;
  `BrowserPageRemote` prunes a closed tab's generation entries.
- **Verified** live on Windows: pipe `OPEN` during window load, tray IPC, pending-script output, hover release, tab
  close. **Not checked live:** custom-catalog install and non-UTF-8 manifest in the app, byte-only drop, the Linux
  reason text, terminal `host-error`. Two UI test failures predate the epic (US-2324).

## EPIC-232 — Board processes and sessions survive a page move

Completed 2026-12-09. Main now owns each board page's lifetime: moving a page to another window hands every board
owner over (30 s safety timeout) instead of releasing it, so busy execute jobs keep running. Capability channel
methods can be `resumable`: when a board frame goes away without an explicit close, the provider gets
`channel-detached` and keeps the session under an opaque per-page `ownerKey`, and `owner-released` arrives when the
page closes or its move fails. The platform `terminal@1` provider adds `sessions()` and a resumable `attach()` that
replays the screen and scrollback from a headless xterm mirror. Bridge `1.72.0`. Board work (Terminal board
re-attach, SSH and Kudu providers) is logged in persephone-boards as BT-127 and BT-128. [Epic doc](EPIC-232.md).

- [x] US-2311: Board owner lifetime in main and the page-move hand-off (execute jobs)
- [x] US-2312: Resumable capability channels (detach, owner release, re-attach)
- [x] US-2313: `terminal@1` resume: session list, attach, headless screen mirror
- [x] BT-127, BT-128 (persephone-boards)
- **Verified** live on Windows with the platform provider: board reload and a page move to another window keep the
  shell with its screen; typing works after re-attach (`run()` waits for the next prompt, markers are not replayed).
- **Not verified:** SSH and Kudu resume in a running Persephone; an execute job surviving a move; the Terminal
  board's collapsed panel default and remembered width.
- **Fix after the first live test:** the board shim closed every channel on `pagehide`, resumable ones included.

## EPIC-231 — Terminal board and `terminal@1` capability

Completed 2026-12-09. A Terminal page shows real terminals (TUIs, colours, resize, paste) with a browser-style left tab
panel, one session per tab, and is bound for life to one target: local shells through the platform `terminal@1`
provider (node-pty in its own utility process, PowerShell / cmd / WSL / `$SHELL`, shell-integration markers), or a saved
SSH or Kudu (Linux App Service, WebSSH) connection through those boards' providers. Agents open sessions through the
`terminal.session` open capability and drive them through the page's AiVision model (`run`, `screen`, `type`, `keys`,
`waitFor`), always in a visible tab. Board work (Terminal 1.0.0, SSH 1.1.0, Kudu 1.1.0, unpublished) is logged in
persephone-boards as BT-122..BT-126. [Epic doc](EPIC-231.md).

- [x] US-2307: Spike — node-pty in Persephone (go: N-API, Windows prebuilds, Linux node-gyp build)
- [x] US-2308: Platform `terminal@1` provider (local PTY)
- [x] US-2309: Board bridge — set the page title
- [x] US-2310: Footer source badge only for real content sources
- [x] BT-122, BT-123, BT-124, BT-125, BT-126 (persephone-boards)
- **Verified** live: Windows dev and packaged (`npm run dist`) builds (shells, markers and exit codes, 2.3 MB output in
  order, process tree ends on close, Full access in the trust dialog); `persephone-vm` over SSH (`vim`, `htop`,
  resize, two tabs, Linux node-pty build and bash integration); agent exit check over SSH; a Linux App Service over
  Kudu WebSSH with read-only commands.
- **Not verified:** the user exit checks (Windows `claude` / `codex` sessions, Persephone running on `persephone-vm`);
  Kudu publishing (Basic) credentials; slow-consumer backpressure on the remote providers; WebGL context-loss fallback.
- **Review fix at close:** terminal channels lost their close reason; it now travels in the existing typed close frame.

## EPIC-230 — Several board catalogs

Completed 2026-12-07. Settings → Integrations → Board Catalogs lists the catalog sources in priority order and adds
(after a trust confirmation and a first refresh that rolls back on failure), orders, disables and removes them; the
default `persephone-boards` source can be disabled but not removed. Failures come back as classified errors (sign-in,
repository not found, branch not found, invalid catalog, network). The published list shows every enabled source,
labeled; one installed board per id across sources, so the data id stays the folder name (open item 6); editor ties
go to local boards, then source order; the Trust board dialog, Board Info and Publish name the source. Epic 4, the
last epic of the [git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md). [Epic doc](EPIC-230.md).

- [x] US-2304: Catalog sources engine: registry v2, add/remove/order/enable, URL cleanup, error codes
- [x] US-2305: Settings: Board catalogs section
- [x] US-2306: Boards from several sources: published list, install/update, editor priority, source in Trust dialog, Board Info and Publish
- **Verified** live on the private test repo: every error class on add, username stripping, order/disable/remove in
  the engine and the Settings UI, the same-id refusal against another test source and against the default source,
  source labels and the conflict row in Search boards, the source in the Trust board dialog, removing a source with an
  installed board.
- **Not verified:** Azure DevOps sign-in (roadmap's Azure DevOps test task), Linux (Linux test task), editor priority
  between sources, the Publish source picker and Board Info's source line, two windows.

## EPIC-229 — Publish and release boards from Persephone

Completed 2026-12-07. A local board is published from Board Info (or the Board Info facade) to a registered git
catalog: files reviewed with an exclude list, one plumbing commit that adds `boards/<id>` and its `catalog.json` entry
on the branch tip, and the folder becomes a git board in place (trust, data and origin unchanged). **Push** commits
later changes; **Release** bumps the manifest version and pushes the commit and an annotated `<id>-v<version>` tag in
one atomic push. Pull requests on GitHub (token from `git credential fill`) for all three. Epic 5 of the
[git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md). [Epic doc](EPIC-229.md).

- [x] US-2300: Publish engine: commit build, push and rebuild (main and shared)
- [x] US-2301: Push, Release and pull requests (main)
- [x] US-2302: Board Info: Publish, Push and Release
- **Decisions:** Board Info is the entry point; Publish targets the source's own branch and the path is always
  `boards/<id>`; non-overlapping remote changes to the board are brought into the folder before the commit (the
  `persephone-boards` workflow rewrites `versions-manifest.json` after every release), overlapping ones are a conflict
  result; results are a union (`done | conflict | refused | pull-request`) because the wire error carries only
  `code` and `message`; commits in the blob-less clone are built without `read-tree --prefix`.
- **Verified** live on the private test repo: publish with a competing commit, identical re-link, first
  `catalog.json`, `[remote rejected]`, push, conflict, release with notes, same-commit tag, a real pull request and a
  tag-only release after the merge, rebase, and the full chain with the EPIC-228 workflow (annotated tag released with
  its ZIP); Board Info publish and release through the facade.
- **Not verified:** a second consecutive rejection, missing git identity (would change the global git config), a
  non-source branch target, non-GitHub hosts, the Push dialog's outcome presentation, Linux.

## EPIC-228 — `persephone-boards` and the site

Completed 2026-12-07. The `persephone-boards` publish automation releases a board from a tag Persephone pushed: a tag
with no GitHub release gets one on the existing tag, with the ZIP built from the tagged commit, and its manifest entry
and history line on main. The workflow also runs on `*-v*` tag pushes and on demand, and starts the site's deploy when
it released something (needs the user's `SITE_DEPLOY_TOKEN` secret). `boards-manifest.json` stays as the site's list
and gains `size`. Epic 6 of the [git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md).
[Epic doc](EPIC-228.md).

- [x] US-2298: Publish script: release tags without a GitHub release, `size` field, in the `persephone-boards` repo
- [x] US-2299: Publish workflow: tag pushes, manual runs, site deploy; repo docs, in the `persephone-boards` repo
- **Decisions:** one release path built from a commit (`git archive`); tags read from origin; `size` added now with a
  backfill of the 27 entries; an older version keeps the newer entry and does not take "Latest"; pre-releases get a
  release but no manifest entry; deploy failures never fail the publish; manifest push retries once with a rebase.
  Epic 5 must push the release commit and tag in one `git push --atomic`.
- **Verified** on the private test repo (branch push, tag ahead of and behind the branch, pre-release, bad tag, branch
  and tags together, re-run, Windows local run, backfill, moved branch) and read-only on `persephone-boards` (158 tags,
  158 releases; `--dry-run` releases nothing).
- **Not verified:** the deploy step with a real token, the manual trigger, a push of more than three tags.
- Done by Claude directly (no Codex; no task folders); completion skills skipped, nothing in Persephone but docs.

## EPIC-227 — Install, update and switch boards from git

Completed 2026-12-07. Boards from `persephone-boards` install, update and switch with git: the board's repo folder is
mapped onto today's install root with its own index file, so trust, storage, origin and window state stay keyed to
the same root. Zip installs are adopted in place after a refresh (hashing only, no download). Board Info shows the
status line, local changes with Discard, Versions / Branches / Commits lists, the pinned state and "Back to the latest
release". A background refresh runs at startup and daily. Epic 3 of the
[git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md). [Epic doc](EPIC-227.md).

- [x] US-2295: Git board checkout engine (main process)
- [x] US-2296: Install, update and adopt through git
- [x] US-2297: Board Info git lists, status and discard
- **Decisions:** display data stays from `boards-manifest.json`, versions and installs from git, zip as the
  per-board fallback; a moved or copied folder is not re-adopted, a missing index is rebuilt from the recorded tree;
  tracked edits block a switch, Discard keeps untracked files; branch or untagged commit = pinned; stable-only update
  offers; pin refs keep installed objects reachable and are the truth for what is checked out; no cross-window
  registry transaction; coded errors from main (`BOARD_LOCAL_CHANGES`, `BOARD_INCOMPATIBLE`, `BOARD_TARGET_MOVED`).
- **Verified** in dev Persephone: engine install / switch (release, branch, commit) / discard / adoption against the
  test catalog and `persephone-boards`; all 13 zip installs of the dev profile adopted in place; git install and
  in-place update through `app.boards`; Board Info Discard, commit switch (pinned) and Back to the latest release.
- **Not verified:** zip fallback after a failed refresh, two windows, Linux, Azure DevOps.
- Planned by Codex Terra, implemented and completion skills by Codex Luna, reviewed, fixed and verified by Claude.

## EPIC-226 — Git catalog engine

Completed 2026-12-06. The engine behind git board catalogs: shared catalog rules (`catalog.json`, strict
`<id>-v<semver>` tags, semver order with pre-releases, source URL rules) and a main-process service that keeps one
blob-less `catalog.git` per source and refreshes it in a fixed number of git processes. `persephone-boards` writes
`catalog.json` (US-2292, in that repo). Epic 2 of the [git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md).
[Epic doc](EPIC-226.md).

- [x] US-2292: `catalog.json` in `persephone-boards` (script + generated file), in the `persephone-boards` repo
- [x] US-2293: Catalog format rules and source registry
- [x] US-2294: Catalog service: catalog.git clone and refresh
- **Decisions:** nothing user-facing yet (the zip catalog stays the install source until epic 3); refresh on demand
  only; every release manifest validated, manifests persisted only for the newest stable and pre-release; moved and
  deleted tags reported against the previous refresh; https and ssh source URLs only; lazy fetch off per command.
- **Verified** in dev Persephone against the private test repo `persephone-catalog-test` (releases, prefix trap,
  pre-release, annotated notes, version mismatch refused, moved and deleted tags, failure keeps the last result,
  corrupt clone recloned once); a `persephone-boards` mirror refreshes in 8.5 s first, 3.3 s after.
- **Not verified:** restart persistence, Linux, Azure DevOps.
- Planned by Codex Terra, implemented and completion skills by Codex Luna, reviewed and verified by Claude.

## EPIC-225 — Built-in git

Completed 2026-12-06. Persephone ships dugite-native git 2.56.1 for Windows x64 and Linux x64 under `resources/git/`,
git integration is on by default, and Settings shows the git in use. Epic 1 of the
[git board catalogs roadmap](../reviews/archive/git-board-catalogs-roadmap.md). [Epic doc](EPIC-225.md).

- [x] US-2289: Download, verify and package dugite-native git
- [x] US-2290: `git-binary.ts` locator and the two-role rule
- [x] US-2291: Git on by default; the settings page shows the git in use
- **Decisions:** system git floor 2.23.0 and catalog work always bundled; git bundled in the installer (about +30 MB
  Windows, +45 MB .deb); Linux bundled config `credential.helper = manager`, `credentialStore = secretservice`,
  `http.sslCAInfo` = the system CA bundle; a one-time migration turns git on for existing profiles.
- **Not verified:** Linux (packaging, GCM, credential store, CA bundle) waits for the Linux test task on the Ubuntu VM;
  no full `npm run dist` was run (installer size is an xz estimate).
- Planned by Codex Terra, implemented and completion skills by Codex Luna, reviewed by Claude.

## EPIC-224 — Laconic ai-vision descriptors

Completed 2026-12-06. The text an agent reads through `call` (member lines, `$help` bodies, root overview, tool
description, server instructions) went from 215,556 to 89,688 chars (−58%), with no member removed, renamed or hidden.
[Epic doc](EPIC-224.md); the rules are in [standards/ai-vision-descriptors.md](../standards/ai-vision-descriptors.md).

- [x] [US-2281: Descriptor writing standard, size report and baseline](../tasks/US-2281-descriptor-baseline/README.md)
- [x] AV-003 (ai-vision): member help, shared member groups and a live-children cap; released 1.6.0 (1.6.1 followed
  with shorter `elements`/`highlight` lines)
- [x] US-2282: Automation hosts: one shared member group and one locator grammar
- [x] US-2283: Entry text: tool description, server instructions, root, `pages`, `page`
- [x] US-2284: Root namespaces and main-process nodes
- [x] US-2285: Editor facades, dialog adapters and menus
- [x] US-2286: Final measurement and gate run; QA files, tests and guides that quote descriptor text
- [x] US-2287: Board `persephone.call()` reads `guides` from the main process; `main` and `windows` reject as MCP-only
- **Verification:** a 24-question comprehension bank and the surface QA gate, answered by Haiku and Codex Luna before
  and after; eight confirmed regressions were all fixed by rewording, none reverted; three accepted call-count
  exceptions ([qa/runs/2026-12-06-epic-224-final.md](../../qa/runs/2026-12-06-epic-224-final.md)).
- **Missed goals:** BrowserEditor's first hint is 8,857 chars (goal 6,000); GuideFolder lists 25 children.
- **Follow-up (not filed):** script `app.call("guides")` has the same gap the board bridge had.
- Planned and implemented by Claude with Opus subagents (Codex only as the Luna test subject); completion skills run by
  Claude.

## EPIC-223 — Kudu board (remote trees phase 5)

Completed 2026-12-04. Phase 5 of the [remote trees roadmap](../reviews/archive/remote-trees-roadmap.md): a Kudu board in
persephone-boards (`boards/kudu`, BT-117..BT-120, see that repo's `doc/tasks/completed.md`) opens an Azure App
Service's home folder as an Explorer tree through the Kudu file API (VFS). No Persephone code change; the board
publishes with the SSH and FTP boards after the 5.0.24 release.

- **Sign-in:** Azure CLI token (`az account get-access-token`, optional tenant) sent only over HTTPS to App Service SCM
  hosts, or publishing credentials (Basic; `http:` allowed only with them, labeled unencrypted). Links and pages hold
  the connection id only; connections are read-only until writing is enabled.
- **Files and trees:** list/stat via parent listings, read and `readRange`, writes spooled locally and sent as one
  streamed `PUT` with `If-Match: *` (an in-flight upload is never cut off), mkdir and recursive delete, no rename;
  file and folder watches by polling (10 s / 30 s).
- **Limit:** with no server-side rename the commit is the whole upload, so an upload must finish within the host's
  10-second `writeCommit` deadline; a longer commit deadline is recorded in the backlog.
- **Verification:** live in Persephone against a mock VFS server on `persephone-vm` (BT-117, user unit
  `kudu-vfs-mock`); fixed during the check: the read-only flag on the tree-root listing and the folder-watch baseline.
  Azure CLI sign-in against a real App Service is the user's own check.
- Plans by Codex (Terra) reviewed and corrected by Claude (commit deadline, `az` spawn, token cache); implementation,
  README and translations by Codex (Luna); live checks, screenshot and fixes by Claude.

## EPIC-222 — Board link handlers

Completed 2026-12-04. A trusted board claims a URL scheme in `linkHandlers: [{ schemes, capability }]`, bound to one of
its own capabilities with an `open` method; a click on such a link anywhere in Persephone reaches that board as an
ordinary capability intent with payload `{ url, source }`. Companion: BT-116 in persephone-boards (Force Graph 1.2.0
passes custom-scheme links through instead of rewriting them to `file:///`).

- **Declaration and routing (US-2278, bridge 1.70.0):** normalized in `src/shared/board/board-link-handlers.ts`; claims
  registered by `src/renderer/api/boards/board-link-handler-registry.ts` on the shared scheme registry after content
  providers (provider wins, then first trusted handler; refusals in Board Info). The resolve hook records the existing
  `capability` link action pinned to the claiming board's provider id (board registrations now carry `boardRoot`, kept
  out of board/agent projections). Board `openRawLink` may use any accepted handler scheme; `pages.openUrl` accepts
  opaque `db:x`. Trust dialog lists the schemes; no grant persistence or re-approval (capability precedent).
  `window.persephone` unchanged; the demo board claims `demo:` as the worked example.
- **Cross-window focus (US-2279):** `src/main/board-link-window-router.ts` picks the caller's window if it shows the
  board, else the most recently focused window that does (board-mode included), restores minimized windows, and holds a
  ref-counted cold-open reservation so concurrent clicks open one page. The hint is honored only for app-window callers.
- **Tests:** 15 integration tests in `integration-test/tests/boards/extensions/link-handlers.test.mjs` plus extended
  provider, capability, permission and Board Info tests. Not covered: browser per-site consent, timeouts, cancellation,
  close/untrust races mid-flight.
- Plans by Codex (reviewed and corrected by Claude, which dropped grant persistence, a `links.onOpen` API and a new
  action kind); implementation by Sonnet subagents (user decision for this epic); completion skills and translations by
  Codex.

## EPIC-221 — Board browser sessions

Completed 2026-12-03. A board opens a website in a browser session window it controls (hidden or shown, on a profile it
names), injects its own site script on the declared hosts, and gets structured data back from the signed-in page. Exit
check: the local download-statistics board's `GitHub site` screen reads GoatCounter visits through a hidden session.

- **Session window host (US-2272):** `BrowserSessionService` (`src/main/browser-session/`) owns one Persephone renderer
  window per session in a stripped session mode hosting one ordinary browser page; hidden windows keep timers running,
  report a visible page and never take focus; main-frame navigation off the declared hosts is cancelled while hidden
  (`attention`); the X ends the session; `openInBrowserTab`. Session windows are not `openWindows` records.
- **Manifest permission (US-2273):** `permissions.browserSessions` parsed in `src/shared/board/board-browser-sessions.ts`,
  carried in the grant; one trust line per session (hosts, purpose, Full access); widening re-prompts, narrowing reduces.
- **Board API (US-2274, bridge 1.69.0):** `persephone.browserSession.open` with `app.*` calls into the site script via
  `webview.executeJavaScript` (structured clone, no cap: 128 MiB and `Uint8Array` verified); script re-read with real-path
  containment on every injection; sessions close with the board connection.
- **Sessions tab button (US-2275):** globe button with attention dot, tooltip and popover (Show/Hide/Close) driven by a
  per-window session store and user-control endpoints.
- **Guides (US-2276):** `agents/boards/browser-sessions.md`; permissions, review, trust and tabs pages; bridge history split.
- **Fixes found during verification:** stopping a navigation inside `did-start-navigation` crashed main (now deferred);
  the first page load of a session was not reported; the junction-escape error named the wrong permission.
- **Known limits:** manifest hosts take no port; a session window costs a renderer process (350-450 MB in the dev build);
  the Windows title bar and the guest page's root scrollbars do not follow the Persephone theme.
- Planned and implemented by Sonnet subagents (user decision for this epic), reviewed and verified by Claude; completion
  skills and translations by Codex.

## EPIC-220 — FTP board (remote trees phase 4)

Completed 2026-11-28. Phase 4 of the [remote trees roadmap](../reviews/archive/remote-trees-roadmap.md): an FTP board in
persephone-boards (`boards/ftp`, BT-108..BT-111, see that repo's `doc/tasks/completed.md`) plus the three host
follow-ups EPIC-219 left open. The SSH and FTP boards publish after the 5.0.24 release.

- **Restore after window ready (US-2261):** startup placeholders for restored pages wait for the window's ready
  acknowledgement (`StartupPageRestore`, `PageRecovery`) before board-backed content and trees load; env-store
  prompts are coalesced. A restored `ssh://` tree and file show content without a reload.
- **Tree watch route (US-2262, bridge 1.68.0):** optional `watch(config, path, onChange)` on
  `persephone.treeProviders.register`, carried on the content `watchSubscribe` route with a `treePath`
  discriminator; the host watches the root and expanded folders of visible Explorers only and re-lists on change.
- **Write state after restart (US-2263):** open board trees re-list when the service reaches running or a tree
  capability re-registers, so write actions come back (`module-service-tree-availability.ts`).
- **Fixes found during verification:** restored tabs lost their icons (`PageTabView` never rebound to a new model);
  a watch batch during a full rebuild left the Explorer root on "Loading..." (`ProviderTreeStore`).
- **Board (persephone-boards):** FTP / explicit FTPS / implicit FTPS connections, certificate pinning from the page,
  pooled clients, editable files with temp-name writes, file and folder watches; the SSH board gains folder watches.
  Verified on `persephone-vm` against vsftpd. Not verified: system-CA certificates, rename fallback, connection loss.

## EPIC-219 — SSH board (remote trees phase 3)

Completed 2026-11-28. Phase 3 of the [remote trees roadmap](../reviews/archive/remote-trees-roadmap.md): an SSH board in
persephone-boards (`boards/ssh`, BT-103..BT-107, see that repo's `doc/tasks/completed.md`) plus the host pieces it needs.
The board publishes after the 5.0.24 release.

- **Env vars in board services (US-2259, bridge 1.67.0):** service-side `persephone.var.get/set/delete/keys` in the
  board's own namespace, answered by the renderer's `BoardEnvStore` with no short deadline (waits for the store
  dialogs), coded `board-vars-declined` / `board-vars-unavailable` errors; page `var.delete` / `var.keys`.
- **Host additions (US-2260):** page `persephone.refreshTree({ type, config, rootPath? })` re-lists the board's open
  Explorer trees; Linux services receive `SSH_AUTH_SOCK`.
- **Fixes found while building the board:** service var requests fail fast with `window-unavailable` while the window
  is starting (a restored `ssh://` page deadlocked startup); tree root rows no longer offer OS-path menu items; board
  trees offer **New File** (empty write through the board's content provider); a watch subscribe replayed on lease
  attach no longer leaks the first provider watch; the editor status bar shows the owning board's icon for files opened
  through a board provider.
- **Board (persephone-boards):** saved connections with agent / key / password auth, trust-on-first-use host keys,
  per-connection Allow changes (off by default), SFTP trees and editable files with staged writes, watched open files,
  and an exec-channel fallback for servers without SFTP. Verified on `persephone-vm`; SSH-agent login not verified.
- **Follow-ups (not tasks yet):** restore board-backed pages after the window is ready instead of opening them empty;
  a tree watch route so open board folders auto-refresh; a tree stays read-only after its board service restarts until
  refreshed.

## EPIC-218 — Cross-tree transfer (remote trees phase 2)

Completed 2026-11-28. Phase 2 of the [remote trees roadmap](../reviews/archive/remote-trees-roadmap.md): copy and move between
local and board trees, and board to board.

- **Chunked writes (bridge 1.66.0):** optional `beginWrite` on content providers, carried on the existing provider
  channel as `writeBegin`/`writeChunk`/`writeCommit`/`writeAbort` (1 MiB chunks, 10 s per-op deadline, 16 open
  writes per service). The local provider writes a temporary file and renames on commit.
- **`TreeTransfer`:** one engine for file and board trees; strict traversal, conflict callback (overwrite / skip /
  keep both, apply to all), progress, `AbortSignal` cancellation, per-item outcomes. A move deletes a source only
  after its copy completes.
- **Explorer:** drag between trees (copy between trees, move within one; `Ctrl` copy, `Shift` move), OS files dropped
  on a board tree, an in-app tree clipboard for copy/cut/paste across trees (board hrefs also go to the OS clipboard as
  text), **Download to…** on board items, a cancellable progress dialog and a failure list.
- **Read-only trees (US-2258):** a board marks a connection's tree read-only with `readOnly` on the root `treeList`
  result; write menus, paste and drop targets disappear, Copy and Download to… stay.
- **Menus:** OS-only items (Show in File Explorer, Open in New Window, Open with > Default App) appear only for paths
  on disk.
- **Tests:** the tree fixture gained chunked writes, a read-only connection and conflict/slow paths; 14 UI tests.
  Dragging between trees is not UI-testable (`dragTo` refuses HTML5 drag) and stays a manual check, as does the
  **Download to…** folder picker.

## EPIC-217 — Board tree providers (remote trees phase 1)

Completed 2026-11-27. Phase 1 of the [remote trees roadmap](../reviews/archive/remote-trees-roadmap.md): a board can supply a
file tree that Persephone shows in the Explorer panel, the base for later SSH, FTP and Kudu boards.

- **Factory:** `createTreeProvider({ type, rootPath, url?, config? })` in `src/renderer/content/tree-providers/`
  builds file, archive, Mneme and board trees; Explorer, Archive and Mneme use it.
- **Board API:** `tree: true` on a `contentProviders` entry; the service registers `persephone.treeProviders.register`
  (list/stat plus optional mkdir/rename/delete) over the existing provider channel. Listings are capped at 5,000 items
  with a truncation warning.
- **`ProxyTreeProvider`:** forwards to the owning board, checks the accepted owner and that every href is in the
  board's claimed scheme; file opens go through `ProxyProvider`.
- **Explorer:** state carries a `tree` descriptor that restores across restart with expansion and selection; "Provider
  missing" recovery; per-folder loading/error/retry; local-only actions hidden for board trees; board hrefs compare
  case-exactly.
- **Bridge (1.64.0, 1.65.0):** `persephone.openTree(...)` opens or reuses a sidebar-only Explorer page for the calling
  board's own tree; board `openRawLink` accepts the calling board's claimed schemes, replacing the hard-coded
  `torrent:`.
- **Tests:** `boards/trees` fixture boards and 16 UI tests. The run found Explorer clearing a board-tree selection on
  main-editor change; fixed. Dropping OS files onto a board tree stays a manual check.
- **Completion skills:** run by Codex (Luna); the review replaced one non-null assertion with a request check. Three
  messages translated into all 17 packs. The demo board gained a read-only `demo/mem` tree.

Epic document: [EPIC-217](EPIC-217.md).

- [x] **Tree provider factory (US-2243).**
- [x] **Manifest tree flag and service API (US-2244).**
- [x] **`ProxyTreeProvider` (US-2245).**
- [x] **Explorer shows and persists any tree (US-2246).**
- [x] **Bridge: `openTree` and claimed-scheme links (US-2247).**
- [x] **Test board and UI tests (US-2248).**
- [x] **Guides (US-2249).**

## EPIC-216 — Linux packaging, release and docs (multiplatform phase 4)

Completed 2026-11-27. Phase 4 of the [multiplatform roadmap](../reviews/archive/multiplatform-roadmap.md): Persephone ships a
Linux `.deb` next to the Windows assets. The first Linux release goes out through the normal release process when the
user asks.

- **Package:** `persephone-<version>-linux-amd64.deb` (x86_64, installs to `/opt/persephone`) with `mneme`,
  `persephone-snip`, the Linux koffi build, a `com.viyatyk.persephone.desktop` entry ("Open With" for text and
  folders) and dependencies from a `dpkg-shlibdeps` audit. `file://` launch operands become paths. Windows packaging is
  unchanged (identical file and asar listings).
- **Sandbox:** on through the builder's AppArmor profile on Ubuntu 26.04 and Debian 13. The AppImage was dropped by
  user decision: on Ubuntu its launcher falls back to `--no-sandbox`, and it needs `libfuse2`.
- **Release workflow:** a Linux job on `ubuntu-24.04` (glibc 2.39; a 26.04 build makes `mneme` fail on Debian 13) with
  a GLIBC gate, uploading the `.deb` to the Windows job's draft. Checked with a throwaway draft, then deleted.
- **Update notice:** links the platform's installer asset, or the release page when none matches.
- **DRM:** Widevine L3 without VMP plays protected test content; services that require VMP may refuse.
- **Clean install VMs:** `persephone-clean` (Ubuntu 26.04) and `persephone-debian` (Debian 13) with `clean`
  checkpoints; `vm.ps1 -Vm`.
- **Exit run:** the CI-built `.deb` passed the install checklist in both clean VMs. UI suite against the installed
  build: failures traced to GNOME's locked-keyring prompt in the autologin dev VM; after unlocking, the rerun passed
  except one intermittent main-process SIGILL (filed as US-2242). Mneme "Start" UX filed as US-2241.
- **Completion skills:** run by Codex (Luna); the review found nothing to fix. One new message translated into all
  17 packs.

Epic document: [EPIC-216](EPIC-216.md).

- [x] **Clean install VMs (US-2233).**
- [x] **Linux package targets (US-2234).**
- [x] **Sandbox and AppArmor (US-2235).**
- [x] **Per-platform signing hook and Linux Widevine (US-2236).**
- [x] **Update notice per platform (US-2237).**
- [x] **Release workflow matrix (US-2238).**
- [x] **Linux docs (US-2239).**
- [x] **Phase 4 exit run (US-2240).**

## EPIC-215 — Linux native helpers and media (multiplatform phase 3)

Completed 2026-11-27. Phase 3 of the [multiplatform roadmap](../reviews/archive/multiplatform-roadmap.md): the Rust helpers,
screen snip, system audio and clipboard history on Ubuntu 26.04 GNOME Wayland. Nothing is released for Linux yet.

- **Rust helpers:** `mneme` and `snip-tool` build on Linux; Windows resources and dependencies are target-gated, and
  `helperExecutableName` names the binary per platform.
- **Mneme:** runs on Linux; text and vector search rank the same as on Windows.
- **Screen snip:** the desktop Screenshot portal through `dbus` (vendored); GNOME's picker, Persephone hidden while it is
  open. GNOME also saves and copies the image; the helper deletes the saved file.
- **System audio and meeting transcript:** Computer and Both modes work on Linux. Echo cancellation of computer audio
  stays off on Linux (a VM loopback cannot validate the Windows tuning); enabling it is one matrix value after a check
  on real hardware.
- **Clipboard history:** hidden on Linux, because only copies made inside Persephone could be recorded; the file
  clipboard is unchanged.
- **Missing helpers (decision 4, amended):** a missing or failing helper reports through its feature's existing status
  path and never crashes the app; `platformFeatures` holds what a platform offers, not runtime health.
- **Exit run:** full suite 548/549 in the VM and 561/562 on Windows; the two failures are filed as US-2231 and US-2232.
- **Completion skills:** run by Codex (Luna); the review found nothing to fix. Three new and three changed messages
  translated into all 17 packs.

Epic document: [EPIC-215](EPIC-215.md).

- [x] **Capture mechanisms on GNOME Wayland (US-2224).**
- [x] **Linux builds of the Rust helpers (US-2225).**
- [x] **Mneme on Linux (US-2226).**
- [x] **Screen snip on Linux (US-2227).**
- [x] **System audio and meeting transcript on Linux (US-2228).**
- [x] **Hide clipboard history on Linux (US-2229).**
- [x] **Phase 3 exit run (US-2230).**

## EPIC-214 — Linux desktop integration (multiplatform phase 2)

Completed 2026-11-26. Phase 2 of the [multiplatform roadmap](../reviews/archive/multiplatform-roadmap.md): desktop integration
checked on Ubuntu 26.04 GNOME Wayland in a Hyper-V VM the agent drives. Nothing is released for Linux yet.

- **VM:** `scripts/linux-vm/` (`vm.ps1`, real input with ydotool, MCP tunnel); see
  [linux-development.md](../linux-development.md). The UI suite runs there; GitHub Linux CI is manual only.
- **Display:** native Wayland (US-2212). Window geometry restores size only on Linux; tray shown only with a tray host.
- **Single instance and handoff:** file, profile and board handoff work; Chromium reorders a second instance's switches,
  so launchers pass `--board=<root>`.
- **Desktop entries:** default-browser registration through `xdg-settings` with a hidden handler entry; board
  launchers as `.desktop` files.
- **Files:** file clipboard, drag to and from Files and the desktop, clipboard history on Linux.
- **Session:** lock state sampled from the idle state (Electron has no lock events on Linux); virtual-desktop placement
  stays Windows-only.
- **Notifications:** a click restores the window and shows the source tab or board panel (GNOME raises it with the
  click's activation token).
- **Exit run:** the 35-row [checklist](EPIC-214-checklist.md); the full suite passed on Windows and in the VM.
- **Completion skills:** run by Codex (Luna); the review fixed a numeric exit-code check in default-browser detection.

Epic document: [EPIC-214](EPIC-214.md).

- [x] **VM and desktop checklist (US-2211).**
- [x] **Wayland or XWayland (US-2212).**
- [x] **Window chrome, tray and close-to-tray (US-2213).**
- [x] **Single instance, file handoff and profiles (US-2214).**
- [x] **Terminal, VLC and Tor (US-2215).**
- [x] **Default browser and board shortcuts (US-2216).**
- [x] **File clipboard, drag and drop, clipboard history (US-2217).**
- [x] **Notifications, theme, lock and virtual desktops (US-2218).**
- [x] **GNOME checks carried over from EPIC-213 (US-2219).**
- [x] **Phase 2 exit run (US-2220).**
- [x] **Hide the Windows website sign-in option on Linux (US-2221).**
- [x] **Notification click brings Persephone forward (US-2222).**
- [x] **Platform-neutral wake-word synthetic-recording test (US-2223).**

## EPIC-213 — Linux core parity (multiplatform phase 1)

Completed 2026-11-26. Phase 1 of the [multiplatform roadmap](../reviews/archive/multiplatform-roadmap.md): the UI integration
suite runs on Linux, locally in WSL and in GitHub Actions. Nothing is released for Linux yet.

- **Suite on Linux:** the runner finds the Linux binary; `windows` and `webgl` are automatic requirements
  (`src/shared/test-requirements.ts`) that skip on Linux; fixtures build paths portably. WSL went from 423 passed /
  50 failed to 464 passed / 0 failed.
- **Paths:** a backslash is a filename character off Windows, and comparisons are case-sensitive where the file system
  is (`path-containment.ts` compare keys; Windows unchanged).
- **Browser file-access grants:** POSIX paths and a home/XDG protected-folder list
  (`file-system-access-policy-linux.ts`).
- **Board and module environments:** board data under Electron's `userData` on Linux; per-platform test sandbox and
  module-service environment collaborators; quoted command-line splitting for `shell: false` on Linux.
- **Keymap:** `src/shared/keymap.ts` owns application shortcuts and their labels, with a primary modifier.
- **Encoding and fonts:** the encoding fallback follows the locale off Windows (Windows-1251 behaviour unchanged);
  Linux font alternatives after the Windows ones.
- **CI:** `.github/workflows/linux-ci.yml` on `ubuntu-latest` (typecheck, lint, suite under Xvfb with Openbox). The
  Chromium setuid sandbox helper is made root-owned so the sandbox stays on.
- **Open, for Phase 2 (VM):** minimize-dependent tests on GNOME, the CP1251-locale start, font screenshots.
- **Completion skills:** run by Codex (Luna).

Epic document: [EPIC-213](EPIC-213.md).

- [x] **Suite on Linux: runner and baseline (US-2204).**
- [x] **Path semantics (US-2205).**
- [x] **Browser file-system grants on Linux (US-2206).**
- [x] **Board and module environments (US-2207).**
- [x] **Keymap with a primary modifier (US-2208).**
- [x] **Encoding fallback and fonts (US-2209).**
- [x] **Linux CI job (US-2210).**

## EPIC-212 — Linux bring-up and the platform layer (multiplatform phase 0)

Completed 2026-11-25. This is phase 0 of the [multiplatform roadmap](../reviews/archive/multiplatform-roadmap.md): the dev
build (`npm start`) runs in WSL Ubuntu 26.04 (WSLg), and nothing is released for Linux yet.

- **Bring-up:** koffi was bumped to 2.16.3, because glibc 2.43 rejects the old binary's executable stack. The setup is
  in [linux-development.md](../linux-development.md).
- **Platform layer:**
  - `src/shared/platform.ts` gives platform identity and `pathsAreCaseInsensitive`.
  - `src/shared/platform-features.ts` is one feature table, read through `getPlatformFeature`.
  - A local ESLint rule caps `process.platform` checks per file, with an allowlist that only shrinks.
- **Startup blockers fixed:**
  - POSIX paths and `file:///` URLs open;
  - the launcher pipe is a Unix socket in `$XDG_RUNTIME_DIR` off Windows, with stale-socket reclaim;
  - the renderer and the first-paint theme script take the data folder from Electron;
  - the taskbar identity calls run only on Windows;
  - Mneme and snip are gated in the main process.
- **Runtime discovery:** the pass ([runtime-findings.md](../reviews/archive/multiplatform-2026-11/runtime-findings.md),
  R-1…R-10) adjusted roadmap phases 1–2.
- **Fixed from the findings:**
  - an open native dialog no longer breaks window-routed MCP calls on Linux, because the tracker no longer reads the
    Windows window handle there;
  - `boards.createShortcut` is gated;
  - the UI test runner launches its app on Linux: Electron's main process sets `CHROME_DESKTOP`, and an app spawned
    with it inherited dies at startup, so the launcher removes it. `core/smoke` passes in WSL.
- **Checks:** Windows was re-checked on every task: typecheck, lint and the affected `test:ui` areas.
- **Open, all for Phase 1–2:**
  - the rest of the UI suite on Linux;
  - a named profile, a board window and an unset `XDG_RUNTIME_DIR` on Linux;
  - the tray (close-to-tray);
  - emoji fonts;
  - the Windows native-dialog checks by hand.
- **Completion skills:** run by Codex (Luna).

Epic document: [EPIC-212](EPIC-212.md).

- [x] **Linux development environment and first launch (US-2198).**
- [x] **Platform layer (US-2199).**
- [x] **Startup blockers (US-2200).**
- [x] **Runtime discovery pass (US-2201).**
- [x] **Native-dialog tracker and board shortcut on Linux (US-2202).**
- [x] **UI test runner launches the app on Linux (US-2203).**

## EPIC-211 — Tests in an unseen window (locked screen, other virtual desktop, minimized)

Completed 2026-11-24. A window that is open when Windows locks, when the user switches desktops, or when it is
minimized is marked hidden by Chromium: no animation frames, timers at about 1 s, stale screenshots. The US-2184 POC
measured this and proved the fixes. Unseen mode (`main/unseen-mode.ts`, `main.unseenMode`) turns background throttling
off at runtime; it is on in runner-owned instances and for the length of an `--attach` run. With it on, web pages in a
minimized window report `visible`: the main process rewrites Electron's guest visibility message
(`main/browser/PageVisibilityOverride.ts`, relies on Electron internals — recheck on upgrades, see US-1757) and a
preload shim covers subframes. `main/desktop-awareness.ts` adds `main.session.locked`, `windows[i].desktopVisible` and
a lock/unlock event for agents. Tests that need the OS clipboard, a native dialog or real focus declare
`requires: ["desktop"]` and skip with a reason while locked or unseen. `--desktop <n|name>` opens an owned run's
windows on another virtual desktop without activating them (`main/virtual-desktop-manager.ts` via koffi and
`IVirtualDesktopManager`; guards in `main/test-mode/desktop-placement.ts`). Verified with the user on a real lock, on
desktop 2 (pop-ups, boards, native dialog) and in an installed release build; bugs found then were fixed (nested
pop-ups blocked by the focus guard, `restore()` switching the user's desktop, koffi packaging every platform). Open:
the terminal test "Open terminal here warns when the folder disappears" fails only while locked; unseen mode in
cross-origin iframes is unchecked. Guide: `web-app-tests/unattended-runs.md`. Completion skills by Codex (Luna).
Epic document: [EPIC-211](EPIC-211.md).

- [x] **Investigation + POC (US-2184).**
- [x] **Unseen test mode (US-2192).**
- [x] **Lock awareness (US-2193).**
- [x] **"Needs a visible desktop" test requirement (US-2194).**
- [x] **`--desktop <n|name>` (US-2195).**
- [x] **Guides: unattended runs (US-2196).**
- [x] **Minimized windows report `visible` (US-2197).**

## EPIC-210 — Web-app test feedback, round 2

Completed 2026-11-24. 14 items from rewriting an external pilot suite (233 tests) on 5.0.22, each checked against the
source and routed to a task (replaces the feedback task US-2185). Runner calls now return whole values unless the test
passes `maxLength`, so failure capture and `storageState()` no longer fail on large replies
(`test-host/model-call-options.ts`, `failure-bundle.ts`). `label=` matches a wrapping label's own text, without the
nested control's text (`automation/page-scripts.ts`). Windows can be named (`windows[i].name`, saved across restarts,
shown in the title; `main/window-names.ts`). `--attach --window name:<n>` selects a named window, and
`--window-name <n>` creates or reuses one and keeps it open. The run prints its test window at start. `ctx.waitFor`
takes `{ retryErrors }`; `waitForDownload()` returns `mimeType` and a redacted `url`; `--summary-only` prints just the
summary, which now names the failing step. Calling a page-model member that isn't listed in `aiVision.members` now
hints at the descriptor list. The guide gaps are filled. The "lost trusted click" (item 11) was reproduced on a fixture.
It is an app-readiness race (the click hit a same-named placeholder button), so it was closed without code changes;
the guides advise waiting for the app to be ready. Completion skills by Codex (Luna). Epic document:
[EPIC-210](EPIC-210.md).

- [x] **Runner reads whole values (US-2186).**
- [x] **`label=` uses the label's own text (US-2187).**
- [x] **Lost trusted click after a re-render (US-2188)** — not a Persephone bug; closed with findings.
- [x] **Named test windows (US-2189).**
- [x] **Runner API gaps: `retryErrors`, download MIME/URL, `--summary-only`, member hint (US-2190).**
- [x] **Web-app test guide gaps, round 2 (US-2191).**

## EPIC-209 — Guides and scaffolding for web-app tests

Completed 2026-11-23. Step 7, the last step, of the [web-app testing review](../reviews/archive/web-app-testing-review.md)
roadmap (G5, G7, H3, H4, H5). A temporary extension's `scriptPath` takes a file, an ordered list or a folder (direct
`.js` files in name order), concatenated into one shared scope with errors mapped to `file:line`
(`editors/browser/temporary-extension-sources.ts`). `--reporter json-lines` writes a versioned JSON event stream to
stdout (`run-start`, `test-start`, `test-end`, `hook-failure`, `run-end`); all human output, test `console.*` and an
owned app's stdout go to stderr (`test-host/json-lines-reporter.ts`). `persephone-test --init <folder>` writes a
generic offline starter suite from `assets/test-suite-template/` (loopback fixture page, two-file model, smoke test,
run script, `AGENTS.md`), refuses a non-empty folder, and starts no window (`main/test-mode/init-suite.ts`). New guide
page `web-app-tests/browser-models-and-playwright.md` (matchers, session pages, test-window scope, Playwright →
Persephone table, model vs test) and a "Test models" section in `temporary-site-extensions.md`; stale `allowNavigation`
and hover help text corrected. Bridge 1.63.0. Completion skills by Codex (Luna). Epic document: [EPIC-209](EPIC-209.md).

- [x] **Page model in several files (US-2176).**
- [x] **`--reporter json-lines` on stdout (US-2177).**
- [x] **`persephone-test --init <folder>` starter suite (US-2178).**
- [x] **Web-app test guides and test-model section (US-2179).**

## EPIC-208 — Input fidelity for web-app tests

Completed 2026-11-22. Step 6 of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap (E2, E3,
E5, G2; US-2138 items 5, 10, 17 and the bridge half of 2) plus two EPIC-207 follow-ups. `hover()` forces CSS `:hover`
on the target and its composed ancestors (CDP `CSS.forcePseudoState` in `automation/hover-pseudo-state.ts`, cleared by
`CSS.disable` at the next pointer action); `click` reveals a hover-hidden target once after a "not visible" result
(`hoverFirst: false` opts out) and the error names `hover()`. Trusted locator clicks wait one frame after the move and
re-resolve a target replaced by a hover handler; browser/board left clicks whose press and release produced no
`click` fail with `click-not-dispatched` naming A → B (`checkClick: false` opts out; `automation/lost-click.ts`).
`mouseDown`/`mouseMove`/`mouseUp`/`wheel` on browser, board and `window.screen` (`automation/pointer-actions.ts`), held
buttons and keys released at test end on `ctx.usePage` pages. A page model stays reachable across a same-document
navigation (no clear on `did-start-loading`; a read during a probe waits up to 250 ms). One native lifecycle listener
per WebContents/event (`onWebContentsGone`); a click whose popup closes on press counts as delivered. Fixed an
EPIC-207 regression that stopped every site/temporary extension from injecting. Bridge 1.62.0. Completion skills by
Codex (Luna). Epic document: [EPIC-208](EPIC-208.md).

- [x] **EPIC-207 follow-ups: destroyed-listener leak, click that closes its popup (US-2171).**
- [x] **`hover()` applies CSS `:hover`; click hovers first (US-2172).**
- [x] **Detect a click that produced no `click` (US-2173).**
- [x] **Low-level pointer members (US-2174).**
- [x] **Page model reachable across a same-document navigation (US-2175).**

## EPIC-207 — Page environment for web-app tests

Completed 2026-11-22. Step 5 of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap (F1–F7;
US-2138 items 3 storage half, 9, 19, 20). Init scripts at document start (`addInitScript`/`removeInitScript`/
`clearInitScripts`, CDP `Page.addScriptToEvaluateOnNewDocument` in `cdp/cdp-init-scripts.ts`, restored after a
debugger reattach). Test powers (`storageState`, `waitForDownload`, `route`, `clipboard`) only on pages the agent
opened or `ctx.usePage` adopted (`agentMayUseBrowserTestPower`, hidden runner members `adoptForTestRun`/
`releaseFromTestRun`). `storageState()` (HttpOnly cookies via `Network.getCookies`, current-origin Web Storage) and
`ctx.openBrowser(url, { storageState })` applied before the first page script; state never reaches runner logs,
reports, bundles or the MCP request log. `storage.set/clear`. `waitForDownload()` saves under an app temp root, the
runner copies into the run folder (realpath-confined) and attaches it. Declarative `route`/`unroute`/`unrouteAll` over
CDP `Fetch` (page-scoped, request stage, last route wins; routed outcomes logged as metadata). Page-scoped
`clipboard.arm/readText/writeText` (page-side recorder, never an OS clipboard read). `clock.install/fastForward/
uninstall` (time keeps flowing). Bridge 1.61.0. Completion skills by Codex (Luna). Epic document:
[EPIC-207](EPIC-207.md).

- [x] **Init scripts at document start (US-2165).**
- [x] **Storage state and storage helpers (US-2166).**
- [x] **Captured downloads (US-2167).**
- [x] **Declarative request routing (US-2168).**
- [x] **Page-scoped clipboard (US-2169).**
- [x] **Fake clock (US-2170).**

## EPIC-206 — Locators for browser automation

Completed 2026-11-22. Step 4 of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap (D0–D5,
G6). Every caller-supplied selector now resolves through one page-side grammar (`resolveCandidates` in
`automation/page-scripts.ts`) and one host entry (`automation/selector-execution.ts`); `fullscreen(selector)` stays
a CSS-only main-process exception. Engines `role=` (role, name and states from Chromium's accessibility tree, so they
agree with the snapshot), `label=`, `placeholder=`, `testid=`, `title=`, `alt=`, `ref=` and the existing `text=`;
`>>` chaining, `nth=N`, `:has-text()`/`:visible` CSS suffixes, and a JSON-safe object form compiled to the same
grammar. Page models get `runtime.ref` (ordinary `e<id>` refs, clicked with trusted input), `visible`,
`accessibleName`, `setValue`, `waitFor`, `afterReturn`. Locator reads `count`, `isVisible`, `isEnabled`,
`isChecked`, `innerText`, `allInnerTexts`, `boundingBox`, bulk `query(locator, { fields })`, and
`waitForFunction`. Bridge 1.60.0. `[include-hidden]` adds nothing in practice (Chromium's AX query omits hidden
nodes). Completion skills by Codex (Luna). Epic document: [EPIC-206](EPIC-206.md).

- [x] **One selector resolution path (US-2160).**
- [x] **Selector engines (US-2161).**
- [x] **Chaining, filters and the object form (US-2162).**
- [x] **Model refs and runtime helpers (US-2163).**
- [x] **Locator read members and waitForFunction (US-2164).**

## EPIC-205 — Test structure for web-app tests

Completed 2026-11-22. Step 3 of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap (B2, B4,
B7, and the `waitFor` message of US-2138 item 24). `ctx.expect.poll(fn, { timeout, interval, message })` takes every
matcher including `.not`; an error from the callback (a member that is not there yet) counts as "not yet", and a
timeout shows the message, the expected side and the last actual value or error. `ctx.waitFor` takes `message`. One
poll loop (`src/test-host/poll.ts`) serves both. Every test attempt is bounded: default 300 000 ms, `--test-timeout
<ms>` (0 = none), per-test `{ timeout }`, all scaled by `--timeout-scale`; a timed-out attempt reports `Test timed out
after N ms; last step: …`, its abandoned body's later calls are refused, and failure capture, `afterEach` and cleanup
still run. Test files can export `beforeAll`, `beforeEach`, `afterEach`, `afterAll`; a failing `beforeAll` is one
located `<beforeAll>` failure and the file's tests are `not-run`. `runner.ts` shrank from 286 to 151 lines
(`test-file-run.ts`, `test-result.ts`, `file-hooks.ts`, `file-hook-run.ts`). Completion skills by Codex (Luna).
Epic document: [EPIC-205](EPIC-205.md).

- [x] **Polling assertions and wait messages (US-2157).**
- [x] **Per-test timeout (US-2158).**
- [x] **File-level hooks (US-2159).**

## EPIC-204 — Test window and session pages for web-app tests

Completed 2026-11-22. Step 2 of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap (A1, A2,
A3, A4, C1, C2). `--attach` opens its own test window (`windows.createTestWindow`, closed and forgotten at run
end) or uses one picked with `--window <index or title>`; every runner and test call is scoped to it by
`src/test-host/test-window.ts`, and `ctx.root` reaches the whole app. Window indexes are allocated
monotonically. Cleanup closes menus and dialogs again, only in the test window. Attention from another window and a
closed or replaced test window are an **environment stop** (exit 3, `not-run` tests, cause in the reports;
runner bookkeeping reads are retried, test calls never replayed). `ctx.usePage({ url, title })` adopts an open,
signed-in page in the test window and never closes it. A failed test captures the pages under test (never the window
in attached runs) and writes a failure bundle (URL, title, page errors, console errors, failed requests; no headers
or bodies, query values redacted). The web-app test guide became a hub with two pages. Completion skills by Codex
(Luna). Epic document: [EPIC-204](EPIC-204.md).

- [x] **Runner test window for attached runs (US-2153).**
- [x] **Attention from other windows: retry, then environment stop (US-2154).**
- [x] **Session pages: `ctx.usePage` (US-2155).**
- [x] **Failure capture of pages under test and failure bundle (US-2156).**

## EPIC-203 — Browser automation fixes for web-app tests

Completed 2026-11-22. Step 1b of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap
(E1, E4, E6, E7, G1, G3, G4, H1, H2, A5). Trusted input scrolls a target inside its own scroll containers before the
hit test and names a clipping container when it stays clipped; `focus(locator)` and `{ focus: "focus" }` on keyboard
calls avoid the click; `drag(source, { by })`, an outside `targetPosition`, `steps` and `holdMs`; `clickAt` / `dragTo`
on browser and board pages. Page-model calls report `page-navigated` (or `{ navigated: true }` with the
`allowNavigation` call option), fail a cut reply with `result-truncated` instead of returning 220 of 365 rows, and keep
key order (the sort came from Chromium's CDP by-value transfer; `evaluate` keeps it, documented). The runner reads
models unbounded by default. Hidden Playwright aliases (`dblclick`, `fill`, `press`, `goto`, …) and one-line
suggestions (`getByRole`, `locator`, `waitForLoadState`, …) through `patches/ai-vision+1.4.0.patch`; an automation
right-click no longer opens Persephone's browser menu unless `nativeMenu: true`. Bridge 1.59.0. **Open:** upstream the
ai-vision patch and drop it; `app.call` in scripts and boards has no `allowNavigation`; `evaluate` key order (roadmap
step 4). Completion skills by Codex (Luna). Epic document: [EPIC-203](EPIC-203.md).

- [x] **Browser input: scroll containers, focus, drag by offset, coordinates (US-2150).**
- [x] **Page-model replies: navigation, truncation, key order (US-2151).**
- [x] **Playwright names, "did you mean", automation right-click (US-2152).**

## EPIC-202 — Web-app test runner fixes

Completed 2026-11-22. Step 1a of the [web-app testing review](../reviews/archive/web-app-testing-review.md) roadmap
(B1, B3, B5, B6, C3, C4, C5), all in `src/test-host/`. `ctx.expect` has the Jest/Playwright matcher set, `.not` and
`expect(value, message)` (`src/test-host/expect.ts`); an unknown matcher lists the supported ones and a stand-in is
refused with "await it first". `test.skip`, `test.only` and `test.fails(name, fn, { reason })`; new statuses
`expected-failure`, `unexpected-pass` (fails the run) and `flaky`; `--retries <n>` (each attempt fully set up and
cleaned, `src/test-host/test-attempt.ts`) and `--grep <regex>`. The runner asks for `hints: "never"`; an unknown member
without a close suggestion adds `List members: ctx.call("<path>.$help")`. Results carry the test file's `file:line`
(`src/test-host/source-location.ts`) and the console ends with a `Summary:` block. **Deviation:** no full member list
in `tests.log` (not available with `hints: "never"`). **Open:** no `--help` in the Rust `persephone-test` launcher;
the integration suite's own `test()` has no modifiers. Completion skills by Codex (Luna). Epic document:
[EPIC-202](EPIC-202.md).

- [x] **Complete the `expect` matcher set (US-2147).**
- [x] **Test modifiers, `--grep` and `--retries` (US-2148).**
- [x] **Short, located failures (US-2149).**

## EPIC-201 — Board data and network isolation

Completed 2026-11-19. Board services get a profile-scoped data folder in `PERSEPHONE_BOARD_DATA`
(`src/main/board-process-environment.ts`, `src/shared/board/board-data-id.ts`). The default profile keeps
`%LOCALAPPDATA%\Persephone\board-data`; named and test profiles use `<userData>\board-data`. Nothing is migrated or deleted.
Translate, Agent Chat and the speech boards use it and fall back on an older Persephone. `network: false` is documented,
not enforced, for services: the permissions guide and the trust dialog now say a service or a started program can use
files and the network. Translate no longer goes online when it opens. Torrent Viewer inspects a `.torrent` offline and
joins the swarm only on open or download. Test instances run board processes in an environment sandbox: profile-local
home, app-data, Claude and Codex config, a system-only `PATH` plus `test-bin\node.cmd`, and no `CLAUDECODE` /
`CLAUDE_CODE_*`. New tests cover Translate, Torrent Viewer and Agent Chat. **Board fix:** Agent Chat's "no CLI" message
could never appear (1.5.1). Boards are on `persephone-boards` `develop` (3f1f573), unpublished: translate 1.0.2,
claude-agent 1.5.1, torrent-viewer 1.11.0, speech-to-text 1.5.1, text-to-speech 1.1.1. **Open:** the Agent Chat
`send` / `messages` / `waitIdle` guide examples were not run live (they need a signed-in CLI); `persephone.execute("cmd.exe
/d /c …")` returns empty output inside a board. Completion skills by Codex (Luna). Epic document: [EPIC-201](EPIC-201.md).

- [x] **Host: profile-scoped data root for board services (US-2132).**
- [x] **Boards use the host data root (US-2133).**
- [x] **Network honesty: `network: false` and services (US-2134).**
- [x] **Torrent Viewer: offline metadata mode (US-2135).**
- [x] **Test mode: environment sandbox for board processes (US-2136).**

## EPIC-200 — Published boards: bugs and documentation found by the UI test roadmap

Completed 2026-11-19. Board fixes in `persephone-boards` (`develop`, 51505fa, unpublished), tracked here.
**Fixed:** Theme Editor `previewStatus.pending` now settles; Audio Player playlist `next()`, plus `previous()` and a
documented light mode without a model; PowerPoint Viewer reports parse errors as `editor.app.error` (partial decks keep
the slides read) instead of an empty deck. **Docs:** five board `CLAUDE.md` / README files corrected; agent guides gained
result examples, 1-based notes and a model-coverage table (also in `published-boards.md`). Sixteen boards got one patch
bump each (listed in the epic). Agent Chat result examples moved to EPIC-201. Completion skills by Codex (Luna). Epic
document: [EPIC-200](EPIC-200.md).

- [x] **Theme Editor: `previewStatus.pending` never settles (US-2127).**
- [x] **Audio Player: playlist `next()`, light-mode model, `previous()` (US-2128).**
- [x] **PowerPoint Viewer: report parse errors instead of an empty deck (US-2129).**
- [x] **Board docs that disagree with the board (US-2130).**
- [x] **Agent guides: result shapes and model coverage (US-2131).**

## EPIC-199 — Agent surface fixes from the ai-vision feedback log

Completed 2026-11-19. Fixes for the agent problems that recurred across the UI test roadmap
([ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md)). Interactive snapshots name icon buttons and tree rows the way
a user sees them, and menus carry ids. `$help` gives return types and lists every member and option (a
`describe-tables-check` runs in lint). `pressKey` reaches main-process shortcuts (`src/main/cdp-key-input.ts`).
`pages.openFolder` and `pages[id].save()` close two call gaps. Error codes survive `call` in every namespace through
`ai-vision` 1.4.0 (`Error [<code>]: …`; the capability-only `[code: …]` wrapper is gone). The test host keeps strings as
strings (`persephone/resultType`), and `web-app-tests.md` has one section of boundary rules. Guides and `$help` were
swept for the open doc entries. Grid: inserting while sorted or filtered is documented as it works (before the focused
row in file order), closing the EPIC-187 decision. **Open:** a board's `persephone.call()` still drops error codes (needs a
`BOARD_BRIDGE_VERSION` bump); a Ctrl/Alt shortcut followed at once by typing may reach the app out of order.
Final run (dev, 2026-11-19, about 23 minutes), 544 tests: 534 passed, 1 failed, 9 skipped; the failure (a popup navigation wait in `browser/popups`) passed on re-run, 19/19, and no known failures remain. Completion skills by Codex (Luna). Epic document: [EPIC-199](EPIC-199.md).

- [x] **Snapshot names: icon buttons, tree rows, menu ids, missing `data-name`s (US-2121).**
- [x] **`$help` return types and member drift (US-2122).**
- [x] **`pressKey` reaches main-process shortcuts (US-2123).**
- [x] **Call gaps: open a folder, save any page, error codes everywhere (US-2124).**
- [x] **Test host value fidelity and call options (US-2125).**
- [x] **Guide and `$help` sweep for the open doc entries (US-2126).**

## EPIC-198 — UI test coverage, phase 9b: services, processes, terminal and proxy

Completed 2026-11-18. Phase 9b of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md), its last phase: 28 new
tests in `integration-test/tests/capabilities/`: translate (4) and speech (2) with offline fixture providers (Monaco
Translate text, browser page translation and restore, a failing provider, `speech.synthesize` discovery and agent
calls), proc (6: one-shot, streaming, stdin/cwd/env, `shell: false`, spawn failure, kill), terminal (2: "Open Terminal
here" with a fixture `.cmd` that exits, the "Not a folder" warning), module-service (6: lazy start, channel round
trip, surviving the last page, two-page sharing, settings, crash budget and Board Info) and proxy (8: `app.fetch`
through test-host SOCKS5 and HTTP CONNECT proxies, credentials, remote name resolution, fail-closed, a proxied default
browser profile). Codex (Luna) planned and wrote the tests; Claude reviewed, ran and triaged, and recorded 19 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Fixed:** capability errors keep their code over `call`
(`[code: <code>]` suffix, `error.code` in tests; US-2120); the main process no longer shows an EPIPE dialog when its
console has closed (orchestrator fix, same commit). **Open:** legacy `serviceInterfaces` ignore board compatibility
while the capability registry applies it; codes still lost in other namespaces (`ai-vision` resolver); small reach gaps
(menu-bar terminal item id, translation popover `data-name`, `proc.$help` handle members, `app.fetch` in the
app-object guide); carried over: the EPIC-187 grid decision, the EPIC-194 Theme Editor and EPIC-197 Audio Player board
bugs. **Uncovered:** terminal auto-detection, downloads and real engines, the egress-IP dialog, HTTPS through a proxy,
named proxied profiles, Tor. Final launched run (`--with git,mneme`), 525 tests: 520 passed, 3 failed (the three
carried-over items), 2 skipped (Tor). Completion skills by Codex (Luna). Epic document: [EPIC-198](EPIC-198.md).

- [x] **Tests: translation and speech services (US-2116).**
- [x] **Tests: `app.proc` and terminal (US-2117).**
- [x] **Tests: module service (US-2118).**
- [x] **Tests: proxy and tunnel (US-2119).**
- [x] **Error codes over `call` (US-2120).**

## EPIC-197 — UI test coverage, phase 8d: published audio and speech boards

Completed 2026-11-18. Phase 8d of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 19 new tests.
**Added:** test instances get a profile-local `%LOCALAPPDATA%` (`src/main/test-mode/local-app-data.ts`, set before any
child process starts), so the Speech to Text, Text to Speech and Wake Word services keep their data in the test
profile; a guard test checks a board service sees it. `--open`/attach instances are not test instances, so every test
here requires `launch`. Tests in `integration-test/tests/published-boards/`: audio-player (4, synthetic WAVs, an
`.m3u` and a catalog written at test start), speech-to-text (6) and text-to-speech (4) in their not-installed state
(no download is ever clicked), wake-word (4, the fake microphone's synthetic signal is rejected and nothing is stored).
Codex (Luna) planned and wrote the tests; Claude reviewed, ran and triaged, and recorded 10 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Fixed:** boolean and folder board settings had no
`data-name="board-setting-<id>"`. **Open:** Audio Player board bug (`editor.app.next()` replaces an imported playlist
with a one-item source queue, `audio-player/ai-vision.js:222`, `app.js:122-131`; its test stays failing); coded errors
lose their code over `call` (`call-tools.ts` `toCallResult`); board doc notes for the owner (wake-word README's
loudness gate, Audio Player light mode has no model); carried over: the EPIC-187 grid decision and the EPIC-194 Theme
Editor board bug. **Uncovered:** transcription, synthesis and wake detection (model downloads, real speech), installs,
Audio Player folder import, catalog edits and PLS. Final launched run (`--with git,mneme`), 497 tests: 492 passed,
3 failed (the three open board/decision items), 2 skipped (Tor). Next: Phase 9b, the last phase. Completion skills by
Codex (Luna). Epic document: [EPIC-197](EPIC-197.md).

- [x] **Profile-local `%LOCALAPPDATA%` in test instances (US-2112).**
- [x] **Tests: Audio Player (US-2113).**
- [x] **Tests: Speech to Text, Text to Speech (US-2114).**
- [x] **Tests: Wake Word (US-2115).**

## EPIC-196 — UI test coverage, phase 9a: audio capture source, audio and voice typing

Completed 2026-11-18. Phase 9a of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md); Phase 9 was split,
and 9b keeps the speech and translation services, the terminal, `app.proc`, the module service and the proxy/tunnel.
**Added:** a file-backed capture source for test instances. `src/main/test-mode/media-capture.ts` turns on Chromium's
fake media device and `mute-audio` in every test instance, and the suite feeds the fake microphone a generated WAV
(`PERSEPHONE_TEST_AUDIO_CAPTURE_FILE`, owned launches only). Probes showed the fake device also replaces Windows
loopback, so no test reads a real microphone, speaker or system mix; capture tests require `launch`, so attach never
runs them. 14 new tests in the new `capabilities` area: `audio@1` capture (default, raw, shared consumers, computer
capture, `cancelComputerAudio`), playback, rejected input, the mute lease and header indicators (11), window recording
(1), and the Transcript toolbar with an offline `speech.transcribe` fixture provider (2). Board test helpers moved to
`tests/helpers/boards.mjs`. Codex (Luna) planned and wrote the tests; Claude reviewed, ran and triaged, and recorded
11 cases in [ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Fixed:** `agents/audio.md` said every capture
chunk is 6,400 bytes; a discontinuity flushes a shorter one. No product bug found. **Open:** the EPIC-187 grid decision
and the EPIC-194 Theme Editor board bug (carried over). **Uncovered:** voice typing through its shortcut (CDP keys from
`window.screen.pressKey` never reach the main-process `before-input-event`; delivering them through
`webContents.sendInputEvent` is proposed), its overlay and missing-provider alert; Transcript's computer and Both
modes; recording pause/resume and page regions. Final launched run (`--with git,mneme`), 478 tests: 474 passed,
2 failed (both carried over), 2 skipped (Tor). Next: Phase 9b or Phase 8d. Completion skills by Codex (Luna). Epic
document: [EPIC-196](EPIC-196.md).

- [x] **File-backed capture source, test mode (US-2109).**
- [x] **Tests: `audio@1`, global mute, window recording (US-2110).**
- [x] **Tests: voice typing / Transcript (US-2111).**

## EPIC-195 — UI test coverage, phase 8c: published agent tools

Completed 2026-11-18. Phase 8c of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 10 new tests in
`integration-test/tests/published-boards/` for agent-log-viewer (3, from synthetic Claude Code and Codex logs written at
test start) and aivision-explorer (7, each display checked against the same `call`). Codex (Luna) planned and wrote the
tests blind; Claude reviewed, ran and triaged, and recorded 15 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Test support:** the published-board copy skips git-ignored
runtime files (`ui.log`, Agent Log Viewer's `cache/`), which hold data from the user's own sessions. **Fixed:** a
board's `persephone.call("events.wait")` started at cursor 0 on every call and returned the oldest retained event, so a
board's live event feed never saw a new one; each board frame now keeps its own cursor. **Open:** the EPIC-187 grid
row-insertion decision; the EPIC-194 Theme Editor board bug; `persephone-boards` doc defects for the board owner
(aivision-explorer `CLAUDE.md` versions and `editor.app` note, agent-log-viewer record shapes). **Uncovered:**
claude-agent (opening it reads the user's real `~/.claude/projects`, resolves the real CLIs from `PATH` and stores data
in the real `%LOCALAPPDATA%`; a test-mode environment sandbox for board processes is proposed); Agent Log Viewer's
folder session list (native picker only) and cost setting (no call route sets a board setting); the Explorer's
never-activated-page hint. Final launched run (`--with git,mneme`), 464 tests: 460 passed, 2 failed (both carried
over), 2 skipped (Tor). Phase 8d (audio and speech) is next. Completion skills by Codex (Luna). Epic document:
[EPIC-195](EPIC-195.md).

- [x] **Copy filter; tests: Agent Log Viewer (US-2107).**
- [x] **Tests: AiVision Explorer (US-2108).**

## EPIC-194 — UI test coverage, phase 8b: published apps

Completed 2026-11-18. Phase 8b of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 21 new tests in
`integration-test/tests/published-boards/` for six app boards of the `persephone-boards` checkout (todo, notebook,
force-graph, theme-editor, chess, gem-keep). File boards open through `openPublishedSample`; boards without a file type
through the new area helper `openPublishedBoard`. Samples are synthetic (committed Todo and Notebook files, graphs
written at test start). Codex (Luna) planned and wrote the tests blind; Claude reviewed, ran and triaged, and recorded
13 cases in [ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Call gap closed:** the test `ctx` could not
assign a writable property; `ctx.set(path, value)` sends the assignment, and assigning through `ctx.app` now throws.
**Fixed:** `call` reported any result object with `pending: true` (a board model's status) as a still-running script,
so it could not be read. **Open:** the EPIC-187 grid row-insertion decision; `persephone-boards` defects for the board
owner (theme-editor `previewStatus.pending` never settles, `theme-editor/app.js:1283-1312`, its test stays failing;
notebook `CLAUDE.md` calls the implemented `nav.js` a placeholder; translate goes online on open and stores data in
the real `%LOCALAPPDATA%`). **Uncovered:** Translate (network and user data folder), plus drag-and-drop, native file
dialogs, canvas interaction and timing-dependent gameplay. Final launched run (`--with git,mneme`), 454 tests: 450
passed, 2 failed (grid decision, theme-editor board bug), 2 skipped (Tor); the area reran with the same result. Phase
8c (agent tools) is next. Completion skills by Codex (Luna). Epic document: [EPIC-194](EPIC-194.md).

- [x] **Tests: Todo, Notebook (US-2104).**
- [x] **Helper; tests: Force Graph, Theme Editor (US-2105).**
- [x] **Tests: Chess, Gem Keep (US-2106).**

## EPIC-193 — UI test coverage, phase 8a: published document viewers

Completed 2026-11-18. Phase 8a of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 30 new tests in
`integration-test/tests/published-boards/` for nine boards of the `persephone-boards` checkout (pdf, drawio, word,
excel, powerpoint, font, pe, cert, sqlite viewers), registered with EPIC-192's helper and opened through
`pages.openFile` by the area helper `openPublishedSample`. Every sample is synthetic: PDF, Office ZIP packages and a
PE32+ image are built at test start; a generated SQLite database, a two-page `.drawio`, a self-signed certificate with a
fake subject and the MIT-licensed KaTeX Main font are committed. Codex (Luna) planned and wrote the tests blind;
Claude reviewed, ran and triaged, and recorded 10 cases in [ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md).
**Fixed:** the intermittent EPIC-185 env-vars test had two product causes: the Environment Variables editor lost the
last edit on close + Save (pending serialize now flushed in `confirmRelease`, as in LinkEditor), and trusted clicks did
not scroll an element clipped by a scrolling panel (`automation/locator.ts`). The published-board copy's `rm` retries
while a closed board's process releases its files. **Open:** the EPIC-187 grid row-insertion decision; four
`persephone-boards` doc/UI defects for the board owner (pdf-viewer priority note, torrent-viewer DHT wording,
powerpoint-viewer silent parse failure, pe-viewer plural); an occasional app launch that never reaches MCP.
**Uncovered:** Torrent Viewer (opening starts DHT discovery), plus each viewer's secondary formats and exports. Final
launched run (`--with git,mneme`), 433 tests: 430 passed, 1 failed (grid decision), 2 skipped (Tor). Phase 8b (apps) is
next. Completion skills by Codex (Luna). Epic document: [EPIC-193](EPIC-193.md).

- [x] **Area helper; tests: PDF Viewer, draw.io Viewer (US-2100).**
- [x] **Tests: Word, Excel, PowerPoint viewers (US-2101).**
- [x] **Tests: Font, PE, Certificate viewers (US-2102).**
- [x] **Tests: SQLite Viewer, Torrent Viewer (US-2103).**

## EPIC-192 — UI test coverage, phase 7b: published-board helper, fake catalog, Excalidraw, REST Client

Completed 2026-11-18. Second half of Phase 7 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 26 new
tests in `integration-test/tests/boards/` (`catalog`, `excalidraw`, `rest-client`, `published`); the suite is 403
tests. Codex (Luna) planned and wrote the tests blind; Claude reviewed, ran and triaged, and recorded 15 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Runner and test support:** a fake published-boards
catalog on the fixture server (`/boards-catalog/`, ZIP archives built at start from `fixtures/boards-catalog/`), read
only by a test instance through `PERSEPHONE_TEST_BOARDS_CATALOG_URL` (loopback only, fail closed); a `/refused` route;
the published-board helper `tests/helpers/published-boards.mjs` with an automatic `published-board-checkout`
requirement that skips with the expected path when `../persephone-boards` is missing. **Fixed:** board automation
during a reload (EPIC-191 open item): `reload()` no longer needs the old frame, frame calls wait for a loading frame,
and a call whose frame is replaced retries once on the new one; the `$help` of a capability `open` method now shows
the `{ pageId?, result }` envelope. The intermittent HTML "Show Resources" test waits for the rendered collection.
**Open:** the EPIC-187 grid row-insertion decision; the intermittent EPIC-185 env-vars test. **Uncovered:** the
catalog's automatic refresh, download cancel, catalog transport failures, the update busy refusal, the Excalidraw
library setting, malformed REST Client collections, cancellation and TLS. Final launched run (`--with git,mneme`): 399
passed, 2 failed, 2 skipped. Phase 8a (published document viewers) is next. Completion skills by Codex (Luna). Epic
document: [EPIC-192](EPIC-192.md).

- [x] **Catalog test support and the published-board helper (US-2095).**
- [x] **Catalog install, update and roll back (US-2096).**
- [x] **Excalidraw (US-2097).**
- [x] **REST Client (US-2098).**
- [x] **Board automation waits for a loading frame (US-2099).**

## EPIC-191 — UI test coverage, phase 7a: board platform (lifecycle, permissions, Board Info, bridge, extensions)

Completed 2026-11-18. First half of Phase 7 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 52 new
tests in the new `integration-test/tests/boards/` area (`lifecycle`, `permissions`, `info`, `bridge`,
`extensions`) with the area helper `tests/boards/helpers.mjs` and fixture boards under
`integration-test/fixtures/boards/<module>/` (one board per folder, trusted through the real dialog); the suite is 377
tests. Codex (Luna) planned and wrote the tests blind; Claude reviewed, ran and triaged, and recorded 21 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Fixed:** `boards.openBoard` opened a second tab for an
open board; a Demo-template board lost its author on a fresh profile, so its settings were rejected; the product test
host failed any step whose string result began with `Error: `. **Call gap closed:** `boards.requestService` /
`startService` / `stopService`. **Guide fixes:** `createBoard`/`openBoard` return shapes, the starter `app.js`, the
`createShortcut` summary. **Open:** the EPIC-187 grid decision; the intermittent EPIC-185 env-vars test (investigated,
not fixed); board automation during a reload rejects or blocks instead of waiting for the frame. **Uncovered:** device
permissions, clipboard read and notifications (feature policies), `openExternal` refusal, native Save dialog, board
window OS focus. Phase 7b (published-board registration helper, fake catalog install, Excalidraw, REST Client) is
next. Final launched run (`--with git,mneme`): 372 passed, 3 failed, 2 skipped; the one new failure was fixed
afterwards and the `boards` area reran green (52 passed). Completion skills by Codex (Luna). Epic document:
[EPIC-191](EPIC-191.md).

- [x] **Board lifecycle (US-2091).**
- [x] **Permissions and Board Info (US-2092).**
- [x] **Bridge (US-2093).**
- [x] **Board extensions (US-2094).**

## EPIC-190 — UI test coverage, phase 6b: browser automation, page models, site extensions, page tools, Tor

Completed 2026-11-18. Second half of Phase 6 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 63 new
tests in `integration-test/tests/browser/` (`automation/input`, `automation/observe`, `page-models`, `site-extensions`,
`page-tools`, `tor`); the `editors/browser` pop-up and temporary-extension tests moved into the `browser` area; the
suite is 325 tests. Codex (Luna) planned and wrote the tests blind; Claude reviewed, ran and triaged, and recorded 25
cases in [ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Runner:** an HTTPS fixture server
(127.0.0.1:17868, committed test-only certificate, `ctx.httpsUrl`), trusted only by test instances through
`PERSEPHONE_TEST_TRUSTED_CERTIFICATES`; the seed sets `link-open-behavior` to `internal-browser`, so tests never open
the OS browser. **Fixed:** `getText`/`getValue`/`getAttribute`/`getHtml`/`exists` were missing from the browser
editor's call tree; `keyDown()` modifiers were forgotten by the next `pressKey()`; text typed right after opening a page
could land in the URL bar (late URL-bar focus); a site action `url` result opening a new tab reported `not-current`.
**Call gap closed:** `waitForURL`/`waitForResponse` accept `{ regex, flags? }`. **EPIC-189 open item closed:** the
bookmarks "bug" was a test reading hidden pooled tree rows. **Open:** the EPIC-187 grid row-insertion decision; the
EPIC-185 env-vars test failed again (intermittent: Settings panel covers the button). **Uncovered:** browser screenshot
results, `window.prompt()` (unavailable in Electron pages), the certificate viewer itself (Phase 8a), cinema mode in
nested frames, Tor through the network (`--with network,tor` plus `PERSEPHONE_TEST_TOR_EXE`). Final launched run
(`--with git,mneme`): 320 passed, 3 failed, 2 skipped; the one new failure (the Ctrl+L test had relied on the URL-bar
focus bug) was fixed afterwards and the browser area rerun green (112 passed, 2 skipped). Completion skills by Codex (Luna). Epic
document: [EPIC-190](EPIC-190.md).

- [x] **HTTPS fixture server and test-instance certificate trust (US-2083).**
- [x] **Move the `editors/browser` tests into the `browser` area (US-2084).**
- [x] **Bookmarks drawer keeps a deleted bookmark: a test bug (US-2085).**
- [x] **Automation input and queries (US-2086).**
- [x] **Automation waits, diagnostics, dialogs and viewport (US-2087).**
- [x] **Page models and WebMCP (US-2088).**
- [x] **Saved site extensions (US-2089).**
- [x] **Certificate view, Show Resources, cinema mode, fullscreen, Tor (US-2090).**

## EPIC-189 — UI test coverage, phase 6a: Browser page

Completed 2026-11-18. First half of Phase 6 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 21 new
tests in the new `integration-test/tests/browser/` area (`navigation`, `tabs`, `profiles`, `downloads`,
`permissions`), all against the runner's fixture server, with a shared `tests/browser/helpers.mjs`; the suite is 262
tests. Codex (Luna) planned and wrote the tests blind; Claude reviewed, ran and triaged, and recorded 26 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Fixed:** `pages[i].editor.reload()` resolved before the
page reloaded and stopped a loading page (EPIC-186 open item); a finished download kept a stale byte count; the
downloads popup rebuilt its rows on every progress event, so a Cancel click could be lost; the Link editor's Tags and
Hostnames lists kept a deleted link. **Runner/app test support:** the fixture server serves real content types and a
`/download` route; a test instance saves downloads to `<profile>/test-downloads` without the Save dialog. **Guide
fixes:** URL-bar suggestions, browser shortcuts not reachable from `pressKey`. **Open:** the bookmarks drawer's
Collections tree keeps a deleted link (test stays failing); the EPIC-187 grid row-insertion decision. **Uncovered:**
keyboard page zoom, search-query filtering and engine URLs (internet), Open in Windows Default App and Show in Folder,
camera and microphone. Phase 6b (automation, site extensions, certificate, Show Resources, cinema mode, Tor) is next.
Final launched run (`--with git,mneme`): 259 passed, 2 failed, 1 skipped. Completion skills by Codex (Luna). Epic
document: [EPIC-189](EPIC-189.md).

- [x] **Browser `reload()` waits for the reloaded page (US-2076).**
- [x] **HTTP fixture server: content types and downloads (US-2077).**
- [x] **Navigation and the URL bar (US-2078).**
- [x] **Inner browser tabs and page zoom (US-2079).**
- [x] **Profiles, Incognito and bookmarks (US-2080).**
- [x] **Downloads (US-2081).**
- [x] **Site permissions and blocked pop-ups (US-2082).**

## EPIC-188 — UI test coverage, phase 5b: clipboard, MCP inspector, Folder View, agent tools, Git, Mneme

Completed 2026-11-18. Second half of Phase 5 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 20 new
tests in `integration-test/tests/tools/` (`clipboard`, `mcp-inspector`, `agent-tools`, `git` with `requires: ["git"]`,
`mneme` with `requires: ["mneme"]`) and `integration-test/tests/editors/folder/`; the suite is 241 tests. Codex (Luna)
planned and wrote every test blind; Claude reviewed, ran and triaged, and recorded 24 cases in
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md). **Runner fix (EPIC-187 leftover):** per-test cleanup now
discards a test's own unsaved pages, dismisses a leftover renderer dialog or popup menu (failing the test that left it),
and closes editorless workspace pages, so one stray dialog no longer fails the rest of a module. **App bug fixed:**
stopping Mneme while its page loaded the status showed "Mneme status failed: Connection closed". **Guide fix:**
`folder.md` says a subfolder inherits its parent's layout. **Open:** the EPIC-187 grid row-insertion decision and the
EPIC-185 env-vars failure are carried over. **Uncovered:** Git Pull/Push and remembered layout, Mneme vector/hybrid
search and model download, Mneme's native Add root picker. Final launched run (`--with git,mneme`): 238 passed, 2
failed, 1 skipped. Completion skills by Codex (Luna). Epic document: [EPIC-188](EPIC-188.md).

- [x] **Runner cleanup answers a stray "Unsaved Changes" dialog (US-2069).**
- [x] **Clipboard history (US-2070).**
- [x] **MCP Inspector (US-2071).**
- [x] **Folder View (US-2072).**
- [x] **Agent tools and toolset editor (US-2073).**
- [x] **Git Tree (US-2074).**
- [x] **Mneme (US-2075).**

## EPIC-187 — UI test coverage, phase 5a: Grid, Settings, Tools hub, About

Completed 2026-11-18. First half of Phase 5 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 33 new
tests, 16 in `integration-test/tests/editors/grid/` and 17 in the new `tools` area (`settings-page`, `tools-hub`,
`guides`); the suite is 221 tests. First coverage epic on the product runner: Codex (Luna) planned and wrote every test
blind (it cannot start the app), Claude ran and triaged, and every wrong guess about the API went into
[ai-vision-feedback.md](../reviews/archive/ai-vision-feedback.md) (21 entries). **App bugs fixed:** every app-window highlight
failed because the CSP blocked the overlay's inline script; the Settings scroll-spy stopped following the scroll after
a scroll made while a Content tree jump settled; a JSONL file with a bad line showed a partial table (an edit would
have dropped the rest of the file); a mouse pick in Edit Columns' filter-type list closed the popup. **Runner fix:**
the test app fetched the published-boards catalog from GitHub at every start; the seed now keeps it offline.
**Open:** the guide says sorting or filtering disables grid row insertion, but the editor always allows it (test stays
failing); runner cleanup does not answer a stray "Unsaved Changes" dialog, so one can fail the rest of a module; the
EPIC-185 env-vars failure is carried over. **Uncovered:** grid column drag, populated Search boards filtering, F1's
fallback to the contents. Final launched run (`--with git`): 218 passed, 2 failed, 1 skipped. Completion skills by
Codex (Luna). Epic document: [EPIC-187](EPIC-187.md).

- [x] **Grid editor (US-2065).**
- [x] **Settings page (US-2066).**
- [x] **Tools & Editors hub (US-2067).**
- [x] **About page and guides (US-2068).**

## EPIC-186 — Persephone test runner for web applications

Completed 2026-11-18. `persephone.exe --test <file|folder>` (and the console wrapper `persephone-test.exe`) runs
`.test.mjs` regression checks against the user's own web apps without an LLM: a windowless controller starts a test
host utility process, which launches an owned app instance (or attaches with `--attach`) and drives it over MCP. Tests
use an `app` stand-in that maps property chains to `call` paths, `ctx.openBrowser` with a logged-in browser profile,
per-test cleanup of pages and pop-ups, `report.md|json`, `last-failed.json` / `--rerun-failed`, failure screenshots,
and JSON Lines logs (`tests.log`, `app-main.log`, `app-console.log`, `site-console.log`, `network.log`; no headers or
bodies). Agent guide: `guides/agents/web-app-tests.md`. **Proof:** the 188-test integration suite moved onto the
product runner (`integration-test/run.mjs` is now a wrapper with `--test-setup`, `--test-selection`, `--with`,
`--baseline`) and was rewritten to the `app` object; the final owned run matched the baseline exactly (185 passed, the
known EPIC-185 env-vars failure, 2 opt-in skips). The packaged `--app` target passed smoke and all startup tests.
**App fixes found by the suite:** clicks right after a sidebar panel expands could hit the neighbouring row (actionability
now needs two stable frames); the reported failing step is the step that threw, not a later cleanup step.
**Open:** browser `reload()` resolves before the navigation commits, so a site-extension test can race on fast builds;
the `app` stand-in cannot pass call options (`{ dialog: true }`, `maxLength`), so about 150 test calls keep `ctx.call`;
`--prod` was not run (needs the dev server stopped). Completion skills by Codex (Luna). Epic document:
[EPIC-186](EPIC-186.md).

- [x] **`--test` controller mode (US-2056).**
- [x] **`app` object over `call` paths (US-2057).**
- [x] **Test helpers, results and logs options (US-2058).**
- [x] **Test-mode console and network logs (US-2059).**
- [x] **Agent guide for web-app tests (US-2060).**
- [x] **Integration suite on the product runner (US-2061).**
- [x] **Rewrite `core` and `sidebar` tests (US-2062).**
- [x] **Rewrite `shell` tests (US-2063).**
- [x] **Rewrite `editors` tests (US-2064).**

## EPIC-185 — UI test coverage, phase 4b: viewer editors

Completed 2026-11-17. Second half of Phase 4 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 34 new
tests under `integration-test/tests/editors/` (HTML and SVG preview, Image Viewer, Log View, Link editor, Environment
Variables editor, Video Player); the suite is 158 tests. **Two app bugs fixed:** `openLinks` opened an `Empty` tab
because it never made the Link editor the page's main editor (Show Resources, `app.pages.openLinks`, site-extension
link lists, multi-file drops). A Link editor change made within the 300 ms serialize debounce was lost on close or
editor switch. **Guide fix:** `video.md` now says Open in VLC appears whenever playback fails. Tests generate their own
PNG and WAV files; the only committed binaries are a 74-byte PNG and a 16 KB WAV under `fixtures/http/`. Env-vars tests
point `board-vars.file` at a fixture store and restore it. **Uncovered:** HLS playback (no encoder), Image Save original
and Save as PNG (native dialog only), clipboard contents. Same working model as EPIC-184; completion skills by Codex
(Luna). Epic document: [EPIC-185](EPIC-185.md).

- [x] **HTML and SVG preview (US-2048).**
- [x] **Image Viewer (US-2049).**
- [x] **Log View (US-2050).**
- [x] **Link editor (US-2051).**
- [x] **Environment Variables editor (US-2052).**
- [x] **Video Player (US-2053).**

## EPIC-184 — UI test coverage, phase 4a: text and document editors

Completed 2026-11-17. First half of Phase 4 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 26 new
tests under `integration-test/tests/editors/` (Monaco editing, Markdown preview, Mermaid, compare mode and Git diff,
editor switching), with the area helper in `tests/editors/helpers.mjs`; the suite is 124 tests. **No app bugs found.**
Claude's checks corrected test errors instead: undo back to the saved text keeps `modified` by design, and redo is
`Ctrl+Shift+Z` because `Ctrl+Y` is Delete Line. They also tightened weak assertions. The Git diff test builds its own
repository inside its fixture folder and runs only with `--with git`. **Uncovered:** Mermaid copy-to-clipboard
contents (the call completes; the clipboard image is not read back). The viewer editors follow in phase 4b. Same working
model as EPIC-183; completion skills by Codex (Luna). Epic document: [EPIC-184](EPIC-184.md).

- [x] **Text editor (US-2043).**
- [x] **Markdown preview (US-2044).**
- [x] **Mermaid (US-2045).**
- [x] **Compare and Git diff (US-2046).**
- [x] **Editor switching (US-2047).**

## EPIC-183 — UI test coverage, phase 3: page sidebar and Explorer

Completed 2026-11-17. Phase 3 of the [UI test coverage roadmap](../reviews/archive/ui-test-roadmap.md): 16 new tests under
`integration-test/tests/sidebar/` (Explorer, Search, Open Tabs / Recent Files / Script Library / Tools & Editors /
Boards / Clipboard panels, external file watching and zip archives) with shared helpers in
`tests/helpers/sidebar-helpers.mjs`; the suite is 103 tests. **App bugs found and fixed:** `window.screen.drag` on an
Explorer file row froze the app (the row handed the drag to the native `webContents.startDrag`, whose modal loop blocks
the main process until a real mouse release; app-window drags now fail fast with a clear error, and the tree and the
file-drag handoff respect `defaultPrevented`); the Open Tabs list stopped showing new pages (it mutated one props object
in place, so `ListBoxModel.update` saw no change; it now passes a fresh object). **Dev-tooling fix:** the Vite watcher
held handles on test folders, leaving renamed-then-deleted folders "delete pending" (EPERM on profile reset);
`vite.renderer.config.ts` now ignores `integration-test/**`. **Uncovered:** drag-drop between Explorer folders (no
synthetic drag in the app window), closing a page from Open Tabs (no close action). Same working model as EPIC-182;
completion skills by Codex (Luna). Epic document: [EPIC-183](EPIC-183.md).

- [x] **Explorer panel (US-2039).**
- [x] **Search panel (US-2040).**
- [x] **Other sidebar panels (US-2041).**
- [x] **Watching and archives (US-2042).**

