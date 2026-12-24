import type { PageDescriptor } from "../../../shared/persistence";
import type { MovePageInResult, RendererRpcMethods } from "../../../ipc/renderer-rpc";
import { isBoardEditorId } from "../../../shared/board/board-editor-id";
import { isDepartedPage } from "../../../shared/window-state";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { api } from "../../../ipc/renderer/api";
import { editorCache } from "../editor-cache";
import { ui } from "../ui";
import type { PagesModel } from "./PagesModel";
import type { PageModel } from "./PageModel";
import { canBeginDetach, canDuplicateModel } from "./page-tab-state";
import { confirmSessionLoss } from "./session-loss";
import { pullEditorsEdits } from "../../editors/content-host/remote-edits";

/*
 * Both ends of a page's move between windows, and Duplicate: the two ways a page is built again from
 * its own descriptor. Main (`page-move.ts`) runs the move.
 *
 * The source gives a page up in `giveUp` but remembers it as departing, and writes it into its state file
 * marked `movingTo`, until `settle` says the target has it or it comes back.
 */

/** How long a move waits for the old editors to dispose; a hung one must not keep the page invisible. */
const DISPOSE_WAIT_MS = 5_000;
/** Saves tried while new text keeps arriving; then the page stays. */
const SAVE_ROUNDS = 5;

interface Departing {
    targetIndex: number;
    /** As saved, without `movingTo`. Read only once the page left the tab strip. */
    descriptor: PageDescriptor;
    position: number;
    wasActive: boolean;
    groupedWith?: { id: string; side: "left" | "right" };
    /** Protected cache ids, released once the entry is settled and the old editors are disposed. */
    ids: string[];
    disposal: Promise<void>;
}

/** Every id under which the page's editors keep cache files. Tolerant of a malformed file entry. */
function cacheIds(descriptor: PageDescriptor): string[] {
    const editors = Array.isArray(descriptor.editors) ? descriptor.editors : [];
    const ids = editors.flatMap((editor) => [editor?.id, editor?.host?.state?.id]);
    return [...new Set(ids.filter((id): id is string => typeof id === "string" && !!id))];
}

function withinDisposeWait(disposal: Promise<void>): Promise<void> {
    let limit: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
        disposal,
        new Promise<void>((resolve) => { limit = setTimeout(resolve, DISPOSE_WAIT_MS); }),
    ]).finally(() => clearTimeout(limit));
}

export class PageTransfer {
    private readonly departing = new Map<string, Departing>();
    /** A move took this window's last page: close the window once nothing can come back. */
    private emptied = false;

    constructor(private readonly model: PagesModel) {}

    /** The page list as the state file holds it: departing pages at their places, marked `movingTo`. */
    withDeparting(descriptors: PageDescriptor[]): PageDescriptor[] {
        if (!this.departing.size) return descriptors;
        const shown = new Set(descriptors.map((descriptor) => descriptor.id));
        const result = descriptors.map((descriptor) => {
            const entry = this.departing.get(descriptor.id);
            return entry ? { ...descriptor, movingTo: entry.targetIndex } : descriptor;
        });
        const gone = [...this.departing]
            .filter(([id]) => !shown.has(id))
            .sort(([, a], [, b]) => a.position - b.position);
        for (const [, entry] of gone) {
            result.splice(Math.min(entry.position, result.length), 0,
                { ...entry.descriptor, movingTo: entry.targetIndex });
        }
        return result;
    }

