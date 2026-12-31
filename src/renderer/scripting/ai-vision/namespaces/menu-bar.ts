import { ui } from "../../../api/ui";
import { createElements } from "ai-vision/dom";
import type { IMenuBar } from "../../../api/types/window";
import type { IAiElementDeclaration, IAiMember, IAiVisionDescriptor } from "ai-vision";

const MENU_BAR_MEMBERS: readonly IAiMember[] = [
    { name: "isOpen", kind: "property", summary: "Whether the Menu Bar is open (its element stays in the DOM while closed)." },
    { name: "folders", kind: "property", summary: "Folder records (id, label, kind, path?): built-in open-tabs, recent-files, tools-editors, script-library, then user folders." },
    { name: "selected", kind: "property", summary: "The selected folder record." },
    { name: "open", kind: "method", signature: "open(folderId?)", summary: "Open and select a folder by its current id (not label or path)." },
    { name: "close", kind: "method", signature: "close()", summary: "Close the Menu Bar." },
];

const MENU_BAR_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "menu-bar", purpose: "The Menu Bar backdrop; it stays in the DOM while closed (visible false), so read `window.menuBar.isOpen` instead of checking presence.", where: "full-window overlay over the page area below the header, when open" },
    { name: "menu-bar-content", purpose: "The sliding Menu Bar panel.", where: "left side of the full-window Menu Bar overlay" },
    { name: "menubar-categories", purpose: "The left column: action row, folder list, Add Folder.", where: "left category column of the full-window Menu Bar overlay" },
    { name: "menubar-toolbar", purpose: "The horizontal Menu Bar action row.", where: "top action row of the left category column" },
    { name: "menubar-open-file", purpose: "Opens the file picker from the Menu Bar.", where: "top action row of the left category column, left end" },
    { name: "menubar-new-window", purpose: "Opens a new Persephone window from the Menu Bar.", where: "top action row of the left category column, after Open File" },
    { name: "menubar-about", purpose: "Opens the About page.", where: "top action row of the left category column, right group, first" },
    { name: "menubar-settings", purpose: "Opens the Settings page.", where: "top action row of the left category column, right end, immediately right of About" },
    { name: "menubar-folders", purpose: "The folder list; selects the right-hand content. A row's data-name is the folder id.", where: "left category column, below the action row and above Add Folder" },
    { name: "menubar-content", purpose: "The right-hand pane for the selected Menu Bar category.", where: "right content pane of the Menu Bar, beside the category column" },
    { name: "menubar-add-folder", purpose: "The region holding Add Folder.", where: "bottom of the left category column, below the folder list" },
    { name: "menubar-add-folder-button", purpose: "Adds a configured folder category to the Menu Bar.", where: "bottom of the left category column, centered in the Add Folder region" },
    { name: "menubar-splitter", purpose: "Resizes the Menu Bar category list and right-hand content pane.", where: "between the left category column and right content pane" },
];

export function describeMenuBar(instance: unknown): IAiVisionDescriptor {
    const menuBar = instance as IMenuBar;
    const elements = createElements(MENU_BAR_ELEMENTS, ui.highlightElement.bind(ui));
    return {
        kind: "MenuBar",
        summary: "The sidebar behind the Persephone glyph: folders, selection, controls.",
        members: [...MENU_BAR_MEMBERS, ...elements.members],
        provide: elements.provide,
        elements: MENU_BAR_ELEMENTS,
        summarize: () => ({
            kind: "MenuBar",
            isOpen: menuBar.isOpen,
            folders: menuBar.folders,
            selected: menuBar.selected,
        }),
    };
}
