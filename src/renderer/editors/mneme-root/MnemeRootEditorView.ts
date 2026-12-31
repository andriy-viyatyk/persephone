import { createPanelElement, applyPanelAttributes, resolvePanelAttributes } from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { Select, Textarea, type ListItem, type SelectProps, type TextareaProps } from "@persephone-ui/core";
import { nameElement } from "../../view/name-element";
import { ButtonView } from "../../controls/ButtonView";
import type { ButtonProps } from "../../controls/ButtonView";
import { SpinnerView } from "../../controls/SpinnerView";
import { TagsInput, type TagsInputProps } from "../../controls/kit-advanced";
import { DateInput, isDate, type DateInputProps } from "../../controls/kit-dates";
import { MarkdownView } from "../markdown/MarkdownView";
import { VanillaView } from "../../view/vanilla-view";
import { PageToolbarView, type PageToolbarViewProps } from "../base/PageToolbarView";
import {
    MnemeRootEditorModel,
    type MnemeRootEditorState,
    type MnemeSearchMode,
} from "./MnemeRootEditorModel";
import { resultsToMarkdown } from "./results-to-markdown";
import { WordMarks } from "./word-marks";
import { mnemeRootStateText } from "../../api/mneme/mneme-types";
import { t, untranslated } from "../../../shared/i18n/t";

function modeItems(): ListItem[] {
    return [
        { value: "hybrid", label: t("mneme.modeHybrid") },
        { value: "text", label: t("mneme.modeText") },
        { value: "vector", label: t("mneme.modeVector") },
    ];
}

type RootProjection = Pick<MnemeRootEditorState,
    "rootName" | "rootState" | "rootReason" | "resolving" | "error" | "searchQuery" | "searchMode" | "searching" |
    "results" | "searchNote" | "searchError" | "hasSearched" | "filterTags" |
    "filterExcludeTags" | "dateFrom" | "dateTo" | "tagVocab">;

function projectState(state: MnemeRootEditorState): RootProjection {
    return {
        rootName: state.rootName, rootState: state.rootState, rootReason: state.rootReason, resolving: state.resolving, error: state.error,
        searchQuery: state.searchQuery, searchMode: state.searchMode, searching: state.searching,
        results: state.results, searchNote: state.searchNote, searchError: state.searchError,
        hasSearched: state.hasSearched, filterTags: state.filterTags,
        filterExcludeTags: state.filterExcludeTags, dateFrom: state.dateFrom, dateTo: state.dateTo,
        tagVocab: state.tagVocab,
    };
}

function buttonProps(name: string, children: string, onClick: () => void): ButtonProps {
    return { name, size: "small", children, onClick };
}

interface RootFiltersProps { model: MnemeRootEditorModel; state: RootProjection; onClear: () => void; }

class RootFiltersView extends VanillaView<RootFiltersProps> {
    private includeTags: TagsInput | undefined;
    private excludeTags: TagsInput | undefined;
    private dateFrom: DateInput | undefined;
    private dateTo: DateInput | undefined;
    private clearHost: HTMLDivElement | undefined;
    private clearButton: ButtonView | undefined;

    public constructor(props: RootFiltersProps) {
        super(props, createPanelElement({ direction: "column", gap: "xs" }));
    }

    protected onMount(): void {
        const includePanel = createPanelElement({ direction: "column", gap: "xs" });
        includePanel.append(createTextElement(t("mneme.include"), { size: "xs", color: "light" }));
        this.includeTags = nameElement(this.child(new TagsInput(this.includeProps())), "tags-input", "mneme-filter-tags");
        includePanel.append(this.includeTags.root);
        this.includeTags.mount();

        const excludePanel = createPanelElement({ direction: "column", gap: "xs" });
        excludePanel.append(createTextElement(t("mneme.exclude"), { size: "xs", color: "light" }));
        this.excludeTags = nameElement(this.child(new TagsInput(this.excludeProps())), "tags-input", "mneme-filter-exclude-tags");
        excludePanel.append(this.excludeTags.root);
        this.excludeTags.mount();

        const dates = createPanelElement({ direction: "row", gap: "md", align: "center", justify: "between", wrap: true });
        const dateInputs = createPanelElement({ direction: "row", gap: "md", align: "center", wrap: true });
        const from = createPanelElement({ direction: "row", gap: "xs", align: "center" });
        from.append(createTextElement(t("mneme.createdFrom"), { size: "xs", color: "light" }));
        this.dateFrom = this.newDateInput("from");
        from.append(this.dateFrom.root);
        this.dateFrom.mount();
        const to = createPanelElement({ direction: "row", gap: "xs", align: "center" });
        to.append(createTextElement(t("mneme.to"), { size: "xs", color: "light" }));
        this.dateTo = this.newDateInput("to");
        to.append(this.dateTo.root);
        this.dateTo.mount();
        dateInputs.append(from, to);
        this.clearHost = createPanelElement({ direction: "row", gap: "sm", justify: "end" });
        dates.append(dateInputs, this.clearHost);

        this.root.append(includePanel, excludePanel, dates);
        this.sync(this.props);
    }

