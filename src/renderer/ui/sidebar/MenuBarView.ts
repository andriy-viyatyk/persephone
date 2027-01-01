import { t } from "../../../shared/i18n/t";
import { formatShortcut, keymap } from "../../../shared/keymap";
import { api } from "../../../ipc/renderer/api";
import { pages } from "../../api/pages";
import type { PageModel } from "../../api/pages/PageModel";
import { menuFolders, type MenuFolder } from "../../api/window/menu-folders";
import {
    getMenuBarSourceFolders,
    isBuiltinFolder,
    openTabsId,
    scriptLibraryId,
} from "../../api/window/menu-bar";
import { recent } from "../../api/recent";
import { app } from "../../api/app";
import { settings } from "../../api/settings/settings";
import type { MenuItem } from "../../core/events/context-menu";
import { FileTreeProvider } from "../../content/tree-providers/FileTreeProvider";
import type { TreeProviderViewSavedState } from "../../components/tree-provider/TreeProviderViewModel";
import { createPanelElement, createSpacerElement } from "../../controls/panel-style";
import { ButtonView } from "../../controls/ButtonView";
import { IconButtonView } from "../../controls/IconButtonView";
import { addListMenu, indexAfterDrop } from "../../controls/list-rows";
import { nameElement } from "../../view/name-element";
import { createIconElement, iconElementOf } from "../../view/slots";
import { VanillaView } from "../../view/vanilla-view";
import { addLayer, focusToGiveBack, hasLostFocusToOpener, List, removeLayer, restoreFocus, Splitter, type Drop, type Layer, type ListItem } from "@persephone-ui/core";
import { createFolderRightView, getFolderUiEntry, type MenuBarFolderUiContext, type MenuBarRightViewHandle } from "./menu-bar-folder-ui";
import "./MenuBar.css";

export interface MenuBarProps {
    open?: boolean;
    onClose?: () => void;
    /** The button that toggles the bar. */
    anchor?: () => Element | undefined;
}

interface FolderRow extends ListItem {
    folder: MenuFolder;
}

const canOpenInTab = (folder: MenuFolder): boolean =>
    !isBuiltinFolder(folder) || folder.id === scriptLibraryId;

export class MenuBarView extends VanillaView<MenuBarProps> {
    private readonly content = document.createElement("div");
    private readonly categories = createPanelElement({
        name: "menubar-categories",
        surface: true,
        direction: "column",
        flex: "1 1 40%",
        padding: "xs",
    });
    private readonly toolbar = createPanelElement({
        name: "menubar-toolbar",
        direction: "row",
        align: "center",
        gap: "sm",
        paddingBottom: "sm",
    });
    private readonly addFolderPanel = createPanelElement({
        name: "menubar-add-folder",
        justify: "center",
        paddingTop: "sm",
    });
    private readonly contentPanel = createPanelElement({
        name: "menubar-content",
        surface: true,
        direction: "column",
        flex: "1 1 60%",
    });
    private readonly openFileButton = new IconButtonView({
        name: "menubar-open-file",
        icon: "open-file",
        title: t("shell.openFileCtrlO", { shortcut: formatShortcut(keymap.openFile) }),
        onClick: () => { void this.openFile(); },
    });
    private readonly newWindowButton = new IconButtonView({
        name: "menubar-new-window",
        icon: "new-window",
        title: t("shell.newWindowCtrlShiftN", { shortcut: formatShortcut(keymap.newWindow) }),
        onClick: () => { void this.newWindow(); },
    });
    private readonly aboutButton = new IconButtonView({
        name: "menubar-about",
        icon: "info",
        title: t("shell.about"),
        onClick: () => this.openAbout(),
    });
    private readonly settingsButton = new IconButtonView({
        name: "menubar-settings",
        icon: "settings",
        title: t("shell.settings"),
        onClick: () => this.openSettings(),
    });
    private readonly addFolderButton = new ButtonView({
        name: "menubar-add-folder-button",
        icon: "folder-plus",
        title: t("shell.addAFolderToTheSidebar"),
        size: "small",
        onClick: () => { void menuFolders.addWithDialog(); },
        children: t("shell.addFolder"),
    });
    private readonly folderList: List<FolderRow>;
    private readonly splitter = nameElement(new Splitter({ size: 600, min: 300 }), "splitter", "menubar-splitter");
    private rightView: VanillaView<unknown> | undefined;
    private rightViewKey = "";
    private rightViewHandle: MenuBarRightViewHandle = {};
    private readonly expandStateMap = new Map<string, TreeProviderViewSavedState>();
    private readonly providerMap = new Map<string, FileTreeProvider>();
    private previousOpen: boolean | undefined;
    /** For Escape, tooltips and what is opened from it, the open bar is one of the things that lie above the page. */
    private layer: Layer | undefined;
    /** Had the keyboard when the bar was opened. */
    private pageBefore: PageModel | undefined;

