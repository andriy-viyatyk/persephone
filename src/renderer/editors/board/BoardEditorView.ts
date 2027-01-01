import type { EditorModelInstance as EditorModel } from "../base/EditorModel";
import { createPanelElement } from "../../controls/panel-style";
import { createTextElement } from "../../controls/text-style";
import { createIconElement } from "../../view/slots";
import { VanillaView } from "../../view/vanilla-view";
import { SubtreeSwap } from "../../view/subtree-swap";
import { BoardEditorModel } from "./BoardEditorModel";
import { UntrustedBoardView } from "./UntrustedBoardView";
import { BoardNotFoundView } from "./BoardNotFoundView";
import { DisabledBoardView } from "./DisabledBoardView";
import { PageToolbarView } from "../base/PageToolbarView";
import { boardDisplayText, boardMetadataKeys } from "../../api/boards/board-display-text";
import { fpBasename } from "../../core/utils/file-path";
import { BoardWebview } from "./BoardWebview";
import { boardRegistry } from "../../api/boards/board-registry";
import { requestBoardTrust } from "../../api/boards/request-board-trust";
import { BoardToolbarView } from "./BoardToolbar";
import { ScriptPanelView } from "../base/script-panel/ScriptPanelView";
import { EditorStatusBarView } from "../base/EditorStatusBarView";
import type { TextFileModel } from "../content-host/TextFileModel";
import { spacing } from "../../theme/tokens";
import { BoardStatusBarItems } from "./BoardStatusBarItems";
import { t } from "../../../shared/i18n/t";
import { appWindow } from "../../api/window/window";
import { BoardRoot } from "../../../shared/board/board-root";
import { TextPageKeymap } from "../base/TextPageKeymap";
import { reportBoardStartFailure } from "./report-board-start-failure";

interface BoardEditorViewProps {
    model: EditorModel;
}

interface ContentErrorProps {
    message: string;
}

class ContentErrorView extends VanillaView<ContentErrorProps> {
    private readonly messageElement: HTMLSpanElement;

    public constructor(props: ContentErrorProps) {
        const messageElement = createTextElement("", { color: "light", align: "center" });
        super(props, createPanelElement({
            direction: "column",
            flex: true,
            align: "center",
            justify: "center",
            gap: "md",
            padding: "xl",
        }, [
            createIconElement("warning", { width: 32, height: 32 }),
            createTextElement(t("board.contentUnavailable"), { size: "lg" }),
            messageElement,
        ]));
        this.messageElement = messageElement;
    }

    protected onMount(): void {
        this.updateMessage();
    }

    protected onUpdate(): void {
        this.updateMessage();
    }

    private updateMessage(): void {
        this.messageElement.textContent = this.props.message;
    }
}

type PlaceholderBody = BoardNotFoundView | UntrustedBoardView | DisabledBoardView | ContentErrorView;

/** A page without a running board: the page toolbar (history, editor switch) over the reason. */
class BoardPlaceholderView extends VanillaView<{ model: BoardEditorModel }> {
    public constructor(model: BoardEditorModel, public readonly body: PlaceholderBody) {
        super({ model }, createPanelElement({ name: "board-placeholder", direction: "column", flex: true, width: "100%" }));
    }

    protected onMount(): void {
        const toolbar = this.child(new PageToolbarView({ model: this.props.model, name: "board-placeholder-toolbar", borderBottom: true }));
        this.child(this.body);
        this.root.append(toolbar.root, this.body.root);
        toolbar.mount();
        this.body.mount();
    }
}

interface BoardHostViewProps {
    model: BoardEditorModel;
    boardRoot: string;
    onOwnPanels: (ownPanels: boolean) => void;
}

/** A board's panels lie on the ground of the page, so what Persephone adds around them are panels too. */
function setBoardGround(element: HTMLElement, ownPanels: boolean): void {
    if (ownPanels) element.dataset.pageGround = "board";
    else delete element.dataset.pageGround;
}

