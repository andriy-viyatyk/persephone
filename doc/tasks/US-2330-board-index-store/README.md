# US-2330: One private board index store (temp index, omissions, backup/restore, pin)

**Epic:** [EPIC-235: Main Git plumbing](../../epics/EPIC-235.md)
**Finding:** CAT-5 ([area report 01](../../reviews/refactoring-2026-12/01-board-catalogs.md))
**Status:** Done (EPIC-235, 2026-12-10)
**Order:** second task of the epic. It builds on [US-2329](../US-2329-main-git-runner/README.md) (`runGit`,
`parseNulList`, `isGitObjectId`, `catalogGitTarget`, `boardIndexTarget`, `BoardIndexTarget`, all in
`board-index-location.ts` at the end of US-2329). US-2331 (tree builder, remote update) then calls `installIndex` from
its shared link step.

## Goal

Make one module own the private board index: a generic temp-index helper in `src/main/git/`, and
`src/main/board-catalog/board-index-store.ts`, which replaces `board-index-location.ts` and `board-index-omissions.ts`
and adds `refreshIndex` and `installIndex`. Install/adopt, recorded-index repair, publish link and release link all call
it, so the backup-and-restore behaviour, the stat-cache refresh rule and the temp-file naming exist once.

## Background

Guardrails that apply (see [agents-common.md](../../agents-common.md) and review §6): 3 (god files only shrink:
`board-checkout.ts`, `board-publish.ts`, `board-release.ts` must each get shorter), 4 (owners named below), 8 (a rule
used twice gets a name), 9 (extract on the second copy), 5 (import direction: `src/main/git/` never imports
`board-catalog/`).

### What exists today (verified against `HEAD`, 2026-12-10)

"Read the tree into a temp index, mark ZIP omissions, (refresh), rename into place, move the pin" has three
implementations. Line numbers are `HEAD`, before US-2329 edits.

| Copy | Where | Backup + restore | Stat refresh | Temp name |
|------|-------|------------------|--------------|-----------|
| `installBoardIndexAndPin(target, commit, tree, manifestText)` | `board-index-omissions.ts:30-56`; called from `board-publish.ts:317` (`refreshAndLink`) and `board-release.ts:338` (`link`) | yes | no | `${index}.${pid}.${Date.now()}.link`, `.backup` |
| `adopt` | `board-checkout.ts:137-154` | no (deletes the installed index on failure) | yes, then `readStatus` on the temp index | `.tmp` |
| `ensureIndex` (index missing branch) | `board-checkout.ts:344-356` | no (removes only the temp file on failure) | yes | `.tmp` |

More copies of the same rules:

- `refreshIndex` (`update-index -q --refresh`, rethrow unless the message matches `needs update|needs merge`):
  `board-checkout.ts:393-398`, inline at `board-release.ts:301-302` (`updateFolderToTip`). `readStatus`
  (`board-checkout.ts:400`) calls `this.refreshIndex(location)` first.
- ENOENT test `error && typeof error === "object" && "code" in error && error.code === "ENOENT"`: twice in
  `board-index-omissions.ts` (`markBoardIndexOmissions`, `installBoardIndexAndPin`).
- Temp-index names: `board-checkout.ts:137`, `:346`; `board-publish.ts:182` (`.publish`), `:248` (`.commit`);
  `board-index-omissions.ts:31-32`. All use `${pid}.${Date.now()}` with no counter, so two temp files created in the same
  millisecond by the same process and with the same purpose would collide. `board-publish-review.ts:20,63` makes
  `path.join(<mkdtemp folder>, "index")`; that is a throwaway folder, not a sibling of a board index, so it is not a
  copy of this rule and stays as it is.
- `installBoardIndexAndPin` creates the parent folder only after `read-tree` has written the temp file
  (`fs.mkdir` is after the `read-tree`). It works today only because every caller reaches it after `ensureIndex` has
  already created `catalog.git/board-index/`. The helper creates the folder first.
