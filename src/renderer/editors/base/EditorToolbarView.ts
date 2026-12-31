import { fillSlot, type SlotContent } from "../../uikit/shared/fill-slot";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "./EditorToolbar.css";

export interface EditorToolbarViewProps {
    name?: string;
    borderTop?: boolean;
    borderBottom?: boolean;
    children?: SlotContent;
}

/** The row of controls of an editor, or its status bar. In a panel a line divides it from the rest. */
export class EditorToolbarView extends VanillaView<EditorToolbarViewProps> {
    private contentCleanup: (() => void) | undefined;

    public constructor(props: EditorToolbarViewProps) {
        super(props, document.createElement("div"));
    }

    public setConfiguration(props: Omit<EditorToolbarViewProps, "children">): void {
        this.props = { ...this.props, ...props };
        this.syncPanel(this.props);
    }

    public setContent(children: SlotContent | undefined): void {
        this.props = { ...this.props, children };
        this.updateContent(children);
    }

    protected onMount(): void {
        this.syncPanel(this.props);
        this.updateContent(this.props.children);
        this.own(() => {
            this.contentCleanup?.();
            this.contentCleanup = undefined;
        });
    }

    protected onUpdate(props: EditorToolbarViewProps): void {
        this.syncPanel(props);
        this.updateContent(props.children);
    }

    private syncPanel(props: EditorToolbarViewProps): void {
        const { root } = this;
        root.className = "pk-toolbar editor-toolbar";
        root.setAttribute("role", "toolbar");
        root.dataset.type = "toolbar";
        root.dataset.name = props.name ?? "editor-toolbar";
        root.dataset.size = "small";
        root.toggleAttribute("data-border-top", Boolean(props.borderTop));
        root.toggleAttribute("data-border-bottom", Boolean(props.borderBottom));
    }

    private updateContent(children: SlotContent | undefined): void {
        this.contentCleanup = fillSlot(this.root, children);
    }
}
