import type { OnDemandCatalogEntry, OnDemandCatalogKind } from "../../../shared/catalog/catalog-result";
import { catalogKindUi } from "../../api/catalog/catalog-kind-ui";
import { releaseFor } from "../../api/catalog/catalog-release-selection";
import { t } from "../../../shared/i18n/t";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Button/Button.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";
import "./CatalogSearchCardView.css";

export interface CatalogSearchCardProps {
    kind: OnDemandCatalogKind;
    entry: OnDemandCatalogEntry;
    sourceName: string;
    duplicateCount: number;
    action: { label: string; disabled: boolean; detail?: string; onClick: () => Promise<void> };
    onRemove?: () => Promise<void>;
}

export class CatalogSearchCardView extends VanillaView<CatalogSearchCardProps> {
    private actionButton: ButtonView | undefined;
    private removeButton: ButtonView | undefined;
    public constructor(props: CatalogSearchCardProps) {
        const root = createPanelElement({ direction: "column", gap: "sm", padding: "md", rounded: "xl", background: "light", border: true });
        root.dataset.type = "catalog-search-card";
        root.dataset.tile = "catalog";
        root.dataset.catalogId = props.entry.id;
        super(props, root);
    }

    protected onMount(): void { this.render(); }
    protected onUpdate(): void { this.render(); }

    private render(): void {
        if (this.actionButton) this.releaseChild(this.actionButton);
        this.actionButton = undefined;
        if (this.removeButton) this.releaseChild(this.removeButton);
        this.removeButton = undefined;
        const { kind, entry, sourceName, duplicateCount, action, onRemove } = this.props;
        const release = releaseFor(entry);
        const heading = createPanelElement({ direction: "row", align: "center", gap: "sm" });
        const icon = catalogKindUi[kind].icon.createElement({ width: 18, height: 18 });
        icon.dataset.part = "icon";
        const title = createTextElement(entry.name);
        title.dataset.part = "title";
        heading.append(icon, title,
            createTextElement(release ? `v${release.version}` : t("tools.catalogNoStableRelease"), { color: "light", size: "sm" }));
        this.root.replaceChildren(heading);
        if (entry.description) this.root.append(createTextElement(entry.description, { size: "sm" }));
        this.root.append(createTextElement(t("tools.catalogSource", { source: sourceName }), { color: "light", size: "xs" }));
        if (duplicateCount > 0) this.root.append(createTextElement(t("tools.alsoInRepositories", { count: duplicateCount }), { color: "light", size: "xs" }));
        if (release?.summary.kind === "toolset") {
            this.root.append(createTextElement(t("tools.catalogToolNames", { names: release.summary.tools.map((tool) => tool.name).join(", ") || t("board.none") }), { size: "xs" }));
            if (release.summary.envNames.length) this.root.append(createTextElement(t("tools.catalogEnvironmentNames", { names: release.summary.envNames.join(", ") }), { size: "xs" }));
        } else if (release?.summary.kind === "siteExtension") {
            this.root.append(createTextElement(`${t("tools.hosts")} ${release.summary.hosts.join(", ")}`, { size: "xs" }));
        }
        const footer = createPanelElement({ direction: "row", align: "center", justify: "between", gap: "sm", wrap: true });
        footer.dataset.part = "tile-actions";
        if (action.detail) footer.append(createTextElement(action.detail, { color: "light", size: "xs" }));
        const button = this.child(new ButtonView({ name: `catalog-search-${kind}-${entry.id}`, variant: "link", background: "light", size: "sm", disabled: action.disabled, children: action.label, onClick: () => { void action.onClick(); } }));
        this.actionButton = button;
        const buttons = createPanelElement({ direction: "row", align: "center", gap: "sm" });
        if (onRemove) {
            const remove = this.child(new ButtonView({ name: `catalog-search-${kind}-${entry.id}-remove`, variant: "link", background: "light", size: "sm", children: t("common.remove"), onClick: () => { void onRemove(); } }));
            this.removeButton = remove;
            buttons.append(remove.root); remove.mount();
        }
        buttons.append(button.root);
        footer.append(buttons); this.root.append(footer); button.mount();
    }
}
