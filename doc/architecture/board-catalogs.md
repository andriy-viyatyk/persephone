# Board and add-on catalogs

Where boards, toolsets and site extensions come from, and how they are installed, updated and published. The board
model and trust are in [boards.md](boards.md); the Tools & Editors surfaces are in [editors/board-info-and-hub.md](editors/board-info-and-hub.md).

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
catalog board is indistinguishable from a locally-authored trusted board once registered. The optional `retiredInAppVersion` manifest field
hides an entry from discovery at and after that app version; it does not make an installed board incompatible or
remove its catalog record from Board Info and version management. Older cached records have no retirement cutoff
until a refresh supplies it.

Board Info replaces an existing untracked folder, and a version switch swaps folders, through `board-install.ts`: the
old folder is moved aside, the new one is put in place, and only then is the old one deleted; a failure puts it back.
The aside name of a replaced folder (`.<id>.replaced-<uuid>`) is one that no cleanup deletes. A version switch that
was cut off between its two renames leaves no folder at the board's root. `recoverCutOffSwap`
(`board-swap-recovery.ts`) renames the old folder back when the install registry finds such a record: exactly one
`.old-` folder with a manifest and its staging folder must exist.

A catalog entry may also declare a **screenshot** — a bare file name (`"screenshot": "screenshot.png"`) that the board carries in its folder in the catalog repo. `validateBoard` accepts it only through `isSafeAssetName`, the same bare-name charset rule that guards board ids: the value is interpolated into a raw URL, so a path separator, `..`, a leading dot or a scheme must never survive, or a hostile catalog entry could escape the board's folder or aim the app at another host. The resolved `screenshotUrl` is **derived as the catalog leaves the service** (`withScreenshotUrls`, applied to both `getPublishedBoards` returns and the `ePublishedBoardsUpdated` broadcast) rather than stored — so the cached copy holds only what the manifest said, a `PERSEPHONE_BOARDS_BRANCH` switch takes effect without a refetch, and a changed base URL is not mistaken for changed content by the cache comparison. `BoardScreenshotView.ts` renders it on the Search boards cards and both Board Info modes. The image loads straight from the repo over `https`: the app renderer sets no `img-src`/`default-src` CSP, so a remote `<img>` needs no policy change and Chromium's HTTP cache covers repeat views. It is deliberately **not** fetched through main or cached to disk — a screenshot is decoration, and the visible consequence is that screenshots do not appear offline even though the catalog itself is cached offline by design. No URL, a 404 and no network therefore all collapse to the same placeholder at an identical footprint, which is what keeps card heights from jumping. The screenshot is also **excluded from the published board ZIP** (it is catalog decoration the board never reads), so an installed board has none on disk — which is why properties mode resolves the URL by catalog id, and why a locally registered board that was never in the catalog shows the placeholder.

