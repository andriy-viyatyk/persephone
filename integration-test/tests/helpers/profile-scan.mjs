import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/** The profile folder (userData) of the app under test. */
export async function profileFolder(ctx) {
    return path.dirname(path.dirname(await ctx.app.fs.resolveDataPath("openFiles0.json")));
}

/**
 * Walks every file under `root`. `holding`: files whose content or name has one of `markers` (UTF-8 or
 * UTF-16). `locked`: files the running app keeps to itself, so their content was not seen.
 */
export async function scanProfile(root, markers) {
    const needles = markers.flatMap((marker) => [Buffer.from(marker, "utf8"), Buffer.from(marker, "utf16le")]);
    const holding = new Set();
    const locked = [];
    const walk = async (folder) => {
        for (const entry of await readdir(folder, { withFileTypes: true })) {
            const file = path.join(folder, entry.name);
            const name = path.relative(root, file).replaceAll("\\", "/");
            if (markers.some((marker) => entry.name.includes(marker))) holding.add(name);
            if (entry.isDirectory()) { await walk(file); continue; }
            if (!entry.isFile()) continue;
            try {
                const bytes = await readFile(file);
                if (needles.some((needle) => bytes.includes(needle))) holding.add(name);
            } catch (error) {
                // Chromium removes temporary files while the walk runs.
                if (error.code !== "ENOENT") locked.push(name);
            }
        }
    };
    await walk(root);
    return { holding: [...holding], locked };
}

/**
 * Fails when a file holds a marker, or was locked and is neither an empty-by-design LOCK file, part of
 * the Chromium partition of the test's own ordinary pages, nor Chromium's GPU shader cache.
 */
export async function expectNoMarkersOnDisk(ctx, root, markers) {
    const { holding, locked } = await scanProfile(root, markers);
    ctx.expect(holding.join(", ")).toBe("");
    ctx.expect(locked.filter((name) => !name.endsWith("/LOCK")
        && !name.startsWith("Partitions/browser-default/")
        && !name.startsWith("GPUPersistentCache/")).join(", ")).toBe("");
}
