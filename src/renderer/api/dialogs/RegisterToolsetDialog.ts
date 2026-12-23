import { showDialog } from "./dialogs-state";
import { TDialogModel } from "../../core/state/model";
import { TComponentState } from "../../core/state/state";

/**
 * Confirmation dialog gating AGENT-initiated toolset registration.
 * Registering a toolset lets its tools run as headless OS processes with the user's privileges,
 * and — unlike a board (a visible artifact) — later edits to those tools run without re-prompting,
 * so registration is the user's one checkpoint on capability growth. Mirrors `TrustBoardDialog`.
 *
 * The `tools.createToolset` call path uses this. User-initiated registration in the management UI
 *  needs no dialog — the user already picked the folder.
 */
export const registerToolsetDialogId = Symbol("registerToolsetDialog");

export interface RegisterToolsetDialogProps {
    toolsetName: string;
    toolsetRoot: string; // absolute toolset-root path, for display
    tools: { name: string; description: string }[];
}

export async function showRegisterToolsetDialog(props: RegisterToolsetDialogProps): Promise<boolean> {
    const model = new TDialogModel<RegisterToolsetDialogProps, boolean>(new TComponentState(props));
    return (await showDialog({
        viewId: registerToolsetDialogId,
        model,
    })) === true;
}
