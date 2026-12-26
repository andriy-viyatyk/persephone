/**
 * Registered-tools model. Enumerates the toolset folders registered in
 * `toolsTrust`, reads + validates each `tools-manifest.json`, and exposes a collision-resolved
 * flat list of tools (id = `<toolset-name>/<tool-name>`). Consumed by the MCP layer (:
 * `tools.search` / `tools.execute` / `tools.toolsets.refresh`) and the management UI.
 *
 * Deliberately does NOT watch the filesystem: tool registration and editing happen
 * only during tool development, so a standing per-toolset watcher is unwanted background cost.
 * The model re-enumerates on exactly two triggers:
 *   1. a `toolsTrust` registration change (an in-memory subscription, not a file watcher), and
 *   2. an explicit `refresh()` — surfaced as the `tools.toolsets.refresh` call path and the
 *      management-UI Refresh button.
 */
import { TModel } from "../../core/state/model";
import { TGlobalState } from "../../core/state/state";
import { fpBasename, fpNormalizeForCompare } from "../../core/utils/file-path";
import { toolsTrust } from "./tools-trust";
import {
    ToolDef,
    ToolsManifest,
    readToolsManifest,
    validateToolsManifest,
} from "./tools-manifest";

/** A single tool, resolved from a registered toolset and namespaced by toolset name. */
export interface RegisteredTool {
    /** `${toolsetName}/${tool.name}` — the id agents pass to `tools.execute`. */
    id: string;
    toolsetName: string;
    /** Absolute toolset folder path; used as the tool execution working directory. */
    toolsetRoot: string;
    /** Toolset-level manifest description — part of the search corpus. */
    toolsetDescription?: string;
    /** Toolset-level manifest keywords — part of the search corpus. */
    toolsetKeywords?: string[];
    tool: ToolDef;
}

/** A registered toolset folder and the outcome of reading/validating its manifest. */
export interface RegisteredToolset {
    /** Absolute folder path (from `toolsTrust`, original case). */
    root: string;
    /** Parsed manifest, or null if the file is missing / unparseable. */
    manifest: ToolsManifest | null;
    /** Display name — `manifest.name` when valid, else the folder basename. */
    name: string;
    /** True when the manifest parsed AND passed structural validation. */
    valid: boolean;
    /** Validation / read errors ("manifest missing", per-field messages, collision note). */
    errors: string[];
    /** True when this toolset's name collided with an earlier-registered one, so its tools
     *  are excluded from the flat list. */
    shadowed: boolean;
}

export function toolsetNameKey(name: string): string { return name.toLowerCase(); }

export function findRegisteredToolsetNameConflict(
    toolsets: readonly RegisteredToolset[], name: string, root: string,
): RegisteredToolset | undefined {
    const nameKey = toolsetNameKey(name);
    return toolsets.find((toolset) => toolset.valid && !toolset.shadowed
        && toolsetNameKey(toolset.name) === nameKey
        && fpNormalizeForCompare(toolset.root) !== fpNormalizeForCompare(root));
}

interface RegisteredToolsState {
    /** Every registered root, in registration order (valid + invalid). */
    toolsets: RegisteredToolset[];
    /** Flat, collision-resolved tool list (first-registered toolset name wins). */
    tools: RegisteredTool[];
}

const defaultState: RegisteredToolsState = {
    toolsets: [],
    tools: [],
};

class RegisteredTools extends TModel<RegisteredToolsState> {
    private initialized = false;
    private initialization: Promise<void> | undefined;
    private pathsSub: (() => void) | undefined;
    private refreshGeneration = 0;
    private latestRefresh: Promise<void> = Promise.resolve();

    constructor() {
        super(new TGlobalState(defaultState));
        // In-memory reactive subscription (NOT a filesystem watcher): re-enumerate whenever a
        // toolset is registered / unregistered.
        this.pathsSub = toolsTrust.subscribePaths(() => {
            void this.refresh();
        });
    }

    /** Call before reading model state. Idempotent — loads the registry then enumerates. */
    ensureInitialized(): Promise<void> {
        this.initialization ??= (async () => {
            await toolsTrust.load();
            await this.refresh();
            this.initialized = true;
        })().catch((error: unknown) => {
            this.initialization = undefined; // the next caller loads again
            throw error;
        });
        return this.initialization;
    }

    /** Read-only initialization state for consumers that must fail closed without loading. */
    get isInitialized(): boolean {
        return this.initialized;
    }

    get toolsets(): RegisteredToolset[] {
        return this.state.get().toolsets;
    }

    get tools(): RegisteredTool[] {
        return this.state.get().tools;
    }

    /** Framework-neutral subscription to the registered toolset collection. */
    subscribeToolsets(listener: () => void): () => void {
        return this.state.subscribe(listener, (s) => s.toolsets);
    }

    /**
     * Re-read every registered toolset's manifest and rebuild the reactive state. The
     * optional `root` is a hint only — v1 always does a full refresh, because re-reading all
     * manifests is cheap at registry scale and a single manifest's `name` change can alter
     * the collision outcome, so the flat list must be rebuilt from all toolsets anyway.
     */
    async refresh(_root?: string): Promise<void> {
        const generation = ++this.refreshGeneration;
        const run = this.enumerate(generation);
        this.latestRefresh = run;
        return run;
    }

    /** One enumeration pass. Overlapping refreshes finish in any order; a pass that a newer refresh has superseded
     *  does not publish its (possibly stale) roots and instead waits for the newest pass. */
    private async enumerate(generation: number): Promise<void> {
        const roots = toolsTrust.listPaths();
        const toolsets: RegisteredToolset[] = [];
        const tools: RegisteredTool[] = [];
        const claimedNames = new Set<string>(); // normalized toolset names already won

        for (const root of roots) {
            const manifest = await readToolsManifest(root);
            const validation = manifest
                ? validateToolsManifest(manifest)
                : { ok: false, errors: ["Manifest missing or unreadable."] };
            const displayName =
                (manifest && typeof manifest.name === "string" && manifest.name.trim()) ||
                fpBasename(root);
            const errors = [...validation.errors];
            let shadowed = false;

            if (validation.ok && manifest) {
                const nameKey = toolsetNameKey(displayName);
                if (claimedNames.has(nameKey)) {
                    shadowed = true;
                    errors.push(
                        `Toolset name "${displayName}" is already registered by an earlier ` +
                            `toolset; this one is shadowed and its tools are not available.`
                    );
                } else {
                    claimedNames.add(nameKey);
                    for (const tool of manifest.tools) {
                        tools.push({
                            id: `${displayName}/${tool.name}`,
                            toolsetName: displayName,
                            toolsetRoot: root,
                            toolsetDescription:
                                typeof manifest.description === "string"
                                    ? manifest.description
                                    : undefined,
                            toolsetKeywords: Array.isArray(manifest.keywords)
                                ? manifest.keywords
                                : undefined,
                            tool,
                        });
                    }
                }
            }

            toolsets.push({
                root,
                manifest,
                name: displayName,
                valid: validation.ok,
                errors,
                shadowed,
            });
        }

        if (generation !== this.refreshGeneration) return this.latestRefresh;
        this.state.update((s) => {
            s.toolsets = toolsets;
            s.tools = tools;
        });
    }

    dispose(): void {
        this.pathsSub?.();
        this.pathsSub = undefined;
        // Drain the model's DisposableStore after existing teardown.
        super.dispose();
    }
}

export const registeredTools = new RegisteredTools();
