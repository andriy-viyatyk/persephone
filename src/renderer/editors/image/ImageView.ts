import { createContentsElement } from "../../uikit/shared/create-contents-element";
import { PageToolbarView } from "../base/PageToolbarView";
import { EditorStatusBarView } from "../base/EditorStatusBarView";
import { ImageViewport, type ImageViewportProps } from "../../uikit/kit-advanced";
import { nameElement } from "../../uikit/shared/name-element";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { t } from "../../../shared/i18n/t";
import { primaryModifier } from "../../../shared/keymap";
import { createTextElement } from "../../uikit/Text/text-style";
import { spacing } from "../../theme/tokens";
import { guard } from "../../core/utils/guard";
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
    private viewport!: ImageViewport;
    private annotationView: ImageAnnotationView | undefined;
    private annotationPanel: ImageAnnotationPanelView | undefined;
    private annotationInteraction: ImageAnnotationInteraction | undefined;
    private readonly copyImage = (): void => {
        void guard("Failed to copy image", () => this.model.imageActions.copy());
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
        this.viewport = nameElement(this.child(new ImageViewport(this.viewportProps())), "image-view");
        // The tools lie above the picture, beside it for the mouse: a press on them doesn't move the picture.
        const viewer = createPanelElement({ name: "image-viewer", direction: "column", flex: 1, height: 0, position: "relative" }, [this.viewport.root, this.annotationPanel.root]);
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
        this.root.append(this.pageToolbar.root, viewer, statusBar.root);
        this.pageToolbar.mount();
        statusBar.mount();
        this.toolbar.mount();
        this.viewport.mount();
        this.bind(this.model.annotations.state,
            (state) => state.size ? this.model.annotations.drawingMode : undefined,
            (drawing) => {
                hint.textContent = drawing === undefined ? ""
                    : drawing ? t("editors.annotationHintDraw", { key: primaryModifier })
                        : t("editors.annotationHintView", { key: primaryModifier });
            });
        this.annotationInteraction = new ImageAnnotationInteraction(this.root, this.viewport.root, this.model.annotations, () => this.model.page?.id);
        this.own(() => this.annotationInteraction?.dispose());
        this.bind(
            this.model.state,
            (state) => ({ filePath: state.filePath, url: state.url }),
            ({ filePath, url }) => {
                this.viewport.update(this.viewportProps(filePath, url));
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
        return { model: this.model.annotations, surface: () => this.viewport.root, onCommit: () => undefined };
    }

    private viewportProps(
        filePath: string | undefined = this.model.state.get().filePath,
        url: string | undefined = this.model.state.get().url,
    ): ImageViewportProps {
        return {
            src: url || "",
            alt: filePath ? fpBasename(filePath) : t("editors.imageFallback"),
            onCopy: this.copyImage,
            overlay: this.annotationView?.root,
            // While drawing, the left button draws and the others still pan.
            canPan: (event) => event.button !== 0 || !this.model.annotations.drawingMode,
        };
    }
}

export { ImageEditor, ImageEditorView as ImageView };
export type { ImageViewProps, ImageEditorState };
