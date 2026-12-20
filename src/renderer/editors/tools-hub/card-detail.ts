import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";
import "./card-detail.css";

/**
 * One "Label: value" line on a Tools & Editors card (board, site extension). The label keeps its
 * width; a long value stays on one line and ends in an ellipsis, so the card keeps its width.
 */
export function cardDetailRow(label: string, valueElement: HTMLElement): HTMLDivElement {
    const labelElement = document.createElement("span");
    labelElement.dataset.part = "card-detail-label";
    labelElement.textContent = label;
    valueElement.dataset.part = "card-detail-value";
    const row = createPanelElement({ direction: "row", align: "center", gap: "sm" });
    row.append(labelElement, valueElement);
    return row;
}

/** A plain-text {@link cardDetailRow}; its tooltip shows the whole value. */
export function cardDetail(label: string, value: string, color?: "error" | "warning"): HTMLDivElement {
    const valueElement = createTextElement(value, { color, size: "xs" });
    valueElement.title = value;
    return cardDetailRow(label, valueElement);
}