- Both `board-checkout.ts` copies create `catalog.git/board-index/` before `read-tree`.

### State of US-2329 this task plans against (end state of that document)

`board-index-location.ts` exports `boardIndexLocation`, `resolveBoardIndexPin` (using `runGit` and `isGitObjectId`),
`catalogGitTarget(location)`, `boardIndexTarget(location)` and the single `BoardIndexTarget`
(`{ repo, root: string, index, pin }`). `board-index-omissions.ts` exports `markBoardIndexOmissions` (using `runGit` and
`parseNulList`) and `installBoardIndexAndPin`. `src/main/git/git-runner.ts` exports `runGit(target, args, options)`,
`GitTarget` (`{ repo, root?, index? }`) and `GitRunOptions` (`noLazyFetch` is required). `src/main/git/git-output.ts`
exports `parseNulList`. Verify these names before starting; if US-2329 shipped a different spelling, use its names.

### Design decisions (owners per guardrail 4)

| Rule | Owner | Notes |
|------|-------|-------|
| Name, create and clean up a temp index file | `src/main/git/git-temp-index.ts`: `tempIndexPath`, `withTempIndex` | generic; imports only `node:fs/promises` and `node:path` |
| Where the private index and pin of a board root live (`catalog.git/board-index/<sha256(root key)>`, `refs/persephone/installed/<sha256>`), the pin resolver, the `BoardIndexTarget` shape and target helpers | `src/main/board-catalog/board-index-store.ts` | moved unchanged from `board-index-location.ts` |
| ZIP omissions marked skip-worktree | `board-index-store.ts` `markBoardIndexOmissions` | moved unchanged from `board-index-omissions.ts` |
| Stat-cache refresh that tolerates `needs update` / `needs merge` | `board-index-store.ts` `refreshIndex` | replaces `board-checkout.ts` `refreshIndex` and the inline copy in `board-release.ts` |
| Install a tree as the private index, with backup, restore and the pin move | `board-index-store.ts` `installIndex` | built from `installBoardIndexAndPin`; no other file builds a board index |
| "Is this error a missing file" | private `isNotFound(error)` in `board-index-store.ts` | two uses in the file today; named once |

The store owns board rules (pins, omissions), so it stays in `board-catalog/`; the temp-file helper has no board
knowledge, so it is in `git/` (epic design). The helper's signature is fixed by the epic: `tempIndexPath(index, purpose)`
and `withTempIndex(index, purpose, fn)`.

## Implementation plan

Do the steps in order; each keeps the app compiling.

### 1. `src/main/git/git-temp-index.ts` (new)

```ts
import fs from "node:fs/promises";
import path from "node:path";

let counter = 0;

/** A unique sibling of `index` for a short-lived temporary index: `<index>.<pid>.<time>.<counter>.<purpose>`. */
export function tempIndexPath(index: string, purpose: string): string {
    counter += 1;
    return `${index}.${process.pid}.${Date.now()}.${counter}.${purpose}`;
}

/**
 * Run `fn` with a temporary index file next to `index`. The parent folder is created first; the temporary file is
 * removed afterwards, whether `fn` returns or throws (a callback that renamed it into place leaves nothing to remove).
 */
export async function withTempIndex<T>(index: string, purpose: string, fn: (tempPath: string) => Promise<T>): Promise<T> {
    const tempPath = tempIndexPath(index, purpose);
    await fs.mkdir(path.dirname(index), { recursive: true });
    try { return await fn(tempPath); }
    finally { await fs.rm(tempPath, { force: true }).catch((): undefined => undefined); }
}
```

Nothing from `board-catalog/` or `src/shared/board/` is imported. This file is new; US-2329 already listed
`src/main/git` for the strict-folder gate (`scripts/typecheck-strict.mjs`), so the file must be strict-clean too (it is:
no nullable values).

### 2. `src/main/board-catalog/board-index-store.ts` (new; delete `board-index-location.ts` and `board-index-omissions.ts`)

