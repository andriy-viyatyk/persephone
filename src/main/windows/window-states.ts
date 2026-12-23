import fs from "node:fs";
import path from "node:path";
import { openFilesNameTemplate } from "../../shared/constants";
import {
    keepAsideSync, readDataFileSync, renameWithRetrySync, writeFileAtomicSync, type DataRead,
} from "../../shared/node/durable-file";
import { WindowState } from "../../shared/types";
import { errMessage } from "../../shared/utils";
import { isDepartedPage } from "../../shared/window-state";
import { dataFileNotices } from "../storage/data-file-notices";
import { getDataFolder } from "../core/utils";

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

    /** `getState` without the pages that already belong to another window. */
    readPages = (windowIndex: number, options?: { retry?: boolean }): DataRead<WindowState> => {
        const read = this.getState(windowIndex, options);
        if (read.status !== "ok" || !read.value.pages.some((page) => page?.movingTo !== undefined)) return read;
        const pages = read.value.pages.filter((page) => {
            if (page?.movingTo === undefined) return true;
            const target = this.getState(page.movingTo, options);
            return !isDepartedPage(page, target.status === "ok" ? target.value : undefined);
        });
        return { ...read, value: { ...read.value, pages } };
    }

    /**
     * Drop the entry of a page that moved away, from the file of a window that has no renderer to do it.
     * Never throws.
     */
    removeDeparted = (windowIndex: number, pageId: string): void => {
        try {
            const read = this.getState(windowIndex);
            if (read.status !== "ok") return;
            const pages = read.value.pages.filter((page) => page?.id !== pageId || page.movingTo === undefined);
            if (pages.length === read.value.pages.length) return;
            writeFileAtomicSync(this.windowFileName(windowIndex), JSON.stringify({ ...read.value, pages }, null, 4));
        } catch (error) {
            console.warn(`Window state ${windowIndex} was not updated: ${errMessage(error)}`);
        }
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
        // No file under the old index: a file under the new one may be this window's, renamed by
        // a run that ended before it saved the window list.
        if (!fs.existsSync(oldFilePath)) return true;
        this.deleteState(newIndex);
        if (fs.existsSync(newFilePath)) return false;
        try {
            renameWithRetrySync(oldFilePath, newFilePath);
        } catch (error) {
            console.warn(`Window state ${oldIndex} was not renumbered: ${errMessage(error)}`);
            return false;
        }
        return true;
    }

    private windowFileName = (windowIndex: number): string => {
        return path.join(getDataFolder(), openFilesNameTemplate.replace("{windowIndex}", String(windowIndex)));
    }
}

export const windowStates = new WindowStates();
