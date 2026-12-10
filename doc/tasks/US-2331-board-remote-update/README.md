# US-2331: Tree builder and remote update; Publish, Push and Release as short sequences

**Epic:** [EPIC-235: Main Git plumbing](../../epics/EPIC-235.md)
**Finding:** CAT-4 ([area report 01](../../reviews/refactoring-2026-12/01-board-catalogs.md))
**Status:** Done (EPIC-235, 2026-12-10)
**Order:** third task of the epic. It plans against the **end state** of
[US-2329](../US-2329-main-git-runner/README.md) (`runGit`, `gitErrorOutput`, `GIT_PUSH_DEADLINE_MS`, `parseNulList`,
`parseTreeEntry`, `isGitObjectId`, `isCatalogSourceKey`, `catalogGitTarget`, `boardIndexTarget`) and
[US-2330](../US-2330-board-index-store/README.md) (`board-index-store.ts` with `installIndex` / `refreshIndex` /
`resolveBoardIndexPin`, and `withTempIndex` / `tempIndexPath` in `src/main/git/git-temp-index.ts`). Do not start before
both are staged. Code quoted below as "before" is `HEAD` of `board-publish.ts` / `board-release.ts` (verified with
`git show HEAD:<path>`); where US-2329/US-2330 rename something, the new name is used and marked.

## Goal

Publish, Push and Release each become a short sequence of calls over three single-purpose collaborators: a tree builder
(`board-tree-builder.ts`), a remote-update step (`board-remote-update.ts`: push, classify, retry once, link) and a
validating location factory (`board-location.ts`), on top of a generic push helper in `src/main/git/git-push.ts`.
`BoardPublishService` stops being a Git object builder for Release. Wire results, coded errors and every user-visible
message stay exactly as they are.

## Background

Refactoring guardrails that apply (see [agents-common.md](../../agents-common.md), review §6): 1 (no new protocol code;
the one retry helper replaces four counters), 3 (god files only shrink; both flow files get much shorter, each new file
has one job), 4 (plans name the owner; table below), 5 (import direction; `src/main/git/` stays generic), 8 (a rule used
twice gets a name), 9 (extract on the second copy).

### What exists today (verified in `HEAD`)

**`board-publish.ts` (330 lines)** is two things: the Publish flow (`listPublishFiles`, `setGitIdentity`, `publish`,
`assertLocalBoard`, `validatePublishRequest`) and a Git object builder with public methods that exist for Release:
`location`, `listPublishFilesWhileLocked`, `expandSelection`, `buildFolderTree`, `buildCommit` (+ private
`buildCommitAtLocation`), `requireIdentity`, `refreshAndLink`, `run`, plus private `readCatalogAtTip`, `pathTree`,
`pathObstruction`, and the module copies `nulValues` / `treeEntry` (replaced by US-2329).

**`board-release.ts` (357 lines)** holds `listBoardPushFiles`, `push`, `release`, its own `location` (different
validation), `requireSource`, `requireBoardPath`, `snapshot`, `baseCommit`, `pathTree`, `treeChanges`, `pathChanges`,
`updateFolderToTip`, `remoteTag`, `remoteBranchContains`, `link`, `writeManifestIfUnchanged`, `run`. It imports
`boardPublishService` for `listPublishFilesWhileLocked`, `expandSelection`, `buildFolderTree`, `buildCommit`,
`requireIdentity` (5 call sites: `:50`, `:88-89`, `:147-148`, `:230-231`, `:259`).

**Callers of these services (grep over the whole repo, `HEAD`).** Only the six public entry points are used outside the two
files: `src/ipc/main/board-handlers.ts:236-241` (`listPublishFiles`, `publish`, `setGitIdentity`, `listBoardPushFiles`,
`push`, `release`) and `src/main/mcp/ai-vision/main-script.ts:137-138` (both singletons are handed to the main-script
scope; `main-services.ts:100` documents only `boardReleaseService.listBoardPushFiles/push/release`). Nothing outside the
two files calls `location`, `run`, `buildFolderTree`, `buildCommit`, `requireIdentity`, `refreshAndLink`,
`listPublishFilesWhileLocked` or `expandSelection`. `PublishLocation` is also imported (type only) by
`board-publish-review.ts:8`. `BoardCommitBuildRequest` has no importer outside `board-publish.ts`.

**`classifyBoardPushRejection` / `PushRejection`** (`src/shared/board/board-publish.ts:82-88`): the only users in the
whole tracked tree are `board-publish.ts` (1 call) and `board-release.ts` (3 calls). The renderer, `scripts/`, `qa/`,
`assets/` and tests do not reference it. **Decision: move it to `src/main/git/git-push.ts` as `classifyPushRejection`**
and delete it from the shared file (a pure move; the regexes are Git output, not board rules, so `src/main/git/` is the
right owner and no `src/shared` consumer exists).

**Four classification copies today** (publish `:133`; release `:103`, `:157`, `:181`), each with its own `attempt`
counter and its own "moved again" text. The two `pathTree` copies differ (see Decision 3).

**Three `location()` copies** (differ in validation and result shape):

| Copy | Checks | Result |
|------|--------|--------|
| `board-publish.ts:148` | source key, safe board id, `validateBoardPublishIdentity`; message `Invalid board publish request.` | `{repo, root, index, pin, sourceKey, boardId}` |
| `board-release.ts:195` | the same, plus commit and tree object ids, `include` / `pullRequest` / `branch` / `message` / `notes` shape, then `lstat` of the root (real folder); message `Invalid board push request.` | the same shape |
| `board-checkout.ts:228` | source key, safe board id, `BoardRoot.from` (no identity check: a checkout may target any folder), board looked up in the last catalog result; message `Invalid board checkout request.` | adds `path` |

**Two "source must be registered" pairs** (`assertSourceAvailable` then `listSources().find`): publish `:62-64`, `:81-83`
(`The selected catalog source is unavailable.`), release `:215-220` (`The catalog source is not registered.`). The `find`
can only miss if the source is removed between two awaits; `assertSourceAvailable` already throws
`Catalog source <key> is not registered or is being removed.` for a missing source.

**Two post-push link copies:** publish `refreshAndLink` (`:308-323`) and release `link` (`:324-343`). Same sequence
(refresh, check result, find board, compare the board tree at the refreshed tip with the pushed tree, read manifest,
install index and pin) with different messages, wrapping and branch handling (see the link table below).

### Design decisions (owners per guardrail 4)

| Rule | Owner | Notes |
|------|-------|-------|
| Classify a failed `git push` (`moved` / `refused` / `other`) | `src/main/git/git-push.ts` `classifyPushRejection` | moved from `src/shared/board/board-publish.ts` |
| Push refspecs (optionally `--atomic`), deadline, "did it land anyway?" hook, outcome | `git-push.ts` `pushRefspecs` | the single call site of the classifier |
| Retry once when moved; "moved again" error supplied by the caller | `git-push.ts` `PushMoved`, `retryOnceWhenMoved` | the single attempt counter |
| Build the board folder tree, the replacement commit, read catalog / path trees at a tip, snapshot the local folder | `src/main/board-catalog/board-tree-builder.ts` `BoardTreeBuilder` | board rules (blob-less clone, ZIP omissions, `catalog.json`) |
| Push with board result mapping, remote tag / branch checks, post-push link | `src/main/board-catalog/board-remote-update.ts` `BoardRemoteUpdate` | maps `refused` to the wire result and `moved` to `BOARD_PUSH_REJECTED` |
| Validate a Publish / Push / Release request into a location | `src/main/board-catalog/board-location.ts` `catalogBoardLocation` | one factory; checkout stays separate (Decision 5) |
| "Source must be registered" and return it | `CatalogService.requireRegisteredSource(key)` | one new method; `assertSourceAvailable` delegates to it |
| Each flow's decision logic and every flow-specific message text | `board-publish.ts` / `board-release.ts` | unchanged ownership |

