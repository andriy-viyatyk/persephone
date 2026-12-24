import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { ButtonView } from "../../uikit/Button/ButtonView";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { t } from "../../../shared/i18n/t";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";
import "../../uikit/Button/Button.css";

interface DisabledBoardViewProps {
    name: string;
    onEnable: () => void;
}

/** Shown in place of a bundled board that the user turned off. */
export class DisabledBoardView extends VanillaView<DisabledBoardViewProps> {
    private readonly messageElement: HTMLSpanElement;
    private readonly enableButton: ButtonView;

    public constructor(props: DisabledBoardViewProps) {
        const messageElement = createTextElement("", { color: "light", align: "center" });
        super(props, createPanelElement({
            direction: "column",
            flex: true,
            align: "center",
            justify: "center",
            gap: "md",
            padding: "xl",
        }, [
            createIconElement("warning", { width: 32, height: 32 }),
            createTextElement(t("board.disabledTitle"), { size: "lg" }),
            messageElement,
        ]));
        this.messageElement = messageElement;
        this.enableButton = this.child(new ButtonView({
            variant: "primary",
            name: "board-enable",
            onClick: () => this.props.onEnable(),
            children: t("shell.enable"),
        }));
        this.root.append(this.enableButton.root);
    }

    protected onMount(): void {
        this.enableButton.mount();
        this.updateMessage();
    }

    protected onUpdate(): void {
        this.updateMessage();
    }

    private updateMessage(): void {
        this.messageElement.textContent = t("board.disabledMessage", { name: this.props.name });
    }
}
