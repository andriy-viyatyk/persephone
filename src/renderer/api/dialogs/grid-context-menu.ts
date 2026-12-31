import type { GridContextMenuEvent, MenuItem as GridMenuItem } from "@persephone-ui/av-grid";
import type { MenuItem } from "../../core/events/context-menu";
import { showAppPopupMenu } from "./showPopupMenu";

/** For `onGridContextMenu` of a grid: its items in the menu of the application, which adds "Inspect". */
export function showGridContextMenu<R>(event: GridContextMenuEvent<R>, items: readonly GridMenuItem[]): void {
    // Also without items: the grid prevents the event in any case, so `GlobalEventService` shows no menu for it.
    void showAppPopupMenu(event.x, event.y, items as MenuItem[]);
}
