import { spawn } from "child_process";
import { BrowserWindow } from "electron";
import { getSnipToolPath } from "../processes/snip-service";
import { errMessage } from "../../shared/utils";
import { isWindows } from "../../shared/platform";
import type { ICallAttention } from "../../shared/mcp-result-type";

export type NativeDialogKind = "file" | "folder" | "messageBox";

interface NativeDialogState {
    activeKinds: Map<NativeDialogKind, number>;
    messageBoxControllers: Set<AbortController>;
    /** Open boxes whose title no agent may read (it names a private page's origin). */
    hiddenTitles: number;
}

interface NativeDialogCommandResult {
    cancelled: number;
    titles: string[];
    reason?: string;
}

const activeDialogs = new WeakMap<BrowserWindow, NativeDialogState>();

function beginNativeDialog(browserWindow: BrowserWindow | undefined, kind: NativeDialogKind, hideTitle = false): () => void {
    if (!browserWindow) return () => undefined;
    let state = activeDialogs.get(browserWindow);
    if (!state) {
        state = { activeKinds: new Map(), messageBoxControllers: new Set(), hiddenTitles: 0 };
        activeDialogs.set(browserWindow, state);
        browserWindow.once("closed", () => {
            activeDialogs.delete(browserWindow);
        });
    }
    state.activeKinds.set(kind, (state.activeKinds.get(kind) ?? 0) + 1);
    if (hideTitle) state.hiddenTitles += 1;
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        const currentState = activeDialogs.get(browserWindow);
        if (!currentState) return;
        if (hideTitle) currentState.hiddenTitles -= 1;
        const count = currentState.activeKinds.get(kind) ?? 0;
        if (count <= 1) currentState.activeKinds.delete(kind);
        else currentState.activeKinds.set(kind, count - 1);
        if (currentState.activeKinds.size === 0 && currentState.messageBoxControllers.size === 0) {
            activeDialogs.delete(browserWindow);
        }
    };
}

export async function withNativeDialog<T>(
    browserWindow: BrowserWindow | undefined,
    kind: NativeDialogKind,
    operation: () => Promise<T>,
    options?: { hideTitle?: boolean },
): Promise<T> {
    const end = beginNativeDialog(browserWindow, kind, options?.hideTitle);
    try {
        return await operation();
    } finally {
        end();
    }
}

export function withNativeDialogSync<T>(
    browserWindow: BrowserWindow | undefined,
    kind: NativeDialogKind,
    operation: () => T,
): T {
    const end = beginNativeDialog(browserWindow, kind);
    try {
        return operation();
    } finally {
        end();
    }
}

function ownerHwnd(browserWindow: BrowserWindow): string {
    return browserWindow.getNativeWindowHandle().readBigUInt64LE(0).toString(10);
}

function runDialogCommand(args: string[]): Promise<NativeDialogCommandResult | undefined> {
    return new Promise(resolve => {
        let settled = false;
        const finish = (result: NativeDialogCommandResult | undefined): void => {
            if (settled) return;
            settled = true;
            resolve(result);
        };
        let child;
        try {
            child = spawn(getSnipToolPath(), args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        } catch (error) {
            console.warn("[native-dialog] Could not start dialog helper: " + errMessage(error));
            finish(undefined);
            return;
        }
        const chunks: Buffer[] = [];
        child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
            console.warn("[native-dialog] " + chunk.trim());
        });
        child.on("error", error => {
            console.warn("[native-dialog] Dialog helper failed: " + errMessage(error));
            finish(undefined);
        });
        child.on("close", code => {
            if (code !== 0) {
                finish(undefined);
                return;
            }
            try {
                const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Partial<NativeDialogCommandResult>;
                if (typeof parsed.cancelled !== "number" || !Array.isArray(parsed.titles)
                    || !parsed.titles.every(title => typeof title === "string")) {
                    finish(undefined);
                    return;
                }
                finish({ cancelled: parsed.cancelled, titles: parsed.titles });
            } catch (error) {
                console.warn("[native-dialog] Invalid dialog helper response: " + errMessage(error));
                finish(undefined);
            }
        });
    });
}

export interface NativeDialogSnapshot {
    open: boolean;
    kind?: NativeDialogKind;
    title?: string;
}

export async function getNativeDialogState(browserWindow: BrowserWindow | undefined): Promise<NativeDialogSnapshot> {
    if (!browserWindow || browserWindow.isDestroyed()) return { open: false };
    const state = activeDialogs.get(browserWindow);
    const activeKind = state?.activeKinds.keys().next().value as NativeDialogKind | undefined;
    if (!activeKind) return { open: false };
    if (!isWindows) return { open: true, kind: activeKind };
    const result = await runDialogCommand(["dialog-info", ownerHwnd(browserWindow)]);
    return {
        open: true,
        kind: activeKind,
        ...(result?.titles[0] && !state?.hiddenTitles ? { title: result.titles[0] } : {}),
    };
}

export async function cancelNativeDialogs(browserWindow: BrowserWindow): Promise<NativeDialogCommandResult> {
    const state = activeDialogs.get(browserWindow);
    for (const controller of state?.messageBoxControllers ?? []) controller.abort();
    if (browserWindow.isDestroyed()) return { cancelled: 0, titles: [] };
    if (!isWindows) {
        return { cancelled: 0, titles: [], reason: "Native dialog cancellation is not available on this platform." };
    }
    const result = await runDialogCommand(["dialog-cancel", ownerHwnd(browserWindow)]);
    if (!result) return { cancelled: 0, titles: [] };
    return state?.hiddenTitles ? { ...result, titles: [] } : result;
}

export async function getNativeDialogAttention(
    browserWindow: BrowserWindow | undefined,
    windowIndex?: number,
): Promise<ICallAttention | undefined> {
    if (!browserWindow || windowIndex === undefined) return undefined;
    const state = await getNativeDialogState(browserWindow);
    if (!state.open || !state.kind) return undefined;
    const dialogName = state.kind === "messageBox" ? "messageBox" : state.kind;
    if (!isWindows) {
        return {
            text: "Attention: a native " + dialogName + " dialog is open in window " + windowIndex
                + "; native dialog cancellation is not available on this platform. Close the dialog manually.",
            items: [{ kind: "native", windowIndex }],
        };
    }
    const title = state.title ? " (title: " + state.title + ")" : "";
    return {
        text: "Attention: a native " + dialogName + " dialog is open in window " + windowIndex
            + title + "; call windows[" + windowIndex + "].nativeDialog.dismiss() to cancel it.",
        items: [{ kind: "native", windowIndex, ...(state.title ? { title: state.title } : {}) }],
    };
}
