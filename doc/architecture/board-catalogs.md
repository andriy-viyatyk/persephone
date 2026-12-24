# Board and add-on catalogs

Where boards, toolsets and site extensions come from, and how they are installed, updated and published. The board
model and trust are in [boards.md](boards.md); the Tools & Editors surfaces are in [editors.md](editors.md).

## Published boards

**Published catalog:** boards published to a GitHub repo (`andriy-viyatyk/persephone-boards`) can be discovered and
installed in-app. The main-process `published-boards-service.ts` fetches the raw `boards-manifest.json` (24h-gated,
cached for offline use, and `isSafeBoardId`-guarded so a traversal/separator `id` never becomes an install path); a
`board-download-service.ts` streams the per-board release ZIP with an incremental sha256 verify. On the renderer,
`published-boards.ts` holds the catalog reactively, and `board-install.ts` / `board-install-registry.ts` /
`board-updates.ts` handle the sha256-verified download → extract → registry-record install (which trusts *nothing* —
the code lands on disk inert for review), in-place folder-swap updates and rollbacks that never destroy a working
board, and silent update detection. Installation and properties both flow through the **Board Info editor**
(`editors/board-info/`); registration is always the separate `showTrustBoardDialog` consent step, so an installed
catalog board is indistinguishable from a locally-authored trusted board once registered. A catalog entry may
declare a **screenshot** — a bare file name, guarded like the `id` because it is interpolated into a raw URL, and
resolved to a URL as the catalog leaves the service rather than stored with it. It is shown on the catalog surfaces,
loaded directly from the repo, and excluded from the release ZIP. The optional `retiredInAppVersion` manifest field
hides an entry from discovery at and after that app version; it does not make an installed board incompatible or
remove its catalog record from Board Info and version management. Older cached records have no retirement cutoff
until a refresh supplies it.

Board Info replaces an existing untracked folder, and a version switch swaps folders, through `board-install.ts`: the
old folder is moved aside, the new one is put in place, and only then is the old one deleted; a failure puts it back.
The aside name of a replaced folder (`.<id>.replaced-<uuid>`) is one that no cleanup deletes.

