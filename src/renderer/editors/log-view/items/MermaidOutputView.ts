import { t } from "../../../../shared/i18n/t";
import { createPanelElement } from "../../../uikit/Panel/panel-style";
import { createTextElement } from "../../../uikit/Text/text-style";
import { IconButtonView, type IconButtonViewProps } from "../../../uikit/IconButton/IconButtonView";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import { app } from "../../../api/app";
import { guard } from "../../../core/utils/guard";
import { imageElementToPngBlob } from "../../../core/utils/image-raster";
import { MermaidDiagramView } from "../../mermaid/MermaidDiagramView";
import { copyPngBlobToClipboard } from "../../shared/image-actions";
import type { MermaidOutputEntry } from "../logTypes";
import { DialogHeaderView } from "./DialogHeader";

export interface MermaidOutputViewProps {
    entry: MermaidOutputEntry;
    /** The page shows routed content: a diagram is not drawn. */
    routed: boolean;
}

export class MermaidOutputView extends VanillaView<MermaidOutputViewProps> {
    private readonly header: DialogHeaderView;
    private readonly content = createPanelElement({ name: "log-mermaid-content", paddingY: "sm", justify: "center", align: "center" });
    private readonly panel = createPanelElement({ name: "log-mermaid-output", direction: "column", position: "relative", width: "100%", revealChildrenOnHover: true });
    private readonly openButton: IconButtonView;
    private readonly copyButton: IconButtonView;
    private diagram: MermaidDiagramView | undefined;
    private image: HTMLImageElement | undefined;

    public constructor(props: MermaidOutputViewProps) {
        super(props, document.createElement("div"));
        this.root.style.display = "contents";
        this.header = this.child(new DialogHeaderView({ title: props.entry.title }));
        this.openButton = this.child(new IconButtonView({ name: "log-mermaid-open-in-editor", hideUntilParentHover: true, size: "small", icon: "open-link", title: t("logView.openInMermaidEditor"), onClick: this.handleOpenInEditor }));
        this.copyButton = this.child(new IconButtonView(this.copyProps()));
        const actions = createPanelElement(
            { name: "log-mermaid-hover-actions", position: "absolute", top: 4, right: 4, direction: "row", gap: "sm", zIndex: 1 },
            [this.openButton.root, this.copyButton.root],
        );
        this.panel.append(this.header.root, this.content, actions);
    }

    protected onMount(): void {
        this.root.append(this.panel);
        this.header.mount();
        this.openButton.mount();
        this.copyButton.mount();
        this.showDiagram();
    }

    protected onUpdate(props: MermaidOutputViewProps): void {
        this.header.update({ title: props.entry.title });
        this.showDiagram();
    }

    private showDiagram(): void {
        const { entry, routed } = this.props;
        if (routed) {
            if (this.diagram) this.releaseChild(this.diagram);
            this.diagram = undefined;
            this.onImage(undefined);
            this.content.replaceChildren(createTextElement(t("editors.notShownRouted"), { size: "md", color: "error" }));
            return;
        }
        const props = { code: entry.text, onImage: this.onImage };
        if (this.diagram) return this.diagram.update(props);
        this.diagram = this.child(new MermaidDiagramView(props));
        this.content.replaceChildren(this.diagram.root);
        this.diagram.mount();
    }

    private readonly onImage = (image: HTMLImageElement | undefined): void => {
        this.image = image;
        this.copyButton.update(this.copyProps());
    };

    private copyProps(): IconButtonViewProps {
        return { name: "log-mermaid-copy", hideUntilParentHover: true, size: "small", icon: "copy", title: t("editors.copyImageToClipboard"), disabled: !this.image, onClick: this.handleCopy };
    }

    private readonly handleCopy = (): void => {
        const { image } = this;
        if (image) void guard("Failed to copy diagram", async () => copyPngBlobToClipboard(await imageElementToPngBlob(image)));
    };

    private readonly handleOpenInEditor = (): void => {
        const title = typeof this.props.entry.title === "string" ? this.props.entry.title : t("editors.mermaidDiagram");
        void guard("Failed to open Mermaid editor", () => app.capabilities.invoke("content.view", {
            representation: "mermaid",
            content: this.props.entry.text,
            language: "mermaid",
            title,
        }));
    };
}