Create the file from the two old files, `git mv board-index-location.ts board-index-store.ts` first so history follows
the larger half. Contents, in this order:

1. Imports: `createHash`, `fs` (`node:fs/promises`), `path`, `type BoardRoot`, `boardZipOmissionPaths`
   (`../../shared/board/board-checkout`), `runGit`, `type GitTarget` (`../git/git-runner`), `parseNulList`
   (`../git/git-output`), `isGitObjectId`, `tempIndexPath`, `withTempIndex` (`../git/git-temp-index`).
2. `INSTALLED_NAMESPACE`, `BoardIndexTarget`, `boardIndexLocation`, `catalogGitTarget`, `boardIndexTarget`,
   `resolveBoardIndexPin`: moved from `board-index-location.ts` exactly as US-2329 leaves them.
3. `markBoardIndexOmissions`: moved from `board-index-omissions.ts` exactly as US-2329 leaves them (with the private
   `isNotFound` replacing the inline test).
4. New `refreshIndex` and `installIndex`.

```ts
function isNotFound(error: unknown): boolean {
    return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT";
}

/** Everything a Git command needs to work against a board's private index (no pin). */
type BoardIndexFiles = Pick<BoardIndexTarget, "repo" | "root" | "index">;

/** Refresh the stat cache of the index. A `needs update` / `needs merge` report is the normal "files differ" answer, not a failure. */
export async function refreshIndex(target: BoardIndexFiles): Promise<void> {
    try { await runGit(target, ["update-index", "-q", "--refresh"], { noLazyFetch: true }); }
    catch (error) {
        if (!/needs update|needs merge/i.test(errMessage(error))) throw error;
    }
}

export interface InstallIndexOptions {
    commit: string;
    tree: string;
    manifestText: string;
    /** Refresh the stat cache of the new index before it is installed. Default false. */
    refresh?: boolean;
}

/** Build the private board index in a temp file, replace the installed one, then move the pin. A failure after the replace restores the previous index. */
export async function installIndex(target: BoardIndexTarget, options: InstallIndexOptions): Promise<void> {
    const backup = tempIndexPath(target.index, "backup");
    let hadIndex = false;
    let installed = false;
    try {
        try { await fs.copyFile(target.index, backup); hadIndex = true; }
        catch (error) { if (!isNotFound(error)) throw error; }
        await withTempIndex(target.index, "link", async (tempPath) => {
            const temporary = { ...target, index: tempPath };
            await runGit(temporary, ["read-tree", options.tree], { noLazyFetch: true });
            await markBoardIndexOmissions(temporary, options.manifestText);
            if (options.refresh) await refreshIndex(temporary);
            await fs.rename(tempPath, target.index);
            installed = true;
        });
        await runGit(target, ["update-ref", target.pin, options.commit], { noLazyFetch: true });
    } catch (error) {
        if (installed) {
            if (hadIndex) await fs.rename(backup, target.index).catch(() => fs.copyFile(backup, target.index));
            else await fs.rm(target.index, { force: true });
        }
        throw error;
    } finally {
        await fs.rm(backup, { force: true }).catch((): undefined => undefined);
    }
}
```

Add `import { errMessage } from "../../shared/utils";`. `installBoardIndexAndPin` is deleted (replaced, not kept as a
wrapper). The body is the old one with three differences, all deliberate: (a) the temp file goes through
`withTempIndex`, so the parent folder exists before `read-tree` and the temp file is removed in one place;
(b) `refresh` is an option; (c) names are unique per call (counter). `installed` is set inside the callback after the
rename, so a rename that fails does not restore anything, exactly as before.

`refreshIndex` takes `BoardIndexFiles`; `GitTarget`'s optional `root` would not satisfy `markBoardIndexOmissions`
either, so both take the three-field shape. `BoardIndexTarget` is assignable to it, so callers pass
`boardIndexTarget(location)`.

