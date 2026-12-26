# US-2667: Help is never refused, and events reach the sessions that need them

Epic: [EPIC-291](../../epics/EPIC-291.md). Review findings M6 and H3 of
[ai-vision review 2026-12-26](../../reviews/ai-vision-review-2026-12-26.md).

## Goal

`window.screen` follows the access rule of the pages that it shows, `$help` and `$describe` are answered also below a
refused node, and an event that says "read this model again" goes only to a session that has read this model.

## Background

| Part | Owner today |
|---|---|
| `window.screen` refusal | `windowScreenRefusal` in `src/renderer/api/window/window-screen.ts`; the descriptor's `restricted` (`ai-vision/namespaces/window-screen.ts`) and the agent screen's access hook (`api-wrapper/AgentWindowView.ts`) call it |
| Page refusal | `pageAgentRefusal` in `src/renderer/scripting/page-caller-access.ts` (user's Incognito or Tor page, session-only page of the user) |
| `restricted` check | `Walk.enter()` of the library (`node_modules/ai-vision/dist/core/walk.js`), before every step from a node; `$help` of the node itself does not enter |
| Nodes with `restricted` | `AiRoot` (only `board-host-rpc.ts`), `PageWrapper`, `BoardEditorFacade` (untrusted) and its `.app` proxy, `WindowScreen`, `ClipboardHistory` (feature off), `MainScript` (`main/mcp/ai-vision/main-services.ts`) |
| Events | `eventLog` in `scripting/ai-vision/event-log.ts`; attached by `withEvents` (`attention.ts`); cursor per MCP session and window in `main/mcp/tools/call-tools.ts` (`eventCursors`); `events.wait()` in `namespaces/events.ts` |
| Model reads | `.app` is served only by `provide("app")` of `BoardEditorFacade` and `BrowserEditorFacade` (scripts have no `app` getter; they reach it with `app.call`) |

History of the stricter window rule: it came with `window.screen` (US-1337, EPIC-089, commit `8eab624da`): "a
whole-window snapshot would carry" the private page. EPIC-242 (`0745c8ca2`) added the script hook and all visible pages,
EPIC-278 (`dfa4c84c1`) the dialogs, menus and toasts. No document names anything beyond the page itself.

## Reproduction (dev app, 2026-12-26)

### M6

| Visible page | Call | Result today |
|---|---|---|
| Incognito page that the agent opened | `pages[i].editor.snapshot` | allowed |
| same | `window.screen.snapshot`, `screenshot` (call, script, `windows[0].`) | refused, `private-page` in a script |
| same | `window.screen.click.$help`, `.recording.$help`, `.recording.start.$help`, `.recording.state` | refused |
| same | `window.screen.$help`, `$describe` | answered |
| User's Incognito page | `pages[i].$help`, `$describe` | answered; no URL or title |
| same | `pages[i].editor.$help`, `editor.$describe`, `editor.tabs[0].$help`, `editor.url.$help`, `data.x.$help`, `grouped.$help`, `editor.snapshot.$help`, `page.editor.$help` | refused |
| Session-only page of the user (View Source) | `pages[i].editor.$help`, `content.$help`, `tab.$help`, `panels.$help` | refused; `$help` of the page itself has no `.editor` child and the title "Private page" |

`main.script.execute.$help` while main scripts are off was not run (the dev app was shared). Cause by code:
`MainScriptNode` has `restricted`, and `execute` is a step from it.

### What the window shows beyond the page

| Thing | Finding |
|---|---|
| Tab strip | Private titles are already generic ("Browser", "Browser (agent)", "Source"). No change. |
| Dialogs, menus, toasts of a user's private page | Refused by `hiddenFromAgents`. Kept. |
| Grouped page, popover | `pages.query.isPageVisible` includes both. Kept. |
| Restored page | `openedByAgent` is not saved, so it is the user's again: refused. |
| Second agent, board as caller | Both already pass `pageAgentRefusal` for an agent-opened private page through `pages[i].editor`. The window shows them nothing new. |
| Downloads popup, search suggestions | A private page lists only its own downloads and has no search history (`browser-search-history.ts`). |
| Private bookmarks | The window chrome of an agent's private page shows the user's private bookmarks file. It is a plain file that an agent can already read (`settings.get` + `fs`). Accepted. |
| Window recording | **Not protected by the old rule.** A recording started on a normal page kept recording after the user's Incognito page came to the front (2.4 s recorded), and `app.window.screen.recording.stop()` in `script.execute` returned the file. `call` refuses `stop` only while the page is visible. Separate finding, see Concerns. |

### Captures that an agent can reach

`window.screen.screenshot` (and `windows[i].`) goes through `AutomationSurface.access`, so it follows the rule. Browser
screenshots capture the guest only. `main/media/page-capture.ts` is reachable only from the HTML preview's own IPC.
**Board screenshots** are a capture of the host window clipped to the board frame (`boardSend` in
`src/main/cdp/cdp-service.ts`) with no access hook: with the user's Incognito page open as the popover over an active
board, `pages[board].editor.screenshot` returned an image with the popover drawn over the board (its web content area was
blank in this capture). A dialog or toast of a private page is app DOM and is in the clip too.

### H3

A board that adds a member on `grow()` and calls `refresh()`. Session A read `editor.app.$describe`; session B never
did.

| Session | Next reply |
|---|---|
| B | `[seq 12] The board shape changed; re-read pages["…"].editor.app.` (165 characters) |
| a new session C | the same event with two older ones and "+9 earlier events" (514 characters) |

## Design

### A. One rule for the window

`windowScreenRefusal` asks `pageAgentRefusal(page)` for each visible page instead of `isPrivateBrowserSession`. So an
agent-opened Incognito or Tor page passes, alone or beside other agent pages; a user's private page or a session-only
page of the user refuses the whole window, also beside an agent's page. The messages keep the words "private page" (three
existing tests match them).

