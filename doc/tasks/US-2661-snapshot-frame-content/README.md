# US-2661: A snapshot shows the content of every frame

Epic: [EPIC-290](../../epics/EPIC-290.md). Findings: B4 (snapshot part), B6.4, B6.5 of the
[review](../../reviews/ai-vision-review-2026-12-26.md).

## Goal

A snapshot prints the content of every frame indented below its frame line, also in nested frames, and names a frame that
it does not read. Frame numbers in refs stay the same while the frame lives. `root` takes every locator form, and the
hint of a shortened snapshot suggests only what is not in use.

## Background

- `src/renderer/automation/snapshot.ts` `buildSnapshot()` reads the AX tree of one CDP session, then reads each
  cross-process frame from `cdp.ownedFrames()` one after another and splices its lines after the `Iframe` line.
- `src/renderer/automation/ref.ts` keeps `Map<registrationKey, Map<frameIndex, sessionId>>`, replaced by each snapshot.
- `src/main/cdp/cdp-child-sessions.ts` `ownedFrames()` lists only frames with their own CDP target (another process).
- `src/main/cdp/cdp-service.ts` `cdpOwnedFrames()` returns `{ frames: [] }` for a board.
- `resolveElementLocator()` (`automation/locator.ts`) already turns every locator form into a selector or a ref.

### What the experiments proved (dev app, loopback servers)

| Question | Result |
|---|---|
| `DOM.describeNode` of a frame element | Gives `frameId` for `iframe`, `frame`, `object`, `embed`, in the main and in a child session. For a frame in another process it equals the `targetId` of `ownedFrames`. |
| `Accessibility.getFullAXTree({ frameId })` | Returns the tree of a same-process frame, in the main session and in a child session, also two levels deep. For a frame of another process it fails: `Frame with the given frameId is not found.` |
| AX node ids over frames | **Not unique** (365 nodes, 291 distinct ids). `backendDOMNodeId` is unique inside one process. |
| Which frames get their own process | Cross-site frames and every `sandbox` frame without `allow-same-origin`. Same-origin, cross-origin same-site, `srcdoc`, `about:blank` share the parent's process. |
| Pointer markers | `DOM.getNodesForSubtreeByStyle` on the session document does not enter frames. On the document node of a same-process frame (push `contentDocument.backendNodeId`) it works. |
| Roles | `Iframe` (also `<frame>`), `IframePresentational` (`role="presentation"` / `"none"`), `PluginObject` (`object`), `EmbeddedObject` (`embed`). An author role (`region`, `application`, `group`, `button`, `img`, `document`) replaces the role. |
| `aria-hidden`, `display:none`, `visibility:hidden` frame | No AX node in the parent: no line, and nothing to read. |
| Frame that is still loading | `Page.getFrameTree` gives `url: ""`; its tree is empty. |
| Frame that failed (refused port, `X-Frame-Options`) | `Page.getFrameTree` gives `unreachableUrl`; its tree is empty. A failed cross-site frame has its own process, and its own frame tree says the same. |
| PDF frame | `mimeType: "application/pdf"`. The viewer is an extension frame and a plugin frame with no text. |
| Board (bundled REST Client) with frames added by `evaluate` | The board CSP is `frame-src 'self'`. A `srcdoc` child is same-process (`contentDocument` not null). A `sandbox` child is another process (`contentDocument` null, AX by `frameId` fails). An `https` child is blocked (error page). |
| App window | No same-process frame in the app document. Board frames and the HTML preview are other processes. Each `<webview>` shows as an `Iframe` line; its guest cannot be read with `frameId`, and its `contentDocument` is null. |

## Reproduction

