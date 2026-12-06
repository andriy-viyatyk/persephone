import { app } from "../../api/app";
import { fs as appFs } from "../../api/fs";
import { fpDirname } from "../../core/utils/file-path";
import { publishedBoards } from "../../api/boards/published-boards";
import { boardInstallRegistry } from "../../api/boards/board-install-registry";
import { boardGitCatalog } from "../../api/boards/board-git-catalog";
import { listBoardUpdates } from "../../api/boards/board-updates";
import { createLinkData } from "../../../shared/link-data";
import { t } from "../../../shared/i18n/t";
import { BoardRoot } from "../../../shared/board/board-root";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement, applyTextAttributes, resolveTextAttributes } from "../../uikit/Text/text-style";
import { IconButtonView } from "../../uikit/IconButton/IconButtonView";
import { DotView } from "../../uikit/Dot/DotView";
import { createIconElement } from "../../uikit/shared/slots";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import { openMenu, type MenuHandle } from "../../uikit/Menu/attach-menu";
import type { MenuItem } from "../../core/events/context-menu";
import { SwitchWidgetView } from "../base/PageToolbarView";
import { PageHistoryButtonsView } from "../base/PageHistoryButtonsView";
import { openBoardInfo } from "../board-info/open-board-info";
import type { BoardEditorModel } from "./BoardEditorModel";
import { getBoardWorkingFolder } from "./model/BoardWorkingFolder";
import { resolveBoardExplorerRoot } from "../../../shared/board/board-explorer-root";
import { BoardToolbarControls } from "./BoardToolbarControls";
import type { ToolbarAction } from "./chrome/board-chrome-protocol";
import "../../uikit/Panel/Panel.css";
import "../../uikit/Text/Text.css";
import "../../uikit/IconButton/IconButton.css";
import "../../uikit/Dot/Dot.css";
import "../../uikit/Menu/Menu.css";
import "./BoardToolbar.css";

