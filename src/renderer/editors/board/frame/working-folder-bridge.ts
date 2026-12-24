import type { BoardEditorModel } from "../BoardEditorModel";
import type { BoardMessageContext } from "./board-host-router";
import type { BoardFrameSession } from "./BoardFrameSession";
import { api } from "../../../../ipc/renderer/api";
import { boardRegistry } from "../../../api/boards/board-registry";
import { getBoardWorkingFolder } from "../model/BoardWorkingFolder";

export class WorkingFolderBridge {
    private readonly workingFolder: ReturnType<typeof getBoardWorkingFolder>;

    constructor(
        private readonly model: BoardEditorModel,
        private readonly boardRoot: string,
        private readonly session: BoardFrameSession,
    ) {
        this.workingFolder = getBoardWorkingFolder(model);
    }

    set(params: { path?: string | null }, context: BoardMessageContext): Promise<void> {
        const mayContact = (path: string) =>
            api.boardMayContact(this.boardRoot, path, this.model.currentFilePath());
        return this.workingFolder.set(params.path, mayContact, context, this.session, () =>
            boardRegistry.isPermitted(this.boardRoot));
    }

    clearGeneration(generation: number): void {
        this.workingFolder.clearGeneration(generation);
    }
}
