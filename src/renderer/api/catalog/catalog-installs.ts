import { api } from "../../../ipc/renderer/api";
import rendererEvents from "../../../ipc/renderer/renderer-events";
import type { CatalogInstallSnapshot } from "../../../shared/catalog/catalog-install";
import { MainSnapshotMirror } from "../../core/state/MainSnapshotMirror";

/** Mirror of main's install records of the on-demand catalog items. Read it with `reload()`. */
class CatalogInstalls extends MainSnapshotMirror<CatalogInstallSnapshot> {
    constructor() { super({ revision: -1, records: [] }); }
    protected fetch(): Promise<CatalogInstallSnapshot> { return api.listCatalogInstalls(); }
    protected subscribeToMain(): void {
        this.attach(rendererEvents.eCatalogInstallsChanged, (snapshot) => this.apply(snapshot));
    }
    protected override revisionOf(snapshot: CatalogInstallSnapshot): number { return snapshot.revision; }
    // The base commits an equal revision, which notifies, which pulls again: an endless loop.
    protected override mergePull(current: CatalogInstallSnapshot, pulled: CatalogInstallSnapshot): CatalogInstallSnapshot | undefined {
        return pulled.revision > current.revision ? pulled : undefined;
    }
}

export const catalogInstalls = new CatalogInstalls();
