import type {
    IMcpInspectorEditor,
    IMcpPromptMessageContentSnapshot,
    IMcpPromptMessageSnapshot,
    IMcpPromptSnapshot,
    IMcpResourceContentSnapshot,
    IMcpResourceSnapshot,
    IMcpResourceTemplateSnapshot,
    IMcpToolAnnotationsSnapshot,
    IMcpToolInputSchemaSnapshot,
    IMcpToolResultContentSnapshot,
    IMcpToolResultSnapshot,
    IMcpToolSnapshot,
} from "../../api/types/mcp-inspector-editor";
import type {
    McpInspectorEditorModel,
    McpPanelId,
} from "../../editors/mcp-inspector/McpInspectorEditorModel";
import type {
    McpPromptInfo,
    McpPromptMessage,
    McpPromptMessageContent,
} from "../../editors/mcp-inspector/McpPromptsModel";
import type {
    McpResourceInfo,
    McpResourceTemplateInfo,
} from "../../editors/mcp-inspector/McpResourcesModel";
import type {
    McpToolInfo,
    McpToolResult,
    McpToolResultContent,
} from "../../editors/mcp-inspector/McpToolsModel";
import type { IAiElementDeclaration, IAiMember, IAiVisible, IAiVisionDescriptor } from "ai-vision";
import { ElementEditorFacade } from "./ElementEditorFacade";
import { assertValueType } from "../../../shared/value-type";

const MCP_INSPECTOR_ELEMENTS: readonly IAiElementDeclaration[] = [
    { name: "mcp-transport", purpose: "HTTP / stdio transport.", where: "connection bar" },
    { name: "mcp-saved-connections", purpose: "Saved connections.", where: "connection bar, left" },
    { name: "mcp-url", purpose: "HTTP endpoint.", where: "connection bar, for HTTP" },
    { name: "mcp-command", purpose: "Stdio command.", where: "connection bar, for stdio" },
    { name: "mcp-args", purpose: "Stdio arguments.", where: "connection bar, after the command" },
    { name: "mcp-connect", purpose: "Connect / Disconnect.", where: "connection bar, right" },
    { name: "mcp-panel-switch", purpose: "Info, Tools, Resources, Prompts, History.", where: "server status bar" },
    { name: "mcp-call-tool", purpose: "Call the selected tool.", where: "Tools panel, beside the arguments" },
    { name: "mcp-read-resource", purpose: "Read the selected resource or template.", where: "Resources panel" },
    { name: "mcp-get-prompt", purpose: "Get the selected prompt.", where: "Prompts panel" },
    { name: "mcp-open-history", purpose: "Open history in Log View.", where: "History panel" },
    { name: "mcp-clear-history", purpose: "Clear history.", where: "History panel, after Open in Log View" },
];

const MCP_INSPECTOR_MEMBERS: readonly IAiMember[] = [
    { name: "connectionStatus", kind: "property", summary: "\"disconnected\" | \"connecting\" | \"connected\" | \"error\"." },
    { name: "serverName", kind: "property", summary: "Server name; empty when disconnected." },
    { name: "serverTitle", kind: "property", summary: "Server title, or empty." },
    { name: "serverVersion", kind: "property", summary: "Server version; empty when disconnected." },
    { name: "serverDescription", kind: "property", summary: "Server description, or empty." },
    { name: "serverWebsiteUrl", kind: "property", summary: "Server website URL, or empty." },
    { name: "instructions", kind: "property", summary: "Server instructions from initialization." },
    { name: "errorMessage", kind: "property", summary: "Connection error, a transport warning, or a failed list request; else empty." },
    { name: "transportType", kind: "property", writable: true, summary: "\"http\" or \"stdio\"." },
    {
        name: "url", kind: "property", writable: true, summary: "HTTP server URL, without credentials.",
        help: "Never put basic-auth, query credentials or tokens in it; ask the user to enter credentials or headers in the Inspector UI.",
    },
    { name: "command", kind: "property", summary: "Stdio command; read-only here." },
    { name: "args", kind: "property", summary: "Stdio arguments; read-only here; may contain credentials." },
    { name: "connectionName", kind: "property", writable: true, summary: "Connection display name." },
    { name: "connect", kind: "method", signature: "connect()", summary: "Connect with the current settings.", caution: "contacts the server or starts its stdio process" },
    { name: "disconnect", kind: "method", signature: "disconnect()", summary: "Disconnect." },
    { name: "historyCount", kind: "property", summary: "Number of recorded requests." },
    {
        name: "history", kind: "property", summary: "Recorded requests: { direction, method, params, result, error, durationMs, timestamp }[].",
        help: "Entries hold full payloads; a large history is truncated unless the call sets a higher maxLength.",
    },
    { name: "clearHistory", kind: "method", signature: "clearHistory()", summary: "Clear the recorded history.", caution: "deletes the history" },
    { name: "showHistory", kind: "method", signature: "showHistory()", summary: "Open the history in a new Log View page." },
    { name: "activePanel", kind: "property", summary: "Active panel id." },
    { name: "availablePanels", kind: "property", summary: "Panel ids the server offers, in switcher order." },
    { name: "tools", kind: "property", summary: "Server tools with input schemas." },
    { name: "selectedTool", kind: "property", summary: "Selected tool." },
    { name: "toolResult", kind: "property", summary: "Result of the last tool call." },
    { name: "toolCallLoading", kind: "property", summary: "Whether a tool call is running." },
    { name: "resources", kind: "property", summary: "Server resources." },
    { name: "resourceTemplates", kind: "property", summary: "Server resource templates." },
    { name: "selectedResource", kind: "property", summary: "Selected resource." },
    { name: "selectedResourceTemplate", kind: "property", summary: "Selected resource template." },
    { name: "resourceContent", kind: "property", summary: "Content read for the selected resource." },
    { name: "templateResourceContent", kind: "property", summary: "Content read for the selected template." },
    { name: "resourceReadLoading", kind: "property", summary: "Whether a resource read is running." },
    { name: "templateReadLoading", kind: "property", summary: "Whether a template read is running." },
    { name: "resourceReadError", kind: "property", summary: "Resource read error, or undefined." },
    { name: "templateReadError", kind: "property", summary: "Template read error, or undefined." },
    { name: "prompts", kind: "property", summary: "Server prompts." },
    { name: "selectedPrompt", kind: "property", summary: "Selected prompt." },
    { name: "promptMessages", kind: "property", summary: "Messages of the last prompt get." },
    { name: "promptLoading", kind: "property", summary: "Whether a prompt get is running." },
    { name: "promptError", kind: "property", summary: "Prompt error, or undefined." },
];

