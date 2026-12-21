import { fs } from "../../api/fs";
import { guard } from "../../core/utils/guard";
import type { ImageAnnotationModel } from "./ImageAnnotationModel";

// Debounce consolidates dense pen gestures while saveState() still flushes the latest snapshot.
const ANNOTATION_SAVE_DEBOUNCE_MS = 250;

export class ImageAnnotationStore {
    private timer: ReturnType<typeof setTimeout> | undefined;
    private pending: Promise<void> = Promise.resolve();
    private disposed = false;
    private generation = 0;

    /** `editorId` is read on each use: a restored editor gets its saved id stamped after construction. */
    constructor(private readonly editorId: () => string, private readonly model: ImageAnnotationModel) {}

    async read(): Promise<string | undefined> { return fs.getCacheFile(this.editorId(), "annotations"); }

    schedule(width: number, height: number): void {
        if (this.disposed) return;
        this.generation++;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.timer = undefined; this.enqueue(width, height); }, ANNOTATION_SAVE_DEBOUNCE_MS);
    }

    async flush(width: number, height: number): Promise<void> {
        if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
        this.enqueue(width, height);
        await this.pending;
    }

    async delete(): Promise<void> {
        if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
        this.generation++;
        const generation = this.generation;
        this.pending = this.pending.then(() => guard("Failed to clear image annotations", async () => {
            if (generation === this.generation) await fs.deleteCacheFile(this.editorId(), "annotations");
        }));
        await this.pending;
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        await this.pending;
    }

    private enqueue(width: number, height: number): void {
        const generation = this.generation;
        const serialized = this.model.markCount ? this.model.serialize(width, height) : undefined;
        this.pending = this.pending.then(() => guard("Failed to save image annotations", async () => {
            if (generation !== this.generation) return;
            if (serialized) await fs.saveCacheFile(this.editorId(), serialized, "annotations");
            else await fs.deleteCacheFile(this.editorId(), "annotations");
        }));
    }
}