class BoardHostView extends VanillaView<BoardHostViewProps> {
    private readonly model: BoardEditorModel;
    private readonly toolbar: BoardToolbarView;
    private readonly webview: BoardWebview;
    private readonly host: TextFileModel | null;
    private readonly statusItems: BoardStatusBarItems;
    private readonly keymap: TextPageKeymap;
    private scriptPanel: ScriptPanelView | undefined;
    private footer: EditorStatusBarView | undefined;
    private statusElement: HTMLSpanElement | undefined;
    /** Stays true in the frame of a page: a board that empties its status for a moment must not change its height.
     *  As a panel of its own the footer is there only while it says something. */
    private usesFooter = false;

    public constructor(props: BoardHostViewProps) {
        super(props, createPanelElement({
            name: "board-host",
            direction: "column",
            flex: true,
            width: "100%",
        }));
        this.model = props.model;
        this.host = props.model.contentHost;
        this.keymap = new TextPageKeymap(props.model, true);
        this.statusItems = new BoardStatusBarItems({
            model: props.model,
            onAction: (event, generation) => this.webview.sendStatusBarAction(event, generation),
            onChange: () => this.footer?.update(this.footerProps(
                this.model.chrome.state.get().statusText ? this.statusElement ?? null : null,
            )),
        });
        this.webview = new BoardWebview({
            model: props.model,
            boardRoot: props.boardRoot,
            onOwnPanels: (ownPanels) => {
                setBoardGround(this.root, ownPanels);
                this.props.onOwnPanels(ownPanels);
            },
        });
        this.toolbar = new BoardToolbarView({
            model: props.model,
            onAction: (event) => this.webview.sendToolbarControl(event),
        });
    }

    protected onMount(): void {
        this.listen(this.root, "keydown", this.keymap.handleKeyDown);
        const toolbar = this.child(this.toolbar);
        const webviewWrap = createPanelElement({
            name: "board-webview-wrap",
            direction: "column",
            flex: true,
            width: "100%",
            height: 0,
        }, [this.child(this.webview).root]);
        this.root.append(toolbar.root, webviewWrap);
        toolbar.mount();
        void this.preflightWebview();

        if (this.host?.script) {
            this.scriptPanel = this.child(new ScriptPanelView({ model: this.host }));
            this.root.append(this.scriptPanel.root);
            this.scriptPanel.mount();
        }
        // Content-host and stream-host boards alike: the footer carries the pipe status and
        // the board's status text; a content host adds its script toggle and encoding.
        this.statusElement = createTextElement("", { color: "light", size: "md" });
        this.statusElement.style.padding = `0 ${spacing.sm}px`;
        this.child(this.statusItems);
        this.statusItems.mount();
        this.footer = this.child(new EditorStatusBarView(this.footerProps(null)));
        this.root.append(this.footer.root);
        this.footer.mount();
        this.bind(this.model.chrome.state, (state) => state.statusText, this.updateStatus);
        this.model.setChromeViewsAvailable(true);
    }

    private async preflightWebview(): Promise<void> {
        try {
            const permitted = await requestBoardTrust(this.props.boardRoot, () => !this.isDisposed);
            if (permitted && !this.isDisposed) this.webview.mount();
        } catch (error: unknown) {
            if (!this.isDisposed) reportBoardStartFailure(this.model, this.props.boardRoot, error);
        }
    }

    protected onDispose(): void {
        this.model.setChromeViewsAvailable(false);
    }

    private readonly updateStatus = (statusText: string | undefined): void => {
        if (!this.footer || !this.statusElement) return;
        this.statusElement.textContent = statusText ?? "";
        this.footer.update(this.footerProps(statusText ? this.statusElement : null));
    };

