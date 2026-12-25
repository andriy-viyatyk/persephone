# US-2628: The Log View keeps every line

**Epic:** [EPIC-284](../../epics/EPIC-284.md). Findings: SCR2-3, SCR2-B3, SCR2-B6
([07-scripting-agent-surface.md](../../reviews/code-review-2026-12-24/07-scripting-agent-surface.md)), and the backlog rows "Log view writes an old entry over a newer changed line" and
"Log view entries of the last 300 ms miss a move or Duplicate".

## Goal

The Log View shows every line that another program, a script or the user writes, and never writes an old entry over a newer line. A grid output shows the columns that its entry has now.

## Background

Paths are under `src/renderer/`. `editors/log-view/JsonlLogDocument.ts` holds the parsed entries; `LogViewEditor.ts` writes them back through `writeToHost`
(`editors/base/content-host-slot.ts` `write`). Own writes are skipped by the slot's echo guard, so only changes made by others reach `loadContentIncremental`.

How a change by another program arrives: file watch → `SourceSync.handleSourceChanged` → `model.flushPendingEdits()` → **if the document has unsaved changes, the file is not read** → else the
new text replaces `state.content`. A script (`page.content =`), the Text side of Compare (`CompareEditor` → `changeContent`) and Reload also change `state.content`.

Causes:

| Bug | Cause |
|-----|-------|
| Appended lines are lost | `lastLineCount` counts the empty element after a final newline, so the next parse starts one line too late |
| A change of an existing line is ignored, then overwritten | `appendIncremental` compares only the line count and the first id; a later `flushDirty` / `updateEntryInContent` writes the old object |
| A parse error stays, or hides everything | the incremental branch sets `s.error` only when there is one; `parse` stops at the first broken line; `LogBodyView.applyProjection` hides the list when there is an error |
| Wrong line written | `getEntryById`, `serializeEntry` and `serializeDirtyEntries` take the first line with the id |
| Dirty indices point into a replaced array | `dirtyIndices` survives a full parse |
| A dialog promise never resolves | a full parse can remove or answer the entry; `pendingDialogs` is not looked at |
| Last 300 ms miss Duplicate, quit, restart | `ContentHostSlot.saveState` does not call `flushPendingEdits`. A move between windows is already fixed (`PageTransfer` `takeViewText`) |
| `g.columns = …`, `g.data` filled later, new fields | `GridOutputView` computes `initialColumns` only in the constructor and on an id change |

## Implementation plan

### 1. `editors/log-view/JsonlLogDocument.ts` (owner of the text, the line positions and the not yet written entries)

State: `text` (the text that the entries stand for), `entries`, `offsets` (start of the line of each entry in `text`), `dirty: Set<number>`, `error`, `lineCount` (number of `\n`),
`endsWithNewline`, `eol` (`"\r\n"` when the first `\n` has `\r` before it, else `"\n"`; set by the first newline seen), `nextId`.

```ts
type LogSync = { kind: "same" } | { kind: "full"; error?: string } | { kind: "appended"; from: number; error?: string };
```

`sync(content)`:

1. `content === this.text` → `same`.
2. Appended when `text !== ""`, `content.length > text.length`, `content.slice(0, text.length) === text`, and (`endsWithNewline`, or the rest starts with `\n` or `\r\n`).
   Parse only `rest = content.slice(text.length)`; positions start at `text.length`, line numbers at `lineCount`. The first error that is already there stays.
3. Else full parse. Before it, keep `{ index, entry, line }` for each dirty index. After it, when `lineAt(index)` equals the kept `line`, put the kept object back at that index and keep it
   dirty; else drop it (the text wins). `lineAt` is the line without `\r`.

Parsing (one private method for both paths): split the given part, track the position of each line. A blank line is skipped. A line that is not JSON, or has no `type` / `id`, is **skipped and
parsing goes on**; only the first such line makes `error` (`Line N: …`, texts as today). `nextId` is reset by a full parse, then `observeEntryId` for each entry (as today).

Do not read `text` in the append path (`endsWith`, `includes`, `indexOf` flatten a 20 MB rope): use the stored flags.

```ts
append(entry: LogEntry): string {            // returns the new text
    const line = JSON.stringify(entry);
    const start = !this.text || this.endsWithNewline ? this.text.length : this.text.length + this.eol.length;
    if (this.text) this.lineCount++;
    this.text = !this.text ? line : this.endsWithNewline ? this.text + line + this.eol : this.text + this.eol + line;
    this.entries.push(entry); this.offsets.push(start);
    return this.text;
}
```

