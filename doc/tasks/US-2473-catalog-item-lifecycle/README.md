# US-2473: One lifecycle class for toolsets and site extensions

Epic: [EPIC-259](../../epics/EPIC-259.md). Comes after US-2472 (main owns the record) and US-2474 (Release dialog).

## Goal

One renderer class runs load, surface, install, update, remove, review, publish, release and detach for both on-demand
catalog kinds, over the records main owns. CAT-B5 (renderer half), B11 and B17 are fixed with it.

## Background

| Finding | State in the code |
|---|---|
| CAT-2 two copied flows | present: `api/tools/toolset-catalog-*.ts`, `api/site-extension-catalog-*.ts` |
| CAT-7 / NAV-4 (renderer) | present: `catalog-install-kinds.ts`, `CatalogPublishCoordinator.ts`, `CatalogSearchView.ts`, `namespaces/catalog.ts` |
| CAT-B5 endless retry | present: a failed `OnDemandCatalog.loadOnce` notifies, `ToolsetCatalogSurface` and `CatalogSearchView` answer every notification with a new load |
| CAT-B11 name conflict blocks all | present: `loadToolsetCatalogInstalls` throws |
| CAT-B17 hex key as source name | present: names come from loaded results (`catalogUpdateSurface`, `CatalogSearchView`, install conflict messages) |

All paths below are under `src/renderer/` unless they start with `src/`.

## Implementation plan

### 1. `api/catalog/catalog-installs.ts` (new): the mirror

```ts
class CatalogInstalls extends MainSnapshotMirror<CatalogInstallSnapshot> {
    constructor() { super({ revision: -1, records: [] }); }
    protected fetch() { return api.listCatalogInstalls(); }
    protected subscribeToMain() { this.attach(rendererEvents.eCatalogInstallsChanged, (s) => this.apply(s)); }
    protected revisionOf = (s: CatalogInstallSnapshot): number => s.revision;
    // The base commits an equal revision, which notifies, which pulls again: an endless loop.
    protected override mergePull(current: CatalogInstallSnapshot, pulled: CatalogInstallSnapshot) {
        return pulled.revision > current.revision ? pulled : undefined;
    }
}
export const catalogInstalls = new CatalogInstalls();
```
Every read by the lifecycle calls `reload()` (main drops dead records and moves site-extension records on the list call).
`load()` is not used: it pulls once.

### 2. `api/catalog/catalog-item-kind.ts` (new): the policy

```ts
export type CatalogInstallResult = { installed: true; id: string; version: string } | { installed: false; reason: "cancelled" };
export type CatalogRemoveResult = { removed: true; id: string; revokedTrust: boolean } | { removed: false; reason: "cancelled" };
export interface CatalogUpdateCandidate { record: CatalogInstallRecord; release: OnDemandCatalogRelease; sourceName: string }

export interface CatalogItemKind<Checked = unknown> {
    readonly kind: OnDemandCatalogKind;
    readonly descriptor: CatalogKindDescription;
    readonly messages: { invalidId: string; noRelease: string; idConflict: MessageKey; sourceDetach: MessageKey };
    prepare(): Promise<void>;                                   // state the flow reads; before the mirror reload
    targetRoot(id: string): Promise<string>;                    // the folder the user confirms
    assertInstallable(name: string, root: string): Promise<void>;
    confirmInstall(entry: OnDemandCatalogEntry, sourceName: string, release: OnDemandCatalogRelease): Promise<boolean>;
    captureTrust(id: string, root: string): () => Promise<void>; // returns "restore what was there"
    checkInstalled(record: CatalogInstallRecord, release: OnDemandCatalogRelease, action: "install" | "update"): Promise<Checked>;
    grantTrust(record: CatalogInstallRecord, checked: Checked): Promise<void>;
    confirmUpdate(candidate: CatalogUpdateCandidate): Promise<boolean>;
    confirmRemove(record: CatalogInstallRecord): Promise<boolean>; // asks and re-checks; false = cancelled
    revokeTrust(record: CatalogInstallRecord): Promise<boolean>;   // true when a grant was removed
    refresh(id: string): Promise<void>;                            // the kind's own list
    findLocal(id: string): Promise<{ id: string; root: string }>;  // for publish and review
    registerPublished(record: CatalogInstallRecord): Promise<void>;
}
```
Implementations: `api/catalog/toolset-catalog-item.ts` and `api/catalog/site-extension-catalog-item.ts`.

