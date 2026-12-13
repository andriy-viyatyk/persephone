import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import { showDialog } from "../../api/dialogs/dialogs-state";
import { registerDialogView } from "../../api/dialogs/dialog-view-registry";
import { CatalogPublishModel, type CatalogPublishSurfaceOptions } from "./CatalogPublishModel";
import { CatalogPublishCoordinator } from "./CatalogPublishCoordinator";
import { CatalogPublishDialogView } from "./CatalogPublishDialogView";

export const catalogPublishDialogId = Symbol("catalogPublishDialog");

export class CatalogPublishDialogModel extends TDialogModel<{ publisher: CatalogPublishModel }, void> {
    constructor(publisher: CatalogPublishModel) { super(new TComponentState({ publisher })); }
    closeDialog = (): void => { if (!this.state.get().publisher.state.busy) void this.close(undefined); };
}

registerDialogView(catalogPublishDialogId, CatalogPublishDialogView);

export function showCatalogPublishDialog(options: CatalogPublishSurfaceOptions & { action: "publish" }): Promise<import("../../../shared/catalog/catalog-publish").CatalogKindPublishResult | undefined>;
export function showCatalogPublishDialog(options: CatalogPublishSurfaceOptions & { action: "release" }): Promise<import("../../../shared/catalog/catalog-publish").CatalogKindReleaseResult | undefined>;
export function showCatalogPublishDialog(options: CatalogPublishSurfaceOptions): Promise<import("../../../shared/catalog/catalog-publish").CatalogKindPublishResult | import("../../../shared/catalog/catalog-publish").CatalogKindReleaseResult | undefined>;
export async function showCatalogPublishDialog(options: CatalogPublishSurfaceOptions): Promise<import("../../../shared/catalog/catalog-publish").CatalogKindPublishResult | import("../../../shared/catalog/catalog-publish").CatalogKindReleaseResult | undefined> {
    const coordinator = new CatalogPublishCoordinator(options);
    if (!coordinator.beginDialog()) return undefined;
    const publisher = new CatalogPublishModel(coordinator.asPolicy());
    const model = new CatalogPublishDialogModel(publisher);
    const result = showDialog({ viewId: catalogPublishDialogId, model });
    void publisher.open();
    try { await result; return publisher.state.outcome; }
    finally { coordinator.endDialog(); coordinator.dispose(); }
}
