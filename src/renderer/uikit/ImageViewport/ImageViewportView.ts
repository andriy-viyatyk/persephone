import { createComponentModelDriver } from "../../core/state/model";
import { VanillaView } from "../shared/vanilla-view";
import { imageElementToPngBlob } from "../../core/utils/image-raster";
import { uikitText } from "../shared/uikit-text";
import { isShortcutKey, letterShortcuts } from "../../../shared/shortcut-keys";
import {
    defaultImageViewportState,
    type ImageViewportContainerBounds,
    ImageViewportModel,
    type ImageViewportImageDimensions,
    type ImageViewportState,
} from "./ImageViewportModel";
import "./ImageViewport.css";

export interface ImageViewportProps {
    src: string;
    alt?: string;
    onCopyToClipboard?: (blob: Blob) => Promise<void> | void;
    onCopyRequested?: () => Promise<void> | void;
    overlay?: Node;
    floating?: Node;
    shouldStartPan?: (event: MouseEvent) => boolean;
    /** Pan with any mouse button, not only the primary one. The context menu is suppressed over the
     *  viewport, since a right-button drag pans. */
    panWithAnyButton?: boolean;
    matchesPrimaryModifier?: (event: Pick<KeyboardEvent, "ctrlKey" | "metaKey">) => boolean;
}

export class ImageViewportView extends VanillaView<ImageViewportProps> {
    private readonly driver;
    private image: HTMLImageElement | undefined;
    private imageContainer: HTMLDivElement | undefined;
    private overlay: Node | undefined;
    private floating: Node | undefined;
    private zoomIndicator: HTMLDivElement | undefined;
    private currentSrc: string;
    private live = true;
    private visibilityReconcilePending = false;

    public constructor(props: ImageViewportProps) {
        super(props);
        this.driver = createComponentModelDriver(
            { src: props.src },
            ImageViewportModel,
            defaultImageViewportState,
        );
        this.own(() => this.driver.dispose());
        this.currentSrc = props.src;
    }

    public get model(): ImageViewportModel {
        return this.driver.model;
    }

    protected onMount(): void {
        this.image = document.createElement("img");
        this.imageContainer = document.createElement("div");
        this.imageContainer.dataset.part = "image-container";
        this.zoomIndicator = document.createElement("div");
        this.zoomIndicator.dataset.part = "zoom-indicator";
        this.zoomIndicator.title = uikitText("resetZoom");
        this.root.dataset.type = "image-view";
        this.root.tabIndex = 0;
        this.image.draggable = false;
        this.image.alt = this.props.alt ?? "Image";
        this.imageContainer.append(this.image);
        this.root.append(this.imageContainer, this.zoomIndicator);
        this.setSlots();

        this.listen(this.root, "mousedown", this.onMouseDown);
        this.listen(this.root, "mousemove", this.onMouseMove);
        this.listen(this.root, "mouseup", this.onMouseUp);
        this.listen(this.root, "contextmenu", this.onContextMenu);
        this.listen(this.root, "mouseleave", this.onMouseUp);
        this.listen(this.root, "dblclick", this.onDoubleClick);
        this.listen(this.root, "keydown", this.onKeyDown);
        this.listen(this.image, "load", this.onImageLoad);
        this.listen(this.zoomIndicator, "click", this.onResetView);
        this.listen(window, "resize", this.onResize);
        // Add wheel listener with passive: false to allow preventDefault
        this.listen(this.root, "wheel", this.onWheel, { passive: false });

        this.driver.mount();
        this.image.src = this.props.src;
        // The `load` listener above is attached BEFORE `src` is assigned, which is what actually
        // retired the old 50 ms re-check. This stays only as a guard for a genuinely missed event,
        // and is skipped until the container has layout: `onImageLoad` fits the image to
        // `getContainerBounds()`, and a 0x0 box at mount time would compute a nonsense zoom.
        if (this.image.complete && this.root.clientWidth > 0) this.onImageLoad();
        this.bind(this.driver.model.state, (state) => state, (state) => {
            this.applyState(state);
            this.queueVisibilityReconcile();
        });
    }

    protected onUpdate(props: ImageViewportProps): void {
        this.setSlots();
        const previousSrc = this.currentSrc;
        this.driver.update({ src: props.src });
        this.image?.setAttribute("alt", props.alt ?? "Image");

        if (previousSrc !== props.src) {
            this.currentSrc = props.src;
            if (this.image) {
                this.image.src = props.src;
                // Same guard as in `onMount`: a page that is open but not active measures 0x0, so
                // an unguarded fit here would zoom against a zero-sized container.
                if (this.image.complete && this.root.clientWidth > 0) this.onImageLoad();
            }
        }
    }

    protected onDispose(): void {
        this.live = false;
        this.image = undefined;
        this.imageContainer = undefined;
        this.zoomIndicator = undefined;
    }

    private readonly onImageLoad = (): void => {
        const imageDimensions = this.getImageDimensions();
        if (this.imageContainer) {
            this.imageContainer.style.width = `${imageDimensions.width}px`;
            this.imageContainer.style.height = `${imageDimensions.height}px`;
        }
        const containerBounds = imageDimensions.width
            ? this.getContainerBounds()
            : undefined;
        this.driver.model.handleImageLoad(imageDimensions, containerBounds);
    };

    private readonly onWheel = (event: WheelEvent): void => {
        if (this.floating?.contains(event.target as Node)) return;
        event.preventDefault();
        event.stopPropagation();
        this.driver.model.zoomAtWheel(
            event.deltaY,
            event.clientX,
            event.clientY,
            this.getContainerBounds(),
        );
    };

