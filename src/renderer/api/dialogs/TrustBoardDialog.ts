import { showDialog } from "./dialogs-state";
import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";
import type { BoardServiceInterfaceDeclaration, BoardServiceUseDeclaration } from "../../../shared/board/board-service-declarations";
import type { NormalizedBoardPermissions } from "../../../shared/board/board-permissions";
import type { BoardPermissionChange } from "../../../shared/board/board-grant";
import type { BoardFileAccessGrants } from "../../../ipc/board-snapshot-channels";

export const trustBoardDialogId = Symbol("trustBoardDialog");

export interface TrustBoardDialogProps {
    boardPath: string; // absolute board-root path, for display
    source?: { displayName: string; url: string; branch: string };
    boardName: string;
    permissions: NormalizedBoardPermissions;
    serviceDeclared: boolean;
    capabilities: readonly string[];
    linkHandlerSchemes: readonly string[];
    serviceInterfaces: readonly BoardServiceInterfaceDeclaration[];
    uses: readonly BoardServiceUseDeclaration[];
    change?: {
        granted: NormalizedBoardPermissions;
        proposed: NormalizedBoardPermissions;
        changes: readonly BoardPermissionChange[];
        legacyTransition?: boolean;
        grantedUses: readonly BoardServiceUseDeclaration[];
        proposedUses: readonly BoardServiceUseDeclaration[];
        useChanges: readonly { kind: "added" | "removed"; use: BoardServiceUseDeclaration }[];
        /** Remembered files and folders that Accept keeps; absent when there are none. */
        remembered?: BoardFileAccessGrants;
    };
}

/** First trust resolves `true`/`false`; a permission change resolves `"accept"` / `"unregister"`.
 *  A dialog dismissed without a button (agent `cancel()`) resolves `undefined`. */
export type TrustBoardDialogResult = boolean | "accept" | "unregister";

function openTrustBoardDialog(
    boardPath: string,
    disclosure: Omit<TrustBoardDialogProps, "boardPath">,
): Promise<TrustBoardDialogResult | undefined> {
    const model = new TDialogModel<TrustBoardDialogProps, TrustBoardDialogResult>(
        new TComponentState({ boardPath, ...disclosure }),
    );
    return showDialog({
        viewId: trustBoardDialogId,
        model,
    });
}

/** "Trust this board?" for a board that is not trusted yet. */
export async function showTrustBoardDialog(
    boardPath: string,
    disclosure: Omit<TrustBoardDialogProps, "boardPath" | "change">,
): Promise<boolean> {
    return (await openTrustBoardDialog(boardPath, disclosure)) === true;
}

/** "Board permissions changed" for a trusted board whose manifest widened its permissions.
 *  There is no cancel: the user accepts the new set or unregisters the board. */
export async function showBoardPermissionChangeDialog(
    boardPath: string,
    disclosure: Omit<TrustBoardDialogProps, "boardPath"> & { change: NonNullable<TrustBoardDialogProps["change"]> },
): Promise<"accept" | "unregister" | undefined> {
    const result = await openTrustBoardDialog(boardPath, disclosure);
    return result === "accept" || result === "unregister" ? result : undefined;
}
