import type { IAiVisionDescriptor } from "ai-vision";
import type { RegisterToolsetDialogProps } from "../../../api/dialogs/RegisterToolsetDialog";
import { cancelDialog, closeWithResult, descriptor, dialogState, requireButton, type DialogAdapter, type DialogEntry } from "./shared";
import { DialogButton } from "../../../api/dialogs/dialog-buttons";

const REGISTER_TOOLSET = "Register toolset";

const MEMBERS = [
    { name: "title", kind: "property", summary: "Dialog title." },
    { name: "message", kind: "property", summary: "The toolset registration explanation." },
    { name: "toolsetName", kind: "property", summary: "The toolset name." },
    { name: "toolsetRoot", kind: "property", summary: "The toolset root folder." },
    { name: "tools", kind: "property", summary: "Tools proposed for registration." },
    { name: "buttons", kind: "property", summary: "Button labels." },
    { name: "click", kind: "method", signature: "click(button)", summary: "Click by exact button label; returns the close result.", caution: "registering lets its tools run as programs; the user decides" },
    { name: "cancel", kind: "method", signature: "cancel()", summary: "Dismiss the dialog without registering." },
] as const;
const AI_VISION = descriptor("RegisterToolsetDialog", "A toolset registration question for the user.", MEMBERS);

export class RegisterToolsetDialogAdapter implements DialogAdapter {
    constructor(public readonly entry: DialogEntry) {}

    get title(): string { return "Register this toolset?"; }
    // Mirrors RegisterToolsetDialogView.ts:31-37 and :58.
    get message(): string {
        return "An AI agent wants to register a toolset. Once registered, its tools run as programs on your computer with your full user privileges — headlessly, whenever the agent calls them, and after the agent edits them, with no further prompt.";
    }
    get toolsetName(): string { return dialogState<RegisterToolsetDialogProps>(this.entry).toolsetName; }
    get toolsetRoot(): string { return dialogState<RegisterToolsetDialogProps>(this.entry).toolsetRoot; }
    get tools(): readonly { name: string; description: string }[] { return dialogState<RegisterToolsetDialogProps>(this.entry).tools; }
    get buttons(): readonly string[] { return [DialogButton.cancel, REGISTER_TOOLSET]; }
    get aiVision(): IAiVisionDescriptor { return AI_VISION; }

    async click(button: string): Promise<unknown> {
        requireButton(this.buttons, button);
        return await closeWithResult(this.entry, button === REGISTER_TOOLSET);
    }

    cancel(): Promise<undefined> { return cancelDialog(this.entry); }
}