| What | Today |
|---|---|
| Same-origin, cross-origin same-process, `srcdoc`, blank, `object`, `embed` frame | Only the `Iframe` line, nothing below, no note. |
| Cross-site frame | Content printed, but **not indented**: the splice in `buildLines` changes `depth`, not the text made by `collectLines`. |
| Cross-site frame inside a same-origin frame | Missing (its parent target is the main one, and its owner is not a line of the main tree). |
| Board with a `srcdoc` and a sandboxed frame | Only the `Iframe` lines. |
| `snapshot({ root: { role: "button", name: "Top button" } })` | `Cannot read properties of undefined (reading 'includes')` |
| `snapshot({ root: { ref } })` of an element in a same-process frame of a cross-site frame | `snapshot root is not in the current accessibility tree…` |
| `snapshot({ root: "#cross" })`, then use older refs | Frames are renumbered: `f2` becomes `f1`. An old ref then names **another frame**, or fails with `names frame 3, but the last snapshot of this host had 2 frames`. |
| `snapshot({ root: "button", interactive: true })` | The frame map becomes empty: every `f<N>-` ref breaks. |
| `snapshot({ interactive: true, maxChars: 160 })` | Hint still says `Pass root: { ref } or interactive: true.` |
| Cross-site frames that do not answer (busy loop) | 1 frame: 1525 ms. 5 frames: **7560 ms**. All are left out without a note. |
| Cost, median of 5 | No frame 3 to 6 ms; 1 cross-site frame 16 ms; 10 cross-site frames 196 ms (read one by one). |

Estimated extra cost for same-process frames (prototype of the calls, including the parent check that a browser page does
not need): 1 frame +6 ms, 10 frames +18 ms.

### Refs of same-process frame elements (measured on each member, `{ ref: "e…" }`)

The frames had a 10 px border, 5 px padding and an offset from the page edge.

| Member | Same-origin | Cross-origin, same process (two ports) |
|---|---|---|
| `innerText`, `getText`, `exists`, `query`, `select`, `setInputFiles`, `focus`, `type` | works | works |
| `click`, `hover`, `drag`, `pressKey` with `target` | works | **reports success, nothing happens** |
| element `screenshot` | works | wrong area |
| `boundingBox` | off by the padding (58,48 instead of 63,53) | off by the whole frame position |
| `waitForSelector({ ref })`, `waitFor({ selector: { ref } })` | `… reading 'includes'` / `selector.includes is not a function` (also for page refs: not a frame problem) | same |

Cause of the second column: `FRAME_OFFSETS_FN` (`page-scripts.ts`) walks `window.frameElement`, which is null in a
cross-origin document. `boundingBox` of an `f<N>-` ref is refused as before (`cannot translate OOPIF refs`); click and
type of `f<N>-` refs of a same-origin frame inside a cross-site frame work.

**The repair of coordinates belongs to [US-2663](../US-2663-selectors-in-frames/README.md)** (see Concerns 1). This task
makes no coordinate change.

## Implementation plan

### 1. Wire type and access rule (main answers)

`src/ipc/browser-ipc.ts`, after `CdpOwnedFrames` (which `ChildSessions` and `cdp-waits.ts` keep using unchanged):

```ts
/** "all": every frame of the target may be read. "parent": a frame of the same process is read only when its parent document could read it. */
export type CdpFrameAccess = "all" | "parent";
export interface CdpReadableFrames extends CdpOwnedFrames { access: CdpFrameAccess }
```

`src/main/cdp/cdp-service.ts` `cdpOwnedFrames()` returns `Promise<CdpReadableFrames>`:

```ts
// before
if (target.kind === "board") return { frames: [] };
...
return target.kind === "browser" ? whileAlive(wc, async () => ownedFrames()) : ownedFrames();
// after
// A board's frames of another process are not walked.
if (target.kind === "board") return { frames: [], access: "parent" };
...
const access = target.kind === "browser" ? "all" : "parent";
const owned = await (target.kind === "browser" ? whileAlive(wc, async () => ownedFrames()) : ownedFrames());
return { ...owned, access };
```

`src/renderer/automation/CdpSession.ts`: `ownedFrames(): Promise<CdpReadableFrames>`.

The rule, as it is after this task:

| Host | Frame of another process | Frame of the same process |
|---|---|---|
| Browser page (and popup) | read, as today | read |
| App window (`window.screen`) | read, as today (board frames, HTML preview); a `<webview>` guest is not owned and stays unread | read when the parent's `contentDocument` is not null |
| Board | not entered, named | read when the parent's `contentDocument` is not null |

No agent gets content that it could not get before: a browser page was already open to all its frames (`screenshot`,
cross-site refs), and a board or app document can already read a same-origin child with `evaluate`. When
`ownedFrames()` fails, use `{ frames: [], access: "parent" }`.

### 2. New module `src/renderer/automation/frame-documents.ts`

Owner of "which document a frame element holds, in which session, and may this host read it". US-2663 reuses
`locate()`. `AXNode` moves here from `snapshot.ts`.