`src/main/git/` imports only `./git-runner` (US-2329) and nothing from `board-catalog/` or `src/shared/board/`.

## Decisions (resolve every open point)

### 1. The retry helper cannot own the loop body; it owns the counter

The original loops `continue` in two ways: after a rebase (not counted) and after a "moved" push (counted, once). The
rebuild after "moved" needs a fresh snapshot, tip and commit, so a retry helper that only retried the push would be
wrong. `retryOnceWhenMoved(attempt)` therefore wraps a whole attempt: an attempt returns its result or a `PushMoved`
marker carrying the caller's "moved again" error factory. Counter semantics are the original's exactly: the first
`moved` runs the attempt again, the second throws the caller's error (original: `if (attempt++ > 0) throw`). State that
must survive a retry (`base`, `rebases`, `pushed`) lives outside the callback, as it did outside the original `while`.

### 2. The "moved again" text depends on the push site, so the marker carries it

Release has two push sites with different texts (`...while pushing...` for the pull-request branch, `...while
releasing...` for tag/branch) sharing one counter. A single message argument on the retry helper would be wrong.
`BoardRemoteUpdate.push(..., { movedAgain })` builds `PushMoved(() => codedError(BOARD_PUSH_REJECTED, movedAgain))`; the
helper throws the marker's error on the second move.

### 3. One `pathTree`: the stricter one (with the `entry.name === boardPath` check)

Publish: `entry?.type === "tree" ? entry.object : undefined`. Release: the same plus `&& entry.name === boardPath`.
Callers: publish `pathTree(location, tip, pathInCatalog)` (`:111`) and in `refreshAndLink` with `board.path`
(`:315`); release `snapshot` (2), `push` (2), `release` (2), `link` (2). Every `boardPath` passed has already been through
`validateCatalogBoardPath(id, path)` (publish: `proposeBoardCatalogPath`; release: `board.path` from the parsed
catalog), which rejects leading `/`, `\`, `:`, empty, `.` and `..` segments, so `git ls-tree -d -z <commit> -- <path>`
prints exactly that path as the entry name when it matches. For a matching entry the extra check is therefore always
true, and neither caller changes. `pathObstruction` in publish already relies on the same `entry.name !== prefix`
comparison, so the strict version is the consistent one. The only theoretical difference is a case-folded match from a
repository with `core.ignorecase`, where strict reports "no tree" (what `pathObstruction` already does with such an
entry) instead of a foreign-case tree; recorded as a reviewer risk.

### 4. `requireIdentity` stays a separate builder method

Release calls it twice in one iteration (before the commit, and again before the tag, which also covers tag-only
releases), so folding it into `buildCommit` would change the call sequence. It moves to `BoardTreeBuilder` verbatim and
each flow keeps its explicit calls.

### 5. `catalogBoardLocation` replaces the publish and release copies; checkout keeps its own

Checkout's location validates a different rule (no board-folder identity check, because install targets any folder), has
a different message and result (`path` from the catalog) and resolves the board against the last catalog result. Folding
it in would need three more options and would couple the checkout flow to publish rules; epic 2.1 (CAT-1, owning-source
rule) reworks checkout/source handling and is the right place. Out of scope here; documented, not a deviation.

The factory is synchronous (neither copy awaits anything but release's `lstat`, which stays in release):

```ts
catalogBoardLocation(request, { requireCommit: boolean, validateFields?: (request) => void })
```

`requireCommit: false` is the Publish family (message `Invalid board publish request.`); `true` is the Push/Release
family (adds commit and tree object ids, message `Invalid board push request.`). The optional `validateFields` hook runs
after the base check and before the identity check, which is the original release order (base check, field shape checks,
identity, `lstat`), so the first error a malformed request produces does not change.

### 6. `requireRegisteredSource` collapses the two lookup messages (the only deliberate text change, unreachable)

```ts
async requireRegisteredSource(key: string): Promise<RegisteredCatalogSource> {
    const source = await this.registry.getSource(key);
    if (this.removing.has(key) || !source) throw new Error(`Catalog source ${key} is not registered or is being removed.`);
    return source;
}
async assertSourceAvailable(key: string): Promise<void> { await this.requireRegisteredSource(key); }
```

One registry read replaces `assertSourceAvailable` + `listSources().find`. The texts `The selected catalog source is
unavailable.` (publish) and `The catalog source is not registered.` (release) were only reachable when the source was
removed between the two awaits; with one lookup there is no gap, so they disappear. Every reachable message
(`Catalog source <key> is not registered or is being removed.`) is unchanged. `getSource` returns a copy of the same
record `listSources` returned. `assertSourceAvailable` keeps its signature (checkout and others call it ~12 times);
this is the only edit to `CatalogService`.

### 7. `BoardPublishFileReview` is called directly

`listPublishFilesWhileLocked(request)` was `location(request)` + `boardPublishFileReview.list(location)`;
`expandSelection` was a pass-through. With a location in hand, flows and the builder call
`boardPublishFileReview.list(location)` and `.expandSelection(root, review, include)` directly. Re-deriving the location
from the request (what `listPublishFilesWhileLocked` did) is a pure function of the same inputs, so nothing changes.

### 8. Where the retry boundary moves for Push (deliberate, safer)

In the original `push`, the `try` around the push also covered `createBoardPullRequest` and `link`. A link error whose
text happened to match the rejection patterns (for example a refresh error carrying `[remote rejected]`) would have been
classified, returning `refused` or retrying a push that had already landed. In the new shape the push outcome is
decided before any post-push step, so post-push errors are never classified. Publish had a `pushed` flag for this;
Release's try already covered only the push. For any error text that does not match the patterns the behaviour is
identical (`other` rethrows the same error). Listed as an intentional difference.

## Implementation plan

Do the steps in order; each keeps the app compiling. Names marked (US-2329) / (US-2330) are those tasks' final names.

### 1. `src/main/git/git-push.ts` (new, generic)

```ts
import { GIT_PUSH_DEADLINE_MS, gitErrorOutput, runGit, type GitTarget } from "./git-runner";

export type PushRejection = "moved" | "refused" | "other";

/** Classify the output of a failed `git push`. */
export function classifyPushRejection(output: string): PushRejection {
    if (/\[remote rejected\]/i.test(output)) return "refused";
    if (/\[rejected\].*(?:fetch first|non-fast-forward)|(?:fetch first|non-fast-forward).*\[rejected\]/i.test(output)) return "moved";
    return "other";
}

export type PushOutcome = "pushed" | "refused" | "moved";


export interface PushOptions {
    atomic?: boolean;
    /** Asked when the push errors, before the error is classified: true means the push landed anyway (treated as pushed). */
    didLand?: () => Promise<boolean>;
}

/** Push refspecs to `origin` (bounded by the push deadline). `other` failures are rethrown. */
export async function pushRefspecs(target: GitTarget, refspecs: string[], options: PushOptions = {}): Promise<PushOutcome> {
    try {
        await runGit(target, ["push", ...(options.atomic ? ["--atomic"] : []), "origin", ...refspecs],
            { noLazyFetch: false, deadlineMs: GIT_PUSH_DEADLINE_MS });
        return "pushed";
    } catch (error) {
        if (options.didLand && await options.didLand()) return "pushed";
        const rejection = classifyPushRejection(gitErrorOutput(error));
        if (rejection === "other") throw error;
        return rejection;
    }
}

/** Marks an attempt whose push lost a race; carries the caller's "moved again" error. */
export class PushMoved { constructor(readonly movedAgain: () => Error) {} }