The full catalog contract, the screenshot rule and the Board Info screen are in
[editors.md](editors.md#editor-catalog).

## Sources

The source registry stores ordered `{ key, url, branch, name?, enabled }` entries (version 2); version 1 entries
migrate as enabled sources without custom names. The built-in `persephone-boards` source is always registered but
can be disabled. Disabled sources are not refreshed and do not contribute published entries or update offers. Each
enabled Git source has its own clone and refresh result. The renderer projects the built-in ZIP catalog and each
other source's newest stable release manifests into one list, preserving source order and showing source labels when
multiple sources are enabled. A board id can be installed only once across all sources, because its data directory
remains keyed by id; installs and updates resolve through that installed board's own source. The source is
identified in the Trust board dialog and Board Info, while Publish targets an enabled source chosen by the user.
Editor claims use manifest priority first, then prefer local boards, then the configured source order.

The registered sources (repositories) belong to every catalog kind. In main, `CatalogSourceService`
(`src/main/catalog/catalog-source-service.ts`) owns their list and the lifecycle of one source: add, remove, enable, move,
and `requireSource`, the one rule for whether a source can be used now. Each source has one blob-less `catalog.git` clone
under `data/board-sources/`; the folder and file names say "board" because released versions wrote them.
The layers are Git (`main/git/`), then catalogs (`main/catalog/`), then boards (`main/board-catalog/`), and import zones keep that order.
A new source is accepted only after its first refresh, which reads the board catalog, so `BoardCatalogResults` connects
itself to the source service as its `CatalogSourceContent`. In the renderer, `catalogSources` mirrors the list and
`catalog-source-actions.ts` runs the user's actions.

## Git catalog and checkout

**Git board catalog and checkout:** `src/shared/board/` owns validation for `catalog.json`, exact
`<board-id>-v<semver>` release tags, SemVer ordering, refresh results, checkout refs and update offers;
`src/shared/catalog/` validates source URLs and branches. The main-process `boardCatalogResults` in
`src/main/board-catalog/` fetches the configured branch and tags of a source into its clone, batches missing release
manifests by object id, and preserves the last successful result after a failed refresh. `catalog-scheduler.ts`
refreshes registered sources shortly after startup and daily; `main/catalog/catalog-operation-queue.ts` serializes
operations per source and installed root. The `board-checkout.ts` engine installs each catalog subfolder into the
existing board root with a per-root index in the catalog clone. A private ref pins the installed commit, and registry
metadata records the source, tag or branch, commit and tree hash. Updates and ref switches reject tracked local edits,
recheck compatibility and target identity before changing files, and roll back failed tree application. Adoption of a
ZIP install hashes the existing files and writes registry/index metadata without replacing those files. The
main-script diagnostic scope can inspect catalog state; renderer operations use typed board IPC.

For a board with a matching release in the last successful Git refresh, the published list installs and updates
through the Git checkout engine; the ZIP remains the fallback for boards without a current Git release. After a
successful refresh, matching ZIP installs are adopted in place by recording their Git tree and index. The published
manifest remains the source of display metadata. A Git-installed board waits for the next successful Git refresh
when updates are unavailable rather than falling back to ZIP. Board Info exposes release, branch and commit lists,
the checked-out ref and local status; switching refs or discarding tracked edits asks for confirmation. Untracked
files are preserved by discard, and a board switched to a branch or commit can return to the latest stable release.

## Toolset and site-extension catalogs

Toolsets and site extensions use the shared Git catalog snapshot engine in `src/main/catalog/`, with kind policy in
`src/shared/catalog/` and board-specific behavior remaining under `src/shared/board/` and `src/main/board-catalog/`.
Their `tools-catalog.json` and `extensions-catalog.json` files and `tools/<id>/v<semver>` and
`extensions/<id>/v<semver>` tags are loaded only when the user opens their Search surfaces or explicitly refreshes;
the daily board scheduler does not fetch them. A branch with no catalog file is an empty catalog, so publishing can
create its file; a remote with no refs is rejected as an empty repository. Publish and release use the common review
dialog and typed catalog IPC. `src/shared/catalog/catalog-publish.ts` owns what is left out for every kind: secret
paths (`.env*`, any case) are never published.

Main owns the install record of a toolset or site extension. `CatalogInstallStore` keeps one record per kind and id
and broadcasts a snapshot with a revision, which every window mirrors. `CatalogInstallService` changes the files and
the record inside the item's root and source lock: the renderer names the item and the commit it saw, and main takes
the folder from its own record. A failed step leaves the item as it was, and `revert` takes back the last install or
update from local objects. An entry this version cannot read stays in the file. The record of a deleted folder is
dropped only when the parent folder is there. A record's `origin` says whether the folder was `installed` or
`published` in place; `catalogFolderRemoval` (`src/shared/catalog/catalog-install.ts`) lets removal delete only an
installed folder, and otherwise the item is just unregistered. In the renderer, one `CatalogItemLifecycle` per kind runs the flows,
and `CatalogItemKind` holds what differs: texts, checks, trust and list refresh. Boards keep their own flow and
`CatalogInstallRegistry`.

## Adding an on-demand kind

To add an on-demand kind, add it to `OnDemandCatalogKind` and `CatalogKindDescription`; the compiler then lists each
`Record<OnDemandCatalogKind, ...>` to fill: the descriptor and summary in `src/shared/catalog/`; the install root,
record file and repository in `src/main/catalog/`; and the texts, lifecycle (with its `CatalogItemKind` and
`OnDemandCatalog`) and call descriptions in the renderer. Also add its tag namespace in `catalog-kinds.ts`.

## Publish, push and release

`boardPublishService` and `boardReleaseService` add mapped-folder writes for local boards: Publish reviews files,
builds a catalog commit and pushes it; Push replaces only the board subtree on the current branch tip, preserving
unrelated catalog changes; Release updates the manifest version and atomically pushes the commit and annotated tag.
When a branch moves, the services rebuild on the new tip once, first bringing non-overlapping remote board changes
into the installed folder; overlapping edits return both changed-file lists. A protected-branch refusal can push a
`persephone/<id>-<short hash>` branch and open a GitHub pull request using the credential already configured for
Git. Release after a merged pull request can tag the matching tip without another commit. Commit construction uses a
scratch index populated from the board tree and tolerates missing blobs in the partial catalog clone; it does not
materialize other boards' files. Board Info owns these actions and its script facade exposes separate review and
mutation methods.
