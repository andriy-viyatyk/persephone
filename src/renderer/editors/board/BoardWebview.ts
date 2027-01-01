import color from "../../theme/color";
import { pages } from "../../api/pages";
import { CapabilityError } from "../../api/capability-error";
import { isPageAutoFocusBlocked } from "../../api/dialogs/dialogs-state";
import { isDrawnBehind } from "../../core/utils/offstage";
import { createPanelElement } from "../../controls/panel-style";
import { VanillaView } from "../../view/vanilla-view";
import type { BoardEditorModel } from "./BoardEditorModel";
import type { ToolbarAction } from "./chrome/board-chrome-protocol";
import { ensureBoardThemeSubscription } from "./board-theme";
import { BoardFrameSession } from "./frame/BoardFrameSession";
import { BoardFrameEndpoint } from "./frame/BoardFrameEndpoint";
import { BoardFrameComposition } from "./frame/board-frame-composition";
import { RETIRE_MESSAGES } from "./frame/board-frame-retire-messages";
import { reportBoardStartFailure } from "./report-board-start-failure";

export interface BoardWebviewProps {
    model: BoardEditorModel;
    boardRoot: string;
    entry?: string;
    view?: string;
    isMain?: boolean;
    /** Told before the frame is created whether the board draws its own panels on the ground of the page. */
    onOwnPanels?: (ownPanels: boolean) => void;
}


/** Hosts a cross-origin board iframe without granting it Node integration. */
export class BoardWebview extends VanillaView<BoardWebviewProps> {
    private session: BoardFrameSession | undefined;
    private composition: BoardFrameComposition | undefined;
    private ownPanels = false;

    constructor(props: BoardWebviewProps) {
        super(props, createPanelElement({
            direction: "column",
            flex: true,
            width: "100%",
            height: 0,
            background: "default",
        }));
    }

    protected onMount(): void {
        const isMain = this.props.isMain ?? true;
        this.session = new BoardFrameSession({
            model: this.props.model,
            boardRoot: this.props.boardRoot,
            entry: this.props.entry ?? "index.html",
            view: this.props.view ?? "main",
            isMain,
            pageVisible: () => this.getPageVisibility(),
            mountFrame: (frame, generation) => this.mountFrame(frame, generation),
            onOwnPanels: (ownPanels) => {
                this.ownPanels = ownPanels;
                this.props.onOwnPanels?.(ownPanels);
            },
        });
        const endpoint = new BoardFrameEndpoint(this.session, {
            retireError: (method, reason) => {
                if (method === "save" || method === "content.flush") return new Error(RETIRE_MESSAGES[reason].save);
                if (method === "aiVision.request") return new Error(RETIRE_MESSAGES[reason].aiVision);
                const [code, text] = RETIRE_MESSAGES[reason].capability;
                return new CapabilityError(code, text);
            },
        });
        this.composition = new BoardFrameComposition(this.session, endpoint, {
            model: this.props.model, boardRoot: this.props.boardRoot, isMain,
            focusFrame: () => this.focusFrame(), getPageVisibility: () => this.getPageVisibility(),
        });
        ensureBoardThemeSubscription();
        void this.composition.start().catch((error: unknown) => {
            if (this.session?.isAlive) reportBoardStartFailure(this.props.model, this.props.boardRoot, error);
        });
    }

    protected onDispose(): void {
        void this.session?.retire("dispose");
        this.composition?.dispose();
    }

    private mountFrame(frame: HTMLIFrameElement, generation: number): void {
        frame.style.flex = "1";
        frame.style.width = "100%";
        frame.style.border = "none";
        frame.style.backgroundColor = this.ownPanels ? color.background.dark : color.background.default;
        this.composition?.mountFrame(frame, generation);
        this.root.append(frame);
    }

    private getPageVisibility(): boolean {
        const pageId = this.props.model.page?.id;
        return pageId ? pages.query.isPageVisible(pageId) : false;
    }

    private focusFrame(): void {
        const frame = this.session?.frame;
        // A frame that loads in a page drawn behind must not take the user's focus.
        if (!frame || isDrawnBehind(frame) || isPageAutoFocusBlocked()) return;
        frame.contentWindow?.focus();
    }

    public sendToolbarControl(event: ToolbarAction): void {
        this.composition?.sendToolbarControl(event);

    }
    public sendStatusBarAction(event: { id: string }, generation: number): void {
        this.composition?.sendStatusBarAction(event, generation);

    }
}
