/** Shared row-action entry point for catalog publish and release confirmation. */
export class CatalogPublishSurface {
    private readonly activeRoots = new Set<string>();

    /** `onIdle` runs when a dialog closes: rows hide their actions while busy and must render them again. */
    constructor(private readonly onIdle: () => void) {}

    isBusy(root: string): boolean { return this.activeRoots.has(root); }

    async open(root: string, run: () => Promise<unknown>): Promise<void> {
        if (this.activeRoots.has(root)) return;
        this.activeRoots.add(root);
        try { await run(); }
        finally { this.activeRoots.delete(root); this.onIdle(); }
    }
}