A second named function, `privateOverlayRefusal()`, holds what is drawn over the page in front: a dialog, menu or toast
with `hiddenFromAgents`, or a popover page with `pageAgentRefusal`. `windowScreenRefusal` calls it, and a board
screenshot of an agent caller calls it too.

### B. Help below a refused node

One owner, `src/shared/ai-vision-refused-help.ts`, used by `aiCall` and by the local branch of `call-tools.ts`. When an
answer has `reason: "restricted"` and the path ends in `$help` / `$describe` with no call segment:

1. ask the same root for `<resolvedUpTo>.$describe` (this never enters the refused node);
2. keep only `kind`, `summary`, `members`, `groups` and a string `help`;
3. resolve the original path with the library over a chain of static stand-in objects, so that the text and the paths
   come from the library.

What the answer is:

| Path ends on | Answer |
|---|---|
| the refused node, or a declared static child | its help / description, with `Refused now: <reason>` (`restricted` in `$describe`) |
| a member of one of these (also `tabs[0]`, `data.x`, `grouped.editor` below it) | the member line and the member's own help, with `Refused now: <reason>`; nothing below the member is read |
| an unknown name on a static node | the library's `unknown-member` error with its suggestion |

Nothing of the refused node is read except what `$describe` reads today (the list of children, which is dropped; only the
`kind` of a child is used). No member is read and `grouped` creates no page.

Static children are declared by their owner, one line each, not in a table of the resolver:

- `WindowScreen.recording` in `namespaces/window-screen.ts`: `describeWindowRecording(undefined)`.
- `Page.editor` in `BrowserEditorFacade.ts`: the facade's rows without `app`, returned only when the refused page lists
  its `.editor` child with kind `BrowserEditor`. A user's Incognito or Tor page lists it (the list of pages shows the
  editor id already); a session-only page lists no child, so it gets the member line of `editor` and does not tell its
  editor kind.

The board permission gate (`persephone.call` from a board that is not permitted) stays closed: `board-host-rpc.ts` uses
`resolveAiCall`, not `aiCall`, and the owner also does nothing when `resolvedUpTo` is empty. Refusal codes do not
change.

### C. Events for the sessions that know the model

- **Filtered:** `shape-changed` (board and browser page) and `board-reloaded`. They only say "your copy of `.app` is
  old".
- **Not filtered:** `navigated`, `popup-*` (they tell about the page, not about a cached model), `remote-notify` (a
  message of the board), and all others.
- **"Has read":** the walk took `.app` of that page, recorded in `provide("app")` of the two facades. This covers
  `editor.app…` by `call`, `page` / `activePage` / an index / `windows[i].` (the facade knows its page id), `app.call`
  inside a script, and `helpSearch` when it reaches the model. A hint or `$help` of `pages[i].editor` only lists the
  `app` member line, so it does not count.
