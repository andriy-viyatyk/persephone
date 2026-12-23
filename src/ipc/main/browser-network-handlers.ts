import { BrowserNetworkChannel } from "../browser-network-ipc";
import { browserNetworkService } from "../../main/network/browser-network-service";
import { guardedIpcHandle } from "../../main/ipc/ipc-sender-guard";
import { endPrivateSession, openPrivateSession } from "../../main/browser/private-session";
import type { BrowserNetwork } from "../browser-network-ipc";

export function initBrowserNetworkHandlers(): void {
    guardedIpcHandle(BrowserNetworkChannel.apply, (event, partition: string, network: BrowserNetwork) => {
        const end = browserNetworkService.privateSessionEnd(partition);
        if (end && !openPrivateSession(partition, event.sender, end)) {
            throw new Error("This private session has ended.");
        }
        return browserNetworkService.apply(partition, network);
    });
    guardedIpcHandle(BrowserNetworkChannel.checkIp, (_event, partition: string) => browserNetworkService.checkIp(partition));
    guardedIpcHandle(BrowserNetworkChannel.release, (event, partition: string) =>
        browserNetworkService.privateSessionEnd(partition) ? endPrivateSession(partition, event.sender) : undefined);
    guardedIpcHandle(BrowserNetworkChannel.sessionSource, (_event, partition: string, url: string) => browserNetworkService.sessionSource(partition, url));
}
