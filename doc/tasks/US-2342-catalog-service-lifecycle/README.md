# US-2342: `CatalogService` source lifecycle, catalog error codes in main, dead code

**Epic:** [EPIC-238](../../epics/EPIC-238.md) (Catalog source owner)
**Findings:** CAT-10, main half of CAT-6, open parts of CAT-12 in
[01-board-catalogs.md](../../reviews/refactoring-2026-12/01-board-catalogs.md)
**Scope:** main process only (`src/main/board-catalog/`, `src/shared/board/`). No renderer, IPC-contract or `src/main/git/` change.

## Goal

`CatalogService` keeps one per-source phase map and one `requireSource` guard (with the disabled-source policy written next to
it) instead of three collections and seven guard variants; catalog error codes are listed once in
`src/shared/board/catalog-error.ts`; the dead exports and small duplicated rules from CAT-12 go. Pure refactor: no behavior,
persisted-file, IPC or user-visible error text changes (one unreachable-corner exception, see Concerns 2).

## Background

### Current state (verified against the code, line numbers as of this branch)

`src/main/board-catalog/catalog-service.ts` fields (lines 22-29): `refreshCalls`, `inFlight`, `removing: Map<key, identity>`,
`removalQueue`, `lifecycleQueue`, `stagedSources: Map<key, RegisteredCatalogSource>`, `pendingIdentities: Set<identity>`.
Locks outside the class: `catalogOperationQueue.runSource(key, ...)` / `runRootAndSource(rootKey, sourceKey, ...)`
(`catalog-operation-queue.ts`).

Key facts that shape the design:

- `key = sha256(identity).slice(0,16)` (`catalogSourceKey`, `source-registry.ts`), so a key and an identity are 1:1.
  `pendingIdentities.has(identity)` is therefore the same question as `stagedSources.has(key)`, and the
  `[...removing.values()].includes(identity)` check in `reserveNewSource` is redundant with `removing.has(key)` except for a
  64-bit hash collision. A map keyed by `key` whose entries carry `identity` covers all of it.
- `removing` is set to `""` at the start of `removeSource` (inside `lifecycleQueue`) and to the real identity only after the
  registry lookup inside `removalQueue`.
- `refreshStagedSourceWhileLocked` compares the staged object by identity (`stagedSources.get(key) !== staged`) and also
  checks `pendingIdentities`.
- A staged source is NOT in the registry until `registry.commitStagedSource` runs inside the add's `runSource`; its
  `stagedSources` entry is removed later, in `addSource`'s `finally` via `lifecycleQueue`. So there is a short window where a
  source is registered AND still "adding". `assertSourceAvailable` ignores `stagedSources` (it runs inside
  `runRootAndSource`, i.e. after the add released the source lock, possibly before the `finally` ran); that is why those
  checks must keep ignoring the adding phase.

### Callers of the guards and `resolveRelease` (grep over the whole repo; no other callers, no tests, no scripts)

| Caller | Call today | Policy today | Error text today (user-visible) |
|---|---|---|---|
| `board-checkout.ts` `install` (l.31), `status` (60), `switch` (70), `discard` (102), `dropIndex` (136), `listCommits` (165), `listBranches` (185) | `assertSourceAvailable(sourceKey)` | registered and not being removed; **disabled allowed**; adding ignored | `Catalog source ${key} is not registered or is being removed.` |
| `board-checkout.ts` `adopt` (116) | `assertSourceEnabled(sourceKey)` | registered, not removing, **enabled required** | `Catalog source ${key} is disabled, not registered, or is being removed.` |
| `board-publish.ts` `listPublishFiles` (39), `publish` (55); `board-release.ts` `listBoardPushFiles` (58), `target()` (151, used by push/release) | `requireRegisteredSource(sourceKey)` (uses the returned source) | same as `assertSourceAvailable` | same as `assertSourceAvailable` |
| `board-remote-update.ts` `link` (69) | `refreshWhileSourceLocked(source.key, source)` | enabled required, not removing, url/branch unchanged | `Catalog source ${key} is disabled, being removed, or is not registered.` |
| `catalog-scheduler.ts` (41), `board-handlers.ts` `refreshBoardCatalog` | `refresh(key)` (scheduler skips disabled sources itself) | refresh: registered, not removing/adding; then inside the lock `refreshWhileSourceLocked` requires enabled | `Catalog source ${key} is not registered.` / `... is being added or removed.` / the enabled text above |
| `board-handlers.ts` set-enabled / move | `setSourceEnabled`, `moveSource` | pre-lock: removing or adding rejected; in-lock: removing rejected; registry throws if unregistered | `Catalog source is being added or removed.` / `Catalog source is being removed.` / `Catalog source ${key} is not registered.` (from registry) |
| `board-handlers.ts` remove | `removeSource` | see "removeSource" below | `This catalog source is being added.`, wrapped `Could not remove catalog source ${key}: ...` |
| `board-checkout.ts` `resolve` (248), `adopt` (118) | `resolveRelease(sourceKey, id, version)` (3-arg) | n/a | n/a |