Delete `src/main/board-catalog/board-index-location.ts` and `board-index-omissions.ts` after the move.

### 3. `board-checkout.ts`

Imports: replace the two index imports and `markBoardIndexOmissions` with
`import { boardIndexLocation, boardIndexTarget, catalogGitTarget, installIndex, refreshIndex, resolveBoardIndexPin } from "./board-index-store";`
(`catalogGitTarget` and `boardIndexTarget` are already imported after US-2329; only the module name changes).
Remove the private `refreshIndex` method (`:393-398`).

**`readStatus`**

```ts
// before
await this.refreshIndex(location);
// after
await refreshIndex(boardIndexTarget(location));
```

**`adopt`** (after the `indexExists && pinnedCommit === target.commit` fast path, which is unchanged)

```ts
// before
const tempIndex = `${location.index}.${process.pid}.${Date.now()}.tmp`;
const temporary = { ...location, index: tempIndex };
let indexInstalled = false;
try {
    await fs.mkdir(path.dirname(location.index), { recursive: true });
    await this.raw(temporary, true, ["read-tree", target.treeHash]);
    await markBoardIndexOmissions({ repo: temporary.repo, root: temporary.root.path, index: temporary.index }, target.rawManifest ?? "");
    await this.refreshIndex(temporary);
    const changes = await this.readStatus(temporary, target.commit, target.treeHash);
    await fs.rename(tempIndex, location.index);
    indexInstalled = true;
    await this.raw(location, true, ["update-ref", location.pin, target.commit]);
    return { kind: "adopted", tag: target.tag ?? release.tag, commit: target.commit, treeHash: target.treeHash, changes };
} catch (error) {
    await fs.rm(tempIndex, { force: true }).catch((): undefined => undefined);
    if (indexInstalled) await fs.rm(location.index, { force: true }).catch((): undefined => undefined);
    throw error;
}

// after
await installIndex(boardIndexTarget(location), { commit: target.commit, tree: target.treeHash, manifestText: target.rawManifest ?? "" });
const changes = await this.readStatus(location, target.commit, target.treeHash);
return { kind: "adopted", tag: target.tag ?? release.tag, commit: target.commit, treeHash: target.treeHash, changes };
```

**Ordering difference and why `changes` is the same.**

- Today `readStatus` ran on the temp index before the rename and the pin move. Now it runs after `installIndex`, on the
  installed index. `readStatus` is `refreshIndex` + `diff-files --name-status -z` + `ls-files --others ...`; the first two
  read only the index and the work tree, the third reads the work tree and the index's tracked set. The installed file
  has the same entries (same `read-tree`, same skip-worktree marks) as the temp file had, so the three outputs are the
  same. The pin does not take part in any of the three commands.
- The explicit `refreshIndex(temporary)` before `readStatus` was redundant: `readStatus` starts with its own refresh.
  `refresh` is therefore left at its default (false) here, which removes one process spawn and changes no result. If a
  reviewer prefers literal equivalence, pass `refresh: true`; the status is the same either way.
- A concurrent writer is not a concern: `adopt` runs inside `catalogOperationQueue.runRootAndSource`, as before.

**Failure behaviour.**

| Failure point | Before | After |
|---------------|--------|-------|
| `read-tree`, omissions, rename | temp file removed; previous index and pin untouched | same (`withTempIndex` removes the temp file; nothing was installed) |
| `update-ref` (pin) fails | the installed index is deleted (the old index is lost); old pin kept | **the previous index is restored from the backup** (or removed when there was none); old pin kept |
| `readStatus` fails | temp removed; previous index and pin untouched | the new index and the new pin are in place and consistent; the error is thrown |

Decisions:

1. **Pin failure: keep `installIndex`'s restore.** It is strictly safer than deleting. The index returns to the state that
   matches the still-unchanged pin; `ensureIndex` would otherwise have to rebuild a deleted one. Restoring needs the
   backup `installIndex` now takes for every caller, one `copyFile` of a small file.