// The argument-field locator stays: agents typed into Monaco's hidden textarea (feedback log, EPIC-188 / US-2071).
const MCP_INSPECTOR_HELP = [
    "Panel and selection properties (activePanel through promptError) are undefined unless connected; connected empty lists are [].",
    "No member calls a tool, reads a resource or gets a prompt: select the item, fill its arguments and click mcp-call-tool,",
    "mcp-read-resource or mcp-get-prompt, then read toolResult / resourceContent / promptMessages. Each argument field is",
    "[data-name=\"mcp-arg-<name>\"]; a string field types into its contenteditable [data-type=\"textarea\"]; object and array arguments are Monaco editors.",
    "Never start an arbitrary process: the stdio command is the user's to set.",
].join("\n");

function copyInputSchema(schema: McpToolInfo["inputSchema"]): IMcpToolInputSchemaSnapshot {
    return {
        type: schema.type,
        ...(schema.properties !== undefined ? { properties: { ...schema.properties } } : {}),
        ...(schema.required !== undefined ? { required: [...schema.required] } : {}),
    };
}

function copyAnnotations(annotations: NonNullable<McpToolInfo["annotations"]>): IMcpToolAnnotationsSnapshot {
    return {
        ...(annotations.title !== undefined ? { title: annotations.title } : {}),
        ...(annotations.readOnlyHint !== undefined ? { readOnlyHint: annotations.readOnlyHint } : {}),
        ...(annotations.destructiveHint !== undefined ? { destructiveHint: annotations.destructiveHint } : {}),
    };
}

function copyTool(tool: McpToolInfo): IMcpToolSnapshot {
    return {
        name: tool.name,
        description: tool.description,
        inputSchema: copyInputSchema(tool.inputSchema),
        ...(tool.annotations !== undefined ? { annotations: copyAnnotations(tool.annotations) } : {}),
    };
}

function copyResourceContent(content: { uri: string; mimeType?: string; text?: string; blob?: string }): IMcpResourceContentSnapshot {
    return {
        uri: content.uri,
        ...(content.mimeType !== undefined ? { mimeType: content.mimeType } : {}),
        ...(content.text !== undefined ? { text: content.text } : {}),
        ...(content.blob !== undefined ? { blob: content.blob } : {}),
    };
}

function copyToolResultContent(content: McpToolResultContent): IMcpToolResultContentSnapshot {
    if (content.type === "resource") {
        return { type: "resource", resource: copyResourceContent(content.resource) };
    }
    if (content.type === "image") {
        return {
            type: "image",
            data: content.data,
            ...(content.mimeType !== undefined ? { mimeType: content.mimeType } : {}),
        };
    }
    if (content.type === "resource_link") {
        return { type: "resource_link", uri: content.uri, name: content.name };
    }
    return { type: "text", text: content.text };
}

