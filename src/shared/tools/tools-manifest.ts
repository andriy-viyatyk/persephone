/** Tool definition used by local toolsets and catalog summaries. */
export interface ToolDef {
    name: string;
    description: string;
    inputSchema?: object;
    command: string;
    timeoutMs?: number;
    shell?: string | boolean;
    env?: string[];
    requirements?: string;
    keywords?: string[];
}

export interface ToolsManifest {
    schemaVersion: number;
    name: string;
    version?: string;
    description?: string;
    author?: string;
    keywords?: string[];
    tools: ToolDef[];
}

/** Structural best-effort validation shared by local toolset readers and catalog summaries. */
export function validateToolsManifest(manifest: unknown): { ok: boolean; errors: string[] } {
    const errors: string[] = [];
    if (!manifest || typeof manifest !== "object") return { ok: false, errors: ["Manifest is not an object."] };
    const m = manifest as Record<string, unknown>;
    if (typeof m.schemaVersion !== "number") errors.push("`schemaVersion` must be a number.");
    if (typeof m.name !== "string" || !m.name.trim()) errors.push("`name` must be a non-empty string.");
    if (m.version !== undefined && typeof m.version !== "string") errors.push("`version` must be a string when present.");
    if (!Array.isArray(m.tools)) errors.push("`tools` must be an array.");
    else {
        const seenToolNames = new Set<string>();
        m.tools.forEach((value: unknown, index: number) => {
            if (!value || typeof value !== "object") { errors.push(`tools[${index}] must be an object.`); return; }
            const tool = value as Record<string, unknown>;
            const toolName = typeof tool.name === "string" ? tool.name.trim() : "";
            if (!toolName) errors.push(`tools[${index}].name must be a non-empty string.`);
            else {
                const key = toolName.toLowerCase();
                if (seenToolNames.has(key)) errors.push(`Duplicate tool name "${toolName}" within the toolset.`);
                seenToolNames.add(key);
            }
            if (typeof tool.description !== "string" || !tool.description.trim()) errors.push(`tools[${index}].description must be a non-empty string.`);
            if (typeof tool.command !== "string" || !tool.command.trim()) errors.push(`tools[${index}].command must be a non-empty string.`);
            if (tool.inputSchema !== undefined && (typeof tool.inputSchema !== "object" || tool.inputSchema === null || Array.isArray(tool.inputSchema))) {
                errors.push(`tools[${index}].inputSchema, if present, must be an object.`);
            }
        });
    }
    return { ok: errors.length === 0, errors };
}