    protected onUpdate(props: RootFiltersProps): void { this.sync(props); }

    protected onDispose(): void {
        this.clearButton = undefined;
        this.includeTags = undefined; this.excludeTags = undefined;
        this.dateFrom = undefined; this.dateTo = undefined;
        this.clearHost = undefined;
    }

    private sync(props: RootFiltersProps): void {
        const { includeTags, excludeTags, dateFrom, dateTo, clearHost } = this;
        if (!includeTags || !excludeTags || !dateFrom || !dateTo || !clearHost) return;
        includeTags.update(this.includeProps());
        excludeTags.update(this.excludeProps());
        dateFrom.update(this.dateProps("from"));
        dateTo.update(this.dateProps("to"));
        const hasFilters = props.state.filterTags.length > 0 || props.state.filterExcludeTags.length > 0
            || Boolean(props.state.dateFrom || props.state.dateTo);
        if (hasFilters && !this.clearButton) {
            this.clearButton = this.child(new ButtonView({
                ...buttonProps("mneme-filters-clear", t("mneme.clear"), props.onClear), icon: "close",
            }));
            clearHost.append(this.clearButton.root); this.clearButton.mount();
        } else if (!hasFilters && this.clearButton) {
            this.releaseChild(this.clearButton); this.clearButton = undefined;
        } else {
            this.clearButton?.update({
                ...buttonProps("mneme-filters-clear", t("mneme.clear"), props.onClear), icon: "close",
            });
        }
    }

    private newDateInput(kind: "from" | "to"): DateInput {
        const field = nameElement(this.child(new DateInput(this.dateProps(kind))), "date-input", `mneme-filter-date-${kind}`);
        field.root.style.width = "138px";
        return field;
    }

    private includeProps(): TagsInputProps {
        return {
            label: t("mneme.include"), value: this.props.state.filterTags,
            onChange: (value) => this.props.model.setFilterTags(value),
            suggestions: this.props.state.tagVocab, placeholder: t("mneme.addTag"), size: "small",
            disabled: !this.props.state.rootName,
        };
    }

    private excludeProps(): TagsInputProps {
        return {
            label: t("mneme.exclude"), value: this.props.state.filterExcludeTags,
            onChange: (value) => this.props.model.setExcludeTags(value),
            suggestions: this.props.state.tagVocab, placeholder: t("mneme.addTag"), size: "small",
            disabled: !this.props.state.rootName,
        };
    }

    private dateProps(kind: "from" | "to"): DateInputProps {
        const { state, model } = this.props;
        const date = kind === "from" ? state.dateFrom : state.dateTo;
        return {
            label: t(kind === "from" ? "mneme.createdFrom" : "mneme.to"),
            value: isDate(date) ? date : null, // a script or a saved page may bring anything
            onChange: (value) => (kind === "from" ? model.setDateFrom(value ?? "") : model.setDateTo(value ?? "")),
            size: "small", disabled: !this.props.state.rootName,
        };
    }
}

interface RootStatusProps { searching: boolean; searchError?: string; searchNote?: string; }

class RootStatusView extends VanillaView<RootStatusProps> {
    private spinner: SpinnerView | undefined;
    private message: HTMLSpanElement | undefined;