    /**
     * Source side. Saves the page and gives it up, returning its descriptor as saved. Returns null when the
     * page stays, and throws when it or the window state cannot be written; in both cases nothing changed.
     */
    async giveUp(pageId: string, targetIndex: number): Promise<PageDescriptor | null> {
        const page = this.model.query.findPage(pageId);
        if (!page || !canBeginDetach(page) || this.departing.has(page.id)) return null;
        if (this.model.popoverPageId === page.id) this.model.closePopover();
        if (this.model.query.isRightPinned(page.id)) {
            throw new Error("Right-pinned pages cannot be moved between windows.");
        }
        // A move starts a new private session: ask before unsaved downloads end with the old one.
        if (!(await confirmSessionLoss(this.model, [page]))) return null;
        if (this.model.query.findPage(pageId) !== page || !canBeginDetach(page) || this.departing.has(page.id)) return null;

        // Marked first, while the page is still in the tab strip: a failure before the removal changes nothing.
        const entry: Departing = {
            targetIndex,
            descriptor: page.getDescriptor(),
            position: 0,
            wasActive: false,
            ids: [],
            disposal: Promise.resolve(),
        };
        this.departing.set(page.id, entry);
        // Text a view still holds is taken into its document first, so it counts as pending.
        const takeViewText = () => {
            for (const editor of page.editors) editor.contentHost?.flushPendingEdits();
        };
        try {
            // Save until every change is on disk and the state file marks the page as moving.
            let saved = false;
            for (let round = 0; round < SAVE_ROUNDS && !saved; round++) {
                takeViewText();
                await page.saveState();
                if (!(await this.model.persistence.writeState())) throw new Error("The window state was not written.");
                // Text typed into a frame during the writes.
                const pull = pullEditorsEdits(page.editors);
                if (pull) await pull;
                if (this.model.query.findPage(page.id) !== page || !canBeginDetach(page)
                    || this.model.query.isRightPinned(page.id)) break;
                takeViewText();
                saved = !page.editors.some((editor) => editor.hasPendingDraft);
            }
            if (!saved) {
                this.unmark(page.id);
                return null;
            }
            // No `await` from the last pending check to the removal: nothing can be typed between.
            const state = this.model.state.get();
            entry.position = state.pages.indexOf(page);
            entry.descriptor = page.getDescriptor();
            entry.wasActive = this.model.query.activePage === page;
            const partner = this.model.query.getGroupedPage(page.id);
            if (partner) {
                entry.groupedWith = { id: partner.id, side: state.leftRight.get(page.id) === partner.id ? "right" : "left" };
            }
            entry.ids = cacheIds(entry.descriptor);
        } catch (error) {
            this.unmark(page.id);
            throw error;
        }

        // From here on nothing may throw: the page is leaving.
        const last = this.model.state.get().pages.length === 1;
        if (last) this.emptied = true;
        // An emptied window gets no new page: it closes when the move succeeds.
        entry.disposal = this.discard(page, entry.ids,
            last ? { save: "debounced", ensureActivePage: false } : undefined);
        if (!last) this.model.checkEmptyPage();
        await withinDisposeWait(entry.disposal);
        return entry.descriptor;
    }

    /** Target side. Accepted only when the page is in this window's state file. */
    async accept(data: RendererRpcMethods["movePageIn"]["params"]): Promise<MovePageInResult> {
        const descriptor = data?.page;
        if (!descriptor) return { accepted: false };
        if (descriptor.pinSide === "right") throw new Error("Right-pinned pages cannot be moved between windows.");
        if (this.model.state.get().pages.some((page) => page.id === descriptor.id)) return { accepted: false };

        const page = await this.model.persistence.restorePage(descriptor);
        if (!page) return { accepted: false };
        try {
            this.insertMoved(page, data.targetPageId);
            if (!(await this.model.persistence.writeState())) throw new Error("The window state was not written.");
        } catch (error) {
            console.warn("[page] moved page not accepted:", errMessage(error));
            await this.withdraw(page, cacheIds(descriptor));
            return { accepted: false };
        }
        if (page.recovery) return { accepted: true, ownerIds: [] };
        return {
            accepted: true,
            ownerIds: page.editors.filter((editor) => isBoardEditorId(editor.editorId)).map((editor) => editor.id),
        };
    }