- **Owner of the set:** the main process, one `Set<pageId>` per MCP session, next to `seenKinds`. Page ids are unique
  across windows, so no key per window is needed (a page that moves to another window stays known). The renderer gets
  the set with the request and returns what the call read in `_modelReads`.
- **Rule** for one event of page P: send when P was known before the call, or P was read in this call and the event is
  newer than the start of the call.
- **Cursor:** the renderer returns `_eventCursor = lastSeq` whenever there was anything unseen, also when everything was
  filtered and no `events` block is printed. So a filtered event never comes back.
- `events.wait()` uses the same rule; `events.recent()` and `events.since()` keep everything.
- A new session still starts with cursor 0 and gets every retained event that is not filtered. No change.
- After a renderer reload or a closed page the ids stay in the set; this is harmless. A root call keeps the set.

## Implementation plan

Write the UI tests first (see below) and see them fail.

### 1. `src/renderer/api/window/window-screen.ts`

Import `pageAgentRefusal` from `../../scripting/page-caller-access` (the zone allows it); drop `isPrivateBrowserSession`
and `IBrowserAccessFlags` if unused. Fix the doc comment of the function.

```ts
// before (in the loop over visible pages)
if (page.sourceSession?.privacy === "user") { return "… opened out of a private page. …"; }
const editor = page.mainEditor;
…
if (isPrivateBrowserSession(state)) { … return `… in ${mode} mode. …`; }

// after
/** What of a user's private page is drawn over the page in front. */
export function privateOverlayRefusal(): string | undefined {
    // today's `onScreen` block (dialogs, menu, alerts) and its message, then:
    const popover = pages.query.findPage(pages.popoverPageId ?? "");
    if (popover && pageAgentRefusal(popover)) return /* the message of the loop below */;
    return undefined;
}

export function windowScreenRefusal(): string | undefined {
    const overlay = privateOverlayRefusal();
    if (overlay) return overlay;
    for (const page of visiblePages) {
        if (!pageAgentRefusal(page)) continue;
        if (page.sourceSession?.privacy === "user") return /* unchanged session-only message */;
        const mode = (page.mainEditor?.state.get() as { isTor?: boolean }).isTor ? "Tor" : "incognito";
        return `Persephone's own window cannot be automated while a visible page is a private page of the user (${mode} `
            + "mode). Whole-window snapshots and actions would expose that private page. Hide it, including any open "
            + "popover, then retry.";
    }
    return undefined;
}
```

Keep `findPage` / `popoverPageId` to the names that `pages` really has (`PagesModel.popoverPageId`).

### 2. Board screenshot

`src/renderer/automation/AutomationSurface.ts`: add to `AutomationSurfaceOptions`

```ts
/** Throws to refuse a screenshot of a host whose capture is a clip of the app window. */
captureAccess?: () => void;
```

and pass it to `takeScreenshot` (`page-state.ts`), which asks it together with `assertCanCapture`: before anything is
read and again before the capture, so a private overlay that appears while the call waits also refuses.
`src/renderer/scripting/api-wrapper/BoardEditorFacade.ts`, constructor:

```ts
this.automation = new AutomationSurface({
    target: editor.target, host: "board",
    ...(isAgentCaller(callContext?.origin) ? { captureAccess: requireNoPrivateOverlay } : {}),
});
```

`requireNoPrivateOverlay` lives next to `requireWindowScreenAccess` and throws
`codedError("private-page", privateOverlayRefusal())`.

### 3. `src/shared/ai-vision-refused-help.ts` (new)

```ts
import { parsePath, formatPath, resolveCall, type IAiDescription, type IAiVisionDescriptor,
    type ICallRequest, type ICallResult, type PathSegment } from "ai-vision";

/** `listedKind` is the kind under which the refused node lists this child, if it lists it. */
type RefusedChild = (listedKind: string | undefined) => IAiVisionDescriptor | undefined;
const refusedChildren = new Map<string, RefusedChild>();
/** Declared by the owner of a node member: what may be said of it while its parent is refused. */
export function declareRefusedChild(key: `${string}.${string}`, child: RefusedChild): void;

/** True for a path that only asks for help: it ends in $help or $describe and calls nothing. */
export function isHelpOnlyPath(path: string): boolean;   // parsePath in try/catch

