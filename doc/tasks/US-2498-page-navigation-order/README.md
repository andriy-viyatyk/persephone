# US-2498: The newest navigation of a page wins

Epic: [EPIC-263](../../epics/EPIC-263.md). Finding CORE-B9
([04-renderer-core.md](../../reviews/code-review-2026-12-21/04-renderer-core.md)). The finding is present in today's code.

## Differences from the epic design

The design ("one navigation counter per page, ask again after the build") holds. It needs these additions:

1. **The counter carries an `AbortSignal`.** A bare counter cannot stop the older read, and a read that fails later shows
   a toast for a navigation nobody wants. `LatestRequest` (`core/utils/latest-request.ts`) does not fit: it has one load
   and one apply step, gives no signal and no place to dispose a dropped value.
2. **The answer to "save changes?" is remembered while navigations of the page overlap.** Without this the second of two
   navigations asks again after "Don't save", with nothing changed.
3. **One open question per document.** The navigation question and `page.close()` use the same pending answer.
4. **"Got edits since" needs a value to compare.** `modified` stays true after "Don't save", so an editor gives an
   `unsavedStamp()`.
5. **Order is set when the navigation is requested** (`lifecycle.navigatePageTo`, `history.back/forward`), not when the
   navigator starts building: the board interceptor and the history source checks await before it.
6. **`markSessionOnly` moves to the attach step.** Today a navigation that attaches nothing has already deleted the
   page's cache files from disk and made the page session-only.

## Goal

When two navigations of one page overlap, the one requested last decides what the page shows. No navigation replaces a
document that holds edits the user was not asked about.

## Background

### The awaits of `navigatePageTo` (`api/pages/PageNavigator.ts`) and what can change in them

| Await | What can happen during it | Today |
|-------|---------------------------|-------|
| `interceptNavigatePageTo` (lifecycle: board source context, board manifest) | a second navigation, page closed | order can invert |
| `page.restore.ready` | page closed (rejects), second navigation | - |
| `page.switchMainEditor(monaco)` (reveal path) | second navigation | reveal lands on another document |
| `oldEditor.confirmRelease()` (dialog, Save, Save As dialog) | scripts/MCP/links navigate; page close asks too | two dialogs possible |
| `reuse*` -> `page.setMainEditor` | nothing (`setMainEditor` has no await inside) | safe |
| `buildEditor`: `appFs.exists`, `createEditorFromFolder`, `constructEditorFromFile`, `restoreOpenedEditor`, `host.restore` (the slow one) | second navigation; typing or a script edit in the old document; editor switch or panel promote; back/forward; page closed; page moved to another window; Save As | old document disposed with its draft, no question; a removed page gets an editor attached; the older navigation wins; `leavingEntry` in history is stale |

`setMainEditor` disposes the replaced editor, and `TextFileModel.dispose` deletes its draft.

### Existing pieces to reuse

- `PageRestore` (`api/pages/PageRestore.ts`): the pattern of a small per-page collaborator held by `PageModel`.
- `TextFileModel.flushPendingEdits()`: takes text an editor still holds.
- `restoreOpenedEditor(editor, { signal })` (`editors/base/host-transfer.ts`) already accepts a signal, and
  `TextFileIOModel.restore` already passes it to `pipe.readText`.
- `transferHostInto` already discards a switch overtaken by a navigation (`mainAtStart`). Unchanged.

## Rules and their owner

New class `PageLeave` in `src/renderer/api/pages/PageLeave.ts`, held as `PageModel.leave`. It owns: which navigation is
current, the one pending "save changes?" answer per document, and the answer already given.

