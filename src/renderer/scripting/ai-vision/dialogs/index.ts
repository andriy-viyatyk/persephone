import { commitDialogId } from "../../../api/dialogs/CommitDialog";
import { confirmationDialogId } from "../../../api/dialogs/ConfirmationDialog";
import { createBoardDialogId } from "../../../api/dialogs/CreateBoardDialog";
import { createBoardVarsStorageDialogId } from "../../../api/dialogs/CreateBoardVarsStorageDialog";
import { inputDialogId } from "../../../api/dialogs/InputDialog";
import { librarySetupDialogId } from "../../../api/dialogs/LibrarySetupDialog";
import { namespaceCollisionDialogId } from "../../../api/dialogs/NamespaceCollisionDialog";
import { PrivateDialogAdapter } from "./private";
import { openUrlDialogId } from "../../../api/dialogs/OpenUrlDialog";
import { passwordDialogId } from "../../../api/dialogs/PasswordDialog";
import { registerToolsetDialogId } from "../../../api/dialogs/RegisterToolsetDialog";
import { textDialogId } from "../../../api/dialogs/TextDialog";
import { treeTransferConflictDialogId } from "../../../api/dialogs/TreeTransferConflictDialog";
import { torInfoDialogId } from "../../../api/dialogs/TorInfoDialog";
import { trustBoardDialogId } from "../../../api/dialogs/TrustBoardDialog";
import { dialogsState } from "../../../api/dialogs/dialogs-state";
import type { IAiChild, IAiVisionDescriptor } from "ai-vision";
import { CommitDialogAdapter } from "./commit";
import { ConfirmationDialogAdapter } from "./confirmation";
import { CreateBoardDialogAdapter } from "./create-board";
import { CreateBoardVarsStorageDialogAdapter } from "./create-board-vars-storage";
import { EditLinkDialogAdapter } from "./edit-link";
import { editLinkDialogId } from "../../../editors/link-editor/EditLinkDialog";
import { InputDialogAdapter } from "./input";
import { LibrarySetupDialogAdapter } from "./library-setup";
import { NamespaceCollisionDialogAdapter } from "./namespace-collision";
import { OpenUrlDialogAdapter } from "./open-url";
import { PasswordDialogAdapter } from "./password";
import { RegisterToolsetDialogAdapter } from "./register-toolset";
import { TextDialogAdapter } from "./text";
import { TreeTransferConflictDialogAdapter } from "./tree-transfer-conflict";
import { TorInfoDialogAdapter } from "./tor-info";
import { TrustBoardDialogAdapter } from "./trust-board";
import { UnknownDialogAdapter } from "./unknown";
import type { DialogAdapter, DialogEntry } from "./shared";

type AdapterFactory = (entry: DialogEntry) => DialogAdapter;

const adapterFactories = new Map<symbol, AdapterFactory>([
    [confirmationDialogId as unknown as symbol, (entry) => new ConfirmationDialogAdapter(entry)],
    [inputDialogId as unknown as symbol, (entry) => new InputDialogAdapter(entry)],
    [textDialogId as unknown as symbol, (entry) => new TextDialogAdapter(entry)],
    [treeTransferConflictDialogId as unknown as symbol, (entry) => new TreeTransferConflictDialogAdapter(entry)],
    [passwordDialogId as unknown as symbol, (entry) => new PasswordDialogAdapter(entry)],
    [commitDialogId as unknown as symbol, (entry) => new CommitDialogAdapter(entry)],
    [createBoardDialogId as unknown as symbol, (entry) => new CreateBoardDialogAdapter(entry)],
    [createBoardVarsStorageDialogId as unknown as symbol, (entry) => new CreateBoardVarsStorageDialogAdapter(entry)],
    [editLinkDialogId as unknown as symbol, (entry) => new EditLinkDialogAdapter(entry)],
    [librarySetupDialogId as unknown as symbol, (entry) => new LibrarySetupDialogAdapter(entry)],
    [namespaceCollisionDialogId as unknown as symbol, (entry) => new NamespaceCollisionDialogAdapter(entry)],
    [openUrlDialogId as unknown as symbol, (entry) => new OpenUrlDialogAdapter(entry)],
    [registerToolsetDialogId as unknown as symbol, (entry) => new RegisterToolsetDialogAdapter(entry)],
    [torInfoDialogId as unknown as symbol, (entry) => new TorInfoDialogAdapter(entry)],
    [trustBoardDialogId as unknown as symbol, (entry) => new TrustBoardDialogAdapter(entry)],
]);

const MEMBERS: IAiVisionDescriptor["members"] = [
    { name: "count", kind: "property", summary: "Number of open dialogs." },
];

/** A live, side-effect-free view of the renderer's modal dialog stack. */
export class DialogsNode {
    private readonly adapters = new WeakMap<DialogEntry, DialogAdapter>();

    /** `hidePrivate` is off only for the user's own scripts. */
    constructor(private readonly hidePrivate = true) {}

    private getAdapter(entry: DialogEntry): DialogAdapter {
        const cached = this.adapters.get(entry);
        if (cached) return cached;
        const factory = adapterFactories.get(entry.viewId as unknown as symbol);
        // Degrade, never throw: an unadapted dialog must not blind the agent to the whole stack.
        const adapter = entry.hiddenFromAgents && this.hidePrivate
            ? new PrivateDialogAdapter(entry)
            : factory ? factory(entry) : new UnknownDialogAdapter(entry);
        this.adapters.set(entry, adapter);
        return adapter;
    }

    get count(): number {
        return dialogsState.get().length;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Dialogs",
            summary: "Open app dialogs, in display order.",
            members: MEMBERS,
            help: "dialogs[i].click(value) takes an exact button id, else a unique exact label; cancel() dismisses. A dialog asks the USER: if they have not said which button, never choose one that discards work or data — report the question and its options. With no dialog open, dialogs[0] fails; read dialogs first. A dialog of the user's private page shows no text; only cancel() works. Ask the user first.",
            children: () => this.children(),
            index: (key) => this.index(key),
        };
    }

    children(): readonly IAiChild[] {
        return dialogsState.get().map((entry, index) => {
            const adapter = this.getAdapter(entry);
            return {
                segment: `[${index}]`,
                kind: adapter.aiVision.kind,
                summary: adapter.aiVision.summary,
            };
        });
    }

    index(key: string | number): DialogAdapter | undefined {
        const index = typeof key === "number" ? key : Number(key);
        if (!Number.isInteger(index) || index < 0) return undefined;
        const entry = dialogsState.get()[index];
        return entry ? this.getAdapter(entry) : undefined;
    }
}

export type { DialogAdapter } from "./shared";
