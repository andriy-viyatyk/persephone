import { BrowserWindow } from "electron";
import { runNativeHelper } from "../processes/native-helper";
import { errMessage } from "../../shared/utils";
import { isWindows } from "../../shared/platform";
import type { ICallAttention } from "../../shared/mcp-result-type";

export type NativeDialogKind = "file" | "folder" | "messageBox";

interface NativeDialogState {
    activeKinds: Map<NativeDialogKind, number>;
    /** Open boxes whose title no agent may read (it names a private page's origin). */
    hiddenTitles: number;
}

interface NativeDialogCommandResult {
    cancelled: number;
    titles: string[];
    reason?: string;
}

/** `dialog-info` only lists windows and runs on attention checks. */
const DIALOG_INFO_LIMIT_MS = 3000;
/** `dialog-cancel` waits up to 2 s per dialog and sends messages without a limit of their own. */
const DIALOG_CANCEL_LIMIT_MS = 15000;

const activeDialogs = new WeakMap<BrowserWindow, NativeDialogState>();

function beginNativeDialog(browserWindow: BrowserWindow | undefined, kind: NativeDialogKind, hideTitle = false): () => void {
    if (!browserWindow) return () => undefined;
    let state = activeDialogs.get(browserWindow);
    if (!state) {
        state = { activeKinds: new Map(), hiddenTitles: 0 };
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
        if (currentState.activeKinds.size === 0) {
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

function ownerHwnd(browserWindow: BrowserWindow): string {
    return browserWindow.getNativeWindowHandle().readBigUInt64LE(0).toString(10);
}

async function runDialogCommand(args: string[], timeoutMs: number): Promise<NativeDialogCommandResult | undefined> {
    const result = await runNativeHelper(args, { timeoutMs });
    if (result.kind !== "exited" || result.code !== 0) return undefined;
    try {
        const parsed = JSON.parse(result.stdout.toString("utf8")) as Partial<NativeDialogCommandResult>;
        if (typeof parsed.cancelled !== "number" || !Array.isArray(parsed.titles)
            || !parsed.titles.every(title => typeof title === "string")) {
            return undefined;
        }
        return { cancelled: parsed.cancelled, titles: parsed.titles };
    } catch (error) {
        console.warn("[native-dialog] Invalid dialog helper response: " + errMessage(error));
        return undefined;
    }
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
    const result = await runDialogCommand(["dialog-info", ownerHwnd(browserWindow)], DIALOG_INFO_LIMIT_MS);
    return {
        open: true,
        kind: activeKind,
        ...(result?.titles[0] && !state?.hiddenTitles ? { title: result.titles[0] } : {}),
    };
}

export async function cancelNativeDialogs(browserWindow: BrowserWindow): Promise<NativeDialogCommandResult> {
    const state = activeDialogs.get(browserWindow);
    if (browserWindow.isDestroyed()) return { cancelled: 0, titles: [] };
    if (!isWindows) {
        return { cancelled: 0, titles: [], reason: "Native dialog cancellation is not available on this platform." };
    }
    const result = await runDialogCommand(["dialog-cancel", ownerHwnd(browserWindow)], DIALOG_CANCEL_LIMIT_MS);
    if (!result) return { cancelled: 0, titles: [], reason: "The dialog helper did not finish." };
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
