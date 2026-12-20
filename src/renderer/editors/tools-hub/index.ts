import { TComponentState } from "../../core/state/state";
import { ToolsHubEditor, getDefaultToolsHubEditorState } from "./ToolsHubEditor";
import { ToolsHubEditorView } from "./ToolsHubView";
import { defineEditorModule } from "../base/editorRegistry";

export const toolsHubModule = defineEditorModule(ToolsHubEditor, {
    createEditor: () =>
        new ToolsHubEditor(new TComponentState(getDefaultToolsHubEditorState())),
    View: ToolsHubEditorView,
});

export { ToolsHubEditor, getDefaultToolsHubEditorState, TOOLS_HUB_PAGE_ID } from "./ToolsHubEditor";
export type { ToolsHubEditorState, HubTab, HubTabInput } from "./ToolsHubEditor";