The 2-argument `resolveRelease(id, version)` overload has **no caller** anywhere (verified: no match in `src`, `scripts`,
tests, docs other than review text). `getLastResult(sourceKey?)` has its own "registered" check without a removing check and
is intentionally left alone (it serves `getBoardCatalogLastResult` and `resolveRelease`; adding a removing check would change
behavior).

### CAT-6 main facts

- Only one place in `src` creates an error carrying `catalogErrorCode`: `InvalidCatalogError` in `catalog-repository.ts:54`
  (`"invalid-catalog"`), plus `addSource` (`Object.assign(new Error(...), { catalogErrorCode: state.lastError.code })`).
  So carrying every code in `refresh-flow.ts` changes **no** persisted result today: only `invalid-catalog` is ever present
  on an error thrown inside `CatalogRefreshFlow.refresh`. It is intended (CAT-6 text: the flow "loses" codes carried on an
  error) and only matters for future error classes.
- `result-store.ts` `isCatalogErrorCode` validates persisted `refresh.json` `lastError.code`; it accepts exactly the same six
  values as the type, so the shared list keeps every existing file valid.

### CAT-12 status (verified)

| Item | Status |
|---|---|
| `catalogRefreshFlow` export (`refresh-flow.ts:133`) | open; no importer anywhere |
| `CatalogSourceRegistry.registerSource` (`source-registry.ts:71`) | open; no caller (`editorCatalog.registerSource` in the renderer is a different class); also makes `normalizeCatalogSourceInput` import still used by `commitStagedSource` |
| `boardBranchRef` unused | open: `board-checkout.ts:260` (`${BOARD_BRANCH_NAMESPACE}${ref.name}^{commit}`), `catalog-repository.ts:199` and `:201`; fetch refspec `board-checkout.ts:187` hard-codes `refs/persephone/board-branches/*` |
| `RELEASE_TAG` (`board-release.ts:27`, used once at `:103`) | open |
| `git-binary` own version compare | **done by EPIC-235** (`src/main/git-binary.ts` uses `compareVersions`); no work |
| Clone-or-check-health block | open: `preparePublishTip` (`catalog-repository.ts:171-181`) and `refresh` (`:213-224`) |
| Dead ternary | open: `readManifestTexts` (`catalog-repository.ts:~391`): `uniqueIds.length ? parseBatchCheck(...) : new Map()` is unreachable-else because `uniqueIds.length === 0` returns three lines earlier |

## Implementation plan

Do the steps in order; run `npm run typecheck` and `npm run lint` after steps 1, 2 and 4.

### Step 1. Shared catalog error codes (CAT-6 main)

- [x] `src/shared/board/catalog-error.ts`: replace the union with a list, keep the exported type name.

