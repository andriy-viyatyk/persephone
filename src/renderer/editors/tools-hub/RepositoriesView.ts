import { t } from "../../../shared/i18n/t";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { InputView } from "../../uikit/Input/InputView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { createComponentModelDriver } from "../../core/state/model";
import "../../uikit/Button/Button.css";
import "../../uikit/Panel/Panel.css";
import "./RepositoriesView.css";
import { RepositoriesModel, type RepositoriesState } from "./RepositoriesModel";
import { RepositoryRowView } from "./RepositoryRowView";

export interface RepositoriesViewProps { initiallyOpen?: boolean; }

export class RepositoriesView extends VanillaView<RepositoriesViewProps> {
    private readonly form: HTMLFormElement;
    private readonly rows = new Map<string, RepositoryRowView>();
    private readonly headerButton: ButtonView;
    private readonly addButton: ButtonView;
    private readonly cancelButton: ButtonView;
    private readonly retryButton: ButtonView;
    private readonly inputs: { url: InputView; branch: InputView; name: InputView };
    private readonly list = createPanelElement({ direction: "column", gap: "md", padding: "lg" });
    private readonly status = document.createElement("div");
    private readonly retryHolder = document.createElement("div");
    /** Scrolls the header, form and rows; the footer bar stays below it. */
    private readonly body = createPanelElement({ direction: "column", flex: 1, minHeight: 0, overflowY: "auto" });
    private readonly footer = createPanelElement({ direction: "row", align: "center", gap: "sm", paddingX: "lg", paddingY: "sm", borderTop: true, background: "dark", shrink: false });
    private model?: RepositoriesModel;

    constructor(props: RepositoriesViewProps) {
        const root = createPanelElement({ name: "repositories-view", direction: "column", flex: 1, minHeight: 0 });
        root.dataset.part = "repositories-view";
        super(props, root);
        this.headerButton = this.child(new ButtonView({ name: "repositories-add-open", variant: "primary", children: t("tools.addRepository"), onClick: () => this.model?.setOpen(true) }));
        this.addButton = this.child(new ButtonView({ name: "board-catalog-add", variant: "primary", type: "submit", children: t("settings.boardCatalogAdd"), onClick: () => {} }));
        this.cancelButton = this.child(new ButtonView({ name: "repositories-add-cancel", children: t("common.cancel"), onClick: () => this.model?.setOpen(false) }));
        this.retryButton = this.child(new ButtonView({ name: "repositories-retry", children: t("settings.boardCatalogRetry"), onClick: () => { void this.model?.load(); } }));
        this.inputs = {
            url: this.child(new InputView({ name: "board-catalog-url", value: "", onChange: (value) => this.model?.setUrl(value) })),
            branch: this.child(new InputView({ name: "board-catalog-branch", value: "main", onChange: (value) => this.model?.setBranch(value) })),
            name: this.child(new InputView({ name: "board-catalog-name", value: "", onChange: (value) => this.model?.setName(value) })),
        };
        this.form = document.createElement("form"); this.form.dataset.type = "repositories-add-form";
    }

    protected onMount(): void {
        const header = createPanelElement({ direction: "row", align: "center", justify: "between", paddingX: "lg", paddingY: "lg" });
        const title = document.createElement("strong"); title.textContent = t("tools.repositories");
        header.append(title, this.headerButton.root);
        const labels = [t("settings.boardCatalogUrlLabel"), t("settings.boardCatalogBranchLabel"), t("settings.boardCatalogNameLabel")];
        [this.inputs.url, this.inputs.branch, this.inputs.name].forEach((input, index) => {
            const label = document.createElement("label"); label.textContent = labels[index]; label.append(input.root); this.form.append(label); input.mount();
        });
        const buttons = createPanelElement({ direction: "row", gap: "sm" });
        buttons.append(this.addButton.root, this.cancelButton.root);
        this.form.append(buttons);
        this.listen(this.form, "submit", (event) => { event.preventDefault(); void this.model?.add(); });
        this.status.dataset.name = "repositories-status";
        this.status.dataset.part = "status";
        this.retryHolder.append(this.retryButton.root);
        this.footer.dataset.part = "repositories-footer";
        this.footer.append(this.status, this.retryHolder);
        this.body.append(header, this.form, this.list);
        this.root.append(this.body, this.footer);
        this.headerButton.mount(); this.addButton.mount(); this.cancelButton.mount(); this.retryButton.mount();
        const driver = createComponentModelDriver({}, RepositoriesModel, {
            sources: [], loading: true, busy: false, open: this.props.initiallyOpen ?? false,
            url: "", branch: "main", name: "", status: "", statusTone: "info", error: "", cacheRevision: 0, refreshErrors: {},
        });
        this.model = driver.model; this.own(() => driver.dispose());
        const model = this.model;
        this.own(model.state.subscribe(() => this.render(model.state.get())));
        this.render(model.state.get());
        driver.mount();
    }

    protected onUpdate(props: RepositoriesViewProps): void {
        if (props.initiallyOpen) this.model?.setOpen(true);
    }

    protected onDispose(): void {
        for (const row of this.rows.values()) this.releaseChild(row);
        this.rows.clear();
    }

    private render(state: RepositoriesState): void {
        const model = this.model;
        if (!model) return;
        this.form.hidden = !state.open;
        this.headerButton.update({ name: "repositories-add-open", variant: "primary", children: t("tools.addRepository"), disabled: state.busy, onClick: () => this.model?.setOpen(true) });
        this.inputs.url.update({ name: "board-catalog-url", value: state.url, placeholder: t("settings.boardCatalogUrlPlaceholder"), disabled: state.busy, onChange: (value) => this.model?.setUrl(value) });
        this.inputs.branch.update({ name: "board-catalog-branch", value: state.branch, placeholder: t("settings.boardCatalogBranchPlaceholder"), disabled: state.busy, onChange: (value) => this.model?.setBranch(value) });
        this.inputs.name.update({ name: "board-catalog-name", value: state.name, placeholder: t("settings.boardCatalogNamePlaceholder"), disabled: state.busy, onChange: (value) => this.model?.setName(value) });
        this.addButton.update({ name: "board-catalog-add", variant: "primary", type: "submit", disabled: state.busy, children: t("settings.boardCatalogAdd") });
        this.cancelButton.update({ name: "repositories-add-cancel", disabled: state.busy, children: t("common.cancel"), onClick: () => this.model?.setOpen(false) });
        this.status.textContent = state.error || state.status || (state.loading ? t("settings.boardCatalogLoading") : "");
        this.status.dataset.tone = state.error || (state.status && state.statusTone === "error") ? "error" : "info";
        this.retryHolder.hidden = !state.error;
        const active = new Set(state.sources.map((source) => source.key));
        for (const [key, row] of this.rows) if (!active.has(key)) { this.releaseChild(row); this.rows.delete(key); }
        const nodes = state.sources.map((source, index) => {
            const props = { facts: model.facts(source), index, count: state.sources.length, busy: state.busy,
                onEnabled: (key: string, enabled: boolean) => { void this.model?.enabled(key, enabled); },
                onMove: (key: string, direction: "up" | "down") => { void this.model?.move(key, direction); },
                onRefresh: (key: string) => { void this.model?.refresh(key); },
                onRemove: (key: string) => { void this.model?.remove(key); },
            };
            let row = this.rows.get(source.key);
            if (!row) { row = this.child(new RepositoryRowView(props)); this.rows.set(source.key, row); row.mount(); }
            else row.update(props);
            return row.root;
        });
        this.list.replaceChildren(...nodes);
    }
}
