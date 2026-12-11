# US-2371: One record per board browser session; delete the window-owned session API

**Epic:** [EPIC-243](../../epics/EPIC-243.md) · **Finding:** BRT-4 ([03-board-runtime.md](../../reviews/refactoring-2026-12/03-board-runtime.md)) ·
**Decision:** D5 (delete the six window-owned endpoints) · **Roadmap:** item 3.1 of the
[2026-12 refactoring review](../../reviews/refactoring-review-2026-12.md) (§3.5) ·
**Guardrails:** 8 (a rule used twice gets a name: `isHttpUrl`, the off-host rule), 9 (extract on the second copy, n/a here),
11 (resources register with a declared scope: this task removes close-listener maps so US-2372 can register the one
remaining disposal with `BoardConnectionScope`) · **Run order:** first task of the epic. US-2372 runs next and makes browser
sessions register their disposal with a new `BoardConnectionScope`; this task does **not** design that part and leaves
`BoardBrowserSessions.closeAll` as it is. US-2373 owns the id renames (`BrowserSessionOwner.id` / `pageId`): do not touch them.

## Goal

A board browser session's facts live in one place (the `BrowserSessionService` record, dropped with it) instead of three maps
cleaned by `close` listeners, the six window-owned session endpoints that no code calls are deleted, and the two copies of
`isHttpUrl` and the off-host open rule is one named rule (`isUrlWithinSessionHosts`) applied at both sites.

## Background

### Current state (verified in code, 2026-12-11)

Three maps hold one board session's facts:

| Map | File | Holds | Cleaned by |
|-----|------|-------|-----------|
| `BrowserSessionService.records` | `src/main/browser-session/BrowserSessionService.ts` | state, owner, window, navigation lock, owner watch | `finish` / `discard` |
| `BoardBrowserSessions.tracked` | `src/main/board-host/BoardBrowserSessions.ts` | `{ boardRoot, declaration }`, read only by `recheck` | `onSessionEvent` on `close` |
| `BrowserSessionSiteScripts.readers` | `src/main/browser-session/BrowserSessionSiteScripts.ts` | `() => Promise<string>` script reader, read only by `browserSessionReadSiteScript` | its own `subscribe` on `close`, plus a `catch` in `attach` |

The six window-owned endpoints. `BrowserSessionsApi` (`src/ipc/contracts/browser-sessions.ts`) declares
`browserSessionOpen/Show/Hide/Close/OpenInBrowserTab/List`; `src/ipc/main/browser-session-handlers.ts` binds them with
`ownerOf(event)` (owner id `window:<webContentsId>`, `hostWebContentsId: event.sender.id`) and the policy `requireAppWindow`;
the renderer client `src/renderer/api/browser-sessions.ts` exposes `open/show/hide/close/openInBrowserTab/list`.

**No caller (grep over the whole repo, 2026-12-11).** Searched `src`, `assets`, `doc`, `scripts`, `test`/UI tests, `qa`,
`boards-assets`, `site` for the endpoint names and for `browserSessions.(open|show|hide|close|list|openInBrowserTab)(`:

- Callers of the renderer client in `src`: only `BrowserSessionsPopoverView.ts` (`browserSessions.user.close/hide/show`) and
  `api/browser-sessions/session-store.ts` (`onEvent`, `user.list`). Nothing calls `.open/.show/.hide/.close/.openInBrowserTab/.list`
  directly on the client.
- **Name collision to avoid.** The same names `browserSessionOpen/Show/Hide/Close/OpenInBrowserTab` also exist as **board-port**
  methods (`src/ipc/board-bridge/port-protocol.ts`, `src/main/board-host/rpc/browser-session.ts`, `src/board-shim/browser-session-api.ts`).
  Those are the board API transport and **must stay**. Only the IPC domain `BrowserSessionsApi` entries go.
- No doc, guide or test mentions the deleted IPC endpoints (see "Doc mentions" below).

**Not reachable from `window.persephone`.** Boards talk to main only through the board port (`mainPort.rpc(...)` in
`src/board-shim/browser-session-api.ts`); `api.*` (the Electron IPC client) is not exposed to the board frame. So no board-facing
contract changes and **`BOARD_BRIDGE_VERSION` does not bump** (`src/shared/board-bridge-version.ts` stays as is; guardrail 6 not triggered).

