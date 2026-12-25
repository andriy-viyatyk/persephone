import { fpNormalizeForCompare } from "../../../core/utils/file-path";
import { registeredTools } from "../../../api/tools/registered-tools";
import type { RegisteredToolset } from "../../../api/tools/registered-tools";
import { executeToolById } from "../../../api/tools/tool-executor";
import type { ToolRunResult } from "../../../api/tools/tool-executor";
import { searchTools } from "../../../api/tools/tool-search";
import { createToolsetWithConsent, refreshToolsets } from "../../../api/tools/toolset-operations";
import type { IAiChild, IAiMember, IAiVisionDescriptor } from "ai-vision";
import { choiceRule, stringRule, validateCallArguments } from "ai-vision";
import { toolsetCatalog } from "../../../api/tools/toolset-catalog";

const REGISTRY_NOT_INITIALIZED = "Agent Tools registry is not initialized.";

const TOOLS_SEARCH_ARGUMENTS = [
    stringRule("query", 'tools.search("grid")', { required: false }),
] as const;

const TOOLS_UNREGISTER_ARGUMENTS = (registeredRoots: readonly string[]) => [
    choiceRule(
        "root",
        registeredRoots,
        'tools.unregisterToolset("C:/path/to/toolset")',
        { expectedType: "string" },
    ),
] as const;

const TOOLS_MEMBERS: readonly IAiMember[] = [
    { name: "catalog", kind: "property", node: true, summary: "Search toolsets available from enabled catalog sources.", help: "Open catalog.search to list releases; catalog.refresh reloads sources. This does not install or trust a toolset." },
    { name: "search", kind: "method", signature: "search(query?, maxResults?)", summary: "List or keyword-search registered tools; \"select:<toolset>/<tool>\" returns one full definition.", help: "A full definition has id, toolset, description, inputSchema?, requirements, env (variable NAMES only), timeoutMs and toolsetRoot." },
    { name: "execute", kind: "method", signature: "execute(toolId, args?) -> ToolRunResult", summary: "Run one registered tool; a failing process is reported in the result, not thrown.", help: "ToolRunResult: ok, error, result | resultText, logs, stderr, exitCode, timedOut, argWarnings, toolsetRoot. The last ##PERSEPHONE_RESULT##<json> stdout line becomes result; without a marker, stdout becomes resultText. ok is false when the toolset is unregistered or removed before or during the run; a running tool is then stopped. inputSchema checks give advisory argWarnings only; the script validates its input. args may be recorded in local tool logs: keep credentials in the toolset's .env, whose values reach only the child process.", caution: "runs a script with the user's privileges" },
    { name: "toolsets", kind: "property", node: true, summary: "Registered toolsets, including invalid and shadowed ones." },
    { name: "createToolset", kind: "method", signature: "createToolset(name, dir)", summary: "Scaffold a toolset and offer registration; only the user's confirmation registers it.", help: "Never grants trust itself and never click the prompt for the user. registered:false means the user declined; the same call can offer it again. registered:true means the user approved and the registry was refreshed.", caution: "writes files; blocks on the user" },
    { name: "unregisterToolset", kind: "method", signature: "unregisterToolset(root)", summary: "Unregister a toolset (root from tools.toolsets); the folder stays.", help: "No confirmation: it only reduces privilege. Its running tools are stopped, in every window. Resolves after the registry rebuild. An unknown or already-unregistered root is rejected with the registered roots listed.", caution: "persists the registration change" },
];

const TOOLSETS_MEMBERS: readonly IAiMember[] = [
    { name: "refresh", kind: "method", signature: "refresh()", summary: "Rebuild the whole registry after editing toolset files (there is no per-toolset refresh)." },
];

const TOOLSET_MEMBERS: readonly IAiMember[] = [
    { name: "name", kind: "property", summary: "Toolset name." },
    { name: "root", kind: "property", summary: "Absolute toolset root." },
    { name: "valid", kind: "property", summary: "Whether the manifest passed validation." },
    { name: "shadowed", kind: "property", summary: "A name collision made it unavailable to execute." },
    { name: "errors", kind: "property", summary: "Validation and collision errors." },
    { name: "manifest", kind: "property", summary: "Parsed manifest, when parsing succeeded." },
    { name: "tools", kind: "property", summary: "Declared tools; env lists variable names only." },
];

