import fs from "node:fs";
import { app as electronApp } from "electron";
import { getAssetPath } from "../core/utils";
import { featureUnavailableReason } from "../../shared/platform-features";

const clipboardHistoryUnavailableReason = featureUnavailableReason("clipboard.history");

// ——— Server identity ————————————————————————————————————————————————————————

export function getServerInfo() {
    return {
        name: "persephone",
        version: electronApp.getVersion(),
        title: "Persephone",
        description: "Developer notepad with tabbed pages, specialized editors, JavaScript/TypeScript scripting, and full Node.js access.",
        websiteUrl: "https://github.com/andriy-viyatyk/persephone",
    };
}

// Sent to the client on initialize — keep this short because it is read every session.
export const SERVER_INSTRUCTIONS = [
    "Persephone is a developer notepad with tabbed pages, specialized editors, and JavaScript/TypeScript scripting. GitHub: https://github.com/andriy-viyatyk/persephone",
    "Use it to show the user rich content: code, diagrams, tables/grids, images, and web pages.",
    "Start with `call` and no path, then follow its hints and `$help`. Where to start:",
    "- Output and questions for the user: `pages.logView.push(...)`, e.g. path `pages.logView.push` with `args: [[{ type: \"output.markdown\", text: \"# Done\" }]]` (other entry types: `pages.logView.$help`).",
    "- `page` and `pages.activePage` stay the active work page while a right-pinned popover is open; the popover page is `pages.popoverPage`.",
    "- Browser and board pages: `pages[i].editor`; Persephone's own window: `window.screen`.",
    "- Documentation: `guides`; to show a guide to the user, open it (never copy its text into a page), see `guides.$help`. The `persephone://guides/*` resources are the same files.",
    clipboardHistoryUnavailableReason === undefined
        ? "- Clipboard history: `clipboard`, present only when `clipboard.enabled` is true; it is stored history, never the live OS clipboard."
        : `- Clipboard history is unavailable: ${clipboardHistoryUnavailableReason}`,
].join("\n");

// ——— Guides ————————————————————————————————————————————————————————————————

export interface IGuideResource {
    name: string;
    uri: string;
    file: string;
    description: string;
}

