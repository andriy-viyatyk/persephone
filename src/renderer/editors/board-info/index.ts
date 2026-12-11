import { TComponentState } from "../../core/state/state";
import {
    BoardInfoEditorModel,
    getDefaultBoardInfoEditorState,
} from "./BoardInfoEditorModel";
import { BoardInfoEditorView } from "./BoardInfoEditorView";
import { defineEditorModule } from "../base/editorRegistry";

/** `id` is the persisted instance id on restore: the page finds its main editor by it (US-2303). */
const createEditor = (id?: string) => new BoardInfoEditorModel(new TComponentState({
    ...getDefaultBoardInfoEditorState(),
    ...(id ? { id } : {}),
}));

export const boardInfoModule = defineEditorModule(BoardInfoEditorModel, {
    createEditor: () => createEditor(),
    View: BoardInfoEditorView,
    restoreFromDescriptor: async (descriptor) => {
        const editor = createEditor(descriptor.id);
        try {
            editor.applyRestoreData(descriptor as unknown as Parameters<typeof editor.applyRestoreData>[0]);
            await editor.restore();
            return editor;
        } catch (error) {
            await editor.dispose();
            throw error;
        }
    },
});

export { BoardInfoEditorModel, getDefaultBoardInfoEditorState } from "./BoardInfoEditorModel";
export type { BoardInfoEditorState } from "./BoardInfoEditorModel";
