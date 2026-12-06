import { EditorFacadeBase } from "./EditorFacadeBase";
import type { IArchiveEditor, IArchiveEntry } from "../../api/types/archive-editor";
import type { ArchiveEditor } from "../../editors/archive/ArchiveEditor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";

const ARCHIVE_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "archive-refresh", purpose: "Refresh the entry tree.", where: "archive toolbar, after Collapse all" },
    { name: "archive-collapse-all", purpose: "Collapse all tree folders.", where: "archive toolbar, left" },
];

const ARCHIVE_MEMBERS: readonly IAiMember[] = [
    { name: "archivePath", kind: "property", summary: "Archive file path; undefined while not loaded." },
    { name: "selectedEntryHref", kind: "property", summary: "Selected entry href, or undefined." },
    { name: "listEntries", kind: "method", signature: "listEntries(): Promise<IArchiveEntry[] | undefined>", summary: "Metadata of all entries ([] for an empty archive); no entry contents." },
    { name: "openEntry", kind: "method", signature: "openEntry(innerPath)", summary: "Open an entry by its archive-relative path in a page." },
    { name: "extractTo", kind: "method", signature: "extractTo(targetDir)", summary: "Extract every entry into targetDir.", caution: "writes files to disk" },
];

const ARCHIVE_HELP = `Encrypted archives are not supported (no password option); reader errors are thrown.
The archive sidebar panel is under page.panels.`;

export class ArchiveEditorFacade extends EditorFacadeBase<ArchiveEditor> implements IAiVisible, IArchiveEditor {
    constructor(
        private readonly editor: ArchiveEditor,
        readonly id: "archive-view",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "ArchiveEditor",
            summary: "Archive entry listing, opening and extraction.",
            members: ARCHIVE_MEMBERS,
            identitySummaries: { id: "Editor id: archive-view.", name: "Editor display name." },
            identityIndex: 0,
            help: ARCHIVE_HELP,
            elements: ARCHIVE_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => ({
                kind: "ArchiveEditor",
                id: this.id,
                name: this.name,
                archivePath: this.archivePath,
                selectedEntryHref: this.selectedEntryHref,
            }),
        });
    }

    get archivePath(): string | undefined {
        return this.editor.page && this.editor.treeProvider
            ? this.editor.treeProvider.sourceUrl
            : undefined;
    }

    get selectedEntryHref(): string | undefined {
        return this.archivePath ? this.editor.selectionState.get().selectedHref ?? undefined : undefined;
    }

    listEntries(): Promise<IArchiveEntry[] | undefined> {
        return this.editor.listEntries().then(entries => entries?.map(entry => ({ ...entry })));
    }

    openEntry(innerPath: string): Promise<void> {
        this.requireArchive();
        return this.editor.openEntry(innerPath);
    }

    extractTo(targetDir: string): Promise<void> {
        this.requireArchive();
        return this.editor.extractTo(targetDir);
    }

    private requireArchive(): void {
        if (!this.editor.page || !this.editor.treeProvider) {
            throw new Error("Archive action unavailable: no page host or archive loaded.");
        }
    }
}
