import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { unseenMode } from "../../windows/unseen-mode";

const UNSEEN_MODE_MEMBERS: readonly IAiMember[] = [
    { name: "enabled", kind: "property", summary: "Whether unseen mode is on." },
    { name: "managedCount", kind: "property", summary: "Live WebContents this mode unthrottled (already-unthrottled ones excluded)." },
    { name: "enable", kind: "method", signature: "enable() -> { enabled }", summary: "Keep timers and animation at foreground cadence while unseen; idempotent." },
    { name: "disable", kind: "method", signature: "disable() -> { enabled }", summary: "Restore real visibility and throttling; idempotent." },
];

const UNSEEN_MODE_HELP = `Process-wide and not persisted: lasts until disable() or quit, and uses more power. Embedded browser pages and their frames report visible while minimized and get no hidden visibilitychange; standalone popup windows keep real visibility. It does not grant OS focus, show a window to the user, or make clipboard, native dialogs or hotkeys work on a locked screen.`;

export class MainUnseenModeNode implements IAiVisible {
    get enabled(): boolean { return unseenMode.enabled; }
    get managedCount(): number { return unseenMode.managedCount; }

    enable(): { enabled: true } { return unseenMode.enable(); }
    disable(): { enabled: false } { return unseenMode.disable(); }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "MainUnseenMode",
            summary: "Temporary process-wide switch that stops background throttling of browser pages.",
            members: UNSEEN_MODE_MEMBERS,
            help: UNSEEN_MODE_HELP,
            summarize: () => ({ kind: "MainUnseenMode", enabled: this.enabled, managedCount: this.managedCount }),
        };
    }
}
