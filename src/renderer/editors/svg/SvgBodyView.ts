import { guard } from "../../core/utils/guard";
import { ImageViewport } from "../../uikit/kit-advanced";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { nameElement } from "../../uikit/shared/name-element";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { SvgEditor } from "./SvgEditor";

export interface SvgBodyViewProps {
    model: SvgEditor;
}

function addressOf(content: string): string {
    return `data:image/svg+xml,${encodeURIComponent(content)}`;
}

export class SvgBodyView extends VanillaView<SvgBodyViewProps> {
    public constructor(props: SvgBodyViewProps) {
        super(props, createPanelElement({ name: "svg-root", direction: "column", flex: true, height: 0 }));
    }

    protected onMount(): void {
        const { model } = this.props;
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
        if (model !== this.props.model) throw new Error("SVG view received a different model instance.");
    }
}
