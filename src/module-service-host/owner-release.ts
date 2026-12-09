import { errMessage } from "../shared/utils";

export type OwnerReleasedListener = (ownerKey: string) => unknown;

export interface OwnerReleaseListeners {
    add(listener: OwnerReleasedListener): () => void;
    notify(ownerKey: string): void;
}

/** Listeners registered with `persephone.service.onOwnerReleased`; one failing listener does not block the others. */
export function createOwnerReleaseListeners(): OwnerReleaseListeners {
    const listeners = new Set<OwnerReleasedListener>();
    return {
        add(listener): () => void {
            listeners.add(listener);
            return (): void => { listeners.delete(listener); };
        },
        notify(ownerKey): void {
            for (const listener of [...listeners]) {
                try { void Promise.resolve(listener(ownerKey)).catch((error: unknown): void => console.error("Owner release listener failed:", errMessage(error, "service-error"))); }
                catch (error: unknown) { console.error("Owner release listener failed:", errMessage(error, "service-error")); }
            }
        },
    };
}
