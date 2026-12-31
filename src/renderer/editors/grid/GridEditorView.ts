import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { t, untranslated } from "../../../shared/i18n/t";
import { TextEditorPageView } from "../base/TextEditorPageView";
import { ButtonView, type ButtonViewProps } from "../../uikit/Button/ButtonView";
import { IconButtonView, type IconButtonViewProps } from "../../uikit/IconButton/IconButtonView";
import { InputView } from "../../uikit/Input/InputView";
import type { InputProps } from "../../uikit/Input/InputView";
import { AVGrid, type ColumnsButton } from "../../uikit/kit-grid";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { showColumnsOptions } from "./components/ColumnsOptions";
import { showCsvOptions } from "./components/CsvOptions";
import { GridEditor, type GridEditorState } from "./GridEditor";
import { GridBodyView, getVisibleRowsLabel } from "./GridBodyView";



interface GridToolbarProps {
    model: GridEditor;
}

const delimiterLabel = (delimiter: string) => (delimiter === "\t" ? "\\t" : delimiter === " " ? "space" : delimiter);

class GridToolbarView extends VanillaView<GridToolbarProps> {
    private model: GridEditor;
    private gridAvailabilitySubscription: (() => void) | undefined;
    /** Of the grid that is there now: it shows, hides and orders its columns. */
    private columnsButton: ColumnsButton | undefined;
    private shownGrid: AVGrid | undefined;
    private readonly columnsHost = createContentsElement();
    private editButton: IconButtonView | undefined;
    private csvButton: ButtonView | undefined;

    public constructor(props: GridToolbarProps) {
        super(props, createContentsElement());
        this.model = props.model;
    }

    protected onMount(): void {
        this.editButton = this.child(new IconButtonView(this.editButtonProps()));
        this.root.append(this.columnsHost, this.editButton.root);
        this.editButton.mount();
        this.bindGridAvailability();
        this.syncColumnButtons();
        this.syncCsvButton();
    }

    protected onUpdate(props: GridToolbarProps): void {
        if (this.model !== props.model) {
            this.gridAvailabilitySubscription?.();
            this.model = props.model;
            this.bindGridAvailability();
        }
        this.syncColumnButtons();
        this.syncCsvButton();
        this.csvButton?.update(this.csvButtonProps());
    }

    protected onDispose(): void {
        this.columnsButton?.destroy();
        this.columnsButton = undefined;
        this.editButton = undefined;
        this.csvButton = undefined;
        this.gridAvailabilitySubscription?.();
        this.gridAvailabilitySubscription = undefined;
    }

    private syncCsvButton(): void {
        if (this.model.format === "csv" && !this.csvButton) {
            this.csvButton = this.child(new ButtonView(this.csvButtonProps()));
            this.root.append(this.csvButton.root);
            this.csvButton.mount();
        } else if (this.model.format !== "csv" && this.csvButton) {
            this.releaseChild(this.csvButton);
            this.csvButton = undefined;
        }
    }

    private editButtonProps(): IconButtonViewProps {
        return {
            name: "grid-edit-columns",
            size: "small",
            title: t("editors.editColumns"),
            icon: "edit",
            disabled: !this.model.gridAvailable.get() || !this.model.canWrite,
            onClick: this.handleEditClick,
        };
    }

    private bindGridAvailability(): void {
        const sync = () => this.syncColumnButtons();
        const unsubscribeGrid = this.model.gridAvailable.subscribe(sync);
        // An unreadable or locked text makes the grid read-only.
        const unsubscribeError = this.model.state.subscribe(sync, (s) => s.error);
        const unsubscribeDelimiter = this.model.state.subscribe(
            () => this.csvButton?.update(this.csvButtonProps()), (s) => s.csvDelimiter);
        this.gridAvailabilitySubscription = () => {
            unsubscribeGrid();
            unsubscribeError();
            unsubscribeDelimiter();
        };
    }

    private syncColumnButtons(): void {
        this.editButton?.update(this.editButtonProps());
        const { grid } = this.model;
        if (this.shownGrid !== grid) {
            this.columnsButton?.destroy();
            this.shownGrid = grid;
            this.columnsButton = grid && AVGrid.createColumnsButton(this.columnsHost, { grid, name: "grid-columns" });
            if (this.columnsButton) this.columnsButton.element.dataset.size = "small";
        }
        if (this.columnsButton) this.columnsButton.element.disabled = Boolean(this.model.state.get().error);
    }

    private csvButtonProps(): ButtonViewProps {
        return {
            name: "grid-csv-options",
            size: "small",
            variant: "quiet",
            title: t("editors.csvOptions"),
            onClick: () => {
                const button = this.csvButton?.root;
                if (button) void showCsvOptions(button, this.model);
            },
            children: untranslated(`${delimiterLabel(this.model.state.get().csvDelimiter)}-csv`),
        };
    }