    public constructor(props: MenuBarProps) {
        super(props);
        this.folderList = nameElement(new List<FolderRow>({
            compact: true,
            onChange: (_id, { folder }) => this.setLeftItem(folder),
            onOpenItem: ({ folder }) => this.openFolderOnDoubleClick(folder),
            draggable: ({ folder }) => !isBuiltinFolder(folder),
            canDrop: ({ source, target, place }) =>
                source === this.folderList && target !== undefined && !isBuiltinFolder(target.folder) && place !== "inside",
            onDrop: (drop) => this.moveFolder(drop),
        }), "list", "menubar-folders");
    }

    protected onMount(): void {
        this.root.className = "menu-bar-backdrop";
        this.root.dataset.name = "menu-bar";
        this.content.className = "menu-bar-content";
        this.content.dataset.name = "menu-bar-content";
        this.content.tabIndex = 0;
        this.content.dataset.keepsKeyboard = ""; // see `isFocusInKeyboardPopover`
        this.root.append(this.content, this.splitter.root);
        this.content.append(this.categories, this.contentPanel);
        this.toolbar.append(
            this.openFileButton.root,
            this.newWindowButton.root,
            createSpacerElement(),
            this.aboutButton.root,
            this.settingsButton.root,
        );
        this.addFolderPanel.append(this.addFolderButton.root);
        this.categories.append(this.toolbar, this.folderList.root, this.addFolderPanel);

        this.child(this.openFileButton).mount();
        this.child(this.newWindowButton).mount();
        this.child(this.aboutButton).mount();
        this.child(this.settingsButton).mount();
        this.child(this.addFolderButton).mount();
        this.child(this.folderList).mount();
        this.child(this.splitter).mount();

        this.own(addListMenu(this.folderList, (row) => (row ? this.folderMenu(row.folder) : this.backgroundMenu()), "sidebar-background"));
        this.listen(this.root, "click", () => app.window.menuBar.close());
        this.listen(this.content, "click", (event) => event.stopPropagation());
        this.listen(this.splitter.root, "click", (event) => event.stopPropagation());
        this.listen(this.content, "keydown", (event) => this.onContentKeyDown(event));
        this.bind(menuFolders.state, (state) => state.folders, () => this.refreshFolders());
        this.bind(app.window.menuBar.state, (state) => state.selectedId, () => {
            this.refreshFolders();
            this.updateRightView();
        });
        this.own(() => this.leave());
        this.updateOpenState();
    }

    protected onUpdate(_props: MenuBarProps): void {
        this.updateOpenState();
        this.refreshFolders();
        this.updateRightView();
    }

    private applyRootState(): void {
        this.root.classList.toggle("doDisplay", Boolean(this.props.open));
    }

