# EPIC-282: Catalogs (code review round two)

## Status

**Status:** Completed
**Created:** 2026-12-24
**Completed:** 2026-12-25

## Overview

Roadmap item 1.9 of the [2026-12-24 code review](../reviews/code-review-2026-12-24.md) (details:
[03-catalogs-tools.md](../reviews/code-review-2026-12-24/03-catalogs-tools.md)): CAT2-2 and CAT2-4 with the open CAT2 bugs, and the board side of
CAT2-B10. Boards, toolsets and site extensions are installed, updated, published and removed without losing a folder, a lock or a permission on
the way.

**The rule of this epic:** first everything that can fail slowly (the network), then a short local step that either finishes or is taken back. And
nothing is deleted that the app cannot prove to be its own.

## Goals

- One list of registered toolsets for all windows, in main. Unregistering stops a toolset everywhere, also a call that waits or runs.
- A network problem never leaves a half-changed folder or a blocked repository; a large repository on a slow line still installs.
- An item that was interrupted can be installed, updated or removed again without help.
- What a release sends is shown before it is sent, and keeps the executable mark of its files.
- Uninstalling a board that was published in place leaves the author's folder.
- One bad entry in a list costs nothing but itself.

## Linked Tasks

| Task | Title | Findings | Status |
|------|-------|----------|--------|
| [US-2614](../tasks/US-2614-toolset-list-in-main/README.md) | Main owns the list of registered toolsets | CAT2-2, CAT2-B5, B8 | Done |
| [US-2615](../tasks/US-2615-checkout-prepare-apply/README.md) | A catalog checkout prepares, then applies | CAT2-4, CAT2-B3, B4 | Done |
| [US-2616](../tasks/US-2616-release-review-and-modes/README.md) | A release shows what it sends and keeps the executable mark | CAT2-B2, B9 | Done |
| [US-2617](../tasks/US-2617-push-release-linking/README.md) | Push and release end in one consistent state | CAT2-B1, B14, B15, B16 | Done |
| [US-2618](../tasks/US-2618-linked-and-moved-items/README.md) | Items behind links, and items moved in their repository | CAT2-B7, B13 | Done |
| [US-2619](../tasks/US-2619-board-uninstall-and-interruptions/README.md) | Board uninstall keeps an author's folder; interrupted board installs | CAT2-B10 (boards), B11 | Done |
| [US-2620](../tasks/US-2620-repository-list/README.md) | A bad repository entry costs only itself | CAT2-B12 | Done |

## Design (binding for the tasks)

### US-2614: the list of registered toolsets

- `ToolsetTrustService` in main owns `trustedTools.txt`: same file, same format (one path per line), so older versions read it and nothing is imported. One
  store, `LockedList`, a snapshot with a revision to every window. `toolsTrust` becomes a `MainSnapshotMirror`. Exact-path matching stays.
- Unreadable is not empty: a locked file is read again and never overwritten; a file that is not text is kept aside and reported; a line that is no
  absolute path stays in the file and is ignored.
- Main checks the registration inside the message that starts the tool and starts the process in the same turn, so nothing can fall between the two. When a toolset is
  unregistered, its running tools are stopped in every window and their callers get an error that says why.
- The registration of a catalog toolset ends in main with its folder: on uninstall, when the record of a deleted installed folder is dropped, and before an
  install puts new files at the path. So an install never meets an old permission, and never inherits one.
- Registering still needs what it needed before: the user's dialog or the user's own action. No script or agent path gets a new way in.
- Also: `RegisteredTools.initialized` is a promise that is cleared on failure; "Remove from tools" on a catalog toolset removes the catalog item, with the
  same function as the Tools list.

### US-2615: prepare, then apply

- `CatalogCheckoutService.materialize` is the only caller of `read-tree -u`: install, switch, revert, discard and the rebase of a release
  (`updateCatalogFolderToTip`), for all kinds.
