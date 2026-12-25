# EPIC-284: Scripts and automation (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-25
**Completed:** 2026-12-25

## Overview

Roadmap item 1.11 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details: [07-scripting-agent-surface.md](../reviews/code-review-2026-12-24/07-scripting-agent-surface.md)
and [06-automation-testing.md](../reviews/code-review-2026-12-24/06-automation-testing.md)): SCR2-1, SCR2-3 and AUT2-4 with the SCR2 and AUT2 bugs that are still open.

**The rule of this epic:** what the documents promise is what happens. A documented member exists, a log line that was written is shown, input reaches the element that was named, a wait ends when
it says, and a test run says why it failed.

## Goals

- A script has every member that the `call` tree offers, unless the difference is decided and written down; lint finds the next drift.
- The Log View shows every line that another program, a script or the user writes, and never writes an old entry over a newer line.
- Keys and text reach the named element, in the main frame and in every iframe; a field that cannot take text says so.
- No wait lasts longer than its own timeout, and no finished navigation is missed.
- A crash of the tested app, a saved failure that did not run, and the user's own Git settings no longer mislead a test run.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2627](../tasks/US-2627-script-members/README.md) | Scripts get the members of the `call` tree | SCR2-1, SCR2-B2, SCR-7 | Done |
| [US-2628](../tasks/US-2628-log-view-lines/README.md) | The Log View keeps every line | SCR2-3, SCR2-B3, SCR2-B6 | Done |
| [US-2629](../tasks/US-2629-script-output/README.md) | Script console, results and workers | SCR2-B7 (part), console forwarding, small items | Done |
| [US-2630](../tasks/US-2630-mcp-inspector-and-server/README.md) | MCP Inspector arguments, MCP server restart | SCR2-B5, SCR2-B7 (part), small items | Done |
| [US-2631](../tasks/US-2631-keys-and-typing/README.md) | Keys and typing reach the named element | AUT2-4, AUT2-B1, B2, B7 | Done |
| [US-2632](../tasks/US-2632-waits-end/README.md) | Waits end when they should | AUT2-B3, B6 | Done |
| [US-2633](../tasks/US-2633-honest-test-runs/README.md) | Test runs say what happened | AUT2-B5, B8, B9 | Done |

Not here: AUT2-1 to AUT2-3 (roadmap 2.2); AUT2-5, SCR-4, 5, 9, 10 and AUT-3, 4, 8, 10, 11 (backlog).

## Design (binding for the tasks)

### US-2627: members

- A member is a real getter or method of the object. `provide` stays only for values that the script API must not have, and each of those has an entry with a reason in `MEMBER_ALLOWLIST`.
- `elements` and `highlight` come from one place for the editor facades (`EditorFacadeBase` or one small class under it, only for facades that declare elements) and one small base for the page
  nodes; both build them with `createElements`, with the same scope and options as today. If the descriptor offers them, the object has them and the `.d.ts` types them, through one shared interface.
- `PagePanelsNode` has a real getter for each panel name. `page-panels.ts` is split by kind only as far as this needs: one file for each panel kind, so that each class can say
  `implements IExplorerPanel` and so on. The answers do not change.
- Every facade and page node says `implements I…`. A type that does not fit is corrected on the side that is wrong at run time.
- **Private pages:** the `call` tree stops at `restricted` of the page; a script reads the object directly. Each member that becomes real asks the same question before it answers: an agent caller
  (`isAgentCaller`: `script.execute` of an agent, and a board) is refused with the same coded error for a session-only page and for a private browser page that it may not access. The user's own
  script is not refused. The task document holds a table: member, who can reach it today, what guards it, what guards it afterwards.
- Mneme, settings and secrets members do not become reachable: a member behind `provide` in `ai-vision/namespaces/` stays there.
- The descriptor output for agents (`$help`, summaries, members, children) is compared before and after with a script; each difference is intended and listed.
- `describe-tables-check.mjs` also covers the page nodes, the generated element members, and `provide` against the allow-list. It is shown to fail when a member is removed on one side.

### US-2628: the Log View

- `JsonlLogDocument` keeps the text that its entries stand for. `sync(content)` answers one question: is the new text the old text plus something? If the old text ended with a newline, or the added
  part starts with one, only the rest is parsed; else everything is parsed. A line that cannot be read is skipped and named. The result always carries the current error, and the editor sets it in one place.
- **A line that cannot be read does not hide the others:** when there are entries, the list stays and the message stands below it. This is also the state of a last line that is half written.
- **Lines and entries are matched by position** (each entry knows where its line starts), not by the first line with the same id, because a program that starts again writes the ids 1, 2, 3 again.
- **An entry never overwrites a line that somebody else changed.** After a full parse the entries are those of the text. A change of an entry that is not written yet survives only when its line is still the line it was made from.
- An append keeps the form of the file: when the text ends with a newline, the new text ends with one too (else the next line of the other program would be glued to it), and CRLF stays CRLF.
- An append costs no parse and no split of the whole text.
- `GridOutputView` computes its columns again when the columns of the entry or the set of field names changed. Widths and order that the user set stay for the columns that are still there.

### US-2629: scripts

- A context has one `console` object from the start. At each call it writes to the native console, captures (agent runs), and forwards to the Log View when `ui` was used, its page is still open and
  forwarding was not prevented. It never opens a page by itself. All methods of the native console exist on it, in agent runs too.
- `convertToText`: a `BigInt` becomes text, a `Map` or `Set` becomes an array, also inside other values. Valid results do not change.
- Worker proxy: `await proxy.count` reads the value; `await proxy` gives the proxy; a call works as before.
- `completeWithPromise` never raises a rejection of its own.
- Smaller items of the report that touch these files.

