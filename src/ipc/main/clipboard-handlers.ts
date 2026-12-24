import { IpcMainEvent } from "electron";
import {
    clearClipboardHistory as clearClipboardHistoryService,
    copyClipboardItem as copyClipboardItemService,
    getClipboardHistory as getClipboardHistoryService,
    getClipboardStatus as getClipboardStatusService,
    removeClipboardItem as removeClipboardItemService,
    restartClipboard as restartClipboardService,
    setClipboardEnabled as setClipboardEnabledService,
    setClipboardHealthMonitoring as setClipboardHealthMonitoringService,
} from "../../main/clipboard/clipboard-service";
import { readClipboardText, writeClipboardHtml, writeClipboardPng, writeClipboardText } from "../../main/clipboard/system-clipboard";
import { isPrivateCopySource, setFrontPagePrivacy } from "../../main/clipboard/private-copy";
import type { ClipboardApi } from "../contracts/clipboard";
import { bindDomain } from "./endpoint-registry";
import { startScreenSnip } from "../../main/processes/snip-service";
import { readClipboardFiles, writeClipboardFiles } from "../../main/clipboard/clip-service";
import { startOsFileDrag } from "../../main/os/os-drag-service";
import { getPlatformFeature } from "../../shared/platform-features";
import type { ClipboardFileList } from "../clipboard-ipc";

const isClipboardFilesAvailable = (): boolean => getPlatformFeature("clipboard.files").available;

export function initClipboardHandlers(): void {
    bindDomain<ClipboardApi>({
        setClipboardEnabled: async (_event: IpcMainEvent, enabled: boolean, maxItems: number) =>
            setClipboardEnabledService(enabled, maxItems),
        getClipboardHistory: async () => getClipboardHistoryService(),
        removeClipboardItem: async (_event: IpcMainEvent, id: string) => removeClipboardItemService(id),
        clearClipboardHistory: async () => clearClipboardHistoryService(),
        copyClipboardItem: async (_event: IpcMainEvent, id: string) => copyClipboardItemService(id),
        getClipboardStatus: async () => getClipboardStatusService(),
        setClipboardHealthMonitoring: async (event: IpcMainEvent, active: boolean) =>
            setClipboardHealthMonitoringService(event.sender.id, active),
        restartClipboard: async (_event: IpcMainEvent, maxItems: number) => restartClipboardService(maxItems),
        startScreenSnip: async (_event: IpcMainEvent, hideWindows: boolean) => {
            const availability = getPlatformFeature("screen.snip");
            if (availability.available === false) throw new Error(availability.reason);
            return startScreenSnip(hideWindows);
        },
        setClipboardSourcePrivacy: async (event: IpcMainEvent, isPrivate: boolean) =>
            setFrontPagePrivacy(event.sender, isPrivate === true),
        clipboardWriteText: async (event: IpcMainEvent, text: string, sessionOnly?: boolean) =>
            writeClipboardText(text, !!sessionOnly || isPrivateCopySource(event.sender)),
        clipboardWriteHtml: async (event: IpcMainEvent, html: string, text: string) =>
            writeClipboardHtml(html, text, isPrivateCopySource(event.sender)),
        clipboardReadText: async () => readClipboardText(),
        clipboardWritePng: async (event: IpcMainEvent, bytes: Uint8Array, sessionOnly?: boolean) =>
            writeClipboardPng(bytes, !!sessionOnly || isPrivateCopySource(event.sender)),
        clipboardReadFilePaths: async (): Promise<ClipboardFileList> =>
            isClipboardFilesAvailable() ? readClipboardFiles() : { paths: [], dropEffect: "none" },
        clipboardWriteFilePaths: async (_event: IpcMainEvent, paths: string[], cut: boolean) =>
            isClipboardFilesAvailable() ? writeClipboardFiles(paths, cut) : false,
        startOsFileDrag: async (event: IpcMainEvent, paths: string[]) =>
            startOsFileDrag(event.sender, paths),
    });
}

