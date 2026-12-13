import { showCatalogPublishDialog } from "../../components/catalog-publish/CatalogPublishDialog";
import type { CatalogPublishSurfaceOptions } from "../../components/catalog-publish/CatalogPublishModel";

/** Shared row-action entry point for catalog publish and release confirmation. */
export class CatalogPublishSurface {
    private readonly activeRoots = new Set<string>();

    /** `onIdle` runs when a dialog closes: rows hide their actions while busy and must render them again. */
    constructor(private readonly onIdle: () => void) {}

    isBusy(root: string): boolean { return this.activeRoots.has(root); }

    async open(options: CatalogPublishSurfaceOptions): Promise<void> {
        if (this.activeRoots.has(options.root)) return;
        this.activeRoots.add(options.root);
        try { await showCatalogPublishDialog(options); }
        finally { this.activeRoots.delete(options.root); this.onIdle(); }
    }
}