    public constructor(props: RootStatusProps) {
        super(props, createPanelElement({ direction: "row", gap: "sm", align: "center", paddingX: "md", paddingY: "sm", shrink: false }));
    }

    protected onMount(): void {
        this.message = createTextElement("", { size: "sm", color: "light" });
        this.root.append(this.message); this.sync(this.props);
    }

    protected onUpdate(props: RootStatusProps): void { this.sync(props); }

    protected onDispose(): void {
        this.spinner = undefined; this.message = undefined;
    }

    private sync(props: RootStatusProps): void {
        const message = this.message;
        if (!message) return;
        if (props.searching && !this.spinner) {
            this.spinner = this.child(new SpinnerView({  }));
            this.root.insertBefore(this.spinner.root, message); this.spinner.mount();
        } else if (!props.searching && this.spinner) {
            this.releaseChild(this.spinner); this.spinner = undefined;
        }
        const error = !props.searching && props.searchError;
        const note = !props.searching && !props.searchError && props.searchNote;
        this.message.textContent = props.searching ? t("mneme.searching") : error || note || "";
        this.message.dataset.color = error ? "error" : "light";
    }
}

type ResultKind = "initial" | "not-searched" | "empty" | "results";
interface RootResultProps { kind: ResultKind; message: string; markdown: string; highlightText: string; }

class RootResultView extends VanillaView<RootResultProps> {
    private messageElement: HTMLSpanElement | undefined;
    private markdownView: MarkdownView | undefined;
    private readonly marks = new WordMarks();

    public constructor(props: RootResultProps) {
        super(props, createPanelElement({ flex: true, align: "center", justify: "center", padding: "md" }));
    }

    protected onMount(): void { this.sync(this.props); }
    protected onUpdate(props: RootResultProps): void { this.sync(props); }
    protected onDispose(): void { this.marks.clear(); this.messageElement = undefined; this.markdownView = undefined; }

    private sync(props: RootResultProps): void {
        if (props.kind === "results") {
            const source = { text: props.markdown, compact: true, origin: "local" } as const;
            if (!this.markdownView) {
                applyPanelAttributes(this.root, resolvePanelAttributes({
                    name: "mneme-search-results", direction: "column", paddingX: "md", paddingY: "sm", shrink: false,
                }));
                this.markdownView = this.child(new MarkdownView(source));
                this.root.append(this.markdownView.mount());
            } else {
                this.markdownView.show(source);
            }
            this.marks.show(this.markdownView.root, props.highlightText);
            this.messageElement?.remove(); this.messageElement = undefined; return;
        }
        this.marks.clear();
        if (this.markdownView) {
            this.releaseChild(this.markdownView); this.markdownView = undefined;
        }
        applyPanelAttributes(this.root, resolvePanelAttributes({ flex: true, align: "center", justify: "center", padding: "md" }));
        if (!this.messageElement) {
            this.messageElement = createTextElement(props.message, { color: "light" }); this.root.append(this.messageElement);
        } else this.messageElement.textContent = props.message;
    }
}

export interface MnemeRootEditorViewProps { model: MnemeRootEditorModel; }


export class MnemeRootEditorView extends VanillaView<MnemeRootEditorViewProps> {
    private model: MnemeRootEditorModel | undefined;
    private stateSubscription: (() => void) | undefined;
    private live = false;
    private filtersOpen = false;
    private pageToolbar: PageToolbarView | undefined;
    private toolbar: HTMLDivElement | undefined;
    private filtersHost: HTMLDivElement | undefined;
    private statusHost: HTMLDivElement | undefined;
    private resultsHost: HTMLDivElement | undefined;
    private queryInput: Textarea | undefined;
    private modeSelect: Select | undefined;
    private filtersButton: ButtonView | undefined;
    private searchButton: ButtonView | undefined;
    private filtersView: RootFiltersView | undefined;
    private statusView: RootStatusView | undefined;
    private resultView: RootResultView | undefined;
    private resultKind: ResultKind | undefined;

    public constructor(props: MnemeRootEditorViewProps) {
        super(props, createPanelElement({ direction: "column", flex: true, width: "100%" }));
        this.model = props.model;
    }

