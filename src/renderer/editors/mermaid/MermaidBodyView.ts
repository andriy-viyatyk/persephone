import { t } from "../../../shared/i18n/t";
import type { MermaidEditor, MermaidEditorState } from "./MermaidEditor";
import { createPanelElement } from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { SpinnerView } from "../../controls/SpinnerView";
import { ImageViewport } from "../../controls/kit-advanced";
import { nameElement } from "../../view/name-element";
import { guard } from "../../core/utils/guard";
import { VanillaView } from "../../view/vanilla-view";

export interface MermaidBodyViewProps {
    model: MermaidEditor;
}

type MermaidProjection = Pick<MermaidEditorState, "svgUrl" | "error" | "loading">;

const selectMermaidProjection = ({ svgUrl, error, loading }: MermaidEditorState): MermaidProjection => ({ svgUrl, error, loading });

export class MermaidBodyView extends VanillaView<MermaidBodyViewProps> {
    private readonly model: MermaidEditor;
    /** One for the life of the page, also while there is an error, so that zoom and place stay while the text is written. */
    private readonly viewport: ImageViewport;
    private readonly errorText = createTextElement("", { color: "warning", preWrap: true });
    private readonly errorPanel = createPanelElement({ flex: true, align: "center", justify: "center", padding: "xxxl" }, [this.errorText]);
    private readonly spinner = this.child(new SpinnerView({}));
    private readonly loadingPanel = createPanelElement(
        { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, align: "center", justify: "center" },
        [this.spinner.root],
    );

    public constructor(props: MermaidBodyViewProps) {
        super(props, createPanelElement({ name: "mermaid-root", direction: "column", flex: true, overflow: "hidden", position: "relative", height: 0 }));
        this.model = props.model;
        this.viewport = nameElement(this.child(new ImageViewport({
            alt: t("editors.mermaidDiagram"),
            keepView: true,
            onCopy: () => { void guard("Failed to copy image", () => this.model.imageActions.copy()); },
        })), "image-view");
        // The last diagram can be used while the next one is made.
        this.loadingPanel.style.pointerEvents = "none";
        this.root.append(this.viewport.root, this.errorPanel, this.loadingPanel);
    }

    protected onMount(): void {
        this.viewport.mount();
        this.spinner.mount();
        this.applyProjection(selectMermaidProjection(this.model.state.get()));
        this.ownSubscription(this.model.state.subscribe(this.applyProjection, selectMermaidProjection));
        // Nothing to focus: this drains the queue.
        this.ownSubscription(this.model.queue.subscribe(() => undefined));
    }

    protected onUpdate({ model }: MermaidBodyViewProps): void {
        if (model !== this.model) throw new Error("Mermaid view received a different model instance.");
    }

    private readonly applyProjection = ({ svgUrl, error, loading }: MermaidProjection): void => {
        this.errorText.textContent = error;
        this.errorPanel.hidden = !error;
        this.loadingPanel.hidden = !loading;
        this.viewport.root.hidden = !svgUrl;
        // Without a picture the hidden viewport keeps the last one: with an empty address it would begin anew.
        if (svgUrl) this.viewport.update({ src: svgUrl });
    };
}
