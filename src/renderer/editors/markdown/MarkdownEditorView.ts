import { t } from "../../../shared/i18n/t";
import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownBodyView } from "./MarkdownBodyView";
import { TextEditorPageView } from "../base/TextEditorPageView";
import { IconButtonView, type IconButtonViewProps } from "../../uikit/IconButton/IconButtonView";
import { VanillaView } from "../../uikit/shared/vanilla-view";



interface MarkdownToolbarState {
    compactMode: boolean;
    detailsCount: number;
}

const selectToolbarState = (state: MarkdownToolbarState): MarkdownToolbarState => ({
    compactMode: state.compactMode,
    detailsCount: state.detailsCount,
});

class MarkdownToolbarBitsView extends VanillaView<{ model: MarkdownEditor }> {
    private model: MarkdownEditor;
    private expandButton: IconButtonView | undefined;
    private collapseButton: IconButtonView | undefined;
    private compactButton: IconButtonView | undefined;
    private stateSubscription: (() => void) | undefined;

    public constructor(props: { model: MarkdownEditor }) {
        super(props, createContentsElement());
        this.model = props.model;
    }

    protected onMount(): void {
        const state = selectToolbarState(this.model.state.get());
        this.expandButton = this.child(new IconButtonView(this.expandProps(state)));
        this.collapseButton = this.child(new IconButtonView(this.collapseProps(state)));
        this.compactButton = this.child(new IconButtonView(this.compactProps(state)));
        for (const button of [this.expandButton, this.collapseButton, this.compactButton]) {
            this.root.append(button.root);
            button.mount();
        }
        this.bindState();
        this.own(() => {
            this.stateSubscription?.();
            this.stateSubscription = undefined;
        });
    }

    protected onUpdate(props: { model: MarkdownEditor }): void {
        if (props.model !== this.model) {
            this.model = props.model;
            this.bindState();
        }
        this.sync(selectToolbarState(this.model.state.get()));
    }

    protected onDispose(): void {
        this.expandButton = undefined;
        this.collapseButton = undefined;
        this.compactButton = undefined;
    }

    private bindState(): void {
        this.stateSubscription?.();
        this.stateSubscription = this.model.state.subscribe<MarkdownToolbarState>(
            (state) => this.sync(state),
            selectToolbarState,
        );
    }

    private sync(state: MarkdownToolbarState): void {
        this.expandButton?.update(this.expandProps(state));
        this.collapseButton?.update(this.collapseProps(state));
        this.compactButton?.update(this.compactProps(state));
    }

    private expandProps(state: MarkdownToolbarState): IconButtonViewProps {
        return {
            name: "markdown-expand-all",
            size: "small",
            hidden: state.detailsCount === 0,
            title: t("editors.markdownExpandAll"),
            icon: "tree-expanded",
            onClick: this.model.expandAllDetails,
        };
    }

    private collapseProps(state: MarkdownToolbarState): IconButtonViewProps {
        return {
            name: "markdown-collapse-all",
            size: "small",
            hidden: state.detailsCount === 0,
            title: t("editors.markdownCollapseAll"),
            icon: "tree-collapsed",
            onClick: this.model.collapseAllDetails,
        };
    }

    private compactProps(state: MarkdownToolbarState): IconButtonViewProps {
        return {
            name: "markdown-compact-toggle",
            size: "small",
            pressed: state.compactMode,
            title: state.compactMode ? "Normal View" : "Compact View",
            icon: state.compactMode ? "normal-view" : "compact-view",
            onClick: this.model.toggleCompact,
        };
    }
}

export class MarkdownEditorView extends VanillaView<{ model: MarkdownEditor }> {
    private readonly body: MarkdownBodyView;
    private readonly toolbar: MarkdownToolbarBitsView;
    private readonly pageView: TextEditorPageView<MarkdownEditor>;
    private model: MarkdownEditor;

    public constructor(props: { model: MarkdownEditor }) {
        const model = props.model;
        const body = new MarkdownBodyView({ model });
        const toolbar = new MarkdownToolbarBitsView({ model });
        const pageView = new TextEditorPageView({
            model: props.model,
            createParts: () => ({ body: body.root, rightToolbar: toolbar.root }),
        });
        super(props, pageView.root);
        this.model = model;
        this.body = this.child(body);
        this.toolbar = this.child(toolbar);
        this.pageView = this.child(pageView);
    }

    protected onMount(): void {
        this.body.mount();
        this.toolbar.mount();
        this.pageView.mount();
    }

    protected onUpdate(props: { model: MarkdownEditor }): void {
        const model = props.model;
        this.pageView.update({ model, createParts: () => ({ body: this.body.root, rightToolbar: this.toolbar.root }) });
    }
}