```ts
// before
export type CatalogErrorCode = "sign-in-failed" | "repository-not-found" | "branch-not-found" | "invalid-catalog" | "network" | "other";

// after
export const CATALOG_ERROR_CODES = ["sign-in-failed", "repository-not-found", "branch-not-found", "invalid-catalog", "network", "other"] as const;
export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[number];

export function isCatalogErrorCode(value: unknown): value is CatalogErrorCode {
    return typeof value === "string" && (CATALOG_ERROR_CODES as readonly string[]).includes(value);
}

/** The code an error object carries (`catalogErrorCode`), else the classification of its sanitized detail. */
export function catalogErrorCodeOf(error: unknown, detail: string): CatalogErrorCode {
    const carried = typeof error === "object" && error !== null && "catalogErrorCode" in error ? error.catalogErrorCode : undefined;
    return isCatalogErrorCode(carried) ? carried : classifyCatalogError(detail);
}
```

  Place the new functions after `classifyCatalogError` (function declarations hoist; order is not load-bearing).
- [x] `catalog-service.ts`: delete the module function `getCatalogErrorCode`; the two sites become
  `const code = catalogErrorCodeOf(originalError, message);` (`rollbackStagedAdd`) and
  `return { ok: false, code: catalogErrorCodeOf(error, message), message };` (`addFailure`). Drop the now unused
  `classifyCatalogError` import if nothing else uses it (check) and the `CatalogErrorCode` type import in `rollbackStagedAdd`
  if the annotation goes.
- [x] `refresh-flow.ts` (catch block, ~l.101): replace the 2-line `typeof error === "object" ... "invalid-catalog" ? ... :
  classifyCatalogError(message)` with `const code = catalogErrorCodeOf(error, message);`. Update imports (drop
  `classifyCatalogError`, `CatalogErrorCode` if unused).
- [x] `result-store.ts`: delete the local `isCatalogErrorCode` (l.67-70); import it from `catalog-error`. Persisted
  `refresh.json` files keep validating (same six values).

### Step 2. Small CAT-12 items

- [x] **Delete dead code.** `refresh-flow.ts`: remove the last line `export const catalogRefreshFlow = ...` and the then-unused
  `CatalogRepository` and `CatalogResultStore` imports only if nothing else in the file uses them (`CatalogRepository` and
  `CatalogResultStore` are used as constructor parameter types, so they stay as `import type`-style usages; keep the imports).
  `source-registry.ts`: delete `registerSource` (l.71-82). Re-run grep for `registerSource(` / `catalogRefreshFlow` (zero
  matches in `src/main`).
- [x] **`boardBranchRef` everywhere.** `src/main/board-catalog/board-branch-ref.ts` becomes:

```ts
export const BOARD_BRANCH_NAMESPACE = "refs/persephone/board-branches/";
/** Fetch refspec that mirrors every remote branch into the board-branch namespace. */
export const BOARD_BRANCH_FETCH_REFSPEC = `+refs/heads/*:${BOARD_BRANCH_NAMESPACE}*`;
export function boardBranchRef(branch: string): string { return `${BOARD_BRANCH_NAMESPACE}${branch}`; }
```

  The glob refspec is a separate constant, not a call of `boardBranchRef`, because `*` is a pattern, not a branch name.
  Replacements (all byte-identical strings):
  - `board-checkout.ts:187`: the last argument `"+refs/heads/*:refs/persephone/board-branches/*"` becomes `BOARD_BRANCH_FETCH_REFSPEC`.
  - `board-checkout.ts:260`: `` `${BOARD_BRANCH_NAMESPACE}${ref.name}^{commit}` `` becomes `` `${boardBranchRef(ref.name)}^{commit}` ``.
  - `catalog-repository.ts:199`: `` `+refs/heads/${branch}:${BOARD_BRANCH_NAMESPACE}${branch}` `` becomes `` `+refs/heads/${branch}:${boardBranchRef(branch)}` ``;
    `:201`: `` `${boardBranchRef(branch)}^{commit}` ``.
  - Keep `BOARD_BRANCH_NAMESPACE` for `board-checkout.ts:188` (`for-each-ref` prefix) and `:194` (`startsWith` + `slice`): those
    are prefix operations over a namespace, not "ref of one branch". Update the imports in both files accordingly
    (`catalog-repository.ts` no longer needs `BOARD_BRANCH_NAMESPACE`).
- [x] **`formatCatalogReleaseTag`.** `src/shared/board/catalog-release.ts`, beside `parseCatalogReleaseTag`:

```ts
/** The published tag for a board release: `<id>-v<version>`. The inverse of {@link parseCatalogReleaseTag}. */
export function formatCatalogReleaseTag(id: string, version: string): string {
    return `${id}-v${version}`;
}
```

  and make the parser use one shared prefix so the two cannot drift: in `parseCatalogReleaseTag` replace
  `` const prefix = `${id}-v`; `` with `const prefix = formatCatalogReleaseTag(id, "");` (yields `<id>-v`). `board-release.ts`: delete
  `const RELEASE_TAG = ...` (l.27), import `formatCatalogReleaseTag` from `../../shared/board/catalog-release`, and change l.103
  `RELEASE_TAG(request.boardId, version)` to `formatCatalogReleaseTag(request.boardId, version)`. Format is byte-identical.
- [x] **`ensureClone` in `catalog-repository.ts`.** One private method used by `preparePublishTip` and `refresh`:

```ts
// after (private, beside exists/assertHealthy)
private async ensureClone(key: string, source: CatalogSource, deadlineMs: number): Promise<string> {
    const repoPath = catalogRepositoryDirectory(key);
    const parent = path.dirname(repoPath);
    await fs.mkdir(parent, { recursive: true });
    if (!(await this.exists(repoPath))) {
        await runGitInDirectory(parent, ["clone", "-q", "--bare", "--filter=blob:none", "--single-branch", "--branch", source.branch,
            "--no-tags", "--", source.url, "catalog.git"], { noLazyFetch: true, deadlineMs });
    } else {
        await this.assertHealthy(repoPath);
    }
    return repoPath;
}
```

  `preparePublishTip`: replace its `parent`/`mkdir`/`repoPath`/clone-or-health block (l.172-181) with
  `const repoPath = await this.ensureClone(key, source, GIT_FETCH_DEADLINE_MS);` (it used the constant, not a parameter).
  `refresh`: replace its block (l.214-224) with `const repoPath = await this.ensureClone(key, source, deadlineMs);`. The clone
  argument list and options are identical in both blocks today (verified), so behavior is unchanged. `prepareBoardBranch`
  already calls `preparePublishTip` and keeps its own `repoPath`.
- [x] **Dead ternary.** `readManifestTexts`: `const checks = uniqueIds.length ? parseBatchCheck(...) : new Map<string, GitObjectCheck>();`
  becomes `const checks = parseBatchCheck(await repoGit(repoTarget(key), ["cat-file", "--batch-check"], { input: `${uniqueIds.join("\n")}\n` }));`
  (the `uniqueIds.length === 0` early return stays). Drop the `GitObjectCheck` type import only if it becomes unused.

### Step 3. `CatalogService` source phases and one guard (CAT-10)

#### 3a. State

```ts
// before
private readonly removing = new Map<string, string>();           // key -> identity ("" until looked up)
private readonly stagedSources = new Map<string, RegisteredCatalogSource>();
private readonly pendingIdentities = new Set<string>();

// after
/** A source that is mid-lifecycle. Absent = ready. `adding` keeps the staged object for ownership checks. */
type SourcePhase =
    | { readonly phase: "adding"; readonly identity: string; readonly staged: RegisteredCatalogSource }
    | { phase: "removing"; identity: string | undefined };     // identity is known only after the registry lookup
