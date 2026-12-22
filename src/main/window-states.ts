import fs from "node:fs";
import path from "node:path";
import { openFilesNameTemplate } from "../shared/constants";
import { keepAsideSync, readDataFileSync, renameWithRetrySync, type DataRead } from "../shared/node/durable-file";
import { WindowState } from "../shared/types";
import { errMessage } from "../shared/utils";
import { dataFileNotices } from "./data-file-notices";
import { getDataFolder } from "./utils";

function parseWindowState(content: Buffer): WindowState {
    const state: unknown = JSON.parse(content.toString("utf8"));
    if (!state || typeof state !== "object" || !Array.isArray((state as { pages?: unknown }).pages)) {
        throw new Error("The window state has no page list.");
    }
    return state as WindowState;
}

class WindowStates {
    /** A read never moves a file and never reports. */
    getState = (windowIndex: number, options?: { retry?: boolean }): DataRead<WindowState> => {
        return readDataFileSync(this.windowFileName(windowIndex), parseWindowState, options);
    }

    /** Delete a window's state. An unreadable file is kept aside instead; a locked one is left. Never throws. */
    deleteState = (windowIndex: number): void => {
        const filePath = this.windowFileName(windowIndex);
        try {
            const state = this.getState(windowIndex);
            if (state.status === "ok") {
                fs.unlinkSync(filePath);
            } else if (state.status === "invalid") {
                const copy = keepAsideSync(filePath, state.content);
                if (copy) dataFileNotices.report("main.dataResetWindowSession", { copy });
            }
        } catch (error) {
            console.warn(`Window state ${windowIndex} was not removed: ${errMessage(error)}`);
        }
    }

    /** Give the state of `oldIndex` to `newIndex`. `false` when the files stay as they are. */
    changeIndex = (oldIndex: number, newIndex: number): boolean => {
        const oldFilePath = this.windowFileName(oldIndex);
        const newFilePath = this.windowFileName(newIndex);
        this.deleteState(newIndex);
        if (fs.existsSync(newFilePath)) return false;
        if (fs.existsSync(oldFilePath)) {
            try {
                renameWithRetrySync(oldFilePath, newFilePath);
            } catch (error) {
                console.warn(`Window state ${oldIndex} was not renumbered: ${errMessage(error)}`);
                return false;
            }
        }
        return true;
    }

    private windowFileName = (windowIndex: number): string => {
        return path.join(getDataFolder(), openFilesNameTemplate.replace("{windowIndex}", String(windowIndex)));
    }
}

export const windowStates = new WindowStates();