/** Run an attempt; when it reports `PushMoved` run it once more; a second `PushMoved` throws that marker's error. */
export async function retryOnceWhenMoved<T>(attempt: () => Promise<T | PushMoved>): Promise<T> {
    for (let moves = 0; ; moves++) {
        const result = await attempt();
        if (!(result instanceof PushMoved)) return result;
        if (moves > 0) throw result.movedAgain();
    }
}
```

All four original pushes pass `noLazyFetch: false` and the push deadline (`publish`: `run(..., false, undefined,
CATALOG_PUSH_DEADLINE_MS)`; release `run(..., CATALOG_PUSH_DEADLINE_MS, false)`), so the constants are fixed here.
`origin` is the catalog clone's only remote. The file must be strict-clean (`src/main/git` is in
`scripts/typecheck-strict.mjs` since US-2329). Delete `PushRejection` and `classifyBoardPushRejection` from
`src/shared/board/board-publish.ts` (lines 82-88; no other importer).

### 2. `CatalogService.requireRegisteredSource` (`src/main/board-catalog/catalog-service.ts`)

Add the method and the one-line `assertSourceAvailable` delegation from Decision 6 (`RegisteredCatalogSource` is already
imported there). No other change to this file.

### 3. `src/main/board-catalog/board-location.ts` (new)

```ts
import { BoardRoot } from "../../shared/board/board-root";
import { isSafeBoardId } from "../../shared/board/board-data-id";
import { isCatalogSourceKey } from "../../shared/board/catalog-source";
import { validateBoardPublishIdentity } from "../../shared/board/board-publish";
import { isGitObjectId } from "../../shared/git-object-id";
import { catalogRepositoryDirectory } from "./catalog-repository";
import { boardIndexLocation } from "./board-index-store";

/** A local board folder mapped onto its catalog clone: where Git runs for Publish, Push and Release. */
export interface CatalogBoardLocation { repo: string; root: BoardRoot; index: string; pin: string; sourceKey: string; boardId: string; }

interface LocationRequest { sourceKey: string; root: string; boardId: string; commit?: string; treeHash?: string; }

export function catalogBoardLocation<R extends LocationRequest>(request: R, options: { requireCommit: boolean; validateFields?: (request: R) => void }): CatalogBoardLocation {
    const invalid = options.requireCommit ? "Invalid board push request." : "Invalid board publish request.";
    if (!request || !isCatalogSourceKey(request.sourceKey) || !isSafeBoardId(request.boardId)
        || (options.requireCommit && (!isGitObjectId(request.commit) || !isGitObjectId(request.treeHash)))) throw new TypeError(invalid);
    options.validateFields?.(request);
    const root = validateBoardPublishIdentity(request.root, request.boardId);
    const repo = catalogRepositoryDirectory(request.sourceKey);
    const { index, pin } = boardIndexLocation(repo, root);
    return { repo, root, index, pin, sourceKey: request.sourceKey, boardId: request.boardId };
}
```

`PublishLocation` is renamed `CatalogBoardLocation` (it was never publish-only). `catalogGitTarget(location)` and
`boardIndexTarget(location)` (US-2329/US-2330) accept it structurally. In `board-publish-review.ts` change
`import type { PublishLocation } from "./board-publish"` to `import type { CatalogBoardLocation } from "./board-location"`
(line 8) and the one use at `:18`. This also removes the type-only import cycle from review to the Publish service.

### 4. `src/main/board-catalog/board-tree-builder.ts` (new, `BoardTreeBuilder`, singleton `boardTreeBuilder`)

Moved from `BoardPublishService` / `BoardReleaseService`, bodies unchanged except where marked. Public methods:

| Method | From | Change |
|--------|------|--------|
| `buildFolderTree(location, files, overrides?, preserved?): Promise<string>` | publish `buildFolderTree` | returns the tree id only; the temp index is owned by `withTempIndex` (US-2330 already switched the name to `tempIndexPath`; here the body becomes the `withTempIndex` callback). Every `run(..., noLazyFetch)` argument is kept exactly (the `hash-object` and `update-index` calls pass `false`). |
| `buildCommit(location, { tip, boardPath, folderTree, catalogText?, message }): Promise<string>` | publish `buildCommitAtLocation` | takes the validated location; keeps the object-id check (`isGitObjectId` on `tip` and `folderTree`, same message) and `validateCatalogBoardPath(location.boardId, boardPath)`. Drops the `BoardCommitBuildRequest` interface, the `BoardRoot.from(request.root)` re-derivation and the "Invalid local board id." check: the location already proved `isSafeBoardId(boardId)` and `boardDataIdFromRoot(root) === boardId` (`validateBoardPublishIdentity`), so they cannot fire. Body already uses `withTempIndex` after US-2330. |
| `snapshotFolder(location, include, boardPath, base, overrides?): Promise<FolderSnapshot>` | release `snapshot` | uses `boardPublishFileReview.list(location)` / `.expandSelection(...)` directly (Decision 7) and `buildFolderTree`'s tree id; the `finally { fs.rm(built.index) }` disappears. `FolderSnapshot = { tree; local; version }` is exported. Body otherwise verbatim (including the second `pathTree(base)` read, which is redundant but not part of this task). |
| `pathTree(location, commit, boardPath)` | publish + release | strict version (Decision 3) |
| `treeChanges(location, from, to)` | release | the unused `prefix` parameter (never passed: the only call is `treeChanges(location, baseTree, built.tree)`) is dropped |
| `pathChanges(location, from, to, prefix)` | release | verbatim |
| `readCatalogAtTip(location, tip)` | publish | verbatim (`MAX_CATALOG_BYTES` from US-2329) |
| `pathObstruction(location, tip, catalogPath)` | publish | verbatim |
| `trackedPaths(location, treeHash)` | release `listBoardPushFiles` inline `ls-tree -r -z --name-only` | new one-liner method so Release does not need a runner for it |
| `requireIdentity(location)` | publish | verbatim (same coded `BOARD_GIT_IDENTITY_MISSING` and text) |

Private `run(location, args, noLazyFetch = true, input?)` is publish's `run` without the deadline parameter (only the
push used it):

```ts
private run(location: CatalogBoardLocation, args: string[], noLazyFetch = true, input?: string | Buffer): Promise<string> {
    return runGit(catalogGitTarget(location), args, { noLazyFetch, ...(input === undefined ? {} : { input }) });
}
```

Release's `snapshot` called `run(location, args)` (default `noLazyFetch` true) for its three reads; the signature above
gives the same result. Imports: `runGit`, `parseNulList`, `parseTreeEntry`, `isGitObjectId`, `withTempIndex`,
`catalogGitTarget`, `boardPublishFileReview`, `catalogRepository` (for `fetchObjectBlobs`), `codedError`,
`BOARD_PUBLISH_CONFLICT`, `BOARD_GIT_IDENTITY_MISSING`, `validateCatalogBoardPath`, `parseBoardCheckoutManifest`,
`MAX_CATALOG_BYTES`. It imports neither `board-publish.ts` nor `board-release.ts`.

### 5. `src/main/board-catalog/board-remote-update.ts` (new, `BoardRemoteUpdate`, singleton `boardRemoteUpdate`)

```ts
export interface RemotePushOptions {
    /** Text of the `BOARD_PUSH_REJECTED` error when the branch moves a second time. */
    movedAgain: string;
    atomic?: boolean;
    didLand?: () => Promise<boolean>;
}

/** Everything a flow wants to say when one of the four link steps fails; owned by the flow. */
export interface LinkErrors {
    refreshFailed(detail: string | undefined): Error;
    boardAbsent(): Error;
    treeChanged(onDefaultBranch: boolean): Error;
    /** Absent: the install error is rethrown unchanged (Publish wraps the whole link itself). */
    installFailed?(error: unknown): Error;
}

