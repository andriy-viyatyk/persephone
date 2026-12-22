import { fpIsInside } from "../../core/utils/file-path";

/**
 * Defense-in-depth path-containment guard: refuse any install/staging path that resolves outside
 * its intended parent folder. The catalog `id` is already charset-validated in the main service
 * (`isSafeBoardId`), so this should never trip in practice — but building a filesystem path from a
 * network-supplied `id` warrants a second, local barrier regardless of who the caller is.
 */
export function assertContained(parent: string, child: string): void {
    if (!fpIsInside(parent, child)) throw new Error(`Refusing to write board files outside the boards folder: ${child}`);
}
