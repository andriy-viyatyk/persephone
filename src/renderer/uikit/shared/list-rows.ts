import type { Drop, List, ListItem } from "@persephone-ui/core";
import { ContextMenuEvent, type ContextMenuTargetKind, type MenuItem } from "../../core/events/context-menu";

/**
 * The context menu of a list of the kit. It goes through Persephone's own one, to which scripts and the text around it add items.
 * `itemsOf` gets `undefined` for the empty place below the rows, which is of the kind `background`. Returns a function that ends it.
 */
export function addListMenu<Item extends ListItem>(
    list: List<Item>,
    itemsOf: (item: Item | undefined) => MenuItem[] | undefined,
    background: ContextMenuTargetKind = "generic",
): () => void {
    const onContextMenu = (event: MouseEvent): void => {
        const item = list.itemOf(event);
        const items = itemsOf(item);
        if (items?.length) ContextMenuEvent.fromNativeEvent(event, item ? "generic" : background).items.push(...items);
    };
    list.root.addEventListener("contextmenu", onContextMenu);
    return () => list.root.removeEventListener("contextmenu", onContextMenu);
}

/** Where an item is after a drop, when it is taken out at `from` and put in at the returned index. */
export function indexAfterDrop(from: number, target: number, place: Drop<ListItem>["place"]): number {
    const index = place === "after" ? target + 1 : target;
    return from < index ? index - 1 : index;
}