### US-2630: MCP

- One function reads the type of an argument from a JSON schema, for the form and for the call: a `type` list, `anyOf` / `oneOf` with `null`, a local `$ref`, an `enum`. Anything strange, recursive or
  unknown is a text field and is sent as text; it never throws. Text that is not a number is sent as the user typed it, never as `null`.
- Turning MCP off and on quickly ends with the last wish. A start waits for a running stop, and a stop for a running start.
- The renderer gets the time that is really left, not the full time.
- A failure to save a connection or to list resources is shown.

### US-2631: input

- **A key for an element goes to the frame of that element.** With a frame session, a chord takes the CDP route. The shortcuts that the app itself handles on a browser page (reload, developer tools,
  zoom and whatever `BrowserGuest` handles) stay with the page, wherever the focus is. A chord without a target goes where the focus is, also when that is a cross-site iframe.
- Releasing a modifier reports it as released, for every route.
- `type`, `clear`, `pressKey({ target })` and `focus` act through `actOn`. "Editable" is part of the actionability check: a field that is read-only is waited for (after the focus click, which can unlock it), and the
  timeout says "Element is read-only". A target that can never take text fails at once, with today's texts.
- Unchanged: the focus click has no lost-click check and no held modifiers; plain typing, `slowly`, `submit`, native controls (date, color, range), `contenteditable`, synthetic input.
- Tests: the main frame, a same-site iframe and a cross-site iframe, for the trusted and the synthetic path.

### US-2632: waits

- The main frame is known before lifecycle events are turned on, for both kinds of navigation wait.
- The clock of a wait starts first; arming is part of the wait. A frame that does not answer delays the others by nothing and is skipped. A wait that is cancelled or runs out while it is armed gives that reason.
- No wait succeeds earlier than today: a page that is still loading with a loaded iframe is waited for; a page that had already loaded before the call does not count as a navigation.

### US-2633: test runs

- A call that is waiting when the app exits fails at once: "The app under test exited (code N) during …", with the path of `app-main.log`. Every later call says the same. An exit that the test asked for
  (`restartApp`, a second instance, the end of the run) is not a crash.
- The list of saved failures loses an entry only when that test ran and passed, or when it is known not to exist any more. A test that was skipped or not selected stays. A run that left saved
  failures out says how many. When none of the saved tests exists any more, the run says so once, fails, and clears them.
- The suite also writes its report into `reports/runs/<run-id>/`.
- One `git()` helper for tests: no global or system configuration, no prompts, no signing, no hooks of the user.

## Notes

### 2026-12-25

- Decisions of the review used here: none of D1 to D6 concerns this item.
- Models: Opus 5.6 owns the epic, Sonnet 5.6 subagents plan, implement and run the completion skills.
- AUT2-B1 and AUT2-B6 were only plausible: both were reproduced first. All other findings existed. The part of SCR2-B7 that EPIC-278 fixed holds; it has a guard test now.
- Found on the way and fixed: `ui.preventConsoleLog()` and its siblings never worked; `page.grouped` of a private page that used `ui` was the ordinary Log View; a stale `ref` waited 5 s and hid its
  reason; a field in a disabled `<fieldset>` took text without a word; synthetic `keyDown` / `keyUp` sent a whole press; an arm step of a navigation wait could outlast its timeout; a second suite run that was
  refused by the lock overwrote the report of the running one; the suite did not count an unexpected pass.
- **Differences from the design:** a log line that cannot be read is skipped and named, so an error does not force a full parse. Read-only is waited for after the focus click, because many date and
  login fields unlock on focus. Main decides the way of a key, because only main knows the focused frame.
- **Decisions made in the owner's place:** an agent's or a board's script is now refused for all members of `page.panels`, `page.history` and `page.editorSwitches` of a user's private browser page, also those it
  could read before; `page.panels.rest` is removed (no panel has that name); `console` lines of a script on a private page are not forwarded; of several log entries with one id the newest is
  meant; navigation results keep the `#fragment`; a file that a run could not see (outside the folder, offline) stays in the list of saved failures.
- **New owners:** `page-caller-access.ts` (who may use a private page), `ElementEditorFacade` and `PageElementNode` (`elements`, `highlight`), `ai-vision/panels/`, `JsonlLogDocument.sync` / `append` /
  `writeLines` with `LogViewEditor.takeHostText`, `script-console.ts`, `src/shared/script-values.ts` (a script value as text), `argument-schema.ts` (MCP Inspector), the `lifecycle` queue in
  `mcp-http-server.ts`, `src/main/app-shortcuts.ts` with `keyBelongsToFrame` (`cdp-key-input.ts`), `clickToFocus` and `waitUntilEditable`, `createWait` / `armWithin` (`cdp-waits.ts`),
  `FRAME_ANSWER_LIMIT_MS`, `app-exit.ts` and `src/shared/test-saved-failures.ts` (test runner), `integration-test/tests/helpers/git.mjs`.
- `describe-tables-check.mjs` compares descriptor, class and `.d.ts` in all three directions, for facades and page nodes, and asks a reason for each name that only `provide` serves.
  `src/test-host` is in the strict list. The bridge did not change (1.91.0). No new messages.
- **Checks at the end:** 62 UI tests by name (60 new, 2 rewritten), 0 failed, 0 skipped; 5 of them again with `--prod`. The descriptor output for agents differs only in the `rest` row and one MCP Inspector summary.
  The full suite has not run on this code.
- **Not verified:** a call that waits more than 5 s for a starting window (the remaining time that the renderer gets); a locked encrypted log and the Text side of Compare in the Log View; the voice typing shortcut on a
  browser page with the focus in an iframe; a commit while a navigation wait is being armed; `--keep-open` after the crash change.