function copyToolResult(result: McpToolResult): IMcpToolResultSnapshot {
    return {
        content: result.content.map(copyToolResultContent),
        ...(result.isError !== undefined ? { isError: result.isError } : {}),
        durationMs: result.durationMs,
    };
}

function copyResource(resource: McpResourceInfo): IMcpResourceSnapshot {
    return { ...resource };
}

function copyResourceTemplate(template: McpResourceTemplateInfo): IMcpResourceTemplateSnapshot {
    return { ...template };
}

function copyPrompt(prompt: McpPromptInfo): IMcpPromptSnapshot {
    return {
        name: prompt.name,
        description: prompt.description,
        arguments: prompt.arguments.map((argument) => ({ ...argument })),
    };
}

function copyPromptMessageContent(content: McpPromptMessageContent): IMcpPromptMessageContentSnapshot {
    if (content.type === "resource") {
        return { type: "resource", resource: copyResourceContent(content.resource) };
    }
    if (content.type === "image") {
        return {
            type: "image",
            data: content.data,
            ...(content.mimeType !== undefined ? { mimeType: content.mimeType } : {}),
        };
    }
    if (content.type === "resource_link") {
        return { type: "resource_link", uri: content.uri, name: content.name };
    }
    return { type: "text", text: content.text };
}

function copyPromptMessage(message: McpPromptMessage): IMcpPromptMessageSnapshot {
    return { role: message.role, content: message.content.map(copyPromptMessageContent) };
}

export class McpInspectorFacade extends ElementEditorFacade<McpInspectorEditorModel> implements IAiVisible, IMcpInspectorEditor {
    constructor(private readonly model: McpInspectorEditorModel, readonly id: "mcp-view", readonly name: string) {
        super(id, name, MCP_INSPECTOR_ELEMENTS, { all: true });
        this.setEditor(model);
    }

    get aiVision(): IAiVisionDescriptor {
        return this.describeEditor({
            kind: "McpInspector",
            summary: "MCP Inspector: connect to an MCP server and inspect its tools, resources, prompts and history.",
            members: MCP_INSPECTOR_MEMBERS,
            identitySummaries: { id: "Editor id: mcp-view.", name: "Editor display name." },
            help: MCP_INSPECTOR_HELP,
            summarize: () => this.aiSummary(),
        });
    }

    // -- Connection status (read-only) --------------------------------------

    get connectionStatus(): string { return this.model.state.get().connectionStatus; }
    get serverName(): string { return this.model.state.get().serverName; }
    get serverTitle(): string { return this.model.state.get().serverTitle; }
    get serverVersion(): string { return this.model.state.get().serverVersion; }
    get serverDescription(): string { return this.model.state.get().serverDescription; }
    get serverWebsiteUrl(): string { return this.model.state.get().serverWebsiteUrl; }
    get instructions(): string { return this.model.state.get().instructions; }
    get errorMessage(): string { return this.model.state.get().errorMessage; }

    // -- Connection parameters (read/write, except process configuration) ---

    get transportType(): string { return this.model.state.get().transportType; }
    set transportType(value: string) {
        assertValueType("transportType", value, "string");
        if (value !== "http" && value !== "stdio") throw new TypeError('transportType takes "http" or "stdio".');
        this.model.setTransportType(value);
    }

    get url(): string { return this.model.state.get().url; }
    set url(value: string) {
        assertValueType("url", value, "string");
        this.model.setUrl(value);
    }

    // These remain readable for compatibility, but cannot be changed by an agent: with a writable
    // transportType and connect(), a new command line would otherwise spawn an arbitrary process.
    get command(): string { return this.model.state.get().command; }
    get args(): string { return this.model.state.get().args; }

    get connectionName(): string { return this.model.state.get().connectionName; }
    set connectionName(value: string) {
        assertValueType("connectionName", value, "string");
        this.model.setConnectionName(value);
    }

    // -- Connection actions --------------------------------------------------

    connect(): Promise<void> { return this.model.connect(); }
    disconnect(): Promise<void> { return this.model.disconnect(); }

    // -- History --------------------------------------------------------------

    get historyCount(): number { return this.model.historyCount; }
    get history(): IMcpInspectorEditor["history"] { return this.model.history as IMcpInspectorEditor["history"]; }
    clearHistory(): void { this.model.clearHistory(); }
    showHistory(): Promise<void> { return this.model.showHistory(); }

    // -- Connected panel state (read-only snapshots) ------------------------

    get activePanel(): McpPanelId | undefined {
        const state = this.connectedState;
        return state?.activePanel;
    }

    get availablePanels(): readonly McpPanelId[] | undefined {
        if (!this.connectedState) return undefined;
        return this.model.availablePanels;
    }

    get tools(): readonly IMcpToolSnapshot[] | undefined {
        if (!this.connectedState) return undefined;
        return this.model.tools.state.get().tools.map(copyTool);
    }