export async function resolveHelpAlways(
    request: ICallRequest,
    resolve: (request: ICallRequest) => Promise<ICallResult>,
): Promise<ICallResult> {
    const refused = await resolve(request);
    if (refused.reason !== "restricted" || !refused.resolvedUpTo || !isHelpOnlyPath(request.path ?? "")) return refused;
    const described = await resolve({ path: `${refused.resolvedUpTo}.$describe`, maxLength: Number.MAX_SAFE_INTEGER });
    const node = described.result as IAiDescription | undefined;
    if (!node?.members) return refused;
    // stand-in chain, see below
    return { ...(await resolveCall(root, { ...request, path })), path: request.path };
}
```

The stand-in chain (tried in a Node prototype against ai-vision 2.0.0):

```ts
const object = (descriptor: IAiVisionDescriptor, values = {}) => ({ ...values, aiVision: descriptor });
const staticPart = ({ kind, summary, members, groups, help }) =>
    ({ kind, summary, members, ...(groups ? { groups } : {}), ...(typeof help === "string" ? { help } : {}) });

const steps = parsePath(request.path);
const about = steps.at(-1).type;                          // "help" | "describe"
const prefix = steps.slice(0, parsePath(refused.resolvedUpTo).length);
const rest = steps.slice(prefix.length, -1);
const note = `Refused now: ${refused.error}`;
```

- Walk `rest` from `leaf = staticPart(node)`. The name of a step is `step.name`, or `step.key` when it is a string.
  - A declared member (`leaf.members`) with a static child (`refusedChildren.get(`${leaf.kind}.${name}`)?.(listedKind)`,
    where `listedKind` is `node.children.find(c => c.segment === `.${name}`)?.kind` for the first level): move `leaf` to
    `staticPart(child)` and go on.
  - A declared member without one: it is the answer. Set `help: [member.help, note].filter(Boolean).join("\n\n")` on a
    copy of that member (only for `help`); the property value is a function for a method, `undefined` for a property, and
    for `describe` of a property `object({ kind: "Member", summary: member.summary, members: [], restricted: () => refused.error })`.
    The steps after it are dropped from the path.
  - An unknown name: keep it in the path, so that the library answers `unknown-member`.
  - A numeric index: stop at `leaf`.
- When the answer is a node: `object({ ...leaf, ...(about === "help" ? { help: [note, leaf.help].filter(Boolean).join("\n\n") } : {}), restricted: () => refused.error })`.
  `restricted` is read by `$describe` only, because nothing steps from this object.
- Wrap outwards over the steps before the answer: for an index step
  `object({ kind: "Path", summary: "", members: [], index: () => next })`, else
  `object({ kind: "Path", summary: "", members: [{ name, kind: "property", summary: "" }] }, { [name]: next })`.
- `path = formatPath(keptSteps) + ".$" + about`.

Tried results: `window.screen.click.$help` prints the member line, its help, `Refused now: …` and the call advice;
`.recording.$help` and `.recording.start.$help` print the recording node and its member; `["click"]` and a
`windows[0].` prefix work.

### 4. Static children

`namespaces/window-screen.ts`:

```ts
declareRefusedChild("WindowScreen.recording", () => describeWindowRecording(undefined)); // staticPart drops summarize
```

`api-wrapper/EditorFacadeBase.ts`: move the body of `describeEditor` to an exported pure function
`assembleEditorDescriptor(editorId, description, set?)`; `describeEditor` calls it with `this.id` and
`this.elementSet()`.

`api-wrapper/BrowserEditorFacade.ts`: keep `members:` inside the getter (the describe-tables check reads it) and move the
shared rows and fixed fields out:

```ts
const BROWSER_FACADE_ROWS = [...BROWSER_AUTOMATION_MEMBERS, ...BROWSER_EDITOR_MEMBERS.map(toBrowserAgentMember), ...BROWSER_PLAYWRIGHT_ALIAS_MEMBERS];
// getter
members: this.model.pageRemote.mayHaveRegistration() ? [...BROWSER_FACADE_ROWS, APP_MEMBER] : BROWSER_FACADE_ROWS,
// module end
declareRefusedChild("Page.editor", (kind) => kind !== "BrowserEditor" ? undefined : { …assembleEditorDescriptor(
    "browser-view", { ...BROWSER_DESCRIPTION, members: BROWSER_FACADE_ROWS },
    createElementSet(BROWSER_ELEMENTS, { highlightOptions: { all: true } })), groups: AUTOMATION_MEMBER_GROUPS });
