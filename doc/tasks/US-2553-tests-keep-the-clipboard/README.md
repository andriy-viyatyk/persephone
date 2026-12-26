# US-2553: Tests keep the user's clipboard private and whole

Epic: [EPIC-271](../../epics/EPIC-271.md). Finding: AUT2-B4
([06-automation-testing.md](../../reviews/code-review-2026-12-24/06-automation-testing.md)).

## Goal

No UI test puts the user's clipboard content into a log, and every test that writes the clipboard puts back what was on it.

## Background

- `tools/clipboard/clipboard.test.mjs` (`saveClipboardText`) and `editors/grid/keyboard.test.mjs` read the real clipboard with
  `ctx.script("… navigator.clipboard.readText()")`. The script result, and later the argument of the restoring `writeText("<text>")`,
  are ordinary logged values (`resultPreview`, `src/test-host/test-log.ts`): up to 240 characters in the run folder. An image or files
  read as `""`, and the "restore" writes that over them.
- `shell/menus/menus.test.mjs` ("Copy Link") polls `window.screen.evaluate("() => navigator.clipboard.readText()")`. The first poll can
  return what the user had, which is logged. Nothing is restored.
- `tools/clipboard/capture-guard.test.mjs` keeps the content in the main process (`saveClipboard` / `restoreClipboard`). That is the
  model, with three holes: files (`CF_HDROP`) are saved only if `electron.clipboard.read()` returns them (not established); a clipboard
  from which `read()` returns nothing is **cleared** on restore; and `restoreClipboard` also undoes the test's own patch of `read`.
- After a test timeout every `ctx` call in the test's `finally` throws (`assertActive`, `src/test-host/test-timeout.ts`), so a restore
  there does not run. A file's `afterEach` export does run, in a new lifetime (`src/test-host/test-attempt.ts`).

## Every place that touches the system clipboard

All paths are under `integration-test/tests/`. "Today" is what happens to the user's clipboard.

| File, tests | How | Today | Change |
|---|---|---|---|
| `tools/clipboard/clipboard.test.mjs`: "Clipboard captures renderer text…", "Copying a stored clipboard row…", "Selecting a clipboard row…", "Clear empties history…" | `ctx.script` read and write; row Copy button | read into log; restores text only | wrap |
| `editors/grid/keyboard.test.mjs`: "Pasting TSV grows rows…" | `ctx.script` read and write, `Control+v` | read into log; restores text only | wrap |
| `tools/clipboard/capture-guard.test.mjs`: the two "a copy replaced…" / "switching history off…" tests | `electron.clipboard` in main | saved in main (holes above) | use the helper |
| `shell/menus/menus.test.mjs`: "Markdown link context menu … Copy Link…" | menu item, then read | read into log; not restored | wrap, compare in main |
| `editors/image/image.test.mjs`, `editors/svg/svg.test.mjs`, `editors/mermaid/mermaid.test.mjs`, `editors/html/html.test.mjs`: the export tests | `editor.copyImageToClipboard()` | overwritten with an image; not restored | wrap the call |
| `sidebar/explorer/explorer.test.mjs`: "…OS file clipboard", "pasting into a folder that cannot be listed…", "pasting where the items already are…", "…a cut file that cannot be deleted…" | tree menu Copy / Cut / Paste | overwritten with files or emptied; not restored | wrap |
| `editors/folder/folder-view.test.mjs`: "Folder View copies and moves … OS file clipboard" | menu Copy / Cut / Paste | same | wrap |
| `boards/trees/transfer.test.mjs`: every test through `withBoard` | tree menu Copy / Cut / Paste (files or text) | overwritten; not restored | wrap inside `withBoard` |
| `capabilities/voice/voice-typing.test.mjs`: "configured voice-typing shortcut…" | writes the clipboard only when insertion fails (`LiveTextInserter`) | would be overwritten | wrap |

No change needed: `browser/automation/input/input.test.mjs` and `tools/test-runner/report-text.test.mjs` (armed **page** clipboard only,
with `fixtures/http/browser/automation/input-clipboard.html`); `Control+Insert` in the grid tests (av-grid inserts a row and calls
`preventDefault`); other `Control+…` chords (none is C, X or V); `ctx.app.clipboard.*` (the history, not the system clipboard);
the terminal, published-board and `image-copy` visibility checks (nothing is copied). There is no PowerShell clipboard access other than
`copyLateRendered` in capture-guard, which writes made-up text inside a wrapped test.

## Implementation plan

### 1. [x] New `integration-test/tests/helpers/clipboard.mjs`

The owner of "a test may use the system clipboard". It reuses `inMain` (`helpers/main-script.mjs`). Main-script text holds no
clipboard content, and results are fixed words, never an error message of a clipboard call.