2. **`readStatus` failure: accept the new state.** `readStatus` runs plain Git read commands against a repository the
   same operation just wrote to; it fails only on an I/O or Git installation problem. The state left behind is
   self-consistent (index tree, pin and `installedBoards.json` entry written by the caller on success are the only
   three places that name the version; on this error the caller does not update the entry, but a retry of `adopt` sees
   `indexExists && pinnedCommit === target.commit` and returns the fast-path status without rebuilding). The work tree
   was never touched by `adopt`. This is a smaller blast radius than the old delete, which could leave a pin without an
   index. If the reviewer wants the old "nothing changes" guarantee for this case, the alternative is a
   `readStatus`-before-install hook on `installIndex`; it is rejected because it adds a callback to a function that
   exactly one caller would use.
3. The returned object is built from the same fields; `changes` keeps its type.

`fs` and `path` stay imported (both are used elsewhere in the file).

**`ensureIndex`** (index missing branch; the "index exists" branch is unchanged)

```ts
// before
if (indexExists) {
    ...unchanged...
} else {
    const resolved = await this.resolve(location, { kind: "commit", commit }, false);
    if (resolved.treeHash !== treeHash) throw new Error("Recorded commit no longer resolves to the recorded board tree.");
    const tempIndex = `${location.index}.${process.pid}.${Date.now()}.tmp`;
    const temporary = { ...location, index: tempIndex };
    await fs.mkdir(path.dirname(location.index), { recursive: true });
    try {
        await this.raw(temporary, true, ["read-tree", treeHash]);
        const omissionManifest = resolved.rawManifest
            ?? await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8").catch(() => "");
        await markBoardIndexOmissions({ repo: temporary.repo, root: temporary.root.path, index: temporary.index }, omissionManifest);
        await this.refreshIndex(temporary);
        await fs.rename(tempIndex, location.index);
    } catch (error) { await fs.rm(tempIndex, { force: true }).catch((): undefined => undefined); throw error; }
}
await this.raw(location, true, ["update-ref", location.pin, commit]);

// after
if (indexExists) {
    ...unchanged...
    await this.raw(location, true, ["update-ref", location.pin, commit]);
    return;
}
const resolved = await this.resolve(location, { kind: "commit", commit }, false);
if (resolved.treeHash !== treeHash) throw new Error("Recorded commit no longer resolves to the recorded board tree.");
const manifestText = resolved.rawManifest
    ?? await fs.readFile(path.join(location.root.path, "board-manifest.json"), "utf8").catch(() => "");
await installIndex(boardIndexTarget(location), { commit, tree: treeHash, manifestText, refresh: true });
```

- The existing statement order for the "exists" branch is kept: the two `rev-parse` checks, then the unconditional pin
  move. The pin is still moved on every call (`ensureIndex` is the repair path that re-asserts it).
- In the missing branch the pin move now happens inside `installIndex` (after the rename), which is the same point as
  today's trailing `update-ref`. One `update-ref` call, no duplicate.
- `refresh: true` keeps today's refresh. The manifest text is read before the temp index is built instead of between
  `read-tree` and the refresh; both read-only, no observable difference.
- Failure: a failed pin move now removes the just-installed index (no previous one existed) instead of leaving an index
  with the old pin. The next call to `ensureIndex` rebuilds it; strictly safer.
- `ensureIndex` is called from `currentCheckout` under the same queue lock as before.

### 4. `board-publish.ts`

- Import: `import { boardIndexLocation, boardIndexTarget, installIndex } from "./board-index-store";` (replaces the two
  separate imports at `:20`, `:22`) and `import { tempIndexPath, withTempIndex } from "../git/git-temp-index";`.
- `refreshAndLink` (`refresh` stays unset: see "Link refresh decision"):

```ts
// before
await installBoardIndexAndPin(boardIndexTarget(location), commit, tree, manifestText);
// after
await installIndex(boardIndexTarget(location), { commit, tree, manifestText });
```

