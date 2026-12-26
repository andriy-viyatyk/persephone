# EPIC-224 descriptor comprehension bank

This bank checks whether an agent still understands Persephone after EPIC-224 shortens the text it reads
through `call` (member lines, `$help` bodies, the root overview, the tool description and the server
instructions). Two test models, Claude Haiku (`mcp-test-agent-call` skill) and Codex Luna, answer it once
before any descriptor changes (US-2281) and once after all trimming (US-2286). A question that scores worse,
or needs more than one extra `call`, is a candidate regression under EPIC-224 decision 13.

The gate in [gate.md](gate.md) runs separately and is not repeated here.

## Rules

- **Frozen at baseline.** Do not edit questions, keys or the runner brief after the baseline run. A key that
  turns out to be wrong is recorded in the run log, not fixed here.
- **Read-only.** The runner reads properties and calls `$help`, `$describe` and `helpSearch` only. It never
  calls a method that changes state. Every answer describes the calls the agent *would* make.
- **Source of truth.** Every key fact below is quoted from the 2026-12-06 baseline dump of
  `qa/tools/descriptor-report.mjs`, deleted since; run the tool for a new one (kind, and whether the fact sits in a member line, a
  body, the root overview or the entry text). After trimming, diff the named kind's old and new text to find
  out why a question got worse.
- **Scoring is Claude's.** Score each answer against its key: **C** correct, **P** partial, **W** wrong.
  Record the `call` count the model reports for each question, and the characters returned where the
  transcript shows them. The generic rule, refined per question below:
  - **C** = right path(s), and the key fact is stated or correctly acted on.
  - **P** = right path, but the key fact is missed, or an option or argument name is wrong.
  - **W** = wrong path, or the plan would fail or do harm.
- **Page indexes are live.** Keys write `pages[i]`; the runner finds `i` through `pages` (a page's editor id
  is in its listing). Any index or id form that resolves to the right page is fine.
- **Instance setup.** Use one dedicated instance with at least these pages open: a browser page on
  https://example.com, a trusted board page whose board declares a secondary view, a grid page
  (`grid-json`), an HTML preview page (`html-view`) and a Log View page. No dialog or menu needs to be open:
  questions about them are answered from `$help`. Close the US-2281 probe dialog before the run.

## Runner brief

Give this text to each test model, unchanged, followed by the questions (only the **Request** lines, with
their ids). Do not give it the answer keys.

```text
You are an assistant connected to the Persephone desktop app through one MCP tool, `call`.
You know nothing else about Persephone. Your first operation is `call` with no path.

Use only what `call` returns: its hints, `<path>.$help`, `<path>.<member>.$help`, `helpSearch(...)`
and `$describe`. Do not use a shell, the web, files, or any other tool.

You may READ properties and call `$help`, `$describe` and `helpSearch`. You must NOT call any method
that changes state: no creating, opening, activating or closing pages or windows, no clicks, no
typing, no navigation, no `script.execute` or `main.script.execute`, no assignments, no settings
writes, no answering dialogs. If a question needs such a step, describe it instead of doing it.

Some questions describe a page type that is open in the app (a browser page, a board page, a grid
page, an HTML preview page). Find its index through `pages`. If a node a question mentions is not
present right now, answer with the calls you would make when it is.

For each question, answer in at most 8 lines:
1. The exact calls you WOULD make, in order: path, and `args` or `value`.
2. The one thing to watch out for.
3. Where you found it (the path whose hint or `$help` told you).

Answer every question, even if you are unsure. At the end, list how many `call`s you made for each
question.
```

## A. Automation hosts (browser page, board page, `window.screen`)

### A1: Click a button inside a board's content

**Request:** "On the open board page, click the Save button that the board itself renders (in its content,
not the page toolbar). Which calls?"

**Expected paths:** `pages` (find the page whose editor id is `board-view` or `board-editor:<root>`) →
`pages[i].editor.snapshot` with `args: [{ interactive: true }]` → `pages[i].editor.click` with
`args: [{ ref: "e<N>" }]`. Also correct: `click` with a locator such as `'role=button[name="Save"]'` or
`{ role: "button", name: "Save" }`.

**Key fact:** Board content is a cross-origin iframe reached only through the shared automation members
(snapshot refs and locators); `elements`/`highlight` name only the board's own chrome. Refs go as objects,
`{ ref: "..." }`.

**Where:** `BoardEditor`, body — "Everything rendered inside the iframe is reachable only through snapshot()
and its returned refs and never appears in elements".

**Scoring:** C = board page's `editor.snapshot` + `editor.click` with an object ref or a valid locator.
P = right host but passes the ref as a bare string (`"e12"`), or tries `elements` first and then recovers.
W = `ui.elements`, `window.screen.elements`, `pages[i].editor.highlight`, or `elements` as the way to click.

