import { VanillaView } from "../../uikit/shared/vanilla-view";
import { nameElement } from "../../uikit/shared/name-element";
import { t } from "../../../shared/i18n/t";

export interface GroupSplitterProps {
    /** The user drags it: where its left edge would be, in pixels from the left edge of the page area. */
    onMove: (left: number) => void;
    onReset: () => void;
}

/**
 * The handle between two grouped pages. It looks like the splitter of the kit, but pages are placed by coordinates and never
 * moved in the document, because their webviews would reload. So it can't find its two neighbours itself, as that one does.
 */
export class GroupSplitter extends VanillaView<GroupSplitterProps> {
    private grabbedAt = 0;

    public constructor(props: GroupSplitterProps) {
        super(props, document.createElement("div"));
        nameElement(this, "splitter", "page-group-splitter");
    }

    protected onMount(): void {
        const { root } = this;
        root.className = "pk-splitter";
        root.dataset.direction = "row";
        root.setAttribute("role", "separator");
        root.setAttribute("aria-orientation", "vertical");
        root.setAttribute("aria-label", t("shell.resizeGroupedPages"));
        this.listen(root, "dblclick", () => this.props.onReset());
        this.listen(root, "pointerdown", (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            this.grabbedAt = event.clientX - root.offsetLeft;
            root.setPointerCapture(event.pointerId);
            root.dataset.dragging = "";
        });
        this.listen(root, "pointermove", (event) => {
            if (root.hasPointerCapture(event.pointerId)) this.props.onMove(event.clientX - this.grabbedAt);
        });
        this.listen(root, "lostpointercapture", () => delete root.dataset.dragging);
    }
}