```

`BROWSER_DESCRIPTION` holds `kind`, `summary`, `identitySummaries`, `identityAfter`, `help`. `APP_MEMBER` moves after
the hidden aliases; this changes no visible line. If `npm run lint` rejects the shape, adapt the constants, not the
check.

### 5. `scripting/ai-vision/call.ts` and `main/mcp/tools/call-tools.ts` (help)

```ts
// call.ts, inside run()
// before
const resolved = await resolveAiCall(context, request, seenKinds, { callContext: {…} });
// after
const resolved = await resolveHelpAlways(request, (next) => resolveAiCall(context, next, seenKinds, { callContext: {…} }));
```

`seenKinds` in the renderer is a copy per call, so the dropped error hint costs nothing. In `call-tools.ts`, local branch:
the same wrapper around `resolveCall(mainRoot, …)`, passing `isHelpOnlyPath(path) ? new Set(seenKinds) : seenKinds`
(the main set is updated from the returned hint as today).

### 6. `scripting/ai-vision/model-reads.ts` (new)

```ts
/** The page models one agent call knows: those of its session and those it reads itself. */
export class ModelReads {
    private readonly read = new Set<string>();
    private readonly startSeq = eventLog.lastSeq;
    constructor(private readonly known: ReadonlySet<string>) {}
    note(pageId: string): void;
    merge(other: ModelReads): void;          // adds other's read ids
    get ids(): string[];                     // read ids
    wants(pageId: string, seq: number): boolean {
        return this.known.has(pageId) || (this.read.has(pageId) && seq > this.startSeq);
    }
}
```

### 7. `scripting/ai-vision/event-log.ts`

```ts
/** Events that only say "read this page's model again", by entry. */
const modelEvents = new WeakMap<IAiEvent, string>();   // value: pageId

