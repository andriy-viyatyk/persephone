import { t } from "../../../shared/i18n/t";
import { createContentsElement } from "../../view/create-contents-element";
import { MarkdownEditor } from "./MarkdownEditor";
import { MarkdownBodyView } from "./MarkdownBodyView";
import { TextEditorPageView } from "../base/TextEditorPageView";
import { IconButtonView, type IconButtonProps } from "../../controls/IconButtonView";
import { VanillaView } from "../../view/vanilla-view";



interface MarkdownToolbarState {
    compactMode: boolean;
    detailsCount: number;
}

const selectToolbarState = (state: MarkdownToolbarState): MarkdownToolbarState => ({
    compactMode: state.compactMode,
    detailsCount: state.detailsCount,
});

class MarkdownToolbarBitsView extends VanillaView<{ model: MarkdownEditor }> {
    private readonly model: MarkdownEditor;
    private expandButton: IconButtonView | undefined;
    private collapseButton: IconButtonView | undefined;
    private compactButton: IconButtonView | undefined;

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
        this.ownSubscription(this.model.state.subscribe<MarkdownToolbarState>((next) => this.sync(next), selectToolbarState));
    }

    protected onDispose(): void {
        this.expandButton = undefined;
        this.collapseButton = undefined;
        this.compactButton = undefined;
    }

    private sync(state: MarkdownToolbarState): void {
        this.expandButton?.update(this.expandProps(state));
        this.collapseButton?.update(this.collapseProps(state));
        this.compactButton?.update(this.compactProps(state));
    }

    private expandProps(state: MarkdownToolbarState): IconButtonProps {
        return {
            name: "markdown-expand-all",
            size: "small",
            hidden: state.detailsCount === 0,
            title: t("editors.markdownExpandAll"),
            icon: "tree-expanded",
            onClick: this.model.expandAllDetails,
        };
    }

    private collapseProps(state: MarkdownToolbarState): IconButtonProps {
        return {
            name: "markdown-collapse-all",
            size: "small",
            hidden: state.detailsCount === 0,
            title: t("editors.markdownCollapseAll"),
            icon: "tree-collapsed",
            onClick: this.model.collapseAllDetails,
        };
    }

    private compactProps(state: MarkdownToolbarState): IconButtonProps {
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

    public constructor(props: { model: MarkdownEditor }) {
        const model = props.model;
        const body = new MarkdownBodyView({ model });
        const toolbar = new MarkdownToolbarBitsView({ model });
        const pageView = new TextEditorPageView({
            model,
            createParts: () => ({ body: body.root, rightToolbar: toolbar.root }),
        });
        super(props, pageView.root);
        this.body = this.child(body);
        this.toolbar = this.child(toolbar);
        this.pageView = this.child(pageView);
    }

    protected onMount(): void {
        this.body.mount();
        this.toolbar.mount();
        this.pageView.mount();
    }

    /** The page view refuses another model: all parts have the first one for good. */
    protected onUpdate({ model }: { model: MarkdownEditor }): void {
        this.pageView.update({ model, createParts: () => ({ body: this.body.root, rightToolbar: this.toolbar.root }) });
    }
}