    /** Source side: the outcome of a move. Safe to deliver twice. */
    async settle({ pageId, outcome, page: fallback }: RendererRpcMethods["movePageSettle"]["params"]): Promise<void> {
        const entry = this.departing.get(pageId);
        const shown = this.model.state.get().pages.find((page) => page.id === pageId);
        if (outcome === "moved") {
            // A reloaded window may show a page that the target has.
            if (shown) await this.withdraw(shown, cacheIds(shown.getDescriptor()));
            this.departing.delete(pageId);
        } else if (!shown) {
            const descriptor = entry?.descriptor ?? fallback;
            // Without either, this window's file already holds the page.
            if (!descriptor) return;
            await this.takeBack(descriptor, entry);
        }
        this.departing.delete(pageId);
        try {
            await this.model.persistence.writeState();
        } catch (error) {
            console.warn("[page] window state after a move:", errMessage(error));
        }
        if (entry) void entry.disposal.then(() => editorCache.releaseIds(entry.ids));
        if (outcome === "moved" && this.emptied && !this.model.state.get().pages.length && !this.departing.size) {
            this.emptied = false;
            void api.closeWindow();
        }
    }

    /**
     * Restore of the window's state: drops the pages that moved away and holds those still moving.
     * A list without moving pages is returned as it is.
     */
    async resolveDeparting(descriptors: PageDescriptor[]): Promise<PageDescriptor[]> {
        if (!descriptors.some((descriptor) => descriptor?.movingTo !== undefined)) return descriptors;
        const restorable: PageDescriptor[] = [];
        for (const descriptor of descriptors) {
            if (descriptor?.movingTo === undefined) {
                restorable.push(descriptor);
                continue;
            }
            const { movingTo, ...saved } = descriptor;
            // Asked before the target's file is read: once main is done, that file is final.
            const active = await api.isPageMoveActive(descriptor.id).catch(() => false);
            if (active) {
                const ids = cacheIds(saved);
                editorCache.protectIds(ids);
                this.departing.set(saved.id, {
                    targetIndex: movingTo,
                    descriptor: saved,
                    position: restorable.length,
                    wasActive: false,
                    ids,
                    disposal: Promise.resolve(),
                });
            } else if (!isDepartedPage(descriptor, await this.model.persistence.readWindowState(movingTo))) {
                restorable.push(saved);
            }
        }
        return restorable;
    }

    /**
     * Build a fresh-id descriptor before routing through `restorePage` for symmetric construction.
     * A failure leaves no cache files of the copy behind.
     */
    async duplicate(pageId: string): Promise<void> {
        const page = this.model.query.findPage(pageId);
        if (page && this.model.query.isRightPinned(page.id)) {
            throw new Error("Right-pinned pages cannot be duplicated.");
        }
        if (!canDuplicateModel(page)) return;

        // Flush unsaved content to the cache first: the copy restores from its own copy of it.
        await page.saveState();
        if (this.model.query.findPage(pageId) !== page) return;
        const sourceDesc = page.getDescriptor();
        const newIds: string[] = [];
        let newPage: PageModel;
        try {
            // Fresh ids: page + each editor. Re-point mainEditorId to the new editor id. A text host
            // carries the editor id too (adoption copies it back onto the editor, and the cache is keyed
            // by it), so it gets the same fresh id and its own copy of the cache files.
            const copies = await Promise.allSettled(sourceDesc.editors.map(async (e) => {
                const id = crypto.randomUUID();
                newIds.push(id);
                const sourceEditor = page.editors.find((editor) => editor.id === e.id);
                if (sourceEditor?.ownsDuplicateCache()) await editorCache.copyFiles(e.id, id);
                if (!e.host) return { ...e, id };
                return { ...e, id, host: { ...e.host, state: { ...e.host.state, id } } };
            }));
            const editors = copies.map((copy) => {
                if (copy.status === "rejected") throw copy.reason;
                return copy.value;
            });
            const oldMainIndex = sourceDesc.editors.findIndex((e) => e.id === sourceDesc.mainEditorId);
            const restored = await this.model.persistence.restorePage({
                id: crypto.randomUUID(),
                pinned: false,
                pinSide: undefined,
                modified: sourceDesc.modified,
                // The route of the source page; a page with privacy cannot be duplicated.
                sourceSession: sourceDesc.sourceSession,
                mainEditorId: oldMainIndex >= 0 ? editors[oldMainIndex].id : null,
                editors,
                sidebar: undefined,
            }, { seedSecondaryViewsWidth: true });
            if (!restored) throw new Error(t("editors.restoreFailedTitle"));
            newPage = restored;
        } catch (error) {
            await Promise.allSettled(newIds.map((id) => editorCache.deleteFiles(id)));
            throw error;
        }
        this.model.attachPage(newPage);
        this.model.insertPage(newPage);
        this.model.layout.groupTabs(pageId, newPage.id, false);
    }

