import type { IAiVisionDescriptor } from "ai-vision";
import type { TrustBoardDialogProps } from "../../../api/dialogs/TrustBoardDialog";
import { BOARD_PERMISSION_INTRODUCTION, FULL_ACCESS_LABEL, PERMISSION_CHANGE_TITLE, boardPermissionDiffLines, boardPermissionLines, permissionChangeMessage } from "../../../api/boards/board-permission-copy";
// After Phase 2 extraction, UI consumers use t(key) and agent-facing output uses englishMessage(key) with the same catalog key.
import { cancelDialog, closeWithResult, descriptor, dialogState, requireButton, type DialogAdapter, type DialogEntry } from "./shared";
import { DialogButton } from "../../../api/dialogs/dialog-buttons";
import { BoardGrant } from "../../../../shared/board/board-grant";
import { englishMessage } from "../../../../shared/i18n/t";

const TRUST_BOARD = "Trust Board";
const ACCEPT_PERMISSIONS = "Accept";
const UNREGISTER_BOARD = "Unregister board";

const MEMBERS = [
    { name: "title", kind: "property", summary: "Dialog title." },
    { name: "message", kind: "property", summary: "The permission explanation shown to the user." },
    { name: "boardPath", kind: "property", summary: "Board root folder." },
    { name: "source", kind: "property", summary: "Catalog provenance for a catalog-installed board; absent for a local board." },
    { name: "permissions", kind: "property", summary: "Proposed permission set." },
    { name: "permissionLines", kind: "property", summary: "Permission lines as the user sees them; in a change, marked \"✓ \" kept, \"+ \" added, \"- \" removed." },
    { name: "change", kind: "property", summary: "Granted and proposed sets when permissions changed." },
    { name: "rememberedNote", kind: "property", summary: "In a permission change, the remembered files and folders that Accept keeps, with their paths; absent when there are none." },
    { name: "serviceDeclared", kind: "property", summary: "Whether a service entry is declared." },
    { name: "capabilities", kind: "property", summary: "Capability ids the board declares." },
    { name: "linkHandlerSchemes", kind: "property", summary: "URL schemes the board handles; such links open it carrying untrusted data." },
    { name: "buttons", kind: "property", summary: "Button labels." },
    {
        name: "click", kind: "method", signature: "click(button)",
        summary: "Answer with an exact button label; returns the close result.",
        caution: "trust is the user's decision",
        help: "Trust Board and Accept are the user's decisions: click them only when the user explicitly asked, or for a board you are building at the user's request. Never click Unregister board unless the user asked for it.",
    },
    { name: "cancel", kind: "method", signature: "cancel()", summary: "Dismiss without deciding: a new board stays untrusted; a changed board is removed from its pages." },
] as const;

const TRUST_BOARD_HELP = `Board trust is the user's decision. Tell the user the dialog is waiting, offer the review checklist guides.agents["board-review"], and leave the answer to them unless they explicitly ask you to click — the one exception is a board you are building at the user's request.
"Trust this board?" (Cancel / Trust Board) trusts a new board. "Board permissions changed" (Unregister board / Accept) appears when a trusted board widens its permissions: Accept grants the new set, Unregister board untrusts it (and uninstalls a catalog install), cancel() removes it from its pages without deciding.
The source property identifies catalog-installed boards by display name, URL and branch; local boards have no source. For board authors: a denied call fails with permission-denied: "<flag>" is not enabled in board-manifest.json; add only the flag that call needs. Added grants prompt on the next open or reload; reductions apply silently. A declared service and execute/executeNode processes keep the user's file and network access whatever the flags; network: false does not make them offline.`;

const AI_VISION: IAiVisionDescriptor = {
    ...descriptor("TrustBoardDialog", "Board trust or permission-change question for the user.", MEMBERS),
    help: TRUST_BOARD_HELP,
};

export class TrustBoardDialogAdapter implements DialogAdapter {
    constructor(public readonly entry: DialogEntry) {}

    private get state(): TrustBoardDialogProps { return dialogState<TrustBoardDialogProps>(this.entry); }
    get title(): string { return this.state.change ? PERMISSION_CHANGE_TITLE : "Trust this board?"; }
    get message(): string {
        return this.state.change ? permissionChangeMessage(this.state.boardName) : BOARD_PERMISSION_INTRODUCTION;
    }
    get boardPath(): string { return dialogState<TrustBoardDialogProps>(this.entry).boardPath; }
    get source(): TrustBoardDialogProps["source"] { return this.state.source ? { ...this.state.source } : undefined; }
    get permissions(): TrustBoardDialogProps["permissions"] {
        return dialogState<TrustBoardDialogProps>(this.entry).permissions;
    }
    get permissionLines(): readonly string[] {
        const change = this.state.change;
        if (change) {
            const marks = { kept: "✓ ", added: "+ ", removed: "- " } as const;
            return boardPermissionDiffLines(BoardGrant.from(change.granted), change.proposed).map(({ text, detail, fullAccess, mark }) =>
                marks[mark] + text + (fullAccess && mark !== "removed"
                    ? ` (${FULL_ACCESS_LABEL})${detail ? ` ${detail}` : ""}`
                    : ""));
        }
        return boardPermissionLines(BoardGrant.from(this.permissions)).flatMap(({ text, detail, fullAccess }) =>
            fullAccess ? [text, FULL_ACCESS_LABEL, ...(detail ? [detail] : [])] : [text]);
    }
    get change(): TrustBoardDialogProps["change"] {
        const change = dialogState<TrustBoardDialogProps>(this.entry).change;
        if (!change) return undefined;
        const { remembered } = change;
        return {
            ...change,
            changes: change.changes.map((item) => ({ ...item })),
            ...(remembered ? { remembered: { folderGrants: [...remembered.folderGrants], fileGrants: [...remembered.fileGrants] } } : {}),
        };
    }
    get rememberedNote(): string | undefined {
        const remembered = this.state.change?.remembered;
        if (!remembered) return undefined;
        const paths = [...remembered.folderGrants, ...remembered.fileGrants];
        return [englishMessage("board.permissionChangeRememberedKept", { count: paths.length }), ...paths].join("\n");
    }
    get serviceDeclared(): boolean { return dialogState<TrustBoardDialogProps>(this.entry).serviceDeclared; }
    get capabilities(): readonly string[] { return dialogState<TrustBoardDialogProps>(this.entry).capabilities; }
    get linkHandlerSchemes(): readonly string[] { return dialogState<TrustBoardDialogProps>(this.entry).linkHandlerSchemes; }
    get buttons(): readonly string[] {
        return this.state.change
            ? [UNREGISTER_BOARD, ACCEPT_PERMISSIONS]
            : [DialogButton.cancel, TRUST_BOARD];
    }
    get aiVision(): IAiVisionDescriptor { return AI_VISION; }

    async click(button: string): Promise<unknown> {
        requireButton(this.buttons, button);
        const results: Record<string, boolean | "accept" | "unregister"> = {
            [DialogButton.cancel]: false,
            [TRUST_BOARD]: true,
            [ACCEPT_PERMISSIONS]: "accept",
            [UNREGISTER_BOARD]: "unregister",
        };
        return await closeWithResult(this.entry, results[button]);
    }

    cancel(): Promise<undefined> { return cancelDialog(this.entry); }
}
