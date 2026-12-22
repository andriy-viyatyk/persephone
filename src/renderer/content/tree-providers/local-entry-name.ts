import { isValidTreeEntryName } from "../../../shared/board/board-tree-path";
import { isWindows } from "../../../shared/platform";

/** Throws when `name` cannot name a new file or folder on the local file system. */
export function assertLocalEntryName(name: string): void {
    if (!isValidTreeEntryName(name)) {
        throw new Error(`Invalid target name: ${name}`);
    }
    // eslint-disable-next-line no-control-regex -- Windows forbids ASCII control characters in file names.
    if (isWindows && (/[:<>"|?*\x00-\x1f]/.test(name) || /[ .]$/.test(name)
        || /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name))) {
        throw new Error(`Invalid Windows target name: ${name}`);
    }
}
