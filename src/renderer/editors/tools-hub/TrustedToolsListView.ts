import { t } from "../../../shared/i18n/t";
import { registeredTools } from "../../api/tools/registered-tools";
import { removeToolsetFromTools } from "../../api/catalog/toolset-removal";
import { openToolset } from "../../content/persephone-toolset-link";
import { ToolsTree } from "../tools/ToolsTree";
import type { MenuItem } from "../../core/events/context-menu";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { ToolsetCatalogSurface } from "./ToolsetCatalogSurface";

export interface TrustedToolsListProps {
    onClose?: () => void;
    filter?: string;
}

export class TrustedToolsListView extends VanillaView<TrustedToolsListProps> {
    private tree: ToolsTree | undefined;
    private filter = "";
    private alive = false;
    private readonly catalogSurface = new ToolsetCatalogSurface(() => this.refresh());

    public constructor(props: TrustedToolsListProps) {
        super(props);
        this.filter = props.filter ?? "";
        this.root.dataset.type = "trusted-tools-list";
        Object.assign(this.root.style, { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: "0" });
    }

    protected onMount(): void {
        this.alive = true;

        const tree = this.child(new ToolsTree(this.treeProps()));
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
        this.tree?.show(this.treeProps());
    };

    private readonly openToolset = (root: string): void => {
        openToolset(root);
        this.props.onClose?.();
    };

    private readonly getContextMenu = (root: string): MenuItem[] => [
        {
            label: t("common.remove"),
            icon: createIconElement("remove", { width: 14, height: 14 }),
            onClick: () => { void removeToolsetFromTools(root); },
        },
    ];

    private treeProps() {
        return {
            name: "sidebar-trusted-tools-list",
            roots: registeredTools.toolsets.filter((toolset) => toolset.name.toLocaleLowerCase().includes(this.filter.trim().toLocaleLowerCase())).map((toolset) => ({
                root: toolset.root,
                label: toolset.name,
            })),
            onOpen: this.openToolset,
            menuOf: this.getContextMenu,
            trailingOf: this.catalogSurface.renderTrailing,
            empty: t(this.filter.trim() ? "tools.noToolsMatch" : "shell.noRegisteredToolsYet"),
        };
    }

}
