import fs from "node:fs/promises";
import path from "node:path";
import { boardZipOmissionPaths } from "../../shared/board/board-checkout";
import { runCatalogGit } from "./catalog-git-runner";

export interface BoardIndexTarget { repo: string; root: string; index: string; pin: string; }

/** Mark only absent, already tracked ZIP omission paths as skip-worktree entries. */
export async function markBoardIndexOmissions(target: Pick<BoardIndexTarget, "repo" | "root" | "index">, manifestText: string): Promise<void> {
    const omissions = boardZipOmissionPaths(manifestText);
    if (!omissions.length) return;
    const tracked = await runCatalogGit(target, ["ls-files", "-z", "--", ...omissions], { noLazyFetch: true });
    const paths = tracked.split("\0").filter(Boolean);
    const missing: string[] = [];
    for (const relative of paths) {
        try { await fs.access(path.join(target.root, relative)); }
        catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") missing.push(relative);
            else throw error;
        }
    }
    if (missing.length) {
        await runCatalogGit(target, ["update-index", "--skip-worktree", "-z", "--stdin"], {
            noLazyFetch: true, input: Buffer.from(`${missing.join("\0")}\0`),
        });
    }
}

/** Build the private board index first, then replace it and move the root pin to the commit. */
export async function installBoardIndexAndPin(target: BoardIndexTarget, commit: string, tree: string, manifestText: string): Promise<void> {
    const temporary = { ...target, index: `${target.index}.${process.pid}.${Date.now()}.link` };
    const backup = `${target.index}.${process.pid}.${Date.now()}.backup`;
    let hadIndex = false;
    let installed = false;
    try {
        try { await fs.copyFile(target.index, backup); hadIndex = true; }
        catch (error) {
            if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
        }
        await runCatalogGit(temporary, ["read-tree", tree], { noLazyFetch: true });
        await markBoardIndexOmissions(temporary, manifestText);
        await fs.mkdir(path.dirname(target.index), { recursive: true });
        await fs.rename(temporary.index, target.index);
        installed = true;
        await runCatalogGit(target, ["update-ref", target.pin, commit], { noLazyFetch: true });
    } catch (error) {
        if (installed) {
            if (hadIndex) await fs.rename(backup, target.index).catch(() => fs.copyFile(backup, target.index));
            else await fs.rm(target.index, { force: true });
        }
        throw error;
    } finally {
        await fs.rm(temporary.index, { force: true }).catch((_error: unknown): undefined => undefined);
        await fs.rm(backup, { force: true }).catch((_error: unknown): undefined => undefined);
    }
}