```js
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inMain } from "./main-script.mjs";

const SNIP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../snip-tool/target/release/persephone-snip.exe");
const EXCLUDE_TYPE = 'electron application/osclipboard;format="ExcludeClipboardContentFromMonitorProcessing"';
let pending = false;   // a saved clipboard may be waiting in the app
```

`NATIVE` is a script fragment that defines `native`: what `electron.clipboard` cannot do. The stand-in replaces it through
`globalThis.__uiClipboardNative`; off Windows it is `null` (files are MIME types there).

```js
const NATIVE = `const native = globalThis.__uiClipboardNative ?? (process.platform !== "win32" ? null : (() => {
    const { execFile } = process.getBuiltinModule("child_process");
    const path = process.getBuiltinModule("path");
    const snip = electron.app.isPackaged ? path.join(path.dirname(process.execPath), "persephone-snip.exe") : ${JSON.stringify(SNIP)};
    const run = (file, args, input) => new Promise((resolve, reject) => {
        execFile(file, args, { windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(stdout)).stdin.end(input);
    });
    return {
        async hasFormats() {   // counts the formats; reads no content
            const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-Command",
                "Add-Type -AssemblyName System.Windows.Forms; $d = [System.Windows.Forms.Clipboard]::GetDataObject(); "
                + "if ($d) { $d.GetFormats($false).Count } else { 0 }"]);
            return Number(out.trim()) > 0;
        },
        async readFiles() { return JSON.parse(await run(snip, ["clipboard-read"])); },
        async writeFiles(paths, cut) {
            await run(snip, ["clipboard-write", ...(cut ? ["--cut"] : [])], paths.map((p) => p + "\\r\\n").join(""));
        },
    };
})());`;
```

Save (returns `"saved"`, `"held"` or `"failed: …"`):

```js
if (globalThis.__uiClipboard) return "held";          // nested or left over: never overwrite the first save
let stage = "files";
try {
    ${NATIVE}
    const files = native ? await native.readFiles() : { paths: [] };
    if (files.paths.length) { globalThis.__uiClipboard = { files }; return "saved"; }
    stage = "content";
    const data = {};
    for (const item of await electron.clipboard.read()) {
        for (const type of item.types) {
            try { data[type] = await item.getType(type); }
            catch (error) { if (["text/plain", "text/html", "image/png"].includes(type)) throw error; }
        }
    }
    const entries = Object.entries(data);
    if (!entries.length && native && await native.hasFormats()) return "failed: nothing on it can be read";
    globalThis.__uiClipboard = { entries };
    return "saved";
} catch { return "failed: " + stage; }
```

Restore (returns `"restored"`, `"none"` or `"failed"`; the saved value is dropped only on success):

```js
const saved = globalThis.__uiClipboard;
if (!saved) return "none";
try {
    if (saved.files) {
        ${NATIVE}
        await native.writeFiles(saved.files.paths, saved.files.dropEffect === "cut");
    } else if (!saved.entries.length) {
        await electron.clipboard.clear();
    } else {
        const write = (entries) => electron.clipboard.write([new electron.ClipboardItem({
            ...Object.fromEntries(entries),
            ${JSON.stringify(EXCLUDE_TYPE)}: new Blob(["1"]),   // "do not record", as today
        })]);
        try { await write(saved.entries); }
        catch { await write(saved.entries.filter(([type]) => ["text/plain", "text/html", "image/png"].includes(type))); }
    }
} catch { return "failed"; }
delete globalThis.__uiClipboard;
return "restored";
```

Exports:

```js
/** Returns true when this call saved and so must restore. Throws before anything is written when the save fails. */
export async function saveClipboard(ctx) {
    pending = true;
    const result = await inMain(ctx, SAVE);
    if (result.startsWith("failed")) throw new Error(`The clipboard was not saved (${result}); the test must not write it.`);
    return result === "saved";
}

/** Also the `afterEach` of every file that uses this helper: a timed-out test cannot run its own `finally`. */
export async function restoreClipboard(ctx) {
    if (!pending) return;                       // untouched tests of the module run no main script
    const result = await inMain(ctx, RESTORE);
    if (result === "failed") throw new Error("The clipboard could not be restored.");
    pending = false;
}

export async function withUserClipboard(ctx, run) {
    const saved = await saveClipboard(ctx);
    try { return await run(); } finally { if (saved) await restoreClipboard(ctx); }
}

export function writeClipboardText(ctx, text) {   // made-up text only
    return inMain(ctx, `await electron.clipboard.writeText(${JSON.stringify(text)}); return true;`);
}

export function clipboardTextIs(ctx, text) {      // answers yes or no; the content stays in the app
    return inMain(ctx, `return (await electron.clipboard.readText()) === ${JSON.stringify(text)};`);
}
```

