import type { BrowserAiVisionRegistration } from "./BrowserPageRemote";

/** Everything `BrowserPageRemote` keeps for one inner tab; deleted from the map on release. */
export class PageRemoteTabState {
    registration: BrowserAiVisionRegistration | undefined;
    /** True once a model registered in this tab; survives `clear` (what `hasRegisteredTab` reports). */
    everRegistered = false;
    /** Document generation: bumped by every `clear`, starts at 0, survives `clear`. */
    generation = 0;
    /** The current generation, once probed / once warned about an oversized shape (older ones are never queried again). */
    probedGeneration: number | undefined;
    warnedGeneration: number | undefined;
    activeProbe: { generation: number; promise: Promise<void> } | undefined;
    lateProbeTime: number | undefined;
    lateProbeTimer: ReturnType<typeof setTimeout> | undefined;
    pendingShapeComparison: { generation: number; shape: string } | undefined;
    liveModelAtLoadStart: boolean | undefined;

    dispose(): void {
        if (this.lateProbeTimer) clearTimeout(this.lateProbeTimer);
        this.lateProbeTimer = undefined;
    }
}
