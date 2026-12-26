import type { IAiVisionDescriptor, IAiVisible } from "ai-vision";
import type { BrowserEditor } from "../../../editors/browser/BrowserEditor";
import type { BrowserPageClock } from "../../../editors/browser/test-run/BrowserPageClock";
import { declareRefusedChild } from "../../../../shared/ai-vision-refused-help";
import { browserTierTable, toBrowserAgentMember, type IBrowserAiMember } from "./browser-member-tier";

export interface BrowserClockInstallOptions {
    now?: Date | number | string;
}

const members = [
    { name: "install", kind: "method", tier: "test", signature: "install(options?: { now: Date | number | string })", summary: "Install fake time now and in future documents." },
    { name: "fastForward", kind: "method", tier: "test", signature: "fastForward(ms)", summary: "Advance fake time and run the callbacks that become due." },
    { name: "uninstall", kind: "method", tier: "test", signature: "uninstall()", summary: "Restore real time, cancel fake timers, stop installing in future documents." },
] as const satisfies readonly IBrowserAiMember[];
const TIERS = browserTierTable("BrowserClockFacade", members);
type ClockMemberName = (typeof members)[number]["name"];

const help = "Agent-opened or test-adopted pages only. To fake time from startup: open about:blank, install(), then navigateAndWait(). Covers Date, performance.now, timeouts, intervals and animation frames; queueMicrotask, workers, out-of-process iframes, network timing and painting stay real. Fake time also advances with real elapsed time. Installing after load does not migrate existing timers or references captured earlier. Each same-process frame has its own clock; these controls drive the main frame.";

const DESCRIPTION = { kind: "BrowserClock", summary: "Fake page time and timers.", help };
// Readable while the page is refused, and below editors["browser-view"].
declareRefusedChild("BrowserEditor.clock", () => ({ ...DESCRIPTION, members: members.map(toBrowserAgentMember) }));

export class BrowserClockFacade implements IAiVisible {
    private readonly clock: BrowserPageClock;

    constructor(private readonly model: BrowserEditor) {
        this.clock = model.pageClock;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            ...DESCRIPTION,
            members: members.map(toBrowserAgentMember),
            summarize: () => ({ kind: DESCRIPTION.kind }),
        };
    }

    async install(options: BrowserClockInstallOptions = {}): Promise<void> {
        const initialTime = resolveInitialTime(options);
        const tabId = this.activeTabId();
        this.requireTier("install");
        this.model.target.assertTabId(tabId, "clock.install()");
        await this.clock.install(tabId, initialTime, () => this.requireTier("install"));
    }

    async fastForward(ms: number): Promise<void> {
        if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
            throw new TypeError("clock.fastForward(ms) requires a finite, non-negative duration.");
        }
        const tabId = this.activeTabId();
        this.requireTier("fastForward");
        this.model.target.assertTabId(tabId, "clock.fastForward()");
        await this.clock.fastForward(tabId, ms, () => this.requireTier("fastForward"));
    }

    async uninstall(): Promise<void> {
        const tabId = this.activeTabId();
        this.requireTier("uninstall");
        this.model.target.assertTabId(tabId, "clock.uninstall()");
        await this.clock.uninstall(tabId, () => this.requireTier("uninstall"));
    }

    private activeTabId(): string {
        const tabId = this.model.state.get().activeTabId;
        if (!tabId) throw new Error("No active browser tab.");
        return tabId;
    }

    private requireTier(member: ClockMemberName): void {
        TIERS.require(this.model.agentGate, member);
    }
}

function resolveInitialTime(options: BrowserClockInstallOptions): number {
    if (!options || typeof options !== "object" || Array.isArray(options)) {
        throw new TypeError("clock.install(options) requires an options object.");
    }
    if (options.now === undefined) return Date.now();
    const value = options.now instanceof Date ? options.now.getTime() : typeof options.now === "number" ? options.now : typeof options.now === "string" ? Date.parse(options.now) : NaN;
    if (!Number.isFinite(value)) throw new TypeError("clock.install({ now }) requires a valid date, timestamp, or date string.");
    return value;
}