Rules in the file's header comment: `withUserClipboard` is the outermost wrapper (it also surrounds the test's cleanup, so history is off
and a cut has finished emptying the clipboard before the restore); no `restartApp` inside; every importing test file adds
`export { restoreClipboard as afterEach } from "<relative>/helpers/clipboard.mjs";` (no test file has an `afterEach` today).

### 2. [x] Rewrite the tests of the table (mechanical)

- Every file in the table: add the `afterEach` re-export and wrap each listed test: `await withUserClipboard(ctx, async () => { <body> });`.
- `clipboard.test.mjs`: delete `saveClipboardText`, `restoreClipboardText`, the `previousClipboardText` variables and that parameter of
  `cleanupClipboardTest`. `captureText` stays (it writes made-up text from the renderer, which is what the test is about). Change the
  "Uncovered" comment at the top (the screen does not restore it → the helper restores it).
- `keyboard.test.mjs`: delete the two read/`finally` blocks; write with `writeClipboardText`. The second paste's `editor` is renamed
  `fillEditor`: without the inner blocks both declarations are in one scope.
- `capture-guard.test.mjs`: delete its `saveClipboard`, `restoreClipboard`, `writeText` and use the helper's `writeClipboardText`.
  Each of the two tests keeps the real function itself before patching
  (`globalThis.__captureGuardRead = electron.clipboard.read;` in the same `inMain`) and puts it back in its inner `finally`.
  `EXCLUDE_TYPE` stays (the test writes a marked copy).
- `menus.test.mjs`: replace the `waitFor` on `navigator.clipboard.readText()` by
  `ctx.expect(await ctx.waitFor(() => clipboardTextIs(ctx, href), Boolean)).toBe(true);`.
- Image tests: `ctx.expect(await withUserClipboard(ctx, () => ctx.app.pages[page.id].editor.copyImageToClipboard())).toBe(null);`.
- `transfer.test.mjs`: in `withBoard`, `await withUserClipboard(ctx, () => run(root, board));`.

### 3. [x] Runner guard: `integration-test/run.mjs`, `discoverTests`

`readFile` is already imported. After `await import(…)` of a test file:

```js
if (/\b(navigator|electron)\.clipboard\.read(Text)?\s*\(/.test(await readFile(file, "utf8"))) {
    throw new Error(`Test module ${file} reads the system clipboard; use tests/helpers/clipboard.mjs.`);
}
```

It matches no page-clipboard call (`editor.clipboard.readText()`), and `--list` runs it. It catches reads, not copies made by the app's
own buttons; those stay a review rule (ui-tests skill, step 4).

### 4. [x] Proof with a stand-in: two new files

`integration-test/tests/helpers/clipboard-stand-in.mjs` (US-2549 plans a clipboard and watcher stand-in: one shared file, not two):

- `installClipboardStandIn(ctx)`: in main, keeps the originals, then replaces `electron.clipboard.read`, `readText`, `write`, `writeText`
  and `clear` with functions over an in-memory value, and sets `globalThis.__uiClipboardNative` (`hasFormats`, `readFiles`, `writeFiles`
  over the same value). **It reads each property back and throws if any was not replaced**, before the caller writes anything.
  `read()` returns `[{ types, getType: async (type) => blob }]`; `write([item])` reads `item.types` / `item.getType`.
- `setStandIn(ctx, kind)`: `"rich"` (made-up plain text, HTML, PNG bytes and the exclusion type), `"empty"`, `"files"`, `"unreadable"`
  (`read()` returns `[]`, `hasFormats` true). Made-up strings are built in main from pieces
  (`["made-up", "clip", "text"].join("-")`), so no script text holds them whole.
- `standInState(ctx)`: booleans and counts only (formats equal to the `rich` ones, empty, file list equal, number of writes).
- `lastWrite(ctx)`: `{ types, text }` of the last text or item write (for US-2549; made-up content only, it is logged).
- `removeClipboardStandIn(ctx)`: puts the originals back.

`integration-test/tests/tools/test-runner/clipboard-helper.test.mjs`: see "Test".

### 5. [ ] Old logs (user's decision; delete nothing)

`integration-test/reports/` is not in git. Old runs hold the script steps that read the real clipboard; on this machine 109 `tests.log`
files contain that script text (some held only made-up text). This lists the file names, without showing any content:

```powershell
Get-ChildItem integration-test\reports -Recurse -File | Select-String -Pattern 'navigator.clipboard.readText' -List | ForEach-Object Path
```

Tell the user; they may delete the listed run folders (or all of `reports\runs`). Do not open or print the files.

## Test

New file `integration-test/tests/tools/test-runner/clipboard-helper.test.mjs`.

"clipboard helper: keeps every format and puts no content into the log", `requires: ["launch"]`.

