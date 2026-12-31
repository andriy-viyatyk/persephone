import { Menu, type MenuItem as KitMenuItem, type MenuProps } from "@persephone-ui/core";
import type { MenuItem } from "../../core/events/context-menu";
import { nameElement } from "../shared/name-element";
import { iconElementOf } from "../shared/slots";
import { uikitText } from "../shared/uikit-text";

export interface MenuViewProps extends Omit<MenuProps, "items" | "search"> {
    name?: string;
    /** Asked every time the menu opens, and by `refresh`. */
    items: () => MenuItem[];
}

function kitItem({ id, icon, items, ...item }: MenuItem): KitMenuItem {
    return { ...item, name: id, icon: iconElementOf(icon), items: items?.length ? items.map(kitItem) : undefined };
}

/** The menu of the kit with the menu items of Persephone, whose icons are its own. */
export class MenuView extends Menu {
    public constructor({ name, items, ...props }: MenuViewProps) {
        super({ ...props, search: uikitText("searchPlaceholder"), items: () => items().map(kitItem) });
        nameElement(this, "menu", name);
    }

    /** Shows the items as they are now, when it is open. */
    public refresh(): void {
        if (this.isOpen) this.update({ items: this.props.items });
    }
}