export const resourceFiles: IGuideResource[] = [
    {
        name: "overview-guide",
        uri: "persephone://guides/overview",
        file: "guides/agents/index.md",
        description: "Persephone's mental model: windows, pages, editors, boards, and the call-based object model. Start here when the application is unfamiliar.",
    },
    {
        name: "ui-push-guide",
        uri: "persephone://guides/ui-push",
        file: "guides/formats/ui-push.md",
        description: "Log View reference: messages, dialogs, entry types, and examples for pages.logView.push and the script ui object.",
    },
    {
        name: "pages-guide",
        uri: "persephone://guides/pages",
        file: "guides/agents/pages.md",
        description: "Pages and windows reference: page properties, editor types, creating pages, and multi-window object-model paths.",
    },
    {
        name: "scripting-guide",
        uri: "persephone://guides/scripting",
        file: "guides/agents/scripting/index.md",
        description: "Scripting API reference: app objects, editor facades, TypeScript, and Node.js access for script.execute.",
    },
    {
        name: "links-guide",
        uri: "persephone://guides/links",
        file: "guides/formats/links.md",
        description: "Links editor reference: LinkItem JSON format, categories, and tags.",
    },
    {
        name: "boards-guide",
        uri: "persephone://guides/boards",
        file: "guides/agents/boards/index.md",
        description: "Boards authoring reference: board lifecycle, the execute channel, theme contract, local vendoring, and automation.",
    },
    {
        name: "board-design-guide",
        uri: "persephone://guides/board-design",
        file: "guides/agents/boards/build-a-board.md",
        description: "How to design and build a board: purpose, layout, persephone-ui-kit, every state of the view, and questions to check it. Read before building one.",
    },
    {
        name: "capabilities-guide",
        uri: "persephone://guides/capabilities",
        file: "guides/agents/capabilities/index.md",
        description: "Capability registry reference: agent calls, provider and consumer APIs, resolution, and authorization.",
    },
    {
        name: "agent-session-guide",
        uri: "persephone://guides/agent-session",
        file: "guides/agents/agent-session/index.md",
        description: "Normative provider and consumer contract for streaming, resumable agent sessions over board service channels.",
    },
    {
        name: "speech-transcribe-guide",
        uri: "persephone://guides/speech-transcribe",
        file: "guides/agents/speech-transcribe.md",
        description: "Normative provider and consumer contract for speech transcription over board service channels.",
    },
    { name: "speech-synthesize-guide", uri: "persephone://guides/speech-synthesize", file: "guides/agents/speech-synthesize.md", description: "Normative provider and consumer contract for streamed speech synthesis over board service channels." },
    { name: "speech-wake-guide", uri: "persephone://guides/speech-wake", file: "guides/agents/speech-wake.md", description: "Normative provider and consumer contract for enrolled wake and stop phrases over board service channels." },
    {
        name: "text-translate-guide",
        uri: "persephone://guides/text-translate",
        file: "guides/agents/text-translate.md",
        description: "Normative provider and consumer contract for language detection, text/HTML translation, and explicit model downloads over board service channels.",
    },
    {
        name: "languages-guide",
        uri: "persephone://guides/languages",
        file: "guides/agents/languages.md",
        description: "Guide to adding a language pack, fixing a translation, updating a pack, and validating a board language.",
    },
    {
        name: "languages-glossary-guide",
        uri: "persephone://guides/languages-glossary",
        file: "guides/agents/languages-glossary.md",
        description: "Language pack glossary for approved terms and product or protocol names that stay English.",
    },
    {
        name: "ai-vision-guide",
        uri: "persephone://guides/ai-vision",
        file: "guides/agents/ai-vision.md",
        description: "AI Vision authoring reference: publish a board's or web page's own object model at pages[i].editor.app — descriptors, elements, highlight, refresh, and notify.",
    },
    {
        name: "board-review-guide",
        uri: "persephone://guides/board-review",
        file: "guides/agents/board-review.md",
        description: "Security review checklist for a board the user did not write: what trust grants, what to read and grep for, supply chain, and why runtime-downloaded code defeats the review.",
    },
    {
        name: "tools-guide",
        uri: "persephone://guides/tools",
        file: "guides/agents/tools.md",
        description: "Agent Tools registry reference: discovery and execution paths, the stdin JSON/result-marker contract, environment secrets, and self-repair.",
    },
    {
        name: "ui-guide",
        uri: "persephone://guides/ui",
        file: "guides/screens/index.md",
        description: "Persephone screen catalogue and layout entry point: application chrome, stable selector guidance, and highlighting an element for the user.",
    },
    {
        name: "ui-editors-guide",
        uri: "persephone://guides/ui-editors",
        file: "guides/editors/index.md",
        description: "Editor catalog: what each Persephone editor is for, how to open it, and what it can do.",
    },
    {
        name: "browser-guide",
        uri: "persephone://guides/browser",
        file: "guides/agents/browser.md",
        description: "Browser automation reference: page targeting, snapshots, ref lifecycle, waiting, profiles, boards, and the app window.",
    },
    {
        name: "site-extensions-guide",
        uri: "persephone://guides/site-extensions",
        file: "guides/agents/site-extensions.md",
        description: "Site extension authoring workflow: study page structure, scaffold and write a model, follow the user-owned Trust step, reload, and verify.",
    },
];

// Cache resource text by file mtime so editable assets are refreshed while the app remains open.
interface IGuideCacheEntry { mtimeMs: number; text: string }
const guideCache = new Map<string, IGuideCacheEntry>();

export function readGuideFile(file: string): string {
    const path = getAssetPath(file);
    const mtimeMs = fs.statSync(path).mtimeMs;
    const cached = guideCache.get(path);
    if (cached && cached.mtimeMs === mtimeMs) return cached.text;
    const text = fs.readFileSync(path, "utf-8");
    guideCache.set(path, { mtimeMs, text });
    return text;
}