```ts
export interface NavigationTicket {
    /** Aborted when a newer navigation starts or the page leaves the window. */
    readonly signal: AbortSignal;
    /** The owner of the ticket calls this once, in `finally`. */
    end(): void;
}

export class PageLeave {
    private current?: AbortController;
    private running = 0;
    private accepted?: { document: object; stamp: unknown; modified: boolean };
    private readonly asking = new Map<object, Promise<boolean>>();

    begin(): NavigationTicket {
        this.current?.abort();
        const controller = this.current = new AbortController();
        this.running++;
        let ended = false;
        return {
            signal: controller.signal,
            end: () => {
                if (ended) return;
                ended = true;
                // An answer is good only for the navigations that overlap the one it was given to.
                if (--this.running === 0) this.accepted = undefined;
            },
        };
    }

    cancel(): void { this.current?.abort(); }

    /** The only way a page asks about one editor: a second request joins the open question. */
    ask(editor: EditorModel, reason: EditorReleaseReason = "normal"): Promise<boolean> {
        const document = editor.contentHost ?? editor;
        const pending = this.asking.get(document);
        if (pending) return pending;
        if (reason !== "normal") return editor.confirmReleaseFor(reason);
        const answer: Promise<boolean> = editor.confirmReleaseFor(reason).finally(() => this.asking.delete(document));
        this.asking.set(document, answer);
        return answer;
    }

    /** True when the user's last "yes" still describes the document. */
    covers(editor: EditorModel): boolean {
        editor.contentHost?.flushPendingEdits();
        const given = this.accepted;
        return !!given && given.document === (editor.contentHost ?? editor)
            && given.stamp === editor.unsavedStamp() && given.modified === editor.modified;
    }

    async confirmLeave(editor: EditorModel): Promise<boolean> {
        const answer = this.ask(editor);
        // Read after the question started: `confirmRelease` first writes pending data, then waits for the user.
        const stamp = editor.unsavedStamp();
        if (!(await answer)) return false;
        this.accepted = { document: editor.contentHost ?? editor, stamp, modified: editor.modified };
        return true;
    }
}
```

The key is `contentHost ?? editor`, so an editor switch that keeps the document does not cause a second question.

`EditorModel` (`editors/base/EditorModel.ts`), beside `needsReleaseConfirmation`:

```ts
/** A value that changes with every new unsaved edit; `modified` alone stays true after "Don't save". */
unsavedStamp(): unknown { return this.contentHost?.state.get().content; }
```

`ImageEditor` overrides it: `return this.annotations.state.get().marks;`. A board without a content host needs no
override: "Don't save" sets `modified` to false, so a new edit changes `modified`.

## Implementation plan

- [x] **1. `api/pages/PageLeave.ts`** (new) as above.
- [x] **2. `editors/base/EditorModel.ts`, `editors/image/ImageEditor.ts`:** `unsavedStamp()`.
- [x] **3. `api/pages/PageModel.ts`:** `readonly leave = new PageLeave();`. In `runConfirmRelease` replace both
  `editor.confirmReleaseFor(reason)` / `main.confirmReleaseFor(reason)` with `this.leave.ask(..., reason)`.
- [x] **4. Other single-editor questions on a page** use `page.leave.ask(editor)`: `rebuildEditorOverFile`
  (`editors/base/editor-switch-strategies.ts`), `transitionPageToBoardInfo` (`editors/board-info/open-board-info.ts`),
  `releaseBoardFromPage` (`api/boards/board-lifecycle.ts`).
- [x] **5. `api/pages/PagesModel.ts` `removePage`:** call `page.leave.cancel()` first. Close and both branches of
  `movePageOut` go through `removePage`, so their pending reads stop. (US-2497 keeps this: a departing page leaves
  through `removePage`.)
- [x] **6. `api/pages/PageNavigator.ts`** (below).
- [x] **7. `api/pages/PagesLifecycleModel.ts`:** the method only supplies the interceptor, so the file shrinks:

```ts
navigatePageTo = (pageId, newFilePath, options?) =>
    navigatePageTo(this.model, pageId, newFilePath, options,
        (current) => this.interceptNavigatePageTo({ pageId, newFilePath, options: current }));
```

- [x] **8. `api/pages/PageHistory.ts` `replay`:** after the `entry` check, `const ticket = this.page.leave.begin();`,
  pass `ticket` in the navigate options (add it to the `navigate` field type), `ticket.end()` in `finally`. After the
  `appFs.exists` and `pipeFromPersistedSource` awaits the navigator's own check covers an aborted ticket.
- [x] **9. `editors/content-host/TextFileIOModel.ts` `readSource`:** an aborted read is not a source error.

