import { t } from "../../../../shared/i18n/t";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { IconButtonView } from "../../../uikit/IconButton/IconButtonView";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { app } from "../../../api/app";
import { guard } from "../../../core/utils/guard";
import { MarkdownView, type MarkdownSource } from "../../markdown/MarkdownView";
import type { MarkdownOutputEntry } from "../logTypes";
import { DialogHeaderView } from "./DialogHeader";

export interface MarkdownOutputViewProps {
    entry: MarkdownOutputEntry;
    /** The page shows routed content: nothing remote is drawn. */
    routed: boolean;
}

function sourceOf({ entry, routed }: MarkdownOutputViewProps): MarkdownSource {
    return { text: entry.text, compact: true, origin: routed ? "routed" : "local" };
}

export class MarkdownOutputView extends VanillaView<MarkdownOutputViewProps> {
    private readonly header: DialogHeaderView;
    private readonly markdown: MarkdownView;
    private readonly action: IconButtonView;
    private readonly content = createPanelElement({ name: "log-markdown-content", direction: "column", paddingY: "sm" });
    private readonly panel = createPanelElement({ name: "log-markdown-output", direction: "column", position: "relative", width: "100%", revealChildrenOnHover: true });

    public constructor(props: MarkdownOutputViewProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        this.header = new DialogHeaderView({ title: props.entry.title });
        this.markdown = new MarkdownView(sourceOf(props));
        this.action = new IconButtonView({ name: "log-markdown-open-in-editor", hideUntilParentHover: true, size: "small", icon: "open-link", title: t("logView.openInMarkdownEditor"), onClick: this.handleOpenInEditor });
        this.content.append(this.markdown.root);
        const actions = createPanelElement({ name: "log-markdown-hover-actions", position: "absolute", top: 4, right: 4, zIndex: 1 });
        actions.append(this.action.root);
        this.panel.append(this.header.root, this.content, actions);
        this.child(this.header);
        this.child(this.markdown);
        this.child(this.action);
    }

    protected onMount(): void { this.header.mount(); this.markdown.mount(); this.action.mount(); this.root.append(this.panel); }
    protected onUpdate(props: MarkdownOutputViewProps): void { this.header.update({ title: props.entry.title }); this.markdown.show(sourceOf(props)); }

    private readonly handleOpenInEditor = (): void => {
        const title = typeof this.props.entry.title === "string" ? this.props.entry.title : "Markdown";
        void guard("Failed to open Markdown editor", () => app.capabilities.invoke("content.view", {
            representation: "markdown",
            content: this.props.entry.text,
            language: "markdown",
            title,
        }));
    };
}
