import type { BrowserEditor } from "../../../editors/browser/BrowserEditor";
import type { BrowserClipboardRecorder } from "../../../editors/browser/test-run/BrowserClipboardRecorder";
import type { IAiVisionDescriptor, IAiVisible } from "ai-vision";
import type { AccessRecheck } from "../../../editors/browser/BrowserAgentGate";
import { callSensitivePolicy } from "../../../../shared/ai-vision-call-policy";
import { declareRefusedChild } from "../../../../shared/ai-vision-refused-help";
import { browserTierTable, toBrowserAgentMember, type IBrowserAiMember } from "./browser-member-tier";

const MEMBERS = [
    { name: "arm", kind: "method", tier: "test", signature: "arm()", summary: "Isolate the page's clipboard and observe its text/plain writes (current and future documents)." },
    { name: "readText", kind: "method", tier: "test", signature: "readText() -> string | null", summary: "Last text/plain the page wrote; null until one is observed.", sensitive: callSensitivePolicy("clipboard.readText") },
    { name: "writeText", kind: "method", tier: "test", signature: "writeText(text)", summary: "Stage text for the page's next clipboard read or Ctrl+V / Shift+Insert paste.", sensitive: callSensitivePolicy("clipboard.writeText") },
] as const satisfies readonly IBrowserAiMember[];
const TIERS = browserTierTable("BrowserClipboardFacade", MEMBERS);
type ClipboardMemberName = (typeof MEMBERS)[number]["name"];

const DESCRIPTION = {
    kind: "BrowserClipboard",
    summary: "The page's clipboard, isolated for tests; never reads the OS clipboard.",
    help: "Agent-opened or test-adopted pages only. Call arm() before the page action. After arm(), copy, cut and paste (keys, context menu, Electron menu) and navigator.clipboard never touch the OS clipboard: copy and cut go to a private buffer, and paste delivers the staged writeText value (once), else the page's own last copy, as an untrusted paste event (insertText for an uncancelled editable target).",
};
// Readable while the page is refused, and below editors["browser-view"].
declareRefusedChild("BrowserEditor.clipboard", () => ({ ...DESCRIPTION, members: MEMBERS.map(toBrowserAgentMember) }));

export class BrowserClipboardFacade implements IAiVisible {
    private readonly recorder: BrowserClipboardRecorder;

    constructor(private readonly model: BrowserEditor) {
        this.recorder = model.pageClipboard;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            ...DESCRIPTION,
            members: MEMBERS.map(toBrowserAgentMember),
            summarize: () => ({ kind: DESCRIPTION.kind }),
        };
    }

    async arm(): Promise<void> {
        this.requireTier("arm");
        await this.recorder.arm(this.activeTabId(), () => this.requireTier("arm"));
    }

    async readText(): Promise<string | null> {
        this.requireTier("readText");
        return this.recorder.read(this.activeTabId(), () => this.requireTier("readText"));
    }

    async writeText(text: string): Promise<void> {
        if (typeof text !== "string") throw new TypeError("clipboard.writeText(text) requires a string.");
        this.requireTier("writeText");
        await this.recorder.write(this.activeTabId(), text, () => this.requireTier("writeText"));
    }

    /** Hidden runner call; the facade row `clearClipboardForTestRun` is gated by BrowserEditorFacade. Release resets the recorder through `BrowserTestRun`; this alias is for older runners. */
    async clearClipboardForTestRun(recheck?: AccessRecheck): Promise<void> {
        await this.recorder.resetForTestRun(this.activeTabId(), recheck);
    }

    private requireTier(member: ClipboardMemberName): void {
        TIERS.require(this.model.agentGate, member);
    }

    private activeTabId(): string {
        const tabId = this.model.state.get().activeTabId;
        if (!tabId) throw new Error("No active browser tab.");
        this.model.target.assertTabId(tabId, "clipboard");
        return tabId;
    }
}
