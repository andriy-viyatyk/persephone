import { EditorId } from "../../../shared/editor-ids";
import { editorRegistry } from "../base/editorRegistry";
import { McpInspectorEditorModel } from "./McpInspectorEditorModel";
import type { PagesModel } from "../../api/pages/PagesModel";
import type { PageModel } from "../../api/pages/PageModel";

export async function showMcpInspectorPage(
    model: PagesModel,
    options?: { url?: string; name?: string; autoConnect?: boolean },
): Promise<PageModel> {
    const editor = await editorRegistry.createEditor(EditorId.mcpView);
    if (!(editor instanceof McpInspectorEditorModel)) {
        throw new Error("MCP inspector editor was not created");
    }
    if (options?.url || options?.name) {
        editor.state.update((state) => {
            if (options.url) state.url = options.url;
            if (options.name) state.connectionName = options.name;
        });
    }
    const page = model.lifecycle.addPage(editor, undefined, undefined, { sourceSession: false });
    // Auto-connect (HTTP transport is the default state) — fire-and-forget so
    // the page opens immediately and shows the "connecting" state itself.
    if (options?.autoConnect && options.url) void editor.connect();
    return page;
}
