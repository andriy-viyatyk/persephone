import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import { themeState } from "../../theme/theme-state";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { renderMermaidSvg, svgToDataUrl } from "./render-mermaid";
import "./MermaidDiagram.css";

export interface MermaidDiagramProps {
    code: string;
    /** The picture is there, or gone again while another one is drawn. */
    onImage?: (image: HTMLImageElement | undefined) => void;
}

/** A diagram as a picture in a text or in the log. It is drawn anew when the theme changes between dark and light. */
export class MermaidDiagramView extends VanillaView<MermaidDiagramProps> {
    private drawing = 0;
    private drawnCode: string | undefined;

    public constructor(props: MermaidDiagramProps) {
        super(props);
        this.root.dataset.type = "mermaid-diagram";
    }

    protected onMount(): void {
        this.own(themeState.subscribe(() => this.draw(), (state) => state.isDark));
        this.own(() => { this.drawing += 1; });
        this.draw();
    }

    protected onUpdate({ code }: MermaidDiagramProps): void {
        if (code !== this.drawnCode) this.draw();
    }

    private draw(): void {
        const { code } = this.props;
        const { isDark } = themeState.get();
        const drawing = ++this.drawing;
        this.drawnCode = code;
        // The last picture stays until the next one is there, so that the text around it doesn't jump.
        if (!this.root.querySelector("img")) this.showText("loading", t("logView.rendering"));
        renderMermaidSvg(code, !isDark).then(
            (svg) => { if (drawing === this.drawing) this.showImage(svgToDataUrl(svg, undefined, isDark)); },
            (error: unknown) => { if (drawing === this.drawing) this.showText("error", errMessage(error, "Failed to render diagram")); },
        );
    }

    private showImage(url: string): void {
        const image = document.createElement("img");
        image.alt = t("editors.mermaidDiagram");
        image.src = url;
        this.root.dataset.state = "ready";
        this.root.replaceChildren(image);
        this.props.onImage?.(image);
    }

    private showText(state: "loading" | "error", text: string): void {
        this.root.dataset.state = state;
        this.root.replaceChildren(text);
        this.props.onImage?.(undefined);
    }
}
