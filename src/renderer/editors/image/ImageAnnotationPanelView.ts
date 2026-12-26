import { VanillaView } from "../../uikit/shared/vanilla-view";
import { IconButtonView, type IconButtonViewProps } from "../../uikit/IconButton/IconButtonView";
import type { IconName } from "../../theme/icon-registry";
import { t } from "../../../shared/i18n/t";
import type { MessageKey } from "../../../shared/i18n/en";
import { primaryModifier } from "../../../shared/keymap";
import { ANNOTATION_COLORS, ANNOTATION_WIDTHS, type AnnotationColorName, type AnnotationTool, type AnnotationWidth } from "./annotation-palette";
import type { ImageAnnotationModel } from "./ImageAnnotationModel";
import "./ImageAnnotation.css";

const TOOLS: ReadonlyArray<{ tool: AnnotationTool; icon: IconName; labelKey: MessageKey }> = [
    { tool: "pencil", icon: "edit", labelKey: "editors.annotationPencil" },
    { tool: "highlighter", icon: "highlighter", labelKey: "editors.annotationHighlighter" },
    { tool: "line", icon: "draw-line", labelKey: "editors.annotationLine" },
    { tool: "arrow", icon: "draw-arrow", labelKey: "editors.annotationArrow" },
    { tool: "rectangle", icon: "draw-rectangle", labelKey: "editors.annotationRectangle" },
];

const WIDTHS: Record<AnnotationWidth, { icon: IconName; labelKey: MessageKey }> = {
    2: { icon: "stroke-thin", labelKey: "editors.annotationWidthThin" },
    4: { icon: "stroke-medium", labelKey: "editors.annotationWidthMedium" },
    8: { icon: "stroke-thick", labelKey: "editors.annotationWidthThick" },
};

const COLOR_LABELS: Record<AnnotationColorName, MessageKey> = {
    black: "editors.annotationColorBlack",
    white: "editors.annotationColorWhite",
    red: "editors.annotationColorRed",
    orange: "editors.annotationColorOrange",
    yellow: "editors.annotationColorYellow",
    green: "editors.annotationColorGreen",
    blue: "editors.annotationColorBlue",
    purple: "editors.annotationColorPurple",
};

/** The panel state that changes what the panel shows; a draft stroke in progress is not part of it. */
interface PanelSelection {
    visible: boolean;
    tool: AnnotationTool;
    color: AnnotationColorName;
    width: AnnotationWidth;
    pinned: boolean;
    hasMarks: boolean;
}

export interface ImageAnnotationPanelViewProps {
    model: ImageAnnotationModel;
    /** Give keyboard focus back to the image, which listens for the primary modifier. */
    returnFocus?: () => void;
}

/**
 * The Paint-style tool column shown at the left edge of the image while drawing mode is on
 * (primary modifier held, or pinned). Built once; state changes only toggle selection, so
 * pointer moves during a stroke never rebuild it.
 */
export class ImageAnnotationPanelView extends VanillaView<ImageAnnotationPanelViewProps> {
    private readonly toolButtons = new Map<AnnotationTool, IconButtonView>();
    private readonly widthButtons = new Map<AnnotationWidth, IconButtonView>();
    private readonly swatches = new Map<AnnotationColorName, HTMLButtonElement>();
    /** Each icon button's current props, so a state change can patch one field. */
    private readonly buttonProps = new Map<IconButtonView, IconButtonViewProps>();
    private undoButton: IconButtonView | undefined;
    private clearButton: IconButtonView | undefined;
    private pinButton: IconButtonView | undefined;

    public constructor(props: ImageAnnotationPanelViewProps) {
        super(props, document.createElement("div"));
    }

    protected onMount(): void {
        this.root.dataset.type = "image-annotation-panel";
        this.root.dataset.name = "image-annotation-panel";
        this.root.setAttribute("role", "toolbar");
        this.root.setAttribute("aria-orientation", "vertical");
        this.listen(this.root, "pointerdown", this.stopEvent);
        // A mouse click must not move focus onto a panel button: the panel hides when the modifier
        // is released, the focused button would vanish, and the next modifier press would go unseen.
        this.listen(this.root, "mousedown", this.keepFocus);
        this.listen(this.root, "dblclick", this.stopEvent);
        this.listen(this.root, "wheel", this.stopEvent);
        this.build();
        this.bind(this.props.model.state, (state): PanelSelection => ({
            visible: this.props.model.drawingMode,
            tool: state.tool,
            color: state.color,
            width: state.width,
            pinned: state.pinned,
            hasMarks: state.marks.length > 0,
        }), (selection) => this.apply(selection));
    }

