import { ElementEditorFacade } from "./ElementEditorFacade";
import type { IFileDiffEditor } from "../../api/types/file-diff-editor";
import type { IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import type { FileDiffEditor } from "../../editors/file-diff/FileDiffEditor";

const FILE_DIFF_ELEMENTS = [
    { name: "file-diff-picker-from", purpose: "Pick the original revision.", where: "diff toolbar, left" },
    { name: "file-diff-picker-to", purpose: "Pick the modified revision.", where: "diff toolbar, after From" },
    { name: "text-compare-left", purpose: "Compare with the grouped left page.", where: "text toolbar, when available" },
    { name: "text-show-resources", purpose: "Open resources of an HTML file.", where: "text toolbar, for HTML" },
] as const;

const FILE_DIFF_EDITOR_MEMBERS: readonly IAiMember[] = [
    { name: "from", kind: "property", summary: "Original revision; undefined while loading." },
    { name: "to", kind: "property", summary: "Modified revision; undefined while loading." },
    { name: "hasStaged", kind: "property", summary: "Whether the file has staged changes; undefined while loading." },
    { name: "readOnly", kind: "property", summary: "True unless to.kind is \"unstaged\" (the editable working tree)." },
];

const FILE_DIFF_EDITOR_HELP = `The File History panel is page.panels["git-diff-revisions"].`;

export class FileDiffEditorFacade extends ElementEditorFacade<FileDiffEditor> implements IAiVisible, IFileDiffEditor {
    constructor(private readonly editor: FileDiffEditor, readonly id: "file-diff", readonly name: string) {
        super(id, name, FILE_DIFF_ELEMENTS);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "FileDiffEditor",
            summary: "Git file diff between two revisions.",
            members: FILE_DIFF_EDITOR_MEMBERS,
            identitySummaries: { id: "Editor id: file-diff.", name: "Editor display name." },
            identityIndex: 0,
            help: FILE_DIFF_EDITOR_HELP,
            summarize: () => ({
                kind: "FileDiffEditor",
                id: this.id,
                name: this.name,
                from: this.from,
                to: this.to,
                hasStaged: this.hasStaged,
                readOnly: this.readOnly,
            }),
        });
    }

    get from() {
        return this.editor.diffStateReady ? this.editor.state.get().from : undefined;
    }

    get to() {
        return this.editor.diffStateReady ? this.editor.state.get().to : undefined;
    }

    get hasStaged(): boolean | undefined {
        return this.editor.diffStateReady ? this.editor.state.get().hasStaged : undefined;
    }

    get readOnly(): boolean | undefined {
        const to = this.to;
        return to ? to.kind !== "unstaged" : undefined;
    }
}