    private readonly handleEditClick = (event: MouseEvent): void => {
        const grid = this.model.grid;
        if (!grid || !(event.currentTarget instanceof Element)) return;
        void showColumnsOptions(
            event.currentTarget,
            grid,
            this.model.format === "csv",
            this.model.onUpdateRows,
            this.model.page?.id,
        );
    };
}

class GridSearchInputView extends VanillaView<{ model: GridEditor }> {
    private model: GridEditor;
    private input: InputView | undefined;
    private stateSubscription: (() => void) | undefined;

    public constructor(props: { model: GridEditor }) {
        super(props, createContentsElement());
        this.model = props.model;
    }

    protected onMount(): void {
        this.input = this.child(new InputView(this.inputProps(this.model.state.get().search)));
        this.root.append(this.input.root);
        this.input.mount();
        this.bindState();
        this.sync(this.model.state.get().search);
        this.own(() => {
            this.stateSubscription?.();
            this.stateSubscription = undefined;
        });
    }

    protected onUpdate(props: { model: GridEditor }): void {
        if (props.model !== this.model) {
            this.model = props.model;
            this.bindState();
        }
        this.sync(this.model.state.get().search);
    }

    protected onDispose(): void {
        this.input = undefined;
    }

    private bindState(): void {
        this.stateSubscription?.();
        this.stateSubscription = this.model.state.subscribe<string>(
            (search) => this.sync(search),
            (state) => state.search,
        );
    }

    private sync(search: string): void {
        this.input?.update(this.inputProps(search));
    }

    private inputProps(search: string): InputProps {
        return {
            name: "grid-search",
            size: "small",
            width: 200,
            value: search,
            onChange: this.model.setSearch,
            placeholder: t("menus.searchPlaceholder"),
        };
    }
}

interface GridFooterProjection {
    rowCount: GridEditorState["rowCount"];
    filterCount: number;
    displayedRowCount: GridEditorState["displayedRowCount"];
    unlistedColumnCount: number;
}

function selectGridFooter(state: GridEditorState): GridFooterProjection {
    return {
        rowCount: state.rowCount,
        filterCount: state.filters.length,
        displayedRowCount: state.displayedRowCount,
        unlistedColumnCount: state.unlistedColumnCount,
    };
}

export class GridEditorView extends VanillaView<{ model: GridEditor }> {
    private model: GridEditor | undefined;
    private body: GridBodyView | undefined;
    private toolbar: GridToolbarView | undefined;
    private searchInput: GridSearchInputView | undefined;
    private pageView: TextEditorPageView<GridEditor> | undefined;
    private footer: HTMLSpanElement | undefined;

    public constructor(props: { model: GridEditor }) {
        super(props, createContentsElement());
    }

    protected onMount(): void {
        const model = this.props.model;
        this.model = model;
        const body = this.child(new GridBodyView({ model }));
        const toolbar = this.child(new GridToolbarView({ model }));
        const searchInput = this.child(new GridSearchInputView({ model }));
        const footer = document.createElement("span");
        footer.className = "records-count";
        const pageView = this.child(new TextEditorPageView({
            model: this.props.model,
            createParts: () => ({ body: body.root, toolbar: toolbar.root, rightToolbar: searchInput.root, footer }),
        }));

        this.body = body;
        this.toolbar = toolbar;
        this.searchInput = searchInput;
        this.pageView = pageView;
        this.footer = footer;
        this.root.append(body.root, toolbar.root, searchInput.root, footer, pageView.root);
        body.mount();
        toolbar.mount();
        searchInput.mount();
        pageView.mount();
        this.bind(this.model.state, selectGridFooter, (projection) => {
            this.updateFooter(projection);
        });
    }

    protected onUpdate(props: { model: GridEditor }): void {
        const model = props.model;
        const body = this.body;
        const toolbar = this.toolbar;
        const searchInput = this.searchInput;
        const pageView = this.pageView;
        if (!body || !toolbar || !searchInput || !pageView) return;
        pageView.update({ model, createParts: () => ({ body: body.root, toolbar: toolbar.root, rightToolbar: searchInput.root, footer: this.footer }) });
        body.update({ model });
        toolbar.update({ model });
        this.updateFooter(selectGridFooter(model.state.get()));
    }

    protected onDispose(): void {
        this.model = undefined;
        this.body = undefined;
        this.toolbar = undefined;
        this.searchInput = undefined;
        this.pageView = undefined;
        this.footer = undefined;
    }

    private updateFooter(projection: GridFooterProjection): void {
        if (!this.footer || !this.model) return;
        void projection;
        this.footer.textContent = getVisibleRowsLabel(this.model);
    }
}
