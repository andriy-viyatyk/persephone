import { nextElementId } from "../shared/element-id";
import type { InputView } from "./InputView";

/** An input with its label above. A click on the label goes to the input. `content` is what stands below the label, when it is more than the input. */
export function createInputField(label: string, input: InputView, content: HTMLElement = input.root): HTMLDivElement {
    const field = document.createElement("div");
    field.className = "pk-field";
    const labelElement = document.createElement("label");
    labelElement.className = "pk-field-label";
    labelElement.dataset.type = "label";
    labelElement.textContent = label;
    input.inputElement.id = nextElementId("input");
    labelElement.htmlFor = input.inputElement.id;
    field.append(labelElement, content);
    return field;
}
