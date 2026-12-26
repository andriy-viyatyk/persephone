// Cleanup steps that must not hide the test result.
export async function bestEffort(action) {
    try { await action(); } catch { /* Cleanup must not hide the test result. */ }
}

export async function removeFixtureDirectory(ctx, folder) {
    try {
        await ctx.app.fs.removeDir(folder, true);
    } catch {
        // A missing fixture directory is already clean.
    }
}

export async function closePageQuietly(ctx, id) {
    if (!id) return;
    try { await ctx.app.pages.closePage(id); } catch { /* Cleanup must not hide the test result. */ }
}