```ts
// before
const fileContent = await pipe.readText(options);
// after
let fileContent: string;
try {
    fileContent = await pipe.readText(options);
} catch (error) {
    if (options?.signal?.aborted) return undefined;
    throw error;
}
```

  Without this `SourceSync.load` reports the `AbortError` as a failed read.
- [x] **10. `api/types/pages.d.ts` `navigatePageTo`** comment: "Resolves `false` when the page does not exist, the user
  cancels, the page is closed, or a newer navigation of the page replaced this one." `assets/editor-types/` is copied by
  the Vite plugin. Check the same sentence fits the summary row in `scripting/api-wrapper/PageCollectionWrapper.ts`.
- [x] **11. Docs:** a `key-files.md` row for `PageLeave.ts`; a short paragraph in `architecture/pages-architecture.md`.

### `PageNavigator.ts` in detail

`NavigatePageToOptions` gets `ticket?: NavigationTicket` (set by `PageHistory` only).

Entry:

```ts
export async function navigatePageTo(model, pageId, newFilePath, options?, intercept?): Promise<boolean> {
    const page = model.query.findPage(pageId);
    // Before the first await: the order of requests is the order of navigations.
    const own = options?.ticket ? undefined : page?.leave.begin();
    const ticket = options?.ticket ?? own;
    try {
        if (intercept) {
            const outcome = await intercept(options);
            if (outcome.kind === "take") return true;
            options = outcome.options ?? options;
        }
        if (!page || !ticket) return false;
        const wanted = () => !ticket.signal.aborted && model.query.findPage(pageId) === page && !page.isInert;
        try {
            return await runNavigation(model, page, newFilePath, options, ticket.signal, wanted);
        } catch (error) {
            if (!wanted()) return false;
            throw error;
        }
    } finally {
        own?.end();
    }
}
```

The interceptor still runs for a page id that does not exist, as today.

`runNavigation` is today's body with these changes:

- `if (!wanted()) return false;` after `page.restore.ready` and after `page.switchMainEditor(monaco)`.
- `confirmLeaveCurrentEditor` becomes a loop, used before the build and again after it:

```ts
/** Asks until the main editor, as it is now, may be left. */
async function mayLeave(page, wanted, sourceLink): Promise<boolean> {
    for (;;) {
        if (!wanted()) return false;
        const editor = page.mainEditor;
        if (!editor || editor.survivesNavigation(sourceLink) || page.leave.covers(editor)) return true;
        if (!(await page.leave.confirmLeave(editor))) return false;
    }
}
```

  It ends because a second turn needs a new main editor, new edits or a changed `modified`. An unmodified editor never
  shows a dialog.
- `leavingEntry` is captured right before each `setMainEditor` (after the last question), not at the start. So Save As,
  an editor switch or an untitled file saved during the wait give the right history entry.
- `if (options?.sessionOnly) page.markSessionOnly(...)` moves to the same places: before the reuse attach and before the
  fresh attach. `buildEditor` gets `!!(page.sessionPrivacy || options?.sessionOnly)`.
- Fresh path:

```ts
const editor = await buildEditor(newFilePath, options, sessionOnly, signal);
if (!(await mayLeave(page, wanted, options?.sourceLink))) {
    await discard(editor);
    return false;
}
// From here to the attach there is no await.
const leavingEntry = page.history.capture(page.mainEditor);
```

  `discard` is `editor.dispose()` in a `try` with `console.warn`. The existing `catch` around the attach stays.
- `buildEditor(..., signal)`: no `ui.notify` and no fallback text editor once `signal.aborted` (check after
  `appFs.exists`, and in both `catch` blocks rethrow when aborted); after `constructEditorFromFile`, return without
  restoring when aborted; call `restoreOpenedEditor(editor, { signal })`.
- `reuseNavigationTarget` / `reuseEditorForFile`: unchanged apart from the two moved lines above. No build, so nothing to
  drop.

### Cleanup of a dropped navigation