private readonly phases = new Map<string, SourcePhase>();
```

Unchanged (kept, with reasons): `lifecycleQueue` (serializes phase transitions), `removalQueue` (serializes whole removals and
orphan cleanup), `refreshCalls` and `inFlight`.

**`refreshCalls` / `inFlight` stay separate.** They are refresh-coalescing state with a different lifetime from the lifecycle
phase: cleared when a refresh promise settles (`clearSettled`, two independent identity checks), not by a lifecycle
transition; `removeSource` reads only `inFlight`, and also deletes both. Merging them into one `{ call, promise }` entry
would couple `clearSettled`'s two checks and re-derive the existing quirk that a refresh started in the settle window leaves
`refreshCalls` pointing at a call whose entry was just deleted. No bug is fixed by merging and the code has no tests, so the
conservative choice is to leave them. (Mention in the class comment.)

Helper (private):

```ts
private identityBusy(identity: string): boolean {
    return [...this.phases.values()].some((entry) => entry.identity === identity);
}
```

#### 3b. The guard

Replaces `requireRegisteredSource`, `assertSourceAvailable`, `assertSourceEnabled` and the inline checks. It is public
(`board-checkout`, `board-publish`, `board-release` call it) and returns the registered source.

```ts
/**
 * Disabled-source policy (one place):
 *  - A source being removed is never usable. A source being added is usable by operations that run after its add released
 *    the source lock (it may still be marked "adding" for an instant after it is registered), and unusable by lifecycle
 *    operations (`rejectAdding`: refresh, enable, move).
 *  - Disabling a source stops refreshing it (`refresh`) and adopting a release into an existing install (`adopt`).
 *    Boards already installed from it keep working, including operations that contact the remote (install, switch,
 *    listBranches, listCommits, status, discard, dropIndex, Publish, Push, Release and their file reviews).
 *    Relinking after a push calls `refreshWhileSourceLocked`, which refreshes the catalog, so it needs an enabled source.
 */