    private footerProps(contributions: HTMLElement | null) {
        const hasVisibleStatus = contributions !== null || this.statusItems.hasStartItems || this.statusItems.hasEndItems;
        this.usesFooter = hasVisibleStatus || (this.root.dataset.pageGround === undefined
            && (this.usesFooter || Boolean(this.model.chrome.state.get().status?.items.length)));
        return {
            hideWhenEmpty: !this.host && !this.usesFooter,
            name: this.host ? "text-chrome-footer" : "board-status-bar",
            model: this.model,
            host: this.host,
            contributions,
            startContributions: this.statusItems.hasStartItems ? this.statusItems.root : undefined,
            endContributions: this.statusItems.hasEndItems ? this.statusItems.endRoot : undefined,
        };
    }
}

type BranchView = BoardPlaceholderView | BoardHostView;

/** Native four-way board editor host. Branch identity owns the board iframe lifetime. */
export class BoardEditorView extends VanillaView<BoardEditorViewProps> {
    private readonly model: BoardEditorModel;
    private readonly swap: SubtreeSwap<string>;
    private activeBranch: BranchView | undefined;
    private activeBranchKey: string | undefined;
    private trustPromptRoot: string | undefined;

    public constructor(props: BoardEditorViewProps) {
        if (!(props.model instanceof BoardEditorModel)) {
            throw new Error("BoardEditorView requires a BoardEditorModel.");
        }
        super(props, createPanelElement({ direction: "column", flex: true }));
        this.model = props.model;
        this.swap = new SubtreeSwap(this.root);
        this.own(() => this.swap.dispose());
    }

    protected onMount(): void {
        this.bind(this.model.state, (state) => ({
            boardRoot: state.boardRoot,
            selectedBoard: state.selectedBoard,
            reloadToken: state.reloadToken,
            contentHostError: state.contentHostError,
        }), this.syncBranch);
        this.own(boardRegistry.subscribeMembership(this.syncBranch));
    }

    protected onUpdate(): void {
        this.syncBranch();
    }

    protected onDispose(): void {
        this.activeBranch = undefined;
        this.activeBranchKey = undefined;
    }

    private readonly syncBranch = (): void => {
        const state = this.model.state.get();
        const selectedRoot = state.selectedBoard ? state.boardRoot : undefined;
        const key = !state.selectedBoard || !selectedRoot
            ? "not-found"
            : boardRegistry.isDisabledBundled(selectedRoot)
                ? "disabled"
                : !boardRegistry.isPermitted(selectedRoot)
                    ? "untrusted"
                    : state.contentHostError
                        ? "content-error"
                        : `${selectedRoot}__${state.reloadToken}`;

        if (this.activeBranchKey === key && this.activeBranch) {
            this.updateActiveBranch(selectedRoot, state.contentHostError);
            if (key === "untrusted" && selectedRoot) this.requestBoardModeTrust(selectedRoot);
            return;
        }

        const previous = this.activeBranch;
        this.activeBranch = undefined;
        this.activeBranchKey = key;
        try {
            this.swap.set(key, () => {
                const branch = this.createBranch(key, selectedRoot, state.contentHostError);
                this.activeBranch = branch;
                return branch;
            });
            if (!this.activeBranch) return;
            this.activeBranch.mount();
            if (key === "untrusted" && selectedRoot) this.requestBoardModeTrust(selectedRoot);
        } catch (mountError) {
            this.activeBranch = undefined;
            this.activeBranchKey = undefined;
            try {
                this.swap.clear();
            } catch {
                // Preserve the original branch mount failure.
            }
            throw mountError;
        }
        // `SubtreeSwap` has already disposed and detached the previous branch.
        // Keep this reference only to make the ordering explicit to readers.
        void previous;
    };

