# US-2343: One install and version-switch owner

**Epic:** [EPIC-238](../../epics/EPIC-238.md) (catalog source owner). **Finding:** CAT-2 (and the leftover of bug B1) in
[01-board-catalogs.md](../../reviews/refactoring-2026-12/01-board-catalogs.md). **Guardrails:** 4 (name the owner) and 8
(a rule used twice gets a name) in §6 of the [review](../../reviews/refactoring-review-2026-12.md).
**Runs after** US-2340, US-2341 and US-2342 (all staged); parallel with US-2344 and US-2345 (see "Parallel tasks").

## Goal

Give "change what is installed" one renderer owner, `BoardVersionInstaller` in `board-version-install.ts`: list versions,
install the latest, install an explicit version. The explicit-release rule becomes one shared function,
`selectExplicitRelease`, beside `selectBoardOffer`. `app.boards.*`, Board Info and updates become thin callers.

## Background

### Today's entry points (verified)

| Entry point | File / symbol | What it does |
|---|---|---|
| Latest install, agent | `boards.ts` `downloadPublished` (no `version`) | `isCompatible(entry.minAppVersion)` throw, then `downloadBoard(entry, dir)` |
| Latest install, UI | `BoardInfoInstallModel.download` | conflict, offer, folder dialog, 2 late checks, then `downloadBoard` (which repeats conflict, load, offer) |
| Explicit version, fresh/installed | `boards.ts` `downloadPublished` (`version`) | custom source: own Git branch (B1 fix); default source: ZIP history, compat, `downloadPublishedVersion`, then `downloadBoard(..., forceZip)` |
| Explicit version, installed | `boards.ts` `installPublished` (`version`) | Git install: own Git branch; ZIP install: ZIP history, `installPublishedVersion` |
| Update | `board-updates.ts` `runBoardUpdate` | recompute offer, `switchGitBoard` or `boardLifecycle.installVersion` |
| ZIP version list + switch, UI | `BoardZipVersionsModel` `loadVersions`, `installBoardVersion` | `publishedBoards.getVersions(id)`, `boardLifecycle.installVersion` |
| Git version list + switch, UI | `BoardSourceModel` `loadReleases`, `switchTo` | `api.listGitBoardReleases`, `boardLifecycle.switchGitBoard(entry.root, ref)` |
| Version list, agent | `boards.ts` `getPublishedVersions` | Git branch for non-default sources, ZIP history otherwise |

`BoardSourceModel`/`BoardSourceSectionView` belong to US-2344 and stay untouched (see "Parallel tasks").

### Explicit-version validation rules per entry point (inventory)

| Entry point | tag shape + strict SemVer + object id | prerelease | `error` | minAppVersion (renderer) |
|---|---|---|---|---|
| `isValidExplicitRelease` (`downloadPublishedVersion`, `installPublishedVersion`) | yes | **allowed** | refused | none; the ZIP path checks `isCompatible` (agent) or `lifecycle.installVersion` (toast) |
| `downloadPublished` custom-source branch | no | refused | refused | none (main `assertCompatible`) |
| `installPublished` Git-install branch | no | refused | refused | none (main) |
| `getPublishedVersions` Git branch | n/a | filtered out | filtered out | `compatible: true` always |
| Board Info Git list (`BoardSourceSectionView`, `releaseRow`) | no | **allowed** (row labelled) | row disabled | none (main) |
| `selectBoardOffer` latest (`isValidCatalogRelease`) | needs `manifest.version === version`, `treeHash`, strict SemVer | refused | refused | from `manifest.minAppVersion` into `offer.minAppVersion` |

Main verifies every Git target again: `BoardCheckoutService.resolve` (`src/main/board-catalog/board-checkout.ts`) throws
`BOARD_TARGET_MOVED` when `expectedCommit` differs, requires a valid `treeHash` and calls `assertCompatible(manifest.minAppVersion)`
(`BOARD_INCOMPATIBLE`) for every release install/switch. So the renderer rules above are early refusals, not the security boundary.

### Facts checked while writing

- `BoardReleaseEntry` (`src/shared/board/board-checkout.ts`) has **no** `minAppVersion`; `listReleases` drops `manifest`. The
  renderer mirror does carry it: `boardGitCatalog.get(sourceKey)?.result?.boards[].releases[].manifest?.minAppVersion`
  (`CatalogRelease.manifest`, `catalog-result.ts`). The same data `listReleases` reads in main (`getLastResult`).
- `installedBoardConflictMessage(id)` (US-2340) returns text for **any** installed entry of that id. So in `downloadBoard`
  the branch `if (await fs.exists(root)) { existing = getByRoot(root) ... installVersion }` is unreachable after the
  conflict check at its top (an entry found by root has that id, or the "different board" throw follows). It is also the
  only reason `board-install.ts` imports `boardLifecycle`, which closes a real cycle `board-install` <-> `board-lifecycle`
  (`board-lifecycle.ts` imports `installVersion` from `board-install.ts`). Removing it removes the cycle.
- `updateBoard` in `board-install.ts` has no caller (only a doc comment in `board-updates.ts`).
- `adoptDefaultSource(result, { loadRegistry, isAdoptable })` (US-2340) already re-checks the source after each await.
- The ZIP history (`publishedBoards.getVersions`, `api.getBoardVersions`) exists only for the default catalog.

### Import cycle check (result)

