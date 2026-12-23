import { TDialogModel } from "../../core/state/model";
import { DialogFrameView } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { NamespaceCollisionDialogProps } from "../../api/dialogs/NamespaceCollisionDialog";
import { t } from "../../../shared/i18n/t";

type NamespaceCollisionDialogModel = TDialogModel<NamespaceCollisionDialogProps, boolean>;

export class NamespaceCollisionDialogView extends VanillaView<DialogViewProps> {
    private readonly model: NamespaceCollisionDialogModel;
    private readonly frame: DialogFrameView;
    private readonly collisionElement: HTMLSpanElement;
    private readonly rootElement: HTMLSpanElement;

    public constructor(props: DialogViewProps) {
        const model = props.model as NamespaceCollisionDialogModel;
        const state = model.state.get();
        const collisionElement = createTextElement("");
        const rootElement = createTextElement(state.collidingRoot, { color: "light" });
        const bodyPanel = createPanelElement(
            { direction: "column", gap: "md", paddingX: "xxl", paddingY: "xl" },
            [
                collisionElement,
                rootElement,
                createTextElement(
                    t("dialogs.namespaceCollisionGuidance"),
                ),
            ],
        );
        const frame = new DialogFrameView({
            name: "namespace-collision-dialog",
            title: t("dialogs.namespaceCollisionTitle"),
            icon: "warning",
            minWidth: 420,
            maxWidth: 640,
            body: bodyPanel,
            buttons: [
                { id: "cancel", label: t("dialogs.buttonCancel"), cancel: true, onClick: () => { void model.close(false); } },
                { id: "register", label: t("dialogs.namespaceRegisterAnyway"), variant: "primary", onClick: () => { void model.close(true); } },
            ],
            onCancel: () => { void model.close(false); },
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.collisionElement = collisionElement;
        this.rootElement = rootElement;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (state) => state.namespace, (namespace) => {
            this.collisionElement.textContent = t("dialogs.namespaceCollisionMessage", { namespace });
        });
        this.bind(this.model.state, (state) => state.collidingRoot, (collidingRoot) => {
            this.rootElement.textContent = collidingRoot;
        });
    }
}