- `buildFolderTree` (it returns the index path to its caller, which removes it, so it cannot use `withTempIndex`; only
  the name goes through the helper). Keep the `fs.mkdir` and the `catch` cleanup as they are:

```ts
// before
const index = `${location.index}.${process.pid}.${Date.now()}.publish`;
// after
const index = tempIndexPath(location.index, "publish");
```

- `buildCommitAtLocation` (the whole body already is "make a temp index, work, remove it", so this is a direct swap;
  the callback body is the same lines, indented one level):

```ts
// before
const index = `${location.index}.${process.pid}.${Date.now()}.commit`;
const temporary = { ...location, index };
try {
    await fs.mkdir(path.dirname(index), { recursive: true });
    await this.run(temporary, ["read-tree", tip]);
    ...
    return commit;
} finally { await fs.rm(index, { force: true }).catch((): undefined => undefined); }

// after
return withTempIndex(location.index, "commit", async (index) => {
    const temporary = { ...location, index };
    await this.run(temporary, ["read-tree", tip]);
    ...
    return commit;
});
```

  Do not change anything else in either builder; US-2331 moves them into the tree builder and will re-point
  `buildFolderTree`'s caller cleanup there. `fs` and `path` remain imported (used by `buildFolderTree`,
  `refreshAndLink`).

### 5. `board-release.ts`

- Import: `import { boardIndexLocation, boardIndexTarget, installIndex, refreshIndex, resolveBoardIndexPin } from "./board-index-store";`
  (replaces `:18` and `:22`).
- `link`:

```ts
// before
await installBoardIndexAndPin(boardIndexTarget(location), commit, tree, manifestText);
// after
await installIndex(boardIndexTarget(location), { commit, tree, manifestText });
```

- `updateFolderToTip`:

```ts
// before
try { await this.run(location, ["update-index", "-q", "--refresh"]); }
catch (error) { if (!/needs update|needs merge/i.test(errMessage(error))) throw error; }
// after
await refreshIndex(boardIndexTarget(location));
```

  `errMessage` stays imported (used elsewhere in the file; confirm with a grep and drop the import only if unused).
  The old call had no deadline and `noLazyFetch` true; `refreshIndex` is the same.

### 6. Importers to update (complete list, from grep on 2026-12-10)

| File | Reference | Action |
|------|-----------|--------|
| `src/main/board-catalog/board-checkout.ts` | `boardIndexLocation`, `resolveBoardIndexPin`, `markBoardIndexOmissions` | step 3 |
| `src/main/board-catalog/board-publish.ts` | `boardIndexLocation`, `installBoardIndexAndPin` | step 4 |
| `src/main/board-catalog/board-release.ts` | `boardIndexLocation`, `resolveBoardIndexPin`, `installBoardIndexAndPin` | step 5 |
| `src/main/board-catalog/board-publish-review.ts` | none (its `index` is a throwaway folder; it passes its own `{ repo, root, index }` literal to `runGit`) | no change |
| `doc/architecture/key-files.md` | names `board-index-location.ts` / `board-index-omissions.ts` | updated by `/document` at completion |
| `doc/epics/EPIC-229.md` | historical references | leave (history) |

Verification grep, expected empty:
`rg "board-index-location|board-index-omissions|installBoardIndexAndPin" src` and
`rg "process\.pid" src/main/board-catalog` (every temp-index name now comes from `tempIndexPath`; the remaining
`process.pid` matches elsewhere in `src/main` are unrelated). Also `rg "update-index.*--refresh" src/main/board-catalog`
must show only `board-index-store.ts`.

### 7. Link refresh decision

**Keep each caller's current behaviour: publish and release link do not refresh (`refresh` omitted).** Reasons:

- Today neither calls refresh; the work tree is unchanged by publish/release, so the stat cache refresh buys nothing the
  next status read does not do itself (`readStatus` always starts with `refreshIndex`).