    private updateOpenState(): void {
        const open = Boolean(this.props.open);
        const changed = open !== this.previousOpen;
        this.previousOpen = open;
        if (changed && !open) {
            // Before the content is hidden.
            this.leave();
        }
        this.applyRootState();
        if (!changed) return;
        this.root.classList.toggle("doDisplay", open);
        if (!open) {
            this.root.classList.remove("open");
            return;
        }
        this.rightViewHandle.buildTree?.();
        // Flush the display change before adding `open`, or the opening transform can be skipped.
        this.root.getBoundingClientRect();
        this.root.classList.add("open");
        this.layer = {
            root: this.content,
            focusBefore: focusToGiveBack(this.props.anchor?.()),
            holds: (target) => this.content.contains(target) || Boolean(this.props.anchor?.()?.contains(target)),
            closeByPress: () => undefined, // a click on the backdrop does it
            close: () => this.props.onClose?.(),
        };
        this.pageBefore = pages.query.focusedPage;
        addLayer(this.layer);
        this.content.focus();
    }

    private leave(): void {
        const { layer, pageBefore } = this;
        if (!layer) return;
        removeLayer(layer);
        this.layer = undefined;
        this.pageBefore = undefined;
        const active = document.activeElement;
        const hadFocus = active === document.body || this.content.contains(active)
            || hasLostFocusToOpener(this.content, this.props.anchor?.());
        if (!hadFocus) return;
        // A page chosen in the open bar did not take the keyboard from it. The one before may still be seen beside it.
        if (pages.query.focusedPage === pageBefore) restoreFocus(layer.focusBefore ?? null);
        // Nobody has it when that place is hidden now: a page was shown just before the bar.
        const isNowhere = document.activeElement === document.body || this.content.contains(document.activeElement);
        if (pages.query.focusedPage !== pageBefore || isNowhere) pages.focusPageInFront();
    }

    private refreshFolders(): void {
        this.folderList.update({
            items: getMenuBarSourceFolders().map((folder) => this.folderRow(folder)),
            value: this.selectedFolderId,
        });
    }

    private get selectedFolderId(): string { return app.window.menuBar.selected.id; }

    private folderRow(folder: MenuFolder): FolderRow {
        const { icon, label, tooltip } = getFolderUiEntry(folder).row(folder);
        return {
            value: folder.id ?? "",
            name: folder.id,
            label,
            icon: iconElementOf(icon),
            tooltip,
            trailing: folder.id === this.selectedFolderId ? this.selectedArrow(folder) : undefined,
            folder,
        };
    }

    /** Points to what the bar shows beside the list. For a folder it is a button that opens it in a tab. */
    private selectedArrow(folder: MenuFolder): Element {
        const arrow = createIconElement("arrow-right");
        if (!canOpenInTab(folder)) return arrow;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pk-icon-button";
        button.dataset.name = "menubar-folder-open-in-tab";
        button.title = t("shell.openFolderInNewTab");
        button.setAttribute("aria-label", button.title);
        button.append(arrow);
        button.addEventListener("click", () => this.openFolderInTab(folder));
        return button;
    }

    private folderMenu(folder: MenuFolder): MenuItem[] {
        this.setLeftItem(folder);
        return this.getMenuFolderContextMenu(folder);
    }

    private moveFolder({ item, target, place }: Drop<FolderRow>): void {
        const { folders } = menuFolders.state.get();
        const indexOf = (row: FolderRow | undefined): number => folders.findIndex((folder) => folder.id === row?.value);
        const from = indexOf(item);
        const at = indexOf(target);
        if (from < 0 || at < 0) return;
        const movedId = folders[from].id;
        const replacedId = folders[indexAfterDrop(from, at, place)].id;
        if (movedId && replacedId && movedId !== replacedId) menuFolders.move(movedId, replacedId);
    }

    private setLeftItem(folder: MenuFolder): void {
        const nextId = folder.id ?? "";
        if (nextId === this.selectedFolderId) return;
        app.window.menuBar.open(nextId);
    }

    private async clearRecentFiles(): Promise<void> {
        await recent.clear();
        await this.rightViewHandle.reloadRecent?.();
    }

    private getMenuFolderContextMenu(folder: MenuFolder) {
        return getFolderUiEntry(folder).menu(this.folderUiContext(), folder);
    }

