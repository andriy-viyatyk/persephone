import { t } from "../../../shared/i18n/t";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { addListMenu } from "../../uikit/shared/list-rows";
import { nameElement } from "../../uikit/shared/name-element";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { ToolsHubStatus, ToolsHubStatusScope } from "./tools-hub-status";
import type { RepositoriesModel } from "./RepositoriesModel";
import { RepositoryList, repositoryMenu } from "./RepositoryList";
import "./RepositoriesView.css";

export interface RepositoriesViewProps {
    model: RepositoriesModel;
    status: ToolsHubStatus;
    selected: string | null;
    select(key: string | null): void;
    open(): void;
}

export class RepositoriesView extends VanillaView<RepositoriesViewProps> {
    private readonly list: RepositoryList;
    private readonly add: ButtonView;
    private statusScope?: ToolsHubStatusScope;

    constructor(props: RepositoriesViewProps) {
        const root = createPanelElement({
            name: "repositories-view",
            surface: true,
            direction: "column",
            minHeight: 0,
        });
        root.dataset.part = "repositories-view";
        super(props, root);
        this.list = nameElement(this.child(new RepositoryList((key) => this.props.select(key))), "list", "repositories-list");
        this.add = this.child(new ButtonView({
            name: "repositories-add-open",
            children: t("tools.addRepository"),
            onClick: () => this.props.open(),
        }));
    }

    protected onMount(): void {
        const header = document.createElement("header");
        header.className = "pk-panel-header";
        header.dataset.part = "repositories-header";
        const title = document.createElement("span");
        title.className = "pk-panel-title";
        title.textContent = t("tools.repositories");
        this.add.root.classList.add("pk-push");
        header.append(title, this.add.root);
        this.root.append(header, this.list.root);
        this.list.mount();
        this.add.mount();
        this.own(addListMenu(this.list, (row) => row?.facts && repositoryMenu(this.props.model, row.facts)));
        const scope = this.props.status.createScope();
        this.statusScope = scope;
        this.own(() => scope.dispose());
        this.own(this.props.model.state.subscribe(() => this.render()));
        this.render();
    }

    protected onUpdate(): void {
        this.render();
    }

    private render(): void {
        const { model, selected } = this.props;
        const state = model.state.get();
        this.list.show(state.sources.map((source) => model.facts(source)), selected);
        const text = state.error || state.status || (state.loading ? t("settings.boardCatalogLoading") : "");
        this.statusScope?.replace(text ? [{
            id: "repositories",
            name: "repositories-status",
            text,
            tone: state.error || (state.status && state.statusTone === "error") ? "error" : "info",
            ...(state.error ? {
                action: {
                    name: "repositories-retry",
                    label: t("settings.boardCatalogRetry"),
                    run: () => { void model.load(); },
                },
            } : {}),
        }] : []);
    }
}