- A refresh walks every tracked file's stat entry; on a large board folder it is an extra pass inside the operation
  lock that a user waits for, with no observable effect.
- It would be harmless, not beneficial, so the conservative choice wins. The option exists because `ensureIndex` needs
  it (today's behaviour).

### 8. Verification (no unit tests; per the project rule)

1. `npm run typecheck` and `npm run lint` (the `src/main/git` zone must hold: `git-temp-index.ts` imports nothing from
   `board-catalog/`).
2. The greps in step 6.
3. Live check in the running dev Persephone through MCP (each path of the store):
   - Install a release of a published board (the `adopt` path through install): confirm status shows no changes, and
     `catalog.git/board-index/` holds exactly one file per installed root and no `*.link`, `*.backup`, `*.tmp`,
     `*.publish`, `*.commit` leftovers.
   - Re-run adopt for another version of an already installed board (index exists, pin differs): the backup path; confirm
     the pin (`git --git-dir=<catalog.git> for-each-ref refs/persephone/installed/`) moved and no backup file remains.
   - Delete the board's index file by hand, then open the board's checkout status: `ensureIndex` rebuilds it
     (missing-index branch with `refresh: true`) and the pin is re-asserted.
   - Push or Publish a change on a local board, then Release one: both link steps call `installIndex`; the index and pin
     point at the new commit, no temp leftovers.
   - A Release where the remote changed only `versions-manifest.json` exercises `updateFolderToTip` (`refreshIndex`).
4. Failure paths are verified by reading: pin-move failure in `installIndex` restores the backup (`catch` branch), and
   `withTempIndex` removes the temp file on a throw.

## Concerns / Open questions

All resolved; recorded so the reviewer knows the intent.

1. **`adopt` status moves after the install** (decision 1/2 above). Result is the same value; the failure table lists the
   one changed outcome (a `readStatus` failure leaves a consistent new state instead of the old one). If the user
   prefers literal old behaviour for that case, say so; the cost is a hook parameter.
2. **`adopt` and `ensureIndex` now take a backup.** One extra file copy of a small index per install; restore on pin
   failure. No new files remain (`finally` removes it).
3. **Counter in the temp name.** `<index>.<pid>.<time>.<counter>.<purpose>`: only the shape changes, and temp files never
   outlive the call, so no stored name matters. Stale temp files from a crashed run (old and new naming) sit next to the
   index; nothing reads them, and nothing in this task cleans them (as today).
4. **`tempIndexPath(index, purpose)` takes the index path, not the target** (the finding wrote `target`); the epic design
   fixes this signature so `src/main/git/` stays free of board types.
5. **`buildFolderTree` keeps a manual lifecycle** because it hands the index path to its caller; this is the only temp
   index not under `withTempIndex`, and US-2331 owns the restructure.
6. **Merging the two files** is a straight move; no behaviour change besides the options above. `board-index-location.ts`
   had no importer outside `board-catalog/`.
7. **Out of scope (do not start):** tree builder, push-with-retry, Publish/Push/Release restructuring (US-2331);
   `CatalogService` guards and the other CAT findings (epic 2.1); stale temp-file cleanup.
8. **Documentation at completion** (not part of implementation): `/document` updates
   `doc/architecture/key-files.md` (rows naming the two deleted files, and the new `git-temp-index.ts`) and
   `doc/architecture/folder-structure.md` if it lists `src/main/git/` files. No user-facing text changes: no
   translations, no `/userdoc`.

## Risk areas for the reviewer

- `installIndex` against the old `installBoardIndexAndPin`: same backup, same restore conditions
  (`installed` set only after the rename succeeds), same `finally` cleanup; the new parts are `withTempIndex`,
  `refresh`, and the pin move being after the callback instead of inside the `try` block.
- `adopt`: the failure table above, and that `changes` still comes from `readStatus` on a refreshed index.
- `ensureIndex`: the missing branch must still move the pin exactly once, and the existing-index branch still moves it
  after the two `rev-parse` checks.
- The on-disk layout and ref namespace: `boardIndexLocation` and `INSTALLED_NAMESPACE` are moved byte for byte.
- That no `Date.now()`-based index name remains outside `board-publish-review.ts`.
- Strict-folder gate on `src/main/git` with the new file.

## Acceptance criteria

- [x] `src/main/git/git-temp-index.ts` exists with `tempIndexPath` and `withTempIndex`, importing nothing from
      `board-catalog/` or `src/shared/board/`.
- [x] `src/main/board-catalog/board-index-store.ts` exists and exports `boardIndexLocation`, `resolveBoardIndexPin`,
      `catalogGitTarget`, `boardIndexTarget`, `BoardIndexTarget`, `markBoardIndexOmissions`, `refreshIndex`,
      `installIndex`; `board-index-location.ts` and `board-index-omissions.ts` are deleted; `installBoardIndexAndPin` is
      gone.
- [x] `adopt`, `ensureIndex`, publish `refreshAndLink` and release `link` call `installIndex`; `readStatus` and
      `updateFolderToTip` call `refreshIndex`; `board-checkout.ts` has no private `refreshIndex` and no hand-built
      temp-index name.
- [x] Every temp-index name comes from `tempIndexPath` / `withTempIndex` (except `board-publish-review.ts`'s throwaway
      folder).
- [x] `catalog.git/board-index/<sha256(root key)>` and `refs/persephone/installed/` are unchanged; wire results,
      coded errors and messages are identical.
- [x] `board-checkout.ts`, `board-publish.ts` and `board-release.ts` are each shorter than before this task.
- [x] `npm run typecheck` and `npm run lint` pass.
- [x] The live checks in step 8 behave as before and leave no temp files (user to verify).

## Files Changed

| File | Change |
|------|--------|
| `src/main/git/git-temp-index.ts` | New: `tempIndexPath`, `withTempIndex` |
| `src/main/board-catalog/board-index-store.ts` | New (from `board-index-location.ts`): location, pin resolver, target helpers, omissions, `refreshIndex`, `installIndex`, private `isNotFound` |
| `src/main/board-catalog/board-index-location.ts` | Deleted (moved) |
| `src/main/board-catalog/board-index-omissions.ts` | Deleted (moved; `installBoardIndexAndPin` replaced by `installIndex`) |
| `src/main/board-catalog/board-checkout.ts` | `adopt` and `ensureIndex` call `installIndex`; `refreshIndex` method removed; `readStatus` calls the store; imports |
| `src/main/board-catalog/board-publish.ts` | `refreshAndLink` calls `installIndex`; `buildFolderTree` name via `tempIndexPath`; `buildCommitAtLocation` via `withTempIndex`; imports |
| `src/main/board-catalog/board-release.ts` | `link` calls `installIndex`; `updateFolderToTip` calls `refreshIndex`; imports |

### Files that need NO changes

- `src/main/board-catalog/board-publish-review.ts`: its index is a file inside its own `mkdtemp` folder, not a sibling of a
  board index; no pin, no install.
- `src/main/git/git-runner.ts`, `git-output.ts`: `runGit`, `GitTarget` and `parseNulList` are used as US-2329 left them.
- `src/main/board-catalog/catalog-repository.ts`, `catalog-service.ts`, `refresh-flow.ts`, `host-pull-request.ts`,
  `board-branch-ref.ts`, `catalog-operation-queue.ts`: do not touch the private index.
- `src/shared/**` and the renderer: the store is main-only; no wire shape changes, so no `BOARD_BRIDGE_VERSION` bump.
- `scripts/typecheck-strict.mjs`: `src/main/git` is already listed by US-2329; the new file is covered by that entry.
- Persisted formats and wire results: `refresh.json`, `board-catalog-sources.json`, `installedBoards.json`, the
  `catalog.git/board-index/<sha256(root key)>` layout, `refs/persephone/installed/`.