```ts
export const FRAME_ROLES: ReadonlySet<string> = new Set(["Iframe", "IframePresentational", "PluginObject", "EmbeddedObject"]);

export interface FrameLocation {
    frameId: string;
    sessionId?: string;          // the session that reads the frame
    documentNodeId?: number;     // same-process frame: backend id of its document node; undefined for a session's own document
}
export type FrameRefusal = "origin" | "unreachable";

export class FrameDocuments {
    constructor(private readonly cdp: CdpSession) {}
    /** null: the element holds no document (an <object> without data). */
    async locate(ownerNodeId: number, sessionId?: string): Promise<FrameLocation | { refused: FrameRefusal } | null>;
    /** { url, unreachableUrl, mimeType } of a frame; one Page.getFrameTree per session, cached. */
    async info(location: FrameLocation): Promise<FrameInfo | undefined>;
    /** AX tree: with { frameId } for a same-process frame, without for a session's own document. */
    async tree(location: FrameLocation): Promise<AXNode[]>;
    /** Sessions of the owned frames, or undefined when they were never asked for. */
    liveSessions(): ReadonlySet<string> | undefined;
}
```

`locate()` steps:

1. `DOM.describeNode({ backendNodeId: ownerNodeId }, sessionId)`. No `node.frameId`: null.
2. `owned = await cdp.ownedFrames()` (once per snapshot, only when a frame line exists).
3. A frame in `owned.frames` with `targetId === frameId`: `{ frameId, sessionId: child.sessionId }`. Match by id only, not
   by `parentId`, so a cross-site frame below a same-process frame is found.
4. Else `node.contentDocument` present (same process): when `owned.access === "parent"`, resolve the owner element
   (`DOM.resolveNode`) and call `function() { try { return !!(this.contentDocument || this.getSVGDocument?.()); } catch { return false; } }`,
   release the object; false gives `{ refused: "origin" }`. Return `{ frameId, sessionId, documentNodeId: node.contentDocument.backendNodeId }`.
5. Else (another process that is not owned): `{ refused: access === "parent" ? "origin" : "unreachable" }`.

### 3. `src/renderer/automation/snapshot.ts`

Remove `TargetInfo`, `targetTrees`, `childByParentAndOwner`, `getIframeAXTree`, the `Page.getFrameTree` /
`DOM.getDocument` / `DOM.getFrameOwner` loop and the two separate rendering paths. One path for every case:

```ts
interface SnapshotDocument extends FrameLocation { nodes: AXNode[]; frames: Map<number /* owner backend id */, FrameContent> }
type FrameContent = { document: SnapshotDocument; loading: boolean } | { notShown: string };
```

1. **Root** (B6.5): `resolveElementLocator(options.root)`. A `{ ref }` gives the backend id, the session
   (`getRefSessionId`) and the prefix, as today. Every other form gives a selector for `resolveSelectorRoot()`.
2. Read the session's tree as today. **Find the root:** when the backend id is not in it, walk the frames of that
   document depth first (`locate` + `tree`) until one holds it. None: `SNAPSHOT_ROOT_HAS_NO_AX_NODE`.
3. **Read frames:** owners are the not ignored `FRAME_ROLES` nodes with a `backendDOMNodeId` at or below the start node
   (use `descendants()`). Read the siblings with `Promise.all`, then recurse, also in parallel. Each frame:
   ```ts
   const content = await withTimeout(readFrame(owner).catch((): FrameContent => ({ notShown: NOT_READ })),
       FRAME_ANSWER_LIMIT_MS, { notShown: TOO_SLOW });
   ```
   `withTimeout` is the existing helper in `core/utils/utils.ts`. `readFrame` does: `locate`, `info`, then (unless
   failed or PDF) `tree` and `maskPasswords`. Because masking is inside the limit, an unmasked tree is never printed.
   With parallel reads the limit is paid once per nesting level, not once per frame.
4. **Pointer markers**, after all reads, per session and never two at once for one session (a second
   `DOM.getDocument` drops the node ids of the first): `getPointerBackendNodeIds(cdp, sessionId, documents)` does
   `DOM.getDocument` once, `CSS.enable`, one push of the candidates plus each `documentNodeId`, and one
   `DOM.getNodesForSubtreeByStyle` for each document. For one document without `documentNodeId` the calls are the same as
   today. Each session runs under `withTimeout` with an empty set as fallback.
