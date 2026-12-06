import type { IAiVisionDescriptor } from "ai-vision";
import type { InputDialogProps, InputResult } from "../../../api/dialogs/InputDialog";
import { normalizeDialogButton } from "../../../api/dialogs/dialog-buttons";
import { cancelDialog, closeWithResult, descriptor, dialogState, resolveDialogButton, type DialogAdapter, type DialogEntry } from "./shared";

const MEMBERS = [
    { name: "title", kind: "property", summary: "Dialog title." },
    { name: "message", kind: "property", summary: "The input prompt." },
    { name: "value", kind: "property", summary: "The current input value." },
    { name: "buttons", kind: "property", summary: "Button labels." },
    { name: "options", kind: "property", summary: "Visible radio options, if any." },
    { name: "selectedOption", kind: "property", summary: "The selected radio option, if any." },
    { name: "click", kind: "method", signature: "click(button)", summary: "Click by button id or exact label; returns the close result." },
    { name: "cancel", kind: "method", signature: "cancel()", summary: "Dismiss without answering." },
] as const;
const AI_VISION = descriptor("InputDialog", "A text-input question.", MEMBERS);

export class InputDialogAdapter implements DialogAdapter {
    constructor(public readonly entry: DialogEntry) {}

    get title(): string | undefined { return dialogState<InputDialogProps>(this.entry).title; }
    get message(): string { return dialogState<InputDialogProps>(this.entry).message; }
    get value(): string { return dialogState<InputDialogProps>(this.entry).value ?? ""; }
    get buttons(): readonly string[] { return (dialogState<InputDialogProps>(this.entry).buttons ?? []).map(normalizeDialogButton).map(({ label }) => label); }
    get buttonIds(): readonly string[] { return (dialogState<InputDialogProps>(this.entry).buttons ?? []).map(normalizeDialogButton).map(({ id }) => id); }
    get options(): readonly string[] { return dialogState<InputDialogProps>(this.entry).options ?? []; }
    get selectedOption(): string | undefined { return dialogState<InputDialogProps>(this.entry).selectedOption; }
    get aiVision(): IAiVisionDescriptor { return AI_VISION; }

    async click(button: string): Promise<unknown> {
        const state = dialogState<InputDialogProps>(this.entry);
        const selected = resolveDialogButton(state.buttons ?? [], button);
        const result: InputResult = {
            value: state.value ?? "",
            button: selected.id,
            buttonLabel: selected.label,
            selectedOption: state.selectedOption,
        };
        return await closeWithResult(this.entry, result);
    }

    cancel(): Promise<undefined> { return cancelDialog(this.entry); }
}
