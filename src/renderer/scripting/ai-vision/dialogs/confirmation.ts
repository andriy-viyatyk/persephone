import type { IAiVisionDescriptor } from "ai-vision";
import type { ConfirmationDialogProps } from "../../../api/dialogs/ConfirmationDialog";
import { normalizeDialogButton } from "../../../api/dialogs/dialog-buttons";
import { cancelDialog, closeWithResult, descriptor, dialogState, resolveDialogButton, type DialogAdapter, type DialogEntry } from "./shared";

const MEMBERS = [
    { name: "title", kind: "property", summary: "Dialog title." },
    { name: "message", kind: "property", summary: "The confirmation message." },
    { name: "buttons", kind: "property", summary: "Button labels." },
    { name: "click", kind: "method", signature: "click(button)", summary: "Click by button id or exact label; returns the close result." },
    { name: "cancel", kind: "method", signature: "cancel()", summary: "Dismiss without answering." },
] as const;
const AI_VISION = descriptor("ConfirmationDialog", "A confirmation question.", MEMBERS);

export class ConfirmationDialogAdapter implements DialogAdapter {
    constructor(public readonly entry: DialogEntry) {}

    get title(): string | undefined { return dialogState<ConfirmationDialogProps>(this.entry).title; }
    get message(): string { return dialogState<ConfirmationDialogProps>(this.entry).message; }
    get buttons(): readonly string[] { return (dialogState<ConfirmationDialogProps>(this.entry).buttons ?? []).map(normalizeDialogButton).map(({ label }) => label); }
    get buttonIds(): readonly string[] { return (dialogState<ConfirmationDialogProps>(this.entry).buttons ?? []).map(normalizeDialogButton).map(({ id }) => id); }
    get aiVision(): IAiVisionDescriptor { return AI_VISION; }

    async click(button: string): Promise<unknown> {
        const selected = resolveDialogButton(dialogState<ConfirmationDialogProps>(this.entry).buttons ?? [], button);
        return await closeWithResult(this.entry, selected.id);
    }

    cancel(): Promise<undefined> { return cancelDialog(this.entry); }
}
