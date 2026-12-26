// Cleanup steps of the board extension tests.
import { closeBoardPage, untrustBoard } from "../../helpers/boards.mjs";

export async function removeFixtureTrust(ctx, root) {
    try {
        await untrustBoard(ctx, root);
    } catch {
        // Cleanup must not hide the test result.
    }
}

export async function closeOwnedPage(ctx, pageId) {
    if (!pageId) return;
    try {
        await closeBoardPage(ctx, pageId);
    } catch {
        // Cleanup must not hide the test result.
    }
}
