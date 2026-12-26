import { BoardIcon, createIconComponentElement } from "../../theme/icons";
import {
    applyPanelAttributes,
    createPanelElement,
    resolvePanelAttributes,
} from "../../uikit/Panel/panel-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import "../../uikit/Panel/Panel.css";

// The image is loaded straight from the catalog URL, not fetched through main or stored by the app,
// so screenshots are the one part of a catalog that may be missing offline.

/** 16:10 — the shape board authors are asked to capture. */
const ASPECT = 0.625;
const ASPECT_RATIO = "16 / 10";
const DEFAULT_WIDTH = 200;

export interface BoardScreenshotViewProps {
    /** Resolved screenshot URL from the catalog entry (`screenshotUrl`). */
    url?: string;
    /**
     * Rendered width in px, or "fill" to take the parent's full width; height follows the
     * 16:10 aspect either way.
     */
    width?: number | "fill";
}

function screenshotPanelProps(props: BoardScreenshotViewProps) {
    const width = props.width ?? DEFAULT_WIDTH;
    return {
        width: width === "fill" ? "100%" : width,
        height: width === "fill" ? undefined : Math.round(width * ASPECT),
        shrink: false,
        border: true as const,
        borderColor: "default" as const,
        rounded: "sm" as const,
        overflow: "hidden" as const,
        background: "light" as const,
        align: "center" as const,
        justify: "center" as const,
    };
}

export class BoardScreenshotView extends VanillaView<BoardScreenshotViewProps> {
    private image!: HTMLImageElement;
    private placeholder!: SVGElement;
    private failed = false;
    private lastUrl: string | undefined;

    public constructor(props: BoardScreenshotViewProps) {
        super(props, createPanelElement(screenshotPanelProps(props)));
        this.root.dataset.type = "board-screenshot";
        this.root.style.aspectRatio = ASPECT_RATIO;
    }

    protected onMount(): void {
        this.image = document.createElement("img");
        this.image.alt = "";
        this.image.style.width = "100%";
        this.image.style.height = "100%";
        this.image.style.objectFit = "cover";
        this.image.style.display = "block";
        this.placeholder = createIconComponentElement(BoardIcon, {
            width: 32,
            height: 32,
            opacity: 0.35,
        });
        this.listen(this.image, "error", this.handleError);
        this.applyContent(this.props);
    }

    protected onUpdate(props: BoardScreenshotViewProps): void {
        applyPanelAttributes(this.root, resolvePanelAttributes(screenshotPanelProps(props)));
        this.root.dataset.type = "board-screenshot";
        this.applyContent(props);
    }

    private readonly handleError = (): void => {
        this.failed = true;
        this.applyVisibility();
    };

    private applyContent(props: BoardScreenshotViewProps): void {
        // Assigned only on change, so an update does not reload (or re-fail) the image.
        if (props.url !== this.lastUrl) {
            this.failed = false;
            this.lastUrl = props.url;
            if (props.url) this.image.src = props.url;
            else this.image.removeAttribute("src");
        }
        this.applyVisibility();
    }

    private applyVisibility(): void {
        const showImage = Boolean(this.props.url) && !this.failed;
        this.root.replaceChildren(showImage ? this.image : this.placeholder);
    }
}
