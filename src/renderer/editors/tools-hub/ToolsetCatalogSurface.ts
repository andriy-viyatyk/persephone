import { t } from "../../../shared/i18n/t";
import type { CatalogItemSurface } from "../../api/catalog/catalog-item-lifecycle";
import { catalogLifecycles } from "../../api/catalog/catalog-lifecycles";
import { ui } from "../../api/ui";
import { errMessage } from "../../../shared/utils";
import { CatalogInstalledDetailsView } from "./CatalogInstalledDetailsView";
import { CatalogPublishSurface } from "./CatalogPublishSurface";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { registeredTools } from "../../api/tools/registered-tools";
import { toolsetCatalogKind } from "../../../shared/catalog/catalog-kinds";
import { fpBasename, fpNormalizeForCompare } from "../../core/utils/file-path";
import { guard } from "../../core/utils/guard";

/** Owns the mounted Tools tab's catalog metadata and per-root update actions. */
export class ToolsetCatalogSurface {
    private state: CatalogItemSurface = { records: [], updates: new Map(), unlisted: new Set(), sourceNames: new Map() };
    private readonly unsubscribers: (() => void)[];
    private readonly detailViews = new Map<string, CatalogInstalledDetailsView>();
    private readonly publishButtons = new Map<string, ButtonView>();
    private readonly publishSurface = new CatalogPublishSurface(() => this.onChange());
    private readonly lifecycle = catalogLifecycles.toolset;
    private generation = 0;
    private disposed = false;

    constructor(private readonly onChange: () => void) {
        this.unsubscribers = [this.lifecycle.subscribeInstalls(this.refresh), this.lifecycle.onDemand.subscribe(this.refresh)];
    }
    async load(): Promise<void> {
        await this.lifecycle.onDemand.load().catch((): undefined => undefined);
        await this.render();
    }
    dispose(): void {
        this.disposed = true;
        for (const unsubscribe of this.unsubscribers) unsubscribe();
        for (const view of this.detailViews.values()) view.dispose(); this.detailViews.clear();
        for (const view of this.publishButtons.values()) view.dispose(); this.publishButtons.clear();
    }
    private async render(): Promise<void> {
        await guard("Toolset catalog", async () => {
            const generation = ++this.generation;
            const state = await this.lifecycle.surface();
            if (this.disposed || generation !== this.generation) return;
            this.state = state;
            const roots = new Set(state.records.map((record) => record.root));
            for (const [root, view] of this.detailViews) if (!roots.has(root)) { view.dispose(); view.root.remove(); this.detailViews.delete(root); }
            this.onChange();
        });
    }
    row(root: string): { source: string; installedVersion: string; updateVersion?: string; id: string; update: () => Promise<void>; remove: () => Promise<void> } | undefined {
        const record = this.recordForRoot(root);
        if (!record) return undefined;
        const candidate = this.state.updates.get(record.id);
        const source = this.state.sourceNames.get(record.sourceKey) ?? record.sourceKey;
        return { source, installedVersion: record.version, updateVersion: candidate?.release.version, id: record.id, update: async () => this.perform(() => this.lifecycle.update(record.id)),
            remove: async () => this.perform(() => this.lifecycle.uninstall(record.id)) };
    }
    readonly renderTrailing = (root: string): Element | undefined => {
        const row = this.row(root);
        if (!row) {
            const toolset = registeredTools.toolsets.find((item) => fpNormalizeForCompare(item.root) === fpNormalizeForCompare(root));
            const id = fpBasename(root);
            if (!toolset?.valid || !toolsetCatalogKind.isValidId(id)) return undefined;
            // Stays in the row, disabled, while its dialog is open: a row that drops its trailing content is not re-filled.
            const disabled = this.publishSurface.isBusy(root);
            const props = { name: `catalog-publish-toolset-${id}`, variant: "quiet" as const, size: "small" as const, disabled,
                children: t("tools.catalogPublishToolset"), onClick: (event: MouseEvent): void => { event.stopPropagation(); void this.publishSurface.open(root,
                    () => this.lifecycle.openPublish({ id, root }, () => this.render())).catch((error: unknown) => {
                    ui.notify(errMessage(error, t("tools.catalogActionFailed")), "error");
                }); } };
            let publish = this.publishButtons.get(root);
            if (!publish) {
                publish = new ButtonView(props);
                this.publishButtons.set(root, publish);
                publish.mount();
            } else publish.update(props);
            return publish.root;
        }
        let view = this.detailViews.get(root);
        const record = this.recordForRoot(root);
        const props = { kind: "toolset" as const, id: row.id, source: row.source, installedVersion: row.installedVersion,
            buttonVariant: "quiet" as const,
            updateVersion: row.updateVersion, onUpdate: row.update, onRemove: row.remove,
            onRelease: record ? () => this.publishSurface.open(record.root,
                () => this.lifecycle.openRelease(record, () => this.render())) : undefined };
        if (!view) { view = new CatalogInstalledDetailsView(props); this.detailViews.set(root, view); view.mount(); }
        else view.update(props);
        return view.root;
    };
    /** Registered roots and catalog records can spell the same folder differently (case, separators). */
    private recordForRoot(root: string): CatalogItemSurface["records"][number] | undefined {
        const key = fpNormalizeForCompare(root);
        return this.state.records.find((entry) => fpNormalizeForCompare(entry.root) === key);
    }
    private readonly refresh = (): void => {
        void this.lifecycle.onDemand.loadAfterReset();
        void this.render();
    };
    private async perform(action: () => Promise<unknown>): Promise<void> {
        try { await action(); await this.render(); }
        catch (error) { ui.notify(errMessage(error, t("tools.catalogActionFailed")), "error"); }
    }
}