`writeLines(indices): string | undefined` — replaces the lines of these entries (sorted ascending). `start = offsets[i]`; `end` = next `\n` or text end, minus a `\r`. Skip when the line is
already equal to `JSON.stringify(entry)`. Join the pieces once, then add the length differences to all later `offsets` in one pass. Remove the indices from `dirty`. `undefined` = no change.
No split.

Also: `markDirty(i)`, `writeDirty()` (= `writeLines(dirty)`), `hasDirty`, `reset()` (all fields empty).

Find by id — **the last entry with the id wins** (a program that starts again writes 1, 2, 3 again; the newest line is meant). Search from the end:

- `getEntryIndexById(id)` and `getEntryById(id)`: last with the id.
- `findDialogIndex(id)`: last unanswered dialog (`isDialogEntry`, `button === undefined`) with the id, else `getEntryIndexById(id)`.
- `findByType(id, type)`: last entry with id and type.

Remove `appendIncremental`, `appendEntries`, `serializeAppend`, `serializeEntry`, `serializeDirtyEntries`, `lastLineCount`, `LogDocumentParseResult`, the `tryParseJson` import.

### 2. `editors/log-view/LogViewEditor.ts`

- One place reads a change: replace `loadContent` and `loadContentIncremental` with `private applyText(content)`, used by `subscribeHostContent` and `onHostAttached`:
  `sync`; `same` → return; `full` → `renderChange: "all"`; `appended` → `{ from, to: entryCount }`, and bump `entriesVersion` only when `from < entryCount`. **Always** set `s.error` from the
  result and `s.entryCount`. After a `full` result call `settlePendingDialogs(error)`.
- `private takeHostText(): boolean` — `false` when there is no `documentHost`, or it is `encrypted` or has `loadError` (no write, memory only, as today). Else
  `applyText(host.state.get().content ?? "")` and `true`. **Every method that changes an entry calls it first** (`addEntry`, `resolveDialog`, `updateEntryText`, `updateEntryAt`,
  `updateEntryById` before it looks up the index, `flushDirty`). This is the rule "never write over a line that somebody else changed", also for a host that is lent (no subscription then).
- Each mutator then: change the object, `next = document.append(entry)` or `document.writeLines([index])`, and `writeToHost(next)` only when `takeHostText` returned `true`.
  Delete `appendToContent` and `updateEntryInContent`; one private `writeEntry(index, writable)` replaces the latter.
- `updateEntryAt`: return when `getEntryAt(index)` is undefined; `document.markDirty(index)` instead of `dirtyIndices`.
- `flushDirty`: `if (!document.hasDirty || !takeHostText()) return;` then `writeDirty()`. `flushPendingEdits` is just `this.flushDirty()`.
- `resolveDialog`: `takeHostText`, `index = document.findDialogIndex(id)`. No entry → resolve the pending promise with the cancel value and return (today it resolves with `undefined`).
- `pendingDialogs` values become `{ type, resolve }`. One helper `cancelled(id)` returns `{ type: "", id, timestamp: 0 }`; `clear` and `dispose` use it too.

```ts
private settlePendingDialogs(error: string | undefined): void {
    if (this.documentHost?.encrypted) return;           // locked: the entries are not gone
    for (const [id, pending] of this.pendingDialogs) {
        const entry = this.document.findByType(id, pending.type);
        if (entry?.button !== undefined) pending.resolve(entry);   // answered in the text: its buttons are disabled
        else if (!entry && !error) pending.resolve(cancelled(id)); // gone. With a broken line it may only be unreadable
        else continue;
        this.pendingDialogs.delete(id);
    }
}
```

The dialog views do not change (`updateEntry` works by row index, `resolveDialog` by id).

### 3. `editors/base/content-host-slot.ts`

```ts
async saveState(): Promise<void> {
    const document = this.document;
    if (!document) return;
    document.flushPendingEdits();      // added: a debounced edit is part of the draft that Duplicate copies
    await document.io.saveState();
}
```

This also serves Grid, Link and Env Vars pending text; their hooks do nothing when nothing is pending.

### 4. `editors/log-view/LogBodyView.ts`

- `applyProjection`: the list is shown when `entryCount > 0`; the message when `error` is set or `entryCount === 0`. With entries, the message is a short strip below the list
  (`applyPanelAttributes(this.messageHost, resolvePanelAttributes(…))`: no `flex: 1`, no shrink, `paddingX: "lg"`, `paddingY: "xs"`); without entries it fills the area as today.
  `data-name` stays `log-view-message`. No new text.
- `handleState`: a resize fires no scroll event, so `isAtBottom` stays right. After `applyRowsAndAutoScroll` (which clears the timers), call `scheduleScrollToBottom()` when
  `isAtBottom.value` and either the message appeared or went, or a new version has `renderChange === "all"`.

