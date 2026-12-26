import { BrowserChannel, type NetworkLogOptions } from "../browser-ipc";
import { networkLogs } from "../../main/network/network-logger";
import { guardedIpcHandle } from "../../main/ipc/ipc-sender-guard";

export function initNetworkLoggerHandlers(): void {
    guardedIpcHandle(BrowserChannel.getNetworkLog, (_event, key: string, options: NetworkLogOptions = {}) => networkLogs.forHost(key, options));
}
