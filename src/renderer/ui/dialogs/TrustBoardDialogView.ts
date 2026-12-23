import { TDialogModel } from "../../core/state/model";
import { DialogFrameView, type DialogFrameButton } from "../../uikit/Dialog/DialogFrameView";
import { createPanelElement } from "../../uikit/Panel/panel-style";
import { createTextElement } from "../../uikit/Text/text-style";
import { VanillaView } from "../../uikit/shared/vanilla-view";
import type { DialogViewProps } from "../../api/dialogs/dialog-view-registry";
import type { TrustBoardDialogProps, TrustBoardDialogResult } from "../../api/dialogs/TrustBoardDialog";
import {
    legacyBoardDeprecationWarningForUi,
} from "../../api/boards/board-permission-copy";
import { createBoardPermissionChangeList, createBoardPermissionList, createBoardServiceUsesPermissionList } from "../../editors/board/board-permission-list";
import { t } from "../../../shared/i18n/t";
import { BoardGrant } from "../../../shared/board/board-grant";

type TrustBoardDialogModel = TDialogModel<TrustBoardDialogProps, TrustBoardDialogResult>;

/** One dialog, two modes: "Trust this board?" for a new board (Cancel / Trust Board), and
 *  "Board permissions changed" for a trusted board whose manifest widened its permissions
 *  (Unregister board / Accept; closing it removes the board from its page). */
export class TrustBoardDialogView extends VanillaView<DialogViewProps> {
    private readonly model: TrustBoardDialogModel;
    private readonly frame: DialogFrameView;
    private readonly boardPathElement: HTMLSpanElement;

    public constructor(props: DialogViewProps) {
        const model = props.model as TrustBoardDialogModel;
        const state = model.state.get();
        const change = state.change;
        const boardPathElement = createTextElement(state.boardPath, { color: "light" });
        const sourceElement = state.source
            ? createTextElement(t("board.trustBoardSource", { source: state.source.displayName, url: state.source.url, branch: state.source.branch }), { color: "light" })
            : undefined;
        const serviceUsesPermissionList = change
            ? createBoardServiceUsesPermissionList(change.proposedUses.length ? change.proposedUses : change.grantedUses)
            : createBoardServiceUsesPermissionList(state.uses);

        const remembered = change?.remembered;
        let rememberedElement: HTMLSpanElement | undefined;
        if (remembered) {
            const paths = [...remembered.folderGrants, ...remembered.fileGrants];
            rememberedElement = createTextElement(t("board.permissionChangeRememberedKept", { count: paths.length }));
            rememberedElement.dataset.name = "board-permission-change-remembered";
            rememberedElement.title = paths.join("\n");
        }

        const body = change
            ? [
                createTextElement(t("board.permissionChangeMessage", { boardName: state.boardName })),
                createTextElement(t("dialogs.trustReviewHint"), { color: "warning" }),
                boardPathElement,
                ...(sourceElement ? [sourceElement] : []),
                createBoardPermissionChangeList(BoardGrant.from(change.granted), change.proposed),
                ...(serviceUsesPermissionList ? [serviceUsesPermissionList] : []),
                ...(change.useChanges.length ? [createTextElement(t("board.serviceUseChanges", { changes: change.useChanges.map(({ kind, use }) => `${kind}: ${use.id}@${use.version}`).join(", ") }))] : []),
                ...(rememberedElement ? [rememberedElement] : []),
            ]
            : [
                createTextElement(t("board.permissionIntroduction")),
                createTextElement(t("dialogs.trustOnlyBoards")),
                createTextElement(t("dialogs.trustReviewHint"), { color: "warning" }),
                boardPathElement,
                ...(sourceElement ? [sourceElement] : []),
                createPanelElement({ direction: "column", gap: "sm" }, [
                    createBoardPermissionList(BoardGrant.from(state.permissions)),
                    ...(BoardGrant.from(state.permissions).isLegacy()
                        ? [
                            createTextElement(t("board.legacyPermissionExplanation"), { color: "light" }),
                            createTextElement(legacyBoardDeprecationWarningForUi(state.boardName), { color: "warning" }),
                        ]
                        : []),
                    ...(state.capabilities.length > 0
                        ? [createTextElement(t("dialogs.trustCapabilities", { capabilities: state.capabilities.map((id) => id || "<empty id>").join(", ") }), { color: "light" })]
                        : []),
                    ...(state.linkHandlerSchemes.length > 0
                        ? [createTextElement(t("dialogs.trustLinkHandlers", { schemes: state.linkHandlerSchemes.map((scheme) => `${scheme}:`).join(", ") }), { color: "light" })]
                        : []),
                    ...(state.serviceInterfaces.length > 0
                        ? [createTextElement(t("dialogs.trustServiceInterfaces", { interfaces: state.serviceInterfaces.map(({ id, version, title }) => `${id}@${version}${title ? ` (${title})` : ""}`).join(", ") }), { color: "light" })]
                        : []),
                    ...(serviceUsesPermissionList ? [serviceUsesPermissionList] : []),
                ]),
            ];
        const bodyPanel = createPanelElement({ direction: "column", gap: "md", paddingX: "xxl", paddingY: "xl" }, body);

        const answer = (value: TrustBoardDialogResult | undefined) => () => { void model.close(value); };
        const buttons: DialogFrameButton[] = change
            ? [
                { id: "unregister", variant: "danger", label: t("dialogs.trustUnregister"), onClick: answer("unregister") },
                { id: "accept", variant: "primary", label: t("dialogs.trustAccept"), onClick: answer("accept") },
            ]
            : [
                { id: "cancel", cancel: true, label: t("dialogs.trustCancel"), onClick: answer(false) },
                { id: "trust", variant: "primary", label: t("dialogs.trustBoard"), onClick: answer(true) },
            ];
        // No `initialFocus`: a new board's Cancel has the focus. Changed permissions have no harmless answer
        // (both buttons change the trust), so no button is marked `cancel` and the dialog itself is focused.
        const frame = new DialogFrameView({
            name: change ? "board-permission-change-dialog" : "trust-board-dialog",
            title: change ? t("board.permissionChangeTitle") : t("dialogs.trustTitle"),
            icon: "warning",
            minWidth: 420,
            maxWidth: 640,
            body: bodyPanel,
            buttons,
            // Closing the change dialog takes the board off its page (see requestBoardTrust).
            onCancel: answer(change ? undefined : false),
        });

        super(props, frame.root);
        this.model = model;
        this.frame = this.child(frame);
        this.boardPathElement = boardPathElement;
    }

    protected onMount(): void {
        this.frame.mount();
        this.bind(this.model.state, (next) => next.boardPath, (boardPath) => {
            this.boardPathElement.textContent = boardPath;
        });
    }
}
