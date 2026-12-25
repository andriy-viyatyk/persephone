import type { ILinkDiffRevision } from "./io.link-data";
import type { IElementHighlights } from "./element-highlights";

/** File Diff editor facade. */
export interface IFileDiffEditor extends IElementHighlights {
    readonly id: "file-diff";
    readonly name: string;
    /** Selected original revision, or undefined while host/revision state is unresolved. */
    readonly from: ILinkDiffRevision | undefined;
    /** Selected modified revision, or undefined while host/revision state is unresolved. */
    readonly to: ILinkDiffRevision | undefined;
    /** Whether the file has staged changes, or undefined while detection is unresolved. */
    readonly hasStaged: boolean | undefined;
    /** Whether the modified revision is read-only, or undefined before `to` resolves. */
    readonly readOnly: boolean | undefined;
}
