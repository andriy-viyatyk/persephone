import { IconButtonView, type IconButtonViewProps } from "../../uikit/IconButton/IconButtonView";
import { InputView, type InputProps } from "../../uikit/Input/InputView";
import { nameElement } from "../../uikit/shared/name-element";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import "../../uikit/kit-advanced";

export interface FindBarProps {
    text: string;
    currentMatch: number;
    totalMatches: number;
    onTextChange: (text: string) => void;
    onNext: () => void;
    onPrev: () => void;
    onClose: () => void;
    placeholder?: string;
}

/** Looks like the kit's `FindBar`, for a content that searches by itself, such as a web page. */
export class FindBarView extends VanillaView<FindBarProps> {
    private readonly input: InputView;
    private readonly count = document.createElement("span");
    private readonly buttons: IconButtonView[];

    public constructor(props: FindBarProps) {
        super(props);
        nameElement(this, "find-bar", "find-bar");
        this.root.className = "pk-find-bar";
        this.root.setAttribute("role", "search");
        this.count.className = "pk-find-bar-count";
        this.count.dataset.name = "find-match-counter";
        this.input = this.child(new InputView(this.inputProps()));
        this.buttons = this.buttonProps().map((button) => this.child(new IconButtonView(button)));
        this.root.append(this.input.root, this.count, ...this.buttons.map((button) => button.root));
    }

    protected onMount(): void {
        this.input.mount();
        for (const button of this.buttons) button.mount();
        this.showCount();
        this.listen(this.root, "keydown", this.onKeyDown);
        this.input.inputElement.focus();
        this.input.inputElement.select();
    }

    protected onUpdate(): void {
        this.input.update(this.inputProps());
        this.buttonProps().forEach((props, index) => this.buttons[index].update(props));
        this.showCount();
    }

    private showCount(): void {
        const { text, currentMatch, totalMatches } = this.props;
        this.count.textContent = !text ? ""
            : totalMatches > 0 ? t("uikit.foundOf", { number: String(currentMatch + 1), all: String(totalMatches) })
                : t("uikit.nothingFound");
    }

    private inputProps(): InputProps {
        const { text, onTextChange, placeholder } = this.props;
        return { name: "find-input", size: "small", value: text, onChange: onTextChange, clearable: false, placeholder: placeholder ?? t("menus.findPlaceholder") };
    }

    private buttonProps(): IconButtonViewProps[] {
        const { onPrev, onNext, onClose, totalMatches } = this.props;
        const disabled = totalMatches === 0;
        return [
            { name: "find-prev", size: "small", icon: "chevron-up", title: t("menus.previousMatch", { shortcut: "Shift+F3" }), onClick: onPrev, disabled },
            { name: "find-next", size: "small", icon: "chevron-down", title: t("menus.nextMatch", { shortcut: "F3" }), onClick: onNext, disabled },
            { name: "find-close", size: "small", icon: "close", title: t("menus.closeWithShortcut", { shortcut: "Esc" }), onClick: onClose },
        ];
    }

    private readonly onKeyDown = (event: KeyboardEvent): void => {
        const { onPrev, onNext, onClose } = this.props;
        const isStep = event.key === "F3" || (event.key === "Enter" && event.target === this.input.inputElement);
        if (event.key === "Escape") onClose();
        else if (isStep) (event.shiftKey ? onPrev : onNext)();
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
}
