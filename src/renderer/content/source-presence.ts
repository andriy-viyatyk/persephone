import type { IContentPipe } from "../api/types/io.pipe";
import { fs as appFs } from "../api/fs";
import { isVirtualPath } from "../core/utils/file-path";
import { FileProvider } from "./providers/FileProvider";

/** Missing for sure. A path that cannot be judged is not missing. */
export async function isSourceMissing(path: string, pipe?: IContentPipe): Promise<boolean> {
    if (isVirtualPath(path)) return false;
    try {
        if (await appFs.exists(path)) return false;
        const stat = await (pipe?.provider ?? new FileProvider(path)).stat?.();
        return !stat?.exists;
    } catch {
        return false;
    }
}