1. It writes a nested test file and runs it with `runProduct` (`test-runner/helpers.mjs`), as `report-text.test.mjs` does. The nested
   file imports the helper and the stand-in by absolute `file:` URL (`pathToFileURL`), exports the helper's `restoreClipboard` as
   `afterEach`, and calls `removeClipboardStandIn` in `afterAll`.
2. Nested tests, each installing the stand-in first:
   - `rich`: `withUserClipboard` + `writeClipboardText("other")` inside → all four formats are back.
   - nested `withUserClipboard`: after the inner one returns, the content is still `"other"`; after the outer one, the original.
   - `empty` stays empty; `files` comes back as the same list.
   - `unreadable`: `withUserClipboard` rejects, `run` is not called, write count is 0.
   - "left by a test": `saveClipboard` and a write, no restore; the next test finds the original (the `afterEach` did it).
3. The outer test asserts: every nested test passed; `test-results/tests.log` contains `script.execute` (the check is not empty) and does
   not contain `made-up-clip-`.

Why it fails today: the helper does not exist, and the old way (`ctx.script` read, `writeText` back) puts the made-up text into the log and
loses the image and HTML. The stand-in means the real clipboard is never touched.

Results: the test passes (1 passed, 0 skipped). With the helper's restore broken on purpose to write only text, it fails
("every format comes back" and "a nested use keeps the first save" among the failed nested tests); the break was undone.

Not run by the proof, so they stay **"not run"** (they write the real clipboard): every rewritten test of the table. Also unproven: the real
`NATIVE` functions (PowerShell count, snip tool). The check that each rewritten file loads and passes the guard:
`node integration-test/run.mjs --list` (starts no app).

## Concerns

- **The app dies, hangs or is restarted between save and restore:** the saved content is lost and the test's content stays. Accepted:
  the other way is to write the user's clipboard to disk.
- **Formats outside `read()`:** besides files, what `read()` omits (for example rich text or a program's own formats) is not restored, and
  what it returns for them is not established (it would need the real clipboard). A clipboard with **only** such formats makes the save
  fail, so nothing is written. Failing on every extra format would fail whenever the user copied from Office or a browser.
- **Restored files** carry no "do not record" mark (the snip tool writes only the list and copy/cut). Windows' history does not keep files.
- **The user copies while a test runs:** the restore puts back the older content. While a test has history on, the test app can also record
  that copy, and `clipboard.items` previews are logged. Both need a user who works during the run; not changed here.
- **No redaction in the test host** for script results: the host cannot know that a script's result came from the clipboard without reading
  script text, and the same read can go through `window.screen.evaluate` or a main script. The helper plus the guard is enough.
- `explorer.test.mjs` and `folder-view.test.mjs` paste through the real clipboard; the stand-in does not change that.

## Differences from the epic design

The two functions of `capture-guard.test.mjs` cannot be moved as they are: they clear a clipboard that `read()` cannot return, do not
handle a file list through its owner (`persephone-snip`), undo a test's patch, and do not run after a timeout. The rule of the design (the
content never leaves the test app's main process) holds.

## Acceptance criteria

- [x] No test file reads the system clipboard into the test host; `run.mjs` refuses one that does.
- [x] Every test of the table uses `withUserClipboard`, and its file exports the `afterEach`.
- [x] The new test passes (and reports 0 skipped); `--list` succeeds; lint and typecheck pass.
- [ ] The user was told how to find the old log files.

## Documents at epic end

`doc/standards/integration-tests.md` and `.claude/skills/ui-tests/SKILL.md`: a test that touches the clipboard uses
`tests/helpers/clipboard.mjs` (and the `afterEach`). No user guide, no new English messages.

## Files changed

| File | Change |
|---|---|
| `integration-test/tests/helpers/clipboard.mjs` | New: save, restore, `withUserClipboard`, write and compare |
| `integration-test/tests/helpers/clipboard-stand-in.mjs` | New (shared with US-2549) |
| `integration-test/tests/tools/test-runner/clipboard-helper.test.mjs` | New test |
| `integration-test/run.mjs` | Refuse a test file that reads the system clipboard |
| `tools/clipboard/{clipboard,capture-guard}.test.mjs` | Use the helper |
| `editors/grid/keyboard.test.mjs`, `shell/menus/menus.test.mjs` | Use the helper |
| `editors/{image,svg,mermaid,html}/*.test.mjs` | Wrap the image copy |
| `sidebar/explorer/explorer.test.mjs`, `editors/folder/folder-view.test.mjs` | Wrap the file-clipboard tests |
| `boards/trees/transfer.test.mjs`, `capabilities/voice/voice-typing.test.mjs` | Wrap |

No change: `src/` (including `src/test-host/context-operations.ts` and `storage-state-redaction.ts`), `helpers/main-script.mjs`,
`input.test.mjs`, `report-text.test.mjs`.