    protected onMount(): void {
        const model = this.model;
        if (!model) return;
        this.live = true;
        this.pageToolbar = this.child(new PageToolbarView(this.pageToolbarProps()));
        this.root.append(this.pageToolbar.root);
        this.pageToolbar.mount();
        this.buildShell(); this.subscribeToModel(model); this.sync(projectState(model.state.get()));
    }

    protected onUpdate(props: MnemeRootEditorViewProps): void {
        const model = props.model;
        if (model !== this.model) this.replaceModelSubscription(model);
        this.sync(projectState(model.state.get()));
    }

    protected onDispose(): void {
        this.live = false;
        this.stateSubscription?.(); this.stateSubscription = undefined;
        this.model = undefined;
        this.pageToolbar = undefined;
        this.toolbar = undefined; this.filtersHost = undefined;
        this.statusHost = undefined; this.resultsHost = undefined;
        this.queryInput = undefined; this.modeSelect = undefined;
        this.filtersButton = undefined; this.searchButton = undefined;
        this.filtersView = undefined; this.statusView = undefined; this.resultView = undefined;
    }

    private buildShell(): void {
        this.toolbar = createPanelElement({
            name: "mneme-search-toolbar", direction: "column", gap: "sm",
            borderBottom: true, shrink: false, paddingX: "sm", paddingY: "xs",
        });
        const controls = createPanelElement({ direction: "row", gap: "sm", align: "start" });
        this.queryInput = nameElement(this.child(new Textarea(this.queryProps())), "textarea", "mneme-search-input");
        this.queryInput.root.style.flex = "1 1 0";
        this.listen(this.queryInput.root, "keydown", this.queryKeyDown);
        this.modeSelect = nameElement(this.child(new Select(this.modeProps())), "select", "mneme-search-mode");
        this.modeSelect.root.style.width = "110px";
        this.modeSelect.root.style.flex = "none";
        this.filtersButton = this.child(new ButtonView(this.filterButtonProps()));
        this.searchButton = this.child(new ButtonView(this.searchButtonProps()));
        controls.append(this.queryInput.root, this.modeSelect.root, this.filtersButton.root, this.searchButton.root);
        this.queryInput.mount(); this.modeSelect.mount(); this.filtersButton.mount(); this.searchButton.mount();
        this.filtersHost = createPanelElement({ direction: "column", gap: "xs" });
        this.toolbar.append(controls, this.filtersHost);
        this.statusHost = createPanelElement({});
        this.resultsHost = createPanelElement({ direction: "column", flex: true, height: 0, width: "100%", overflowY: "auto" });
        this.root.append(this.toolbar, this.statusHost, this.resultsHost);
    }

    private pageToolbarProps(): PageToolbarViewProps {
        if (!this.model) throw new Error("Mneme root toolbar has no editor model.");
        return {
            name: "mneme-root-toolbar",
            model: this.model,
            borderBottom: true,
        };
    }

    private subscribeToModel(model: MnemeRootEditorModel): void {
        this.stateSubscription?.();
        this.stateSubscription = this.ownSubscription(model.state.subscribe(
            (state) => {
                if (!this.live || this.model !== model) return;
                this.sync(state);
            },
            projectState,
        ));
    }

    private replaceModelSubscription(model: MnemeRootEditorModel): void {
        this.stateSubscription?.(); this.stateSubscription = undefined;
        this.model = model; this.subscribeToModel(model);
    }

