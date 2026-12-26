import { t } from "../../../shared/i18n/t";
import { app } from "../../api/app";
import { createLinkData } from "../../../shared/link-data";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { applyHastProperties, type HastProperties } from "./hast-dom";
import { copyImageToClipboard } from "./CodeBlock";
import type { SourceSession } from "../../api/pages/page-source-session";
import { type MarkdownBlockAction, MarkdownBlockActionsView } from "./MarkdownBlockActionsView";

export interface MarkdownImageViewProps {
    /** Already-resolved image source (passed through resolveRelatedLink). */
    src?: string;
    properties: HastProperties;
    sourceSession: () => SourceSession | undefined;
}

// Rendered markdown image with a hover toolbar (Copy + Open in new tab),
// matching the code block and Mermaid diagram toolbars. The wrapper is
// inline-block because markdown images are inline-level content.
export class MarkdownImageView extends VanillaView<MarkdownImageViewProps> {
    public constructor(props: MarkdownImageViewProps) {
        const root = document.createElement("span");
        root.className = "md-image";
        super(props, root);
    }

    protected onMount(): void {
        const image = document.createElement("img");
        const properties = { ...this.props.properties, src: this.props.src };
        applyHastProperties(image, properties, "html");

        const src = this.props.src;
        const actions: MarkdownBlockAction[] = [
            { kind: "copy", title: t("menus.copy"), run: () => copyImageToClipboard(image) },
        ];
        if (src && !/^(data:|blob:)/i.test(src)) {
            actions.push({
                kind: "open",
                title: t("editors.openInNewTabLower"),
                run: async () => {
                    await app.events.openRawLink.sendAsync(createLinkData(src, { sourceSession: this.props.sourceSession() }));
                },
            });
        }
        const toolbar = this.child(new MarkdownBlockActionsView({ actions }));
        toolbar.mount();
        this.root.append(image, toolbar.root);
    }
}

export function createMarkdownImageNode(
    properties: HastProperties,
    sourceSession: () => SourceSession | undefined,
): MarkdownImageView {
    const src = typeof properties.src === "string" ? properties.src : undefined;
    return new MarkdownImageView({ src, properties, sourceSession });
}