function requireInitialized(): void {
    if (!registeredTools.isInitialized) throw new Error(REGISTRY_NOT_INITIALIZED);
}

function cloneWithoutUndefined(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(cloneWithoutUndefined);
    if (!value || typeof value !== "object") return value;

    const cloned: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
        if (item !== undefined) cloned[key] = cloneWithoutUndefined(item);
    }
    return cloned;
}

function projectTool(tool: unknown): Record<string, unknown> {
    const source = (tool && typeof tool === "object" ? tool : {}) as Record<string, unknown>;
    const env = Array.isArray(source.env)
        ? source.env.filter((name): name is string => typeof name === "string")
        : undefined;
    const inputSchema = source.inputSchema && typeof source.inputSchema === "object" && !Array.isArray(source.inputSchema)
        ? cloneWithoutUndefined(source.inputSchema)
        : undefined;

    return {
        ...(typeof source.name === "string" ? { name: source.name } : {}),
        ...(typeof source.description === "string" ? { description: source.description } : {}),
        ...(inputSchema !== undefined ? { inputSchema } : {}),
        ...(typeof source.requirements === "string" ? { requirements: source.requirements } : {}),
        ...(env !== undefined ? { env } : {}),
        ...(typeof source.timeoutMs === "number" ? { timeoutMs: source.timeoutMs } : {}),
    };
}

function projectManifest(manifest: RegisteredToolset["manifest"] | undefined): Record<string, unknown> | undefined {
    if (!manifest) return undefined;
    const source = manifest as unknown as Record<string, unknown>;
    const keywords = Array.isArray(source.keywords)
        ? source.keywords.filter((keyword): keyword is string => typeof keyword === "string")
        : undefined;
    const tools = Array.isArray(source.tools) ? source.tools.map(projectTool) : undefined;

    return {
        ...(typeof source.schemaVersion === "number" ? { schemaVersion: source.schemaVersion } : {}),
        ...(typeof source.name === "string" ? { name: source.name } : {}),
        ...(typeof source.description === "string" ? { description: source.description } : {}),
        ...(typeof source.author === "string" ? { author: source.author } : {}),
        ...(keywords !== undefined ? { keywords } : {}),
        ...(tools !== undefined ? { tools } : {}),
    };
}

function toolsetSummary(toolset: RegisteredToolset): string {
    const declaredCount = Array.isArray(toolset.manifest?.tools) ? toolset.manifest.tools.length : 0;
    return `${toolset.name} (${toolset.valid ? "valid" : "invalid"}; ${declaredCount} declared tool${declaredCount === 1 ? "" : "s"}${toolset.shadowed ? "; shadowed" : ""})`;
}

class ToolsetNode {
    constructor(private readonly registeredRoot: string) {}

    private current(): RegisteredToolset | undefined {
        requireInitialized();
        const rootKey = fpNormalizeForCompare(this.registeredRoot);
        return registeredTools.toolsets.find((toolset) => fpNormalizeForCompare(toolset.root) === rootKey);
    }

    get name(): string | undefined { return this.current()?.name; }
    get root(): string | undefined { return this.current()?.root; }
    get valid(): boolean | undefined { return this.current()?.valid; }
    get shadowed(): boolean | undefined { return this.current()?.shadowed; }
    get errors(): string[] | undefined {
        const toolset = this.current();
        return toolset ? [...toolset.errors] : undefined;
    }
    get manifest(): Record<string, unknown> | undefined {
        return projectManifest(this.current()?.manifest);
    }
    get tools(): Record<string, unknown>[] | undefined {
        const manifest = this.current()?.manifest;
        return Array.isArray(manifest?.tools) ? manifest.tools.map(projectTool) : undefined;
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Toolset",
            summary: "A registered Agent Tools toolset.",
            members: TOOLSET_MEMBERS,
            help: "Its tools run only when it is valid and not shadowed.",
            summarize: () => ({ kind: "Toolset", root: this.registeredRoot }),
        };
    }
}

class ToolsetsNode {
    children(): readonly IAiChild[] {
        requireInitialized();
        return registeredTools.toolsets.map((toolset, index) => ({
            segment: `[${index}]`,
            kind: "Toolset",
            summary: toolsetSummary(toolset),
        }));
    }

