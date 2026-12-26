import { TDialogModel } from "../../core/state/model";
import { DialogFrameView } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { RegisterToolsetDialogProps } from "../../api/dialogs/RegisterToolsetDialog";
import { t } from "../../../shared/i18n/t";

type RegisterToolsetDialogModel = TDialogModel<RegisterToolsetDialogProps, boolean>;

export class RegisterToolsetDialogView extends VanillaView<DialogViewProps> {
    private readonly model: RegisterToolsetDialogModel;
    private readonly frame: DialogFrameView;
    private readonly detailsElement: HTMLSpanElement;
    private readonly toolElements = new Map<string, HTMLSpanElement>();

    public constructor(props: DialogViewProps) {
        const model = props.model as RegisterToolsetDialogModel;
        const state = model.state.get();
        const detailsElement = createTextElement(t("dialogs.toolsetDetails", { name: state.toolsetName, root: state.toolsetRoot }), { color: "light" });
        const bodyPanel = createPanelElement(
            { direction: "column", gap: "md", paddingX: "xxl", paddingY: "xl" },
            [
                createTextElement(
                    t("dialogs.toolsetIntroduction"),
                ),
                createTextElement(t("dialogs.toolsetCaution")),
                createTextElement(
                    t("dialogs.toolsetReviewHint"),
                    { color: "warning" },
                ),
                detailsElement,
            ],
        );
        const frame = new DialogFrameView({
            name: "register-toolset-dialog",
            title: t("dialogs.toolsetTitle"),
            icon: "warning",
            minWidth: 440,
            maxWidth: 680,
            body: bodyPanel,
            buttons: [
                { id: "cancel", label: t("dialogs.toolsetCancel"), cancel: true, onClick: () => { void model.close(false); } },
                { id: "register", label: t("dialogs.toolsetRegister"), variant: "primary", onClick: () => { void model.close(true); } },
            ],
            onCancel: () => { void model.close(false); },
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.detailsElement = detailsElement;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => t("dialogs.toolsetDetails", { name: state.toolsetName, root: state.toolsetRoot }), (value) => {
            this.detailsElement.textContent = value;
        });
        this.bind(this.model.state, (state) => state.tools, (tools) => {
            this.syncTools(tools);
        });
    }

    private syncTools(tools: RegisterToolsetDialogProps["tools"]): void {
        const names = new Set(tools.map((tool) => tool.name));
        for (const [name, element] of this.toolElements) {
            if (names.has(name)) continue;
            element.remove();
            this.toolElements.delete(name);
        }
        tools.forEach((tool) => {
            let element = this.toolElements.get(tool.name);
            if (!element) {
                element = createTextElement("", { color: "light" });
                this.toolElements.set(tool.name, element);
                this.detailsElement.parentElement?.append(element);
            }
            element.textContent = t("dialogs.toolsetEntry", { name: tool.name, description: tool.description });
            this.detailsElement.parentElement?.append(element);
        });
    }
}
