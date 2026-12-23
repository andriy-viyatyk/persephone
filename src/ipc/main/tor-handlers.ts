import type { IpcMainInvokeEvent } from "electron";
import { TorChannel } from "../tor-ipc";
import { endPrivateSession, openPrivateSession } from "../../main/browser/private-session";
import { torService } from "../../main/network/tor-service";
import { guardedIpcHandle, guardedIpcOn } from "../../main/ipc/ipc-sender-guard";

const ENDED = "This private session has ended.";

/** The calling window puts a page on Tor's route; false once that page's session has ended. */
const open = (event: IpcMainInvokeEvent, partition: string): boolean =>
    openPrivateSession(partition, event.sender, torService.privateSessionEnd(partition));

export function initTorHandlers(): void {
    guardedIpcHandle(TorChannel.arm, (event, socksPort: number, partition: string) => {
        if (!open(event, partition)) throw new Error(ENDED);
        return torService.armPartition(socksPort, partition);
    });
    guardedIpcHandle(TorChannel.start, (event, torExePath: string, socksPort: number, partition: string) =>
        open(event, partition)
            ? torService.startForPartition(torExePath, socksPort, partition)
            : { success: false, error: ENDED });
    guardedIpcHandle(TorChannel.fetchAcquire, (event, torExePath: string, socksPort: number) => torService.acquireFetchForSender(event.sender, torExePath, socksPort));
    guardedIpcOn(TorChannel.fetchRelease, event => torService.releaseFetchForSender(event.sender));
    guardedIpcHandle(TorChannel.stop, (event, partition: string) => endPrivateSession(partition, event.sender));
    guardedIpcHandle(TorChannel.checkIp, (_event, partition: string) => torService.checkIp(partition));
    guardedIpcHandle(TorChannel.restart, (_event, partition: string) => torService.restart(partition));
}