    index(key: string | number): ToolsetNode {
        requireInitialized();
        const toolsets = registeredTools.toolsets;
        const toolset = typeof key === "number"
            ? Number.isInteger(key) && key >= 0 ? toolsets[key] : undefined
            : toolsets.find((candidate) => candidate.name.toLowerCase() === key.toLowerCase());
        if (toolset) return new ToolsetNode(toolset.root);

        const indexes = toolsets.map((_candidate, index) => `[${index}]`).join(", ") || "(none)";
        const names = toolsets.map((candidate) => candidate.name).join(", ") || "(none)";
        throw new Error(`Unknown toolset ${JSON.stringify(key)}. Valid indexes: ${indexes}; valid names: ${names}.`);
    }

    async refresh(): Promise<unknown> {
        requireInitialized();
        return cloneWithoutUndefined(await refreshToolsets());
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Toolsets",
            summary: "Registered toolsets, including invalid and shadowed ones.",
            members: TOOLSETS_MEMBERS,
            children: () => this.children(),
            index: (key) => this.index(key),
            help: "Index by number or by toolset name (case-insensitive).",
            summarize: () => ({ kind: "Toolsets" }),
        };
    }
}

export class ToolsNode {
    private readonly toolsetsNode = new ToolsetsNode();
    readonly catalog = toolsetCatalog;

    get toolsets(): ToolsetsNode {
        requireInitialized();
        return this.toolsetsNode;
    }

    async search(query?: unknown, maxResults?: unknown): Promise<unknown> {
        const [validQuery] = validateCallArguments("tools.search", [query], TOOLS_SEARCH_ARGUMENTS);
        await registeredTools.ensureInitialized();
        const normalizedQuery = validQuery?.trim() ?? "";
        if (normalizedQuery.toLowerCase().startsWith("select:")) {
            const wanted = normalizedQuery.slice("select:".length).trim();
            const match = registeredTools.tools.some((tool) => tool.id.toLowerCase() === wanted.toLowerCase());
            if (!match) {
                const validIds = registeredTools.tools.map((tool) => tool.id).join(", ") || "(none)";
                throw new Error(`Unknown tool selection "${wanted}". Valid tool ids: ${validIds}.`);
            }
        }

        return cloneWithoutUndefined(await searchTools(validQuery, maxResults));
    }

    async execute(toolId: string, args?: unknown): Promise<ToolRunResult> {
        await registeredTools.ensureInitialized();
        const tool = registeredTools.tools.find((candidate) => candidate.id === toolId);
        if (!tool) {
            const validIds = registeredTools.tools.map((candidate) => candidate.id);
            throw new Error(`Unknown toolId "${toolId}". Valid tool ids: ${validIds.join(", ") || "(none)"}.`);
        }
        const result = await executeToolById(tool.id, args);
        return cloneWithoutUndefined(result) as ToolRunResult;
    }

    async unregisterToolset(root: unknown): Promise<void> {
        await registeredTools.ensureInitialized();
        const registeredRoots = registeredTools.toolsets.map((toolset) => toolset.root);
        const [validRoot] = validateCallArguments(
            "tools.unregisterToolset",
            [root],
            TOOLS_UNREGISTER_ARGUMENTS(registeredRoots),
        );
        const { toolsTrust } = await import("../../../api/tools/tools-trust");
        await toolsTrust.untrust(validRoot);
        await registeredTools.refresh();
    }

    async createToolset(name: string, dir: string): Promise<unknown> {
        return cloneWithoutUndefined(await createToolsetWithConsent(name, dir));
    }

    get aiVision(): IAiVisionDescriptor {
        return {
            kind: "Tools",
            summary: "Agent Tools: registered, reusable scripts to search and run.",
            members: TOOLS_MEMBERS,
            children: () => {
                requireInitialized();
                return [{
                    segment: ".toolsets",
                    kind: "Toolsets",
                    summary: `${registeredTools.toolsets.length} registered toolset${registeredTools.toolsets.length === 1 ? "" : "s"}`,
                }];
            },
            help: "Flow: search() → execute(id, args). On a failed run, fix the tool in result.toolsetRoot, call tools.toolsets.refresh(), and run again. createToolset never grants trust itself: the user confirms registration; registered:false means declined, and the same call can re-offer it. Reads fail until the registry has initialized at startup.",
            summarize: () => ({ kind: "Tools" }),
        };
    }
}

export const toolsNode = new ToolsNode();

export function describeTools(_instance: unknown): IAiVisionDescriptor {
    return toolsNode.aiVision;
}
