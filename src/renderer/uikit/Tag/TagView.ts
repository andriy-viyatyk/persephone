import { createIconElement } from "../shared/slots";
import { nameElement } from "../shared/name-element";
import { setData } from "../shared/set-data";
import { uikitText } from "../shared/uikit-text";
import { VanillaView } from "../shared/vanilla-view";

export interface TagProps {
    name?: string;
    label: string;
    title?: string;
    /** Only for a state. A kind or a count has none. */
    tone?: "success" | "warning" | "danger" | "info";
    /** With it the tag has a cross that calls it. */
    onRemove?: () => void;
    disabled?: boolean;
    /** The label is cut off when there is no room. */
    truncate?: boolean;
}

/** The kit's tag, which is a class, as a view. */
export class TagView extends VanillaView<TagProps> {
    private readonly text = document.createElement("span");
    private removeButton: HTMLButtonElement | undefined;

    public constructor(props: TagProps) {
        super(props, document.createElement("span"));
        this.root.className = "pk-tag";
    }

    protected onMount(): void {
        this.root.append(this.text);
        this.applyProps();
    }

    protected onUpdate(): void {
        this.applyProps();
    }

    private applyProps(): void {
        const { name, label, title, tone, onRemove, disabled, truncate } = this.props;
        nameElement(this, "tag", name);
        setData(this.root.dataset, "tone", tone);
        setData(this.root.dataset, "disabled", disabled ? "" : undefined);
        this.root.title = title ?? "";
        this.text.className = truncate ? "pk-tag-text" : "";
        this.text.textContent = label;
        if (!onRemove) {
            this.removeButton?.remove();
            return;
        }
        this.removeButton ??= this.createRemoveButton();
        this.removeButton.disabled = Boolean(disabled);
        if (!this.removeButton.parentNode) this.root.append(this.removeButton);
    }

    private createRemoveButton(): HTMLButtonElement {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pk-tag-remove";
        button.dataset.part = "remove";
        button.setAttribute("aria-label", uikitText("removeTag"));
        button.append(createIconElement("close"));
        this.listen(button, "click", (event) => {
            event.stopPropagation();
            this.props.onRemove?.();
        });
        return button;
    }
}