5. **Secrets:** split `protectValues()` into `maskPasswords(cdp, nodes, sessionId, hideValues): Promise<Set<string>>`
   (masks password fields, returns the strings to scrub) and `scrubNames(documents, secrets)`. Scrub every printed
   document with the union, so a value of a child is not repeated by a name in its parent.
6. **Render** recursively in document order:
   ```ts
   // before: the depth is changed after the text was made
   treeLines.splice(lineIndex + 1, 0, ...childLines.map(childLine => ({ ...childLine, depth: childLine.depth + line.depth + 1 })));
   // after: the child is rendered at its depth, so the text is indented
   const childLines = render(content.document, content.document.nodes[0], prefixOf(content.document), line.depth + 1);
   treeLines.splice(lineIndex + 1, 0, ...childLines);
   ```
   `prefixOf`: a document of the same session as its parent keeps the parent's prefix; another session gets
   `f${frameNumber(cdp.registrationKey, sessionId)}-`. The start document keeps the root ref's prefix.
   A `notShown` frame appends ` [content not shown: <reason>]` to the frame line.
7. After a full snapshot (no `root`), when `liveSessions()` is defined: `dropGoneFrames(key, live)`. A scoped snapshot
   drops nothing.
8. `CONTEXT_ROLES` gets all `FRAME_ROLES`, so `interactive: true` keeps a frame line whose own tree has no interactive
   node (its content is in another tree).
9. `collectOmittedRootables()`: delete the `selectedIds` filter. The two slices are disjoint, and AX ids repeat between
   frames, so the filter can only drop a wanted entry.

Reasons (exact texts):

| Case | Text after `content not shown: ` |
|---|---|
| Limit | `the frame did not answer within 1.5 s` |
| `unreachableUrl` | `the frame failed to load` |
| `url === ""` and no line was printed for it | `the frame is still loading` |
| `mimeType === "application/pdf"` (do not read the tree) | `PDF viewer` |
| `origin`, board | `cross-origin frame` |
| `origin`, app window | `a separate page; for a browser tab use pages[i].editor.snapshot()` |
| `unreachable`, or a CDP error | `the frame could not be read` |

An empty frame that loaded (`about:blank`) gets no note. No URL is printed.

**Hint** (B6.4). `fitSnapshot` passes `rooted = options.root !== undefined`, `interactive`, `maxNodes`:

```ts
// before
return `# Shortened at ${limit}.${roots} Pass root: { ref } or interactive: true.`;
// after
const advice = !rooted && !interactive ? "Pass root: { ref } or interactive: true."
    : !rooted ? "Pass root: { ref }."
    : !interactive ? "Pass interactive: true or a root deeper in the tree."
    : `Pass a root deeper in the tree, or a larger ${reason === "nodes" ? "maxNodes" : "maxChars"}.`;
```

### 4. Frame numbers: `src/renderer/automation/ref.ts`

Replace `frameSessionMaps` and `setFrameSessions`:

```ts
/** Per host: a frame session keeps its number while it lives, and a number is never given twice. */
interface HostFrames { last: number; sessions: Map<number, string>; numbers: Map<string, number> }
const hostFrames = new Map<string, HostFrames>();