The Board Info screen is in [Board Info](editors/board-info-and-hub.md#board-info).

## Sources

The source registry stores ordered `{ key, url, branch, name?, enabled }` entries (version 2); version 1 entries
migrate as enabled sources without custom names. The built-in `persephone-boards` source is always registered but
can be disabled. Disabled sources are not refreshed and do not contribute published entries or update offers. Each
enabled Git source has its own clone and refresh result. The renderer projects the built-in ZIP catalog and each
other source's newest stable release manifests into one list, preserving source order and showing source labels when
multiple sources are enabled. A board id can be installed only once across all sources, because its data directory
remains keyed by id; installs and updates resolve through that installed board's own source. Board Info's install list
labels each source's copy, and a conflicting copy tells the user to uninstall the current one first. Publish has the
first source in order selected at the start; Push and Release use the installed board's own source. The source is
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

One bad entry of the list costs only itself. `catalog-source-list.ts` skips an entry it cannot read and writes it back
unchanged, and the user is told. A clone folder is deleted only when it holds the marker that
`catalog-source-folder.ts` writes when an add or a removal starts, and no entry of the file names its key. A list that
was reset removes every marker. A failed add deletes only a folder that this add made. A removal marks the folder,
unlists the repository, then deletes. `CatalogRepository` clones beside `catalog.git` and renames, so a cut-off clone
is never used.

## Git catalog and checkout

**Git board catalog and checkout:** `src/shared/board/` owns validation for `catalog.json`, exact
`<board-id>-v<semver>` release tags, SemVer ordering, refresh results, checkout refs and update offers;
`src/shared/catalog/` validates source URLs and branches. The main-process `boardCatalogResults` in
`src/main/board-catalog/` fetches the configured branch and tags of a source into its clone, batches missing release
manifests by object id, and preserves the last successful result after a failed refresh. `catalog-scheduler.ts`
refreshes registered sources shortly after startup and daily; `main/catalog/catalog-operation-queue.ts` serializes
operations per source and installed root. The `board-checkout.ts` engine installs each catalog subfolder into the
existing board root with a per-root index in the catalog clone. A private ref pins the installed commit, and registry
metadata records the source, tag or branch, commit and tree hash. Updates and ref switches reject tracked local edits
and recheck compatibility and target identity before the files change. Adoption of a
ZIP install hashes the existing files and writes registry/index metadata without replacing those files. The
main-script diagnostic scope can inspect catalog state; renderer operations use typed board IPC.

For a board with a matching release in the last successful Git refresh, the published list installs and updates
through the Git checkout engine; the ZIP remains the fallback for boards without a current Git release. After a
successful refresh, matching ZIP installs are adopted in place by recording their Git tree and index. The published
manifest remains the source of display metadata. A Git-installed board waits for the next successful Git refresh
when updates are unavailable rather than falling back to ZIP. Board Info exposes release, branch and commit lists,
the checked-out ref and local status; switching refs or discarding tracked edits asks for confirmation. Untracked
files are preserved by discard, and a board switched to a branch or commit can return to the latest stable release.

## Changing an item's files

`CatalogCheckoutService.materialize` (`catalog-materialize.ts`) is the only way the files of a catalog item change:
install, switch, update, revert, discard and the rebase of a release, for every kind. It runs under the item's root and
source lock, in two steps. **Prepare** fetches the missing blobs and asks Git with a dry run whether local files are in
the way; the folder, the index and the pin stay as they are. **Apply** runs offline. A failed install or switch is put
back file by file, from local objects: only a file that holds the release's bytes is removed or overwritten. When
something cannot be put back, the error names the paths (`CATALOG_FILES_PARTIAL`), and a failed toolset or
site-extension install keeps its record. A discard has no put-back, because it can be repeated.

Install, update and switch can be cancelled until the apply starts (`catalog-operations.ts`; the progress message
offers Cancel). A download has two limits (`gitTransferLimits`, `git-runner.ts`). It ends when nothing arrives for
180 s: Git prints nothing and its temporary pack file does not grow. A clone or a catalog fetch also has a total limit;
the download of an item's files has none. A command with a limit or a signal runs through `git-transfer.ts`, which
kills the whole process tree (`main/os/process-tree.ts`), so no Git process outlives the lock that started it. Fetch
maintenance is a separate command in the foreground.

Git opens its index lock for as long as it works. `clearAbandonedLocks` (`catalog-index-store.ts`) therefore removes
`<index>.lock` only when no process has it open (`main/os/open-file-holder.ts`), and refuses with `CATALOG_LOCKED`
otherwise. Git closes a ref lock early, so a lock of the pin or of `packed-refs` is left over when it is 30 s old and
not open; a younger one is waited for. Every index command of an item calls this function first.

Git follows a junction inside a folder and would write and delete outside it. `catalog-item-links.ts` looks for links
on every path of both trees before a change, and on the tracked paths before a review; the review never offers a file
behind a link. An item folder is refused only when it is itself a link: `assertSafeItemRoot` (`catalog-item-root.ts`)
requires `realpath(item)` to be `realpath(parent)` plus the item's id, so a junction or mapped drive above it works.
It also refuses a drive root and a folder that holds the data folder. Main deletes and reads item files through the
unpatched `fs` (`main/os/original-fs.ts`), so an `.asar` file is a file.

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
the folder from its own record. `revert` takes back the last install or update from local objects. An update follows
the path of the catalog entry and stores it in the record, so an item that moved inside its repository stays
updatable. An entry this version cannot read stays in the file. The record of a deleted folder is dropped only when the
parent folder is there. In the renderer, one `CatalogItemLifecycle` per kind runs the flows, and `CatalogItemKind`
holds what differs: texts, checks, trust and list refresh. Boards keep their own flow and `CatalogInstallRegistry`.

The list of registered toolsets belongs to main too. `ToolsetTrustService` (`src/main/toolsets/`) owns
`trustedTools.txt`, one folder per line, and every window mirrors it (`toolsTrust`). A locked file is never
overwritten, and a line that is no absolute path stays in the file and names no toolset. Main checks the registration
in the message that starts a tool and starts the process in the same turn (`toolset-runs.ts`). Unregistering stops
the toolset's running tools in every window. A removal holds new runs while it deletes. The registration of a catalog
toolset ends in main with its folder: on uninstall, when the record of a deleted folder that an install had made is dropped, and before an
install puts new files at the path. "Remove from tools" on a catalog toolset removes the item
(`toolset-removal.ts`), and Search offers Remove for an installed toolset that is not registered.

## Origin, removal and interrupted installs

A record's `origin` says whether the folder was `installed` or `published` in place. Removal deletes only what the app
can show is its own: `catalogFolderRemoval` (`src/shared/catalog/catalog-install.ts`) for toolsets and site
extensions, `boardFolderRemoval` (`src/shared/board/board-folder-removal.ts`) for boards. Uninstalling an item that
was published in place ends its record, trust and pin and keeps the folder. A record without `origin` can prove nothing for a Git board
(a record with no source is a ZIP install and is deleted), so the question offers "Keep folder" and "Delete folder"
and names the path.

A Git board install that ended between files and record is finished by the next install. A successful install into a
folder it made sets a private ref in the clone (`refs/persephone/created/`, `board-index-store.ts`). The folder is
recorded only when that ref, the pin and the index name the requested release and the folder is unchanged
(`findUnrecordedInstall`); trust is asked again. When a switch was not recorded, the pin says which commit the folder
holds and the index says which path (`resolveCatalogCheckout`), so status, switch and discard keep working.

## Adding an on-demand kind

To add an on-demand kind, add it to `OnDemandCatalogKind` and `CatalogKindDescription`; the compiler then lists each
`Record<OnDemandCatalogKind, ...>` to fill: the descriptor and summary in `src/shared/catalog/`; the install root,
record file and repository in `src/main/catalog/`; and the texts, lifecycle (with its `CatalogItemKind` and
`OnDemandCatalog`) and call descriptions in the renderer. Also add its tag namespace in `catalog-kinds.ts`.

## Publish, push and release

`boardPublishService` and `boardReleaseService` add mapped-folder writes for local boards: Publish reviews files,
builds a catalog commit and pushes it; Push replaces only the board subtree on the current branch tip, preserving
unrelated catalog changes; Release updates the manifest version and atomically pushes the commit and annotated tag.
Toolsets and site extensions use the same flow (`catalog-release.ts`). Board Info owns the board actions and its script
facade exposes separate review and mutation methods.

A Push or Release review gives two lists from one function (`reviewFolder`, `catalog-tree-builder.ts`): untracked
files with checkboxes, and tracked changes that always go along. A tracked change that the user did not see stops the
submit (`CATALOG_REVIEW_STALE`). Where the disk has no executable bit (`hasExecutableFileMode`), a tracked file keeps
the mode of the tree it is compared with, and a new file is executable when it starts with `#!`.

Before anything is pushed, the catalog at the freshly fetched default branch must still list the item; no stored
refresh result is used, so a failed refresh blocks nothing. A moved item is refused (`CATALOG_ITEM_MOVED`): update it
first. A release links the folder to the commit of its tag, on every branch; a Push to another branch checks that
branch's tip. A disabled repository can be pushed to and released from; linking refreshes it and it stays disabled.
When the push landed and the link failed, one message says so (`catalog-push-rules.ts`), and the same action finishes
the link without sending anything twice.

When a branch moves, the services rebuild on the new tip once, first bringing non-overlapping remote changes into the
item's folder; overlapping edits return both changed-file lists. A protected-branch refusal can push a
`persephone/<id>-<short hash>` branch and open a GitHub pull request using the credential already configured for Git.
Release after a merged pull request can tag the matching tip without another commit. Commit construction uses a
scratch index populated from the item tree and tolerates missing blobs in the partial catalog clone; it does not
materialize other items' files.
