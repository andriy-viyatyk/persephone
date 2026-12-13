import { t } from "../../../shared/i18n/t";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Button/Button.css";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";

export interface CatalogInstalledDetailsProps {
    kind: "toolset" | "siteExtension";
    id: string;
    source: string;
    installedVersion: string;
    updateVersion?: string;
    onUpdate: () => void | Promise<void>;
    onRemove: () => void | Promise<void>;
    onRelease?: () => void | Promise<void>;
    /** Background the buttons sit on, so their hover stays visible (default: the page background). */
    background?: "default" | "light";
    /** Button style (default: ghost). */
    buttonVariant?: "ghost" | "link";
}

/** Shared presentation for an installed item whose lifecycle remains owned by its tab. */
export class CatalogInstalledDetailsView extends VanillaView<CatalogInstalledDetailsProps> {
    private buttons: ButtonView[] = [];
    public constructor(props: CatalogInstalledDetailsProps) {
        const root = createPanelElement({ direction: "row", align: "center", gap: "sm", wrap: true });
        root.dataset.type = "catalog-installed-details";
        super(props, root);
    }

    protected onMount(): void {
        // Rendered as tree-row trailing content: its buttons must not also activate the row.
        this.listen(this.root, "click", (event) => event.stopPropagation());
        this.render();
    }
    protected onUpdate(): void { this.render(); }

    private render(): void {
        for (const button of this.buttons) this.releaseChild(button);
        this.buttons = [];
        const { kind, id, source, installedVersion, updateVersion, onUpdate, onRemove, onRelease, background, buttonVariant = "ghost" } = this.props;
        const sourceVersion = createTextElement(t("tools.catalogInstalledFrom", { source, version: installedVersion }), { color: "light", size: "xs" });
        sourceVersion.dataset.part = "source-version";
        this.root.replaceChildren(sourceVersion);
        if (onRelease) {
            const release = this.child(new ButtonView({ name: `catalog-${kind}-release-${id}`, variant: buttonVariant, background, size: "sm",
                children: t(`tools.catalogRelease${kind === "toolset" ? "Toolset" : "SiteExtension"}`), onClick: () => { void onRelease(); } }));
            this.buttons.push(release);
            this.root.append(release.root);
            release.mount();
        }
        if (updateVersion) {
            const update = this.child(new ButtonView({ name: `catalog-${kind}-update-${id}`, variant: buttonVariant, background, size: "sm", children: t("tools.updateToVersion", { version: updateVersion }), onClick: () => { void onUpdate(); } }));
            const remove = this.child(new ButtonView({ name: `catalog-${kind}-remove-${id}`, variant: buttonVariant, background, size: "sm", children: t("common.remove"), onClick: () => { void onRemove(); } }));
            this.buttons.push(update, remove);
            this.root.append(update.root, remove.root);
            update.mount(); remove.mount();
        } else {
            const remove = this.child(new ButtonView({ name: `catalog-${kind}-remove-${id}`, variant: buttonVariant, background, size: "sm", children: t("common.remove"), onClick: () => { void onRemove(); } }));
            this.buttons.push(remove);
            this.root.append(remove.root); remove.mount();
        }
    }
}