The new module imports `board-lifecycle`, `board-install` (ZIP worker), `board-git-install`, `board-git-adoption`,
`published-boards`, `board-git-catalog`, `board-install-registry`, `installed-board-conflict`, `ipc/renderer/api`, `fs`.
Runtime importers of the new module: `api/boards.ts`, `BoardInfoInstallModel.ts`, `BoardZipVersionsModel.ts`,
`board-updates.ts`. None of the new module's dependencies imports `board-updates.ts` at runtime (`published-boards.ts` and
`board-update-query.ts` import only its *type* `BoardUpdate`), none imports `boards.ts`, and neither `board-lifecycle.ts`
nor `board-install.ts` imports the new module. **No cycle**, and one existing cycle (`board-install` <-> `board-lifecycle`)
goes away. Verified with a grep of `from ".*board-updates"`; the plan includes a final `npm run lint` import-zone check.

## Design (the owner and its rules)

**Owner:** `src/renderer/api/boards/board-version-install.ts`, class `BoardVersionInstaller`, singleton
`boardVersionInstaller`. It decides *Git release or ZIP archive* and *fresh or switch*; the workers stay where they are:
Git = `installGitBoardRelease` (fresh) and `boardLifecycle.switchGitBoard` (installed); ZIP = `downloadZipBoard` (new name of
the ZIP half of `downloadBoard`, fresh) and `boardLifecycle.installVersion` (installed). Rules shared with other modules stay
there: `selectBoardOffer`, `selectExplicitRelease` (`board-offer.ts`), `sameInstalledBoardEntry`, `adoptDefaultSource`,
`boardGitCatalog.owningSourceKey/isSourceEnabled/confirmSourceEnabled`.

**One routing rule for an explicit version** (replaces the per-method order today):

- *Git-only:* the board is a Git install, or its source is not the default one. Candidates are that source's Git releases
  only. Missing release: `Version not found for "<id>" in source <sourceKey>: <version>`.
- *ZIP history first:* the board is a ZIP install or a fresh install from the default source. The version must be in the
  ZIP history (`Version not found for "<id>": <version>`); a valid Git release of the same version is preferred
  (a ZIP install is adopted into Git first); otherwise the ZIP archive is used.

**Prerelease policy** is the argument `{ allowPrerelease }` of `selectExplicitRelease`.