    private readonly onMouseDown = (event: MouseEvent): void => {
        if (event.button !== 0 && !this.props.panWithAnyButton) return;
        if (this.props.shouldStartPan && !this.props.shouldStartPan(event)) return;
        if (this.floating?.contains(event.target as Node)) return;
        // A middle-button press would otherwise start the browser's auto-scroll.
        if (event.button === 1) event.preventDefault();
        this.driver.model.startDrag(event.clientX, event.clientY);
    };

    private readonly onContextMenu = (event: MouseEvent): void => {
        if (!this.props.panWithAnyButton) return;
        // Keep the app's document-level menu from opening at the end of a right-button pan.
        event.preventDefault();
        event.stopPropagation();
    };

    private readonly onMouseMove = (event: MouseEvent): void => {
        this.driver.model.moveDrag(event.clientX, event.clientY);
    };

    private readonly onMouseUp = (): void => {
        this.driver.model.endDrag();
    };

    private readonly onDoubleClick = (): void => {
        this.resetView();
    };

    private readonly onResetView = (): void => {
        this.resetView();
    };

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        const { scale } = this.driver.model.state.get();
        const centerBounds = this.getContainerBounds();
        const centerX = centerBounds.left + centerBounds.width / 2;
        const centerY = centerBounds.top + centerBounds.height / 2;

        switch (event.key) {
            case "+":
            case "=":
                event.preventDefault();
                this.driver.model.zoomAtPoint(
                    scale * 1.2,
                    centerX,
                    centerY,
                    this.getContainerBounds(),
                );
                break;
            case "-":
            case "_":
                event.preventDefault();
                this.driver.model.zoomAtPoint(
                    scale / 1.2,
                    centerX,
                    centerY,
                    this.getContainerBounds(),
                );
                break;
            case "0":
                event.preventDefault();
                this.resetView();
                break;
            default:
                if (!event.altKey && !event.shiftKey && isShortcutKey(event, letterShortcuts.copy)
                    && (this.props.matchesPrimaryModifier?.(event) ?? event.ctrlKey)) {
                    event.preventDefault();
                    void this.copyToClipboard();
                }
                break;
        }
    };

    private readonly onResize = (): void => {
        const visibilityBounds = this.getContainerBounds();
        if (!this.driver.model.isContainerVisible(visibilityBounds)) return;
        const imageDimensions = this.getImageDimensions();
        const calculationBounds = imageDimensions.width ? this.getContainerBounds() : undefined;
        this.driver.model.handleResize(
            visibilityBounds,
            calculationBounds,
            imageDimensions,
        );
    };

    public copyToClipboard = async (): Promise<void> => {
        if (this.props.onCopyRequested) { await this.props.onCopyRequested(); return; }
        const image = this.image;
        if (!image || image.naturalWidth <= 0 || !this.props.onCopyToClipboard) return;
        await this.props.onCopyToClipboard(await imageElementToPngBlob(image));
    };

    private resetView(): void {
        const imageDimensions = this.getImageDimensions();
        this.driver.model.resetView(
            imageDimensions.width ? this.getContainerBounds() : undefined,
            imageDimensions,
        );
    }

    private getContainerBounds(): ImageViewportContainerBounds {
        const rect = this.root.getBoundingClientRect();
        return {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
        };
    }

    private getImageDimensions(): ImageViewportImageDimensions {
        return {
            width: this.image?.naturalWidth ?? 0,
            height: this.image?.naturalHeight ?? 0,
        };
    }

    private applyState(state: ImageViewportState): void {
        if (state.isDragging) {
            this.root.dataset.dragging = "";
        } else {
            delete this.root.dataset.dragging;
        }
        const imageStyle = this.driver.model.getImageStyle();
        if (this.imageContainer) {
            this.imageContainer.style.transform = imageStyle.transform;
            this.imageContainer.style.transition = imageStyle.transition;
        }
        if (this.zoomIndicator) {
            this.zoomIndicator.textContent = `${this.driver.model.zoomPercent}%`;
        }
    }

    private setSlots(): void {
        if (!this.imageContainer || !this.root) return;
        if (this.overlay && this.overlay.parentNode === this.imageContainer) this.imageContainer.removeChild(this.overlay);
        if (this.floating && this.floating.parentNode === this.root) this.root.removeChild(this.floating);
        this.overlay = this.props.overlay;
        this.floating = this.props.floating;
        if (this.overlay) this.imageContainer.append(this.overlay);
        if (this.floating) this.root.append(this.floating);
    }

    private queueVisibilityReconcile(): void {
        if (this.visibilityReconcilePending || !this.live) return;
        this.visibilityReconcilePending = true;
        queueMicrotask(() => {
            this.visibilityReconcilePending = false;
            if (!this.live) return;
            const model = this.driver.model;
            const state = model.state.get();
            if (
                state.scale === state.fitScale &&
                model.isContainerVisible(this.getContainerBounds())
            ) {
                const imageDimensions = this.getImageDimensions();
                const currentFitScale = model.calculateFitScale(
                    imageDimensions.width ? this.getContainerBounds() : undefined,
                    imageDimensions,
                );
                if (Math.abs(currentFitScale - state.fitScale) > 0.001) {
                    model.resetView(
                        imageDimensions.width ? this.getContainerBounds() : undefined,
                        imageDimensions,
                    );
                }
            }
        });
    }
}