    private unmark(pageId: string): void {
        this.departing.delete(pageId);
        this.model.persistence.saveStateDebounced();
    }

    /**
     * Take a page out of this window and dispose it, keeping everything it shares with the page's other
     * copy: its cache files stay protected until the caller releases `ids`. Never throws.
     */
    private discard(
        page: PageModel,
        ids: string[],
        removal?: Parameters<PagesModel["removePage"]>[1],
    ): Promise<void> {
        editorCache.protectIds(ids);
        for (const editor of page.editors) editor.movedOut = true;
        try {
            this.model.detachPage(page);
        } catch (error) {
            console.warn("[page] detach:", errMessage(error));
        }
        try {
            this.model.removePage(page, removal);
        } catch (error) {
            console.warn("[page] removal:", errMessage(error));
        }
        return page.dispose().catch((error: unknown) => {
            console.warn("[page] disposal:", errMessage(error));
        });
    }

    /** Discard a copy this window must not keep, and release the cache once it is disposed. */
    private async withdraw(page: PageModel, ids: string[]): Promise<void> {
        const disposal = this.discard(page, ids);
        void disposal.then(() => {
            page.recovery?.releaseCacheProtection();
            editorCache.releaseIds(ids);
        });
        this.model.checkEmptyPage();
        await withinDisposeWait(disposal);
    }

    private insertMoved(page: PageModel, targetPageId: string | undefined): void {
        const pages = this.model.state.get().pages;
        let targetIndex = targetPageId ? pages.findIndex((p) => p.id === targetPageId) : -1;
        if (targetIndex >= 0 && pages[targetIndex]?.isLockedBoardPage) targetIndex++;

        if (targetIndex === -1) {
            this.model.lifecycle.addPage(page.mainEditor, page, undefined, { sourceSession: false });
            this.model.closeFirstPageIfEmpty();
        } else {
            this.model.attachPage(page);
            this.model.insertPage(page, { at: Math.min(targetIndex, this.model.query.getFirstRightPinnedIndex()) });
            this.model.layout.fixGrouping();
            this.model.persistence.saveStateDebounced();
        }
    }

    /** Put a departing page back where it was; a page that cannot be built comes back as a recovery page. */
    private async takeBack(descriptor: PageDescriptor, entry: Departing | undefined): Promise<void> {
        if (entry) await withinDisposeWait(entry.disposal);
        let page: PageModel | null = null;
        try {
            page = await this.model.persistence.restorePage(descriptor);
        } catch (error) {
            console.warn("[page] restore after a failed move:", errMessage(error));
        }
        page ??= this.createRecoveryPage(descriptor);
        this.emptied = false;

        const previous = this.model.query.activePage;
        this.model.attachPage(page);
        this.model.insertPage(page, { at: entry?.position });
        this.departing.delete(descriptor.id);
        this.model.layout.fixGrouping();

        const partner = entry?.groupedWith && this.model.query.findPage(entry.groupedWith.id);
        if (entry?.groupedWith && partner && !this.model.query.getGroupedPage(partner.id)) {
            if (entry.groupedWith.side === "left") this.model.layout.group(partner.id, page.id);
            else this.model.layout.group(page.id, partner.id);
        }

        if (entry?.wasActive || !previous) {
            this.model.onShow.send(page);
            this.model.onFocus.send(page);
        } else {
            this.model.navigation.showPage(previous.id);
        }
        void ui.notify(t("api.failedToMovePage"), "error");
    }

    private createRecoveryPage(descriptor: PageDescriptor): PageModel {
        // The recovery page owns this protection.
        const ids = descriptor.editors.map((editor) => editor.id);
        editorCache.protectIds(ids);
        try {
            return this.model.persistence.createRestoreFailedPage(descriptor, new Error(t("editors.restoreFailedTitle")));
        } catch (error) {
            editorCache.releaseIds(ids);
            throw error;
        }
    }
}
