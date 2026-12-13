import { fs } from "../fs";
import { fpJoin } from "../../core/utils/file-path";
import type { ToolsManifest } from "../../../shared/tools/tools-manifest";
export { validateToolsManifest } from "../../../shared/tools/tools-manifest";
export type { ToolDef, ToolsManifest } from "../../../shared/tools/tools-manifest";

export const TOOLS_MANIFEST_FILE = "tools-manifest.json";
export const TOOLS_MANIFEST_SCHEMA_VERSION = 1;

export function toolsManifestPath(toolsetRoot: string): string {
    return fpJoin(toolsetRoot, TOOLS_MANIFEST_FILE);
}

export function defaultToolsManifest(name: string): ToolsManifest {
    return { schemaVersion: TOOLS_MANIFEST_SCHEMA_VERSION, name, tools: [] };
}

export async function isToolsetFolder(toolsetRoot: string): Promise<boolean> {
    return fs.exists(toolsManifestPath(toolsetRoot));
}

export async function readToolsManifest(toolsetRoot: string): Promise<ToolsManifest | null> {
    const manifestPath = toolsManifestPath(toolsetRoot);
    try {
        if (!(await fs.exists(manifestPath))) return null;
        const file = await fs.readFile(manifestPath);
        const parsed: unknown = JSON.parse(file.content);
        if (!parsed || typeof parsed !== "object") return null;
        return parsed as ToolsManifest;
    } catch {
        return null;
    }
}

export async function writeToolsManifest(toolsetRoot: string, manifest: ToolsManifest): Promise<void> {
    await fs.write(toolsManifestPath(toolsetRoot), `${JSON.stringify(manifest, null, 2)}\n`);
}

export async function ensureToolsManifest(toolsetRoot: string, name: string): Promise<void> {
    if (await isToolsetFolder(toolsetRoot)) return;
    await writeToolsManifest(toolsetRoot, defaultToolsManifest(name));
}
