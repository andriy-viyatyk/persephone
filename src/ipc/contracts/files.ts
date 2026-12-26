import type { TimeoutExemptions } from "../timeout-exemptions";
import type {
    CommonFolder,
    OpenFileDialogParams,
    OpenFolderDialogParams,
    SaveFileDialogParams,
} from "../api-param-types";
import type { LaunchInput } from "../../shared/launch-input";
import type { EventObject } from "./event-object";

/** Why an item cannot go to the Recycle Bin / Trash. */
export type TrashRefusal = "network" | "unsupported-drive" | "bin-disabled" | "too-large" | "unsafe-name" | "check-failed" | "failed";
export type TrashOutcome =
    | { status: "moved" }
    | { status: "missing" }
    /** Nothing was passed to the OS or the OS refused; `detail` is the raw message, for logs and errors only. */
    | { status: "unavailable"; reason: TrashRefusal; detail?: string }
    /** The OS did not answer in time; it may still move the item later. */
    | { status: "no-answer" };

export interface FilesApi {
    /** Moves a local file or folder to the Recycle Bin (Trash), or says why not. Never deletes permanently on purpose. */
    moveToTrash: (path: string) => Promise<TrashOutcome>;
    showOpenFileDialog: (
            params: OpenFileDialogParams
        ) => Promise<string[] | undefined>;
    showSaveFileDialog: (
            params: SaveFileDialogParams
        ) => Promise<string | undefined>;
    showOpenFolderDialog: (
            params: OpenFolderDialogParams
        ) => Promise<string[] | undefined>;
    getCommonFolder: (folder: CommonFolder) => Promise<string>;
    showItemInFolder: (path: string) => Promise<void>;
    showFolder: (path: string) => Promise<void>;
    openPath: (path: string, boardRoot?: string) => Promise<string>;
    getStartupInputs: () => Promise<LaunchInput[]>;
    getFileIcon: (filePath: string) => Promise<string>;
}

export interface FilesEvents {
    eOpenFile: EventObject<string>;
    eOpenDiff: EventObject<{ firstPath: string; secondPath: string }>;
    eOpenExternalUrl: EventObject<string>;
}


export const fileTimeoutExemptions = {
    moveToTrash: "Main bounds the wait for the OS shell itself.",
    showSaveFileDialog: "Native dialog waits for user choice or cancellation.",
    openPath: "OS shell completion has no request-level bound.",
    showOpenFolderDialog: "Native dialog waits for user choice or cancellation.",
    showOpenFileDialog: "Native dialog waits for user choice or cancellation.",
} satisfies TimeoutExemptions<FilesApi>;
