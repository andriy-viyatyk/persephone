# US-2346: Board tree acceptance, owned-href, name and path rules in the registries; one owner-change tracker

**Epic:** [EPIC-239](../../epics/EPIC-239.md) · **Findings:** TREE-3, TREE-9 and the host half of TREE-2 (`joinBoardTreePath`),
from [02-tree-providers.md](../../reviews/refactoring-2026-12/02-tree-providers.md) · **Guardrails:** 2, 4, 5, 7, 8, 11

## Goal

Give each board-tree rule one owner: "which board owns this tree type" (`registry.ts`), "is this href owned by that
board" (`scheme-registry.ts`), and the credential, entry-name and path-join rules (`src/shared/board/board-tree-path.ts`,
used by the renderer and the module-service host). Replace the three owner-change trackers (ProxyTreeProvider,
BoardTreeWatches, ExplorerProviderRecovery) with one disposable `AcceptedTreeProviderTracker` that has one settle rule.
Pure refactor: error codes, host-accepted shapes and messages, and behaviour stay as they are.

## Background (verified against the current code)

EPIC-236 already rewired requests through `providerRequest` (`content/providers/provider-client.ts`) and
`ipc/provider-wire.ts`; `ProxyTreeProvider.request()` is the only request path now. The report's line numbers are stale;
the symbols below are current.

### Registry and scheme registry

- `src/renderer/content/registry.ts`
  - `acceptedBoardProviderOwner(type)`: owner root of the board that claimed the provider type (origin `"board"`).
  - `acceptedBoardTreeProviderForRoot(type, callerRoot): ProviderDeclaration | undefined`: trusted, `tree === true`,
    declared `boardRoot` and accepted owner both `BoardRoot`-equal to `callerRoot`. Used by
    `src/renderer/editors/explorer/board-tree-pages.ts` (host callers; moved there by US-2352; unchanged here) and `ExplorerProviderRecovery`.
  - `subscribeProviderAvailability(listener)`; `signalProviderAvailability()` (private) iterates a snapshot of listeners
    synchronously on every `registerProvider`, `unregisterBoardProviders`, `replaceProviderDeclarations`.
  - `whenProviderDeclarationsReady()`, `MissingProviderError` (`provider-missing`), `ProviderUnavailableError`
    (`provider-unavailable`).
- `src/renderer/content/scheme-registry.ts`: private `normalizeScheme` (trim, lowercase, strip trailing `:`),
  `schemeOf(value)`, `boardSchemeOwner(scheme)`, `isAcceptedBoardSchemeForRoot(value, boardRoot)` (owner check only: no
  "declared by this provider" check).
- A board refresh is **fully synchronous** from `unregisterBoardProviders()` through `commitProviderAxis(...)`
  (`src/renderer/api/boards/custom-editor-registry.ts` ~521-526: `unregisterBoardProviders`, `unregisterBoardSchemes`,
  `replaceProviderDeclarations`, commits). Availability is signalled at the start and again at the end of that
  block. A microtask queued from the first signal therefore runs after ownership is rebuilt.

### ProxyTreeProvider (`src/renderer/content/tree-providers/ProxyTreeProvider.ts`)

- Local `interface AcceptedProvider { boardRoot; schemes }`.
- `currentAcceptedProvider()`: re-derives the accepted rule (declaration trusted + `tree` + `boardRoot`, accepted owner
  `BoardRoot`-equals the declared root).
- `requireAcceptedProvider()`: `await whenProviderDeclarationsReady()`; no declaration / untrusted / no `boardRoot` ->
  `MissingProviderError(type, declaration)`; `tree !== true` -> `ProviderUnavailableError(type, declaration)`; not
  accepted -> `ProviderUnavailableError(type, declaration)`; stores `lastAcceptedRoot`.
- Accepted-root equality repeated: `list()` (after `request`, throws `ProviderUnavailableError(type, declaration)`),
  `rememberListedItems()` (throws `ProviderUnavailableError(type)` without declaration), `request()` (with declaration).
- `list()` validates each item with a **weak** inline check (`schemeOf`, private copy of `normalizeScheme` via
  `.trim().toLowerCase().replace(/:$/, "")`, `boardSchemeOwner`, owner equals) and throws
  `invalidProviderResult("treeList")` on the first bad item, **before** recording anything; it then records
  `hrefToPath` / `pathToHref` after sorting. `listTransferChildren()` uses `rememberListedItems()` ->
  `validateOwnedHref()` (strong: scheme declared + owner + `new URL` parses + no username/password + no `@` in the
  authority), validating and recording **interleaved** (a bad item N leaves items 1..N-1 recorded; no caller depends on
  it). `statTransferPath` and `resolveTransferHref` also call `validateOwnedHref(..., "treeStat")` on `stat.href`.
