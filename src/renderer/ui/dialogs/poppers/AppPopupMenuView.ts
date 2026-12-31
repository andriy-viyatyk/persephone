import { MenuView } from "../../../uikit/Menu/MenuView";
import { createContentsElement } from "../../../uikit/shared/create-contents-element";
import { VanillaView } from "../../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../../api/dialogs/dialog-view-registry";
import type { AppPopupMenuModel } from "../../../api/dialogs/showPopupMenu";

/** The context menu, or the menu of a button. It is open as long as its popper exists. */
export class AppPopupMenuView extends VanillaView<DialogViewProps> {
    private readonly model: AppPopupMenuModel;
    private readonly menu: MenuView;

    public constructor(props: DialogViewProps) {
        const model = props.model as AppPopupMenuModel;
        super(props, createContentsElement());
        this.model = model;
        this.menu = this.child(new MenuView({
            name: "app-popup-menu",
            items: () => model.state.get().items,
            onClose: () => { void model.close(); },
        }));
    }

    protected onMount(): void {
        const { x, y } = this.model.state.get();
        this.menu.open(this.model.anchor ?? { x, y });
        this.bind(this.model.state, (state) => state.items, () => this.menu.refresh());
    }
}
