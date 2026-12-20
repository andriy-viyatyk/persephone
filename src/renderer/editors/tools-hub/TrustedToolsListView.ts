import { t } from "../../../shared/i18n/t";
import { ui } from "../../api/ui";
import { registeredTools } from "../../api/tools/registered-tools";
import { toolsTrust } from "../../api/tools/tools-trust";
import { openToolset } from "../../content/persephone-toolset-link";
import { ToolsTreeView } from "../tools/ToolsTreeView";
import type { MenuItem } from "../../uikit/Menu";
import { createTextElement } from "../../uikit/Text/text-style";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { ToolsetCatalogSurface } from "./ToolsetCatalogSurface";

export interface TrustedToolsListProps {
    onClose?: () => void;
    filter?: string;
}

export class TrustedToolsListView extends VanillaView<TrustedToolsListProps> {
    private tree: ToolsTreeView | undefined;
    private filter = "";
    private alive = false;
    private readonly catalogSurface = new ToolsetCatalogSurface(() => this.refresh());

    public constructor(props: TrustedToolsListProps) {
        super(props);
        this.filter = props.filter ?? "";
        this.root.dataset.type = "trusted-tools-list";
        this.root.style.display = "contents";
    }

    protected onMount(): void {
        this.alive = true;

        const tree = this.child(new ToolsTreeView(this.treeProps()));
        this.tree = tree;
        this.root.append(tree.root);
        tree.mount();

        this.own(registeredTools.subscribeToolsets(this.refresh));
        void this.catalogSurface.load();
        this.refresh();
        void registeredTools.ensureInitialized().then(this.refreshIfAlive, this.refreshIfAlive);
    }

    protected onUpdate(): void {
        this.filter = this.props.filter ?? "";
        this.refresh();
    }

    setFilter(text: string): void {
        this.filter = text;
        this.refresh();
    }

    protected onDispose(): void {
        this.alive = false;
        this.catalogSurface.dispose();
        this.tree = undefined;
    }

    private readonly refreshIfAlive = (): void => {
        if (this.alive) this.refresh();
    };

    private readonly refresh = (): void => {
        if (!this.alive) return;
        this.tree?.update(this.treeProps());
    };

    private readonly openToolset = (root: string): void => {
        openToolset(root);
        this.props.onClose?.();
    };

    private readonly removeToolset = async (root: string): Promise<void> => {
        await toolsTrust.untrust(root);
        ui.notify(t("shell.removedFromTools"), "info");
    };

    private readonly getContextMenu = (root: string): MenuItem[] => [
        {
            label: t("common.remove"),
            icon: createIconElement("remove", { width: 14, height: 14 }),
            onClick: () => {
                const catalogRow = this.catalogSurface.row(root);
                if (catalogRow) void catalogRow.remove();
                else void this.removeToolset(root);
            },
        },
    ];

    private treeProps() {
        return {
            name: "sidebar-trusted-tools-list",
            toolsets: registeredTools.toolsets.filter((toolset) => toolset.name.toLocaleLowerCase().includes(this.filter.trim().toLocaleLowerCase())).map((toolset) => ({
                root: toolset.root,
                name: toolset.name,
            })),
            onOpenToolset: this.openToolset,
            getContextMenu: this.getContextMenu,
            renderTrailing: this.catalogSurface.renderTrailing,
            emptyMessage: createTextElement(t(this.filter.trim() ? "tools.noToolsMatch" : "shell.noRegisteredToolsYet"), { size: "sm", color: "light" }),
        };
    }

}
