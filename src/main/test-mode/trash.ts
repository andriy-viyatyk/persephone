import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { isTestInstance } from "./instance-options";

/** Folder under the profile's user data where a test instance moves deleted items. */
const TEST_TRASH_FOLDER = "test-trash";
/** Items with this name prefix go to the real Recycle Bin, so one test can cover it. */
const REAL_BIN_PREFIX = "persephone-ui-test-bin-";

let counter = 0;

/**
 * Test instances (`--test-instance`) move deleted items into `<userData>/test-trash/` so a test run does not fill the
 * user's Recycle Bin. Returns false outside test mode and for names that ask for the real bin.
 */
export async function testInstanceTrash(target: string): Promise<boolean> {
    if (!isTestInstance() || path.basename(target).startsWith(REAL_BIN_PREFIX)) return false;
    const folder = path.join(app.getPath("userData"), TEST_TRASH_FOLDER);
    await fs.promises.mkdir(folder, { recursive: true });
    await fs.promises.rename(target, path.join(folder, `${Date.now()}-${++counter}-${path.basename(target)}`));
    return true;
}
