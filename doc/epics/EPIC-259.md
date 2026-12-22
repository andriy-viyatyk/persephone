# EPIC-259: Catalog items

## Status

**Status:** Completed
**Created:** 2026-12-23
**Completed:** 2026-12-23

## Overview

Roadmap item 2.1 of the [2026-12-21 code review](../reviews/code-review-2026-12-21.md). "Toolset X from repository S is installed at R" is
recorded in main and in the renderer by different steps, and toolsets and site extensions have two copies of the install, update and
remove flow. This epic gives both kinds one record and one transaction in main (CAT-1), one lifecycle class in the renderer (CAT-2) and
one descriptor per kind (CAT-7 with NAV-4), and fixes the CAT-B bugs that are still open. Findings:
[03-catalogs-tools.md](../reviews/code-review-2026-12-21/03-catalogs-tools.md),
[11-navigability.md](../reviews/code-review-2026-12-21/11-navigability.md) NAV-4. CORE-B18
([04-renderer-core.md](../reviews/code-review-2026-12-21/04-renderer-core.md)) comes along because it loses data and no roadmap item has it.

## Goals

- One install record per kind and id, owned by main, written in the same lock as the checkout. All windows see the same installs.
- A failed step leaves the item as it was, also offline. One bad record never blocks the other items.
- An item installed from a catalog can be released; an item published in place can be removed.
- Install records, trust lists and boards of released versions load unchanged, and an older version can still use the profile.
- A fourth catalog kind is found by the compiler, not by searching for `=== "toolset"`.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2472](../tasks/US-2472-catalog-install-store/README.md) | Main owns the install record and its transactions | CAT-1, CAT-7 (shared, main), CAT-B1, B2, B6, B8, B9, B10, B13 (main half) | Done |
| [US-2473](../tasks/US-2473-catalog-item-lifecycle/README.md) | One lifecycle class for toolsets and site extensions | CAT-2, CAT-7 (renderer), CAT-B5 (renderer half), B11, B17, and the renderer half of US-2472's bugs | Done |
| [US-2474](../tasks/US-2474-release-dialog/README.md) | The Release dialog releases, and a retry finds its own tag | CAT-B3, B12, B14 | Done |
| [US-2475](../tasks/US-2475-board-install-failures/README.md) | Board installs survive failures and a changed catalog | CAT-B4, B5 (main half), B10 (boards), B15, B16 (= PLAT-B9) | Done |
| [US-2476](../tasks/US-2476-paste-onto-itself/README.md) | Pasting an item onto itself through two trees never deletes it | CORE-B18 | Done |

US-2472, US-2474, US-2475 and US-2476 touch different files. US-2473 comes after US-2472 and US-2474. Tests are written and run on the
unfixed code first.

## Design (binding for the task plans)

### The record: same files, new owner

- `CatalogInstallStore` (`src/main/catalog/catalog-install-store.ts`) owns `installedToolsets.json` and `installedSiteExtensions.json`, in
  the data folder and **in their present format**, one `JsonFileStore` per kind. So there is no migration step that can be interrupted, and
  an older version reads and writes the same records. The existing upgrade of a record with `tag` to `ref` moves to main.
- An entry this version cannot validate is kept in the file as it is and ignored, until a record with its id is written.
- The list is in memory, behind one `SerialQueue` and `LockedList` (a locked file: empty list, reads again by itself, every change
  refused). Every change is broadcast as a snapshot with a revision; the renderer reads it through `MainSnapshotMirror`.
- `catalog-adoptions.json` is neither read nor written any more and stays on disk for older versions. An adoption without an install record is
  not imported: it cannot be told from one that was detached on purpose, and publishing again records the item.

### Transactions in `CatalogInstallService`, each inside the root and source lock

- The renderer names the item (`kind`, `id`) and what it saw (the commit); main takes root, path, source and commit from its own record.
  For an install the renderer also sends the root the user confirmed, and main compares it with the one it computes.
- `install`: folder, record, checkout. The record is written before the files, so a crash never leaves a folder nobody owns. Every failure
  removes only the files that Git wrote (`cleanupCreatedInstall`), the record and the index.
- `update`: checkout, then record. When the record cannot be saved, the old tree comes back from local objects.
- `revert`: takes back the last install or update of an item in this session, when the check in the renderer or the trust step fails. Local
  objects only: no network, no catalog, no branch tip.
