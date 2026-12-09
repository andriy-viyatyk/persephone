import type { ServiceParentMessage } from "../../ipc/module-service-channels";
import type { ServiceRecord } from "./record";

/** Tells a running service process that the page owning `ownerKey` is gone. A stopped service has no sessions. */
export function postOwnerReleased(record: ServiceRecord, ownerKey: string): void {
    const process = record.current;
    if (!process || record.state !== "running") return;
    try {
        process.postMessage({ kind: "owner-released", ownerKey } satisfies ServiceParentMessage);
    } catch {
        // The service may be exiting; its sessions end with it.
    }
}