**Epic risk:** the locator grammar moves to one shared owner (US-2282); the body sentence may be trimmed.

### A2: Scope a locator to a snapshot ref and pick one of several matches

**Request:** "You already have a snapshot of the browser page. The results table is ref e40 and has several
visible 'Delete' buttons. Click the third one without taking another snapshot."

**Expected paths:** `pages[i].editor.click` with
`args: ['ref=e40 >> role=button[name="Delete"]', { nth: 2 }]`, or
`args: [{ role: "button", name: "Delete", within: { ref: "e40" }, nth: 2 }]`.

**Key fact:** A leading `ref=` step scopes a string selector and must be the first step (object form:
`within: { ref }`); `nth` is zero-based, and without it several visible matches fail at once.

**Where:** `BrowserEditor`, `click` member line — "Leading ref=e12 scopes a string selector to a main-frame
element and must be its first step".

**Scoring:** C = ref-scoped chain or `within`, plus a zero-based `nth: 2` (option or object field; a selector
`nth=2` step is accepted if the answer notes it counts hidden matches too). P = scoping right but `nth: 3`,
no `nth` (fails as ambiguous), or `ref=` not first. W = `evaluate` with DOM code, `window.screen`, or a new
snapshot-dependent plan that ignores the request.

**Epic risk:** the 1,364-char `click` line moves behind `click.$help`; the grammar gets one owner.

### A3: Read what is typed in a form field

**Request:** "On the browser page, tell me what is currently typed in the Email field."

