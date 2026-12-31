import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { Breadcrumb, type BreadcrumbProps } from "@persephone-ui/core";
import { nameElement } from "../../uikit/shared/name-element";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { InputView } from "../../uikit/Input/InputView";
import type { InputProps } from "../../uikit/Input/InputView";
import type { MenuItem } from "../../core/events/context-menu";
import { MenuView } from "../../uikit/Menu/MenuView";
import type { IconName } from "../../theme/icon-registry";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { LinkEditor, type LinkEditorState } from "./LinkEditor";
import type { LinkViewMode } from "./linkTypes";
import { t } from "../../../shared/i18n/t";

function viewModeLabel(mode: LinkViewMode): string {
    switch (mode) {
        case "list": return t("links.list");
        case "tiles-landscape": return t("links.landscape");
        case "tiles-landscape-big": return t("links.landscapeLarge");
        case "tiles-portrait": return t("links.portrait");
        case "tiles-portrait-big": return t("links.portraitLarge");
    }
}

const VIEW_MODE_ICONS: Record<LinkViewMode, IconName> = {
    "list": "view-list",
    "tiles-landscape": "view-landscape",
    "tiles-landscape-big": "view-landscape-big",
    "tiles-portrait": "view-portrait",
    "tiles-portrait-big": "view-portrait-big",
};

const VIEW_MODE_ORDER: LinkViewMode[] = [
    "list",
    "tiles-landscape",
    "tiles-landscape-big",
    "tiles-portrait",
    "tiles-portrait-big",
];

interface LinkBreadcrumbProjection {
    expandedPanel: LinkEditorState["expandedPanel"];
    selectedCategory: string;
    selectedTag: string;
    selectedHostname: string;
}

function selectLinkBreadcrumb(state: LinkEditorState): LinkBreadcrumbProjection {
    return {
        expandedPanel: state.expandedPanel,
        selectedCategory: state.selectedCategory,
        selectedTag: state.selectedTag,
        selectedHostname: state.selectedHostname,
    };
}

function breadcrumbKind({ expandedPanel }: LinkBreadcrumbProjection): "tags" | "hostnames" | "categories" {
    return expandedPanel === "tags" || expandedPanel === "hostnames" ? expandedPanel : "categories";
}

export class LinkBreadcrumbView extends VanillaView<{ model: LinkEditor }> {
    private readonly model: LinkEditor;
    private breadcrumb: Breadcrumb | undefined;
    private stateSubscription: (() => void) | undefined;

    public constructor(props: { model: LinkEditor }) {
        super(props, createContentsElement());
        this.model = props.model;
    }

    protected onMount(): void {
        this.breadcrumb = this.child(new Breadcrumb());
        this.root.append(this.breadcrumb.root);
        this.breadcrumb.mount();
        this.sync(selectLinkBreadcrumb(this.model.state.get()));
        this.bindState();
        this.own(() => {
            this.stateSubscription?.();
            this.stateSubscription = undefined;
        });
    }

    protected onUpdate(): void {
        this.sync(selectLinkBreadcrumb(this.model.state.get()));
    }

    protected onDispose(): void {
        this.breadcrumb = undefined;
    }

    private bindState(): void {
        this.stateSubscription?.();
        this.stateSubscription = this.model.state.subscribe<LinkBreadcrumbProjection>(
            (projection) => this.sync(projection),
            selectLinkBreadcrumb,
        );
    }

    private sync(projection: LinkBreadcrumbProjection): void {
        if (!this.breadcrumb) return;
        this.breadcrumb.update(this.breadcrumbProps(projection));
        nameElement(this.breadcrumb, "breadcrumb", `link-editor-breadcrumb-${breadcrumbKind(projection)}`);
    }

    private breadcrumbProps(projection: LinkBreadcrumbProjection): BreadcrumbProps {
        const kind = breadcrumbKind(projection);
        if (kind === "tags") {
            return {
                rootLabel: t("shell.tags"),
                value: projection.selectedTag,
                onChange: this.model.setSelectedTag,
                separator: ":",
                keepSeparator: true,
            };
        }
        if (kind === "hostnames") {
            return {
                rootLabel: t("shell.hostnames"),
                value: projection.selectedHostname,
                onChange: this.model.setSelectedHostname,
                separator: undefined,
                keepSeparator: false,
            };
        }
        return {
            rootLabel: t("links.collections"),
            value: projection.selectedCategory,
            onChange: this.model.setSelectedCategory,
            separator: undefined,
            keepSeparator: false,
        };
    }
}

interface LinkActionProjection {
    searchText: string;
    viewMode: LinkViewMode;
}

function selectLinkActions(editor: LinkEditor) {
    return (state: LinkEditorState): LinkActionProjection => ({
        searchText: state.searchText,
        viewMode: editor.getViewMode(state),
    });
}

