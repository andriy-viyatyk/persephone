import { EditorFacadeBase } from "./EditorFacadeBase";
import type { IToolsetEditor } from "../../api/types/toolset-editor";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { fpNormalizeForCompare } from "../../core/utils/file-path";
import { toolsTrust } from "../../api/tools/tools-trust";
import { registeredTools } from "../../api/tools/registered-tools";
import type { ToolsetEditorModel } from "../../editors/toolset/ToolsetEditorModel";

const TOOLSET_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "toolset-refresh", purpose: "Refresh the registry and manifest.", where: "toolset header, right" },
    { name: "toolset-open-folder", purpose: "Open the root in Explorer.", where: "action row, first" },
    { name: "toolset-open-log", purpose: "Open the execution log.", where: "action row, after Open Folder" },
];

const TOOLSET_MEMBERS: readonly IAiMember[] = [
    { name: "toolsetRoot", kind: "property", summary: "Absolute root folder of this toolset." },
    { name: "toolsetName", kind: "property", summary: "Name for tools.toolsets[toolsetName] (manifest and tools)." },
    { name: "registered", kind: "property", summary: "Whether the toolset is registered (trusted)." },
    { name: "valid", kind: "property", summary: "Whether the manifest is valid." },
    { name: "errors", kind: "property", summary: "Manifest validation errors; [] when valid." },
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Reload the whole tool registry and this manifest." },
    { name: "openFolder", kind: "method", signature: "openFolder()", summary: "Open the toolset root in an Explorer page." },
    { name: "openLog", kind: "method", signature: "openLog()", summary: "Open the execution log, when one exists." },
];

const TOOLSET_HELP = `Manifest and declared tools are read from tools.toolsets[toolsetName]. Registration is through tools.* and the user's
confirmation; no member here registers or trusts a toolset.`;

export class ToolsetEditorFacade extends EditorFacadeBase<ToolsetEditorModel> implements IAiVisible, IToolsetEditor {
    constructor(
        private readonly editor: ToolsetEditorModel,
        readonly id: "toolset-view",
        readonly name: string,
    ) {
        super(id, name);
        this.setEditor(editor);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "ToolsetEditor",
            summary: "One Agent Tools toolset: identity, registration and manifest validation.",
            members: TOOLSET_MEMBERS,
            identitySummaries: { id: "Editor id: toolset-view.", name: "Editor display name." },
            identityIndex: 0,
            help: TOOLSET_HELP,
            elements: TOOLSET_ELEMENTS,
            highlightOptions: { all: true },
            summarize: () => this.aiSummary(),
        });
    }

    get toolsetRoot(): string | undefined {
        return this.editor.state.get().toolsetRoot;
    }

    get toolsetName(): string | undefined {
        const state = this.editor.state.get();
        if (!state.toolsetRoot) return undefined;
        return canonicalToolsetName(state.toolsetRoot) ?? (state.title || undefined);
    }

    get registered(): boolean | undefined {
        const root = this.toolsetRoot;
        return root ? toolsTrust.isTrusted(root) : undefined;
    }

    get valid(): boolean | undefined {
        return this.toolsetRoot ? this.editor.state.get().valid : undefined;
    }

    get errors(): readonly string[] | undefined {
        const state = this.editor.state.get();
        return state.toolsetRoot && state.errors !== undefined ? [...state.errors] : undefined;
    }

    refresh(): Promise<void> {
        return this.editor.refresh();
    }

    openFolder(): Promise<void> {
        return this.editor.openFolder();
    }

    openLog(): Promise<void> {
        return this.editor.openLog();
    }

    private aiSummary(): Record<string, unknown> {
        const summary: Record<string, unknown> = {
            kind: "ToolsetEditor",
            id: this.id,
            name: this.name,
        };
        if (this.toolsetRoot !== undefined) summary.toolsetRoot = this.toolsetRoot;
        if (this.toolsetName !== undefined) summary.toolsetName = this.toolsetName;
        if (this.registered !== undefined) summary.registered = this.registered;
        if (this.valid !== undefined) summary.valid = this.valid;
        if (this.errors !== undefined) summary.errors = this.errors;
        return summary;
    }
}

function canonicalToolsetName(root: string): string | undefined {
    if (!registeredTools.isInitialized) return undefined;
    const rootKey = fpNormalizeForCompare(root);
    return registeredTools.toolsets.find((toolset) => fpNormalizeForCompare(toolset.root) === rootKey)?.name;
}
