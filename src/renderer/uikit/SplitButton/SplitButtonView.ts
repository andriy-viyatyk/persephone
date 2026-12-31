import type { MenuItem } from "../../core/events/context-menu";
import { IconButtonView, type IconButtonProps } from "../IconButton/IconButtonView";
import { MenuView } from "../Menu/MenuView";
import { setData } from "../shared/set-data";
import type { IconRef } from "../shared/slots";
import { uikitText } from "../shared/uikit-text";
import { VanillaView } from "../shared/vanilla-view";

export interface SplitButtonProps {
    name?: string;
    icon: IconRef;
    title?: string;
    /** The main action. It is in the menu too. */
    onClick: () => void;
    items: MenuItem[];
    /** Opens something else than the menu. */
    onOpenMenu?: (anchor: HTMLElement) => void;
    disabled?: boolean;
    /** The arrow can't be used. `disabled` alone leaves it usable. */
    menuDisabled?: boolean;
    size?: "small";
    menuTitle?: string;
}

/** The split button of the kit: an icon button for the main action, and an arrow for the others. */
export class SplitButtonView extends VanillaView<SplitButtonProps> {
    private readonly primary: IconButtonView;
    private readonly caret: IconButtonView;
    private readonly menu: MenuView;

    public constructor(props: SplitButtonProps) {
        super(props, document.createElement("div"));
        this.root.className = "pk-split-button";
        this.root.dataset.type = "split-button";
        this.primary = this.child(new IconButtonView(this.primaryProps(props)));
        this.caret = this.child(new IconButtonView(this.caretProps(props)));
        this.menu = this.child(new MenuView({
            name: props.name ? `${props.name}-menu` : undefined,
            placement: "bottom-end",
            items: () => this.props.items,
            onClose: () => this.caret.root.setAttribute("aria-expanded", "false"),
        }));
    }

    protected onMount(): void {
        this.root.append(this.primary.root, this.caret.root);
        this.primary.mount();
        this.caret.mount();
        this.caret.root.setAttribute("aria-haspopup", "menu");
        setData(this.root.dataset, "name", this.props.name);
    }

    protected onUpdate(props: SplitButtonProps): void {
        setData(this.root.dataset, "name", props.name);
        this.primary.update(this.primaryProps(props));
        this.caret.update(this.caretProps(props));
        this.menu.refresh();
    }

    private primaryProps(props: SplitButtonProps): IconButtonProps {
        const { size, title, icon, disabled } = props;
        return { name: "split-primary", size, title, icon, disabled, onClick: () => this.props.onClick() };
    }

    private caretProps(props: SplitButtonProps): IconButtonProps {
        return {
            name: "split-caret",
            size: props.size,
            title: props.menuTitle ?? uikitText("moreActions"),
            icon: "chevron-down",
            disabled: props.menuDisabled,
            onClick: this.openMenu,
        };
    }

    private readonly openMenu = (): void => {
        const { onOpenMenu } = this.props;
        if (onOpenMenu) {
            onOpenMenu(this.caret.root);
            return;
        }
        this.menu.toggle(this.root);
        this.caret.root.setAttribute("aria-expanded", String(this.menu.isOpen));
    };
}
