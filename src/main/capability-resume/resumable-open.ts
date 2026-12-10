import { isDetachedError } from "../../shared/channel-resume";
import type { CapabilityMethod } from "../../shared/capability-contract";
import type { ResumeOwner } from "./ResumeOwner";

/**
 * A channel outlives its frame only for a board page (it has an owner key) opening a method declared `resumable`.
 * Every backend asks this; none re-spells the condition.
 */
export function isResumableOpen(
    resume: ResumeOwner | undefined,
    methods: Readonly<Record<string, CapabilityMethod>>,
    method: string,
): resume is ResumeOwner {
    return resume !== undefined && methods[method]?.resumable === true;
}

/** A page's frame going away detaches a resumable channel; every other abort ends it. */
export function shouldDetach(resumable: boolean, reason: unknown): boolean {
    return resumable && isDetachedError(reason);
}

/**
 * Tells a provider that holds a detached session when the page's lifetime ends, because no channel is left to say it.
 * Idempotent per `notifierId`; each backend supplies its own id (one release notification per backend per page).
 */
export function registerOwnerRelease(resume: ResumeOwner, notifierId: string, release: (ownerKey: string) => void): void {
    resume.onReleased(notifierId, () => release(resume.key));
}