- `validateTransferName` (`!name || "." || ".." || /[\\/\0]/`), `joinItemPath` (empty category -> bare name;
  trailing `/` or `\` -> concat; else `category + "/" + name`), `pathInside`.
- `subscribeForOwnerChanges()`: `subscribeProviderAvailability` + `queueMicrotask`, compares `boardRoot` strings
  (`!==`) to `lastAcceptedRoot`; on change bumps `rootListSequence` and aborts in-flight list/stat requests.
- Constructor passes `BoardTreeWatches` three callbacks (`getAccepted`, `requireAccepted`, `subscribeAvailability`).
- Private `hrefKey(href)` returns the href unchanged (7 call sites).

### BoardTreeWatches (`.../board-tree-watches.ts`)

Own `lastOwner` string, own `subscribeAvailability(() => queueMicrotask(onAvailability))`; compares `owner === lastOwner`
(strings); on change bumps each intent generation, unsubscribes, and restarts the intent when an owner exists. `start()`
awaits `requireAccepted()` then re-checks `current.boardRoot !== accepted.boardRoot`.

### ExplorerProviderRecovery (`src/renderer/editors/explorer/ExplorerProviderRecovery.ts`)

Created by `ExplorerEditorModel.ensureTreeProvider()` after the provider (`state.tree` set), `setDescriptor(descriptor)`
after. `onRegistryChange` = `bindCurrentBoard()` (rebinds `moduleServiceStatus` and `subscribeModuleServiceTreeAvailability`
for the declared root, only when `acceptedBoardTreeProviderForRoot(type, root)`) + `scheduleRefresh()`.
`scheduleRefresh` coalesces and runs `refresh()` after **two nested microtasks**. `isCurrentAcceptedBoard` is the third
spelling of the accepted rule. `refresh` rebuilds the tree (`buildTree()` -> `provider.list`).

**Why two microtasks (finding):** not because ownership needs more time (one microtask already sees the final state; see
above). The refresh runs `provider.list()`, which creates a request. `ProxyTreeProvider`'s owner listener aborts every
in-flight request on an owner change. If the Explorer refresh microtask ran *before* the Proxy's owner microtask, the
fresh request would be aborted by the late owner handling. Microtasks run in queue order, queue order follows listener
subscription order, and the Proxy is created before the Recovery only on first creation (when the descriptor changes,
`ensureTreeProvider` makes a new Proxy that subscribes *after* the existing Recovery). The second microtask is a
hand-built "run after the other listeners" ordering. The tracker replaces it with an explicit phase order.

### Host (`src/module-service-host/tree-provider-dispatch.ts`)

`copyTreeItems`: name rule inline (`length` 1..255, not `.`/`..`, no `[\\/\0]`), `expectedPath` =
`requestedPath === "/" ? "/" + name : requestedPath + "/" + name`, then an inline URL parse + credential check
(+ `/^[a-z][a-z\d+.-]*:/i` + duplicate `URL.href` key). `copyTreeStat` -> `validTreeHref` repeats the same credential
check. The host already imports `isValidBoardTreePath` from `../shared/board/board-tree-path`, so importing more from
`src/shared` is allowed (eslint: `module-service-host` is not zoned away from shared; `sharedBoundary` only restricts
`src/shared` imports *out*).

### `src/shared/board/board-tree-path.ts` today

Only `MAX_BOARD_TREE_PATH_LENGTH` and `isValidBoardTreePath` (absolute POSIX path, no `\`, no NUL, no empty/`.`/`..`
segment, root `/` valid).

### Name rule: three copies

`ProxyTreeProvider.validateTransferName`, `FileTreeProvider.validateTransferName` (same first line, then Windows-only
rules for `isWindows`), host `copyTreeItems` (same chars rule + 1..255 length). Common rule: non-empty, not `.` / `..`,
none of `\`, `/`, NUL.

### Path join: differences between the two spellings

| Input | host `expectedPath` | `ProxyTreeProvider.joinItemPath` |
|---|---|---|
| folder `/`, name `a` | `/a` | `/a` |
| folder `/x`, name `a` | `/x/a` | `/x/a` |
| folder `/x/` (invalid board path) | `/x//a` | `/x/a` |
| folder `""` | n/a (host paths are validated) | `a` |
| folder with `\` | n/a (invalid) | treats a trailing `\` as a separator |

For every **valid** board tree path (`isValidBoardTreePath`: starts with `/`, no `\`, no trailing `/` except root) they
agree. Both callers only ever hold validated paths (`validateRootPath` in the constructor; listed item paths come back
from the host, which validates them). The empty-folder and backslash branches of `joinItemPath` are dead for board
paths. **Decision:** the shared function is "append with exactly one `/`" (`folder.endsWith("/") ? folder + name :
folder + "/" + name`), which equals the host rule for valid paths and the renderer rule for `/`-terminated and plain
folders. It does not carry the empty-folder / backslash branches. `getCategorySegments` keeps its own
`/[\\/]/` split (display logic, US-2349 territory) but its `reduce` call switches to the shared join.

## Decisions

1. **`acceptedBoardTreeProvider(type)` is built on `acceptedBoardTreeProviderForRoot`:** read
   `providerDeclarationFor(type)?.boardRoot`; if present, call `acceptedBoardTreeProviderForRoot(type, thatRoot)`; on a
   hit return `{ boardRoot: declaration.boardRoot, schemes: declaration.schemes }`. Same conditions as the current
   `currentAcceptedProvider` (trusted, `tree === true`, declared root equals accepted owner). One exported type
   `AcceptedBoardTreeProvider` in `registry.ts` replaces the three local interfaces (`ProxyTreeProvider.AcceptedProvider`,
   `BoardTreeWatches.AcceptedProvider`).
2. **`isOwnedBoardHref` is scheme-and-owner only** (declared by this provider's `schemes` + owned by this board). The
   credential rule is a separate shared rule (`isCredentialFreeHref`); `ProxyTreeProvider` composes both in one private
   `assertOwnedHref`. Reason: the credential rule is URL syntax, not scheme ownership, and the host needs it without the
   renderer-only registry.
3. **Single settle rule: one microtask, with explicit phase order.** One microtask is enough (ownership is rebuilt
   synchronously in one block, see Background). The tracker module owns one registry subscription (alive while any
   tracker or settle listener exists) and, per signal, queues one coalesced microtask that runs **phase 1: every tracker
   re-reads its owner and fires `onOwnerChanged`; phase 2: the module-level settle listeners
   (`onAcceptedTreeOwnersSettled`)**. Consumers that must run after owner handling (the Explorer refresh) subscribe to
   that listener once. This replaces the double-microtask ordering hack with a guarantee that no
   longer depends on subscription order.
4. **Owner state has one writer.** `require()` no longer updates the "last owner" (the Proxy's `lastAcceptedRoot` was
   also written from `requireAcceptedProvider`). Only the settle phase updates it. A `require()` that observes a new
   owner before the microtask would otherwise swallow the change and skip aborting requests of the old owner.
5. **`BoardRoot` comparison everywhere** (`BoardRoot.tryFrom(a)?.equals(b)`), replacing string `!==`/`===`. Roots that
   differ only in case/separators on Windows are the same board; the old string compare could treat them as a change.
6. **The stale-owner guard after a request is one tracker method**, `assertCurrent(accepted)`, throwing
   `ProviderUnavailableError(type, providerDeclarationFor(type))`. `rememberListedItems` used to throw without the
   declaration; the code and class are the same, only the message gains the board label. Accepted.
7. **`list()` and `listTransferChildren()` share `recordListedItems(accepted, items, operation)`**: validate **every**
   item first (owned href + credential-free, otherwise `invalidProviderResult(operation)`), then record. This keeps the
   "reject the whole result, record nothing" semantics of `list()` and fixes the partial recording in
   `rememberListedItems`. `list()` now also rejects credentials (the host already rejects them; no observable change for
   valid boards).
8. **Recovery keeps refreshing on every registry settle** (not only on owner change) so a board reload that keeps the same
   owner still refreshes the Explorer. Status/tree-availability triggers keep going through `scheduleRefresh`
   (one microtask, coalesced; they have no ordering dependency on the Proxy).
9. **`hrefKey` stays** in `ProxyTreeProvider`: it is the identity function used at 7 sites and US-2349 decides the
   identity shape; touching it here would conflict. Not trivial to remove without changing that task's input.
10. **Host keeps its extra rules locally:** name length 1..255 and `MAX_TREE_HREF_LENGTH` stay in
    `tree-provider-dispatch.ts` (a host limit, not a rule the renderer shares). `FileTreeProvider` keeps its Windows
    rules on top of `isValidTreeEntryName`.
11. **No `window.persephone` change, no `BOARD_BRIDGE_VERSION` bump.** Error codes (`provider-invalid-result`,
    `provider-missing`, `provider-unavailable`) and the host's result shapes and failure messages are unchanged.
12. **Strict folders:** `src/shared`, `src/renderer/content`, `src/renderer/api`, `src/module-service-host` are in
    `scripts/typecheck-strict.mjs`; `src/renderer/editors` is not, but write the Recovery edit strict-clean anyway.
    `npm run typecheck` must pass with no `!` assertions (the Recovery `root` narrowing uses a local const).

## Implementation plan

Owners and reuse: `acceptedBoardTreeProvider` (registry.ts) reuses `acceptedBoardTreeProviderForRoot`;
`isOwnedBoardHref` (scheme-registry.ts) reuses `normalizeScheme`, `schemeOf`, `boardSchemeOwner`;
`isCredentialFreeHref`, `isValidTreeEntryName`, `joinBoardTreePath` (shared/board/board-tree-path.ts) are the single
copies, importing nothing from the renderer; the tracker (new file) reuses `acceptedBoardTreeProvider`,
`whenProviderDeclarationsReady`, `subscribeProviderAvailability`, `Emitter` (`core/state/events.ts`),
`DisposableStore` (`core/utils/DisposableStore.ts`), `BoardRoot`.

### Step 1 - shared rules: `src/shared/board/board-tree-path.ts`

- [x] Append (the file keeps its header comment; add to it that these are the board tree path, name and href rules shared
  by the renderer and the module-service host):

```ts
/** A tree entry name: non-empty, not "." or "..", none of `\`, `/`, NUL. Hosts add their own limits on top. */
export function isValidTreeEntryName(name: unknown): name is string {
    return typeof name === "string" && name.length > 0 && name !== "." && name !== ".." && !/[\\/\0]/.test(name);
}

/** Append `name` to a board tree folder path with exactly one "/" separator (`"/"` and `"/a"` are both valid folders). */
export function joinBoardTreePath(folder: string, name: string): string {
    return folder.endsWith("/") ? `${folder}${name}` : `${folder}/${name}`;
}

const HREF_SCHEME = /^[a-z][a-z\d+.-]*:/i;
const HREF_AUTHORITY = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i;

/** The parsed href when it has a scheme and carries no credentials (no username, password or "@" in the authority). */
export function parseCredentialFreeHref(href: string): URL | undefined {
    if (!HREF_SCHEME.test(href)) return undefined;
    let parsed: URL;
    try { parsed = new URL(href); } catch { return undefined; }
    if (parsed.username || parsed.password || HREF_AUTHORITY.exec(href)?.[1]?.includes("@")) return undefined;
    return parsed;
}

export function isCredentialFreeHref(href: string): boolean {
    return parseCredentialFreeHref(href) !== undefined;
}
```

### Step 2 - host: `src/module-service-host/tree-provider-dispatch.ts`

- [x] Import `isCredentialFreeHref`, `isValidTreeEntryName`, `joinBoardTreePath`, `parseCredentialFreeHref` next to the
  existing `isValidBoardTreePath` import.
- [x] `copyTreeItems` (also fix the stray extra indent on `const hrefs`):

```ts
// before
|| item.name === "." || item.name === ".." || /[\\/\0]/.test(item.name)
...
const expectedPath = requestedPath === "/" ? `/${item.name}` : `${requestedPath}/${item.name}`;
...
let href: URL;
try { href = new URL(item.href); }
catch { return undefined; }
const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(item.href)?.[1];
if (!/^[a-z][a-z\d+.-]*:/i.test(item.href)
    || href.username || href.password || authority?.includes("@") || hrefs.has(href.href)) return undefined;
// after (name: keep `typeof`/length 1..255, replace the char/dot checks)
|| !isValidTreeEntryName(item.name) || item.name.length > 255
...
const expectedPath = joinBoardTreePath(requestedPath, item.name);
...
const href = parseCredentialFreeHref(item.href);
if (!href || hrefs.has(href.href)) return undefined;
```

  Keep the order of checks that can short-circuit on a non-record (`isRecord(item)`, `typeof item.name === "string"`
  first); `isValidTreeEntryName(item.name)` is a type guard, so `item.name.length` stays type-safe after it.
- [x] `validTreeHref` -> `value.length > 0 && value.length <= MAX_TREE_HREF_LENGTH && isCredentialFreeHref(value)`.
- [x] Verify the host's failure messages are untouched (`resultFailure("list() returned malformed or oversized items.")`
  etc.): nothing in this step changes them.

### Step 3 - registries

- [x] `src/renderer/content/registry.ts`, below `acceptedBoardTreeProviderForRoot`:

```ts
export interface AcceptedBoardTreeProvider {
    readonly boardRoot: string;
    readonly schemes: readonly string[];
}

/** The board that currently owns tree provider `type` (trusted, tree-capable, accepted owner), or undefined. */
export function acceptedBoardTreeProvider(type: string): AcceptedBoardTreeProvider | undefined {
    const boardRoot = providerDeclarations.get(type)?.boardRoot;
    const declaration = boardRoot ? acceptedBoardTreeProviderForRoot(type, boardRoot) : undefined;
    return declaration?.boardRoot ? { boardRoot: declaration.boardRoot, schemes: declaration.schemes } : undefined;
}
```

- [x] `src/renderer/content/scheme-registry.ts`, beside `isAcceptedBoardSchemeForRoot`:

```ts
/** Whether `href` uses a scheme that `declaredSchemes` lists and that `boardRoot` currently owns. */
export function isOwnedBoardHref(href: string, boardRoot: string, declaredSchemes: readonly string[]): boolean {
    const scheme = schemeOf(href);
    return scheme !== undefined
        && declaredSchemes.some((declared) => normalizeScheme(declared) === scheme)
        && BoardRoot.tryFrom(boardSchemeOwner(scheme))?.equals(boardRoot) === true;
}
```

### Step 4 - the tracker: `src/renderer/content/tree-providers/accepted-tree-provider-tracker.ts` (new)

- [x] Create the class and the module-level settle scheduler:

```ts
import { BoardRoot } from "../../../shared/board/board-root";
import { Emitter } from "../../core/state/events";
import {
    acceptedBoardTreeProvider, MissingProviderError, ProviderUnavailableError, providerDeclarationFor,
    subscribeProviderAvailability, whenProviderDeclarationsReady, type AcceptedBoardTreeProvider,
} from "../registry";

export interface OwnerChange {
    readonly current: AcceptedBoardTreeProvider | undefined;
    readonly previous: AcceptedBoardTreeProvider | undefined;
}

/** Board refresh rebuilds ownership synchronously, so one microtask after the first availability signal sees the
 *  final owner. Phase 1 (every tracker's owner compare and `onOwnerChanged`) always completes before phase 2
 *  (the module-level settle listeners). The single registry subscription lives while any tracker or settle
 *  listener exists. */
const live = new Set<AcceptedTreeProviderTracker>();
const settleListeners = new Set<() => void>();
let stopRegistry: (() => void) | undefined;
let settleQueued = false;

function queueSettle(): void {
    if (settleQueued) return;
    settleQueued = true;
    queueMicrotask(runSettle);
}

function retainRegistry(): void {
    stopRegistry ??= subscribeProviderAvailability(queueSettle);
}

function releaseRegistry(): void {
    if (live.size > 0 || settleListeners.size > 0) return;
    stopRegistry?.();
    stopRegistry = undefined;
}

function runSettle(): void {
    settleQueued = false;
    for (const tracker of [...live]) tracker.settleOwner();
    for (const listener of [...settleListeners]) {
        try { listener(); } catch (error) { setTimeout(() => { throw error; }, 0); }
    }
}

/** Runs once per board-registry refresh, after every tracker has decided whether its owner changed. */
export function onAcceptedTreeOwnersSettled(listener: () => void): () => void {
    settleListeners.add(listener);
    retainRegistry();
    return () => {
        if (settleListeners.delete(listener)) releaseRegistry();
    };
}

function sameOwner(a: AcceptedBoardTreeProvider | undefined, b: AcceptedBoardTreeProvider | undefined): boolean {
    if (!a || !b) return a === b;
    return BoardRoot.tryFrom(a.boardRoot)?.equals(b.boardRoot) === true;
}

export class AcceptedTreeProviderTracker {
    private previous: AcceptedBoardTreeProvider | undefined;
    private readonly ownerChanged = new Emitter<OwnerChange>();
    private disposed = false;

    constructor(readonly type: string) {
        this.previous = acceptedBoardTreeProvider(type);
        live.add(this);
        retainRegistry();
    }

    get current(): AcceptedBoardTreeProvider | undefined { return acceptedBoardTreeProvider(this.type); }
    readonly onOwnerChanged = this.ownerChanged.event;

    isCurrent(root: string | BoardRoot): boolean {
        const current = this.current;
        return current !== undefined && BoardRoot.tryFrom(current.boardRoot)?.equals(root) === true;
    }

    /** Throws the same ProviderUnavailableError a request raises when the owner moved while it was in flight. */
    assertCurrent(accepted: AcceptedBoardTreeProvider): void {
        if (!this.isCurrent(accepted.boardRoot)) {
            throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
        }
    }

    /** Waits for declarations, then returns the accepted owner or throws exactly what requireAcceptedProvider threw. */
    async require(): Promise<AcceptedBoardTreeProvider> {
        await whenProviderDeclarationsReady();
        const declaration = providerDeclarationFor(this.type);
        if (!declaration || !declaration.trusted || !declaration.boardRoot) throw new MissingProviderError(this.type, declaration);
        if (declaration.tree !== true) throw new ProviderUnavailableError(this.type, declaration);
        const accepted = this.current;
        if (!accepted) throw new ProviderUnavailableError(this.type, declaration);
        return accepted;
    }

    /** @internal Phase 1 of the module-level settle; the only writer of `previous`. */
    settleOwner(): void {
        if (this.disposed) return;
        const current = this.current;
        const previous = this.previous;
        if (sameOwner(previous, current)) return;
        this.previous = current;
        this.ownerChanged.fire({ current, previous });
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        live.delete(this);
        this.ownerChanged.dispose();
        releaseRegistry();
    }
}
```

  Implementation notes: a listener that throws is isolated by `Emitter.fire` (rethrown on a timer) and by the `try` in
  `runSettle`. A tracker disposed between signal and microtask is skipped (`disposed` guard; also removed from `live`).
  `live` and `settleListeners` are snapshotted, so a tracker or listener added from inside a listener first runs on the
  next signal; a new tracker's `previous` is read at construction, so it misses nothing.
  API check: `Emitter` in `src/renderer/core/state/events.ts` has `event` (subscribe, returns an unsubscribe function),
  `fire(event)` and `dispose()`; `src/renderer/content` may import `src/renderer/core` (the `contentZones` in
  `eslint.config.mjs` forbid only `components/`, `scripting/` and most of `editors/`; `core/` is unrestricted for content).

### Step 5 - `ProxyTreeProvider`

File: `src/renderer/content/tree-providers/ProxyTreeProvider.ts`.

- [x] Imports: drop `acceptedBoardProviderOwner`, `MissingProviderError`, `providerDeclarationFor` stays (used for
  `displayName` and errors), `subscribeProviderAvailability`, `whenProviderDeclarationsReady`, `boardSchemeOwner`,
  `schemeOf`; add `isOwnedBoardHref`, `AcceptedTreeProviderTracker`, `type AcceptedBoardTreeProvider`,
  `joinBoardTreePath`, `isValidTreeEntryName`, `isCredentialFreeHref`, `DisposableStore`. Delete the local
  `AcceptedProvider` interface (use `AcceptedBoardTreeProvider`).
- [x] Fields/constructor:

  Before: fields `lastAcceptedRoot`, `unsubscribeAvailability`, and `folderWatches` built from three callbacks. After
  (`DisposableStore.add(disposable: (() => void) | IDisposable): Cleanup` accepts a function or an object with
  `dispose()`, so the tracker, the watches and the unsubscribe function can all be added directly):

```ts
private readonly lifetime = new DisposableStore();
private readonly tracker: AcceptedTreeProviderTracker;
private readonly folderWatches: BoardTreeWatches;
...
// in the constructor, replacing lastAcceptedRoot / subscribeForOwnerChanges / the old BoardTreeWatches call
this.tracker = new AcceptedTreeProviderTracker(type);
this.lifetime.add(this.tracker);
this.lifetime.add(this.tracker.onOwnerChanged(() => this.abortInFlight()));
this.folderWatches = new BoardTreeWatches(type, config as Record<string, unknown>, this.tracker);
this.lifetime.add(this.folderWatches);
```

  where `abortInFlight()` is the old listener body: `if (this.disposed) return; this.rootListSequence++; for (const r of
  this.requests) r.abort();`.
- [x] Replace `currentAcceptedProvider()` with `this.tracker.current` at every site (`transfer.createClipboardSource`,
  `displayName`, `writable`, `describeRoot`, `hasCapability`) and delete the method. Replace `requireAcceptedProvider()`
  with `this.tracker.require()` at every site (`transfer.assertAvailable`, `list`, `listTransferChildren`,
  `statTransferPath`, `resolveTransferHref`, `stat`, `runWrite`, `deleteByHref`) and delete the method. Delete
  `lastAcceptedRoot`, `subscribeForOwnerChanges`, `unsubscribeAvailability`.
- [x] Stale-owner guards: in `list()`, `request()`, `rememberListedItems` replace the repeated check with
  `this.tracker.assertCurrent(accepted)`:

```ts
// before (list)
const active = this.currentAcceptedProvider();
if (!active || !BoardRoot.tryFrom(active.boardRoot)?.equals(accepted.boardRoot)) {
    throw new ProviderUnavailableError(this.type, providerDeclarationFor(this.type));
}
// after
this.tracker.assertCurrent(accepted);
```

  In `list()` the following loop used `active.schemes`; `accepted.schemes` is the same declaration snapshot (same root);
  `recordListedItems` receives `accepted`.
- [x] One recorder, replacing `rememberListedItems`, `validateOwnedHref` (keep its stat use via `assertOwnedHref`) and the
  weak loop in `list()`:

```ts
private assertOwnedHref(accepted: AcceptedBoardTreeProvider, href: string, operation: TreeProviderOperation): void {
    if (!isOwnedBoardHref(href, accepted.boardRoot, accepted.schemes) || !isCredentialFreeHref(href)) {
        throw invalidProviderResult(operation);
    }
}

/** Rejects the whole result when any item is not an owned, credential-free href; records nothing in that case. */
private recordListedItems(accepted: AcceptedBoardTreeProvider, items: readonly ProviderTreeItem[]): void {
    this.tracker.assertCurrent(accepted);
    for (const item of items) this.assertOwnedHref(accepted, item.href, "treeList");
    for (const item of items) {
        this.hrefToPath.set(hrefKey(item.href), item.path);
        this.pathToHref.set(item.path, item.href);
    }
}
```

  `list()`: replace the validation loop with `this.recordListedItems(accepted, result.items);` (position unchanged,
  before `recordRootReadOnly`) and delete the recording loop near the end. `listTransferChildren()`: replace
  `this.rememberListedItems(accepted, result.items)` with `this.recordListedItems(accepted, result.items)`.
  `statTransferPath` / `resolveTransferHref`: `this.assertOwnedHref(accepted, result.stat.href, "treeStat")`.
- [x] Name and path: `validateTransferName` -> `if (!isValidTreeEntryName(name)) throw new Error(\`Invalid board target name: ${name}\`);`
  (message unchanged). Delete `joinItemPath`; its 3 uses (`transfer.joinChild`, `getNavigationUrl`,
  `getCategorySegments` reduce) call `joinBoardTreePath`. `getNavigationUrl` already guards the root case; its `item.category`
  is a listed path, never empty.
- [x] `dispose()`: keep the clears; replace `this.unsubscribeAvailability(); this.folderWatches.dispose();` with
  `this.lifetime.dispose();` (releases the owner listener, the watches and the tracker). `disposed` guard stays first.
- [x] Keep `hrefKey` and `pathInside` unchanged (Decision 9; `pathInside` is TREE-2's containment item).

### Step 6 - `BoardTreeWatches`

File: `src/renderer/content/tree-providers/board-tree-watches.ts`.

- [x] Constructor `(type, config, tracker: AcceptedTreeProviderTracker)`; remove the local `AcceptedProvider`, `lastOwner`,
  `unsubscribeAvailability`, `onAvailability`. Subscribe once:

```ts
private readonly unsubscribeOwner: () => void;
...
this.unsubscribeOwner = tracker.onOwnerChanged(({ current }) => this.restartIntents(current !== undefined));
```

- [x] `restartIntents(hasOwner)` = the old `onAvailability` loop (bump generation, `unsubscribe?.()`, clear, `void
  this.start(...)` when `hasOwner`), guarded by `this.disposed`.
- [x] `start()`: `const accepted = await this.tracker.require();` then the stale check
  `if (!this.tracker.isCurrent(accepted.boardRoot)) return;` (replaces `getAccepted()` + string compare); the subscription
  uses `accepted.boardRoot`. `dispose()` calls `this.unsubscribeOwner()` (it does **not** dispose the tracker; the Proxy owns it).

### Step 7 - `ExplorerProviderRecovery`

File: `src/renderer/editors/explorer/ExplorerProviderRecovery.ts`.

- **Decision (no per-type tracker in the Recovery):** the Recovery subscribes once, in its constructor, to the
  module-level `onAcceptedTreeOwnersSettled`. This keeps today's behaviour exactly: it refreshes after **every** registry
  signal, including when `descriptor` is undefined or between descriptor changes. What `refresh` does with no descriptor:
  the callback `ExplorerEditorModel.ensureTreeProvider` passes (`ExplorerEditorModel.ts` ~line 133) returns early without a
  `treeProvider` or `state.tree`, so a descriptor-less refresh is a no-op today and stays one. The "is this the accepted
  board" question uses the registry function `acceptedBoardTreeProvider(type)` with a `BoardRoot` comparison; no tracker is
  held, so there is no lifetime reset on descriptor change.
- [x] Imports: remove `acceptedBoardTreeProviderForRoot`, `providerDeclarationFor`, `subscribeProviderAvailability`; add
  `acceptedBoardTreeProvider` (from `../../content/registry`) and `onAcceptedTreeOwnersSettled` (from
  `../../content/tree-providers/accepted-tree-provider-tracker`).
- [x] Constructor and registry handler:

```ts
// before
this.unsubscribeRegistry = subscribeProviderAvailability(this.onRegistryChange);
private readonly onRegistryChange = (): void => { if (this.disposed) return; this.bindCurrentBoard(); this.scheduleRefresh(); };
// after: same handler body, now run once ownership has settled (after every tracker's owner phase)
this.unsubscribeRegistry = onAcceptedTreeOwnersSettled(this.onOwnersSettled);
private readonly onOwnersSettled = (): void => { if (this.disposed) return; this.bindCurrentBoard(); this.scheduleRefresh(); };
```

  Binding now happens once after the final state instead of after each of the several synchronous signals of a board
  refresh (the last one used to win anyway). `setDescriptor` still calls `bindCurrentBoard()` synchronously.
- [x] `bindCurrentBoard()` and the current-board check:

```ts
// before
const declaration = providerDeclarationFor(descriptor.type);
const root = BoardRoot.tryFrom(declaration?.boardRoot);
if (!root || !acceptedBoardTreeProviderForRoot(descriptor.type, root.path)) return;
...
private isCurrentAcceptedBoard(type: string, root: BoardRoot): boolean {
    const current = providerDeclarationFor(type)?.boardRoot;
    return BoardRoot.tryFrom(current)?.equals(root) === true
        && acceptedBoardTreeProviderForRoot(type, root.path) !== undefined;
}
// after
const root = BoardRoot.tryFrom(acceptedBoardTreeProvider(descriptor.type)?.boardRoot);
if (!root) return;
...
private isCurrentAcceptedBoard(type: string, root: BoardRoot): boolean {
    return BoardRoot.tryFrom(acceptedBoardTreeProvider(type)?.boardRoot)?.equals(root) === true;
}
```
- [x] `scheduleRefresh`: one microtask, coalesced:

```ts
private readonly scheduleRefresh = (): void => {
    if (this.queued || this.disposed) return;
    this.queued = true;
    queueMicrotask(() => { this.queued = false; if (!this.disposed) this.refresh(); });
};
```

  Why this is safe: the registry-driven call now runs in the settle phase, after every tracker's owner phase (so the
  Proxy has already aborted stale requests and bumped `rootListSequence`); status and availability triggers never raced
  the Proxy's owner handling. Update the class doc comment ("Coalesces ... until board ownership settles"). The
  field name `unsubscribeRegistry` stays.
- [x] `ExplorerEditorModel.ts` needs no change (constructor and `setDescriptor`/`dispose` calls are the same).

### Step 8 - registry exports and docs touch-points

- [x] Nothing else imports the removed `ProxyTreeProvider` helpers (checked: the class is only constructed in
  `tree-provider-factory.ts`). `src/renderer/editors/explorer/board-tree-pages.ts` (moved there by US-2352, already
  implemented) keeps using `acceptedBoardTreeProviderForRoot` (host-supplied `callerRoot`); do not touch it.
- [x] `FileTreeProvider.validateTransferName`: replace the first `if` with `if (!isValidTreeEntryName(name))` (same
  message), keep the Windows block. This is a content-folder consumer of the shared rule (import
  `../../../shared/board/board-tree-path`).
- [x] Doc pointers for `/document` later: `doc/architecture/key-files.md` (tracker, `acceptedBoardTreeProvider`,
  `isOwnedBoardHref`, shared tree-path rules) and the content-pipeline doc section on board tree providers.

## Concerns (resolved)

- **Does one microtask break "restore after window ready" (EPIC-220)?** No. After window ready,
  `replaceProviderDeclarations` signals; the tracker settles once, owner `undefined -> root`, and the settle listener rebinds and
  refreshes. The refresh now also runs after the Proxy's owner handling by phase order, which the double microtask only
  approximated.
- **Recovery refreshing on every registry signal** (including non-board tree types such as archive): unchanged on purpose
  (Decision 8); narrowing it is a separate behaviour change.
- **`require()` no longer updates the last owner** (Decision 4). The only visible effect: the Proxy aborts requests on a
  genuine owner change even if a `require()` ran in the same turn, which is the intended behaviour.
- **BoardRoot equals vs string compare:** only strengthens (case/separator-insensitive on Windows). Declarations and owner
  both come from the same refresh, so they already used the same string in practice.
- **US-2347 (BUG-18) builds on this:** the folder-page watch can use the same `AcceptedTreeProviderTracker` or the
  Proxy's `BoardTreeWatches`; nothing here blocks it.
- **Weak vs strong `list()` check:** raising `list()` to the strong check cannot break a conforming board (the host
  already rejects credentials and non-URL hrefs before the renderer sees them).

## Acceptance criteria

- [ ] `acceptedBoardTreeProvider` exists in `registry.ts`; `ProxyTreeProvider`, `BoardTreeWatches` and
  `ExplorerProviderRecovery` contain no accepted-root re-derivation (`grep BoardRoot.tryFrom` in those three files finds
  only the Recovery's `root` parse and none of the old equality blocks; `grep acceptedBoardProviderOwner` finds only
  registry.ts).
- [ ] `isOwnedBoardHref` is the only owned-href check; `grep "replace(/:\$/"` finds only `scheme-registry.ts`.
- [ ] `ProxyTreeProvider` has one `recordListedItems`, used by `list()` and `listTransferChildren()`; a bad item rejects
  the whole result with `provider-invalid-result` and records nothing.
- [ ] `isValidTreeEntryName`, `joinBoardTreePath`, `parseCredentialFreeHref`/`isCredentialFreeHref` live only in
  `src/shared/board/board-tree-path.ts`; the host, `ProxyTreeProvider` and `FileTreeProvider` import them; no inline
  `/[\\/\0]/` name rule or inline credential regex remains in those files.
- [ ] One `AcceptedTreeProviderTracker` per `ProxyTreeProvider` (shared with `BoardTreeWatches`); the Recovery holds no
  tracker and subscribes to `onAcceptedTreeOwnersSettled`; `grep queueMicrotask` in the three files finds only `ExplorerProviderRecovery.scheduleRefresh` (one) and the
  tracker module (one).
- [ ] Trackers, the module-level registry subscription and the Proxy's listeners are all released on `dispose()`
  (`live` is empty after the last tracker is disposed; confirm with a debugger-free live check below).
- [ ] `npm run typecheck`, `npm run lint` (import zones) pass; no new `!` assertions; no `window.persephone` change.
- [ ] Live checks below pass.

## Live checks (implementer and owner; one at a time, dev Persephone with a trusted board that declares a tree provider)

1. **Board tree list:** open an Explorer on a board tree; expand folders; items list, open and copy work. The
   bad-href case (foreign scheme, undeclared scheme, credentials) is **not** a live check: the host already rejects
   credentialed and non-URL hrefs, so the renderer path is reachable only from a non-host sender, and a scratch board would
   exercise the host, not the new code. It is verified by code reading in review (one `recordListedItems`, validate before
   record).
2. **Board reload:** reload the board in Persephone; the Explorer refreshes once, no stale in-flight request error, the
   tree keeps working, and a live folder watch keeps notifying afterwards.
3. **Trust revoke:** revoke the board trust; the Explorer shows the provider-unavailable state; re-trust; it recovers and
   lists again.
4. **Module-service restart:** restart the board's module service; the Explorer refreshes when the service is running
   again (status `running` after a non-running state).
5. **Explorer recovery:** restart Persephone with a board-tree Explorer tab open (restore after window ready), and also
   change the Explorer's provider descriptor (open another board tree in the same Explorer) and confirm the Recovery
   still rebinds and refreshes; a second Explorer tab works independently.
6. **Copy/paste into a board tree and rename/mkdir:** names with `/`, `\` or `..` are rejected with the existing message;
   a paste into the root `/` and into a nested folder produce `/name` and `/folder/name` paths.
7. **Dispose:** close the Explorer tab and the board; no console errors; reopening works.

## Files with no changes (do not investigate)

- `src/renderer/editors/explorer/board-tree-pages.ts` (US-2352 moved it from `api/boards/board-tree-page.ts`),
  `src/renderer/api/boards/custom-editor-registry.ts`
- `src/renderer/content/tree-providers/tree-provider-identity.ts`, `tree-provider-factory.ts`, `tree-provider-link.ts`,
  `TreeTransfer.ts`, `tree-provider-capabilities.ts`, `ArchiveTreeProvider.ts`, `MnemeTreeProvider.ts`
- `src/renderer/content/providers/provider-client.ts`, `src/ipc/provider-wire.ts`, `src/ipc/module-service-channels.ts`
- `src/renderer/editors/explorer/ExplorerEditorModel.ts`, `src/renderer/api/module-service-tree-availability.ts`,
  `src/renderer/api/module-service-status.ts`
- `src/shared/board/board-root.ts`, `src/shared/board/board-tree-path.ts` existing exports (only appended to)
- `src/module-service-host/validation.ts`; every file under `src/renderer/components/tree-provider/` (US-2348..2351)
- Any `window.persephone` surface, `BOARD_BRIDGE_VERSION`, translation catalogs (no new UI text), user guides

## Files changed

| File | Change |
|---|---|
| `src/shared/board/board-tree-path.ts` | add `isValidTreeEntryName`, `joinBoardTreePath`, `parseCredentialFreeHref`, `isCredentialFreeHref` |
| `src/module-service-host/tree-provider-dispatch.ts` | use the shared name, join and credential rules in `copyTreeItems` and `validTreeHref` |
| `src/renderer/content/registry.ts` | add `AcceptedBoardTreeProvider`, `acceptedBoardTreeProvider(type)` |
| `src/renderer/content/scheme-registry.ts` | add `isOwnedBoardHref` |
| `src/renderer/content/tree-providers/accepted-tree-provider-tracker.ts` | new: tracker, module-level settle scheduler, `onAcceptedTreeOwnersSettled` |
| `src/renderer/content/tree-providers/ProxyTreeProvider.ts` | tracker, `recordListedItems`, `assertOwnedHref`, shared name/join; remove duplicated accepted/owner/join code |
| `src/renderer/content/tree-providers/board-tree-watches.ts` | take the tracker instead of three callbacks; use `onOwnerChanged` |
| `src/renderer/content/tree-providers/FileTreeProvider.ts` | shared `isValidTreeEntryName` under the Windows rules |
| `src/renderer/editors/explorer/ExplorerProviderRecovery.ts` | subscribe to `onAcceptedTreeOwnersSettled`; `acceptedBoardTreeProvider` + `BoardRoot` for the current-board check; one-microtask `scheduleRefresh` |
| `doc/active-work.md`, `doc/epics/EPIC-239.md` | status updates at completion (already linked) |
