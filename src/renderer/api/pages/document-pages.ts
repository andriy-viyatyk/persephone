import { t } from "../../../shared/i18n/t";
import { EditorId } from "../../../shared/editor-ids";
import type { EditorView } from "../../../shared/types";
import { canGroupLocked } from "./page-tab-state";
import { pageSessionPrivacy } from "./page-session-privacy";
import type { PageModel } from "./PageModel";
import type { PagesModel } from "./PagesModel";
import type { TextFileModel } from "../../editors/content-host/TextFileModel";
import type { SourceText } from "../../editors/content-host/SourceSync";

/** What the window's pages do for a text document. A document reaches it through its page. */
export interface IDocumentPages {
    /** Bring the page of this document (page id or editor id) to the front. */
    show(documentId: string): void;
    writeSession(): Promise<unknown>;
    canCompareWithDisk(document: TextFileModel): boolean;
    /** The disk version on the left, the user's document on the right (the editable side of compare mode). */
    openDiskCompare(document: TextFileModel, disk: SourceText): void;
}

export class DocumentPages implements IDocumentPages {
    constructor(private readonly pages: PagesModel) {}

    show(documentId: string): void {
        this.pages.navigation.showPage(documentId);
    }

    writeSession(): Promise<unknown> {
        return this.pages.persistence.writeState();
    }

    canCompareWithDisk(document: TextFileModel): boolean {
        return !!this.comparablePage(document);
    }

    openDiskCompare(document: TextFileModel, disk: SourceText): void {
        const page = this.comparablePage(document);
        if (!page) return;
        const { title, language } = document.state.get();
        this.pages.layout.ungroup(page.id);
        const diskPage = this.pages.lifecycle.addEditorPage(
            EditorId.monaco as EditorView, language ?? "plaintext", t("editors.onDiskTitle", { title }),
            disk.content, undefined,
            { sessionOnly: pageSessionPrivacy(page) ?? false, password: disk.password },
        );
        // A pinned document stays in the pinned strip and is then the left side.
        if (page.pinSide !== "left") {
            const all = this.pages.state.get().pages;
            this.pages.layout.moveTabByIndex(all.indexOf(diskPage), all.indexOf(page));
        }
        this.pages.layout.groupTabs(page.id, diskPage.id, false);
        this.pages.layout.enterCompareMode(page.id);
        this.pages.navigation.showPage(page.id);
    }

    /** The page a disk version can be grouped with; none for bookmarks, sidebar hosts and the popover. */
    private comparablePage(document: TextFileModel): PageModel | undefined {
        const page = document.page ? this.pages.query.findPage(document.page.id) : undefined;
        if (!page || this.pages.query.isRightPinned(page.id) || !canGroupLocked(page)) return undefined;
        return this.pages.query.getTextFileHost(page.id) === document ? page : undefined;
    }
}