| Caller | `allowPrerelease` | Why |
|---|---|---|
| `app.boards.downloadPublished/installPublished/getPublishedVersions` | `false` (constant `AGENT_VERSION_POLICY`) | today's agent behaviour |
| Board Info Git switch (`BoardSourceModel.switchTo`) | stays outside the installer (US-2344's file); it switches to a ref the user picked from the list; if later routed through the installer it passes `true` | today's UI behaviour |

### Deliberate changes (all agent-invisible except 1-3; say so in the commit message)

1. **`getPublishedVersions` reports real `compatible` for Git releases** (and adds `minAppVersion` when the release has one),
   read from the mirror manifest, instead of constant `true`. Cheap (no IPC change: the mirror already holds the manifest)
   and correct (main refuses incompatible releases at install, so `true` was a promise the install broke). Agent-visible.
2. **Installed Git boards on the default source resolve explicit versions from Git releases only** in `downloadPublished`.
   Today it requires the version in the ZIP history first, which is irrelevant for a Git install and is the default-catalog
   twin of B1. `installPublished` already behaves this way. Widening only; the only text that changes is the not-found
   text when a version is in neither list (now the "in source" text). Agent-visible, corner case.
3. **Prerelease is refused uniformly for `app.boards`.** The default-source path used `isValidExplicitRelease`, which
   allowed a Git prerelease when the ZIP history also listed that version; the ZIP history does not contain prereleases
   in practice. Such a version now falls to the ZIP archive. Agent-visible only in a theoretical case.
4. ZIP-adopt shared method uses `board.gitCatalogResultUnavailable` when the mirror has no result (the download path used
   `board.gitZipInstallCannotAdopt` for that case; both texts exist, one case that cannot occur after a valid Git release).
5. Board Info: "no offer" now shows `board.gitVersionUnavailableInSource` (was `board.catalogSourceDisabled`, which tells
   the user to enable a catalog that is enabled); the delete-existing-folder confirm failure shows
   `board.catalogSourceDisabled` (was `board.publishSourceDisabled`, a publish text copied into the install flow).
6. The "board changed during the call" check uses `sameInstalledBoardEntry(..., { ignoreInstalledAt: true })` in both agent
   methods (was root+source only in `installPublishedVersion`, none in `downloadPublishedVersion`). Stricter, invisible.

7. **The catalog-latest shortcut applies to both agent methods.** `downloadPublished` skipped the ZIP history when
   `version === entry.version`; `installPublished` (installed ZIP board) always used the history. One router applies the
   shortcut to both (widening only: a lagging history file no longer fails a latest-version call).

No new i18n keys. Existing keys used: `board.gitVersionUnavailableInSource`, `board.gitSwitchCancelledOrFailed`,
`board.gitInstallCancelledOrFailed`, `board.gitZipInstallCannotAdopt`, `board.gitCatalogResultUnavailable`,
`board.gitBoardChangedDuringReconciliation`, `board.catalogSourceDisabled`, `board.failedDeleteExistingFolder`.

### Agent-facing texts that must stay byte-identical

`Board not in catalog: "<id>"` (stays in `boards.ts`), `Version not found for "<id>" in source <key>: <v>`,
`Version not found for "<id>": <v>`, `This board version requires Persephone ≥ <min>.`, `board.gitVersionUnavailableInSource`,
`board.gitSwitchCancelledOrFailed` and `board.gitInstallCancelledOrFailed` (thrown by `downloadPublished` when a worker
returns false), `board.gitZipInstallCannotAdopt`, `board.gitBoardChangedDuringReconciliation`, `board.gitTargetFolderExists`
(from `installGitBoardRelease`), `Target folder already exists: <root>`, the conflict text `board.installedIdConflict`.
`installPublished` keeps returning `undefined` when a worker returns false. Signatures of the `app.boards` methods and
`src/renderer/api/types/boards.d.ts` do not change.

### Source-enabled checks after the change

The installer asks the mirror once up front (`isSourceEnabled`) and `confirmSourceEnabled` once after each await gap that
precedes a destructive step (after `listGitBoardReleases`; for `installLatest`, once right before the work and after the
optional replace-folder dialog). Down from: mirror + confirm + adoption re-check + the offer's own `source?.enabled`
(+ 2 more `confirmSourceEnabled` in `BoardInfoInstallModel`). `adoptDefaultSource` (own `isAdoptable`) and the lifecycle
workers (`switchGitBoard`, `installVersion`: their own `isSourceEnabled` after `release`) keep their checks: those are the
worker guards, not routing.

## Implementation plan

### 1. `src/shared/board/board-offer.ts`: `selectExplicitRelease`

- [x] Add imports `BoardReleaseEntry` (type, from `./board-checkout`), `parseCatalogReleaseTag` (`./catalog-release`),
  `isGitObjectId` (`../git-object-id`). `parseStrictSemVer` is already imported.

```ts
export interface ExplicitReleasePolicy {
    /** Board Info lets the user switch to a prerelease; `app.boards` refuses. */
    allowPrerelease: boolean;
}

/** A release a caller may offer for explicit selection: no error, and a prerelease only when the policy allows. */
export function isSelectableRelease(release: BoardReleaseEntry, policy: ExplicitReleasePolicy): boolean {
    return !release.error && (policy.allowPrerelease || !release.prerelease);
}

/** The release `version` of `boardId`, or undefined when it is missing or not a valid published release. */
export function selectExplicitRelease(
    releases: readonly BoardReleaseEntry[], boardId: string, version: string, policy: ExplicitReleasePolicy,
): BoardReleaseEntry | undefined {
    const release = releases.find((candidate) => candidate.version === version);
    if (!release || !isSelectableRelease(release, policy) || !parseStrictSemVer(release.version)) return undefined;
    if (parseCatalogReleaseTag(release.tag, [boardId])?.version !== version || !isGitObjectId(release.commit)) return undefined;
    return release;
}
```

(`board-offer.ts` is in `src/shared/`, so it keeps the shared-boundary import rule: only `shared` imports. All three are.)

### 2. `src/renderer/api/boards/board-install.ts`: keep only the ZIP workers

- [x] Replace `downloadBoard` with `downloadZipBoard(entry, targetParentDir, installId = newInstallId())`. Remove the
  header (`boardInstallRegistry.load`, conflict, `boardGitCatalog.load`, offer, Git branch, `forceZip`) and the unreachable
  "existing root" branch. Keep `assertContained`, the `!entry.archive` throw, the download, the two late conflict checks
  around extract/record (they guard the long download await), the manifest check and cleanup unchanged.

Before (head of `downloadBoard`, after `assertContained`):

```ts
await boardInstallRegistry.load();
const conflict = await installedBoardConflictMessage(entry.id);
if (conflict) throw new Error(conflict);
await boardGitCatalog.load();
const source = boardGitCatalog.getSource(entry.sourceKey);
const offer = selectBoardOffer(...);
... if (!forceZip && selectedTarget?.kind === "git") { ... installGitBoardRelease ... return root; }
if (!entry.archive) throw new Error(t("board.gitVersionUnavailableInSource"));
if (await fs.exists(root)) { const existing = ...; ... boardLifecycle.installVersion(...) ... }
```

After:

```ts
export async function downloadZipBoard(entry: PublishedCatalogEntry, targetParentDir: string,
    installId: string = newInstallId()): Promise<string> {
    const root = fpJoin(targetParentDir, entry.id);
    assertContained(targetParentDir, root);
    if (!entry.archive) throw new Error(t("board.gitVersionUnavailableInSource"));
    if (await fs.exists(root)) throw new Error(`Target folder already exists: ${root}`);
    // ... tempZip download, finalConflict, extractTo, manifest check, lateConflict, record: unchanged ...
}
```

- [x] Delete `updateBoard` (no callers). Fix the stale `updateBoard` mention in the `BoardUpdate.entry` comment (board-updates.ts).
- [x] Remove now-unused imports: `boardLifecycle`, `boardGitCatalog`, `selectBoardOffer`, `installGitBoardRelease`, and
  (after the edit) check `boardInstallRegistry.getByRoot`. `installedBoardConflictMessage` stays (the two late checks).
- [x] `installVersion`/`renameReleasedFolder` stay exactly as they are (US-2341 already put `sameInstalledBoardEntry` and
  `afterInstalledBoardChanged` in `installVersion`).

### 3. New `src/renderer/api/boards/board-version-install.ts`

```ts
export const AGENT_VERSION_POLICY: ExplicitReleasePolicy = { allowPrerelease: false };

type VersionBoard = { id: string; sourceKey?: string };

export type BoardVersionList =
    | { kind: "git"; sourceKey: string; releases: BoardReleaseEntry[] }   // newest first, errors/prereleases included
    | { kind: "zip"; versions: PublishedBoardVersion[] };

export type VersionInstallResult =
    | { root: string }
    | { cancelled: "git-switch" | "zip-install" };                        // a worker returned false (it already notified)

export interface LatestInstallOptions {
    installId?: string;
    /** Refuse an entry whose `minAppVersion` is newer than the app (the agent API; Board Info already filters tiles). */
    refuseIncompatible?: boolean;
    /** Board Info: ask the user about an untracked folder at the target. Without it that folder is an error. */
    confirmReplaceFolder?: (root: string) => Promise<boolean>;
    /** Board Info: wrap the actual work to show phase/progress. Called once, after every check passed. */
    track?: <T>(start: () => Promise<T>, target: BoardOfferTarget) => Promise<T>;
}

export interface VersionInstallOptions {
    dir: string;
    policy: ExplicitReleasePolicy;
    refuseIncompatible?: boolean;
}

class BoardVersionInstaller {
    listVersions(board: VersionBoard): Promise<BoardVersionList | undefined>;
    publishedVersionResults(board: VersionBoard, policy: ExplicitReleasePolicy): Promise<PublishedVersionResult[]>;
    installLatest(entry: PublishedCatalogEntry, dir: string, options?: LatestInstallOptions): Promise<string | undefined>;
    installVersion(entry: PublishedCatalogEntry, version: string, options: VersionInstallOptions): Promise<VersionInstallResult>;
    installZipVersion(installed: InstalledBoardEntry, version: PublishedBoardVersion, name: string): Promise<boolean>;
    installUpdateTarget(installed: InstalledBoardEntry, target: BoardOfferTarget, zip: { name: string; archive?: PublishedBoardArchive }): Promise<boolean>;
    private adoptZipInstall(installed: InstalledBoardEntry, sourceKey: string): Promise<InstalledBoardEntry>;
    private releasesFor(sourceKey: string, boardId: string): Promise<BoardReleaseEntry[]>;
}
export const boardVersionInstaller = new BoardVersionInstaller();
```

`installLatest` returns `undefined` only when `confirmReplaceFolder` answered no (Board Info silently stops, as today).

- [x] `listVersions(board)`: Git list when the source is known and not the default one, otherwise the ZIP history.

```ts
async listVersions(board: VersionBoard): Promise<BoardVersionList | undefined> {
    const source = board.sourceKey ? boardGitCatalog.getSource(board.sourceKey) : undefined;
    if (board.sourceKey && source && !source.isDefault) {
        return { kind: "git", sourceKey: board.sourceKey, releases: await api.listGitBoardReleases(board.sourceKey, board.id) };
    }
    const history = await publishedBoards.getVersions(board.id);
    return history ? { kind: "zip", versions: history.versions } : undefined;
}
```

Agent semantics kept: the old code branched on `!source?.isDefault`; an `entry` always has an enabled, known source, so the
two conditions agree for every `app.boards` call. Board Info's ZIP model passes `sourceKey: owningSourceKey(installed)`
(possibly `undefined` when no default source is known, which still serves the ZIP history as today).

- [x] `publishedVersionResults(board, policy)` (the agent shape; mapping moves out of `boards.ts`):

```ts
const list = await this.listVersions(board);
if (!list) return [];
const installedVersion = boardInstallRegistry.getById(board.id)?.version;
if (list.kind === "zip") return list.versions.map((v): PublishedVersionResult => ({ version: v.version, date: v.date,
    notes: v.notes, minAppVersion: v.minAppVersion, compatible: publishedBoards.isCompatible(v.minAppVersion),
    installed: v.version === installedVersion }));
return list.releases.filter((release) => isSelectableRelease(release, policy)).map((release): PublishedVersionResult => {
    const minAppVersion = releaseMinAppVersion(list.sourceKey, board.id, release.version);
    return { version: release.version, date: release.date, notes: release.body,
        ...(minAppVersion ? { minAppVersion } : {}), compatible: publishedBoards.isCompatible(minAppVersion),
        installed: release.version === installedVersion };
});
```

  `releaseMinAppVersion` (module-private) reads the mirror:
  `boardGitCatalog.get(sourceKey)?.result?.boards.find((b) => b.id === boardId)?.releases.find((r) => r.version === version)?.manifest?.minAppVersion`.
  `boardGitCatalog` already has `get`; no change to that file (US-2345 edits it).

- [x] `releasesFor(sourceKey, boardId)`: the one "list releases, then confirm the source is still enabled" step.

```ts
const releases = await api.listGitBoardReleases(sourceKey, boardId);
if (!await boardGitCatalog.confirmSourceEnabled(sourceKey)) throw new Error(t("board.gitVersionUnavailableInSource"));
return releases;
```

- [x] `installVersion(entry, version, options)`, the explicit-version router. Merges `downloadPublishedVersion`,
  `installPublishedVersion` and both `app.boards` Git branches.

```ts
async installVersion(entry, version, { dir, policy, refuseIncompatible }): Promise<VersionInstallResult> {
    await Promise.all([boardInstallRegistry.load(), boardGitCatalog.load()]);
    const installed = boardInstallRegistry.getById(entry.id);
    if (installed && boardGitCatalog.owningSourceKey(installed) !== entry.sourceKey) {
        throw new Error(await installedBoardConflictMessage(entry.id) ?? t("board.gitVersionUnavailableInSource"));
    }
    if (!boardGitCatalog.isSourceEnabled(entry.sourceKey)) throw new Error(t("board.gitVersionUnavailableInSource"));
    const gitOnly = !!installed?.source || !boardGitCatalog.getSource(entry.sourceKey)?.isDefault;
    let zip: PublishedBoardVersion | undefined;
    if (!gitOnly) {
        // Shortcut kept from downloadPublished: the catalog-latest version needs no history lookup (a lagging history file must not fail it).
        zip = version === entry.version && entry.archive
            ? { version: entry.version, minAppVersion: entry.minAppVersion, archive: entry.archive }   // PublishedBoardVersion: version + archive required
            : (await publishedBoards.getVersions(entry.id))?.versions.find((candidate) => candidate.version === version);
        if (!zip) throw new Error(`Version not found for "${entry.id}": ${version}`);
        if (refuseIncompatible && !publishedBoards.isCompatible(zip.minAppVersion)) {
            throw new Error(`This board version requires Persephone ≥ ${zip.minAppVersion}.`);
        }
    }
    const release = selectExplicitRelease(await this.releasesFor(entry.sourceKey, entry.id), entry.id, version, policy);
    if (gitOnly && !release) throw new Error(`Version not found for "${entry.id}" in source ${entry.sourceKey}: ${version}`);
    await boardInstallRegistry.load();
    const current = boardInstallRegistry.getById(entry.id);
    if (installed ? !sameInstalledBoardEntry(current, installed, { ignoreInstalledAt: true }) : current !== undefined) {
        throw new Error(t("board.gitBoardChangedDuringReconciliation"));
    }
    if (installed) {
        if (release) {
            const target = installed.source ? installed : await this.adoptZipInstall(installed, entry.sourceKey);
            const ok = await boardLifecycle.switchGitBoard(target.root,
                { kind: "release", version: release.version, expectedCommit: release.commit });
            return ok ? { root: target.root } : { cancelled: "git-switch" };
        }
        return await this.installZipVersion(installed, zip!, entry.name) ? { root: installed.root } : { cancelled: "zip-install" };
    }
    if (release) {
        await fs.mkdir(dir);
        const root = fpJoin(dir, entry.id);
        await installGitBoardRelease({ sourceKey: entry.sourceKey, boardId: entry.id, root, version: release.version,
            expectedCommit: release.commit, tag: release.tag });          // throws gitTargetFolderExists itself
        return { root };
    }
    const archive = zip!;
    return { root: await downloadZipBoard({ ...entry, version: archive.version, minAppVersion: archive.minAppVersion,
        archive: archive.archive }, dir) };
}
```

`zip!` is safe: `zip` is unset only when `gitOnly`, and the two `zip!` uses are reached only when `!gitOnly` (installed ZIP
with no release; fresh default with no release; a fresh custom source without a release already threw). Add a one-line
comment with that reason (`!` rule).
  Behaviour kept: `downloadPublished` fresh custom source did `fs.mkdir(dir)` first; mkdir is idempotent, so doing it for the
  default-source Git path is harmless. The old explicit `fs.exists(root)` check before `installGitBoardRelease` is dropped
  (the worker throws the same `board.gitTargetFolderExists` text).

- [x] `adoptZipInstall(installed, sourceKey)`: the ZIP-adopt-before-Git-switch block written twice today.

```ts
private async adoptZipInstall(installed: InstalledBoardEntry, sourceKey: string): Promise<InstalledBoardEntry> {
    const result = boardGitCatalog.get(sourceKey)?.result;
    if (!result) throw new Error(t("board.gitCatalogResultUnavailable"));
    if (!boardGitCatalog.isEnabledDefaultSource(sourceKey)) throw new Error(t("board.gitZipInstallCannotAdopt"));
    await adoptDefaultSource(result, { isAdoptable: (key) => boardGitCatalog.confirmEnabledDefaultSource(key) });
    await boardInstallRegistry.load();
    const adopted = boardInstallRegistry.getById(installed.id);
    if (!adopted?.source || !BoardRoot.from(adopted.root).equals(installed.root)) throw new Error(t("board.gitZipInstallCannotAdopt"));
    return adopted;
}
```

- [x] `installZipVersion(installed, version, name)`: the ZIP switch worker call with the Git-install guard (shared by the router
  and Board Info's ZIP list).

```ts
async installZipVersion(installed, version, name): Promise<boolean> {
    if (installed.source) return false;
    return boardLifecycle.installVersion({ root: installed.root, id: installed.id, name, archive: version.archive,
        version: version.version, minAppVersion: version.minAppVersion });
}
```

(`boardLifecycle.installVersion` already toasts the Git-refused text and re-checks; the extra guard keeps the silent `return`
Board Info has today: `if (installed?.source) return;`.)

- [x] `installLatest(entry, dir, options)`: owns the conflict/enabled/offer checks that `downloadBoard` and
  `BoardInfoInstallModel` both did.

```ts
async installLatest(entry, dir, options = {}): Promise<string | undefined> {
    const root = fpJoin(dir, entry.id);
    assertContained(dir, root);
    const conflict = await installedBoardConflictMessage(entry.id);      // loads registry + mirror
    if (conflict) throw new Error(conflict);
    const source = boardGitCatalog.getSource(entry.sourceKey);
    if (!source?.enabled) throw new Error(t("board.catalogSourceDisabled"));
    if (options.refuseIncompatible && !publishedBoards.isCompatible(entry.minAppVersion)) {
        throw new Error(`This board version requires Persephone ≥ ${entry.minAppVersion}.`);
    }
    const offer = selectBoardOffer({ ...entry, isDefault: source.isDefault }, boardGitCatalog.get(entry.sourceKey), undefined, true);
    if (!offer) throw new Error(t("board.gitVersionUnavailableInSource"));
    let replaced = false;
    if (options.confirmReplaceFolder && await fs.exists(root)) {          // an untracked folder (a tracked one is a conflict above)
        if (!await options.confirmReplaceFolder(root)) return undefined;
        await this.recheck(entry);                                         // conflict + confirmSourceEnabled, BEFORE deleting
        try { await fs.removeDir(root, true); }
        catch (error) { throw new Error(errMessage(error, t("board.failedDeleteExistingFolder"))); }
        replaced = true;
    }
    if (!replaced) await this.recheck(entry);
    // ... work below
}
```

  `recheck(entry)` is a private method: `installedBoardConflictMessage(entry.id)` (throw it) then
  `confirmSourceEnabled(entry.sourceKey)` (throw `board.catalogSourceDisabled`); the single late check that replaces the
  model's `lateConflict` + `confirmSourceEnabled` pair and the folder branch's `changedConflict` + confirm.
  The agent path passes no `confirmReplaceFolder`, so an existing folder keeps its texts: `board.gitTargetFolderExists`
  (thrown by `installGitBoardRelease`) for a Git target, `Target folder already exists: <root>` (thrown by `downloadZipBoard`)
  for a ZIP target; the installer does **not** pre-check `fs.exists` itself. Then:

```ts
const target = offer.target;                       // BoardOfferTarget
const work = target.kind === "git"
    ? () => installGitBoardRelease({ sourceKey: target.sourceKey, boardId: entry.id, root, version: target.release.version,
        expectedCommit: target.release.commit, tag: target.release.tag }).then(() => root)
    : () => downloadZipBoard(entry, dir, options.installId);   // downloadZipBoard throws gitVersionUnavailableInSource without an archive
return options.track ? options.track(work, target) : work();
```

  The offer's `sourceEnabled` argument is `true` because the check above already refused a disabled source (`selectBoardOffer`
  default). Agent path unchanged in outcome: a no-offer entry used to fall into the ZIP branch and throw
  `board.gitVersionUnavailableInSource` when it had no archive.

- [x] `installUpdateTarget(installed, target, zip)` (used by `runBoardUpdate`):

```ts
if (target.kind === "git") return boardLifecycle.switchGitBoard(installed.root, target.ref);
if (!zip.archive) return false;
return boardLifecycle.installVersion({ root: installed.root, id: installed.id, name: zip.name, archive: zip.archive,
    version: target.version, minAppVersion: target.minAppVersion });
```

### 4. Delete `src/renderer/api/boards/board-published-install.ts`

- [x] Remove the file after steps 3 and 5 land (`downloadPublishedVersion`, `installPublishedVersion`, `isValidExplicitRelease`).

### 5. `src/renderer/api/boards.ts` (thin callers)

- [x] Imports: drop `downloadBoard`, `downloadPublishedVersion/installPublishedVersion`, `installGitBoardRelease`, `fs` only if
  unused (it is still used by `create`), `boardLifecycle` stays (other methods). Add `boardVersionInstaller`,
  `AGENT_VERSION_POLICY`, `t`.

```ts
getPublishedVersions: async (id, sourceKey) => {
    await ensureCatalog();
    const entry = publishedBoards.resolveEntry(id, sourceKey);
    return entry ? boardVersionInstaller.publishedVersionResults(entry, AGENT_VERSION_POLICY) : [];
},

downloadPublished: async (id, opts) => {
    await ensureCatalog();
    const entry = publishedBoards.resolveEntry(id, opts?.sourceKey);
    if (!entry) throw new Error(`Board not in catalog: "${id}"`);
    const dir = opts?.dir ?? (await defaultInstallDir());
    if (!opts?.version) return (await boardVersionInstaller.installLatest(entry, dir, { refuseIncompatible: true }))!;
    const result = await boardVersionInstaller.installVersion(entry, opts.version,
        { dir, policy: AGENT_VERSION_POLICY, refuseIncompatible: true });
    if ("cancelled" in result) {
        throw new Error(t(result.cancelled === "zip-install" ? "board.gitInstallCancelledOrFailed" : "board.gitSwitchCancelledOrFailed"));
    }
    return result.root;
},
```

  `installLatest` returns `undefined` only with a `confirmReplaceFolder`, which the agent never passes; the `!` carries that
  reason in a one-line comment (or type the no-callback overload so the return is `string`; use overloads if lint rejects `!`).

  `installPublished`: keep the "Already installed + version" block but route it:

```ts
const reg = boardInstallRegistry.getById(id);
if (reg && opts?.version) {
    const result = await boardVersionInstaller.installVersion(entry, opts.version,
        { dir: fpDirname(reg.root), policy: AGENT_VERSION_POLICY });
    return "root" in result ? result.root : undefined;
}
```

  (`dir` is unused for an installed board; `fpDirname(reg.root)` keeps the type honest. Import `fpDirname`.) The rest of
  `installPublished` (trusted early return, Board Info page for a fresh install) is unchanged.

### 6. `BoardInfoInstallModel.download` (Board Info install)

- [x] Keep: `ensureInstallDir`, `activeDownloads`/`cancelled`, progress-event subscription, `setInstallUi/clearInstallUi`,
  the dialog (as `confirmReplaceFolder`). Remove: the three conflict checks, the `source`/`offer` selection, both
  `confirmSourceEnabled` calls, the `entry.archive` check, the `fs.exists`/`tracked` logic, the `removeDir`, and the
  `downloadBoard` import. Imports to drop: `selectBoardOffer`, `installedBoardConflictMessage`, `downloadBoard`, `fs` (check
  `deleteDownload` still uses `fs`: yes, keep), `fpJoin` only if unused.

After (shape):

```ts
async download(entry: PublishedCatalogEntry): Promise<void> {
    await this.ensureInstallDir();
    const dir = this.state.get().installDir;
    if (!dir) return;
    const installId = crypto.randomUUID();
    const identity = publishedBoardIdentity(entry.sourceKey, entry.id);
    try {
        const root = await boardVersionInstaller.installLatest(entry, dir, { installId,
            confirmReplaceFolder: (path) => this.confirmReplaceFolder(path),
            track: (start, target) => this.track(entry, identity, installId, start, target) });
        if (root !== undefined) this.clearInstallUi(entry);
    } catch (error) {
        if (this.cancelled.has(installId)) this.clearInstallUi(entry);
        else this.setInstallUi(entry, { phase: "error", error: gitBoardErrorMessage(error, "board.downloadFailed") });
    } finally { this.activeDownloads.delete(identity); this.cancelled.delete(installId); }
}
```

  `track` sets `installing-git` and wraps `start()` in `ui.showProgress(start(), t("board.installingGitBoard", { version }))` for a
  Git target; for a ZIP target it registers `activeDownloads`, sets `downloading` with `entry.archive?.size`, subscribes to
  `eBoardInstallProgress`, awaits `start()` and unsubscribes in `finally`. `confirmReplaceFolder` is the existing
  `showConfirmationDialog` block (`DELETE_AND_CONTINUE`) returning a boolean. `gitBoardErrorMessage` replaces `errMessage` on the
  ZIP error path (identical for uncoded errors; coded checkout errors never occur there).
  Early errors (conflict, disabled source, no offer) now go through the same `catch` and show the same texts as before
  (except change 5 above).

### 7. `BoardZipVersionsModel`

- [x] `loadVersions(id)`: `const installed = boardInstallRegistry.getById(id); const list = await boardVersionInstaller.listVersions({ id, sourceKey: boardGitCatalog.owningSourceKey(installed) });`
  then `if (list?.kind === "zip") { versions = list.versions; "idle" } else { versions = undefined; "error" }`. Import
  `boardGitCatalog`; drop `publishedBoards`.
- [x] `installBoardVersion(version)`: replace the `installed?.source` guard + `boardLifecycle.installVersion(...)` with
  `if (!installed) return; const ok = await boardVersionInstaller.installZipVersion(installed, version, props.name);`.
  Drop the `boardLifecycle` import.

### 8. `board-updates.ts` `runBoardUpdate`

- [x] Keep the recompute/compare guard (it is `getBoardUpdateForEntry`, the update owner). Replace the last block:

Before:

```ts
if (recomputed.target.kind === "git") return boardLifecycle.switchGitBoard(update.root, recomputed.target.ref);
const archive = currentCatalogEntry?.archive ?? update.entry.archive;
if (!archive) return false;
return boardLifecycle.installVersion({ root: update.root, id: update.id, name: ..., archive, version: recomputed.latestVersion,
    minAppVersion: recomputed.target.minAppVersion });
```

After:

```ts
return boardVersionInstaller.installUpdateTarget(current, recomputed.target, {
    name: currentCatalogEntry?.name ?? update.entry.name,
    archive: currentCatalogEntry?.archive ?? update.entry.archive });
```

  Replace the `boardLifecycle` import with `boardVersionInstaller`. Fix the `updateBoard` comment on `BoardUpdate.entry`.
  (`recomputed.target.version === recomputed.latestVersion` for a ZIP target: both come from `getBoardUpdateForEntry`.)

### 9. Docs (done by `/document`, listed so the task is complete)

- [ ] `doc/architecture/key-files.md` (row at line ~898 and ~901) and `doc/architecture/folder-structure.md` (~165): replace
  `board-published-install.ts` with `board-version-install.ts`; `board-install.ts` row: `downloadZipBoard`/`installVersion`
  (no `downloadBoard`/`updateBoard`).
- [ ] No guide change: `assets/guides/agents/boards/published-boards.md` already says each version is flagged `compatible`;
  signatures and the typings in `src/renderer/api/types/boards.d.ts` are unchanged.

## Parallel tasks and files to avoid

- US-2345 edits `src/renderer/editors/settings/`, adds `board-catalog-sources.ts` and two methods on
  `board-git-catalog.ts`. This task does not edit `board-git-catalog.ts` (the manifest read is a private helper in the new
  module) and does not touch settings.
- US-2344 edits `BoardSourceModel.ts`, `BoardSourceSectionView.ts`, `BoardPublishModel.ts`, `BoardInfoEditorFacade.ts`.
  This task avoids all four. `BoardSourceModel.loadReleases` keeps calling `api.listGitBoardReleases` and `switchTo` keeps
  `boardLifecycle.switchGitBoard`; US-2344 may swap the list call for `boardVersionInstaller.listVersions({ id, sourceKey })`
  (kind `"git"` returns the raw list including prereleases and errors, which the Git tab needs) once this lands.
- Both agent task files `BoardInfoInstallModel.ts` and `BoardZipVersionsModel.ts` are not in US-2344's list; this task owns them.

## Concerns / decisions

- **`allowPrerelease: true` has no caller yet.** The spec asks for the policy as an argument; Board Info's switch is in
  US-2344's file. The parameter is two lines of one function, not a code path. Decision: keep it, no unused constant.
- **Deliberate changes 1-3 are agent-visible** (see Design). Change 1 is the requested decision. Changes 2-3 are the price of
  one routing rule; both only widen or tighten corner cases and can be reverted by adding a `zipHistoryFirst` flag if the
  owner prefers zero agent-facing drift.
- **`ui.showProgress` stays in Board Info** (`track` callback): the agent path never showed a progress toast for a Git install
  and must not start now. ZIP version switches still toast via `boardLifecycle.installVersion` as today.
- **Why not `boardLifecycle.installVersion` for the router:** it is the ZIP worker with the page-release/idle guard; routing
  Git vs ZIP in it would make the lifecycle depend on `published-boards` ZIP history. It stays a worker.
- **Test fixtures:** no unit tests (project rule). Verification is manual/MCP, below.

## Acceptance criteria

- [x] `board-version-install.ts` exists; `board-published-install.ts` is gone; `downloadBoard` and `updateBoard` no longer
  exist; `board-install.ts` no longer imports `board-lifecycle`.
- [x] No `.find((v) => v.version === ...)` release check and no `isValidExplicitRelease` outside `selectExplicitRelease`;
  `grep -rn "listGitBoardReleases" src/renderer` shows only `board-version-install.ts` and `BoardSourceModel.ts`.
- [x] `boards.ts` has no Git/ZIP decision code in `getPublishedVersions/downloadPublished/installPublished`.
- [x] `selectBoardOffer` is called by the installer (latest) and by the update/catalog projections; `BoardInfoInstallModel`
  no longer calls it.
- [x] Texts listed under "byte-identical" match (spot-check by reading the throw sites).
- [x] `npm run typecheck` and `npm run lint` pass (import zones, no cycle, no unused imports).
- [ ] Manual via MCP (`npm start`; one run at a time): (a) `getPublishedVersions` on a default board and on a custom-catalog
  board (compat flags correct; a Git release with a newer `minAppVersion` shows `compatible:false`); (b) `downloadPublished`
  latest and with `version` for a default ZIP board, a default Git board and a custom board (B1 stays fixed); (c)
  `installPublished` with `version` on an installed ZIP board (adopts then switches), an installed Git board, and an
  incompatible version; (d) Board Info install: Git target (progress + success), ZIP target (progress, cancel), untracked
  folder dialog (decline and accept), disabled source; (e) ZIP versions list and switch in Board Info; (f) an update from
  the Editors tree for a Git and a ZIP board.

## Files changed

| File | Change |
|---|---|
| `src/shared/board/board-offer.ts` | add `ExplicitReleasePolicy`, `isSelectableRelease`, `selectExplicitRelease` (+3 imports) |
| `src/renderer/api/boards/board-version-install.ts` | **new**: `BoardVersionInstaller`, `boardVersionInstaller`, `AGENT_VERSION_POLICY`, result/option types |
| `src/renderer/api/boards/board-published-install.ts` | **deleted** |
| `src/renderer/api/boards/board-install.ts` | `downloadBoard` becomes `downloadZipBoard` (header + dead branch removed); delete `updateBoard`; drop unused imports |
| `src/renderer/api/boards.ts` | `getPublishedVersions`, `downloadPublished`, `installPublished` become thin callers; imports |
| `src/renderer/api/boards/board-updates.ts` | `runBoardUpdate` ends in `installUpdateTarget`; imports; comment fix |
| `src/renderer/editors/board-info/BoardInfoInstallModel.ts` | `download` uses `installLatest` with `confirmReplaceFolder` and `track` |
| `src/renderer/editors/board-info/BoardZipVersionsModel.ts` | list and switch through the installer |
| `doc/architecture/key-files.md`, `doc/architecture/folder-structure.md` | module pointers (via `/document`) |

## Files that need no change

`board-lifecycle.ts` (`installVersion`/`switchGitBoard` stay the workers), `board-git-install.ts`, `board-git-adoption.ts`,
`board-git-catalog.ts`, `published-boards.ts`, `board-install-registry.ts`, `installed-board-conflict.ts`,
`installed-board-refresh.ts`, `board-git-errors.ts`, `board-update-query.ts`, `BoardSourceModel.ts`,
`BoardSourceSectionView.ts`, `BoardPublishModel.ts`, `BoardInfoEditorFacade.ts`, `BoardInfoEditorModel.ts` (still forwards
`loadVersions`/`installBoardVersion` to `BoardZipVersionsModel`), `BoardZipVersionsSectionView.ts`, everything in
`src/main/`, `src/ipc/`, `src/renderer/api/types/boards.d.ts`, `src/shared/i18n/` (no new keys), `assets/guides/`,
`assets/languages/`, `BOARD_BRIDGE_VERSION` (no `window.persephone` change).
