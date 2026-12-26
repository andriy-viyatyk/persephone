import type { IAiVisionDescriptor } from "ai-vision";
import { cancelDialog, descriptor, type DialogAdapter, type DialogEntry } from "./shared";

/** A dialog of a user's private page: an agent learns that it exists and may only dismiss it. */
const MEMBERS = [
    { name: "buttons", kind: "property", summary: "Always empty: hidden from agents." },
    { name: "click", kind: "method", signature: "click(button)", summary: "Always fails: only the user answers this dialog." },
    { name: "cancel", kind: "method", signature: "cancel()", summary: "Dismiss the dialog; can discard the user's typing, so ask first." },
] as const;

const AI_VISION = descriptor("PrivateDialog", "A dialog of a private page of the user; its content is hidden.", MEMBERS);

export class PrivateDialogAdapter implements DialogAdapter {
    constructor(public readonly entry: DialogEntry) {}

    get buttons(): readonly string[] { return []; }
    get aiVision(): IAiVisionDescriptor { return AI_VISION; }

    async click(): Promise<unknown> {
        throw new Error("This dialog belongs to a private page of the user; agents cannot answer it. The user must.");
    }

    cancel(): Promise<undefined> { return cancelDialog(this.entry); }
}