    private sync(state: RootProjection): void {
        const { queryInput, modeSelect, filtersButton, searchButton, statusHost, resultsHost } = this;
        const model = this.model;
        if (!model || !queryInput || !modeSelect || !filtersButton || !searchButton || !statusHost || !resultsHost) return;
        this.pageToolbar?.update(this.pageToolbarProps());
        const busy = state.resolving || state.searching;
        queryInput.update(this.queryProps(state)); modeSelect.update(this.modeProps(state, busy));
        filtersButton.update(this.filterButtonProps(state)); searchButton.update(this.searchButtonProps(state, busy));
        if (this.filtersOpen) this.filtersView?.update({ model, state, onClear: model.clearFilters });

        const statusVisible = state.searching || Boolean(state.searchError || state.searchNote);
        if (statusVisible && !this.statusView) {
            this.statusView = this.child(new RootStatusView({ searching: state.searching, searchError: state.searchError, searchNote: state.searchNote }));
            statusHost.append(this.statusView.root); this.statusView.mount();
        } else if (!statusVisible && this.statusView) {
            this.releaseChild(this.statusView); this.statusView = undefined;
        } else this.statusView?.update({ searching: state.searching, searchError: state.searchError, searchNote: state.searchNote });

        const kind = this.resultKindFor(state);
        const message = !state.rootName ? state.error ?? (state.resolving ? t("mneme.connecting") : untranslated("Mneme"))
            : state.rootState !== "ready" ? mnemeRootStateText(state.rootState, state.rootReason)
            : !state.hasSearched ? t("mneme.queryPrompt") : t("mneme.noResults");
        const props: RootResultProps = { kind, message, markdown: resultsToMarkdown(state.results), highlightText: state.searchQuery };
        if (!this.resultView || this.resultKind !== kind) {
            const next = this.child(new RootResultView(props)); resultsHost.append(next.root); next.mount();
            const previous = this.resultView; this.resultView = next; this.resultKind = kind;
            if (previous) this.releaseChild(previous);
        } else this.resultView.update(props);
    }

    private resultKindFor(state: RootProjection): ResultKind {
        if (!state.rootName || state.rootState !== "ready") return "initial";
        if (!state.hasSearched) return "not-searched";
        if (state.results.length === 0 && !state.searching) return "empty";
        return "results";
    }

    private toggleFilters = (): void => {
        const model = this.model;
        const filtersHost = this.filtersHost;
        const filtersButton = this.filtersButton;
        if (!model || !filtersHost || !filtersButton) return;
        this.filtersOpen = !this.filtersOpen;
        if (this.filtersOpen) {
            const state = projectState(model.state.get());
            this.filtersView = this.child(new RootFiltersView({ model, state, onClear: model.clearFilters }));
            filtersHost.append(this.filtersView.root); this.filtersView.mount(); void model.loadTagVocab();
        } else if (this.filtersView) {
            this.releaseChild(this.filtersView); this.filtersView = undefined;
        }
        filtersButton.update(this.filterButtonProps());
    };

    private readonly queryKeyDown = (event: KeyboardEvent): void => {
        if (event.key !== "Enter" || event.shiftKey) return;
        event.preventDefault();
        if (!this.model.state.get().searching) void this.model.runSearch();
    };

    /** While it searches, the field can only be read: disabled, it would lose the focus, and the user goes on typing after it. */
    private queryProps(state = projectState(this.model.state.get())): TextareaProps {
        return {
            singleLine: true, size: "small", maxRows: 7,
            value: state.searchQuery, onChange: (value) => this.model.setQuery(value),
            placeholder: state.rootName ? t("mneme.queryPlaceholder", { root: state.rootName }) : t("mneme.queryPlaceholderEmpty"),
            disabled: state.resolving, readOnly: state.searching,
        };
    }

    private modeProps(state = projectState(this.model.state.get()), disabled = state.resolving || state.searching): SelectProps<ListItem> {
        return {
            size: "small", items: modeItems(), value: state.searchMode, disabled, label: t("mneme.searchMode"),
            onChange: (value) => this.model.setMode(value as MnemeSearchMode),
        };
    }

    private filterButtonProps(state = projectState(this.model.state.get())): ButtonProps {
        const count = (state.filterTags.length ? 1 : 0) + (state.filterExcludeTags.length ? 1 : 0)
            + (state.dateFrom || state.dateTo ? 1 : 0);
        return {
            name: "mneme-filters-toggle", size: "small", icon: this.filtersOpen ? "chevron-down" : "chevron-right",
            children: count > 0 ? t("mneme.filtersCount", { count }) : t("mneme.filters"), onClick: this.toggleFilters,
        };
    }

    private searchButtonProps(state = projectState(this.model.state.get()), disabled = state.resolving || state.searching): ButtonProps {
        return {
            name: "mneme-search-run", size: "small", icon: "search", children: t("mneme.search"),
            onClick: () => { void this.model.runSearch(); }, disabled: disabled || !state.rootName || state.rootState !== "ready",
        };
    }
}
