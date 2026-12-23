import { AgentTipsRegistry } from "./agent-tips";
import { getServerInfo, readGuideFile, resourceFiles, SERVER_INSTRUCTIONS } from "./manifest";
import { MainGuideSource } from "./ai-vision/guide-source";
import type { McpServerStatus } from "./ai-vision/main-services";
import { registerTools } from "./register-tools";
import { McpServerInstance, requireSdk } from "./sdk";
import { callTools } from "./tools/call-tools";
import { createToolContext } from "./tools/params";
import { createGuideIndex } from "../../shared/guides";
import { createMountedGuideSource } from "../../shared/guides/mounted-source";
import { resolveMainBoardGuideMounts } from "./ai-vision/board-guide-mounts";
import type { GuideTreeNode } from "../../shared/guides";

/**
 * Creates a new McpServer — one per session, as the SDK requires one transport per
 * server. Tools are data (see `tools/`); this assembles the complete group list for
 * each new session.
 *
 * The manifest is `call` alone. Every capability Persephone once advertised as a
 * separate tool is a path under it.
 */
export function createMcpServer(tips: AgentTipsRegistry, mcpStatus: McpServerStatus): McpServerInstance {
    const { McpServer, z } = requireSdk();
    const server = new McpServer(getServerInfo(), { instructions: SERVER_INSTRUCTIONS });

    const ctx = createToolContext(z);
    registerTools(server, callTools(ctx, tips, mcpStatus));
    const guideIndex = createGuideIndex(createMountedGuideSource(
        new MainGuideSource(),
        resolveMainBoardGuideMounts,
    ));

    // ── MCP Resources (focused guides) ─────────────────────────────────
    for (const res of resourceFiles) {
        server.registerResource(
            res.name,
            res.uri,
            { description: res.description, mimeType: "text/markdown" },
            async (uri) => {
                const text = readGuideFile(res.file);
                if (res.uri === "persephone://guides/site-extensions") tips.markGuideRead();
                return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
            },
        );
    }

    // Full API guide — concatenation of all resource files (for agents that want everything)
    server.registerResource(
        "full-api-guide",
        "persephone://guides/full",
        {
            description: "Complete API guide — all resources combined. Only read this if you need the full reference; prefer the focused guides above for specific tasks.",
            mimeType: "text/markdown",
        },
        async (uri) => {
            const text = (await getAgentGuidePages(guideIndex)).join("\n\n---\n\n");
            tips.markGuideRead();
            return { contents: [{ uri: uri.href, mimeType: "text/markdown", text }] };
        },
    );

    return server;
}

async function getAgentGuidePages(guideIndex: ReturnType<typeof createGuideIndex>): Promise<string[]> {
    const pages = flattenGuidePages(await guideIndex.getTree("agent"));
    const contents = await Promise.all(pages.map(async page => {
        const guide = await guideIndex.getPage(page.path, "agent");
        if (!guide) throw new Error(`Guide page "${page.path}" disappeared while building the full resource.`);
        return guide.content;
    }));
    return contents;
}

function flattenGuidePages(nodes: readonly GuideTreeNode[]): Array<Extract<GuideTreeNode, { readonly kind: "page" }>> {
    const pages: Array<Extract<GuideTreeNode, { readonly kind: "page" }>> = [];
    for (const node of nodes) {
        if (node.kind === "folder") pages.push(...flattenGuidePages(node.children));
        else pages.push(node);
    }
    return pages;
}
