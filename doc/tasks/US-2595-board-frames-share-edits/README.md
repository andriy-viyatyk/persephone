# US-2595: Frames of one board see each other's edits

Epic: [EPIC-279](../../epics/EPIC-279.md). Finding: BED-B11 in
[14-board-editor.md](../../reviews/code-review-2026-12-24/14-board-editor.md). Related backlog row: "A board can write an older text over a reload".

## Goal

A content board's main view and sidebar views work on one document. A change made through one frame reaches the other frames. No frame loses typed
text without a line in the board log.

## Background

### The finding, checked in the current code: it holds

- `ContentHostSlot.write` (`src/renderer/editors/base/content-host-slot.ts`) arms `echoGuard` with the written text, and the one fan-out of
  `subscribeContent` consumes it. So no frame receives a board write, not only the writer.
- Each frame's shim (`src/board-shim/host-content-api.ts`) caches the text in `hostContent`. A frame that was not told returns the old text from
  `getContent()`, and its next `setContent` replaces the other frame's edit.
- The review says "no shipped board does this". That no longer holds: the published Notebook board has a sidebar view (`nav.js`) that calls
  `host.setContent` (rename category, rename tag), and Todo runs the same writing script in both views. Both subscribe to `onContentChange`, so today
  they can lose data.
- A second fault on the same path: `content.flushHandler` is gated `{ kind: "main" }` in `board/frame/board-host-router.ts`, and
  `save.handlerSync` (which replays the registration after the frame's load) is sent to the main frame only (`board-frame-composition.ts`). A sidebar
  view's debounced text is never asked for, so save, close and switch lose it.

### Which frames exist

`BoardWebview` is the only frame host. It is used by `BoardEditorView` (main, `isMain: true`) and by `BoardSecondaryView` (sidebar views,
`isMain: false`). Both build a `BoardFrameSession` and a `BoardFrameComposition`, so both share this path. There are no popup board frames.
A collapsed sidebar view keeps its frame mounted (`BoardTargetModel.ensureReady`).

### Owners and helpers to reuse

- `BoardEditsFlush.ask` (`board/frame/board-edits-flush.ts`): asks one frame for waiting text, 2 s limit, no second request while one is overdue.
  A frame answers only after it has posted its `content.set`, and messages of one frame arrive in order.
- `joinPulls`, `RemoteEditPull` (`editors/content-host/remote-edits.ts`).
- `BoardContentEditorModel.subscribeBoardContent` / `adoptHost`: external changes, re-subscribed when a host is adopted.
- `ContentHostSlot` is **not changed**. Its echo guard keeps suppressing the board's own write in the external-change fan-out; the new owner
  forwards frame writes to the other frames itself. Every other user of the slot behaves as before.
- There is no line-merge or diff library in the repository (`package.json`, `src/`). The merge is a new pure function.
- The board shim is inlined by the app into every served page (`board-protocol-service.ts`), so host and shim are always the same version.
  A `content.set` without `base` comes only from a frame whose code never read the text; it behaves as today.

## Design

### A write carries the text it was built on, not a version number

`content.set` becomes `{ content, base?, flushed? }`. `base` is the last text the frame's code **read or wrote**. The host compares `base` with the
document. Equal: the write is applied as it is. Different: the document moved on, and the two changes are combined by lines.

This replaces the version number of the epic's design (see Concerns 1). The host keeps no history, so there is nothing to evict, and the case
"the second write of a frame is built on its own first write, which the host has merged" needs no special rule.

The shim updates `seen` only when the board's code really got or gave the text:

| Event in the shim | `seen` becomes |
|---|---|
| `setContent(text)` | `text` |
| `getContent()` resolves | the returned text |
| `host.content` arrives and at least one `onContentChange` listener exists | the new text |
| `host.content` arrives and no listener exists | unchanged |

So a view that never subscribes keeps an old `base`, and its writes are merged instead of removing the others' changes.

### Owner of the rule: `BoardContentFrames` (new, `board/model/BoardContentFrames.ts`)

One instance per `BoardContentEditorModel`. Per attached frame it keeps `holds` (the text last sent to or received from it) and `asking`.

- **Receive** a write from frame W. Read the document (encrypted or unread: ignore the write, as today). If `base` is defined and differs from the
  document, merge. Apply the result. If the result differs from what W sent, sync W. If the document changed, sync every other frame.
- **Sync** a frame: if a request for it is already running, do nothing (the end of that request sends the newest text). Else ask it for waiting text;
  when the answer (or the 2 s limit) comes, send the **current** document text if it differs from `holds`. Without a flush handler, send at once.
- External changes (reload, another editor, script, undo) are sent at once to all frames, as today.

Writes are never held back. A frame has at most one sync request in flight, so fast typing in A does not queue requests for B.

### Conflicts

`mergeLines(base, current, incoming)` finds one changed line range on each side by common first and last lines. Ranges with at least one unchanged
line between them are both applied. Otherwise it is a conflict:

| Write | Kept | Board log |
|---|---|---|
| normal `setContent` | the incoming text (the later write, as today) | one warning |
| answer of `onFlush` (`flushed`) | the document | one warning |

A flush answer is the delivery of an **older** edit: it was built before the frame knew the newer change. "The later edit wins" therefore keeps the
document. It also protects against a board whose `onFlush` returns its whole reformatted text when nothing waits.

### Two frames that rewrite each other

A board that normalizes the text in `onContentChange` and writes it back, with two different formats in two views, would loop. `BoardContentFrames`
keeps the last `CYCLE_WRITES` (6) frame writes. When they alternate between two writers and two texts (X Y X Y X Y), the write is still applied to
the document but not passed on, and one warning is logged. It works for synchronous and delayed normalizers and needs no timer. A user cannot
produce this pattern by typing.

## Implementation plan

### 1. New file `src/renderer/core/utils/merge-lines.ts`

```ts
interface Change { start: number; end: number; lines: string[] }
const split = (text: string): string[] => text.split(/\r\n|\n/);

/** The one changed line range that turns `base` into `next`. */
function changedRange(base: string[], next: string[]): Change {
    const limit = Math.min(base.length, next.length);
    let start = 0;
    while (start < limit && base[start] === next[start]) start++;
    let tail = 0;
    while (tail < limit - start && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
    return { start, end: base.length - tail, lines: next.slice(start, next.length - tail) };
}

const isEmpty = (change: Change) => change.start === change.end && change.lines.length === 0;

/** Combines two changes of `base` by lines; `undefined` when they touch the same or adjacent lines. */
export function mergeLines(base: string, current: string, incoming: string): string | undefined {
    if (current === base) return incoming;
    if (incoming === base || incoming === current) return current;
    const original = split(base);
    const ours = changedRange(original, split(current));
    const theirs = changedRange(original, split(incoming));
    if (isEmpty(theirs)) return current;    // only line endings differ
    if (isEmpty(ours)) return incoming;
    const [first, second] = ours.start <= theirs.start ? [ours, theirs] : [theirs, ours];
    if (first.end >= second.start) return undefined;
    return [
        ...original.slice(0, first.start), ...first.lines,
        ...original.slice(first.end, second.start), ...second.lines,
        ...original.slice(second.end),
    ].join(current.includes("\r\n") ? "\r\n" : "\n");
}
```

Lines are compared without their line ending, because a `<textarea>` turns CRLF into LF. A merged text uses the line ending of the document.

### 2. New file `src/renderer/editors/board/model/BoardContentFrames.ts`

```ts
import { joinPulls, type RemoteEditPull } from "../../content-host/remote-edits";
import { mergeLines } from "../../../core/utils/merge-lines";

/** Frame writes looked at to find two views that keep rewriting each other's text. */
const CYCLE_WRITES = 6;

export interface BoardContentFrame { readonly pull: RemoteEditPull; send(content: string): void }
export interface BoardContentWrite { content: string; base?: string; flushed?: boolean }
export interface BoardContentLink {
    write(write: BoardContentWrite): void;
    /** A text the host sends to this frame on its own: the first content and every outside change. */
    push(content: string): void;
    detach(): void;
}
export interface BoardContentDocument {
    /** `undefined` while the document cannot be written (encrypted, unread, none). */
    read(): string | undefined;
    write(content: string): void;
    warn(message: string): void;
}

interface FrameRecord { readonly frame: BoardContentFrame; holds?: string; asking: boolean }

export class BoardContentFrames {
    private readonly records = new Set<FrameRecord>();
    private history: { by: FrameRecord; text: string }[] = [];
    private cycling = false;

    constructor(private readonly document: BoardContentDocument) {}

    attach(frame: BoardContentFrame): BoardContentLink {
        const record: FrameRecord = { frame, asking: false };
        this.records.add(record);
        return {
            write: (write) => this.receive(record, write),
            push: (content) => this.send(record, content),
            detach: () => { this.records.delete(record); this.history = []; },
        };
    }

    pull(): Promise<void> | undefined {
        return joinPulls([...this.records].map((record) => record.frame.pull()));
    }

    private receive(writer: FrameRecord, { content, base, flushed }: BoardContentWrite): void {
        writer.holds = content;
        const current = this.document.read();
        if (current === undefined) return;
        let next = content;
        if (base !== undefined && base !== current) {
            const merged = mergeLines(base, current, content);
            if (merged !== undefined) next = merged;
            else if (flushed) {
                next = current;
                this.document.warn("The text changed while the board still held an edit of the same lines. That waiting edit was dropped.");
            } else {
                this.document.warn("The text changed since the board read it, in the same lines. The board's later write replaced that change.");
            }
        }
        const changed = next !== current;
        if (changed || content === current) this.document.write(next);
        if (changed && this.isCycle(writer, next)) return;
        if (next !== content) this.sync(writer);
        if (!changed) return;
        for (const record of this.records) if (record !== writer) this.sync(record);
    }

    private sync(record: FrameRecord): void {
        if (record.asking) return;
        const pull = record.frame.pull();
        if (!pull) return this.deliver(record);
        record.asking = true;
        void pull.then(() => {
            record.asking = false;
            this.deliver(record);
        });
    }

    private deliver(record: FrameRecord): void {
        if (!this.records.has(record)) return;
        const text = this.document.read();
        if (text !== undefined && text !== record.holds) this.send(record, text);
    }

    private send(record: FrameRecord, content: string): void {
        record.holds = content;
        record.frame.send(content);
    }

    /** X Y X Y X Y from two alternating frames: each only rewrites what the other wrote. */
    private isCycle(by: FrameRecord, text: string): boolean {
        this.history = [...this.history, { by, text }].slice(-CYCLE_WRITES);
        const h = this.history;
        const cycle = h.length === CYCLE_WRITES && h.every((entry, i) =>
            (i < 1 || (entry.by !== h[i - 1].by && entry.text !== h[i - 1].text))
            && (i < 2 || (entry.by === h[i - 2].by && entry.text === h[i - 2].text)));
        if (cycle && !this.cycling) {
            this.document.warn("Two views of the board keep rewriting each other's text. The change was not passed on.");
        }
        this.cycling = cycle;
        return cycle;
    }
}
```

### 3. `src/renderer/editors/board/BoardContentEditorModel.ts`

- Add the field:

```ts
private readonly contentFrames = new BoardContentFrames({
    read: () => {
        const host = this.contentHost;
        return !host || host.encrypted || host.loadError ? undefined : host.state.get().content ?? "";
    },
    write: (content) => this.contentHostSlot.write(content, true),
    warn: (message) => {
        const root = this.state.get().boardRoot;
        if (root) void api.appendBoardLog(root, "warn", message).catch(() => { });
    },
});
```

  (`api` from `../../../ipc/renderer/api`.)
- `pullRemoteEdits: () => this.contentFrames.pull()`.
- Delete `editsSources`, `applyBoardContent`, `attachBoardEditsSource`. Make `subscribeBoardContent` private (no `override`).
- Add:

```ts
override attachBoardFrame(frame: BoardContentFrame): BoardContentLink {
    const link = this.contentFrames.attach(frame);
    const unsubscribe = this.subscribeBoardContent((content) => link.push(content));
    return { write: link.write, push: link.push, detach: () => { unsubscribe(); link.detach(); } };
}
```

  `subscribeBoardContent` returns a function in every case here; type it as `() => void`.

### 4. `src/renderer/editors/board/BoardEditorModel.ts`

Replace `applyBoardContent`, `attachBoardEditsSource` and `subscribeBoardContent` with one method, and drop the `RemoteEditPull` import:

```ts
/** A frame that works on the board's content host; a no-op link without one. */
attachBoardFrame(_frame: BoardContentFrame): BoardContentLink {
    return { write: () => {}, push: () => {}, detach: () => {} };
}
```

### 5. `src/renderer/editors/board/frame/content-host-bridge.ts`

- The link is attached in the constructor, so a write that comes while `session.start()` still runs is not lost. Delete `start`, `unsubscribe`,
  `detachFlush`.
- US-2592 is implemented first and adds an `onMoved` subscription in `ContentHostBridge.start()`. With `start` gone, that subscription moves to the
  constructor and its release stays in `dispose()`.

```ts
this.flush = new BoardEditsFlush(session, endpoint);
this.link = model.attachBoardFrame({
    pull: this.flush.ask,
    send: (content) => {
        const host = this.model.contentHost;
        if (host && this.session.isAlive) this.endpoint.emit("host.content", { content, language: host.state.get().language });
    },
});
```

- `setContent`:

```ts
setContent({ content, base, flushed }: BoardToHostEvents["content.set"]): void {
    this.link.write({
        content: typeof content === "string" ? content : "",
        base: typeof base === "string" ? base : undefined,
        flushed: flushed === true,
    });
}
```

- `sendInitialContent`: `const host = this.model.contentHost; if (host) this.link.push(host.state.get().content);`
- `dispose`: `this.link.detach();`

### 6. Frame wiring

- `board/frame/board-frame-composition.ts`: delete `this.contentHostBridge.start();`. In `onFrameLoaded`, change
  `if (isMain) endpoint.emit("save.handlerSync", {});` to `endpoint.emit("save.handlerSync", {});`. A sidebar view has no Save handler to replay
  (and its registration would be ignored without a log), so only `replayFlushHandler` has an effect there.
- `board/frame/board-host-router.ts`: the gate of `"content.flushHandler"` becomes `undefined`, as `content.set` has.
- `board/frame/board-edits-flush.ts`: a sidebar view's failure must be logged too:
  `this.session.log("warn", ..., { anyFrame: true })`.
- `board/frame/BoardFrameSession.ts`: `log(level, message, options?: { anyFrame?: boolean }): void` with
  `if (!this.isMain && !options?.anyFrame) return;`.

### 7. `src/ipc/board-bridge/frame-protocol.ts`

```ts
/** `base`: the text the frame's code last read or wrote. `flushed`: the text was waiting when the host asked for it. */
"content.set": { content: string; base?: string; flushed?: boolean };
```

### 8. `src/board-shim/host-content-api.ts`

Before:

```ts
const setContent = (content: string): void => {
    hostContent = content;
    hostContentReady.settle(undefined);
    try { hostFrame.emit("content.set", { content }); } catch { /* parent gone */ }
};
const flushOnce = async () => {
    const text = await flushCallbacks.at(-1)?.callback();
    if (typeof text === "string" && text !== hostContent) setContent(text);
    return {};
};
```

After:

```ts
/** The text the board's own code last got or gave: what its next write is built on. */
let seen: string | undefined;
let writes = 0;
let flushRunning = false;

const send = (content: string, base: string | undefined, flushed: boolean): void => {
    hostContent = content;
    seen = content;
    writes++;
    hostContentReady.settle(undefined);
    try {
        hostFrame.emit("content.set", { content, ...(base !== undefined ? { base } : {}), ...(flushed ? { flushed } : {}) });
    } catch { /* parent gone */ }
};
const setContent = (content: string): void => send(content, seen, flushRunning);

const flushOnce = async () => {
    // Taken before the callback: a `host.content` that arrives while it works is not part of its text.
    const before = seen;
    const count = writes;
    flushRunning = true;
    try {
        const text = await flushCallbacks.at(-1)?.callback();
        if (typeof text === "string" && text !== hostContent) send(text, writes === count ? before : seen, true);
    } finally {
        flushRunning = false;
    }
    return {};
};
```

- In `hostFrame.on("host.content", ...)`, before `hostChangeListeners.emit`: `if (hostChangeListeners.size) seen = data.content;`
- In `getContent`: `return hostContentReady.get().then(() => (seen = hostContent));`

`base` is sent even when it equals `content`: the host then keeps the newer document text.

### 9. Bridge version and guides

- `src/shared/board-bridge-version.ts`: next version, history line: "content boards: a `host.setContent()` of one view reaches the other views,
  `onFlush` works in sidebar views, and a write built on an older text is combined with the newer one by lines; no new member".
- `assets/guides/agents/boards/bridge-versions.md`: the same entry; `minBridgeVersion` is needed only by a board that relies on `onFlush` in a
  sidebar view or on views seeing each other.
- `assets/guides/agents/boards/lifecycle-and-ui.md`: `onContentChange` also fires for writes of another view (and for your own write when the host
  combined it); register `onFlush` in every view that delays writes (replaces "in its **main** view"); apply what `onContentChange` gives you;
  `onFlush` returns text only when an edit waits.
- `assets/guides/boards/custom-editors-advanced.md`: the same, for users who write boards.
- `doc/architecture/board-bridge.md`: a short part on content writes of several frames (`base`, `flushed`, `BoardContentFrames`).
- `doc/architecture/key-files/boards-editor.md`: rows for `model/BoardContentFrames.ts` and `core/utils/merge-lines.ts`; correct the
  `board-edits-flush.ts` row if needed.
- `doc/tasks/backlog.md`: remove the row "A board can write an older text over a reload" at completion.
- `assets/guides/whats-new.md`: one line at the end of the epic.

### 10. New or changed translated messages

None. Board log lines are plain English, as "The board did not hand over its last edits" is.

## Tests

New fixture `integration-test/fixtures/boards/flush/two-view-board/` and new file
`integration-test/tests/boards/bridge/content-frames.test.mjs`. Reuse `fixtureBoard`, `trustFixtureBoard`, `untrustBoard` (`tests/helpers/boards.mjs`),
the `withDocument` / close pattern of `content-flush.test.mjs`, and the frame switching of `tests/boards/rest-client/document.test.mjs`
(`editor.tabs`, `editor.switchTab("board-secondary:side")`, `editor.evaluate`). No clipboard, no dialog except the close cleanup, no network.

`board-manifest.json`: as `flush/delay-board`, with `"name": "Two View Fixture"`, `"editorName": "Two View Fixture"`, `"fileMasks": ["*.us2595"]`,
`"secondaryViews": [{ "id": "side", "title": "Side" }]`. The documents are not fixture files: each test writes its own
`boards/flush/doc-<n>.us2595`.

`index.html` (one script for both views):

```html
<textarea id="text" rows="8" cols="60"></textarea>
<script>
const host = window.persephone.host;
const box = document.getElementById("text");
let timer;
window.writes = 0;
window.format = undefined;
const cancel = () => { clearTimeout(timer); timer = undefined; };
window.write = (text) => { cancel(); box.value = text; window.writes++; host.setContent(text); };
// An edit that waits: only a flush hands it over during a test.
window.pend = (text) => { cancel(); box.value = text; timer = setTimeout(() => { timer = undefined; host.setContent(box.value); }, 60000); };
window.unlisten = host.onContentChange((content) => {
    cancel();
    box.value = content;
    if (!window.format) return;
    const next = content.replace(/#\w+/, "#" + window.format);
    if (next !== content) window.write(next);
});
host.getContent().then((content) => { box.value = content; });
host.onFlush?.(() => { if (timer === undefined) return undefined; cancel(); return box.value; });
</script>
```

The test helper opens the document, waits for both boxes to show the seed (switch to side once, then back), and gives `inMain(expr)` / `inSide(expr)`.
The seed is `"one\ntwo\nthree\nfour\nfive\n"` unless a test says otherwise. The log is read from `<board root>/ui.log` (removed before each test).

| Test | Steps | Assertions | Today |
|---|---|---|---|
| `frames: a write of the sidebar reaches the main view` | side `write(seed with line 3 = "side")` | main box, main `await persephone.host.getContent()` and page content show it; side box unchanged | main keeps the seed |
| `frames: the waiting text of the other view is kept` | main `pend(line 1 = "main")`; side `write(line 3 = "side")` | page content and both boxes hold both lines | main is never asked and its box lacks the side line; a later Ctrl+S removes it |
| `frames: a write on an older text keeps both changes` | main `unlisten()`; side `write(line 2 = "side")`; main `write(seed with line 4 = "main")` | page content holds both (the main box, without a listener, is not checked) | the side line is gone |
| `frames: the later write wins on the same line and the log says so` | main `unlisten()`; side `write(line 2 = "side")`; main `write(line 2 = "main")` | content has `main`; log includes "same lines" | no log line |
| `frames: a waiting edit of the same line is dropped with a log line` | main `pend(line 2 = "main")`; side `write(line 2 = "side")` | content has `side`; main box shows `side`; log includes "waiting edit was dropped" | main box never changes, no log line |
| `frames: a sidebar view's waiting edit is saved by Ctrl+S` | side `pend(line 5 = "side")`; switch to main; click `#text`; press `Control+s` | the file on disk has the line; page not modified | the sidebar's handler is ignored, the file keeps the seed |
| `frames: a write built before a reload keeps the change on disk` | CRLF seed; main `unlisten()`; `fs.write` with line 4 changed (CRLF); wait for page content; main `write(LF seed with line 1 = "main")` | content holds both changes with CRLF | the line 4 change is replaced |
| `frames: two views that rewrite each other stop` | main `format = "main"`, side `format = "side"`; main `write("a #x\n")` | within 10 s the log includes "keep rewriting"; `writes` of both views is the same in two reads 1 s apart and each is below 10 | the side view never receives the write |

Run: `npm run test:ui -- --area boards --test "frames:"`, and `--test "flush:"` for the existing flush tests (they must still pass; this task changes
the flush path). Check for "0 skipped".

Live smoke test: open a `*.note.json` file with the Notebook board, rename a category in the sidebar, then edit a note in the main view; save and
read the file: both changes are there.

## Test results

Run on the unfixed code (`--area boards/bridge --test "frames:"`): 0 passed, 8 failed, 0 skipped. Each failed for the expected reason.

| Test | Result | What the failure showed |
|---|---|---|
| `frames: a write of the sidebar reaches the main view` | failed | the main box keeps the seed |
| `frames: the waiting text of the other view is kept` | failed | the document holds the side line only; the main view's edit never arrives |
| `frames: a write on an older text keeps both changes` | failed | the main write removed the side line |
| `frames: the later write wins on the same line and the log says so` | failed | no log line |
| `frames: a waiting edit of the same line is dropped with a log line` | failed | the main box keeps its own line; it is never told |
| `frames: a sidebar view's waiting edit is saved by Ctrl+S` | failed | the file keeps the seed |
| `frames: a write built before a reload keeps the change on disk` | failed | the line changed on disk is replaced, and the CRLF endings with it |
| `frames: two views that rewrite each other stop` | failed | no log line; the side view receives nothing |

### After the fix (bridge 1.87.0)

Steps 1-8 and the bridge version entry of step 9 are implemented as written. The `onMoved` subscription of US-2592 is in the `ContentHostBridge`
constructor. The other texts of step 9 are left for the end of the epic. `npm run typecheck` and `npm run lint` pass.

| Run (`--area boards/bridge`) | Result |
|---|---|
| `--test "frames:"` | 8 passed, 0 failed, 0 skipped |
| `--test "flush:"` | 11 passed, 0 failed, 0 skipped |
| `--test "board path:"` | 5 passed, 0 failed, 0 skipped |

Not done: the live smoke test with the published Notebook board.

## Concerns and decisions

1. **Base text instead of a version number (differs from the epic).** A version needs a host-side history per frame; an evicted version falls back to
   overwriting, and a frame's second write is built on its own first write, which has no host version. The base text answers both with no state.
   Cost: a write posts the text twice. A structured clone of a few MB takes milliseconds, and boards write debounced. Decision: base text.
2. **"Later write wins" for flush answers (differs from the epic's wording).** See Conflicts. Accepted limit: if frame A writes by program while the
   user types on the same line in frame B, B's waiting characters are dropped and logged.
3. **The merge is one range per side.** Two writes with several far-apart changes each can be reported as a conflict although the lines differ. Then
   the table of Conflicts applies, with the warning. A full diff is not worth its size for this case. A single-line file (minified JSON) always
   conflicts, as today's overwrite does.
4. **A merged text can be invalid for its format** (for example two JSON edits close to each other). Adjacent ranges count as a conflict, which
   makes this unlikely. The alternative is losing one edit.
5. **A view that delays writes without `onFlush`.** The pull cannot ask it. If it replaces its view on `onContentChange`, its waiting text is lost;
   if it applies its pending edits again (Notebook), nothing is lost. The guides tell board authors. Todo (published) delays 300 ms without
   `onFlush`; the loss needs a click in the other view and a write there within 300 ms.
6. **A flush that takes more than 2 s or never answers.** The other change is sent after the limit, as save and close already go on. A late answer
   still arrives with the old `base` and is merged; it is dropped only if it overlaps, with a log line. An overdue frame is not asked again.
7. **Frame closes, reloads or is rebuilt during the request.** The endpoint fails the pending request on retire, so the wait ends. A detached frame
   gets nothing; a new document gets the current text from `sendInitialContent`.
8. **Page saved, switched, closed or moved during a sync.** `pullRemoteEdits` asks every frame again; the shim runs the requests one after the other
   and each posts its text before the answer, so `save` waits for it. Lent host (during a switch): `contentHost` is still the document.
9. **Encrypted or unread document.** `read()` returns `undefined`: no merge, no write, no forward. Decryption arrives as an outside change.
10. **Messages that cross.** A write built before a `host.content` arrives with the older `base` and is merged; then the writer is synced. The only
    loss left needs two frames that write within one message round trip and a third write on the same line, which a user cannot do.
11. **A board that reads with `getContent()` but ignores what it returns** looks up to date to the host, and overwrites as today.
12. **The reload backlog row is solved by the same rule**, so it is fixed here. A stale write after a reload keeps both changes; on the same lines the
    board's write wins (it is the user's newest text, and dropping it would be silent loss on screen) and the log says so. A flush answer keeps the
    reloaded text.
13. **US-2594** comes after this task, removes `save.handlerSync` and puts `content.flushHandler` into the waiting set
    (`BOARD_TO_HOST_EVENTS_AFTER_LOAD`, `frame-protocol.ts`). The change of the sync line in step 6 is therefore temporary.
14. **Published boards** (read only): none breaks. Notebook and Todo gain the fix; other content boards have one writing view. Bundled REST Client
    writes from the main view only; Excalidraw has one view. A board whose views never write sees no change.
15. **Production bundle and races.** No `require`. The only state written after an `await` is in `deliver`, which checks that the frame is still
    attached and reads the document again.

## Acceptance criteria

- A `setContent` in one frame is received by every other frame, and the writer gets no echo of its own unchanged text.
- A waiting edit of another view (with `onFlush`) survives a write, on different lines, of both views; in the file after save.
- A write built on an older text keeps the newer changes of other lines; a conflict writes one warning to the board log.
- A sidebar view's `onFlush` is used by save, close, switch and move.
- Two views that rewrite each other stop by themselves.
- `ContentHostSlot` is unchanged; `npm run typecheck`, `npm run lint`, the `frames:` and `flush:` tests pass.

## Files changed

| File | Change |
|---|---|
| `src/renderer/core/utils/merge-lines.ts` | new: line merge |
| `src/renderer/editors/board/model/BoardContentFrames.ts` | new: owner of writes of several frames |
| `src/renderer/editors/board/BoardContentEditorModel.ts` | owns `BoardContentFrames`; `attachBoardFrame` |
| `src/renderer/editors/board/BoardEditorModel.ts` | three methods become `attachBoardFrame` |
| `src/renderer/editors/board/frame/content-host-bridge.ts` | one link per frame |
| `src/renderer/editors/board/frame/board-frame-composition.ts` | no `start`; `handlerSync` to every frame |
| `src/renderer/editors/board/frame/board-host-router.ts` | `content.flushHandler` from any frame |
| `src/renderer/editors/board/frame/board-edits-flush.ts` | logs for sidebar views too |
| `src/renderer/editors/board/frame/BoardFrameSession.ts` | `log` option `anyFrame` |
| `src/ipc/board-bridge/frame-protocol.ts` | `base`, `flushed` |
| `src/board-shim/host-content-api.ts` | tracks the seen text; sends `base`, `flushed` |
| `src/shared/board-bridge-version.ts` | next version |
| `integration-test/fixtures/boards/flush/two-view-board/` | new fixture |
| `integration-test/tests/boards/bridge/content-frames.test.mjs` | new tests |
| Guides and `doc/` pages of step 9 | text |

## Files that need no change

`editors/base/content-host-slot.ts`, `editors/base/TextHostEditorModel.ts`, `editors/board-info/BoardInfoEditorModel.ts`,
`editors/content-host/*` (`RemoteEdits`, `SourceSync`, save, encryption), `editors/base/host-transfer.ts`, `api/pages/*`, `board-shim.ts`,
`board/BoardWebview.ts`, `board/BoardSecondaryView.ts`, `board/frame/BoardFrameEndpoint.ts`, the i18n files.
