import type { MenuItem } from "../../../core/events/context-menu";
import type { IAiChild, IAiVisionDescriptor, IAiVisible } from "ai-vision";
import {
    activateAppPopupMenuItem,
    closeAppPopupMenu,
    getVisibleAppPopupMenu,
} from "../../../api/dialogs/showPopupMenu";

export interface MenuItemInfo {
    readonly id?: string;
    readonly label: string;
    readonly displayedLabel: string;
    readonly enabled: boolean;
    readonly checked: boolean;
    readonly hasSubmenu: boolean;
    readonly indexPath: readonly number[];
}

const POPUP_MENU_MEMBERS: IAiVisionDescriptor["members"] = [
    { name: "items", kind: "property", summary: "Visible items in order, submenu entries included (qualified label \"Parent > Child\")." },
    { name: "click", kind: "method", signature: "click(idOrLabel)", summary: "Activate an enabled leaf by exact id, else by unique displayed or qualified label." },
    { name: "close", kind: "method", signature: "close()", summary: "Dismiss the menu." },
];

const POPUP_MENU_DESCRIPTOR: IAiVisionDescriptor = {
    kind: "PopupMenu",
    summary: "The open application popup menu.",
    members: POPUP_MENU_MEMBERS,
};

const MENUS_MEMBERS: IAiVisionDescriptor["members"] = [
    { name: "count", kind: "property", summary: "1 while an application popup menu is open, else 0." },
];

const MENUS_DESCRIPTOR: IAiVisionDescriptor = {
    kind: "Menus",
    summary: "The open application popup menu as menus[0]; the dropdowns of controls are not here — reach them through window.screen.",
    help: "Read menus[0].items, then menus[0].click(idOrLabel): a unique exact id first, else a unique displayed or qualified (\"Parent > Child\") label; menus[0].close() dismisses the menu. A menu of the user's private page shows no items; close() works.",
    members: MENUS_MEMBERS,
};

function popupItems(): MenuItem[] | undefined {
    return getVisibleAppPopupMenu()?.model.state.get().items;
}

function snapshotVisibleItems(
    items: readonly MenuItem[],
    parentLabel = "",
    parentEnabled = true,
    parentPath: readonly number[] = [],
): MenuItemInfo[] {
    const snapshot: MenuItemInfo[] = [];
    items.forEach((item, index) => {
        if (item.invisible) return;

        const label = parentLabel ? `${parentLabel} > ${item.label}` : item.label;
        const indexPath = [...parentPath, index];
        const hasSubmenu = Boolean(item.items?.length);
        const enabled = parentEnabled && !item.disabled;
        snapshot.push({
            id: item.id,
            label,
            displayedLabel: item.label,
            enabled,
            checked: Boolean(item.selected && !hasSubmenu),
            hasSubmenu,
            indexPath,
        });
        if (item.items?.length) {
            snapshot.push(...snapshotVisibleItems(item.items, label, enabled, indexPath));
        }
    });
    return snapshot;
}

function itemAtPath(items: readonly MenuItem[], indexPath: readonly number[]): MenuItem | undefined {
    let currentItems = items;
    let item: MenuItem | undefined;
    for (const index of indexPath) {
        item = currentItems[index];
        if (!item) return undefined;
        currentItems = item.items ?? [];
    }
    return item;
}

function resolveItem(items: readonly MenuItem[], label: string): MenuItemInfo {
    const snapshot = snapshotVisibleItems(items);
    const idMatches = snapshot.filter((item) => item.id === label);
    if (idMatches.length > 1) throw new Error(`Popup menu id ${JSON.stringify(label)} is duplicated.`);
    const matches = idMatches.length ? idMatches : snapshot.filter((item) => item.label === label || item.displayedLabel === label);
    if (matches.length === 0) {
        throw new Error(`Unknown popup menu item ${JSON.stringify(label)}.`);
    }
    if (matches.length > 1) {
        throw new Error(`Popup menu label ${JSON.stringify(label)} is ambiguous.`);
    }

    const match = matches[0];
    if (match.hasSubmenu) {
        throw new Error(`Popup menu item ${JSON.stringify(label)} opens a submenu; choose a descendant.`);
    }
    if (!match.enabled) {
        throw new Error(`Popup menu item ${JSON.stringify(label)} is disabled.`);
    }
    return match;
}

function effectiveEnabled(items: readonly MenuItem[], indexPath: readonly number[]): boolean {
    let currentItems = items;
    let enabled = true;
    for (const index of indexPath) {
        const item = currentItems[index];
        if (!item) return false;
        enabled = enabled && !item.disabled && !item.invisible;
        currentItems = item.items ?? [];
    }
    return enabled;
}

const PRIVATE_MENU_TEXT = "This menu belongs to a private page of the user; its items are hidden from agents. menus[0].close() dismisses it.";

/** A live, read-only adapter for the current application popup menu. */
export class PopupMenuAdapter implements IAiVisible {
    constructor(private readonly hidePrivate = true) {}

    /** The open menu is one of a private page of the user. */
    get isHidden(): boolean {
        return this.hidePrivate && getVisibleAppPopupMenu()?.hiddenFromAgents === true;
    }

    get items(): readonly MenuItemInfo[] {
        const items = this.isHidden ? undefined : popupItems();
        return items ? snapshotVisibleItems(items) : [];
    }

    async click(label: string): Promise<undefined> {
        const popup = getVisibleAppPopupMenu();
        if (!popup) throw new Error("No application popup menu is open.");
        if (this.isHidden) throw new Error(PRIVATE_MENU_TEXT);

        const items = popup.model.state.get().items as MenuItem[];
        const match = resolveItem(items, label);
        const currentItem = itemAtPath(items, match.indexPath);
        if (!currentItem || currentItem.invisible || !effectiveEnabled(items, match.indexPath)) {
            throw new Error(`Popup menu item ${JSON.stringify(label)} is no longer available.`);
        }
        await activateAppPopupMenuItem(popup, currentItem, match.indexPath, label);
        return undefined;
    }

    async close(): Promise<undefined> {
        await closeAppPopupMenu();
        return undefined;
    }

    get aiVision(): IAiVisionDescriptor {
        return POPUP_MENU_DESCRIPTOR;
    }
}

/** A live indexed root for the renderer-owned application popup menu. */
export class MenusNode implements IAiVisible {
    private readonly popupMenu: PopupMenuAdapter;

    constructor(hidePrivate = true) {
        this.popupMenu = new PopupMenuAdapter(hidePrivate);
    }

    get count(): number {
        return getVisibleAppPopupMenu() ? 1 : 0;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            ...MENUS_DESCRIPTOR,
            children: () => this.children(),
            index: (key) => this.index(key),
        };
    }

    children(): readonly IAiChild[] {
        return getVisibleAppPopupMenu()
            ? [{ segment: "[0]", kind: this.popupMenu.aiVision.kind, summary: this.popupMenu.aiVision.summary }]
            : [];
    }

    index(key: string | number): PopupMenuAdapter | undefined {
        const index = typeof key === "number" ? key : Number(key);
        if (!Number.isInteger(index) || index < 0 || index !== 0) return undefined;
        return getVisibleAppPopupMenu() ? this.popupMenu : undefined;
    }
}