async requireSource(key: string, requirement: { enabled: boolean; rejectAdding?: boolean; messages?: SourceMessages }): Promise<RegisteredCatalogSource>
```

`type SourceMessages = { missing?: string; busy?: string; disabled?: string }`. Check order: (1) phase: `removing`, or
`adding` when `rejectAdding`, throws `messages.busy`; (2) `registry.getSource(key)` missing throws `messages.missing`;
(3) `requirement.enabled && !source.enabled` throws `messages.disabled`. Defaults keep the checkout/publish/release texts
byte-identical:

- `enabled: false`: busy and missing default to `Catalog source ${key} is not registered or is being removed.`
- `enabled: true`: busy, missing and disabled all default to `Catalog source ${key} is disabled, not registered, or is being removed.`

Per-caller requirements (each keeps today's policy and text):

| Caller | New call |
|---|---|
| checkout `install/status/switch/discard/dropIndex/listCommits/listBranches` | `await boardCatalogService.requireSource(request.sourceKey, { enabled: false });` |
| checkout `adopt` | `await boardCatalogService.requireSource(request.sourceKey, { enabled: true });` |
| publish `listPublishFiles/publish`; release `listBoardPushFiles`, `target()` | `const source = await boardCatalogService.requireSource(request.sourceKey, { enabled: false });` |
| `refresh` | `{ enabled: false, rejectAdding: true, messages: { missing: \`Catalog source ${key} is not registered.\`, busy: \`Catalog source ${key} is being added or removed.\` } }` |
| `refreshWhileSourceLocked` | `{ enabled: true, messages: { busy/missing/disabled all = \`Catalog source ${key} is disabled, being removed, or is not registered.\` } }` (define `const text = ...` once) |
| `setSourceEnabled`, `moveSource` pre-lock | `{ enabled: false, rejectAdding: true, messages: { busy: "Catalog source is being added or removed.", missing: \`Catalog source ${key} is not registered.\` } }` (missing text equals the registry's own) |
| `setSourceEnabled`, `moveSource` in-lock | `{ enabled: false, messages: { busy: "Catalog source is being removed.", missing: \`Catalog source ${key} is not registered.\` } }` |

`removeSource` and `reserveNewSource` write phase entries directly (they create phases; they are not guards).
`getLastResult` keeps its own registered check (see Background). Delete `requireRegisteredSource`, `assertSourceAvailable`,
`assertSourceEnabled`; update `board-checkout.ts` (8 call sites), `board-publish.ts` (2), `board-release.ts` (2).
`source` returned by the guard has the same type as before (`RegisteredCatalogSource`).

#### 3c. Public methods, before and after (order of queue calls is identical)

`lifecycleQueue` = LQ, `removalQueue` = RQ, `catalogOperationQueue.runSource` = SRC.

**`addSource`**

Before: (1) `initialize()`; (2) `reserveNewSource`: normalize, then in LQ: reject if `removing.has(key)` or any removing
identity equals; list registry; reject if `pendingIdentities.has(identity)` or registry has identity; reject on key
collision; `pendingIdentities.add`, `stagedSources.set(key, staged)`; (3) in SRC(key): `refreshStagedSourceWhileLocked`
(throw unless `stagedSources.get(key) === staged` and `pendingIdentities.has(identity)`), then refresh with
`GIT_PUSH_DEADLINE_MS`; on lastError or no result throw; `toSourceEntry`; `registry.commitStagedSource`; broadcast; on any
throw `rollbackStagedAdd`; (4) `finally`: in LQ delete `stagedSources` key and `pendingIdentities` identity.

After: (1) same; (2) in LQ: reject if `this.phases.has(key) && this.phases.get(key).phase === "removing"` or
`identityBusy`-with-removing (see below) with `This catalog source is being removed.`; list registry; reject if
`identityBusy(identity)` (an adding entry) or registry has identity with `This catalog source is already registered or being
added.`; key collision unchanged; then `this.phases.set(key, { phase: "adding", identity, staged })`. To keep the two
messages distinct the removing check is spelled `[...this.phases.values()].some(e => e.phase === "removing" && e.identity === identity) || this.phases.get(key)?.phase === "removing"`;
the adding check is `[...].some(e => e.phase === "adding" && e.identity === identity)`. (Implement as two small private
predicates `isRemoving(key, identity?)` and `isAdding(identity)`; no other behavior.) (3) in SRC(key): ownership check is
`const entry = this.phases.get(staged.key); if (entry?.phase !== "adding" || entry.staged !== staged) throw new Error("The staged catalog source is not owned by this add operation.");` (the identity condition is implied: an `adding` entry
carries its identity, so the second check cannot disagree), then the same refresh, entry, commit, broadcast, rollback.
(4) `finally`: in LQ `if (this.phases.get(staged.key)?.phase === "adding" && (...).staged === staged) this.phases.delete(staged.key);` (only deletes its own entry; today's unconditional delete can only ever hit its own entry too).

**`removeSource`**

Before: `assertCatalogSourceKey`; reject default key; (1) in LQ: reject if `stagedSources.has(key)` (`This catalog source is being added.`), else `removing.set(key, "")`; (2) in RQ: try { `registry.getSource`, throw if missing, reject if default identity, `removing.set(key, identity)`, await `inFlight.get(key)?.catch(noop)`, then SRC(key): rm dir, `registry.removeSource`, `catalogResultStore.clear`, delete `refreshCalls`/`inFlight`; broadcast } catch wrap `Could not remove catalog source ...`; finally `removing.delete(key)`.

After: identical sequence; (1) `if (this.phases.get(key)?.phase === "adding") throw ...; this.phases.set(key, { phase: "removing", identity: undefined });` (a second concurrent removal still overwrites the entry, exactly as `removing.set(key, "")` did; preserve, do not "fix"); (2) after the lookup `this.phases.set(key, { phase: "removing", identity: catalogSourceIdentity(source) })`; rest unchanged; finally `this.phases.delete(key)` (still outside LQ, as today).

**`setSourceEnabled` / `moveSource`**

Before: argument validation; in LQ: throw if `removing.has(key) || stagedSources.has(key)`; then SRC(key): throw if `removing.has(key)`; `registry.setSourceEnabled|moveSource`; broadcast.
After: validation; in LQ: `await this.requireSource(key, <pre-lock requirement>)`; then SRC(key): `await this.requireSource(key, <in-lock requirement>)`, registry call, broadcast. (The LQ wrapper stays so the phase read is serialized with phase transitions. The guard reads the registry inside LQ as well; that is a cached in-memory read, no lock inversion, because the registry uses its own `mutations` queue and does not take LQ.)

**`refresh`**

Before: `listSources`; key = argument or default; find source or throw `not registered`; throw if `removing.has(key) || stagedSources.has(key)`; reuse/create the coalesced call `() => SRC(key, () => refreshWhileSourceLocked(key, source))`; set `inFlight` once; return promise.
After: `const key = sourceKey ?? sourceKeyForDefault(await this.registry.listSources()); const source = await this.requireSource(key, <refresh requirement>);` then the identical coalescing block. (`getSource` rejects an invalid-format key by returning `undefined`, the same outcome as "not in list".)

**`refreshWhileSourceLocked(key, source?)`**

Before: `registry.getSource`; throw `disabled, being removed, or is not registered` if removing/missing/disabled or `source && !sameSource(source, current)`; `refreshFlow.refresh`; broadcast.
After: `const current = await this.requireSource(key, { enabled: true, messages: ALL(text) }); if (source && !sameSource(source, current)) throw new Error(text);` then refresh and broadcast. The adding phase is not rejected here (matches today: it is called from `refresh` and `board-remote-update.link`, never for a source being added; add uses `refreshStagedSourceWhileLocked`).

#### 3d. Entry projection and `resolveRelease`

- [x] `listBoardCatalogSources`: `return Promise.all(sources.map(async (source) => this.toSourceEntry(source, await this.refreshFlow.getLastResult(source.key))));`.
  Add `const DEFAULT_IDENTITY = catalogSourceIdentity(DEFAULT_CATALOG_SOURCE);` at module level, used by `toSourceEntry`
  (replaces both inline `catalogSourceIdentity(DEFAULT_CATALOG_SOURCE)` computations). `toSourceEntry` stays private; output
  is byte-identical to today's inline object (same key order, same conditional spreads).
- [x] `resolveRelease`: delete the overloads; single signature
  `async resolveRelease(sourceKey: string, id: string, version: string): Promise<{ tag: string; commit: string; treeHash?: string } | undefined>`
  with body `const state = await this.getLastResult(sourceKey);` and the existing loop. Callers `board-checkout.ts:118` and
  `:248` already pass three arguments; no edit needed there.

### Step 4. Verify

- [x] `npm run typecheck`, `npm run lint` clean; `rg "requireRegisteredSource|assertSourceAvailable|assertSourceEnabled|getCatalogErrorCode|catalogRefreshFlow|registerSource\(|RELEASE_TAG" src` has no matches in `src/main`.
- [ ] Manual with a running Persephone (Settings, Board catalogs): add a source (success and a failing URL: error code
  shown), disable then re-enable, move up/down, refresh, remove; Board Info: Install, Switch version, Status on a board from
  a **disabled** source still works, Adopt on a disabled source reports the "disabled" text; Publish/Push/Release unchanged.
  The disabled-source checks are the highest-risk part: run them.

## Concerns and decisions

1. **Phase check before registry check.** `requireSource` checks the phase first, then the registry. `refresh` used to check
   registry first. They differ only for a key that is unregistered AND mid-add (the key is not broadcast until commit, so no UI
   can reach it): the old text was `is not registered.`, the new is `is being added or removed.`. Both are errors; chosen
   because it is the accurate message and lets set/move keep their text (their old order was phase first). Recorded, not
   avoided, because two orders cannot both be exact.
2. **`messages` overrides.** Preserving every user-visible text needs per-caller messages; the alternative (one text per
   policy) would change refresh/set/move texts. Chosen conservatively: defaults carry the checkout/publish/release texts (the
   majority of call sites) and only the lifecycle operations pass overrides.
3. **Adding-phase tolerance stays.** Availability checks (`enabled: false` without `rejectAdding`) must keep ignoring the
   adding phase because of the registered-but-not-yet-released window (Background). A reviewer must not "tighten" this.
4. **Duplicate concurrent removal keeps overwriting the entry.** Not fixed (out of scope, behavior-preserving).
5. **`refreshCalls`/`inFlight` not merged** (reason in 3a).
6. **All codes carried in `refresh-flow`.** No persisted result changes today (only `invalid-catalog` is ever carried); the
   behavior difference exists only for future errors that set `catalogErrorCode`. Intended per CAT-6.
7. **No unit tests** (project rule); verification is typecheck, lint and the manual list in Step 4.
8. **Bridge version / IPC:** no `window.persephone` change, no contract change; `BOARD_BRIDGE_VERSION` untouched.

## Acceptance criteria

- `catalog-service.ts` has one `phases` map, no `removing`, `stagedSources`, `pendingIdentities`, and one `requireSource`
  guard with the policy comment; the three old guard methods and `getCatalogErrorCode` are gone.
- Every operation in the caller table keeps its policy; texts in the table are byte-identical except the corner in Concern 1.
- The order of `lifecycleQueue`, `removalQueue` and `catalogOperationQueue.runSource` calls matches the before/after
  sequences in 3c.
- `resolveRelease(sourceKey, id, version)` is the only signature; `listBoardCatalogSources` uses `toSourceEntry`.
- `CATALOG_ERROR_CODES`, `isCatalogErrorCode`, `catalogErrorCodeOf` exported from `src/shared/board/catalog-error.ts` and used
  by `catalog-service.ts`, `refresh-flow.ts`, `result-store.ts`; no other list of the six codes remains in `src/main`.
- `catalogRefreshFlow`, `registerSource`, `RELEASE_TAG`, the dead ternary and the duplicated clone block are gone;
  `boardBranchRef` / `BOARD_BRANCH_FETCH_REFSPEC` are used; `formatCatalogReleaseTag` output is `<id>-v<version>`.
- `npm run typecheck` and `npm run lint` pass; manual list in Step 4 passes.

## Files changed

| File | Change |
|---|---|
| `src/shared/board/catalog-error.ts` | `CATALOG_ERROR_CODES`, `isCatalogErrorCode`, `catalogErrorCodeOf` |
| `src/shared/board/catalog-release.ts` | `formatCatalogReleaseTag`; parser uses it for the prefix |
| `src/main/board-catalog/catalog-service.ts` | phase map, `requireSource`, `toSourceEntry` reuse, single `resolveRelease`, error-code helper |
| `src/main/board-catalog/refresh-flow.ts` | `catalogErrorCodeOf`; delete `catalogRefreshFlow` |
| `src/main/board-catalog/result-store.ts` | import shared `isCatalogErrorCode` |
| `src/main/board-catalog/source-registry.ts` | delete `registerSource` |
| `src/main/board-catalog/board-checkout.ts` | 8 guard calls, `boardBranchRef`, `BOARD_BRANCH_FETCH_REFSPEC` |
| `src/main/board-catalog/board-publish.ts`, `board-release.ts` | `requireSource(..., { enabled: false })`; release uses `formatCatalogReleaseTag` |
| `src/main/board-catalog/board-branch-ref.ts` | `BOARD_BRANCH_FETCH_REFSPEC` |
| `src/main/board-catalog/catalog-repository.ts` | `ensureClone`, `boardBranchRef`, dead ternary |
| `doc/architecture/key-files.md` | only if a row names a removed method (row ~733 does not name any); otherwise none |

## Files that need NO change

`src/main/board-catalog/board-remote-update.ts` (calls `refreshWhileSourceLocked(source.key, source)`, signature unchanged),
`board-location.ts`, `catalog-scheduler.ts` (calls `refresh`, skips disabled itself), `catalog-operation-queue.ts`,
`board-index-store.ts`, `board-tree-builder.ts`, `src/ipc/main/board-handlers.ts` and `src/ipc/contracts/boards.ts` (public
method names and signatures unchanged except the unused 2-arg `resolveRelease`), `src/main/git/`, `src/main/git-binary.ts`
(CAT-12 version item already done by EPIC-235), all renderer code (US-2340, US-2341, US-2343..2345), `src/shared/coded-error.ts`.