export class BoardRemoteUpdate {
    /** One push. Returns what the flow must return early (`refused`, or the marker that triggers the retry), or `undefined` when the push landed. */
    async push(location: CatalogBoardLocation, refspecs: string[], options: RemotePushOptions): Promise<BoardPushRefused | PushMoved | undefined> {
        const outcome = await pushRefspecs(catalogGitTarget(location), refspecs, { atomic: options.atomic, didLand: options.didLand });
        if (outcome === "refused") return { kind: "refused" };
        if (outcome === "moved") return new PushMoved(() => codedError(BOARD_PUSH_REJECTED, options.movedAgain));
        return undefined;
    }

    remoteTag(location, tag): Promise<string | undefined>;                       // release remoteTag verbatim (ls-remote, push deadline, noLazyFetch false)
    remoteBranchContains(location, branch, commit): Promise<boolean>;             // release remoteBranchContains verbatim

    async link(location, source: RegisteredCatalogSource, target: { branch: string; commit: string; tree: string; version: string; expectedPath?: string }, errors: LinkErrors): Promise<{ commit: string; treeHash: string; version: string }> {
        const state = await boardCatalogService.refreshWhileSourceLocked(source.key, source);
        if (!state.result || state.lastError) throw errors.refreshFailed(state.lastError?.message);
        const board = state.result.boards.find((entry) => entry.id === location.boardId);
        if (!board || (target.expectedPath !== undefined && board.path !== target.expectedPath)) throw errors.boardAbsent();
        const onDefaultBranch = target.branch === source.branch;
        const tip = onDefaultBranch ? state.result.branchCommit : await catalogRepository.prepareBoardBranch(source.key, source, target.branch);
        if (await boardTreeBuilder.pathTree(location, tip, board.path) !== target.tree) throw errors.treeChanged(onDefaultBranch);
        const commit = onDefaultBranch ? target.commit : tip;
        try {
            const manifestText = await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8");
            await installIndex(boardIndexTarget(location), { commit, tree: target.tree, manifestText });
        } catch (error) {
            throw errors.installFailed ? errors.installFailed(error) : error;
        }
        return { commit, treeHash: target.tree, version: target.version };
    }
}
```

`push` is the only place the board result for a rejection is built and the only caller of `pushRefspecs`. The local `run`
for `remoteTag` / `remoteBranchContains` is `runGit(catalogGitTarget(location), args, { noLazyFetch, deadlineMs })` with
the same flags as today (`ls-remote`: `noLazyFetch: false`, push deadline; `merge-base --is-ancestor`: default).
`installIndex` and `boardIndexTarget` come from `board-index-store.ts` (US-2330). No `kind === "legacy"` or other board
registry rule is introduced (guardrail 2): the remote-update step only knows push, tags and the refresh-then-link order.

### 6. `board-publish.ts` becomes the Publish flow only (~150 lines)

Remove: `OBJECT_ID`/`MAX_MANIFEST_BYTES` leftovers, `PublishLocation`, `BoardCommitBuildRequest`, `nulValues`,
`treeEntry` (US-2329 already replaced them), `location`, `listPublishFilesWhileLocked`, `expandSelection`,
`buildFolderTree`, `buildCommit`, `buildCommitAtLocation`, `readCatalogAtTip`, `pathTree`, `pathObstruction`,
`requireIdentity`, `refreshAndLink`, `run`. Keep: `listPublishFiles`, `setGitIdentity`, `publish`, `assertLocalBoard`,
`validatePublishRequest`. Add two private helpers for the long middle of `publish` (`selectedFiles`: review, expand,
require `board-manifest.json`; `readManifest`: size limit, missing-`"version"` hint, `parseBoardCheckoutManifest`; all
texts verbatim) and the publish link wrapper.

Module constants (the texts stay with the flow, in one place):

```ts
const MOVED_AGAIN = "The catalog branch moved again. Refresh and try publishing once more.";
/** Shown when the push landed but the catalog link did not. publish() applies it twice (inner and outer catch), so the final message repeats the sentence; this is today's text and is kept. */
const notLinked = (detail: string): string => `The board was pushed, but its catalog link could not be completed: ${detail} Retry with the same content to link it.`;
const LINK_ERRORS: LinkErrors = {
    refreshFailed: (detail) => new Error(detail ?? "Catalog refresh did not produce a successful result."),
    boardAbsent: () => codedError(BOARD_PUBLISH_CONFLICT, "The refreshed catalog does not contain this board at its published path."),
    treeChanged: () => codedError(BOARD_PUBLISH_CONFLICT, "The published board changed again before its local link could be installed."),
};
```

The flow, before (`publish`, `:76-145`) and after:

```ts
// before: 70 lines, inline while(true), 4 nested try/catch, try/finally removing folderTree.index
// after
async publish(request: PublishGitBoardRequest): Promise<PublishGitBoardResult> {
    const location = catalogBoardLocation(request, { requireCommit: false });
    return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
        const source = await boardCatalogService.requireRegisteredSource(request.sourceKey);
        await this.assertLocalBoard(location);
        const pathInCatalog = this.validatePublishRequest(request, location);
        await catalogRepository.preparePublishTip(request.sourceKey, source); // a never-refreshed source has no clone yet
        const files = await this.selectedFiles(location, request.include);
        const manifest = await this.readManifest(location);
        const folderTree = await boardTreeBuilder.buildFolderTree(location, files);
        let pushed = false;
        try {
            return await retryOnceWhenMoved(async () => {
                const tip = await catalogRepository.preparePublishTip(request.sourceKey, source);
                const existingCatalogText = await boardTreeBuilder.readCatalogAtTip(location, tip);
                const existingCatalog = existingCatalogText === undefined ? undefined : parseCatalog(existingCatalogText);
                const sameId = existingCatalog?.boards.find((entry) => entry.id === request.boardId);
                if (sameId && sameId.path !== pathInCatalog) throw codedError(BOARD_ID_TAKEN, `Board id "${request.boardId}" is already published at "${sameId.path}".`);
                const currentTree = await boardTreeBuilder.pathTree(location, tip, pathInCatalog);
                if (sameId && currentTree === folderTree) return this.link(location, source, tip, folderTree, manifest.version, true);
                if (sameId || currentTree) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${pathInCatalog}" is already occupied with different content.`);
                const obstruction = await boardTreeBuilder.pathObstruction(location, tip, pathInCatalog);
                if (obstruction) throw codedError(BOARD_PUBLISH_CONFLICT, `Catalog path "${pathInCatalog}" conflicts with existing path "${obstruction}".`);
                const catalogText = insertBoardCatalogEntry(existingCatalogText, request.boardId, pathInCatalog);
                await boardTreeBuilder.requireIdentity(location);
                const commit = await boardTreeBuilder.buildCommit(location, { tip, boardPath: pathInCatalog, folderTree, catalogText, message: `Publish ${request.boardId} ${manifest.version}` });
                const pullRequestBranch = request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : undefined;
                const stopped = await boardRemoteUpdate.push(location, [`${commit}:refs/heads/${pullRequestBranch ?? source.branch}`], { movedAgain: MOVED_AGAIN });
                if (stopped) return stopped;
                pushed = true;
                try {
                    if (!pullRequestBranch) return await this.link(location, source, commit, folderTree, manifest.version, false);
                    const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo, branch: pullRequestBranch, base: source.branch, boardId: request.boardId, version: manifest.version });
                    return { kind: "pull-request", branch: pullRequestBranch, ...pull };
                } catch (error) {
                    throw new Error(pullRequestBranch
                        ? `The publish commit was pushed to pull-request branch ${pullRequestBranch}, but pull-request creation failed: ${errMessage(error)}.`
                        : notLinked(errMessage(error)), { cause: error });
                }
            });
        } catch (error) {
            if (pushed) throw new Error(notLinked(errMessage(error)), { cause: error });
            throw error;
        }
    });
}

