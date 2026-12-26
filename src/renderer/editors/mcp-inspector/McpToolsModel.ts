import { TOneState } from "../../core/state/state";
import { errMessage } from "../../../shared/utils";
import { McpSession } from "./McpSession";
import { argumentValue, readArgumentType } from "./argument-schema";
import { readAllPages } from "./mcp-list-pages";

export interface McpToolInfo {
    name: string;
    description: string;
    inputSchema: { type: "object"; properties?: Record<string, unknown>; required?: string[] };
    annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
}

export interface McpToolResult {
    content: McpToolResultContent[];
    isError?: boolean;
    durationMs: number;
}

export type McpToolResultContent =
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
    | { type: "resource"; resource: { uri: string; mimeType?: string; text?: string } }
    | { type: "resource_link"; uri: string; name: string };

export interface McpToolsPanelState {
    tools: McpToolInfo[];
    selectedToolName: string;
    toolCallLoading: boolean;
    toolResult: McpToolResult | null;
    toolArgs: Record<string, string>;
}

export const getDefaultToolsPanelState = (): McpToolsPanelState => ({
    tools: [], selectedToolName: "", toolCallLoading: false, toolResult: null, toolArgs: {},
});

const SHOWN_CONTENT = new Set(["text", "image", "resource", "resource_link"]);

/** The blocks the Inspector shows: another kind is described as text, and a result that is only structured shows that. */
function shownContent(result: Record<string, unknown>): McpToolResultContent[] {
    const blocks = (result.content ?? []) as Array<{ type: string; mimeType?: string; data?: string }>;
    const content = blocks.map((block): McpToolResultContent => {
        if (SHOWN_CONTENT.has(block.type)) return block as McpToolResultContent;
        const { type, mimeType, data } = block;
        return { type: "text", text: JSON.stringify({ type, mimeType, base64Length: data?.length }, null, 2) };
    });
    if (content.length === 0 && result.structuredContent !== undefined) {
        content.push({ type: "text", text: JSON.stringify(result.structuredContent, null, 2) });
    }
    return content;
}

export class McpToolsModel {
    readonly state = new TOneState<McpToolsPanelState>(getDefaultToolsPanelState());
    private _selectionGeneration = 0;

    constructor(private readonly session: McpSession) {}

    loadTools = async (): Promise<void> => {
        const ctx = this.session.begin();
        if (!ctx) return;
        await this.session.request(ctx, "tools/list", null, (client) => readAllPages("tools", (params) => client.listTools(params)), {
            onSuccess: (result) => {
                const tools: McpToolInfo[] = (result.tools || []).map((t) => ({
                    name: t.name,
                    description: t.description || "",
                    inputSchema: t.inputSchema as McpToolInfo["inputSchema"],
                    annotations: t.annotations,
                }));
                this.state.update((s) => {
                    s.tools = tools;
                    s.selectedToolName = tools.length > 0 ? tools[0].name : "";
                    s.toolResult = null;
                    s.toolArgs = {};
                });
            },
            onError: (error) => this.session.reportListFailures(this.session.listFailure("tools", "tools/list", error)),
        });
    };

    selectTool = (name: string): void => {
        this._selectionGeneration += 1;
        this.state.update((s) => {
            s.selectedToolName = name;
            s.toolCallLoading = false;
            s.toolResult = null;
            s.toolArgs = {};
        });
    };

    setToolArg = (name: string, value: string): void => {
        this.state.update((s) => { s.toolArgs = { ...s.toolArgs, [name]: value }; });
    };

    callTool = async (): Promise<void> => {
        const ctx = this.session.begin();
        if (!ctx) return;
        const ts = this.state.get();
        const tool = ts.tools.find((t) => t.name === ts.selectedToolName);
        if (!tool) return;
        const toolSelectionGeneration = this._selectionGeneration;
        const args: Record<string, unknown> = {};
        for (const [key, text] of Object.entries(ts.toolArgs)) {
            if (!text) continue;
            args[key] = argumentValue(readArgumentType(tool.inputSchema.properties?.[key], tool.inputSchema), text);
        }
        this.state.update((s) => { s.toolCallLoading = true; s.toolResult = null; });
        const callParams = { name: tool.name, arguments: args };
        await this.session.request(ctx, "tools/call", callParams, (client) => client.callTool(callParams), {
            guard: () => toolSelectionGeneration === this._selectionGeneration
                && this.state.get().selectedToolName === tool.name,
            onSuccess: (result, durationMs) => {
                this.state.update((s) => {
                    s.toolCallLoading = false;
                    s.toolResult = {
                        content: shownContent(result),
                        isError: result.isError as boolean | undefined,
                        durationMs,
                    };
                });
            },
            onError: (err, durationMs) => {
                this.state.update((s) => {
                    s.toolCallLoading = false;
                    s.toolResult = {
                        content: [{ type: "text", text: errMessage(err) }],
                        isError: true,
                        durationMs,
                    };
                });
            },
        });
    };
}
