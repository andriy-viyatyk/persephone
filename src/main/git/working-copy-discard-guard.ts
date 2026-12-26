/** What "Reset" may destroy in a working copy. The check throws before anything is changed. */
import type { Dirent, Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { errMessage } from "../../shared/utils";
import { parseNulList } from "./git-output";
import { runWorkingCopy, withPaths } from "./git-runner";

const SUBMODULE_MODE = "160000";

export interface DiscardPlan {
    /** Links to folders to remove first: Git would follow them into their target. */
    links: string[];
}

interface Selection {
    root: string;
    untracked: ReadonlySet<string>;
    links: Set<string>;
}

function refusal(message: string): Error {
    return new Error(`${message} Nothing was reset.`);
}

/** `lstat`, so a link is seen as a link. Undefined when nothing is there. */
async function entry(file: string): Promise<Stats | undefined> {
    try {
        return await fs.lstat(file);
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return undefined;
        throw error;
    }
}

async function pointsToFolder(link: string): Promise<boolean> {
    try {
        return (await fs.stat(link)).isDirectory();
    } catch {
        return false; // The target is missing: nothing can be destroyed through this link.
    }
}

/** The index mode of each tracked path. Refuses a path that is not in the index or is unmerged. */
async function indexModes(root: string, tracked: string[]): Promise<Map<string, string>> {
    const modes = new Map<string, string>();
    if (!tracked.length) return modes;
    const wanted = new Set(tracked);
    const unmerged = new Set<string>();
    const output = await runWorkingCopy(root, withPaths(["ls-files", "--stage", "-z"], tracked), { mutating: false });
    for (const record of parseNulList(output)) {
        const tab = record.indexOf("\t");
        const name = record.slice(tab + 1);
        if (!wanted.has(name)) continue;
        const [mode, , stage] = record.slice(0, tab).split(" ");
        modes.set(name, mode);
        if (stage !== "0") unmerged.add(name);
    }
    for (const name of tracked) {
        if (!modes.has(name)) throw refusal(`"${name}" is not in the index. Refresh and try again.`);
        if (unmerged.has(name)) throw refusal(`"${name}" is unmerged. Resolve the conflict first.`);
    }
    return modes;
}

/**
 * Every parent of `name` must be a folder. Returns false when there is nothing to look at below a parent:
 * it is missing, or it is a selected file or link that is removed before anything else happens.
 */
async function checkParents(selection: Selection, name: string, segments: string[]): Promise<boolean> {
    for (let length = 1; length < segments.length; length++) {
        const prefix = segments.slice(0, length).join("/");
        const file = path.join(selection.root, prefix);
        const found = await entry(file);
        if (!found) return false;
        if (found.isDirectory()) continue;
        if (!selection.untracked.has(prefix)) {
            throw refusal(`"${prefix}" stands where a folder of "${name}" belongs and was not selected.`);
        }
        if (found.isSymbolicLink() && await pointsToFolder(file)) selection.links.add(prefix);
        return false;
    }
    return true;
}

/** `checkout` removes a whole folder that stands at a file's place, so every file in it must be selected. */
async function checkFolder(selection: Selection, name: string, folder: string): Promise<void> {
    const entries: Dirent[] = await fs.readdir(path.join(selection.root, folder), { withFileTypes: true });
    for (const child of entries) {
        const childName = `${folder}/${child.name}`;
        if (child.isDirectory()) {
            await checkFolder(selection, name, childName);
            continue;
        }
        const folderLink = child.isSymbolicLink() && await pointsToFolder(path.join(selection.root, childName));
        if (folderLink || !selection.untracked.has(childName)) {
            throw refusal(`"${name}" is a folder now and holds "${childName}", which was not selected.`);
        }
    }
}

export async function checkDiscard(root: string, tracked: string[], untracked: string[]): Promise<DiscardPlan> {
    const all = [...tracked, ...untracked];
    try {
        withPaths([], all); // No path may leave the repository, also for the file-system looks below.
    } catch (error) {
        throw refusal(errMessage(error));
    }
    const modes = await indexModes(root, tracked);
    const selection: Selection = { root, untracked: new Set(untracked), links: new Set() };

    for (const name of all) {
        const segments = name.replace(/\/$/, "").split("/");
        if (!await checkParents(selection, name, segments)) continue;
        const relative = segments.join("/");
        const file = path.join(root, relative);
        const found = await entry(file);
        if (!found) continue;
        if (found.isSymbolicLink()) {
            if (await pointsToFolder(file)) selection.links.add(relative);
        } else if (found.isDirectory()) {
            const mode = modes.get(name);
            if (mode === SUBMODULE_MODE) continue; // `checkout` leaves a submodule folder alone.
            if (mode === undefined && await entry(path.join(file, ".git"))) continue; // `clean` leaves a nested repository.
            await checkFolder(selection, name, relative);
        }
    }
    return { links: [...selection.links] };
}