| Thing | Action |
|-------|--------|
| built editor | `discard`; a text host deletes its own draft files in `dispose` |
| `options.pipe` | stays with the caller, which already disposes it on `false` (`open-handler.ts`, `PageHistory.replay`). `ContentPipe.dispose` after the editor disposed it is what today's error path does |
| session-only marks | the page is not marked. The id of the discarded editor stays in `editorCache`'s memory set, which is harmless (the set lives as long as the window) |
| toasts | none after the abort (step 9 and `buildEditor`); a failure before the newer request was reported while it was wanted |
| history | nothing committed; `HistoryMove.committed` stays unset |
| open session | `registerOpenSession` runs only after the attach |

### Result and callers

A dropped or cancelled navigation returns `false`. `open-handler.ts`: disposes the pipe, leaves `openedPageId` unset.
`PageHistory.replay`: returns `false`, stacks unchanged. `PageCollectionWrapper.navigatePageTo` (scripts): resolves
`false`. `openFile`'s reveal call ignores the value. An interceptor `take` (single-instance board) returns `true` and
also aborts an older pending navigation of the source page.

### Which navigation wins

Always the one requested last, including one that only reveals a line, reuses an editor already on the page, or is routed
to a board page. If the user cancels the newer one, the older one stays dropped and the page keeps its document. A second
Back while one is pending is still ignored (`PageHistory.busy`); a link clicked during a pending Back wins over it.

## Tests

New file `integration-test/tests/core/documents/navigation-order.test.mjs`.

**Deterministic slow load:** like `editors/switching/held-switch.test.mjs`, patch a function in the renderer through
`ctx.script`. Here `require("fs").promises.readFile` (used by `FileProvider.readBinary`) holds reads of one fixture path
until the test calls `release()` (calls the original with the original arguments, so an aborted signal rejects) or
`fail()` (rejects). `finally` releases and restores. The navigation is started without await:
`window.__us2498.result = "pending"; app.pages.navigatePageTo(id, path).then(r => window.__us2498.result = r, e => window.__us2498.result = String(e));`.
The HTTP fixture `/delay` is timed, so it is not used.

| Test | User steps | Fails today because |
|------|------------|---------------------|
| the last file opened stays, and the dropped load is silent | open `a`; navigate to `slow` (held); navigate to `b`; `fail()`. Expect `b`, result `false`, no "Failed to" or read-error alert, Back returns to `a` | the failed read toasts and replaces `b` |
| the same with a load that succeeds | navigate to `slow`, then `b`, `release()`; expect `b` | the page jumps to `slow` |
| text typed while a file loads is asked about | open `a`; navigate to `slow`; type; `release()`; "Unsaved Changes" appears; cancel. Expect `a` with the text, modified, result `false` | no dialog, the text is gone |
| "Don't Save" is asked once | open `a`, type; navigate to `slow`; click "Don't Save"; navigate to `b`; expect `b` with no dialog; `release()`; still `b` | a second dialog opens |
| an edit after "Don't Save" is asked about again | open `a`, type; navigate to `slow`; "Don't Save"; type more; `release()`; dialog appears again; cancel; both texts present | no second dialog |
| a page closed while a file loads gets nothing | navigate to `slow`; close the page; `release()`. Expect result `false`, page absent | result is `true` (editor attached to the removed page) |

Waiting for the dialog and answering it use `dialogs[0]` with `{ dialog: true }`, as in `held-switch.test.mjs`.
A move to another window is not tested here (US-2497 owns those tests); it takes the same `removePage` path as close.

## Test results

`npm run test:ui -- --area core/documents --test "Navigation order"`. `typeAtEnd` and `navigate` in the test allow an
open question in the app.

| Test | Before the fix | After |
|------|----------------|-------|
| the last file asked for stays, and a dropped load that fails is silent | failed: dropped navigation resolved `true` | passed |
| the last file asked for stays when the dropped load succeeds | failed: dropped navigation resolved `true` | passed |
| text typed while a file loads is asked about | failed: no question | passed |
| Don't Save is asked once for overlapping navigations | failed: asked a second time | passed |
| an edit made after Don't Save is asked about again | failed: no second question | passed |
| a page closed while a file loads gets nothing | failed: "Cannot register a cleanup on a disposed DisposableStore" | passed |

