# Pages in multiple windows

Moving a page to another window and duplicating it.

## Multi-Window Page Transfer

When a tab is dragged to another window:

1. **Tab drag** — the source announces the drag to main at `dragstart` (`api.addDragEvent`, kind `start`, with a random `dragId` and the page descriptor). The drag data carries only the source window index and `dragId` ([`page-tab-transfer.ts`](../../../src/renderer/api/pages/page-tab-transfer.ts)); `canMoveToWindow()` decides which tabs write it. The target window sends `drop`, the source sends `end` (with a drop position only for a detach to a new window). **Open in New Window** sends `detach`.
2. **Main process** — `DragModel` keeps the one drag record, takes every window index from the IPC sender and uses the record once (by a drop or by a detach), then calls `movePageToWindow()` in [`page-move.ts`](../../../src/main/windows/page-move.ts).
3. **Target first** — main finds or creates the target window and asks it `movePagePrepare`, answered once the window is ready and its startup queue ran (30 s for both). Until then the source is not asked, so a window that fails, closes or is still restoring changes nothing.
4. **Source gives the page up** (`movePageOut`, `PageTransfer.giveUp`): it takes the text a view still holds, saves the page until nothing is pending, and writes its state file with the page marked `movingTo: <target index>`. A draft or state file that cannot be written keeps the page. With no `await` after the last check, the page leaves the tab strip and is disposed with its cache ids protected and every editor marked `movedOut`; the descriptor is returned. The source keeps it as *departing*, and it stays in the state file.
5. **Target accepts** (`movePageIn`, `PageTransfer.accept`): it restores the page with the **same page ID**, inserts it and writes its state file. Only then is it `accepted`; otherwise it discards its copy. A restore failure gives a recovery placeholder, which counts as accepted.
6. **Source is told** (`movePageSettle`, `PageTransfer.settle`): *moved* — forget the entry, release the protection, and close a window the move emptied; *restore* — build the page again at its old position (a recovery placeholder when that fails), then forget the entry.

An answer from the target that does not arrive (crash, reload, close) is replaced by its state file: the page moved if the file lists it in an unmarked entry. No step has a deadline after the source gave the page up, because a late answer would leave two owners.

**When the source cannot be told:** after a move, main removes the entry from the file of a window that has no renderer and forgets the window if nothing in it is worth keeping. After a failure, nothing is done when the source file still lists the page; a page in no file (a private browser page) goes to another normal window, except during a quit.

**Restore of a departing entry** (`shared/window-state.ts`): an entry with `movingTo` is *departed*, and not restored, shown or counted (also by main's window list and close rule), when the target's state file lists its id in an entry that is not itself marked. While main still moves the page (`api.isPageMoveActive`) the source holds it instead. So after a kill at any point the page appears in exactly one window. A window that closes with an unsettled departing entry is kept.

**Dispose of a moved page:** `dispose()` runs as for a closed page. Cache files are protected by id; an editor that would delete or end something else the target uses checks `movedOut` (an unsaved recording, a browser profile's caches and downloads).

Main marks every board editor owner in the page descriptor as in transit before the source is asked. The source still disposes its editor models, but owner-scoped jobs and resumable capability sessions are not released by that teardown. After the target accepted, main binds the owners it restored to that window and releases the rest; when the page stays, `rollBack` returns every owner to the source. Closing the target later releases them as usual.

**Unchanged by a move:** pinned-left tabs travel, right-pinned pages, locked board pages and private derived pages (`sourceSession.privacy`) do not move, private browser pages move but are never written to disk. A grouped page leaves its group; a restored one is grouped again.

**Implementation:** [`page-move.ts`](../../../src/main/windows/page-move.ts) (main), [`drag-model.ts`](../../../src/main/windows/drag-model.ts) (drag record), [`PageTransfer.ts`](../../../src/renderer/api/pages/PageTransfer.ts) (renderer), [`PageTabView.ts`](../../../src/renderer/ui/tabs/PageTabView.ts) (drag handlers)

## Duplicate

- **Duplicate:** `PageTransfer.duplicate()` flushes the source page before copying its descriptor, then assigns fresh page/editor identities. For editors with a content host, the host state uses the fresh editor id and its cache files are copied under that id so the duplicate restores independently. A draft that cannot be written stops Duplicate, and Move to another window, with a message. A copy or build that fails removes the copied cache files.

Right-pinned pages cannot be moved to another window: [pin sides](page-model.md#pin-sides-and-the-right-page-popover).
