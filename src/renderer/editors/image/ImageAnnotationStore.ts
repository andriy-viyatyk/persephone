import { EditorDraftStore } from "../../api/editor-draft-store";
import { t } from "../../../shared/i18n/t";
import type { ImageAnnotationModel } from "./ImageAnnotationModel";

// Debounce consolidates dense pen gestures while saveState() still flushes the latest snapshot.
const ANNOTATION_SAVE_DEBOUNCE_MS = 250;

export class ImageAnnotationStore {
    private size = { width: 0, height: 0 };
    private readonly drafts: EditorDraftStore;

    /** `editorId` is read on each use: a restored editor gets its saved id stamped after construction. */
    constructor(editorId: () => string, model: ImageAnnotationModel) {
        this.drafts = new EditorDraftStore({
            id: editorId,
            name: "annotations",
            delayMs: ANNOTATION_SAVE_DEBOUNCE_MS,
            label: () => t("editors.imageViewer"),
            content: () => model.markCount
                ? { text: model.serialize(this.size.width, this.size.height) }
                : undefined,
        });
    }

    get pending(): boolean { return this.drafts.pending; }

    async read(): Promise<string | undefined> { return (await this.drafts.read())?.text; }

    schedule(width: number, height: number): void {
        this.size = { width, height };
        this.drafts.schedule();
    }

    async flush(width: number, height: number): Promise<void> {
        this.schedule(width, height);
        await this.drafts.flush();
    }

    async delete(): Promise<void> { await this.drafts.clear(); }

    async dispose(): Promise<void> { await this.drafts.dispose(); }
}
