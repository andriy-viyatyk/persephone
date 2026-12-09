import { isDetachedError } from "../shared/channel-resume";
import type { CapabilityMethod } from "../shared/capability-contract";
import type { ResumeOwner } from "./capability-resume/ResumeOwner";

/** Notifier id under which the platform terminal provider registers its owner release. */
const RELEASE_NOTIFIER_ID = "platform-terminal";

/** A session outlives its channel only for a board page (it has an owner key) calling a method declared resumable. */
export function isResumableOpen(resume: ResumeOwner | undefined, methods: Record<string, CapabilityMethod>, method: string): resume is ResumeOwner {
    return resume !== undefined && methods[method]?.resumable === true;
}

/** A page's frame going away detaches a resumable channel; every other abort ends it. */
export function shouldDetach(resumable: boolean, reason: unknown): boolean {
    return resumable && isDetachedError(reason);
}

/** Registers the owner release once per page (idempotent per notifier id). */
export function registerRelease(resume: ResumeOwner, release: (ownerKey: string) => void): void {
    resume.onReleased(RELEASE_NOTIFIER_ID, () => release(resume.key));
}
