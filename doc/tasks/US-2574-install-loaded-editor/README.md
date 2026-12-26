# US-2574: One owner for "install the new editor after a wait"

Epic: [EPIC-276](../../epics/EPIC-276.md). Findings: EDC2-B8, EDC2-2 in
[08-editors-content.md](../../reviews/code-review-2026-12-24/08-editors-content.md).

## Goal

Every switch strategy that waits for a new editor installs it through one owner. A closed page or a page that moved on
disposes the new editor. When the old document changed during the load, the question comes and the load runs again, so
the new editor never shows text older than the file.

## Background

The bug exists today.

- `editors/base/editor-switch-strategies.ts`, `rebuildEditorOverFile` asks (`page.leave.ask`) **before** the load, then
  calls `page.setMainEditor(built)` with no check. The folder strategy in the same file and the one in
  `editors/category/editor-switch-strategies.ts` call `page.setMainEditor(next)` after `await` with no check and no
  question. `editors/board/editor-switch-strategies.ts` reaches `rebuildEditorOverFile` through `boardSimpleStrategy`.
- Results: text typed during the load is thrown away; a closed page gets the new editor attached and never disposes it
  (`PageModel.setMainEditor` checks only `isInert`); a navigation that finished first is replaced.
- `editors/base/host-transfer.ts`, `transferHostInto` already checks "closed" (a `page.disposed` subscription), "moved
  on" (`page.mainEditor !== mainAtStart`) and late edits.
- `api/pages/PageNavigator.ts`, `leaveThen(page, wanted, sourceLink, attach)` already is "ask until the main editor, as
  it is now, may be left, then attach in the same turn". It pulls remote edits, honors `survivesNavigation` and uses
  `PageLeave.covers`, so an unchanged document is not asked about twice.

## Design

1. **`replaceMainEditor(page, oldEditor, load)`** in `host-transfer.ts` owns the strategies that build an editor
   themselves (`rebuildEditorOverFile`, the folder strategy, the category folder strategy). It loops: ask, load, check.
   - Ask: `leaveThen` with nothing to attach. It asks unless the old editor survives (`survivesNavigation`) or the last
     answer still holds, and pulls remote edits. A Cancel returns, so nothing is loaded.
   - Load: `load()`. `undefined` or a throw keeps the old editor, as today.
   - Check: a closed or inert page, or another main editor, disposes the new editor. Else pull remote edits. When the old
     editor survives or `page.leave.covers(oldEditor)`, install in the same turn. Else dispose the new editor and loop.
2. **`installLoadedEditor`** is the low-level step shared with `transferHostInto`: current page, then install; else give
   back a lent document and dispose. It asks nothing. Between its check and `setMainEditor` there is no `await`.
3. **`leaveThen` moves from `api/pages/PageNavigator.ts` to `api/pages/PageLeave.ts`**: the loop needs the same "may
   leave" rule, and importing `PageNavigator` from `host-transfer.ts` would be a cycle.
4. **`PageLeave.hold()`** keeps an answer across the load without overtaking a navigation. `begin()` cannot be used: it
   aborts the current navigation, and `runNavigation` itself calls `switchMainEditor` (the reveal path). Without a hold
   or a ticket, a remembered answer would stay until some later navigation ends.
5. **A reused folder editor** (`findReusableFolderEditor`) has no wait before `setMainEditor`, keeps calling it
   directly, and never reaches either function, so it is never disposed.
6. **Folder editors with nothing unsaved cause no question.** Category, Git Tree, Mneme root and Explorer do not
   override `confirmRelease` (base: `true`, no dialog); a board folder editor asks only when `modified`.

## Implementation plan

- [x] `src/renderer/api/pages/PageModel.ts`, next to `isInert`:
  `get isDisposed(): boolean { return this.pageDisposed; }`
- [x] `src/renderer/api/pages/PageLeave.ts`:

```ts
/** Keeps an answer of `confirmLeave` for an install after a wait. Unlike `begin`, overtakes nothing. */
hold(): () => void {
    this.running++;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        if (--this.running === 0) this.accepted = undefined;
    };
}
```

  and `export async function leaveThen(...)` moved unchanged from `PageNavigator.ts` with its comment (type-only imports
  of `PageModel` and `ILinkData`).
- [x] `PageNavigator.ts`: import `leaveThen` from `./PageLeave`, delete the local copy.
- [x] `editors/base/host-transfer.ts`, add:

```ts
/** A document that the old editor lent to the new one for the load. */
export interface LentDocument {
    release(): void;
    giveBack(): void;
}

const stillMain = (page: PageModel, editor: EditorModel | null) =>
    !page.isDisposed && !page.isInert && page.mainEditor === editor;

/** Install a loaded editor in place of `expectedMain`, or dispose it when the page closed or moved on. */
export async function installLoadedEditor(
    page: PageModel,
    expectedMain: EditorModel | null,
    next: EditorModel,
    lent?: LentDocument,
): Promise<void> {
    if (stillMain(page, expectedMain)) {
        lent?.release();
        await page.setMainEditor(next);
        return;
    }
    lent?.giveBack();
    await disposeFailed(next);
}

/**
 * Replace `oldEditor` with an editor that loads the document itself. `load` runs again after the question when the
 * old document changed during the load, so the new editor never shows older text.
 */
export async function replaceMainEditor(
    page: PageModel,
    oldEditor: EditorModel,
    load: () => Promise<EditorModel | undefined>,
): Promise<void> {
    const release = page.leave.hold();
    try {
        for (;;) {
            const current = () => stillMain(page, oldEditor);
            if (!(await leaveThen(page, current, undefined, async () => {}))) return;
            const next = await load();
            if (!next) return;
            const pull = oldEditor.contentHost?.remoteEdits.pull();
            if (pull) await pull;
            // From here to `setMainEditor` there is no `await`.
            if (current() && !oldEditor.survivesNavigation() && !page.leave.covers(oldEditor)) {
                await disposeFailed(next);
                continue;
            }
            await installLoadedEditor(page, oldEditor, next);
            return;
        }
    } finally {
        release();
    }
}
```

- [x] `transferHostInto`: remove the `closed` flag and `unwatch` (use `page.isDisposed` in `oldOnPage`, the pull check
  and the catch block). Replace everything from `unwatch(); if (closed)` to the end.

  Before: the three checks, `releaseContentHost`, `await page.setMainEditor(next)`.

  After:

```ts
    await installLoadedEditor(page, mainAtStart, next, host && took() ? {
        release: () => {
            host.flushPendingEdits(); // `release` does not flush: take an edit younger than the debounce first
            oldEditor?.traits.get(CONTENT_HOST_TRAIT)?.releaseContentHost();
        },
        giveBack: returnDocument,
    } : undefined);
```

  `host` is a `let`; copy it to a `const` for the closure. The late `remoteEdits.pull()` above stays. `returnDocument`
  already does nothing on a closed page.
- [x] `editor-switch-strategies.ts`, `rebuildEditorOverFile`:

```ts
// before
const released = await page.leave.ask(oldEditor);
if (!released) return;
const built = await guard(...);
if (!built) return;
...
await page.setMainEditor(built);

// after
await replaceMainEditor(page, oldEditor, async () => {
    const built = await guard(...);
    if (!built) return undefined;
    ... // the two state updates, unchanged
    return built;
});
```

- [x] Same file, `folderFactoryStrategy`: the branch that builds `next` becomes the body of `load`
  (`await replaceMainEditor(page, oldEditor, async () => { ...; return next; })`). The `existing` branch stays.
- [x] `editors/category/editor-switch-strategies.ts`: the same.
- [x] `doc/architecture/key-files/editors-core.md` (host-transfer row: add `replaceMainEditor`, `installLoadedEditor`),
  `pages-shell.md` (PageLeave row: add `leaveThen`).

## Callers of `setMainEditor` after an `await` (listed only, not changed)

| Caller | Same class? |
|---|---|
| `api/pages/PagesLifecycleModel.ts`, `retryOpen` (both calls) | Yes: no check of closed or moved page after dispose, pipe and editor construction |
| `editors/base/host-transfer.ts`, `moveToTextEditor` | Yes, narrower: `canMove` is checked before `createEditor`, not after it |
| `editors/board-info/BoardInfoEditorModel.ts`, `uninstall` and `unregister` | Yes: clears the main editor without checking that the page still shows this one |
| `editors/board-info/open-board-info.ts`, old editor without a document | Narrower: not a switch strategy; it asks before the load, so an edit during it is lost |
| `api/pages/PageNavigator.ts`, `reuse` and `attach` | No: `leaveThen` checks in the same turn |
| `PageModel.promoteToMain`, folder-editor reuse in the two folder strategies | No: no wait before |

The first four go to one backlog line in `doc/tasks/backlog.md`.

## UI test (write first)

New file `integration-test/tests/editors/switching/held-rebuild.test.mjs`. Copy the helpers `hold`, `waitForHeld`,
`release`, `unhold`, `clickSwitch`, `typeAtEnd`, `dismissAlerts` from `held-switch.test.mjs` (move them to
`editors/switching/helpers.mjs` and import them in both files). Board: the unchanged fixture
`boards/content-open/none` (`editorKind: "simple"`, `*.us2548`), trusted with `trustFixtureBoard`.