    get selectedTool(): IMcpToolSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.tools.state.get();
        const tool = state.tools.find((item) => item.name === state.selectedToolName);
        return tool ? copyTool(tool) : undefined;
    }

    get toolResult(): IMcpToolResultSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const result = this.model.tools.state.get().toolResult;
        return result ? copyToolResult(result) : undefined;
    }

    get toolCallLoading(): boolean | undefined {
        if (!this.connectedState) return undefined;
        return this.model.tools.state.get().toolCallLoading;
    }

    get resources(): readonly IMcpResourceSnapshot[] | undefined {
        if (!this.connectedState) return undefined;
        return this.model.resources.state.get().resources.map(copyResource);
    }

    get resourceTemplates(): readonly IMcpResourceTemplateSnapshot[] | undefined {
        if (!this.connectedState) return undefined;
        return this.model.resources.state.get().templates.map(copyResourceTemplate);
    }

    get selectedResource(): IMcpResourceSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.resources.state.get();
        const resource = state.resources.find((item) => item.uri === state.selectedUri);
        return resource ? copyResource(resource) : undefined;
    }

    get selectedResourceTemplate(): IMcpResourceTemplateSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.resources.state.get();
        const template = state.templates.find((item) => item.uriTemplate === state.selectedTemplateUri);
        return template ? copyResourceTemplate(template) : undefined;
    }

    get resourceContent(): IMcpResourceContentSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.resources.state.get();
        return state.selectedUri && state.readContent ? copyResourceContent(state.readContent) : undefined;
    }

    get templateResourceContent(): IMcpResourceContentSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.resources.state.get();
        return state.selectedTemplateUri && state.templateReadContent
            ? copyResourceContent(state.templateReadContent)
            : undefined;
    }

    get resourceReadLoading(): boolean | undefined {
        if (!this.connectedState) return undefined;
        return this.model.resources.state.get().readLoading;
    }

    get templateReadLoading(): boolean | undefined {
        if (!this.connectedState) return undefined;
        return this.model.resources.state.get().templateReadLoading;
    }

    get resourceReadError(): string | undefined {
        if (!this.connectedState) return undefined;
        return this.model.resources.state.get().readError || undefined;
    }

    get templateReadError(): string | undefined {
        if (!this.connectedState) return undefined;
        return this.model.resources.state.get().templateReadError || undefined;
    }

    get prompts(): readonly IMcpPromptSnapshot[] | undefined {
        if (!this.connectedState) return undefined;
        return this.model.prompts.state.get().prompts.map(copyPrompt);
    }

    get selectedPrompt(): IMcpPromptSnapshot | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.prompts.state.get();
        const prompt = state.prompts.find((item) => item.name === state.selectedPromptName);
        return prompt ? copyPrompt(prompt) : undefined;
    }

    get promptMessages(): readonly IMcpPromptMessageSnapshot[] | undefined {
        if (!this.connectedState) return undefined;
        const state = this.model.prompts.state.get();
        return state.selectedPromptName && state.promptMessages !== null
            ? state.promptMessages.map(copyPromptMessage)
            : undefined;
    }

    get promptLoading(): boolean | undefined {
        if (!this.connectedState) return undefined;
        return this.model.prompts.state.get().getPromptLoading;
    }

    get promptError(): string | undefined {
        if (!this.connectedState) return undefined;
        return this.model.prompts.state.get().promptError || undefined;
    }

    private get connectedState() {
        const state = this.model.state.get();
        return state.connectionStatus === "connected" ? state : undefined;
    }

    private aiSummary(): Record<string, unknown> {
        const state = this.model.state.get();
        const summary: Record<string, unknown> = {
            kind: "McpInspector",
            id: this.id,
            name: this.name,
            connectionStatus: state.connectionStatus,
            serverName: state.serverName,
            historyCount: this.historyCount,
        };
        if (state.connectionStatus !== "connected") return summary;

        const toolsState = this.model.tools.state.get();
        const resourcesState = this.model.resources.state.get();
        const promptsState = this.model.prompts.state.get();
        summary.activePanel = state.activePanel;
        summary.toolCount = toolsState.tools.length;
        summary.resourceCount = resourcesState.resources.length;
        summary.resourceTemplateCount = resourcesState.templates.length;
        summary.promptCount = promptsState.prompts.length;
        if (toolsState.selectedToolName) summary.selectedToolName = toolsState.selectedToolName;
        if (resourcesState.selectedUri) summary.selectedResourceUri = resourcesState.selectedUri;
        if (resourcesState.selectedTemplateUri) summary.selectedResourceTemplateUri = resourcesState.selectedTemplateUri;
        if (promptsState.selectedPromptName) summary.selectedPromptName = promptsState.selectedPromptName;
        return summary;
    }
}
