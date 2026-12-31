import { createPanelElement } from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { ButtonView } from "../../controls/ButtonView";
import { createIconElement } from "../../view/slots";
import { VanillaView } from "../../view/vanilla-view";
import { t } from "../../../shared/i18n/t";

interface UntrustedBoardViewProps {
    path: string;
    onTrust: () => void | Promise<void>;
}

/** Shown in place of a board until the user consents to trust it. */
export class UntrustedBoardView extends VanillaView<UntrustedBoardViewProps> {
    private readonly pathElement: HTMLSpanElement;
    private readonly trustButton: ButtonView;

    public constructor(props: UntrustedBoardViewProps) {
        const pathElement = createTextElement("", { size: "sm", color: "light" });
        super(props, createPanelElement({
            direction: "column",
            flex: true,
            align: "center",
            justify: "center",
            gap: "md",
            padding: "xl",
        }, [
            createIconElement("warning", { width: 32, height: 32 }),
            createTextElement(t("board.notTrustedTitle"), { size: "lg" }),
            createTextElement(
                t("board.notTrustedMessage"),
                { color: "light", align: "center" },
            ),
            pathElement,
        ]));
        this.pathElement = pathElement;
        const trustButton = this.child(new ButtonView({
            variant: "primary",
            name: "board-trust",
            onClick: () => void this.props.onTrust(),
            children: t("board.trustBoard"),
        }));
        this.trustButton = trustButton;
        this.root.append(trustButton.root);
    }

    protected onMount(): void {
        this.trustButton.mount();
        this.updatePath();
    }

    protected onUpdate(): void {
        this.updatePath();
    }

    private updatePath(): void {
        this.pathElement.textContent = this.props.path;
    }
}
