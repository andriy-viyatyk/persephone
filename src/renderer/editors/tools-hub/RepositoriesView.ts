import { t } from "../../../shared/i18n/t";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { SelectableRowView } from "../../uikit/SelectableRow/SelectableRowView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { ToolsHubStatus, ToolsHubStatusScope } from "./tools-hub-status";
import { RepositoriesModel } from "./RepositoriesModel";
import { RepositoryRowView } from "./RepositoryRowView";
import "./RepositoriesView.css";

export interface RepositoriesViewProps {
    model: RepositoriesModel;
    status: ToolsHubStatus;
    selected: string | null;
    select(key: string | null): void;
    open(): void;
}
export class RepositoriesView extends VanillaView<RepositoriesViewProps> {
    private readonly rows = new Map<string, RepositoryRowView>();
    private readonly list = createPanelElement({
        direction: "column",
        flex: 1,
        minHeight: 0,
        overflowY: "auto",
    });
    private readonly all: SelectableRowView;
    private readonly add: ButtonView;
    private statusScope?: ToolsHubStatusScope;
    constructor(props: RepositoriesViewProps) {
        const root = createPanelElement({
            name: "repositories-view",
            direction: "column",
            minHeight: 0,
        });
        root.dataset.part = "repositories-view";
        super(props, root);
        this.list.dataset.part = "repositories-list";
        this.list.dataset.focusSelection = "";
        this.all = this.child(new SelectableRowView({
            name: "repositories-all",
            children: t("tools.repositoryAll"),
        }));
        this.add = this.child(new ButtonView({
            name: "repositories-add-open",
            children: t("tools.addRepository"),
            onClick: () => this.props.open(),
        }));

    }
    protected onMount(): void {
        const header = createPanelElement({
            direction: "row",
            align: "center",
            justify: "between",
            background: "dark",
            paddingX: "sm",
            paddingY: "xs",
            shrink: false,
        });
        header.dataset.part = "repositories-header";
        const title = document.createElement("strong");
        title.textContent = t("tools.repositories");
        header.append(title, this.add.root);
        this.all.root.tabIndex = 0;
        this.all.root.setAttribute("role", "option");
        this.listen(this.all.root, "click", () => this.props.select(null));
        this.listen(this.all.root, "keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                this.props.select(null);
            }
        });
        this.root.append(header, this.list);
        this.all.mount();
        this.add.mount();
        const scope = this.props.status.createScope();
        this.statusScope = scope;
        this.own(() => scope.dispose());
        this.own(this.props.model.state.subscribe(() => this.render()));
        this.render();
    }
    protected onUpdate(): void {
        this.render();
    }
    protected onDispose(): void {
        for (const row of this.rows.values()) this.releaseChild(row);
        this.rows.clear();
    }
    private render(): void {
        const { model, selected } = this.props;
        const state = model.state.get();
        this.all.update({
            name: "repositories-all",
            selected: selected === null,
            children: t("tools.repositoryAll"),
        });
        this.all.root.setAttribute("aria-selected", String(selected === null));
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
        const keys = new Set(state.sources.map((source) => source.key));
        for (const [key, row] of this.rows) if (!keys.has(key)) {
            this.releaseChild(row);
            this.rows.delete(key);
        }
        const nodes = state.sources.map((source, index) => {
            const props = {
                facts: model.facts(source),
                index,
                count: state.sources.length,
                busy: state.busy,
                selected: selected === source.key,
                onSelect: this.props.select,
                onEnabled: (key: string, value: boolean) => {
                    void model.enabled(key, value);
                },
                onMove: (key: string, direction: "up" | "down") => {
                    void model.move(key, direction);
                },
                onRefresh: (key: string) => {
                    void model.refresh(key);
                },
                onRemove: (key: string) => {
                    void model.remove(key);
                },
            };
            let row = this.rows.get(source.key);
            if (!row) {
                row = this.child(new RepositoryRowView(props));
                this.rows.set(source.key, row);
                row.mount();
            } else row.update(props);
            return row.root;
        });
        this.placeRows([this.all.root, ...nodes]);
    }

    /** Puts the rows in order without detaching the ones already in place: replaceChildren would
     *  detach the focused row, the list would lose :focus-within and show the unfocused selection. */
    private placeRows(rows: HTMLElement[]): void {
        const focused = document.activeElement instanceof HTMLElement && this.list.contains(document.activeElement) ? document.activeElement : null;
        rows.forEach((row, index) => {
            const current = this.list.children[index] ?? null;
            if (current !== row) this.list.insertBefore(row, current);
        });
        while (this.list.children.length > rows.length) this.list.lastElementChild?.remove();
        if (focused?.isConnected && document.activeElement !== focused) focused.focus();
    }
}