- **Prepare:** list the blobs of the new tree that are missing and fetch them. Nothing in the item's folder, index or pin changes. It can be cancelled.
- **Apply:** offline (`noLazyFetch`). First a dry run (`read-tree -n`), so a refusal changes nothing. When the real run fails in the middle, only the paths
  that differ between the two trees are put back, from local objects; files the new tree had added are removed only when their bytes are the
  release's. A file of the user is never touched.
- **Lock files, and how we know that one is left over:** no lock may be judged by "we are the only instance", because a Git process can outlive a crashed app. Every
  Git process that this app starts ends inside the lock that started it (a limit kills the whole process tree, automatic maintenance runs in the foreground), so
  only an orphan of a crashed app can hold a lock.
  - `<index>.lock` is left over only when **no process has it open**: Git keeps it open while it works. Windows refuses to rename an open file; Linux names the open
    files of a process in `/proc`. A lock that is still held gives a clear error.
  - Ref locks (`<pin>.lock`, `packed-refs.lock`) are closed early by Git, so the open-file test does not work for them. `update-ref` holds them for milliseconds; one
    is left over when it is 30 s old and not open. A younger one is waited for.
  - One function in `catalog-index-store.ts` over a platform backend, called inside the root lock before the first index command and in `dropIndex`.
- **Limit on progress:** the network commands of the catalogs (clone, fetch, blobs) stop when no data arrives for 180 s: Git writes nothing **and** its pack file does not
  grow (Git is silent during one large object). The download of an item has no total limit. The error has its own code and text. A cut-off clone leaves no `catalog.git`: it is cloned beside and renamed.
- **Cancel:** the progress message of an install, update or switch offers Cancel while it downloads. After a cancel the item is as before.
- Folders are deleted in main with the unpatched `fs`, so an `.asar` file in an item does not stop a removal.

### US-2616: what a release sends

- Push and Release of every kind list the untracked files with checkboxes and, without checkboxes, the changed tracked files that go along. One
  function in main gives both lists.
- On a platform without an executable bit, the mode of a tracked file comes from the tree it is compared with. **Rule for a new file:** it is
  executable when it starts with `#!`. A platform helper answers whether the bit exists.

### US-2617: linking after a push

- A failed refresh does not block Push or Release: the path comes from the catalog at the freshly fetched branch tip, not from a stored result. An item that the
  catalog no longer lists is refused before anything is pushed.
- A release is linked to the commit of its tag, on every branch. The tip check belongs to Push.
- Push and Release from a disabled repository work, as the kinds do and the comment promises; linking refreshes the repository, which stays disabled.
- After a publish only the repository concerned is fetched. The message "pushed but not linked" says it once.
- Also: the Release dialog suggests the version from the manifest when it is higher, and cannot be submitted again after "done".

### US-2618: links and moves

- An item folder is refused only when it is itself a link. Real paths are compared: `realpath(item)` must be `realpath(parent)` plus the item's id.
  The other refusals (drive root, a folder that holds the data folder) look at the real path too. Git follows junctions inside an item (it writes to and
  deletes the files outside), so the app looks for links on every path of both trees before each change, for boards too.
- An update follows the path of the catalog entry and stores it in the record. A release of an item whose path has changed is refused before the
  push, with the advice to update first.

### US-2619: boards

- `InstalledBoardEntry` gets `origin` like the other kinds, and one shared rule says what Uninstall does. Published in place: record, trust and pin go, the folder stays,
  and the question says so with the path. An older Git record without an origin proves nothing: the question then offers Remove (keeps the folder) and Delete, with the path. Older app versions still read the file.
- An install that ended between files and record is finished by the next install: when the folder carries the mark of an install (a private ref in the clone) and is an
  unchanged checkout of the same release, it is recorded, not refused and not replaced. Trust is asked again.
- A switch whose record was not written is repaired: the checkout says where its files come from, and status, switch and discard use that.
- A version swap that was cut off between its two renames gets its folder back.

### US-2620: the repository list

