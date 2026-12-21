import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { PageToolbarView } from "../base/PageToolbarView";
import { EditorStatusBarView } from "../base/EditorStatusBarView";
import { ImageViewportView } from "../../uikit/ImageViewport/ImageViewportView";
import { t } from "../../../shared/i18n/t";
import { isPrimaryModifier, primaryModifier } from "../../../shared/keymap";
import { createTextElement } from "../../uikit/Text/text-style";
import { spacing } from "../../theme/tokens";
import type { ImageViewportProps } from "../../uikit/ImageViewport/ImageViewportView";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { fpBasename } from "../../core/utils/file-path";
import { ImageEditor, type ImageEditorState } from "./ImageEditor";
import { ImageToolbarView } from "./ImageToolbarView";
import { ImageAnnotationView, type ImageAnnotationViewProps } from "./ImageAnnotationView";
import { ImageAnnotationPanelView } from "./ImageAnnotationPanelView";
import { ImageAnnotationInteraction } from "./ImageAnnotationInteraction";

interface ImageViewProps {
    model: ImageEditor;
}



export class ImageEditorView extends VanillaView<{ model: ImageEditor }> {
    private model: ImageEditor;
    private toolbar!: ImageToolbarView;
    private pageToolbar!: PageToolbarView;
    private viewport!: ImageViewportView;
    private annotationView: ImageAnnotationView | undefined;
    private annotationPanel: ImageAnnotationPanelView | undefined;
    private annotationInteraction: ImageAnnotationInteraction | undefined;
    private readonly copyImage = (): void => {
        void this.viewport.copyToClipboard();
    };

    public constructor(props: { model: ImageEditor }) {
        super(props, createContentsElement());
        this.model = props.model;
    }

    protected onMount(): void {
        this.annotationView = this.child(new ImageAnnotationView(this.annotationProps()));
        this.annotationPanel = this.child(new ImageAnnotationPanelView({
            model: this.model.annotations,
            returnFocus: () => this.viewport.root.focus(),
        }));
        this.annotationPanel.mount();
        this.viewport = this.child(new ImageViewportView(this.viewportProps()));
        // Mounted after the viewport exists: the overlay takes its pointer input from the whole viewer.
        this.annotationView.mount();
        this.toolbar = this.child(new ImageToolbarView({
            model: this.model,
            copyImage: this.copyImage,
        }));
        this.pageToolbar = this.child(new PageToolbarView({
            name: "image-toolbar",
            model: this.model,
            borderBottom: true,
            rightContributions: this.toolbar.root,
        }));
        // Footer hint, placed like a board's status text: how to start drawing, then the shortcuts that work while drawing.
        const hint = createTextElement("", { color: "light", size: "md" });
        hint.dataset.name = "image-annotation-hint";
        hint.style.padding = `0 ${spacing.sm}px`;
        const statusBar = this.child(new EditorStatusBarView({ name: "image-status-bar", model: this.model, startContributions: hint }));
        this.root.append(this.pageToolbar.root, this.viewport.root, statusBar.root);
        this.pageToolbar.mount();
        statusBar.mount();
        this.toolbar.mount();
        this.viewport.mount();
        this.bind(this.model.annotations.state, () => this.model.annotations.drawingMode, (drawing) => {
            hint.textContent = drawing
                ? t("editors.annotationHintDraw", { key: primaryModifier })
                : t("editors.annotationHintView", { key: primaryModifier });
        });
        this.annotationInteraction = new ImageAnnotationInteraction(this.root, this.viewport.root, this.model.annotations, () => this.model.page?.id);
        this.own(() => this.annotationInteraction?.dispose());
        this.bind(
            this.model.state,
            (state) => ({ filePath: state.filePath, url: state.url }),
            ({ filePath, url }) => {
                this.viewport.update(this.viewportProps(filePath, url));
                this.annotationView?.update(this.annotationProps());
            },
        );
    }

    protected onUpdate(props: { model: ImageEditor }): void {
        const model = props.model;
        if (model !== this.model) {
            throw new Error("Image view received a different model instance.");
        }
        this.pageToolbar.update({
            name: "image-toolbar",
            model: this.model,
            borderBottom: true,
            rightContributions: this.toolbar.root,
        });
        this.toolbar.update({
            model: this.model,
            copyImage: this.copyImage,
        });
        this.viewport.update(this.viewportProps());
    }

    private annotationProps(): ImageAnnotationViewProps {
        return { model: this.model.annotations, ...this.model.annotationDimensions, surface: () => this.viewport.root, onCommit: () => undefined };
    }

    private viewportProps(
        filePath: string | undefined = this.model.state.get().filePath,
        url: string | undefined = this.model.state.get().url,
    ): ImageViewportProps {
        return {
            src: url || "",
            alt: filePath ? fpBasename(filePath) : t("editors.imageFallback"),
            onCopyRequested: () => this.model.imageActions.copy(),
            overlay: this.annotationView?.root,
            floating: this.annotationPanel?.root,
            // Any button pans; while drawing, the left button draws and the others still pan.
            panWithAnyButton: true,
            shouldStartPan: (event) => event.button !== 0 || !this.model.annotations.drawingMode,
            matchesPrimaryModifier: isPrimaryModifier,
        };
    }
}

export { ImageEditor, ImageEditorView as ImageView };
export type { ImageViewProps, ImageEditorState };
