import { BrowserWindow, ipcMain, session } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from "electron";
import { appPartition } from "../core/constants";

export const IPC_AUTHORIZATION_ERROR = "Unauthorized IPC sender";

type IpcEvent = IpcMainEvent | IpcMainInvokeEvent;

export type SenderPolicy = (event: IpcEvent) => boolean;

export interface SenderPolicyOptions {
    policy?: SenderPolicy;
    deny?: "ignore" | (() => unknown);
}

const warnedChannelsBySender = new WeakMap<WebContents, Set<string>>();

/** True for the contents of an app window (its session, a BrowserWindow of its own). */
export function isAppWindowContents(contents: WebContents): boolean {
    return !contents.isDestroyed() && contents.session === session.fromPartition(appPartition)
        && !!BrowserWindow.fromWebContents(contents);
}

export function isAppRenderer(event: IpcEvent): boolean {
    return isAppWindowContents(event.sender) && event.sender.mainFrame === event.senderFrame;
}

/** Returns false and logs once when an IPC event did not come from an app main frame. */
export function guardIpcSender(event: IpcEvent, channel: string): boolean {
    if (isAppRenderer(event)) return true;

    let warnedChannels = warnedChannelsBySender.get(event.sender);
    if (!warnedChannels) {
        warnedChannels = new Set<string>();
        warnedChannelsBySender.set(event.sender, warnedChannels);
    }

    if (!warnedChannels.has(channel)) {
        warnedChannels.add(channel);
        console.warn(`[IPC] Rejected sender for ${channel} (webContents ${event.sender.id})`);
    }
    return false;
}

export function guardedIpcOn<Args extends unknown[]>(
    channel: string,
    listener: (event: IpcMainEvent, ...args: Args) => void,
    options: SenderPolicyOptions = {},
): void {
    ipcMain.on(channel, (event, ...args) => {
        if (!guardIpcSender(event, channel)) return;
        if (options.policy && !options.policy(event)) {
            if (typeof options.deny === "function") throw options.deny();
            return;
        }
        listener(event, ...(args as Args));
    });
}

/**
 * Registers a fire-and-forget handler for messages from the frames of one guest WebContents. The app-renderer guard
 * (`guardIpcSender`) cannot apply: the sender is a guest frame, so the caller states who may use the channel.
 * The listener is scoped to `contents.ipc`, so it never sees another contents' messages.
 */
export function guardedGuestIpcOn<Args extends unknown[]>(
    contents: WebContents,
    channel: string,
    policy: SenderPolicy,
    listener: (event: IpcMainEvent, ...args: Args) => void,
): void {
    contents.ipc.on(channel, (event, ...args) => {
        if (!policy(event)) return;
        listener(event, ...(args as Args));
    });
}

export function guardedIpcHandle<Args extends unknown[], Result>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
    options: SenderPolicyOptions = {},
): void {
    ipcMain.handle(channel, (event, ...args) => {
        if (!guardIpcSender(event, channel)) throw new Error(IPC_AUTHORIZATION_ERROR);
        if (options.policy && !options.policy(event)) {
            if (typeof options.deny === "function") throw options.deny();
            if (options.deny !== "ignore") throw new Error(IPC_AUTHORIZATION_ERROR);
            return undefined;
        }
        return listener(event, ...(args as Args));
    });
}