    private createBranch(
        key: string,
        selectedRoot: string | undefined,
        contentHostError: string | undefined,
    ): BranchView {
        const state = this.model.state.get();
        if (key === "not-found") {
            return this.placeholder(new BoardNotFoundView({ path: state.boardRoot ?? "" }));
        }
        if (key === "disabled") {
            if (!selectedRoot) throw new Error("A disabled board branch requires a board root.");
            return this.placeholder(new DisabledBoardView(this.disabledProps(selectedRoot)));
        }
        if (key === "untrusted") {
            if (!selectedRoot) throw new Error("An untrusted board branch requires a board root.");
            return this.placeholder(new UntrustedBoardView({
                path: selectedRoot,
                onTrust: () => this.trustBoard(selectedRoot),
            }));
        }
        if (key === "content-error") {
            if (!contentHostError) throw new Error("A content-error branch requires an error message.");
            return this.placeholder(new ContentErrorView({ message: contentHostError }));
        }
        if (!selectedRoot) throw new Error("A board host branch requires a board root.");
        const host = new BoardHostView({ model: this.model, boardRoot: selectedRoot, onOwnPanels: this.syncOwnPanels });
        // A reloaded board keeps its look until its manifest is read again.
        setBoardGround(host.root, this.root.dataset.pageGround !== undefined);
        return host;
    }

    private readonly syncOwnPanels = (ownPanels: boolean): void => setBoardGround(this.root, ownPanels);

    private placeholder(body: PlaceholderBody): BoardPlaceholderView {
        this.syncOwnPanels(false);
        return new BoardPlaceholderView(this.model, body);
    }

    private disabledProps(root: string) {
        return { name: this.boardName(root), onEnable: () => this.enableBoard(root) };
    }

    private boardName(root: string): string {
        const bundled = boardRegistry.bundled().find((board) => BoardRoot.from(board.root).equals(root));
        const name = bundled?.manifest.name?.trim() || fpBasename(root);
        return boardDisplayText(root, boardMetadataKeys.name, name);
    }

    private enableBoard(root: string): void {
        const id = boardRegistry.bundledId(root);
        if (id) boardRegistry.setBundledDisabled(id, false);
    }

    private updateActiveBranch(selectedRoot: string | undefined, contentHostError: string | undefined): void {
        const branch = this.activeBranch;
        if (!branch) return;
        const state = this.model.state.get();
        const body = branch instanceof BoardPlaceholderView ? branch.body : branch;
        if (this.activeBranchKey === "not-found" && body instanceof BoardNotFoundView) {
            body.update({ path: state.boardRoot ?? "" });
            return;
        }
        if (this.activeBranchKey === "disabled" && body instanceof DisabledBoardView && selectedRoot) {
            body.update(this.disabledProps(selectedRoot));
            return;
        }
        if (this.activeBranchKey === "untrusted" && body instanceof UntrustedBoardView && selectedRoot) {
            body.update({ path: selectedRoot, onTrust: () => this.trustBoard(selectedRoot) });
            return;
        }
        if (this.activeBranchKey === "content-error" && body instanceof ContentErrorView && contentHostError) {
            body.update({ message: contentHostError });
            return;
        }
        if (branch instanceof BoardHostView && selectedRoot) {
            branch.update({ model: this.model, boardRoot: selectedRoot, onOwnPanels: this.syncOwnPanels });
        }
    }

    private async trustBoard(boardRoot: string): Promise<void> {
        await requestBoardTrust(boardRoot);
    }

    private requestBoardModeTrust(boardRoot: string): void {
        // Only the board this window was launched for: declining closes the whole window,
        // so another untrusted board opened inside it keeps the ordinary Trust button.
        if (!appWindow.isBoardMode || !appWindow.boardRoot) return;
        const identity = BoardRoot.from(boardRoot).key;
        if (identity !== BoardRoot.from(appWindow.boardRoot).key) return;
        if (this.trustPromptRoot === identity) return;
        this.trustPromptRoot = identity;
        void requestBoardTrust(boardRoot).then((trusted) => {
            if (!trusted && !this.isDisposed) appWindow.close();
        });
    }
}