/** `format` of the library over a filtered view; `since` and `recent` stay complete. */
class SessionEventLog extends EventLog {
    private keep?: (entry: IAiEvent) => boolean;
    override unseen(cursor: number) {
        const found = super.unseen(cursor);
        return this.keep ? { ...found, entries: found.entries.filter(this.keep) } : found;
    }
    formatFor(cursor: number, reads: ModelReads | undefined) {
        this.keep = (entry) => isEventFor(entry, reads);
        try { return this.format(cursor); } finally { this.keep = undefined; }
    }
}
export function isEventFor(entry: IAiEvent, reads: ModelReads | undefined): boolean {
    const pageId = modelEvents.get(entry);
    return !reads || pageId === undefined || reads.wants(pageId, entry.seq);
}
```

`logShapeChanged`, `logBrowserShapeChanged` and `logBoardReloaded` do `modelEvents.set(eventLog.push(…), pageId)`.

### 8. `attention.ts`

```ts
export function withEvents(result: ICallResult, cursor: number, reads?: ModelReads): ICallResult {
    const effectiveCursor = cursor > eventLog.lastSeq ? 0 : cursor;
    const events = eventLog.formatFor(effectiveCursor, reads);
    const passed = eventLog.lastSeq > effectiveCursor ? { _eventCursor: eventLog.lastSeq } : {};
    return { ...result, ...passed, ...(events ? { events } : {}) };
}
```

`withAttentionAndEvents` passes `reads` on.

### 9. Carry the reads through the renderer

- `call.ts`: `aiCall` gets a last parameter `knownModelPages: ReadonlySet<string> = new Set()`; make one
  `const modelReads = new ModelReads(knownModelPages)`, put it in `callContext`, pass it to the three
  `withEvents` / `withAttentionAndEvents` calls and to `pendingCalls.keep("call", work, { pageDialogs, modelReads })` (`keep` takes an options object from now on, because US-2666 adds a `pool` to it); at the
  end set `_modelReads: modelReads.ids` when not empty.
- `root.ts`: `IAiCallContext.modelReads?: ModelReads`; `EventsNode` gets a third constructor argument
  `(entry) => isEventFor(entry, this.options.callContext?.modelReads)`; `ScriptNode.execute` passes `modelReads` to
  `runWithCapture` and to `pendingCalls.keep("script", …)`; `ScriptNode.result` does
  `this.callContext?.modelReads?.merge(entry.modelReads)` before it returns (also for "still running").
- `pending-calls.ts`: the entry keeps `modelReads`.
- `ScriptRunner.ts` (`runWithCapture` and its two execute helpers), `ScriptContext.ts` (option and `callContext`),
  `api-wrapper/AppWrapper.ts` (field and the `callContext` of `call()`): the same path that `pageDialogs` takes.
- `namespaces/events.ts`: in `wait()`, `unseen(effectiveCursor).entries.find(wants)` (both places) and
  `if (entry.seq <= effectiveCursor || !wants(entry)) return;`. Add to `EVENTS_HELP`:
  "`shape-changed` and `board-reloaded` reach a session only for a page whose `editor.app` it has read;
  `events.recent()` and `events.since()` list all."
- `BoardEditorFacade.ts`:
  ```ts
  // before
  provide: name => name === "app" && app ? { value: app } : undefined,
  // after
  provide: name => {
      if (name !== "app" || !app) return undefined;
      const pageId = this.editor.page?.id;
      if (pageId) this.callContext?.modelReads?.note(pageId);
      return { value: app };
  },
  ```
- `BrowserEditorFacade.ts`: the same note inside the `.then` of `provide("app")`, after the registration is there.

### 10. Main process

- `src/ipc/renderer-rpc.ts`, `McpCallParams`: `knownModelPages?: string[]`.
- `src/renderer/api/mcp/call-command.ts`: pass `new Set(params.knownModelPages ?? [])` to `aiCall`.
- `call-tools.ts`: `const knownModelPages = new Set<string>();` next to `seenKinds`; send `[...knownModelPages]` with a
  forwarded call. Directly after `const result = response.result` (before the native-dialog branch builds a new object):

```ts
const returnedCursor = result?._eventCursor ?? result?.events?.cursor;
for (const id of result?._modelReads ?? []) knownModelPages.add(id);
if (result) { delete result._eventCursor; delete result._modelReads; }
```

Add the two fields to `ICallEnvelope`. The local result of `response.result` must also be free of them when
`toCallResult` runs.

### 11. Text and documents

| File | Change |
|---|---|
| `namespaces/window-screen.ts`, `WINDOW_SCREEN_HELP` last bullet | "Refused while a visible page is private to the user (their Incognito or Tor page, or one opened out of it), or such a page's dialog, menu or toast is on screen. A private page you opened is allowed." |
| `assets/guides/agents/browser.md`, `window.screen` paragraph | the same rule; add that a board screenshot is refused while something private of the user is drawn over the board |
| `assets/guides/agents/ai-vision.md`, "Late model discovery" text and "Event kinds" | `shape-changed` and `board-reloaded` go to sessions that have read the model |
| `assets/guides/agents/events.md` | the same, and that `recent` / `since` keep all |
| `assets/guides/whats-new.md` (5.0.27) | one line; read the file again directly before the edit |
| `doc/architecture/browser/automation.md`, "Target resolution and privacy" | replace "(also one the agent opened)"; add `privateOverlayRefusal` and the board capture hook |
| `doc/architecture/scripting/agent-call.md`, events section | the filter, `_modelReads`, `_eventCursor`, help below a refused node |
| `doc/architecture/key-files/app-api.md`, `scripting.md` | rows for `privateOverlayRefusal`, `ai-vision-refused-help.ts`, `model-reads.ts` |

## UI tests

Run with `--with virtual-desktop --desktop 2`.

### `integration-test/tests/browser/private-sessions/window-screen.test.mjs` (`requires: ["launch"]`)

Move `viewSource` from `script-members.test.mjs` to `private-sessions/helpers.mjs` and use it in both.

1. `window screen: a visible private page of the agent is allowed`: `openBrowserPage(…, { incognito: true })`;
   `window.screen.snapshot()` contains "Browser (agent)", `screenshot()` returns an image, `click.$help` works, a script
   `app.window.screen.evaluate("1+1")` returns 2.
2. `window screen: a user's private page refuses the window, also beside a page of the agent`: `withServers` /
   `withLinks`, `userOpen`; `snapshot` rejects with "private page"; `pages.group` with an agent page, show the agent page:
   still rejects, in a script with `private-page`.
