import { Menu, type MenuItem as KitMenuItem, type MenuProps } from "@persephone-ui/core";
import type { MenuItem } from "../core/events/context-menu";
import { nameElement } from "../view/name-element";
import { iconElementOf } from "../view/slots";
import { controlText } from "./control-text";

export interface MenuViewProps extends Omit<MenuProps, "items" | "search"> {
    name?: string;
    /** Asked every time the menu opens, and by `refresh`. */
    items: () => MenuItem[];
}

/** `invisible` is the name that scripts use. */
function kitItem({ id, icon, items, invisible, ...item }: MenuItem): KitMenuItem {
    return { ...item, name: id, hidden: invisible, icon: iconElementOf(icon), items: items?.length ? items.map(kitItem) : undefined };
}

/** The menu of the kit with the menu items of Persephone, whose icons are its own. */
export class MenuView extends Menu {
    public constructor({ name, items, ...props }: MenuViewProps) {
        super({ ...props, search: controlText("searchPlaceholder"), items: () => items().map(kitItem) });
        nameElement(this, "menu", name);
    }
}
