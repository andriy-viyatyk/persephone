import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { DesktopAwarenessService } from "../../windows/desktop-awareness";

const SESSION_MEMBERS: readonly IAiMember[] = [
    { name: "locked", kind: "property", summary: "Whether the current desktop session is locked." },
];

export class MainSessionNode implements IAiVisible {
    constructor(private readonly awareness: DesktopAwarenessService) {}

    get locked(): boolean {
        return this.awareness.locked;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainSession",
            summary: "Desktop session lock state.",
            members: SESSION_MEMBERS,
            help: "locked stays correct for a renderer opened after a lock change.",
            summarize: () => ({ kind: "MainSession", locked: this.locked }),
        };
    }
}