export class BoardToolbarView extends VanillaView<{
    model: BoardEditorModel;
    onAction: (event: ToolbarAction) => void;
}> {
    private readonly model: BoardEditorModel;
    private readonly pathPanel = createPanelElement({
        direction: "row", align: "center", flex: true, width: 0, overflow: "hidden",
    });
    private readonly pathText = createTextElement("", { size: "sm", color: "light", truncate: true });
    /** Anchors the update dot over the … button; `relative` is what positions it. */
    private readonly morePanel = createPanelElement({
        position: "relative", direction: "row", align: "center",
    });
    private readonly explorerButton: IconButtonView;
    private readonly moreButton: IconButtonView;
    private readonly historyButtons: PageHistoryButtonsView;
    private readonly switchWidget: SwitchWidgetView;
    private readonly boardControls: BoardToolbarControls;
    private menu: MenuHandle | undefined;
    private dot: DotView | undefined;
    private boardRoot: string | undefined;

    public constructor(props: { model: BoardEditorModel; onAction: (event: ToolbarAction) => void }) {
        super(props, createPanelElement({
            name: "board-toolbar",
            direction: "row",
            align: "center",
            gap: "sm",
            // Board draws its own toolbar instead of the shared EditorToolbarView, so the
            // `background: "dark"` that view applies has to be repeated here or the board
            // toolbar sits one shade lighter than every other editor's.
            background: "dark",
            padding: "xs",
            shrink: false,
        }));
        this.model = props.model;
        this.explorerButton = new IconButtonView({
            name: "board-toolbar-explorer", size: "sm", title: t("board.fileExplorer"),
            icon: createIconElement("nav-panel", { width: 14, height: 14 }),
            onClick: () => this.openExplorer(),
        });
        // Reload / log / properties are recovery and inspection actions: on a board that
        // works they are never needed, and three permanent icons beside the board's OWN
        // controls read as if they belonged to the board. One … button keeps them one
        // click away without competing with what the board put there.
        this.moreButton = new IconButtonView({
            name: "board-toolbar-more", size: "sm", title: t("board.boardActions"),
            icon: createIconElement("more-horiz", { width: 14, height: 14 }),
            onClick: () => this.openBoardMenu(),
        });
        this.historyButtons = new PageHistoryButtonsView({ model: props.model });
        this.switchWidget = new SwitchWidgetView({ model: props.model });
        this.boardControls = new BoardToolbarControls({ model: props.model, onAction: props.onAction });
        this.boardControls.onBreadcrumbVisibilityChange = (visible) => {
            this.pathPanel.style.display = visible ? "none" : "";
        };
    }

    protected onMount(): void {
        this.pathPanel.append(this.pathText);
        this.morePanel.append(this.moreButton.root);
        this.root.append(
            this.explorerButton.root,
            this.historyButtons.root,
            this.boardControls.startRoot,
            this.pathPanel,
            this.boardControls.breadcrumbRoot,
            this.boardControls.root,
            this.morePanel,
            this.switchWidget.root,
        );
        this.child(this.explorerButton).mount();
        this.child(this.historyButtons).mount();
        this.child(this.moreButton).mount();
        this.child(this.switchWidget).mount();
        this.child(this.boardControls).mount();
        this.own(publishedBoards.subscribeCatalog(this.sync));
        this.own(boardInstallRegistry.subscribeInstalled(this.sync));
        this.own(boardGitCatalog.subscribe(this.sync));
        void publishedBoards.load();
        void boardInstallRegistry.load();
        this.bind(this.model.state, (state) => ({
            boardRoot: state.boardRoot,
        }), this.sync);
        this.bind(this.model.chrome.state, (state) => state.toolbarText, this.sync);
        // A board window's own board is the whole app there; File Explorer would open the
        // Persephone sidebar on it, so the locked board page hides the button.
        const page = this.model.page;
        if (page) this.bind(page.state, (state) => state.version, this.sync);
    }

    private openExplorer(): void {
        const page = this.model.page;
        if (!page) return;
        if (page.findExplorer?.() || page.secondaryViewsModel) {
            void page.toggleNavigator();
            return;
        }

        const filePath = this.model.currentFilePath();
        void resolveBoardExplorerRoot({
            workingFolder: getBoardWorkingFolder(this.model).value,
            claimedFolder: this.model.folderPath,
            fileFolder: filePath ? fpDirname(filePath) : undefined,
            boardRoot: this.boardRoot,
        }, async (path) => {
            const stat = await appFs.stat(path);
            return stat.exists && stat.isDirectory;
        }).then((rootPath) => {
            if (rootPath) void page.toggleNavigator(null, undefined, { rootPath });
        });
    }

    protected onUpdate(): void {
        this.sync();
    }

    protected onDispose(): void {
        this.menu?.dispose();
        this.menu = undefined;
        if (this.dot) {
            this.releaseChild(this.dot);
            this.dot = undefined;
        }
    }

    private readonly sync = (): void => {
        const state = this.model.state.get();
        this.boardRoot = state.boardRoot;
        const boardRoot = this.boardRoot;
        this.explorerButton.root.hidden = this.model.page?.isLockedBoardPage === true;
        // The slot is the board's to fill and is EMPTY until it does. It used to fall back to
        // the board root, which spent the toolbar's whole flexible span on a path the user
        // already chose and cannot act on; the path is still one click away under
        // … → Board properties, and on the tab's Copy Board Path. `""` and `undefined` are
        // deliberately the same here, so `setText("")` clears rather than restoring a fallback.
        const slotText = this.model.chrome.state.get().toolbarText ?? "";
        this.pathText.textContent = slotText;
        // An empty inline element has no hover target, so the tooltip only exists when a board
        // has actually put something in the slot — where the path remains its documented title.
        this.pathText.title = slotText ? this.boardRoot ?? "" : "";
        applyTextAttributes(this.pathText, resolveTextAttributes({
            size: "sm", color: "light", truncate: true, hoverUnderline: false,
        }));
        const hasUpdate = !!boardRoot && listBoardUpdates().some((update) =>
            BoardRoot.from(update.root).equals(boardRoot),
        );
        this.moreButton.update({
            name: "board-toolbar-more",
            size: "sm",
            title: hasUpdate ? t("board.boardActionsUpdateAvailable") : t("board.boardActions"),
            icon: createIconElement("more-horiz", { width: 14, height: 14 }),
            onClick: () => this.openBoardMenu(),
        });
        // The dot is the only cue that an update exists now that Properties is one level
        // down, so an update landing while the menu is open must reach the open menu too.
        this.menu?.update({ name: "board-menu", items: this.menuItems(), placement: "bottom-end" });
        if (hasUpdate && !this.dot) {
            this.dot = this.child(new DotView({
                name: "board-toolbar-update-dot", color: "info", size: "xs", bordered: true,
            }));
            this.morePanel.append(this.dot.root);
            this.dot.mount();
        } else if (!hasUpdate && this.dot) {
            this.releaseChild(this.dot);
            this.dot = undefined;
        }
    };

    private menuItems(): MenuItem[] {
        const boardRoot = this.boardRoot;
        const hasUpdate = !!boardRoot && listBoardUpdates().some((update) =>
            BoardRoot.from(update.root).equals(boardRoot),
        );
        // The board's own entries come first; Persephone's recovery actions follow in their own group.
        const boardItems = this.boardControls.boardMenuItems();
        return [
            ...boardItems,
            {
                id: "reload-board",
                label: t("board.reloadBoard"),
                icon: "refresh",
                startGroup: boardItems.length > 0,
                onClick: () => this.model.reloadBoard(),
            },
            { id: "open-board-log", label: t("board.openBoardLog"), icon: "log", onClick: () => void this.openLog() },
            {
                id: "board-properties",
                label: hasUpdate ? t("board.boardPropertiesUpdateAvailable") : t("board.boardProperties"),
                icon: "info",
                startGroup: true,
                onClick: () => void this.openProperties(),
            },
        ];
    }

    private openBoardMenu(): void {
        this.menu?.dispose();
        this.menu = openMenu(this.moreButton.root, {
            name: "board-menu",
            items: this.menuItems(),
            placement: "bottom-end",
            onClose: () => { this.menu = undefined; },
        });
    }

    private async openProperties(): Promise<void> {
        const id = this.model.page?.id;
        const page = id ? app.pages.query.pages.find((candidate) => candidate.id === id) : undefined;
        if (page) await openBoardInfo(page, { boardRoot: this.boardRoot });
    }

    private async openLog(): Promise<void> {
        const logPath = await this.model.getSelectedBoardLogPath();
        if (logPath) await app.events.openRawLink.sendAsync(createLinkData(logPath));
    }

}