    /** Double-click on a saved-folder row. Only folders that can open in a tab react. */
    private openFolderOnDoubleClick(folder: MenuFolder): void {
        if (!canOpenInTab(folder)) return;
        this.openFolderInTab(folder);
    }

    private openFolderInTab(folder: MenuFolder): void {
        const folderPath = folder.id === scriptLibraryId
            ? settings.get("script-library.path")
            : folder.path;
        this.openFolderPathInTab(folderPath);
    }

    /**
     * Open a folder as an empty page with the Explorer nav panel rooted at it. Shared by the
     * saved-folder list and by a folder double-clicked in the right-hand file tree, so both
     * gestures land on exactly one behaviour.
     */
    private openFolderPathInTab(folderPath: string | undefined): void {
        if (!folderPath) return;
        void pages.lifecycle.addEmptyPageWithNavPanel(folderPath);
        this.props.onClose?.();
    }

    private backgroundMenu(): MenuItem[] {
        return [{
            label: t("shell.addFolder"),
            icon: createIconElement("folder-plus"),
            onClick: () => { void menuFolders.addWithDialog(); },
        }];
    }

    private updateRightView(): void {
        const key = this.selectedFolderId;
        if (this.rightView && this.rightViewKey === key) {
            const folder = menuFolders.find(key) ?? getMenuBarSourceFolders().find((item) => item.id === key) ?? { id: key, name: "" };
            (this.rightView as VanillaView<object>).update(getFolderUiEntry(folder).props(this.folderUiContext(), this.rightViewKey));
            return;
        }
        this.rightViewHandle = {};
        this.rightView?.dispose();
        this.rightView?.root.remove();
        this.rightView = undefined;
        this.rightViewKey = key;
        const folder = menuFolders.find(key) ?? getMenuBarSourceFolders().find((item) => item.id === key) ?? { id: key, name: "" };
        const entry = getFolderUiEntry(folder);
        const view = createFolderRightView(entry, this.folderUiContext(), key);
        if (!view) return;
        this.rightView = view;
        this.contentPanel.append(view.root);
        this.child(view).mount();
        this.rightViewHandle = entry.capture(view);
    }

    private folderUiContext(): MenuBarFolderUiContext {
        return {
            onClose: this.props.onClose,
            open: this.props.open,
            expandStateMap: this.expandStateMap,
            getProvider: (folderId, folderPath) => this.getProvider(folderId, folderPath),
            openFolderInTab: (folder) => this.openFolderInTab(folder),
            openFolderPathInTab: (folderPath) => this.openFolderPathInTab(folderPath),
            clearRecentFiles: () => this.clearRecentFiles(),
            takeKeyboard: () => this.takeKeyboard(),
        };
    }

    /** The focused control of a right view can vanish (the setup pane after linking): the open bar keeps the keyboard. */
    private takeKeyboard(): void {
        if (this.props.open && document.activeElement === document.body) this.content.focus();
    }

    private getProvider(folderId: string, folderPath: string): FileTreeProvider {
        let provider = this.providerMap.get(folderId);
        if (!provider || provider.sourceUrl !== folderPath) {
            provider = new FileTreeProvider(folderPath);
            this.providerMap.set(folderId, provider);
        }
        return provider;
    }

    private async openFile(): Promise<void> {
        this.props.onClose?.();
        pages.openFileWithDialog();
    }

    private async newWindow(): Promise<void> {
        this.props.onClose?.();
        api.openNewWindow();
    }

    private openSettings(): void {
        pages.standalonePages.show("settings-page").then((): undefined => undefined);
        this.props.onClose?.();
    }

    private openAbout(): void {
        this.props.onClose?.();
        pages.standalonePages.show("about-page").then((): undefined => undefined);
    }

    private onContentKeyDown(event: KeyboardEvent): void {
        if (event.ctrlKey && event.code === "KeyF" && this.selectedFolderId !== openTabsId) {
            event.preventDefault();
            this.rightViewHandle.showSearch?.();
        }
    }
}
