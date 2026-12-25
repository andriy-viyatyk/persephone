/**
 * The folder names of a board version swap, and the repair of a swap that was cut off. Imports only file
 * helpers, so the install registry can use it without a cycle.
 */
import { errMessage } from "../../../shared/utils";
import { fpDirname, fpJoin } from "../../core/utils/file-path";
import { fs } from "../fs";
import { readBoardManifest } from "./board-manifest-io";

/** Where a new version is extracted before it takes the board's place. */
export const boardStagingName = (id: string, installId: string): string => `.${id}.staging-${installId}`;

/** Where the old version waits while the new one takes its place. */
export const boardBackupName = (id: string, installId: string): string => `.${id}.old-${installId}`;

/**
 * A version swap ends between its two renames: no board at `root`, and both its folders beside it. The staging
 * folder is the proof: a backup that only could not be deleted has none, so it never brings a deleted board back.
 * "blocked" means the folder is still to be put back, so the record must be kept.
 */
export async function recoverCutOffSwap(id: string, root: string): Promise<"restored" | "blocked" | "none"> {
    try {
        if (await fs.exists(root)) return "none";
        const parent = fpDirname(root);
        const folders = new Set((await fs.listDirWithTypes(parent)).filter((item) => item.isDirectory)
            .map((item) => item.name));
        const backupPrefix = boardBackupName(id, "");
        const cutOff: string[] = [];
        for (const name of folders) {
            if (!name.startsWith(backupPrefix)) continue;
            const installId = name.slice(backupPrefix.length);
            if (folders.has(boardStagingName(id, installId))
                && await readBoardManifest(fpJoin(parent, name))) cutOff.push(installId);
        }
        // Two cut-off swaps say nothing about which version the user had.
        if (cutOff.length !== 1) return "none";
        await fs.rename(fpJoin(parent, boardBackupName(id, cutOff[0])), root);
        const staging = fpJoin(parent, boardStagingName(id, cutOff[0]));
        try { await fs.removeDir(staging, true); }
        catch (error) { console.warn(`Could not remove the staging folder ${staging}: ${errMessage(error)}`); }
        return "restored";
    } catch (error) {
        console.warn(`Could not restore the cut-off version swap of board ${id}: ${errMessage(error)}`);
        return "blocked";
    }
}