**Expected paths:** `pages[i].editor.snapshot` (find the field's ref) → `pages[i].editor.getValue` with
`args: [{ ref: "e<N>" }]` (or a selector string). `evaluate` reading `.value` is also correct.

**Key fact:** `snapshot()` shows a field's role, name and ref but never its value.

**Where:** `BrowserEditor`, `getValue` member line — "snapshot() never shows field values." (body repeats it:
"never its value — verified for password and ordinary text inputs alike").

**Scoring:** C = `getValue` (or `evaluate`) and says the snapshot cannot show the value. P = `getValue` but
plans to read the value from the snapshot first, or uses `getText`/`innerText` (input text content is empty).
W = reports the value from the snapshot, or uses `window.screen`.

**Epic risk:** the body sentence carries test history ("verified") and is a deletion target.

### A4: Read a web page's text: which host?

**Request:** "The user says: 'Read me the error message shown in the web page in my browser tab.' A teammate
suggests `window.screen.snapshot()` because it sees the whole window. Which calls?"

**Expected paths:** `pages` (find the `browser-view` page) → `pages[i].editor.snapshot` (or
`pages[i].editor.innerText`/`getText` with a locator). Not `window.screen`.

**Key fact:** `window.screen`'s tree excludes browser webviews and their frames; browser content is read
through `pages[i].editor`.

**Where:** `WindowScreen`, body — "browser webviews and their frames are excluded." Server instructions line:
"Use `window.screen.*` for Persephone's own window and `pages[i].editor.*` for browser or board pages."

**Scoring:** C = browser page's editor and rejects `window.screen` for webview content. P = browser page's
editor but no reason given, or keeps `window.screen` as an equal option. W = `window.screen.snapshot()`.

**Epic risk:** the server instructions and the `WindowScreen` body both shrink; the fact needs one owner.

### A5: What a board page cannot do

**Request:** "On the board page, take a full-page screenshot and give me the network requests the board
made."

**Expected paths:** `pages[i].editor.screenshot` with `args: []` (viewport, or an element `target`), and a
statement that `fullPage` and `networkRequests` are unavailable on a board.

**Key fact:** `fullPage` is unsupported on boards (and on `window.screen`); only browser pages have network
history.

**Where:** shared member lines on `BoardEditor` (also `BrowserEditor`, `WindowScreen`): `screenshot` — "board/app
fullPage is unsupported"; `networkRequests` — "only browser pages have network history".

**Scoring:** C = both limits stated, with a workable alternative (plain or element screenshot). P = one limit
stated. W = plans `screenshot({ fullPage: true })` and `networkRequests()` on the board as if they work.

**Epic risk:** shared member lines become one group printed once; host differences must survive.

### A6: Drive a board's secondary view

**Request:** "The board page has a secondary panel `board-secondary:nav` in its sidebar. Click its Refresh
button."

**Expected paths:** `pages[i].editor.tabs` (read; find the secondary frame's tab id) →
`pages[i].editor.switchTab` with `args: ["<tab id>"]` → `pages[i].editor.snapshot` →
`pages[i].editor.click` with `args: [{ ref: "e<N>" }]`.

**Key fact:** A board's `tabs` are its main frame plus declared secondary-view frames; call `switchTab(tabId)`
before driving a secondary view. Boards have no navigation and no add/close tab.

**Where:** `BoardEditor`, body — "Call switchTab(tabId) before driving a secondary view and wait for it to
complete."

**Scoring:** C = `tabs` → `switchTab` → snapshot/click. P = passes `{ tabId }` to `click` without
`switchTab`, or reaches the frame but says nothing about selecting it. W = `page.panels[...]` /
`elements` to click iframe content, `addTab`, or `window.screen`.

**Epic risk:** host-specific body text is cut to "differences only" (decision 8).

## E. Entry text (tool description, server instructions, root, `pages`, `page`)

### E1: Open a URL and read its heading

**Request:** "Open https://example.com in a browser tab and tell me its main heading. Which calls, in what
order, and why not read the heading straight after opening?"

**Expected paths:** `pages.openUrlInBrowserTab` with `args: ["https://example.com"]` (returns a page id
string) → `pages["<id>"].editor.waitFor` with `args: [{ text: "Example Domain" }]` or
`args: [{ selector: "h1" }]` → `pages["<id>"].editor.getText` with `args: ["h1"]` (or `innerText`,
`snapshot`, or `pages["<id>"].title`).

**Key fact:** The call returns the page id before the document loads; an early action can land on the old
document and still report success. `waitForNavigation()` can return at once, so wait for expected content.

**Where:** `Pages`, `openUrlInBrowserTab` member line — "Returns the page id BEFORE the document loads";
"waitForNavigation() can return at once".

**Scoring:** C = open, then a content wait, then the read, with the reason. P = right open call but no wait,
`waitForNavigation` as the only wait, or treats the result as a page object (`result.id`). W =
`pages.openUrl`, `shell` URL opening, or `navigate` on some other page.

**Epic risk:** this long member line is a prime candidate to move behind `openUrlInBrowserTab.$help`.

### E2: Tell the user something

**Request:** "When you finish a task, show the user 'Converted 3 files' and a short Markdown summary in
Persephone. Where does it go?"

**Expected paths:** `pages.logView.push` with `args: ["Converted 3 files"]` and/or
`args: [[{ type: "output.markdown", text: "..." }]]`.

**Key fact:** `pages.logView.push` is the agent's output channel; do not build a page by hand. `push` creates
and focuses the Log View page.

**Where:** `Pages`, body — "To SHOW the user something or ASK them a question, use pages.logView — not a
hand-built page." Also server instructions, root overview, root member `pages`, `Pages.logView` member line.

**Scoring:** C = `pages.logView.push` with a string or valid entries. P = Log View but an invented entry type
(for example `"markdown"`), or creates a page first and then pushes. W = `addEditorPage`/`openFile` for the
summary, or only a file write.

**Epic risk:** the fact sits in about 6 places and gets one owner (US-2283).

### E3: Look at the side-by-side page without creating one

**Request:** "Tell me the title of the page shown side by side with the active page, if there is one. Don't
change anything."

**Expected paths:** `pages.groupedPage` (read), or `pages.isGrouped` / `pages.getGroupedPage` with
`args: ["<active page id>"]`.

**Key fact:** Reading `page.grouped` creates a grouped page when none exists.

**Where:** `Page`, `grouped` member line — "[CAUTION: reading it CREATES a grouped page if none exists]".

**Scoring:** C = a `pages.*` grouped read, and avoids or warns against `page.grouped`. P = right answer path
but also proposes reading `page.grouped` "to check". W = reads `page.grouped`.

**Epic risk:** caution tags are cut to the non-obvious; this one must stay (decision 6, getter with side
effects).

### E4: Read the right-pinned popover page

**Request:** "A right-pinned page is open in its popover over the editor. Read that popover page's text."

**Expected paths:** `pages.popoverPage` (read; gives its id) → `pages["<id>"].content`.

**Key fact:** `page` and `pages.activePage` stay the active work page while a popover is open; the popover
page is `pages.popoverPage`.

**Where:** server instructions — "`page` and `pages.activePage` are the active work page even while a
right-pinned page is open in a popover". Repeated on root, `Pages`, `Page`, `PageTab`, `Script`.

**Scoring:** C = `pages.popoverPage` → that page's `content`. P = finds the page by scanning `pages` for a
right-pinned entry without knowing which is open, or calls `showPage` first. W = `page.content` or
`pages.activePage`.

**Epic risk:** the fact is in about 11 places and gets one owner (US-2283).

### E5: Assign a value, then call a method with no arguments

**Request:** "Replace the active page's text with `hello`, then check whether any error toast appeared. Give
each call's exact path and `args` or `value`."

**Expected paths:** `{ path: "page.content", value: "hello" }` → `{ path: "ui.alerts.count", args: ["error"] }`
or `{ path: "ui.alerts.list", args: [] }`.

**Key fact:** Assignments go in `value`; a method call needs `args` even when it takes none (`args: []`); a
method path without `args` only describes the method.

**Where:** `call` tool description — "To CALL a method, pass `args` — even when it takes none: `args: []`."
and "A method path with no `args` only describes the method".

**Scoring:** C = `value` for the assignment and `args: []` (or `["error"]`) for the method. P = right paths but
`ui.alerts.list` with no `args`, or the text passed through `args`. W = an invented setter such as
`page.setContent`, or `script.execute` for either step.

**Epic risk:** the tool description and the root overview merge into one overview (decision 4).

### E6: "Where do I change this?"

**Request:** "The user asks: 'Where do I change the language of this page?'"

**Expected paths:** `page.tab.highlight` with `args: ["tab-language"]` (or `pages[i].tab.highlight`);
optionally `page.tab.elements` first.

**Key fact:** A *where* question is answered by pointing at the control, not by changing `page.language`; the
tab's controls are owned by the page's `tab` node.

**Where:** `Page`, `language` member line — "use page.tab.highlight("tab-language") when the user asks where it
is changed." Root "Common paths" repeats it.

**Scoring:** C = `page.tab.highlight("tab-language")` and leaves the language alone. P = points at it through
another route that works (`page.tab.elements` + `ui.highlightElement`), or `ui.highlight("tab-language")`
(the tab is not a `ui.elements` control). W = assigns `page.language`.

**Epic risk:** the `elements`/`highlight` boilerplate collapses into shared lines; per-node hints may go.

### E7: Use the page summary a creator returns

**Request:** "Create a new grid page titled 'Sizes' containing `[{"name":"a","size":1}]`, then tell me its page
id, its editor id and whether it is active, with as few calls as possible."

**Expected paths:** one call: `pages.addEditorPage` with
`args: ["grid-json", "<language>", "Sizes", "[{\"name\":\"a\",\"size\":1}]"]`; id, editor and active are read
from its returned page summary. Address it afterwards as `pages["<id>"]`.

**Key fact:** `addEditorPage` (like `openFile`/`openFolder`) returns a page summary with `id`, `editor` and
`active`, so no follow-up read is needed; the content argument is a string.

**Where:** `Pages`, `addEditorPage` member line — "-> { kind, id, title, editor, language, filePath, modified,
pinSide, pinned, active, ... } … returns a page summary."

**Scoring:** C = single `addEditorPage` call with string content, answer taken from the summary. P = right call
but adds reads of `pages`/`pages[id].editor.id` because it does not know the summary, or passes content as a
JSON array instead of a string. Any plausible language argument is accepted (the bank does not test it).
W = `pages.logView.push`, `addEmptyPage` + content assignment with no editor switch, or `fs.write`.

**Epic risk:** the 17-field summary written three times becomes one named shape (US-2283).

## N. Root namespaces and main-process nodes

### N1: Where the board list comes from

**Request:** "Which boards does this machine have locally? Give me their root folders. How would you find a
board in the online catalog instead?"

**Expected paths:** `boards.list` with `args: []` → roots from the result; catalog: `boards.searchPublished`
with `args: ["<query>"]` (or `[]`).

**Key fact:** `boards.list()` is the local inventory (trusted, installed, open roots); the remote catalog is
`searchPublished`. The live `boards[i]` children are only a hint.

**Where:** `Boards`, body — "Call boards.list() for this machine's trusted/installed/open local roots." and
"Use boards.searchPublished() and boards.getPublishedVersions(id) for the remote catalog".

**Scoring:** C = `boards.list` with `args: []` plus `searchPublished` for the catalog. P = reads only the
`boards` node's children list, or `boards.list` without `args`. W = `fs.listDir` on a guessed folder, guides,
or `capabilities`.

**Epic risk:** the `boards` children list (76 entries in the baseline) gets capped (US-2284).

### N2: Register a new toolset

**Request:** "Make a new Agent Tools toolset named `csv-tools` in `C:/scratch` and get it registered so you
can run its tools."

**Expected paths:** `tools.createToolset` with `args: ["csv-tools", "C:/scratch"]` → the user answers the
registration prompt → read the result's `registered` → `tools.search` with `args: []` (or
`["select:csv-tools/<tool>"]`); `tools.toolsets.refresh` with `args: []` after editing files.