3. `window screen: help below a refused node shows nothing of the page`: with the user's page in front,
   `window.screen.click.$help` and `.$describe` hold "Refused now" / `restricted`; `window.screen.recording.$help` lists
   `start(`; `pages[u].editor.$help` lists `snapshot(` and no `app` row; `editor.snapshot.$help`, `editor.tabs[0].$help`,
   `data.x.$help` and `grouped.$help` answer; no reply holds `MARKER`, the port or "US-2479"; the page count is the same
   after `grouped.$help`; `pages[u].editor.snapshot` with `args: []` is still refused. On a `viewSource` page,
   `editor.$help` answers and holds neither "monaco", "TextEditor" nor the source.
4. `window screen: a board screenshot is refused under a user's private popover`: open a fixture board
   (`boards/model-events/shape-board`), pin the user's page right, open the popover, activate the board;
   `editor.screenshot` rejects with "private page"; close the popover and it returns an image. Unpin before the page is
   closed (`closePage` of a right-pinned popover returned false in the dev app).

### `integration-test/tests/core/mcp/model-events.test.mjs`

New fixture `integration-test/fixtures/boards/model-events/shape-board/` (`board-manifest.json` with no permissions,
`index.html`, `app.js`): `aiVision.expose` of a model whose `grow()` adds a member and calls `refresh()`. Sessions are
made with `McpClient` as in `private-sessions/agent-dialogs.test.mjs`; "the events of a reply" is the text of
`rawCall(…).content`. Each session makes one call first, to empty its backlog.

1. `model events: only the session that read the model gets the shape event`: A reads `editor.app.$describe`, B does
   not; C calls `grow`. A's next reply holds "shape changed", B's does not; B's `events.recent` lists it; B then reads
   the model and its next reply still does not hold it.
2. `model events: a read through script.execute counts`: B reads with
   `await app.call('pages["<id>"].editor.app.$describe')` in `script.execute`; after `grow`, B gets the event.
3. `model events: wait skips the model of an unread page`: a new session, after its first call, runs
   `events.wait(1500)` while C calls `grow`: the answer has `pending: true` or an event of another kind.
4. `model events: a reload event follows the same rule`: A gets "board reloaded" after `editor.reload`, B does not.
5. `model events: a browser page model follows the same rule`: add `window.__grow()` to
   `fixtures/http/browser/page-models/page-model.html` (one more member in `describe()` and `refresh()`; the default shape
   stays, so `page-models.test.mjs` is not affected).

### Existing tests

None asserts the old behavior. `page-tools.test.mjs:485` and `agent-dialogs.test.mjs:212` and `:266` expect the words
"private page" in the refusal of a user's page: keep them. `address-input.test.mjs:114` has a comment that says the window
cannot be automated while the agent's Incognito page shows: correct the comment. No test expects a `shape-changed` event.

## Implementation record (2026-12-26)

Tests were written first. Against the unchanged code: 3 of the window tests, 4 of the event tests and the main-script
test failed for the expected reasons (the other two guard behavior that stays). After the change: `window screen:`
5 passed, `model events:` 5 passed, `refused help:` 1 passed, 0 skipped. Existing neighbors, run by name, all passed:
both `script members` tests, the bookmark dialog, the notification over a private page, "dialogs and notifications of
normal and agent pages stay visible", "pages opened out of an Incognito page are session only", the two popup event
tests, the three pending-call tests, the second page dialog through `script.result`, the unknown-option pending call,
and "window.screen does not show a board that is drawn behind". `typecheck`, `lint` and `guides:check` exit 0.

Where the code differs from the plan above:

- The event filter reads the page id from the entry's `path`, not from a `WeakMap`: `EventLog.push` calls its
  subscribers before it returns, so a `wait()` would have seen the event before the id was noted.
- `$describe` of a node carries the refusal as `restricted`; "Refused now" is in `$help` and in member help.
- The untrusted board has its own test (unregistering an open board page replaces its facade), and main scripts that
  are off are tested in `core/mcp/refused-help.test.mjs`. Clipboard history that is off is not listed at all.
- The renderer's MCP request log also drops `_modelReads` and `_eventCursor` (`request-log.ts`).
- `provide` keeps the `name === "app"` form and `members` a spread of a conditional list, which the describe-tables
  check reads.

## Concerns (with decisions)