private async link(location: CatalogBoardLocation, source: RegisteredCatalogSource, commit: string, tree: string, version: string, identicalLink: boolean): Promise<PublishGitBoardResult> {
    try {
        const linked = await boardRemoteUpdate.link(location, source, { branch: source.branch, commit, tree, version, expectedPath: proposeBoardCatalogPath(location.boardId) }, LINK_ERRORS);
        return { kind: "done", ...linked, branch: source.branch };
    } catch (error) {
        const prefix = identicalLink ? "The identical published content could not be linked" : "The pushed board could not be linked";
        throw new Error(`${prefix}: ${errMessage(error)} Retry with the same content to recover.`, { cause: error });
    }
}
```

`TypeScript`: `retryOnceWhenMoved<T>` infers `T` as the union of the returned result objects; `stopped` is
`BoardPushRefused | PushMoved`, so the early return is typed. The result literals must satisfy `PublishGitBoardResult`.

### 7. `board-release.ts` becomes Push and Release only (~230 lines)

Remove: `OBJECT_ID`, `nulValues`, `treeEntry` (US-2329), the `boardPublishService` / `PublishLocation` imports, `requireSource`, `snapshot`, `pathTree`, `treeChanges`, `pathChanges`, `remoteTag`,
`remoteBranchContains`, `link`, and the inline classification blocks. Keep: `listBoardPushFiles`, `push`, `release`,
`requireBoardPath`, `baseCommit`, `updateFolderToTip`, `writeManifestIfUnchanged`, a small private `run` (used only by
`updateFolderToTip` (`read-tree`, `update-ref`) and the `tag` command), the request-field check and root check from the
old `location`, and one new private helper `planFolderUpdate` (below).

**Request-field check and location.** The field checks move verbatim into a module function and the factory call replaces
the old `location`:

```ts
function assertPushRequestFields(request: ListBoardPushFilesRequest | BoardPushRequest | BoardReleaseRequest): void {
    // body of the old location() between the source/id/commit/tree check and validateBoardPublishIdentity, unchanged:
    // include (array, <= 10 000, entries nonblank strings <= 4096 without NUL), pullRequest boolean, branch, message, notes
}

private async location(request: ListBoardPushFilesRequest | BoardPushRequest | BoardReleaseRequest): Promise<CatalogBoardLocation> {
    const location = catalogBoardLocation(request, { requireCommit: true, validateFields: assertPushRequestFields });
    const stat = await fs.lstat(location.root.path);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new TypeError("The board root must be a real folder.");
    return location;
}
```

**Shared prelude.** `push` and `release` both do `requireSource` → `branch` → `isValidCatalogBranch` → `requireBoardPath`
(release reads the manifest between that and `baseCommit`, so `baseCommit` stays in each flow). A private helper returns
`{ source, branch, boardPath }`:

```ts
private async target(request: { sourceKey: string; boardId: string; branch?: string }): Promise<{ source: RegisteredCatalogSource; branch: string; boardPath: string }> {
    const source = await boardCatalogService.requireRegisteredSource(request.sourceKey);
    const branch = request.branch ?? source.branch;
    if (!isValidCatalogBranch(branch)) throw new TypeError("Invalid target branch.");
    return { source, branch, boardPath: (await this.requireBoardPath(request.sourceKey, request.boardId)).path };
}
```

**One copy of the rebase block.** The block that is identical in `push` and `release` (snapshot, tip, compare trees,
absorb remote changes or report conflict) becomes one private method. `state` (`base`, `rebases`) is owned by the flow, so
it survives a "moved" retry exactly like the original locals:

```ts
type FolderPlan = { kind: "conflict"; result: BoardPushConflict } | { kind: "same" | "ahead"; snapshot: FolderSnapshot; tip: string };

