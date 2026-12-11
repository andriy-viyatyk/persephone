import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import type { IContentPipe } from "../types/io.pipe";
import type { BoardFrameSessionId } from "../../../shared/board/board-ids";
import { isBoardEditorId } from "../../../shared/board/board-editor-id";

export interface IBoardHostEditor {
    readonly boardRoot: string | undefined;
    readonly frameRegistry: {
        isCurrentFrame(tab: string, frame: HTMLIFrameElement): boolean;
    };
    recordBoardThemePreview(frameSessionId: BoardFrameSessionId, generation: number): void;
    readonly pipeUrlEnabled?: boolean;
    resolveStreamPipe?(): Promise<IContentPipe>;
}

export function asBoardHostEditor(editor: EditorModel | null | undefined): IBoardHostEditor | undefined {
    return editor && isBoardEditorId(editor.editorId) ? editor as unknown as IBoardHostEditor : undefined;
}