export class LinkActionView extends VanillaView<{ model: LinkEditor }> {
    private readonly model: LinkEditor;
    private addButton: ButtonView | undefined;
    private viewModeButton: ButtonView | undefined;
    private searchInput: InputView | undefined;
    private stateSubscription: (() => void) | undefined;
    private readonly menu = this.child(new MenuView({ name: "link-editor-view-mode-menu", items: () => this.viewModeMenuItems(this.model.getViewMode()) }));

    public constructor(props: { model: LinkEditor }) {
        super(props, createContentsElement());
        this.model = props.model;
    }

    protected onMount(): void {
        const projection = selectLinkActions(this.model)(this.model.state.get());
        this.addButton = this.child(new ButtonView(this.addButtonProps()));
        this.viewModeButton = this.child(new ButtonView(this.viewModeButtonProps(projection.viewMode)));
        this.searchInput = this.child(new InputView(this.searchInputProps(projection.searchText)));
        this.root.append(this.addButton.root, this.viewModeButton.root, this.searchInput.root);
        this.addButton.mount();
        this.viewModeButton.mount();
        this.searchInput.mount();
        this.bindState();
        this.sync(projection);
        this.own(() => {
            this.stateSubscription?.();
            this.stateSubscription = undefined;
        });
    }

    protected onUpdate(): void {
        this.sync(selectLinkActions(this.model)(this.model.state.get()));
    }

    protected onDispose(): void {
        this.addButton = undefined;
        this.viewModeButton = undefined;
        this.searchInput = undefined;
    }

    private bindState(): void {
        this.stateSubscription?.();
        const selector = selectLinkActions(this.model);
        this.stateSubscription = this.model.state.subscribe<LinkActionProjection>(
            (projection) => this.sync(projection),
            selector,
        );
    }

    private sync(projection: LinkActionProjection): void {
        this.addButton?.update(this.addButtonProps());
        this.viewModeButton?.update(this.viewModeButtonProps(projection.viewMode));
        this.searchInput?.update(this.searchInputProps(projection.searchText));
        this.menu.refresh();
    }

    private addButtonProps(): ButtonViewProps {
        return {
            name: "link-editor-add",
            size: "small",
            title: t("links.addLink"),
            icon: "plus",
            onClick: () => { void this.model.showLinkDialog(); },
            children: t("links.addLink"),
        };
    }

    private viewModeButtonProps(viewMode: LinkViewMode): ButtonViewProps {
        return {
            name: "link-editor-view-mode",
            size: "small",
            variant: "quiet",
            title: t("links.viewMode"),
            icon: VIEW_MODE_ICONS[viewMode],
            onClick: (event) => this.openViewModeMenu(event),
            children: viewModeLabel(viewMode),
        };
    }

    private searchInputProps(searchText: string): InputProps {
        return {
            name: "link-editor-search",
            size: "small",
            tone: searchText ? "accent" : undefined,
            width: 180,
            value: searchText,
            onChange: this.model.setSearchText,
            placeholder: t("menus.searchPlaceholder"),
        };
    }

    private viewModeMenuItems(viewMode: LinkViewMode): MenuItem[] {
        return VIEW_MODE_ORDER.map((mode) => ({
            id: mode,
            label: viewModeLabel(mode),
            icon: VIEW_MODE_ICONS[mode],
            selected: mode === viewMode,
            onClick: () => this.model.setViewMode(mode),
        }));
    }

    private readonly openViewModeMenu = (event: MouseEvent): void => {
        if (!(event.currentTarget instanceof Element)) return;
        this.menu.toggle(event.currentTarget);
    };
}

interface LinkFooterProjection {
    filteredCount: number;
    totalCount: number;
}

function selectLinkFooter(state: LinkEditorState): LinkFooterProjection {
    return {
        filteredCount: state.filteredLinks.length,
        totalCount: state.data.links.length,
    };
}

export class LinkFooterView extends VanillaView<{ model: LinkEditor }> {
    private readonly model: LinkEditor;
    private stateSubscription: (() => void) | undefined;

    public constructor(props: { model: LinkEditor }) {
        super(props, document.createElement("span"));
        this.model = props.model;
    }

    protected onMount(): void {
        this.bindState();
        this.sync(selectLinkFooter(this.model.state.get()));
        this.own(() => {
            this.stateSubscription?.();
            this.stateSubscription = undefined;
        });
    }

    protected onUpdate(): void {
        this.sync(selectLinkFooter(this.model.state.get()));
    }

    private bindState(): void {
        this.stateSubscription?.();
        this.stateSubscription = this.model.state.subscribe<LinkFooterProjection>(
            (projection) => this.sync(projection),
            selectLinkFooter,
        );
    }

    private sync(projection: LinkFooterProjection): void {
        this.root.textContent = projection.filteredCount === projection.totalCount
            ? t("links.footerLinkCount", { count: projection.totalCount })
            : t("links.footerFilteredLinkCount", { count: projection.totalCount, ...{ shown: projection.filteredCount } });
    }
}