`npm run typecheck` and `npm run lint` pass.

## Implementation notes

- `leaveThen` (`PageNavigator.ts`) runs the attach itself after the last check, so no `await` separates the check from
  `setMainEditor`. The two reuse lookups are one synchronous `reusableEditor` for the same reason.
- `PageLeave.confirmLeave` flushes pending editor text before it asks, so a debounced edit does not cause a second
  question.
- A Back or Forward overtaken before it reaches the navigator returns before the interceptors.

## Concerns (resolved)

- **Panel promote or editor switch during a load:** not a navigation. The load finishes and asks about the new main editor
  when it holds unanswered edits.
- **A switch that keeps the document, after "Don't Save":** same document and stamp, no second question.
- **Question opened by the newer navigation while the older one's question is open:** it joins it. The older one then sees
  the aborted signal and stops.
- **Close during a load with the question open:** close joins the same answer; after "Don't Save" the page is removed and
  the navigation stops.
- **A temp untitled page** is left without a question while untouched by the user (existing rule). Typing clears `temp`
  and changes the stamp, so it is asked about.
- **Order before `navigatePageTo`:** link parsers and resolvers run first; the only I/O there is a `stat`
  (`content/resolvers.ts`). Accepted.
- **Editors whose `restore` ignores the signal** (image, archive, boards): they finish loading and are then discarded.
  A toast from inside their own load can still appear. Accepted.
- **`PageModel` is on the "only shrink" list:** it gets one field; the logic is in `PageLeave`.

## Related bug, not fixed here

`rebuildEditorOverFile` and `folderFactoryStrategy` (`editors/base/editor-switch-strategies.ts`), and the category strategy
(`editors/category/editor-switch-strategies.ts`), call `page.setMainEditor` after an await without checking that the main
editor is still the one the switch started from. A navigation that completes in between is replaced by the old file or
folder. `transferHostInto` already has that check.

## Acceptance criteria

- Of two overlapping navigations the later request is shown, for links, Explorer, scripts, Back/Forward and reveal.
- Edits made in the old document during a load are asked about; Cancel keeps the document and its draft.
- "Don't Save" is not asked again unless there are newer edits. A page never has two questions open for one document.
- A closed or moved page gets nothing attached.
- A dropped navigation adds no history entry, shows no toast, does not mark the page session-only, and returns `false`.
- `npm run typecheck`, `npm run lint` and the new test file pass.

## Files changed

| File | Change |
|------|--------|
| `src/renderer/api/pages/PageLeave.ts` | new: navigation ticket and release question |
| `src/renderer/api/pages/PageNavigator.ts` | ticket, second question, cleanup, moved history capture and session mark |
| `src/renderer/api/pages/PageModel.ts` | `leave` field; `runConfirmRelease` asks through it |
| `src/renderer/api/pages/PagesModel.ts` | `removePage` cancels |
| `src/renderer/api/pages/PagesLifecycleModel.ts` | passes the interceptor to the navigator |
| `src/renderer/api/pages/PageHistory.ts` | ticket from the start of Back/Forward |
| `src/renderer/editors/base/EditorModel.ts`, `editors/image/ImageEditor.ts` | `unsavedStamp()` |
| `src/renderer/editors/content-host/TextFileIOModel.ts` | aborted read is silent |
| `src/renderer/editors/base/editor-switch-strategies.ts`, `editors/board-info/open-board-info.ts`, `api/boards/board-lifecycle.ts` | ask through `page.leave` |
| `src/renderer/api/types/pages.d.ts` | return value comment |
| `integration-test/tests/core/documents/navigation-order.test.mjs` | new |
| `doc/architecture/key-files.md`, `doc/architecture/pages-architecture.md` | pointers |

## Files that need no change

`content/open-handler.ts`, `core/utils/latest-request.ts`, `editors/base/host-transfer.ts`, `editors/base/editor-switch.ts`,
`editors/content-host/SourceSync.ts`, `editors/content-host/TextFileActionsModel.ts`, `api/pages/PageRestore.ts`,
`api/boards/board-page-router.ts`, `content/ContentPipe.ts`, `integration-test/lib/http-fixtures.mjs`.