Setup for each test: write `us-2574/<name>/sample.us2548` with `fixture-original`, `pages.openFile`, wait for
`board-editor:<root>`, click the `monaco` switch segment (rebuild, nothing to ask), wait for the text. Then
`hold(ctx, 'getBoardSnapshot')`, click the board segment, `waitForHeld`.

1. `text typed while the board loads is asked about`: type `-edited` in Monaco, `release`. Expect a dialog titled
   `Unsaved Changes`; `dialogs[0].cancel`. Editor is `monaco`, content `fixture-original-edited`, page modified, file
   unchanged. **Today:** no dialog, the board is installed and the text is gone.
2. `a page closed during the load keeps no editor`: before the click, start the switch from a script instead
   (`window.__us2574done = false; app.pages.findPage(id).editorSwitches.switchTo(<boardEditorId>).catch(() => {}).finally(() => { window.__us2574done = true; }); window.__us2574page = app.pages.findPage(id).page;`).
   After `waitForHeld`, `pages.closePage`, `release`, wait for `__us2574done`. Expect
   no board editor in `window.__us2574page.editors`, then wait for the list to be empty (the closed
   page drops the old editor when its disposal ends). **Today:** the board is in the list.
3. `a navigation that finished first stays`: after `waitForHeld`,
   `pages.navigatePageTo(id, us-2574/moved/other.txt)`, wait for its content, `release`, wait for the switch promise (as
   in 2). The page shows `monaco` with the other file's content. **Today:** the board replaces it.
4. `Save after the load loads the board again`: type `-edited` during the hold, `release`, answer `Save`. The fixture
   board shows no file text, so count the loads: before the first click wrap `sendMessage` with a counter of
   `getBoardSnapshot` requests (installed before `hold`, so held requests count when they go out). Read the count while
   the dialog is open (`{ dialog: true }`); after the board is the editor the count is higher and the file holds
   `fixture-original-edited`. **Today:** no dialog.

An answered question that is not asked again is covered by the existing behavior of `covers`; check once by hand
(modify, switch, `Don't Save`: one dialog).

Run: `npm run test:ui -- --area editors/switching --test "<name part>"`; also the changed `held-switch` tests.

## Test results

`--test "Held rebuild"`: before the fix 4 failed (no dialog in 1 and 4; the closed page got the board; the board
replaced the navigated page); after it 4 passed. `--test "Held switch"`: 4 passed after it. `failed-switch` is not
touched and was not run. The one-dialog check by hand was not done.

Test technique: the shared `clickSwitch` marks the segment and then clicks it. A position read from
`editorSwitches.options` went stale when File Diff appeared in the switch and hit that segment.

`doc/tasks/backlog.md` is not edited here; the backlog line is left to the epic owner.

## Concerns

- A document that changes on disk during every load (a log that is written all the time, a load slower than the writes)
  makes the loop load again each time, with no dialog while nothing is unsaved. The user can end it by navigating or
  closing the page. If that is not enough, install when `!oldEditor.modified` after a second load.
- A failed `next.restore()` in the folder factory branch still leaves `next` undisposed (old behavior, not in the
  findings).
- A folder switch now asks when the old folder editor is modified and would be disposed. Today it discards silently.
- If `getBoardSnapshot` is not requested by the simple board's restore on a warm registry, pick the request that
  `BoardEditorModel.restore` awaits; the test must fail on today's code before the fix.

## Acceptance criteria

- The four tests pass and failed before the fix. The `held-switch` and `failed-switch` tests touched pass.
- No switch strategy calls `setMainEditor` after an `await` outside `installLoadedEditor`.
- An unchanged or already answered document is asked about at most once; a folder editor with nothing unsaved, never.
- `npm run typecheck` and `npm run lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/editors/base/host-transfer.ts` | `replaceMainEditor`, `installLoadedEditor`; `transferHostInto` uses the latter |
| `src/renderer/editors/base/editor-switch-strategies.ts` | rebuild and folder strategies use it |
| `src/renderer/editors/category/editor-switch-strategies.ts` | uses it |
| `src/renderer/api/pages/PageLeave.ts` | `hold`, `leaveThen` |
| `src/renderer/api/pages/PageNavigator.ts` | imports `leaveThen` |
| `src/renderer/api/pages/PageModel.ts` | `isDisposed` |
| `integration-test/tests/editors/switching/held-rebuild.test.mjs`, `helpers.mjs`, `held-switch.test.mjs` | tests, shared helpers |
| `doc/architecture/key-files/editors-core.md`, `pages-shell.md`, `doc/tasks/backlog.md` | rows, backlog line |

No change: `editors/board-info/open-board-info.ts`, `editors/board/editor-switch-strategies.ts`, `editors/base/editor-switch.ts`,
`editors/editor-factory.ts`, `editors/board/BoardEditorModel.ts`.
