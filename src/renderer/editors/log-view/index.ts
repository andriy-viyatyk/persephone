import { TComponentState } from "../../core/state/state";
import { LogViewEditor, defaultLogViewEditorState } from "./LogViewEditor";
import { defineEditorModule } from "../base/editorRegistry";
import { LogViewEditorView } from "./LogViewEditorView";
import { logLogViewDialogAnswered } from "../../scripting/ai-vision/event-log";
import { pages } from "../../api/pages";
import { isPrivateToUser } from "../../api/dialogs/agent-visibility";

export const logViewModule = defineEditorModule(LogViewEditor, {
    createEditor: () =>
        new LogViewEditor(new TComponentState({ ...defaultLogViewEditorState }), {
            reportDialogAnswered: (pageId, dialogId, button) => {
                // The button label of a private page's dialog is page text.
                const page = pageId ? pages.query.findPage(pageId) : undefined;
                logLogViewDialogAnswered(pageId, dialogId, page && isPrivateToUser(page) ? "(hidden)" : button);
            },
        }),
    View: LogViewEditorView,
});

export { LogViewEditor, defaultLogViewEditorState };
export type { LogViewEditorState, LogQueueEvent } from "./LogViewEditor";