private async planFolderUpdate(location, source, branch, boardPath, include, state: { base: string; rebases: number }, overrides?: ReadonlyMap<string, string>): Promise<FolderPlan> {
    for (;;) {
        const snapshot = await boardTreeBuilder.snapshotFolder(location, include, boardPath, state.base, overrides);
        const tip = branch === source.branch
            ? await catalogRepository.preparePublishTip(location.sourceKey, source)
            : await catalogRepository.prepareBoardBranch(location.sourceKey, source, branch);
        const remoteTree = await boardTreeBuilder.pathTree(location, tip, boardPath);
        if (remoteTree === snapshot.tree) return { kind: "same", snapshot, tip };
        const baseTree = await boardTreeBuilder.pathTree(location, state.base, boardPath);
        if (remoteTree === baseTree) return { kind: "ahead", snapshot, tip };
        const remote = await boardTreeBuilder.pathChanges(location, state.base, tip, boardPath);
        if (!baseTree || !remoteTree || state.rebases++ >= MAX_REBASES || !await this.updateFolderToTip(location, baseTree, remoteTree, tip, remote, snapshot.local)) {
            return { kind: "conflict", result: { kind: "conflict", remote, local: snapshot.local } };
        }
        state.base = tip;
    }
}
```

The short-circuit order of the `if` is the original's (`rebases` only increments when both trees exist), and
`state.base = tip` + loop is the original `base = tip; continue`.

**`push` before and after.**

```ts
// before (:58-110): inline while(true) with snapshot/tip/pathTree/rebase block, build, try { push; PR | link } catch { classify }
// after
async push(request: BoardPushRequest): Promise<BoardPushResult> {
    const location = await this.location(request);
    return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
        const { source, branch, boardPath } = await this.target(request);
        const state = { base: await this.baseCommit(location, request.commit, request.treeHash, boardPath), rebases: 0 };
        return retryOnceWhenMoved(async () => {
            const plan = await this.planFolderUpdate(location, source, branch, boardPath, request.include, state);
            if (plan.kind === "conflict") return plan.result;
            const { snapshot, tip } = plan;
            if (plan.kind === "same") return this.done(await boardRemoteUpdate.link(location, source, { branch, commit: tip, tree: snapshot.tree, version: snapshot.version }, LINK_ERRORS), branch);
            await boardTreeBuilder.requireIdentity(location);
            const commit = await boardTreeBuilder.buildCommit(location, { tip, boardPath, folderTree: snapshot.tree, message: request.message?.trim() || `Update ${request.boardId}` });
            const prBranch = request.pullRequest ? boardPullRequestBranch(request.boardId, commit) : undefined;
            const stopped = await boardRemoteUpdate.push(location, [`${commit}:refs/heads/${prBranch ?? branch}`], { movedAgain: PUSH_MOVED_AGAIN });
            if (stopped) return stopped;
            if (prBranch) {
                const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo, branch: prBranch, base: branch, boardId: request.boardId, version: snapshot.version });
                return { kind: "pull-request", branch: prBranch, ...pull };
            }
            return this.done(await boardRemoteUpdate.link(location, source, { branch, commit, tree: snapshot.tree, version: snapshot.version }, LINK_ERRORS), branch);
        });
    });
}
```

(`done` is `(linked, branch) => ({ kind: "done", ...linked, branch })`; the `"same"` branch's `link` call used
`remoteTree`, which equals `snapshot.tree` there.)

**`release` before and after** (`:112-193`): the same prelude, then:

```ts
const manifestPath = path.join(location.root.path, "board-manifest.json");
const originalText = await fs.readFile(manifestPath, "utf8");
const manifest = parseBoardCheckoutManifest(originalText);
const version = validateBoardReleaseVersion(manifest.version, request.version);
const updatedText = replaceBoardManifestVersion(originalText, version);
const state = { base: await this.baseCommit(location, request.commit, request.treeHash, boardPath), rebases: 0 };
const tag = RELEASE_TAG(request.boardId, version);
return retryOnceWhenMoved(async () => {
    const plan = await this.planFolderUpdate(location, source, branch, boardPath, request.include, state, new Map([["board-manifest.json", updatedText]]));
    if (plan.kind === "conflict") return plan.result;
    const { snapshot } = plan;
    const tagOnly = plan.kind === "same";
    let commit = plan.tip;
    if (!tagOnly) {
        await boardTreeBuilder.requireIdentity(location);
        commit = await boardTreeBuilder.buildCommit(location, { tip: plan.tip, boardPath, folderTree: snapshot.tree, message: `Release ${request.boardId} ${version}` });
        if (request.pullRequest) {
            const prBranch = boardPullRequestBranch(request.boardId, commit);
            const stopped = await boardRemoteUpdate.push(location, [`${commit}:refs/heads/${prBranch}`], { movedAgain: PUSH_MOVED_AGAIN });
            if (stopped) return stopped;
            const pull = await createBoardPullRequest({ repositoryUrl: source.url, gitDirectory: location.repo, branch: prBranch, base: branch, boardId: request.boardId, version });
            await this.writeManifestIfUnchanged(manifestPath, originalText, updatedText, "pull-request branch");
            return { kind: "pull-request", branch: prBranch, ...pull };
        }
    }
    await boardTreeBuilder.requireIdentity(location);
    const tagMessage = request.notes?.trim() || `${request.boardId} ${version}`;
    const existingTag = await boardRemoteUpdate.remoteTag(location, tag);
    if (existingTag && existingTag !== commit) throw new Error(`Release tag "${tag}" already points to a different commit.`);
    await this.run(location, ["tag", "-a", "-f", tag, commit, "-m", tagMessage]);
    const stopped = await boardRemoteUpdate.push(location,
        tagOnly ? [`refs/tags/${tag}`] : [`${commit}:refs/heads/${branch}`, `refs/tags/${tag}`],
        { atomic: !tagOnly, movedAgain: RELEASE_MOVED_AGAIN, didLand: async () => {
            const after = await boardRemoteUpdate.remoteTag(location, tag).catch((_error: unknown): undefined => undefined);
            const branchContainsCommit = tagOnly || await boardRemoteUpdate.remoteBranchContains(location, branch, commit);
            return after === commit && branchContainsCommit;
        } });
    if (stopped) return stopped;
    await this.writeManifestIfUnchanged(manifestPath, originalText, updatedText, "remote release");
    const linked = await boardRemoteUpdate.link(location, source, { branch, commit, tree: snapshot.tree, version }, LINK_ERRORS);
    return { kind: "done", ...linked, tag };
});
```

Notes on faithful translation: `branchContainsCommit` is computed whenever `tagOnly` is false even when `after !== commit`
(an `ls-remote` failure there still replaces the original push error, as today), so `didLand` does not short-circuit it.
A pull request together with a tag-only release still falls through to the tag (original: `if (request.pullRequest) { if
(!tagOnly) {...} }`). The pull-request push uses `PUSH_MOVED_AGAIN` and the tag push `RELEASE_MOVED_AGAIN`, as before.

Constants at the top of the file (texts verbatim):

```ts
const PUSH_MOVED_AGAIN = "The target branch moved again while pushing. Try again.";
const RELEASE_MOVED_AGAIN = "The target branch moved again while releasing. Try again.";
const LINK_ERRORS: LinkErrors = {
    refreshFailed: (detail) => new Error(`The remote operation succeeded, but catalog refresh failed: ${detail ?? "no result"}. Retry to reconcile.`),
    boardAbsent: () => new Error("The remote operation succeeded, but the board is absent from the refreshed source catalog."),
    treeChanged: (onDefaultBranch) => new Error(onDefaultBranch ? "The remote board changed after push; local linking needs reconciliation." : "The target branch changed after push; local linking needs reconciliation."),
    installFailed: (error) => new Error(`The remote operation succeeded, but index/pin linking failed: ${errMessage(error)}. Retry to reconcile.`, { cause: error }),
};
```

`listBoardPushFiles`:

```ts
const location = await this.location(request);
return catalogOperationQueue.runRootAndSource(location.root.key, request.sourceKey, async () => {
    const source = await boardCatalogService.requireRegisteredSource(request.sourceKey);
    await catalogRepository.preparePublishTip(request.sourceKey, source);
    const rows = await boardPublishFileReview.list(location);
    // Tracked files always go into a push; the review offers only the untracked ones.
    const tracked = new Set(await boardTreeBuilder.trackedPaths(location, request.treeHash));
    return rows.filter((row) => row.kind !== "file" || !tracked.has(row.path));
});
```

The old inline `if (!OBJECT_ID.test(request.treeHash)) throw new TypeError("Invalid recorded board tree.")` is dropped: the
location factory already threw `Invalid board push request.` for a bad `treeHash` before the lock was taken, so the
inner check was unreachable.

`updateFolderToTip` keeps its body, with `this.run(...)` and `refreshIndex(boardIndexTarget(location))` as US-2330
leaves them, `GIT_PUSH_DEADLINE_MS` as US-2329 leaves it. `baseCommit` keeps `resolveBoardIndexPin(boardIndexTarget(location), ...)`.

### 8. Importers and docs

- `board-publish-review.ts`: type import rename (step 3).
- `src/ipc/main/board-handlers.ts`, `src/main/mcp/ai-vision/main-script.ts`, `main-services.ts`: unchanged (public
  methods unchanged).
- Docs touched by the later `/document` step (not by this task): `doc/architecture/key-files.md` rows at `:32` (the
  classifier leaves `src/shared/board/board-publish.ts`), `:729-730` (publish and release engine rows gain the new
  files); `doc/architecture/overview.md:831` stays accurate.

## Message inventory (every user-visible text, where it ends up)

| Message / code | Flow | Before | After |
|----------------|------|--------|-------|
| `Invalid board publish request.` | Publish, list-files | `board-publish.ts location()` | `catalogBoardLocation` (`requireCommit: false`) |
| `Invalid board push request.` | Push, Release, list-push-files | `board-release.ts location()` | `catalogBoardLocation` (`requireCommit: true`) |
| `Invalid selected files.`, `Invalid pull-request option.`, `Invalid target branch.`, `Invalid commit message.`, `Invalid release notes.` | Push, Release | `location()` | `assertPushRequestFields` (same order, via `validateFields`) |
| `The board root must be a real folder.` | Push, Release | `location()` | release `location()` wrapper |
| `Invalid board id.` / `Board id must match the board folder name.` | all | shared `validateBoardPublishIdentity` | unchanged |
| `Catalog source <key> is not registered or is being removed.` | all | `assertSourceAvailable` | `requireRegisteredSource` (same text) |
| `The selected catalog source is unavailable.` / `The catalog source is not registered.` | Publish / Release | race-only `find` miss | removed (unreachable, Decision 6) |
| `Publish requires a local board folder.` / `Publish requires board-manifest.json.` | Publish | `assertLocalBoard` | unchanged |
| `Board id does not match the board folder.`, `Publish path must be "..."`, `Publish selection is invalid.`, `Invalid pull-request option.` | Publish | `validatePublishRequest` | unchanged |
| `The publish selection must include board-manifest.json.`, `board-manifest.json exceeds the 4 MiB size limit.`, `board-manifest.json has no "version"...` | Publish | inline | `selectedFiles` / `readManifest` helpers in `board-publish.ts` |
| `The .git directory cannot be published.`, `Unsafe publish path "..."`, `Path "..." traverses an unsafe directory.`, `Selected path "..." is no longer a regular file.`, `Unsupported publish path "..."`, `Git did not hash every selected file.`, `Invalid preserved index entry for "..."`, `Git did not return a valid board tree.` | Publish, Push, Release | `buildFolderTree` | `BoardTreeBuilder.buildFolderTree` |
| `Commit tree and parent must be full Git object ids.`, `The board folder tree has an unsupported entry.`, `Git did not return a valid commit.` | all | `buildCommit` | `BoardTreeBuilder.buildCommit` |
| `Invalid local board id.` | Publish, Release (via `buildCommit`) | `buildCommit` re-derivation | removed (unreachable: location proved it) |
| `The installed board path is missing from its pinned commit.`, `Tracked path "..." is not a regular file.` | Push, Release | `snapshot` | `BoardTreeBuilder.snapshotFolder` |
| `BOARD_PUBLISH_CONFLICT`: `The branch has an incompatible catalog.json entry.`; `catalog.json exceeds the 1 MiB size limit.` (plain) | Publish | `readCatalogAtTip` | `BoardTreeBuilder.readCatalogAtTip` |
| `BOARD_ID_TAKEN`: `Board id "<id>" is already published at "<path>".` | Publish | `publish` | `publish` (unchanged) |
| `BOARD_PUBLISH_CONFLICT`: `Catalog path "<p>" is already occupied with different content.` / `... conflicts with existing path "<o>".` | Publish | `publish` | `publish` (unchanged) |
| `BOARD_GIT_IDENTITY_MISSING`: `Git user.name and user.email must be configured before publishing.` | Publish, Push, Release | `requireIdentity` | `BoardTreeBuilder.requireIdentity` (also used for Push/Release, text unchanged) |
| `BOARD_PUSH_REJECTED`: `The catalog branch moved again. Refresh and try publishing once more.` | Publish | inline | `MOVED_AGAIN` in `board-publish.ts`, built by `BoardRemoteUpdate.push` |
| `BOARD_PUSH_REJECTED`: `The target branch moved again while pushing. Try again.` | Push; Release pull-request branch | inline | `PUSH_MOVED_AGAIN` in `board-release.ts` |
| `BOARD_PUSH_REJECTED`: `The target branch moved again while releasing. Try again.` | Release tag/branch push | inline | `RELEASE_MOVED_AGAIN` in `board-release.ts` |
| `The pushed board could not be linked: <m> Retry with the same content to recover.` / `The identical published content could not be linked: ...` | Publish | `refreshAndLink` catch | `BoardPublishService.link` catch |
| `The board was pushed, but its catalog link could not be completed: <m> Retry with the same content to link it.` | Publish | inner catch and outer catch (twice) | `notLinked()` applied at the same two places |
| `The publish commit was pushed to pull-request branch <b>, but pull-request creation failed: <m>.` | Publish | inner catch | same place (reachable only if `createBoardPullRequest` threw, which it does not today) |
| Publish link failures: `Catalog refresh did not produce a successful result.` (or the refresh error text); coded `BOARD_PUBLISH_CONFLICT` `The refreshed catalog does not contain this board at its published path.` / `The published board changed again before its local link could be installed.` | Publish | `refreshAndLink` | `LINK_ERRORS` in `board-publish.ts` (raised by `BoardRemoteUpdate.link`) |
| Release/Push link failures: `The remote operation succeeded, but catalog refresh failed: <m>. Retry to reconcile.`; `...the board is absent from the refreshed source catalog.`; `The remote board changed after push; local linking needs reconciliation.`; `The target branch changed after push; local linking needs reconciliation.`; `...index/pin linking failed: <m>. Retry to reconcile.` | Push, Release | `link` | `LINK_ERRORS` in `board-release.ts` |
| `The board is not present in the last successful catalog result.` | Push, Release | `requireBoardPath` | unchanged |
| `Release tag "<t>" already points to a different commit.` | Release | `release` | `release` (unchanged) |
| `The <what> succeeded, but board-manifest.json changed concurrently; reconcile the local manifest manually.` (`pull-request branch`, `remote release`) | Release | `writeManifestIfUnchanged` | unchanged |
| Result kinds `refused`, `conflict` (`remote`, `local`), `pull-request`, `done` | all | inline | `BoardRemoteUpdate.push` builds `{ kind: "refused" }`; the rest stay in the flows |

The Publish link-failure final text is the same triple-nested sentence as today (`link` wraps once, the inner catch
wraps, the outer catch wraps). It is ugly but it is the shipped text; changing it is out of scope. (Candidate follow-up
for the owner: wrap once.)

## Control-flow walk-through (before = `HEAD`, after = this plan)

`T` = tip, `R` = remote tree at the board path, `S` = snapshot tree, `B` = base tree.

### Publish

| Scenario | Before | After |
|----------|--------|-------|
| **Success** | build tree; `attempt 0`: tip, read catalog, id/path/obstruction checks, identity, commit, `push` ok, `pushed=true`, `refreshAndLink(false)` returns done; `finally` removes the temp index | tree built (temp index removed inside); attempt: same checks, identity, commit, `BoardRemoteUpdate.push` returns `undefined`, `pushed=true`, `link` returns `done` with the same fields |
| **Refused** (`[remote rejected]`) | catch: `pushed` false, classify `refused`, return `{kind:"refused"}` | `push` returns `{kind:"refused"}`, flow returns it; no retry |
| **Moved, then success** | catch: classify `moved`, `attempt++ > 0` false, loop re-runs: new tip, new commit, push ok | `push` returns `PushMoved`; `retryOnceWhenMoved` runs the attempt again (moves = 0); second attempt pushes ok |
| **Moved twice** | second `moved`: `attempt++ > 0` true, throw coded `BOARD_PUSH_REJECTED` (publish text); outer catch: `pushed` false, rethrow | second `PushMoved`: helper throws that marker's coded `BOARD_PUSH_REJECTED` (same text); outer catch rethrows (`pushed` false) |
| **Other push error** | classify `other`, rethrow raw | `pushRefspecs` rethrows raw; outer catch rethrows (`pushed` false) |
| **Identical content already published** | `sameId` and `currentTree === folderTree.tree`: `return refreshAndLink(..., true)` (not awaited, so the outer catch is bypassed; `pushed` is false anyway) | `return this.link(..., true)` inside `try`; its error reaches the outer catch with `pushed` false, rethrown unchanged: same text |
| **Conflict / obstruction** | coded `BOARD_PUBLISH_CONFLICT` / `BOARD_ID_TAKEN` thrown before any push | same, same order |
| **Pull request** | after the push: `pushed=true`, `createBoardPullRequest`, return `{kind:"pull-request",...}` | same; `pushed=true` set before it |
| **Link failure after push** | `refreshAndLink` wraps (`The pushed board could not be linked: ...`), inner catch (pushed) wraps with `notLinked`, outer catch wraps again | `BoardPublishService.link` wraps, the inner catch wraps with `notLinked`, the outer catch wraps again: identical string |
| **"Pushed but not linked, retry with the same content"** | rerun finds `sameId` and equal tree at the tip: `refreshAndLink(true)` links without a second push | unchanged: same checks in the same order |

### Push

| Scenario | Before | After |
|----------|--------|-------|
| **Success** | loop: snapshot, tip, `R`; `R !== S`, `R === B`: identity, commit, push ok, `link` returns done | `planFolderUpdate` returns `ahead`; identity, commit, push, `link`, `done` |
| **Remote already equals local** | `R === S`: `link(..., remoteTree=S, ...)`, done | plan `same`: `link` with `tree: S`, done |
| **Refused** | classify `refused`: `{kind:"refused"}` | `{kind:"refused"}` |
| **Moved, then success** | `attempt++ > 0` false: loop again (fresh snapshot, tip, commit; `base` and `rebases` kept) | `PushMoved`, attempt reruns; `state` outside the closure keeps `base` and `rebases` |
| **Moved twice** | coded `BOARD_PUSH_REJECTED` `...while pushing. Try again.` | same error from the marker |
| **Conflict / rebase** | `R !== B`: `pathChanges`; if `!B \|\| !R \|\| rebases++ >= 2 \|\| !updateFolderToTip(...)` return `{kind:"conflict", remote, local}`; else `base = T; continue` (not counted as an attempt) | identical condition in `planFolderUpdate`; rebase loops inside the plan without consuming an attempt |
| **Pull request** | push to `persephone/...` branch, `createBoardPullRequest`, `{kind:"pull-request"}` | same |
| **Link failure** | thrown inside the old `try`, so it was also classified (Decision 8); text did not match, so it propagated | thrown after the push outcome; propagates with the same text |

### Release

| Scenario | Before | After |
|----------|--------|-------|
| **Success (new commit + tag)** | snapshot with manifest override, tip, `R !== S`, `R === B`: identity, commit, (no PR), identity, remote tag check, local tag, atomic push of branch + tag ok, `writeManifestIfUnchanged("remote release")`, `link`, `{kind:"done",...,tag}` | same sequence in the same order (`planFolderUpdate` returns `ahead`) |
| **Tag-only** (`R === S`) | `commit = tip`; skip PR even if requested; tag; push only the tag; manifest write; link | plan `same`; `tagOnly`; PR block skipped; same tag path |
| **Refused** (tag or PR push) | classify `refused`: `{kind:"refused"}` | `push` returns `{kind:"refused"}` |
| **Moved, then success** | `attempt++ === 0`: `continue` (whole iteration reruns) | `PushMoved` from either push site; helper reruns the attempt once |
| **Moved twice** | PR site: `...while pushing...`; tag site: `...while releasing...`; shared counter | each site passes its own `movedAgain` text; one counter in the helper |
| **Push landed but errored** | catch: `after = remoteTag(...)` (errors swallowed), `branchContainsCommit = tagOnly \|\| await remoteBranchContains(...)` (errors propagate); if `after === commit && branchContainsCommit` fall through as success, else classify | `didLand` runs first inside `pushRefspecs`'s catch with the same two reads; `true` returns `pushed` and the flow continues to the manifest write and link; `false` classifies (`refused` / `moved` / rethrow) |
| **Conflict / rebase** | same block as Push, returns `{kind:"conflict",...}` or rebases | same `planFolderUpdate` |
| **Pull request** | `request.pullRequest && !tagOnly`: push PR branch (classify), `createBoardPullRequest`, `writeManifestIfUnchanged("pull-request branch")`, return | same, inside the `!tagOnly` block after the commit |
| **Link failure** | `link` throws one of the four texts; manifest already updated on disk (the write precedes the link) | same order: manifest write, then `link`; same four texts |
| **Tag already points elsewhere** | `Release tag "<t>" already points to a different commit.` before any push | same, same position (after identity, before the local tag) |

## Concerns / Open questions

None open; decisions above. Items for the reviewer:

1. **Post-push errors are no longer classified in Push** (Decision 8). Only behaviour change; it can only matter if a
   link error text contains `[rejected]`/`[remote rejected]`.
2. **Source lookup race messages removed** (Decision 6), unreachable under one lookup.
3. **Strict `pathTree`** (Decision 3): only differs on a case-folded `ls-tree` match.
4. **`didLand` ordering.** `remoteBranchContains` must stay evaluated unconditionally when not tag-only.
5. **`retryOnceWhenMoved` and closure state.** `state`, `pushed`, `manifest` live outside the attempt; do not move them
   inside, or a retry would reset the rebase budget and the `pushed` flag.
6. **Double wrap in Publish** is preserved on purpose; do not "fix" it in this task.
7. **Guardrail 3 / file size.** If `planFolderUpdate` and the two flows leave `board-release.ts` above about 250 lines,
   move `updateFolderToTip` + `planFolderUpdate` into a `BoardFolderSync` collaborator rather than growing the file.
8. **No new bridge API** (guardrail 6): nothing under `window.persephone` changes, so `BOARD_BRIDGE_VERSION` is untouched.
9. Roadmap epic 2.1 later reworks `CatalogService` guards, `RELEASE_TAG`, and checkout's location (`board-checkout.ts`);
   none is touched here.

## Acceptance criteria

- [x] `src/main/git/git-push.ts` exists with `classifyPushRejection`, `pushRefspecs`, `PushMoved`, `retryOnceWhenMoved`;
      it imports only `./git-runner`; `classifyBoardPushRejection` and `PushRejection` are gone from
      `src/shared/board/board-publish.ts` and nothing else referenced them.
- [x] `board-location.ts`, `board-tree-builder.ts`, `board-remote-update.ts` exist; `CatalogService.requireRegisteredSource`
      exists and `assertSourceAvailable` delegates to it.
- [x] `BoardPublishService` exposes only `listPublishFiles`, `setGitIdentity`, `publish`; `BoardReleaseService` only
      `listBoardPushFiles`, `push`, `release`. Neither file imports the other.
- [x] `grep` shows one call to `classifyPushRejection` (in `pushRefspecs`), one `attempt` counter (in
      `retryOnceWhenMoved`), one post-push link (`BoardRemoteUpdate.link`), one `pathTree`, one `treeEntry` parser
      call set (all through `parseTreeEntry`).
- [x] `board-publish.ts` is about 150 lines (from 330) and `board-release.ts` about 230 (from 357); every new file has one job.
- [x] Wire results `BoardPushResult`, `BoardReleaseResult`, `PublishGitBoardResult` and codes `BOARD_PUSH_REJECTED`,
      `BOARD_PUBLISH_CONFLICT`, `BOARD_ID_TAKEN`, `BOARD_GIT_IDENTITY_MISSING` unchanged; every row in the message
      inventory is identical (diff the literals).
- [x] `npm run typecheck` (strict gate) and `npm run lint` pass, including the import zones.
- [x] Live check (Claude, via the main-script scope against a throwaway test catalog source, not a real catalog):
      Publish a new board; Publish identical content again (link only); Push a change; Push a conflicting remote change
      (conflict result) and a non-overlapping one (rebase); Release (new commit + tag) and a tag-only Release; a refused
      push (protected branch) returns `refused`; `pushed but not linked` recovery (break the refresh once, retry with
      the same content). Index and pin end up identical to a pre-change run.
- [x] No unit tests added (project rule).

## Files changed

| File | Change |
|------|--------|
| `src/main/git/git-push.ts` | **new**: `classifyPushRejection`, `pushRefspecs`, `PushMoved`, `retryOnceWhenMoved` |
| `src/main/board-catalog/board-location.ts` | **new**: `CatalogBoardLocation`, `catalogBoardLocation` |
| `src/main/board-catalog/board-tree-builder.ts` | **new**: `BoardTreeBuilder` / `boardTreeBuilder` |
| `src/main/board-catalog/board-remote-update.ts` | **new**: `BoardRemoteUpdate` / `boardRemoteUpdate`, `LinkErrors`, `RemotePushOptions` |
| `src/main/board-catalog/board-publish.ts` | shrinks to the Publish flow; uses the four collaborators |
| `src/main/board-catalog/board-release.ts` | shrinks to Push and Release; `planFolderUpdate`, `target`, field check |
| `src/main/board-catalog/catalog-service.ts` | `requireRegisteredSource`; `assertSourceAvailable` delegates |
| `src/main/board-catalog/board-publish-review.ts` | type import renamed to `CatalogBoardLocation` from `./board-location` |
| `src/shared/board/board-publish.ts` | delete `PushRejection` and `classifyBoardPushRejection` |

## Files that need NO changes

- `src/main/board-catalog/board-checkout.ts` (own location, Decision 5; epic 2.1), `catalog-repository.ts`,
  `host-pull-request.ts`, `refresh-flow.ts`, `result-store.ts`, `source-registry.ts`, `catalog-operation-queue.ts`,
  `catalog-scheduler.ts`, `board-branch-ref.ts`, `board-index-store.ts` (consumed as US-2330 leaves it).
- `src/main/git/git-runner.ts`, `git-output.ts`, `git-temp-index.ts` (consumed as US-2329/US-2330 leave them).
- `src/ipc/main/board-handlers.ts`, `src/main/mcp/ai-vision/main-script.ts`, `main-services.ts` (public methods unchanged).
- All of `src/renderer/` and `src/shared/` apart from the one deletion above (the wire types are untouched).
- `assets/guides/`, `qa/`: no user-facing behaviour or text changes.