- An entry that cannot be read stays in the file, is skipped, and the user is told. The other repositories keep working.
- A clone is deleted only when the app can prove that nobody owns it: a marker in its folder, written when an add or a removal starts. A folder without a
  marker is never cleaned up, whatever the list says. A failed add deletes only a folder that this add made. A removal marks, unlists, then deletes.

## Order

Planning at the same time. The tests of each task are written first and run on the unfixed code. Then US-2614 beside US-2620, US-2615, then US-2616 and US-2617 one after
the other, US-2618, US-2619.

## Notes

### 2026-12-24

- Decision used: D2 of the review's section 6 (removing an item that was published in place removes only the registration).
- **Not in scope:** CAT2-1 and CAT2-3 (section 5.4 of the review says why) and CAT2-5.

### Changes to the design during planning and implementation

- **US-2614:** also found: a run that ended after a removal created the folder again through its log; a running tool blocked the removal of its folder on Windows;
  publishing registered a toolset again that the user had just removed. All three are fixed.
- **US-2615:** CAT2-B4 was PLAUSIBLE; reproduced: with a server that stops answering, Git waited 400 s with the index lock held and ended only because it was killed. Worse, the old
  time limits did not stop Git on Windows: simple-git ended only the launcher, and the real Git kept running with the lock. Commands with a limit or a signal have their own runner now.
  The old rollback left the files that a new release had added, and then refused the next update. The put-back works on files, not with `--reset`.
- **US-2616:** a ticked folder row made every toolset release fail (files were expanded twice). Scripts keep their lists; `listPushChanges()` is new.
- **US-2617:** the path of an item comes from the catalog at the fetched tip, because a board that only the record knows could be pushed but never linked. A release from another
  branch keeps following that branch: before, the next Push went to the default branch and could bring its older files into the folder.
- **US-2618:** Git follows junctions inside an item: an update wrote outside the folder, and Discard emptied a folder that was linked in place of a file. Both reproduced on throwaway folders.
  A toolset's folder is deleted only inside the tools folder, whatever its record says.
- **US-2619:** pin and index do not prove an install, because publishing sets them too; hence the private ref. **Delete download** deleted a recorded folder without a question; it asks now.
- **US-2620:** a list without the default repository, or with a higher version, was reset as well. An older app version on the same profile still resets such a list; that cannot be fixed here.
- **From the review of the code:** an install whose put-back leaves files keeps its record, and Search offers Remove for an installed toolset that is not registered; Push and Release of a
  board that its repository moved are refused with the advice to update; the question for a board of unknown origin has its own buttons, because Remove and Delete
  had one label in the Polish pack.

### Result

- **All fourteen bugs and the board side of CAT2-B10 existed** and were reproduced by the new tests on the unfixed code, for the expected reason.
- **Decisions made in the owner's place:** unregistering stops running tools; a download has no total limit, only 180 s without data; from Windows a new file is executable when it starts
  with `#!`; a tracked change that the user did not see stops a release; any link on a path of the release blocks an update; an older Git board without a known origin keeps its folder
  unless the user chooses to delete it; Push and Release from a disabled repository work and leave it disabled; no clone is deleted without a marker, so clones that a reset list left stay
  on the disk.
- **Backlog:** the `.asar` row, the missing parent folder and the repeated message are done. "Discard for toolsets and site extensions" stays, smaller now.
- **Tests on a busy computer:** some runs failed because installs and pushes took longer than the waits of the tests, and because the test client sent a call on a connection that the
  app had closed during a long synchronous fixture step ("fetch failed"). The shared helpers wait longer now, and the client looks for closed connections before each call. The product was
  compared by the step times of the same test before and after: publish and release take as long as before, a review about two seconds longer.
- **No bridge change:** `window.persephone` is as before (1.90.0).
- **Known limits:** see the [backlog](../tasks/backlog.md#follow-ups-from-epic-282-catalogs). The Linux halves (lock check over `/proc`, process group kill, file modes) were not run on Linux.