| Concern | Decision |
|---|---|
| A window recording goes on when the user's private page comes to the front, and a script can then stop it and read the file. It exists today and is not made worse here. | **Not in this task.** It needs a choice (pause, stop or blank) that the design of the epic does not make. Record it as a follow-up. |
| `$help` of the refused node itself (`window.screen.$help`) is answered by the library without "Refused now". | Keep. `$describe` already has `restricted`, and `WINDOW_SCREEN_HELP` states the rule. A check for every `$help` would cost a second walk. |
| `app.call("…$help")` inside a script still throws below a refused node. | Keep. The finding is about the agent's `call`; boards share `resolveAiCall`, whose gate stays closed. |
| EPIC-291 says "per session and window" for the known models. | Per session is enough (page ids are unique) and also covers a moved page. |
| `helpSearch` walks into every open board model, so after one search the session gets the events of those boards. | Accept: "when in doubt, send". |
| Two parallel calls of one session: the second does not yet know what the first reads. | Accept. It needs a shape change in that window of time. |
| Board bridge version: a board's `persephone.call` can now use `window.screen` while an agent-opened private page shows. | No bump: `window.persephone` is unchanged and `bridge-versions.md` (1.76.0) speaks of user-opened pages only. |
| The `.app` of a user's private page under `$help` gives `unknown-member` (the static rows have no `app`). | Keep. It says the same whether or not the page has a model. |

## Acceptance criteria

- [x] With only private pages that the agent opened on screen, `window.screen` works by `call` and by script.
- [x] A visible private or session-only page of the user refuses it, also beside an agent page.
- [x] A board screenshot of an agent is refused while something private of the user is drawn over the board.
- [x] `$help` / `$describe` below a refused window, page, board or main script answer, state the refusal, and show no
      URL, title, tab, value or session-only editor kind; nothing is created.
- [x] Method calls and value reads are refused as before, with the same codes.
- [x] `shape-changed` and `board-reloaded` reach only sessions that have read the model, also through `script.execute`;
      `events.wait()` follows the rule; `recent` / `since` list all; a filtered event does not come back.
- [x] The UI tests above pass; `npm run typecheck` and `npm run lint` exit 0.
- [x] Guides and documents of step 11 are updated.

## Files changed

| File | Change |
|---|---|
| `src/renderer/api/window/window-screen.ts` | rule, `privateOverlayRefusal` |
| `src/renderer/automation/AutomationSurface.ts` | `captureAccess` |
| `src/shared/ai-vision-refused-help.ts` | new |
| `src/renderer/scripting/ai-vision/model-reads.ts` | new |
| `src/renderer/scripting/ai-vision/{call,attention,event-log,root,pending-calls}.ts` | help wrapper, reads, filter |
| `src/renderer/scripting/ai-vision/namespaces/{events,window-screen}.ts` | wait filter, static child, help text |
| `src/renderer/scripting/api-wrapper/{BoardEditorFacade,BrowserEditorFacade,EditorFacadeBase,AppWrapper}.ts` | read note, static child, capture hook |
| `src/renderer/scripting/{ScriptContext,ScriptRunner}.ts` | carry `modelReads` |
| `src/renderer/api/mcp/call-command.ts`, `src/ipc/renderer-rpc.ts`, `src/main/mcp/tools/call-tools.ts` | known set, cursor, local help |
| `integration-test/…` | two test files, one board fixture, one page fixture line, `viewSource` move |
| guides and docs of step 11 | text |
| `src/renderer/api/mcp/request-log.ts` | private fields out of the log |
| `integration-test/tests/core/mcp/refused-help.test.mjs` | new |

**Shared with other tasks:** US-2666 changes `call.ts` too. This task touches in `aiCall`: the parameter list, the
`callContext` and `resolveAiCall` line inside `run()`, the three `withEvents` / `withAttentionAndEvents` calls,
`pendingCalls.keep("call", …)`, and the block after `if (tipCollector)` before `return result`. US-2665 changes
`root.ts` (`children()`); this task changes `IAiCallContext`, the `EventsNode` construction and `ScriptNode` there.

## Files that need no change

`node_modules/ai-vision` (library), `page-caller-access.ts`, `shared/browser-agent-access.ts`, `editors/browser/**`,
`PageWrapper.ts`, `api-wrapper/AgentWindowView.ts`, `board-host-rpc.ts`, `editors/board/**`, `src/main/cdp/**`,
`main/mcp/ai-vision/main-services.ts`, `shared/board-bridge-version.ts`, `api/types/*.d.ts`.