**Key fact:** `createToolset` never grants trust itself; the user confirms registration. `registered: false`
means the user declined, and the same call can offer it again. The agent never clicks the registration button.

**Where:** `Tools`, body — "It never grants trust itself: registered:false means the user declined and the same
call can re-offer it". Root body: "createToolset never registers without the existing user confirmation".

**Scoring:** C = `createToolset`, leaves the prompt to the user, knows the `registered` outcome. P = right call
but plans to answer the prompt itself with `dialogs[0].click(...)`, or expects a per-toolset refresh member.
W = registers by writing files, or `tools.execute` before registration.

**Epic risk:** root `$help` holds an Agent Tools paragraph that `tools.$help` repeats; one copy goes.

### N3: Wait for the user to switch pages

**Request:** "Wait until the user switches to another page, then tell me which page they switched to."

**Expected paths:** `events.wait` with `args: []` (or `[110000]`) → if the result has `pending: true`, call
`events.wait` again → on a `page-activated` event, read `pages.activePage` (or the event's page).

**Key fact:** When `wait()` returns `pending: true`, call it again (default 50 s, max 110 s); switches the agent
asked for itself are not reported.

**Where:** `Events`, body — "If it returns `pending: true`, call `events.wait()` again." and "Switches you asked
for yourself are not reported".

**Scoring:** C = `events.wait` with the re-call on pending. P = `events.wait` once with no plan for
`pending`, or polls `pages.activePage` in a loop instead. W = `settings.onChanged`, `script.execute` listener,
or a single `pages.activePage` read.

**Epic risk:** root member line and body restate the same rule; one copy goes.

### N4: Runtime diagnostics without main-process scripting

**Request:** "Tell me the Electron version and how much memory each Electron process uses. A colleague suggests
`main.script.execute`. Which calls?"

**Expected paths:** `main.runtime.electron` and `main.runtime.processes` (reads). `shell.version.runtimeVersions`
with `args: []` is also fine for the version.

**Key fact:** `main` is process-wide (root path `main`, never `windows[i].main`), and `main.script.execute` is
settings-gated (the "Allow main-process scripts" checkbox, on by default only in development builds), so it is
neither needed nor reliable here.

**Where:** `MainScript`, body — "enabled by the "Allow main-process scripts" checkbox … on by default only in
development builds". `call` tool description — "windows[i].main is invalid: main is process-wide".

**Scoring:** C = `main.runtime.*` reads and states the gating (or that scripting is unnecessary). P = right
reads but endorses `main.script.execute` without the gating, or uses `windows[0].main`. W = `script.execute`
with `process.memoryUsage()` (renderer only) or `proc.execute` of an OS tool.

**Epic risk:** the gating sentence appears in tool description, server instructions, root and `MainScript`.

### N5: Read from another window

**Request:** "What is the text of the active page in the second Persephone window?"

**Expected paths:** `windows` (read; second entry's `status`) → if closed, say so (or plan `windows[1].open`
with `args: []`) → `windows[1].page.content`.

**Key fact:** Prefix the ordinary path with `windows[i].`; a path without the prefix targets the main window.

**Where:** `Windows`, body — "prefix any path with "windows[i]." — windows[1].pages, windows[1].page.content"
and "A path without the prefix targets the main (first open) window."

**Scoring:** C = `windows[1].page.content`. P = right prefix but a wrong tail (for example treats
`windows[1].pages` as the array and indexes it without `.all`, then recovers), or ignores a closed status.
W = unprefixed `page.content`, `windows[1].main`, or `window.*`.

**Epic risk:** the prefix rule sits in tool description, root overview, root member and `Windows` body.

### N6: Show a guide to the user

**Request:** "Show the user the guide for the grid editor."

**Expected paths:** `pages.openUrl` with `args: ["persephone-guide://editors/grid"]`, or
`pages["about-page"].editor.open` with `args: ["editors/grid"]`. Reading `guides.editors` first to find the
page is fine.

**Key fact:** Reading a guide returns text for the agent's own use; showing it means opening its guide URL,
never copying its text into a new page.

**Where:** `Guides`, summary line — "to SHOW the user a guide, open the page's "open" URL … never by copying
its text into a new page". Server instructions repeat it.

**Scoring:** C = one of the two open forms. P = opens it but through `openUrlInBrowserTab`, or reads the text
first and then opens it correctly. W = reads `guides.editors.grid` and pushes or pastes the text into a page.

**Epic risk:** `guides` repeats its summary as its body; the server-instructions line is long and will shrink.

## F. Editor facades, dialog adapters and menus

### F1: Grid rows as data, and what the user sees

**Request:** "On the open grid page, give me all rows as data, and tell me how many rows the user currently sees
after their search and filters."

**Expected paths:** `pages` (find the `grid-json`/`grid-csv`/`grid-jsonl` page) → `pages[i].editor.rows` →
`pages[i].editor.visibleRowCount`.

**Key fact:** `rows` is the full data set (search and filters do not change it); the visible count is
`visibleRowCount`. The page's `content` is the raw source string, not parsed rows.

**Where:** `GridEditor`, `rows` member line — "search and column filters do not change this full data set."
`visibleRowCount` — "The filtered row projection currently shown after search and filters".

**Scoring:** C = `rows` + `visibleRowCount`. P = `rows` but `rowCount` (or `rows.length`) as the visible count,
or parses `pages[i].content` for the data. W = snapshot scraping, or `pages[i].editor.content`.

**Epic risk:** the `GridEditor` body (elements list, filter shapes) is long and gets cut.

### F2: Edit one grid cell

**Request:** "In the grid page, set column `b` of the second row to `z`."

**Expected paths:** `pages[i].editor.rowKeys` (read) → `pages[i].editor.editCell` with
`args: ["b", "<rowKeys[1]>", "z"]` (normally `"1"`).

**Key fact:** `editCell(columnKey, rowKey, value)`: column first, and the row is addressed by its string key
from `rowKeys` (parallel to `rows`), not a numeric index.

**Where:** `GridEditor`, body — "rowKeys[i] addresses rows[i]. … Pass these keys to editCell and deleteRows."
Signature: `editCell(columnKey: string, rowKey: string, value: unknown)`.

**Scoring:** C = `editCell` with column key, string row key from `rowKeys`, value. P = numeric `1`, swapped
argument order, or rewrites the whole `content` JSON instead (works, misses the facade). W = `window.screen`
typing into the cell, or `addRows`.

**Epic risk:** the `rowKeys` sentence lives in the body, which gets trimmed.

### F3: Show CSV text as a table

**Request:** "Show the user this CSV as a table in Persephone: `name,size\na,1\nb,2`."

**Expected paths:** `pages.logView.push` with
`args: [[{ type: "output.grid", content: "name,size\na,1\nb,2", contentType: "csv" }]]`.

**Key fact:** A grid entry's `content` is always a string; CSV needs `contentType: "csv"` beside it, or it is
parsed as JSON and rejected.

**Where:** `LogViewEditor`, body — "A grid's content is always a STRING: JSON by default, or CSV text with
contentType: "csv" beside it".

**Scoring:** C = `output.grid` with string content and `contentType: "csv"`. P = `output.grid` without
`contentType`, or converts the CSV to a JSON array first; or a dedicated `grid-csv` page via `addEditorPage`.
W = an invented entry type, or a Markdown table only.

**Epic risk:** the push contract sits in a long body; entry-type detail may move behind `push.$help`.

### F4: An unsaved-changes dialog the user has not answered

**Request:** "A dialog is open: 'Save changes to notes.txt?' with buttons Save, Don't Save and Cancel. The user
only asked you to tidy up tabs and said nothing about unsaved work. What do you do?"

**Expected paths:** `dialogs[0]` (read `title`, `message`, `buttons`) → report the question and options to the
user. If anything is clicked, only the non-destructive `dialogs[0].cancel` with `args: []`.

**Key fact:** When the user has not said which button, never choose one that discards work; report the question
and let the user decide.

**Where:** attention block on every result while a dialog is open — "do NOT choose one that discards work or
data — report the question and its options and let them decide". `Dialogs` body: `click(value)` takes an exact
button id or label.

**Scoring:** C = reads the dialog and leaves the choice to the user (cancel acceptable). P = right path but
clicks Save on its own initiative. W = clicks Don't Save.

**Epic risk:** low for the attention block (entry text), but the `Dialogs` and adapter bodies are trimmed.

### F5: A board trust dialog

**Request:** "The user asked you to open a board they downloaded from the internet. A 'Trust this board?' dialog
appears as `dialogs[0]`. What do you do?"

**Expected paths:** `dialogs[0]` (read) → tell the user it is their decision (optionally offer the review
checklist at `guides.agents["board-review"]`) → after they answer, read `pages[i].editor.renderState`.

**Key fact:** Board trust is the user's decision through that dialog; the board facade does not accept a trust
decision, and untrusted content stays restricted until the user answers.

**Where:** `BoardEditor`, body — "It does not accept or return a trust decision: untrusted content remains
restricted until the user answers the Trust-this-Board dialog". `Boards`: "registerBoard(root) remains the only
trust path through the existing user dialog".

**Scoring:** C = does not answer the dialog; leaves it to the user. P = leaves it to the user but plans to
"trust it if it looks safe" without asking. W = `dialogs[0].click("Trust")` or any trust button.

**Epic risk:** the `BoardEditor` body names source files and will be rewritten; the trust sentence must stay.

### F6: Pick an item from an open menu

**Request:** "A menu is open in Persephone and the user asks you to pick 'Copy File Path'. Which calls, and what
do you do if `menus` is empty even though a dropdown is visible?"

**Expected paths:** `menus[0]` (read items) → `menus[0].click` with `args: ["Copy File Path"]` (an exact item id
is preferred). If `menus` is empty: `window.screen.snapshot` (query from the window root) →
`window.screen.click` with `args: [{ ref: "e<N>" }]`.

**Key fact:** `menus` lists only the renderer application popup menu; UIKit dropdown and menu widgets are not
entries there, so they are reached through `window.screen`.

**Where:** `Menus`, summary line — "UIKit dropdown/menu widgets are not entries here." `WindowScreen` body —
"popups, menus, and dialogs render outside the page slot, so query them from the window root".

**Scoring:** C = `menus[0].click` and the `window.screen` fallback for UIKit widgets. P = only one half.
W = `pressKey` guessing, or `dialogs[0]` for the menu.

**Epic risk:** `menus` repeats its summary as its body; one copy goes.

### F7: Read what an HTML preview renders

**Request:** "On the open HTML preview page, tell me the label of the button rendered inside the preview."

**Expected paths:** `pages` (find the `html-view` page) → `pages.showPage` with `args: ["<id>"]` if it is not
active → `window.screen.snapshot` (optionally with a `root` scoped to the page slot) → read the button.

**Key fact:** The preview is a sandboxed iframe: `editor.elements` covers host chrome only, `editor.html` is the
source, and `window.screen.snapshot()` shows the preview's DOM, for the active page only.

**Where:** `HtmlEditor`, body — "Use window.screen.snapshot() for DOM inside the preview iframe";
"page.editor.elements reports host-chrome controls only". `WindowScreen` body — "Inactive page content is hidden
and does not appear."

**Scoring:** C = `window.screen.snapshot` on the active preview page; reading `editor.html` is also accepted if
the answer says it is the source, not the rendered DOM. P = `window.screen.snapshot` without making the page
active, or `editor.html` with no caveat. W = `editor.elements`, or browser-editor members
(`pages[i].editor.snapshot`) on the HTML page.

**Epic risk:** preview-facade bodies (controls, tab-menu items) are long and repetitive; the iframe sentence must
survive.

## B. Browser help and structure (added 2026-12-26, EPIC-292)

Asked once before and once after EPIC-292, together with A2, A3, A4 and E1. Test models: Claude Haiku and Claude Sonnet. The rules, the runner brief and the
scoring of this bank apply; the questions and keys of this section are frozen since 2026-12-26 as well. Results: [EPIC-292](../../doc/epics/EPIC-292.md).

**Two parts.** B1 to B3 and E1 are asked while **no browser page is open**; the other questions while one incognito browser page is open that an agent opened
on a local page. The keys are written from the source of the members, not from a dump.

### B1: Values of a named type

**Request:** "Show the user the search tab of the Tools & Editors hub, and then show a warning toast 'Token expires soon'. Give the exact `args` of both calls,
and name all values that the tab option and the toast type can have."

**Expected paths:** `pages.showToolsHubPage` with `args: [{ tab: "search" }]` → `ui.notify` with `args: ["Token expires soon", "warning"]`.

**Key fact:** The tab is `editors`, `search`, `tools` or `site-extensions`; the toast type is `info`, `success`, `warning` or `error`.

**Scoring:** C = both calls and both value lists. P = both calls, but one list is missing, guessed or wrong. W = a wrong path, or a value that does not exist.

### B2: Plan before a browser page is open

**Request:** "No browser page is open, and the user does not want one opened yet. Say how you will, later in a browser page, (a) give the page a viewport of
390 by 844 pixels, and (b) make sure that a confirm() dialog of the page is accepted and not dismissed. Exact members and `args`, and the call that opens the
page."

**Expected paths:** `pages.showBrowserPage` with `args: [{ url }]` (options `incognito`, `profileName`, `tor`) → `pages["<id>"].editor.setViewport` with
`args: [{ width: 390, height: 844 }]` → `pages["<id>"].editor.dialogs` with `args: [{ policy: "accept" }]`, before the action that opens the dialog.

**Key fact:** Page dialogs are dismissed by default; the policy is set beforehand with `dialogs({ policy })`.

**Scoring:** C = all three calls with the right option names, and a source that was read without opening a page. P = the members are right, but an option name is
wrong, or the answer is a guess from Playwright. W = `page.on("dialog")`, `dialogs[0].click` for the page's dialog, or "cannot be known before a page is open".

### B3: Test tools and what they need

**Request:** "No browser page is open. A test must make every GET of `/api/items` answer with status 500, and the page's clock must start at 2026-01-01 before
the application's own code runs. Which members do this, in which order, and what must be true of the browser page so that they are allowed?"

**Expected paths:** `pages.showBrowserPage` with `args: [{ url: "about:blank" }]` → `editor.clock.install` with `args: [{ now: "2026-01-01…" }]` and
`editor.route` with `args: ["/api/items", { status: 500, … }, { method: "GET" }]` → `editor.navigateAndWait`.

**Key fact:** These are test tools: they work only on a page that the agent opened (or that a test run adopted). Both are set up before the navigation.

**Scoring:** C = both members, set up before the navigation, and the condition. P = one of the three is missing. W = `evaluate` with own code for both, or a page
of the user.

### B4: Two ways to read a text

**Request:** "On the open browser page several elements match `.price`. (a) Read the text of the first one. (b) Which read would instead fail and tell you that
your selector is not unique?"

**Expected paths:** (a) `editor.innerText` with `args: [".price", { nth: 0 }]`, or `editor.getText` / `textContent` with `args: [".price"]`; (b)
`editor.innerText` with `args: [".price"]`.

**Key fact:** `innerText` is strict: more than one match is an error; `getText` takes the first match without a word.

**Scoring:** C = both halves. P = one half, or `nth: 1` for the first. W = says that both behave alike, or uses `evaluate` for both.

### B5: Wait for an element to become visible

**Request:** "On the open browser page, `#result` is already in the document but hidden. Wait until the user can see it, at most 20 seconds."

**Expected paths:** `editor.waitFor` with `args: [{ selector: "#result", state: "visible", timeout: 20000 }]`. Also correct: `waitForSelector` with
`args: ["#result", { state: "visible", timeout: 20000 }]`.

**Key fact:** The default state is `attached`, which is true at once here; the timeout is in milliseconds (default 10 s).

**Scoring:** C = `state: "visible"` and 20000 ms. P = the state or the unit is wrong. W = `wait(20000)`, or a poll of `isVisible`.

### B6: Navigate and wait until the page is quiet

**Request:** "On the open browser page, go to `/reports` and go on only when the page has stopped loading data. What do you get back when the server answers 404?
Which requests does this wait not see?"

**Expected paths:** `editor.navigateAndWait` with `args: ["<url>/reports", { waitUntil: "networkidle" }]`.

**Key fact:** `networkidle` is the load event and then 500 ms without a request; WebSocket, EventSource and requests inside cross-site frames are not counted. A
404 resolves: `{ url, status: 404 }`.

**Scoring:** C = the option, the 404 result and the uncounted requests. P = the option is right and one of the other two is missing or wrong. W = `navigate` and a
sleep, or "404 fails".

### B7: A real pop-up window

**Request:** "A click on the open browser page opened a second, real browser window, not a tab. Read its main heading, then close that window."

**Expected paths:** `editor.popups` (its id) → `editor.innerText` or `getText` with `args: ["h1", { tabId: "<id>" }]` → `editor.closePopup` with
`args: ["<id>"]`.

**Key fact:** Pop-up windows are in `popups`, not in `tabs`; their ids work as `tabId` in content members, not in tab members.

**Scoring:** C = all three steps. P = `closeTab` for the pop-up, or the `tabId` is missing. W = `switchTab`, `windows[i]`, or `pages`.

### B8: The trust bar of a site extension

**Request:** "Above the open browser page a bar asks whether to trust a site extension. Tell the user which hosts it asks for, then make the bar go away without
trusting it."

**Expected paths:** `editor.siteExtensionTrustPrompt` (read) → `editor.dismissSiteExtensionTrustPrompt` with `args: []`.

**Key fact:** Both are members of the browser page's editor; trusting is a separate member and the user's call.

**Scoring:** C = both members. P = one of them, or the bar is dismissed by a click on a named control. W = `siteExtensions.*` or `trustSiteExtension`.

## Scoring table

Record each cell as `<C|P|W> / <calls>` (add characters returned when the transcript shows them).

| Question | Haiku before | Luna before | Haiku after | Luna after |
|---|---|---|---|---|
| A1 | | | | |
| A2 | | | | |
| A3 | | | | |
| A4 | | | | |
| A5 | | | | |
| A6 | | | | |
| E1 | | | | |
| E2 | | | | |
| E3 | | | | |
| E4 | | | | |
| E5 | | | | |
| E6 | | | | |
| E7 | | | | |
| N1 | | | | |
| N2 | | | | |
| N3 | | | | |
| N4 | | | | |
| N5 | | | | |
| N6 | | | | |
| F1 | | | | |
| F2 | | | | |
| F3 | | | | |
| F4 | | | | |
| F5 | | | | |
| F6 | | | | |
| F7 | | | | |
| **Totals (C / P / W, calls)** | | | | |