export function frameNumber(registrationKey: string, sessionId: string): number;              // existing or ++last
export function dropGoneFrames(registrationKey: string, live: ReadonlySet<string>): void;      // keeps `last`
```

`getFrameSessionId`, after the unchanged "No frame-session map…" error for a host without an entry:

```ts
const sessionId = host.sessions.get(frameIndex);
if (sessionId) return sessionId;
if (frameIndex <= host.last) throw new Error(`Ref "${ref}" belongs to an iframe that is gone. Re-take the snapshot.`);
throw new Error(`Ref "${ref}" names frame ${frameIndex}, which no snapshot of this host has shown. Take a snapshot and use a ref from it.`);
```

The "gone" text is the one `resolveRef` already uses for a dead session; do not add it to the retried errors. Update the
file header comment: the prefix names a CDP session, not a frame.

### 5. `root` types and help (B6.5)

- `automation/snapshot.ts` `SnapshotOptions.root`, `automation/AutomationSurface.ts` `snapshot()`,
  `api/types/automation.d.ts`, `api/types/window.d.ts`: `root?: IBrowserElementLocator`.
- `api/types/browser-editor.d.ts`: the comment `Snapshot-root and wait selector APIs remain selector/ref-only.` becomes
  `Wait selector APIs remain selector/ref-only.`
- `scripting/ai-vision/browser-automation-members.ts`, locator text: `snapshot root, waitFor selector and
  waitForSelector take only a selector string or a ref.` becomes `snapshot root takes every locator form; waitFor
  selector and waitForSelector take only a selector string.`
- Same file, `snapshot` member help: replace `root (a selector string or ref) narrows a large tree.` with
  `root (any locator or { ref }, also a ref inside a frame) narrows a large tree; a selector does not look inside frames.
  The content of a frame is indented below its frame line, and [content not shown: …] names a frame that was not read. A
  frame number (f1-) stays while the frame lives.`
- `assets/guides/agents/browser.md` (snapshot section) and `browser-automation.md` (snapshot-root text): the same facts.

### 6. Documentation

`doc/architecture/browser/automation.md`, "Snapshots and refs": replace the paragraph about the pipeline (frames of both
kinds, the access table, `frame-documents.ts`, parallel reads with one limit, stable numbers).

### Checklist

- [x] UI tests written and seen to fail
- [x] Wire type, `cdpOwnedFrames`, `CdpSession`
- [x] `frame-documents.ts`
- [x] `ref.ts` numbers
- [x] `snapshot.ts` (root, parallel reads, indentation, masking, pointers, notes, hint)
- [x] Types, help, architecture page, guides
- [x] `npm run typecheck`, `npm run lint`, `guides:check`, tests pass, live smoke test

### Where the code differs from the steps above

- `locate()` asks only `IFRAME`, `FRAME`, `OBJECT` and `EMBED`: `<html>` also answers a `frameId` (its own).
- Step 8: `CONTEXT_ROLES` is unchanged. `interactive: true` keeps the line of every frame that was found (read or not),
  so a page without frames gives the same interactive text.
- Step 4: the pointer query of the start session has no limit, as before. Only the other sessions have one.
- `isPasswordInput` uses `looksLikeSecretField` (`secret-field.ts`, added by US-2664) for the autocomplete, name and id.
- `dropGoneFrames()` also creates the host's entry, so a ref with a prefix on a page without frames gets the
  "no snapshot of this host has shown" error.
- In a browser page whose frame list cannot be read, a refused frame says `the frame could not be read`.

## UI tests

New file `integration-test/tests/browser/automation/observe/snapshot-frames.test.mjs`, with its own loopback server as
in `snapshot-values.test.mjs` (one port; `127.0.0.1` for the top site, `localhost` for the cross-site one; a `/never`
route that holds the request; a `/block` page that runs a busy loop shortly after load).

| Test name | Steps and checks | Today |
|---|---|---|
| `a same-origin frame's content is below its frame line and its refs click and type` | Frame with border and padding, holding a button, an input and a `srcdoc` child. Snapshot matches `- Iframe "Same" [ref=eN]` followed by `  - button "…" [ref=eM]` (two spaces, no `f`). Click and type by ref; `evaluate` shows the new text and value. | no content |
| `frames nested across sites are each below their own frame line` | Page A: same-origin frame holding a cross-site frame and a same-origin one; a cross-site frame holding a same-origin one and one back to A. Check each button's indentation and prefix (plain, `f1-`, `f2-`, …); click one ref in the cross-site frame inside the same-origin frame. | mixed frame missing, no indentation |
| `a password in a frame is masked, also with values false` | `type="password"` and a shown `autocomplete="current-password"` field in a same-origin and in a cross-site frame; the parent has a label that repeats one value. No secret in the snapshot; the fields are listed. With `values: false` no frame value at all. | same-origin fields missing |
| `a frame that cannot be read is named` | Refused port, `/never`, a PDF, and three cross-site `/block` frames. Each line ends with its reason; the snapshot takes less than 3000 ms. | no note, about 4500 ms |
| `snapshot root takes an object locator and a ref inside a frame` | `root: { role: "list" }`; `root: { ref }` of an element in a same-origin frame; of a frame element inside a cross-site frame: the output is that subtree. `root: {}` gives the locator error. | TypeError, "not in the tree" |
| `frame numbers stay the same over scoped and new snapshots` | Two cross-site frames. Note the second ref; scoped snapshot of the second frame, then of a button (`interactive: true`), then full: same ref, and it still clicks. Remove the first frame and snapshot: the second keeps its number, the old first ref says `iframe that is gone`, a new frame gets a new number. | renumbered |
| `the hint of a shortened snapshot suggests only what is not in use` | Small `maxChars` / `maxNodes` with: nothing, `interactive`, `root`, both. | fails for three |

