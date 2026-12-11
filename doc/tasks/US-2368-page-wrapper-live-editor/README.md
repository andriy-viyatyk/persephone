# US-2368: `PageWrapper` reads the live editor

**Epic:** [EPIC-242](../../epics/EPIC-242.md) · **Finding:** SCR-8 in
[06-scripting-ai-vision.md](../../reviews/refactoring-2026-12/06-scripting-ai-vision.md) · **Runs after** US-2361
(it also edits `PageWrapper`; see [Overlap](#overlap-with-us-2361))

## Goal

Make the page the identity of `PageWrapper`. One private getter resolves the page's current editor from the live page
model, and every member reads through it, so a script's long-lived `page` global stops reporting the new editor for
`page.editor` while `page.content`, `language` and `data` still read the old one. The agent-visible fix, in one line for
the epic notes: *after `page.editorSwitches.switchTo(...)` or a navigation that replaces the main editor, `page.content`,
`language`, `title`, `data` and the rest now follow the new editor instead of the one the script started with.*

## Background

### The problem (verified in `src/renderer/scripting/api-wrapper/PageWrapper.ts`)

`PageWrapper` takes a captured `model: EditorModel | null` as its first constructor argument plus an optional
`pageModel`. Members split in two:

- **Captured `model`:** `title`, `modified`, `filePath`, `content` (get/set), `language` (get/set), `data`,
  `hasEditor`, the `currentEditorId()` fallback, `browserState()` (and through it `aiRestricted` and the `url` line in
  `aiSummary`, which also casts `this.model` to `BrowserEditor`).
- **Live (`pages.query.findPage(id)?.mainEditor`, via the private `mainEditor` getter):** `editor`, `pipe`'s
  fallback branch, `save`, `currentEditorId()`'s first choice.

`runScript` was patched to build a fresh `PageWrapper` from the live editor, a local fix for the general problem.

### Construction sites (all verified)

| Site | What it passes | Has a page? |
|------|----------------|-------------|
| `ScriptContext.ts` constructor: `new PageWrapper(page, releaseList, outputFlags, callContext)` | the script's `EditorModel` (`options.page`) | Yes, always. Every producer hands a page's editor: `resolveRendererScriptEditor` (`root.ts` `script.execute`) returns `page.mainEditor`; `board-host-rpc.ts` `resolveBoardHost` passes `page.mainEditor`; `ScriptRunner.runWithResult` gets the editor from `PageWrapper.runScript` (`attached` = main editor) or `run-page-script.ts` `runPageScript` (see "Non-main editor" below); `AutoloadRunner` and `ai-vision/call.ts` pass no page, so `ScriptContext.page` is `undefined` and nothing changes. `ScriptRunner.resolveCurrentEditor` re-finds the editor by id among `page.editors` and throws "no longer attached" if absent. |
| `PageCollectionWrapper.wrap` and `get all` | `page.mainEditor ?? null` plus `pageModel = page` | Yes |
| `PageWrapper.grouped` -> `new GroupedPageWrapper(editor, ...)` | `groupedPage?.mainEditor ?? pages.layout.requireGroupedText(pageId)` | **Yes, always.** `PagesLayoutModel.requireGroupedText` creates the grouped page (`lifecycle.addEmptyPage` + `groupTabs`) when missing and returns `groupedPage.mainEditor`; it throws if there is no text host. After it returns, `pages.query.getGroupedPage(pageId)` is the page. So the "model only where no page exists yet" exception SCR-8 anticipated does **not** exist: the constructor `model` can go away entirely. |
| `PageWrapper.runScript` | `attached`, `page` | Yes |

So the wrapper can be built from a **page id** everywhere.

### Non-main editor (checked)

`page.content` can today mean a non-main editor. `runPageScript(editor, ...)` (`scripting/run-page-script.ts`) uses
`page.editors.find(e => e.id === editor.id) ?? page.mainEditor`; callers are `TextChromeView` (`this.model`),
`TextPageKeymap` (`this.editor`), `TextEditorFacade.runScript/runRelatedScript` (`this.editor`) and
`ScriptPanelView.runRelatedScript` (`page.mainEditor`). The first three can hand an editor that is attached to the page
but is not `page.mainEditor` (`PageModel` keeps secondary editors in `page.editors`; `EditorModel.isMain` is
`page.mainEditor === this`). The script then runs with that editor's script text and `page` = a wrapper whose
`content`/`language`/`data` read that editor's `contentHost`, while `page.editor`/`pipe`/`save` read the main editor.
That asymmetry is today's behaviour and must be preserved, so the wrapper keeps an optional **script editor id**, used
only when the script's editor is not the page's main editor.

### Owners (guardrail 4)

| Rule | Owner / reused helper |
|------|-----------------------|
| "Which editor is this page's current editor" | `PageModel.mainEditor` (`api/pages/PageModel.ts`), reached through `pages.query.findPage(id)` (`PagesQueryModel`). One private getter in `PageWrapper` calls it; no other member calls `findPage(...).mainEditor` again. |
| "Which editor does a script bound to a non-main editor read" | `PageModel.editors.find(e => e.id === id)`, the same lookup `ScriptRunner.resolveCurrentEditor` and `runPageScript` already use. Kept in the same single getter. |
| Explorer root path | `ExplorerEditor.rootPath` (`editors/explorer/ExplorerEditorModel.ts`: `state.tree?.rootPath ?? state.rootPath`). `workspaceFolder` stops re-deriving it. |
| Private-page access rule | `agentMayAccessBrowserPage` / `privateBrowserRefusal` in `editors/browser/agent-access.ts`, unchanged. `PageWrapper` keeps importing that file directly: it loads at startup and must not import the browser editor chunk (`BrowserAgentGate.ts` header says so). |

No new module is created.

## Implementation plan

Edit only `PageWrapper.ts`, `ScriptContext.ts` and `PageCollectionWrapper.ts`. Line numbers drift; search by symbol.

### Step 1: constructor takes a page id

Before:

```ts
constructor(
    private readonly model: EditorModel | null,
    private readonly releaseList: Array<() => void>,
    private readonly outputFlags?: ScriptOutputFlags,
    private readonly callContext?: IAiCallContext,
    private readonly pageModel?: PageModel | null,
) {}
```

After:

```ts
constructor(
    private readonly pageId: string,
    private readonly releaseList: Array<() => void>,
    private readonly outputFlags?: ScriptOutputFlags,
    private readonly callContext?: IAiCallContext,
    /** Set only when the script runs from an editor that is attached to the page but is not its
     *  main editor (`runPageScript` from a secondary text editor). Content-level members then read
     *  that editor, as they always did; everything else follows the page's main editor. */
    private readonly scriptEditorId?: string,
) {}
```

Callers:

- `PageCollectionWrapper.wrap` and `get all`: `new PageWrapper(page.id, this.releaseList, undefined, this.callContext)`
  (drop `page.mainEditor ?? null` and the trailing `page`).
- `PageWrapper.grouped`:

  ```ts
  get grouped(): PageWrapper {
      const pageId = this.id;
      if (!pages.query.getGroupedPage(pageId)?.mainEditor) pages.layout.requireGroupedText(pageId);
      const grouped = pages.query.getGroupedPage(pageId);
      return new GroupedPageWrapper(grouped!.id, this.releaseList, this.outputFlags, this.callContext);
  }
  ```

  Behaviour is the same as `groupedPage?.mainEditor ?? requireGroupedText(...)`: an existing grouped page with a main
  editor is wrapped as-is (any editor type), otherwise `requireGroupedText` ungroups/recreates and returns a text page.
  Replace the `!` with an explicit `if (!grouped) throw new Error("requireGroupedText: failed to materialize text host")`
  (the same text `requireGroupedText` uses; it cannot normally happen).
- `ScriptContext.ts` (`new PageWrapper(page, ...)`): `page` is the script's `EditorModel` and has `page.page?.id`.
  `page?.page` is typed `IPageHost | null`; a script context only ever receives editors that sit in a registered page.
  Use:

  ```ts
  this.page = page?.page
      ? new PageWrapper(page.page.id, this.releaseList, this.outputFlags, callContext,
          page.isMain ? undefined : page.id)
      : undefined;
  ```

  `isMain` is read once at construction. If the editor later becomes the main editor, `contentEditor` below still finds
  it by id in `page.editors`, which is the same editor, so no behaviour changes. (If `page.page` is null the old code
  produced a wrapper with an empty id; that cannot be reached by any producer listed above, and returning `undefined`
  for it is acceptable; do not add a fallback. Recorded in Concerns.)
  `EditorModel.isMain` exists (`src/renderer/editors/base/EditorModel.ts`: `get isMain() { return this.page?.mainEditor === this; }`).
- `PageWrapper.runScript`: see Step 5.

### Step 2: two private getters, both live

Replace `page`, `mainEditor`, `currentEditorId` and the `model`-based `hasEditor`:

```ts
/** The page, looked up on every call. Undefined once it has been closed during the run. */
private get page(): PageModel | undefined { return pages.query.findPage(this.pageId); }

/** The page's current main editor. The page is the identity, so an editor switch or a navigation
 *  that replaces it is visible to the next member read. */
private get mainEditor(): EditorModel | null { return this.page?.mainEditor ?? null; }

/** The editor the content-level members (title, content, language, data ...) read: the script's own
 *  editor when it is a secondary editor of the page, otherwise the main editor. */
private get contentEditor(): EditorModel | null {
    const page = this.page;
    if (!page) return null;
    if (this.scriptEditorId) return page.editors.find((e) => e.id === this.scriptEditorId) ?? null;
    return page.mainEditor;
}
```

`findPage(id)` also matches editor ids; `pageId` is always a page id here (callers pass `page.id` / `page.page.id`).
The old `page` getter returned `IPageHost | PageModel | null`; the nodes (`PageEditorSwitchesNode`, `PageTabNode`,
`PagePanelsNode`) accept `() => IPageHost | null`, so pass `() => this.page ?? null`. `history` already uses
`pages.query.findPage(this.id)`: leave it or reuse `this.page`.

`currentEditorId()` collapses to `return this.mainEditor?.editorId ?? "";` (`EditorModel.editorId` is abstract and
always defined, so the `state.editor ?? EditorId.monaco` fallback is dead; remove it and the `EditorId` import only if
nothing else in the file uses it: it is still used by `browserState`). `hasEditor` becomes `!!this.mainEditor`.

### Step 3: members

| Member | After |
|--------|-------|
| `id` | `this.pageId` |
| `ready` | `this.page?.restore.ready ?? Promise.resolve()` |
| `title` | `const e = this.contentEditor; return e?.contentHost?.state.get().title ?? e?.title ?? "Empty";` |
| `modified` | `this.contentEditor?.modified ?? false` |
| `pinned` | `this.page?.pinned ?? false` |
| `pinSide` | `this.page?.pinSide` |
| `filePath` | `const e = this.contentEditor; return e?.contentHost ? e.contentHost.filePath : e?.filePath;` |
| `content` get | `this.contentEditor?.contentHost?.state.get().content ?? ""` |
| `content` set | `this.contentEditor?.contentHost?.changeContent(value)` (no-op when there is no editor, as today) |
| `language` get | `const e = this.contentEditor; return e?.contentHost ? e.contentHost.state.get().language ?? "" : e?.state.get().language ?? "";` |
| `language` set | `assertKnownLanguage(value)` first (keep order), then `const e = this.contentEditor; if (!e) throw <same message>; if (!e.noLanguage) e.changeLanguage(value);` |
| `data` | `const e = this.contentEditor; return e?.contentHost?.scriptData ?? e?.scriptData ?? {};` |
| `pipe` | `const e = this.mainEditor; const host = e?.contentHost; return host ? host.pipe ?? undefined : e?.pipe ?? undefined;` (unchanged semantics, now one live read) |
| `editor` | unchanged shape: `currentEditorId()` + `editorFacadeRegistry.create(id, this.mainEditor, name, this.callContext)` |
| `save` | unchanged (`this.mainEditor?.contentHost`), same error text |
| `editorSwitches`, `tab`, `panels` | `() => this.page ?? null` |

Empty-page fallbacks stay exactly as today: "Empty" title, `""` content and language, a throwing `language` setter with
the `navigatePageTo` hint, `editor.id === ""` with `editorFacadeRegistry.create("", null, "None")`, `data` as a fresh
object. A page that was **closed during the run** reads as an editorless page (every getter above returns its fallback,
`pinned` false, `pinSide` undefined); `runScript` and `save` keep their existing "has no editor / no file content"
errors. No new error text is introduced.

### Step 4: `workspaceFolder` uses `ExplorerEditor.rootPath`

Before:

```ts
const explorer = (this.page as PageModel | null)?.findExplorer?.() as ExplorerEditor | undefined;
if (!explorer?.treeProvider || !treeActionPolicy(explorer.treeProvider).localFilesystem) return undefined;
const state = explorer.state.get() as { rootPath?: string; tree?: { rootPath?: string } };
const rootPath = state.tree?.rootPath ?? state.rootPath;
```

After:

```ts
const explorer = this.page?.findExplorer() as ExplorerEditor | undefined;
if (!explorer?.treeProvider || !treeActionPolicy(explorer.treeProvider).localFilesystem) return undefined;
const rootPath = explorer.rootPath;
```

(Keep the archive/plain-local-path guard below it as is. `findExplorer()` returns `EditorModel | undefined`, so the one
cast to `ExplorerEditor` stays, type-only import already present. `rootPath` is typed `string`; the existing `!rootPath`
check still covers the empty string.)

### Step 5: `runScript`

The workaround goes away: the wrapper is already live, so no fresh `PageWrapper` is needed. Add two private helpers,
`languageOf(editor)` and `contentOf(editor)`, that the `language` / `content` getters (applied to `contentEditor`) and
`runScript` (applied to `this.mainEditor`) all use, so there is one definition of "language / content of an editor".
The old code read the **main** editor even when the wrapper was pinned to a secondary editor, so `runScript` uses
`this.mainEditor`, not `contentEditor`. **Depends on the post-US-2361 code**: US-2361 changes this method to run with
the caller's origin from `this.callContext`; keep whatever it passes through.

```ts
private languageOf(editor: EditorModel): string {
    return editor.contentHost ? editor.contentHost.state.get().language ?? "" : editor.state.get().language ?? "";
}
private contentOf(editor: EditorModel): string {
    return editor.contentHost?.state.get().content ?? "";
}

async runScript(): Promise<string> {
    await pages.startupRestore.waitForSettled();
    const attached = this.mainEditor;
    if (!attached) {
        throw new Error(`Page ${JSON.stringify(this.id)} has no editor, so there is no script to run.`);
    }
    const language = this.languageOf(attached);
    const { isScriptLanguage } = await import("../transpile");
    if (!isScriptLanguage(language)) throw new Error("runScript() is only available for javascript/typescript pages");
    const { scriptRunner } = await import("../ScriptRunner");
    return scriptRunner.runWithResult(this.contentOf(attached), attached, language /* + US-2361 origin argument, unchanged */);
}
```

The `language` getter becomes `const e = this.contentEditor; return e ? this.languageOf(e) : "";` and the `content`
getter `const e = this.contentEditor; return e ? this.contentOf(e) : "";` (update the Step 3 table rows to match).

### Step 6: privacy members stay on the main editor

`browserState()` and the `url` line of `aiSummary` must read the page's **main** editor, not `contentEditor`, so a
script pinned to a secondary editor cannot hide a private browser main editor:

```ts
private browserState(): IBrowserPrivacyState | undefined {
    const main = this.mainEditor;
    return main && main.editorId === EditorId.browserView
        ? main.state.get() as IBrowserPrivacyState
        : undefined;
}
```

and in `aiSummary`: `const url = (this.mainEditor as unknown as BrowserEditor).currentUrl;` (still a type-only
`BrowserEditor` import; no runtime import of the browser chunk). `aiRestricted` stays `!state || agentMayAccessBrowserPage(state) ? undefined : privateBrowserRefusal(state)`, so it reads the **current** browser editor's
privacy flags on every call, including after an editor switch. If US-2361 changes `aiRestricted` or `browserState`
(for example to take the caller origin), keep its behaviour and only change the editor source as above.
`aiSummary`: `language` and `title` etc. read through the members above, no other change.

### Step 7: `GroupedPageWrapper`

```ts
class GroupedPageWrapper extends PageWrapper {
    constructor(
        pageId: string,
        releaseList: Array<() => void>,
        private readonly flags?: ScriptOutputFlags,
        callContext?: IAiCallContext,
    ) {
        super(pageId, releaseList, flags, callContext);
    }

    set content(value: string) {
        super.content = value;
        if (this.flags) this.flags.groupedContentWritten = true;
    }

    get content(): string { return super.content; }
}
```

`groupedContentWritten` is still set on every assignment; `ScriptRunner.runWithResult` reads it to suppress the default
output write into the grouped page. A grouped wrapper is never pinned (`scriptEditorId` undefined).

### Step 8: remove dead imports

After the edits drop `IPageHost` if unused (`PageModel` type import stays), and keep `editorRegistry`, `editorCatalog`,
`EditorId`, `agentMayAccessBrowserPage`, `privateBrowserRefusal`, `treeActionPolicy`, `isArchiveFile`, `isArchivePath`,
`isPlainLocalPath`. Run `npm run lint` and `npm run typecheck` (the file is under strict-null folders only if listed in
`scripts/typecheck-strict.mjs`; check and keep it passing).

### Step 9: epic notes

Add one line to `doc/epics/EPIC-242.md` Notes at completion: the stale-`page`-binding fix wording from the Goal.
Do not touch `PAGE_MEMBERS` or `PAGE_HELP` text (agent-visible descriptors stay as is).

## Overlap with US-2361

US-2361 lands first and is expected to change `PageWrapper.runScript` (run with the caller's origin from
`this.callContext`) and possibly `aiRestricted` / `browserState`. This plan is written against the current code with
those spots marked "depends on US-2361" (Step 5, Step 6). US-2361 is also likely to change `ScriptContext`'s
`callContext` construction (always carrying the script origin) and `PageCollectionWrapper.withCallContext` (keeps the
collection's origin): keep those changes; this task only changes the `PageWrapper` constructor arguments at those sites. Before implementing, re-read `PageWrapper.ts` on the branch
and re-apply the steps on top; do not revert any of US-2361's changes. `callContext` stays a constructor argument.

## Concerns

- **Behaviour change in the stale case (intended).** A script that switched editors mid-run now sees the new editor's
  `content`/`language`/`data`. Scripts that relied on the old editor's content after `switchTo` break; that is the bug
  being fixed. Note it in the epic.
- **Secondary-editor scripts.** Handled by `scriptEditorId`; `contentEditor` reading `null` (the editor detached
  mid-run) yields the editorless fallbacks, where today a stale model kept answering.
- **`ScriptContext` with no `page.page`.** The old code built a wrapper with an empty id; the new code yields
  `undefined` for it. No producer reaches this today.
- **`findPage` matches editor ids too.** Harmless: `pageId` is always a page id.
- **Startup import weight.** `PageWrapper` still must not import `editors/browser/*` at runtime beyond `agent-access.ts`;
  this plan adds no imports.
- No unit tests (project rule); verification is live, below.

## Acceptance criteria

- [ ] `PageWrapper` has no captured `model` field; every member resolves through `this.page`, `this.mainEditor` or
      `this.contentEditor`.
- [ ] Live check through the Persephone MCP: `execute_script` on a JSON page: `page.content` (text), then
      `await page.editorSwitches.switchTo("grid-json")`, then `page.editor.id` and `page.language`/`page.title` all
      describe the same, new, editor; `page.content` still returns the text.
- [ ] A script that writes `page.grouped.content = "x"` still suppresses the default grouped-page output
      (`groupedContentWritten`), and `page.grouped` still creates the grouped text page when none exists.
- [ ] An editorless page (`pages.addEmptyPage()` then close its editor, or a deleted board's tab) still reads title
      "Empty", empty content/language, `editor.id === ""`, and assigning `language` throws the existing message.
- [ ] `page.workspaceFolder` on a folder-browsing page is unchanged and uses `ExplorerEditor.rootPath`.
- [ ] `pages[id].restricted` / the `call` refusal for an Incognito or Tor browser page is unchanged, including after the
      page's editor was switched and back.
- [ ] F5 on a text page, `page.runScript()` and a script-panel run behave as before.
- [ ] `npm run lint` and `npm run typecheck` pass.

## Files Changed

| File | Change |
|------|--------|
| `src/renderer/scripting/api-wrapper/PageWrapper.ts` | page-id constructor; `page` / `mainEditor` / `contentEditor` live getters; all members re-pointed; `workspaceFolder` uses `ExplorerEditor.rootPath`; `runScript` throwaway wrapper removed; `GroupedPageWrapper` takes a page id |
| `src/renderer/scripting/ScriptContext.ts` | build `PageWrapper` from `page.page.id` plus `scriptEditorId` for a non-main editor |
| `src/renderer/scripting/api-wrapper/PageCollectionWrapper.ts` | `wrap` and `get all` pass `page.id` |
| `doc/epics/EPIC-242.md` | one note line (completion) |

## Files that need NO change

- `src/renderer/scripting/ScriptRunner.ts` (`resolveCurrentEditor` stays: it validates the script editor is attached)
- `src/renderer/scripting/renderer-script-target.ts`, `src/renderer/scripting/ai-vision/root.ts` (its `page` getter
  already goes through `PageCollectionWrapper.findPage`), `src/renderer/api/boards/board-host-rpc.ts`
- `src/renderer/scripting/run-page-script.ts`, `src/renderer/api/pages/*`, `PagesLayoutModel.requireGroupedText`
- `src/renderer/editors/explorer/ExplorerEditorModel.ts` (`rootPath` already exists)
- `src/renderer/editors/browser/agent-access.ts`, `BrowserAgentGate.ts`
- `src/renderer/scripting/api-wrapper/AppWrapper.ts` (`contextPage` is a `PageWrapper`; type unchanged)
- `PAGE_MEMBERS`, `PAGE_HELP`, `assets/guides/*` (member names and descriptor text are unchanged)