**The owner model.** `BrowserSessionOwner` (`src/shared/browser-session/browser-session-types.ts`): `id`, `label`, `boardRoot?`,
`hostWebContentsId?`, `pageId?`. After the window path is gone:

- `hostWebContentsId` is **still needed** and now always supplied: `BoardBrowserSessions.open` passes `entry.hostWebContents.id`, and the
  service uses it for the `owner-gone` close (`onWebContentsGone(host, ..., { events: ["destroyed", "render-process-gone"] })`).
  Only the optionality (and the `() => undefined` branch, and the `window:<id>` owner id) existed for the window path. It becomes required.
- `boardRoot?` is written by `BoardBrowserSessions.open` and **read by nobody** (the service never reads `owner.boardRoot`; `recheck`
  uses `tracked`). It is removed from the owner and moves to the record's opaque context (below).
- `id` and `pageId` stay exactly as they are (US-2373).

**Two off-host rules.** `BrowserSessionService.validateOpen` rejects `!options.visible && !isUrlWithinSessionHosts(url, hosts)`
with `off-hosts` (a visible open off the declared hosts is allowed). `parseBoardSessionOpenOptions` (`board-browser-session-api.ts`)
rejects any URL outside `declaration.hosts` with `off-hosts` and the message "The session URL is outside the declared hosts.",
regardless of `visible`. The only callers of `browserSessions.open` are the `ownerOf`-based `browserSessionOpen` (deleted here, no
caller) and `BoardBrowserSessions.open`, which always passes a URL the parser already checked against the same `declaration.hosts`.
So the looser service branch (visible + off-host) had no caller except the window path. **Decision (epic owner review): keep both
checks, tighten the service one.** The service is the generic owner of a window that can open hidden, so it keeps its own defence:
`validateOpen` rejects any open URL outside `options.hosts` (the `!options.visible &&` part is dropped), same code `off-hosts`,
same message. The board parser keeps its check and runs first, so board-visible error ordering is unchanged (`off-hosts` before the
fail-fast `readScript`). Both sites call the one named rule `isUrlWithinSessionHosts` (guardrail 8). No behaviour change: the only
remaining caller already passes on-host URLs. The navigation host rules (`BrowserSessionNavigationLock`, `hideRecord`) are a different rule.
`BrowserSessionNavigationLock` does **not** cover the initial load: it attaches when the guest registers (`subscribeAttachments`), possibly
after the first document started, and `blocked()` only applies while hidden, so the open-time check is the only guard on the initial URL.

**`isHttpUrl`.** `BrowserSessionService.ts` and `board-browser-session-api.ts` each have a private copy (identical).
`src/shared/browser-session/session-hosts.ts` does **not** have one yet: add it there (both importers already import from
this file or can). Other `isHttpUrl` copies exist (`src/main/routed-fetch-protocol.ts`, `src/renderer/content/link-utils.ts`,
`src/renderer/editors/board-info/BoardInfoEditorView.ts`); they are outside BRT-4 and not touched (`shared/` cannot import `main/`;
BRT-10 owns small board predicates).

### Design: one record per session (verified to work)

The service record carries two opaque, owner-supplied values set at `open`:

1. `readSiteScript?: () => Promise<string>`: the injection reader. `browserSessionReadSiteScript` asks the service
   (`browserSessions.readSiteScript(sessionId)`), which rejects `not-found` when the record has no reader. The reader is dropped with
   the record, so `BrowserSessionSiteScripts` (class, map, `close` subscription, `attach`'s cleanup `catch`) is deleted.
2. `context?: unknown`: an opaque value the owner reads back. The service never inspects it, so it does not learn about boards.
   `BoardBrowserSessions` stores a small `BoardSessionContext` class instance (`boardRoot`, `declaration`) and `recheck` reads it
   back through `browserSessions.listWithContext()` and filters with `instanceof BoardSessionContext` (no cast, no board type in the service).

Why not keep one board-side map: any board-side map must be cleaned by a close event (the thing this task removes) or leaks.
The record-carried approach has no listener, no cleanup path, and survives `finish`/`discard` for free.

`readScript` semantics are unchanged: the reader closure passed at open is `() => this.readScript(entry.root, id)`, which re-reads the
current grant, re-checks real-path containment and the 1 MiB cap, and logs to the board log on every injection. The fail-fast
`await this.readScript(entry.root, id)` before any window exists stays where it is.

The "attach" step (`requestPage(..., "browserSessionAttachScript", { hosts, name })`) moves inline into `BoardBrowserSessions.open`
(it is board-specific: the name is `${boardLabel} · ${id}`). The reader now exists from `open`, strictly earlier than before ("a reader
exists before the renderer can ask for it" still holds). If attach fails the session is closed as today, so the old
`readers.delete` in `attach`'s `catch` has nothing to do.

## Implementation plan

### 1. Delete the window-owned API

- [x] `src/ipc/contracts/browser-sessions.ts`: remove `browserSessionOpen`, `browserSessionShow`, `browserSessionHide`, `browserSessionClose`,
  `browserSessionOpenInBrowserTab`, `browserSessionList`. Drop the now-unused `BrowserSessionOpenOptions` import. Keep `browserSessionWindowReady`,
  the four `browserSessionUser*`, `browserSessionReadSiteScript`, `BrowserSessionsEvents`.
- [x] `src/ipc/main/browser-session-handlers.ts`: remove `ownerOf`, the six handlers and the six policy entries. Remove imports `app`,
  `IpcMainEvent`, `BrowserSessionOwner`, `browserSessionSiteScripts`. `browserSessionReadSiteScript` becomes `browserSessions.readSiteScript(id)`.
- [x] `src/renderer/api/browser-sessions.ts`: remove `open/show/hide/close/openInBrowserTab/list` and the `BrowserSessionOpenOptions` import. Keep `user` and `onEvent`.
  Update the one-line comment on `user` ("any session, not just this window's" -> "any session").
- [x] No other plumbing: `bindDomain<BrowserSessionsApi>` is typed against the interface (a leftover entry fails typecheck), `src/ipc/api-types.ts` only
  intersects the interface, and the renderer `api` is built from it. Grep `browserSessionUserList` confirms only these six files mention the domain.
- [x] Do **not** touch `src/ipc/board-bridge/port-protocol.ts`, `src/main/board-host/rpc/browser-session.ts`, `src/board-shim/browser-session-api.ts` (board transport).

### 2. Simplify the owner model

- [x] `src/shared/browser-session/browser-session-types.ts`: `BrowserSessionOwner` loses `boardRoot?`, and `hostWebContentsId` becomes required. `id`, `label`, `pageId` unchanged.

```ts
// before
export interface BrowserSessionOwner {
    id: string;
    label: string;
    boardRoot?: string;
    hostWebContentsId?: number;    // the renderer window hosting the owner's UI; session closes when it is gone
    pageId?: string;
}
// after
export interface BrowserSessionOwner {
    id: string;
    label: string;
    hostWebContentsId: number;     // the renderer window hosting the owner's UI; session closes when it is gone
    pageId?: string;
}
```

- [x] `BrowserSessionService.open`: always resolve the host; drop the "no host" branches.

```ts
// before
const host = owner.hostWebContentsId === undefined ? undefined : electronWebContents.fromId(owner.hostWebContentsId);
if (owner.hostWebContentsId !== undefined && (!host || host.isDestroyed())) { throw sessionError("not-found", "The owner window is gone."); }
...
stopOwnerWatch: host
    ? onWebContentsGone(host, () => { void this.finish(id, "owner-gone"); }, { events: ["destroyed", "render-process-gone"] })
    : () => undefined,
// after
const host = electronWebContents.fromId(owner.hostWebContentsId);
if (!host || host.isDestroyed()) throw sessionError("not-found", "The owner window is gone.");
...
stopOwnerWatch: onWebContentsGone(host, () => { void this.finish(id, "owner-gone"); }, { events: ["destroyed", "render-process-gone"] }),
```

### 3. One record per session

- [x] `BrowserSessionService.ts`: extend `SessionRecord` and `open`.

```ts
// before
interface SessionRecord { state; owner; window; lock; stopOwnerWatch; closing? }
async open(owner: BrowserSessionOwner, options: BrowserSessionOpenOptions): Promise<BrowserSessionState>

// after
/** Opaque, owner-supplied facts dropped with the record: the injection reader and a context the owner reads back. */
export interface BrowserSessionAttachment {
    readSiteScript?: () => Promise<string>;
    context?: unknown;
}
interface SessionRecord { ...; attachment: BrowserSessionAttachment }
async open(owner: BrowserSessionOwner, options: BrowserSessionOpenOptions, attachment: BrowserSessionAttachment = {}): Promise<BrowserSessionState>
// record literal gets `attachment`
```

  New accessors (used by the handler and by `recheck`):

```ts
/** The endpoint's answer; `not-found` for a session without a script. The reader runs on every call. */
readSiteScript(sessionId: string): Promise<string> {
    const reader = this.records.get(sessionId)?.attachment.readSiteScript;
    if (!reader) return Promise.reject(sessionError("not-found", "This browser session has no site script."));
    return reader();
}
/** Live (not closing) sessions with the owner's opaque context. */
listWithContext(): Array<{ state: BrowserSessionState; context: unknown }> {
    return [...this.records.values()].filter((r) => !r.closing).map((r) => ({ state: this.snapshot(r.state), context: r.attachment.context }));
}
```

  Keep the error code `not-found` and message text of the deleted `BrowserSessionSiteScripts.read` ("This browser session has no site script.").
  (`sessionError` is the service's `codedError` wrapper; same shape as the old `codedError("not-found", ...)`.) Semantics match the deleted `read` exactly: no `closing` check, one map lookup.
- [x] Delete `src/main/browser-session/BrowserSessionSiteScripts.ts`.
- [x] `src/main/board-host/BoardBrowserSessions.ts`:
  - Replace `TrackedSession` and `tracked` with a context class and delete the `close` branch in `onSessionEvent`.
  - `open` passes the reader and context to the service, then attaches inline.
  - `recheck` iterates `browserSessions.listWithContext()`.
  - Drop import `browserSessionSiteScripts`, `BrowserSessionOwner`'s `boardRoot`/`hostWebContentsId` literal keeps `hostWebContentsId`.

```ts
// before
interface TrackedSession { boardRoot: string; declaration: BoardBrowserSessionDeclaration }
private readonly tracked = new Map<string, TrackedSession>();
...
const owner: BrowserSessionOwner = { id: entry.boardId, label: boardLabel, boardRoot: entry.root, hostWebContentsId: entry.hostWebContents.id, pageId: entry.ownerId };
const state = await browserSessions.open(owner, { url, profile, hosts: declaration.hosts, visible, ...message });
this.tracked.set(state.id, { boardRoot: entry.root, declaration });
try {
    await browserSessionSiteScripts.attach(owner.id, state.id, `${boardLabel} · ${id}`, () => this.readScript(entry.root, id));
    if (!entry.isCurrent()) throw codedError("cancelled", "...");
} catch (error: unknown) { await browserSessions.close(owner.id, state.id).catch(ignoreError); throw error; }

// after
/** What `recheck` needs to compare a live session with the current grant; carried on the service record as its opaque context. */
class BoardSessionContext {
    constructor(readonly boardRoot: string, readonly declaration: BoardBrowserSessionDeclaration) {}
}
...
const owner: BrowserSessionOwner = { id: entry.boardId, label: boardLabel, hostWebContentsId: entry.hostWebContents.id, pageId: entry.ownerId };   // comment on pageId unchanged
const state = await browserSessions.open(owner, { url, profile, hosts: declaration.hosts, visible, ...message }, {
    readSiteScript: () => this.readScript(entry.root, id),
    context: new BoardSessionContext(entry.root, declaration),
});
try {
    await browserSessions.requestPage(owner.id, state.id, "browserSessionAttachScript", { hosts: declaration.hosts, name: `${boardLabel} · ${id}` });
    if (!entry.isCurrent()) throw codedError("cancelled", "...");
} catch ...   // unchanged
```

  `hosts` for the attach request: the old code read `browserSessions.get(ownerId, sessionId).hosts`, which is the copy of `declaration.hosts` passed to
  `open`; pass `declaration.hosts` (equal content). `recheck`:

```ts
// before
for (const state of browserSessions.list()) {
    const record = this.tracked.get(state.id);
    if (!record || !root.equals(record.boardRoot)) continue;
    const current = grant?.browserSession(record.declaration.id);
    if (current && sameDeclaration(current, record.declaration)) continue;
    await browserSessions.close(state.ownerId, state.id).catch(ignoreError);
}
// after
for (const { state, context } of browserSessions.listWithContext()) {
    if (!(context instanceof BoardSessionContext) || !root.equals(context.boardRoot)) continue;
    const current = grant?.browserSession(context.declaration.id);
    if (current && sameDeclaration(current, context.declaration)) continue;
    await browserSessions.close(state.ownerId, state.id).catch(ignoreError);
}
```

  `list(ownerId?)`: with the window `list` gone, the only no-argument consumer is `listAll` (user endpoint). Keep `list` as is (still used by `listAll`);
  do not refactor further. `closeAll` and the `onSessionEvent` forwarding stay untouched (US-2372).

### 4. One off-host rule (one named rule, two call sites)

- [x] `BrowserSessionService.validateOpen`: drop the `!options.visible &&` condition; the check stays and uses `isUrlWithinSessionHosts`.

```ts
// before
if (!options.visible && !isUrlWithinSessionHosts(options.url, options.hosts)) {
    throw sessionError("off-hosts", "The session URL is outside the declared hosts.");
}
// after
if (!isUrlWithinSessionHosts(options.url, options.hosts)) {
    throw sessionError("off-hosts", "The session URL is outside the declared hosts.");
}
```

- [x] `parseBoardSessionOpenOptions` is not edited (it keeps its `isUrlWithinSessionHosts` check, same code, message and order; it runs before the service). Board-visible behaviour and error codes are unchanged.

### 5. One `isHttpUrl`

- [x] `src/shared/browser-session/session-hosts.ts`: add the exported function (taken verbatim from the two copies).

```ts
/** http(s) only; the one scheme check for session URLs. */
export function isHttpUrl(url: string): boolean {
    try {
        const { protocol } = new URL(url);
        return protocol === "http:" || protocol === "https:";
    } catch { return false; }
}
```

- [x] `BrowserSessionService.ts`: delete the private `isHttpUrl`, import it from `../../shared/browser-session/session-hosts` (extend the existing import line).
- [x] `src/shared/board/board-browser-session-api.ts`: delete the private `isHttpUrl`, add `isHttpUrl` to the existing `session-hosts` import.

## Concerns / decisions

- **Why `context: unknown` and not a typed generic.** The service must not import board types (it would reintroduce a service-to-board dependency; the file currently has none).
  `instanceof` on a class private to `BoardBrowserSessions.ts` is a type-safe read-back without a cast. Alternative considered and rejected: one board-side map (needs close-event cleanup,
  exactly what BRT-4 removes).
- **No `BOARD_BRIDGE_VERSION` bump.** Nothing board-visible changes (see Background). State this in the commit/review notes.
- **Teardown order is unchanged.** `closeAll` still runs where it does today; US-2372 moves its registration. Do not change the `close` event emission order (`finish` deletes the record, then emits).
- **Event-before-attach timing.** The reader now exists from `open` instead of after `open`; the session renderer cannot read it before the attach request anyway, so no observable change.
- **Docs are not edited by this task** (the `/document` completion step owns it; see below).

## Doc mentions (for the later `/document` step)

- `doc/architecture/key-files.md` line ~38: the browser-session row lists `BoardBrowserSessions.ts`, `BrowserSessionService.ts`, `BrowserSessionWindow.ts`, `BrowserSessionNavigationLock.ts`. It has no row for `BrowserSessionSiteScripts.ts`, so only a note that the site-script reader and board context live on the service record may be added.
- `doc/architecture/folder-structure.md` line ~1300 (`BoardBrowserSessions.ts` comment): wording still accurate.
- `doc/epics/EPIC-221.md` (~l.146) and `doc/epics/completed.md` (~l.452) are historical; leave.
- No mention of the deleted IPC endpoints exists in `doc/`, `assets/guides/`, `assets/`, `qa/`, `scripts/` or any test. `assets/guides/` needs no change.

## Files Changed

| File | Change |
|------|--------|
| `src/ipc/contracts/browser-sessions.ts` | Remove 6 window-owned endpoints and the unused import |
| `src/ipc/main/browser-session-handlers.ts` | Remove `ownerOf`, 6 handlers, 6 policy entries, unused imports; read-script handler asks the service |
| `src/renderer/api/browser-sessions.ts` | Remove 6 client methods and unused import |
| `src/shared/browser-session/browser-session-types.ts` | `BrowserSessionOwner`: drop `boardRoot`, `hostWebContentsId` required |
| `src/shared/browser-session/session-hosts.ts` | Add exported `isHttpUrl` |
| `src/shared/board/board-browser-session-api.ts` | Use shared `isHttpUrl` |
| `src/main/browser-session/BrowserSessionService.ts` | Required host, `BrowserSessionAttachment` on the record, `readSiteScript`, `listWithContext`, off-host open check no longer visible-exempt, shared `isHttpUrl` |
| `src/main/browser-session/BrowserSessionSiteScripts.ts` | **Deleted** |
| `src/main/board-host/BoardBrowserSessions.ts` | `BoardSessionContext` replaces `tracked`, attach inline, `recheck` via `listWithContext`, no close-event cleanup |
| `doc/architecture/key-files.md` | (later `/document`) optional one-line note |

## Files that need NO change

- `src/main/board-host/rpc/browser-session.ts`, `src/ipc/board-bridge/port-protocol.ts`, `src/board-shim/browser-session-api.ts` (board transport; same-named methods, keep)
- `src/shared/board/board-browser-sessions.ts` (declaration type), `src/shared/board/board-grant.ts`
- `src/main/browser-session/BrowserSessionWindow.ts`, `BrowserSessionNavigationLock.ts` (use `browserSessionWindowReady`, which stays)
- `src/ipc/api-types.ts` (intersects the interface), `src/ipc/main/controller.ts`, `src/ipc/main/endpoint-registry.ts`, `src/main/ipc-sender-policies.ts`, `src/ipc/main/path-watch-handlers.ts`
- `src/main/board-bridge.ts`, `src/main/board-host/BoardBridgeConnection*.ts` (US-2372)
- `src/renderer/api/browser-sessions/session-store.ts`, `src/renderer/ui/tabs/BrowserSessionsPopoverView.ts`, `src/renderer/api/app-startup.ts`
- `src/shared/board-bridge-version.ts` (no bump), `assets/guides/*`, `assets/editor-types/*`
- `src/main/routed-fetch-protocol.ts`, `src/renderer/content/link-utils.ts`, `BoardInfoEditorView.ts` (other `isHttpUrl` copies, out of scope)

## Acceptance criteria

- [ ] `npm run typecheck` and `npm run lint` pass (including the strict-folder gate and import zones).
- [ ] Grep proves no remaining reference to `browserSessionOpen|Show|Hide|Close|OpenInBrowserTab|List` in `src/ipc/contracts`, `src/ipc/main`, `src/renderer`, and no `BrowserSessionSiteScripts`, `window:${`, or `tracked` map in `BoardBrowserSessions.ts`; the board-port methods of the same names are intact.
- [ ] Exactly one `isHttpUrl` in `session-hosts.ts` is used by the service and the board parser.
- [ ] Live check (dev Persephone, one thing at a time; use the Demo board or any board declaring `permissions.browserSessions`): the session opens (hidden), `show` makes the window visible, `hide` hides it, `close` closes it and the window is destroyed; the site script is injected on the declared host and `s.app` calls work.
- [ ] Reload the board tab: its session window closes. Close the board tab, and (if easy) move it to another window: sessions close as before.
- [ ] Narrow the board trust grant (revoke the session declaration): the open session closes (`recheck` path via `listWithContext`).
- [ ] Error codes unchanged: `open` with an off-host `url` reports `off-hosts` (from the parser; the service check is behind it); a missing script file reports `script-unavailable` before any window appears; an unknown id reports `not-declared`.
- [ ] The sessions popover (tab button) still lists, shows, hides and closes sessions (`browserSessionUser*`, `eBrowserSessionEvent`).
