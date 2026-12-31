import { guard } from "../../core/utils/guard";
import { ImageViewport } from "../../controls/kit-advanced";
import { createPanelElement } from "../../controls/panel-style";
import { nameElement } from "../../view/name-element";
import { VanillaView } from "../../view/vanilla-view";
import type { SvgEditor } from "./SvgEditor";

export interface SvgBodyViewProps {
    model: SvgEditor;
}

function addressOf(content: string): string {
    return `data:image/svg+xml,${encodeURIComponent(content)}`;
}

export class SvgBodyView extends VanillaView<SvgBodyViewProps> {
    private readonly model: SvgEditor;

    public constructor(props: SvgBodyViewProps) {
        super(props, createPanelElement({ name: "svg-root", direction: "column", flex: true, height: 0 }));
        this.model = props.model;
    }

    protected onMount(): void {
        const { model } = this;
        const viewport = nameElement(this.child(new ImageViewport({
            src: addressOf(model.host?.state.get().content ?? ""),
            alt: "SVG Preview",
            enlarge: true,
            keepView: true,
            onCopy: () => { void guard("Failed to copy image", () => model.imageActions.copy()); },
        })), "image-view");
        this.root.append(viewport.mount());
        if (model.host) {
            this.ownSubscription(model.host.state.subscribe((content: string) => viewport.update({ src: addressOf(content) }), ({ content }) => content));
        }
        // Nothing to focus: this drains the queue.
        this.ownSubscription(model.queue.subscribe(() => undefined));
    }

    protected onUpdate({ model }: SvgBodyViewProps): void {
        if (model !== this.model) throw new Error("SVG view received a different model instance.");
    }
}