Extend `integration-test/tests/browser/automation/actions/frames.test.mjs`, test `the app window snapshot never holds a
tab's frames`: also expect no `frames-top-marker` and a `[content not shown:` on the webview's line.

New file `integration-test/tests/boards/automation/snapshot-frames.test.mjs`, fixture `automation/input-board`
(helpers of `background.test.mjs`): `a board snapshot reads its same-origin frame and names a sandboxed one`. With
`evaluate` add a `srcdoc` iframe (button, password field) and a `sandbox="allow-scripts"` iframe. The button is below the
first frame line and clicks by ref, the password is masked, the sandbox line ends with
`[content not shown: cross-origin frame]` and its button text is absent. Today: fails.

Run with `npm run test:ui -- --area browser/automation --test "frame"`, `--test "snapshot root"`, `--test "hint"` and
`--area boards/automation --test "board snapshot"`.

### Results (2026-12-26, dev, `--with virtual-desktop --desktop 2`)

Before the change all new tests failed for the expected reason: no content of same-process frames and no
indentation; no note on an unread frame or on the webview line; `f2-e13` renumbered to `f1-e13`; the old hint with
`interactive: true`; `root` test and board test never saw the frame content.

After the change:

| Run | Result |
|---|---|
| `browser/automation --test frame` (the new frame tests and `frames.test.mjs`) | 27 passed, 0 skipped |
| `browser/automation --test "snapshot root"` | 1 passed, 0 skipped |
| `browser/automation --test hint` | 1 passed, 0 skipped |
| `browser/automation --test values` (`snapshot-values.test.mjs` and the password test) | 5 passed, 0 skipped |
| `boards/automation --test "board snapshot"` | 1 passed, 0 skipped |

Two test timings were corrected on the way: the busy loop is started by the test after the other frames have loaded
(a refused loopback connection takes about 2 s on Windows, and three loops in one process blocked the next test), and
the board test waits until the sandboxed frame has left its first, empty document (`still loading` before that).

**A page without frames** (dev app, a page with a password-like field, a pointer element and landmarks; all calls of
one `snapshot()`):

| | Calls | Text (refs normalized) |
|---|---|---|
| Before | 12: `automation-begin`, `get-page-events`, `Runtime.evaluate`, `Accessibility.getFullAXTree`, `cdp-owned-frames`, `DOM.getDocument`, `CSS.enable`, `DOM.getNodesForSubtreeByStyle`, `DOM.pushNodesByBackendIdsToFrontend`, `DOM.describeNode` x2, `automation-end` | |
| After | 11: the same without `cdp-owned-frames` (the two password lookups now come before the pointer query) | identical |

An empty container (a landmark, `group`, `article`, `dialog`, ... without children) costs one `DOM.describeNode`.

Not covered by a test: the access rule in the search for a `root` ref (same `locate()` as the rendering; a board and
the app window have no refused same-process frame to take a ref from), and a same-process frame of another port in a
browser page. Not run on Linux.

## Concerns

1. **Refs that this task shows can miss silently.** In a cross-origin frame of the same process (another port or
   subdomain of one site), `click`, `hover`, `drag` and `pressKey` with `target` succeed and do nothing; the padding of a
   frame also shifts `boundingBox`. The epic sentence "so every ref action works without a new ref form" is true for
   same-origin frames only until US-2663. **Decision:** no coordinate change here; US-2663 must fix refs (not only
   `frame=` selectors) and add a test with a second port. Smallest change of the epic design: say this in the US-2663
   section. Measured hint for US-2663: `DOM.getContentQuads` of the element, in its own session, already gives the right
   point for same-origin and cross-origin same-process frames, border and padding included (one call, no hop by hop walk
   inside one session).
