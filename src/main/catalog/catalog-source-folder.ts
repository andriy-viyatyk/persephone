import fs from "node:fs/promises";
import path from "node:path";
import { assertCatalogSourceKey, isCatalogSourceKey } from "../../shared/catalog/catalog-source";
import { errMessage } from "../../shared/utils";
import { getDataFolder } from "../core/utils";

/** A clone folder that holds this file may be deleted once its source is not listed. */
const MARKER = "discard-allowed";

export function sourceFoldersRoot(): string {
    return path.join(getDataFolder(), "board-sources");
}

export function catalogSourceFolder(key: string): string {
    assertCatalogSourceKey(key);
    return path.join(sourceFoldersRoot(), key);
}

/** Prepare the folder of a new source; `true` when this add made it, so that its failure may delete it. */
export async function claimSourceFolderForAdd(key: string, listed: boolean): Promise<boolean> {
    const folder = catalogSourceFolder(key);
    let info = await lstatOrUndefined(folder);
    if (info && await isSourceFolderDisposable(key)) {
        // A listed folder can hold the indexes of installed items: the marker is stale.
        if (listed) {
            await keepSourceFolder(key);
            return false;
        }
        await deleteSourceFolder(key);
        info = undefined;
    }
    if (info) return false;
    await fs.mkdir(sourceFoldersRoot(), { recursive: true });
    await fs.mkdir(folder);
    try {
        await fs.writeFile(path.join(folder, MARKER), "add", { flag: "wx" });
    } catch (error) {
        await fs.rmdir(folder).catch((): undefined => undefined);
        throw error;
    }
    return true;
}

export async function markSourceFolderForRemoval(key: string): Promise<void> {
    const folder = catalogSourceFolder(key);
    if (!(await lstatOrUndefined(folder))?.isDirectory()) return;
    await fs.writeFile(path.join(folder, MARKER), "removal");
}

export async function keepSourceFolder(key: string): Promise<void> {
    const marker = path.join(catalogSourceFolder(key), MARKER);
    if (await lstatOrUndefined(marker)) await fs.rm(marker, { force: true });
}

export async function keepAllSourceFolders(): Promise<void> {
    let entries;
    try { entries = await fs.readdir(sourceFoldersRoot(), { withFileTypes: true }); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || !isCatalogSourceKey(entry.name)) continue;
        try { await keepSourceFolder(entry.name); }
        catch (error) { console.warn(`Could not keep catalog source folder ${entry.name}: ${errMessage(error)}`); }
    }
}

export async function isSourceFolderDisposable(key: string): Promise<boolean> {
    return await lstatOrUndefined(path.join(catalogSourceFolder(key), MARKER)) !== undefined;
}

/** The marker goes last, so that a cut deletion can be finished. */
export async function deleteSourceFolder(key: string): Promise<void> {
    const folder = catalogSourceFolder(key);
    const info = await lstatOrUndefined(folder);
    if (!info) return;
    if (!info.isDirectory()) {
        await fs.rm(folder, { force: true }); // a link is unlinked, not followed
        return;
    }
    for (const name of await fs.readdir(folder)) {
        if (name !== MARKER) await fs.rm(path.join(folder, name), { recursive: true, force: true, maxRetries: 3 });
    }
    await fs.rm(path.join(folder, MARKER), { force: true });
    await fs.rmdir(folder);
}

async function lstatOrUndefined(target: string) {
    try { return await fs.lstat(target); }
    catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw error;
    }
}