### 5. `editors/log-view/items/GridOutputView.ts`

Replace `initialColumns` / `getInitialColumns` with `columns`, `signature`, `unlistedCount` and `syncColumns(props)`, called in the constructor and `onUpdate` (reset `signature` on an id change):

```ts
const data = props.entry.data;
const source = Array.isArray(data) ? data : data && typeof data === "object" ? [data] : [];
const fields = new Set<string>();
for (const row of source) if (row && typeof row === "object") for (const key of Object.keys(row)) fields.add(key);
registerRows(source);                                           // row keys by index, each time as today
const signature = JSON.stringify([props.entry.columns ?? null, [...fields].sort()]);
if (signature === this.signature) return;                       // same fields: keep the columns
this.signature = signature;
const built = getGridDataWithColumns(data, normalizeColumns(props.entry.columns));
this.unlistedCount = unlistedColumnCount(built.rows);
this.columns = mergeColumnsWithSaved(built.columns, props.model.getItemState(props.entry.id).columns as SavedColumn[] | undefined);
```

- `gridProps` uses `this.columns`, `source` (object rows only) and `this.unlistedCount`; it no longer calls `getGridDataWithColumns`.
- `handleColumnsChange(columns, source)`: only for `source === "user"` (av-grid's `ChangeSource`) set `this.columns = columns` and persist. So a later update keeps the user's widths and order.
- Keep `invalidatePushed()`: a script may assign the same mutated array.

### 6. Documents

- `assets/guides/editors/log-view.md`, "Errors and limits": a line that cannot be read is skipped and named below the list; the other lines are shown. While the page has unsaved changes,
  lines that another program appends are not loaded (save or reload).
- `assets/guides/formats/ui-push.md`: an `id` that already exists updates the newest entry with that id.
- `doc/architecture/key-files/editors.md`, the `JsonlLogDocument` row: "text, line positions, not yet written entries" instead of "line count".
- `doc/tasks/backlog.md`: delete the two rows named above.

## Behaviour by case

| Case | What the user sees |
|------|--------------------|
| Append, with or without final newline; several lines at once | the new entries; only the rest is parsed; scrolls down when at the bottom |
| Half-written last line | entries stay, `Line N: …` below; when completed (not an append at a line end) a full parse, message gone |
| Broken line in the middle | all other entries, message below; the broken line is never rewritten; later appends stay incremental |
| Only broken lines | the message alone |
| File written again from the start, same ids | the new entries (full parse); pending changes of changed lines are dropped |
| Rewrite that starts with the whole old text | treated as an append (correct) |
| Truncated or empty file | the remaining entries, or "No entries"; pending dialogs that are gone end as cancelled |
| CRLF | stays CRLF for appends and rewritten lines |
| Duplicate ids | each row shows its own line; writes go to the row; a script's upsert / handle / `dialogResult` uses the newest |
| Same content again | nothing happens |
| A changed old line (script, Compare, reload) | shown at once; the view's next write keeps it |
| Append while an entry is not written yet | `SourceSync` writes it first, the document is then modified, so the file is **not** read; Save asks (Compare / Reload / Overwrite). Same as typed text |
| Append while the document has unsaved changes | same as above. Existing document rule, not changed here |
| Text changes while a dialog waits | answered in the text → resolves with that entry; gone → cancelled; unchanged or moved → still waits |
| Encrypted document, locked | as today (no entries, no writes, memory only); pending dialogs are not cancelled; checked again after unlock. Lock flushes pending entries first |
| Text side of Compare | each keystroke is a full parse; a half-typed line shows the message; entries above and below stay |
| Push after a half-written last line | the entry goes on its own line; the document is then modified, so the other program's rest is not read (see above) |

Cost: `append` O(1). External append: one O(n) prefix comparison (memory compare), then parse of the rest only. Update of one entry: O(n) string copy plus O(entries) offset shift, no split.
Full parse O(n). Find by id O(entries). `GridOutputView` field scan O(cells), less than today's column detection on every update.

## Concerns (decided)

1. **Epic design differs in one point:** "always after an error, everything is parsed" is dropped. It was needed only while parsing stopped at the first broken line. With skip-and-continue, the
   newline rule alone is correct (a half line has no newline), and one broken line would else make every append of a 20 MB log a full parse, against "an append costs no parse".
2. A broken line is skipped, not a stop. So "the n-th non-empty line is the n-th entry" is done with a stored position for each entry; the id then needs no separate check.
3. Unsaved changes hide external appends. A file log becomes modified after one answer or push. Merging belongs to `SourceSync` and is not part of this task.
4. `LogEntryHandle.update` writes all fields of the handle, so a handle can set back a field that somebody else changed in its own entry. It is an explicit write by the script, and the file
   belongs to US-2629: no change.
5. A dialog that is gone while another line is broken stays pending until the text is clean: better than cancelling while a program is in the middle of a rewrite.
6. After a user resize, saved widths win over widths in a new `columns` for the columns that stay (epic rule). New columns go to the end when the user's order is saved.

## Tests

New module `integration-test/tests/editors/log-view/log-view-lines.test.mjs`; helpers from `../helpers.mjs` (`openLogViewPage`, `closePage`, `closeNewManagedLogPage`). "Another program" is
`appendFileSync` / `writeFileSync` of `node:fs` on the fixture path. No sleeps in the test itself (`ctx.waitFor`); delays inside an app script are allowed. A call may throw the "unanswered
dialog" attention: handle it as `pushDialog` in `log-view.test.mjs` does. Run: `npm run test:ui -- --area editors/log-view --test "Log View lines"`. Run on the unfixed code first.

| Test name (prefix "Log View lines: ") | Steps | Unfixed | Fixed |
|---|---|---|---|
| shows lines that another program appends | open 2 entries; append 2 lines ending with newline; then 1 line starting with newline, without one at the end | first appended line missing | 5 entries |
| keeps the list while a line is half written | append half of a line; then the rest | no message | `editor.error` has `Line 3`, 2 entries visible; then 3 entries, error `null` |
| shows the lines after a broken line | file: good, `oops`, good | 1 entry, list hidden | 2 entries, `Line 2` message, both texts on screen |
| answers the dialog on its own line when ids repeat | lines id `1` `log.info`, id `1` `input.buttons`; click the button | line 1 gets `button` | line 1 unchanged, line 2 has it |
| keeps a changed line when the answer is written | CRLF file, `input.buttons` title `Old`; script sets `content` with `New`; click | `Old` written back | `New` and `button`, CRLF |
| keeps CRLF and the final newline on push | CRLF file; `editor.push("x")` | no final newline | ends `\r\n`, no bare `\n` |
| drops a waiting change only for a changed line | one script: `p = ui.show.progress("A")`, `q = ui.show.progress("B")`, `p.value = 10; q.value = 20`, replace label `A` by `Z` in `app.pages.findPage("mcp-ui-log").content`, wait 600 ms | `A` written over `Z` | `Z` without value; `B` has 20 |
| cancels a dialog whose entry is removed | script: `ui.dialog.confirm("?").then(r => ui.log("settled " + r.button))`, then set the log page content to one other entry | no `settled` entry | `settled undefined` |
| gives a grid filled later its columns | script: `g = ui.show.grid([])`, later `g.data = [{alphaField:1}]`, later add `betaField` | no headers | both headers on screen |
| applies new grid columns | grid with two fields; `g.columns = [{ key: "betaField", title: "Renamed" }]` | old headers | only `Renamed` |
| keeps the last change in a duplicate | one script: `p.value = 5`, then at once open the log tab's context menu (DOM events, `ui/tabs/PageTabView.ts`) and click Duplicate | copy lacks 5 | copy content has `"value":5` |

The duplicate test must reach the menu item within 300 ms. If it does not fail on the unfixed code, remove it and say so: no other script or user route reaches Duplicate that fast.

Live check (no test): resize a grid column, then `g.data = …` with the same fields and with a new one — the width stays; a log at the bottom stays at the bottom when the message appears.

No existing test becomes wrong (`log-view.test.mjs`); run its dialog tests by name ("Log View text input dialog", "Log View checkbox dialog").

Performance (scratchpad, not committed, under a minute): `node node_modules/esbuild/bin/esbuild src/renderer/editors/log-view/JsonlLogDocument.ts --bundle --format=esm --outfile=<scratch>/doc.mjs`,
then a node script with 100,000 lines of about 200 bytes. Time with `performance.now()`: first `sync` (parse), `append`, `sync(text + line)`, `writeLines([50000])`, and `split("\n")` as the
reference. Force the rope flat after `append` outside the timed part. Expected: `append` < 1 ms, external append well below the split time, far below the parse time. Record the numbers here.

## Test results

Module `integration-test/tests/editors/log-view/log-view-lines.test.mjs`, 11 tests.

| Test ("Log View lines: …") | Before: failed because | After |
|---|---|---|
| shows lines that another program appends | 3 entries, not 4 | passed |
| keeps the list while a line is half written | `editor.error` stayed `null` | passed |
| shows the lines after a broken line | 1 entry, not 2 | passed |
| answers the dialog on its own line when ids repeat | the `log.info` line got `button` | passed |
| keeps a changed line when the answer is written | `Old title` was written back | passed |
| keeps CRLF and the final newline on push | the text did not end with a newline | passed |
| drops a waiting change only for a changed line | label `A` was written over `Z` | passed |
| cancels a dialog whose entry is removed | the promise stayed pending | passed |
| gives a grid filled later its columns | no `alphaField` / `betaField` headers | passed |
| applies new grid columns | old headers stayed | passed |
| keeps the last change in a duplicate | the copy had no `"value":5` | passed |

After: 11 passed, 0 failed, 0 skipped. Also passed, 0 skipped: "Log View text input dialog", "Log View checkbox dialog", "Log View opens grid output", "toolbar toggles timestamps".

## Implementation notes

- **A text that cannot be written.** The plan's mutators called `append` also when `takeHostText` was `false`. That would make `document.text` run ahead of the host text. Instead `appendDetached` adds the
  entry to memory only (position `-1`), and `writeLines` / `writeDirty` are not called (`writeEntry` returns at once; `flushDirty` keeps the entries dirty).
- `changeContent` does not change the string, so the string that `append` / `writeLines` returns is `document.text` and the host content.
- av-grid cannot be imported outside UIKit (lint), so `handleColumnsChange` types `source` as `"user" | "api"`.
- `GridOutputView.syncColumns` registers row keys on the unfiltered rows (indices as before) and saves a waiting column resize before it builds new columns.
- The duplicate test reaches the menu item in time and failed before the fix, so it stays.
- A file with an unanswered question makes `pages.openFile` report an attention. The test helper `openRaw` accepts it.

**Lines other than the entry's own do not change.** Checked with a scratch script on the bundled `JsonlLogDocument`, for LF and CRLF, with and without a final newline: a text with blank lines, a line with
spaces around the JSON, a broken line and a repeated id. After `writeLines` / `writeDirty` / `append`, every other line was equal byte for byte and kept its `\r`; a text without a final newline stayed
without one; a new parse of the result gave the same entries (so the stored positions are right after several length changes). A waiting change stays when its line is unchanged and is dropped when the
line changed. The written line is replaced as a whole (spaces around its JSON are removed).

**Performance** (100,000 lines, 18.9 MB): first parse 143 ms, `append` 0.14 ms, external append of one line 4.2 ms, `writeLines` of one line in the middle 20 ms, `split("\n")` for reference 11 ms.

**Live check** (dev app): a grid column resized from 100 to 142 px kept 142 px after `g.data` with the same fields and with a new field. A log scrolled to the bottom stayed there when the message appeared
and when it went.

## Acceptance criteria

- [x] Each row of "Behaviour by case" holds; the tests above fail before and pass after, with 0 skipped. (The locked-document row and the Compare row were checked in the code only.)
- [x] No write of the Log View changes a line other than the line of the entry that changed.
- [x] No pending dialog promise stays open after its entry is removed from a readable, unlocked text.
- [x] Performance numbers recorded; `npm run typecheck` passes; `npm run lint` has no error in the files of this task.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/editors/log-view/JsonlLogDocument.ts` | text, positions, dirty entries, sync, find by id |
| `src/renderer/editors/log-view/LogViewEditor.ts` | one `applyText`, `takeHostText`, pending dialogs |
| `src/renderer/editors/log-view/LogBodyView.ts` | message below the list, scroll |
| `src/renderer/editors/log-view/items/GridOutputView.ts` | `syncColumns` |
| `src/renderer/editors/base/content-host-slot.ts` | flush before the draft |
| `integration-test/tests/editors/log-view/log-view-lines.test.mjs` | new |
| `assets/guides/editors/log-view.md`, `assets/guides/formats/ui-push.md`, `doc/architecture/key-files/editors.md`, `doc/tasks/backlog.md` | text |

## Files that need no change

`items/*DialogView.ts`, `ButtonsPanel.ts`, `DialogContainer.ts`, `ProgressOutputView.ts`, `McpRequestView.ts`, `LogEntryWrapper.ts`, `LogEntryContent.ts`, `LogViewEditorView.ts`,
`scripting/api-wrapper/LogViewEditorFacade.ts`, `api/mcp/log-view-access.ts`, `api/mcp/request-log.ts`, `editors/base/TextHostEditorModel.ts`, `editors/content-host/*`, type `.d.ts` files,
i18n. Do not touch `LogEntryHandle.ts` and `UiFacade.ts` (US-2629).