    private readonly stopEvent = (event: Event): void => { event.stopPropagation(); };
    private readonly keepFocus = (event: Event): void => { event.preventDefault(); };

    private build(): void {
        const model = this.props.model;
        const tools = this.group();
        for (const { tool, icon, labelKey } of TOOLS) {
            const button = this.iconButton(`annotation-tool-${tool}`, icon, t(labelKey), () => model.setTool(tool));
            this.toolButtons.set(tool, button);
            tools.append(button.root);
        }
        const widths = this.group();
        for (const width of ANNOTATION_WIDTHS) {
            const { icon, labelKey } = WIDTHS[width];
            const button = this.iconButton(`annotation-width-${width}`, icon, t(labelKey), () => model.setWidth(width));
            this.widthButtons.set(width, button);
            widths.append(button.root);
        }
        const colors = this.group();
        for (const name of Object.keys(ANNOTATION_COLORS) as AnnotationColorName[]) {
            const swatch = document.createElement("button");
            swatch.type = "button";
            swatch.dataset.part = "swatch";
            swatch.dataset.name = `annotation-color-${name}`;
            swatch.title = t(COLOR_LABELS[name]);
            swatch.setAttribute("aria-label", swatch.title);
            // Ink is image content, not chrome: the swatch shows the exact color the mark gets.
            swatch.style.setProperty("--annotation-ink", ANNOTATION_COLORS[name]);
            this.listen(swatch, "click", () => model.setColor(name));
            this.swatches.set(name, swatch);
            colors.append(swatch);
        }
        const actions = this.group();
        this.undoButton = this.iconButton("annotation-undo", "undo",
            t("editors.annotationUndo", { shortcut: `${primaryModifier}+Z` }), () => model.undo());
        this.clearButton = this.iconButton("annotation-clear", "delete", t("editors.annotationClear"), () => model.clear());
        this.pinButton = this.iconButton("annotation-pin", "pin", t("editors.annotationPin", { key: primaryModifier }),
            () => model.setPinned(!model.state.get().pinned));
        actions.append(this.undoButton.root, this.clearButton.root, this.pinButton.root);
        this.root.append(tools, this.separator(), widths, this.separator(), colors, this.separator(), actions);
    }

    private apply(selection: PanelSelection): void {
        const undoButton = this.undoButton;
        const clearButton = this.clearButton;
        const pinButton = this.pinButton;
        if (!undoButton || !clearButton || !pinButton) return;
        // A button reached with Tab would lose focus to the page body when the panel hides.
        if (!selection.visible && this.root.contains(document.activeElement)) this.props.returnFocus?.();
        this.root.hidden = !selection.visible;
        for (const [tool, button] of this.toolButtons) this.setPressed(button, selection.tool === tool);
        for (const [width, button] of this.widthButtons) this.setPressed(button, selection.width === width);
        for (const [name, swatch] of this.swatches) {
            const selected = selection.color === name;
            swatch.toggleAttribute("data-selected", selected);
            swatch.setAttribute("aria-pressed", String(selected));
        }
        this.patch(undoButton, { disabled: !selection.hasMarks });
        this.patch(clearButton, { disabled: !selection.hasMarks });
        this.patch(pinButton, {
            icon: selection.pinned ? "pin-filled" : "pin",
            active: selection.pinned,
            title: selection.pinned
                ? t("editors.annotationUnpin", { key: primaryModifier })
                : t("editors.annotationPin", { key: primaryModifier }),
            "aria-pressed": String(selection.pinned),
        });
    }

    private setPressed(button: IconButtonView, pressed: boolean): void {
        this.patch(button, { active: pressed, "aria-pressed": String(pressed) });
    }

    private patch(button: IconButtonView, change: Partial<IconButtonViewProps>): void {
        const current = this.buttonProps.get(button);
        if (!current) return;
        const props = { ...current, ...change };
        this.buttonProps.set(button, props);
        button.update(props);
    }

    private iconButton(name: string, icon: IconName, title: string, onClick: () => void): IconButtonView {
        const props: IconButtonViewProps = { name, icon, title, size: "md", onClick };
        const button = this.child(new IconButtonView(props));
        this.buttonProps.set(button, props);
        button.mount();
        return button;
    }

    private group(): HTMLDivElement {
        const group = document.createElement("div");
        group.dataset.part = "group";
        return group;
    }

    private separator(): HTMLDivElement {
        const separator = document.createElement("div");
        separator.dataset.part = "separator";
        return separator;
    }
}