2. **A frame element with an author role** (`region`, `application`, …) is not recognized by its role (also today for
   cross-site frames). **Decision:** also ask `locate()` for a not ignored leaf node (no `childIds`) with a container role
   (`application`, `article`, `dialog`, `alertdialog`, `document`, `group`, a landmark role): such an empty container is rare,
   so an ordinary page still pays nothing, and `locate()` answers null for an element that is no frame. When it is one, its
   line gets the content like an `Iframe` line, also with `interactive: true`. `button` and `img` leaves are too common to ask;
   an iframe with such a role stays unread. Add one such frame to the first UI test.
3. **`embed` in a board or the app window** fails the parent check (`embed` has no `contentDocument`), so it is named as
   cross-origin. **Decision:** accept, it fails closed.
4. **The parent check runs in the page's main world**, so a page could fake `contentDocument`. It can only matter for a
   same-process cross-origin frame in a board, which the board CSP forbids. **Decision:** no isolated world.
5. **The app window keeps reading frames of other processes,** including a sandboxed child of a board that the board's own
   snapshot refuses. **Decision:** unchanged; the epic restricts only same-process frames for the app window.
6. **Larger output** on pages with same-process frames (ads, rich editors). `maxChars` and the hint work as before.
7. **Lazy `ownedFrames()`:** a page without frames no longer attaches to hidden frames during a snapshot. Response and
   navigation waits attach on their own.
8. **Shared files with US-2664:** `browser-automation-members.ts` and `automation.d.ts` may be edited by both. Edit only
   the lines named here.
9. **Found, not planned:** `waitForSelector({ ref })` and `waitFor({ selector: { ref } })` fail with a TypeError although
   the help says they take a ref. The new help text no longer promises it; a repair needs its own task.
10. **Bridge version:** no `window.persephone` change, no bump.

## Acceptance criteria

- [x] Same-process and cross-process frames, nested in any mix, are printed indented below their frame line.
- [x] A ref of a same-origin frame element clicks and types.
- [x] Passwords are masked in every frame; `values: false` leaves frame values out.
- [x] A frame that is not read says why on its line; frames that do not answer do not add up their limits.
- [x] A board enters only frames that its parent document can read; the app window never shows a tab's content.
- [x] Frame numbers stay the same over full and scoped snapshots; gone and unknown numbers have their own errors.
- [x] `root` takes every locator form and a ref inside any frame.
- [x] The hint suggests only what is not in use.
- [x] A page without frames gives the same text and no extra CDP call.
- [x] The new tests pass and failed before the change; `typecheck` and `lint` pass.

## Files changed

| File | Change |
|---|---|
| `src/ipc/browser-ipc.ts` | `CdpFrameAccess`, `CdpReadableFrames` |
| `src/main/cdp/cdp-service.ts` | `cdpOwnedFrames` answers the access rule |
| `src/renderer/automation/CdpSession.ts` | return type of `ownedFrames` |
| `src/renderer/automation/frame-documents.ts` | new: frame resolution and access |
| `src/renderer/automation/snapshot.ts` | frame reading and rendering, root, masking, pointers, hint |
| `doc/architecture/key-files/automation-mcp.md` | the new module |
| `src/renderer/automation/ref.ts` | stable frame numbers and their errors |
| `src/renderer/automation/AutomationSurface.ts` | `root` type |
| `src/renderer/api/types/automation.d.ts`, `window.d.ts`, `browser-editor.d.ts` | `root` type, comment |
| `src/renderer/scripting/ai-vision/browser-automation-members.ts` | help text |
| `assets/guides/agents/browser.md`, `browser-automation.md`, `assets/guides/whats-new.md` | frame and `root` facts |
| `doc/architecture/browser/automation.md` | Snapshots and refs |
| `integration-test/tests/browser/automation/observe/snapshot-frames.test.mjs` | new |
| `integration-test/tests/browser/automation/actions/frames.test.mjs` | app window assertion |
| `integration-test/tests/boards/automation/snapshot-frames.test.mjs` | new |

## Files that need no change

- `src/main/cdp/cdp-child-sessions.ts`, `cdp-waits.ts`: `ownedFrames()` stays as it is.
- `src/renderer/automation/page-events.ts`: passes `root` through.
- `src/renderer/automation/locator.ts`: `resolveElementLocator` is used as it is.
- `selector-execution.ts`, `page-scripts.ts`, `lost-click.ts`, `input-session.ts`: selectors and coordinates are
  US-2662 and US-2663.
- `BrowserTargetModel.ts`, `BoardTargetModel.ts`, `AppTargetModel.ts`, the editor facades.