- `uninstall`: folder, record, index. Main deletes the folder of **its own record**, after the checks of a safe root, and only when the
  renderer has asked the existing question. A folder that is gone counts as deleted. A failed index cleanup is logged and never keeps the
  record.
- Publish and release write the record in the lock they already hold. Release needs only the record, so every installed item can be released.
- `detachSource`: drops records only, never a folder. `CatalogService.removeSource` also drops what is left for that source.
- Finding the index of a known item needs no look at the folder; the check that a folder is safe to write is a second function.
- Resolving a release fetches only its own repository. A changed target is a coded error, so the renderer needs no refresh of its own.

### Dead and moved folders

- A record is dropped when its folder is gone **and** the parent folder is there, checked again inside the lock. With the parent missing (a drive
  that is not connected) it stays. Publishing the same id from another folder replaces a record whose folder is gone, whatever its parent.
- Site extensions: the record belongs to the bound folder. When that folder changes and holds `<id>`, the record moves to it (commit from the old
  pin, index built again when needed). When it does not, the record stays in the file, is not shown, and an install replaces it.
  While the bound folder is not known (locked trust list) nothing is moved or dropped.

### Renderer

- `CatalogItemLifecycle` (`src/renderer/api/catalog/catalog-item-lifecycle.ts`): one instance per kind, with everything the two copies do:
  load, surface, install, update, remove, review, publish, release, detach. `CatalogItemKind` is its small policy: confirmation texts, name
  conflict, check of the installed item, trust grant and revoke, list refresh. The folder of the old copies and coordinators goes away.
- Trust is revoked after main removed the item, so a failed removal keeps the item in the list for a retry.
- A name conflict is checked before an install and after an update only.
- A failed catalog load is kept in the state of `OnDemandCatalog`. A notification never starts a load again; opening a view or Refresh does.
- Call paths (`tools.catalog.*`, site-extension calls) and `data-name` values stay.

### Kind descriptor

- One type `OnDemandCatalogKind` and one record per process keyed by it (`Record<OnDemandCatalogKind, ...>`): in `src/shared/catalog/` the
  descriptor with label and manifest check; in main install root and publish policy; in the renderer texts, instance and lists.
  `installParent`, `registration` and `DeferredCatalogInstallSlot` go. No file moves (CAT-5 is Phase 4).

### Boards

Boards keep their own flow and `CatalogInstallRegistry` (review, section 5.7). Only their bugs are fixed.

## Left out

- CAT-3, CAT-4, CAT-5 (Phase 4), CAT-8. None of D1 to D8 applies.

## Notes

### 2026-12-23

- Epic created. All findings were read in the code at commit `5be08ea64`.
- Tests first: on the unfixed code all new tests failed for the expected reason, except one guard. One dead record made every later
  toolset operation of the same run fail, as CAT-B1 says.
- Found on the way and fixed: Rename failed for every installed board (US-2475); the release notes field moved the cursor to the start
  after each letter, in the board dialog too (US-2474).
- CAT-B5 was partly gone since EPIC-257 (an unreadable `refresh.json` counts as empty); a failed write of it and the endless reload in the
  hub were left. CAT-B10 for boards uses `navigator.locks` across windows.

## Changes to the design during planning and review

- An item whose folder was replaced by a link keeps its record. Removing an item whose folder was deleted by hand succeeds.
- An open view loads the catalog again after the repository list changed; only a failure is never retried by a notification.
- An update that would leave the item itself in a name conflict is refused and taken back.
- A release whose tag exists with the same content is linked to that tag without a push, also when the first release was made elsewhere.

## Known limits

- An older version cannot update or remove an item that this version first published in place outside the default folder: no
  `catalog-adoptions.json` entry is written for it. The records themselves stay valid.
- A board installed by an older version has no catalog path in its record: when its entry left the catalog, status and Discard still fail.
  Uninstall and Rename work.
- A locked list of installed items also refuses the removal of a repository.
- A crash in the middle of an update can leave changed files; the item can then only be removed (Discard: [backlog](../tasks/backlog.md)).
- Not tested: a pull request link (needs a real host), a locked record file, two windows at the same moment, a lost network between checkout
  and revert.
