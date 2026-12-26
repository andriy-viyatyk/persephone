import { BoardEditorModel } from "./BoardEditorModel";

/** Board editor for boards that consume a live pipe without owning a content host. */
export class BoardStreamEditorModel extends BoardEditorModel {
    override get editorKind() {
        return "stream-host" as const;
    }

    override resolveStreamPipe() {
        return this.contentFile.ownPipe(false);
    }

    override async ensureContentPath(): Promise<string | undefined> {
        throw new Error("stream-host boards do not expose a materialized content path.");
    }
}