### 3. Differences between the two copies, and where each goes

| Step | Toolset today | Site extension today | In the new code |
|---|---|---|---|
| prepare | `registeredTools.ensureInitialized()` | none (folder bound by `getRoot`) | toolset: the same. Site: `siteExtensionStore.getRoot()` then `siteExtensionTrust.load()`, so main knows the bound folder before it lists |
| target | `fs.resolveDataPath("tools")` + id | `siteExtensionStore.folderFor(id, await getRoot())` | `targetRoot`; the `installParent` / `registration` guards are deleted |
| id conflict text | `tools.toolsetCatalogIdConflict` | `tools.siteExtensionCatalogIdConflict` | `messages.idConflict`, source = `catalogSourceName(key)` |
| item already installed | update if same source | update | lifecycle: other source = conflict, same source = `update(id)` |
| folder exists before the question | `tools.catalogForeignFolder` | same | lifecycle |
| name conflict before the question | `findRegisteredToolsetNameConflict` | none | `assertInstallable`: `toolsTrust.load()`, `registeredTools.refresh()`, conflict => `tools.toolsetCatalogNameConflict`. Site: resolves |
| after the question | record appeared; root, folder, name re-check; source/entry/release/treeHash re-check | root/parent re-check ("folder changed") | lifecycle calls `assertInstallable` again. Record, folder, root and commit are main's checks (`CATALOG_ID_IN_USE`, `CATALOG_FOLDER_EXISTS`, `CATALOG_TARGET_CHANGED`). The treeHash compare against the cached catalog goes: the confirmed commit fixes the tree |
| question (install) | tools and env names | hosts, fetch hosts, request rules | `confirmInstall`, texts unchanged |
| check of the installed item | manifest read, `validateToolsManifest`, `summarizeCatalogManifest` equals `release.summary`, version, commit | `siteExtensionStore.validateInstalled` (catches a host conflict), version, commit, permission set match on **install only** | `checkInstalled`; failure = `tools.catalogTargetChanged` (or the validator's text). Do **not** add the permission match to update: changed permissions stay untrusted and the browser asks again |
| name conflict after | all records on every load (B11) | none | toolset `checkInstalled`: `registeredTools.refresh()`, conflict of this item only |
| trust state re-check | already trusted folder => refuse | none | toolset `checkInstalled` when `action === "install"` |
| trust grant (install dialog only) | `toolsTrust.trust(root)` | `trust(id, hosts, fetchHosts, requestRules)` from the listing | `grantTrust` |
| trust restore | `untrust(root)` | prior grant again (with `setEnabled(false)` when it was off) or `revoke`, only while the bound folder is still the record's parent | `captureTrust` |
| local changes | `hasTrackedCatalogChanges` | `modified.length \|\| deleted.length` (same rule) | lifecycle uses `hasTrackedCatalogChanges` before the question; main refuses again (`CATALOG_LOCAL_CHANGES`) |
| update question | plus new tools and new env names, compared with the registered listing | version and source | `confirmUpdate`; compare the listing root with `fpNormalizeForCompare` |
| refresh and `sameRelease` after the update question | both | both | deleted: main checks `ref.expectedCommit` |
| remove question | `.env` warning; after the answer: record unchanged, `.env` asked again when it appeared or went (and once more must hold), trust state unchanged | plain question with the manifest name | `confirmRemove`, each re-check and error text kept |
| publish | trusts (registers) the root when untrusted | trust left as it is | `registerPublished` |
| publish: `validateInstalled` before recording | none | yes | gone: main records inside the publish; a publish is never reverted |
| release | record written by renderer | same | main writes it |

### 4. `api/catalog/catalog-item-lifecycle.ts` (new)

```ts
export class CatalogItemLifecycle implements CatalogPublishHost {
    constructor(readonly policy: CatalogItemKind, readonly onDemand: OnDemandCatalog);
    get kind(): OnDemandCatalogKind;
    records(): Promise<CatalogInstallRecord[]>;            // prepare, catalogInstalls.reload(), filter by kind
    record(id: string): Promise<CatalogInstallRecord | undefined>;
    surface(): Promise<{ records: CatalogInstallRecord[]; updates: Map<string, CatalogUpdateCandidate>; sourceNames: Map<string, string> }>;
    subscribeInstalls(listener: () => void): () => void;   // only when this kind's records change (compare JSON)
    install(id: string, options?: { sourceKey?: string; version?: string }): Promise<CatalogInstallResult>;
    update(id: string): Promise<CatalogInstallResult>;
    uninstall(id: string): Promise<CatalogRemoveResult>;
    review(id: string, sourceKey: string): Promise<CatalogPublishFile[]>;
    publish(id: string): Promise<CatalogKindPublishResult | undefined>;   // findLocal + dialog
    release(id: string): Promise<CatalogKindReleaseResult | undefined>;   // record() + dialog
    openPublish(item: { id: string; root: string }, onChanged?: () => Promise<void>): Promise<CatalogKindPublishResult | undefined>;
    openRelease(record: CatalogInstallRecord, onChanged?: () => Promise<void>): Promise<CatalogKindReleaseResult | undefined>;
    publishItem(request: CatalogKindPublishRequest): Promise<CatalogKindPublishResult>;           // CatalogPublishHost
    releaseItem(record: CatalogInstallRecord, input: { include: string[]; version: string; pullRequest: boolean; notes: string }): Promise<CatalogKindReleaseResult>;
    afterPublish(): Promise<void>;                          // onDemand.refresh() + policy.refresh
    listBySource(sourceKey: string): Promise<string[]>;
    detachBySource(sourceKey: string, ids: readonly string[]): Promise<void>;  // api.detachCatalogItems
}
```
`surface()` reads the cached catalog state and never loads it. `release(id)` and `publish(id)` now load first (today
`release` answers "not found" until something loaded the records).

**install**: `isValidId`; `prepare`; `onDemand.load()`; `selectCatalogInstall` (else `noRelease`); record (conflict or
update); `root = targetRoot`; `fs.exists(root)`; `assertInstallable`; `confirmInstall`; `assertInstallable`; then:

```ts
const restoreTrust = this.policy.captureTrust(id, root);
const record = await api.installCatalogItem({ kind, id, sourceKey, root,
    ref: { kind: "release", tag, version, expectedCommit: commit } });    // a failure here: main cleaned up
let trustTried = false;
try {
    const checked = await this.policy.checkInstalled(record, release, "install");
    trustTried = true;
    await this.policy.grantTrust(record, checked);
    await this.refreshAll(id);                    // policy.refresh + catalogInstalls.reload()
} catch (error) {
    await this.takeBack(record, error, trustTried ? restoreTrust : undefined);
}
```
`takeBack` runs, each in its own `try`: trust restore (first, so trust never outlives the files), `api.revertCatalogItem(
{ kind, id, commit: record.commit })`, `refreshAll`. All good: rethrow `error`. Otherwise throw
`` `${errMessage(error)} Rollback failed: ${failures.join("; ")}` `` with `cause`. When revert fails the item stays listed and
can be removed.

**update**: `onDemand.load()`; record (else "install not found"); candidate (else "No newer stable release…"); status
(`hasTrackedCatalogChanges` => `tools.catalogLocalChanges`); `confirmUpdate`; `api.updateCatalogItem({ kind, id,
commit: record.commit, ref })`; `checkInstalled(next, release, "update")`; `refreshAll`; on a failure after the update,
`takeBack(next, error)`. No trust step.

**uninstall**: record (else "install not found"); `confirmRemove` (false => cancelled);
`api.uninstallCatalogItem({ kind, id, commit: record.commit })` (a failure: nothing was revoked, the item stays, the message is
`Toolset removal was incomplete and can be retried: …` as today, "Site extension…" for that kind); `revokeTrust(record)`; `refreshAll`.
A failed revoke is reported; the folder is already gone.

**Coded errors** map in one private method (`CATALOG_SOURCE_UNAVAILABLE` and `CATALOG_INSTALLS_CHANGED` keep main's text): `CATALOG_TARGET_CHANGED` → `tools.catalogTargetChanged`, `CATALOG_LOCAL_CHANGES` →
`tools.catalogLocalChanges`, `CATALOG_FOLDER_EXISTS` → `tools.catalogForeignFolder`, `CATALOG_ID_IN_USE` → `messages.idConflict`.
Keep the code on the thrown error (`codedError`). The tests assert "already exists", "local changes", "already installed from".

**publishItem** calls `api.publishCatalogItem(request)`, and for `kind: "done"` reloads the record and calls
`registerPublished`. The "installed from another source or folder" guard (`assert*PublishAllowed`) is main's
(`CATALOG_ID_IN_USE`, before any push). US-2472 refuses before the push, so no guard stays here.

### 5. Instances, facades, cycle

- `api/catalog/catalog-lifecycles.ts` (new): `export const catalogLifecycles: Record<OnDemandCatalogKind, CatalogItemLifecycle>`;
  registers each one with `registerCatalogInstallKind` (`listBySource`, `detachBySource`, `messages.sourceDetach`).
- `api/tools/toolset-catalog.ts`, `api/site-extension-catalog.ts`: keep the interfaces, object names and members (call paths
  unchanged); each method calls `catalogLifecycles.<kind>`. `toolset` `uninstall` drops `revokedTrust` from the result.
- Cycle: lifecycle → `CatalogPublishDialog` → `CatalogPublishCoordinator`. So the coordinator imports **no** catalog module from
  `api/`: `CatalogPublishModel.ts` declares `CatalogPublishHost { kind; publishItem; releaseItem; afterPublish }`, and the dialog
  options carry `host` instead of `kind`. Type-only imports the other way.
- `api/catalog/catalog-install-kinds.ts`: keep only the handler map (boards register there). Delete `resolve*Target`,
  `register*Permissions`, `registerToolsetCatalogRoot` and their imports. Remove `installParent`, `registration` and
  `DeferredCatalogInstallSlot` from `src/shared/catalog/` if US-2472 left them.
- `api/catalog/catalog-release-selection.ts` (new): `releaseFor`, `selectCatalogInstall`, `updateCandidate` (moved unchanged).
- `api/catalog/catalog-sources.ts`: add `catalogSourceName(key)` = `getSources()` `displayName` `?? key`. Used by surfaces
  (`sourceNames` built from all sources, after `await catalogSources.load().catch(() => undefined)`), the conflict text and
  `CatalogSearchView`.

### 6. `api/catalog/on-demand-catalog.ts` (B5)

- State gets `error?: string`. `load()` still tries on every explicit call. In `loadOnce` move `await catalogSources.load()`
  **inside** the `try` (else a failing source list loops without an `error`), clear `error` when a load starts, and in `catch`
  set `{ loaded: false, loading: false, sources: [], error: errMessage(error) }` in one update.
- New `loadAfterReset()`: when `!loaded && !loading && !error`, `void this.load().catch(() => undefined)`. A notification calls
  only this: after a source change the open view still fills itself; after a failure nothing starts.
- Subscribers: `ToolsetCatalogSurface` and `CatalogSearchView` (change); `RepositoriesModel` (only counts, no change).
  `SiteExtensionsTab` does not subscribe; its trust and settings callbacks use `loadAfterReset()`, mount and its Refresh button
  call `load()`.
- `CatalogSearchView`: `sync` filters `cache.state` itself (move the query filter into an exported `filterCatalogSources(sources,
  query)`; `search()` uses it) and shows `state.error`; it never calls `search()` / `load()`. `syncSurface` uses `surface()`.
  `onMount` and the Refresh button load.
- `editors/tools-hub/ToolsetCatalogSurface.ts`: `load()` = `onDemand.load().catch(noop)` then `render()`; `render()` = `surface()`,
  inside `guard("Toolset catalog", …)`, with a `disposed` flag and a generation checked after each `await` (no `onChange`
  after `dispose`). Subscriptions call `cache.loadAfterReset(); void this.render();`.

### 7. Kind strings

- `api/catalog/catalog-kind-ui.ts` (new): `catalogKindUi: Record<OnDemandCatalogKind, { descriptor, icon, kindLabel,
  publishTitle, releaseTitle, publishVersionRequired, noneInRepositories, repositoriesHelp, noneInCatalogs, noMatch }>`
  (message keys). Use the shared descriptor record of US-2472 for `descriptor` when it exports one.
- Replace the kind comparisons: `CatalogPublishCoordinator.ts`, `CatalogInstalledDetailsView.ts`, `CatalogSearchCardView.ts`,
  `CatalogSearchView.ts` (the `adapters` record and `CatalogSearchAdapter` go; props take the lifecycle; `SearchHubView.ts`
  passes `catalogLifecycles[...]`), `namespaces/catalog.ts` (a local record `{ members, summary }`).
- Not kind checks, keep: `release.summary.kind` narrowing, `node.kind` in `editors/tools/ToolsTreeView.ts`.
- English: add `tools.catalogActionFailed` "Catalog action failed." and `tools.catalogNone` "None" to
  `src/shared/i18n/en/tools.ts`; toolset paths use them instead of `tools.siteExtensionActionFailed`, `tools.noRequestRules`,
  `tools.noFetchHosts`. Site-extension paths keep theirs.

### 8. Callers

- `api/site-extension-management.ts`: `confirmAndRemoveSiteExtension` first reads `catalogLifecycles.siteExtension.record(id)`;
  with a record it returns `uninstall(id)` mapped to `{ removed: <folder existed>, revokedTrust }` (the lifecycle asks);
  without one it asks and deletes as today. Both use `askSiteExtensionRemoval(name)` exported by the site kind file.
- `api/boards/board-catalog-sources.ts`: delete the two `load*CatalogInstalls` calls; the retry also catches
  `isCoded(error) && error.code === CATALOG_INSTALLS_CHANGED` (the registry error stays for boards).
- `editors/tools-hub/SiteExtensionsTab.ts`: `catalogSurface` from `surface()`, update via `lifecycle.update`, publish and
  release via `openPublish` / `openRelease` through `CatalogPublishSurface`; also subscribe `subscribeInstalls`.
- `editors/tools-hub/CatalogPublishSurface.ts`: `open(root: string, run: () => Promise<unknown>)`, same busy guard.
- `components/catalog-publish/CatalogPublishCoordinator.ts`: `submit` calls `host.publishItem` / `host.releaseItem`, then
  `host.afterPublish()` and `onChanged()`; delete the record building, the per-kind branches and the dead
  `if (!descriptor.manifestFile)` check. Keep what US-2474 did with `action` and `CatalogPublishDialogView.ts`.
- `api/types/site-extensions.d.ts` (and the generated `assets/editor-types/site-extensions.d.ts`): `CatalogInstallResult` from
  `"../catalog/catalog-item-kind"`. `api/types/tools.d.ts` needs no change.

Delete: `api/tools/toolset-catalog-install.ts`, `-updates.ts`, `-management.ts`; `api/site-extension-catalog-install.ts`,
`-updates.ts`; `api/catalog/catalog-install-coordinator.ts`, `catalog-update-coordinator.ts`, `catalog-removal-coordinator.ts`,
`catalog-install-rules.ts`, `catalog-publish-actions.ts`.

## Concerns

- US-2472 removes `switchCatalogItem` / `dropCatalogItemIndex`, which the present renderer calls: the tree does not type-check
  between the two tasks. Implement this right after US-2472, or both in one run.
- "A notification never starts a load again" (epic) is read as: not after a failure. A source change still reloads an open view
  (`loadAfterReset`), else a new repository would show nothing until Refresh.
- Updating the toolset that is itself in a name conflict is refused and taken back (design: checked after update). Removing it,
  or renaming the other one, solves it.
- A trust entry left by a hand-deleted toolset folder still refuses the install with the name-conflict text (as today).
- `revert` needs main's session memory; after a restart in between there is nothing to revert, which cannot happen inside one flow.

## Acceptance criteria

- No file in `src/renderer` writes `installedToolsets.json` or `installedSiteExtensions.json`; boards alone use `CatalogInstallRegistry`.
- One lifecycle class; `grep` finds no `=== "toolset"` kind test in `src/renderer` outside the two kinds named above as kept.
- Every question and re-check of the table in section 3 is present; call paths and `data-name` values are unchanged.
- B5, B11, B17 tests pass; a failed install or update leaves files, record and trust as before.
- `npm run typecheck`, `npm run lint` pass (no import cycle, no new zone exception).

## Tests

Written, not run.

| File | Test | On the present code |
|---|---|---|
| `integration-test/tests/tools/catalog/item-lifecycle.test.mjs` | US-2473 a toolset name conflict blocks only the conflicting item, which can still be removed | fails: update of the other item throws the name conflict |
| same | US-2473 installed items of a disabled repository show the repository name | fails: the key is shown |
| same | US-2473 a failed catalog load is not repeated until Refresh, which recovers | fails: the load count grows (IPC hook answers `loadOnDemandCatalog` with an error) |
| `integration-test/tests/browser/site-extensions/catalog-item-lifecycle.test.mjs` | US-2473 a failed check or trust step takes a site extension install or update back completely | guard: expected to pass today, the revert path is new |

The "also offline" part of revert is main's and cannot be cut between the two IPC steps from a test. A locked install file and
a failed revert are not reachable by the suite.

Existing tests in `tools/catalog/`, `tools/tools-hub/`, `browser/site-extensions/` and
`boards/catalog/kind-neutral-catalog.test.mjs`: no assertion changes from this task (texts, call paths, `data-name` values and
file formats stay). The tools-hub card tests and `catalog-install.test.mjs` of both kinds are the regression set to run.

## Files changed

| File | Change |
|---|---|
| `api/catalog/`: `catalog-installs.ts`, `catalog-item-kind.ts`, `catalog-item-lifecycle.ts`, `toolset-catalog-item.ts`, `site-extension-catalog-item.ts`, `catalog-lifecycles.ts`, `catalog-kind-ui.ts`, `catalog-release-selection.ts` | new |
| `api/catalog/`: `on-demand-catalog.ts`, `catalog-sources.ts`, `catalog-install-kinds.ts` | rewritten in part |
| `api/tools/toolset-catalog.ts`, `api/site-extension-catalog.ts` | facades over the lifecycle |
| `api/site-extension-management.ts`, `api/boards/board-catalog-sources.ts` | callers |
| `components/catalog-publish/`: `CatalogPublishCoordinator.ts`, `CatalogPublishModel.ts` (`CatalogPublishDialog.ts` if the option types need it) | `host` |
| `editors/tools-hub/`: `ToolsetCatalogSurface.ts`, `CatalogSearchView.ts`, `SearchHubView.ts`, `SiteExtensionsTab.ts`, `CatalogPublishSurface.ts`, `CatalogInstalledDetailsView.ts`, `CatalogSearchCardView.ts` | callers, B5, B17, kinds |
| `scripting/ai-vision/namespaces/catalog.ts` | record by kind |
| `api/types/site-extensions.d.ts`, `assets/editor-types/site-extensions.d.ts`, `src/shared/i18n/en/tools.ts` | type path, 2 keys |
| the ten files under "Delete" | deleted |

`doc/architecture/key-files.md` (the two catalog rows) is for `/document`.

No change needed: `api/catalog/catalog-install-registry.ts` and `api/boards/board-install-registry.ts` (boards),
`editors/tools-hub/RepositoriesModel.ts`, `TrustedToolsListView.ts`, `scripting/ai-vision/namespaces/index.ts` and `tools.ts`,
`api/site-extensions-agent.ts`, `api/site-extension-trust.ts`, `api/tools/registered-tools.ts`, `api/tools/tools-trust.ts`,
`core/state/MainSnapshotMirror.ts`.

## Results on the unfixed code (2026-12-23)

The three `item-lifecycle` tests failed as expected ("already registered from another folder" for the other item; "Installed from
9d9c85d5c18ea2f3"; the load count grew). The site-extension guard passed, as planned.

## Results after the fix

All 4 passed. Trust is now revoked after the folder is gone, so the test waits for it.
